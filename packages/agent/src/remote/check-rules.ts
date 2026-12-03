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
 * these is refused, never repaired.
 */
export function checkProblems(binding: Binding | BindingV2): string[] {
  const problems = bindingProblems(binding);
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

