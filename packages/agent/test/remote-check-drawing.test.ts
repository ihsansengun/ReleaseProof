// Binding format version 2, stage 4 (first part): the runner carries out a version 2 binding with its approved
// drawing time in every reading. docs/design/BINDING-FORMAT-V2.md, "Drawing". A real browser, a stand-in
// application on this machine, no model. The negative suite of the drawing time is here: what does not show one
// number that stays by the end of the approved time says nothing, in either direction.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { Binding } from "../src/remote/binding.ts";
import { BindingV2, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import { carryOutCheck, CHECK_LIMITS, defaultLimitMs, fixtureKey, stayedNumber, UNVERIFIED_REASONS, type CheckRecord } from "../src/remote/check.ts";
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

test("a placeholder still there at the end of the drawing time: not drawn in time, never a failure", async () => {
  const { record } = await check({ account: drawn("…", `setTimeout(() => (b.textContent = value), 4000)`) });
  unverified(record, "not-drawn-in-time");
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

test("a value that never settles is not drawn in time", async () => {
  // A number that is never the same twice.
  const { record } = await check({ account: drawn("100", `let n = 100; setInterval(() => (b.textContent = String(n++)), 60)`) });
  unverified(record, "not-drawn-in-time");
});

test("what counts as a number that stayed", () => {
  // Samples as [begun, read, value]; the drawing time ends at 1000, the moment is 300, and a sample over 1000 long was held up.
  const at = (...samples: [number, number, string?][]) => stayedNumber(samples.map(([begun, read, value]) => (value === undefined ? { begun, read } : { begun, read, value })), 1000, 300, 1000);
  assert.equal(at([900, 960, "100"], [1000, 1060, "100"]), "100");
  assert.equal(at([600, 660, "7"], [700, 760, "100"], [800, 860, "100"], [900, 960, "100"], [1000, 1060, "100"]), "100", "samples before the moment may differ");
  assert.equal(at([699, 760, "7"], [700, 760, "100"], [1000, 1060, "100"]), "100", "the moment begins exactly its length before the last sample");
  // The last sample began before the end of the time.
  assert.equal(at([900, 960, "100"], [999, 1060, "100"]), undefined);
  assert.equal(at([500, 560, "100"], [600, 660, "100"]), undefined);
  // No sample within the moment before the last: one sample alone, or the engine held up before the end.
  assert.equal(at([1000, 1060, "100"]), undefined);
  assert.equal(at([699, 760, "100"], [1000, 1060, "100"]), undefined);
  assert.equal(at([400, 460, "100"], [765, 3630, "100"], [3630, 3700, "100"]), undefined);
  // A sample within the moment is another number, or not a number.
  assert.equal(at([900, 960, "7"], [1000, 1060, "100"]), undefined);
  assert.equal(at([700, 760, "7"], [800, 860, "100"], [900, 960, "100"], [1000, 1060, "100"]), undefined);
  assert.equal(at([900, 960], [1000, 1060, "100"]), undefined);
  assert.equal(at([800, 860, "100"], [900, 960], [1000, 1060, "100"]), undefined);
  // The last sample is not a number.
  assert.equal(at([900, 960, "100"], [1000, 1060]), undefined);
  assert.equal(at(), undefined);
  // The last sample was held up. (One before it that was held up leaves nothing within the moment: above.)
  assert.equal(at([900, 960, "100"], [1000, 2001, "100"]), undefined);
  assert.equal(at([900, 960, "100"], [1000, 2000, "100"]), "100");
  assert.equal(at([100, 1650, "100"], [1900, 1960, "100"], [2000, 2060, "100"]), "100");
  // A time that is no time gives nothing.
  assert.equal(stayedNumber([{ begun: 900, read: 960, value: "100" }, { begun: 1000, read: 1060, value: "100" }], Number.NaN, 300, 1000), undefined);
});

test("something that is not a number at the end of the drawing time is not drawn in time", async () => {
  const { record } = await check({ account: drawn("100", `setTimeout(() => (b.textContent = "about 100"), 400)`) });
  unverified(record, "not-drawn-in-time");
});

test("an element that is not there until after the drawing time is not drawn in time", async () => {
  const { record } = await check({ account: (shop) => `<p data-testid="count">${shop.count}</p><script>setTimeout(() => { const p = document.createElement("p"); p.dataset.testid = "balance"; p.textContent = "${shop.balance}"; document.body.append(p); }, 4000)</script>` });
  unverified(record, "not-drawn-in-time");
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
  unverified(record, "not-drawn-in-time");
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

test("the engine's interval, moment and limit for one sample are constants, and the moment holds several samples", () => {
  assert.equal(CHECK_LIMITS.sampleMs, 100);
  assert.equal(CHECK_LIMITS.stableMs, 300);
  assert.equal(CHECK_LIMITS.slowMs, 1_000);
  assert.ok(CHECK_LIMITS.stableMs >= 3 * CHECK_LIMITS.sampleMs);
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
