// Binding format version 2, stage 3 (first part): its hashes, and a statement that names it. A set of version 2
// bindings can be found to be the set that was signed. (Nothing here carries one out: a remote run that is handed
// such a set does, and remote-run-approved.test.ts holds that.) Design: docs/design/BINDING-FORMAT-V2.md.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { authoriseRemoteRun, scopeSha256, signedStatement, type Approval, type AuthorisedRun, type TrustedKeys } from "../src/remote/authority.ts";
import { authoriseBindings, Binding, bindingSha256, bindingsSha256, signedBindingStatement, type BindingApproval } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, FORMAT_2, interpretationOf, V2_REFUSALS } from "../src/remote/binding-v2.ts";
import { admitRemoteRun, RemoteRequestRefused, sha256Hex } from "../src/remote/request.ts";
import { SAFEGUARD_VERSION } from "../src/remote/safeguard.ts";

const NOW = new Date("2026-11-22T12:00:00Z");
const TEXT_A = "# Rules\n\nAfter one purchase the balance shows 124.\n";
const TEXT_B = "# Counts\n\nA full basket shows 20.\n";
const KEY_ID = "control-plane-2026-11";
const controlPlane = generateKeyPairSync("ed25519");
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const snapshotOf = (id: string, content: string) => ({ id, content, sha256: sha256Hex(content), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-20T09:30:00Z" });
const SNAP_A = snapshotOf("rules-r3", TEXT_A);
const SNAP_B = snapshotOf("counts-r1", TEXT_B);
const RAW = {
  requestVersion: 1,
  runId: "a0000000-0000-4000-8000-000000000401",
  workspaceId: "a0000000-0000-4000-8000-00000000000a",
  projectId: "a0000000-0000-4000-8000-000000000101",
  target: { baseUrl: "https://app.releaseproof.test/", allowedHosts: ["app.releaseproof.test"] },
  criteria: [SNAP_A, SNAP_B],
  limits: { maxUsd: 1, maxScenarios: 5, maxMinutes: 10 },
};
function authorisedRun(): AuthorisedRun {
  const approvals = RAW.criteria.map((snapshot): Approval => {
    const statement = {
      approvalVersion: 1 as const,
      keyId: KEY_ID,
      workspaceId: RAW.workspaceId,
      projectId: RAW.projectId,
      runId: RAW.runId,
      targetOrigin: new URL(RAW.target.baseUrl).origin,
      scopeSha256: scopeSha256(RAW as never),
      snapshotId: snapshot.id,
      snapshotSha256: snapshot.sha256,
      approvedBy: snapshot.approvedBy,
      approvedAt: snapshot.approvedAt,
      issuedAt: "2026-11-22T11:00:00Z",
      expiresAt: "2026-11-22T13:00:00Z",
    };
    return { ...statement, signature: sign(null, Buffer.from(signedStatement(statement), "utf8"), controlPlane.privateKey).toString("base64url") };
  });
  return authoriseRemoteRun(admitRemoteRun(RAW, NOW), approvals, trusted, NOW);
}

type Raw = Record<string, unknown>;
const QUOTE_A = "After one purchase the balance shows 124.";
const READING = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" };
/** The fields both versions have, for a check of snapshot A. */
const body = (): Raw => ({
  id: "balance-after-purchase",
  snapshotId: SNAP_A.id,
  snapshotSha256: SNAP_A.sha256,
  quote: { start: TEXT_A.indexOf(QUOTE_A), end: TEXT_A.indexOf(QUOTE_A) + QUOTE_A.length },
  locale: "en-GB",
  timezone: "Europe/London",
  background: [],
  tolerated: [],
  settling: { within: 10, readings: 3 },
  setup: { kind: "fresh-browser" },
  steps: [{ kind: "see", reading: { ...READING, path: "/start" }, expected: { from: "literal", value: "0" } }],
  observation: READING,
  expected: { start: QUOTE_A.indexOf("124"), end: QUOTE_A.indexOf("124") + 3, value: "124" },
});
const one = (change: (binding: Raw) => void = () => {}) => {
  const binding: Raw = { formatVersion: 1, ...body() };
  change(binding);
  return Binding.parse(binding);
};
/** A version 2 binding as the control plane would make it: the hash it carries is that of the text rendered for it. */
function rawTwo(change: (binding: Raw) => void = () => {}, criteria = TEXT_A): Raw {
  const binding: Raw = { formatVersion: 2, ...body(), comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" }, confirmations: [], safeguardVersion: SAFEGUARD_VERSION, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64) };
  change(binding);
  const parsed = BindingV2.safeParse(binding);
  const rendered = parsed.success ? interpretationOf(parsed.data, criteria) : undefined;
  if (rendered?.ok) binding.interpretationSha256 = rendered.sha256;
  return binding;
}
const two = (change?: (binding: Raw) => void, criteria?: string) => BindingV2.parse(rawTwo(change, criteria));
const ofB = (change: (binding: Raw) => void = () => {}) =>
  two((binding) => {
    Object.assign(binding, { id: "basket-count", snapshotId: SNAP_B.id, snapshotSha256: SNAP_B.sha256, quote: { start: 10, end: 10 + "A full basket shows 20.".length }, expected: { start: 20, end: 22, value: "20" } });
    change(binding);
  }, TEXT_B);

function statementFor(version: number, hash: string, count: number, snapshot = SNAP_A, overrides: Partial<BindingApproval> = {}): BindingApproval {
  const statement = {
    bindingApprovalVersion: 1 as const,
    keyId: KEY_ID,
    workspaceId: RAW.workspaceId,
    projectId: RAW.projectId,
    runId: RAW.runId,
    targetOrigin: new URL(RAW.target.baseUrl).origin,
    scopeSha256: scopeSha256(RAW as never),
    snapshotId: snapshot.id,
    snapshotSha256: snapshot.sha256,
    bindingFormatVersion: version,
    bindingCount: count,
    bindingsSha256: hash,
    approvedBy: "owner-a@releaseproof.test",
    approvedAt: "2026-11-21T10:00:00Z",
    issuedAt: "2026-11-22T11:00:00Z",
    expiresAt: "2026-11-22T13:00:00Z",
    ...overrides,
  };
  return { ...statement, signature: sign(null, Buffer.from(signedBindingStatement(statement), "utf8"), controlPlane.privateKey).toString("base64url") };
}
const forTwo = (bindings: BindingV2[], snapshot = SNAP_A) => statementFor(2, bindingsV2Sha256(bindings), bindings.length, snapshot);
const forOne = (bindings: Binding[], snapshot = SNAP_A) => statementFor(1, bindingsSha256(bindings), bindings.length, snapshot);
const either = (evidence: unknown) => authoriseBindingsOfEitherVersion(authorisedRun(), evidence, trusted, NOW);
function refused(evidence: unknown, by: (evidence: unknown) => unknown = either): string {
  try {
    by(evidence);
  } catch (error) {
    assert.ok(error instanceof RemoteRequestRefused, String(error));
    return error.reasons.join(" | ");
  }
  return assert.fail("nothing was refused");
}

test("a set of version 2 bindings that its statement covers is found to be the signed set, and says which version it is", () => {
  const set = [two(), two((binding) => (binding.id = "balance-again"))];
  const sets = either({ statements: [forTwo(set)], bindings: [set[1], set[0]] });
  assert.equal(sets.length, 1);
  assert.equal(sets[0]!.formatVersion, 2);
  assert.equal(sets[0]!.bindingsSha256, bindingsV2Sha256(set));
  assert.deepEqual(sets[0]!.bindings.map((binding) => [binding.id, binding.formatVersion]), [["balance-again", 2], ["balance-after-purchase", 2]].sort());
  // A run may carry a set of each version, each for a snapshot of its own; version 1 is as it was.
  const first = [one()];
  const mixed = either({ statements: [forOne(first), forTwo([ofB()], SNAP_B)], bindings: [ofB(), first[0]] });
  assert.deepEqual(mixed.map((found) => [found.snapshotId, found.formatVersion]), [["counts-r1", 2], ["rules-r3", 1]]);
  assert.deepEqual(either({ statements: [forOne(first)], bindings: first }), authoriseBindings(authorisedRun(), { statements: [forOne(first)], bindings: first }, trusted, NOW));
  assert.equal(authoriseBindings(authorisedRun(), { statements: [forOne(first)], bindings: first }, trusted, NOW)[0]!.formatVersion, 1);
});

test("the hashes of version 2 are these, are its own, and cover every new field", () => {
  const binding = two();
  assert.equal(binding.interpretationSha256, "f7d4f0224e46f3ed9ce782711b3e56b658429817547484b7891eeccd6475187e");
  assert.equal(bindingV2Sha256(binding), "683d2afd41e76602caf76b4e6ce54cf6e0d723858689217d6e1502358b8edbe8");
  assert.equal(bindingsV2Sha256([binding, two((raw) => (raw.id = "balance-again"))]), "a73889e834129e5fac21387cf8efff12a155387ffdfa5c69943226bd79561eff");
  // With every new field another value than its neighbour's, so that the sequence they are hashed in is held too.
  assert.equal(bindingV2Sha256(BindingV2.parse({ ...binding, safeguardVersion: 7, drawing: { within: 5 }, templateVersion: 9, confirmations: [{ code: "not-a-rate", start: 3, end: 11 }] })), "feb138fb78aabdc5eda5759a049a5e30206ad413b7b9a6ab07304b87e82389c1");
  // What the approver marked as governing is hashed: a binding that differs only in that is another binding.
  assert.notEqual(bindingV2Sha256(BindingV2.parse({ ...binding, governing: { spans: [{ start: 0, end: 1 }], nothingElse: "nothing-else-governs" } })), bindingV2Sha256(binding));
  // In whatever sequence a set arrives.
  const set = [two(), two((raw) => (raw.id = "balance-again")), two((raw) => (raw.id = "a-third"))];
  assert.equal(bindingsV2Sha256([set[2]!, set[0]!, set[1]!]), bindingsV2Sha256(set));
  assert.throws(() => bindingsV2Sha256([two(), two()]), /same id/);
  // Two that differ in one new field only: a confirmation, the drawing time, either version, the hash of the text.
  const others: ((raw: Raw) => void)[] = [
    (raw) => (raw.confirmations = [{ code: "not-a-rate", start: 9, end: 14 }]),
    (raw) => (raw.drawing = { within: 3 }),
    (raw) => (raw.safeguardVersion = 2),
    (raw) => (raw.templateVersion = 2),
    (raw) => (raw.interpretationSha256 = "1".repeat(64)),
  ];
  const hashes = new Set([bindingV2Sha256(binding)]);
  for (const change of others) {
    const changed = structuredClone(binding) as Raw;
    change(changed);
    hashes.add(bindingV2Sha256(BindingV2.parse(changed)));
  }
  assert.equal(hashes.size, others.length + 1);
  // And one confirmation for another at the same place, or the same at another place.
  const asked = (confirmations: unknown[]) => bindingV2Sha256(BindingV2.parse({ ...binding, confirmations }));
  assert.equal(new Set([asked([{ code: "not-a-rate", start: 9, end: 14 }]), asked([{ code: "whole-statement", start: 9, end: 14 }]), asked([{ code: "not-a-rate", start: 9, end: 15 }]), asked([{ code: "not-a-rate", start: 8, end: 14 }])]).size, 4);
  // The same content as version 1 and as version 2 has two hashes, alone and as a set.
  assert.notEqual(bindingSha256(one()), bindingV2Sha256(binding));
  assert.notEqual(bindingsSha256([one()]), bindingsV2Sha256([binding]));
});

test("an engine that takes version 1 alone refuses a version 2 statement and a version 2 binding", () => {
  const set = [two()];
  const only = (evidence: unknown) => authoriseBindings(authorisedRun(), evidence, trusted, NOW);
  assert.match(refused({ statements: [forTwo(set)], bindings: set }, only), /binding statement 1 is malformed: bindingFormatVersion/);
  assert.match(refused({ statements: [forOne([one()])], bindings: set }, only), /binding 1 is malformed/);
});

test("neither version stands under the other's statement", () => {
  const first = [one()];
  const set = [two()];
  // A statement of one version, signed over the other's bindings by either way of hashing them.
  assert.match(refused({ statements: [statementFor(1, bindingsV2Sha256(set), 1)], bindings: set }), /has another format version than its statement names/);
  assert.match(refused({ statements: [statementFor(2, bindingsSha256(first), 1)], bindings: first }), /has another format version than its statement names/);
  // A set of both.
  assert.match(refused({ statements: [statementFor(2, bindingsV2Sha256(set), 2)], bindings: [set[0], one((binding) => (binding.id = "the-other"))] }), /has another format version than its statement names/);
  // A version nobody knows.
  assert.match(refused({ statements: [statementFor(3, bindingsV2Sha256(set), 1)], bindings: set }), /statement 1 is malformed: bindingFormatVersion/);
  assert.match(refused({ statements: [forTwo(set)], bindings: [{ ...set[0], formatVersion: 3 }] }), /binding 1 is malformed/);
  // A version 2 set that is not the one signed.
  assert.match(refused({ statements: [forTwo(set)], bindings: [two((binding) => (binding.drawing = { within: 3 }))] }), /are not the set its statement covers/);
});

test("a version 2 binding that is malformed, made under other versions, or not as this engine renders it, is refused with every other", () => {
  const sign2 = (bindings: Raw[]) => statementFor(2, "0".repeat(64), bindings.length);
  const malformed: [string, (binding: Raw) => void][] = [
    ["another operator", (binding) => (binding.comparison = { operator: "at-least" })],
    ["no affirmation", (binding) => delete binding.affirmed],
    ["no comparison", (binding) => delete binding.comparison],
    ["no drawing time", (binding) => delete binding.drawing],
    ["an unknown code", (binding) => (binding.confirmations = [{ code: "bound-is-fine", start: 0, end: 1 }])],
    ["no confirmations", (binding) => delete binding.confirmations],
  ];
  for (const [what, change] of malformed) {
    const binding = rawTwo();
    change(binding);
    assert.match(refused({ statements: [sign2([binding])], bindings: [binding] }), /binding 1 is malformed/, what);
  }
  const wrong: [string, (binding: Raw) => void, RegExp][] = [
    ["a confirmation twice", (binding) => (binding.confirmations = [{ code: "not-a-rate", start: 9, end: 14 }, { code: "not-a-rate", start: 9, end: 14 }]), /a confirmation is there twice/],
    ["confirmations out of sequence", (binding) => (binding.confirmations = [{ code: "not-a-rate", start: 9, end: 14 }, { code: "not-a-rate", start: 3, end: 4 }]), /not sorted/],
    ["another wording of the interpretation", (binding) => (binding.templateVersion = 2), new RegExp(V2_REFUSALS.template)],
    ["another list of wordings", (binding) => (binding.safeguardVersion = SAFEGUARD_VERSION + 1), new RegExp(V2_REFUSALS.safeguard.slice(0, 40))],
    ["a hash of some other text", (binding) => (binding.interpretationSha256 = "1".repeat(64)), new RegExp(V2_REFUSALS.otherText)],
    ["a place outside its quote", (binding) => ((binding.expected as Raw).end = 400), /its expected value lies outside its quote/],
  ];
  for (const [what, change, reason] of wrong) {
    const binding = rawTwo();
    change(binding);
    assert.match(refused({ statements: [sign2([binding])], bindings: [binding] }), reason, what);
  }
  // A field changed after the text was rendered and approved: the hash it carries is of the text as it was.
  for (const change of [(binding: Raw) => (binding.drawing = { within: 9 }), (binding: Raw) => (binding.background = [{ method: "POST", path: "/api/pay" }]), (binding: Raw) => ((binding.settling as Raw).readings = 4), (binding: Raw) => ((binding.observation as Raw).unit = "currency-hundredths")]) {
    const binding = rawTwo();
    change(binding);
    const parsed = BindingV2.parse(binding);
    assert.match(refused({ statements: [forTwo([parsed])], bindings: [parsed] }), new RegExp(V2_REFUSALS.otherText));
  }
  // A text that cannot be rendered at all.
  const cut = rawTwo((binding) => {
    (binding.quote as Raw).start = TEXT_A.indexOf(QUOTE_A) + 1;
    binding.expected = { start: QUOTE_A.indexOf("124") - 1, end: QUOTE_A.indexOf("124") + 2, value: "124" };
  });
  assert.match(refused({ statements: [sign2([cut])], bindings: [cut] }), new RegExp(`${V2_REFUSALS.notRendered}: the quote is not whole lines`));
  // A binding for a snapshot the run does not carry.
  assert.deepEqual(FORMAT_2.problems(two(), undefined), [V2_REFUSALS.noCriteria]);
  const elsewhere = rawTwo((binding) => (binding.snapshotId = "no-such"));
  assert.match(refused({ statements: [sign2([elsewhere])], bindings: [elsewhere] }), new RegExp(V2_REFUSALS.noCriteria.slice(0, 40)));
  // The same binding, as it was approved, stands.
  assert.deepEqual(FORMAT_2.problems(two(), TEXT_A), []);
});
