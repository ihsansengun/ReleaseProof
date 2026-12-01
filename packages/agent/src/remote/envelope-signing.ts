/**
 * The signing of a result envelope: what a worker does, and a server never.
 * Design: docs/design/TRUSTED-BINDING.md, "Result authenticity", and
 * docs/design/RESULT-ENVELOPE.md, "Engine changes".
 *
 * USED BY ONE MODULE OF THE ENGINE: run-key.ts, which makes the key of a remote run that is
 * told to sign its result and holds its private half (stage E2 of
 * RESULT-ENVELOPE.md). A run that is not told to signs nothing. It stands
 * apart from envelope.ts so that what a server is handed (envelope-kit.ts)
 * holds nothing that signs, and does not so much as reach for what does.
 */
import { createHash, sign, type KeyObject } from "node:crypto";
import { ResultEnvelope, signedEnvelopeText, type EnvelopeStatement } from "./envelope.ts";

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/** The SHA-256 of bytes as they are. */
const sha256OfBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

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
