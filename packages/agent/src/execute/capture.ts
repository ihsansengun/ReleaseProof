/**
 * What the browser showed and said while a scenario ran: a picture after each
 * step, the errors the page wrote to its console, and the requests that
 * failed. Collected only when a run asks for it.
 *
 * All of it is evidence of what happened in the browser. None of it is a
 * comparison, and nothing here or downstream derives a verdict or a
 * requirement's status from it: a clean console and a page that loaded say
 * nothing about whether a requirement holds.
 *
 * It leaves the machine, so it is kept small and kept clean:
 *
 *   - no text a page wrote is kept: not a console message, not an
 *     exception's words. Of an error only its kind, the step it happened in
 *     and how often it happened (up to a hundred) are kept;
 *   - no address or part of one is kept. Of a request that failed: the
 *     status, the browser's kind of request, whether it was answered, the
 *     step and a count. An endpoint is named only when the path asked for is
 *     exactly one a trusted list gives a name to (`kept.ts`);
 *   - a picture cannot be redacted after it is taken, so before each one
 *     every password, card and one-time-code field in the page itself, every
 *     field that holds a secret by its name or its label (a key, a token), and
 *     every field the executor typed a secret into, is covered where the
 *     browser has it, asked apart from the page's own script (`apart.ts`).
 *     What a page shows as text is not covered: this is not safe against a
 *     hostile page. Nothing is
 *     done to the page to take it: an animation is left to run as it would;
 *   - there is a limit on each picture, on all pictures of a scenario
 *     together, and on how many console and network entries are kept. What a
 *     limit left out is counted and said, never dropped silently.
 */
import path from "node:path";
import type { ConsoleMessage, Frame, Locator, Page, Request, Response, ElementHandle } from "playwright";
import { ask, askAll, askPage } from "./apart.ts";
import { FIELD_FACTS_SOURCE, KEYS_IN } from "./held.ts";
import { endpointOf, MOST_COUNTED, type EvidenceRoute } from "./kept.ts";
import type { Session } from "./tools.ts";

export const CAPTURE_LIMITS = {
  /** The largest single picture kept, in bytes. */
  screenshotBytes: 400_000,
  /** All pictures of one scenario together, in bytes. */
  screenshotBytesPerScenario: 3_000_000,
  /** Console and network entries kept per scenario, each. */
  entries: 60,
  /** Entries of each kind kept from any one step, so that a noisy step does not use up the whole allowance. */
  entriesPerStep: 12,
} as const;


export type CapturedStep = {
  /** The step's place in the scenario, from 1. */
  step: number;
  /** When the step began and how long it took, in milliseconds from the start of the scenario. */
  atMs: number;
  durationMs: number;
  /** The picture taken after the step, by file name in the scenario's directory. Absent when none was kept. */
  screenshot?: string;
  /** Why there is no picture, when there is none. */
  noScreenshot?: string;
};

/** The kinds of request a browser makes. Any other is "other". */
const KINDS = new Set(["document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "eventsource", "websocket", "manifest", "other"]);

/**
 * An error the page wrote to its console, or one it did not catch. What it said is not kept, and neither is where
 * it came from. `endpoint` names the file the browser places it in only when that file's path is on the trusted
 * list of routes; `count` is how many times such an error happened in the step.
 */
export type CapturedConsole = { step: number; level: "error" | "uncaught"; endpoint: string; count: number };
/**
 * A request to the application that failed. No address or part of one is kept. `status` is what was answered, 0
 * when nothing was; `failure` says which of the two it was; `kind` is the browser's kind of request; `endpoint`
 * names what was asked for only when its path is on the trusted list of routes.
 */
export type CapturedRequest = { step: number; status: number; kind: string; failure: "error answer" | "no answer"; endpoint: string; count: number };

export type Capture = {
  steps: CapturedStep[];
  console: CapturedConsole[];
  network: CapturedRequest[];
  /** What the limits left out. Empty when nothing was. */
  leftOut: { screenshots: number; console: number; network: number };
};

type Collector = {
  capture: Capture;
  startedAt: number;
  screenshotBytes: number;
  /**
   * The very elements a secret was typed into, held by themselves: a way of finding them may stop finding them.
   * With each, which document of the page it was in, by the engine's own count (see `documents`).
   */
  secretFields: { handle: ElementHandle; document: number | undefined }[];
  /** The secret values typed so far, so that a field found holding one is covered wherever it turns up. */
  typed: string[];
  /**
   * How many documents the page's main frame has loaded, as the browser itself reports each one to the engine.
   * Not asked of the page. Undefined until the browser has been asked to report them, and then nothing is known.
   */
  documents: number | undefined;
  /** Ends the browser's reports of new documents. */
  unwatch?: () => void;
  /** A page of the engine's own, in a context apart from the application's, in which pictures are covered. Made when first needed. */
  easel?: Page;
  /** Set when a field that holds a secret could not be kept hold of: no picture is kept from then on. */
  uncoverable?: boolean;
  /**
   * Set when the session only covers secrets in live pictures (`startCovering`) and collects nothing else: no
   * step pictures, console or network entries. The session then counts as not capturing.
   */
  coverOnly?: boolean;
  stop: () => void;
};

const collectors = new WeakMap<Session, Collector>();

/**
 * Starts collecting for a session. Returns the record that fills as the scenario runs. `routes` is the trusted
 * list of paths that may be named; with none, no endpoint is named at all.
 */
export function startCapture(session: Session, startedAt: number, routes: readonly EvidenceRoute[] = []): Capture {
  return collect(session, startedAt, routes, false);
}

/**
 * Starts covering secrets for a session that does not capture, so that live pictures (`liveFrame`) are covered as
 * step pictures are. Nothing else is collected, and the session still counts as not capturing: its check pictures
 * are kept as before. Does nothing for a session that already captures.
 */
export function startCovering(session: Session): void {
  if (!collectors.has(session)) collect(session, Date.now(), [], true);
}

function collect(session: Session, startedAt: number, routes: readonly EvidenceRoute[], coverOnly: boolean): Capture {
  const capture: Capture = { steps: [], console: [], network: [], leftOut: { screenshots: 0, console: 0, network: 0 } };
  const origin = new URL(session.baseUrl).origin;
  const page: Page = session.page;
  // What happens while or after the last step is that step's: there is no step after it to belong to.
  const step = () => Math.max(1, Math.min(session.steps.length + 1, session.outcome ? session.steps.length : Number.MAX_SAFE_INTEGER));
  const room = (kept: { step: number }[], at: number) => kept.length < CAPTURE_LIMITS.entries && kept.filter((entry) => entry.step === at).length < CAPTURE_LIMITS.entriesPerStep;
  const count = <T extends { step: number; count: number }>(kept: T[], kind: "console" | "network", entry: T, same: (other: T) => boolean) => {
    const before = kept.find((other) => other.step === entry.step && same(other));
    if (before) before.count = Math.min(before.count + 1, MOST_COUNTED);
    else if (!room(kept, entry.step)) capture.leftOut[kind] += 1;
    else kept.push(entry);
  };
  const said = (level: CapturedConsole["level"], endpoint: string) =>
    count(capture.console, "console", { step: step(), level, endpoint, count: 1 }, (other) => other.level === level && other.endpoint === endpoint);
  const failed = (status: number, kind: string, endpoint: string) => {
    const entry: CapturedRequest = { step: step(), status, kind: KINDS.has(kind) ? kind : "other", failure: status === 0 ? "no answer" : "error answer", endpoint, count: 1 };
    count(capture.network, "network", entry, (other) => other.status === entry.status && other.kind === entry.kind && other.endpoint === endpoint);
  };
  // Nothing a page says or asks for may stop the run. What cannot be taken in is left out and counted.
  const safely = <T,>(kind: "console" | "network", listen: (event: T) => void) => (event: T) => {
    try {
      listen(event);
    } catch {
      capture.leftOut[kind] += 1;
    }
  };
  /** Whether an address is on the application itself. A request to anywhere else was stopped by the run: that is the run's doing. */
  const own = (address: string) => {
    try {
      return new URL(address).origin === origin;
    } catch {
      return false;
    }
  };

  const onConsole = safely<ConsoleMessage>("console", (message) => {
    if (message.type() !== "error") return;
    // What the message says is never read. The file the browser places it in is named only if it is on the list.
    said("error", endpointOf(routes, message.location()?.url, origin));
  });
  // Nothing of an error that was not caught is read: its words and its trace are the page's own text.
  const onPageError = safely<Error>("console", () => said("uncaught", endpointOf(routes, undefined, origin)));
  const onRequestFailed = safely<Request>("network", (request) => {
    if (own(request.url())) failed(0, request.resourceType(), endpointOf(routes, request.url(), origin));
  });
  const onResponse = safely<Response>("network", (response) => {
    const status = response.status();
    if (status < 400 || status > 599 || !own(response.url())) return;
    failed(status, response.request().resourceType(), endpointOf(routes, response.url(), origin));
  });

  if (!coverOnly) {
    page.on("console", onConsole);
    page.on("pageerror", onPageError);
    page.on("requestfailed", onRequestFailed);
    page.on("response", onResponse);
  }
  collectors.set(session, {
    capture,
    startedAt,
    screenshotBytes: 0,
    secretFields: [],
    typed: [],
    documents: undefined,
    ...(coverOnly ? { coverOnly: true } : {}),
    stop: () => {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      page.off("requestfailed", onRequestFailed);
      page.off("response", onResponse);
    },
  });
  // The browser is asked to say when the main frame loads a new document. That is the only way a held element is
  // ever taken to be gone: by the browser's word, never by the page's. A change of address inside one document
  // is not reported this way, and the element is then still there.
  void page
    .context()
    .newCDPSession(page)
    .then(async (browser) => {
      await browser.send("Page.enable");
      const collector = collectors.get(session);
      if (!collector) return;
      collector.documents = 0;
      browser.on("Page.frameNavigated", (event) => {
        if (event.frame.parentId === undefined && collector.documents !== undefined) collector.documents += 1;
      });
      collector.unwatch = () => void browser.detach().catch(() => undefined);
    })
    .catch(() => undefined);
  return capture;
}

/** Whether a session is collecting. A session that only covers secrets in live pictures is not. */
export const capturing = (session: Session): boolean => {
  const collector = collectors.get(session);
  return collector !== undefined && !collector.coverOnly;
};

/** Whether a session covers secrets in the pictures it keeps: one that collects, and one that only covers. */
export const covering = (session: Session): boolean => collectors.has(session);

/**
 * Notes a field the executor is about to type a secret into, and the secret, so that it is covered in every later
 * picture. The element itself is kept, not the way it was found: a label that changes its words would otherwise
 * leave the field uncovered. If the element cannot be taken hold of, no later picture is kept at all.
 */
export async function noteSecretField(session: Session, field: Locator, typed?: string): Promise<void> {
  const collector = collectors.get(session);
  if (!collector) return;
  if (typeof typed === "string" && typed !== "" && !collector.typed.includes(typed)) {
    // A value longer than is read of a field could not be found again, and more values than are kept could not
    // all be looked for: then nothing can be said to be covered, and no later picture is kept.
    if (typed.length > VALUE_READ || collector.typed.length >= 50) collector.uncoverable = true;
    else collector.typed.push(typed);
  }
  try {
    const found = await field.elementHandles();
    if (found.length === 0) throw new Error("no element");
    collector.secretFields.push(...found.map((handle) => ({ handle, document: collector.documents })));
  } catch {
    collector.uncoverable = true;
  }
}

/**
 * Records one step: when it ran, and a picture of the page after it. The
 * picture is of the window as a person would see it, not of the whole page.
 * `mayPicture` is false when the page is not one to keep a picture of: it is
 * not on the application, or the step was dropped.
 */
export async function captureStep(session: Session, began: number, mayPicture: { ok: true } | { ok: false; why: string }): Promise<void> {
  const collector = collectors.get(session);
  if (!collector || collector.coverOnly) return;
  const index = session.steps.length;
  const entry: CapturedStep = { step: index, atMs: Math.max(0, began - collector.startedAt), durationMs: Math.max(0, Date.now() - began) };
  collector.capture.steps.push(entry);
  if (!mayPicture.ok) {
    entry.noScreenshot = mayPicture.why;
    return;
  }
  if (collector.screenshotBytes >= CAPTURE_LIMITS.screenshotBytesPerScenario) {
    entry.noScreenshot = "The limit on pictures for one scenario was reached.";
    collector.capture.leftOut.screenshots += 1;
    return;
  }
  try {
    // Where the fields to cover are, read before and after the picture is taken: a page can move between the two.
    const before = await secretAreas(session, collector);
    // Nothing is asked of the page but the picture itself: no cover laid over it, no caret hidden, no style added.
    const raw = await session.page.screenshot({ type: "png", caret: "initial", scale: "css", timeout: 5_000 });
    const areas = [...before, ...(await secretAreas(session, collector))];
    let picture: Buffer = raw;
    let name = `step-${index}.png`;
    if (areas.length > 0 || raw.length > CAPTURE_LIMITS.screenshotBytes) {
      // Covered, and compressed if need be, in a page of the engine's own. The picture as taken is not written when there is anything to cover.
      const drawn = await redraw(session, collector, raw, areas, raw.length > CAPTURE_LIMITS.screenshotBytes);
      picture = drawn.picture;
      if (drawn.jpeg) name = `step-${index}.jpg`;
      if (!drawn.jpeg && picture.length > CAPTURE_LIMITS.screenshotBytes) {
        const smaller = await redraw(session, collector, raw, areas, true);
        picture = smaller.picture;
        name = `step-${index}.jpg`;
      }
    }
    if (picture.length > CAPTURE_LIMITS.screenshotBytes || collector.screenshotBytes + picture.length > CAPTURE_LIMITS.screenshotBytesPerScenario) {
      entry.noScreenshot = "The picture was larger than the limit.";
      collector.capture.leftOut.screenshots += 1;
      return;
    }
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(session.outDir, name), picture);
    collector.screenshotBytes += picture.length;
    entry.screenshot = name;
  } catch {
    // Also when a field could not be covered: no picture is better than one that shows it.
    entry.noScreenshot = "The picture could not be taken.";
    collector.capture.leftOut.screenshots += 1;
  }
}

/** Fields that hold a secret by their kind. */
export const SECRET_FIELDS = ["input", "select", "textarea"].map((tag) => `${tag}[autocomplete*="password" i], ${tag}[autocomplete*="cc-" i], ${tag}[autocomplete*="one-time-code" i]`).join(", ") + ', input[type="password"]';
/**
 * A field that holds a secret by its purpose (`FIELD_FACTS`): what it holds, as it stands there; what kind it is, a
 * password, a choice from a list, a text that is edited in place, or any other field; what it is called; and where it is
 * drawn. A list has one for each of its choices, with all it offers (`lines`), and a text its lines as they are shown.
 */
export type SecretField = { written: string; kind: "password" | "choice" | "text" | "field"; lines?: string[]; name: string; box: Area };
const SECRET_FIELDS_OF =
  `
  const ask = ${FIELD_FACTS_SOURCE};` +
  String.raw`
  const found = [];
  for (const node of elements) {
    const facts = ask(node, kinds);
    if (!facts || !facts.secret) continue;
    const tag = node.tagName;
    // What the browser calls it: the first of these that says anything.
    const root = node.getRootNode();
    const by = (node.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id && root && root.getElementById ? root.getElementById(id) : null));
    const words = (nodes) => Array.from(nodes || [], (one) => (one ? one.textContent : "")).join(" ").trim();
    const name = [words(by), node.getAttribute("aria-label"), words(node.labels), node.getAttribute("title"), node.getAttribute("placeholder")].find((one) => one && one.trim() !== "") || "";
    if (tag === "SELECT") {
      const lines = Array.from(node.options || []).slice(0, 500).map((option) => String(option.textContent || "").trim());
      const chosen = Array.from(node.selectedOptions || []);
      for (const written of chosen.length > 0 ? chosen.map((one) => String(one.textContent || "")) : [""]) found.push({ written, kind: "choice", lines, name, box: facts.box });
      continue;
    }
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const kind = tag === "INPUT" && (node.getAttribute("type") || "").toLowerCase() === "password" ? "password" : "field";
      found.push({ written: String(node.value || ""), kind, name, box: facts.box });
      continue;
    }
    const written = String(Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get.call(node) || "");
    const lines = String(Object.getOwnPropertyDescriptor(HTMLElement.prototype, "innerText").get.call(node) || "").split("\n");
    // A button that opens a list: what it shows is a choice.
    const kind = node.getAttribute("role") === "combobox" && node.isContentEditable !== true ? "choice" : "text";
    found.push({ written, kind, lines: lines.map((line) => line.trim()).filter((line) => line !== "").slice(0, 200), name, box: facts.box });
  }
  return found;
`;
/** Everything that may be a field, as `FIELD_FACTS` counts one. */
const MAY_BE_FIELDS = 'input, select, textarea, [contenteditable], [role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"]';
const READ_SECRET_FIELDS_AT = new Function(
  "elements",
  "kinds",
  `
  const secret = (elements) => {${SECRET_FIELDS_OF}};
  const first = elements[0];
  if (!first) return { own: [], inside: [] };
  // What lies in a text that is edited in place, or in a list, is a part of what that field holds.
  const around = Element.prototype.closest.call(first, "[contenteditable], select");
  return { own: secret(around && around !== first ? [first, around] : [first]), inside: secret(Element.prototype.querySelectorAll.call(first, ${JSON.stringify(MAY_BE_FIELDS)})) };
`,
) as (elements: Element[], kinds: string) => { own: SecretField[]; inside: SecretField[] };
/** The field that holds a secret which the element a locator finds is, or is a part of (`own`), and those that lie in it. */
export const secretFieldsAt = (of: Locator): Promise<{ own: SecretField[]; inside: SecretField[] }> => askAll(of, READ_SECRET_FIELDS_AT, SECRET_FIELDS);
/**
 * Every field of a document that holds a secret, its open components' too. The elements are gone through here: the
 * library sorts what a list of selectors finds by walking up the page, and a field in a form that is named for a step
 * of that walk leads it round for ever.
 */
const FIND_SECRET_FIELDS = new Function(
  "document",
  "kinds",
  `
  const elements = [];
  const shadowOf = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot").get;
  for (const roots = [document]; roots.length > 0; ) {
    const root = roots.pop();
    for (const node of (root === document ? Document : DocumentFragment).prototype.querySelectorAll.call(root, "*")) {
      const shadow = shadowOf.call(node);
      if (shadow) roots.push(shadow);
      if (Element.prototype.matches.call(node, ${JSON.stringify(MAY_BE_FIELDS)})) elements.push(node);
    }
  }
  ${SECRET_FIELDS_OF}`,
) as (document: Document, kinds: string) => SecretField[];
/**
 * The text a document shows, its open components' too. A list of keys is covered in a picture, and what it offers is not
 * drawn while it is closed: its own text is left out, once.
 */
const SHOWN_TEXT = new Function(
  "document",
  "kinds",
  `
  const ask = ${FIELD_FACTS_SOURCE};
  const keysIn = ${KEYS_IN.toString()};
  const shown = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "innerText").get;
  const shadowOf = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot").get;
  const texts = [];
  const textOf = (part) => {
    let text = shown.call(part) || "";
    for (const list of Element.prototype.querySelectorAll.call(part, "select")) {
      if (Element.prototype.getClientRects.call(list).length === 0 || !Array.from(list.options).some((one) => keysIn(String(one.textContent || "")).length > 0)) continue;
      const facts = ask(list, kinds);
      if (facts && facts.secret) text = text.replace(shown.call(list) || "", () => " ");
    }
    return text;
  };
  const body = Document.prototype.querySelector.call(document, "body");
  if (body) texts.push(textOf(body));
  for (const roots = [document]; roots.length > 0; ) {
    const root = roots.pop();
    for (const node of (root === document ? Document : DocumentFragment).prototype.querySelectorAll.call(root, "*")) {
      const shadow = shadowOf.call(node);
      if (!shadow) continue;
      roots.push(shadow);
      for (const part of shadow.children) if (part instanceof HTMLElement) texts.push(textOf(part));
    }
  }
  return texts.join("\\n");`,
) as (document: Document, kinds: string) => string;
/** The fields of a page, or of a frame in it, that hold a secret. */
export const secretFieldsIn = (of: Page | Frame): Promise<SecretField[]> => askPage(of, FIND_SECRET_FIELDS, SECRET_FIELDS);

/** A field's value that the run put there itself is known to it. */
export const isGiven = (session: { given?: string[] }, written: string): boolean => (session.given ?? []).includes(written.trim());

/**
 * Whether a value is looked for wherever it may stand, and not on its field's own line alone. A field named after a
 * token or a code can hold an ordinary word or a small number ("production", "500"): taken out everywhere, these would
 * take the page's own words and prices with them. What a list offers is mostly a few words that the page shows anyway:
 * of it, only the keys in it are (`KEYS_IN`).
 */
const standsOut = (value: string, kind: SecretField["kind"]): boolean =>
  kind === "choice" || (/[^\p{L}\s]/u.test(value) && value.length >= (kind === "text" ? 3 : 6)) || value.length >= 16;

/**
 * What a field holds, in the ways a page may repeat it: as it is, by its lines, and a card's number together and in
 * fours. Of a list, the keys in all it offers.
 */
function valuesOf({ written, kind, lines = [] }: SecretField): string[] {
  const all = [written.trim(), ...lines];
  return [
    ...new Set(
      (kind === "choice" ? all.flatMap(KEYS_IN) : all).flatMap((value) => {
        const digits = value.replace(/[\s-]/g, "");
        const fours = /^\d{12,19}$/.test(digits) ? (digits.match(/\d{1,4}/g) ?? []) : [];
        return fours.length > 0 ? [value, digits, fours.join(" "), fours.join("-")] : [value];
      }),
    ),
  ];
}

/**
 * Takes what fields that hold a secret have in them out of every text from here on (`SecretVault.learn`): what stands
 * out wherever it is, and anything else beside a word that names a secret. The choice of a list is hidden on the
 * list's own lines. What the run chose in a list itself says nothing of the others in it.
 */
export function learnFields(session: Pick<Session, "vault"> & Partial<Pick<Session, "given">>, fields: readonly SecretField[]): void {
  const others = fields.filter(({ kind, written }) => kind === "choice" || !isGiven(session, written));
  const own = (value: string) => (session.given ?? []).some((given) => given.includes(value));
  session.vault.learn(others.flatMap((field) => valuesOf(field).filter((value) => standsOut(value, field.kind) && !(field.kind === "choice" && own(value)))));
  session.vault.learnBeside(others.filter(({ kind }) => kind !== "choice").flatMap(valuesOf));
}

/** More fields or frames than this, and no picture is kept: there is a limit to what can be covered with care. */
const MOST_AREAS = 2_000;
const MOST_FRAMES = 40;
/** How long finding the fields, and drawing the cover, may each take. */
const COVER_TIMEOUT_MS = 4_000;
const within = <T>(work: Promise<T>, ms: number): Promise<T> =>
  Promise.race([work, new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error("took too long")), ms).unref())]);
export type Area = [x: number, y: number, width: number, height: number];
/** Form fields and editable text: where a typed value can be shown again. */
const FIELDS = "input, textarea, [contenteditable]";
/** The longest secret that is looked for. A longer one typed, and no picture is kept. */
const VALUE_READ = 4_000;
/**
 * What each field holds and where it is, read out of the page. Nothing is passed in. An element is asked for its
 * value by having one, not by what kind the page's own script says it is: an element made in another document
 * is a field all the same.
 */
const fieldsOf = (elements: Element[]): [string, number, number, number, number][] => {
  if (elements.length > 5_000) throw new Error("too many fields to look at");
  // Each field is read whole. A field read in part could hold the value in the part not read, so there is no
  // reading in part: more than 2,000,000 characters in one document's fields, and no picture is kept.
  let read = 0;
  return elements.map((element) => {
    const value = "value" in element && typeof (element as { value: unknown }).value === "string" ? (element as { value: string }).value || (element.getAttribute("placeholder") ?? "") : (Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!.get!.call(element) ?? "");
    read += value.length;
    if (read > 2_000_000) throw new Error("too much in the fields to read");
    const box = element.getBoundingClientRect();
    return [value, box.x, box.y, box.width, box.height];
  });
};
/**
 * Whether the browser is at this moment drawing a picture of what was shown before over what is shown now, as
 * it does while one view changes into another. Such a picture can show a field that is no longer anywhere in
 * the document, so nothing in the document says where to cover it.
 */
const changingView = (): boolean =>
  Boolean((document as unknown as { activeViewTransition?: unknown }).activeViewTransition) ||
  document.getAnimations().some((animation) => String((animation.effect as { pseudoElement?: string | null } | null)?.pseudoElement ?? "").startsWith("::view-transition"));
/**
 * Waits for the page to be done changing from one view into another (`changingView`), and no longer than `most`
 * milliseconds. Gives whether it was. A page that does not answer is waited for as long as one is for a picture, and
 * then this fails.
 */
export async function viewSettled(page: Page, most: number): Promise<boolean> {
  const until = Date.now() + most;
  while (await within(askPage(page, changingView), COVER_TIMEOUT_MS)) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}
const rectsOf = (elements: Element[]): Area[] =>
  elements.map((element) => {
    const box = element.getBoundingClientRect();
    return [box.x, box.y, box.width, box.height];
  });

/**
 * Where, in the window, the fields to cover are: fields that hold a secret by
 * their kind, fields the executor typed a secret into, and the whole of any
 * frame that holds such a field. Only read: the page is asked where things
 * are and nothing in it is changed.
 */
async function secretAreas(session: Session, collector: Collector, settled = false): Promise<Area[]> {
  return within(findSecretAreas(session, collector, settled), COVER_TIMEOUT_MS);
}

/** `settled`: fails as well while the page, or a frame in it, changes from one view into another, a secret typed or not (`evidencePicture`). */
async function findSecretAreas(session: Session, collector: Collector, settled: boolean): Promise<Area[]> {
  const page = session.page;
  if (page.frames().length > MOST_FRAMES + 1) throw new Error("too many frames to look into");
  const areas: Area[] = await askAll(page.locator(SECRET_FIELDS), rectsOf);
  // And those that hold one by their name or their label: a list also where none is chosen, for it may be drawn open. The agent looks for them itself, in more places (`moreSecretAreas`).
  const byPurpose = async (of: Page | Frame) => (session.moreSecretAreas ? [] : (await secretFieldsIn(of)).filter(({ kind, written }) => kind === "choice" || written !== "").map(({ box }) => box));
  areas.push(...(await byPurpose(page)));
  // The page may show elsewhere, as text, what such a field holds. Where it stands is not looked for: no picture is kept.
  // The fields are read once more, a frame's too: one may have been filled since the page was last read.
  if (!session.moreSecretAreas) {
    for (const of of page.frames()) learnFields(session, await secretFieldsIn(of));
    for (const of of page.frames()) if (session.vault.holdsLearned(await askPage(of, SHOWN_TEXT, SECRET_FIELDS))) throw new Error("the page shows what a field that holds a secret has in it");
  }
  if (collector.uncoverable) throw new Error("a field that holds a secret could not be taken hold of");
  // A held element is let go only when the browser has reported a new document since it was noted. In the same
  // document it is asked where it is, and a failure to ask, whatever the cause, is a failure to cover: no
  // picture is kept. After a new document the element is ordinarily gone with the old one; a page that set out
  // to could carry it across (through another window), and then it is found, if at all, by what it holds.
  // While one view is changing into another the browser may still show the view before, with a field in it that
  // no document holds any more. Once a secret has been typed, no picture is kept of such a moment.
  const secretTyped = collector.typed.length > 0 || collector.secretFields.length > 0;
  if ((secretTyped || settled) && (await askPage(page, changingView))) throw new Error("the view before may still be showing");
  const gone = new Set<ElementHandle>();
  for (const { handle, document } of [...collector.secretFields]) {
    if (document !== undefined && collector.documents !== undefined && document !== collector.documents) {
      gone.add(handle);
      continue;
    }
    const area = await ask(handle as ElementHandle<Element>, (element) => {
      if (!element.isConnected) return null;
      const box = element.getBoundingClientRect();
      return [box.x, box.y, box.width, box.height] as [number, number, number, number];
    });
    if (area) areas.push(area);
  }
  if (gone.size > 0) collector.secretFields = collector.secretFields.filter((held) => !gone.has(held.handle));
  // A field that holds a secret the executor typed, whichever element it is: the value may be shown again in
  // another field, by the application answering with what was sent, by the browser going back, or by a page
  // that draws its form anew. What each field holds is read out and compared here, in the engine. The secret is
  // never handed to a page or to a frame to compare: a later page, or a frame from somewhere else, has no
  // business learning it.
  const typed = collector.typed;
  // The same goes for what a field that holds a secret has in it, where another field repeats it.
  const learned = !session.moreSecretAreas && session.vault.learns;
  const holdsTyped = (held: string) => typed.some((value) => held.includes(value)) || (learned && session.vault.holdsLearned(held));
  if (typed.length > 0 || learned) {
    for (const [held, x, y, width, height] of await askAll(page.locator(FIELDS), fieldsOf)) {
      if (typeof held === "string" && holdsTyped(held)) areas.push([x, y, width, height]);
    }
  }
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    // A frame changes its view like a page does, and is asked the same.
    if ((secretTyped || settled) && (await askPage(frame, changingView))) throw new Error("the view before may still be showing in a frame");
    const inside = (await frame.locator(SECRET_FIELDS).count()) + (await byPurpose(frame)).length + (typed.length > 0 || learned ? (await askAll(frame.locator(FIELDS), fieldsOf)).filter(([held]) => typeof held === "string" && holdsTyped(held)).length : 0);
    if (inside === 0) continue;
    // A field in a frame is somewhere inside the frame's own box. The whole box is covered.
    const box = await (await frame.frameElement()).boundingBox();
    if (box) areas.push([box.x, box.y, box.width, box.height]);
  }
  // What the session itself knows to hold a secret (`Session.moreSecretAreas`; only the agent core sets it).
  if (session.moreSecretAreas) areas.push(...(await session.moreSecretAreas()));
  // A place that is not four numbers is no answer to where a field is: no picture is kept.
  if (!areas.every((area) => Array.isArray(area) && area.length === 4 && area.every((side) => typeof side === "number" && Number.isFinite(side) && Math.abs(side) < 1_000_000))) throw new Error("a field's place could not be read");
  const shown = areas.filter(([, , width, height]) => width > 0 && height > 0);
  // Never some of them: either every field the page gave a place for is covered or no picture is kept.
  if (shown.length > MOST_AREAS) throw new Error("too many fields to cover");
  return shown;
}

/**
 * Draws a picture again with the given areas covered, as a PNG or, when asked,
 * a JPEG. Done in a page of the engine's own, in a browser context apart from
 * the application's, so that nothing is done to the page under test.
 */
async function redraw(session: Session, collector: Collector, raw: Buffer, areas: Area[], jpeg: boolean, taken: "png" | "jpeg" = "png", marks: Area[] = [], quality = 0.6): Promise<{ picture: Buffer; jpeg: boolean }> {
  if (!collector.easel) {
    const browser = session.context.browser();
    if (!browser) throw new Error("no browser to draw in");
    collector.easel = await (await browser.newContext({ javaScriptEnabled: true, offline: true })).newPage();
  }
  const easel = collector.easel;
  const drawn = await within(easel.evaluate(
    async ({ data, areas, jpeg, taken, marks, quality }) => {
      const image = new Image();
      image.src = `data:image/${taken};base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      // What was read is framed first, so that the cover is drawn over the frame and never the other way round. In the
      // dashboard's colour for what is selected, not in a colour that means a mismatch: a frame says nothing of the result.
      context.strokeStyle = "#2a3cd4";
      context.lineWidth = 3;
      for (const [x, y, width, height] of marks) context.strokeRect(Math.floor(x) - 4, Math.floor(y) - 4, Math.ceil(width) + 8, Math.ceil(height) + 8);
      context.fillStyle = "#3a3a3a";
      // A little wider than the field, so that its edge does not show through.
      for (const [x, y, width, height] of areas) context.fillRect(Math.floor(x) - 2, Math.floor(y) - 2, Math.ceil(width) + 4, Math.ceil(height) + 4);
      return canvas.toDataURL(jpeg ? "image/jpeg" : "image/png", quality).split(",")[1] ?? "";
    },
    { data: raw.toString("base64"), areas, jpeg, taken, marks, quality },
  ), COVER_TIMEOUT_MS).catch((error: unknown) => {
    // A page that hung or failed once is not drawn in again: the next picture gets a new one.
    collector.easel = undefined;
    void easel.context().close().catch(() => undefined);
    throw error;
  });
  if (drawn === "") throw new Error("nothing drawn");
  return { picture: Buffer.from(drawn, "base64"), jpeg };
}

/** The JPEG quality of a picture behind a reading or a check, drawn again or not. */
const EVIDENCE_QUALITY = 0.7;

/** Why a picture behind a reading or a check was not kept. Its words are the engine's own and may be shown. */
export class NoPicture extends Error {}

/**
 * A picture behind a reading or a check, for a session that covers secrets: a JPEG of the window as it is now, with
 * every field that holds a secret covered as in a step picture, and `mark`, where the page says what was read is,
 * framed. The frame is drawn in the engine's own page, as the cover is: nothing is added to the page under test. One
 * too large is kept with less detail (`fitted`).
 * A scenario's pictures together are held to the limits of its step pictures. Throws a `NoPicture`, with the
 * reason, when none is kept: no picture is better than one that shows a secret. `settled`: none is kept either while
 * the browser changes from one view into another, when it may still show the view before, another page's included.
 */
export async function evidencePicture(session: Session, mark?: Area, { settled = false, lessDetail = false }: { settled?: boolean; lessDetail?: boolean } = {}): Promise<Buffer> {
  const collector = collectorWithRoom(session);
  let picture: Buffer;
  try {
    const before = await secretAreas(session, collector, settled);
    const raw = await session.page.screenshot({ type: "jpeg", quality: EVIDENCE_QUALITY * 100, caret: "initial", scale: "css", timeout: 5_000 });
    const areas = [...before, ...(await secretAreas(session, collector, settled))];
    const marks = marksOf(mark);
    picture = areas.length === 0 && marks.length === 0 ? raw : (await redraw(session, collector, raw, areas, true, "jpeg", marks, EVIDENCE_QUALITY)).picture;
    if (lessDetail) picture = await fitted(session, collector, picture, CAPTURE_LIMITS.screenshotBytes);
  } catch {
    throw new NoPicture("The picture could not be taken.");
  }
  return counted(collector, picture);
}

/**
 * A picture taken earlier (`modelPicture`: the window as it was then, secrets covered) as the evidence it is now to be:
 * with `mark` framed, and held to the same limits as `evidencePicture`. The page under test is asked nothing, so this
 * waits on nothing of it. One whose frame cannot be drawn is kept without it, and one too large with less detail. Throws a `NoPicture` when none is kept.
 */
export async function keptPicture(session: Session, taken: Buffer, mark?: Area): Promise<Buffer> {
  const collector = collectorWithRoom(session);
  const marks = marksOf(mark);
  const picture = marks.length === 0 ? taken : await redraw(session, collector, taken, [], true, "jpeg", marks, EVIDENCE_QUALITY).then((drawn) => drawn.picture, () => taken);
  return counted(collector, await fitted(session, collector, picture, CAPTURE_LIMITS.screenshotBytes).catch(() => picture));
}

/** The JPEG qualities a picture past its limit is drawn again at, one after another, until it is within it. */
const LESS_DETAIL = [0.5, 0.35, 0.2, 0.1] as const;

/**
 * A picture within `most` bytes: as it is where it is, and otherwise drawn again with less detail, at the same size, so
 * that a place in it stays that place. A large window full of photos passes a limit that the usual one keeps within.
 * One still past it at the last quality is given back all the same, for the limit itself to refuse.
 */
async function fitted(session: Session, collector: Collector, picture: Buffer, most: number): Promise<Buffer> {
  let made = picture;
  for (const quality of LESS_DETAIL) {
    if (made.length <= most) break;
    made = (await redraw(session, collector, picture, [], true, "jpeg", [], quality)).picture;
  }
  return made;
}

/** What collects for a session, while there is room for another picture. Throws a `NoPicture` otherwise. */
function collectorWithRoom(session: Session): Collector {
  const collector = collectors.get(session);
  if (!collector) throw new NoPicture("The picture could not be taken.");
  if (collector.screenshotBytes >= CAPTURE_LIMITS.screenshotBytesPerScenario) throw new NoPicture("The limit on pictures for one scenario was reached.");
  return collector;
}

/** The frame to draw: a place that is not four finite numbers is not drawn, and the picture is kept without its frame. */
const marksOf = (mark: Area | undefined): Area[] => (mark !== undefined && mark.every((side) => Number.isFinite(side) && Math.abs(side) < 1_000_000) && mark[2] > 0 && mark[3] > 0 ? [mark] : []);

/** Counts a picture toward its scenario's limits, and gives it back. Throws a `NoPicture` for one past them. */
function counted(collector: Collector, picture: Buffer): Buffer {
  if (picture.length > CAPTURE_LIMITS.screenshotBytes || collector.screenshotBytes + picture.length > CAPTURE_LIMITS.screenshotBytesPerScenario) {
    throw new NoPicture("The picture was larger than the limit.");
  }
  collector.screenshotBytes += picture.length;
  return picture;
}

/** How long a picture for the live log waits for a change from one view into another to end. */
const LIVE_FADE_MS = 500;

/**
 * A picture of the page as it is now, for the live log: a JPEG of the window, with every field that holds a secret
 * covered as in a step picture. Undefined when the session does not cover secrets, when a field could not be
 * covered, when the browser still changes from one view into another after a moment, or when the picture could not be
 * taken: no picture is better than one that shows a secret. `most`: the bytes it is to be within, with less detail where it
 * takes that (`fitted`).
 */
export async function liveFrame(session: Session, most = Infinity): Promise<Buffer | undefined> {
  const collector = collectors.get(session);
  if (!collector) return undefined;
  try {
    await viewSettled(session.page, LIVE_FADE_MS);
    const before = await secretAreas(session, collector, true);
    const raw = await session.page.screenshot({ type: "jpeg", quality: 55, caret: "initial", scale: "css", timeout: 5_000 });
    const areas = [...before, ...(await secretAreas(session, collector, true))];
    const covered = areas.length === 0 ? raw : (await redraw(session, collector, raw, areas, true, "jpeg")).picture;
    return await fitted(session, collector, covered, most);
  } catch {
    return undefined;
  }
}

/** The JPEG quality of a picture given to the model that drives the browser. */
const MODEL_QUALITY = 0.72;

/** The most a part of the window is magnified for the model. */
const MOST_MAGNIFIED = 4;

/** What the browser, or its library, says of a page that is just being replaced by another. */
const REPLACED = /Unable to capture screenshot|Not attached to an active page|Execution context was destroyed|Unable to adopt element handle|Cannot find context/;
/** How long the page after is given to be there: asked at once, the browser may give the same answer again. */
const REPLACED_MS = 250;

/**
 * A picture of the window for the model that drives the browser (`agent/browser.ts`): a JPEG at one image pixel to a
 * CSS pixel, with every field that holds a secret covered as in a step picture. With `region` (left, top, right and
 * bottom, in CSS pixels from the top left of the window), that part alone, drawn again by the browser at up to four
 * times the size, so that small text can be read; `fit` is the size the picture is kept within. It is not kept as
 * evidence and counts toward no limit of a scenario's pictures. Throws a `NoPicture` when none can be made with
 * every secret covered, also while the browser changes from one view into another and may still show the view before:
 * no picture is better than one that shows a secret. Where the page is just being replaced by another, it is made once
 * more from the start: a picture and the fields asked for with it are never of two attempts.
 */
export async function modelPicture(session: Session, region?: readonly [number, number, number, number], fit: { width: number; height: number } = { width: 1280, height: 800 }): Promise<Buffer> {
  const collector = collectors.get(session);
  if (!collector) throw new NoPicture("The picture could not be taken.");
  const made = async (): Promise<Buffer> => {
    const before = await secretAreas(session, collector, true);
    if (region === undefined) {
      const raw = await session.page.screenshot({ type: "jpeg", quality: MODEL_QUALITY * 100, caret: "initial", scale: "css", timeout: 5_000 });
      const areas = [...before, ...(await secretAreas(session, collector, true))];
      return areas.length === 0 ? raw : (await redraw(session, collector, raw, areas, true, "jpeg", [], MODEL_QUALITY)).picture;
    }
    const [left, top, right, bottom] = region;
    const width = right - left;
    const height = bottom - top;
    if (![left, top, right, bottom].every((side) => Number.isFinite(side)) || width < 1 || height < 1) throw new Error("not a region");
    const scale = Math.max(1, Math.min(MOST_MAGNIFIED, fit.width / width, fit.height / height));
    const scrolled = await askPage(session.page, () => [window.scrollX, window.scrollY] as [number, number]);
    const cdp = await session.context.newCDPSession(session.page);
    let raw: Buffer;
    try {
      const shot = await within(cdp.send("Page.captureScreenshot", { format: "jpeg", quality: MODEL_QUALITY * 100, clip: { x: left + scrolled[0], y: top + scrolled[1], width, height, scale }, captureBeyondViewport: false }), 5_000);
      raw = Buffer.from(shot.data, "base64");
    } finally {
      await cdp.detach().catch(() => undefined);
    }
    const areas = [...before, ...(await secretAreas(session, collector, true))].map(([x, y, w, h]): Area => [(x - left) * scale, (y - top) * scale, w * scale, h * scale]);
    return areas.length === 0 ? raw : (await redraw(session, collector, raw, areas, true, "jpeg", [], MODEL_QUALITY)).picture;
  };
  try {
    return await made().catch(async (error: unknown) => {
      if (!REPLACED.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, REPLACED_MS));
      return made();
    });
  } catch {
    throw new NoPicture("The picture could not be taken.");
  }
}

/** Stops collecting and gives back what was collected. Undefined for a session that only covered secrets. */
export function endCapture(session: Session): Capture | undefined {
  const collector = collectors.get(session);
  if (!collector) return undefined;
  collector.stop();
  collector.unwatch?.();
  // The page the pictures were drawn in is the engine's own, and is closed with the run.
  void collector.easel?.context().close().catch(() => undefined);
  collector.easel = undefined;
  collectors.delete(session);
  return collector.coverOnly ? undefined : collector.capture;
}
