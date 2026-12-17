// What a bot challenge is, and what is only a form's protection. A challenge the website puts in the run's way ends the
// run, and is never solved; a CAPTCHA that protects a form on an ordinary page is read as part of that page, and only a
// scenario that has to send the form stops, as couldn't test. Local pages, a real browser; no model. No request
// leaves for another website: the providers' addresses below are only markers, refused or answered in the browser.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Driver } from "../src/drivers/driver.ts";
import { discover } from "../src/discover.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { CHALLENGE_SIGNALS, challengeFound, humanCheckAt, Pacer, Safeguards, type Scope } from "../src/execute/safeguards.ts";
import { runTool } from "../src/execute/tools.ts";
import { Manifest, type Assertion } from "../src/schema.ts";

async function site(pages: Record<string, string>) {
  const hits: { method: string; path: string }[] = [];
  const server = createServer((request, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://x");
    hits.push({ method: request.method ?? "GET", path: url.pathname });
    request.resume();
    const body = pages[url.pathname];
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html" });
    response.end(`<!doctype html><html><head><meta charset="utf-8">${body ?? "<title>Missing</title>"}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, close: () => server.close() };
}

const quick = (scope: Scope) => new Safeguards(scope, undefined, { pacer: new Pacer(1000, 1000) });
const READ_ONLY = { writes: "none", scope: "read_only" } as const;
const FUNCTIONAL = { writes: "all", testAccounts: "sign-up", scope: "functional" } as const;
const one: Assertion = { id: "A1", description: "a number", kind: "number_equals", expected: { literal: 1 }, requirementId: "R1" };

async function open(baseUrl: string, safeguards: Safeguards | undefined, settings: Record<string, unknown>) {
  const manifest = Manifest.parse({ baseUrl, ...settings });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [one] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-challenges-")),
    ...manifestPolicy(manifest),
    ...(safeguards ? { guard: { safeguards, attempt: "first" as const } } : {}),
  });
  // The providers' frames are answered in the browser, by an empty page: no request leaves for another website, and
  // none is refused on its way, which would end the scenario by the evidence rule before the form is reached.
  await opened.session.page.route(/^https:\/\/www\.google\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>frame</title>" }));
  return {
    session: opened.session,
    run: (tool: string, input: unknown) => runTool(opened.session, tool, input),
    close: async () => {
      opened.session.outcome ??= { kind: "completed", reason: "done" };
      return closeSession(opened, { mode: "agent" });
    },
  };
}

const ANCHOR = "https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&co=x&hl=en&v=v&size=normal";
const BFRAME = "https://www.google.com/recaptcha/api2/bframe?hl=en&v=v&k=key";
/** Ordinary words, as a page about anything holds them: about 2,600 characters. */
const PROSE = "<p>Fill in the fields below to make an account. Your details are kept for as long as the account is open, and you can change them at any time from your settings. We write to you only about the account itself.</p>".repeat(13);
/** A form with fields of its own and an inline checkbox in it, as a sign-up or contact page has. */
const FORM = (inside: string) => `<form method="post" action="/made">
  <label>Email <input name="email" type="email"></label>
  <label>Name <input name="name"></label>
  ${inside}
  <button>Create account</button>
</form>`;
/** A provider's challenge frame as it is kept while it is not presented: off the page and hidden. */
const PARKED = `<div style="visibility:hidden;position:absolute;width:100%;top:-10000px;left:0;opacity:0"><iframe title="recaptcha challenge expires in two minutes" width="300" height="150" src="${BFRAME}"></iframe></div>`;
/** The empty frames a provider adds beside its own. */
const EMPTY_FRAMES = `<iframe width="0" height="0" style="display:block;border:0" src="${ANCHOR}"></iframe><iframe width="0" height="0" src="about:blank"></iframe>`;
/** The page a provider's checkbox, its parked challenge frame and its empty frames sit on, in a form among ordinary words. */
const SIGN_UP = `<title>Create an account</title><h1>Create an account</h1>${PROSE}${FORM(`<iframe title="reCAPTCHA" width="304" height="78" style="border:0" src="${ANCHOR}"></iframe>`)}${PARKED}${EMPTY_FRAMES}`;

test("a CAPTCHA that protects a form on an ordinary page is not a challenge; one presented, covering the page, or alone on it is", async () => {
  const pages: Record<string, string> = {
    "/sign-up": SIGN_UP,
    // The same, with the checkbox as a widget the provider's script fills in, beside the form rather than in it.
    "/widget": `<title>Contact</title><h1>Contact</h1>${PROSE}${FORM("")}<div class="g-recaptcha" data-sitekey="key" style="width:304px;height:78px"></div>`,
    // An invisible one: nothing is shown until the form is sent.
    "/invisible": `<title>Contact</title><h1>Contact</h1>${PROSE}${FORM(`<div class="g-recaptcha" data-sitekey="key" data-size="invisible"></div><iframe width="256" height="60" src="${ANCHOR.replace("size=normal", "size=invisible")}"></iframe>`)}`,
    // A form whose words ask for the check: a form, not a page that is a challenge.
    "/asks-in-form": `<title>Contact</title><h1>Contact</h1>${FORM("<p>Please verify you are human before sending.</p>")}`,
    // The challenge frame moved off the page alone, hidden alone, or made transparent alone: not presented.
    "/off-the-page": `<title>Create an account</title>${PROSE}${FORM("")}<div style="position:absolute;top:-10000px"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
    "/hidden": `<title>Create an account</title>${PROSE}${FORM("")}<div style="visibility:hidden"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
    "/transparent": `<title>Create an account</title>${PROSE}${FORM("")}<div style="opacity:0"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
    "/clipped": `<title>Create an account</title>${PROSE}${FORM("")}<div style="width:0;height:0;overflow:hidden"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
    // Presented: the puzzle shown on the page, over the form.
    "/presented": `<title>Create an account</title>${PROSE}${FORM("")}<div style="position:fixed;top:40px;left:40px"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
    // A provider's checkbox stretched over the whole page.
    "/covering": `<title>One moment</title>${PROSE}<iframe style="position:fixed;inset:0;width:100vw;height:100vh;border:0" src="${ANCHOR}"></iframe>`,
    // A checkbox and nothing else: the page is the check.
    "/alone": `<title>Sign in</title><form><iframe title="reCAPTCHA" width="304" height="78" src="${ANCHOR}"></iframe></form>`,
    "/widget-alone": `<title>Sign in</title><div class="cf-turnstile" data-sitekey="key" style="width:300px;height:65px"></div>`,
    // Pages that are challenges by their markers, title or words, as before.
    "/markers": `<title>Hello</title><div id="challenge-running">Checking</div>`,
    "/title": `<title>Just a moment...</title><p>One moment.</p>`,
    "/words": `<title>Hold on</title><h1>Please verify you are human</h1><p>Press and hold the button.</p>`,
    "/plain": `<title>Home</title><h1>Home</h1>`,
  };
  const app = await site(pages);
  const s = await open(app.baseUrl, undefined, {});
  try {
    const found: Record<string, unknown> = {};
    for (const where of Object.keys(pages)) {
      await s.session.page.goto(`${app.baseUrl}${where}`);
      found[where] = await challengeFound(s.session.page);
    }
    assert.deepEqual(found, {
      "/sign-up": undefined,
      "/widget": undefined,
      "/invisible": undefined,
      "/asks-in-form": undefined,
      "/off-the-page": undefined,
      "/hidden": undefined,
      "/transparent": undefined,
      "/clipped": undefined,
      "/presented": { what: "a reCAPTCHA challenge", signal: "challenge-frame" },
      "/covering": { what: "a reCAPTCHA challenge", signal: "covering-frame" },
      "/alone": { what: "a reCAPTCHA challenge", signal: "lone-human-check" },
      "/widget-alone": { what: "a CAPTCHA widget", signal: "lone-human-check" },
      "/markers": { what: "a challenge page", signal: "challenge-markers" },
      "/title": { what: "a challenge page", signal: "challenge-title" },
      "/words": { what: "a page that asks to prove the visitor is human", signal: "human-check-words" },
      "/plain": undefined,
    });
    for (const value of Object.values(found)) if (value) assert.ok(CHALLENGE_SIGNALS.includes((value as { signal: (typeof CHALLENGE_SIGNALS)[number] }).signal));
  } finally {
    await s.close();
    app.close();
  }
});

test("a challenge set in the website's own layout is a challenge, beside a search of the whole website; a form with fields of its own is still protected", async () => {
  // The header every page of a website carries: a search field in a search landmark, or one named for a search.
  const HEADER = `<header><nav><a href="/">Home</a> <a href="/about">About</a></nav><form role="search" action="/find"><input type="search" name="term" aria-label="Search"><button>Go</button></form></header>`;
  const NAMED = `<header><input name="q" placeholder="Search the site"><button>Go</button></header>`;
  const FOOTER = `<footer>${PROSE}</footer>`;
  const CHECKBOX = `<iframe title="reCAPTCHA" width="304" height="78" style="border:0" src="${ANCHOR}"></iframe>`;
  const pages: Record<string, string> = {
    // A provider's checkbox in the main content, under a header with a search: the check is all the page asks.
    "/layout-checkbox": `<title>One moment</title>${HEADER}<main><h1>One moment</h1>${CHECKBOX}</main>${FOOTER}`,
    "/layout-widget": `<title>One moment</title>${NAMED}<main><h1>One moment</h1><div class="g-recaptcha" data-sitekey="key" style="width:304px;height:78px"></div></main>${FOOTER}`,
    // In a form of its own with nothing to fill in but the check.
    "/layout-own-form": `<title>One moment</title>${HEADER}<main><h1>One moment</h1><form method="post" action="/go">${CHECKBOX}<button>Continue</button></form></main>${FOOTER}`,
    // Words that ask for the check in the main content, with a long footer around them and a search above.
    "/layout-words": `<title>One moment</title>${HEADER}<main><h1>Please verify you are human</h1><p>Press and hold the button.</p></main>${FOOTER}${FOOTER}`,
    // A form with fields of its own and a checkbox in it, under the same header: a form's protection, as before.
    "/layout-form": `<title>Contact</title>${HEADER}<main><h1>Contact</h1>${PROSE}${FORM(CHECKBOX)}</main>${FOOTER}`,
    "/layout-form-words": `<title>Contact</title>${HEADER}<main><h1>Contact</h1>${FORM("<p>Please verify you are human before sending.</p>")}</main>`,
    // A long text in the main content that mentions a check: not a challenge.
    "/layout-article": `<title>On checks</title>${HEADER}<main><article><h1>How a website asks you to verify you are human</h1>${PROSE}${PROSE}</article></main>`,
  };
  const app = await site(pages);
  const s = await open(app.baseUrl, undefined, {});
  try {
    const found: Record<string, unknown> = {};
    for (const where of Object.keys(pages)) {
      await s.session.page.goto(`${app.baseUrl}${where}`);
      found[where] = await challengeFound(s.session.page);
    }
    assert.deepEqual(found, {
      "/layout-checkbox": { what: "a reCAPTCHA challenge", signal: "lone-human-check" },
      "/layout-widget": { what: "a CAPTCHA widget", signal: "lone-human-check" },
      "/layout-own-form": { what: "a reCAPTCHA challenge", signal: "lone-human-check" },
      "/layout-words": { what: "a page that asks to prove the visitor is human", signal: "human-check-words" },
      "/layout-form": undefined,
      "/layout-form-words": undefined,
      "/layout-article": undefined,
    });
  } finally {
    await s.close();
    app.close();
  }
});

test("discovery maps a page whose form a CAPTCHA protects, and goes on; nothing in the form is filled, clicked or sent", async () => {
  const app = await site({
    "/": `<title>Home</title><h1>Home</h1><a href="/contact">Contact</a> <a href="/about">About us</a>`,
    "/contact": SIGN_UP,
    "/about": `<title>About us</title><h1>About us</h1>`,
  });
  const safeguards = quick("read_only");
  const driver: Driver = {
    label: "stand-in (test)",
    live: true,
    async task() {
      throw new Error("no model in this test");
    },
    async session() {
      throw new Error("no model in this test");
    },
    async close() {},
  };
  try {
    const map = await discover(Manifest.parse({ baseUrl: app.baseUrl, ...READ_ONLY }), driver, mkdtempSync(path.join(tmpdir(), "rp-challenges-map-")), undefined, safeguards);
    assert.equal(safeguards.stop, undefined, "the run goes on");
    assert.deepEqual(map.views[0]!.pages.map((p) => p.path).sort(), ["/", "/about", "/contact"]);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was sent");
  } finally {
    app.close();
  }
});

test("a scenario that has to send a form a CAPTCHA protects stops as couldn't test, in fixed words, and the run goes on", async () => {
  const app = await site({
    "/sign-up": SIGN_UP,
    "/invisible": `<title>Contact</title><h1>Contact</h1>${PROSE}${FORM(`<div class="g-recaptcha" data-sitekey="key" data-size="invisible"></div>`)}`,
    "/widget": `<title>Contact</title><h1>Contact</h1>${PROSE}${FORM(`<div class="g-recaptcha" data-sitekey="key" style="width:304px;height:78px"><textarea name="g-recaptcha-response" aria-label="Answer"></textarea></div>`)}`,
    "/made": `<title>Made</title><h1>Made</h1>`,
  });
  const safeguards = quick("functional");
  const button = { by: "role", role: "button", value: "Create account" };
  try {
    for (const where of ["/sign-up", "/invisible", "/widget"]) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      const opened = await s.run("navigate", { path: where });
      if (!opened.ok) await s.close();
      assert.equal(opened.ok, true, `${where}: ${opened.output.slice(0, 300)}`);
      // The form's own fields may be filled in.
      assert.equal((await s.run("fill", { element: { by: "label", value: "Name" }, text: "Test" })).ok, true, where);
      const sent = await s.run("click", { element: button });
      assert.equal(sent.ok, false, where);
      assert.match(sent.output, /the form asks to prove the visitor is human/);
      const result = await s.close();
      assert.equal(result.verdict, "blocked", where);
      assert.match(result.reason, /^Not checked: A1\. Couldn't test: the form asks to prove the visitor is human \(the step would send a form that asks to prove the visitor is human\)/);
      assert.equal(result.safeguards?.stop?.kind, "human-check");
      assert.equal(result.safeguards?.stop?.signal, "form-human-check");
      assert.equal(result.safeguards?.stop?.run, false, "only the scenario ends");
    }
    // The CAPTCHA itself is never answered or clicked.
    const answered = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await answered.run("navigate", { path: "/widget" });
    const typed = await answered.run("fill", { element: { by: "label", value: "Answer" }, text: "x" });
    assert.equal(typed.ok, false);
    assert.match(typed.output, /the form asks to prove the visitor is human/);
    assert.equal((await answered.close()).safeguards?.stop?.detail, "the step would answer a CAPTCHA");
    assert.equal(safeguards.stop, undefined, "the run goes on");
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET" || h.path === "/made"), [], "no form was sent");
  } finally {
    app.close();
  }
});

test("a form built without a form element, sent by a plain button's script or by Enter, is not sent when it holds a CAPTCHA; a button elsewhere still works", async () => {
  const group = `<div class="sign-up">
    <label>Email <input name="email" type="email"></label>
    <label>Name <input name="name"></label>
    <div class="g-recaptcha" data-sitekey="key" style="width:304px;height:78px"></div>
    <button type="button" onclick="fetch('/made', { method: 'POST', body: 'x' })">Create account</button>
  </div>`;
  const app = await site({
    "/script-form": `<title>Join</title><h1>Join</h1>${PROSE}${group}<nav><button type="button" onclick="document.title = 'Menu'">Menu</button></nav>`,
    "/made": `<title>Made</title>`,
  });
  const safeguards = quick("functional");
  try {
    for (const [how, act] of [
      ["a plain button", (s: Awaited<ReturnType<typeof open>>) => s.run("click", { element: { by: "role", role: "button", value: "Create account" } })],
      ["Enter in a field", (s: Awaited<ReturnType<typeof open>>) => s.run("press", { element: { by: "label", value: "Name" }, key: "Enter" })],
    ] as const) {
      const s = await open(app.baseUrl, safeguards, FUNCTIONAL);
      await s.run("navigate", { path: "/script-form" });
      assert.equal((await s.run("fill", { element: { by: "label", value: "Name" }, text: "Test" })).ok, true, how);
      const sent = await act(s);
      assert.equal(sent.ok, false, how);
      assert.match(sent.output, /the form asks to prove the visitor is human/, how);
      const result = await s.close();
      assert.equal(result.safeguards?.stop?.kind, "human-check", how);
    }
    // A button outside the group that holds the CAPTCHA is not part of its form.
    const t = await open(app.baseUrl, safeguards, FUNCTIONAL);
    await t.run("navigate", { path: "/script-form" });
    assert.equal((await t.run("click", { element: { by: "role", role: "button", value: "Menu" } })).ok, true);
    assert.equal((await t.close()).safeguards?.stop, undefined);
    assert.deepEqual(app.hits.filter((h) => h.method !== "GET"), [], "nothing was sent");
  } finally {
    app.close();
  }
});

test("a challenge presented on a page the run loaded ends the run, with how it was told and nothing of the page", async () => {
  const app = await site({
    "/": `<title>Home</title><h1>Home</h1>`,
    "/presented": `<title>Create an account</title>${PROSE}${FORM("")}<div style="position:fixed;top:40px;left:40px"><iframe width="400" height="580" src="${BFRAME}"></iframe></div>`,
  });
  const safeguards = quick("read_only");
  try {
    const s = await open(app.baseUrl, safeguards, READ_ONLY);
    await s.run("navigate", { path: "/" });
    const opened = await s.run("navigate", { path: "/presented" });
    assert.match(opened.output, /^STOPPED by a safeguard: the website refused automated access/);
    const result = await s.close();
    assert.equal(result.verdict, "blocked");
    const stop = safeguards.stop!;
    assert.deepEqual({ kind: stop.kind, signal: stop.signal, run: stop.run, detail: stop.detail }, { kind: "bot-challenge", signal: "challenge-frame", run: true, detail: "a reCAPTCHA challenge on a page the run loaded" });
    assert.doesNotMatch(JSON.stringify(stop), /presented|google|recaptcha\/api2|127\.0\.0\.1/i, "no address, path or page text");
  } finally {
    app.close();
  }
});

test("where the page cannot be asked whether a form holds a CAPTCHA, it is taken to hold one, and the element to send it", async () => {
  const app = await site({ "/form": `<title>Contact</title>${FORM("")}` });
  const s = await open(app.baseUrl, undefined, {});
  try {
    const page = await s.session.context.newPage();
    await page.goto(`${app.baseUrl}/form`);
    const send = page.getByRole("button", { name: "Create account" });
    assert.deepEqual(await humanCheckAt(send), { own: false, form: false, sends: true }, "asked, the form holds none");
    await page.close();
    assert.deepEqual(await humanCheckAt(send), { own: false, form: true, sends: true, unread: true }, "not asked: taken to hold one");
  } finally {
    await s.close();
    app.close();
  }
});
