// A proposer that asks a model: what it sends, how it asks, and how much it may spend. Asked only by a paid run under
// the owner's approval file, which binds by its fingerprint the exact request of the first ask, and the repair ask's
// but for the one part built from the first reply. `askBody`, `firstAskOf` and `repairAskOf` build those requests for
// printing and for the approval, by the same code (paid-request/rules.mjs) that the sending process holds each
// request to before it writes it. A request leaves only through a sending process of its own (paid-request/), started
// with nothing of the engine's options or environment, which writes exactly the bytes the fingerprint is of.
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
import { criteriaLines, DRAFT_LIMITS, PROPOSER_REPLY_SHAPE, type DraftInput, type Proposer, type Rejected } from "./propose.ts";
import { checkRequest, KEY_STANDS_FOR, MODEL_API_URL, MODEL_API_VERSION, NOT_KEPT_STANDS_FOR, NOT_SENT as REQUEST_NOT_SENT, requestFingerprint, requestText, type HeldTo } from "./paid-request/rules.mjs";
import { ENDED_BEFORE_SENDING, isolatedTransport, RefusedBeforeSending, type Transport } from "./paid-request/transport.ts";
import { criteriaWords, criteriaWordsIn, shownElement } from "./strict-view.ts";

/** At most this much output for one call: a reply for a few lines is far shorter. */
export const MODEL_PROPOSER_MAX_OUTPUT_TOKENS = 8_000;
/**
 * The longest one ask may take, every attempt included: shorter than `draftChecks` waits for an answer, so nothing
 * is still being asked (and billed) once the answer is no longer waited for. At the deadline the request is aborted.
 */
export const MODEL_PROPOSER_DEADLINE_MS = DRAFT_LIMITS.answerMs - 10_000;
/** At most this many attempts for one ask: the second only after a lost connection, a rate limit, an overload or a server error. */
export const MODEL_PROPOSER_ATTEMPTS = 2;
/** How long a second attempt waits first. */
const RETRY_WAIT_MS = 3_000;
/** What the API adds to a prompt of its own (its framing of the system text, the message and the format), counted generously. */
const PROMPT_OVERHEAD_TOKENS = 2_000;
// The format as plain JSON, without the helper's own parsing: an unreadable reply is then no reply, read here, and
// what was billed for it is still charged (the helper would throw after the bill).
const FORMAT = JSON.parse(JSON.stringify(zodOutputFormat(PROPOSER_REPLY_SHAPE))) as { type: "json_schema"; schema: Record<string, unknown> };
const FORMAT_BYTES = Buffer.byteLength(JSON.stringify(FORMAT), "utf8");

export const MODEL_PROPOSER_INSTRUCTIONS = `You draft checks for a release-verification engine. You are given the lines of an approved criteria text and an inventory of the pages of a web application: for each page, a key standing for it ("page-1", ...) and its title, and the elements it shows that can be read, each with a locator, a kind and the words drawn near it (every number in them is masked as #, and where the input says "strict": true, no number is shown at all).

For each line that states a number a page should show, propose one check:
- "line": the line's number. "number": which number of that line is the expected value, counted from 1 (leave it out where the line states one).
- "observation": the page's key as "path", and the locator of the ONE listed element that shows that value, exactly as the inventory lists it.
- "steps": what is done and seen first, on the way, in sequence. A check must see the state the page is in before the value it reads: a "see" step (with the page's key as "path") reads another listed element of the same page, and its "value" says where the value it must show comes from. {"from":"quote","number":n}: n is another number the checked line itself states, as that starting state, never the number the check reads and never another answer the line expects. Only such a check can be proposed. Where the checked line states its starting state only in words, or the steps before the "see" bring it about, give that value as {"from":"literal","value":...} and say in the rationale which words or steps fix it: such a check is not proposed, it waits for a person to confirm the value and record its basis. A value another line of the criteria text states is that statement's expected answer, never this check's starting state. Where nothing in the checked line or the steps fixes the starting state, propose no check for that line: say so in "notProposed" with "no-condition-value".
- "setup": {"kind":"fresh-browser"}. "id": a short name of letters, digits, "-" and "_". "rationale": one or two sentences on why that element, in plain words, with no number in them.

You may propose the journey a user would take before the check reads, across pages, as steps before the "see" steps: "open" a page (its key); "fill" a listed field with {"from":"literal","text":...} (never a password, a key or another secret); "act" on a listed button or link, with "expects" your suggestion of what pressing it sends: {"write":"none"}, or {"write":"one","method":...,"path":<the key of the page it is sent to>}. Such a check is never run as you propose it: a person is shown it as an unapproved suggestion, and approves its journey, each text it types and each write it expects, or does not. A text you type is your suggestion, never an expected value.
Never invent a value: a check's expected value is a number the checked line states, and a condition's value is another number it states or a starting state its words or the steps fix. Never choose an element the inventory does not list.
Where the input says "strict": true, its pages were read signed in, and only what the owner allows is shown of them: elements found by a test id, or by a role named only with words of the criteria text; and of the words near an element and of a page's title, only words of the criteria text. Every other element is left out, and every other word is left out. Do not guess at what is left out.
For a line you cannot propose a check for, say so in "notProposed", with "reason" one of: "no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value", and a short "note".
Answer with the JSON object only.`;

/** The system text of the one repair: the instructions, and what the repair is. */
export const MODEL_PROPOSER_REPAIR_INSTRUCTIONS = `${MODEL_PROPOSER_INSTRUCTIONS}\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep, with its reasons. Answer for those only.`;

/**
 * The instructions for an input that says "strict": true, whose pages were read after an approved journey, in its
 * browser, signed in (`afterJourney`). Such a check that only opens pages and reads is carried out after that journey,
 * and needs no condition of its own: the journey's are its conditions (the owner's decision D1, 5 December 2026:
 * "An approved journey can serve as a condition for a subsequent read, provided it independently establishes the
 * required application state. The read must not depend on another check producing its expected value."). So the
 * sentences of the other instructions that ask every check to see a value first are not in these. The model is not
 * told which journey it is, and chooses none: code writes what a check is carried out after, from the inventory and
 * the journey's binding, and holds each check to the rules of the two together. Nothing of the journey is in these
 * words: they say that the model is not told which element the journey's own check reads, or anything else of the
 * journey; that a check that breaks a rule of the two is not kept and is never handed back, and nothing is said of
 * it (the owner's decision of 5 December 2026 on repair requests: "Close the path that allows the model to validate
 * its own guesses."); and that a check resting on another line's figure or a value of the model's own waits for a
 * person, without those rules asked of it while drafting.
 */
export const MODEL_PROPOSER_STRICT_INSTRUCTIONS = `You draft checks for a release-verification engine. You are given the lines of an approved criteria text and an inventory of the pages of a web application: for each page, a key standing for it ("page-1", ...) and its title, and the elements it shows that can be read, each with a locator, a kind and the words drawn near it (no number of a page is shown at all).

The input says "strict": true: its pages were read after an approved journey, in that journey's browser, signed in. Only what the owner allows is shown of them: elements found by a test id, or by a role named only with words of the criteria text; and of the words near an element and of a page's title, only words of the criteria text. Every other element is left out, and every other word is left out. Do not guess at what is left out. You are not shown the journey, and you do not choose it.

For each line that states a number a page should show, propose one check:
- "line": the line's number. "number": which number of that line is the expected value, counted from 1 (leave it out where the line states one).
- "observation": the page's key as "path", and the locator of the ONE listed element that shows that value, exactly as the inventory lists it.
- "steps": "open" the page the value is read on (its key as "path"). A check that only opens pages and reads is carried out after the approved journey, in its browser: the journey's steps and conditions establish the state the page is in, so the check needs no "see" step of its own. If it has one, a "see" step (with the page's key as "path") reads another listed element of the same page, and its "value" is {"from":"quote","number":n}: n is another number the checked line itself states, never the number the check reads. A value another line of the criteria text states is that statement's expected answer, never this check's: a check that sees one, or a value of your own ({"from":"literal","value":...}), is not proposed, it waits for a person.
- "setup": {"kind":"fresh-browser"}. "id": a short name of letters, digits, "-" and "_". "rationale": one or two sentences on why that element, in plain words, with no number in them.

A check that types into a field or presses something ("fill" a listed field with {"from":"literal","text":...}, never a password, a key or another secret; "act" on a listed button or link, with "expects" {"write":"none"} or {"write":"one","method":...,"path":<the key of the page it is sent to>}) is a journey of its own: it is not carried out after the approved journey, and it is never proposed as you write it. A person is shown it as an unapproved suggestion, and approves each step, each text it types and each write it expects, or does not.
The approved journey has a check of its own, and you are not told which element that check reads or which value it expects, nor what else the journey sees or types. The engine holds a check that only opens pages and reads, and sees no value but those its own line states, to the rules of a check and the journey it is carried out after: one that breaks such a rule is not kept, it is not handed back to you, and nothing is said of it, so the one repair never names such a rule. A check that sees another line's figure or a value of your own is not held to those rules here: it waits for a person, who states each such value, and the rules are asked of it after that, never in answer to you.
Never invent a value: a check's expected value is a number the checked line states. Never choose an element the inventory does not list.
For a line you cannot propose a check for, say so in "notProposed", with "reason" one of: "no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value", and a short "note".
A check that only opens pages and reads needs no "see" step, so "no-condition-value" is never the reason not to propose one: whether the journey brings about the state its line's value holds under is for whoever approves it to affirm. "no-condition-value" is for a line whose value holds only under a condition that a check's own steps would have to bring about, by typing or pressing, where the line states no other number for that check to see: such a check is a journey of its own, and must see a value first.
Answer with the JSON object only.`;

/**
 * The system text of the one repair of a strict input: its instructions, and what the repair is. "notKept" holds only
 * what was not kept for a reason the model can check against what it is sent (the owner's decision of 5 December
 * 2026 on repair requests), and these words say so.
 */
export const MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS = `${MODEL_PROPOSER_STRICT_INSTRUCTIONS}\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep for a reason you can check against what you were given, with its reasons. A check that was not kept for a rule of a check and the journey it is carried out after, or for anything else you are not given, is not in it, and nothing is said of it. Answer for those listed only.`;

/** Whether what a model is given of an input is the strict view, by the one rule `modelInputOf` uses: its inventory was taken after an approved journey. */
const strictInput = (input: DraftInput) => input.inventory.afterJourney !== undefined;

/** What stands for the one part of the repair a reply decides, and for the key, in what is printed and approved: see paid-request/rules.mjs. */
export { KEY_STANDS_FOR, NOT_KEPT_STANDS_FOR };

/**
 * How the model is asked to think: adaptive thinking, at effort "medium". Fixed here, and in the request body as it
 * is printed and approved ("thinking", "output_config.effort"). Another effort is the owner's to ask for. (Thinking
 * is not turned off: Sonnet 5.5 and Opus 5.5 refuse that.) Thinking is output, within the same most output, so the
 * worst case of an ask is what it was.
 */
const THINKING = { type: "adaptive" } as const;
const EFFORT = "medium" as const;

/** The request one ask sends, as the client is handed it. `askBody` is what the client writes of it. */
function askParams(model: string, system: string, user: string) {
  return { model, max_tokens: MODEL_PROPOSER_MAX_OUTPUT_TOKENS, system, messages: [{ role: "user" as const, content: user }], thinking: THINKING, output_config: { effort: EFFORT, format: FORMAT } };
}

/**
 * The request body one ask sends, byte for byte: the client writes its request as JSON, with `stream` after the
 * fields it was handed (it streams). Every attempt of the ask sends these same bytes. This builds the body to be
 * printed and approved; what is sent is held to the approved fingerprint where it is sent (paid-request/).
 */
export function askBody(model: string, system: string, user: string): string {
  return JSON.stringify({ ...askParams(model, system, user), stream: true });
}

// ---- the one way a request leaves ----------------------------------------------------

/** The one address a request is sent to, and the API version it is sent with: see paid-request/rules.mjs. */
export { MODEL_API_URL, MODEL_API_VERSION };

/**
 * What the installed model client reads from the environment that could change where a request goes, how it is
 * authenticated, or what it carries (headers of its own, a tracer's, or a tracer that keeps its content): its
 * address, custom headers, a token in place of the key, a profile or configuration directory, an organization or
 * workspace, a federated identity, and its tracing. The client only builds the body and reads the answer here: it
 * is given its address, a stand-in for the key and its tracing itself, and what it would send is not sent (the
 * sending process writes the request). A paid run is refused all the same while any of these is set, by name, its
 * value never read out. The key is ANTHROPIC_API_KEY, which the paid run alone reads.
 * Read by the client and not listed: its logging level (set to "off" here), a key for webhooks it is not asked to
 * check, and what only its credential lookup reads (HOME and the like), which a key given in code skips.
 */
export const MODEL_CLIENT_ENVIRONMENT: readonly string[] = Object.freeze([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_SCOPE",
  "ANTHROPIC_OPEN_TELEMETRY",
  "ANTHROPIC_OPEN_TELEMETRY_PROPAGATION",
  "ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE",
  "ANTHROPIC_OPEN_TELEMETRY_TRACES_MAX_CONTENT_BYTES",
]);

/** What one ask's request is held to: the approved fingerprint of the first ask's whole request, or of the repair's with its "notKept" standing as NOT_KEPT_STANDS_FOR. */
export type { HeldTo };

/** Why a request was not sent, in fixed words: here, or (the rest) where it is held to its fingerprint (paid-request/rules.mjs). */
export const NOT_SENT = {
  address: "the request was not sent: it is not a POST to the model API's messages address with nothing after it, with a body of text",
  outsideAnAsk: "the request was not sent: it is not the one request of an attempt of an ask",
  ...REQUEST_NOT_SENT,
} as const;

/** A request that was not sent, and why, in fixed words: nothing of it left this process, so nothing of it is charged. */
export class NotSent extends Error {}

/** Where a request that may be sent is handed: the sending process (paid-request/transport.ts), or a stand-in in the tests. */
export type { Transport };

/**
 * What of a request the model client would send is taken: its body, if it is a POST to MODEL_API_URL with nothing
 * after it and a body of text, and the signal that aborts it. Nothing else of it is used: its headers and whatever
 * else the client asks of the connection are not sent (the sending process writes the request as rules.mjs builds
 * it), so nothing put into them, by the environment or otherwise, reaches the API.
 */
export function requestOf(url: unknown, init: unknown): { body: string; signal: AbortSignal | undefined } | { notSent: string } {
  if (url !== MODEL_API_URL || typeof init !== "object" || init === null) return { notSent: NOT_SENT.address };
  const { method, body, signal } = init as RequestInit;
  if (method !== "POST" || typeof body !== "string") return { notSent: NOT_SENT.address };
  return { body, signal: signal instanceof AbortSignal ? signal : undefined };
}

/**
 * One ask as it would be sent: its system and user texts, its exact request body, the whole request as it is
 * written to the connection with KEY_STANDS_FOR in place of the key, that request's fingerprint (its SHA-256), and
 * what the page keys stand for.
 */
export type Ask = { system: string; user: string; body: string; request: string; sha256: string; paths: Map<string, string> };

const askOf = (model: string, system: string, user: string, paths: Map<string, string>): Ask => {
  const body = askBody(model, system, user);
  return { system, user, body, request: requestText(KEY_STANDS_FOR, body), sha256: requestFingerprint(body), paths };
};

/**
 * The first ask of a draft: undefined if the inventory is not what its hash says it is (then nothing is asked). Of
 * a strict input, its system text is the strict instructions.
 */
export function firstAskOf(model: string, input: DraftInput): Ask | undefined {
  const sent = modelInputOf(input);
  return sent === undefined ? undefined : askOf(model, strictInput(input) ? MODEL_PROPOSER_STRICT_INSTRUCTIONS : MODEL_PROPOSER_INSTRUCTIONS, sent.text, sent.paths);
}

/**
 * The repair ask: the first ask's user text with `notKept` after it, and the repair's system text. With
 * NOT_KEPT_STANDS_FOR as `notKept`, it is the repair as it is approved: everything but that list is fixed.
 */
export function repairAskOf(model: string, input: DraftInput, notKept: unknown): Ask | undefined {
  const sent = modelInputOf(input);
  return sent === undefined ? undefined : askOf(model, strictInput(input) ? MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS : MODEL_PROPOSER_REPAIR_INSTRUCTIONS, JSON.stringify({ ...(JSON.parse(sent.text) as object), notKept }), sent.paths);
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
  // Pages read signed in, after an approved journey, are shown by the stricter filter (strict-view.ts: the strict
  // view, D1 of 4 December 2026).
  const strict = strictInput(input);
  const words = criteriaWords(input.criteria.text);
  const idWords: ReadonlySet<string> = new Set(input.testIdWords ?? []);
  const pages = input.inventory.pages
    .filter((page) => page.notTaken === undefined)
    .map((page, index) => {
      const key = `page-${index + 1}`;
      paths.set(key, page.path);
      if (!strict) {
        const elements = page.elements.filter((element) => !element.secretField && listable(element.locator)).map(({ locator, kind, nearbyText }) => ({ locator, kind, nearbyText: pageText(nearbyText, 1_000) }));
        return { path: key, title: pageText(page.title, 1_000), elements };
      }
      const shown = page.elements.filter((element) => listable(element.locator) && shownElement(element, words, idWords));
      const elements = shown.map(({ locator, kind, nearbyText }) => ({ locator, kind, nearbyText: criteriaWordsIn(pageText(nearbyText, 1_000), words) }));
      // How many were left out is not said: a count of a signed-in page's elements is a number of the page (of records, of lines).
      return { path: key, title: criteriaWordsIn(pageText(page.title, 1_000), words), elements };
    });
  return { text: JSON.stringify(strict ? { criteriaLines: lines, strict: true, pages } : { criteriaLines: lines, pages }), paths };
}

/** What a path a model gives that is not a page key stands as: no page has it, so nothing it names is found, and no path is confirmed by a guess. */
export const NOT_A_PAGE_KEY = "(not a page key)";

/** A reply with each page key put back as the path it stands for. Anything else given as a path stands as NOT_A_PAGE_KEY: no page has it. */
export function withPaths(reply: unknown, paths: ReadonlyMap<string, string>): unknown {
  if (typeof reply !== "object" || reply === null || !Array.isArray((reply as { proposals?: unknown }).proposals)) return reply;
  const put = (place: unknown) => {
    if (typeof place === "object" && place !== null && typeof (place as { path?: unknown }).path === "string") (place as { path: string }).path = paths.get((place as { path: string }).path) ?? NOT_A_PAGE_KEY;
  };
  // A copy as JSON makes it: no two places in it are one object, so each path is put back once.
  const copy = JSON.parse(JSON.stringify(reply)) as { proposals: unknown[] };
  for (const proposal of copy.proposals) {
    if (typeof proposal !== "object" || proposal === null) continue;
    put((proposal as { observation?: unknown }).observation);
    const steps = (proposal as { steps?: unknown }).steps;
    if (Array.isArray(steps))
      for (const step of steps) {
        put(step);
        // The page an act's expected write is sent to, named by its key too.
        if (typeof step === "object" && step !== null) put((step as { expects?: unknown }).expects);
      }
  }
  return copy;
}

/** What asks the model: one ask, with its instructions and its input, held to an approved fingerprint, giving back the reply as read, or nothing. */
export interface Asker {
  readonly model: string;
  ask(instructions: string, input: string, heldTo: HeldTo): Promise<unknown>;
}

/** Whether a failed attempt may be made once more: a lost connection, a rate limit, an overload, or the server's own error. */
function retriable(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return !(error instanceof Anthropic.APIConnectionTimeoutError);
  if (error instanceof Anthropic.APIError) return error.status === 429 || error.status === 529 || (error.status !== undefined && error.status >= 500);
  return false;
}

/** What the model client is given in place of the key: it never holds the key, since nothing it would send is sent. */
const CLIENT_KEY = "the-key-is-not-given-to-the-client";

/** One ask at a time in this process, whichever asker makes it. */
let asking = false;

/** The attempt being made: what its body is held to, whether its one request was handed over to be sent, and why not. */
type Sending = { heldTo: HeldTo; handedOver: boolean; notSent?: string };

/**
 * Asks the model API, within a budget, in the "draft" stage of it.
 * - The model must be one the price list names: what it costs is then known.
 * - Before EACH attempt, its worst case must fit what is left: the prompt counted as one token a byte (a token is
 *   never shorter than a byte), with the reply's format and the API's own framing, all of it billed as a cache
 *   write; and the whole output allowance used.
 * - The client makes no attempt of its own (no retries in it). A second attempt is made only after a lost
 *   connection, a rate limit, an overload or a server error, and only if its own worst case still fits.
 * - An attempt whose request was handed over to be sent, and that fails or is aborted, is charged its worst case:
 *   whether, and how much, it was billed is not known. One that answers is charged what it was billed. One whose
 *   request was never handed over (refused below, or stopped before), or that the sending process did not send
 *   (it says so before it opens any connection), sent nothing, and is charged nothing.
 * - The whole ask is aborted at its deadline, before `draftChecks` stops waiting AT ITS DEFAULT WAIT. Whatever asks
 *   with a shorter wait must give a shorter `deadlineMs` (the command line, once wired, gives draftChecks' own).
 * - The client builds the body and reads the answer; it is given everything itself: its address, no key (a stand-in
 *   for it: the key, ANTHROPIC_API_KEY, handed in by the paid run, goes only to the sending process), no headers of
 *   its own, no tracing, no logging (nothing of a request or a reply is logged). And it has one way out, which takes
 *   only the body of what it would send (`requestOf`), holds it to the approved fingerprint (paid-request/rules.mjs)
 *   and hands it to the sending process, which holds it there again and writes the request itself. One that is not
 *   approved is not sent, and says why in fixed words; so does one the sending process did not send.
 */
export class ApiAsker implements Asker {
  private readonly client: Anthropic;
  private readonly apiKey: string;
  private readonly transport: Transport;
  private readonly deadlineMs: number;
  private started = 0;
  private sending: Sending | undefined;
  private readonly notSentReasons: string[] = [];

  /** How many attempts' requests were handed over to be sent: counted BEFORE they are sent, so one that is never answered is counted (and uncounted if the sending process sent nothing). */
  get attempts(): number {
    return this.started;
  }

  /** Whether an ask is still going (its request may be in flight, and billed). */
  get busy(): boolean {
    return asking;
  }

  /** Why each request that was not sent was not, in fixed words (NOT_SENT). */
  get notSent(): readonly string[] {
    return [...this.notSentReasons];
  }

  constructor(
    readonly model: string,
    private readonly budget: Budget,
    options: { apiKey: string; transport?: Transport; deadlineMs?: number },
  ) {
    if (!Object.hasOwn(MODEL_PRICES, model)) throw new BudgetExceeded(`the model "${model}" is not in the price list, so what a call to it costs is not known`);
    this.deadlineMs = Math.min(options.deadlineMs ?? MODEL_PROPOSER_DEADLINE_MS, MODEL_PROPOSER_DEADLINE_MS);
    this.apiKey = options.apiKey;
    this.transport = options.transport ?? isolatedTransport;
    this.client = new Anthropic({
      // The client never holds the key: what it would send is not sent, and the key goes to the sending process alone.
      apiKey: CLIENT_KEY,
      authToken: null,
      webhookKey: null,
      baseURL: "https://api.anthropic.com",
      maxRetries: 0,
      logLevel: "off",
      openTelemetry: { traces: false, propagation: false },
      fetch: (url, init) => this.send(url, init),
    });
  }

  /**
   * The client's one way out: of what the client would send, the body alone is handed to the sending process, only
   * as the one request of an attempt, and only if it is the approved one. A request the sending process did not
   * send is, as one refused here, not counted as handed over.
   */
  private send(url: unknown, init: unknown): Promise<Response> {
    const sending = this.sending;
    const refuse = (reason: string) => {
      if (sending !== undefined && !sending.handedOver) sending.notSent = reason;
      return Promise.reject(new NotSent(reason));
    };
    if (sending === undefined || sending.handedOver) return refuse(NOT_SENT.outsideAnAsk);
    const taken = requestOf(url, init);
    if ("notSent" in taken) return refuse(taken.notSent);
    const checked = checkRequest(this.apiKey, taken.body, sending.heldTo);
    if ("notSent" in checked) return refuse(checked.notSent);
    sending.handedOver = true;
    this.started++;
    // A transport that could not even begin (it threw before it gave back a promise) sent nothing.
    let pending: Promise<Response>;
    try {
      pending = this.transport({ key: this.apiKey, body: taken.body, heldTo: sending.heldTo }, taken.signal);
    } catch {
      pending = Promise.reject(new RefusedBeforeSending(ENDED_BEFORE_SENDING));
    }
    return pending.catch((error: unknown) => {
      // Nothing left the machine: as if it had been refused here.
      if (error instanceof RefusedBeforeSending) {
        sending.handedOver = false;
        this.started--;
        sending.notSent = error.message;
        throw new NotSent(error.message);
      }
      throw error;
    });
  }

  /** The most one attempt can cost. */
  worstCase(instructions: string, input: string): number {
    const promptTokens = Buffer.byteLength(instructions, "utf8") + Buffer.byteLength(input, "utf8") + FORMAT_BYTES + PROMPT_OVERHEAD_TOKENS;
    return Budget.worstCase(this.model, promptTokens, MODEL_PROPOSER_MAX_OUTPUT_TOKENS);
  }

  async ask(instructions: string, input: string, heldTo: HeldTo): Promise<unknown> {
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
        const sending: Sending = { heldTo, handedOver: false };
        this.sending = sending;
        try {
          const stream = this.client.messages.stream(askParams(this.model, instructions, input), { signal: abort.signal, maxRetries: 0 });
          response = await stream.finalMessage();
        } catch (error) {
          // Nothing was handed over to be sent: nothing could be billed, and nothing is charged or tried again.
          if (!sending.handedOver) {
            if (sending.notSent === undefined) throw error;
            this.notSentReasons.push(sending.notSent);
            this.budget.noteError(`${sending.notSent}; nothing is charged`);
            throw new NotSent(sending.notSent);
          }
          this.budget.chargeUnknown(worst);
          this.budget.noteError(`${describeApiError(error)}; charged as its worst case ($${worst.toFixed(4)}), since what was billed is not known`);
          if (attempt < MODEL_PROPOSER_ATTEMPTS && !abort.signal.aborted && retriable(error)) continue;
          throw error;
        } finally {
          this.sending = undefined;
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

/** What the owner approved the model to be sent, by the fingerprints of the requests (paid-approval.ts). */
export type ApprovedAsks = { modelInputSha256: string; modelRepairTemplateSha256: string };

/**
 * The model as a proposer. It COSTS MONEY to ask (`paid: true`), so `draftChecks` refuses it without the owner's
 * approval, and refuses it unless what it holds its requests to (`approved`) is what that approval binds. It is
 * asked at most twice for one draft (once, and once to repair what was not kept), each ask at most
 * MODEL_PROPOSER_ATTEMPTS attempts, every attempt within the budget. Each ask is handed to the asker with the
 * fingerprint its request is held to as it is sent: the first ask's whole request, and the repair's with its list of
 * what was not kept standing as NOT_KEPT_STANDS_FOR. An ask that, built here, is already not the approved one is not asked at
 * all (it throws: the draft has no reply). Its reply is handed back with the page keys put back as paths: the engine
 * judges every entry of it, as it judges any proposer's.
 */
export class ModelProposer implements Proposer {
  readonly kind = "model" as const;
  readonly paid = true as const;
  readonly label: string;
  /** The model asked: what the owner's approval must name. */
  readonly model: string;
  /** The fingerprints every request is held to: what `draftChecks` holds to the approval it is given. */
  readonly approved: Readonly<ApprovedAsks>;

  constructor(
    private readonly asker: Asker,
    approved: ApprovedAsks,
  ) {
    this.model = asker.model;
    this.approved = Object.freeze({ modelInputSha256: approved.modelInputSha256, modelRepairTemplateSha256: approved.modelRepairTemplateSha256 });
    this.label = `a model (${asker.model}), asked once, and once more to repair what was not kept`;
  }

  async propose(input: DraftInput): Promise<unknown> {
    const ask = firstAskOf(this.model, input);
    if (ask === undefined) return undefined;
    if (ask.sha256 !== this.approved.modelInputSha256) throw new Error("the first ask is not the approved one, and was not asked");
    return withPaths(await this.asker.ask(ask.system, ask.user, { firstAskSha256: this.approved.modelInputSha256 }), ask.paths);
  }

  async repair(input: DraftInput, rejected: readonly Rejected[]): Promise<unknown> {
    // With the one part the first reply decides standing as a fixed text, it must be the approved template.
    if (repairAskOf(this.model, input, NOT_KEPT_STANDS_FOR)?.sha256 !== this.approved.modelRepairTemplateSha256) throw new Error("the repair ask is not built as approved, and was not asked");
    // The engine's reasons name a step or a field ("step 2 names a page..."), never a page's path.
    const notKept = rejected.map(({ id, line, reasons }) => ({ id, line, reasons }));
    const ask = repairAskOf(this.model, input, notKept);
    if (ask === undefined) return undefined;
    return withPaths(await this.asker.ask(ask.system, ask.user, { repairTemplateSha256: this.approved.modelRepairTemplateSha256 }), ask.paths);
  }
}
