/**
 * The engine's rules for a check as a whole, as far as they can be told without the criteria text and without a
 * browser: numbers as each unit spells them, and what a journey must be (`checkProblems`). Pure: nothing here
 * opens a page, reads a key or gives a verdict. Kept apart from check.ts, which carries checks out, so that the
 * approval kit can hand a control plane the same rules: a check an approver is shown is one the engine will take.
 */
import { Binding, bindingProblems } from "./binding.ts";
import { BindingV2 } from "./binding-v2.ts";

// ---- numbers -------------------------------------------------------------------

export type Reading = Binding["observation"];
export type BoundLocator = Reading["locator"];

const CURRENCY_MARK = "(?:[$\u20ac\u00a3\u00a5\u20b9\u20a9\u20ba\u20bd]|USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD|SEK|NOK|DKK|PLN|INR)";
const DIGITS = "(0|[1-9][0-9]{0,2}(?:,[0-9]{3})+|[1-9][0-9]*)";

/**
 * Reads a number by the one strict grammar of its unit: ASCII digits, an
 * optional minus at the very start, groups of exactly three if grouped, no
 * decimals for a plain number or for hundredths, exactly two for an amount in
 * units. An amount may carry one currency sign or code, before or after,
 * which is not compared. Any other spelling is not a number here: the reading
 * is then unverified, never a mismatch.
 *
 * Returns the number in plain decimal form, or undefined.
 */
export function readStrictNumber(text: string, valueKind: Reading["valueKind"], unit: Reading["unit"]): string | undefined {
  const decimals = unit === "currency-units" ? "\\.[0-9]{2}" : "";
  const mark = valueKind === "amount" ? CURRENCY_MARK : "(?!)";
  const forms = [`^(-?)${DIGITS}(${decimals})$`, `^(-?)${mark} ?${DIGITS}(${decimals})$`, `^(-?)${DIGITS}(${decimals}) ?${mark}$`];
  for (const form of forms) {
    const match = new RegExp(form).exec(text);
    if (!match) continue;
    const whole = match[2]!.replaceAll(",", "");
    const value = `${whole}${match[3]!}`;
    // Nothing is less than nothing: "-0" is not a spelling of zero.
    if (match[1] === "-" && /^[0.]*$/.test(value)) return undefined;
    return `${match[1]!}${value}`;
  }
  return undefined;
}

/** An expected value in the one spelling of its unit, or undefined if the unit cannot spell it. */
export function expectedInUnit(value: string, unit: Reading["unit"]): string | undefined {
  if (/^-[0.]*$/.test(value)) return undefined;
  if (unit !== "currency-units") return /^-?[0-9]+$/.test(value) ? value : undefined;
  const match = /^(-?[0-9]+)(?:\.([0-9]{1,2}))?$/.exec(value);
  if (!match) return undefined;
  const spelled = `${match[1]!}.${(match[2] ?? "").padEnd(2, "0")}`;
  return /^-[0.]*$/.test(spelled) ? undefined : spelled;
}

/**
 * Whether a text holds a value in any of its obvious spellings: as written, as
 * its unit spells it, without its sign, its whole part alone, and the same
 * amount counted in hundredths or in units.
 */
export function holdsValue(text: string, value: string, spelled: string | undefined, typed?: "written" | "made"): boolean {
  const spellings = new Set<string>();
  for (const one of [value, spelled ?? value]) {
    const plain = one.replace(/^-/, "");
    const [whole = "", part = ""] = plain.split(".");
    for (const form of [one, plain, whole]) spellings.add(form);
    // 24.99 in hundredths is 2499; 2499 in units is 24.99.
    if (part.length > 0 && part.length <= 2) spellings.add(`${whole}${part.padEnd(2, "0")}`.replace(/^0+(?=[0-9])/, ""));
    if (part.length === 0 && whole.length > 0) spellings.add(`${whole.length > 2 ? whole.slice(0, -2) : "0"}.${whole.slice(-2).padStart(2, "0")}`);
  }
  spellings.delete("");
  if (typed === undefined) return [...spellings].some((form) => mentions(text, form));
  // In a text that is typed, every run of digits is taken for a number, inside a word too, however many noughts
  // are written before or after it: "0100", "100.00" and "100px" are 100.
  const bare = (number: string) => (number.includes(".") ? number.replace(/0+$/, "").replace(/\.$/, "") : number).replace(/^0+(?=[0-9])/, "");
  // A value the application made itself (a name, a code) is not written to be a number: there, a digit inside a
  // word is part of the word, and only a number standing by itself is taken for one.
  const runs = typed === "written" ? /[0-9]+(?:\.[0-9]+)?/g : /(?<![A-Za-z0-9.])[0-9]+(?:\.[0-9]+)?(?![A-Za-z0-9])/g;
  const numbers = new Set((text.replaceAll(",", "").match(runs) ?? []).map(bare));
  return [...spellings].some((form) => numbers.has(bare(form)));
}

/** Whether a text holds a number as a whole: not as part of a longer one. */
function mentions(text: string, value: string): boolean {
  const escaped = value.replace(/[.\\-]/g, "\\$&");
  return new RegExp(`(?<![0-9.])${escaped}(?![0-9]|\\.[0-9])`).test(text.replaceAll(",", ""));
}

// ---- rules about a check as a whole --------------------------------------------

const placeKey = (reading: Reading) => JSON.stringify([reading.path, reading.locator.by === "testid" ? ["testid", reading.locator.value] : ["role", reading.locator.role, reading.locator.name]]);
const readingKey = (reading: Reading) => JSON.stringify([reading.path, reading.locator.by === "testid" ? ["testid", reading.locator.value] : ["role", reading.locator.role, reading.locator.name], reading.valueKind, reading.unit]);
const locatorText = (locator: BoundLocator) => (locator.by === "testid" ? locator.value : locator.name);

/**
 * What is wrong with a binding as a check to carry out, as far as that can be
 * told without the criteria text and without a browser: the rules of
 * `bindingProblems`, and the rules about the journey. A binding with any of
 * these is refused, never repaired. A check carried out after an approved journey (format version 2, `after`) is
 * not asked for a `see` of its own, as `bindingProblems` says.
 */
export function checkProblems(binding: Binding | BindingV2): string[] {
  const problems = bindingProblems(binding, { afterJourney: binding.formatVersion === 2 && binding.after !== undefined });
  const { steps } = binding;

  // Values that the unit of their reading can spell.
  const finalExpected = expectedInUnit(binding.expected.value, binding.observation.unit);
  if (finalExpected === undefined) problems.push("its expected value cannot be written in the unit of its observation");
  const seen = steps.map((step) => (step.kind === "see" ? expectedInUnit(step.expected.value, step.reading.unit) : undefined));
  if (steps.some((step, index) => step.kind === "see" && seen[index] === undefined)) problems.push("a condition's expected value cannot be written in the unit of its reading");

  // A locator that holds the value would find it wherever it is.
  const named = (locator: BoundLocator, value: string, spelled: string | undefined) => holdsValue(locatorText(locator), value, spelled);
  if (named(binding.observation.locator, binding.expected.value, finalExpected)) problems.push("the observation's locator contains its expected value");
  if (steps.some((step, index) => step.kind === "see" && named(step.reading.locator, step.expected.value, seen[index]))) problems.push("a condition's locator contains its expected value");

  // A check may not type a value it expects to read: what it read could be what it typed, kept by the page.
  // What is read after it is what counts: the final value, and every condition that comes later. What is typed in
  // several steps is also taken together, as an application may put it together.
  let typedSoFar = "";
  for (const [at, step] of steps.entries()) {
    if (step.kind !== "fill" || step.value.from !== "literal") continue;
    const text = step.value.text;
    // Digits of another script than the plain ones: a page would read them as numbers, and this rule would not.
    if (/\p{Nd}/u.test(text.replace(/[0-9]/g, ""))) problems.push("a step types digits that are not the plain ones");
    typedSoFar += text;
    const readLater: [string, string | undefined][] = [[binding.expected.value, finalExpected], ...steps.flatMap((later, index): [string, string | undefined][] => (index > at && later.kind === "see" ? [[later.expected.value, seen[index]]] : []))];
    if (readLater.some(([value, spelled]) => holdsValue(text, value, spelled, "written") || holdsValue(typedSoFar, value, spelled, "written"))) problems.push("a step types a value that the check expects to read");
  }

  // What follows what. A fill and an act work in the page of the open before them.
  let openAt: string | undefined;
  for (const step of steps) {
    if (step.kind === "open") openAt = step.path;
    else if (step.kind === "see") openAt = undefined;
    else {
      if (openAt === undefined) problems.push(`a ${step.kind} does not follow an open of its page: after a reading or a write, the page is opened again`);
      else if (openAt !== step.path) problems.push(`a ${step.kind} names another path than the open before it`);
      if (step.kind === "act" && step.expects.write === "one") openAt = undefined;
    }
  }

  // Writes and their witnesses. The first `see` is the starting state: writes before it are those it witnesses itself.
  const isWrite = (index: number) => {
    const step = steps[index]!;
    return step.kind === "act" && step.expects.write === "one";
  };
  const writes = steps.map((_step, index) => index).filter(isWrite);
  const firstSee = steps.findIndex((step) => step.kind === "see");
  const later = writes.filter((index) => firstSee !== -1 && index > firstSee);
  const observed = readingKey(binding.observation);
  for (const write of later) {
    const before = Math.max(-1, ...writes.filter((index) => index < write));
    const after = Math.min(steps.length, ...writes.filter((index) => index > write));
    const sees = (from: number, to: number) => {
      const found = new Map<string, string>();
      for (let index = from + 1; index < to; index++) {
        const step = steps[index]!;
        // The observation's own element is no witness, however it is read.
        if (step.kind === "see" && seen[index] !== undefined && placeKey(step.reading) !== placeKey(binding.observation)) found.set(readingKey(step.reading), seen[index]!);
      }
      return found;
    };
    // The last sight of each reading before the write, and the last after it, before the next write.
    const earlier = sees(before, write);
    const afterwards = sees(write, after);
    const witnessed = [...earlier].some(([key, value]) => afterwards.has(key) && afterwards.get(key) !== value);
    if (!witnessed) problems.push("a write has no witness: no reading other than the observation's is seen before it with one value and after it with another");
  }
  // A check whose writes all come before anything is seen has no before: whatever it reads at the end may have been there all along.
  if (writes.length > 0 && later.length === 0) problems.push("its writes all come before its first condition, so nothing is seen before the journey and after it");
  if (later.length > 0 && finalExpected !== undefined) {
    const first = later[0]!;
    // The last sight of the observation before the journey's first write: what it showed when the journey began.
    const sights = steps.map((step, index) => (index < first && step.kind === "see" && readingKey(step.reading) === observed ? seen[index] : undefined)).filter((value) => value !== undefined);
    if (sights.length === 0 || sights[sights.length - 1] === finalExpected) problems.push("the observation's reading is not seen, with another value than the final one, before the first write of the journey");
  }
  return problems;
}

// ---- a check after a journey, with its journey -------------------------------------

/**
 * Why a check carried out after a journey and that journey are refused together. Fixed words; "it" is the check. One
 * for each rule of `pairProblems` (rule 5 has two: a place, and a value). Drafting (propose.ts) gives them as its
 * reasons for not keeping a draft that would be such a check.
 */
export const PAIR_WORDS = Object.freeze({
  notSeenBefore: "its observation's reading is not seen by the journey, with another value than its expected one, at the journey's last sight of it before the journey's write",
  seenAfter: "the journey sees the place of its observation after the journey's write",
  journeySeesValue: "the journey sees a value that is its expected value",
  typed: "a step of the journey types a value that it expects to read",
  seesJourneyPlace: "it sees the place of the journey's observation",
  seesJourneyValue: "it sees a value that is the journey's expected value",
  readsJourneyPlace: "it reads the place of the journey's observation: it would compare what the journey compares",
} as const);

/**
 * What is wrong with a check carried out after an approved journey (a "read": a binding of format version 2 that
 * names the journey in its field `after`) taken together with that journey. Pure: the two bindings and nothing
 * else. Refused, never repaired. Asked as a rule of their set, once the set is the one that was signed.
 *
 * "The journey's write" is the first write that comes after its first `see`: the one `checkProblems` calls the
 * journey's first. What comes before its first `see` (signing in, and making ready what the journey acts on) is
 * preparation.
 *   1. Seen before it, with another value. Among the journey's `see` steps before its write, those of the same
 *      reading as the read's observation (path, locator, kind of value and unit): there is one, and the LAST of
 *      them expects another value than the read's expected value, as written in its unit. Otherwise the read
 *      could verify a value that was on the page before the journey did anything. A journey with no such write
 *      has no "before", and breaks this rule.
 *   2. Not seen after it. No `see` of the journey after its write reads the place of the read's observation (its
 *      path and locator, however it is read there).
 *   3. Not the journey's condition. No `see` of the journey, anywhere in its steps, expects the read's expected
 *      value, as the same value in whatever unit (`sameValue`: 129.00 in whole units is 12900 in hundredths).
 *   4. Not typed. Nothing the journey types holds a value the read expects to read (its expected value, or the
 *      value of a `see` of its own): each typed text by itself, and the texts typed so far joined together, as
 *      `checkProblems` asks of a check's own; a digit inside a word counts. What the journey's fixture answers is
 *      known only once it is called, and is not asked here.
 *   5. Not the journey's comparison. No `see` of the read reads the place of the journey's observation, and none
 *      expects the journey's expected value, as the same value in whatever unit.
 *   6. Not the journey's check again. The read's observation does not read the place of the journey's
 *      observation: with the same value it would be the journey's comparison made again (and counted twice), and
 *      with another it could never verify alongside the journey.
 * Rules 2, 3, 5 and 6 keep the two from resting on each other: the read's value is never a condition of the
 * journey, and the read never rests on, or repeats, the journey's comparison, only on its steps and conditions.
 * A place is its path and locator as written: the same element written another way (a path with a trailing "/",
 * a role in place of a test id) is not seen as the same place, here as in `checkProblems`. Rule 3, which compares
 * values, still holds then; it is no stand-in for rule 6, nor for rule 2 where the journey sees the place with
 * another value. What follows is in the design's Limits: a read that repeats the journey's comparison, or one that
 * is Unverified when it need not be.
 */
export function pairProblems(read: BindingV2, journey: BindingV2): string[] {
  const problems: string[] = [];
  const { steps } = journey;
  const firstSee = steps.findIndex((step) => step.kind === "see");
  const write = firstSee === -1 ? -1 : steps.findIndex((step, index) => index > firstSee && step.kind === "act" && step.expects.write === "one");
  const expected = expectedInUnit(read.expected.value, read.observation.unit);

  // 1. The last sight of the read's reading before the journey's write, in that reading's own spelling.
  const observed = readingKey(read.observation);
  const sights = (write === -1 ? [] : steps.slice(0, write)).flatMap((step) => (step.kind === "see" && readingKey(step.reading) === observed ? [expectedInUnit(step.expected.value, step.reading.unit)] : [])).filter((value) => value !== undefined);
  if (expected === undefined || sights.length === 0 || sights[sights.length - 1] === expected) problems.push(PAIR_WORDS.notSeenBefore);
  // 2. Its place, after the write.
  const place = placeKey(read.observation);
  if (write !== -1 && steps.some((step, index) => index > write && step.kind === "see" && placeKey(step.reading) === place)) problems.push(PAIR_WORDS.seenAfter);
  // 3. Its value, anywhere in the journey.
  if (steps.some((step) => step.kind === "see" && sameValue(step.expected.value, step.reading.unit, read.expected.value, read.observation.unit))) problems.push(PAIR_WORDS.journeySeesValue);
  // 4. What the journey types, against every value the read expects to read.
  const readValues: [string, string | undefined][] = [[read.expected.value, expected], ...read.steps.flatMap((step): [string, string | undefined][] => (step.kind === "see" ? [[step.expected.value, expectedInUnit(step.expected.value, step.reading.unit)]] : []))];
  let typedSoFar = "";
  let typed = false;
  for (const step of steps) {
    if (step.kind !== "fill" || step.value.from !== "literal") continue;
    const text = step.value.text;
    typedSoFar += text;
    if (readValues.some(([value, spelled]) => holdsValue(text, value, spelled, "written") || holdsValue(typedSoFar, value, spelled, "written"))) typed = true;
  }
  if (typed) problems.push(PAIR_WORDS.typed);
  // 5. The journey's own observation and value, in the read's conditions.
  const readSees = read.steps.flatMap((step) => (step.kind === "see" ? [step] : []));
  if (readSees.some((step) => placeKey(step.reading) === placeKey(journey.observation))) problems.push(PAIR_WORDS.seesJourneyPlace);
  if (readSees.some((step) => sameValue(step.expected.value, step.reading.unit, journey.expected.value, journey.observation.unit))) problems.push(PAIR_WORDS.seesJourneyValue);
  // 6. The journey's own observation, read again.
  if (placeKey(read.observation) === placeKey(journey.observation)) problems.push(PAIR_WORDS.readsJourneyPlace);
  return problems;
}

// ---- figures a text states ------------------------------------------------------

/** A figure a text states: its value in plain decimal form, without a sign, and the text as written. */
export type StatedFigure = { value: string; written: string; start: number; end: number };

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS_WORDS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** The value of a decimal digit of any script: Unicode encodes each script's digits as one run of ten, 0 to 9. */
function digitValue(digit: string): number {
  const at = digit.codePointAt(0)!;
  let first = at;
  // Some runs of ten stand next to one another (the mathematical digits are five): count from where they begin.
  while (first > 0 && /\p{Nd}/u.test(String.fromCodePoint(first - 1))) first -= 1;
  return (at - first) % 10;
}

/** A number in plain decimal form: no sign, no leading noughts, no noughts at the end of its decimals. */
function plainDecimal(number: string): string {
  const [whole = "", part = ""] = number.replace(/^-/, "").split(".");
  const decimals = part.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=[0-9])/, "") || "0"}${decimals === "" ? "" : `.${decimals}`}`;
}

/** A number in plain decimal form with its point moved two places: to the right (units to hundredths) or to the left. */
function shiftTwo(plain: string, toRight: boolean): string {
  const [whole = "", part = ""] = plain.split(".");
  if (toRight) {
    const decimals = part.padEnd(2, "0");
    return plainDecimal(`${whole}${decimals.slice(0, 2)}.${decimals.slice(2)}`);
  }
  const digits = whole.padStart(3, "0");
  return plainDecimal(`${digits.slice(0, -2)}.${digits.slice(-2)}${part}`);
}

/**
 * The figures that state a value read in a unit, in plain decimal form without sign: the value itself, and for
 * money the same amount counted the other way (2499 in hundredths is 24.99 in units; 24.99 in units is 2499 in
 * hundredths), as `holdsValue` takes them. A plain number is a count, not money, and is only itself.
 */
function sameAmount(value: string, unit: Reading["unit"]): string[] {
  const plain = plainDecimal(value);
  if (unit === "currency-hundredths") return [plain, shiftTwo(plain, false)];
  if (unit === "currency-units") return [plain, shiftTwo(plain, true)];
  return [plain];
}

/** An amount of money counted in hundredths, in plain decimal form without sign. */
const inHundredths = (value: string, unit: Reading["unit"]) => (unit === "currency-units" ? shiftTwo(plainDecimal(value), true) : plainDecimal(value));

/**
 * Whether two values read in units of their own state the same thing. They do if they are the same figure, in
 * whatever units (a figure the same in two units may be one value read in a unit that was not meant: a flag too
 * many is the safe side). Two amounts of money also do if they are the same amount (both counted in hundredths:
 * 2499 hundredths and 24.99 units are; 2499.00 units and 24.99 units are not). A plain number is a count, no
 * amount: it meets another value only as the same figure.
 */
function sameValue(one: string, oneUnit: Reading["unit"], other: string, otherUnit: Reading["unit"]): boolean {
  if (plainDecimal(one) === plainDecimal(other)) return true;
  if (oneUnit === "plain" || otherUnit === "plain") return false;
  return inHundredths(one, oneUnit) === inHundredths(other, otherUnit);
}

/**
 * THE ONE READER OF FIGURES, for the flag of `preconditionBases`: what figures a text states, by their value. It
 * flags; it never refuses anything by itself. It reads:
 *   - digits of any script (Unicode's decimal digits, \p{Nd}: ASCII, Arabic-Indic, Eastern Arabic-Indic,
 *     Devanagari, fullwidth and the rest), each by its value, in groups of three after a comma (or the Arabic
 *     thousands separator) and with decimals after a point (or the Arabic decimal separator): "1,250", "٢٤٫٩٩";
 *   - English number words: zero to nineteen, the tens, "hundred" and "thousand", with or without "and", a
 *     hyphen or a space between a ten and a unit: "twenty-nine", "one hundred and twenty-nine", "a hundred",
 *     "two thousand five hundred".
 * Each figure by itself: what is around it does not change it, so a heading's number, a version label (2.1)
 * and a date (3 December 2026: 3 and 2026) are figures like any other, and only flag.
 *
 * A number of a list ("1. ", "2) ") at the start of a line is read like any other: a line that a hard wrap
 * begins with a figure ("...items numbering\n129. They are...") looks the same, and a flag too many is the safe
 * side (a flag is not a refusal). "one" is read as a figure wherever it stands ("no one"), which can only flag
 * more. A figure is read as written, with no unit: whether it counts money in units or in hundredths is for the
 * comparison to say (`preconditionBases` compares each value as an amount in the unit of its own reading, so
 * 2499 hundredths meets "24.99" and 24.99 units meets "2499").
 *
 * Known limits, not patched spelling by spelling (the owner's ruling): no sign (a minus is not read, and values
 * are compared without theirs); no ordinals ("first", "third"), no fractions, no "dozen" or "million", no words
 * of other languages; no digits and words together ("2 thousand" is 2); no grouping by spaces or full stops, so
 * neither European thousands ("1.250" is 1.25, "1 000" is 1 and 0) nor Indian grouping ("1,00,000") is read
 * as one number; no decimal comma ("24,99" is 24 and 99, "1.234,56" is 1.234 and 56); number words joined by a dash other than a hyphen ("twenty–nine" is 20 and 9); and no numerals
 * that are not decimal digits (CJK numerals, Roman numerals, superscripts, circled digits). A figure missed
 * this way is not flagged, but that settles nothing by itself: a step is settled in code only by a basis
 * worked out in code (`fixture-start` or `witnessed`), and a value with no such basis waits for a person to
 * record one. What a miss can do is what any unflagged witnessed value can do (docs/design/PRECONDITION-SUPPORT.md,
 * "What the flag cannot catch"): turn a real failure into Unverified, never into a pass.
 */
export function statedFigures(text: string): StatedFigure[] {
  const figures: StatedFigure[] = [];
  for (const match of text.matchAll(/\p{Nd}+(?:[,٬]\p{Nd}{3})*(?![\p{Nd}])(?:[.٫]\p{Nd}+)?/gu)) {
    const ascii = [...match[0]].map((char) => (/\p{Nd}/u.test(char) ? String(digitValue(char)) : char === "." || char === "٫" ? "." : "")).join("");
    figures.push({ value: plainDecimal(ascii), written: match[0], start: match.index!, end: match.index! + match[0].length });
  }

  const words = [...text.matchAll(/\p{L}+/gu)].map((match) => ({ word: match[0].toLowerCase(), start: match.index!, end: match.index! + match[0].length }));
  // Whether word `at` follows the word before it with nothing but spaces or one hyphen between them.
  const follows = (at: number) => at > 0 && at < words.length && /^(?:\s+|-)$/.test(text.slice(words[at - 1]!.end, words[at]!.start));
  const word = (at: number) => words[at]?.word ?? "";
  const unit = (at: number) => NUMBER_WORDS.indexOf(word(at));
  type Read = [value: number, next: number] | undefined;
  const belowHundred = (at: number): Read => {
    if (unit(at) >= 0) return [unit(at), at + 1];
    const tens = TENS_WORDS.indexOf(word(at));
    if (tens < 0) return undefined;
    const ones = follows(at + 1) ? unit(at + 1) : -1;
    return ones >= 1 && ones <= 9 ? [(tens + 2) * 10 + ones, at + 2] : [(tens + 2) * 10, at + 1];
  };
  // What may follow "hundred" or "thousand": "and" or nothing, then a number that is not nothing.
  const rest = (at: number, read: (at: number) => Read): Read => {
    for (const from of word(at) === "and" && follows(at) ? [at + 1, at] : [at]) {
      if (!follows(from)) continue;
      const after = read(from);
      if (after !== undefined && after[0] > 0) return after;
    }
    return undefined;
  };
  const belowThousand = (at: number): Read => {
    const head: Read = word(at) === "a" && follows(at + 1) && ["hundred", "thousand"].includes(word(at + 1)) ? [1, at + 1] : belowHundred(at);
    if (head === undefined) return undefined;
    let [value, next] = head;
    if (value >= 1 && word(next) === "hundred" && follows(next)) {
      value *= 100;
      next += 1;
      const after = rest(next, belowHundred);
      if (after !== undefined) [value, next] = [value + after[0], after[1]];
    }
    return [value, next];
  };
  const number = (at: number): Read => {
    const head = belowThousand(at);
    if (head === undefined) return undefined;
    let [value, next] = head;
    if (value >= 1 && word(next) === "thousand" && follows(next)) {
      value *= 1000;
      next += 1;
      const after = rest(next, belowThousand);
      if (after !== undefined) [value, next] = [value + after[0], after[1]];
    }
    return [value, next];
  };
  for (let at = 0; at < words.length; ) {
    const read = number(at);
    if (read === undefined || (word(at) === "a" && read[1] === at + 1)) {
      at += 1;
      continue;
    }
    figures.push({ value: String(read[0]), written: text.slice(words[at]!.start, words[read[1] - 1]!.end), start: words[at]!.start, end: words[read[1] - 1]!.end });
    at = read[1];
  }
  return figures.sort((a, b) => a.start - b.start);
}

// ---- what supports a precondition --------------------------------------------------

/**
 * The closed list of what may support a precondition (a `see` step), by the design the owner approved on
 * 3 December 2026 (docs/design/PRECONDITION-SUPPORT.md). "Line N of the criteria text" is not on it, and cannot
 * be. The first two are worked out in code (`preconditionBases`); the others only a person can record, with the
 * approval.
 */
export const PRECONDITION_BASES = Object.freeze(["witnessed", "fixture-start", "follows-from-steps", "own-quote-condition", "signed-configuration"] as const);
export type PreconditionBasis = (typeof PRECONDITION_BASES)[number];

/** A basis worked out in code for one `see` step. Steps are counted from 1, as the text an approver is shown counts them. */
export type WorkedBasis =
  | { basis: "fixture-start" }
  /** Seen after the write of step `write` with another value than step `before` saw before it. */
  | { basis: "witnessed"; write: number; before: number; valueBefore: string };

/** Why a basis worked out in code does not settle a precondition by itself: its value equals a figure stated elsewhere. */
export type FigureFlag =
  /** A figure a line of the criteria text states, other than the check's own quote: another statement's answer. */
  | { flag: "another-line"; line: number; written: string }
  /** The value the check itself expects to read. */
  | { flag: "own-expected" }
  /** A figure of the check's own quote, other than the one it expects (another answer of the same statement), or the value taken from the quote by place. */
  | { flag: "own-quote"; written: string };

/**
 * Where in the check a `see` step stands, which says what produced the state it shows. The owner's decision of
 * 3 December 2026 (docs/MISSION.md, "Fixture-start") tells apart three things: state a fixture created, approved
 * setup actions, and state the journey itself produced.
 * - `starting-state`: before any write of the check. After a fixture, the state that fixture created: a synthetic
 *   starting state, which is no evidence that the application did anything for the person using it.
 * - `after-setup-actions`: after one or more writes that come before the check's first `see` (signing in, adding
 *   an item: approved journey items that bring the application to where the check begins), and before the check's
 *   first write after that. What it shows may have been produced by those actions.
 * - `after-journey-actions`: after a write that comes after the check's first `see`: state the journey produced.
 */
export type SeenAt = "starting-state" | "after-setup-actions" | "after-journey-actions";

export type PreconditionOfStep = {
  step: number;
  value: string;
  from: "quote" | "literal";
  seenAt: SeenAt;
  /** The writes of the check that come before this step, counted from 1 as steps are. */
  writesBefore: number[];
  worked: WorkedBasis[];
  flags: FigureFlag[];
  /** Code settles it: a basis worked out in code holds and nothing is flagged. Nothing for a person to record. */
  settled: boolean;
  /** Not settled, but only because the value seen before its write (at this step) needs a basis a person records first. */
  waitsOn?: number;
  /** A person must record a basis from the list for this step: code settles nothing, or a flag stands. */
  personMustRecord: boolean;
  /** All of the above in plain words, for an approver. */
  words: string[];
};

const RECORDED_WORDS =
  "A person must record a basis for it from the list: follows-from-steps (naming the approved steps that fix the value), own-quote-condition (with the words of the quote that state it as a starting condition), or signed-configuration (when there is any). Until then the check is not approved.";

/**
 * What supports each precondition of a check: for every `see` step of a format-2 binding, in sequence, the bases
 * worked out in code and any figure flag, with words. Pure: the binding and the criteria text (the snapshot's,
 * whole) and nothing else. It refuses nothing and repairs nothing; where code settles nothing, or a flag stands,
 * it says a person must record a basis. A check with no `see` step gets an empty list: no precondition is
 * invented for it. (The engine's runner does not apply this rule: the control plane applies it where checks are
 * proposed, shown, approved and started.)
 *
 * - `fixture-start` (a synthetic starting state): the check's setup is a fixture (an action the owner approves as
 *   a journey item), and the step comes before ANY write the check declares (an `act` step that expects one write),
 *   so it is runtime evidence of the state that fixture created, as far as the check's declared writes go: an `act`
 *   that declares no write, or a request the binding lists as background, may still come before it (whether such an
 *   act ends the starting state too is put to the owner). The engine's runner calls the fixture outside any
 *   browser and opens a browser with nothing stored, so a journey that must sign in first never sees a starting
 *   state of this kind once its sign-in is a declared write. The owner approved this cutoff on 3 December 2026 ("Approve the stricter
 *   fixture-start cutoff and the 'synthetic starting state' label"): a step seen after a write (signing in,
 *   adding an item) is not granted it, even before the check's first `see`, since those actions may have produced
 *   what it shows. Such a step is `after-setup-actions` (`seenAt`), which code does not settle: a person records a
 *   basis. A synthetic starting state is never evidence that what the application offers its users worked.
 * - `witnessed`: by the witness windows of `checkProblems`, the step comes after a write, and the same reading
 *   (not the observation's own element) was last seen before that write, since the write before it, with
 *   another value. It supports only the value after the write, and only once the value before is supported: by
 *   code (then it is settled), or by a basis a person records for that earlier step (`waitsOn`).
 * - A flag: the value equals a figure another line of the criteria text states, the check's own expected value,
 *   or another figure of its own quote (or is taken from the quote by place). A flagged step is never settled by
 *   code: a person records a basis. Figures are compared as numbers (`statedFigures`), without sign, and each
 *   value as an amount in the unit of its own reading: a value read in hundredths meets the figure of the same
 *   amount in units (2499 and "24.99"), a value read in units meets the figure in hundredths (24.99 and "2499"):
 *   a figure of the text carries no unit, so either count of it may be meant, and a flag too many is the safe
 *   side. The check's own expected value carries the unit of its observation, so it is met by the same figure in
 *   whatever units, or by the same amount where both are money, not by every form of one against every form of
 *   the other.
 */
export function preconditionBases(binding: BindingV2, criteria: string): PreconditionOfStep[] {
  const { steps } = binding;
  if (!steps.some((step) => step.kind === "see")) return [];

  // Lines of the criteria text, and which of them the quote stands on (it is whole lines: binding-v2's `render`).
  const lines: { line: number; start: number; end: number; text: string }[] = [];
  let offset = 0;
  for (const [index, text] of criteria.split("\n").entries()) {
    lines.push({ line: index + 1, start: offset, end: offset + text.length, text: text.replace(/\r$/, "") });
    offset += text.length + 1;
  }
  const own = (line: (typeof lines)[number]) => line.start < binding.quote.end && line.end >= binding.quote.start;
  const elsewhere = lines.filter((line) => !own(line)).flatMap((line) => statedFigures(line.text).map((figure) => ({ line: line.line, figure })));
  const quote = criteria.slice(binding.quote.start, binding.quote.end);
  // The quote's own figures, but for the one it expects (a figure that touches the expected value's place).
  const expectedAt = binding.expected;
  const ownFigures = statedFigures(quote).filter((figure) => figure.end <= expectedAt.start || figure.start >= expectedAt.end);

  const writes = steps.map((_step, index) => index).filter((index) => {
    const step = steps[index]!;
    return step.kind === "act" && step.expects.write === "one";
  });
  const firstSee = steps.findIndex((step) => step.kind === "see");
  const firstWrite = writes[0];
  const firstLaterWrite = writes.find((index) => index > firstSee);
  const observedPlace = placeKey(binding.observation);
  const seen = steps.map((step) => (step.kind === "see" ? expectedInUnit(step.expected.value, step.reading.unit) : undefined));

  const out: PreconditionOfStep[] = [];
  const byIndex = new Map<number, PreconditionOfStep>();
  steps.forEach((step, index) => {
    if (step.kind !== "see") return;
    // The value as an amount in the unit of its own reading: the figures that state it. Every comparison below is
    // with these, so a figure stated in units meets a value read in hundredths, and the reverse.
    const amounts = sameAmount(step.expected.value, step.reading.unit);
    const value = amounts[0]!;
    const counted = (figure: string) => (figure === value ? "" : `, as the same amount counted in ${step.reading.unit === "currency-hundredths" ? "units" : "hundredths"} (the value is read in ${step.reading.unit})`);
    const worked: WorkedBasis[] = [];
    const words: string[] = [];
    const n = index + 1;

    // What produced the state this step shows: nothing yet (the starting state), the setup actions before the
    // check's first `see`, or the journey's own actions after it.
    const writesBefore = writes.filter((at) => at < index).map((at) => at + 1);
    const seenAt: SeenAt = firstWrite === undefined || index < firstWrite ? "starting-state" : firstLaterWrite === undefined || index < firstLaterWrite ? "after-setup-actions" : "after-journey-actions";
    const listed = (numbers: number[]) => (numbers.length === 1 ? `step ${numbers[0]}` : `steps ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`);

    // The stricter cutoff, approved by the owner on 3 December 2026: only a value seen before any write the check declares.
    if (binding.setup.kind === "fixture" && seenAt === "starting-state") {
      worked.push({ basis: "fixture-start" });
      words.push(
        `fixture-start, a synthetic starting state: step ${n} is seen after the check's fixture (${binding.setup.method} ${binding.setup.path}), an action the owner approves as a journey item, and before any write the check declares: runtime evidence of the state that fixture created.`,
        "A synthetic starting state was set up for the test. It is not evidence that the application did anything for its users.",
      );
    }
    if (seenAt === "after-setup-actions") {
      words.push(`Step ${n} is seen after ${listed(writesBefore)}, the setup actions that come before the check's first sight, so it is not a synthetic starting state: what it shows may have been produced by those actions. Code does not settle it.`);
    }

    // The witness window: the last write before this step, and the last sight of the same reading before that
    // write, since the write before it. The observation's own element is no witness, however it is read.
    let waitsOn: number | undefined;
    let witnessHolds = false;
    const write = Math.max(-1, ...writes.filter((at) => at < index));
    if (write >= 0 && placeKey(step.reading) !== observedPlace && seen[index] !== undefined) {
      const from = Math.max(-1, ...writes.filter((at) => at < write));
      let before = -1;
      for (let at = from + 1; at < write; at++) {
        const earlier = steps[at]!;
        if (earlier.kind === "see" && seen[at] !== undefined && readingKey(earlier.reading) === readingKey(step.reading)) before = at;
      }
      if (before >= 0 && seen[before] !== seen[index]) {
        const earlier = byIndex.get(before)!;
        worked.push({ basis: "witnessed", write: write + 1, before: before + 1, valueBefore: earlier.value });
        words.push(
          `witnessed: step ${n} is seen after the write of step ${write + 1} with ${step.expected.value}, and step ${before + 1} saw the same reading with ${earlier.value} before that write. It supports only the value after the write.`,
          "A witnessed value that depends on what this check reads can hide a failure as Unverified.",
        );
        witnessHolds = earlier.settled;
        if (!witnessHolds) {
          // Supported once the earliest step that needs a person's basis has one.
          waitsOn = earlier.waitsOn ?? earlier.step;
          words.push(`The value step ${before + 1} saw before that write is not settled by code: this witness holds once step ${waitsOn} has a recorded basis.`);
        }
      }
    }

    const flags: FigureFlag[] = [];
    for (const { line, figure } of elsewhere) {
      if (!amounts.includes(figure.value)) continue;
      flags.push({ flag: "another-line", line, written: figure.written });
      words.push(`Flagged: the value ${step.expected.value} equals the figure "${figure.written}" that line ${line} of the criteria text states${counted(figure.value)}. Another statement's answer is not a basis for a precondition.`);
    }
    // The check's own expected value, in the unit of its observation: the same figure in whatever units, or the same
    // amount if both are money. Not every form of one against every form of the other: 2499.00 units is not 24.99
    // units, and a count of 1 is not 100 hundredths.
    if (sameValue(step.expected.value, step.reading.unit, binding.expected.value, binding.observation.unit)) {
      flags.push({ flag: "own-expected" });
      const { unit } = step.reading;
      const other = binding.observation.unit;
      words.push(
        unit === other
          ? `Flagged: the value ${step.expected.value} is the value this check expects to read.`
          : unit === "plain" || other === "plain"
            ? `Flagged: the value ${step.expected.value}, read in ${unit}, is the same figure as the value this check expects to read, ${binding.expected.value} in ${other}.`
            : inHundredths(step.expected.value, unit) === inHundredths(binding.expected.value, other)
              ? `Flagged: the value ${step.expected.value}, read in ${unit}, is the same amount as the value this check expects to read, ${binding.expected.value} in ${other}.`
              : `Flagged: the value ${step.expected.value}, read in ${unit}, is the same figure as the value this check expects to read, ${binding.expected.value} in ${other}, in another unit.`,
      );
    }
    const place = step.expected.from === "quote" ? { start: step.expected.start, end: step.expected.end } : undefined;
    const ownMatches = ownFigures.filter((figure) => amounts.includes(figure.value) && (place === undefined || figure.end <= place.start || figure.start >= place.end));
    for (const [written, figure] of [...(place === undefined ? [] : [[quote.slice(place.start, place.end), value]]), ...ownMatches.map((one) => [one.written, one.value])] as [string, string][]) {
      flags.push({ flag: "own-quote", written });
      words.push(`Flagged: the value ${step.expected.value} is the figure "${written}" of the check's own quote${counted(figure)}. Another answer of the same statement is not a basis: an approver who reads it as a starting condition records own-quote-condition, with the quote's words.`);
    }

    const holds = worked.some((basis) => basis.basis === "fixture-start") || witnessHolds;
    const settled = holds && flags.length === 0;
    const pending = !settled && flags.length === 0 && waitsOn !== undefined;
    const personMustRecord = !settled && !pending;
    if (worked.length === 0) words.push(`Step ${n} has no basis worked out in code: it is neither seen after a fixture before any write the check declares, nor seen to change across a write.`);
    if (flags.length > 0 && worked.length > 0) words.push("A basis worked out in code does not settle a flagged value by itself.");
    if (settled) words.push(`Settled in code: nothing for a person to record for step ${n}.`);
    if (personMustRecord) words.push(RECORDED_WORDS);
    const entry: PreconditionOfStep = { step: n, value: step.expected.value, from: step.expected.from, seenAt, writesBefore, worked, flags, settled, ...(pending ? { waitsOn } : {}), personMustRecord, words };
    byIndex.set(index, entry);
    out.push(entry);
  });
  return out;
}
