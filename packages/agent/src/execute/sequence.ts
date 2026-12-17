import type { SequenceSafeguard } from "../schema.ts";

/**
 * Numbers taken from a sequence of texts as a page shows them. Code decides whether they run in one direction only
 * where the reading meets every safeguard (`decideSequence`); otherwise they are recorded as an observation, and the
 * direction is not judged.
 *
 * Each text gives one number: the only number it writes, or the one a pattern's capture marks. What cannot be read
 * without a guess is refused, never guessed:
 *  - a dash, a minus sign or a bracket that is not written directly against the digits, or a minus, CR or DR after
 *    them: either may make an amount negative, or the number part of a range;
 *  - a number written against letters ("950K", "1.5GB", "X200"), after a decimal mark with no digit before it
 *    (".5"), or as part of a reference, a fraction, a time or a date;
 *  - values whose words or units around the number differ ("500 MB" beside "1.5 GB", "2 days ago" beside
 *    "5 minutes ago", "$10 per month" beside "$100 per year"), unless every value carries the same sign or word just
 *    before its number, the same text after it (digits aside), and the same word such as "from", "was" or "monthly"
 *    just before it, or none;
 *  - "1,234" alone, which may be one thousand two hundred and thirty-four or one point two three four, unless another
 *    value of the same list, or the language the page declares, shows which mark is the decimal one.
 *
 * A refusal says which value, and of what kind its trouble is, and never quotes what the page shows: a list may be
 * of people, and a message goes to the run's logs, its results and the model.
 */

/** Marks that group digits and nothing else: apostrophes and the narrow spaces some locales use. */
const GROUPING_ONLY = "'\u2019\u00A0\u202F\u2009";
/** One number as it is written: digits, with grouping or decimal marks between digits. Its sign is read apart. */
const NUMBER = new RegExp(`\\d+(?:[.,${GROUPING_ONLY}]\\d+)*`, "gu");
const WHOLE_NUMBER = new RegExp(`^\\d+(?:[.,${GROUPING_ONLY}]\\d+)*$`, "u");
const MARK = new RegExp(`^[.,${GROUPING_ONLY}]$`, "u");
const LETTER = /\p{L}/u;
const DIGIT = /\d/;
/** What may stand between a sign and the digits it belongs to: a currency sign or a space. */
const BETWEEN = /[\p{Sc}\s]/u;
/** A minus sign written directly against the digits: the one sign that is read. */
const MINUS = /^[-\u2212]$/u;
/** Dashes, minus signs and opening brackets: before an amount, any of these may make it negative or part of a range. */
const DASH_OR_BRACKET = /^[-\u2010-\u2015\u2212(\uFF08]$/u;
/** Dashes and minus signs after an amount. */
const DASH = /^[-\u2010-\u2015\u2212]$/u;

const none = (why: string): Reading => ({ kind: "none", why });

type Mark = "." | ",";
const isMark = (c: string): c is Mark => c === "." || c === ",";

/** Where a number is written in its text. */
export type Place = { start: number; end: number };

/**
 * What surrounds the number: the words and signs around it (`rest`); its unit (`unit`), which is the sign or word
 * just before it and the whole text after it, digits masked; and the word just before it (`lead`).
 */
type Kind = { unit: string; rest: string; lead: string };

/**
 * Words that, just before an amount, change what it means: a starting price ("from", "starting at"), an earlier
 * price, a saving, a limit, a share. Values of one list are of one kind only if each has the same such word, or none.
 */
const QUALIFIERS = new Set([
  "about", "after", "approx", "approximately", "around", "at", "average", "avg", "before", "compare", "deposit", "each", "est", "estimated", "excl",
  "excluding", "extra", "from", "incl", "including", "just", "less", "list", "max", "maximum", "min", "minimum", "more", "now", "off", "only",
  "orig", "original", "over", "per", "plus", "reg", "regular", "rrp", "msrp", "sale", "save", "start", "starting", "subtotal", "than", "to",
  "total", "under", "up", "was",
  // A period the amount is for: "monthly $10" and "yearly $100" are not of one kind.
  "annual", "annually", "daily", "day", "hour", "hourly", "month", "monthly", "night", "nightly", "week", "weekly", "year", "yearly",
]);

/** A number read from one text, or why it cannot be read alone. */
export type Reading =
  | ({ kind: "number"; value: number; decimal?: Mark; grouping?: Mark } & Kind)
  | ({ kind: "either"; mark: Mark; asDecimal: number; asGrouping: number } & Kind)
  | { kind: "none"; why: string };

/** A word as values of one kind may write it: in lower case, and without the plural "s" of a longer word. */
const stem = (word: string) => {
  const lower = word.toLowerCase();
  return lower.length >= 4 && lower.endsWith("s") ? lower.slice(0, -1) : lower;
};
const stems = (text: string) => text.replace(/\p{L}+/gu, (word) => stem(word)).replace(/\s+/g, " ").trim();

/**
 * The number one text gives, as far as the text alone settles it. `at`, where a pattern picked the number out, says
 * where; without it the text must write exactly one number. `own`, where the text is more than the element that
 * holds the value, says where that element's text is: a word before the number counts as its unit, and words around
 * it count as the value's own, only within it. Signs before it, and the text after it, count wherever they are.
 */
export function readOne(text: string, at?: Place, own?: Place): Reading {
  let start: number;
  let end: number;
  if (at) {
    const written = text.slice(at.start, at.end);
    if (!WHOLE_NUMBER.test(written)) return none("gives something other than one number as written where the pattern picks the number");
    // The capture must take the whole number: not the "1" of "1,299", nor the "299" of it.
    const before = text[at.start - 1] ?? "";
    const after = text[at.end] ?? "";
    if (DIGIT.test(before) || (MARK.test(before) && DIGIT.test(text[at.start - 2] ?? "")) || DIGIT.test(after) || (MARK.test(after) && DIGIT.test(text[at.end + 1] ?? ""))) {
      return none("writes a longer number than the one the pattern picks out of it");
    }
    start = at.start;
    end = at.end;
  } else {
    const found = [...text.matchAll(NUMBER)];
    if (found.length === 0) return none("states no number");
    if (found.length > 1) return none(`states ${found.length} numbers`);
    start = found[0]!.index;
    end = start + found[0]![0].length;
  }
  const written = text.slice(start, end);
  const against = text[start - 1] ?? "";
  const next = text[end] ?? "";
  if (LETTER.test(against) || LETTER.test(next)) return none("writes its number against letters, which may make it part of a name or change its scale");
  if (against === "." || against === "#") return none("writes its number directly after a point or a number sign, which makes it a decimal part with no whole number or a reference");
  if (((against === "/" || against === ":") && DIGIT.test(text[start - 2] ?? "")) || ((next === "/" || next === ":") && DIGIT.test(text[end + 1] ?? ""))) {
    return none("writes its number as part of a fraction, a ratio, a time or a date");
  }
  // A sign or a bracket before the number, directly or across a currency sign or a space.
  let from = start;
  while (from > 0 && BETWEEN.test(text[from - 1]!)) from -= 1;
  const lead = text[from - 1] ?? "";
  let sign = 1;
  let numberStart = start;
  if (MINUS.test(lead) && from === start) {
    const beforeSign = text[from - 2] ?? "";
    if (DIGIT.test(beforeSign)) return none("writes a range or a date");
    if (LETTER.test(beforeSign)) return none("writes its number as part of a name or a reference");
    sign = -1;
    numberStart = from - 1;
  } else if (DASH_OR_BRACKET.test(lead)) {
    return none(`has a dash, a minus sign or a bracket before its amount${from === start ? "" : " across a currency sign or a space"}, which may make it negative or part of a range`);
  }
  let to = end;
  while (to < text.length && BETWEEN.test(text[to]!)) to += 1;
  const trail = text[to] ?? "";
  if (DASH.test(trail)) return none("has a dash or a minus sign after its amount, which may make it negative or part of a range");
  if (/^(?:cr|dr)\b/i.test(text.slice(to))) return none("marks its amount as a credit or a debit");

  // The unit: currency signs just before the number, else the word just before it; and everything after it, with
  // any digits there masked. "$10 per month" and "$100 per year" differ after their numbers, so they are not of
  // one kind; "$10 (save 5%)" and "$12 (save 7%)" are.
  const signsBefore = text.slice(from, start).replace(/\s+/g, "");
  const ownStart = own ? Math.min(own.start, from) : 0;
  const wordBefore = signsBefore === "" && from < start ? (/(\p{L}+)$/u.exec(text.slice(ownStart, from))?.[1] ?? "") : "";
  const after = stems(text.slice(end).replace(/\d+/g, "#"));
  const unit = `${stems(signsBefore || wordBefore)}|${after}`;
  const wordLeading = stem(/(\p{L}+)[^\p{L}\p{N}]*$/u.exec(text.slice(0, Math.min(from, numberStart)))?.[1] ?? "");
  const rest = stems(`${text.slice(Math.min(ownStart, numberStart), numberStart)}\u2063${text.slice(end)}`);

  const parsed = parse(written);
  if (parsed.kind === "none") return parsed;
  if (parsed.kind === "either") return { ...parsed, asDecimal: sign * parsed.asDecimal, asGrouping: sign * parsed.asGrouping, unit, rest, lead: wordLeading };
  return { ...parsed, value: sign * parsed.value, unit, rest, lead: wordLeading };
}

/** The digits and marks of one number, as far as they settle which mark is the decimal one. */
function parse(token: string): { kind: "number"; value: number; decimal?: Mark; grouping?: Mark } | { kind: "either"; mark: Mark; asDecimal: number; asGrouping: number } | { kind: "none"; why: string } {
  const digits = token.split(/[^\d]/);
  const separators = token.replace(/\d+/g, "").split("").filter(Boolean);
  if (separators.length === 0) return { kind: "number", value: Number(token) };

  const marks = separators.filter(isMark);
  const kinds = [...new Set(marks)];
  let decimal: Mark | undefined;
  if (kinds.length === 2) {
    // Both marks: the last separator is the decimal one, and it is there once.
    const last = separators[separators.length - 1]!;
    if (!isMark(last) || marks.filter((m) => m === last).length !== 1) return { kind: "none", why: "writes its number with marks that do not group digits in one way" };
    decimal = last;
  } else if (kinds.length === 1) {
    const mark = kinds[0]!;
    const last = separators[separators.length - 1]!;
    const after = digits[digits.length - 1]!;
    if (marks.length > 1) {
      decimal = undefined; // a mark used more than once groups digits
    } else if (last !== mark) {
      return { kind: "none", why: "writes its number with a mark that does not group digits in one way" };
    } else if (after.length !== 3 || separators.length > 1 || !/^[1-9]\d{0,2}$/.test(digits[0]!)) {
      // Not followed by a group of three, other marks already group the digits, or a whole part that no grouping
      // writes (0, a leading 0, or more than three digits): the mark is a decimal one.
      decimal = mark;
    } else {
      const whole = digits.slice(0, -1).join("");
      return { kind: "either", mark, asDecimal: Number(`${whole}.${after}`), asGrouping: Number(`${whole}${after}`) };
    }
  }
  const grouping: Mark | undefined = kinds.find((k) => k !== decimal);
  // Every group after the first, up to a decimal mark, has three digits; the first has one to three and no leading 0.
  const groups = decimal ? digits.slice(0, -1) : digits;
  if (groups.length > 1 && (!/^[1-9]\d{0,2}$/.test(groups[0]!) || groups.slice(1).some((g) => g.length !== 3))) {
    return { kind: "none", why: "writes its number with digits grouped unevenly" };
  }
  const value = Number(`${groups.join("")}${decimal ? `.${digits[digits.length - 1]}` : ""}`);
  if (!Number.isFinite(value)) return { kind: "none", why: "writes a number too large to use" };
  return { kind: "number", value, ...(decimal ? { decimal } : {}), ...(grouping ? { grouping } : {}) };
}

/** The decimal and grouping marks of a language, as the runtime's own locale data has them. */
function marksOf(language: string | undefined): { decimal: string; group: string } | undefined {
  if (!language || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(language)) return undefined;
  try {
    const parts = new Intl.NumberFormat(language).formatToParts(12345.6);
    const decimal = parts.find((p) => p.type === "decimal")?.value;
    const group = parts.find((p) => p.type === "group")?.value;
    return decimal && group ? { decimal, group } : undefined;
  } catch {
    return undefined;
  }
}

/** One value of a sequence: its text, where its number is, if that is known, and where its own element's text is. */
export type Written = string | { text: string; at?: Place; own?: Place };

/**
 * The number each text gives. Refused, with the reason, when any text gives none or several, when the values are
 * not of one kind, or when a value could be read two ways and neither the rest of the list nor the page's declared
 * language settles which mark it uses for decimals. `settledBy` says when the language settled one.
 */
export function readNumbers(written: readonly Written[], language?: string): { values: number[]; settledBy?: "language" } | { refused: string } {
  const texts = written.map((w) => (typeof w === "string" ? w : w.text));
  const readings = written.map((w) => (typeof w === "string" ? readOne(w) : readOne(w.text, w.at, w.own)));
  const none = readings.findIndex((r) => r.kind === "none");
  if (none >= 0) return { refused: `value ${none + 1} of ${texts.length} ${(readings[none] as { why: string }).why}` };
  const kinds = readings as Exclude<Reading, { kind: "none" }>[];
  // Of one kind: the same words around every number, or else the same unit next to every one.
  const sameRest = kinds.every((r) => r.rest === kinds[0]!.rest);
  const sameUnit = kinds[0]!.unit !== "|" && kinds.every((r) => r.unit === kinds[0]!.unit);
  if (!sameRest && !sameUnit) {
    const other = kinds.findIndex((r) => r.rest !== kinds[0]!.rest || r.unit !== kinds[0]!.unit);
    return {
      refused: `value ${other + 1} of ${texts.length} is written with other words or another unit around its number than value 1, so the values may not be of one kind (a unit, a scale or a word such as "from" changes what a number means)`,
    };
  }
  // The same unit everywhere, but other words: a word just before the amount such as "from" or "was" still changes it.
  const qualifier = (r: Exclude<Reading, { kind: "none" }>) => (QUALIFIERS.has(r.lead) ? r.lead : "");
  const unlike = kinds.findIndex((r) => qualifier(r) !== qualifier(kinds[0]!));
  if (!sameRest && unlike >= 0) {
    const [one, two] = [qualifier(kinds[unlike]!), qualifier(kinds[0]!)];
    const which = !two ? "a qualifying word just before its amount where value 1 has none" : !one ? "no qualifying word just before its amount where value 1 has one" : "another qualifying word just before its amount than value 1";
    return {
      refused: `value ${unlike + 1} of ${texts.length} has ${which}, which changes what the amount means (a starting price, an earlier price, a limit)`,
    };
  }
  // What the unambiguous values say about the list's decimal mark.
  const decimals = new Set<Mark>();
  for (const r of kinds) {
    if (r.kind !== "number") continue;
    if (r.decimal) decimals.add(r.decimal);
    if (r.grouping) decimals.add(r.grouping === "," ? "." : ",");
  }
  const marks = decimals.size === 0 ? marksOf(language) : undefined;
  let settledBy: "language" | undefined;
  const values: number[] = [];
  for (const [i, r] of kinds.entries()) {
    if (r.kind === "number") {
      values.push(r.value);
      continue;
    }
    if (decimals.size === 1) {
      values.push([...decimals][0] === r.mark ? r.asDecimal : r.asGrouping);
      continue;
    }
    if (marks && (marks.decimal === r.mark || marks.group === r.mark)) {
      values.push(marks.decimal === r.mark ? r.asDecimal : r.asGrouping);
      settledBy = "language";
      continue;
    }
    return {
      refused: `value ${i + 1} of ${texts.length} writes one mark that may group its digits or mark its decimals, and ${decimals.size === 0 ? "no other value, nor a language the page declares, shows" : "the other values disagree about"} which mark the list uses for decimals`,
    };
  }
  return { values, ...(settledBy ? { settledBy } : {}) };
}

/** Where the only number a text writes is, if it writes exactly one. */
export function onlyNumber(text: string): Place | undefined {
  const found = [...text.matchAll(NUMBER)];
  return found.length === 1 ? { start: found[0]!.index, end: found[0]!.index + found[0]![0].length } : undefined;
}

/**
 * Words that, on an amount's own line and before it, introduce it as an earlier amount or a saving: "Was $24.00",
 * "Save $6.00", "List price $30". English only.
 *
 * The list only ever relaxes a refusal; it can never make a wrong reading. An item that shows a second amount of the
 * kind read is refused (`valueInItem`), because which of the two the item states cannot be told. An amount this list
 * introduces is let through, as not the item's value; any other word, such as an earlier amount introduced in another
 * language, leaves it a second amount, and the item refused. A value read that the list itself introduces is refused.
 * So a word missing from the list costs a reading, and no word on it can turn a wrong value into a verdict.
 */
export const EARLIER_AMOUNT_WORDS: readonly string[] = ["was", "save", "rrp", "msrp", "list", "regular", "original", "compare", "before", "previously"];
/** Any of `EARLIER_AMOUNT_WORDS`, as a whole word, in any case. */
export const EARLIER_AMOUNT = new RegExp(`(?<!\\p{L})(?:${EARLIER_AMOUNT_WORDS.join("|")})(?!\\p{L})`, "iu");

/**
 * Words with which a page marks an item it was paid to show, in the generic terms any page uses, as a whole word. An
 * item carries the mark where a label of its own says only one of these words, where its accessible name or title
 * holds one, or where an attribute of it or inside it is named for one (`data-` and the word). Such an item is not one
 * of the list's own, and a list's direction is decided without it (`decideSequence`).
 *
 * The list only ever holds a decision back: a marked item is left out only where leaving it out does not change the
 * outcome, so a word missing from it, or an item marked that is the list's own, can never turn a reading into a verdict
 * it would not otherwise have.
 */
export const ADVERTISING_WORDS: readonly string[] = ["sponsored", "ad", "ads", "advert", "advertisement", "promoted"];

/** What one item shows, line by line, and where the text of the element that holds its value is. */
export type Shown = { text: string; own: Place };

/** A currency sign written against a number, or across one space; one that leads into the next number is that number's. */
const CURRENCY_BEFORE = /\p{Sc}[ \u00A0]?$/u;
const CURRENCY_AFTER = /^[ \u00A0]?\p{Sc}(?![ \u00A0]?\d)/u;

/** How an amount is written: with a currency sign or not, and with how many decimals (one or two, or none). */
function formOf(text: string, at: Place): { currency: boolean; decimals: number } {
  const written = text.slice(at.start, at.end);
  return {
    currency: CURRENCY_BEFORE.test(text.slice(0, at.start)) || CURRENCY_AFTER.test(text.slice(at.end)),
    decimals: /[.,](\d{1,2})$/.exec(written)?.[1]?.length ?? 0,
  };
}

/**
 * Whether a character at `i` divides a line into parts that say different things: a middle dot, a bar or a bullet; a
 * comma followed by a space; a dash with a space on each side, unless numbers stand on both sides of it, as in a
 * range ("$10 – $20"). A line break always does, and so does the end of a table's cell, which the item's text
 * writes as one.
 */
function separatesAt(text: string, i: number): boolean {
  const c = text[i]!;
  if (c === "\n" || c === "\u00B7" || c === "|" || c === "\u2022") return true;
  if (c === "," && text[i + 1] === " ") return true;
  if ((c === "\u2014" || c === "\u2013") && text[i - 1] === " " && text[i + 1] === " ") {
    const before = text.slice(0, i).trimEnd();
    const after = text.slice(i + 1).trimStart();
    return !(DIGIT.test(before[before.length - 1] ?? "") && /^[\p{Sc}\d]/u.test(after));
  }
  return false;
}

/** The words that introduce an amount at `at`: back from it to the line's start, a separator or the number before. */
function introOf(text: string, at: Place, numbers: readonly Place[]): string {
  let from = at.start;
  while (from > 0 && !separatesAt(text, from - 1) && !numbers.some((n) => n !== at && n.end === from)) from -= 1;
  return text.slice(from, at.start);
}

/**
 * The value of one item, read from what the item shows (`shown`: its text, or for a table its cell's, line by line),
 * once the item is known to state one value of the kind read. `number` is where the number read stands in it.
 *
 * Refused, with the reason, when the item shows a second amount of the same kind (with a currency sign if the value
 * has one, or else with as many decimals) that no word of `EARLIER_AMOUNT_WORDS` introduces on its line, or when the
 * value read is itself so introduced: which amount the item states cannot then be told.
 *
 * Otherwise `written` is what the value's number is read from: the part of its line between the separators around it
 * (`separatesAt`), and so its unit runs from the number to the next separator, whatever element holds it. `raw` is
 * the number with its unit: the signs, or the one word, before it, and the text after it in that part of the line.
 */
export function valueInItem(shown: Shown, number: Place): { written: { text: string; at: Place; own: Place }; raw: string } | { refused: string } {
  // A line break inside the value's own element does not end its unit.
  const text = shown.text.slice(0, shown.own.start) + shown.text.slice(shown.own.start, shown.own.end).replace(/\n/g, " ") + shown.text.slice(shown.own.end);
  const numbers: Place[] = [...text.matchAll(NUMBER)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const value = numbers.find((n) => n.start <= number.start && n.end >= number.end) ?? number;
  const form = formOf(text, number);
  const earlier = EARLIER_AMOUNT.exec(introOf(text, value, numbers));
  if (earlier) return { refused: "reads an amount its line introduces as an earlier one or a saving, not the amount the item states" };
  for (const other of numbers) {
    if (other === value) continue;
    const kind = formOf(text, other);
    const same = form.currency ? kind.currency : !kind.currency && kind.decimals === form.decimals;
    if (!same || EARLIER_AMOUNT.test(introOf(text, other, numbers))) continue;
    return {
      refused: "shows a second amount of the kind read beside the value read, and nothing on its line introduces it as an earlier one, so which amount the item states cannot be told",
    };
  }
  let start = number.start;
  while (start > 0 && !separatesAt(text, start - 1)) start -= 1;
  let end = number.end;
  while (end < text.length && !separatesAt(text, end)) end += 1;
  while (start < number.start && /\s/.test(text[start]!)) start += 1;
  while (end > number.end && /\s/.test(text[end - 1]!)) end -= 1;
  const part = text.slice(start, end);
  const at = { start: number.start - start, end: number.end - start };
  const own = { start: Math.max(0, shown.own.start - start), end: Math.min(part.length, Math.max(0, shown.own.end - start)) };
  // The number with its unit, and nothing else of the item: the signs before it, or else one word of its own element.
  let from = at.start;
  while (from > 0 && /[\p{Sc}\s\-\u2212]/u.test(part[from - 1]!)) from -= 1;
  if (from === at.start || part.slice(from, at.start).trim() === "") {
    const word = /(\p{L}+)\s*$/u.exec(part.slice(Math.min(own.start, at.start), at.start));
    from = word ? at.start - word[0].length : at.start;
  }
  return { written: { text: part, at, own }, raw: part.slice(from).trim() };
}

/**
 * Whether the only value that breaks the direction is the first or the last, and adds up all the others, within what
 * rounding to the decimals shown allows: a total read as if it were an item. Which end, or undefined.
 */
export function totalAtEnd(values: readonly number[], direction: "ascending" | "descending", decimals: number): "first" | "last" | undefined {
  const n = values.length;
  if (n < 3) return undefined;
  const breaks: number[] = [];
  for (let i = 0; i + 1 < n; i += 1) {
    const step = values[i + 1]! - values[i]!;
    if (direction === "ascending" ? step < 0 : step > 0) breaks.push(i);
  }
  if (breaks.length !== 1) return undefined;
  const at = breaks[0] === 0 ? 0 : breaks[0] === n - 2 ? n - 1 : -1;
  if (at < 0) return undefined;
  const others = values.reduce((sum, v, i) => (i === at ? sum : sum + v), 0);
  // Each value shown may be rounded by half a unit of its last decimal; so may their sum.
  const slack = 0.5 * 10 ** -decimals * (n - 1) + 1e-9;
  return Math.abs(others - values[at]!) <= slack ? (at === 0 ? "first" : "last") : undefined;
}

/** A box as the page lays an item out. */
export type Box = { top: number; left: number; bottom: number; right: number };

/**
 * Where the sequence the page shows its items in departs from the sequence its document holds them in, as the
 * 0-based index of the earlier item of the first such pair. Shown means read as a person reads a page: line by line
 * from the top, and along a line in the direction of the text. Undefined when the two agree.
 */
export function shownOutOfSequence(boxes: readonly Box[], rightToLeft: boolean): number | undefined {
  const slack = 2;
  for (let i = 0; i + 1 < boxes.length; i += 1) {
    const a = boxes[i]!;
    const b = boxes[i + 1]!;
    const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const sameLine = overlap > 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top);
    const after = sameLine ? (rightToLeft ? b.right <= a.left + slack : b.left >= a.right - slack) : b.top >= a.bottom - slack;
    if (!after) return i;
  }
  return undefined;
}

/** A safeguard a reading of a list did not meet, with fixed words that say why and quote nothing the page shows. */
export type SequenceUnmet = { safeguard: SequenceSafeguard; detail: string };

/** At least this many values before a direction is decided: two values run one way or the other whatever the list does. */
export const SEQUENCE_DECIDED_LEAST = 3;

/**
 * What code decides of the values read from one list for a check of its direction (owner's decision of 14 December
 * 2026). The direction is the expectation, and the requirement states it; code compares each value with the one before
 * it, and nothing else decides. Decided only where the reading meets every safeguard:
 *
 *  - every item the list holds was read (`items` against the values read): an item hidden, or moved out of sight,
 *    may be the one out of sequence;
 *  - the values themselves showed which mark is the decimal one (`settledByLanguage` false): a list read the other way
 *    could run in another direction, and the language a page declares is not always the one its numbers are written in;
 *  - the target that found the values names none of them (`circular` undefined);
 *  - at least SEQUENCE_DECIDED_LEAST values, and not all the same. A reading of fewer, or of one value repeated, is
 *    refused before this, and is held back here as well;
 *  - the direction does not break only at an end of the list: where the one value out of the direction is the first
 *    or the last, it may be an item of another kind set there (one placed first to be seen, or a total that is not a
 *    sum of the others), which a reading cannot tell from an item out of place. Such a reading never fails;
 *  - an item that carries a mark of advertising (`advertised`, as the page reading finds it) is not one of the list's
 *    own items, and the direction is decided without it; where leaving it out changes the outcome, nothing is decided.
 *
 * Decided, it passes when no value runs against the direction (equal neighbours do not), and fails otherwise, with
 * `breaksAt` the position (from 1, among every value read) of the first value that does. Undecided, it says which
 * safeguards were not met. A value out of place in the middle of the list, built like the others and carrying no mark
 * of advertising, decides as any other.
 */
export function decideSequence(
  values: readonly number[],
  direction: "ascending" | "descending",
  reading: { items: number; settledByLanguage: boolean; circular?: string; advertised?: readonly boolean[] },
): { pass: boolean; breaksAt?: number } | { unmet: SequenceUnmet[] } {
  const marked = reading.advertised?.filter(Boolean).length ?? 0;
  if (marked === 0) return decideRun(values, direction, reading);
  // Decided without the marked items, and once more with them: an outcome that turns on them is not decided.
  const kept = values.map((_, i) => i).filter((i) => !reading.advertised![i]);
  const without = decideRun(kept.map((i) => values[i]!), direction, { ...reading, items: reading.items - marked });
  if ("unmet" in without) return without;
  const whole = decideRun(values, direction, reading);
  if ("unmet" in whole || whole.pass !== without.pass) {
    return {
      unmet: [
        {
          safeguard: "no-advertising-item",
          detail: `${marked} of the items read ${marked === 1 ? "carries" : "carry"} a mark of advertising, and the direction decided without ${marked === 1 ? "it" : "them"} is not the one decided with ${marked === 1 ? "it" : "them"}, so which items the list is made of decides the outcome`,
        },
      ],
    };
  }
  return without.breaksAt === undefined ? without : { pass: without.pass, breaksAt: kept[without.breaksAt - 1]! + 1 };
}

/** `decideSequence` for values that are all the list's own items. */
function decideRun(
  values: readonly number[],
  direction: "ascending" | "descending",
  reading: { items: number; settledByLanguage: boolean; circular?: string },
): { pass: boolean; breaksAt?: number } | { unmet: SequenceUnmet[] } {
  const unmet: SequenceUnmet[] = [];
  if (values.length < SEQUENCE_DECIDED_LEAST) {
    unmet.push({ safeguard: "enough-values", detail: `only ${values.length} values were read, and a direction is decided on at least ${SEQUENCE_DECIDED_LEAST}` });
  }
  if (new Set(values).size < 2) unmet.push({ safeguard: "not-all-equal", detail: "every value read is the same, which runs in either direction" });
  if (reading.items !== values.length) {
    const unread = reading.items - values.length;
    unmet.push({
      safeguard: "every-item-read",
      detail:
        unread > 0
          ? `${unread} of the list's ${reading.items} items were not read (hidden, or moved out of sight), and a value out of sequence may be among them`
          : "the number of the list's items could not be matched with the values read",
    });
  }
  if (reading.settledByLanguage) {
    unmet.push({
      safeguard: "unambiguous-numbers",
      detail: "which mark is the decimal one was settled only by the language the page declares, not by the values themselves, and read the other way the values could run in another direction",
    });
  }
  if (reading.circular) unmet.push({ safeguard: "not-circular", detail: "the target that found the values names one of the values read, so the reading may show only where that value appears" });
  if (unmet.length > 0) return { unmet };
  const breaks: number[] = [];
  for (let i = 1; i < values.length; i += 1) {
    const step = values[i]! - values[i - 1]!;
    if (direction === "ascending" ? step < 0 : step > 0) breaks.push(i);
  }
  if (breaks.length === 0) return { pass: true };
  // One break, between the first two values or the last two: every value but the first, or every value but the last,
  // runs in the direction.
  if (breaks.length === 1 && (breaks[0] === 1 || breaks[0] === values.length - 1)) {
    return {
      unmet: [
        {
          safeguard: "break-not-at-an-end",
          detail: `the only value that runs against the direction is the ${breaks[0] === 1 ? "first" : "last"}, and an item set at an end of a list may be of another kind than the list's own, so it is not taken as one out of place`,
        },
      ],
    };
  }
  return { pass: false, breaksAt: breaks[0]! + 1 };
}
