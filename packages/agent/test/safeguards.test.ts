// The safeguards a run keeps on a website whatever its criteria or its model ask: the scope (read-only or
// functional), the pace of its actions, the stop when the website refuses it or challenges it as a bot, the write
// limits of a functional run, and the user-agent that says who it is. Local pages, a real browser; no model.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Frame, Page } from "playwright";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import {
  actsWhenOpened,
  challengeOn,
  deletesUnderAnotherName,
  firewallBlock,
  HIDDEN_PATH,
  luhn,
  Pacer,
  PAGE_WRITE_LIMIT,
  PACING,
  REFUSALS,
  Safeguards,
  scopeOf,
  SessionGuard,
  setsEndedState,
  TEST_CARDS,
  USER_AGENT_SUFFIX,
  USER_AGENT_TOKEN,
  WRITE_LIMITS,
  type Scope,
} from "../src/execute/safeguards.ts";
import { runTool, type Session } from "../src/execute/tools.ts";
import type { AuthorityInputs } from "../src/ingest/context.ts";
import { needsEscalation, runPipeline } from "../src/pipeline.ts";
import { renderRunReport } from "../src/report/run.ts";
import { Manifest, type Assertion, type PullRequest, type RunReport, type ScenarioResult, type Ticket } from "../src/schema.ts";
import { Authority } from "../src/sources.ts";

// ---- a local website ---------------------------------------------------------------------------------------------

type Hit = { method: string; path: string; query: string; ua: string; at: number; body: string; headers: IncomingHttpHeaders };

async function site(answer: (hit: Hit, response: ServerResponse) => void) {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://x");
      const hit: Hit = { method: request.method ?? "GET", path: url.pathname, query: url.search, ua: String(request.headers["user-agent"] ?? ""), at: Date.now(), body: Buffer.concat(chunks).toString("utf8"), headers: request.headers };
      hits.push(hit);
      answer(hit, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, close: () => server.close() };
}

const page = (response: ServerResponse, body: string, status = 200, headers: Record<string, string> = {}) => {
  response.writeHead(status, { "content-type": "text/html", ...headers });
  response.end(`<!doctype html><html><head><meta charset="utf-8">${body}`);
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

const READ_ONLY = { writes: "none", scope: "read_only" } as const;
const FUNCTIONAL = { writes: "all", testAccounts: "sign-up", scope: "functional" } as const;

/** Safeguards with a pace too fast to notice, for tests about everything but the pace. */
const quick = (scope: Scope) => new Safeguards(scope, undefined, { pacer: new Pacer(1000, 1000) });

async function open(baseUrl: string, safeguards: Safeguards | undefined, settings: Record<string, unknown>, fixtures: Record<string, string> = {}, assertions: Assertion[] = []) {
  const manifest = Manifest.parse({ baseUrl, ...settings });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures, assertions },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-safeguards-")),
    ...manifestPolicy(manifest),
    ...(safeguards ? { guard: { safeguards, attempt: "first" as const } } : {}),
  });
  return {
    session: opened.session,
    fixtures: opened.fixtures,
    run: (tool: string, input: unknown) => runTool(opened.session, tool, input),
    close: async () => {
      opened.session.outcome ??= { kind: "completed", reason: "done" };
      return closeSession(opened, { mode: "agent" });
    },
  };
}

const button = (value: string) => ({ by: "role", role: "button", value });
const link = (value: string) => ({ by: "role", role: "link", value });
const field = (value: string) => ({ by: "label", value });
const lastStep = (session: Session) => session.steps[session.steps.length - 1]!;
/** Read through a call, so that an assertion that there is none yet does not narrow later reads. */
const stopOf = (safeguards: Safeguards) => safeguards.stop;
const one: Assertion = { id: "A1", description: "a number", kind: "number_equals", expected: { literal: 1 }, requirementId: "R1" };
/** The reason a stopped scenario's verdict gives, with nothing planned to compare: the stop's words and detail. */
const unplanned = (words: string) => new RegExp(`^Nothing was planned to compare, so this scenario cannot pass\\. Couldn't test: ${words.replace(/[()]/g, "\\$&")}`);
/** The same, for a scenario with A1 planned. */
const unchecked = (words: string) => new RegExp(`^Not checked: A1\\. Couldn't test: ${words.replace(/[()]/g, "\\$&")}`);

// ---- scope ---------------------------------------------------------------------------------------------------

test("the scope is read_only or functional, only ever stated; a manifest that states none keeps the behaviour it had", () => {
  const baseUrl = "https://app.example.com";
  // Nothing is derived from the other settings: a manifest that states no scope has no safeguards, whatever they are.
  // Among them the switch the dashboard sets for a proved test environment and its demo application, and the
  // manifest it sends for a proved website that is not one.
  for (const settings of [
    { writes: "all", testAccounts: "sign-up" },
    { writes: "none" },
    { writes: "none", confine: true, thirdPartyAssets: true },
    { writes: "all", confine: true },
    { writes: ["POST /contact"], confine: true },
    { writes: "all", testAccounts: "sign-up", confine: true },
  ] as const) {
    const manifest = Manifest.parse({ baseUrl, ...settings });
    assert.equal(scopeOf(manifest), undefined, JSON.stringify(settings));
    assert.equal(Safeguards.of(manifest), undefined, JSON.stringify(settings));
  }
  // Stated outright.
  assert.equal(scopeOf(Manifest.parse({ baseUrl, ...READ_ONLY })), "read_only");
  assert.equal(scopeOf(Manifest.parse({ baseUrl, ...FUNCTIONAL })), "functional");
  assert.equal(scopeOf(Manifest.parse({ baseUrl, scope: "functional", writes: ["POST /contact"] })), "functional");
  // An operator's own installation that states nothing keeps the behaviour it had: no safeguards.
  assert.equal(scopeOf(Manifest.parse({ baseUrl })), undefined);
  assert.equal(Safeguards.of(Manifest.parse({ baseUrl })), undefined);
  // A scope that contradicts the write policy is refused, and so is any other word.
  assert.equal(Manifest.safeParse({ baseUrl, scope: "read_only" }).success, false, "read-only with every write allowed");
  assert.equal(Manifest.safeParse({ baseUrl, scope: "read_only", writes: "none", testAccounts: "sign-up" }).success, false);
  assert.equal(Manifest.safeParse({ baseUrl, scope: "functional", writes: "none" }).success, false);
  assert.equal(Manifest.safeParse({ baseUrl, scope: "everything", writes: "none" }).success, false);
  // A stated scope gives safeguards, confined or not.
  for (const writes of ["all", ["POST /contact"]] as const) {
    assert.equal(Safeguards.of(Manifest.parse({ baseUrl, confine: true, writes, scope: "functional" }))?.scope, "functional");
  }
  assert.equal(Safeguards.of(Manifest.parse({ baseUrl, confine: true, writes: "none", scope: "read_only" }))?.scope, "read_only");
  assert.equal(Safeguards.of(Manifest.parse({ baseUrl, confine: true, writes: "all", testAccounts: "sign-up", scope: "functional" }))?.scope, "functional");
});

test("read-only: a search form sent with GET is used; a form sent with POST is not, by click or by Enter, and the scenario ends as couldn't test", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/search") return page(response, `<title>Results</title><h1>Results for ${hit.query.length > 0 ? "the query" : "nothing"}</h1>`);
    page(response, `<title>Home</title><h1>Home</h1>
      <form method="get" action="/search" role="search"><label>Search <input name="q"></label><button>Search</button></form>
      <form method="post" action="/newsletter"><label>Your name <input name="name"></label><button>Subscribe</button></form>
      <form action="/feedback" method="get"><button formmethod="post" formaction="/feedback">Send feedback</button></form>`);
  });
  try {
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY);
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    assert.equal((await s.run("fill", { element: field("Search"), text: "lamps" })).ok, true);
    const searched = await s.run("press", { element: field("Search"), key: "Enter" });
    assert.equal(searched.ok, true, searched.output);
    assert.ok(app.hits.some((h) => h.method === "GET" && h.path === "/search" && h.query === "?q=lamps"), "the GET search was sent");
    assert.equal((await s.close()).safeguards?.stop, undefined);

    const attempts: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<{ ok: boolean; output: string }>][] = [
      ["click", (s) => s.run("click", { element: button("Subscribe") })],
      // Enter in a field of a POST form submits it.
      ["Enter", (s) => s.run("press", { element: field("Your name"), key: "Enter" })],
      // A button that sends its form with POST although the form says GET.
      ["formmethod", (s) => s.run("click", { element: button("Send feedback") })],
    ];
    for (const [how, attempt] of attempts) {
      const t = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [one]);
      await t.run("navigate", { path: "/" });
      await t.run("fill", { element: field("Your name"), text: "Test" });
      const refused = await attempt(t);
      assert.equal(refused.ok, false, how);
      assert.match(refused.output, /submit a form with POST, which is a write, and this test is read-only/);
      assert.equal(lastStep(t.session).failure, "refused");
      // A refused action ends the scenario: what the run would see without it says nothing about the requirement.
      assert.equal((await t.run("navigate", { path: "/" })).ok, false, `${how}: nothing more is done`);
      const result = await t.close();
      assert.equal(result.verdict, "blocked", how);
      assert.match(result.reason, unchecked("a safeguard stopped one of the run's actions (it refused a write, in a read-only test)"));
      assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), ["read-only-write"]);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was sent with POST");
  } finally {
    app.close();
  }
});

test("read-only: a write the page sends when the run clicks is stopped by the request filter, and the scenario can neither fail nor pass", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Saved</title><h1>Saved items</h1><p data-testid="note">Not saved</p>
      <button type="button" onclick="fetch('/saved', { method: 'POST', body: 'x' }).then(() => { document.querySelector('[data-testid=note]').textContent = 'Saved'; }).catch(() => {})">Save</button>`);
  });
  const saved: Assertion = { id: "A1", description: "saved", kind: "text_equals", expected: { literal: "Saved" }, requirementId: "R1" };
  try {
    // Without safeguards the request filter refuses the click's write all the same, with no word of it, and the
    // comparison that follows is a trusted failure: what the page shows is what it shows without that write.
    const plain = await open(app.baseUrl, undefined, { writes: "none" }, {}, [saved]);
    await plain.run("navigate", { path: "/" });
    assert.equal((await plain.run("click", { element: button("Save") })).ok, true);
    await plain.run("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "note" } });
    assert.equal((await plain.close()).verdict, "failed");

    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [saved]);
    await s.run("navigate", { path: "/" });
    const clicked = await s.run("click", { element: button("Save") });
    assert.equal(clicked.ok, false, clicked.output);
    assert.match(clicked.output, /a safeguard stopped one of the run's actions \(it stopped a write, in a read-only test: POST \/saved\)/);
    const checked = await s.run("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "note" } });
    assert.equal(checked.ok, false, "nothing is compared once a safeguard has stopped the scenario");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.deepEqual(result.assertionResults, []);
    assert.deepEqual(result.safeguards?.interference, [{ kind: "read-only-write", scenario: "S1", attempt: "first", step: 2, tool: "click", request: { method: "POST", path: "/saved" } }]);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), []);
  } finally {
    app.close();
  }
});

// ---- pacing (S5) -----------------------------------------------------------------------------------------------

test("the pace: bursts of 10, then 2 a second on average; actions waiting together each get their own slot", async () => {
  assert.deepEqual(PACING, { perSecond: 2, burst: 10 });
  let now = 0;
  const pacer = new Pacer(PACING.perSecond, PACING.burst, () => now, async (ms) => {
    now += ms;
  });
  const starts: number[] = [];
  for (let i = 0; i < 14; i++) {
    await pacer.take();
    starts.push(now);
  }
  assert.deepEqual(starts, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 500, 1000, 1500, 2000]);
  // A pause refills the bucket, at the same rate.
  now += 3_000;
  const after: number[] = [];
  for (let i = 0; i < 8; i++) {
    await pacer.take();
    after.push(now - 5_000);
  }
  assert.deepEqual(after, [0, 0, 0, 0, 0, 0, 500, 1000], "three seconds bought back six slots");

  // Callers that wait at the same moment are spaced, not released together.
  const waits: number[] = [];
  const shared = new Pacer(2, 1, () => 0, async (ms) => {
    waits.push(ms);
  });
  await Promise.all([shared.take(), shared.take(), shared.take()]);
  assert.deepEqual(waits, [500, 1000]);
});

test("actions wait for their slot in real time; what the page loads to show itself is neither delayed nor counted", async () => {
  const app = await site((hit, response) => {
    if (hit.path.startsWith("/img/")) {
      response.writeHead(200, { "content-type": "image/png" });
      return response.end(PNG);
    }
    if (hit.path === "/style.css") {
      response.writeHead(200, { "content-type": "text/css" });
      return response.end("h1 { color: black }");
    }
    if (hit.path === "/app.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      return response.end("fetch('/data').then((r) => r.text()).then((t) => { document.querySelector('#data').textContent = t; });");
    }
    if (hit.path === "/data") return void response.end("loaded");
    const images = Array.from({ length: 30 }, (_, i) => `<img alt="" width="1" height="1" src="/img/${i}.png">`).join("");
    page(response, `<title>Gallery</title><link rel="stylesheet" href="/style.css"><h1>Gallery</h1><p id="data"></p>${images}<script src="/app.js"></script>`);
  });
  try {
    for (const scope of ["read_only", "functional"] as const) {
      const safeguards = new Safeguards(scope);
      const s = await open(app.baseUrl, safeguards, scope === "read_only" ? READ_ONLY : FUNCTIONAL);
      try {
        // The burst is spent: the next action has to wait for its slot.
        for (let i = 0; i < PACING.burst; i++) await safeguards.pacer.take();
        const from = app.hits.length;
        const counted = safeguards.record.actions;
        const asked = Date.now();
        const opened = await s.run("navigate", { path: "/" });
        assert.equal(opened.ok, true, opened.output);
        const hits = app.hits.slice(from);
        const document = hits.find((h) => h.path === "/")!;
        assert.ok(document.at - asked >= 400, `${scope}: the navigation waited for its slot (${document.at - asked} ms)`);
        const loaded = hits.filter((h) => h.path !== "/");
        assert.equal(loaded.filter((h) => h.path.startsWith("/img/")).length, 30, "every image was loaded");
        assert.ok(["/style.css", "/app.js", "/data"].every((p) => loaded.some((h) => h.path === p)), "the stylesheet, the script and the page's own request were loaded");
        const last = Math.max(...loaded.map((h) => h.at));
        assert.ok(last - document.at < 1_500, `${scope}: the page's 33 resources arrived within ${last - document.at} ms of the page, not paced at 2 a second`);
        assert.equal(await s.session.page.evaluate("document.querySelector('#data').textContent"), "loaded");
        assert.equal(safeguards.record.actions - counted, 1, "only the navigation was counted");
        assert.deepEqual(safeguards.record.created.submissions, [], "loading a page submitted nothing");
      } finally {
        await s.close();
      }
    }
  } finally {
    app.close();
  }
});

test("one pace for the whole run: a guard's actions are spaced 500 ms apart once a burst of 10 is spent", async () => {
  const safeguards = new Safeguards("read_only");
  // A reading is preceded by a look at the page for a bot challenge: this page shows none.
  const session = { baseUrl: "http://127.0.0.1:9", scenario: { id: "S1" }, steps: [], page: { evaluate: async () => "" } } as unknown as Session;
  const guards = [new SessionGuard(safeguards, session, "first"), new SessionGuard(safeguards, session, "repeat")];
  const start = Date.now();
  const at: number[] = [];
  await Promise.all(
    Array.from({ length: 13 }, async (_, i) => {
      await guards[i % 2]!.before("navigate", { path: `/p/${i}` });
      at.push(Date.now() - start);
    }),
  );
  at.sort((a, b) => a - b);
  assert.ok(at[9]! < 200, `the first ten went at once (${at.slice(0, 10).join(", ")})`);
  assert.ok(at[10]! >= 450 && at[11]! >= 950 && at[12]! >= 1_450, `then one every 500 ms (${at.slice(10).join(", ")})`);
  // Reading and checking are not actions on the website.
  const before = safeguards.record.actions;
  await guards[0]!.before("observe", { name: "x" });
  await guards[0]!.before("check", { assertionId: "A1" });
  assert.equal(safeguards.record.actions, before);
});

// ---- stop when the website says no (S6) ---------------------------------------------------------------------

test("5 refusals within 10 seconds end the run as couldn't test, never failed; the window slides", () => {
  assert.deepEqual(REFUSALS, { count: 5, withinMs: 10_000 });
  let now = 0;
  const safeguards = new Safeguards("read_only", undefined, { now: () => now });
  for (const at of [0, 1_000, 2_000, 3_000]) {
    now = at;
    safeguards.noteRefusal(503, {});
  }
  now = 10_500;
  safeguards.noteRefusal(429, {});
  assert.equal(stopOf(safeguards), undefined, "the first refusal fell out of the window");
  now = 11_000;
  safeguards.noteRefusal(403, {});
  now = 11_500;
  safeguards.noteRefusal(500, {});
  now = 12_000;
  safeguards.noteRefusal(502, {});
  assert.equal(stopOf(safeguards)?.kind, "website-refused");
  assert.equal(stopOf(safeguards)?.words, "the website refused automated access");
  assert.equal(stopOf(safeguards)?.run, true);
  assert.equal(safeguards.record.refusals, 8);
});

test("a session's first look is at the page the run was given, and a refusal of it counts once however many sessions open", async () => {
  // The home page refuses every visitor; the page the run was given answers. Then the start page refuses too.
  let startRefuses = false;
  const app = await site((hit, response) => page(response, "<title>Page</title><h1>Page</h1>", hit.path === "/" ? 403 : startRefuses ? 403 : 200));
  const safeguards = quick("read_only");
  const opened: Awaited<ReturnType<typeof open>>[] = [];
  try {
    for (let i = 0; i < REFUSALS.count; i++) opened.push(await open(app.baseUrl, safeguards, { ...READ_ONLY, startPath: "/guides/start?lang=en" }));
    assert.deepEqual(app.hits.filter((hit) => hit.path === "/").map((hit) => hit.method), [], "the home page was never asked for");
    assert.equal(app.hits.filter((hit) => hit.path === "/guides/start" && hit.query === "?lang=en").length, REFUSALS.count);
    assert.equal(safeguards.record.refusals, 0);
    startRefuses = true;
    for (let i = 0; i < REFUSALS.count; i++) opened.push(await open(app.baseUrl, safeguards, { ...READ_ONLY, startPath: "/guides/start?lang=en" }));
    assert.equal(safeguards.record.refusals, 1, "the same page refusing each session's first look counts once in the window");
    assert.equal(stopOf(safeguards), undefined);
  } finally {
    for (const s of opened) await s.close();
    app.close();
  }
});

test("page loads answered with 503 end the run; the scenario is couldn't test even after a mismatch, and nothing more is sent", async () => {
  const app = await site((hit, response) => page(response, "<title>Busy</title><h1>Busy</h1>", hit.path === "/" ? 200 : 503));
  const safeguards = quick("read_only");
  const s = await open(app.baseUrl, safeguards, READ_ONLY, {}, [one]);
  try {
    // A comparison recorded before the website said no does not make the scenario a failure.
    s.session.assertionResults.push({ assertionId: "A1", expected: 1, actual: 2, pass: false, target: { source: "page", by: "text", value: "x" } });
    for (let i = 0; i < REFUSALS.count; i++) await s.run("navigate", { path: `/busy/${i}` });
    assert.equal(stopOf(safeguards)?.kind, "website-refused");
    assert.match(lastStep(s.session).summary, /^STOPPED by a safeguard: the website refused automated access/);
    const sent = app.hits.length;
    const next = await s.run("navigate", { path: "/busy/again" });
    assert.equal(next.ok, false);
    assert.equal(lastStep(s.session).failure, "refused");
    assert.equal(app.hits.length, sent, "nothing more was sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, /^Not checked: A1\. Couldn't test: the website refused automated access \(5 answers of 403, 429 or 5xx within 10 seconds, the last 503\)\. What the scenario compared is set aside: it says nothing about whether the requirement is met\.$/);
    assert.equal(result.safeguards?.stop?.kind, "website-refused");
    // The comparison is kept apart, not among the result's comparisons: it is not evidence.
    assert.deepEqual(result.assertionResults, []);
    assert.deepEqual(result.safeguards?.setAside?.map((r) => [r.assertionId, r.pass]), [["A1", false]]);
    // Another scenario of the same run stops at its first step.
    const other = await open(app.baseUrl, safeguards, READ_ONLY);
    assert.equal((await other.run("navigate", { path: "/" })).ok, false);
    assert.equal((await other.close()).verdict, "blocked");
    assert.equal(app.hits.filter((h) => h.path === "/" && h.method === "GET").length, 1, "the other scenario did not even take its first look at the website");
  } finally {
    app.close();
  }
});

test("refusals of requests the run's own action set off count; broken images and other origins' failures do not", async () => {
  const third = await site((_hit, response) => page(response, "", 503));
  const app = await site((hit, response) => {
    if (hit.path.startsWith("/broken/")) return page(response, "", 500);
    if (hit.path.startsWith("/api/items/")) return page(response, "", 429);
    page(response, `<title>Items</title><h1>Items</h1>
      ${Array.from({ length: 8 }, (_, i) => `<img alt="" src="/broken/${i}.png">`).join("")}
      <script src="${third.baseUrl}/tag.js"></script>
      <script>fetch("${third.baseUrl}/collect", { mode: "no-cors" }).catch(() => {});</script>
      <button type="button" onclick="for (let i = 0; i < 5; i++) fetch('/api/items/' + i).catch(() => {})">Load items</button>`);
  });
  const safeguards = quick("read_only");
  const s = await open(app.baseUrl, safeguards, { ...READ_ONLY, thirdPartyAssets: true });
  // The other origin is a local address, which the request filter never lets the page reach. Here it answers in its
  // place, as a third party that fails would.
  await s.session.context.route(`${third.baseUrl}/**`, (route) => route.fulfill({ status: 503, body: "" }));
  const answered: string[] = [];
  s.session.context.on("response", (response) => {
    if (response.status() >= 500) answered.push(new URL(response.url()).origin === app.baseUrl ? "own" : "other");
  });
  try {
    await s.run("navigate", { path: "/" });
    await s.run("navigate", { path: "/?again" });
    assert.ok(answered.filter((a) => a === "own").length >= 16, `the broken images were answered with 500 (${answered.length})`);
    assert.ok(answered.includes("other"), "the third party was answered with 503");
    assert.equal(safeguards.record.refusals, 0, "none of them counts");
    assert.equal(stopOf(safeguards), undefined);
    // The page's own requests that the run's click sets off do count.
    await s.run("click", { element: button("Load items") });
    assert.equal(stopOf(safeguards)?.kind, "website-refused");
    assert.equal((await s.close()).verdict, "blocked");
  } finally {
    app.close();
    third.close();
  }
});

test("what a page asks for while it loads is its own: a widget answered with 500 on every page load counts for nothing", async () => {
  const app = await site((hit, response) => {
    if (hit.path.startsWith("/api/widget")) return page(response, "", 500);
    page(response, `<title>Items</title><h1>Items</h1><script>fetch('/api/widget').catch(() => {})</script>
      <button type="button" onclick="for (let i = 0; i < 5; i++) fetch('/api/widget/' + i).catch(() => {})">Load the widget</button>`);
  });
  const safeguards = quick("read_only");
  const s = await open(app.baseUrl, safeguards, READ_ONLY);
  const loads = REFUSALS.count + 1;
  let answered = 0;
  let reached = () => {};
  const all = new Promise<void>((resolve) => (reached = resolve));
  s.session.context.on("response", (response) => {
    if (response.url().endsWith("/api/widget") && response.status() === 500 && ++answered === loads) reached();
  });
  try {
    for (let i = 0; i < loads; i++) assert.equal((await s.run("navigate", { path: `/items/${i}` })).ok, true);
    await all;
    assert.equal(safeguards.record.refusals, 0, "the page asked by itself, as it loaded");
    assert.equal(stopOf(safeguards), undefined);
    // What the run's own click makes the page ask for is the run's doing, and counts.
    await s.run("click", { element: button("Load the widget") });
    assert.equal(stopOf(safeguards)?.kind, "website-refused");
    assert.equal((await s.close()).verdict, "blocked");
  } finally {
    app.close();
  }
});

test("a page the website answered with 429 is not the application's page: nothing read on it is evidence, and the scenario ends as couldn't test", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/basket") return page(response, `<title>Too many requests</title><h1>Too many requests</h1><p data-testid="total">0</p>`, 429);
    if (hit.path === "/later") return page(response, `<title>Unavailable</title><h1>Unavailable</h1><p data-testid="total">0</p>`, 503);
    page(response, "<title>Home</title><h1>Home</h1>");
  });
  const total: Assertion = { id: "A1", description: "the total", kind: "number_equals", expected: { literal: 30 }, requirementId: "R1" };
  const read = { assertionId: "A1", target: { source: "page", by: "testid", value: "total" } };
  try {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY, {}, [total]);
    const opened = await s.run("navigate", { path: "/basket" });
    assert.match(opened.output, /^STOPPED by a safeguard: the website refused a page or a request the run needed \(it answered a page load with 429 Too Many Requests\)/);
    const checked = await s.run("check", read);
    assert.equal(checked.ok, false);
    assert.equal(lastStep(s.session).failure, "refused");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unchecked("the website refused a page or a request the run needed (it answered a page load with 429 Too Many Requests)"));
    assert.deepEqual(result.assertionResults, []);
    assert.equal(result.safeguards?.stop?.kind, "page-refused");
    assert.equal(result.safeguards?.stop?.run, false);
    assert.equal(stopOf(safeguards), undefined, "one refused page does not end the run");
    assert.equal(safeguards.record.refusals, 1, "it counts towards the run's end");
    // A page answered with a 5xx keeps what it always did: it counts towards the run's end, and only that.
    const other = await open(app.baseUrl, safeguards, READ_ONLY, {}, [total]);
    assert.equal((await other.run("navigate", { path: "/later" })).ok, true);
    assert.equal((await other.run("check", read)).ok, true);
    assert.equal(other.session.assertionResults.length, 1);
    assert.equal((await other.close()).safeguards?.stop, undefined);
    assert.equal(safeguards.record.refusals, 2);
  } finally {
    app.close();
  }
});

test("a bot challenge on a loaded page ends the run as couldn't test; a challenge is never solved", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/wait") return page(response, `<title>Just a moment...</title><div id="challenge-running">Checking</div>`, 403);
    if (hit.path === "/marked") return page(response, "<title>Hello</title><h1>Hello</h1>", 403, { "cf-mitigated": "challenge" });
    page(response, "<title>Home</title><h1>Home</h1>");
  });
  try {
    for (const where of ["/wait", "/marked"]) {
      const safeguards = quick("functional");
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      await s.run("navigate", { path: "/" });
      assert.equal(stopOf(safeguards), undefined);
      const opened = await s.run("navigate", { path: where });
      assert.match(opened.output, /^STOPPED by a safeguard: the website refused automated access/);
      assert.equal(stopOf(safeguards)?.kind, "bot-challenge");
      assert.equal(stopOf(safeguards)?.words, "the website refused automated access");
      const result = await s.close();
      assert.equal(result.verdict, "blocked");
      assert.match(result.reason, unplanned("the website refused automated access"));
    }
  } finally {
    app.close();
  }
});

test("a bot challenge shown after the last look is found before anything is read from the page, and after a step that failed", async () => {
  const app = await site((_hit, response) => page(response, "<title>Home</title><h1>Welcome</h1>"));
  // The page changes by itself after the run's last look, as a challenge shown late does.
  const challenge = `document.title = "Hold on"; document.body.innerHTML = "<h1>Please verify you are human</h1><p>Press and hold the button.</p>"`;
  const gone: Assertion = { id: "A1", description: "the welcome is gone", kind: "absent", requirementId: "R1" };
  try {
    // Before a reading: what the challenge hides would otherwise read as absent, and pass.
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY, {}, [gone]);
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    await s.session.page.evaluate(challenge);
    const checked = await s.run("check", { assertionId: "A1", target: { source: "page", by: "text", value: "Welcome" } });
    assert.equal(checked.ok, false);
    assert.equal(stopOf(safeguards)?.kind, "bot-challenge");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unchecked("the website refused automated access"));
    assert.deepEqual(result.assertionResults, []);
    // After a step that failed, before whatever comes next: the page it left was never looked at.
    const again = quick("read_only");
    const t = await open(app.baseUrl, again, READ_ONLY);
    assert.equal((await t.run("navigate", { path: "/" })).ok, true);
    await t.session.page.evaluate(challenge);
    const failed = await t.run("fill", { element: { by: "role", role: "heading", value: "Please verify you are human" }, text: "x" });
    assert.equal(failed.ok, false);
    assert.equal(stopOf(again), undefined, "not yet looked at");
    const finished = await t.run("finish", { outcome: "completed", reason: "done" });
    assert.equal(finished.ok, false);
    assert.equal(stopOf(again)?.kind, "bot-challenge");
    assert.equal((await t.close()).verdict, "blocked");
  } finally {
    app.close();
  }
});

test("challenges are found by general markers and words, and a page that only mentions one is not a challenge", async () => {
  const long = "This article explains how a website can verify you are human without a puzzle. ".repeat(60);
  const pages: Record<string, string> = {
    "/recaptcha": `<title>Contact</title><form><iframe title="reCAPTCHA" width="304" height="78" src="https://www.google.com/recaptcha/api2/anchor?k=abc&size=normal"></iframe></form>`,
    "/hcaptcha": `<title>Sign in</title><iframe width="300" height="80" src="https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox"></iframe>`,
    "/turnstile": `<title>Sign in</title><div class="cf-turnstile" data-sitekey="0x4AAA"></div>`,
    "/words": `<title>Hold on</title><h1>Please verify you are human</h1><p>Press and hold the button.</p>`,
    "/datadome": `<title>Blocked</title><iframe width="400" height="400" src="https://geo.captcha-delivery.com/captcha/?initialCid=abc"></iframe>`,
    "/invisible": `<title>Contact</title><iframe width="256" height="60" src="https://www.google.com/recaptcha/api2/anchor?k=abc&size=invisible"></iframe><h1>Contact</h1>`,
    "/interaction-only": `<title>Sign in</title><div class="cf-turnstile" data-sitekey="0x4AAA" data-appearance="interaction-only"></div>`,
    "/article": `<title>On bots</title><h1>Proving you are human</h1><p>${long}</p>`,
    "/plain": `<title>Home</title><h1>Home</h1>`,
  };
  const app = await site((hit, response) => page(response, pages[hit.path] ?? "<title>Missing</title>", pages[hit.path] ? 200 : 404));
  const s = await open(app.baseUrl, undefined, {});
  try {
    const found: Record<string, string | undefined> = {};
    for (const where of Object.keys(pages)) {
      await s.session.page.goto(`${app.baseUrl}${where}`);
      found[where] = await challengeOn(s.session.page);
    }
    assert.deepEqual(found, {
      "/recaptcha": "a reCAPTCHA challenge",
      "/hcaptcha": "an hCaptcha challenge",
      "/turnstile": "a CAPTCHA widget",
      "/words": "a page that asks to prove the visitor is human",
      "/datadome": "a DataDome challenge",
      "/invisible": undefined,
      "/interaction-only": undefined,
      "/article": undefined,
      "/plain": undefined,
    });
  } finally {
    await s.close();
    app.close();
  }
});

// ---- write limits of a functional run ---------------------------------------------------------------------------

test("functional: at most 3 test accounts in a run, each recorded by its synthetic address; then a scenario that needs one is not started", async () => {
  assert.deepEqual(WRITE_LIMITS, { accounts: 3, submissions: 20 });
  const app = await site((hit, response) => {
    if (hit.method === "POST") return page(response, "<title>Welcome</title><h1>Welcome</h1>");
    page(response, `<title>Sign up</title><h1>Sign up</h1><form method="post" action="/sign-up"><label>Email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label><button>Create account</button></form>`);
  });
  // Stated: functional. (A test environment that states no scope has no limits: see the scope test.)
  const manifest = FUNCTIONAL;
  const safeguards = new Safeguards("functional", undefined, { pacer: new Pacer(1000, 1000) });
  assert.equal(scopeOf(Manifest.parse({ baseUrl: app.baseUrl, ...manifest })), "functional");
  const s = await open(app.baseUrl, safeguards, manifest, { a: "new-account", b: "new-account", c: "new-account", d: "new-account" });
  try {
    const address = (alias: string) => (s.fixtures[alias] as { email: string }).email;
    assert.equal(address("a"), "{{secret:a.email}}", "the model sees the address as a placeholder, as before");
    // The first through the sign-up form, as a user does.
    await s.run("navigate", { path: "/sign-up" });
    await s.run("fill", { element: field("Email"), text: address("a") });
    await s.run("fill", { element: field("Password"), text: "{{secret:a.password}}" });
    const signedUp = await s.run("click", { element: button("Create account") });
    assert.equal(signedUp.ok, true, signedUp.output);
    // Two more sent directly.
    for (const alias of ["b", "c"]) assert.equal((await s.run("api_request", { method: "POST", path: "/sign-up", body: { email: address(alias), password: `{{secret:${alias}.password}}` } })).ok, true);
    const accounts = safeguards.record.created.accounts;
    assert.equal(accounts.length, 3);
    // Each by its placeholder in the test data, as everywhere else: the address itself is never on record.
    assert.deepEqual(accounts.map((a) => a.address), ["{{secret:a.email}}", "{{secret:b.email}}", "{{secret:c.email}}"]);
    assert.deepEqual(accounts.map((a) => a.step), [4, 5, 6], "each with the step that made it");
    // The fourth is not made.
    const posts = app.hits.filter((h) => h.method === "POST").length;
    const fourth = await s.run("api_request", { method: "POST", path: "/sign-up", body: { email: address("d"), password: "{{secret:d.password}}" } });
    assert.equal(fourth.ok, false);
    assert.match(fourth.output, /the run reached its limit of test accounts/);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, posts, "the fourth sign-up was not sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unplanned("the run reached its limit of test accounts"));
    assert.equal(result.safeguards?.created?.accounts.length, 3);
    // Nothing secret is on record: no password, no body, no address the run made up, in the record (which the run's
    // report prints) or the scenario's result and report.
    const madeUp = app.hits.filter((h) => h.method === "POST").flatMap((h) => decodeURIComponent(h.body).match(/releaseproof-[a-z]{10}@example\.com/g) ?? []);
    assert.equal(new Set(madeUp).size, 3, "the sign-ups did carry the made-up addresses");
    const written = [
      JSON.stringify(safeguards.record),
      await readFile(path.join(result.evidence.dir, "result.json"), "utf8"),
      await readFile(path.join(result.evidence.dir, "report.md"), "utf8"),
    ];
    const passwords = app.hits.filter((h) => h.method === "POST").flatMap((h) => decodeURIComponent(h.body).match(/Rp-[\w-]{16}-7x/g) ?? []);
    assert.equal(new Set(passwords).size, 3, "the sign-ups did carry the made-up passwords");
    for (const text of written) {
      for (const secret of [...madeUp, ...passwords]) assert.ok(!text.includes(secret), "no made-up address or password is written");
    }

    // A later scenario that needs a new account is not started.
    const later = await open(app.baseUrl, safeguards, manifest, { e: "new-account" });
    assert.equal(later.session.outcome?.kind, "blocked");
    const ended = await later.close();
    assert.equal(ended.verdict, "blocked");
    assert.match(ended.reason, unplanned("the run reached its limit of test accounts"));
    assert.deepEqual(ended.steps, []);
  } finally {
    app.close();
  }
});

test("functional: at most 20 writes in a run, a form submission counting once, each recorded by form and page path, never with its body", async () => {
  const app = await site((hit, response) => {
    if (hit.method === "POST" && hit.path === "/contact/send") return page(response, `<title>Thanks</title><h1>Thanks</h1><a href="/contact">Again</a>`);
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Contact</title><h1>Contact us</h1>
      <form method="post" action="/contact/send?ref=page"><label>Message <textarea name="message"></textarea></label><button>Send</button></form>
      <form onsubmit="event.preventDefault(); fetch('/notes', { method: 'POST', body: 'a' }); fetch('/notes/2', { method: 'PUT', body: 'b' })"><button>Save notes</button></form>
      <button type="button" onclick="fetch('/likes', { method: 'POST', body: 'l' })">Like</button>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/contact" });
    await s.run("fill", { element: field("Message"), text: "A private message" });
    assert.equal((await s.run("click", { element: button("Send") })).ok, true);
    await s.run("navigate", { path: "/contact" });
    // A form whose script sends two writes when the run submits it is one submission.
    assert.equal((await s.run("click", { element: button("Save notes") })).ok, true);
    const [form, notes] = safeguards.record.created.submissions;
    assert.deepEqual(form, { scenario: "S1", attempt: "first", step: 3, tool: "click", page: "/contact", form: "/contact/send", requests: [{ method: "POST", path: "/contact/send", status: 200 }] });
    assert.equal(notes!.requests.length, 2);
    assert.deepEqual(notes!.requests.map((r) => `${r.method} ${r.path}`), ["POST /notes", "PUT /notes/2"]);
    // A write a click makes the page send, with no form submitted, is not a submission: it is recorded, and counted
    // against the same limit.
    assert.equal((await s.run("click", { element: button("Like") })).ok, true);
    assert.equal(safeguards.record.created.submissions.length, 2);
    assert.deepEqual(safeguards.record.created.writes.map((w) => [w.step, w.tool, w.method, w.path, w.status, w.sentBy]), [[6, "click", "POST", "/likes", 204, undefined]]);
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions - 3);
    assert.ok(!JSON.stringify(safeguards.record).includes("private message"), "no body is on record");
    // Up to the limit.
    while (safeguards.submissionsLeft > 0) {
      assert.equal((await s.run("api_request", { method: "POST", path: "/contact/send", body: { message: `n${safeguards.submissionsLeft}` } })).ok, true);
    }
    assert.equal(safeguards.record.created.submissions.length + safeguards.record.created.writes.length, 20);
    const sent = app.hits.filter((h) => h.method !== "GET").length;
    await s.run("navigate", { path: "/contact" });
    const over = await s.run("click", { element: button("Send") });
    assert.equal(over.ok, false);
    assert.match(over.output, /the run reached its limit of 20 writes \(19 form submissions and 1 other writes\)/);
    assert.equal(app.hits.filter((h) => h.method !== "GET").length, sent, "the 21st was not sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unplanned("the run reached its limit of 20 writes (19 form submissions and 1 other writes)"));
  } finally {
    app.close();
  }
});

test("functional: the writes the run's actions set off stop at 20, in the words of the limit; what the pages send by themselves as they load is not among them", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Items</title><h1>Items</h1>
      <script>fetch("/collect", { method: "POST", body: "{}" }).catch(() => {})</script>
      <button type="button" onclick="fetch('/likes', { method: 'POST', body: 'l' }).catch(() => {})">Like</button>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  const posts = (path: string) => app.hits.filter((h) => h.method === "POST" && h.path === path).length;
  try {
    for (let i = 0; i < WRITE_LIMITS.submissions; i++) {
      if (i % 5 === 0) assert.equal((await s.run("navigate", { path: `/items/${i}` })).ok, true);
      assert.equal((await s.run("click", { element: button("Like") })).ok, true, `click ${i}`);
    }
    assert.equal(safeguards.submissionsLeft, 0, "each click's write counts");
    assert.equal(stopOf(safeguards), undefined);
    // A page's own write as it loads is not stopped by the run's limit, and is not counted.
    assert.equal((await s.run("navigate", { path: "/items/last" })).ok, true);
    assert.equal(posts("/collect"), 5);
    assert.equal(safeguards.pageWritesSent, 5);
    // One more write of the run's is past the limit: it is refused at the request, and the scenario ends.
    const over = await s.run("click", { element: button("Like") });
    assert.equal(over.ok, false);
    assert.match(over.output, /the run reached its limit of 20 writes \(0 form submissions and 20 other writes\)/);
    assert.equal(posts("/likes"), WRITE_LIMITS.submissions, "the 21st was not sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unplanned("the run reached its limit of 20 writes (0 form submissions and 20 other writes)"));
    assert.equal(result.safeguards?.stop?.kind, "submission-limit");
  } finally {
    app.close();
  }
});

test("functional: what a page sends by itself as it loads is recorded and not counted, and a link's ping counts as the click's write; neither is a submission; a beacon is not sent; a write the run may not send uses none", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Page</title><h1>Page</h1>
      <script>fetch('/events', { method: 'POST', body: '{}' }).catch(() => {})</script>
      <a href="/next" ping="/events/ping">Next</a>
      <button type="button" onclick="navigator.sendBeacon('/events/beacon', 'x')">Like</button>
      <button type="button" onclick="fetch('/notes', { method: 'POST', body: 'a' }).catch(() => {}); navigator.sendBeacon('/events/beacon', 'x')">Save notes</button>
      <form onsubmit="event.preventDefault(); fetch('/notes', { method: 'POST', body: 'a' }).catch(() => {}); navigator.sendBeacon('/events/beacon', 'x')"><button>Send</button></form>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  let own = 0;
  s.session.context.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/events") own += 1;
  });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await s.run("navigate", { path: `/p/${i}` })).ok, true);
    assert.equal(own, 3, "the page sent its own write on each load");
    // Opening a page is not a submission. What the page sent by itself as it loaded reached the application, so it is
    // recorded as the page's, and not counted: a website's own analytics do not use up the run's writes.
    assert.equal(safeguards.record.created.submissions.length, 0);
    assert.deepEqual(safeguards.record.created.writes.map((w) => [w.step, w.tool, `${w.method} ${w.path}`, w.sentBy]), [1, 2, 3].map((step) => [step, "the page", "POST /events", "the page itself"]));
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions);
    assert.equal(safeguards.pageWritesSent, 3);
    // A link's ping is not a submission either; it reached the application, and counts. A beacon sends nothing.
    assert.equal((await s.run("click", { element: link("Next") })).ok, true);
    assert.equal((await s.run("click", { element: button("Like") })).ok, true);
    assert.equal(safeguards.record.created.submissions.length, 0);
    const pings = safeguards.record.created.writes.filter((w) => w.path === "/events/ping");
    assert.deepEqual(pings.map((w) => [w.tool, w.sentBy]), [["click", undefined]]);
    // A write the run's click makes the page send, with no form submitted, is recorded and counted, and the beacon
    // that went with it is not sent.
    assert.equal((await s.run("click", { element: button("Save notes") })).ok, true);
    assert.equal(safeguards.record.created.submissions.length, 0);
    assert.deepEqual(safeguards.record.created.writes.filter((w) => w.path === "/notes").map((w) => [w.tool, `${w.method} ${w.path}`]), [["click", "POST /notes"]]);
    // A form the run submits is a submission: once, and without the beacon that went with it.
    assert.equal((await s.run("click", { element: button("Send") })).ok, true);
    assert.deepEqual(safeguards.record.created.submissions.map((m) => [m.tool, m.requests.map((r) => `${r.method} ${r.path}`)]), [["click", ["POST /notes"]]]);
    // A run held to safeguards takes the beacon from the page, also where the page is not confined: what it would send
    // as the page is left could not be counted.
    assert.equal(app.hits.filter((h) => h.path === "/events/beacon").length, 0, "no beacon was sent");
    // Everything that reached the application is on record. What the run's actions set off is counted; what the pages
    // sent by themselves as they loaded is not.
    const written = app.hits.filter((h) => h.method !== "GET").length;
    assert.equal(safeguards.record.created.submissions.length + safeguards.record.created.writes.length, written);
    const byPage = safeguards.record.created.writes.filter((w) => w.sentBy !== undefined).length;
    assert.equal(byPage, app.hits.filter((h) => h.method === "POST" && h.path === "/events").length);
    assert.equal(safeguards.pageWritesSent, byPage);
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions - (written - byPage));
    assert.equal(stopOf(safeguards), undefined);
    assert.equal((await s.close()).safeguards?.stop, undefined);
  } finally {
    app.close();
  }
  // A write the request filter refuses is never sent, so it uses up nothing; it ends the scenario as couldn't test.
  const other = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Notes</title><h1>Notes</h1><button type="button" onclick="fetch('/notes', { method: 'POST', body: 'a' }).catch(() => {})">Save notes</button>`);
  });
  const limited = quick("functional");
  const t = await open(other.baseUrl, limited, { scope: "functional", writes: ["POST /contact"] });
  try {
    await t.run("navigate", { path: "/" });
    const saved = await t.run("click", { element: button("Save notes") });
    assert.equal(saved.ok, false);
    assert.match(saved.output, /it stopped a request the run's settings do not allow: POST \/notes/);
    assert.equal(limited.submissionsLeft, WRITE_LIMITS.submissions);
    assert.deepEqual(other.hits.filter((h) => h.method === "POST"), []);
    const result = await t.close();
    assert.equal(result.verdict, "blocked");
    assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), ["request-filter"]);
  } finally {
    other.close();
  }
});

test("a submission past the limit that the page's script sends, as the run submits a form, is refused at the request and stops the scenario", async () => {
  // The form is sent with GET as far as its markup says, so nothing before the click can tell that it writes.
  const app = await site((_hit, response) => page(response, `<title>Notes</title><h1>Notes</h1><form onsubmit="event.preventDefault(); fetch('/notes', { method: 'POST', body: 'x' })"><button>Save</button></form>`));
  const safeguards = quick("functional");
  for (let i = 0; i < WRITE_LIMITS.submissions; i++) safeguards.admitSubmission({ scenario: "S0", attempt: "first", step: 1, tool: "click", requests: [] });
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/" });
    const saved = await s.run("click", { element: button("Save") });
    assert.equal(saved.ok, false);
    assert.match(saved.output, /the run reached its limit of 20 writes \(20 form submissions and 0 other writes\)/);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, 0);
    assert.equal((await s.close()).verdict, "blocked");
  } finally {
    app.close();
  }
});

// ---- payments ----------------------------------------------------------------------------------------------------

test("every published test card number passes the card check", () => {
  for (const [provider, numbers] of Object.entries(TEST_CARDS)) for (const n of numbers) assert.ok(luhn(n), `${provider} ${n}`);
});

test("payments: card details only where the page shows a provider's test mode, and only published test numbers", async () => {
  const form = (inside: string) => `<form method="post" action="/pay">${inside}<label>Card number <input name="cardnumber" autocomplete="cc-number"></label><label>CVC <input name="cvc"></label><button>Pay now</button></form>`;
  const pages: Record<string, string> = {
    "/real": `<title>Pay</title><h1>Pay</h1>${form("")}`,
    "/test": `<title>Pay</title><h1>Pay</h1>${form("<p>Test mode: payments here are simulated. Use the test card 4242 4242 4242 4242.</p>")}`,
    // The same words, elsewhere on the page than the form that takes the card: they say nothing about that form.
    "/elsewhere": `<title>Pay</title><h1>Pay</h1><aside><p>Demo mode: see how our test cards work.</p><p>4242 4242 4242 4242</p></aside>${form("")}`,
    "/provider": `<title>Pay</title><h1>Pay</h1><script>window.paymentsKey = "pk_test_TYooMQauvdEDq54NiTphI7jx";</script>${form("")}`,
    "/live": `<title>Pay</title><h1>Pay</h1><script>window.paymentsKey = "pk_live_51Habcdefghijklmnop";</script>${form("<p>Test mode</p>")}`,
    "/review": `<title>Review</title><h1>Review</h1><form method="post" action="/confirm"><button>Place order</button></form>`,
  };
  const app = await site((hit, response) => page(response, hit.method === "POST" ? "<title>Paid</title><h1>Paid</h1>" : (pages[hit.path] ?? "<title>Missing</title>")));
  const safeguards = quick("functional");
  const typeCard = async (where: string, number: string) => {
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await s.run("navigate", { path: where });
    return { s, typed: await s.run("fill", { element: field("Card number"), text: number }) };
  };
  try {
    // No test mode: entering card details is a real payment, and the scenario stops as couldn't test.
    for (const where of ["/real", "/live", "/elsewhere"]) {
      const { s, typed } = await typeCard(where, "4242 4242 4242 4242");
      assert.equal(typed.ok, false, where);
      assert.match(typed.output, /a real payment would be needed/);
      const result = await s.close();
      assert.equal(result.verdict, "blocked");
      assert.match(result.reason, unplanned("a real payment would be needed"));
      assert.equal(result.safeguards?.stop?.kind, "real-payment", where);
      assert.equal(result.safeguards?.stop?.run, false, "only the scenario ends");
    }
    // A button that pays, on a page with no test mode.
    const review = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await review.run("navigate", { path: "/review" });
    assert.equal((await review.run("click", { element: button("Place order") })).ok, false);
    assert.match((await review.close()).reason, unplanned("a real payment would be needed"));

    // Test mode shown in the form's own words: a number that is not a published test number is refused, and that
    // ends the scenario as couldn't test.
    const refused = await typeCard("/test", "4539 1488 0343 6467");
    assert.equal(refused.typed.ok, false);
    assert.match(refused.typed.output, /not a published test card number/);
    const refusedResult = await refused.s.close();
    assert.equal(refusedResult.verdict, "blocked");
    assert.deepEqual(refusedResult.safeguards?.interference?.map((i) => i.kind), ["card-number"]);
    // The test card is entered, and paid with.
    const test = await typeCard("/test", "4242 4242 4242 4242");
    assert.equal(test.typed.ok, true, test.typed.output);
    assert.equal((await test.s.run("fill", { element: field("CVC"), text: "123" })).ok, true);
    assert.equal((await test.s.run("click", { element: button("Pay now") })).ok, true);
    assert.equal((await test.s.close()).safeguards?.stop, undefined);
    assert.equal(app.hits.filter((h) => h.method === "POST" && h.path === "/pay").length, 1);

    // A provider's test key on the page: only that provider's test numbers.
    const other = await typeCard("/provider", "4005519200000004");
    assert.equal(other.typed.ok, false, "another provider's test number");
    await other.s.close();
    const own = await typeCard("/provider", "4000056655665556");
    assert.equal(own.typed.ok, true, own.typed.output);
    // And a card number is never sent directly.
    assert.equal((await own.s.run("api_request", { method: "POST", path: "/pay", body: { card: "4242424242424242" } })).ok, false);
    await own.s.close();
  } finally {
    app.close();
  }
});

test("payments: a form that says only “Test mode” is a test one, and the demonstration shop's payment form says itself that its payments are simulated", async () => {
  const card = `<label>Card number <input name="card"></label><button>Pay now</button>`;
  // The shop's own form, from its source: its words and its fields, without the action and what is written in braces.
  const source = await readFile(path.join(import.meta.dirname, "..", "..", "..", "apps", "shop", "app", "checkout", "page.tsx"), "utf8");
  const [, inside] = /<form action=\{payAction\}>([\s\S]*?)<\/form>/.exec(source) ?? [];
  assert.equal(typeof inside, "string", "the shop's payment form is found in its source");
  const shop = inside!.replaceAll("className=", "class=").replaceAll("htmlFor=", "for=").replace(/\{[^{}]*\}/g, "");
  const pages: Record<string, string> = {
    "/words": `<form method="post" action="/pay"><p>Test mode</p>${card}</form>`,
    "/other-words": `<form method="post" action="/pay"><p>This is a test.</p>${card}</form>`,
    "/shop": `<form method="post" action="/pay">${shop}</form>`,
  };
  const app = await site((hit, response) => page(response, `<title>Pay</title><h1>Pay</h1>${pages[hit.path] ?? ""}`));
  const safeguards = quick("functional");
  try {
    for (const [where, taken] of [["/words", true], ["/other-words", false], ["/shop", true]] as const) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      await s.run("navigate", { path: where });
      const typed = await s.run("fill", { element: field("Card number"), text: "4242 4242 4242 4242" });
      await s.close();
      assert.equal(typed.ok, taken, `${where}: ${typed.output}`);
    }
  } finally {
    app.close();
  }
});

// ---- messages to other people, and removals -----------------------------------------------------------------

test("nothing is sent to an address the run did not make: invitations, shares, messages to someone else", async () => {
  const pages: Record<string, string> = {
    "/invite": `<title>Invite</title><h1>Invite</h1><form method="post" action="/invitations"><label>Friend's email <input type="email" name="friend_email"></label><button>Send invite</button></form>`,
    "/listing": `<title>Listing</title><h1>Listing</h1><form method="post" action="/messages"><input type="hidden" name="to" value="owner@listing.invalid"><label>Your message <textarea name="body"></textarea></label><button>Send message</button></form><button type="button">Share with a friend</button>
      <label>Attach <input type="file" aria-label="Send to a friend"></label><label>Then <select><option>Keep it</option><option>Invite a friend</option></select></label>`,
    "/contact": `<title>Contact</title><h1>Contact us</h1><form method="post" action="/contact"><label>Message <textarea name="body"></textarea></label><button>Send</button></form>`,
  };
  const app = await site((hit, response) => page(response, hit.method === "POST" ? "<title>Sent</title><h1>Sent</h1>" : (pages[hit.path] ?? "")));
  const safeguards = quick("functional");
  const attempts: [string, string, (s: Awaited<ReturnType<typeof open>>) => Promise<{ ok: boolean; output: string }>, RegExp, string][] = [
    ["typing a stranger's address", "/invite", (s) => s.run("fill", { element: field("Friend's email"), text: "someone@mail.invalid" }), /an e-mail address this run did not make/, "foreign-address"],
    ["an invitation", "/invite", (s) => s.run("click", { element: button("Send invite") }), /send something to another person/, "sends-to-others"],
    ["a message to the owner", "/listing", (s) => s.run("click", { element: button("Send message") }), /would send to an address the run did not make/, "sends-to-others"],
    ["a share", "/listing", (s) => s.run("click", { element: button("Share with a friend") }), /send something to another person/, "sends-to-others"],
    ["a file for a friend", "/listing", (s) => s.run("upload", { element: { by: "label", value: "Send to a friend" }, files: [{ name: "a.txt", kind: "text" }] }), /send something to another person/, "sends-to-others"],
    ["a choice that invites", "/listing", (s) => s.run("select", { element: { by: "label", value: "Then" }, option: "Invite a friend" }), /send something to another person/, "sends-to-others"],
  ];
  try {
    for (const [what, where, attempt, says, kind] of attempts) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      await s.run("navigate", { path: where });
      const refused = await attempt(s);
      assert.equal(refused.ok, false, what);
      assert.match(refused.output, says, what);
      const result = await s.close();
      assert.equal(result.verdict, "blocked", what);
      assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), [kind], what);
    }
    assert.deepEqual(app.hits.filter((h) => h.method === "POST"), [], "nothing was sent");
    // A message to the website itself is a form like any other.
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await s.run("navigate", { path: "/contact" });
    await s.run("fill", { element: field("Message"), text: "Hello" });
    assert.equal((await s.run("click", { element: button("Send") })).ok, true);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, 1);
    assert.equal(s.session.outcome, undefined);
    await s.close();
  } finally {
    app.close();
  }
});

test("nothing is deleted or cancelled, under any name, since the run cannot tell that it made it; closing a dialog, clearing a filter and opening a page are fine", async () => {
  const app = await site((hit, response) => {
    // Opening a page that names a cancellation only shows what would be cancelled; its form would cancel.
    if (hit.method === "GET" && hit.path === "/lists/7/cancel") return page(response, `<title>Cancel?</title><h1>Cancel this list?</h1><form method="post" action="/lists/7/cancel"><button>Yes</button></form>`);
    if (hit.method === "GET" && hit.path === "/booking") return page(response, `<title>Booking</title><h1>Booking</h1><button type="button" onclick="fetch('/bookings/3', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ booking: { status: 'cancelled' } }) }).catch(() => {})">Cancel</button>`);
    if (hit.method !== "GET" || /unsubscribe|confirm|query=|operationName=/.test(hit.path + hit.query)) return void response.writeHead(204).end();
    page(response, `<title>Account</title><h1>Account</h1>
      <form method="post" action="/account/close"><button>Close my account</button></form>
      <form method="post" action="/lists/7"><button>Delete</button></form>
      <form method="post" action="/lists/8"><input type="hidden" name="_method" value="delete"><button aria-label="Trash">x</button></form>
      <form method="post" action="/lists/9"><input type="hidden" name="_method" value="DELETE"><button>Tidy</button></form>
      <a href="/lists/7/cancel">Back out of it</a>
      <button type="button">Remove selection</button>
      <button type="button">Remove saved search</button>
      <button type="button" onclick="fetch('/items/1', { method: 'DELETE' }).catch(() => {})">Tidy up</button>
      <button type="button" onclick="fetch('/items/2', { method: 'POST', headers: { 'X-HTTP-Method-Override': 'DELETE' } }).catch(() => {})">Tidy more</button>
      <button type="button" onclick="fetch('/items/3?_method=delete', { method: 'POST' }).catch(() => {})">Tidy again</button>
      <button type="button" onclick="fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'Tidy', query: 'mutation Tidy($id: ID!) { gone: deleteItem(id: $id) { id } }', variables: { id: 4 } }) }).catch(() => {})">Tidy by query</button>
      <button type="button" onclick="fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'cancelBooking', query: 'mutation cancelBooking { done }' }) }).catch(() => {})">Tidy by name</button>
      <button type="button" onclick="fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'DeleteOrder', variables: { id: 5 }, extensions: { persistedQuery: { version: 1, sha256Hash: 'abc' } } }) }).catch(() => {})">Tidy by stored query</button>
      <button type="button" onclick="fetch('/graphql?operationName=DeleteOrder&amp;extensions=' + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: 'abc' } }))).catch(() => {})">Tidy by stored query in the address</button>
      <button type="button" onclick="fetch('/orders/7', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: { status: 'cancelled' } }) }).catch(() => {})">Tidy the order</button>
      <label>Bulk <select><option>Choose</option><option>Delete selected</option></select></label>
      <label>Then <select><option>Keep</option><option>Cancel</option></select></label>
      <dialog open id="d"><p>Details</p><button type="button" onclick="document.getElementById('d').close()">Cancel</button></dialog>
      <a href="/account?filters=">Remove filters</a>`);
  });
  const safeguards = quick("functional");
  const attempts: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<{ ok: boolean; output: string }>][] = [
    ["Close my account", (s) => s.run("click", { element: button("Close my account") })],
    ["Delete", (s) => s.run("click", { element: button("Delete") })],
    ["an icon that trashes, by an overriding field", (s) => s.run("click", { element: button("Trash") })],
    ["an overriding field alone", (s) => s.run("click", { element: button("Tidy") })],
    ["the form of a page a link opened, sent to an address that cancels", async (s) => {
      assert.equal((await s.run("click", { element: link("Back out of it") })).ok, true, "opening it is a read");
      return s.run("click", { element: button("Yes") });
    }],
    ["Remove selection", (s) => s.run("click", { element: button("Remove selection") })],
    ["Remove saved search", (s) => s.run("click", { element: button("Remove saved search") })],
    ["a choice that deletes", (s) => s.run("select", { element: { by: "label", value: "Bulk" }, option: "Delete selected" })],
    // A choice never only closes a dialog.
    ["a choice that cancels", (s) => s.run("select", { element: { by: "label", value: "Then" }, option: "Cancel" })],
    // Opening these acts.
    ["an address that unsubscribes", (s) => s.run("navigate", { path: "/newsletter/unsubscribe" })],
    ["an address that confirms an account's deletion", (s) => s.run("navigate", { path: "/account/delete/confirm?token=abc123" })],
    ["a DELETE sent directly", (s) => s.run("api_request", { method: "DELETE", path: "/items/1" })],
    ["a DELETE under another name, sent directly", (s) => s.run("api_request", { method: "POST", path: "/items/1", body: { _method: "delete" } })],
    ["a cancellation sent directly", (s) => s.run("api_request", { method: "PATCH", path: "/orders/7", body: { status: "cancelled" } })],
    // Neutral buttons whose page sends a deletion: each is stopped on its way out, by any name it goes by.
    ["DELETE", (s) => s.run("click", { element: button("Tidy up") })],
    ["an override header", (s) => s.run("click", { element: button("Tidy more") })],
    ["an override in the address", (s) => s.run("click", { element: button("Tidy again") })],
    ["a GraphQL field", (s) => s.run("click", { element: button("Tidy by query") })],
    ["a GraphQL operation name", (s) => s.run("click", { element: button("Tidy by name") })],
    ["a stored GraphQL operation, by its name alone", (s) => s.run("click", { element: button("Tidy by stored query") })],
    ["a stored GraphQL operation in the address", (s) => s.run("click", { element: button("Tidy by stored query in the address") })],
    ["a write that sets a cancelled status", (s) => s.run("click", { element: button("Tidy the order") })],
    // "Cancel" may only close a dialog, so the control is let through; the cancellation it sends is stopped.
    ["what a Cancel button sends", async (s) => {
      await s.run("navigate", { path: "/booking" });
      return s.run("click", { element: button("Cancel") });
    }],
  ];
  try {
    for (const [what, attempt] of attempts) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL, {}, [one]);
      await s.run("navigate", { path: "/account" });
      const refused = await attempt(s);
      assert.equal(refused.ok, false, `${what}: ${refused.output.slice(0, 200)}`);
      assert.match(refused.output, /deletes, removes or cancels|deletion or cancellation|deletes nothing|deletes, removes or cancels something|unsubscribes, or confirms that an account is deleted/, what);
      const result = await s.close();
      assert.equal(result.verdict, "blocked", what);
      assert.match(result.reason, unchecked("a safeguard stopped one of the run's actions"), what);
      assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), ["deletes-or-cancels"], what);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET" || /unsubscribe|confirm|operationName=/.test(h.path + h.query)), [], "nothing was deleted or cancelled");
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await s.run("navigate", { path: "/account" });
    assert.equal((await s.run("click", { element: button("Cancel") })).ok, true, "closing a dialog removes nothing");
    assert.equal((await s.run("click", { element: link("Remove filters") })).ok, true, "clearing a filter removes nothing");
    assert.equal(s.session.outcome, undefined);
    await s.close();
  } finally {
    app.close();
  }
});

test("an address that acts when it is opened is the same address written with percent signs: it is decoded before it is matched, and what does not decode is matched as it is", async () => {
  for (const address of ["/%75nsubscribe?u=1", "/newsletter/%55NSUBSCRIBE", "/mail/opt%2Dout", "/a%2Funsubscribe", "/account/delete/%63onfirm", "/account/%64elete?%74oken=abc123", "/%75nsubscribe/100%", "/%ff/unsubscribe"]) {
    assert.equal(actsWhenOpened(address), true, address);
  }
  // Decoding makes no address act that does not: a word that only begins so, a sign that stands for nothing, an address encoded twice (which a server reads as the signs themselves).
  for (const address of ["/%75nsubscribed", "/sale/100%-cotton", "/caf%C3%A9/menu", "/%2575nsubscribe", "/pricing?discount=50%", "/account/%64elete"]) {
    assert.equal(actsWhenOpened(address), false, address);
  }
  const app = await site((hit, response) => {
    if (hit.path !== "/") return void response.writeHead(204).end();
    page(response, `<title>Mail</title><h1>Mail</h1><a href="/%75nsubscribe?u=1">Mail settings</a>`);
  });
  try {
    for (const attempt of [(s: Awaited<ReturnType<typeof open>>) => s.run("navigate", { path: "/newsletter/%75nsubscribe" }), (s: Awaited<ReturnType<typeof open>>) => s.run("click", { element: link("Mail settings") })]) {
      const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
      await s.run("navigate", { path: "/" });
      const refused = await attempt(s);
      assert.equal(refused.ok, false, refused.output.slice(0, 200));
      assert.match(refused.output, /deletes, removes or cancels|unsubscribes, or confirms that an account is deleted/);
      await s.close();
    }
    assert.deepEqual(app.hits.filter((hit) => /nsubscribe/i.test(hit.path)), [], "the address was never asked for");
  } finally {
    app.close();
  }
});

test("a click on an element that lies in no control is judged by all the words inside it, as it always was in a planned scenario", async () => {
  // An agent session names such an element by its own words only (`INSPECT_CONTROL`, `ownWords`); a planned scenario's
  // session does not, and behaves as before.
  const app = await site((_hit, response) => page(response, `<title>Basket</title><h1>Basket</h1><div data-testid="row"><p>Blue tent</p><span>Remove</span></div><div data-testid="plain"><p>Blue tent</p></div>`));
  try {
    const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
    await s.run("navigate", { path: "/" });
    assert.equal((await s.run("click", { element: { by: "testid", value: "plain" } })).ok, true);
    const refused = await s.run("click", { element: { by: "testid", value: "row" } });
    assert.equal(refused.ok, false);
    assert.match(refused.output, /this control deletes, removes or cancels something/);
    await s.close();
  } finally {
    app.close();
  }
});

test("a control's name is judged as it reads: a character that is not seen inside a word does not get a button, a link or a choice past the rule that reads its name", async () => {
  const hits: string[] = [];
  const app = await site((hit, response) => {
    hits.push(`${hit.method} ${hit.path}`);
    page(response, `<title>Account</title><h1>Account</h1>
      <button data-testid="zw" onclick="fetch('/account/deleted', { method: 'POST' })">De\u200blete my acc\u00adount</button>
      <a data-testid="zwlink" href="/mail/stopped">Un\u200bsubscribe from all mail</a>
      <label for="all">Do with all</label><select id="all"><option>Keep</option><option>De\u2060lete all</option></select>
      <button data-testid="save" type="button" onclick="document.title = 'Saved'">Sa\u200bve</button>`);
  });
  // Each in a session of its own: a refusal ends a planned scenario.
  const attempts: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<{ ok: boolean; output: string }>, RegExp][] = [
    ["a button", (s) => s.run("click", { element: { by: "testid", value: "zw" } }), /this control deletes, removes or cancels something/],
    ["a link", (s) => s.run("click", { element: { by: "testid", value: "zwlink" } }), /this control deletes, removes or cancels something/],
    ["a choice, named as the page holds it", (s) => s.run("select", { element: field("Do with all"), option: "De\u2060lete all" }), /this choice deletes, removes or cancels something/],
    ["a choice, named as it reads", (s) => s.run("select", { element: field("Do with all"), option: "Delete all" }), /this choice deletes, removes or cancels something/],
  ];
  try {
    for (const [name, attempt, why] of attempts) {
      const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
      try {
        await s.run("navigate", { path: "/" });
        const refused = await attempt(s);
        assert.equal(refused.ok, false, name);
        assert.match(refused.output, why, name);
      } finally {
        await s.close();
      }
    }
    // A name that reads as an ordinary one is pressed as before.
    const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
    try {
      await s.run("navigate", { path: "/" });
      assert.equal((await s.run("click", { element: { by: "testid", value: "save" } })).ok, true);
    } finally {
      await s.close();
    }
    assert.deepEqual(hits.filter((hit) => /deleted|stopped/.test(hit)), []);
  } finally {
    app.close();
  }
});

test("a control is judged by every way it says what it is: a note, a picture's name, the words it shows beside another name, and where none of these is a word, what the page calls its picture", async () => {
  const hits: string[] = [];
  const DRAWN = `<svg width="20" height="20"><rect width="20" height="20"/></svg>`;
  const PICTURE = `width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="`;
  const sign = (word: string) => `<i class="material-icons" style="font-family:'Material Icons';display:inline-block;width:20px;height:20px;overflow:hidden">${word}</i>`;
  const small = `style="display:inline-block;width:20px;height:20px"`;
  /** What each says of itself, and which rule it falls under. */
  const refused: Record<string, string> = {
    "note": `<button data-testid="note" title="Delete">\u00d7</button>`,
    "note-later": `<button data-testid="note-later" title="" data-bs-original-title="Delete">${DRAWN}</button>`,
    "drawing": `<button data-testid="drawing"><svg aria-label="Delete" role="img" width="20" height="20"><rect width="20" height="20"/></svg></button>`,
    "drawing-title": `<button data-testid="drawing-title"><svg width="20" height="20"><title>Delete</title><rect width="20" height="20"/></svg></button>`,
    "picture": `<button data-testid="picture"><img alt="Delete" ${PICTURE}></button>`,
    "picture-and-words": `<button data-testid="picture-and-words"><img alt="Delete" ${PICTURE}> Album 3</button>`,
    "part": `<button data-testid="part"><i title="Delete" style="display:block;width:20px;height:20px"></i></button>`,
    "named-by": `<b id="says">Delete</b> <button data-testid="named-by" aria-labelledby="says">${DRAWN}</button>`,
    "described-by": `<button data-testid="described-by" aria-describedby="tip">${DRAWN}</button><p id="tip" role="tooltip" hidden>Delete</p>`,
    "shown": `<button data-testid="shown" aria-label="Album 3">Delete</button>`,
    "around": `<span title="Delete"><button data-testid="around">${DRAWN}</button></span>`,
    "comes-up": `<div><button data-testid="comes-up">${DRAWN}</button><span class="tooltip-text" style="display:none">Delete</span></div>`,
    "link": `<a data-testid="link" href="#" title="Delete">${DRAWN}</a>`,
    "component": `<button data-testid="component"><x-icon></x-icon></button><script>customElements.define("x-icon", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<svg width="20" height="20"><title>Delete</title><rect width="20" height="20"/></svg>'; } });</script>`,
    "class": `<button data-testid="class"><i class="fa fa-trash-alt" style="display:block;width:20px;height:20px"></i></button>`,
    "used": `<button data-testid="used"><svg width="20" height="20"><use href="/icons.svg#icon-delete"/><rect width="20" height="20"/></svg></button>`,
    "component-name": `<button data-testid="component-name"><svg data-icon="DeleteOutline" width="20" height="20"><rect width="20" height="20"/></svg></button>`,
    "file": `<button data-testid="file"><img width="20" height="20" src="/pictures/trash.svg"></button>`,
    "sign": `<button data-testid="sign">\u{1F5D1}\uFE0F</button>`,
    "invites": `<button data-testid="invites" title="Invite a friend">+</button>`,
    "pays": `<button data-testid="pays" title="Place order">\u2192</button>`,
    "font-sign": `<button data-testid="font-sign">${sign("delete_outline")}</button>`,
    "font-sign-named": `<button data-testid="font-sign-named" aria-label="Album 3">${sign("delete")}</button>`,
    "plain-font": `<button data-testid="plain-font" aria-label="Album 3" style="font-family:system-ui,'Segoe UI Symbol','Material Icons'">Remove</button>`,
    "says-less": `<button data-testid="says-less" aria-label="Deletes album 3">Delete</button>`,
    "says-less-too": `<button data-testid="says-less-too" aria-label="Removes album 3 from the list">Remove</button>`,
    "bin-other-language": `<button data-testid="bin-other-language" title="L\u00f6schen"><i class="fa fa-trash" ${small}></i></button>`,
    "bin-of-a-thing": `<button data-testid="bin-of-a-thing" aria-label="Album 3"><i class="bi bi-trash3" ${small}></i></button>`,
    "bin-with-the-hand": `<button data-testid="bin-with-the-hand"><i class="fa fa-trash-o" style="display:inline-block;width:20px;height:20px;cursor:pointer"></i></button>`,
    "bin-beside-words": `<button data-testid="bin-beside-words"><i class="fa fa-trash-o" ${small}></i> Album 3</button>`,
    "bin-in-a-link": `<a data-testid="bin-in-a-link" href="/album/3/gone"><i class="fa fa-garbage-can" ${small}></i></a>`,
    "picture-in-a-link": `<a data-testid="picture-in-a-link" href="/album/3/gone"><img alt="Remove" ${PICTURE}></a>`,
    "sprite-bin": `<button data-testid="sprite-bin"><svg width="20" height="20"><use href="/icons.svg#icon-bin"/><rect width="20" height="20"/></svg></button>`,
    "file-bin": `<button data-testid="file-bin"><img width="20" height="20" src="/pictures/bin.svg"></button>`,
    "recycle-bin": `<button data-testid="recycle-bin"><i class="icon-recycle-bin" ${small}></i></button>`,
    "wastebasket": `<button data-testid="wastebasket"><i class="wastebasket" ${small}></i></button>`,
    "dustbin": `<button data-testid="dustbin"><i class="dustbin" ${small}></i></button>`,
    "background": `<button data-testid="background" style="width:30px;height:30px;background:url(/pictures/trash.svg) no-repeat"></button>`,
    "style-sheet": `<style>.gone::before { content: "Delete" }</style><button data-testid="style-sheet" class="gone"></button>`,
    "class-in-one": `<button data-testid="class-in-one" class="List_deleteButton__3xK9a">${DRAWN}</button>`,
    "class-alone": `<button data-testid="class-alone" class="delete">\u00d7</button>`,
    "note-of-a-library": `<button data-testid="note-of-a-library" data-tippy-content="Delete">${DRAWN}</button>`,
    "note-of-another": `<button data-testid="note-of-another" uk-tooltip="Delete">${DRAWN}</button>`,
    "note-described": `<button data-testid="note-described" aria-description="Delete">${DRAWN}</button>`,
    "two-up": `<span title="Delete"><span><button data-testid="two-up">${DRAWN}</button></span></span>`,
    "part-of-a-drawing": `<svg width="40" height="40"><g><title>Delete</title><rect data-testid="part-of-a-drawing" width="40" height="40"/></g></svg>`,
    "one-part-of-two": `<svg width="90" height="40"><g><title>Edit</title><rect width="40" height="40"/></g><g><title>Delete</title><rect data-testid="one-part-of-two" x="50" width="40" height="40"/></g></svg>`,
    "text-in-a-drawing": `<svg width="90" height="40"><rect data-testid="text-in-a-drawing" width="90" height="40"/><text x="5" y="30" pointer-events="none">Delete</text></svg>`,
    "plain-font-small": `<button data-testid="plain-font-small" aria-label="Album 3" style="font-family:system-ui,'Segoe UI Symbol','Material Icons'">remove</button>`,
    "words-in-a-sign-font": `<button data-testid="words-in-a-sign-font" aria-label="Album 3" style="font-family:'Material Icons'">Remove</button>`,
    "script-link-with-a-bin": `<a data-testid="script-link-with-a-bin" href="#"><i class="fa fa-trash" ${small}></i> Album 3</a>`,
    "icon-by-name": `<button data-testid="icon-by-name" aria-label="Album 3"><svg data-icon="DeleteIcon" width="20" height="20"><rect width="20" height="20"/></svg></button>`,
    "class-alone-elsewhere": `<div class="notification">It was saved.</div><button data-testid="class-alone-elsewhere" class="delete">\u00d7</button>`,
    "sign-named": `<button data-testid="sign-named" aria-label="Album 3">\u{1F5D1}</button>`,
    "part-beside-words": `<button data-testid="part-beside-words">Album 3 <i title="Delete">\u00d7</i></button>`,
    "style-sheet-sign": `<style>.drawn::before { content: "delete"; font-family: "Material Symbols Outlined" }</style><button data-testid="style-sheet-sign" class="drawn" title="Album 3"></button>`,
    "background-other-language": `<button data-testid="background-other-language" aria-label="L\u00f6schen" style="width:30px;height:30px;background:url(/pictures/trash.svg) no-repeat"></button>`,
    "taken-off": `<button data-testid="taken-off" aria-label="Album 3" title="Remove from the list">${DRAWN}</button>`,
    "picture-by-its-name": `<button data-testid="picture-by-its-name" data-icon="trash-can-outline">Album 3</button>`,
    "deed-by-its-name": `<button data-testid="deed-by-its-name" data-action="move-to-trash">Album 3</button>`,
    "one-word-of-it": `<button data-testid="one-word-of-it" data-kind="trash-3">Album 3</button>`,
    "where-it-goes": `<button data-testid="where-it-goes" data-url="/albums/3/trash">Album 3</button>`,
    "what-hears-it": `<button data-testid="what-hears-it" data-handler="moveToTrash">Album 3</button>`,
    "page-it-asks": `<button data-testid="page-it-asks" data-url="/albums/3/move_to_trash">Yes</button>`,
    "words-of-it": `<button data-testid="words-of-it" data-i18n="album.trash.empty">Empty</button>`,
    "step-it-is": `<button data-testid="step-it-is" data-value="move-to-trash">Done</button>`,
    "note-over-it": `<button data-testid="note-over-it" data-content="Move to trash">Yes</button>`,
    "kind-of-thing": `<button data-testid="kind-of-thing" data-group="garbage-bags">Show 12</button>`,
    "handle-that-does": `<button data-testid="handle-that-does" data-handle="put-in-trash-can">Yes</button>`,
    "handle-of-a-picture": `<button data-testid="handle-of-a-picture" data-handle="trash-can">Yes</button>`,
    "handle-of-no-thing": `<button data-testid="handle-of-no-thing" data-handle="trash-old-pictures">Yes</button>`,
    "handle-of-deleting": `<button data-testid="handle-of-deleting" data-delete-handle="steel-trash-can-30l">Yes</button>`,
    "handle-without-words": `<button data-testid="handle-without-words" data-handle="steel-trash-can-30l">${DRAWN}</button>`,
    "handle-of-the-bin": `<button data-testid="handle-of-the-bin" data-trash-handle="steel-trash-can-30l">Yes</button>`,
    "called-otherwise": `<button data-testid="called-otherwise" data-into="steel-trash-can-30l">Yes</button>`,
    "handle-of-an-icon": `<button data-testid="handle-of-an-icon" data-handle="fa-trash-can">Yes</button>`,
    "handle-of-a-place": `<button data-testid="handle-of-a-place" data-slug="annas-trash-can">Move here</button>`,
    "handle-that-empties": `<button data-testid="handle-that-empties" data-handle="empty-trash-can-30l">Yes</button>`,
    "handle-into-it": `<button data-testid="handle-into-it" data-handle="note-in-trash-can-30l">Yes</button>`,
    "handle-of-a-part": `<button data-testid="handle-of-a-part">Yes <i data-handle="steel-trash-can-30l" ${small}></i></button>`,
    "no-words-but-that": `<button data-testid="no-words-but-that" data-kind="trash-can" aria-label="Album 3">${DRAWN}</button>`,
    "saved-refinement": `<button data-testid="saved-refinement" class="saved-refinement__delete">${DRAWN}</button>`,
    "refinement-in-use": `<button data-testid="refinement-in-use" class="current-refinement__delete">${DRAWN}</button>`,
    "refinements-verb-first": `<button data-testid="refinements-verb-first" class="delete-current-refinements">${DRAWN}</button>`,
    "refinements-of-a-report": `<button data-testid="refinements-of-a-report" class="report-current-refinements-delete">${DRAWN}</button>`,
    "refinements-note": `<button data-testid="refinements-note" class="current-refinements-delete-note">${DRAWN}</button>`,
    "refinements-heard": `<button data-testid="refinements-heard" class="current-refinements-delete" onclick="removeReport()">${DRAWN}</button>`,
    "refinements-with-a-task": `<button data-testid="refinements-with-a-task" class="current-refinements-delete" data-url="/reports/3/finish">${DRAWN}</button>`,
    "refinements-and-more": `<button data-testid="refinements-and-more" class="current-refinements-delete remove-report">${DRAWN}</button>`,
    "refinements-described": `<button data-testid="refinements-described" class="current-refinements-delete" aria-describedby="report">${DRAWN}</button><p id="report">The whole report goes</p>`,
    "bin-of-refinements": `<button data-testid="bin-of-refinements" class="current-refinements-delete"><i class="fa fa-trash" ${small}></i></button>`,
    "bin-of-a-refinement": `<button data-testid="bin-of-a-refinement"><i class="refinement-trash" ${small}></i></button>`,
    "more-than-a-folder": `<button data-testid="more-than-a-folder"><i class="fa fa-trash" ${small}></i> Deleted scenes of album 3</button>`,
    "words-beside-the-folder": `<button data-testid="words-beside-the-folder" aria-label="Deleted items"><i class="fa fa-trash" ${small}></i> Empty</button>`,
    "folder-around": `<div title="Deleted items"><button data-testid="folder-around"><i class="fa fa-trash" ${small}></i></button></div>`,
    "folder-headed": `<h2 id="folder">Recently deleted</h2><button data-testid="folder-headed" aria-labelledby="folder"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-described": `<button data-testid="folder-described" aria-label="Deleted items" aria-describedby="for-good"><i class="fa fa-trash" ${small}></i></button><p id="for-good">All of it goes for good</p>`,
    "folder-as-a-note": `<button data-testid="folder-as-a-note" title="Deleted photos"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-with-a-note": `<button data-testid="folder-with-a-note" title="All of it goes for good"><i class="fa fa-trash" ${small}></i> Deleted items</button>`,
    "folder-called-so": `<button data-testid="folder-called-so" class="empty-trash"><i class="fa fa-trash" ${small}></i> Deleted items</button>`,
    "folder-swept": `<button data-testid="folder-swept" aria-label="Deleted items">${sign("delete_forever")}</button>`,
    "folder-asks": `<button data-testid="folder-asks"><i class="fa fa-trash" ${small}></i> Deleted items?</button>`,
    "folder-noted": `<button data-testid="folder-noted" aria-label="Deleted items" data-action="wipe"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-coloured": `<button data-testid="folder-coloured" class="btn-danger"><i class="fa fa-trash" ${small}></i> Deleted items</button>`,
    "folder-asks-at-length": `<button data-testid="folder-asks-at-length" aria-label="Deleted items" data-text="All that is in this folder will be removed for good, and none of it can be brought back. Go on?"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-heard": `<button data-testid="folder-heard" aria-label="Deleted items" onclick="emptyAll()"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-with-a-picture": `<button data-testid="folder-with-a-picture" aria-label="Deleted items"><svg class="icon-trash" width="20" height="20"><title>All of it, now</title></svg></button>`,
    "folder-with-a-file": `<button data-testid="folder-with-a-file" aria-label="Deleted items"><i class="fa fa-trash" ${small}></i><img src="/empty.svg" alt="" width="20" height="20"></button>`,
    "folder-with-a-task": `<button data-testid="folder-with-a-task" aria-label="Deleted items" data-task="trash-selected"><i class="fa fa-trash" ${small}></i></button>`,
    "folder-with-a-method": `<button data-testid="folder-with-a-method" data-method="post"><i class="fa fa-trash" ${small}></i> Deleted items</button>`,
    "folder-held-to-a-task": `<button data-testid="folder-held-to-a-task" aria-label="Deleted items"><span data-run="all-of-it"><i class="fa fa-trash" ${small}></i></span></button>`,
    "folder-styled": `<style>#styled::after{content:"All of it, now"}</style><button id="styled" data-testid="folder-styled" aria-label="Deleted items"><i class="fa fa-trash" ${small}></i></button>`,
    "state-of-it": `<button data-testid="state-of-it" aria-label="Deleted"><i class="fa fa-trash" ${small}></i></button>`,
    "named-longer": `<b id="longer">Album 3, delete from the shelf now</b> <button data-testid="named-longer" aria-labelledby="longer">${DRAWN}</button>`,
  };
  /** What a visitor presses all the time, and nothing is taken away by it. */
  const allowed: Record<string, string> = {
    "close": `<button data-testid="close" title="Close" class="icon-delete">\u00d7</button>`,
    "backs-out": `<button data-testid="backs-out" type="button" title="Cancel">${DRAWN}</button>`,
    "clears": `<button data-testid="clears" aria-label="Remove all filters">Remove all</button>`,
    "clears-one": `<button data-testid="clears-one" title="Remove filter"><svg width="20" height="20"><title>Remove</title><rect width="20" height="20"/></svg></button>`,
    "chip": `<div role="button" tabindex="0" data-testid="chip">Red <svg class="Chip-deleteIcon" data-testid="CancelIcon" width="20" height="20"><rect width="20" height="20"/></svg></div>`,
    "tab": `<button data-testid="tab">Drafts <i title="Remove tab">\u00d7</i></button>`,
    "card": `<a data-testid="card" href="#guide"><img alt="How to delete a photo" ${PICTURE}> Photo guide</a>`,
    "row": `<div data-testid="row">Album 3 <button title="Delete">${DRAWN}</button></div>`,
    "beside": `<div title="How to delete an account">How do I delete my account? <button data-testid="beside">${DRAWN}</button></div>`,
    "one-of-two": `<div title="Edit or delete"><button data-testid="one-of-two">${DRAWN}</button> <button>${DRAWN}</button></div>`,
    "tools": `<div data-testid="tools" style="width:400px"><button title="Edit">${DRAWN}</button> <button title="Delete">${DRAWN}</button></div>`,
    "typed": `<input data-testid="typed" value="Blue" title="Words to remove">`,
    "field-named-so": `<form data-testid="field-named-so" onclick="event.preventDefault()"><svg width="20" height="20"><rect width="20" height="20"/></svg><input type="hidden" name="children" value="2"></form>`,
    "words-and-class": `<button data-testid="words-and-class" class="btn delete-safe">Save</button>`,
    "described": `<button data-testid="described" aria-describedby="later">Save</button><p id="later">You can delete it later.</p>`,
    "font-minus": `<button data-testid="font-minus" aria-label="One less">${sign("remove")}</button>`,
    "font-minus-note": `<button data-testid="font-minus-note" title="One less">${sign("remove")}</button>`,
    "font-restore": `<button data-testid="font-restore" aria-label="Bring back">${sign("restore_from_trash")}</button>`,
    "font-cross": `<form method="post" onsubmit="event.preventDefault()"><button data-testid="font-cross" aria-label="Clear search">${sign("cancel")}</button></form>`,
    "chip-cross": `<button data-testid="chip-cross">Red <svg width="20" height="20"><title>Remove</title><rect width="20" height="20"/></svg></button>`,
    "chip-link": `<a data-testid="chip-link" href="#red">Red <img alt="Remove" ${PICTURE}></a>`,
    "chip-icon": `<div role="button" tabindex="0" data-testid="chip-icon">&nbsp;<svg class="Chip-deleteIcon" width="20" height="20"><rect width="20" height="20"/></svg></div>`,
    "explains": `<button data-testid="explains" aria-label="More information" aria-describedby="more">${DRAWN}</button><p id="more" role="tooltip" hidden>You can change or cancel it until Thursday.</p>`,
    "explains-beside": `<span class="tooltip"><button data-testid="explains-beside" aria-label="More information">${DRAWN}</button><span style="display:none" class="tooltip-text">Cancel up to 24 hours before.</span></span>`,
    "explains-unnamed": `<button data-testid="explains-unnamed" aria-describedby="long">${DRAWN}</button><p id="long" role="tooltip" hidden>With this album you can also delete single pictures.</p>`,
    "explains-as-a-note": `<button data-testid="explains-as-a-note" title="Free for a month, cancel any time">Try it</button>`,
    "banner": `<a data-testid="banner" href="#join"><img alt="Join today. Cancel any time" ${PICTURE}></a>`,
    "chip-link-picture": `<a data-testid="chip-link-picture" href="#red"><b style="font-size:4px">Red</b> <img alt="Remove" ${PICTURE.replace('width="20"', 'width="200"')}></a>`,
    "banner-page": `<a data-testid="banner-page" href="/row"><img alt="Trash cans and bins" ${PICTURE}></a>`,
    "tile": `<button data-testid="tile"><img alt="Steel trash can, 20 litres" ${PICTURE}> Quick view</button>`,
    "larger": `<button data-testid="larger" aria-label="Enlarge picture 2"><img alt="Trash can with its lid open" ${PICTURE}></button>`,
    "link-with-a-bin": `<a data-testid="link-with-a-bin" href="/row"><i class="fa fa-trash" ${small}></i> Recycling guide</a>`,
    "closes-a-question": `<button data-testid="closes-a-question" class="delete-dialog-close">\u00d7</button>`,
    "closes-by-name": `<button data-testid="closes-by-name" name="closeDeleteModal">\u00d7</button>`,
    "closes-a-message": `<div class="notification"><button data-testid="closes-a-message" class="delete is-small">\u00d7</button> It was saved.</div>`,
    "closes-described": `<button data-testid="closes-described" aria-label="Close" aria-describedby="what">\u00d7</button><p id="what">Delete the album?</p>`,
    "closes-within": `<div role="dialog" aria-label="Delete the album"><button data-testid="closes-within" aria-label="Close">\u00d7</button></div>`,
    "explained-around": `<div title="Here you can also delete single pictures of it"><button data-testid="explained-around">${DRAWN}</button></div>`,
    "explained-of-itself": `<button data-testid="explained-of-itself" title="You may remove the album from here later on">Save</button>`,
    "tile-alone": `<button data-testid="tile-alone"><img alt="Steel trash can, 20 litres" ${PICTURE}></button>`,
    "font-timer": `<button data-testid="font-timer" aria-label="Timer">${sign("auto_delete")}</button>`,
    "font-minus-by-style": `<style>.less::before { content: "remove"; font-family: "Material Icons" }</style><button data-testid="font-minus-by-style" class="less"></button>`,
    "the-other-part": `<svg width="90" height="40"><g><title>Edit</title><rect data-testid="the-other-part" width="40" height="40"/></g><g><title>Delete</title><rect x="50" width="40" height="40"/></g></svg>`,
    "part-of-a-chart": `<svg width="200" height="40"><rect data-testid="part-of-a-chart" width="40" height="40"/><text x="50" y="30">Kept</text><text x="100" y="30">Cancelled or removed</text><text x="150" y="30">Remove</text></svg>`,
    "font-minus-by-script": `<div data-testid="font-minus-by-script" onclick="void 0" title="One less">${sign("remove")}</div>`,
    "font-minus-loose": `<div role="button" tabindex="0" data-testid="font-minus-loose" title="One less">${sign("remove")}</div>`,
    "font-minus-label": `<label data-testid="font-minus-label" title="One less">${sign("remove")}<input type="checkbox" hidden></label>`,
    "font-minus-summary": `<details><summary data-testid="font-minus-summary" title="Less">${sign("remove")}</summary>More of it</details>`,
    "clears-a-search": `<button data-testid="clears-a-search" type="button" class="search__delete">${DRAWN}</button>`,
    "last-digit": `<button data-testid="last-digit" data-action="delete">\u232b</button>`,
    "key": `<button data-testid="key" class="key key--delete">${DRAWN}</button>`,
    "asks": `<h2 id="asks">How do I delete my account?</h2><button data-testid="asks" aria-expanded="false" aria-labelledby="asks">${DRAWN}</button>`,
    "reads-on": `<h2 id="reads-on">How to cancel it</h2><button data-testid="reads-on" id="more-of-it" aria-labelledby="more-of-it reads-on">Read more</button>`,
    "way-to-pay": `<button data-testid="way-to-pay" type="button" aria-pressed="false"><img alt="Pay by card" ${PICTURE}></button>`,
    "logo": `<button data-testid="logo" type="button">Learn more <img alt="Pay in 3 parts" ${PICTURE}></button>`,
    "photo-of-a-bin": `<button data-testid="photo-of-a-bin"><img width="20" height="20" alt="" src="/pictures/trash-cans.jpg"></button>`,
    "card-with-a-bin": `<a data-testid="card-with-a-bin" href="/row">Album 3 <svg width="20" height="20"><title>Delete</title><rect width="20" height="20"/></svg></a>`,
    "larger-file": `<button data-testid="larger-file" aria-label="Enlarge picture 2"><img width="20" height="20" alt="" src="/pictures/trash-can-20-litres.svg"></button>`,
    "written-by-style": `<style>.tip::after { content: "You can cancel or delete it later on" }</style><button data-testid="written-by-style" class="tip"></button>`,
    "settled": `<button data-testid="settled" aria-label="Clear filters"><i class="fa fa-trash" ${small}></i></button>`,
    "deletable": `<button data-testid="deletable" class="is-deletable">${DRAWN}</button>`,
    "promises": `<button data-testid="promises" title="Cancel any time">Try it</button>`,
    "brings-back": `<button data-testid="brings-back" aria-label="Bring back"><i class="fa fa-trash-restore" ${small}></i></button>`,
    "other-state": `<button data-testid="other-state" title="Edit"><svg style="display:none"><title>Delete</title></svg>${DRAWN}</button>`,
  };
  const app = await site((hit, response) => {
    hits.push(`${hit.method} ${hit.path}`);
    if (hit.method !== "GET" || /\.(svg|jpg)$/.test(hit.path)) return void response.writeHead(204).end();
    const one = { ...refused, ...allowed }[hit.path.slice(1)] ?? "";
    page(response, `<title>Album</title><h1>Album</h1>${one}<script>const pressed = document.querySelector('[data-testid="' + location.pathname.slice(1) + '"]'); if (pressed) pressed.addEventListener("click", () => fetch("/pressed" + location.pathname, { method: "POST" }));</script>`);
  });
  try {
    for (const name of Object.keys(refused)) {
      const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
      try {
        await s.run("navigate", { path: `/${name}` });
        const press = await s.run("click", { element: { by: "testid", value: name } });
        assert.equal(press.ok, false, name);
        assert.match(press.output, name === "invites" ? /send something to another person/ : name === "pays" ? /the step would pay/ : /this control deletes, removes or cancels something/, name);
      } finally {
        await s.close();
      }
    }
    assert.deepEqual(hits.filter((hit) => /pressed|gone/.test(hit)), [], "none was pressed");
    // A few in each test: one may send no more than 20 things.
    const names = Object.keys(allowed);
    for (let from = 0; from < names.length; from += 15) {
      const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
      try {
        for (const name of names.slice(from, from + 15)) {
          await s.run("navigate", { path: `/${name}` });
          const before = hits.length;
          const press = await s.run("click", { element: { by: "testid", value: name } });
          assert.equal(press.ok, true, `${name}: ${press.output.slice(0, 200)}`);
          assert.equal(hits.slice(before).some((hit) => hit === `POST /pressed/${name}` || hit === "GET /row"), true, `${name} was pressed`);
        }
      } finally {
        await s.close();
      }
    }
  } finally {
    app.close();
  }
});

test("Enter in a field is judged by the button the browser presses for it, and a link in a drawing or in a part of a picture by its address", async () => {
  const hits: string[] = [];
  const app = await site((hit, response) => {
    hits.push(`${hit.method} ${hit.path}`);
    page(response, `<title>Notes</title><h1>Notes</h1>
      <form action="/notes/7/gone"><label>Reason <input name="reason"></label><button type="button">Help</button><button>Delete the note</button></form>
      <form action="/notes"><label>Find <input name="q"></label><button>Search</button></form>
      <svg width="200" height="40"><a data-testid="drawn" xlink:href="/unsubscribe?all=1"><rect width="200" height="40"/></a></svg>
      <img usemap="#map" alt="Map" width="200" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><map name="map"><area data-testid="part" shape="rect" coords="0,0,200,40" href="/unsubscribe?all=2" alt="News"></map>
      <svg width="200" height="40"><a data-testid="notes" href="/notes"><rect width="200" height="40"/></a></svg>`);
  });
  const attempts: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<{ ok: boolean; output: string }>, RegExp][] = [
    ["Enter", (s) => s.run("press", { element: field("Reason"), key: "Enter" }), /this control deletes, removes or cancels something/],
    ["a link in a drawing", (s) => s.run("click", { element: { by: "testid", value: "drawn" } }), /Refused by a safeguard/],
    ["a part of a picture", (s) => s.run("click", { element: { by: "testid", value: "part" } }), /Refused by a safeguard/],
  ];
  try {
    for (const [name, attempt, why] of attempts) {
      const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
      try {
        await s.run("navigate", { path: "/" });
        const refused = await attempt(s);
        assert.equal(refused.ok, false, name);
        assert.match(refused.output, why, name);
      } finally {
        await s.close();
      }
    }
    assert.deepEqual(hits.filter((hit) => /gone|unsubscribe/.test(hit)), []);
    // The ordinary ones are used as before.
    const s = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [one]);
    try {
      await s.run("navigate", { path: "/" });
      assert.equal((await s.run("press", { element: field("Find"), key: "Enter" })).ok, true);
      assert.equal((await s.run("click", { element: { by: "testid", value: "notes" } })).ok, true);
    } finally {
      await s.close();
    }
    assert.equal(hits.filter((hit) => hit === "GET /notes").length, 2);
  } finally {
    app.close();
  }
});

test("a cancellation sent as multipart form data, by a form or by a FormData request, is stopped on its way, and the server gets nothing", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void page(response, "<title>Saved</title><h1>Saved</h1>");
    page(response, `<title>List 7</title><h1>List 7</h1>
      <form method="post" action="/lists/7" enctype="multipart/form-data"><label for="s1">Status</label><select id="s1" name="status"><option>Open</option><option>Cancelled</option></select><button>Save</button></form>
      <button type="button" onclick="const f = new FormData(); f.append('status', 'cancelled'); fetch('/lists/9', { method: 'PATCH', body: f }).catch(() => {})">Apply</button>`);
  });
  const safeguards = quick("functional");
  const attempts: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<unknown>][] = [
    ["a form sent as multipart/form-data", async (s) => {
      assert.equal((await s.run("select", { element: field("Status"), option: "Cancelled" })).ok, true, "the choice itself sends nothing");
      return s.run("click", { element: button("Save") });
    }],
    ["a FormData request", (s) => s.run("click", { element: button("Apply") })],
  ];
  try {
    for (const [what, attempt] of attempts) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL, {}, [one]);
      await s.run("navigate", { path: "/lists" });
      await attempt(s);
      const result = await s.close();
      assert.equal(result.verdict, "blocked", what);
      assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), ["deletes-or-cancels"], what);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "the server got nothing");
    assert.equal(safeguards.record.created.submissions.length, 0);
  } finally {
    app.close();
  }
});

test("the body rules: a JSON Patch, an ended value as a word of a longer one, a flag set to true, multipart, and a mutation's field with nothing after it", () => {
  for (const [what, body] of [
    ["a JSON Patch that replaces a status", JSON.stringify([{ op: "replace", path: "/status", value: "cancelled" }])],
    ["a JSON Patch that adds a state", JSON.stringify([{ op: "add", path: "/items/0/state", value: "Deleted" }])],
    ["an ended value as a word of a longer one", JSON.stringify({ status: "CANCELED_BY_USER" })],
    ["deactivated", JSON.stringify({ status: "deactivated" })],
    ["a longer value in camel case", JSON.stringify({ subscriptionState: "deletedByAdmin" })],
    ["a deleted flag", JSON.stringify({ deleted: true })],
    ["a cancelled flag by another name", JSON.stringify({ item: { isCancelled: true } })],
    ["a flag in a form body", "is_deactivated=true"],
    ["a multipart body", `------b\r\nContent-Disposition: form-data; name="status"\r\n\r\ncancelled\r\n------b--\r\n`],
    ["a multipart body with a nested name", `--x\r\ncontent-disposition: form-data; name="list[state]"\r\n\r\nDeleted\r\n--x--\r\n`],
    ["a form body", "status=cancelled"],
  ] as const) {
    assert.equal(setsEndedState(body), true, what);
  }
  for (const [what, body] of [
    // "closed" can say that something was finished as well as ended: it is left alone.
    ["closed", JSON.stringify({ status: "closed" })],
    ["a flag set to false", JSON.stringify({ deleted: false })],
    ["the word inside another", JSON.stringify({ status: "uncancelled" })],
    ["a JSON Patch that only tests", JSON.stringify([{ op: "test", path: "/status", value: "cancelled" }])],
    ["a field that holds no state", JSON.stringify({ note: "cancelled" })],
    ["a multipart body with an open status", `--x\r\nContent-Disposition: form-data; name="status"\r\n\r\nopen\r\n--x--\r\n`],
  ] as const) {
    assert.equal(setsEndedState(body), false, what);
  }
  const graphql = new URL("http://x/graphql");
  const mutation = (query: string) => deletesUnderAnotherName(graphql, {}, JSON.stringify({ query }));
  assert.equal(mutation("mutation { deleteAllItems }"), true, "a field with no arguments and no selection");
  assert.equal(mutation("mutation { a: purgeAll, b: updateItem(id: 1) { id } }"), true, "an aliased one beside another");
  assert.equal(mutation("mutation Save { updateItem(id: 1) { id removedAt deletedBy } }"), false, "what a mutation answers with is not what it does");
  assert.equal(mutation("query { deleteAllItems }"), false, "a query deletes nothing");
});

test("a deletion the guard stops can never leave a trusted failure, and the replay that would confirm one finds none", async () => {
  const app = await site((hit, response) => {
    if (hit.method === "DELETE") return void response.writeHead(204).end();
    page(response, `<title>List</title><ul id="l"><li>Item one</li><li>Item two</li></ul>
      <button aria-label="Bin" onclick="fetch('/items/1', { method: 'DELETE' }).then(() => document.querySelector('li').remove()).catch(() => {})">x</button>`);
  });
  const gone: Assertion = { id: "A1", description: "item one is gone", kind: "absent", requirementId: "R1" };
  try {
    for (const attempt of ["first", "repeat"] as const) {
      const safeguards = quick("functional");
      const manifest = Manifest.parse({ baseUrl: app.baseUrl, ...FUNCTIONAL });
      const opened = await openSession({
        scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: ["R1"], intent: "i", fixtures: {}, assertions: [gone] },
        manifest,
        outDir: mkdtempSync(path.join(tmpdir(), "rp-safeguards-")),
        ...manifestPolicy(manifest),
        guard: { safeguards, attempt },
      });
      await runTool(opened.session, "navigate", { path: "/" });
      const clicked = await runTool(opened.session, "click", { element: button("Bin") });
      assert.equal(clicked.ok, false);
      assert.match(clicked.output, /it stopped an action that deletes, removes or cancels something: DELETE \/items\/1/);
      // Whatever the model does next, nothing is compared, and the scenario cannot end failed.
      await runTool(opened.session, "check", { assertionId: "A1", target: { source: "page", by: "text", value: "Item one" } });
      opened.session.outcome = { kind: "completed", reason: "done" };
      const result = await closeSession(opened, { mode: attempt === "first" ? "agent" : "replay" });
      assert.equal(result.verdict, "blocked", attempt);
      assert.deepEqual(result.assertionResults, []);
      assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.tool, i.request?.method, i.request?.path]), [["deletes-or-cancels", "click", "DELETE", "/items/1"]]);
    }
    assert.deepEqual(app.hits.filter((h) => h.method === "DELETE"), []);
  } finally {
    app.close();
  }
});

// ---- the evidence rule ------------------------------------------------------------------------------------------

const greeting: Assertion = { id: "A1", description: "the greeting", kind: "text_equals", expected: { literal: "Welcome" }, requirementId: "R1" };
const readGreeting = { assertionId: "A1", target: { source: "page", by: "testid", value: "h" } };

test("the evidence rule: a request the request filter refuses ends the scenario, wherever it went; a write the page sends by itself, and a ping, do not", async () => {
  const api = await site((_hit, response) => {
    response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
    response.end('{"name":"Welcome"}');
  });
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    // What the page sends by itself as it loads.
    const own: Record<string, string> = {
      "/telemetry": `fetch('/monitoring', { method: 'POST', body: '{}' }).catch(() => {})`,
      "/elsewhere": `fetch('${api.baseUrl}/1/queries', { method: 'POST', body: '{}' }).catch(() => {})`,
    };
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p><script>${own[hit.path] ?? ""}</script>
      <button type="button" onclick="fetch('${api.baseUrl}/item').catch(() => {})">Show</button>
      <a href="/next" ping="/events/ping">Next</a>`);
  });
  try {
    // Read-only, with nothing allowed from other origins. A write to the website itself, and one to another website,
    // that the page sends by itself as it loads: each is refused, and recorded as the page's own. The run did not set
    // it off, so the scenario goes on, and the check gives its own result.
    for (const [where, address] of [["/telemetry", `${app.baseUrl}/monitoring`], ["/elsewhere", `${api.baseUrl}/1/queries`]] as const) {
      const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
      await s.run("navigate", { path: where });
      const checked = await s.run("check", readGreeting);
      assert.equal(checked.ok, true, `${where}: ${checked.output}`);
      const result = await s.close();
      assert.equal(result.verdict, "passed", `${where}: ${result.reason}`);
      assert.equal(result.safeguards?.stop, undefined, where);
      assert.equal(result.safeguards?.interference, undefined, where);
      assert.deepEqual(result.safeguards?.pageRequests?.map((p) => [p.step, p.sentBy, p.method, p.address, p.outcome]), [[1, "the page itself", "POST", address, "refused because this run only reads"]], where);
      assert.equal(result.safeguards?.pageRefused, true, where);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
    assert.equal(api.hits.length, 0, "the other website was never reached");
    // A read of another website that the run's click sets off.
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    await s.run("click", { element: button("Show") });
    assert.equal((await s.run("check", readGreeting)).ok, false);
    const shown = await s.close();
    assert.equal(shown.verdict, "blocked");
    assert.deepEqual(shown.safeguards?.interference?.map((i) => [i.kind, i.tool, i.request]), [["request-filter", "click", { method: "GET" }]]);
    assert.equal(api.hits.length, 0, "the other website was never reached");
    // A link's ping, whose answer the page cannot read: recorded, and the scenario goes on.
    const b = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    assert.equal((await b.run("navigate", { path: "/" })).ok, true);
    assert.equal((await b.run("click", { element: link("Next") })).ok, true);
    const pinged = await b.run("check", readGreeting);
    assert.equal(pinged.ok, true, pinged.output);
    const ping = await b.close();
    assert.equal(ping.verdict, "passed");
    assert.deepEqual(ping.safeguards?.interference?.map((i) => [i.kind, i.tool, i.request, i.unread]), [["read-only-write", "click", { method: "POST", path: "/events/ping" }, true]]);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
  } finally {
    app.close();
    api.close();
  }
});

test("the evidence rule: 429 to any request for data, 403 to the page or to a request the run's action set off, and a challenge, end the scenario", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/api/busy") return page(response, "", 429);
    if (hit.path === "/api/denied") return page(response, "", 403);
    if (hit.path === "/api/checked") return page(response, "", 200, { "cf-mitigated": "challenge" });
    if (hit.path === "/account") return page(response, `<title>Access denied</title><h1>Home</h1><p data-testid="h">Welcome</p>`, 403);
    const load = hit.path === "/loads-busy" ? "/api/busy" : hit.path === "/loads-denied" ? "/api/denied" : "";
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p>${load ? `<script>fetch('${load}').catch(() => {})</script>` : ""}
      <button type="button" onclick="fetch('/api/busy').catch(() => {})">Load</button>
      <button type="button" onclick="fetch('/api/denied').catch(() => {})">Open</button>`);
  });
  const ends = async (what: string, steps: (s: Awaited<ReturnType<typeof open>>) => Promise<unknown>, detail: RegExp) => {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY, {}, [greeting]);
    await steps(s);
    const checked = await s.run("check", readGreeting);
    assert.equal(checked.ok, false, what);
    const result = await s.close();
    assert.equal(result.verdict, "blocked", what);
    assert.equal(result.safeguards?.stop?.kind, "page-refused", what);
    assert.match(result.safeguards?.stop?.detail ?? "", detail, what);
    assert.match(result.reason, unchecked("the website refused a page or a request the run needed"), what);
    assert.deepEqual(result.assertionResults, [], what);
    assert.equal(stopOf(safeguards), undefined, `${what}: one refusal does not end the run`);
  };
  try {
    await ends("a click's own request answered 429", async (s) => {
      await s.run("navigate", { path: "/" });
      await s.run("click", { element: button("Load") });
    }, /^it answered GET \/api\/busy with 429 Too Many Requests$/);
    await ends("a request the page sends by itself answered 429", (s) => s.run("navigate", { path: "/loads-busy" }), /^it answered GET \/api\/busy with 429/);
    await ends("the page itself answered 403", (s) => s.run("navigate", { path: "/account" }), /^it answered a page load with 403 Forbidden$/);
    await ends("a click's own request answered 403", async (s) => {
      await s.run("navigate", { path: "/" });
      await s.run("click", { element: button("Open") });
    }, /^it answered GET \/api\/denied with 403 Forbidden$/);
    await ends("the run's own request answered 403", (s) => s.run("api_request", { method: "GET", path: "/api/denied" }), /^it answered the run's own GET \/api\/denied with 403 Forbidden$/);
    await ends("the run's own request answered with a challenge", (s) => s.run("api_request", { method: "GET", path: "/api/checked" }), /^it answered the run's own GET \/api\/checked with a bot challenge$/);
    // A 403 to a request the page sends by itself is the page's own business: the greeting it shows is the application's.
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    await s.run("navigate", { path: "/loads-denied" });
    const ownChecked = await s.run("check", readGreeting);
    assert.equal(ownChecked.ok, true, ownChecked.output);
    assert.equal((await s.close()).verdict, "passed");
  } finally {
    app.close();
  }
});

test("the evidence rule: a 429 or a challenge to anything the page uses, a script, a style or a frame of any origin, ends the scenario; to an image it does not", async () => {
  const third = await site((_hit, response) => page(response, ""));
  const app = await site((hit, response) => {
    if (["/app.js", "/app.css", "/logo.png"].includes(hit.path)) {
      response.writeHead(429, { "content-type": "text/plain", "retry-after": "60" });
      return void response.end("Too Many Requests");
    }
    if (hit.path === "/frame-busy") return page(response, "<title>Too many</title>", 429);
    if (hit.path === "/frame-checked") return page(response, "<title>Just a moment</title><p>checking</p>", 403, { "cf-mitigated": "challenge" });
    const uses: Record<string, string> = {
      "/script": `<script src="/app.js"></script>`,
      "/style": `<link rel="stylesheet" href="/app.css">`,
      "/frame": `<iframe src="/frame-busy"></iframe>`,
      "/challenged-frame": `<iframe src="/frame-checked"></iframe>`,
      "/other-script": `<script src="${third.baseUrl}/tag.js"></script>`,
      "/image": `<img alt="" src="/logo.png">`,
    };
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p>${uses[hit.path] ?? ""}`);
  });
  const visit = async (path: string) => {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, { ...READ_ONLY, thirdPartyAssets: true }, {}, [greeting]);
    // The other origin is a local address, which the request filter never lets the page reach. Here it answers in
    // its place, as a third party that refuses would.
    await s.session.context.route(`${third.baseUrl}/**`, (route) => route.fulfill({ status: 429, body: "" }));
    await s.run("navigate", { path });
    await s.run("check", readGreeting);
    return { result: await s.close(), safeguards };
  };
  try {
    for (const [path, detail] of [
      ["/script", /^it answered GET \/app\.js with 429 Too Many Requests$/],
      ["/style", /^it answered GET \/app\.css with 429 Too Many Requests$/],
      ["/frame", /^it answered GET \/frame-busy with 429 Too Many Requests$/],
      ["/challenged-frame", /^it answered GET \/frame-checked with a bot challenge$/],
      ["/other-script", /^it answered GET to another website with 429 Too Many Requests$/],
    ] as const) {
      const { result, safeguards } = await visit(path);
      assert.equal(result.verdict, "blocked", path);
      assert.equal(result.safeguards?.stop?.kind, "page-refused", path);
      assert.match(result.safeguards?.stop?.detail ?? "", detail, path);
      assert.deepEqual(result.assertionResults, [], path);
      assert.equal(stopOf(safeguards), undefined, `${path}: one refusal does not end the run`);
    }
    // An image is not what the page shows its words with: a 429 to one changes nothing.
    const image = await visit("/image");
    assert.equal(image.result.verdict, "passed", image.result.reason);
  } finally {
    app.close();
    third.close();
  }
});

/** A block page of the kind Cloudflare answers a request its firewall blocked with: no challenge on it. */
const CLOUDFLARE_BLOCK = `<!doctype html><html><head><title>Access denied</title></head><body><div id="cf-error-details" class="cf-error-details-wrapper"><h1>Access denied</h1><p>The owner of this website has used Cloudflare to restrict access.</p></div></body></html>`;

test("a firewall's block of anything the page uses, told by its header or its block page, ends the scenario as a challenge does; a plain 403 to a request the page sent by itself still does not", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/api/balance") {
      const through = { "cf-ray": "8a1b2c3d4e5f6a7b-LHR", server: "cloudflare" };
      if (hit.query === "?blocked") {
        response.writeHead(403, { "content-type": "text/html; charset=utf-8", ...through });
        return void response.end(CLOUDFLARE_BLOCK);
      }
      if (hit.query === "?denied") {
        response.writeHead(403, { "content-type": "text/plain", "x-vercel-mitigated": "deny" });
        return void response.end("Forbidden");
      }
      // The application's own 403, sent on through the same service.
      response.writeHead(403, { "content-type": "application/json", ...through });
      return void response.end('{"error":"Forbidden"}');
    }
    if (hit.path === "/blocked") {
      response.writeHead(403, { "content-type": "text/html; charset=utf-8", "cf-ray": "8a1b2c3d4e5f6a7b-LHR" });
      return void response.end(CLOUDFLARE_BLOCK);
    }
    page(response, `<title>Account</title><h1>Account</h1><p data-testid="h">Loading</p>
      <script>fetch('/api/balance${hit.query}').then((r) => { document.querySelector('[data-testid=h]').textContent = r.ok ? 'Welcome' : 'Something went wrong'; })</script>`);
  });
  const visit = async (path: string) => {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY, {}, [greeting]);
    await s.run("navigate", { path });
    await s.run("check", readGreeting);
    return { result: await s.close(), safeguards };
  };
  try {
    for (const [path, detail] of [
      ["/?blocked", /^it answered GET \/api\/balance with a block by Cloudflare$/],
      ["/?denied", /^it answered GET \/api\/balance with a block by Vercel$/],
    ] as const) {
      const { result, safeguards } = await visit(path);
      assert.equal(result.verdict, "blocked", path);
      assert.equal(result.safeguards?.stop?.kind, "page-refused", path);
      assert.match(result.safeguards?.stop?.detail ?? "", detail, path);
      assert.equal(stopOf(safeguards), undefined, path);
    }
    // The application's own 403 to a request the page sent by itself, as it loaded, is compared as before.
    const plain = await visit("/");
    assert.equal(plain.result.verdict, "failed", plain.result.reason);
    assert.equal(plain.result.safeguards?.stop, undefined);
    // The page itself blocked: the run ends, as for a challenge on it.
    const blocked = await visit("/blocked");
    assert.equal(blocked.result.verdict, "blocked");
    assert.equal(stopOf(blocked.safeguards)?.kind, "bot-challenge");
    assert.equal(stopOf(blocked.safeguards)?.detail, "the website answered a page load with a block by Cloudflare");
  } finally {
    app.close();
  }
});

test("a firewall's block is told by general markers of common vendors; a refusal with none of them is the website's own", () => {
  const html = (text: string) => `<!doctype html><html><head><title>Blocked</title></head><body>${text}</body></html>`;
  for (const [what, status, headers, body, by] of [
    ["Cloudflare's block page", 403, { "cf-ray": "x" }, CLOUDFLARE_BLOCK, "Cloudflare"],
    ["Cloudflare's older block page", 403, { "cf-ray": "x" }, html("<h1>Sorry, you have been blocked</h1>"), "Cloudflare"],
    ["Cloudflare's mitigation header", 403, { "cf-mitigated": "challenge" }, undefined, "Cloudflare"],
    ["Vercel's mitigation header", 403, { "x-vercel-mitigated": "deny" }, undefined, "Vercel"],
    ["AWS WAF's action header", 403, { "x-amzn-waf-action": "block" }, undefined, "AWS WAF"],
    ["CloudFront's block page", 403, { "x-amz-cf-id": "x" }, html("<h2>The request could not be satisfied.</h2>Request blocked. Generated by cloudfront (CloudFront)"), "AWS WAF"],
    ["Akamai's deny page", 403, { server: "AkamaiGHost" }, html("<h1>Access Denied</h1>Reference&#32;&#35;18&#46;2d351ab8&#46;1557333295&#46;a4e16ab"), "Akamai"],
    ["Akamai's deny page, plain", 403, { server: "AkamaiGHost" }, html("<h1>Access Denied</h1>Reference #18.2d351ab8.1557333295.a4e16ab"), "Akamai"],
    ["Imperva's incident page", 403, { "x-iinfo": "1" }, html("Request unsuccessful. Incapsula incident ID: 1234"), "Imperva"],
    ["Sucuri's block header", 403, { "x-sucuri-block": "1" }, undefined, "Sucuri"],
    ["a 429 by a vendor", 429, { "x-vercel-mitigated": "deny" }, undefined, "Vercel"],
    // None of them: the website's own refusal.
    ["a JSON 403 through Cloudflare", 403, { "cf-ray": "x" }, '{"error":"Forbidden"}', undefined],
    ["the application's own 403 page through Cloudflare", 403, { "cf-ray": "x" }, html("<h1>You may not see this list</h1>"), undefined],
    ["a block page answered with 200", 200, { "cf-ray": "x" }, CLOUDFLARE_BLOCK, undefined],
    ["a reference number without Akamai", 403, {}, html("<h1>Access Denied</h1>Reference #18.2d351ab8"), undefined],
    ["Akamai's own page that is not a deny page", 403, { server: "AkamaiGHost" }, html("<h1>Forbidden</h1>"), undefined],
    ["a plain 403", 403, {}, html("<h1>Forbidden</h1>"), undefined],
  ] as const) {
    assert.equal(firewallBlock(status, headers as Record<string, string>, body), by, what);
  }
});

test("the evidence rule: a write the filter stops on its way to another website, as a redirect, ends the scenario", async () => {
  const app = await site((hit, response) => {
    if (hit.method === "POST") {
      response.writeHead(302, { location: "https://login.example.com/authorize?x=1" });
      return void response.end();
    }
    page(response, `<title>Sign in</title><h1>Home</h1><p data-testid="h">Welcome</p><form method="post" action="/session"><button>Sign in</button></form>`);
  });
  try {
    const s = await open(app.baseUrl, quick("functional"), { ...FUNCTIONAL, confine: true }, {}, [greeting]);
    await s.run("navigate", { path: "/" });
    const signedIn = await s.run("click", { element: button("Sign in") });
    assert.equal(signedIn.ok, false);
    assert.match(signedIn.output, /it stopped a redirect to an address the run's settings do not allow: POST \/session/);
    assert.equal((await s.run("check", readGreeting)).ok, false);
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.request]), [["redirect-away", { method: "POST", path: "/session" }]]);
  } finally {
    app.close();
  }
});

// ---- what the page sends by itself -----------------------------------------------------------------------------------

/** A run's report holding only these results and safeguards, for the words it renders. */
const runReportOf = (results: ScenarioResult[], safeguards: Safeguards): RunReport =>
  ({
    ticketKey: "website",
    pullRequest: { repo: "r", number: 0, headSha: "a".repeat(40), title: "t" },
    environment: { baseUrl: "http://localhost:1", instances: "shared" },
    driver: "test",
    context: { docs: [], changedFiles: [], omitted: [] },
    analysis: { featureSummary: "", requirements: [], ambiguities: [], risks: [], supersessions: [], contradictions: [], conflicts: [] },
    analysisNotes: [],
    plan: { scenarios: [], notes: [], clarifications: [] },
    results,
    confirmations: {},
    timings: [],
    startedAt: new Date(0).toISOString(),
    ticketHash: "",
    safeguards: safeguards.record,
  }) as unknown as RunReport;

/** Waits in real time, for what a page sends some time after an action. */
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits in real time until `done` holds, for at most `ms`. */
async function until(done: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !(await done()) && Date.now() < end; ) await pause(50);
}

/**
 * Has the page tell those listening to it now that a new document has replaced the old one `ms` after it happened. A
 * browser can tell of a request the new document sends before it tells that the document has replaced the old one;
 * this makes that order certain, where otherwise it is a race.
 */
function lateCommit(page: Page, ms = 1_000): void {
  const emitter = page as unknown as { listeners(event: "framenavigated"): ((frame: Frame) => void)[] };
  for (const listener of emitter.listeners("framenavigated")) {
    page.off("framenavigated", listener);
    page.on("framenavigated", (frame) => {
      setTimeout(() => {
        try {
          listener(frame);
        } catch {
          // The page has gone.
        }
      }, ms);
    });
  }
}

/**
 * A page that writes by itself some time after the run acts on it, or as a page the run opened loads: a save 1.5 s
 * after typing stops, a save 1.5 s after a click (as a page that first waits for a token would), and a page that
 * sends a write as it loads. None of them is tied to the run's action.
 */
const WRITES_LATER = `<title>Note</title><h1>Note</h1><p data-testid="h">Welcome</p>
  <label>Note <input aria-label="Note"></label>
  <button type="button" id="send">Send</button>
  <a href="/accept">Join</a>
  <script>
    let typing;
    document.querySelector("input").addEventListener("input", (event) => {
      clearTimeout(typing);
      typing = setTimeout(() => fetch("/autosave", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note: event.target.value }) }).catch(() => {}), 1500);
    });
    document.getElementById("send").addEventListener("click", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      fetch("/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note: "x" }) }).catch(() => {});
    });
  </script>`;
const ACCEPTS_AS_IT_LOADS = `<title>Join</title><h1>Joining</h1><p data-testid="h">Welcome</p>
  <script>fetch("/invitations/accept", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accept: true }) }).catch(() => {})</script>`;

/** Types, clicks and follows the link on `WRITES_LATER`, waiting after each for what the page sends later. */
async function actOnWritesLater(s: Awaited<ReturnType<typeof open>>): Promise<void> {
  assert.equal((await s.run("navigate", { path: "/" })).ok, true);
  assert.equal((await s.run("fill", { element: field("Note"), text: "hello" })).ok, true);
  await pause(2500);
  assert.equal((await s.run("click", { element: button("Send") })).ok, true);
  await pause(2500);
  assert.equal((await s.run("click", { element: link("Join") })).ok, true);
}

test("read-only: a write the page sends by itself, as it loads, after typing, after a click or on a page the run opened, is refused and recorded as its own; none ends the scenario, and nothing is written", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, hit.path === "/accept" ? ACCEPTS_AS_IT_LOADS : WRITES_LATER);
  });
  try {
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    await actOnWritesLater(s);
    const checked = await s.run("check", readGreeting);
    assert.equal(checked.ok, true, checked.output);
    const result = await s.close();
    assert.equal(result.verdict, "passed", result.reason);
    assert.equal(result.safeguards?.stop, undefined);
    assert.equal(result.safeguards?.interference, undefined);
    assert.deepEqual(
      result.safeguards?.pageRequests?.map((p) => [p.sentBy, p.method, p.address, p.outcome]),
      ["/autosave", "/submit", "/invitations/accept"].map((path) => ["the page itself", "POST", `${app.baseUrl}${path}`, "refused because this run only reads"]),
    );
    assert.equal(result.safeguards?.pageRefused, true);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
  } finally {
    app.close();
  }
});

test("functional: a save after typing, one after a click and one a page the run opened sends as it loads reach the application, are recorded as the page's own, and are not counted against the limit", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, hit.path === "/accept" ? ACCEPTS_AS_IT_LOADS : WRITES_LATER);
  });
  const safeguards = quick("functional");
  try {
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await actOnWritesLater(s);
    const result = await s.close();
    assert.equal(result.safeguards?.stop, undefined);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET").map((h) => h.path), ["/autosave", "/submit", "/invitations/accept"]);
    assert.equal(safeguards.record.created.submissions.length, 0, "none of them is a submission");
    assert.deepEqual(
      safeguards.record.created.writes.map((w) => [w.tool, w.method, w.path, w.status, w.sentBy]),
      ["/autosave", "/submit", "/invitations/accept"].map((path) => ["the page", "POST", path, 204, "the page itself"]),
    );
    assert.deepEqual(result.safeguards?.created?.writes.map((w) => w.path), ["/autosave", "/submit", "/invitations/accept"]);
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions, "none of them is counted");
    assert.equal(safeguards.pageWritesSent, 3);
    // The run's report names them as the page's own, not counted.
    const report = renderRunReport(runReportOf([result], safeguards));
    assert.match(report, /\| S1 \| first \| \d \| Write the page sent by itself \(not counted\): POST \/autosave 204 \| \|/);
    assert.match(report, /at most 3 test accounts and 20 writes the run's actions send \(a form submission counts once, and so does every other write an action sets off\); what pages write by themselves is recorded and not counted, and the run ends past 200 of those/);
  } finally {
    app.close();
  }
});

test("functional: a website's own analytics, a write every page sends as it loads, are recorded and never use up the run's 20 writes", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Page</title><h1>Page</h1>
      <script>fetch("/collect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ view: location.pathname }) }).catch(() => {})</script>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  const loads = WRITE_LIMITS.submissions + 5;
  try {
    for (let i = 0; i < loads; i++) {
      const opened = await s.run("navigate", { path: `/page/${i}` });
      assert.equal(opened.ok, true, `load ${i}: ${opened.output}`);
    }
    await until(() => safeguards.record.created.writes.filter((w) => w.status !== undefined).length >= loads);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, loads, "every one reached the application");
    assert.equal(safeguards.record.created.submissions.length, 0);
    assert.deepEqual(
      safeguards.record.created.writes.map((w) => [w.tool, `${w.method} ${w.path}`, w.status, w.sentBy]),
      Array.from({ length: loads }, () => ["the page", "POST /collect", 204, "the page itself"]),
    );
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions, "none of them is counted");
    assert.equal(safeguards.pageWritesSent, loads);
    const result = await s.close();
    assert.equal(result.safeguards?.stop, undefined);
    assert.equal(result.safeguards?.interference, undefined);
    assert.equal(stopOf(safeguards), undefined);
  } finally {
    app.close();
  }
});

test(`functional: a page that writes by itself without end stops the run past ${PAGE_WRITE_LIMIT} such writes, as couldn't test, never failed; the write past the bound is not sent`, async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    const endless = hit.path === "/endless" ? `<script>for (let i = 0; i <= ${PAGE_WRITE_LIMIT}; i++) fetch("/collect", { method: "POST", body: String(i) }).catch(() => { document.body.dataset.refused = "yes"; })</script>` : "";
    page(response, `<title>Busy</title><h1>Busy</h1><p data-testid="h">Welcome</p>${endless}`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL, {}, [greeting]);
  try {
    await s.run("navigate", { path: "/endless" });
    await until(() => s.session.page.evaluate(() => document.body.dataset.refused === "yes").catch(() => false));
    assert.equal(app.hits.filter((h) => h.method === "POST").length, PAGE_WRITE_LIMIT, "the write past the bound was not sent");
    assert.equal(safeguards.pageWritesSent, PAGE_WRITE_LIMIT);
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions, "the run's own limit is untouched");
    const checked = await s.run("check", readGreeting);
    assert.equal(checked.ok, false, "nothing is compared once the run has stopped");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, unchecked(`the website's pages sent more writes by themselves than a run lets through (the page sent more than ${PAGE_WRITE_LIMIT} writes by itself)`));
    assert.deepEqual(result.assertionResults, []);
    assert.equal(result.safeguards?.stop?.kind, "page-write-limit");
    assert.equal(result.safeguards?.stop?.run, true);
    assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.request]), [["write-limit", { method: "POST", path: "/collect" }]]);
    assert.equal(stopOf(safeguards)?.kind, "page-write-limit");
    assert.equal(stopOf(safeguards)?.detail, `the page sent more than ${PAGE_WRITE_LIMIT} writes by itself`);
    // The run's report says why the run ended.
    assert.match(renderRunReport(runReportOf([result], safeguards)), /Couldn't test: the website's pages sent more writes by themselves than a run lets through \(the page sent more than 200 writes by itself\)\./);
    // Another scenario of the same run stops at its first step.
    const sent = app.hits.length;
    const other = await open(app.baseUrl, safeguards, FUNCTIONAL);
    assert.equal((await other.run("navigate", { path: "/" })).ok, false);
    assert.equal((await other.close()).verdict, "blocked");
    assert.equal(app.hits.length, sent, "nothing more was sent");
  } finally {
    app.close();
  }
});

// Whatever action loaded a document, what that document sends once it has been handed its answer is its own, not the
// action's, also when the browser tells of the document's request before it tells that the document has replaced the
// old one (`lateCommit`).

/** Pages that write as they load: before DOMContentLoaded, on the load event, or to another website. */
function writesAsItLoads(elsewhere: string) {
  return site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    const sends: Record<string, string> = {
      "/parse": `fetch("/monitoring", { method: "POST", body: "{}" }).catch(() => {})`,
      "/load": `addEventListener("load", () => fetch("/monitoring", { method: "POST", body: "{}" }).catch(() => {}))`,
      "/elsewhere": `fetch("${elsewhere}/collect", { method: "POST", body: "{}" }).catch(() => {})`,
    };
    page(response, `<title>Home</title><script>${sends[hit.path] ?? ""}</script><h1>Home</h1><p data-testid="h">Welcome</p><a href="${hit.path}">Again</a>`);
  });
}

/** Loads `path` by navigating, then again by a click, in a read-only run whose browser tells of each new page late. */
async function loadTwiceReadOnly(baseUrl: string, path: string): Promise<ScenarioResult> {
  const s = await open(baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
  lateCommit(s.session.page);
  const opened = await s.run("navigate", { path });
  assert.equal(opened.ok, true, `${path}, navigate: ${opened.output}`);
  await pause(1_200);
  const clicked = await s.run("click", { element: link("Again") });
  assert.equal(clicked.ok, true, `${path}, click: ${clicked.output}`);
  await pause(1_200);
  const checked = await s.run("check", readGreeting);
  assert.equal(checked.ok, true, checked.output);
  return s.close();
}

for (const [path, when] of [
  ["/parse", "before DOMContentLoaded"],
  ["/load", "on the load event"],
] as const) {
  test(`read-only: a write a page sends to its own website ${when}, after a navigation or a click loaded it, is the page's own even when the browser tells of the new page late: refused, recorded, and the scenario goes on`, async () => {
    const app = await writesAsItLoads("http://127.0.0.1:9");
    try {
      const result = await loadTwiceReadOnly(app.baseUrl, path);
      assert.equal(result.verdict, "passed", result.reason);
      assert.equal(result.safeguards?.stop, undefined);
      assert.equal(result.safeguards?.interference, undefined);
      assert.deepEqual(
        result.safeguards?.pageRequests?.map((p) => [p.sentBy, p.method, p.address, p.outcome]),
        [["the page itself", "POST", `${app.baseUrl}/monitoring`, "refused because this run only reads"]],
      );
      assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
    } finally {
      app.close();
    }
  });
}

test("read-only: a write a page sends to another website as it loads is the page's own even when the browser tells of the new page late: refused, recorded, and the scenario goes on", async () => {
  const other = await site((_hit, response) => void response.writeHead(204).end());
  const app = await writesAsItLoads(other.baseUrl);
  try {
    const result = await loadTwiceReadOnly(app.baseUrl, "/elsewhere");
    assert.equal(result.verdict, "passed", result.reason);
    assert.equal(result.safeguards?.stop, undefined);
    assert.equal(result.safeguards?.interference, undefined);
    assert.deepEqual(
      result.safeguards?.pageRequests?.map((p) => [p.sentBy, p.method, p.address, p.outcome]),
      [["the page itself", "POST", `${other.baseUrl}/collect`, "refused because this run only reads"]],
    );
    assert.equal(other.hits.length, 0, "the other website was never reached");
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), []);
  } finally {
    app.close();
    other.close();
  }
});

test("read-only: a page that writes as it loads, opened 20 times each way in fresh scenarios, five of them with the new page told late, never ends a scenario", async () => {
  const app = await writesAsItLoads("http://127.0.0.1:9");
  try {
    for (let i = 0; i < 20; i++) {
      const late = i % 4 === 0;
      const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
      if (late) lateCommit(s.session.page, 200);
      for (const path of ["/parse", "/load"]) {
        const opened = await s.run("navigate", { path });
        assert.equal(opened.ok, true, `round ${i}${late ? ", told late" : ""}, ${path}: ${opened.output}`);
        // What a page sends on its load event may come after the navigation has returned, and a page told late is
        // told before the next action.
        if (late || path === "/load") await pause(250);
      }
      const checked = await s.run("check", readGreeting);
      assert.equal(checked.ok, true, `round ${i}: ${checked.output}`);
      const result = await s.close();
      assert.equal(result.verdict, "passed", `round ${i}: ${result.reason}`);
      assert.equal(result.safeguards?.interference, undefined, `round ${i}`);
      assert.deepEqual(result.safeguards?.pageRequests?.map((p) => [p.sentBy, p.address, p.outcome]), [["the page itself", `${app.baseUrl}/monitoring`, "refused because this run only reads"]], `round ${i}`);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
  } finally {
    app.close();
  }
});

test("functional: a write a page sends as it loads is recorded as the page's own and not counted, even when the browser tells of the new page late", async () => {
  const app = await writesAsItLoads("http://127.0.0.1:9");
  const safeguards = quick("functional");
  try {
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    lateCommit(s.session.page);
    for (const path of ["/parse", "/load"]) {
      assert.equal((await s.run("navigate", { path })).ok, true, path);
      await pause(1_200);
    }
    const result = await s.close();
    assert.equal(result.safeguards?.stop, undefined);
    assert.equal(result.safeguards?.interference, undefined);
    assert.deepEqual(safeguards.record.created.writes.map((w) => [w.step, w.tool, `${w.method} ${w.path}`, w.sentBy]), [
      [1, "the page", "POST /monitoring", "the page itself"],
      [2, "the page", "POST /monitoring", "the page itself"],
    ]);
    assert.equal(safeguards.record.created.submissions.length, 0);
    assert.equal(safeguards.submissionsLeft, WRITE_LIMITS.submissions, "neither is counted");
    assert.equal(app.hits.filter((h) => h.method === "POST").length, 2);
  } finally {
    app.close();
  }
});

test("read-only: a form a click's script sends with POST, which loads a page, is still the action's write: refused, and the scenario ends", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return page(response, `<title>Thanks</title><h1>Thanks</h1>`);
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p>
      <button type="button" onclick="const form = document.createElement('form'); form.method = 'post'; form.action = '/newsletter'; document.body.append(form); form.submit()">Join the list</button>`);
  });
  try {
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    lateCommit(s.session.page);
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    await pause(1_200);
    const joined = await s.run("click", { element: button("Join the list") });
    assert.equal(joined.ok, false, joined.output);
    assert.match(joined.output, /a safeguard stopped one of the run's actions \(it stopped a write, in a read-only test: POST \/newsletter\)/);
    assert.equal((await s.run("check", readGreeting)).ok, false, "nothing more is done");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.tool, i.request]), [["read-only-write", "click", { method: "POST", path: "/newsletter" }]]);
    assert.equal(result.safeguards?.pageRequests, undefined);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
  } finally {
    app.close();
  }
});

test("a beacon the old page sends as a click leaves it never reaches the application unrecorded: in a run held to safeguards it is not sent at all", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    if (hit.path === "/next") return page(response, `<title>Next</title><h1>Next</h1><p data-testid="h">Welcome</p>`);
    page(response, `<title>Home</title><h1>Home</h1><a href="/next">Next</a>
      <script>
        addEventListener("pagehide", () => navigator.sendBeacon("/bye", "pagehide"));
        addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") navigator.sendBeacon("/bye", "hidden"); });
      </script>`);
  });
  const leave = async (s: Awaited<ReturnType<typeof open>>) => {
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    assert.equal((await s.run("click", { element: link("Next") })).ok, true);
    await pause(1_000);
  };
  try {
    // Without safeguards, the page does send it.
    const plain = await open(app.baseUrl, undefined, { writes: "all" });
    await leave(plain);
    await plain.close();
    await until(() => app.hits.some((h) => h.path === "/bye"), 3_000);
    assert.ok(app.hits.some((h) => h.method === "POST" && h.path === "/bye"), "the page sends a beacon as it is left");
    const before = app.hits.length;
    for (const scope of ["read_only", "functional"] as const) {
      const safeguards = quick(scope);
      const s = await open(app.baseUrl, safeguards, scope === "read_only" ? READ_ONLY : FUNCTIONAL, {}, [greeting]);
      await leave(s);
      assert.equal((await s.run("check", readGreeting)).ok, true);
      const result = await s.close();
      assert.equal(result.verdict, "passed", `${scope}: ${result.reason}`);
      assert.equal(result.safeguards?.stop, undefined, scope);
      assert.equal(result.safeguards?.interference, undefined, scope);
      // Every write that reached the application is on record: here none did.
      const written = app.hits.slice(before).filter((h) => h.method !== "GET");
      assert.equal(safeguards.record.created.submissions.length + safeguards.record.created.writes.length, written.length, scope);
    }
    await pause(500);
    assert.deepEqual(app.hits.slice(before).filter((h) => h.method !== "GET"), [], "the beacon was not sent");
  } finally {
    app.close();
  }
});

test("after one of the page's own requests was refused, a check that does not match is couldn't test, never failed; one that did not match before it stays failed; a stronger model is not asked", async () => {
  const other = await site((_hit, response) => void response.writeHead(204).end());
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    const own: Record<string, string> = {
      "/noisy": `fetch('/monitoring', { method: 'POST', body: '{}' }).catch(() => {})`,
      "/elsewhere": `fetch('${other.baseUrl}/collect', { method: 'POST', body: '{}' }).catch(() => {})`,
    };
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Hello</p><script>${own[hit.path] ?? ""}</script>
      <button type="button" onclick="fetch('${other.baseUrl}/collect', { method: 'POST', body: '{}' }).catch(() => {})">Share</button>`);
  });
  try {
    // A mismatch after the page's own write was refused.
    const s = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    await s.run("navigate", { path: "/noisy" });
    await s.run("check", readGreeting);
    const undecided = await s.close();
    assert.equal(undecided.verdict, "blocked");
    assert.match(undecided.reason, /^Not checked: A1\. Couldn't test: a request the page made was refused because this run only reads, so the page may not have behaved as it does for a visitor\./);
    assert.equal(undecided.safeguards?.stop, undefined);
    assert.deepEqual(undecided.assertionResults, []);
    assert.deepEqual(undecided.safeguards?.setAside?.map((r) => [r.assertionId, r.pass, r.actual]), [["A1", false, "Hello"]]);
    assert.equal(needsEscalation(undecided, undefined), undefined, "a stronger model would meet the same refusal");
    // A mismatch before it stays a failure.
    const t = await open(app.baseUrl, quick("read_only"), READ_ONLY, {}, [greeting]);
    await t.run("navigate", { path: "/quiet" });
    await t.run("check", readGreeting);
    await t.run("navigate", { path: "/noisy" });
    await t.run("check", readGreeting);
    const failed = await t.close();
    assert.equal(failed.verdict, "failed", failed.reason);
    assert.equal(failed.safeguards?.pageRefused, true);
    assert.equal(failed.safeguards?.setAside, undefined);
    // Functional: the page's own write to another website is refused, recorded, and the same rule holds.
    const u = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [greeting]);
    await u.run("navigate", { path: "/elsewhere" });
    await u.run("check", readGreeting);
    const elsewhere = await u.close();
    assert.equal(elsewhere.verdict, "blocked");
    assert.match(elsewhere.reason, /^Not checked: A1\. Couldn't test: a request the page made was refused because this run sends no write to another website, so the page may not have behaved as it does for a visitor\./);
    assert.deepEqual(elsewhere.safeguards?.pageRequests?.map((p) => [p.method, p.address, p.outcome]), [["POST", `${other.baseUrl}/collect`, "refused because this run sends no write to another website"]]);
    // A write to another website that the run's click sets off ends the scenario, as before.
    const v = await open(app.baseUrl, quick("functional"), FUNCTIONAL, {}, [greeting]);
    await v.run("navigate", { path: "/" });
    const shared = await v.run("click", { element: button("Share") });
    assert.equal(shared.ok, false);
    const stopped = await v.close();
    assert.equal(stopped.safeguards?.stop?.kind, "safeguard-interfered");
    assert.deepEqual(stopped.safeguards?.interference?.map((i) => [i.kind, i.tool, i.request]), [["request-filter", "click", { method: "POST" }]]);
    assert.equal(other.hits.length, 0, "the other website was never reached");
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written to the application in the read-only runs");
  } finally {
    app.close();
    other.close();
  }
});

test("a read the page sends by itself may go to a public https host of another website, a frame among them, and is recorded; a navigation of the page, a local or plain http address, a write, and what the run's action sets off are refused as before", async () => {
  // Hosts under example.net, which resolve nowhere: the requests let through fail on the network, which is not a
  // refusal and decides nothing.
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    const uses: Record<string, string> = {
      "/": `<iframe title="map" src="https://frames.example.net/embed?key=1"></iframe><img alt="" src="https://img.example.net/p.png">
        <script>fetch('https://data.example.net/feed').catch(() => {}); fetch('https://collect.example.net/e', { method: 'POST', body: '{}' }).catch(() => {})</script>`,
      "/http-frame": `<iframe src="http://frames.example.net/embed"></iframe>`,
      "/private-frame": `<iframe src="https://10.0.0.8/embed"></iframe>`,
      "/internal-frame": `<iframe src="https://intranet.corp/embed"></iframe>`,
      "/away": `<script>location.href = 'https://away.example.net/'</script>`,
      "/later": `<button type="button" onclick="document.body.append(Object.assign(document.createElement('iframe'), { src: 'https://frames.example.net/later' }))">Show map</button>
        <button type="button" onclick="fetch('https://collect.example.net/e', { method: 'POST', body: '{}' }).catch(() => {})">Share</button>`,
    };
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p>${uses[hit.path] ?? ""}`);
  });
  const visit = async (path: string, act?: (s: Awaited<ReturnType<typeof open>>) => Promise<unknown>) => {
    const s = await open(app.baseUrl, quick("read_only"), { ...READ_ONLY, thirdPartyAssets: true }, {}, [greeting]);
    await s.run("navigate", { path });
    await act?.(s);
    await s.run("check", readGreeting);
    return s.close();
  };
  try {
    // The page's own reads of other websites, a frame among them, are let through and recorded; its own write there
    // is refused and recorded; the scenario goes on.
    const home = await visit("/");
    assert.equal(home.verdict, "passed", home.reason);
    assert.equal(home.safeguards?.interference, undefined);
    assert.deepEqual(
      new Set(home.safeguards?.pageRequests?.map((p) => `${p.method} ${p.address} ${p.outcome}`)),
      new Set([
        "GET https://frames.example.net/embed let through",
        "GET https://img.example.net/p.png let through",
        "GET https://data.example.net/feed let through",
        "POST https://collect.example.net/e refused because this run only reads",
      ]),
    );
    // Refused as before, and the scenario ends: a frame over plain http, or from a local or private address, and a
    // navigation of the page itself to another website.
    for (const [path, request] of [
      ["/http-frame", { method: "GET" }],
      ["/private-frame", { method: "GET" }],
      ["/internal-frame", { method: "GET" }],
      ["/away", { method: "GET" }],
    ] as const) {
      const result = await visit(path);
      assert.equal(result.verdict, "blocked", path);
      assert.equal(result.safeguards?.stop?.kind, "safeguard-interfered", path);
      assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.request]), [["request-filter", request]], path);
      assert.equal(result.safeguards?.pageRequests, undefined, path);
    }
    // What the run's click sets off keeps the rules it had: a frame from another website is refused, and so is a
    // write there; each ends the scenario.
    for (const [control, kind] of [["Show map", "request-filter"], ["Share", "read-only-write"]] as const) {
      const result = await visit("/later", (s) => s.run("click", { element: button(control) }));
      assert.equal(result.verdict, "blocked", control);
      assert.deepEqual(result.safeguards?.interference?.map((i) => [i.kind, i.tool]), [[kind, "click"]], control);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was written");
  } finally {
    app.close();
  }
});

test("the run's end counts what its actions set off while they are carried out, never what a page sends as it settles, and one address once in the window", async () => {
  const app = await site((hit, response) => {
    if (hit.path.startsWith("/api/")) return page(response, "", 503);
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="t">0</p>
      ${hit.path === "/quiet" ? "" : "<script>setInterval(() => fetch('/api/poll').catch(() => {}), 200)</script>"}
      <button type="button" onclick="const t = document.querySelector('[data-testid=t]'); t.textContent = String(Number(t.textContent) + 1)">Add one</button>
      <button type="button" onclick="for (let i = 0; i < 5; i++) fetch('/api/items').catch(() => {})">Load items</button>`);
  });
  try {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY);
    await s.run("navigate", { path: "/" });
    // The page's poll fails all the while, as the run waits for the page to settle; the run's click sends nothing.
    assert.equal((await s.run("click", { element: button("Add one") })).ok, true);
    assert.equal(stopOf(safeguards), undefined, "the page's own poll does not end the run");
    assert.ok(safeguards.record.refusals <= 1, `the poll counts once at most (${safeguards.record.refusals})`);
    // Five failures of one address the run's click set off count once.
    await s.run("navigate", { path: "/quiet" });
    const before = safeguards.record.refusals;
    assert.equal((await s.run("click", { element: button("Load items") })).ok, true);
    assert.equal(safeguards.record.refusals - before, 1);
    assert.equal(stopOf(safeguards), undefined);
    await s.close();
  } finally {
    app.close();
  }
});

test("a query makes no new address for the run's end: a page's poll with a cache-buster counts once in the window", async () => {
  const app = await site((hit, response) => {
    if (hit.path.startsWith("/api/")) return page(response, "", 503);
    page(response, `<title>Search</title><h1>Search</h1><p data-testid="t">0</p>
      <script>setInterval(() => fetch('/api/poll?_=' + Date.now() + '-' + Math.random()).catch(() => {}), ${hit.path === "/slow" ? 1000 : 200})</script>
      <button type="button" onclick="const t = document.querySelector('[data-testid=t]'); t.textContent = String(Number(t.textContent) + 1)">Add one</button>
      <form method="get" action="/results"><label for="a">Name</label><input id="a"><label for="b">City</label><input id="b"><button>Search</button></form>`);
  });
  try {
    const safeguards = quick("read_only");
    const s = await open(app.baseUrl, safeguards, READ_ONLY);
    await s.run("navigate", { path: "/" });
    // Every 200 ms, as the run clicks a button that sends nothing.
    assert.equal((await s.run("click", { element: button("Add one") })).ok, true);
    assert.equal(stopOf(safeguards), undefined, "a poll every 200 ms");
    // Every second, as the run fills a form field by field.
    await s.run("navigate", { path: "/slow" });
    for (const [i, label] of ["Name", "City", "Name", "City", "Name"].entries()) {
      assert.equal((await s.run("fill", { element: field(label), text: "x" })).ok, true, `fill ${i}`);
    }
    assert.equal(stopOf(safeguards), undefined, "a poll every second");
    assert.ok(safeguards.record.refusals < REFUSALS.count, `${safeguards.record.refusals} refusals counted`);
    await s.close();
  } finally {
    app.close();
  }
});

test("functional: a link whose page script sends a write is followed without making a submission; the write is recorded and counted", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Page</title><h1>Page</h1><a href="/p/next" onclick="fetch('/ingest/e', { method: 'POST', body: '{}' }).catch(() => {})">Next</a>`);
  });
  const safeguards = quick("functional");
  // The run has three writes left.
  for (let i = 3; i < WRITE_LIMITS.submissions; i++) safeguards.admitSubmission({ scenario: "S0", attempt: "first", step: 1, tool: "click", requests: [] });
  try {
    const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await s.run("navigate", { path: "/" });
    for (let i = 0; i < 3; i++) {
      assert.equal((await s.run("click", { element: link("Next") })).ok, true, `click ${i}`);
      await s.run("navigate", { path: "/" });
    }
    assert.equal(safeguards.record.created.submissions.length, WRITE_LIMITS.submissions - 3, "none of them is a submission");
    assert.equal(safeguards.submissionsLeft, 0, "each of them counts");
    assert.equal(stopOf(safeguards), undefined);
    // One more is past the limit: it is refused at the request, and the scenario ends.
    const over = await s.run("click", { element: link("Next") });
    assert.equal(over.ok, false);
    assert.match(over.output, /the run reached its limit of 20 writes \(17 form submissions and 3 other writes\)/);
    const result = await s.close();
    assert.equal(result.safeguards?.stop?.kind, "submission-limit");
    assert.deepEqual(result.safeguards?.created?.writes.map((w) => [w.tool, w.method, w.path]), Array.from({ length: 3 }, () => ["click", "POST", "/ingest/e"]));
    assert.equal(app.hits.filter((h) => h.method === "POST").length, 3, "the fourth was not sent");
  } finally {
    app.close();
  }
});

test("every path the safeguards record is sanitised as the run's other records are: nothing of the test data", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Profile</title><h1>Profile</h1>
      <form onsubmit="event.preventDefault(); fetch(location.pathname + '/save', { method: 'POST', body: 'x' })"><button>Save</button></form>
      <button type="button" onclick="fetch(location.pathname + '/notes', { method: 'PUT', body: 'y' })">Note</button>
      <button type="button" onclick="fetch(location.pathname + '/remove', { method: 'POST' }).catch(() => {})">Tidy</button>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL, { a: "new-account" });
  try {
    await s.run("navigate", { path: "/u/{{secret:a.email}}" });
    const address = app.hits.find((h) => h.path.startsWith("/u/"))!.path.split("/")[2]!;
    assert.match(decodeURIComponent(address), /^releaseproof-[a-z]{10}@example\.com$/, "the page's path holds the made-up address");
    assert.equal((await s.run("click", { element: button("Save") })).ok, true);
    assert.equal((await s.run("click", { element: button("Note") })).ok, true);
    assert.equal((await s.run("click", { element: button("Tidy") })).ok, false);
    const result = await s.close();
    const shown = "/u/{{secret:a.email}}";
    assert.deepEqual(safeguards.record.created.submissions.map((m) => [m.page, m.form, m.requests.map((r) => r.path)]), [[shown, `${shown}/save`, [`${shown}/save`]]]);
    assert.deepEqual(safeguards.record.created.writes.map((w) => w.path), [`${shown}/notes`]);
    assert.deepEqual(result.safeguards?.interference?.map((i) => i.request?.path), [`${shown}/remove`]);
    assert.equal(result.safeguards?.stop?.detail, `it stopped an action that deletes, removes or cancels something: POST ${shown}/remove`);
    const recorded = JSON.parse(await readFile(path.join(result.evidence.dir, "result.json"), "utf8")) as ScenarioResult;
    for (const text of [JSON.stringify(safeguards.record), JSON.stringify(result.safeguards), JSON.stringify(recorded.safeguards)]) {
      assert.ok(text.includes(shown), "the path is recorded");
      assert.ok(!text.includes(decodeURIComponent(address)) && !text.includes(address), "with no made-up address");
    }
  } finally {
    app.close();
  }
});

test("a proved test environment that states no scope keeps the behaviour it had: no write limits, and removals go through", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Basket</title><h1>Basket</h1><form method="post" action="/basket/remove"><button>Remove</button></form>`);
  });
  // What the dashboard sends for its demo application and for a website its workspace proved and marked as a test
  // environment: writes everything, signs up accounts, and is confined.
  const settings = { writes: "all", testAccounts: "sign-up", confine: true } as const;
  const manifest = Manifest.parse({ baseUrl: app.baseUrl, ...settings });
  assert.equal(Safeguards.of(manifest), undefined);
  const s = await open(app.baseUrl, Safeguards.of(manifest), settings);
  try {
    await s.run("navigate", { path: "/basket" });
    assert.equal((await s.run("click", { element: button("Remove") })).ok, true);
    for (let i = 0; i <= WRITE_LIMITS.submissions; i++) assert.equal((await s.run("api_request", { method: "POST", path: "/basket/items", body: { n: i } })).ok, true, `write ${i}`);
    const result = await s.close();
    assert.equal(result.safeguards, undefined);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, WRITE_LIMITS.submissions + 2);
    assert.ok(app.hits.some((h) => h.method === "POST" && h.path === "/basket/remove"));
  } finally {
    app.close();
  }
});

test("a path the safeguards record is decoded before it is sanitised: a made-up address sent percent-encoded is not recorded; one that cannot be decoded is not shown", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    page(response, `<title>Profile</title><h1>Profile</h1>
      <button type="button" onclick="const e = decodeURIComponent(location.pathname.split('/')[2]); fetch('/u/' + encodeURIComponent(e) + '/notes', { method: 'PUT', body: 'y' })">Note</button>
      <button type="button" onclick="fetch('/u/%E0%A4%A/notes', { method: 'PUT', body: 'y' })">Odd note</button>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL, { a: "new-account" });
  try {
    await s.run("navigate", { path: "/u/{{secret:a.email}}" });
    assert.equal((await s.run("click", { element: button("Note") })).ok, true);
    assert.equal((await s.run("click", { element: button("Odd note") })).ok, true);
    await s.close();
    const sent = app.hits.filter((h) => h.method === "PUT").map((h) => h.path);
    assert.match(sent[0] ?? "", /^\/u\/releaseproof-[a-z]{10}%40example\.com\/notes$/, "the page sent the address percent-encoded");
    assert.deepEqual(safeguards.record.created.writes.map((w) => w.path), ["/u/{{secret:a.email}}/notes", HIDDEN_PATH]);
    assert.ok(!JSON.stringify(safeguards.record).includes("example.com"));
  } finally {
    app.close();
  }
});

test("a manifest that states no scope runs as it did before scopes existed: the manifest the dashboard sends for a proved website passes with its own analytics and an embedded frame", async () => {
  const other = await site((_hit, response) => page(response, "<title>Video</title><p>video</p>"));
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return void response.writeHead(204).end();
    const extra =
      hit.path === "/frame"
        ? `<iframe src="${other.baseUrl.replace("127.0.0.1", "localhost")}/embed" width="300" height="150"></iframe>`
        : `<script>fetch('/collect', { method: 'POST', body: '{}' }).catch(() => {})</script>`;
    page(response, `<title>Home</title><h1>Home</h1><p data-testid="h">Welcome</p>${extra}`);
  });
  const settings = { writes: "none", confine: true, thirdPartyAssets: true } as const;
  const manifest = Manifest.parse({ baseUrl: app.baseUrl, ...settings });
  assert.equal(Safeguards.of(manifest), undefined, "no safeguards");
  try {
    for (const path of ["/", "/frame"]) {
      const s = await open(app.baseUrl, Safeguards.of(manifest), settings, {}, [greeting]);
      await s.run("navigate", { path });
      const checked = await s.run("check", readGreeting);
      assert.equal(checked.ok, true, `${path}: ${checked.output}`);
      const result = await s.close();
      assert.equal(result.verdict, "passed", `${path}: ${result.reason}`);
      assert.equal(result.safeguards, undefined, path);
    }
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "the request filter kept the page's write from the website, as it did");
    assert.ok(app.hits.length > 0 && app.hits.every((h) => !h.ua.includes(USER_AGENT_TOKEN)), "the browser's own user-agent");
  } finally {
    app.close();
    other.close();
  }
});

// ---- the user-agent (S7) ------------------------------------------------------------------------------------

test("a run with a scope says who it is: the browser's own user-agent with ReleaseProof's suffix, and nothing else changed; a run with none sends the browser's own", async () => {
  assert.equal(USER_AGENT_TOKEN, "ReleaseProof");
  // The suffix names no address: there is no public page for a website's operator yet, and none is made up.
  assert.match(USER_AGENT_SUFFIX, /^ReleaseProof\/[\w.]+$/);
  assert.doesNotMatch(USER_AGENT_SUFFIX, /\(|\+|https?:|\.invalid/);
  const app = await site((hit, response) => {
    if (hit.path === "/ping") return void response.end("ok");
    page(response, hit.path === "/plain" ? "<title>Plain</title><h1>Plain</h1>" : "<title>Home</title><h1>Home</h1><script>fetch('/ping')</script>");
  });
  const HINTS = ["sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"] as const;
  const BRANDS = "navigator.userAgentData ? JSON.stringify(navigator.userAgentData.brands) : ''";
  try {
    for (const safeguards of [undefined, quick("read_only")]) {
      const s = await open(app.baseUrl, safeguards, safeguards ? READ_ONLY : {});
      // The engine's own first look at the website, sent outside the page: the same user-agent.
      const looked = app.hits.length;
      // The same browser without the change: a context of its own with nothing set.
      const plain = await s.session.context.browser()!.newContext();
      try {
        const bare = await plain.newPage();
        await bare.goto(`${app.baseUrl}/plain`);
        const own = (await bare.evaluate("navigator.userAgent")) as string;
        const unchanged = app.hits.find((h) => h.path === "/plain")!;
        assert.equal(unchanged.ua, own);
        for (const hint of HINTS) assert.ok(unchanged.headers[hint], `the browser sends ${hint}`);
        await s.run("navigate", { path: "/" });
        const first = app.hits.slice(0, looked);
        const shown = app.hits.slice(looked).filter((h) => h.path !== "/plain");
        assert.ok(first.length > 0, "the first look");
        assert.deepEqual(shown.map((h) => h.path).sort(), ["/", "/ping"], "the page and its request");
        // With no scope, nothing about the browser changes (`scopeOf`).
        const says = safeguards ? `${own} ${USER_AGENT_SUFFIX}` : own;
        for (const hit of first) assert.equal(hit.ua, says, hit.path);
        for (const hit of shown) {
          assert.equal(hit.ua, says, hit.path);
          for (const hint of HINTS) assert.equal(hit.headers[hint], unchanged.headers[hint], `${hit.path}: ${hint} is the browser's own`);
        }
        assert.equal(await s.session.page.evaluate("navigator.userAgent"), says);
        const brands = (await s.session.page.evaluate(BRANDS)) as string;
        assert.ok(brands !== "", "the page can read the brands");
        assert.equal(brands, await bare.evaluate(BRANDS));
      } finally {
        await plain.close();
        await s.close();
        app.hits.length = 0;
      }
    }
  } finally {
    app.close();
  }
});

// ---- the run ---------------------------------------------------------------------------------------------------

test("a scenario stopped by a safeguard is not escalated: a stronger model meets the same rule", () => {
  const result = (): ScenarioResult => ({ scenarioId: "S1", title: "t", mode: "agent", verdict: "blocked", reason: "Couldn't test", environment: { baseUrl: "" }, assertionResults: [], observations: {}, steps: [{ tool: "navigate", input: {}, ok: true, summary: "" }], evidence: { dir: "" }, startedAt: "", durationMs: 0 });
  assert.equal(needsEscalation({ ...result(), safeguards: { stop: { kind: "real-payment", words: "a real payment would be needed", detail: "", run: false } } }, undefined), undefined);
  assert.notEqual(needsEscalation(result(), undefined), undefined, "without the stop it would be");
});

test("a website that refuses the run while it is mapped ends the run before any model is asked, and the report says so", async () => {
  const app = await site((hit, response) =>
    // Links the criteria lead to, each by a word of its own: discovery of a run on a website follows only those.
    page(response, `<title>Unavailable</title><h1>Unavailable</h1>${["/address", "/hours", "/prices", "/staff", "/news", "/directions"].map((p) => `<a href="${p}">${p.slice(1)}</a>`).join("")}`, hit.path === "/robots.txt" || hit.path === "/sitemap.xml" ? 404 : 503),
  );
  const dir = await mkdtemp(path.join(tmpdir(), "rp-safeguards-run-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  await writeFile(manifestFile, "x");
  const asked: string[] = [];
  const driver: Driver = {
    label: "stand-in (test)",
    live: true,
    async task(job) {
      asked.push(job.name);
      throw new Error("no model in this test");
    },
    async session() {
      return undefined;
    },
    async close() {},
  };
  const ticket: Ticket = { key: "website", summary: "The website", description: "Acceptance criteria:\n1. The home page links to the address, the hours, the prices, the staff, the news and the directions.", comments: [] };
  const pullRequest: PullRequest = { repo: "acme/site", number: 1, title: "The website", body: "", headSha: "a".repeat(40), headRef: "f", baseRef: "main", files: [] };
  const authority: AuthorityInputs = {
    ticketProvenance: { via: "jira-api", site: "example.atlassian.net" },
    authority: Authority.parse({ requirementOwners: { github: [], jira: [], fixtureAuthors: [] } }),
    protectedRevision: "c".repeat(40),
    approvedDocs: [],
    commits: [pullRequest.headSha],
    comments: [],
  };
  try {
    const report = await runPipeline({
      ticket,
      pullRequest,
      manifest: Manifest.parse({ baseUrl: app.baseUrl, ...READ_ONLY, confine: true }),
      manifestFile,
      authority,
      driver,
      budget: new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES),
      outDir: path.join(dir, "out"),
      maxScenarios: 5,
      concurrency: 1,
      allowShaMismatch: true,
    });
    assert.deepEqual(asked, [], "no model was asked anything");
    assert.match(report.stopped ?? "", /^Couldn't test: the website refused automated access \(5 answers of 403, 429 or 5xx within 10 seconds/);
    assert.equal(report.safeguards?.scope, "read_only");
    assert.equal(report.safeguards?.stop?.kind, "website-refused");
    assert.equal(report.safeguards?.userAgent, USER_AGENT_SUFFIX);
    assert.deepEqual(report.results, []);
    assert.ok(app.hits.filter((h) => h.path !== "/robots.txt" && h.path !== "/sitemap.xml").length <= REFUSALS.count + 1, `the website was left alone once it said no (${app.hits.map((h) => h.path).join(" ")})`);
    const markdown = renderRunReport(report);
    assert.match(markdown, /- Safeguards: read-only; at most 2 actions a second with bursts of 10/);
    assert.match(markdown, /\*\*Ended early:\*\* Couldn't test: the website refused automated access/);
  } finally {
    app.close();
  }
});
