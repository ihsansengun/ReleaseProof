// The issuer kit (docs/design/TRUSTED-BINDING.md, "The issuer kit"): the engine's own texts that a control plane
// signs for a run, and the engine's own acceptance of them, built into one file for a control plane to carry, so
// that they are not written a second time. This test builds it, holds the built file to a hash and to the issuer
// vectors, and holds what is built through it to the engine's real acceptance. Used by no run.
//
// The keys made here are thrown away with the test. Every id, address and name is made up.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { authoriseForExecution, authoriseRemoteRun, memoryLedger, trustedKeysOf, type Approval } from "../src/remote/authority.ts";
import type { BindingApproval } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, interpretationOf, questionsOf } from "../src/remote/binding-v2.ts";
import { checkIssued, ISSUER_REFUSALS } from "../src/remote/issuer-kit.ts";
import { admitRemoteRun } from "../src/remote/request.ts";
import { buildIssuerKit } from "../scripts/build-issuer-kit.mts";
import { ISSUER_VECTORS_VERSION, issuerVectors, issuerVectorsFile, issuerVectorsText, type IssuerVector } from "./vectors/issuer-cases.ts";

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

// ---- built through the kit, signed here with a key of the test's own, and handed to the engine itself ----

const RUN = { runId: "3e1f5a7c-9b2d-4e6f-8a0c-2b4d6f8a0c1e", workspaceId: "6c8e0a2c-4e6f-4b1d-9f3a-5c7e9a1c3e5f", projectId: "1d3f5b7d-9f1b-4d5f-a7c9-e1a3c5e7a9c1" };
const SNAPSHOT = "b0000000-0000-4000-8000-000000000001";
const CRITERIA = "The number of items listed is 4.\n\nThe number of items shown as closed is 3.\n";
const NOW = new Date("2026-12-01T12:00:00.000Z");
const signedWith = (key: KeyObject) => (text: string) => sign(null, Buffer.from(text, "utf8"), key).toString("base64url");
const pemOf = (key: KeyObject) => String(key.export({ format: "pem", type: "spki" }));

type Kit = typeof import("../src/remote/issuer-kit.ts");
/** A whole run's worth, as a control plane would make it: every text and hash from the kit, every signature from `signer`. */
function issue(kit: Kit, signer: (text: string) => string, over: { keyId?: string; baseUrl?: string; host?: string; issuedAt?: string; expiresAt?: string; statementRunId?: string } = {}) {
  const keyId = over.keyId ?? "throwaway-1";
  const request = {
    requestVersion: kit.REMOTE_REQUEST_VERSION,
    ...RUN,
    target: { baseUrl: over.baseUrl ?? "https://target.example.test/", allowedHosts: [over.host ?? "target.example.test"] },
    criteria: [{ id: SNAPSHOT, content: CRITERIA, sha256: kit.sha256Hex(CRITERIA), approvedBy: "user:2f4a6c8e-0b1d-4f3a-9c5e-7a9c1e3a5c7e", approvedAt: "2026-12-01T08:00:00.000Z" }],
    limits: { maxUsd: 0, maxScenarios: 1, maxMinutes: 10 },
  };
  const snapshot = request.criteria[0]!;
  const common = { keyId, workspaceId: RUN.workspaceId, projectId: RUN.projectId, runId: over.statementRunId ?? RUN.runId, targetOrigin: new URL(request.target.baseUrl).origin, scopeSha256: kit.scopeSha256(request), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256 };
  const times = { approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt, issuedAt: over.issuedAt ?? "2026-12-01T11:59:30.000Z", expiresAt: over.expiresAt ?? "2026-12-01T12:30:00.000Z" };
  const approval: Omit<Approval, "signature"> = { approvalVersion: kit.APPROVAL_VERSION, ...common, ...times };
  const bindings = [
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
  // Whether a target on this machine is allowed must be said: yes or no, and nothing else.
  for (const wrong of [undefined, null, "false", 0, 1, {}]) refused({ ...good, allowLocalTarget: wrong }, ISSUER_REFUSALS.input, `allowLocalTarget that is ${String(wrong)}`);
  // Something that throws when it is read.
  const throwing = new Proxy({}, { get: () => { throw new Error("read"); }, ownKeys: () => { throw new Error("keys"); }, has: () => { throw new Error("has"); } });
  refused(throwing, ISSUER_REFUSALS.unknown, "an input that throws when read");
  for (const place of ["request", "approvals", "approvedChecks", "keyId", "publicKeyPem", "now", "allowLocalTarget", "expected"] as const) refused({ ...good, [place]: throwing }, /./, `${place} that throws when read`);
  // And after all of that, what was good is good still.
  assert.deepEqual(kit.checkIssued(good), { ok: true });
});
