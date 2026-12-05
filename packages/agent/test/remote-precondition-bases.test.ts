// What supports a precondition (docs/design/PRECONDITION-SUPPORT.md, approved by the owner on 3 December 2026,
// stage 1, the engine): `preconditionBases` and the one reader of figures it flags with; and what a person records
// for a precondition, held by `preconditionsSettled`, with `approved-setup-state` (the owner's decision of
// 5 December 2026). Pure: no browser, no model, nothing sent anywhere. That every binding of the cases is one the
// engine takes, and that the approval kit gives the same answers, is held in remote-approval-kit.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PRECONDITION_BASES, preconditionBases, preconditionsSettled, RECORDED_BASES, RECORDED_BASIS_PROBLEMS, statedFigures, type PreconditionOfStep, type RecordedBasisKind } from "../src/remote/check-rules.ts";
import type { BindingV2 } from "../src/remote/binding-v2.ts";
import { preconditionCases, preconditionVectorsText, recordedCases, recordedVectorsText, settledSummary, summary } from "./vectors/precondition-cases.ts";

test("every case named in the design gets the bases, flags and outcome written for it", () => {
  const cases = preconditionCases();
  assert.equal(new Set(cases.map((one) => one.name)).size, cases.length);
  for (const one of cases) assert.deepEqual(preconditionBases(one.binding, one.criteria).map(summary), one.expected, one.name);
});

test("the vectors file is what the engine works out for every case, words and all", () => {
  // Written by test/vectors/write-precondition-vectors.mts. A change here is a change of what an approver is told.
  assert.equal(readFileSync(new URL("./vectors/precondition-bases-v1.json", import.meta.url), "utf8"), preconditionVectorsText());
});

test("the list of bases is closed, and no line of the criteria text is on it", () => {
  assert.deepEqual(PRECONDITION_BASES, ["witnessed", "fixture-start", "follows-from-steps", "own-quote-condition", "approved-setup-state", "signed-configuration"]);
  assert.ok(Object.isFrozen(PRECONDITION_BASES));
  assert.throws(() => (PRECONDITION_BASES as unknown as string[]).push("line"));
  // The ones a person records: all of the list but the two worked out in code.
  assert.deepEqual(RECORDED_BASES, PRECONDITION_BASES.filter((basis) => basis !== "witnessed" && basis !== "fixture-start"));
  assert.ok(Object.isFrozen(RECORDED_BASES));
  assert.ok(Object.isFrozen(RECORDED_BASIS_PROBLEMS));
  // Code works out two of them and never claims one a person records.
  for (const one of preconditionCases()) {
    for (const step of preconditionBases(one.binding, one.criteria)) {
      assert.ok(step.worked.every((basis) => basis.basis === "witnessed" || basis.basis === "fixture-start"), one.name);
      assert.equal(step.settled, step.flags.length === 0 && step.worked.length > 0 && step.waitsOn === undefined && !step.personMustRecord, one.name);
      assert.equal([step.settled, step.waitsOn !== undefined, step.personMustRecord].filter(Boolean).length, 1, one.name);
    }
  }
});

test("a synthetic starting state: only a value seen after a fixture and before any write, and it is never said to show that the application worked", () => {
  const byName = (part: string) => preconditionCases().find((one) => one.name.includes(part))!;
  const prepared = byName("a journey that needs no sign-in, after a fixture that sets its state up");
  const [paid, welcome, paidAfter] = preconditionBases(prepared.binding, prepared.criteria);
  for (const start of [paid!, welcome!]) {
    assert.deepEqual([start.seenAt, start.writesBefore, start.worked, start.settled], ["starting-state", [], [{ basis: "fixture-start" }], true]);
    assert.match(start.words.join(" "), /^fixture-start, a synthetic starting state: step \d is seen after the check's fixture \(POST \/api\/test\/shop-state\), an action the owner approves as a journey item, and before any write the check declares: runtime evidence of the state that fixture created\. A synthetic starting state was set up for the test\. It is not evidence that the application did anything for its users\./);
  }
  assert.deepEqual([paidAfter!.seenAt, paidAfter!.writesBefore, paidAfter!.settled], ["after-journey-actions", [6], true]);
  // Without a fixture, a value seen before any write is a starting state that nothing set up: code settles nothing.
  const fresh = byName("no fixture: a value seen before any write");
  assert.ok(preconditionBases(fresh.binding, fresh.criteria).every((step) => !step.worked.some((basis) => basis.basis === "fixture-start")));
  // Every case: fixture-start only where nothing was written before the step, and only after a fixture.
  for (const one of preconditionCases()) {
    for (const step of preconditionBases(one.binding, one.criteria)) {
      const fixtureStart = step.worked.some((basis) => basis.basis === "fixture-start");
      assert.equal(fixtureStart, step.seenAt === "starting-state" && one.binding.setup.kind === "fixture", one.name);
      // A check carried out after a journey starts where its journey ended: none of its steps is a starting state.
      assert.equal(step.seenAt === "starting-state", step.writesBefore.length === 0 && one.binding.after === undefined, one.name);
    }
  }
  const read = byName("a check carried out after a journey (a read)");
  const [sight] = preconditionBases(read.binding, read.criteria);
  assert.deepEqual([sight!.seenAt, sight!.writesBefore, sight!.worked, sight!.offered], ["after-journey-actions", [], [], ["own-quote-condition"]]);
  assert.match(sight!.words.join(" "), /^Step 2 is seen in the browser of the journey "shop-checkout-journey", once that journey has done every one of its steps: what it shows is a result of the journey's actions, not a starting state\./);
});

test("each step says in words what supports it and what a person must do", () => {
  const byName = (part: string) => preconditionCases().find((one) => one.name.includes(part))!;
  const blanket = byName("the blanket journey");
  const [paidBefore, , paidAfter, lines] = preconditionBases(blanket.binding, blanket.criteria);
  // The stricter cutoff the owner approved on 3 December 2026: seen after signing in and adding to the cart, the
  // starting values are no synthetic starting state, and a person records a basis for them.
  assert.deepEqual([paidBefore!.seenAt, paidBefore!.writesBefore, paidBefore!.worked], ["after-setup-actions", [4, 6], []]);
  assert.match(paidBefore!.words.join(" "), /^Step 7 is seen after steps 4 and 6, the setup actions that come before the check's first sight, so it is not a synthetic starting state: what it shows may have been produced by those actions\. Code does not settle it\./);
  assert.match(paidBefore!.words.join(" "), /A person must record a basis for it from the list/);
  assert.equal(paidBefore!.personMustRecord, true);
  assert.deepEqual([paidAfter!.seenAt, paidAfter!.waitsOn], ["after-journey-actions", 7]);
  assert.match(paidAfter!.words.join(" "), /^Step 12 is seen after step 11, a write of the journey after the check's first sight: what it shows is a result of the journey's own actions\. witnessed: step 12 is seen after the write of step 11 with 1, and step 7 saw the same reading with 0 before that write\. It supports only the value after the write\./);
  assert.match(paidAfter!.words.join(" "), /A witnessed value that depends on what this check reads can hide a failure as Unverified\./);
  assert.match(lines!.words.join(" "), /Step 13 has no basis worked out in code[^]*A person must record a basis for it from the list\. Offered for step 13: follows-from-steps \(naming the approved steps before step 13 that fix the value, at least one of them a write: how many things were added or paid, not a rule of the application that a statement states\) or own-quote-condition \(only where the requirement's own words state this starting condition: those words of the quote, whole words with a letter, apart from the value the check expects\)\. signed-configuration is on the list, but there is no signed configuration yet: it settles nothing\. Until a basis is recorded for it, the check is not approved\./);
  // Seen after paying, the line count is a result of the journey: approved setup state is not offered for it.
  assert.deepEqual([lines!.seenAt, lines!.offered], ["after-journey-actions", ["follows-from-steps", "own-quote-condition"]]);
  assert.doesNotMatch(lines!.words.join(" "), /approved-setup-state|Approved setup state/);
  const pair = byName("one side");
  const flagged = preconditionBases(pair.binding, pair.criteria).at(-1)!;
  assert.deepEqual(flagged.flags, [{ flag: "another-line", line: 3, written: "129" }]);
  assert.match(flagged.words.join(" "), /Flagged: the value 129 equals the figure "129" that line 3 of the criteria text states\. Another statement's answer is not a basis for a precondition\.[^]*A basis worked out in code does not settle a flagged value by itself\./);
  // The owner's decision of 5 December 2026 (option (a)): a flagged value is offered the quote's own words alone.
  assert.deepEqual([flagged.seenAt, flagged.offered], ["after-journey-actions", ["own-quote-condition"]]);
  assert.match(flagged.words.join(" "), /Offered for step 14: own-quote-condition \(only where the requirement's own words state this starting condition[^]*\)\. follows-from-steps is not offered for step 14: its value is flagged, and what named steps do does not settle a value equal to another line's figure, the check's own expected value or another figure of its own quote \(the owner's decision of 5 December 2026\)\. Only the requirement's own words can settle step 14: where the quote itself states this starting condition, an approver records those words; where it does not, the check stays out and the statement Unverified\./);
  const words = byName("written in words");
  assert.deepEqual(preconditionBases(words.binding, words.criteria).at(-1)!.flags, [{ flag: "another-line", line: 3, written: "one hundred and twenty-nine" }]);
  const arabic = byName("Arabic-Indic");
  assert.deepEqual(preconditionBases(arabic.binding, arabic.criteria).at(-1)!.flags, [{ flag: "another-line", line: 3, written: "١٢٩" }]);
  const waits = byName("waits for that step's");
  assert.match(preconditionBases(waits.binding, waits.criteria).at(-1)!.words.join(" "), /The value step 7 saw before that write is not settled by code: this witness holds once step 7 has a recorded basis\./);
  // Money read in one unit and stated in the other: the flag says so in words.
  const inHundredths = byName("value read in hundredths");
  const charged = preconditionBases(inHundredths.binding, inHundredths.criteria).at(-1)!;
  assert.deepEqual(charged.flags, [{ flag: "another-line", line: 3, written: "24.99" }]);
  assert.match(charged.words.join(" "), /Flagged: the value 2499 equals the figure "24\.99" that line 3 of the criteria text states, as the same amount counted in units \(the value is read in currency-hundredths\)\. Another statement's answer is not a basis for a precondition\./);
  const inUnits = byName("value read in units");
  const chargedInUnits = preconditionBases(inUnits.binding, inUnits.criteria).at(-1)!;
  assert.deepEqual(chargedInUnits.flags, [{ flag: "another-line", line: 3, written: "2499" }]);
  assert.match(chargedInUnits.words.join(" "), /Flagged: the value 24\.99 equals the figure "2499" that line 3 of the criteria text states, as the same amount counted in hundredths \(the value is read in currency-units\)\./);
  const mirror = byName("mirror element read in hundredths");
  assert.match(preconditionBases(mirror.binding, mirror.criteria).at(-1)!.words.join(" "), /Flagged: the value 2499, read in currency-hundredths, is the same amount as the value this check expects to read, 24\.99 in currency-units\./);
  const mirrorInUnits = byName("mirror element read in units");
  assert.match(preconditionBases(mirrorInUnits.binding, mirrorInUnits.criteria).at(-1)!.words.join(" "), /Flagged: the value 24\.99, read in currency-units, is the same amount as the value this check expects to read, 2499 in currency-hundredths\./);
  const sameFigure = byName("flagged as the same figure");
  assert.match(preconditionBases(sameFigure.binding, sameFigure.criteria).at(-1)!.words.join(" "), /Flagged: the value 100, read in plain, is the same figure as the value this check expects to read, 100 in currency-hundredths\./);
  const figureInUnits = byName("2499 in hundredths against an expected $2499 in units");
  assert.match(preconditionBases(figureInUnits.binding, figureInUnits.criteria).at(-1)!.words.join(" "), /Flagged: the value 2499, read in currency-hundredths, is the same figure as the value this check expects to read, 2499 in currency-units, in another unit\./);
  const figureInHundredths = byName("1 in units against an expected 1 in hundredths");
  assert.match(preconditionBases(figureInHundredths.binding, figureInHundredths.criteria).at(-1)!.words.join(" "), /Flagged: the value 1, read in currency-units, is the same figure as the value this check expects to read, 1 in currency-hundredths, in another unit\./);
  const ownPrice = byName("another figure of the check's own quote in units");
  const ownPriceStep = preconditionBases(ownPrice.binding, ownPrice.criteria).at(-1)!;
  assert.deepEqual(ownPriceStep.flags, [{ flag: "own-quote", written: "24.99" }]);
  assert.match(ownPriceStep.words.join(" "), /Flagged: the value 2499 is the figure "24\.99" of the check's own quote, as the same amount counted in units \(the value is read in currency-hundredths\)\./);
  const quoted = byName("in a new browser");
  assert.match(preconditionBases(quoted.binding, quoted.criteria)[0]!.words.join(" "), /Flagged: the value 1 is the figure "1" of the check's own quote\. Another answer of the same statement is not a basis/);
});

test("it is pure: the same answer twice, and nothing it is handed is changed", () => {
  for (const one of preconditionCases()) {
    const before = JSON.stringify(one.binding);
    assert.deepEqual(preconditionBases(one.binding, one.criteria), preconditionBases(one.binding, one.criteria));
    assert.equal(JSON.stringify(one.binding), before);
  }
});

test("the one reader of figures: digits of any script, thousands and decimals, and English number words, by value", () => {
  const read = (text: string) => statedFigures(text).map((figure) => [figure.written, figure.value]);
  // Digits of any script, each by its value.
  assert.deepEqual(read("129 ١٢٩ ۱۲۹ １２９ १२९ 𝟏𝟐𝟗"), ["129", "١٢٩", "۱۲۹", "１２９", "१२९", "𝟏𝟐𝟗"].map((written) => [written, "129"]));
  assert.deepEqual(read("0 ٠ ０"), [["0", "0"], ["٠", "0"], ["０", "0"]]);
  // Thousands and decimals; noughts at the end of decimals and at the start do not change the value.
  assert.deepEqual(read("1,250 and 24.99 and 100.00 and 007 and ٢٤٫٩٩ and ١٬٢٥٠"), [["1,250", "1250"], ["24.99", "24.99"], ["100.00", "100"], ["007", "7"], ["٢٤٫٩٩", "24.99"], ["١٬٢٥٠", "1250"]]);
  // Words.
  assert.deepEqual(read("zero, one, nineteen, twenty, twenty-nine, Twenty nine, a hundred, one hundred and twenty-nine, twelve hundred, two thousand five hundred, a thousand and one"), [
    ["zero", "0"], ["one", "1"], ["nineteen", "19"], ["twenty", "20"], ["twenty-nine", "29"], ["Twenty nine", "29"], ["a hundred", "100"], ["one hundred and twenty-nine", "129"], ["twelve hundred", "1200"], ["two thousand five hundred", "2500"], ["a thousand and one", "1001"],
  ]);
  // A heading's number, a version label and a date are figures like any other: they flag, and nothing more.
  assert.deepEqual(read("# Release 2, version 2.1, 3 December 2026"), [["2", "2"], ["2.1", "2.1"], ["3", "3"], ["2026", "2026"]]);
  // A list's number at the start of a line is read like any other figure: a hard wrap that puts a figure there looks
  // the same, and a flag too many is the safe side.
  assert.deepEqual(read("1. A first order\n2) a second"), [["1", "1"], ["2", "2"]]);
  assert.deepEqual(read("earns points numbering\n129. They are credited"), [["129", "129"]]);
  // Its limits: ordinals, a sign, "a" alone and numbers that are not decimal digits are not read.
  assert.deepEqual(read("A first order, the second, -5, ², Ⅻ, ①"), [["5", "5"]]);
  assert.deepEqual(read("2 thousand"), [["2", "2"]]);
  // Known limits, not patched spelling by spelling: grouping by points or in the Indian way, and number words joined
  // by another dash than a hyphen, are read as other figures. A miss settles nothing by itself.
  assert.deepEqual(read("1.250"), [["1.250", "1.25"]]);
  assert.deepEqual(read("twenty\u2013nine"), [["twenty", "20"], ["nine", "9"]]);
  assert.deepEqual(read("someone and an order"), []);
});

// ---- what a person records: approved setup state (the owner, 5 December 2026) and the rest of the list ----------

test("every case of what a person records gets the outcome written for it", () => {
  const cases = recordedCases();
  assert.equal(new Set(cases.map((one) => one.name)).size, cases.length);
  for (const one of cases) assert.deepEqual(settledSummary(preconditionsSettled(one.binding, one.criteria, one.recorded)), one.expected, one.name);
});

/**
 * The bytes of the two files of precondition vectors, as approved-setup-state (the owner's decision of 5 December 2026)
 * left them: a control plane is held to these. A change of either is a change of what an approver is told or of what
 * a control plane accepts, and is pinned here again on purpose, or not at all.
 */
const PRECONDITION_VECTOR_FILES: Record<string, string> = {
  "precondition-bases-v1.json": "ad3c28e0c446a446ea1b6aea515cd229eab77acfa538d7e13dac4044c435c777",
  "precondition-recorded-v1.json": "1b9a6604bc32b717f034434391875bdfed9d82ff19eacf44bf87a68fc7d1f5de",
};

test("the two files of precondition vectors are the bytes that were pinned", () => {
  for (const [name, sha256] of Object.entries(PRECONDITION_VECTOR_FILES)) assert.equal(createHash("sha256").update(readFileSync(new URL(`./vectors/${name}`, import.meta.url))).digest("hex"), sha256, name);
});

test("the vectors file of what a person records is what the engine works out for every case", () => {
  // Written by test/vectors/write-precondition-vectors.mts. A change here is a change of what a control plane accepts.
  assert.equal(readFileSync(new URL("./vectors/precondition-recorded-v1.json", import.meta.url), "utf8"), recordedVectorsText());
});

/** A record of `basis` for `base`'s step as a control plane would write one, from what it is shown and nothing else. */
function recordFor(basis: RecordedBasisKind, base: PreconditionOfStep, binding: BindingV2, criteria: string): unknown {
  const steps = binding.steps;
  const before = steps.flatMap((step, index) => (index + 1 < base.step ? [{ step, number: index + 1 }] : []));
  if (basis === "follows-from-steps") {
    const writes = before.filter(({ step }) => step.kind === "act" && step.expects.write === "one").map(({ number }) => number);
    return { step: base.step, basis, steps: writes.length > 0 ? writes : [base.step] };
  }
  if (basis === "approved-setup-state") return { step: base.step, basis, steps: base.writesBefore.length > 0 ? base.writesBefore : [base.step], value: base.value };
  if (basis === "own-quote-condition") {
    const quote = criteria.slice(binding.quote.start, binding.quote.end);
    // The first whole word with a letter apart from the value expected, or else the quote's first word.
    const words = [...quote.matchAll(/[\p{L}\p{M}\p{Nd}]+/gu)];
    const word = words.find((one) => /\p{L}/u.test(one[0]) && (one.index + one[0].length <= binding.expected.start || one.index >= binding.expected.end)) ?? words[0]!;
    return { step: base.step, basis, words: { start: word.index, end: word.index + word[0].length, text: word[0] } };
  }
  return { step: base.step, basis };
}

test("what is offered for a step is exactly what is taken for it: every basis of the list, for every step of every case", () => {
  let offeredSome = 0;
  for (const one of [...preconditionCases(), ...recordedCases()]) {
    // Against another text than the binding's revision, nothing is taken, whatever is offered for it.
    if (createHash("sha256").update(one.criteria).digest("hex") !== one.binding.snapshotSha256) {
      for (const base of preconditionBases(one.binding, one.criteria)) {
        for (const basis of RECORDED_BASES) assert.deepEqual(preconditionsSettled(one.binding, one.criteria, [recordFor(basis, base, one.binding, one.criteria)]), { settled: false, steps: [], problems: [RECORDED_BASIS_PROBLEMS.otherText] }, one.name);
      }
      continue;
    }
    for (const base of preconditionBases(one.binding, one.criteria)) {
      assert.ok(!base.offered.includes("signed-configuration"), one.name);
      assert.ok(base.personMustRecord || base.offered.length === 0, one.name);
      for (const basis of RECORDED_BASES) {
        const settled = preconditionsSettled(one.binding, one.criteria, [recordFor(basis, base, one.binding, one.criteria)]);
        const step = settled.steps.find((other) => other.step === base.step)!;
        const taken = step.settledBy === "recorded" && step.problems.length === 0;
        assert.equal(taken, base.offered.includes(basis), `${one.name}: step ${base.step}, ${basis}`);
        if (taken) offeredSome += 1;
      }
    }
  }
  assert.ok(offeredSome > 50);
});

test("approved setup state: offered only for a value seen after the setup actions that is not flagged, and said apart from the other two kinds of state", () => {
  for (const one of [...preconditionCases(), ...recordedCases()]) {
    for (const base of preconditionBases(one.binding, one.criteria)) {
      const words = base.words.join(" ");
      const setupState = base.offered.includes("approved-setup-state");
      assert.equal(setupState, base.personMustRecord && base.seenAt === "after-setup-actions" && base.flags.length === 0, `${one.name}: step ${base.step}`);
      // follows-from-steps: never for a flagged value, whatever its label (the owner's decision of 5 December 2026).
      const follows = base.offered.includes("follows-from-steps");
      assert.equal(follows, base.personMustRecord && base.writesBefore.length > 0 && base.flags.length === 0, `${one.name}: step ${base.step}`);
      assert.equal(/follows-from-steps is not offered for step \d+: its value is flagged/.test(words), base.personMustRecord && base.writesBefore.length > 0 && base.flags.length > 0, `${one.name}: step ${base.step}`);
      // A flagged value: the quote's own words alone, or nothing, and the words say which.
      if (base.flags.length > 0) assert.ok(base.offered.every((basis) => basis === "own-quote-condition"), `${one.name}: step ${base.step}`);
      assert.equal(/Only the requirement's own words can settle step \d+/.test(words), base.personMustRecord && base.flags.length > 0 && base.offered.includes("own-quote-condition"), `${one.name}: step ${base.step}`);
      assert.equal(/Nothing on the list can settle step \d+: the check stays out, and the statement Unverified\./.test(words), base.personMustRecord && base.flags.length > 0 && base.offered.length === 0, `${one.name}: step ${base.step}`);
      // Approved setup state can hide a failure as Unverified, as a witness can: said wherever it is offered.
      assert.equal(/an approved setup state that depends on what this check reads can hide a failure as Unverified\./.test(words), setupState, `${one.name}: step ${base.step}`);
      // Approved setup state, in words, only where it is offered.
      assert.equal(/Approved setup state is a value a person confirms as what named approved setup steps leave\. It is not a synthetic starting state, not a result of the journey, and not evidence that the application did anything for its users\./.test(words), setupState, `${one.name}: step ${base.step}`);
      assert.equal(new RegExp(`The engine sees the value at step ${base.step} again in every run before the check relies on it: where it is not shown, the check says nothing about the requirement \\(Unverified\\), never a pass and never a failure\\.`).test(words), setupState, `${one.name}: step ${base.step}`);
      // A synthetic starting state (fixture-created state) only before any write; a journey result only after the journey's own write.
      assert.equal(/a synthetic starting state: step/.test(words), base.seenAt === "starting-state" && one.binding.setup.kind === "fixture", `${one.name}: step ${base.step}`);
      assert.equal(/what it shows is a result of the journey's (own )?actions/.test(words), base.seenAt === "after-journey-actions", `${one.name}: step ${base.step}`);
      // A witnessed value is always a journey result.
      if (base.worked.some((basis) => basis.basis === "witnessed")) assert.equal(base.seenAt, "after-journey-actions", one.name);
      // A flagged value seen after the setup actions is told why it is not offered.
      assert.equal(/approved-setup-state is not offered for step \d+: its value is flagged/.test(words), base.personMustRecord && base.seenAt === "after-setup-actions" && base.flags.length > 0, `${one.name}: step ${base.step}`);
      assert.match(words, base.personMustRecord ? /signed-configuration is on the list, but there is no signed configuration yet: it settles nothing\. Until a basis is recorded for it, the check is not approved\./ : /^(?![^]*signed-configuration)/);
    }
  }
  // The shop's checkout journey, as the dashboard writes it: each starting value is offered approved setup state, naming
  // its setup steps and its value as written.
  // A quote that is its value alone has no words of a starting condition to name.
  const alone = preconditionCases().find((one) => one.binding.id === "welcome-quote-value-alone")!;
  assert.deepEqual(preconditionBases(alone.binding, alone.criteria)[0]!.offered, ["follows-from-steps", "approved-setup-state"]);
  const checkout = preconditionCases().find((one) => one.binding.id === "shop-checkout-journey")!;
  const bases = preconditionBases(checkout.binding, checkout.criteria);
  for (const start of bases.slice(0, 3)) {
    assert.deepEqual([start.seenAt, start.writesBefore, start.flags, start.offered], ["after-setup-actions", [4, 6], [], ["follows-from-steps", "own-quote-condition", "approved-setup-state"]]);
    assert.match(start.words.join(" "), new RegExp(`Offered for step ${start.step}: [^]* or approved-setup-state \\(naming the setup steps, of steps 4 and 6, whose result the value is, and confirming the value 0 as written in step ${start.step}\\)\\.`));
  }
  // A flagged starting value: 0, the figure of a heading "Release 0".
  const flagged = preconditionCases().find((one) => one.name.startsWith("a witness whose value before is flagged"))!;
  const [first] = preconditionBases(flagged.binding, flagged.criteria);
  assert.deepEqual([first!.seenAt, first!.flags, first!.offered], ["after-setup-actions", [{ flag: "another-line", line: 1, written: "0" }], ["own-quote-condition"]]);
  assert.match(first!.words.join(" "), /approved-setup-state is not offered for step 7: its value is flagged, and what a person confirms setup steps leave does not settle a value equal to another line's figure, the check's own expected value or another figure of its own quote \(no reciprocal preconditions\)\./);
});

test("the shop's three journeys are settled with approved setup state, and only when every starting value has a basis", () => {
  const byId = (id: string) => preconditionCases().find((one) => one.binding.id === id && one.criteria.startsWith("A first paid order"))!;
  const startsOf = (one: { binding: BindingV2; criteria: string }) => preconditionBases(one.binding, one.criteria).filter((base) => base.seenAt === "after-setup-actions");
  for (const [id, after] of [
    ["shop-welcome-bonus-first-paid-order", []],
    ["shop-blanket-purchase-award", [{ step: 13, basis: "follows-from-steps", steps: [6, 11] }, { step: 14, basis: "follows-from-steps", steps: [6, 11] }]],
    ["shop-checkout-journey", [{ step: 14, basis: "follows-from-steps", steps: [6, 12] }, { step: 15, basis: "follows-from-steps", steps: [6, 12] }]],
  ] as const) {
    const one = byId(id);
    const starts = startsOf(one).map((base) => ({ step: base.step, basis: "approved-setup-state", steps: [4, 6], value: base.value }));
    assert.ok(starts.length >= 2, id);
    const all = preconditionsSettled(one.binding, one.criteria, [...starts, ...after]);
    assert.equal(all.settled, true, id);
    // The paid order seen after paying rests on the first starting value's recorded basis: witnessed, settled in code once that is recorded.
    assert.ok(all.steps.some((step) => step.settledBy === "witnessed"), id);
    // Leave any one starting value out, and the check is not settled.
    for (const left of starts) {
      const less = preconditionsSettled(one.binding, one.criteria, [...starts.filter((other) => other !== left), ...after]);
      assert.equal(less.settled, false, `${id}: without step ${left.step}`);
      assert.deepEqual(less.steps.find((step) => step.step === left.step)!.problems, [RECORDED_BASIS_PROBLEMS.missing], id);
    }
  }
});

test("what a person records is read, never trusted: anything that is not a plain list of plain records is refused, and nothing is thrown", () => {
  const one = preconditionCases().find((other) => other.binding.id === "shop-welcome-bonus-first-paid-order")!;
  const ask = (recorded: unknown) => preconditionsSettled(one.binding, one.criteria, recorded);
  const good = [{ step: 7, basis: "approved-setup-state", steps: [4, 6], value: "0" }, { step: 8, basis: "approved-setup-state", steps: [4, 6], value: "0" }];
  assert.equal(ask(good).settled, true);
  // Frozen records, and records read from JSON, are taken.
  assert.equal(ask(Object.freeze(good.map((record) => Object.freeze({ ...record, steps: Object.freeze([...record.steps]) })))).settled, true);
  assert.equal(ask(JSON.parse(JSON.stringify(good))).settled, true);
  // Not a list.
  for (const recorded of [undefined, null, {}, "[]", 7, new Set(good), { 0: good[0], length: 1 }]) assert.deepEqual(ask(recorded).problems, [RECORDED_BASIS_PROBLEMS.notAList], String(recorded));
  class Records extends Array {}
  assert.deepEqual(ask(Records.from(good)).problems, [RECORDED_BASIS_PROBLEMS.notAList]);
  const holey = [, good[1]];
  assert.deepEqual(ask(holey).problems, [RECORDED_BASIS_PROBLEMS.notAList]);
  // Not a record: a getter is not called, an object of a class or with another prototype is not read.
  let called = false;
  const getter = { get step() { called = true; return 7; }, basis: "approved-setup-state", steps: [4, 6], value: "0" };
  class Record { step = 7; basis = "approved-setup-state"; steps = [4, 6]; value = "0"; }
  for (const record of [getter, new Record(), Object.create(good[0]!), { ...good[0], [Symbol("note")]: 1 }, { ...good[0], step: "7" }, { ...good[0], step: 7.5 }, { ...good[0], step: 0 }, { ...good[0], basis: 7 }, null, [7, "approved-setup-state"]]) {
    assert.deepEqual(ask([record, good[1]]).problems, [RECORDED_BASIS_PROBLEMS.notARecord]);
  }
  // A getter on the named steps is not called either, and the record is no record.
  const stepsGetter = { step: 7, basis: "approved-setup-state", get steps() { called = true; return [4, 6]; }, value: "0" };
  assert.deepEqual(ask([stepsGetter, good[1]]).problems, [RECORDED_BASIS_PROBLEMS.notARecord]);
  assert.equal(called, false);
  // Named steps that are not step numbers from 1, once each, lowest first.
  for (const steps of [[], [4, 4], [6, 4], ["4", "6"], [4.5], [-1, 4], [0, 4], [Number.NaN], [Number.POSITIVE_INFINITY], [2 ** 53], [4, , 6], "4,6", { 0: 4 }]) {
    assert.deepEqual(ask([{ ...good[0], steps }, good[1]]).steps[0]!.problems, [RECORDED_BASIS_PROBLEMS.stepsList], JSON.stringify(steps));
  }
  // Words that are not a plain record of a place and the words there.
  const quoteWords = (words: unknown) => ask([{ step: 7, basis: "own-quote-condition", words }, good[1]]).steps[0]!.problems;
  assert.deepEqual(quoteWords({ start: 0, end: 18, text: "A first paid order" }), []);
  for (const words of [new Map<string, unknown>([["start", 0], ["end", 18], ["text", "A first paid order"]]), { start: 0, end: 18 }, { start: 0, end: 18, text: "A first paid order", note: "" }, { start: -1, end: 18, text: "A first paid order" }, { start: 0.5, end: 18, text: "A first paid order" }, { start: "0", end: 18, text: "A first paid order" }, "A first paid order"]) {
    assert.deepEqual(quoteWords(words), [RECORDED_BASIS_PROBLEMS.shape], JSON.stringify(words));
  }
  for (const words of [{ start: 18, end: 0, text: "" }, { start: 0, end: 999, text: "A first paid order" }, { start: 2, end: 20, text: "A first paid order" }]) assert.deepEqual(quoteWords(words), [RECORDED_BASIS_PROBLEMS.wordsNotInQuote], JSON.stringify(words));
  // What throws on being read records nothing, and says so.
  const throwing = new Proxy([], { get() { throw new Error("read"); }, getOwnPropertyDescriptor() { throw new Error("read"); }, ownKeys() { throw new Error("read"); }, getPrototypeOf() { throw new Error("read"); } });
  const answer = ask(throwing);
  assert.deepEqual([answer.settled, answer.problems], [false, [RECORDED_BASIS_PROBLEMS.unreadable]]);
  assert.deepEqual(answer.steps.map((step) => step.problems), [[RECORDED_BASIS_PROBLEMS.missing], [RECORDED_BASIS_PROBLEMS.missing], [RECORDED_BASIS_PROBLEMS.witnessUnsettled]]);
  const throwingRecord = new Proxy({}, { ownKeys() { throw new Error("read"); } });
  assert.deepEqual(ask([throwingRecord, ...good]).problems, [RECORDED_BASIS_PROBLEMS.unreadable]);
  assert.equal(ask([throwingRecord, ...good]).settled, false);
});

test("what a person records is held purely, in fixed words: the same answer twice, nothing it is handed changed, and an unsettled step always says why", () => {
  for (const one of recordedCases()) {
    const [binding, recorded] = [JSON.stringify(one.binding), JSON.stringify(one.recorded)];
    assert.deepEqual(preconditionsSettled(one.binding, one.criteria, one.recorded), preconditionsSettled(one.binding, one.criteria, one.recorded));
    assert.equal(JSON.stringify(one.binding), binding);
    assert.equal(JSON.stringify(one.recorded), recorded);
  }
  // Every problem is one of the fixed words.
  const fixed = new Set<string>(Object.values(RECORDED_BASIS_PROBLEMS));
  for (const one of recordedCases()) {
    const settled = preconditionsSettled(one.binding, one.criteria, one.recorded);
    for (const problem of [...settled.problems, ...settled.steps.flatMap((step) => step.problems)]) assert.ok(fixed.has(problem), problem);
    // A step that is not settled always says why.
    for (const step of settled.steps) if (step.settledBy === undefined) assert.ok(step.problems.length > 0, `${one.name}: step ${step.step}`);
    // Settled only where every step is, and nothing is wrong.
    assert.equal(settled.settled, settled.problems.length === 0 && settled.steps.every((step) => step.settledBy !== undefined && step.problems.length === 0), one.name);
  }
});
