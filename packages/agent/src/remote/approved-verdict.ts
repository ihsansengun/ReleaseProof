/**
 * What the approved checks of a run come to, and the envelope a worker signs
 * its result in. Design: docs/design/TRUSTED-BINDING.md, "What a run's verdict
 * is" and "Result authenticity" (stages 6 and 7, the engine's side).
 *
 * NOT USED BY ANY RUN. Nothing here is called when a run starts, is carried
 * out or is reported; a remote run reports `verdictsTrusted: false` exactly as
 * before, and what is worked out here says of itself that it is not trusted.
 *
 * Two things, both pure:
 *   - the standing of each approved check and of the run, counted over THE
 *     SIGNED SETS and never over anything a plan lists;
 *   - the exact text a worker signs for a result, and the checks a server
 *     makes of a signed envelope. No worker credential and no server
 *     component exist yet: until they do, an envelope shows that a result was
 *     not altered, not where it came from.
 */
import { createHash, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { bindingSha256, type Binding, type BindingBody, type SignedSetOf } from "./binding.ts";
import { BINDING_FORMAT_VERSION_2, bindingV2Sha256, type BindingV2 } from "./binding-v2.ts";
import { UNVERIFIED_REASONS, type CheckRecord, type UnverifiedReason } from "./check.ts";
import { sha256Hex } from "./request.ts";

// ---- what the approved checks come to -------------------------------------------

/** Why an approved check that was never carried out says nothing. Fixed words, beside the runner's own reasons. */
export const NOT_CARRIED_OUT = "not-carried-out";
export type ApprovedCheckReason = UnverifiedReason | typeof NOT_CARRIED_OUT;

export type ApprovedCheck = {
  readonly snapshotId: string;
  readonly bindingId: string;
  /** The hash of the exact binding this rests on. */
  readonly bindingSha256: string;
  readonly bindingFormatVersion: number;
  readonly outcome: "verified" | "failed" | "unverified";
  /** Present exactly when the outcome is unverified. */
  readonly reason?: ApprovedCheckReason;
  /** A final reading showed another value than the expected one. In an unverified check that is not a failure. */
  readonly contradictionSeen: boolean;
};

export type ApprovedChecks = {
  readonly version: 1;
  /**
   * Whether what is said below may be taken as a statement about the approved
   * requirements. The constant false: nothing here can say otherwise, and
   * activation is a change to this file that the owner approves.
   */
  readonly trusted: false;
  /**
   * What the approved checks come to, by the design's rule. While `trusted`
   * is false this is an observation, and must never be shown as a pass.
   * `all-verified` means "all N approved checks verified", not "all criteria
   * hold": a sentence nobody bound is not checked.
   */
  readonly standing: "all-verified" | "some-failed" | "unverified";
  readonly sets: readonly { readonly snapshotId: string; readonly snapshotSha256: string; readonly bindingsSha256: string; readonly bindingFormatVersion: number; readonly bindingCount: number }[];
  readonly checks: readonly ApprovedCheck[];
  readonly counts: { readonly total: number; readonly verified: number; readonly failed: number; readonly unverified: number };
};

/** What was handed over cannot be counted: a record for a check nobody approved, two for one, or one that does not say what it is. */
export class ApprovedChecksRefused extends Error {}

const hashOf = (binding: BindingBody): string => (binding.formatVersion === BINDING_FORMAT_VERSION_2 ? bindingV2Sha256(binding as BindingV2) : bindingSha256(binding as Binding));
const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/** The SHA-256 of bytes as they are. */
const sha256OfBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * The standing of every approved check of a run, and of the run.
 *
 * The denominator is the signed sets. A binding with no record was not
 * carried out and is unverified; a binding of version 2 is not carried out by
 * this engine yet and is unverified whatever is handed over for it. A record
 * for a binding that is in no signed set, a second record for one binding, or
 * a record whose outcome and reason do not fit, refuses the whole: nothing is
 * counted from a pile that holds something that should not be there.
 *
 *   all-verified: at least one check, and every check of every set verified.
 *   some-failed:  at least one check failed.
 *   unverified:   otherwise, an empty run included.
 *
 * One unverified check does not erase the failure of another.
 */
export function approvedChecksOf(sets: readonly SignedSetOf<BindingBody>[], records: readonly CheckRecord[]): ApprovedChecks {
  const known = new Map<string, { snapshotId: string; binding: BindingBody }>();
  for (const set of sets) {
    for (const binding of set.bindings) {
      const hash = hashOf(binding);
      if (binding.formatVersion !== set.formatVersion || binding.snapshotId !== set.snapshotId) throw new ApprovedChecksRefused("a binding is not of the set it stands in");
      if (known.has(hash)) throw new ApprovedChecksRefused("one binding stands in two places");
      known.set(hash, { snapshotId: set.snapshotId, binding });
    }
  }
  const recorded = new Map<string, CheckRecord>();
  for (const record of records) {
    const of = known.get(record.bindingSha256);
    if (!of || of.binding.id !== record.bindingId) throw new ApprovedChecksRefused("a record is for a check that is in no signed set");
    if (recorded.has(record.bindingSha256)) throw new ApprovedChecksRefused("there are two records for one check");
    if (of.binding.formatVersion === BINDING_FORMAT_VERSION_2) throw new ApprovedChecksRefused("a record is for a check this engine does not carry out");
    const fits = record.outcome === "unverified" ? record.reason !== undefined && (UNVERIFIED_REASONS as readonly string[]).includes(record.reason) : (record.outcome === "verified" || record.outcome === "failed") && record.reason === undefined;
    if (!fits || typeof record.contradictionSeen !== "boolean") throw new ApprovedChecksRefused("a record does not say what its check came to");
    // A check that failed saw a contradiction; one that was verified did not. A record that says otherwise is not one the runner wrote.
    if ((record.outcome === "failed") !== record.contradictionSeen && record.outcome !== "unverified") throw new ApprovedChecksRefused("a record does not say what its check came to");
    recorded.set(record.bindingSha256, record);
  }
  const checks: ApprovedCheck[] = [...known.entries()]
    .map(([hash, { snapshotId, binding }]): ApprovedCheck => {
      const record = recorded.get(hash);
      const base = { snapshotId, bindingId: binding.id, bindingSha256: hash, bindingFormatVersion: binding.formatVersion };
      if (!record) return { ...base, outcome: "unverified", reason: NOT_CARRIED_OUT, contradictionSeen: false };
      return { ...base, outcome: record.outcome, ...(record.reason === undefined ? {} : { reason: record.reason }), contradictionSeen: record.contradictionSeen };
    })
    .sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId) || byCodeUnit(a.bindingId, b.bindingId));
  const count = (outcome: ApprovedCheck["outcome"]) => checks.filter((check) => check.outcome === outcome).length;
  const counts = { total: checks.length, verified: count("verified"), failed: count("failed"), unverified: count("unverified") };
  const standing = counts.failed > 0 ? "some-failed" : counts.total > 0 && counts.verified === counts.total ? "all-verified" : "unverified";
  return {
    version: 1,
    trusted: false,
    standing,
    sets: [...sets].map((set) => ({ snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindingFormatVersion: set.formatVersion, bindingCount: set.bindings.length })).sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId)),
    checks,
    counts,
  };
}

// ---- the envelope a result is signed in -----------------------------------------

/** The first line of what is signed. Its own: nothing signed for another purpose can verify as an envelope. */
const ENVELOPE_DOMAIN = "releaseproof-result-envelope-v1";
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const SnapshotId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
/** The reference of a piece of evidence: the id the result gives it. */
const EvidenceReference = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export const ResultEnvelope = z.strictObject({
  envelopeVersion: z.literal(1),
  runId: z.uuid(),
  workspaceId: z.uuid(),
  projectId: z.uuid(),
  /** Each criteria snapshot of the run, sorted by id. */
  snapshots: z.array(z.strictObject({ id: SnapshotId, sha256: Sha256 })).max(40),
  /** Each signed set of the run, by its snapshot, sorted by snapshot id. */
  bindingSets: z.array(z.strictObject({ snapshotId: SnapshotId, bindingsSha256: Sha256 })).max(40),
  /** The SHA-256 of the result exactly as the engine wrote it, byte for byte. */
  resultSha256: Sha256,
  /** Each piece of evidence that travels beside the result, sorted by reference. */
  evidence: z.array(z.strictObject({ reference: EvidenceReference, sha256: Sha256 })).max(2_000),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/, "must be an Ed25519 signature in base64url"),
});
export type ResultEnvelope = z.infer<typeof ResultEnvelope>;
export type EnvelopeStatement = Omit<ResultEnvelope, "signature">;

const sortedBy = <T>(list: readonly T[], key: (entry: T) => string) => list.every((entry, index) => index === 0 || key(list[index - 1]!) < key(entry));

/**
 * The exact bytes a worker signs: every field, one a line, each list with its
 * length before it, in a fixed sequence. No field holds a line break or a
 * space (their shapes see to it), so no field can run into the next, and two
 * different statements cannot give the same bytes. Lists are sorted and hold
 * nothing twice, or there is no text to sign.
 */
export function signedEnvelopeText(statement: EnvelopeStatement): string {
  if (!sortedBy(statement.snapshots, (entry) => entry.id) || !sortedBy(statement.bindingSets, (entry) => entry.snapshotId) || !sortedBy(statement.evidence, (entry) => entry.reference)) {
    throw new Error("the lists of an envelope are sorted and hold nothing twice");
  }
  return [
    ENVELOPE_DOMAIN,
    String(statement.envelopeVersion),
    statement.runId,
    statement.workspaceId,
    statement.projectId,
    String(statement.snapshots.length),
    ...statement.snapshots.map((entry) => `${entry.id} ${entry.sha256}`),
    String(statement.bindingSets.length),
    ...statement.bindingSets.map((entry) => `${entry.snapshotId} ${entry.bindingsSha256}`),
    statement.resultSha256,
    String(statement.evidence.length),
    ...statement.evidence.map((entry) => `${entry.reference} ${entry.sha256}`),
  ].join("\n");
}

/**
 * Signs a result as the worker would: over the text of the result exactly as
 * written, and the bytes of each piece of evidence. `key` is the run's own
 * private key, made by the worker for this run and never leaving it.
 */
export function signResultEnvelope(of: { runId: string; workspaceId: string; projectId: string; snapshots: readonly { id: string; sha256: string }[]; bindingSets: readonly { snapshotId: string; bindingsSha256: string }[]; resultText: string; evidence: readonly { reference: string; bytes: Buffer }[] }, key: KeyObject): ResultEnvelope {
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw new Error("a result is signed with an Ed25519 private key");
  const statement: EnvelopeStatement = {
    envelopeVersion: 1,
    runId: of.runId,
    workspaceId: of.workspaceId,
    projectId: of.projectId,
    snapshots: [...of.snapshots].map((entry) => ({ id: entry.id, sha256: entry.sha256 })).sort((a, b) => byCodeUnit(a.id, b.id)),
    bindingSets: [...of.bindingSets].map((entry) => ({ snapshotId: entry.snapshotId, bindingsSha256: entry.bindingsSha256 })).sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId)),
    resultSha256: sha256Hex(of.resultText),
    evidence: [...of.evidence].map((entry) => ({ reference: entry.reference, sha256: sha256OfBytes(entry.bytes) })).sort((a, b) => byCodeUnit(a.reference, b.reference)),
  };
  const shaped = ResultEnvelope.omit({ signature: true }).parse(statement);
  return { ...shaped, signature: sign(null, Buffer.from(signedEnvelopeText(shaped), "utf8"), key).toString("base64url") };
}

/** Why an envelope does not stand. Fixed words: nothing of the result, the evidence or the envelope is in them. */
export const ENVELOPE_REFUSALS = {
  malformed: "the envelope is malformed",
  key: "the run's registered key is not an Ed25519 public key",
  signature: "the envelope's signature does not verify with the run's registered key",
  run: "the envelope is for another run, workspace or project",
  snapshots: "the envelope's criteria snapshots are not those stored when the run was dispatched",
  sets: "the envelope's binding sets are not those stored when the run was dispatched",
  result: "the result submitted is not the result that was signed",
  evidenceMissing: "a piece of evidence that was signed was not stored, or one was stored that was not signed",
  evidenceAltered: "a stored piece of evidence is not the one that was signed",
} as const;

/**
 * The checks a server makes of an envelope before it records that a result
 * was verified. `stored` is what the server itself kept when it dispatched
 * the run and when the worker claimed it: never anything the result says of
 * itself. `resultText` is the result as submitted, as text, before it is
 * parsed. Returns the reasons it does not stand: none, or fixed words.
 *
 * What a pass shows: the result came from whoever holds the run's registered
 * key, for that run and those approved sets, and neither it nor its evidence
 * was altered afterwards. It does not show that the worker was not taken
 * over, and it does not show that the result is correct.
 */
export function envelopeProblems(
  envelope: unknown,
  stored: { runId: string; workspaceId: string; projectId: string; snapshots: readonly { id: string; sha256: string }[]; bindingSets: readonly { snapshotId: string; bindingsSha256: string }[]; runKey: KeyObject },
  resultText: string,
  evidence: ReadonlyMap<string, Buffer>,
): string[] {
  const parsed = ResultEnvelope.safeParse(envelope);
  if (!parsed.success) return [ENVELOPE_REFUSALS.malformed];
  const { signature, ...statement } = parsed.data;
  if (stored.runKey.type !== "public" || stored.runKey.asymmetricKeyType !== "ed25519") return [ENVELOPE_REFUSALS.key];
  let text: string;
  try {
    text = signedEnvelopeText(statement);
  } catch {
    return [ENVELOPE_REFUSALS.malformed];
  }
  if (Buffer.from(signature, "base64url").toString("base64url") !== signature || !verify(null, Buffer.from(text, "utf8"), stored.runKey, Buffer.from(signature, "base64url"))) return [ENVELOPE_REFUSALS.signature];
  // Genuinely signed by the run's key. Is it for this run, these approved sets, this result and this evidence?
  const problems: string[] = [];
  if (statement.runId !== stored.runId || statement.workspaceId !== stored.workspaceId || statement.projectId !== stored.projectId) problems.push(ENVELOPE_REFUSALS.run);
  const same = (signed: readonly string[], kept: readonly string[]) => signed.length === kept.length && [...kept].sort(byCodeUnit).every((entry, index) => entry === signed[index]);
  if (!same(statement.snapshots.map((entry) => `${entry.id} ${entry.sha256}`), stored.snapshots.map((entry) => `${entry.id} ${entry.sha256}`))) problems.push(ENVELOPE_REFUSALS.snapshots);
  if (!same(statement.bindingSets.map((entry) => `${entry.snapshotId} ${entry.bindingsSha256}`), stored.bindingSets.map((entry) => `${entry.snapshotId} ${entry.bindingsSha256}`))) problems.push(ENVELOPE_REFUSALS.sets);
  if (typeof resultText !== "string" || sha256Hex(resultText) !== statement.resultSha256) problems.push(ENVELOPE_REFUSALS.result);
  if (statement.evidence.length !== evidence.size || statement.evidence.some((entry) => !evidence.has(entry.reference))) problems.push(ENVELOPE_REFUSALS.evidenceMissing);
  else if (statement.evidence.some((entry) => sha256OfBytes(evidence.get(entry.reference)!) !== entry.sha256)) problems.push(ENVELOPE_REFUSALS.evidenceAltered);
  return problems;
}
