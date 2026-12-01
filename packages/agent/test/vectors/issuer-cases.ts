// The cases of the issuer vectors: for a request, its criteria approvals, its approved checks, one public key
// and a time, the exact texts that are signed and what the engine's own acceptance (`checkIssued` of the issuer
// kit, src/remote/issuer-kit.ts) answers. Design: docs/design/TRUSTED-BINDING.md, "The issuer kit".
//
// A control plane carries the issuer kit and builds these texts with it. These are what its copy is held to. A
// change of any expected value here is a change of what the engine accepts or of how it words a refusal, and so
// a new file of vectors: never a correction made in place.
//
// THE KEYS HERE ARE TEST KEYS. Each is made from a fixed seed that is written below for anyone to read: the
// SHA-256 of a sentence that says what it is. They sign nothing but these vectors, they are registered nowhere,
// and nothing may ever trust them. An Ed25519 signature is the same every time it is made, so the same cases
// give the same file. Every id, address and name here is made up.
import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { APPROVAL_VERSION, scopeSha256, signedStatement, type Approval } from "../../src/remote/authority.ts";
import { BINDING_APPROVAL_VERSION, signedBindingStatement, type BindingApproval } from "../../src/remote/binding.ts";
import { BINDING_FORMAT_VERSION_2, BindingV2, bindingsV2Sha256, interpretationOf, questionsOf, TEMPLATE_VERSION } from "../../src/remote/binding-v2.ts";
import { checkIssued, ISSUER_REFUSALS, type IssuedFinding } from "../../src/remote/issuer-kit.ts";
import { REMOTE_REQUEST_VERSION, sha256Hex, type RemoteRunRequest } from "../../src/remote/request.ts";
import { SAFEGUARD_VERSION } from "../../src/remote/safeguard.ts";

export const ISSUER_VECTORS_VERSION = 1;

/** A test key pair from a sentence: the private key is the PKCS#8 form of the 32 bytes the sentence hashes to. */
function testKeyFrom(sentence: string): { privateKey: KeyObject; publicKeyPem: string } {
  const seed = createHash("sha256").update(sentence, "utf8").digest();
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  return { privateKey, publicKeyPem: String(createPublicKey(privateKey).export({ format: "pem", type: "spki" })) };
}
export const TEST_KEY_SENTENCES = {
  issuer: "releaseproof issuer vectors: TEST key of a control plane. Not a credential.",
  other: "releaseproof issuer vectors: TEST key of another signer. Not a credential.",
} as const;
const ISSUER_KEY = testKeyFrom(TEST_KEY_SENTENCES.issuer);
const OTHER_KEY = testKeyFrom(TEST_KEY_SENTENCES.other);
const KEY_ID = "test-issuer-a";

const RUN = { runId: "5b0d6c1e-3f2a-4c7b-9d1e-8a6f4b2c0d11", workspaceId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", projectId: "9f8e7d6c-5b4a-4f3e-a2d1-c0b9a8f7e6d5" };
const OTHER_RUN = "c2a4e6f8-1b3d-4f5a-8c7e-9b0d2f4a6c8e";
const SNAPSHOT_A = "a0000000-0000-4000-8000-0000000000a1";
const SNAPSHOT_B = "a0000000-0000-4000-8000-0000000000b2";
const APPROVER = "user:7d3c1b9a-2e4f-4a6c-8b0d-1f3e5a7c9b2d";
const NOW = "2026-12-01T12:00:00.000Z";
const TIMES = { approvedAt: "2026-12-01T09:00:00.000Z", issuedAt: "2026-12-01T11:59:00.000Z", expiresAt: "2026-12-01T12:30:00.000Z" };

/** A criteria text of statements, each a paragraph of its own, and for each one check of format version 2 that stands. */
const STATEMENTS_A = [
  { id: "count-verified", quoted: "The number of requirements shown as verified is 2.", value: "2", testid: "count-verified", seen: { testid: "count-open", value: "1" } },
  { id: "count-open", quoted: "The number of requirements shown as open is 1.", value: "1", testid: "count-open", seen: { testid: "count-verified", value: "2" } },
];
const STATEMENTS_B = [{ id: "total-verified", quoted: "The total shown as verified is 8.", value: "8", testid: "total-verified", seen: { testid: "total-open", value: "6" } }];
const textOf = (statements: readonly { quoted: string }[]) => `${statements.map((statement) => statement.quoted).join("\n\n")}\n`;
const CRITERIA_A = textOf(STATEMENTS_A);
const CRITERIA_B = textOf(STATEMENTS_B);

function bindingFor(snapshotId: string, criteria: string, given: (typeof STATEMENTS_A)[number], change: (draft: Record<string, unknown>) => Record<string, unknown> = (draft) => draft): BindingV2 {
  const start = criteria.indexOf(given.quoted);
  const at = given.quoted.lastIndexOf(given.value);
  const draft = BindingV2.parse(
    change({
      formatVersion: BINDING_FORMAT_VERSION_2,
      id: given.id,
      snapshotId,
      snapshotSha256: sha256Hex(criteria),
      quote: { start, end: start + given.quoted.length },
      locale: "en-US",
      timezone: "UTC",
      background: [],
      tolerated: [],
      settling: { within: 2, readings: 3 },
      setup: { kind: "fresh-browser" },
      steps: [{ kind: "see", reading: { path: "/summary", locator: { by: "testid", value: given.seen.testid }, valueKind: "number", unit: "plain" }, expected: { from: "literal", value: given.seen.value } }],
      observation: { path: "/summary", locator: { by: "testid", value: given.testid }, valueKind: "number", unit: "plain" },
      expected: { start: at, end: at + given.value.length, value: given.value },
      comparison: { operator: "equals" },
      affirmed: "equals-not-bound-not-change",
      governing: { spans: [], nothingElse: "nothing-else-governs" },
      confirmations: [],
      safeguardVersion: SAFEGUARD_VERSION,
      drawing: { within: 2 },
      templateVersion: TEMPLATE_VERSION,
      interpretationSha256: "0".repeat(64),
    }),
  );
  const questions = questionsOf(draft, criteria);
  if (!questions.ok) throw new Error(`${given.id}: ${questions.refusals.join("; ")}`);
  const confirmed = BindingV2.parse({ ...draft, confirmations: questions.questions });
  const rendered = interpretationOf(confirmed, criteria);
  if (!rendered.ok) throw new Error(`${given.id}: ${rendered.refusal}`);
  return BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
}

const BINDINGS_A = STATEMENTS_A.map((statement) => bindingFor(SNAPSHOT_A, CRITERIA_A, statement));
const BINDINGS_B = STATEMENTS_B.map((statement) => bindingFor(SNAPSHOT_B, CRITERIA_B, statement));

const snapshotOf = (id: string, content: string) => ({ id, content, sha256: sha256Hex(content), approvedBy: APPROVER, approvedAt: TIMES.approvedAt });
function requestOf(over: Partial<RemoteRunRequest> = {}): RemoteRunRequest {
  return {
    requestVersion: REMOTE_REQUEST_VERSION,
    ...RUN,
    target: { baseUrl: "https://app.example.test/", allowedHosts: ["app.example.test"] },
    criteria: [snapshotOf(SNAPSHOT_A, CRITERIA_A)],
    limits: { maxUsd: 0, maxScenarios: 1, maxMinutes: 10 },
    ...over,
  };
}

const signed = (text: string, key: KeyObject) => sign(null, Buffer.from(text, "utf8"), key).toString("base64url");

type Signing = { key?: KeyObject; keyId?: string; runId?: string; issuedAt?: string; expiresAt?: string; approvedBy?: string };
/** The criteria approvals of a request: one a snapshot, as a control plane issues them. */
function approvalsOf(request: RemoteRunRequest, how: Signing = {}): Approval[] {
  return request.criteria.map((snapshot) => {
    const statement: Omit<Approval, "signature"> = {
      approvalVersion: APPROVAL_VERSION,
      keyId: how.keyId ?? KEY_ID,
      workspaceId: request.workspaceId,
      projectId: request.projectId,
      runId: how.runId ?? request.runId,
      targetOrigin: new URL(request.target.baseUrl).origin,
      scopeSha256: scopeSha256(request),
      snapshotId: snapshot.id,
      snapshotSha256: snapshot.sha256,
      approvedBy: how.approvedBy ?? snapshot.approvedBy,
      approvedAt: snapshot.approvedAt,
      issuedAt: how.issuedAt ?? TIMES.issuedAt,
      expiresAt: how.expiresAt ?? TIMES.expiresAt,
    };
    return { ...statement, signature: signed(signedStatement(statement), how.key ?? ISSUER_KEY.privateKey) };
  });
}
/** The statement of each set of approved checks: one a snapshot that has any, as a control plane issues them. */
function checksOf(request: RemoteRunRequest, bindings: readonly BindingV2[], how: Signing = {}): { statements: BindingApproval[]; bindings: BindingV2[] } {
  const statements = request.criteria.flatMap((snapshot) => {
    const mine = bindings.filter((binding) => binding.snapshotId === snapshot.id);
    if (mine.length === 0) return [];
    const statement: Omit<BindingApproval, "signature"> = {
      bindingApprovalVersion: BINDING_APPROVAL_VERSION,
      keyId: how.keyId ?? KEY_ID,
      workspaceId: request.workspaceId,
      projectId: request.projectId,
      runId: how.runId ?? request.runId,
      targetOrigin: new URL(request.target.baseUrl).origin,
      scopeSha256: scopeSha256(request),
      snapshotId: snapshot.id,
      snapshotSha256: snapshot.sha256,
      bindingFormatVersion: BINDING_FORMAT_VERSION_2,
      bindingCount: mine.length,
      bindingsSha256: bindingsV2Sha256(mine),
      approvedBy: how.approvedBy ?? snapshot.approvedBy,
      approvedAt: snapshot.approvedAt,
      issuedAt: how.issuedAt ?? TIMES.issuedAt,
      expiresAt: how.expiresAt ?? TIMES.expiresAt,
    };
    return [{ ...statement, signature: signed(signedBindingStatement(statement), how.key ?? ISSUER_KEY.privateKey) }];
  });
  return { statements, bindings: [...bindings] };
}

export type IssuerVector = {
  name: string;
  /** What `checkIssued` is handed. A member that is absent is handed as undefined. `now` is a time in text: it is handed as a date. */
  request: unknown;
  approvals: unknown;
  approvedChecks?: unknown;
  keyId: string;
  publicKeyPem: string;
  now: string;
  allowLocalTarget: boolean;
  expected?: { runId: string; workspaceId: string; projectId: string };
  /**
   * What a control plane's own building is held to, for the request and statements of this vector as they are
   * written (also where they are then refused): the hash of the run's scope, the text signed for each criteria
   * approval and for each statement of approved checks, in their sequence, and the hash of each set as its
   * statement names it.
   */
  built: { scopeSha256: string; approvalTexts: string[]; statementTexts: string[]; sets: { snapshotId: string; bindingCount: number; bindingsSha256: string }[] };
  finding: IssuedFinding;
};

type Case = { name: string; request?: RemoteRunRequest; approvals?: Approval[]; approvedChecks?: { statements: BindingApproval[]; bindings: BindingV2[] } | null; publicKeyPem?: string; keyId?: string; now?: string; allowLocalTarget?: boolean; expected?: IssuerVector["expected"] };

function cases(): Case[] {
  const request = requestOf();
  const both = requestOf({ criteria: [snapshotOf(SNAPSHOT_A, CRITERIA_A), snapshotOf(SNAPSHOT_B, CRITERIA_B)] });
  const local = requestOf({ target: { baseUrl: "http://localhost:3970/", allowedHosts: ["localhost:3970"] } });
  const all = [...BINDINGS_A, ...BINDINGS_B];
  const elsewhere = bindingFor(SNAPSHOT_A, CRITERIA_A, STATEMENTS_A[0]!, (draft) => ({ ...draft, observation: { path: "/summary", locator: { by: "testid", value: "count-other" }, valueKind: "number", unit: "plain" } }));
  const third = bindingFor(SNAPSHOT_A, CRITERIA_A, { ...STATEMENTS_A[0]!, id: "count-verified-again" });
  const twoHosts = requestOf({ target: { baseUrl: "https://app.example.test/", allowedHosts: ["app.example.test", "files.example.test"] } });
  const wider = requestOf({ limits: { maxUsd: 0, maxScenarios: 1, maxMinutes: 60 } });
  return [
    { name: "accepted: one snapshot, a set of two checks of format version 2" },
    { name: "accepted: the checks handed in another sequence than their ids", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [...BINDINGS_A].reverse() } },
    { name: "accepted: two snapshots, a statement for each", request: both, approvals: approvalsOf(both), approvedChecks: checksOf(both, all) },
    { name: "accepted: two snapshots, approved checks for one of them only", request: both, approvals: approvalsOf(both), approvedChecks: checksOf(both, BINDINGS_B) },
    { name: "accepted: a target on this machine, where that is allowed", request: local, approvals: approvalsOf(local), approvedChecks: checksOf(local, BINDINGS_A), allowLocalTarget: true },
    { name: "accepted: the run that was expected", expected: { ...RUN } },
    { name: "accepted: at the last millisecond before the statements expire", now: "2026-12-01T12:29:59.999Z" },
    { name: "refused: a target on this machine, where that is not allowed", request: local, approvals: approvalsOf(local), approvedChecks: checksOf(local, BINDINGS_A) },
    { name: "refused: a second allowed host, which a run cannot yet reach, every statement signed for it", request: twoHosts, approvals: approvalsOf(twoHosts), approvedChecks: checksOf(twoHosts, BINDINGS_A) },
    { name: "refused: a second allowed host and statements signed with another key: what the engine cannot do is said first", request: twoHosts, approvals: approvalsOf(twoHosts, { key: OTHER_KEY.privateKey }), approvedChecks: checksOf(twoHosts, BINDINGS_A, { key: OTHER_KEY.privateKey }) },
    { name: "refused: another run than the one expected and statements signed with another key: the statements are said first", approvals: approvalsOf(request, { key: OTHER_KEY.privateKey }), approvedChecks: checksOf(request, BINDINGS_A, { key: OTHER_KEY.privateKey }), expected: { ...RUN, runId: OTHER_RUN } },
    { name: "refused: every statement signed with another key", approvals: approvalsOf(request, { key: OTHER_KEY.privateKey }), approvedChecks: checksOf(request, BINDINGS_A, { key: OTHER_KEY.privateKey }) },
    { name: "refused: the public key handed in is another key's", publicKeyPem: OTHER_KEY.publicKeyPem },
    { name: "refused: the statements of approved checks signed with another key, the criteria approval with the right one", approvedChecks: checksOf(request, BINDINGS_A, { key: OTHER_KEY.privateKey }) },
    { name: "refused: the statements name a key id other than the one handed in", approvals: approvalsOf(request, { keyId: "test-issuer-b" }), approvedChecks: checksOf(request, BINDINGS_A, { keyId: "test-issuer-b" }) },
    { name: "refused: the key id handed in is not the one the statements name", keyId: "test-issuer-b" },
    { name: "refused: a check altered after its text was rendered", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [{ ...BINDINGS_A[0]!, observation: elsewhere.observation }, BINDINGS_A[1]!] } },
    { name: "refused: a check put in place of the one the statement covers, its own text rendered anew", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [elsewhere, BINDINGS_A[1]!] } },
    { name: "refused: a check dropped", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [BINDINGS_A[0]!] } },
    { name: "refused: every check dropped", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [] } },
    { name: "refused: a check added", approvedChecks: { ...checksOf(request, BINDINGS_A), bindings: [...BINDINGS_A, third] } },
    { name: "refused: the statement of approved checks left out", approvedChecks: { statements: [], bindings: [...BINDINGS_A] } },
    { name: "refused: no approved checks handed in at all", approvedChecks: null },
    { name: "refused: no criteria approval", approvals: [] },
    { name: "refused: the statements expired at this very time", now: TIMES.expiresAt },
    { name: "refused: the statements dated more than five minutes ahead", now: "2026-12-01T11:53:59.999Z" },
    { name: "refused: statements that are valid for more than 24 hours", approvals: approvalsOf(request, { expiresAt: "2026-12-02T11:59:00.001Z" }), approvedChecks: checksOf(request, BINDINGS_A, { expiresAt: "2026-12-02T11:59:00.001Z" }) },
    { name: "refused: statements signed for another run than the request names", approvals: approvalsOf(request, { runId: OTHER_RUN }), approvedChecks: checksOf(request, BINDINGS_A, { runId: OTHER_RUN }) },
    { name: "refused: the request and its statements are for another run than the one expected", expected: { ...RUN, runId: OTHER_RUN } },
    { name: "refused: the request's limits widened after the statements were signed", request: wider, approvals: approvalsOf(request), approvedChecks: checksOf(request, BINDINGS_A) },
    { name: "refused: the statements name another approver than the snapshot does", approvals: approvalsOf(request, { approvedBy: "user:00000000-0000-4000-8000-000000000001" }), approvedChecks: checksOf(request, BINDINGS_A, { approvedBy: "user:00000000-0000-4000-8000-000000000001" }) },
    { name: "refused: the criteria text changed after its hash was taken", request: requestOf({ criteria: [{ ...snapshotOf(SNAPSHOT_A, CRITERIA_A), content: CRITERIA_A.replace("is 2.", "is 3.") }] }) },
    { name: "refused: the approvals are not a list", approvals: { approvals: approvalsOf(request) } as never },
  ];
}

export function issuerVectors(): { issuerVectorsVersion: number; versions: Record<string, number>; testKeys: { note: string; issuer: string; other: string }; refusals: typeof ISSUER_REFUSALS; vectors: IssuerVector[] } {
  const request = requestOf();
  const vectors = cases().map((given): IssuerVector => {
    const mine = given.request ?? request;
    const approvals = given.approvals ?? approvalsOf(mine);
    const approvedChecks = given.approvedChecks === null ? undefined : (given.approvedChecks ?? checksOf(mine, BINDINGS_A));
    const input = { request: mine, approvals, ...(approvedChecks === undefined ? {} : { approvedChecks }), keyId: given.keyId ?? KEY_ID, publicKeyPem: given.publicKeyPem ?? ISSUER_KEY.publicKeyPem, now: given.now ?? NOW, allowLocalTarget: given.allowLocalTarget ?? false, ...(given.expected === undefined ? {} : { expected: given.expected }) };
    const statements = approvedChecks?.statements ?? [];
    return {
      name: given.name,
      ...input,
      built: {
        scopeSha256: scopeSha256(mine),
        approvalTexts: Array.isArray(approvals) ? approvals.map(({ signature: _signature, ...statement }) => signedStatement(statement)) : [],
        statementTexts: statements.map(({ signature: _signature, ...statement }) => signedBindingStatement(statement)),
        sets: statements.map((statement) => ({ snapshotId: statement.snapshotId, bindingCount: statement.bindingCount, bindingsSha256: statement.bindingsSha256 })),
      },
      finding: checkIssued({ ...input, approvedChecks, now: new Date(input.now) }),
    };
  });
  return {
    issuerVectorsVersion: ISSUER_VECTORS_VERSION,
    versions: { request: REMOTE_REQUEST_VERSION, approval: APPROVAL_VERSION, bindingApproval: BINDING_APPROVAL_VERSION, bindingFormat: BINDING_FORMAT_VERSION_2, template: TEMPLATE_VERSION, safeguard: SAFEGUARD_VERSION },
    testKeys: {
      note: "TEST KEYS. The private half of each is the PKCS#8 form of the SHA-256 of its sentence below. They sign nothing but these vectors, are registered nowhere, and nothing may trust them.",
      issuer: TEST_KEY_SENTENCES.issuer,
      other: TEST_KEY_SENTENCES.other,
    },
    refusals: ISSUER_REFUSALS,
    vectors,
  };
}

/** The file of a version of the vectors. */
export const issuerVectorsFile = (version: number) => `issuer-v${version}.json`;

export const issuerVectorsText = () => `${JSON.stringify(issuerVectors(), null, 2)}\n`;
