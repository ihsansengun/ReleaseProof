// The envelope a result is signed in: the engine's side of stage 7 of docs/design/TRUSTED-BINDING.md, and stage
// E1 of docs/design/RESULT-ENVELOPE.md. The text a worker signs, the signature check by its name, every check a
// server makes of an envelope, and the vectors that hold a server's copy and its database to the engine. One
// module uses it for a run: run-key.ts, for a remote run that is told to sign its result (stage E2;
// remote-run-signed.test.ts). A test below holds every source file that refers to it, and what the module itself reaches for.
import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkEnvelopeSignature, checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, envelopeProblems, isRunPublicKeyText, ResultEnvelope, runPublicKeyOf, signedEnvelopeText } from "../src/remote/envelope.ts";
import { signResultEnvelope } from "../src/remote/envelope-signing.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { envelopeVectors, envelopeVectorsFile, envelopeVectorsText, ENVELOPE_VERSION, EVERY_REFUSAL, TEST_KEY_SENTENCES, UNHELD_KEY, type EnvelopeVector } from "./vectors/envelope-cases.ts";

const RUN = { runId: "a0000000-0000-4000-8000-000000000401", workspaceId: "a0000000-0000-4000-8000-00000000000a", projectId: "a0000000-0000-4000-8000-000000000101" };
const SNAPSHOTS = [{ id: "rules-r3", sha256: "1".repeat(64) }, { id: "limits-r1", sha256: "2".repeat(64) }];
const SETS = [{ snapshotId: "rules-r3", bindingsSha256: "3".repeat(64) }];
const RESULT = Buffer.from('{"formatVersion":1,"verdict":"unverified"}\n', "utf8");
const PICTURE = { reference: "0a1b2c3d-0000-4000-8000-000000000001", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]) };
const TRACE = { reference: "0a1b2c3d-0000-4000-8000-000000000002", bytes: Buffer.from("trace") };
const worker = generateKeyPairSync("ed25519");
const signed = (change: Partial<Parameters<typeof signResultEnvelope>[0]> = {}, key = worker.privateKey) => signResultEnvelope({ ...RUN, snapshots: SNAPSHOTS, bindingSets: SETS, result: RESULT, evidence: [TRACE, PICTURE], ...change }, key);
const stored = (change: Record<string, unknown> = {}) => ({ ...RUN, snapshots: SNAPSHOTS, bindingSets: SETS, runKey: worker.publicKey, ...change });
const kept = new Map([[PICTURE.reference, PICTURE.bytes], [TRACE.reference, TRACE.bytes]]);

test("what a worker signs is this exact text, and an envelope signed with the run's key stands", () => {
  const envelope = signed();
  const { signature: _signature, ...statement } = envelope;
  assert.equal(
    signedEnvelopeText(statement),
    [
      "releaseproof-result-envelope-v1",
      "1",
      RUN.runId,
      RUN.workspaceId,
      RUN.projectId,
      "2",
      `limits-r1 ${"2".repeat(64)}`,
      `rules-r3 ${"1".repeat(64)}`,
      "1",
      `rules-r3 ${"3".repeat(64)}`,
      // The hash of the result's bytes (here they are text, and the hash of that text is the same).
      sha256Hex(RESULT.toString("utf8")),
      "2",
      // The hash of the six bytes of the picture as they are: 89 50 4e 47 00 ff.
      `${PICTURE.reference} ffdb519b788f33bddc8647611c3a24cc5e1a9ef5780c1f6f828a637c309ad8f1`,
      `${TRACE.reference} ${sha256Hex("trace")}`,
    ].join("\n"),
  );
  assert.deepEqual(envelopeProblems(envelope, stored(), RESULT, kept), []);
  // In whatever sequence the worker listed things, and whatever sequence the server kept them in.
  assert.deepEqual(signed({ snapshots: [...SNAPSHOTS].reverse(), evidence: [PICTURE, TRACE] }), envelope);
  assert.deepEqual(envelopeProblems(envelope, stored({ snapshots: [...SNAPSHOTS].reverse() }), RESULT, new Map([...kept].reverse())), []);
  assert.throws(() => signed({ result: RESULT.toString("utf8") as never }), /signed as bytes/);
  // A run with no evidence and no set signs that too.
  const bare = signed({ bindingSets: [], evidence: [] });
  assert.deepEqual(envelopeProblems(bare, stored({ bindingSets: [] }), RESULT, new Map()), []);
  assert.throws(() => signResultEnvelope({ ...RUN, snapshots: SNAPSHOTS, bindingSets: SETS, result: RESULT, evidence: [] }, worker.publicKey));
});

test("an envelope that is not for this run, these sets, this result and this evidence does not stand", () => {
  const envelope = signed();
  const problems = (given: unknown, store = stored(), text = RESULT, evidence: ReadonlyMap<string, Buffer> = kept) => envelopeProblems(given, store, text, evidence);
  // Signed by another key; altered after signing in any field; not an envelope at all.
  assert.deepEqual(problems(signed({}, generateKeyPairSync("ed25519").privateKey)), [ENVELOPE_REFUSALS.signature]);
  const altered: Partial<ResultEnvelope>[] = [
    { runId: "b0000000-0000-4000-8000-000000000401" },
    { workspaceId: RUN.projectId },
    { projectId: RUN.workspaceId },
    { resultSha256: "4".repeat(64) },
    { snapshots: [envelope.snapshots[0]!] },
    { bindingSets: [] },
    { bindingSets: [{ snapshotId: "rules-r3", bindingsSha256: "5".repeat(64) }] },
    { evidence: [envelope.evidence[0]!] },
    { evidence: [{ ...envelope.evidence[0]!, sha256: "6".repeat(64) }, envelope.evidence[1]!] },
  ];
  for (const change of altered) assert.deepEqual(problems({ ...envelope, ...change }), [ENVELOPE_REFUSALS.signature], JSON.stringify(change).slice(0, 60));
  for (const wrong of [undefined, null, "envelope", {}, { ...envelope, more: 1 }, { ...envelope, envelopeVersion: 2 }, { ...envelope, signature: `${envelope.signature}A` }, { ...envelope, snapshots: [...envelope.snapshots].reverse() }, { ...envelope, evidence: [envelope.evidence[0], envelope.evidence[0]] }]) {
    assert.deepEqual(problems(wrong), [ENVELOPE_REFUSALS.malformed], JSON.stringify(wrong)?.slice(0, 60));
  }
  assert.deepEqual(problems(envelope, stored({ runKey: worker.privateKey })), [ENVELOPE_REFUSALS.key]);
  assert.deepEqual(problems(envelope, stored({ runKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey })), [ENVELOPE_REFUSALS.key]);
  // Genuinely signed, and for something else than the server stored for this run.
  assert.deepEqual(problems(envelope, stored({ runId: "b0000000-0000-4000-8000-000000000401" })), [ENVELOPE_REFUSALS.run]);
  assert.deepEqual(problems(envelope, stored({ projectId: RUN.workspaceId })), [ENVELOPE_REFUSALS.run]);
  assert.deepEqual(problems(envelope, stored({ snapshots: [SNAPSHOTS[0]] })), [ENVELOPE_REFUSALS.snapshots]);
  assert.deepEqual(problems(envelope, stored({ snapshots: [SNAPSHOTS[0], { ...SNAPSHOTS[1]!, sha256: "7".repeat(64) }] })), [ENVELOPE_REFUSALS.snapshots]);
  assert.deepEqual(problems(envelope, stored({ bindingSets: [] })), [ENVELOPE_REFUSALS.sets]);
  assert.deepEqual(problems(envelope, stored({ bindingSets: [{ snapshotId: "rules-r3", bindingsSha256: "8".repeat(64) }] })), [ENVELOPE_REFUSALS.sets]);
  assert.deepEqual(problems(signed({ bindingSets: [] }), stored()), [ENVELOPE_REFUSALS.sets]);
  // The result submitted is not, byte for byte, the one signed.
  const text = RESULT.toString("utf8");
  for (const other of [`${text} `, text.trimEnd(), text.replace("unverified", "passed"), ""]) assert.deepEqual(problems(envelope, stored(), Buffer.from(other, "utf8")), [ENVELOPE_REFUSALS.result], JSON.stringify(other));
  assert.deepEqual(problems(envelope, stored(), text as never), [ENVELOPE_REFUSALS.result], "a result that is not bytes");
  // Bytes that are no text are told apart all the same: two results that would read as one text are two results.
  const [odd, other] = [Buffer.from([0x7b, 0xff, 0x7d]), Buffer.from([0x7b, 0xfe, 0x7d])];
  assert.equal(odd.toString("utf8"), other.toString("utf8"));
  assert.deepEqual(problems(signed({ result: odd }), stored(), odd), []);
  assert.deepEqual(problems(signed({ result: odd }), stored(), other), [ENVELOPE_REFUSALS.result]);
  // Another workspace, as another run or project.
  assert.deepEqual(problems(envelope, stored({ workspaceId: RUN.projectId })), [ENVELOPE_REFUSALS.run]);
  // A signature spelled another way than its one spelling is not that signature.
  const last = envelope.signature.slice(-1);
  const spelledOtherwise = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].map((char) => `${envelope.signature.slice(0, -1)}${char}`).filter((candidate) => candidate !== envelope.signature && Buffer.from(candidate, "base64url").equals(Buffer.from(envelope.signature, "base64url")));
  assert.ok(spelledOtherwise.length > 0, `no other spelling of a signature ending in ${last}`);
  for (const candidate of spelledOtherwise) assert.deepEqual(problems({ ...envelope, signature: candidate }), [ENVELOPE_REFUSALS.signature]);
  // What is handed over oddly is refused, not thrown on.
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([[PICTURE.reference, undefined as never], [TRACE.reference, TRACE.bytes]])), [ENVELOPE_REFUSALS.evidenceMissing]);
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([[PICTURE.reference, "bytes" as never], [TRACE.reference, TRACE.bytes]])), [ENVELOPE_REFUSALS.evidenceMissing]);
  assert.deepEqual(problems(new Proxy({}, { get: () => { throw new Error("no"); }, ownKeys: () => { throw new Error("no"); } })), [ENVELOPE_REFUSALS.malformed]);
  // Evidence: one missing, one more, one altered, one under another's reference.
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([[PICTURE.reference, PICTURE.bytes]])), [ENVELOPE_REFUSALS.evidenceMissing]);
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([...kept, ["0a1b2c3d-0000-4000-8000-000000000003", Buffer.from("x")]])), [ENVELOPE_REFUSALS.evidenceMissing]);
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([[PICTURE.reference, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 254])], [TRACE.reference, TRACE.bytes]])), [ENVELOPE_REFUSALS.evidenceAltered]);
  assert.deepEqual(problems(envelope, stored(), RESULT, new Map([[PICTURE.reference, TRACE.bytes], [TRACE.reference, PICTURE.bytes]])), [ENVELOPE_REFUSALS.evidenceAltered]);
  // Every reason is one of the fixed ones and holds nothing of what was handed over.
  for (const reason of Object.values(ENVELOPE_REFUSALS)) assert.ok(!/[0-9a-f]{8}/.test(reason));
});

test("nothing signed for another purpose verifies as an envelope, and no field can run into the next", () => {
  const envelope = signed();
  const { signature: _signature, ...statement } = envelope;
  assert.ok(signedEnvelopeText(statement).startsWith("releaseproof-result-envelope-v1\n"));
  // The lengths of the lists are in the text: a snapshot cannot be read as a set, nor a set as evidence.
  const moved = signedEnvelopeText({ ...statement, snapshots: [statement.snapshots[1]!], bindingSets: [{ snapshotId: statement.snapshots[0]!.id, bindingsSha256: statement.snapshots[0]!.sha256 }, ...statement.bindingSets] });
  assert.notEqual(moved, signedEnvelopeText(statement));
  // What has no one sequence has no text to sign.
  assert.throws(() => signedEnvelopeText({ ...statement, evidence: [...statement.evidence].reverse() }));
  assert.throws(() => signedEnvelopeText({ ...statement, snapshots: [statement.snapshots[0]!, statement.snapshots[0]!] }));
  // A reference or an id that could hold a space or a line break is no envelope.
  for (const reference of ["a b", "a\nb", "", "0A1B2C3D-0000-4000-8000-000000000001"]) assert.throws(() => signed({ evidence: [{ reference, bytes: Buffer.from("x") }] }));
  for (const id of ["a b", "a\nb", ""]) assert.throws(() => signed({ snapshots: [{ id, sha256: "1".repeat(64) }] }));
});


// ---- the signature check, by its name ---------------------------------------------

const textOf = (key: typeof worker.publicKey) => String(key.export({ format: "jwk" }).x);

test("the signature check finds one of three things: the envelope stands, it is malformed, or its signature does not verify", () => {
  const envelope = signed();
  // It stands: the envelope is given back as it was read, and nothing is asked of the run, the result or the evidence.
  assert.deepEqual(checkEnvelopeSignature(envelope, worker.publicKey), { found: "stands", envelope });
  assert.deepEqual(checkEnvelopeSignature(JSON.parse(JSON.stringify(envelope)), worker.publicKey), { found: "stands", envelope });
  // Not an envelope: malformed, in the fixed sentence, and nothing is given back.
  for (const wrong of [undefined, null, "envelope", {}, [], { ...envelope, more: 1 }, { ...envelope, envelopeVersion: 2 }, { ...envelope, signature: `${envelope.signature}A` }, { ...envelope, snapshots: [...envelope.snapshots].reverse() }, { ...envelope, evidence: [envelope.evidence[0], envelope.evidence[0]] }]) {
    assert.deepEqual(checkEnvelopeSignature(wrong, worker.publicKey), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  }
  // Something that throws when it is read is malformed too, and never an error.
  const throwing = new Proxy({}, { ownKeys: () => { throw new Error("no"); }, get: () => { throw new Error("no"); } });
  assert.deepEqual(checkEnvelopeSignature(throwing, worker.publicKey), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  // A key that is not an Ed25519 public key: malformed, in the sentence of the key.
  for (const key of [worker.privateKey, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey, generateKeyPairSync("x25519").publicKey]) {
    assert.deepEqual(checkEnvelopeSignature(envelope, key), { found: "malformed", refusal: ENVELOPE_REFUSALS.key });
  }
  // What is not an envelope is malformed whatever the key is: the shape is read first.
  assert.deepEqual(checkEnvelopeSignature({}, worker.privateKey), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  // An envelope whose signature does not verify with this key: the envelope is given back as read, beside the sentence.
  const other = generateKeyPairSync("ed25519");
  assert.deepEqual(checkEnvelopeSignature(envelope, other.publicKey), { found: "signature", refusal: ENVELOPE_REFUSALS.signature, envelope });
  const moved = { ...envelope, runId: "b0000000-0000-4000-8000-000000000401" };
  assert.deepEqual(checkEnvelopeSignature(moved, worker.publicKey), { found: "signature", refusal: ENVELOPE_REFUSALS.signature, envelope: moved });
});

test("the signature check takes the key as a server holds it: 32 bytes in base64url, spelled one way, and anything else is no key", () => {
  const envelope = signed();
  const key = textOf(worker.publicKey);
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, key), { found: "stands", envelope });
  assert.ok(runPublicKeyOf(key)!.equals(worker.publicKey));
  assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, textOf(generateKeyPairSync("ed25519").publicKey)), { found: "signature", refusal: ENVELOPE_REFUSALS.signature, envelope });
  const bytes = Buffer.from(key, "base64url");
  const respelled = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].map((char) => `${key.slice(0, -1)}${char}`).filter((candidate) => candidate !== key && Buffer.from(candidate, "base64url").equals(bytes));
  assert.ok(respelled.length > 0);
  // Not a text; not 32 bytes; the right bytes in another spelling or another alphabet; a private key's own text; a key object.
  const none: unknown[] = [undefined, null, 7, {}, [key], "", "AAAA", key.slice(0, -1), `${key}A`, ` ${key}`, `${key}\n`, bytes.toString("base64"), bytes.toString("hex"), ...respelled, worker.publicKey, worker.publicKey.export({ format: "pem", type: "spki" })];
  // Whether a key may be registered is the same question, answered yes or no, and it hands back no key.
  assert.equal(isRunPublicKeyText(key), true);
  assert.equal(isRunPublicKeyText(new Proxy({}, { get: () => { throw new Error("no"); } })), false);
  for (const wrong of none) {
    assert.equal(isRunPublicKeyText(wrong), false, String(wrong).slice(0, 40));
    assert.equal(runPublicKeyOf(wrong), undefined, String(wrong).slice(0, 40));
    assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, wrong), { found: "malformed", refusal: ENVELOPE_REFUSALS.key }, String(wrong).slice(0, 40));
    // The shape is read first here too.
    assert.deepEqual(checkEnvelopeSignatureWithKeyText({}, wrong), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  }
  // The key of another kind of curve has 32 bytes too. They are read as an Ed25519 key's: where they are a point of
  // that curve (about half the time) it is a key that verifies nothing, and where they are not it is no key.
  const others = Array.from({ length: 40 }, () => Buffer.from(textOf(generateKeyPairSync("x25519").publicKey), "base64url"));
  for (const other of others) assert.equal(checkEnvelopeSignatureWithKeyText(envelope, other.toString("base64url")).found, mayBeAKey(other) ? "signature" : "malformed");
  assert.ok(others.some(mayBeAKey) && !others.every(mayBeAKey));
});

// ---- the point of a key that is handed over as text ---------------------------------
// The curve's arithmetic written out here a second time, another way than the module writes it (a point is found
// by taking the root, as RFC 8032 5.1.3 does, where the module asks only whether there is one), so that the
// module's rule is held to something other than itself.
const P = 2n ** 255n - 19n;
const inField = (value: bigint) => ((value % P) + P) % P;
const toThe = (base: bigint, exponent: bigint) => {
  let [result, square] = [1n, inField(base)];
  for (let left = exponent; left > 0n; left >>= 1n) {
    if (left & 1n) result = inField(result * square);
    square = inField(square * square);
  }
  return result;
};
const oneOver = (value: bigint) => toThe(value, P - 2n);
const D = inField(-121665n * oneOver(121666n));
type Point = readonly [bigint, bigint];
/** The point 32 bytes are, read as OpenSSL reads them (y taken as it is, in the field), or nothing where there is no x. */
function pointOf(bytes: Buffer): Point | undefined {
  const low = Buffer.from(bytes).reverse();
  const bit = low[0]! >> 7;
  low[0] = low[0]! & 0x7f;
  const y = inField(BigInt(`0x${low.toString("hex")}`));
  const [u, v] = [inField(y * y - 1n), inField(D * y * y + 1n)];
  let x = inField(u * toThe(v, 3n) * toThe(u * toThe(v, 7n), (P - 5n) / 8n));
  if (inField(v * x * x) === inField(-u)) x = inField(x * toThe(2n, (P - 1n) / 4n));
  else if (inField(v * x * x) !== u) return undefined;
  if (Number(x & 1n) !== bit) x = inField(-x);
  assert.equal(inField(-x * x + y * y), inField(1n + D * x * x * y * y), "the point found is on the curve");
  return [x, y];
}
const sum = ([x1, y1]: Point, [x2, y2]: Point): Point => {
  const k = inField(D * x1 * x2 * y1 * y2);
  return [inField((x1 * y2 + x2 * y1) * oneOver(1n + k)), inField((y1 * y2 + x1 * x2) * oneOver(1n - k))];
};
const eightTimes = (point: Point) => [1, 2, 3].reduce<Point>((at) => sum(at, at), point);
const isSmall = (point: Point) => { const [x, y] = eightTimes(point); return x === 0n && y === 1n; };
const bytesOf = (y: bigint, bit = 0) => {
  const bytes = Buffer.from(y.toString(16).padStart(64, "0"), "hex").reverse();
  bytes[31] = bytes[31]! | (bit << 7);
  return bytes;
};
const yOf = (bytes: Buffer) => { const low = Buffer.from(bytes).reverse(); low[0] = low[0]! & 0x7f; return BigInt(`0x${low.toString("hex")}`); };
/** The rule, stated from the arithmetic above: y below P, a point of the curve, and not one that eight times over is the neutral point. */
const mayBeAKey = (bytes: Buffer) => { const point = yOf(bytes) < P ? pointOf(bytes) : undefined; return point !== undefined && !isSmall(point); };
/** What OpenSSL would take these bytes for, with nothing asked of them. */
const unasked = (bytes: Buffer) => createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: bytes.toString("base64url") }, format: "jwk" });

test("a key as text is refused for its point: a point of small order in every way it can be written, a y written a second way, and bytes that are no point of the curve", () => {
  const envelope = signed();
  const refused = (bytes: Buffer, what: string) => {
    assert.equal(runPublicKeyOf(bytes.toString("base64url")), undefined, what);
    assert.equal(isRunPublicKeyText(bytes.toString("base64url")), false, what);
    assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, bytes.toString("base64url")), { found: "malformed", refusal: ENVELOPE_REFUSALS.key }, what);
  };
  // The points of small order, found here and not taken from the module: every y that with either bit gives a
  // point which eight times over is the neutral point. They are found by going through the 8 points themselves:
  // the neutral point, the point of order 2, the two of order 4, and the four of order 8 (the roots of the two of order 4).
  const order8 = 2707385501144840649318225287225658788936804267575313519463743609750303402022n;
  const smallY = [1n, P - 1n, 0n, order8, P - order8];
  const points = new Set<string>();
  for (const y of smallY) for (const bit of [0, 1]) {
    const point = pointOf(bytesOf(y, bit));
    assert.ok(point !== undefined && isSmall(point), `${y} is the y of a point of small order`);
    points.add(point.join(" "));
  }
  assert.equal(points.size, 8, "the eight points of small order, and no more");
  // The four of order 8 are of order 8 and no less; the two of y = 0 are of order 4.
  for (const y of [order8, P - order8]) { const point = pointOf(bytesOf(y))!; const four = sum(sum(point, point), sum(point, point)); assert.deepEqual(four, [0n, P - 1n]); }
  { const point = pointOf(bytesOf(0n))!; assert.deepEqual(sum(point, point), [0n, P - 1n]); }
  // Every way 32 bytes are read as one of them: each y, and the two of them that can be written a second way
  // (0 as p, 1 as p + 1), with either bit. Fourteen. All are refused, and OpenSSL would have taken every one.
  const everyWay = [...smallY, P, P + 1n].flatMap((y) => [bytesOf(y, 0), bytesOf(y, 1)]);
  assert.equal(new Set(everyWay.map((bytes) => bytes.toString("hex"))).size, 14);
  for (const bytes of everyWay) {
    assert.equal(unasked(bytes).asymmetricKeyType, "ed25519");
    refused(bytes, bytes.toString("hex"));
  }
  // Why: with the neutral point as the key, one signature anyone can write verifies every message. The engine's
  // check of a key object asks nothing of the point and says such an envelope stands; the check of a key as text refuses the key.
  const anyones = Buffer.concat([bytesOf(1n), Buffer.alloc(32)]);
  for (let index = 0; index < 16; index += 1) assert.ok(verify(null, Buffer.from(`any message ${index}`), unasked(bytesOf(1n)), anyones));
  const forged = { ...envelope, runId: "b0000000-0000-4000-8000-000000000401", signature: anyones.toString("base64url") };
  assert.equal(checkEnvelopeSignature(forged, unasked(bytesOf(1n))).found, "stands");
  assert.deepEqual(checkEnvelopeSignatureWithKeyText(forged, bytesOf(1n).toString("base64url")), { found: "malformed", refusal: ENVELOPE_REFUSALS.key });
  // A y that is not below p, whatever it is: all 19 of them, with either bit.
  for (let over = 0n; over < 19n; over += 1n) for (const bit of [0, 1]) refused(bytesOf(P + over, bit), `y = p + ${over}`);
  assert.equal(bytesOf(P + 18n, 1).toString("hex"), "ff".repeat(32));
  // The same point with its y below p is a key, where it is a point and not of small order: y = 3 is one.
  assert.ok(mayBeAKey(bytesOf(3n)));
  assert.ok(runPublicKeyOf(bytesOf(3n).toString("base64url")) !== undefined);
  assert.equal(bytesOf(3n).toString("base64url"), UNHELD_KEY);
  refused(bytesOf(P + 3n), "3 written as p + 3");
  // Bytes that are no point: y = 2 has no x.
  assert.equal(pointOf(bytesOf(2n)), undefined);
  refused(bytesOf(2n), "y = 2");
  // The low y, and the y just below p, each with either bit: the module's answer is the arithmetic's.
  let [let_through, held_back] = [0, 0];
  const held = (bytes: Buffer) => {
    const expected = mayBeAKey(bytes);
    assert.equal(runPublicKeyOf(bytes.toString("base64url")) !== undefined, expected, bytes.toString("hex"));
    assert.equal(isRunPublicKeyText(bytes.toString("base64url")), expected, bytes.toString("hex"));
    if (expected) let_through += 1; else held_back += 1;
  };
  for (let y = 0n; y < 300n; y += 1n) for (const bit of [0, 1]) { held(bytesOf(y, bit)); held(bytesOf(P - 1n - y, bit)); }
  // And for 32 bytes made from a count, which are a point about half the time.
  for (let index = 0; index < 1_500; index += 1) held(createHash("sha256").update(`bytes ${index}`).digest());
  assert.ok(let_through > 600 && held_back > 600, `${let_through} let through, ${held_back} held back`);
  // Every key that is made as a key is let through, and is the same key.
  for (let index = 0; index < 200; index += 1) {
    const made = generateKeyPairSync("ed25519").publicKey;
    const read = runPublicKeyOf(textOf(made));
    assert.ok(read !== undefined && read.equals(made));
    assert.ok(mayBeAKey(Buffer.from(textOf(made), "base64url")));
  }
});

test("the signature check answers, and never throws, whatever it is handed as a key; the whole check is as it always was", () => {
  const envelope = signed();
  const key = textOf(worker.publicKey);
  const shapedLikeOne = { type: "public", asymmetricKeyType: "ed25519" };
  // Shaped like a key object, and holding a real key in a form the verifying function would have read.
  const carrying = { type: "public", asymmetricKeyType: "ed25519", key: worker.publicKey.export({ format: "pem", type: "spki" }), format: "pem" };
  const throwing = new Proxy({}, { get: () => { throw new Error("no"); }, getPrototypeOf: () => { throw new Error("no"); } });
  const notKeyObjects: unknown[] = [undefined, null, 7, "", key, {}, [], shapedLikeOne, carrying, throwing, worker.publicKey.export({ format: "pem", type: "spki" }), worker.publicKey.export({ format: "jwk" }), Buffer.from(key, "base64url")];
  for (const wrong of notKeyObjects) {
    assert.deepEqual(checkEnvelopeSignature(envelope, wrong as never), { found: "malformed", refusal: ENVELOPE_REFUSALS.key });
    // The shape is read first.
    assert.deepEqual(checkEnvelopeSignature({}, wrong as never), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  }
  // Key objects that are not an Ed25519 public key.
  for (const wrong of [worker.privateKey, generateKeyPairSync("ed448").publicKey, generateKeyPairSync("x25519").publicKey, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey, generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey]) {
    assert.deepEqual(checkEnvelopeSignature(envelope, wrong), { found: "malformed", refusal: ENVELOPE_REFUSALS.key });
  }
  // The whole check is the engine's own, called with a key object. Handed what is not one, it does what it always
  // did, which for nothing at all and for a plain object is to throw: that is a caller's mistake, not an envelope's.
  const whole = (runKey: unknown) => envelopeProblems(envelope, stored({ runKey }), RESULT, kept);
  assert.throws(() => whole(undefined), TypeError);
  assert.throws(() => whole(null), TypeError);
  assert.throws(() => whole(shapedLikeOne), { code: "ERR_INVALID_ARG_TYPE" });
  assert.deepEqual(whole(key), [ENVELOPE_REFUSALS.key]);
  assert.deepEqual(envelopeProblems({}, stored({ runKey: undefined }), RESULT, kept), [ENVELOPE_REFUSALS.malformed]);
});

test("the whole check begins with the signature check and says what it says: where the signature does not stand, its one sentence and nothing more", () => {
  const envelope = signed();
  const other = generateKeyPairSync("ed25519");
  // Everything else about the run is wrong as well, and none of it is looked at.
  const elsewhere = { runId: "b0000000-0000-4000-8000-000000000401", workspaceId: RUN.projectId, projectId: RUN.workspaceId, snapshots: [], bindingSets: [] };
  for (const [given, key] of [[null, worker.publicKey], [{ ...envelope, more: 1 }, worker.publicKey], [envelope, worker.privateKey], [envelope, other.publicKey], [{ ...envelope, resultSha256: "4".repeat(64) }, worker.publicKey]] as const) {
    const first = checkEnvelopeSignature(given, key);
    assert.notEqual(first.found, "stands");
    assert.deepEqual(envelopeProblems(given, { ...elsewhere, runKey: key }, Buffer.from("other"), new Map()), first.found === "stands" ? [] : [first.refusal]);
  }
  // And where it stands, the whole check goes on to the run, the sets, the result and the evidence.
  assert.equal(checkEnvelopeSignature(envelope, worker.publicKey).found, "stands");
  assert.deepEqual(envelopeProblems(envelope, { ...elsewhere, runKey: worker.publicKey }, Buffer.from("other"), new Map()), [ENVELOPE_REFUSALS.run, ENVELOPE_REFUSALS.snapshots, ENVELOPE_REFUSALS.sets, ENVELOPE_REFUSALS.result, ENVELOPE_REFUSALS.evidenceMissing]);
});

// ---- the vectors -------------------------------------------------------------------

const vectorsFile = new URL(`./vectors/${envelopeVectorsFile(ENVELOPE_VERSION)}`, import.meta.url);
const written = readFileSync(vectorsFile, "utf8");
type VectorsFile = { envelopeVersion: number; testKeys: { note: string; run: string; other: string }; markers: Record<string, string>; vectors: EnvelopeVector[] };

test("the envelope vectors are what the engine answers, to the byte, and the file is the one that was pinned", () => {
  assert.equal(ENVELOPE_VERSION, 1, "a change of what an envelope is is a new envelope version, with a new file of vectors");
  assert.equal(envelopeVectorsText(), written);
  const pinned = readFileSync(new URL("./vectors/envelope-v1.sha256", import.meta.url), "utf8").trim();
  assert.equal(createHash("sha256").update(readFileSync(vectorsFile)).digest("hex"), pinned, "the file of vectors is other bytes than the pinned ones. The vectors of a version are not written again once merged: a server and its database are held to them. A rule that has changed needs a new envelope version, with a file of its own");
});

test("the file of vectors stands by itself: each vector, read back from it, gets the engine's answers from the signature check and from the whole check", () => {
  const file = JSON.parse(written) as VectorsFile;
  assert.equal(file.envelopeVersion, ENVELOPE_VERSION);
  assert.equal(file.vectors.length, envelopeVectors().vectors.length);
  assert.equal(new Set(file.vectors.map((vector) => vector.name)).size, file.vectors.length);
  for (const vector of file.vectors) {
    const found = checkEnvelopeSignatureWithKeyText(vector.envelope, vector.publicKey);
    assert.equal(found.found, vector.expected.found, vector.name);
    assert.equal(found.found === "stands" ? null : found.refusal, vector.expected.refusal, vector.name);
    // The words a backend hands on, and the sentences they stand for.
    if (vector.expected.found === "stands") assert.equal(vector.expected.refusal, null, vector.name);
    if (vector.expected.found === "signature") assert.equal(vector.expected.refusal, ENVELOPE_REFUSALS.signature, vector.name);
    if (vector.expected.found === "malformed") assert.ok(vector.expected.refusal === ENVELOPE_REFUSALS.malformed || vector.expected.refusal === ENVELOPE_REFUSALS.key, vector.name);
    // Where the signature does not stand, the whole check says that one sentence. Where it stands, it never says one of those three.
    if (vector.expected.found !== "stands") assert.deepEqual(vector.expected.problems, [vector.expected.refusal], vector.name);
    else for (const sentence of [ENVELOPE_REFUSALS.malformed, ENVELOPE_REFUSALS.key, ENVELOPE_REFUSALS.signature]) assert.ok(!vector.expected.problems.includes(sentence), vector.name);
    const result = Buffer.from(vector.result, "base64");
    assert.equal(result.toString("base64"), vector.result, vector.name);
    const evidence = new Map(vector.evidence.map((piece) => [piece.reference, Buffer.from(piece.bytes, "base64")]));
    assert.equal(evidence.size, vector.evidence.length, vector.name);
    const runKey = runPublicKeyOf(vector.publicKey);
    assert.equal(isRunPublicKeyText(vector.publicKey), vector.expected.keyAccepted, vector.name);
    assert.equal(vector.expected.keyAccepted, runKey !== undefined, vector.name);
    // The marker of a stand-in key is on exactly the vectors whose key is no key.
    assert.equal(vector.problemsWithStandInKey, runKey === undefined ? true : undefined, vector.name);
    if (runKey === undefined) {
      // A key that cannot be read has no key object to hand the whole check. What the vector states is what the
      // whole check says of any key that is not an Ed25519 public key, whatever else is wrong: held with one here.
      assert.ok(vector.expected.refusal === ENVELOPE_REFUSALS.key || vector.expected.refusal === ENVELOPE_REFUSALS.malformed, vector.name);
      assert.deepEqual(envelopeProblems(vector.envelope, { ...vector.stored, runKey: worker.privateKey }, result, evidence), vector.expected.problems, vector.name);
    } else {
      assert.deepEqual(envelopeProblems(vector.envelope, { ...vector.stored, runKey }, result, evidence), vector.expected.problems, vector.name);
    }
    // The text that is signed, wherever there is one.
    const shaped = ResultEnvelope.safeParse(vector.envelope);
    let text: string | undefined;
    if (shaped.success) {
      const { signature: _signature, ...statement } = shaped.data;
      try {
        text = signedEnvelopeText(statement);
      } catch {
        text = undefined;
      }
    }
    assert.equal(vector.signedText, text, vector.name);
    if (vector.expected.found !== "malformed" || vector.expected.refusal === ENVELOPE_REFUSALS.key) assert.equal(typeof vector.signedText, "string", vector.name);
  }
});

test("the vectors cover every sentence an envelope is refused in, every word of the signature check, and what stands", () => {
  const file = JSON.parse(written) as VectorsFile;
  const { vectors, testKeys } = file;
  assert.deepEqual([...EVERY_REFUSAL].sort(), Object.values(ENVELOPE_REFUSALS).sort());
  assert.equal(EVERY_REFUSAL.length, 9);
  // Every sentence, alone as the only thing wrong. And the three words.
  for (const sentence of EVERY_REFUSAL) assert.ok(vectors.some((vector) => vector.expected.problems.length === 1 && vector.expected.problems[0] === sentence), sentence);
  for (const word of ["stands", "malformed", "signature"]) assert.ok(vectors.filter((vector) => vector.expected.found === word).length >= 4, word);
  // What stands whole: with sets and evidence, and with neither.
  const whole = vectors.filter((vector) => vector.expected.found === "stands" && vector.expected.problems.length === 0);
  assert.ok(whole.some((vector) => (vector.envelope as ResultEnvelope).bindingSets.length > 0 && (vector.envelope as ResultEnvelope).evidence.length > 1));
  assert.ok(whole.some((vector) => (vector.envelope as ResultEnvelope).bindingSets.length === 0 && (vector.envelope as ResultEnvelope).evidence.length === 0));
  // More than one thing wrong at once: every sentence, in the sequence of the whole check.
  assert.ok(vectors.some((vector) => vector.expected.problems.length >= 5));
  // Ids in upper case. Ids are compared as written, against the stored ids: stored in lower case, as a database
  // holds them, an envelope in upper case is not this run's. Stored in upper case too, it stands, and that is a
  // state only the engine can be in: the vector is marked, and what checks a database skips it.
  const upper = vectors.filter((vector) => vector.expected.found === "stands" && /[A-F]/.test((vector.envelope as ResultEnvelope).runId));
  assert.deepEqual(upper.map((vector) => [vector.expected.problems, vector.engineOnly]), [[[], true], [[ENVELOPE_REFUSALS.run], undefined]]);
  // The marker is on exactly the vectors whose stored ids a database's columns of ids cannot give back as they
  // are written here: anything but 8-4-4-4-12 in lower case. (An evidence reference is in lower case in every vector.)
  const asADatabaseHoldsIt = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for (const vector of vectors) {
    const held = [vector.stored.runId, vector.stored.workspaceId, vector.stored.projectId, ...vector.evidence.map((piece) => piece.reference)].every((id) => asADatabaseHoldsIt.test(id));
    assert.equal(vector.engineOnly, held ? undefined : true, vector.name);
    if (vector.engineOnly) assert.match(vector.note ?? "", /database cannot hold/, vector.name);
  }
  assert.equal(vectors.filter((vector) => vector.engineOnly).length, 1);
  assert.deepEqual(Object.keys(file.markers).sort(), ["databaseAnswersFirst", "engineOnly", "keyRefusedForPoint", "problemsWithStandInKey"]);
  // What a database can hold: from 1 to 40 stored snapshots, and no stored set for a snapshot that is not among them.
  for (const vector of vectors.filter((entry) => !entry.engineOnly)) {
    assert.ok(vector.stored.snapshots.length >= 1 && vector.stored.snapshots.length <= 40, vector.name);
    assert.ok(vector.stored.bindingSets.length <= 40, vector.name);
    for (const set of vector.stored.bindingSets) assert.ok(vector.stored.snapshots.some((entry) => entry.id === set.snapshotId), vector.name);
  }
  // A key refused for its point and not for its form: marked on exactly those, by a statement of the form made here.
  const formOfAKey = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
  for (const vector of vectors) assert.equal(vector.keyRefusedForPoint, formOfAKey.test(vector.publicKey) && !vector.expected.keyAccepted ? true : undefined, vector.name);
  assert.equal(vectors.filter((vector) => vector.keyRefusedForPoint).length, 17);
  assert.equal(vectors.filter((vector) => vector.problemsWithStandInKey && !vector.keyRefusedForPoint).length, 6);
  // Where a database answers first for a reason of its own: the one vector checked with a key that is not this run's.
  for (const vector of vectors) assert.equal(vector.databaseAnswersFirst, vector.publicKey === testKeys.other && vector.expected.found === "stands" ? "unexpected_key" : undefined, vector.name);
  assert.equal(vectors.filter((vector) => vector.databaseAnswersFirst).length, 1);
  // A key that is no key: the whole check's answer was worked out with a stand-in, and the vector says so. Every
  // way a key as text is refused has a vector: its spelling, a point of small order in each of the fourteen ways
  // it is written, a y written twice, and bytes that are no point.
  const noKey = vectors.filter((vector) => vector.problemsWithStandInKey);
  assert.ok(noKey.every((vector) => vector.expected.found === "malformed"));
  assert.equal(noKey.filter((vector) => vector.expected.refusal === ENVELOPE_REFUSALS.key).length, vectors.filter((vector) => vector.expected.refusal === ENVELOPE_REFUSALS.key).length);
  const smallKeys = new Set(noKey.filter((vector) => /small order|neutral point/.test(vector.name)).map((vector) => vector.publicKey));
  assert.equal(smallKeys.size, 14);
  for (const key of smallKeys) {
    const point = pointOf(Buffer.from(key, "base64url"));
    assert.ok(point !== undefined && isSmall(point), key);
  }
  // The neutral point with the signature anyone can write: were the key let through, it would stand.
  const anyones = vectors.find((vector) => /^key: the neutral point, with the signature anyone can write/.test(vector.name))!;
  const { signature: anyonesSignature } = anyones.envelope as ResultEnvelope;
  assert.ok(verify(null, Buffer.from(anyones.signedText!, "utf8"), unasked(Buffer.from(anyones.publicKey, "base64url")), Buffer.from(anyonesSignature, "base64url")));
  assert.deepEqual(anyones.expected, { keyAccepted: false, found: "malformed", refusal: ENVELOPE_REFUSALS.key, problems: [ENVELOPE_REFUSALS.key] });
  assert.ok(noKey.some((vector) => /written a second way/.test(vector.name)) && noKey.some((vector) => /no point of the curve/.test(vector.name)));
  // And a key that is let through though nobody holds it: a point, not of small order.
  assert.deepEqual(vectors.filter((vector) => vector.publicKey === UNHELD_KEY).map((vector) => vector.expected.found), ["signature"]);
  // The forms of an id are the schema library's rule. Each is held by a vector, so that another version of the
  // library cannot change one unseen.
  const idCase = (name: RegExp) => vectors.filter((vector) => name.test(vector.name));
  for (const form of [/version 0/, /version 9/, /version f/, /variant 7/, /variant c/, /variant 0/, /all F in upper case/, /in braces/, /without its hyphens/, /urn:uuid:/, /a space before it/, /a line break after it/]) {
    const found = idCase(form);
    assert.ok(found.length >= 1 && found.every((vector) => vector.expected.refusal === ENVELOPE_REFUSALS.malformed), String(form));
  }
  for (const form of [/the nil id/, /all f in lower case/, /versions 1, 8 and 7/]) assert.deepEqual(idCase(form).map((vector) => vector.expected), [{ keyAccepted: true, found: "stands", refusal: null, problems: [] }], String(form));
  // The sequence of the lists is by code unit, and the limits are 40, 40 and 2,000: at the limit it stands, one over it is malformed.
  const lists = (vector: EnvelopeVector) => { const { snapshots, bindingSets, evidence } = vector.envelope as ResultEnvelope; return [snapshots.length, bindingSets.length, evidence.length]; };
  const byCodeUnit = whole.find((vector) => (vector.envelope as ResultEnvelope).snapshots[0]?.id === "Z")!;
  assert.deepEqual((byCodeUnit.envelope as ResultEnvelope).snapshots.map((entry) => entry.id), ["Z", "a", "a-b", "a.b", "a0", "aB", "a_b", "ab"]);
  assert.notDeepEqual(byCodeUnit.stored.snapshots.map((entry) => entry.id), (byCodeUnit.envelope as ResultEnvelope).snapshots.map((entry) => entry.id));
  assert.ok(whole.some((vector) => lists(vector)[0] === 40 && lists(vector)[1] === 40));
  assert.ok(whole.some((vector) => lists(vector)[2] === 2_000));
  const malformed = vectors.filter((vector) => vector.expected.refusal === ENVELOPE_REFUSALS.malformed && typeof vector.envelope === "object" && vector.envelope !== null && Array.isArray((vector.envelope as ResultEnvelope).snapshots) && Array.isArray((vector.envelope as ResultEnvelope).evidence));
  assert.ok(malformed.some((vector) => lists(vector)[0] === 41 && lists(vector)[1] === 40));
  assert.ok(malformed.some((vector) => lists(vector)[0] === 40 && lists(vector)[1] === 41));
  assert.ok(malformed.some((vector) => lists(vector)[2] === 2_001));
  // The keys are test keys, made from sentences anyone can read, and the file says so. No private half is in it.
  assert.match(testKeys.note, /TEST keys/);
  for (const [name, sentence] of Object.entries(TEST_KEY_SENTENCES)) assert.match(sentence, /TEST key .* Not a credential\./, name);
  assert.doesNotMatch(written, /PRIVATE|"d":|privateKey/);
  // Every key in it is a test key, or no key, or the one point that nobody holds a private half for.
  assert.ok(vectors.every((vector) => vector.publicKey === testKeys.run || vector.publicKey === testKeys.other || vector.publicKey === UNHELD_KEY || runPublicKeyOf(vector.publicKey) === undefined));
});

// ---- who uses it, and what it reaches for --------------------------------------------

test("the envelope is used by one module for a run that signs its result, and by nothing else: the kit hands part of it on, what signs stands apart, and the module reaches for nothing but the schema library and node:crypto", () => {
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
  const [mine, signing, kit] = ["envelope.ts", "envelope-signing.ts", "envelope-kit.ts"].map((name) => path.join(src, "remote", name));
  // By the literal spellings of the modules' names and of what they hand out.
  const refers = /envelope(-signing|-kit)?(\.[cm]?[jt]s)?["'`]|signResultEnvelope|envelopeProblems|signedEnvelopeText|ResultEnvelope|ENVELOPE_REFUSALS|EnvelopeStatement|EnvelopeSignatureFinding|checkEnvelopeSignature|runPublicKeyOf|isRunPublicKeyText/;
  // (run-key.ts since stage E2: it signs for a run that is told to sign its result. remote-run-signed.test.ts
  // holds its lines. Neither the run nor the command names anything of the envelope.)
  assert.deepEqual(files.filter((file) => file !== mine && refers.test(readFileSync(file, "utf8"))).map((file) => path.relative(src, file)).sort(), [path.join("remote", "envelope-kit.ts"), path.join("remote", "envelope-signing.ts"), path.join("remote", "run-key.ts")]);
  const without = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const reaches = (file: string) => [...without(file).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'][^"']+["'];?$/gm)].map((match) => match[0].trim());
  const loads = (file: string) => without(file).match(/\bimport\s*\(|\brequire\s*\(|^\s*import\s*["']|getBuiltinModule|createRequire/gm);
  // The module itself: two things brought in, and no other way of bringing anything in. Nothing of the engine: not
  // the check runner, and so not the browser library. Of node:crypto, nothing that signs or makes a key: what
  // hashes, what reads a public key, what verifies, and the class of a key object, to tell one from what is not one.
  assert.deepEqual(reaches(mine), ['import { createHash, createPublicKey, KeyObject, verify } from "node:crypto";', 'import { z } from "zod";']);
  assert.equal(loads(mine), null);
  assert.doesNotMatch(without(mine), /\bsign\s*\(|createSign|createPrivateKey|generateKeyPair|privateKey|trusted|verdict/i);
  // What signs: the module above, and node:crypto. It is named by one source file, which signs for a run that is told to.
  assert.deepEqual(reaches(signing), ['import { createHash, sign, type KeyObject } from "node:crypto";', 'import { ResultEnvelope, signedEnvelopeText, type EnvelopeStatement } from "./envelope.ts";']);
  assert.equal(loads(signing), null);
  assert.deepEqual([...without(signing).matchAll(/^export\s+(?:async\s+)?[a-z]+\s+([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]), ["signResultEnvelope"]);
  assert.deepEqual(files.filter((file) => file !== signing && /envelope-signing|signResultEnvelope/.test(without(file))).map((file) => path.relative(src, file)), [path.join("remote", "run-key.ts")]);
  // The kit is statements that hand on and nothing else: no function, no value of its own, from the one module.
  // Which names it hands on is held exactly: what signs is not among them, nor the whole check, which is the
  // engine's statement and not what a server runs. (remote-envelope-kit.test.ts holds the same of the built file.)
  const handed = readFileSync(kit, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => line.trim() !== "");
  for (const line of handed) assert.match(line, /^export (type )?\{[^}]*\} from "\.\/envelope\.ts";$/, line);
  assert.deepEqual(handed, [
    'export { checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, isRunPublicKeyText, ResultEnvelope, signedEnvelopeText } from "./envelope.ts";',
    'export type { EnvelopeSignatureFinding, EnvelopeStatement } from "./envelope.ts";',
  ]);
  // And the kit is itself used by nothing.
  assert.deepEqual(files.filter((file) => file !== kit && /envelope-kit/.test(without(file))).map((file) => path.relative(src, file)), []);
  // What counts the approved checks, where the envelope stood before, names none of it in its code.
  assert.doesNotMatch(without(path.join(src, "remote", "approved-verdict.ts")), /envelope/i);
});
