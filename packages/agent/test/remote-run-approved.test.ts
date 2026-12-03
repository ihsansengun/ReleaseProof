// A remote run that is given the signed sets of its approved checks: it carries them out after its scenarios,
// counts them over the signed sets and reports them beside the rest, in result format version 2, untrusted. A
// run that is given none writes what it wrote before, byte for byte. And a run whose approved checks cannot be
// carried out or counted still writes a result: errored, in fixed words (the owner's decision of 1 December 2026).
//
// No approved check is carried out in a browser here: what carries one out is stood in for, which only the
// engine's own tests may do (a test below holds that), or the binding is of the first format, which is never
// carried out, or the browser for it is made impossible to have, so that the check says so and asks nothing. The one test that carries checks out for real is remote-protected-check-run.test.ts. No model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { carryOutApprovedChecks, heldSets, type ApprovedSets, type CarryOutOne } from "../src/remote/approved-run.ts";
import { authoriseForExecution, memoryLedger, scopeSha256, signedStatement, type Approval, type StartableRun, type TrustedKeys } from "../src/remote/authority.ts";
import { Binding, bindingSha256, bindingsSha256, isSignedSetFor, signedBindingStatement } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import type { CheckRecord } from "../src/remote/check.ts";
import { admitRemoteRun, RemoteRequestRefused, sha256Hex } from "../src/remote/request.ts";
import { ERRORED_REASONS, type RemoteResult } from "../src/remote/result.ts";
import { RemoteRecording, RemoteRunNotWritten, runRemote, type RemoteRun } from "../src/remote/run.ts";

const RUN = "a0000000-0000-4000-8000-000000000431";
const WORKSPACE = "a0000000-0000-4000-8000-00000000000a";
const PROJECT = "a0000000-0000-4000-8000-000000000101";
const EXPECTED = { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT };
const KEY_ID = "control-plane-2026-11";
const controlPlane = generateKeyPairSync("ed25519");
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const LOCAL = { allowLocalTarget: true };
/** An address nothing answers at. A run whose recording holds no steps, and whose checks are stood in for, asks nothing of it. */
const NOWHERE = "http://localhost:39417";

// ---- the criteria: one snapshot the scenarios read, one the approved checks are for ----

const RULES = { id: "checkout-rules-r3", content: "1. A first paid order adds 100 points plus one point per whole unit spent.\n2. After a first paid order of 60.00 the loyalty balance is 160.\n" };
const QUOTE = "After a first paid order of 60.00 the loyalty balance is 160.";
const JOURNEY = { id: "journey-r1", content: "100 is the value shown when the journey is done." };
const snapshotOf = (of: { id: string; content: string }) => ({ ...of, sha256: sha256Hex(of.content), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-20T09:30:00Z" });

function request(baseUrl: string, over: Record<string, unknown> = {}) {
  return {
    requestVersion: 1,
    runId: RUN,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    target: { baseUrl: `${baseUrl}/`, allowedHosts: [new URL(baseUrl).host] },
    criteria: [snapshotOf(RULES), snapshotOf(JOURNEY)],
    limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 10 },
    ...over,
  };
}
type Raw = ReturnType<typeof request>;
const signed = (text: string) => sign(null, Buffer.from(text, "utf8"), controlPlane.privateKey).toString("base64url");
const common = (raw: Raw, snapshot: { id: string; sha256: string }, now: Date) => ({
  keyId: KEY_ID,
  workspaceId: raw.workspaceId,
  projectId: raw.projectId,
  runId: raw.runId,
  targetOrigin: new URL(raw.target.baseUrl).origin,
  scopeSha256: scopeSha256(raw as never),
  snapshotId: snapshot.id,
  snapshotSha256: snapshot.sha256,
  issuedAt: new Date(now.getTime() - 60_000).toISOString(),
  expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
});
const approvalsFor = (raw: Raw, now: Date): Approval[] =>
  raw.criteria.map((snapshot) => {
    const statement = { approvalVersion: 1 as const, ...common(raw, snapshot, now), approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt };
    return { ...statement, signature: signed(signedStatement(statement)) };
  });

// ---- approved checks, and the signed statement for a set of them -------------------

const reading = (id: string) => ({ path: "/account", locator: { by: "testid" as const, value: id }, valueKind: "number" as const, unit: "plain" as const });
const body = (id: string) => ({
  id,
  snapshotId: JOURNEY.id,
  snapshotSha256: sha256Hex(JOURNEY.content),
  quote: { start: 0, end: JOURNEY.content.length },
  locale: "en-GB",
  timezone: "Europe/London",
  background: [],
  tolerated: [],
  settling: { within: 1, readings: 3 },
  setup: { kind: "fresh-browser" },
  steps: [{ kind: "see", reading: reading("count"), expected: { from: "literal", value: "0" } }],
  observation: reading("balance"),
  expected: { start: 0, end: 3, value: "100" },
});
/** A check of the second format, with the hash of the text this engine renders for it, as an approver would have signed it. */
function two(id: string): BindingV2 {
  const made = BindingV2.parse({ formatVersion: 2, ...body(id), comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" }, confirmations: [], safeguardVersion: 1, drawing: { within: 1 }, templateVersion: 1, interpretationSha256: "0".repeat(64) });
  const rendered = interpretationOf(made, JOURNEY.content);
  assert.ok(rendered.ok);
  return BindingV2.parse({ ...made, interpretationSha256: rendered.sha256 });
}
/** A check of the first format, which this engine knows and does not carry out. */
const one = (id: string) => Binding.parse({ formatVersion: 1, ...body(id) });
function evidenceFor(raw: Raw, bindings: (Binding | BindingV2)[], now: Date, version: 1 | 2 = 2) {
  const sorted = [...bindings].sort((x, y) => (x.id < y.id ? -1 : 1));
  const statement = {
    bindingApprovalVersion: 1 as const,
    ...common(raw, snapshotOf(JOURNEY), now),
    bindingFormatVersion: version,
    bindingCount: sorted.length,
    bindingsSha256: version === 1 ? bindingsSha256(sorted as Binding[]) : bindingsV2Sha256(sorted as BindingV2[]),
    approvedBy: "owner-a@releaseproof.test",
    approvedAt: "2026-11-21T10:00:00Z",
  };
  return { statements: [{ ...statement, signature: signed(signedBindingStatement(statement)) }], bindings };
}

/** A run that may start, and the signed sets for it: both out of the engine's own checks of the signatures. */
function authorised(bindings: (Binding | BindingV2)[] | undefined, over: Record<string, unknown> = {}, baseUrl = NOWHERE, version: 1 | 2 = 2): { run: StartableRun; sets: ApprovedSets } {
  const now = new Date();
  const raw = request(baseUrl, over);
  const run = authoriseForExecution(admitRemoteRun(raw, now, LOCAL), approvalsFor(raw, now), trusted, { expected: { ...EXPECTED, ...(typeof over.runId === "string" ? { runId: over.runId } : {}) }, ledger: memoryLedger(), now });
  return { run, sets: bindings === undefined ? [] : authoriseBindingsOfEitherVersion(run, evidenceFor(raw, bindings, now, version), trusted, now) };
}

// ---- a recording --------------------------------------------------------------------

const STEPS = [
  { tool: "navigate", input: { path: "/account" }, ok: true, summary: "recorded" },
  { tool: "check", input: { assertionId: "A1", target: { source: "page", by: "testid", value: "loyalty-balance" } }, ok: true, summary: "recorded" },
  { tool: "finish", input: { outcome: "completed", reason: "All assertions checked." }, ok: true, summary: "recorded" },
];
/** One planned scenario. Without steps it is recorded as not executed, and no browser is started. */
const recording = (steps: Record<string, unknown[]> = {}): RemoteRecording =>
  RemoteRecording.parse({
    recordingVersion: 1,
    analysis: { featureSummary: "Loyalty points at checkout.", requirements: [{ id: "R1", text: QUOTE, kind: "documented", sourceId: RULES.id, quote: QUOTE, relation: "none", relatedRequirementId: "" }], ambiguities: [], risks: [], supersessions: [], contradictions: [] },
    plan: {
      scenarios: [
        {
          id: "S1",
          title: "Loyalty balance after a first paid order",
          basis: "requirement",
          requirementIds: ["R1"],
          riskIds: [],
          intent: "Read the loyalty balance on the account page.",
          setup: "",
          fixtures: [],
          observations: [],
          status: "runnable",
          blockedReason: "",
          ambiguityIds: [],
          assertions: [{ id: "A1", description: "Loyalty balance after the first paid order", kind: "number_equals", expectedNumber: 160, expectedText: null, expectedFormula: null, unit: "plain", requirementId: "R1", alsoVerifies: [] }],
        },
      ],
    },
    steps,
  });
const out = () => mkdtempSync(path.join(tmpdir(), "rp-approved-run-"));
const written = (dir: string) => ({ result: JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")) as RemoteResult, record: JSON.parse(readFileSync(path.join(dir, "remote-run.json"), "utf8")) as RemoteRun, text: readFileSync(path.join(dir, "result.json"), "utf8") + readFileSync(path.join(dir, "remote-run.json"), "utf8") });

/** What a stand-in for the function that carries a check out says a check came to. */
const record = (binding: Binding | BindingV2, outcome: CheckRecord["outcome"], more: Partial<CheckRecord> = {}): CheckRecord => ({
  bindingId: binding.id,
  bindingSha256: binding.formatVersion === 1 ? bindingSha256(binding as Binding) : bindingV2Sha256(binding as BindingV2),
  outcome,
  ...(outcome === "unverified" ? { reason: "condition-not-met" as const } : {}),
  contradictionSeen: outcome === "failed",
  // The number the check's observation showed: the approved 100 when verified, another when failed, none otherwise.
  ...(outcome === "verified" ? { observedValue: "100" } : outcome === "failed" ? { observedValue: "150" } : {}),
  finalReadings: [],
  stepsDone: 1,
  writesCounted: 0,
  readsGivenUp: 0,
  requestsSeen: 3,
  durationMs: 10,
  ...more,
});
/** A stand-in that answers by the name of the check, and keeps what it was asked. */
function standIn(outcomes: Record<string, CheckRecord["outcome"]>): { standInForCheck: CarryOutOne; asked: Parameters<CarryOutOne>[0][] } {
  const asked: Parameters<CarryOutOne>[0][] = [];
  return { asked, standInForCheck: async (options) => (asked.push(options), record(options.binding, outcomes[options.binding.id] ?? "unverified")) };
}
/** A clock that stands still: a run without executed scenarios then writes the same bytes every time. */
const still = () => Date.parse("2026-12-01T12:00:00Z");

// ---- (a) a run that is given no signed sets is what it was -------------------------

test("a run that is given no signed sets writes exactly what it wrote before this engine could carry approved checks out", async () => {
  // The bytes of both files for this very run, taken from the engine as it was before the change (commit ec178f8).
  const BEFORE = { result: "3961c33eef53bac7d52ae53d8bea601ecaa3ec8f596b9e99a91543c5d1637f84", record: "1990716e3a0b95d8e4c8257894ef048fb16a188f3a45f98e627db935fe68a3b0" };
  const dir = out();
  const run = await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: dir, now: still });
  const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(dir, name))).digest("hex");
  assert.deepEqual({ result: sha("result.json"), record: sha("remote-run.json") }, BEFORE);
  assert.equal("approvedChecks" in run || "erroredBecause" in run, false);
  const { result } = written(dir);
  assert.equal(result.formatVersion, 1);
  assert.equal("approvedChecks" in result, false);

  // And the same run given an empty list of sets: version 2, with an empty block, and every other field the same.
  const withNone = out();
  await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: withNone, now: still, approvedSets: [] });
  const { approvedChecks, formatVersion, ...rest } = written(withNone).result;
  const { formatVersion: _one, ...plain } = result;
  assert.equal(formatVersion, 2);
  assert.deepEqual(approvedChecks, { version: 2, trusted: false, standing: "unverified", sets: [], checks: [], counts: { total: 0, verified: 0, failed: 0, unverified: 0 } });
  assert.deepEqual(rest, plain);
});

// ---- (b) a run that is given signed sets ----------------------------------------------

test("a run that is given signed sets carries each check out, counts them over the sets and writes format version 2, untrusted, with its verdict unchanged", async () => {
  const [a, b, c] = [two("a-verified"), two("b-failed"), two("c-says-nothing")];
  const { run, sets } = authorised([c, a, b]);
  const stood = standIn({ "a-verified": "verified", "b-failed": "failed", "c-says-nothing": "unverified" });
  const dir = out();
  const record = await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets }, stood);
  const { result } = written(dir);
  assert.equal(result.formatVersion, 2);
  assert.equal(result.approvedChecks!.trusted, false);
  assert.equal(result.approvedChecks!.standing, "some-failed");
  assert.deepEqual(result.approvedChecks!.counts, { total: 3, verified: 1, failed: 1, unverified: 1 });
  assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason, check.bindingSha256, check.bindingFormatVersion]), [
    ["a-verified", "verified", undefined, bindingV2Sha256(a), 2],
    ["b-failed", "failed", undefined, bindingV2Sha256(b), 2],
    ["c-says-nothing", "unverified", "condition-not-met", bindingV2Sha256(c), 2],
  ]);
  assert.deepEqual(result.approvedChecks!.sets, [{ snapshotId: JOURNEY.id, snapshotSha256: sha256Hex(JOURNEY.content), bindingsSha256: bindingsV2Sha256([a, b, c]), bindingFormatVersion: 2, bindingCount: 3 }]);
  assert.deepEqual(record.approvedChecks, result.approvedChecks);
  assert.equal(record.verdictsTrusted, false);
  assert.equal(result.verdictsTrusted, false);

  // Each check was handed the run's approved target, the run's id, its own binding and the text its set is for,
  // and a time that cannot pass the run's limit.
  assert.deepEqual(stood.asked.map((asked) => asked.binding.id), ["a-verified", "b-failed", "c-says-nothing"]);
  for (const asked of stood.asked) {
    assert.equal(asked.baseUrl, `${NOWHERE}/`);
    assert.equal(asked.runId, RUN);
    assert.equal(asked.criteria, JOURNEY.content);
    assert.ok(typeof asked.limitMs === "number" && asked.limitMs >= 1 && asked.limitMs <= 10 * 60_000);
    assert.equal("applicationAuthorities" in asked, false);
    assert.equal("browser" in asked || "released" in asked, false, "a run names no browser of its own for a check");
  }

  // The checks stand beside the scenarios: the same run without them says the same of everything else.
  const plain = out();
  await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: plain, now: still });
  const { approvedChecks: _carried, formatVersion: _two, ...rest } = result;
  const { formatVersion: _one, ...without } = written(plain).result;
  assert.deepEqual(rest, without);
  assert.equal(result.verdict, "unverified");
});

test("every approved check verified is not a pass, and what a run is told about authorities is handed on as it is", async () => {
  const [a, b] = [two("a"), two("b")];
  const { run, sets } = authorised([a, b]);
  const stood = standIn({ a: "verified", b: "verified" });
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, approvedSets: sets, applicationAuthorities: "an authority" }, stood);
  const { result, text } = written(dir);
  assert.equal(result.approvedChecks!.standing, "all-verified");
  assert.equal(result.approvedChecks!.trusted, false);
  assert.notEqual(result.verdict, "passed");
  assert.equal(result.verdictsTrusted, false);
  assert.equal(result.coverage.requirements.verified, 0);
  assert.doesNotMatch(text, /"(trusted|verdictsTrusted)":\s*true/);
  assert.deepEqual(stood.asked.map((asked) => asked.applicationAuthorities), ["an authority", "an authority"]);
});

// ---- (c) the time limit ---------------------------------------------------------------

test("a check that is not started because the run reached its time limit is not carried out, and the run says it ended early", async () => {
  const [a, b, c] = [two("a"), two("b"), two("c")];
  const { run, sets } = authorised([a, b, c], { limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 1 } });
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const asked: Parameters<CarryOutOne>[0][] = [];
  // The first check takes fifty seconds of the run's minute, and the second the rest.
  const standInForCheck: CarryOutOne = async (options) => {
    asked.push(options);
    clock += 50_000;
    return record(options.binding, "verified");
  };
  const dir = out();
  const made = await runRemote({ run, recording: recording(), outDir: dir, now: () => clock, approvedSets: sets }, { standInForCheck });
  assert.deepEqual(asked.map((options) => options.binding.id), ["a", "b"]);
  // No check is given longer than what is left of the run.
  assert.ok(asked[0]!.limitMs! <= 60_000);
  assert.equal(asked[1]!.limitMs, 10_000);
  const { result } = written(dir);
  assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason]), [["a", "verified", undefined], ["b", "verified", undefined], ["c", "unverified", "not-carried-out"]]);
  assert.equal(result.approvedChecks!.standing, "unverified");
  assert.deepEqual(made.endedEarly, { reason: "The run reached its limit of 1 minute." });
  assert.deepEqual(result.endedEarly, { reason: "The run reached its limit of 1 minute." });
  assert.equal(result.verdictBasis.reason, "The run reached its limit of 1 minute. Not everything planned or approved was carried out.");
  // The limit is no error: the run says what it found.
  assert.equal(result.verdict, "unverified");
  assert.equal("erroredBecause" in made, false);
});

test("a run whose last check ends just as the time limit is reached did carry everything out, and does not say it ended early", async () => {
  const { run, sets } = authorised([two("a")], { limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 1 } });
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const dir = out();
  // The one check takes the whole minute. (One that the limit cut short says so itself: that is the runner's.)
  const made = await runRemote({ run, recording: recording(), outDir: dir, now: () => clock, approvedSets: sets }, { standInForCheck: async (options) => ((clock += 60_000), record(options.binding, "verified")) });
  const { result } = written(dir);
  assert.deepEqual(result.approvedChecks!.counts, { total: 1, verified: 1, failed: 0, unverified: 0 });
  assert.equal("endedEarly" in made || "endedEarly" in result, false);
  assert.doesNotMatch(result.verdictBasis.reason, /limit|Not everything planned or approved/);
});

test("a run whose time was already used up by its scenarios starts no check", async () => {
  const { run, sets } = authorised([two("a")], { limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 1 } });
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const stood = standIn({ a: "verified" });
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, now: () => (clock += 40_000), approvedSets: sets }, stood);
  assert.equal(stood.asked.length, 0);
  const { result } = written(dir);
  assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.outcome, check.reason]), [["unverified", "not-carried-out"]]);
  assert.match(result.endedEarly!.reason, /limit of 1 minute/);
});

// ---- (d) approved checks that cannot be carried out or counted: an errored result ----

const SECRET = "SECRET-7c1f at /home/worker/.keys/run.pem: <b>page said: total 149</b>";
/** `kept`: what the checks that were carried out to their end before the error came to, by name. Every other check was not carried out. */
const erroredAsNotCarriedOut = (dir: string, ids: string[], observed = "unverified", kept: Record<string, "verified" | "failed"> = {}) => {
  assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith(".json")).sort(), ["remote-run.json", "result.json"]);
  const { result, record, text } = written(dir);
  assert.equal(result.verdict, "errored");
  assert.equal(result.formatVersion, 2);
  assert.equal(result.verdictBasis.observed, observed);
  assert.ok(result.verdictBasis.reason.startsWith(`${ERRORED_REASONS.notCarriedOut} The comparisons alone: `));
  assert.equal(result.verdictBasis.notTrustedBecause, ERRORED_REASONS.observedNotTaken);
  assert.equal(result.executionStatus === "ended early" || result.executionStatus === "nothing executed", true);
  assert.deepEqual(result.endedEarly, { reason: ERRORED_REASONS.notCarriedOut });
  assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason, check.contradictionSeen]), ids.map((id) => (kept[id] ? [id, kept[id], undefined, kept[id] === "failed"] : [id, "unverified", "not-carried-out", false])));
  assert.equal(result.approvedChecks!.standing, Object.values(kept).includes("failed") ? "some-failed" : "unverified");
  assert.equal(result.approvedChecks!.trusted, false);
  // Nothing in an errored result reads as a pass.
  assert.equal(result.coverage.requirements.verified, 0);
  assert.equal(result.verdict !== result.verdictBasis.observed, "notTrustedBecause" in result.verdictBasis);
  assert.equal(record.erroredBecause, "approved-checks-not-carried-out");
  assert.equal(result.erroredBecause, "approved-checks-not-carried-out");
  assert.deepEqual(record.approvedChecks, result.approvedChecks);
  assert.equal(result.verdictsTrusted, false);
  // Each part is long enough that a hash or a time in the files cannot hold it by chance.
  for (const part of ["SECRET", "SECRET-7c1f", "run.pem", "/home/worker", "page said", "total 149"]) assert.equal(text.includes(part), false, `"${part}" is in what the run wrote`);
  return { result, record };
};

test("when what carries a check out throws, the run still writes both files: errored, in fixed words, with what the checks before it came to kept, the one that threw and every one after it not carried out, and no word of what was thrown", async () => {
  const [a, b, c] = [two("a"), two("b"), two("c")];
  // The first check is carried out to its end, the second throws, the third is never started.
  for (const first of ["verified", "failed"] as const) {
    const { run, sets } = authorised([a, b, c]);
    const asked: string[] = [];
    const standInForCheck: CarryOutOne = async (options) => {
      asked.push(options.binding.id);
      if (asked.length === 2) throw new Error(SECRET);
      return record(options.binding, first);
    };
    const dir = out();
    const made = await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets }, { standInForCheck });
    const { result } = erroredAsNotCarriedOut(dir, ["a", "b", "c"], "unverified", { a: first });
    assert.deepEqual(asked, ["a", "b"], "a check was started after one had thrown");
    assert.equal(made.erroredBecause, "approved-checks-not-carried-out");
    assert.deepEqual(result.approvedChecks!.counts, { total: 3, verified: first === "verified" ? 1 : 0, failed: first === "failed" ? 1 : 0, unverified: 2 });
    assert.equal(result.approvedChecks!.checks[0]!.bindingSha256, bindingV2Sha256(a));
  }
  // The first check throws: nothing was carried out, whatever is thrown and however (something that is no error,
  // something whose message throws on being read, something thrown before any promise is made).
  const throwing: CarryOutOne[] = [
    async () => { throw new Error(SECRET); },
    async () => { throw SECRET; },
    async () => { throw null; },
    async () => { throw { get message(): string { throw new Error(SECRET); } }; },
    () => { throw new Error(SECRET); },
  ];
  for (const standInForCheck of throwing) {
    const again = out();
    const next = authorised([a, b, c]);
    await runRemote({ run: next.run, recording: recording(), outDir: again, now: still, approvedSets: next.sets }, { standInForCheck });
    erroredAsNotCarriedOut(again, ["a", "b", "c"]);
  }
  // A throw after a record the counting refuses: the pile is refused whole, and nothing of it is reported.
  const { run, sets } = authorised([a, b, c]);
  let calls = 0;
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets }, { standInForCheck: async () => { if (++calls === 2) throw new Error(SECRET); return record(two("nobody-approved-this"), "verified"); } });
  erroredAsNotCarriedOut(dir, ["a", "b", "c"]);
});

test("when what was recorded cannot be counted, each record is counted by itself: one that stands keeps what its check came to, one that does not is left out, and the run is errored", async () => {
  const [a, b] = [two("a"), two("b")];
  const stranger = two("nobody-approved-this");
  const odd: ((binding: Binding | BindingV2) => unknown)[] = [
    // A record for a check that is in no signed set.
    () => record(stranger, "verified"),
    // An outcome nobody knows, a reason of free text, a failure that saw no contradiction.
    (binding) => ({ ...record(binding, "verified"), outcome: "passed" }),
    (binding) => ({ ...record(binding, "unverified"), reason: SECRET }),
    (binding) => ({ ...record(binding, "failed"), contradictionSeen: false }),
    // A record that is no record.
    () => null,
    () => SECRET,
    () => ({ bindingId: SECRET, bindingSha256: SECRET, outcome: "verified", trusted: true, verdictsTrusted: true }),
  ];
  for (const answer of odd) {
    // Every record is odd: none is counted, and nothing a record claimed is reported.
    const all = authorised([a, b]);
    const dir = out();
    await runRemote({ run: all.run, recording: recording(), outDir: dir, now: still, approvedSets: all.sets }, { standInForCheck: (async (options: Parameters<CarryOutOne>[0]) => answer(options.binding)) as CarryOutOne });
    assert.deepEqual(erroredAsNotCarriedOut(dir, ["a", "b"]).result.approvedChecks!.counts, { total: 2, verified: 0, failed: 0, unverified: 2 });

    // One record is sound and one is odd, in either sequence: the sound one stands, a real failure too, and
    // only the check of the odd one is left without a record.
    for (const sound of ["failed", "verified"] as const) {
      for (const oddOne of ["a", "b"]) {
        const mixed = authorised([a, b]);
        const mixedDir = out();
        await runRemote({ run: mixed.run, recording: recording(), outDir: mixedDir, now: still, approvedSets: mixed.sets }, { standInForCheck: (async (options: Parameters<CarryOutOne>[0]) => (options.binding.id === oddOne ? answer(options.binding) : record(options.binding, sound))) as CarryOutOne });
        const kept = oddOne === "a" ? "b" : "a";
        const { result } = erroredAsNotCarriedOut(mixedDir, ["a", "b"], "unverified", { [kept]: sound });
        assert.deepEqual(result.approvedChecks!.counts, { total: 2, verified: sound === "verified" ? 1 : 0, failed: sound === "failed" ? 1 : 0, unverified: 1 });
      }
    }
  }
  // Two records for one check, one verified and one failed, in either sequence: which is the check's cannot be
  // known, so neither stands, and no record that says verified puts out one that says failed. A sound record of
  // another check still stands.
  const c = two("c");
  for (const sequence of [["verified", "failed"], ["failed", "verified"]] as const) {
    const twice = authorised([a, b, c]);
    const dir = out();
    let calls = 0;
    await runRemote({ run: twice.run, recording: recording(), outDir: dir, now: still, approvedSets: twice.sets }, { standInForCheck: async (options) => (options.binding.id === "c" ? record(c, "failed") : record(a, sequence[calls++]!)) });
    erroredAsNotCarriedOut(dir, ["a", "b", "c"], "unverified", { c: "failed" });
  }
});

test("where the checks are carried out, a set is asked again whether it is this run's: one that is not ends the carrying out, and what was recorded before it is counted", async () => {
  const { run, sets } = authorised([two("a")]);
  const set = sets[0]!;
  const of = { run, snapshots: run.snapshots, baseUrl: `${NOWHERE}/`, runId: RUN, now: still, deadline: still() + 60_000 };
  // (A run refuses each of these before it starts, below. This is the second hold, where the checks are carried out.)
  // A set that is not the run's: nothing of it is carried out, and the run ends in error.
  const first = standIn({ a: "failed" });
  const alone = await carryOutApprovedChecks({ ...of, sets: [{ ...set }], carryOut: first.standInForCheck });
  assert.equal(first.asked.length, 0);
  assert.equal(alone.erroredBecause, "approved-checks-not-carried-out");
  assert.deepEqual(alone.approvedChecks!.checks.map((check) => [check.outcome, check.reason]), [["unverified", "not-carried-out"]]);
  // After a set that is: what that set's check came to is kept, a failure too, and nothing more is carried out.
  const other = { ...set, snapshotId: RULES.id, bindings: [], bindingsSha256: bindingsV2Sha256([]) };
  const second = standIn({ a: "failed" });
  const after = await carryOutApprovedChecks({ ...of, sets: [set, other], carryOut: second.standInForCheck });
  assert.equal(second.asked.length, 1);
  assert.equal(after.erroredBecause, "approved-checks-not-carried-out");
  assert.deepEqual(after.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome]), [["a", "failed"]]);
  // Sets that cannot be counted together give nothing to report.
  for (const given of [[set, structuredClone(set)], [set, set]] as ApprovedSets[]) {
    const stood = standIn({ a: "verified" });
    assert.deepEqual(await carryOutApprovedChecks({ ...of, sets: given, carryOut: stood.standInForCheck }), { erroredBecause: "approved-checks-not-reported", reachedLimit: false });
  }
});

test("a list of sets that holds more checks than a result can carry is refused before the run starts, so that of a list a run accepts something can always be reported", () => {
  // Three snapshots, 200 checks each, each set authorised by itself: more than one call hands over, and more than a result carries.
  const text = JOURNEY.content;
  const parts = ["part-1", "part-2", "part-3"].map((id) => snapshotOf({ id, content: text }));
  const now = new Date();
  const raw = request(NOWHERE, { criteria: parts });
  const run = authoriseForExecution(admitRemoteRun(raw, now, LOCAL), approvalsFor(raw, now), trusted, { expected: EXPECTED, ledger: memoryLedger(), now });
  const sets = parts.flatMap((part, at) => {
    const bindings = Array.from({ length: 200 }, (_, index) => Binding.parse({ formatVersion: 1, ...body(`check-${at}-${String(index).padStart(3, "0")}`), snapshotId: part.id }));
    const statement = { bindingApprovalVersion: 1 as const, ...common(raw, part, now), bindingFormatVersion: 1, bindingCount: 200, bindingsSha256: bindingsSha256(bindings), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z" };
    return authoriseBindingsOfEitherVersion(run, { statements: [{ ...statement, signature: signed(signedBindingStatement(statement)) }], bindings }, trusted, now);
  });
  assert.equal(sets.length, 3);
  assert.equal(sets.every((set) => isSignedSetFor(set, run)), true);
  assert.equal("sets" in heldSets(sets.slice(0, 2), run), true, "400 checks can be reported");
  assert.deepEqual(heldSets(sets, run), { refused: ["the sets of approved checks handed to the run cannot be read or counted together"] });
});

/** A stand-in application: one page that shows a loyalty balance, as the scenarios of these runs read it. */
async function app(balance: string, hits: string[] = []): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "text/html");
    response.end(`<html><body><p>Loyalty balance <span data-testid="loyalty-balance">${balance}</span></p></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}

test("an errored run does not hide what its scenarios found: a mismatch stays observed as failed, with the requirement's own status, beside the errored verdict", async () => {
  const { baseUrl, server } = await app("60");
  try {
    const { run, sets } = authorised([two("a")], {}, baseUrl);
    const dir = out();
    await runRemote({ run, recording: recording({ S1: STEPS }), outDir: dir, approvedSets: sets }, { standInForCheck: async () => { throw new Error(SECRET); } });
    const { result } = erroredAsNotCarriedOut(dir, ["a"], "failed");
    assert.equal(result.verdictBasis.reason, `${ERRORED_REASONS.notCarriedOut} The comparisons alone: At least one comparison did not match.`);
    assert.equal(result.requirements[0]!.status, "failed");
    assert.deepEqual([result.requirements[0]!.expected, result.requirements[0]!.observed], ["160", "60"]);
    assert.deepEqual(result.coverage.scenarios, { planned: 1, executed: 1, notExecuted: 0 });
    assert.equal(result.coverage.requirements.failed, 1);
    assert.equal(result.executionStatus, "ended early");
  } finally {
    server.close();
  }
});

// ---- (e) only sets that came out of the check of the signed statements, for this run ----

test("a set that did not come out of the check of the signed statements for this run is refused before the run starts", async () => {
  const { run, sets } = authorised([two("a")]);
  const other = authorised([two("a")], { runId: "a0000000-0000-4000-8000-000000000432" });
  const moreTime = authorised([two("a")], { limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 11 } });
  const set = sets[0]!;
  assert.equal(isSignedSetFor(set, run), true);
  // Asked of the run itself, the very object that may start: its request alone, or a copy of the run, is not it.
  assert.equal(isSignedSetFor(set, { request: run.request }), false);
  assert.equal(isSignedSetFor(set, structuredClone(run)), false);
  // A set whose statement verified with a key the caller brought for the purpose: signed, for this run, and not
  // under a key the run was authorised with. So is one under the control plane's own key id with another key.
  const mine = generateKeyPairSync("ed25519");
  const signedByMe = (keyId: string) => {
    const evidence = evidenceFor(request(NOWHERE), [two("a")], new Date());
    const { signature: _signature, ...statement } = { ...evidence.statements[0]!, keyId };
    return { statements: [{ ...statement, signature: sign(null, Buffer.from(signedBindingStatement(statement), "utf8"), mine.privateKey).toString("base64url") }], bindings: evidence.bindings };
  };
  const ownKey = authoriseBindingsOfEitherVersion(run, signedByMe("mine"), new Map([["mine", mine.publicKey]]), new Date());
  const sameName = authoriseBindingsOfEitherVersion(run, signedByMe(KEY_ID), new Map([[KEY_ID, mine.publicKey]]), new Date());
  assert.equal(isSignedSetFor(ownKey[0], run) || isSignedSetFor(sameName[0], run), false);
  // And a key put into the caller's own map after the run was authorised is not one the run was authorised with.
  const grown = new Map(trusted);
  const late = authoriseForExecution(admitRemoteRun(request(NOWHERE), new Date(), LOCAL), approvalsFor(request(NOWHERE), new Date()), grown, { expected: EXPECTED, ledger: memoryLedger() });
  grown.set("mine", mine.publicKey);
  assert.equal(isSignedSetFor(authoriseBindingsOfEitherVersion(late, signedByMe("mine"), grown, new Date())[0], late), false);
  const handBuilt: unknown[] = [
    // A copy, field for field; a copy of every field; the set as JSON gives it back.
    [{ ...set }],
    [structuredClone(set)],
    [JSON.parse(JSON.stringify(set))],
    // The real set, and one beside it that is not.
    [set, { ...set, snapshotId: RULES.id }],
    // A set that was authorised, for another run, or for this run with other limits.
    other.sets,
    moreTime.sets,
    // A set that was signed for this run, with a key this run was not authorised with.
    ownKey,
    sameName,
    // The run's own set twice: each is the very object, and together they are no sets. Nothing is carried out twice.
    [set, set],
    // A list that cannot be read.
    new Proxy([set], { get: () => { throw new Error(SECRET); } }),
    // Not sets, and not a list.
    [null],
    ["all-verified"],
    set,
    "all-verified",
    null,
    { length: 1, 0: set },
  ];
  for (const approvedSets of handBuilt) {
    const stood = standIn({ a: "verified" });
    const dir = out();
    await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, approvedSets: approvedSets as ApprovedSets }, stood), (error: unknown) => error instanceof RemoteRequestRefused && /approved checks/.test(error.message) && !error.message.includes("SECRET"));
    assert.equal(stood.asked.length, 0);
    assert.deepEqual(readdirSync(dir), [], "a refused run wrote something");
  }
  const held = heldSets(sets, run);
  assert.ok("sets" in held && held.sets !== sets && Object.isFrozen(held.sets) && held.sets[0] === set);
  assert.equal("refused" in heldSets(other.sets, run), true);
  // What was authorised cannot be changed afterwards: a set is frozen all the way down.
  assert.throws(() => ((set.bindings[0] as { id: string }).id = "another"), TypeError);
  assert.throws(() => (set.bindings as unknown[]).push(two("b")), TypeError);
  assert.throws(() => ((set as { bindingsSha256: string }).bindingsSha256 = "0".repeat(64)), TypeError);
  // And the run itself starts with the sets that are its own.
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, approvedSets: sets }, standIn({ a: "verified" }));
  assert.equal(written(dir).result.formatVersion, 2);
});

test("what a run carries out is the list as it was when the run began: a set put into the caller's list afterwards, or a place that answers differently the second time, is never carried out", async () => {
  const forged = (set: ApprovedSets[number]) => {
    const binding = { ...two("handbuilt") };
    return { ...set, bindings: [binding], bindingsSha256: bindingsV2Sha256([binding as BindingV2]) };
  };
  // The caller's own list, changed while the run is under way (here from the run's clock, which the caller gives).
  {
    const { run, sets } = authorised([two("a")]);
    const list = [...sets];
    const stood = standIn({ a: "verified", handbuilt: "verified" });
    const dir = out();
    let asked = 0;
    const now = () => (++asked === 2 ? ((list[0] = forged(sets[0]!) as ApprovedSets[number]), still()) : still());
    await runRemote({ run, recording: recording(), outDir: dir, now, approvedSets: list }, stood);
    assert.notEqual(list[0], sets[0], "the caller's list was changed during the run");
    assert.deepEqual(stood.asked.map((options) => options.binding.id), ["a"]);
    assert.deepEqual(written(dir).result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome]), [["a", "verified"]]);
  }
  // A place in the list that gives the real set when first read and another afterwards.
  {
    const { run, sets } = authorised([two("a")]);
    let reads = 0;
    const list: ApprovedSets[number][] = [];
    Object.defineProperty(list, 0, { enumerable: true, configurable: true, get: () => (reads++ === 0 ? sets[0]! : forged(sets[0]!)) });
    const stood = standIn({ a: "verified", handbuilt: "verified" });
    const dir = out();
    await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: list }, stood);
    assert.equal(reads, 1, "the place was read more than once");
    assert.deepEqual(stood.asked.map((options) => options.binding.id), ["a"]);
    assert.deepEqual(written(dir).result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome]), [["a", "verified"]]);
    assert.doesNotMatch(written(dir).text, /handbuilt/);
  }
  // And one that gives the other set first: refused before the run starts.
  {
    const { run, sets } = authorised([two("a")]);
    let reads = 0;
    const list: ApprovedSets[number][] = [];
    Object.defineProperty(list, 0, { enumerable: true, configurable: true, get: () => (reads++ === 0 ? forged(sets[0]!) : sets[0]!) });
    const stood = standIn({ a: "verified", handbuilt: "verified" });
    await assert.rejects(runRemote({ run, recording: recording(), outDir: out(), now: still, approvedSets: list }, stood), RemoteRequestRefused);
    assert.equal(stood.asked.length, 0);
  }
});

// ---- no other browser: where the one for approved checks cannot be had ------------------

test("where the browser for approved checks cannot be had, a run's checks say so, nothing of theirs reaches the application, and the run is not errored", async () => {
  const hits: string[] = [];
  const { baseUrl, server } = await app("160", hits);
  // The engine makes that browser's own corner of the machine with a program it finds by the search path. With a
  // search path that holds nothing, it cannot: on any machine, this one and the one the tests run on alike.
  const searchPath = process.env.PATH;
  process.env.PATH = mkdtempSync(path.join(tmpdir(), "rp-nothing-here-"));
  try {
    const { run, sets } = authorised([two("a"), two("b")], {}, baseUrl);
    const dir = out();
    // No stand-in: this is what a run does.
    const made = await runRemote({ run, recording: recording(), outDir: dir, approvedSets: sets });
    const { result } = written(dir);
    assert.equal(result.formatVersion, 2);
    assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason, check.contradictionSeen]), [["a", "unverified", "browser-not-had", false], ["b", "unverified", "browser-not-had", false]]);
    assert.deepEqual(hits, [], "the application was asked something");
    assert.notEqual(result.verdict, "errored");
    assert.equal(result.verdict, "unverified");
    assert.equal("erroredBecause" in result || "erroredBecause" in made || "endedEarly" in result, false);
  } finally {
    process.env.PATH = searchPath;
    server.close();
  }
});

// ---- both files, or neither ---------------------------------------------------------------

test("if what a run found cannot be written, neither file is left behind, and what is said names no place on the machine", async () => {
  for (const inTheWay of ["result.json", "remote-run.json", ".result.json.unfinished"]) {
    const { run, sets } = authorised([two("a")]);
    const dir = out();
    // Something that is no file stands where one of the two is to be written.
    mkdirSync(path.join(dir, inTheWay));
    writeFileSync(path.join(dir, inTheWay, "kept"), "");
    await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets }, standIn({ a: "verified" })), (error: unknown) => {
      assert.ok(error instanceof RemoteRunNotWritten);
      assert.equal(error.message, "The run's record and result could not be written to the output directory. Neither file was left there.");
      assert.equal(error.message.includes(dir) || error.message.includes(tmpdir()), false);
      return true;
    });
    assert.deepEqual(readdirSync(dir), [inTheWay], "something of the run was left behind");
  }
  // And a run that can write leaves exactly its two files. (It was not told to sign its result: one that is
  // leaves two more, and remote-run-signed.test.ts holds those.)
  const { run } = authorised(undefined);
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, now: still });
  assert.deepEqual(readdirSync(dir).sort(), ["remote-run.json", "result.json"]);
});

// ---- (f) the first format is never carried out ---------------------------------------

test("a binding of the first format is never carried out: the run's own function says so of it, and asks nothing of the application", async () => {
  const hits: string[] = [];
  const { baseUrl, server } = await app("160", hits);
  try {
    const old = one("old-check");
    const { run, sets } = authorised([old], {}, baseUrl, 1);
    const dir = out();
    // No stand-in: this is what a run does. It needs no browser, because nothing of the first format is carried out.
    await runRemote({ run, recording: recording(), outDir: dir, approvedSets: sets });
    const { result } = written(dir);
    assert.equal(result.formatVersion, 2);
    assert.deepEqual(result.approvedChecks!.checks, [{ snapshotId: JOURNEY.id, bindingId: "old-check", bindingSha256: bindingSha256(old), bindingFormatVersion: 1, outcome: "unverified", reason: "version-1-not-carried-out", contradictionSeen: false }]);
    assert.equal(result.approvedChecks!.standing, "unverified");
    assert.deepEqual(hits, [], "the application was asked something");
    assert.notEqual(result.verdict, "errored");

    // And nothing can say otherwise of one: a record that it was verified is refused by the counting, whole.
    const next = authorised([old], {}, baseUrl, 1);
    const claimed = out();
    await runRemote({ run: next.run, recording: recording(), outDir: claimed, approvedSets: next.sets }, { standInForCheck: async (options) => record(options.binding, "verified") });
    const stated = written(claimed).result;
    assert.equal(stated.verdict, "errored");
    assert.deepEqual(stated.approvedChecks!.checks.map((check) => [check.outcome, check.reason]), [["unverified", "not-carried-out"]]);
  } finally {
    server.close();
  }
});

// ---- (g) a set whose snapshot the run does not hold ------------------------------------

test("the checks of a set whose criteria snapshot the run does not hold, by id and by hash, are not carried out", async () => {
  const [a, b] = [two("a"), two("b")];
  const { run, sets } = authorised([a, b]);
  const of = { sets, run, baseUrl: `${NOWHERE}/`, runId: RUN, now: still, deadline: still() + 60_000 };
  const held = { id: JOURNEY.id, sha256: sha256Hex(JOURNEY.content), content: JOURNEY.content };
  // (A run cannot be handed such a set: a set stands only for a run whose criteria it was checked against. The
  // rule is held here all the same, where the checks are carried out.)
  for (const snapshots of [[], [{ ...held, id: "journey-r2" }], [{ ...held, sha256: "0".repeat(64) }], [snapshotOf(RULES)]]) {
    const stood = standIn({ a: "verified", b: "verified" });
    const outcome = await carryOutApprovedChecks({ ...of, snapshots, carryOut: stood.standInForCheck });
    assert.equal(stood.asked.length, 0);
    assert.deepEqual(outcome.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason]), [["a", "unverified", "not-carried-out"], ["b", "unverified", "not-carried-out"]]);
    assert.deepEqual([outcome.erroredBecause, outcome.reachedLimit], [undefined, false]);
  }
  const stood = standIn({ a: "verified", b: "verified" });
  const outcome = await carryOutApprovedChecks({ ...of, snapshots: run.snapshots, carryOut: stood.standInForCheck });
  assert.equal(stood.asked.length, 2);
  assert.equal(outcome.approvedChecks!.standing, "all-verified");
});

// ---- (h) never passed, never trusted ---------------------------------------------------

test("whatever is said of a check, no result of a run with approved checks is passed, and nothing in it says it is trusted", async () => {
  const [a, b] = [two("a"), two("b")];
  const answers: ((binding: Binding | BindingV2) => unknown)[] = [
    (binding) => record(binding, "verified"),
    (binding) => record(binding, "failed"),
    (binding) => record(binding, "unverified"),
    (binding) => ({ ...record(binding, "verified"), trusted: true, verdictsTrusted: true, verdict: "passed", standing: "all-verified" }),
    (binding) => ({ ...record(binding, "verified"), outcome: "passed" }),
    () => ({ version: 2, trusted: true, standing: "all-verified", sets: [], checks: [], counts: { total: 0, verified: 0, failed: 0, unverified: 0 } }),
    () => true,
    () => undefined,
  ];
  for (const answer of answers) {
    const { run, sets } = authorised([a, b]);
    const dir = out();
    const made = await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets }, { standInForCheck: (async (options: Parameters<CarryOutOne>[0]) => answer(options.binding)) as CarryOutOne });
    const { result, record, text } = written(dir);
    assert.notEqual(result.verdict, "passed");
    assert.notEqual(result.verdictBasis.observed, "passed");
    assert.equal(result.verdictsTrusted, false);
    assert.equal(made.verdictsTrusted, false);
    assert.equal(record.verdictsTrusted, false);
    assert.equal(result.approvedChecks!.trusted, false);
    assert.equal(result.coverage.requirements.verified, 0);
    assert.doesNotMatch(text, /"(trusted|verdictsTrusted)":\s*true|"passed"/);
    // A check is said to be verified or failed only where the engine's own counting took the record for it.
    if (result.verdict === "errored") assert.deepEqual(result.approvedChecks!.counts, { total: 2, verified: 0, failed: 0, unverified: 2 });
  }
});

// ---- the command -----------------------------------------------------------------------

test("the command hands a run its signed statements of approved checks, refuses the run before it is claimed when one does not stand, and prints only counts", async () => {
  const dir = out();
  const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "" };
  const now = new Date();
  const raw = request(NOWHERE);
  const file = (name: string, value: unknown) => (writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value)), path.join(dir, name));
  const ledger = mkdtempSync(path.join(tmpdir(), "rp-ledger-"));
  // Of the first format: known, signed, and never carried out, so that this needs no browser.
  const evidence = evidenceFor(raw, [one("old-check")], now, 1);
  const args = (outDir: string, checks?: string) => [
    "--import", "tsx", cli, "run-remote", file("request.json", raw),
    "--approvals", file("approvals.json", approvalsFor(raw, now)),
    "--authority-keys", file("keys.json", { keys: [{ keyId: KEY_ID, publicKeyPem: controlPlane.publicKey.export({ type: "spki", format: "pem" }).toString() }] }),
    "--expect-run", RUN, "--expect-workspace", WORKSPACE, "--expect-project", PROJECT,
    "--ledger", ledger, "--recording", file("recording.json", recording()), "--out", outDir, "--allow-local-target",
    ...(checks === undefined ? [] : ["--approved-checks", checks]),
  ];
  const exec = (argv: string[]) =>
    promisify(execFile)(process.execPath, argv, { env, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (done) => ({ code: 0, text: done.stdout + done.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );

  // A statement whose signature does not verify, one signed by a key nobody trusts for it, a file that is not
  // statements, and a file that cannot be read: each refuses the run, and none claims it.
  const forged = { ...evidence, statements: [{ ...evidence.statements[0]!, approvedBy: "someone-else@releaseproof.test" }] };
  const refusals: [string, RegExp][] = [
    [file("forged.json", forged), /signature that does not verify/],
    [file("more.json", { ...evidence, bindings: [...evidence.bindings, one("another")] }), /covers 1 binding, and 2 were presented/],
    [file("list.json", []), /not a list of statements and a list of bindings/],
    // A key nobody knows, named by whoever wrote the file: what is printed of the name is plain and short.
    [file("odd-statement.json", { ...evidence, statements: [{ ...evidence.statements[0]!, ["SECRET page said 149\nVerdict: passed. " + "x".repeat(300)]: 1 }] }), /binding statement 1 is malformed:  holds a key that is not known \(SECRET\?page\?said\?149\?Verdict\?\?passed\.\?x{1,5}\)$/m],
    [file("odd-binding.json", { ...evidence, bindings: [{ ...evidence.bindings[0]!, ["SECRET page said 149\nVerdict: passed."]: 1 }] }), /binding 1 is malformed:  holds a key that is not known$/m],
    [file("null.json", "null"), /holds no statements/],
    [file("broken.json", "{"), /could not be read as JSON/],
    [path.join(dir, "missing.json"), /could not be read as JSON/],
  ];
  for (const [index, [checks, said]] of refusals.entries()) {
    const refused = await exec(args(path.join(dir, `refused-${index}`), checks));
    assert.equal(refused.code, 2, refused.text);
    assert.match(refused.text, said);
    assert.doesNotMatch(refused.text, /page said|^Verdict|x{41}|SECRET page/m);
    assert.ok(!existsSync(path.join(dir, `refused-${index}`, "result.json")) && !existsSync(path.join(dir, `refused-${index}`, "remote-run.json")));
  }
  assert.deepEqual(readdirSync(ledger), [], "a refused run was claimed");

  const done = await exec(args(path.join(dir, "out-1"), file("checks.json", evidence)));
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /^Approved checks, counted over the signed sets: 1\. An observation, not trusted as a verdict\.$/m);
  assert.match(done.text, /^ {2}approved checks verified {4}0$/m);
  assert.match(done.text, /^ {2}approved checks failed {6}0$/m);
  assert.match(done.text, /^ {2}approved checks unverified {2}1$/m);
  assert.match(done.text, /^Verdict: unverified\./m);
  assert.doesNotMatch(done.text, /old-check|journey|value shown/, "what is printed names a check or repeats approved text");
  const { result } = written(path.join(dir, "out-1"));
  assert.equal(result.formatVersion, 2);
  assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.outcome, check.reason]), [["old-check", "unverified", "version-1-not-carried-out"]]);

  // The run started once: the same statements do not start it again.
  const again = await exec(args(path.join(dir, "out-2"), file("checks.json", evidence)));
  assert.equal(again.code, 2, again.text);
  assert.match(again.text, /already been started once/);
});

// ---- who may stand in for what carries a check out --------------------------------------

test("only the engine's tests stand in for what carries a check out: every call of runRemote in the source has one argument, and nothing there writes a trusted result", () => {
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
  const without = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const lines = (file: string, of: RegExp) => without(file).split("\n").map((line) => line.trim()).filter((line) => of.test(line));
  const runner = path.join(src, "remote", "run.ts");
  const carrying = path.join(src, "remote", "approved-run.ts");
  // The second argument of `runRemote`, by every name it has: in the run itself and nowhere else.
  const hooks = /forTestsOnly|RemoteRunTestHooks|standInForCheck/;
  assert.deepEqual(files.filter((file) => hooks.test(without(file))).map((file) => path.relative(src, file)), [path.join("remote", "run.ts")]);
  assert.deepEqual(lines(runner, hooks), [
    "export type RemoteRunTestHooks = { standInForCheck?: CarryOutOne };",
    "export async function runRemote(options: RemoteRunOptions, forTestsOnly?: RemoteRunTestHooks): Promise<RemoteRun> {",
    ": await carryOutApprovedChecks({ sets: approvedSets, run: options.run, snapshots, baseUrl, runId: request.runId, now, deadline, applicationAuthorities: options.applicationAuthorities, carryOut: forTestsOnly?.standInForCheck });",
  ]);
  // `runRemote` is named in three lines of the source and no more: where it is written, where the command takes
  // it in, and where the command calls it, with its options and nothing after them. Every line that so much as
  // names it is held here, so that it cannot be handed on under another name and called with a second argument.
  const namings = files.flatMap((file) => lines(file, /\brunRemote\b/).map((line) => [path.relative(src, file), line])).sort((x, y) => (x[0]! < y[0]! ? -1 : x[0]! > y[0]! ? 1 : 0));
  assert.deepEqual(namings, [
    ["cli.ts", 'import { loadRemoteRecording, RemoteRunNotWritten, runRemote, unsupported } from "./remote/run.ts";'],
    // (Since stage E2 of docs/design/RESULT-ENVELOPE.md the call also hands on whether the run signs its result,
    // and still nothing after its options.)
    ["cli.ts", "const run = await runRemote({ run: startable, recording, manifest: targetManifest, outDir: values.out!, ...(approvedSets === undefined ? {} : { approvedSets }), ...(signResult ? { signResult } : {}) });"],
    [path.join("remote", "run.ts"), "export async function runRemote(options: RemoteRunOptions, forTestsOnly?: RemoteRunTestHooks): Promise<RemoteRun> {"],
  ]);
  // Outside the source one file more calls it: the demonstration against the synthetic shop, which a person runs
  // by hand. It names it in two lines, where it takes it in and where it calls it, with its options and nothing
  // after them, and names the second argument by none of its names.
  const demonstration = path.resolve(src, "..", "..", "..", "eval", "demonstrations", "shop-approved", "run.mts");
  assert.deepEqual(lines(demonstration, /\brunRemote\b/), [
    'import { checkedRecording, runRemote } from "../../../packages/agent/src/remote/run.ts";',
    "await runRemote({ run: startable, recording, outDir, approvedSets });",
  ]);
  assert.doesNotMatch(readFileSync(demonstration, "utf8"), hooks);
  // Nor is the module that holds it taken in whole, or by a name put together, anywhere in the source.
  assert.deepEqual(files.filter((file) => /import\s*\*|import\(|require\(/.test(without(file)) && /remote\/run|\.\/run\.ts/.test(without(file))).map((file) => path.relative(src, file)), []);
  // What carries the checks of a run out is called in one place, by the run; and where it is told what to carry
  // a check out with, it uses the engine's own function unless it is told otherwise, which only the line above does.
  assert.deepEqual(files.flatMap((file) => lines(file, /\bcarryOutApprovedChecks\(/).map((line) => path.relative(src, file))), [path.join("remote", "approved-run.ts"), path.join("remote", "run.ts")]);
  assert.deepEqual(lines(carrying, /\bcarryOut\b/), ["readonly carryOut?: CarryOutOne;", "const carryOut = of.carryOut ?? carryOutProtectedCheck;", "await carryOut({"]);
  // The command reads the statements of approved checks from a file of their own and has them checked twice:
  // before the run is claimed, and for the run as it starts. It builds no set itself.
  assert.deepEqual(lines(path.join(src, "cli.ts"), /authoriseBindingsOfEitherVersion|approvedSets/), [
    'import { authoriseBindingsOfEitherVersion } from "./remote/binding-v2.ts";',
    "if (checksEvidence !== undefined) authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitted, evidence, trusted, now), checksEvidence, trusted, now);",
    "const approvedSets = checksEvidence === undefined ? undefined : authoriseBindingsOfEitherVersion(startable, checksEvidence, trusted, now);",
    "const run = await runRemote({ run: startable, recording, manifest: targetManifest, outDir: values.out!, ...(approvedSets === undefined ? {} : { approvedSets }), ...(signResult ? { signResult } : {}) });",
    "stated.verdict === \"errored\" && approvedSets !== undefined",
  ]);
  // Trust stays off: nothing in the source writes it on, and the run's record says false in one place.
  const all = files.map(without).join("\n");
  assert.doesNotMatch(all, /verdictsTrusted\s*[:=]\s*true|\btrusted\s*[:=]\s*true/);
  assert.equal((without(runner).match(/verdictsTrusted: false,/g) ?? []).length, 1);
  assert.doesNotMatch(without(carrying), /trusted|writeFile|console\./);
});
