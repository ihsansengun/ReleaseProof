// Discovery guided by the criteria: it reads them before any page is loaded, starts where it was told, follows the
// links that bear on them most closely first, and never opens one that bears on them not at all, nor an account area
// the criteria do not speak of. Local pages, a real browser; no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { discover, discoveryGuide, relevance, termsOf } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { Manifest } from "../src/schema.ts";

const link = (href: string, text: string) => `<a href="${href}">${text}</a> `;
const PAGES: Record<string, string> = {
  "/": `<h1>Home</h1>${link("/timetables", "Timetables")}${link("/news", "News")}${link("/about", "About us")}${link("/sign-in", "Sign in")}${link("/board/departures", "Departures board")}`,
  "/timetables": `<h1>Timetables</h1>${link("/timetables/northern", "Northern line timetable")}${link("/timetables/southern", "Southern line timetable")}${link("/contact", "Contact")}${link("/", "Home")}`,
  "/timetables/northern": `<h1>Northern line</h1>${link("/timetables", "All timetables")}`,
  "/timetables/southern": `<h1>Southern line</h1>${link("/timetables", "All timetables")}`,
  "/board/departures": `<h1>Departures</h1>${link("/", "Home")}`,
  "/news": `<h1>News</h1>${link("/", "Home")}`,
  "/about": `<h1>About us</h1>${link("/", "Home")}`,
  "/contact": `<h1>Contact</h1>${link("/", "Home")}`,
  "/sign-in": `<h1>Sign in</h1><form><label>Email <input name="email"></label><label>Password <input type="password" name="password"></label></form>`,
};

async function site() {
  const pages: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    const url = new URL(request.url ?? "/", "http://x");
    const body = PAGES[url.pathname];
    if (body !== undefined && /\btext\/html\b/.test(String(request.headers.accept))) pages.push(url.pathname);
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html" });
    response.end(`<!doctype html><html><head><meta charset="utf-8"><title>${url.pathname}</title></head><body>${body ?? "Missing"}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pages, close: () => server.close() };
}

const noModel: Driver = {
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

const CRITERIA = "Departure times\nAcceptance criteria:\n1. Each timetable lists its departures in time sequence, earliest first.";
const map = (baseUrl: string, settings: Record<string, unknown>, criteria?: string) =>
  discover(Manifest.parse({ baseUrl, writes: "none", scope: "read_only", ...settings }), noModel, mkdtempSync(path.join(tmpdir(), "rp-guided-")), undefined, new Safeguards("read_only", undefined, { pacer: new Pacer(1000, 1000) }), undefined, criteria);

test("the criteria's words are read by their stems, and a link bears on them by the words its text and address share", () => {
  assert.deepEqual([...termsOf("Sorting the sorted lists; categories, branches and the 2024 timetables")].sort(), ["branch", "category", "list", "sort", "timetable"]);
  const guide = discoveryGuide(CRITERIA)!;
  assert.equal(guide.accounts, false);
  assert.equal(relevance(guide, "Timetables", "/timetables"), 1);
  assert.equal(relevance(guide, "Departures board", "/board/departures"), 1, "a word counts once, in the text or the address");
  assert.equal(relevance(guide, "Departure times", "/timetables/departures"), 3);
  assert.equal(relevance(guide, "News", "/news"), 0);
  // A word every link of a page holds leads nowhere in particular.
  assert.equal(relevance(guide, "Northern line timetable", "/timetables/northern", new Set(["timetable"])), 0);
  // An account area, unless the criteria speak of one, whatever else the link shares with them.
  assert.equal(relevance(guide, "Sign in to see timetables", "/sign-in"), 0);
  assert.equal(relevance(guide, "Timetables", "/account/timetables"), 0);
  const signedIn = discoveryGuide("Signed-in visitors see their saved timetables.")!;
  assert.equal(signedIn.accounts, true);
  assert.ok(relevance(signedIn, "Sign in", "/sign-in") > 0);
  for (const speaks of ["Once logged in, a visitor sees their timetables.", "Registering takes one step.", "The password can be changed."]) assert.equal(discoveryGuide(speaks)?.accounts, true, speaks);
  // Nothing to go by: discovery maps as before.
  assert.equal(discoveryGuide(undefined), undefined);
  assert.equal(discoveryGuide("A b, c."), undefined);
});

test("guided, discovery opens what the criteria lead to, closest first, and nothing else: no unrelated page, no account area", async () => {
  const app = await site();
  try {
    const guided = await map(app.baseUrl, {}, CRITERIA);
    assert.deepEqual(guided.views[0]!.pages.map((p) => p.path), ["/", "/timetables", "/board/departures", "/timetables/northern", "/timetables/southern"]);
    for (const unrelated of ["/news", "/about", "/contact", "/sign-in"]) assert.ok(!app.pages.includes(unrelated), `${unrelated} was not loaded`);
  } finally {
    app.close();
  }
});

test("guided from a start path, discovery starts there and opens the application's root only if the criteria lead to it", async () => {
  const app = await site();
  try {
    const guided = await map(app.baseUrl, { startPath: "/timetables" }, CRITERIA);
    assert.deepEqual(guided.views[0]!.pages.map((p) => p.path), ["/timetables", "/timetables/northern", "/timetables/southern"]);
    assert.deepEqual(app.pages, ["/timetables", "/timetables/northern", "/timetables/southern"], "the pages loaded, in order");
  } finally {
    app.close();
  }
});

test("with no criteria to go by, discovery maps every safe link in the order found, as it did before", async () => {
  const app = await site();
  try {
    const unguided = await map(app.baseUrl, {});
    assert.deepEqual(unguided.views[0]!.pages.map((p) => p.path), ["/", "/timetables", "/news", "/about", "/sign-in", "/board/departures", "/timetables/northern", "/timetables/southern", "/contact"]);
  } finally {
    app.close();
  }
});
