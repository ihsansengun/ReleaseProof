// The cases of the envelope vectors (stage E1 of docs/design/RESULT-ENVELOPE.md): for an envelope, the key it is
// checked with, what a server stored for the run, and the result and evidence as submitted, what the engine's
// signature check finds and what the engine's whole check (`envelopeProblems`) refuses it for.
//
// A server's backend carries the signature check as the envelope kit. Its database makes the checks after the
// signature itself, in its own language. These are what both are held to, so that neither drifts from the engine.
// A change of any expected value here is a change of what an envelope is, and so a new envelope version with a
// file of its own: never a correction made in place.
//
// THE KEYS HERE ARE TEST KEYS. Each is made from a fixed seed that is written below for anyone to read: the
// SHA-256 of a sentence that says what it is. They sign nothing but these vectors, they are registered nowhere,
// and nothing may ever trust them. An Ed25519 signature is the same every time it is made, so the same cases
// give the same file.
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, envelopeProblems, ResultEnvelope, runPublicKeyOf, signedEnvelopeText } from "../../src/remote/envelope.ts";
import { signResultEnvelope } from "../../src/remote/envelope-signing.ts";

export const ENVELOPE_VERSION = 1;

/** A test key pair from a sentence: the private key is the PKCS#8 form of the 32 bytes the sentence hashes to. */
function testKeyFrom(sentence: string): { privateKey: KeyObject; publicKey: string } {
  const seed = createHash("sha256").update(sentence, "utf8").digest();
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  return { privateKey, publicKey: String(createPublicKey(privateKey).export({ format: "jwk" }).x) };
}
export const TEST_KEY_SENTENCES = {
  run: "releaseproof envelope vectors: TEST key of the run. Not a credential.",
  other: "releaseproof envelope vectors: TEST key of another run. Not a credential.",
} as const;
const RUN_KEY = testKeyFrom(TEST_KEY_SENTENCES.run);
const OTHER_KEY = testKeyFrom(TEST_KEY_SENTENCES.other);

type Stored = { runId: string; workspaceId: string; projectId: string; snapshots: { id: string; sha256: string }[]; bindingSets: { snapshotId: string; bindingsSha256: string }[] };
type Piece = { reference: string; bytes: Buffer };

export type EnvelopeVector = {
  name: string;
  /** The envelope as submitted: anything JSON can hold. */
  envelope: unknown;
  /** The key the signature is checked with, as a server holds it: 32 bytes in base64url. In some cases it is no key. */
  publicKey: string;
  /** What the server stored when the run was dispatched. The run's key is `publicKey` above. */
  stored: Stored;
  /** The result as submitted: its exact bytes, in base64. */
  result: string;
  /** The evidence as submitted and stored: each piece's exact bytes, in base64. */
  evidence: { reference: string; bytes: string }[];
  /** The text that is signed for this envelope. Present exactly when it has the shape of one and its lists are in sequence. */
  signedText?: string;
  expected: {
    /** What the signature check finds: the word a backend hands on. */
    found: "stands" | "malformed" | "signature";
    /** The signature check's fixed sentence, or null where the signature stands. */
    refusal: string | null;
    /** What `envelopeProblems` gives: every fixed sentence, in its sequence. Empty where the envelope stands whole. */
    problems: string[];
  };
  /** Something a reader must know of this case. */
  note?: string;
};

const RUN: Stored = {
  runId: "a0000000-0000-4000-8000-000000000401",
  workspaceId: "a0000000-0000-4000-8000-00000000000a",
  projectId: "a0000000-0000-4000-8000-000000000101",
  snapshots: [
    { id: "limits-r1", sha256: "2".repeat(64) },
    { id: "rules-r3", sha256: "1".repeat(64) },
  ],
  bindingSets: [{ snapshotId: "rules-r3", bindingsSha256: "3".repeat(64) }],
};
const OTHER_RUN = "b0000000-0000-4000-8000-000000000402";
const RESULT = Buffer.from('{\n  "formatVersion": 1,\n  "verdict": "unverified"\n}\n', "utf8");
const PICTURE: Piece = { reference: "0a1b2c3d-0000-4000-8000-000000000001", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]) };
const TRACE: Piece = { reference: "0a1b2c3d-0000-4000-8000-000000000002", bytes: Buffer.from("trace", "utf8") };
const EXTRA: Piece = { reference: "0a1b2c3d-0000-4000-8000-000000000003", bytes: Buffer.from("x", "utf8") };

type Given = { name: string; envelope: unknown; publicKey?: string; stored?: Partial<Stored>; result?: Buffer; evidence?: Piece[]; note?: string };

const signedBy = (key: KeyObject, change: Partial<Stored> = {}, result = RESULT, evidence: Piece[] = [PICTURE, TRACE]) => signResultEnvelope({ ...RUN, ...change, result, evidence }, key);

function cases(): Given[] {
  const envelope = signedBy(RUN_KEY.privateKey);
  const bare = signedBy(RUN_KEY.privateKey, { bindingSets: [] }, RESULT, []);
  const upper = signedBy(RUN_KEY.privateKey, { runId: RUN.runId.toUpperCase(), workspaceId: RUN.workspaceId.toUpperCase(), projectId: RUN.projectId.toUpperCase() });
  // The same signature spelled another way: a last character whose spare bits differ. The first there is, in the alphabet's sequence.
  const respelled = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].map((char) => `${envelope.signature.slice(0, -1)}${char}`).find((candidate) => candidate !== envelope.signature && Buffer.from(candidate, "base64url").equals(Buffer.from(envelope.signature, "base64url")));
  if (respelled === undefined) throw new Error("the signature has no other spelling");
  const keyRespelled = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].map((char) => `${RUN_KEY.publicKey.slice(0, -1)}${char}`).find((candidate) => candidate !== RUN_KEY.publicKey && Buffer.from(candidate, "base64url").equals(Buffer.from(RUN_KEY.publicKey, "base64url")));
  if (keyRespelled === undefined) throw new Error("the key has no other spelling");
  const text = RESULT.toString("utf8");
  return [
    // ---- what stands
    { name: "stands: two snapshots, one set, two pieces of evidence", envelope },
    { name: "stands: no sets and no evidence", envelope: bare, stored: { bindingSets: [] }, evidence: [] },
    { name: "stands: the server's lists and the evidence in another sequence", envelope, stored: { snapshots: [...RUN.snapshots].reverse() }, evidence: [TRACE, PICTURE] },
    { name: "stands: ids written in upper case, stored as they are written", envelope: upper, stored: { runId: RUN.runId.toUpperCase(), workspaceId: RUN.workspaceId.toUpperCase(), projectId: RUN.projectId.toUpperCase() } },
    {
      name: "ids written in upper case, stored in lower case: the signature stands, and the engine refuses it as another run",
      envelope: upper,
      note: "The engine compares ids as they are written. docs/design/RESULT-ENVELOPE.md has the database compare them as lower-case text and lists this as a case that is accepted. The two differ here, and this vector records the engine.",
    },
    // ---- malformed: not an envelope
    { name: "malformed: no envelope", envelope: null },
    { name: "malformed: a text", envelope: "envelope" },
    { name: "malformed: nothing in it", envelope: {} },
    { name: "malformed: a list", envelope: [envelope] },
    { name: "malformed: one field more", envelope: { ...envelope, more: 1 } },
    { name: "malformed: one field fewer", envelope: (({ evidence: _evidence, ...rest }) => rest)(envelope) },
    { name: "malformed: another envelope version", envelope: { ...envelope, envelopeVersion: 2 } },
    { name: "malformed: a signature one character longer", envelope: { ...envelope, signature: `${envelope.signature}A` } },
    { name: "malformed: no signature", envelope: (({ signature: _signature, ...rest }) => rest)(envelope) },
    { name: "malformed: a run id that is not one", envelope: { ...envelope, runId: "run-401" } },
    { name: "malformed: a hash written in upper case", envelope: { ...envelope, resultSha256: envelope.resultSha256.toUpperCase() } },
    { name: "malformed: a snapshot id that holds a space", envelope: { ...envelope, snapshots: [{ id: "limits r1", sha256: "2".repeat(64) }, envelope.snapshots[1]] } },
    { name: "malformed: an evidence reference written in upper case", envelope: { ...envelope, evidence: [{ ...envelope.evidence[0]!, reference: envelope.evidence[0]!.reference.toUpperCase() }, envelope.evidence[1]] } },
    { name: "malformed: snapshots out of sequence", envelope: { ...envelope, snapshots: [...envelope.snapshots].reverse() } },
    { name: "malformed: one piece of evidence listed twice", envelope: { ...envelope, evidence: [envelope.evidence[0], envelope.evidence[0]] } },
    { name: "malformed: one set listed twice", envelope: { ...envelope, bindingSets: [envelope.bindingSets[0], envelope.bindingSets[0]] } },
    // ---- malformed: the key is no key
    { name: "key: not 32 bytes", envelope, publicKey: "AAAA" },
    { name: "key: empty", envelope, publicKey: "" },
    { name: "key: 32 bytes in base64 with its padding, not base64url", envelope, publicKey: `${Buffer.from(RUN_KEY.publicKey, "base64url").toString("base64")}` },
    { name: "key: the run's key spelled another way", envelope, publicKey: keyRespelled },
    { name: "key: 33 bytes", envelope, publicKey: Buffer.concat([Buffer.from(RUN_KEY.publicKey, "base64url"), Buffer.from([0])]).toString("base64url") },
    { name: "an envelope that is malformed, with a key that is no key: malformed comes first", envelope: {}, publicKey: "AAAA" },
    // ---- signature
    { name: "signature: signed with another key", envelope: signedBy(OTHER_KEY.privateKey) },
    { name: "signature: checked with a key that is not the one it was signed with", envelope, publicKey: OTHER_KEY.publicKey },
    { name: "signature: another run's envelope, replayed against this run's key", envelope: signedBy(OTHER_KEY.privateKey, { runId: OTHER_RUN }) },
    { name: "signature: the run id altered after signing", envelope: { ...envelope, runId: OTHER_RUN } },
    { name: "signature: the workspace altered after signing", envelope: { ...envelope, workspaceId: RUN.projectId } },
    { name: "signature: the project altered after signing", envelope: { ...envelope, projectId: RUN.workspaceId } },
    { name: "signature: the result's hash altered after signing", envelope: { ...envelope, resultSha256: "4".repeat(64) } },
    { name: "signature: a snapshot removed after signing", envelope: { ...envelope, snapshots: [envelope.snapshots[0]] } },
    { name: "signature: a set's hash altered after signing", envelope: { ...envelope, bindingSets: [{ snapshotId: "rules-r3", bindingsSha256: "5".repeat(64) }] } },
    { name: "signature: the sets removed after signing", envelope: { ...envelope, bindingSets: [] } },
    { name: "signature: a piece of evidence removed after signing", envelope: { ...envelope, evidence: [envelope.evidence[0]] } },
    { name: "signature: a piece of evidence's hash altered after signing", envelope: { ...envelope, evidence: [{ ...envelope.evidence[0]!, sha256: "6".repeat(64) }, envelope.evidence[1]] } },
    { name: "signature: the same signature spelled another way", envelope: { ...envelope, signature: respelled } },
    { name: "signature: a signature of nothing", envelope: { ...envelope, signature: "A".repeat(86) } },
    // ---- the run
    { name: "run: stored for another run", envelope, stored: { runId: OTHER_RUN } },
    { name: "run: stored for another workspace", envelope, stored: { workspaceId: RUN.projectId } },
    { name: "run: stored for another project", envelope, stored: { projectId: RUN.workspaceId } },
    { name: "run: another run's envelope, replayed with that run's own key", envelope: signedBy(OTHER_KEY.privateKey, { runId: OTHER_RUN }), publicKey: OTHER_KEY.publicKey, note: "The signature stands with the other run's key. A server refuses that key first, because it is not the key registered for this run." },
    // ---- snapshots
    { name: "snapshots: one fewer stored", envelope, stored: { snapshots: [RUN.snapshots[1]!] } },
    { name: "snapshots: one more stored", envelope, stored: { snapshots: [...RUN.snapshots, { id: "terms-r2", sha256: "9".repeat(64) }] } },
    { name: "snapshots: none stored", envelope, stored: { snapshots: [] } },
    { name: "snapshots: another hash stored", envelope, stored: { snapshots: [RUN.snapshots[0]!, { ...RUN.snapshots[1]!, sha256: "7".repeat(64) }] } },
    { name: "snapshots: another id stored", envelope, stored: { snapshots: [RUN.snapshots[0]!, { ...RUN.snapshots[1]!, id: "rules-r4" }] } },
    // ---- sets
    { name: "sets: none stored", envelope, stored: { bindingSets: [] } },
    { name: "sets: one more stored", envelope, stored: { bindingSets: [...RUN.bindingSets, { snapshotId: "limits-r1", bindingsSha256: "a".repeat(64) }] } },
    { name: "sets: another hash stored", envelope, stored: { bindingSets: [{ snapshotId: "rules-r3", bindingsSha256: "8".repeat(64) }] } },
    { name: "sets: stored for another snapshot", envelope, stored: { bindingSets: [{ snapshotId: "limits-r1", bindingsSha256: "3".repeat(64) }] } },
    { name: "sets: one stored, none signed", envelope: bare, evidence: [] },
    // ---- the result
    { name: "result: one byte changed", envelope, result: Buffer.from(text.replace("unverified", "unverifiee"), "utf8") },
    { name: "result: the same result written with other spacing", envelope, result: Buffer.from(`${JSON.stringify(JSON.parse(text))}\n`, "utf8") },
    { name: "result: a space after it", envelope, result: Buffer.from(`${text} `, "utf8") },
    { name: "result: without its last line break", envelope, result: Buffer.from(text.trimEnd(), "utf8") },
    { name: "result: another verdict", envelope, result: Buffer.from(text.replace("unverified", "passed"), "utf8") },
    { name: "result: empty", envelope, result: Buffer.alloc(0) },
    // ---- evidence
    { name: "evidence missing: one piece not stored", envelope, evidence: [PICTURE] },
    { name: "evidence missing: none stored", envelope, evidence: [] },
    { name: "evidence missing: one more stored than was signed", envelope, evidence: [PICTURE, TRACE, EXTRA] },
    { name: "evidence missing: one stored under another reference", envelope, evidence: [PICTURE, { reference: EXTRA.reference, bytes: TRACE.bytes }] },
    { name: "evidence missing: one stored, none signed", envelope: bare, stored: { bindingSets: [] }, evidence: [EXTRA] },
    { name: "evidence altered: one byte of a piece changed", envelope, evidence: [{ reference: PICTURE.reference, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 254]) }, TRACE] },
    { name: "evidence altered: two pieces under each other's reference", envelope, evidence: [{ reference: PICTURE.reference, bytes: TRACE.bytes }, { reference: TRACE.reference, bytes: PICTURE.bytes }] },
    { name: "evidence altered: a piece stored empty", envelope, evidence: [PICTURE, { reference: TRACE.reference, bytes: Buffer.alloc(0) }] },
    // ---- more than one thing at once: every sentence, in its sequence
    { name: "several: another run, other snapshots, other sets, another result and altered evidence", envelope, stored: { runId: OTHER_RUN, snapshots: [], bindingSets: [] }, result: Buffer.from("{}\n", "utf8"), evidence: [PICTURE, { reference: TRACE.reference, bytes: PICTURE.bytes }] },
    { name: "several: another result and a piece of evidence missing", envelope, result: Buffer.from("{}\n", "utf8"), evidence: [TRACE] },
  ];
}

/** What stands in for a key that cannot be read, when the engine's whole check is asked: a key that is not a public one. */
const NO_KEY = RUN_KEY.privateKey;

export function envelopeVectors(): { envelopeVersion: number; testKeys: { note: string; run: string; other: string }; vectors: EnvelopeVector[] } {
  const vectors = cases().map((given): EnvelopeVector => {
    const publicKey = given.publicKey ?? RUN_KEY.publicKey;
    const stored = { ...RUN, ...given.stored };
    const result = given.result ?? RESULT;
    const evidence = given.evidence ?? [PICTURE, TRACE];
    const finding = checkEnvelopeSignatureWithKeyText(given.envelope, publicKey);
    const problems = envelopeProblems(given.envelope, { ...stored, runKey: runPublicKeyOf(publicKey) ?? NO_KEY }, result, new Map(evidence.map((piece) => [piece.reference, piece.bytes])));
    const shaped = ResultEnvelope.safeParse(given.envelope);
    let signedText: string | undefined;
    if (shaped.success) {
      const { signature: _signature, ...statement } = shaped.data;
      try {
        signedText = signedEnvelopeText(statement);
      } catch {
        signedText = undefined;
      }
    }
    return {
      name: given.name,
      envelope: given.envelope,
      publicKey,
      stored,
      result: result.toString("base64"),
      evidence: evidence.map((piece) => ({ reference: piece.reference, bytes: piece.bytes.toString("base64") })),
      ...(signedText === undefined ? {} : { signedText }),
      expected: { found: finding.found, refusal: finding.found === "stands" ? null : finding.refusal, problems },
      ...(given.note === undefined ? {} : { note: given.note }),
    };
  });
  return {
    envelopeVersion: ENVELOPE_VERSION,
    testKeys: { note: "TEST keys, the public halves. Each private half is made from a sentence written in test/vectors/envelope-cases.ts. They are no credential and nothing may trust them.", run: RUN_KEY.publicKey, other: OTHER_KEY.publicKey },
    vectors,
  };
}

/** The file of an envelope version: the version does not change without the name changing. */
export const envelopeVectorsFile = (envelopeVersion: number) => `envelope-v${envelopeVersion}.json`;

export const envelopeVectorsText = () => `${JSON.stringify(envelopeVectors(), null, 2)}\n`;

/** Every sentence an envelope can be refused in. The vectors hold a case of each. */
export const EVERY_REFUSAL: readonly string[] = Object.values(ENVELOPE_REFUSALS);
