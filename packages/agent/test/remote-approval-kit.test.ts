// Binding format version 2, stage 5 (first part): the approval kit. The engine's rules for what an approver is
// asked and shown, built into one file for a control plane to carry, so that they are not written a second time.
// This test builds it and holds the built file to the approval vectors and to a hash. Used by no run.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { sha256Hex } from "../src/remote/request.ts";
import { buildApprovalKit } from "../scripts/build-approval-kit.mts";
import type { ApprovalVector } from "./vectors/approval-cases.ts";

// Built beside this package's own modules, so that the schema library it leaves outside is found as it is here.
const dir = mkdtempSync(path.join(path.dirname(new URL(import.meta.url).pathname), ".kit-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "approval-kit.mjs");
const pinned = readFileSync(new URL("./vectors/approval-kit-v1.sha256", import.meta.url), "utf8").trim();

test("the built kit is these exact bytes: a change of the rules it carries is seen, and a control plane must take the new file", async () => {
  await buildApprovalKit(file);
  const first = readFileSync(file, "utf8");
  await buildApprovalKit(file);
  assert.equal(readFileSync(file, "utf8"), first, "built twice, it differs");
  assert.equal(sha256Hex(first), pinned, "the kit has changed: write its new hash to test/vectors/approval-kit-v1.sha256, and hand the control plane the new file");
});

test("the built kit carries nothing but the rules: it reaches for the schema library and a hash, and nothing else", async () => {
  await buildApprovalKit(file);
  const text = readFileSync(file, "utf8");
  const reached = [...text.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((match) => match[1]);
  assert.deepEqual([...new Set(reached)].sort(), ["node:crypto", "zod"]);
  assert.ok(!/\bimport\s*\(/.test(text), "it loads something as it runs");
  assert.ok(!/\brequire\s*\(/.test(text), "it loads something as it runs");
  // Of node:crypto it takes what hashes and what verifies a signature it is handed, and nothing that signs or makes a key.
  const taken = [...text.matchAll(/^import\s*\{([^}]*)\}\s*from\s+"node:crypto";/gm)].flatMap((match) => match[1]!.split(",").map((name) => name.trim().split(/\s+as\s+/)[0]!)).sort();
  for (const name of taken) assert.ok(["createHash", "createPublicKey", "verify"].includes(name), name);
  assert.ok(taken.includes("createHash"));
});

test("the built kit gives the engine's answers for every approval vector", async () => {
  await buildApprovalKit(file);
  const kit = await import(pathToFileURL(file).href);
  const vectors = JSON.parse(readFileSync(new URL("./vectors/approval-v1.json", import.meta.url), "utf8")) as { templateVersion: number; safeguardVersion: number; vectors: ApprovalVector[] };
  assert.equal(kit.TEMPLATE_VERSION, vectors.templateVersion);
  assert.equal(kit.SAFEGUARD_VERSION, vectors.safeguardVersion);
  for (const vector of vectors.vectors) {
    const draft = kit.BindingV2.parse(vector.draft);
    assert.deepEqual(kit.questionsOf(draft, vector.criteria), vector.questions, vector.name);
    if (!vector.questions.ok) continue;
    const confirmed = kit.BindingV2.parse({ ...draft, confirmations: vector.questions.questions });
    const rendered = kit.interpretationOf(confirmed, vector.criteria);
    assert.deepEqual(rendered, { ok: true, ...vector.interpretation }, vector.name);
    const whole = kit.BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
    assert.equal(kit.bindingV2Sha256(whole), vector.bindingSha256, vector.name);
    assert.deepEqual(kit.FORMAT_2.problems(whole, vector.criteria), [], vector.name);
  }
});
