/** Hard limits for one run. Any of them stops further model work. */
export type Limits = {
  maxTokens: number;
  maxUsd: number;
  maxMinutes: number;
  /** Optional ceilings for single stages, by the stage names a run reports ("execute", "escalate", ...). */
  stageUsd?: Record<string, number>;
};

/** US dollars per million tokens. */
export type Prices = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** List prices for the default model. An estimate: the invoice is authoritative. */
export const DEFAULT_PRICES: Prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
/** List prices per model. A model not listed here is charged at the default, which is the dearest. */
export const MODEL_PRICES: Record<string, Prices> = {
  "claude-opus-5-5": DEFAULT_PRICES,
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Cache reads at 0.1 of the input rate and 5-minute cache writes at 1.25 of it.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
/**
 * Models with a second, dearer rate card for long prompts. The whole request
 * is billed on it once the prompt (uncached, cache-read and cache-written
 * tokens together) is over the threshold.
 */
export const LONG_PROMPT_PRICES: Record<string, { over: number; prices: Prices }> = {
  "claude-haiku-5-5": { over: 100_000, prices: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
};
export const DEFAULT_LIMITS: Limits = { maxTokens: 3_000_000, maxUsd: 2, maxMinutes: 25 };

/**
 * Ceilings for single stages, from RELEASEPROOF_MAX_USD_<STAGE> (for example
 * RELEASEPROOF_MAX_USD_EXECUTE). Escalation, which re-runs scenarios on a
 * dearer model, is held to two fifths of the run's limit unless set.
 */
export function stageLimitsFromEnv(env: Record<string, string | undefined>, maxUsd: number): Record<string, number> {
  const caps: Record<string, number> = { escalate: Math.round(maxUsd * 0.4 * 100) / 100 };
  for (const stage of ["discover", "analyse", "plan", "execute", "escalate", "retest"]) {
    const value = Number(env[`RELEASEPROOF_MAX_USD_${stage.toUpperCase()}`]);
    if (Number.isFinite(value) && value > 0) caps[stage] = Math.min(value, maxUsd);
  }
  return caps;
}

/** The prices one request is billed at, given the size of its prompt. */
export function pricesFor(model: string | undefined, promptTokens: number, fallback: Prices = DEFAULT_PRICES): Prices {
  const long = model ? LONG_PROMPT_PRICES[model] : undefined;
  if (long && promptTokens > long.over) return long.prices;
  return (model && MODEL_PRICES[model]) || fallback;
}

/**
 * The dearest prices the tokens of a conversation can be charged at: a cache write as one kept for an hour, and a cache
 * read as the models without a lower price for it have it. A service in front of the model may count so.
 */
const dearestPrices = (p: Prices): Prices => ({ ...p, cacheRead: Math.max(p.cacheRead, p.input / 10), cacheWrite: Math.max(p.cacheWrite, p.input * 2) });

export type StageUsage = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  toolCalls: number;
  /** Estimated cost of this stage's calls, each at the price of the model that served it. */
  usd: number;
};

export type UsageSummary = {
  byStage: Record<string, StageUsage>;
  total: StageUsage;
  estimatedUsd: number;
  minutes: number;
  limits: Limits;
  prices: Prices;
  /** Model API failures: for the drivers, those the client's retries did not cure; for the model proposer, every failed attempt. */
  apiErrors: { stage: string; error: string }[];
  /**
   * Where each stage's time went, in milliseconds: waiting for the model, and carrying out what it asked for (browser
   * actions with the waits after them). A measurement for whoever tunes the engine; no limit and no verdict reads it.
   * A stage that timed nothing is absent.
   */
  timing?: Record<string, StageTiming>;
};

export type StageTiming = { modelMs: number; toolMs: number; slowestModelMs: number; slowestToolMs: number };

const empty = (): StageUsage => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  toolCalls: 0,
  usd: 0,
});

/** What a model API response reports about its own size. */
export type ReportedUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** A model call that is under way, or waits for room: the most it can cost, and the most tokens it can take. */
type OpenCall = { stage: string; usd: number; tokens: number };

/**
 * Counts what a run spends and says when it must stop. Checked before every
 * model call, so a run can overshoot a limit by at most one call per
 * concurrent scenario. Calls that hold their room while they are open
 * (`reserve`) cannot pass the cost limit together either.
 */
export class Budget {
  private byStage: Record<string, StageUsage> = {};
  private stage = "setup";
  private apiErrors: { stage: string; error: string }[] = [];
  private timing: Record<string, StageTiming> = {};
  private readonly startedAt = Date.now();
  /** The calls under way that hold room, and those that wait for it, the one that asked first in front. */
  private readonly open = new Set<OpenCall>();
  private readonly waiting: { call: OpenCall; begin: (done: () => void) => void; refuse: (error: BudgetExceeded) => void }[] = [];
  private wake: NodeJS.Timeout | undefined;
  /** The most that any call so far could have cost, as it asked for room. */
  private dearest = 0;
  /** How much more than their cost the turns of conversations may have been charged at (`recordTurn`). */
  private dearer = 0;

  constructor(
    readonly limits: Limits = DEFAULT_LIMITS,
    readonly prices: Prices = DEFAULT_PRICES,
  ) {
    // A limit that is not a number would let every call through (every comparison with NaN is false).
    for (const [name, value] of [["maxTokens", limits.maxTokens], ["maxUsd", limits.maxUsd], ["maxMinutes", limits.maxMinutes]] as const) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new RangeError(`the ${name} limit must be a finite number of 0 or more (it is ${String(value)})`);
    }
    for (const [stage, cap] of Object.entries(limits.stageUsd ?? {})) {
      if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0) throw new RangeError(`the ${stage} stage's limit must be a finite number of 0 or more (it is ${String(cap)})`);
    }
  }

  enter(stage: string) {
    this.stage = stage;
  }

  currentStage(): string {
    return this.stage;
  }

  private current(): StageUsage {
    return (this.byStage[this.stage] ??= empty());
  }

  /** What a call cost, at the price of the model that served it. `most`: at the dearest it may have been charged at. */
  billOf(usage: ReportedUsage, model?: string, most = false): number {
    const prompt = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    const listed = pricesFor(model, prompt, this.prices);
    const p = most ? dearestPrices(listed) : listed;
    return (
      (usage.input_tokens * p.input +
        usage.output_tokens * p.output +
        (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
        (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
      1_000_000
    );
  }

  record(usage: ReportedUsage, model?: string) {
    const s = this.current();
    s.usd += this.billOf(usage, model);
    s.calls++;
    s.inputTokens += usage.input_tokens;
    s.outputTokens += usage.output_tokens;
    s.cacheReadTokens += usage.cache_read_input_tokens ?? 0;
    s.cacheWriteTokens += usage.cache_creation_input_tokens ?? 0;
  }

  /**
   * Counts a turn of a conversation. It costs what the list prices say, as every call does, and that is what a report
   * says of it. What it may have been charged above that counts against the limit alone: a service in front of the model
   * that charges more would otherwise refuse a call for which there still seems to be room here.
   */
  recordTurn(usage: ReportedUsage, model?: string) {
    this.record(usage, model);
    this.dearer += this.billOf(usage, model, true) - this.billOf(usage, model);
  }

  /**
   * Charges a call whose bill is not known (it failed or was aborted, and may have been billed all the same) at
   * the most it could have cost. Dollars only: no tokens are counted for it, since none are known.
   */
  chargeUnknown(usd: number) {
    const s = this.current();
    s.usd += usd;
    s.calls++;
  }

  noteError(error: string) {
    this.apiErrors.push({ stage: this.stage, error });
  }

  toolCall() {
    this.current().toolCalls++;
  }

  /** Notes how long a model call, or the carrying out of a tool call, took in the current stage. */
  timed(what: "model" | "tool", ms: number) {
    const t = (this.timing[this.stage] ??= { modelMs: 0, toolMs: 0, slowestModelMs: 0, slowestToolMs: 0 });
    if (what === "model") {
      t.modelMs += ms;
      t.slowestModelMs = Math.max(t.slowestModelMs, ms);
    } else {
      t.toolMs += ms;
      t.slowestToolMs = Math.max(t.slowestToolMs, ms);
    }
  }

  total(): StageUsage {
    const t = empty();
    for (const s of Object.values(this.byStage)) {
      for (const key of Object.keys(t) as (keyof StageUsage)[]) t[key] += s[key];
    }
    return t;
  }

  costUsd(): number {
    return this.total().usd;
  }

  minutes(): number {
    return (Date.now() - this.startedAt) / 60_000;
  }

  /**
   * The most a call can cost: every prompt token billed as a cache write, the
   * dearest way to send it, and the whole output allowance used.
   */
  static worstCase(model: string, promptTokens: number, maxOutputTokens: number, fallback: Prices = DEFAULT_PRICES): number {
    const p = pricesFor(model, promptTokens, fallback);
    return (promptTokens * Math.max(p.cacheWrite, p.input) + maxOutputTokens * p.output) / 1_000_000;
  }

  /**
   * The most one turn of a conversation can be charged at, wherever it is counted. `attempts`: 2 where the API may have
   * another model answer a request the first declined, because both are billed. The prompt is priced as a cache write
   * kept for an hour, with a margin: its size is an estimate, and a service in front of the model counts one too.
   */
  static worstTurn(model: string, promptTokens: number, maxOutputTokens: number, attempts: number): number {
    const p = dearestPrices(pricesFor(model, promptTokens));
    return (attempts * ((promptTokens * 1.05 + 1_000) * p.cacheWrite + maxOutputTokens * p.output)) / 1_000_000;
  }

  /**
   * Whether a call of at most this cost may be made. Asked before every model
   * call, so that the run stops before a limit and not one call after it.
   * Returns the reason it may not, or undefined if it may. A call that is open
   * and holds room (`reserve`) counts at the most it can cost.
   */
  refuses(worstCaseUsd: number): string | undefined {
    return this.over(worstCaseUsd, this.held(), this.held(this.stage));
  }

  private over(worstCaseUsd: number, held: number, heldInStage: number): string | undefined {
    const over = this.exceeded();
    if (over) return over;
    const cost = this.costUsd();
    // Written so that a cost that is not a number refuses, as every comparison with one is false.
    if (!(cost + this.dearer + held + worstCaseUsd <= this.limits.maxUsd)) {
      return `cost limit of $${this.limits.maxUsd} would be passed by the next model call (about $${cost.toFixed(2)} spent, ${this.dearer > 0 ? `for which up to $${(cost + this.dearer).toFixed(2)} may be charged, ` : ""}${held > 0 ? `up to $${held.toFixed(2)} in calls under way, ` : ""}up to $${worstCaseUsd.toFixed(2)} more)`;
    }
    const cap = this.limits.stageUsd?.[this.stage];
    if (cap !== undefined && !(this.current().usd + heldInStage + worstCaseUsd <= cap)) {
      return `the ${this.stage} stage's limit of $${cap} would be passed by the next model call (about $${this.current().usd.toFixed(2)} spent in it)`;
    }
    return undefined;
  }

  /** The most the calls under way that hold room can still cost, in all or in one stage. */
  private held(stage?: string): number {
    let usd = 0;
    for (const call of this.open) if (stage === undefined || call.stage === stage) usd += call.usd;
    return usd;
  }

  /**
   * Room for one model call, where several may be under way at once: from now until its bill is known, or it failed,
   * the most it can cost counts against every limit. Gives back what ends that, to be called once the bill is recorded.
   *
   * A call that does not fit only because others are open waits for them: a call mostly costs far less than its worst
   * case, so there may well be room once they are billed. Those that wait are served first come, first served, so that
   * the longest conversation is not passed over for ever. A call that would not fit with nothing else open is refused
   * (BudgetExceeded) in the words `refuses` has for it, and nobody waits past the run's time limit.
   */
  reserve(worstCaseUsd: number, worstCaseTokens = 0): Promise<() => void> {
    this.dearest = Math.max(this.dearest, worstCaseUsd);
    return new Promise((begin, refuse) => {
      this.waiting.push({ call: { stage: this.stage, usd: worstCaseUsd, tokens: worstCaseTokens }, begin, refuse });
      this.admit();
    });
  }

  /** Lets in the calls that wait and now fit, and refuses those that no longer can, the one that asked first in front. */
  private admit() {
    clearTimeout(this.wake);
    this.wake = undefined;
    for (let next = this.waiting[0]; next !== undefined; next = this.waiting[0]) {
      const { call, begin, refuse } = next;
      const never = this.over(call.usd, 0, 0);
      if (never === undefined && this.open.size > 0 && (this.refuses(call.usd) !== undefined || this.tokensHeld() >= this.limits.maxTokens)) break;
      this.waiting.shift();
      if (never !== undefined) {
        refuse(new BudgetExceeded(never));
        continue;
      }
      this.open.add(call);
      begin(() => {
        if (this.open.delete(call)) this.admit();
      });
    }
    // Whoever still waits is told when the time is up, also where the calls under way never end.
    if (this.waiting.length > 0) this.wake = setTimeout(() => this.admit(), Math.min(2 ** 31 - 1, Math.max(1, Math.ceil((this.limits.maxMinutes - this.minutes()) * 60_000))));
  }

  /** The tokens spent, and those the calls under way that hold room can still take. */
  private tokensHeld(): number {
    let tokens = this.tokens();
    for (const call of this.open) tokens += call.tokens;
    return tokens;
  }

  private tokens(): number {
    const t = this.total();
    return t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
  }

  /** What is left of the run's cost limit, and of the current stage's if it has one, beside what calls under way may cost. */
  remainingUsd(): number {
    const cap = this.limits.stageUsd?.[this.stage];
    const run = this.limits.maxUsd - this.costUsd() - this.held();
    return Math.max(0, cap === undefined ? run : Math.min(run, cap - this.current().usd - this.held(this.stage)));
  }

  /**
   * What is left of each limit beside what is spent, for whoever has to end in good time. The turns of a conversation
   * count here at the most they may have been charged at. `dearest`: the most that any call so far could have cost. A
   * call is let through only with room for that, however little it then costs.
   */
  left(): { usd: number; tokens: number; minutes: number; dearest: number } {
    const cap = this.limits.stageUsd?.[this.stage];
    const usd = this.limits.maxUsd - this.costUsd() - this.dearer;
    return { usd: cap === undefined ? usd : Math.min(usd, cap - this.current().usd), tokens: this.limits.maxTokens - this.tokens(), minutes: this.limits.maxMinutes - this.minutes(), dearest: this.dearest };
  }

  /** The only conversation of the run begins anew: what a call of the old one could have cost says nothing of the next. */
  forgetDearest() {
    this.dearest = 0;
  }

  /** The limit that has been reached, in words, or undefined if none has. */
  exceeded(): string | undefined {
    const tokens = this.tokens();
    if (tokens >= this.limits.maxTokens) return `token limit of ${this.limits.maxTokens} reached (${tokens} used)`;
    const cost = this.costUsd();
    if (cost >= this.limits.maxUsd) return `cost limit of $${this.limits.maxUsd} reached (about $${cost.toFixed(2)} spent)`;
    const cap = this.limits.stageUsd?.[this.stage];
    if (cap !== undefined && this.current().usd >= cap) return `the ${this.stage} stage's limit of $${cap} reached`;
    const minutes = this.minutes();
    if (minutes >= this.limits.maxMinutes) return `time limit of ${this.limits.maxMinutes} minutes reached`;
    return undefined;
  }

  summary(): UsageSummary {
    return {
      byStage: this.byStage,
      total: this.total(),
      estimatedUsd: Math.round(this.costUsd() * 10_000) / 10_000,
      minutes: Math.round(this.minutes() * 10) / 10,
      limits: this.limits,
      prices: this.prices,
      apiErrors: this.apiErrors,
      ...(Object.keys(this.timing).length > 0 ? { timing: this.timing } : {}),
    };
  }
}

export class BudgetExceeded extends Error {
  constructor(reason: string) {
    super(`Run budget exhausted: ${reason}`);
  }
}
