// What supports a precondition (docs/design/PRECONDITION-SUPPORT.md, approved by the owner on 3 December 2026,
// stage 1, the engine): `preconditionBases` and the one reader of figures it flags with. Pure: no browser, no
// model, nothing sent anywhere. That every binding of the cases is one the engine takes, and that the approval kit
// gives the same answers, is held in remote-approval-kit.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PRECONDITION_BASES, preconditionBases, statedFigures } from "../src/remote/check-rules.ts";
import { preconditionCases, preconditionVectorsText, summary } from "./vectors/precondition-cases.ts";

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
  assert.deepEqual(PRECONDITION_BASES, ["witnessed", "fixture-start", "follows-from-steps", "own-quote-condition", "signed-configuration"]);
  assert.ok(Object.isFrozen(PRECONDITION_BASES));
  assert.throws(() => (PRECONDITION_BASES as unknown as string[]).push("line"));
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
    assert.match(start.words.join(" "), /^fixture-start, a synthetic starting state: step \d is seen after the check's fixture \(POST \/api\/test\/shop-state\), an action the owner approves as a journey item, and before any write the check declares: runtime evidence of the state that fixture created\. A synthetic starting state was set up for the test\. It is not evidence that the application did anything for a customer\./);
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
      assert.equal(step.seenAt === "starting-state", step.writesBefore.length === 0, one.name);
    }
  }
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
  assert.match(paidAfter!.words.join(" "), /^witnessed: step 12 is seen after the write of step 11 with 1, and step 7 saw the same reading with 0 before that write\. It supports only the value after the write\./);
  assert.match(paidAfter!.words.join(" "), /A witnessed value that depends on what this check reads can hide a failure as Unverified\./);
  assert.match(lines!.words.join(" "), /Step 13 has no basis worked out in code[^]*A person must record a basis for it from the list: follows-from-steps \(naming the approved steps that fix the value\), own-quote-condition \(with the words of the quote that state it as a starting condition\), or signed-configuration/);
  const pair = byName("one side");
  const flagged = preconditionBases(pair.binding, pair.criteria).at(-1)!;
  assert.deepEqual(flagged.flags, [{ flag: "another-line", line: 3, written: "129" }]);
  assert.match(flagged.words.join(" "), /Flagged: the value 129 equals the figure "129" that line 3 of the criteria text states\. Another statement's answer is not a basis for a precondition\.[^]*A basis worked out in code does not settle a flagged value by itself\./);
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
