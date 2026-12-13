// The safeguards a run keeps on a website whatever its criteria or its model ask: the scope (read-only or
// functional), the pace of its actions, the stop when the website refuses it or challenges it as a bot, the write
// limits of a functional run, and the user-agent that says who it is. Local pages, a real browser; no model.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import {
  challengeOn,
  luhn,
  Pacer,
  PACING,
  REFUSALS,
  Safeguards,
  scopeOf,
  SessionGuard,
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
import { Manifest, type Assertion, type PullRequest, type ScenarioResult, type Ticket } from "../src/schema.ts";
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

// ---- scope ---------------------------------------------------------------------------------------------------

test("the scope is read_only or functional; the older test-environment switch still works and means functional", () => {
  const baseUrl = "https://app.example.com";
  // The switch the dashboard set before scopes existed: a test environment writes everything and signs up accounts.
  assert.equal(scopeOf(Manifest.parse({ baseUrl, writes: "all", testAccounts: "sign-up" })), "functional");
  assert.equal(Safeguards.of(Manifest.parse({ baseUrl, writes: "all", testAccounts: "sign-up" }))?.scope, "functional");
  // And a website that may not be written to is read-only.
  assert.equal(scopeOf(Manifest.parse({ baseUrl, writes: "none" })), "read_only");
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
});

test("read-only: a search form sent with GET is used; a form sent with POST is not, by click or by Enter", async () => {
  const app = await site((hit, response) => {
    if (hit.path === "/search") return page(response, `<title>Results</title><h1>Results for ${hit.query.length > 0 ? "the query" : "nothing"}</h1>`);
    page(response, `<title>Home</title><h1>Home</h1>
      <form method="get" action="/search" role="search"><label>Search <input name="q"></label><button>Search</button></form>
      <form method="post" action="/newsletter"><label>Your name <input name="name"></label><button>Subscribe</button></form>
      <form action="/feedback" method="get"><button formmethod="post" formaction="/feedback">Send feedback</button></form>`);
  });
  const s = await open(app.baseUrl, quick("read_only"), READ_ONLY);
  try {
    assert.equal((await s.run("navigate", { path: "/" })).ok, true);
    assert.equal((await s.run("fill", { element: field("Search"), text: "lamps" })).ok, true);
    const searched = await s.run("press", { element: field("Search"), key: "Enter" });
    assert.equal(searched.ok, true, searched.output);
    assert.ok(app.hits.some((h) => h.method === "GET" && h.path === "/search" && h.query === "?q=lamps"), "the GET search was sent");

    await s.run("navigate", { path: "/" });
    await s.run("fill", { element: field("Your name"), text: "Test" });
    const clicked = await s.run("click", { element: button("Subscribe") });
    assert.equal(clicked.ok, false);
    assert.match(clicked.output, /submit a form with POST, which is a write, and this test is read-only/);
    assert.equal(lastStep(s.session).failure, "refused");
    const pressed = await s.run("press", { element: field("Your name"), key: "Enter" });
    assert.equal(pressed.ok, false, "Enter in a field of a POST form submits it, so it is refused too");
    // A button that sends its form with POST although the form says GET.
    assert.equal((await s.run("click", { element: button("Send feedback") })).ok, false);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was sent with POST");
    // Refusals end nothing: the scenario goes on.
    assert.equal(s.session.outcome, undefined);
  } finally {
    await s.close();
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
  const session = { baseUrl: "http://127.0.0.1:9", scenario: { id: "S1" }, steps: [] } as unknown as Session;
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
    assert.match(result.reason, /^Couldn't test: the website refused automated access \(5 answers of 403, 429 or 5xx within 10 seconds, the last 503\)\. This says nothing about whether the requirement is met\.$/);
    assert.equal(result.safeguards?.stop?.kind, "website-refused");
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
    if (hit.path === "/api/items") return page(response, "", 429);
    page(response, `<title>Items</title><h1>Items</h1>
      ${Array.from({ length: 8 }, (_, i) => `<img alt="" src="/broken/${i}.png">`).join("")}
      <script src="${third.baseUrl}/tag.js"></script>
      <script>fetch("${third.baseUrl}/collect", { mode: "no-cors" }).catch(() => {});</script>
      <button type="button" onclick="for (let i = 0; i < 5; i++) fetch('/api/items').catch(() => {})">Load items</button>`);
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
      assert.match(result.reason, /^Couldn't test: the website refused automated access/);
    }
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
  // The older test-environment switch, with no scope stated: functional.
  const manifest = { writes: "all", testAccounts: "sign-up" } as const;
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
    for (const account of accounts) assert.match(account.address, /^releaseproof-[a-z]{10}@example\.com$/);
    assert.deepEqual(accounts.map((a) => a.step), [4, 5, 6], "each with the step that made it");
    // The fourth is not made.
    const posts = app.hits.filter((h) => h.method === "POST").length;
    const fourth = await s.run("api_request", { method: "POST", path: "/sign-up", body: { email: address("d"), password: "{{secret:d.password}}" } });
    assert.equal(fourth.ok, false);
    assert.match(fourth.output, /the run reached its limit of test accounts/);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, posts, "the fourth sign-up was not sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, /^Couldn't test: the run reached its limit of test accounts/);
    assert.equal(result.safeguards?.created?.accounts.length, 3);
    // Nothing secret is on record: no password, no body.
    const recorded = JSON.stringify(safeguards.record);
    assert.ok(!/password|Rp-/.test(recorded), recorded);

    // A later scenario that needs a new account is not started.
    const later = await open(app.baseUrl, safeguards, manifest, { e: "new-account" });
    assert.equal(later.session.outcome?.kind, "blocked");
    const ended = await later.close();
    assert.equal(ended.verdict, "blocked");
    assert.match(ended.reason, /^Couldn't test: the run reached its limit of test accounts/);
    assert.deepEqual(ended.steps, []);
  } finally {
    app.close();
  }
});

test("functional: at most 20 form submissions in a run, each recorded by form and page path, never with its body", async () => {
  const app = await site((hit, response) => {
    if (hit.method === "POST") return page(response, `<title>Thanks</title><h1>Thanks</h1><a href="/contact">Again</a>`);
    page(response, `<title>Contact</title><h1>Contact us</h1>
      <form method="post" action="/contact/send?ref=page"><label>Message <textarea name="message"></textarea></label><button>Send</button></form>
      <button type="button" onclick="fetch('/notes', { method: 'POST', body: 'a' }); fetch('/notes/2', { method: 'PUT', body: 'b' })">Save notes</button>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/contact" });
    await s.run("fill", { element: field("Message"), text: "A private message" });
    assert.equal((await s.run("click", { element: button("Send") })).ok, true);
    await s.run("navigate", { path: "/contact" });
    // A click that makes the page send two writes is one submission.
    assert.equal((await s.run("click", { element: button("Save notes") })).ok, true);
    const [form, notes] = safeguards.record.created.submissions;
    assert.deepEqual(form, { scenario: "S1", attempt: "first", step: 3, tool: "click", page: "/contact", form: "/contact/send", requests: [{ method: "POST", path: "/contact/send", status: 200 }] });
    assert.equal(notes!.requests.length, 2);
    assert.deepEqual(notes!.requests.map((r) => `${r.method} ${r.path}`), ["POST /notes", "PUT /notes/2"]);
    assert.ok(!JSON.stringify(safeguards.record).includes("private message"), "no body is on record");
    // Up to the limit.
    for (let i = safeguards.record.created.submissions.length; i < WRITE_LIMITS.submissions; i++) {
      assert.equal((await s.run("api_request", { method: "POST", path: "/contact/send", body: { message: `n${i}` } })).ok, true);
    }
    assert.equal(safeguards.record.created.submissions.length, 20);
    const sent = app.hits.filter((h) => h.method !== "GET").length;
    await s.run("navigate", { path: "/contact" });
    const over = await s.run("click", { element: button("Send") });
    assert.equal(over.ok, false);
    assert.match(over.output, /the run reached its limit of form submissions/);
    assert.equal(app.hits.filter((h) => h.method !== "GET").length, sent, "the 21st was not sent");
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    assert.match(result.reason, /^Couldn't test: the run reached its limit of form submissions/);
  } finally {
    app.close();
  }
});

test("a write the page sends by itself past the limit, while the run acts, is refused at the request and stops the scenario", async () => {
  const app = await site((_hit, response) => page(response, `<title>Notes</title><h1>Notes</h1><button type="button" onclick="fetch('/notes', { method: 'POST', body: 'x' })">Save</button>`));
  const safeguards = quick("functional");
  for (let i = 0; i < WRITE_LIMITS.submissions; i++) safeguards.admitSubmission({ scenario: "S0", attempt: "first", step: 1, tool: "click", requests: [] });
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/" });
    const saved = await s.run("click", { element: button("Save") });
    assert.equal(saved.ok, false);
    assert.match(saved.output, /the run reached its limit of form submissions/);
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
  const form = (extra: string) => `${extra}<form method="post" action="/pay"><label>Card number <input name="cardnumber" autocomplete="cc-number"></label><label>CVC <input name="cvc"></label><button>Pay now</button></form>`;
  const pages: Record<string, string> = {
    "/real": `<title>Checkout</title><h1>Checkout</h1>${form("")}`,
    "/test": `<title>Checkout</title><h1>Checkout</h1><p>Test mode: payments here are simulated. Use the test card 4242 4242 4242 4242.</p>${form("")}`,
    "/provider": `<title>Checkout</title><h1>Checkout</h1><script>window.paymentsKey = "pk_test_TYooMQauvdEDq54NiTphI7jx";</script>${form("")}`,
    "/live": `<title>Checkout</title><h1>Checkout</h1><p>Test mode</p><script>window.paymentsKey = "pk_live_51Habcdefghijklmnop";</script>${form("")}`,
    "/order": `<title>Review</title><h1>Review your order</h1><form method="post" action="/order"><button>Place order</button></form>`,
  };
  const app = await site((hit, response) => page(response, hit.method === "POST" ? "<title>Paid</title><h1>Paid</h1>" : (pages[hit.path] ?? "<title>Missing</title>")));
  const safeguards = quick("functional");
  try {
    // No test mode: entering card details is a real payment, and the scenario stops as couldn't test.
    for (const where of ["/real", "/live"]) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      await s.run("navigate", { path: where });
      const typed = await s.run("fill", { element: field("Card number"), text: "4242 4242 4242 4242" });
      assert.equal(typed.ok, false);
      assert.match(typed.output, /a real payment would be needed/);
      const result = await s.close();
      assert.equal(result.verdict, "blocked");
      assert.match(result.reason, /^Couldn't test: a real payment would be needed/);
      assert.equal(result.safeguards?.stop?.kind, "real-payment");
      assert.equal(result.safeguards?.stop?.run, false, "only the scenario ends");
    }
    // A button that pays, on a page with no test mode.
    const order = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await order.run("navigate", { path: "/order" });
    assert.equal((await order.run("click", { element: button("Place order") })).ok, false);
    assert.match((await order.close()).reason, /^Couldn't test: a real payment would be needed/);

    // Test mode shown in words: a number that is not a published test number is refused; the test card is entered.
    const test = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await test.run("navigate", { path: "/test" });
    const realCard = await test.run("fill", { element: field("Card number"), text: "4539 1488 0343 6467" });
    assert.equal(realCard.ok, false);
    assert.match(realCard.output, /not a published test card number/);
    assert.equal(test.session.outcome, undefined, "a refused number ends nothing");
    assert.equal((await test.run("fill", { element: field("Card number"), text: "4242 4242 4242 4242" })).ok, true);
    assert.equal((await test.run("fill", { element: field("CVC"), text: "123" })).ok, true);
    assert.equal((await test.run("click", { element: button("Pay now") })).ok, true);
    assert.equal((await test.close()).safeguards?.stop, undefined);
    assert.equal(app.hits.filter((h) => h.method === "POST" && h.path === "/pay").length, 1);

    // A provider's test key on the page: only that provider's test numbers.
    const provider = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await provider.run("navigate", { path: "/provider" });
    assert.equal((await provider.run("fill", { element: field("Card number"), text: "4005519200000004" })).ok, false, "another provider's test number");
    assert.equal((await provider.run("fill", { element: field("Card number"), text: "4000056655665556" })).ok, true);
    // And a card number is never sent directly.
    assert.equal((await provider.run("api_request", { method: "POST", path: "/pay", body: { card: "4242424242424242" } })).ok, false);
    await provider.close();
  } finally {
    app.close();
  }
});

// ---- messages to other people, and removals -----------------------------------------------------------------

test("nothing is sent to an address the run did not make: invitations, shares, messages to someone else", async () => {
  const pages: Record<string, string> = {
    "/invite": `<title>Invite</title><h1>Invite</h1><form method="post" action="/invitations"><label>Friend's email <input type="email" name="friend_email"></label><button>Send invite</button></form>`,
    "/listing": `<title>Listing</title><h1>Listing</h1><form method="post" action="/messages"><input type="hidden" name="to" value="owner@listing.invalid"><label>Your message <textarea name="body"></textarea></label><button>Send message</button></form><button type="button">Share with a friend</button>`,
    "/contact": `<title>Contact</title><h1>Contact us</h1><form method="post" action="/contact"><label>Message <textarea name="body"></textarea></label><button>Send</button></form>`,
  };
  const app = await site((hit, response) => page(response, hit.method === "POST" ? "<title>Sent</title><h1>Sent</h1>" : (pages[hit.path] ?? "")));
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/invite" });
    const typed = await s.run("fill", { element: field("Friend's email"), text: "someone@mail.invalid" });
    assert.equal(typed.ok, false);
    assert.match(typed.output, /an e-mail address this run did not make/);
    assert.equal((await s.run("click", { element: button("Send invite") })).ok, false);
    await s.run("navigate", { path: "/listing" });
    await s.run("fill", { element: field("Your message"), text: "Is it still there?" });
    const sent = await s.run("click", { element: button("Send message") });
    assert.equal(sent.ok, false);
    assert.match(sent.output, /would send to an address the run did not make/);
    assert.equal((await s.run("click", { element: button("Share with a friend") })).ok, false);
    assert.deepEqual(app.hits.filter((h) => h.method === "POST"), [], "nothing was sent");
    // A message to the website itself is a form like any other.
    await s.run("navigate", { path: "/contact" });
    await s.run("fill", { element: field("Message"), text: "Hello" });
    assert.equal((await s.run("click", { element: button("Send") })).ok, true);
    assert.equal(app.hits.filter((h) => h.method === "POST").length, 1);
    assert.equal(s.session.outcome, undefined);
  } finally {
    await s.close();
    app.close();
  }
});

test("nothing is deleted or cancelled, since the run cannot tell that it made it; closing a dialog and clearing a filter are fine", async () => {
  const app = await site((hit, response) => {
    if (hit.method !== "GET") return page(response, "<title>Done</title><h1>Done</h1>");
    page(response, `<title>Account</title><h1>Account</h1>
      <form method="post" action="/account/close"><button>Close my account</button></form>
      <form method="post" action="/orders/7"><button>Delete</button></form>
      <a href="/orders/7/cancel">Back out of the order</a>
      <button type="button" onclick="fetch('/items/1', { method: 'DELETE' }).catch(() => {})">Tidy up</button>
      <dialog open id="d"><p>Details</p><button type="button" onclick="document.getElementById('d').close()">Cancel</button></dialog>
      <a href="/account?filters=">Remove filters</a>`);
  });
  const safeguards = quick("functional");
  const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
  try {
    await s.run("navigate", { path: "/account" });
    for (const target of [button("Close my account"), button("Delete"), link("Back out of the order")]) {
      const clicked = await s.run("click", { element: target });
      assert.equal(clicked.ok, false, JSON.stringify(target));
      assert.match(clicked.output, /deletes, removes or cancels something/);
    }
    assert.equal((await s.run("navigate", { path: "/orders/7/cancel" })).ok, false);
    assert.equal((await s.run("api_request", { method: "DELETE", path: "/items/1" })).ok, false);
    // A neutral button whose page sends a DELETE: the request is refused on its way out.
    const tidied = await s.run("click", { element: button("Tidy up") });
    assert.match(tidied.output, /a safeguard refused DELETE \/items\/1/);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET" || /cancel/.test(h.path)), [], "nothing was deleted or cancelled");
    assert.equal((await s.run("click", { element: button("Cancel") })).ok, true, "closing a dialog removes nothing");
    assert.equal((await s.run("click", { element: link("Remove filters") })).ok, true, "clearing a filter removes nothing");
    assert.equal(s.session.outcome, undefined);
  } finally {
    await s.close();
    app.close();
  }
});

// ---- the user-agent (S7) ------------------------------------------------------------------------------------

test("the browser says who it is: its own user-agent with ReleaseProof's suffix, and nothing else changed", async () => {
  assert.equal(USER_AGENT_TOKEN, "ReleaseProof");
  assert.match(USER_AGENT_SUFFIX, /^ReleaseProof\/[\w.]+ \(\+https:\/\/\S+\)$/);
  const app = await site((hit, response) => (hit.path === "/ping" ? void response.end("ok") : page(response, "<title>Home</title><h1>Home</h1><script>fetch('/ping')</script>")));
  try {
    for (const safeguards of [undefined, quick("read_only")]) {
      const s = await open(app.baseUrl, safeguards, safeguards ? READ_ONLY : {});
      try {
        await s.run("navigate", { path: "/" });
        const version = s.session.context.browser()!.version();
        for (const hit of app.hits) {
          assert.ok(hit.ua.endsWith(` ${USER_AGENT_SUFFIX}`), `${hit.path}: ${hit.ua}`);
          assert.ok(hit.ua.startsWith("Mozilla/5.0 ") && hit.ua.includes(`Chrome/${version}`), `still the browser's own: ${hit.ua}`);
          assert.ok(!String(hit.headers["sec-ch-ua"] ?? "").includes(USER_AGENT_TOKEN), "the client hints are the browser's own");
        }
        assert.ok(["/", "/ping"].every((p) => app.hits.some((h) => h.path === p)), "the first look, the page and its request");
        const shown = (await s.session.page.evaluate("navigator.userAgent")) as string;
        assert.ok(shown.endsWith(` ${USER_AGENT_SUFFIX}`));
        const brands = JSON.stringify(await s.session.page.evaluate("navigator.userAgentData ? navigator.userAgentData.brands : []"));
        assert.ok(!brands.includes(USER_AGENT_TOKEN), brands);
      } finally {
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
    page(response, `<title>Unavailable</title><h1>Unavailable</h1>${["/a", "/b", "/c", "/d", "/e", "/f"].map((p) => `<a href="${p}">${p}</a>`).join("")}`, hit.path === "/robots.txt" || hit.path === "/sitemap.xml" ? 404 : 503),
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
  const ticket: Ticket = { key: "website", summary: "The website", description: "Acceptance criteria:\n1. The home page shows the name.", comments: [] };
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
