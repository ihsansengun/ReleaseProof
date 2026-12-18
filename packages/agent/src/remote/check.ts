/**
 * Carrying out one approved check ("binding"). Design: docs/design/TRUSTED-BINDING.md,
 * "How the engine carries out a check" and "What a check's outcome is".
 *
 * CALLED BY ONE OTHER PART OF THE ENGINE: the one that gives it a browser
 * that can reach nothing but the target. That part is called for the approved
 * checks of a remote run that was given signed sets, and by no other run. No
 * run calls this file directly, and none hands it a browser of its own. A
 * remote run reports `verdictsTrusted: false` exactly as before. What this
 * file returns is a record: the run counts what it came to over the signed
 * sets and reports that, untrusted, beside its verdict.
 *
 * (That part is also handed `lookAtPage`, below: a page opened as a reading
 * opens one and looked at, with nothing done in it and no record made, for
 * the page inventory. No run calls it. And, for the one check a remote run is
 * told to take an inventory after, `afterJourney`: the same looking, in the
 * context that check's journey ran in, once its record is made.)
 *
 * The engine does everything itself: it opens a browser context with nothing
 * stored, applies the setup, carries out the approved steps and nothing else,
 * and reads the approved place. No step comes from a plan or a model.
 *
 * What it establishes about a page it establishes from outside the page's own
 * script: addresses and requests from the browser's events, elements and
 * their text in the browser's isolated world (where script of the page cannot
 * replace what is asked), and what lies on top of an element from the
 * browser's own hit test.
 *
 * A binding is carried out only against the criteria text it is for:
 * `criteriaProblems` holds the rules that need that text.
 */
import { randomBytes } from "node:crypto";
import { selectors, type Browser, type BrowserContext, type CDPSession, type Locator, type Page, type Request } from "playwright";
import { SECRET_FIELDS } from "../execute/capture.ts";
import { Binding, bindingSha256, FIXTURE_KEY_PLACEHOLDER } from "./binding.ts";
import * as rules from "./check-rules.ts";
import { holdsValue, type BoundLocator, type Reading } from "./check-rules.ts";
import { BindingV2, bindingV2Sha256, FORMAT_2 } from "./binding-v2.ts";
import { journeyValueTest } from "./journey-values.ts";
import { sha256Hex } from "./request.ts";
import { asRead, beginsItem, endsSentence, NOT_EQUALITY } from "./safeguard.ts";
import { quotedNumbers } from "../validate.ts";

/**
 * The rules for a check as a whole, and the runner's reading of numbers, live in ./check-rules.ts (which needs no
 * browser, so that the approval kit can carry them). They are handed on here under their own names, each by itself,
 * as they were before they moved: the lock on what the runner hands out names them.
 */
export const checkProblems = rules.checkProblems;
export const expectedInUnit = rules.expectedInUnit;
export const readStrictNumber = rules.readStrictNumber;

// ---- outcomes ------------------------------------------------------------------

/** Why a check is unverified. A fixed list: a record never holds free text. */
export const UNVERIFIED_REASONS = [
  /** The binding breaks a rule. It was not carried out. */
  "binding-refused",
  /**
   * The binding is of format version 1, which this engine no longer carries out: nothing was asked of the
   * application. A version 1 approval has no drawing time, no confirmed wording and no text its approver was
   * shown, and can never take part in a trusted verdict.
   */
  "version-1-not-carried-out",
  "setup-failed",
  "fixture-value-unusable",
  "step-not-done",
  "address-not-bound",
  "page-not-at-rest",
  "element-missing",
  "element-not-single",
  "element-not-displayed",
  /** The element is a heading, a label or a field: not a place a value is shown. */
  "element-not-a-value",
  "reading-not-a-number",
  /**
   * Format version 2 only. By the end of the approved drawing time the page did not show one number that
   * stayed: it was not at rest, or showed one that had only just changed. (A reading whose last sample found no
   * number at all says what that sample found instead.)
   */
  "not-drawn-in-time",
  /**
   * Format version 2 only. Every sample the engine took of the reading found the element displayed and the
   * expected number, from early enough in the drawing time, but the engine could not take them often enough to
   * say the number stayed: two reads too far apart, a read that took too long, or the last too late. The machine
   * was too busy, or the page kept the browser busy. What the page showed between the reads was not seen. Never
   * a failure, and never a pass.
   */
  "sampled-too-seldom",
  "secret-field-literal",
  "write-not-as-expected",
  /** A write was sent, and the browser does not say it came from the document the engine opened, at its bound address. */
  "write-not-attributed",
  "uncounted-write",
  /** A `see` did not show its expected value: a precondition is unmet. Never a failure of the requirement. */
  "condition-not-met",
  "final-readings-disagree",
  /** The engine blocked a request of the page to another host. What the page then showed may be the engine's doing: never a failure. */
  "other-host-blocked",
  /** The application sent the browser on to another host from a request to itself. The engine sees that too late to stop it. */
  "redirect-to-other-host",
  /**
   * A value the check typed, or one the journey it runs after typed or was answered by its fixture, is one it
   * expects to read: what is read could be what was typed or answered.
   */
  "typed-value-is-expected",
  /** A page had something to do on being left, and the engine kept it from doing it. What that was is not known: no verdict. */
  "leave-script-suppressed",
  "error-answer",
  "request-failed",
  /**
   * Every final reading showed another value than the expected one, and a page of the check had given up a
   * read of its own: what was shown may be what is shown without what was given up. Not a failure.
   */
  "read-given-up",
  /** The browser the check was to be carried out in could not be had. Nothing was asked of the application. */
  "browser-not-had",
  /** Something was sent for the check that the engine did not see or did not let go: what the application then held is not known. */
  "request-not-accounted",
  /**
   * Behind tickets: when the engine closed a page, a request of the page's that is not a read of its own script
   * (a write, a page, anything of a page, a request to another host) was still under way. The browser library
   * tells nothing more of a request of a page that is closed: what became of it is not known. Never a failure.
   */
  "request-open-at-close",
  "page-error",
  "time-ran-out",
  "engine-error",
  /**
   * Of a check carried out after an approved journey, in the browser that journey ran in: the journey did not do
   * every one of its steps in this run. The check was not carried out. Never a failure.
   */
  "journey-not-completed",
  /**
   * Of a check carried out after an approved journey: the journey did every step, but the browser it left is not
   * known to be at rest, its own final readings did not settle, what it sent is not all accounted for, or the
   * values it used could not all be held to test against this check's. What the application or the browser holds
   * is not known. The check was not carried out. Never a failure.
   */
  "journey-state-unknown",
] as const;
export type UnverifiedReason = (typeof UNVERIFIED_REASONS)[number];

export type FinalReading = {
  /** Milliseconds since the check began. */
  readonly afterMs: number;
  /** The number read, in plain decimal form; absent if the reading was not clean. */
  readonly value?: string;
  readonly problem?: UnverifiedReason;
};

export type CheckRecord = {
  readonly bindingId: string;
  readonly bindingSha256: string;
  readonly outcome: "verified" | "failed" | "unverified";
  /** Present exactly when the outcome is unverified. */
  readonly reason?: UnverifiedReason;
  /** For `binding-refused`: which rules, in the engine's own fixed sentences. */
  readonly refused?: readonly string[];
  /**
   * A final reading showed another value than the expected one. In an
   * unverified check this is "contradiction seen, preconditions not
   * established", and is not a failure.
   */
  readonly contradictionSeen: boolean;
  /** The expected value, in the one spelling of its unit. */
  readonly expected?: string;
  /**
   * The number the check's own observation showed at its final readings, as the engine's strict reading of
   * numbers gave it (`readStrictNumber`): in a verified check the expected value, in a failed one the other value
   * every final reading and the held reading showed. Present exactly when the outcome is verified or failed. It is
   * never page text, a label, a value seen in a condition, or anything a recording or a model gave.
   */
  readonly observedValue?: string;
  readonly finalReadings: readonly FinalReading[];
  readonly stepsDone: number;
  readonly writesCounted: number;
  /** How many reads a page asked for by its own script and gave up itself. They stop no check; they are told here. */
  readonly readsGivenUp: number;
  /** How many requests to the target the browser told the engine of, each step of an answer that sent it on counted. */
  readonly requestsSeen: number;
  /** When the last counted write was answered, in milliseconds since the check began. The settling time runs from here. */
  readonly lastWriteAfterMs?: number;
  readonly durationMs: number;
};

// ---- rules that need the criteria text -----------------------------------------

/**
 * What is wrong with a binding against the criteria text it is for. A binding
 * with any of these is refused, never repaired.
 *
 * `criteria` is the snapshot's text, whole and exactly as approved. The quote
 * is that text between the binding's offsets, on whole lines. An expected
 * value that comes from the quote is exactly one whole number as the engine's
 * own reader of quoted numbers finds it at its offsets, and is the number
 * written there. The comparison is equality: a quote that words a bound or a
 * negation is refused, since equality would read "at least 100" showing 150
 * as a failure. The lists of such words are English, so a quote that is
 * plainly in another language is refused too.
 */
export function criteriaProblems(binding: Binding | BindingV2, criteria: string): string[] {
  if (typeof criteria !== "string" || LONE_HALF.test(criteria)) return ["the criteria text is not well-formed text"];
  if (sha256Hex(criteria) !== binding.snapshotSha256) return ["the criteria text is not the revision the binding is for"];
  const { start, end } = binding.quote;
  if (end > criteria.length) return ["its quote lies outside the criteria text"];
  const problems: string[] = [];
  const quote = criteria.slice(start, end);

  // Whole lines: it begins where a line begins and ends where one ends, with nothing of a line left out. A line
  // ends at a line feed, or at a carriage return that a line feed follows.
  const endsLine = end === criteria.length || criteria[end] === "\n" || (criteria[end] === "\r" && criteria[end + 1] === "\n");
  if ((start > 0 && criteria[start - 1] !== "\n") || !endsLine || /[\r\n]$/.test(quote)) problems.push("its quote is not whole lines of the criteria text");
  if (quote.trim() === "") problems.push("its quote holds no text");
  // Characters that are not seen could part a word, or stand where a sign is read.
  if (UNSEEN.test(quote.replace(/[\t\n\r]/g, ""))) problems.push("its quote holds characters that are not seen");
  // Markup that stands for a character ("&ge;", "&nbsp;") is not read as that character here.
  if (/&(?:#[0-9a-z]+|[a-z][a-z0-9]*);/i.test(quote)) problems.push("its quote holds markup that stands for a character");

  // Whole sentences, as far as lines can tell: a quote that begins or ends in the middle of a sentence that runs
  // over several lines could leave out the words that make it a bound. The line before it ends a sentence or is
  // empty, or the quote begins an item of its own; the same at its end.
  const lines = criteria.split("\n").map((line) => line.replace(/\r$/, ""));
  const first = criteria.slice(0, start).split("\n").length - 1;
  const last = criteria.slice(0, end).split("\n").length - 1;
  // A full stop after an abbreviation does not end a sentence, and neither does a colon or a semicolon.
  const closes = endsSentence;
  const opens = beginsItem;
  if (first > 0 && !closes(lines[first - 1]!) && !opens(lines[first]!)) problems.push("its quote begins in the middle of a sentence");
  if (last < lines.length - 1 && !closes(lines[last]!) && !opens(lines[last + 1]!) && lines[last + 1]!.trim() !== "") problems.push("its quote ends in the middle of a sentence");

  // Equality only. The words are looked for in the quote as it reads: in one case, with one space wherever there
  // is space or a line break, without the marks of emphasis, and with every kind of apostrophe as one.
  const wording = (text: string): string[] => {
    const said = asRead(text);
    const found: string[] = [];
    if (NOT_EQUALITY.bound.test(said)) found.push("a bound");
    if (NOT_EQUALITY.negation.test(said)) found.push("a negation");
    if (NOT_EQUALITY.change.test(said)) found.push("a change, a rate or a condition");
    return found;
  };
  for (const kind of wording(quote)) problems.push(`its quote words ${kind}, and only equality with what is shown can be checked`);
  // What is said about the quote from above it counts as said in it: the heading it stands under, the line that
  // introduces the list it is an item of, and the header of the table it is a row of.
  const above: string[] = [];
  for (let at = first - 1; at >= 0; at--) {
    if (/^\s*#/.test(lines[at]!)) {
      above.push(lines[at]!);
      break;
    }
  }
  for (let at = first - 1; at >= 0 && lines[at]!.trim() !== ""; at--) {
    if (/:\s*$/.test(lines[at]!) || (/^\s*\|/.test(lines[first]!) && /^\s*\|/.test(lines[at]!))) above.push(lines[at]!);
  }
  if (above.some((line) => wording(line).length > 0)) problems.push("the heading, the introducing line or the table header above its quote words something other than an equality");
  // The words above are English. Letters of another alphabet, or with marks on them, say the quote may not be.
  if (/[^\u0000-\u007f]/u.test(quote.normalize("NFC").replace(/[^\p{L}\p{M}]|[\ufe0e\ufe0f]/gu, ""))) problems.push("its quote holds letters outside the English alphabet, and the words for bounds and negations are known in English only");

  const numbers = quotedNumbers(quote);
  const written = (span: { start: number; end: number; value: string }, what: string) => {
    const found = numbers.find((number) => number.start === span.start && number.end === span.end);
    if (!found) return void problems.push(`${what} is not at one whole number of the quote, as the engine reads numbers`);
    if (found.text.replaceAll(",", "") !== span.value) problems.push(`${what} is not the number written at its place in the quote`);
    // Its sign must be what the text says. The reader takes several marks for a minus, and takes none where
    // something stands between the minus and the digits: neither is certain enough to rest a check on.
    // What may stand between a sign and the digits, or after them: space, a currency sign, a currency code.
    const money = String.raw`(?:[\s\p{Sc}]|[A-Z]{1,3}\$|(?<![A-Za-z])[A-Z]{3}(?![A-Za-z]))*`;
    const before = quote.slice(0, span.start).replace(new RegExp(`${money}$`, "u"), "");
    const after = quote.slice(span.end).replace(new RegExp(`^${money}`, "u"), "");
    const signRead = found.text.startsWith("-") && quote[span.start] !== "-" && quote[span.start] !== "\u2212";
    // A dash that only marks an item of a list is not a sign: at the start of its line, with space after it and
    // then the number itself, on the quote's first line or after a line that ends a sentence. With a currency sign
    // between ("-$5"), or after a line that runs on into it, it may be a minus.
    const upTo = quote.slice(0, span.start);
    const marker = /(?:^|\n)([ \t]*-[ \t]+(?:\[[ xX]\][ \t]+)?)$/.exec(upTo);
    const lineBefore = marker ? upTo.slice(0, upTo.length - marker[1]!.length).replace(/\r?\n$/, "").split("\n").pop()! : "";
    const marksItem = marker !== null && (marker.index === 0 || closes(lineBefore.replace(/\r$/, "")));
    const signLeft = (DASH.test(before.slice(-1)) && !marksItem) || before.endsWith("(") || DASH.test(after.slice(0, 1)) || /^(?:cr|dr)(?![a-z])/i.test(after);
    if (signRead || signLeft) problems.push(`${what} has a sign that the text does not state plainly`);
  };
  written(binding.expected, "its expected value");
  for (const step of binding.steps) if (step.kind === "see" && step.expected.from === "quote") written(step.expected, "a condition's expected value");
  return problems;
}

/** Half of a pair with no other half: text that has no one spelling in bytes. */
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** Control and format characters, whatever plane they are in, and blanks that are not space. Asked of a text with tabs and line breaks taken out. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u034f\u115f\u1160\u2800\u3164]/u;
/** The same rule, for what holds text of a page as data (the page inventory): there such characters are taken out, not refused. */
export const UNSEEN_IN_TEXT = UNSEEN;
/** Every mark the reader of quoted numbers takes for a minus. */
const DASH = /[-\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u00ad\u2043\u058a~\u2026\u2192]/;

// ---- the browser's isolated world ----------------------------------------------

/**
 * Where a node is: the position of each ancestor among its siblings, from the
 * document down. Written once, as text, because it runs in two places: in the
 * selector engine below and through the browser's debugging interface.
 *
 * It ends. A form answers for a property with whatever field of its own bears
 * that name, so a page can make "the parent" of a form one of its fields, and
 * the way up then never arrives. Past a hundred thousand steps (a page that
 * deep is one the browser cannot draw: it was tried, and the browser gave up
 * the page at half that) nothing is given back and the asking fails: no place
 * is ever made up for a node. Whoever asked finds no element, as it would for
 * any other failure, and a check says nothing.
 */
const PATH_OF = `function pathOf(node) {
  const parts = [];
  let at = node;
  while (at) {
    if (parts.length >= 100000) throw new Error("no place");
    const parent = at.parentNode;
    if (parent) { parts.push(String(Array.prototype.indexOf.call(parent.childNodes, at))); at = parent; }
    else if (at.host) { parts.push("s"); at = at.host; }
    else break;
  }
  return parts.reverse().join("/");
}`;

/**
 * A selector engine in the browser's isolated world, which script of the page
 * cannot reach. `<engine>=is:<path>` keeps an element if it is the node at
 * that place in its document. It is how the element the browser library found
 * is tied to the same node as seen through the debugging interface.
 */
const ENGINE = "rpcheck";
const ENGINE_SOURCE = `({
  query(root, body) { return this.queryAll(root, body)[0]; },
  queryAll(root, body) {
    ${PATH_OF}
    return root instanceof Element && root.ownerDocument === document && body.startsWith("is:") && pathOf(root) === body.slice(3) ? [root] : [];
  }
})`;

let engineRegistered: Promise<void> | undefined;
/** Once in a process: the browser library keeps selector engines for every context made afterwards. */
function registerEngine(): Promise<void> {
  engineRegistered ??= selectors.register(ENGINE, ENGINE_SOURCE, { contentScript: true });
  // A registration that failed is tried again by the next check, not remembered.
  engineRegistered.catch(() => void (engineRegistered = undefined));
  return engineRegistered;
}

/** The smallest text the engine takes as legible, and the least opacity, with all ancestors. */
const LEGIBLE = { glyphHeightPx: 6, glyphWidthPx: 2, fontPx: 8, opacity: 0.9, mostLetters: 40 } as const;

/**
 * Finds a node of the main document by its place. Runs in an isolated world of
 * the engine's own making, on the document.
 */
const NODE_AT = `function (path) {
  let at = this;
  for (const part of path === "" ? [] : path.split("/")) {
    at = part === "s" ? at.shadowRoot : at.childNodes[Number(part)];
    if (!at) return null;
  }
  return at;
}`;

/**
 * What the engine needs to know of one element, asked of the element in an
 * isolated world of the engine's own making. Replacing `getComputedStyle`,
 * `getBoundingClientRect` or `innerText` in the page changes nothing here.
 *
 * `displayed` is false unless the element has a box, is visible, and nothing
 * about it or its ancestors (in the tree as drawn, slots included) makes what
 * it holds unseen: transparency, a filter, a mask, a clip. For a reading, the
 * same holds of every piece of text in it, and more: the text has a colour
 * that is not transparent, a size that can be read, no generated text beside
 * it and no override of the direction it is read in. `places` are where the
 * engine then asks the browser what is drawn on top: the centre of the box
 * and, for a reading, three places across every letter, each with the place
 * of the element that holds the letter.
 */
const FACTS_OF = `function (wantText) {
  ${PATH_OF}
  const out = { displayed: false, value: false, secret: false, text: "", places: [] };
  const el = this;
  if (!(el instanceof Element)) return out;
  const up = (node) => node.assignedSlot || node.parentElement || (node.parentNode && node.parentNode.host) || null;
  // A colour the engine cannot read the transparency of is taken as transparent.
  const alpha = (colour) => { const m = /^rgba?\\(([^)]*)\\)$/.exec(colour); if (!m) return 0; const parts = m[1].split(/[,\\/ ]+/).filter(Boolean); return parts.length > 3 ? parseFloat(parts[3]) : 1; };
  const unseen = (start) => {
    let opacity = 1;
    for (let at = start; at; at = up(at)) {
      const style = getComputedStyle(at);
      if (style.display === "none" || style.contentVisibility === "hidden") return true;
      if (style.filter !== "none" || style.clipPath !== "none" || style.mixBlendMode !== "normal") return true;
      if ((style.webkitBoxReflect || "none") !== "none") return true;
      if ((style.maskImage || style.webkitMaskImage || "none") !== "none") return true;
      opacity *= Number(style.opacity);
    }
    return !(opacity >= ${LEGIBLE.opacity});
  };
  const inView = (x, y) => x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
  const box = el.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return out;
  if (getComputedStyle(el).visibility !== "visible" || unseen(el)) return out;
  const centre = [box.left + box.width / 2, box.top + box.height / 2];
  if (!inView(centre[0], centre[1])) return out;
  out.places.push([centre[0], centre[1], null]);
  out.value = !el.closest("h1, h2, h3, h4, h5, h6, label, legend, caption, th, dt, summary, option, [role=heading]") && !el.closest("input, textarea, select, button, [contenteditable]");
  out.secret = el.matches(${JSON.stringify(SECRET_FIELDS)});
  if (wantText) {
    for (const part of [el, ...el.querySelectorAll("*")]) {
      for (const pseudo of ["::before", "::after"]) {
        const content = getComputedStyle(part, pseudo).content;
        if (content !== "none" && content !== "normal") return out;
      }
      // Nothing in it that draws something of its own beside the text: a field, a picture, a marker, a tree of its own.
      if (part !== el && part.matches("input, textarea, select, button, img, svg, canvas, video, audio, iframe, object, embed, meter, progress")) return out;
      if (getComputedStyle(part).display.includes("list-item") || part.shadowRoot) return out;
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let drawn = 0;
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.data.trim() === "") continue;
      const holder = node.parentElement;
      const style = getComputedStyle(holder);
      // Text that is not laid out, or is hidden as such, is not part of what is read either.
      let gone = style.visibility !== "visible";
      for (let at = holder; at && !gone; at = up(at)) gone = getComputedStyle(at).display === "none";
      if (gone) continue;
      if (unseen(holder)) return out;
      for (let at = holder; at; at = up(at)) {
        if (getComputedStyle(at).unicodeBidi.includes("override") || at.localName === "bdo") return out;
        // The colour of the text, of its first letter and of its first line, wherever a rule for them may sit.
        for (const pseudo of [null, "::first-letter", "::first-line"]) {
          if (pseudo === null && at !== holder) continue;
          const shown = getComputedStyle(at, pseudo);
          if (alpha(shown.color) < ${LEGIBLE.opacity} || alpha(shown.webkitTextFillColor || shown.color) < ${LEGIBLE.opacity}) return out;
        }
      }
      if ((style.webkitTextSecurity || "none") !== "none" || style.textShadow !== "none") return out;
      // Drawn at the size it is set in, or near it: text set large and scaled down to nothing is not legible.
      const scale = holder.offsetHeight > 0 ? holder.getBoundingClientRect().height / holder.offsetHeight : 1;
      if (!(scale >= 0.5) || !(parseFloat(style.fontSize) * scale >= ${LEGIBLE.fontPx})) return out;
      const where = pathOf(holder);
      // Letter by letter: each has one box, wide and high enough to be read, in the viewport, and to the right of
      // the one before it or on a line below. Text drawn in another sequence than it is written is not what is read.
      for (let index = 0; index < node.data.length; index++) {
        if (/\\s/.test(node.data[index])) continue;
        if (++drawn > ${LEGIBLE.mostLetters}) return out;
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rects = range.getClientRects();
        if (rects.length !== 1) return out;
        const rect = rects[0];
        if (!(rect.width >= ${LEGIBLE.glyphWidthPx} && rect.height >= ${LEGIBLE.glyphHeightPx})) return out;
        if (!inView(rect.left, rect.top) || !inView(rect.right, rect.bottom)) return out;
        if (last) {
          const sameLine = Math.abs(rect.top - last.top) < Math.min(rect.height, last.height) / 2;
          if (sameLine ? rect.left < last.right - 1 : rect.top < last.bottom - 1) return out;
        }
        last = rect;
        // At three places across the letter, what is found must be the text's own element: nothing over any part of it.
        for (const part of [0.25, 0.5, 0.75]) out.places.push([rect.left + rect.width * part, rect.top + rect.height / 2, where]);
      }
    }
    if (drawn === 0) return out;
    out.text = el.innerText;
  }
  out.displayed = true;
  return out;
}`;

/** Where the element is that a found node is, or is the text of. */
const HOLDER_PATH = `function () {
  ${PATH_OF}
  const node = this.nodeType === 3 ? this.parentNode : this;
  return node && node.ownerDocument === document ? pathOf(node) : null;
}`;

/**
 * Whether a node the browser found at a place is the element or lies inside it, shadow trees included. As far up as
 * `PATH_OF` goes and no further: a form can answer for its parent with one of its own fields, and the way up then
 * never ends. Not found by then, it does not hold.
 */
const HOLDS = `function (hit) {
  let steps = 0;
  for (let at = hit; at; at = at.parentNode || at.host || null) {
    if (at === this) return true;
    if (++steps >= 100000) return false;
  }
  return false;
}`;

// ---- carrying a check out ------------------------------------------------------

/** Limits of the engine's own, which are not the application's settling time. They only ever end a check as unverified. */
export const CHECK_LIMITS = {
  /**
   * The longest number, as spelled, that a verdict may stand on: the longest a signed result carries as the value
   * observed (the result format takes its limit from this one). A page that shows a longer one in the approved
   * place shows no number the engine counts: that check is unverified (reading-not-a-number), and the run goes on.
   */
  longestNumber: 64,
  /** One action of the browser. */
  actionMs: 10_000,
  /** How long a page must have no request in flight to be at rest. */
  quietMs: 300,
  /** How long a page is given to come to rest. */
  restMs: 10_000,
  /** Between two tries of a `see` after a write. */
  retryMs: 500,
  /**
   * Format version 2: how long a page that sends reads of its own by itself is given, once its reading has been
   * made, for the read under way or the next one to be answered, so that it is not closed in the middle of one.
   * Nothing is read in this time, and no reading is later for it.
   */
  answeredMs: 1_500,
  /** Format version 2: between the beginnings of two samples of a value, unless a sample takes longer than this itself. */
  sampleMs: 100,
  /** Format version 2: the moment before the last sample of a reading over which every sample must be the same number. */
  stableMs: 400,
  /**
   * Format version 2: the longest the engine may go without having read the value, over the moment a reading
   * rests on and through a hold. A page can keep the browser busy, and then the engine cannot read: a reading
   * with such a stretch in its moment is not clean, and a hold with one gives no verdict. What a page shows for
   * less than this between two reads is not seen.
   */
  slowMs: 300,
  /** The fixture call, and the size of its answer. */
  fixtureMs: 15_000,
  fixtureAnswerBytes: 65_536,
  fixtureValueLength: 500,
  /** How long the browser is given to switch a page's script off before the page is closed. */
  leaveMs: 2_000,
  /** After a page is left with its script on, how long what it sent on being left is given to be told of. */
  leftMs: 250,
  /**
   * Before the engine closes a page behind tickets: how long the page is given to finish loading, and how long it
   * is then left once it has, whenever in the first that was (see `settled`). A page that has not finished loading
   * in the first is closed as it is.
   */
  loadingMs: 2_000,
  loadedMs: 250,
  /** How long a request that comes again on a used ticket is waited for to be told of by the browser as one that follows from the first. */
  followedMs: 1_000,
  /** Past the check's own limit, how long the browser is given before the check is given up and its context closed. */
  graceMs: 5_000,
} as const;

export type CheckOptions = {
  /** The browser, or how to get one. Asked for only once the binding has been found sound, and before anything is asked of the application. */
  readonly browser: Browser | (() => Promise<Browser>);
  /**
   * How a request to the target that the engine lets go is told, outside the browser, from one it did not let
   * go. The engine puts `mark()`, a full stop and a ticket of its own making, a new one for every request it
   * lets go, into `header`. What reads it forwards a ticket once. When the browser is sent on by an answer it
   * sends the next request with the same header: `followed` is handed the engine's answer to "is this a request
   * you have seen follow from the one you let go on this ticket?", which is yes once for each such request seen.
   *
   * Given only by what has a browser whose every way out is something that forwards a ticket once and refuses
   * all else: with this, the runner leaves pages with their script on and does not let go a write nobody
   * approved, and both rest on nothing reaching the application that bears no ticket.
   */
  readonly released?: { readonly header: string; mark(): string; followed(seen: (asked: { ticket: string; method: string; origin: string; target: string }) => Promise<boolean>): void };
  /** The target's address. Only its origin is used: a binding's paths are paths of the origin. */
  readonly baseUrl: string;
  readonly runId: string;
  /**
   * A binding of format version 1 or 2. One of version 2 is carried out with its approved drawing time in
   * every reading. A remote run hands this the bindings of its signed sets, one by one (binding-v2.ts says what such a set has stood).
   */
  readonly binding: Binding | BindingV2;
  /** The text of the criteria snapshot the binding is for, whole and exactly as approved. */
  readonly criteria: string;
  /** The whole check may take this long. Default: a time worked out from the binding. */
  readonly limitMs?: number;
  /**
   * FOR THE PAGE INVENTORY AFTER AN APPROVED JOURNEY, and for nothing else (the part that gives this file a browser
   * that can reach nothing but the target gives it, for the one check a remote run is told to take an inventory after). Asked only when the check's record is final, its time
   * limit is over and done with, and its journey ran to its end: every step done, and the check verified or failed;
   * and no page of the journey was closed with something of its still under way (`Watch.left`).
   * It is handed that record, and a way to open pages in the browser context the journey ran in (its cookies and
   * storage), each held to what `lookAtPage` holds a page to; the context itself is never handed out. Only behind
   * tickets (`released`): without them it is never asked. The context is closed when it is done.
   *
   * WHY THE CHECK IS THE SAME WITH IT: nothing of the check is done differently. The one difference is where its
   * context is closed: after this, and not before the record is made. By then every page of the check is closed and
   * everything it sent is accounted for, so closing the context could change nothing the record is made of (a round
   * trip to the browser stands in for the closing before the last reads, so that what it was still telling is told
   * first). What this does in the context (and what it throws) reaches neither the record, which is already made,
   * nor the check's time, which is no longer kept. (What the browser sends while it is under way is for the part
   * that gives this file its browser to hold against the check.)
   *
   * Each page it opens is handed, besides what `lookAtPage` hands a page, a test of whether a text holds a value the
   * journey used (`PageLooked.journeyValueIn`): never the values. Where the values cannot all be held against a
   * page's text (journey-values.ts), it is handed no way to open a page at all, but why: a value longer than the
   * longest such a test holds (`journey-value-too-long`), or a fixture's answer with more values in it, or deeper,
   * than are taken from one (`journey-values-too-many`).
   */
  readonly afterJourney?: (record: CheckRecord, lookHere: (<T>(path: string, limitMs: number, look: (page: PageLooked) => Promise<T>) => ReturnType<typeof lookAtPage<T>>) | { readonly notHeld: "journey-value-too-long" | "journey-values-too-many" }) => Promise<void>;
  /**
   * FOR THE ONE CHECK CARRIED OUT AFTER THIS CHECK'S JOURNEY (a "read": a binding of format version 2 whose `after`
   * names this binding at its hash), and for nothing else. Given by the part that gives this file a browser that
   * can reach nothing but the target, for a journey a read of its set names; acted on only behind tickets
   * (`released`), and never with `afterJourney`. The design is docs/design/READ-AFTER-JOURNEY.md, sections c and d.
   *
   * The journey is carried out by the same code as without it, and its record is made first: its steps, readings,
   * outcome and reason are those it has without a read. One thing differs: its context is kept after its record,
   * with a round trip to the browser in place of the closing. Then, when its own time is over and done with:
   *   - `limitMs` is asked first: how long the read itself may take. Nothing (undefined, or no time): the read is
   *     not started and has no record, and nothing is waited for.
   *   - The read is held to every rule a check is held to, and to the rules of a read and its journey (asked again
   *     here); one that breaks one is refused, as any check.
   *   - The gate, asked in this sequence, none of it asking what the journey expected: (1) every step of the
   *     journey done; (2) the browser it left known to be at rest: the closing checks, run again under a limit of
   *     their own where the journey did not already pass them; (3) its scheduled final readings settled: the last
   *     two found a value, the same one, and it was drawn in time; (4) `countsAtRest`, the caller's: what was
   *     counted of the browser's requests came to rest and accounts for the journey; (5) no value the journey
   *     used (its fixture's answer, what it typed) is one the read expects to read. The first that does not hold
   *     is the read's reason.
   *   - Then the read is carried out in the journey's context, with a watch of its own made after the journey's,
   *     and is held to the journey's evidence rules too. It never closes the context: only its own pages.
   * Its record, whatever it came to, is handed to `recorded`, once, before this returns the journey's.
   */
  readonly readAfter?: {
    readonly binding: Binding | BindingV2;
    readonly limitMs: () => number | undefined;
    readonly countsAtRest: (journey: CheckRecord) => Promise<boolean>;
    readonly recorded: (read: CheckRecord) => void;
  };
};

/**
 * The context of an approved journey, handed by the gate to the check carried out after it, with what of the
 * journey that check is held to as well: whether a request of the journey's to another host was blocked, and how
 * many reads its pages gave up. Never handed out of this file.
 */
type JourneyOpened = { readonly context: BrowserContext; readonly blockedOtherHost: boolean; readonly readsGivenUp: number };
/** What the check carried out after a journey is handed in place of a browser: the journey, and the gate. */
type InJourney = { readonly journey: BindingV2 | undefined; readonly gate: (read: BindingV2) => Promise<JourneyOpened | UnverifiedReason> };

/** Ends a check as unverified. Thrown inside, never out of `carryOutCheck`. */
class Stop extends Error {
  constructor(readonly reason: UnverifiedReason) {
    super(reason);
  }
}

/** Time that only goes forward: a clock that is set while a check runs neither shortens nor lengthens what it waits. */
const now = () => performance.now();
/** Waits until a moment has come. A timer may ring a little early: this does not return before the moment. */
async function sleepUntil(moment: number): Promise<void> {
  while (now() < moment) await sleep(Math.max(1, moment - now()));
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** The key the engine puts into a fixture's body: its own for the run and the exact binding. */
export const fixtureKey = (runId: string, binding: Binding | BindingV2) => `rp-${sha256Hex(`${runId}\n${hashOf(binding)}`).slice(0, 24)}`;

/** Whether a binding says it is of format version 2. What says so is held to the whole shape of that version before it is carried out. */
const second = (binding: Binding | BindingV2): binding is BindingV2 => (binding as { formatVersion?: unknown }).formatVersion === 2;
/** A binding's hash, by its own version's rule: every field of a version 2 binding is in it. */
const hashOf = (binding: Binding | BindingV2): string => (second(binding) ? bindingV2Sha256(binding) : bindingSha256(binding));
/** Why a check carried out after an approved journey is refused by this runner, whatever else it is. Fixed words. */
const CARRIED_OUT_ONLY_AFTER_ITS_JOURNEY = "it is carried out only after its journey, in its browser";
/** Why a check handed to be carried out in a journey's context is refused when it is not one after that journey. Fixed words. */
const NOT_AFTER_THIS_JOURNEY = "it is not carried out after the journey whose browser it was handed";

/** How long a check may take if the caller sets no limit: its steps and readings at the engine's limits, and the approved settling time. */
export function defaultLimitMs(binding: Binding | BindingV2): number {
  const pages = binding.steps.length + binding.settling.readings;
  const plain = 30_000 + pages * 20_000 + binding.settling.within * 3_000;
  if (!second(binding)) return plain;
  // Version 2: every reading takes its drawing time. A `see` is tried for as long as the settling time, and a try
  // that has begun is finished; the held reading stays for the drawing time and the settling time, and may wait
  // out the settling time after the last write besides.
  const sees = binding.steps.filter((step) => step.kind === "see").length;
  const draw = binding.drawing.within * 1_000;
  const settle = binding.settling.within * 1_000;
  return plain + sees * (settle + 2 * draw) + binding.settling.readings * draw + 2 * (draw + settle);
}

/**
 * Carries out one approved check and says how it ended. Never throws for
 * anything the application or the binding does: every such thing is an
 * outcome. The outcome is `verified` or `failed` only by the rules of the
 * design; everything else is `unverified` with one reason.
 */
export async function carryOutCheck(options: CheckOptions): Promise<CheckRecord> {
  return carriedOut(options, undefined);
}

/**
 * `carryOutCheck`; or, with `inJourney`, the one check carried out after an approved journey (`readAfter`), in the
 * context that journey ran in, and nowhere else. Such a check is held to every rule `carryOutCheck` holds a check
 * to, but for these: it asks for no browser and makes no context (it is handed the journey's by the gate, or it is
 * not carried out at all, with the gate's reason); it has no setup; its own time starts when the gate has let it
 * through; it is held to the journey's evidence too (a request of the journey's to another host blocked, a read a
 * page of the journey gave up); and it never closes the context, only its own pages.
 */
async function carriedOut(options: CheckOptions, inJourney: InJourney | undefined): Promise<CheckRecord> {
  const began = now();
  /**
   * A journey that ends before its browser is asked for: the check after it, where one is handed, is held to the
   * gate as after any other journey (it did none of its steps), and is never carried out.
   */
  const early = async (made: CheckRecord, journey?: BindingV2): Promise<CheckRecord> => {
    await readAfterJourney(options, inJourney, { binding: journey, made, givenUp: false, closedAtRest: false, holdStarted: false });
    return made;
  };
  // The shape first, by the version the binding says it is of: nothing reads a field of what is not whole. What
  // says it is of any other version, or of none, is of neither.
  let shaped: { success: true; data: Binding | BindingV2 } | { success: false } | undefined;
  let version: unknown;
  let idOf = "";
  try {
    const handed: unknown = options.binding;
    version = typeof handed === "object" && handed !== null ? (handed as { formatVersion?: unknown }).formatVersion : undefined;
    shaped = version === 2 ? BindingV2.safeParse(handed) : version === 1 ? Binding.safeParse(handed) : undefined;
    // An id is put into the record of what is refused only if it is one by the rule for ids: a record holds no free text.
    const id = shaped?.success ? shaped.data.id : Binding.shape.id.safeParse((handed as { id?: unknown } | null)?.id);
    idOf = typeof id === "string" ? id : id.success ? id.data : "";
  } catch {
    // What cannot even be read (a field that throws on being asked for) is not a binding.
    shaped = undefined;
  }
  if (!shaped?.success) {
    return early({
      bindingId: idOf,
      bindingSha256: "",
      outcome: "unverified",
      reason: "binding-refused",
      refused: [version === 2 ? "it is not a binding of format version 2" : version === 1 ? "it is not a binding of format version 1" : "it is not a binding of a format version this engine carries out"],
      contradictionSeen: false,
      finalReadings: [],
      stepsDone: 0,
      writesCounted: 0,
      requestsSeen: 0,
      readsGivenUp: 0,
      durationMs: Math.round(now() - began),
    });
  }
  // Version 1 is known, and is not carried out: nothing of it is sent to the application. It is a binding of
  // the run all the same, with this record, so that a run that holds one cannot come to "every check verified".
  if (version === 1) {
    const one = shaped.data as Binding;
    return early({
      bindingId: one.id,
      bindingSha256: bindingSha256(one),
      outcome: "unverified",
      reason: "version-1-not-carried-out",
      contradictionSeen: false,
      finalReadings: [],
      stepsDone: 0,
      writesCounted: 0,
      requestsSeen: 0,
      readsGivenUp: 0,
      durationMs: Math.round(now() - began),
    });
  }
  const given: Binding | BindingV2 = shaped.data;
  // The fields both versions have, read as those of version 1: what is of version 2 alone is read from `given`.
  const binding = given as Binding;
  const base = {
    bindingId: binding.id,
    bindingSha256: hashOf(given),
  };
  const record = (rest: Pick<CheckRecord, "outcome" | "reason" | "refused" | "contradictionSeen" | "expected" | "observedValue" | "finalReadings" | "stepsDone" | "writesCounted" | "requestsSeen" | "readsGivenUp" | "lastWriteAfterMs">): CheckRecord => ({ ...base, ...rest, durationMs: Math.round(now() - began) });
  const nothing = { contradictionSeen: false, finalReadings: [], stepsDone: 0, writesCounted: 0, requestsSeen: 0, readsGivenUp: 0 } as const;
  /** This binding as the journey a check after it is held to, where it is of version 2. */
  const asJourney = second(given) ? given : undefined;

  // Against the criteria text first: a binding for another text is not looked at further.
  const againstText = typeof options.criteria === "string" ? criteriaProblems(binding, options.criteria) : ["no criteria text was given"];
  const refused = [...againstText, ...checkProblems(binding)];
  if (second(given)) {
    // Version 2: its own rules, and that the text shown to the approver is the text this engine renders for the
    // binding and the criteria. Nothing of version 2 is carried out on less.
    for (const problem of FORMAT_2.problems(given, typeof options.criteria === "string" ? options.criteria : undefined)) if (!refused.includes(problem)) refused.push(problem);
    if (inJourney === undefined) {
      // A check that is carried out only after an approved journey, in the browser that journey ran in (its field
      // `after`), is never carried out by itself or in a new browser: handed here without its journey's context,
      // it is refused, whatever else it is, before the browser is asked for. So nothing of it reaches the
      // application: no fixture is called, no context is made, no request is sent. (It is carried out only as
      // `readAfter` of its journey, below.)
      if (given.after !== undefined) refused.push(CARRIED_OUT_ONLY_AFTER_ITS_JOURNEY);
    } else {
      // Handed in a journey's context: it is a check after that very journey, by its id and hash, and stands with
      // it by the rules of a read and its journey (the rules of their set, asked again of the two of them here).
      const setRules = FORMAT_2.setProblems;
      const ofThePair = given.after === undefined || inJourney.journey === undefined || setRules === undefined ? [NOT_AFTER_THIS_JOURNEY] : setRules([inJourney.journey, given]);
      for (const problem of ofThePair) if (!refused.includes(problem)) refused.push(problem);
    }
  }
  if (refused.length > 0) return early(record({ outcome: "unverified", reason: "binding-refused", refused, ...nothing }), asJourney);
  /** Version 2: how long a page is given, after its load, to show its value. Version 1 has none. */
  const drawMs = second(given) ? given.drawing.within * 1_000 : undefined;
  const expected = expectedInUnit(binding.expected.value, binding.observation.unit)!;

  let origin: string;
  try {
    const url = new URL(options.baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("not a web address");
    origin = url.origin;
  } catch {
    return early(record({ outcome: "unverified", reason: "setup-failed", expected, ...nothing }), asJourney);
  }

  // A check carried out after a journey: the gate. Where it does not let the check through, the check is not
  // carried out, and its record says why; where it does, the check is handed the journey's context, and its own
  // time starts now.
  let opened: JourneyOpened | undefined;
  if (inJourney !== undefined) {
    const gate = second(given) ? await inJourney.gate(given).catch((): UnverifiedReason => "journey-state-unknown") : "journey-state-unknown";
    if (typeof gate === "string") return record({ outcome: "unverified", reason: gate, expected, ...nothing });
    opened = gate;
  }
  const deadline = (opened === undefined ? began : now()) + (options.limitMs ?? defaultLimitMs(given));
  let givenUp = false;
  const inTime = () => {
    // A check that has been given up does nothing more to the application.
    if (givenUp || now() >= deadline) throw new Stop("time-ran-out");
  };

  // What the check has come to so far. Kept outside the try so that a stop can report it.
  const progress: { stepsDone: number; writesCounted: number; requestsSeen: number; readsGivenUp: number; lastWriteAfterMs?: number; contradictionSeen: boolean; finalReadings: FinalReading[] } = { stepsDone: 0, writesCounted: 0, requestsSeen: 0, readsGivenUp: 0, contradictionSeen: false, finalReadings: [] };
  let context: BrowserContext | undefined;
  let watching: Watch | undefined;
  /**
   * The values the journey used, as they were answered or typed: every value of its fixture's answer, and every
   * text it typed. Held here for the page inventory after the journey alone, which is handed a test of whether a
   * text holds one of them (yes or no) and never the values: nothing that writes or hands anything back is given
   * them. `journeyValuesAll` is false if the fixture's answer held more of them than are taken from one.
   */
  const journeyValues = new Set<string>();
  let journeyValuesAll = true;
  /**
   * Whether the closing checks passed in the body: every page closed as the engine closes its own, everything sent
   * accounted for, a round trip to the browser, nothing in flight, nothing gone wrong, no leave script kept from
   * running. Asked by the gate of a check after this journey, which runs them again where they did not pass here.
   */
  let closedAtRest = false;
  /**
   * Whether the hold after the final readings was started. A hold that stops before it has read twice (its first
   * reading finds no value, or the page stops it) leaves no reading of its own in the record, only its reason; the
   * gate of a check after this journey asks this, so that such a hold is not taken for a settled one.
   */
  let holdStarted = false;
  const body = async (): Promise<CheckRecord> => {
  try {
    // A language or a time zone that is not one: found before anything is asked of the application.
    try {
      Intl.getCanonicalLocales(binding.locale);
      new Intl.DateTimeFormat("en", { timeZone: binding.timezone });
    } catch {
      throw new Stop("setup-failed");
    }
    let fixtureAnswer: Record<string, unknown> | undefined;
    if (opened === undefined) {
      // 0. The browser, if it is still to be had. Without it nothing is asked of the application, the setup included.
      let browser: Browser;
      try {
        browser = typeof options.browser === "function" ? await options.browser() : options.browser;
      } catch {
        throw new Stop("browser-not-had");
      }
      inTime();
      // 1. Setup. The fixture call is made from here, outside any browser context: nothing it sets is carried into one.
      if (binding.setup.kind === "fixture") fixtureAnswer = await callFixture(origin, binding.setup, fixtureKey(options.runId, given), deadline);
      const answered = valuesOf(fixtureAnswer);
      if (answered === undefined) journeyValuesAll = false;
      else for (const value of answered) journeyValues.add(value);

      // 2. A browser context with nothing stored, set as the approver saw the application.
      await registerEngine();
      try {
        context = await browser.newContext({ locale: binding.locale, timezoneId: binding.timezone, serviceWorkers: "block", viewport: { width: 1280, height: 720 } });
      } catch {
        throw new Stop("setup-failed");
      }
      if (givenUp) {
        // Given up while the browser was still making the context: it is closed here, since nobody else will.
        await context.close().catch(() => {});
        context = undefined;
        throw new Stop("time-ran-out");
      }
    } else {
      // After a journey: no browser is asked for, and there is no setup. The context is the journey's, as the
      // journey left it, and is never closed here. (Its setup was refused above unless it is a new browser's, which
      // it is not here: it is the journey's, as the approver was shown.)
      inTime();
      context = opened.context;
    }
    const watch = await watchRequests(context, origin, binding, options.released, () => void (progress.requestsSeen += 1), () => void (progress.readsGivenUp += 1));
    watching = watch;

    /** Stops the check if anything has gone wrong anywhere in it so far. */
    const sound = () => {
      if (watch.wrong !== undefined) throw new Stop(watch.wrong);
      inTime();
    };

    // 3. The steps, in sequence, and nothing else.
    let current: Page | undefined;
    let lastWriteAt: number | undefined;
    const firstStepAt = now();
    for (const step of binding.steps) {
      sound();
      if (step.kind === "open") {
        if (current) await closeByEngine(watch, current);
        current = await openPage(context, watch, origin, step.path, deadline);
      } else if (step.kind === "fill") {
        const page = await pageAt(current, origin, step.path);
        const { facts, bound } = await displayed(page, watch, step.locator, deadline, false, true);
        const pagesAtFill = context.pages().length;
        const windowsAtFill = windowsOf(page);
        try {
          let text: string;
          const literal = step.value.from === "literal";
          if (step.value.from === "literal") {
            // No credentials in a binding: a secret is never written out to be signed and shown.
            if (facts.secret) throw new Stop("secret-field-literal");
            text = step.value.text;
          } else {
            text = fixtureValue(fixtureAnswer, step.value.field);
            // The same rule as for a literal, for a value only known now.
            const typed = text;
            const expectedOnes = [[binding.expected.value, expected] as const, ...binding.steps.flatMap((other) => (other.kind === "see" ? [[other.expected.value, expectedInUnit(other.expected.value, other.reading.unit)] as const] : []))];
            if (expectedOnes.some(([value, spelled]) => holdsValue(typed, value, spelled, "made"))) throw new Stop("typed-value-is-expected");
          }
          journeyValues.add(text);
          await pageAt(page, origin, step.path);
          // Typed into the very field that was looked at, in the document it was looked at in, and nowhere else:
          // if that document is gone, nothing is typed.
          const done = await bound!.act(TYPE_INTO, text, literal ? SECRET_FIELDS : null);
          if (done !== "done") throw new Stop(done === "gone" ? "address-not-bound" : done === "secret" ? "secret-field-literal" : "step-not-done");
        } finally {
          await bound!.release();
        }
        await atRest(page, watch, deadline);
        // Typing takes a page nowhere: one that has gone elsewhere, or is another document, as it was typed into is not the bound page.
        await pageAt(page, origin, step.path);
        // Nor does typing open another page.
        if (context.pages().length !== pagesAtFill || windowsOf(page) !== windowsAtFill) throw new Stop("address-not-bound");
      } else if (step.kind === "act") {
        const page = await pageAt(current, origin, step.path);
        const { bound } = await displayed(page, watch, step.locator, deadline, false, true);
        const window = watch.openWindow(page);
        const since = writesTold(page);
        // Who else could send into this page: its frames, and the other pages of the context.
        // Asked when the act begins, and counted again when it is over: a frame or a page made as the engine
        // presses, and taken away again, has been there all the same.
        const others = othersOf(page);
        const alone = page.frames().length === 1 && context.pages().length === 1;
        const pagesBefore = context.pages().length;
        const windows = windowsOf(page);
        try {
          await pageAt(page, origin, step.path);
          // Acted on the very element that was looked at, in the document it was looked at in.
          const done = await bound!.act(ACT_ON);
          if (done !== "done") throw new Stop(done === "gone" ? "address-not-bound" : "step-not-done");
        } finally {
          await bound!.release();
        }
        await atRest(page, watch, deadline);
        const written = watch.closeWindow(window);
        if (step.expects.write === "none") {
          if (written.length > 0) throw new Stop("write-not-as-expected");
          // An act that sends nothing takes the page nowhere either: it is still the page that was opened, and it
          // has opened no other.
          await pageAt(page, origin, step.path);
          if (context.pages().length !== pagesBefore || windowsOf(page) !== windows) throw new Stop("address-not-bound");
        } else {
          const { method, path } = step.expects;
          if (written.length !== 1 || written[0]!.method !== method || written[0]!.path !== path || written[0]!.status === undefined || written[0]!.status >= 400) throw new Stop("write-not-as-expected");
          // The write came from the page the engine opened, at its bound address: by what the browser says of the request.
          await (page as OpenedPage)[NAVIGATIONS]!.told().catch(() => {});
          if (!writeAttributed(page, since, origin, step.path, { method, path }, binding.background, alone && othersOf(page) === others && context.pages().length === pagesBefore)) throw new Stop("write-not-attributed");
          progress.writesCounted += 1;
          lastWriteAt = written[0]!.answeredAt ?? now();
          progress.lastWriteAfterMs = Math.ceil(lastWriteAt - began);
          // The settling time is counted from the moment the record gives, so that the record shows all of it.
          lastWriteAt = began + progress.lastWriteAfterMs;
          // After a write the page may have gone anywhere on the target: it is not worked in again.
          await closeByEngine(watch, page);
          current = undefined;
        }
      } else {
        // A reading is always made on a page the engine has just opened, with nothing done in it.
        if (current) await closeByEngine(watch, current);
        current = undefined;
        const want = expectedInUnit(step.expected.value, step.reading.unit)!;
        for (;;) {
          sound();
          let problem: UnverifiedReason | undefined;
          let value: string | undefined;
          try {
            value = await readOnce(context, watch, origin, step.reading, deadline, drawMs, want);
          } catch (stop) {
            if (!(stop instanceof Stop)) throw stop;
            problem = stop.reason;
          }
          sound();
          if (value === want) break;
          // After a write the application may take the approved time to show it. Before any write, there is nothing to wait for.
          const until = lastWriteAt === undefined ? 0 : lastWriteAt + binding.settling.within * 1_000;
          const waitable = problem === undefined || problem === "element-missing" || problem === "element-not-displayed" || problem === "reading-not-a-number" || problem === "not-drawn-in-time" || problem === "sampled-too-seldom";
          if (!waitable) throw new Stop(problem!);
          if (now() >= until) throw new Stop(problem ?? "condition-not-met");
          await sleep(Math.min(CHECK_LIMITS.retryMs, until - now(), deadline - now()));
        }
      }
      progress.stepsDone += 1;
    }
    sound();
    if (current) await closeByEngine(watch, current);

    // 4. The final readings: the first at once, the last not before the approved time has passed since the last
    // write (in a check with no write, since its first step), the others spread between.
    const count = binding.settling.readings;
    const from = now();
    const to = Math.max(from, (lastWriteAt ?? firstStepAt) + binding.settling.within * 1_000);
    let unclean: UnverifiedReason | undefined;
    for (let index = 0; index < count; index++) {
      const due = from + ((to - from) * index) / (count - 1);
      if (due > deadline) throw new Stop("time-ran-out");
      await sleepUntil(due);
      sound();
      const afterMs = Math.floor(now() - began);
      try {
        const value = await readOnce(context, watch, origin, binding.observation, deadline, drawMs, expected);
        progress.finalReadings.push({ afterMs, value });
        if (value !== expected) progress.contradictionSeen = true;
      } catch (stop) {
        if (!(stop instanceof Stop)) throw stop;
        progress.finalReadings.push({ afterMs, problem: stop.reason });
        unclean ??= stop.reason;
      }
      sound();
    }
    // Every final reading clean, or the check says nothing.
    if (unclean !== undefined) throw new Stop(unclean);

    const values = progress.finalReadings.map((reading) => reading.value!);
    // Verified: from some reading on, through the last, the expected value, at least twice.
    let tail = 0;
    while (tail < values.length && values[values.length - 1 - tail] === expected) tail += 1;
    const verified = tail >= 2;
    // Failed: every reading, from the first to the last after the whole approved time, the same other value.
    const contradicted = !verified && values.every((value) => value === values[0]) && values[0] !== expected;
    // The one value a verdict stands on: the expected one, or the other one every reading showed.
    const stood = verified ? expected : values[0]!;
    // A number longer than a result may carry is none the engine counts: the check says nothing (never errors the run).
    // (None can be read: a reading of more than LEGIBLE.mostLetters letters is not displayed. This holds if that changes.)
    if (stood.length > CHECK_LIMITS.longestNumber) throw new Stop("reading-not-a-number");
    // What the page showed may be the engine's own doing, if the engine kept the page from another host. After a
    // journey, a page of the journey's too: the rule a single check is held to, over everything in its context.
    if (contradicted && (watch.blockedOtherHost || opened?.blockedOtherHost === true)) throw new Stop("other-host-blocked");
    if (verified || contradicted) {
      // And it may be what a page shows before it has drawn its value, or before it corrects it. One more reading
      // is held on its page for the whole approved time: a verdict is the same value there at the start and the end.
      const afterMs = Math.floor(now() - began);
      const settleMs = binding.settling.within * 1_000;
      holdStarted = true;
      const held: [string, string | UnverifiedReason] =
        drawMs === undefined
          ? await readHeld(context, watch, origin, binding.observation, settleMs, deadline)
          : await readHeldDrawn(context, watch, origin, binding.observation, drawMs, settleMs, lastWriteAt, deadline, expected);
      const endMs = Math.floor(now() - began);
      // In the hold of version 2 a sample that found no number ends it: recorded with what it found instead, and as no value.
      const other = (UNVERIFIED_REASONS as readonly string[]).includes(held[1]);
      progress.finalReadings.push({ afterMs, value: held[0] }, other ? { afterMs: endMs, problem: held[1] as UnverifiedReason } : { afterMs: endMs, value: held[1] });
      if (held[0] !== expected || (!other && held[1] !== expected)) progress.contradictionSeen = true;
      if (held[0] !== stood || held[1] !== stood) throw new Stop("final-readings-disagree");
    }
    // After a journey, not before every write a page was kept from sending is over (see `heldOver`): a page closed
    // while one is not could have it let go without the engine's mark, and the journey would lose its verdict for it.
    if (opened !== undefined) await heldOver(watch, deadline + CHECK_LIMITS.graceMs);
    // Every page still open, one the application opened itself included, is closed as the engine closes its own:
    // a window a page opens while the others are being closed included (see `closeEveryPage`).
    if (!(await closeEveryPage(watch, context, deadline))) throw new Stop("page-not-at-rest");
    // Nothing is open now, so nothing new is sent. What was sent and is not yet accounted for (a request that
    // failed a moment ago, whose reason is still being found out) is waited for: no verdict is given over it.
    await allAccounted(watch, deadline);
    sound();
    // With a page inventory, or a check, to be taken after this journey, the context is kept for it, and closed once
    // that is over (below). It has no page and nothing in flight here: closing it now would change nothing that
    // follows. A check carried out after a journey never closes the journey's context.
    if (options.afterJourney === undefined && options.readAfter === undefined && opened === undefined) {
      await context.close();
      context = undefined;
    } else {
      // The closing is a round trip to the browser: what it was still telling of the check's pages is told before
      // the closing is answered, and so before what is read below. Without the closing, a round trip of another
      // kind, asking nothing of the application (the cookies for an address that can be none), does the same.
      await context.cookies("http://round-trip.invalid/").catch(() => {});
    }
    if (watch.inFlight.size > 0 || (context !== undefined && context.pages().length > 0)) throw new Stop("page-not-at-rest");
    if (watch.wrong !== undefined) throw new Stop(watch.wrong);
    // The engine kept a page from what it had registered to do on being left. Whatever that was, it was not done.
    if (watch.leaveSuppressed) throw new Stop("leave-script-suppressed");
    // The closing checks have passed: the browser is at rest. (The gate of a check after this journey asks this.)
    closedAtRest = true;
    // What the observation showed is reported with a verdict and only with one: the value it stands on, read at
    // every final reading and held through the hold.
    if (verified) return record({ outcome: "verified", expected, observedValue: stood, ...progress });
    // Or what a page shows when a read of its own was given up: a page that gives up waiting for its own
    // numbers shows what it shows without them. That is something not observed, and is never a failure. Asked
    // here, when every page is closed and everything it sent is accounted for: the held reading included. Any
    // read given up anywhere in the check counts: what one page gave up, a later page may show the lack of.
    // (After a journey, a read a page of the journey's gave up counts as well.)
    if (contradicted && progress.readsGivenUp + (opened?.readsGivenUp ?? 0) > 0) throw new Stop("read-given-up");
    if (contradicted) return record({ outcome: "failed", expected, observedValue: stood, ...progress });
    throw new Stop("final-readings-disagree");
  } catch (error) {
    // Past its time limit, whatever stopped a check may only have been the limit: an action of the browser cut short.
    // The reason is taken before the pages are closed, which takes time of its own: it is what stopped the check.
    const reason: UnverifiedReason = !(error instanceof Stop) ? "engine-error" : now() >= deadline ? "time-ran-out" : error.reason;
    // Pages left open by a check that stopped early are closed as any other: with their script off.
    if (context && watching && !givenUp) {
      // (After a journey, not before every write a page was kept from sending is over: as above.)
      if (opened !== undefined) await heldOver(watching, deadline + CHECK_LIMITS.graceMs);
      await closeEveryPage(watching, context, deadline, true).catch(() => false);
    }
    return record({ outcome: "unverified", reason, expected, ...progress });
  }
  };
  // A page can keep the browser busy for as long as it likes. The check does not wait for it: past its limit and a
  // grace, it is given up, and its context is closed under it.
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<CheckRecord>((resolve) => {
    timer = setTimeout(() => {
      givenUp = true;
      resolve(record({ outcome: "unverified", reason: "time-ran-out", expected, ...progress, finalReadings: [...progress.finalReadings] }));
    }, Math.max(0, deadline - now()) + CHECK_LIMITS.graceMs);
  });
  const run = body();
  try {
    const made = await Promise.race([run, gaveUp]);
    // The check is over, and its time with it: nothing after this can give it up.
    clearTimeout(timer);
    // The page inventory after the journey, where one is asked for: only of a journey that ran to its end, in the
    // context it ran in, and only behind tickets. Whatever comes of it is not the check's: its record is made.
    // Not of a journey that closed a page with something of its still under way, at any close (`Watch.left`): such
    // a journey, before the engine accounted for that at the close, stopped `page-not-at-rest`, and had none.
    const journey = context;
    if (options.afterJourney !== undefined && options.released !== undefined && journey !== undefined && !givenUp && made.stepsDone === binding.steps.length && (made.outcome === "verified" || made.outcome === "failed") && watching?.leftUnderWay === 0) {
      const [hook, released] = [options.afterJourney, options.released];
      // Each page there is handed, with what it may be asked, a test of whether a text holds a value the journey
      // used (`PageLooked.journeyValueIn`): the answer is yes or no, and the values stay here. Values that cannot all
      // be held against a page's text open no page: the hook is told why, and handed no way to open one.
      const journeyValueIn = journeyValuesAll ? journeyValueTest([...journeyValues]) : undefined;
      const notHeld = !journeyValuesAll ? "journey-values-too-many" : "journey-value-too-long";
      await Promise.resolve()
        .then(() => hook(made, journeyValueIn === undefined ? { notHeld } : (path, limitMs, look) => lookedAt({ journey }, { released, baseUrl: options.baseUrl, path, limitMs, journeyValueIn }, look)))
        .catch(() => {});
    }
    // The one check carried out after this journey, where one is handed (`readAfter`): held to the gate, and
    // carried out in this context if the gate lets it through. Whatever comes of it is not the journey's: its
    // record is made, and is what is returned.
    await readAfterJourney(options, inJourney, { binding: asJourney, made, givenUp, closedAtRest, holdStarted, ...(context === undefined || watching === undefined ? {} : { left: { context, watch: watching, valuesAll: journeyValuesAll, values: journeyValues, readsGivenUp: () => progress.readsGivenUp } }) });
    return made;
  } finally {
    clearTimeout(timer);
    const closing = context;
    // A check carried out after a journey closes the pages it opened, given up or not, and never the context: the
    // journey closes that, once the check is over.
    if (closing) await Promise.race([opened === undefined ? closing.close().catch(() => {}) : Promise.all(closing.pages().map((page) => page.close().catch(() => {}))), sleep(CHECK_LIMITS.graceMs)]);
    // Whatever the given-up body still does, it does to a closed context, and what it throws is nobody's.
    void run.catch(() => {});
  }
}

// ---- a check carried out after an approved journey -----------------------------

/** What a journey left, as the check carried out after it (`readAfter`) is held to it. */
type JourneyLeft = {
  /** The journey, where it is a binding of version 2. */
  readonly binding: BindingV2 | undefined;
  readonly made: CheckRecord;
  readonly givenUp: boolean;
  /** Whether the closing checks passed in the journey's body. */
  readonly closedAtRest: boolean;
  /** Whether the journey's hold after its final readings was started (see `readingsSettled`). */
  readonly holdStarted: boolean;
  /**
   * Where the journey had a context: it, the journey's watch, the values it used (every value of its fixture's
   * answer and every text it typed, and whether those could all be held), and how many reads its pages have given
   * up by now.
   */
  readonly left?: { readonly context: BrowserContext; readonly watch: Watch; readonly valuesAll: boolean; readonly values: ReadonlySet<string>; readonly readsGivenUp: () => number };
};

/**
 * The reasons a journey's record can give that say the browser it left is not known to be at rest, whatever the
 * closing checks find when they are run again (docs/design/READ-AFTER-JOURNEY.md, the table of c): a check after
 * such a journey is `journey-state-unknown`. Asked of the record's reason and of every final reading's problem.
 */
const NOT_LEFT_AT_REST = ["time-ran-out", "engine-error", "page-not-at-rest", "uncounted-write", "request-failed", "error-answer", "page-error", "redirect-to-other-host", "leave-script-suppressed", "request-open-at-close"] as const satisfies readonly UnverifiedReason[];

/** What a check carried out after a journey is handed in place of a browser. It is never asked for: the context is the journey's. */
const NO_BROWSER = (): Promise<Browser> => Promise.reject(new Error("a check carried out after a journey has no browser of its own"));

/**
 * The check carried out after a journey (`readAfter`), once the journey's record is made and its time is over and
 * done with. Nothing here is the journey's, and nothing here throws. Only for a journey (a check carried out after
 * one has none after it), never beside an inventory after the journey, and only behind tickets: otherwise nothing
 * is done and the read has no record.
 */
async function readAfterJourney(options: CheckOptions, inJourney: InJourney | undefined, journey: JourneyLeft): Promise<void> {
  const readAfter = options.readAfter;
  const released = options.released;
  if (readAfter === undefined || inJourney !== undefined || options.afterJourney !== undefined || released === undefined) return;
  try {
    // Asked first: how long the read itself may take. With nothing left it is not started, has no record (it is
    // unverified, as not carried out), and nothing is waited for.
    const limitMs = readAfter.limitMs();
    if (limitMs === undefined || !Number.isFinite(limitMs) || !(limitMs > 0)) return;
    const read = await carriedOut(
      { browser: NO_BROWSER, released, baseUrl: options.baseUrl, runId: options.runId, binding: readAfter.binding, criteria: options.criteria, limitMs },
      { journey: journey.binding, gate: (read) => gateAfter(journey, read, readAfter.countsAtRest) },
    );
    readAfter.recorded(read);
  } catch {
    // What threw here has no record: the read is unverified, as not carried out.
  }
}

/**
 * The gate a check carried out after a journey is held to (docs/design/READ-AFTER-JOURNEY.md, section c), asked in
 * this sequence; the first that does not hold is the check's reason, and it is not carried out. None of it asks
 * what the journey expected or whether it saw it: only what it did, what it left, and whether its own readings
 * settled. Where all of it holds, the check is handed the journey's context, with what of the journey it is held
 * to as well.
 */
async function gateAfter(journey: JourneyLeft, read: BindingV2, countsAtRest: (journey: CheckRecord) => Promise<boolean>): Promise<JourneyOpened | UnverifiedReason> {
  const { made, binding, left } = journey;
  // The browser could not be had: nothing was asked of the application.
  if (made.reason === "browser-not-had") return "browser-not-had";
  // 1. Every step done. A `see` that is not met stops the journey at that step, so every condition it sees was
  // observed to hold, in this run, in this context.
  if (binding === undefined || made.stepsDone !== binding.steps.length) return "journey-not-completed";
  // 2. The browser it left known to be at rest: not if it was given up, or its record says something was still
  // open, in flight or wrong (or the time ran out, or the engine erred); and the closing checks, run again where
  // they did not pass in its body, under a limit of their own.
  if (journey.givenUp || left === undefined || !recordLeftAtRest(made)) return "journey-state-unknown";
  if (!journey.closedAtRest && !(await restAgain(left.context, left.watch))) return "journey-state-unknown";
  // Nor if the journey closed a page with something of its still under way, at any close, a read of its own
  // included: what became of it is not known when the check after the journey begins (see `Watch.left`). The
  // journey's own record is as `left` made it.
  if (left.watch.leftUnderWay > 0) return "journey-state-unknown";
  // 3. Its own final readings settled, whatever their value.
  if (!readingsSettled(made, binding.settling.readings, journey.holdStarted)) return "journey-state-unknown";
  // 4. What was counted of the browser's requests came to rest, and accounts for the journey: the caller's to ask.
  if (!(await countsAtRest(made).catch(() => false))) return "journey-state-unknown";
  // 5. No value the journey used is one the check expects to read. Values that could not all be held: not known.
  if (!left.valuesAll) return "journey-state-unknown";
  if (holdsReadValue(left.values, read)) return "typed-value-is-expected";
  return { context: left.context, blockedOtherHost: left.watch.blockedOtherHost, readsGivenUp: left.readsGivenUp() };
}

/**
 * The closing checks, run again on a journey's context once its record is made, where they did not pass in its
 * body: every page closed as the engine closes its own, until none is left, everything sent accounted for, a round
 * trip to the browser, nothing in flight, nothing gone wrong, no leave script kept from running. Under a limit of their own,
 * `CHECK_LIMITS.restMs` (the bound `allAccounted` already has), and given up one grace past it: the journey's own
 * timer is over, and neither closing a page nor waiting for it to settle takes a deadline. Whether all passed.
 */
async function restAgain(context: BrowserContext, watch: Watch): Promise<boolean> {
  const deadline = now() + CHECK_LIMITS.restMs;
  const checks = (async () => {
    if (!(await closeEveryPage(watch, context, deadline))) return false;
    await allAccounted(watch, deadline);
    await context.cookies("http://round-trip.invalid/").catch(() => {});
    return watch.inFlight.size === 0 && context.pages().length === 0 && watch.wrong === undefined && !watch.leaveSuppressed;
  })().catch(() => false);
  let timer: NodeJS.Timeout | undefined;
  const outOfTime = new Promise<boolean>((resolve) => void (timer = setTimeout(() => resolve(false), CHECK_LIMITS.restMs + CHECK_LIMITS.graceMs)));
  try {
    return await Promise.race([checks, outOfTime]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether a journey's record says nothing that leaves the browser it left not known to be at rest: neither its
 * reason nor the problem of any of its final readings is one of `NOT_LEFT_AT_REST`. A record's reason is only the
 * first that stopped it (of the final readings, the first that was not clean), so each reading is asked too: a
 * page found not at rest at a later reading is not hidden by an element missing at an earlier one. Pure: it reads
 * the record and nothing else. Exported for its tests only.
 */
export function recordLeftAtRest(made: CheckRecord): boolean {
  const notAtRest = (reason: UnverifiedReason | undefined) => reason !== undefined && (NOT_LEFT_AT_REST as readonly string[]).includes(reason);
  return !notAtRest(made.reason) && !made.finalReadings.some((reading) => notAtRest(reading.problem));
}

/**
 * Whether a journey's own final readings settled, whatever their value: of its scheduled final readings (the first
 * `readings` of them), the last two both found a value, and the same one; where the hold after them was taken (only
 * on the way to a verdict), each of its readings found that value too; and its record does not say a value was not
 * drawn in time, or not sampled often enough, as its reason or at any reading. Two equal values before a reading that found none are not
 * settled: the element may have gone; nor is a value the hold found moving. A hold that was started (`holdStarted`)
 * and has not both its readings in the record stopped before it read twice, and is not settled either: a hold that
 * stops records only its reason. Asking the hold only where it was taken can only keep a check after the journey
 * from being carried out, never let one through. `holdStarted` has no default, so that no caller can leave the
 * hold out by forgetting it. Pure: it reads the record, and whether a hold was started, and nothing else. Exported
 * for its tests only.
 */
export function readingsSettled(made: CheckRecord, readings: number, holdStarted: boolean): boolean {
  const notDrawn = (reason: UnverifiedReason | undefined) => reason === "not-drawn-in-time" || reason === "sampled-too-seldom";
  if (notDrawn(made.reason) || made.finalReadings.some((reading) => notDrawn(reading.problem))) return false;
  const scheduled = made.finalReadings.slice(0, readings);
  const [before, last] = [scheduled[readings - 2], scheduled[readings - 1]];
  if (!(readings >= 2 && scheduled.length === readings && before?.value !== undefined && last?.value !== undefined && before.value === last.value)) return false;
  const hold = made.finalReadings.slice(readings);
  if (holdStarted && hold.length < 2) return false;
  return hold.every((reading) => reading.value === last.value);
}

/**
 * Whether a value a journey used is one a check after it expects to read (its expected value, or a `see` value of
 * its own), by the rule a value of a fixture's answer is held to where a check types it (`holdsValue`, "made": only
 * a number standing by itself counts).
 */
function holdsReadValue(values: ReadonlySet<string>, read: BindingV2): boolean {
  const expectedOnes = [[read.expected.value, expectedInUnit(read.expected.value, read.observation.unit)] as const, ...read.steps.flatMap((step) => (step.kind === "see" ? [[step.expected.value, expectedInUnit(step.expected.value, step.reading.unit)] as const] : []))];
  return [...values].some((text) => expectedOnes.some(([value, spelled]) => holdsValue(text, value, spelled, "made")));
}

// ---- a page looked at, with nothing done in it ---------------------------------

/** A binding's own rules for a path and for a locator: what names a page or an element here is what a binding could name. */
const BOUND = Binding.shape.observation.shape;

/** What is wrong with a path as a path a binding's `open` could name. Nothing, if it could. */
export function staticPathProblems(path: unknown): string[] {
  const read = BOUND.path.safeParse(path);
  return read.success ? [] : read.error.issues.map((issue) => issue.message);
}

/**
 * A page the engine has opened to look at, and what may be asked of it: `ask` runs a function on the document,
 * in a world of the engine's own making, and `finds` counts with the runner's own finder.
 *
 * `ask` runs whatever function text it is handed. Nothing in this type keeps such a function from pressing,
 * typing or sending. What holds is this, and no more:
 *   - whatever the page is made to send goes the way everything it sends goes: a request to the target that is
 *     not a plain read is held and not sent and ends the look, anything to another host is blocked, and what
 *     bears no ticket is refused where the tickets are read;
 *   - one function text is ever handed to it: the inventory's own, fixed in its source, which reads and does
 *     nothing else. A test holds that text against a list of what acts on a page, and that it is the only one;
 *   - `lookAtPage` has one caller and that caller has one: tests hold both, line by line. The same looking in a
 *     journey's context is handed to one thing only, the hook a check is given for the inventory after its
 *     journey (`CheckOptions.afterJourney`), which the part that gives this file its browser alone gives; a test
 *     holds that too.
 */
export type PageLooked = {
  /**
   * Runs a function of the caller's own writing with the document as `this`, in an isolated world, and gives
   * back what it returns, by value. Its first parameter is handed the engine's own `pathOf` (where a node is);
   * `values` follow. What comes back is the page's text: data, never anything to run.
   */
  ask(functionDeclaration: string, ...values: (string | number)[]): Promise<unknown>;
  /**
   * Whether a locator, by the rule a check's steps are held to, names one element of the page, and whether that
   * element is the node at `place`. Hidden elements are counted, as they are for a check.
   */
  finds(locator: unknown, place: string): Promise<"one-there" | "one-elsewhere" | "none" | "several" | "not-a-locator">;
  /**
   * Present only on a page opened after an approved journey, in its context: whether a text holds a value that
   * journey used, a value of its fixture's answer or a text it typed, as journey-values.ts compares them (in one
   * form, case-folded, letters and digits only; a short value as whole words). Yes or no, and nothing else: the
   * values themselves are held by the check and handed to nothing.
   */
  readonly journeyValueIn?: (text: string) => boolean;
};

/**
 * Every text of a fixture's answer: each string and each finite number in it, however deep. Undefined if it holds
 * more than are taken from one (1,000, or deeper than 16): then not all of them could be looked for.
 */
function valuesOf(answer: unknown): string[] | undefined {
  const found: string[] = [];
  let all = true;
  const walk = (value: unknown, depth: number) => {
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
      if (found.length >= 1_000) all = false;
      else found.push(String(value));
    } else if (typeof value === "object" && value !== null) {
      if (depth >= 16) all = false;
      else for (const item of Array.isArray(value) ? value : Object.values(value)) if (all) walk(item, depth + 1);
    }
  };
  walk(answer, 0);
  return all ? found : undefined;
}

/**
 * Opens one page of the target, as a reading of a check opens it, hands it to `look`, and closes it: for the
 * page inventory (inventory.ts) and nothing else. No verdict comes of it and no record: what it gives back is
 * what `look` made, or the reason nothing was taken.
 *
 * It is a check with no `act` and nothing listed as background or tolerated: a request of the page's to the
 * target that is not a plain read is held and not sent, and ends the look (`uncounted-write`); a request to
 * another host is blocked; an answer of 400 or above, a failed request or an error of the page ends it. It is
 * given only with `released`, by what has a browser whose every way out reads the engine's tickets: without
 * that it opens nothing.
 */
export async function lookAtPage<T>(
  options: { readonly browser: Browser; readonly released: NonNullable<CheckOptions["released"]>; readonly baseUrl: string; readonly path: string; readonly limitMs: number },
  look: (page: PageLooked) => Promise<T>,
): Promise<{ readonly taken?: T; readonly stopped?: UnverifiedReason; readonly requestsSeen: number; readonly otherHostBlocked: boolean }> {
  return lookedAt({ browser: options.browser }, options, look);
}

/**
 * `lookAtPage`, in one of two places: a browser context of its own, made for the page and closed with it
 * (`browser`), or the context an approved check's journey ran in, which only `carryOutCheck` holds and hands to
 * nothing but this (`journey`, for the page inventory after the journey). The page is held to the same rule in
 * both. In the journey's context it is watched by a watch of its own, made for it with nothing listed as background
 * or tolerated: a route made later is asked first (the browser library's rule), so the check's own watch, which
 * listed what the check's approver allowed, decides nothing about this page. The context is not closed here: the
 * page, and any page it opened, are, and the context is left as it was for the next page or for its closing.
 */
async function lookedAt<T>(
  where: { readonly browser: Browser } | { readonly journey: BrowserContext },
  options: { readonly released: NonNullable<CheckOptions["released"]>; readonly baseUrl: string; readonly path: string; readonly limitMs: number; readonly journeyValueIn?: (text: string) => boolean },
  look: (page: PageLooked) => Promise<T>,
): ReturnType<typeof lookAtPage<T>> {
  const began = now();
  const deadline = began + (Number.isFinite(options.limitMs) ? Math.max(0, options.limitMs) : 0);
  let givenUp = false;
  let requestsSeen = 0;
  /** The context the page is opened in. Made and closed here only when it is not the journey's. */
  let context: BrowserContext | undefined;
  const own = !("journey" in where);
  let watching: Watch | undefined;
  const ended = (stopped: UnverifiedReason) => ({ stopped, requestsSeen, otherHostBlocked: watching?.blockedOtherHost ?? false });
  const body = async () => {
    try {
      if (options.released === undefined) throw new Stop("browser-not-had");
      if (staticPathProblems(options.path).length > 0) throw new Stop("address-not-bound");
      let origin: string;
      try {
        const url = new URL(options.baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("not a web address");
        origin = url.origin;
      } catch {
        throw new Stop("setup-failed");
      }
      await registerEngine();
      try {
        context = "journey" in where ? where.journey : await where.browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 720 } });
      } catch {
        throw new Stop("setup-failed");
      }
      if (givenUp) {
        if (own) await context.close().catch(() => {});
        context = undefined;
        throw new Stop("time-ran-out");
      }
      const watch = await watchRequests(context, origin, { background: [], tolerated: [] }, options.released, () => void (requestsSeen += 1), undefined);
      watching = watch;
      const sound = () => {
        if (watch.wrong !== undefined) throw new Stop(watch.wrong);
        if (givenUp || now() >= deadline) throw new Stop("time-ran-out");
      };
      sound();
      const page = await openPage(context, watch, origin, options.path, deadline);
      sound();
      const session = await context.newCDPSession(page);
      const { frameTree } = await session.send("Page.getFrameTree");
      const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id });
      const held = (await session.send("Runtime.evaluate", { expression: "document", contextId: executionContextId })).result.objectId;
      if (!held) throw new Stop("address-not-bound");
      const taken = await look({
        async ask(functionDeclaration, ...values) {
          sound();
          const answer = await session.send("Runtime.callFunctionOn", {
            objectId: held,
            functionDeclaration: `function (...values) { ${PATH_OF}\n return (${functionDeclaration}).call(this, pathOf, ...values); }`,
            arguments: values.map((value) => ({ value })),
            returnByValue: true,
          });
          if (answer.exceptionDetails) throw new Stop("engine-error");
          return answer.result.value as unknown;
        },
        async finds(locator, place) {
          sound();
          const read = BOUND.locator.safeParse(locator);
          if (!read.success || typeof place !== "string" || !/^[0-9s/]*$/.test(place)) return "not-a-locator";
          const found = find(page, read.data);
          const count = await found.count();
          if (count !== 1) return count === 0 ? "none" : "several";
          // (An element whose place cannot be told, in a form that answers for its own parent, is not shown to be there.)
          return (await found.locator(`${ENGINE}=is:${place}`).count().catch(() => 0)) === 1 ? "one-there" : "one-elsewhere";
        },
        ...(options.journeyValueIn === undefined ? {} : { journeyValueIn: options.journeyValueIn }),
      });
      // Still the page that was opened, at its path: what was looked at is that page and no other.
      await pageAt(page, origin, options.path);
      sound();
      // Ended as a check ends: every page closed, everything sent accounted for, and nothing gone wrong by then.
      // (Not before every write the page was kept from sending is over: see `heldOver`.)
      await heldOver(watch, deadline + CHECK_LIMITS.graceMs);
      if (!(await closeEveryPage(watch, context, deadline))) throw new Stop("page-not-at-rest");
      await allAccounted(watch, deadline);
      sound();
      // (The journey's context is left open, with no page in it, for the next page or for its closing.)
      if (own) await context.close();
      context = undefined;
      if (watch.inFlight.size > 0) throw new Stop("page-not-at-rest");
      if (watch.wrong !== undefined) throw new Stop(watch.wrong);
      return { taken, requestsSeen, otherHostBlocked: watch.blockedOtherHost };
    } catch (error) {
      // (The reason first, as for a check.)
      const reason: UnverifiedReason = !(error instanceof Stop) ? "engine-error" : now() >= deadline ? "time-ran-out" : error.reason;
      if (context && watching && !givenUp) {
        await heldOver(watching, deadline + CHECK_LIMITS.graceMs);
        await closeEveryPage(watching, context, deadline, true).catch(() => false);
      }
      return ended(reason);
    }
  };
  // As for a check: a page that keeps the browser busy is not waited for past the limit and a grace.
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<ReturnType<typeof ended>>((resolve) => {
    timer = setTimeout(() => {
      givenUp = true;
      resolve(ended("time-ran-out"));
    }, Math.max(0, deadline - now()) + CHECK_LIMITS.graceMs);
  });
  const run = body();
  try {
    return await Promise.race([run, gaveUp]);
  } finally {
    clearTimeout(timer);
    const closing = context;
    // In the journey's context, what this opened is closed, and the context is not: the check closes it.
    if (closing) await Promise.race([own ? closing.close().catch(() => {}) : Promise.all(closing.pages().map((open) => open.close().catch(() => {}))), sleep(CHECK_LIMITS.graceMs)]);
    void run.catch(() => {});
  }
}

// ---- setup ---------------------------------------------------------------------

async function callFixture(origin: string, setup: Extract<Binding["setup"], { kind: "fixture" }>, key: string, deadline: number): Promise<Record<string, unknown>> {
  try {
    const answer = await fetch(`${origin}${setup.path}`, {
      method: setup.method,
      headers: { "content-type": "application/json" },
      body: setup.body.replaceAll(FIXTURE_KEY_PLACEHOLDER, key),
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(1, Math.min(CHECK_LIMITS.fixtureMs, deadline - now()))),
    });
    if (answer.status < 200 || answer.status > 299) throw new Error("not answered with success");
    // Read no further than the limit: an answer that never ends is not kept.
    if (Number(answer.headers.get("content-length") ?? "0") > CHECK_LIMITS.fixtureAnswerBytes) throw new Error("answer too long");
    const chunks: Buffer[] = [];
    let length = 0;
    const reader = answer.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      length += part.value.byteLength;
      if (length > CHECK_LIMITS.fixtureAnswerBytes) {
        await reader!.cancel().catch(() => {});
        throw new Error("answer too long");
      }
      chunks.push(Buffer.from(part.value));
    }
    const bytes = Buffer.concat(chunks);
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("answer is not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new Stop("setup-failed");
  }
}

/** A value of the fixture's answer, by an own field of it. Treated as a secret: it goes into the page and nowhere else. */
function fixtureValue(answer: Record<string, unknown> | undefined, field: string): string {
  if (!answer || !Object.hasOwn(answer, field)) throw new Stop("fixture-value-unusable");
  const value = answer[field];
  const text = typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;
  if (text === undefined || text.length === 0 || text.length > CHECK_LIMITS.fixtureValueLength) throw new Stop("fixture-value-unusable");
  return text;
}

// ---- requests, seen from the browser -------------------------------------------

type Written = { method: string; path: string; status?: number; answeredAt?: number };
type ActWindow = { page: Page; written: Written[]; aborted: number; navigated: boolean; onNavigated: (frame: unknown) => void };

type Watch = {
  /** The first thing that went wrong anywhere in the check. */
  wrong: UnverifiedReason | undefined;
  /** The engine kept the page from another host at least once. */
  blockedOtherHost: boolean;
  /** A page the engine closed had something registered to do on being left, which the engine kept it from. */
  leaveSuppressed: boolean;
  /**
   * What the browser sends goes nowhere but through what reads the engine's tickets: a request the engine has not
   * let go is refused there, whoever does not tell the engine of it. A page is then left as a person leaves it.
   */
  readonly behindTickets: boolean;
  readonly inFlight: Set<Request>;
  /**
   * Behind tickets: the writes it holds and does not send (a write nobody approved, while no act is under way),
   * from when the engine is told of one until the browser says it is over. The browser library drops what it is
   * told to do with a request of a page the engine has begun to close, and the browser then lets that request go
   * without the engine's mark; so a page is not closed while one is here, for as long as it may still be waited for.
   */
  readonly held: Set<Request>;
  /** How many requests the engine has been told of, of any kind, since the check began. */
  sent: number;
  readonly closing: Set<Page>;
  /** When each page last finished loading, as the browser told the engine (and not as the page's own script could say). */
  readonly loaded: WeakMap<Page, number>;
  openWindow(page: Page): ActWindow;
  closeWindow(window: ActWindow): Written[];
  /**
   * Once the engine has closed `page`: every request of the page's that is still in flight is taken out of
   * `inFlight` and accounted for here. The browser library tells nothing of what becomes of a request still under
   * way when its page is closed (neither that it finished nor that it failed), so without this it would stay in
   * flight for the rest of the check, and the next wait for rest would wait in vain for it.
   */
  left(page: Page): void;
  /**
   * How many requests `left` has taken out of `inFlight` still under way, at any close over the whole check, reads
   * included. The check's own record is as `left` makes it; a check carried out after this one, in its browser, is
   * not carried out if there was one (see `gateAfter`).
   */
  leftUnderWay: number;
};

/**
 * Everything the browser sends for the check, counted from the browser's own
 * events. Requests to other hosts are blocked and not counted. A request to
 * the target that is not a plain read is a write: counted for the `act` under
 * way if there is one, something gone wrong if there is none, and passed over
 * only if the binding lists it as background.
 */
async function watchRequests(context: BrowserContext, origin: string, binding: Pick<Binding, "background" | "tolerated">, released: CheckOptions["released"], seen: () => void, givenUp: (() => void) | undefined): Promise<Watch> {
  let window: ActWindow | undefined;
  const writes = new Map<Request, Written>();
  const watch: Watch = {
    wrong: undefined,
    blockedOtherHost: false,
    leaveSuppressed: false,
    behindTickets: released !== undefined,
    inFlight: new Set(),
    held: new Set(),
    sent: 0,
    closing: new Set(),
    loaded: new WeakMap(),
    leftUnderWay: 0,
    openWindow(page) {
      const opened: ActWindow = { page, written: [], aborted: 0, navigated: false, onNavigated: (frame) => void (frame === page.mainFrame() && (opened.navigated = true)) };
      page.on("framenavigated", opened.onNavigated);
      window = opened;
      return opened;
    },
    closeWindow(closed) {
      closed.page.off("framenavigated", closed.onNavigated);
      window = undefined;
      // Requests cancelled by a navigation the act itself made are not failures. Cancelled with no navigation, they are.
      if (closed.aborted > 0 && !closed.navigated) watch.wrong ??= "request-failed";
      return closed.written;
    },
    left(page) {
      for (const request of [...watch.inFlight]) {
        // Of another page; or one whose failure the browser library has told of, which is being found out below.
        if (pageOf(request) !== page || request.failure() !== null) continue;
        watch.inFlight.delete(request);
        watch.held.delete(request);
        watch.leftUnderWay += 1;
        // Without tickets, a request of the page's still under way when the engine closed it says the page was not
        // at rest, as one the browser library tells of as cancelled by that closing does (below). So it does for a
        // page looked at for an inventory (no `givenUp`): it counts no read given up, and its page is not taken.
        if (!watch.behindTickets || givenUp === undefined) {
          watch.wrong ??= "page-not-at-rest";
          continue;
        }
        // Behind tickets, a read of the page's own script counts as a read given up: what reached the application
        // of it is counted where the tickets are read, it changed nothing there, and a check whose final readings
        // contradict the expected value after it does not end failed (see where the verdict is reached).
        // Anything else is not known to have changed nothing: a write above all, which is never passed over,
        // whether or not the approver listed it as background, and whatever the counts where the tickets are read
        // say. The check says nothing.
        if (toTarget(request) && aRead(request)) givenUp();
        else watch.wrong ??= "request-open-at-close";
      }
    },
  };
  const toTarget = (request: Request): URL | undefined => {
    try {
      const url = new URL(request.url());
      return url.origin === origin ? url : undefined;
    } catch {
      return undefined;
    }
  };
  const listed = (list: readonly { method: string; path: string }[], method: string, url: URL) => list.some((entry) => entry.method === method && entry.path === url.pathname && url.search === "");
  const pageOf = (request: Request): Page | undefined => {
    try {
      return request.frame().page();
    } catch {
      return undefined;
    }
  };
  /** A plain read the page asked for by its own script: not a page, a frame's page, a picture, a stream or a write. */
  const aRead = (request: Request): boolean => (request.method() === "GET" || request.method() === "HEAD") && (request.resourceType() === "fetch" || request.resourceType() === "xhr") && !request.isNavigationRequest();

  // Every navigation of a page's main frame, the latest last as the browser told of them, and every request to the target
  // the application has answered. A page may go on to another document while the one it is in is still arriving:
  // the browser then drops what is left of the first, and tells of that as a request cancelled, or, as often, not at
  // all. Either way, of a document the application had answered, that is the page leaving it, as it would be had
  // the document arrived whole a moment sooner; and not a request that failed, nor one still under way.
  const navigationsOf = new WeakMap<Page, Request[]>();
  const answered = new WeakSet<Request>();
  const leftBehind = new WeakSet<Request>();
  const mainNavigationOf = (request: Request): Page | undefined => {
    if (!request.isNavigationRequest()) return undefined;
    try {
      const frame = request.frame();
      return frame.parentFrame() === null ? frame.page() : undefined;
    } catch {
      return undefined;
    }
  };
  /** A document of a page's main frame the application answered, that a later navigation of the frame has gone on from. A redirect is the same navigation. */
  const goneOnFrom = (request: Request): boolean => {
    const page = mainNavigationOf(request);
    const latest = page && navigationsOf.get(page)?.at(-1);
    if (!latest || latest === request || request.method() !== "GET" || !answered.has(request)) return false;
    for (let hop = latest.redirectedFrom(); hop; hop = hop.redirectedFrom()) if (hop === request) return false;
    return true;
  };
  /** Accounts for such a document as for a request the browser told of as cancelled. Not of a page the engine is closing: `Watch.left` does. */
  const leave = (request: Request): void => {
    const page = pageOf(request);
    if (page && watch.closing.has(page)) return;
    leftBehind.add(request);
    watch.inFlight.delete(request);
    watch.held.delete(request);
    if (window) return void (window.aborted += 1);
    watch.wrong ??= "address-not-bound";
  };

  // One ticket for each request the engine lets go. A request the browser is sent on to by an answer is not let
  // go by the engine a second time (the browser sends it with the first one's header): it is told of here as a
  // request, and waits, under the first one's ticket, to be asked after.
  const tickets = new WeakMap<Request, string>();
  const following: { ticket: string; method: string; address: string }[] = [];
  const addressOf = (text: string): string | undefined => {
    try {
      const url = new URL(text);
      return `${url.origin}${url.pathname}${url.search}`;
    } catch {
      return undefined;
    }
  };
  released?.followed(async (asked) => {
    const address = addressOf(`${asked.origin}${asked.target}`);
    if (address === undefined) return false;
    // The browser may tell of the request a moment after it has sent it. Each one told of answers for one asking.
    for (const until = now() + CHECK_LIMITS.followedMs; ; await sleep(10)) {
      const at = following.findIndex((one) => one.ticket === asked.ticket && one.method === asked.method && one.address === address);
      if (at !== -1) {
        following.splice(at, 1);
        return true;
      }
      if (now() >= until) return false;
    }
  });
  await context.route("**/*", (route) => {
    // Let go to the target with the engine's mark and a ticket of its own on it, where there is a mark to put on. Nothing else bears it.
    const aimed = toTarget(route.request());
    if (aimed) {
      const method = route.request().method();
      // A write nobody approved, sent while no act is under way: behind tickets it need not be let go to be
      // noticed. It is held here before it is sent, and is not sent; the application does not hear of it.
      if (released && !window && method !== "GET" && method !== "HEAD" && !listed(binding.background, method, aimed)) {
        watch.wrong ??= "uncounted-write";
        watch.held.add(route.request());
        return route.abort();
      }
      if (!released) return route.continue();
      const ticket = randomBytes(16).toString("hex");
      tickets.set(route.request(), ticket);
      return route.continue({ headers: { ...route.request().headers(), [released.header]: `${released.mark()}.${ticket}` } });
    }
    if (!/^https?:/i.test(route.request().url())) return route.continue();
    watch.blockedOtherHost = true;
    return route.abort();
  });
  // A socket is not a request: what goes through one is not seen. None is let through to another host.
  await context.routeWebSocket(/.*/, (socket) => {
    try {
      if (new URL(socket.url()).host === new URL(origin).host) return void socket.connectToServer();
    } catch {
      // Not an address: closed like one to another host.
    }
    watch.blockedOtherHost = true;
    void socket.close();
  });
  // A worker shared between pages sends its requests where no page's events show them. Pages are given none.
  // Nor a request that is put by for the browser to send when the page is gone.
  await context.addInitScript("delete globalThis.SharedWorker; delete globalThis.fetchLater;");

  /** Whether an answer sends the browser on to another host. */
  const sentElsewhere = (response: { status(): number; headers(): Record<string, string>; url(): string }): boolean => {
    if (response.status() < 300 || response.status() > 399) return false;
    try {
      return new URL(response.headers()["location"] ?? "", response.url()).origin !== origin;
    } catch {
      return true;
    }
  };
  context.on("request", (request) => {
    watch.inFlight.add(request);
    watch.sent += 1;
    const navigated = mainNavigationOf(request);
    if (navigated) navigationsOf.set(navigated, [...(navigationsOf.get(navigated) ?? []).filter((earlier) => watch.inFlight.has(earlier)), request]);
    const url = toTarget(request);
    if (url) seen();
    // Sent on by an answer to a request the engine let go: it goes under that one's ticket.
    const before = request.redirectedFrom();
    const ticket = before ? tickets.get(before) : undefined;
    if (url && before && ticket !== undefined) {
      tickets.set(request, ticket);
      const address = addressOf(request.url());
      if (address !== undefined) following.push({ ticket, method: request.method(), address });
    }
    // A request to another host that the browser was sent to by an answer: not one the engine could block.
    if (!url && request.redirectedFrom() && /^https?:/i.test(request.url())) watch.wrong ??= "redirect-to-other-host";
    const method = request.method();
    if (!url || method === "GET" || method === "HEAD" || listed(binding.background, method, url)) return;
    // With a query, a write is not the write that was named: it is recorded with one, and matches nothing.
    const written: Written = { method, path: `${url.pathname}${url.search}` };
    writes.set(request, written);
    if (window) window.written.push(written);
    else {
      watch.wrong ??= "uncounted-write";
      // Held by the route below and not sent (behind tickets): told of here first, as the browser library tells of it.
      if (released) watch.held.add(request);
    }
  });
  context.on("request", (request) => {
    const url = toTarget(request);
    const method = request.method();
    // A page that sends something to the application after the engine has begun to close it was not at rest when
    // the engine took it to be. What becomes of such a request is not seen (closing the page cancels it, and a
    // request cancelled by the engine's own closing is passed over), though the application may have had it:
    // so the check gives no verdict. Not where the page is left as a person leaves it, behind tickets: what it
    // sends then is judged where the tickets are read. And not what the approver listed as sent by itself.
    const sender = pageOf(request);
    if (url && sender && watch.closing.has(sender) && !watch.behindTickets && !listed(binding.background, method, url)) watch.wrong ??= "page-not-at-rest";
  });
  context.on("response", (response) => {
    const request = response.request();
    const url = toTarget(request);
    if (!url) return;
    answered.add(request);
    const status = response.status();
    if (sentElsewhere(response)) watch.wrong ??= "redirect-to-other-host";
    const written = writes.get(request);
    if (written) {
      written.status = status;
      written.answeredAt = now();
    }
    if (status >= 400 && !binding.tolerated.some((entry) => entry.status === status && listed([entry], request.method(), url))) watch.wrong ??= "error-answer";
  });
  context.on("requestfinished", (request) => void (watch.inFlight.delete(request), watch.held.delete(request)));
  context.on("requestfailed", (request) => {
    watch.inFlight.delete(request);
    watch.held.delete(request);
    if (!toTarget(request) || leftBehind.has(request)) return;
    const cancelled = request.failure()?.errorText === "net::ERR_ABORTED";
    const page = pageOf(request);
    // Cancelled because the engine itself closed the page it had finished with. The engine closes a page it took
    // to be at rest: a request of the page's to the application that was still under way then says it was not,
    // and what became of that request at the application is not known. (Behind tickets, and for what the
    // approver listed as sent by the application itself, as above.) A request still under way when the page is
    // closed is not told of here at all: it is accounted for once the page is closed, by `Watch.left`.
    if (cancelled && page && watch.closing.has(page)) {
      const aimed = toTarget(request);
      if (aimed && !watch.behindTickets && !listed(binding.background, request.method(), aimed)) watch.wrong ??= "page-not-at-rest";
      return;
    }
    if (cancelled && window) return void (window.aborted += 1);
    // A read the page asked for by its own script and gave up itself, as a framework does with pages it had begun
    // to load ahead for links nobody followed. It is the page's own doing and not the engine's (what the engine
    // ends is told apart above: a page it closes, an act it carries out; what the engine refuses fails otherwise
    // than by being cancelled), it changed nothing at the application, and anybody's browser shows the page the
    // same way. The check goes on, and the record says how many there were; but the engine cannot tell a read
    // given up on purpose from one the page stopped waiting for, so a check whose final readings were taken from
    // a page that gave one up never ends failed (see where the verdict is reached). A write given up, a page or
    // anything of a page (script, style, picture) given up, and anything that fails otherwise, stops the check
    // as before.
    // Only where the page it came from is known and open: of a request whose page cannot be told, it cannot be
    // said that the page gave it up. (Behind tickets as it was: there, what reached the application is counted
    // where the tickets are read.)
    if (cancelled && page && (watch.behindTickets || !page.isClosed()) && aRead(request)) return void givenUp?.();
    // A request that fails because its answer sent the browser to a host the engine blocks is that, and not a
    // failure of the application's. The browser may tell of the failure before it tells of the answer: the answer
    // is asked for, and until it is known the request counts as in flight, so that no step goes on without it.
    watch.inFlight.add(request);
    void request
      .response()
      .catch(() => null)
      .then(async (answer) => {
        // The browser library may also tell of the failure before it has tied the request to where it was sent
        // on. A moment is given for that. If it never does, the reason given is the plainer one: either way the
        // check stops.
        const sentOn = () => (answer !== null && sentElsewhere(answer)) || (request.redirectedTo() !== null && !toTarget(request.redirectedTo()!));
        // Or the page has gone on from a document it was given: the browser may tell of the cancelling first too.
        const left = () => cancelled && goneOnFrom(request);
        for (let waited = 0; waited < CHECK_LIMITS.quietMs && !sentOn() && !left() && watch.wrong === undefined; waited += 25) await sleep(25);
        watch.wrong ??= sentOn() ? "redirect-to-other-host" : left() ? "address-not-bound" : "request-failed";
        watch.inFlight.delete(request);
      });
  });
  context.on("weberror", () => void (watch.wrong ??= "page-error"));
  const loads = (page: Page) => void page.on("load", () => void watch.loaded.set(page, now()));
  // Once the main frame has gone on, a document it went on from whose end the browser has not told of never will be.
  const goesOn = (page: Page) =>
    void page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      for (const request of navigationsOf.get(page) ?? []) if (watch.inFlight.has(request) && request.failure() === null && goneOnFrom(request)) leave(request);
    });
  for (const page of context.pages()) (loads(page), goesOn(page));
  context.on("page", (page) => (loads(page), goesOn(page)));
  // A browser that refuses `unload` listeners (Chromium's DeprecateUnload) registers none, so none is found where
  // listeners are asked for, and it says only that it refused one. A page that tried to register one meant to do
  // something as it is left: the check is not to go on as if it had not. (The isolated browser registers them.)
  context.on("console", (message) => void (/\bunload is not allowed\b/.test(message.text()) && (watch.leaveSuppressed = true)));
  return watch;
}

/**
 * Closes a page the engine has finished with. A page may send something as it
 * is left, and the browser shows such a request to nobody: it could change
 * what the application holds without the check knowing. So the page's script
 * is switched off first, and nothing is sent. If that cannot be done, the
 * check says nothing.
 */
/** What a page can register to do as it is left. (`beforeunload` is not among them: it is not run when the engine closes a page.) */
const LEAVING = new Set(["pagehide", "unload", "visibilitychange", "freeze"]);

/**
 * Every page of `context` closed as the engine closes its own, and the list asked for again until none is left:
 * a page's script runs until the page is closed (behind tickets, through `settled` and `leftMs`), and may open a
 * window meanwhile, which a list taken before would miss (the browser is started with pop-ups allowed). Once none
 * is left, nothing of the context runs any more (service workers are refused), so none can be opened after.
 * Bounded, and never a retry of what did not close: a pass that closes nothing ends it, and so does
 * `CHECK_LIMITS.restMs` (or the deadline, if sooner), so windows that keep opening windows are not chased for the
 * rest of the check's time. `tolerant`, where a check has already stopped and its reason is taken: a page that
 * cannot be closed does not keep the others from being closed, and the list is asked for once more at most; what
 * is left is closed with the context, or, before a check after a journey, by `restAgain`, which is not tolerant.
 * Whether none is left.
 */
async function closeEveryPage(watch: Watch, context: BrowserContext, deadline: number, tolerant = false): Promise<boolean> {
  const until = Math.min(deadline, now() + CHECK_LIMITS.restMs);
  for (let pass = 1; ; pass += 1) {
    const pages = context.pages();
    if (pages.length === 0) return true;
    for (const page of pages) await (tolerant ? closeByEngine(watch, page).catch(() => {}) : closeByEngine(watch, page));
    if (!pages.some((page) => page.isClosed()) || now() >= until || (tolerant && pass >= 2)) return context.pages().length === 0;
  }
}

async function closeByEngine(watch: Watch, page: Page): Promise<void> {
  if (page.isClosed()) return;
  watch.closing.add(page);
  if (watch.behindTickets) {
    // Left as a person leaves it: what it registered for being left is run. What it sends then is judged by what
    // is sent and not by its having something registered. A request it sends that the engine is told of is
    // counted like any other (a write nobody approved ends the check); one the engine is not told of bears no
    // ticket and is refused where the tickets are read, and that refusal ends the check when it is counted.
    // Not while it is still loading, nor just after: see `settled`.
    await settled(watch, page);
    await page.close().catch(() => {});
    // What the page sent as it was left is given a moment to be told of.
    await sleep(CHECK_LIMITS.leftMs);
    // Then what of the page's is still under way is accounted for (see `Watch.left`).
    if (page.isClosed()) watch.left(page);
    return;
  }
  const off = (async () => {
    const session = await page.context().newCDPSession(page);
    // What the page meant to do on being left is not done. If it meant to do anything, the check must not go on
    // as if it had: the browser is asked, of every frame, what is registered for leaving.
    // Listeners are the page's own, so they are asked for where the page's script lives: in each frame's own
    // world, of its window and its document, which script cannot put anything in the place of.
    const worlds: number[] = [];
    session.on("Runtime.executionContextCreated", (event) => void ((event.context.auxData as { isDefault?: boolean } | undefined)?.isDefault === true && worlds.push(event.context.id)));
    await session.send("Runtime.enable");
    // A frame whose world is not shown here (one the browser keeps in a process of its own) cannot be asked.
    if (worlds.length === 0 || worlds.length < page.frames().length) watch.leaveSuppressed = true;
    for (const contextId of worlds) {
      for (const expression of ["window", "document"]) {
        const { result } = await session.send("Runtime.evaluate", { expression, contextId });
        if (!result.objectId) throw new Error("no such object");
        const { listeners } = await session.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
        if (listeners.some((listener) => LEAVING.has(listener.type))) watch.leaveSuppressed = true;
      }
    }
    await session.send("Emulation.setScriptExecutionDisabled", { value: true });
    return true;
  })().catch(() => false);
  if (!(await Promise.race([off, sleep(CHECK_LIMITS.leaveMs).then(() => false)])) && !page.isClosed()) watch.wrong ??= "page-not-at-rest";
  await page.close().catch(() => {});
  if (page.isClosed()) watch.left(page);
}

/**
 * Before the engine closes a page behind tickets: waits until the page has finished loading, no longer than
 * `loadingMs`, and then until `loadedMs` have passed since it did (so no longer than the two together). A request
 * that sets out as a page is being closed can get out without the engine's mark, and is then refused where the mark
 * is read: the check loses its verdict for something nobody meant to send. Two such requests are known.
 * - One the page's document or script asks for, which the browser library passes over once it has been told to
 *   close the page, and which the browser then lets go unmarked (see `Watch.held`). While a page loads, its
 *   document still asks for things.
 * - The page's icon, which the browser asks for by itself just after a page has loaded. The browser library stops
 *   it itself while the page is open, and shows it to nobody. One that sets out as the page is being closed gets
 *   out.
 * A page that does not finish loading in that time is closed as it is; and what gets out all the same is still
 * refused and counted.
 */
async function settled(watch: Watch, page: Page): Promise<void> {
  if (!(await page.waitForLoadState("load", { timeout: CHECK_LIMITS.loadingMs }).then(() => true, () => false))) return;
  // (Told of as loaded before the engine heard of it: taken to have loaded now.)
  const left = (watch.loaded.get(page) ?? now()) + CHECK_LIMITS.loadedMs - now();
  if (left > 0) await sleep(left);
}

/**
 * Before a page that was looked at is closed: waits until every write the watch held and did not send is over (the
 * browser says it failed, as it was told to), and no longer than `until`. A page closed while one is not over can
 * have it let go by the browser without the engine's mark (`Watch.held`); if the wait runs out, the page is closed
 * as it would have been without it.
 */
async function heldOver(watch: Watch, until: number): Promise<void> {
  while (watch.held.size > 0 && now() < until) await sleep(10);
}

/** At the end of a check, with every page closed: waits until no request is unaccounted for, and none has been for a moment. */
async function allAccounted(watch: Watch, deadline: number): Promise<void> {
  const until = Math.min(deadline, now() + CHECK_LIMITS.restMs);
  let quietSince: number | undefined;
  for (;;) {
    if (watch.wrong !== undefined) throw new Stop(watch.wrong);
    const at = now();
    if (watch.inFlight.size > 0) quietSince = undefined;
    else if (quietSince === undefined) quietSince = at;
    else if (at - quietSince >= 100) return;
    if (at >= until) throw new Stop(at >= deadline ? "time-ran-out" : "page-not-at-rest");
    await sleep(20);
  }
}

/** Waits until the context has no request in flight, and has had none for a while. A page that never gets there is unverified. */
async function atRest(page: Page, watch: Watch, deadline: number): Promise<void> {
  const until = Math.min(deadline, now() + CHECK_LIMITS.restMs);
  await page.waitForLoadState("load", { timeout: Math.max(1, until - now()) }).catch(() => {
    throw new Stop(now() >= deadline ? "time-ran-out" : "page-not-at-rest");
  });
  let quietSince: number | undefined;
  for (;;) {
    if (watch.wrong !== undefined) throw new Stop(watch.wrong);
    const at = now();
    if (watch.inFlight.size > 0) quietSince = undefined;
    else if (quietSince === undefined) quietSince = at;
    else if (at - quietSince >= CHECK_LIMITS.quietMs) return;
    if (at >= until) throw new Stop(at >= deadline ? "time-ran-out" : "page-not-at-rest");
    await sleep(25);
  }
}

// ---- pages and elements --------------------------------------------------------

/** A request that is not a plain read, as the browser's debugging interface tells of it: with the document it came from. */
type ToldWrite = { method: string; url: string; loader: string; documentUrl: string; main: boolean; navigation: boolean; mainLoaderThen: string; worldsThen: number; elsewhereThen: boolean };

/**
 * What a page has done to itself since the engine opened it, as the browser
 * tells it. `loader`: the browser's name for the document the engine opened;
 * `current`: for the one in the main frame now. `documents`: how many
 * documents the main frame has loaded. `elsewhere`: the page changed its
 * address without loading a document, to anything but the bound address or by
 * anything but the history interface, or opened its document anew.
 * `worlds`: how many times the browser has made the main frame a world for
 * its script, which it does for every document, one put in the page's place
 * through a script address included, of which it tells in no other way.
 * `unknown`: the browser could not be asked. `writes`: every request of the
 * page that is not a plain read. `told`: asks the browser something and waits
 * for the answer, so that everything it had to tell before has arrived, and
 * asks the document the engine opened whether it is still the page's
 * document and what its address is.
 */
type Navigations = { loader: string; current: string; documents: number; atOpen: number; worlds: number; worldsAtOpen: number; others: number; windows: number; elsewhere: boolean; unknown: boolean; writes: ToldWrite[]; told: () => Promise<void> };
type OpenedPage = Page & { [NAVIGATIONS]?: Navigations };
const NAVIGATIONS = Symbol("navigations");

/**
 * The engine navigates to a path itself, with a plain request, in a new page.
 * The answer is 2xx with no redirect, and the main frame's address is then
 * exactly that path on the target, byte for byte, with no query and no
 * fragment.
 *
 * One document is loaded: the engine's. A page that loads another, itself
 * again included, or opens its document anew, is not the page the engine
 * opened. A page may change its address without loading a document only
 * through the history interface and only to the very address it is bound to:
 * frameworks do that as they start, and it takes the page nowhere. To any
 * other address, a query or a fragment included, it is not the bound page any
 * more, even if it comes back. All of this is told by the browser, not by the
 * page. The engine also keeps hold of the document itself, in a world of its
 * own, and asks it each time whether it is still the page's document and at
 * the bound address: a document put in its place by any means is another.
 */
async function openPage(context: BrowserContext, watch: Watch, origin: string, path: string, deadline: number): Promise<Page> {
  const page: OpenedPage = await context.newPage();
  const address = `${origin}${path}`;
  const navigations: Navigations = { loader: "", current: "", documents: 0, atOpen: -1, worlds: 0, worldsAtOpen: -1, others: 0, windows: 0, elsewhere: false, unknown: false, writes: [], told: async () => {} };
  page[NAVIGATIONS] = navigations;
  let session: CDPSession | undefined;
  let main = "";
  try {
    session = await context.newCDPSession(page);
    main = (await session.send("Page.getFrameTree")).frameTree.frame.id;
    session.on("Page.frameNavigated", (event) => {
      if (event.frame.parentId !== undefined) return;
      main = event.frame.id;
      navigations.documents += 1;
      navigations.current = event.frame.loaderId;
    });
    session.on("Page.navigatedWithinDocument", (event) => {
      if (event.frameId !== main) return;
      // Only the history interface, and only to the bound address. A fragment, a traversal or anything else is not that.
      if (event.url === address && (event as { navigationType?: string }).navigationType === "historyApi") return;
      navigations.elsewhere = true;
    });
    // A document opened anew by script can take another address with it, and the browser tells of nothing else.
    session.on("Page.documentOpened", (event) => {
      if (event.frame.parentId === undefined) navigations.elsewhere = true;
    });
    // Every request that is not a plain read, with the document the browser says it came from. Told on the same
    // channel as the documents themselves, so a request of a later document is told of after that document.
    session.on("Network.requestWillBeSent", (event) => {
      const method = event.request.method;
      if (method === "GET" || method === "HEAD") return;
      navigations.writes.push({ method, url: event.request.url, loader: event.loaderId, documentUrl: event.documentURL, main: event.frameId === main, navigation: event.type === "Document" && event.requestId === event.loaderId, mainLoaderThen: navigations.current, worldsThen: navigations.worlds, elsewhereThen: navigations.elsewhere });
    });
    // Who else there has ever been to send into this page: every frame attached in it and every window it opened,
    // gone again or not. Told on the same channel as the requests.
    session.on("Page.frameAttached", () => void (navigations.others += 1));
    session.on("Page.windowOpen", () => void ((navigations.others += 1), (navigations.windows += 1)));
    context.on("page", (other) => void (other !== page && ((navigations.others += 1), (navigations.windows += 1))));
    session.on("Runtime.executionContextCreated", (event) => {
      const made = event.context.auxData as { frameId?: string; isDefault?: boolean } | undefined;
      if (made?.isDefault === true && made.frameId === main) navigations.worlds += 1;
    });
    await session.send("Page.enable");
    await session.send("Network.enable");
    await session.send("Runtime.enable");
  } catch {
    navigations.unknown = true;
  }
  const answer = await page.goto(address, { waitUntil: "load", timeout: Math.max(1, Math.min(CHECK_LIMITS.actionMs, deadline - now())) }).catch(() => null);
  LOADED.set(page, now());
  if (watch.wrong !== undefined) throw new Stop(watch.wrong);
  if (!answer || answer.status() < 200 || answer.status() > 299 || answer.request().redirectedFrom() !== null) throw new Stop("address-not-bound");
  await atRest(page, watch, deadline);
  // The document itself, held in a world of the engine's own. Asked again before every decision.
  if (session && !navigations.unknown) {
    const cdp = session;
    try {
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: main });
      const held = (await cdp.send("Runtime.evaluate", { expression: "document", contextId: executionContextId })).result.objectId;
      if (!held) throw new Error("no document");
      navigations.told = async () => {
        try {
          await cdp.send("Page.getFrameTree");
          const answer = await cdp.send("Runtime.callFunctionOn", { objectId: held, functionDeclaration: "function () { return this.defaultView ? this.URL : null; }", returnByValue: true });
          if (answer.result.value !== address) navigations.elsewhere = true;
        } catch {
          // The document is gone, or cannot be asked: it is not known to be the page's any more.
          navigations.elsewhere = true;
        }
      };
    } catch {
      navigations.unknown = true;
    }
  }
  await navigations.told();
  // One document since the page was made: the one the engine asked for.
  if (navigations.unknown || navigations.documents !== 1 || navigations.elsewhere || page.url() !== address) throw new Stop("address-not-bound");
  navigations.atOpen = navigations.documents;
  navigations.worldsAtOpen = navigations.worlds;
  navigations.loader = navigations.current;
  return page;
}

/**
 * The page a step works in or a reading is made on: the one the engine
 * opened, still that document and still at exactly its path, as far as the
 * browser has told by the time it answers this.
 */
async function pageAt(current: Page | undefined, origin: string, path: string): Promise<Page> {
  if (!current || current.isClosed()) throw new Stop("step-not-done");
  const opened: OpenedPage = current;
  const navigations = opened[NAVIGATIONS]!;
  await navigations.told();
  if (current.isClosed()) throw new Stop("step-not-done");
  if (current.url() !== `${origin}${path}` || navigations.unknown || navigations.elsewhere || navigations.documents !== navigations.atOpen || navigations.worlds !== navigations.worldsAtOpen) throw new Stop("address-not-bound");
  return current;
}

/**
 * Whether the one write of an `act` came from the page the engine opened, by
 * what the browser says of the request itself and not by when anything was
 * heard. A request a script sends carries the browser's name for its document
 * and that document's address at the time: they must be the opened document
 * and the bound address, in the main frame. A request that is itself a
 * navigation (a form sent) names the document it is loading, so it is taken
 * only if, when the browser told of it, the opened document was still the
 * page's, and only from a page that had no frame and no other page beside it
 * when the act began and has had none since, since either could send a form
 * into it. In both cases
 * the page must not have been at another address by then. Writes the binding
 * lists as background are passed over. Anything else, a write the browser
 * does not tell of on this channel included (one from a worker), is not
 * attributed. What this cannot tell: script of a frame or of another page
 * that calls the opened document's own functions to send (`parent.fetch`);
 * the browser names the opened document for such a request.
 */
function writeAttributed(page: Page, since: number, origin: string, path: string, write: { method: string; path: string }, background: Binding["background"], alone: boolean): boolean {
  const navigations = (page as OpenedPage)[NAVIGATIONS]!;
  const address = `${origin}${path}`;
  const told = navigations.writes.slice(since).filter((entry) => {
    try {
      const url = new URL(entry.url);
      if (url.origin !== origin) return false;
      return !background.some((listed) => listed.method === entry.method && listed.path === url.pathname && url.search === "");
    } catch {
      return true;
    }
  });
  if (told.length !== 1) return false;
  const entry = told[0]!;
  let url: URL;
  try {
    url = new URL(entry.url);
  } catch {
    return false;
  }
  if (entry.method !== write.method || `${url.pathname}${url.search}` !== write.path || !entry.main) return false;
  // The page's script still ran in the world of the document that was opened when the browser told of the write,
  // and the page had not been anywhere else by then, there and back included, nor opened its document anew.
  if (entry.worldsThen !== navigations.worldsAtOpen || entry.elsewhereThen) return false;
  // A form that is sent names the document it loads, not the one that sent it: a frame of the page, or another
  // page of the context, can send one into this page. So it is taken only from a page that had neither.
  if (entry.navigation) return alone && entry.mainLoaderThen === navigations.loader;
  return entry.loader === navigations.loader && entry.documentUrl === address;
}

/** How many frames and windows a page has ever had beside it, as far as the browser has told. */
function othersOf(page: Page): number {
  return (page as OpenedPage)[NAVIGATIONS]!.others;
}

/** How many windows a page has opened, as far as the browser has told. */
function windowsOf(page: Page): number {
  return (page as OpenedPage)[NAVIGATIONS]!.windows;
}

/** How many writes the browser has told of for a page so far: where an act's own begin. */
const writesTold = (page: Page): number => (page as OpenedPage)[NAVIGATIONS]?.writes.length ?? 0;

function find(page: Page, locator: BoundLocator): Locator {
  if (locator.by === "testid") return page.getByTestId(locator.value);
  return page.getByRole(locator.role as Parameters<Page["getByRole"]>[0], { name: locator.name, exact: true, includeHidden: true });
}

type Facts = { displayed: boolean; value: boolean; secret: boolean; text: string; places: [number, number, string | null][] };
/**
 * The element that was looked at, held for an action: `act` runs a function on
 * that very node, in the engine's own world of the document it was found in.
 * If the document is no longer there, nothing is done and the answer is
 * "gone". Nothing here finds the element again.
 */
type Bound = { act(functionDeclaration: string, ...values: (string | null)[]): Promise<string>; release(): Promise<void> };
/** `asked` and `answered`: the instants just before and just after the element was asked for its text and the rest. */
type Shown = { found: Locator; facts: Facts; bound?: Bound; asked: number; answered: number };

/**
 * Version 2: what the engine keeps of a page it samples a reading on, from one sample to the next, so that a sample
 * does no more than it must. Nothing it keeps stands in for anything a sample proves (see `displayed`).
 * - `scrolled`: the element has been scrolled to on this page. A later sample scrolls to it only where its look
 *   does not find the element displayed (see `sampleOf`).
 * - `session` and `world`: the debugging session, and the engine's world in the page with its document there. Made
 *   once, and made again, both, when the page's main frame navigates (`stale`) or the world is found gone.
 * - `place`: where in the document the locator's element was at the last sample that found it displayed. Let go
 *   when the page's main frame navigates, and at a sample whose scrolling moved the view.
 */
type Reader = { scrolled: boolean; stale: boolean; session?: CDPSession; world?: { contextId: number; document: string }; place?: string; onNavigated: (frame: unknown) => void };
const READERS = new WeakMap<Page, Reader>();

/** The reader of `page`, made at its first sample. */
function readerOf(page: Page): Reader {
  const kept = READERS.get(page);
  if (kept) return kept;
  const reader: Reader = { scrolled: false, stale: false, onNavigated: (frame) => void (frame === page.mainFrame() && ((reader.stale = true), (reader.place = undefined))) };
  page.on("framenavigated", reader.onNavigated);
  READERS.set(page, reader);
  return reader;
}

/** Lets go of what the reader of `page` holds, if it has one: before the page is closed. */
async function letReaderGo(page: Page): Promise<void> {
  const reader = READERS.get(page);
  if (!reader) return;
  READERS.delete(page);
  page.off("framenavigated", reader.onNavigated);
  await reader.session?.detach().catch(() => {});
}

/**
 * The reader's session, and its world with the document there: as kept, if the world is still there and the page
 * has not navigated since they were made; otherwise both made anew. The world is asked whether it is there through
 * the document held in it, which no other world can answer for.
 */
async function worldOf(page: Page, reader: Reader): Promise<{ cdp: CDPSession; contextId: number; document: string }> {
  if (reader.session && reader.world && !reader.stale) {
    const cdp = reader.session;
    const world = reader.world;
    const there = await cdp.send("Runtime.callFunctionOn", { objectId: world.document, functionDeclaration: "function () { return true; }", returnByValue: true }).then((answer) => answer.result.value === true, () => false);
    if (there) return { cdp, ...world };
  }
  await reader.session?.detach().catch(() => {});
  reader.session = undefined;
  reader.world = undefined;
  reader.stale = false;
  const cdp = await page.context().newCDPSession(page);
  reader.session = cdp;
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id });
  const document = (await cdp.send("Runtime.evaluate", { expression: "document", contextId: executionContextId })).result.objectId;
  if (!document) throw new Stop("element-not-displayed");
  reader.world = { contextId: executionContextId, document };
  return { cdp, contextId: executionContextId, document };
}

/**
 * Version 2, after a look of a sample that did not scroll and did not find the element displayed: scrolls to the
 * element as every sample began before the reader was kept (counted first, as then: more than one is
 * `element-not-single`), and says whether that moved the view, by where the browser puts the visual viewport in
 * the document just before and just after. Where the element is not there to scroll to, cannot be scrolled to, or
 * the browser cannot say where the view is, it did not: the look stands as what the sample found. (Where only a box
 * inside the page scrolls, and not the view, the look stands too: that is the unverified way.)
 */
async function scrollMovedView(page: Page, locator: BoundLocator, reader: Reader): Promise<boolean> {
  const found = find(page, locator);
  const count = await found.count().catch(() => undefined);
  if (count !== undefined && count > 1) throw new Stop("element-not-single");
  if (count !== 1) return false;
  try {
    const { cdp } = await worldOf(page, reader);
    const view = async () => {
      const { cssVisualViewport } = await cdp.send("Page.getLayoutMetrics");
      return [cssVisualViewport.pageX, cssVisualViewport.pageY];
    };
    const before = await view();
    if (!(await found.scrollIntoViewIfNeeded({ timeout: 2_000 }).then(() => true, () => false))) return false;
    const after = await view();
    return [...before, ...after].every((at) => Number.isFinite(at)) && (before[0] !== after[0] || before[1] !== after[1]);
  } catch {
    // The browser could not answer: the reader's session and world are not trusted to be there for the next sample.
    reader.stale = true;
    return false;
  }
}

/**
 * The one element a locator names, displayed: exactly one match in the main
 * document counting hidden ones; a box of non-zero size; visible, and not
 * made unseen by anything about it or its ancestors; in the viewport after
 * scrolling to it; and it, or something inside it, is what the browser finds
 * at the centre of its box. For a reading (`wantText`), the same of every
 * piece of its text: what is read is what is drawn, with nothing over it.
 *
 * Everything is asked of ONE node, in an isolated world of the engine's own:
 * the node the locator found, and no other the page might put in its place
 * between two questions.
 *
 * With a `reader` (a sample of a version 2 reading, on a page sampled again and again), the element is scrolled
 * to at the first sample only (a later sample may scroll to it after this, see `sampleOf`); and the session and
 * world are the reader's. Where the locator's element is still
 * at the place the reader kept, it is not found again from its box: the browser library is not asked for the
 * box, nor the browser for what is at its centre. What proves it displayed is asked at every sample all the same,
 * of the element at that place: it has a box of non-zero size, is visible, its centre and every piece of its text
 * are in the viewport, and the browser's own hit test at its centre and at three places across every letter finds
 * it or its text (`FACTS_OF`, and `holds` below). An element scrolled out of view, covered, of no size, hidden or
 * moved since the sample before is not displayed so. Whether the sample then looks once more, after scrolling to
 * it, is `sampleOf`'s to say: only where that scrolling moves the view.
 */
async function displayed(page: Page, watch: Watch, locator: BoundLocator, deadline: number, wantText = false, keep = false, rest = true, reader?: Reader): Promise<Shown> {
  const found = find(page, locator);
  const single = async () => {
    const count = await found.count();
    if (count === 0) throw new Stop("element-missing");
    if (count > 1) throw new Stop("element-not-single");
  };
  await single();
  const scrolling = reader === undefined || !reader.scrolled;
  if (scrolling) {
    await found.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {
      throw new Stop("element-not-displayed");
    });
    if (reader) reader.scrolled = true;
  }
  // (A sample of a version 2 reading does not wait: its page was brought to rest when it was opened, and how
  // long a sample takes is not left to the page.)
  if (rest) await atRest(page, watch, deadline);
  // Counted again after anything that took time: the scrolling, the wait.
  if (scrolling || rest) await single();
  // The reader's place, if the locator's one element is the node there: it is the element, found as before.
  let place = reader?.place !== undefined && (await found.locator(`${ENGINE}=is:${reader.place}`).count().catch(() => 0)) === 1 ? reader.place : undefined;
  const box = place !== undefined ? undefined : await found.boundingBox({ timeout: 2_000 }).catch(() => null);
  if (box === null) throw new Stop("element-not-displayed");

  let session: CDPSession | undefined;
  try {
    let cdp: CDPSession;
    let executionContextId: number;
    /** The document, in the engine's world: the reader's, or asked for once the element's place is known. */
    let root: string | undefined;
    if (reader) ({ cdp, contextId: executionContextId, document: root } = await worldOf(page, reader));
    else {
      session = await page.context().newCDPSession(page);
      cdp = session;
      const { frameTree } = await cdp.send("Page.getFrameTree");
      ({ executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id }));
    }
    const { cssVisualViewport } = await cdp.send("Page.getLayoutMetrics");
    /** The node the browser's own hit test finds at a place in the viewport, in the engine's world; undefined if none. */
    const hitAt = async (x: number, y: number): Promise<string | undefined> => {
      // The browser takes this place counted from the top of the document, and finds only what is in the viewport.
      // Were that to change, the node found would not be the element, and the reading would be unverified.
      const hit = await cdp.send("DOM.getNodeForLocation", { x: Math.round(x + cssVisualViewport.pageX), y: Math.round(y + cssVisualViewport.pageY), includeUserAgentShadowDOM: false, ignorePointerEventsNone: true }).catch(() => undefined);
      if (!hit) return undefined;
      // A node of another document, such as a frame laid over the element, does not come into this world.
      const resolved = await cdp.send("DOM.resolveNode", { backendNodeId: hit.backendNodeId, executionContextId }).catch(() => undefined);
      return resolved?.object.objectId;
    };
    const call = async (objectId: string, functionDeclaration: string, args: object[]) => (await cdp.send("Runtime.callFunctionOn", { objectId, functionDeclaration, arguments: args, returnByValue: true })).result.value as unknown;

    // Which node is it? The node at the centre is it or lies inside it: one of that node's ancestors, then.
    if (box !== undefined) {
      const first = await hitAt(box.x + box.width / 2, box.y + box.height / 2);
      if (first === undefined) throw new Stop("element-not-displayed");
      const hitPath = await call(first, `function () { ${PATH_OF}\n return this.ownerDocument === document || this === document ? pathOf(this) : null; }`, []);
      if (typeof hitPath !== "string" || !/^[0-9s/]*$/.test(hitPath)) throw new Stop("element-not-displayed");
      const parts = hitPath === "" ? [] : hitPath.split("/");
      for (let length = parts.length; length > 0 && parts.length - length < 200; length--) {
        const candidate = parts.slice(0, length).join("/");
        if ((await found.locator(`${ENGINE}=is:${candidate}`).count()) === 1) {
          place = candidate;
          break;
        }
      }
    }
    if (place === undefined) throw new Stop("element-not-displayed");
    root ??= (await cdp.send("Runtime.evaluate", { expression: "document", contextId: executionContextId })).result.objectId!;
    const node = await cdp.send("Runtime.callFunctionOn", { objectId: root, functionDeclaration: NODE_AT, arguments: [{ value: place }] });
    const element = node.result.objectId;
    if (!element) throw new Stop("element-not-displayed");

    if (wantText) {
      // A tree of its own inside the element, a closed one too, or a document: it could draw beside the text.
      type Described = { shadowRoots?: unknown[]; contentDocument?: unknown; children?: Described[] };
      const { node: described } = (await cdp.send("DOM.describeNode", { objectId: element, depth: -1, pierce: true })) as { node: Described };
      const own = (at: Described): boolean => (at.shadowRoots?.length ?? 0) > 0 || at.contentDocument !== undefined || (at.children ?? []).some(own);
      if (own(described)) throw new Stop("element-not-displayed");
    }
    const asked = now();
    const facts = (await call(element, FACTS_OF, [{ value: wantText }])) as Facts;
    const answered = now();
    // Still the node the locator finds, and still at its place.
    if ((await found.count()) !== 1 || (await found.locator(`${ENGINE}=is:${place}`).count()) !== 1) throw new Stop("element-not-displayed");
    if (!facts || facts.displayed !== true || !Array.isArray(facts.places) || facts.places.length === 0) throw new Stop("element-not-displayed");
    // At every place: what the browser finds there is the element or inside it. Nothing lies over the text.
    // At a letter, it is the letter's own element, or the text itself: not something else inside the element, drawn over it.
    // Every place is asked, and every one must hold. The browser is asked about all of them at once: each question
    // only looks, and none depends on another's answer. (Asked one after another, the places of a long number, three
    // questions each, take long enough on a busy machine that the text is read too seldom to say it stayed.) Between
    // finding a place's node and asking where it lies, the browser answers the other places' questions too: so the
    // moment between the two, for every place, falls in one short time. A page that changes the nodes in that time
    // passes a place only where the node then found is at the place's holder's path (at a letter), or inside the
    // element (at its centre), as it could between any two questions asked one after another; the next read asks again.
    const holds = await Promise.all(
      facts.places.map(async ([x, y, holder]) => {
        const hit = await hitAt(x, y);
        if (hit === undefined) return false;
        return holder === null ? (await call(element, HOLDS, [{ objectId: hit }])) === true : (await call(hit, HOLDER_PATH, [])) === holder;
      }),
    );
    if (!holds.every((held) => held)) throw new Stop("element-not-displayed");
    if (reader) reader.place = place;
    if (!keep) return { found, facts, asked, answered };
    // An element held for an action has a session of its own, which goes with it: never a reader's.
    const kept = session;
    if (kept === undefined) throw new Error("no session of its own");
    session = undefined;
    return {
      found,
      facts,
      asked,
      answered,
      bound: {
        async act(functionDeclaration, ...values) {
          try {
            const answer = await kept.send("Runtime.callFunctionOn", { objectId: element, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true });
            return answer.exceptionDetails || typeof answer.result.value !== "string" ? "failed" : answer.result.value;
          } catch {
            // The world the node lived in is gone with its document.
            return "gone";
          }
        },
        release: async () => void (await kept.detach().catch(() => {})),
      },
    };
  } catch (error) {
    if (error instanceof Stop) throw error;
    // The browser could not answer: the reader's session and world are not trusted to be there for the next sample.
    if (reader) reader.stale = true;
    throw new Stop("element-not-displayed");
  } finally {
    await session?.detach().catch(() => {});
  }
}

/**
 * Types a text into the node this runs on, and nowhere else: no keyboard, no
 * focus that another document could hold. The value is set as the browser's
 * own setter sets it and the events a person's typing gives are sent, so that
 * a page that listens for them hears them. Runs in the engine's world.
 *
 * The page's own script runs during this, at each event. It can take the node
 * out of the document (into a frame's, a window's) while it does. So before
 * every thing done to the node it is asked again whether it is still in the
 * document it was examined in, and nothing more is done if it is not. What
 * was typed before it left is taken back. Script that holds the node can
 * read what is typed into it in any case: this keeps the engine from typing
 * anywhere else, not the application's own script from looking.
 */
const TYPE_INTO = `function (text, secret) {
  const el = this;
  const here = () => el.isConnected && el.ownerDocument === document && !!document.defaultView;
  if (!here()) return "gone";
  const kinds = ["", "text", "email", "password", "search", "tel", "url", "number"];
  let proto;
  if (el.localName === "input" && kinds.includes((el.getAttribute("type") || "").toLowerCase())) proto = HTMLInputElement.prototype;
  else if (el.localName === "textarea") proto = HTMLTextAreaElement.prototype;
  else return "not-a-field";
  if (el.matches(":disabled") || el.readOnly) return "not-a-field";
  // No more than a person could type into it.
  if (el.maxLength >= 0 && text.length > el.maxLength) return "not-set";
  const set = Object.getOwnPropertyDescriptor(proto, "value").set;
  el.focus();
  if (!here()) return "gone";
  // What kind of field it is, is asked now and not when it was looked at: a field may turn into one that holds a secret.
  if (secret && el.matches(secret)) return "secret";
  // A page may refuse what is about to be typed; then nothing is.
  const allowed = el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "insertText", data: text }));
  if (!here()) return "gone";
  if (!allowed) return "not-set";
  if (secret && el.matches(secret)) return "secret";
  set.call(el, text);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  if (!here()) { set.call(el, ""); return "gone"; }
  el.dispatchEvent(new Event("change", { bubbles: true }));
  if (!here()) { set.call(el, ""); return "gone"; }
  return el.value === text ? "done" : "not-set";
}`;

/**
 * Presses and releases on the node this runs on and clicks it, as a person's
 * click would in that sequence, without a pointer that another document could
 * be under by then. Runs in the engine's world. As with typing, the node is
 * asked before every event whether it is still in the document it was
 * examined in; and it is not pressed if a person could not press it.
 */
const ACT_ON = `function () {
  const el = this;
  const here = () => el.isConnected && el.ownerDocument === document && !!document.defaultView;
  if (!here()) return "gone";
  if (el.matches(":disabled") || getComputedStyle(el).pointerEvents === "none") return "disabled";
  const box = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, button: 0 };
  const steps = [
    () => el.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerId: 1, isPrimary: true, buttons: 1 })),
    () => el.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 })),
    () => { if (typeof el.focus === "function") el.focus(); },
    () => el.dispatchEvent(new PointerEvent("pointerup", { ...at, pointerId: 1, isPrimary: true })),
    () => el.dispatchEvent(new MouseEvent("mouseup", at)),
    () => el.click(),
  ];
  for (const step of steps) {
    if (!here()) return "gone";
    if (el.matches(":disabled")) return "disabled";
    step();
  }
  return here() ? "done" : "gone";
}`;

/**
 * The number a displayed element shows, read from its one node; and the same again after a moment, or it is not at
 * rest. Version 2: `want` is the number the reading is expected to show, if one is (see `sampledTooSeldom`).
 */
async function readShown(page: Page, watch: Watch, origin: string, reading: Reading, deadline: number, drawMs?: number, lastRead?: { begun: number }, want?: string): Promise<string> {
  if (drawMs !== undefined) {
    // Version 2. A page that was not at rest by the end of its drawing time is not read at all.
    const end = (LOADED.get(page) ?? -Infinity) + drawMs;
    if (!(now() <= end)) throw new Stop("not-drawn-in-time");
    return sampledTo(page, watch, origin, reading, deadline, end, undefined, lastRead, want);
  }
  const read = () => sampleOf(page, watch, origin, reading, deadline, true);
  const value = await read();
  await sleep(CHECK_LIMITS.quietMs);
  if ((await read()) !== value) throw new Stop("page-not-at-rest");
  return value;
}

/** When the browser said a page the engine opened had loaded: what a drawing time is counted from. */
const LOADED = new WeakMap<Page, number>();

/**
 * One full reading under all the rules: one element, displayed, a place a value is shown, a number by the strict
 * grammar. With `rest`, the page is waited for to be at rest first, as version 1 reads; without, it is read as it is.
 */
async function sampleOf(page: Page, watch: Watch, origin: string, reading: Reading, deadline: number, rest: boolean, when?: { asked: number; answered: number; retaken?: true }): Promise<string> {
  // A sample of version 2 is one of many on its page: what the engine keeps of the page between them is its reader.
  const reader = rest ? undefined : readerOf(page);
  const look = () => displayed(page, watch, reading.locator, deadline, true, false, rest, reader);
  let shown: Shown;
  if (reader === undefined || !reader.scrolled) shown = await look();
  else {
    // Before the reader, every sample began by scrolling to the element if that was needed, and then looked once.
    // This look did not scroll. Where it finds the element displayed, that scroll would have been needed for
    // nothing, and the look is the sample. Where it does not, the element is scrolled to now as it was then:
    // if that does not move the view, it would not have moved it then either, and this look is the sample, not
    // displayed. If it moves the view, this look was taken where that sample would not have looked: the one
    // look that sample took, after its scroll, is taken now, and is the sample. Never more than one more.
    try {
      shown = await look();
    } catch (error) {
      if (!(error instanceof Stop) || error.reason !== "element-not-displayed" || !(await scrollMovedView(page, reading.locator, reader))) throw error;
      // Taken again: its first look found the element not displayed (see `sampledTooSeldom`). The place is chosen
      // anew from the element's box now, and again at the next sample.
      if (when) when.retaken = true;
      reader.place = undefined;
      try {
        shown = await look();
      } finally {
        reader.place = undefined;
      }
    }
  }
  const { facts, asked, answered } = shown;
  // When the text was read, for what counts the time between two reads of it.
  if (when) (when.asked = asked), (when.answered = answered);
  if (!facts.value) throw new Stop("element-not-a-value");
  // Still the page that was opened: nothing has taken it elsewhere while it was read.
  await pageAt(page, origin, reading.path);
  const value = readStrictNumber(String(facts.text).trim(), reading.valueKind, reading.unit);
  if (value === undefined) throw new Stop("reading-not-a-number");
  return value;
}

/** In a hold, what ended it: a sample that was another number, or what a sample found in place of a number, or that the engine could not look. */
class Differs extends Error {
  constructor(readonly found: string | UnverifiedReason) {
    super("differs");
  }
}

/**
 * Version 2. Samples a value on an open page that has been brought to rest, one sample after another at the
 * engine's interval, the last beginning at `end` or as soon after as the one before allows: the reading is the
 * number of that last sample, if `stayedNumber` says it stayed. A sample does not wait for the page: it reads
 * what is shown. One that finds the element missing, not displayed or not a number is a sample without a number,
 * and the sampling goes on; one that stops for another reason ends the reading with that reason.
 *
 * With `held`, the page has been read already and every sample to `end` must be that number: the first that is
 * not ends the sampling with `Differs`, and so does a stretch in which the engine could not look. That stretch
 * is counted from the last read of the reading that came before (`lastRead.begun`, as that reading left it):
 * what a page does between its reading and its hold is within the hold.
 *
 * Without `held`, `lastRead.begun` is set to when the last read of the reading began; and a reading that is not
 * clean only because the engine could not sample it often enough says so, where `want` is given (`sampledTooSeldom`).
 */
async function sampledTo(page: Page, watch: Watch, origin: string, reading: Reading, deadline: number, end: number, held?: string, lastRead?: { begun: number }, want?: string): Promise<string> {
  if (end > deadline) throw new Stop("time-ran-out");
  let lastFound: UnverifiedReason | undefined;
  const samples: DrawnSample[] = [];
  let next = now();
  /** When the first sample began. */
  let began: number | undefined;
  // When the engine last began to read the text. A hold that is not told is one in which the engine was not looking.
  let looked = held === undefined ? now() : (lastRead?.begun ?? Number.NaN);
  for (;;) {
    if (watch.wrong !== undefined) throw new Stop(watch.wrong);
    await sleepUntil(next);
    const started = now();
    began ??= started;
    if (started >= deadline) throw new Stop("time-ran-out");
    let value: string | undefined;
    let found: UnverifiedReason | undefined;
    lastFound = undefined;
    // A sample is more than the reading of the text (the element is found, and looked for under what covers it).
    // What counts between two reads is when the text itself was read: from just before it was asked for to just
    // after it was answered. A sample that found no number has no such instants, and counts as a whole.
    const when: { asked: number; answered: number; retaken?: true } = { asked: started, answered: Number.NaN };
    try {
      value = await sampleOf(page, watch, origin, reading, deadline, false, when);
    } catch (stop) {
      if (!(stop instanceof Stop) || (stop.reason !== "element-missing" && stop.reason !== "element-not-displayed" && stop.reason !== "reading-not-a-number")) throw stop;
      found = stop.reason;
      lastFound = found;
    }
    const over = now();
    const begun = value === undefined ? started : when.asked;
    const read = value === undefined ? over : when.answered;
    if (held !== undefined) {
      if (value !== held) throw new Differs(value ?? found!);
      if (lookedAway(looked, read, CHECK_LIMITS.slowMs)) throw new Differs("page-not-at-rest");
      looked = begun;
    } else {
      samples.push({ begun, read, ...(value === undefined ? {} : { value }), ...(when.retaken ? { retaken: true as const } : {}) });
    }
    if (started >= end) break;
    // The next at the interval, and the one that would begin just short of the end at the end.
    next = started + CHECK_LIMITS.sampleMs;
    if (next > end - CHECK_LIMITS.sampleMs / 2) next = Math.max(end, over);
  }
  if (held !== undefined) return held;
  const value = stayedNumber(samples, end, CHECK_LIMITS.stableMs, CHECK_LIMITS.slowMs);
  // Not clean. Where the last sample, at the end of the time, found no number at all, the reading says what it
  // found instead (no such element, one that is not displayed, text that is not a number): that says more than
  // that the page did not draw in time, and is treated the same wherever it matters. Where it found a number
  // that had not stayed, the page did not draw in time. (A sample in which the browser gave an error, or did not
  // place the element within two seconds, is itself reported as an element that is not displayed: under load that
  // reason can stand for an engine that could not keep reading. It is unverified either way.) Where every sample
  // found the expected number, from early enough, no look found the element not displayed, and only the engine's
  // reads were too far apart or too late, the reading says that instead.
  if (value === undefined) throw new Stop(lastFound ?? (sampledTooSeldom(samples, began ?? Number.NaN, end, want, CHECK_LIMITS.stableMs, CHECK_LIMITS.slowMs) ? "sampled-too-seldom" : "not-drawn-in-time"));
  if (lastRead) lastRead.begun = samples[samples.length - 1]!.begun;
  return value;
}

/**
 * Version 2: whether the engine went too long without reading the text, from when one read of it began
 * (`previousBegun`) to when the next had been made (`read`). A time that is no time is too long.
 */
export function lookedAway(previousBegun: number, read: number, gapMs: number): boolean {
  return !(read - previousBegun <= gapMs);
}

/**
 * One sample of a value: the instants just before and just after its text was read, and the number it found; or,
 * if it found no number, when the sample began and was over. `retaken`: the sample's first look, which did not
 * scroll, did not find the element displayed, and scrolling to it then moved the view, so the sample is the look
 * taken after that scroll (see `sampleOf`).
 */
export type DrawnSample = { readonly begun: number; readonly read: number; readonly value?: string; readonly retaken?: true };

/**
 * Version 2: the number a run of samples ends on, if it was the number at every read the engine made over the
 * moment, and the engine kept reading. The design's rule, and what a page that keeps the browser busy makes
 * necessary besides:
 *
 * - The last read began at `end` or later, and no more than `gapMs` later; and found a number.
 * - What the reading rests on is every sample that had been read within the moment before the last began, or
 *   since. Each is that same number. Something that is not a number never counts as the same.
 * - The engine kept reading over all of that: the first of those had been read no more than `gapMs` into the
 *   moment, and from the beginning of each read to the end of the next is no more than `gapMs` (so no read
 *   took longer than that itself).
 * - One of them, other than the last, had been read by `end`: the number was there before its time was over.
 *
 * This says what was read at those instants, at most `gapMs` apart. It does not say what was shown between
 * them. Samples before the moment may be anything. A time that is no time gives no number.
 */
export function stayedNumber(samples: readonly DrawnSample[], end: number, momentMs: number, gapMs: number): string | undefined {
  if (samples.some((sample) => !Number.isFinite(sample.begun) || !Number.isFinite(sample.read) || sample.read < sample.begun)) return undefined;
  const last = samples[samples.length - 1];
  if (last === undefined || last.value === undefined || !(last.begun >= end) || !(last.begun <= end + gapMs)) return undefined;
  const from = last.begun - momentMs;
  const rests = samples.filter((sample) => sample.read >= from);
  if (rests.length < 2 || !(rests[0]!.read <= from + gapMs)) return undefined;
  if (!rests.some((sample) => sample !== last && sample.read <= end)) return undefined;
  for (let index = 0; index < rests.length; index++) {
    const sample = rests[index]!;
    if (sample.value !== last.value || !(sample.read - sample.begun <= gapMs)) return undefined;
    if (index > 0 && lookedAway(rests[index - 1]!.begun, sample.read, gapMs)) return undefined;
  }
  return last.value;
}

/**
 * Version 2: whether a run of samples that `stayedNumber` gives no number for failed only because the engine did
 * not take its samples often enough. That is so when there was at least one sample, every sample found a number,
 * and that number is `want`, the one expected; and the first sample began (`began`) early enough that a sample
 * taken every `CHECK_LIMITS.sampleMs` from then, each in no time at all, would have met the rule: no later than
 * `gapMs` into the moment before `end`. What fails then is a stretch between two reads, a read that took too long,
 * or a last read that began too late. A sample that found another number, or none (the element missing, not
 * displayed, or not a number), or one whose first look found the element not displayed though it was then taken
 * again (`retaken`), or a first sample that began too late (the page came to rest late), is not this: wherever any
 * look in the reading found the element not displayed, the engine's own pace is not all that failed. With no
 * `want`, or a time that is no time (`began`, or when any sample began or was read), never.
 */
export function sampledTooSeldom(samples: readonly DrawnSample[], began: number, end: number, want: string | undefined, momentMs: number, gapMs: number): boolean {
  if (want === undefined || samples.length === 0 || !samples.every((sample) => sample.value === want && sample.retaken !== true)) return false;
  if (!Number.isFinite(began) || !samples.every((sample) => Number.isFinite(sample.begun) && Number.isFinite(sample.read))) return false;
  if (!(began <= end - momentMs + gapMs)) return false;
  return stayedNumber(samples, end, momentMs, gapMs) === undefined;
}

/**
 * One reading: a page the engine has just opened at the reading's path, with
 * nothing done in it; the one element, displayed, that is a place a value is
 * shown; its text; a number by the strict grammar. The page is closed again.
 * Returns the number in plain decimal form.
 */
async function readOnce(context: BrowserContext, watch: Watch, origin: string, reading: Reading, deadline: number, drawMs?: number, want?: string): Promise<string> {
  const page = await openPage(context, watch, origin, reading.path, deadline);
  try {
    const sentAtRest = watch.sent;
    const value = await readShown(page, watch, origin, reading, deadline, drawMs, undefined, want);
    if (drawMs !== undefined) await answeredBeforeClosing(watch, sentAtRest, deadline);
    return value;
  } finally {
    await letReaderGo(page);
    await closeByEngine(watch, page);
  }
}

/**
 * A reading that is held: read, and read again on the same page once the
 * approved settling time has passed since the page was opened. A value that an
 * application draws only after a while (a placeholder first) shows itself
 * here. Returns both values.
 */
async function readHeld(context: BrowserContext, watch: Watch, origin: string, reading: Reading, holdMs: number, deadline: number): Promise<[string, string]> {
  const page = await openPage(context, watch, origin, reading.path, deadline);
  try {
    const opened = now();
    const first = await readShown(page, watch, origin, reading, deadline);
    if (opened + holdMs > deadline) throw new Stop("time-ran-out");
    await sleepUntil(opened + holdMs);
    if (watch.wrong !== undefined) throw new Stop(watch.wrong);
    return [first, await readShown(page, watch, origin, reading, deadline)];
  } finally {
    await closeByEngine(watch, page);
  }
}

/**
 * The held reading of version 2: one page, kept open from its opening until the later of (its load, the drawing
 * time and the settling time) and (the last write and the settling time). Its first reading is made as any
 * reading is, at the end of the drawing time; from then to the end every sample must be that number, and the
 * last sample begins at its end. Returns the first reading and the last; or, if a sample in the hold was another
 * number or found no number, the first reading and that number or what was found instead.
 */
async function readHeldDrawn(context: BrowserContext, watch: Watch, origin: string, reading: Reading, drawMs: number, settleMs: number, lastWriteAt: number | undefined, deadline: number, want?: string): Promise<[string, string | UnverifiedReason]> {
  const page = await openPage(context, watch, origin, reading.path, deadline);
  try {
    const loaded = LOADED.get(page) ?? -Infinity;
    // When the last read of the first reading began: the hold counts from there, with nothing between unlooked at.
    const lastRead = { begun: Number.NaN };
    const sentAtRest = watch.sent;
    const first = await readShown(page, watch, origin, reading, deadline, drawMs, lastRead, want);
    const end = Math.max(loaded + drawMs + settleMs, (lastWriteAt ?? -Infinity) + settleMs);
    try {
      const last = await sampledTo(page, watch, origin, reading, deadline, end, first, lastRead);
      await answeredBeforeClosing(watch, sentAtRest, deadline);
      return [first, last];
    } catch (differs) {
      if (!(differs instanceof Differs)) throw differs;
      return [first, differs.found];
    }
  } finally {
    await letReaderGo(page);
    await closeByEngine(watch, page);
  }
}

/**
 * Version 2, once a reading has been made and before its page is closed. A page that sends reads of its own by
 * itself (one that asks its application again every second, say) has one under way much of the time, and a page
 * closed with a read under way ends the check as not at rest. So a page that has sent anything since it came to
 * rest, or has something under way, is given a short time: until what is under way has been answered, or, if
 * nothing is, until the next thing it sends has been. Then it is closed: for a page that asks again at a steady
 * pace, with the longest time before its next. (What is sent is counted for the whole context, not for the page.)
 *
 * Nothing is read here: the reading was made, at its time, and is what it was. Everything the page sends is
 * seen and counted as at any other time. A page that has sent nothing since it came to rest is not kept.
 */
async function answeredBeforeClosing(watch: Watch, sentAtRest: number, deadline: number): Promise<void> {
  if (watch.sent === sentAtRest && watch.inFlight.size === 0) return;
  const until = Math.min(deadline, now() + CHECK_LIMITS.answeredMs);
  // With something under way, its answer is waited for; with nothing, the next thing sent and its answer.
  const sentBefore = watch.inFlight.size > 0 ? -1 : watch.sent;
  while (now() < until && watch.wrong === undefined) {
    if (watch.inFlight.size === 0 && watch.sent !== sentBefore) return;
    await sleep(5);
  }
}
