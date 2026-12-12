/**
 * Numbers taken from a sequence of texts as a page shows them, and whether they run in one direction.
 *
 * Each text must state exactly one number. Currency signs, words around it and grouping marks are allowed; what
 * cannot be read without a guess is refused, never guessed. "1,234" alone may be one thousand two hundred and
 * thirty-four or one point two three four: it is read only when another value of the same list shows which mark the
 * list uses for decimals, and refused otherwise.
 */

/** Marks that group digits and nothing else: apostrophes and the narrow spaces some locales use. */
const GROUPING_ONLY = "'\u2019\u00A0\u202F\u2009";
/** One number as it is written: digits, with grouping or decimal marks between digits, and a sign directly before. */
const NUMBER = new RegExp(`[-\\u2212]?\\d+(?:[.,${GROUPING_ONLY}]\\d+)*`, "gu");
const LETTER = /\p{L}/u;
const DIGIT = /\d/;

/**
 * The numbers a text states, as written. Digits that follow a letter or "#" belong to a name or a reference
 * ("X200", "#12", "A-12") and are not among them. Undefined when the text writes a range or a date ("12-15",
 * "2026-01-31"): which of its numbers is meant cannot be told.
 */
function numbersIn(text: string): string[] | undefined {
  const found: string[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const before = m.index > 0 ? text[m.index - 1]! : "";
    const signed = m[0].startsWith("-") || m[0].startsWith("\u2212");
    if (signed && DIGIT.test(before)) return undefined;
    if (signed ? LETTER.test(before) : LETTER.test(before) || before === "#") continue;
    found.push(m[0]);
  }
  return found;
}

type Mark = "." | ",";

/** A number read from one text, or why it cannot be read alone. */
type Reading =
  | { kind: "number"; value: number; decimal?: Mark; grouping?: Mark }
  | { kind: "either"; mark: Mark; asDecimal: number; asGrouping: number }
  | { kind: "none"; why: string };

const isMark = (c: string): c is Mark => c === "." || c === ",";

/** The number one text states, as far as the text alone settles it. */
export function readOne(text: string): Reading {
  const found = numbersIn(text);
  if (found === undefined) return { kind: "none", why: "writes a range or a date" };
  if (found.length === 0) return { kind: "none", why: "states no number" };
  if (found.length > 1) return { kind: "none", why: `states ${found.length} numbers (${found.slice(0, 4).join(", ")})` };
  let token = found[0]!;
  const negative = token.startsWith("-") || token.startsWith("\u2212");
  if (negative) token = token.slice(1);
  const digits = token.split(/[^\d]/);
  const separators = token.replace(/\d+/g, "").split("");
  const sign = negative ? -1 : 1;
  if (separators.length === 0) return { kind: "number", value: sign * Number(token) };

  const marks = separators.filter(isMark);
  const kinds = [...new Set(marks)];
  let decimal: Mark | undefined;
  if (kinds.length === 2) {
    // Both marks: the last separator is the decimal one, and it is there once.
    const last = separators[separators.length - 1]!;
    if (!isMark(last) || marks.filter((m) => m === last).length !== 1) return { kind: "none", why: `writes "${found[0]}" with marks that do not group digits in one way` };
    decimal = last;
  } else if (kinds.length === 1) {
    const mark = kinds[0]!;
    const last = separators[separators.length - 1]!;
    const after = digits[digits.length - 1]!;
    if (marks.length > 1) {
      decimal = undefined; // a mark used more than once groups digits
    } else if (last !== mark) {
      return { kind: "none", why: `writes "${found[0]}" with a mark that does not group digits in one way` };
    } else if (after.length !== 3 || separators.length > 1) {
      // Not followed by a group of three, or other marks already group the digits: the mark is a decimal one.
      decimal = mark;
    } else {
      const whole = digits.slice(0, -1).join("");
      if (!/^\d{1,3}$/.test(digits[0]!)) return { kind: "none", why: `writes "${found[0]}", which groups digits unevenly` };
      return { kind: "either", mark, asDecimal: sign * Number(`${whole}.${after}`), asGrouping: sign * Number(`${whole}${after}`) };
    }
  }
  const grouping: Mark | undefined = kinds.find((k) => k !== decimal);
  // Every group after the first, up to a decimal mark, has three digits; the first has one to three.
  const groups = decimal ? digits.slice(0, -1) : digits;
  if (groups.length > 1 && (!/^\d{1,3}$/.test(groups[0]!) || groups.slice(1).some((g) => g.length !== 3))) {
    return { kind: "none", why: `writes "${found[0]}", which groups digits unevenly` };
  }
  const value = sign * Number(`${groups.join("")}${decimal ? `.${digits[digits.length - 1]}` : ""}`);
  if (!Number.isFinite(value)) return { kind: "none", why: `writes "${found[0]}", which is not a usable number` };
  return { kind: "number", value, ...(decimal ? { decimal } : {}), ...(grouping ? { grouping } : {}) };
}

/**
 * The number each text states. Refused, with the reason, when any text states none or several, or when a value
 * could be read two ways and the rest of the list does not settle which mark it uses for decimals.
 */
export function readNumbers(texts: readonly string[]): { values: number[] } | { refused: string } {
  const readings = texts.map(readOne);
  const none = readings.findIndex((r) => r.kind === "none");
  if (none >= 0) return { refused: `value ${none + 1} of ${texts.length}, "${clip(texts[none]!)}", ${(readings[none] as { why: string }).why}` };
  // What the unambiguous values say about the list's decimal mark.
  const decimals = new Set<Mark>();
  for (const r of readings) {
    if (r.kind !== "number") continue;
    if (r.decimal) decimals.add(r.decimal);
    if (r.grouping) decimals.add(r.grouping === "," ? "." : ",");
  }
  const values: number[] = [];
  for (const [i, r] of readings.entries()) {
    if (r.kind === "number") {
      values.push(r.value);
      continue;
    }
    if (r.kind !== "either") continue;
    if (decimals.size !== 1) {
      return {
        refused: `value ${i + 1} of ${texts.length}, "${clip(texts[i]!)}", may be ${r.asGrouping} or ${r.asDecimal}, and ${decimals.size === 0 ? "no other value shows" : "the other values disagree about"} which mark the list uses for decimals`,
      };
    }
    values.push([...decimals][0] === r.mark ? r.asDecimal : r.asGrouping);
  }
  return { values };
}

/** The first place where a value breaks the direction, as the 0-based index of the earlier value of the pair. */
export function firstBreak(values: readonly number[], direction: "ascending" | "descending"): number | undefined {
  for (let i = 0; i + 1 < values.length; i += 1) {
    const step = values[i + 1]! - values[i]!;
    if (direction === "ascending" ? step < 0 : step > 0) return i;
  }
  return undefined;
}

const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text);
