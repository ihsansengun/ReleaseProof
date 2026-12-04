// A proposer that asks a model: what it sends, how it asks, and how much it may spend. Asked only by a paid run under
// the owner's approval file, which binds the exact request body of the first ask, and the repair ask's body but for
// the one part built from the first reply (`askBody`, `firstAskOf`, `repairAskOf`: the same code builds what is sent
// and what is hashed). Before each ask the body is built again and its hash held to the approval: one that differs is
// not sent.
//
// What a model is given: the lines of the approved criteria text, and the page inventory, checked against its
// hash, with the fields of a secret kind and every locator that could not be listed left out, its words masked
// again here (every number as "#", anything like a key or a token dropped), and each page named by a key of its own
// ("page-1"), never by its path. The model sees no number but those of the criteria text. What it is asked for: the reply any proposer
// gives (propose.ts, PROPOSER_REPLY_SHAPE), judged entry by entry by the engine's own rules like any other reply.
// A value of a condition that only the model states is never a proposal (it waits for a person). Nothing a model
// says is approved: every check is approved, or not, by a person.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Budget, BudgetExceeded, MODEL_PRICES } from "../budget.ts";
import { describeApiError } from "../drivers/driver.ts";
import { listable, pageInventorySha256, pageText } from "../remote/inventory.ts";
import { sha256Hex } from "../remote/request.ts";
import { criteriaLines, DRAFT_LIMITS, PROPOSER_REPLY_SHAPE, type DraftInput, type Proposer, type Rejected } from "./propose.ts";

/** At most this much output for one call: a reply for a few lines is far shorter. */
export const MODEL_PROPOSER_MAX_OUTPUT_TOKENS = 8_000;
/**
 * The longest one ask may take, every attempt included: shorter than `draftChecks` waits for an answer, so nothing
 * is still being asked (and billed) once the answer is no longer waited for. At the deadline the request is aborted.
 */
export const MODEL_PROPOSER_DEADLINE_MS = DRAFT_LIMITS.answerMs - 10_000;
/** At most this many attempts for one ask: the second only after an overload, a lost connection or a server error. */
export const MODEL_PROPOSER_ATTEMPTS = 2;
/** How long a second attempt waits first. */
const RETRY_WAIT_MS = 3_000;
/** What the API adds to a prompt of its own (its framing of the system text, the message and the format), counted generously. */
const PROMPT_OVERHEAD_TOKENS = 2_000;
// The format as plain JSON, without the helper's own parsing: an unreadable reply is then no reply, read here, and
// what was billed for it is still charged (the helper would throw after the bill).
const FORMAT = JSON.parse(JSON.stringify(zodOutputFormat(PROPOSER_REPLY_SHAPE))) as { type: "json_schema"; schema: Record<string, unknown> };
const FORMAT_BYTES = Buffer.byteLength(JSON.stringify(FORMAT), "utf8");

export const MODEL_PROPOSER_INSTRUCTIONS = `You draft checks for a release-verification engine. You are given the lines of an approved criteria text and an inventory of the pages of a web application: for each page, a key standing for it ("page-1", ...) and its title, and the elements it shows that can be read, each with a locator, a kind and the words drawn near it (every number in them is masked as #).

For each line that states a number a page should show, propose one check:
- "line": the line's number. "number": which number of that line is the expected value, counted from 1 (leave it out where the line states one).
- "observation": the page's key as "path", and the locator of the ONE listed element that shows that value, exactly as the inventory lists it.
- "steps": what must be seen first, on the way. A check must see at least one stated value before it reads: a "see" step (with the page's key as "path") reads another listed element of the same page, and its "value" says where the value it must show comes from: {"from":"line","line":<another line>,"number":<which number of it>} when another line of the criteria text states it, or {"from":"quote","number":n} when the checked line itself states it. Do not give a value of your own ({"from":"literal"}) unless no line states one: such a check is not proposed, it waits for a person to state the value.
- "setup": {"kind":"fresh-browser"}. "id": a short name of letters, digits, "-" and "_". "rationale": one or two sentences on why that element, in plain words, with no number in them.

Do not propose anything that types, presses or opens anything ("fill", "act", "open" steps): those need a person's approval of a journey.
Never invent a value: the only values are the numbers the criteria lines state. Never choose an element the inventory does not list.
For a line you cannot propose a check for, say so in "notProposed", with "reason" one of: "no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value", and a short "note".
Answer with the JSON object only.`;

/** The system text of the one repair: the instructions, and what the repair is. */
export const MODEL_PROPOSER_REPAIR_INSTRUCTIONS = `${MODEL_PROPOSER_INSTRUCTIONS}\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep, with its reasons. Answer for those only.`;

/**
 * What stands, in the repair ask that is approved, for the one part a reply decides: the list of the first reply's
 * proposals the engine did not keep, each with the id the model gave it (where it is a name a check could have), the
 * line it named, and the engine's reasons in its own words (which can name a field of the reply by its place).
 */
export const NOT_KEPT_STANDS_FOR = "<built from the first reply: each of its proposals the engine did not keep, as { id, line, reasons }>";

/** The request one ask sends, as the client is handed it. `askBody` is what the client writes of it. */
function askParams(model: string, system: string, user: string) {
  return { model, max_tokens: MODEL_PROPOSER_MAX_OUTPUT_TOKENS, system, messages: [{ role: "user" as const, content: user }], output_config: { format: FORMAT } };
}

/**
 * The request body one ask sends, byte for byte: the client writes its request as JSON, with `stream` after the
 * fields it was handed (it streams). Every attempt of the ask sends these same bytes.
 */
export function askBody(model: string, system: string, user: string): string {
  return JSON.stringify({ ...askParams(model, system, user), stream: true });
}

/** One ask as it would be sent: its system and user texts, its exact request body and that body's SHA-256, and what the page keys stand for. */
export type Ask = { system: string; user: string; body: string; sha256: string; paths: Map<string, string> };

const askOf = (model: string, system: string, user: string, paths: Map<string, string>): Ask => {
  const body = askBody(model, system, user);
  return { system, user, body, sha256: sha256Hex(body), paths };
};

/** The first ask of a draft: undefined if the inventory is not what its hash says it is (then nothing is asked). */
export function firstAskOf(model: string, input: DraftInput): Ask | undefined {
  const sent = modelInputOf(input);
  return sent === undefined ? undefined : askOf(model, MODEL_PROPOSER_INSTRUCTIONS, sent.text, sent.paths);
}

/**
 * The repair ask: the first ask's user text with `notKept` after it, and the repair's system text. With
 * NOT_KEPT_STANDS_FOR as `notKept`, it is the repair as it is approved: everything but that list is fixed.
 */
export function repairAskOf(model: string, input: DraftInput, notKept: unknown): Ask | undefined {
  const sent = modelInputOf(input);
  return sent === undefined ? undefined : askOf(model, MODEL_PROPOSER_REPAIR_INSTRUCTIONS, JSON.stringify({ ...(JSON.parse(sent.text) as object), notKept }), sent.paths);
}

/**
 * What one call is given, and the paths its page keys stand for: the lines of the criteria text and the inventory,
 * with every field of a secret kind and every locator that could not be listed left out, and its words masked again
 * here. Undefined if the inventory is not what its hash says it is: then nothing is asked.
 */
export function modelInputOf(input: DraftInput): { text: string; paths: Map<string, string> } | undefined {
  if (pageInventorySha256(input.inventory as Parameters<typeof pageInventorySha256>[0]) !== input.inventory.sha256) return undefined;
  const lines = criteriaLines(input.criteria).map((line) => ({ line: line.line, text: line.text }));
  const paths = new Map<string, string>();
  const pages = input.inventory.pages
    .filter((page) => page.notTaken === undefined)
    .map((page, index) => {
      const key = `page-${index + 1}`;
      paths.set(key, page.path);
      const elements = page.elements.filter((element) => !element.secretField && listable(element.locator)).map(({ locator, kind, nearbyText }) => ({ locator, kind, nearbyText: pageText(nearbyText, 1_000) }));
      return { path: key, title: pageText(page.title, 1_000), elements };
    });
  return { text: JSON.stringify({ criteriaLines: lines, pages }), paths };
}

/** A reply with each page key put back as the path it stands for. A key that stands for nothing is left as it is: no page has it. */
export function withPaths(reply: unknown, paths: ReadonlyMap<string, string>): unknown {
  if (typeof reply !== "object" || reply === null || !Array.isArray((reply as { proposals?: unknown }).proposals)) return reply;
  const put = (place: unknown) => {
    if (typeof place === "object" && place !== null && typeof (place as { path?: unknown }).path === "string") {
      const path = paths.get((place as { path: string }).path);
      if (path !== undefined) (place as { path: string }).path = path;
    }
  };
  const copy = structuredClone(reply) as { proposals: unknown[] };
  for (const proposal of copy.proposals) {
    if (typeof proposal !== "object" || proposal === null) continue;
    put((proposal as { observation?: unknown }).observation);
    const steps = (proposal as { steps?: unknown }).steps;
    if (Array.isArray(steps)) steps.forEach(put);
  }
  return copy;
}

/** What asks the model: one ask, with its instructions and its input, giving back the reply as read, or nothing. */
export interface Asker {
  readonly model: string;
  ask(instructions: string, input: string): Promise<unknown>;
}

/** Whether a failed attempt may be made once more: an overload, a lost connection, or the server's own error. */
function retriable(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return !(error instanceof Anthropic.APIConnectionTimeoutError);
  if (error instanceof Anthropic.APIError) return error.status === 429 || error.status === 529 || (error.status !== undefined && error.status >= 500);
  return false;
}

/** One ask at a time in this process, whichever asker makes it. */
let asking = false;

/**
 * Asks the model API, within a budget, in the "draft" stage of it.
 * - The model must be one the price list names: what it costs is then known.
 * - Before EACH attempt, its worst case must fit what is left: the prompt counted as one token a byte (a token is
 *   never shorter than a byte), with the reply's format and the API's own framing, all of it billed as a cache
 *   write; and the whole output allowance used.
 * - The client makes no attempt of its own (no retries in it). A second attempt is made only after an overload, a
 *   lost connection or a server error, and only if its own worst case still fits.
 * - An attempt that fails or is aborted is charged its worst case: whether, and how much, it was billed is not
 *   known. One that answers is charged what it was billed.
 * - The whole ask is aborted at its deadline, before `draftChecks` stops waiting AT ITS DEFAULT WAIT. Whatever asks
 *   with a shorter wait must give a shorter `deadlineMs` (the command line, once wired, gives draftChecks' own).
 * - Nothing of the request or the reply is logged: the client's own logging is off, whatever the environment says,
 *   and its address is set here, not taken from the environment.
 */
export class ApiAsker implements Asker {
  private readonly client: Anthropic;
  private readonly deadlineMs: number;
  private started = 0;

  /** How many attempts were begun: counted BEFORE a request is sent, so one that is never answered is counted. */
  get attempts(): number {
    return this.started;
  }

  /** Whether an ask is still going (its request may be in flight, and billed). */
  get busy(): boolean {
    return asking;
  }

  constructor(
    readonly model: string,
    private readonly budget: Budget,
    options: { apiKey?: string; client?: { baseURL: string; apiKey: string }; deadlineMs?: number } = {},
  ) {
    if (!Object.hasOwn(MODEL_PRICES, model)) throw new BudgetExceeded(`the model "${model}" is not in the price list, so what a call to it costs is not known`);
    this.deadlineMs = Math.min(options.deadlineMs ?? MODEL_PROPOSER_DEADLINE_MS, MODEL_PROPOSER_DEADLINE_MS);
    this.client = new Anthropic({ maxRetries: 0, logLevel: "off", openTelemetry: false, baseURL: "https://api.anthropic.com", ...(options.apiKey ? { apiKey: options.apiKey } : {}), ...options.client });
  }

  /** The most one attempt can cost. */
  worstCase(instructions: string, input: string): number {
    const promptTokens = Buffer.byteLength(instructions, "utf8") + Buffer.byteLength(input, "utf8") + FORMAT_BYTES + PROMPT_OVERHEAD_TOKENS;
    return Budget.worstCase(this.model, promptTokens, MODEL_PROPOSER_MAX_OUTPUT_TOKENS);
  }

  async ask(instructions: string, input: string): Promise<unknown> {
    if (asking) throw new BudgetExceeded("a second ask was made while one was being made");
    const stage = this.budget.currentStage();
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), this.deadlineMs);
    try {
      asking = true;
      this.budget.enter("draft");
      const worst = this.worstCase(instructions, input);
      for (let attempt = 1; ; attempt++) {
        // A second attempt waits a moment first (an overload is seldom over at once), within the deadline.
        if (attempt > 1) await new Promise<void>((resolve) => (abort.signal.aborted ? resolve() : (setTimeout(resolve, RETRY_WAIT_MS), abort.signal.addEventListener("abort", () => resolve(), { once: true }))));
        if (abort.signal.aborted) throw new BudgetExceeded("the ask's deadline passed before its second attempt");
        const refused = this.budget.refuses(worst);
        if (refused) throw new BudgetExceeded(refused);
        let response: Anthropic.Message;
        this.started++;
        try {
          const stream = this.client.messages.stream(askParams(this.model, instructions, input), { signal: abort.signal, maxRetries: 0 });
          response = await stream.finalMessage();
        } catch (error) {
          this.budget.chargeUnknown(worst);
          this.budget.noteError(`${describeApiError(error)}; charged as its worst case ($${worst.toFixed(4)}), since what was billed is not known`);
          if (attempt < MODEL_PROPOSER_ATTEMPTS && !abort.signal.aborted && retriable(error)) continue;
          throw error;
        }
        this.budget.record(response.usage, response.model);
        if (response.stop_reason !== "end_turn") return undefined;
        const text = response.content.find((block) => block.type === "text")?.text ?? "";
        try {
          return JSON.parse(text) as unknown;
        } catch {
          return undefined;
        }
      }
    } finally {
      clearTimeout(deadline);
      this.budget.enter(stage);
      asking = false;
    }
  }
}

/** What the owner approved the model to be sent, by hash (paid-approval.ts). */
export type ApprovedAsks = { modelInputSha256: string; modelRepairTemplateSha256: string };

/**
 * The model as a proposer. It COSTS MONEY to ask (`paid: true`), so `draftChecks` refuses it without the owner's
 * approval. It is asked at most twice for one draft (once, and once to repair what was not kept), each ask at most
 * MODEL_PROPOSER_ATTEMPTS attempts, every attempt within the budget. Before each ask, the request is built again and
 * held to what was approved: the first ask's whole body, and the repair's body with its list of what was not kept
 * standing as NOT_KEPT_STANDS_FOR. One that is not the approved one is not sent (it throws: the draft has no reply).
 * Its reply is handed back with the page keys put back as paths: the engine judges every entry of it, as it judges
 * any proposer's.
 */
export class ModelProposer implements Proposer {
  readonly kind = "model" as const;
  readonly paid = true as const;
  readonly label: string;
  /** The model asked: what the owner's approval must name. */
  readonly model: string;

  constructor(
    private readonly asker: Asker,
    private readonly approved: ApprovedAsks,
  ) {
    this.model = asker.model;
    this.label = `a model (${asker.model}), asked once, and once more to repair what was not kept`;
  }

  async propose(input: DraftInput): Promise<unknown> {
    const ask = firstAskOf(this.model, input);
    if (ask === undefined) return undefined;
    if (ask.sha256 !== this.approved.modelInputSha256) throw new Error("the first ask is not the approved one, and was not sent");
    return withPaths(await this.asker.ask(ask.system, ask.user), ask.paths);
  }

  async repair(input: DraftInput, rejected: readonly Rejected[]): Promise<unknown> {
    // Held to the approval as approved: with the one part the first reply decides standing as a fixed text.
    if (repairAskOf(this.model, input, NOT_KEPT_STANDS_FOR)?.sha256 !== this.approved.modelRepairTemplateSha256) throw new Error("the repair ask is not built as approved, and was not sent");
    // The engine's reasons name a step or a field ("step 2 names a page..."), never a page's path.
    const notKept = rejected.map(({ id, line, reasons }) => ({ id, line, reasons }));
    const ask = repairAskOf(this.model, input, notKept);
    if (ask === undefined) return undefined;
    return withPaths(await this.asker.ask(ask.system, ask.user), ask.paths);
  }
}
