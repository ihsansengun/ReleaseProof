// Three rules of 12 December, each rebuilt on a small page with no model:
//  - the numbers a list shows can be read in the sequence the page holds them and checked for running up or down;
//    a reading that cannot be made, or a value that is not one plain number, is never a verdict;
//  - two empty readings compared with each other are not evidence, so they are not compared;
//  - the value a step typed or chose is shown only where code decided it is not a secret, test data or personal.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { attribute } from "../src/analyse.ts";
import { closeSession, openSession, runScenario } from "../src/execute/run.ts";
import { firstBreak, readNumbers, readOne } from "../src/execute/sequence.ts";
import { runTool, testDataOf, type Session } from "../src/execute/tools.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest, type AnalysisDraft, type Assertion, type PlanDraft, type Scenario, type ScenarioResult, type Step } from "../src/schema.ts";
import type { SourceRecord } from "../src/sources.ts";
import { validatePlan } from "../src/validate.ts";

type Run = (tool: string, input: Record<string, unknown>) => Promise<{ ok: boolean; output: string }>;

async function serve(body: string): Promise<{ baseUrl: string; server: Server }> {
  const server: Server = createServer((request, response) => {
    // An API that answers a search with an empty list, and one list that is not empty.
    if (request.url?.startsWith("/api/")) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ items: request.url.startsWith("/api/earlier") ? ["one", "two"] : [] }));
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

async function withPage<T>(
  body: string,
  assertions: Assertion[],
  work: (run: Run, session: Session) => Promise<T>,
  observations?: Scenario["observations"],
): Promise<{ value: T; result: ScenarioResult }> {
  const { baseUrl, server } = await serve(body);
  const scenario: Scenario = { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions, ...(observations ? { observations } : {}) };
  const open = await openSession({ scenario, manifest: Manifest.parse({ baseUrl }), outDir: mkdtempSync(path.join(tmpdir(), "rp-seq-")) });
  try {
    await open.session.page.goto(baseUrl);
    const value = await work((tool, input) => runTool(open.session, tool, { ...input, rationale: "r" }), open.session);
    open.session.outcome ??= { kind: "completed", reason: "done" };
    return { value, result: await closeSession(open, { mode: "agent" }) };
  } finally {
    server.close();
  }
}

const sequence = (id: string, kind: "numbers_ascending" | "numbers_descending"): Assertion => ({ id, description: id, kind, requirementId: "R1" });
const check = (run: Run, assertionId: string, target: Record<string, unknown>) => run("check", { assertionId, target: { source: "page", ...target } });
const list = (name: string, values: string[]) =>
  `<ul aria-label="${name}">${values.map((v, i) => `<li><h3>Item ${i + 1}</h3><p>${v}</p><small>Was $150.00</small></li>`).join("")}</ul>`;
const PRICE = "^\\$[\\d,.]+$";

test("the numbers of a list are read in the page's sequence and checked for running up or down", async () => {
  const page = [
    list("Running up", ["$8.00", "<span>$</span>17.25", "$42.10", "$1,105.00"]),
    list("Out of step", ["$8.00", "$96.40", "$17.25", "$42.10"]),
    `<table aria-label="Down"><tr><th>Name</th><th>Rating</th></tr><tr><td>One</td><td>Rated 4.5 of five</td></tr><tr><td>Two</td><td>Rated 4.5 of five</td></tr><tr><td>Three</td><td>Rated 3 of five</td></tr></table>`,
  ].join("");
  const { value, result } = await withPage(page, [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_ascending"), sequence("A3", "numbers_descending")], async (run) => ({
    up: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "Running up" } }),
    broken: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "Out of step" } }),
    // Cells found by their words, each holding more than the number: a pattern picks the number out of each.
    down: await check(run, "A3", { by: "text", value: "Rated", all: true, pattern: "Rated (\\S+) of", within: { by: "role", role: "table", value: "Down" } }),
  }));
  assert.ok(value.up.ok, value.up.output);
  assert.match(value.up.output, /Recorded A1: expected ascending, actual 8, 17\.25, 42\.1, 1105 -> match/);
  assert.match(value.broken.output, /Recorded A2: expected ascending, actual 8, 96\.4, 17\.25, 42\.1 -> MISMATCH/);
  assert.match(value.down.output, /Recorded A3: expected descending, actual 4\.5, 4\.5, 3 -> match/, "an equal neighbour keeps the direction");

  const [up, broken, down] = result.assertionResults;
  assert.deepEqual([up!.expected, up!.pass, broken!.pass, down!.pass], ["ascending", true, false, true]);
  // The evidence names the first pair out of sequence and keeps every value read, as read and as a number.
  assert.deepEqual(broken!.evidence!.sequence, {
    direction: "ascending",
    read: 4,
    values: [
      { raw: "$8.00", value: 8 },
      { raw: "$96.40", value: 96.4 },
      { raw: "$17.25", value: 17.25 },
      { raw: "$42.10", value: 42.1 },
    ],
    firstOutOfSequence: { position: 2, before: { raw: "$96.40", value: 96.4 }, after: { raw: "$17.25", value: 17.25 } },
  });
  assert.equal(up!.evidence!.sequence!.firstOutOfSequence, undefined);
  assert.equal(up!.evidence!.target.matched, 4, "the 'Was' price beside each value is not one of them");
  assert.match(up!.evidence!.target.locatedBy, /matching ".*" \(all, in document sequence\)/);
  assert.equal(down!.evidence!.sequence!.values[2]!.raw, "3");
  assert.ok(broken!.screenshot, "a picture marks where the sequence breaks");
  // A single page reading: a mismatch here is a failure, as any other comparison's is.
  assert.equal(result.verdict, "failed");
  assert.match(result.reason, /A2: expected ascending, got 8, 96\.4, 17\.25, 42\.1/);
});

test("a sequence that cannot be read is no verdict: too few values, a value that is not one number, or the wrong kind of target", async () => {
  const page = [
    list("One", ["$12.00"]),
    list("Free one", ["$12.00", "Free", "$30.00"]),
    list("Either way", ["$1,299", "$999"]),
    list("Settled", ["$1,299", "$12.50", "$999"]),
  ].join("");
  const assertions = ["A1", "A2", "A3", "A4", "A5", "A6"].map((id) => sequence(id, "numbers_ascending"));
  const { value, result } = await withPage(page, assertions, async (run) => ({
    one: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "One" } }),
    free: await check(run, "A2", { by: "role", role: "paragraph", value: "", all: true, within: { by: "role", role: "list", value: "Free one" } }),
    either: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "Either way" } }),
    single: await check(run, "A4", { by: "matching", value: PRICE, within: { by: "role", role: "list", value: "Settled" } }),
    noList: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "Missing" } }),
    // An observation reads one value; "all" is refused there.
    observed: await run("observe", { name: "x", target: { source: "page", by: "matching", value: PRICE, all: true } }),
    counted: await run("observe", { name: "y", target: { source: "page", by: "matching", value: PRICE, count: true } }),
    settled: await check(run, "A6", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "list", value: "Settled" } }),
  }));
  assert.match(value.one.output, /A1 was not compared: one element on the page matches .* and a sequence needs at least two values/);
  assert.match(value.free.output, /A2 was not compared: value 2 of 3, "Free", states no number\. A value that cannot be read as one number is not guessed/);
  assert.match(value.either.output, /A3 was not compared: value 1 of 2, "\$1,299", may be 1299 or 1\.299, and no other value shows which mark the list uses for decimals/);
  assert.match(value.single.output, /point it at a page target with "all": true/);
  assert.match(value.noList.output, /Not read: expected exactly one container .* found 0/);
  assert.match(value.observed.output, /"all": true reads a sequence of values; it is only for a check/);
  assert.match(value.counted.output, /by=matching reads every element whose text matches/);
  // Where another value shows the list's decimal mark, the same "$1,299" is read, and compared.
  assert.match(value.settled.output, /Recorded A6: expected ascending, actual 1299, 12\.5, 999 -> MISMATCH/);

  const failures = Object.fromEntries(
    result.steps.map((s) => [(s.input as { assertionId?: string; name?: string }).assertionId ?? (s.input as { name: string }).name, s.failure]),
  );
  assert.deepEqual(failures, { A1: "refused", A2: "refused", A3: "refused", A4: "form", A5: "not-found", x: "form", y: "form", A6: undefined });
  assert.deepEqual(result.assertionResults.map((r) => r.assertionId), ["A6"], "nothing else was recorded, so nothing else failed");
});

test("reading numbers: one per value, marks read only where they cannot be read another way", () => {
  assert.deepEqual(readOne("£1,299.99"), { kind: "number", value: 1299.99, decimal: ".", grouping: "," });
  assert.deepEqual(readOne("1.234,56 €"), { kind: "number", value: 1234.56, decimal: ",", grouping: "." });
  assert.deepEqual(readOne("CHF 1\u2019234.50"), { kind: "number", value: 1234.5, decimal: "." });
  assert.deepEqual(readOne("1\u00A0234,50 €"), { kind: "number", value: 1234.5, decimal: "," });
  assert.deepEqual(readOne("\u221212.5"), { kind: "number", value: -12.5, decimal: "." });
  assert.deepEqual(readOne("Model X200 at $24.99"), { kind: "number", value: 24.99, decimal: "." }, "digits after a letter are part of a name");
  assert.equal(readOne("Was $150.00 now $99.00").kind, "none");
  assert.equal(readOne("12-15").kind, "none", "a range");
  assert.equal(readOne("2026-01-31").kind, "none", "a date");
  assert.equal(readOne("1 234,50").kind, "none", "an ordinary space does not group digits: two numbers");
  assert.equal(readOne("1,23,456").kind, "none", "uneven groups are not guessed");
  assert.deepEqual(readOne("1.234"), { kind: "either", mark: ".", asDecimal: 1.234, asGrouping: 1234 });
  assert.deepEqual(readNumbers(["1.234 €", "12,50 €"]), { values: [1234, 12.5] });
  assert.deepEqual(readNumbers(["$1.234", "$1,000.50"]), { values: [1.234, 1000.5] });
  assert.match((readNumbers(["1,234", "1.5", "2,5"]) as { refused: string }).refused, /the other values disagree/);
  assert.deepEqual([firstBreak([1, 2, 2, 3], "ascending"), firstBreak([1, 3, 2], "ascending"), firstBreak([3, 3, 1], "descending"), firstBreak([3, 4], "descending")], [undefined, 1, undefined, 0]);
});

// A search in two letter cases where neither finds anything: both lists empty, and the counts agree.
const EMPTY = `<form role="search"><input type="search" aria-label="Search"></form>
  <h2>Results</h2><ul aria-label="Results"></ul><p>No results.</p>
  <h2>Earlier</h2><ul aria-label="Earlier"><li>One</li><li>Two</li></ul>`;

test("two empty readings compared with each other are not evidence: not compared, and the scenario is not passed", async () => {
  const observations = [
    { name: "lower", what: "results for the term in lower case", when: "first", unit: "plain" as const },
    { name: "upper", what: "results for the term in upper case", when: "second", unit: "plain" as const },
    { name: "earlier", what: "items before", when: "first", unit: "plain" as const },
  ];
  const results = { by: "role", role: "listitem", value: "", count: true, read: "text", within: { by: "role", role: "list", value: "Results" } };
  const assertions: Assertion[] = [
    { id: "A1", description: "upper-case results equal lower-case results", kind: "number_equals", expected: { formula: "lower" }, requirementId: "R1", unit: "plain" },
    { id: "A2", description: "the same, from the recorded observation", kind: "number_equals", expected: { formula: "lower" }, actual: { observation: "upper" }, requirementId: "R1", unit: "plain" },
    { id: "A3", description: "at least as many", kind: "number_at_least", expected: { formula: "lower" }, requirementId: "R1", unit: "plain" },
    // The requirement itself says there are none: an expected 0 it states is compared.
    { id: "A4", description: "no results", kind: "number_equals", expected: { literal: 0 }, requirementId: "R1", unit: "plain" },
    // A baseline that is not empty is compared as before.
    { id: "A5", description: "the earlier list is as it was", kind: "number_equals", expected: { formula: "earlier" }, requirementId: "R1", unit: "plain" },
  ];
  const { value, result } = await withPage(
    EMPTY,
    assertions,
    async (run) => {
      // Each reading follows a search, as in the run: the term, then the same term in capitals.
      const searched = [await run("fill", { element: { by: "role", role: "searchbox", value: "Search" }, text: "lamp" })];
      const lower = await run("observe", { name: "lower", target: { source: "page", ...results } });
      const earlier = await run("observe", { name: "earlier", target: { source: "page", ...results, within: { by: "role", role: "list", value: "Earlier" } } });
      searched.push(await run("fill", { element: { by: "role", role: "searchbox", value: "Search" }, text: "LAMP" }));
      const upper = await run("observe", { name: "upper", target: { source: "page", ...results } });
      return {
        recorded: [...searched, lower, upper, earlier],
        a1: await check(run, "A1", results),
        a2: await run("check", { assertionId: "A2" }),
        a3: await check(run, "A3", results),
        a4: await check(run, "A4", results),
        a5: await check(run, "A5", { ...results, within: { by: "role", role: "list", value: "Earlier" } }),
      };
    },
    observations,
  );
  for (const r of value.recorded) assert.ok(r.ok, r.output);
  for (const refused of [value.a1, value.a2, value.a3]) {
    assert.equal(refused.ok, false);
    assert.match(refused.output, /was not compared: it reads a count of 0 and expects lower, which is a count that also read 0\. Two empty readings agree whatever the application does/);
  }
  assert.match(value.a4.output, /Recorded A4: expected 0, actual 0 -> match/);
  assert.match(value.a5.output, /Recorded A5: expected 2, actual 2 -> match/);
  assert.deepEqual(
    result.steps.filter((s) => s.tool === "check").map((s) => [(s.input as { assertionId: string }).assertionId, s.failure ?? "ok"]),
    [["A1", "not-informative"], ["A2", "not-informative"], ["A3", "not-informative"], ["A4", "ok"], ["A5", "ok"]],
  );
  assert.equal(result.verdict, "unverified");
  assert.match(result.reason, /^Not checked: A1, A2, A3\. A1, A2, A3 would compare two empty readings, which is not evidence of the behaviour\./);
});

test("two empty counts of an API's answers are not evidence either; a count that is not empty is compared", async () => {
  const observations = [
    { name: "lower", what: "results for the term in lower case", when: "first", unit: "plain" as const },
    { name: "earlier", what: "items before", when: "first", unit: "plain" as const },
  ];
  const assertions: Assertion[] = [
    { id: "A1", description: "upper-case results equal lower-case results", kind: "number_equals", expected: { formula: "lower" }, requirementId: "R1", unit: "plain" },
    { id: "A2", description: "as many as before", kind: "number_equals", expected: { formula: "earlier" }, requirementId: "R1", unit: "plain" },
  ];
  const items = (responseId: string) => ({ source: "api", responseId, jsonPath: "items", count: true });
  const { value, result } = await withPage(
    "<p>An API</p>",
    assertions,
    async (run) => {
      const asked = [
        await run("api_request", { method: "GET", path: "/api/search?q=lamp" }),
        await run("api_request", { method: "GET", path: "/api/earlier" }),
        await run("api_request", { method: "GET", path: "/api/search?q=LAMP" }),
        await run("api_request", { method: "GET", path: "/api/earlier?again=1" }),
      ];
      const read = [await run("observe", { name: "lower", target: items("R1") }), await run("observe", { name: "earlier", target: items("R2") })];
      return { recorded: [...asked, ...read], a1: await run("check", { assertionId: "A1", target: items("R3") }), a2: await run("check", { assertionId: "A2", target: items("R4") }) };
    },
    observations,
  );
  for (const r of value.recorded) assert.ok(r.ok, r.output);
  assert.equal(value.a1.ok, false);
  assert.match(value.a1.output, /was not compared: it reads a count of 0 and expects lower, which is a count that also read 0/);
  assert.match(value.a2.output, /Recorded A2: expected 2, actual 2 -> match/);
  assert.deepEqual(
    result.steps.filter((s) => s.tool === "check").map((s) => s.failure ?? "ok"),
    ["not-informative", "ok"],
  );
  assert.equal(result.verdict, "unverified");
  assert.match(result.reason, /^Not checked: A1\. A1 would compare two empty readings/);
});

// Fields of one page: what may be shown and what may not.
const FORM = `<form role="search"><input type="search" aria-label="Search" placeholder="Search by name"></form>
  <select aria-label="Sort by"><option>Newest</option><option>Price: low to high</option></select>
  <label>Quantity <input type="number"></label>
  <label>Email <input type="text" name="contact"></label>
  <label>Full name <input type="text"></label>
  <label>Note <input type="text" autocomplete="shipping street-address"></label>
  <label>Secret word <input type="password"></label>
  <select aria-label="Country"><option>Ireland</option><option>Wales</option></select>
  <label>Topic <input type="text"></label>`;

const fill = (label: string, text: string): [string, Record<string, unknown>] => ["fill", { element: { by: "label", value: label }, text }];

test("the value a step entered is marked to be shown only where code decided it is no secret, test data or personal detail", async () => {
  const { value, result } = await withPage(FORM, [], async (run, session) => {
    session.vault.maskFixtures({ buyer: { password: "hunter2-very-secret" } });
    session.testData = testDataOf({ buyer: { name: "Test Abcde", password: "{{secret:buyer.password}}", note: "A made-up identity." } });
    const steps: [string, Record<string, unknown>][] = [
      fill("Search", "Brass Lamp"),
      ["select", { element: { by: "label", value: "Sort by" }, option: "Price: low to high" }],
      fill("Quantity", "2"),
      fill("Email", "Lantern"),
      fill("Full name", "Grace Hopper"),
      fill("Note", "Plain words"),
      fill("Secret word", "Plain words too"),
      ["select", { element: { by: "label", value: "Country" }, option: "Wales" }],
      fill("Search", "{{secret:buyer.password}}"),
      fill("Search", "hunter2-very-secret"),
      fill("Search", "Test Abcde"),
      fill("Search", "grace hopper"),
      fill("Search", "someone@example.test"),
      fill("Search", "+44 20 7946 0958"),
      fill("Topic", "Bearer abcdefghijklmnop"),
      fill("Topic", "Lamp shade"),
      fill("No such field", "Desk"),
      // "Lantern" was entered hidden into the e-mail field above: it is hidden here as well.
      fill("Search", "Lantern"),
    ];
    for (const [tool, input] of steps) await run(tool, input);
    // A value shown earlier and entered hidden later is no longer shown where it was entered first.
    await run(...fill("Topic", "Brass hinge"));
    await run(...fill("Full name", "Brass hinge"));
    return session;
  });
  void value;
  const marks = result.steps.map((s) => [s.tool === "select" ? (s.input as { option: string }).option : (s.input as { text: string }).text, s.shown === true]);
  assert.deepEqual(marks, [
    ["Brass Lamp", true],
    ["Price: low to high", true],
    ["2", true],
    ["Lantern", false],
    ["Grace Hopper", false],
    ["Plain words", false],
    ["Plain words too", false],
    ["Wales", false],
    ["{{secret:buyer.password}}", false],
    ["hunter2-very-secret", false],
    ["Test Abcde", false],
    ["grace hopper", false],
    ["someone@example.test", false],
    ["+44 20 7946 0958", false],
    ["Bearer abcdefghijklmnop", false],
    ["Lamp shade", true],
    ["Desk", false],
    ["Lantern", false],
    ["Brass hinge", false],
    ["Brass hinge", false],
  ]);
  // Only steps that entered a value carry the mark, and the mark is the only addition: the default is hidden.
  assert.ok(result.steps.every((s) => s.shown === undefined || s.shown === true));
  assert.equal(result.steps[16]!.ok, false);
});

test("in the live log a value that may be shown stays readable; every other value still reads {{typed}}", async () => {
  const { baseUrl, server } = await serve(FORM);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-live-"));
  const live = path.join(dir, "live");
  const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
  try {
    await runScenario({
      scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "scenario"),
      mode: {
        kind: "replay",
        steps: [
          step("navigate", { path: "/" }),
          step("fill", { element: { by: "label", value: "Search" }, text: "Brass Lamp", rationale: "Search for Brass Lamp." }),
          step("fill", { element: { by: "label", value: "Full name" }, text: "Grace Hopper", rationale: "Enter Grace Hopper as the name." }),
          step("finish", { outcome: "completed", reason: "Searched for Brass Lamp as Grace Hopper." }),
        ],
      },
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(live), attempt: "first" },
    });
  } finally {
    server.close();
  }
  const events = readFileSync(path.join(live, "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const fills = events.filter((e) => e.tool === "fill");
  assert.deepEqual(
    fills.map((e) => [e.target, e.shown, e.value, e.rationale]),
    [
      ['label "Search"', true, "Brass Lamp", "Search for Brass Lamp."],
      ['label "Full name"', undefined, undefined, "Enter {{typed}} as the name."],
    ],
  );
  assert.equal(events.find((e) => e.tool === "finish")!.rationale, "Searched for Brass Lamp as {{typed}}.");
  assert.ok(!readFileSync(path.join(live, "events.jsonl"), "utf8").includes("Grace"));
});

// The plan's side: the kinds need no expected value, read the page, and in a run whose plan is not the engine's own
// the approved text must say which way the values run.
const SOURCES: SourceRecord[] = [
  { id: "T1", kind: "ticket-description", trust: "authoritative", origin: "ticket: description", basis: "test", text: "Sorting by amount shows the lowest first.\nThe list can be sorted by amount.", sha256: "" },
];
const ANALYSIS: AnalysisDraft = {
  featureSummary: "x",
  requirements: [
    { id: "R1", text: "Lowest first", kind: "documented", sourceId: "T1", quote: "Sorting by amount shows the lowest first.", relation: "none", relatedRequirementId: "" },
    { id: "R2", text: "Sortable", kind: "documented", sourceId: "T1", quote: "The list can be sorted by amount.", relation: "none", relatedRequirementId: "" },
  ],
  ambiguities: [],
  risks: [],
  supersessions: [],
  contradictions: [],
};
type DraftAssertion = PlanDraft["scenarios"][number]["assertions"][number];
const drafted = (id: string, kind: DraftAssertion["kind"], requirementId: string, over: Partial<DraftAssertion> = {}): DraftAssertion => ({
  id, description: id, kind, expectedNumber: null, expectedText: null, expectedFormula: null, unit: "plain", alsoVerifies: [], requirementId, ...over,
});
const PLAN: PlanDraft = {
  scenarios: [
    {
      id: "S1", title: "Sorted", basis: "requirement", requirementIds: ["R1", "R2"], riskIds: [], intent: "Sort the list by amount and read it.", setup: "", fixtures: [],
      observations: [{ name: "before", what: "first amount", when: "before sorting", unit: "plain" }], status: "runnable", blockedReason: "", ambiguityIds: [],
      assertions: [
        drafted("A1", "numbers_ascending", "R1"),
        drafted("A2", "numbers_descending", "R1"),
        drafted("A3", "numbers_ascending", "R2"),
        drafted("A4", "numbers_ascending", "R1", { actualObservation: "before" }),
      ],
    },
  ],
};

test("a plan's sequence checks need no expected value, are about the page, and must be worded by the approved text where that is required", () => {
  const { analysis } = attribute(ANALYSIS, SOURCES);
  const manifest = Manifest.parse({ baseUrl: "http://localhost:1" });
  const own = validatePlan(PLAN, analysis, manifest, 4);
  const kept = own.plan.scenarios[0]!.scenario.assertions;
  assert.deepEqual(kept.map((a) => [a.id, a.kind, a.expected]), [["A1", "numbers_ascending", undefined], ["A2", "numbers_descending", undefined], ["A3", "numbers_ascending", undefined]]);
  assert.match(own.problems.join("\n"), /A4 checks the sequence of values a page shows, which cannot be about a recorded observation/);

  const quoted = validatePlan(PLAN, analysis, manifest, 4, { quoted: true });
  assert.deepEqual(quoted.plan.scenarios[0]!.scenario.assertions.map((a) => a.id), ["A1"], "only the direction the approved text states");
  assert.match(quoted.problems.join("\n"), /A2 is a "numbers_descending" comparison, and the approved text it cites does not word the requirement that way/);
  assert.match(quoted.problems.join("\n"), /A3 is a "numbers_ascending" comparison, and the approved text it cites does not word the requirement that way/);
});
