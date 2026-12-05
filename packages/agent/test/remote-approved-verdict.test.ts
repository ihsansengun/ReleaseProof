// What the approved checks of a run come to: the engine's side of stage 6 of docs/design/TRUSTED-BINDING.md. A
// remote run that is given signed sets counts its approved checks with it, and the result writer carries what
// was counted. A test below holds every line of the source that refers to any of it, that nothing of it refers
// to the envelope a result is signed in (remote-envelope.test.ts), and that trust stays off.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ApprovedChecksRefused, approvedChecksForResult, approvedChecksOf, MAX_CHECKS_IN_A_RESULT, NOT_CARRIED_OUT, OBSERVED_VALUE_LENGTH } from "../src/remote/approved-verdict.ts";
import { Binding, bindingSha256, bindingsSha256, type BindingBody, type SignedSetOf } from "../src/remote/binding.ts";
import { BindingV2, bindingsV2Sha256, bindingV2Sha256 } from "../src/remote/binding-v2.ts";
import type { CheckRecord } from "../src/remote/check.ts";
import { sha256Hex } from "../src/remote/request.ts";

const TEXT = "After one purchase the balance shows 124.\n";
const READING = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" };
const body = (id: string, snapshotId: string) => ({
  id,
  snapshotId,
  snapshotSha256: sha256Hex(TEXT),
  quote: { start: 0, end: TEXT.length - 1 },
  locale: "en-GB",
  timezone: "Europe/London",
  background: [],
  tolerated: [],
  settling: { within: 10, readings: 3 },
  setup: { kind: "fresh-browser" },
  steps: [{ kind: "see", reading: { ...READING, path: "/start" }, expected: { from: "literal", value: "0" } }],
  observation: READING,
  expected: { start: 37, end: 40, value: "124" },
});
/** A check as this engine carries one out: of the second format. */
const one = (id: string, snapshotId = "rules-r3") => BindingV2.parse({ formatVersion: 2, ...body(id, snapshotId), comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" }, confirmations: [], safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64) });
/** A check of the first format, which this engine knows and does not carry out. */
const old = (id: string, snapshotId = "terms-r1") => Binding.parse({ formatVersion: 1, ...body(id, snapshotId) });
const AUTHORITY = { keyId: "k", approvedBy: "owner@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z", issuedAt: "2026-11-22T11:00:00Z", expiresAt: "2026-11-22T13:00:00Z" };
const setOf = (bindings: BindingV2[]): SignedSetOf<BindingBody> => ({ formatVersion: 2, snapshotId: bindings[0]!.snapshotId, snapshotSha256: sha256Hex(TEXT), bindingsSha256: bindingsV2Sha256(bindings), bindings, authority: AUTHORITY });
const setOfOld = (bindings: Binding[]): SignedSetOf<BindingBody> => ({ formatVersion: 1, snapshotId: bindings[0]!.snapshotId, snapshotSha256: sha256Hex(TEXT), bindingsSha256: bindingsSha256(bindings), bindings, authority: AUTHORITY });
const record = (binding: BindingV2, outcome: CheckRecord["outcome"], more: Partial<CheckRecord> = {}): CheckRecord => ({
  bindingId: binding.id,
  bindingSha256: bindingV2Sha256(binding),
  outcome,
  ...(outcome === "unverified" ? { reason: "condition-not-met" as const } : {}),
  contradictionSeen: outcome === "failed",
  // What the observation showed, as the runner writes it: the expected 124 when verified, another number when failed.
  ...(outcome === "verified" ? { observedValue: "124" } : outcome === "failed" ? { observedValue: "130" } : {}),
  finalReadings: [],
  stepsDone: 1,
  writesCounted: 0,
  readsGivenUp: 0,
  requestsSeen: 3,
  durationMs: 10,
  ...more,
});

test("the denominator is the signed sets: every approved check has a standing, and the run's is counted over all of them", () => {
  const [a, b, c] = [one("a"), one("b"), one("c", "limits-r1")];
  const sets = [setOf([a, b]), setOf([c])];
  const all = approvedChecksOf(sets, [record(a, "verified"), record(b, "verified"), record(c, "verified")]);
  assert.equal(all.standing, "all-verified");
  assert.deepEqual(all.counts, { total: 3, verified: 3, failed: 0, unverified: 0 });
  assert.deepEqual(all.checks.map((check) => [check.snapshotId, check.bindingId, check.outcome, check.bindingSha256 === bindingV2Sha256(check.bindingId === "a" ? a : check.bindingId === "b" ? b : c)]), [["limits-r1", "c", "verified", true], ["rules-r3", "a", "verified", true], ["rules-r3", "b", "verified", true]]);
  assert.deepEqual(all.sets.map((set) => [set.snapshotId, set.bindingCount, set.bindingFormatVersion]), [["limits-r1", 1, 2], ["rules-r3", 2, 2]]);
  // In whatever sequence the records come.
  assert.deepEqual(approvedChecksOf(sets, [record(c, "verified"), record(a, "verified"), record(b, "verified")]), all);
  // One failed: the run's checks have failed, and one that says nothing does not erase it.
  const failed = approvedChecksOf(sets, [record(a, "verified"), record(b, "failed"), record(c, "unverified")]);
  assert.equal(failed.standing, "some-failed");
  assert.deepEqual(failed.counts, { total: 3, verified: 1, failed: 1, unverified: 1 });
  // One says nothing and none failed: the run says nothing, however many were verified.
  assert.equal(approvedChecksOf(sets, [record(a, "verified"), record(b, "verified"), record(c, "unverified")]).standing, "unverified");
  // A check with no record was not carried out: it says nothing, and so does the run.
  const partial = approvedChecksOf(sets, [record(a, "verified"), record(b, "verified")]);
  assert.equal(partial.standing, "unverified");
  assert.deepEqual(partial.checks.find((check) => check.bindingId === "c"), { snapshotId: "limits-r1", bindingId: "c", bindingSha256: bindingV2Sha256(c), bindingFormatVersion: 2, outcome: "unverified", reason: NOT_CARRIED_OUT, contradictionSeen: false, expectedValue: "124" });
  // Nothing approved, nothing verified: an empty run is not a pass.
  assert.equal(approvedChecksOf([], []).standing, "unverified");
  assert.deepEqual(approvedChecksOf([], []).counts, { total: 0, verified: 0, failed: 0, unverified: 0 });
  // A check verified after a value that arrived late and stayed saw a contradiction on the way: that is a
  // verified check, as the runner writes it, and it is told.
  const late = approvedChecksOf(sets, [record(a, "verified", { contradictionSeen: true }), record(b, "verified"), record(c, "verified")]);
  assert.equal(late.standing, "all-verified");
  assert.equal(late.checks.find((check) => check.bindingId === "a")!.contradictionSeen, true);
  // A contradiction seen in a check that says nothing is told, and is not a failure.
  const seen = approvedChecksOf([setOf([a])], [record(a, "unverified", { contradictionSeen: true })]);
  assert.equal(seen.standing, "unverified");
  assert.equal(seen.checks[0]!.contradictionSeen, true);
});

test("one name, one check, across every set: a pile with two bindings of one name is not counted", () => {
  const [a, b, far] = [one("a"), one("b"), one("a", "limits-r1")];
  assert.notEqual(bindingV2Sha256(a), bindingV2Sha256(far));
  // (Within one set the set's own hash already refuses it: there is no such set to hand over.)
  assert.throws(() => approvedChecksOf([setOf([a, b]), setOf([far])], [record(a, "verified")]), (error: unknown) => error instanceof ApprovedChecksRefused && /two bindings have one name/.test((error as Error).message));
  assert.doesNotThrow(() => approvedChecksOf([setOf([a, b]), setOf([one("c", "limits-r1")])], []));
});

test("what it says of itself is that it is not trusted, whatever it was handed", () => {
  const a = one("a");
  for (const records of [[record(a, "verified")], [record(a, "failed")], []]) assert.equal(approvedChecksOf([setOf([a])], records).trusted, false);
  assert.equal(approvedChecksOf([], []).trusted, false);
  assert.equal(approvedChecksOf([setOf([a])], [record(a, "verified")]).version, 3);
});

test("a check of the first binding format is not carried out by this engine: it says nothing, and a record that says it was carried out is refused", () => {
  const [a, v] = [one("a"), old("v")];
  const sets = [setOf([a]), setOfOld([v])];
  const of = { bindingId: "v", bindingSha256: bindingSha256(v) };
  const expected = { snapshotId: "terms-r1", bindingId: "v", bindingSha256: bindingSha256(v), bindingFormatVersion: 1, contradictionSeen: false };
  // With no record of it, and with the one record the runner writes of it: unverified, and so is the run.
  const without = approvedChecksOf(sets, [record(a, "verified")]);
  assert.equal(without.standing, "unverified");
  assert.deepEqual(without.checks.find((check) => check.bindingId === "v"), { ...expected, outcome: "unverified", reason: NOT_CARRIED_OUT });
  const said = approvedChecksOf(sets, [record(a, "verified"), { ...record(a, "unverified", { reason: "version-1-not-carried-out", stepsDone: 0, requestsSeen: 0 }), ...of }]);
  assert.equal(said.standing, "unverified");
  assert.deepEqual(said.checks.find((check) => check.bindingId === "v"), { ...expected, outcome: "unverified", reason: "version-1-not-carried-out" });
  assert.deepEqual(said.counts, { total: 2, verified: 1, failed: 0, unverified: 1 });
  // A record that says a check of the first format was verified, failed, or unverified for a reason only a
  // check that was carried out can have: not the runner's, and the whole is refused.
  for (const made of [record(a, "verified"), record(a, "failed"), record(a, "unverified")]) assert.throws(() => approvedChecksOf(sets, [record(a, "verified"), { ...made, ...of }]), ApprovedChecksRefused);
  // Nor does the runner's record of one say that a contradiction was seen: nothing was looked at.
  assert.throws(() => approvedChecksOf(sets, [record(a, "verified"), { ...record(a, "unverified", { reason: "version-1-not-carried-out", stepsDone: 0, requestsSeen: 0 }), ...of, contradictionSeen: true }]), ApprovedChecksRefused);
  // And a check of the second format is never recorded as one of the first that was not carried out.
  assert.throws(() => approvedChecksOf(sets, [record(a, "unverified", { reason: "version-1-not-carried-out" })]), ApprovedChecksRefused);
  // A run of nothing but checks of the first format comes to nothing.
  assert.equal(approvedChecksOf([setOfOld([v])], []).standing, "unverified");
});

test("a pile that holds something that should not be there is not counted at all", () => {
  const [a, b, stranger] = [one("a"), one("b"), one("stranger")];
  const sets = [setOf([a, b])];
  const refused = (records: CheckRecord[], given = sets) => assert.throws(() => approvedChecksOf(given, records), ApprovedChecksRefused);
  // A record for a check nobody approved; one under an approved name with another binding's hash; two for one check.
  refused([record(a, "verified"), record(stranger, "verified")]);
  refused([{ ...record(a, "verified"), bindingSha256: bindingV2Sha256(stranger) }]);
  refused([{ ...record(a, "verified"), bindingId: "b" }]);
  refused([record(a, "verified"), record(a, "verified")]);
  refused([record(a, "verified"), record(a, "unverified")]);
  // A record that does not say what its check came to.
  refused([record(a, "unverified", { reason: undefined })]);
  refused([record(a, "unverified", { reason: "because" as never })]);
  refused([record(a, "verified", { reason: "condition-not-met" })]);
  refused([record(a, "failed", { reason: "condition-not-met" })]);
  refused([record(a, "passed" as never)]);
  refused([record(a, "failed", { contradictionSeen: false })]);
  refused([record(a, "verified", { contradictionSeen: "no" as never })]);
  // Sets that are not sets: two for one snapshot, a binding under another snapshot, revision or version than its
  // set's, a set whose hash is not that of its bindings, a format nobody knows.
  refused([], [setOf([a]), setOf([a])]);
  refused([], [setOf([a]), setOf([b])]);
  refused([], [{ ...setOf([a]), snapshotId: "other" }]);
  refused([], [{ ...setOf([a]), snapshotSha256: "e".repeat(64) }]);
  refused([], [{ ...setOf([a]), formatVersion: 1 }]);
  refused([], [{ ...setOf([a]), bindingsSha256: "f".repeat(64) }]);
  refused([record(a, "verified")], [{ ...setOf([a]), bindingsSha256: bindingsV2Sha256([a, b]) }]);
  for (const version of [3, 0, undefined, "1"]) {
    const unknown = { ...a, formatVersion: version } as never;
    // With the hash of those very bindings, so that it is the format that refuses it and nothing else.
    assert.throws(() => approvedChecksOf([{ ...setOf([a]), formatVersion: version as never, bindings: [unknown], bindingsSha256: bindingsV2Sha256([unknown]) }], [{ ...record(a, "verified"), bindingSha256: bindingV2Sha256(unknown) }]), /format this engine does not know/, String(version));
  }
  // An empty set is held to its hash and its format as any other.
  refused([], [{ ...setOf([a]), bindings: [] }]);
  refused([], [{ ...setOf([a]), bindings: [], bindingsSha256: bindingsV2Sha256([]), formatVersion: 99 }]);
  assert.equal(approvedChecksOf([{ ...setOf([a]), bindings: [], bindingsSha256: bindingsV2Sha256([]) }], []).standing, "unverified");
  // What is not sets and records at all is refused as that.
  refused([null as never]);
  refused([], [null as never]);
  refused([], [{ ...setOf([a]), bindings: [a, a] }]);
  refused([], [{ ...setOf([a]), bindings: [{ formatVersion: 2, id: "a", snapshotId: a.snapshotId, snapshotSha256: a.snapshotSha256 } as never] }]);
  // A set that gives other bindings the second time it is asked is counted as it was hashed.
  let asked = 0;
  const shifty = { ...setOf([a, b]) };
  Object.defineProperty(shifty, "bindings", { get: () => (asked++ === 0 ? [a, b] : [a]), enumerable: true });
  assert.deepEqual(approvedChecksOf([shifty], [record(a, "verified")]).counts, { total: 2, verified: 1, failed: 0, unverified: 1 });
  // A record that answers one thing when it is judged and another when it is counted is read once.
  let reads = 0;
  const shifting = { ...record(a, "unverified") };
  Object.defineProperty(shifting, "outcome", { get: () => (reads++ === 0 ? "unverified" : "verified"), enumerable: true });
  let [reasons, seens, hashes, names] = [0, 0, 0, 0];
  Object.defineProperty(shifting, "reason", { get: () => (reasons++ === 0 ? "condition-not-met" : undefined), enumerable: true });
  Object.defineProperty(shifting, "contradictionSeen", { get: () => seens++ > 0, enumerable: true });
  Object.defineProperty(shifting, "bindingSha256", { get: () => (hashes++ === 0 ? bindingV2Sha256(a) : bindingV2Sha256(b)), enumerable: true });
  Object.defineProperty(shifting, "bindingId", { get: () => (names++ === 0 ? "a" : "b"), enumerable: true });
  const read = approvedChecksOf([setOf([a])], [shifting as CheckRecord]);
  assert.equal(read.standing, "unverified");
  assert.deepEqual(read.checks[0], { snapshotId: a.snapshotId, bindingId: "a", bindingSha256: bindingV2Sha256(a), bindingFormatVersion: 2, outcome: "unverified", reason: "condition-not-met", contradictionSeen: false, expectedValue: "124" });
  assert.deepEqual([reads, reasons, seens, hashes, names], [1, 1, 1, 1, 1]);
});

test("what a result may carry is exactly what the counting gives, made again from what was read", () => {
  const [a, b, c, d] = [one("a"), one("b"), one("c", "limits-r1"), old("d")];
  const counted = approvedChecksOf([setOf([a, b]), setOf([c]), setOfOld([d])], [record(a, "verified", { contradictionSeen: true }), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]);
  const carried = approvedChecksForResult(counted);
  assert.deepEqual(carried, counted);
  assert.notEqual(carried, counted);
  assert.notEqual(carried.checks, counted.checks);
  assert.equal(carried.trusted, false);
  // Whatever counting gives can be carried: an empty run, and one in which nothing was carried out.
  for (const given of [approvedChecksOf([], []), approvedChecksOf([setOf([a, b])], []), approvedChecksOf([setOf([a])], [record(a, "verified")])]) assert.deepEqual(approvedChecksForResult(given), given);
  // And it survives being written and read, which is how a record reaches the result writer.
  assert.deepEqual(approvedChecksForResult(JSON.parse(JSON.stringify(counted))), counted);
});

test("a result carries nothing that is not what the counting gives: the whole is refused, never a part", () => {
  const [a, b, c] = [one("a"), one("b"), one("c", "limits-r1")];
  const good = () => JSON.parse(JSON.stringify(approvedChecksOf([setOf([a, b]), setOf([c])], [record(a, "verified"), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]))) as Record<string, any>;
  assert.doesNotThrow(() => approvedChecksForResult(good()));
  const changed = (change: (value: Record<string, any>) => void) => {
    const value = good();
    change(value);
    return value;
  };
  const refused: [string, Record<string, any> | unknown][] = [
    ["says it is trusted", changed((v) => (v.trusted = true))],
    ["says nothing of trust", changed((v) => delete v.trusted)],
    ["the first version, which the engine no longer writes", changed((v) => (v.version = 1))],
    ["the second version, which the engine no longer writes", changed((v) => (v.version = 2))],
    ["another version", changed((v) => (v.version = 4))],
    ["a field more", changed((v) => (v.note = "all good"))],
    ["a field more in a check", changed((v) => (v.checks[0].quote = "The balance is 124."))],
    ["a standing that is not what the checks come to", changed((v) => (v.standing = "all-verified"))],
    ["a standing nobody knows", changed((v) => (v.standing = "passed"))],
    ["counts that are not those of the checks", changed((v) => (v.counts.verified = 3))],
    ["a total that is not the number of checks", changed((v) => (v.counts.total = 2))],
    ["a failure turned into a verification, counts and standing left", changed((v) => (v.checks[2].outcome = "verified"))],
    ["a failure that saw no contradiction", changed((v) => (v.checks[2].contradictionSeen = false))],
    ["an unverified check without a reason", changed((v) => delete v.checks[0].reason)],
    ["a reason nobody knows", changed((v) => (v.checks[0].reason = "looked fine"))],
    ["a verified check with a reason", changed((v) => (v.checks[1].reason = "condition-not-met"))],
    ["a check not carried out that saw a contradiction", changed((v) => Object.assign(v.checks[0], { reason: NOT_CARRIED_OUT, contradictionSeen: true }))],
    ["a check of a snapshot with no set", changed((v) => (v.checks[0].snapshotId = "other-r1"))],
    ["a check of another format than its set", changed((v) => (v.checks[1].bindingFormatVersion = 1))],
    ["a check of the second format that says it is of the first", changed((v) => (v.checks[0].reason = "version-1-not-carried-out"))],
    ["one check twice", changed((v) => (v.checks[2].bindingSha256 = v.checks[1].bindingSha256))],
    ["checks out of sequence", changed((v) => v.checks.reverse())],
    ["sets out of sequence", changed((v) => v.sets.reverse())],
    ["two sets for one snapshot", changed((v) => (v.sets[0].snapshotId = v.sets[1].snapshotId))],
    ["a set that holds more than is listed", changed((v) => (v.sets[1].bindingCount = 3))],
    ["a check dropped, counts adjusted", changed((v) => (v.checks.pop(), (v.counts = { total: 2, verified: 1, failed: 0, unverified: 1 }), (v.standing = "unverified")))],
    ["a hash that is not one", changed((v) => (v.checks[0].bindingSha256 = "ABC"))],
    ["a name that is not plain", changed((v) => (v.checks[0].bindingId = "a b\n"))],
    ["a format nobody knows", changed((v) => ((v.sets[0].bindingFormatVersion = 3), (v.checks[0].bindingFormatVersion = 3)))],
    ["not an object", "all-verified"],
    ["nothing", null],
    ["a list", []],
  ];
  for (const [name, value] of refused) assert.throws(() => approvedChecksForResult(value), ApprovedChecksRefused, name);
  // Each of these for its own reason, by the words of the refusal.
  const because = (words: RegExp, value: unknown) => assert.throws(() => approvedChecksForResult(value), (error: unknown) => error instanceof ApprovedChecksRefused && words.test((error as Error).message), String(words));
  const extra = (snapshotId: string, bindingFormatVersion: number, over: Record<string, unknown> = {}) => ({ snapshotId, bindingId: "z", bindingSha256: "f".repeat(64), bindingFormatVersion, outcome: "unverified", reason: NOT_CARRIED_OUT, contradictionSeen: false, ...(bindingFormatVersion === 2 ? { expectedValue: "124" } : {}), ...over });
  const more = (check: Record<string, unknown>, at: "first" | "last") =>
    changed((v) => {
      if (at === "first") v.checks.unshift(check);
      else v.checks.push(check);
      v.counts.total += 1;
      v.counts.unverified += 1;
    });
  // A check of a snapshot with no set, counts adjusted so that nothing else is wrong.
  because(/of no set listed/, more(extra("aaa-r1", 2), "first"));
  // A check of the first format in a set of the second.
  because(/of no set listed/, changed((v) => (v.checks[0] = { ...v.checks[0], bindingFormatVersion: 1, reason: NOT_CARRIED_OUT, contradictionSeen: false })));
  // Two checks of one name, with different hashes: in one snapshot, and across two.
  because(/two checks have one name/, changed((v) => ((v.checks[2].bindingId = "a"), (v.checks[1].bindingId = "a"))));
  because(/two checks have one name/, changed((v) => (v.checks[0].bindingId = "a")));
  // An id that is not a plain one: nothing of a path or a sentence gets into a result this way.
  for (const id of ["/etc/passwd", "a b", "", "x".repeat(65)]) {
    because(/not what the engine counts/, changed((v) => (v.sets[0].snapshotId = id)));
    because(/not what the engine counts/, changed((v) => (v.checks[0].snapshotId = id)));
  }
  // A check of the first format that saw a contradiction.
  const seen = JSON.parse(JSON.stringify(approvedChecksOf([setOfOld([old("d")])], []))) as Record<string, any>;
  seen.checks[0].contradictionSeen = true;
  because(/first format/, seen);
  // Each count by itself.
  for (const name of ["verified", "failed", "unverified"]) because(/counts are not those of its checks/, changed((v) => (v.counts[name] += 1)));
  // Two sets of one hash; an empty set whose hash is not the hash of nothing.
  because(/two sets have one hash/, changed((v) => (v.sets[1].bindingsSha256 = v.sets[0].bindingsSha256)));
  const empty = JSON.parse(JSON.stringify(approvedChecksOf([{ ...setOf([a]), bindings: [], bindingsSha256: bindingsV2Sha256([]) }], []))) as Record<string, any>;
  assert.doesNotThrow(() => approvedChecksForResult(empty));
  empty.sets[0].bindingsSha256 = "1".repeat(64);
  because(/hash of nothing/, empty);
  // More checks than a result carries, spread over two sets so that no one set is too large.
  const spread = good();
  const filler = (snapshotId: string, from: number, n: number) => Array.from({ length: n }, (_, index) => extra(snapshotId, 2, { bindingId: `m${String(from + index).padStart(4, "0")}`, bindingSha256: `9${(from + index).toString(16).padStart(63, "0")}` }));
  spread.checks = [...filler("limits-r1", 0, 250), ...filler("rules-r3", 250, 251)];
  spread.sets[0].bindingCount = 250;
  spread.sets[1].bindingCount = 251;
  spread.counts = { total: 501, verified: 0, failed: 0, unverified: 501 };
  spread.standing = "unverified";
  because(/not what the engine counts/, spread);
  spread.checks.pop();
  spread.sets[1].bindingCount = 250;
  spread.counts = { total: 500, verified: 0, failed: 0, unverified: 500 };
  assert.doesNotThrow(() => approvedChecksForResult(spread));
  // A check of the first format says only that it was not carried out.
  const first = old("d");
  const withFirst = () => JSON.parse(JSON.stringify(approvedChecksOf([setOfOld([first])], []))) as Record<string, any>;
  assert.doesNotThrow(() => approvedChecksForResult(withFirst()));
  for (const outcome of ["verified", "failed"]) {
    const value = withFirst();
    Object.assign(value.checks[0], { outcome, contradictionSeen: outcome === "failed" });
    delete value.checks[0].reason;
    Object.assign(value, { counts: { total: 1, verified: outcome === "verified" ? 1 : 0, failed: outcome === "failed" ? 1 : 0, unverified: 0 }, standing: outcome === "verified" ? "all-verified" : "some-failed" });
    assert.throws(() => approvedChecksForResult(value), ApprovedChecksRefused, outcome);
  }
  const otherReason = withFirst();
  otherReason.checks[0].reason = "condition-not-met";
  assert.throws(() => approvedChecksForResult(otherReason), ApprovedChecksRefused);
  // More checks than a result carries are refused, not cut.
  const many = withFirst();
  many.checks = Array.from({ length: MAX_CHECKS_IN_A_RESULT + 1 }, (_, index) => ({ ...many.checks[0], bindingId: `d${String(index).padStart(4, "0")}`, bindingSha256: index.toString(16).padStart(64, "0") }));
  many.sets[0].bindingCount = many.checks.length;
  many.counts = { total: many.checks.length, verified: 0, failed: 0, unverified: many.checks.length };
  assert.throws(() => approvedChecksForResult(many), ApprovedChecksRefused);
  // A getter that answers differently each time is read once: what was judged is what is given back.
  let asked = 0;
  const shifting = good();
  Object.defineProperty(shifting, "standing", { enumerable: true, get: () => (asked++ === 0 ? "some-failed" : "all-verified") });
  assert.equal(approvedChecksForResult(shifting).standing, "some-failed");
});

test("a check that was verified or failed carries the number its own observation showed, and one that says nothing carries none", () => {
  const [a, b, c, d] = [one("a"), one("b"), one("c"), old("d")];
  const counted = approvedChecksOf([setOf([a, b, c]), setOfOld([d])], [record(a, "verified"), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]);
  assert.equal(counted.version, 3);
  const by = (id: string) => counted.checks.find((check) => check.bindingId === id)!;
  // Verified: the expected value, in its unit's spelling. Failed: the other number every final reading showed.
  assert.deepEqual(by("a"), { snapshotId: "rules-r3", bindingId: "a", bindingSha256: bindingV2Sha256(a), bindingFormatVersion: 2, outcome: "verified", contradictionSeen: false, observedValue: "124", expectedValue: "124" });
  assert.deepEqual(by("b"), { snapshotId: "rules-r3", bindingId: "b", bindingSha256: bindingV2Sha256(b), bindingFormatVersion: 2, outcome: "failed", contradictionSeen: true, observedValue: "130", expectedValue: "124" });
  // Unverified, not carried out, and of the first format: no value at all, not even an empty one.
  assert.equal("observedValue" in by("c"), false);
  assert.equal("observedValue" in by("d"), false);
  assert.equal("observedValue" in approvedChecksOf([setOf([a])], []).checks[0]!, false);
  // It survives being carried, written and read.
  assert.deepEqual(approvedChecksForResult(JSON.parse(JSON.stringify(counted))), counted);
  // A negative number, and an amount in units with its two digits, are carried as the engine reads them.
  const owed = BindingV2.parse({ ...a, id: "owed", observation: { ...READING }, expected: { ...a.expected, value: "-5" } });
  assert.equal(approvedChecksOf([setOf([owed])], [{ ...record(a, "verified"), bindingId: "owed", bindingSha256: bindingV2Sha256(owed), observedValue: "-5" }]).checks[0]!.observedValue, "-5");
  const priced = BindingV2.parse({ ...a, id: "priced", observation: { ...READING, valueKind: "amount", unit: "currency-units" }, expected: { ...a.expected, value: "12.5" } });
  const pricedRecord = (outcome: "verified" | "failed", observedValue: string) => ({ ...record(a, outcome), bindingId: "priced", bindingSha256: bindingV2Sha256(priced), observedValue });
  assert.equal(approvedChecksOf([setOf([priced])], [pricedRecord("verified", "12.50")]).checks[0]!.observedValue, "12.50");
  assert.equal(approvedChecksOf([setOf([priced])], [pricedRecord("failed", "12.60")]).checks[0]!.observedValue, "12.60");
  // Not in the spelling of its unit: the expected value unpadded, a whole number for an amount in units.
  for (const [outcome, value] of [["verified", "12.5"], ["failed", "13"], ["failed", "12.600"]] as const) assert.throws(() => approvedChecksOf([setOf([priced])], [pricedRecord(outcome, value)]), ApprovedChecksRefused, value);
  // An amount in hundredths is a whole number: 12900 is carried as it is read, and 129.00 is no spelling of it.
  const cents = BindingV2.parse({ ...a, id: "cents", observation: { ...READING, valueKind: "amount", unit: "currency-hundredths" }, expected: { ...a.expected, value: "12900" } });
  const centsRecord = (outcome: "verified" | "failed", observedValue: string) => ({ ...record(a, outcome), bindingId: "cents", bindingSha256: bindingV2Sha256(cents), observedValue });
  assert.equal(approvedChecksOf([setOf([cents])], [centsRecord("verified", "12900")]).checks[0]!.observedValue, "12900");
  assert.equal(approvedChecksOf([setOf([cents])], [centsRecord("failed", "13000")]).checks[0]!.observedValue, "13000");
  for (const [outcome, value] of [["verified", "129.00"], ["failed", "130.00"], ["failed", "129"]] as const) {
    if (value === "129") assert.equal(approvedChecksOf([setOf([cents])], [centsRecord(outcome, value)]).checks[0]!.observedValue, "129");
    else assert.throws(() => approvedChecksOf([setOf([cents])], [centsRecord(outcome, value)]), ApprovedChecksRefused, value);
  }
});

test("a record whose observed value does not fit what its check came to is not counted at all", () => {
  const [a, b] = [one("a"), one("b")];
  const sets = [setOf([a, b])];
  const refused = (made: CheckRecord, words = /observed|carries a value|outcome says/) => assert.throws(() => approvedChecksOf(sets, [record(b, "verified"), made]), (error: unknown) => error instanceof ApprovedChecksRefused && words.test((error as Error).message), JSON.stringify(made.observedValue));
  // A check that says nothing carries no value: not one read before it stopped, not the expected one.
  for (const value of ["124", "130", ""]) refused(record(a, "unverified", { observedValue: value }));
  refused(record(a, "unverified", { contradictionSeen: true, observedValue: "130" }));
  // A verdict carries its value.
  refused(record(a, "verified", { observedValue: undefined }));
  refused(record(a, "failed", { observedValue: undefined }));
  // Verified is the binding's expected value, and failed is another: held against the binding, not the record.
  refused(record(a, "verified", { observedValue: "130" }));
  refused(record(a, "verified", { observedValue: "130", expected: "130" }));
  refused(record(a, "failed", { observedValue: "124" }));
  // One plain spelling, and nothing of a page's text.
  for (const value of ["1,240", "124 ", " 124", "$124", "124 USD", "0124", "+124", "-0", "124.0", "124.00", "1.24e2", "١٢٤", "12 4", "124\n", "Balance: 124", "<b>124</b>", "abc", "NaN", "Infinity", "1".repeat(OBSERVED_VALUE_LENGTH + 1)]) {
    refused(record(a, "failed", { observedValue: value }));
  }
  for (const value of [130, null, ["130"], { value: "130" }]) refused(record(a, "failed", { observedValue: value as never }));
  // The longest one carried.
  assert.equal(approvedChecksOf(sets, [record(b, "verified"), record(a, "failed", { observedValue: "1".repeat(OBSERVED_VALUE_LENGTH) })]).checks[0]!.observedValue, "1".repeat(OBSERVED_VALUE_LENGTH));
  // A record that answers one value when it is judged and another when it is counted is read once.
  let reads = 0;
  const shifting = { ...record(a, "failed") };
  Object.defineProperty(shifting, "observedValue", { get: () => (reads++ === 0 ? "130" : "<script>"), enumerable: true });
  assert.equal(approvedChecksOf(sets, [record(b, "verified"), shifting]).checks[0]!.observedValue, "130");
  assert.equal(reads, 1);
});

test("a result carries an observed value only as the counting gives it: the whole is refused otherwise", () => {
  const [a, b, c] = [one("a"), one("b"), one("c", "limits-r1")];
  const good = () => JSON.parse(JSON.stringify(approvedChecksOf([setOf([a, b]), setOf([c])], [record(a, "verified"), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]))) as Record<string, any>;
  // (In sequence: c of limits-r1, unverified; a, verified; b, failed.)
  assert.deepEqual(good().checks.map((check: Record<string, unknown>) => [check.bindingId, check.outcome, check.observedValue]), [["c", "unverified", undefined], ["a", "verified", "124"], ["b", "failed", "130"]]);
  assert.doesNotThrow(() => approvedChecksForResult(good()));
  const changed = (change: (value: Record<string, any>) => void) => {
    const value = good();
    change(value);
    return value;
  };
  const because = (words: RegExp, value: unknown, name: string) => assert.throws(() => approvedChecksForResult(value), (error: unknown) => error instanceof ApprovedChecksRefused && words.test((error as Error).message), name);
  because(/observed value do not fit/, changed((v) => (v.checks[0].observedValue = "130")), "a value on a check that says nothing");
  because(/observed value do not fit/, changed((v) => delete v.checks[1].observedValue), "a verified check without its value");
  because(/observed value do not fit/, changed((v) => delete v.checks[2].observedValue), "a failed check without its value");
  // A not-carried-out check with a value, counts left as they are.
  const notCarried = JSON.parse(JSON.stringify(approvedChecksOf([setOf([a])], []))) as Record<string, any>;
  notCarried.checks[0].observedValue = "124";
  because(/observed value do not fit/, notCarried, "a check not carried out with a value");
  for (const value of ["1,240", "124 ", "$124", "0124", "-0", "-0.00", "12.5", "124.000", "Balance: 124", "<script>", "", "1".repeat(OBSERVED_VALUE_LENGTH + 1)]) because(/not what the engine counts/, changed((v) => (v.checks[2].observedValue = value)), JSON.stringify(value));
  for (const value of [130, null, true, ["130"]]) because(/not what the engine counts/, changed((v) => (v.checks[2].observedValue = value)), JSON.stringify(value));
  // Nothing else of a page beside it: no label, no text, no value of a condition.
  for (const key of ["observedText", "label", "conditionValue", "expected", "approvedValue"]) because(/not what the engine counts/, changed((v) => (v.checks[2][key] = "130")), key);
  // What the block alone can hold of a value, it holds; that the expected value is the binding's is held where the binding is.
  assert.doesNotThrow(() => approvedChecksForResult(changed((v) => Object.assign(v.checks[2], { observedValue: "12.50", expectedValue: "12.40" }))));
});

test("each check of a binding of version 2 carries what its approved binding expects, read from the binding and never from the record", () => {
  const [a, b, c, n, d] = [one("a"), one("b"), one("c"), one("n"), old("d")];
  const counted = approvedChecksOf([setOf([a, b, c, n]), setOfOld([d])], [record(a, "verified"), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]);
  const by = (id: string) => counted.checks.find((check) => check.bindingId === id)!;
  // Whatever the outcome, a check not carried out included: it was approved to expect that value.
  assert.deepEqual(["a", "b", "c", "n"].map((id) => [by(id).outcome, by(id).expectedValue]), [["verified", "124"], ["failed", "124"], ["unverified", "124"], ["unverified", "124"]]);
  assert.equal(by("n").reason, NOT_CARRIED_OUT);
  // A check of the first format is not carried out by this engine, and carries none.
  assert.equal("expectedValue" in by("d"), false);
  // From the binding: what a record says was expected is not read.
  assert.equal(approvedChecksOf([setOf([a])], [record(a, "verified", { expected: "999" })]).checks[0]!.expectedValue, "124");
  assert.equal(approvedChecksOf([setOf([a])], [record(a, "failed", { expected: "130" })]).checks[0]!.expectedValue, "124");
  // In the spelling of the observation's unit, as the observed value is: an amount in units with its two digits.
  const priced = BindingV2.parse({ ...a, id: "priced", observation: { ...READING, valueKind: "amount", unit: "currency-units" }, expected: { ...a.expected, value: "12.5" } });
  assert.equal(approvedChecksOf([setOf([priced])], []).checks[0]!.expectedValue, "12.50");
  const cents = BindingV2.parse({ ...a, id: "cents", observation: { ...READING, valueKind: "amount", unit: "currency-hundredths" }, expected: { ...a.expected, value: "12900" } });
  assert.equal(approvedChecksOf([setOf([cents])], []).checks[0]!.expectedValue, "12900");
  // It survives being carried, written and read.
  assert.deepEqual(approvedChecksForResult(JSON.parse(JSON.stringify(counted))), counted);
});

test("a result carries an expected value only as the counting gives it: the whole is refused otherwise", () => {
  const [a, b, c, d] = [one("a"), one("b"), one("c", "limits-r1"), old("d")];
  const good = () => JSON.parse(JSON.stringify(approvedChecksOf([setOf([a, b]), setOf([c]), setOfOld([d])], [record(a, "verified"), record(b, "failed"), record(c, "unverified", { contradictionSeen: true })]))) as Record<string, any>;
  // (In sequence: c of limits-r1, unverified; a, verified; b, failed; d of terms-r1, not carried out.)
  assert.deepEqual(good().checks.map((check: Record<string, unknown>) => [check.bindingId, check.outcome, check.observedValue, check.expectedValue]), [["c", "unverified", undefined, "124"], ["a", "verified", "124", "124"], ["b", "failed", "130", "124"], ["d", "unverified", undefined, undefined]]);
  assert.doesNotThrow(() => approvedChecksForResult(good()));
  const changed = (change: (value: Record<string, any>) => void) => {
    const value = good();
    change(value);
    return value;
  };
  const because = (words: RegExp, value: unknown, name: string) => assert.throws(() => approvedChecksForResult(value), (error: unknown) => error instanceof ApprovedChecksRefused && words.test((error as Error).message), name);
  // On every check of the second format, and on none of the first.
  for (const at of [0, 1, 2]) because(/expected value do not fit/, changed((v) => delete v.checks[at].expectedValue), `none on check ${at}`);
  because(/expected value do not fit/, changed((v) => (v.checks[3].expectedValue = "124")), "one on a check of the first format");
  // A verified check observed exactly its expected value; a failed one another value, in the same spelling.
  because(/did not observe its expected value/, changed((v) => (v.checks[1].expectedValue = "125")), "verified, another expected value");
  because(/did not observe its expected value/, changed((v) => (v.checks[1].observedValue = "125")), "verified, another observed value");
  because(/two values do not fit/, changed((v) => (v.checks[2].expectedValue = "130")), "failed, the value it observed");
  because(/two values do not fit/, changed((v) => (v.checks[2].expectedValue = "124.00")), "failed, an amount beside a whole number");
  because(/two values do not fit/, changed((v) => Object.assign(v.checks[2], { observedValue: "13.00", expectedValue: "1300" })), "failed, a whole number beside an amount");
  // One plain spelling, and nothing else.
  for (const value of ["1,240", "124 ", "$124", "0124", "-0", "-0.00", "12.5", "124.000", "Expected: 124", "", "1".repeat(OBSERVED_VALUE_LENGTH + 1)]) because(/not what the engine counts/, changed((v) => (v.checks[0].expectedValue = value)), JSON.stringify(value));
  for (const value of [124, null, true, ["124"], { value: "124" }]) because(/not what the engine counts/, changed((v) => (v.checks[0].expectedValue = value)), JSON.stringify(value));
  // What the block alone can hold, it holds: that the value is the approved binding's is for whoever holds the binding.
  assert.doesNotThrow(() => approvedChecksForResult(changed((v) => (v.checks[0].expectedValue = "7"))));
  assert.doesNotThrow(() => approvedChecksForResult(changed((v) => Object.assign(v.checks[2], { observedValue: "12.60", expectedValue: "12.50" }))));
});

test("what counts the approved checks is used by the run that carries them out, the record, the result writer and the command's printed counts; none of them refers to the envelope, and nor does the counting; and nothing in the engine says a result is trusted", () => {
  const src = path.join(import.meta.dirname, "../src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(file)) files.push(file);
    }
  };
  walk(src);
  const mine = path.join(src, "remote", "approved-verdict.ts");
  // (The names of the envelope are still among these, as they were when it stood in this module: a file that
  // took to naming one would be seen here too.)
  const refers = /approved-verdict|approvedChecks|ApprovedChecks|signResultEnvelope|envelopeProblems|signedEnvelopeText|ResultEnvelope|ENVELOPE_REFUSALS|NOT_CARRIED_OUT/;
  // The envelope's own three modules, which are not this test's: remote-envelope.test.ts holds who uses them,
  // every line of the kit, and what each reaches for. And, since stage E2 of docs/design/RESULT-ENVELOPE.md, the
  // one module that signs for a run that is told to sign its result (run-key.ts): remote-run-signed.test.ts holds
  // every line of it that names what signs, and who uses it.
  const envelopes = ["envelope.ts", "envelope-signing.ts", "envelope-kit.ts", "run-key.ts"].map((name) => path.join(src, "remote", name));
  const without = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // And the issuer kit (issuer-kit.ts), which is not this test's either: it is used by no run, and what it calls
  // `approvedChecks` is the file of signed statements and bindings a run is handed, before anything is carried
  // out or counted. It takes nothing from the counting and nothing of the envelope: held here, by every line of
  // its code that has one of these names. (remote-binding.test.ts holds what it takes of bindings.)
  const issuer = path.join(src, "remote", "issuer-kit.ts");
  assert.deepEqual(without(issuer).split("\n").map((line) => line.trim()).filter((line) => refers.test(line)), [
    "approvedChecks: unknown;",
    "const { request, approvals, approvedChecks, keyId, publicKeyPem, now, allowLocalTarget, expected } = input;",
    "if (approvedChecks === undefined) return { ok: false, reasons: [ISSUER_REFUSALS.noChecks] };",
    "const written = [asWritten(request), asWritten(approvals), asWritten(approvedChecks)];",
  ]);
  // Four files refer to it: what carries the approved checks of a run out and has them counted, the record of a
  // run, which has a place for what was counted, the result writer, which carries what the record holds, and the
  // command, which prints the counts of the result. Every line of theirs that does is held here, exactly.
  assert.deepEqual(files.filter((file) => file !== mine && !envelopes.includes(file) && file !== issuer && refers.test(readFileSync(file, "utf8"))).map((file) => path.relative(src, file)).sort(), ["cli.ts", path.join("remote", "approved-run.ts"), path.join("remote", "result.ts"), path.join("remote", "run.ts")]);
  const lines = (name: string) => without(path.join(src, name)).split("\n").map((line) => line.trim()).filter((line) => refers.test(line));
  // What carries the checks out counts them over the signed sets, with the records of the checks that were
  // carried out to their end (or, if that pile is refused, with those of them that stand one by one), and hands
  // on only what a result may carry. It builds no block of its own and reads none of the envelope.
  assert.deepEqual(lines("remote/approved-run.ts"), [
    'import { approvedChecksForResult, approvedChecksOf, type ApprovedChecks } from "./approved-verdict.ts";',
    'export type ApprovedChecksError = "approved-checks-not-carried-out" | "approved-checks-not-reported";',
    "readonly approvedChecks?: ApprovedChecks;",
    "readonly erroredBecause?: ApprovedChecksError;",
    // The one place anything is counted: over the signed sets, and held to what a result may carry.
    "function countable(sets: ApprovedSets, records: readonly CheckRecord[]): ApprovedChecks | undefined {",
    "return approvedChecksForResult(approvedChecksOf(sets, records));",
    "export async function carryOutApprovedChecks(of: {",
    'if (whole !== undefined) return threw ? { approvedChecks: whole, erroredBecause: "approved-checks-not-carried-out", reachedLimit } : { approvedChecks: whole, reachedLimit };',
    "const approvedChecks = countable(of.sets, kept);",
    'return approvedChecks === undefined ? { erroredBecause: "approved-checks-not-reported", reachedLimit } : { approvedChecks, erroredBecause: "approved-checks-not-carried-out", reachedLimit };',
  ]);
  // The record names the type and has the place, and the run puts there what was handed back, as it is.
  assert.deepEqual(lines("remote/run.ts"), [
    'import type { ApprovedChecks } from "./approved-verdict.ts";',
    // (Since E1 it also takes in what names the check an inventory is taken after: approved-run.ts, `approvedJourney`;
    // and since stage 2 of docs/design/READ-AFTER-JOURNEY.md, whether the sets hold a check after a journey, with
    // which no inventory is taken: `holdsReadAfterJourney`.)
    'import { approvedJourney, carryOutApprovedChecks, heldSets, holdsReadAfterJourney, type ApprovedChecksError, type ApprovedSets, type CarryOutOne } from "./approved-run.ts";',
    "approvedChecks?: ApprovedChecks;",
    "erroredBecause?: ApprovedChecksError;",
    // (And since E1 hands on what an inventory after a journey needs, which changes nothing of what is counted.)
    ": await carryOutApprovedChecks({ sets: approvedSets, run: options.run, snapshots, baseUrl, runId: request.runId, now, deadline, applicationAuthorities: options.applicationAuthorities, carryOut: forTestsOnly?.standInForCheck, afterJourney: inventoryAsked });",
    "...(approved?.approvedChecks ? { approvedChecks: approved.approvedChecks } : {}),",
  ]);
  // The writer holds what the record has to the counting's own shape, and carries it under the second format
  // version; what it cannot carry makes the result an errored one without the block. It changes no check.
  assert.deepEqual(lines("remote/result.ts"), [
    'import { approvedChecksForResult, type ApprovedChecks } from "./approved-verdict.ts";',
    "approvedChecks?: ApprovedChecks;",
    "let approvedChecks: ApprovedChecks | undefined;",
    "if (run.approvedChecks !== undefined) {",
    "approvedChecks = approvedChecksForResult(run.approvedChecks);",
    "const erroredReason = !errored ? undefined : approvedChecks === undefined ? ERRORED_REASONS.notReported : ERRORED_REASONS.notCarriedOut;",
    '? `${run.endedEarly.reason} ${run.approvedChecks === undefined ? "Not everything planned was run." : "Not everything planned or approved was carried out."}`',
    "formatVersion: approvedChecks === undefined ? REMOTE_RESULT_FORMAT_VERSION : REMOTE_RESULT_FORMAT_VERSION_2,",
    '...(errored ? { erroredBecause: approvedChecks === undefined ? ("approved-checks-not-reported" as const) : ("approved-checks-not-carried-out" as const) } : {}),',
    "...(approvedChecks === undefined ? {} : { approvedChecks }),",
  ]);
  // The command prints the counts the result states, and nothing else of the block.
  assert.deepEqual(lines("cli.ts"), ["if (stated.approvedChecks !== undefined) {", "const { counts } = stated.approvedChecks;"]);
  // One module in the source signs a result, for a run that is told to (run-key.ts, stage E2): no command does,
  // and the run itself names nothing of the envelope. Outside the envelope's own three modules and that one, no
  // file names any of it, by a name it hands out or by the name of a module, and that goes for the counting
  // too, where the envelope stood until stage E1 of docs/design/RESULT-ENVELOPE.md.
  const envelope = /signResultEnvelope|envelopeProblems|signedEnvelopeText|ResultEnvelope|ENVELOPE_REFUSALS|EnvelopeStatement|EnvelopeSignatureFinding|checkEnvelopeSignature|runPublicKeyOf|envelope(-signing|-kit)?(\.[cm]?[jt]s)?["'`]/;
  assert.deepEqual(files.filter((file) => !envelopes.includes(file) && envelope.test(readFileSync(file, "utf8"))), []);
  const code = without(mine);
  assert.doesNotMatch(code, /envelope|node:crypto/i, "the counting names the envelope, or reaches for what signs and verifies");
  assert.equal((code.match(/trusted: false,/g) ?? []).length, 1, "trust is written once, as the constant false");
  assert.doesNotMatch(code, /trusted\s*[:=]\s*true|verdictsTrusted/);
  assert.match(code, /readonly trusted: false;/);
  assert.match(code, /trusted: z\.literal\(false\),/);
});
