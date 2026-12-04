/**
 * A page inventory: what could be read and operated on given pages of a target, as a list a person or a
 * program may later draft an approved check from. Design: docs/check-runner.md, "The page
 * inventory".
 *
 * IT IS NOT EVIDENCE AND ESTABLISHES NOTHING. No check is carried out, nothing is compared, and no verdict,
 * record or result comes of it: a run's result is what it was without it. It says what a page held when it was
 * looked at, in the page's own words, and a page can say anything.
 *
 * Taken in one of two ways. By `inventoryPages`, each page in a browser context of its own with nothing stored,
 * for the command `inventory`. Or, when a remote run is told to (`--inventory-after`), after one approved check's
 * journey, in the context that journey ran in (its cookies and storage): only if the journey ran to its end, and
 * with what it was taken after (`afterJourney`: the run, and that check's id and hash, and nothing of what the
 * check came to) inside what is hashed (`afterJourneyInventory`, which the run uses). Pages are held to the same
 * rules either way; after a journey, an element or title is left out where it holds, as far as a best-effort
 * filter can tell, a value the journey used (a value of its fixture's answer, or a text it typed), which the page
 * is handed a test of, never the values (`takePage`; docs/check-runner.md lists what the filter does not catch).
 * Words a signed-in page shows that were neither are listed like any other.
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
import { JOURNEY_TEXT_MARGIN, NUMERAL, NUMBERS } from "./journey-values.ts";
import { admitRemoteRun, REMOTE_REQUEST_VERSION, RemoteRequestRefused, sha256Hex } from "./request.ts";

/** The first member of what is hashed for an inventory. */
const INVENTORY_DOMAIN = "releaseproof-page-inventory-v1";
/** The first member of what is hashed for an inventory taken after an approved journey: what it was taken after is hashed with it. */
const INVENTORY_AFTER_JOURNEY_DOMAIN = "releaseproof-page-inventory-v2";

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
  /** All the pages of one inventory together, the starting of the browser included, unless the caller asks for less. Never more. */
  totalMs: 300_000,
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
  /**
   * Elements left out, counted. Ambiguous: a locator that finds more than one element. With digits: its only
   * locator holds a number. Unaddressable: a field, button or link no locator of the two kinds finds by words
   * that are drawn on the page (one whose name comes from what a field holds or from hidden text is among
   * them), or an element whose only locator is too long or holds a word that looks like a token.
   */
  skippedAmbiguous: number;
  skippedWithDigits: number;
  skippedUnaddressable: number;
  /**
   * Only in an inventory taken after an approved journey, where it is on every page: how many texts of the page
   * were left out for holding a value that journey used (a value of its fixture's answer, or a text it typed),
   * each element left out and a title blanked counting one. A number, and nothing of what was left out.
   */
  skippedJourneyValue?: number;
  /** The page asked for something of another host, which was blocked: it may show less than it otherwise would. */
  otherHostBlocked: boolean;
  /** Present when nothing of the page was taken: the reason, in the words a check that stopped there would give. */
  notTaken?: UnverifiedReason;
  /** Present, with `notTaken: "time-ran-out"`, when the page was never opened: the time for the whole inventory was over before its turn. */
  notReached?: true;
};

/**
 * What an inventory taken after an approved journey was taken after: the remote run, and the approved check
 * whose journey it was, by its id and its hash. Nothing of what the check came to, of what it expected or read, of
 * its setup or of anything it typed is in it.
 */
export type AfterJourney = { runId: string; bindingId: string; bindingSha256: string };

export type PageInventory = { origin: string; afterJourney?: AfterJourney; pages: InventoryPage[]; sha256: string };

/** Why no inventory was taken. With `input-not-accepted` nothing was started; with the others nothing was asked of the target. */
export type InventoryRefused = { refused: "input-not-accepted"; problems: string[] } | { refused: ProtectedRefusal };

export type InventoryOptions = {
  /** The target's origin: a scheme, a host and an optional port. Admitted by the rule for a remote run's target. */
  target: string;
  /** The pages to look at, each a static path of the target. No other page is opened. */
  paths: string[];
  maxPages: number;
  maxElementsPerPage: number;
  /** The most time the whole inventory may take, in seconds. Left out, or more than the limit, it is the limit (`INVENTORY_LIMITS.totalMs`). */
  maxSeconds?: number;
  /** Accepts a target named "localhost", for a trial against an application on this machine. Nothing else on this machine is accepted. */
  allowLocalTarget?: boolean;
};

// ---- the page's text, as data ---------------------------------------------------

const UNSEEN_EVERYWHERE = new RegExp(UNSEEN_IN_TEXT.source, "gu");
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const LONE_HALVES = new RegExp(LONE_HALF.source, "g");
// What this file takes for a number, and writes as `#`, is the rule of journey-values.ts (`NUMERAL`, `NUMBERS`),
// which the comparison of a journey's values with a page's text holds to too.
const HOLDS_NUMBER = new RegExp(NUMERAL, "u");
const ANY_NUMERAL = new RegExp(NUMERAL, "gu");

/**
 * Whether a word (text with no space in it) looks like a key, a token or an identifier a machine made, and not
 * like a word a person reads. Conservative, by three plain rules; it takes some ordinary words with it:
 *   - eight characters or more with a letter and a numeral both in it ("sk-ab12cd34ef", a hash, a UUID);
 *   - twenty characters or more of letters, digits and `+ / _ = . ~ -` only, with upper and lower case mixed
 *     (the look of base64; a long name in camel case is taken with it);
 *   - more than sixty-four characters of anything.
 * A word is judged in the pieces that quotes, brackets, commas and colons part it into, and is dropped whole
 * from a page's text if any piece is such; a locator that holds one is not listed.
 */
export function tokenLike(word: string): boolean {
  if (word.length > 64) return true;
  // Judged piece by piece, without what stands around a piece or parts it from the next: a quote, a bracket, a comma, a colon.
  return word.split(/["'`,;:(){}[\]<>]+/u).some((piece) => {
    const letters = piece.replace(ANY_NUMERAL, "");
    if (piece.length >= 8 && /\p{L}/u.test(letters) && HOLDS_NUMBER.test(piece)) return true;
    return piece.length >= 20 && /^[A-Za-z0-9+/_=.~-]+$/.test(piece) && /[a-z]/.test(piece) && /[A-Z]/.test(piece);
  });
}

/**
 * A text of a page as this file keeps one: well-formed, on one line, with nothing in it that is not seen or
 * that changes the direction it is read in, without any word that looks like a key or a token, every number
 * written as one `#` (however long the number was, and whatever its sign), and no longer than `most`. Anything
 * that is not text is no text.
 */
export function pageText(text: unknown, most: number): string {
  if (typeof text !== "string") return "";
  // No more is worked on than could matter: a page's text can be any length.
  const seen = (held: string) => held.replace(LONE_HALVES, "").replace(/[\t\n\r]/g, " ").replace(UNSEEN_EVERYWHERE, "");
  // Unseen characters go first, so that digits one of them stood between are one number, and a token is one word.
  const words = (held: string) => held.split(/\s+/u).filter((word) => !tokenLike(word)).join(" ");
  // Numbers are written as signs before the text is brought to one form and again after: the one form turns a
  // Roman numeral character into letters, and a circled number into digits.
  const once = words(seen(text.slice(0, most * 16))).replace(NUMBERS, "#");
  const masked = words(seen(once.normalize("NFKC"))).replace(NUMBERS, "#").replace(/\s+/g, " ").trim();
  return masked.slice(0, most).replace(/[\ud800-\udbff]$/, "").trim();
}

/** The longest a locator's text may be to be listed. A binding allows more; what a page names its elements by is short. */
const LOCATOR_LENGTH = { testid: 64, name: 80 } as const;

/**
 * Whether a locator can be listed as it is. A locator has to be kept letter for letter to find its element, so
 * nothing can be taken out of it or written over: one that holds a number, a character that is not seen, a word
 * that looks like a key or a token, or more than a short length, is not listed at all. (Its shape is that of a
 * locator of an approved check, and is asked of the runner.) What is listed is still the page's own words.
 */
export function listable(locator: InventoryLocator): boolean {
  const texts = locator.by === "testid" ? [locator.value] : [locator.role, locator.name];
  if ((locator.by === "testid" ? locator.value.length > LOCATOR_LENGTH.testid : locator.name.length > LOCATOR_LENGTH.name)) return false;
  return texts.every((text) => !HOLDS_NUMBER.test(text) && !HOLDS_NUMBER.test(text.normalize("NFKC")) && !UNSEEN_IN_TEXT.test(text) && !LONE_HALF.test(text) && !/[\t\n\r]/.test(text) && text === text.trim() && text !== "" && !text.split(/\s+/u).some(tokenLike));
}

// ---- what is asked of the page ---------------------------------------------------

/**
 * Run on the document, in a world of the engine's own (`PageLooked.ask`). It reads and does nothing else: no
 * event is sent, nothing is focused, scrolled or changed. It hands back the elements a locator might name, in
 * the document's own sequence: fields, buttons, links, anything with a role stated, and anything with an
 * attribute that might be a test id (which attribute is one is the finder's to say, not this function's).
 * Elements with no box are passed over: they can be neither read nor operated.
 *
 * WHAT IT TAKES AS WORDS OF THE PAGE. One function, `words`, makes every text that is handed back (an element's
 * own words, a label, what stands before it, a row, a column, a heading). It takes text from TEXT NODES only,
 * and only from a text node that is both:
 *   - not inside anything that holds something other than words a person reads on the page: a script, a style,
 *     a template, a `noscript`, a field of any kind (`input`, `textarea`, `select`, `option`, `datalist`,
 *     anything `contenteditable` or made editable by style (`-webkit-user-modify`), anything of a page in
 *     `designMode`, anything with the role of a field), a frame, an object, the head; nor inside
 *     anything marked `hidden` or `aria-hidden`; and
 *   - drawn: it has a box of its own with a width and a height, on the page and not off its top or left edge;
 *     it is visible; its colour and text fill are not transparent, by their alpha, in any notation; the browser
 *     itself says its element is drawn (what a closed `details` holds is not); and
 *     no element above it is not displayed, has no opacity, is clipped, or is cut down to a point with its
 *     overflow hidden (the usual way to keep text for screen readers only).
 * Text directly in a closed `details`, other than in its own summary, is not taken either. Besides text nodes,
 * three attributes an author writes on an element to name it are taken (`aria-label`, a `placeholder` while it
 * is shown, the `value` of a submit, button or reset input), and only of an element that is itself drawn
 * by the same tests (`labelled`); of a field, nothing else is asked than whether its placeholder is shown.
 * So what a field holds is never read: not by a property (none is asked for) and not as text (a field's text
 * nodes are not taken). Comments and processing instructions are not text nodes. This is a rule about where
 * text is, not a list of things known to hold secrets: text of a kind nobody thought of is taken only if it is
 * drawn on the page as words. It does not know what a person can in fact read: text in the colour of what is
 * behind it, or under something else, is taken.
 *
 * NOTHING IS ASKED OF A NODE BY ITS OWN PROPERTIES. A form or a document answers for a property with whatever
 * element bears that name (`<input name="getAttribute">`). Every question is put through the method or the
 * getter of the browser's own prototype.
 *
 * `valuePlace` repeats the runner's rule for a place a value is shown (not a heading, a label or a field). It
 * is a copy, for a hint: whether a check may read an element is decided by the runner when a check is carried
 * out. `read` is the element's text as the runner would read it, asked for only to tell a number from words;
 * it is handed back to be looked at and is kept nowhere, and it is not asked of an element that holds a field
 * (its shown text would hold what the field holds), which is then listed as `text`.
 *
 * WHAT IS CUT IS HANDED BACK LONGER, BY `margin`. Every text it cuts to a length (what stands before an element,
 * from its end; a heading, a cell, a label, a name, its own words and what an author wrote on it, from their
 * start; the title) it hands back `margin` characters longer than that, on the side it cuts it on, with how much
 * of a text near the element is kept (`near`: `[kept, text]`, from its end where `kept` is below nought). It
 * cuts nothing to the length that is kept: whoever takes the answer does, after it has looked at what stands
 * across the cut (`takePage`, for the values a journey used). With a margin, a text it can only take in part some
 * other way (a text node too long to take whole, or more text nodes than it walks), where that part may end
 * inside what it hands back, it does not hand back at all. It is handed numbers only (the margin is one); no
 * value it could be looking for is ever handed to it.
 */
const COLLECT = `function (pathOf, secret, mostCandidates, mostVisited, mostMs, margin) {
  const began = performance.now();
  // How many characters longer than it is kept each text that is cut is handed back, on the side it is cut on (above).
  const widen = typeof margin === "number" && margin > 0 ? margin : 0;
  const getter = (proto, name) => { const found = Object.getOwnPropertyDescriptor(proto, name).get; return (node) => found.call(node); };
  const method = (proto, name) => { const found = proto[name]; return (node, ...values) => found.apply(node, values); };
  const doc = this;
  const parentOf = getter(Node.prototype, "parentNode");
  const parentElementOf = getter(Node.prototype, "parentElement");
  const previousOf = getter(Node.prototype, "previousSibling");
  const typeOf = getter(Node.prototype, "nodeType");
  const dataOf = getter(CharacterData.prototype, "data");
  const tagOf = getter(Element.prototype, "localName");
  const attributesOf = getter(Element.prototype, "attributes");
  const previousElementOf = getter(Element.prototype, "previousElementSibling");
  const firstElementOf = getter(Element.prototype, "firstElementChild");
  const childrenOf = getter(Element.prototype, "children");
  const hostOf = getter(ShadowRoot.prototype, "host");
  const attr = method(Element.prototype, "getAttribute");
  const has = method(Element.prototype, "hasAttribute");
  const matches = method(Element.prototype, "matches");
  const closest = method(Element.prototype, "closest");
  const all = method(Element.prototype, "querySelectorAll");
  const boxOf = method(Element.prototype, "getBoundingClientRect");
  const shownTextOf = getter(HTMLElement.prototype, "innerText");
  const allInDocument = method(Document.prototype, "querySelectorAll");
  const byId = method(Document.prototype, "getElementById");
  const walkerOf = method(Document.prototype, "createTreeWalker");
  const rangeOf = method(Document.prototype, "createRange");
  const titleOf = getter(Document.prototype, "title");
  const rootOf = getter(Document.prototype, "documentElement");
  const styleOf = (el) => getComputedStyle(el);
  const FIELD_ROLES = ["textbox", "searchbox", "combobox", "spinbutton", "checkbox", "radio", "switch", "slider", "listbox"];
  const FIELDS = "input, textarea, select, datalist, option, [contenteditable]:not([contenteditable=false i]), " + FIELD_ROLES.concat(["option"]).map((role) => "[role~=" + role + " i]").join(", ");
  const NOT_WORDS = "script, style, noscript, template, textarea, select, datalist, option, optgroup, input, iframe, object, embed, canvas, audio, video, head, title, [hidden], [aria-hidden=true i], [contenteditable]:not([contenteditable=false i]), " + FIELD_ROLES.concat(["option"]).map((role) => "[role~=" + role + " i]").join(", ");
  // Whether a computed colour is transparent, or as near it as makes no difference, in any way the browser writes one: rgba(…, a), or any colour function with "/ a" (color(), oklch(), lab() and the rest), the alpha a number or a percentage.
  const none = (colour) => {
    const text = String(colour || "").trim();
    if (text === "transparent") return true;
    // Whatever stands after the slash: an alpha that is no number (the keyword "none" draws nothing) is taken for none.
    const slash = /\\/\\s*([^\\s\\/()%]+)(%?)\\s*\\)$/i.exec(text);
    const comma = /^rgba?\\(\\s*[^,()]+,[^,()]+,[^,()]+,\\s*([-+0-9.e]+)(%?)\\s*\\)$/i.exec(text);
    const found = slash || comma;
    if (!found) return false;
    const alpha = parseFloat(found[1]) / (found[2] === "%" ? 100 : 1);
    return !(alpha > 0.01);
  };
  // The browser's own answer to whether an element is drawn at all, which knows of what no style of the element's own says (what a closed "details" holds).
  const asked = Element.prototype.checkVisibility;
  const visible = (el) => { try { return !asked || asked.call(el, { contentVisibilityAuto: false, opacityProperty: true, visibilityProperty: true }) === true; } catch (error) { return false; } };
  const judged = new Map();
  // A page whose whole document is made editable (designMode) is a field from end to end: none of its text is words of the page.
  const designed = (() => { try { return String(getter(Document.prototype, "designMode")(doc)).toLowerCase() === "on"; } catch (error) { return true; } })();
  // Text a person can type into without the attribute that says so (-webkit-user-modify, which is inherited) is a field's.
  const editable = (at) => { try { return /^read-write/.test(String(styleOf(at).webkitUserModify || "")); } catch (error) { return true; } };
  // Whether text that stands directly in an element is words of the page that are drawn, as far as the element and everything above it says.
  // Whether an element's own style lets what stands in it be drawn: displayed, visible, not without opacity, not clipped or cut down to a point, its text not transparent.
  const styled = (at) => {
    try {
      const style = styleOf(at);
      const box = boxOf(at);
      const cut = /hidden|clip/.test(style.overflowX + " " + style.overflowY) && (box.width <= 1 || box.height <= 1);
      return style.display !== "none" && style.visibility === "visible" && style.contentVisibility !== "hidden" && !(Number(style.opacity) <= 0.01) && style.clipPath === "none" && (style.clip === "auto" || !style.clip) && !cut && !none(style.color) && !none(style.webkitTextFillColor || "");
    } catch (error) { return false; }
  };
  // What a node is drawn inside: the slot of a shadow tree it is placed into, if it is placed into one (whatever
  // that tree does with the slot decides whether it is drawn), or else its parent, or a shadow tree's host.
  const slotOfElement = getter(Element.prototype, "assignedSlot");
  const slotOfText = getter(Text.prototype, "assignedSlot");
  const slotOf = (node) => { try { return typeOf(node) === 3 ? slotOfText(node) : typeOf(node) === 1 ? slotOfElement(node) : null; } catch (error) { return null; } };
  const above = (at) => { const slot = slotOf(at); if (slot) return slot; const parent = parentOf(at); return parent && typeOf(parent) === 1 ? parent : parent && typeOf(parent) === 11 && parent instanceof ShadowRoot ? hostOf(parent) : null; };
  const shown = (el) => {
    const steps = [];
    let answer = true;
    for (let at = el; at; ) {
      if (judged.has(at)) { answer = judged.get(at); break; }
      if (steps.length >= 5000) { answer = false; break; }
      steps.push(at);
      let here = false;
      try { here = !designed && !matches(at, NOT_WORDS) && styled(at) && !editable(at); } catch (error) { here = false; }
      if (!here) { answer = false; break; }
      at = above(at);
    }
    for (const step of steps) judged.set(step, answer);
    return answer;
  };
  // Whether an element is itself drawn, so that what its author wrote on it to name it (an aria-label, a shown
  // placeholder, the value of a button) may be taken: its own style lets it be drawn, the browser says
  // it is drawn, it has a box on the page and not off its top or left edge, and everything above it is shown.
  // The element may itself be a field: what is taken of it is never what it holds.
  const labelled = (el) => {
    try {
      if (designed || matches(el, "[hidden], [aria-hidden=true i]") || !styled(el) || !visible(el)) return false;
      const box = boxOf(el);
      if (!(box.width > 0 && box.height > 0 && box.right + scrollX > 0 && box.bottom + scrollY > 0)) return false;
      const up = above(el);
      return !up || shown(up);
    } catch (error) { return false; }
  };
  // Whether a node stands in a closed "details" other than in that details' own summary, walking up as it is
  // drawn (through slots): such text is not drawn, although the element it stands in is.
  const folded = (node) => {
    let child = node;
    for (let at = above(node), hops = 0; at && hops < 5000; child = at, at = above(at), hops++) {
      if (tagOf(at) === "details" && !has(at, "open") && !(typeOf(child) === 1 && tagOf(child) === "summary" && parentOf(child) === at)) return true;
    }
    return false;
  };
  // The texts of the element under way as they are with a space between every two text nodes, where that is not
  // as they are kept (with a margin only): for the test of a journey's values alone, so that the words of elements
  // that stand next to each other are words apart there ("Amy" and "Lee" of two spans). Never kept.
  let apart = [];
  // A text is kept to "most" characters from its start (or, "fromEnd", from its end), and handed back "widen"
  // characters longer on the side it is cut on (above). With a margin, a text that is cut short anywhere else where
  // that could fall inside what is handed back (a text node too long to be taken whole, or more text nodes than are
  // walked) is not handed back at all: what is handed back is the page's text as it stands, as far as it goes.
  const words = (node, most, fromEnd) => {
    if (!node) return "";
    const wide = most + widen;
    let held = "";
    // The same, with a space before every text node; and how many text nodes with words were taken. What is kept of it
    // is as long as what is kept above, and one more for each text node after the first (a space each, at most).
    let spaced = "";
    let pieces = 0;
    // Where in what is held the last text node that was cut short begins, or -1; and whether the walk stopped with text nodes left.
    let cutAt = -1;
    let left = false;
    const take = (textNode) => {
      const data = dataOf(textNode);
      if (!/\\S/.test(data)) { held += " "; spaced += " "; return; }
      const parent = parentElementOf(textNode);
      const drawnIn = above(textNode);
      if (!parent || !drawnIn || typeOf(drawnIn) !== 1 || !shown(drawnIn) || !visible(parent) || folded(textNode)) return;
      const range = rangeOf(doc);
      range.selectNodeContents(textNode);
      const rects = range.getClientRects();
      let drawn = false;
      for (let index = 0; index < rects.length && index < 8 && !drawn; index++) drawn = rects[index].width > 0 && rects[index].height > 0 && rects[index].right + scrollX > 0 && rects[index].bottom + scrollY > 0;
      if (!drawn) return;
      if (data.length > wide * 4) cutAt = held.length;
      const piece = fromEnd ? data.slice(-wide * 4) : data.slice(0, wide * 4);
      held += piece;
      spaced += " " + piece;
      pieces += 1;
    };
    const kind = typeOf(node);
    if (kind === 3) take(node);
    else if (kind === 1) {
      const walker = walkerOf(doc, node, NodeFilter.SHOW_TEXT);
      let at = walker.nextNode();
      for (let count = 0; at && count < 400 && (fromEnd || held.length < wide * 4); at = walker.nextNode(), count++) take(at);
      left = at !== null;
    }
    const one = held.replace(/\\s+/g, " ").trim();
    if (widen > 0 && !fromEnd && (left || cutAt >= 0) && one.length <= wide) return "";
    if (widen > 0 && fromEnd && (left || (cutAt >= 0 && held.slice(cutAt).replace(/\\s+/g, " ").trim().length <= wide))) return "";
    const kept = fromEnd ? one.slice(-wide) : one.slice(0, wide);
    if (widen > 0) {
      const two = spaced.replace(/\\s+/g, " ").trim();
      const longer = wide + Math.max(0, pieces - 1);
      const tested = fromEnd ? two.slice(-longer) : two.slice(0, longer);
      if (tested !== kept && !apart.includes(tested)) apart.push(tested);
    }
    return kept;
  };
  const out = { title: String(titleOf(doc) || "").slice(0, 2000 + widen), candidates: [], more: false };
  const HEAD = "h1, h2, h3, h4, h5, h6, legend, caption, [role=heading]";
  // What the author wrote on an element to name it, taken only of an element that is itself drawn; a placeholder only while it is shown (the field is empty, which is all that is asked of it).
  const said = (el, name) => {
    if (!labelled(el)) return "";
    if (name === "placeholder") {
      try {
        const drawn = getComputedStyle(el, "::placeholder");
        if (!matches(el, ":placeholder-shown") || none(drawn.color) || none(drawn.webkitTextFillColor || "") || !(parseFloat(drawn.fontSize) > 1) || Number(drawn.opacity) <= 0.01 || drawn.visibility !== "visible" || drawn.display === "none") return "";
      } catch (error) { return ""; }
    }
    return String(attr(el, name) || "").replace(/\\s+/g, " ").trim().slice(0, 200 + widen);
  };
  const byIds = (ids) => String(ids || "").split(/\\s+/).filter(Boolean).slice(0, 3).map((id) => words(byId(doc, id), 200)).filter(Boolean).join(" ");
  const labelsOf = (el) => {
    const found = [];
    const around = closest(el, "label");
    if (around) found.push(around);
    const id = attr(el, "id");
    if (id) for (const label of Array.prototype.slice.call(allInDocument(doc, "label[for=" + JSON.stringify(String(id)) + "]"), 0, 2)) if (!found.includes(label)) found.push(label);
    return found.slice(0, 2);
  };
  // Each text near the element, as [how much of it is kept, the text]: kept from its start, or from its end where
  // the number is below nought, and handed back "widen" characters longer than that. Texts kept alike are one.
  const near = (el, field) => {
    const parts = [];
    const kept = [];
    const add = (text, keep) => {
      const one = String(text || "").replace(/\\s+/g, " ").trim();
      const narrow = (keep < 0 ? one.slice(keep) : one.slice(0, keep)).trim();
      if (narrow && parts.length < 6 && !kept.includes(narrow)) { kept.push(narrow); parts.push([keep, keep < 0 ? one.slice(keep - widen) : one.slice(0, keep + widen)]); }
    };
    add(byIds(attr(el, "aria-labelledby")), 200);
    add(said(el, "aria-label"), 200);
    if (field) for (const label of labelsOf(el)) add(words(label, 200), 200);
    add(said(el, "placeholder"), 200);
    // What stands just before it, on its own level: words, or an element that holds words and nothing else.
    let before = "";
    for (let at = previousOf(el), hops = 0; at && hops < 3 && before === "" && !(typeOf(at) === 1 && firstElementOf(at)); at = previousOf(at), hops++) before = words(at, 80, true);
    add(before, -80);
    const cell = closest(el, "td, dd");
    if (cell && tagOf(cell) === "dd" && previousElementOf(cell)) add(words(previousElementOf(cell), 120), 120);
    if (cell && tagOf(cell) === "td") {
      const row = closest(cell, "tr");
      const cells = row ? childrenOf(row) : [];
      if (cells[0] && cells[0] !== cell) add(words(cells[0], 120), 120);
      const table = closest(cell, "table");
      const top = table ? all(table, "thead tr")[0] : null;
      const header = top ? childrenOf(top)[Array.prototype.indexOf.call(cells, cell)] : null;
      if (header) add(words(header, 120), 120);
    }
    for (let at = el, steps = 0; at && steps < 200; steps++) {
      const previous = previousElementOf(at);
      if (!previous) { at = parentElementOf(at); continue; }
      at = previous;
      if (matches(previous, HEAD)) { add(words(previous, 120), 120); break; }
      const inside = all(previous, HEAD);
      if (inside.length > 0) { add(words(inside[inside.length - 1], 120), 120); break; }
    }
    return parts;
  };
  const PASSED = ["script", "style", "head", "meta", "link", "template", "noscript", "title", "base"];
  const PRESSED = ["button", "submit", "reset", "image"];
  const BY_TYPE = { checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox" };
  let visited = 0;
  const walker = walkerOf(doc, rootOf(doc), NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el; el = walker.nextNode()) {
    if (++visited > mostVisited || performance.now() - began > mostMs) { out.more = true; break; }
    const tag = tagOf(el);
    if (PASSED.includes(tag)) continue;
    const type = String(attr(el, "type") || "").toLowerCase();
    if (tag === "input" && type === "hidden") continue;
    const stated = String(attr(el, "role") || "").trim().split(/\\s+/)[0].toLowerCase();
    const edited = has(el, "contenteditable") && String(attr(el, "contenteditable")).toLowerCase() !== "false";
    let kind = "other";
    // An input is a button only by its type: an input of any other type is a field, whatever role it states.
    if (tag === "input") kind = PRESSED.includes(type) ? "button" : "field";
    else if (tag === "button" || stated === "button") kind = "button";
    else if (tag === "input" || tag === "textarea" || tag === "select" || FIELD_ROLES.includes(stated) || edited) kind = "field";
    else if ((tag === "a" && has(el, "href")) || stated === "link") kind = "link";
    const marks = [];
    for (const attribute of Array.prototype.slice.call(attributesOf(el), 0, 40)) {
      const mark = attribute.name.startsWith("data-") ? String(attr(el, attribute.name) || "") : "";
      if (mark !== "" && mark.length <= 200 && marks.length < 4 && !marks.includes(mark)) marks.push(mark);
    }
    if (kind === "other" && marks.length === 0 && stated === "") continue;
    const box = boxOf(el);
    if (!(box.width > 0 && box.height > 0)) continue;
    if (out.candidates.length >= mostCandidates) { out.more = true; break; }
    let place;
    try { place = pathOf(el); } catch (error) { out.more = true; continue; }
    let role = stated;
    if (!role) {
      if (kind === "button" || kind === "link") role = kind;
      else if (tag === "select") role = has(el, "multiple") || Number(attr(el, "size")) > 1 ? "listbox" : "combobox";
      else if (tag === "textarea" || edited) role = "textbox";
      else if (tag === "input") role = has(el, "list") ? "combobox" : (BY_TYPE[type] || "textbox");
    }
    const field = kind === "field";
    apart = [];
    // What it holds as words of its own: of a field, nothing, whatever kind of field it is.
    const own = field ? "" : tag === "input" ? (PRESSED.includes(type) && type !== "image" ? said(el, "value") : "") : words(el, 200);
    let name = byIds(attr(el, "aria-labelledby")) || said(el, "aria-label");
    if (!name && field) name = labelsOf(el).map((label) => words(label, 200)).join(" ").trim();
    if (!name) name = own || said(el, "placeholder");
    const valuePlace = !closest(el, "h1, h2, h3, h4, h5, h6, label, legend, caption, th, dt, summary, option, [role=heading]") && !closest(el, "input, textarea, select, button, [contenteditable]");
    let read = "";
    // Not of an element that holds a field: its shown text would hold what the field holds.
    const holdsField = (() => { try { return designed || editable(el) || all(el, FIELDS).length > 0; } catch (error) { return true; } })();
    if (valuePlace && kind === "other" && !holdsField) { try { read = String(shownTextOf(el) || "").trim().slice(0, 64); } catch (error) { read = ""; } }
    out.candidates.push({ place, kind, marks, role, roleText: String(attr(el, "role") || "").slice(0, 200 + widen), name: name.slice(0, 200 + widen), secret: matches(el, secret), valuePlace, read, own, near: near(el, field), apart });
  }
  return out;
}`;

/**
 * One element as the page handed it back. Its texts (`name`, `own`, `near`) are as they are kept, cut here to their
 * lengths; `widened` holds the texts it was cut from, as they came (`margin` longer than what is kept, where they
 * were cut), with what the page wrote as its role, and after a journey the same texts with a space between every two
 * text nodes they were read from where that differs: they are for the test of a journey's values and for nothing else.
 */
type Candidate = { place: string; kind: "field" | "button" | "link" | "other"; marks: string[]; role: string; name: string; secret: boolean; valuePlace: boolean; read: string; own: string; near: string[]; widened: string[] };

/** The most a name, an element's own words, or a text near it is kept to, in UTF-16 code units, as the page's reader keeps them. */
const SAID_LENGTH = 200;
/** The most texts with a space between their text nodes the reader hands back for one element (it reads at most eleven). */
const APART_MOST = 24;
/** The longest of those: what is kept of a text and its margin, and a space for each of the 400 text nodes it reads at most. */
const apartLength = (margin: number) => SAID_LENGTH + margin + 400;

/**
 * What the page handed back, held to its shape: anything in it that is not as the function above writes it is
 * dropped, since it came through a page. Undefined if the answer as a whole is not one. `margin` is what the page
 * was asked to hand back of a text beyond what is kept of it: no more than that is taken, and only here is a text
 * cut to what is kept (a text near the element by what the page said is kept of it; a text near it given alone,
 * as a page's reader once gave them all, is kept whole, at the most a text is).
 */
export function candidatesOf(answer: unknown, margin = 0): { title: string; candidates: Candidate[]; more: boolean } | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { title, candidates, more } = answer as { title?: unknown; candidates?: unknown; more?: unknown };
  if (!Array.isArray(candidates)) return undefined;
  const kept: Candidate[] = [];
  let dropped = false;
  for (const one of candidates.slice(0, INVENTORY_LIMITS.candidates)) {
    const said = (typeof one === "object" && one !== null ? one : {}) as Record<string, unknown>;
    const texts = (value: unknown, most: number) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length <= SAID_LENGTH).slice(0, most) : []);
    const kind = said.kind;
    if (typeof said.place !== "string" || !/^[0-9s/]{0,4000}$/.test(said.place) || (kind !== "field" && kind !== "button" && kind !== "link" && kind !== "other")) {
      dropped = true;
      continue;
    }
    const string = (value: unknown, most = SAID_LENGTH) => (typeof value === "string" ? value.slice(0, most) : "");
    const [name, own] = [string(said.name, SAID_LENGTH + margin), string(said.own, SAID_LENGTH + margin)];
    const near = (Array.isArray(said.near) ? said.near : []).flatMap((item): { keep: number; text: string }[] => {
      if (typeof item === "string") return item.length <= SAID_LENGTH ? [{ keep: SAID_LENGTH, text: item }] : [];
      const [keep, text] = Array.isArray(item) && item.length === 2 ? (item as unknown[]) : [];
      const fits = typeof keep === "number" && Number.isSafeInteger(keep) && keep !== 0 && Math.abs(keep) <= SAID_LENGTH && typeof text === "string" && text.length <= Math.abs(keep) + margin;
      return fits ? [{ keep: keep as number, text: text as string }] : [];
    }).slice(0, 6);
    const cut = ({ keep, text }: { keep: number; text: string }) => (keep < 0 ? text.slice(keep) : text.slice(0, keep)).trim();
    // The element's texts with a space between every two text nodes (after a journey): all of them, as the reader
    // writes them, or the element is dropped, since a text that is kept would then be held against too little.
    const apart = said.apart === undefined ? [] : Array.isArray(said.apart) && said.apart.length <= APART_MOST && said.apart.every((item) => typeof item === "string" && item.length <= apartLength(margin)) ? (said.apart as string[]) : undefined;
    if (apart === undefined) {
      dropped = true;
      continue;
    }
    kept.push({
      place: said.place,
      kind,
      marks: texts(said.marks, 4),
      role: string(said.role),
      name: name.slice(0, SAID_LENGTH),
      secret: said.secret === true,
      valuePlace: said.valuePlace === true,
      read: string(said.read),
      own: own.slice(0, SAID_LENGTH),
      near: near.map(cut).filter((text) => text !== ""),
      widened: [string(said.roleText, SAID_LENGTH + margin), name, ...near.map(({ text }) => text), own, ...apart],
    });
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

type Taken = Pick<InventoryPage, "title" | "elements" | "truncated" | "skippedAmbiguous" | "skippedWithDigits" | "skippedUnaddressable" | "skippedJourneyValue">;

/**
 * Looks at one open page: asks it for what a locator might name, and lists what the runner's own finder finds once, where it was said to be.
 *
 * On a page opened after an approved journey (`page.journeyValueIn` is there), nothing is listed that the test finds
 * a value the journey used in (journey-values.ts says how one is looked for; it is a best-effort filter, and
 * docs/check-runner.md lists what it does not catch), and the test is asked BEFORE anything is cut or
 * reduced, and of what is written too:
 *   - The page's reader is asked to hand back every text it cuts `JOURNEY_TEXT_MARGIN` characters longer than it
 *     keeps, on the side it cuts it on, and only the reader's answer is cut here, after the test: a value no longer
 *     than the margin that reaches into what is kept is then wholly in what was tested.
 *   - The title is blanked if it holds one: as the page had it, or as it is written.
 *   - An element is left out if any of its texts holds one, each alone or all of them together (so that a value
 *     split between two of them is found): its test ids, what the page wrote as its role, its name, its own words
 *     and the texts near it as the page handed them back, and again with a space between every two text nodes
 *     they were read from (so that the words of elements next to each other are words apart: "Amy" in the
 *     "AmyLee" of two spans), the same as they are kept, and its locator and its nearby text as they are written
 *     (taking out a token or writing a number as `#` can bring a value together).
 * Each element left out and a title blanked counts one (`skippedJourneyValue`).
 */
async function takePage(page: PageLooked, mostElements: number): Promise<Taken> {
  const journeyValueIn = page.journeyValueIn;
  const margin = journeyValueIn === undefined ? 0 : JOURNEY_TEXT_MARGIN;
  const answer = candidatesOf(await page.ask(COLLECT, SECRET_FIELDS, INVENTORY_LIMITS.candidates, INVENTORY_LIMITS.visited, INVENTORY_LIMITS.collectMs, margin), margin);
  // Whether any of the texts holds a value the journey used: each alone, or all of them together.
  const holds = (texts: readonly string[]) => journeyValueIn !== undefined && (texts.some((text) => journeyValueIn(text)) || journeyValueIn(texts.join(" ")));
  const pageTitle = typeof answer?.title === "string" ? answer.title : "";
  const title = pageText(pageTitle, INVENTORY_LIMITS.titleLength);
  const titleHolds = holds([pageTitle, title]);
  const taken: Taken = {
    title: titleHolds ? "" : title,
    elements: [],
    truncated: answer === undefined || answer.more,
    skippedAmbiguous: 0,
    skippedWithDigits: 0,
    skippedUnaddressable: 0,
    ...(journeyValueIn === undefined ? {} : { skippedJourneyValue: titleHolds ? 1 : 0 }),
  };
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
    let leftOut = false;
    for (const locator of tried) {
      const found = await page.finds(locator, candidate.place);
      if (found === "several") ambiguous = true;
      if (found !== "one-there") continue;
      if (!listable(locator)) {
        // Found, and not to be written down: for a number in it, or for its length or a word that looks like a token.
        if ((locator.by === "testid" ? [locator.value] : [locator.role, locator.name]).some((text) => HOLDS_NUMBER.test(text) || HOLDS_NUMBER.test(text.normalize("NFKC")))) withDigits = true;
        else leftOut = true;
        continue;
      }
      chosen = locator;
      break;
    }
    const key = JSON.stringify(chosen);
    if (chosen !== undefined && !listed.has(key)) {
      listed.add(key);
      const element = describedAs(candidate, chosen);
      // After a journey: nothing that holds a value it used, in what the page handed back, in what was kept of it,
      // or in what is written.
      if (holds([...candidate.marks, ...candidate.widened]) || holds([candidate.name, ...candidate.near, candidate.own]) || holds([...encodedLocator(chosen), element.nearbyText])) taken.skippedJourneyValue! += 1;
      else taken.elements.push(element);
    } else if (withDigits) taken.skippedWithDigits += 1;
    else if (ambiguous) taken.skippedAmbiguous += 1;
    else if (leftOut || candidate.kind !== "other") taken.skippedUnaddressable += 1;
  }
  return taken;
}

// ---- the inventory as a whole ----------------------------------------------------

const encodedLocator = (locator: InventoryLocator) => (locator.by === "testid" ? ["testid", locator.value] : ["role", locator.role, locator.name]);
const encodedElement = (element: InventoryElement) => [encodedLocator(element.locator), element.kind, element.nearbyText, element.secretField];
// (`skippedJourneyValue` is hashed only where it is there, last: an inventory without it is hashed as it always was.)
const encodedPage = (page: InventoryPage) => [page.path, page.title, page.elements.map(encodedElement), page.truncated, page.skippedAmbiguous, page.skippedWithDigits, page.skippedUnaddressable, page.otherHostBlocked, page.notTaken ?? null, page.notReached === true, ...(page.skippedJourneyValue === undefined ? [] : [page.skippedJourneyValue])];

/**
 * The hash of an inventory: of its origin and its pages, every field of every page and element in a fixed
 * sequence, written as JSON after a first member that says what is hashed. Two inventories with the same hash
 * hold the same things. It says nothing about who made one: an inventory is signed by nobody.
 *
 * An inventory taken after an approved journey is hashed under a first member of its own, with what it was taken
 * after (the run, and the check's id and hash) after its origin: whatever binds its hash binds the journey too. One
 * that was not is hashed as it always was, byte for byte.
 */
export function pageInventorySha256(inventory: Pick<PageInventory, "origin" | "pages" | "afterJourney">): string {
  const pages = inventory.pages.map(encodedPage);
  if (inventory.afterJourney === undefined) return sha256Hex(JSON.stringify([INVENTORY_DOMAIN, inventory.origin, pages]));
  const { runId, bindingId, bindingSha256 } = inventory.afterJourney;
  return sha256Hex(JSON.stringify([INVENTORY_AFTER_JOURNEY_DOMAIN, inventory.origin, [runId, bindingId, bindingSha256], pages]));
}

/**
 * Puts pages together as an inventory: each page's elements in one sequence whatever sequence the page had
 * them in (by their locators, which are unique on a page), no more elements than the size limit holds (a page
 * that is cut says so), and the hash of the whole.
 */
export function assembled(origin: string, pages: readonly InventoryPage[], totalBytes: number = INVENTORY_LIMITS.totalBytes, afterJourney?: AfterJourney): PageInventory {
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
  // What it was taken after, by those three fields and no other.
  const after = afterJourney === undefined ? {} : { afterJourney: { runId: afterJourney.runId, bindingId: afterJourney.bindingId, bindingSha256: afterJourney.bindingSha256 } };
  return { origin, ...after, pages: fitted, sha256: pageInventorySha256({ origin, ...after, pages: fitted }) };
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
  if (asked.maxSeconds !== undefined) whole(asked.maxSeconds, INVENTORY_LIMITS.totalMs / 1_000, "the most seconds");
  problems.push(...pathProblems(asked.paths, maxPages));
  return problems.length > 0 ? { problems } : { origin, maxPages, maxElementsPerPage };
}

/** What is wrong with the paths an inventory is asked for: a list of static paths of the target, each once, no more than the most pages. */
function pathProblems(paths: unknown, maxPages: number): string[] {
  const problems: string[] = [];
  if (!Array.isArray(paths) || paths.length === 0) problems.push("no path is given");
  else {
    if (maxPages > 0 && paths.length > maxPages) problems.push(`more paths are given than the most pages (${maxPages}): no page is left out without a word`);
    // Which path is wrong is said by its place in the list, not by the path: a refusal may be printed, and a path may be sensitive.
    paths.slice(0, INVENTORY_LIMITS.pages + 1).forEach((path, index) => {
      for (const problem of staticPathProblems(path)) problems.push(`path ${index + 1} ${problem}`);
    });
    if (new Set(paths).size !== paths.length) problems.push("a path is given more than once");
  }
  return problems;
}

/** What is wrong with the paths an inventory after an approved journey is asked for: the rule for any inventory's paths, at the most pages there are. */
export function afterJourneyProblems(paths: unknown): string[] {
  return pathProblems(paths, INVENTORY_LIMITS.pages);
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
  const totalLimitMs = Math.min(INVENTORY_LIMITS.totalMs, (options.maxSeconds ?? Number.POSITIVE_INFINITY) * 1_000);
  const read = await readPagesProtected({ baseUrl: input.origin, paths, pageLimitMs: INVENTORY_LIMITS.pageMs, totalLimitMs }, (page) => takePage(page, input.maxElementsPerPage));
  if ("refused" in read) return { refused: read.refused };
  return assembled(input.origin, pagesOf(paths, read.pages));
}

/** The pages as they were read, one for each path, in the sequence of the paths. */
type PagesRead = Extract<Awaited<ReturnType<typeof readPagesProtected<Taken>>>, { pages: unknown }>["pages"];

/**
 * Each path's page of an inventory, from what was read of it: what was taken, or why nothing was. After a journey
 * every page says how many of its texts were left out for holding a value the journey used: none, of a page that
 * was not taken.
 */
function pagesOf(paths: readonly string[], read: PagesRead, afterJourney = false): InventoryPage[] {
  const nothing = { title: "", elements: [], truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, ...(afterJourney ? { skippedJourneyValue: 0 } : {}), otherHostBlocked: false };
  return paths.map((path, index): InventoryPage => {
    const page = read[index];
    if (page === undefined) return { path, ...nothing, notTaken: "engine-error" };
    if ("stopped" in page) return { path, ...nothing, notTaken: page.stopped, ...(page.notReached === true ? { notReached: true as const } : {}) };
    return { path, ...page.taken, otherHostBlocked: page.otherHostBlocked };
  });
}

/**
 * An inventory after an approved journey, for a remote run told to take one (run.ts): the pages to open, the
 * limits of a page and of them all, how each page is looked at (by this file's own reading, the one the command
 * uses), and how what was read is put together as an inventory with what it was taken after. The pages are
 * opened by the protected check, in the context the journey ran in, and nowhere else (protected-check.ts). The
 * paths are held to `afterJourneyProblems` by the run before it starts.
 */
export function afterJourneyInventory(origin: string, paths: readonly string[], journey: AfterJourney) {
  return {
    paths: [...paths],
    pageLimitMs: INVENTORY_LIMITS.pageMs,
    mostMs: INVENTORY_LIMITS.totalMs,
    /**
     * A page is looked at only with the test of whether a text holds a value the journey used: one handed over
     * without it gives nothing (`engine-error`), so that no page after a journey is listed unfiltered.
     */
    look: (page: PageLooked): Promise<unknown> => (page.journeyValueIn === undefined ? Promise.reject(new Error("no test of the journey's values")) : takePage(page, INVENTORY_LIMITS.elementsPerPage)),
    /** What was read is what `look` made of each page, and nothing else is handed back for one. */
    assemble: (read: readonly unknown[]): PageInventory => assembled(origin, pagesOf(paths, read as PagesRead, true), INVENTORY_LIMITS.totalBytes, journey),
  };
}
