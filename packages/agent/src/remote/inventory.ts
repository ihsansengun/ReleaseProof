/**
 * A page inventory: what could be read and operated on given pages of a target, as a list a person or a
 * program may later draft an approved check from. Design: docs/check-runner.md, "The page
 * inventory".
 *
 * IT IS NOT EVIDENCE AND ESTABLISHES NOTHING. No check is carried out, nothing is compared, and no verdict,
 * record or result comes of it: a remote run does not call it, and a run's result is what it was without it.
 * It says what a page held when it was looked at, in the page's own words, and a page can say anything.
 *
 * What it is held to:
 *   - Only the pages the caller lists, each a static path of the one target, by the rule the `open`
 *     step of an approved check is held to. Nothing is followed, pressed, typed or sent: each page is opened with a plain read and
 *     looked at.
 *   - Only in the browser an approved check is carried out in, which can reach nothing but the target and
 *     whose every request the engine lets go one by one (protected-check.ts). **If that browser cannot be had,
 *     nothing is asked of the target and the answer is the refusal.** There is no other browser here.
 *   - A page is held to what a check with no `act` is held to: one that sends a write, or anything nobody can
 *     account for, gives no elements, and says why in the engine's fixed words.
 *   - An element is listed only by a locator a binding may use (a test id, or a role and an accessible name)
 *     that the runner's own finder finds exactly once on the page, at that very element.
 *   - The page's text is data. It is cut to a length, has every character that is not seen or that changes
 *     the direction of reading taken out, and **every number in it is written as `#`**: what a page shows at
 *     the moment is not recorded anywhere, so that nothing can later choose an element for the value it
 *     happened to show. A locator cannot be written with `#` in place of its digits and still find its
 *     element, so an element whose only locator holds a digit is left out, and counted.
 *
 * No model is involved, and nothing here writes a file or says anything aloud.
 */
import { SECRET_FIELDS } from "../execute/capture.ts";
import { CHECK_LIMITS, readStrictNumber, staticPathProblems, UNSEEN_IN_TEXT, type PageLooked, type UnverifiedReason } from "./check.ts";
import { readPagesProtected, type ProtectedRefusal } from "./protected-check.ts";
import { admitRemoteRun, REMOTE_REQUEST_VERSION, RemoteRequestRefused, sha256Hex } from "./request.ts";

/** The first member of what is hashed for an inventory. */
const INVENTORY_DOMAIN = "releaseproof-page-inventory-v1";

/** The most an inventory holds, whatever it is asked for. */
export const INVENTORY_LIMITS = {
  pages: 20,
  elementsPerPage: 200,
  /** The longest text kept beside an element, and the longest title, in UTF-16 code units. */
  textLength: 160,
  titleLength: 120,
  /** The most the elements of all pages may take together, written as JSON in UTF-8. */
  totalBytes: 262_144,
  /** In the page: how many elements are looked at, how many are handed back, and for how long. */
  visited: 20_000,
  candidates: 1_000,
  collectMs: 3_000,
  /** Outside the page: how long the handed-back elements are asked after, one by one, before the page is cut there. */
  listMs: CHECK_LIMITS.actionMs * 2,
  /** One page, from its opening to its closing: the runner's own limits for an action and for coming to rest, twice and four times. */
  pageMs: CHECK_LIMITS.actionMs * 2 + CHECK_LIMITS.restMs * 4,
} as const;

export type InventoryLocator = { by: "testid"; value: string } | { by: "role"; role: string; name: string };
export type InventoryKind = "number" | "amount" | "text" | "field" | "button" | "link";

export type InventoryElement = {
  /** A locator a binding may use, found exactly once on the page when it was looked at. It holds no digit. */
  locator: InventoryLocator;
  /**
   * What the element is. `number` and `amount`: a place a value is shown whose text read as one by the
   * runner's own strict grammar. The value itself is not kept.
   */
  kind: InventoryKind;
  /** Words of the page near the element (its label, what stands before it, the heading above), and its own words unless it shows a number. Numbers are `#`. */
  nearbyText: string;
  /** A field for a password or another secret, by the engine's own rule for such fields. */
  secretField: boolean;
};

export type InventoryPage = {
  path: string;
  title: string;
  elements: InventoryElement[];
  /** True when more was there than is listed: a limit on elements, on size or on time cut it. */
  truncated: boolean;
  /** Elements left out, counted: a locator that finds more than one element; a locator that holds a digit; a field, button or link no locator of the two kinds finds. */
  skippedAmbiguous: number;
  skippedWithDigits: number;
  skippedUnaddressable: number;
  /** The page asked for something of another host, which was blocked: it may show less than it otherwise would. */
  otherHostBlocked: boolean;
  /** Present when nothing of the page was taken: the reason, in the words a check that stopped there would give. */
  notTaken?: UnverifiedReason;
};

export type PageInventory = { origin: string; pages: InventoryPage[]; sha256: string };

/** Why no inventory was taken. With `input-not-accepted` nothing was started; with the others nothing was asked of the target. */
export type InventoryRefused = { refused: "input-not-accepted"; problems: string[] } | { refused: ProtectedRefusal };

export type InventoryOptions = {
  /** The target's origin: a scheme, a host and an optional port. Admitted by the rule for a remote run's target. */
  target: string;
  /** The pages to look at, each a static path of the target. No other page is opened. */
  paths: string[];
  maxPages: number;
  maxElementsPerPage: number;
  /** Accepts a target named "localhost", for a trial against an application on this machine. Nothing else on this machine is accepted. */
  allowLocalTarget?: boolean;
};

// ---- the page's text, as data ---------------------------------------------------

const UNSEEN_EVERYWHERE = new RegExp(UNSEEN_IN_TEXT.source, "gu");
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const LONE_HALVES = new RegExp(LONE_HALF.source, "g");
/** A number as a page may write it: digits of any script and any other numeral, with the marks that group them or part them. */
const NUMBERS = /\p{N}+(?:[.,'   ]\p{N}+)*/gu;
const HOLDS_NUMBER = /\p{N}/u;

/**
 * A text of a page as this file keeps one: well-formed, on one line, with nothing in it that is not seen or
 * that changes the direction it is read in, every number written as one `#` (however long the number was),
 * and no longer than `most`. Anything that is not text is no text.
 */
export function pageText(text: unknown, most: number): string {
  if (typeof text !== "string") return "";
  // No more is worked on than could matter: a page's text can be any length.
  const worked = text.slice(0, most * 16).replace(LONE_HALVES, "").replace(/[\t\n\r]/g, " ").replace(UNSEEN_EVERYWHERE, "");
  // Unseen characters go first, so that digits one of them stood between are one number.
  const masked = worked.normalize("NFKC").replace(UNSEEN_EVERYWHERE, "").replace(NUMBERS, "#").replace(/\s+/g, " ").trim();
  return masked.slice(0, most).replace(/[\ud800-\udbff]$/, "").trim();
}

/** Whether a locator can be listed as it is: no number in it, and nothing that is not seen. (Its shape is that of a locator of an approved check, and is asked of the runner.) */
function listable(locator: InventoryLocator): boolean {
  const texts = locator.by === "testid" ? [locator.value] : [locator.role, locator.name];
  return texts.every((text) => !HOLDS_NUMBER.test(text) && !HOLDS_NUMBER.test(text.normalize("NFKC")) && !UNSEEN_IN_TEXT.test(text) && !LONE_HALF.test(text) && !/[\t\n\r]/.test(text) && text === text.trim() && text !== "");
}

// ---- what is asked of the page ---------------------------------------------------

/**
 * Run on the document, in a world of the engine's own (`PageLooked.ask`). It reads and does nothing else: no
 * event is sent, nothing is focused, scrolled or changed, and what a field holds is never read. It hands back
 * the elements a locator might name, in the document's own sequence: fields, buttons, links, anything with a
 * role stated, and anything with an attribute that might be a test id (which attribute is one is the finder's
 * to say, not this function's). Elements with no box are passed over: they can be neither read nor operated.
 *
 * `valuePlace` repeats the runner's rule for a place a value is shown (not a heading, a label or a field). It
 * is a copy, for a hint: whether a check may read an element is decided by the runner when a check is carried out.
 */
const COLLECT = `function (pathOf, secret, mostCandidates, mostVisited, mostMs) {
  const began = performance.now();
  const out = { title: String(document.title || "").slice(0, 2000), candidates: [], more: false };
  const HEAD = "h1, h2, h3, h4, h5, h6, legend, caption, [role=heading]";
  const text = (node, most, fromEnd) => {
    const held = node && node.textContent;
    if (typeof held !== "string") return "";
    return (fromEnd ? held.slice(-most * 4) : held.slice(0, most * 4)).replace(/\\s+/g, " ").trim().slice(fromEnd ? -most : 0, fromEnd ? undefined : most);
  };
  const byIds = (ids) => (ids || "").split(/\\s+/).filter(Boolean).slice(0, 3).map((id) => text(document.getElementById(id), 200)).filter(Boolean).join(" ");
  const near = (el) => {
    const parts = [];
    const add = (said) => { const one = String(said || "").replace(/\\s+/g, " ").trim().slice(0, 200); if (one && parts.length < 6 && !parts.includes(one)) parts.push(one); };
    add(byIds(el.getAttribute("aria-labelledby")));
    add(el.getAttribute("aria-label"));
    if (el.labels) for (const label of Array.prototype.slice.call(el.labels, 0, 2)) add(text(label, 200));
    add(el.getAttribute("placeholder"));
    add(el.getAttribute("title"));
    let before = "";
    // What stands just before it, on its own level: words, or an element that holds words and nothing else.
    for (let at = el.previousSibling, hops = 0; at && hops < 3 && before === "" && !(at.nodeType === 1 && at.firstElementChild); at = at.previousSibling, hops++) before = text(at, 80, true);
    add(before);
    const cell = el.closest("td, dd");
    if (cell && cell.localName === "dd" && cell.previousElementSibling) add(text(cell.previousElementSibling, 120));
    if (cell && cell.localName === "td") {
      const row = cell.parentElement;
      if (row && row.cells && row.cells[0] && row.cells[0] !== cell) add(text(row.cells[0], 120));
      const table = cell.closest("table");
      const header = table && table.tHead && table.tHead.rows[0] && table.tHead.rows[0].cells[cell.cellIndex];
      if (header) add(text(header, 120));
    }
    for (let at = el, steps = 0; at && steps < 200; steps++) {
      const previous = at.previousElementSibling;
      if (!previous) { at = at.parentElement; continue; }
      at = previous;
      if (previous.matches(HEAD)) { add(text(previous, 120)); break; }
      const inside = previous.querySelectorAll(HEAD);
      if (inside.length > 0) { add(text(inside[inside.length - 1], 120)); break; }
    }
    return parts;
  };
  const PASSED = ["script", "style", "head", "meta", "link", "template", "noscript", "title", "base"];
  const PRESSED = ["button", "submit", "reset", "image"];
  const FIELD_ROLES = ["textbox", "searchbox", "combobox", "spinbutton", "checkbox", "radio", "switch", "slider", "listbox"];
  const BY_TYPE = { checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox" };
  let visited = 0;
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el; el = walker.nextNode()) {
    if (++visited > mostVisited || performance.now() - began > mostMs) { out.more = true; break; }
    const tag = el.localName;
    if (PASSED.includes(tag)) continue;
    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && type === "hidden") continue;
    const stated = String(el.getAttribute("role") || "").trim().split(/\\s+/)[0].toLowerCase();
    let kind = "other";
    if (tag === "button" || (tag === "input" && PRESSED.includes(type)) || stated === "button") kind = "button";
    else if (tag === "input" || tag === "textarea" || tag === "select" || FIELD_ROLES.includes(stated)) kind = "field";
    else if ((tag === "a" && el.hasAttribute("href")) || stated === "link") kind = "link";
    const marks = [];
    for (const attribute of Array.prototype.slice.call(el.attributes, 0, 40)) {
      const mark = attribute.name.startsWith("data-") ? String(el.getAttribute(attribute.name) || "") : "";
      if (mark !== "" && mark.length <= 200 && marks.length < 4 && !marks.includes(mark)) marks.push(mark);
    }
    if (kind === "other" && marks.length === 0 && stated === "") continue;
    const box = el.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) continue;
    if (out.candidates.length >= mostCandidates) { out.more = true; break; }
    let role = stated;
    if (!role) {
      if (kind === "button" || kind === "link") role = kind;
      else if (tag === "select") role = el.multiple || el.size > 1 ? "listbox" : "combobox";
      else if (tag === "textarea") role = "textbox";
      else if (tag === "input") role = el.hasAttribute("list") ? "combobox" : (BY_TYPE[type] || "textbox");
    }
    const field = tag === "input" || tag === "textarea" || tag === "select";
    // What it holds as words of its own: never what a field holds.
    const own = field ? (tag === "input" && PRESSED.includes(type) ? String(el.getAttribute("value") || el.getAttribute("alt") || "").slice(0, 200) : "") : text(el, 200);
    let name = byIds(el.getAttribute("aria-labelledby")) || String(el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
    if (!name && field && el.labels && el.labels.length > 0) name = Array.prototype.slice.call(el.labels, 0, 2).map((label) => text(label, 200)).join(" ");
    if (!name) name = own || String(el.getAttribute("placeholder") || el.getAttribute("title") || "").replace(/\\s+/g, " ").trim();
    const valuePlace = !el.closest("h1, h2, h3, h4, h5, h6, label, legend, caption, th, dt, summary, option, [role=heading]") && !el.closest("input, textarea, select, button, [contenteditable]");
    const read = valuePlace && kind === "other" ? String(el.innerText || "").trim().slice(0, 64) : "";
    out.candidates.push({ place: pathOf(el), kind, marks, role, name: name.slice(0, 200), secret: el.matches(secret), valuePlace, read, own, near: near(el) });
  }
  return out;
}`;

type Candidate = { place: string; kind: "field" | "button" | "link" | "other"; marks: string[]; role: string; name: string; secret: boolean; valuePlace: boolean; read: string; own: string; near: string[] };

/**
 * What the page handed back, held to its shape: anything in it that is not as the function above writes it is
 * dropped, since it came through a page. Undefined if the answer as a whole is not one.
 */
export function candidatesOf(answer: unknown): { title: string; candidates: Candidate[]; more: boolean } | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { title, candidates, more } = answer as { title?: unknown; candidates?: unknown; more?: unknown };
  if (!Array.isArray(candidates)) return undefined;
  const kept: Candidate[] = [];
  let dropped = false;
  for (const one of candidates.slice(0, INVENTORY_LIMITS.candidates)) {
    const said = (typeof one === "object" && one !== null ? one : {}) as Record<string, unknown>;
    const texts = (value: unknown, most: number) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length <= 200).slice(0, most) : []);
    const kind = said.kind;
    if (typeof said.place !== "string" || !/^[0-9s/]{0,4000}$/.test(said.place) || (kind !== "field" && kind !== "button" && kind !== "link" && kind !== "other")) {
      dropped = true;
      continue;
    }
    const string = (value: unknown) => (typeof value === "string" ? value.slice(0, 200) : "");
    kept.push({ place: said.place, kind, marks: texts(said.marks, 4), role: string(said.role), name: string(said.name), secret: said.secret === true, valuePlace: said.valuePlace === true, read: string(said.read), own: string(said.own), near: texts(said.near, 6) });
  }
  return { title: typeof title === "string" ? title : "", candidates: kept, more: more === true || dropped || candidates.length > INVENTORY_LIMITS.candidates };
}

/** What an element is, from the element itself. A number or an amount is text the runner's strict grammar reads as one, in a place a value is shown. */
export function kindOf(candidate: Pick<Candidate, "kind" | "valuePlace" | "read">): InventoryKind {
  if (candidate.kind !== "other") return candidate.kind;
  if (candidate.valuePlace) {
    const shown = candidate.read.trim();
    if (readStrictNumber(shown, "number", "plain") !== undefined) return "number";
    if (readStrictNumber(shown, "amount", "currency-units") !== undefined || readStrictNumber(shown, "amount", "currency-hundredths") !== undefined) return "amount";
  }
  return "text";
}

/** One element as it is listed. What it showed is in none of it: of a number or an amount, not even as `#`. */
export function describedAs(candidate: Candidate, locator: InventoryLocator): InventoryElement {
  const kind = kindOf(candidate);
  const words = [...candidate.near, ...(kind === "number" || kind === "amount" ? [] : [candidate.own])].map((part) => pageText(part, INVENTORY_LIMITS.textLength)).filter((part) => part !== "");
  return { locator, kind, nearbyText: pageText([...new Set(words)].join(" | "), INVENTORY_LIMITS.textLength), secretField: candidate.secret };
}

type Taken = Pick<InventoryPage, "title" | "elements" | "truncated" | "skippedAmbiguous" | "skippedWithDigits" | "skippedUnaddressable">;

/** Looks at one open page: asks it for what a locator might name, and lists what the runner's own finder finds once, where it was said to be. */
async function takePage(page: PageLooked, mostElements: number): Promise<Taken> {
  const answer = candidatesOf(await page.ask(COLLECT, SECRET_FIELDS, INVENTORY_LIMITS.candidates, INVENTORY_LIMITS.visited, INVENTORY_LIMITS.collectMs));
  const taken: Taken = { title: pageText(answer?.title, INVENTORY_LIMITS.titleLength), elements: [], truncated: answer === undefined || answer.more, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0 };
  const listed = new Set<string>();
  const until = performance.now() + INVENTORY_LIMITS.listMs;
  for (const candidate of answer?.candidates ?? []) {
    // A page can make every question slow (a very large one does without meaning to): what is listed by then is kept.
    if (taken.elements.length >= mostElements || performance.now() >= until) {
      taken.truncated = true;
      break;
    }
    const tried: InventoryLocator[] = [...candidate.marks.map((value): InventoryLocator => ({ by: "testid", value })), ...(candidate.role !== "" && candidate.name !== "" ? [{ by: "role", role: candidate.role, name: candidate.name } as InventoryLocator] : [])];
    let chosen: InventoryLocator | undefined;
    let ambiguous = false;
    let withDigits = false;
    for (const locator of tried) {
      const found = await page.finds(locator, candidate.place);
      if (found === "several") ambiguous = true;
      if (found !== "one-there") continue;
      if (!listable(locator)) {
        withDigits = true;
        continue;
      }
      chosen = locator;
      break;
    }
    const key = JSON.stringify(chosen);
    if (chosen !== undefined && !listed.has(key)) {
      listed.add(key);
      taken.elements.push(describedAs(candidate, chosen));
    } else if (withDigits) taken.skippedWithDigits += 1;
    else if (ambiguous) taken.skippedAmbiguous += 1;
    else if (candidate.kind !== "other") taken.skippedUnaddressable += 1;
  }
  return taken;
}

// ---- the inventory as a whole ----------------------------------------------------

const encodedLocator = (locator: InventoryLocator) => (locator.by === "testid" ? ["testid", locator.value] : ["role", locator.role, locator.name]);
const encodedElement = (element: InventoryElement) => [encodedLocator(element.locator), element.kind, element.nearbyText, element.secretField];
const encodedPage = (page: InventoryPage) => [page.path, page.title, page.elements.map(encodedElement), page.truncated, page.skippedAmbiguous, page.skippedWithDigits, page.skippedUnaddressable, page.otherHostBlocked, page.notTaken ?? null];

/**
 * The hash of an inventory: of its origin and its pages, every field of every page and element in a fixed
 * sequence, written as JSON after a first member that says what is hashed. Two inventories with the same hash
 * hold the same things. It says nothing about who made one: an inventory is signed by nobody.
 */
export function pageInventorySha256(inventory: Pick<PageInventory, "origin" | "pages">): string {
  return sha256Hex(JSON.stringify([INVENTORY_DOMAIN, inventory.origin, inventory.pages.map(encodedPage)]));
}

/**
 * Puts pages together as an inventory: each page's elements in one sequence whatever sequence the page had
 * them in (by their locators, which are unique on a page), no more elements than the size limit holds (a page
 * that is cut says so), and the hash of the whole.
 */
export function assembled(origin: string, pages: readonly InventoryPage[], totalBytes: number = INVENTORY_LIMITS.totalBytes): PageInventory {
  let left = totalBytes;
  const fitted = pages.map((page) => {
    const sorted = [...page.elements].sort((one, other) => {
      const [a, b] = [JSON.stringify(encodedLocator(one.locator)), JSON.stringify(encodedLocator(other.locator))];
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const elements: InventoryElement[] = [];
    let cut = false;
    for (const element of sorted) {
      const size = Buffer.byteLength(JSON.stringify(element), "utf8");
      if (size > left) {
        cut = true;
        left = 0;
        break;
      }
      left -= size;
      elements.push(element);
    }
    return { ...page, elements, truncated: page.truncated || cut };
  });
  return { origin, pages: fitted, sha256: pageInventorySha256({ origin, pages: fitted }) };
}

/**
 * What is wrong with what an inventory was asked for, and the origin if nothing is. The target is admitted by
 * the rule for a remote run's target, asked of that rule itself with a request made up around it: a host name
 * and never an address, nothing of this machine unless `allowLocalTarget` (and then "localhost" alone), no
 * credentials. Each path is held to the rule for a path of a binding.
 */
export function inventoryInputProblems(options: InventoryOptions): { origin: string; maxPages: number; maxElementsPerPage: number } | { problems: string[] } {
  const problems: string[] = [];
  const asked = (typeof options === "object" && options !== null ? options : {}) as Partial<Record<keyof InventoryOptions, unknown>>;
  let origin = "";
  if (typeof asked.target !== "string") problems.push("the target is not given as text");
  else {
    try {
      const url = new URL(asked.target);
      origin = url.origin;
      if (asked.target !== url.origin && asked.target !== `${url.origin}/`) problems.push("the target must be an origin: a scheme, a host and an optional port, and nothing after them");
      const nothing = "-";
      admitRemoteRun(
        {
          requestVersion: REMOTE_REQUEST_VERSION,
          runId: "00000000-0000-4000-8000-000000000000",
          workspaceId: "00000000-0000-4000-8000-000000000000",
          projectId: "00000000-0000-4000-8000-000000000000",
          target: { baseUrl: asked.target, allowedHosts: [url.host.toLowerCase()] },
          criteria: [{ id: "none", content: nothing, sha256: sha256Hex(nothing), approvedBy: "nobody", approvedAt: "2000-01-01T00:00:00Z" }],
          limits: { maxUsd: 0, maxScenarios: 1, maxMinutes: 1 },
        },
        new Date(),
        { allowLocalTarget: asked.allowLocalTarget === true },
      );
    } catch (error) {
      if (error instanceof RemoteRequestRefused) problems.push(...error.reasons.map((reason) => `the target is not accepted: ${reason.replace(/^target\.(baseUrl|allowedHosts)(\.0)?:? ?/, "")}`));
      else problems.push("the target is not a web address");
    }
  }
  const whole = (value: unknown, most: number, what: string): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      problems.push(`${what} must be a whole number of at least 1`);
      return 0;
    }
    return Math.min(value, most);
  };
  const maxPages = whole(asked.maxPages, INVENTORY_LIMITS.pages, "the most pages");
  const maxElementsPerPage = whole(asked.maxElementsPerPage, INVENTORY_LIMITS.elementsPerPage, "the most elements of a page");
  if (!Array.isArray(asked.paths) || asked.paths.length === 0) problems.push("no path is given");
  else {
    if (maxPages > 0 && asked.paths.length > maxPages) problems.push(`more paths are given than the most pages (${maxPages}): no page is left out without a word`);
    // Which path is wrong is said by its place in the list, not by the path: a refusal may be printed, and a path may be sensitive.
    asked.paths.slice(0, INVENTORY_LIMITS.pages + 1).forEach((path, index) => {
      for (const problem of staticPathProblems(path)) problems.push(`path ${index + 1} ${problem}`);
    });
    if (new Set(asked.paths).size !== asked.paths.length) problems.push("a path is given more than once");
  }
  return problems.length > 0 ? { problems } : { origin, maxPages, maxElementsPerPage };
}

/**
 * Takes an inventory of the listed pages of a target. Never throws for anything the target or the machine does:
 * a page that cannot be taken says why, and a machine that cannot hold the browser is a refusal with nothing
 * asked of the target.
 */
export async function inventoryPages(options: InventoryOptions): Promise<PageInventory | InventoryRefused> {
  const input = inventoryInputProblems(options);
  if ("problems" in input) return { refused: "input-not-accepted", problems: input.problems };
  const paths = [...options.paths];
  const read = await readPagesProtected({ baseUrl: input.origin, paths, pageLimitMs: INVENTORY_LIMITS.pageMs }, (page) => takePage(page, input.maxElementsPerPage));
  if ("refused" in read) return { refused: read.refused };
  const nothing = { title: "", elements: [], truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false };
  return assembled(
    input.origin,
    paths.map((path, index): InventoryPage => {
      const page = read.pages[index];
      if (page === undefined) return { path, ...nothing, notTaken: "engine-error" };
      return "stopped" in page ? { path, ...nothing, notTaken: page.stopped } : { path, ...page.taken, otherHostBlocked: page.otherHostBlocked };
    }),
  );
}
