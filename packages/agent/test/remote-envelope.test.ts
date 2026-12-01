// The envelope a result is signed in: the engine's side of stage 7 of docs/design/TRUSTED-BINDING.md, and stage
// E1 of docs/design/RESULT-ENVELOPE.md. The text a worker signs, the signature check by its name, every check a
// server makes of an envelope, and the vectors that hold a server's copy and its database to the engine. No run
// uses any of it: a test below holds every source file that refers to it, and what the module itself reaches for.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkEnvelopeSignature, checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, envelopeProblems, ResultEnvelope, runPublicKeyOf, signedEnvelopeText } from "../src/remote/envelope.ts";
import { signResultEnvelope } from "../src/remote/envelope-signing.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { envelopeVectors, envelopeVectorsFile, envelopeVectorsText, ENVELOPE_VERSION, EVERY_REFUSAL, TEST_KEY_SENTENCES, type EnvelopeVector } from "./vectors/envelope-cases.ts";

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
  for (const wrong of none) {
    assert.equal(runPublicKeyOf(wrong), undefined, String(wrong).slice(0, 40));
    assert.deepEqual(checkEnvelopeSignatureWithKeyText(envelope, wrong), { found: "malformed", refusal: ENVELOPE_REFUSALS.key }, String(wrong).slice(0, 40));
    // The shape is read first here too.
    assert.deepEqual(checkEnvelopeSignatureWithKeyText({}, wrong), { found: "malformed", refusal: ENVELOPE_REFUSALS.malformed });
  }
  // The key of another kind of curve has 32 bytes too. It is read as an Ed25519 key, and verifies nothing.
  assert.equal(checkEnvelopeSignatureWithKeyText(envelope, textOf(generateKeyPairSync("x25519").publicKey)).found, "signature");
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
type VectorsFile = { envelopeVersion: number; testKeys: { note: string; run: string; other: string }; vectors: EnvelopeVector[] };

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
  const { vectors, testKeys } = JSON.parse(written) as VectorsFile;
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
  // Ids in upper case. The engine compares ids as written: stored as written it stands, stored in lower case it is
  // another run. (The design has a database compare them in lower case. This holds what the engine does, and the
  // vector says so in a note.)
  const upper = vectors.filter((vector) => vector.expected.found === "stands" && /[A-F]/.test((vector.envelope as ResultEnvelope).runId));
  assert.deepEqual(upper.map((vector) => vector.expected.problems), [[], [ENVELOPE_REFUSALS.run]]);
  assert.match(upper[1]!.note ?? "", /lower-case/);
  // The keys are test keys, made from sentences anyone can read, and the file says so. No private half is in it.
  assert.match(testKeys.note, /TEST keys/);
  for (const [name, sentence] of Object.entries(TEST_KEY_SENTENCES)) assert.match(sentence, /TEST key .* Not a credential\./, name);
  assert.doesNotMatch(written, /PRIVATE|"d":|privateKey/);
  assert.ok(vectors.every((vector) => vector.publicKey === testKeys.run || vector.publicKey === testKeys.other || runPublicKeyOf(vector.publicKey) === undefined));
});

// ---- who uses it, and what it reaches for --------------------------------------------

test("the envelope is used by no run: only the kit hands part of it on, what signs stands apart, and the module reaches for nothing but the schema library and node:crypto", () => {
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
  const refers = /envelope(-signing|-kit)?(\.[cm]?[jt]s)?["'`]|signResultEnvelope|envelopeProblems|signedEnvelopeText|ResultEnvelope|ENVELOPE_REFUSALS|EnvelopeStatement|EnvelopeSignatureFinding|checkEnvelopeSignature|runPublicKeyOf/;
  assert.deepEqual(files.filter((file) => file !== mine && refers.test(readFileSync(file, "utf8"))).map((file) => path.relative(src, file)).sort(), [path.join("remote", "envelope-kit.ts"), path.join("remote", "envelope-signing.ts")]);
  const without = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const reaches = (file: string) => [...without(file).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'][^"']+["'];?$/gm)].map((match) => match[0].trim());
  const loads = (file: string) => without(file).match(/\bimport\s*\(|\brequire\s*\(|^\s*import\s*["']|getBuiltinModule|createRequire/gm);
  // The module itself: two things brought in, and no other way of bringing anything in. Nothing of the engine: not
  // the check runner, and so not the browser library. Of node:crypto, nothing that signs or makes a key.
  assert.deepEqual(reaches(mine), ['import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";', 'import { z } from "zod";']);
  assert.equal(loads(mine), null);
  assert.doesNotMatch(without(mine), /\bsign\s*\(|createSign|createPrivateKey|generateKeyPair|privateKey|trusted|verdict/i);
  // What signs: the module above, and node:crypto. It is named by no source file: no run signs a result.
  assert.deepEqual(reaches(signing), ['import { createHash, sign, type KeyObject } from "node:crypto";', 'import { ResultEnvelope, signedEnvelopeText, type EnvelopeStatement } from "./envelope.ts";']);
  assert.equal(loads(signing), null);
  assert.deepEqual([...without(signing).matchAll(/^export\s+(?:async\s+)?[a-z]+\s+([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]), ["signResultEnvelope"]);
  assert.deepEqual(files.filter((file) => file !== signing && /envelope-signing|signResultEnvelope/.test(without(file))), []);
  // The kit is statements that hand on and nothing else: no function, no value of its own, from the one module.
  // Which names it hands on is held exactly: what signs is not among them, nor the whole check, which is the
  // engine's statement and not what a server runs. (remote-envelope-kit.test.ts holds the same of the built file.)
  const handed = readFileSync(kit, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => line.trim() !== "");
  for (const line of handed) assert.match(line, /^export (type )?\{[^}]*\} from "\.\/envelope\.ts";$/, line);
  assert.deepEqual(handed, [
    'export { checkEnvelopeSignature, checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, ResultEnvelope, signedEnvelopeText } from "./envelope.ts";',
    'export type { EnvelopeSignatureFinding, EnvelopeStatement } from "./envelope.ts";',
  ]);
  // And the kit is itself used by nothing.
  assert.deepEqual(files.filter((file) => file !== kit && /envelope-kit/.test(without(file))).map((file) => path.relative(src, file)), []);
  // What counts the approved checks, where the envelope stood before, names none of it in its code.
  assert.doesNotMatch(without(path.join(src, "remote", "approved-verdict.ts")), /envelope/i);
});
