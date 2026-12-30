// What `inspect` measures of a page's speed and movement (`agent/speed.ts`): when its main content was drawn, what moved
// by itself, and how fast it answered a press. For each, a small made-up page where it is to speak and one where it is
// to stay silent or to say that it does not know. Pages served from this machine. What the clock decides here has seconds
// to spare: a slow machine draws and answers late.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type Anthropic from "@anthropic-ai/sdk";
import { type Browser, chromium, type Page } from "playwright";
import type { BriefDraft } from "../src/agent/brief.ts";
import { MEMBERS } from "../src/agent/browser.ts";
import { runAgent } from "../src/agent/core.ts";
import { inspect, watch } from "../src/agent/probes.ts";
import { acting, MOST_OF_SPEED, type Speed, speedWords } from "../src/agent/speed.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import type { Session } from "../src/execute/tools.ts";
import { Manifest } from "../src/schema.ts";

type Block = Record<string, unknown>;
let ids = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `ts_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
const wait = (duration: number) => use("wait", { duration });
const on = (x: number, y: number) => ({ target: { type: "coordinate", x, y } });
const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(textsIn) : value && typeof value === "object" ? [...((value as Block).type === "text" ? [String((value as Block).text)] : []), ...textsIn((value as Block).content)] : [];
const wordsOf = (turn: Turn): string => textsIn(turn.messages.at(-1)!.content).join("\n");
type Line = (turn: Turn) => Block[] | Promise<Block[]>;

class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  constructor(private readonly script: Line[]) {}
  async task<T>(job: TaskJob<T>): Promise<T> {
    const brief: BriefDraft = { summary: "Look at the page", checks: [{ text: "Report any problem.", kind: "report" }], stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [] };
    return job.schema.parse(brief);
  }
  async session(): Promise<undefined> { throw new Error("no"); }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    const content = (await this.script.shift()?.(turn)) ?? [{ type: "text", text: "Nothing more to do." }];
    return { id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 2_000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}

/** A picture file of this shape, each line of it another colour: a picture of one colour alone is no main content to a browser. */
function png(width: number, height: number): Buffer {
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: height }, (_, row) => Buffer.from(Array.from({ length: width * 3 + 1 }, (_, at) => (at === 0 ? 0 : (at * 31 + row * 57) % 251))));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
/** A made-up font with a space in it and nothing else, whose lines are four times as high as its letters. */
const TALL = inflateSync(Buffer.from("eNpjYGRgYOBiaGBgZlDwD9Y3CtjhcYSBgVEDKJqQnJtYwMDDUAzkTwDyTdJzKtMYwIDxDIjISE1M0T1VcwvIXgPEZhlAAe6d//iB7CdArJKRW1LBrABW3wEkOHLykxOh+oF2MLDlJlYUAO1lAvI5gHyFvMTcVF9++5NA/gWQ/QX5xSUM7CD1TAZAQo0B5FYg/jBlqlc8v81XBmbmFyDZ51Gyf5FpKACbDLGOgYF7xx8JIOMLQgQFMIFFmJD46ICZcQIwFFgZWBgIAxTT7YEA5DsGBYgbuHdAXI0EFCAuY9SB280MxCJAkhFMs4BUAEkWMF/h/38I+f8hhj8YwOrMoOKM4NBjhJrKDoRAE1k4gSJ8QAhhMwFZMr6JKakKpQVBqemlOYlFDL4MiQwpDKlAW0sZChiCgKx0ICsHKFqEJWTQQxLsegDWaEWT", "base64"));

/** What the page's password field holds, in words the page shows as well. */
const KEPT = "Quartz-Lantern-7741-Meadow";
/** Characters that nobody sees, as many as nearly fill what is read of a text: what follows them is cut in two there. */
const UNSEEN = "\u200b".repeat(1_985);
/** An address that would be cut in the middle of `KEPT` where it was cut at 2,000 characters. */
const FAR = (() => {
  const [start, end] = ["/wide.png?pad=", "&q="];
  return `${start}${"p".repeat(2_000 - "http://127.0.0.1:65535".length - start.length - end.length - 15)}${end}${KEPT}`;
})();
const html = (body: string, head = "") => `<!doctype html><html><head><title>Made up</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px/1.4 Arial,sans-serif;color:#111}h1,h2,p{margin:0}</style>${head}</head><body><h1 style="height:40px;font-size:20px">Pans</h1>${body}</body></html>`;
/** A script that keeps the page busy for so long. */
const busy = (ms: number) => `{ const from = performance.now(); while (performance.now() - from < ${ms}); }`;
const after_ = (ms: number, what: string) => `<script>setTimeout(() => { ${what} }, ${ms})</script>`;
const WORDS = "Every pan is cast by hand and lasts for years. ";
/** A banner of 200px that comes over a section when the script calls `push()`. */
const pushed = (heading = "Below") => `<div id="top"></div><section style="height:500px;background:#eee"><h2>${heading}</h2></section><script>const push = () => { document.getElementById("top").style.height = "200px"; };</script>`;

const PAGES: Record<string, string> = {
  // ---- the main content
  "/quick": html(`<section><h2>Offers</h2><p id="story" style="font-size:30px">${WORDS.repeat(8)}</p></section>`),
  "/quick-picture": html(`<section><h2>Offers</h2><img src="/wide.png" alt="A copper pan" width="600" height="300"></section>`),
  "/slow-picture": html(`<section><h2>Offers</h2><img src="/wide.png?after=3500" alt="A copper pan" width="600" height="300"></section>`),
  "/slow-text": html(`<section><h2>Offers</h2><p id="story" style="font-size:30px;min-height:400px"></p></section>${after_(3_500, `document.getElementById("story").textContent = "${WORDS.repeat(8)}"`)}`),
  // The page is there at once, and its main picture is asked for by its script once it has loaded.
  "/by-script": html(`<main></main><script>addEventListener("load", () => setTimeout(() => { document.querySelector("main").innerHTML = '<img src="/wide.png?after=never" alt="A copper pan" width="600" height="300">'; }, 100))</script>`),
  // A counting picture that never comes, as nobody would see: the page has loaded all the same.
  "/counted": html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><script>addEventListener("load", () => { const one = new Image(1, 1); one.src = "/wide.png?after=never"; document.body.append(one); })</script>`),
  "/never": html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><img src="/wide.png?after=never" alt="" width="10" height="10">`),
  // The same without a picture: its script never comes, and nothing else tells that it is still loading.
  "/never-script": html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><script async src="/wide.png?after=never"></script>`),
  // Once it is pressed, a picture is on its way that never comes.
  "/adds": html(`<button id="open" style="width:200px;height:40px" onclick="const more = new Image(300, 200); more.src = '/wide.png?after=never'; document.body.append(more)">More</button><p style="font-size:30px">${WORDS.repeat(8)}</p>`),
  "/far-down": html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><div style="height:9000px"></div><img src="/wide.png?after=never" loading="lazy" alt="Far down" width="600" height="300">`),
  // Larger words with each frame, more often than the browser keeps a record of, and then the largest of all, late.
  "/grows": html(`<main></main><script>let size = 0; const next = () => { const more = document.createElement("p"); more.textContent = "Pans ".repeat(4); more.style.cssText = "position:absolute;top:60px;font-size:" + (10 + size / 5) + "px"; document.querySelector("main").append(more); if (++size < 260) requestAnimationFrame(next); }; setTimeout(next, 200);</script>`),
  "/long": html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><div style="height:9000px"></div>`),
  // ---- movement
  "/pushed": html(`${pushed()}${after_(600, "push()")}`),
  "/font": html(`<p>${WORDS.repeat(20)}</p><section style="height:400px;background:#eee"><h2>Below</h2></section>`, `<style>@font-face{font-family:Tall;src:url(/tall.ttf?after=900);font-display:swap}p{font:16px/normal Tall,Arial}</style>`),
  // Two movements, each small enough, with more than a second between them: they are not added up.
  "/twice": html(`<div id="top"></div><section style="height:640px;background:#eee"><h2>Below</h2></section>${after_(500, `top_.height = "100px"`)}${after_(2_600, `top_.height = "0"`)}<script>const top_ = document.getElementById("top").style;</script>`),
  // Small movements for ten seconds, never a second apart: in no five seconds are there enough to be over the limit, in all of them there are.
  "/creeps": html(`<div id="top"></div><section style="height:640px;background:#eee"><h2>Below</h2></section><script>let gone = 0; const next = () => { document.getElementById("top").style.height = (gone += 14) + "px"; if (gone < 196) setTimeout(next, 700); }; setTimeout(next, 300);</script>`),
  // As high as a share of the window: what lies below it moves where the window changes its size.
  "/shares": html(`<div style="height:30vh"></div><section style="height:500px;background:#eee"><h2>Below</h2></section>`),
  // A small part and a large one, moved at once by the same.
  "/two": html(`<div id="top"></div><p style="width:80px;height:20px">Small</p><section style="height:500px;background:#eee"><h2>Large</h2></section><p style="width:80px;height:20px">Last</p>${after_(600, `document.getElementById("top").style.height = "200px"`)}`),
  "/often-later": html(`<button id="open" style="display:block;width:200px;height:40px">Go</button><div id="top"></div><section style="height:300px"><h2>Below</h2></section><script>let turn = 0; const next = () => { document.getElementById("top").style.height = turn % 2 ? "0" : "200px"; if (++turn < 260) requestAnimationFrame(next); }; document.getElementById("open").onclick = () => setTimeout(next, 1000);</script>`),
  "/often": html(`<div id="top"></div><section style="height:300px"><h2>Below</h2></section><script>let turn = 0; const next = () => { document.getElementById("top").style.height = turn % 2 ? "0" : "200px"; if (++turn < 260) requestAnimationFrame(next); }; setTimeout(next, 300);</script>`),
  // One part that goes 200px in ten steps, and comes to rest.
  "/slides": html(`<div id="top"></div><section style="height:500px;background:#eee"><h2>Below</h2></section><script>let gone = 0; const next = () => { document.getElementById("top").style.height = (gone += 20) + "px"; if (gone < 200) setTimeout(next, 60); }; setTimeout(next, 400);</script>`),
  "/gone": html(`<div id="top"></div><section id="below" style="height:300px;background:#eee"><h2>Below</h2></section>${after_(500, `document.getElementById("top").style.height = "200px"`)}${after_(1_500, `document.getElementById("below").remove()`)}`),
  // ---- set off by a step
  "/opens": html(`<button id="open" style="width:200px;height:40px">Open</button>${pushed()}<script>document.getElementById("open").onclick = () => setTimeout(push, 1500)</script>`),
  "/hovers": html(`<button id="open" style="width:200px;height:40px">Menu</button><div id="menu"></div>${pushed()}<script>document.getElementById("open").onmouseenter = () => setTimeout(() => { push(); document.getElementById("menu").innerHTML = '<p style="font-size:40px">${WORDS.repeat(8)}</p>'; }, 900)</script>`),
  // ---- the answer to a press
  "/slow-press": html(`<section><h2>Basket</h2><button id="slow" style="width:200px;height:40px">Add</button><button id="quick" style="width:200px;height:40px">Look</button><input id="field" aria-label="Your town" style="display:block;height:40px"></section><script>
    document.getElementById("slow").onclick = (event) => { ${busy(600)} event.target.textContent = "Added"; };
    document.getElementById("quick").onclick = (event) => { event.target.textContent = "Looked"; };
    document.getElementById("field").onkeydown = () => { ${busy(400)} };
    document.getElementById("slow").onkeydown = () => { ${busy(300)} };</script>`),
  // Its script is done at once, and what it shows takes the browser long to draw.
  "/slow-layout": html(`<button id="slow" style="width:200px;height:40px">Sort</button><main style="display:none"></main><script>const all = document.querySelector("main"); all.innerHTML = '<div style="display:inline-flex;border:1px solid;padding:1px"><i>word</i><b>two</b></div>'.repeat(110000); document.getElementById("slow").onclick = () => requestAnimationFrame(() => { all.style.display = "block"; });</script>`),
  // At work for a tenth of a second in the frame that draws the answer: less than the limit, however it is counted.
  "/some-drawing": html(`<button id="slow" style="width:200px;height:40px">Sort</button><script>document.getElementById("slow").onclick = (event) => { event.target.textContent = "Sorted"; requestAnimationFrame(() => { ${busy(110)} }); };</script>`),
  // More long frames than the browser keeps a record of, and then a slow answer to a press.
  "/restless": html(`<button id="slow" style="width:200px;height:40px">Sort</button><script>document.getElementById("slow").onclick = (event) => { ${busy(500)} event.target.textContent = "Sorted"; }; let turn = 0; const next = () => { ${busy(52)} document.getElementById("slow").style.color = turn % 2 ? "#111" : "#112"; if (++turn < 230) setTimeout(next, 0); else document.title = "At rest"; }; next();</script>`),
  "/slow-drawing": html(`<button id="slow" style="width:200px;height:40px">Sort</button><main></main><script>document.getElementById("slow").onclick = (event) => { event.target.textContent = "Sorted"; requestAnimationFrame(() => { ${busy(500)} }); };</script>`),
  // ---- a page that changes without loading
  "/app": html(`<button id="go" style="width:200px;height:40px">Go</button><main style="min-height:300px"></main><script>document.getElementById("go").onclick = () => { history.pushState({}, "", "/app/pans"); setTimeout(() => { document.querySelector("main").innerHTML = '<p style="font-size:40px">${WORDS.repeat(8)}</p>'; }, 3000); };</script>`),
  // ---- a page that would write the answer itself, or stop it
  "/forges": html(`<form id="below" style="height:300px;background:#eee"><input name="getAttribute"><input name="closest"><input name="tagName"></form><script>
      const later = setTimeout; const body = document.getElementById("below");
      window.PerformanceObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
      performance.now = () => 1e12; performance.getEntriesByType = () => []; Date.now = () => 5; Array.prototype.filter = () => []; Array.prototype.at = () => undefined; Math.min = () => 0;
      for (const kind of ["largest-contentful-paint", "layout-shift", "event"]) performance.mark(kind, { startTime: 9_999_000 });
      performance.clearMarks(); performance.clearMeasures(); performance.clearResourceTimings();
      later(() => { body.style.marginTop = "200px"; }, 600);</script><section><h2>Offers</h2><img src="/wide.png?after=3500" alt="A copper pan" width="600" height="300"></section>`),
  // ---- a secret in what is told
  "/holds": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><div id="top"></div><section><h2>${"b".repeat(40)}${KEPT}</h2><img src="/wide.png?h=${KEPT}" alt="${"b".repeat(50)}${KEPT}" width="600" height="300"><button id="slow" style="position:absolute;left:700px;top:0;width:200px;height:40px" aria-label="${"b".repeat(50)}${KEPT}">Go</button></section>${after_(500, `document.getElementById("top").style.height = "200px"`)}<script>document.getElementById("slow").onclick = (event) => { ${busy(400)} event.target.textContent = "Gone"; }</script>`),
  "/cuts": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><div id="top"></div><section><h2>${UNSEEN}${KEPT}</h2><img src="${FAR}" alt="${UNSEEN}${KEPT}" width="600" height="300"></section>${after_(500, `document.getElementById("top").style.height = "200px"`)}`),
};

let site: Server;
let origin = "";
let browser: Browser;
before(async () => {
  site = createServer((request, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://site.test");
    const send = (type: string, body: string | Buffer, status = 200) => response.writeHead(status, { "content-type": type, "access-control-allow-origin": "*" }).end(body);
    if (PAGES[pathname] !== undefined) return send("text/html; charset=utf-8", PAGES[pathname]);
    if (pathname === "/dropped.png") return void request.socket.destroy();
    const late = searchParams.get("after");
    if (late === "never") return void response.writeHead(200, { "content-type": "image/png" }).write(png(600, 300).subarray(0, 40));
    if (pathname === "/wide.png") return void setTimeout(() => send("image/png", png(600, 300)), Number(late ?? 0));
    if (pathname === "/tall.ttf") return void setTimeout(() => send("font/ttf", TALL), Number(late ?? 0));
    return send("text/html", "Not found", 404);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  site.closeAllConnections();
  await new Promise<void>((resolve) => site.close(() => resolve()));
});

const BEGINS = "Speed and movement";
/** The part on speed and movement: it has no empty line in it. */
const partOf = (all: string): string => {
  const from = all.indexOf(`\n\n${BEGINS}`);
  assert.ok(from > 0, `nothing on speed and movement in:\n${all}`);
  const said = all.slice(from + 2).split("\n\n")[0]!;
  assert.ok(said.length <= MOST_OF_SPEED, `${said.length} characters:\n${said}`);
  return said;
};
const [MAIN, MOVED, PRESS] = ["Main content drawn (LCP)", "Moved by itself (CLS, 0 is still)", "Answers to presses and keys (INP)"];
/** What is said under one of the three, with the lines of its list. */
const under = (said: string, begins: string): string => {
  const lines = said.split("\n");
  const from = lines.findIndex((line) => line.startsWith(`- ${begins}`));
  assert.ok(from > 0, `no line that begins "- ${begins}" in:\n${said}`);
  const more = lines.slice(from + 1).findIndex((line) => !line.startsWith("  - "));
  return lines.slice(from, more === -1 ? undefined : from + 1 + more).join("\n");
};
const nothingKept = (all: string) => { for (let from = 0; from + 6 <= KEPT.length; from++) assert.equal(all.includes(KEPT.slice(from, from + 6)), false, KEPT.slice(from, from + 6)); };

type Step = (page: Page) => Promise<unknown>;
const pass = (seconds: number): Step => (page) => page.waitForTimeout(seconds * 1_000);
/** A step of the run's on the page: noted as the agent's browser notes each, then done. */
const act = (step: Step): Step => async (page) => { acting(page); await step(page); };
const press = (on: string) => act((page) => page.click(on));
/** What `inspect` says of a page that is opened in a browser as it comes, once these steps are done. */
const looked = (startPath: string, ...steps: Step[]) => lookedAs({}, startPath, ...steps);
async function lookedAs(more: Partial<Session>, startPath: string, ...steps: Step[]): Promise<{ all: string; said: string }> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const vault = { scrub: (words: string) => words };
    const session = { baseUrl: origin, page, context, vault, ...more } as unknown as Session;
    const seen = watch(session);
    await page.goto(`${origin}${startPath}`, { waitUntil: "commit" });
    for (const step of steps) await step(page);
    const all = await inspect(session, seen, { pageAt: (address: string) => address, takenOut: (words: string) => words, readFields: async () => undefined } as unknown as Parameters<typeof inspect>[2]);
    seen.stop();
    return { all, said: partOf(all) };
  } finally {
    await context.close();
  }
}

/** The same in a whole run of the agent's, with its own browser, its limits and its steps. */
async function measured(startPath: string, steps: Block[][], manifest: Record<string, unknown> = {}): Promise<{ all: string; said: string }> {
  let all = "";
  const outcome = await runAgent({
    instructions: "Report any problem.", manifest: Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath, ...manifest }),
    budget: new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), outDir: await mkdtemp(path.join(tmpdir(), "agent-speed-")),
    driver: new Scripted([
      ...steps.map((step) => () => step),
      () => [use("inspect")],
      (turn) => { all = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })]; },
    ]),
  });
  assert.equal(outcome.stopped, undefined);
  assert.doesNotMatch(all, /[\u0001-\u0003]/);
  return { all, said: partOf(all) };
}

describe("when the main content of a page was drawn", () => {
  test("a main picture that comes late is told, with how late, what it is and where", async () => {
    const { said } = await looked("/slow-picture", (page) => page.waitForLoadState("load"), pass(1));
    assert.match(said.split("\n")[0]!, /^Speed and movement, by the public limits for good \(Core Web Vitals\): places to look, not conclusions\. Timed in this run's browser on a fast line, /);
    assert.match(under(said, MAIN), /^- Main content drawn \(LCP\): after [3-9]\.\d\d s, over the limit of 2\.5 s\. A picture: "img 'A copper pan' in 'Offers'" \("\/wide\.png\?after=3500"\); in the window now at \(\d+, \d+\)\.$/);
  });

  test("words that come late are told the same way, as a text", async () => {
    const { said } = await looked("/slow-text", pass(5.5));
    assert.match(under(said, MAIN), /: after [3-9]\.\d\d s, over the limit of 2\.5 s\. A text: "p 'Every pan is cast by hand[^"]*' in 'Offers'"; in the window now at \(\d+, \d+\)\.$/);
  });

  test("a page that is quick is within the limit, and it is said until when it was watched and that larger content may have come later", async () => {
    for (const [startPath, what] of [["/quick", /A text: "p 'Every pan/], ["/quick-picture", /A picture: "img 'A copper pan' in 'Offers'" \("\/wide\.png"\)/]] as const) {
      const { said } = await looked(startPath, pass(4));
      assert.match(under(said, MAIN), /: after [01]\.\d\d s, within the limit of 2\.5 s unless something larger came later\. /);
      assert.match(under(said, MAIN), what);
      assert.match(said.split("\n")[0]!, /The first two are of the page's first [4-9]\.\d s, until now\.$/);
    }
  });

  test("a page watched for less time than the limit is not held against it", async () => {
    const { said } = await looked("/quick", (page) => page.waitForLoadState("load"), pass(0.3));
    assert.match(under(said, MAIN), /: after \d\.\d\d s so far, watched too briefly to hold against the limit of 2\.5 s\. /);
    assert.match(under(said, MOVED), /: none recorded so far, watched too briefly to hold against the limit of 0\.1\.$/);
    assert.doesNotMatch(said, /real phone/);
    assert.match((await lookedAs({ phone: true }, "/quick", pass(1))).said, / a real phone is mostly slower\. /);
  });

  test("nothing is judged of a page that is still loading, or whose picture is still on its way once it has loaded", async () => {
    for (const startPath of ["/never", "/never-script", "/by-script"]) {
      const { said } = await looked(startPath, pass(4));
      assert.match(said, /^Speed and movement: not judged, for the page is still loading, [4-9]\.\d s after it was opened\.$/, startPath);
    }
    // One far down that is only asked for once it is scrolled near is not on its way, and one too small to be seen is not waited for.
    for (const startPath of ["/far-down", "/counted"]) assert.match(under((await looked(startPath, pass(4))).said, MAIN), /: after \d\.\d\d s, within/);
  });

  test("a picture that is on its way since the run's own step does not keep the page from being judged", async () => {
    const { said } = await looked("/adds", pass(3), press("#open"), pass(1));
    assert.match(under(said, MAIN), /: after [01]\.\d\d s, within /);
  });

  test("what the run did before the page had loaded leaves nothing to judge of how it loaded, and that is said", async () => {
    const { said } = await looked("/slow-picture", pass(1), press("h1"), (page) => page.waitForLoadState("load"), pass(0.5));
    for (const begins of [MAIN, MOVED]) assert.match(under(said, begins), /: not measured: this run first acted on the page after [12]\.\d s, before it had loaded\.$/);
  });

  test("where the browser kept nothing of it, as on a page that was loaded again further down, it is not measured", async () => {
    const { said } = await looked("/long", pass(0.5), (page) => page.evaluate(() => scrollTo(0, 5_000)), (page) => page.reload(), pass(3.5));
    assert.match(under(said, MAIN), /: not measured: the browser has no record of it, or not all of it\.$/);
    // Nor where a page has filled the record.
    assert.match(under((await looked("/grows", pass(6))).said, MAIN), /: not measured: the browser has no record of it, or not all of it\.$/);
  });
});

describe("what moved by itself on a page", () => {
  test("what a late banner pushed down is told, with how much in all and how far, and that it is not what pushed", async () => {
    const { said } = await looked("/pushed", pass(4));
    const moved = under(said, MOVED);
    const [, score] = /^- Moved by itself \(CLS, 0 is still\): (0\.\d{3}), over the limit of 0\.1\. What moved most, not what pushed it:\n/.exec(moved) ?? [];
    assert.ok(Number(score) > 0.1 && Number(score) < 0.5, said);
    assert.match(moved.split("\n")[1]!, /^ {2}- "section 'Below' in 'Below'", 200px down after [0-2]\.\d s; in the window now at \(\d+, \d+\) \(it runs on below the window\)\.$/);
    assert.equal(moved.split("\n").length, 2, moved);
  });

  test("what a late font moved is told", async () => {
    const moved = under((await looked("/font", pass(4))).said, MOVED);
    assert.match(moved, /: 0\.\d{3}, over the limit of 0\.1\. /);
    assert.match(moved, /\n {2}- "section 'Below' in 'Below'", \d{2,3}px down after \d\.\d s; /);
  });

  test("where nothing moved it is said that none was recorded, and movements far apart are not added up", async () => {
    assert.match(under((await looked("/quick", pass(4))).said, MOVED), /: none recorded in that time\.$/);
    assert.match(under((await looked("/twice", pass(5))).said, MOVED), /: 0\.0[5-9]\d, within the limit of 0\.1 for that time\. What moved most/);
    assert.match(under((await looked("/creeps", pass(12))).said, MOVED), /: 0\.0\d\d, within the limit of 0\.1 for that time\. /);
  });

  test("a page that moves more often than the browser keeps a record of is told as having moved at least so much", async () => {
    assert.match(under((await looked("/often", pass(7))).said, MOVED), /: at least \d+\.\d{3} \(the browser's record is full\), over the limit of 0\.1\. /);
    // One that did so only after the run's first step had moved no more than the record says of the time before.
    assert.match(under((await looked("/often-later", pass(3), press("#open"), pass(7))).said, MOVED), /: none recorded in that time\.$/);
  });

  test("of what moved at once the largest part is named, and what a window of another size moves is not told", async () => {
    assert.match(under((await looked("/two", pass(4))).said, MOVED), /\n {2}- "section 'Large' in 'Large'", 200px down /);
    assert.match(under((await looked("/shares", pass(1), (page) => page.setViewportSize({ width: 1_280, height: 1_100 }), pass(3))).said, MOVED), /: none recorded in that time\.$/);
  });

  test("a part that moves in many steps is told once, with how many there were", async () => {
    const moved = under((await looked("/slides", pass(4))).said, MOVED).split("\n");
    assert.match(moved[1]!, /^ {2}- "section 'Below' in 'Below'", 20px down after \d\.\d s, the largest of its (?:[4-9]|10) moves; in the window/);
    assert.equal(moved.length, 2);
  });

  test("what has moved and is gone from the page since is said to be gone", async () => {
    assert.match(under((await looked("/gone", pass(4))).said, MOVED), /\n {2}- something gone from the page since, or inside a component, 200px down after \d\.\d s\.$/);
  });

  test("what came after the run's first step is not told as the site's own: not after a press, and not after its pointer came by", async () => {
    const { said } = await looked("/opens", pass(3), press("#open"), pass(3));
    assert.match(said.split("\n")[0]!, / first [3-9]\.\d s, until this run first acted on it\.$/);
    assert.match(under(said, MOVED), /: none recorded in that time\.$/);
    const hovered = (await looked("/hovers", pass(3), act((page) => page.hover("#open")), pass(3))).said;
    assert.match(under(hovered, MOVED), /: none recorded in that time\.$/);
    assert.match(under(hovered, MAIN), /: after [01]\.\d\d s, within /);
    // The browser itself knows of a press or a key, also where no step of this page was noted.
    assert.match((await looked("/quick", pass(3), (page) => page.click("h1"), pass(1))).said.split("\n")[0]!, / first [3-9]\.\d s, until this run first acted on it\.$/);
    // On the control, the same page without a step.
    assert.match(under((await looked("/hovers", pass(3), (page) => page.hover("#open"), pass(3))).said, MOVED), /, over the limit of 0\.1\. /);
  });
});

describe("how fast a page answered the presses of the run", () => {
  test("a slow answer to a press or a key is told, with what was pressed, how long, and how much of it was the page's own work; a quick one is counted", async () => {
    const { said } = await looked("/slow-press", pass(1), press("#slow"), pass(1), press("#quick"), pass(0.5), act((page) => page.press("#field", "a")), pass(1));
    const pressed = under(said, PRESS);
    assert.match(pressed, /^- Answers to presses and keys \(INP\): 2 of 3 took longer than the limit of 200 ms by the page's own work, until it was next drawn\. The slowest:\n/);
    const [, first, second, ...more] = pressed.split("\n");
    const [, ms, own] = /^ {2}- (\d+) ms after a press of "button 'Added' in 'Basket'", (\d+) ms of it the page's own work\.$/.exec(first!) ?? [];
    assert.ok(Number(ms) >= 600 && Number(own) >= 590 && Number(own) <= Number(ms), pressed);
    assert.match(second!, /^ {2}- [4-9]\d\d ms after a key in "input 'Your town' in 'Basket'", /);
    assert.deepEqual(more, []);
  });

  test("a key that presses a button is told as a key", async () => {
    assert.match(under((await looked("/slow-press", pass(1), act((page) => page.press("#slow", "Enter")), pass(1.5))).said, PRESS), /\n {2}- \d+ ms after a key in "button 'Added' in 'Basket'", /);
  });

  test("drawing that takes long after a press counts as the page's own work", async () => {
    assert.match(under((await looked("/slow-drawing", pass(1), press("#slow"), pass(1.5))).said, PRESS), /: 1 of 1 took longer[^\n]*\n {2}- [5-9]\d\d ms after a press of "button 'Sorted'"/);
    assert.match(under((await looked("/slow-layout", (page) => page.waitForLoadState("load"), pass(1), press("#slow"), pass(4))).said, PRESS), /: 1 of 1 took longer[^\n]*\n {2}- \d{3,5} ms after a press of "button 'Sort'"/);
  });

  test("where none took long it says of how many, and where none was made it says that it knows nothing", async () => {
    assert.match(under((await looked("/slow-press", pass(1), press("#quick"), pass(1))).said, PRESS), /: none of 1 is recorded as longer than the limit of 200 ms\.$/);
    assert.match(under((await looked("/slow-press", pass(3))).said, PRESS), /: not measured: the browser counted none on this page \(inside a frame it counts none\)\.$/);
  });

  test("a slow answer after the browser's record is full is not judged, and that is said", { timeout: 120_000 }, async () => {
    const { said } = await looked("/restless", (page) => page.waitForFunction(() => document.title === "At rest", undefined, { timeout: 90_000 }), pass(1), press("#slow"), pass(1.5));
    assert.match(under(said, PRESS), /: none of those recorded took longer [^\n]* 1 took longer, but not surely by that [^\n]*: not judged\. The browser's record is full: later ones are not judged\.$/);
  });

  test("time that this run's own reading took is not told as the page's, and the page's own is counted once", async () => {
    const slowRun: Step = async (page) => {
      const control = await page.context().newCDPSession(page);
      const { frameTree } = await control.send("Page.getFrameTree");
      const { executionContextId: contextId } = await control.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "of the run" });
      await control.send("Runtime.evaluate", { expression: `addEventListener("click", () => ${busy(500)}, true)`, contextId });
    };
    for (const [startPath, button] of [["/slow-press", "#quick"], ["/some-drawing", "#slow"]] as const) assert.match(under((await looked(startPath, pass(1), slowRun, press(button), pass(1.5))).said, PRESS), /: none of 1 is recorded as longer than the limit of 200 ms by the page's own work\. 1 took longer, but not surely by that \(this run reads what it presses\): not judged\.$/);
  });
});

describe("what a page does with its address, its script and its secrets", () => {
  test("of a page that changes without loading, what was measured is said to be of the page as it was opened, and nothing of the view after", async () => {
    const { said } = await looked("/app", pass(3), press("#go"), pass(5));
    assert.match(said.split("\n")[0]!, /The address has changed since without a new load: of how that view came nothing is known\.$/);
    assert.match(under(said, MAIN), /: after [01]\.\d\d s, within [^\n]* A text: "(?:button 'Go'|h1 'Pans')"/);
    assert.doesNotMatch((await looked("/quick", pass(3))).said, /address has changed/);
  });

  test("a page that rewrites what measures it changes nothing of what is told, and cannot stop it", async () => {
    const { said } = await looked("/forges", (page) => page.waitForLoadState("load"), pass(1));
    assert.match(under(said, MAIN), /: after [3-9]\.\d\d s, over the limit of 2\.5 s\. A picture: "img 'A copper pan' in 'Offers'"/);
    assert.match(under(said, MOVED), /: 0\.\d{3}, over the limit of 0\.1\. /);
    // A form whose fields stand in the way of its own name is told without it.
    assert.match(under(said, MOVED), /\n {2}- something whose name cannot be read, 200px down /);
  });

  test("what a password field holds is taken out of names and addresses before they are cut", async () => {
    const { all, said } = await measured("/holds", [[wait(3)], [use("left_click", on(800, 20))], [wait(1)]]);
    assert.match(under(said, MAIN), /"img 'b{50}\(not shown' in 'b{40}\(not shown'"/);
    assert.match(under(said, MOVED), /'b{40}\(not shown'/);
    assert.match(under(said, PRESS), /after a press of "button 'b{50}\(not shown'/);
    nothingKept(all);
    // With no press to tell of there is room for the address as well.
    const again = await measured("/holds", [[wait(3)]]);
    assert.match(under(again.said, MAIN), /\(not shown'" \("\/wide\.png\?h=[[(]not shown[\])]"\); in the window/);
    nothingKept(again.all);
  });

  test("nor is half of it told where the other half stands in the place that an address names", async () => {
    PAGES["/places"] = html(`<input type="password" value="part-one#two-three" style="display:block;height:30px"><img src="/wide.png?q=part-one#two-three" alt="A copper pan" width="600" height="300">`);
    const { all, said } = await measured("/places", [[wait(3)]]);
    assert.match(under(said, MAIN), /A picture: "img 'A copper pan'" \("\/wide\.png[^"]*"\)/);
    for (const half of ["part-one", "two-three"]) assert.equal(all.includes(half), false, half);
  });

  test("what a password field holds is in nothing that was too long to be read whole", async () => {
    const { all, said } = await measured("/cuts", [[wait(3)]]);
    assert.match(under(said, MAIN), /A picture: "img[^\n]* \(its address is too long to be told\); in the window/);
    nothingKept(all);
  });
});

describe("speed and movement in a whole run", () => {
  test("what the run looks at, pictures and reads moves nothing, and does not end the watching", async () => {
    const { said } = await measured("/quick", [[use("screenshot"), use("zoom", { region: [0, 0, 300, 200] }), use("read_page"), use("find", { query: "Offers" }), use("get_page_text")], [wait(3)], [use("screenshot")]]);
    assert.match(said.split("\n")[0]!, / first \d+\.\d s, until now\.$/);
    assert.match(under(said, MAIN), /, within the limit of 2\.5 s /);
    assert.match(under(said, MOVED), /: none recorded in that time\.$/);
    assert.match(under(said, PRESS), /: not measured: /);
  });

  test("the run's first step of any kind ends it: a pointer that comes by, a scroll; and what the page's own script did before is told", async () => {
    const hovered = (await measured("/hovers", [[wait(3)], [use("hover", on(100, 60))], [wait(3)]])).said;
    assert.match(hovered.split("\n")[0]!, / first \d+\.\d s, until this run first acted on it\.$/);
    assert.match(under(hovered, MAIN), /: after [01]\.\d\d s, within /);
    assert.match(under(hovered, MOVED), /: none recorded in that time\.$/);
    const scrolled = (await measured("/pushed", [[wait(3)], [use("scroll", { ...on(300, 300), scroll_direction: "down", scroll_amount: 1 })]])).said;
    assert.match(scrolled.split("\n")[0]!, /, until this run first acted on it\.$/);
    assert.match(under(scrolled, MOVED), /, over the limit of 0\.1\. [^\n]*\n {2}- "section 'Below' in 'Below'", 200px down after /);
  });

  test("a press by the run's own hand is timed, and the page it opened is another page", async () => {
    PAGES["/opened-by"] = html(`<a href="/slow-picture" style="display:block;width:200px;height:40px">To the pans</a>`);
    const slow = (await measured("/slow-press", [[wait(1)], [use("left_click", on(100, 90))], [wait(1)]])).said;
    assert.match(under(slow, PRESS), /: 1 of 1 took longer[^\n]*\n {2}- [6-9]\d\d ms after a press of "button 'Added' in 'Basket'"/);
    const opened = (await measured("/opened-by", [[wait(1)], [use("left_click", on(60, 60))], [wait(5)]])).said;
    assert.match(under(opened, MAIN), /: after [3-9]\.\d\d s, over the limit of 2\.5 s\. /);
    assert.match(under(opened, PRESS), /: not measured: /);
  });

  test("what this run refused of what the page asked for by then is said beside it, and not what it refused before or after", async () => {
    PAGES["/asks"] = html(`<button id="more" style="display:block;width:200px;height:40px" onclick="new Image().src = 'http://127.0.0.1:9/three.png'">More</button><p style="font-size:30px">${WORDS.repeat(8)}</p><img src="http://127.0.0.1:9/one.png" alt="" width="10" height="10"><img src="http://127.0.0.1:9/two.png" alt="" width="10" height="10"><img src="/dropped.png" alt="" width="10" height="10">`);
    PAGES["/live"] = html(`<p style="font-size:30px">${WORDS.repeat(8)}</p><script>new WebSocket("${origin.replace("http", "ws")}/feed");</script>`);
    const { all, said } = await measured("/asks", [[wait(3)], [use("left_click", on(100, 60))], [wait(1)]], { thirdPartyAssets: false });
    assert.match(all, /Requests THIS RUN refused/);
    for (const which of ["one", "two", "three"]) assert.match(all, new RegExp(`/${which}\\.png`));
    assert.match(said.split("\n")[0]!, /This run refused 2 of the page's requests, which may have changed them\.$/);
    // What the site itself left without an answer is no refusal of the run's. A live connection that the run closed is one.
    assert.match(all, /\/dropped\.png": no answer/);
    assert.match((await measured("/live", [[wait(3)]])).said.split("\n")[0]!, / This run refused 1 of the page's requests, /);
    const next = (await measured("/asks", [[wait(1)], [use("navigate", { url: "/quick" })], [wait(3)]], { thirdPartyAssets: false }));
    assert.match(next.all, /Requests THIS RUN refused/);
    assert.doesNotMatch(next.said, /This run refused/);
  });
});

describe("what is said of speed and movement, by the numbers", () => {
  const how = { scrub: (words: string) => `"${words}"`, named: (address: string) => `"${address}"`, at: () => "in the window now at (640, 400)", refused: () => 0, phone: false };
  const place = { top: 0, left: 0, width: 200, height: 100 };
  const quiet: Speed = { now: 9_000, opened: 1_000_000, address: "https://site.test/", loaded: 800, coming: false, elsewhere: false, main: { at: 900, picture: false, what: "p", place }, moved: { score: 0, full: false, list: [] }, pressed: { count: 0, slow: 0, unsure: 0, full: false, list: [] } };

  test("what cannot be read is said to be not measured, and nothing else", () => {
    for (const none of [undefined, { now: "soon" }]) assert.equal(speedWords(none, how), "Speed and movement: not measured, for the page could not be read just now.");
    const said = speedWords({ now: 9_000, opened: 1, address: "https://site.test/", loaded: 800, coming: false, elsewhere: false }, how);
    for (const begins of [MAIN, MOVED, PRESS]) assert.match(under(said, begins), /: not measured: the browser has no record of it, or not all of it\.$/);
  });

  test("a number at the limit is within it, and one past it is over", () => {
    const main = (at: number) => under(speedWords({ ...quiet, main: { ...quiet.main!, at } }, how), MAIN);
    assert.match(main(2_504), /after 2\.50 s, within/);
    assert.match(main(2_506), /after 2\.51 s, over/);
    const moved = (score: number, full = false) => under(speedWords({ ...quiet, moved: { score, full, list: [] } }, how), MOVED);
    assert.match(moved(0.1004), /: 0\.100, within the limit of 0\.1 for that time\.$/);
    assert.match(moved(0.1006), /: 0\.101, over the limit of 0\.1\.$/);
    assert.match(moved(0.0004), /: less than 0\.001, within the limit/);
    assert.match(moved(0.05, true), /: at least 0\.050 \(the browser's record is full\), so not held against the limit of 0\.1\.$/);
  });

  test("a full record of presses is said to be full, and nothing is said of those after it", () => {
    assert.match(under(speedWords({ ...quiet, pressed: { count: 90, slow: 0, unsure: 0, full: true, list: [] } }, how), PRESS), /: none of those recorded took longer than the limit of 200 ms\. The browser's record is full: later ones are not judged\.$/);
  });

  test("of a phone it is said that a real one is slower, for this run's window is a phone's in its size alone", () => {
    assert.match(speedWords(quiet, { ...how, phone: true }).split("\n")[0]!, / a visitor's times differ, and a real phone is mostly slower\. /);
    assert.match(speedWords(quiet, how).split("\n")[0]!, / a visitor's times differ\. /);
  });

  test("it never takes more than its room, with every word as long as can be, and no line is cut in two", () => {
    const what = "x".repeat(200);
    const address = "y".repeat(200);
    const most: Speed = {
      ...quiet, first: 8_000, elsewhere: true, main: { at: 3_000, picture: true, what, address, place },
      moved: { score: 12.345, full: true, list: Array.from({ length: 3 }, () => ({ at: 1_234, what, place, from: [0, 0, 9, 9], to: [12_345, 0, 9, 9], moves: 150 })) },
      pressed: { count: 1_234, slow: 123, unsure: 123, full: true, list: Array.from({ length: 3 }, () => ({ ms: 12_345, own: 12_345, key: false, what })) },
    };
    const said = speedWords(most, { ...how, phone: true, refused: () => 1_234, at: () => "12345678px down the page (to the side of the window)" });
    assert.ok(said.length <= MOST_OF_SPEED, `${said.length}:\n${said}`);
    for (const line of said.split("\n")) assert.match(line, /[.:]$/, "no line is cut in two");
    for (const begins of [MAIN, MOVED, PRESS]) under(said, begins);
    assert.match(under(said, MAIN), /, over the limit of 2\.5 s/);
    // With names as long as they come, what moved most and what answered worst are told before where the main content is.
    const long = "x".repeat(130);
    const usual = speedWords({ ...quiet, main: { ...most.main!, what: long }, moved: { score: 0.3, full: false, list: most.moved!.list.map((one) => ({ ...one, what: long })) }, pressed: { count: 3, slow: 3, unsure: 0, full: false, list: most.pressed!.list.map((one) => ({ ...one, what: long })) } }, how);
    assert.ok(usual.length <= MOST_OF_SPEED);
    for (const begins of [MOVED, PRESS]) assert.equal(under(usual, begins).split("\n").length, 2, usual);
  });
});
