// A functional test of the agent core: what it may send, how often, with which accounts, and what is said of it. The
// websites are made up and answer on this machine only, and each keeps what really reached it, so that what the run
// says it sent is held against what arrived. A scripted model, and one real browser at a time.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgentBrowser, type BrowserLimits, type Outcome } from "../src/agent/browser.ts";
import { endCapture } from "../src/execute/capture.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, Safeguards, WRITE_LIMITS } from "../src/execute/safeguards.ts";
import { Manifest } from "../src/schema.ts";

// ---- a made-up website that keeps what reached it -----------------------------------------------------------------

type Hit = { method: string; path: string; query: string; body: string; headers: IncomingHttpHeaders };
type Answer = (hit: Hit, response: ServerResponse) => void;

async function site(answer: Answer) {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://x");
      const hit: Hit = { method: request.method ?? "GET", path: url.pathname, query: url.search, body: Buffer.concat(chunks).toString("utf8"), headers: request.headers };
      hits.push(hit);
      answer(hit, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    hits,
    /** What reached it that was not a read. */
    writes: () => hits.filter((hit) => hit.method !== "GET" && hit.method !== "HEAD"),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
const page = (response: ServerResponse, body: string, status = 200, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  response.end(`<!doctype html><html><head><title>Shop</title></head><body>${body}</body></html>`);
};
const sendTo = (response: ServerResponse, where: string, headers: Record<string, string> = {}): void => {
  response.writeHead(303, { location: where, ...headers });
  response.end();
};

// ---- one browser of an agent's test, without a model --------------------------------------------------------------

const FUNCTIONAL = { writes: "all", testAccounts: "sign-up", scope: "functional", confine: true, thirdPartyAssets: true } as const;
const NO_LIMITS: BrowserLimits = { stay: false, noSubmit: false };
/** Safeguards with a pace too fast to notice. */
const quick = (): Safeguards => new Safeguards("functional", undefined, { pacer: new Pacer(1000, 1000) });
const wordsOf = (outcome: Outcome): string => outcome.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");

async function browserOn(baseUrl: string, { safeguards = quick(), limits = NO_LIMITS, continues = true, settings = {} }: { safeguards?: Safeguards; limits?: BrowserLimits; continues?: boolean; settings?: Record<string, unknown> } = {}) {
  const manifest = Manifest.parse({ baseUrl, ...FUNCTIONAL, ...settings });
  const opened = await openSession({
    scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-functional-")),
    capture: true,
    ...manifestPolicy(manifest),
    guard: { safeguards, attempt: "first", ...(continues ? { continues: true } : {}) },
  });
  const browser = new AgentBrowser(opened.session, new URL(baseUrl), limits);
  await browser.open();
  const refOf = async (query: string, line: RegExp): Promise<string> => {
    const said = wordsOf(await browser.run("find", { query }));
    const ref = said.split("\n").find((entry) => line.test(entry))?.match(/\[(ref_\d+)\]/)?.[1];
    assert.equal(ref !== undefined, true, `no line matching ${line} in:\n${said}`);
    return ref!;
  };
  return {
    session: opened.session,
    safeguards,
    browser,
    refOf,
    click: async (name: string, role = "button") => browser.run("left_click", { target: { type: "ref", ref: await refOf(`${name} ${role}`, new RegExp(`${role} "${name}"`)) } }),
    close: async () => {
      endCapture(opened.session);
      await opened.browser.close();
    },
  };
}

// ---- the limits on what a run sends -------------------------------------------------------------------------------

test("the write past the run's limit is refused, the agent is told in a plain sentence, and the test goes on", async () => {
  const shop = await site((hit, response) => (hit.path === "/save" ? page(response, "saved") : page(response, `<h1>Shop</h1><button onclick="fetch('/save', { method: 'POST', body: 'x' })">Save it</button><form method="post" action="/save"><button>Send it</button></form><a href="/other">Other page</a>`)));
  const safeguards = quick();
  for (let n = 0; n < WRITE_LIMITS.submissions; n++) safeguards.admitWrite({ scenario: "agent", attempt: "first", step: 1, tool: "click", method: "POST", path: "/before" });
  const at = await browserOn(shop.baseUrl, { safeguards });
  try {
    // One a script sends as the button is pressed: known only once it is on its way.
    const byScript = await at.click("Save it");
    assert.equal(byScript.error, true, wordsOf(byScript));
    assert.match(wordsOf(byScript), /^Not sent: this test has already sent the 20 forms and other changes it may send\. The website was not sent this one, and the test goes on without it\.$/m);
    // One a form sends: known before the press.
    const byForm = await at.click("Send it");
    assert.equal(byForm.error, true, wordsOf(byForm));
    assert.match(wordsOf(byForm), /^Not done: this test has already sent the 20 forms and other changes it may send\. Nothing was pressed, and the test goes on without it\.$/m);
    assert.deepEqual(shop.writes(), [], "nothing past the limit reached the website");
    // The test goes on: no stop, and the next step is carried out.
    assert.equal(at.session.guard!.halted(), undefined);
    assert.equal(safeguards.stop, undefined);
    const next = await at.click("Other page", "link");
    assert.equal(next.error, false, wordsOf(next));
    assert.deepEqual(at.session.guard!.declinedActions().map(({ kind }) => kind), ["submission-limit", "submission-limit"], "each is kept for the report, once");
  } finally {
    await at.close();
    await shop.close();
  }
});

test("a fourth made-up account is refused in the same way, and the test goes on", async () => {
  const shop = await site((hit, response) => (hit.path === "/join" ? page(response, "<h1>Welcome</h1>") : page(response, `<h1>Shop</h1><form method="post" action="/join"><label>Email <input name="email"></label><button>Join</button></form>`)));
  const safeguards = quick();
  for (let n = 0; n < WRITE_LIMITS.accounts; n++) safeguards.admitAccount(`made-up-${n}@example.com`, { address: "a made-up address", scenario: "agent", attempt: "first", step: 1 });
  safeguards.issue("one-more@example.com");
  const at = await browserOn(shop.baseUrl, { safeguards });
  try {
    await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Email textbox", /textbox "Email"/) }, value: "one-more@example.com" });
    const joined = await at.click("Join");
    assert.equal(joined.error, true, wordsOf(joined));
    assert.match(wordsOf(joined), /^Not sent: this test has already used the 3 made-up accounts it may use\. The website was not sent this one, and the test goes on without it\.$/m);
    assert.deepEqual(shop.writes(), []);
    assert.equal(at.session.guard!.halted(), undefined);
    const text = await at.browser.run("get_page_text", {});
    assert.equal(text.error, false, wordsOf(text));
  } finally {
    await at.close();
    await shop.close();
  }
});

// ---- live connections, which nothing here can read ----------------------------------------------------------------

/** A page that listens on a live connection, tries again whenever it closes, and has an ordinary button beside it. */
const LISTENS = `<h1>Scores</h1><p id="state">waiting</p><button onclick="document.getElementById('more').textContent = 'More scores'">Show more</button><p id="more"></p>
  <script>
    let tries = 0, opens = 0;
    const listen = () => {
      const socket = new WebSocket("ws://" + location.host + "/live");
      socket.onopen = () => { opens += 1; socket.send("hello"); };
      socket.onmessage = (event) => { document.getElementById("state").textContent = event.data; };
      socket.onclose = (event) => { tries += 1; document.getElementById("state").textContent = "closed " + event.code + " after " + opens; if (tries < 8) setTimeout(listen, 60); };
    };
    listen();
  </script>`;

test("a live connection is closed as the page opens it, in an agent's functional test: nothing reaches the website through one, and a page that only listens still works", async () => {
  const shop = await site((_, response) => page(response, LISTENS));
  const upgrades: string[] = [];
  shop.server.on("upgrade", (request, socket) => {
    upgrades.push(request.url ?? "");
    socket.destroy();
  });
  const at = await browserOn(shop.baseUrl);
  try {
    await at.session.page.waitForFunction(() => /closed/.test(document.getElementById("state")!.textContent ?? ""), undefined, { timeout: 5_000 });
    const pressed = await at.click("Show more");
    assert.equal(pressed.error, false, wordsOf(pressed));
    assert.match(wordsOf(await at.browser.run("get_page_text", {})), /More scores/);
    await at.session.page.waitForTimeout(700);
    assert.deepEqual(upgrades, [], "no live connection reached the website");
    const refused = at.session.guard!.refusedRequests();
    assert.deepEqual(refused.kept.map(({ resourceType, why }) => [resourceType, why]), [["websocket", "not allowed in this run"]], "kept once, however often the page tries again");
    assert.equal(refused.notKept, 0);
  } finally {
    await at.close();
    await shop.close();
  }
});

test("the pipeline's functional run keeps its live connections to the application", async () => {
  const shop = await site((_, response) => page(response, LISTENS));
  const upgrades: string[] = [];
  shop.server.on("upgrade", (request, socket) => {
    upgrades.push(request.url ?? "");
    socket.destroy();
  });
  const at = await browserOn(shop.baseUrl, { continues: false });
  try {
    await at.session.page.waitForTimeout(500);
    assert.equal(upgrades.length > 0, true, "the connection was asked of the website");
  } finally {
    await at.close();
    await shop.close();
  }
});
