// The executor reads the page as a tree of roles and names (Playwright's ariaSnapshot) and acts on elements by
// role. Every role that tree can show must be one the executor's actions accept: a search field shown as
// "searchbox" was once refused as an invalid role, so the executor could not type into it. No model is used.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { closeSession, openSession } from "../src/execute/run.ts";
import { runTool } from "../src/execute/tools.ts";
import { Manifest, type Scenario } from "../src/schema.ts";

const PAGE = `<header><nav aria-label="Main"><a href="#">Home</a></nav></header>
<search aria-label="Site search"><input type="search" aria-label="Search products"></search>
<main>
  <h1>Products</h1>
  <button role="switch" aria-checked="false">Show only items in stock</button>
  <input type="range" aria-label="Maximum price" min="0" max="100" value="50">
  <div role="tablist" aria-label="Views"><button role="tab" aria-selected="true">Grid</button></div>
  <img alt="Store logo" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
  <select aria-label="Sort by" size="2"><option>Price</option><option>Name</option></select>
  <div role="progressbar" aria-label="Loading" aria-valuenow="40">40%</div>
  <ul aria-label="Results"><li>Canvas Tote Bag</li></ul>
</main>
<footer><p>Contact</p></footer>`;

const scenario: Scenario = { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] };

async function onPage<T>(work: (run: (tool: string, input: unknown) => Promise<{ ok: boolean; output: string }>, snapshot: string, value: (label: string) => Promise<string>) => Promise<T>): Promise<T> {
  const server: Server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const open = await openSession({ scenario, manifest: Manifest.parse({ baseUrl }), outDir: mkdtempSync(path.join(tmpdir(), "rp-roles-")) });
  try {
    await open.session.page.goto(baseUrl);
    const snapshot = await open.session.page.locator("body").ariaSnapshot();
    return await work((tool, input) => runTool(open.session, tool, input), snapshot, (label) => open.session.page.getByLabel(label, { exact: true }).inputValue());
  } finally {
    open.session.outcome ??= { kind: "completed", reason: "done" };
    await closeSession(open, { mode: "agent" });
    server.close();
  }
}

test("every role and name the page tree shows can be read by that role", async () => {
  await onPage(async (run, snapshot) => {
    const named = [...snapshot.matchAll(/^\s*- ([a-z]+) "((?:[^"\\]|\\.)*)"/gm)].map(([, role, name]) => ({ role: role!, name: JSON.parse(`"${name}"`) as string }));
    const roles = new Set(named.map((n) => n.role));
    // The page has roles the executor once refused; the tree must show them for this test to mean anything.
    for (const role of ["searchbox", "switch", "slider", "tablist", "img", "listbox", "progressbar", "search"]) assert.ok(roles.has(role), `${role} is in the page tree:\n${snapshot}`);
    let index = 0;
    for (const { role, name } of named) {
      const read = await run("observe", { name: `n${index++}`, target: { source: "page", by: "role", role, value: name, count: true, read: "text" } });
      assert.ok(read.ok, `${role} "${name}" could be read by its role: ${read.output}`);
      assert.doesNotMatch(read.output, /Invalid input/);
    }
  });
});

test("the executor can type into a search field the page tree shows as a searchbox, and turn on a switch", async () => {
  await onPage(async (run, _snapshot, value) => {
    const typed = await run("fill", { element: { by: "role", role: "searchbox", value: "Search products" }, text: "tote", rationale: "search for a product" });
    assert.ok(typed.ok, typed.output);
    assert.equal(await value("Search products"), "tote");
    const pressed = await run("press", { element: { by: "role", role: "searchbox", value: "Search products" }, key: "Enter", rationale: "submit the search" });
    assert.ok(pressed.ok, pressed.output);
    const toggled = await run("click", { element: { by: "role", role: "switch", value: "Show only items in stock" }, rationale: "filter" });
    assert.ok(toggled.ok, toggled.output);
  });
});

test("a role no element can have is still refused before the browser is touched", async () => {
  await onPage(async (run) => {
    const refused = await run("click", { element: { by: "role", role: "made-up", value: "Search products" }, rationale: "r" });
    assert.equal(refused.ok, false);
    assert.match(refused.output, /^Error: Invalid input/);
  });
});
