/**
 * The envelope a worker signs its result in, and the checks made of one.
 * Design: docs/design/TRUSTED-BINDING.md, "Result authenticity" (stage 7, the
 * engine's side), and docs/design/RESULT-ENVELOPE.md, "Engine changes"
 * (stage E1).
 *
 * NO RUN USES THIS. No run makes a key, signs a result or writes an envelope.
 * Nothing here gives a verdict or makes anything trusted. No worker credential
 * and no server component exist yet: until they do, an envelope shows that a
 * result was not altered, not where it came from.
 *
 * This module stands by itself. It reaches for the schema library and for
 * node:crypto, and for nothing else of the engine: not the check runner and
 * not the browser library. A server that has no browser can load it, and
 * envelope-kit.ts hands the server's part of it on.
 *
 * Nothing here signs. What signs a result is in envelope-signing.ts, which a
 * server is never handed. Of node:crypto this module takes what hashes, what
 * reads a public key and what verifies.
 *
 * Three things, all pure:
 *   - the exact text a worker signs for a result (`signedEnvelopeText`);
 *   - the signature check, by name (`checkEnvelopeSignature`): shape, key and
 *     signature. It is what a server's backend runs;
 *   - every check a server makes of a signed envelope (`envelopeProblems`):
 *     the signature check, then the run, the snapshots, the sets, the result
 *     and the evidence against what the server stored. It is the engine's
 *     statement of those checks. A database makes the second half itself, and
 *     is held to this by the vectors in test/vectors.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/** The SHA-256 of bytes as they are. */
const sha256OfBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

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
 * What the signature check found. One of three words, which are the words a
 * server's backend hands on:
 *   - `stands`: the envelope is one, the key is an Ed25519 public key, and the
 *     signature verifies with it. The envelope is given back as it was read.
 *   - `malformed`: it is not an envelope (the refusal `malformed`), or the key
 *     is not an Ed25519 public key (the refusal `key`). Nothing is given back.
 *   - `signature`: it is an envelope and the signature does not verify with
 *     that key. The envelope is given back as it was read, and it is not one
 *     to rely on.
 * `refusal` is the fixed sentence of ENVELOPE_REFUSALS for what was found.
 *
 * `stands` says the signature verifies, and no more: not that the envelope is
 * for this run, these sets, this result or this evidence.
 */
export type EnvelopeSignatureFinding =
  | { readonly found: "stands"; readonly envelope: ResultEnvelope }
  | { readonly found: "malformed"; readonly refusal: typeof ENVELOPE_REFUSALS.malformed | typeof ENVELOPE_REFUSALS.key }
  | { readonly found: "signature"; readonly refusal: typeof ENVELOPE_REFUSALS.signature; readonly envelope: ResultEnvelope };

/** Shape, key and signature, in that sequence. `keyOf` is asked once, and only of something that has the shape. */
function signatureFinding(envelope: unknown, keyOf: () => KeyObject | undefined): EnvelopeSignatureFinding {
  let parsed: ReturnType<typeof ResultEnvelope.safeParse>;
  try {
    parsed = ResultEnvelope.safeParse(envelope);
  } catch {
    return { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed };
  }
  if (!parsed.success) return { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed };
  const { signature, ...statement } = parsed.data;
  const key = keyOf();
  if (key === undefined) return { found: "malformed", refusal: ENVELOPE_REFUSALS.key };
  let text: string;
  try {
    text = signedEnvelopeText(statement);
  } catch {
    return { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed };
  }
  if (Buffer.from(signature, "base64url").toString("base64url") !== signature || !verify(null, Buffer.from(text, "utf8"), key, Buffer.from(signature, "base64url"))) return { found: "signature", refusal: ENVELOPE_REFUSALS.signature, envelope: parsed.data };
  return { found: "stands", envelope: parsed.data };
}

/**
 * The signature check: the first half of what a server checks of an envelope,
 * and the whole of what its backend checks. Is this an envelope, is the key
 * an Ed25519 public key, and does the signature verify with it over
 * `signedEnvelopeText`? `runKey` is the key registered for the run.
 *
 * It asks nothing about the run, the snapshots, the sets, the result or the
 * evidence: `envelopeProblems` goes on to those.
 */
export function checkEnvelopeSignature(envelope: unknown, runKey: KeyObject): EnvelopeSignatureFinding {
  return signatureFinding(envelope, () => (runKey.type !== "public" || runKey.asymmetricKeyType !== "ed25519" ? undefined : runKey));
}

/**
 * A run's public key as it is registered and stored: the 32 bytes of an
 * Ed25519 public key, in base64url, spelled the one way those bytes are
 * spelled. Anything else is no key, and nothing is given back.
 */
export function runPublicKeyOf(text: unknown): KeyObject | undefined {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== text) return undefined;
  try {
    return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: text }, format: "jwk" });
  } catch {
    return undefined;
  }
}

/**
 * The same check, with the key as a server holds it: as text (see
 * `runPublicKeyOf`). A key that cannot be read is the refusal `key`, as a key
 * of another kind is.
 */
export function checkEnvelopeSignatureWithKeyText(envelope: unknown, publicKey: unknown): EnvelopeSignatureFinding {
  return signatureFinding(envelope, () => runPublicKeyOf(publicKey));
}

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
  // Shape, key and signature: the signature check, and nothing written a second time.
  const first = checkEnvelopeSignature(envelope, stored.runKey);
  if (first.found !== "stands") return [first.refusal];
  const { signature: _signature, ...statement } = first.envelope;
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
