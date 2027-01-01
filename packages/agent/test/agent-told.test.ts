// What the agent is told of a page that code measured, whether or not it called `inspect` there (`agent/told.ts`). For
// each, small made-up pages served from this machine, and a scripted model that leaves them.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import type Anthropic from "@anthropic-ai/sdk";
import type { BriefDraft } from "../src/agent/brief.ts";
import { AgentBrowser, MEMBERS } from "../src/agent/browser.ts";
import { type AgentOutcome, runAgent } from "../src/agent/core.ts";
import { type Pictures, picturesOff } from "../src/agent/pictures.ts";
import { Pages } from "../src/agent/pages.ts";
import { type Measured, measureBefore, measuredIn, watch } from "../src/agent/probes.ts";
import { type AgentSection, agentReport, renderAgentReport } from "../src/agent/report.ts";
import { type Speed, speedMeasured, speedOff } from "../src/agent/speed.ts";
import { MOST_OF_A_NOTE, MOST_OF_NOTED, Told } from "../src/agent/told.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Manifest } from "../src/schema.ts";

type Block = Record<string, unknown>;
let ids = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `tt_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
/** A look: it leaves the page as it is, so nothing is measured before it. */
const look = () => use("find", { query: "Pans" });
const wait = (duration: number) => use("wait", { duration });
const go = (url: string) => use("navigate", { url });
const press = (x: number, y: number) => use("left_click", { target: { type: "coordinate", x, y } });
const answer = (status = "could_not_tell", more: Block = {}) => use("update_checklist", { items: [{ id: "c1", status, note: "Looked at the pages.", ...more }] });
const finish = () => use("finish", { summary: "Done." });
/** What was tried of the item, in the views named: an answer that it holds stands on that. */
const tried = (...views: number[]) => use("update_cases", { cases: [...[0, 1, 2].map((at) => ({ rule: "c1", try: `Look ${at + 1} at the pages.`, expect: "It is as asked.", from: "instructions", result: "as_expected", saw: "It is.", view: views[at % views.length] })), { rule: "c1", result: "no_more_needed", saw: "It was looked at throughout." }] });
const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(textsIn) : value && typeof value === "object" ? [...((value as Block).type === "text" ? [String((value as Block).text)] : []), ...textsIn((value as Block).content)] : [];
/** The words of the last message the model was given, in its parts. */
const partsOf = (turn: Turn): string[] => textsIn(turn.messages.at(-1)!.content);
type Line = Block[] | (() => Promise<Block[]>);
/** These calls, once the page has had so long by itself. */
const later = (seconds: number, ...calls: Block[]) => async () => (await new Promise((resolve) => setTimeout(resolve, seconds * 1_000)), calls);
/** So many tokens of a conversation make it a long one (`agent/afresh.ts`). */
const LONG = 72_000;

class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  /** What the model was told, turn by turn. */
  readonly told: string[][] = [];
  constructor(private readonly script: Line[], private readonly brief: Partial<BriefDraft>, private readonly longFrom: number, private readonly last: (first: string) => Block[]) {}
  async task<T>(job: TaskJob<T>): Promise<T> {
    return job.schema.parse({ summary: "Look at the pages", checks: [{ text: "Report any problem.", kind: "report" }], stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [], ...this.brief });
  }
  async session(): Promise<undefined> { throw new Error("no"); }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    this.told.push(partsOf(turn));
    const next = this.script.shift() ?? this.last(JSON.stringify(turn.messages[0]));
    const content = typeof next === "function" ? await next() : next;
    const tokens = this.told.length >= this.longFrom ? LONG : 10_000;
    return { id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: tokens, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}

/** A picture file of this shape, with as many bytes after its end as are asked for: a browser draws it all the same. */
function png(width: number, height: number, more = 0): Buffer {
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
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk("IEND", Buffer.alloc(0)), Buffer.alloc(more)]);
}

/** What the page's password field holds, in words the page shows as well. */
const KEPT = "Quartz-Lantern-7741-Meadow";
const html = (body: string) => `<!doctype html><html><head><title>Made up</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px/1.4 Arial,sans-serif;color:#111}h1,h2,p{margin:0}</style></head><body><h1 style="height:40px;font-size:20px">Pans</h1>${body}</body></html>`;
/** Every picture here is 400 by 200: drawn as high as it is wide it is squeezed. */
const squeezed = (file: string, name = "A pan") => `<img src="${file}" alt="${name}" style="width:200px;height:200px">`;
const LOGO = squeezed("/logo.png", "The maker");
/** A script that keeps the page busy for so long. */
const busy = (ms: number) => `{ const from = performance.now(); while (performance.now() - from < ${ms}); }`;
const RESTLESS = `<script>let odd = false; setTimeout(() => setInterval(() => history.replaceState({}, "", (odd = !odd) ? "/restless/odd" : "/restless/even"), 4), 1_000)</script>`;
/** An address that would be cut in the middle of `KEPT` where it was cut before secrets are taken out. */
const pad = (most: number) => "p".repeat(most - KEPT.length / 2);

const PAGES: Record<string, string> = {
  "/off": html(`<section><h2>Offers</h2>${squeezed("/wide.png?a", "A squeezed pan")}${squeezed("/wide.png?b", "Another")}<img src="/heavy.png" alt="A heavy pan" width="200" height="100"><img src="/wide.png?c" width="200" height="100"></section>`),
  "/well": html(`<section><h2>Offers</h2><img src="/wide.png?w" alt="A pan" width="200" height="100"><p>Words.</p></section>`),
  "/plain": html(`<p>Words alone.</p>`),
  "/logo/one": html(LOGO),
  "/logo/two": html(`${LOGO}${LOGO}${squeezed("/wide.png?two", "A second pan")}`),
  "/logo/three": html(`${LOGO}`),
  "/many": html(`<section><h2>${"Offers of every kind for the kitchen ".repeat(3)}</h2>${Array.from({ length: 40 }, (_, one) => `<img src="/heavy.png?${"long-".repeat(30)}${one}" ${one % 2 ? "" : `alt="${"A pan with a long name ".repeat(6)}${one}"`} style="width:60px;height:60px">`).join("")}</section>`),
  // Words and addresses are cut at 80 characters, and at 40 where there is little room.
  "/secret": html(`<label>Password <input type="password" value="${KEPT}"></label><section><h2>${KEPT}</h2>${squeezed(`/wide.png?q=${KEPT}`, KEPT)}${squeezed(`/wide.png?${pad(68)}${KEPT}`, `${pad(60)}${KEPT}`)}<img src="/heavy.png?${pad(28)}${KEPT}" alt="${pad(35)}${KEPT}" width="200" height="100"></section>`),
  // Filled in by the page itself only once the step before it is over.
  "/secret/later": html(`<label>Password <input type="password" id="field"></label>${squeezed(`/wide.png?q=${KEPT}`, KEPT)}<script>setTimeout(() => { document.getElementById("field").value = "${KEPT}"; }, 2500)</script>`),
  "/broken": html(`<p>Words.</p><img src="/missing.png" alt="A pan that is gone" width="200" height="100">`),
  // Written into the page and with no name: each is known only by what the page says around it.
  "/nameless": html(Array.from({ length: 120 }, (_, one) => `<section><h2>Shelf ${one}</h2><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="60" height="60"></section>`).join("")),
  // From a second after it was opened it changes its own address all the time: also while it is measured.
  "/restless": html(`${LOGO}${RESTLESS}`),
  "/restless/well": html(`<img src="/wide.png?w" alt="A pan" width="200" height="100">${RESTLESS}`),
  // One that is asked for only once it is scrolled near, which it never is.
  "/lazy": html(`<p>Words.</p><div style="height:9000px"></div><img src="/wide.png?lazy" loading="lazy" alt="Far down" width="200" height="100">`),
  // Busy for three seconds once it has been open for two and a half: nothing is read from it meanwhile.
  "/stuck": html(`${LOGO}<script>setTimeout(() => ${busy(3_000)}, 2_500)</script>`),
  "/moves": html(`<div id="top"></div><section style="height:500px;background:#eee"><h2>Below</h2></section><script>setTimeout(() => { document.getElementById("top").style.height = "300px"; }, 300)</script>`),
  "/moves/little": html(`<div id="top"></div><section style="height:500px;background:#eee"><h2>Below</h2></section><script>setTimeout(() => { document.getElementById("top").style.height = "20px"; }, 300)</script>`),
  // It has moved, and a picture is still on its way: nothing is held against the limit yet.
  "/moves/loading": html(`<div id="top"></div><section style="height:500px;background:#eee"><h2>Below</h2></section><img src="/wide.png?after=never" alt="A pan" width="200" height="100"><script>setTimeout(() => { document.getElementById("top").style.height = "300px"; }, 300)</script>`),
  "/answers": html(`<section><h2>Basket</h2><button id="slow" style="width:200px;height:40px">Add</button><button id="quick" style="width:200px;height:40px">Look</button></section><script>
    document.getElementById("slow").onclick = (event) => { ${busy(700)} event.target.style.color = "red"; }; document.getElementById("quick").onclick = (event) => { event.target.style.color = "red"; };</script>`),
  // Moves on by its own script, without asking the website for a page.
  "/changes": html(`<button style="width:200px;height:40px" onclick="history.pushState({}, '', '/changes/second'); document.querySelector('main').innerHTML = document.querySelector('template').innerHTML">Second</button><main>${squeezed("/wide.png?first", "On the first")}</main><template>${squeezed("/wide.png?second", "On the second")}</template>`),
};

let site: Server;
let origin = "";
before(async () => {
  site = createServer((request, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://site.test");
    if (searchParams.get("after") === "never") return;
    const send = (type: string, body: string | Buffer, status = 200) => void response.writeHead(status, { "content-type": type }).end(body);
    if (PAGES[pathname] !== undefined) return send("text/html; charset=utf-8", PAGES[pathname]);
    if (pathname === "/cut-off") return void request.socket.destroy();
    if (pathname === "/heavy.png") return send("image/png", png(1200, 600, 700_000));
    if (pathname === "/wide.png" || pathname === "/logo.png") return send("image/png", png(400, 200));
    return send("text/html", "Not found", 404);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
});
after(async () => { site.closeAllConnections(); await new Promise<void>((resolve) => site.close(() => resolve())); });

/** A test of these steps, a turn each. `told[n]`: what the agent was told once its nth turn was over, and at 0 what it began with. */
async function played(
  startPath: string,
  script: Line[],
  { brief = {}, longFrom = Infinity, last = () => [answer(), finish()], browsers = 1 }: { brief?: Partial<BriefDraft>; longFrom?: number; last?: (first: string) => Block[]; browsers?: number } = {},
): Promise<{ told: string[][]; outcome: AgentOutcome; section: AgentSection; report: string }> {
  const driver = new Scripted(script, brief, longFrom, last);
  const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath });
  const [budget, outDir] = [new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), await mkdtemp(path.join(tmpdir(), "agent-told-"))];
  const outcome = await runAgent({ instructions: "Report any problem.", manifest, budget, outDir, driver, browsers });
  assert.equal(outcome.stopped, undefined);
  const report = agentReport(outcome, { ticketKey: "T", pullRequest: { repo: "r/r", number: 1, title: "t", body: "", headSha: "0".repeat(40), headRef: "h", baseRef: "b", files: [] }, manifest, model: "scripted", budget, outDir });
  return { told: driver.told, outcome, section: report.agent, report: renderAgentReport(report) };
}
const BEGINS = "[Measured by code on ";
/** The notes among what the agent was told after a turn. */
const notesIn = (told: readonly string[] | undefined): string[] => (told ?? []).filter((part) => part.startsWith(BEGINS));
/** How many of them there were after each turn, up to the last that had any. */
const counts = (told: readonly string[][]): number[] => told.map((parts) => notesIn(parts).length).join(" ").replace(/(?: ?0)+$/, "").split(" ").filter(Boolean).map(Number);
const nothingKept = (all: string) => { for (let from = 0; from + 6 <= KEPT.length; from++) assert.equal(all.includes(KEPT.slice(from, from + 6)), false, KEPT.slice(from, from + 6)); };

describe("what the agent is told of a page it leaves without calling inspect", () => {
  test("what is off there is told once, at the end of the turn that left it: a line a kind, with how many and one of them", async () => {
    const { told } = await played("/off", [[go("/well"), wait(0.3)], [go("/off"), wait(0.3)], [go("/well"), wait(0.3)]]);
    assert.deepEqual(counts(told), [0, 1]);
    assert.equal(notesIn(told[1])[0], [
      `[Measured by code on "/off", before a step of yours. These are places to look at, not conclusions: a finding of one can name a view you had of that page.`,
      `- 2 pictures out of their own shape, such as "img 'A squeezed pan' in 'Offers'" ("/wide.png?a"), drawn at 200×200px where its own shape would be 200×100px.`,
      `- 1 picture with far more bytes than its size needs: "img 'A heavy pan' in 'Offers'" ("/heavy.png"), 702 kB at 200×100px.`,
      `- 1 picture with no description: "img in 'Offers'" ("/wide.png?c").]`,
    ].join("\n"));
  });

  test("what inspect told is not told again, and what came after it is", async () => {
    const { told } = await played("/off", [[use("inspect")], [go("/well"), wait(0.3)]]);
    assert.deepEqual(counts(told), []);
    // Called in the very turn that leaves the page, it tells all of it with its own answer.
    assert.deepEqual(counts((await played("/off", [[use("inspect"), go("/well")], [wait(0.3)]])).told), []);
    const second = await played("/changes", [[use("inspect")], [press(100, 60)], later(0.3, go("/well"))]);
    assert.deepEqual(counts(second.told), [0, 0, 0, 1]);
    assert.match(notesIn(second.told[3])[0]!, /^\[Measured by code on "\/changes\/second", before a step of yours\..*\n- 1 picture out of its own shape: "img 'On the second'" \("\/wide\.png\?second"\), drawn at 200×200px where its own shape would be 200×100px\.\]$/);
  });

  test("where nothing is off no word is added", async () => {
    const { told } = await played("/well", [[go("/plain"), wait(0.3)], [go("/moves/little"), wait(3)], [go("/well")]]);
    assert.deepEqual(counts(told), []);
    assert.doesNotMatch(told.flat().join("\n"), /Measured by code on|code has found/i);
  });

  test("a picture that is on every page is told of once, and what is new beside it is told without it", async () => {
    const { told } = await played("/logo/one", [[go("/logo/two")], later(0.3, go("/logo/three")), later(0.3, go("/well"))]);
    assert.deepEqual(counts(told), [0, 1, 1]);
    assert.match(notesIn(told[1])[0]!, /on "\/logo\/one".*\n- 1 picture out of its own shape: "img 'The maker'"/);
    assert.match(notesIn(told[2])[0]!, /on "\/logo\/two".*\n- 1 picture out of its own shape: "img 'A second pan'"[^\n]*$/);
  });

  test("each page left in one turn is told of by its own name", async () => {
    const { told } = await played("/off", [[go("/logo/one"), wait(0.3), go("/well")]]);
    assert.deepEqual(notesIn(told[1]).map((note) => /on "([^"]+)"/.exec(note)![1]), ["/off", "/logo/one"]);
  });

  test("on more than one device the note says which", async () => {
    const both = { devices: [{ kind: "desktop" as const, width: null, height: null, model: null }, { kind: "phone" as const, width: null, height: null, model: null }] };
    const { told } = await played("/logo/one", [[use("fresh_session", { reason: "The phone.", device: "d2" })], [go("/off")], later(0.3, go("/well"))], { brief: both });
    assert.deepEqual(told.flatMap(notesIn).map((note) => /^\[Measured by code on ([^,]+),/.exec(note)![1]), ['"/logo/one" on d1', '"/off" on d2']);
  });

  test("what moved on one device is told again on another, where it moves by itself as well", async () => {
    const both = { devices: [{ kind: "desktop" as const, width: null, height: null, model: null }, { kind: "phone" as const, width: null, height: null, model: null }] };
    const { told, section } = await played("/moves", [later(1.5, use("fresh_session", { reason: "The phone.", device: "d2" })), later(1.5, go("/well")), [wait(0.3)]], { brief: both });
    assert.deepEqual(told.flatMap(notesIn).map((note) => /^\[Measured by code on ([^,]+),[^]*\n- (Moved by itself)/.exec(note)!.slice(1)), [['"/moves" on d1', "Moved by itself"], ['"/moves" on d2', "Moved by itself"]]);
    assert.deepEqual(section.pages!.map(({ movement }) => movement), [1, 1]);
  });

  test("of many pictures that only their place tells apart no more than fifty are named, and the note says that there are more", async () => {
    const { told } = await played("/nameless", [[go("/well")]]);
    assert.match(notesIn(told[1])[0]!, /\n- at least 50 pictures with no description, such as "img in 'Shelf 0'"\.\]$/);
  });

  test("a page that goes on to another address while it is measured is not told of, and does not count as measured", async () => {
    for (const page of ["/restless", "/restless/well"]) {
      const { told, section } = await played(page, [later(1.5, go("/plain")), [wait(0.3)]]);
      assert.deepEqual(counts(told), []);
      assert.deepEqual(section.pages!.map(({ opened, pictures }) => [opened, pictures]), [[4, 1]], "the last page alone");
    }
  });

  test("nothing is measured while the window is on another website", async () => {
    // As the second turn begins, the window is taken to be on another website until its step is taken.
    const { onSite, run } = AgentBrowser.prototype;
    let away = false;
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      return away && given.length === 0 ? false : onSite.apply(this, given);
    };
    AgentBrowser.prototype.run = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["run"]>) {
      away = false;
      return run.apply(this, given);
    };
    try {
      const { told, section } = await played("/off", [async () => ((away = true), [go("/well")]), [wait(0.3)]]);
      assert.deepEqual(counts(told), []);
      assert.equal(section.pages![0]!.pictures, 1, "the second page alone");
    } finally {
      Object.assign(AgentBrowser.prototype, { onSite, run });
    }
  });

  test("a note stays within its room, however many pictures are off and however long their names are, and says how many it leaves out", async () => {
    const { told } = await played("/many", [[go("/well")]]);
    const [note, ...others] = notesIn(told[1]);
    assert.deepEqual(others, []);
    assert.ok(note!.length <= MOST_OF_A_NOTE && note!.length > 500, `${note!.length}: ${note}`);
    assert.match(note!, /\n- 40 pictures out of their own shape, such as "img 'A pan with/);
    for (const line of note!.split("\n").slice(1, -1)) assert.match(line, /\.$/);
    assert.match(note!, /(?:\n- and \d+ more: inspect lists them there\.|")\]$|\.\]$/);
  });

  test("what a password field holds is in no name and no address of a note, nor is the half of it that is left where a text is cut", async () => {
    for (const page of ["/secret", "/secret/later"]) {
      const { told } = await played(page, [[look()], later(page === "/secret" ? 0 : 3, go("/well")), [wait(0.3)]], { longFrom: 2 });
      assert.match(notesIn(told[2]).join("\n"), / "img '\[not shown\]'.*\("\/wide\.png\?q=\[not shown\]"\)/, page);
      assert.match(told[3]!.join("\n"), /\nWhat code has found so far on pages of this website/, page);
      nothingKept(told.flat().join("\n"));
    }
  });

  test("what moved by itself is told where it is over the limit, and not while it cannot be judged", async () => {
    const moves = await played("/moves", [later(1.5, go("/well"))]);
    assert.match(notesIn(moves.told[1])[0]!, /\n- Moved by itself \(CLS\) by 0\.\d{3}, over the limit of 0\.1; what moved most: "section 'Below' in 'Below'"\.\]$/);
    assert.deepEqual(counts((await played("/moves/loading", [later(1.5, go("/well")), [wait(0.3)]])).told), []);
  });

  test("a press that the page was slow to answer is told of after it, once, and another is told of again", async () => {
    const { told } = await played("/answers", [[wait(0.3)], [press(100, 80), wait(0.5)], [press(300, 80), wait(0.5)], [press(100, 80), wait(0.5)], [go("/well")]]);
    const notes = told.flatMap(notesIn);
    assert.equal(notes.length, 2, notes.join("\n"));
    for (const note of notes) assert.match(note, /^\[Measured by code on "\/answers".*\n- 1 press or key took over 500 ms by the page's own work \(on this run's machine\): \d{3,4} ms after a press of "button 'Add' in 'Basket'"\.\]$/);
  });
});

describe("how long measuring may take before a step", () => {
  test("a page that does not answer in time is not told of, and the step goes on", async () => {
    const { told, outcome } = await played("/stuck", [later(2.7, go("/well")), [go("/logo/two")]]);
    assert.deepEqual(counts(told), []);
    assert.deepEqual(outcome.steps.filter(({ tool }) => tool === "navigate").map(({ ok }) => ok).slice(-2), [true, true]);
  });

  /** A page in a session of its own, and how often it was measured. */
  async function opened(page: string, work: (session: Parameters<typeof measureBefore>[0], watched: ReturnType<typeof watch>, looks: () => number, slower: (ms: number) => void) => Promise<void>): Promise<void> {
    const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only" });
    const { session, browser } = await openSession({ scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] }, manifest, outDir: await mkdtemp(path.join(tmpdir(), "agent-told-")), ...manifestPolicy(manifest) });
    const watched = watch(session);
    let [looks, late] = [0, 0];
    const ask = session.context.newCDPSession.bind(session.context);
    session.context.newCDPSession = async (of) => {
      looks += 1;
      await new Promise((resolve) => setTimeout(resolve, late));
      return ask(of);
    };
    try {
      await session.page.goto(`${origin}${page}`);
      await work(session, watched, () => looks, (ms) => void (late = ms));
    } finally {
      watched.stop();
      await browser.close();
    }
  }

  test("a page that took long is not measured again until it is opened anew, and one that did not is measured before each step", async () => {
    await opened("/logo/one", async (session, watched, looks, slower) => {
      for (let step = 0; step < 3; step++) assert.ok(await measureBefore(session, watched));
      assert.equal(looks(), 3);
      slower(400);
      assert.ok(await measureBefore(session, watched), "what it found is told all the same");
      for (let step = 0; step < 3; step++) assert.equal(await measureBefore(session, watched), undefined);
      assert.equal(looks(), 4);
      slower(0);
      await session.page.reload();
      assert.ok(await measureBefore(session, watched));
      assert.equal(looks(), 5);
    });
  });

  test("a page that took long is still weighed before a step for the pictures that were not weighed there", async () => {
    await opened("/off", async (session, watched, looks, slower) => {
      slower(400);
      await measureBefore(session, watched);
      await measureBefore(session, watched);
      assert.equal(looks(), 1, "its heavy picture was weighed already");
      await session.page.evaluate(() => new Promise((resolve) => { const more = new Image(200, 100); more.onload = resolve; more.src = "/heavy.png?more"; document.body.append(more); }));
      for (let waited = 0; watched.pictures.size < 5 && waited < 40; waited++) await session.page.waitForTimeout(50);
      for (let step = 0; step < 3; step++) assert.equal(await measureBefore(session, watched), undefined);
      assert.equal(looks(), 2);
      assert.deepEqual([...watched.heavy.keys()].map((address) => new URL(address).search).sort(), ["", "?more"]);
    });
  });
});

describe("the words of a note", () => {
  const scrub = (words: string, most: number) => `"${words.slice(0, most)}"`;
  const place = { top: 0, left: 0, width: 200, height: 100 };
  const none = { judged: 0, off: 0, list: [], left: {} };
  const found = (more: Partial<Pictures>): string[] =>
    picturesOff({ count: 1, whole: true, shape: none, weight: none, description: none, took: { slow: 0, list: [], unknown: 0 }, page: "1 /", large: [], ...more } satisfies Pictures, { scrub, named: scrub }).map((one) => one.line(one.ids, 80));
  const of = (what: string, address = `https://site.test/${what}.png`) => ({ what, address, place });

  test("each kind of picture is told with how many there are, and with the worst of those that are named", () => {
    const askew = (what: string, high: number) => ({ ...of(what), drawn: [200, 100] as [number, number], high });
    assert.deepEqual(found({ shape: { ...none, off: 7, list: [askew("a", 120), askew("b", 400)], ids: ["a", "b", "c", "d", "e", "f", "g"].map((what) => `https://site.test/${what}.png`) } }), ['7 pictures out of their own shape, such as "b" ("https://site.test/b.png"), drawn at 200×100px where its own shape would be 200×400px.']);
    assert.deepEqual(found({ weight: { ...none, off: 2, list: [{ ...of("a"), drawn: [200, 100], bytes: 1_900_400, mayMove: true }], ids: ["https://site.test/a.png", "https://site.test/b.png"] } }), ['2 pictures with far more bytes than their size needs, the heaviest "a" ("https://site.test/a.png"), 1,900 kB at 200×100px (it may move, which takes more).']);
    assert.deepEqual(found({ description: { ...none, off: 1, list: [{ ...of("a", ""), byFile: true }], ids: ["a"] } }), ['1 picture with no description: "a", described by a file\'s name alone.']);
    assert.deepEqual(found({ took: { slow: 2, unknown: 0, list: [{ ...of("a"), seconds: 4.1 }], ids: ["https://site.test/a.png", "https://site.test/b.png"] } }), ['2 pictures that took over 2.5 s to come (on this run\'s line), the slowest "a" ("https://site.test/a.png"), 4.1 s.']);
    assert.deepEqual(found({ late: { ...of("a"), seconds: 3.4, asked: 2 } }), ['The largest picture came late: "a" ("https://site.test/a.png"), asked for after 2.0 s and drawn at 3.4 s (this means nothing where slides change by themselves).']);
    assert.deepEqual(picturesOff(undefined, { scrub, named: scrub }), []);
  });

  test("movement and presses are judged as inspect judges them", () => {
    const quiet: Speed = { now: 4_000, opened: 1, address: "https://site.test/", loaded: 300, coming: false, elsewhere: false, moved: { score: 0.3, full: false, list: [] } };
    const told = (more: Partial<Speed>, refused = 0) => speedOff({ ...quiet, ...more }, { scrub, refused: () => refused, device: "d1" }).map((one) => one.line(one.ids, 80));
    assert.deepEqual(told({}), ["Moved by itself (CLS) by 0.300, over the limit of 0.1."]);
    assert.deepEqual(told({ elsewhere: true }, 2), ["Moved by itself (CLS) by 0.300, over the limit of 0.1 (its address has changed since, without a new load). This run refused 2 of its requests, which may have changed that."]);
    // At the limit, still loading, and with a first step that came before it had loaded.
    for (const more of [{ moved: { score: 0.1004, full: false, list: [] } }, { coming: true }, { loaded: 0 }, { first: 200 }]) assert.deepEqual(told(more), []);
    const pressed = { count: 9, slow: 2, some: 1, unsure: 1, full: false, list: [{ ms: 900, own: 800, key: true, what: "input" }, { ms: 700, own: 600, key: false, what: "" }], ids: [5_000, 3_000] };
    assert.deepEqual(told({ first: 3_000, moved: undefined, pressed }), ['2 presses or keys took over 500 ms by the page\'s own work (on this run\'s machine), the slowest 900 ms after a key in "input".']);
    assert.deepEqual(speedOff({ now: "soon" }, { scrub, refused: () => 0, device: "d1" }), []);
    // The same says whether it was judged at all, for the count of pages.
    const counted = (more: Partial<Speed>) => speedMeasured({ ...quiet, ...more }).movement;
    assert.deepEqual([counted({}), counted({ moved: { score: 0, full: false, list: [] } })], [true, true]);
    for (const more of [{ coming: true }, { first: 200 }, { elsewhere: true }, { moved: undefined }, { now: 2_000, moved: { score: 0, full: false, list: [] } }, { moved: { score: 0, full: true, list: [] } }]) assert.equal(counted(more), false, JSON.stringify(more));
  });

  test("what is known of a picture or a page is short, whatever the page calls it", () => {
    const long = "https://site.test/".padEnd(2_000, "x");
    const pictures = picturesOff({ count: 1, whole: true, shape: none, weight: none, description: { ...none, off: 1, list: [{ ...of("w".repeat(4_000), ""), byFile: false }], ids: ["w".repeat(4_000)] }, took: { slow: 1, unknown: 0, list: [], ids: [long] }, page: "1 /", large: [] } satisfies Pictures, { scrub, named: scrub });
    const speed = speedOff({ now: 4_000, opened: 1, address: long.repeat(20), loaded: 300, coming: false, elsewhere: false, moved: { score: 0.3, full: false, list: [] } }, { scrub, refused: () => 0, device: "d1" });
    for (const { kind, ids } of [...pictures, ...speed]) assert.ok(ids.length === 1 && ids[0]!.length < 40, `${kind}: ${ids[0]!.length}`);
    // The one that is named is found again by it.
    assert.match(pictures[0]!.line(pictures[0]!.ids, 20), /^1 picture with no description: "w{20}"\.$/);
  });

  test("what there was no room for as a conversation began anew was told to nobody, and is told when it is met again", () => {
    const told = new Told();
    const found = (name: string, words = "w".repeat(600)) => told.found({ page: () => `"/${name}"`, off: [{ kind: "shape", ids: [name], line: () => `1 picture of ${name} ${words}.` }], inspected: false });
    ["first", "second", "third"].forEach((name) => found(name));
    told.news(false, 7);
    assert.doesNotMatch(told.again((words) => words).join("\n"), /of first/);
    assert.deepEqual(["first", "second", "third"].map((name) => told.wasTold(`shape ${name}`, 8)), [false, true, true]);
    ["first", "second"].forEach((name) => found(name));
    assert.deepEqual(told.news(true, 8).map((note) => /picture of (\w+)/.exec(note)![1]), ["first"]);
    // What was told in a turn before stays told, whether or not there is room for it again.
    found("fourth");
    found("fifth");
    told.news(false, 9);
    told.again((words) => words);
    assert.equal(told.wasTold("shape second", 10), true);
  });

  test("what there is no room for is counted and stays untold, and all that was told is told again within its own room, the latest first to be kept", () => {
    const told = new Told();
    const long = (kind: string): { kind: string; ids: string[]; line: (news: readonly string[], most: number) => string } => ({ kind, ids: ["one", "two"], line: (news, most) => `${news.length} ${kind} ${"w".repeat(most * 3)}.` });
    const page = (name: string) => () => `"${name}"`;
    told.found({ page: page("/first"), off: ["a", "b", "c", "d", "e", "f"].map(long), inspected: false });
    const [first] = told.news(true);
    assert.ok(first!.length <= MOST_OF_A_NOTE, `${first!.length}`);
    assert.match(first!, /\n- and \d+ more: inspect lists them there\.\]$/);
    const given = first!.split("\n").length - 2;
    assert.match(first!, new RegExp(`- and ${(6 - given) * 2} more`));
    told.found({ page: page("/first/again"), off: [long("a"), long("f")], inspected: false });
    const [then] = told.news(true);
    assert.match(then!, /^\[Measured by code on "\/first\/again"[^\n]*\n- 2 f w+\.\]$/);
    for (let one = 0; one < 9; one++) {
      told.found({ page: page(`/page/${one}`), off: [long(`kind ${one}`)], inspected: false });
      told.news(true);
    }
    const again = told.again((words) => words.replaceAll("w", "v")).join("\n");
    assert.ok(again.length <= MOST_OF_NOTED && again.length > MOST_OF_NOTED / 2, `${again.length}`);
    assert.match(again, /On "\/page\/8":\n- 2 kind 8 v+\.$/);
    assert.match(again, /^What code has found so far[^\n]*\n\(Before these \d+ more, which there is no room for\.\)\nOn "\/page\/\d":/);
    assert.doesNotMatch(again, /w{5}|first/);
  });
});

describe("a conversation that begins anew", () => {
  test("what was noted so far is in its first message, with what was found in the turn before it, and is not told again", async () => {
    const { told } = await played("/off", [[look()], [go("/logo/one")], later(0.3, go("/well"), use("update_cases", { cases: [], notes: "Go on." })), [go("/logo/three")], later(0.3, go("/well"))], { longFrom: 2 });
    assert.equal(notesIn(told[2]).length, 1);
    assert.match(told[2]!.at(-1)!, /it starts afresh after your next reply/);
    const began = told[3]!.join("\n");
    assert.match(began, /^This test is under way\. /m);
    assert.match(began, /\n\nWhat code has found so far on pages of this website\. Places to look at, not conclusions:\nOn "\/off":\n- 2 pictures out of their own shape[^\n]*\n[^\n]*\n- 1 picture with no description[^\n]*\nOn "\/logo\/one":\n- 1 picture out of its own shape: "img 'The maker'"[^\n]*\n\n/);
    assert.deepEqual(told.slice(3).flatMap(notesIn), []);
  });

  test("what inspect found in the turn before it was shown to nobody, and is told there", async () => {
    const { told } = await played("/logo/one", [[look()], [look()], [use("inspect")]], { longFrom: 2 });
    assert.match(told[3]!.join("\n"), /\nOn "\/logo\/one":\n- 1 picture out of its own shape: "img 'The maker'"/);
  });
});

describe("on how many pages code measured what an answer may rest on", () => {
  const device = (kind: "desktop" | "phone") => ({ kind, width: null, height: null, model: null });
  const both = { devices: [device("desktop"), device("phone")] };
  const line = (report: string): string => report.split("\n").find((one) => one.startsWith("| c1 |"))!;

  test("the pages are counted for each device, and not one that was not measured, or where something was found and never told", async () => {
    const { section, report, told } = await played("/well", [
      // Watched for long enough to be held against the limit of what moves, as no other page here is.
      later(2.7, go("/off#offers")), later(0.3, go("/answers")), [press(100, 80), wait(0.5)],
      [use("fresh_session", { reason: "The phone.", device: "d2" })],
      later(0.3, go("/logo/one")), [tried(1, 7), answer("holds", { views: [1, 7], measured: ["pictures", "presses"] }), finish()],
      // Finish waited once, as the test was short. What this turn finds on the page it leaves comes with no reply after it, and the page it ends on is measured by nothing.
      later(0.3, go("/plain"), finish()),
    ], { brief: both });
    assert.match(told.at(-1)!.join("\n"), /Not finished\./);
    assert.equal(told.flat().join("\n").includes("The maker"), false);
    assert.deepEqual(section.pages, [
      { device: "d1", opened: 3, pictures: 3, movement: 1, presses: 1 },
      { device: "d2", opened: 3, pictures: 1, movement: 0, presses: 0 },
    ]);
    assert.deepEqual(section.checks[0]!.measured, ["pictures", "presses"]);
    assert.match(line(report), / Pictures measured on 3 of the 3 pages opened on desktop, and on 1 of 3 on phone\. Presses timed on 1 of the 3 pages opened on desktop, and on 0 of 3 on phone\. \|$/);
    assert.doesNotMatch(JSON.stringify([section.pages, section.checks[0]!.measured]), /\/|well|logo/);
  });

  test("what inspect measures counts as well, and with one device none is named", async () => {
    const { section, report } = await played("/off", [[use("inspect")], [tried(1), answer("holds", { measured: ["pictures"] }), finish()]]);
    assert.deepEqual(section.pages, [{ device: "d1", opened: 1, pictures: 1, movement: 0, presses: 0 }]);
    assert.match(line(report), / Pictures measured on 1 of the 1 page opened\. \|$/);
    // Called in the last reply of all, it told nobody of what is off there.
    assert.equal((await played("/off", [[tried(1), answer()], [use("inspect"), finish()]])).section.pages![0]!.pictures, 0);
  });

  test("a page whose pictures are still on their way, or are only asked for once they are near, does not count as measured for them", async () => {
    for (const page of ["/moves/loading", "/lazy"]) assert.equal((await played(page, [[go("/plain")]])).section.pages![0]!.pictures, 0, page);
  });

  test("a page with a picture that did not load counts as measured for its pictures only where inspect told of it", async () => {
    assert.equal((await played("/broken", [later(0.3, go("/plain")), [wait(0.3)]])).section.pages![0]!.pictures, 1, "the second page alone");
    const { told, section } = await played("/broken", [later(0.3, use("inspect")), [go("/plain")], [wait(0.3)]]);
    assert.match(told[1]!.join("\n"), /A pan that is gone/);
    assert.equal(section.pages![0]!.pictures, 2);
  });

  test("the pictures of a page count as measured only where every one of them was looked at", () => {
    const pictured = (whole: boolean) => ({ count: 1, whole, shape: { judged: 0, off: 0, list: [], left: {} }, weight: { judged: 0, off: 0, list: [], left: {} }, description: { judged: 0, off: 0, list: [], left: {} }, took: { slow: 0, list: [], unknown: 0 }, page: "1 /", large: [] }) satisfies Pictures;
    const page = (whole: boolean) => ({ pictures: [], backgrounds: [], lazy: 0, pictured: pictured(whole), timed: undefined }) as unknown as Measured;
    assert.deepEqual([true, false].map((whole) => measuredIn(page(whole), false).pictures), [true, false]);
    const background = { ...page(true), backgrounds: [{ what: "div", address: "/gone.png", place: { top: 0, left: 0, width: 9, height: 9 } }] };
    assert.deepEqual([false, true].map((inspected) => measuredIn(background, inspected).pictures), [false, true]);
  });

  test("the browser's own page, where an address did not open, is no page of the website", async () => {
    const { section } = await played("/well", [later(0.3, go("/cut-off")), [wait(0.3)], [go("/plain")]]);
    assert.deepEqual(section.pages, [{ device: "d1", opened: 2, pictures: 1, movement: 0, presses: 0 }]);
  });

  test("a press counts for the page it was made on, where the page changes its address without a new load", async () => {
    const { section } = await played("/changes", [later(2.7, press(100, 60)), later(0.3, go("/plain"))]);
    assert.deepEqual(section.pages, [{ device: "d1", opened: 3, pictures: 2, movement: 1, presses: 1 }]);
  });

  test("of what an answer is said to rest on only the three are kept, and nothing else in it fails the call", async () => {
    const kept = async (...answers: [status: string, more: Block][]) => {
      const { outcome, told, report } = await played("/plain", [answers.map(([status, more]) => answer(status, more))], { last: () => [finish()] });
      assert.match(told[1]!.join("\n"), /Recorded\./);
      assert.doesNotMatch(told[1]!.join("\n"), /Invalid input/);
      return { measured: outcome.checks[0]!.measured, line: line(report) };
    };
    assert.deepEqual((await kept(["holds", { measured: ["presses", "colour", 3, null, "pictures", "presses"] }])).measured, ["pictures", "presses"]);
    for (const measured of ["pictures", null, { pictures: true }, ["Pictures"], []]) assert.equal((await kept(["holds", { measured }])).measured, undefined, JSON.stringify(measured));
    // The same answer given again keeps it where it says nothing of it. Another one is of what it is given with.
    assert.deepEqual((await kept(["holds", { measured: ["movement"] }], ["holds", {}])).measured, ["movement"]);
    assert.equal((await kept(["holds", { measured: ["movement"] }], ["holds", { measured: [] }])).measured, undefined);
    const other = await kept(["holds", { measured: ["movement"] }], ["could_not_tell", {}]);
    assert.equal(other.measured, undefined);
    // It is said of an answer that holds alone.
    assert.doesNotMatch((await kept(["could_not_tell", { measured: ["pictures"] }])).line, /measured on/);
  });

  test("a test that several browsers share says neither", async () => {
    /** A call as the part that is asked makes it: of the item it was given. */
    const ofItsOwn = (first: string, call: Block): Block => (first.includes("- c2 [") ? JSON.parse(JSON.stringify(call).replaceAll('"c1"', '"c2"')) : call);
    // Each item is asked for on one device, so that the answer of one part is the answer of the test.
    const checks = both.devices.map(({ kind }, at) => ({ text: `The pans are there on the ${kind}.`, kind: "verify", devices: [{ position: at + 1, kind }], cookies: [] }));
    const { outcome, section, report } = await played("/well", [], { brief: { ...both, checks } as unknown as Partial<BriefDraft>, browsers: 2, last: (first) => [tried(1), answer("holds", { measured: ["pictures"] }), finish()].map((call) => ofItsOwn(first, call)) });
    assert.equal(outcome.browsers, 2);
    assert.equal(section.checks[0]!.status, "holds");
    assert.equal("pages" in section, false);
    assert.equal("measured" in section.checks[0]!, false);
    assert.doesNotMatch(report, /measured on/);
  });

  test("what the agent was told of counts as told only once it replied after that, as it does not where the test was cut off there", () => {
    const told = new Told();
    told.found({ page: () => '"/off"', off: [{ kind: "shape", ids: ["/wide.png"], line: () => "1 picture out of its own shape" }], inspected: false });
    assert.equal(told.news(true, 3).length, 1);
    assert.deepEqual([3, 4].map((replies) => told.wasTold("shape /wide.png", replies)), [false, true]);
    assert.equal(told.wasTold("shape /other.png", 4), false);
  });

  test("a press is of the page the window was on as it was made, and of none where that is not known", () => {
    const pages = new Pages();
    const look = (path: string, document: string, presses: number, elsewhere: boolean): number => {
      pages.looked("d1", `https://site.test${path}`, document, { pictures: false, movement: false, presses, elsewhere }, []);
      return pages.counts(() => true)[0]!.presses;
    };
    // Pressed on the first page, which took the window to the second without a new load. Then pressed on the second as well.
    assert.deepEqual([look("/one", "1", 1, false), look("/two", "1", 1, true), look("/two", "1", 2, true)], [1, 1, 2]);
    // Opened anew, and at another address by the first look at it.
    assert.equal(look("/three", "2", 1, true), 2);
  });

  test("past as many addresses as are kept the count is left out, of that device alone", () => {
    const pages = new Pages();
    for (let one = 0; one < 500; one++) pages.on("d1", `https://site.test/p?${one}#part`);
    pages.on("d1", "https://site.test/p?7#another");
    pages.on("d2", "https://site.test/");
    const counts = () => pages.counts(() => true).map(({ device, opened }) => [device, opened]);
    assert.deepEqual(counts(), [["d1", 500], ["d2", 1]]);
    pages.on("d1", "https://site.test/one-more");
    assert.deepEqual(counts(), [["d2", 1]]);
  });
});
