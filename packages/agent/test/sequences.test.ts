// Three rules of 12 December, each rebuilt on a small page with no model:
//  - the numbers a list or table shows are read one from each of its items, in the order the page shows them, and
//    checked for running up or down; a reading that cannot be made without a guess is never a verdict;
//  - two empty readings compared with each other are not evidence, so they are not compared, by any reading;
//  - the value a step typed or chose is shown only in a field where it cannot be anyone's details, and only where
//    code decided it is not a secret, test data or personal.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { attribute } from "../src/analyse.ts";
import { closeSession, openSession, runScenario } from "../src/execute/run.ts";
import { firstBreak, readNumbers, readOne, shownOutOfSequence, type Box } from "../src/execute/sequence.ts";
import { forgetShown, runTool, testDataOf, type Session } from "../src/execute/tools.ts";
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

test("one value from each item of a list, a table or a section, in the order shown, is checked for running up or down", async () => {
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
  assert.match(value.up.output, /Recorded A1: expected ascending, actual 8, 17\.25, 42\.1, 1105 -> match/);
  assert.match(value.broken.output, /Recorded A2: expected ascending, actual 8, 96\.4, 17\.25, 42\.1 -> MISMATCH/);
  assert.match(value.down.output, /Recorded A3: expected descending, actual 4\.5, 4\.5, 3 -> match/, "an equal neighbour keeps the direction");
  assert.match(value.column.output, /Recorded A4: expected descending, actual 30, 12, 9\.5 -> match/);
  assert.match(value.cards.output, /Recorded A5: expected ascending, actual 2, 5, 11 -> match/);
  assert.match(value.rtl.output, /Recorded A6: expected ascending, actual 2, 5, 9 -> match/);
  assert.match(value.grid.output, /Recorded A7: expected ascending, actual 2, 5, 9, 14 -> match/);

  const byId = Object.fromEntries(result.assertionResults.map((r) => [r.assertionId, r]));
  const [up, broken, down] = [byId.A1!, byId.A2!, byId.A3!];
  assert.deepEqual([up.expected, up.pass, broken.pass, down.pass], ["ascending", true, false, true]);
  // The evidence names the first pair out of sequence and keeps every value read, as read and as a number.
  assert.deepEqual(broken.evidence!.sequence, {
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
  assert.equal(up.evidence!.sequence!.firstOutOfSequence, undefined);
  assert.equal(up.evidence!.target.matched, 4, "one value from each of the four items; the earlier price beside each is not one of them");
  assert.match(up.evidence!.target.locatedBy, /matching ".*" \(one value from each item, in the sequence shown\)/);
  assert.match(up.evidence!.target.scope!, /within role list "Running up", one value from each of its 4 list items/);
  assert.match(byId.A5!.evidence!.target.scope!, /one value from each of its 3 items role article ""/);
  assert.equal(down.evidence!.sequence!.values[2]!.raw, "Rated 3 of five");
  assert.ok(broken.screenshot, "a picture marks where the sequence breaks");
  // A single page reading: a mismatch here is a failure, as any other comparison's is.
  assert.equal(result.verdict, "failed");
  assert.match(result.reason, /A2: expected ascending, got 8, 96\.4, 17\.25, 42\.1/);
});

test("a sequence that cannot be read is no verdict: the wrong kind of target, too few items, or an item without exactly one value", async () => {
  const page = [
    list("Two", ["$12.00", "$14.00"]),
    list("Free one", ["$12.00", "Free", "$30.00"]),
    list("Either way", ["$1,299", "$999", "$2,499"]),
    list("Settled", ["$1,299", "$12.50", "$999"]),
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
  assert.match(value.free.output, /A2 was not compared: value 2 of 3, "Free", states no number/);
  assert.match(value.either.output, /A3 was not compared: value 1 of 3, "\$1,299", may be 1299 or 1\.299, and no other value, nor a language the page declares, shows which mark/);
  assert.match(value.single.output, /point it at a page target with "all": true/);
  assert.match(value.noList.output, /Not read: expected exactly one container .* found 0/);
  assert.match(value.observed.output, /"all": true reads a sequence of values; it is only for a check/);
  assert.match(value.counted.output, /by=matching reads every element whose text matches/);
  // Where another value shows the list's decimal mark, the same "$1,299" is read, and compared.
  assert.match(value.settled.output, /Recorded A6: expected ascending, actual 1299, 12\.5, 999 -> MISMATCH/);
  assert.match(value.from.output, /value 2 of 3, "From \$5\.00", has "from" just before its amount where value 1, "\$8\.00", has none/);
  assert.match(value.subset.output, /Not read: item 2 of role list "Subset" holds no element whose text the target matches\. An item whose value cannot be read is not left out/);
  assert.match(value.broad.output, /Not read: item 1 of role list "Subset" holds 2 texts the target matches \("\$8\.00", "Was \$150\.00"\)/);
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
  assert.deepEqual(result.assertionResults.map((r) => r.assertionId), ["A6"], "nothing else was recorded, so nothing else failed");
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
    // A refusal as not evidence is final: another reading of the same assertion is not compared either.
    sameAgain: await check(run, "A15", { by: "matching", value: PRICE, all: true, within: inList("Main") }),
  }));
  assert.match(value.main.output, /Recorded A1: expected descending, actual 30, 12, 8 -> match/);
  assert.match(value.long.output, /value 1 of 3, "\$1,299", writes a longer number than the "1" the pattern picks out of it/);
  assert.match(value.reversed.output, /Not read: item 2 of role list "Reversed" is shown before item 1, though the page holds it after/);
  assert.match(value.doubled.output, /Recorded A4: expected ascending, actual 8, 12, 30 -> match/);
  assert.match(value.unseen.output, /Recorded A5: expected ascending, actual 2, 5, 9 -> match/);
  assert.match(value.typed.output, /item 1 of role list "Typed" has its value in a form control/);
  assert.match(value.boxes.output, /item 1 of role list "Boxes" has its value in a form control/);
  assert.match(value.cents.output, /item 1 of role list "Cents" writes part of its number raised or lowered/);
  assert.match(value.signs.output, /value 1 of 3, "-\$5\.00", has "-" before its amount across a currency sign or a space/);
  assert.match(value.sizes.output, /value 2 of 3, "1\.5 GB", is written with other words or another unit around its number than value 1/);
  assert.match(value.dots.output, /value 1 of 3, "\.5", writes "\.5", which is a decimal part with no whole number/);
  assert.match(value.scale.output, /value 1 of 3, "\$950K", writes "950" against letters/);
  assert.match(value.german.output, /Recorded A13: expected ascending, actual 1234, 2345, 3456 -> match/);
  assert.match(value.noLanguage.output, /may be 1234 or 1\.234/);
  assert.match(value.same.output, /A15 was not compared: every value read was the same \(0\), which is not evidence of the direction/);
  assert.match(value.sameAgain.output, /A15 was refused earlier in this scenario: it read the same value in every item, which is not evidence of the direction\. That refusal is final/);

  const byId = Object.fromEntries(result.assertionResults.map((r) => [r.assertionId, r]));
  assert.match(byId.A5!.evidence!.target.scope!, /; 1 more in the page but not shown, and not read$/);
  assert.match(byId.A13!.evidence!.target.scope!, /which mark is the decimal one was settled by the page's language, "de"/);
  const failures = failuresOf(result);
  assert.deepEqual(
    ids.filter((id) => failures[id] !== "ok"),
    ["A2", "A3", "A6", "A7", "A8", "A9", "A10", "A11", "A12", "A14", "A15"],
  );
  assert.equal(failures.A15, "not-informative");
  assert.equal(result.verdict, "unverified");
  assert.match(result.reason, /A15 read the same value in every item, which is not evidence of the direction\./);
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
  assert.match((readOne("$1,299", { start: 1, end: 2 }) as { why: string }).why, /writes a longer number than the "1"/);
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
  assert.match(refused(readNumbers(["$10 per month", "$100 per year", "$12 per month"])), /value 2 of 3, "\$100 per year", is written with other words or another unit/);
  assert.match(refused(readNumbers(["£800 per month", "£250 per week", "£900 per month"])), /value 2 of 3/);
  assert.match(refused(readNumbers(["$8.00 / kg", "$9.00 / lb", "$10.00 / kg"])), /value 2 of 3/);
  assert.match(refused(readNumbers(["Monthly $10", "Yearly $100", "Monthly $12"])), /has "yearly" just before its amount where value 1, "Monthly \$10", has "monthly"/);
  assert.deepEqual(readNumbers(["$10 per month", "$12 per month", "$15 per month"]), { values: [10, 12, 15] });
  assert.match(refused(readNumbers(["$5.00 cr", "$3.00", "$4.00"])), /marks its amount as a credit or a debit/);
  assert.match(refused(readNumbers(["$5.00 Dr", "$3.00", "$4.00"])), /marks its amount as a credit or a debit/);
  assert.match(refused(readNumbers(["$8.00", "From $5.00", "$17.00"])), /has "from" just before its amount/);
  assert.match(refused(readNumbers(["$8.00", "Starting at $5.00", "$17.00"])), /has "at" just before its amount/);
  assert.deepEqual(readNumbers(["Lamp $8.00", "Hinge $17.00", "Rug $42.00"]), { values: [8, 17, 42] }, "other names, one unit");
  assert.deepEqual(readNumbers(["From $8", "From $17", "From $42"]), { values: [8, 17, 42] }, "the same word before every value");
  assert.deepEqual(readNumbers(["1 star", "4 stars", "5 stars"]), { values: [1, 4, 5] });
  assert.deepEqual(readNumbers(["1.234", "2.345"], "de"), { values: [1234, 2345], settledBy: "language" });
  assert.deepEqual(readNumbers(["1.234", "2.345"], "en-GB"), { values: [1.234, 2.345], settledBy: "language" });
  assert.match(refused(readNumbers(["1.234", "2.345"], "fr")), /may be 1234 or 1\.234/, "a mark the language uses for neither");
  assert.match(refused(readNumbers(["1.234", "2.345"], "not a language!")), /nor a language the page declares/);
  assert.deepEqual([firstBreak([1, 2, 2, 3], "ascending"), firstBreak([1, 3, 2], "ascending"), firstBreak([3, 3, 1], "descending"), firstBreak([3, 4], "descending")], [undefined, 1, undefined, 0]);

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
    forgetShown([...first.steps, ...second.steps], hidden);
    assert.equal(first.steps[1]!.shown, undefined, "the run's report shows it nowhere");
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
        drafted("A1", "numbers_ascending", "R1"),
        drafted("A2", "numbers_descending", "R1"),
        drafted("A3", "numbers_ascending", "R2"),
        drafted("A4", "numbers_ascending", "R1", { actualObservation: "before" }),
        drafted("A5", "numbers_descending", "R3"),
        drafted("A6", "numbers_ascending", "R4"),
        drafted("A7", "numbers_ascending", "R5"),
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
      [["A1", "numbers_ascending", undefined], ["A5", "numbers_descending", undefined], ["A7", "numbers_ascending", undefined], ["A9", "numbers_ascending", undefined]],
    );
    const problems = validated.problems.join("\n");
    // The opposite direction, no direction, and "increasing" said of something else are all the plan's choice.
    assert.match(problems, /A2 checks that values run from the largest down, and the approved text it cites does not state that direction/);
    assert.match(problems, /A3 checks that values run from the smallest up, and the approved text it cites does not state that direction/);
    assert.match(problems, /A6 checks that values run from the smallest up, and the approved text it cites does not state that direction/);
    assert.match(problems, /A4 checks the sequence of values a page shows, which cannot be about a recorded observation/);
    // A direction said beside a negation in the same clause is not stated; a negation in another clause leaves it so.
    assert.match(problems, /A8 checks that values run from the smallest up, and the approved text it cites names that direction beside a negation/);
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
  assert.match(value.footerByColumn.output, /Recorded A1: expected descending, actual 30, 20, 10 -> match/);
  assert.match(value.footerByValue.output, /Recorded A2: expected descending, actual 30, 20, 10 -> match/);
  assert.match(value.deals.output, /item 1 of role list "Deals" holds 2 texts the target matches \("\$90\.00", "\$15\.00"\)/);
  assert.match(value.dealsLoosely.output, /item 1 of role list "Deals" holds 2 texts the target matches/);
  assert.match(value.struck.output, /item 1 of role list "Struck" shows its value struck through/);
  assert.match(value.lined.output, /item 1 of role list "Lined" shows its value struck through/);
  assert.match(value.struckCells.output, /item 1 of role table "Struck cells" shows its value struck through/);
  assert.match(value.numbered.output, /A8 was not compared: the values read run 1, 2, 3 in steps of one, which numbers the items rather than giving a value of each/);
  assert.match(value.countedDown.output, /A9 was not compared: the values read run 3, 2, 1 in steps of one/);
  assert.match(value.sizes.output, /Recorded A10: expected ascending, actual 7, 8, 9 -> match/, "a run that does not start at 1 is a reading");
  const failures = failuresOf(result);
  assert.deepEqual(ids.filter((id) => failures[id] !== "ok"), ["A3", "A4", "A5", "A6", "A7", "A8", "A9"]);
  assert.deepEqual(result.assertionResults.map((r) => r.assertionId), ["A1", "A2", "A10"], "a refused reading records nothing");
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
  assert.match(value.settling.output, /Recorded A1: expected ascending, actual 10, 20, 30 -> match/);
  assert.match(value.restless.output, /Not read: the values of the list items in role list "Restless" were still changing after 3 seconds/);
  assert.equal(failuresOf(result).A2, "refused");
});

test("a numeric secret read as a number is taken out of the evidence", async () => {
  const { result, dir } = await withPage(plain("Codes", ["1200", "4821", "5000"]), [sequence("A1", "numbers_ascending")], async (run, session) => {
    session.vault.maskFixtures({ k: { pin: "4821" } }, { k: ["pin"] });
    return check(run, "A1", { by: "matching", value: "^\\d+$", all: true, within: inList("Codes") });
  });
  const evidence = result.assertionResults[0]!.evidence!;
  assert.deepEqual(evidence.sequence!.values[1], { raw: "{{secret:k.pin}}", value: "{{secret:k.pin}}" as unknown as number });
  assert.ok(!JSON.stringify(evidence).includes("4821"));
  assert.ok(!readFileSync(path.join(dir, "result.json"), "utf8").includes("4821"));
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
