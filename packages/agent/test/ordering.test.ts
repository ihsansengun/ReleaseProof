// Checks of a list's order, and what may stand for one, without a browser or a model:
//  - wording that names both directions keeps a check of each; wording that names one keeps only that one;
//  - an ordering requirement is checked by the sequence of the whole list, never by comparisons of single readings;
//  - code decides a direction only where the reading meets every safeguard, and says which it did not meet otherwise;
//  - a reading located by the value it reads is circular, whatever kind of reading it is;
//  - a requirement whose order was not decided is not verified by other comparisons of it;
//  - questions no planned scenario depends on are set aside, not put to the requirement owner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attribute } from "../src/analyse.ts";
import { decideSequence } from "../src/execute/sequence.ts";
import { circular, circularReading } from "../src/execute/tools.ts";
import { setAsideUnreferenced } from "../src/plan.ts";
import { assess, type ReadinessInput } from "../src/report/readiness.ts";
import { Manifest, type Analysis, type AnalysisDraft, type Plan, type PlanDraft } from "../src/schema.ts";
import type { SourceRecord } from "../src/sources.ts";
import { validatePlan } from "../src/validate.ts";

type DraftAssertion = PlanDraft["scenarios"][number]["assertions"][number];
const drafted = (id: string, kind: DraftAssertion["kind"], requirementId: string, over: Partial<DraftAssertion> = {}): DraftAssertion => ({
  id, description: id, kind, expectedNumber: null, expectedText: null, expectedFormula: null, unit: "plain", alsoVerifies: [], requirementId, ...over,
});
const requirement = (id: string, quote: string): AnalysisDraft["requirements"][number] => ({ id, text: quote, kind: "documented", sourceId: "T1", quote, relation: "none", relatedRequirementId: "" });
const sourcesOf = (quotes: string[]): SourceRecord[] => [
  { id: "T1", kind: "ticket-description", trust: "authoritative", origin: "ticket: description", basis: "test", text: quotes.join("\n"), sha256: "" },
];
const scenarioOf = (assertions: DraftAssertion[], over: Partial<PlanDraft["scenarios"][number]> = {}): PlanDraft["scenarios"][number] => ({
  id: "S1", title: "Sorted", basis: "requirement", requirementIds: [...new Set(assertions.map((a) => a.requirementId))], riskIds: [], intent: "x", setup: "", fixtures: [],
  observations: [], status: "runnable", blockedReason: "", ambiguityIds: [], assertions, ...over,
});
const manifest = Manifest.parse({ baseUrl: "http://localhost:1" });

test("wording that names both directions keeps a check of each; wording that names one keeps only that one", () => {
  const cases: { quote: string; kind: "numbers_ascending" | "numbers_descending"; description: string; fault?: RegExp }[] = [
    // Both directions, of one subject, joined by "and", "or" or "as well as": each direction is stated, of the values read.
    { quote: "Stations can be listed by distance in both ascending and descending order.", kind: "numbers_ascending", description: "distances run in ascending order" },
    { quote: "Stations can be listed by distance in both ascending and descending order.", kind: "numbers_descending", description: "distances run in descending order" },
    { quote: "The size column can be sorted in ascending or descending order.", kind: "numbers_descending", description: "sizes run in descending order" },
    { quote: "Listed by distance, stations run lowest first, and highest first when the sort is reversed.", kind: "numbers_descending", description: "distances run highest first" },
    // One direction: the other is not stated.
    { quote: "Stations are listed by distance in ascending order.", kind: "numbers_ascending", description: "distances run in ascending order" },
    { quote: "Stations are listed by distance in ascending order.", kind: "numbers_descending", description: "distances run in descending order", fault: /does not state that direction/ },
    // Two directions, each of another subject: each holds for its own subject only.
    { quote: "List the stations by distance in ascending order and by rating in descending order.", kind: "numbers_ascending", description: "distances run in ascending order" },
    { quote: "List the stations by distance in ascending order and by rating in descending order.", kind: "numbers_descending", description: "distances run in descending order", fault: /only about something other than the values/ },
  ];
  const analysis: AnalysisDraft = { featureSummary: "x", requirements: cases.map((c, i) => requirement(`R${i + 1}`, c.quote)), ambiguities: [], risks: [], supersessions: [], contradictions: [] };
  const plan: PlanDraft = { scenarios: [scenarioOf(cases.map((c, i) => drafted(`A${i + 1}`, c.kind, `R${i + 1}`, { description: c.description })))] };
  for (const options of [{}, { quoted: true }]) {
    const validated = validatePlan(plan, attribute(analysis, sourcesOf(cases.map((c) => c.quote))).analysis, manifest, 4, options);
    const kept = validated.plan.scenarios[0]!.scenario.assertions.map((a) => a.id);
    assert.deepEqual(kept, cases.flatMap((c, i) => (c.fault ? [] : [`A${i + 1}`])), `${JSON.stringify(options)}\n${validated.problems.join("\n")}`);
    for (const [i, c] of cases.entries()) {
      if (!c.fault) continue;
      const problem = validated.problems.find((p) => p.includes(`A${i + 1} checks that values run`)) ?? "";
      assert.match(problem, c.fault, `A${i + 1}: ${c.quote}`);
    }
  }
});

test("an ordering requirement is never checked by comparing single readings: such comparisons are removed, wherever they cite it", () => {
  const quote = "Stations can be listed by distance in both ascending and descending order.";
  const other = "The trip length is the sum of the legs.";
  const analysis: AnalysisDraft = { featureSummary: "x", requirements: [requirement("R1", quote), requirement("R2", other)], ambiguities: [], risks: [], supersessions: [], contradictions: [] };
  const observations = [
    { name: "first", what: "first distance", when: "after sorting", unit: "plain" as const },
    { name: "last", what: "last distance", when: "after sorting", unit: "plain" as const },
  ];
  const plan: PlanDraft = {
    scenarios: [
      scenarioOf(
        [
          drafted("A1", "numbers_ascending", "R1", { description: "distances run in ascending order" }),
          // The first distance against the last: a comparison of two single readings, which cannot see an item out of order.
          drafted("A2", "number_at_most", "R1", { description: "first distance no more than last distance", expectedFormula: "last", actualObservation: "first" }),
          // Another requirement's comparison that also cites the ordering requirement: the citation goes, the comparison stays.
          drafted("A3", "number_at_least", "R2", { description: "last distance at least first", expectedFormula: "first", actualObservation: "last", alsoVerifies: ["R1"] }),
        ],
        { observations, requirementIds: ["R1", "R2"] },
      ),
      // A scenario of its own, with no sequence check: the plan still checks R1 as a sequence elsewhere.
      scenarioOf([drafted("A4", "number_at_least", "R1", { description: "first distance at least last after descending", expectedFormula: "last", actualObservation: "first" })], { id: "S2", observations }),
    ],
  };
  for (const options of [{}, { quoted: true }]) {
    const validated = validatePlan(plan, attribute(analysis, sourcesOf([quote, other])).analysis, manifest, 4, options);
    const kept = validated.plan.scenarios.flatMap((s) => s.scenario.assertions.map((a) => [a.id, a.alsoVerifies ?? []]));
    assert.ok(kept.some(([id]) => id === "A1"), "the sequence check stays");
    assert.ok(!kept.some(([id]) => id === "A2" || id === "A4"), `comparisons of single readings for R1 are removed:\n${validated.problems.join("\n")}`);
    const a3 = kept.find(([id]) => id === "A3");
    if (a3) assert.ok(!(a3[1] as string[]).includes("R1"), "A3 no longer claims to verify R1");
    assert.match(validated.problems.join("\n"), /A2 .*compares single readings for R1, which the plan checks as the sequence of a whole list/);
  }

  // A requirement no sequence check covers keeps its comparisons: the rule is about what stands for a sequence check.
  const lone: PlanDraft = { scenarios: [scenarioOf([drafted("A2", "number_at_most", "R1", { description: "first distance no more than last distance", expectedFormula: "last", actualObservation: "first" })], { observations })] };
  const validated = validatePlan(lone, attribute(analysis, sourcesOf([quote, other])).analysis, manifest, 4, {});
  assert.doesNotMatch(validated.problems.join("\n"), /compares single readings/);
  // Unless the first plan had a sequence check for it: a repair may not swap one for single readings.
  const repaired = validatePlan(lone, attribute(analysis, sourcesOf([quote, other])).analysis, manifest, 4, { ordering: new Set(["R1"]) });
  assert.match(repaired.problems.join("\n"), /A2 .*compares single readings for R1/);
});

test("code decides a list's direction only where every safeguard holds, and names those that do not", () => {
  const read = { items: 4, settledByLanguage: false };
  assert.deepEqual(decideSequence([2, 5, 5, 9], "ascending", read), { pass: true });
  assert.deepEqual(decideSequence([9, 5, 5, 2], "descending", read), { pass: true });
  assert.deepEqual(decideSequence([2, 9, 5, 11], "ascending", read), { pass: false, breaksAt: 3 });
  assert.deepEqual(decideSequence([9, 5, 7, 2], "descending", read), { pass: false, breaksAt: 3 });

  const unmet = (values: number[], reading: Parameters<typeof decideSequence>[2]) => {
    const decided = decideSequence(values, "ascending", reading);
    return "unmet" in decided ? decided.unmet.map((u) => u.safeguard) : [];
  };
  assert.deepEqual(unmet([2, 5, 9], { items: 5, settledByLanguage: false }), ["every-item-read"]);
  assert.deepEqual(unmet([2, 5, 9], { items: 3, settledByLanguage: true }), ["unambiguous-numbers"]);
  assert.deepEqual(unmet([2, 5, 9], { items: 3, settledByLanguage: false, circular: "located by 5" }), ["not-circular"]);
  assert.deepEqual(unmet([2, 5], { items: 2, settledByLanguage: false }), ["enough-values"]);
  assert.deepEqual(unmet([4, 4, 4], { items: 3, settledByLanguage: false }), ["not-all-equal"]);
  // Out of order and not every item read: still not decided, so never a failure.
  const hidden = decideSequence([9, 2, 5], "ascending", { items: 4, settledByLanguage: false });
  assert.ok("unmet" in hidden);
  // The words say why in fixed terms, and quote nothing read.
  for (const u of "unmet" in hidden ? hidden.unmet : []) assert.doesNotMatch(u.detail, /\b[925]\b(?! of)/);
});

test("a direction broken only at an end of the list, or only by an item marked as advertising, is never decided as failed", () => {
  const read = { items: 4, settledByLanguage: false };
  const safeguards = (decided: ReturnType<typeof decideSequence>) => ("unmet" in decided ? decided.unmet.map((u) => u.safeguard) : decided);
  // The only value against the direction is the first, or the last: an item of another kind may be set there.
  assert.deepEqual(safeguards(decideSequence([9, 2, 5, 7], "ascending", read)), ["break-not-at-an-end"]);
  assert.deepEqual(safeguards(decideSequence([2, 5, 7, 1], "ascending", read)), ["break-not-at-an-end"]);
  assert.deepEqual(safeguards(decideSequence([2, 9, 7, 5], "descending", read)), ["break-not-at-an-end"]);
  // One value out of place in the middle, with no mark, decides as before; so do two breaks, wherever they are.
  assert.deepEqual(decideSequence([2, 9, 5, 7], "ascending", read), { pass: false, breaksAt: 3 });
  assert.deepEqual(decideSequence([9, 2, 5, 1], "ascending", read), { pass: false, breaksAt: 2 });
  // A marked item whose leaving out changes the outcome: nothing is decided, at an end or in the middle.
  assert.deepEqual(safeguards(decideSequence([9, 2, 5, 7], "ascending", { ...read, advertised: [true, false, false, false] })), ["no-advertising-item"]);
  assert.deepEqual(safeguards(decideSequence([2, 9, 5, 7], "ascending", { ...read, advertised: [false, true, false, false] })), ["no-advertising-item"]);
  // Leaving it out changes nothing: decided without it, and a break is placed among every value read.
  assert.deepEqual(decideSequence([2, 5, 6, 9], "ascending", { ...read, advertised: [false, true, false, false] }), { pass: true });
  assert.deepEqual(decideSequence([2, 9, 5, 7, 3, 8], "ascending", { ...read, items: 6, advertised: [false, true, false, false, false, false] }), { pass: false, breaksAt: 5 });
  // Too few of the list's own items left to decide on: not decided either.
  assert.deepEqual(safeguards(decideSequence([2, 9, 5], "ascending", { ...read, items: 3, advertised: [false, true, false] })), ["enough-values"]);
  // The words say why in fixed terms, and quote nothing read.
  const marked = decideSequence([2, 9, 5, 7], "ascending", { ...read, advertised: [false, true, false, false] });
  for (const u of "unmet" in marked ? marked.unmet : []) assert.doesNotMatch(u.detail, /\b[2957]\b/);
});

test("a reading located by the value it reads is circular, an observation and a comparison alike", () => {
  const page = (over: Record<string, unknown>) => ({ source: "page" as const, by: "text" as const, value: "Total", count: false, read: "text" as const, ...over });
  // An observation: by the number read, in the value, a pattern, a row or the container.
  assert.match(circularReading(page({ value: "$22.50" }), 22.5) ?? "", /located by a value it reads/);
  assert.match(circularReading(page({ by: "labelled", value: "Total", pattern: "(22\\.50)" }), 22.5) ?? "", /located by a value it reads/);
  assert.match(circularReading(page({ by: "cell", value: "Price", row: { by: "text", value: "Lamp 30" } }), 30) ?? "", /located by a value it reads/);
  assert.match(circularReading(page({ by: "labelled", value: "Total", within: { by: "text", value: "Order of 3 items" } }), 3) ?? "", /located by a value it reads/);
  // The same number brought to the declared unit is the same number.
  assert.match(circularReading(page({ value: "$22.50" }), [2250, 22.5]) ?? "", /located by a value it reads/);
  // Text: located by the words it reads.
  assert.match(circularReading(page({ value: "Pending" }), "Pending") ?? "", /located by the text it reads/);
  assert.match(circularReading(page({ by: "role", role: "row", value: "Order 7 Pending" }), "Pending") ?? "", /located by the text it reads/);
  // Not circular: located by a label, a role or a container that names no value read.
  assert.equal(circularReading(page({ by: "labelled", value: "Status" }), "Pending"), undefined);
  assert.equal(circularReading(page({ by: "labelled", value: "Subtotal" }), 22.5), undefined);
  assert.equal(circularReading(page({ by: "text", value: "Pending order" }), "Pending order total 4"), undefined, "the label is part of what is read, not the reverse");
  // A regular expression's sets and counts name no number: "[0-9]{2}" is not a reading of 0, 9 or 2.
  assert.equal(circularReading(page({ by: "matching", value: "^\\$[0-9]{2}\\.\\d{2}$", all: true }), [0, 9, 2]), undefined);
  // But sets that allow only a few digits, beside digits written as themselves, nearly name a number, and a reading
  // located by one that fits the value is circular: when in doubt, never trusted.
  assert.match(circularReading(page({ by: "matching", value: "^\\$2[0-9]\\.50$" }), 22.5) ?? "", /nearly names 22\.50/);
  assert.match(circularReading(page({ by: "matching", value: "^\\$[2][2]\\.[5][0]$" }), 22.5) ?? "", /nearly names 22\.50/);
  assert.match(circularReading(page({ by: "labelled", value: "Total", pattern: "(\\d+\\.[5]0)" }), [3, 22.5]) ?? "", /nearly names 22\.50/);
  assert.match(circular(page({ by: "matching", value: "Total: 1,2[0-9]{2}" }), 1250, { kind: "number_equals" }) ?? "", /nearly names the expected value \("Total: 1,2\[0-9\]\{2\}" nearly names 1,250\)/);
  assert.match(circularReading(page({ by: "matching", value: "^2[0-9" }), 22) ?? "", /nearly names/, "a run that is no regular expression of its own fits any value");
  // Sets that allow most digits name none, whatever the value.
  assert.equal(circularReading(page({ by: "matching", value: "^\\$[\\d,.]+$", all: true }), [22.5, 30]), undefined);
  assert.equal(circularReading(page({ by: "matching", value: "^[1-9]\\d*\\.\\d{2}$" }), 22.5), undefined);
  assert.equal(circularReading(page({ by: "matching", value: "^\\$2[0-9]\\.50$" }), 23.75), undefined, "named, but another value");
  // Exempt: a test id, a count, a response of the application's API.
  assert.equal(circularReading(page({ by: "testid", value: "total-22.50" }), 22.5), undefined);
  assert.equal(circularReading(page({ value: "3 items", count: true }), 3), undefined);
  assert.equal(circularReading({ source: "api", responseId: "R1", field: "body", jsonPath: "total", count: false }, 22.5), undefined);
  // A check's expected value: the container now counts as well.
  assert.match(circular(page({ by: "labelled", value: "Total", within: { by: "text", value: "Total 22.50" } }), 22.5, { kind: "number_equals" }) ?? "", /expected value itself/);
});

test("a requirement whose list order was not decided is not verified by other comparisons of it", () => {
  const run = (sequenceDecided: boolean): ReadinessInput => ({
    analysis: { requirements: [{ id: "R1", text: "sorted", kind: "documented", quote: "sorted" }] },
    plan: {
      scenarios: [
        {
          status: "runnable",
          blockedReason: "",
          scenario: { id: "S1", requirementIds: ["R1"], assertions: [{ id: "A1", kind: "numbers_ascending", requirementId: "R1" }, { id: "A2", kind: "present", requirementId: "R1" }] },
        },
      ],
    },
    results: [
      {
        scenarioId: "S1",
        verdict: sequenceDecided ? "passed" : "unverified",
        reason: sequenceDecided ? "All matched." : "Not checked: A1.",
        assertionResults: [
          { assertionId: "A2", expected: "present", actual: "present", pass: true },
          ...(sequenceDecided ? [{ assertionId: "A1", expected: "ascending", actual: "2, 5, 9", pass: true }] : []),
        ],
      },
    ],
  }) as unknown as ReadinessInput;
  const undecided = assess(run(false)).requirements[0]!;
  assert.equal(undecided.status, "unverified");
  assert.match(undecided.detail, /the sequence of the list was not decided \(S1\/A1\)/);
  assert.equal(assess(run(true)).requirements[0]!.status, "verified");
});

test("questions no planned scenario depends on are set aside and kept on record, not put to the requirement owner", () => {
  const question = (id: string, over: Record<string, unknown> = {}) =>
    ({ id, question: `${id}?`, why: "w", relatedRequirementIds: [], needsAnswer: false, assumption: "", ...over }) as unknown as Analysis["ambiguities"][number];
  const analysis = {
    featureSummary: "x",
    requirements: [{ id: "R1" }],
    ambiguities: [
      question("Q1"),
      question("Q2"),
      question("Q3", { relatedRequirementIds: ["R9"] }),
      // Never set aside: one that needs the owner's answer. One that only concerns a held requirement is set aside.
      question("Q4", { needsAnswer: true }),
      question("Q5", { relatedRequirementIds: ["R9", "R1"] }),
    ],
    risks: [],
  } as unknown as Analysis;
  const plan = {
    scenarios: [
      { scenario: { id: "S1" }, status: "runnable", riskIds: [], ambiguityIds: ["Q1"], blockedReason: "" },
      { scenario: { id: "S2" }, status: "blocked", riskIds: [], ambiguityIds: [], blockedReason: "waits" },
    ],
    notes: [],
    clarifications: [],
  } as unknown as Plan;
  const { analysis: after, notes } = setAsideUnreferenced(analysis, plan);
  assert.deepEqual(after.ambiguities.map((q) => q.id), ["Q1", "Q4"]);
  assert.deepEqual(after.setAsideQuestions?.map((q) => q.id), ["Q2", "Q3", "Q5"]);
  assert.match(notes.join(""), /^Q2, Q3, Q5 were set aside: no planned scenario depends on them/);
  // Every question referenced: nothing changes, and nothing is noted.
  const all = setAsideUnreferenced({ ...analysis, ambiguities: [question("Q1")] }, plan);
  assert.equal(all.notes.length, 0);
  assert.equal(all.analysis.setAsideQuestions, undefined);
});
