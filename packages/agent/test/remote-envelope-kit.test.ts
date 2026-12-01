// Stage E1 of docs/design/RESULT-ENVELOPE.md: the envelope kit. The engine's own text that a worker signs and its
// own check of the signature, built into one file for a server to carry, so that they are not written a second
// time. This test builds it and holds the built file to the envelope vectors and to a hash. Used by no run.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildEnvelopeKit } from "../scripts/build-envelope-kit.mts";
import type { EnvelopeVector } from "./vectors/envelope-cases.ts";

// Built beside this package's own modules, so that the schema library it leaves outside is found as it is here.
const dir = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".kit-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "envelope-kit.mjs");
const pinned = readFileSync(new URL("./vectors/envelope-kit-v1.sha256", import.meta.url), "utf8").trim();

test("the built kit is these exact bytes: a change of what it carries is seen, and a server must take the new file", async () => {
  await buildEnvelopeKit(file);
  const first = readFileSync(file, "utf8");
  await buildEnvelopeKit(file);
  assert.equal(readFileSync(file, "utf8"), first, "built twice, it differs");
  assert.equal(createHash("sha256").update(first, "utf8").digest("hex"), pinned, "the built kit is other bytes than the pinned ones. Either something it carries has changed, or the builder has (another version of esbuild writes other bytes for the same source). Find out which before anything else. Then write the new hash to test/vectors/envelope-kit-v1.sha256, and hand the server the new file");
});

/** What the kit hands on, and no more. A name added here is a decision about what a server is given. */
const HANDED = ["ENVELOPE_REFUSALS", "ResultEnvelope", "checkEnvelopeSignature", "checkEnvelopeSignatureWithKeyText", "isRunPublicKeyText", "signedEnvelopeText"];

test("the built kit carries the signature check and nothing that signs: it hands on these names, reaches for the schema library and node:crypto, and for nothing else", async () => {
  await buildEnvelopeKit(file);
  const text = readFileSync(file, "utf8");
  const kit = await import(pathToFileURL(file).href);
  assert.deepEqual(Object.keys(kit).sort(), [...HANDED].sort());
  // Every statement that brings something in or hands something on from elsewhere, in any form: each must be a
  // plain list of names from one of the two modules. (A whole module under one name, a module's default, a module
  // loaded for what loading it does, or one handed straight on, is none of these.)
  const statements = [...text.matchAll(/^\s*(?:import|export)\b[^;]*?["'][^"']+["']\s*;/gm)].map((match) => match[0].trim());
  const named = statements.map((statement) => /^import\s*\{([^}]*)\}\s*from\s*"(zod|node:crypto)";$/s.exec(statement));
  statements.forEach((statement, index) => assert.ok(named[index], statement));
  assert.equal(statements.length, 2);
  // Of node:crypto it takes what reads a public key and what verifies, the class of a key object (to tell one from
  // what is not one), and what hashes (the builder leaves that name in, though nothing the kit carries calls it).
  // Nothing that makes a signature or a key, or reads a private one.
  const taken = named.filter((match) => match![2] === "node:crypto").flatMap((match) => match![1]!.split(",").map((name) => name.trim().split(/\s+as\s+/)[0]!));
  assert.deepEqual([...new Set(taken)].sort(), ["KeyObject", "createHash", "createPublicKey", "verify"]);
  assert.doesNotMatch(text, /createHash\s*\(/, "the kit hashes something");
  // It holds no function that signs, by any name, and nothing of the engine's whole check.
  for (const way of [/\bsign\s*\(/, /signResultEnvelope/, /createSign|createPrivateKey|generateKeyPair|privateKey|\.sign\b/, /envelopeProblems/]) assert.ok(!way.test(text), String(way));
  // And nothing is loaded as it runs, by any of the ways there are.
  for (const way of [/\bimport\s*\(/, /\brequire\s*\(/, /getBuiltinModule/, /createRequire/, /import\.meta/, /\bprocess\b/, /\beval\s*\(/, /\bFunction\s*\(/, /\bfetch\s*\(/, /node:(?!crypto")/]) assert.ok(!way.test(text), String(way));
});

// The schema library is left outside the built file, so the pinned hash does not hold it, and what an id may be
// (`z.uuid()`) is the library's rule. The vectors hold each form of an id, and the test below holds the built kit
// to them with the library that is installed. This is the library the kit was built and tested with: a server
// that carries the kit names the same one, exactly, and runs the vectors with it.
const SCHEMA_LIBRARY = { name: "zod", testedWith: "4.6.7", range: "^4.6.7" };

test("the schema library the kit is left to find is the one it was tested with", () => {
  const require = createRequire(import.meta.url);
  const installed = JSON.parse(readFileSync(require.resolve(`${SCHEMA_LIBRARY.name}/package.json`), "utf8")) as { version: string };
  const named = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  assert.equal(named.dependencies[SCHEMA_LIBRARY.name], SCHEMA_LIBRARY.range);
  assert.equal(installed.version, SCHEMA_LIBRARY.testedWith, "another version of the schema library is installed than the one the envelope kit was tested with. The kit's pinned hash does not hold the library, and the forms of an id are the library's rule. If the test of every envelope vector passes with this version, the rules are as they were: write the version here, and tell the server which version the kit now stands with. If it does not pass, the library has changed what an envelope is, and that is not corrected in the vectors");
});

test("the built kit's signature check answers, and never throws, whatever it is handed as a key", async () => {
  await buildEnvelopeKit(file);
  const kit = await import(pathToFileURL(file).href);
  const vectors = JSON.parse(readFileSync(new URL("./vectors/envelope-v1.json", import.meta.url), "utf8")) as { vectors: EnvelopeVector[] };
  const { envelope, publicKey } = vectors.vectors[0]!;
  const key = { malformed: { found: "malformed", refusal: kit.ENVELOPE_REFUSALS.key } };
  for (const wrong of [undefined, null, publicKey, {}, { type: "public", asymmetricKeyType: "ed25519" }, generateKeyPairSync("ed25519").privateKey, generateKeyPairSync("x25519").publicKey]) {
    assert.deepEqual(kit.checkEnvelopeSignature(envelope, wrong), key.malformed);
  }
  for (const wrong of [undefined, null, 7, {}, generateKeyPairSync("ed25519").publicKey]) assert.deepEqual(kit.checkEnvelopeSignatureWithKeyText(envelope, wrong), key.malformed);
  assert.equal(kit.checkEnvelopeSignatureWithKeyText(envelope, publicKey).found, "stands");
  // Whether a key may be registered: yes for a key, no for everything else, whatever it is.
  assert.equal(kit.isRunPublicKeyText(publicKey), true);
  const throwing = new Proxy({}, { get: () => { throw new Error("no"); } });
  for (const wrong of [undefined, null, 7, true, {}, [publicKey], throwing, Buffer.from(publicKey, "base64url"), generateKeyPairSync("ed25519").publicKey, "", ` ${publicKey}`, `${publicKey}=`, publicKey.slice(1)]) assert.equal(kit.isRunPublicKeyText(wrong), false);
});

test("the built kit gives the engine's answers for every envelope vector", async () => {
  await buildEnvelopeKit(file);
  const kit = await import(pathToFileURL(file).href);
  const vectors = JSON.parse(readFileSync(new URL("./vectors/envelope-v1.json", import.meta.url), "utf8")) as { envelopeVersion: number; vectors: EnvelopeVector[] };
  assert.equal(vectors.envelopeVersion, 1);
  assert.ok(vectors.vectors.length >= 60);
  const sentences = new Set<string>();
  for (const vector of vectors.vectors) {
    // Whether the key may be registered: the answer is yes or no and nothing else, and no key is handed back.
    assert.equal(kit.isRunPublicKeyText(vector.publicKey), vector.expected.keyAccepted, vector.name);
    const found = kit.checkEnvelopeSignatureWithKeyText(vector.envelope, vector.publicKey);
    assert.equal(found.found, vector.expected.found, vector.name);
    assert.equal(found.found === "stands" ? null : found.refusal, vector.expected.refusal, vector.name);
    // The envelope is given back, as it was read, exactly where there is one to hand on.
    if (found.found === "malformed") assert.equal(found.envelope, undefined, vector.name);
    else assert.deepEqual(found.envelope, vector.envelope, vector.name);
    if (vector.signedText !== undefined) {
      const { signature: _signature, ...statement } = kit.ResultEnvelope.parse(vector.envelope);
      assert.equal(kit.signedEnvelopeText(statement), vector.signedText, vector.name);
    } else {
      assert.equal(found.found, "malformed", vector.name);
    }
    for (const sentence of vector.expected.problems) sentences.add(sentence);
  }
  // The sentences of the vectors are the kit's own: a database that is held to the vectors refuses in these words' names.
  assert.deepEqual([...sentences].sort(), Object.values(kit.ENVELOPE_REFUSALS as Record<string, string>).sort());
});
