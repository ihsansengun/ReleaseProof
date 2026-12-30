import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { Budget, BudgetExceeded, pricesFor } from "../budget.ts";
import { DEFAULT_AGENT_ROUTING, describeRouting, supportsFallbacks, type AgentRouting, type Routing, type Stage } from "../routing.ts";
import { runAgentLoop, type SessionJob } from "../execute/loop.ts";
import type { Session } from "../execute/tools.ts";
import type { Usage } from "../schema.ts";

export type TaskJob<T> = {
  /** Short name, for logs and timings. */
  name: string;
  instructions: string;
  input: string;
  schema: z.ZodType<T>;
  /** Asked of the agent core's model, at its effort, instead of a pipeline stage's (`ApiDriver.task`). */
  agent?: boolean;
};

/**
 * One turn of a conversation in which the model drives a browser through tools the caller runs (`agent/core.ts`).
 * The whole history is sent each time, unchanged but for what was added at its end.
 */
export type Turn = {
  system: string;
  tools: Anthropic.Beta.BetaToolUnion[];
  messages: Anthropic.Beta.BetaMessageParam[];
  /** The size of this prompt in tokens, estimated generously: what the last answer measured, with what was added since. */
  promptTokens: number;
  maxTokens: number;
};

/**
 * Everything the system asks of a model goes through this interface: one-shot
 * structured tasks (analysis, planning) and tool-using sessions (sign-in,
 * scenario execution). Stages do not know which implementation is attached.
 */
export interface Driver {
  readonly label: string;
  /** True if a model decides things as the run happens; false if earlier decisions are replayed. */
  readonly live: boolean;
  task<T>(job: TaskJob<T>): Promise<T>;
  /** Runs until the session has an outcome. */
  session(session: Session, job: SessionJob & { name: string }): Promise<Usage | undefined>;
  /**
   * One turn of the agent core's conversation, charged to the run's budget. Throws a `BudgetExceeded` before asking
   * when the dearest possible answer could take the run past a limit. Several conversations may ask at once: one that
   * does not fit only because others are being answered waits for them. Absent in drivers that cannot hold one.
   */
  converse?(turn: Turn): Promise<Anthropic.Beta.BetaMessage>;
  close(): Promise<void>;
}

/** A model API failure in a few words, without any request content. */
export function describeApiError(error: unknown): string {
  if (error instanceof Anthropic.APIConnectionError) return "connection failed";
  if (error instanceof Anthropic.APIError) {
    const type = (error.error as { error?: { type?: string } } | undefined)?.error?.type;
    return `HTTP ${error.status}${type ? ` ${type}` : ""}: ${error.message.split("\n")[0]!.slice(0, 200)}`;
  }
  return (error as Error).message.split("\n")[0]!.slice(0, 200);
}

export type ApiDriverOptions = {
  /** Which model and effort each stage uses. */
  routing: Routing;
  budget: Budget;
  /** Defaults to true. Turn off if the API rejects the fallback parameters. */
  fallbacks?: boolean;
  /** The model key, when the caller holds it instead of the environment. */
  apiKey?: string;
  /** For tests: point the client somewhere else. Credentials otherwise come from the environment. */
  client?: { baseURL: string; apiKey: string };
  /** The agent core's model and effort. The default when absent. */
  agent?: AgentRouting;
};

/** How long one API request may take, and how often the client retries it. */
const REQUEST_TIMEOUT_MS = 180_000;
const TASK_TIMEOUT_MS = 600_000;
const MAX_RETRIES = 4;
/** Output allowance of an analysis or planning call, and the least that is worth starting one with. */
const TASK_MAX_TOKENS = 32_000;
const TASK_MIN_TOKENS = 4_000;

/**
 * The form asked of an answer, as plain JSON, without the helper's own parsing: with it, the client throws on an
 * answer it cannot parse before the call is counted, and before anything can be made of why the answer ended.
 */
export const formatOf = (schema: z.ZodType) => JSON.parse(JSON.stringify(zodOutputFormat(schema))) as { type: "json_schema"; schema: Record<string, unknown> };

/** What an answer came to: the last text of it, for an earlier one can hold JSON that was never finished. */
export const lastText = (content: readonly { type: string }[]) => (content.filter((block) => block.type === "text").at(-1) as { text?: string } | undefined)?.text ?? "";

/**
 * Calls the model API directly. The client retries rate limits, overload and
 * connection errors with backoff; every response's token usage is charged to
 * the run's budget, and no call is made once the budget is spent.
 */
export class ApiDriver implements Driver {
  readonly label: string;
  readonly live = true;
  private client: Anthropic;

  constructor(private options: ApiDriverOptions) {
    this.label = describeRouting(options.routing);
    this.client = new Anthropic({
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: MAX_RETRIES,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...options.client,
    });
  }

  async task<T>(job: TaskJob<T>): Promise<T> {
    // An answer the API could not hold to its form is thrown away whole, however it reads, and asked for once more.
    const answer = (await this.ask(job)) ?? (await this.ask(job));
    if (answer === undefined) throw new Error(`The ${job.name} task's answer did not keep to its form.`);
    return answer.parsed;
  }

  /** One call for a task. Undefined where the API says that the answer does not keep to the schema asked for. */
  private async ask<T>(job: TaskJob<T>): Promise<{ parsed: T } | undefined> {
    const stage: Stage = job.name === "analyse" ? "analyse" : "plan";
    const agent = job.agent ? (this.options.agent ?? DEFAULT_AGENT_ROUTING) : undefined;
    const model = agent?.model ?? this.options.routing.models[stage];
    const { budget } = this.options;
    // The prompt's size is estimated generously (three characters a token),
    // and the output allowance is cut to what the remaining budget can pay
    // for, so this call cannot take the run past its limit.
    const promptTokens = Math.ceil((job.instructions.length + job.input.length) / 3);
    const prices = pricesFor(model, promptTokens);
    const affordable = Math.floor(((budget.remainingUsd() - Budget.worstCase(model, promptTokens, 0)) * 1_000_000) / prices.output);
    const maxTokens = Math.min(TASK_MAX_TOKENS, affordable);
    const over = budget.exceeded() ?? (maxTokens < TASK_MIN_TOKENS ? `what is left of the cost limit ($${budget.remainingUsd().toFixed(2)}) does not cover the ${job.name} task` : undefined);
    if (over) throw new BudgetExceeded(over);
    const asked = Date.now();
    const stream = this.client.messages.stream(
      {
        model,
        max_tokens: maxTokens,
        system: job.instructions,
        messages: [{ role: "user", content: job.input }],
        output_config: { effort: agent?.effort ?? this.options.routing.efforts[stage], format: formatOf(job.schema) },
      },
      { timeout: TASK_TIMEOUT_MS },
    );
    const response = await stream.finalMessage().catch((error: unknown) => {
      // The wait for a call that failed is still time the run spent on the model.
      this.options.budget.timed("model", Date.now() - asked);
      this.options.budget.noteError(describeApiError(error));
      throw error;
    });
    this.options.budget.timed("model", Date.now() - asked);
    this.options.budget.record(response.usage, response.model);
    if (response.stop_reason === "refusal") throw new Error(`The model declined the ${job.name} task.`);
    // A reason the client's own list does not hold yet: Claude Sonnet 5.6 and Claude Opus 5.6 give it.
    if ((response.stop_reason as string) === "schema_enforcement_failed") return undefined;
    if (response.stop_reason === "max_tokens") throw new Error(`The ${job.name} output was cut off at the output limit.`);
    const text = lastText(response.content);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`The ${job.name} task did not return JSON.`);
    }
    const read = job.schema.safeParse(parsed);
    if (read.success) return { parsed: read.data };
    // The first thing wrong with it, on one line: a run that stops for it says no more than its reason's first line.
    const wrong = read.error.issues[0];
    throw new Error(`The ${job.name} task's answer did not keep to its form (${[wrong?.path.join("."), wrong?.message].filter(Boolean).join(": ")}).`.replace(/\s+/g, " "));
  }

  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    // Asked before every call: could the dearest possible answer take the run past a limit? Several conversations may
    // ask at once (agent/team.ts), so the call holds that much of the limit until its bill is recorded, or it failed.
    const { model } = this.options.agent ?? DEFAULT_AGENT_ROUTING;
    const done = await this.options.budget.reserve(Budget.worstTurn(model, turn.promptTokens, turn.maxTokens, this.fallsBack(model) ? 2 : 1), turn.promptTokens + turn.maxTokens);
    try {
      return await this.answered(turn);
    } finally {
      done();
    }
  }

  /** Whether the API may have another model answer a request this one declined. */
  private fallsBack(model: string): boolean {
    return (this.options.fallbacks ?? true) && supportsFallbacks(model);
  }

  /** One call of a conversation, counted once it is answered. */
  private async answered(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    const { model, effort } = this.options.agent ?? DEFAULT_AGENT_ROUTING;
    const { budget } = this.options;
    const asked = Date.now();
    const response = await this.client.beta.messages
      .create({
        model,
        max_tokens: turn.maxTokens,
        system: turn.system,
        tools: turn.tools,
        messages: turn.messages,
        cache_control: { type: "ephemeral" },
        output_config: { effort },
        ...(this.fallsBack(model) ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const } : {}),
      })
      .catch((error: unknown) => {
        // The wait for a call that failed is still time the run spent on the model.
        budget.timed("model", Date.now() - asked);
        budget.noteError(describeApiError(error));
        throw error;
      });
    budget.timed("model", Date.now() - asked);
    budget.recordTurn(response.usage, response.model);
    // The API may have another model answer a request the one asked for declined. The log says so: a comparison of
    // two models would otherwise be mixed without anyone knowing.
    if (!response.model.startsWith(model)) console.log(`driver: ${response.model} answered in place of ${model}`);
    return response;
  }

  session(session: Session, job: SessionJob & { name: string }): Promise<Usage> {
    const stage: Stage = job.stage ?? "execute";
    const model = this.options.routing.models[stage];
    return runAgentLoop(session, job, {
      client: this.client,
      model,
      effort: this.options.routing.efforts[stage],
      budget: this.options.budget,
      fallbacks: (this.options.fallbacks ?? true) && supportsFallbacks(model),
    });
  }

  async close(): Promise<void> {}
}
