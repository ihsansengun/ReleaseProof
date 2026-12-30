// A page the agent opened by its address says nothing yet of how a control works: a website may leave out of account
// what it does not know in an address, and show the page as if it were not there. The agent is told so as it opens one.
// A real browser, and a made-up website served from this machine.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { AgentBrowser } from "../src/agent/browser.ts";
import { endCapture } from "../src/execute/capture.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Manifest } from "../src/schema.ts";

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://x");
  if (pathname === "/away") return void response.writeHead(302, { location: "https://elsewhere.example/?a=b" }).end();
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><html><head><title>Talks</title></head><body><h1>Talks</h1><a href="/list?page=2">Next page</a></body></html>`);
});
let baseUrl = "";
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

/** What the agent is told as it opens each address, one after the other. */
async function toldOf(addresses: string[], startPath = "/"): Promise<string[]> {
  const manifest = Manifest.parse({ baseUrl, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath });
  const opened = await openSession({
    scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-by-address-")),
    capture: true,
    ...manifestPolicy(manifest),
  });
  try {
    const browser = new AgentBrowser(opened.session, new URL(startPath, baseUrl), { stay: false, noSubmit: false });
    const said = [await browser.open()];
    for (const url of addresses) said.push(await browser.run("navigate", { url }));
    return said.map((outcome) => outcome.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n"));
  } finally {
    endCapture(opened.session);
    await opened.browser.close();
  }
}

const NOTICE = /You opened this page by its address, with something after the "\?" in it, and not with a control of the page\. A website may leave out of account what it does not know there, and show the page as if it were not there\. So this page does not show yet whether a sort, a filter, a search or another control works: to judge one, use the one on the page\./;

test("an address with a query, also one in its fragment, is told of as it is opened, and never with what is in it", async () => {
  const [opening, ...told] = await toldOf(["/list?order=tok_98765", "/#/list?order=tok_98765"]);
  assert.doesNotMatch(opening!, NOTICE);
  for (const words of told) {
    assert.match(words, NOTICE);
    assert.doesNotMatch(words.slice(words.search(NOTICE)), /order|tok_98765/);
  }
});

test("a page opened without one, loaded again, gone back to, or never opened is not told of", async () => {
  const told = await toldOf(["/list", "/list#order", "reload", "back", "https://elsewhere.example/?a=b", "/away?a=b", "/?day=2"], "/?day=2");
  assert.equal(told.length, 8);
  for (const words of told) assert.doesNotMatch(words, NOTICE);
});
