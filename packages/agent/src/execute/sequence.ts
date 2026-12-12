/**
 * Numbers taken from a sequence of texts as a page shows them, and whether they run in one direction.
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

const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text);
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
 * where; without it the text must write exactly one number.
 */
export function readOne(text: string, at?: Place): Reading {
  let start: number;
  let end: number;
  if (at) {
    const written = text.slice(at.start, at.end);
    if (!WHOLE_NUMBER.test(written)) return none(`gives "${clip(written)}" where the pattern picks the number, which is not one number as written`);
    // The capture must take the whole number: not the "1" of "1,299", nor the "299" of it.
    const before = text[at.start - 1] ?? "";
    const after = text[at.end] ?? "";
    if (DIGIT.test(before) || (MARK.test(before) && DIGIT.test(text[at.start - 2] ?? "")) || DIGIT.test(after) || (MARK.test(after) && DIGIT.test(text[at.end + 1] ?? ""))) {
      return none(`writes a longer number than the "${clip(written)}" the pattern picks out of it`);
    }
    start = at.start;
    end = at.end;
  } else {
    const found = [...text.matchAll(NUMBER)];
    if (found.length === 0) return none("states no number");
    if (found.length > 1) return none(`states ${found.length} numbers (${found.slice(0, 4).map((m) => m[0]).join(", ")})`);
    start = found[0]!.index;
    end = start + found[0]![0].length;
  }
  const written = text.slice(start, end);
  const against = text[start - 1] ?? "";
  const next = text[end] ?? "";
  if (LETTER.test(against) || LETTER.test(next)) return none(`writes "${clip(written)}" against letters, which may make it part of a name or change its scale`);
  if (against === "." || against === "#") return none(`writes "${against}${clip(written)}", which is a decimal part with no whole number or a reference`);
  if (((against === "/" || against === ":") && DIGIT.test(text[start - 2] ?? "")) || ((next === "/" || next === ":") && DIGIT.test(text[end + 1] ?? ""))) {
    return none(`writes "${clip(written)}" as part of a fraction, a ratio, a time or a date`);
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
    if (LETTER.test(beforeSign)) return none(`writes "${clip(written)}" as part of a name or a reference`);
    sign = -1;
    numberStart = from - 1;
  } else if (DASH_OR_BRACKET.test(lead)) {
    return none(`has "${lead}" before its amount${from === start ? "" : " across a currency sign or a space"}, which may make it negative or part of a range`);
  }
  let to = end;
  while (to < text.length && BETWEEN.test(text[to]!)) to += 1;
  const trail = text[to] ?? "";
  if (DASH.test(trail)) return none(`has "${trail}" after its amount, which may make it negative or part of a range`);
  if (/^(?:cr|dr)\b/i.test(text.slice(to))) return none("marks its amount as a credit or a debit");

  // The unit: currency signs just before the number, else the word just before it; and everything after it, with
  // any digits there masked. "$10 per month" and "$100 per year" differ after their numbers, so they are not of
  // one kind; "$10 (save 5%)" and "$12 (save 7%)" are.
  const signsBefore = text.slice(from, start).replace(/\s+/g, "");
  const wordBefore = signsBefore === "" && from < start ? (/(\p{L}+)$/u.exec(text.slice(0, from))?.[1] ?? "") : "";
  const after = stems(text.slice(end).replace(/\d+/g, "#"));
  const unit = `${stems(signsBefore || wordBefore)}|${after}`;
  const wordLeading = stem(/(\p{L}+)[^\p{L}\p{N}]*$/u.exec(text.slice(0, Math.min(from, numberStart)))?.[1] ?? "");
  const rest = stems(`${text.slice(0, numberStart)}\u2063${text.slice(end)}`);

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
    if (!isMark(last) || marks.filter((m) => m === last).length !== 1) return { kind: "none", why: `writes "${token}" with marks that do not group digits in one way` };
    decimal = last;
  } else if (kinds.length === 1) {
    const mark = kinds[0]!;
    const last = separators[separators.length - 1]!;
    const after = digits[digits.length - 1]!;
    if (marks.length > 1) {
      decimal = undefined; // a mark used more than once groups digits
    } else if (last !== mark) {
      return { kind: "none", why: `writes "${token}" with a mark that does not group digits in one way` };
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
    return { kind: "none", why: `writes "${token}", which groups digits unevenly` };
  }
  const value = Number(`${groups.join("")}${decimal ? `.${digits[digits.length - 1]}` : ""}`);
  if (!Number.isFinite(value)) return { kind: "none", why: `writes "${token}", which is not a usable number` };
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

/** One value of a sequence: its text, and where a pattern picked its number out, if one did. */
export type Written = string | { text: string; at?: Place };

/**
 * The number each text gives. Refused, with the reason, when any text gives none or several, when the values are
 * not of one kind, or when a value could be read two ways and neither the rest of the list nor the page's declared
 * language settles which mark it uses for decimals. `settledBy` says when the language settled one.
 */
export function readNumbers(written: readonly Written[], language?: string): { values: number[]; settledBy?: "language" } | { refused: string } {
  const texts = written.map((w) => (typeof w === "string" ? w : w.text));
  const readings = written.map((w) => (typeof w === "string" ? readOne(w) : readOne(w.text, w.at)));
  const none = readings.findIndex((r) => r.kind === "none");
  if (none >= 0) return { refused: `value ${none + 1} of ${texts.length}, "${clip(texts[none]!)}", ${(readings[none] as { why: string }).why}` };
  const kinds = readings as Exclude<Reading, { kind: "none" }>[];
  // Of one kind: the same words around every number, or else the same unit next to every one.
  const sameRest = kinds.every((r) => r.rest === kinds[0]!.rest);
  const sameUnit = kinds[0]!.unit !== "|" && kinds.every((r) => r.unit === kinds[0]!.unit);
  if (!sameRest && !sameUnit) {
    const other = kinds.findIndex((r) => r.rest !== kinds[0]!.rest || r.unit !== kinds[0]!.unit);
    return {
      refused: `value ${other + 1} of ${texts.length}, "${clip(texts[other]!)}", is written with other words or another unit around its number than value 1, "${clip(texts[0]!)}", so the values may not be of one kind (a unit, a scale or a word such as "from" changes what a number means)`,
    };
  }
  // The same unit everywhere, but other words: a word just before the amount such as "from" or "was" still changes it.
  const qualifier = (r: Exclude<Reading, { kind: "none" }>) => (QUALIFIERS.has(r.lead) ? r.lead : "");
  const unlike = kinds.findIndex((r) => qualifier(r) !== qualifier(kinds[0]!));
  if (!sameRest && unlike >= 0) {
    const [one, two] = [qualifier(kinds[unlike]!), qualifier(kinds[0]!)];
    return {
      refused: `value ${unlike + 1} of ${texts.length}, "${clip(texts[unlike]!)}", has ${one ? `"${one}"` : "no qualifying word"} just before its amount where value 1, "${clip(texts[0]!)}", has ${two ? `"${two}"` : "none"}, which changes what the amount means (a starting price, an earlier price, a limit)`,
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
      refused: `value ${i + 1} of ${texts.length}, "${clip(texts[i]!)}", may be ${r.asGrouping} or ${r.asDecimal}, and ${decimals.size === 0 ? "no other value, nor a language the page declares, shows" : "the other values disagree about"} which mark the list uses for decimals`,
    };
  }
  return { values, ...(settledBy ? { settledBy } : {}) };
}

/** The first place where a value breaks the direction, as the 0-based index of the earlier value of the pair. */
export function firstBreak(values: readonly number[], direction: "ascending" | "descending"): number | undefined {
  for (let i = 0; i + 1 < values.length; i += 1) {
    const step = values[i + 1]! - values[i]!;
    if (direction === "ascending" ? step < 0 : step > 0) return i;
  }
  return undefined;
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
