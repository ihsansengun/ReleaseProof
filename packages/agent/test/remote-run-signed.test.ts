// A remote run that is told to sign its result: stage E2 of docs/design/RESULT-ENVELOPE.md. It makes a key of its
// own, writes the public half out before it carries anything out, and signs an envelope over the bytes of its
// result as written, its ids, snapshots and signed sets, and the pictures that travel. A run that is not told to
// writes what it wrote before, byte for byte, and makes no key.
//
// Nothing here contacts a server or makes anything trusted. Approved checks are stood in for, as in
// remote-run-approved.test.ts; one test runs a real scenario in a browser, for the pictures. No model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto, { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { ApprovedSets, CarryOutOne } from "../src/remote/approved-run.ts";
import { authoriseForExecution, memoryLedger, scopeSha256, signedStatement, type Approval, type StartableRun, type TrustedKeys } from "../src/remote/authority.ts";
import { Binding, bindingSha256, bindingsSha256, signedBindingStatement } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import { checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, envelopeProblems, runPublicKeyOf, type ResultEnvelope } from "../src/remote/envelope.ts";
import { admitRemoteRun, sha256Hex } from "../src/remote/request.ts";
import { evidenceIdOf, filesThatMayLeave, RUN_KEY_FILE, SIGNED_ENVELOPE_FILE, SignedStatementNotRead, type RemoteResult } from "../src/remote/result.ts";
import { RemoteRecording, RemoteRunNotWritten, runRemote } from "../src/remote/run.ts";
import { EVIDENCE_LIMITS, makeRunKey, RemoteResultNotSigned, RunKeyNotWritten } from "../src/remote/run-key.ts";

// ---- every key made in this process is seen here ---------------------------------------
//
// The run's private key cannot be had from the run: that is the point. So that a test can still look for it in
// what a run wrote, the one function that makes a key pair is watched: each Ed25519 pair made while these tests
// run is noted here as it is made. `handedOut`, when set, stands in another pair for the next one made.
const madeHere: { privateKey: KeyObject; publicKey: KeyObject }[] = [];
let handedOut: ((pair: { privateKey: KeyObject; publicKey: KeyObject }) => { privateKey: KeyObject; publicKey: KeyObject }) | undefined;
const reallyMake = crypto.generateKeyPairSync as (type: string, options?: unknown) => { privateKey: KeyObject; publicKey: KeyObject };
(crypto as { generateKeyPairSync: unknown }).generateKeyPairSync = (type: string, options?: unknown) => {
  const pair = reallyMake(type, options);
  if (type !== "ed25519") return pair;
  madeHere.push(pair);
  const swap = handedOut;
  handedOut = undefined;
  return swap === undefined ? pair : swap(pair);
};
syncBuiltinESMExports();

// And every file given its name, in the sequence it happened: a run writes each of its files under another name
// first, so the sequence of these is the sequence in which the files of a run come to be there.
const givenNames: string[] = [];
const reallyRename = fsPromises.rename;
(fsPromises as { rename: unknown }).rename = (from: string, to: string) => reallyRename(from, to).then((done) => (givenNames.push(String(to)), done));
syncBuiltinESMExports();

// And what a test sets here happens once, straight after the run has cleared a name and before it writes there.
let afterCleared: ((file: string) => void) | undefined;
const reallyRm = fsPromises.rm;
(fsPromises as { rm: unknown }).rm = (file: string, options?: Parameters<typeof reallyRm>[1]) =>
  reallyRm(file, options).then((done) => {
    const then = afterCleared;
    afterCleared = undefined;
    then?.(String(file));
    return done;
  });
syncBuiltinESMExports();

const RUN = "a0000000-0000-4000-8000-000000000431";
const WORKSPACE = "a0000000-0000-4000-8000-00000000000a";
const PROJECT = "a0000000-0000-4000-8000-000000000101";
const EXPECTED = { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT };
const KEY_ID = "control-plane-2026-11";
const controlPlane = generateKeyPairSync("ed25519");
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const LOCAL = { allowLocalTarget: true };
/** An address nothing answers at. */
const NOWHERE = "http://localhost:39417";

// ---- the same run as in remote-run-approved.test.ts: two snapshots, one planned scenario ----

const RULES = { id: "checkout-rules-r3", content: "1. A first paid order adds 100 points plus one point per whole unit spent.\n2. After a first paid order of 60.00 the loyalty balance is 160.\n" };
const QUOTE = "After a first paid order of 60.00 the loyalty balance is 160.";
const JOURNEY = { id: "journey-r1", content: "100 is the value shown when the journey is done." };
const snapshotOf = (of: { id: string; content: string }) => ({ ...of, sha256: sha256Hex(of.content), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-20T09:30:00Z" });
/** What a server would have stored of the run's snapshots when it dispatched it: from the criteria, not from anything the run wrote. */
const DISPATCHED_SNAPSHOTS = [RULES, JOURNEY].map((of) => ({ id: of.id, sha256: sha256Hex(of.content) }));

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
const signedBy = (text: string) => sign(null, Buffer.from(text, "utf8"), controlPlane.privateKey).toString("base64url");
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
    return { ...statement, signature: signedBy(signedStatement(statement)) };
  });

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
function two(id: string): BindingV2 {
  const made = BindingV2.parse({ formatVersion: 2, ...body(id), comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" }, confirmations: [], safeguardVersion: 1, drawing: { within: 1 }, templateVersion: 1, interpretationSha256: "0".repeat(64) });
  const rendered = interpretationOf(made, JOURNEY.content);
  assert.ok(rendered.ok);
  return BindingV2.parse({ ...made, interpretationSha256: rendered.sha256 });
}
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
  return { statements: [{ ...statement, signature: signedBy(signedBindingStatement(statement)) }], bindings };
}
function authorised(bindings: (Binding | BindingV2)[] | undefined, baseUrl = NOWHERE): { run: StartableRun; sets: ApprovedSets } {
  const now = new Date();
  const raw = request(baseUrl);
  const run = authoriseForExecution(admitRemoteRun(raw, now, LOCAL), approvalsFor(raw, now), trusted, { expected: EXPECTED, ledger: memoryLedger(), now });
  return { run, sets: bindings === undefined ? [] : authoriseBindingsOfEitherVersion(run, evidenceFor(raw, bindings, now), trusted, now) };
}

const STEPS = [
  { tool: "navigate", input: { path: "/account" }, ok: true, summary: "recorded" },
  { tool: "check", input: { assertionId: "A1", target: { source: "page", by: "testid", value: "loyalty-balance" } }, ok: true, summary: "recorded" },
  { tool: "finish", input: { outcome: "completed", reason: "All assertions checked." }, ok: true, summary: "recorded" },
];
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
const out = () => mkdtempSync(path.join(tmpdir(), "rp-signed-run-"));
/** The run a key is made for, as these tests' run is: its ids and snapshots, and no signed set. */
const BOUND = { ...EXPECTED, snapshots: DISPATCHED_SNAPSHOTS, bindingSets: [] as { snapshotId: string; bindingsSha256: string }[] };
/** What a stand-in for the function that carries an approved check out says a check came to. */
type Recorded = Awaited<ReturnType<CarryOutOne>>;
const record = (binding: Binding | BindingV2, outcome: Recorded["outcome"]): Recorded => ({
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
});
const still = () => Date.parse("2026-12-01T12:00:00Z");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const every = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(path.join(dir, name)).isDirectory() ? every(path.join(dir, name)).map((file) => path.join(name, file)) : [name]));

/**
 * What a server would do with what a signed run left: read the key as registered, the envelope, the result's
 * bytes and each piece of evidence the envelope names, and make every check of the engine's against what it
 * stored at dispatch. `dispatched` is that: never anything the run wrote.
 */
function held(dir: string, dispatched: { bindingSets: { snapshotId: string; bindingsSha256: string }[] }) {
  const key = readFileSync(path.join(dir, RUN_KEY_FILE), "utf8");
  // The key file is the key's own text and nothing else: 43 characters, no line break, and it reads back as a key.
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  const runKey = runPublicKeyOf(key);
  assert.ok(runKey !== undefined);
  const envelopeText = readFileSync(path.join(dir, SIGNED_ENVELOPE_FILE), "utf8");
  const envelope = JSON.parse(envelopeText) as ResultEnvelope;
  assert.equal(envelopeText, `${JSON.stringify(envelope, null, 2)}\n`);
  const resultBytes = readFileSync(path.join(dir, "result.json"));
  const result = JSON.parse(resultBytes.toString("utf8")) as RemoteResult;
  // Every reference of the envelope is the id of an entry of the result, once.
  const evidence = new Map(
    envelope.evidence.map((signed) => {
      const entries = result.evidence.filter((entry) => entry.id === signed.reference);
      assert.equal(entries.length, 1, "an envelope reference is not the id of one entry of the result");
      return [signed.reference, readFileSync(path.join(dir, entries[0]!.path))] as const;
    }),
  );
  const stored = { ...EXPECTED, snapshots: DISPATCHED_SNAPSHOTS, bindingSets: dispatched.bindingSets, runKey };
  const problems = (change: { stored?: Record<string, unknown>; result?: Buffer; evidence?: ReadonlyMap<string, Buffer> } = {}) => envelopeProblems(envelope, { ...stored, ...change.stored }, change.result ?? resultBytes, change.evidence ?? evidence);
  // The signature check, as a backend makes it with the key as text; then the whole check.
  assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, key), { found: "stands", envelope });
  assert.deepEqual(problems(), []);
  // Byte for byte: the hash signed is the hash of the file as it is on disk.
  assert.equal(envelope.resultSha256, sha256(resultBytes));
  assert.deepEqual([envelope.runId, envelope.workspaceId, envelope.projectId], [RUN, WORKSPACE, PROJECT]);
  // Signing made nothing trusted.
  assert.equal(result.verdictsTrusted, false);
  assert.doesNotMatch(resultBytes.toString("utf8") + envelopeText + readFileSync(path.join(dir, "remote-run.json"), "utf8"), /"(trusted|verdictsTrusted)":\s*true/);
  return { key, envelope, result, resultBytes, evidence, problems };
}

/** Every way a private key could be written down, for looking it up in what a run wrote. */
function spellingsOf(privateKey: KeyObject): { name: string; bytes: Buffer }[] {
  const seedText = String(privateKey.export({ format: "jwk" }).d);
  const seed = Buffer.from(seedText, "base64url");
  assert.equal(seed.length, 32);
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  const of = (name: string, text: string) => ({ name, bytes: Buffer.from(text, "latin1") });
  return [
    { name: "the seed's bytes", bytes: seed },
    of("the seed in base64url", seedText),
    of("the seed in base64", seed.toString("base64")),
    of("the seed in base64 without padding", seed.toString("base64").replace(/=+$/, "")),
    of("the seed in hex", seed.toString("hex")),
    of("the seed in upper-case hex", seed.toString("hex").toUpperCase()),
    { name: "the key in DER", bytes: der },
    of("the key in DER, base64", der.toString("base64")),
    of("the key in DER, base64url", der.toString("base64url")),
    of("the key in DER, hex", der.toString("hex")),
  ];
}
function holdsNoPrivateKey(what: string, bytes: Buffer, privateKey: KeyObject) {
  for (const spelling of spellingsOf(privateKey)) assert.equal(bytes.includes(spelling.bytes), false, `${what} holds ${spelling.name}`);
  assert.doesNotMatch(bytes.toString("latin1"), /PRIVATE KEY|"d"\s*:|privateKey/i, `${what} names a private key`);
}

// ---- the switch is off unless asked for -----------------------------------------------

test("a run that is not told to sign writes exactly what it wrote before and makes no key; told to, it writes the same record and result, and two files more", async () => {
  // The bytes of both files for this very run, as remote-run-approved.test.ts pins them (from commit ec178f8).
  const BEFORE = { result: "3961c33eef53bac7d52ae53d8bea601ecaa3ec8f596b9e99a91543c5d1637f84", record: "1990716e3a0b95d8e4c8257894ef048fb16a188f3a45f98e627db935fe68a3b0" };
  const hashes = (dir: string) => ({ result: sha256(readFileSync(path.join(dir, "result.json"))), record: sha256(readFileSync(path.join(dir, "remote-run.json"))) });
  // Off: not given, given as false, and given as anything that is not exactly true.
  for (const signResult of [undefined, false, "true", 1, {}] as (boolean | undefined)[]) {
    const keysBefore = madeHere.length;
    const dir = out();
    await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: dir, now: still, ...(signResult === undefined ? {} : { signResult }) });
    assert.deepEqual(hashes(dir), BEFORE, String(signResult));
    assert.deepEqual(readdirSync(dir).sort(), ["remote-run.json", "result.json"]);
    assert.equal(madeHere.length, keysBefore, "a run that does not sign made a key");
    assert.deepEqual(filesThatMayLeave(JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8"))), ["result.json"]);
  }
  // On: the record and the result are the same bytes, and the key file and the envelope stand beside them.
  const keysBefore = madeHere.length;
  const dir = out();
  const made = await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: dir, now: still, signResult: true });
  assert.deepEqual(hashes(dir), BEFORE);
  assert.deepEqual(readdirSync(dir).sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
  assert.equal(madeHere.length, keysBefore + 1, "a run that signs makes one key");
  assert.equal(made.verdictsTrusted, false);
  // A run with no approved checks: format version 1, no set and no evidence in what is signed.
  const { envelope, result, problems } = held(dir, { bindingSets: [] });
  assert.equal(result.formatVersion, 1);
  assert.deepEqual([envelope.bindingSets, envelope.evidence], [[], []]);
  assert.deepEqual(envelope.snapshots, [...DISPATCHED_SNAPSHOTS].sort((x, y) => (x.id < y.id ? -1 : 1)));
  // What may leave: the list as it was, and then the envelope and the public half of the key, only where the caller says the run signed.
  assert.deepEqual(filesThatMayLeave(result), ["result.json"]);
  assert.deepEqual(filesThatMayLeave(result, {}), ["result.json"]);
  assert.deepEqual(filesThatMayLeave(result, { signed: undefined }), ["result.json"]);
  assert.deepEqual(filesThatMayLeave(result, null as never), ["result.json"]);
  // Something handed over as the signed statement that is none (the file's text among them): no list at all, in fixed words.
  for (const noEnvelope of [null, false, true, 0, "yes", readFileSync(path.join(dir, "envelope.json"), "utf8"), {}, { evidence: "none" }, { evidence: null }, [], () => envelope]) {
    assert.throws(() => filesThatMayLeave(result, { signed: noEnvelope as never }), (error: unknown) => error instanceof SignedStatementNotRead && error.message === "What was handed over as the signed statement of a result is not one: it must be the object read from envelope.json. No list of files was made.", String(noEnvelope));
  }
  assert.deepEqual(filesThatMayLeave(result, { signed: envelope }), ["result.json", "envelope.json", "run-key.pub"]);
  for (const file of filesThatMayLeave(result, { signed: envelope })) assert.ok(existsSync(path.join(dir, file)), file);
  // Held against anything else than this run, a server refuses it.
  assert.deepEqual(problems({ stored: { runId: "a0000000-0000-4000-8000-000000000432" } }), [ENVELOPE_REFUSALS.run]);
  assert.deepEqual(problems({ stored: { snapshots: DISPATCHED_SNAPSHOTS.slice(0, 1) } }), [ENVELOPE_REFUSALS.snapshots]);
  assert.deepEqual(problems({ stored: { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: "0".repeat(64) }] } }), [ENVELOPE_REFUSALS.sets]);
});

// ---- with approved checks, and when they end in error ------------------------------------

test("a run with approved checks signs format version 2, and names in what it signs exactly the sets its result states: the ones it was authorised with", async () => {
  const [a, b] = [two("a"), two("b")];
  const { run, sets } = authorised([b, a]);
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, options.binding.id === "a" ? "verified" : "failed") });
  // What a server stored at dispatch: the set's hash as the control plane signed it, worked out here from the checks.
  const dispatched = { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([a, b]) }] };
  const { envelope, result, problems } = held(dir, dispatched);
  assert.equal(result.formatVersion, 2);
  assert.deepEqual(result.approvedChecks!.counts, { total: 2, verified: 1, failed: 1, unverified: 0 });
  assert.deepEqual(envelope.bindingSets, dispatched.bindingSets);
  assert.deepEqual(envelope.bindingSets, result.approvedChecks!.sets.map((set) => ({ snapshotId: set.snapshotId, bindingsSha256: set.bindingsSha256 })));
  assert.equal(result.approvedChecks!.trusted, false);
  // A server that dispatched other sets, one more or none refuses it.
  assert.deepEqual(problems({ stored: { bindingSets: [] } }), [ENVELOPE_REFUSALS.sets]);
  assert.deepEqual(problems({ stored: { bindingSets: [...dispatched.bindingSets, { snapshotId: RULES.id, bindingsSha256: "1".repeat(64) }] } }), [ENVELOPE_REFUSALS.sets]);
  // A run that was given an empty list of sets signs an empty list, and format version 2.
  const none = out();
  await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: none, now: still, approvedSets: [], signResult: true });
  const empty = held(none, { bindingSets: [] });
  assert.deepEqual([empty.result.formatVersion, empty.envelope.bindingSets], [2, []]);
});

test("a run that ended in error over its approved checks signs its errored result like any other", async () => {
  const { run, sets } = authorised([two("a"), two("b")]);
  const dir = out();
  await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async () => { throw new Error("SECRET-7c1f at /home/worker/.keys/run.pem"); } });
  const { envelope, result } = held(dir, { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([two("a"), two("b")]) }] });
  assert.equal(result.verdict, "errored");
  assert.equal(result.erroredBecause, "approved-checks-not-carried-out");
  assert.equal(envelope.bindingSets.length, 1);
  assert.deepEqual(readdirSync(dir).sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
  for (const file of every(dir)) assert.equal(readFileSync(path.join(dir, file), "latin1").includes("SECRET"), false, file);
});

// ---- what is signed is the file, byte for byte ---------------------------------------------

test("one byte of the result changed after the run, or the same result written with other spacing, is not the result that was signed", async () => {
  const dir = out();
  await runRemote({ run: authorised(undefined).run, recording: recording(), outDir: dir, now: still, signResult: true });
  const { resultBytes, problems, result } = held(dir, { bindingSets: [] });
  for (const at of [0, 1, Math.floor(resultBytes.length / 2), resultBytes.length - 1]) {
    const changed = Buffer.from(resultBytes);
    changed[at] = changed[at]! ^ 1;
    assert.deepEqual(problems({ result: changed }), [ENVELOPE_REFUSALS.result], `byte ${at}`);
  }
  // The same result, read and written out again: other bytes.
  for (const other of [JSON.stringify(result), JSON.stringify(result, null, 2), `${JSON.stringify(result, null, 2)}\n\n`, `${JSON.stringify(result, null, 4)}\n`, resultBytes.toString("utf8").replace('"unverified"', '"passed"')]) {
    assert.deepEqual(problems({ result: Buffer.from(other, "utf8") }), [ENVELOPE_REFUSALS.result]);
  }
  // And the file itself, altered on disk after the run.
  writeFileSync(path.join(dir, "result.json"), resultBytes.toString("utf8").replace('"verdictsTrusted": false', '"verdictsTrusted": true'));
  assert.deepEqual(problems({ result: readFileSync(path.join(dir, "result.json")) }), [ENVELOPE_REFUSALS.result]);
});

// ---- the key: made first, another each time, and its private half nowhere --------------------

test("the public half of the key is written before any scenario or check is carried out, the envelope last, and two runs make two keys", async () => {
  const { run, sets } = authorised([two("a")]);
  const dir = out();
  const there = (name: string) => existsSync(path.join(dir, name));
  // The run's clock is first read as it starts, and then before each scenario and each check.
  const seenByClock: boolean[] = [];
  const seenByCheck: boolean[][] = [];
  const now = () => (seenByClock.push(there(RUN_KEY_FILE)), still());
  await runRemote({ run, recording: recording(), outDir: dir, now, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => (seenByCheck.push([there(RUN_KEY_FILE), there(SIGNED_ENVELOPE_FILE), there("result.json")]), record(options.binding, "verified")) });
  assert.ok(seenByClock.length >= 3);
  assert.deepEqual(seenByClock.slice(1), seenByClock.slice(1).map(() => true), "the clock was read for a scenario or a check before the key was written");
  assert.deepEqual(seenByCheck, [[true, false, false]]);
  assert.match(readFileSync(path.join(dir, RUN_KEY_FILE), "utf8"), /^[A-Za-z0-9_-]{43}$/);
  const first = held(dir, { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([two("a")]) }] });

  const again = authorised([two("a")]);
  const other = out();
  await runRemote({ run: again.run, recording: recording(), outDir: other, now: still, approvedSets: again.sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, "verified") });
  const second = held(other, { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([two("a")]) }] });
  assert.notEqual(first.key, second.key);
  assert.notEqual(first.envelope.signature, second.envelope.signature);
  // One run's envelope does not stand under another run's key, though both are for the same run id here.
  assert.equal(checkEnvelopeSignatureWithKeyText(first.envelope, second.key).found, "signature");
  assert.equal(makeRunKey(BOUND).publicKey === makeRunKey(BOUND).publicKey, false);
  // The files came to be there in this sequence: the key first, the envelope last, after the record and the result.
  for (const of of [dir, other]) assert.deepEqual(givenNames.filter((name) => path.dirname(name) === of).map((name) => path.basename(name)), ["run-key.pub", "remote-run.json", "result.json", "envelope.json"]);
});

test("the private half of the run's key is in no file the run wrote, in any spelling, and cannot be had from what holds the key", async () => {
  const { run, sets } = authorised([two("a")]);
  const dir = out();
  const keysBefore = madeHere.length;
  await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, "verified") });
  assert.equal(madeHere.length, keysBefore + 1);
  const { privateKey, publicKey } = madeHere[keysBefore]!;
  // It is the run's key: the public half that was written out is its public half.
  assert.equal(readFileSync(path.join(dir, RUN_KEY_FILE), "utf8"), String(publicKey.export({ format: "jwk" }).x));
  const files = every(dir);
  assert.deepEqual([...files].sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
  for (const file of files) holdsNoPrivateKey(file, readFileSync(path.join(dir, file)), privateKey);
  // This way of looking does find a key that is written down.
  assert.throws(() => holdsNoPrivateKey("a file that holds it", Buffer.from(`{"key":"${String(privateKey.export({ format: "jwk" }).d)}"}`), privateKey));
  assert.throws(() => holdsNoPrivateKey("a file that holds it", Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" }) as string), privateKey));
  // What a run holds of its key: the public half and a way to sign. Nothing of it is the private half, and it cannot be given one.
  const before = madeHere.length;
  const key = makeRunKey(BOUND);
  assert.deepEqual(Object.keys(key).sort(), ["envelopeFor", "publicKey"]);
  assert.ok(Object.isFrozen(key));
  holdsNoPrivateKey("what a run holds of its key", Buffer.from(JSON.stringify(key) + String(key.envelopeFor) + key.publicKey), madeHere[before]!.privateKey);
  for (const value of Object.values(key)) assert.equal(value instanceof Object && "type" in (value as object), false);
});

// ---- all of them, or none ----------------------------------------------------------------

test("if the record, the result or the envelope cannot be written, none of the three is left, and what is said names no place on the machine", async () => {
  for (const inTheWay of ["result.json", "remote-run.json", ".result.json.unfinished", ".remote-run.json.unfinished", ".envelope.json.unfinished"]) {
    const { run, sets } = authorised([two("a")]);
    const dir = out();
    // Something that is no file stands where one of the three is to be written.
    mkdirSync(path.join(dir, inTheWay));
    writeFileSync(path.join(dir, inTheWay, "kept"), "");
    await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, "verified") }), (error: unknown) => {
      assert.ok(error instanceof RemoteRunNotWritten, inTheWay);
      assert.equal(error.message, "The run's record and result could not be written to the output directory. Neither file was left there.");
      assert.equal(error.message.includes(dir) || error.message.includes(tmpdir()), false);
      return true;
    });
    // Only the public half of the key stays: it was written before the run did anything, and says nothing of what the run found.
    assert.deepEqual(readdirSync(dir).sort(), [inTheWay, "run-key.pub"].sort(), `something of the run was left behind (${inTheWay})`);
  }
});

test("a run that cannot write the public half of its key carries nothing out, and one whose envelope would not stand leaves no result", async () => {
  // Something that is no file where the key is to be written; or a key, or an envelope, already there, as a file,
  // as a directory or as a link that leads nowhere: a run that signs needs a directory that holds neither yet.
  const ways: [string, (file: string) => void][] = [
    ["run-key.pub", (file) => (mkdirSync(file), writeFileSync(path.join(file, "kept"), ""))],
    [".run-key.pub.unfinished", (file) => (mkdirSync(file), writeFileSync(path.join(file, "kept"), ""))],
    ["run-key.pub", (file) => writeFileSync(file, "A".repeat(43))],
    ["envelope.json", (file) => writeFileSync(file, "{}")],
    ["envelope.json", (file) => mkdirSync(file)],
    ["run-key.pub", (file) => symlinkSync(path.join(path.dirname(file), "nowhere"), file)],
    ["envelope.json", (file) => symlinkSync(path.join(path.dirname(file), "nowhere"), file)],
    // And a link that leads through itself, which cannot be asked about at all.
    ["run-key.pub", (file) => symlinkSync(path.join(file, "nowhere"), file)],
    ["envelope.json", (file) => symlinkSync(path.join(file, "nowhere"), file)],
  ];
  for (const [inTheWay, put] of ways) {
    const { run, sets } = authorised([two("a")]);
    const dir = out();
    put(path.join(dir, inTheWay));
    const asked: string[] = [];
    await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => (asked.push(options.binding.id), record(options.binding, "verified")) }), (error: unknown) => {
      assert.ok(error instanceof RunKeyNotWritten, inTheWay);
      assert.equal(error.message, "The run's public key could not be made or written to the output directory, which must hold no key and no envelope yet. Nothing of the run was carried out.");
      return true;
    });
    assert.deepEqual(asked, [], "a check was carried out by a run that had not written its key");
    assert.deepEqual(readdirSync(dir), [inTheWay]);
    assert.equal(existsSync(path.join(dir, "nowhere")), false);
  }
  // A key pair whose halves do not belong together: the run signs, finds that what it signed does not stand
  // under the public half it wrote out, and leaves no record, no result and no envelope.
  const { run, sets } = authorised([two("a")]);
  const dir = out();
  handedOut = (pair) => ({ publicKey: pair.publicKey, privateKey: reallyMake("ed25519").privateKey });
  await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, "verified") }), (error: unknown) => {
    assert.ok(error instanceof RemoteResultNotSigned);
    assert.equal(error.message, "The run's result could not be signed. No record, result or envelope was left in the output directory.");
    assert.equal(error.message.includes(dir) || error.message.includes(tmpdir()), false);
    return true;
  });
  assert.deepEqual(readdirSync(dir), ["run-key.pub"]);
  // And a key that would not read back as itself is never handed out.
  handedOut = (pair) => ({ privateKey: pair.privateKey, publicKey: reallyMake("x25519").publicKey });
  assert.throws(() => makeRunKey(BOUND));
  handedOut = undefined;
});

test("neither of the two files a signed run adds is written through a link at its temporary name", async () => {
  for (const name of [".run-key.pub.unfinished", ".envelope.json.unfinished"]) {
    const { run, sets } = authorised([two("a")]);
    const dir = out();
    const outside = path.join(mkdtempSync(path.join(tmpdir(), "rp-outside-")), "kept");
    writeFileSync(outside, "what is outside the run's directory");
    symlinkSync(outside, path.join(dir, name));
    await runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => record(options.binding, "verified") });
    assert.equal(readFileSync(outside, "utf8"), "what is outside the run's directory", `${name}: a file outside the directory was written`);
    assert.deepEqual(readdirSync(dir).sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
    for (const file of readdirSync(dir)) assert.ok(statSync(path.join(dir, file)).isFile() && !lstatSync(path.join(dir, file)).isSymbolicLink(), file);
    held(dir, { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([two("a")]) }] });
  }
});

test("a link put at a temporary name after the run cleared it, and before the run writes there, is not written through", async () => {
  const words: Record<string, string> = { [RUN_KEY_FILE]: "The run's public key could not be made or written to the output directory, which must hold no key and no envelope yet. Nothing of the run was carried out.", [SIGNED_ENVELOPE_FILE]: "The run's record and result could not be written to the output directory. Neither file was left there." };
  for (const name of [RUN_KEY_FILE, SIGNED_ENVELOPE_FILE]) {
    const { run, sets } = authorised([two("a")]);
    const dir = out();
    const temporary = path.join(dir, `.${name}.unfinished`);
    // Both links that could be written through: one to a file that is there, and one to a name nothing has yet.
    for (const kept of [true, false]) {
      const outside = path.join(mkdtempSync(path.join(tmpdir(), "rp-outside-")), "kept");
      if (kept) writeFileSync(outside, "what is outside the run's directory");
      let planted = 0;
      const plant = (file: string) => {
        if (file !== temporary) return void (afterCleared = plant);
        symlinkSync(outside, temporary);
        planted += 1;
      };
      afterCleared = plant;
      const asked: string[] = [];
      await assert.rejects(runRemote({ run, recording: recording(), outDir: dir, now: still, approvedSets: sets, signResult: true }, { standInForCheck: async (options) => (asked.push(options.binding.id), record(options.binding, "verified")) }), (error: unknown) => {
        assert.ok(error instanceof (name === RUN_KEY_FILE ? RunKeyNotWritten : RemoteRunNotWritten), name);
        assert.equal((error as Error).message, words[name]);
        return true;
      });
      afterCleared = undefined;
      assert.equal(planted, 1, `${name}: the link was not put there between the clearing and the writing`);
      if (kept) assert.equal(readFileSync(outside, "utf8"), "what is outside the run's directory", `${name}: a file outside the directory was written`);
      else assert.equal(existsSync(outside), false, `${name}: a file outside the directory was made`);
      // The key's refusal comes before anything is carried out. The envelope's leaves the key and nothing else.
      if (name === RUN_KEY_FILE) assert.deepEqual(asked, []);
      assert.deepEqual(readdirSync(dir), name === RUN_KEY_FILE ? [] : [RUN_KEY_FILE]);
      if (name === SIGNED_ENVELOPE_FILE) rmSync(path.join(dir, RUN_KEY_FILE));
    }
  }
});

test("a key signs for the run it was made for, once: what it is asked to sign names no run, and a second asking is refused", async () => {
  const dir = out();
  const result = Buffer.from("{}\n", "utf8");
  const sets = [{ snapshotId: JOURNEY.id, bindingsSha256: "3".repeat(64) }];
  const given = { ...EXPECTED, snapshots: [...DISPATCHED_SNAPSHOTS], bindingSets: sets };
  const key = makeRunKey(given);
  // Changed after the key was made, and handed over where the result is: neither reaches what is signed.
  given.runId = "a0000000-0000-4000-8000-000000000432";
  given.snapshots.pop();
  sets[0]!.bindingsSha256 = "4".repeat(64);
  const envelope = JSON.parse(await key.envelopeFor({ result, outDir: dir, runId: "a0000000-0000-4000-8000-000000000433", bindingSets: [] } as never)) as ResultEnvelope;
  assert.deepEqual(envelopeProblems(envelope, { ...EXPECTED, snapshots: DISPATCHED_SNAPSHOTS, bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: "3".repeat(64) }], runKey: runPublicKeyOf(key.publicKey)! }, result, new Map()), []);
  // Asked again, for the same bytes or others: refused, in the fixed words.
  for (const again of [result, Buffer.from("{ }\n", "utf8")]) await assert.rejects(key.envelopeFor({ result: again, outDir: dir }), RemoteResultNotSigned);
  // And a key whose one asking could not be answered is used up too.
  const spent = makeRunKey(BOUND);
  await assert.rejects(spent.envelopeFor({ result: Buffer.from("not a result"), outDir: dir }), RemoteResultNotSigned);
  await assert.rejects(spent.envelopeFor({ result, outDir: dir }), RemoteResultNotSigned);
  // So is one whose one asking handed over nothing that could be read at all: refused in the fixed words, and no second.
  for (const nothing of [null, undefined, 7, "text"]) {
    const never = makeRunKey(BOUND);
    await assert.rejects(never.envelopeFor(nothing as never), (error: unknown) => error instanceof RemoteResultNotSigned && error.message === "The run's result could not be signed. No record, result or envelope was left in the output directory.", String(nothing));
    await assert.rejects(never.envelopeFor({ result, outDir: dir }), RemoteResultNotSigned, String(nothing));
  }
});

// ---- which evidence travels -----------------------------------------------------------------

test("a picture travels, and is signed, only if it is there as a plain file inside the run's directory, reached through no link, and within the limits; any other is left out and the result is signed all the same", async () => {
  const dir = out();
  const outside = mkdtempSync(path.join(tmpdir(), "rp-outside-"));
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  writeFileSync(path.join(outside, "step-1.png"), "what is outside the run's directory");
  const put = (file: string, bytes: Buffer | string = PNG) => (mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }), writeFileSync(path.join(dir, file), bytes));
  const id = (step: string) => evidenceIdOf(RUN, step, "screenshot");
  const entry = (step: string, file: string, more: Record<string, unknown> = {}) => ({ id: id(step), label: "What the browser showed", mediaType: "image/png", path: file, scenarioId: "S1", ...more });

  put("scenarios/S1/step-1.png");
  put("scenarios/S1/step-2.png", Buffer.concat([PNG, Buffer.from("another")]));
  // Named and not there.
  // A link to a file outside; a link to a plain file inside; a directory under a picture's name.
  mkdirSync(path.join(dir, "scenarios", "S2"), { recursive: true });
  symlinkSync(path.join(outside, "step-1.png"), path.join(dir, "scenarios", "S2", "step-1.png"));
  symlinkSync(path.join(dir, "scenarios", "S1", "step-1.png"), path.join(dir, "scenarios", "S2", "step-2.png"));
  mkdirSync(path.join(dir, "scenarios", "S2", "step-3.png"));
  // A scenario's directory that is a link to a directory outside.
  symlinkSync(outside, path.join(dir, "scenarios", "S3"));
  // Empty, and larger than a piece may be.
  put("scenarios/S4/step-1.png", "");
  put("scenarios/S4/step-2.png", Buffer.alloc(EVIDENCE_LIMITS.bytesEach + 1, 7));
  put("scenarios/S4/step-3.png", Buffer.alloc(EVIDENCE_LIMITS.bytesEach, 7));
  // Files of the run that are no pictures, and one outside its directory by name.
  put("scenarios/S1/result.json", "{}");
  put("secret.png");
  const stated = {
    evidence: [
      entry("S1-1", "scenarios/S1/step-1.png"),
      entry("S1-2", "scenarios/S1/step-2.png"),
      entry("S1-3", "scenarios/S1/step-3.png"),
      entry("S2-1", "scenarios/S2/step-1.png"),
      entry("S2-2", "scenarios/S2/step-2.png"),
      entry("S2-3", "scenarios/S2/step-3.png"),
      entry("S3-1", "scenarios/S3/step-1.png"),
      entry("S4-1", "scenarios/S4/step-1.png"),
      entry("S4-2", "scenarios/S4/step-2.png"),
      entry("S4-3", "scenarios/S4/step-3.png"),
      entry("S5-1", "scenarios/S1/result.json"),
      entry("S5-2", "secret.png"),
      entry("S5-3", "../" + path.basename(outside) + "/step-1.png"),
      entry("S5-4", path.join(outside, "step-1.png")),
      entry("S5-5", "scenarios/S1/../../secret.png"),
      // An id that is no reference, and one id given to two files: neither travels under it.
      entry("S6-1", "scenarios/S1/step-1.png", { id: "not-a-reference" }),
      entry("S6-2", "scenarios/S1/step-1.png", { id: id("twice") }),
      entry("S6-3", "scenarios/S1/step-2.png", { id: id("twice") }),
      null,
      "scenarios/S1/step-1.png",
    ],
  };
  const result = Buffer.from(`${JSON.stringify(stated, null, 2)}\n`, "utf8");
  const of = { result, outDir: dir };
  // A key signs once, so each envelope here is signed with a key of its own.
  const signedWith = async (asked: { result: Buffer; outDir: string }, run: Parameters<typeof makeRunKey>[0] = BOUND) => {
    const made = makeRunKey(run);
    return { key: made, envelope: JSON.parse(await made.envelopeFor(asked)) as ResultEnvelope };
  };
  const { key, envelope } = await signedWith(of);
  const travelled = new Map([[id("S1-1"), PNG], [id("S1-2"), Buffer.concat([PNG, Buffer.from("another")])], [id("S4-3"), Buffer.alloc(EVIDENCE_LIMITS.bytesEach, 7)]]);
  assert.deepEqual(envelope.evidence, [...travelled].map(([reference, bytes]) => ({ reference, sha256: sha256(bytes) })).sort((x, y) => (x.reference < y.reference ? -1 : 1)));
  const stored = { ...EXPECTED, snapshots: DISPATCHED_SNAPSHOTS, bindingSets: [], runKey: runPublicKeyOf(key.publicKey)! };
  assert.deepEqual(envelopeProblems(envelope, stored, result, travelled), []);
  // Nothing of what is outside was read into what was signed.
  assert.equal(envelope.evidence.some((signed) => signed.sha256 === sha256(Buffer.from("what is outside the run's directory"))), false);
  // A picture changed by one byte after signing, one more sent, or one fewer: refused.
  const changed = Buffer.from(PNG);
  changed[changed.length - 1] = 4;
  assert.deepEqual(envelopeProblems(envelope, stored, result, new Map([...travelled, [id("S1-1"), changed]])), [ENVELOPE_REFUSALS.evidenceAltered]);
  assert.deepEqual(envelopeProblems(envelope, stored, result, new Map([...travelled, [id("S1-3"), PNG]])), [ENVELOPE_REFUSALS.evidenceMissing]);
  assert.deepEqual(envelopeProblems(envelope, stored, result, new Map([...travelled].slice(1))), [ENVELOPE_REFUSALS.evidenceMissing]);
  // The hash is of the bytes as they are on disk when the envelope is made: changed on disk, signed again, another hash.
  put("scenarios/S1/step-1.png", changed);
  const later = (await signedWith(of)).envelope;
  assert.equal(later.evidence.find((signed) => signed.reference === id("S1-1"))!.sha256, sha256(changed));
  // The run's directory may itself be reached by a link: what is held to is where it really is.
  const linked = path.join(outside, "the-run");
  symlinkSync(dir, linked);
  assert.deepEqual((await signedWith({ ...of, outDir: linked })).envelope.evidence, later.evidence);
  // What may leave of a signed run is the result, the pictures its envelope names and no other, the envelope and the key.
  assert.deepEqual(filesThatMayLeave(stated as never, { signed: later }), ["result.json", "scenarios/S1/step-1.png", "scenarios/S1/step-2.png", "scenarios/S4/step-3.png", "envelope.json", "run-key.pub"]);
  assert.deepEqual(filesThatMayLeave(stated as never, { signed: { evidence: [] } }), ["result.json", "envelope.json", "run-key.pub"]);
  // An envelope that names what the result does not, or an id the result gives twice, adds no file.
  assert.deepEqual(filesThatMayLeave(stated as never, { signed: { evidence: [{ reference: id("S5-2") }, { reference: id("twice") }, { reference: id("nobody") }, null as never] } }), ["result.json", "envelope.json", "run-key.pub"]);
  // An entry of the result with no id, or an id that is no text, is named by no envelope: not by a piece with no
  // reference, and not by a reference that is the same number.
  const { id: _none, ...unnamed } = entry("S1-1", "scenarios/S1/step-1.png");
  for (const pieces of [[null], [{}], [undefined], [{ reference: undefined }], [{ reference: null }]]) assert.deepEqual(filesThatMayLeave({ evidence: [unnamed] } as never, { signed: { evidence: pieces as never } }), ["result.json", "envelope.json", "run-key.pub"], JSON.stringify(pieces));
  for (const odd of [1, null, true]) assert.deepEqual(filesThatMayLeave({ evidence: [{ ...unnamed, id: odd }] } as never, { signed: { evidence: [{ reference: odd }] as never } }), ["result.json", "envelope.json", "run-key.pub"], String(odd));
  // Not said to be signed, the list is the one it always was, those entries included.
  for (const result of [stated, { evidence: [unnamed] }, { evidence: [{ ...unnamed, id: 1 }] }]) {
    assert.deepEqual(filesThatMayLeave(result as never, { signed: undefined }), filesThatMayLeave(result as never));
    assert.deepEqual(filesThatMayLeave(result as never, {}), filesThatMayLeave(result as never));
  }
  assert.deepEqual(filesThatMayLeave({ evidence: [unnamed] } as never), ["result.json", "scenarios/S1/step-1.png"]);

  // The most that travels together: pieces are taken in the result's sequence, one that would pass the total is
  // left out, and a smaller one after it still travels.
  const many = out();
  const pieces = Math.floor(EVIDENCE_LIMITS.bytesTogether / EVIDENCE_LIMITS.bytesEach);
  const names = Array.from({ length: pieces + 2 }, (_, index) => `scenarios/S1/step-${index + 1}.png`);
  const small = Buffer.alloc(EVIDENCE_LIMITS.bytesTogether - pieces * EVIDENCE_LIMITS.bytesEach, 9);
  assert.ok(small.length > 0 && small.length < EVIDENCE_LIMITS.bytesEach);
  mkdirSync(path.join(many, "scenarios", "S1"), { recursive: true });
  names.forEach((name, index) => writeFileSync(path.join(many, name), index === names.length - 1 ? small : Buffer.alloc(EVIDENCE_LIMITS.bytesEach, index + 1)));
  const full = Buffer.from(JSON.stringify({ evidence: names.map((name, index) => entry(`many-${index + 1}`, name)) }), "utf8");
  const signedMany = (await signedWith({ result: full, outDir: many })).envelope;
  assert.deepEqual(signedMany.evidence.map((signed) => signed.reference).sort(), [...names.slice(0, pieces), names[names.length - 1]!].map((name) => id(`many-${names.indexOf(name) + 1}`)).sort());

  // What cannot be signed at all is said in fixed words, with nothing of the result or of this machine in them.
  const bad: [{ result: Buffer; outDir: string }, Parameters<typeof makeRunKey>[0]][] = [[{ ...of, result: Buffer.from("not a result") }, BOUND], [of, { ...BOUND, runId: "not-a-run" }], [{ ...of, outDir: path.join(dir, "not-there") }, BOUND], [{ ...of, result: "text" as never }, BOUND], [of, { ...BOUND, snapshots: [{ id: "a b", sha256: "0".repeat(64) }] }]];
  for (const [asked, run] of bad) {
    await assert.rejects(signedWith(asked, run), (error: unknown) => error instanceof RemoteResultNotSigned && error.message === "The run's result could not be signed. No record, result or envelope was left in the output directory." && error.stack?.includes("not-there") !== true);
  }
});

/** A stand-in application: one page that shows a loyalty balance. */
async function app(balance: string, onRequest: () => void): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((_request, response) => {
    onRequest();
    response.setHeader("content-type", "text/html");
    response.end(`<html><body><p>Loyalty balance <span data-testid="loyalty-balance">${balance}</span></p></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}

test("a run that took pictures signs each one it names as it is on disk; a picture changed afterwards is refused, and one that was gone when the run signed is not signed as if it were there", async () => {
  const dirs = { whole: out(), oneGone: out() };
  // The application notes, each time it is asked something, whether the run's key was already written out.
  const keyThere: boolean[] = [];
  let asking = dirs.whole;
  const { baseUrl, server } = await app("160", () => keyThere.push(existsSync(path.join(asking, RUN_KEY_FILE))));
  try {
    const first = authorised(undefined, baseUrl);
    await runRemote({ run: first.run, recording: recording({ S1: STEPS }), outDir: dirs.whole, signResult: true });
    assert.ok(keyThere.length > 0 && keyThere.every((there) => there), "the application was asked something before the run's key was written");
    const { envelope, result, evidence, problems } = held(dirs.whole, { bindingSets: [] });
    // Every picture the result names travels, and nothing else of the run's directory does.
    assert.ok(result.evidence.length >= 1, "the run took no picture");
    assert.deepEqual(envelope.evidence.map((signed) => signed.reference), result.evidence.map((entry) => entry.id).sort());
    for (const entry of result.evidence) {
      const bytes = readFileSync(path.join(dirs.whole, entry.path));
      assert.ok(bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])));
      assert.equal(envelope.evidence.find((signed) => signed.reference === entry.id)!.sha256, sha256(bytes));
    }
    assert.deepEqual(filesThatMayLeave(result, { signed: envelope }), ["result.json", ...result.evidence.map((entry) => entry.path), "envelope.json", "run-key.pub"]);
    // One byte of one picture changed after the run.
    const [reference, bytes] = [...evidence][0]!;
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
    assert.deepEqual(problems({ evidence: new Map([...evidence, [reference, changed]]) }), [ENVELOPE_REFUSALS.evidenceAltered]);
    assert.deepEqual(problems({ evidence: new Map([...evidence].slice(1)) }), [ENVELOPE_REFUSALS.evidenceMissing]);

    // A picture that is gone by the time the run signs (taken away here after the scenarios, while the approved
    // checks are carried out): the result still names it, and the envelope does not.
    asking = dirs.oneGone;
    const second = authorised([two("a")], baseUrl);
    let gone = "";
    await runRemote({ run: second.run, recording: recording({ S1: STEPS }), outDir: dirs.oneGone, approvedSets: second.sets, signResult: true }, {
      standInForCheck: async (options) => {
        gone = readdirSync(path.join(dirs.oneGone, "scenarios", "S1")).filter((name) => /^step-\d+\.png$/.test(name)).sort()[0]!;
        rmSync(path.join(dirs.oneGone, "scenarios", "S1", gone));
        return record(options.binding, "verified");
      },
    });
    const after = JSON.parse(readFileSync(path.join(dirs.oneGone, "result.json"), "utf8")) as RemoteResult;
    const missing = after.evidence.find((entry) => entry.path === `scenarios/S1/${gone}`);
    assert.ok(missing !== undefined, "the result does not name the picture that was taken away");
    const signed = held(dirs.oneGone, { bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsV2Sha256([two("a")]) }] });
    assert.deepEqual(signed.envelope.evidence.map((piece) => piece.reference), after.evidence.filter((entry) => entry !== missing).map((entry) => entry.id).sort());
    // What may leave of this run does not list the picture that was not signed, and every file it lists is there.
    // A submitter that takes its pictures from that list, each under the id the result gives it, hands a server
    // exactly what was signed: the whole check stands. With the unsigned list it would not.
    const leaving = filesThatMayLeave(after, { signed: signed.envelope });
    assert.deepEqual(leaving, ["result.json", ...after.evidence.filter((entry) => entry !== missing).map((entry) => entry.path), "envelope.json", "run-key.pub"]);
    for (const file of leaving) assert.ok(existsSync(path.join(dirs.oneGone, file)), file);
    const sent = (files: string[]) => new Map(after.evidence.filter((entry) => files.includes(entry.path)).map((entry) => [entry.id, existsSync(path.join(dirs.oneGone, entry.path)) ? readFileSync(path.join(dirs.oneGone, entry.path)) : Buffer.alloc(0)]));
    assert.deepEqual(signed.problems({ evidence: sent(leaving) }), []);
    assert.ok(filesThatMayLeave(after).includes(missing.path));
    assert.deepEqual(signed.problems({ evidence: sent(filesThatMayLeave(after)) }), [ENVELOPE_REFUSALS.evidenceMissing]);
  } finally {
    server.close();
  }
});

// ---- the command ----------------------------------------------------------------------------

test("the command signs only when asked by name, prints nothing of the key, and the private half is in nothing it wrote or printed", async () => {
  const dir = out();
  const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  // Loaded into the command's own process before it starts, for this test only: every Ed25519 key that process
  // makes is noted in a file outside the run's directory, so that it can be looked for in what the command left.
  const sink = path.join(dir, "keys-made-by-the-command");
  const watch = path.join(dir, "watch-keys.mjs");
  writeFileSync(watch, `import crypto from "node:crypto";\nimport { appendFileSync } from "node:fs";\nimport { syncBuiltinESMExports } from "node:module";\nconst make = crypto.generateKeyPairSync;\ncrypto.generateKeyPairSync = (type, options) => {\n  const pair = make(type, options);\n  if (type === "ed25519") appendFileSync(process.env.RP_TEST_KEYS_MADE, pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") + "\\n");\n  return pair;\n};\nsyncBuiltinESMExports();\n`);
  writeFileSync(sink, "");
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "", RP_TEST_KEYS_MADE: sink };
  const now = new Date();
  const file = (name: string, value: unknown) => (writeFileSync(path.join(dir, name), JSON.stringify(value)), path.join(dir, name));
  // Of the first format: known, signed, and never carried out, so that this needs no browser.
  const old = one("old-check");
  const sortedOld = [old];
  const args = (runId: string, outDir: string, more: string[]) => {
    const raw = request(NOWHERE, { runId });
    const statement = { bindingApprovalVersion: 1 as const, ...common(raw, snapshotOf(JOURNEY), now), bindingFormatVersion: 1, bindingCount: 1, bindingsSha256: bindingsSha256(sortedOld), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z" };
    return [
      "--import", "tsx", "--import", watch, cli, "run-remote", file(`request-${runId}.json`, raw),
      "--approvals", file(`approvals-${runId}.json`, approvalsFor(raw, now)),
      "--authority-keys", file("keys.json", { keys: [{ keyId: KEY_ID, publicKeyPem: controlPlane.publicKey.export({ type: "spki", format: "pem" }).toString() }] }),
      "--expect-run", runId, "--expect-workspace", WORKSPACE, "--expect-project", PROJECT,
      "--ledger", path.join(dir, "ledger"), "--recording", file("recording.json", recording()), "--out", outDir, "--allow-local-target",
      "--approved-checks", file(`checks-${runId}.json`, { statements: [{ ...statement, signature: signedBy(signedBindingStatement(statement)) }], bindings: sortedOld }),
      ...more,
    ];
  };
  mkdirSync(path.join(dir, "ledger"));
  const exec = (argv: string[]) =>
    promisify(execFile)(process.execPath, argv, { env, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (done) => ({ code: 0, text: done.stdout + done.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );

  // Not asked: the two files the command always wrote, no key made, and no word of signing.
  const plain = await exec(args(RUN, path.join(dir, "out-plain"), []));
  assert.equal(plain.code, 0, plain.text);
  assert.deepEqual(readdirSync(path.join(dir, "out-plain")).sort(), ["remote-run.json", "result.json"]);
  assert.equal(readFileSync(sink, "utf8"), "", "the command made a key without being asked to sign");
  assert.doesNotMatch(plain.text, /Signed with|envelope|run-key/i);

  // Asked: the key file and the envelope beside them, and the result is what a run with these checks writes.
  const SECOND = "a0000000-0000-4000-8000-000000000433";
  const outDir = path.join(dir, "out-signed");
  const done = await exec(args(SECOND, outDir, ["--sign-result"]));
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(readdirSync(outDir).sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
  assert.match(done.text, /^Signed with this run's own key: envelope\.json, beside the result, and the key's public half in run-key\.pub\. This shows the result was not altered after it was signed\. It is not trusted as a verdict for it\.$/m);
  assert.match(done.text, /^Verdict: unverified\./m);
  const key = readFileSync(path.join(outDir, RUN_KEY_FILE), "utf8");
  const envelope = JSON.parse(readFileSync(path.join(outDir, SIGNED_ENVELOPE_FILE), "utf8")) as ResultEnvelope;
  const resultBytes = readFileSync(path.join(outDir, "result.json"));
  const stored = { runId: SECOND, workspaceId: WORKSPACE, projectId: PROJECT, snapshots: DISPATCHED_SNAPSHOTS, bindingSets: [{ snapshotId: JOURNEY.id, bindingsSha256: bindingsSha256(sortedOld) }], runKey: runPublicKeyOf(key)! };
  assert.deepEqual(envelopeProblems(envelope, stored, resultBytes, new Map()), []);
  const result = JSON.parse(resultBytes.toString("utf8")) as RemoteResult;
  assert.deepEqual([result.formatVersion, result.verdictsTrusted, result.approvedChecks!.trusted], [2, false, false]);
  // Neither the key's public half nor the signature is printed; the private half is nowhere.
  assert.equal(done.text.includes(key) || done.text.includes(envelope.signature), false);
  const made = readFileSync(sink, "utf8").trim().split("\n");
  assert.equal(made.length, 1, "the command made one key for the run");
  const privateKey = crypto.createPrivateKey({ key: Buffer.from(made[0]!, "base64"), format: "der", type: "pkcs8" });
  assert.equal(String(crypto.createPublicKey(privateKey).export({ format: "jwk" }).x), key);
  holdsNoPrivateKey("what the command printed", Buffer.from(done.text, "utf8"), privateKey);
  for (const written of every(outDir)) holdsNoPrivateKey(written, readFileSync(path.join(outDir, written)), privateKey);

  // An output directory that already holds a key or an envelope (a file, a directory, a link that leads nowhere)
  // is refused in the engine's fixed words, with status 2, before the run is claimed: nothing is carried out,
  // nothing is added there, and the run is not used up.
  const THIRD = "a0000000-0000-4000-8000-000000000434";
  const notWritten = /^The run's public key could not be made or written to the output directory, which must hold no key and no envelope yet\. Nothing of the run was carried out\.$/m;
  const used: [string, (blocked: string) => void][] = [
    [RUN_KEY_FILE, (blocked) => mkdirSync(path.join(blocked, RUN_KEY_FILE, "kept"), { recursive: true })],
    [RUN_KEY_FILE, (blocked) => (mkdirSync(blocked), writeFileSync(path.join(blocked, RUN_KEY_FILE), "A".repeat(43)))],
    [SIGNED_ENVELOPE_FILE, (blocked) => (mkdirSync(blocked), writeFileSync(path.join(blocked, SIGNED_ENVELOPE_FILE), "{}"))],
    [SIGNED_ENVELOPE_FILE, (blocked) => (mkdirSync(blocked), symlinkSync(path.join(blocked, "nowhere"), path.join(blocked, SIGNED_ENVELOPE_FILE)))],
  ];
  const ledgerBefore = every(path.join(dir, "ledger"));
  for (const [index, [name, put]] of used.entries()) {
    const blocked = path.join(dir, `out-used-${index}`);
    put(blocked);
    const refused = await exec(args(THIRD, blocked, ["--sign-result"]));
    assert.equal(refused.code, 2, refused.text);
    assert.match(refused.text, notWritten);
    assert.equal(refused.text.includes(dir), false);
    assert.deepEqual(readdirSync(blocked), [name]);
  }
  assert.deepEqual(every(path.join(dir, "ledger")), ledgerBefore, "a run refused for its output directory was claimed");
  assert.equal(readFileSync(sink, "utf8").trim().split("\n").length, 1, "a key was made for a run that was refused");
  // Not asked to sign, a directory that holds those names is no reason to refuse: the command is as it was.
  // (Not run here: it would use the run up. The same run, asked to sign into a fresh directory, still starts.)
  const fresh = path.join(dir, "out-fresh");
  const started = await exec(args(THIRD, fresh, ["--sign-result"]));
  assert.equal(started.code, 0, started.text);
  assert.deepEqual(readdirSync(fresh).sort(), ["envelope.json", "remote-run.json", "result.json", "run-key.pub"]);
  // And a run starts once: asked again, it is refused for that, whatever the directory.
  const twice = await exec(args(THIRD, path.join(dir, "out-twice"), ["--sign-result"]));
  assert.equal(twice.code, 2, twice.text);
  assert.doesNotMatch(twice.text, notWritten);

  // A run that is claimed and then cannot write its key (something that is no file stands at the temporary name)
  // is said so by the run itself, in the same words and with status 2, before it carries anything out.
  const FOURTH = "a0000000-0000-4000-8000-000000000435";
  const blocked = path.join(dir, "out-blocked");
  mkdirSync(path.join(blocked, `.${RUN_KEY_FILE}.unfinished`, "kept"), { recursive: true });
  const refused = await exec(args(FOURTH, blocked, ["--sign-result"]));
  assert.equal(refused.code, 2, refused.text);
  assert.match(refused.text, notWritten);
  assert.equal(refused.text.includes(dir), false);
  assert.deepEqual(readdirSync(blocked), [`.${RUN_KEY_FILE}.unfinished`]);
});

// ---- who signs, and with what ------------------------------------------------------------------

test("one module makes a run's key and signs, the run alone uses it, the command's switch is off unless given, and nothing in the source reads a private key from a file or the environment", () => {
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
  const everywhere = (of: RegExp) => files.flatMap((file) => lines(file, of).map((line) => [path.relative(src, file), line])).sort((x, y) => (x[0]! < y[0]! ? -1 : x[0]! > y[0]! ? 1 : 0));
  const key = path.join(src, "remote", "run-key.ts");
  const runner = path.join(src, "remote", "run.ts");

  // What signs a result (envelope-signing.ts) is named in two lines of the source outside itself, both in the one
  // module that holds a run's key: where it is taken in, and where it is called, with the private half.
  assert.deepEqual(files.filter((file) => !file.endsWith("envelope-signing.ts")).flatMap((file) => lines(file, /envelope-signing|signResultEnvelope/).map((line) => [path.relative(src, file), line])), [
    [path.join("remote", "run-key.ts"), 'import { signResultEnvelope } from "./envelope-signing.ts";'],
    [path.join("remote", "run-key.ts"), "type Signed = Parameters<typeof signResultEnvelope>[0];"],
    [path.join("remote", "run-key.ts"), "const sign = (of: Signed) => signResultEnvelope(of, pair.privateKey);"],
  ]);
  // Everything that module reaches for: what makes a key, what reads a file, the envelope, what signs, and the
  // rule for which files may leave. No way of writing a file, and no other way of bringing anything in.
  assert.deepEqual([...without(key).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'][^"']+["'];?$/gm)].map((match) => match[0].trim()), [
    'import { generateKeyPairSync } from "node:crypto";',
    'import { constants } from "node:fs";',
    'import { lstat, open, realpath, type FileHandle } from "node:fs/promises";',
    'import path from "node:path";',
    'import { checkEnvelopeSignatureWithKeyText, runPublicKeyOf } from "./envelope.ts";',
    'import { signResultEnvelope } from "./envelope-signing.ts";',
    'import { filesThatMayLeave, type RemoteResult } from "./result.ts";',
  ]);
  assert.equal(without(key).match(/\bimport\s*\(|\brequire\s*\(|getBuiltinModule|createRequire/), null);
  // The private half is named once in it: where it signs. Nothing there writes, prints, reads the environment,
  // or writes a key out in any form but the public half's one text.
  assert.deepEqual(lines(key, /privateKey|\.export\(|generateKeyPair/), [
    'import { generateKeyPairSync } from "node:crypto";',
    'const pair = generateKeyPairSync("ed25519");',
    'const publicKey = String(pair.publicKey.export({ format: "jwk" }).x);',
    "const sign = (of: Signed) => signResultEnvelope(of, pair.privateKey);",
  ]);
  assert.doesNotMatch(without(key), /writeFile|appendFile|createWriteStream|console\.|process\.|O_WRONLY|O_RDWR|O_CREAT|trusted|verdict/i);
  // Nothing in the source reads a private key: none is made from text or from a file, and a private half is
  // named in two lines of the whole source. One is above. The other makes a pair on another curve, for a
  // certificate that is shown to a browser: not a run's key, and held by the tests of the module it is in.
  const privateHalves = everywhere(/createPrivateKey|PRIVATE KEY|privateKey|private_key|PRIVATE_KEY|generateKeyPair\b|generateKeyPair\(/);
  const forACertificate = (line: string) => line === 'const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;';
  assert.equal(privateHalves.filter(([, line]) => forACertificate(line!)).length, 1);
  assert.deepEqual(privateHalves.filter(([, line]) => !forACertificate(line!)), [[path.join("remote", "run-key.ts"), "const sign = (of: Signed) => signResultEnvelope(of, pair.privateKey);"]]);
  // And a key pair is made in those two places and no other; an Ed25519 pair, in the one.
  assert.equal(everywhere(/generateKeyPairSync\(/).length, 2);
  assert.deepEqual(everywhere(/generateKeyPairSync\("ed25519"/), [[path.join("remote", "run-key.ts"), 'const pair = generateKeyPairSync("ed25519");']]);
  assert.doesNotMatch(files.map(without).join("\n"), /createPrivateKey|createSign\b/);

  // The module is used by the run and named by the command, in these lines and no others: the run makes the key
  // and has the result signed; the command only knows the two errors, to print their fixed words.
  assert.deepEqual(everywhere(/run-key(\.[cm]?[jt]s)?["'`]|makeRunKey|envelopeFor|RunKeyNotWritten|RemoteResultNotSigned/).filter(([file]) => file !== path.join("remote", "run-key.ts")), [
    ["cli.ts", 'import { RemoteResultNotSigned, RunKeyNotWritten } from "./remote/run-key.ts";'],
    ["cli.ts", "console.error(new RunKeyNotWritten().message);"],
    ["cli.ts", "if (error instanceof RemoteRunNotWritten || error instanceof RunKeyNotWritten || error instanceof RemoteResultNotSigned) {"],
    [path.join("remote", "run.ts"), 'import { makeRunKey, RemoteResultNotSigned, RunKeyNotWritten, type RunKey } from "./run-key.ts";'],
    [path.join("remote", "run.ts"), "if ((await there(RUN_KEY_FILE)) || (await there(SIGNED_ENVELOPE_FILE))) throw new RunKeyNotWritten();"],
    [path.join("remote", "run.ts"), "runKey = makeRunKey({ runId: request.runId, workspaceId: request.workspaceId, projectId: request.projectId, snapshots: snapshots.map((snapshot) => ({ id: snapshot.id, sha256: snapshot.sha256 })), bindingSets });"],
    [path.join("remote", "run.ts"), "throw new RunKeyNotWritten();"],
    [path.join("remote", "run.ts"), "const statement = await runKey.envelopeFor({ result: written, outDir: options.outDir });"],
    [path.join("remote", "run.ts"), "throw error instanceof RemoteResultNotSigned ? new RemoteResultNotSigned() : new RemoteRunNotWritten();"],
  ]);
  // The run signs only where it is told to, by exactly `true`; what it signs are the bytes read back from the
  // file it has just written; and it still says false of trust in its one place.
  assert.deepEqual(lines(runner, /signResult/), ["signResult?: boolean;", "if (options.signResult === true) {"]);
  assert.deepEqual(lines(runner, /const written|written\.equals|result: written/), [
    'const written = await readFile(unfinished("result.json"));',
    'if (!written.equals(Buffer.from(files[1]![1], "utf8"))) throw new RemoteRunNotWritten();',
    "const statement = await runKey.envelopeFor({ result: written, outDir: options.outDir });",
  ]);
  assert.equal((without(runner).match(/verdictsTrusted: false,/g) ?? []).length, 1);
  // Each of the two files a signed run adds is made new at its temporary name, or not at all; and the key hears
  // that it was asked before it looks at what it was handed.
  assert.deepEqual(lines(runner, /flag:/), ['await writeFile(unfinished(name), text, { flag: "wx" });']);
  // What cannot be asked about, for any reason but that it is not there, counts as there.
  assert.deepEqual(lines(runner, /const there = /), ['const there = (name: string) => lstat(at(name)).then(() => true, (error: { code?: string }) => (error?.code === "ENOENT" ? false : true));']);
  assert.deepEqual(lines(key, /asked|= of;/), ["let asked = false;", "const again = asked;", "asked = true;", 'if (again) throw new Error("asked twice");', "const { result, outDir } = of;"]);
  // The command looks for a key or an envelope already there before it claims the run, and what it cannot ask
  // about, for any reason but that it is not there, counts as there.
  assert.deepEqual(lines(path.join(src, "cli.ts"), /const there = /), ['const there = await lstat(path.join(values.out!, name)).then(() => true, (error: { code?: string }) => error?.code !== "ENOENT");']);
  const command = without(path.join(src, "cli.ts"));
  assert.ok(command.indexOf("for (const name of [RUN_KEY_FILE, SIGNED_ENVELOPE_FILE]) {") > 0 && command.indexOf("for (const name of [RUN_KEY_FILE, SIGNED_ENVELOPE_FILE]) {") < command.indexOf("const startable = authoriseForExecution("));
  // The command: the switch is a flag that is false unless given, read as exactly true, and handed on only then.
  assert.deepEqual(lines(path.join(src, "cli.ts"), /sign-result|signResult/), [
    "[--approved-checks <file>] [--sign-result]",
    "--sign-result has the run make a key of its own and sign its result",
    "--sign-result, when the key could not be written or the result",
    '"sign-result": { type: "boolean", default: false },',
    'const signResult = values["sign-result"] === true;',
    "if (signResult) {",
    "const run = await runRemote({ run: startable, recording, manifest: targetManifest, outDir: values.out!, ...(approvedSets === undefined ? {} : { approvedSets }), ...(signResult ? { signResult } : {}), ...(inventoryAfter === undefined ? {} : { inventoryAfter }) });",
    "if (signResult) console.log(\"Signed with this run's own key: envelope.json, beside the result, and the key's public half in run-key.pub. This shows the result was not altered after it was signed. It is not trusted as a verdict for it.\");",
  ]);
  // Nothing in the source contacts a server for any of this: the three modules a signed run adds to reach for no network.
  for (const file of [key, path.join(src, "remote", "envelope-signing.ts"), path.join(src, "remote", "envelope.ts")]) assert.doesNotMatch(without(file), /node:(http|https|net|tls|dgram|dns)|\bfetch\s*\(|Authorization|credential/i, path.relative(src, file));
});
