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
import { checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, envelopeProblems, isRunPublicKeyText, ResultEnvelope, runPublicKeyOf, signedEnvelopeText } from "../../src/remote/envelope.ts";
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
  /** What the server stored when the run was dispatched. The run's key is `publicKey` above (where that is a key: see `problemsWithStandInKey`). */
  stored: Stored;
  /** The result as submitted: its exact bytes, in base64. */
  result: string;
  /** The evidence as submitted and stored: each piece's exact bytes, in base64. */
  evidence: { reference: string; bytes: string }[];
  /** The text that is signed for this envelope. Present exactly when it has the shape of one and its lists are in sequence. */
  signedText?: string;
  expected: {
    /** Whether `publicKey` may be registered as a run's key: what `isRunPublicKeyText` answers for it. */
    keyAccepted: boolean;
    /** What the signature check finds: the word a backend hands on. */
    found: "stands" | "malformed" | "signature";
    /** The signature check's fixed sentence, or null where the signature stands. */
    refusal: string | null;
    /** What `envelopeProblems` gives: every fixed sentence, in its sequence. Empty where the envelope stands whole. */
    problems: string[];
  };
  /**
   * Present, and true, where what the server STORED is something a database cannot hold: ids that are not in
   * lower case, which a column of ids gives back in lower case whatever was put in. Such a vector states the
   * engine's rule (ids are compared as they are written) and is held by the engine and the kit. What checks a
   * database against these vectors skips it.
   */
  engineOnly?: true;
  /**
   * Present, and true, where `publicKey` is no key. The engine's whole check takes a key object, and there is none
   * to hand it here, so `expected.problems` was worked out with a stand-in: a key that is not a public one. It is
   * what the whole check says of any key that is refused. The backend refuses such a key when it is offered
   * for a run; a check of form alone refuses only those not marked `keyRefusedForPoint`. `expected.found` and `expected.refusal` need no stand-in: they are the
   * signature check's answer for `publicKey` as it is written.
   */
  problemsWithStandInKey?: true;
  /**
   * Present, and true, where `publicKey` has the form of a key (the one spelling of 32 bytes in base64url) and is
   * refused for its point. A check of form alone lets such a key through; the backend refuses it.
   */
  keyRefusedForPoint?: true;
  /**
   * Present where a database refuses for a reason of its own before it reaches what `expected.problems` states:
   * the reason it gives. `expected.problems` is the engine's answer with `publicKey` taken as the run's key.
   */
  databaseAnswersFirst?: "unexpected_key";
  /** Something a reader must know of this case. */
  note?: string;
};

// ---- keys that are no key because of the point they hold (see `runPublicKeyOf`) ----
const FIELD = 2n ** 255n - 19n;
/** 32 bytes for a y and the bit for x, as a key is written: least byte first, the bit at the top of the last. */
const pointText = (y: bigint, bit: 0 | 1 = 0) => {
  const bytes = Buffer.from(y.toString(16).padStart(64, "0"), "hex").reverse();
  bytes[31] = bytes[31]! | (bit << 7);
  return bytes.toString("base64url");
};
const Y_OF_ORDER_8 = 2707385501144840649318225287225658788936804267575313519463743609750303402022n;
/** Every way 32 bytes can be read as one of the eight points of small order: fourteen of them. */
const SMALL_ORDER_KEYS: readonly { name: string; publicKey: string }[] = [
  { name: "the neutral point (y = 1)", publicKey: pointText(1n) },
  { name: "the neutral point with the bit for x set", publicKey: pointText(1n, 1) },
  { name: "the neutral point with y written as p + 1", publicKey: pointText(FIELD + 1n) },
  { name: "the neutral point with y written as p + 1 and the bit for x set", publicKey: pointText(FIELD + 1n, 1) },
  { name: "the point of order 2 (y = p - 1)", publicKey: pointText(FIELD - 1n) },
  { name: "the point of order 2 with the bit for x set", publicKey: pointText(FIELD - 1n, 1) },
  { name: "a point of order 4 (y = 0)", publicKey: pointText(0n) },
  { name: "the other point of order 4 (y = 0, the bit for x set)", publicKey: pointText(0n, 1) },
  { name: "a point of order 4 with y written as p", publicKey: pointText(FIELD) },
  { name: "the other point of order 4 with y written as p", publicKey: pointText(FIELD, 1) },
  { name: "a point of order 8", publicKey: pointText(Y_OF_ORDER_8) },
  { name: "a point of order 8, the bit for x set", publicKey: pointText(Y_OF_ORDER_8, 1) },
  { name: "a point of order 8, the other y", publicKey: pointText(FIELD - Y_OF_ORDER_8) },
  { name: "a point of order 8, the other y, the bit for x set", publicKey: pointText(FIELD - Y_OF_ORDER_8, 1) },
];
/**
 * A point of the curve that is not of small order, whose y (3) is small enough to be written a second way. It is
 * a key by its form, and nobody holds a private half for it: no envelope here is signed with it.
 */
export const UNHELD_KEY = pointText(3n);
const UNHELD_KEY_WRITTEN_TWICE = pointText(FIELD + 3n);
/** 32 bytes that are no point: no x goes with y = 2. */
const OFF_CURVE_KEY = pointText(2n);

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

type Given = { name: string; envelope: unknown; publicKey?: string; stored?: Partial<Stored>; result?: Buffer; evidence?: Piece[]; engineOnly?: true; databaseAnswersFirst?: "unexpected_key"; note?: string };
/** The form of a key: the one spelling of 32 bytes in base64url. */
const hasTheFormOfAKey = (text: string) => /^[A-Za-z0-9_-]{43}$/.test(text) && Buffer.from(text, "base64url").length === 32 && Buffer.from(text, "base64url").toString("base64url") === text;

/** The id of this run with one character of it changed: `at` is the place in the text. */
const idWith = (at: number, char: string, id = RUN.runId) => `${id.slice(0, at)}${char}${id.slice(at + 1)}`;
const [VERSION_AT, VARIANT_AT] = [14, 19];
const numbered = <T>(count: number, text: (index: number) => T): T[] => Array.from({ length: count }, (_unused, index) => text(index));
/** Ids whose sequence by code unit is not their sequence in a dictionary, as written here: in sequence by code unit. */
const BY_CODE_UNIT = ["Z", "a", "a-b", "a.b", "a0", "aB", "a_b", "ab"];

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
  // A signature that anyone can write: R is the neutral point and S is 0. With the neutral point as the key it
  // verifies for every message, and with another point of small order for some.
  const anyones = { ...envelope, signature: Buffer.concat([Buffer.from(pointText(1n), "base64url"), Buffer.alloc(32)]).toString("base64url") };
  // Forms of an id. What an id may be is the schema library's rule (`z.uuid()`), and these hold it.
  const NIL = { runId: "00000000-0000-0000-0000-000000000000", workspaceId: "00000000-0000-0000-0000-000000000000", projectId: "00000000-0000-0000-0000-000000000000" };
  const ALL_F = { runId: "ffffffff-ffff-ffff-ffff-ffffffffffff", workspaceId: "ffffffff-ffff-ffff-ffff-ffffffffffff", projectId: "ffffffff-ffff-ffff-ffff-ffffffffffff" };
  const EDGES = { runId: idWith(VARIANT_AT, "9", idWith(VERSION_AT, "1")), workspaceId: idWith(VARIANT_AT, "a", idWith(VERSION_AT, "8", RUN.workspaceId)), projectId: idWith(VARIANT_AT, "b", idWith(VERSION_AT, "7", RUN.projectId)) };
  // Lists whose sequence by code unit is not a dictionary's, and lists at their limits.
  const ordered = { snapshots: BY_CODE_UNIT.map((id, index) => ({ id, sha256: index.toString(16).repeat(64) })), bindingSets: BY_CODE_UNIT.map((snapshotId, index) => ({ snapshotId, bindingsSha256: (index + 8).toString(16).repeat(64) })) };
  const byCodeUnit = signedBy(RUN_KEY.privateKey, ordered);
  const forty = { snapshots: numbered(40, (index) => ({ id: `s${String(index).padStart(2, "0")}`, sha256: createHash("sha256").update(`snapshot ${index}`, "utf8").digest("hex") })), bindingSets: numbered(40, (index) => ({ snapshotId: `s${String(index).padStart(2, "0")}`, bindingsSha256: createHash("sha256").update(`set ${index}`, "utf8").digest("hex") })) };
  const atListLimits = signedBy(RUN_KEY.privateKey, forty);
  // The evidence limit: 2,000 pieces. Each is empty, so that the file is no larger than it must be.
  const pieces = numbered(2_001, (index): Piece => ({ reference: `0a1b2c3d-0000-4000-8000-${String(index).padStart(12, "0")}`, bytes: Buffer.alloc(0) }));
  const atEvidenceLimit = signedBy(RUN_KEY.privateKey, { bindingSets: [] }, RESULT, pieces.slice(0, 2_000));
  return [
    // ---- what stands
    { name: "stands: two snapshots, one set, two pieces of evidence", envelope },
    { name: "stands: no sets and no evidence", envelope: bare, stored: { bindingSets: [] }, evidence: [] },
    { name: "stands: the server's lists and the evidence in another sequence", envelope, stored: { snapshots: [...RUN.snapshots].reverse() }, evidence: [TRACE, PICTURE] },
    {
      name: "stands: ids written in upper case, stored as they are written",
      envelope: upper,
      stored: { runId: RUN.runId.toUpperCase(), workspaceId: RUN.workspaceId.toUpperCase(), projectId: RUN.projectId.toUpperCase() },
      engineOnly: true,
      note: "Ids are compared as they are written, and here what is stored is written in upper case too. A database cannot hold this: a column of ids gives its ids back in lower case. The vector states the engine's rule and is for the engine and the kit; what checks a database skips every vector marked engineOnly.",
    },
    {
      name: "run: ids written in upper case, stored in lower case: the signature stands, and it is not this run's",
      envelope: upper,
      note: "Ids are compared as they are written, against the stored ids, which a database holds in lower case. An envelope whose ids are in upper case is an envelope (the schema allows the letters in either case) and its signature stands, and it is refused as not this run's.",
    },
    { name: "stands: every id the nil id, stored so", envelope: signedBy(RUN_KEY.privateKey, NIL), stored: NIL },
    { name: "stands: every id all f in lower case, stored so", envelope: signedBy(RUN_KEY.privateKey, ALL_F), stored: ALL_F },
    { name: "stands: ids of versions 1, 8 and 7 and of variants 9, a and b, stored so", envelope: signedBy(RUN_KEY.privateKey, EDGES), stored: EDGES },
    { name: "stands: snapshots and sets whose sequence by code unit is not a dictionary's, stored in another sequence", envelope: byCodeUnit, stored: { snapshots: [...ordered.snapshots].reverse(), bindingSets: [ordered.bindingSets[3]!, ...ordered.bindingSets.slice(0, 3), ...ordered.bindingSets.slice(4).reverse()] }, note: `The lists of an envelope are in sequence by UTF-16 code unit: ${BY_CODE_UNIT.join(", ")}. An upper-case letter comes before every lower-case one, and "-" before "." before a digit before an upper-case letter before "_" before a lower-case letter.` },
    { name: "stands: 40 snapshots and 40 sets, the most there may be", envelope: atListLimits, stored: forty },
    { name: "stands: 2,000 pieces of evidence, the most there may be", envelope: atEvidenceLimit, stored: { bindingSets: [] }, evidence: pieces.slice(0, 2_000) },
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
    { name: "malformed: sets out of sequence", envelope: { ...byCodeUnit, bindingSets: [...byCodeUnit.bindingSets].reverse() }, stored: ordered },
    { name: "malformed: evidence out of sequence", envelope: { ...envelope, evidence: [...envelope.evidence].reverse() } },
    { name: "malformed: snapshots in a dictionary's sequence, a lower-case letter before an upper-case one", envelope: { ...byCodeUnit, snapshots: [byCodeUnit.snapshots[1], byCodeUnit.snapshots[0], ...byCodeUnit.snapshots.slice(2)] }, stored: ordered },
    { name: "malformed: snapshots in a sequence that puts \"_\" before a digit", envelope: { ...byCodeUnit, snapshots: [...byCodeUnit.snapshots.slice(0, 4), byCodeUnit.snapshots[6], byCodeUnit.snapshots[4], byCodeUnit.snapshots[5], byCodeUnit.snapshots[7]] }, stored: ordered },
    // ---- malformed: a list over its limit
    { name: "malformed: 41 snapshots", envelope: { ...atListLimits, snapshots: [...atListLimits.snapshots, { id: "s40", sha256: "0".repeat(64) }] }, stored: forty },
    { name: "malformed: 41 sets", envelope: { ...atListLimits, bindingSets: [...atListLimits.bindingSets, { snapshotId: "s40", bindingsSha256: "0".repeat(64) }] }, stored: forty },
    { name: "malformed: 2,001 pieces of evidence", envelope: { ...atEvidenceLimit, evidence: [...atEvidenceLimit.evidence, { reference: pieces[2_000]!.reference, sha256: atEvidenceLimit.evidence[0]!.sha256 }] }, stored: { bindingSets: [] }, evidence: [] },
    // ---- malformed: the forms of an id (the schema library's rule)
    { name: "malformed: a run id of version 0", envelope: { ...envelope, runId: idWith(VERSION_AT, "0") } },
    { name: "malformed: a run id of version 9", envelope: { ...envelope, runId: idWith(VERSION_AT, "9") } },
    { name: "malformed: a run id of version f", envelope: { ...envelope, runId: idWith(VERSION_AT, "f") } },
    { name: "malformed: a run id of variant 7", envelope: { ...envelope, runId: idWith(VARIANT_AT, "7") } },
    { name: "malformed: a run id of variant c", envelope: { ...envelope, runId: idWith(VARIANT_AT, "c") } },
    { name: "malformed: a run id of variant 0", envelope: { ...envelope, runId: idWith(VARIANT_AT, "0") } },
    { name: "malformed: a workspace id of version 0", envelope: { ...envelope, workspaceId: idWith(VERSION_AT, "0", RUN.workspaceId) } },
    { name: "malformed: a project id of variant c", envelope: { ...envelope, projectId: idWith(VARIANT_AT, "c", RUN.projectId) } },
    { name: "malformed: a run id all F in upper case", envelope: { ...envelope, runId: ALL_F.runId.toUpperCase() }, note: "All f in lower case is an id. In upper case it is not, though other ids may be written in upper case: this is the schema library's rule as it stands, recorded here." },
    { name: "malformed: a run id in braces", envelope: { ...envelope, runId: `{${RUN.runId}}` } },
    { name: "malformed: a run id without its hyphens", envelope: { ...envelope, runId: RUN.runId.replaceAll("-", "") } },
    { name: "malformed: a run id with urn:uuid: before it", envelope: { ...envelope, runId: `urn:uuid:${RUN.runId}` } },
    { name: "malformed: a run id with a space before it", envelope: { ...envelope, runId: ` ${RUN.runId}` } },
    { name: "malformed: a run id with a line break after it", envelope: { ...envelope, runId: `${RUN.runId}\n` } },
    // ---- malformed: the key is no key
    { name: "key: not 32 bytes", envelope, publicKey: "AAAA" },
    { name: "key: empty", envelope, publicKey: "" },
    { name: "key: 32 bytes in base64 with its padding, not base64url", envelope, publicKey: `${Buffer.from(RUN_KEY.publicKey, "base64url").toString("base64")}` },
    { name: "key: the run's key spelled another way", envelope, publicKey: keyRespelled },
    { name: "key: 33 bytes", envelope, publicKey: Buffer.concat([Buffer.from(RUN_KEY.publicKey, "base64url"), Buffer.from([0])]).toString("base64url") },
    { name: "an envelope that is malformed, with a key that is no key: malformed comes first", envelope: {}, publicKey: "AAAA" },
    // ---- malformed: the key is 32 bytes spelled the one way, and its point is no key
    {
      name: "key: the neutral point, with the signature anyone can write (R the neutral point, S 0)",
      envelope: anyones,
      publicKey: SMALL_ORDER_KEYS[0]!.publicKey,
      note: "Were this key let through, this signature would verify for every message, and any envelope would stand for a run that registered it. A key as text is refused for its point. (A key object handed to the engine's own check is not asked about its point.)",
    },
    ...SMALL_ORDER_KEYS.slice(1).map((key) => ({ name: `key: of small order: ${key.name}`, envelope: anyones, publicKey: key.publicKey })),
    { name: "key: of small order (the neutral point), with an envelope signed by the run's key", envelope, publicKey: SMALL_ORDER_KEYS[0]!.publicKey },
    { name: "key: a point of the curve with its y written a second way (3 as p + 3)", envelope, publicKey: UNHELD_KEY_WRITTEN_TWICE },
    { name: "key: 32 bytes that are no point of the curve (y = 2)", envelope, publicKey: OFF_CURVE_KEY },
    // ---- signature
    { name: "signature: signed with another key", envelope: signedBy(OTHER_KEY.privateKey) },
    { name: "signature: checked with a key that is not the one it was signed with", envelope, publicKey: OTHER_KEY.publicKey },
    { name: "signature: the key is a point of the curve that is not of small order (y = 3): it is a key, and the signature anyone can write does not verify with it", envelope: anyones, publicKey: UNHELD_KEY, note: "The same point with its y written as p + 3 is no key. Nobody holds a private half for this one; it is here to show a key that is let through." },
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
    { name: "run: another run's envelope, replayed with that run's own key", envelope: signedBy(OTHER_KEY.privateKey, { runId: OTHER_RUN }), publicKey: OTHER_KEY.publicKey, databaseAnswersFirst: "unexpected_key", note: "The signature stands with the other run's key. A server refuses that key first, because it is not the key registered for this run." },
    // ---- snapshots
    { name: "snapshots: one fewer stored", envelope, stored: { snapshots: [RUN.snapshots[1]!] } },
    { name: "snapshots: one more stored", envelope, stored: { snapshots: [...RUN.snapshots, { id: "terms-r2", sha256: "9".repeat(64) }] } },
    { name: "snapshots: the same two ids stored, each with another hash", envelope, stored: { snapshots: RUN.snapshots.map((entry, index) => ({ ...entry, sha256: String(index + 5).repeat(64) })) } },
    { name: "snapshots: another hash stored", envelope, stored: { snapshots: [RUN.snapshots[0]!, { ...RUN.snapshots[1]!, sha256: "7".repeat(64) }] } },
    { name: "snapshots: another id stored", envelope, stored: { snapshots: [{ ...RUN.snapshots[0]!, id: "limits-r2" }, RUN.snapshots[1]!] } },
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
    { name: "several: another run, other snapshots, other sets, another result and altered evidence", envelope, stored: { runId: OTHER_RUN, snapshots: [{ id: "terms-r2", sha256: "9".repeat(64) }], bindingSets: [] }, result: Buffer.from("{}\n", "utf8"), evidence: [PICTURE, { reference: TRACE.reference, bytes: PICTURE.bytes }] },
    { name: "several: another result and a piece of evidence missing", envelope, result: Buffer.from("{}\n", "utf8"), evidence: [TRACE] },
  ];
}

/**
 * What stands in for a key that is no key, when the engine's whole check is asked: a key that is not a public one.
 * Every vector worked out with it says so (`problemsWithStandInKey`).
 */
const NO_KEY = RUN_KEY.privateKey;

export function envelopeVectors(): { envelopeVersion: number; testKeys: { note: string; run: string; other: string }; markers: { engineOnly: string; problemsWithStandInKey: string; keyRefusedForPoint: string; databaseAnswersFirst: string }; vectors: EnvelopeVector[] } {
  const vectors = cases().map((given): EnvelopeVector => {
    const publicKey = given.publicKey ?? RUN_KEY.publicKey;
    const stored = { ...RUN, ...given.stored };
    const result = given.result ?? RESULT;
    const evidence = given.evidence ?? [PICTURE, TRACE];
    const finding = checkEnvelopeSignatureWithKeyText(given.envelope, publicKey);
    const runKey = runPublicKeyOf(publicKey);
    const problems = envelopeProblems(given.envelope, { ...stored, runKey: runKey ?? NO_KEY }, result, new Map(evidence.map((piece) => [piece.reference, piece.bytes])));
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
      expected: { keyAccepted: isRunPublicKeyText(publicKey), found: finding.found, refusal: finding.found === "stands" ? null : finding.refusal, problems },
      ...(given.engineOnly === undefined ? {} : { engineOnly: given.engineOnly }),
      ...(runKey === undefined ? { problemsWithStandInKey: true as const } : {}),
      ...(runKey === undefined && hasTheFormOfAKey(publicKey) ? { keyRefusedForPoint: true as const } : {}),
      ...(given.databaseAnswersFirst === undefined ? {} : { databaseAnswersFirst: given.databaseAnswersFirst }),
      ...(given.note === undefined ? {} : { note: given.note }),
    };
  });
  return {
    envelopeVersion: ENVELOPE_VERSION,
    testKeys: { note: "TEST keys, the public halves. Each private half is made from a sentence written in test/vectors/envelope-cases.ts. They are no credential and nothing may trust them.", run: RUN_KEY.publicKey, other: OTHER_KEY.publicKey },
    markers: {
      engineOnly: "What the server stored in this vector is something a database cannot hold (ids not in lower case). It states the engine's rule, that ids are compared as they are written. What checks a database against this file skips every vector that has it.",
      problemsWithStandInKey: "publicKey is no key here, so expected.problems was worked out by handing the engine's whole check a stand-in (a key that is not a public one). expected.keyAccepted, expected.found and expected.refusal are the answers for publicKey as written. The backend refuses such a key when it is offered for a run. Where keyRefusedForPoint is absent, a check of the key's form refuses it too.",
      keyRefusedForPoint: "publicKey has the form of a key (the one spelling of 32 bytes in base64url) and is refused for the point those bytes are: its y is written a second way, the bytes are no point of the curve, or the point is of small order. A check of form alone lets it through, so a database that checks form only would hold it; the backend refuses it when it is offered, and again when a result is submitted.",
      databaseAnswersFirst: "The reason a database gives for this vector before it reaches what expected.problems states. expected.problems is the engine's answer with publicKey taken as the run's key; a database is given the run's registered key as well, and refuses on that first.",
    },
    vectors,
  };
}

/** The file of an envelope version: the version does not change without the name changing. */
export const envelopeVectorsFile = (envelopeVersion: number) => `envelope-v${envelopeVersion}.json`;

export const envelopeVectorsText = () => `${JSON.stringify(envelopeVectors(), null, 2)}\n`;

/** Every sentence an envelope can be refused in. The vectors hold a case of each. */
export const EVERY_REFUSAL: readonly string[] = Object.values(ENVELOPE_REFUSALS);
