import path from "node:path";
import vm from "node:vm";
import { errors as browserErrors, type BrowserContext, type ElementHandle, type Locator, type Page, type Request } from "playwright";
import { z } from "zod";
import { evaluateFormula, formulaVariables } from "../formula.ts";
import { reconcile, scaleUnclear } from "../units.ts";
import { ExecutorBlockedCause, SEQUENCE_KEPT, writeAllowed, type ApplicationError, type ErrorSignal, type AssertionResult, type Evidence, type Outcome, type Scenario, type SequenceObservation, type SequenceValue, type Step, type StepFailure } from "../schema.ts";
import { overlaps, readForms, type SecretVault } from "../secrets.ts";
import { engineFetch, type TargetAccess } from "../target-access.ts";
import { capturing, covering, evidencePicture, isGiven, learnFields, liveFrame, NoPicture, noteSecretField, secretFieldsAt, secretFieldsIn, type Area, type SecretField } from "./capture.ts";
import { HOLDS_A_VALUE, withoutValue } from "./held.ts";
import { livePath, typedHidden, type LiveAttempt, type LiveLog } from "../live.ts";
import { redact } from "../report/diagnostics.ts";
import { ask, askAll, askPage, NoAnswer } from "./apart.ts";
import { ADVERTISING_WORDS, decideSequence, EARLIER_AMOUNT, onlyNumber, readNumbers, shownOutOfSequence, totalAtEnd, valueInItem, type Box, type Place, type Written } from "./sequence.ts";
import { answerNotEvidence, arrival, foundInOwnText, newState, noteInput, noteOpened, ownField, pageNotEvidence, placeOf, restoredField, type SuppliedState } from "./supplied.ts";

/** Everything one scenario execution accumulates. */
export type Session = {
  scenario: Scenario;
  baseUrl: string;
  context: BrowserContext;
  page: Page;
  outDir: string;
  observations: Record<string, number>;
  /** Observations that hold text. Like the numeric ones, each is recorded once and never read again. */
  texts?: Record<string, string>;
  /**
   * Where each observation was read: the target it was found by. An assertion that compares an observation with a
   * fixed expected value is held to the same rule as one that reads the page (`circular`): the observation may not
   * have been found by that value.
   */
  observedBy?: Record<string, Target>;
  /**
   * Observations the executor tried to record a second time. Their recorded
   * value belongs to an earlier moment, so no formula may use them any more.
   */
  contested?: Set<string>;
  /**
   * The answers to the run's own requests (`api_request`). Their headers are kept in memory only, for the run's
   * safeguards to see a bot challenge (`SessionGuard`), and never recorded or reported.
   */
  apiResponses: Map<string, { status: number; body: unknown; headers?: Record<string, string> }>;
  /**
   * What code noted along the way, for the evidence behind each comparison:
   * whose credentials were last entered, the last step that could change
   * state, and at which step each observation and API response was obtained.
   */
  trail?: {
    actor?: { alias: string; step: number };
    action?: { step: number; tool: string; what: string };
    observed: Record<string, number>;
    requests: Record<string, { step: number; method: string; path: string }>;
    /** Where and when each observation was read: the record behind a later comparison of it. */
    readings?: Record<string, { step: number; from: "page" | "api"; locatedBy: string; raw: string; page?: string; responseId?: string; actor?: { alias: string; step: number }; where?: string; writes?: number; picture?: Picture }>;
  };
  /** Places where items of a kind were counted and found, in this session: the record that a later zero there is a reading. */
  counted?: Set<string>;
  /** Errors the application answered with. Filled by the response listener and by finish. */
  appErrors?: ApplicationError[];
  /** Text that newly read like an application failure after a user action. A lead only. */
  errorSignals?: ErrorSignal[];
  /** What the executor has typed into fields so far: its own words, which the page may show back. */
  typed?: string[];
  /** The user action being carried out right now, if any: responses to it are the application's answer to a user. */
  acting?: string;
  /** Bodies of error responses still being read. */
  pendingErrors?: Promise<void>[];
  assertionResults: AssertionResult[];
  steps: Step[];
  outcome?: Outcome;
  /** What the executor itself put into the application, and how the page now shown was obtained. */
  supplied?: SuppliedState;
  /**
   * For a run whose plan is not the engine's own: a value is read only from a
   * page or an answer as the application served it, and a presence check must
   * look for wording the approved text states. See `supplied.ts`.
   */
  untrustedPlan?: boolean;
  /** Set while a fill step is entering a secret, so that the field can be covered in pictures. */
  enteringSecret?: boolean;
  /** Set by a fill or select step that entered a value which may be shown to people (`mayShow`). Reset before every step. */
  entryShown?: boolean;
  /**
   * Assertions refused as not evidence of the behaviour (`refuseUninformative`), with why. Such a refusal is final:
   * the assertion is not compared again in the scenario.
   */
  uninformative?: Map<string, string>;
  /** Assertions not compared because they were pointed at a field that holds a secret (`FieldHoldsSecret`), with why. Final too. */
  notRead?: Map<string, string>;
  /** Observations not recorded for the same reason, with why, until they are. */
  notObserved?: Map<string, string>;
  /** What the run itself put into fields, as it was given: known to it, so it is told back where a field that holds a secret holds it. */
  given?: string[];
  /**
   * Checks of a sequence whose reading was refused, with the step that refused it. A sequence is read once, from the
   * list it was first pointed at: such a refusal is final, and the assertion is not read again from any list.
   */
  sequenceRefused?: Map<string, number>;
  /**
   * Checks of a list's direction whose reading was made but did not meet every safeguard, each recorded as an
   * observation and not compared (`recordSequence`). Like a result, an observation is final: the assertion is not read again.
   */
  sequenceObservations?: SequenceObservation[];
  /** How many of the page's requests for data or a document are still unanswered (`watchRequests`). */
  openRequests?: () => number;
  /**
   * Values entered hidden, in this session and (where the run shares its list) in the run's earlier scenarios. A
   * later entry of the same value is hidden too.
   */
  hiddenEntries?: string[];
  /** The plain values of the scenario's test data: names and user names of test accounts and the like. Never shown when entered. */
  testData?: string[];
  /**
   * Set once the browser has been given a credential or has used one: the scenario's test data holds a secret (an
   * account's password, a made-up identity to sign up with), a step's input used a secret placeholder, or a password
   * field was filled. From then on what is typed or chosen may be someone's details read from a signed-in page, so
   * nothing is shown, except a value the approved text itself states. It is never unset within the session.
   */
  credentialed?: boolean;
  /** The approved text the scenario rests on, and the scenario's own words: a value they state verbatim has been seen. */
  approvedText?: string[];
  /** The first other origin the page was on at any moment, in a session confined to the application's own. */
  leftTo?: string;
  /** Whether the page has been on the application at all, in a confined session. A blank page after that is somewhere else. */
  arrived?: boolean;
  /**
   * The first other origin the application sent the page itself to with a redirect, refused or not, in any
   * session. A session with one does not pass.
   */
  sentAway?: string;
  /**
   * More places to cover in every picture of this session, as [left, top, width, height] in the window: set by a
   * session that knows of fields holding a secret which the picture code does not find by itself (the agent core's:
   * fields that are secret by their purpose, and fields in closed components). Failing, no picture is kept. Unset in
   * every other session, where pictures are covered as they always were.
   */
  moreSecretAreas?: () => Promise<[number, number, number, number][]>;
  /** The page is a phone's (`SessionOptions.phone`): what is pressed in it is told of a finger too, and nothing hovers. Set by the agent core's phone alone. */
  phone?: true;
  vault: SecretVault;
  /** Headers that let the run past the target's deployment protection: see `target-access.ts`. */
  access?: TargetAccess;
  /** Whether a browser trace is being recorded, to be written as trace.zip when the session closes. */
  traced?: boolean;
  /**
   * Which state-changing requests may leave the browser: all of them, none,
   * or only those matching patterns such as "POST /sign-in" ("*" ends a prefix).
   */
  writes: "all" | "none" | string[];
  /**
   * Where the run reports what it does as it does it, and which attempt of the scenario this session is. `typed`: the
   * values the executor typed or chose so far, as it wrote them and as they were entered, hidden wherever the live
   * log's text repeats them.
   */
  live?: { log: LiveLog; attempt: LiveAttempt; typed?: string[] };
  /**
   * In a live session, the element the current step acted on or read, held from just before the action so that its
   * place can be measured once the action is done (`liveBox`). Released after every step.
   */
  acted?: ElementHandle;
  /** The run's safeguards, for a run that has them: its scope, pace and write limits (`safeguards.ts`). */
  guard?: import("./safeguards.ts").SessionGuard;
};

/** The executor's call was not in a form the tool takes. Nothing was done. */
export class FormError extends Error {}

/** The page had no element, or more than one, that fits what the executor named. Nothing was done. */
export class NotFound extends Error {}

/** A comparison that would rest on two empty readings, which say nothing about the behaviour under test. Nothing was recorded. */
export class NotInformative extends Error {}

/** Why an assertion that was pointed at a field that holds a secret is not compared: the words the verdict gives after the assertion's id. */
const SECRET_FIELD = "a field that holds a secret (a password, a key, a code or a card number, by its kind or its name)";
export const SECRET_FIELD_READING = `reads ${SECRET_FIELD}, and what such a field holds is not read`;
/** The same for a value taken out of a text of the page that repeats what such a field holds. */
export const SECRET_PART_READING = `takes its value from a text that repeats what ${SECRET_FIELD} has in it, and that is not read`;

/** A reading of a field that holds a secret by its purpose, or of a part of what one holds: `why`, as an assertion says it. Nothing was recorded. */
export class FieldHoldsSecret extends Error {
  constructor(readonly why = SECRET_FIELD_READING) {
    super(`Nothing was recorded: this ${why}.`);
  }
}

/** Playwright names the call that failed at the start of its message: "locator.click: …", "elementHandle.$: …". */
const BROWSER_CALL = /^[a-z][A-Za-z]*\.(?:[a-z][A-Za-z]*|\$): /;

/** What kind of failure an error a step met is, from where it came from. See `StepFailure`. */
export function failureOf(error: unknown): StepFailure {
  if (error instanceof FormError) return "form";
  if (error instanceof NotFound) return "not-found";
  if (error instanceof NotInformative) return "not-informative";
  if (error instanceof browserErrors.TimeoutError) return "timeout";
  if (error instanceof NoAnswer || (error instanceof Error && BROWSER_CALL.test(error.message))) return "browser";
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) return "internal";
  return "refused";
}

/** Whether a request is permitted under a session's write policy. */
export function requestAllowed(writes: Session["writes"], method: string, pathname: string): boolean {
  return writeAllowed(writes, method, pathname);
}

/**
 * Every role an element can be found by: the ARIA roles Playwright knows. The page tree the executor reads
 * (`ariaSnapshot`) names elements by these same roles, so whatever role it shows, a search field's
 * "searchbox" or a toggle's "switch", is one the executor can act on and read by.
 */
const ROLES = [
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell",
  "checkbox", "code", "columnheader", "combobox", "complementary", "contentinfo", "definition", "deletion",
  "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid", "gridcell",
  "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main", "marquee",
  "math", "meter", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "navigation", "none",
  "note", "option", "paragraph", "presentation", "progressbar", "radio", "radiogroup", "region", "row",
  "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status",
  "strong", "subscript", "superscript", "switch", "tab", "table", "tablist", "tabpanel", "term", "textbox",
  "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
] as const satisfies readonly Parameters<Page["getByRole"]>[0][];
// When Playwright learns a role, this stops compiling until the list above has it too.
const everyRole: [Exclude<Parameters<Page["getByRole"]>[0], (typeof ROLES)[number]>] extends [never] ? true : never = true;
void everyRole;

/** A row, section or other element that holds the one that is meant. */
const Container = z.object({
  by: z.enum(["role", "label", "text", "testid"]),
  role: z.enum(ROLES).optional().describe("Required when by=role."),
  value: z.string().describe("Accessible name (role/label), visible text, or test id of the container."),
});
const WITHIN = Container.optional().describe(
  "Look only inside this element. Use it when the same text or name appears more than once on the page, for example to pick one row of a table or one section.",
);

const PageTarget = z.object({
  source: z.literal("page"),
  by: z
    .enum(["role", "label", "text", "testid", "cell", "labelled", "matching"])
    .describe(
      'How the element is identified. "cell": the cell of a table at one row and one column; give "row" and put the column header in "value". "labelled": the value that belongs to a label (a line such as "Subtotal: $60.00", the item after a term in a list, the cell after a row header, the control of a form label); put the label, without the value, in "value". Use these two for values in tables and labelled lists. "matching": only with "all": true; in each item of the list or table, the smallest element whose whole text matches the regular expression in "value", such as "^\\$[\\d,.]+$".',
    ),
  role: z.enum(ROLES).optional().describe("Required when by=role."),
  value: z
    .string()
    .describe(
      "Accessible name (role/label), visible text, or test id. by=text selects the smallest element containing the text as whole words (Total does not match Subtotal); by=role needs an element that has an accessible name, which plain text containers often lack. by=cell: the column header, exactly. by=labelled: the label, exactly.",
    ),
  row: Container.optional().describe(
    "Required when by=cell: what identifies the row. by=text: text the row contains, as whole words, that is NOT the value you are reading (an id, a name, a date, a reason). by=role with role=row: the row's accessible name. by=testid: a test id on the row.",
  ),
  within: WITHIN,
  count: z
    .boolean()
    .default(false)
    .describe("Read how many elements match, instead of one element's text. Use for rows, items, entries."),
  all: z
    .boolean()
    .optional()
    .describe(
      'Read one value from each item of a list or table, in the sequence the page shows the items. Only for checks of kind numbers_ascending and numbers_descending, and only with "within": the list or table itself. In each item, by="matching", "text" or (in a table) "cell" finds the one element that holds the value; a pattern may pick the number out of it.',
    ),
  items: Container.optional().describe(
    'With "all": true, when "within" is a section that is not a list or a table: what each of its repeated items is, by role (for example article) or by test id. A list\'s items and a table\'s rows are found without it.',
  ),
  read: z
    .enum(["text", "name"])
    .default("text")
    .describe('What to read from the element: its visible text, or its accessible name (the quoted name in the page tree, e.g. of a button).'),
  pattern: z
    .string()
    .optional()
    .describe("Regex with one capture group, applied to the selected element's full text, to pick one value out of it."),
});
const ApiTarget = z.object({
  source: z.literal("api"),
  responseId: z.string().describe("Id returned by api_request."),
  field: z.enum(["body", "status"]).default("body").describe('"status" reads the HTTP status code.'),
  jsonPath: z.string().default("").describe('For field=body: dot path into the JSON body, e.g. "items.0.status".'),
  count: z.boolean().default(false).describe("Read the length of the array at jsonPath instead of a value."),
});
const Target = z.discriminatedUnion("source", [PageTarget, ApiTarget]);
type Target = z.infer<typeof Target>;

const ElementRef = z.object({
  by: z.enum(["role", "label", "text", "testid"]),
  role: z.enum(ROLES).optional().describe("Required when by=role."),
  value: z.string().describe("Accessible name (role/label), visible text, or test id."),
  within: WITHIN,
});
type ElementRef = z.infer<typeof ElementRef>;

const schemas = {
  navigate: z.object({ path: z.string().describe('Path on the application under test, e.g. "/settings".') }),
  click: z.object({ element: ElementRef }),
  fill: z.object({ element: ElementRef, text: z.string() }),
  select: z.object({ element: ElementRef, option: z.string().describe("Visible label of the option to choose.") }),
  press: z.object({
    element: ElementRef,
    key: z.enum(["Enter", "Escape", "Tab", "ArrowDown", "ArrowUp"]).describe("The key to press while the element has the focus."),
  }),
  upload: z.object({
    element: ElementRef.describe("The control a user clicks to choose files (a button, a link, or the file field itself)."),
    files: z
      .array(
        z.object({
          name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/).describe('File name with its extension, e.g. "notes.txt". No folders.'),
          kind: z.enum(["text", "image"]).describe('"text": a one-line plain text file. "image": a very small PNG picture.'),
        }),
      )
      .min(1)
      .max(5),
  }),
  api_request: z.object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string(),
    body: z.unknown().optional(),
  }),
  observe: z.object({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    target: Target,
  }),
  check: z.object({
    assertionId: z.string(),
    target: Target.optional().describe('Where the actual value is. Leave it out for an assertion that carries "actual": {"observation": ...}: the recorded observation is compared.'),
  }),
  finish: z.object({
    outcome: z.enum(["completed", "blocked"]),
    reason: z.string(),
    cause: ExecutorBlockedCause.optional().describe(
      'With outcome "blocked": what stopped you. "application-error": the application answered a valid action with an error. "cannot-operate": you could not find or operate a control. "missing-capability": your tools cannot do what the step needs. "test-data": data the scenario needs is not there.',
    ),
    error: PageTarget.optional().describe('With cause "application-error", when the error is shown on the page: the element that shows the error text. It is read and kept as evidence.'),
  }),
} as const;
export type ToolName = keyof typeof schemas;

const descriptions: Record<ToolName, string> = {
  navigate: "Open a path on the application under test. Returns the resulting page.",
  click: "Click one element. Returns the resulting page.",
  fill: "Replace the content of one input. Returns the resulting page. Secret placeholders from the test data are substituted for you.",
  select: "Choose one option of a drop-down by its visible label. Returns the resulting page.",
  press:
    "Press one key in one element, as a user does on the keyboard: Enter to submit a field that has no button, Escape to close what is open, the arrows to move in a list. Returns the resulting page.",
  upload:
    "Choose files in a file field, as a user does through the file dialog. The files are small synthetic ones made for the test: you give each a name and a kind, never a path. The tool reports each file's name, size in bytes and content. Returns the resulting page.",
  api_request:
    "Send an HTTP request to the application under test using the browser session's cookies. Returns status, body and a responseId usable as a target.",
  observe:
    "Read a number from the page or from an API response and store it under a name, for use in assertion formulas. Read it at the moment it is meaningful; it is not re-read later.",
  check:
    'Run one planned assertion. The tool reads the actual value from the target you point at and compares it in code with the expectation fixed in the plan. For kinds present and absent, the target is the element (or API field) whose existence is in question. For kinds numbers_ascending and numbers_descending, the target has "all": true and matches every element of the list that holds one of the numbers; code decides the direction from the values read where the reading meets every safeguard, and otherwise records them as an observation only. Each assertion can be checked once; the first result is final.',
  finish:
    'End the scenario. Use "blocked" with a specific reason and its cause if something outside your control prevented a check. You do not decide pass or fail.',
};

const RATIONALE = z.string().describe("One sentence: why you are taking this step now.");

export const ALL_TOOLS = Object.keys(schemas) as ToolName[];

export const toolDefinitions = ALL_TOOLS.map((name) => ({
  name,
  description: descriptions[name],
  input_schema: z.toJSONSchema(schemas[name].extend({ rationale: RATIONALE })) as {
    type: "object";
    [k: string]: unknown;
  },
}));

// ---- helpers --------------------------------------------------------------

const SNAPSHOT_LIMIT = 20_000;
const LOCATE_TIMEOUT_MS = 3_000;
const SETTLE_TIMEOUT_MS = 10_000;
const STABLE_TIMEOUT_MS = 5_000;
const TYPING_PAUSE_MS = 400;
/** How long a page is given to say what its fields hold: as long as the browser gives it for its text. */
const ANSWER_TIMEOUT_MS = 30_000;
/** How long it is given to say where one element lies, for the picture shown live. */
const PLACE_TIMEOUT_MS = 2_000;

/** What a page answers. One that is frozen answers nothing, and is given up on. */
export const inTime = <T>(answer: Promise<T>, most = ANSWER_TIMEOUT_MS): Promise<T> =>
  Promise.race([answer, new Promise<T>((_resolve, reject) => setTimeout(() => reject(new browserErrors.TimeoutError(`The page gave no answer within ${most / 1_000} seconds.`)), most).unref())]);

/**
 * The fields of the page that hold a secret, as they are now. What they hold is taken out of every text from here on
 * (`learnFields`). `again`: asked once more where the first answer fails, as on a page that is just going on to another.
 */
async function secretFields(session: Pick<Session, "page" | "vault"> & Partial<Pick<Session, "given">>, again = false): Promise<SecretField[]> {
  const read = () => secretFieldsIn(session.page);
  const fields = await inTime(again ? read().catch(read) : read());
  learnFields(session, fields);
  return fields.filter(({ written }) => written.trim() !== "");
}

/**
 * The text of a page without what its secret fields hold, on the lines of these fields: a field gives its value at the
 * end of its line, or on a line of its own below it, a text that is edited in place all of its lines below it, and a
 * list its choice. What lies around a field may be named by what is in it, as a row of a table is: the value is taken
 * out of the lines it lies under too. Another field may hold the same ("12" as a code, and as a number of things): where
 * each of the fields is found by what it is called, only the lines called that are theirs.
 */
function withoutFieldValues(text: string, fields: readonly SecretField[]): string {
  if (fields.length === 0) return text;
  const forms = (choice: boolean) => new Set(fields.filter(({ kind }) => (kind === "choice") === choice).flatMap(({ written }) => readForms(written.trim())));
  const [written, chosen] = [forms(false), forms(true)];
  const bare = (words: string) => /^(["'])([^]*)\1$/.exec(words)?.[2] ?? words;
  const alone = (value: string) => new RegExp(`(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");
  const together = (words: string) => words.replace(/\s+/g, "");
  const texts = new Set(fields.filter(({ kind }) => kind === "text").map((field) => together(field.written)));
  const called = (name: string) => name.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
  const OWN_LINE = /^['"]?([a-z]+)(?: "((?:[^"\\]|\\.)*)")?(?: \[[^\]]*\])*['"]?(?:: (.*))?$/;
  const lines = text.split("\n");
  /** What the lines that hold each value are called. */
  const holders = new Map<string, Set<string>>();
  let over: { name: string; indent: number } | undefined;
  for (const line of lines) {
    const [, space, words] = /^(\s*)- (.*)$/.exec(line) ?? [];
    if (space === undefined || words === undefined) continue;
    if (over !== undefined && space.length <= over.indent) over = undefined;
    const [, role = "", name = "", value] = OWN_LINE.exec(words) ?? [];
    const inOne = over !== undefined && role === "text" ? over.name : undefined;
    if (HOLDS_A_VALUE.has(role)) over = { name: called(name), indent: space.length };
    if (value !== undefined && (HOLDS_A_VALUE.has(role) || inOne !== undefined)) holders.set(bare(value), (holders.get(bare(value)) ?? new Set()).add(inOne ?? called(name)));
  }
  /** Whether a line that holds a value may be one of the fields'. */
  const theirs = (value: string, name: string): boolean => {
    const own = fields.filter(({ kind, written }) => kind !== "choice" && readForms(written.trim()).includes(value)).map(({ name }) => called(name));
    const found = holders.get(value) ?? new Set<string>();
    return !own.every((one) => found.has(one)) || own.includes(name);
  };
  let within: number | undefined;
  let around = "";
  /** How far in a field is whose lines are left out: they are all of what it holds. */
  let without: number | undefined;
  /** What the lines below one say, one after another. */
  const below = (at: number, indent: number): string => {
    const said: string[] = [];
    for (const line of lines.slice(at + 1)) {
      const [, space, words] = /^(\s*)- (.*)$/.exec(line) ?? [];
      if (space === undefined || words === undefined) continue;
      if (space.length <= indent) break;
      if (words.startsWith("/")) continue;
      const [, name, value] = /^['"]?[a-z]+(?: "((?:[^"\\]|\\.)*)")?(?: \[[^\]]*\])*['"]?(?:: (.*))?$/.exec(words) ?? [];
      said.push(bare(value ?? name ?? ""));
    }
    return together(said.join(""));
  };
  const out: string[] = [];
  /** The lines the present one lies under: where each is, and how far in. */
  const above: { at: number; indent: number }[] = [];
  for (const [index, line] of lines.entries()) {
    const [, space, words] = /^(\s*)- (.*)$/.exec(line) ?? [];
    if (without !== undefined && (space === undefined || space.length > without)) continue;
    without = undefined;
    const at = out.push(line) - 1;
    if (space === undefined || words === undefined) continue;
    while (above.length > 0 && above.at(-1)!.indent >= space.length) above.pop();
    const hide = (value: string, shown: string) => {
      out[at] = `${space}- ${shown}`;
      for (const { at: over } of above) out[over] = out[over]!.replace(alone(bare(value)), "[not shown]");
    };
    if (within !== undefined && space.length <= within) within = undefined;
    if (within !== undefined) {
      const own = /^text: (.*)$/.exec(words)?.[1];
      const choice = /^'?option "((?:[^"\\]|\\.)*)".* ?\[selected\]/.exec(words)?.[1];
      if (own !== undefined && written.has(bare(own)) && theirs(bare(own), around)) hide(own, "text: [not shown: a field that holds a secret]");
      else if (choice !== undefined && chosen.has(choice)) hide(choice, "option [not shown: a choice of a field that holds a secret]");
    }
    const role = /^['"]?([a-z]+)/.exec(words)?.[1] ?? "";
    // A list that is drawn open has its choices below it, as a closed one has.
    if (role === "listbox") within = space.length;
    if (HOLDS_A_VALUE.has(role)) {
      within = space.length;
      around = called(OWN_LINE.exec(words)?.[2] ?? "");
      const own = /^['"]?[a-z]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*['"]?: (.*)$/.exec(words)?.[1];
      if (own !== undefined && written.has(bare(own)) && theirs(bare(own), around)) hide(own, withoutValue(words));
      else if (own === undefined && texts.has(below(index, space.length))) {
        without = space.length;
        out[at] = `${space}- ${withoutValue(words)}`;
      }
    }
    above.push({ at, indent: space.length });
  }
  return out.join("\n");
}

export async function describePage(session: Pick<Session, "page" | "vault"> & Partial<Pick<Session, "given">>): Promise<string> {
  const { page } = session;
  const url = new URL(page.url());
  // Whatever sits in a field that holds a secret is hidden, whether or not we know it. The fields are asked for before
  // the text is read and after: the page may be replaced by another in between, or a field change.
  // A page that is just going on to another answers once it is there.
  const before = await secretFields(session, true);
  // Icon glyphs are left out: they carry no meaning as text and cannot be repeated back.
  let snapshot = session.vault.scrubOwn(await page.locator("body").ariaSnapshot()).replace(ICON_GLYPHS, "");
  const fields = [...before, ...(await secretFields(session))];
  // What a password field holds goes wherever it stands. The longest first: one value may be the beginning of another.
  const held = new Set(fields.filter(({ kind }) => kind === "password").flatMap(({ written }) => readForms(written)));
  for (const form of [...held].sort((a, b) => b.length - a.length)) snapshot = snapshot.split(form).join("[REDACTED]");
  snapshot = session.vault.scrub(withoutFieldValues(snapshot, fields.filter(({ kind, written }) => kind !== "password" && !isGiven(session, written))));
  const body =
    snapshot.length > SNAPSHOT_LIMIT
      ? `${snapshot.slice(0, SNAPSHOT_LIMIT)}\n[snapshot cut at ${SNAPSHOT_LIMIT} of ${snapshot.length} characters]`
      : snapshot;
  return `URL: ${url.pathname}${url.search}\n${body}`;
}

/**
 * The text as a pattern that matches it only as whole words, in any case and
 * with any spacing. Plain containment would let a label match every longer
 * label that ends or begins with it: "Total" inside "Subtotal".
 */
export function wholeWords(text: string): RegExp {
  const words = text.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const body = words.join("\\s+");
  const edge = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
  const trimmed = text.trim();
  return new RegExp(`${edge(trimmed[0]) ? "(?<![\\p{L}\\p{N}])" : ""}${body}${edge(trimmed.at(-1)) ? "(?![\\p{L}\\p{N}])" : ""}`, "iu");
}

/** Characters of the private-use range: glyphs of icon fonts. They are drawings, not text, and nobody can type them. */
const ICON_GLYPHS = /[\uE000-\uF8FF]/g;

/**
 * An accessible name matched in full, except that icon glyphs and the spaces
 * around them do not count: a link shown as a name followed by a small arrow
 * is that name.
 */
export function exactName(value: string): RegExp {
  const gap = "[\\s\\uE000-\\uF8FF]";
  const words = value.replace(ICON_GLYPHS, " ").trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${gap}*${words.join(`${gap}+`)}${gap}*$`);
}

function buildIn(root: Page | Locator, ref: Omit<ElementRef, "within">, includeHidden = false): Locator {
  if (ref.by === "role") {
    if (!ref.role) throw new FormError("role is required when by=role");
    // No name given means any name: every element of that role. An empty name
    // matched literally would find only nameless elements, and a count of them
    // reads 0 whatever the page shows.
    return ref.value.trim() === "" ? root.getByRole(ref.role, { includeHidden }) : root.getByRole(ref.role, { name: exactName(ref.value), exact: true, includeHidden });
  }
  if (ref.by === "label") return root.getByLabel(ref.value, { exact: true });
  if (ref.by === "testid") return root.getByTestId(ref.value);
  if (ref.value.trim() === "") throw new FormError("value must not be empty when by=text");
  return root.getByText(wholeWords(ref.value));
}

/** The locator for a reference, inside its container if it names one. A container that is itself ambiguous makes every match ambiguous. */
function buildLocator(page: Page, ref: ElementRef): Locator {
  return buildIn(ref.within ? buildIn(page, ref.within) : page, ref);
}

export async function locate(page: Page, ref: ElementRef): Promise<Locator> {
  const locator = buildLocator(page, ref);

  // Pages may still be rendering after an action, so give the element a
  // moment to appear before deciding it is missing or ambiguous.
  const deadline = Date.now() + LOCATE_TIMEOUT_MS;
  let count = await locator.count();
  while (count !== 1 && Date.now() < deadline) {
    await page.waitForTimeout(100);
    count = await locator.count();
  }
  if (ref.within && count !== 1) {
    const containers = await buildIn(page, ref.within).count();
    if (containers !== 1) {
      throw new NotFound(`Expected exactly one container for ${JSON.stringify(ref.within)}, found ${containers}. Nothing was read or done.`);
    }
  }
  if (count !== 1) {
    throw new NotFound(
      count === 0
        ? `Expected exactly one element for ${JSON.stringify(ref)}, found 0.`
        : `Ambiguous target: expected exactly one element for ${JSON.stringify(ref)}, found ${count}. Narrow it with "within", a role or a test id. Nothing was read or done.`,
    );
  }
  return locator;
}

const MATCHING_ONLY = 'by=matching reads every element whose text matches; it is only for a check of kind numbers_ascending or numbers_descending, with "all": true.';
const ALL_ONLY = '"all": true reads a sequence of values; it is only for a check of kind numbers_ascending or numbers_descending.';

/** Refuses a target that reads a sequence where one value, a count or a presence is wanted. */
function single(target: z.infer<typeof PageTarget>): void {
  if (target.all) throw new FormError(ALL_ONLY);
  if (target.items) throw new FormError('"items" names the repeated items of a sequence; it only goes with "all": true.');
  if (target.by === "matching") throw new FormError(MATCHING_ONLY);
}

/** A page target narrowed to the forms that name an element directly. */
function asRef(target: z.infer<typeof PageTarget>): ElementRef {
  single(target);
  // Refused by single() as well; said again so that the type narrows.
  if (target.by === "matching") throw new FormError(MATCHING_ONLY);
  if (target.by === "cell" || target.by === "labelled") {
    throw new Error(`by=${target.by} identifies one value to read; it cannot be counted or tested for presence. Use by=text, role or testid for that.`);
  }
  return { by: target.by, role: target.role, value: target.value, within: target.within };
}

/** Waits briefly for a locator to match exactly one element, and says how many it matched. */
async function settleCount(page: Page, locator: Locator): Promise<number> {
  const deadline = Date.now() + LOCATE_TIMEOUT_MS;
  let count = await locator.count();
  while (count !== 1 && Date.now() < deadline) {
    await page.waitForTimeout(100);
    count = await locator.count();
  }
  return count;
}

/**
 * How many elements a target matches, and where they were counted.
 *
 * A count is a reading only when the place it counts in is established. With
 * a container, the container must be the one element that holds the items:
 * not missing, not several, not a heading or label that merely names the
 * section. An empty list or table found by its role is a valid place: zero
 * there is a reading. Without a container a count of zero is refused: nothing matched
 * anywhere, which is an empty collection or a wrong target, and from here the
 * two cannot be told apart.
 */
async function countIn(session: Session, target: z.infer<typeof PageTarget>): Promise<{ count: number; scope: string; present: number }> {
  const page = session.page;
  const ref = asRef(target);
  let root: Page | Locator = page;
  let scope = "the whole page";
  if (ref.within) {
    const container = buildIn(page, ref.within);
    const containers = await settleCount(page, container);
    if (containers !== 1) {
      throw new NotFound(
        `Not counted: expected exactly one container for ${JSON.stringify(ref.within)}, found ${containers}. A count needs the one element that holds the items; without it, 0 would mean nothing. Nothing was read.`,
      );
    }
    const kind = await elementKind(container);
    // A list, table or region found by its role is a container even when it
    // is empty: that is what an empty collection looks like. Words found by
    // their text, with nothing inside them, are a name and not a container.
    const named = ref.within.by === "text" || ref.within.by === "label";
    const hollow = named && (await ask(container, (el) => el.childElementCount)) === 0;
    if (kind !== "value" || hollow) {
      throw new Error(
        `Not counted: the container ${describeRef(ref.within)} is ${kind !== "value" ? `a ${kind}` : "text with nothing inside it"}. It names a section and does not hold its items. Point "within" at the list, table, group or section itself. Nothing was read.`,
      );
    }
    root = container;
    scope = `within ${describeRef(ref.within)}`;
  }
  // What is in the page but not shown is not there for the user: only shown
  // items are counted. How many are present in all goes on record beside it.
  // Elements found by role leave out what is hidden; those found by text or
  // test id do not. Both are asked for in full, then narrowed to what shows.
  const every = buildIn(root, ref, true);
  const items = buildIn(root, ref).filter({ visible: true });
  if (await foundInOwnText(session.supplied, items)) {
    throw new Error("Not counted: some of what was found is in a text the executor itself typed. That counts what was typed, not what the application shows. Nothing was read.");
  }
  // Items may still be arriving; give them a moment before calling the place empty.
  const deadline = Date.now() + 1_000;
  let count = await items.count();
  while (count === 0 && Date.now() < deadline) {
    await page.waitForTimeout(100);
    count = await items.count();
  }
  if (count === 0 && !ref.within) {
    throw new Error(
      `Not counted: nothing on the page matches ${JSON.stringify({ by: ref.by, role: ref.role, value: ref.value })}. That is an empty collection or a wrong target, and the two cannot be told apart from here. Scope the count with "within" to the list, table or section that would hold the items; if that element itself is gone when there is nothing to show, check what the page shows in its place. Nothing was read.`,
    );
  }
  const present = await every.count();
  const kindOfItem = ref.by === "role" && ref.role ? ref.role : undefined;
  const all = kindOfItem ? await root.getByRole(kindOfItem as Parameters<Page["getByRole"]>[0]).filter({ visible: true }).count() : 0;
  const place = ref.within ? `${describeRef(ref.within)}|${kindOfItem ?? ""}` : undefined;
  if (count > 0 && place) (session.counted ??= new Set()).add(place);
  if (count === 0 && kindOfItem && place && all === 0 && !session.counted?.has(place)) {
    // The place is real, but nothing says items of this kind are ever shown
    // in it: the page may draw its items as something else, and 0 would then
    // be read whatever it shows. The zero stands only when the place holds
    // nothing but its headings, says it is empty, or held such items earlier.
    const holds = await ask(root as Locator, (el) => {
      const text = (el as HTMLElement).innerText ?? "";
      let rest = text;
      for (const h of el.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], legend, caption, summary, thead, label')) {
        const words = ((h as HTMLElement).innerText ?? "").trim();
        if (words) rest = rest.replace(words, "");
      }
      return { text, rest: rest.trim() };
    });
    const saysEmpty = /\b(no|none|nothing|empty|zero)\b|\(0\)|\b0\b/i.test(holds.text);
    if (holds.rest !== "" && !saysEmpty) {
      throw new Error(
        `Not counted: ${describeRef(ref.within!)} shows content, but no element of role ${kindOfItem} was seen in it, now or earlier, and it does not say it is empty. Its items may be drawn as another kind of element, in which case 0 would be read whatever it shows. Look at the page tree for the role its items have and count that. Nothing was read.`,
      );
    }
  }
  if (kindOfItem && ref.value.trim() !== "") {
    scope += `, which holds ${all} element${all === 1 ? "" : "s"} of role ${kindOfItem} in all`;
  }
  if (present !== count) scope += `; ${present - count} more present in the page but not shown, and not counted`;
  return { count, scope, present };
}

/** The most values one sequence reading takes. A longer list is refused, not cut short. */
const SEQUENCE_LIMIT = 200;

/**
 * The fewest values a direction is checked on. Two values run one way or the other, and a page shows either by
 * chance as often as not.
 */
const SEQUENCE_LEAST = 3;
/** How long apart a sequence's values are read while they are waited on to settle. */
const VALUES_PAUSE_MS = 250;
/** How long a sequence's values must stay the same, with none of the page's requests for data open, to be read. */
const SEQUENCE_STILL_MS = 1_500;
/** The longest a sequence's values are waited on to settle. One that has not settled by then is not read. */
const SEQUENCE_SETTLE_MS = 10_000;
/** The most text, in characters, the target's regular expression is run over in one reading of a sequence. */
const SEQUENCE_TEXT_LIMIT = 2_000_000;
/** The longest a regular expression the executor wrote may run in one go before it is stopped. */
const SUPPLIED_PATTERN_MS = 1_000;

/**
 * Runs code that uses a regular expression the executor wrote, in a context of its own that is stopped after
 * SUPPLIED_PATTERN_MS: an expression that backtracks without end on some text then refuses the call rather than
 * hang the run. It is never run in the page, where nothing could stop it. The code returns JSON.
 */
function runSupplied(code: string, input: Record<string, unknown>): unknown {
  let out: unknown;
  try {
    out = vm.runInNewContext(code, input, { timeout: SUPPLIED_PATTERN_MS });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      throw new FormError(`A regular expression of this target took longer than ${SUPPLIED_PATTERN_MS / 1000} second to run over the items' text and was stopped. Write a simpler one, without nested repetition. Nothing was read.`);
    }
    throw error;
  }
  return JSON.parse(String(out));
}

/** Which of the texts a regular expression the executor wrote matches, as their indexes. */
const suppliedHits = (match: { source: string; flags: string }, texts: readonly string[]): number[] =>
  runSupplied(
    "(() => { const re = new RegExp(source, flags); const hits = []; for (let i = 0; i < texts.length; i++) { re.lastIndex = 0; if (re.test(texts[i])) hits.push(i); } return JSON.stringify(hits); })()",
    { source: match.source, flags: match.flags, texts },
  ) as number[];

/** Where a regular expression the executor wrote fits in a text: at most 50 places, each with where its first group is. */
const suppliedFits = (source: string, flags: string, text: string): { index: number; whole: string; group: [number, number] | null }[] =>
  runSupplied(
    "(() => { const re = new RegExp(source, flags); const out = []; for (const m of text.matchAll(re)) { out.push({ index: m.index, whole: m[0], group: m[1] === undefined ? null : m.indices ? m.indices[1] : [m.index + m[0].indexOf(m[1]), m.index + m[0].indexOf(m[1]) + m[1].length] }); if (out.length >= 50) break; } return JSON.stringify(out); })()",
    { source, flags, text },
  ) as { index: number; whole: string; group: [number, number] | null }[];

/**
 * Keeps count of the page's own requests for data and for documents that have not been answered yet, for a reading
 * of a sequence to wait on (`readSequence`). A stream (an event source, a socket) stays open by design and is not
 * counted. Set up once, when the session opens.
 */
export function watchRequests(session: Session): void {
  const open = new Set<Request>();
  const counted = (request: Request) => ["fetch", "xhr", "document"].includes(request.resourceType());
  session.page.on("request", (request) => {
    if (counted(request)) open.add(request);
  });
  session.page.on("requestfinished", (request) => open.delete(request));
  session.page.on("requestfailed", (request) => open.delete(request));
  session.openRequests = () => open.size;
}

/** What a sequence is read from: a list's items, a table's rows. */
const LIST = 'ul, ol, menu, [role="list"]';
const TABLE = 'table, [role="table"], [role="grid"], [role="treegrid"]';
const LIST_ITEMS = ':scope > li, :scope > [role="listitem"]';
/** A table's body rows. Its head and its foot (a total, say) are not items of it. */
const TABLE_ROWS = ':scope > tr, :scope > tbody > tr, :scope > [role="row"], :scope > [role="rowgroup"]:not(thead, tfoot) > [role="row"]';
/** Text drawn struck through: an earlier price, as a page often shows it beside the current one. */
const STRUCK = "del, s, strike";
/** A table's rows, however they were found. */
const ROWS = 'tr, [role="row"]';
/** A cell of a row, wherever it is. */
const CELL = 'td, th, [role="cell"], [role="gridcell"], [role="rowheader"], [role="columnheader"]';
/** Text that is not what an item shows: a list's options, scripts, styles, templates, and what a field holds. */
const UNREAD = "select, datalist, script, style, template, noscript, textarea";
const DATA_CELLS = ':scope > td, :scope > [role="cell"], :scope > [role="gridcell"]';

/** Elements that hold what someone enters, the executor included. A sequence is never read from one. */
const FORM_CONTROLS =
  'input, textarea, select, option, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"], [role="searchbox"], [role="combobox"], [role="slider"], [role="option"]';

/**
 * Checks the pattern of a sequence target: a regular expression with at least one capture group, short enough to be
 * read. A pattern that is not one is the executor's mistake, said before anything is read.
 */
function sequencePattern(pattern: string | undefined): RegExp | undefined {
  if (pattern === undefined) return undefined;
  if (pattern.trim() === "" || pattern.length > 200) throw new FormError("pattern must be a regular expression of at most 200 characters with one capture group.");
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, "dg");
  } catch {
    throw new FormError(`pattern is not a regular expression: ${clip(pattern, 80)}`);
  }
  if (new RegExp(`${pattern}|`).exec("")!.length < 2) throw new FormError(`pattern ${clip(pattern, 80)} has no capture group: put the number in parentheses.`);
  return compiled;
}

/**
 * One value from each item of one list, table or section, in the sequence the page shows the items, for a check of
 * a list's direction, which code decides or records as an observation (`recordSequence`). Nothing is compared here,
 * and nothing is guessed. A reading that could be of the wrong value or the wrong row is refused, and a refusal
 * records nothing:
 *
 * - The place is established first: "within" must be the one element that holds the items, and not a heading or a
 *   label. Its items are found from its structure (a list's items, a table's rows) or, for another section, from
 *   "items"; never from the values the target looks for, so a value the target fails to find is not left out.
 * - The number of items must stay the same for a moment, and lie between SEQUENCE_LEAST and SEQUENCE_LIMIT.
 * - A table's head and foot are not its items, however its rows were found, and nor are heading rows before its
 *   first row of values. A heading row after that is refused.
 * - Every item read is built like the first one: the same kind of element, the same cells (heading or data, and how
 *   many columns each spans), in the same group of rows, with its value in an element at the same place. An item
 *   built otherwise may be a total, a heading or an item of another kind, and is refused.
 * - In each item exactly one element holds the value: the smallest one whose whole text the target matches, or the
 *   item's cell in the named column. None, or more than one, is refused, naming the item; an element whose own text
 *   introduces its amount as an earlier one or a saving (`EARLIER_AMOUNT`) is not one of them where another is.
 * - A value in a form control, written partly raised or lowered (as cents often are), or struck through (an earlier
 *   price), is refused.
 * - What the item shows (for a table, the value's cell) is read as a person sees it, line by line, and must state
 *   one value of the kind read: a second amount of that kind beside it is refused (`valueInItem`). The unit of the
 *   value runs from its number to the next separator on its line, whatever element holds it.
 * - The values must have settled: the same for SEQUENCE_STILL_MS, with none of the page's requests for data open,
 *   within SEQUENCE_SETTLE_MS, or nothing is read. A list sorted a moment after the step that sorts it (after a
 *   pause for typing, or once an answer arrives) is read once it is sorted. Before that, the last step that acts on
 *   the page must have completed.
 * - The target's regular expression is the executor's, and is run apart from the page with a time limit.
 * - A refusal says which item, and of what kind its trouble is, and never quotes what the page shows: a list may be
 *   of people, and a message goes to the run's logs, its results and the model.
 * - The items must be laid out in the sequence the page holds them in: a list drawn reversed, or in columns, shows
 *   another sequence than its text, and which one a person reads cannot be told.
 *
 * What is returned of each item is its value and its unit (`raws`), and nothing else it shows; and how many items the
 * list holds in all (`items`), those hidden or moved out of sight included, which are not read.
 */
async function readSequence(
  session: Session,
  target: z.infer<typeof PageTarget>,
): Promise<{ written: Written[]; raws: string[]; advertised: boolean[]; container: Locator; scope: string; language?: string; items: number }> {
  if (target.count) throw new FormError('"count" and "all" cannot be combined: a sequence reads the values themselves.');
  if (target.read === "name") throw new FormError('A sequence is read from the visible text of each item; read "name" is not available with "all".');
  if (target.by !== "matching" && target.by !== "text" && target.by !== "cell") {
    throw new FormError(`by=${target.by} is not how a sequence finds its values: in each item, by="matching" (a regular expression for the value's whole text), by="text" (words the value's element contains) or, in a table, by="cell" (the column header) finds the one element that holds the value.`);
  }
  if (target.row) throw new FormError('"row" picks one row; a sequence reads every item. Leave it out.');
  if (!target.within) {
    throw new FormError('A sequence is read from the items of one list, table or section: give "within", pointing at that list or table itself. Without it, numbers elsewhere on the page would be read into the sequence.');
  }
  if (target.items && target.items.by !== "role" && target.items.by !== "testid") throw new FormError('"items" names the repeated items by role or by test id.');
  if (target.value.trim() === "" || target.value.length > 200) throw new FormError(`by=${target.by} needs ${target.by === "cell" ? "the column header" : target.by === "matching" ? "a regular expression" : "text"} of at most 200 characters in value.`);
  let match: { source: string; flags: string } | undefined;
  if (target.by === "matching") {
    try {
      match = { source: new RegExp(target.value).source, flags: "" };
    } catch {
      throw new FormError(`value is not a regular expression: ${clip(target.value, 80)}`);
    }
  } else if (target.by === "text") {
    const words = wholeWords(target.value);
    match = { source: words.source, flags: words.flags };
  }
  const pattern = sequencePattern(target.pattern);

  // The list is read as the steps before left it. Where the last of them that acts on the page did not complete,
  // what it was to change may not have changed, and the list shows another state than the one the check is about.
  let lastAction = session.steps.length - 1;
  while (lastAction >= 0 && !USER_ACTIONS.has(session.steps[lastAction]!.tool)) lastAction -= 1;
  if (lastAction >= 0 && !session.steps[lastAction]!.ok) {
    throw new Error(
      `Not read: the step before the reading did not complete (step ${lastAction + 1}, ${session.steps[lastAction]!.tool}), so the list may not show the state the check is about. Nothing was read.`,
    );
  }

  const page = session.page;
  const container = buildIn(page, target.within);
  const containers = await settleCount(page, container);
  if (containers !== 1) {
    throw new NotFound(`Not read: expected exactly one container for ${JSON.stringify(target.within)}, found ${containers}. A sequence needs the one element that holds its items. Nothing was read.`);
  }
  const kind = await elementKind(container);
  if (kind !== "value") {
    throw new Error(`Not read: the container ${describeRef(target.within)} is a ${kind}. It names a section and does not hold its items. Point "within" at the list, table or section itself. Nothing was read.`);
  }
  const shape = await ask(container, (el, s) => (el.matches(s.list) ? "list" : el.matches(s.table) ? "table" : "section"), { list: LIST, table: TABLE });
  if (target.by === "cell" && (shape !== "table" || target.items)) throw new FormError(`by=cell reads a column of a table's rows: point "within" at the table itself${target.items ? ', and leave "items" out' : ""}.`);
  let every: Locator;
  let named: string;
  if (target.items) {
    every = buildIn(container, { by: target.items.by, role: target.items.role, value: target.items.value }, true);
    named = `items ${describeRef(target.items)}`;
  } else if (shape === "list") {
    every = container.locator(LIST_ITEMS);
    named = "list items";
  } else if (shape === "table") {
    every = container.locator(TABLE_ROWS);
    named = "table rows";
  } else {
    throw new FormError(
      `${describeRef(target.within)} is not a list or a table, so its items cannot be told from its structure. Name them with "items" (by role, for example article or listitem, or by test id), or point "within" at the list or table itself.`,
    );
  }
  const items = every.filter({ visible: true });
  const place = await ask(container, (el) => ({ rightToLeft: getComputedStyle(el).direction === "rtl", language: (el.closest("[lang]")?.getAttribute("lang") ?? "").trim() }));

  // Items may still be arriving: the count must hold still before anything is read.
  const deadline = Date.now() + LOCATE_TIMEOUT_MS;
  let count = await items.count();
  let steady = 0;
  while (Date.now() < deadline && (steady < 2 || count < SEQUENCE_LEAST)) {
    await page.waitForTimeout(150);
    const next = await items.count();
    steady = next === count ? steady + 1 : 0;
    count = next;
  }
  if (steady < 2) throw new Error(`Not read: the number of ${named} in ${describeRef(target.within)} was still changing after ${LOCATE_TIMEOUT_MS / 1000} seconds. Nothing was read.`);
  if (count > SEQUENCE_LIMIT) throw new Error(`Not read: ${describeRef(target.within)} shows ${count} ${named}; at most ${SEQUENCE_LIMIT} are read as one sequence. Nothing was read.`);

  // The function below runs in the page. It is written without named helpers,
  // which a transpiler may wrap in code the page does not have.
  const readItems = (verdicts: { tested: string[]; hits: number[] } | undefined) => askAll(
    items,
    (els, a) => {
      for (let i = 0; i < els.length; i++) {
        for (let j = 0; j < els.length; j++) {
          if (i !== j && els[j]!.contains(els[i]!)) return { error: `item ${i + 1} lies inside item ${j + 1}, so the items are not one level of one list` };
        }
      }
      let column = -1;
      let width = 0;
      if (a.column !== undefined) {
        const table = els[0] ? els[0].closest(a.table) : null;
        if (!table) return { error: "the rows are not part of a table" };
        let header: Element | undefined;
        for (const candidate of table.querySelectorAll('tr, [role="row"]')) {
          if (candidate.closest(a.table) !== table) continue;
          if (candidate.querySelector(':scope > th, :scope > [role="columnheader"]') && !candidate.querySelector(":scope > td")) {
            header = candidate;
            break;
          }
        }
        if (!header) return { error: "the table has no header row to name its columns" };
        const wanted = a.column.replace(/\s+/g, " ").trim().toLowerCase();
        const names: string[] = [];
        for (const c of header.querySelectorAll(a.cells)) {
          if (Number(c.getAttribute("colspan") ?? 1) > 1) return { error: "the table has merged header cells, so a column cannot be matched to a cell" };
          names.push((c.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase());
        }
        const matches = names.map((n, i) => (n === wanted ? i : -1)).filter((i) => i >= 0);
        if (matches.length !== 1) return { error: `${matches.length === 0 ? "none" : matches.length} of the table's ${names.length} columns ${matches.length === 1 ? "is" : "are"} headed as by="cell" names (a header is matched whole, in any case)` };
        column = matches[0]!;
        width = names.length;
      }
      // Which texts the target's regular expression matches was worked out apart from the page; a text not among
      // those tested is one the page wrote since.
      const known = a.tested ? new Map<string, boolean>(a.tested.map((t) => [t, false])) : null;
      if (known && a.tested) for (const i of a.hits) known.set(a.tested[i]!, true);
      const earlier = new RegExp(a.earlier, "iu");
      // The groups of rows the rows read lie in, in the sequence they are met.
      const groups: Element[] = [];
      let valuesMet = false;
      const out: (
        | { skip: "header" | "unseen" }
        | { error: string }
        | {
            text: string;
            start: number;
            end: number;
            box: { top: number; left: number; bottom: number; right: number };
            built: { item: string; cells: string; group: number; holder: string };
            advertised: boolean;
          }
      )[] = [];
      const adWord = new RegExp(`(?<![\\p{L}\\p{N}])(?:${a.ads})(?![\\p{L}\\p{N}])`, "iu");
      const adLabel = new RegExp(`^[^\\p{L}\\p{N}]*(?:${a.ads})[^\\p{L}\\p{N}]*$`, "iu");
      const adAttribute = new RegExp(`^data-(?:${a.ads})(?:[-_]|$)`, "i");
      for (const item of els) {
        const rect = item.getBoundingClientRect();
        const row = item.matches(a.rows);
        if (row) {
          // A table's head and foot are not its items, however the rows were found; nor are heading rows before its
          // first row of values. A heading row after that lies inside the table: a heading of a group, or a total.
          const holder = item.parentElement;
          if (holder && (holder.tagName === "THEAD" || holder.tagName === "TFOOT")) {
            out.push({ skip: "header" });
            continue;
          }
          if (!item.querySelector(a.dataCells)) {
            out.push(valuesMet ? { error: "is a row of headings after the first row of values (a heading inside the table, or a total), so the rows are not all of one kind" } : { skip: "header" });
            continue;
          }
          valuesMet = true;
        }
        if (rect.width <= 1 || rect.height <= 1 || rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) {
          out.push({ skip: "unseen" });
          continue;
        }
        let value: Element | undefined;
        if (column >= 0) {
          const cells = item.querySelectorAll(a.cells);
          let merged = false;
          for (const c of cells) if (Number(c.getAttribute("colspan") ?? 1) > 1) merged = true;
          if (merged || cells.length !== width) {
            out.push({ error: merged ? "has merged cells" : "does not have one cell per column" });
            continue;
          }
          value = cells[column];
        } else if (known) {
          const hits: Element[] = [];
          for (const el of [item, ...item.querySelectorAll("*")]) {
            if (!(el instanceof HTMLElement)) continue;
            const box = el.getBoundingClientRect();
            if (box.width <= 1 || box.height <= 1 || box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) continue;
            if (getComputedStyle(el).visibility !== "visible") continue;
            const text = el.innerText.replace(/[ \t\r\n]+/g, " ").trim();
            if (text === "") continue;
            const verdict = known.get(text);
            if (verdict === undefined) return { error: "the items changed while they were read" };
            if (verdict) hits.push(el);
          }
          let smallest = hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
          // An element whose own text introduces its amount as an earlier one or a saving ("Was $24.00") is not the
          // item's value where another element is.
          if (smallest.length > 1) {
            const current = smallest.filter((el) => {
              const text = (el as HTMLElement).innerText;
              const digit = text.search(/\d/);
              return !earlier.test(digit < 0 ? text : text.slice(0, digit));
            });
            if (current.length > 0) smallest = current;
          }
          if (smallest.length !== 1) {
            out.push({
              error:
                smallest.length === 0
                  ? "holds no element whose text the target matches"
                  : `holds ${smallest.length} elements whose text the target matches`,
            });
            continue;
          }
          value = smallest[0];
        }
        if (!(value instanceof HTMLElement)) {
          out.push({ error: "holds no element to read" });
          continue;
        }
        if (value.closest(a.controls) || value.querySelector(a.controls)) {
          out.push({ error: "has its value in a form control, which holds what someone entered rather than what the page shows" });
          continue;
        }
        let raised = false;
        for (const el of [value, ...value.querySelectorAll("*")]) {
          if (!/\d/.test(el.textContent ?? "")) continue;
          const align = getComputedStyle(el).verticalAlign;
          if (el.matches("sup, sub") || align === "super" || align === "sub") raised = true;
        }
        if (raised) {
          out.push({ error: "writes part of its number raised or lowered (as cents often are), so the digits run together as text" });
          continue;
        }
        // Struck through, around the value or inside it: an earlier price, so which amount the item states cannot be told.
        let struck = false;
        for (let el: Element | null = value; el && item.contains(el); el = Reflect.get(Node.prototype, "parentElement", el)) {
          if (el.matches(a.struck) || getComputedStyle(el).textDecorationLine.includes("line-through")) struck = true;
        }
        for (const el of value.querySelectorAll("*")) {
          if (/\d/.test(el.textContent ?? "") && (el.matches(a.struck) || getComputedStyle(el).textDecorationLine.includes("line-through"))) struck = true;
        }
        if (struck) {
          out.push({ error: "shows its value struck through, as an earlier price is, so which amount the item states cannot be told" });
          continue;
        }
        // What the item shows (for a table, the value's cell) as a person reads it: the text a person sees, a line
        // break wherever the text goes on to another line or into another cell, and where the value's element starts
        // and ends in it. Text nodes split apart, comments between them, hidden text and text moved off the page read
        // as a person sees them.
        const scope = column >= 0 ? value : item;
        let text = "";
        let start = -1;
        let end = -1;
        let last: DOMRect | undefined;
        let lastCell: Element | null | undefined;
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const breaks = node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === "BR";
          if (node.nodeType === Node.ELEMENT_NODE && !breaks) continue;
          const holder = breaks ? null : node.parentElement;
          let lineEnds = breaks;
          let boxes: DOMRect[] = [];
          if (!breaks) {
            const data = node.nodeValue ?? "";
            if (!holder || holder.closest(a.unread)) continue;
            if (data.trim() === "") {
              if (text !== "" && !text.endsWith(" ") && !text.endsWith("\n")) text += " ";
              continue;
            }
            if (getComputedStyle(holder).visibility !== "visible") continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            boxes = Array.from(range.getClientRects()).filter((b) => b.width > 1 && b.height > 1 && b.right + window.scrollX > 0 && b.bottom + window.scrollY > 0);
            if (boxes.length === 0) continue;
            const first = boxes[0]!;
            if (last && Math.min(last.bottom, first.bottom) - Math.max(last.top, first.top) <= 0.5 * Math.min(last.height, first.height)) lineEnds = true;
            const cell = holder.closest(a.cell);
            const inCell = cell && cell !== scope && scope.contains(cell) ? cell : null;
            if (lastCell !== undefined && inCell !== lastCell) lineEnds = true;
            lastCell = inCell;
          }
          if (lineEnds && text !== "" && !text.endsWith("\n")) {
            if (text.endsWith(" ")) {
              text = text.slice(0, -1);
              if (end > text.length) end = text.length;
            }
            text += "\n";
          }
          if (breaks) {
            last = undefined;
            continue;
          }
          last = boxes[boxes.length - 1];
          let chunk = (node.nodeValue ?? "").replace(/[ \t\r\n\f]+/g, " ");
          if (text === "" || text.endsWith(" ") || text.endsWith("\n")) chunk = chunk.replace(/^ /, "");
          const at = text.length;
          text += chunk;
          if (value.contains(node)) {
            if (start < 0) start = at;
            end = text.length;
          }
        }
        if (text.endsWith(" ")) {
          text = text.slice(0, -1);
          if (end > text.length) end = text.length;
        }
        if (start < 0) start = end = text.length;
        // How the item is built: what it is, its cells, the group of rows it lies in, and where its value's element is.
        let cells = "";
        let group = -1;
        if (row) {
          cells = Array.from(item.querySelectorAll(a.cells))
            .map((c) => {
              const role = c.getAttribute("role") ?? "";
              const span = Number(c.getAttribute("colspan") ?? 1);
              return `${/^[a-z]{1,20}$/.test(role) ? role : c.tagName.toLowerCase()}${span > 1 ? ` across ${Number.isInteger(span) && span < 1000 ? span : "several"} columns` : ""}`;
            })
            .join(", ");
          if (item.parentElement) {
            group = groups.indexOf(item.parentElement);
            if (group < 0) group = groups.push(item.parentElement) - 1;
          }
        }
        const path: string[] = [];
        // Tags and roles only: a role that is not one word is named as "another role", so nothing the page writes is quoted.
        for (let el: Element | null = value; el && el !== item; el = Reflect.get(Node.prototype, "parentElement", el)) {
          const role = el.getAttribute("role");
          path.unshift(`${el.tagName.toLowerCase()}${role ? ` (role ${/^[a-z]{1,20}$/.test(role) ? role : "another role"})` : ""}`);
        }
        // Whether the item carries a mark of advertising: a label of its own that says only the word, an accessible
        // name or title that holds it, or an attribute named for it.
        let advertised = (item as HTMLElement).innerText.split("\n").some((line) => adLabel.test(line.trim()));
        for (const el of [item, ...item.querySelectorAll("*")]) {
          if (advertised) break;
          for (const attribute of el.attributes) {
            if (adAttribute.test(attribute.name)) advertised = true;
            if ((attribute.name === "aria-label" || attribute.name === "title" || attribute.name === "alt") && adWord.test(attribute.value)) advertised = true;
          }
          if (el instanceof HTMLElement && adLabel.test(el.innerText.trim())) advertised = true;
        }
        const itemRole = item.getAttribute("role");
        out.push({
          text,
          start,
          end,
          box: { top: rect.top + window.scrollY, left: rect.left + window.scrollX, bottom: rect.bottom + window.scrollY, right: rect.right + window.scrollX },
          built: { item: `${item.tagName.toLowerCase()}${itemRole ? ` with the role ${/^[a-z]{1,20}$/.test(itemRole) ? itemRole : "another role"}` : ""}`, cells, group, holder: path.join(" > ") },
          advertised,
        });
      }
      return { out };
    },
    {
      tested: verdicts?.tested,
      hits: verdicts?.hits ?? [],
      column: target.by === "cell" ? target.value : undefined,
      rows: ROWS,
      cell: CELL,
      table: TABLE,
      cells: CELLS,
      dataCells: DATA_CELLS,
      controls: FORM_CONTROLS,
      struck: STRUCK,
      earlier: EARLIER_AMOUNT.source,
      unread: UNREAD,
      ads: ADVERTISING_WORDS.join("|"),
    },
  );
  // One reading. The texts of the items' elements are taken from the page first, and the target's regular expression
  // is run over them here, apart from the page (`runSupplied`); the page is then read with what it matched.
  const readOnce = async () => {
    let verdicts: { tested: string[]; hits: number[] } | undefined;
    if (match) {
      const texts = await askAll(
        items,
        (els, a) => {
          const seen = new Set<string>();
          let size = 0;
          for (const item of els) {
            for (const el of [item, ...item.querySelectorAll("*")]) {
              if (!(el instanceof HTMLElement)) continue;
              const box = el.getBoundingClientRect();
              if (box.width <= 1 || box.height <= 1 || box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) continue;
              if (getComputedStyle(el).visibility !== "visible") continue;
              const text = el.innerText.replace(/[ \t\r\n]+/g, " ").trim();
              if (text === "" || seen.has(text)) continue;
              seen.add(text);
              size += text.length;
              if (size > a.limit) return null;
            }
          }
          return [...seen];
        },
        { limit: SEQUENCE_TEXT_LIMIT },
      );
      if (texts === null) throw new Error(`Not read: the items of ${describeRef(target.within!)} hold more than ${SEQUENCE_TEXT_LIMIT} characters of text, more than a regular expression is run over. Nothing was read.`);
      verdicts = { tested: texts, hits: suppliedHits(match, texts) };
    }
    return readItems(verdicts);
  };
  // What is read must have settled: the same for SEQUENCE_STILL_MS, with none of the page's requests for data open
  // all that while, so that a list the page sorts a moment after the step (after a pause for typing, or once an
  // answer arrives) is read once it is sorted. One that does not settle within SEQUENCE_SETTLE_MS is not read.
  // Positions on the page may shift; what is read may not.
  const readOf = (read: Awaited<ReturnType<typeof readItems>>) =>
    JSON.stringify("error" in read ? read.error : read.out.map((entry) => ("text" in entry ? [entry.text, entry.start, entry.end, entry.built, entry.advertised] : "skip" in entry ? { skip: entry.skip } : { error: entry.error })));
  const began = Date.now();
  let found = await readOnce();
  let still = Date.now();
  for (;;) {
    if ((session.openRequests?.() ?? 0) > 0) still = Date.now();
    if (Date.now() - still >= SEQUENCE_STILL_MS) break;
    if (Date.now() - began >= SEQUENCE_SETTLE_MS) {
      throw new Error(
        `Not read: the ${named} in ${describeRef(target.within)} were still changing, or the page was still waiting for data, after ${SEQUENCE_SETTLE_MS / 1000} seconds. Nothing was read.`,
      );
    }
    await page.waitForTimeout(VALUES_PAUSE_MS);
    const again = await readOnce();
    if (readOf(again) !== readOf(found)) still = Date.now();
    found = again;
  }
  if ("error" in found) throw new Error(`Not read: in ${describeRef(target.within)}, ${found.error}. Nothing was read.`);
  count = found.out.length;
  if ((await items.count()) !== count) throw new Error(`Not read: the ${named} in ${describeRef(target.within)} changed while they were read. Nothing was read.`);
  if (count > SEQUENCE_LIMIT) throw new Error(`Not read: ${describeRef(target.within)} shows ${count} ${named}; at most ${SEQUENCE_LIMIT} are read as one sequence. Nothing was read.`);

  const written: Written[] = [];
  const raws: string[] = [];
  const advertised: boolean[] = [];
  const picks: number[] = [];
  const boxes: Box[] = [];
  let unseen = 0;
  let first: (typeof found.out)[number] | undefined;
  for (const [index, entry] of found.out.entries()) {
    if ("skip" in entry) {
      if (entry.skip === "unseen") unseen += 1;
      continue;
    }
    const position = picks.length + 1;
    if ("error" in entry) throw new Error(`Not read: item ${position} of ${describeRef(target.within)} ${entry.error}. An item whose value cannot be read is not left out. Nothing was read.`);
    // Every item read is built like the first: a total, a heading or an item of another kind is not one of its values.
    if (first === undefined || !("built" in first)) first = entry;
    else {
      const unlike = builtUnlike(first.built, entry.built);
      if (unlike) {
        throw new Error(
          `Not read: item ${position} of ${describeRef(target.within)} is not built like item 1: ${unlike}. It may be a total, a heading or an item of another kind, so it is not read as one of the values. Nothing was read.`,
        );
      }
    }
    // The value's own text; a line break inside its element does not part it.
    const own = entry.text.slice(entry.start, entry.end).replace(/\n/g, " ");
    let number: Place | undefined;
    if (pattern) {
      const fits = suppliedFits(pattern.source, pattern.flags, own).filter((m) => m.group !== null);
      if (fits.length !== 1) {
        throw new Error(
          `Not read: the pattern ${clip(target.pattern!, 80)} fits ${fits.length === 0 ? "nowhere" : `${fits.length} places`} in item ${position} of ${describeRef(target.within!)}. It must pick out exactly one number in every item. Nothing was read.`,
        );
      }
      // Spaces the capture takes around the number are not part of it.
      let [from, to] = fits[0]!.group!;
      while (from < to && /\s/.test(own[from]!)) from += 1;
      while (to > from && /\s/.test(own[to - 1]!)) to -= 1;
      number = { start: entry.start + from, end: entry.start + to };
    } else {
      // The one number of the value's text; or, where it writes more, the one number of the one place the target's
      // regular expression fits in it ("$18.00" of "$18.00 · 2 left"), as a pattern's capture would pick it.
      let only = onlyNumber(own);
      if (!only && target.by === "matching") {
        const fits = suppliedFits(target.value, "g", own).filter((m) => m.whole !== "");
        const inside = fits.length === 1 ? onlyNumber(fits[0]!.whole) : undefined;
        if (inside) only = { start: fits[0]!.index + inside.start, end: fits[0]!.index + inside.end };
      }
      if (only) number = { start: entry.start + only.start, end: entry.start + only.end };
    }
    if (number) {
      const placed = valueInItem({ text: entry.text, own: { start: entry.start, end: entry.end } }, number);
      if ("refused" in placed) throw new Error(`Not read: item ${position} of ${describeRef(target.within)} ${placed.refused}. Nothing was read.`);
      written.push(placed.written);
      raws.push(placed.raw);
    } else {
      // No number in the value's text, or several and no pattern to pick one: the reading of the numbers refuses it, and says which.
      written.push(own.trim());
      raws.push(own.trim());
    }
    advertised.push(entry.advertised);
    picks.push(index);
    boxes.push(entry.box);
  }
  if (picks.length < SEQUENCE_LEAST) {
    throw new Error(
      `Not read: ${describeRef(target.within)} shows ${picks.length === 0 ? "no" : `only ${picks.length}`} ${named} with a value, and a direction is checked on at least ${SEQUENCE_LEAST}. That is a short list or a wrong target, and the two cannot be told apart from here. Nothing was read.`,
    );
  }
  const out = shownOutOfSequence(boxes, place.rightToLeft);
  if (out !== undefined) {
    throw new Error(
      `Not read: item ${out + 2} of ${describeRef(target.within)} is shown before item ${out + 1}, though the page holds it after. The page lays the items out in another sequence than it holds them in (reversed, or in columns), so the sequence a person reads cannot be told. Nothing was read.`,
    );
  }
  // Every item the list holds, read or not: those hidden are left out of the reading above, and those moved out of
  // sight are passed over in it. A heading row is not an item.
  const hidden = Math.max(0, (await every.count()) - found.out.length);
  const headers = found.out.filter((entry) => "skip" in entry && entry.skip === "header").length;
  let scope = `within ${describeRef(target.within)}, one value from each of its ${picks.length} ${named}`;
  if (unseen > 0) scope += `; ${unseen} more in the page but not shown, and not read`;
  if (hidden > 0) scope += `; ${hidden} more hidden, and not read`;
  const marked = advertised.filter(Boolean).length;
  if (marked > 0) scope += `; ${marked} of them ${marked === 1 ? "carries" : "carry"} a mark of advertising, and the direction is decided without ${marked === 1 ? "it" : "them"}`;
  return { written, raws, advertised, container, scope, ...(place.language ? { language: place.language } : {}), items: found.out.length - headers + hidden };
}

/** How one item read is built otherwise than the first, in words, or undefined when it is built alike. */
function builtUnlike(first: { item: string; cells: string; group: number; holder: string }, other: { item: string; cells: string; group: number; holder: string }): string | undefined {
  if (other.item !== first.item) return `it is a ${other.item} where item 1 is a ${first.item}`;
  if (other.cells !== first.cells) return `its cells are ${other.cells || "none"} where item 1's are ${first.cells || "none"}`;
  if (other.group !== first.group) return "it lies in another group of rows than item 1";
  if (other.holder !== first.holder) return `its value is held by ${other.holder || "the item itself"} where item 1's is held by ${first.holder || "the item itself"}`;
  return undefined;
}

const CELLS = ':scope > td, :scope > th, :scope > [role="cell"], :scope > [role="gridcell"], :scope > [role="rowheader"], :scope > [role="columnheader"]';

/**
 * The cell at one row and one column of a table. The row is identified by
 * something it contains or is called; the column by its header. Neither is
 * the value sought, so the cell is found whatever it happens to show. One row
 * and one column, or nothing is read.
 */
async function locateCell(page: Page, target: z.infer<typeof PageTarget>): Promise<Locator> {
  if (!target.row) throw new FormError("row is required when by=cell: say what identifies the row.");
  const scope = target.within ? buildIn(page, target.within) : page;
  const rows =
    target.row.by === "text"
      ? // A row is known by a cell of its own. Matching the row's whole text would
        // run its cells together and lose the word boundaries between them.
        scope.getByRole("row").filter({ has: page.locator('td, th, [role="cell"], [role="gridcell"], [role="rowheader"]').filter({ hasText: wholeWords(target.row.value) }) })
      : target.row.by === "role"
        ? scope.getByRole(target.row.role ?? "row", { name: target.row.value, exact: true })
        : buildIn(scope, target.row);
  const count = await settleCount(page, rows);
  if (count !== 1) {
    throw new NotFound(
      count === 0
        ? `Expected exactly one row for ${JSON.stringify(target.row)}, found 0. Nothing was read.`
        : `Ambiguous target: ${count} rows match ${JSON.stringify(target.row)}. Identify the row by something only it contains, or narrow it with "within". Nothing was read.`,
    );
  }
  // The function below runs in the page. It is written without named helpers,
  // which a transpiler may wrap in code the page does not have.
  const found = await ask(
    rows,
    (el, { column, cells }) => {
      const row = el.closest('tr, [role="row"]');
      const table = row ? row.closest('table, [role="table"], [role="grid"]') : null;
      if (!row || !table) return { error: "the row is not part of a table" };
      const wanted = column.replace(/\s+/g, " ").trim().toLowerCase();
      let header: Element | undefined;
      for (const candidate of table.querySelectorAll('tr, [role="row"]')) {
        if (candidate.closest('table, [role="table"], [role="grid"]') !== table) continue;
        if (candidate.querySelector(':scope > th, :scope > [role="columnheader"]') && !candidate.querySelector(":scope > td")) {
          header = candidate;
          break;
        }
      }
      if (!header) return { error: "the table has no header row to name its columns" };
      for (const c of [...header.querySelectorAll(cells), ...row.querySelectorAll(cells)]) {
        if (Number(c.getAttribute("colspan") ?? 1) > 1) return { error: "the table has merged cells, so a column cannot be matched to a cell" };
      }
      const names = [...header.querySelectorAll(cells)].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase());
      const matches = names.map((n, i) => (n === wanted ? i : -1)).filter((i) => i >= 0);
      if (matches.length !== 1) return { error: `${matches.length} columns are headed "${column}"; the headers are: ${names.join(" | ")}` };
      if (row === header) return { error: "the row matched is the header row" };
      if (row.querySelectorAll(cells).length !== names.length) return { error: "the row does not have one cell per column" };
      return { index: matches[0]! };
    },
    { column: target.value, cells: CELLS },
  );
  if ("error" in found) throw new Error(`No cell was read: ${found.error}.`);
  return rows.locator(CELLS).nth(found.index);
}

/**
 * The value that belongs to a label: the item after a term in a list, the
 * cell after a row header, or the control a form label belongs to. One label
 * and one value, or nothing is read.
 */
async function locateLabelled(page: Page, target: z.infer<typeof PageTarget>): Promise<{ locator: Locator; text?: string }> {
  const scope = target.within ? buildIn(page, target.within) : page;
  const words = target.value.trim().replace(/:$/, "").trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.join("") === "") throw new FormError("value must name the label when by=labelled");
  const name = target.value.trim().replace(/:$/, "").trim();
  // Terms and row headers by their text; form labels through the control they name.
  const labels = scope.locator("dt, th").filter({ hasText: new RegExp(`^\\s*${words.join("\\s+")}\\s*:?\\s*$`, "i") });
  const controls = scope.getByLabel(name, { exact: true });
  // A line that carries its own label: "Subtotal: $60.00", "Balance: 20 days".
  // The line must BEGIN with the label and a colon, so "Total" is not found in
  // "Subtotal: ...", and only what follows the colon is the value: a number
  // inside the label itself ("Discount (CODE15): ...") is never read.
  const inline = new RegExp(`^\\s*${words.join("\\s+")}\\s*:\\s*(\\S[\\s\\S]*)$`, "i");
  const lines = scope.getByText(inline);
  await settleCount(page, labels.or(controls).or(lines));
  const [labelCount, controlCount, lineCount] = [await labels.count(), await controls.count(), await lines.count()];
  const total = labelCount + controlCount + lineCount;
  if (total !== 1) {
    throw new NotFound(
      total === 0
        ? `Expected exactly one label "${target.value}" with a value beside it, found 0. Nothing was read.`
        : `Ambiguous target: ${total} labels read "${target.value}". Narrow it with "within". Nothing was read.`,
    );
  }
  if (lineCount === 1) {
    const value = inline.exec(squash(await lines.innerText()))?.[1];
    if (!value) throw new Error(`The line labelled "${target.value}" has nothing after its colon. Nothing was read.`);
    return { locator: lines, text: squash(value) };
  }
  if (controlCount === 1) return { locator: controls };
  const tag = await ask(labels, (el) => el.tagName);
  const value = tag === "DT" ? labels.locator("xpath=following-sibling::*[1][self::dd]") : labels.locator("xpath=following-sibling::td");
  const values = await value.count();
  if (values !== 1) throw new Error(`The label "${target.value}" has ${values} values beside it, not one. Nothing was read.`);
  return { locator: value };
}

/** The one element a page target identifies. */
async function locateTarget(page: Page, target: z.infer<typeof PageTarget>): Promise<{ locator: Locator; text?: string }> {
  single(target);
  if (target.by === "cell") return { locator: await locateCell(page, target) };
  if (target.by === "labelled") return locateLabelled(page, target);
  return { locator: await locate(page, asRef(target)) };
}

/**
 * Whether an element names something or holds its value. A heading titles a
 * section and a label names a field; neither is the value the section or the
 * field shows.
 */
async function elementKind(locator: Locator): Promise<"heading" | "label" | "value"> {
  return ask(locator, (el) => {
    if (el.matches("input, select, textarea, output, meter, progress")) return "value";
    if (el.closest('h1, h2, h3, h4, h5, h6, [role="heading"]')) return "heading";
    if (el.closest('label, legend, caption, th, dt, summary, [role="columnheader"], [role="rowheader"], [role="term"]')) return "label";
    return "value";
  });
}

/**
 * Refuses a heading or a label as the place a value is read from, unless the
 * plan says the comparison is about that heading or label, or a pattern picks
 * the value out of it. The converse holds too: a comparison declared to be
 * about a heading must be pointed at one.
 */
async function requireSubject(locator: Locator | undefined, target: Target, subject: "value" | "heading" | "label", what: string): Promise<void> {
  if (!locator || target.source !== "page" || target.count) return;
  // A labelled target has already separated the value from the label that
  // names it, wherever the line sits, so what was read is the value.
  if (target.by === "labelled" && subject === "value") return;
  const kind = await elementKind(locator);
  if (subject !== "value") {
    if (kind !== subject) throw new Error(`${what} is about a ${subject}, and the target is not one. No result was recorded.`);
    return;
  }
  if (kind !== "value" && !target.pattern) {
    throw new Error(
      `${what} expects a value, and the target is a ${kind}: it names something and does not hold its value. Point at the element that shows the value, or give a pattern that picks the value out of this ${kind}. No result was recorded.`,
    );
  }
}

/**
 * When each page last began to settle: the action before it had been carried out by then. What the page sends from
 * a moment later on is its own, not the action's (`SessionGuard` in `safeguards.ts`).
 */
export const settlingSince = new WeakMap<Page, number>();

/**
 * Waits until the page has stopped changing after an action. A click may
 * start a client-side transition that neither the "load" event nor network
 * idleness reports reliably, so after the network goes quiet the URL and the
 * accessibility tree must also read the same twice in a row.
 */
export async function settle(page: Page): Promise<void> {
  settlingSince.set(page, Date.now());
  await page.waitForTimeout(150);
  await page.waitForLoadState("networkidle", { timeout: SETTLE_TIMEOUT_MS }).catch(() => {});
  const read = async () => `${page.url()}\n${await page.locator("body").ariaSnapshot().catch(() => "")}`;
  const deadline = Date.now() + STABLE_TIMEOUT_MS;
  let previous = await read();
  while (Date.now() < deadline) {
    await page.waitForTimeout(250);
    const current = await read();
    if (current === previous) return;
    previous = current;
  }
}

function parseNumber(text: string): number {
  const matches = text.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly one number in "${text}", found ${matches.length}. Narrow the target or pass a pattern.`,
    );
  }
  return Number(matches[0]!.replace(/,/g, ""));
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Reads the raw text behind a target, plus the element to highlight if any. */
async function readTarget(session: Session, target: Target): Promise<{ text: string; raw: string; locator?: Locator; scope?: string; present?: number }> {
  const { inside = [], ...read } = await readText(session, target);
  // What the page's fields hold now is known before anything is said of what was read.
  if (target.source === "page") await secretFields(session);
  // What lies around such a field shows nothing of its own where it shows nothing, or is named by what the field holds.
  if (inside.some((written) => read.text === "" || (written.length >= 3 && read.text.includes(written)))) throw new FieldHoldsSecret();
  const made = narrowed(read.text, target);
  if (made.text !== read.text) requireApart(session, read.text, (text) => narrowed(text, target).text === made.text);
  return { raw: read.text, ...read, ...made };
}

/**
 * Refuses what was taken out of a text (by a pattern, or as its number) where the text repeats what a field that holds
 * a secret has in it, unless the same is taken from it without that: a part of a secret is not known as one in what is
 * told and written down.
 */
function requireApart(session: Session, text: string, same: (text: string) => boolean): void {
  if (!session.vault.holdsLearned(text)) return;
  try {
    if (same(session.vault.scrub(text))) return;
  } catch {
    // Without it there is nothing to take.
  }
  throw new FieldHoldsSecret(SECRET_PART_READING);
}

/** The one number in a text that was read. */
function numberRead(session: Session, text: string): number {
  const number = parseNumber(text);
  requireApart(session, text, (rest) => parseNumber(rest) === number);
  return number;
}

/** Applies the target's pattern, if it has one. */
function narrowed(text: string, target: Target): { text: string } {
  if (target.source === "api" || target.count || !target.pattern) return { text };
  let pattern: RegExp;
  try {
    pattern = new RegExp(target.pattern);
  } catch {
    throw new FormError(`pattern is not a regular expression: ${clip(target.pattern, 80)}`);
  }
  const match = pattern.exec(text);
  if (!match || match[1] === undefined) {
    throw new Error(`Pattern ${target.pattern} with one capture group did not match "${text}".`);
  }
  return { text: match[1] };
}

/** The text behind a target before any pattern narrows it, plus the element to highlight if any. */
async function readText(session: Session, target: Target): Promise<{ text: string; locator?: Locator; scope?: string; present?: number; inside?: string[] }> {
  if (target.source === "api") {
    const response = session.apiResponses.get(target.responseId);
    if (!response) throw new Error(`Unknown responseId "${target.responseId}".`);
    if (target.field === "status") return { text: String(response.status) };
    let value: unknown = response.body;
    for (const key of target.jsonPath.split(".").filter(Boolean)) {
      if (value === null || typeof value !== "object" || !(key in value)) {
        throw new Error(`Path "${target.jsonPath}" not found in response ${target.responseId}.`);
      }
      value = (value as Record<string, unknown>)[key];
    }
    if (target.count) {
      if (!Array.isArray(value)) throw new Error(`Path "${target.jsonPath}" is not an array, so it cannot be counted.`);
      return { text: String(value.length) };
    }
    if (value === null || typeof value === "object") {
      throw new Error(`Path "${target.jsonPath}" is not a scalar value.`);
    }
    return { text: String(value) };
  }

  if (target.count) {
    const counted = await countIn(session, target);
    return { text: String(counted.count), scope: counted.scope, present: counted.present };
  }
  const { locator, text: valueOfLine } = await locateTarget(session.page, target);
  // An empty field holds no secret, and what the run put there itself is no news to it.
  const held = await inTime(secretFieldsAt(locator));
  const [own, inside] = [held.own, held.inside].map((fields) => fields.map(({ written }) => written.trim()).filter((written) => written !== "" && !isGiven(session, written))) as [string[], string[]];
  if (own.length > 0) throw new FieldHoldsSecret();
  let text: string;
  if (valueOfLine !== undefined) {
    // The value of a "Label: value" line, already separated from its label.
    text = valueOfLine;
  } else if (await ask(locator, (el) => el.matches("input, select, textarea")).catch(() => false)) {
    // A form control shows its value, not its inner text.
    text = squash(
      await ask(locator, (el) =>
        el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.textContent ?? "") : (el as HTMLInputElement | HTMLTextAreaElement).value,
      ),
    );
  } else if (target.read === "name") {
    // The accessible name is what the page tree shows in quotes after the role.
    const name = /^-\s+\S+\s+"((?:[^"\\]|\\.)*)"/.exec(await locator.ariaSnapshot());
    if (!name) throw new Error("The selected element has no accessible name.");
    text = squash(name[1]!.replace(/\\(.)/g, "$1"));
  } else {
    text = squash(await locator.innerText());
  }
  return { text, locator, inside };
}

export const suppliedOf = (s: Session): SuppliedState => (s.supplied ??= newState());

/**
 * Refuses a reading that is not evidence about the application: the
 * executor's own field, in every run; and in a run whose plan is not the
 * engine's own, anything but a page or an answer as the application served it.
 */
async function requireEvidence(s: Session, what: string, target: Target, locator: Locator | undefined, value = true): Promise<void> {
  let why: string | undefined;
  if (target.source === "api") {
    // Match or not: an answer that repeats its request would put what was sent into the result.
    if (s.untrustedPlan) why = answerNotEvidence(s.supplied?.requests[target.responseId], target.field === "status");
  } else {
    if (value) why = await ownField(s.supplied, locator);
    // In such a run a page the executor acted in is not read at all, match or not: what it shows may be what was typed, and that may be a secret.
    if (!why && s.untrustedPlan) why = pageNotEvidence(s.supplied, s.page.url(), await arrival(s.page)) ?? (value ? await restoredField(locator) : undefined);
  }
  if (why) throw new Error(`${what}: ${why} No result was recorded.`);
}

async function screenshot(session: Session, name: string, locator?: Locator): Promise<string> {
  const file = path.join(session.outDir, `${name}.png`);
  // Evidence is written inside the scenario's own directory, whatever the name is made from.
  if (path.dirname(path.resolve(file)) !== path.resolve(session.outDir)) {
    throw new Error("The screenshot name is not a plain file name.");
  }
  if (locator) {
    await locator.evaluate((el) => {
      (el as HTMLElement).style.outline = "3px solid #d6336c";
      (el as HTMLElement).style.outlineOffset = "3px";
    });
  }
  await session.page.screenshot({ path: file, fullPage: true });
  if (locator) {
    await locator.evaluate((el) => {
      (el as HTMLElement).style.outline = "";
      (el as HTMLElement).style.outlineOffset = "";
    });
  }
  return path.basename(file);
}

/** A picture behind a reading or a check, by file name in the scenario's directory, or why there is none. */
type Picture = { screenshot: string } | { noScreenshot: string };

/**
 * Keeps a picture of the page behind a reading or a check. A session that covers secrets (one whose pictures leave
 * the machine) keeps a covered picture of the window, scrolled to what was read where the page can show it, with
 * that framed (`evidencePicture`); any other keeps the whole page, as before. Never fails the step: a comparison
 * stands on what was read, not on its picture, so one that cannot be kept is said instead.
 */
async function keepPicture(session: Session, name: string, locator?: Locator): Promise<Picture> {
  try {
    if (!covering(session)) return { screenshot: await screenshot(session, name, locator) };
    const file = path.join(session.outDir, `${name}.jpg`);
    if (path.dirname(path.resolve(file)) !== path.resolve(session.outDir)) throw new Error("The screenshot name is not a plain file name.");
    let mark: Area | undefined;
    if (locator) {
      // Moving the window to what was read is the only thing done to the page, and only after it was read.
      await locator.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined);
      const box = await locator.boundingBox({ timeout: 1_000 }).catch(() => null);
      if (box) mark = [box.x, box.y, box.width, box.height];
    }
    const picture = await evidencePicture(session, mark);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, picture);
    return { screenshot: path.basename(file) };
  } catch (error) {
    return { noScreenshot: error instanceof NoPicture ? error.message : "The picture could not be taken." };
  }
}

// ---- evidence -------------------------------------------------------------

const trailOf = (s: Session) => (s.trail ??= { observed: {}, requests: {} });
const pagePath = (s: Session) => {
  const url = new URL(s.page.url());
  return `${url.pathname}${url.search}`;
};
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const describeRef = (ref: { by: string; role?: string; value: string }) => `${ref.by}${ref.role ? ` ${ref.role}` : ""} "${clip(ref.value, 80)}"`;

/** How a target identifies what it reads, in words. */
function describeTarget(target: Target): string {
  if (target.source === "api") return `response ${target.responseId} ${target.field}${target.jsonPath ? ` at ${target.jsonPath}` : ""}${target.count ? " (count)" : ""}`;
  const element = target.by === "cell" ? `cell in row ${target.row ? describeRef(target.row) : "?"}, column "${clip(target.value, 80)}"` : describeRef(target);
  return `${element}${target.within ? ` within ${describeRef(target.within)}` : ""}${target.pattern ? ` pattern ${clip(target.pattern, 80)}` : ""}${target.count ? " (count)" : ""}${target.all ? ` (one value from each ${target.items ? `of items ${describeRef(target.items)}` : "item"}, in the sequence shown)` : ""}`;
}

const placeOfTarget = (s: Session, target: Target, locator: Locator | undefined): Promise<string> =>
  placeOf(
    suppliedOf(s),
    target.source === "api"
      ? { source: "api", responseId: target.responseId, field: `${target.field} ${target.jsonPath}${target.count ? " (count)" : ""}` }
      : { source: "page", page: pagePath(s), locator, fallback: describeTarget({ ...target, pattern: undefined } as Target) },
  );

/**
 * The recorded values, among those named, that were read from the given place
 * showing the given text, with nothing in between that could have changed
 * it. An expected value calculated only from those is the value compared with
 * itself. On a run whose plan is the engine's own, any action in between is
 * taken to be what the comparison is about; otherwise only a change the
 * application accepted is.
 */
function sameReading(s: Session, names: string[], where: string, raw: string, sinceStep: number): string[] {
  const trail = trailOf(s);
  const writes = suppliedOf(s).writes;
  return names.filter((name) => {
    const reading = trail.readings?.[name];
    if (!reading || reading.where !== where || reading.raw !== clip(raw, 200)) return false;
    // A plan that is not the engine's own does not get to say that something changed in between.
    if (s.untrustedPlan) return true;
    if (reading.writes !== writes) return false;
    return trail.action === undefined || trail.action.step <= Math.min(reading.step, sinceStep);
  });
}

/** Why a comparison of two empty readings is not compared: the words the verdict gives after the assertion's id. */
export const EMPTY_READINGS = "would compare two empty readings, which is not evidence of the behaviour";

/**
 * Refuses an assertion as not evidence of the behaviour, for good: the reason is kept for the verdict, and the
 * assertion is not compared again in this scenario, by any other target or reading. A second try that reads the
 * same empty state another way must not turn the refusal into a pass.
 */
function refuseUninformative(s: Session, assertionId: string, why: string, message: string): never {
  (s.uninformative ??= new Map()).set(assertionId, why);
  throw new NotInformative(message);
}

/**
 * Refuses a comparison of two empty readings: an actual value of 0 against an expected value calculated only from
 * readings that are 0 as well, or an "at least" against such a baseline, which any reading meets. Both sides being
 * empty is what a broken page, a wrong target or a search that found nothing all look like, so the match would say
 * nothing about the behaviour under test. Emptiness is decided by the values, whatever way they were read: a count,
 * a number in a text such as "0 results", or an answer of the application. An expected 0 that the plan states itself
 * is not refused: the requirement says the list is empty.
 */
function requireInformative(s: Session, assertion: Scenario["assertions"][number], actual: number): void {
  if (!assertion.expected || !("formula" in assertion.expected)) return;
  const variables = formulaVariables(assertion.expected.formula);
  if (variables.length === 0 || !variables.every((v) => s.observations[v] === 0)) return;
  if (evaluateFormula(assertion.expected.formula, s.observations) !== 0) return;
  const trivially = assertion.kind === "number_at_least" ? actual >= 0 : actual === 0;
  if (!trivially) return;
  refuseUninformative(
    s,
    assertion.id,
    EMPTY_READINGS,
    `Assertion ${assertion.id} was not compared: it reads ${actual} and expects ${assertion.kind === "number_at_least" ? "at least " : ""}${variables.join(", ")}, which read 0. ${assertion.kind === "number_at_least" ? "Any reading is at least an empty baseline" : "Two empty readings agree whatever the application does"}, so they are not evidence of the behaviour. No result was recorded, and this assertion is not compared again in this scenario, by any target.`,
  );
}

/**
 * Why a check of a list's direction has no result: the words the verdict gives after the assertion's id, followed by
 * the safeguards its reading did not meet. The values it read are recorded as an observation (`recordSequence`), and
 * the direction is not verified.
 */
export const SEQUENCE_OBSERVED = "recorded the values a list shows as an observation only, without verifying the direction they run in";

/**
 * What a list's direction decided as passed covers, said in its evidence: the items the page had loaded when it was
 * read, and no more. A list that loads more of its items later (another page of it, more on scrolling) may run
 * otherwise among those.
 */
export const SEQUENCE_LOADED_ONLY = "it covers only the items the page had loaded when the list was read; items the list loads later (another page of it, or more on scrolling) were not read";

/** What a reading of a list gave, once every rule of the reading let it through. */
type SequenceRead = { values: SequenceValue[]; scope: string; container: Locator; items: number };

/**
 * Records what a check of a list's direction read. Where the reading met every safeguard (`decideSequence`), code has
 * decided the direction, and the assertion gets a result like any comparison: expected, the direction; actual, the
 * values as read, in the sequence the page shows them; a mismatch says at which value the direction breaks. Otherwise
 * it is recorded as an observation, never as a comparison: the values as read, and which safeguards the reading did
 * not meet. Such an assertion gets no result: its scenario is not checked on it (`SEQUENCE_OBSERVED`), and so never
 * passes or fails by it. Either is final: the assertion is not read again. What is recorded is held to the rules of
 * any check's evidence: secrets are scrubbed, and a value the run holds as a secret records nothing.
 */
async function recordSequence(
  s: Session,
  assertion: Scenario["assertions"][number],
  target: Target,
  found: SequenceRead,
  decided: ReturnType<typeof decideSequence>,
): Promise<string> {
  const id = assertion.id;
  await holdActed(s, found.container);
  // The reading was checked for the executor's own text as it was made; here, only a run whose plan is not the engine's own is held back.
  await requireEvidence(s, `Assertion ${id} was not recorded`, target, found.container, false);
  const evidence = await gatherEvidence(s, assertion, target, {
    locator: found.container,
    raw: found.values.map((v) => v.raw).join(" | "),
    matched: found.values.length,
    scope: "pass" in decided && decided.pass ? `${found.scope}; ${SEQUENCE_LOADED_ONLY}` : found.scope,
    sequence: {
      read: found.values.length,
      values: found.values.slice(0, SEQUENCE_KEPT),
      items: found.items,
      ...("breaksAt" in decided && decided.breaksAt !== undefined ? { breaksAt: decided.breaksAt } : {}),
    },
  });
  // A number leaves as itself, never as text in its place: one the run holds as a secret is not recorded at all.
  if ([...found.values.map((v) => v.value), ...evidence.before.map((b) => b.value)].some((n) => isSecretNumber(n, (text) => s.vault.scrub(text)))) {
    throw new Error(`Assertion ${id} was not recorded: a value read is a secret the run holds, and a secret is never recorded, not even as a number. No result was recorded.`);
  }
  // A run that collects takes its own covered pictures after every step, and does not take this one.
  const shot = capturing(s) ? undefined : await keepPicture(s, `check-${id}`, found.container);
  const numbers = found.values.map((v) => v.value);
  const listed = `${numbers.slice(0, 40).join(", ")}${numbers.length > 40 ? `, … (${numbers.length} values in all)` : ""}`;
  const direction = assertion.kind === "numbers_ascending" ? "ascending" : "descending";
  if ("pass" in decided) {
    const actual = clip(numbers.join(", "), 400);
    s.assertionResults.push({ assertionId: id, expected: direction, actual, pass: decided.pass, target, evidence, ...(shot ?? {}) });
    return `Recorded ${id}: expected the values ${direction}, read ${numbers.length} values in the sequence the page shows them: ${listed} -> ${decided.pass ? "match" : `MISMATCH (value ${decided.breaksAt} runs against the direction)`}. This result is final: do not check ${id} again, and do not read another list for it.`;
  }
  (s.sequenceObservations ??= []).push({ assertionId: id, evidence, unmet: decided.unmet, ...(shot ?? {}) });
  return `Observed ${id}, recorded as an observation only: the reading did not meet every safeguard for deciding the direction (${decided.unmet.map((u) => u.detail).join("; ")}), so this is neither a match nor a mismatch, and no reading of another list would change that. ${numbers.length} values read, in the sequence the page shows them: ${listed}. This is final: do not check ${id} again, and do not read another list for it.`;
}

/**
 * Compares an assertion with an observation as it was recorded at its own
 * moment. The page as it is now plays no part: nothing is located and nothing
 * is read, so the comparison cannot pick up a later state by accident.
 */
async function checkObservation(s: Session, assertion: Scenario["assertions"][number], name: string, target: Target | undefined): Promise<string> {
  const id = assertion.id;
  if (target) {
    throw new Error(
      `Assertion ${id} is about the observation "${name}" as it was recorded at its moment, not about the page as it is now. Call check for it without a target. No result was recorded.`,
    );
  }
  const numeric = assertion.kind === "number_equals" || assertion.kind === "number_at_least" || assertion.kind === "number_at_most";
  const recorded: number | string | undefined = numeric ? s.observations[name] : s.texts?.[name];
  if (recorded === undefined) {
    const when = s.scenario.observations?.find((o) => o.name === name)?.when;
    throw new Error(`Assertion ${id} cannot be checked yet: observation "${name}" has not been recorded${when ? ` (its moment: ${when})` : ""}. No result was recorded.`);
  }
  if (!assertion.expected) throw new Error(`Assertion ${id} has no expected value in the plan.`);
  const variables = "formula" in assertion.expected ? formulaVariables(assertion.expected.formula) : [];
  const stale = [name, ...variables].filter((v) => s.contested?.has(v));
  if (stale.length > 0) {
    throw new Error(`Assertion ${id} cannot be checked: ${stale.join(", ")} was needed at more than one moment while the plan gives it one. No result was recorded.`);
  }
  const expected = "literal" in assertion.expected ? assertion.expected.literal : evaluateFormula(assertion.expected.formula, s.observations);
  // An observation found by the very value it is now compared with shows only that the value appears somewhere.
  const foundBy = s.observedBy?.[name];
  const loop = foundBy ? circular(foundBy, expected, assertion) : undefined;
  if (loop) throw new Error(`Assertion ${id} was not compared: observation "${name}" was read from a target found by the expected value: ${loop} No result was recorded.`);
  const about = trailOf(s).readings?.[name];
  if (about?.where !== undefined && variables.length > 0) {
    // The observation itself, used in its own expected value, is the same reading by definition.
    const same = [...variables.filter((v) => v === name), ...sameReading(s, variables.filter((v) => v !== name), about.where, about.raw, about.step)];
    if (same.length === variables.length) {
      throw new Error(`Assertion ${id} was not compared: its expected value is calculated only from ${same.join(", ")}, read from the same place as "${name}" with nothing changed in between. That compares a value with itself. No result was recorded.`);
    }
  }
  if (typeof recorded === "number") requireInformative(s, assertion, recorded);
  let pass: boolean;
  if (typeof recorded === "number") {
    const difference = recorded - Number(expected);
    pass = assertion.kind === "number_equals" ? Math.abs(difference) < 1e-9 : assertion.kind === "number_at_least" ? difference > -1e-9 : difference < 1e-9;
  } else {
    pass = assertion.kind === "text_equals" ? recorded === squash(String(expected)) : recorded.includes(squash(String(expected)));
  }

  const trail = trailOf(s);
  const reading = trail.readings?.[name];
  const request = reading?.responseId ? trail.requests[reading.responseId] : undefined;
  const response = reading?.responseId ? s.apiResponses.get(reading.responseId) : undefined;
  const declared = s.scenario.observations?.find((o) => o.name === name);
  const evidence: Evidence = {
    step: s.steps.length + 1,
    ...(assertion.requirementId
      ? { requirement: { id: assertion.requirementId, ...(assertion.provenance ? { sourceId: assertion.provenance.sourceId, quote: clip(assertion.provenance.quote, 240) } : {}) } }
      : {}),
    expected: {
      kind: assertion.kind,
      ...("literal" in assertion.expected ? { literal: assertion.expected.literal } : { formula: assertion.expected.formula }),
      ...(assertion.unit ? { unit: assertion.unit } : {}),
    },
    // Who was signed in when the value was read, not who is signed in now.
    ...(reading?.actor ? { actor: reading.actor } : {}),
    resource: {
      ...(reading?.page ? { page: reading.page } : {}),
      ...(request && response ? { request: { ...request, status: response.status } } : {}),
    },
    before: [name, ...variables]
      .filter((v, i, all) => all.indexOf(v) === i && (Object.hasOwn(s.observations, v) || Object.hasOwn(s.texts ?? {}, v)))
      .filter((v) => typeof (s.observations[v] ?? undefined) === "number")
      .map((v) => ({ name: v, when: s.scenario.observations?.find((o) => o.name === v)?.when, value: s.observations[v]!, step: trail.observed[v] })),
    ...(trail.action ? { action: trail.action } : {}),
    target: { locatedBy: `observation "${name}" recorded at step ${reading?.step ?? "?"}${declared ? ` (${clip(declared.when, 120)})` : ""} from ${reading?.locatedBy ?? "an unknown target"}` },
    ...(reading ? { raw: reading.raw } : {}),
  };
  s.assertionResults.push({
    assertionId: id,
    // A secret read as a value, or expected as one, leaves as its placeholder, as everywhere else.
    expected: scrubbed(s.vault, expected),
    actual: scrubbed(s.vault, recorded),
    pass,
    target: { source: "observation", name, from: reading?.from ?? "page", recordedAtStep: reading?.step },
    evidence: scrubbed(s.vault, evidence),
    // The picture of the page when the value was read, not as it is now.
    ...(reading?.picture ?? {}),
  });
  return `Recorded ${id}: expected ${expected}, actual ${recorded} (observation "${name}", recorded at step ${reading?.step ?? "?"}) -> ${pass ? "match" : "MISMATCH"}. This result is final.`;
}

/**
 * Notes, after a step that worked, what later evidence needs from it. `input`
 * is the step as the executor wrote it: placeholders, never secret values.
 */
function noteStep(session: Session, tool: string, input: unknown): void {
  const trail = trailOf(session);
  const step = session.steps.length + 1;
  const given = (input ?? {}) as { element?: { by: string; role?: string; value: string }; method?: string; path?: string };
  // Entering an alias's secret is how a session takes on an identity. The alias is test data, not a person.
  const alias = /\{\{secret:([A-Za-z][A-Za-z0-9_]*)\./.exec(JSON.stringify(input ?? null))?.[1];
  if (alias && (tool === "fill" || tool === "api_request")) trail.actor = { alias, step };
  if ((tool === "click" || tool === "fill" || tool === "select" || tool === "upload" || tool === "press") && given.element) {
    trail.action = { step, tool, what: describeRef(given.element) };
  } else if (tool === "api_request" && given.method && given.method !== "GET") {
    trail.action = { step, tool, what: `${given.method} ${clip(String(given.path ?? ""), 120)}` };
  }
}

/**
 * A copy of a record with every text in it scrubbed of secrets, one text at a time, the run's withheld values (its
 * access secret, the bypass cookie) among them. Scrubbing the record written as JSON could break it apart where a
 * secret holds a quote or a backslash, or reach into the JSON's own syntax: a backslash the page wrote, then a value
 * whose first form starts with one, would leave an escape JSON does not have, and the comparison would be lost with it.
 */
export function scrubbed<T>(vault: SecretVault, value: T): T {
  if (typeof value === "string") return vault.scrub(value) as T;
  // A number stays a number: a check that reads a secret as one records nothing (`isSecretNumber`).
  if (Array.isArray(value)) return value.map((item) => scrubbed(vault, item)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, scrubbed(vault, v)])) as T;
  }
  return value;
}

/** Whether a number, as written, is a value the vault keeps as a secret: such a number is never recorded. One read from a page's text is held to `requireApart` as well. */
const isSecretNumber = (value: number, scrub: (text: string) => string) => /^(?:\{\{secret:[^}]+\}\}|\[not shown\])$/.test(scrub(String(value)));

/** Keeps back each check that rests on an observation that was refused, with the reason, and no other for that. */
function keepBack(s: Session): void {
  const RESTS = 'rests on the observation "';
  for (const one of s.scenario.assertions) {
    if (s.notRead?.get(one.id)?.startsWith(RESTS) === false) continue;
    const names = [...(one.actual ? [one.actual.observation] : []), ...(one.expected && "formula" in one.expected ? formulaVariables(one.expected.formula) : [])];
    const name = names.find((given) => s.notObserved?.has(given));
    if (name === undefined) s.notRead?.delete(one.id);
    else (s.notRead ??= new Map()).set(one.id, `${RESTS}${name}", which ${s.notObserved!.get(name)}`);
  }
}

/** Assembles the record behind one comparison from what the session holds. Secrets are scrubbed. */
async function gatherEvidence(
  s: Session,
  assertion: Scenario["assertions"][number],
  target: Target,
  found: { locator?: Locator; raw?: string; matched?: number; scope?: string; shown?: number; present?: number; sequence?: Evidence["sequence"] },
): Promise<Evidence> {
  const trail = trailOf(s);
  const formula = assertion.expected && "formula" in assertion.expected ? assertion.expected.formula : undefined;
  const evidence: Evidence = {
    step: s.steps.length + 1,
    ...(assertion.requirementId
      ? { requirement: { id: assertion.requirementId, ...(assertion.provenance ? { sourceId: assertion.provenance.sourceId, quote: clip(assertion.provenance.quote, 240) } : {}) } }
      : {}),
    expected: {
      kind: assertion.kind,
      ...(assertion.expected && "literal" in assertion.expected ? { literal: assertion.expected.literal } : {}),
      ...(formula ? { formula } : {}),
      ...(assertion.unit ? { unit: assertion.unit } : {}),
    },
    ...(trail.actor ? { actor: trail.actor } : {}),
    resource: {},
    before: (formula ? formulaVariables(formula) : [])
      .filter((name) => Object.hasOwn(s.observations, name))
      .map((name) => ({
        name,
        when: s.scenario.observations?.find((o) => o.name === name)?.when,
        value: s.observations[name]!,
        step: trail.observed[name],
      })),
    ...(trail.action ? { action: trail.action } : {}),
    target: { locatedBy: "" },
    ...(found.raw === undefined ? {} : { raw: clip(found.raw, 200) }),
    ...(found.sequence ? { sequence: found.sequence } : {}),
  };
  if (target.source === "api") {
    const response = s.apiResponses.get(target.responseId);
    const request = trail.requests[target.responseId];
    evidence.target = { locatedBy: `response ${target.responseId} ${target.field}${target.jsonPath ? ` at ${target.jsonPath}` : ""}${target.count ? " (count)" : ""}` };
    if (response && request) {
      evidence.resource.request = { ...request, status: response.status, body: clip(typeof response.body === "string" ? response.body : JSON.stringify(response.body ?? null), 300) };
    }
  } else {
    const url = new URL(s.page.url());
    evidence.resource.page = `${url.pathname}${url.search}`;
    evidence.target = {
      locatedBy: `${target.by === "cell" ? `cell in row ${target.row ? describeRef(target.row) : "?"}, column "${clip(target.value, 80)}"` : describeRef(target)}${target.pattern ? ` pattern ${clip(target.pattern, 80)}` : ""}${target.count ? " (count)" : ""}${target.all ? ` (one value from each ${target.items ? `of items ${describeRef(target.items)}` : "item"}, in the sequence shown)` : ""}`,
      ...(target.within ? { within: describeRef(target.within) } : {}),
      matched: found.matched ?? (found.locator ? 1 : undefined),
      ...(found.scope ? { scope: found.scope } : {}),
      ...(found.present !== undefined ? { shown: found.shown, present: found.present } : {}),
    };
    if (found.locator && (found.matched ?? 1) === 1) {
      evidence.target.visible = await found.locator.isVisible().catch(() => undefined);
      evidence.target.element = await ask(
        found.locator,
        (el) => {
          const text = (el.parentElement?.textContent ?? "").replace(/\s+/g, " ").trim();
          return {
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute("role") ?? undefined,
            context: text.length > 120 ? `${text.slice(0, 120)}…` : text,
          };
        },
      ).catch(() => undefined);
    }
  }
  return scrubbed(s.vault, evidence);
}

/**
 * Says why a target is circular, if it is: the text it is located by already
 * contains the expected value. Finding "$22.50" by searching for "$22.50"
 * shows the value appears somewhere, not that the total is $22.50. A test id
 * is a stable identity and is exempt, as is a declared heading or label
 * located as one.
 */
export function circular(target: Target, expected: number | string, assertion: { kind: string; unit?: string; subject?: string }): string | undefined {
  if (target.source !== "page" || target.count || target.by === "testid") return undefined;
  // A declared heading or label is identified by being one, which is checked separately; its wording is what is read.
  if (assertion.subject && assertion.subject !== "value") return undefined;
  const texts = locatingTexts(target);
  const advice = "Finding it there shows only that the value appears somewhere. Identify the element by its label, role, container or test id.";
  if (typeof expected === "number") {
    const wanted = [expected, ...(assertion.unit === "currency-hundredths" ? [expected / 100] : []), ...(assertion.unit === "currency-units" ? [expected * 100] : [])];
    for (const text of texts) {
      const match = numbersIn(text).find((m) => wanted.some((w) => Math.abs(m.value - w) < 1e-9));
      if (match) return `the target is located by the expected value itself ("${clip(text, 60)}" contains ${match.written}). ${advice}`;
    }
    const near = nearlyNamed(target, wanted);
    if (near) return `the target is located by a regular expression that nearly names the expected value (${near}). ${advice}`;
    return undefined;
  }
  const wantedText = squash(expected).toLowerCase();
  if (wantedText === "") return undefined;
  for (const text of texts) {
    if (squash(text).toLowerCase().includes(wantedText)) {
      return `the target is located by the expected text itself ("${clip(text, 60)}"). ${advice}${assertion.kind === "text_contains" ? " If the requirement is only that this text is shown, the plan must say so with a present assertion." : ""}`;
    }
  }
  return undefined;
}

/**
 * Says why a reading is circular, if it is: the text its element is located by already holds the value read. Locating
 * "$22.50" by searching for "$22.50" and reading it back gives $22.50 whatever the page means by it, so the reading
 * shows only that the value appears somewhere, not that this is the place the plan is about. It holds for every
 * reading, an observation as much as a comparison, whatever value is read: one read back from its own description
 * would make a mismatch as easily as a match. A test id is a stable identity and is exempt, as is a count, which reads
 * how many elements there are, and a response of the application's API, which is not located by any text. A number is
 * looked for as a number, in any of the forms given (the number written, and the same brought to the declared unit).
 */
export function circularReading(target: Target, read: number | string | readonly number[]): string | undefined {
  if (target.source !== "page" || target.count || target.by === "testid") return undefined;
  const advice = "A reading located by the value it reads shows only that the value appears somewhere, not that this element holds it. Identify the element by its label, role, container or test id.";
  for (const text of locatingTexts(target)) {
    if (typeof read === "string") {
      const wanted = squash(read);
      if (wanted !== "" && wholeWords(wanted).test(squash(text))) return `the target is located by the text it reads ("${clip(text, 60)}"). ${advice}`;
      continue;
    }
    const wanted = typeof read === "number" ? [read] : read;
    const match = numbersIn(text).find((m) => wanted.some((w) => Math.abs(m.value - w) < 1e-9));
    if (match) return `the target is located by a value it reads ("${clip(text, 60)}" contains ${match.written}). ${advice}`;
  }
  if (typeof read !== "string") {
    const near = nearlyNamed(target, typeof read === "number" ? [read] : read);
    if (near) return `the target is located by a regular expression that nearly names a value it reads (${near}). ${advice}`;
  }
  return undefined;
}

/**
 * The texts a page target finds its element by: its value, its pattern, and the row, container and items it names.
 * A regular expression is read for the text it looks for: the escapes of its punctuation are dropped ("22\\.50" looks
 * for 22.50), and its sets of characters and counts of repeats are left out, since "[0-9]{2}" names no number. Sets
 * that nearly name a number ("2[0-9]\\.50") are looked at apart (`namingRuns`).
 */
function locatingTexts(target: z.infer<typeof PageTarget>): string[] {
  const regex = (text: string) => text.replace(/\[(?:\\.|[^\]\\])*\]/g, " ").replace(/\{\d+(?:,\d*)?\}/g, "").replace(/\\/g, "");
  return [
    target.by === "matching" ? regex(target.value) : target.value,
    regex(target.pattern ?? ""),
    target.row?.value ?? "",
    target.within?.value ?? "",
    target.items?.value ?? "",
  ].filter((text) => text.trim() !== "");
}

/**
 * The regular expressions a page target finds its element by: its value, where it is one, and its pattern.
 */
function locatingRegexes(target: z.infer<typeof PageTarget>): string[] {
  return [target.by === "matching" ? target.value : "", target.pattern ?? ""].filter((source) => source.trim() !== "");
}

/** The digits a set of characters of a regular expression allows ("0-9", "\d", "25", "^3"), from its inside. */
function digitsOfSet(inside: string): Set<string> {
  const negated = inside.startsWith("^");
  const body = negated ? inside.slice(1) : inside;
  const named = new Set<string>();
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i]!;
    if (c === "\\") {
      if (body[i + 1] === "d") for (let d = 0; d <= 9; d += 1) named.add(String(d));
      i += 1;
    } else if (/\d/.test(c) && body[i + 1] === "-" && /\d/.test(body[i + 2] ?? "")) {
      for (let d = Number(c); d <= Number(body[i + 2]); d += 1) named.add(String(d));
      i += 2;
    } else if (/\d/.test(c)) named.add(c);
  }
  if (!negated) return named;
  return new Set([..."0123456789"].filter((d) => !named.has(d)));
}

/**
 * The runs of a regular expression that write a number, each as a regular expression of its own, where the run names
 * some of its digits: a digit written as itself, or a set that allows at most NARROW_SET of the ten ("2[0-9]\.50",
 * "[2][2]\.50", "\d+\.[5]0"). Such a run nearly names a value, and a value it fits is taken as named. A run whose every
 * set allows most digits ("[0-9]{2}", "\d+", "[\d,.]+") names none. Where a run cannot be made a regular expression of
 * its own, it is taken to fit any value: a reading is circular when in doubt, never trusted.
 */
const NARROW_SET = 3;
function namingRuns(source: string): RegExp[] {
  const runs: RegExp[] = [];
  let run = "";
  let names = false;
  const end = () => {
    if (names) {
      try {
        runs.push(new RegExp(`^(?:${run})$`, "u"));
      } catch {
        runs.push(/[\s\S]*/u);
      }
    }
    run = "";
    names = false;
  };
  for (let i = 0; i < source.length; ) {
    const c = source[i]!;
    if (c === "[") {
      let j = i + 1;
      while (j < source.length && source[j] !== "]") j += source[j] === "\\" ? 2 : 1;
      const digits = digitsOfSet(source.slice(i + 1, j));
      if (digits.size === 0) end();
      else {
        run += source.slice(i, j + 1);
        if (digits.size <= NARROW_SET) names = true;
      }
      i = j + 1;
    } else if (c === "\\") {
      const next = source[i + 1] ?? "";
      if (next === "d" || next === "." || next === ",") run += `\\${next}`;
      else end();
      i += 2;
    } else if (/\d/.test(c)) {
      run += c;
      names = true;
      i += 1;
    } else if (c === "." || c === ",") {
      run += c === "." ? "\\." : c;
      i += 1;
    } else if (c === "{" && run !== "") {
      const close = source.indexOf("}", i);
      const count = close < 0 ? "" : source.slice(i, close + 1);
      if (/^\{\d+(?:,\d*)?\}$/.test(count)) {
        run += count;
        i = close + 1;
      } else {
        end();
        i += 1;
      }
    } else if ((c === "+" || c === "*" || c === "?") && run !== "" && !/[+*?]$/.test(run)) {
      run += c;
      i += 1;
    } else {
      end();
      i += 1;
    }
  }
  end();
  return runs;
}

/** How a number may be written where a page shows it: as it is, with two decimals, without its fraction, grouped by thousands. */
function writtenForms(value: number): string[] {
  const forms = new Set([String(value), value.toFixed(2), String(Math.trunc(value))]);
  for (const form of [...forms]) forms.add(form.replace(/^(-?\d+)/, (whole) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
  return [...forms];
}

/** A regular expression the target is located by that nearly names one of the numbers (`namingRuns`), as words, or undefined. */
function nearlyNamed(target: z.infer<typeof PageTarget>, wanted: readonly number[]): string | undefined {
  for (const source of locatingRegexes(target)) {
    const runs = namingRuns(source);
    for (const value of wanted) {
      const form = writtenForms(value).find((written) => runs.some((run) => run.test(written)));
      if (form !== undefined) return `"${clip(source, 60)}" nearly names ${form}`;
    }
  }
  return undefined;
}

/** The numbers a text writes, each as written and as a number. A number inside a word is part of a name ("TAKE15"), not a number. */
function numbersIn(text: string): { written: string; value: number }[] {
  return (text.match(/(?<![\p{L}\p{N}_])\d[\d,]*(?:\.\d+)?(?![\p{L}_])/gu) ?? []).map((written) => ({ written, value: Number(written.replace(/,/g, "")) }));
}

// ---- parts of pages -----------------------------------------------------------

export const PART_OF_A_PAGE =
  "NOTE: this address returned a part of a page, not a whole page. The application loads it into another page (a dialog, a panel), and what that page's scripts add, such as the buttons that submit a form, is missing here. Do not work from this address: go to the page that links to it and click the link there.";

/**
 * Some addresses answer with a piece of HTML that the application places
 * inside a page it already shows. Opened on its own, such a piece has no
 * scripts and so lacks whatever they draw. A whole page declares itself with
 * an html, head or body element; a piece does not. Decided from the response
 * as the server sent it, since a browser wraps anything in those elements.
 */
export async function partOfAPage(response: { headers(): Record<string, string>; text(): Promise<string> } | null): Promise<string | undefined> {
  if (!response || !/html/i.test(response.headers()["content-type"] ?? "")) return undefined;
  // Loaded, it is there at once, but for a page that is frozen: the browser asks that page for it.
  const body = await inTime(response.text(), 5_000).catch(() => "");
  if (body.trim() === "" || /<(html|head|body)[\s>]/i.test(body)) return undefined;
  return PART_OF_A_PAGE;
}

// ---- synthetic files --------------------------------------------------------

/** A picture of one transparent pixel. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/**
 * The content of a file made for a test. It depends on the name and kind
 * alone, so a plan can state it in advance and a repeat sends the same bytes.
 * Nothing is ever read from the machine the test runs on.
 */
export function syntheticFile(name: string, kind: "text" | "image"): { name: string; mimeType: string; buffer: Buffer } {
  return kind === "image"
    ? { name, mimeType: "image/png", buffer: PIXEL }
    : { name, mimeType: "text/plain", buffer: Buffer.from(`Synthetic test file ${name}`, "utf8") };
}

// ---- tools ----------------------------------------------------------------

// ---- values that may be shown ------------------------------------------------

/** Field types whose values are credentials or personal details, or are not typed by a person at all. */
const PRIVATE_TYPES = new Set(["password", "email", "tel", "hidden", "file"]);
/** Words naming a field for credentials or personal details, wherever its name, label or hint has them. */
const PRIVATE_WORDS =
  /pass(?:word|code|phrase)?|e-?mail|phone|mobile|\btel(?:ephone)?\b|\bcard\b|\bcv[cv]2?\b|security code|expir|\biban\b|\bbic\b|\bswift\b|account (?:number|no)|sort code|routing|\bssn\b|social security|passport|national (?:id|insurance)|\btax\b|\bvat\b|post ?code|postal|\bzip\b|address|street|\bcity\b|\btown\b|country|birth|\bdob\b|\bage\b|gender|honorific|salutation|first ?name|last ?name|sur ?name|given ?name|family ?name|full ?name|user ?name|\blogin\b|sign[- ]?in|one[- ]time|\botp\b|verification|\bcode\b|token|secret|\bpin\b|company|organi[sz]ation|signature/i;
/** Words that make a field about people, wherever its label, hint, legend or nearby text has them. */
const PEOPLE_WORDS = new Set([
  "account", "accounts", "admin", "admins", "administrator", "administrators", "advisor", "advisors", "adviser", "advisers", "agent", "agents",
  "applicant", "applicants", "assignee", "assignees", "attendee", "attendees", "author", "authors", "beneficiary", "beneficiaries", "buyer",
  "buyers", "candidate", "candidates", "child", "children", "citizen", "citizens", "client", "clients", "colleague", "colleagues", "contact",
  "contacts", "dependant", "dependants", "dependent", "dependents", "doctor", "doctors", "family", "friend", "friends", "guest", "guests",
  "holder", "holders", "id", "ids", "member", "members", "name", "names", "nurse", "nurses", "owner", "owners", "parent", "parents", "partner",
  "partners", "patient", "patients", "people", "person", "persons", "profile", "profiles", "recipient", "recipients", "resident", "residents",
  "reviewer", "reviewers", "seller", "sellers", "sender", "senders", "spouse", "staff", "student", "students", "subscriber", "subscribers",
  "teacher", "teachers", "team", "teams", "tenant", "tenants", "user", "users", "visitor", "visitors", "volunteer", "volunteers", "who", "whom",
  "worker", "workers",
]);
/**
 * A noun for someone who does something (-er, -ee, -or, -ist, -ant, -ent, singular or plural) names people too, as
 * far as it is not one of the common words for things and choices written the same way (`THINGS`).
 */
const AGENT_NOUN = /^\p{L}{2,}(?:er|ee|or|ist|ant|ent)s?$/u;
const THINGS = new Set([
  "adapter", "adapters", "adaptor", "adaptors", "after", "apartment", "apartments", "bigger", "blender", "blenders", "border", "borders",
  "center", "centers", "chapter", "chapters", "character", "characters", "charger", "chargers", "cheaper", "checklist", "coffee", "color",
  "colors", "comment", "comments", "component", "components", "computer", "computers", "container", "containers", "content", "contents",
  "copper", "corner", "corners", "cover", "covers", "current", "degree", "degrees", "department", "departments", "document", "documents",
  "door", "doors", "element", "elements", "enter", "equipment", "event", "events", "exterior", "faster", "fee", "fees", "filter", "filters",
  "floor", "floors", "flower", "flowers", "flavor", "flavors", "folder", "folders", "garment", "garments", "heater", "heaters", "higher",
  "indoor", "interior", "larger", "layer", "layers", "leather", "letter", "letters", "list", "lists", "liter", "liters", "longer", "lower",
  "marker", "markers", "meter", "meters", "minor", "mirror", "mirrors", "monitor", "monitors", "motor", "motors", "newer", "number", "numbers",
  "older", "other", "others", "outdoor", "over", "paper", "papers", "pendant", "pendants", "percent", "plant", "plants", "playlist", "polyester",
  "poster", "posters", "power", "printer", "printers", "recent", "restaurant", "restaurants", "router", "routers", "rubber", "sensor", "sensors",
  "shorter", "silver", "smaller", "statement", "statements", "sticker", "stickers", "summer", "sweater", "sweaters", "timer", "timers",
  "toaster", "toasters", "tower", "towers", "trailer", "trailers", "tree", "trees", "under", "variant", "variants", "water", "whatever",
  "winter", "wishlist",
]);
/** Words that make a field a search: what is typed there is what is looked for. */
const SEARCH_WORDS = /\b(?:search|find|filter|look ?up|query|keywords?)\b/i;
/** What a list a person chooses from may be for, for its choice to be shown: how results are sorted, filtered or shown, and the kind or size of an item. */
const CHOICE_WORDS =
  /\b(?:sort(?:ed|ing)?|filter(?:ed|s)?|categor(?:y|ies)|departments?|sizes?|colou?rs?|flavou?rs?|quantity|qty|per page|show|view|display|brand|style|material|rating|price)\b/i;
/** Words that make a list one for how results are sorted: what is chosen there is a way to sort, never a person. */
const SORT_WORDS = /\bsort(?:ed|ing)?\b/i;
/**
 * What an option of a list for sorting says: a way to sort. A list most of whose options say so is one for sorting,
 * whatever its label (one labelled with a word for a sequence that is not "sort"), and only an option that says so
 * itself is shown when it is chosen there.
 */
const SORT_WAYS =
  /\b(?:newest|oldest|latest|earliest|most recent|relevan(?:ce|t)|ascending|descending|low(?:est)? to high(?:est)?|high(?:est)? to low(?:est)?|a\s*[-\u2013]\s*z|z\s*[-\u2013]\s*a|cheapest|best[- ]?sell(?:ing|ers?)|(?:most )?popular(?:ity)?|alphabetical(?:ly)?|price|rating|featured|recommended)\b/i;
const QUANTITY_WORDS = /\b(?:quantity|qty)\b/i;

/**
 * Whether a value looks like a credential or personal details whatever field it is in: an e-mail address, a phone,
 * card or account number, a post code, a run of five digits or more, or anything the report's redaction would change.
 */
function looksPrivate(value: string): boolean {
  return (
    value.includes("@") ||
    (value.match(/\d/g) ?? []).length >= 7 ||
    /\d{5}/.test(value) ||
    /\+\s*\d/.test(value) ||
    // An account number in the international form: a country, two check digits, then letters and digits.
    /\b[A-Z]{2}\d{2}(?:\s?[A-Z\d]){10,}\b/i.test(value) ||
    // A post code of the form the United Kingdom and Canada use ("SW1A 1AA", "K1A 0B1").
    /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(value) ||
    /\b[A-Z]\d[A-Z]\s*\d[A-Z]\d\b/i.test(value) ||
    value.length > 120 ||
    /[\r\n]/.test(value) ||
    redact(value) !== value
  );
}

/** Whether one of the texts puts the value in quotation marks, as it is (in any case). */
function quotedIn(value: string, texts: readonly string[]): boolean {
  const wanted = value.replace(/\s+/g, " ").trim();
  if (wanted === "") return false;
  const pattern = new RegExp(`["\u201C\u201D'\u2018\u2019\u00AB\u00BB]\\s*${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*["\u201C\u201D'\u2018\u2019\u00AB\u00BB]`, "iu");
  return texts.some((text) => pattern.test(text.replace(/\s+/g, " ")));
}

/** Whether the approved text, or the scenario's own words, state a value verbatim (as whole words, in any case). */
function statedIn(value: string, texts: readonly string[]): boolean {
  const wanted = value.replace(/\s+/g, " ").trim();
  if (wanted === "") return false;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
  return texts.some((text) => pattern.test(text.replace(/\s+/g, " ")));
}

/**
 * Whether the value a fill or select step enters may be shown to people: in the report and in the live log. Hidden,
 * whatever else holds:
 *
 * - a value from a secret placeholder, or holding a value the vault keeps; test data (a test account's name or user
 *   name); a value entered hidden before in the run; and a value that looks like a credential or personal details;
 * - a value entered in a field for credentials or personal details, by its type, its autocomplete tokens, or the
 *   words of its name, label, hint, legend, the text beside it or the search it belongs to.
 *
 * Shown, of the rest, is a value the approved text or the scenario's own words state verbatim: the owner has seen it.
 * Otherwise nothing is shown once the browser has been given or has used a credential (`Session.credentialed`):
 * signed in, a page may show anyone's details, and a value typed or chosen there may be one of them. Before that, a
 * value is shown only in three kinds of field whose words do not name people:
 *
 * - a search box: what is searched for;
 * - a list chosen from for how results are sorted, filtered or shown, or for an item's kind, size or colour;
 * - a quantity, as a whole number of at most four digits.
 *
 * Every other field is hidden, and so is anything that cannot be decided.
 */
async function mayShow(s: Session, field: Locator, value: string): Promise<boolean> {
  if (s.enteringSecret || value.trim() === "") return false;
  if (s.vault.scrub(value) !== value || s.vault.touches(value)) return false;
  if (overlaps(value, s.testData ?? []) || overlaps(value, s.hiddenEntries ?? [])) return false;
  if (looksPrivate(value)) return false;
  // Inside the page no helper is defined: a function declared here would not exist there.
  const about = await ask(
    field,
    (el) => {
      // What names the field, what describes it, and the text beside it, each as elements to read.
      const nodes: (Element | null)[][] = [[], [], []];
      const naming: string[] = [el.getAttribute("aria-label") ?? "", el.getAttribute("placeholder") ?? "", el.getAttribute("title") ?? ""];
      if ("labels" in el && (el as HTMLInputElement).labels) nodes[0]!.push(...Array.from((el as HTMLInputElement).labels!));
      for (const id of (el.getAttribute("aria-labelledby") ?? "").split(/\s+/)) if (id) nodes[0]!.push(document.getElementById(id));
      nodes[0]!.push(el.closest("label"));
      for (let set = el.closest("fieldset"); set; set = set.parentElement ? set.parentElement.closest("fieldset") : null) nodes[0]!.push(set.querySelector(":scope > legend"));
      const landmark = el.closest('[role="search"], search');
      if (landmark) {
        naming.push(landmark.getAttribute("aria-label") ?? "");
        for (const id of (landmark.getAttribute("aria-labelledby") ?? "").split(/\s+/)) if (id) nodes[0]!.push(document.getElementById(id));
      }
      for (const id of (el.getAttribute("aria-describedby") ?? "").split(/\s+/)) if (id) nodes[1]!.push(document.getElementById(id));
      // The element just before the field, or before the one that holds it: what a person reads as its label when it has none.
      nodes[2]!.push(el.previousElementSibling, el.parentElement && el.parentElement !== document.body ? el.parentElement.previousElementSibling : null);
      const read: string[][] = [naming, [], []];
      for (let group = 0; group < nodes.length; group++) {
        for (const node of nodes[group]!) {
          if (!node) continue;
          // A label that wraps its control would otherwise also hold the control's options or value.
          const copy = node.cloneNode(true) as Element;
          for (const inner of Array.from(copy.querySelectorAll("select, option, input, textarea"))) inner.remove();
          const text = (copy.textContent ?? "").replace(/\s+/g, " ").trim();
          if (text && (group < 2 || text.length <= 60)) read[group]!.push(text);
        }
      }
      const type = (el.getAttribute("type") ?? "").toLowerCase();
      return {
        tag: el.tagName.toLowerCase(),
        type,
        role: (el.getAttribute("role") ?? "").toLowerCase(),
        autocomplete: (el.getAttribute("autocomplete") ?? "").toLowerCase(),
        naming: read[0]!.filter(Boolean).join(" "),
        hints: [...read[1]!, ...read[2]!].join(" "),
        attributes: `${el.getAttribute("name") ?? ""} ${el.id}`,
        search: type === "search" || el.getAttribute("role") === "searchbox" || landmark !== null,
        options: el.tagName === "SELECT" ? Array.from((el as HTMLSelectElement).options).map((o) => (o.textContent ?? "").replace(/\s+/g, " ").trim()).filter((o) => o !== "") : [],
      };
    },
  ).catch(() => undefined);
  if (!about) return false;
  if (PRIVATE_TYPES.has(about.type)) return false;
  // Every autocomplete token but "on" and "off" names a kind of personal detail or credential.
  if (about.autocomplete.split(/\s+/).some((token) => token !== "" && token !== "on" && token !== "off")) return false;
  const everything = `${about.naming} ${about.hints} ${about.attributes}`;
  if (PRIVATE_WORDS.test(everything)) return false;
  const words = everything.toLowerCase().match(/\p{L}+/gu) ?? [];
  // A list for sorting holds ways to sort: by its label, or by its options when most of them are, and then only a way
  // to sort chosen there counts. Elsewhere a noun for someone who does something names people.
  const sorting =
    about.tag === "select" &&
    (SORT_WORDS.test(about.naming) || (about.options.length >= 2 && about.options.filter((o) => SORT_WAYS.test(o)).length * 2 >= about.options.length && SORT_WAYS.test(value)));
  const people = words.some((w) => PEOPLE_WORDS.has(w)) || (!sorting && words.some((w) => !THINGS.has(w) && AGENT_NOUN.test(w)));
  // The owner has seen what the approved text states. Signed in, or in a field about people, a single word the text
  // happens to use ("price", "will") is not enough: the text must put the value in quotation marks, or the value must
  // be more than one word.
  const approved = s.approvedText ?? [];
  if (statedIn(value, approved) && ((!s.credentialed && !people) || quotedIn(value, approved) || (value.trim().match(/\p{L}+/gu) ?? []).length > 1)) return true;
  if (s.credentialed || people) return false;
  const typed = about.tag === "input" && (about.type === "" || about.type === "text" || about.type === "search");
  if ((typed || about.role === "searchbox" || about.role === "combobox") && about.tag !== "select" && (about.search || SEARCH_WORDS.test(about.naming))) return true;
  if (about.tag === "select" && (CHOICE_WORDS.test(about.naming) || sorting)) return true;
  const number = about.tag === "input" && (about.type === "number" || about.type === "" || about.type === "text");
  if ((number || about.role === "spinbutton") && QUANTITY_WORDS.test(about.naming) && /^\d{1,4}$/.test(value.trim())) return true;
  return false;
}

type Handlers = { [K in ToolName]: (s: Session, input: z.infer<(typeof schemas)[K]>) => Promise<string> };

const handlers: Handlers = {
  async navigate(s, { path: p }) {
    if (!p.startsWith("/") || p.startsWith("//")) throw new FormError('path must start with a single "/".');
    // Where it leads, as the browser resolves it: "/\host" is another website's address however it begins.
    const address = new URL(p, s.baseUrl);
    if (address.origin !== new URL(s.baseUrl).origin) throw new FormError("path must lead to a page of the application itself.");
    const state = suppliedOf(s);
    state.opened = { not: "the page could not be opened" };
    const response = await s.page.goto(address.toString(), { waitUntil: "load" });
    await settle(s.page);
    // Where the page ended up once it had settled, fragment included: a page may send itself on.
    // How the page now shown was reached: a page may go back in the browser's history by itself.
    const arrivedBy = await inTime(arrival(s.page));
    noteOpened(state, p, response ? { method: response.request().method(), status: response.status() } : undefined, s.page.url(), arrivedBy);
    const part = await partOfAPage(response);
    return `${part ? `${part}\n` : ""}${await describePage(s)}`;
  },

  async click(s, { element }) {
    await noteInput(suppliedOf(s));
    const clicked = await locate(s.page, element);
    await holdActed(s, clicked);
    await clicked.click();
    await settle(s.page);
    return describePage(s);
  },

  async fill(s, { element, text }) {
    const field = await locate(s.page, element);
    await holdActed(s, field);
    // A password field filled, whatever with: the browser may be signed in from here on.
    if ((await field.getAttribute("type").catch(() => null))?.toLowerCase() === "password") s.credentialed = true;
    // Decided before the field is touched, from the field as it is and the value as given.
    s.entryShown = await mayShow(s, field, text);
    await noteInput(suppliedOf(s), field);
    if (s.enteringSecret) await noteSecretField(s, field, text);
    await field.fill(text);
    // Some pages move the caret when a field takes the focus, and the new text
    // then lands after the old. What the field holds is checked; if it is not
    // what was given, the field is emptied and the text typed key by key.
    const holds = () => field.inputValue().catch(() => text);
    if ((await holds()) !== text) {
      await field.evaluate((el) => {
        (el as HTMLInputElement).value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      if (text !== "") await field.pressSequentially(text);
    }
    (s.given ??= []).push(text.trim());
    const now = await holds();
    // What the page made of a secret is not told, nor what a field that cannot be asked holds.
    const kept = now !== text && (await inTime(secretFieldsAt(field)).then(({ own }) => own.length > 0, () => true));
    // Lists of suggestions and live filters answer a moment after typing.
    await s.page.waitForTimeout(TYPING_PAUSE_MS);
    await settle(s.page);
    const page = await describePage(s);
    return now === text ? page : `NOTE: the field now holds ${kept ? "something other than what was given" : `${JSON.stringify(now)}, which is not exactly what was given`}. The page may format what is typed, or may not have taken it.\n${page}`;
  },

  async select(s, { element, option }) {
    const list = await locate(s.page, element);
    await holdActed(s, list);
    s.entryShown = await mayShow(s, list, option);
    await noteInput(suppliedOf(s), list);
    await list.selectOption({ label: option });
    (s.given ??= []).push(option.trim());
    await settle(s.page);
    return describePage(s);
  },

  async press(s, { element, key }) {
    const pressed = await locate(s.page, element);
    await holdActed(s, pressed);
    // A key is not a value: the element is not marked as holding the executor's input, only the page as acted in.
    await noteInput(suppliedOf(s));
    await pressed.press(key);
    await settle(s.page);
    return describePage(s);
  },

  async upload(s, { element, files }) {
    if (new Set(files.map((f) => f.name.toLowerCase())).size !== files.length) throw new Error("Each file needs its own name. Nothing was chosen.");
    const made = files.map((f) => syntheticFile(f.name, f.kind));
    const control = await locate(s.page, element);
    await holdActed(s, control);
    await noteInput(suppliedOf(s), control);
    // The file field itself takes the files directly. Anything else must open
    // the browser's file dialog when clicked; that dialog is the only way a
    // file enters the page, and it is given these synthetic files and no other.
    const field = await ask(control, (el) => el.tagName === "INPUT" && (el as HTMLInputElement).type === "file").catch(() => false);
    if (field) {
      if (made.length > 1 && !(await ask(control, (el) => (el as HTMLInputElement).multiple))) {
        throw new Error("This file field takes one file. Nothing was chosen.");
      }
      await control.setInputFiles(made);
    } else {
      const dialog = s.page.waitForEvent("filechooser", { timeout: LOCATE_TIMEOUT_MS }).catch(() => undefined);
      await control.click();
      const chooser = await dialog;
      // The field the files go into, which is not the element that was clicked.
      if (chooser) await noteInput(suppliedOf(s), chooser.element());
      if (!chooser) {
        throw new Error(`${describeRef(element)} was clicked and opened no file dialog, so it is not a control for choosing files. Nothing was chosen.`);
      }
      if (made.length > 1 && !chooser.isMultiple()) {
        await chooser.setFiles([]).catch(() => undefined);
        throw new Error("This file field takes one file. Nothing was chosen.");
      }
      await chooser.setFiles(made);
    }
    await settle(s.page);
    const listing = made.map((f) => `${f.name} (${f.buffer.length} bytes, ${f.mimeType}${f.mimeType === "text/plain" ? `, content ${JSON.stringify(f.buffer.toString("utf8"))}` : ""})`).join("; ");
    return `Chose ${made.length} file${made.length === 1 ? "" : "s"}: ${listing}\n${await describePage(s)}`;
  },

  async api_request(s, { method, path: p, body }) {
    if (!p.startsWith("/") || p.startsWith("//")) throw new FormError('path must start with a single "/".');
    const url = new URL(p, s.baseUrl);
    if (!requestAllowed(s.writes, method, url.pathname)) {
      throw new Error(`${method} ${url.pathname} is not permitted in this session.`);
    }
    if (url.origin !== new URL(s.baseUrl).origin) throw new Error("path must stay on the application.");
    // Redirects are reported, not followed: the application must not be able
    // to send this request anywhere else.
    const response = await engineFetch(s.context.request, url.toString(), s.access, {
      method,
      data: body === undefined ? undefined : (body as object),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // not JSON; keep the text
    }
    const id = `R${s.apiResponses.size + 1}`;
    s.apiResponses.set(id, { status: response.status(), body: parsed, headers: response.headers() });
    suppliedOf(s).requests[id] = { method, path: `${url.pathname}${url.search}${url.hash}`, status: response.status(), body: body !== undefined };
    if (method !== "GET" && response.status() < 400) suppliedOf(s).writes += 1;
    trailOf(s).requests[id] = { step: s.steps.length + 1, method, path: url.pathname };
    return JSON.stringify({ responseId: id, status: response.status(), body: parsed });
  },

  async observe(s, { name, target }) {
    const declared = s.scenario.observations;
    const mine = declared?.find((o) => o.name === name);
    if (declared && !mine) {
      throw new Error(`The plan declares no observation "${name}". Declared: ${declared.map((o) => `${o.name} (${o.when})`).join("; ") || "none"}.`);
    }
    if (Object.hasOwn(s.observations, name) || Object.hasOwn(s.texts ?? {}, name)) {
      // One name is one moment. A second reading would silently change what
      // every formula means, so it is refused, and the name is marked: a
      // formula that uses it can no longer be trusted to mean this moment.
      (s.contested ??= new Set()).add(name);
      throw new Error(
        `Observation "${name}" is already recorded as ${s.observations[name] ?? JSON.stringify(s.texts?.[name])}${mine ? `, for this moment: ${mine.when}` : ""}. It cannot be recorded again, and no assertion whose formula uses it can be checked from here on.`,
      );
    }
    // An assertion that rests on what was not read is not compared either, and says why.
    const refused = (error: unknown): never => {
      if (error instanceof FieldHoldsSecret) {
        (s.notObserved ??= new Map()).set(name, error.why);
        keepBack(s);
      }
      throw error;
    };
    const { text, raw, locator, scope } = await readTarget(s, target).catch(refused);
    if (locator) await holdActed(s, locator);
    await requireSubject(locator, target, "value", `Observation "${name}"`);
    await requireEvidence(s, `Observation "${name}" was not recorded`, target, locator);
    const trail = trailOf(s);
    const where = await placeOfTarget(s, target, locator);
    const reading = () => {
      // What was refused for this observation alone can be compared after all.
      if (s.notObserved?.delete(name)) keepBack(s);
      (s.observedBy ??= {})[name] = target;
      trail.observed[name] = s.steps.length + 1;
      (trail.readings ??= {})[name] = {
        where,
        writes: suppliedOf(s).writes,
        step: s.steps.length + 1,
        from: target.source,
        locatedBy: `${describeTarget(target)}${scope ? `, counted ${scope}` : ""}`,
        raw: clip(raw, 200),
        ...(target.source === "page" ? { page: pagePath(s) } : { responseId: target.responseId }),
        ...(trail.actor ? { actor: trail.actor } : {}),
      };
    };
    // A run that collects takes its own covered picture after every step, and keeps no other.
    const pictured = async () => {
      if (target.source !== "page" || capturing(s)) return;
      const picture = await keepPicture(s, `reading-${s.steps.length + 1}`, locator);
      const made = trail.readings?.[name];
      if (made) made.picture = picture;
    };
    if (mine?.type === "text") {
      const loop = circularReading(target, text);
      if (loop) throw new Error(`Observation "${name}" was not recorded: ${loop}`);
      (s.texts ??= {})[name] = text;
      reading();
      await pictured();
      return `Recorded ${name} = ${JSON.stringify(text)}`;
    }
    let read: number;
    try {
      read = numberRead(s, text);
    } catch (error) {
      return refused(error);
    }
    const value = reconcile(mine?.unit, raw, read);
    if (!value.comparable) throw new Error(`Observation "${name}" was not recorded: ${value.why}.`);
    const loop = circularReading(target, [read, value.value].filter((n): n is number => typeof n === "number" && Number.isFinite(n)));
    if (loop) throw new Error(`Observation "${name}" was not recorded: ${loop}`);
    s.observations[name] = value.value;
    reading();
    await pictured();
    return `Recorded ${name} = ${value.value}${value.converted ? ` (read as ${read}, converted to the declared unit)` : ""}`;
  },

  async check(s, { assertionId, target }) {
    const assertion = s.scenario.assertions.find((a) => a.id === assertionId);
    if (!assertion) throw new Error(`No assertion "${assertionId}" in this scenario.`);
    if (s.assertionResults.some((r) => r.assertionId === assertionId)) {
      throw new Error(`Assertion ${assertionId} already has a recorded result; it cannot be re-checked.`);
    }
    const refused = s.uninformative?.get(assertionId);
    if (refused !== undefined) {
      throw new NotInformative(`Assertion ${assertionId} was refused earlier in this scenario: it ${refused}. That refusal is final; the assertion is not compared again, by any target or reading. No result was recorded.`);
    }
    if (s.notRead?.has(assertionId)) {
      throw new Error(`Assertion ${assertionId} was refused earlier in this scenario: it ${s.notRead.get(assertionId)}. That refusal is final; the assertion is not compared again, by any target or reading. No result was recorded.`);
    }
    const sequenceRefusedAt = s.sequenceRefused?.get(assertionId);
    if (sequenceRefusedAt !== undefined) {
      throw new Error(
        `Assertion ${assertionId} was refused at step ${sequenceRefusedAt}: a sequence is read once, from the list the check was first pointed at, and a refusal of that reading is final. The assertion is not compared again in this scenario, by any target. No result was recorded.`,
      );
    }
    const observedAt = s.sequenceObservations?.find((o) => o.assertionId === assertionId)?.evidence.step;
    if (observedAt !== undefined) {
      throw new Error(
        `Assertion ${assertionId} was read at step ${observedAt} and recorded as an observation only, as its reading did not meet every safeguard; the direction its values run in is not verified. A sequence is read once: it is not read again in this scenario, from that list or another. No result was recorded.`,
      );
    }

    if (assertion.actual) return checkObservation(s, assertion, assertion.actual.observation, target);
    if (!target) throw new Error(`Assertion ${assertionId} needs a target: say where its actual value is.`);

    if (assertion.kind === "numbers_ascending" || assertion.kind === "numbers_descending") {
      if (target.source !== "page" || !target.all) {
        throw new FormError(`Assertion ${assertionId} is about the sequence of several numbers: point it at a page target with "all": true that matches each of them. No result was recorded.`);
      }
      const direction = assertion.kind === "numbers_ascending" ? "ascending" : "descending";
      let found: SequenceRead;
      let decided: ReturnType<typeof decideSequence>;
      // A reading refused, by any rule of the reading below, is final for the assertion: pointed at another list, it
      // could read one that happens to look right. Only a call in a form the tool does not take, or a list the page
      // does not have, reads nothing and may be made again. A reading that is not refused is decided by code where it
      // meets every safeguard, and otherwise recorded as an observation, never compared (`recordSequence`).
      try {
        const read = await readSequence(s, target);
        const numbers = readNumbers(read.written, read.language);
        if ("refused" in numbers) {
          throw new Error(
            `Assertion ${assertionId} was not compared: ${numbers.refused}. A value that cannot be read as one number of the same kind as the others is not guessed. No result was recorded.`,
          );
        }
        const counted = numbers.values;
        if (new Set(counted).size < 2) {
          throw new Error(
            `Assertion ${assertionId} was not compared: all ${counted.length} values read were the same, which is not evidence of the direction: the list would read as sorted either way. No result was recorded.`,
          );
        }
        // 11, 12, 13 … up or down in steps of one, from wherever they start: the items' numbers, as a column headed "#"
        // gives them on any page of a list. That runs one way whatever the values beside it do, so it is not a reading
        // of them. A list of sizes or years that happens to count by one is refused as well.
        const step = counted[1]! - counted[0]!;
        if (Math.abs(step) === 1 && counted.every((v, i) => i === 0 || v - counted[i - 1]! === step)) {
          throw new Error(
            `Assertion ${assertionId} was not compared: the ${counted.length} values read run ${step > 0 ? "up" : "down"} in steps of one, which numbers the items rather than giving a value of each: such a column runs one way whatever the list holds. No result was recorded.`,
          );
        }
        // The one value out of the direction is the first or the last, and adds up the others: a total, not an item.
        const decimals = Math.max(0, ...read.raws.map((r) => /\d[.,](\d{1,2})(?!\d)/.exec(r)?.[1]?.length ?? 0));
        const total = totalAtEnd(counted, direction, decimals);
        if (total !== undefined) {
          throw new Error(
            `Assertion ${assertionId} was not compared: the only value out of the direction, the ${total}, is the sum of the others, as a total is, and a total is not one of the list's items. No result was recorded.`,
          );
        }
        found = {
          // Each value as the item shows it: its number and its unit, and nothing else of the item.
          values: read.raws.map((raw, i) => ({ raw: redact(clip(raw, 40)), value: counted[i]! })),
          scope: `${read.scope}${numbers.settledBy === "language" ? `; which mark is the decimal one was settled by the page's language, "${clip(read.language ?? "", 20)}"` : ""}`,
          // The picture is of the place the values were read in.
          container: read.container,
          items: read.items,
        };
        // Code decides the direction only where every safeguard holds; otherwise the values are an observation.
        decided = decideSequence(counted, direction, { items: read.items, settledByLanguage: numbers.settledBy === "language", circular: circularReading(target, counted), advertised: read.advertised });
      } catch (error) {
        const kind = failureOf(error);
        if (kind !== "form" && kind !== "not-found") (s.sequenceRefused ??= new Map()).set(assertionId, s.steps.length + 1);
        throw error;
      }
      return recordSequence(s, assertion, target, found, decided);
    }

    let expected: number | string;
    let actual: number | string;
    let pass: boolean;
    let locator: Locator | undefined;
    let readAs: number | undefined;
    let raw: string | undefined;
    let matched: number | undefined;
    let scope: string | undefined;
    let counted: { shown: number; present: number } | undefined;

    if (assertion.kind === "present" || assertion.kind === "absent") {
      // Existence is the question, so a target that matches nothing is an
      // answer here and not a tool error.
      let count: number;
      if (target.source === "api") {
        count = await readTarget(s, target).then(
          () => 1,
          () => 0,
        );
      } else {
        // Presence means shown: an element that is in the page but not visible is not there for the user.
        const found = buildLocator(s.page, asRef(target)).filter({ visible: true });
        const deadline = Date.now() + (assertion.kind === "present" ? LOCATE_TIMEOUT_MS : 1_000);
        count = await found.count();
        while (count === 0 && Date.now() < deadline) {
          await s.page.waitForTimeout(100);
          count = await found.count();
        }
        if (count === 1) locator = found;
        matched = count;
        // By a test id the element is found for what it is, not for the words in it.
        if (count > 0 && target.by !== "testid" && (await foundInOwnText(s.supplied, found))) {
          throw new Error(`Assertion ${assertionId} was not compared: what was found is in a text the executor itself typed. That shows what was typed, not what the application shows. No result was recorded.`);
        }
        // A role or a label says what kind of element to look for. If nothing
        // of that kind is there while the same words are plainly on the page,
        // the kind was a wrong guess, and "absent" would be an answer about
        // the guess and not about the application.
        if (count === 0 && (target.by === "role" || target.by === "label") && target.value.trim() !== "") {
          const scope = target.within ? buildIn(s.page, target.within) : s.page;
          const shown = await scope.getByText(wholeWords(target.value)).filter({ visible: true }).count();
          if (shown > 0) {
            throw new Error(
              `Assertion ${assertionId} was not compared: nothing matches ${JSON.stringify({ by: target.by, role: target.role, value: target.value })}, but the same text is shown on the page in ${shown} other element${shown === 1 ? "" : "s"}. Whether it is present cannot be decided from this target; point at the element that shows it. No result was recorded.`,
            );
          }
        }
      }
      // What is told of the place is kept with the result: a field may have been filled since the page was last read.
      if (target.source === "page") await secretFields(s);
      expected = assertion.kind;
      actual = count === 0 ? "absent" : "present";
      pass = actual === expected;
      if (s.untrustedPlan) {
        // What counts as the thing looked for must be worded by the approved text, not by the plan.
        const quote = squash(assertion.provenance?.quote ?? "").toLowerCase();
        const wording = target.source === "page" && (target.by === "text" || target.by === "label" || target.by === "role") ? squash(target.value).toLowerCase() : "";
        if (wording.length < 4 || !new RegExp(`(?<![\\p{L}\\p{N}])${wording.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(quote)) {
          throw new Error(
            `Assertion ${assertionId} was not compared: in this run a presence check must look, by text, label or role name, for whole words the approved text states (at least four characters). The approved text is ${JSON.stringify(clip(assertion.provenance?.quote ?? "", 200))}. No result was recorded.`,
          );
        }
      }
    } else {
      // Resolve both sides before recording anything: a target that cannot be
      // read, or a formula with a missing observation, is a tool error and not
      // a test result.
      if (!assertion.expected) throw new Error(`Assertion ${assertionId} has no expected value in the plan.`);
      const refused = (error: unknown): never => {
        if (!(error instanceof FieldHoldsSecret)) throw error;
        (s.notRead ??= new Map()).set(assertionId, error.why);
        throw new Error(`Assertion ${assertionId} was not compared: it ${error.why}. No result was recorded, and this assertion is not compared again in this scenario, by any target. That says nothing about the application: carry on with the other checks.`);
      };
      const read = await readTarget(s, target).catch(refused);
      locator = read.locator;
      if (locator) await holdActed(s, locator);
      await requireSubject(locator, target, assertion.subject ?? "value", `Assertion ${assertionId}`);
      if ("formula" in assertion.expected) {
        const stale = formulaVariables(assertion.expected.formula).filter((v) => s.contested?.has(v));
        if (stale.length > 0) {
          throw new Error(
            `Assertion ${assertionId} cannot be checked: its formula uses ${stale.join(", ")}, which the scenario needed at more than one moment while the plan gives it one. No result was recorded.`,
          );
        }
      }
      expected =
        "literal" in assertion.expected
          ? assertion.expected.literal
          : evaluateFormula(assertion.expected.formula, s.observations);
      raw = read.raw;
      scope = read.scope;
      if (read.present !== undefined) counted = { shown: Number(read.raw), present: read.present };
      const loop = circular(target, expected, assertion);
      if (loop) throw new Error(`Assertion ${assertionId} was not compared: ${loop} No result was recorded.`);
      if ("formula" in assertion.expected) {
        const variables = formulaVariables(assertion.expected.formula);
        const same = sameReading(s, variables, await placeOfTarget(s, target, locator), read.raw, s.steps.length + 1);
        if (variables.length > 0 && same.length === variables.length) {
          throw new Error(
            `Assertion ${assertionId} was not compared: its expected value is calculated only from ${same.join(", ")}, read from this same place with nothing changed in between. That compares a value with itself. No result was recorded.`,
          );
        }
      }
      const numeric = (): number => {
        // The value read is brought to the unit the plan declared. Where the
        // unit cannot be established, nothing is compared: a guess about units
        // must not become a pass or a failure.
        let parsed: number;
        try {
          parsed = numberRead(s, read.text);
        } catch (error) {
          return refused(error);
        }
        const value = reconcile(assertion.unit, read.raw, parsed);
        if (!value.comparable) throw new Error(`Assertion ${assertionId} was not compared: ${value.why}. No result was recorded.`);
        if (value.converted) readAs = parsed;
        return value.value;
      };
      if (assertion.kind === "number_equals") {
        actual = numeric();
        requireInformative(s, assertion, actual);
        pass = Math.abs(actual - Number(expected)) < 1e-9;
        const unclear = pass ? undefined : scaleUnclear(assertion.unit, read.raw, Number(expected), actual);
        if (unclear) throw new Error(`Assertion ${assertionId} was not compared: ${unclear}. No result was recorded.`);
      } else if (assertion.kind === "number_at_least" || assertion.kind === "number_at_most") {
        actual = numeric();
        requireInformative(s, assertion, actual);
        const difference = actual - Number(expected);
        pass = assertion.kind === "number_at_least" ? difference > -1e-9 : difference < 1e-9;
      } else if (assertion.kind === "text_equals") {
        actual = read.text;
        pass = actual === squash(String(expected));
      } else {
        actual = read.text;
        pass = actual.includes(squash(String(expected)));
      }
    }

    // A reading located by the value it reads is not evidence of where that value is, match or not. A declared
    // heading or label is identified by being one, and its wording is what is read (as in `circular`).
    if (assertion.kind !== "present" && assertion.kind !== "absent" && (!assertion.subject || assertion.subject === "value")) {
      const loop = circularReading(target, typeof actual === "number" ? [actual, ...(readAs === undefined ? [] : [readAs])] : actual);
      if (loop) throw new Error(`Assertion ${assertionId} was not compared: ${loop} No result was recorded.`);
    }
    // The executor's own field is never compared, match or not: what it holds is the executor's, and may be a secret.
    // In a run whose plan is not the engine's own, the same goes for anything that is not evidence about the application.
    // Whether an element is there is not a reading of what it holds.
    await requireEvidence(s, `Assertion ${assertionId} was not compared`, target, locator, assertion.kind !== "present" && assertion.kind !== "absent");
    const evidence = await gatherEvidence(s, assertion, target, { locator, raw, matched, scope, ...counted });
    // A number leaves as itself, never as text in its place: one the run holds as a secret is not recorded at all.
    const recordedNumbers = [expected, actual, readAs, ...evidence.before.map((b) => b.value)];
    if (recordedNumbers.some((n) => typeof n === "number" && isSecretNumber(n, (text) => s.vault.scrubOwn(text)))) {
      throw new Error(`Assertion ${assertionId} was not compared: a value read is a secret the run holds, and a secret is never recorded, not even as a number. No result was recorded.`);
    }
    // A run that collects takes its own covered pictures after every step, and does not take this one.
    const shot = capturing(s) ? undefined : await keepPicture(s, `check-${assertionId}`, locator);
    // A secret read as a value, or expected as one, leaves as its placeholder, as everywhere else.
    s.assertionResults.push({ assertionId, expected: scrubbed(s.vault, expected), actual: scrubbed(s.vault, actual), pass, target, ...(readAs === undefined ? {} : { readAs }), evidence, ...(shot ?? {}) });
    return `Recorded ${assertionId}: expected ${expected}, actual ${actual}${readAs === undefined ? "" : ` (read as ${readAs}, converted to the assertion's unit)`} -> ${pass ? "match" : "MISMATCH"}. This result is final.`;
  },

  async finish(s, { outcome, reason, cause, error }) {
    if (outcome === "blocked" && cause === "application-error") {
      if (error) {
        // The executor says where the error is; code reads what it says.
        const read = await readTarget(s, error);
        // The executor's own field is not an error message of the application, and what it holds may be a secret.
        await requireEvidence(s, "The element pointed at as the error was not read", error, read.locator);
        if (read.text.trim() === "") throw new Error("The element pointed at as the error shows no text. Point at the element that shows the error message.");
        const trail = trailOf(s);
        (s.appErrors ??= []).push({
          step: s.steps.length + 1,
          source: "page",
          ...(trail.actor ? { actor: trail.actor } : {}),
          ...(trail.action ? { action: trail.action } : {}),
          page: pagePath(s),
          locatedBy: describeTarget(error),
          text: clip(read.text, 300),
        });
      } else if (!(s.appErrors ?? []).length) {
        throw new Error('No error answer of the application was recorded in this scenario. If the page shows an error message, point "error" at the element that shows it; otherwise choose another cause.');
      }
    }
    s.outcome = outcome === "blocked" ? { kind: outcome, reason, ...(cause ? { cause } : {}), byExecutor: true } : { kind: outcome, reason, byExecutor: true };
    return "Scenario ended.";
  },
};

/**
 * Words a failing application writes into a page it still answers with
 * status 200. Each must start its line, or be a marker nobody writes in
 * prose, so that a sentence which merely mentions an error is not one.
 */
const FAILURE_WORDS = [
  /^internal (server )?error\b/i,
  /^(\w+ )?(fatal|parse) error\b/i,
  /^traceback \(most recent call last\)/i,
  /^(unhandled|uncaught) (exception|error)\b/i,
  /^[A-Za-z_][\w.\\]*(Exception|Error): \S/,
  /\bSQLSTATE\[/,
  /^(sql|database|query) error\b/i,
];
const readsLikeFailure = (line: string) => FAILURE_WORDS.some((p) => p.test(line));

/**
 * The lines the page shows that read like a failure of the application.
 * Left out: quoted or sample text (pre, code, blockquote and the like),
 * where documentation and logs show such words, and anything editable.
 */
async function failureLines(page: Page): Promise<string[]> {
  const lines = await askPage(
    page,
    () => {
      const skip = new Set<string>();
      const quoted = document.querySelectorAll("pre, code, kbd, samp, blockquote, textarea, [contenteditable]");
      for (let i = 0; i < quoted.length; i++) {
        const inner = ((quoted[i] as HTMLElement).innerText ?? "").split("\n");
        for (let j = 0; j < inner.length; j++) skip.add(inner[j]!.trim());
      }
      const all = (document.body?.innerText ?? "").split("\n");
      const out: string[] = [];
      for (let i = 0; i < all.length; i++) {
        const line = all[i]!.trim();
        if (line !== "" && line.length <= 500 && !skip.has(line)) out.push(line);
      }
      return out;
    },
  ).catch(() => [] as string[]);
  return [...new Set(lines.filter(readsLikeFailure))];
}

/** Tools that do what a user does. An error answer to one of them is the application's answer to a user. */
const USER_ACTIONS = new Set<string>(["navigate", "click", "fill", "select", "press", "upload"]);

const errorNote = (e: ApplicationError) =>
  `NOTE: the application answered ${e.request?.method} ${e.request?.path} with HTTP ${e.request?.status}${e.text ? `: "${e.text}"` : ""}. That is an error of the application, not of your step. If it keeps you from the checks, call finish with outcome "blocked" and cause "application-error".`;

/**
 * Notes an error answer of the application, if this response is one: same
 * origin, status 500 or above, while a user action is being carried out.
 * Requests the executor sends itself are not included; an error there may be
 * the test's own doing, and its response is already on record.
 */
export function noteResponse(session: Session, response: { url(): string; status(): number; request(): { method(): string }; text(): Promise<string> }): void {
  if (!session.acting || response.status() < 500) return;
  let url: URL;
  try {
    url = new URL(response.url());
  } catch {
    return;
  }
  if (url.origin !== new URL(session.baseUrl).origin) return;
  const entry: ApplicationError = {
    step: session.steps.length + 1,
    source: "response",
    request: { method: response.request().method(), path: clip(`${url.pathname}${url.search}`, 200), status: response.status() },
    text: "",
  };
  (session.appErrors ??= []).push(entry);
  // The body of a page that has since been replaced may never arrive; the
  // status is the finding, the text a help, so the wait for it is short.
  (session.pendingErrors ??= []).push(
    Promise.race([response.text(), new Promise<string>((resolve) => setTimeout(() => resolve(""), 2_000))])
      .then((body) => {
        entry.text = session.vault.scrub(clip(squash(body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")), 300));
      })
      .catch(() => {}),
  );
}

/** Whether a step ends the scenario and reads nothing of the page for it. */
export const endsWithoutThePage = (tool: string, input: unknown): boolean => tool === "finish" && (input as { error?: unknown }).error === undefined;

/**
 * Validates and runs one tool call, and records it as a step. Errors are
 * returned, not thrown: the caller decides whether to continue.
 */
export async function runTool(
  session: Session,
  name: string,
  input: unknown,
  allowed: readonly ToolName[] = ALL_TOOLS,
): Promise<{ ok: boolean; output: string }> {
  let ok = true;
  let output: string;
  let failure: StepFailure | undefined;
  const compared = session.assertionResults.length;
  await releaseActed(session);
  try {
    if (!(name in schemas) || !allowed.includes(name as ToolName)) throw new FormError(`Unknown tool "${name}".`);
    const tool = name as ToolName;
    const parsed = schemas[tool].safeParse(input);
    if (!parsed.success) throw new FormError(`Invalid input: ${z.prettifyError(parsed.error)}`);
    // Placeholders become real values only here, on the way into the browser.
    const resolved = session.vault.resolve(parsed.data);
    // A page that is frozen answers nothing, and what a step asks of it would wait for good. Leaving the page has a
    // limit of its own, and a scenario ends as one that could not be tested without the page.
    if (tool !== "navigate" && tool !== "api_request" && !endsWithoutThePage(tool, resolved)) {
      await inTime(askPage(session.page, () => true)).catch((error: unknown) => {
        session.guard?.unanswered();
        throw error;
      });
    }
    // Before anything is done: what the run's scope and limits allow, and the action's turn at the run's pace.
    await session.guard?.before(tool, resolved);
    const before = session.appErrors?.length ?? 0;
    session.acting = USER_ACTIONS.has(tool) ? tool : undefined;
    session.enteringSecret = tool === "fill" && JSON.stringify(input ?? null).includes("{{secret:");
    // A step that uses a secret, of any tool, has used a credential: from here on nothing typed is shown.
    if (JSON.stringify(input ?? null).includes("{{secret:")) session.credentialed = true;
    session.entryShown = undefined;
    // What already read like a failure before this step is not this step's doing.
    const shownBefore = session.acting ? new Set(await failureLines(session.page)) : undefined;
    try {
      output = await (handlers[tool] as (s: Session, i: unknown) => Promise<string>)(session, resolved);
    } finally {
      await Promise.all(session.pendingErrors ?? []);
      session.pendingErrors = [];
      session.acting = undefined;
    }
    const met = (session.appErrors ?? []).slice(before).filter((e) => e.source === "response");
    if (met.length > 0) {
      const trail = trailOf(session);
      for (const e of met) {
        e.step = session.steps.length + 1;
        if (trail.actor) e.actor = trail.actor;
        // The action that was answered with the error is this one, not the last one noted before it.
        const given = resolved as { element?: { by: string; role?: string; value: string }; path?: string };
        e.action = { step: e.step, tool, what: session.vault.scrub(given.element ? describeRef(given.element) : clip(String(given.path ?? ""), 120)) };
      }
      output = `${met.map(errorNote).join("\n")}\n${output}`;
    }
    if (shownBefore) {
      const given = resolved as { element?: { by: string; role?: string; value: string }; path?: string; text?: string };
      if (tool === "fill" && typeof given.text === "string" && given.text.trim() !== "") (session.typed ??= []).push(given.text.trim());
      // New on the page, and not the executor's own words shown back to it.
      const own = (session.typed ?? []).filter(readsLikeFailure);
      const fresh = (await failureLines(session.page)).filter((line) => !shownBefore.has(line) && !own.some((words) => line.includes(words)));
      if (fresh.length > 0 && met.length === 0) {
        const trail = trailOf(session);
        const step = session.steps.length + 1;
        const action = { step, tool, what: session.vault.scrub(given.element ? describeRef(given.element) : clip(String(given.path ?? ""), 120)) };
        for (const line of fresh.slice(0, 3)) {
          (session.errorSignals ??= []).push({ step, ...(trail.actor ? { actor: trail.actor } : {}), action, page: pagePath(session), text: session.vault.scrub(clip(line, 300)) });
        }
        output = `NOTE: after this step the page newly shows text that reads like an error of the application: "${clip(fresh[0]!, 300)}". Nothing is concluded from the words alone. If the application did fail and that keeps you from the checks, call finish with outcome "blocked", cause "application-error" and "error" pointing at the element that shows this text. If it is ordinary content, carry on.\n${output}`;
      }
    }
    // After the step: a refusal or a bot challenge the website answered with, and a write limit met while it ran.
    if (session.guard) output = await session.guard.after(tool, output);
  } catch (error) {
    ok = false;
    failure = failureOf(error);
    output = `Error: ${(error as Error).message.split("\n")[0]}`;
  }
  output = session.vault.scrub(output);
  if (ok) noteStep(session, name, input);
  const shown = enteredShown(session, name, input, ok);
  const rationale = (input as { rationale?: unknown } | null)?.rationale;
  session.steps.push({
    tool: name,
    // The input as the executor wrote it: placeholders, never secret values.
    input,
    ok,
    summary: output.split("\n")[0]!.slice(0, 300),
    ...(typeof rationale === "string" ? { rationale } : {}),
    ...(failure === undefined ? {} : { failure }),
    ...(shown ? { shown: true as const } : {}),
  });
  if (session.live) await reportLive(session, session.live, name, input, ok, output, compared, failure, shown);
  await releaseActed(session);
  return { ok, output };
}

/** Fields of test data that describe it to the executor; they are never entered. */
const ABOUT_TEST_DATA = new Set(["note", "existingAccount", "description"]);

/** Every plain value in a scenario's test data (text, a number or a flag), at any depth, except placeholders and descriptions. */
export function testDataOf(fixtures: unknown): string[] {
  const out: string[] = [];
  const walk = (value: unknown, key?: string) => {
    if (key !== undefined && ABOUT_TEST_DATA.has(key)) return;
    if (typeof value === "string") {
      if (value.trim() !== "" && !value.includes("{{secret:")) out.push(value);
    } else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
      // A post code, a year or a flag written as a number is test data as much as one written as text.
      out.push(String(value));
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, k);
    }
  };
  walk(fixtures);
  return out;
}

/** The value a fill or select step entered, as the executor wrote it. */
const enteredBy = (tool: string, input: unknown): string | undefined => {
  const given = (input ?? {}) as { text?: unknown; option?: unknown };
  const value = tool === "fill" ? given.text : tool === "select" ? given.option : undefined;
  return typeof value === "string" ? value : undefined;
};

/**
 * Takes the shown mark off every step that entered a value which was hidden somewhere in the run: once a run is
 * over, one value is never both shown and hidden in its report, whichever scenario entered it first.
 */
export function forgetShown(steps: Iterable<Step>, hidden: readonly string[]): void {
  if (hidden.length === 0) return;
  for (const step of steps) {
    const entered = step.shown ? enteredBy(step.tool, step.input) : undefined;
    if (entered !== undefined && overlaps(entered, hidden)) delete step.shown;
  }
}

/**
 * Whether the value a step entered may be shown, as `mayShow` decided while the step ran. A value that is hidden is
 * remembered, so that the same value is hidden wherever it is entered later, and no longer shown where it was
 * entered earlier: one value is never both shown and hidden in a report.
 */
function enteredShown(session: Session, tool: string, input: unknown, ok: boolean): boolean {
  const entered = enteredBy(tool, input);
  if (entered === undefined) return false;
  const shown = ok && session.entryShown === true && !JSON.stringify(input ?? null).includes("{{secret:");
  session.entryShown = undefined;
  if (shown || entered.trim() === "") return shown;
  const value = String(session.vault.resolve(entered));
  (session.hiddenEntries ??= []).push(value);
  forgetShown(session.steps, [value]);
  return false;
}

/**
 * What a step acted on, for the live log: the element, the path or the kind of reading. Never a value the
 * executor typed or chose, and never the address of another site.
 */
function liveTarget(session: Session, tool: string, input: unknown): string | undefined {
  const given = (input ?? {}) as {
    element?: { by?: unknown; role?: unknown; value?: unknown };
    target?: { source?: unknown; by?: unknown; role?: unknown; value?: unknown };
    path?: unknown;
    method?: unknown;
    outcome?: unknown;
  };
  const ref = (r: { by?: unknown; role?: unknown; value?: unknown } | undefined) =>
    r && typeof r.by === "string" && typeof r.value === "string" ? describeRef({ by: r.by, value: r.value, ...(typeof r.role === "string" ? { role: r.role } : {}) }) : undefined;
  switch (tool) {
    case "navigate":
      return typeof given.path === "string" ? livePath(given.path, session.baseUrl) : undefined;
    case "api_request": {
      const where = typeof given.path === "string" ? livePath(given.path, session.baseUrl) : undefined;
      return where === undefined || typeof given.method !== "string" ? undefined : `${given.method.slice(0, 6)} ${where}`;
    }
    case "observe":
    case "check":
      return given.target?.source === "api" ? "an answer of the application's API" : ref(given.target);
    case "finish":
      return given.outcome === "completed" || given.outcome === "blocked" ? given.outcome : undefined;
    default:
      return ref(given.element);
  }
}

/**
 * In a live session, holds the element a step acts on or reads, found by the step's own locator, so that its place
 * can be shown on the step's picture (`liveBox`). Nothing is held outside a live session, and nothing of the element
 * but its place is ever taken from it.
 */
async function holdActed(session: Session, locator: Locator): Promise<void> {
  if (!session.live) return;
  await releaseActed(session);
  session.acted = (await locator.elementHandle({ timeout: 1_000 }).catch(() => null)) ?? undefined;
}

/** Lets go of the element a step acted on. */
async function releaseActed(session: Session): Promise<void> {
  const held = session.acted;
  session.acted = undefined;
  await held?.dispose().catch(() => undefined);
}

/**
 * Where the element the step acted on lies on the page as the live picture shows it: in CSS pixels, from the top left
 * of the viewport, as `liveFrame` takes it. Only for an element still in the page and shown, and only where some of
 * it lies within the viewport; undefined otherwise. Its place and size, rounded, and never anything it shows.
 */
async function liveBox(session: Session): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
  const held = session.acted;
  if (!held) return undefined;
  try {
    const box = await inTime(held.isVisible().then((seen) => (seen ? held.boundingBox() : null)), PLACE_TIMEOUT_MS);
    const view = session.page.viewportSize();
    if (!box || !view || box.width <= 0 || box.height <= 0) return undefined;
    if (box.x >= view.width || box.y >= view.height || box.x + box.width <= 0 || box.y + box.height <= 0) return undefined;
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  } catch {
    return undefined;
  }
}

/**
 * Reports a step to the live log as it was taken: the tool, what it acted on, whether it worked, the executor's own
 * reason, the page it ended on with a covered picture of it, and each comparison it made. Nothing it does can fail
 * the step.
 */
async function reportLive(
  session: Session,
  live: NonNullable<Session["live"]>,
  tool: string,
  input: unknown,
  ok: boolean,
  output: string,
  compared: number,
  failure: StepFailure | undefined,
  shown: boolean,
): Promise<void> {
  try {
    const given = (input ?? {}) as { rationale?: unknown; reason?: unknown };
    const entered = enteredBy(tool, input);
    // A value that may be shown stays readable wherever it is repeated; every other one reads {{typed}}.
    if (entered !== undefined && !shown) (live.typed ??= []).push(entered.trim(), String(session.vault.resolve(entered)).trim());
    const scrub = (text: string) => session.vault.scrub(typedHidden(text, live.typed ?? []));
    const words = tool === "finish" ? given.reason : given.rationale;
    const target = liveTarget(session, tool, input);
    const where = livePath(session.page.url(), session.baseUrl);
    // A picture only of a page on the application itself, and where the element the step acted on lies in it,
    // measured once the action is done, just before the picture is taken.
    const box = where === undefined ? undefined : await liveBox(session);
    const frame = where === undefined ? undefined : live.log.frame(await liveFrame(session));
    live.log.emit({
      kind: "step",
      scenario: session.scenario.id,
      attempt: live.attempt,
      step: session.steps.length,
      tool,
      ...(target === undefined ? {} : { target: scrub(target) }),
      ok,
      ...(ok ? {} : { note: output.split("\n")[0]! }),
      ...(failure === undefined ? {} : { failure }),
      ...(shown && entered !== undefined ? { shown: true as const, value: scrub(entered) } : {}),
      ...(typeof words === "string" && words.trim() !== "" ? { rationale: scrub(words) } : {}),
      ...(where === undefined ? {} : { path: scrub(where) }),
      ...(frame === undefined ? {} : { frame, ...(box === undefined ? {} : { box }) }),
    });
    for (const result of session.assertionResults.slice(compared)) {
      const planned = session.scenario.assertions.find((a) => a.id === result.assertionId);
      live.log.emit({
        kind: "check",
        scenario: session.scenario.id,
        attempt: live.attempt,
        check: result.assertionId,
        description: scrub(planned?.description ?? result.assertionId),
        matched: result.pass,
        expected: scrub(String(result.expected)),
        observed: scrub(String(result.actual)),
      });
    }
  } catch {
    // The live log is for watching. A step is never failed by it.
  }
}
