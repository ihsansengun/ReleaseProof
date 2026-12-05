// A check carried out after an approved journey (a "read"; the design of a read after an approved journey, Option
// F), stage 1: the field `after` of a binding of format version 2, the text an approver is shown for it, the rules
// of a read by itself, of a read and its journey, and of a set that holds them. Nothing here carries a read out:
// the check runner refuses every one, before anything is asked of the application (the tests of the runner and of
// a remote run hold that). Every id, path and value here is made up.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { authoriseRemoteRun, scopeSha256, signedStatement, type Approval, type AuthorisedRun, type TrustedKeys } from "../src/remote/authority.ts";
import { bindingProblems, signedBindingStatement, type BindingApproval } from "../src/remote/binding.ts";
import { AFTER_REFUSALS, afterJourneySetProblems, authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Problems, bindingV2Sha256, encodedV2, FORMAT_2, interpretationOf, JOURNEY_ESTABLISHES_STATE, TEMPLATE_VERSION, wordsAsked } from "../src/remote/binding-v2.ts";
import { checkProblems, pairProblems } from "../src/remote/check-rules.ts";
import { admitRemoteRun, RemoteRequestRefused, sha256Hex } from "../src/remote/request.ts";
import { afterOf, PAIR_CRITERIA, pairOf, sealed, type Raw } from "./read-after-journey-pair.ts";
import { READ_VECTORS_FILE, readVectorsText } from "./vectors/read-after-journey-cases.ts";

const pair = pairOf();
const { journey, read, criteria } = pair;
const textOf = (binding: BindingV2) => {
  const rendered = interpretationOf(binding, criteria);
  assert.ok(rendered.ok, rendered.ok ? "" : rendered.refusal);
  return rendered.text;
};
/** The read, changed and sealed again (its text rendered and hashed anew), naming `named` (by default the journey). */
const readWith = (change: (binding: Raw) => void, named: BindingV2 = journey) => sealed(pair.readRaw(change, named), criteria);
const journeyWith = (change: (binding: Raw) => void) => sealed(pair.journeyRaw(change), criteria);
const steps = (binding: Raw) => binding.steps as Raw[];
const encoded = (binding: BindingV2) => encodedV2(binding) as unknown[];

// ---- what was there before stays as it was --------------------------------------------

/**
 * Every file of vectors as it was before `after` existed: the hash of each file's bytes. A control plane is held to these.
 * (precondition-bases-v1.json was on this list as well, as `after` left it, ce7cbef5d51e89df13f82841bcf577e936d05e1e677c3d4bc5625bb59ab137ed.
 * `approved-setup-state`, the owner's decision of 5 December 2026, changed what an approver is told of a precondition on
 * purpose, after `after`: its bytes are pinned since in remote-precondition-bases.test.ts, with the vectors of what a
 * person records.)
 */
const VECTOR_FILES: Record<string, string> = {
  "approval-t1-s1.json": "a5864c4d8ac97386aebad190d7fae6212b4c636f6bb1dac7415ea188d0b5ecc0",
  "envelope-v1.json": "baa73f9aa426d7d7542adc6a7abe5c4bf83a1a4929e8a258cbdd0fa32db08bf6",
  "issuer-v1.json": "ecede2a73946e82731b40bdf2d31b9d297ef0e0b7f97a791b4a9a4848f51bab4",
  "interpretation-v1.txt": "2906fac2c26908b0daab04210e6717d0af734c43664a19ba630a5f1923538454",
};

/** The file of the vectors of a read (test/vectors/read-after-journey-cases.ts), first written with the owner's decision D1 (5 December 2026): the hash of its bytes. */
const READ_VECTORS_SHA256 = "76e78e82d3f1412334bf994a36fbe77ec8d16dff0fff626921b2cac751103cdc";

test("every file of vectors is the bytes it was before a check could be carried out after a journey, and the wording keeps its version", () => {
  for (const [name, sha256] of Object.entries(VECTOR_FILES)) assert.equal(createHash("sha256").update(readFileSync(new URL(`./vectors/${name}`, import.meta.url))).digest("hex"), sha256, name);
  // The text of a binding without `after` is rendered as it always was (the tests of the vectors render every
  // text they hold to the byte), so the wording is not a new one: see TEMPLATE_VERSION's comment.
  assert.equal(TEMPLATE_VERSION, 1);
});

test("a binding without `after` is read, encoded, hashed, rendered and asked about exactly as before the field existed", () => {
  // Absent, it stays absent: nothing is put in its place.
  assert.equal("after" in journey, false);
  assert.equal(encoded(journey).length, 22);
  assert.equal(encoded(journey).at(-1), journey.interpretationSha256);
  // A key that is there with nothing in it is no `after` either: it is encoded, hashed and rendered as one that is not there.
  const empty = BindingV2.parse({ ...journey, after: undefined });
  assert.equal(JSON.stringify(encodedV2(empty)), JSON.stringify(encodedV2(journey)));
  assert.equal(bindingV2Sha256(empty), bindingV2Sha256(journey));
  assert.equal(textOf(empty), textOf(journey));
  assert.deepEqual(bindingV2Problems(empty), bindingV2Problems(journey));
  // Its text has no section of a journey, and its setup is said as before.
  assert.doesNotMatch(textOf(journey), /AFTER A JOURNEY|journey-establishes-state|None of its own/);
  const fresh = sealed(pair.journeyRaw((binding) => (binding.setup = { kind: "fresh-browser" })), criteria);
  assert.match(textOf(fresh), /\nSETUP\nA new browser with nothing stored\. Nothing is sent to the application before the steps\.\n/);
  // It is asked what it was asked, and nothing more.
  assert.deepEqual(Object.keys(wordsAsked(journey)), ["affirmed", "nothingElse", "questions"]);
});

// ---- the field ------------------------------------------------------------------------

test("`after` is strict: a journey's id, the hash of its binding and the approver's word, each of its form, and nothing else", () => {
  const raw = pair.readRaw();
  assert.ok(BindingV2.safeParse(raw).success);
  const not = (change: (after: Raw) => void, what: string) => {
    const copy = structuredClone(raw);
    change(copy.after as Raw);
    assert.ok(!BindingV2.safeParse(copy).success, what);
  };
  for (const key of ["bindingId", "bindingSha256", "affirmed"]) not((after) => delete after[key], `no ${key}`);
  not((after) => (after.more = 1), "a member more");
  for (const affirmed of ["", "yes", true, "journey-establishes-state ", "JOURNEY-ESTABLISHES-STATE", "equals-not-bound-not-change"]) not((after) => (after.affirmed = affirmed), `affirmed ${String(affirmed)}`);
  for (const sha of ["0".repeat(63), "A".repeat(64), "", 7]) not((after) => (after.bindingSha256 = sha), `hash ${String(sha)}`);
  for (const id of ["", "has space", "-lead", "x".repeat(65), 7]) not((after) => (after.bindingId = id), `id ${String(id)}`);
  for (const value of [null, "pair-journey", [], {}]) assert.ok(!BindingV2.safeParse({ ...raw, after: value }).success, JSON.stringify(value));
  assert.equal(JOURNEY_ESTABLISHES_STATE, "journey-establishes-state");
});

test("each member of `after` is hashed and shown: another journey, another hash, or the word and the association added, is another binding and another text", () => {
  const plain = sealed(pair.readRaw((binding) => delete binding.after), criteria);
  const otherId = readWith((binding) => ((binding.after as Raw).bindingId = "another-journey"));
  const otherHash = readWith((binding) => ((binding.after as Raw).bindingSha256 = "1".repeat(64)));
  const all = [plain, read, otherId, otherHash];
  // (The approver's word has one value: what changes it is its being there, with the rest of `after`.)
  assert.equal(new Set(all.map(bindingV2Sha256)).size, all.length);
  assert.equal(new Set(all.map((binding) => binding.interpretationSha256)).size, all.length);
  assert.equal(new Set(all.map(textOf)).size, all.length);
  // Encoded as one member more, the last, with every member of `after` in it as it is.
  assert.deepEqual(encoded(read).at(-1), ["after", journey.id, bindingV2Sha256(journey), JOURNEY_ESTABLISHES_STATE]);
  assert.deepEqual(encoded(read).slice(0, -1), encodedV2(BindingV2.parse({ ...read, after: undefined })));
  // And so is the set that holds it.
  assert.notEqual(bindingsV2Sha256([journey, read]), bindingsV2Sha256([journey, plain]));
});

test("no binding without `after` is encoded as one with it, and no two values of `after` are encoded alike", () => {
  const without = encoded(journey);
  const withIt = encoded(read);
  // One without it ends in a hash, a string; one with it ends in a list, after that hash: one more member, of another kind.
  assert.equal(withIt.length, without.length + 1);
  assert.equal(typeof withIt[withIt.length - 2], "string");
  assert.ok(Array.isArray(withIt[withIt.length - 1]));
  assert.equal(typeof without[without.length - 1], "string");
  // Every value of each member is a string of its own in the list, so ids and hashes cannot run into one another.
  const named = (bindingId: string, bindingSha256: string) => JSON.stringify(encodedV2(BindingV2.parse({ ...read, after: { bindingId, bindingSha256, affirmed: JOURNEY_ESTABLISHES_STATE } })));
  const encodings = [named("a", "1".repeat(64)), named("a1", "1".repeat(64)), named("a", "2".repeat(64)), named("b", "1".repeat(64)), named("a_", "1".repeat(64))];
  assert.equal(new Set(encodings).size, encodings.length);
});

test("the text of a read says what it is: the journey by its id and its binding's hash in full, the approver's word and what it means, and no setup of its own", () => {
  const text = textOf(read);
  const full = bindingV2Sha256(journey);
  assert.match(full, /^[0-9a-f]{64}$/);
  assert.ok(text.includes(`the journey of the approved check pair-journey (binding ${full}), in the browser that journey ran in, in the same run.`), text);
  // In a section of its own, after the steps and before the setup, once.
  const lines = text.split("\n");
  assert.equal(lines.filter((line) => line === "AFTER A JOURNEY").length, 1);
  assert.ok(lines.indexOf("STEPS") < lines.indexOf("AFTER A JOURNEY") && lines.indexOf("AFTER A JOURNEY") < lines.indexOf("SETUP"));
  const section = text.slice(text.indexOf("\nAFTER A JOURNEY\n"), text.indexOf("\nSETUP\n"));
  assert.match(section, /It is never carried out by itself or in a new browser\./);
  assert.match(section, /and never failed, if the journey does not do every one of its steps/);
  assert.match(section, /This check is carried out whether or not the journey's own value is the one it expects\. That can change only whether the journey reads its own value once more before this check starts, or leave this check Unverified\./);
  assert.match(section, /\n\(journey-establishes-state\)\nYou affirm that once that journey has done every one of its steps, with every condition it sees met, the application is in the state this requirement is about\./);
  assert.match(text, /\nSETUP\nNone of its own: the browser the journey named above ran in, as the journey left it\. Nothing is sent to the application for this check before its steps\.\n/);
  assert.doesNotMatch(text, /A new browser with nothing stored/);
  // The words of the association are asked by themselves too, as the text says them.
  const asked = wordsAsked(read);
  assert.deepEqual(asked.association?.code, JOURNEY_ESTABLISHES_STATE);
  assert.ok(text.includes(`\n(${asked.association!.code})\n${asked.association!.words}\n`));
  // Its own steps only open and read, so the affirmation and the question about a marked condition name the
  // journey's steps with its own; everything else it is asked is what the same check without `after` is asked.
  const alone = wordsAsked(BindingV2.parse({ ...read, after: undefined }));
  assert.match(asked.affirmed.words, /only under a condition that neither the steps of the journey named above nor this check's own make true\./);
  assert.match(alone.affirmed.words, /only under a condition that the steps do not make true\./);
  assert.equal(asked.questions["condition-established"], "The steps of the journey named above, with this check's own (shown), make the marked condition true. If they do not, a correct page can be reported as failed.");
  assert.ok(text.includes(`\nWHAT YOU AFFIRMED\n(${asked.affirmed.code})\n${asked.affirmed.words}\n`), text);
  assert.doesNotMatch(text, /only under a condition that the steps do not make true/);
  const { association: _association, affirmed: _affirmed, questions, ...rest } = asked;
  const { affirmed: _alone, questions: aloneQuestions, ...aloneRest } = alone;
  assert.deepEqual(rest, aloneRest);
  assert.deepEqual({ ...questions, "condition-established": "" }, { ...aloneQuestions, "condition-established": "" });
  // The journey's own text does not change for a read naming it.
  assert.equal(textOf(journey), textOf(pairOf().journey));
});

// ---- a read by itself -----------------------------------------------------------------

test("a read by itself: no setup of its own, steps that only open and see, nothing sent by itself, no error answer to a write, and not itself", () => {
  assert.deepEqual(bindingV2Problems(read), []);
  assert.deepEqual(FORMAT_2.problems(read, criteria), []);
  const cases: [string, (binding: Raw) => void, string][] = [
    ["itself", (binding) => ((binding.after as Raw).bindingId = binding.id), AFTER_REFUSALS.itself],
    ["a fixture", (binding) => (binding.setup = { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' }), AFTER_REFUSALS.setup],
    ["a step that types", (binding) => steps(binding).unshift({ kind: "open", path: "/find" }, { kind: "fill", path: "/find", locator: { by: "testid", value: "query" }, value: { from: "literal", text: "x" } }), AFTER_REFUSALS.steps],
    ["a step that presses", (binding) => steps(binding).unshift({ kind: "open", path: "/find" }, { kind: "act", path: "/find", locator: { by: "role", role: "button", name: "Show" }, expects: { write: "none" } }), AFTER_REFUSALS.steps],
    ["a step that writes", (binding) => steps(binding).push({ kind: "open", path: "/buy" }, { kind: "act", path: "/buy", locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: "/purchase" } }, pair.see("count", "2")), AFTER_REFUSALS.steps],
    ["a request sent by itself", (binding) => (binding.background = [{ method: "GET", path: "/ping" }]), AFTER_REFUSALS.background],
    ["an error answer to a write", (binding) => (binding.tolerated = [{ method: "POST", path: "/track", status: 500 }]), AFTER_REFUSALS.tolerated],
    ["an error answer to a delete", (binding) => (binding.tolerated = [{ method: "GET", path: "/a", status: 404 }, { method: "DELETE", path: "/b", status: 404 }]), AFTER_REFUSALS.tolerated],
  ];
  for (const [what, change, refusal] of cases) {
    const binding = readWith(change);
    assert.ok(bindingV2Problems(binding).includes(refusal), `${what}: ${bindingV2Problems(binding).join("; ")}`);
    assert.ok(FORMAT_2.problems(binding, criteria).includes(refusal), what);
  }
  // An error answer to a GET or a HEAD may be accepted, and a page may be opened before it is seen.
  assert.deepEqual(bindingV2Problems(readWith((binding) => (binding.tolerated = [{ method: "GET", path: "/favicon.ico", status: 404 }, { method: "HEAD", path: "/x", status: 410 }]))), []);
  assert.deepEqual(bindingV2Problems(readWith((binding) => steps(binding).unshift({ kind: "open", path: "/account" }))), []);
  // A read need see nothing of its own: the journey's conditions are its conditions (the owner's decision D1, 5
  // December 2026). Until then this line held that it was refused; the rule of every other binding is unchanged.
  assert.deepEqual(bindingV2Problems(readWith((binding) => (binding.steps = [{ kind: "open", path: "/account" }]))), []);
  assert.ok(bindingV2Problems(readWith((binding) => (delete binding.after, (binding.steps = [{ kind: "open", path: "/account" }])))).some((problem) => problem.startsWith("it has no condition")));
  // None of these is a rule of a binding without `after`: the journey has a fixture, steps that type and press.
  assert.deepEqual(bindingV2Problems(journey), []);
});

// ---- a read and its journey (check-rules.ts) ------------------------------------------

/** The rule of the two, in its words, by its number (rule 5 has two halves, "5a" and "5b"). */
const RULE = {
  1: "its observation's reading is not seen by the journey, with another value than its expected one, at the journey's last sight of it before the journey's write",
  2: "the journey sees the place of its observation after the journey's write",
  3: "the journey sees a value that is its expected value",
  4: "a step of the journey types a value that it expects to read",
  "5a": "it sees the place of the journey's observation",
  "5b": "it sees a value that is the journey's expected value",
  6: "it reads the place of the journey's observation: it would compare what the journey compares",
} as const;
const BUY_AT = 3;
/** A sight of an amount of money, in units or in hundredths. */
const amount = (id: string, value: string, unit: "currency-units" | "currency-hundredths") => ({ ...pair.see(id, value), reading: { ...pair.reading(id), valueKind: "amount", unit } });
/** The read's value and the journey's sight of it before the write, both as an amount in `unit`. */
const inMoney = (unit: "currency-units" | "currency-hundredths") => ({
  read: (binding: Raw) => (binding.observation = { ...pair.reading("stars"), valueKind: "amount", unit }),
  journey: (binding: Raw) => (steps(binding)[2] = amount("stars", "0", unit)),
});

test("a read and its journey break no rule of the two as they are made, and each rule is broken by itself", () => {
  assert.deepEqual(pairProblems(read, journey), []);
  const broken = (readChange: ((binding: Raw) => void) | undefined, journeyChange: ((binding: Raw) => void) | undefined) => {
    const theJourney = journeyChange === undefined ? journey : BindingV2.parse(pair.journeyRaw(journeyChange));
    const theRead = BindingV2.parse(pair.readRaw(readChange, theJourney));
    return pairProblems(theRead, theJourney);
  };
  const cases: [string, ((binding: Raw) => void) | undefined, ((binding: Raw) => void) | undefined, string[]][] = [
    // 1. Seen before the write, with another value, at the last sight of it.
    ["not seen before the write", undefined, (binding) => steps(binding).splice(2, 1), [RULE[1]]],
    ["seen before the write only in another unit", undefined, (binding) => (steps(binding)[2] = pair.see("stars", "0", "currency-hundredths")), [RULE[1]]],
    ["seen before the write only as another kind of value", undefined, (binding) => ((steps(binding)[2]!.reading as Raw).valueKind = "amount"), [RULE[1]]],
    ["seen last before the write with its expected value", undefined, (binding) => steps(binding).splice(BUY_AT, 0, pair.see("stars", "129")), [RULE[1], RULE[3]]],
    // A sight that is not the last before the write does not count, either way.
    ["seen with its value, and last with another", undefined, (binding) => steps(binding).splice(2, 0, pair.see("stars", "129")), [RULE[3]]],
    ["seen with another value, and last with its own", undefined, (binding) => steps(binding).splice(BUY_AT, 0, pair.see("stars", "7"), pair.see("stars", "129")), [RULE[1], RULE[3]]],
    ["seen twice with other values", undefined, (binding) => steps(binding).splice(BUY_AT, 0, pair.see("stars", "7")), []],
    // A sight after the write is no sight before it: rules 1 and 2.
    ["seen only after the write", undefined, (binding) => steps(binding).push(steps(binding).splice(2, 1)[0]!), [RULE[1], RULE[2]]],
    // A journey with no write after its first sight has no "before".
    ["a journey with no write", undefined, (binding) => (steps(binding)[BUY_AT + 1]!.expects = { write: "none" }), [RULE[1]]],
    ["a journey whose writes all come before its first sight", undefined, (binding) => (binding.steps = [...pair.buy, ...steps(binding).filter((step) => step.kind === "see")]), [RULE[1]]],
    // 2. Not seen after the write, at its place, however it is read there.
    ["its place seen after the write", undefined, (binding) => steps(binding).push(pair.see("stars", "0")), [RULE[2]]],
    ["its place seen after the write as an amount", undefined, (binding) => steps(binding).push({ ...pair.see("stars", "0"), reading: { ...pair.reading("stars"), valueKind: "amount", unit: "currency-units" } }), [RULE[2]]],
    // 3. Its value is no condition of the journey, anywhere, in any unit.
    ["its value a condition of the journey", undefined, (binding) => steps(binding).push(pair.see("level", "129")), [RULE[3]]],
    ["its value a condition before anything", undefined, (binding) => steps(binding).unshift(pair.see("level", "129")), [RULE[3]]],
    ["its amount a condition of the journey, in hundredths", inMoney("currency-units").read, (binding) => (inMoney("currency-units").journey(binding), steps(binding).push(amount("level", "12900", "currency-hundredths"))), [RULE[3]]],
    ["its amount a condition of the journey, in units", inMoney("currency-hundredths").read, (binding) => (inMoney("currency-hundredths").journey(binding), steps(binding).push(amount("level", "1.29", "currency-units"))), [RULE[3]]],
    ["its amount before the write, in units", inMoney("currency-hundredths").read, (binding) => (inMoney("currency-hundredths").journey(binding), steps(binding).splice(BUY_AT, 0, amount("level", "1.29", "currency-units"))), [RULE[3]]],
    ["another amount", inMoney("currency-units").read, (binding) => (inMoney("currency-units").journey(binding), steps(binding).push(amount("level", "1290", "currency-hundredths"))), []],
    // (A count is not money: 12900 hundredths is not the count 129.)
    ["another count", undefined, (binding) => steps(binding).push(amount("level", "12900", "currency-hundredths")), []],
    // 4. Nothing the journey types holds a value it expects to read: alone, inside a word, or joined to what was typed before.
    ["its value typed", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }), [RULE[4]]],
    ["its value typed inside a word", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "ref129x" } }), [RULE[4]]],
    ["its value typed in two parts", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "a" }, value: { from: "literal", text: "12" } }, { kind: "fill", path: "/buy", locator: { by: "testid", value: "b" }, value: { from: "literal", text: "9" } }), [RULE[4]]],
    ["a value of its condition typed", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "x1" } }), [RULE[4]]],
    ["another value typed", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "seven" } }), []],
    // (What the journey's fixture answers is known only once it is called: not asked here.)
    ["a value of the fixture typed", undefined, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "fixture", field: "code" } }), []],
    // 5. The read does not rest on the journey's comparison: not its place, not its value.
    ["the journey's place seen by the read", (binding) => steps(binding).push(pair.see("balance", "100")), undefined, [RULE["5a"], RULE["5b"]]],
    ["the journey's place seen by the read with another value", (binding) => steps(binding).push(pair.see("balance", "5")), undefined, [RULE["5a"]]],
    ["the journey's place seen by the read as an amount", (binding) => steps(binding).push({ ...pair.see("balance", "5"), reading: { ...pair.reading("balance"), valueKind: "amount", unit: "currency-units" } }), undefined, [RULE["5a"]]],
    ["the journey's value seen by the read elsewhere", (binding) => steps(binding).push(pair.see("level", "100")), undefined, [RULE["5b"]]],
    ["the journey's amount seen by the read in hundredths", (binding) => steps(binding).push(amount("level", "10000", "currency-hundredths")), (binding) => (binding.observation = { ...pair.reading("balance"), valueKind: "amount", unit: "currency-units" }), [RULE["5b"]]],
    ["another amount seen by the read", (binding) => steps(binding).push(amount("level", "1000", "currency-hundredths")), (binding) => (binding.observation = { ...pair.reading("balance"), valueKind: "amount", unit: "currency-units" }), []],
    // 6. The read is not the journey's comparison made again: not with its value, not with another, not as another kind
    // (which the journey also never saw before its write: rule 1).
    ["the journey's place read by the read", (binding) => (binding.observation = pair.reading("balance")), undefined, [RULE[6]]],
    ["the journey's place read by the read with the journey's value", (binding) => ((binding.observation = pair.reading("balance")), ((binding.expected as Raw).value = "100")), undefined, [RULE[6]]],
    ["the journey's place read by the read as an amount", (binding) => (binding.observation = { ...pair.reading("balance"), valueKind: "amount", unit: "currency-units" }), undefined, [RULE[1], RULE[6]]],
  ];
  for (const [what, readChange, journeyChange, expected] of cases) assert.deepEqual(broken(readChange, journeyChange), expected, what);
});

// ---- a set that holds a read ----------------------------------------------------------

test("a set with a journey and its read stands; each rule of such a set is broken by itself, in its own words", () => {
  assert.deepEqual(afterJourneySetProblems([journey, read]), []);
  assert.deepEqual(afterJourneySetProblems([read, journey]), []);
  assert.deepEqual(FORMAT_2.setProblems!([journey, read]), []);
  // A set with no read has nothing to break.
  assert.deepEqual(afterJourneySetProblems([journey]), []);
  assert.deepEqual(afterJourneySetProblems([]), []);

  // Not a binding of its set at the hash it names: missing, another binding under the same id, or itself.
  assert.deepEqual(afterJourneySetProblems([read]), [AFTER_REFUSALS.notInSet("pair-read")]);
  const changedJourney = journeyWith((binding) => (binding.settling = { within: 2, readings: 3 }));
  assert.equal(changedJourney.id, journey.id);
  assert.deepEqual(afterJourneySetProblems([changedJourney, read]), [AFTER_REFUSALS.notInSet("pair-read")]);
  const namingItself = readWith((binding) => ((binding.after as Raw).bindingId = "pair-read"));
  assert.deepEqual(afterJourneySetProblems([journey, namingItself]), [AFTER_REFUSALS.notInSet("pair-read")]);
  // (Naming itself at its own hash cannot be done: the hash holds what it names.)
  assert.notEqual(bindingV2Sha256(namingItself), namingItself.after!.bindingSha256);
  // Another read: nothing chains.
  const second = sealed(pairOf({ readId: "second-read" }).readRaw((binding) => (binding.after = afterOf(read))), criteria);
  assert.deepEqual(afterJourneySetProblems([journey, read, second]), [AFTER_REFUSALS.chained("second-read", "pair-read")]);
  // A journey with no fixture of its own, no write after its first sight, or another language or time zone.
  const freshJourney = journeyWith((binding) => (binding.setup = { kind: "fresh-browser" }));
  assert.deepEqual(afterJourneySetProblems([freshJourney, readWith(() => {}, freshJourney)]), [AFTER_REFUSALS.noFixture("pair-read")]);
  const noWrite = journeyWith((binding) => (steps(binding)[BUY_AT + 1]!.expects = { write: "none" }));
  assert.deepEqual(afterJourneySetProblems([noWrite, readWith(() => {}, noWrite)]), [AFTER_REFUSALS.noWrite("pair-read"), AFTER_REFUSALS.pair("pair-read", RULE[1])]);
  const writesFirst = journeyWith((binding) => (binding.steps = [...pair.buy, ...steps(binding).filter((step) => step.kind === "see")]));
  assert.ok(afterJourneySetProblems([writesFirst, readWith(() => {}, writesFirst)]).includes(AFTER_REFUSALS.noWrite("pair-read")));
  for (const change of [(binding: Raw) => (binding.locale = "de-DE"), (binding: Raw) => (binding.timezone = "Europe/Berlin")]) {
    assert.deepEqual(afterJourneySetProblems([journey, readWith(change)]), [AFTER_REFUSALS.otherBrowser("pair-read")]);
  }
  // A rule of the two, in the words of the set.
  const typed = journeyWith((binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }));
  assert.deepEqual(afterJourneySetProblems([typed, readWith(() => {}, typed)]), [AFTER_REFUSALS.pair("pair-read", RULE[4])]);
  assert.equal(AFTER_REFUSALS.pair("pair-read", RULE[4]), `binding "pair-read" and the journey it is carried out after break a rule of the two: ${RULE[4]}`);
  // No more than one read names one journey: refused, whichever way the set is listed.
  const another = sealed(pairOf({ readId: "another-read" }).readRaw(undefined, journey), criteria);
  assert.deepEqual(afterJourneySetProblems([journey, read, another]), [AFTER_REFUSALS.shared("pair-journey")]);
  assert.deepEqual(afterJourneySetProblems([another, journey, read]), [AFTER_REFUSALS.shared("pair-journey")]);
  // Every problem of a set is said, each once, the reads in the sequence of the set.
  assert.deepEqual(afterJourneySetProblems([read, another]), [AFTER_REFUSALS.notInSet("pair-read"), AFTER_REFUSALS.notInSet("another-read"), AFTER_REFUSALS.shared("pair-journey")]);
});

// ---- the set, signed ------------------------------------------------------------------

const NOW = new Date("2026-12-03T12:00:00Z");
const KEY_ID = "control-plane-2026-12";
const controlPlane = generateKeyPairSync("ed25519");
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const OTHER = pairOf({ snapshotId: "pair-r2", journeyId: "other-journey", readId: "other-read", criteria: `${PAIR_CRITERIA}\n` });
const snapshotOf = (id: string, content: string) => ({ id, content, sha256: sha256Hex(content), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-12-01T09:30:00Z" });
const RAW = {
  requestVersion: 1,
  runId: "a0000000-0000-4000-8000-000000000501",
  workspaceId: "a0000000-0000-4000-8000-00000000000a",
  projectId: "a0000000-0000-4000-8000-000000000101",
  target: { baseUrl: "https://app.releaseproof.test/", allowedHosts: ["app.releaseproof.test"] },
  criteria: [snapshotOf("pair-r1", PAIR_CRITERIA), snapshotOf("pair-r2", OTHER.criteria)],
  limits: { maxUsd: 1, maxScenarios: 5, maxMinutes: 10 },
};
function authorisedRun(): AuthorisedRun {
  const approvals = RAW.criteria.map((snapshot): Approval => {
    const statement = { approvalVersion: 1 as const, keyId: KEY_ID, workspaceId: RAW.workspaceId, projectId: RAW.projectId, runId: RAW.runId, targetOrigin: "https://app.releaseproof.test", scopeSha256: scopeSha256(RAW as never), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt, issuedAt: "2026-12-03T11:00:00Z", expiresAt: "2026-12-03T13:00:00Z" };
    return { ...statement, signature: sign(null, Buffer.from(signedStatement(statement), "utf8"), controlPlane.privateKey).toString("base64url") };
  });
  return authoriseRemoteRun(admitRemoteRun(RAW, NOW), approvals, trusted, NOW);
}
function statementFor(bindings: BindingV2[], snapshot = RAW.criteria[0]!): BindingApproval {
  const statement = { bindingApprovalVersion: 1 as const, keyId: KEY_ID, workspaceId: RAW.workspaceId, projectId: RAW.projectId, runId: RAW.runId, targetOrigin: "https://app.releaseproof.test", scopeSha256: scopeSha256(RAW as never), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, bindingFormatVersion: 2, bindingCount: bindings.length, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-12-02T10:00:00Z", issuedAt: "2026-12-03T11:00:00Z", expiresAt: "2026-12-03T13:00:00Z" };
  return { ...statement, signature: sign(null, Buffer.from(signedBindingStatement(statement), "utf8"), controlPlane.privateKey).toString("base64url") };
}
const signedSets = (...sets: BindingV2[][]) => authoriseBindingsOfEitherVersion(authorisedRun(), { statements: sets.map((set) => statementFor(set, RAW.criteria.find((snapshot) => snapshot.id === set[0]!.snapshotId))), bindings: sets.flat() }, trusted, NOW);
function refused(...sets: BindingV2[][]): string {
  try {
    signedSets(...sets);
  } catch (error) {
    assert.ok(error instanceof RemoteRequestRefused, String(error));
    return error.reasons.join(" | ");
  }
  return assert.fail("nothing was refused");
}

test("a signed set of a journey and its read is the signed set; one that breaks a rule of such a set is refused with its statement, and no other set of the run stands", () => {
  const sets = signedSets([journey, read]);
  assert.equal(sets.length, 1);
  assert.deepEqual((sets[0]!.bindings as BindingV2[]).map((binding) => [binding.id, binding.after?.bindingId]), [["pair-journey", undefined], ["pair-read", "pair-journey"]]);
  assert.equal(sets[0]!.bindingsSha256, bindingsV2Sha256([journey, read]));
  // With a set of another snapshot beside it.
  assert.equal(signedSets([journey, read], [OTHER.journey, OTHER.read]).length, 2);

  const said = (problem: string) => `the set for "pair-r1" is refused because ${problem}`;
  // A read whose journey is in another set, of another snapshot: signed, and still refused.
  const elsewhere = sealed(pair.readRaw(undefined, OTHER.journey), criteria);
  assert.equal(refused([journey, elsewhere], [OTHER.journey, OTHER.read]), said(AFTER_REFUSALS.notInSet("pair-read")));
  // Alone in its set.
  assert.equal(refused([read]), said(AFTER_REFUSALS.notInSet("pair-read")));
  // Another binding under the journey's id than the one it names.
  assert.equal(refused([journeyWith((binding) => (binding.drawing = { within: 2 })), read]), said(AFTER_REFUSALS.notInSet("pair-read")));
  // Naming another read; and two reads of one journey.
  const second = sealed(pairOf({ readId: "second-read" }).readRaw((binding) => (binding.after = afterOf(read))), criteria);
  assert.equal(refused([journey, read, second]), said(AFTER_REFUSALS.chained("second-read", "pair-read")));
  const another = sealed(pairOf({ readId: "another-read" }).readRaw(undefined, journey), criteria);
  assert.equal(refused([journey, read, another]), said(AFTER_REFUSALS.shared("pair-journey")));
  // A rule of the two.
  const typed = journeyWith((binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }));
  assert.equal(refused([typed, readWith(() => {}, typed)]), said(AFTER_REFUSALS.pair("pair-read", RULE[4])));
  // Several, said together.
  assert.equal(refused([read, another]), said(`${AFTER_REFUSALS.notInSet("another-read")}, and ${AFTER_REFUSALS.notInSet("pair-read")}, and ${AFTER_REFUSALS.shared("pair-journey")}`));
  // A set that breaks one refuses the run's sets, the sound set of another snapshot with it: nothing of the run stands.
  assert.match(refused([read], [OTHER.journey, OTHER.read]), /^the set for "pair-r1" is refused because/);
  // A read that breaks a rule of its own is refused as a binding, before its set is asked anything.
  assert.match(refused([journey, readWith((binding) => (binding.background = [{ method: "GET", path: "/ping" }]))]), new RegExp(`binding 2 is refused because ${AFTER_REFUSALS.background}`));
  assert.match(refused([journey, readWith((binding) => ((binding.after as Raw).bindingId = "pair-read"))]), new RegExp(AFTER_REFUSALS.itself));
});

// ---- a read that sees nothing of its own (the owner's decision D1, 5 December 2026) ------

// "An approved journey can serve as a condition for a subsequent read, provided it independently establishes the
// required application state. The read must not depend on another check producing its expected value. Preserve the
// previous ruling against reciprocal preconditions." (docs/design/READ-AFTER-JOURNEY.md)
const OPEN_ONLY = [{ kind: "open", path: "/account" }];
const NO_CONDITION = "it has no condition: no step sees a value before the final observation";
/** The read with no `see` of its own: it opens its page and reads. */
const seesNothing = readWith((binding) => (binding.steps = OPEN_ONLY));
/** The same check, not carried out after a journey. */
const alone = sealed(pair.readRaw((binding) => (delete binding.after, (binding.steps = OPEN_ONLY))), criteria);

test("a read that sees nothing of its own is taken by every rule of the engine, by itself, with its journey, and signed in a set; a check that is not carried out after a journey is still refused for it", () => {
  assert.equal(seesNothing.steps.some((step) => step.kind === "see"), false);
  // The rule of version 1 is asked of a check carried out after a journey with the journey's conditions as its own, and of every other binding as before.
  assert.deepEqual(bindingProblems(seesNothing, { afterJourney: true }), []);
  assert.deepEqual(bindingProblems(seesNothing), [NO_CONDITION]);
  assert.deepEqual(bindingProblems(alone, { afterJourney: false }), [NO_CONDITION]);
  // By itself: the rules of format 2, with the criteria text, and the runner's.
  assert.deepEqual(bindingV2Problems(seesNothing), []);
  assert.deepEqual(FORMAT_2.problems(seesNothing, criteria), []);
  assert.deepEqual(checkProblems(seesNothing), []);
  // With its journey, and as a set: the rules of the two, and of the set, hold as they are.
  assert.deepEqual(pairProblems(seesNothing, journey), []);
  assert.deepEqual(afterJourneySetProblems([journey, seesNothing]), []);
  assert.deepEqual(FORMAT_2.setProblems!([seesNothing, journey]), []);
  const sets = signedSets([journey, seesNothing]);
  assert.deepEqual((sets[0]!.bindings as BindingV2[]).map((binding) => [binding.id, binding.after?.bindingId, binding.steps.length]), [["pair-journey", undefined, journey.steps.length], ["pair-read", "pair-journey", 1]]);
  // A binding without `after` that sees nothing is refused by every one of them, in the words of the rule.
  assert.deepEqual(bindingV2Problems(alone), [NO_CONDITION]);
  assert.deepEqual(FORMAT_2.problems(alone, criteria), [NO_CONDITION]);
  assert.deepEqual(checkProblems(alone), [NO_CONDITION]);
  assert.match(refused([journey, alone]), new RegExp(`binding 2 is refused because ${NO_CONDITION}`));
  // So is the journey, were it to see nothing: what it does is a journey's, and it has no `after`.
  const blind = journeyWith((binding) => (binding.steps = steps(binding).filter((step) => step.kind !== "see")));
  assert.ok(bindingV2Problems(blind).includes(NO_CONDITION));
  // Every other rule of a read holds for one that sees nothing: no setup of its own, nothing that types or presses, not itself.
  assert.ok(bindingV2Problems(readWith((binding) => ((binding.steps = OPEN_ONLY), (binding.setup = { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' })))).includes(AFTER_REFUSALS.setup));
  assert.ok(bindingV2Problems(readWith((binding) => (binding.steps = [{ kind: "open", path: "/find" }, { kind: "act", path: "/find", locator: { by: "role", role: "button", name: "Show" }, expects: { write: "none" } }, ...OPEN_ONLY]))).includes(AFTER_REFUSALS.steps));
  assert.ok(bindingV2Problems(readWith((binding) => ((binding.steps = OPEN_ONLY), ((binding.after as Raw).bindingId = binding.id)))).includes(AFTER_REFUSALS.itself));
});

test("a read that sees nothing of its own, handed in a set without its journey, is refused with its set, in the engine's words: it is let off its condition only by its `after`, and the set holds that word to its journey", () => {
  // The runner's rules ask the rule of version 1 with `afterJourney` set from the binding's own field `after`
  // (check-rules.ts, `checkProblems`): so they take such a read by itself, wherever its journey is. They do not
  // look for the journey: what does is the rule of its set.
  assert.deepEqual(checkProblems(seesNothing), []);
  assert.deepEqual(bindingV2Problems(seesNothing), []);
  // Asked without that word (`afterJourney` not given, or false), the rule of version 1 refuses it: it has no condition.
  assert.deepEqual(bindingProblems(seesNothing), [NO_CONDITION]);
  assert.deepEqual(bindingProblems(seesNothing, {}), [NO_CONDITION]);
  assert.deepEqual(bindingProblems(seesNothing, { afterJourney: false }), [NO_CONDITION]);
  // Alone in its set, or beside another binding under its journey's id, its set is refused: its journey is not in it at the hash it names.
  const notItsJourney = journeyWith((binding) => (binding.drawing = { within: 2 }));
  assert.deepEqual(afterJourneySetProblems([seesNothing]), [AFTER_REFUSALS.notInSet("pair-read")]);
  assert.deepEqual(FORMAT_2.setProblems!([seesNothing]), [AFTER_REFUSALS.notInSet("pair-read")]);
  assert.deepEqual(afterJourneySetProblems([notItsJourney, seesNothing]), [AFTER_REFUSALS.notInSet("pair-read")]);
  // Signed so, it is refused with its statement when the run's sets are authorised (`authoriseBindingSets`), and no
  // set of the run stands, the sound set of another snapshot beside it included.
  const said = (problem: string) => `the set for "pair-r1" is refused because ${problem}`;
  assert.equal(refused([seesNothing]), said(AFTER_REFUSALS.notInSet("pair-read")));
  assert.equal(refused([notItsJourney, seesNothing]), said(AFTER_REFUSALS.notInSet("pair-read")));
  assert.equal(refused([seesNothing], [OTHER.journey, OTHER.read]), said(AFTER_REFUSALS.notInSet("pair-read")));
  // With its journey in its set, the same read stands (as above).
  assert.equal(signedSets([journey, seesNothing]).length, 1);
});

test("a read that sees nothing of its own breaks the rules of the two as one with a see of its own does: it cannot rest on the journey's comparison, nor repeat it", () => {
  const broken = (readChange: (binding: Raw) => void, journeyChange?: (binding: Raw) => void) => {
    const theJourney = journeyChange === undefined ? journey : BindingV2.parse(pair.journeyRaw(journeyChange));
    return pairProblems(BindingV2.parse(pair.readRaw((binding) => ((binding.steps = OPEN_ONLY), readChange(binding)), theJourney)), theJourney);
  };
  const none = () => {};
  const cases: [string, (binding: Raw) => void, ((binding: Raw) => void) | undefined, string[]][] = [
    ["as it is", none, undefined, []],
    ["its place not seen by the journey before its write", none, (binding) => steps(binding).splice(2, 1), [RULE[1]]],
    ["its place seen after the journey's write", none, (binding) => steps(binding).push(pair.see("stars", "0")), [RULE[2]]],
    ["its value a condition of the journey", none, (binding) => steps(binding).push(pair.see("level", "129")), [RULE[3]]],
    ["its value typed by the journey", none, (binding) => steps(binding).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }), [RULE[4]]],
    // A read of the journey's own place is the journey's comparison made again: with the journey's value or another.
    ["the journey's place, with the journey's value", (binding) => ((binding.observation = pair.reading("balance")), ((binding.expected as Raw).value = "100")), undefined, [RULE[6]]],
    ["the journey's place, with another value", (binding) => (binding.observation = pair.reading("balance")), undefined, [RULE[6]]],
  ];
  for (const [what, readChange, journeyChange, expected] of cases) assert.deepEqual(broken(readChange, journeyChange), expected, what);
  // Rule 5 is of a read's own sights: one that has none cannot break it, and one that has one is held to it, as before.
  assert.deepEqual(pairProblems(readWith((binding) => (binding.steps = [...OPEN_ONLY, pair.see("balance", "5")])), journey), [RULE["5a"]]);
});

test("the text of a read that sees nothing of its own says no more than is true: what it rests on is the journey's, its own steps only open pages, and no condition of its own is named", () => {
  const text = textOf(seesNothing);
  const asked = wordsAsked(seesNothing);
  const section = text.slice(text.indexOf("\nAFTER A JOURNEY\n"), text.indexOf("\nSETUP\n"));
  // One sentence more in its section, after what it is: the conditions it rests on are the journey's.
  assert.match(section, /in the same run\. It is never carried out by itself or in a new browser\.\nThis check sees no value of its own before it reads: the conditions it rests on are the journey's, each seen to hold in this run before this check starts\.\nIt is Unverified, with the reason,/);
  // Its affirmation and the question about a marked condition name the journey's steps, and say what its own do.
  assert.equal(asked.affirmed.words, "The requirement says the value is exactly 129. It does not say at least 129, at most 129, about 129, or that something changes by 129, or that it is 129 only under a condition that the steps of the journey named above do not make true: this check's own steps only open pages. If this is wrong, a page that shows another permitted value will be reported as failed.");
  assert.equal(asked.questions["condition-established"], "The steps of the journey named above make the marked condition true: this check's own steps (shown) only open pages. If they do not, a correct page can be reported as failed.");
  assert.ok(text.includes(`\nWHAT YOU AFFIRMED\n(${asked.affirmed.code})\n${asked.affirmed.words}\n`));
  // Its setup is said as any read's.
  assert.match(text, /\nSETUP\nNone of its own: the browser the journey named above ran in, as the journey left it\. Nothing is sent to the application for this check before its steps\.\n/);
  // Nothing in it speaks of a condition, or steps that make one true, of its own.
  for (const words of ["nor this check's own make true", "with this check's own (shown)", "the steps do not make true", "The steps of this check (shown)"]) assert.ok(!text.includes(words) && !JSON.stringify(asked).includes(words), words);
  // The association is asked as of any read; the rest it is asked is what the same read with a see of its own is asked.
  assert.deepEqual(asked.association, wordsAsked(read).association);
  assert.deepEqual(asked.nothingElse, wordsAsked(read).nothingElse);
  assert.deepEqual({ ...asked.questions, "condition-established": "" }, { ...wordsAsked(read).questions, "condition-established": "" });
  // A read with a see of its own is said as it was (the test of its text above holds every word), and the journey's text does not change.
  assert.doesNotMatch(textOf(read), /This check sees no value of its own/);
  assert.equal(textOf(journey), textOf(pairOf().journey));
  // A read that sees nothing is another binding and another text than the one that sees: the hash holds the steps.
  assert.notEqual(bindingV2Sha256(seesNothing), bindingV2Sha256(read));
  assert.notEqual(seesNothing.interpretationSha256, read.interpretationSha256);
});

test("the vectors of a read are what the engine renders and judges, to the byte, and the file is the one that was pinned", () => {
  const bytes = readFileSync(new URL(`./vectors/${READ_VECTORS_FILE}`, import.meta.url));
  assert.equal(READ_VECTORS_FILE, "read-after-journey-t1-s1.json");
  assert.equal(bytes.toString("utf8"), readVectorsText());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), READ_VECTORS_SHA256);
  const { vectors } = JSON.parse(bytes.toString("utf8")) as { vectors: { name: string; problems: { binding: string[] }; withJourney?: { set: string[] } }[] };
  // It holds a read that sees nothing and stands, one that sees nothing and is refused with its journey, and a check that sees nothing and is refused by itself.
  const named = (prefix: string) => vectors.filter((vector) => vector.name.startsWith(prefix));
  assert.ok(named("a read that sees nothing").every((vector) => vector.problems.binding.length === 0 && vector.withJourney!.set.length === 0) && named("a read that sees nothing").length === 2);
  assert.ok(named("refused with its journey").every((vector) => vector.withJourney!.set.length === 1) && named("refused with its journey").length === 2);
  assert.deepEqual(named("refused: a check not carried out after a journey").map((vector) => vector.problems.binding), [[NO_CONDITION]]);
});
