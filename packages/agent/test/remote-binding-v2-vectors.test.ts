// Binding format version 2, stage 5 (first part): the approval vectors. What the engine asks and renders for a set
// of drafts is written out in test/vectors/approval-v1.json, for a control plane's renderer to be held to. This
// test holds the file to the engine, so that neither moves without the other. Used by no run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BindingV2, bindingV2Sha256, FORMAT_2, interpretationOf, questionsOf, TEMPLATE_VERSION } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { SAFEGUARD_VERSION } from "../src/remote/safeguard.ts";
import { approvalVectors, approvalVectorsText, type ApprovalVector } from "./vectors/approval-cases.ts";

const written = readFileSync(new URL("./vectors/approval-v1.json", import.meta.url), "utf8");

test("the approval vectors are what the engine asks and renders, to the byte", () => {
  assert.equal(TEMPLATE_VERSION, 1, "a change of the wording is a new template version, with a new file of vectors");
  assert.equal(SAFEGUARD_VERSION, 1, "a change of the safeguard is a new safeguard version, with a new file of vectors");
  assert.equal(approvalVectorsText(), written);
});

test("the file stands by itself: each vector, read back from it, gives the engine the same answers", () => {
  const file = JSON.parse(written) as { templateVersion: number; safeguardVersion: number; vectors: ApprovalVector[] };
  assert.equal(file.templateVersion, TEMPLATE_VERSION);
  assert.equal(file.safeguardVersion, SAFEGUARD_VERSION);
  assert.equal(file.vectors.length, approvalVectors().vectors.length);
  assert.equal(new Set(file.vectors.map((vector) => vector.name)).size, file.vectors.length);
  for (const vector of file.vectors) {
    const draft = BindingV2.parse(vector.draft);
    assert.deepEqual(questionsOf(draft, vector.criteria), vector.questions, vector.name);
    if (!vector.questions.ok) {
      // What is refused has no text to approve and no hash, and no confirmation makes it stand.
      assert.equal(vector.interpretation, undefined, vector.name);
      assert.equal(vector.bindingSha256, undefined, vector.name);
      assert.ok(vector.questions.refusals.length > 0, vector.name);
      assert.ok(FORMAT_2.problems(draft, vector.criteria).length > 0, vector.name);
      continue;
    }
    assert.ok(vector.interpretation && vector.bindingSha256, vector.name);
    const confirmed = BindingV2.parse({ ...draft, confirmations: vector.questions.questions });
    const rendered = interpretationOf(confirmed, vector.criteria);
    assert.ok(rendered.ok, vector.name);
    assert.equal(rendered.text, vector.interpretation.text, vector.name);
    assert.equal(vector.interpretation.sha256, sha256Hex(vector.interpretation.text), vector.name);
    const whole = BindingV2.parse({ ...confirmed, interpretationSha256: vector.interpretation.sha256 });
    assert.equal(bindingV2Sha256(whole), vector.bindingSha256, vector.name);
    // The whole binding is one the engine takes: nothing is wrong with it against its criteria text.
    assert.deepEqual(FORMAT_2.problems(whole, vector.criteria), [], vector.name);
  }
});

test("the vectors cover both answers: questions asked (none, and several) and refusals of several kinds", () => {
  const { vectors } = approvalVectors();
  const asked = vectors.filter((vector) => vector.questions.ok);
  const refused = vectors.filter((vector) => !vector.questions.ok);
  assert.ok(asked.some((vector) => vector.questions.ok && vector.questions.questions.length === 0));
  assert.ok(asked.some((vector) => vector.questions.ok && vector.questions.questions.length >= 2));
  assert.ok(refused.length >= 8);
  // The refusals are of several kinds, each in the engine's own fixed words.
  const words = new Set(refused.flatMap((vector) => (vector.questions.ok ? [] : vector.questions.refusals)));
  assert.ok(words.size >= 7, [...words].join("\n"));
});
