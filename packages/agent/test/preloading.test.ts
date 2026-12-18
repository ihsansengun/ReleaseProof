// What a browser loads ahead on a page's say-so (its preloading rules), which no route is asked about. In a real
// browser, against applications made here. No model is used.
//
// "Elsewhere" in these tests is another port on this machine: another origin to the browser.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ruleFilesNamed } from "../src/execute/preloading.ts";
import { closeSession, openSession, type SessionOptions } from "../src/execute/run.ts";
import { Manifest, type Scenario } from "../src/schema.ts";

type Answer = { status?: number; headers?: Record<string, string>; type?: string; body?: string };

/** A server that records every request, and whether the browser said it was sent ahead. */
function server(handler: (url: string) => Answer | undefined) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    const ahead = req.headers["sec-purpose"];
    seen.push(`${req.url}${ahead === undefined ? "" : ` [${String(ahead)}]`}`);
    const answer = handler(req.url ?? "") ?? { body: "<!doctype html><title>ok</title><p>ok</p>" };
    res.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "text/html", ...(answer.headers ?? {}) });
    res.end(answer.body ?? "");
  });
  return new Promise<{ origin: string; seen: string[]; close: () => void }>((resolve) =>
    s.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => s.close() })),
  );
}

const scenario: Scenario = { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "", fixtures: {}, assertions: [{ id: "A1", description: "a comparison", kind: "number_equals", expected: { literal: 1 } }] };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function session(baseUrl: string, settings: Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">) {
  const dir = await mkdtemp(path.join(tmpdir(), "rp-ahead-"));
  return openSession({ scenario, manifest: Manifest.parse({ baseUrl }), outDir: dir, ...settings });
}

// A link at the top left of every page, to an address that acts when it is opened: the pointer is brought over it.
const LINK = `<a href="/unsubscribe?u=1" style="display:block;width:300px;height:40px">Newsletter settings</a>`;

/**
 * An application whose pages give the browser preloading rules in every way a page can: three loads asked for at
 * once (a page of its own, a whole page of its own, a page elsewhere) and every link's page as the pointer comes
 * over the link.
 */
async function preloadingApplication() {
  const elsewhere = await server(() => undefined);
  const rules = (tag: string) =>
    JSON.stringify({
      prefetch: [
        { source: "list", urls: [`${elsewhere.origin.replace("127.0.0.1", "localhost")}/far-${tag}`, `/ahead-${tag}`], eagerness: "immediate" },
        { where: { href_matches: "/*" }, eagerness: "moderate" },
      ],
      prerender: [{ source: "list", urls: [`/whole-${tag}`], eagerness: "immediate" }],
    });
  const onApproach = JSON.stringify({ prefetch: [{ where: { href_matches: "/*" }, eagerness: "moderate" }] });
  const page = (title: string, rest: string) => ({ body: `<!doctype html><title>${title}</title>${LINK}${rest}` });
  const put = (tag: string, where: string) => `const s = document.createElement("script"); s.type = "speculationrules"; s.textContent = ${JSON.stringify(rules(tag))}; ${where}.append(s);`;
  const pages: Record<string, Answer> = {
    "/written": page("written", `<script type="speculationrules">${rules("written")}</script>`),
    "/spaced": page("spaced", `<script type=" SpeculationRules ">${rules("spaced")}</script>`),
    "/added": page("added", `<script>${put("added", "document.head")} setTimeout(() => { ${put("later", "document.body").replace("const s", "const t").replaceAll("s.", "t.").replace("append(s)", "append(t)")} }, 200);</script>`),
    "/retyped": page("retyped", `<script>const s = document.createElement("script"); s.type = "x-later"; document.head.append(s); s.type = "speculationrules"; s.append(document.createTextNode(${JSON.stringify(rules("retyped"))}));</script>`),
    "/document-write": page("document-write", `<script>document.write('<script type="speculationrules">' + ${JSON.stringify(rules("document-write"))} + '<\\/script>');</script>`),
    "/closed-tree": page("closed-tree", `<div id="host"></div><script>const root = document.getElementById("host").attachShadow({ mode: "closed" }); ${put("closed-tree", "root")}</script>`),
    "/parsed-open-tree": page("parsed-open-tree", `<div><template shadowrootmode="open"><script type="speculationrules">${rules("parsed-open-tree")}</script></template></div>`),
    // A closed tree the parser builds is out of a page script's reach: the engine takes the rules out itself, in
    // time for a load that waits on the pointer. (One asked for at once from such a tree is not covered.)
    "/parsed-closed-tree": page("parsed-closed-tree", `<div><template shadowrootmode="closed"><script type="speculationrules">${onApproach}</script></template></div>`),
    // The same, from a page whose own script first replaces what takes an element out of its document: the engine
    // does not use the page's own functions for that.
    "/parsed-closed-tree-kept": page(
      "parsed-closed-tree-kept",
      `<script>Element.prototype.remove = function () {}; Object.defineProperty(HTMLScriptElement.prototype, "remove", { value() {} }); Node.prototype.removeChild = function (child) { return child; };</script><div><template shadowrootmode="closed"><script type="speculationrules">${onApproach}</script></template></div>`,
    ),
    "/framed": page("framed", `<iframe src="/written" width="400" height="200"></iframe>`),
    "/headed": { ...page("headed", ""), headers: { "speculation-rules": `"/rules-headed.json"` } },
    "/moved": { status: 302, headers: { location: "/headed-after" } },
    "/headed-after": { ...page("headed-after", ""), headers: { "speculation-rules": `"/rules-headed-after.json", "rules-second.json"` } },
  };
  const app = await server((url) => {
    if (/^\/rules-[a-z-]+\.json$/.test(url)) return { type: "application/speculationrules+json", body: rules(url.slice(7, -5)) };
    return pages[url];
  });
  return { app, elsewhere, paths: Object.keys(pages).filter((p) => p !== "/moved" && p !== "/headed-after").concat("/moved") };
}

/** Opens a page, brings the pointer over the link, and gives the browser time to load ahead. */
async function visit(open: Awaited<ReturnType<typeof session>>, address: string): Promise<string[]> {
  const { page } = open.session;
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(address);
  await page.mouse.move(60, 20);
  await pause(1200);
  return errors;
}

test("a header's rules files are read as the browser reads them", () => {
  assert.deepEqual(ruleFilesNamed(`"/a.json", "b.json" , "https://other.test/c.json"`, "https://shop.test/list/page"), ["https://shop.test/a.json", "https://shop.test/list/b.json", "https://other.test/c.json"]);
  assert.deepEqual(ruleFilesNamed(`"/a\\"b.json"`, "https://shop.test/"), ["https://shop.test/a%22b.json"]);
  assert.deepEqual(ruleFilesNamed(`"http://["`, "https://shop.test/"), []);
  assert.deepEqual(ruleFilesNamed("nothing quoted", "https://shop.test/"), []);
});

test("without the hold, a page's preloading rules send requests no route is asked about", async () => {
  // The control: a run with no limit on what may be sent is left as it was. It shows that these pages do make the
  // browser load ahead, so the tests below would fail without the hold.
  const { app, elsewhere, paths } = await preloadingApplication();
  try {
    // "/moved": the filter hands no page it answers itself the header that names rules files, in any run; a page the
    // browser was redirected to comes with it.
    for (const at of ["/written", "/moved", "/parsed-closed-tree"]) {
      assert.ok(paths.includes(at));
      const open = await session(app.origin, { writes: "all", confine: false, thirdPartyAssets: true });
      const from = app.seen.length;
      try {
        await visit(open, `${app.origin}${at}`);
      } finally {
        await closeSession(open, { mode: "replay" });
      }
      const sent = app.seen.slice(from);
      assert.ok(sent.includes("/unsubscribe?u=1 [prefetch]"), `${at}: the link's page was fetched as the pointer came over it (${sent.join(", ")})`);
    }
    assert.ok(app.seen.includes("/rules-headed-after.json") && app.seen.includes("/rules-second.json"), "the rules files a header named were asked for");
    assert.ok(app.seen.some((s) => s.startsWith("/ahead-written")) && app.seen.some((s) => s.startsWith("/whole-written")), "pages of its own were loaded ahead");
    assert.ok(elsewhere.seen.some((s) => s.startsWith("/far-written")), "another website was reached");
  } finally {
    app.close();
    elsewhere.close();
  }
});

for (const settings of [
  { writes: "none", confine: true, thirdPartyAssets: false },
  { writes: "all", confine: true, thirdPartyAssets: true },
] satisfies Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">[]) {
  test(`in a run that limits what may be sent, nothing is loaded ahead (writes ${String(settings.writes)})`, async () => {
    const { app, elsewhere, paths } = await preloadingApplication();
    try {
      for (const at of paths) {
        const open = await session(app.origin, settings);
        const from = app.seen.length;
        let errors: string[];
        let title: string;
        try {
          errors = await visit(open, `${app.origin}${at}`);
          title = await open.session.page.title();
        } finally {
          await closeSession(open, { mode: "replay" });
        }
        const sent = app.seen.slice(from).filter((s) => s !== "/favicon.ico");
        const own = at === "/moved" ? ["/moved", "/headed-after"] : at === "/framed" ? ["/framed", "/written"] : [at];
        // The page itself, and nothing else: no page loaded ahead, no rules file asked for.
        assert.deepEqual(sent, own, `${at}: only the page was asked for`);
        assert.equal(title, at === "/moved" ? "headed-after" : at.slice(1), `${at}: the page loaded`);
        assert.deepEqual(errors, [], `${at}: the page was told of no error`);
      }
      assert.deepEqual(elsewhere.seen, [], "nothing reached another website");
    } finally {
      app.close();
      elsewhere.close();
    }
  });
}

/**
 * Pages whose own script first replaces something the removing script could be using, then puts rules in that ask
 * for loads at once. Each is a way that script was, or could have been, kept from working.
 */
const REPLACED_FIRST: Record<string, { before: string; closedTree?: boolean; apart?: boolean }> = {
  "list-order": { before: `Array.prototype[Symbol.iterator] = function* () {};` },
  "list-order-fails": { before: `Array.prototype[Symbol.iterator] = function () { throw new Error("no"); };`, closedTree: true },
  "record": { before: `Object.defineProperty(MutationRecord.prototype, "addedNodes", { get() { return []; } }); Object.defineProperty(MutationRecord.prototype, "target", { get() { return document.createTextNode(""); } });` },
  "node-list": { before: `Object.defineProperty(NodeList.prototype, "length", { get() { return 0; } }); NodeList.prototype.item = () => null; NodeList.prototype[Symbol.iterator] = function* () {};`, apart: true },
  "set": { before: `WeakSet.prototype.has = () => true; WeakSet.prototype.add = function () { return this; };`, closedTree: true },
  "names": { before: `window.String = () => "div"; String.prototype.toLowerCase = () => "div"; String.prototype.trim = () => "";` },
  "calling": { before: `Reflect.apply = () => undefined; Function.prototype.call = () => undefined; Function.prototype.apply = () => undefined;` },
  "watching": { before: `MutationObserver.prototype.observe = () => {}; window.MutationObserver = class {};`, closedTree: true },
  "what-is-watched": { before: `for (const name of ["childList", "subtree", "attributes", "attributeFilter", "characterData", "attributeOldValue", "characterDataOldValue", "done", "value", "next"]) Object.defineProperty(Object.prototype, name, { configurable: true, get() { throw new Error("no"); }, set() {} });`, closedTree: true },
  "taking-out": { before: `Element.prototype.remove = () => {}; Element.prototype.getAttribute = () => null; Element.prototype.querySelectorAll = () => []; DocumentFragment.prototype.querySelectorAll = () => [];`, apart: true },
};

test("a page that first replaces what the removing script uses still loads nothing ahead", async () => {
  const elsewhere = await server(() => undefined);
  const far = elsewhere.origin.replace("127.0.0.1", "localhost");
  const app = await server((url) => {
    const name = url.slice(1);
    const page = REPLACED_FIRST[name];
    if (!page) return undefined;
    const rules = JSON.stringify({ prefetch: [{ source: "list", urls: [`${far}/far-${name}`, `/unsubscribe?u=${name}`], eagerness: "immediate" }], prerender: [{ source: "list", urls: [`/whole-${name}`], eagerness: "immediate" }] });
    const made = `const s = document.createElement("script"); s.type = "speculationrules"; s.textContent = ${JSON.stringify(rules)};`;
    const put = page.closedTree
      ? `const root = document.getElementById("host").attachShadow({ mode: "closed" }); ${made} root.append(s);`
      : page.apart
        ? `${made} const d = document.createElement("div"); const inner = document.createElement("p"); inner.append(s); d.append(inner); document.body.append(d);`
        : `${made} document.head.append(s);`;
    return { body: `<!doctype html><title>${name}</title><div id="host"></div><script>${page.before}</script><script>${put}</script>` };
  });
  try {
    for (const name of Object.keys(REPLACED_FIRST)) {
      // The control: in a run with nothing held, this page does load ahead.
      for (const settings of [
        { writes: "all", confine: false, thirdPartyAssets: true },
        { writes: "none", confine: true, thirdPartyAssets: true },
      ] satisfies Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">[]) {
        const open = await session(app.origin, settings);
        const from = app.seen.length;
        const reached = elsewhere.seen.length;
        try {
          await visit(open, `${app.origin}/${name}`);
        } finally {
          await closeSession(open, { mode: "replay" });
        }
        const sent = app.seen.slice(from).filter((s) => s !== "/favicon.ico");
        if (settings.confine) {
          assert.deepEqual(sent, [`/${name}`], `${name}: only the page was asked for`);
          assert.deepEqual(elsewhere.seen.slice(reached), [], `${name}: nothing reached another website`);
        } else {
          assert.ok(sent.some((s) => s.startsWith(`/unsubscribe?u=${name}`)), `${name}: with nothing held, the page does load ahead (${sent.join(", ")})`);
        }
      }
    }
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("a page that is gone to still loads, through the filter", async () => {
  const { app, elsewhere } = await preloadingApplication();
  try {
    const open = await session(app.origin, { writes: "none", confine: true, thirdPartyAssets: false });
    const { page } = open.session;
    const from = app.seen.length;
    try {
      await page.goto(`${app.origin}/written`);
      await page.click("a");
      await page.waitForURL("**/unsubscribe?u=1");
    } finally {
      await closeSession(open, { mode: "replay" });
    }
    // Asked for once, as an ordinary page load: not sent ahead.
    assert.deepEqual(app.seen.slice(from).filter((s) => s !== "/favicon.ico"), ["/written", "/unsubscribe?u=1"]);
  } finally {
    app.close();
    elsewhere.close();
  }
});
