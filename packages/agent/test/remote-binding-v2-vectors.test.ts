// Binding format version 2, stage 5 (first part): the approval vectors. What the engine asks and renders for a set
// of drafts is written out in test/vectors/approval-t1-s1.json (named by template and safeguard version), for a control plane's renderer to be held to. This
// test holds the file to the engine, so that neither moves without the other. Used by no run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BindingV2, bindingV2Sha256, CONFIRMATION_CODES, FORMAT_2, interpretationOf, QUESTION_REFUSALS, questionsOf, TEMPLATE_VERSION, wordsAsked } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { SAFEGUARD_VERSION } from "../src/remote/safeguard.ts";
import { approvalVectors, approvalVectorsFile, approvalVectorsText, type ApprovalVector } from "./vectors/approval-cases.ts";

const written = readFileSync(new URL(`./vectors/${approvalVectorsFile(TEMPLATE_VERSION, SAFEGUARD_VERSION)}`, import.meta.url), "utf8");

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
      // With the hash of the text the engine renders for it, so that nothing else is wrong with it: what is wrong
      // is exactly what refused it. And with every code confirmed at the quote, it is still refused in those words.
      const rendered = interpretationOf(draft, vector.criteria);
      if (rendered.ok) {
        assert.deepEqual(FORMAT_2.problems(BindingV2.parse({ ...draft, interpretationSha256: rendered.sha256 }), vector.criteria), vector.questions.refusals, vector.name);
        const blanket = BindingV2.parse({ ...draft, confirmations: ["condition-established", "not-a-rate", "whole-statement"].map((code) => ({ code, start: draft.quote.start, end: draft.quote.end })) });
        const again = interpretationOf(blanket, vector.criteria);
        assert.ok(again.ok, vector.name);
        const problems = FORMAT_2.problems(BindingV2.parse({ ...blanket, interpretationSha256: again.sha256 }), vector.criteria);
        for (const refusal of vector.questions.refusals) assert.ok(problems.includes(refusal), `${vector.name}: ${refusal}`);
      } else {
        // No text can be rendered for it at all, for that same reason, and that is the whole of what is wrong.
        assert.equal(vector.questions.refusals.length, 1, vector.name);
        assert.deepEqual(FORMAT_2.problems(draft, vector.criteria), [`the text its approver was shown cannot be rendered: ${rendered.refusal}`], vector.name);
      }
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
  assert.ok(refused.length >= 15);
  // The refusals are of many kinds, each in the engine's own fixed words.
  const words = new Set(refused.flatMap((vector) => (vector.questions.ok ? [] : vector.questions.refusals)));
  assert.ok(words.size >= 14, [...words].join("\n"));
  // And every code of a question is asked somewhere.
  const codes = new Set(asked.flatMap((vector) => (vector.questions.ok ? vector.questions.questions.map((question) => question.code) : [])));
  assert.deepEqual([...codes].sort(), ["condition-established", "not-a-rate", "whole-statement"]);
});

test("the words an approver is asked in are the very sentences of the text that is approved, each in its place", () => {
  const file = JSON.parse(written) as { vectors: ApprovalVector[] };
  let questions = 0;
  for (const vector of file.vectors) {
    if (!vector.questions.ok || !vector.interpretation) continue;
    const asked = vector.questions.questions;
    const binding = BindingV2.parse({ ...(vector.draft as object), confirmations: asked, interpretationSha256: vector.interpretation.sha256 });
    const words = wordsAsked(binding);
    const text = vector.interpretation.text;
    // Each affirmation: its code in brackets on one line, its words on the next, under its own heading.
    assert.ok(text.includes(`\nWHAT YOU AFFIRMED\n(${words.affirmed.code})\n${words.affirmed.words}\n`), vector.name);
    const governs = text.slice(text.indexOf("\nWHAT GOVERNS THIS REQUIREMENT\n"), text.indexOf("\nWHAT IS CHECKED\n"));
    assert.ok(governs.endsWith(`\n(${words.nothingElse.code})\n${words.nothingElse.words}\n`), vector.name);
    // Each question that is asked: its code and its words on its own line of what was confirmed.
    assert.deepEqual(Object.keys(words.questions).sort(), [...CONFIRMATION_CODES].sort());
    asked.forEach((question, index) => {
      questions += 1;
      const line = `\nQuestion ${index + 1} of ${asked.length} (${question.code}): ${words.questions[question.code as keyof typeof words.questions]}\n`;
      assert.ok(text.includes(line), `${vector.name}: ${question.code}`);
    });
    // The words are of this binding's value and of nothing else of it: a binding that differs in everything but
    // its value is asked in the same words.
    assert.deepEqual(wordsAsked(BindingV2.parse({ ...binding, id: "another", drawing: { within: 9 }, confirmations: [] })), words, vector.name);
  }
  assert.ok(questions >= 10);
});

test("a text that raises more questions than a binding can carry is refused in words of its own, and one that raises exactly as many is asked them", () => {
  const { vectors } = JSON.parse(written) as { vectors: ApprovalVector[] };
  const of = (conditions: number) => {
    const quoted = `${"If a ".repeat(conditions - 1)}If the balance is 100.`;
    const criteria = `${quoted}\n`;
    const at = quoted.indexOf("100");
    const draft = BindingV2.parse({ ...(vectors[0]!.draft as object), snapshotSha256: sha256Hex(criteria), quote: { start: 0, end: quoted.length }, expected: { start: at, end: at + 3, value: "100" } });
    return { asked: questionsOf(draft, criteria), draft, criteria };
  };
  const most = of(40);
  assert.ok(most.asked.ok);
  assert.equal(most.asked.questions.length, 40);
  // Those forty can be carried: the binding parses with them.
  assert.equal(BindingV2.safeParse({ ...most.draft, confirmations: most.asked.questions }).success, true);
  const over = of(41);
  assert.deepEqual(over.asked, { ok: false, refusals: [QUESTION_REFUSALS.tooManyQuestions] });
  // And it stands as no binding, whatever it carries.
  assert.ok(FORMAT_2.problems(over.draft, over.criteria).length > 0);
  // What refuses a wording outright is said first: a text with too many questions and a bound is refused for the
  // bound, and not for how many questions it would raise.
  const quoted = `${"If a ".repeat(45)}If the balance is at least 100.`;
  const criteria = `${quoted}\n`;
  const at = quoted.indexOf("100");
  const both = questionsOf(BindingV2.parse({ ...(vectors[0]!.draft as object), snapshotSha256: sha256Hex(criteria), quote: { start: 0, end: quoted.length }, expected: { start: at, end: at + 3, value: "100" } }), criteria);
  assert.ok(!both.ok);
  assert.ok(both.refusals.length > 0 && !both.refusals.includes(QUESTION_REFUSALS.tooManyQuestions), both.refusals.join("; "));
});
