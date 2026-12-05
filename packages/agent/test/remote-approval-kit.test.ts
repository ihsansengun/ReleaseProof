// Binding format version 2, stage 5 (first part): the approval kit. The engine's rules for what an approver is
// asked and shown, built into one file for a control plane to carry, so that they are not written a second time.
// This test builds it and holds the built file to the approval vectors and to a hash. Used by no run.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AFTER_REFUSALS, afterJourneySetProblems, BindingV2, bindingV2Problems, bindingV2Sha256, FORMAT_2, interpretationOf, questionsOf, wordsAsked } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { buildApprovalKit } from "../scripts/build-approval-kit.mts";
import { pairOf } from "./read-after-journey-pair.ts";
import type { ApprovalVector } from "./vectors/approval-cases.ts";
import type { ReadVector } from "./vectors/read-after-journey-cases.ts";

// Built beside this package's own modules, so that the schema library it leaves outside is found as it is here.
const dir = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".kit-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "approval-kit.mjs");
const pinned = readFileSync(new URL("./vectors/approval-kit-v1.sha256", import.meta.url), "utf8").trim();

test("the built kit is these exact bytes: a change of the rules it carries is seen, and a control plane must take the new file", async () => {
  await buildApprovalKit(file);
  const first = readFileSync(file, "utf8");
  await buildApprovalKit(file);
  assert.equal(readFileSync(file, "utf8"), first, "built twice, it differs");
  assert.equal(sha256Hex(first), pinned, "the built kit is other bytes than the pinned ones. Either a rule it carries has changed, or the builder has (another version of esbuild writes other bytes for the same rules). Find out which before anything else. Then write the new hash to test/vectors/approval-kit-v1.sha256, and hand the control plane the new file");
});

/** What the kit hands on, and no more. A name added here is a decision about what a control plane is given. */
const HANDED = ["BINDING_FORMAT_VERSION_2", "BindingV2", "CONFIRMATION_CODES", "FORMAT_2", "PRECONDITION_BASES", "RECORDED_BASES", "RECORDED_BASIS_PROBLEMS", "SAFEGUARD_VERSION", "TEMPLATE_VERSION", "bindingV2Problems", "bindingV2Sha256", "bindingsV2Sha256", "checkProblems", "confirmationProblems", "interpretationOf", "preconditionBases", "preconditionsSettled", "questionsOf", "sha256Hex", "wordsAsked"];

test("the built kit carries nothing but the rules: it hands on these names, reaches for the schema library and a hash, and for nothing else", async () => {
  await buildApprovalKit(file);
  const text = readFileSync(file, "utf8");
  const kit = await import(pathToFileURL(file).href);
  assert.deepEqual(Object.keys(kit).sort(), [...HANDED].sort());
  // Every statement that brings something in or hands something on from elsewhere, in any form: each must be a
  // plain list of names from one of the two modules. (A whole module under one name, a module's default, a module
  // loaded for what loading it does, or one handed straight on, is none of these.)
  const statements = [...text.matchAll(/^\s*(?:import|export)\b[^;]*?["'][^"']+["']\s*;/gm)].map((match) => match[0].trim());
  const named = statements.map((statement) => /^import\s*\{([^}]*)\}\s*from\s*"(zod|node:crypto)";$/s.exec(statement));
  statements.forEach((statement, index) => assert.ok(named[index], statement));
  assert.ok(statements.length >= 2);
  // Of node:crypto it takes what hashes, and nothing else: nothing that verifies or makes a signature, or reads a key.
  const taken = named.filter((match) => match![2] === "node:crypto").flatMap((match) => match![1]!.split(",").map((name) => name.trim().split(/\s+as\s+/)[0]!));
  assert.deepEqual([...new Set(taken)], ["createHash"]);
  // And nothing is loaded as it runs, by any of the ways there are.
  for (const way of [/\bimport\s*\(/, /\brequire\s*\(/, /getBuiltinModule/, /createRequire/, /import\.meta/, /\bprocess\b/, /\beval\s*\(/, /\bFunction\s*\(/, /\bfetch\s*\(/, /node:(?!crypto")/]) assert.ok(!way.test(text), String(way));
});

test("the built kit gives the engine's answers for every approval vector", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const vectors = JSON.parse(readFileSync(new URL("./vectors/approval-t1-s1.json", import.meta.url), "utf8")) as { templateVersion: number; safeguardVersion: number; vectors: ApprovalVector[] };
  assert.equal(kit.TEMPLATE_VERSION, vectors.templateVersion);
  assert.equal(kit.SAFEGUARD_VERSION, vectors.safeguardVersion);
  for (const vector of vectors.vectors) {
    const draft = kit.BindingV2.parse(vector.draft);
    assert.deepEqual(kit.questionsOf(draft, vector.criteria), vector.questions, vector.name);
    if (!vector.questions.ok) continue;
    const confirmed = kit.BindingV2.parse({ ...draft, confirmations: vector.questions.questions });
    const rendered = kit.interpretationOf(confirmed, vector.criteria);
    assert.deepEqual(rendered, { ok: true, ...vector.interpretation }, vector.name);
    const whole = kit.BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
    assert.equal(kit.bindingV2Sha256(whole), vector.bindingSha256, vector.name);
    assert.deepEqual(kit.FORMAT_2.problems(whole, vector.criteria), [], vector.name);
    assert.deepEqual(kit.wordsAsked(whole), wordsAsked(whole), vector.name);
  }
});

test("the built kit's rules for a check as a whole are the engine's own, for every vector and for a journey refused and taken", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const { checkProblems } = await import("../src/remote/check-rules.ts");
  const vectors = JSON.parse(readFileSync(new URL("./vectors/approval-t1-s1.json", import.meta.url), "utf8")) as { vectors: ApprovalVector[] };
  for (const vector of vectors.vectors) {
    const draft = kit.BindingV2.parse(vector.draft);
    assert.deepEqual(kit.checkProblems(draft), checkProblems(draft), vector.name);
  }
  // A journey whose only write comes before anything is seen is refused; seen before and after, it is taken.
  const base = kit.BindingV2.parse(vectors.vectors[0]!.draft);
  const reading = { path: "/account", locator: { by: "testid", value: "count" }, valueKind: "number", unit: "plain" } as const;
  const write = [{ kind: "open", path: "/" }, { kind: "act", path: "/", locator: { by: "role", role: "button", name: "Go" }, expects: { write: "one", method: "POST", path: "/" } }];
  const observation = { ...reading, locator: { by: "testid", value: "total" } };
  const before = [{ kind: "see", reading, expected: { from: "literal", value: "0" } }, { kind: "see", reading: observation, expected: { from: "literal", value: "0" } }];
  const afterwards = [{ kind: "see", reading, expected: { from: "literal", value: "1" } }];
  const refused = kit.BindingV2.parse({ ...base, observation, steps: [...write, ...afterwards] });
  const taken = kit.BindingV2.parse({ ...base, observation, steps: [...before, ...write, ...afterwards] });
  assert.ok(kit.checkProblems(refused).includes("its writes all come before its first condition, so nothing is seen before the journey and after it"));
  assert.deepEqual(kit.checkProblems(refused), checkProblems(refused));
  assert.deepEqual(kit.checkProblems(taken), []);
  assert.deepEqual(checkProblems(taken), []);
});

test("the built kit works out what supports each precondition as the engine does, for every precondition vector, and each vector's check is one the engine takes", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const { checkProblems, preconditionBases, PRECONDITION_BASES } = await import("../src/remote/check-rules.ts");
  assert.deepEqual(kit.PRECONDITION_BASES, PRECONDITION_BASES);
  assert.ok(Object.isFrozen(kit.PRECONDITION_BASES));
  const vectors = JSON.parse(readFileSync(new URL("./vectors/precondition-bases-v1.json", import.meta.url), "utf8")) as { vectors: { name: string; criteria: string; binding: unknown; bases: unknown }[] };
  assert.ok(vectors.vectors.length >= 10);
  for (const vector of vectors.vectors) {
    const binding = kit.BindingV2.parse(vector.binding);
    assert.deepEqual(kit.preconditionBases(binding, vector.criteria), vector.bases, vector.name);
    assert.deepEqual(preconditionBases(binding, vector.criteria), vector.bases, vector.name);
    // A flag is never a refusal: every check of the vectors is one the engine takes, but the one that has no
    // precondition at all, which the format itself refuses (every binding must see something on the way).
    const refused = checkProblems(binding);
    if ((vector.bases as unknown[]).length === 0) assert.deepEqual(refused, ["it has no condition: no step sees a value before the final observation"], vector.name);
    else assert.deepEqual(refused, [], vector.name);
    assert.deepEqual(kit.checkProblems(binding), refused, vector.name);
  }
});

test("the built kit holds what a person records for a precondition as the engine does, for every vector of it, and each vector's check is one the engine takes", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const { checkProblems, preconditionsSettled, RECORDED_BASES, RECORDED_BASIS_PROBLEMS } = await import("../src/remote/check-rules.ts");
  assert.deepEqual(kit.RECORDED_BASES, RECORDED_BASES);
  assert.deepEqual(kit.RECORDED_BASIS_PROBLEMS, RECORDED_BASIS_PROBLEMS);
  assert.ok(Object.isFrozen(kit.RECORDED_BASES) && Object.isFrozen(kit.RECORDED_BASIS_PROBLEMS));
  const vectors = JSON.parse(readFileSync(new URL("./vectors/precondition-recorded-v1.json", import.meta.url), "utf8")) as { vectors: { name: string; criteria: string; binding: unknown; recorded: unknown; settled: { settled: boolean } }[] };
  assert.ok(vectors.vectors.length >= 20);
  // Some settle, and most do not: the vectors hold the refusals as well as the shop's journeys.
  assert.ok(vectors.vectors.some((vector) => vector.settled.settled) && vectors.vectors.some((vector) => !vector.settled.settled));
  for (const vector of vectors.vectors) {
    const binding = kit.BindingV2.parse(vector.binding);
    assert.deepEqual(kit.preconditionsSettled(binding, vector.criteria, vector.recorded), vector.settled, vector.name);
    assert.deepEqual(preconditionsSettled(binding, vector.criteria, vector.recorded), vector.settled, vector.name);
    // What is recorded never makes a check one the engine refuses, nor one it takes: the check's own rules are apart.
    const refused = checkProblems(binding);
    if (binding.steps.some((step: { kind: string }) => step.kind === "see")) assert.deepEqual(refused, [], vector.name);
    else assert.deepEqual(refused, ["it has no condition: no step sees a value before the final observation"], vector.name);
    assert.deepEqual(kit.checkProblems(binding), refused, vector.name);
  }
});

// ---- a check carried out after a journey ---------------------------------------------------

/**
 * The kit as the engine built it just before a check could be carried out after a journey, kept as its exact bytes.
 * It is not the build a control plane carries today (the dashboard pins an older one, 4beac14f..., which predates
 * `after` too and is refused the same way, its binding schema having no `after`); it is the last kit without
 * `after`, the nearest a control plane could be to this one and still refuse it. (Kept as text, so that nothing
 * takes it for the engine's code.)
 */
const WITHOUT_AFTER = { file: new URL("./vectors/kits-without-after/approval-kit-v1.mjs.txt", import.meta.url), sha256: "031b2b9790d84f59d4711a952202c86f541267e968a746c8a614f74fc671da95" };

test("the kit a control plane carried before refuses a check carried out after a journey: it is no binding to it, so it renders nothing for one and takes no approval of one", async () => {
  const older = path.join(dir, "approval-kit-without-after.mjs");
  copyFileSync(WITHOUT_AFTER.file, older);
  assert.equal(sha256Hex(readFileSync(older, "utf8")), WITHOUT_AFTER.sha256, "the kit kept is not the bytes that were pinned before");
  const kit = await import(pathToFileURL(older).href);
  assert.equal(kit.TEMPLATE_VERSION, 1);
  const { journey, read, criteria } = pairOf();
  // The journey is a binding to it as to the engine: the same hash, the same text, the same answers.
  const taken = kit.BindingV2.parse(journey);
  assert.equal(kit.bindingV2Sha256(taken), bindingV2Sha256(journey));
  assert.deepEqual(kit.interpretationOf(taken, criteria), interpretationOf(journey, criteria));
  assert.deepEqual(kit.FORMAT_2.problems(taken, criteria), FORMAT_2.problems(journey, criteria));
  assert.deepEqual(kit.wordsAsked(taken), wordsAsked(journey));
  // The read is none, by its shape: refused as a key it does not know, before anything is rendered or asked.
  assert.equal(kit.BindingV2.safeParse(read).success, false);
  assert.equal(kit.FORMAT_2.parse(read).ok, false);
  assert.match(kit.FORMAT_2.parse(read).problem, /after/);
  assert.equal(kit.FORMAT_2.setProblems, undefined);
});

test("the built kit takes a check carried out after a journey as the engine does: its text, its hash, what it is asked, and the rules of its set", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const pair = pairOf();
  const { journey, read, criteria } = pair;
  const taken = kit.BindingV2.parse(read);
  assert.deepEqual(taken, read);
  assert.equal(kit.bindingV2Sha256(taken), bindingV2Sha256(read));
  assert.deepEqual(kit.interpretationOf(taken, criteria), interpretationOf(read, criteria));
  assert.deepEqual(kit.questionsOf(taken, criteria), questionsOf(read, criteria));
  assert.deepEqual(kit.wordsAsked(taken), wordsAsked(read));
  assert.deepEqual(kit.FORMAT_2.problems(taken, criteria), []);
  assert.deepEqual(kit.FORMAT_2.setProblems([journey, taken]), []);
  // What is refused, it refuses in the engine's words: a read by itself, and a set.
  const fixture = BindingV2.parse(pair.readRaw((binding) => (binding.setup = { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' })));
  assert.deepEqual(kit.bindingV2Problems(fixture), bindingV2Problems(fixture));
  assert.ok(kit.bindingV2Problems(fixture).includes(AFTER_REFUSALS.setup));
  for (const set of [[read], [journey, read, BindingV2.parse(pairOf({ readId: "another-read" }).readRaw(undefined, journey))], [BindingV2.parse(pair.journeyRaw((binding) => (binding.setup = { kind: "fresh-browser" }))), read]]) {
    assert.deepEqual(kit.FORMAT_2.setProblems(set), afterJourneySetProblems(set));
    assert.ok(afterJourneySetProblems(set).length > 0);
  }
});


test("the built kit gives the engine's answers for every vector of a check carried out after a journey: one that sees nothing of its own (D1, 5 December 2026) is taken, and one that is not carried out after a journey is refused for it", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const { checkProblems } = await import("../src/remote/check-rules.ts");
  const read = JSON.parse(readFileSync(new URL("./vectors/read-after-journey-t1-s1.json", import.meta.url), "utf8")) as { templateVersion: number; safeguardVersion: number; criteria: string; vectors: ReadVector[] };
  assert.equal(kit.TEMPLATE_VERSION, read.templateVersion);
  assert.equal(kit.SAFEGUARD_VERSION, read.safeguardVersion);
  const journey = kit.BindingV2.parse(read.vectors[0]!.binding);
  assert.equal(journey.after, undefined);
  let seesNothing = 0;
  for (const vector of read.vectors) {
    const binding = kit.BindingV2.parse(vector.binding);
    assert.deepEqual(binding, BindingV2.parse(vector.binding), vector.name);
    assert.equal(kit.bindingV2Sha256(binding), vector.bindingSha256, vector.name);
    assert.deepEqual(kit.questionsOf(binding, read.criteria), vector.questions, vector.name);
    assert.deepEqual(kit.interpretationOf(binding, read.criteria), { ok: true, ...vector.interpretation }, vector.name);
    assert.deepEqual(kit.wordsAsked(binding), vector.wordsAsked, vector.name);
    assert.deepEqual({ binding: kit.bindingV2Problems(binding), format: kit.FORMAT_2.problems(binding, read.criteria), check: kit.checkProblems(binding) }, vector.problems, vector.name);
    assert.deepEqual(checkProblems(binding), vector.problems.check, vector.name);
    if (vector.withJourney !== undefined) assert.deepEqual(kit.FORMAT_2.setProblems([journey, binding]), vector.withJourney.set, vector.name);
    if (!binding.steps.some((step: { kind: string }) => step.kind === "see")) seesNothing += 1;
  }
  assert.equal(seesNothing, 5);
});
