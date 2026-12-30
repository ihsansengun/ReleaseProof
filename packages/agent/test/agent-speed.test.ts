// What `inspect` measures of what moved by itself on a page, and of how fast the page answered a press
// (`agent/speed.ts`). For each, a small made-up page where it is to speak and one where it is to stay silent or to say
// that it does not know. Pages served from this machine. A step waits for a sign from the page (its own clock, or its
// title once it is at rest) and not for so many seconds, for a slow machine draws and answers late.
// To try them on a processor four times slower: SLOWER=4 before the command (in the browser these tests open themselves).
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
const SLOWER = Number(process.env.SLOWER ?? 1);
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

/** A picture file of this shape. */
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
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}
/** A made-up font with a space in it and nothing else, whose lines are four times as high as its letters. */
const TALL = inflateSync(Buffer.from("eNpjYGRgYOBiaGBgZlDwD9Y3CtjhcYSBgVEDKJqQnJtYwMDDUAzkTwDyTdJzKtMYwIDxDIjISE1M0T1VcwvIXgPEZhlAAe6d//iB7CdArJKRW1LBrABW3wEkOHLykxOh+oF2MLDlJlYUAO1lAvI5gHyFvMTcVF9++5NA/gWQ/QX5xSUM7CD1TAZAQo0B5FYg/jBlqlc8v81XBmbmFyDZ51Gyf5FpKACbDLGOgYF7xx8JIOMLQgQFMIFFmJD46ICZcQIwFFgZWBgIAxTT7YEA5DsGBYgbuHdAXI0EFCAuY9SB280MxCJAkhFMs4BUAEkWMF/h/38I+f8hhj8YwOrMoOKM4NBjhJrKDoRAE1k4gSJ8QAhhMwFZMr6JKakKpQVBqemlOYlFDL4MiQwpDKlAW0sZChiCgKx0ICsHKFqEJWTQQxLsegDWaEWT", "base64"));

/** What the page's password field holds, in words the page shows as well. */
const KEPT = "Quartz-Lantern-7741-Meadow";
/** Characters that nobody sees, as many as nearly fill what is read of a text: what follows them is cut in two there. */
const UNSEEN = "\u200b".repeat(1_985);
const html = (body: string, head = "") => `<!doctype html><html><head><title>Made up</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px/1.4 Arial,sans-serif;color:#111}h1,h2,p{margin:0}</style>${head}</head><body><h1 style="height:40px;font-size:20px">Pans</h1>${body}</body></html>`;
/** A script that keeps the page busy for so long. */
const busy = (ms: number) => `{ const from = performance.now(); while (performance.now() - from < ${ms}); }`;
/** Tells by the page's title that it is at rest: what it did last is drawn, and the browser has had time to write it down. */
const RESTS = `requestAnimationFrame(() => setTimeout(() => { document.title = "At rest"; }, 300));`;
const after_ = (ms: number, what: string) => `<script>setTimeout(() => { ${what} ${RESTS} }, ${ms})</script>`;
/** Does one thing with each frame until the browser has written down more of a kind than it keeps, as `kept` tells. */
const tillFull = (type: string, most: number, each: string) => `let [turn, kept] = [0, 0]; new PerformanceObserver((list) => { kept += list.getEntries().length; }).observe({ type: "${type}", buffered: true }); const next = () => { ${each} turn += 1; if (kept < ${most} && turn < 3000) requestAnimationFrame(next); else { ${RESTS} } };`;
const WORDS = "Every pan is cast by hand and lasts for years. ";
const STORY = `<p style="font-size:30px">${WORDS.repeat(8)}</p>`;
/** A banner of 200px that comes over a section when the script calls `push()`. */
const pushed = (heading = "Below") => `<div id="top"></div><section style="height:500px;background:#eee"><h2>${heading}</h2></section><script>const push = () => { document.getElementById("top").style.height = "200px"; };</script>`;
/** Once it is pressed, a picture is on its way that never comes. */
const adds = (size: string) => html(`<button id="open" style="width:200px;height:40px" onclick="const more = new Image(${size}); more.src = '/wide.png?after=never'; document.body.append(more)">More</button>${STORY}`);
/** An empty bar over a section, that is 200px high in one frame and gone in the next, for longer than the browser keeps a record of. */
const OFTEN = tillFull("layout-shift", 155, `document.getElementById("top").style.height = turn % 2 ? "0" : "200px";`);

const PAGES: Record<string, string> = {
  // ---- while it loads
  "/quick": html(`<section><h2>Offers</h2>${STORY}</section>`),
  // The page is there at once, and its main picture is asked for by its script once it has loaded.
  "/by-script": html(`<main></main><script>addEventListener("load", () => setTimeout(() => { document.querySelector("main").innerHTML = '<img src="/wide.png?after=never" alt="A copper pan" width="600" height="300">'; }, 100))</script>`),
  // A counting picture that never comes, as nobody would see: the page has loaded all the same.
  "/counted": html(`${STORY}<script>addEventListener("load", () => { const one = new Image(1, 1); one.src = "/wide.png?after=never"; document.body.append(one); })</script>`),
  "/never": html(`${STORY}<img src="/wide.png?after=never" alt="" width="10" height="10">`),
  // The same without a picture: its script never comes, and nothing else tells that it is still loading.
  "/never-script": html(`${STORY}<script async src="/wide.png?after=never"></script>`),
  "/adds": adds("300, 200"),
  "/adds-without-size": adds(""),
  "/far-down": html(`${STORY}<div style="height:9000px"></div><img src="/wide.png?after=never" loading="lazy" alt="Far down" width="600" height="300">`),
  // ---- movement
  "/pushed": html(`${pushed()}${after_(600, "push();")}`),
  "/font": html(`<p>${WORDS.repeat(20)}</p><section style="height:400px;background:#eee"><h2>Below</h2></section>`, `<style>@font-face{font-family:Tall;src:url(/tall.ttf?after=900);font-display:swap}p{font:16px/normal Tall,Arial}</style>`),
  // A margin over everything, as a bar leaves that is put before the page.
  "/shoved": html(`${pushed()}${after_(600, `document.body.style.marginTop = "200px";`)}`),
  // Two movements, each small enough, with more than a second between them: they are not added up.
  "/twice": html(`<div id="top"></div><section style="height:640px;background:#eee"><h2>Below</h2></section><script>const top_ = document.getElementById("top").style; setTimeout(() => { top_.height = "100px"; }, 500);</script>${after_(2_600, `top_.height = "0";`)}`),
  // Small movements for more than eight seconds, never a second apart: in no five seconds are there enough to be over the limit, in all of them there are.
  "/creeps": html(`<div id="top"></div><section style="height:640px;background:#eee"><h2>Below</h2></section><script>let gone = 0; const next = () => { document.getElementById("top").style.height = (gone += 14) + "px"; if (gone < 168) setTimeout(next, 700); else ${RESTS} }; setTimeout(next, 300);</script>`),
  // As high as a share of the window: what lies below it moves where the window changes its size.
  "/shares": html(`<div style="height:30vh"></div><section style="height:500px;background:#eee"><h2>Below</h2></section>`),
  // A small part and a large one, moved at once by the same.
  "/two": html(`<div id="top"></div><p style="width:80px;height:20px">Small</p><section style="height:500px;background:#eee"><h2>Large</h2></section><p style="width:80px;height:20px">Last</p>${after_(600, `document.getElementById("top").style.height = "200px";`)}`),
  "/often": html(`<div id="top"></div><section style="height:300px"><h2>Below</h2></section><script>${OFTEN} setTimeout(next, 300);</script>`),
  "/often-later": html(`<button id="open" style="display:block;width:200px;height:40px">Go</button><div id="top"></div><section style="height:300px"><h2>Below</h2></section><script>${OFTEN} document.getElementById("open").onclick = () => setTimeout(next, 1000);</script>`),
  // One part that goes 200px in ten steps, and comes to rest.
  "/slides": html(`<div id="top"></div><section style="height:500px;background:#eee"><h2>Below</h2></section><script>let gone = 0; const next = () => { document.getElementById("top").style.height = (gone += 20) + "px"; if (gone < 200) setTimeout(next, 60); else ${RESTS} }; setTimeout(next, 400);</script>`),
  "/gone": html(`<div id="top"></div><section id="below" style="height:300px;background:#eee"><h2>Below</h2></section><script>setTimeout(() => { document.getElementById("top").style.height = "200px"; }, 500);</script>${after_(1_500, `document.getElementById("below").remove();`)}`),
  // ---- set off by a step
  "/opens": html(`<button id="open" style="width:200px;height:40px">Open</button>${pushed()}<script>document.getElementById("open").onclick = () => setTimeout(() => { push(); ${RESTS} }, 1500)</script>`),
  "/hovers": html(`<button id="open" style="width:200px;height:40px">Menu</button><div id="menu"></div>${pushed()}<script>document.getElementById("open").onmouseenter = () => setTimeout(() => { push(); document.getElementById("menu").innerHTML = '<p style="font-size:40px">${WORDS.repeat(8)}</p>'; ${RESTS} }, 900)</script>`),
  // ---- the answer to a press
  "/slow-press": html(`<section><h2>Basket</h2><button id="slow" style="width:200px;height:40px">Add</button><button id="quick" style="width:200px;height:40px">Look</button><input id="field" aria-label="Your town" style="display:block;height:40px"></section><script>
    document.getElementById("slow").onclick = (event) => { ${busy(700)} event.target.textContent = "Added"; };
    document.getElementById("quick").onclick = (event) => { event.target.textContent = "Looked"; };
    document.getElementById("field").onkeydown = () => { ${busy(300)} };</script>`),
  // Its script is done at once, and what it shows takes the browser long to draw.
  "/slow-layout": html(`<button id="slow" style="width:200px;height:40px">Sort</button><main style="display:none"></main><script>const all = document.querySelector("main"); all.innerHTML = '<div style="display:inline-flex;border:1px solid;padding:1px"><i>word</i><b>two</b></div>'.repeat(110000); document.getElementById("slow").onclick = () => requestAnimationFrame(() => { all.style.display = "block"; });</script>`),
  // At work for a tenth of a second in the frame that draws the answer: less than the limit, however it is counted.
  "/some-drawing": html(`<button id="slow" style="width:200px;height:40px">Sort</button><script>document.getElementById("slow").onclick = (event) => { event.target.textContent = "Sorted"; requestAnimationFrame(() => { ${busy(110)} }); };</script>`),
  // More long frames than the browser keeps a record of, and then a slow answer to a press.
  "/restless": html(`<button id="slow" style="width:200px;height:40px">Sort</button><script>document.getElementById("slow").onclick = (event) => { ${busy(700)} event.target.textContent = "Sorted"; }; ${tillFull("long-animation-frame", 205, `${busy(52)} document.getElementById("slow").style.color = turn % 2 ? "#111" : "#112";`)} next();</script>`),
  "/slow-drawing": html(`<button id="slow" style="width:200px;height:40px">Sort</button><main></main><script>document.getElementById("slow").onclick = (event) => { event.target.textContent = "Sorted"; requestAnimationFrame(() => { ${busy(700)} }); };</script>`),
  // ---- a page that changes its address without loading: with its view, and only to drop what it was called with
  "/app": html(`<button id="go" style="width:200px;height:40px">Go</button><main style="min-height:300px"></main><script>document.getElementById("go").onclick = () => { history.pushState({}, "", "/app/pans"); setTimeout(() => { document.querySelector("main").innerHTML = '<p style="font-size:40px">${WORDS.repeat(8)}</p>'; ${RESTS} }, 3000); };</script>`),
  "/drops": html(`${STORY}<script>history.replaceState({}, "", location.pathname);</script>`),
  // ---- a page that would write the answer itself, or stop it
  "/forges": html(`<form id="below" style="height:300px;background:#eee"><input name="getAttribute"><input name="closest"><input name="tagName"></form><script>
      const later = setTimeout; const body = document.getElementById("below");
      window.PerformanceObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
      performance.now = () => 1e12; performance.getEntriesByType = () => []; Date.now = () => 5; Array.prototype.filter = () => []; Array.prototype.at = () => undefined; Math.min = () => 0;
      for (const kind of ["largest-contentful-paint", "layout-shift", "event"]) performance.mark(kind, { startTime: 9_999_000 });
      performance.clearMarks(); performance.clearMeasures(); performance.clearResourceTimings();
      later(() => { body.style.marginTop = "200px"; }, 600);</script><section><h2>Offers</h2><img src="/wide.png?after=3000" alt="" width="600" height="300"></section>`),
  // ---- a secret in what is told
  "/holds": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><div id="top"></div><section><h2>${"b".repeat(40)}${KEPT}</h2><button id="slow" style="position:absolute;left:700px;top:0;width:200px;height:40px" aria-label="${"b".repeat(50)}${KEPT}">Go</button></section>${after_(500, `document.getElementById("top").style.height = "200px";`)}<script>document.getElementById("slow").onclick = (event) => { ${busy(700)} event.target.textContent = "Gone"; }</script>`),
  "/cuts": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><div id="top"></div><section><h2>${UNSEEN}${KEPT}</h2></section>${after_(500, `document.getElementById("top").style.height = "200px";`)}`),
  "/opened-by": html(`<a href="/pushed" style="display:block;width:200px;height:40px">To the pans</a>`),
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

const BEGINS = "Movement and answers to presses";
/** The part on movement and presses: it has no empty line in it. */
const partOf = (all: string): string => {
  const from = all.indexOf(`\n\n${BEGINS}`);
  assert.ok(from > 0, `nothing on movement and presses in:\n${all}`);
  const said = all.slice(from + 2).split("\n\n")[0]!;
  assert.ok(said.length <= MOST_OF_SPEED, `${said.length} characters:\n${said}`);
  return said;
};
const [MOVED, PRESS] = ["Moved by itself (CLS, 0 is still)", "Answers to presses and keys (INP)"];
/** What is said under one of the two, with the lines of its list. */
const under = (said: string, begins: string): string => {
  const lines = said.split("\n");
  const from = lines.findIndex((line) => line.startsWith(`- ${begins}`));
  assert.ok(from > 0, `no line that begins "- ${begins}" in:\n${said}`);
  const more = lines.slice(from + 1).findIndex((line) => !line.startsWith("  - "));
  return lines.slice(from, more === -1 ? undefined : from + 1 + more).join("\n");
};
const nothingKept = (all: string) => { for (let from = 0; from + 6 <= KEPT.length; from++) assert.equal(all.includes(KEPT.slice(from, from + 6)), false, KEPT.slice(from, from + 6)); };
type Step = (page: Page) => Promise<unknown>;
const waits = { polling: 100, timeout: 90_000 };
/** Until the page's own clock says so many seconds. After 2.7 it has been watched for long enough to be held against a limit. */
const clock = (seconds: number): Step => (page) => page.waitForFunction((ms) => performance.now() > ms, seconds * 1_000, waits);
/** Until the page has said that it is at rest, and has been watched for as long. */
const rest: Step = async (page) => { await page.waitForFunction(() => document.title === "At rest", undefined, waits); await clock(2.7)(page); };
/** A step of the run's on the page: noted as the agent's browser notes each, then done. */
const act = (step: Step): Step => async (page) => { acting(page); await step(page); };
/** Until the page has drawn its answer to what was just done, and the browser has written it down. */
const drawn: Step = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 300)))));
const press = (on: string): Step => async (page) => { await act((page) => page.click(on))(page); await drawn(page); };
/** What `inspect` says of a page that is opened in a browser as it comes, once these steps are done. */
const looked = (startPath: string, ...steps: Step[]) => lookedAs({}, startPath, ...steps);
async function lookedAs(more: Partial<Session>, startPath: string, ...steps: Step[]): Promise<{ all: string; said: string }> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    if (SLOWER > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: SLOWER });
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

// Most of the time these take is spent waiting for a page to come to rest, so a few are done side by side.
describe("of how long movement is told, and when nothing is judged", { concurrency: 4 }, () => {
  test("a page that stands still is said to have moved nothing, with until when it was watched and that this run's machine may be slow", async () => {
    const { said } = await looked("/quick", clock(2.7));
    assert.match(said.split("\n")[0]!, /^Movement and answers to presses, by the public limits for good \(Core Web Vitals\): places to look, not conclusions\. Timed on this run's machine, which may be slower or busier than a visitor's\. Movement is of the page's first \d+\.\d s, until now\.$/);
    assert.match(under(said, MOVED), /: none recorded in that time\.$/);
    assert.equal(said.split("\n").length, 3, said);
  });

  test("one watched for only a moment is not held against the limit", async () => {
    const { said } = await looked("/quick", (page) => page.waitForLoadState("load"), drawn);
    assert.match(under(said, MOVED), /: none recorded so far, watched too briefly to hold against the limit of 0\.1\.$/);
  });

  test("nothing is judged of a page that is still loading, or whose picture is still on its way once it has loaded, and it is said what to do", async () => {
    for (const startPath of ["/never", "/never-script", "/by-script"]) {
      const { said } = await looked(startPath, clock(2.7));
      assert.match(said, /^Movement and answers to presses: not judged, for the page is still loading, \d+\.\d s after it was opened\. To have it judged, wait, and call inspect again before you do anything on the page: after 15 s it is judged without what has not come\.$/, startPath);
    }
  });

  test("a picture far down that is asked for once it is scrolled near is not on its way, and one too small to be seen is not waited for", async () => {
    for (const startPath of ["/far-down", "/counted"]) {
      const { said } = await looked(startPath, clock(2.7));
      assert.match(under(said, MOVED), /: none recorded in that time\.$/, startPath);
      assert.doesNotMatch(said, /on its way/);
    }
  });

  test("a picture that is on its way since the run's own step does not keep the page from being judged, and is told of", async () => {
    for (const startPath of ["/adds", "/adds-without-size"]) {
      const { said } = await looked(startPath, clock(2.7), press("#open"));
      assert.match(under(said, MOVED), /: none recorded in that time\.$/);
      assert.match(said.split("\n")[0]!, / Judged without what is still on its way: a picture\.$/);
    }
  });

  test("what the run did before the page had loaded leaves nothing to judge of how it loaded: that is said, and nothing of how long it was watched or what was missing", async () => {
    const { said } = await looked("/never", clock(0.5), press("h1"));
    assert.match(under(said, MOVED), /: not measured: this run's first step on the page came after \d+\.\d s, before it had loaded\.$/);
    assert.match(said.split("\n")[0]!, / busier than a visitor's\.$/);
  });
});

describe("what moved by itself on a page", { concurrency: 4 }, () => {
  test("what a late banner pushed down is told, with how much in all and how far, and that it is not what pushed", async () => {
    const moved = under((await looked("/pushed", rest)).said, MOVED);
    const [, score] = /^- Moved by itself \(CLS, 0 is still\): (0\.\d{3}), over the limit of 0\.1\. What moved most, not what pushed it:\n/.exec(moved) ?? [];
    assert.ok(Number(score) > 0.1 && Number(score) < 0.5, moved);
    assert.match(moved.split("\n")[1]!, /^ {2}- "section 'Below' in 'Below'", 200px down after \d\.\d s; in the window now at \(\d+, \d+\) \(it runs on below the window\)\.$/);
    assert.equal(moved.split("\n").length, 2, moved);
  });

  test("where all of the page moved at once it is told as the whole page", async () => {
    assert.match(under((await looked("/shoved", rest)).said, MOVED), /\n {2}- the whole page, 200px down after \d\.\d s\.$/);
  });

  test("what a late font moved is told", async () => {
    const moved = under((await looked("/font", (page) => page.waitForFunction(() => document.fonts.check("16px Tall"), undefined, waits), drawn, clock(2.7))).said, MOVED);
    assert.match(moved, /: 0\.\d{3}, over the limit of 0\.1\. /);
    assert.match(moved, /\n {2}- "section 'Below' in 'Below'", \d{2,3}px down after \d\.\d s; /);
  });

  test("movements far apart are not added up", async () => {
    assert.match(under((await looked("/twice", rest)).said, MOVED), /: 0\.0[5-9]\d, within the limit of 0\.1 for that time\. What moved most/);
  });

  test("nor are those of more than five seconds", async () => {
    assert.match(under((await looked("/creeps", rest)).said, MOVED), /: 0\.0\d\d, within the limit of 0\.1 for that time\. /);
  });

  test("a page that moves more often than the browser keeps a record of is told as having moved at least so much", async () => {
    assert.match(under((await looked("/often", rest)).said, MOVED), /: at least \d+\.\d{3} \(the record is full\), over the limit of 0\.1\. /);
  });

  test("one that did so only after the run's first step had moved no more than the record says of the time before", async () => {
    assert.match(under((await looked("/often-later", clock(2.7), press("#open"), rest)).said, MOVED), /: none recorded in that time\.$/);
  });

  test("of what moved at once the largest part is named", async () => {
    assert.match(under((await looked("/two", rest)).said, MOVED), /\n {2}- "section 'Large' in 'Large'", 200px down /);
  });

  test("what a window of another size moves is not told", async () => {
    assert.match(under((await looked("/shares", clock(1), (page) => page.setViewportSize({ width: 1_280, height: 1_100 }), drawn, clock(2.7))).said, MOVED), /: none recorded in that time\.$/);
  });

  test("a part that moves in many steps is told once, with how many there were", async () => {
    const moved = under((await looked("/slides", rest)).said, MOVED).split("\n");
    assert.match(moved[1]!, /^ {2}- "section 'Below' in 'Below'", \d\dpx down after \d\.\d s, the largest of its (?:[2-9]|10) moves; in the window/);
    assert.equal(moved.length, 2);
  });

  test("what has moved and is gone from the page since is said to be gone", async () => {
    assert.match(under((await looked("/gone", rest)).said, MOVED), /\n {2}- something gone from the page since, or inside a component, 200px down after \d\.\d s\.$/);
  });

  test("what came after the run's press is not told as the site's own", async () => {
    const { said } = await looked("/opens", clock(2.7), press("#open"), rest);
    assert.match(said.split("\n")[0]!, / first \d+\.\d s, until this run's first step on it\.$/);
    assert.match(under(said, MOVED), /: none recorded in that time\.$/);
    // The browser itself knows of a press or a key, also where no step of this page was noted.
    assert.match((await looked("/quick", clock(2.7), (page) => page.click("h1"), drawn)).said.split("\n")[0]!, / first \d+\.\d s, until this run's first step on it\.$/);
  });

  test("nor is what came after its pointer came by; the same page without a step of the run's is told", async () => {
    const hovered = (await looked("/hovers", clock(2.7), act((page) => page.hover("#open")), rest)).said;
    assert.match(under(hovered, MOVED), /: none recorded in that time\.$/);
    assert.match(under((await looked("/hovers", clock(2.7), (page) => page.hover("#open"), rest)).said, MOVED), /, over the limit of 0\.1\. /);
  });
});

describe("how fast a page answered the presses of the run", { concurrency: 2 }, () => {
  test("a slow answer to a press is told, with what was pressed, how long, and how much of it was the page's own work; one past the lower limit is only counted", async () => {
    const { said } = await looked("/slow-press", clock(1), press("#slow"), press("#quick"), act((page) => page.press("#field", "a")), drawn);
    const [first, second, ...more] = under(said, PRESS).split("\n");
    assert.match(first!, /^- Answers to presses and keys \(INP\): 1 of 3 took over 500 ms \(poor\) by the page's own work\. [12] took 200 to 500 ms: over the limit for good, but no fault by itself\. Timed until it next drew something, not until what was asked for came\.(?: 1 took over 200 ms, but not surely by that work [^.]*\.)? The slowest:$/);
    const [, ms, own] = /^ {2}- (\d+) ms after a press of "button 'Added' in 'Basket'", (\d+) ms of it the page's own work\.$/.exec(second!) ?? [];
    assert.ok(Number(ms) >= 700 && Number(own) >= 690 && Number(own) <= Number(ms), said);
    assert.deepEqual(more, []);
  });

  test("a key that presses a button is told as a key", async () => {
    assert.match(under((await looked("/slow-press", clock(1), act((page) => page.press("#slow", "Enter")), drawn)).said, PRESS), /\n {2}- \d+ ms after a key in "button 'Added' in 'Basket'", /);
  });

  test("drawing that takes long after a press counts as the page's own work", async () => {
    assert.match(under((await looked("/slow-drawing", clock(1), press("#slow"))).said, PRESS), /: 1 of 1 took over 500 ms [^\n]*\n {2}- \d{3,4} ms after a press of "button 'Sorted'"/);
    assert.match(under((await looked("/slow-layout", (page) => page.waitForLoadState("load"), clock(1), press("#slow"))).said, PRESS), /: (?:1 of 1 took over 500 ms|none of 1 took over 500 ms \(poor\) by the page's own work\. 1 took 200 to 500 ms:)/);
  });

  test("where none took long it says of how many, and where none was made it says that it knows nothing", async () => {
    // A slow machine may take its time over it: that is then said to be no fault.
    assert.match(under((await looked("/slow-press", clock(1), press("#quick"))).said, PRESS), /: none of 1 took (?:longer than the limit of 200 ms\.|over 500 ms \(poor\) by the page's own work\. 1 took )[^\n]* until what was asked for came\.$/);
    assert.match(under((await looked("/slow-press", clock(1))).said, PRESS), /: not measured: the browser counted none on this page \(inside a frame it counts none\)\.$/);
  });

  test("a slow answer after the browser's record is full is not judged, and that is said", { timeout: 120_000 }, async () => {
    const { said } = await looked("/restless", rest, press("#slow"));
    assert.match(under(said, PRESS), /: none of those recorded took over 500 ms [^\n]* 1 took over 200 ms, but not surely by that work [^\n]*: not judged\. The browser's record is full: later ones are not judged\.$/);
  });

  test("time that this run's own reading took is not told as the page's, and the page's own is counted once", async () => {
    const slowRun: Step = async (page) => {
      const control = await page.context().newCDPSession(page);
      const { frameTree } = await control.send("Page.getFrameTree");
      const { executionContextId: contextId } = await control.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "of the run" });
      await control.send("Runtime.evaluate", { expression: `addEventListener("click", () => ${busy(700)}, true)`, contextId });
    };
    for (const [startPath, button] of [["/slow-press", "#quick"], ["/some-drawing", "#slow"]] as const) assert.match(under((await looked(startPath, clock(1), slowRun, press(button))).said, PRESS), /: none of 1 took over 500 ms \(poor\) by the page's own work\. Timed until [^.]*\. 1 took over 200 ms, but not surely by that work \(this run reads what it presses\): not judged\.$/);
  });
});

describe("what a page does with its address, its script and its secrets", { concurrency: 3 }, () => {
  const CHANGED = /Its address has changed without a new load: if the view changed with it, nothing is known of how that one came\.$/;

  test("of a page that changes without loading it is said that nothing is known of how the view after came", async () => {
    const { said } = await looked("/app", clock(2.7), press("#go"), rest);
    assert.match(said.split("\n")[0]!, CHANGED);
  });

  test("a page that drops what it was called with says no more than that; a link within the page is no other address", async () => {
    assert.match((await looked("/drops?utm_source=letter", clock(1))).said.split("\n")[0]!, CHANGED);
    assert.doesNotMatch((await looked("/quick#top", clock(1), (page) => page.evaluate(() => { location.hash = "below"; }))).said, /address has changed/);
  });

  test("a page that rewrites what measures it changes nothing of what is told, and cannot stop it", async () => {
    const { said } = await looked("/forges", (page) => page.waitForLoadState("load"), drawn);
    assert.match(under(said, MOVED), /: 0\.\d{3}, over the limit of 0\.1\. /);
    // A form whose fields stand in the way of its own name is told without it.
    assert.match(under(said, MOVED), /\n {2}- something whose name cannot be read, 200px down /);
  });

  test("what a password field holds is taken out of names before they are cut", async () => {
    const { all, said } = await measured("/holds", [[wait(3)], [use("left_click", on(800, 20))], [wait(1)]]);
    assert.match(under(said, MOVED), /'b{40}\(not shown'/);
    assert.match(under(said, PRESS), /after a press of "button 'b{50}\(not shown'/);
    nothingKept(all);
  });

  test("nor is it in a name that was too long to be read whole", async () => {
    const { all, said } = await measured("/cuts", [[wait(3)]]);
    assert.match(under(said, MOVED), /\n {2}- "section [^\n]*, 200px down /);
    nothingKept(all);
  });
});

describe("movement and presses in a whole run", { concurrency: 3 }, () => {
  test("what the run looks at, pictures and reads moves nothing, and does not end the watching", async () => {
    const { said } = await measured("/quick", [[use("screenshot"), use("zoom", { region: [0, 0, 300, 200] }), use("read_page"), use("find", { query: "Offers" }), use("get_page_text")], [wait(3)], [use("screenshot")]]);
    assert.match(said.split("\n")[0]!, / first \d+\.\d s, until now\.$/);
    assert.match(under(said, MOVED), /: none recorded in that time\.$/);
    assert.match(under(said, PRESS), /: not measured: /);
  });

  test("the run's first step of any kind ends it: a pointer that comes by, a scroll; and what the page's own script did before is told", async () => {
    const hovered = (await measured("/hovers", [[wait(3)], [use("hover", on(100, 60))], [wait(2)]])).said;
    assert.match(hovered.split("\n")[0]!, / first \d+\.\d s, until this run's first step on it\.$/);
    assert.match(under(hovered, MOVED), /: none recorded in that time\.$/);
    const scrolled = (await measured("/pushed", [[wait(3)], [use("scroll", { ...on(300, 300), scroll_direction: "down", scroll_amount: 1 })]])).said;
    assert.match(scrolled.split("\n")[0]!, /, until this run's first step on it\.$/);
    assert.match(under(scrolled, MOVED), /, over the limit of 0\.1\. [^\n]*\n {2}- "section 'Below' in 'Below'", 200px down after /);
  });

  test("a press by the run's own hand is timed, and the page it opened is another page", async () => {
    const slow = (await measured("/slow-press", [[wait(1)], [use("left_click", on(100, 90))], [wait(1)]])).said;
    assert.match(under(slow, PRESS), /: 1 of 1 took over 500 ms [^\n]*\n {2}- \d{3,4} ms after a press of "button 'Added' in 'Basket'"/);
    const opened = (await measured("/opened-by", [[wait(1)], [use("left_click", on(60, 60))], [wait(3)]])).said;
    assert.match(under(opened, MOVED), /, over the limit of 0\.1\. /);
    assert.match(under(opened, PRESS), /: not measured: /);
  });

  test("what this run refused of what the page asked for by then is said beside it, and not what it refused before or after", async () => {
    PAGES["/asks"] = html(`<button id="more" style="display:block;width:200px;height:40px" onclick="new Image().src = 'http://127.0.0.1:9/three.png'">More</button>${STORY}<img src="http://127.0.0.1:9/one.png" alt="" width="10" height="10"><img src="http://127.0.0.1:9/two.png" alt="" width="10" height="10"><img src="/dropped.png" alt="" width="10" height="10">`);
    PAGES["/live"] = html(`${STORY}<script>new WebSocket("${origin.replace("http", "ws")}/feed");</script>`);
    const { all, said } = await measured("/asks", [[wait(3)], [use("left_click", on(100, 60))], [wait(1)]], { thirdPartyAssets: false });
    assert.match(all, /Requests THIS RUN refused/);
    for (const which of ["one", "two", "three"]) assert.match(all, new RegExp(`/${which}\\.png`));
    assert.match(said.split("\n")[0]!, /This run refused 2 of the page's requests, which may have changed it\.$/);
    // What the site itself left without an answer is no refusal of the run's. A live connection that the run closed is one.
    assert.match(all, /\/dropped\.png": no answer/);
    assert.match((await measured("/live", [[wait(1)]])).said.split("\n")[0]!, / This run refused 1 of the page's requests, /);
    const next = (await measured("/asks", [[wait(1)], [use("navigate", { url: "/quick" })], [wait(1)]], { thirdPartyAssets: false }));
    assert.match(next.all, /Requests THIS RUN refused/);
    assert.doesNotMatch(next.said, /This run refused/);
  });
});

describe("what is said of movement and presses, by the numbers", () => {
  const how = { scrub: (words: string) => `"${words}"`, at: () => "in the window now at (640, 400)", refused: () => 0, phone: false };
  const place = { top: 0, left: 0, width: 200, height: 100 };
  const none = { count: 4, slow: 0, some: 0, unsure: 0, full: false, list: [] };
  const quiet: Speed = { now: 9_000, opened: 1_000_000, address: "https://site.test/", loaded: 800, coming: false, elsewhere: false, moved: { score: 0, full: false, list: [] }, pressed: { ...none, count: 0 } };
  const first = (more: Partial<Speed>, by: Partial<typeof how> = {}) => speedWords({ ...quiet, ...more }, { ...how, ...by }).split("\n")[0]!;
  const moved = (more: Partial<Speed>) => under(speedWords({ ...quiet, ...more }, how), MOVED);

  test("what cannot be read is said to be not measured, and nothing is said of what it was measured by", () => {
    for (const none of [undefined, { now: "soon" }]) assert.equal(speedWords(none, how), "Movement and answers to presses: not measured, for the page could not be read just now.");
    const said = speedWords({ ...quiet, moved: undefined, pressed: undefined, loaded: 0, now: 20_000 }, { ...how, refused: () => 3 });
    for (const begins of [MOVED, PRESS]) assert.match(under(said, begins), /: not measured: the browser has no record of it, or not all of it\.$/);
    assert.match(said.split("\n")[0]!, / busier than a visitor's\.$/);
  });

  test("a number at the limit is within it, and one past it is over", () => {
    const by = (score: number, full = false, more: Partial<Speed> = {}) => moved({ moved: { score, full, list: [] }, ...more });
    assert.match(by(0.1004), /: 0\.100, within the limit of 0\.1 for that time\.$/);
    assert.match(by(0.1006), /: 0\.101, over the limit of 0\.1\.$/);
    assert.match(by(0.0004), /: less than 0\.001, within the limit/);
    assert.match(by(0.05, true), /: at least 0\.050 \(the record is full\), so not held against the limit of 0\.1\.$/);
    // Watched for only a moment it may be over the limit, and is not said to be within.
    assert.match(by(0.05, false, { now: 2_400 }), /: 0\.050 so far, watched too briefly to hold against the limit of 0\.1\.$/);
    assert.match(by(0.2, false, { now: 2_400 }), /: 0\.200, over the limit of 0\.1\.$/);
  });

  test("a page that never ends loading is judged after 15 seconds, and what is still on its way is told", () => {
    for (const more of [{ loaded: 0 }, { coming: true }]) assert.match(first({ ...more, now: 14_900 }), /^Movement and answers to presses: not judged, for the page is still loading, 14\.9 s after /);
    assert.match(first({ now: 15_100, loaded: 0 }), / Judged without what is still on its way: a frame, a script or another file\.$/);
    assert.match(first({ now: 15_100, coming: true }), / Judged without what is still on its way: a picture\.$/);
    assert.match(moved({ now: 15_100, loaded: 0 }), /: none recorded in that time\.$/);
  });

  test("a first step before the page had loaded leaves nothing to judge, unless it had had its 15 seconds", () => {
    for (const more of [{ first: 700 }, { first: 14_000, loaded: 0 }, { first: 14_000, loaded: 16_000 }]) {
      assert.match(moved({ now: 30_000, ...more }), /: not measured: this run's first step on the page came after \d+\.\d s, before it had loaded\.$/);
      assert.match(first({ now: 30_000, ...more }), / busier than a visitor's\.$/);
    }
    for (const more of [{ first: 900 }, { first: 15_500, loaded: 0 }, { first: 15_500, loaded: 16_000 }]) assert.match(moved({ now: 30_000, ...more }), /: none recorded /);
    assert.match(first({ now: 30_000, first: 15_500, loaded: 16_000 }), / It had not finished loading by then\.$/);
  });

  test("where the window's edge cuts what moved on both sides, how far it went is not known", () => {
    const went = (from: [number, number, number, number], to: [number, number, number, number]) => moved({ moved: { score: 0.2, full: false, list: [{ at: 600, from, to, moves: 1, what: "p" }] } }).split("\n")[1];
    assert.equal(went([0, 0, 1_280, 720], [0, 0, 1_280, 720]), `  - "p", within the window (how far is not known) after 0.6 s.`);
    assert.equal(went([10, 0, 1_280, 710], [60, 0, 1_280, 660]), `  - "p", 50px down after 0.6 s.`);
  });

  test("of presses it is told how many were poor, how many past the lower limit, and of a full record that later ones are not judged", () => {
    const pressed = (more: Partial<typeof none>) => under(speedWords({ ...quiet, pressed: { ...none, ...more } }, how), PRESS);
    const UNTIL = "Timed until it next drew something, not until what was asked for came.";
    assert.equal(pressed({}).split("(INP)")[1], `: none of 4 took longer than the limit of 200 ms. ${UNTIL}`);
    assert.equal(pressed({ some: 2 }).split("(INP)")[1], `: none of 4 took over 500 ms (poor) by the page's own work. 2 took 200 to 500 ms: over the limit for good, but no fault by itself. ${UNTIL}`);
    assert.equal(pressed({ count: 90, full: true }).split("(INP)")[1], `: none of those recorded took longer than the limit of 200 ms. ${UNTIL} The browser's record is full: later ones are not judged.`);
  });

  test("the first line says of all of it, once, that this run's machine may be slower, and of a phone that a real one mostly is", () => {
    const slow = { ...none, slow: 1, some: 1, list: [{ ms: 648, own: 640, key: false, what: "p" }] };
    for (const more of [{}, { pressed: slow }]) assert.equal(speedWords({ ...quiet, ...more }, how).split("may be slower or busier than a visitor's").length, 2);
    assert.match(first({}), / Timed on this run's machine, which may be slower or busier than a visitor's\. /);
    assert.match(first({}, { phone: true }), / which may be slower or busier than a visitor's \(a real phone is mostly slower\)\. /);
  });

  test("it never takes more than its room, with every word as long as can be, and no line is cut in two", () => {
    const what = "x".repeat(200);
    const most: Speed = {
      ...quiet, first: 8_000, elsewhere: true, coming: true,
      moved: { score: 12.345, full: true, list: Array.from({ length: 3 }, () => ({ at: 1_234, what, place, from: [0, 0, 9, 9], to: [12_345, 0, 9, 9], moves: 150 })) },
      pressed: { count: 1_234, slow: 123, some: 123, unsure: 123, full: true, list: Array.from({ length: 3 }, () => ({ ms: 12_345, own: 12_345, key: false, what })) },
    };
    const said = speedWords(most, { ...how, phone: true, refused: () => 1_234, at: () => "12345678px down the page (to the side of the window)" });
    assert.ok(said.length <= MOST_OF_SPEED, `${said.length}:\n${said}`);
    for (const line of said.split("\n")) assert.match(line, /[.:]$/, "no line is cut in two");
    assert.match(under(said, MOVED), /: at least 12\.345 [^\n]*, over the limit of 0\.1/);
    assert.match(under(said, PRESS), /: 123 of 1234 took over 500 ms[^\n]* Others are not judged\. The slowest:\n {2}- 12345 ms after a press of "x{200}"/);
    // Where things are goes before what they are.
    const tight = speedWords({ ...quiet, moved: most.moved, pressed: { ...most.pressed!, unsure: 0, full: false } }, { ...how, at: () => "12345678px down the page (to the side of the window)" });
    assert.match(under(tight, MOVED), /\n {2}- "x{200}", [^\n;]*\.$/);
    assert.match(under(tight, PRESS), /\n {2}- 12345 ms after a press of "x{200}"/);
    // With names as long as they come, what moved most and what answered worst are both told, and where it is.
    const long = "x".repeat(130);
    const usual = speedWords({ ...quiet, moved: { score: 0.3, full: false, list: most.moved!.list.map((one) => ({ ...one, what: long })) }, pressed: { count: 3, slow: 3, some: 0, unsure: 0, full: false, list: most.pressed!.list.map((one) => ({ ...one, what: long })) } }, how);
    assert.ok(usual.length <= MOST_OF_SPEED, usual);
    for (const begins of [MOVED, PRESS]) assert.ok(under(usual, begins).split("\n").length >= 2, usual);
    assert.match(under(usual, MOVED), /; in the window now at /);
  });
});
