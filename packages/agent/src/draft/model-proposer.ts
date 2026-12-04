// A proposer that asks a model: what it sends, how it asks, and how much it may spend. Asked only by a paid run under
// the owner's approval file, which binds the exact request body of the first ask, and the repair ask's body but for
// the one part built from the first reply. `askBody`, `firstAskOf` and `repairAskOf` build those bodies for printing
// and for the approval. What holds the bytes actually sent is the client's one way out (`checkedRequest`): every
// request is held there, as it is about to be sent, to the one address, the headers the engine sends and the
// approved hash of its own body; one that differs in anything is not sent.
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

export const MODEL_PROPOSER_INSTRUCTIONS = `You draft checks for a release-verification engine. You are given the lines of an approved criteria text and an inventory of the pages of a web application: for each page, a key standing for it ("page-1", ...) and its title, and the elements it shows that can be read, each with a locator, a kind and the words drawn near it (every number in them is masked as #).

For each line that states a number a page should show, propose one check:
- "line": the line's number. "number": which number of that line is the expected value, counted from 1 (leave it out where the line states one).
- "observation": the page's key as "path", and the locator of the ONE listed element that shows that value, exactly as the inventory lists it.
- "steps": what is done and seen first, on the way, in sequence. A check must see at least one stated value before it reads: a "see" step (with the page's key as "path") reads another listed element of the same page, and its "value" says where the value it must show comes from: {"from":"line","line":<another line>,"number":<which number of it>} when another line of the criteria text states it, or {"from":"quote","number":n} when the checked line itself states it. Do not give a value of your own ({"from":"literal"}) unless no line states one: such a check is not proposed, it waits for a person to state the value.
- "setup": {"kind":"fresh-browser"}. "id": a short name of letters, digits, "-" and "_". "rationale": one or two sentences on why that element, in plain words, with no number in them.

You may propose the journey a user would take before the check reads, across pages, as steps before the "see" steps: "open" a page (its key); "fill" a listed field with {"from":"literal","text":...} (never a password, a key or another secret); "act" on a listed button or link, with "expects" your suggestion of what pressing it sends: {"write":"none"}, or {"write":"one","method":...,"path":<the key of the page it is sent to>}. Such a check is never run as you propose it: a person is shown it as an unapproved suggestion, and approves its journey, each text it types and each write it expects, or does not. A text you type is your suggestion, never an expected value.
Never invent a value: the only values are the numbers the criteria lines state. Never choose an element the inventory does not list.
Where the input says "strict": true, its pages were read signed in, and only what the owner allows is shown of them: elements found by a test id, or by a role named only with words of the criteria text; and of the words near an element and of a page's title, only words of the criteria text. Every other element is left out, and every other word is left out. Do not guess at what is left out.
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
 * printed and approved; what is sent is held to the approved hash where it is sent (`checkedRequest`).
 */
export function askBody(model: string, system: string, user: string): string {
  return JSON.stringify({ ...askParams(model, system, user), stream: true });
}

// ---- the one way a request leaves ----------------------------------------------------

/** The one address a request is sent to: the model API's messages, over https, with nothing after it. */
export const MODEL_API_URL = "https://api.anthropic.com/v1/messages";
/** The API version every request is sent with, and the one anthropic-* header there is. --print-model-input prints it. */
export const MODEL_API_VERSION = "2026-10-21";
/** The client's own name and version, as it sends them: the client is pinned to this version (package.json). */
const CLIENT_USER_AGENT = "Anthropic/JS 1.10.0";

/**
 * What the installed model client reads from the environment that could change where a request goes, how it is
 * authenticated, or what it carries (headers of its own, a tracer's, or a tracer that keeps its content): its
 * address, custom headers, a token in place of the key, a profile or configuration directory, an organization or
 * workspace, a federated identity, and its tracing. The client here is given its address, its key and its tracing
 * itself, and every request is held to what may be sent; a paid run is refused all the same while any of these is
 * set, by name, its value never read out. The key is ANTHROPIC_API_KEY, which the paid run alone reads.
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

/**
 * What Node itself reads that could send a request elsewhere than the model API, accept a certificate it did not
 * verify, or write the keys of its connection where they could be read: NODE_TLS_REJECT_UNAUTHORIZED (verification
 * turned off), NODE_USE_ENV_PROXY, and, in NODE_OPTIONS or the options Node was started with, --use-env-proxy (each
 * routes the request through the proxy HTTPS_PROXY names, where it could be read and changed after the engine
 * checked it), --tls-keylog, and a configuration file of Node's (--experimental-config-file,
 * --experimental-default-config-file), which can set either without its being among the options. An option is
 * found as Node reads it: NODE_OPTIONS split at spaces outside quotes, quotes dropped, and "_" in an option's name
 * read as "-". Node finds the two configuration-file options, and an environment file of its own (--env-file,
 * whose NODE_OPTIONS it applies), not as it reads its options but among all of the process's arguments, those after
 * the script too; so they are looked for there, likewise, on any argument that starts with their name (more than
 * Node reads: see `NODE_CONFIG_FILE_OPTIONS`). This holds only against a file that loads no code: one that also has
 * Node load code first can take its own argument out of what the engine reads, as any code loaded first can (below),
 * so the owner runs exactly the command shown, with nothing added before or after it. A paid run is refused while
 * any is set, by name, its value never read out. And whatever turns a proxy on, a request is not sent while the network's own fetch is set
 * to send it through anything but its plain agent (`plainDispatcher`). Not refused, and the machine's own
 * (docs/design/DRAFTED-CHECKS.md): which certificate authorities it trusts, and code it is told to load first.
 */
export const NODE_NETWORK_ENVIRONMENT: readonly string[] = Object.freeze(["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_USE_ENV_PROXY"]);
/** The options of Node that refuse a paid run, by the name Node reads them by. */
export const NODE_NETWORK_OPTIONS: readonly string[] = Object.freeze(["--use-env-proxy", "--tls-keylog", "--experimental-config-file", "--experimental-default-config-file"]);

/** NODE_OPTIONS as Node splits it: at a space outside quotes; a quote toggles quoting and is dropped; inside quotes, a backslash keeps the next character. */
export function nodeOptionTokens(value: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let quoted = false;
  let started = false;
  for (let at = 0; at < value.length; at++) {
    const character = value[at]!;
    if (character === "\\" && quoted && at + 1 < value.length) {
      token += value[++at];
      started = true;
    } else if (character === '"') {
      quoted = !quoted;
      started = true;
    } else if (character === " " && !quoted) {
      if (started) tokens.push(token);
      token = "";
      started = false;
    } else {
      token += character;
      started = true;
    }
  }
  if (started) tokens.push(token);
  return tokens;
}

/** An option's name as Node reads it: what comes before any "=", with "_" read as "-". */
const optionName = (token: string) => {
  const name = token.split("=")[0]!;
  return name.startsWith("--") ? `--${name.slice(2).replaceAll("_", "-")}` : name;
};

/**
 * The options that tell Node to read a configuration file of its own. Node's reader of such a file looks for them
 * among all of the process's arguments, after the script as well as before it: `--experimental-default-config-file`
 * by the start of its name (`--experimental-default-config-file-x` reads one too), `--experimental-config-file` by
 * its whole name, with its value after "=" or as the next argument. Any argument that starts with either name is
 * refused, which is more than Node reads and so errs on the side of refusing.
 */
const NODE_CONFIG_FILE_OPTIONS: readonly string[] = Object.freeze(["--experimental-config-file", "--experimental-default-config-file"]);

/**
 * The option that tells Node to read an environment file (`--env-file`, `--env-file-if-exists`). Node looks for it
 * among the process's arguments up to "--", after the script too. From one after the script it applies the file's
 * NODE_OPTIONS and leaves the environment the engine reads as it was; so any argument that starts with it is
 * refused. (From one before the script, the file's variables show in the environment, and are checked there.)
 */
export const NODE_ENV_FILE_OPTION = "--env-file";

/**
 * What of Node's own settings, by name, would let a request be routed or read elsewhere: none means none.
 * `execArgv` is the options Node was started with (process.execArgv); `argv` is all of the process's arguments
 * (process.argv), in which Node's readers of a configuration file and of an environment file look for the options
 * that name one. Both are required: one left out would not be looked in.
 */
export function nodeNetworkSteering(environment: Readonly<Record<string, string | undefined>>, execArgv: readonly string[], argv: readonly string[]): string[] {
  const set = NODE_NETWORK_ENVIRONMENT.filter((name) => environment[name] !== undefined);
  const inOptions = new Set(nodeOptionTokens(environment.NODE_OPTIONS ?? "").map(optionName));
  const started = new Set(execArgv.map(optionName));
  const startsWithName = (option: string) => (token: string) => token.startsWith(option) || optionName(token).startsWith(option);
  for (const option of NODE_NETWORK_OPTIONS) if (inOptions.has(option)) set.push(`${option} in NODE_OPTIONS`);
  for (const option of NODE_NETWORK_OPTIONS) if (started.has(option) || (NODE_CONFIG_FILE_OPTIONS.includes(option) && execArgv.some(startsWithName(option)))) set.push(`${option} among the options Node was started with`);
  for (const option of NODE_CONFIG_FILE_OPTIONS) if (argv.some(startsWithName(option))) set.push(`${option} among the process's arguments`);
  if (argv.some(startsWithName(NODE_ENV_FILE_OPTION))) set.push(`${NODE_ENV_FILE_OPTION} among the process's arguments`);
  return set;
}

/** Where the network's own fetch keeps what it sends requests through, for the whole process. */
const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");

/** Whether the network's own fetch would send a request through its plain agent: none set yet, or its own Agent; not a proxy or another dispatcher set for the process. */
export function plainDispatcher(): boolean {
  const dispatcher = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER];
  return dispatcher === undefined || (typeof dispatcher === "object" && dispatcher !== null && Object.getPrototypeOf(dispatcher)?.constructor?.name === "Agent");
}

/** What one ask's request body is held to: the approved hash of the first ask's whole body, or of the repair's with its "notKept" standing as NOT_KEPT_STANDS_FOR. */
export type HeldTo = { firstAskSha256: string } | { repairTemplateSha256: string };

/** Why a request was not sent, in fixed words. */
export const NOT_SENT = {
  address: "the request was not sent: it is not a POST to the model API's messages address with nothing after it",
  connection: "the request was not sent: it asks for something of the connection besides its method, headers, body and signal",
  header: "the request was not sent: it carries a header the engine does not send, or one of its headers with another value, or lacks one",
  body: "the request was not sent: its body is not the approved one",
  outsideAnAsk: "the request was not sent: it is not the one request of an attempt of an ask",
  dispatcher: "the request was not sent: the network's own fetch is set to send it through something other than its plain agent (a proxy, among others)",
} as const;

/** A request that was not sent, and why, in fixed words: nothing of it left this process, so nothing of it is charged. */
export class NotSent extends Error {}

/** Where a request that may be sent is handed: the network's own fetch, or a stand-in in the tests. */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** The headers the engine sends, each with the one value it may have; and the client's own, which say its platform, versions, retry count and timeout. */
const fixedHeaders = (apiKey: string) =>
  new Map([
    ["content-type", "application/json"],
    ["accept", "application/json"],
    ["authorization", `Bearer ${apiKey}`],
    ["anthropic-version", MODEL_API_VERSION],
    ["user-agent", CLIENT_USER_AGENT],
  ]);
/**
 * The client's own headers, by their exact names, each with what its value may be: the nine the pinned client sends
 * with a streamed message (its language, version and helper, its retry count and timeout, and the platform it runs
 * on). No other x-stainless-* header is sent.
 */
const PLATFORM = /^[A-Za-z0-9._:-]{1,64}$/;
const CLIENTS_OWN = new Map<string, RegExp>([
  ["x-stainless-lang", /^js$/],
  ["x-stainless-package-version", /^1\.10\.0$/],
  ["x-stainless-helper-method", /^stream$/],
  ["x-stainless-retry-count", /^0$/],
  ["x-stainless-timeout", /^[0-9]{1,7}$/],
  ["x-stainless-os", PLATFORM],
  ["x-stainless-arch", PLATFORM],
  ["x-stainless-runtime", PLATFORM],
  ["x-stainless-runtime-version", PLATFORM],
]);
const clientsOwn = (name: string, value: string) => CLIENTS_OWN.get(name)?.test(value) === true;

/** A list of what was not kept as the repair's approval describes it: entries of an id, a line and the engine's reasons, nothing else. */
const notKeptList = (value: unknown) =>
  Array.isArray(value) &&
  value.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const { id, line, reasons, ...rest } = entry as Record<string, unknown>;
    return Object.keys(rest).length === 0 && typeof id === "string" && (line === undefined || Number.isSafeInteger(line)) && Array.isArray(reasons) && reasons.every((reason) => typeof reason === "string");
  });

/** Whether these bytes are the body the approval binds: by its hash, or (the repair) by its template's, its bytes being exactly what JSON writes of it. */
function approvedBody(body: string, heldTo: HeldTo): boolean {
  if ("firstAskSha256" in heldTo) return sha256Hex(body) === heldTo.firstAskSha256;
  try {
    const sent = JSON.parse(body) as { messages?: unknown };
    if (JSON.stringify(sent) !== body || !Array.isArray(sent.messages) || sent.messages.length !== 1) return false;
    const message = sent.messages[0] as { content?: unknown };
    if (typeof message !== "object" || message === null || typeof message.content !== "string") return false;
    const user = JSON.parse(message.content) as Record<string, unknown>;
    if (typeof user !== "object" || user === null || JSON.stringify(user) !== message.content || !notKeptList(user.notKept)) return false;
    const template = JSON.stringify({ ...sent, messages: [{ ...message, content: JSON.stringify({ ...user, notKept: NOT_KEPT_STANDS_FOR }) }] });
    return sha256Hex(template) === heldTo.repairTemplateSha256;
  } catch {
    return false;
  }
}

/**
 * A request as it may be sent, built anew from exactly what was checked; or why it may not be. It may be sent only
 * as a POST to MODEL_API_URL with nothing after it; asking nothing of the connection but its method, headers, body
 * and signal; with the headers the engine sends, each with its one value (the key's as "Bearer <key>"), and the
 * client's own x-stainless-* headers by their nine names (CLIENTS_OWN), and no other (no anthropic-beta, no anthropic-workspace-id, no other
 * anthropic-*); and with a body that is text, whose bytes are the approved ones.
 */
export function checkedRequest(url: unknown, init: unknown, apiKey: string, heldTo: HeldTo): { url: string; init: RequestInit } | { notSent: string } {
  if (url !== MODEL_API_URL || typeof init !== "object" || init === null) return { notSent: NOT_SENT.address };
  const { method, headers, body, signal, ...rest } = init as RequestInit;
  if (method !== "POST") return { notSent: NOT_SENT.address };
  if (Object.keys(rest).length > 0 || (signal !== undefined && signal !== null && !(signal instanceof AbortSignal))) return { notSent: NOT_SENT.connection };
  let sent: Headers;
  try {
    sent = new Headers(headers);
  } catch {
    return { notSent: NOT_SENT.header };
  }
  const fixed = fixedHeaders(apiKey);
  for (const [name, value] of sent) if (fixed.has(name) ? fixed.get(name) !== value : !clientsOwn(name, value)) return { notSent: NOT_SENT.header };
  if ([...fixed.keys()].some((name) => !sent.has(name))) return { notSent: NOT_SENT.header };
  if (typeof body !== "string" || !approvedBody(body, heldTo)) return { notSent: NOT_SENT.body };
  return { url: MODEL_API_URL, init: { method: "POST", headers: sent, body, ...(signal ? { signal } : {}) } };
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
  // Pages read signed in, after an approved journey, are shown by the stricter filter (strict-view.ts, D1).
  const strict = input.inventory.afterJourney !== undefined;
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

/** What asks the model: one ask, with its instructions and its input, held to an approved hash, giving back the reply as read, or nothing. */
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
 *   request was never handed over (refused below, or stopped before) sent nothing, and is charged nothing.
 * - The whole ask is aborted at its deadline, before `draftChecks` stops waiting AT ITS DEFAULT WAIT. Whatever asks
 *   with a shorter wait must give a shorter `deadlineMs` (the command line, once wired, gives draftChecks' own).
 * - The client is given everything itself: its address, the key (ANTHROPIC_API_KEY, handed in by the paid run, and no
 *   token in its place), no headers of its own, no tracing, no logging (nothing of a request or a reply is logged).
 *   And it has one way out, which holds each request, as it is about to be sent, to what may be sent
 *   (`checkedRequest`): one that is not is not sent, and says why in fixed words.
 */
export class ApiAsker implements Asker {
  private readonly client: Anthropic;
  private readonly apiKey: string;
  private readonly transport: Transport;
  /** Whether requests go out by the network's own fetch (not a stand-in), and so through the process's dispatcher. */
  private readonly ownFetch: boolean;
  private readonly deadlineMs: number;
  private started = 0;
  private sending: Sending | undefined;
  private readonly notSentReasons: string[] = [];

  /** How many attempts' requests were handed over to be sent: counted BEFORE they are sent, so one that is never answered is counted. */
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
    this.ownFetch = options.transport === undefined;
    this.transport = options.transport ?? ((url, init) => fetch(url, init));
    this.client = new Anthropic({
      apiKey: options.apiKey,
      authToken: null,
      webhookKey: null,
      baseURL: "https://api.anthropic.com",
      maxRetries: 0,
      logLevel: "off",
      openTelemetry: { traces: false, propagation: false },
      fetch: (url, init) => this.send(url, init),
    });
  }

  /** The client's one way out: a request is handed to the transport only as it was checked, and only as the one request of an attempt. */
  private send(url: unknown, init: unknown): Promise<Response> {
    const sending = this.sending;
    let checked: ReturnType<typeof checkedRequest> = sending === undefined || sending.handedOver ? { notSent: NOT_SENT.outsideAnAsk } : checkedRequest(url, init, this.apiKey, sending.heldTo);
    // Through the network's own fetch, only by its plain agent: never a proxy, however one was turned on.
    if (!("notSent" in checked) && this.ownFetch && !plainDispatcher()) checked = { notSent: NOT_SENT.dispatcher };
    if ("notSent" in checked) {
      if (sending !== undefined && !sending.handedOver) sending.notSent = checked.notSent;
      return Promise.reject(new NotSent(checked.notSent));
    }
    sending!.handedOver = true;
    this.started++;
    return this.transport(checked.url, checked.init);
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

/** What the owner approved the model to be sent, by hash (paid-approval.ts). */
export type ApprovedAsks = { modelInputSha256: string; modelRepairTemplateSha256: string };

/**
 * The model as a proposer. It COSTS MONEY to ask (`paid: true`), so `draftChecks` refuses it without the owner's
 * approval, and refuses it unless what it holds its requests to (`approved`) is what that approval binds. It is
 * asked at most twice for one draft (once, and once to repair what was not kept), each ask at most
 * MODEL_PROPOSER_ATTEMPTS attempts, every attempt within the budget. Each ask is handed to the asker with the hash its
 * request body is held to as it is sent: the first ask's whole body, and the repair's body with its list of what was
 * not kept standing as NOT_KEPT_STANDS_FOR. An ask that, built here, is already not the approved one is not asked at
 * all (it throws: the draft has no reply). Its reply is handed back with the page keys put back as paths: the engine
 * judges every entry of it, as it judges any proposer's.
 */
export class ModelProposer implements Proposer {
  readonly kind = "model" as const;
  readonly paid = true as const;
  readonly label: string;
  /** The model asked: what the owner's approval must name. */
  readonly model: string;
  /** The hashes every request is held to: what `draftChecks` holds to the approval it is given. */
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
