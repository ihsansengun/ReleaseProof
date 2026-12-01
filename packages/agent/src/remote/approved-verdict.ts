/**
 * What the approved checks of a run come to, and the envelope a worker signs
 * its result in. Design: docs/design/TRUSTED-BINDING.md, "What a run's verdict
 * is" and "Result authenticity" (stages 6 and 7, the engine's side).
 *
 * A REMOTE RUN THAT IS GIVEN SIGNED SETS COUNTS ITS APPROVED CHECKS HERE
 * (approved-run.ts carries them out and hands the records over), and its
 * result carries what was counted, as format version 2, held to
 * `approvedChecksForResult` first. A run that is given no signed sets counts
 * nothing here: its record holds no approved checks and its result is format
 * version 1, exactly as before. A remote run reports `verdictsTrusted: false`
 * either way, and what is worked out here says of itself that it is not
 * trusted. The envelope below is used by no run.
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
import { BINDING_FORMAT_VERSION, bindingSha256, bindingsSha256, type Binding, type BindingBody, type SignedSetOf } from "./binding.ts";
import { BINDING_FORMAT_VERSION_2, bindingsV2Sha256, bindingV2Sha256, type BindingV2 } from "./binding-v2.ts";
import { UNVERIFIED_REASONS, type CheckRecord, type UnverifiedReason } from "./check.ts";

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
  /**
   * A final reading showed another value than the expected one. In a check that failed, always. In one that
   * says nothing it is "contradiction seen, preconditions not established", and is not a failure. In one that
   * was verified it is a value that arrived within the approved time and then stayed.
   */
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

/**
 * What was handed over cannot be counted: a set that is not a set (not the one its hash says, two for one
 * snapshot, a format nobody knows), a record for a check nobody approved, two for one, or one that does not
 * say what it came to.
 */
export class ApprovedChecksRefused extends Error {}

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/** The SHA-256 of bytes as they are. */
const sha256OfBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * The standing of every approved check of a run, and of the run.
 *
 * `sets` is what `authoriseBindingSets` returned for the run: plain data, read
 * as it is given. It is held to that as far as it can be here: each set's hash
 * is the hash of its bindings (an empty set's too), each binding is of its
 * set's snapshot, revision and format, and there is one set a snapshot.
 *
 * The denominator is the signed sets. A binding with no record was not
 * carried out and is unverified; a binding of version 1 is not carried out
 * by this engine and is unverified, and a record that says otherwise of one
 * refuses the whole. A record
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
export function approvedChecksOf(given: readonly SignedSetOf<BindingBody>[], records: readonly CheckRecord[]): ApprovedChecks {
  try {
    return counted(given, records);
  } catch (error) {
    // Whatever cannot be read as sets and records is refused as that, and as nothing else.
    if (error instanceof ApprovedChecksRefused) throw error;
    throw new ApprovedChecksRefused("what was handed over is not sets and records");
  }
}

function counted(given: readonly SignedSetOf<BindingBody>[], records: readonly CheckRecord[]): ApprovedChecks {
  // Each set as it is now: what is hashed below is what is counted below.
  const sets = given.map((set) => ({ formatVersion: set.formatVersion, snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindings: [...set.bindings] }));
  // (Whether a binding is of the first format is decided once, from the one reading of its set's format, and that
  // is what is judged and reported from then on. A binding was held to its set's format above.)
  const known = new Map<string, { snapshotId: string; binding: BindingBody; first: boolean }>();
  if (new Set(sets.map((set) => set.snapshotId)).size !== sets.length) throw new ApprovedChecksRefused("there are two sets for one snapshot");
  for (const set of sets) {
    if (set.bindings.some((binding) => binding.formatVersion !== set.formatVersion || binding.snapshotId !== set.snapshotId || binding.snapshotSha256 !== set.snapshotSha256)) throw new ApprovedChecksRefused("a binding is not of the set it stands in");
    if (set.formatVersion !== BINDING_FORMAT_VERSION && set.formatVersion !== BINDING_FORMAT_VERSION_2) throw new ApprovedChecksRefused("a binding is of a format this engine does not know");
    const whole = set.formatVersion === BINDING_FORMAT_VERSION ? bindingsSha256(set.bindings as unknown as readonly Binding[]) : bindingsV2Sha256(set.bindings as unknown as readonly BindingV2[]);
    if (whole !== set.bindingsSha256) throw new ApprovedChecksRefused("a set is not the set its hash says it is");
    for (const binding of set.bindings) {
      // By the set's own format, which every binding of it was held to above.
      const first = set.formatVersion === BINDING_FORMAT_VERSION;
      const hash = first ? bindingSha256(binding as unknown as Binding) : bindingV2Sha256(binding as unknown as BindingV2);
      if (known.has(hash)) throw new ApprovedChecksRefused("one binding stands in two places");
      // One name, one binding, across every set of the run: a result names a check by it. (What authorises the
      // sets refuses this too; it is held here again, for whatever is handed over.)
      if ([...known.values()].some((other) => other.binding.id === binding.id)) throw new ApprovedChecksRefused("two bindings have one name");
      known.set(hash, { snapshotId: set.snapshotId, binding, first });
    }
  }
  type Read = { outcome: ApprovedCheck["outcome"]; reason?: UnverifiedReason; contradictionSeen: boolean };
  const recorded = new Map<string, Read>();
  for (const record of records) {
    // Each field is read once, and what was read is what is judged and what is given back.
    const [bindingId, hash, outcome, reason, contradictionSeen] = [record.bindingId, record.bindingSha256, record.outcome, record.reason, record.contradictionSeen];
    const of = typeof hash === "string" ? known.get(hash) : undefined;
    if (!of || of.binding.id !== bindingId) throw new ApprovedChecksRefused("a record is for a check that is in no signed set");
    if (recorded.has(hash)) throw new ApprovedChecksRefused("there are two records for one check");
    // Version 1 is not carried out: the only record there is of such a check says so. One that says it was
    // verified or failed, or was unverified for a reason a check carried out could have, is not the runner's.
    if (of.first && (outcome !== "unverified" || reason !== "version-1-not-carried-out" || contradictionSeen !== false)) throw new ApprovedChecksRefused("a record is for a check this engine does not carry out");
    if (!of.first && reason === "version-1-not-carried-out") throw new ApprovedChecksRefused("a record does not say what its check came to");
    const fits = outcome === "unverified" ? typeof reason === "string" && (UNVERIFIED_REASONS as readonly string[]).includes(reason) : (outcome === "verified" || outcome === "failed") && reason === undefined;
    if (!fits || typeof contradictionSeen !== "boolean") throw new ApprovedChecksRefused("a record does not say what its check came to");
    // A check that failed saw a contradiction: a record of a failure that saw none is not one the runner wrote.
    // (One that was verified may have seen one: a value that arrived within the approved time, and stayed.)
    if (outcome === "failed" && !contradictionSeen) throw new ApprovedChecksRefused("a record does not say what its check came to");
    recorded.set(hash, { outcome, ...(reason === undefined ? {} : { reason }), contradictionSeen });
  }
  const checks: ApprovedCheck[] = [...known.entries()]
    .map(([hash, { snapshotId, binding, first }]): ApprovedCheck => {
      const record = recorded.get(hash);
      const base = { snapshotId, bindingId: binding.id, bindingSha256: hash, bindingFormatVersion: first ? BINDING_FORMAT_VERSION : BINDING_FORMAT_VERSION_2 };
      if (!record) return { ...base, outcome: "unverified", reason: NOT_CARRIED_OUT, contradictionSeen: false };
      return { ...base, outcome: record.outcome, ...(record.reason === undefined ? {} : { reason: record.reason }), contradictionSeen: record.contradictionSeen };
    })
    .sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId) || byCodeUnit(a.bindingId, b.bindingId));
  return comeTo(
    [...sets].map((set) => ({ snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindingFormatVersion: set.formatVersion, bindingCount: set.bindings.length })).sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId)),
    checks,
  );
}

/**
 * What a list of approved checks comes to. The one place where the counts and the standing are worked out, and
 * the one place where it is written that none of it is trusted.
 */
function comeTo(sets: ApprovedChecks["sets"], checks: readonly ApprovedCheck[]): ApprovedChecks {
  const count = (outcome: ApprovedCheck["outcome"]) => checks.filter((check) => check.outcome === outcome).length;
  const counts = { total: checks.length, verified: count("verified"), failed: count("failed"), unverified: count("unverified") };
  const standing = counts.failed > 0 ? "some-failed" : counts.total > 0 && counts.verified === counts.total ? "all-verified" : "unverified";
  return {
    version: 1,
    trusted: false,
    standing,
    sets,
    checks,
    counts,
  };
}

// ---- what a result carries of it ---------------------------------------------

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const FormatVersion = z.union([z.literal(BINDING_FORMAT_VERSION), z.literal(BINDING_FORMAT_VERSION_2)]);
/** The most approved checks one result carries. More is refused, not cut: a result says of every check what it came to, or nothing. */
export const MAX_CHECKS_IN_A_RESULT = 500;

/** The shape of what `approvedChecksOf` gives, as a result carries it. Nothing else may stand in it. */
const ApprovedChecksShape = z.strictObject({
  version: z.literal(1),
  trusted: z.literal(false),
  standing: z.enum(["all-verified", "some-failed", "unverified"]),
  sets: z.array(z.strictObject({ snapshotId: Id, snapshotSha256: Hash, bindingsSha256: Hash, bindingFormatVersion: FormatVersion, bindingCount: z.number().int().min(0).max(MAX_CHECKS_IN_A_RESULT) })).max(MAX_CHECKS_IN_A_RESULT),
  checks: z
    .array(
      z.strictObject({
        snapshotId: Id,
        bindingId: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/),
        bindingSha256: Hash,
        bindingFormatVersion: FormatVersion,
        outcome: z.enum(["verified", "failed", "unverified"]),
        reason: z.enum([...UNVERIFIED_REASONS, NOT_CARRIED_OUT] as [string, ...string[]]).optional(),
        contradictionSeen: z.boolean(),
      }),
    )
    .max(MAX_CHECKS_IN_A_RESULT),
  counts: z.strictObject({ total: z.number().int().min(0), verified: z.number().int().min(0), failed: z.number().int().min(0), unverified: z.number().int().min(0) }),
});

/**
 * What a result may carry as the approved checks of its run: something of the shape `approvedChecksOf` gives,
 * that is consistent with itself, whoever built the record it stands in. A copy is given back, made from what
 * was read, so that what was judged here is what is written.
 *
 * What this cannot hold: that a hash is the hash of a binding or of a set. The bindings are not here, so a
 * block with hashes of nothing real passes. And `approvedChecksOf`, handed sets that were never authorised
 * (an id or a hash that is not one), can give something this refuses: that fails closed.
 *
 * Refused (the whole, never a part): anything that is not that shape; anything that says it is trusted; counts
 * or a standing that are not what the checks listed come to; a check of a snapshot with no set, of another
 * format than its set, listed twice, or out of sequence; a set whose count is not the number of its checks; an
 * outcome and a reason that do not fit; a failure that saw no contradiction; two checks of one name; two
 * sets of one hash; an empty set whose hash is not the hash of nothing.
 */
export function approvedChecksForResult(given: unknown): ApprovedChecks {
  const refuse = (why: string): never => {
    throw new ApprovedChecksRefused(`what was handed over as the approved checks of a run cannot be carried by a result: ${why}`);
  };
  const shaped = ApprovedChecksShape.safeParse(given);
  if (!shaped.success) return refuse("it is not what the engine counts");
  const read = shaped.data;
  const sets = new Map(read.sets.map((set) => [set.snapshotId, set]));
  if (sets.size !== read.sets.length) refuse("there are two sets for one snapshot");
  if (read.sets.some((set, index) => index > 0 && byCodeUnit(read.sets[index - 1].snapshotId, set.snapshotId) >= 0)) refuse("its sets are not in sequence");
  if (new Set(read.checks.map((check) => check.bindingSha256)).size !== read.checks.length) refuse("one check is listed twice");
  if (new Set(read.checks.map((check) => check.bindingId)).size !== read.checks.length) refuse("two checks have one name");
  // A set that holds nothing has the hash of nothing, and no two sets that hold something have one hash: a
  // binding names its snapshot, so the same bindings cannot stand in two sets.
  const held = read.sets.filter((set) => set.bindingCount > 0).map((set) => set.bindingsSha256);
  if (new Set(held).size !== held.length) refuse("two sets have one hash");
  for (const set of read.sets) if (set.bindingCount === 0 && set.bindingsSha256 !== (set.bindingFormatVersion === BINDING_FORMAT_VERSION ? bindingsSha256([]) : bindingsV2Sha256([]))) refuse("a set that holds nothing does not have the hash of nothing");
  read.checks.forEach((check, index) => {
    const set = sets.get(check.snapshotId);
    if (!set || set.bindingFormatVersion !== check.bindingFormatVersion) refuse("a check is of no set listed");
    if ((check.outcome === "unverified") !== (check.reason !== undefined)) refuse("an outcome and its reason do not fit");
    if (check.outcome === "failed" && !check.contradictionSeen) refuse("a failure saw no contradiction");
    // Version 1 is not carried out by this engine: such a check says so, or that it was not carried out, and nothing else.
    if (check.bindingFormatVersion === BINDING_FORMAT_VERSION && (check.outcome !== "unverified" || (check.reason !== "version-1-not-carried-out" && check.reason !== NOT_CARRIED_OUT) || check.contradictionSeen)) refuse("a check of the first format says it was carried out");
    if (check.bindingFormatVersion !== BINDING_FORMAT_VERSION && check.reason === "version-1-not-carried-out") refuse("an outcome and its reason do not fit");
    if (check.reason === NOT_CARRIED_OUT && check.contradictionSeen) refuse("a check that was not carried out saw nothing");
    const before = read.checks[index - 1];
    if (before && (byCodeUnit(before.snapshotId, check.snapshotId) || byCodeUnit(before.bindingId, check.bindingId)) > 0) refuse("its checks are not in sequence");
  });
  for (const set of read.sets) if (read.checks.filter((check) => check.snapshotId === set.snapshotId).length !== set.bindingCount) refuse("a set does not list as many checks as it holds");
  // Made again from what was read, and counted again: what is written is what these checks come to.
  const stated = comeTo(
    read.sets.map((set) => ({ snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindingFormatVersion: set.bindingFormatVersion, bindingCount: set.bindingCount })),
    read.checks.map((check) => ({
      snapshotId: check.snapshotId,
      bindingId: check.bindingId,
      bindingSha256: check.bindingSha256,
      bindingFormatVersion: check.bindingFormatVersion,
      outcome: check.outcome,
      ...(check.reason === undefined ? {} : { reason: check.reason as ApprovedCheckReason }),
      contradictionSeen: check.contradictionSeen,
    })),
  );
  const { counts } = stated;
  if (counts.total !== read.counts.total || counts.verified !== read.counts.verified || counts.failed !== read.counts.failed || counts.unverified !== read.counts.unverified) refuse("its counts are not those of its checks");
  if (stated.standing !== read.standing) refuse("its standing is not what its checks come to");
  return stated;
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
 * Signs a result as the worker would: over the bytes of the result exactly as
 * written, and the bytes of each piece of evidence. `key` is the run's own
 * private key, made by the worker for this run and never leaving it.
 */
export function signResultEnvelope(of: { runId: string; workspaceId: string; projectId: string; snapshots: readonly { id: string; sha256: string }[]; bindingSets: readonly { snapshotId: string; bindingsSha256: string }[]; result: Buffer; evidence: readonly { reference: string; bytes: Buffer }[] }, key: KeyObject): ResultEnvelope {
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw new Error("a result is signed with an Ed25519 private key");
  if (!Buffer.isBuffer(of.result) || of.evidence.some((entry) => !Buffer.isBuffer(entry.bytes))) throw new Error("a result and its evidence are signed as bytes");
  const statement: EnvelopeStatement = {
    envelopeVersion: 1,
    runId: of.runId,
    workspaceId: of.workspaceId,
    projectId: of.projectId,
    snapshots: [...of.snapshots].map((entry) => ({ id: entry.id, sha256: entry.sha256 })).sort((a, b) => byCodeUnit(a.id, b.id)),
    bindingSets: [...of.bindingSets].map((entry) => ({ snapshotId: entry.snapshotId, bindingsSha256: entry.bindingsSha256 })).sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId)),
    resultSha256: sha256OfBytes(of.result),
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
 * itself. `result` is the result as submitted, as bytes, before it is read as
 * text or parsed: two results that differ in a byte are two results. Returns
 * the reasons it does not stand: none, or fixed words.
 *
 * What a pass shows: the result came from whoever holds the run's registered
 * key (which, until a worker has a credential of its own, anyone holding the
 * run's token could have registered), for that run and those approved sets,
 * and neither it nor its evidence was altered afterwards. It does not show that the worker was not taken
 * over, and it does not show that the result is correct.
 */
export function envelopeProblems(
  envelope: unknown,
  stored: { runId: string; workspaceId: string; projectId: string; snapshots: readonly { id: string; sha256: string }[]; bindingSets: readonly { snapshotId: string; bindingsSha256: string }[]; runKey: KeyObject },
  result: Buffer,
  evidence: ReadonlyMap<string, Buffer>,
): string[] {
  let parsed: ReturnType<typeof ResultEnvelope.safeParse>;
  try {
    parsed = ResultEnvelope.safeParse(envelope);
  } catch {
    return [ENVELOPE_REFUSALS.malformed];
  }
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
  if (!Buffer.isBuffer(result) || sha256OfBytes(result) !== statement.resultSha256) problems.push(ENVELOPE_REFUSALS.result);
  if (statement.evidence.length !== evidence.size || statement.evidence.some((entry) => !Buffer.isBuffer(evidence.get(entry.reference)))) problems.push(ENVELOPE_REFUSALS.evidenceMissing);
  else if (statement.evidence.some((entry) => sha256OfBytes(evidence.get(entry.reference)!) !== entry.sha256)) problems.push(ENVELOPE_REFUSALS.evidenceAltered);
  return problems;
}
