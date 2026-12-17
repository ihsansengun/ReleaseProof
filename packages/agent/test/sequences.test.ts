// Three rules of 12 December, each rebuilt on a small page with no model:
//  - the numbers a list or table shows are read one from each of its items, in the order the page shows them; a
//    reading that cannot be made without a guess is refused. Since the owner's decision of 14 December code decides
//    whether the values run up or down where the reading meets every safeguard (every item read, the decimal mark
//    shown by the values themselves, a target that names none of them); otherwise the reading is recorded as an
//    observation only, which never passes or fails;
//  - two empty readings compared with each other are not evidence, so they are not compared, by any reading;
//  - the value a step typed or chose is shown only in a field where it cannot be anyone's details, and only where
//    code decided it is not a secret, test data or personal.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { attribute } from "../src/analyse.ts";
import { needsEscalation, replayNeedsModel } from "../src/pipeline.ts";
import { closeSession, forgetShownInRun, openSession, runScenario } from "../src/execute/run.ts";
import { holdBefore, takeBack } from "../src/execute/replay.ts";
import { readNumbers, readOne, shownOutOfSequence, type Box } from "../src/execute/sequence.ts";
import { runTool, testDataOf, type Session } from "../src/execute/tools.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest, type AnalysisDraft, type Assertion, type PlanDraft, type Scenario, type ScenarioResult, type Step } from "../src/schema.ts";
import type { SourceRecord } from "../src/sources.ts";
import { validatePlan } from "../src/validate.ts";

type Run = (tool: string, input: Record<string, unknown>) => Promise<{ ok: boolean; output: string }>;

async function serve(body: string): Promise<{ baseUrl: string; server: Server }> {
  const server: Server = createServer((request, response) => {
    // A list sorted on request, answered a second later.
    if (request.url?.startsWith("/sorted")) {
      setTimeout(() => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify([["Nail", 5], ["Rug", 12], ["Hinge", 18], ["Lamp", 30]]));
      }, 1_000);
      return;
    }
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
  options: { scenario?: Partial<Scenario>; manifest?: Record<string, unknown>; approvedText?: string[]; live?: { log: LiveLog; attempt: "first" | "repeat" } } = {},
): Promise<{ value: T; result: ScenarioResult; dir: string }> {
  const { baseUrl, server } = await serve(body);
  const scenario: Scenario = { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions, ...(observations ? { observations } : {}), ...options.scenario };
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-"));
  const open = await openSession({
    scenario,
    manifest: Manifest.parse({ baseUrl, ...options.manifest }),
    outDir: dir,
    ...(options.approvedText ? { approvedText: options.approvedText } : {}),
    ...(options.live ? { live: options.live } : {}),
  });
  try {
    await open.session.page.goto(baseUrl);
    const value = await work((tool, input) => runTool(open.session, tool, { ...input, rationale: "r" }), open.session);
    open.session.outcome ??= { kind: "completed", reason: "done" };
    return { value, result: await closeSession(open, { mode: "agent" }), dir };
  } finally {
    server.close();
  }
}

const sequence = (id: string, kind: "numbers_ascending" | "numbers_descending"): Assertion => ({ id, description: id, kind, requirementId: "R1" });
const check = (run: Run, assertionId: string, target: Record<string, unknown>) => run("check", { assertionId, target: { source: "page", ...target } });
const inList = (name: string) => ({ by: "role", role: "list", value: name });
/** A list whose items each hold a name, the value and an earlier price. */
const list = (name: string, values: string[]) =>
  `<ul aria-label="${name}">${values.map((v, i) => `<li><h3>Item ${i + 1}</h3><p>${v}</p><small>Was $150.00</small></li>`).join("")}</ul>`;
/** A list whose items hold the value alone. */
const plain = (name: string, values: string[], attributes = "") => `<ul aria-label="${name}" ${attributes}>${values.map((v) => `<li>${v}</li>`).join("")}</ul>`;
const PRICE = "^\\$[\\d,.]+$";
const failuresOf = (result: ScenarioResult) =>
  Object.fromEntries(result.steps.map((s) => [(s.input as { assertionId?: string; name?: string }).assertionId ?? (s.input as { name: string }).name, s.failure ?? "ok"]));
/** The reply of a check of a list's order whose reading did not meet every safeguard: an observation, neither a match nor a mismatch. */
const OBSERVED =
  /^Observed (A\d+), recorded as an observation only: the reading did not meet every safeguard for deciding the direction \((.*)\), so this is neither a match nor a mismatch, and no reading of another list would change that\. (\d+) values read, in the sequence the page shows them: (.*)\. This is final: do not check \1 again, and do not read another list for it\.$/;
/** The reply of a check of a list's order that code decided: a match, or a mismatch at the first value out of the direction. */
const DECIDED =
  /^Recorded (A\d+): expected the values (?:ascending|descending), read (\d+) values in the sequence the page shows them: (.*) -> (match|MISMATCH \(value (\d+) runs against the direction\))\. This result is final: do not check \1 again, and do not read another list for it\.$/;
/** The values a check read, as its reply lists them, decided or observed; undefined where it read none. */
const observed = (output: string) => DECIDED.exec(output)?.[3] ?? OBSERVED.exec(output)?.[4];
/** What code decided of a check's reading: "match", "MISMATCH at N", or "observed" where it decided nothing. */
const decision = (output: string) => {
  const decided = DECIDED.exec(output);
  if (decided) return decided[4] === "match" ? "match" : `MISMATCH at ${decided[5]}`;
  return OBSERVED.test(output) ? "observed" : undefined;
};
/** The scenario's observations of lists, by assertion. */
const observationsOf = (result: ScenarioResult) => Object.fromEntries((result.sequenceObservations ?? []).map((o) => [o.assertionId, o]));
/** Every reading of a list the scenario kept, decided or observed, by assertion, with its evidence. */
const readOf = (result: ScenarioResult) =>
  Object.fromEntries(
    [...result.assertionResults.filter((r) => r.evidence?.sequence), ...(result.sequenceObservations ?? [])]
      .sort((a, b) => a.assertionId.localeCompare(b.assertionId, "en", { numeric: true }))
      .map((r) => [r.assertionId, r]),
  );
/** The reason a scenario gives for checks of a list's order that it read and could not decide. */
const notVerified = (ids: string) => new RegExp(`^Not checked: ${ids}\\. ${ids} recorded the values a list shows as an observation only, without verifying the direction they run in`);

test("one value from each item of a list, a table or a section, in the order shown, is compared by code with the direction the plan states", async () => {
  const page = [
    list("Running up", ["$8.00", "<span>$</span>17.25", "$42.10", "$1,105.00"]),
    list("Out of step", ["$8.00", "$96.40", "$17.25", "$42.10"]),
    `<table aria-label="Down"><tr><th>Name</th><th>Rating</th></tr><tr><td>One</td><td>Rated 4.5 of five</td></tr><tr><td>Two</td><td>Rated 4.5 of five</td></tr><tr><td>Three</td><td>Rated 3 of five</td></tr></table>`,
    `<table aria-label="Prices"><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody><tr><td>Lamp</td><td>$30.00</td></tr><tr><td>Rug</td><td>$12.00</td></tr><tr><td>Hinge</td><td>$9.50</td></tr></tbody></table>`,
    `<section aria-label="Cards"><article><h3>A</h3><p>2 kg</p></article><article><h3>B</h3><p>5 kg</p></article><article><h3>C</h3><p>11 kg</p></article></section>`,
    // Laid out right to left, as the page's direction says: the first item is the one on the right.
    plain("Right to left", ["2", "5", "9"], 'dir="rtl" style="display:flex;gap:8px;list-style:none"'),
    // Laid out in rows of two: read across each row, then down.
    plain("Grid", ["2", "5", "9", "14"], 'style="display:grid;grid-template-columns:1fr 1fr;list-style:none"'),
  ].join("");
  const assertions = [
    sequence("A1", "numbers_ascending"),
    sequence("A2", "numbers_ascending"),
    sequence("A3", "numbers_descending"),
    sequence("A4", "numbers_descending"),
    sequence("A5", "numbers_ascending"),
    sequence("A6", "numbers_ascending"),
    sequence("A7", "numbers_ascending"),
  ];
  const { value, result } = await withPage(page, assertions, async (run) => ({
    up: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Running up") }),
    broken: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Out of step") }),
    // The cell of each row found by its words, holding more than the number: a pattern picks the number out of it.
    down: await check(run, "A3", { by: "text", value: "Rated", all: true, pattern: "Rated (\\S+) of", within: { by: "role", role: "table", value: "Down" } }),
    column: await check(run, "A4", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Prices" } }),
    cards: await check(run, "A5", { by: "matching", value: "^\\d+ kg$", all: true, within: { by: "role", role: "region", value: "Cards" }, items: { by: "role", role: "article", value: "" } }),
    rtl: await check(run, "A6", { by: "matching", value: "^\\d+$", all: true, within: inList("Right to left") }),
    grid: await check(run, "A7", { by: "matching", value: "^\\d+$", all: true, within: inList("Grid") }),
  }));
  assert.equal(observed(value.up.output), "8, 17.25, 42.1, 1105");
  assert.equal(observed(value.broken.output), "8, 96.4, 17.25, 42.1");
  assert.equal(observed(value.down.output), "4.5, 4.5, 3");
  assert.equal(observed(value.column.output), "30, 12, 9.5");
  assert.equal(observed(value.cards.output), "2, 5, 11");
  assert.equal(observed(value.rtl.output), "2, 5, 9");
  assert.equal(observed(value.grid.output), "2, 5, 9, 14");
  for (const reply of Object.values(value)) assert.ok(reply.ok, reply.output);
  // Every item read, each value one number whose decimal mark the values themselves show, and no target naming a
  // value: code decides. Equal neighbours run in either direction.
  assert.deepEqual(
    Object.fromEntries(Object.entries(value).map(([k, reply]) => [k, decision(reply.output)])),
    { up: "match", broken: "MISMATCH at 3", down: "match", column: "match", cards: "match", rtl: "match", grid: "match" },
  );

  // Each check is a result; none is left as an observation.
  assert.deepEqual(result.sequenceObservations ?? [], []);
  const byId = Object.fromEntries(result.assertionResults.map((r) => [r.assertionId, r]));
  assert.deepEqual(Object.keys(byId), ["A1", "A2", "A3", "A4", "A5", "A6", "A7"]);
  const [up, broken, down] = [byId.A1!, byId.A2!, byId.A3!];
  assert.equal(up.expected, "ascending");
  assert.equal(up.actual, "8, 17.25, 42.1, 1105");
  assert.equal(up.pass, true);
  assert.equal(down.expected, "descending");
  assert.equal(broken.pass, false);
  // The evidence keeps every value read, as read and as a number, in the sequence shown, how many items the list
  // holds, and for a mismatch the first value against the direction.
  assert.deepEqual(broken.evidence!.sequence, {
    read: 4,
    values: [
      { raw: "$8.00", value: 8 },
      { raw: "$96.40", value: 96.4 },
      { raw: "$17.25", value: 17.25 },
      { raw: "$42.10", value: 42.1 },
    ],
    items: 4,
    breaksAt: 3,
  });
  assert.equal(up.evidence!.sequence!.breaksAt, undefined);
  assert.deepEqual(up.evidence!.expected, { kind: "numbers_ascending" }, "no expected value: the direction is the expectation");
  assert.equal(up.evidence!.target.matched, 4, "one value from each of the four items; the earlier price beside each is not one of them");
  assert.match(up.evidence!.target.locatedBy, /matching ".*" \(one value from each item, in the sequence shown\)/);
  assert.match(up.evidence!.target.scope!, /within role list "Running up", one value from each of its 4 list items/);
  assert.match(byId.A5!.evidence!.target.scope!, /one value from each of its 3 items role article ""/);
  assert.equal(down.evidence!.sequence!.values[2]!.raw, "Rated 3 of five");
  assert.ok(broken.screenshot, "a picture of the list the values were read in");
  // One list against the plan's direction is a failure, with the sequence as its evidence.
  assert.equal(result.verdict, "failed");
});

test("a sequence that cannot be read is no verdict: the wrong kind of target, too few items, or an item without exactly one value", async () => {
  const page = [
    list("Two", ["$12.00", "$14.00"]),
    list("Free one", ["$12.00", "Free", "$30.00"]),
    list("Either way", ["$1,299", "$999", "$2,499"]),
    list("Settled", ["$12.50", "$999", "$1,299"]),
    list("From", ["$8.00", "From $5.00", "$17.00"]),
    // A regular expression that fits only some items: the others are not left out.
    list("Subset", ["$8.00", "$2,000.00", "$17.00", "From $5.00", "$42.00"]),
    `<h2>Heading prices</h2><div role="group" aria-label="Plain"><p>$1</p><p>$2</p><p>$3</p></div>`,
  ].join("");
  const ids = Array.from({ length: 16 }, (_, i) => `A${i + 1}`);
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    two: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Two") }),
    free: await check(run, "A2", { by: "matching", value: "^(\\$[\\d,.]+|Free)$", all: true, within: inList("Free one") }),
    either: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Either way") }),
    single: await check(run, "A4", { by: "matching", value: PRICE, within: inList("Settled") }),
    noList: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Missing") }),
    // An observation reads one value; "all" and by=matching are refused there.
    observed: await run("observe", { name: "x", target: { source: "page", by: "matching", value: PRICE, all: true } }),
    counted: await run("observe", { name: "y", target: { source: "page", by: "matching", value: PRICE, count: true } }),
    settled: await check(run, "A6", { by: "matching", value: PRICE, all: true, within: inList("Settled") }),
    from: await check(run, "A7", { by: "matching", value: "^(From )?\\$[\\d.]+$", all: true, within: inList("From") }),
    subset: await check(run, "A8", { by: "matching", value: "^\\$\\d+\\.\\d\\d$", all: true, within: inList("Subset") }),
    // Every number in each item: the earlier price beside the value as well.
    broad: await check(run, "A9", { by: "matching", value: "\\$\\d", all: true, within: inList("Subset") }),
    noWithin: await check(run, "A10", { by: "matching", value: PRICE, all: true }),
    byRole: await check(run, "A11", { by: "role", role: "listitem", value: "", all: true, within: inList("Settled") }),
    group: await check(run, "A12", { by: "matching", value: "^\\$\\d$", all: true, within: { by: "role", role: "group", value: "Plain" } }),
    heading: await check(run, "A13", { by: "matching", value: "^\\$\\d$", all: true, within: { by: "role", role: "heading", value: "Heading prices" } }),
    badValue: await check(run, "A14", { by: "matching", value: "($", all: true, within: inList("Settled") }),
    noCapture: await check(run, "A15", { by: "matching", value: PRICE, pattern: "\\d+", all: true, within: inList("Settled") }),
    badPattern: await check(run, "A16", { by: "matching", value: PRICE, pattern: "((\\d)", all: true, within: inList("Settled") }),
  }));
  assert.match(value.two.output, /Not read: role list "Two" shows only 2 list items with a value, and a direction is checked on at least 3/);
  assert.match(value.free.output, /A2 was not compared: value 2 of 3 states no number/);
  assert.match(value.either.output, /A3 was not compared: value 1 of 3 writes one mark that may group its digits or mark its decimals, and no other value, nor a language the page declares, shows which mark/);
  assert.match(value.single.output, /point it at a page target with "all": true/);
  assert.match(value.noList.output, /Not read: expected exactly one container .* found 0/);
  assert.match(value.observed.output, /"all": true reads a sequence of values; it is only for a check/);
  assert.match(value.counted.output, /by=matching reads every element whose text matches/);
  // Where another value shows the list's decimal mark, the same "$1,299" is read, and code decides.
  assert.equal(observed(value.settled.output), "12.5, 999, 1299");
  assert.equal(decision(value.settled.output), "match");
  assert.match(value.from.output, /value 2 of 3 has a qualifying word just before its amount where value 1 has none/);
  assert.match(value.subset.output, /Not read: item 2 of role list "Subset" holds no element whose text the target matches\. An item whose value cannot be read is not left out/);
  // The earlier price, which its line introduces with "Was", is not the value; the starting price of item 4 is not read as one.
  assert.match(value.broad.output, /A9 was not compared: value 4 of 5 has a qualifying word just before its amount where value 1 has none/);
  assert.match(value.noWithin.output, /give "within", pointing at that list or table itself/);
  assert.match(value.byRole.output, /by=role is not how a sequence finds its values/);
  assert.match(value.group.output, /is not a list or a table, so its items cannot be told from its structure\. Name them with "items"/);
  assert.match(value.heading.output, /Not read: the container role heading "Heading prices" is a heading/);
  assert.match(value.badValue.output, /value is not a regular expression/);
  assert.match(value.noCapture.output, /pattern \\d\+ has no capture group/);
  assert.match(value.badPattern.output, /pattern is not a regular expression/);

  assert.deepEqual(failuresOf(result), {
    A1: "refused", A2: "refused", A3: "refused", A4: "form", A5: "not-found", x: "form", y: "form", A6: "ok", A7: "refused", A8: "refused",
    A9: "refused", A10: "form", A11: "form", A12: "form", A13: "refused", A14: "form", A15: "form", A16: "form",
  });
  assert.deepEqual(result.assertionResults.map((r) => r.assertionId), ["A6"], "nothing else was compared");
  assert.deepEqual(Object.keys(readOf(result)), ["A6"], "nothing else was read");
  assert.equal(result.verdict, "unverified");
});

test("what a person does not see, or could read two ways, is never read into a sequence", async () => {
  const page = [
    // Prices in the header and the footer are not the list's.
    `<header><span>$5.00</span></header>${plain("Main", ["$30.00", "$12.00", "$8.00"])}<footer><span>$99.00</span></footer>`,
    plain("Long", ["$1,299", "$2,000", "$3,500"]),
    // Shown bottom to top: a person reads 8, 17, 42, the document holds 42, 17, 8.
    plain("Reversed", ["$42.00", "$17.00", "$8.00"], 'style="display:flex;flex-direction:column-reverse"'),
    // A copy of each value moved off the page, and an item moved off the page: neither is seen.
    plain("Doubled", ["$8.00", "$12.00", "$30.00"].map((p) => `<span>${p}</span><span style="position:absolute;left:-9999px">${p}</span>`)),
    `<ul aria-label="With unseen"><li>2</li><li style="position:absolute;left:-9999px">99</li><li>5</li><li>9</li></ul>`,
    plain("Typed", ["5", "7", "9"].map((n) => `<span contenteditable="true">${n}</span>`)),
    plain("Boxes", ["5", "7", "9"].map((n) => `<div role="textbox">${n}</div>`)),
    plain("Cents", ["$8<sup>99</sup>", "$9<sup>49</sup>", "$12<sup>00</sup>"]),
    plain("Signs", ["-$5.00", "$3.00", "$7.00"]),
    plain("Sizes", ["500 MB", "1.5 GB", "2 GB"]),
    plain("Dots", [".5", ".7", ".9"]),
    plain("Scale", ["$950K", "$1.2M", "$2M"]),
    plain("German", ["1.234", "2.345", "3.456"], 'lang="de"'),
    plain("No language", ["1.234", "2.345", "3.456"]),
    plain("Ratings", ["0.0", "0.0", "0.0", "0.0"]),
  ].join("");
  const ids = Array.from({ length: 15 }, (_, i) => `A${i + 1}`);
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, id === "A1" ? "numbers_descending" : "numbers_ascending")), async (run) => ({
    main: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Main") }),
    long: await check(run, "A2", { by: "matching", value: "^\\$", pattern: "\\$(\\d+)", all: true, within: inList("Long") }),
    reversed: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Reversed") }),
    doubled: await check(run, "A4", { by: "matching", value: "^\\$", all: true, within: inList("Doubled") }),
    unseen: await check(run, "A5", { by: "matching", value: "^\\d+$", all: true, within: inList("With unseen") }),
    typed: await check(run, "A6", { by: "matching", value: "^\\d+$", all: true, within: inList("Typed") }),
    boxes: await check(run, "A7", { by: "matching", value: "^\\d+$", all: true, within: inList("Boxes") }),
    cents: await check(run, "A8", { by: "matching", value: "^\\$", all: true, within: inList("Cents") }),
    signs: await check(run, "A9", { by: "matching", value: "\\d", all: true, within: inList("Signs") }),
    sizes: await check(run, "A10", { by: "matching", value: "\\d", all: true, within: inList("Sizes") }),
    dots: await check(run, "A11", { by: "matching", value: "\\d", all: true, within: inList("Dots") }),
    scale: await check(run, "A12", { by: "matching", value: "\\d", all: true, within: inList("Scale") }),
    german: await check(run, "A13", { by: "matching", value: "\\d", all: true, within: inList("German") }),
    noLanguage: await check(run, "A14", { by: "matching", value: "\\d", all: true, within: inList("No language") }),
    same: await check(run, "A15", { by: "matching", value: "\\d", all: true, within: inList("Ratings") }),
    // The same value in every item is no evidence, and the refusal is final: pointed at another list, the same
    // assertion is not read again, though that list would read as sorted.
    sameAgain: await check(run, "A15", { by: "matching", value: "\\d", all: true, within: inList("German") }),
  }));
  assert.equal(observed(value.main.output), "30, 12, 8");
  assert.match(value.long.output, /value 1 of 3 writes a longer number than the one the pattern picks out of it/);
  assert.match(value.reversed.output, /Not read: item 2 of role list "Reversed" is shown before item 1, though the page holds it after/);
  assert.equal(observed(value.doubled.output), "8, 12, 30");
  assert.equal(observed(value.unseen.output), "2, 5, 9");
  assert.match(value.typed.output, /item 1 of role list "Typed" has its value in a form control/);
  assert.match(value.boxes.output, /item 1 of role list "Boxes" has its value in a form control/);
  assert.match(value.cents.output, /item 1 of role list "Cents" writes part of its number raised or lowered/);
  assert.match(value.signs.output, /value 1 of 3 has a dash, a minus sign or a bracket before its amount across a currency sign or a space/);
  assert.match(value.sizes.output, /value 2 of 3 is written with other words or another unit around its number than value 1/);
  assert.match(value.dots.output, /value 1 of 3 writes its number directly after a point or a number sign, which makes it a decimal part with no whole number/);
  assert.match(value.scale.output, /value 1 of 3 writes its number against letters/);
  assert.equal(observed(value.german.output), "1234, 2345, 3456");
  assert.match(value.noLanguage.output, /value 1 of 3 writes one mark that may group its digits or mark its decimals/);
  assert.match(value.same.output, /A15 was not compared: all 4 values read were the same, which is not evidence of the direction/);
  assert.match(value.sameAgain.output, /Assertion A15 was refused at step 15: a sequence is read once, from the list the check was first pointed at, and a refusal of that reading is final/);

  const byId = observationsOf(result);
  assert.match(byId.A5!.evidence.target.scope!, /; 1 more in the page but not shown, and not read$/);
  assert.match(byId.A13!.evidence.target.scope!, /which mark is the decimal one was settled by the page's language, "de"/);
  // Read whole, with the decimal mark the values show, code decides. An item not seen may be the one out of order, and
  // a mark only the page's language settled could be read the other way: those stay observations, saying why.
  assert.deepEqual([value.main, value.doubled, value.unseen, value.german].map((r) => decision(r.output)), ["match", "match", "observed", "observed"]);
  assert.deepEqual(Object.keys(byId), ["A5", "A13"]);
  assert.deepEqual(byId.A5!.unmet?.map((u) => u.safeguard), ["every-item-read"]);
  assert.match(byId.A5!.unmet![0]!.detail, /^1 of the list's 4 items were not read/);
  assert.deepEqual(byId.A13!.unmet?.map((u) => u.safeguard), ["unambiguous-numbers"]);
  assert.match(result.reason, /A5 recorded the values a list shows as an observation only, without verifying the direction they run in: 1 of the list's 4 items were not read/);
  const failures = failuresOf(result);
  assert.deepEqual(
    ids.filter((id) => failures[id] !== "ok"),
    ["A2", "A3", "A6", "A7", "A8", "A9", "A10", "A11", "A12", "A14", "A15"],
  );
  const fifteen = result.steps.filter((s) => (s.input as { assertionId?: string }).assertionId === "A15").map((s) => s.failure ?? "ok");
  assert.deepEqual(fifteen, ["refused", "refused"]);
  assert.equal(result.verdict, "unverified");
});

test("a list whose number of items keeps changing is not read", async () => {
  const page = `${plain("Growing", ["1", "2", "3"])}<script>let n = 3; setInterval(() => { const li = document.createElement("li"); li.textContent = String(++n); document.querySelector('[aria-label="Growing"]').appendChild(li); }, 100);</script>`;
  const { value } = await withPage(page, [sequence("A1", "numbers_ascending")], async (run) => check(run, "A1", { by: "matching", value: "^\\d+$", all: true, within: inList("Growing") }));
  assert.match(value.output, /Not read: the number of list items in role list "Growing" was still changing/);
});

test("reading numbers: one per value, marks read only where they cannot be read another way, signs and units never guessed", () => {
  const num = (text: string, at?: { start: number; end: number }) => {
    const r = readOne(text, at);
    return r.kind === "number" ? r.value : r.kind;
  };
  assert.equal(num("£1,299.99"), 1299.99);
  assert.equal(num("1.234,56 €"), 1234.56);
  assert.equal(num("CHF 1\u2019234.50"), 1234.5);
  assert.equal(num("1\u00A0234,50 €"), 1234.5);
  assert.equal(num("\u221212.5"), -12.5);
  assert.equal(num("€-5"), -5, "a minus written against the digits");
  assert.equal(num("0.125"), 0.125, "a whole part of 0 is no group of thousands");
  assert.equal(num("1234.567"), 1234.567);
  assert.equal(num("Rated 4.5 of five", { start: 6, end: 9 }), 4.5);
  for (const text of [
    "-$5.00", "\u2013$5.00", "($5.00)", "\u2212€5", "$5.00-", "5-", "$5.00 CR", "1e3", ".5", "$.99", "-.5", "EUR12,50 per 100g", "$1.2M", "$950K",
    "12.5k", "Model X200 at $24.99", "Was $150.00 now $99.00", "12-15", "2026-01-31", "1 234,50", "1,23,456", "No.1", "4.5/5", "10:30", "Usd-5.00",
  ]) {
    assert.equal(readOne(text).kind, "none", text);
  }
  // A capture must take the whole number: not the "1" of "1,299".
  assert.match((readOne("$1,299", { start: 1, end: 2 }) as { why: string }).why, /writes a longer number than the one the pattern picks out of it/);
  const either = readOne("1.234");
  assert.ok(either.kind === "either");
  assert.deepEqual([either.asDecimal, either.asGrouping], [1.234, 1234]);

  const refused = (r: ReturnType<typeof readNumbers>) => ("refused" in r ? r.refused : "");
  assert.deepEqual(readNumbers(["1.234 €", "12,50 €"]), { values: [1234, 12.5] });
  assert.deepEqual(readNumbers(["$1.234", "$1,000.50"]), { values: [1.234, 1000.5] });
  assert.match(refused(readNumbers(["1,234", "1.5", "2,5"])), /the other values disagree/);
  assert.match(refused(readNumbers(["500 MB", "1.5 GB"])), /other words or another unit/);
  assert.match(refused(readNumbers(["1 KB", "2 GB", "3 MB"])), /other words or another unit/);
  assert.match(refused(readNumbers(["5 minutes ago", "2 days ago"])), /other words or another unit/);
  // The whole text after the number counts, not only its first word.
  assert.match(refused(readNumbers(["$10 per month", "$100 per year", "$12 per month"])), /value 2 of 3 is written with other words or another unit/);
  assert.match(refused(readNumbers(["£800 per month", "£250 per week", "£900 per month"])), /value 2 of 3/);
  assert.match(refused(readNumbers(["$8.00 / kg", "$9.00 / lb", "$10.00 / kg"])), /value 2 of 3/);
  assert.match(refused(readNumbers(["Monthly $10", "Yearly $100", "Monthly $12"])), /value 2 of 3 has another qualifying word just before its amount than value 1/);
  assert.deepEqual(readNumbers(["$10 per month", "$12 per month", "$15 per month"]), { values: [10, 12, 15] });
  assert.match(refused(readNumbers(["$5.00 cr", "$3.00", "$4.00"])), /marks its amount as a credit or a debit/);
  assert.match(refused(readNumbers(["$5.00 Dr", "$3.00", "$4.00"])), /marks its amount as a credit or a debit/);
  assert.match(refused(readNumbers(["$8.00", "From $5.00", "$17.00"])), /value 2 of 3 has a qualifying word just before its amount where value 1 has none/);
  assert.match(refused(readNumbers(["$8.00", "Starting at $5.00", "$17.00"])), /value 2 of 3 has a qualifying word just before its amount where value 1 has none/);
  assert.match(refused(readNumbers(["From $8.00", "$5.00", "$17.00"])), /value 2 of 3 has no qualifying word just before its amount where value 1 has one/);
  assert.deepEqual(readNumbers(["Lamp $8.00", "Hinge $17.00", "Rug $42.00"]), { values: [8, 17, 42] }, "other names, one unit");
  assert.deepEqual(readNumbers(["From $8", "From $17", "From $42"]), { values: [8, 17, 42] }, "the same word before every value");
  assert.deepEqual(readNumbers(["1 star", "4 stars", "5 stars"]), { values: [1, 4, 5] });
  assert.deepEqual(readNumbers(["1.234", "2.345"], "de"), { values: [1234, 2345], settledBy: "language" });
  assert.deepEqual(readNumbers(["1.234", "2.345"], "en-GB"), { values: [1.234, 2.345], settledBy: "language" });
  assert.match(refused(readNumbers(["1.234", "2.345"], "fr")), /value 1 of 2 writes one mark that may group its digits or mark its decimals/, "a mark the language uses for neither");
  assert.match(refused(readNumbers(["1.234", "2.345"], "not a language!")), /nor a language the page declares/);

  const box = (top: number, left: number): Box => ({ top, left, bottom: top + 20, right: left + 50 });
  assert.equal(shownOutOfSequence([box(0, 0), box(30, 0), box(60, 0)], false), undefined, "a column, top to bottom");
  assert.equal(shownOutOfSequence([box(60, 0), box(30, 0), box(0, 0)], false), 0, "a column drawn bottom to top");
  assert.equal(shownOutOfSequence([box(0, 0), box(0, 60), box(30, 0), box(30, 60)], false), undefined, "rows of two, read across");
  assert.equal(shownOutOfSequence([box(0, 0), box(30, 0), box(0, 60), box(30, 60)], false), 1, "columns of two, read down");
  assert.equal(shownOutOfSequence([box(0, 60), box(0, 0)], true), undefined, "right to left");
  assert.equal(shownOutOfSequence([box(0, 0), box(0, 60)], true), 0, "left to right on a right-to-left page");
});

// A search in two letter cases where neither finds anything: both lists empty, and the counts agree.
const EMPTY = `<form role="search"><input type="search" aria-label="Search"></form>
  <h2>Results</h2><ul aria-label="Results"></ul><p>0 results found</p>
  <h2>Earlier</h2><ul aria-label="Earlier"><li>One</li><li>Two</li></ul>`;

test("two empty readings compared with each other are not evidence, however they were read, and the refusal is final", async () => {
  const observations = [
    { name: "lower", what: "results for the term in lower case", when: "first", unit: "plain" as const },
    { name: "lowerText", what: "the number of results the page states for the term in lower case", when: "first", unit: "plain" as const },
    { name: "upper", what: "results for the term in upper case", when: "second", unit: "plain" as const },
    { name: "earlier", what: "items before", when: "first", unit: "plain" as const },
  ];
  const results = { by: "role", role: "listitem", value: "", count: true, read: "text", within: { by: "role", role: "list", value: "Results" } };
  const stated = { by: "text", value: "results found", pattern: "(\\d+) results found" };
  const earlierList = { ...results, within: { by: "role", role: "list", value: "Earlier" } };
  const assertions: Assertion[] = [
    { id: "A1", description: "upper-case results equal lower-case results", kind: "number_equals", expected: { formula: "lower" }, requirementId: "R1", unit: "plain" },
    // The baseline read as a number the page states, not as a count.
    { id: "A2", description: "the stated number is the same", kind: "number_equals", expected: { formula: "lowerText" }, requirementId: "R1", unit: "plain" },
    // Anything is at least an empty baseline.
    { id: "A3", description: "at least as many", kind: "number_at_least", expected: { formula: "lower" }, requirementId: "R1", unit: "plain" },
    // The requirement itself says there are none: an expected 0 it states is compared.
    { id: "A4", description: "no results", kind: "number_equals", expected: { literal: 0 }, requirementId: "R1", unit: "plain" },
    // A baseline that is not empty is compared as before.
    { id: "A5", description: "the earlier list is as it was", kind: "number_equals", expected: { formula: "earlier" }, requirementId: "R1", unit: "plain" },
    { id: "A6", description: "the same, from the recorded observation", kind: "number_equals", expected: { formula: "lower" }, actual: { observation: "upper" }, requirementId: "R1", unit: "plain" },
  ];
  const { value, result } = await withPage(
    EMPTY,
    assertions,
    async (run) => {
      // Each reading follows a search, as in the run: the term, then the same term in capitals.
      const recorded = [
        await run("fill", { element: { by: "role", role: "searchbox", value: "Search" }, text: "lamp" }),
        await run("observe", { name: "lower", target: { source: "page", ...results } }),
        await run("observe", { name: "lowerText", target: { source: "page", ...stated } }),
        await run("observe", { name: "earlier", target: { source: "page", ...earlierList } }),
        await run("fill", { element: { by: "role", role: "searchbox", value: "Search" }, text: "LAMP" }),
        await run("observe", { name: "upper", target: { source: "page", ...results } }),
      ];
      return {
        recorded,
        a1: await check(run, "A1", results),
        // Refused as a count, then tried again by the number the page states: still not compared.
        a1again: await check(run, "A1", stated),
        a2: await check(run, "A2", stated),
        a3: await check(run, "A3", earlierList),
        a4: await check(run, "A4", results),
        a5: await check(run, "A5", earlierList),
        a6: await run("check", { assertionId: "A6" }),
      };
    },
    observations,
  );
  for (const r of value.recorded) assert.ok(r.ok, r.output);
  for (const [refused, reads] of [[value.a1, "0"], [value.a2, "0"], [value.a6, "0"]] as const) {
    assert.equal(refused.ok, false);
    assert.match(refused.output, new RegExp(`was not compared: it reads ${reads} and expects (lower|lowerText), which read 0\\. Two empty readings agree whatever the application does`));
  }
  assert.match(value.a1again.output, /A1 was refused earlier in this scenario: it would compare two empty readings, which is not evidence of the behaviour\. That refusal is final/);
  assert.match(value.a3.output, /A3 was not compared: it reads 2 and expects at least lower, which read 0\. Any reading is at least an empty baseline/);
  assert.match(value.a4.output, /Recorded A4: expected 0, actual 0 -> match/);
  assert.match(value.a5.output, /Recorded A5: expected 2, actual 2 -> match/);
  assert.deepEqual(
    result.steps.filter((s) => s.tool === "check").map((s) => [(s.input as { assertionId: string }).assertionId, s.failure ?? "ok"]),
    [["A1", "not-informative"], ["A1", "not-informative"], ["A2", "not-informative"], ["A3", "not-informative"], ["A4", "ok"], ["A5", "ok"], ["A6", "not-informative"]],
  );
  assert.equal(result.verdict, "unverified");
  assert.match(result.reason, /^Not checked: A1, A2, A3, A6\. A1, A2, A3, A6 would compare two empty readings, which is not evidence of the behaviour\./);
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
  assert.match(value.a1.output, /was not compared: it reads 0 and expects lower, which read 0/);
  assert.match(value.a2.output, /Recorded A2: expected 2, actual 2 -> match/);
  assert.deepEqual(
    result.steps.filter((s) => s.tool === "check").map((s) => s.failure ?? "ok"),
    ["not-informative", "ok"],
  );
  assert.equal(result.verdict, "unverified");
  assert.match(result.reason, /^Not checked: A1\. A1 would compare two empty readings/);
});

test("a secret in what was read is taken out of the evidence, whatever characters it holds", async () => {
  const secret = 'pa"ss\\w0rd';
  const assertions: Assertion[] = [{ id: "A1", description: "balance", kind: "number_equals", expected: { literal: 5 }, requirementId: "R1", unit: "plain" }];
  const { value, result, dir } = await withPage(`<p>Balance for ${secret}: 5</p>`, assertions, async (run, session) => {
    session.vault.maskFixtures({ buyer: { password: secret } });
    return check(run, "A1", { by: "text", value: "Balance", pattern: "(\\d+)$" });
  });
  assert.match(value.output, /Recorded A1: expected 5, actual 5 -> match/);
  const written = readFileSync(path.join(dir, "result.json"), "utf8");
  assert.ok(!written.includes(JSON.stringify(secret).slice(1, -1)), "not even as JSON writes it");
  assert.ok(!JSON.stringify(result.assertionResults[0]!.evidence).includes("pa\\\"ss"));
  assert.ok(!result.assertionResults[0]!.evidence!.raw!.includes(secret));
});

// Fields of one page: what may be shown and what may not.
const FORM = `<form role="search"><input type="search" aria-label="Search" placeholder="Search the catalogue"></form>
  <select aria-label="Sort by"><option>Newest</option><option>Price: low to high</option></select>
  <select aria-label="Size"><option>M</option><option>L</option></select>
  <label>Quantity <input type="number"></label>
  <label>Email <input type="text" name="contact"></label>
  <label>Full name <input type="text"></label>
  <label>Note <input type="text" autocomplete="shipping street-address"></label>
  <label>Secret word <input type="password"></label>
  <select aria-label="Country"><option>Ireland</option><option>Wales</option></select>
  <label>Topic <input type="text"></label>
  <label>Search customers <input type="search"></label>
  <label>Search by name <input type="search"></label>
  <label>Cardholder <input type="text"></label>
  <label>MM / YY <input type="text"></label>
  <select aria-label="Title"><option>Mr</option><option>Mrs</option></select>
  <div>Full name</div><input type="search" aria-label="Look up">
  <h2>Members</h2><input type="search" aria-label="Find">
  <input type="search" aria-label="Lookup" aria-describedby="hint"><p id="hint">Find a patient by their record</p>
  <fieldset><legend>Date of birth</legend><select aria-label="Day of the month"><option>1</option><option>14</option></select></fieldset>
  <fieldset><legend>Your account</legend><input type="search" aria-label="Filter"></fieldset>`;

const fill = (label: string, text: string): [string, Record<string, unknown>] => ["fill", { element: { by: "label", value: label }, text }];
const choose = (label: string, option: string): [string, Record<string, unknown>] => ["select", { element: { by: "label", value: label }, option }];

test("the value a step entered is marked to be shown only in a search, a choice of how to list, or a quantity, and only when it is nobody's details", async () => {
  const { result } = await withPage(FORM, [], async (run, session) => {
    session.vault.maskFixtures({ buyer: { password: "hunter2-very-secret" } });
    session.testData = testDataOf({ buyer: { name: "Test Abcde", password: "{{secret:buyer.password}}", note: "A made-up identity.", zip: 90210, subscribed: true } });
    assert.deepEqual(session.testData, ["Test Abcde", "90210", "true"], "numbers and flags of the test data are test data too");
    const steps: [string, Record<string, unknown>][] = [
      fill("Search", "Brass Lamp"),
      choose("Sort by", "Price: low to high"),
      choose("Size", "L"),
      fill("Quantity", "2"),
      fill("Email", "Lantern"),
      fill("Full name", "Grace Hopper"),
      fill("Note", "Plain words"),
      choose("Country", "Wales"),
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
      fill("Search customers", "Joan Example"),
      fill("Search by name", "Desk lamp"),
      fill("Cardholder", "Joan Example"),
      fill("MM / YY", "12/28"),
      choose("Title", "Mrs"),
      fill("Look up", "Brass hinge"),
      fill("Find", "Brass hinge"),
      fill("Lookup", "Brass hinge"),
      choose("Day of the month", "14"),
      fill("Filter", "Brass hinge"),
      fill("Search", "90210"),
      // A value shown earlier and entered hidden later is no longer shown where it was entered first.
      fill("Search", "Brass knob"),
      fill("Full name", "Brass knob"),
      // Last, as each ends what may be shown in the session: a password field filled, a credential used.
      fill("Secret word", "Plain words too"),
      fill("Search", "{{secret:buyer.password}}"),
    ];
    for (const [tool, input] of steps) await run(tool, input);
  });
  const marks = result.steps.map((s) => [s.tool === "select" ? (s.input as { option: string }).option : (s.input as { text: string }).text, s.shown === true]);
  assert.deepEqual(marks, [
    ["Brass Lamp", true],
    ["Price: low to high", true],
    ["L", true],
    ["2", true],
    ["Lantern", false],
    ["Grace Hopper", false],
    ["Plain words", false],
    ["Wales", false],
    ["hunter2-very-secret", false],
    ["Test Abcde", false],
    ["grace hopper", false],
    ["someone@example.test", false],
    ["+44 20 7946 0958", false],
    ["Bearer abcdefghijklmnop", false],
    // Not a search, a choice of how to list, or a quantity: hidden whatever it holds.
    ["Lamp shade", false],
    ["Desk", false],
    ["Lantern", false],
    // A search about people, by its label, its hint, its legend or the text beside it.
    ["Joan Example", false],
    ["Desk lamp", false],
    ["Joan Example", false],
    ["12/28", false],
    ["Mrs", false],
    ["Brass hinge", false],
    ["Brass hinge", false],
    ["Brass hinge", false],
    ["14", false],
    ["Brass hinge", false],
    ["90210", false],
    ["Brass knob", false],
    ["Brass knob", false],
    ["Plain words too", false],
    ["{{secret:buyer.password}}", false],
  ]);
  // Only steps that entered a value carry the mark, and the mark is the only addition: the default is hidden.
  assert.ok(result.steps.every((s) => s.shown === undefined || s.shown === true));
  assert.ok(result.steps.every((s) => s.ok || (s.input as { text?: string }).text === "Desk"), "every field but the missing one was found");
});

const replayed = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });

test("a value entered hidden in one scenario of a run is hidden in every later one, and taken off the run's earlier steps", async () => {
  const { baseUrl, server } = await serve(FORM);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-run-"));
  const hidden: string[] = [];
  const scenario = (id: string): Scenario => ({ id, title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [] });
  const finish = replayed("finish", { outcome: "completed", reason: "done" });
  try {
    const first = await runScenario({
      scenario: scenario("S1"),
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "S1"),
      hidden,
      mode: { kind: "replay", steps: [replayed("navigate", { path: "/" }), replayed("fill", { element: { by: "label", value: "Search" }, text: "Brass hinge" }), finish] },
    });
    const second = await runScenario({
      scenario: scenario("S2"),
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "S2"),
      hidden,
      mode: {
        kind: "replay",
        steps: [
          replayed("navigate", { path: "/" }),
          replayed("fill", { element: { by: "label", value: "Full name" }, text: "Brass hinge" }),
          replayed("fill", { element: { by: "label", value: "Search" }, text: "Brass hinge" }),
          finish,
        ],
      },
    });
    assert.equal(first.steps[1]!.shown, true, "shown in its own scenario, which ended before the value was hidden");
    assert.deepEqual(second.steps.map((s) => s.shown === true), [false, false, false, false]);
    assert.ok(hidden.includes("Brass hinge"));
    const written = () => (JSON.parse(readFileSync(path.join(dir, "S1", "result.json"), "utf8")) as ScenarioResult).steps[1]!.shown;
    assert.equal(written(), true, "S1's file was written before S2 hid the value");
    await forgetShownInRun([first, second], [path.join(dir, "S1"), path.join(dir, "S2")], hidden);
    assert.equal(first.steps[1]!.shown, undefined, "the run's report shows it nowhere");
    assert.equal(written(), undefined, "nor does S1's own result.json");
  } finally {
    server.close();
  }
});

test("in the live log a value that may be shown stays readable; every other value still reads {{typed}}", async () => {
  const { baseUrl, server } = await serve(FORM);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-live-"));
  const live = path.join(dir, "live");
  try {
    await runScenario({
      scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "scenario"),
      mode: {
        kind: "replay",
        steps: [
          replayed("navigate", { path: "/" }),
          replayed("fill", { element: { by: "label", value: "Search" }, text: "Brass Lamp", rationale: "Search for Brass Lamp." }),
          replayed("fill", { element: { by: "label", value: "Search customers" }, text: "Joan Example", rationale: "Look up Joan Example." }),
          replayed("fill", { element: { by: "label", value: "Full name" }, text: "Grace Hopper", rationale: "Enter Grace Hopper as the name." }),
          replayed("finish", { outcome: "completed", reason: "Searched for Brass Lamp as Grace Hopper." }),
        ],
      },
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(live), attempt: "first" },
    });
  } finally {
    server.close();
  }
  const written = readFileSync(path.join(live, "events.jsonl"), "utf8");
  const events = written
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const fills = events.filter((e) => e.tool === "fill");
  assert.deepEqual(
    fills.map((e) => [e.target, e.shown, e.value, e.rationale]),
    [
      ['label "Search"', true, "Brass Lamp", "Search for Brass Lamp."],
      ['label "Search customers"', undefined, undefined, "Look up {{typed}}."],
      ['label "Full name"', undefined, undefined, "Enter {{typed}} as the name."],
    ],
  );
  assert.equal(events.find((e) => e.tool === "finish")!.rationale, "Searched for Brass Lamp as {{typed}}.");
  assert.ok(!written.includes("Grace") && !written.includes("Joan"));
});

// The plan's side: the kinds need no expected value and read the page, and in every run the approved text must say
// which way the values run.
const SOURCES: SourceRecord[] = [
  {
    id: "T1",
    kind: "ticket-description",
    trust: "authoritative",
    origin: "ticket: description",
    basis: "test",
    text: "Sorting by amount shows the lowest first.\nThe list can be sorted by amount.\nSort by price: high-low.\nThe running total keeps increasing.\nPrices are shown from smallest to largest.\nResults are sorted by relevance, not lowest price first.\nNot by relevance, but lowest price first.",
    sha256: "",
  },
];
const requirement = (id: string, quote: string): AnalysisDraft["requirements"][number] => ({ id, text: quote, kind: "documented", sourceId: "T1", quote, relation: "none", relatedRequirementId: "" });
const ANALYSIS: AnalysisDraft = {
  featureSummary: "x",
  requirements: [
    requirement("R1", "Sorting by amount shows the lowest first."),
    requirement("R2", "The list can be sorted by amount."),
    requirement("R3", "Sort by price: high-low."),
    requirement("R4", "The running total keeps increasing."),
    requirement("R5", "Prices are shown from smallest to largest."),
    requirement("R6", "Results are sorted by relevance, not lowest price first."),
    requirement("R7", "Not by relevance, but lowest price first."),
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
      id: "S1", title: "Sorted", basis: "requirement", requirementIds: ["R1", "R2", "R3", "R4", "R5", "R6", "R7"], riskIds: [], intent: "Sort the list by amount and read it.", setup: "", fixtures: [],
      observations: [{ name: "before", what: "first amount", when: "before sorting", unit: "plain" }], status: "runnable", blockedReason: "", ambiguityIds: [],
      assertions: [
        drafted("A1", "numbers_ascending", "R1", { description: "amounts run lowest first" }),
        drafted("A2", "numbers_descending", "R1"),
        drafted("A3", "numbers_ascending", "R2"),
        drafted("A4", "numbers_ascending", "R1", { description: "amounts run lowest first", actualObservation: "before" }),
        drafted("A5", "numbers_descending", "R3", { description: "prices run highest first" }),
        drafted("A6", "numbers_ascending", "R4"),
        drafted("A7", "numbers_ascending", "R5", { description: "prices run smallest to largest" }),
        drafted("A8", "numbers_ascending", "R6"),
        drafted("A9", "numbers_ascending", "R7"),
      ],
    },
  ],
};

test("a plan's sequence checks need no expected value, are about the page, and keep only the direction the approved text states, in every run", () => {
  const { analysis } = attribute(ANALYSIS, SOURCES);
  const manifest = Manifest.parse({ baseUrl: "http://localhost:1" });
  for (const options of [{}, { quoted: true }]) {
    const validated = validatePlan(PLAN, analysis, manifest, 4, options);
    const kept = validated.plan.scenarios[0]!.scenario.assertions;
    assert.deepEqual(
      kept.map((a) => [a.id, a.kind, a.expected]),
      [["A1", "numbers_ascending", undefined], ["A5", "numbers_descending", undefined], ["A7", "numbers_ascending", undefined]],
    );
    const problems = validated.problems.join("\n");
    // The opposite direction, no direction, and "increasing" said of something else are all the plan's choice.
    assert.match(problems, /A2 checks that values run from the largest down, and the approved text it cites does not state that direction/);
    assert.match(problems, /A3 checks that values run from the smallest up, and the approved text it cites does not state that direction/);
    assert.match(problems, /A6 checks that values run from the smallest up, and the approved text it cites does not state that direction/);
    assert.match(problems, /A4 checks the sequence of values a page shows, which cannot be about a recorded observation/);
    // A direction said beside a negation anywhere in the same sentence is not stated, whichever clause the negation is in.
    assert.match(problems, /A8 checks that values run from the smallest up, and the approved text it cites names that direction beside a negation/);
    assert.match(problems, /A9 checks that values run from the smallest up, and the approved text it cites names that direction beside a negation/);
    assert.ok(validated.plan.clarifications.some((c) => /Which way should the values run: A8\?/.test(c.question)));
    assert.ok(validated.plan.clarifications.some((c) => /Which way should the values run: A3\?/.test(c.question)));
  }
});

// The second independent review: each case it found, on a small page of its own.
test("a table's footer is not one of its items, and an item with a struck-out or second value is refused", async () => {
  const rows = (cells: [string, string][]) => cells.map(([name, price]) => `<tr><td>${name}</td><td>${price}</td></tr>`).join("");
  const page = [
    `<table aria-label="Totals"><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody>${rows([["Lamp", "$30.00"], ["Rug", "$20.00"], ["Hinge", "$10.00"]])}</tbody><tfoot><tr><td>Total</td><td>$60.00</td></tr></tfoot></table>`,
    // The current price is bare text beside the earlier one, struck out: two prices in each item.
    `<ul aria-label="Deals">${[["90.00", "15.00"], ["40.00", "20.00"], ["70.00", "25.00"]].map(([was, now]) => `<li><span><del>$${was}</del> $${now}</span></li>`).join("")}</ul>`,
    plain("Struck", ["<s>$15.00</s>", "<s>$20.00</s>", "<s>$25.00</s>"]),
    plain("Lined", ["$15.00", "$20.00", "$25.00"].map((p) => `<span style="text-decoration: line-through">${p}</span>`)),
    `<table aria-label="Struck cells"><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody>${rows([["Lamp", "<strike>$15.00</strike>"], ["Rug", "<strike>$20.00</strike>"], ["Hinge", "<strike>$25.00</strike>"]])}</tbody></table>`,
    // Row numbers count the items; the prices beside them are what a sorting would be about.
    `<table aria-label="Numbered"><thead><tr><th>#</th><th>Price</th></tr></thead><tbody>${rows([["1", "$30.00"], ["2", "$5.00"], ["3", "$18.00"]])}</tbody></table>`,
    `<table aria-label="Counted down"><thead><tr><th>#</th><th>Price</th></tr></thead><tbody>${rows([["3", "$30.00"], ["2", "$5.00"], ["1", "$18.00"]])}</tbody></table>`,
    `<table aria-label="Sizes"><thead><tr><th>Size</th><th>Price</th></tr></thead><tbody>${rows([["7", "$30.00"], ["8", "$5.00"], ["9", "$18.00"]])}</tbody></table>`,
  ].join("");
  const ids = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10"];
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, ["A1", "A2", "A9"].includes(id) ? "numbers_descending" : "numbers_ascending")), async (run) => ({
    footerByColumn: await check(run, "A1", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Totals" } }),
    footerByValue: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "table", value: "Totals" } }),
    deals: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Deals") }),
    dealsLoosely: await check(run, "A4", { by: "matching", value: "\\$\\d+\\.\\d\\d", all: true, within: inList("Deals") }),
    struck: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Struck") }),
    lined: await check(run, "A6", { by: "matching", value: PRICE, all: true, within: inList("Lined") }),
    struckCells: await check(run, "A7", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Struck cells" } }),
    numbered: await check(run, "A8", { by: "cell", value: "#", all: true, within: { by: "role", role: "table", value: "Numbered" } }),
    countedDown: await check(run, "A9", { by: "cell", value: "#", all: true, within: { by: "role", role: "table", value: "Counted down" } }),
    sizes: await check(run, "A10", { by: "cell", value: "Size", all: true, within: { by: "role", role: "table", value: "Sizes" } }),
  }));
  assert.equal(observed(value.footerByColumn.output), "30, 20, 10");
  assert.equal(observed(value.footerByValue.output), "30, 20, 10");
  assert.match(value.deals.output, /item 1 of role list "Deals" shows its value struck through/);
  assert.match(value.dealsLoosely.output, /item 1 of role list "Deals" shows its value struck through/);
  assert.match(value.struck.output, /item 1 of role list "Struck" shows its value struck through/);
  assert.match(value.lined.output, /item 1 of role list "Lined" shows its value struck through/);
  assert.match(value.struckCells.output, /item 1 of role table "Struck cells" shows its value struck through/);
  assert.match(value.numbered.output, /A8 was not compared: the 3 values read run up in steps of one, which numbers the items rather than giving a value of each/);
  assert.match(value.countedDown.output, /A9 was not compared: the 3 values read run down in steps of one/);
  assert.match(value.sizes.output, /A10 was not compared: the 3 values read run up in steps of one/, "a run from any start numbers the items");
  const failures = failuresOf(result);
  assert.deepEqual(ids.filter((id) => failures[id] !== "ok"), ["A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10"]);
  assert.deepEqual(Object.keys(readOf(result)), ["A1", "A2"], "a refused reading records nothing");
  // The footer's total is not read into the column, so the column runs as the plan says.
  assert.deepEqual(result.assertionResults.map((r) => [r.assertionId, r.pass]), [["A1", true], ["A2", true]]);
  assert.equal(result.verdict, "unverified");
});

test("a sequence is read once its values hold still: a list redrawn in another sequence is read as it ends, one that never settles is not read", async () => {
  // The same three items are redrawn every 80 ms with other values, out of sequence, then settle sorted.
  const redraw = (label: string, settles: boolean) =>
    `${plain(label, ["$30.00", "$10.00", "$20.00"])}<script>(() => { const list = document.querySelector('[aria-label="${label}"]'); let i = 0; const timer = setInterval(() => { i += 1; const values = ${settles ? "i < 12" : "true"} ? [30 + i, 10, 20 + i] : [10, 20, 30]; list.innerHTML = values.map((v) => "<li>$" + v + ".00</li>").join(""); if (${settles ? "i >= 12" : "false"}) clearInterval(timer); }, 80); })();</script>`;
  const { value, result } = await withPage(redraw("Settling", true) + redraw("Restless", false), [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_ascending")], async (run) => ({
    settling: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Settling") }),
    restless: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Restless") }),
  }));
  assert.equal(observed(value.settling.output), "10, 20, 30");
  assert.match(value.restless.output, /Not read: the list items in role list "Restless" were still changing, or the page was still waiting for data, after 10 seconds/);
  assert.equal(failuresOf(result).A2, "refused");
});

// What may be shown once the browser has been given or has used a credential, and what the approved text says.
const PEOPLE_FORM = `<form role="search"><input type="search" aria-label="Search"></form>
  <label>Kunden suchen <input type="search"></label>
  <select aria-label="Filter"><option>All</option><option>Margaret Hamilton</option></select>
  <label>Topic <input type="text"></label>
  <select aria-label="Color"><option>Red</option><option>Blue</option></select>
  <select aria-label="Sort order"><option>Most recent</option><option>Price</option></select>
  <select aria-label="Department"><option>Lighting</option><option>Garden</option></select>
  <select aria-label="Flavor"><option>Vanilla</option><option>Lemon</option></select>
  <input type="search" aria-label="Search computers">
  <input type="search" aria-label="Search sweaters">
  <input type="search" aria-label="Search members">
  <input type="search" aria-label="Search by assignee">
  <select aria-label="Filter by user"><option>All</option><option>Pat Example</option></select>
  <label>Secret word <input type="password"></label>`;
const marksOf = (result: ScenarioResult) => result.steps.map((s) => [s.tool === "select" ? (s.input as { option: string }).option : (s.input as { text: string }).text, s.shown === true]);

test("outside a signed-in session a value is shown only in a listed kind of field and only when it does not look like anyone's details", async () => {
  const { result } = await withPage(PEOPLE_FORM, [], async (run) => {
    for (const [tool, input] of [
      fill("Search", "Margaret Hamilton"),
      fill("Kunden suchen", "Margaret Hamilton"),
      choose("Filter", "Margaret Hamilton"),
      choose("Color", "Blue"),
      choose("Sort order", "Price"),
      choose("Department", "Garden"),
      choose("Flavor", "Lemon"),
      fill("Search computers", "laptop stand"),
      fill("Search sweaters", "wool"),
      fill("Search members", "Pat Example"),
      fill("Search by assignee", "Pat Example"),
      choose("Filter by user", "Pat Example"),
      // What looks like a post code, an account or a card number, an e-mail address or a phone number, or a long run of digits.
      fill("Search", "SW1A 1AA"),
      fill("Search", "DE89 3704 0044 0532 0130 00"),
      fill("Search", "4111 1111 1111 1111"),
      fill("Search", "pat@example.test"),
      fill("Search", "+44 7700 900123"),
      fill("Search", "lamp 12345"),
    ] as [string, Record<string, unknown>][]) await run(tool, input);
  });
  assert.deepEqual(marksOf(result), [
    // A listed kind of field, with nothing that looks like anyone's details: the name of a person typed here is shown,
    // as on any page open to everyone.
    ["Margaret Hamilton", true],
    ["Margaret Hamilton", true],
    ["Margaret Hamilton", true],
    ["Blue", true],
    ["Price", true],
    ["Garden", true],
    ["Lemon", true],
    ["laptop stand", true],
    ["wool", true],
    // Words that name people keep a field hidden.
    ["Pat Example", false],
    ["Pat Example", false],
    ["Pat Example", false],
    ["SW1A 1AA", false],
    ["DE89 3704 0044 0532 0130 00", false],
    ["4111 1111 1111 1111", false],
    ["pat@example.test", false],
    ["+44 7700 900123", false],
    ["lamp 12345", false],
  ]);
});

test("once a password field is filled, nothing typed or chosen is shown, but what the approved text states", async () => {
  const live = mkdtempSync(path.join(tmpdir(), "rp-live-"));
  const { result } = await withPage(
    PEOPLE_FORM,
    [],
    async (run) => {
      for (const [tool, input] of [
        fill("Search", "Brass Lamp"),
        fill("Secret word", "made-up-pass"),
        fill("Search", "Margaret Hamilton"),
        fill("Kunden suchen", "Margaret Hamilton"),
        choose("Filter", "Margaret Hamilton"),
        choose("Color", "Blue"),
        // The approved text states these: the owner has seen them. Not a value that looks like someone's details.
        fill("Search", "Desk Lamp"),
        fill("Topic", "desk lamp"),
        fill("Search", "help@example.test"),
      ] as [string, Record<string, unknown>][]) await run(tool, input);
    },
    undefined,
    { approvedText: ["Searching for Desk Lamp, or writing to help@example.test, lists it."], live: { log: new LiveLog(live), attempt: "first" } },
  );
  assert.deepEqual(marksOf(result), [
    ["Brass Lamp", true],
    ["made-up-pass", false],
    ["Margaret Hamilton", false],
    ["Margaret Hamilton", false],
    ["Margaret Hamilton", false],
    ["Blue", false],
    ["Desk Lamp", true],
    ["desk lamp", true],
    ["help@example.test", false],
  ]);
  const written = readFileSync(path.join(live, "events.jsonl"), "utf8");
  assert.ok(!written.includes("Margaret") && !written.includes("made-up-pass") && !written.includes("Blue"), "the live log shows none of them");
  assert.ok(written.includes('"value":"Desk Lamp"'));
});

test("a session given a credential, or using one, shows nothing typed or chosen from then on", async () => {
  // An account the application ships with: its password is behind a placeholder from the first step.
  const given = await withPage(PEOPLE_FORM, [], async (run) => {
    await run(...fill("Search", "Brass Lamp"));
    await run(...choose("Color", "Blue"));
  }, undefined, { scenario: { fixtures: { who: "shopper" } }, manifest: { accounts: { shopper: { description: "A shopper", username: "pat", password: "pw-123456" } } } });
  assert.deepEqual(marksOf(given.result), [["Brass Lamp", false], ["Blue", false]]);
  // A step that uses a secret, whatever the field: what comes after it is hidden.
  const used = await withPage(PEOPLE_FORM, [], async (run, session) => {
    session.vault.maskFixtures({ api: { token: "tok-abcdefgh" } });
    await run(...fill("Search", "Brass Lamp"));
    await run(...fill("Topic", "{{secret:api.token}}"));
    await run(...fill("Search", "Brass hinge"));
  });
  assert.deepEqual(marksOf(used.result), [["Brass Lamp", true], ["{{secret:api.token}}", false], ["Brass hinge", false]]);
});

// ---- The third independent review: a reading that may be of the wrong value or the wrong row is no verdict ----------

/** An item laid out as a grid of cards shows it: a name, the value and, in some items, an earlier price on its own line. */
const card = (name: string, price: string, note?: string) => `<li><h2><a href="#">${name}</a></h2><p>${price}</p>${note ? `<p>${note}</p>` : ""}<form><button type="button">Add</button></form></li>`;
const LOOSE_PRICE = "\\$[\\d,]+(?:\\.\\d\\d)?";
const PAIRS = [["90.00", "15.00"], ["40.00", "20.00"], ["70.00", "25.00"]];

test("an item that shows a second amount of the value's kind is refused, unless that amount's own line introduces it as an earlier one", async () => {
  // Built the way a template renders "<li><span>{was}</span> ${now}</li>": the bare current price is two text nodes,
  // with a comment between them as server-rendered markup has.
  const split = `<ul aria-label="Split"></ul><ul aria-label="Split struck"></ul><script>
for (const [label, tag] of [["Split", "span"], ["Split struck", "del"]]) {
  const list = document.querySelector('[aria-label="' + label + '"]');
  for (const [was, now] of [[90, 10], [60, 20], [70, 30]]) {
    const li = document.createElement("li");
    const old = document.createElement(tag);
    old.append(document.createTextNode("$"), document.createTextNode(String(was)));
    li.append(old, document.createTextNode(" $"), document.createComment(""), document.createTextNode(String(now)));
    list.append(li);
  }
}
</script>`;
  const page = [
    split,
    plain("Bare", [10, 20, 30].map((v) => `<span>$${v + 50}</span> $${v}`)),
    plain("Now", PAIRS.map(([was, now]) => `<span>$${was}</span> <b>Now</b> $${now}`)),
    plain("Two lines", PAIRS.map(([was, now]) => `<p>$${was}</p><p>$${now}</p>`)),
    plain("Earlier first", PAIRS.map(([was, now]) => `<p>Was $${was}</p><p>$${now}</p>`)),
    `<ul aria-label="Cards">${card("Lamp", "$12.00")}${card("Rug", "$18.00", "Was $24.00")}${card("Hinge", "$30.00")}</ul>`,
    `<ul aria-label="Saving">${card("Lamp", "$12.00")}${card("Rug", "$18.00", "Save $6.00")}${card("Hinge", "$30.00")}</ul>`,
    // A word the list does not know introduces the earlier amount: it is a second amount like any other.
    `<ul aria-label="Other words">${card("Lamp", "$12.00")}${card("Rug", "$18.00", "Statt $24.00")}${card("Hinge", "$30.00")}</ul>`,
    plain("Earlier read", PAIRS.map(([was, now]) => `<p>$${now}</p><p>Was $${was}</p>`)),
  ].join("");
  const ids = Array.from({ length: 12 }, (_, i) => `A${i + 1}`);
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    split: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Split") }),
    splitLoosely: await check(run, "A2", { by: "matching", value: "\\$\\d+", all: true, within: inList("Split") }),
    splitStruck: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Split struck") }),
    bare: await check(run, "A4", { by: "matching", value: PRICE, all: true, within: inList("Bare") }),
    now: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Now") }),
    twoLines: await check(run, "A6", { by: "matching", value: PRICE, all: true, within: inList("Two lines") }),
    earlierFirst: await check(run, "A7", { by: "matching", value: LOOSE_PRICE, all: true, within: inList("Earlier first") }),
    cards: await check(run, "A8", { by: "matching", value: PRICE, all: true, within: inList("Cards") }),
    cardsLoosely: await check(run, "A9", { by: "matching", value: LOOSE_PRICE, all: true, within: inList("Cards") }),
    saving: await check(run, "A10", { by: "matching", value: PRICE, all: true, within: inList("Saving") }),
    otherWords: await check(run, "A11", { by: "matching", value: PRICE, all: true, within: inList("Other words") }),
    earlierRead: await check(run, "A12", { by: "text", value: "Was", pattern: "Was \\$([\\d.]+)", all: true, within: inList("Earlier read") }),
  }));
  // The value read and a second amount beside it, which nothing introduces as an earlier one: which one the item
  // states cannot be told.
  assert.match(value.split.output, /Not read: item 1 of role list "Split" shows a second amount of the kind read beside the value read, and nothing on its line introduces it as an earlier one/);
  assert.match(value.splitLoosely.output, /Not read: item 1 of role list "Split" shows a second amount of the kind read beside the value read/);
  assert.match(value.splitStruck.output, /item 1 of role list "Split struck" shows its value struck through/);
  assert.match(value.bare.output, /item 1 of role list "Bare" shows a second amount of the kind read beside the value read/);
  assert.match(value.now.output, /item 1 of role list "Now" shows a second amount of the kind read beside the value read/);
  assert.match(value.twoLines.output, /item 1 of role list "Two lines" holds 2 elements whose text the target matches/);
  assert.match(value.otherWords.output, /item 2 of role list "Other words" shows a second amount of the kind read beside the value read/);
  assert.match(value.earlierRead.output, /item 1 of role list "Earlier read" reads an amount its line introduces as an earlier one or a saving, not the amount the item states/);
  // An amount its own line introduces as an earlier one is not the value, and does not stand in its way.
  assert.equal(observed(value.earlierFirst.output), "15, 20, 25");
  assert.equal(observed(value.cards.output), "12, 18, 30");
  assert.equal(observed(value.cardsLoosely.output), "12, 18, 30");
  assert.equal(observed(value.saving.output), "12, 18, 30");
  assert.deepEqual(Object.keys(readOf(result)), ["A7", "A8", "A9", "A10"], "a refused reading records nothing");
  assert.ok(result.assertionResults.every((r) => r.pass), "each list read runs up, as the plan says");
  assert.ok(Object.entries(failuresOf(result)).every(([id, f]) => ["A7", "A8", "A9", "A10"].includes(id) || f === "refused" || f === "ok"));
});

test("the unit of a value runs from its number to the next separator, whatever element holds it", async () => {
  const page = [
    // The period of each price is in an element of its own beside it: the prices are not of one kind.
    `<ul aria-label="Periods"><li><span>$100</span><span>/year</span></li><li><span>$10</span><span>/month</span></li><li><span>$15</span><span>/month</span></li></ul>`,
    `<ul aria-label="Periods in a row">${[["100", "year"], ["10", "month"], ["15", "month"]].map(([v, u]) => `<li style="display:flex"><span>$${v}</span><span>/${u}</span></li>`).join("")}</ul>`,
    `<ul aria-label="Same period">${["10", "25", "60"].map((v) => `<li><span>$${v}</span><span>/month</span></li>`).join("")}</ul>`,
    // A note after a separator is not part of the unit.
    plain("Stock", ["$12.00 · In stock", "$18.00 · 2 left", "$30.00 · In stock"]),
    plain("Stock apart", ["<span>$12.00</span> · In stock", "<span>$18.00</span> · 2 left", "<span>$30.00</span> | In stock"]),
    // Search results that name each item before its price.
    plain("Results", ["<a href=\"#\">Lamp</a> — $12.00", "<a href=\"#\">Rug</a> — $18.00", "<a href=\"#\">Hinge</a> — $30.00"]),
    plain("Results apart", ["<a href=\"#\">Lamp</a> — <span>$12.00</span>", "<a href=\"#\">Rug</a> — <span>$18.00</span>", "<a href=\"#\">Hinge</a> — <span>$30.00</span>"]),
    // A range is not a separator: "$10 – $20" stays one text, and is refused.
    plain("Ranges", ["$5 – <span>$10</span>", "$10 – <span>$20</span>", "$20 – <span>$30</span>"]),
  ].join("");
  const ids = Array.from({ length: 8 }, (_, i) => `A${i + 1}`);
  const { value } = await withPage(page, ids.map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    periods: await check(run, "A1", { by: "matching", value: "^\\$\\d+$", all: true, within: inList("Periods") }),
    periodsInARow: await check(run, "A2", { by: "matching", value: "^\\$\\d+$", all: true, within: inList("Periods in a row") }),
    samePeriod: await check(run, "A3", { by: "matching", value: "^\\$\\d+$", all: true, within: inList("Same period") }),
    stock: await check(run, "A4", { by: "matching", value: LOOSE_PRICE, pattern: "\\$([\\d.]+)", all: true, within: inList("Stock") }),
    stockApart: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Stock apart") }),
    results: await check(run, "A6", { by: "matching", value: LOOSE_PRICE, all: true, within: inList("Results") }),
    resultsApart: await check(run, "A7", { by: "matching", value: PRICE, all: true, within: inList("Results apart") }),
    ranges: await check(run, "A8", { by: "matching", value: "^\\$\\d+$", all: true, within: inList("Ranges") }),
  }));
  assert.match(value.periods.output, /A1 was not compared: value 2 of 3 is written with other words or another unit around its number than value 1/);
  assert.match(value.periodsInARow.output, /A2 was not compared: value 2 of 3 is written with other words or another unit/);
  assert.equal(observed(value.samePeriod.output), "10, 25, 60");
  assert.equal(observed(value.stock.output), "12, 18, 30");
  assert.equal(observed(value.stockApart.output), "12, 18, 30");
  assert.equal(observed(value.results.output), "12, 18, 30");
  assert.equal(observed(value.resultsApart.output), "12, 18, 30");
  assert.match(value.ranges.output, /item 1 of role list "Ranges" shows a second amount of the kind read beside the value read/);
});

test("every row read is built like the others: a total, a heading or another group of rows is refused wherever it is found", async () => {
  const rows = (cells: string[][]) => cells.map((row) => `<tr>${row.map((c) => (c.startsWith("th:") ? `<th>${c.slice(3)}</th>` : `<td>${c}</td>`)).join("")}</tr>`).join("");
  const priced = (values: number[]) => values.map((v, i) => [`Item ${i + 1}`, `$${v}`]);
  const head = "<thead><tr><th>Name</th><th>Price</th></tr></thead>";
  const page = [
    // The head and the foot of a table are not its items, also where the items are named.
    `<table aria-label="Foot items"><tbody>${rows(priced([30, 20, 10]))}</tbody><tfoot><tr><td>Total</td><td>$60</td></tr></tfoot></table>`,
    `<table aria-label="Head and foot items">${head}<tbody>${rows(priced([30, 20, 10]))}</tbody><tfoot><tr><td>Total</td><td>$60</td></tr></tfoot></table>`,
    // A total inside the body: written with a heading cell, or as a row like the others that adds them up.
    `<table aria-label="Total heading">${head}<tbody>${rows([...priced([30, 20, 10]), ["th:Total", "$60"]])}</tbody></table>`,
    `<table aria-label="Total row">${head}<tbody>${rows([...priced([30, 20, 10]), ["Total", "$60"]])}</tbody></table>`,
    `<table aria-label="Total first">${head}<tbody>${rows([["Total", "$60"], ...priced([10, 20, 30])])}</tbody></table>`,
    `<table aria-label="Not a total">${head}<tbody>${rows(priced([30, 20, 10, 45]))}</tbody></table>`,
    // An ARIA grid with a footer row group.
    `<div role="grid" aria-label="Grid"><div role="rowgroup"><div role="row"><span role="columnheader">Name</span><span role="columnheader">Price</span></div></div><div role="rowgroup">${[30, 20, 10]
      .map((v, i) => `<div role="row"><span role="gridcell">Item ${i}</span><span role="gridcell">$${v}</span></div>`)
      .join("")}</div><div role="rowgroup"><div role="row"><span role="gridcell">Total</span><span role="gridcell">$60</span></div></div></div>`,
    // Groups of rows, each under a heading row: the first heading is the table's, the next is inside it.
    `<table aria-label="Groups">${head}<tbody><tr><th colspan="2">Lamps</th></tr>${rows(priced([10, 20, 30]))}<tr><th colspan="2">Rugs</th></tr>${rows(priced([5, 15]))}</tbody></table>`,
  ].join("");
  const ids = Array.from({ length: 8 }, (_, i) => `A${i + 1}`);
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, ["A5", "A8"].includes(id) ? "numbers_ascending" : "numbers_descending")), async (run) => ({
    footItems: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "table", value: "Foot items" }, items: { by: "role", role: "row", value: "" } }),
    headAndFootItems: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "table", value: "Head and foot items" }, items: { by: "role", role: "row", value: "" } }),
    totalHeading: await check(run, "A3", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Total heading" } }),
    totalRow: await check(run, "A4", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Total row" } }),
    totalFirst: await check(run, "A5", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Total first" } }),
    notATotal: await check(run, "A6", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Not a total" } }),
    grid: await check(run, "A7", { by: "matching", value: PRICE, all: true, within: { by: "role", role: "grid", value: "Grid" } }),
    groups: await check(run, "A8", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Groups" } }),
  }));
  assert.equal(observed(value.footItems.output), "30, 20, 10");
  assert.equal(observed(value.headAndFootItems.output), "30, 20, 10");
  assert.match(value.totalHeading.output, /Not read: item 4 of role table "Total heading" is not built like item 1: its cells are th, td where item 1's are td, td/);
  assert.match(value.totalRow.output, /A4 was not compared: the only value out of the direction, the last, is the sum of the others/);
  assert.match(value.totalFirst.output, /A5 was not compared: the only value out of the direction, the first, is the sum of the others/);
  // A last value that is not the sum of the others is read, but the direction breaks only there, where an item of
  // another kind may be set: an observation, never a failure.
  assert.equal(observed(value.notATotal.output), "30, 20, 10, 45");
  assert.equal(decision(value.notATotal.output), "observed");
  assert.deepEqual(observationsOf(result).A6!.unmet!.map((u) => u.safeguard), ["break-not-at-an-end"]);
  assert.match(value.grid.output, /Not read: item 4 of role grid "Grid" is not built like item 1: it lies in another group of rows/);
  assert.match(value.groups.output, /Not read: item 4 of role table "Groups" is a row of headings after the first row of values/);
  assert.deepEqual(Object.keys(readOf(result)), ["A1", "A2", "A6"]);
  assert.deepEqual(result.assertionResults.map((r) => [r.assertionId, r.pass]), [["A1", true], ["A2", true]]);
  assert.equal(result.verdict, "unverified");
});

test("values that count up or down in steps of one, from any start, number the items and are not a reading; the refusal is final", async () => {
  const rows = (cells: [string, string][]) => cells.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join("");
  const page = `<table aria-label="Second page"><thead><tr><th>#</th><th>Price</th></tr></thead><tbody>${rows([["11", "$5"], ["12", "$9"], ["13", "$12"]])}</tbody></table>`;
  const { value, result } = await withPage(page, [sequence("A1", "numbers_ascending")], async (run) => ({
    numbers: await check(run, "A1", { by: "cell", value: "#", all: true, within: { by: "role", role: "table", value: "Second page" } }),
    prices: await check(run, "A1", { by: "cell", value: "Price", all: true, within: { by: "role", role: "table", value: "Second page" } }),
  }));
  assert.match(value.numbers.output, /A1 was not compared: the 3 values read run up in steps of one, which numbers the items rather than giving a value of each/);
  // The same assertion pointed at the column beside, which runs the right way, is not read: the refusal is final.
  assert.match(value.prices.output, /Assertion A1 was refused at step 1: a sequence is read once/);
  assert.deepEqual(result.assertionResults, []);
  assert.equal(result.verdict, "unverified");
});

test("the evidence of a sequence keeps each number with its unit, and none of the rest of its item", async () => {
  const page = plain("Named", ["Margaret Hamilton — $12.00", "Grace Hopper — $18.00", "Ada Lovelace — $30.00"]);
  const { value, result, dir } = await withPage(page, [sequence("A1", "numbers_ascending")], async (run) => check(run, "A1", { by: "matching", value: LOOSE_PRICE, all: true, within: inList("Named") }));
  assert.equal(observed(value.output), "12, 18, 30");
  const evidence = result.assertionResults[0]!.evidence!;
  assert.equal(result.assertionResults[0]!.actual, "12, 18, 30", "the result names the numbers, and nothing else of the items");
  assert.deepEqual(evidence.sequence!.values, [
    { raw: "$12.00", value: 12 },
    { raw: "$18.00", value: 18 },
    { raw: "$30.00", value: 30 },
  ]);
  const written = readFileSync(path.join(dir, "result.json"), "utf8");
  for (const name of ["Margaret", "Grace", "Ada"]) assert.ok(!written.includes(name), `${name} is not in result.json`);
});

test("a check that reads a number the run holds as a secret records nothing, and numbers elsewhere stay numbers", async () => {
  const { value, result, dir } = await withPage(plain("Codes", ["1200", "4821", "5000"]), [sequence("A1", "numbers_ascending")], async (run, session) => {
    session.vault.maskFixtures({ k: { pin: "4821" } }, { k: ["pin"] });
    return check(run, "A1", { by: "matching", value: "^\\d+$", all: true, within: inList("Codes") });
  });
  assert.match(value.output, /A1 was not recorded: a value read is a secret the run holds, and a secret is never recorded/);
  assert.deepEqual(result.assertionResults, []);
  assert.equal(result.sequenceObservations, undefined);
  assert.equal(failuresOf(result).A1, "refused");
  assert.ok(!readFileSync(path.join(dir, "result.json"), "utf8").includes("4821"));
});

test("a session that signs in with any account the scenario is given, or with a new identity, shows nothing typed or chosen", async () => {
  // An account fixture whose credential is a PIN, under a name that is not a secret's.
  const pin = await withPage(PEOPLE_FORM, [], async (run) => {
    await run(...fill("Search", "Brass Lamp"));
  }, undefined, { scenario: { fixtures: { m: "member" } }, manifest: { fixtures: { member: { description: "A member who signs in with a PIN", path: "/api/member", account: true } } } });
  assert.deepEqual(marksOf(pin.result), [["Brass Lamp", false]]);
  // A made-up identity to sign up with.
  const made = await withPage(PEOPLE_FORM, [], async (run) => {
    await run(...fill("Search", "Brass Lamp"));
  }, undefined, { scenario: { fixtures: { me: "new-account" } }, manifest: { writes: "all", testAccounts: "sign-up" } });
  assert.deepEqual(marksOf(made.result), [["Brass Lamp", false]]);
  // A fixture that is not an account leaves the session as it was.
  const plainFixture = await withPage(PEOPLE_FORM, [], async (run) => {
    await run(...fill("Search", "Brass Lamp"));
  }, undefined, { scenario: { fixtures: { t: "topic" } }, manifest: { fixtures: { topic: { description: "A topic", path: "/api/topic" } } } });
  assert.deepEqual(marksOf(plainFixture.result), [["Brass Lamp", true]]);
});

test("signed in, or in a field about people, the approved text lets a value be shown only when it quotes it or the value has more than one word", async () => {
  const form = `<input type="search" aria-label="Search guests">${PEOPLE_FORM}`;
  const { result } = await withPage(
    form,
    [],
    async (run) => {
      // Signed out, in a field about people.
      await run(...fill("Search guests", "Price"));
      await run(...fill("Search guests", "Lamp"));
      await run(...fill("Search guests", "Brass Lamp"));
      await run(...fill("Secret word", "made-up-pass"));
      // Signed in.
      await run(...fill("Search", "Price"));
      await run(...fill("Search", "Will"));
      await run(...fill("Search", "Lamp"));
      await run(...fill("Search", "Brass Lamp"));
    },
    undefined,
    { approvedText: ['Guests can be listed by price; the list will show the newest first. Searching for "Lamp" or for Brass Lamp lists it.'] },
  );
  assert.deepEqual(marksOf(result), [
    ["Price", false],
    ["Lamp", true],
    ["Brass Lamp", true],
    ["made-up-pass", false],
    ["Price", false],
    ["Will", false],
    ["Lamp", true],
    ["Brass Lamp", true],
  ]);
});

test("a list of ways to sort is a choice of how to list, whatever its label says, and only a way to sort chosen there is shown", async () => {
  const form = `<select aria-label="Order by"><option>Newest</option><option>Price: low to high</option><option>Price: high to low</option></select>
    <select aria-label="Arrange by"><option>Relevance</option><option>Best selling</option><option>Pat Example</option></select>
    <select aria-label="Handled by"><option>Pat Example</option><option>Sam Example</option></select>`;
  const { result } = await withPage(form, [], async (run) => {
    await run(...choose("Order by", "Price: low to high"));
    await run(...choose("Arrange by", "Pat Example"));
    await run(...choose("Arrange by", "Best selling"));
    await run(...choose("Handled by", "Sam Example"));
  });
  assert.deepEqual(marksOf(result), [
    ["Price: low to high", true],
    ["Pat Example", false],
    ["Best selling", true],
    ["Sam Example", false],
  ]);
});

test("a direction the approved text states beside a negation anywhere in the same sentence is not stated: the plan asks", () => {
  const quotes = [
    "The default order must not be: lowest price first.",
    "Previously the list was sorted lowest price first; it is now sorted by rating.",
    "Remove the lowest price first ordering.",
    "Results never appear, as before, lowest price first.",
    "Formerly lowest price first.",
    "Stop showing the lowest price first.",
    "Lowest price first, except for featured items.",
    "The list is no longer shown lowest price first.",
    "Lowest price first.",
  ];
  const sources: SourceRecord[] = [{ id: "T1", kind: "ticket-description", trust: "authoritative", origin: "ticket: description", basis: "test", text: quotes.join("\n"), sha256: "" }];
  const analysis: AnalysisDraft = { featureSummary: "x", requirements: quotes.map((q, i) => requirement(`R${i + 1}`, q)), ambiguities: [], risks: [], supersessions: [], contradictions: [] };
  const plan: PlanDraft = {
    scenarios: [
      {
        id: "S1", title: "Sorted", basis: "requirement", requirementIds: quotes.map((_, i) => `R${i + 1}`), riskIds: [], intent: "x", setup: "", fixtures: [], observations: [], status: "runnable", blockedReason: "", ambiguityIds: [],
        assertions: quotes.map((_, i) => drafted(`A${i + 1}`, "numbers_ascending", `R${i + 1}`, i === 8 ? { description: "prices run lowest first" } : {})),
      },
    ],
  };
  const validated = validatePlan(plan, attribute(analysis, sources).analysis, Manifest.parse({ baseUrl: "http://localhost:1" }), 4, { quoted: true });
  assert.deepEqual(validated.plan.scenarios[0]!.scenario.assertions.map((a) => a.id), ["A9"]);
  for (let i = 1; i <= 8; i++) assert.ok(validated.plan.clarifications.some((c) => c.question.startsWith(`Which way should the values run: A${i}?`)), `A${i} is asked about`);
});

// ---- Over-refusal: 30 ordinary lists and tables a reading should read, and 11 it must refuse or read rightly ---------

/** A table with a head, a body and, if given, a foot. */
const tableOf = (name: string, head: string[], body: string[][], foot = "") =>
  `<table aria-label="${name}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>${foot}</table>`;
const inTable = (name: string) => ({ by: "role", role: "table", value: name });
/**
 * One list or table: the page around it, how a check finds its values, and what it should come to. `reads` is what an
 * ordinary one reads; `refused`, where an ordinary one is refused all the same, says why (a known over-refusal). A
 * probe has neither: it is refused, or reads `right` where it gives a value it can read rightly.
 */
type Shape = { name: string; html: (name: string) => string; target: (name: string) => Record<string, unknown>; reads?: string; refused?: RegExp; right?: string; descending?: true };
const PLANS = [["10", "120"], ["25", "300"], ["60", "720"]];
const ORDINARY: Shape[] = [
  // The shapes the tests above read.
  { name: "Running up", html: (n) => list(n, ["$8.00", "<span>$</span>17.25", "$42.10", "$1,105.00"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "8, 17.25, 42.1, 1105" },
  { name: "Out of step", html: (n) => list(n, ["$8.00", "$96.40", "$17.25", "$42.10"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "8, 96.4, 17.25, 42.1" },
  { name: "Settled", html: (n) => list(n, ["$8.00", "$17.25", "$42.10"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "8, 17.25, 42.1" },
  {
    name: "Rated",
    html: (n) => `<table aria-label="${n}"><tr><th>Name</th><th>Rating</th></tr><tr><td>One</td><td>Rated 4.5 of five</td></tr><tr><td>Two</td><td>Rated 4.5 of five</td></tr><tr><td>Three</td><td>Rated 3 of five</td></tr></table>`,
    target: (n) => ({ by: "text", value: "Rated", pattern: "Rated (\\S+) of", within: inTable(n) }),
    reads: "4.5, 4.5, 3",
  },
  { name: "Prices", html: (n) => tableOf(n, ["Name", "Price"], [["Lamp", "$30.00"], ["Rug", "$12.00"], ["Hinge", "$9.50"]]), target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }), reads: "30, 12, 9.5" },
  {
    name: "Weights",
    html: (n) => `<section aria-label="${n}"><article><h3>A</h3><p>2 kg</p></article><article><h3>B</h3><p>5 kg</p></article><article><h3>C</h3><p>11 kg</p></article></section>`,
    target: (n) => ({ by: "matching", value: "^\\d+ kg$", within: { by: "role", role: "region", value: n }, items: { by: "role", role: "article", value: "" } }),
    reads: "2, 5, 11",
  },
  { name: "Right to left", html: (n) => plain(n, ["2", "5", "9"], 'dir="rtl" style="display:flex;gap:8px;list-style:none"'), target: (n) => ({ by: "matching", value: "^\\d+$", within: inList(n) }), reads: "2, 5, 9" },
  { name: "Grid", html: (n) => plain(n, ["2", "5", "9", "14"], 'style="display:grid;grid-template-columns:1fr 1fr;list-style:none"'), target: (n) => ({ by: "matching", value: "^\\d+$", within: inList(n) }), reads: "2, 5, 9, 14" },
  { name: "Main", html: (n) => plain(n, ["$30.00", "$12.00", "$8.00"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "30, 12, 8" },
  { name: "Long", html: (n) => plain(n, ["$1,299", "$2,000", "$3,500"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "1299, 2000, 3500" },
  {
    name: "Doubled",
    html: (n) => plain(n, ["$8.00", "$12.00", "$30.00"].map((p) => `<span>${p}</span><span style="position:absolute;left:-9999px">${p}</span>`)),
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
    reads: "8, 12, 30",
  },
  { name: "German", html: (n) => plain(n, ["1.234", "2.345", "3.456"], 'lang="de"'), target: (n) => ({ by: "matching", value: "^\\d+(?:[.,]\\d+)?$", within: inList(n) }), reads: "1234, 2345, 3456" },
  {
    name: "Totals",
    html: (n) => tableOf(n, ["Name", "Price"], [["Lamp", "$30.00"], ["Rug", "$20.00"], ["Hinge", "$10.00"]], "<tfoot><tr><td>Total</td><td>$60.00</td></tr></tfoot>"),
    target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }),
    reads: "30, 20, 10",
  },
  { name: "Numbered", html: (n) => tableOf(n, ["#", "Price"], [["1", "$30.00"], ["2", "$5.00"], ["3", "$18.00"]]), target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }), reads: "30, 5, 18" },
  { name: "Plain prices", html: (n) => plain(n, ["$10.00", "$20.00", "$30.00"]), target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "10, 20, 30" },
  // The list and table shapes of the test sites, as their pages show them.
  { name: "Cards, one earlier price", html: (n) => `<ul aria-label="${n}">${card("Lamp", "$12.00")}${card("Rug", "$18.00", "Was $24.00")}${card("Hinge", "$30.00")}</ul>`, target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "12, 18, 30" },
  {
    name: "Cards, one earlier price, loosely",
    html: (n) => `<ul aria-label="${n}">${card("Lamp", "$12.00")}${card("Rug", "$18.00", "Was $24.00")}${card("Hinge", "$30.00")}</ul>`,
    target: (n) => ({ by: "matching", value: LOOSE_PRICE, within: inList(n) }),
    reads: "12, 18, 30",
  },
  { name: "Search results", html: (n) => `<ul aria-label="${n}">${card("Lamp", "$12.00")}${card("Rug", "$18.00")}${card("Hinge", "$30.00")}</ul>`, target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }), reads: "12, 18, 30" },
  ...["Price", "Points"].map((column): Shape => ({
    name: `Rewards, ${column}`,
    html: (n) => tableOf(n, ["Name", "Price", "Points"], [["Lamp", "$12.00", "120"], ["Rug", "$18.00", "180"], ["Hinge", "$30.00", "300"]]),
    target: (n) => ({ by: "cell", value: column, within: inTable(n) }),
    reads: column === "Price" ? "12, 18, 30" : "120, 180, 300",
  })),
  {
    name: "History",
    html: (n) => tableOf(n, ["Number", "Total", "Status"], [["#1003", "$45.00", "Paid"], ["#1002", "$30.00", "Paid"], ["#1001", "$12.50", "Sent"]]),
    target: (n) => ({ by: "cell", value: "Total", within: inTable(n) }),
    reads: "45, 30, 12.5",
  },
  {
    name: "Basket",
    html: (n) =>
      tableOf(n, ["Name", "Price", "Quantity", "Line total"], [["Lamp", "$12.00", "2", "$24.00"], ["Rug", "$18.00", "1", "$18.00"], ["Hinge", "$30.00", "1", "$30.00"]].map(([a, b, q, d]) => [a!, b!, `<input type="number" aria-label="Quantity" value="${q}">`, d!])),
    target: (n) => ({ by: "cell", value: "Line total", within: inTable(n) }),
    reads: "24, 18, 30",
  },
  {
    name: "Days",
    html: (n) => tableOf(n, ["Person", "From", "Days"], [["A. B.", "2026-01-05", "2"], ["C. D.", "2026-02-01", "5"], ["E. F.", "2026-03-10", "9"]]),
    target: (n) => ({ by: "cell", value: "Days", within: inTable(n) }),
    reads: "2, 5, 9",
  },
  // Ordinary shapes of commercial pages.
  {
    name: "Ratings and reviews",
    html: (n) => `<ul aria-label="${n}">${[["12.00", "4.5", "120"], ["18.00", "3.9", "8"], ["30.00", "4.8", "1,204"]].map(([p, r, c]) => `<li><h3>Item</h3><p>$${p}</p><p>${r} stars (${c} reviews)</p></li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
    reads: "12, 18, 30",
  },
  {
    name: "Delivery threshold",
    html: (n) => `<ul aria-label="${n}">${["12.00", "18.00", "30.00"].map((p, i) => `<li><h3>Item</h3><p>$${p}</p>${i === 1 ? "<p>Free delivery over $50</p>" : ""}</li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
    // A known over-refusal: a second amount of the kind read that no word of the list introduces as an earlier one.
    refused: /item 2 of role list "Delivery threshold" shows a second amount of the kind read beside the value read/,
  },
  {
    name: "A saving",
    html: (n) => `<ul aria-label="${n}">${["12.00", "18.00", "30.00"].map((p, i) => `<li><h3>Item</h3><p>$${p}</p>${i === 1 ? "<p>Save $6.00</p>" : ""}</li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
    reads: "12, 18, 30",
  },
  {
    name: "Yearly billing",
    html: (n) => `<section aria-label="${n}">${PLANS.map(([m, y]) => `<article><h3>Plan</h3><p><span>$${m}</span><span>/month</span></p><p>Billed $${y} yearly</p></article>`).join("")}</section>`,
    target: (n) => ({ by: "matching", value: "^\\$\\d+$", within: { by: "role", role: "region", value: n }, items: { by: "role", role: "article", value: "" } }),
    // A known over-refusal, as above.
    refused: /item 1 of role region "Yearly billing" shows a second amount of the kind read beside the value read/,
  },
  {
    name: "Plans",
    html: (n) => tableOf(n, ["Plan", "Price", "Seats"], [["Basic", "$10 / month", "1"], ["Team", "$25 / month", "5"], ["Business", "$60 / month", "20"]]),
    target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }),
    reads: "10, 25, 60",
  },
  {
    name: "Name then price",
    html: (n) => plain(n, ["<a href=\"#\">Lamp</a> &mdash; $12.00", "<a href=\"#\">Rug</a> &mdash; $18.00", "<a href=\"#\">Hinge</a> &mdash; $30.00"]),
    target: (n) => ({ by: "matching", value: LOOSE_PRICE, within: inList(n) }),
    reads: "12, 18, 30",
  },
  {
    name: "Price then stock",
    html: (n) => plain(n, ["$12.00 &middot; In stock", "$18.00 &middot; 2 left", "$30.00 &middot; In stock"]),
    target: (n) => ({ by: "matching", value: LOOSE_PRICE, within: inList(n) }),
    reads: "12, 18, 30",
  },
];
const PROBES: Shape[] = [
  {
    name: "Split bare price",
    html: (n) => `<ul aria-label="${n}">${[["90", "10"], ["60", "20"], ["70", "30"]].map(([w, c]) => `<li><span>$${w}</span> $<!-- -->${c}</li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: "\\$\\d+", within: inList(n) }),
    right: "10, 20, 30",
  },
  {
    name: "Struck, bare after",
    html: (n) => `<ul aria-label="${n}">${PAIRS.map(([w, c]) => `<li><span><del>$${w}</del> $${c}</span></li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: "\\$\\d+\\.\\d\\d", within: inList(n) }),
    right: "15, 20, 25",
  },
  {
    name: "Foot through items",
    html: (n) => `<table aria-label="${n}"><tbody>${[["Lamp", "$30.00"], ["Rug", "$20.00"], ["Hinge", "$10.00"]].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join("")}</tbody><tfoot><tr><td>Total</td><td>$60.00</td></tr></tfoot></table>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inTable(n), items: { by: "role", role: "row", value: "" } }),
    right: "30, 20, 10",
    descending: true,
  },
  {
    name: "Total with a heading cell",
    html: (n) => tableOf(n, ["Name", "Price"], [["Lamp", "$30.00"], ["Rug", "$20.00"], ["Hinge", "$10.00"]]).replace("</tbody>", "<tr><th>Total</th><td>$60.00</td></tr></tbody>"),
    target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }),
    right: "30, 20, 10",
    descending: true,
  },
  {
    name: "Total in the body",
    html: (n) => tableOf(n, ["Name", "Price"], [["Lamp", "$30.00"], ["Rug", "$20.00"], ["Hinge", "$10.00"], ["Total", "$60.00"]]),
    target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }),
    right: "30, 20, 10",
    descending: true,
  },
  {
    name: "Heading between groups",
    html: (n) => tableOf(n, ["Name", "Price"], [["Lamp", "$5.00"], ["Rug", "$9.00"], ["Hinge", "$2.00"], ["Nail", "$4.00"]]).replace("<tr><td>Hinge", '<tr><th colspan="2">Group B</th></tr><tr><td>Hinge'),
    target: (n) => ({ by: "cell", value: "Price", within: inTable(n) }),
  },
  {
    name: "Unit beside",
    html: (n) => `<ul aria-label="${n}">${[["100", "year"], ["10", "month"], ["50", "year"]].map(([v, u]) => `<li><span>$${v}</span><span>/${u}</span></li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: "^\\$\\d+$", within: inList(n) }),
  },
  {
    name: "Earlier, then now",
    html: (n) => `<ul aria-label="${n}">${PAIRS.map(([w, c]) => `<li><span>$${w}</span> <b>Now</b> $${c}</li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
    right: "15, 20, 25",
  },
  {
    name: "Two bare amounts",
    html: (n) => `<ul aria-label="${n}">${PAIRS.map(([w, c]) => `<li><p>$${w}</p><p>$${c}</p></li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: PRICE, within: inList(n) }),
  },
  {
    name: "Was first, loosely",
    html: (n) => `<ul aria-label="${n}">${PAIRS.map(([w, c]) => `<li><p>Was $${w}</p><p>$${c}</p></li>`).join("")}</ul>`,
    target: (n) => ({ by: "matching", value: LOOSE_PRICE, within: inList(n) }),
    right: "15, 20, 25",
  },
  { name: "Counting from 11", html: (n) => plain(n, ["11", "12", "13"]), target: (n) => ({ by: "matching", value: "^\\d+$", within: inList(n) }) },
];

test("of 30 ordinary lists and tables all but the 2 known over-refusals read; of 11 that could mislead, none reads wrongly", async (t) => {
  const shapes = [...ORDINARY, ...PROBES];
  const id = (i: number) => `A${i + 1}`;
  // The page declares its language, as an ordinary one does.
  const page = `<div lang="en">${shapes.map((s) => s.html(s.name)).join("")}</div>`;
  const { value } = await withPage(
    page,
    shapes.map((s, i) => sequence(id(i), s.descending ? "numbers_descending" : "numbers_ascending")),
    async (run) => {
      const outputs: string[] = [];
      for (const [i, s] of shapes.entries()) outputs.push((await check(run, id(i), { ...s.target(s.name), all: true })).output);
      return outputs;
    },
  );
  // What each check read and recorded as an observation, or undefined where its reading was refused.
  const read = observed;
  const ordinary = ORDINARY.map((s, i) => ({ s, output: value[i]! }));
  const probes = PROBES.map((s, i) => ({ s, output: value[ORDINARY.length + i]! }));
  for (const { s, output } of ordinary) {
    if (s.reads) assert.equal(read(output), s.reads, `${s.name}: ${output}`);
    else assert.match(output, s.refused!, s.name);
  }
  for (const { s, output } of probes) {
    const values = read(output);
    assert.ok(values === undefined || values === s.right, `${s.name} read ${values}: ${output}`);
  }
  const refusedOrdinary = ordinary.filter((o) => read(o.output) === undefined).map((o) => o.s.name);
  const readProbes = probes.filter((p) => read(p.output) !== undefined).map((p) => `${p.s.name} (${read(p.output)})`);
  t.diagnostic(`ordinary: ${ordinary.length - refusedOrdinary.length} of ${ordinary.length} read; refused: ${refusedOrdinary.join("; ")}`);
  t.diagnostic(`probes: ${probes.length - readProbes.length} of ${probes.length} refused; read rightly: ${readProbes.join("; ") || "none"}; read wrongly: none`);
  assert.deepEqual(refusedOrdinary, ["Delivery threshold", "Yearly billing"]);
});

// ---- The fourth review: what a refusal says, one reading per assertion, the direction's sentence, a settled list ----

test("a refusal of a sequence names positions, counts and kinds, never what the page shows, in a signed-in session", async () => {
  const PERSON = ["jane.doe@example.com", "07700 900123"];
  const page = [
    plain("Customers", ["jane.doe@example.com, 07700 900123: 12 orders", "Bob Smith, 07700 900456: no orders", "Amy Lee, 07700 900789: 30 orders"].map((t) => `<span>${t}</span>`)),
    plain("Two spans", ["<span>jane.doe@example.com 12</span><span>07700 900123 5</span>", "<span>a 13</span><span>b 6</span>", "<span>c 14</span><span>d 7</span>"]),
    tableOf("Headed", ["jane.doe@example.com", "07700 900123"], [["1", "2"], ["3", "4"], ["5", "6"]]),
    plain("Spent", ["jane.doe@example.com 07700 900123 <span>$12.00</span> refund $3.00", "<span>$14.00</span>", "<span>$16.00</span>"]),
  ].join("");
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-person-"));
  const live = path.join(dir, "live");
  const ids = ["A1", "A2", "A3", "A4", "A5"];
  const { value, result, dir: scenarioDir } = await withPage(
    page,
    ids.map((id) => sequence(id, "numbers_ascending")),
    async (run, session) => ({
      credentialed: session.credentialed === true,
      outputs: [
        await check(run, "A1", { by: "text", value: "orders", all: true, within: inList("Customers") }),
        await check(run, "A2", { by: "matching", value: "\\d$", all: true, within: inList("Two spans") }),
        await check(run, "A3", { by: "cell", value: "Orders", all: true, within: inTable("Headed") }),
        await check(run, "A4", { by: "text", value: "orders", pattern: "(\\d+) items", all: true, within: inList("Customers") }),
        await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Spent") }),
      ].map((r) => r.output),
    }),
    undefined,
    {
      scenario: { fixtures: { admin: "admin" } },
      manifest: { accounts: { admin: { description: "An admin", username: "admin", password: "s3cret-pass-1" } } },
      live: { log: new LiveLog(live), attempt: "first" },
    },
  );
  assert.ok(value.credentialed, "the session holds a credential");
  const [numbers, spans, headed, fits, second] = value.outputs as [string, string, string, string, string];
  assert.match(numbers, /A1 was not compared: value 1 of 3 states 3 numbers\./);
  assert.match(spans, /Not read: item 1 of role list "Two spans" holds 2 elements whose text the target matches\./);
  assert.match(headed, /Not read: in role table "Headed", none of the table's 2 columns are headed as by="cell" names/);
  assert.match(fits, /Not read: the pattern \(\\d\+\) items fits nowhere in item 1 of role list "Customers"\./);
  assert.match(second, /Not read: item 1 of role list "Spent" shows a second amount of the kind read beside the value read/);
  const events = readFileSync(path.join(live, "events.jsonl"), "utf8");
  const written = readFileSync(path.join(scenarioDir, "result.json"), "utf8");
  for (const shown of [...value.outputs, events, written, result.reason]) {
    for (const part of [...PERSON, "07700", "900123", "$3.00", "$12.00"]) assert.ok(!shown.includes(part), `${part} is not quoted: ${shown.slice(0, 200)}`);
  }
});

test("a sequence assertion is read from one list: once its reading is refused, no other list is read for it", async () => {
  const cardOf = (price: string, extra = "") => `<li><h3>Item</h3><p>${price}</p>${extra}</li>`;
  const page = `<h2>Results</h2><ul aria-label="Results">${cardOf("$30.00", "<p>or 4 payments of $7.50</p>")}${cardOf("$12.00", "<p>or 4 payments of $3.00</p>")}${cardOf("$18.00", "<p>or 4 payments of $4.50</p>")}</ul>
  <h2>Top picks</h2><ul aria-label="Top picks">${cardOf("$5.00")}${cardOf("$9.00")}${cardOf("$14.00")}</ul>`;
  const { value, result } = await withPage(page, ["A1", "A2", "A3"].map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    results: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Results") }),
    swapped: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Top picks") }),
    // A call in a form the tool does not take, or a list the page does not have, reads nothing: the call may be made again.
    noWithin: await check(run, "A2", { by: "matching", value: PRICE, all: true }),
    afterForm: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Top picks") }),
    missing: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Bestsellers") }),
    afterMissing: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Top picks") }),
  }));
  assert.match(value.results.output, /Not read: item 1 of role list "Results" shows a second amount of the kind read/);
  assert.match(value.swapped.output, /Assertion A1 was refused at step 1: a sequence is read once, from the list the check was first pointed at, and a refusal of that reading is final\. The assertion is not compared again in this scenario, by any target/);
  assert.match(value.noWithin.output, /give "within"/);
  assert.equal(observed(value.afterForm.output), "5, 9, 14");
  assert.match(value.missing.output, /found 0/);
  assert.equal(observed(value.afterMissing.output), "5, 9, 14");
  assert.deepEqual(Object.keys(readOf(result)), ["A2", "A3"]);
  assert.ok(result.assertionResults.every((r) => r.pass));
  assert.deepEqual(
    result.steps.map((s) => s.failure ?? "ok"),
    ["refused", "refused", "form", "ok", "not-found", "ok"],
  );
  assert.equal(result.verdict, "unverified", "A1 has no result, so the scenario does not pass");
  // A1 was refused, not observed: another attempt might read it, so the scenario is escalated as before.
  assert.match(needsEscalation(result, undefined, ["A1", "A2", "A3"].map((id) => sequence(id, "numbers_ascending")))!, /without completing its comparisons/);
});

/** A list sorted by a control: the page waits 400 ms after the choice, asks for the sorted list, and draws it. */
const SORTABLE = `<label for="sort">Sort by</label> <select id="sort"><option>Featured</option><option>Price: low to high</option></select>
<ul aria-label="Sorted">${[["Lamp", 30], ["Rug", 12], ["Hinge", 18], ["Nail", 5]].map(([n, p]) => `<li><h3>${n}</h3><p>$${p}.00</p></li>`).join("")}</ul>
<script>
document.getElementById("sort").addEventListener("change", async () => {
  await new Promise((r) => setTimeout(r, 400));
  const items = await (await fetch("/sorted")).json();
  document.querySelector('[aria-label="Sorted"]').innerHTML = items.map(([n, p]) => "<li><h3>" + n + "</h3><p>$" + p + ".00</p></li>").join("");
});
</script>`;

test("a list sorted a moment after the step that sorts it is read once sorted, after a pause and an answer", async () => {
  const { value, result } = await withPage(SORTABLE, [sequence("A1", "numbers_ascending")], async (run) => {
    const selected = await run("select", { element: { by: "label", value: "Sort by" }, option: "Price: low to high" });
    const began = Date.now();
    const checked = await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Sorted") });
    return { selected, checked, took: Date.now() - began };
  });
  assert.ok(value.selected.ok, value.selected.output);
  assert.equal(observed(value.checked.output), "5, 12, 18, 30");
  assert.ok(value.took >= 1_500, "the list is read only once it has stayed the same for a while");
  assert.equal(decision(value.checked.output), "match");
  assert.equal(result.verdict, "passed", "read once sorted, whole, and decided by code");
});

test("a list is not read where the step before the reading did not complete", async () => {
  const { value, result } = await withPage(SORTABLE, ["A1", "A2"].map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    failed: await run("select", { element: { by: "label", value: "Sort by" }, option: "Price: high to low" }),
    afterFailed: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Sorted") }),
    selected: await run("select", { element: { by: "label", value: "Sort by" }, option: "Price: low to high" }),
    afterSelected: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Sorted") }),
  }));
  assert.equal(value.failed.ok, false);
  assert.match(value.afterFailed.output, /Not read: the step before the reading did not complete \(step 1, select\), so the list may not show the state the check is about\. Nothing was read\./);
  assert.equal(observed(value.afterSelected.output), "5, 12, 18, 30");
  assert.deepEqual(Object.keys(readOf(result)), ["A2"], "nothing was read for A1");
  assert.deepEqual(result.assertionResults.map((r) => r.assertionId), ["A2"]);
  assert.equal(result.verdict, "unverified");
});

test("a regular expression of the executor's runs with a time limit and a length limit, so it cannot hang the run", async () => {
  const long = `$${"1".repeat(32)}x`;
  const { value, result } = await withPage(plain("Codes", [long, long, long]), ["A1", "A2", "A3"].map((id) => sequence(id, "numbers_ascending")), async (run) => {
    const began = Date.now();
    const slow = await check(run, "A1", { by: "matching", value: "^(\\$?\\d+)+$", all: true, within: inList("Codes") });
    const slowPattern = await check(run, "A2", { by: "matching", value: "x$", pattern: "^(\\$?\\d+)+$", all: true, within: inList("Codes") });
    const took = Date.now() - began;
    const tooLong = await check(run, "A3", { by: "matching", value: `^${"a?".repeat(100)}$`, all: true, within: inList("Codes") });
    return { slow, slowPattern, took, tooLong };
  });
  assert.match(value.slow.output, /A regular expression of this target took longer than 1 second to run over the items' text and was stopped\. Write a simpler one/);
  assert.match(value.slowPattern.output, /took longer than 1 second to run over the items' text and was stopped/);
  assert.ok(value.took < 20_000, `both were stopped (${value.took} ms)`);
  assert.match(value.tooLong.output, /by=matching needs a regular expression of at most 200 characters in value/);
  assert.deepEqual(result.steps.map((s) => s.failure ?? "ok"), ["form", "form", "form"]);
  assert.deepEqual(result.assertionResults, []);
});

test("the shown mark comes off the files of replays and escalated runs the run does not hold", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-seq-replays-"));
  const step: Step = { tool: "fill", input: { element: { by: "label", value: "Search" }, text: "Brass hinge" }, ok: true, summary: "Filled", shown: true };
  const dirs = [path.join(dir, "confirmations", "S1"), path.join(dir, "escalations", "S1"), path.join(dir, "escalations", "S1-repeat")];
  for (const d of dirs) {
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "result.json"), JSON.stringify({ scenarioId: "S1", steps: [step] }));
  }
  const held = { steps: [{ ...step }] };
  await forgetShownInRun([held], [path.join(dir, "scenarios", "S1")], ["Brass hinge"], [...dirs, path.join(dir, "confirmations", "S2")]);
  assert.equal(held.steps[0]!.shown, undefined);
  for (const d of dirs) {
    const written = JSON.parse(readFileSync(path.join(d, "result.json"), "utf8")) as { steps: Step[] };
    assert.equal(written.steps[0]!.shown, undefined, `${d} shows it no more`);
  }
});

test("a direction counts only where the approved text requires it, about the values the check reads", () => {
  const cases: { quote: string; kind: "numbers_ascending" | "numbers_descending"; description: string; fault?: RegExp }[] = [
    { quote: "Current behaviour: search results are shown lowest price first.", kind: "numbers_ascending", description: "prices in search results run lowest first", fault: /behaves now or behaved before/ },
    { quote: "Actual result: the list shows the cheapest first. Expected result: newest first.", kind: "numbers_ascending", description: "prices run cheapest first", fault: /behaves now or behaved before/ },
    { quote: "At the moment the catalogue lists the lowest price first.", kind: "numbers_ascending", description: "prices run lowest first", fault: /behaves now or behaved before/ },
    { quote: "The list used to show the lowest price first.", kind: "numbers_ascending", description: "prices run lowest first", fault: /behaves now or behaved before/ },
    { quote: "Search results sorted by price show the cheapest first; the reviews tab shows the highest rated first.", kind: "numbers_descending", description: "prices in search results run highest first", fault: /only about something other than the values the check describes/ },
    { quote: "Delivery fees start from the lowest band for parcels under 2 kg.", kind: "numbers_ascending", description: "delivery fees in the list run lowest first", fault: /does not state that direction/ },
    { quote: "Current behaviour:\nResults show the lowest price first.\nExpected: newest first.", kind: "numbers_ascending", description: "prices run lowest first", fault: /behaves now or behaved before/ },
    { quote: "Sorted by price, the cheapest first, and the reviews with the highest rating first.", kind: "numbers_descending", description: "prices run highest first", fault: /only about something other than the values/ },
    { quote: "Ratings are listed in ascending order.", kind: "numbers_ascending", description: "prices are in ascending order", fault: /only about something other than the values/ },
    { quote: "Sort: low to high.", kind: "numbers_ascending", description: "prices run lowest first", fault: /only about something other than the values/ },
    // What a requirement says, and about the values read, is kept.
    { quote: "Search results sorted by price show the cheapest first; the reviews tab shows the highest rated first.", kind: "numbers_ascending", description: "prices in search results run lowest first" },
    { quote: "Currently the results are unsorted.\nExpected: results sorted by price, lowest first.", kind: "numbers_ascending", description: "prices run lowest first" },
    { quote: "When sorted by price, results run lowest first.", kind: "numbers_ascending", description: "prices run lowest first" },
    { quote: "The reviews tab shows the highest rated first.", kind: "numbers_descending", description: "ratings run highest first" },
    { quote: "Prices are shown from the smallest to the largest.", kind: "numbers_ascending", description: "prices run smallest to largest" },
  ];
  const sources: SourceRecord[] = [{ id: "T1", kind: "ticket-description", trust: "authoritative", origin: "ticket: description", basis: "test", text: cases.map((c) => c.quote).join("\n"), sha256: "" }];
  const analysis: AnalysisDraft = { featureSummary: "x", requirements: cases.map((c, i) => requirement(`R${i + 1}`, c.quote)), ambiguities: [], risks: [], supersessions: [], contradictions: [] };
  const plan: PlanDraft = {
    scenarios: [
      {
        id: "S1", title: "Sorted", basis: "requirement", requirementIds: cases.map((_, i) => `R${i + 1}`), riskIds: [], intent: "x", setup: "", fixtures: [], observations: [], status: "runnable", blockedReason: "", ambiguityIds: [],
        assertions: cases.map((c, i) => drafted(`A${i + 1}`, c.kind, `R${i + 1}`, { description: c.description })),
      },
    ],
  };
  for (const options of [{}, { quoted: true }]) {
    const validated = validatePlan(plan, attribute(analysis, sources).analysis, Manifest.parse({ baseUrl: "http://localhost:1" }), 4, options);
    const kept = validated.plan.scenarios[0]!.scenario.assertions.map((a) => a.id);
    assert.deepEqual(kept, cases.flatMap((c, i) => (c.fault ? [] : [`A${i + 1}`])), JSON.stringify(options));
    for (const [i, c] of cases.entries()) {
      if (!c.fault) continue;
      const problem = validated.problems.find((p) => p.includes(`A${i + 1} checks that values run`)) ?? "";
      assert.match(problem, c.fault, `A${i + 1}: ${c.quote}`);
      assert.ok(validated.plan.clarifications.some((q) => q.question.startsWith(`Which way should the values run: ${c.description}?`)), `A${i + 1} is asked about`);
    }
  }
});

// ---- Decided by code (the owner's decision of 14 December), where every safeguard of the reading holds ----

/** A list whose items hold the value alone, with one item more, hidden: it is in the list, and nobody sees it. */
const withHidden = (name: string, values: string[], hidden: string) =>
  `<ul aria-label="${name}">${values.map((v, i) => `${i === 1 ? `<li style="display:none">${hidden}</li>` : ""}<li>${v}</li>`).join("")}</ul>`;

test("a list read whole, running the way the plan says, passes its check; one read whole against it fails, with the sequence as evidence", async () => {
  const page = plain("Up", ["$5.00", "$9.00", "$14.00"]) + plain("Down", ["$30.00", "$12.00", "$8.00"]);
  const assertions = [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_descending")];
  const { value, result, dir } = await withPage(page, assertions, async (run) => ({
    up: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Up") }),
    down: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Down") }),
    // Read once, like any result: a second check of the same assertion reads nothing, from the same list or another.
    again: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Down") }),
  }));
  assert.deepEqual([decision(value.up.output), decision(value.down.output)], ["match", "match"]);
  assert.match(value.again.output, /Assertion A1 already has a recorded result; it cannot be re-checked/);
  assert.deepEqual(result.steps.map((s) => s.failure ?? "ok"), ["ok", "ok", "refused"]);
  assert.deepEqual(result.assertionResults.map((r) => [r.assertionId, r.expected, r.actual, r.pass]), [
    ["A1", "ascending", "5, 9, 14", true],
    ["A2", "descending", "30, 12, 8", true],
  ]);
  assert.equal(result.sequenceObservations, undefined);
  assert.equal(result.verdict, "passed");
  // A match says in its evidence that it covers only the items the page had loaded.
  for (const r of result.assertionResults) assert.match(r.evidence!.target.scope!, /; it covers only the items the page had loaded when the list was read; items the list loads later \(another page of it, or more on scrolling\) were not read$/);
  const report = readFileSync(path.join(dir, "report.md"), "utf8");
  assert.match(report, /\| A1 \| A1 \| `numbers_ascending` \| ascending \| 5, 9, 14 \| match \|/);
  assert.equal(needsEscalation(result, undefined, assertions), undefined);

  const against = await withPage(plain("Up", ["$5.00", "$30.00", "$18.00", "$40.00"]) + plain("Down", ["$40.00", "$5.00", "$30.00", "$1.00"]), assertions, async (run) => ({
    up: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Up") }),
    down: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Down") }),
  }));
  assert.deepEqual([decision(against.value.up.output), decision(against.value.down.output)], ["MISMATCH at 3", "MISMATCH at 3"]);
  assert.equal(against.result.verdict, "failed");
  assert.equal(against.result.reason, "A1: expected ascending, got 5, 30, 18, 40; A2: expected descending, got 40, 5, 30, 1");
  assert.deepEqual(against.result.assertionResults.map((r) => r.evidence!.sequence!.breaksAt), [3, 3]);
  for (const r of against.result.assertionResults) assert.doesNotMatch(r.evidence!.target.scope!, /covers only the items/, "a mismatch among the items read stands whatever else the list holds");
  const failed = readFileSync(path.join(against.dir, "report.md"), "utf8");
  assert.match(failed, /\| A1 \| A1 \| `numbers_ascending` \| ascending \| 5, 30, 18, 40 \| \*\*MISMATCH\*\* \(value 3 runs against the direction\) \|/);
});

test("a list with an item nobody sees, or a decimal mark only the page's language settles, is an observation, and neither passes nor fails", async () => {
  const page = [
    // A hidden item out of order: it would break the direction, and cannot be seen to.
    withHidden("Hidden", ["$5.00", "$9.00", "$14.00"], "$50.00"),
    // Against the plan, but with an item hidden: not a failure either.
    withHidden("Hidden against", ["$30.00", "$5.00", "$18.00"], "$1.00"),
    plain("German", ["1.234", "2.345", "3.456"], 'lang="de"'),
  ].join("");
  const assertions = [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_ascending"), sequence("A3", "numbers_ascending")];
  const checks = async (run: Run) => ({
    hidden: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Hidden") }),
    against: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Hidden against") }),
    german: await check(run, "A3", { by: "matching", value: "\\d", all: true, within: inList("German") }),
  });
  const { value, result, dir } = await withPage(page, assertions, checks);
  assert.deepEqual(Object.values(value).map((r) => decision(r.output)), ["observed", "observed", "observed"]);
  assert.equal(observed(value.against.output), "30, 5, 18", "the values are recorded as read");
  assert.deepEqual(result.assertionResults, []);
  const byId = observationsOf(result);
  assert.deepEqual(Object.keys(byId), ["A1", "A2", "A3"]);
  assert.deepEqual(byId.A1!.unmet, [{ safeguard: "every-item-read", detail: "1 of the list's 4 items were not read (hidden, or moved out of sight), and a value out of sequence may be among them" }]);
  assert.equal(byId.A1!.evidence.sequence!.items, 4);
  assert.match(byId.A1!.evidence.target.scope!, /; 1 more hidden, and not read$/);
  assert.deepEqual(byId.A3!.unmet!.map((u) => u.safeguard), ["unambiguous-numbers"]);
  assert.equal(result.verdict, "unverified");
  // Grouped by why: the same unmet safeguard once, with every check it held back.
  assert.match(result.reason, /^Not checked: A1, A2, A3\. /);
  assert.match(result.reason, /A3 recorded the values a list shows as an observation only, without verifying the direction they run in: which mark is the decimal one was settled only by the language the page declares/);
  assert.match(result.reason, /A1, A2 recorded the values a list shows as an observation only, without verifying the direction they run in: 1 of the list's 4 items were not read/);
  const report = readFileSync(path.join(dir, "report.md"), "utf8");
  assert.match(report, /\| A2 \| A2 \| `numbers_ascending` \| {2}\| 30, 5, 18 \| observed only, direction not verified: 1 of the list's 4 items were not read/);
  // No stronger model can read what the list keeps out of sight: the scenario is not escalated.
  assert.equal(needsEscalation(result, undefined, assertions), undefined);
  // Where the executor reports an obstacle, the scenario is blocked, still not failed, and escalated as before.
  const blocked = await withPage(page, assertions, async (run, session) => {
    const read = await checks(run);
    session.outcome = { kind: "blocked", reason: "The executor could not go on.", cause: "cannot-operate" };
    return read;
  });
  assert.equal(blocked.result.verdict, "blocked");
  assert.match(needsEscalation(blocked.result, undefined, assertions)!, /could not get through it/);
});

test("a list found by a target that names one of its values is an observation that another attempt may read otherwise", async () => {
  // The list's own name holds a value it shows: what the target finds may be only where that value appears.
  const page = plain("Up to 30", ["$5.00", "$12.00", "$30.00"]) + plain("Prices", ["$5.00", "$12.00", "$30.00"]);
  const assertions = [sequence("A1", "numbers_ascending")];
  const { value, result } = await withPage(page, assertions, async (run) => check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Up to 30") }));
  assert.equal(decision(value.output), "observed");
  assert.deepEqual(observationsOf(result).A1!.unmet!.map((u) => u.safeguard), ["not-circular"]);
  assert.equal(result.verdict, "unverified");
  // Not the list's own doing: a better attempt may find the list by something else, so the scenario is escalated.
  assert.match(needsEscalation(result, undefined, assertions)!, /ended without completing its comparisons/);
  const named = await withPage(page, assertions, async (run) => check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Prices") }));
  assert.equal(decision(named.value.output), "match");
});

test("a retest keeps a replay left unverified only by observations of a list's order, and runs one that no longer fits again", async () => {
  const assertions = [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_descending")];
  const recording = [
    replayed("navigate", { path: "/", rationale: "r" }),
    replayed("check", { assertionId: "A1", target: { source: "page", by: "matching", value: PRICE, all: true, within: inList("Up") }, rationale: "r" }),
    replayed("check", { assertionId: "A2", target: { source: "page", by: "matching", value: PRICE, all: true, within: inList("Down") }, rationale: "r" }),
    replayed("finish", { outcome: "completed", reason: "done", rationale: "r" }),
  ];
  const replay = async (body: string): Promise<ScenarioResult> => {
    const { baseUrl, server } = await serve(body);
    try {
      return await runScenario({
        scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions },
        manifest: Manifest.parse({ baseUrl }),
        outDir: mkdtempSync(path.join(tmpdir(), "rp-seq-retest-")),
        mode: { kind: "replay", steps: recording },
      });
    } finally {
      server.close();
    }
  };
  // The recording still fits: both lists are read and, each with an item hidden, observed; no model would read the
  // hidden items either, so the replay stands.
  const fits = await replay(withHidden("Up", ["$5.00", "$9.00", "$14.00"], "$1.00") + withHidden("Down", ["$30.00", "$12.00", "$8.00"], "$99.00"));
  assert.deepEqual(Object.keys(observationsOf(fits)), ["A1", "A2"]);
  assert.equal(fits.verdict, "unverified");
  assert.equal(replayNeedsModel(fits, assertions), false);
  // The second list is gone: the replay stops with A2 unread, beside the observation of A1, and is run again as before.
  const diverged = await replay(withHidden("Up", ["$5.00", "$9.00", "$14.00"], "$1.00"));
  assert.deepEqual(Object.keys(observationsOf(diverged)), ["A1"]);
  assert.equal(diverged.verdict, "unverified");
  assert.match(diverged.reason, /Replay diverged at check/);
  assert.equal(replayNeedsModel(diverged, assertions), true);
});

test("a list observation read during a step that is taken back (the page was not on the application) is kept nowhere", async () => {
  const page = withHidden("Up", ["$5.00", "$9.00", "$14.00"], "$1.00") + withHidden("Down", ["$30.00", "$12.00", "$8.00"], "$99.00");
  const { value, result, dir } = await withPage(page, [sequence("A1", "numbers_ascending"), sequence("A2", "numbers_descending")], async (run, session) => {
    const up = await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Up") });
    // The replay's discard, as when the page is found elsewhere after a step: what the step read is taken back.
    const held = holdBefore(session);
    const down = await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Down") });
    const during = Object.keys(observationsOf({ sequenceObservations: session.sequenceObservations } as ScenarioResult));
    takeBack(session, held);
    return { up, down, during };
  });
  assert.equal(observed(value.up.output), "5, 9, 14");
  assert.equal(observed(value.down.output), "30, 12, 8", "the step did read the list");
  assert.deepEqual(value.during, ["A1", "A2"], "and recorded it, until it was taken back");
  // Only the observation made before the step stands, in the result, in result.json and in the report.
  assert.deepEqual(Object.keys(observationsOf(result)), ["A1"]);
  assert.equal(result.steps[1]!.summary, "Not kept: the page was not on the application under test during this step.");
  assert.match(result.reason, /^Not checked: A1, A2\. A1 recorded the values a list shows as an observation only, without verifying the direction they run in: /);
  assert.doesNotMatch(result.reason, /A2 recorded|A1, A2 recorded/);
  const written = JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")) as ScenarioResult;
  assert.deepEqual((written.sequenceObservations ?? []).map((o) => o.assertionId), ["A1"]);
  const report = readFileSync(path.join(dir, "report.md"), "utf8");
  assert.match(report, /5, 9, 14/);
  assert.doesNotMatch(report, /30, 12, 8/);
  assert.doesNotMatch(report, /check-A2/);
});

test("taking back a step that recorded the session's first list observation leaves none", async () => {
  const page = plain("Down", ["$30.00", "$12.00", "$8.00"]);
  const { result, dir } = await withPage(page, [sequence("A1", "numbers_descending")], async (run, session) => {
    const held = holdBefore(session);
    await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Down") });
    takeBack(session, held);
  });
  assert.equal(result.sequenceObservations, undefined);
  assert.equal(result.verdict, "unverified");
  assert.doesNotMatch(result.reason, /recorded the values a list shows/);
  assert.equal((JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")) as ScenarioResult).sequenceObservations, undefined);
});

test("an item marked as advertising is left out of a list's direction, and a list that breaks only at an end, or only by such an item, is an observation", async () => {
  // Each item holds a heading and its price; a marked one carries a label, an accessible name or an attribute that says so.
  const card = (value: string, mark = "", label = "") => `<li${mark}>${label}<p>${value}</p></li>`;
  const priced = (name: string, cards: string[]) => `<ul aria-label="${name}">${cards.join("")}</ul>`;
  const page = [
    priced("Leading", [card("$90.00", "", "<span>Sponsored</span>"), card("$10.00"), card("$20.00"), card("$30.00")]),
    priced("Trailing", [card("$10.00"), card("$20.00"), card("$30.00"), card("$5.00")]),
    priced("Middle marked", [card("$10.00"), card("$20.00"), card("$90.00", ' aria-label="Advertisement"'), card("$30.00"), card("$40.00")]),
    priced("Middle outlier", [card("$10.00"), card("$20.00"), card("$90.00"), card("$30.00"), card("$40.00")]),
    priced("Marked alike", [card("$10.00"), card("$20.00"), card("$5.00", ' data-ad-slot="1"'), card("$30.00"), card("$25.00"), card("$40.00")]),
  ].join("");
  const ids = ["A1", "A2", "A3", "A4", "A5"];
  const { value, result } = await withPage(page, ids.map((id) => sequence(id, "numbers_ascending")), async (run) => ({
    leading: await check(run, "A1", { by: "matching", value: PRICE, all: true, within: inList("Leading") }),
    trailing: await check(run, "A2", { by: "matching", value: PRICE, all: true, within: inList("Trailing") }),
    middleMarked: await check(run, "A3", { by: "matching", value: PRICE, all: true, within: inList("Middle marked") }),
    middleOutlier: await check(run, "A4", { by: "matching", value: PRICE, all: true, within: inList("Middle outlier") }),
    markedAlike: await check(run, "A5", { by: "matching", value: PRICE, all: true, within: inList("Marked alike") }),
  }));
  assert.deepEqual(Object.values(value).map((r) => decision(r.output)), ["observed", "observed", "observed", "MISMATCH at 4", "MISMATCH at 5"]);
  // Every value is recorded as read, the marked ones included.
  assert.equal(observed(value.leading.output), "90, 10, 20, 30");
  assert.equal(observed(value.middleMarked.output), "10, 20, 90, 30, 40");
  const byId = observationsOf(result);
  assert.deepEqual(byId.A1!.unmet!.map((u) => u.safeguard), ["no-advertising-item"]);
  assert.deepEqual(byId.A2!.unmet!.map((u) => u.safeguard), ["break-not-at-an-end"]);
  assert.deepEqual(byId.A3!.unmet!.map((u) => u.safeguard), ["no-advertising-item"]);
  assert.match(byId.A1!.evidence.target.scope!, /; 1 of them carries a mark of advertising, and the direction is decided without it$/);
  // Built like the others and carrying no mark, a value out of place in the middle fails as before; so does a list
  // that runs against the direction with its marked item left out, at the first value that does among all read.
  assert.deepEqual(result.assertionResults.map((r) => [r.assertionId, r.pass, r.evidence!.sequence!.breaksAt]), [["A4", false, 4], ["A5", false, 5]]);
  assert.equal(result.verdict, "failed");
});
