// Cookie and region dialogs: a scenario may answer one to go on, also in a read-only run. What the answer sends and the
// run refuses ends nothing when the dialog closed; a dialog that asks to sign in, pay, subscribe or prove the visitor
// is human is never one of these. Local pages, a real browser; no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, preferenceDialogAt, Safeguards } from "../src/execute/safeguards.ts";
import { locate, runTool } from "../src/execute/tools.ts";
import { Manifest } from "../src/schema.ts";

/** A dialog whose button sends its answer with POST, as a consent manager records one, and then closes it, or not. */
const answered = (dialog: string, closes: boolean) => `<title>Guide</title><h1>Guide</h1><p>Read on.</p>
  ${dialog.replace("{button}", `<button onclick="fetch('/answer', { method: 'POST', body: 'x' }).catch(() => {}); ${closes ? "this.closest('[data-dialog]').remove()" : ""}">Reject all</button>`)}`;
const CONSENT = `<div id="onetrust-banner-sdk" data-dialog><p>We use cookies to improve the site.</p>{button}</div>`;
const REGION = `<div role="dialog" aria-modal="true" data-dialog><p>Choose your country and language.</p>{button}</div>`;
const SIGN_IN = `<div role="dialog" aria-modal="true" data-dialog><p>Sign in to keep your cookies settings.</p><label>Password <input type="password"></label>{button}</div>`;

const PAGES: Record<string, string> = {
  "/consent": answered(CONSENT, true),
  "/consent-stays": answered(CONSENT, false),
  "/region": answered(REGION, true),
  "/sign-in": answered(SIGN_IN, true),
  "/form": `<title>Guide</title><h1>Guide</h1><div role="dialog" aria-modal="true"><p>This site uses cookies.</p><form method="post" action="/answer"><button>Accept</button></form><button onclick="this.parentElement.remove()">Close</button></div>`,
  "/newsletter": `<title>Guide</title><div role="dialog" aria-modal="true"><p>Our privacy promise: one letter a month.</p><label>Email <input type="email"></label><button>Subscribe</button></div><p><button>Elsewhere</button></p>`,
  "/next": `<title>Next</title><h1>Next</h1>`,
};

async function site() {
  const writes: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    const url = new URL(request.url ?? "/", "http://x");
    if (request.method !== "GET" && request.method !== "HEAD") writes.push(`${request.method} ${url.pathname}`);
    const body = PAGES[url.pathname];
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html" });
    response.end(`<!doctype html><html><head><meta charset="utf-8">${body ?? "<title>Missing</title>"}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, writes, close: () => server.close() };
}

async function open(baseUrl: string) {
  const manifest = Manifest.parse({ baseUrl, writes: "none", scope: "read_only" });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-dialogs-")),
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards("read_only", undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first" },
  });
  return {
    session: opened.session,
    run: (tool: string, input: unknown) => runTool(opened.session, tool, input),
    close: async () => {
      opened.session.outcome ??= { kind: "completed", reason: "done" };
      return closeSession(opened, { mode: "agent" });
    },
  };
}

const button = (value: string) => ({ by: "role" as const, role: "button" as const, value });

test("a dialog asks only for a visitor's preferences by a consent manager's markers, or by its words in a modal; never one with a password, email, card field or CAPTCHA", async () => {
  const app = await site();
  const s = await open(app.baseUrl);
  try {
    const found: Record<string, boolean> = {};
    for (const [where, name] of [["/consent", "Reject all"], ["/region", "Reject all"], ["/sign-in", "Reject all"], ["/newsletter", "Subscribe"], ["/newsletter", "Elsewhere"]] as const) {
      await s.session.page.goto(`${app.baseUrl}${where}`);
      const dialog = await preferenceDialogAt(await locate(s.session.page, button(name)));
      found[`${where} ${name}`] = dialog !== undefined;
      await dialog?.dispose();
    }
    assert.deepEqual(found, { "/consent Reject all": true, "/region Reject all": true, "/sign-in Reject all": false, "/newsletter Subscribe": false, "/newsletter Elsewhere": false });
  } finally {
    await s.close();
    app.close();
  }
});

test("read-only: answering a cookie or region dialog whose answer the run refuses goes on when the dialog closed, and the refusal is on record", async () => {
  const app = await site();
  try {
    for (const where of ["/consent", "/region"]) {
      const s = await open(app.baseUrl);
      assert.equal((await s.run("navigate", { path: where })).ok, true);
      const clicked = await s.run("click", { element: button("Reject all") });
      assert.equal(clicked.ok, true, `${where}: ${clicked.output.slice(0, 200)}`);
      assert.equal((await s.run("navigate", { path: "/next" })).ok, true, `${where}: the scenario goes on`);
      const result = await s.close();
      assert.equal(result.safeguards?.stop, undefined, where);
      assert.deepEqual(
        result.safeguards?.interference?.map((i) => ({ kind: i.kind, dialog: i.dialog, request: i.request })),
        [{ kind: "read-only-write", dialog: true, request: { method: "POST", path: "/answer" } }],
        where,
      );
      // Not the website refusing the run.
      assert.equal(result.safeguards?.pageRefused, true, "what does not match from here on is couldn't test");
    }
    assert.deepEqual(app.writes, [], "nothing was written");
  } finally {
    app.close();
  }
});

test("read-only: a dialog that stays open after its answer was refused, or one that asks to sign in, ends the scenario as before", async () => {
  const app = await site();
  try {
    for (const where of ["/consent-stays", "/sign-in"]) {
      const s = await open(app.baseUrl);
      await s.run("navigate", { path: where });
      await s.run("click", { element: button("Reject all") });
      assert.equal((await s.run("navigate", { path: "/next" })).ok, false, `${where}: nothing more is done`);
      const result = await s.close();
      assert.equal(result.verdict, "blocked", where);
      assert.equal(result.safeguards?.stop?.kind, "safeguard-interfered", where);
    }
    assert.deepEqual(app.writes, []);
  } finally {
    app.close();
  }
});

test("read-only: a dialog's answer sent as a form with POST is refused and nothing is done, but the scenario goes on, and the dialog can be closed", async () => {
  const app = await site();
  const s = await open(app.baseUrl);
  try {
    await s.run("navigate", { path: "/form" });
    const refused = await s.run("click", { element: button("Accept") });
    assert.equal(refused.ok, false);
    assert.match(refused.output, /this would send the dialog's answer with POST, which is a write, and this test is read-only\. Nothing was done\./);
    assert.equal((await s.run("click", { element: button("Close") })).ok, true);
    assert.equal((await s.run("navigate", { path: "/next" })).ok, true);
    const result = await s.close();
    assert.equal(result.safeguards?.stop, undefined);
    assert.deepEqual(app.writes, []);
  } finally {
    app.close();
  }
});
