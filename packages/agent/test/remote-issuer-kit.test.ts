// The issuer kit (docs/design/TRUSTED-BINDING.md, "The issuer kit"): the engine's own texts that a control plane
// signs for a run, and the engine's own acceptance of them, built into one file for a control plane to carry, so
// that they are not written a second time. This test builds it, holds the built file to a hash and to the issuer
// vectors, and holds what is built through it to the engine's real acceptance. Used by no run.
//
// The keys made here are thrown away with the test. Every id, address and name is made up.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { authoriseForExecution, authoriseRemoteRun, memoryLedger, trustedKeysOf, type Approval } from "../src/remote/authority.ts";
import type { BindingApproval } from "../src/remote/binding.ts";
import { AFTER_REFUSALS, authoriseBindingsOfEitherVersion, interpretationOf, questionsOf } from "../src/remote/binding-v2.ts";
import { checkIssued, ISSUER_REFUSALS } from "../src/remote/issuer-kit.ts";
import { admitRemoteRun, RemoteRequestRefused, unsupported as unsupportedOfRequest } from "../src/remote/request.ts";
import { unsupported } from "../src/remote/run.ts";
import { buildIssuerKit } from "../scripts/build-issuer-kit.mts";
import { ISSUER_VECTORS_VERSION, issuerVectors, issuerVectorsFile, issuerVectorsText, type IssuerVector } from "./vectors/issuer-cases.ts";
import { pairOf, sealed } from "./read-after-journey-pair.ts";

// Built beside this package's own modules, so that the schema library it leaves outside is found as it is here.
const dir = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".kit-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "issuer-kit.mjs");
const pinned = readFileSync(new URL("./vectors/issuer-kit-v1.sha256", import.meta.url), "utf8").trim();
const vectorsFile = new URL(`./vectors/${issuerVectorsFile(ISSUER_VECTORS_VERSION)}`, import.meta.url);
const written = readFileSync(vectorsFile, "utf8");
type VectorsFile = { issuerVectorsVersion: number; refusals: Record<string, string>; vectors: IssuerVector[] };

test("the built kit is these exact bytes: a change of what it carries is seen, and a control plane must take the new file", async () => {
  await buildIssuerKit(file);
  const first = readFileSync(file, "utf8");
  await buildIssuerKit(file);
  assert.equal(readFileSync(file, "utf8"), first, "built twice, it differs");
  assert.equal(createHash("sha256").update(first, "utf8").digest("hex"), pinned, "the built kit is other bytes than the pinned ones. Either something it carries has changed, or the builder has (another version of esbuild writes other bytes for the same source). Find out which before anything else. Then write the new hash to test/vectors/issuer-kit-v1.sha256, and hand the control plane the new file");
});

/** What the kit hands on, and no more. A name added here is a decision about what a control plane is given. */
const HANDED = ["APPROVAL_VERSION", "Approval", "BINDING_APPROVAL_VERSION", "BINDING_FORMAT_VERSION_2", "BindingApproval", "BindingV2", "ISSUER_REFUSALS", "REMOTE_REQUEST_VERSION", "RemoteRunRequest", "bindingsV2Sha256", "checkIssued", "scopeSha256", "sha256Hex", "signedBindingStatement", "signedStatement"];

test("the built kit signs nothing and reads no file: it hands on these names, reaches for the schema library and node:crypto, and for nothing else", async () => {
  await buildIssuerKit(file);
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
  // Of node:crypto it takes what hashes, what reads a public key and what verifies. Nothing that makes a
  // signature or a key, or reads a private one.
  const taken = named.filter((match) => match![2] === "node:crypto").flatMap((match) => match![1]!.split(",").map((name) => name.trim().split(/\s+as\s+/)[0]!));
  assert.deepEqual([...new Set(taken)].sort(), ["createHash", "createPublicKey", "verify"]);
  // It holds no call that signs, by any name, and nothing that makes or reads a private key.
  for (const way of [/\bsign\s*\(/, /sign\(/, /createSign/, /createPrivateKey/, /generateKeyPair/, /privateKey/, /\.sign\b/]) assert.ok(!way.test(text), String(way));
  // It reads no file and keeps no ledger: nothing of the file system, under either of its names, and none of what the engine does with it.
  for (const way of [/node:fs/, /["']fs["']/, /["']fs\/promises["']/, /readFile|writeFile|statSync/, /directoryLedger|memoryLedger|loadTrustedKeys|loadRemoteRequest|authoriseForExecution/]) assert.ok(!way.test(text), String(way));
  // And nothing is loaded as it runs, by any of the ways there are.
  for (const way of [/\bimport\s*\(/, /\brequire\s*\(/, /getBuiltinModule/, /createRequire/, /import\.meta/, /\bprocess\b/, /\beval\s*\(/, /\bFunction\s*\(/, /\bfetch\s*\(/, /node:(?!crypto")/]) assert.ok(!way.test(text), String(way));
});

// The schema library is left outside the built file, so the pinned hash does not hold it, and what an id or a time
// may be is the library's rule. This is the library the kit was built and tested with.
const SCHEMA_LIBRARY = { name: "zod", testedWith: "4.6.7", range: "^4.6.7" };

test("the schema library the kit is left to find is the one it was tested with", () => {
  const require = createRequire(import.meta.url);
  const installed = JSON.parse(readFileSync(require.resolve(`${SCHEMA_LIBRARY.name}/package.json`), "utf8")) as { version: string };
  const named = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  assert.equal(named.dependencies[SCHEMA_LIBRARY.name], SCHEMA_LIBRARY.range);
  assert.equal(installed.version, SCHEMA_LIBRARY.testedWith, "another version of the schema library is installed than the one the issuer kit was tested with. The kit's pinned hash does not hold the library. If the test of every issuer vector passes with this version, the rules are as they were: write the version here, and tell the control plane which version the kit now stands with");
});

test("the issuer vectors are what the engine answers, to the byte, and the file is the one that was pinned", () => {
  assert.equal(issuerVectorsText(), written);
  const pinnedVectors = readFileSync(new URL("./vectors/issuer-v1.sha256", import.meta.url), "utf8").trim();
  assert.equal(createHash("sha256").update(readFileSync(vectorsFile)).digest("hex"), pinnedVectors, "the file of vectors is other bytes than the pinned ones. The vectors of a version are not written again once merged: a control plane is held to them. A rule that has changed needs a new version, with a file of its own");
  const { vectors } = issuerVectors();
  assert.equal(new Set(vectors.map((vector) => vector.name)).size, vectors.length);
  // Each name says what the engine answers, and both answers are there.
  for (const vector of vectors) assert.equal(vector.finding.ok, vector.name.startsWith("accepted: "), vector.name);
  assert.ok(vectors.filter((vector) => vector.finding.ok).length >= 5 && vectors.filter((vector) => !vector.finding.ok).length >= 15);
});

const handed = (vector: IssuerVector) => ({ request: vector.request, approvals: vector.approvals, approvedChecks: vector.approvedChecks, keyId: vector.keyId, publicKeyPem: vector.publicKeyPem, now: new Date(vector.now), allowLocalTarget: vector.allowLocalTarget, ...(vector.expected === undefined ? {} : { expected: vector.expected }) });

test("the built kit gives the engine's answers for every issuer vector, read back from the file, and writes the texts the vectors hold", async () => {
  await buildIssuerKit(file);
  const kit = await import(pathToFileURL(file).href);
  const read = JSON.parse(written) as VectorsFile;
  assert.equal(read.issuerVectorsVersion, ISSUER_VECTORS_VERSION);
  assert.deepEqual(kit.ISSUER_REFUSALS, read.refusals);
  for (const vector of read.vectors) {
    assert.deepEqual(kit.checkIssued(handed(vector)), vector.finding, vector.name);
    assert.deepEqual(checkIssued(handed(vector)), vector.finding, vector.name);
    assert.equal(kit.scopeSha256(vector.request), vector.built.scopeSha256, vector.name);
    if (Array.isArray(vector.approvals)) assert.deepEqual(vector.approvals.map(({ signature: _signature, ...statement }) => kit.signedStatement(statement)), vector.built.approvalTexts, vector.name);
    const checks = vector.approvedChecks as { statements: Record<string, unknown>[]; bindings: { snapshotId: string }[] } | undefined;
    assert.deepEqual((checks?.statements ?? []).map(({ signature: _signature, ...statement }) => kit.signedBindingStatement(statement)), vector.built.statementTexts, vector.name);
    // Where the engine accepts, each set's hash is the kit's hash of the bindings handed in for that snapshot.
    if (vector.finding.ok) for (const set of vector.built.sets) assert.equal(kit.bindingsV2Sha256(checks!.bindings.filter((binding) => binding.snapshotId === set.snapshotId).map((binding) => kit.BindingV2.parse(binding))), set.bindingsSha256, vector.name);
  }
});

/**
 * What the `run-remote` command would answer, by the engine's own functions in the command's sequence (cli.ts):
 * the request admitted, what the engine cannot yet do, the keys, the approvals and the statements checked, the
 * run made startable (with a ledger kept in memory, new each time), and the statements checked again for the
 * run as it starts. Each of the three files is what its JSON reads back as. The command's caller always names
 * the run it asked for: where a vector names none, the request's own.
 */
function commandSays(vector: IssuerVector): { ok: true } | { ok: false; reasons: string[] } {
  const read = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
  const now = new Date(vector.now);
  try {
    const admitted = admitRemoteRun(read(vector.request), now, { allowLocalTarget: vector.allowLocalTarget });
    const cannot = unsupported(admitted);
    if (cannot.length > 0) throw new RemoteRequestRefused(cannot);
    const trusted = trustedKeysOf({ keys: [{ keyId: vector.keyId, publicKeyPem: vector.publicKeyPem }] });
    const evidence = read(vector.approvals);
    const checks = vector.approvedChecks === undefined ? undefined : read(vector.approvedChecks);
    if (checks !== undefined) authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitted, evidence, trusted, now), checks, trusted, now);
    const { runId, workspaceId, projectId } = admitted.request;
    const startable = authoriseForExecution(admitted, evidence, trusted, { expected: vector.expected ?? { runId, workspaceId, projectId }, ledger: memoryLedger(), now });
    if (checks !== undefined) authoriseBindingsOfEitherVersion(startable, checks, trusted, now);
    return { ok: true };
  } catch (error) {
    if (error instanceof RemoteRequestRefused) return { ok: false, reasons: error.reasons };
    throw error;
  }
}

/** The one case in which the kit is stricter than the engine, by its design: see `ISSUER_REFUSALS.noChecks`. */
const STRICTER_THAN_THE_ENGINE = "refused: no approved checks handed in at all";

test("for every vector the kit answers what the run-remote command would, by the engine's own functions in the command's sequence and with the run made startable; but for the one case in which the kit is stricter", () => {
  // What the engine cannot yet do is asked by the command and by the kit with one function, written in one place.
  assert.equal(unsupported, unsupportedOfRequest);
  const { vectors } = JSON.parse(written) as VectorsFile;
  let stricter = 0;
  for (const vector of vectors) {
    const command = commandSays(vector);
    if (vector.name === STRICTER_THAN_THE_ENGINE) {
      stricter += 1;
      assert.equal(vector.approvedChecks, undefined, vector.name);
      assert.deepEqual(command, { ok: true }, vector.name);
      assert.deepEqual(vector.finding, { ok: false, reasons: [ISSUER_REFUSALS.noChecks] }, vector.name);
      continue;
    }
    assert.deepEqual(vector.finding, command, vector.name);
    assert.deepEqual(checkIssued(handed(vector)), command, vector.name);
  }
  assert.equal(stricter, 1);
  // Among them, a request the command refuses for what the engine cannot yet do, though every statement for it stands.
  const twoHosts = vectors.find((vector) => vector.name.startsWith("refused: a second allowed host, which a run cannot yet reach"))!;
  assert.deepEqual(twoHosts.finding, { ok: false, reasons: ["target.allowedHosts names hosts besides the target's own (files.example.test). A run can reach only its target's origin for now."] });
});

// ---- built through the kit, signed here with a key of the test's own, and handed to the engine itself ----

const RUN = { runId: "3e1f5a7c-9b2d-4e6f-8a0c-2b4d6f8a0c1e", workspaceId: "6c8e0a2c-4e6f-4b1d-9f3a-5c7e9a1c3e5f", projectId: "1d3f5b7d-9f1b-4d5f-a7c9-e1a3c5e7a9c1" };
const SNAPSHOT = "b0000000-0000-4000-8000-000000000001";
const CRITERIA = "The number of items listed is 4.\n\nThe number of items shown as closed is 3.\n";
const NOW = new Date("2026-12-01T12:00:00.000Z");
const signedWith = (key: KeyObject) => (text: string) => sign(null, Buffer.from(text, "utf8"), key).toString("base64url");
const pemOf = (key: KeyObject) => String(key.export({ format: "pem", type: "spki" }));

type Kit = typeof import("../src/remote/issuer-kit.ts");
/** A whole run's worth, as a control plane would make it: every text and hash from the kit, every signature from `signer`. */
function issue(kit: Kit, signer: (text: string) => string, over: { keyId?: string; baseUrl?: string; host?: string; hosts?: string[]; issuedAt?: string; expiresAt?: string; statementRunId?: string; checks?: { criteria: string; bindings: unknown[] } } = {}) {
  const keyId = over.keyId ?? "throwaway-1";
  const criteria = over.checks?.criteria ?? CRITERIA;
  const request = {
    requestVersion: kit.REMOTE_REQUEST_VERSION,
    ...RUN,
    target: { baseUrl: over.baseUrl ?? "https://target.example.test/", allowedHosts: over.hosts ?? [over.host ?? "target.example.test"] },
    criteria: [{ id: SNAPSHOT, content: criteria, sha256: kit.sha256Hex(criteria), approvedBy: "user:2f4a6c8e-0b1d-4f3a-9c5e-7a9c1e3a5c7e", approvedAt: "2026-12-01T08:00:00.000Z" }],
    limits: { maxUsd: 0, maxScenarios: 1, maxMinutes: 10 },
  };
  const snapshot = request.criteria[0]!;
  const common = { keyId, workspaceId: RUN.workspaceId, projectId: RUN.projectId, runId: over.statementRunId ?? RUN.runId, targetOrigin: new URL(request.target.baseUrl).origin, scopeSha256: kit.scopeSha256(request), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256 };
  const times = { approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt, issuedAt: over.issuedAt ?? "2026-12-01T11:59:30.000Z", expiresAt: over.expiresAt ?? "2026-12-01T12:30:00.000Z" };
  const approval: Omit<Approval, "signature"> = { approvalVersion: kit.APPROVAL_VERSION, ...common, ...times };
  const bindings = over.checks?.bindings.map((binding) => kit.BindingV2.parse(binding)) ?? [
    { id: "items-listed", quoted: "The number of items listed is 4.", value: "4", testid: "items-listed", seen: ["items-closed", "3"] },
    { id: "items-closed", quoted: "The number of items shown as closed is 3.", value: "3", testid: "items-closed", seen: ["items-listed", "4"] },
  ].map((given) => {
    const start = CRITERIA.indexOf(given.quoted);
    const at = given.quoted.lastIndexOf(given.value);
    const reading = (testid: string) => ({ path: "/list", locator: { by: "testid", value: testid }, valueKind: "number", unit: "plain" });
    const draft = kit.BindingV2.parse({
      formatVersion: kit.BINDING_FORMAT_VERSION_2, id: given.id, snapshotId: SNAPSHOT, snapshotSha256: snapshot.sha256, quote: { start, end: start + given.quoted.length },
      locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 }, setup: { kind: "fresh-browser" },
      steps: [{ kind: "see", reading: reading(given.seen[0]!), expected: { from: "literal", value: given.seen[1]! } }],
      observation: reading(given.testid), expected: { start: at, end: at + given.value.length, value: given.value },
      comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" }, confirmations: [],
      safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64),
    });
    // The text an approver is shown is the approval kit's to render; here the engine's own modules stand in for it.
    const questions = questionsOf(draft, CRITERIA);
    assert.ok(questions.ok);
    const confirmed = kit.BindingV2.parse({ ...draft, confirmations: questions.questions });
    const rendered = interpretationOf(confirmed, CRITERIA);
    assert.ok(rendered.ok);
    return kit.BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
  });
  const statement: Omit<BindingApproval, "signature"> = { bindingApprovalVersion: kit.BINDING_APPROVAL_VERSION, ...common, bindingFormatVersion: kit.BINDING_FORMAT_VERSION_2, bindingCount: bindings.length, bindingsSha256: kit.bindingsV2Sha256(bindings), ...times };
  return {
    request,
    approvals: [kit.Approval.parse({ ...approval, signature: signer(kit.signedStatement(approval)) })],
    approvedChecks: { statements: [kit.BindingApproval.parse({ ...statement, signature: signer(kit.signedBindingStatement(statement)) })], bindings },
    keyId,
  };
}

test("texts built through the built kit and signed with a throwaway key pass the engine's real acceptance: the criteria approval, a set of format version 2, and the start of the run", async () => {
  await buildIssuerKit(file);
  const kit = (await import(pathToFileURL(file).href)) as Kit;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const issued = issue(kit, signedWith(privateKey));
  const trusted = trustedKeysOf({ keys: [{ keyId: issued.keyId, publicKeyPem: pemOf(publicKey) }] });
  // As the `run-remote` command does it: admitted, the approvals and the statements checked, then the run claimed.
  const admitted = admitRemoteRun(issued.request, NOW);
  const sets = authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitted, issued.approvals, trusted, NOW), issued.approvedChecks, trusted, NOW);
  assert.equal(sets.length, 1);
  assert.equal(sets[0]!.formatVersion, 2);
  assert.equal(sets[0]!.bindingsSha256, issued.approvedChecks.statements[0]!.bindingsSha256);
  assert.deepEqual(sets[0]!.bindings.map((binding) => binding.id), ["items-closed", "items-listed"]);
  const startable = authoriseForExecution(admitted, issued.approvals, trusted, { expected: RUN, ledger: memoryLedger(), now: NOW });
  assert.equal(startable.snapshots[0]!.authority.keyId, issued.keyId);
  assert.equal(authoriseBindingsOfEitherVersion(startable, issued.approvedChecks, trusted, NOW).length, 1);
  // And the kit's own answer is the same yes, asked twice: it claims nothing.
  const asked = { ...issued, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false, expected: RUN };
  assert.deepEqual(kit.checkIssued(asked), { ok: true });
  assert.deepEqual(kit.checkIssued(asked), { ok: true });
  // A target on this machine stands only where that is allowed, for the kit as for the engine.
  const local = issue(kit, signedWith(privateKey), { baseUrl: "http://localhost:3970/", host: "localhost:3970" });
  assert.deepEqual(kit.checkIssued({ ...local, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: true }), { ok: true });
  assert.equal(kit.checkIssued({ ...local, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false }).ok, false);
  assert.equal(kit.checkIssued({ ...local, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: "true" }).ok, false);
  assert.throws(() => admitRemoteRun(local.request, NOW));
  assert.equal(authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitRemoteRun(local.request, NOW, { allowLocalTarget: true }), local.approvals, trusted, NOW), local.approvedChecks, trusted, NOW).length, 1);
});

test("checkIssued refuses, with reasons and without throwing: a wrong key, an unknown key id, an altered check, a dropped check, an expired statement, another run, and anything that is not what it asks for", async () => {
  await buildIssuerKit(file);
  const kit = (await import(pathToFileURL(file).href)) as Kit;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const issued = issue(kit, signedWith(privateKey));
  const good = { ...issued, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false };
  assert.deepEqual(kit.checkIssued(good), { ok: true });
  const refused = (input: unknown, saying: RegExp | string, name: string) => {
    for (const check of [kit.checkIssued, checkIssued]) {
      let finding: ReturnType<typeof checkIssued>;
      assert.doesNotThrow(() => (finding = check(input as never)), name);
      assert.equal(finding!.ok, false, name);
      const reasons = (finding! as { reasons: string[] }).reasons;
      assert.ok(Array.isArray(reasons) && reasons.length > 0 && reasons.every((reason) => typeof reason === "string" && reason.length > 0), name);
      if (typeof saying === "string") assert.deepEqual(reasons, [saying], name);
      else assert.ok(reasons.some((reason) => saying.test(reason)), `${name}: ${reasons.join(" | ")}`);
    }
  };
  // A wrong key: the public half of another, and statements signed with another.
  refused({ ...good, publicKeyPem: pemOf(other.publicKey) }, /signature that does not verify/, "another public key");
  refused({ ...issue(kit, signedWith(other.privateKey)), publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false }, /signature that does not verify/, "signed with another key");
  refused({ ...good, approvedChecks: issue(kit, signedWith(other.privateKey)).approvedChecks }, /binding statement 1 has a signature that does not verify/, "the checks' statement signed with another key");
  // An unknown key id, either way round.
  refused({ ...good, keyId: "throwaway-2" }, /names a key that is not trusted \("throwaway-1"\)/, "the key under another id");
  refused({ ...issue(kit, signedWith(privateKey), { keyId: "throwaway-9" }), keyId: "throwaway-1", publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false }, /names a key that is not trusted \("throwaway-9"\)/, "statements naming another id");
  // An altered check, and a dropped one.
  const [first, second] = issued.approvedChecks.bindings;
  refused({ ...good, approvedChecks: { ...issued.approvedChecks, bindings: [{ ...first!, expected: { ...first!.expected, value: "5" } }, second] } }, /binding 1 is refused because/, "an expected value altered");
  refused({ ...good, approvedChecks: { ...issued.approvedChecks, bindings: [{ ...first!, drawing: { within: 60 } }, second] } }, /binding 1 is refused because|not the set its statement covers/, "a drawing time altered");
  refused({ ...good, approvedChecks: { ...issued.approvedChecks, bindings: [first] } }, /covers 2 bindings, and 1 was presented/, "a check dropped");
  refused({ ...good, approvedChecks: { ...issued.approvedChecks, statements: [{ ...issued.approvedChecks.statements[0]!, bindingCount: 1 }], bindings: [first] } }, /binding statement 1 has a signature that does not verify/, "a check dropped and the count rewritten");
  // An expired statement, and one not yet good.
  refused({ ...good, now: new Date("2026-12-01T12:30:00.000Z") }, /it has expired/, "expired");
  refused({ ...good, now: new Date("2026-12-02T12:00:00.000Z") }, /it has expired/, "a day later");
  refused({ ...good, now: new Date("2026-12-01T11:00:00.000Z") }, /dated in the future/, "an hour early");
  // Another run: statements for another run than the request, and a request for another run than was expected.
  refused({ ...issue(kit, signedWith(privateKey), { statementRunId: "9a7c5e3a-1c9e-4a7c-8e5a-3c1e9a7c5e3a" }), publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false }, /it is for another run/, "statements for another run");
  refused({ ...good, expected: { ...RUN, runId: "9a7c5e3a-1c9e-4a7c-8e5a-3c1e9a7c5e3a" } }, "the request is for a run this engine was not asked to do", "another run than expected");
  refused({ ...good, expected: { runId: RUN.runId } }, ISSUER_REFUSALS.expected, "an expected run of one id");
  refused({ ...good, expected: null }, ISSUER_REFUSALS.expected, "an expected run that is nothing");
  // No approved checks at all: the engine would take such a run as one with none, and the kit does not.
  refused({ ...good, approvedChecks: undefined }, ISSUER_REFUSALS.noChecks, "no approved checks");
  // What is no key: a private key, a key of another kind, text, nothing.
  refused({ ...good, publicKeyPem: String(privateKey.export({ format: "pem", type: "pkcs8" })) }, 'Trusted key "throwaway-1" is not a public key in PEM form.', "a private key");
  refused({ ...good, publicKeyPem: pemOf(generateKeyPairSync("x25519").publicKey) }, 'Trusted key "throwaway-1" is not an Ed25519 public key.', "a key of another kind");
  refused({ ...good, publicKeyPem: "-----BEGIN PUBLIC KEY-----\nnothing\n-----END PUBLIC KEY-----\n" }, 'Trusted key "throwaway-1" could not be read as a public key.', "no key in PEM clothing");
  for (const wrong of [undefined, null, "", 7, {}, publicKey]) refused({ ...good, publicKeyPem: wrong }, ISSUER_REFUSALS.key, `a key that is ${String(wrong)}`);
  for (const wrong of [undefined, null, "", "has a space", "line\nbreak", 7, {}]) refused({ ...good, keyId: wrong }, ISSUER_REFUSALS.key, `a key id that is ${String(wrong)}`);
  // A time that is no date.
  for (const wrong of [undefined, null, "2026-12-01T12:00:00.000Z", NOW.getTime(), new Date(Number.NaN), { getTime: () => NOW.getTime() }]) refused({ ...good, now: wrong }, ISSUER_REFUSALS.now, `a time that is ${String(wrong)}`);
  // Anything at all, in any place.
  for (const wrong of [undefined, null, 0, "", "text", [], () => 1, Symbol("s"), 10n]) refused(wrong, /./, `handed ${String(wrong)}`);
  const garbage: unknown[] = [undefined, null, 0, "", "{}", [], {}, [null], { statements: 1, bindings: 2 }, { statements: [null], bindings: [null] }, new Map(), () => 1, Symbol("s"), 10n, Number.NaN];
  for (const wrong of garbage) {
    for (const place of ["request", "approvals", "approvedChecks"] as const) refused({ ...good, [place]: wrong }, /./, `${place} that is ${String(typeof wrong === "symbol" ? "a symbol" : JSON.stringify(wrong, (_key, value: unknown) => (typeof value === "bigint" ? "a bigint" : value)))}`);
  }
  // What the engine cannot yet do: a second allowed host, though every statement is signed for exactly that request.
  const twoHosts = issue(kit, signedWith(privateKey), { hosts: ["target.example.test", "cdn.example.test"] });
  refused({ ...twoHosts, publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false }, "target.allowedHosts names hosts besides the target's own (cdn.example.test). A run can reach only its target's origin for now.", "a second allowed host");
  // What is checked is what would be written. A request whose limits are not its own but its prototype's has
  // none once written; a member that is not written at all is not there for the engine either.
  const { limits, ...withoutLimits } = issued.request;
  const inherited = Object.assign(Object.create({ limits }) as object, withoutLimits);
  assert.deepEqual((inherited as typeof issued.request).limits, limits);
  refused({ ...good, request: inherited }, /^limits: /, "limits that are inherited");
  refused({ ...good, request: { ...issued.request, toJSON: () => ({}) } }, /./, "a request that writes itself as something else");
  for (const wrong of [() => 1, Symbol("s"), 10n]) for (const place of ["request", "approvals", "approvedChecks"] as const) refused({ ...good, [place]: wrong }, ISSUER_REFUSALS.written, `${place} that cannot be written`);
  const circular: Record<string, unknown> = { ...issued.request };
  circular.self = circular;
  refused({ ...good, request: circular }, ISSUER_REFUSALS.written, "a request that holds itself");
  // What is written and read back is what is checked, and a yes for it: dates in place of texts are written as texts.
  assert.deepEqual(kit.checkIssued({ ...good, request: { ...issued.request, criteria: [{ ...issued.request.criteria[0]!, approvedAt: new Date(issued.request.criteria[0]!.approvedAt) }] } }), { ok: true });
  // The time is read once, by the standard way of reading a date. A date that answers for itself, and answers
  // an earlier time each time or a time before the statements expired, is not believed.
  const lying = (really: string, says: () => number) => Object.defineProperty(new Date(really), "getTime", { value: says });
  refused({ ...good, now: lying("2026-12-01T12:30:00.000Z", () => NOW.getTime()) }, /it has expired/, "a time that says it is earlier than it is");
  let asked = 0;
  refused({ ...good, now: lying("2026-12-02T12:00:00.000Z", () => (asked++ === 0 ? Number.NaN : NOW.getTime())) }, /it has expired/, "a time that answers differently each time");
  assert.deepEqual(kit.checkIssued({ ...good, now: lying(NOW.toISOString(), () => Number.NaN) }), { ok: true });
  assert.deepEqual(kit.checkIssued({ ...good, now: lying(NOW.toISOString(), () => { throw new Error("time"); }) }), { ok: true });
  // What is thrown at it may itself throw when it is asked what it is. The fixed words, and no throw.
  const hostile = () => new Proxy({}, { getPrototypeOf: () => { throw new Error("what am I"); }, get: () => { throw new Error("read"); } });
  refused(Object.defineProperty({ ...good }, "request", { enumerable: true, get: () => { throw hostile(); } }), ISSUER_REFUSALS.unknown, "a request whose reading throws something that throws");
  for (const place of ["keyId", "publicKeyPem", "now", "allowLocalTarget", "expected", "approvals", "approvedChecks"] as const) refused(Object.defineProperty({ ...good }, place, { enumerable: true, get: () => { throw hostile(); } }), ISSUER_REFUSALS.unknown, `${place} whose reading throws something that throws`);
  const throwsHostile = () => new Proxy({}, { get: () => { throw hostile(); }, ownKeys: () => { throw hostile(); }, has: () => { throw hostile(); }, getPrototypeOf: () => { throw hostile(); }, getOwnPropertyDescriptor: () => { throw hostile(); } });
  for (const place of ["request", "approvals", "approvedChecks", "keyId", "publicKeyPem", "now", "expected"] as const) refused({ ...good, [place]: throwsHostile() }, /./, `${place} that throws something that throws`);
  refused(throwsHostile(), ISSUER_REFUSALS.unknown, "an input that throws something that throws");
  // A refusal whose reasons are not the engine's list of texts is not handed on as one.
  for (const reasons of [[], [7], "text", null, [hostile()]]) {
    refused(Object.defineProperty({ ...good }, "request", { enumerable: true, get: () => { throw Object.assign(new RemoteRequestRefused(["x"]), { reasons }); } }), ISSUER_REFUSALS.unknown, `reasons that are ${JSON.stringify(reasons === null ? null : typeof reasons)}`);
  }
  // Whether a target on this machine is allowed must be said: yes or no, and nothing else.
  for (const wrong of [undefined, null, "false", 0, 1, {}]) refused({ ...good, allowLocalTarget: wrong }, ISSUER_REFUSALS.input, `allowLocalTarget that is ${String(wrong)}`);
  // Something that throws when it is read.
  const throwing = new Proxy({}, { get: () => { throw new Error("read"); }, ownKeys: () => { throw new Error("keys"); }, has: () => { throw new Error("has"); } });
  refused(throwing, ISSUER_REFUSALS.unknown, "an input that throws when read");
  for (const place of ["request", "approvals", "approvedChecks", "keyId", "publicKeyPem", "now", "allowLocalTarget", "expected"] as const) refused({ ...good, [place]: throwing }, /./, `${place} that throws when read`);
  // And after all of that, what was good is good still.
  assert.deepEqual(kit.checkIssued(good), { ok: true });
});

// ---- a check carried out after a journey ---------------------------------------------------

/** The kit as it was built before a check could be carried out after a journey, kept as its exact bytes. (Kept as text, so that nothing takes it for the engine's code.) */
const WITHOUT_AFTER = { file: new URL("./vectors/kits-without-after/issuer-kit-v1.mjs.txt", import.meta.url), sha256: "d483f7f392767c27cf05a52e0cbf9b09d459239b0e20bd5bbc9b028dc855ec2b" };

test("a signed set of a journey and the check after it passes the built kit as it passes the engine; the kit a control plane carried before refuses it as malformed, and takes the journey alone", async () => {
  await buildIssuerKit(file);
  const kit = (await import(pathToFileURL(file).href)) as Kit;
  const older = path.join(dir, "issuer-kit-without-after.mjs");
  copyFileSync(WITHOUT_AFTER.file, older);
  assert.equal(createHash("sha256").update(readFileSync(older, "utf8"), "utf8").digest("hex"), WITHOUT_AFTER.sha256, "the kit kept is not the bytes that were pinned before");
  const before = (await import(pathToFileURL(older).href)) as Kit;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { journey, read, criteria } = pairOf({ snapshotId: SNAPSHOT });
  const asked = (bindings: unknown[]) => ({ ...issue(kit, signedWith(privateKey), { checks: { criteria, bindings } }), publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false });
  const both = asked([journey, read]);
  assert.deepEqual(kit.checkIssued(both), { ok: true });
  assert.deepEqual(checkIssued(both), { ok: true });
  // As the engine finds it when the run is claimed: one set, of the journey and the check after it.
  const trusted = trustedKeysOf({ keys: [{ keyId: both.keyId, publicKeyPem: pemOf(publicKey) }] });
  const sets = authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitRemoteRun(both.request, NOW), both.approvals, trusted, NOW), both.approvedChecks, trusted, NOW);
  assert.deepEqual(sets.map((set) => set.bindings.map((binding) => binding.id)), [["pair-journey", "pair-read"]]);
  // The kit before it: the check after the journey is no binding to it. Nothing is taken for a check to be carried out by itself.
  const refused = before.checkIssued(both);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused, { ok: false, reasons: ["binding 2 is malformed:  holds a key that is not known"] });
  // The journey alone it takes, as the kit built now does: nothing else of it changed.
  const alone = asked([journey]);
  assert.deepEqual(before.checkIssued(alone), { ok: true });
  assert.deepEqual(kit.checkIssued(alone), { ok: true });
  // A set that breaks a rule of such a set is refused by the built kit in the engine's words, though every statement is signed.
  const lonely = asked([read]);
  const finding = { ok: false, reasons: [`the set for "${SNAPSHOT}" is refused because ${AFTER_REFUSALS.notInSet("pair-read")}`] };
  assert.deepEqual(kit.checkIssued(lonely), finding);
  assert.deepEqual(checkIssued(lonely), finding);
});


test("a signed set of a journey and a check after it that sees nothing of its own (D1, 5 December 2026) passes the built kit as it passes the engine; a check that sees nothing and is not carried out after a journey is refused by both, in the engine's words", async () => {
  await buildIssuerKit(file);
  const kit = (await import(pathToFileURL(file).href)) as Kit;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pair = pairOf({ snapshotId: SNAPSHOT });
  const { journey, criteria } = pair;
  const open = [{ kind: "open", path: "/account" }];
  const seesNothing = sealed(pair.readRaw((binding) => (binding.steps = open)), criteria);
  const alone = sealed(pair.readRaw((binding) => (delete binding.after, (binding.steps = open))), criteria);
  const asked = (bindings: unknown[]) => ({ ...issue(kit, signedWith(privateKey), { checks: { criteria, bindings } }), publicKeyPem: pemOf(publicKey), now: NOW, allowLocalTarget: false });
  const both = asked([journey, seesNothing]);
  assert.deepEqual(kit.checkIssued(both), { ok: true });
  assert.deepEqual(checkIssued(both), { ok: true });
  const trusted = trustedKeysOf({ keys: [{ keyId: both.keyId, publicKeyPem: pemOf(publicKey) }] });
  const sets = authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitRemoteRun(both.request, NOW), both.approvals, trusted, NOW), both.approvedChecks, trusted, NOW);
  assert.deepEqual(sets.map((set) => set.bindings.map((binding) => [binding.id, binding.steps.length])), [[["pair-journey", journey.steps.length], ["pair-read", 1]]]);
  const refusedAlone = asked([journey, alone]);
  const finding = kit.checkIssued(refusedAlone);
  assert.equal(finding.ok, false);
  assert.deepEqual(finding, checkIssued(refusedAlone));
  assert.match(JSON.stringify(finding), /binding 2 is refused because it has no condition: no step sees a value before the final observation/);
});
