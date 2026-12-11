// Binding format version 2, stage 4 (first part): the runner carries out a version 2 binding with its approved
// drawing time in every reading. docs/design/BINDING-FORMAT-V2.md, "Drawing". A real browser, a stand-in
// application on this machine, no model. The negative suite of the drawing time is here: what does not show one
// number that stays by the end of the approved time says nothing, in either direction.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { chromium, type Browser, type CDPSession, type Locator } from "playwright";
import { Binding, bindingSha256 } from "../src/remote/binding.ts";
import { BindingV2, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import { carryOutCheck, CHECK_LIMITS, defaultLimitMs, fixtureKey, lookedAway, sampledTooSeldom, stayedNumber, UNVERIFIED_REASONS, type CheckRecord } from "../src/remote/check.ts";
import { sha256Hex } from "../src/remote/request.ts";

// ---- a stand-in application ----------------------------------------------------

type Shop = { balance: number; count: number; asked: string[] };
type Pages = { account?: (shop: Shop) => string; routes?: Record<string, (shop: Shop) => { status?: number; type?: string; body?: string; afterMs?: number }> };

/** The account page: a count that is there at once, and a balance drawn as `script` says. */
const drawn = (placeholder: string, script: string) => (shop: Shop) =>
  `<p data-testid="count">${shop.count}</p><p data-testid="balance" id="b">${placeholder}</p><script>const b = document.getElementById("b"); const value = "${shop.balance}"; ${script}</script>`;
const plain = (shop: Shop) => `<p data-testid="count">${shop.count}</p><p data-testid="balance">${shop.balance}</p>`;

async function shop(pages: Pages, start: Partial<Shop> = {}) {
  const state: Shop = { balance: 100, count: 1, asked: [], ...start };
  const server = createServer((request, response) => {
    const key = `${request.method} ${(request.url ?? "/").split("?")[0]}`;
    state.asked.push(key);
    const route = pages.routes?.[key];
    if (route) {
      const answer = route(state);
      return void setTimeout(() => response.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "application/json" }).end(answer.body ?? "{}"), answer.afterMs ?? 0);
    }
    if (key === "GET /account") return void response.writeHead(200, { "content-type": "text/html" }).end(`<html><body>${(pages.account ?? plain)(state)}</body></html>`);
    if (key === "GET /buy") return void response.writeHead(200, { "content-type": "text/html" }).end(`<html><body><button onclick="fetch('/purchase', { method: 'POST' })">Buy</button></body></html>`);
    if (key === "POST /purchase") {
      state.balance += 100;
      state.count += 1;
      return void response.writeHead(200, { "content-type": "application/json" }).end("{}");
    }
    response.writeHead(404).end("Not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { state, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))) };
}

// ---- bindings ------------------------------------------------------------------

const testid = (value: string) => ({ by: "testid" as const, value });
const reading = (id: string) => ({ path: "/account", locator: testid(id), valueKind: "number" as const, unit: "plain" as const });
const see = (id: string, value: string) => ({ kind: "see" as const, reading: reading(id), expected: { from: "literal" as const, value } });
const BUY = [{ kind: "open" as const, path: "/buy" }, { kind: "act" as const, path: "/buy", locator: { by: "role" as const, role: "button", name: "Buy" }, expects: { write: "one" as const, method: "POST" as const, path: "/purchase" } }];

const CRITERIA = "100 is the value shown when the journey is done.";

/** "The balance is 100", with one condition before it; of version 2, for `CRITERIA`, with the text this engine renders for it. */
function second(change: { drawing?: number; settling?: number; steps?: unknown[]; expected?: string } = {}): { binding: BindingV2; criteria: string } {
  const expected = change.expected ?? "100";
  const criteria = CRITERIA.replace("100", expected);
  const draft = {
    formatVersion: 2,
    id: "balance-shown",
    snapshotId: "criteria-1",
    snapshotSha256: sha256Hex(criteria),
    quote: { start: 0, end: criteria.length },
    locale: "en-GB",
    timezone: "Europe/London",
    background: [],
    tolerated: [],
    settling: { within: change.settling ?? 1, readings: 3 },
    setup: { kind: "fresh-browser" },
    steps: change.steps ?? [see("count", "1")],
    observation: reading("balance"),
    expected: { start: 0, end: expected.length, value: expected },
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [],
    safeguardVersion: 1,
    drawing: { within: change.drawing ?? 2 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  };
  const rendered = interpretationOf(BindingV2.parse(draft), criteria);
  assert.ok(rendered.ok, rendered.ok ? "" : rendered.refusal);
  return { binding: BindingV2.parse({ ...draft, interpretationSha256: rendered.sha256 }), criteria };
}

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
});

let runs = 0;
async function check(pages: Pages, made = second(), options: { limitMs?: number; start?: Partial<Shop> } = {}): Promise<{ record: CheckRecord; state: Shop }> {
  const application = await shop(pages, options.start);
  try {
    const record = await carryOutCheck({ browser, baseUrl: application.baseUrl, runId: `00000000-0000-4000-8000-${String(++runs).padStart(12, "0")}`, ...made, ...(options.limitMs === undefined ? {} : { limitMs: options.limitMs }) });
    return { record, state: application.state };
  } finally {
    await application.close();
  }
}

function unverified(record: CheckRecord, reason: (typeof UNVERIFIED_REASONS)[number]): void {
  assert.equal(record.outcome, "unverified", `ended ${record.outcome}${record.reason ? ` (${record.reason})` : ""}: ${JSON.stringify(record)}`);
  assert.equal(record.reason, reason, JSON.stringify(record));
  // A check that says nothing reports no value it observed.
  assert.equal("observedValue" in record, false, JSON.stringify(record));
}
const said = (record: CheckRecord) => JSON.stringify(record);

// ---- what is carried out, and what is refused -----------------------------------

test("a version 2 binding is carried out, and every reading takes at least its drawing time", async () => {
  const { record, state } = await check({});
  assert.equal(record.outcome, "verified", said(record));
  assert.equal(record.bindingSha256, bindingV2Sha256(second().binding));
  // One condition, three final readings and the hold: five pages, each open for the drawing time at least, and
  // the hold for the settling time besides.
  assert.equal(state.asked.filter((key) => key === "GET /account").length, 5);
  assert.ok(record.durationMs >= 5 * 2_000 + 1_000, `${record.durationMs} ms`);
  assert.deepEqual(record.finalReadings.map((one) => one.value), ["100", "100", "100", "100", "100"]);
  assert.equal(record.observedValue, "100");
});

test("a version 2 binding is refused, and nothing is asked of the application, if it is not whole, or its text is not the text this engine renders", async () => {
  const made = second();
  const without = (name: string) => Object.fromEntries(Object.entries(made.binding).filter(([key]) => key !== name));
  const circular: Record<string, unknown> = { ...made.binding };
  circular.steps = [circular];
  for (const [title, binding] of [
    ["another text was shown to the approver", { ...made.binding, interpretationSha256: "1".repeat(64) }],
    ["no drawing time", without("drawing")],
    ["a drawing time of nothing", { ...made.binding, drawing: { within: 0 } }],
    ["a drawing time that is no number", { ...made.binding, drawing: { within: Number.NaN } }],
    ["a drawing time beyond the bound", { ...made.binding, drawing: { within: 61 } }],
    ["a template of another version", { ...made.binding, templateVersion: 2 }],
    ["a safeguard of another version", { ...made.binding, safeguardVersion: 2 }],
    ["another operator", { ...made.binding, comparison: { operator: "at-least" } }],
    ["a field too many", { ...made.binding, also: 1 }],
    // What is not whole in the fields of version 1 is refused as well, and nothing of it is read.
    ["nothing but the version", { formatVersion: 2 }],
    ["no steps", without("steps")],
    ["steps that are nothing", { ...made.binding, steps: [null] }],
    ["a step without its reading", { ...made.binding, steps: [{ kind: "see" }] }],
    ["no setup", without("setup")],
    ["no quote", without("quote")],
    ["no expected value", { ...made.binding, expected: null }],
    ["an expected value that is a number", { ...made.binding, expected: { ...made.binding.expected, value: 100 } }],
    ["no observation", without("observation")],
    ["an observation without a place", { ...made.binding, observation: { path: "/account" } }],
    ["a binding that holds itself", circular],
    // Nor is what says it is of another version, or of none, carried out as version 1.
    ["the version as text", { ...made.binding, formatVersion: "2" }],
    ["a version there is not", { ...made.binding, formatVersion: 3 }],
    ["version 1 with the fields of version 2", { ...made.binding, formatVersion: 1 }],
    ["no version", without("formatVersion")],
    ["nothing", null],
    ["a number", 5],
    ["a list", []],
  ] as const) {
    const { record, state } = await check({}, { binding: binding as unknown as BindingV2, criteria: made.criteria });
    unverified(record, "binding-refused");
    assert.deepEqual(state.asked, [], title);
    assert.ok((record.refused ?? []).length > 0, title);
  }
});

test("a binding of the first format is known and is not carried out: nothing is asked of the application, and its record says so", async () => {
  const { binding, criteria } = second();
  const first = Binding.parse({ ...Object.fromEntries(Object.entries(binding).filter(([name]) => name in Binding.shape)), formatVersion: 1 });
  const { record, state } = await check({}, { binding: first as unknown as BindingV2, criteria });
  unverified(record, "version-1-not-carried-out");
  assert.deepEqual(state.asked, []);
  assert.equal(record.bindingId, first.id);
  assert.equal(record.bindingSha256, bindingSha256(first));
  assert.deepEqual([record.stepsDone, record.requestsSeen, record.writesCounted, record.finalReadings.length, record.refused], [0, 0, 0, 0, undefined]);
  // Whatever its criteria text is, or with none: it is not looked at further.
  const none = await carryOutCheck({ browser, baseUrl: "http://127.0.0.1:9", runId: "00000000-0000-4000-8000-000000000000", binding: first } as unknown as Parameters<typeof carryOutCheck>[0]);
  unverified(none, "version-1-not-carried-out");
});

test("a version 2 binding has its own hash in its record and in the key of its fixture, and more time by default", () => {
  const { binding } = second();
  const first = Binding.parse({ ...Object.fromEntries(Object.entries(binding).filter(([name]) => name in Binding.shape)), formatVersion: 1 });
  assert.notEqual(fixtureKey("run", binding), fixtureKey("run", first));
  assert.notEqual(fixtureKey("run", binding), fixtureKey("run", second({ drawing: 3 }).binding));
  assert.ok(defaultLimitMs(binding) > defaultLimitMs(first));
  assert.ok(defaultLimitMs(second({ drawing: 60 }).binding) - defaultLimitMs(binding) >= 58_000 * 5);
});

// ---- the drawing time ------------------------------------------------------------
//
// The drawing time in these is two seconds, and what a page does it does either well within it (at 400 ms) or
// well beyond it (at four seconds and later): a machine several times slower than usual reads the same.

test("a page that shows a placeholder and then its value within the drawing time is read as its value", async () => {
  const { record } = await check({ account: drawn("…", `setTimeout(() => (b.textContent = value), 400)`) });
  assert.equal(record.outcome, "verified", said(record));
});

test("a placeholder that is a number, gone within the drawing time, is not read: verified, with no other value seen", async () => {
  const { record } = await check({ account: drawn("0", `setTimeout(() => (b.textContent = value), 400)`) });
  assert.equal(record.outcome, "verified", said(record));
  assert.equal(record.contradictionSeen, false);
});

test("a condition is read with the drawing time too: a placeholder that is the expected number, gone within the time, does not meet it", async () => {
  // The count shows 1 for more than a second, which is what the condition expects and what a reading without a
  // drawing time would take, and then its true value, 5.
  const { record } = await check({ account: (shop) => `<p data-testid="count" id="c">1</p><p data-testid="balance">${shop.balance}</p><script>setTimeout(() => (document.getElementById("c").textContent = "${shop.count}"), 1200)</script>` }, second(), { start: { count: 5 } });
  unverified(record, "condition-not-met");
});

test("the minimum drawing time of one second can be read", async () => {
  const { record } = await check({}, second({ drawing: 1 }));
  assert.equal(record.outcome, "verified", said(record));
});

test("a placeholder that is not a number, still there at the end of the drawing time: no reading, never a failure", async () => {
  const { record } = await check({ account: drawn("…", `setTimeout(() => (b.textContent = value), 4000)`) });
  // What stands there at the end of the time is not a number at all: the reading says so, which says more than that the page was late.
  unverified(record, "reading-not-a-number");
});

test("a value drawn after the drawing time, by a read of the page's own that begins within it and is answered after it, is not drawn in time", async () => {
  // The page is at rest at once. At 700 ms it begins a read, answered three and a half seconds later, and then
  // draws its value, more than two seconds after its time. No sample waits for that read.
  const { record } = await check({ account: drawn("…", `setTimeout(() => fetch("/slow").then(() => (b.textContent = value)), 700)`), routes: { "GET /slow": () => ({ afterMs: 3_500 }) } }, second({ settling: 4 }));
  // Not drawn in time; or, as the page is closed with that read still under way, not at rest. Never a value.
  assert.equal(record.outcome, "unverified", said(record));
  assert.ok(record.reason === "not-drawn-in-time" || record.reason === "page-not-at-rest", said(record));
  assert.ok(record.finalReadings.every((one) => one.value === undefined), said(record));
});

test("a value that is another number for a second, in a reading and in the hold, while a read of the page's own is under way, is seen", async () => {
  // A page cannot make the engine look away by keeping a request in flight: the samples go on at their interval.
  // In the hold (six seconds from load), the page begins a read at 3000 that takes two seconds and shows 7 from 3500 to 4500.
  const { record } = await check(
    { account: drawn("100", `setTimeout(() => fetch("/slow"), 3000); setTimeout(() => (b.textContent = "7"), 3500); setTimeout(() => (b.textContent = value), 4500)`), routes: { "GET /slow": () => ({ afterMs: 2_000 }) } },
    second({ settling: 4 }),
  );
  unverified(record, "final-readings-disagree");
  assert.equal(record.finalReadings.at(-1)?.value, "7");
});

// A page can keep the browser busy, and while it does the engine cannot read. Each of these was read as clean
// before the rule asked that the engine had been looking.
const busy = (ms: number) => `{ const from = performance.now(); while (performance.now() - from < ${ms}); }`;

test("a page that keeps the browser busy across the end of the drawing time and then draws its value is not read as having drawn it in time", async () => {
  const { record } = await check({ account: drawn("7", `setTimeout(() => { ${busy(190)} b.textContent = value; }, 1930)`) });
  assert.equal(record.outcome, "unverified", said(record));
});

// (A page that shows another number while it keeps the browser busy, and its own value from shortly before the
// end of its time, may be read as that value or as not drawn in time, by where the reads fall: it did draw in
// time. A test here once asked that it never be read, which the rule does not say; the rule's parts are held
// one by one in "what counts as a number that stayed".)

test("the engine has looked away when a read was made more than the limit after the one before began, or when either time is no time", () => {
  assert.equal(lookedAway(1000, 1300, 300), false);
  assert.equal(lookedAway(1000, 1301, 300), true);
  assert.equal(lookedAway(1000, 1000, 300), false);
  // A hold that was not told when the reading before it last read, or a read with no time, is one not looked at.
  assert.equal(lookedAway(Number.NaN, 1300, 300), true);
  assert.equal(lookedAway(1000, Number.NaN, 300), true);
  assert.equal(lookedAway(1000, 1100, Number.NaN), true);
  assert.equal(lookedAway(-Infinity, 1100, 300), true);
});

test("what a page does between its first reading and its hold is within the hold: another number there, with the browser kept busy, gives no verdict", async () => {
  // Only the page of the hold (the fifth of the account): just after its first reading is made, at the end of
  // its drawing time, it shows 7 and keeps the browser busy for a second and a half, then shows 100 again. The
  // engine's next read comes a second and a half after its last. (Found by the review of the change that
  // counted reads of the text and left this stretch uncounted.)
  // Earlier than about 80 ms after the end it can fall within the first reading instead, which is then not drawn
  // in time; so several moments, and at least one must have fallen where this test is for.
  let between = 0;
  for (const just of [50, 62, 75, 90, 105]) {
    let opened = 0;
    const { record } = await check({ account: (shop) => (++opened === 5 ? drawn("100", `addEventListener("load", () => setTimeout(() => { b.textContent = "7"; ${busy(1500)} b.textContent = value; }, 2000 + ${just}))`)(shop) : plain(shop)) }, second({ settling: 4 }));
    assert.equal(record.outcome, "unverified", `${just} ms after the end: ${said(record)}`);
    if (record.reason === "final-readings-disagree" && record.finalReadings.at(-1)?.problem === "page-not-at-rest") between += 1;
  }
  assert.ok(between > 0, "in no run did the page do it between its first reading and its hold");
});

test("a hold in which the page keeps the browser busy, so that the engine cannot look, gives no verdict", async () => {
  // Only the page of the hold (the fifth of the account) does it, at four seconds, for 900 ms; its value never changes.
  let opened = 0;
  const { record } = await check({ account: (shop) => (++opened === 5 ? drawn("100", `setTimeout(() => ${busy(900)}, 4000)`)(shop) : plain(shop)) }, second({ settling: 4 }));
  unverified(record, "final-readings-disagree");
  assert.equal(record.finalReadings.at(-1)?.problem, "page-not-at-rest");
  assert.deepEqual(record.finalReadings.slice(0, 4).map((one) => one.value), ["100", "100", "100", "100"]);
});

test("a value that never settles is not drawn in time", async () => {
  // A number that is never the same twice, after a placeholder that is not a number: at the end of the time the
  // last sample finds a number, which has not stayed. That is a page that did not draw in time, and not what an
  // earlier sample found.
  const { record } = await check({ account: drawn("\u2026", `let n = 100; setTimeout(() => setInterval(() => (b.textContent = String(n++)), 60), 500)`) });
  unverified(record, "not-drawn-in-time");
});

test("what counts as a number that stayed", () => {
  // Samples as [begun, read, value]: the instants just before and after the text was read. The drawing time ends
  // at 1000, the moment is 400, and from the beginning of one read to the end of the next may be 300.
  const at = (...samples: [number, number, string?][]) => stayedNumber(samples.map(([begun, read, value]) => (value === undefined ? { begun, read } : { begun, read, value })), 1000, 400, 300);
  const usual: [number, number, string][] = [[600, 680, "100"], [700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [1000, 1080, "100"]];
  assert.equal(at(...usual), "100");
  assert.equal(at([300, 380, "7"], [400, 480], [500, 580, "7"], ...usual), "100", "what was read before the moment may be anything");
  // The last sample began before the end of the time, or too long after it.
  assert.equal(at(...usual.slice(0, 4)), undefined);
  assert.equal(at([700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [999, 1080, "100"]), undefined);
  assert.equal(at([700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [1000, 1080, "100"], [1100, 1180, "100"], [1301, 1380, "100"]), undefined);
  // The last sample is not a number; there is no sample at all.
  assert.equal(at(...usual.slice(0, 4), [1000, 1080]), undefined);
  assert.equal(at(), undefined);
  // Read within the moment, or since: another number, or not a number. (Read at 600 exactly is within; at 599 is before.)
  assert.equal(at([520, 600, "7"], [700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [1000, 1080, "100"]), undefined);
  assert.equal(at([519, 599, "7"], [700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [1000, 1080, "100"]), "100");
  assert.equal(at([600, 680, "100"], [700, 780, "100"], [800, 880], [900, 980, "100"], [1000, 1080, "100"]), undefined);
  assert.equal(at([600, 680, "100"], [700, 780, "100"], [800, 880, "100"], [900, 980, "7"], [1000, 1080, "100"]), undefined);
  // A sample that began long before and was read within the moment counts, whatever it began as: the page kept the browser busy.
  assert.equal(at([100, 950, "7"], [950, 990, "100"], [1000, 1080, "100"]), undefined);
  assert.equal(at([100, 950, "100"], [950, 990, "100"], [1000, 1080, "100"]), undefined, "a sample that took longer than the engine may go without a read");
  // The engine was not looking over all of the moment: nothing read early enough in it, or a stretch without a read.
  assert.equal(at([1000, 1080, "100"]), undefined);
  assert.equal(at([900, 980, "100"], [1000, 1080, "100"]), undefined, "the first read is more than 300 into the moment");
  assert.equal(at([820, 900, "100"], [1000, 1080, "100"]), "100", "the first read is exactly 300 into the moment");
  assert.equal(at([700, 720, "100"], [981, 1001, "100"], [1001, 1080, "100"]), undefined, "301 from the beginning of one read to the end of the next");
  assert.equal(at([700, 720, "100"], [980, 1000, "100"], [1000, 1080, "100"]), "100");
  // The text may have been read at about 605 and about 1195, on either side of the end, and nothing between.
  assert.equal(at([500, 560, "7"], [600, 900, "100"], [900, 1200, "100"], [1200, 1280, "100"]), undefined);
  // A read that took long by itself: 350, and then 300 with the next one close behind it.
  assert.equal(at([500, 850, "100"], [900, 980, "100"], [1000, 1080, "100"]), undefined);
  assert.equal(at([600, 850, "100"], [870, 900, "100"], [1000, 1080, "100"]), "100");
  // The last sample itself was held up: read more than 300 after it began, or after the read before.
  assert.equal(at(...usual.slice(0, 4), [1000, 1301, "100"]), undefined);
  assert.equal(at(...usual.slice(0, 4), [1000, 1201, "100"]), undefined);
  assert.equal(at(...usual.slice(0, 4), [1000, 1200, "100"]), "100");
  // No sample but the last had been read by the end: the number was not seen before its time was over.
  assert.equal(at([1000, 1080, "100"], [1100, 1180, "100"], [1200, 1280, "100"]), undefined);
  assert.equal(at([900, 1000, "100"], [1100, 1180, "100"], [1200, 1280, "100"]), "100");
  assert.equal(at([800, 1001, "100"], [1001, 1080, "100"]), undefined);
  assert.equal(at([800, 1000, "100"], [1001, 1080, "100"]), undefined, "and nothing read early enough in the moment");
  assert.equal(at([800, 880, "100"], [930, 1001, "100"], [1001, 1080, "100"]), "100");
  // A value drawn as a busy page lets go just after the end: the samples before were another number.
  assert.equal(at([1749, 1809, "7"], [1849, 1909, "7"], [1950, 2225, "100"], [2225, 2300, "100"]), undefined);
  // A time that is no time gives nothing: of the drawing time, or of any sample, judged or not.
  assert.equal(stayedNumber(usual.map(([begun, read, value]) => ({ begun, read, value })), Number.NaN, 400, 300), undefined);
  assert.equal(at([300, Number.NaN, "7"], ...usual), undefined);
  assert.equal(at([Number.NaN, 380, "7"], ...usual), undefined);
  assert.equal(at([380, 300, "7"], ...usual), undefined, "read before it began");
});

test("something that is not a number at the end of the drawing time is no reading, and is said to be that", async () => {
  const { record } = await check({ account: drawn("100", `setTimeout(() => (b.textContent = "about 100"), 400)`) });
  // The last sample found text that is not a number: the reading says that.
  unverified(record, "reading-not-a-number");
});

test("an element that is not there until after the drawing time is no reading, and is said to be missing", async () => {
  const { record } = await check({ account: (shop) => `<p data-testid="count">${shop.count}</p><script>setTimeout(() => { const p = document.createElement("p"); p.dataset.testid = "balance"; p.textContent = "${shop.balance}"; document.body.append(p); }, 4000)</script>` });
  // The last sample found no such element: the reading says that.
  unverified(record, "element-missing");
});

test("a page that is not at rest by the end of the drawing time is not read, though it comes to rest within the engine's own limit", async () => {
  // A read of the page's own, begun as the page loads, that the application answers two seconds after the drawing time is over.
  const { record } = await check({
    account: (shop) => `${plain(shop)}<script>fetch("/slow")</script>`,
    routes: { "GET /slow": () => ({ afterMs: 4_000 }) },
  });
  unverified(record, "not-drawn-in-time");
  assert.ok(CHECK_LIMITS.restMs > 4_000);
});

// In these three the hold lasts six seconds from the page's load (a drawing time of two, a settling time of
// four). What the page does it does at four seconds, a second and a half after any single reading is over, and
// for a second and a half or for good: several samples of the hold fall in it.
test("a value that agrees, changes and changes back gives no verdict", async () => {
  const { record } = await check({ account: drawn("100", `setTimeout(() => (b.textContent = "7"), 4000); setTimeout(() => (b.textContent = value), 5500)`) }, second({ settling: 4 }));
  unverified(record, "final-readings-disagree");
  assert.deepEqual(record.finalReadings.map((one) => one.value), ["100", "100", "100", "100", "7"]);
  assert.equal(record.contradictionSeen, true);
});

test("a number that outstays the drawing time and is corrected in the hold gives no verdict, and is never a failure", async () => {
  const { record } = await check({ account: drawn("0", `setTimeout(() => (b.textContent = value), 4000)`) }, second({ settling: 4 }));
  unverified(record, "final-readings-disagree");
  assert.deepEqual(record.finalReadings.map((one) => one.value), ["0", "0", "0", "0", "100"]);
});

test("a value that turns into something that is not a number in the hold gives no verdict, and what was found instead is recorded", async () => {
  const { record } = await check({ account: drawn("100", `setTimeout(() => (b.textContent = "…"), 4000)`) }, second({ settling: 4 }));
  unverified(record, "final-readings-disagree");
  assert.equal(record.finalReadings.at(-1)?.problem, "reading-not-a-number");
  assert.equal(record.contradictionSeen, false);
});

// ---- pages that ask their application again by themselves --------------------------

const polling = (everyMs: number) => (shop: Shop) => `${plain(shop)}<script>setInterval(() => fetch("/poll").catch(() => {}), ${everyMs})</script>`;

test("a page that asks its application again every second, with a constant value, can be verified", async () => {
  const { record, state } = await check({ account: polling(1000), routes: { "GET /poll": () => ({ afterMs: 50 }) } });
  assert.equal(record.outcome, "verified", said(record));
  assert.ok(state.asked.filter((key) => key === "GET /poll").length >= 5);
});

test("and one that asks twice a second, answered after a tenth of a second", async () => {
  const { record } = await check({ account: polling(500), routes: { "GET /poll": () => ({ afterMs: 100 }) } });
  assert.equal(record.outcome, "verified", said(record));
});

test("the time a polling page is given is not time for its value: one that shows another number after its reading, in that time, is read as what it showed at its reading; and in the hold it gives no verdict", async () => {
  // The fourth page of the account is the last final reading; the fifth is the hold. Each shows 7 from 2150 ms,
  // after its reading at two seconds. The final reading is 100, as read; the hold sees the 7.
  let opened = 0;
  const late = (shop: Shop) => `<p data-testid="count">${shop.count}</p><p data-testid="balance" id="b">${shop.balance}</p><script>setInterval(() => fetch("/poll").catch(() => {}), 1000); setTimeout(() => (document.getElementById("b").textContent = "7"), 2150)</script>`;
  const { record } = await check({ account: (shop) => (++opened >= 4 ? late(shop) : polling(1000)(shop)), routes: { "GET /poll": () => ({ afterMs: 50 }) } }, second({ settling: 2 }));
  unverified(record, "final-readings-disagree");
  assert.deepEqual(record.finalReadings.map((one) => one.value), ["100", "100", "100", "100", "7"]);
});

test("in the time a polling page is given, what it sends is judged as at any other time: a write nobody approved, or an answer that is an error, ends the check", async () => {
  // The page asks again every second. Its reading is made at two seconds; it is then kept until its next read
  // is answered, at about three. At two and a half it sends something else.
  const then = (script: string) => (shop: Shop) => `${plain(shop)}<script>setInterval(() => fetch("/poll").catch(() => {}), 1000); setTimeout(() => { ${script} }, 2500)</script>`;
  const wrote = await check({ account: then(`fetch("/purchase", { method: "POST" }).catch(() => {});`), routes: { "GET /poll": () => ({ afterMs: 50 }) } });
  unverified(wrote.record, "uncounted-write");
  assert.ok(wrote.state.asked.includes("POST /purchase"));
  const failed = await check({ account: then(`fetch("/missing").catch(() => {});`), routes: { "GET /poll": () => ({ afterMs: 50 }) } });
  unverified(failed.record, "error-answer");
});

test("a page that does not send anything by itself is not kept before it is closed", async () => {
  const { record } = await check({});
  assert.equal(record.outcome, "verified", said(record));
  // Five pages of two seconds each and a hold of one more: well under what five waits would add.
  assert.ok(record.durationMs < 5 * 2_000 + 1_000 + 5 * 1_000, `${record.durationMs} ms`);
});

test("the limit: a check that cannot have its drawing times within its limit runs out of time", async () => {
  const { record } = await check({}, second({ drawing: 3 }), { limitMs: 5_000 });
  unverified(record, "time-ran-out");
});

test("a failure needs every reading clean, the same other value, and the hold: then it is one", async () => {
  const { record } = await check({}, second({ expected: "150" }));
  assert.equal(record.outcome, "failed", said(record));
  assert.equal(record.contradictionSeen, true);
  assert.deepEqual(record.finalReadings.map((one) => one.value), ["100", "100", "100", "100", "100"]);
});

test("another value with one reading that is not clean is not a failure", async () => {
  // The third page of the account (the second final reading) draws too late; every other shows the other value.
  let opened = 0;
  const { record } = await check({ account: (shop) => (++opened === 3 ? drawn("…", `setTimeout(() => (b.textContent = value), 4000)`)(shop) : plain(shop)) }, second({ expected: "150" }));
  // (The reading that was not clean ended on a placeholder that is not a number.)
  unverified(record, "reading-not-a-number");
});

test("a condition after a write is tried again while the settling time lasts, each try with its drawing time", async () => {
  // The count is drawn late on the first page that shows it after the purchase, and in time on the next.
  let after = 0;
  const { record, state } = await check(
    { account: (shop) => (shop.count === 1 && ++after === 1 ? `<p data-testid="count" id="b">…</p><p data-testid="balance">${shop.balance}</p><script>setTimeout(() => (document.getElementById("b").textContent = "1"), 4000)</script>` : plain(shop)) },
    second({ settling: 4, steps: [see("count", "0"), see("balance", "0"), ...BUY, see("count", "1")] }),
    { start: { balance: 0, count: 0 } },
  );
  assert.equal(record.outcome, "verified", said(record));
  assert.equal(record.writesCounted, 1);
  assert.ok(state.asked.filter((key) => key === "GET /account").length >= 8);
});

test("a reading that is not clean only because the engine could not sample it often enough says so, and nothing else does", () => {
  // As above: the drawing time ends at 1000, the moment is 400, the limit 300; the expected number is 100, and
  // the first sample began at `began`.
  const seldom = (began: number, ...samples: [number, number, string?][]) => sampledTooSeldom(samples.map(([begun, read, value]) => (value === undefined ? { begun, read } : { begun, read, value })), began, 1000, "100", 400, 300);
  const usual: [number, number, string][] = [[600, 680, "100"], [700, 780, "100"], [800, 880, "100"], [900, 980, "100"], [1000, 1080, "100"]];
  // Clean: nothing to say.
  assert.equal(seldom(600, ...usual), false);
  // The expected number at every sample, and the engine's reads too far apart, too long, or the last too late.
  assert.equal(seldom(600, [600, 680, "100"], [700, 720, "100"], [981, 1001, "100"], [1001, 1080, "100"]), true, "301 from one read's beginning to the next's end");
  assert.equal(seldom(500, [500, 850, "100"], [900, 980, "100"], [1000, 1080, "100"]), true, "a read that took 350");
  assert.equal(seldom(600, ...usual.slice(0, 4), [1000, 1301, "100"]), true, "the last read held up");
  assert.equal(seldom(600, ...usual.slice(0, 4), [1301, 1380, "100"]), true, "the last read began too late");
  assert.equal(seldom(300, [300, 380, "100"], [400, 1080, "100"], [1080, 1100, "100"]), true, "the page or the machine kept the engine from reading");
  // Any sample that found another number, or none (missing, not displayed, not a number), is not this.
  assert.equal(seldom(600, [600, 680, "100"], [700, 720, "7"], [981, 1001, "100"], [1001, 1080, "100"]), false);
  assert.equal(seldom(600, [600, 680, "100"], [700, 720], [981, 1001, "100"], [1001, 1080, "100"]), false);
  assert.equal(seldom(300, [300, 380], [400, 480, "100"], [500, 1080, "100"], [1080, 1100, "100"]), false, "a sample long before the moment counts too");
  // Every sample the same other number than the expected one: not this either.
  assert.equal(seldom(600, [600, 680, "7"], [700, 720, "7"], [981, 1001, "7"], [1001, 1080, "7"]), false);
  // Sampling that began too late to meet the rule however fast the engine was: the page came to rest late.
  assert.equal(seldom(901, [901, 980, "100"], [1000, 1080, "100"]), false);
  assert.equal(seldom(900, [900, 1250, "100"], [1250, 1280, "100"]), true, "began exactly 300 into the moment, and then a read took 350");
  // A sample whose first look found the element not displayed, and which was taken again after scrolling to it
  // moved the view: the expected number, but a look in the reading did not find it displayed. Never this.
  const retaken = [{ begun: 600, read: 680, value: "100" }, { begun: 700, read: 720, value: "100", retaken: true as const }, { begun: 981, read: 1001, value: "100" }, { begun: 1001, read: 1080, value: "100" }];
  assert.equal(sampledTooSeldom(retaken, 600, 1000, "100", 400, 300), false);
  assert.equal(sampledTooSeldom(retaken.map(({ begun, read, value }) => ({ begun, read, value })), 600, 1000, "100", 400, 300), true, "the same samples, none taken again");
  // No sample, no expected number, a time that is no time: never.
  assert.equal(seldom(600), false);
  assert.equal(sampledTooSeldom(usual.slice(0, 4).map(([begun, read, value]) => ({ begun, read, value })), 600, 1000, undefined, 400, 300), false);
  assert.equal(seldom(Number.NaN, [600, 680, "100"], [700, 720, "100"], [981, 1001, "100"], [1001, 1080, "100"]), false);
  assert.equal(seldom(-Infinity, [600, 680, "100"], [700, 720, "100"], [981, 1001, "100"], [1001, 1080, "100"]), false);
  assert.equal(seldom(600, [600, 680, "100"], [700, Number.NaN, "100"], [981, 1001, "100"], [1001, 1080, "100"]), false, "a sample read at no time");
  assert.equal(seldom(600, [600, 680, "100"], [Number.NaN, 720, "100"], [981, 1001, "100"], [1001, 1080, "100"]), false, "a sample begun at no time");
  assert.equal(seldom(600, [600, 680, "100"], [700, 720, "100"], [981, 1001, "100"], [1001, Infinity, "100"]), false, "a last read that never came");
});

test("a page that keeps the browser busy while its expected value is read, and nothing else, ends sampled too seldom: never a verdict", async () => {
  // The pages of the final readings show the expected balance from the start, and keep the browser busy from
  // 2300 ms after they load until past the end of the drawing time of three seconds: the engine reads the same
  // number before and after, and cannot read it in between. (The engine begins to sample when the page has come
  // to rest, a few tenths of a second after it loads. Only one that began later than 2900 ms, a machine many
  // times slower than usual, would have begun too late for this: then the reading would be not drawn in time.)
  const busyFrom = (shown: string) => {
    let opened = 0;
    return (shop: Shop) => (++opened >= 2 ? drawn(shown, `addEventListener("load", () => setTimeout(() => ${busy(800)}, 2300))`)(shop) : plain(shop));
  };
  const { record } = await check({ account: busyFrom("100") }, second({ drawing: 3 }));
  unverified(record, "sampled-too-seldom");
  assert.equal(record.contradictionSeen, false, said(record));
  // The same page with another number than the expected one says what it said before: not drawn in time.
  unverified((await check({ account: busyFrom("150") }, second({ drawing: 3 }))).record, "not-drawn-in-time");
});

test("a condition after a write whose reading was sampled too seldom is tried again while the settling time lasts, as one not drawn in time is", async () => {
  // The first page that shows the count after the purchase shows the expected count throughout, and keeps the
  // browser busy from 1300 ms after it loads until past the end of its drawing time of two seconds, as the pages
  // above do: that try is sampled too seldom. The next try's page does not, and the condition is met then.
  let after = 0;
  const { record } = await check(
    { account: (shop) => (shop.count === 1 && ++after === 1 ? `${plain(shop)}<script>addEventListener("load", () => setTimeout(() => ${busy(800)}, 1300))</script>` : plain(shop)) },
    second({ settling: 4, steps: [see("count", "0"), see("balance", "0"), ...BUY, see("count", "1")] }),
    { start: { balance: 0, count: 0 } },
  );
  assert.equal(record.outcome, "verified", said(record));
  assert.equal(record.stepsDone, 5, said(record));
});

test("a reading in which any look found the element not displayed is never sampled too seldom, though that sample was taken again and read the expected number", async () => {
  // As above, with the balance below the fold, so the engine scrolls to it at its first sample. Three tenths of
  // a second after that scroll, the page scrolls back to the top. The engine's next look, which does not scroll,
  // finds the balance out of view; scrolling to it then moves the view, so the sample is taken again, as every
  // sample was once taken, and reads the expected number. Every sample read the expected number, and the reads
  // were too far apart; but one look did not find the balance displayed, so the reading is not drawn in time.
  let opened = 0;
  const away = (shop: Shop) =>
    ++opened >= 2
      ? `<p data-testid="count">${shop.count}</p><div style="height:1500px"></div><p data-testid="balance">${shop.balance}</p><script>addEventListener("scroll", () => setTimeout(() => scrollTo(0, 0), 300), { once: true }); addEventListener("load", () => setTimeout(() => ${busy(800)}, 2300))</script>`
      : plain(shop);
  unverified((await check({ account: away }, second({ drawing: 3 }))).record, "not-drawn-in-time");
});

// ---- what the engine did at each look -------------------------------------------------
//
// Some tests below must know that the engine looked at the element without choosing its node again from its box
// (at the place it kept from the sample before), and when: before or after the page made its change. While one
// check is carried out, two methods of the browser library are wrapped, and do what they did: each look that
// reaches the element's node (`DOM.describeNode`, once a look) is recorded, with whether the element's box was
// asked for since the look before, and whether the page had set its own `changed` by then, asked of the page's
// own world; and each world the engine makes in a page, the same.
type Looked = { kind: "look" | "world"; box: boolean; changed: boolean };
async function looking<T>(body: () => Promise<T>): Promise<{ result: T; looks: Looked[] }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const sessions = Object.getPrototypeOf(await context.newCDPSession(page)) as { send: (this: CDPSession, method: string, params?: object) => Promise<unknown> };
  const locators = Object.getPrototypeOf(page.locator("p")) as { boundingBox: (this: Locator, ...rest: unknown[]) => Promise<unknown> };
  await context.close();
  const { send } = sessions;
  const { boundingBox } = locators;
  const looks: Looked[] = [];
  let box = false;
  const changed = async (session: CDPSession) => ((await send.call(session, "Runtime.evaluate", { expression: "globalThis.changed === true", returnByValue: true }).catch(() => undefined)) as { result?: { value?: unknown } } | undefined)?.result?.value === true;
  sessions.send = async function (method, params) {
    if (method === "DOM.describeNode") looks.push({ kind: "look", box, changed: await changed(this) }), (box = false);
    if (method === "Page.createIsolatedWorld") looks.push({ kind: "world", box: false, changed: await changed(this) });
    return send.call(this, method, params);
  };
  locators.boundingBox = function (...rest) {
    box = true;
    return boundingBox.apply(this, rest);
  };
  try {
    return { result: await body(), looks };
  } finally {
    sessions.send = send;
    locators.boundingBox = boundingBox;
  }
}
/** A look at the place kept from the sample before, after the page made its change; and one before. */
const keptAfter = (looks: Looked[]) => looks.some((one) => one.kind === "look" && one.changed && !one.box);
const keptBefore = (looks: Looked[]) => looks.some((one) => one.kind === "look" && !one.changed && !one.box);

test("a sampled element that is no longer displayed at a later sample is not read there: covered, of no size, hidden, or out of view", async () => {
  // On the pages of the final readings, the balance is below the fold, so the engine scrolls to it at its first
  // sample. Four tenths of a second after that scroll, so after the engine's first sample has begun however slow
  // the machine, and well before the end of the drawing time, the page does something to it, and it stays so.
  // The balance shown is the expected one throughout: a sample that read it where it was not displayed would make
  // the check verified. Each case must have had a look at the place kept from the sample before, after the page
  // made its change: what is asked here is asked of such a look.
  const below = (change: string) => {
    let opened = 0;
    return (shop: Shop) =>
      ++opened >= 2
        ? `<p data-testid="count">${shop.count}</p><div style="height:1500px"></div><p data-testid="balance" id="b">${shop.balance}</p><script>const b = document.getElementById("b"); addEventListener("scroll", () => setTimeout(() => { ${change}; globalThis.changed = true; }, 400), { once: true })</script>`
        : plain(shop);
  };
  // Where scrolling to it does not move the view: the look found it not displayed, and that is the sample.
  for (const [what, change] of [
    ["covered", `const cover = document.createElement("div"); cover.style.cssText = "position:fixed;inset:0;background:white"; document.body.append(cover)`],
    ["of no size", `b.style.cssText = "height:0;overflow:hidden;margin:0"`],
    ["hidden", `b.style.visibility = "hidden"`],
    ["no longer laid out", `b.style.display = "none"`],
  ]) {
    const { result: { record }, looks } = await looking(() => check({ account: below(change!) }));
    assert.equal(record.outcome, "unverified", `${what}: ${said(record)}`);
    assert.equal(record.reason, "element-not-displayed", `${what}: ${said(record)}`);
    assert.ok(keptAfter(looks), `${what}: no look at the kept place after the change`);
  }
  // Out of view, the page scrolled away from it or the element moved off the screen: a later look finds it not
  // displayed, and scrolling to it moves the view. Every sample once began with that scroll, so the sample is
  // the look taken after it, as it was then. The page shows another number once it is scrolled again, and that
  // is what is read: nothing was read where it was not displayed. (The outcome on the engine before it kept
  // anything of a page between samples.)
  for (const [what, change] of [
    ["scrolled out of view", `scrollTo(0, 0); addEventListener("scroll", () => { if (scrollY > 0) b.textContent = "150"; })`],
    ["moved out of view", `b.style.cssText = "position:absolute;top:4000px"; addEventListener("scroll", () => { b.textContent = "150"; }, { once: true })`],
  ]) {
    const { result: { record }, looks } = await looking(() => check({ account: below(change!) }));
    assert.deepEqual([record.outcome, record.observedValue], ["failed", "150"], `${what}: ${said(record)}`);
    assert.ok(keptAfter(looks), `${what}: no look at the kept place after the change`);
  }
  // Moved to another place in the document where it is still displayed: not looked for at the place kept, but
  // found again from its box, and read.
  const elsewhere = await looking(() => check({ account: below(`const holder = document.createElement("div"); b.before(holder); holder.append(b)`) }));
  assert.equal(elsewhere.result.record.outcome, "verified", said(elsewhere.result.record));
  assert.ok(keptBefore(elsewhere.looks) && elsewhere.looks.some((one) => one.kind === "look" && one.changed && one.box), JSON.stringify(elsewhere.looks));
  // And with nothing done to it, below the fold as it is: read, at the place kept.
  const nothing = await looking(() => check({ account: below(``) }));
  assert.equal(nothing.result.record.outcome, "verified", said(nothing.result.record));
  assert.ok(keptBefore(nothing.looks));
});

test("an element in view that is hidden for a moment, again and again, is not displayed at a sample that finds it so: never a verdict", async () => {
  // On the pages of the final readings and the hold, the balance stays where it is, in view, and shows the
  // expected number throughout; but it is hidden (`visibility: hidden`) for 25 ms at a time, at random every 70
  // to 130 ms: about a quarter of the time. A look that finds it hidden finds it not displayed, and scrolling to
  // it does not move the view, so that is the sample: the reading is not clean. On the engine that scrolled and
  // made everything anew at every sample, this page was unverified in eight runs of eight, and it may not be
  // verified now. (Found by review: when a sample that found it hidden was always looked at again a moment
  // later, this page came out verified in six runs of eight.) Over the readings and a hold of four seconds, a
  // verdict would need some sixty looks all to fall where the balance is shown; a busy machine only makes looks
  // slower and fewer clean.
  let opened = 0;
  const flickering = (shop: Shop) =>
    ++opened >= 2
      ? `<p data-testid="count">${shop.count}</p><p data-testid="balance" id="b">${shop.balance}</p><script>const b = document.getElementById("b"); const hide = () => { b.style.visibility = "hidden"; setTimeout(() => { b.style.visibility = "visible"; setTimeout(hide, 45 + Math.random() * 60); }, 25); }; addEventListener("load", () => setTimeout(hide, 50))</script>`
      : plain(shop);
  const { record } = await check({ account: flickering }, second({ settling: 4 }));
  assert.equal(record.outcome, "unverified", said(record));
  assert.equal("observedValue" in record, false, said(record));
  assert.equal(record.contradictionSeen, false, said(record));
});

test("a page whose main frame navigates while it is sampled has its element found anew, in a world made anew", async () => {
  // A second after it loads, the page replaces its own entry in the history with the address it is at, as
  // frameworks do as they start: it is still the bound page, and the reading goes on. The engine lets go of the
  // world it kept in the page and of the place it kept, and makes both again at the next sample.
  let opened = 0;
  const replacing = (shop: Shop) => (++opened >= 2 ? `${plain(shop)}<script>addEventListener("load", () => setTimeout(() => { history.replaceState(null, "", location.href); globalThis.changed = true; }, 1000))</script>` : plain(shop));
  const { result: { record }, looks } = await looking(() => check({ account: replacing }));
  assert.equal(record.outcome, "verified", said(record));
  assert.ok(keptBefore(looks), "before it, a look at the place kept");
  assert.ok(looks.some((one) => one.kind === "world" && one.changed), "a world made after the page navigated");
  assert.ok(looks.some((one) => one.kind === "look" && one.changed && one.box), "a look after it that found the element from its box");
});

test("the engine's interval, moment and limit for one sample are constants, and the moment holds several samples", () => {
  assert.equal(CHECK_LIMITS.sampleMs, 100);
  assert.equal(CHECK_LIMITS.stableMs, 400);
  assert.equal(CHECK_LIMITS.slowMs, 300);
  assert.ok(CHECK_LIMITS.stableMs >= 3 * CHECK_LIMITS.sampleMs && CHECK_LIMITS.slowMs >= 2 * CHECK_LIMITS.sampleMs && CHECK_LIMITS.slowMs < CHECK_LIMITS.stableMs);
});

test("the runner does not throw for what it is handed in place of a binding, whatever that does when it is read", async () => {
  const { binding, criteria } = second();
  const throwing = (name: string) => Object.defineProperty({ ...binding }, name, { enumerable: true, get: () => { throw new Error("no"); } });
  const hostile: unknown[] = [throwing("formatVersion"), throwing("id"), throwing("steps"), new Proxy({}, { get: () => { throw new Error("no"); } }), { ...binding, observation: throwing("path") }];
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  hostile.push(revoked.proxy);
  for (const one of hostile) {
    const record = await carryOutCheck({ browser, baseUrl: "http://127.0.0.1:9", runId: "00000000-0000-4000-8000-000000000000", binding: one as BindingV2, criteria });
    unverified(record, "binding-refused");
    assert.equal(record.bindingSha256, "");
  }
  // An id is put into the record of what is refused only if it is one.
  const named = await carryOutCheck({ browser, baseUrl: "http://127.0.0.1:9", runId: "00000000-0000-4000-8000-000000000000", binding: { formatVersion: 2, id: "x".repeat(150) + " free text" } as unknown as BindingV2, criteria });
  assert.equal(named.bindingId, "");
  const kept = await carryOutCheck({ browser, baseUrl: "http://127.0.0.1:9", runId: "00000000-0000-4000-8000-000000000000", binding: { formatVersion: 2, id: "balance-shown" } as unknown as BindingV2, criteria });
  assert.equal(kept.bindingId, "balance-shown");
  assert.equal(kept.reason, "binding-refused");
});
