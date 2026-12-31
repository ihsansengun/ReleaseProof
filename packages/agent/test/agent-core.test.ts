// The agent core with a scripted model: what code holds whatever a model says. One real browser, one made-up site
// served by the benchmark's server, and a driver that answers from a script.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { chromium } from "playwright";
import type { Site } from "../bench/contract.ts";
import { configOf } from "../bench/run.ts";
import { measure } from "../bench/measure.ts";
import { startBench, type BenchServer } from "../bench/server.ts";
import { MOST_CHECKS, type BriefDraft } from "../src/agent/brief.ts";
import { AgentBrowser, HALTED, MEMBERS } from "../src/agent/browser.ts";
import { CAPTURE_LIMITS, liveFrame, modelPicture } from "../src/execute/capture.ts";
import type { Session } from "../src/execute/tools.ts";
import { EVIDENCE_DIR, liveToolOf, runAgent, type AgentOutcome } from "../src/agent/core.ts";
import { agentReport, leftOutWords, MISMATCH, NOT_SEEN_AGAIN, OBSERVED, renderAgentReport, SEEN_AGAIN, SEEN_ONCE } from "../src/agent/report.ts";
import { Budget, BudgetExceeded, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import { LiveLog, type LiveEvent } from "../src/live.ts";
import { agentRoutingFromEnv, HAIKU, OPUS, SONNET, SONNET_NEXT } from "../src/routing.ts";
import { Manifest } from "../src/schema.ts";

const page = (body: string) => ({ type: "text/html; charset=utf-8", body: `<!doctype html><html><head><title>Corner</title></head><body>${body}<script src="t.js" defer></script></body></html>` });

const corner: Site = {
  id: "corner",
  name: "Corner",
  respond(at, ctx) {
    if (at === "/") {
      return page(`<h1>Corner Rooms</h1>
        <img id="logo" src="img/logo.svg" alt="Corner Rooms" width="120" height="40">
        <nav><a href="about">About us</a> <a href="https://elsewhere.example/">Our partner</a></nav>
        <p><img id="badge" src="${ctx.thirdParty}/badge.svg" alt="Rated by guests" width="60" height="60"></p>
        <p><button id="story" onclick="location.href='about'">Our story</button></p>
        <p id="notice">Notice: this site keeps your choices. <button id="hide" onclick="localStorage.setItem('hidden', '1'); document.cookie = 'hidden=1; path=/'; document.getElementById('notice').remove()">Hide notice</button></p>
        <script>if (localStorage.getItem('hidden') || document.cookie.includes('hidden=1')) document.getElementById('notice').remove();</script>
        <form id="join" method="post" action="join"><label>Email <input name="email" type="email"></label> <button>Join</button></form>
        <div style="height:1800px"></div><p id="foot">Open every day.</p>
        <script>fetch("${ctx.thirdParty}/collect", { method: "POST", body: "x" }).catch(() => {});</script>`);
    }
    if (at === "/about") return page(`<h1>About</h1><a href="./">Home</a>`);
    if (at === "/join" && ctx.method === "POST") return page("<h1>Thank you</h1>");
    if (at === "/img/logo.svg") return { type: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#246"/></svg>` };
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: ["/about"], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

const titled = (title: string, body: string) => ({ type: "text/html; charset=utf-8", body: `<!doctype html><html><head><title>${title}</title><style>body{margin:0}</style></head><body>${body}</body></html>` });

/**
 * A page of things a browser reaches that a listing of the page does not show plainly: a form two frames deep, a form
 * inside a closed component, fields that hold secrets, a button that opens a window, a route kept in the address's
 * fragment. Everything is placed by hand, so that a test can click a place.
 */
const yard: Site = {
  id: "yard",
  name: "Yard",
  respond(at, ctx) {
    if (at === "/") {
      return titled("Yard [win](https://evil.example/x) *now*", `<h1 style="margin:0;height:40px">Yard</h1>
        <form id="join" method="post" action="join" style="position:absolute;left:20px;top:60px"><label>Email <input id="email" name="email" type="email"></label> <button id="send">Join</button></form>
        <p style="position:absolute;left:20px;top:100px;margin:0">
          <label>City <input name="city" value="Lisbon"></label>
          <label>Password <input type="password" name="pw" value="hunter2secret"></label>
          <label>Card number <input name="card" autocomplete="cc-number" value="4111111111111111"></label>
        </p>
        <p style="position:absolute;left:20px;top:160px;margin:0">
          <button id="pop" onclick="window.open('about')">Open the leaflet</button>
          <a href="#/rooms">Rooms</a> <a href="#foot">Jump to the foot</a>
          <button id="burst" onclick="for (let i = 0; i < 230; i++) new Image().src = '${ctx.thirdParty}/p/' + i + '.svg'">Load the gallery</button>
          <img id="chart" src="data.json" alt="Chart" width="40" height="20">
        </p>
        <iframe src="frame" title="Offers" style="position:absolute;left:40px;top:400px;width:500px;height:250px;border:0"></iframe>
        <x-vault style="position:absolute;left:640px;top:400px;width:300px;height:120px;display:block"></x-vault>
        <p id="foot" style="position:absolute;left:20px;top:700px;margin:0">Open every day.</p>
        <script>
          customElements.define("x-vault", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed" }).innerHTML = '<form method="post" action="join"><button style="position:absolute;left:10px;top:10px;width:160px;height:40px">Erase all</button></form>'; } });
          fetch("data.json", { method: "POST", body: "x" }).catch(() => {});
        </script>`);
    }
    if (at === "/frame") return titled("Offers", `<a href="about" target="_top" style="position:absolute;left:300px;top:200px;width:120px;height:30px;display:block">Top link</a><iframe src="inner" title="Deep" style="position:absolute;left:30px;top:30px;width:400px;height:150px;border:0"></iframe>`);
    if (at === "/inner") return titled("Deep", `<form method="post" action="join"><button style="position:absolute;left:20px;top:20px;width:160px;height:40px">Send it</button></form>`);
    if (at === "/about") return titled("About", "<h1>About</h1>");
    if (at === "/join" && ctx.method === "POST") return titled("Thanks", "<h1>Thank you</h1>");
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: ["/about"], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};
/** Places on the yard's homepage, in the window: the button two frames deep, the link in the outer frame, the button in the closed component. */
const DEEP_BUTTON = { type: "coordinate", x: 40 + 30 + 20 + 80, y: 400 + 30 + 20 + 20 };
const FRAME_LINK = { type: "coordinate", x: 40 + 300 + 60, y: 400 + 200 + 15 };
const CLOSED_BUTTON = { type: "coordinate", x: 640 + 10 + 80, y: 400 + 10 + 20 };

/** A website behind a protection that turns away whatever it is shown. */
const locked: Site = {
  id: "locked",
  name: "Locked",
  respond: () => ({ status: 401, type: "text/html; charset=utf-8", body: "<!doctype html><title>Sign in</title><h1>Sign in to continue</h1>" }),
  truth: { overlays: [], defects: [], artefacts: [], otherPages: [], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

type Block = Record<string, unknown>;
let ids = 0;
/** A tool call as the model makes one. A browser action names its toolset. */
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `tu_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
const says = (text: string): Block => ({ type: "text", text });

/** The results the model was last given, and all their words. */
const resultsOf = (turn: Turn) => {
  const last = turn.messages[turn.messages.length - 1]!;
  const blocks = (Array.isArray(last.content) ? last.content : []) as unknown as Block[];
  return blocks.filter((block) => block.type === "tool_result");
};
const wordsOf = (turn: Turn): string => {
  const last = turn.messages[turn.messages.length - 1]!;
  const texts: string[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const block = value as Block;
      if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
      if (block.content) walk(block.content);
    }
  };
  walk(last.content);
  return texts.join("\n");
};
/** The model's name for the element a listing line describes. */
const refOf = (turn: Turn, line: RegExp): string => {
  const found = wordsOf(turn).split("\n").find((entry) => line.test(entry));
  const ref = found?.match(/\[(ref_\d+)\]/)?.[1];
  assert.ok(ref, `no line matching ${line} in:\n${wordsOf(turn).slice(0, 1500)}`);
  return ref;
};

type Line = (turn: Turn) => Block[] | Error | Promise<Block[] | Error>;

/** How many results marked as errors the scripted model was sent, over the whole file: the rule above is exercised. */
let errorResultsSeen = 0;
/** The most parts one conversation had when it was held to what was sent before, and how often one was not kept to. */
let longestConversation = 0;
let conversationsChanged = 0;
// Asked once more at the end: within a run the agent takes the error above it for a model that could not be asked.
after(() => assert.equal(conversationsChanged, 0, "no request changed what was sent before it"));
process.on("exit", () => console.log(`# error results seen by the scripted model: ${errorResultsSeen}; longest conversation: ${longestConversation} parts`));

/** Writes down three looks at each item, and why no more is tried of it: finish then waits for nothing of that and tells of nothing left out, and a test of something else ends in the turn it means to. */
const lookedAt = (...items: string[]) => use("update_cases", { cases: items.flatMap((rule) => [...["Looked at the page.", "Looked again further down.", "Looked once more at the end."].map((what) => ({ rule, try: what, expect: "It is as asked.", from: "instructions", result: "as_expected", saw: "It is.", view: 1 })), { rule, result: "no_more_needed", saw: "One look is all there is to it." }]) });

class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  readonly turns: Turn[] = [];
  briefAskedAt = 0;
  /** Set to have the reading of the instructions fail. */
  briefFails?: Error;
  /** What every later request has to begin with: all that was sent and answered so far, as it was written then. */
  private sent: string[] = [];
  constructor(private readonly brief: BriefDraft, private readonly script: Line[]) {}
  async task<T>(job: TaskJob<T>): Promise<T> {
    this.briefAskedAt = Date.now();
    assert.equal(job.agent, true);
    if (this.briefFails) throw this.briefFails;
    return job.schema.parse(this.brief);
  }
  async session(): Promise<undefined> {
    throw new Error("The agent core holds one conversation: it starts no pipeline session.");
  }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    // The conversation as it stood when this turn was asked for: it grows afterwards.
    this.turns.push({ ...turn, messages: [...turn.messages] });
    // The model API refuses a result marked as an error that holds anything but text: no request is ever of that shape.
    for (const message of turn.messages) {
      if (message.role !== "user" || typeof message.content === "string") continue;
      for (const block of message.content) {
        if (block.type !== "tool_result" || block.is_error !== true || typeof block.content === "string") continue;
        errorResultsSeen += 1;
        assert.deepEqual((block.content ?? []).filter((part) => part.type !== "text").map((part) => part.type), [], "an error result holds text only");
      }
    }
    // Nothing said earlier in the conversation is ever changed or left out: the newest models refuse a request that does.
    const now = [turn.system, turn.tools, ...turn.messages].map((part) => JSON.stringify(part));
    const changed = this.sent.findIndex((part, at) => now[at] !== part);
    if (changed !== -1) conversationsChanged++;
    assert.equal(changed, -1, `what was sent before stays as it was (part ${changed} of ${this.sent.length} differs)`);
    longestConversation = Math.max(longestConversation, now.length);
    const next = this.script.shift();
    const content = next ? await next(turn) : [says("Nothing more to do.")];
    if (content instanceof Error) throw content;
    this.sent = [...now, JSON.stringify({ role: "assistant", content })];
    return { id: `msg_${this.turns.length}`, type: "message", role: "assistant", model: "scripted", content, stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 2_000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}

/**
 * A long page whose controls lie below the first window: two buttons that change their own words, each at a place set
 * by hand, and a link at the place in the first window where a click on the scrolled page would land if the place
 * were read against the top of the page.
 */
const LONG_TOP = 1_500;
const long: Site = {
  id: "long",
  name: "Long",
  respond(at) {
    if (at === "/") {
      return titled("Long", `<a href="about" style="position:absolute;left:100px;top:200px;display:block;width:200px;height:300px">About</a>
        <button id="more" onclick="this.textContent='Shown'" style="position:absolute;left:100px;top:${LONG_TOP}px;width:200px;height:40px">Show more</button>
        <button id="less" onclick="this.textContent='Hidden'" style="position:absolute;left:100px;top:${LONG_TOP + 100}px;width:200px;height:40px">Show less</button>
        <div style="height:4000px"></div>`);
    }
    if (at === "/about") return titled("About", "<h1>About</h1>");
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: ["/about"], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

/** A page of questions folded shut, as a page of common questions is, with one pair of lines that really are printed on each other. */
const folded: Site = {
  id: "folded",
  name: "Folded",
  respond(at) {
    if (at === "/") {
      return titled("Folded", `<div style="padding:40px;font:16px/1.5 sans-serif">
        <details><summary>Which plans are there?</summary><p>There are three plans, and each one can be paid for by the month or by the year.</p></details>
        <details><summary>Can a plan be changed?</summary><p>Yes, at any time from the billing page, and the change takes effect at once.</p></details>
        <details open><summary>Where is the data kept?</summary><p>In the region the account was opened in.</p></details>
        <div style="position:relative;height:60px;margin-top:40px"><span style="position:absolute;left:0;top:0">First line of the pair</span><span style="position:absolute;left:4px;top:3px">Second line printed over it</span></div>
      </div>`);
    }
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: [], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

/** How long the next picture of the window waits once "Slow" was clicked (`pictureHook`). */
const SLOW_PICTURE_MS = 4_500;
/** How long the next picture of the window waits once "Linger" was clicked: less than the step's time in the test that clicks it, and less by under a second. */
const LINGER_PICTURE_MS = 2_200;
/** How many times a word of four letters is repeated in the path "Deep" moves the window's address to: well over the live log's longest line, and over the longest path it judges. */
const DEEP_PATH_REPEAT = 975;
/** A part of a path that reads as a token: an order's secret key, as an address can carry one. */
const TOKEN_PART = "9f8e7d6c5b4a39281706f5e4d3c2b1a0";
/** Access given for a run, as a header carries it, with a "/" in it: a page may write it into its own address. */
const SHARED_ACCESS = "deadbeefcafebabe0/Zebra9xy";
/** A place set by hand, in CSS pixels from the top left of the page: where an element lies is then known exactly. */
const placedAt = (top: number, left: number, width: number, height: number) => `position:absolute;box-sizing:border-box;margin:0;border:0;padding:0;top:${top}px;left:${left}px;width:${width}px;height:${height}px`;
/**
 * Controls at places set by hand, for where the element a step acted on lies in its picture: one that stays, one at
 * a place to click, one that goes when clicked, a field, one under a cover, and one far below the first window. Four
 * act only when the next picture of the window is taken, where a test hooks it (`pictureHook`): one moves, one goes,
 * one has the picture wait, and one says the window should be taken to have left the website. One has the picture
 * wait, and once it is taken asks that the next measuring of an element be slow. One adds a line to the page by
 * itself as soon as the picture is taken, as a page does when an answer it waited for comes in; three more change it
 * then in ways that keep its length and counts: a total's figure, a line faded in, a field filled in. A field changes a
 * line beside it once the next picture after something is typed in it is taken. Two change the window's address without
 * leaving the page: to a very long one, and to one with a part that reads as a token. One more changes it to one that
 * holds the access given for the run. One moves itself below the first window when clicked. The space that makes the
 * page long takes no click: one where no control is lands on the body.
 */
const placed: Site = {
  id: "placed",
  name: "Placed",
  respond(at) {
    if (at === "/") {
      return titled("Placed", `<button style="${placedAt(200, 300, 120, 36)}" onclick="this.textContent='Pressed'">Stay</button>
        <button style="${placedAt(260, 300, 120, 36)}" onclick="this.textContent='Pointed at'">Point</button>
        <button style="${placedAt(320, 300, 120, 36)}" onclick="this.remove()">Vanish</button>
        <label style="${placedAt(380, 40, 60, 20)}" for="name">Name</label><input id="name" type="text" style="${placedAt(380, 300, 200, 30)}">
        <button style="${placedAt(440, 300, 120, 36)}">Covered</button><div style="${placedAt(430, 280, 200, 60)};background:#eee">A cover</div>
        <button style="${placedAt(1600, 300, 120, 36)}" onclick="this.textContent='Low pressed'">Low</button>
        <button style="${placedAt(520, 300, 120, 36)}" onclick="window.onPicture = () => { this.style.top = '640px'; window.onPicture = undefined; }">Shift</button>
        <button style="${placedAt(580, 300, 120, 36)}" onclick="window.onPicture = () => { this.remove(); window.onPicture = undefined; }">Drop</button>
        <button style="${placedAt(200, 600, 120, 36)}" onclick="window.onPicture = () => { window.onPicture = undefined; return ${SLOW_PICTURE_MS}; }">Slow</button>
        <button style="${placedAt(260, 600, 120, 36)}" onclick="this.textContent = 'Left'; window.onPicture = () => { window.onPicture = undefined; return 'leave'; }">Leave</button>
        <button style="${placedAt(320, 600, 120, 36)}" onclick="window.afterPicture = () => { window.afterPicture = undefined; const note = document.createElement('p'); note.style.cssText = '${placedAt(700, 300, 300, 30)}'; note.textContent = 'Saved a moment later'; document.body.append(note); }">Later</button>
        <button style="${placedAt(380, 600, 120, 36)}" onclick="window.onPicture = () => { window.onPicture = undefined; return ${LINGER_PICTURE_MS}; }; window.afterPicture = () => { window.afterPicture = undefined; return 'measure slowly'; }">Linger</button>
        <button style="${placedAt(200, 900, 120, 36)}" onclick="window.afterPicture = () => { window.afterPicture = undefined; document.getElementById('total').textContent = 'Total: 20.00'; }">Total</button><p id="total" style="${placedAt(200, 1040, 160, 24)}">Total: 10.00</p>
        <button style="${placedAt(260, 900, 120, 36)}" onclick="window.afterPicture = () => { window.afterPicture = undefined; document.getElementById('faded').style.opacity = '1'; }">Fade</button><p id="faded" style="${placedAt(260, 1040, 160, 24)};opacity:0">Saved</p>
        <button style="${placedAt(320, 900, 120, 36)}" onclick="window.afterPicture = () => { window.afterPicture = undefined; document.getElementById('filled').value = 'Filled in'; }">Fill</button><input id="filled" aria-label="Filled by the page" style="${placedAt(320, 1040, 160, 30)}">
        <label style="${placedAt(440, 900, 60, 20)}" for="note">Note</label><input id="note" type="text" style="${placedAt(440, 1000, 200, 30)}" oninput="window.afterPicture = () => { window.afterPicture = undefined; document.getElementById('hint').textContent = 'Note: saved'; }"><p id="hint" style="${placedAt(480, 1000, 200, 24)}">Note: draft</p>
        <button style="${placedAt(440, 600, 120, 36)}" onclick="history.pushState(null, '', 'deep/' + 'page'.repeat(${DEEP_PATH_REPEAT}))">Deep</button>
        <button style="${placedAt(500, 600, 120, 36)}" onclick="history.pushState(null, '', 'orders/${TOKEN_PART}/receipt')">Token</button>
        <button style="${placedAt(560, 600, 120, 36)}" onclick="this.style.top = '1700px'">Sink</button>
        <button style="${placedAt(560, 1040, 120, 36)}" onclick="history.pushState(null, '', 'share/${SHARED_ACCESS}/view')">Share</button>
        <div style="height:4000px;pointer-events:none"></div>`);
    }
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: [], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

/** What the field that holds a secret on the page "Fielded" holds. */
const FIELD_SECRET = "pw12345678";
/**
 * A page with a field that holds a secret, and four controls that change the window's address without leaving the
 * page: to one with the field's value alone in a part of its path, and to three with more after the value in the same
 * part, which a filter of a path would hide on its own: a token, an e-mail address and a UUID.
 */
const fielded: Site = {
  id: "fielded",
  name: "Fielded",
  respond(at) {
    if (at === "/") {
      return titled("Fielded", `<label style="${placedAt(100, 40, 80, 20)}" for="pw">Password</label><input id="pw" type="password" value="${FIELD_SECRET}" style="${placedAt(100, 140, 200, 30)}">
        <button style="${placedAt(200, 300, 120, 36)}" onclick="history.pushState(null, '', 'a/${FIELD_SECRET}/b')">Alone</button>
        <button style="${placedAt(260, 300, 120, 36)}" onclick="history.pushState(null, '', 'a/${FIELD_SECRET}deadbeefcafebabe00/b')">Token</button>
        <button style="${placedAt(320, 300, 120, 36)}" onclick="history.pushState(null, '', 'a/${FIELD_SECRET}-jane.roe@example.com/b')">Mail</button>
        <button style="${placedAt(380, 300, 120, 36)}" onclick="history.pushState(null, '', 'a/${FIELD_SECRET}_123e4567-e89b-12d3-a456-426614174000/b')">Uuid</button>`);
    }
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: [], formPath: "/join", interaction: { prompt: "", expected: "" }, traits: [] },
};

/** A live log whose limit on pictures was reached before the test began: it keeps none. */
class NoPictures extends LiveLog {
  override frame(): string | undefined {
    return undefined;
  }
}

/** A live log that leaves out the first click told with a picture, as it leaves out a line too long or one past its limit on events. */
class LeavesOutAClick extends LiveLog {
  private leftOne = false;
  override emit(event: LiveEvent): boolean {
    if (!this.leftOne && event.kind === "step" && event.tool === "click" && event.frame !== undefined) {
      this.leftOne = true;
      return false;
    }
    return super.emit(event);
  }
}

type HandleKind = { isVisible: (...given: unknown[]) => Promise<boolean>; dispose: (...given: unknown[]) => Promise<void>; boundingBox: (...given: unknown[]) => Promise<unknown> };
type PageKind = { screenshot: (...given: unknown[]) => Promise<Buffer> };
/** The browser's own classes of a page and of an element handle, from a browser of the test's: the run's are of the same classes. */
async function browserKinds(): Promise<{ page: PageKind; element: HandleKind }> {
  const spare = await chromium.launch();
  try {
    const page = await spare.newPage();
    return { page: Object.getPrototypeOf(page), element: Object.getPrototypeOf(await page.$("html")) };
  } finally {
    await spare.close();
  }
}

/**
 * Has every picture of the window first call the page's `onPicture`, where the page has one: what the page does then
 * happens after the run measured the element a step acted on and before the picture is taken. A number it gives back
 * is how long the picture then waits, in milliseconds; anything else is given to `heard`. Once the picture is taken,
 * the page's `afterPicture` is called, and what it gives back is given to `heard`. Gives back what undoes it, what
 * waits until every picture begun so far has ended, what takes a picture of the page last pictured now, as a live
 * picture is taken (`liveFrame`, on a page with no secret to cover), with nothing of the page's called, and what runs
 * a script in that page, as one of its own would.
 */
function pictureHook(kind: PageKind, heard?: (answer: unknown) => void): { undo: () => void; settled: () => Promise<void>; now: () => Promise<Buffer>; inPage: (script: string) => Promise<unknown> } {
  const screenshot = kind.screenshot;
  const taking = new Set<Promise<Buffer>>();
  let last: unknown;
  kind.screenshot = function (this: { evaluate: (work: () => unknown) => Promise<unknown> }, ...given: unknown[]) {
    last = this;
    const picture = (async () => {
      const answer = await this.evaluate(() => (window as unknown as { onPicture?: () => unknown }).onPicture?.()).catch(() => undefined);
      if (typeof answer === "number") await new Promise((resolve) => setTimeout(resolve, answer));
      else if (answer !== undefined) heard?.(answer);
      const taken = await screenshot.apply(this, given);
      const after = await this.evaluate(() => (window as unknown as { afterPicture?: () => unknown }).afterPicture?.()).catch(() => undefined);
      if (after !== undefined) heard?.(after);
      return taken;
    })();
    taking.add(picture);
    void picture.catch(() => undefined).finally(() => taking.delete(picture));
    return picture;
  };
  return {
    undo: () => {
      kind.screenshot = screenshot;
    },
    settled: async () => {
      await Promise.allSettled([...taking]);
    },
    now: () => screenshot.call(last, { type: "jpeg", quality: 55, caret: "initial", scale: "css", timeout: 5_000 }),
    inPage: (script) => (last as { evaluate: (script: string) => Promise<unknown> }).evaluate(script),
  };
}

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const briefOf = (overrides: Partial<BriefDraft> = {}): BriefDraft => ({
  summary: "Smoke test of the homepage",
  checks: [{ text: "The logo is visible.", kind: "verify" }, { text: "Report any broken images.", kind: "report" }],
  stayOnStartPage: true,
  noFormSubmission: true,
  noLookups: false,
  devices: [],
  cookies: [],
  cleanEach: false,
  otherLimits: [],
  wantsScreenshots: true,
  unclear: [],
  ...overrides,
});

describe("the agent core", () => {
  let bench: BenchServer;
  before(async () => { bench = await startBench(); });
  after(async () => { await bench.close(); });

  /** `live`: a live log, or what makes one in the directory given. */
  type Options = { maxTurns?: number; maxFresh?: number; briefFails?: Error; site?: Site; scope?: "read_only" | "functional" | null; expectedSha?: string; access?: Record<string, string>; live?: boolean | ((dir: string) => LiveLog); stepDeadlineMs?: number };
  const run = async (brief: BriefDraft, script: Line[], { briefFails, site = corner, scope = "read_only", access, live, ...options }: Options = {}) => {
    const mount = bench.mount(site, "control");
    const at = new URL(mount.url);
    const manifest = Manifest.parse({ baseUrl: at.origin, writes: scope === "functional" ? "all" : "none", confine: true, thirdPartyAssets: true, ...(scope ? { scope } : {}), startPath: at.pathname });
    const outDir = await mkdtemp(path.join(tmpdir(), "agent-"));
    const liveDir = path.join(outDir, "live");
    const budget = new Budget(DEFAULT_LIMITS, DEFAULT_PRICES);
    const driver = new Scripted(brief, script);
    if (briefFails) driver.briefFails = briefFails;
    const outcome = await runAgent({
      // The instructions say what each test's brief says, no more: code reads them for the two limits as well, and either reading arms one.
      instructions: `Smoke test the homepage.${brief.stayOnStartPage ? " Stay on the homepage." : ""}${brief.noFormSubmission ? " Do not submit forms." : ""}`,
      manifest,
      driver,
      budget,
      outDir,
      ...(live ? { live: live === true ? new LiveLog(liveDir) : live(liveDir) } : {}),
      ...(access ? { app: { access: { origin: at.origin, headers: access } } } : {}),
      ...options,
    });
    const report = agentReport(outcome, { ticketKey: "T", pullRequest: { repo: "r/r", number: 1, title: "t", body: "", headSha: "0".repeat(40), headRef: "h", baseRef: "b", files: [] }, manifest, model: "scripted", budget, outDir, ...(outcome.safeguards ? { safeguards: outcome.safeguards } : {}) });
    const liveText = () => readFile(path.join(liveDir, "events.jsonl"), "utf8");
    const events = async () => (await liveText()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    return { outcome, report, text: renderAgentReport(report), driver, mount, outDir, liveText, events, measured: () => measure(site, mount.seen) };
  };
  const stepOf = (outcome: AgentOutcome, tool: string, nth = 0) => outcome.steps.filter((step) => step.tool === tool)[nth];

  test("the instructions are read before the browser opens, and the test is one conversation in one browser", async () => {
    const { outcome, driver, mount, measured, report } = await run(briefOf(), [
      () => [use("scroll", { target: { type: "coordinate", x: 640, y: 400 }, scroll_direction: "down", scroll_amount: 10 }), use("scroll", { target: { type: "coordinate", x: 640, y: 400 }, scroll_direction: "down", scroll_amount: 10 })],
      () => [lookedAt("c1", "c2"), use("update_checklist", { items: [{ id: "c1", status: "holds", note: "The logo shows at the top left." }, { id: "c2", status: "holds", note: "No broken image seen." }] }), use("finish", { summary: "Done." })],
    ]);
    assert.equal(outcome.stopped, undefined);
    assert.ok(driver.briefAskedAt > 0 && driver.briefAskedAt <= mount.seen[0]!.at, "the brief was asked for before the site was");
    // The site is asked for its homepage twice: once by the engine itself as every session opens (whether the
    // address answers, and the access given is taken), and once by the one browser. A browser for each check would show more.
    assert.equal(measured().homepageLoads, 2, "one browser session: the engine's own first request, and one load");
    assert.equal(outcome.turns, 2);
    // The first thing the model is given: the customer's words, the checklist by id, and the page as a picture.
    const first = driver.turns[0]!.messages[0]!.content as unknown as Block[];
    assert.match(String(first[0]!.text), /<customer_instructions>\nSmoke test the homepage\./);
    assert.match(String(first[0]!.text), /- c1 \[verify\] The logo is visible\.\n- c2 \[report\] Report any broken images\./);
    assert.equal(first.some((block) => block.type === "image"), true);
    // The tools: the browser toolset, and the test's own.
    assert.deepEqual(driver.turns[0]!.tools.map((tool) => ("name" in tool ? tool.name : tool.type)), ["browser_toolset_20260801", "inspect", "update_checklist", "update_cases", "report_finding", "fresh_session", "recheck_finding", "finish"]);
    assert.equal(outcome.sessions, 1);
    assert.match(renderAgentReport(report), /One browser session, kept open for the whole test\./);
    assert.equal(report.results.length, 1);
    assert.equal(report.results[0]!.steps.length, outcome.steps.length);
    assert.equal(measured().scrollReached >= 50, true);
  });

  test("after a call fails, the rest of the turn is not run, and a browser call's result names its toolset", async () => {
    let seen: Block[] = [];
    await run(briefOf(), [
      () => [use("scroll", { target: { type: "coordinate", x: 640, y: 400 }, scroll_direction: "down", scroll_amount: 2 }), use("left_click", { target: { type: "ref", ref: "ref_999" } }), use("screenshot"), use("inspect")],
      (turn) => { seen = resultsOf(turn); return [use("finish", { summary: "Done." })]; },
      () => [use("finish", { summary: "Done." })],
    ]);
    assert.equal(seen.length, 4);
    assert.deepEqual(seen.map((block) => block.is_error), [false, true, true, true]);
    assert.deepEqual(seen.map((block) => block.toolset_name), ["browser", "browser", "browser", undefined]);
    assert.match(JSON.stringify(seen[1]!.content), /ref_999 is stale or not found on the current page/);
    assert.equal(JSON.stringify(seen[2]!.content).includes(HALTED), true);
    assert.equal(JSON.stringify(seen[3]!.content).includes(HALTED), true);
  });

  test("told to stay on the page, it does: a link is refused, an address is refused, and a script's move is stopped before it is sent", async () => {
    const said: string[] = [];
    const { outcome, measured, text } = await run(briefOf(), [
      () => [use("find", { query: "About us link" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "About us"/) } })],
      (turn) => { said.push(wordsOf(turn)); return [use("navigate", { url: "/about" })]; },
      (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Our story button" })]; },
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Our story"/) } })],
      (turn) => { said.push(wordsOf(turn)); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "Done." })]; },
    ]);
    assert.match(said[0]!, /Not done: that link leads to another page \("\/k[0-9a-f]+\/about"\), and the instructions for this test are to stay on this page\. Nothing was clicked\./);
    assert.match(said[1]!, /Not opened: the instructions for this test are to stay on the page under test/);
    assert.match(said[2]!, /The page tried to go to "\/k[0-9a-f]+\/about" .*did not follow it/s);
    // Measured by the site itself: no other page was ever asked for.
    assert.deepEqual(measured().otherPages, []);
    assert.equal(measured().homepageLoads, 2, "nothing was loaded again to get back");
    assert.equal(outcome.stopped, undefined);
    // The report lists each as a step the run declined, in fixed words: no address of the page's is repeated there.
    assert.deepEqual(outcome.declined.map((entry) => entry.words), Array(3).fill("A link or an address of another page was not opened: the instructions are to stay on the page under test."));
    assert.doesNotMatch(text, /\/about/);
  });

  test("not told to stay, it may open the site's other pages, and never another site's", async () => {
    const said: string[] = [];
    const { measured } = await run(briefOf({ stayOnStartPage: false }), [
      () => [use("find", { query: "Our partner link" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "Our partner"/) } })],
      (turn) => { said.push(wordsOf(turn)); return [use("navigate", { url: "https://elsewhere.example/" })]; },
      (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "About us link" })]; },
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "About us"/) } })],
      (turn) => { said.push(wordsOf(turn)); return [use("finish", { summary: "Done." })]; },
      () => [use("finish", { summary: "Done." })],
    ]);
    assert.match(said[0]!, /another site/);
    assert.match(said[1]!, /Not opened: "https:\/\/elsewhere\.example" is another site/);
    assert.match(said[2]!, /Page: "\/k[0-9a-f]+\/about"/);
    assert.deepEqual(measured().otherPages, ["/about"]);
  });

  test("a request the run refuses does not end the test; what rests on it is the run's doing, and nothing is definite", async () => {
    let inspected = "";
    let recorded = "";
    const { outcome, report, text, outDir } = await run(briefOf(), [
      () => [use("inspect")],
      (turn) => {
        inspected = wordsOf(turn);
        const address = inspected.match(/http:\/\/127\.0\.0\.1:\d+\/k[0-9a-f]+\/badge\.svg/)?.[0] ?? "";
        return [
          use("report_finding", { title: "Rating badge does not load", what_was_seen: "The 'Rated by guests' picture shows as a broken image.", kind: "broken image", check_id: "c2", resource: address }),
          use("report_finding", { title: "Footer text is cramped", what_was_seen: "The closing line sits against the edge.", kind: "layout" }),
        ];
      },
      (turn) => { recorded = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "The logo shows." }, { id: "c2", status: "does_not_hold", note: "One picture did not load." }] }), use("finish", { summary: "One picture is broken." })]; },
    ]);
    assert.equal(outcome.stopped, undefined, "the refusals did not end the test");
    assert.match(inspected, /REFUSED BY THIS RUN/);
    assert.match(recorded, /Code checked the resource you named: it is a picture whose own request THIS RUN refused/);
    // By code, from the run's own record of what it refused: never by the model's say-so.
    assert.deepEqual(outcome.findings.map((finding) => [finding.id, finding.ownRefusal ?? false, finding.checkId]), [[1, true, "c2"], [2, false, undefined]]);
    // The agent answered c2 "does not hold" on that finding alone. Code takes the answer back: it says nothing against the website.
    assert.equal(outcome.checks[1]!.status, "could not tell");
    assert.match(outcome.checks[1]!.note, /^One picture did not load\. \[Set by the run, not by the agent: /);
    assert.deepEqual(outcome.refused.map((request) => `${request.method} ${request.resourceType} ${request.weight}`).sort(), ["GET image may", "POST fetch may"]);
    assert.equal(report.agent.evidenceMayBeAffected, true);
    assert.match(text, /\*\*This run's own limits may have changed what the page showed\.\*\* It refused 2 requests/);
    const [findings, own] = [text.slice(text.indexOf("## Findings"), text.indexOf("## Put down to this run's limits, not to the website")), text.slice(text.indexOf("## Put down to this run's limits, not to the website"), text.indexOf("## Limits this run met"))];
    assert.match(findings, /Footer text is cramped/);
    assert.equal(findings.includes("Rating badge"), false);
    assert.match(own, /Rating badge does not load/);
    // Each finding has a picture that code took when it was recorded.
    for (const finding of outcome.findings) assert.equal((await stat(path.join(outDir, EVIDENCE_DIR, finding.picture!))).size > 1_000, true);
    assert.deepEqual(outcome.findings.map((finding) => finding.picture), ["finding-1.jpg", "finding-2.jpg"]);
    assert.match(text, /!\[finding 2\]\(scenarios\/agent\/finding-2\.jpg\)/);
  });

  test("a fresh session is a clean browser under the same limits; what it shows of a finding is recorded on it, and is still an observation", async () => {
    const said: string[] = [];
    const finding = (title: string) => use("report_finding", { title, what_was_seen: `${title}, near the top of the page.`, kind: "other" });
    const { outcome, report, text, measured, outDir } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Hide notice button" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Hide notice"/) } }), use("get_page_text")],
        (turn) => { said.push(wordsOf(turn)); return [finding("The heading flickers"), finding("The story button does nothing"), finding("The footer line is cut off")]; },
        // A second look in the same session is not a look from a clean start: code refuses to record it as one.
        () => [use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still there." })],
        (turn) => { said.push(wordsOf(turn)); return [use("fresh_session", { reason: "To see whether the findings show again from a clean start." })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("get_page_text")]; },
        (turn) => { said.push(wordsOf(turn)); return [use("navigate", { url: "/about" })]; },
        (turn) => {
          said.push(wordsOf(turn));
          return [
            use("recheck_finding", { finding_id: 1, seen_again: true, note: "The heading flickers again as the page opens.", region: [0, 0, 600, 120] }),
            use("recheck_finding", { finding_id: 2, seen_again: false, note: "Pressed the button once more; this time the page reacted." }),
            use("recheck_finding", { finding_id: 9, seen_again: true, note: "No such finding." }),
          ];
        },
        (turn) => { said.push(wordsOf(turn)); return [use("fresh_session", { reason: "Once more." })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "The logo shows." }, { id: "c2", status: "holds", note: "None seen." }] }), use("finish", { summary: "Three things found; one seen twice." })]; },
      ],
      { maxFresh: 1 },
    );
    assert.equal(outcome.stopped, undefined);
    // The first session: the notice was hidden, and stayed hidden.
    assert.equal(said[0]!.includes("Notice: this site keeps your choices"), false, "hidden in the session that hid it");
    assert.match(said[1]!, /Not recorded: finding 1 was reported in this same browser session, so a second look here is not independent of the first/);
    // The fresh one: nothing of the first is left. The notice it hid is back, in a browser that kept no storage and no cookie.
    assert.match(said[2]!, /A fresh browser has opened the page under test \(session 2 of this test\): no cookies, no storage, nothing the earlier session did/);
    assert.equal(said[3]!.includes("Notice: this site keeps your choices"), true, "a clean start shows the notice again");
    // The same limits hold in it: told to stay on the page, it still does.
    assert.match(said[4]!, /Not opened: the instructions for this test are to stay on the page under test/);
    assert.deepEqual(measured().otherPages, []);
    assert.match(said[5]!, /Recorded for finding 1: seen again from a clean start, with a picture/);
    assert.match(said[5]!, /Recorded for finding 2: not seen again from a clean start/);
    assert.match(said[5]!, /No such finding: 9/);
    // Fresh sessions are few: past the limit the agent carries on in the one it has.
    assert.match(said[6]!, /Not opened: this test has used its 1 fresh session\. Carry on in this one\./);
    assert.equal(outcome.sessions, 2);
    assert.equal(measured().homepageLoads, 4, "two sessions: the engine's own request and one load for each");
    // What each look showed is kept on the finding, with the session it was made in and a picture code took.
    assert.deepEqual(outcome.findings.map((one) => [one.id, one.session, one.again?.seen, one.again?.session]), [[1, 1, true, 2], [2, 1, false, 2], [3, 1, undefined, undefined]]);
    assert.equal((await stat(path.join(outDir, EVIDENCE_DIR, "finding-1-again.jpg"))).size > 1_000, true);
    assert.equal(outcome.findings[0]!.again!.step > outcome.findings[0]!.step, true, "steps are numbered through both sessions");
    // One record of the whole test: every step of both sessions, and what each session's limits refused.
    assert.deepEqual(outcome.steps.map((step) => step.tool).filter((tool) => tool === "navigate" || tool === "fresh_session"), ["navigate", "fresh_session", "navigate", "fresh_session"]);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "fresh_session").map((step) => step.ok), [true, false]);
    assert.equal(outcome.refused.filter((request) => request.method === "POST" && request.resourceType === "fetch").length, 2, "the write each session's page sent, refused in each");
    // Seen twice by the same agent is still an observation: the wording says so, and nothing became a verdict.
    assert.equal(report.results[0]!.verdict, "unverified");
    const [first, second, third] = [text.slice(text.indexOf("### 1."), text.indexOf("### 2.")), text.slice(text.indexOf("### 2."), text.indexOf("### 3.")), text.slice(text.indexOf("### 3."), text.indexOf("## Limits this run met"))];
    assert.equal(first.includes(`- Second look: ${SEEN_AGAIN}.`), true);
    assert.match(first, /!\[finding 1, second look\]\(scenarios\/agent\/finding-1-again\.jpg\)/);
    assert.equal(second.includes(`- Second look: ${NOT_SEEN_AGAIN}.`), true);
    assert.match(second, /It may come and go, or may depend on what was done in the first session\./);
    assert.equal(third.includes(`- Second look: ${SEEN_ONCE}.`), true);
    assert.match(text, /One browser session kept open for the test, then 1 fresh session opened from a clean start to look again at what was found\./);
    assert.equal(report.agent.sessions, 2);
  });

  test("nothing it reports is a verdict: a check that held is an observation, never a pass", async () => {
    const { report, text } = await run(briefOf(), [
      () => [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "The logo shows at the top left." }, { id: "c2", status: "does_not_hold", note: "A picture is missing." }] }), use("finish", { summary: "All checked. PASSED." })],
    ]);
    assert.equal(report.results[0]!.verdict, "unverified");
    assert.deepEqual(report.results[0]!.assertionResults, []);
    assert.match(text, new RegExp(`\\| c1 \\| The logo is visible\\. \\| ${OBSERVED} \\|`));
    assert.match(text, new RegExp(`\\| c2 \\| Report any broken images\\. \\| ${MISMATCH} \\|`));
    assert.match(text, /^\*\*AI observations — not independently verified\.\*\*/m);
    // The only "passed" in the report is inside the agent's own quoted closing words, which are marked as such.
    const withoutClosing = text.slice(0, text.indexOf("The agent's closing words"));
    assert.equal(/\bpass(ed|es)?\b|\bfail(ed|s)?\b|\bverified\b(?<!not independently verified)/i.test(withoutClosing.replaceAll("not independently verified", "").replace("is a pass or a fail", "")), false);
    assert.equal(report.analysis.requirements.every((requirement) => requirement.kind === "inferred"), true);
  });

  test("instructions that name more things to check than a test takes: the ones past the limit are said not to be tested", async () => {
    const named = Array.from({ length: MOST_CHECKS + 2 }, (_, index) => ({ text: `Item number ${index + 1} is shown.`, kind: "verify" as const }));
    const answers = Array.from({ length: MOST_CHECKS }, (_, index) => ({ id: `c${index + 1}`, status: "holds", note: "Seen." }));
    const { outcome, report, text } = await run(briefOf({ checks: named }), [() => [lookedAt(...answers.slice(0, 15).map(({ id }) => id)), lookedAt(...answers.slice(15).map(({ id }) => id)), use("update_checklist", { items: answers }), use("finish", { summary: "Done." })]]);
    assert.equal(outcome.brief.checks.length, MOST_CHECKS);
    assert.equal(outcome.brief.checksLeftOut, 2);
    const result = report.results[0]!;
    assert.equal(report.agent.brief.checksLeftOut, 2);
    assert.ok(result.reason?.endsWith(leftOutWords(2)), `the run's reason says so (${String(result.reason)})`);
    assert.ok(text.includes(leftOutWords(2)), "the written report says so under the checklist");
    assert.match(leftOutWords(2), /named 2 more things to check than one test takes \(30\); they were not tested\./);
    assert.match(leftOutWords(1), /named 1 more thing to check than one test takes \(30\); it was not tested\./);

    // Within the limit, nothing is said.
    const within = await run(briefOf(), [() => [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "Seen." }] }), use("finish", { summary: "Done." })]]);
    assert.equal(within.outcome.brief.checksLeftOut, undefined);
    assert.equal(within.report.agent.brief.checksLeftOut, undefined);
    assert.equal(within.text.includes("more things to check than one test takes"), false);
  });

  test("finishing with an item unanswered is refused once; then the item is reported as not checked", async () => {
    let told = "";
    const { outcome, text, report } = await run(briefOf(), [
      () => [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "A banner covered the logo and would not close." }] }), use("finish", { summary: "Done." })],
      (turn) => { told = wordsOf(turn); return [use("finish", { summary: "Stopping here." })]; },
    ]);
    assert.match(told, /Not finished: an item has no answer yet: c2/);
    assert.equal(outcome.summary, "Stopping here.");
    assert.deepEqual(outcome.checks.map((check) => check.status), ["could not tell", "not checked"]);
    assert.match(text, /\| c1 \| The logo is visible\. \| Couldn't confirm \| A banner covered the logo/);
    assert.match(text, /\| c2 \| Report any broken images\. \| Not checked \| The agent did not get to this\. \|/);
    assert.match(text, /The agent recorded no problem with the website\. Not everything asked for was checked, so this is not a finding that there is none\./);
    assert.match(report.results[0]!.reason, /1 of 2 checks were not carried out/);
  });

  test("a run that meets its cost limit, its turn limit or a silent model could not finish, and says so", async () => {
    const overBudget = await run(briefOf(), [
      () => [use("screenshot")],
      () => new BudgetExceeded("cost limit of $2 would be passed by the next model call"),
    ]);
    assert.match(overBudget.outcome.stopped ?? "", /Run budget exhausted: cost limit of \$2/);
    assert.equal(overBudget.report.results[0]!.verdict, "blocked");
    assert.match(overBudget.text, /\*\*Couldn't finish\.\*\* Run budget exhausted/);
    assert.match(overBudget.text, /Not checked/);

    const tooLong = await run(briefOf(), [() => [use("screenshot")], () => [use("screenshot")], () => [use("screenshot")]], { maxTurns: 2 });
    assert.match(tooLong.outcome.stopped ?? "", /limit of 2 turns/);

    const silent = await run(briefOf(), [() => [says("I think the page is fine.")], () => [says("Yes, fine.")]]);
    assert.match(silent.outcome.stopped ?? "", /stopped without finishing/);
    assert.equal(silent.driver.turns.length, 2);
    assert.match(wordsOf(silent.driver.turns[1]!), /The test goes on until you call finish/);

    // Speaking without acting is counted afresh after each action: twice in a whole test is not silence.
    const talks = await run(briefOf(), [() => [says("Let me look.")], () => [use("screenshot")], () => [says("Now the checklist.")], () => [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "Done." })]]);
    assert.equal(talks.outcome.stopped, undefined);
  });

  const answered = () => [lookedAt("c1", "c2"), use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }, { id: "c2", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })];
  const joinPosts = (mount: { seen: { method: string; path: string }[] }) => mount.seen.filter((entry) => entry.method === "POST" && entry.path === "/join").length;

  test("a key that would send a form is checked as a click on its button is: Enter in a field, a line break typed, Space on the button, a value set", async () => {
    const said: string[] = [];
    const { outcome, mount, text } = await run(
      briefOf({ noFormSubmission: false }),
      [
        () => [use("find", { query: "Email field" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /textbox "Email"/) } }), use("key", { text: "Enter" })],
        (turn) => { said.push(wordsOf(turn)); return [use("type", { text: "first line\nsecond" })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("key", { text: "a" })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("key", { text: "Tab" }), use("key", { text: "space" })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Email field" })]; },
        (turn) => [use("form_input", { target: { type: "ref", ref: refOf(turn, /textbox "Email"/) }, value: "visitor-7731@example.test" })],
        (turn) => { said.push(wordsOf(turn)); return answered(); },
      ],
      { site: yard },
    );
    assert.match(said[0]!, /Refused by a safeguard: this would submit a form with POST/, "Enter in a field of the form");
    assert.match(said[1]!, /Refused by a safeguard: this would submit a form with POST/, "a line break typed into the field");
    assert.match(said[2]!, /A character typed into a field is text: use type for it/);
    assert.match(said[3]!, /Refused by a safeguard: this would submit a form with POST/, "Space on the form's button");
    assert.match(said[4]!, /Refused by a safeguard: The text holds an e-mail address this run did not make/, "a value set on the field");
    assert.equal(joinPosts(mount), 0, "no form reached the site");
    assert.equal(outcome.stopped, undefined);
    // What the safeguards refused is in the report, with the other limits the run met.
    assert.match(text, /Actions the run declined to carry out \(\d+\):/);
    assert.equal(outcome.declined.length >= 4, true);
    assert.equal(/first line|visitor-7731/.test(JSON.stringify(outcome.steps)), false, "what was typed is not in the record");
  });

  test("told to submit no form, none is sent: by its button, by a place on the page, or by a key", async () => {
    const said: string[] = [];
    const { mount, text } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Join button" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Join"/) } })],
        (turn) => { said.push(wordsOf(turn)); return [use("left_click", { target: DEEP_BUTTON })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Email field" })]; },
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /textbox "Email"/) } }), use("key", { text: "Enter" })],
        (turn) => { said.push(wordsOf(turn)); return answered(); },
      ],
      { site: yard },
    );
    for (const words of said) assert.match(words, /Not done: that would send a form, and the instructions for this test are to submit no form\. Nothing was sent\./);
    assert.equal(joinPosts(mount), 0);
    assert.match(text, /A form was not sent: the instructions rule out submitting forms\./);
  });

  test("on a page scrolled down, a click is checked on what is at that place in the window, and lands there: by its reference and by its place", async () => {
    const said: string[] = [];
    let top = 0;
    const { outcome, measured } = await run(briefOf(), [
      () => [use("read_page", { filter: "all" })],
      (turn) => [use("scroll_to", { target: { type: "ref", ref: refOf(turn, /button "Show more"/) } })],
      (turn) => {
        top = Number(wordsOf(turn).match(/Showing (\d+)–\d+ of/)?.[1]);
        return [use("read_page", { filter: "all" })];
      },
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Show more"/) } })],
      // The second button, by its place in the window: the page is scrolled, so the place is not its place on the page.
      (turn) => { said.push(wordsOf(turn)); return [use("left_click", { target: { type: "coordinate", x: 200, y: LONG_TOP + 100 - top + 20 } })]; },
      (turn) => { said.push(wordsOf(turn)); return [use("read_page", { filter: "all" })]; },
      (turn) => { said.push(wordsOf(turn)); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "Done." })]; },
    ], { site: long });
    assert.equal(outcome.stopped, undefined);
    assert.ok(top > 0 && top < LONG_TOP, `the page was scrolled down (${top})`);
    assert.match(said[0]!, /^Clicked ref_\d+ \(as the page names it: button "Show more"\)/);
    assert.doesNotMatch(said[0]!, /could not be checked|Not done/);
    assert.doesNotMatch(said[1]!, /could not be checked|Not done|About/);
    assert.match(said[2]!, /button "Shown"/);
    assert.match(said[2]!, /button "Hidden"/);
    assert.deepEqual(measured().otherPages, [], "the link higher up the page was not followed");
    assert.equal(outcome.steps.filter((step) => step.tool === "left_click" && step.ok).length, 2);
  });

  test("what a page keeps folded shut is not measured as text printed over text; what is really printed over other text still is", async () => {
    let inspected = "";
    await run(briefOf(), [
      () => [use("inspect")],
      (turn) => { inspected = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "Done." })]; },
    ], { site: folded });
    const over = inspected.slice(inspected.indexOf("Text drawn over other text:"), inspected.indexOf("Text that runs out of its box:"));
    assert.match(over, /First line of the pair/);
    assert.match(over, /Second line printed over it/);
    assert.doesNotMatch(over, /three plans|billing page|Which plans|Can a plan/, over);
    assert.equal(over.split("\n").filter((line) => line.startsWith("- ")).length, 1, over);
  });

  test("a click at a place is checked on what is really there: two frames deep, and inside a closed component", async () => {
    const said: string[] = [];
    const { outcome, mount, events } = await run(
      briefOf({ noFormSubmission: false }),
      [
        () => [use("left_click", { target: DEEP_BUTTON })],
        (turn) => { said.push(wordsOf(turn)); return [use("left_click", { target: CLOSED_BUTTON })]; },
        (turn) => { said.push(wordsOf(turn)); return answered(); },
      ],
      { site: yard, live: true },
    );
    // The safeguard saw the button itself, in the frame's frame and in the component, and refused each for what it is:
    // the one as the button of a form that writes, the other by its own name ("Erase all"), which no listing of the page shows.
    assert.match(said[0]!, /Refused by a safeguard: this would submit a form with POST/);
    assert.match(said[1]!, /Refused by a safeguard: this control deletes, removes or cancels something/);
    assert.equal(joinPosts(mount), 0, "neither form reached the site");
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "left_click").map((step) => step.ok), [false, false]);
    assert.equal((await events()).some((event) => event.kind === "step" && event.tool === "click"), true);
  });

  test("told to stay on the page, no other page is asked for: not by a window the page opens, a link in a frame, or a route in the address's fragment", async () => {
    const said: string[] = [];
    const { mount, text } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Open the leaflet button" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Open the leaflet"/) } }), use("wait", { duration: 1 })],
        (turn) => { said.push(wordsOf(turn)); return [use("left_click", { target: FRAME_LINK })]; },
        (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Rooms link" })]; },
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "Rooms"/) } })],
        (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Jump to the foot link" })]; },
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "Jump to the foot"/) } })],
        (turn) => { said.push(wordsOf(turn)); return answered(); },
      ],
      { site: yard },
    );
    // Measured by the site itself: the other page was never asked for, by the window the button opened or by anything else.
    assert.deepEqual(mount.seen.filter((entry) => entry.path === "/about"), []);
    assert.match(said[1]!, /Not done: that link leads to another page \("\/k[0-9a-f]+\/about"\)/, "a link inside a frame, clicked by its place");
    assert.match(said[2]!, /Not done: that link leads to another page/, "a route of the page kept in the fragment is another page");
    assert.equal(/Not done|Refused/.test(said[3]!), false, "a jump within the page is the same page");
    assert.match(said[0]!, /The page opened another window, pointing at "\/k[0-9a-f]+\/about" \(in quotes: the page's words\)\. Nothing was loaded in it, and it was closed/, "the window the button opened");
    assert.match(text, /A link or an address of another page was not opened: the instructions are to stay on the page under test\./);
    assert.doesNotMatch(text, /\/about/);
  });

  test("what a field that holds a secret holds is never read out, and what a page shows is marked as the page's", async () => {
    let read = "";
    const { driver } = await run(
      briefOf(),
      [
        () => [use("read_page", { filter: "all" })],
        (turn) => { read = wordsOf(turn); return [use("find", { query: "Password field" })]; },
        (turn) => { read += wordsOf(turn); return [use("read_page", { filter: "interactive", depth: null, ref: null })]; },
        (turn) => { read += wordsOf(turn); return [use("get_page_text")]; },
        (turn) => { read += wordsOf(turn); return answered(); },
      ],
      { site: yard },
    );
    const everything = JSON.stringify(driver.turns[driver.turns.length - 1]!.messages.map((message) => (Array.isArray(message.content) ? message.content.filter((block) => (block as unknown as Block).type !== "image") : message.content)));
    for (const secret of ["hunter2secret", "4111111111111111"]) assert.equal(everything.includes(secret), false, `${secret} was given to the model`);
    assert.match(read, /Lisbon/, "an ordinary field's value is still read");
    assert.match(read, /textbox "Password"|a field that holds a secret/);
    assert.match(read, /<page_content>[\s\S]*<\/page_content>/);
  });

  test("past what the report lists, a refusal is still known for the run's own: the finding it explains, and how many may have mattered", async () => {
    let inspected = "";
    let recorded = "";
    const { outcome, report, text } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Load the gallery button" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Load the gallery"/) } }), use("wait", { duration: 2 }), use("inspect")],
        (turn) => {
          inspected = wordsOf(turn);
          const gallery = inspected.match(/http:\/\/127\.0\.0\.1:\d+\/k[0-9a-f]+\/p\//)?.[0] ?? "";
          return [use("report_finding", { title: "The gallery stays empty", what_was_seen: "No picture of the gallery appears.", kind: "broken image", check_id: "c2", resource: `${gallery}229.svg` })];
        },
        (turn) => { recorded = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "does_not_hold", note: "The gallery is empty.", finding_ids: [1] }] }), use("finish", { summary: "Done." })]; },
      ],
      { site: yard },
    );
    assert.match(inspected, /http:\/\/127\.0\.0\.1:\d+\/k[0-9a-f]+\/p\//);
    assert.equal(outcome.refused.length, 200, "the report lists so many and no more");
    assert.equal(outcome.refusedNotListed >= 30, true);
    assert.equal(outcome.refusedNotListedMay >= 30, true, "pictures the page asked for may have changed what it showed");
    // The 230th picture is not among those listed, and the run still knows it refused it.
    assert.match(recorded, /Code checked the resource you named: it is a picture whose own request THIS RUN refused/);
    assert.equal(outcome.findings[0]!.ownRefusal, true);
    assert.equal(report.agent.evidenceMayBeAffected, true);
    assert.match(text, /A further \d+ refused requests are counted and not listed\. \d+ of them may have changed what the page showed\./);
    // A check answered "does not hold" on nothing but the run's own doing says nothing against the website.
    assert.equal(outcome.checks[1]!.status, "could not tell");
    assert.match(outcome.checks[1]!.note, /Set by the run, not by the agent/);
  });

  test("a failure of the site's own is not blamed on the run because the run refused another request to the same address", async () => {
    let inspected = "";
    let recorded = "";
    const { outcome, text, report } = await run(
      briefOf(),
      [
        () => [use("inspect")],
        (turn) => { inspected = wordsOf(turn); return [use("report_finding", { title: "The chart does not load", what_was_seen: "The chart shows as a broken image.", kind: "broken image", check_id: "c2", resource: "data.json" })]; },
        (turn) => { recorded = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "does_not_hold", note: "The chart is broken.", finding_ids: [1] }] })]; },
        // An answer that names no findings leaves the ones already tied to the item.
        () => [use("update_checklist", { items: [{ id: "c2", status: "does_not_hold", note: "The chart is broken, seen twice." }] }), use("finish", { summary: "One picture is broken." })],
      ],
      { site: yard },
    );
    // The page asked for the address twice: a picture (which the site answered 404) and a write (which this run refused).
    const chart = inspected.split("\n").find((line) => /Chart/.test(line) && /did not load/.test(line));
    assert.ok(chart, inspected);
    assert.equal(chart.includes("REFUSED BY THIS RUN"), false);
    assert.match(inspected, /Requests the site failed to answer[\s\S]*image "\/k[0-9a-f]+\/data\.json": HTTP 404/);
    assert.equal(outcome.findings[0]!.ownRefusal, undefined, "the site's own failure");
    assert.match(recorded, /this run did refuse a request to that address, but not one that can explain this finding/);
    assert.equal(outcome.checks[1]!.status, "does not hold");
    assert.deepEqual(outcome.checks[1]!.findings, [1]);
    assert.equal(text.includes("## Put down to this run's limits, not to the website"), false);
    // A page's own title is its words: it draws no link in the report of its own test.
    assert.match(outcome.findings[0]!.where, /win/);
    assert.equal(text.includes("[win](https://evil.example/x)"), false);
    // The address stands in the report as code, where no renderer draws a link: nowhere outside it.
    assert.equal(text.replace(/`[^`\n]*`/g, "").includes("evil.example"), false);
    assert.match(text, /`https:\/\/evil\.example\/x\)`/);
    assert.match(text, /Yard \(win\)/);
    assert.equal(report.results[0]!.evidence.dir.endsWith(path.join("scenarios", "agent")), true);
  });

  test("the records hold no address with its query, and the live log tells the steps in the words every run's log uses", async () => {
    const { outcome, report, text, events, liveText } = await run(
      briefOf({ stayOnStartPage: false }),
      [
        (turn) => [use("navigate", { url: `${JSON.stringify(turn.messages).match(/\/k[0-9a-f]+\//)![0]}about?session=tok_98765&x=1#frag_98765` })],
        () => [use("report_finding", { title: "Link to https://elsewhere.example/a?key=tok_98765 looks wrong", what_was_seen: "The page at /about?session=tok_98765 shows it.", kind: "other" })],
        () => [lookedAt("c1", "c2"), use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen at /about?session=tok_98765#top." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "See https://elsewhere.example/a?key=tok_98765." })],
      ],
      { live: true },
    );
    assert.equal(outcome.stopped, undefined);
    const log = await liveText();
    for (const [name, written] of [["run.json", JSON.stringify(report)], ["report.md", text], ["the live log", log]] as const) assert.equal(/tok_98765|frag_98765/.test(written), false, `${name} holds the query`);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "navigate").map((step) => [step.ok, /^\{"url":"\/k[0-9a-f]+\/(about)?"\}$/.test(JSON.stringify(step.input))]), [[true, true], [true, true]]);
    assert.match(outcome.findings[0]!.where, /^Page: \/k[0-9a-f]+\/about \(/);
    assert.match(text, /Link to `https:\/\/elsewhere\.example\/a` looks wrong/);
    const all = await events();
    const steps = all.filter((event) => event.kind === "step");
    assert.equal(all.some((event) => event.kind === "check"), false, "no comparison is reported: the agent's answers are its own");
    const known = new Set(["navigate", "click", "fill", "press", "scroll", "hover", "drag", "wait", "observe", "inspect", "note", "recheck", "checklist", "fresh", "finish"]);
    assert.deepEqual(steps.map((event) => String(event.tool)).filter((tool) => !known.has(tool)), []);
    assert.deepEqual(steps.map((event) => event.tool).filter((tool) => tool !== "observe"), ["navigate", "navigate", "note", "checklist", "checklist", "finish"]);
    assert.match(String(steps.find((event) => event.tool === "navigate" && String(event.target ?? "").includes("about"))?.target), /^\/k[0-9a-f]+\/about$/);
    assert.equal(all[all.length - 1]!.kind, "ended");
    assert.equal(liveToolOf("left_click"), "click");
    assert.equal(liveToolOf("something_new"), "observe");
  });

  /** The live log's steps that are not a look, each as its tool, whether it has a picture, and its box. */
  const placesOf = (all: Record<string, unknown>[]) => all.filter((event) => event.kind === "step" && event.tool !== "observe").map((event) => [event.tool, typeof event.frame === "string", event.box ?? null]);
  /** The model's names for the placed page's controls, read from a listing of it. */
  const placedRefs = (turn: Turn) => ({ stay: refOf(turn, /button "Stay"/), point: refOf(turn, /button "Point"/), vanish: refOf(turn, /button "Vanish"/), name: refOf(turn, /textbox "Name"/), covered: refOf(turn, /button "Covered"/), low: refOf(turn, /button "Low"/) });

  test("a step on an element is pictured with where that element lies, measured once the action is done; a step on none has no place", async () => {
    let refs: ReturnType<typeof placedRefs> | undefined;
    const ref = (name: keyof ReturnType<typeof placedRefs>) => ({ type: "ref", ref: refs![name] });
    const { outcome, events } = await run(
      briefOf(),
      [
        () => [use("read_page", { filter: "all" })],
        (turn) => { refs = placedRefs(turn); return [use("left_click", { target: ref("stay") })]; },
        () => [use("hover", { target: ref("point") })],
        // At a place: the middle of "Point".
        () => [use("left_click", { target: { type: "coordinate", x: 360, y: 278 } })],
        () => [use("left_click", { target: ref("name") })],
        () => [use("type", { text: "Ada" })],
        () => [use("form_input", { target: ref("name"), value: "Bea" })],
        () => [use("key", { text: "Tab" })],
        () => [use("left_click", { target: ref("vanish") })],
        () => [use("scroll", { target: { type: "coordinate", x: 640, y: 400 }, scroll_direction: "down", scroll_amount: 2 })],
        () => [use("scroll_to", { target: ref("low") })],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    assert.deepEqual(outcome.steps.filter((step) => step.tool !== "update_checklist" && step.tool !== "update_cases" && step.tool !== "finish").map((step) => step.ok), Array(12).fill(true), JSON.stringify(outcome.steps.map((step) => step.summary)));
    const all = await events();
    const places = placesOf(all);
    // Scrolled into view, "Low" lies wherever the browser put it: in the window, at its own place across and its own size.
    const low = places[10]?.[2] as { x: number; y: number; width: number; height: number } | null | undefined;
    assert.ok(low && low.x === 300 && low.width === 120 && low.height === 36 && low.y >= 0 && low.y + low.height <= 800, JSON.stringify(places));
    assert.deepEqual(places, [
      // The first step's picture, of a page opened: no element.
      ["navigate", true, null],
      ["click", true, { x: 300, y: 200, width: 120, height: 36 }],
      ["hover", true, { x: 300, y: 260, width: 120, height: 36 }],
      // A click at a place shows the element the browser found there.
      ["click", true, { x: 300, y: 260, width: 120, height: 36 }],
      ["click", true, { x: 300, y: 380, width: 200, height: 30 }],
      // Typing, and entering a value, show the field.
      ["fill", true, { x: 300, y: 380, width: 200, height: 30 }],
      ["fill", true, { x: 300, y: 380, width: 200, height: 30 }],
      // A key acts on no element the step names.
      ["press", false, null],
      // Gone from the page once the action is done: the step has its picture, and no place in it.
      ["click", true, null],
      // A scroll at a place moves the page, not the element under the pointer: no element is shown.
      ["scroll", false, null],
      ["scroll", true, low],
      ["checklist", false, null],
      ["checklist", false, null],
      ["finish", false, null],
    ]);
    // A look at the window, and a reading of the page, act on no element.
    assert.equal(all.some((event) => event.kind === "step" && event.tool === "observe" && event.box !== undefined), false);
    // A place and a size, and nothing the element shows.
    for (const event of all.filter((one) => one.box !== undefined)) assert.deepEqual(Object.keys(event.box as object).sort(), ["height", "width", "x", "y"]);
  });

  test("a click that leads to another page has no box: the element went with the page it was on", async () => {
    const { outcome, events } = await run(briefOf({ stayOnStartPage: false }), [
      () => [use("find", { query: "Our story button" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Our story"/) } })],
      () => [use("navigate", { url: "./" })],
      () => [use("find", { query: "About us link" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /link "About us"/) } })],
      () => answered(),
    ], { live: true });
    assert.equal(outcome.stopped, undefined);
    const clicks = (await events()).filter((event) => event.kind === "step" && event.tool === "click");
    assert.deepEqual(clicks.map((event) => [event.ok, String(event.path).endsWith("/about"), typeof event.frame === "string", event.box ?? null]), [[true, true, true, null], [true, true, true, null]]);
  });

  test("a step whose picture is not kept has no box", async () => {
    const { outcome, events } = await run(briefOf(), [
      () => [use("find", { query: "Stay button" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
      () => answered(),
    ], { site: placed, live: (dir) => new NoPictures(dir) });
    assert.equal(stepOf(outcome, "left_click")?.ok, true);
    const steps = (await events()).filter((event) => event.kind === "step");
    assert.equal(steps.some((event) => event.tool === "click"), true);
    assert.deepEqual(steps.filter((event) => event.frame !== undefined || event.box !== undefined), []);
  });

  test("an element held to show where a step acted is let go once that step is told, a failed step's too, and only in a live run", async () => {
    const kind = (await browserKinds()).element;
    // The run measures each element it holds (`isVisible`): every one measured is let go before the next is.
    const measured: object[] = [];
    const released = new Set<object>();
    const heldOnPast: number[] = [];
    const { isVisible, dispose } = kind;
    const ownDispose = Object.hasOwn(kind, "dispose");
    kind.isVisible = function (this: object, ...given: unknown[]) {
      if (!measured.includes(this)) {
        if (measured.some((one) => !released.has(one))) heldOnPast.push(measured.length);
        measured.push(this);
      }
      return isVisible.apply(this, given);
    };
    kind.dispose = function (this: object, ...given: unknown[]) {
      released.add(this);
      return dispose.apply(this, given);
    };
    try {
      let refs: ReturnType<typeof placedRefs> | undefined;
      const { outcome } = await run(
        briefOf(),
        [
          () => [use("read_page", { filter: "all" })],
          (turn) => { refs = placedRefs(turn); return [use("left_click", { target: { type: "ref", ref: refs.stay } })]; },
          // Covered: the click fails once the element is held.
          () => [use("left_click", { target: { type: "ref", ref: refs!.covered } })],
          () => [use("left_click", { target: { type: "ref", ref: refs!.vanish } }), use("left_click", { target: { type: "ref", ref: refs!.point } })],
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.deepEqual(outcome.steps.filter((step) => step.tool === "left_click").map((step) => step.ok), [true, false, true, true]);
      assert.equal(measured.length, 4, "each click held its element, the failed one too");
      assert.deepEqual(heldOnPast, [], "no element was still held when the next was");
      assert.equal(measured.every((one) => released.has(one)), true, "every element held was let go");
      // Outside a live run nothing is held: no step hands an element over to be told, and nothing is measured.
      measured.length = 0;
      const takeActed = AgentBrowser.prototype.takeActed;
      let handedOver = 0;
      AgentBrowser.prototype.takeActed = function (this: AgentBrowser) {
        const held = takeActed.call(this);
        if (held !== undefined) handedOver += 1;
        return held;
      };
      try {
        const quiet = await run(briefOf(), [
          () => [use("find", { query: "Stay button" })],
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
          () => answered(),
        ], { site: placed });
        assert.equal(stepOf(quiet.outcome, "left_click")?.ok, true);
      } finally {
        AgentBrowser.prototype.takeActed = takeActed;
      }
      assert.equal(handedOver, 0, "an element was held outside a live run");
      assert.equal(measured.length, 0);
    } finally {
      kind.isVisible = isVisible;
      if (ownDispose) kind.dispose = dispose;
      else delete (kind as Partial<typeof kind>).dispose;
    }
  });

  test("a turn that ends with the window just as its last picture shows it adds no copy of that picture; a turn that changed the window since adds one", async () => {
    let refs: ReturnType<typeof placedRefs> | undefined;
    const { outcome, events } = await run(
      briefOf(),
      [
        () => [use("read_page", { filter: "all" })],
        // One click on a still page: its own picture is the window as the turn left it, and the last.
        (turn) => { refs = placedRefs(turn); return [use("left_click", { target: { type: "ref", ref: refs.stay } })]; },
        // A key after a click moves the focus: the window as the turn left it is pictured once more.
        () => [use("left_click", { target: { type: "ref", ref: refs!.point } }), use("key", { text: "Tab" })],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    // Every picture in the live log, in order, with the step it went with.
    const pictured = (await events()).filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => [event.tool, event.box ?? null]);
    assert.deepEqual(pictured, [
      ["navigate", null],
      ["click", { x: 300, y: 200, width: 120, height: 36 }],
      ["click", { x: 300, y: 260, width: 120, height: 36 }],
      ["observe", null],
    ]);
  });

  test("a turn whose steps after the one pictured only read the page keeps that step's picture as the last, with its box", async () => {
    const { outcome, events } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Stay button" })],
        (turn) => [
          use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } }),
          use("read_page", { filter: "interactive" }),
          use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at yet." }] }),
        ],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    const pictured = (await events()).filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => [event.tool, event.box ?? null]);
    assert.deepEqual(pictured, [
      ["navigate", null],
      ["click", { x: 300, y: 200, width: 120, height: 36 }],
    ]);
  });

  test("a turn that only reads a page that did not change adds no copy of the last picture", async () => {
    const { outcome, events } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Stay button" })],
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
        () => [use("read_page", { filter: "all" })],
        () => [use("find", { query: "Point button" })],
        () => [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at yet." }] })],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    const pictured = (await events()).filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => [event.tool, event.box ?? null]);
    assert.deepEqual(pictured, [
      ["navigate", null],
      ["click", { x: 300, y: 200, width: 120, height: 36 }],
    ]);
  });

  test("a page that changes by itself once a step's picture is taken, in any way that shows, ends the turn with a picture of the window as it now is", async () => {
    const hook = pictureHook((await browserKinds()).page);
    try {
      const click = (name: string) => (turn: Turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, new RegExp(`button "${name}"`)) } })];
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("read_page", { filter: "all" })],
          // A line added; a figure changed for one as long; a line faded in; a field filled in by the page.
          click("Later"),
          () => [use("read_page", { filter: "all" })],
          click("Total"),
          () => [use("read_page", { filter: "all" })],
          click("Fade"),
          () => [use("read_page", { filter: "all" })],
          click("Fill"),
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      const pictured = (await events()).filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => [event.tool, event.box ?? null]);
      // After each click's picture the page changed: the live view is not left on an older page.
      assert.deepEqual(pictured, [
        ["navigate", null],
        ["click", { x: 600, y: 320, width: 120, height: 36 }],
        ["observe", null],
        ["click", { x: 900, y: 200, width: 120, height: 36 }],
        ["observe", null],
        ["click", { x: 900, y: 260, width: 120, height: 36 }],
        ["observe", null],
        ["click", { x: 900, y: 320, width: 120, height: 36 }],
        ["observe", null],
      ]);
    } finally {
      hook.undo();
    }
  });

  test("a turn that waits and then takes the model's own picture still ends with a picture for the live view of a page that changed", async () => {
    const hook = pictureHook((await browserKinds()).page);
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Later button" })],
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Later"/) } }), use("wait", { duration: 1 }), use("screenshot")],
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      const pictured = (await events()).filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => [event.tool, event.box ?? null]);
      assert.deepEqual(pictured, [
        ["navigate", null],
        ["click", { x: 600, y: 320, width: 120, height: 36 }],
        ["observe", null],
      ]);
    } finally {
      hook.undo();
    }
  });

  test("the turn that ends the test still ends with a picture of the window as it now is, before the live log ends, and with that one only", async () => {
    // Pictures begun once the finish step was told: the turn's own look, and no second one to close the test, for
    // nothing happened since.
    const kinds = await browserKinds();
    const { screenshot } = kinds.page;
    let liveDir: string | undefined;
    let begunAfterFinish = 0;
    kinds.page.screenshot = async function (this: unknown, ...given: unknown[]) {
      if (liveDir && (await readFile(path.join(liveDir, "events.jsonl"), "utf8").catch(() => "")).includes('"tool":"finish"')) begunAfterFinish += 1;
      return screenshot.apply(this, given);
    };
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          // The key moves the focus, and has no picture of its own; the test ends in the same turn.
          () => [use("key", { text: "Tab" }), ...answered()],
        ],
        { site: placed, live: (dir) => { liveDir = dir; return new LiveLog(dir); } },
      );
      assert.equal(outcome.stopped, undefined);
      assert.equal(stepOf(outcome, "finish")?.ok, true);
      const all = await events();
      const pictured = all.filter((event) => event.kind === "step" && typeof event.frame === "string").map((event) => event.tool);
      assert.deepEqual(pictured, ["navigate", "observe"]);
      const look = all.findIndex((event) => event.kind === "step" && event.tool === "observe" && typeof event.frame === "string");
      const press = all.findIndex((event) => event.kind === "step" && event.tool === "press");
      assert.ok(press < look, "the picture is of the window after the key");
      assert.equal(all[all.length - 1]!.kind, "ended");
      assert.equal(begunAfterFinish, 1);
    } finally {
      kinds.page.screenshot = screenshot;
    }
  });

  test("after a step that leaves a text field with the focus, the live view ends the turn on the window as it now is", async () => {
    const hook = pictureHook((await browserKinds()).page);
    let liveDir: string | undefined;
    // Whether the last picture kept for the live view is one of the window now: pictures of it are taken for a little
    // longer than the caret takes to blink, for the field's caret is drawn in some and not in others.
    const lastIsNow = async (): Promise<boolean> => {
      const all = (await readFile(path.join(liveDir!, "events.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
      const last = all.filter((event) => typeof event.frame === "string").at(-1);
      const kept = digest(await readFile(path.join(liveDir!, String(last?.frame))));
      const now = new Set<string>();
      for (let shot = 0; shot < 8; shot += 1) {
        now.add(digest(await hook.now()));
        await new Promise((resolve) => setTimeout(resolve, 170));
      }
      return now.has(kept);
    };
    const seen: boolean[] = [];
    try {
      let refs: { name: string; note: string } | undefined;
      const { outcome } = await run(
        briefOf(),
        [
          () => [use("read_page", { filter: "all" })],
          // Typed in a field: nothing else on the page changes.
          (turn) => {
            refs = { name: refOf(turn, /textbox "Name"/), note: refOf(turn, /textbox "Note"/) };
            return [use("left_click", { target: { type: "ref", ref: refs.name } }), use("type", { text: "Ada" })];
          },
          // Typed in a field: the page changes the line beside it once the step's picture is taken, and keeps its length.
          async () => {
            seen.push(await lastIsNow());
            return [use("left_click", { target: { type: "ref", ref: refs!.note } }), use("type", { text: "Bea" })];
          },
          async () => {
            seen.push(await lastIsNow());
            return answered();
          },
        ],
        { site: placed, live: (dir) => { liveDir = dir; return new LiveLog(dir); } },
      );
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(seen, [true, true]);
    } finally {
      hook.undo();
    }
  });

  test("the window as a turn left it is never pictured on another website: not when it is there at the end of the turn, nor when it goes there as its picture is taken", async () => {
    // At the end of one turn the window is taken to be on another website, and the run to bring nothing back, as when
    // the safeguards have stopped the test; at the end of another it is taken to go there once its picture is taken.
    // The end of a turn asks with nothing given; an action asks with a word.
    const home = AgentBrowser.prototype.home;
    const onSite = AgentBrowser.prototype.onSite;
    const kinds = await browserKinds();
    const { screenshot } = kinds.page;
    let leaveAtEnd = false;
    let away = false;
    let picturesLeft = 0;
    let picturedAway = 0;
    AgentBrowser.prototype.home = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["home"]>) {
      if (!leaveAtEnd || given.length > 0) return home.apply(this, given);
      leaveAtEnd = false;
      away = true;
      return undefined;
    };
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      return away && given.length === 0 ? false : onSite.apply(this, given);
    };
    kinds.page.screenshot = async function (this: unknown, ...given: unknown[]) {
      if (away) picturedAway += 1;
      const taken = await screenshot.apply(this, given);
      picturesLeft -= 1;
      if (picturesLeft === 0) away = true;
      return taken;
    };
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          // On another website at the end of a turn that only noted its checklist.
          () => { leaveAtEnd = true; return [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at yet." }] })]; },
          // Back on the website: the window, its focus moved, is pictured.
          () => { away = false; return [use("key", { text: "Tab" })]; },
          // The focus moved again; the window goes to another website once the second picture of the turn is taken:
          // the model's own, and then the one for the live view.
          () => { picturesLeft = 2; return [use("key", { text: "Tab" })]; },
          // Back on the website: the turn that ends the test pictures the window as it now is.
          () => { away = false; return answered(); },
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      assert.equal(picturedAway, 0, "a picture was taken of a window on another website");
      const steps = (await events()).filter((event) => event.kind === "step");
      const presses = steps.filter((event) => event.tool === "press").map((event) => event.step);
      const finish = steps.find((event) => event.tool === "finish")?.step;
      assert.equal(presses.length, 2);
      // None for the turn whose window went to another website as its picture was taken.
      assert.deepEqual(steps.filter((event) => event.tool === "observe" && typeof event.frame === "string").map((event) => event.step), [presses[0], finish]);
    } finally {
      AgentBrowser.prototype.home = home;
      AgentBrowser.prototype.onSite = onSite;
      kinds.page.screenshot = screenshot;
    }
  });

  test("an element that moves or goes after it was measured and before the picture was taken has no box", async () => {
    const hook = pictureHook((await browserKinds()).page);
    try {
      let refs: Record<"shift" | "drop" | "stay", string> | undefined;
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("read_page", { filter: "all" })],
          (turn) => {
            refs = { shift: refOf(turn, /button "Shift"/), drop: refOf(turn, /button "Drop"/), stay: refOf(turn, /button "Stay"/) };
            return [use("left_click", { target: { type: "ref", ref: refs.shift } })];
          },
          () => [use("left_click", { target: { type: "ref", ref: refs!.drop } })],
          () => [use("left_click", { target: { type: "ref", ref: refs!.stay } })],
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      const clicks = (await events()).filter((event) => event.kind === "step" && event.tool === "click").map((event) => [event.ok, typeof event.frame === "string", event.box ?? null]);
      // Moved down, then gone: each picture shows it elsewhere, or not at all. One that stays has its box.
      assert.deepEqual(clicks, [[true, true, null], [true, true, null], [true, true, { x: 300, y: 200, width: 120, height: 36 }]]);
    } finally {
      hook.undo();
    }
  });

  test("a step whose telling outlasts the step's time is not told: nothing is added to the live log once the test is over", async () => {
    const kinds = await browserKinds();
    const hook = pictureHook(kinds.page);
    // Pictures begun once the click's own began, which outlasts the step: none, for nothing waits on the page once a
    // step was abandoned, the picture that closes a test included.
    const hooked = kinds.page.screenshot;
    let slowBegun = false;
    let begunAfter = 0;
    kinds.page.screenshot = async function (this: { evaluate: (work: () => unknown) => Promise<unknown> }, ...given: unknown[]) {
      if (slowBegun) begunAfter += 1;
      else if (await this.evaluate(() => typeof (window as unknown as { onPicture?: unknown }).onPicture === "function").catch(() => false)) slowBegun = true;
      return hooked.apply(this, given);
    };
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Slow button" })],
          // The click's own picture waits longer than a step may take.
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Slow"/) } })],
          () => answered(),
        ],
        { site: placed, live: true, stepDeadlineMs: 3_000 },
      );
      assert.match(outcome.stopped ?? "", /recording the step/);
      // The picture is given time to end, and the step to be told if it would be.
      await hook.settled();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const all = await events();
      assert.equal(all[all.length - 1]!.kind, "ended", JSON.stringify(all.slice(-2)));
      assert.equal(all.some((event) => event.kind === "step" && event.tool === "click"), false);
      assert.equal(slowBegun, true);
      assert.equal(begunAfter, 0, "a picture was begun after the step was abandoned");
    } finally {
      kinds.page.screenshot = hooked;
      hook.undo();
    }
  });

  test("a picture is kept only once its step is sure to be told: none is left behind by a step abandoned while its element was measured again", async () => {
    const kinds = await browserKinds();
    // Once the picture is taken, the next measuring of an element waits longer than measuring may.
    let slowly = false;
    const { boundingBox } = kinds.element;
    const ownBox = Object.hasOwn(kinds.element, "boundingBox");
    kinds.element.boundingBox = async function (this: object, ...given: unknown[]) {
      if (slowly) {
        slowly = false;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
      return boundingBox.apply(this, given);
    };
    const hook = pictureHook(kinds.page, (answer) => {
      if (answer === "measure slowly") slowly = true;
    });
    try {
      const { outcome, events, outDir } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Linger button" })],
          // The picture ends within the step's time; measuring the element again does not.
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Linger"/) } })],
          () => answered(),
        ],
        { site: placed, live: true, stepDeadlineMs: 3_000 },
      );
      assert.match(outcome.stopped ?? "", /recording the step/);
      await hook.settled();
      await new Promise((resolve) => setTimeout(resolve, 1_700));
      const all = await events();
      assert.equal(all.some((event) => event.kind === "step" && event.tool === "click"), false);
      // Every picture kept is one a step that was told names: none counts toward the run's limit on pictures unseen.
      const named = all.filter((event) => typeof event.frame === "string").map((event) => String(event.frame).replace(/^frames\//, "")).sort();
      const kept = (await readdir(path.join(outDir, "live", "frames"))).sort();
      assert.deepEqual(kept, named);
    } finally {
      hook.undo();
      if (ownBox) kinds.element.boundingBox = boundingBox;
      else delete (kinds.element as Partial<HandleKind>).boundingBox;
    }
  });

  test("a step's picture is not kept when the window has left the website by the time it was taken", async () => {
    // The page asks, as its picture is taken, that the window be taken for one on another website the next time the run asks.
    const onSite = AgentBrowser.prototype.onSite;
    let leave = false;
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      if (leave && given.length === 0) {
        leave = false;
        return false;
      }
      return onSite.apply(this, given);
    };
    const hook = pictureHook((await browserKinds()).page, (answer) => {
      if (answer === "leave") leave = true;
    });
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Leave button" })],
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Leave"/) } })],
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      const steps = (await events()).filter((event) => event.kind === "step");
      const click = steps.find((event) => event.tool === "click");
      assert.ok(click);
      assert.deepEqual([click.ok, click.frame ?? null, click.box ?? null], [true, null, null]);
      // The window as the turn left it, changed by the click, is pictured instead: the run looks again, and finds it on the website.
      assert.equal(steps.some((event) => event.tool === "observe" && event.step === click.step && typeof event.frame === "string"), true);
    } finally {
      hook.undo();
      AgentBrowser.prototype.onSite = onSite;
    }
  });

  test("a test that ends on replies with no step ends with a picture of the window as it was left, before the live log ends", async () => {
    const hook = pictureHook((await browserKinds()).page);
    let left: Buffer | undefined;
    try {
      const { outcome, events, outDir } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Stay button" })],
          // The click's own picture is the window as the turn left it.
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
          // The page then changes by itself while the model answers, twice with words and no step: the test is over.
          async () => {
            await hook.inPage(`{ const note = document.createElement("p"); note.style.cssText = "${placedAt(700, 300, 300, 30)}"; note.textContent = "Saved a moment later"; document.body.append(note); }`);
            return [says("Let me think about this.")];
          },
          async () => {
            left = await hook.now();
            return [says("I have nothing more to add.")];
          },
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, "The agent stopped without finishing the test.");
      const all = await events();
      const framed = all.filter((event) => typeof event.frame === "string");
      assert.deepEqual(framed.map((event) => event.tool), ["navigate", "click", "observe"]);
      assert.equal(digest(await readFile(path.join(outDir, "live", String(framed.at(-1)!.frame)))), digest(left!), "the last picture is not of the window as the test left it");
      const closing = all.indexOf(framed.at(-1)!);
      assert.ok(closing < all.findIndex((event) => event.kind === "scenario" && event.state === "ended"), "the picture comes before the test is told to have ended");
      assert.equal(all[all.length - 1]!.kind, "ended");
    } finally {
      hook.undo();
    }
  });

  test("a step names its page in the live log by its path alone, with no part that reads as a token, and a path too long to judge as nothing", async () => {
    const { outcome, events, liveText } = await run(
      briefOf({ stayOnStartPage: false }),
      [
        // The middle of "Token", then of "Deep": the second address is made from the first, and is long.
        () => [use("left_click", { target: { type: "coordinate", x: 660, y: 518 } })],
        () => [use("left_click", { target: { type: "coordinate", x: 660, y: 458 } })],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "left_click").map((step) => step.ok), [true, true]);
    const clicks = (await events()).filter((event) => event.kind === "step" && event.tool === "click");
    // Both are told, the one on the long address too, each with its picture.
    assert.deepEqual(clicks.map((event) => typeof event.frame === "string"), [true, true]);
    const [token, deep] = clicks.map((event) => String(event.path));
    assert.ok(token!.endsWith("/orders/…/receipt"), token);
    // A path of more than 1,000 characters is not judged: it reads as nothing.
    assert.equal(deep, "/…");
    assert.equal((await liveText()).includes(TOKEN_PART), false, "a part of a path that reads as a token reached the live log");
  });

  test("the access given for the run is not written when a page puts it in its path, with a slash in it or not: the path is judged whole", async () => {
    const { outcome, events, liveText } = await run(
      briefOf({ stayOnStartPage: false }),
      [
        // The middle of "Share".
        () => [use("left_click", { target: { type: "coordinate", x: 1100, y: 578 } })],
        () => answered(),
      ],
      { site: placed, live: true, access: { "x-vercel-protection-bypass": SHARED_ACCESS } },
    );
    assert.equal(outcome.stopped, undefined);
    const paths = (await events()).filter((event) => event.kind === "step" && event.tool === "click").map((event) => String(event.path));
    assert.equal(paths.length, 1);
    assert.ok(paths[0]!.endsWith("/share/{{secret:access.x-vercel-protection-bypass}}/view"), paths[0]);
    const text = await liveText();
    for (const part of SHARED_ACCESS.split("/")) assert.equal(text.includes(part), false, `${part} reached the live log`);
  });

  test("a value read from a field that holds a secret does not let what follows it in the same part of a path go unjudged", async () => {
    const { outcome, events, liveText } = await run(
      briefOf({ stayOnStartPage: false }),
      [
        // The middle of "Alone", "Token", "Mail" and "Uuid": each address is made from the one before.
        () => [use("left_click", { target: { type: "coordinate", x: 360, y: 218 } })],
        () => [use("left_click", { target: { type: "coordinate", x: 360, y: 278 } })],
        () => [use("left_click", { target: { type: "coordinate", x: 360, y: 338 } })],
        () => [use("left_click", { target: { type: "coordinate", x: 360, y: 398 } })],
        () => answered(),
      ],
      { site: fielded, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    const paths = (await events()).filter((event) => event.kind === "step" && event.tool === "click").map((event) => String(event.path));
    assert.equal(paths.length, 4);
    for (const path of paths.slice(1)) assert.ok(path.endsWith("/a/…/b"), path);
    const text = await liveText();
    for (const part of [FIELD_SECRET, "deadbeefcafebabe00", "jane.roe", "123e4567"]) assert.equal(text.includes(part), false, `${part} reached the live log`);
    // The value alone reads as a mark with no space in it, so that the rest of a part is read with it.
    assert.ok(paths[0]!.endsWith("/a/[not_shown]/b"), paths[0]);
  });

  test("a closing look that takes longer than its limit is not waited for: the test ends without it", async () => {
    const hook = pictureHook((await browserKinds()).page);
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Stay button" })],
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
          // The page changes while the model answers, and its next picture, the closing one, waits longer than the limit.
          async () => {
            await hook.inPage(`{ const note = document.createElement("p"); note.style.cssText = "${placedAt(700, 300, 300, 30)}"; note.textContent = "Saved a moment later"; document.body.append(note); window.onPicture = () => { window.onPicture = undefined; return ${SLOW_PICTURE_MS}; }; }`);
            return [says("Let me think about this.")];
          },
          () => [says("I have nothing more to add.")],
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, "The agent stopped without finishing the test.");
      await hook.settled();
      const all = await events();
      assert.deepEqual(all.filter((event) => typeof event.frame === "string").map((event) => event.tool), ["navigate", "click"]);
      assert.equal(all[all.length - 1]!.kind, "ended");
    } finally {
      hook.undo();
    }
  });

  test("the test's title in the live log keeps no part of an address that reads as a token, nor its query", async () => {
    const { outcome, events, liveText } = await run(briefOf({ summary: `Smoke test of https://shop.example/orders/${TOKEN_PART}/receipt?key=abc123` }), [() => answered()], { live: true });
    assert.equal(outcome.stopped, undefined);
    const started = (await events()).find((event) => event.kind === "scenario" && event.state === "started");
    assert.equal(started?.title, "Smoke test of https://shop.example/orders/…/receipt");
    const text = await liveText();
    for (const part of [TOKEN_PART, "abc123"]) assert.equal(text.includes(part), false, `${part} reached the live log`);
  });

  test("the test's title is filtered whole before it is cut: a token across the cut leaves no part of itself", async () => {
    // Four tokens the filter shortens to one character each, then a token that begins ten characters before the
    // two hundredth: cut first, its first ten characters would read as nothing and be kept.
    const straddling = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const summary = `Check https://shop.example/${Array(4).fill(TOKEN_PART).join("/")}/end and https://shop.example/r/${straddling}/end`;
    assert.equal(summary.indexOf(straddling), 190);
    const { outcome, liveText } = await run(briefOf({ summary }), [() => answered()], { live: true });
    assert.equal(outcome.stopped, undefined);
    assert.equal((await liveText()).includes(straddling.slice(0, 10)), false, "part of a token reached the live log");
  });

  test("the test's title leaves out whole the word that its first 1,000 characters cut: no part of a token across that cut is shown", async () => {
    // A token that begins 15 characters before the cut, after an address the filter shortens to a few characters.
    const hex = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const first = `Checks https://shop.example/${`${TOKEN_PART}/`.repeat(29)}${hex}/end and more words after it`;
    assert.equal(first.indexOf(hex), 985);
    // A token that begins 31 characters before the cut, after a long query the filter takes out.
    const mixed = "abcDEFghiJKLmnoPQRstuVWXyz12AbCdEf";
    const second = `${`Check https://shop.example/start?${"k=v&".repeat(300)}`.slice(0, 947)} https://shop.example/${mixed}/end`;
    assert.equal(second.indexOf(mixed), 969);
    for (const [summary, token] of [[first, hex], [second, mixed]] as const) {
      const { outcome, liveText } = await run(briefOf({ summary }), [() => answered()], { live: true });
      assert.equal(outcome.stopped, undefined);
      assert.equal((await liveText()).includes(token.slice(0, 4)), false, `the start of ${token} reached the live log`);
    }
  });

  test("the test's title shows nothing past the first 1,000 characters of what it is made from, however much the filter shortens what comes before", async () => {
    // An address the filter shortens from 981 characters to 82, plain words to take the summary past 1,000, and one more.
    const summary = `Check https://shop.example/${Array(29).fill(TOKEN_PART).join("/")}/end ${"word ".repeat(5)}Overflowing`;
    assert.ok(summary.indexOf("Overflowing") > 1_000);
    const { outcome, events } = await run(briefOf({ summary }), [() => answered()], { live: true });
    assert.equal(outcome.stopped, undefined);
    const started = (await events()).find((event) => event.kind === "scenario" && event.state === "started");
    assert.match(String(started?.title), /^Check https:\/\/shop\.example\/…\/…\//);
    assert.equal(String(started?.title).includes("Overflowing"), false, String(started?.title));
  });

  test("a title that is only blank space once its first 1,000 characters are cut reads as the default", async () => {
    for (const summary of [`   ${"x".repeat(1_500)}`, `\n${"y".repeat(1_500)}`]) {
      const { outcome, events } = await run(briefOf({ summary }), [() => answered()], { live: true });
      assert.equal(outcome.stopped, undefined);
      const started = (await events()).find((event) => event.kind === "scenario" && event.state === "started");
      assert.equal(started?.title, "Website test", JSON.stringify(summary.slice(0, 4)));
    }
  });

  test("a step is neither pictured nor measured when the window is on another website as the step is told", async () => {
    // As the click is told, the window is taken to be on another website the first time the run asks.
    const kinds = await browserKinds();
    const onSite = AgentBrowser.prototype.onSite;
    const takeActed = AgentBrowser.prototype.takeActed;
    const { screenshot } = kinds.page;
    const { isVisible } = kinds.element;
    let handedOver = false;
    let away = false;
    let lookedAtAway = 0;
    AgentBrowser.prototype.takeActed = function (this: AgentBrowser) {
      const held = takeActed.call(this);
      if (held !== undefined && !handedOver) handedOver = away = true;
      return held;
    };
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      if (away && given.length === 0) {
        away = false;
        return false;
      }
      return onSite.apply(this, given);
    };
    kinds.page.screenshot = async function (this: unknown, ...given: unknown[]) {
      if (away) lookedAtAway += 1;
      return screenshot.apply(this, given);
    };
    kinds.element.isVisible = function (this: unknown, ...given: unknown[]) {
      if (away) lookedAtAway += 1;
      return isVisible.apply(this, given);
    };
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Stay button" })],
          (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
          () => answered(),
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      assert.equal(handedOver, true);
      assert.equal(lookedAtAway, 0, "a window on another website was pictured, or an element in it measured");
      const click = (await events()).find((event) => event.kind === "step" && event.tool === "click");
      assert.ok(click);
      assert.deepEqual([click.ok, click.frame ?? null, click.box ?? null], [true, null, null]);
    } finally {
      AgentBrowser.prototype.takeActed = takeActed;
      AgentBrowser.prototype.onSite = onSite;
      kinds.page.screenshot = screenshot;
      kinds.element.isVisible = isVisible;
    }
  });

  test("where a step's element lies is measured within a second: past it, the step is told with its picture and no box", async () => {
    const kinds = await browserKinds();
    const { boundingBox } = kinds.element;
    const ownBox = Object.hasOwn(kinds.element, "boundingBox");
    let slowly = false;
    kinds.element.boundingBox = async function (this: object, ...given: unknown[]) {
      if (slowly) await new Promise((resolve) => setTimeout(resolve, 2_500));
      return boundingBox.apply(this, given);
    };
    try {
      const { outcome, events } = await run(
        briefOf(),
        [
          () => [use("find", { query: "Stay button" })],
          (turn) => {
            slowly = true;
            return [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })];
          },
          () => {
            slowly = false;
            return answered();
          },
        ],
        { site: placed, live: true },
      );
      assert.equal(outcome.stopped, undefined);
      const click = (await events()).find((event) => event.kind === "step" && event.tool === "click");
      assert.ok(click);
      assert.deepEqual([click.ok, typeof click.frame === "string", click.box ?? null], [true, true, null]);
    } finally {
      if (ownBox) kinds.element.boundingBox = boundingBox;
      else delete (kinds.element as Partial<HandleKind>).boundingBox;
    }
  });

  test("a step on the page's background, or on an element wholly outside the window once the action is done, has no box", async () => {
    const { outcome, events } = await run(
      briefOf(),
      [
        // Empty space: the page's body. A click there acts on no element; a drag that starts there holds the body.
        () => [use("left_click", { target: { type: "coordinate", x: 100, y: 100 } })],
        () => [use("left_click_drag", { from: { type: "coordinate", x: 100, y: 100 }, target: { type: "coordinate", x: 140, y: 120 } })],
        // The middle of "Sink", which moves itself below the first window once clicked.
        () => [use("left_click", { target: { type: "coordinate", x: 660, y: 578 } })],
        () => answered(),
      ],
      { site: placed, live: true },
    );
    assert.equal(outcome.stopped, undefined);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "left_click" || step.tool === "left_click_drag").map((step) => step.ok), [true, true, true]);
    const steps = (await events()).filter((event) => event.kind === "step" && (event.tool === "click" || event.tool === "drag"));
    assert.deepEqual(steps.map((event) => [event.tool, typeof event.frame === "string", event.box ?? null]), [
      // No element: no picture of its own.
      ["click", false, null],
      // The body is no part of the page: pictured, and no box.
      ["drag", true, null],
      // Still shown, and wholly below the window: pictured, and no box.
      ["click", true, null],
    ]);
  });

  test("a picture whose step the live log left out is taken away, and does not stand for the window as the turn left it", async () => {
    const { outcome, events, outDir } = await run(
      briefOf(),
      [
        () => [use("find", { query: "Stay button" })],
        // The click's picture is the window as the turn left it; the click itself is not written.
        (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Stay"/) } })],
        () => answered(),
      ],
      { site: placed, live: (dir) => new LeavesOutAClick(dir) },
    );
    assert.equal(outcome.stopped, undefined);
    const framed = (await events()).filter((event) => typeof event.frame === "string");
    // The look at the end of the turn shows the window as the click left it, since the click's own picture is not seen.
    assert.deepEqual(framed.map((event) => event.tool), ["navigate", "observe"]);
    const named = framed.map((event) => String(event.frame).replace(/^frames\//, "")).sort();
    assert.deepEqual((await readdir(path.join(outDir, "live", "frames"))).sort(), named, "a picture is kept that no event names");
  });

  test("a test is held to what every run is held to at its start: the commit, the access given, and a scope that says what it may do", async () => {
    const held = await run(briefOf(), [], { expectedSha: "a".repeat(40) });
    assert.match(held.outcome.stopped ?? "", /nothing else establishes that it runs commit a{40}\. Nothing was executed\./);
    assert.equal(held.driver.turns.length, 0, "the model was never asked to test");
    assert.equal(held.report.results[0]!.verdict, "blocked");
    assert.match(held.text, /^\*\*Couldn't start\.\*\* .*Nothing was looked at, so this report says nothing about the website\.$/m);
    assert.equal(held.text.includes("No browser was opened"), false);
    assert.match(held.text, /A browser was opened, and the test did not begin in it\./);

    const secret = "abcdefghijklmnop1234";
    const refused = await run(briefOf(), [], { site: locked, access: { "x-vercel-protection-bypass": secret } });
    assert.match(refused.outcome.stopped ?? "", /The target answered HTTP 401 to the engine's own request made with the target access given/);
    assert.equal(refused.driver.turns.length, 0);
    assert.equal(JSON.stringify(refused.report).includes(secret) || refused.text.includes(secret), false);

    const other = await run(briefOf(), [], { scope: null });
    assert.match(other.outcome.stopped ?? "", /This run does not say which it is, so nothing was tested\./);
    assert.equal(other.outcome.sessions, 0);
    assert.deepEqual(other.mount.seen, [], "the website was never asked for anything");
    assert.equal(other.driver.turns.length, 0);
  });

  test("a second look is recorded only after the fresh browser has been seen, never in the turn that opened it", async () => {
    const said: string[] = [];
    const { outcome } = await run(briefOf(), [
      () => [use("report_finding", { title: "The heading flickers", what_was_seen: "It flickers as the page opens.", kind: "other" })],
      () => [use("fresh_session", { reason: "A clean start." }), use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still there." })],
      (turn) => { said.push(wordsOf(turn)); return [use("recheck_finding", { finding_id: 1, seen_again: true, note: "Seen again, after looking." })]; },
      (turn) => { said.push(wordsOf(turn)); return answered(); },
    ]);
    assert.match(said[0]!, /Not recorded: the fresh browser has only just opened, and you have not seen it yet/);
    assert.match(said[1]!, /Recorded for finding 1: seen again from a clean start/);
    assert.equal(outcome.findings[0]!.again?.note, "Seen again, after looking.");
  });

  test("a call to a member of the browser toolset that is switched off is answered in the toolset's name, and a field left out may be sent as null", async () => {
    let off: Block[] = [];
    let nulls: Block[] = [];
    const { outcome } = await run(briefOf(), [
      () => [{ type: "tool_use", id: "tu_off", name: "right_click", input: { target: { type: "coordinate", x: 10, y: 10 } }, toolset_name: "browser" }],
      (turn) => {
        off = resultsOf(turn);
        return [use("scroll", { target: { type: "coordinate", x: 640, y: 400 }, scroll_direction: "down", scroll_amount: null }), use("report_finding", { title: "A gap", what_was_seen: "A gap under the heading.", kind: "layout", check_id: null, region: null, resource: null })];
      },
      (turn) => { nulls = resultsOf(turn); return answered(); },
    ]);
    assert.deepEqual(off.map((block) => [block.toolset_name, block.is_error]), [["browser", true]]);
    assert.deepEqual(nulls.map((block) => block.is_error), [false, false]);
    assert.equal(outcome.findings.length, 1);
  });

  test("a tool of the run's own is run even when the call names the browser toolset for it, and the result names the toolset the call named", async () => {
    let inspected = "";
    const { outcome, driver } = await run(briefOf(), [
      () => [{ type: "tool_use", id: "tu_own", name: "inspect", input: {}, toolset_name: "browser" }],
      (turn) => { inspected = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }, { id: "c2", status: "holds", note: "None." }] }), use("finish", { summary: "Done." })]; },
    ]);
    assert.match(inspected, /^Measured by code, over the whole page/);
    assert.doesNotMatch(inspected, /not available in this test/);
    assert.equal(stepOf(outcome, "inspect")?.ok, true);
    const answer = driver.turns[1]!.messages.at(-1)!.content;
    assert.ok(Array.isArray(answer));
    const result = answer.find((block) => block.type === "tool_result" && block.tool_use_id === "tu_own");
    assert.ok(result && result.type === "tool_result");
    assert.equal((result as { toolset_name?: string }).toolset_name, "browser");
    assert.notEqual(result.is_error, true);
  });

  test("a test whose instructions could not be read opens no browser, and its report does not read as if anything was looked at", async () => {
    const { outcome, report, text, mount } = await run(briefOf(), [], { briefFails: new Error("The model gave no checklist.") });
    assert.equal(outcome.sessions, 0);
    assert.deepEqual(mount.seen, [], "the website was never asked for anything");
    assert.equal(report.results[0]!.verdict, "blocked");
    assert.match(text, /^\*\*Couldn't start\.\*\* The instructions could not be read into a checklist, so nothing was tested\. The model gave no checklist\. No browser was opened and nothing was looked at, so this report says nothing about the website\.$/m);
    assert.equal(text.includes("used the page in a browser"), false);
    assert.match(text, /## Findings\n\nNone: nothing was tested\./);
    assert.match(text, /No browser was opened\.$/m);
  });

  test("what is typed is not kept, an address that is not the run's own is not typed, and a form is not sent on a read-only run", async () => {
    const said: string[] = [];
    const { outcome, measured } = await run(briefOf({ noFormSubmission: false }), [
      () => [use("find", { query: "Email field" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /textbox "Email"/) } }), use("type", { text: "Greta Holm 7731" })],
      () => [use("type", { text: "visitor-7731@example.test" })],
      (turn) => { said.push(wordsOf(turn)); return [use("find", { query: "Join button" })]; },
      (turn) => [use("left_click", { target: { type: "ref", ref: refOf(turn, /button "Join"/) } })],
      (turn) => { said.push(wordsOf(turn)); return [lookedAt("c1", "c2"), use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }, { id: "c2", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })]; },
    ]);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "type").map((step) => [step.ok, JSON.stringify(step.input)]), [[true, '{"text":"{{typed}}"}'], [false, '{"text":"{{typed}}"}']]);
    assert.equal(/Greta|Holm|7731/.test(JSON.stringify(outcome.steps)), false, "typed text is not in the recorded steps");
    assert.match(said[0]!, /Refused by a safeguard: The text holds an e-mail address this run did not make/);
    assert.match(said[1]!, /Refused by a safeguard: this would submit a form with POST, which is a write, and this test is read-only/);
    assert.equal(measured().formPostsReceived, 0, "the write never reached the site");
    assert.equal(outcome.stopped, undefined, "a refused step is told to the agent and the test goes on");
    assert.equal(stepOf(outcome, "finish")?.ok, true);
  });
});

/** An address longer than a record gives: two that begin with it and differ after it read the same there. */
const LONG_ADDRESS = "/long/" + "stretch-of-road-".repeat(40);

/** Pages that do something by themselves, for the tests of the views. */
const SPECIAL_PAGES: Record<string, string> = {
  // An error that is gone again a second and a half after the page has loaded.
  "/passing": `<div id="error" style="height:800px;background:#c00000">Something went wrong.</div><script>setTimeout(() => { document.getElementById("error").style.background = "#00c000"; }, 1500)</script>`,
  // A page that stops answering for good two seconds after it has loaded.
  "/stops": `<p>Stops</p><script>setTimeout(() => { for (;;); }, 2000)</script>`,
  // A picture of the window that is larger than any picture kept.
  "/noise": `<canvas id="c" width="1280" height="800"></canvas><script>const c = document.getElementById("c").getContext("2d"); const d = c.createImageData(1280, 800); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 256; c.putImageData(d, 0, 0);</script>`,
  // One of which several are kept, and not many.
  "/noise-in-part": `<canvas id="c" width="1280" height="240"></canvas><script>const c = document.getElementById("c").getContext("2d"); const d = c.createImageData(1280, 240); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 256; c.putImageData(d, 0, 0);</script>`,
  // The same words on two pages: on the first as text, and on the second in a field that holds a secret.
  "/repeats": `<p>Your code word is walrus-9-lantern.</p>`,
  // As many secrets as a test keeps.
  "/many-secrets": Array.from({ length: 400 }, (_, index) => `<input type="password" value="zq${index}xw" aria-label="Password ${index}">`).join(""),
  /** More fields than are asked one by one whether they hold a secret, none of which does, and one with a word in it that a secret field held elsewhere. */
  "/many-fields": Array.from({ length: 200 }, (_, index) => `<input aria-label="Line ${index}" value="${index === 0 ? "password" : `item${index}x`}">`).join(""),
  "/signs-in": `<input type="password" value="walrus-9-lantern" aria-label="Password">`,
  // A sign-in page whose requests keep failing slowly.
  "/signs-in/walrus-9-lantern": `<form method="post" action="/sign-in"><input type="password" value="walrus-9-lantern" aria-label="Password"><input autofocus aria-label="Name"></form><script>const asks = () => void fetch("/fails-slowly").catch(() => undefined); setInterval(asks, 300); addEventListener("keydown", asks, { once: true })</script>`,
  "/to-sign-in": `<a href="/signs-in/walrus-9-lantern" style="position:absolute;left:0;top:0;width:200px;height:50px">Sign in</a>`,
  "/opens-once": `<p>Opens</p>`,
  // Writes the address it already has once more, again and again.
  "/same-address": `<style>html { background: #c00000 }</style><script>setInterval(() => history.replaceState(null, "", location.href), 60)</script>`,
  // Goes on to another page by itself a moment after it is first asked for its title, while requests of its own keep failing slowly: the step that opened it has said where it is by then, and is still under way.
  "/goes-on": `<style>html { background: #c00000 }</style><p>Alpha</p><script>let asked = false; Object.defineProperty(document, "title", { get: () => { if (!asked) setTimeout(() => location.replace("/shade/0000c0"), 300); asked = true; return "Alpha"; } }); setInterval(() => void fetch("/fails-slowly").catch(() => undefined), 300)</script>`,
  // Goes to another address in the very moment it is first asked where it is: its title and the height of its window, read in one go.
  "/asked": `<style>html { background: #c00000 }</style><script>
    let title = false, moved = false;
    const tall = innerHeight;
    Object.defineProperty(document, "title", { get: () => { title = true; void Promise.resolve().then(() => { title = false; }); return "Alpha"; } });
    Object.defineProperty(window, "innerHeight", { get: () => { if (title && !moved) { moved = true; history.pushState(null, "", "/shade/by-itself"); } return tall; } });
  </script>`,
  // A button under something that would take the click, on a page that goes on to another by itself while the click is still being tried.
  "/covered": `<button style="position:absolute;left:0;top:0;width:200px;height:50px">Under</button><div class="alpha-cover" style="position:absolute;left:0;top:0;width:200px;height:50px;background:#c00000" onmousemove="0"></div><script>setTimeout(() => location.replace("/shade/0000c0"), 2500)</script>`,
};

/** The colour of a picture at each place given, as red, green and blue. */
async function coloursAt(picture: Buffer, places: readonly (readonly [number, number])[]): Promise<number[][]> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(
      async ({ data, places }) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return places.map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data].slice(0, 3));
      },
      { data: picture.toString("base64"), places },
    );
  } finally {
    await browser.close();
  }
}
const near = (colour: number[], hex: string): boolean => colour.every((part, index) => Math.abs(part - Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)) < 12);
/** The numbers of the views in each result the model was last given, in order: one list for each result, and one for what follows them. */
const viewsIn = (turn: Turn): number[][] => {
  const last = turn.messages[turn.messages.length - 1]!;
  const numbers = (value: unknown): number[] => [...new Set([...JSON.stringify(value).matchAll(/\[View (\d+)\.\]/g)].map((match) => Number(match[1])))];
  return (last.content as unknown as Block[]).filter((block) => block.type === "tool_result" || block.type === "text").map(numbers);
};
/** The pictures of the window the model was last given, as bytes. */
const shownIn = (turn: Turn): Buffer[] => {
  const found: Buffer[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const block = value as Block;
      if (block.type === "image") found.push(Buffer.from((block.source as { data: string }).data, "base64"));
      if (block.content) walk(block.content);
    }
  };
  walk(turn.messages[turn.messages.length - 1]!.content);
  return found;
};

describe("a finding, and the page its picture shows", () => {
  let site: Server;
  let origin = "";
  /** How often "/opens-once" is still answered. */
  let opensLeft = Infinity;
  before(async () => {
    site = createServer((request, response) => {
      const at = (request.url ?? "/").split("?")[0]!;
      if (at === "/sent-on") return void response.writeHead(302, { location: "/led-to?from=sent-on" }).end();
      // Two pages the browser fades between, for as long as the address says: "/fades/250" and, by its link, "/faded/250".
      const fade = /^\/fade[sd]\/(\d+)$/.exec(at)?.[1];
      if (fade) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html><head><title>${at.startsWith("/fades") ? "Before" : "After"}</title><style>@view-transition { navigation: auto } ::view-transition-old(root), ::view-transition-new(root) { animation-duration: ${fade}ms } a { position: absolute; left: 20px; top: 100px; width: 200px; height: 40px }</style></head><body><h1>Page</h1><a href="/faded/${fade}">Go on</a></body></html>`);
      if (at === "/fades-within") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><title>Within</title></head><body><h1>Within</h1><iframe src="/fades/8000" width="500" height="300"></iframe></body></html>`);
      // Asks for something this run refuses: it is a write.
      if (at === "/saves") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><title>Saves</title></head><body><h1>Saves</h1><script>fetch("/save", { method: "POST" }).catch(() => undefined)</script></body></html>`);
      // A page of one colour, named by it: which page a picture shows can be read off the picture.
      const shade = /^\/shade\/([0-9a-f]{6})$/.exec(at)?.[1];
      if (shade) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html><head><title>Shade ${shade}</title><style>html { background: #${shade} } body { margin: 0; height: 3000px }</style></head><body><p>Shade ${shade}</p></body></html>`);
      // A field that shows what it holds until a button makes it one that hides it.
      const hides = /^\/hides-later\/([\w-]+)$/.exec(at)?.[1];
      if (hides) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html><head><title>Hides</title></head><body><button style="position:absolute;left:0;top:0;width:200px;height:50px" onclick="document.getElementById('f').type = 'password'">Hide</button><input id="f" aria-label="Note" value="${hides}" style="position:absolute;left:0;top:300px"></body></html>`);
      // No answer at all.
      if (at === "/breaks") return void request.socket.destroy();
      // An answer with no page in it: the browser stays where it is.
      if (at === "/no-page") return void response.writeHead(204).end();
      // The same as "/breaks", once it was answered as often as the test says.
      if (at === "/opens-once" && opensLeft-- <= 0) return void request.socket.destroy();
      // An answer that is an error at once, with a body that never ends.
      if (at === "/fails-slowly") return void response.writeHead(500, { "content-type": "text/plain" }).write("Something went wrong.");
      // One address that is another page, of another colour, each time it is loaded: red, then blue.
      if (at === "/anew") {
        const again = (request.headers.cookie ?? "").includes("anew=1");
        return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "set-cookie": "anew=1" }).end(`<!doctype html><html><head><title>${again ? "Second load" : "First load"}</title><style>html { background: #${again ? "0000c0" : "c00000"} }</style></head><body><p>${again ? "Second load" : "First load"}</p></body></html>`);
      }
      const special = SPECIAL_PAGES[at];
      if (special) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html><head><title>${at.slice(1)}</title><style>body { margin: 0 }</style></head><body>${special}</body></html>`);
      const named = at === "/" ? "First" : at === "/second" ? "Second" : at === "/led-to" ? "Led to" : at.startsWith("//") ? "Doubled" : at.startsWith("/long/") ? "Long" : undefined;
      response.writeHead(named ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html><head><title>${named ?? "Not found"}</title></head><body><h1>${named ?? "Not found"}</h1></body></html>`);
    });
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  });
  after(async () => { site.closeAllConnections(); await new Promise<void>((resolve) => site.close(() => resolve())); });

  /** `budget`: the run's, for a test that ends the run's time itself (`endsSoon`). */
  const run = async (script: Line[], { startPath = "/", access, budget = new Budget({ ...DEFAULT_LIMITS }, DEFAULT_PRICES), ...options }: { startPath?: string; stepDeadlineMs?: number; access?: Record<string, string>; budget?: Budget } = {}) => {
    const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath });
    const outDir = await mkdtemp(path.join(tmpdir(), "agent-findings-"));
    const driver = new Scripted(briefOf({ stayOnStartPage: false, checks: [{ text: "The logo is visible.", kind: "verify" }, { text: "The heading is visible.", kind: "verify" }] }), script);
    const outcome = await runAgent({ instructions: "Smoke test the website.", manifest, driver, budget, outDir, ...(access ? { app: { access: { origin, headers: access } } } : {}), ...options });
    const report = agentReport(outcome, { ticketKey: "T", pullRequest: { repo: "r/r", number: 1, title: "t", body: "", headSha: "0".repeat(40), headRef: "h", baseRef: "b", files: [] }, manifest, model: "scripted", budget, outDir });
    const kept = async () => (await readdir(path.join(outDir, EVIDENCE_DIR))).filter((file) => file.startsWith("finding-")).sort();
    const picture = (file: string | undefined) => readFile(path.join(outDir, EVIDENCE_DIR, file ?? "none"));
    return { outcome, text: renderAgentReport(report), driver, kept, picture };
  };
  const answered = () => [lookedAt("c1", "c2"), use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }, { id: "c2", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })];
  const finding = (title = "A line is cut off") => use("report_finding", { title, what_was_seen: `${title}.`, kind: "layout" });
  const RED = "c00000";
  const GREEN = "00c000";
  const BLUE = "0000c0";
  const shade = (colour: string) => use("navigate", { url: `/shade/${colour}` });
  const read = () => use("get_page_text");
  /** A finding that says which view it was seen in. */
  const seenIn = (view: unknown, title = "A line is cut off", rest: Record<string, unknown> = {}) => use("report_finding", { title, what_was_seen: `${title}.`, kind: "layout", view, ...rest });
  const middle = async (picture: Buffer): Promise<number[]> => (await coloursAt(picture, [[640, 400]]))[0]!;
  /** What the report says of one finding. */
  const saidOf = (text: string, id = 1): string => text.slice(text.indexOf(`### ${id}. `)).split(/\n(?=##)/)[0]!;
  /** Has the page do something as the next picture for a finding is begun: `script` is run in the page once, and `then`, where given, with the browser's page. */
  const asPictured = async (work: () => Promise<void>, script: string, then?: (page: { close: () => Promise<void> }) => Promise<void>): Promise<void> => {
    const kind = (await browserKinds()).page;
    const screenshot = kind.screenshot;
    let armed = true;
    kind.screenshot = async function (this: { evaluate: (script: string) => Promise<unknown>; close: () => Promise<void> }, ...given: unknown[]) {
      // The picture a finding rests on, told from the model's by its quality.
      if (armed && (given[0] as { quality?: number }).quality === 70) {
        armed = false;
        if (script !== "") await this.evaluate(script).catch(() => undefined);
        await then?.(this);
      }
      return screenshot.apply(this, given);
    };
    try {
      await work();
    } finally {
      kind.screenshot = screenshot;
    }
  };

  test("recorded late, with the window on another page: the page named is the one the picture shows", async () => {
    const { outcome, text, kept } = await run([() => [use("navigate", { url: "/second" })], () => [finding()], () => answered()]);
    assert.equal(outcome.stopped, undefined);
    assert.equal(outcome.findings[0]!.picture, "finding-1.jpg");
    assert.match(outcome.findings[0]!.where, /^Page: \/second \(the page's own title: "Second"\)\. Showing 0–\d+ of \d+px down the page\.$/);
    assert.match(saidOf(text), /^- Where: Page: \/second \(the page's own title: "Second"\)/m);
    assert.match(saidOf(text), /^- Picture, as the browser showed it at step 3: !\[finding 1\]\(scenarios\/agent\/finding-1\.jpg\)$/m);
    assert.deepEqual(await kept(), ["finding-1.jpg"]);
  });

  test("recorded in the turn that also left the page: the finding is kept, with the page the picture shows", async () => {
    const { outcome } = await run([() => [use("navigate", { url: "/second" }), finding()], () => answered()]);
    assert.equal(outcome.findings.length, 1);
    assert.match(outcome.findings[0]!.where, /^Page: \/second /);
    assert.equal(outcome.findings[0]!.picture, "finding-1.jpg");
  });

  test("on a page the site led on to, the picture is kept and the page named is the one it led to", async () => {
    const { outcome, text } = await run([() => [use("navigate", { url: "/sent-on" })], () => [finding()], () => answered()]);
    assert.equal(outcome.findings[0]!.picture, "finding-1.jpg");
    assert.match(outcome.findings[0]!.where, /^Page: \/led-to \(the page's own title: "Led to"\)/);
    assert.equal(text.includes("sent-on"), false);
  });

  test("an address with a doubled slash, at its start or within it, ends nothing: every finding and picture is kept", async () => {
    const { outcome, text } = await run([
      () => [finding("One")],
      () => [use("navigate", { url: `${origin}//second//part` })],
      () => [finding("Two")],
      () => [use("navigate", { url: `${origin}//` })],
      () => [finding("Three")],
      () => answered(),
    ]);
    assert.equal(outcome.stopped, undefined);
    assert.deepEqual(outcome.findings.map((one) => [one.title, one.picture, one.where.split(" (")[0]]), [["One", "finding-1.jpg", "Page: /"], ["Two", "finding-2.jpg", "Page: //second//part"], ["Three", "finding-3.jpg", "Page: //"]]);
    assert.match(saidOf(text, 2), /^- Where: Page: \/\/second\/\/part /m);
  });

  test("two very long addresses that differ only at their end are not taken for one: a picture taken as the window goes from the one to the other is not kept", async () => {
    await asPictured(async () => {
      const { outcome, kept } = await run([
        () => [use("navigate", { url: `${LONG_ADDRESS}one` })],
        () => [finding("One")],
        () => [finding("Two")],
        () => answered(),
      ]);
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(outcome.findings.map((one) => [one.title, one.picture]), [["One", undefined], ["Two", "finding-2.jpg"]]);
      assert.match(outcome.findings[1]!.where, /^Page: \/long\/\S+ \(the page's own title: "Long"\)\. Showing /);
      assert.deepEqual(await kept(), ["finding-2.jpg"]);
    }, `history.pushState(null, "", ${JSON.stringify(`${LONG_ADDRESS}two`)})`);
  });

  for (const [name, script] of [
    ["to another page", `history.pushState(null, "", "/second")`],
    ["to another page and back", `history.pushState(null, "", "/second"); history.pushState(null, "", "/")`],
  ] as const) {
    test(`a window that goes ${name} as the picture is taken: the finding is kept, with the page it was recorded on, and no picture whose page is not known`, async () => {
      await asPictured(async () => {
        const { outcome, text, kept } = await run([() => [finding()], () => answered()]);
        assert.equal(outcome.stopped, undefined);
        assert.equal(outcome.findings.length, 1);
        assert.equal(outcome.findings[0]!.where, "Page: /");
        assert.equal(outcome.findings[0]!.picture, undefined);
        assert.match(saidOf(text), /^- Picture: not collected$/m);
        assert.deepEqual(await kept(), []);
      }, script);
    });
  }

  test("a page that freezes as the picture is taken: the finding is kept, with the page it was recorded on and no picture", async () => {
    await asPictured(async () => {
      const began = Date.now();
      const { outcome, text, kept } = await run([() => [finding()], () => answered()], { stepDeadlineMs: 6_000 });
      assert.ok(Date.now() - began < 45_000, `it returned in ${Date.now() - began} ms`);
      assert.equal(outcome.findings.length, 1);
      assert.equal(outcome.findings[0]!.title, "A line is cut off");
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.match(outcome.findings[0]!.where, /^Page: \/(?: |$)/);
      // It is the page that ended the test, at the first thing read of it after the finding, and not the picture.
      assert.match(outcome.stopped ?? "", /^The page stopped responding during a step \(reading the page\)/);
      assert.match(saidOf(text), /^- Picture: not collected$/m);
      assert.deepEqual(await kept(), []);
    }, "for (;;) {}");
  });

  /** Has the pictures for findings answer only once `answers` says so, the first being 1: a picture that never answers stays so when its browser is closed. */
  const picturesThatAnswer = async (answers: (nth: number) => boolean, work: () => Promise<void>): Promise<void> => {
    const kind = (await browserKinds()).page;
    const screenshot = kind.screenshot;
    let nth = 0;
    kind.screenshot = function (this: unknown, ...given: unknown[]) {
      if ((given[0] as { quality?: number }).quality === 70 && !answers(++nth)) return new Promise<Buffer>(() => undefined);
      return screenshot.apply(this, given);
    };
    try {
      await work();
    } finally {
      kind.screenshot = screenshot;
    }
  };
  /** Leaves the run about three seconds: less than the picture of a finding may take. */
  const endsSoon = (budget: Budget): void => { (budget.limits as { maxMinutes: number }).maxMinutes = budget.minutes() + 0.05; };

  test("a run whose time ends while the picture is still being taken has the finding: it was kept before", async () => {
    await picturesThatAnswer(() => false, async () => {
      const budget = new Budget({ ...DEFAULT_LIMITS }, DEFAULT_PRICES);
      const { outcome } = await run([() => { endsSoon(budget); return [finding()]; }], { budget });
      // As the run gave it back, with the picture still not answered.
      assert.deepEqual(outcome.findings.map((one) => [one.title, one.where, one.picture]), [["A line is cut off", "Page: /", undefined]]);
      assert.match(outcome.stopped ?? "", /minutes reached while a step was under way \(report_finding\)/);
    });
  });

  test("a run whose time ends while the picture of a second look is still being taken has the second look: it was kept before", async () => {
    await picturesThatAnswer((nth) => nth === 1, async () => {
      const budget = new Budget({ ...DEFAULT_LIMITS }, DEFAULT_PRICES);
      const { outcome } = await run([
        () => [finding()],
        () => [use("fresh_session", { reason: "To look again." })],
        () => { endsSoon(budget); return [use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still cut off." })]; },
      ], { budget });
      assert.equal(outcome.findings[0]!.picture, "finding-1.jpg");
      assert.deepEqual(outcome.findings[0]!.again, { seen: true, note: "Still cut off.", where: "Page: /", step: 4, session: 2 });
      assert.match(outcome.stopped ?? "", /minutes reached while a step was under way \(recheck_finding\)/);
    });
  });

  test("an address that holds the access given for the run is kept without it, also where the address is all that is known of the window", async () => {
    const where = AgentBrowser.prototype.where;
    let unanswered = false;
    let asked = 0;
    AgentBrowser.prototype.where = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["where"]>) {
      // Where the window was for the second finding is never answered: what is kept is what was known before asking.
      if (given[0] !== true || !unanswered) return where.apply(this, given);
      asked += 1;
      return new Promise<string>(() => undefined);
    };
    try {
      await asPictured(async () => {
        const { outcome, text } = await run([() => [finding("One")], () => { unanswered = true; return [finding("Two")]; }, () => answered()], { access: { "x-vercel-protection-bypass": "blue-zebra-lane" } });
        assert.equal(asked, 1);
        // The window went to that address as the first picture was taken.
        assert.match(outcome.findings[1]!.where, /^Page: \/share\/.+\/view$/);
        assert.equal(JSON.stringify(outcome.findings).includes("blue-zebra-lane"), false);
        assert.equal(text.includes("blue-zebra-lane"), false);
      }, `history.pushState(null, "", "/share/blue-zebra-lane/view")`);
    } finally {
      AgentBrowser.prototype.where = where;
    }
  });

  test("a page that does not answer where it is: the finding is kept, by the window's address alone, with its picture, as it is recorded and in a view", async () => {
    const where = AgentBrowser.prototype.where;
    AgentBrowser.prototype.where = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["where"]>) {
      return given[0] === true ? new Promise<string>(() => undefined) : where.apply(this, given);
    };
    try {
      const { outcome } = await run([() => [finding("Now"), seenIn(1, "In a view")], () => answered()]);
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(outcome.findings.map((one) => [one.title, one.where, one.picture]), [["Now", "Page: /", "finding-1.jpg"], ["In a view", "Page: /", "finding-2.jpg"]]);
    } finally {
      AgentBrowser.prototype.where = where;
    }
  });

  test("a picture that takes too long is done without: the finding is kept and the test goes on to its end", async () => {
    await asPictured(async () => {
      const { outcome, text, driver } = await run([() => [finding("One")], () => [finding("Two")], () => answered()], { stepDeadlineMs: 9_000 });
      assert.equal(outcome.stopped, undefined);
      assert.equal(outcome.summary, "Done.");
      assert.deepEqual(outcome.findings.map((one) => [one.title, one.picture]), [["One", undefined], ["Two", "finding-2.jpg"]]);
      assert.match(wordsOf(driver.turns[1]!), /^Finding 1 recorded; no picture could be kept\.$/m);
      assert.match(saidOf(text, 1), /^- Picture: not collected$/m);
    }, `{ const until = Date.now() + 5_000; while (Date.now() < until); }`);
  });

  test("a page that is closed as the picture is taken: the finding is kept, with no picture, and the run does not fail", async () => {
    await asPictured(async () => {
      const { outcome, text } = await run([() => [finding()], () => answered()], { stepDeadlineMs: 6_000 });
      assert.equal(outcome.findings.length, 1);
      assert.equal(outcome.findings[0]!.where.startsWith("Page: /"), true);
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.match(saidOf(text), /^- Picture: not collected$/m);
    }, "", (page) => page.close());
  });

  test("a view the browser still fades from the page before is not pictured under the new page's name, and one that ends soon is waited for", async () => {
    const goOn = () => [use("left_click", { target: { type: "coordinate", x: 60, y: 115 } }), finding()];
    for (const [fade, picture] of [[8_000, undefined], [1_500, "finding-1.jpg"]] as const) {
      const { outcome, kept } = await run([() => [use("navigate", { url: `/fades/${fade}` })], goOn, () => answered()]);
      assert.equal(outcome.stopped, undefined);
      assert.equal(outcome.findings.length, 1);
      assert.match(outcome.findings[0]!.where, new RegExp(`^Page: /faded/${fade} \\(the page's own title: "After"\\)`));
      assert.equal(outcome.findings[0]!.picture, picture, `a fade of ${fade} ms`);
      assert.deepEqual(await kept(), picture ? [picture] : []);
    }
  });

  test("a view that begins to fade as the picture is taken is not kept either", async () => {
    await asPictured(async () => {
      const { outcome, kept } = await run([() => [use("navigate", { url: "/fades/8000" })], () => [finding()], () => answered()]);
      assert.equal(outcome.findings.length, 1);
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.deepEqual(await kept(), []);
    }, `document.startViewTransition(() => { document.querySelector("h1").textContent = "Changed"; }).ready`);
  });

  test("with the window on another website, a resource named by its path is still the one of the website under test", async () => {
    const kind = (await browserKinds()).page as unknown as { url: () => string };
    const url = kind.url;
    const home = AgentBrowser.prototype.home;
    let away = false;
    kind.url = function (this: unknown) {
      return away ? "https://elsewhere.example/" : url.apply(this as never);
    };
    AgentBrowser.prototype.home = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["home"]>) {
      if (!away) return home.apply(this, given);
      away = false;
      return "The site sent the browser to another website.";
    };
    const missing = () => use("report_finding", { title: "Nothing was saved", what_was_seen: "Nothing was saved.", kind: "content not loading", resource: "/save" });
    try {
      const { outcome } = await run([() => [use("navigate", { url: "/saves" })], () => [missing()], () => { away = true; return [missing()]; }, () => answered()]);
      assert.deepEqual(outcome.findings.map((one) => [one.where.split(" (")[0], one.ownRefusal]), [["Page: /saves", true], ["not collected", true]]);
    } finally {
      kind.url = url;
      AgentBrowser.prototype.home = home;
    }
  });

  test("a window found on another website: the finding is kept, with no picture and nothing of that website named", async () => {
    const onSite = AgentBrowser.prototype.onSite;
    let away = false;
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      return away && given.length === 0 ? false : onSite.apply(this, given);
    };
    const home = AgentBrowser.prototype.home;
    AgentBrowser.prototype.home = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["home"]>) {
      if (!away) return home.apply(this, given);
      away = false;
      return "The site sent the browser to another website.";
    };
    let pictured = 0;
    try {
      await picturesThatAnswer((nth) => { pictured = nth; return true; }, async () => {
        const { outcome, text, driver, kept } = await run([() => { away = true; return [finding()]; }, () => answered()]);
        assert.equal(outcome.stopped, undefined);
        assert.equal(outcome.findings.length, 1);
        assert.equal(outcome.findings[0]!.picture, undefined);
        assert.equal(outcome.findings[0]!.where, "not collected");
        assert.match(wordsOf(driver.turns[1]!), /Finding 1 recorded; no picture could be kept\. The site sent the browser to another website\./);
        assert.match(saidOf(text), /^- Where: not collected$/m);
        assert.deepEqual(await kept(), []);
      });
      assert.equal(pictured, 0, "none is even taken of it");
    } finally {
      AgentBrowser.prototype.onSite = onSite;
      AgentBrowser.prototype.home = home;
    }
  });

  test("a window that goes to another website as the picture is taken: no picture is kept of it", async () => {
    const onSite = AgentBrowser.prototype.onSite;
    let away = false;
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      return away && given.length === 0 ? false : onSite.apply(this, given);
    };
    try {
      await asPictured(async () => {
        const { outcome, kept } = await run([() => [finding()], () => { away = false; return answered(); }]);
        assert.equal(outcome.findings.length, 1);
        assert.equal(outcome.findings[0]!.picture, undefined);
        assert.equal(outcome.findings[0]!.where, "Page: /");
        assert.deepEqual(await kept(), []);
      }, "", async () => { away = true; });
    } finally {
      AgentBrowser.prototype.onSite = onSite;
    }
  });

  test("a second look is kept before its picture as well", async () => {
    const again = () => use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still cut off." });
    const script = (): Line[] => [() => [finding()], () => [use("fresh_session", { reason: "To look again." })], () => [use("navigate", { url: "/second" })], () => [again()], () => answered()];
    const { outcome, text } = await run(script());
    assert.match(outcome.findings[0]!.again!.where, /^Page: \/second /);
    assert.match(saidOf(text), /Still cut off\. Picture, as the fresh browser showed it at step 5: !\[finding 1, second look\]\(scenarios\/agent\/finding-1-again\.jpg\)$/m);

    let nth = 0;
    const kind = (await browserKinds()).page;
    const screenshot = kind.screenshot;
    kind.screenshot = async function (this: { evaluate: (script: string) => Promise<unknown> }, ...given: unknown[]) {
      if ((given[0] as { quality?: number }).quality === 70 && ++nth === 2) await this.evaluate("for (;;) {}").catch(() => undefined);
      return screenshot.apply(this, given);
    };
    try {
      const frozen = await run(script(), { stepDeadlineMs: 6_000 });
      assert.match(frozen.outcome.stopped ?? "", /^The page stopped responding during a step/);
      assert.equal(frozen.outcome.findings[0]!.picture, "finding-1.jpg");
      assert.equal(frozen.outcome.findings[0]!.again?.seen, true);
      assert.equal(frozen.outcome.findings[0]!.again?.picture, undefined);
      assert.match(saidOf(frozen.text), /Picture of the second look: not collected\.$/m);
    } finally {
      kind.screenshot = screenshot;
    }
  });

  // ---- the view a problem was seen in ----

  test("two pages opened and read in one turn, a third after them, and only then the findings: each has the page, the picture and the step of the view it was seen in", async () => {
    let views: number[][] = [];
    const { outcome, text, picture } = await run([
      () => [shade(RED), read(), shade(GREEN), read(), use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }] })],
      (turn) => { views = viewsIn(turn); return [shade(BLUE)]; },
      () => [seenIn(views[0]![0], "Red"), seenIn(views[3]![0], "Green"), finding("Blue")],
      () => answered(),
    ]);
    assert.equal(outcome.stopped, undefined);
    // Opening a page and reading it is one view of it; the first view is the page the test began on. The window as the turn left it is the last of them.
    assert.deepEqual(views, [[2], [2], [3], [3], [3]]);
    assert.deepEqual(outcome.findings.map((one) => one.where.split(" (")[0]), [`Page: /shade/${RED}`, `Page: /shade/${GREEN}`, `Page: /shade/${BLUE}`]);
    for (const [index, colour] of [RED, GREEN, BLUE].entries()) {
      const shown = await middle(await picture(outcome.findings[index]!.picture));
      assert.ok(near(shown, colour), `finding ${index + 1} is pictured on ${colour}, not on ${shown}`);
    }
    // Each with the step the picture was taken at, and where the window was then, title and all.
    assert.match(saidOf(text, 1), new RegExp(`^- Where: Page: /shade/${RED} \\(the page's own title: "Shade ${RED}"\\)\\. Showing 0–800 of \\d+px down the page\\.$`, "m"));
    assert.match(saidOf(text, 1), /^- Picture, as the browser showed it at step 3: !\[finding 1\]/m);
    // The last step that showed the page, not one that only wrote something down after it.
    assert.match(saidOf(text, 2), /^- Picture, as the browser showed it at step 5: !\[finding 2\]/m);
    assert.match(saidOf(text, 3), /^- Picture, as the browser showed it at step 10: !\[finding 3\]/m);
    // When it was written down is still in the record.
    assert.deepEqual(outcome.findings.map((one) => one.step), [8, 9, 10]);
  });

  test("the model is asked for the view with every finding and every second look", async () => {
    const { driver } = await run([() => answered()]);
    for (const name of ["report_finding", "recheck_finding"]) {
      const tool = driver.turns[0]!.tools.find((one) => "name" in one && one.name === name) as unknown as { input_schema: { required: string[]; properties: Record<string, unknown> } };
      assert.equal(tool.input_schema.required.includes("view"), true, name);
      assert.equal("view" in tool.input_schema.properties, true, name);
    }
  });

  test("the picture of a view is the very one the model was shown, also where the page has changed by itself since", async () => {
    let view: number | undefined;
    let shown: Buffer | undefined;
    const { outcome, picture } = await run([
      () => [use("navigate", { url: "/passing" })],
      async (turn) => {
        view = viewsIn(turn)[0]![0];
        shown = shownIn(turn)[0];
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return [seenIn(view)];
      },
      () => answered(),
    ]);
    assert.ok(near(await middle(shown!), RED), "the model was shown the error");
    assert.deepEqual(await picture(outcome.findings[0]!.picture), shown);
  });

  test("every result that shows the window carries its view, a turn that only reads begins a new one and sends no picture, and one that only writes down has none", async () => {
    const views: number[][][] = [];
    const pictures: number[] = [];
    const hear = (blocks: () => Block[]): Line => (turn) => { views.push(viewsIn(turn)); pictures.push(shownIn(turn).length); return blocks(); };
    await run([
      hear(() => [read(), use("inspect")]),
      hear(() => [use("update_checklist", { items: [{ id: "c1", status: "holds", note: "Seen." }] })]),
      hear(() => [use("screenshot")]),
      hear(() => [use("left_click", { target: { type: "ref", ref: "ref_999" } })]),
      hear(() => answered()),
    ]);
    // The first message; a read and a measurement; an answer; a picture asked for; a step that failed, which is followed by the window as it is.
    assert.deepEqual(views, [[[1]], [[2], [2]], [[]], [[3]], [[4], [4]]]);
    assert.deepEqual(pictures, [1, 0, 0, 1, 1]);
  });

  test("a region is framed in the picture of the view it was given for", async () => {
    let view: number | undefined;
    const { outcome, picture } = await run([
      () => [shade(RED)],
      (turn) => { view = viewsIn(turn)[0]![0]; return [shade(GREEN)]; },
      () => [seenIn(view, "Framed", { region: [200, 200, 600, 400] })],
      () => answered(),
    ]);
    const [edge, inside, outside] = await coloursAt(await picture(outcome.findings[0]!.picture), [[196, 300], [400, 300], [900, 300]]);
    // The line is thin, and the colours beside it run into it.
    assert.ok(edge![2]! > 2 * edge![0]!, `the frame is drawn (${edge})`);
    assert.ok(near(inside!, RED) && near(outside!, RED), `on the page it was seen on (${inside}; ${outside})`);
  });

  test("a number that names no view takes nothing away: the finding is kept, with the window as it is when it is recorded", async () => {
    const given = [99, 0, -1, 2.5, Number.MAX_SAFE_INTEGER, "the page before", "", null, {}, [], true, "[View 99.]"];
    const { outcome, driver } = await run([() => [shade(RED)], () => given.map((view, index) => seenIn(view, `Finding ${index + 1}`)), () => answered()]);
    assert.equal(outcome.stopped, undefined);
    assert.deepEqual(outcome.findings.map((one) => [one.title, one.where.split(" (")[0], one.picture]), given.map((_, index) => [`Finding ${index + 1}`, `Page: /shade/${RED}`, `finding-${index + 1}.jpg`]));
    assert.match(wordsOf(driver.turns[2]!), /Finding 1 recorded with a picture of the window as it is now/);
  });

  test("a view is known by its number however it is written", async () => {
    const { outcome, driver } = await run([() => [shade(RED)], () => [shade(GREEN)], () => [2, "2", "View 2", "[View 2.]"].map((view, index) => seenIn(view, `Finding ${index + 1}`)), () => answered()]);
    assert.deepEqual(outcome.findings.map((one) => one.where.split(" (")[0]), Array(4).fill(`Page: /shade/${RED}`));
    assert.match(wordsOf(driver.turns[3]!), /Finding 1 recorded with the picture of view 2\./);
  });

  test("the agent is told to write no view's number for the reader, and what a page itself has in that form is left as it was written", async () => {
    const quoted = `The link "[View 2.]" does nothing`;
    const { outcome, driver, text } = await run([() => [shade(RED)], (turn) => [seenIn(viewsIn(turn)[0]![0], quoted)], () => answered()]);
    const system = driver.turns[0]!.system;
    assert.match(typeof system === "string" ? system : JSON.stringify(system), /Never write a view's number in a title, in what was seen, in a note or in the summary: whoever reads the report cannot see it\./);
    assert.deepEqual([outcome.findings[0]!.title, outcome.findings[0]!.seen], [quoted, `${quoted}.`]);
    assert.match(saidOf(text), /View 2\./);
  });

  test("a problem seen before a fresh session and recorded in it is of the session it was seen in, and a second look at it takes another fresh session", async () => {
    let view: number | undefined;
    const again = () => use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still so.", view, region: [200, 200, 600, 400] });
    const { outcome, driver, picture } = await run([
      () => [use("navigate", { url: "/saves" })],
      (turn) => { view = viewsIn(turn)[0]![0]; return [use("fresh_session", { reason: "To look again." })]; },
      // What this run refused in the session it was seen in is still known for the run's own doing.
      () => [use("report_finding", { title: "Nothing was saved", what_was_seen: "Nothing was saved.", kind: "content not loading", resource: "/save", view })],
      // Recorded in this session: which session it was seen in is the agent's word, so a look in this one is not taken for an independent one.
      () => [again()],
      () => [use("fresh_session", { reason: "To look again." })],
      () => [shade(GREEN)],
      // The view of a second look is one of the fresh session: an earlier one is not a look at it.
      () => [again()],
      () => answered(),
    ]);
    const [one] = outcome.findings;
    assert.deepEqual([one!.where.split(" (")[0], one!.session, one!.ownRefusal], ["Page: /saves", 1, true]);
    assert.match(wordsOf(driver.turns[4]!), /Not recorded: finding 1 was reported in this same browser session/);
    assert.deepEqual([one!.again!.where.split(" (")[0], one!.again!.session], [`Page: /shade/${GREEN}`, 3]);
    assert.match(wordsOf(driver.turns[7]!), /with a picture of the window as it is now/);
    // The place given is one of the view that was named: it is not framed in the picture of another.
    for (const colour of await coloursAt(await picture(one!.again!.picture), [[196, 300], [400, 300]])) assert.ok(near(colour, GREEN), `${colour}`);
  });

  test("a place given in a view there is not is not framed in the picture of the window as it is", async () => {
    const { outcome, picture } = await run([() => [shade(GREEN)], () => [seenIn(77, "Named", { region: [200, 200, 600, 400] }), seenIn(undefined, "Not named", { region: [200, 200, 600, 400] })], () => answered()]);
    const edges = await Promise.all(outcome.findings.map(async (one) => (await coloursAt(await picture(one.picture), [[196, 300]]))[0]!));
    assert.ok(near(edges[0]!, GREEN), `no frame (${edges[0]})`);
    assert.ok(edges[1]![2]! > 60, `a frame, where the window as it is was meant (${edges[1]})`);
  });

  test("a second look has the page, the picture and the step of the view of the fresh session it was made in", async () => {
    let view: number | undefined;
    const { outcome, text, picture } = await run([
      () => [finding()],
      () => [use("fresh_session", { reason: "To look again." })],
      () => [shade(RED)],
      (turn) => { view = viewsIn(turn)[0]![0]; return [shade(GREEN)]; },
      () => [use("recheck_finding", { finding_id: 1, seen_again: true, note: "Still so.", view })],
      () => answered(),
    ]);
    assert.match(outcome.findings[0]!.again!.where, new RegExp(`^Page: /shade/${RED} `));
    assert.ok(near(await middle(await picture(outcome.findings[0]!.again!.picture)), RED));
    assert.match(saidOf(text), /Picture, as the fresh browser showed it at step 4: !\[finding 1, second look\]/);
  });

  /** What the browser says where it refuses a picture of a page that is just being replaced. */
  const REFUSALS = ["Unable to capture screenshot", "Not attached to an active page"];

  /**
   * As `asPictured`, for the picture of a view: `script` is run in the page as the first one after `arm` is called is
   * begun, or as each of the first `times`; `after`: once it is taken instead. `quality`: 70 for the picture of a finding that names no view.
   * A browser may refuse a picture of a page that is just being replaced (`REFUSALS`), and on a slow machine it does. `refuses`: how many it is made to
   * refuse, from the first on; which words the first is refused with goes by how many there are. Given to `work` with `arm`: `asked`, how many were asked for since, and `refused`, whether the last was, by the
   * browser itself or as it was made to.
   */
  const asViewed = async (script: string, work: (arm: () => void, since: { asked: () => number; refused: () => boolean }) => Promise<void>, { times = 1, after = false, quality = 72, refuses = 0 }: { times?: number; after?: boolean; quality?: number; refuses?: number } = {}): Promise<void> => {
    const kind = (await browserKinds()).page;
    const screenshot = kind.screenshot;
    let left = 0;
    let toRefuse = 0;
    let asked = 0;
    let refused = false;
    kind.screenshot = async function (this: { evaluate: (script: string) => Promise<unknown> }, ...given: unknown[]) {
      const counted = (given[0] as { quality?: number }).quality === quality;
      const now = left > 0 && counted;
      if (now) left -= 1;
      if (now && !after) await this.evaluate(script).catch(() => undefined);
      if (counted) [asked, refused] = [asked + 1, false];
      try {
        if (counted && asked <= toRefuse) throw new Error(`page.screenshot: Protocol error (Page.captureScreenshot): ${REFUSALS[(asked + toRefuse) % REFUSALS.length]}`);
        const taken = await screenshot.apply(this, given);
        if (now && after) await this.evaluate(script).catch(() => undefined);
        return taken;
      } catch (error) {
        if (counted && REFUSALS.some((words) => String(error).includes(words))) refused = true;
        throw error;
      }
    };
    try {
      await work(() => { [left, toRefuse, asked] = [times, refuses, 0]; }, { asked: () => asked, refused: () => refused });
    } finally {
      kind.screenshot = screenshot;
    }
  };

  test("a window that goes to another page as a view is taken: a finding seen in that view has the page it was on, and no picture", async () => {
    await asViewed(`history.pushState(null, "", "/second")`, async (arm) => {
      let view: number | undefined;
      const { outcome, kept } = await run([
        () => { arm(); return [shade(RED), read(), shade(GREEN)]; },
        (turn) => { view = viewsIn(turn)[0]![0]; return [seenIn(view)]; },
        () => answered(),
      ]);
      assert.equal(outcome.stopped, undefined);
      assert.equal(outcome.findings[0]!.where, `Page: /shade/${RED}`);
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.deepEqual(await kept(), []);
    });
  });

  /** Has something happen within a look at the page (`find`), just before it reads the page and just after. Gives back what ends that. */
  const aroundReading = ({ before, after }: { before?: (browser: AgentBrowser) => Promise<unknown>; after: (browser: AgentBrowser) => Promise<unknown> }): (() => void) => {
    const reads = AgentBrowser.prototype as unknown as { tree: (this: AgentBrowser, ...given: unknown[]) => Promise<unknown> };
    const { tree } = reads;
    reads.tree = async function (...given) {
      await before?.(this);
      const read = await tree.apply(this, given);
      await after(this);
      return read;
    };
    return () => { reads.tree = tree; };
  };
  /**
   * Has the page go on to `to` by itself, with no step of the run, around a look at it (`find`): just "after" what
   * the look saw came back, while the step is still being written down, or "within" the look, once it has read the page
   * and before it is done. `when` is asked at each.
   */
  const goingOn = async (when: (nth: number) => "within" | "after" | undefined, work: () => Promise<void>, to = "/second"): Promise<void> => {
    const { run: looks, refresh } = AgentBrowser.prototype;
    let nth = 0;
    const goes = (browser: AgentBrowser) => (browser as unknown as { page: { evaluate: (script: string) => Promise<unknown> } }).page.evaluate(`history.pushState(null, "", ${JSON.stringify(to)}); document.documentElement.style.background = "#${BLUE}"`).catch(() => undefined);
    let within = false;
    AgentBrowser.prototype.run = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["run"]>) {
      const moment = given[0] === "find" ? when(++nth) : undefined;
      within = moment === "within";
      const result = await looks.apply(this, given);
      if (moment === "after") setTimeout(() => void goes(this), 0);
      return result;
    };
    const restore = aroundReading({ after: async (browser) => { if (within) await goes(browser); within = false; } });
    AgentBrowser.prototype.refresh = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["refresh"]>) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return refresh.apply(this, given);
    };
    try {
      await work();
    } finally {
      restore();
      AgentBrowser.prototype.run = looks;
      AgentBrowser.prototype.refresh = refresh;
    }
  };
  const find = () => use("find", { query: "Shade" });
  const pagesOf = (outcome: { findings: { title: string; where: string; picture?: string }[] }) => outcome.findings.map((one) => [one.title, one.where.split(" (")[0], one.picture]);

  test("a page that goes on to another by itself once it was read: what was read is of the page it was read on, and the window as it is now is a view of its own", async () => {
    await goingOn(() => "after", async () => {
      let views: number[][] = [];
      let within: number | undefined;
      const { outcome } = await run([
        // At the end of a turn, and before the next step of one.
        () => [shade(RED), find()],
        (turn) => { views = viewsIn(turn); return [shade(GREEN), find(), shade(BLUE)]; },
        (turn) => { within = viewsIn(turn)[1]![0]; return [seenIn(views[1]![0], "Read"), seenIn(views[1]!.at(-1), "Shown"), seenIn(within, "Read within")]; },
        () => answered(),
      ]);
      assert.notEqual(views[1]![0], views[1]!.at(-1), "two views");
      assert.deepEqual(pagesOf(outcome), [["Read", `Page: /shade/${RED}`, undefined], ["Shown", "Page: /second", "finding-2.jpg"], ["Read within", `Page: /shade/${GREEN}`, undefined]]);
    });
  });

  test("a look that is alone in its turn, with the page going on to another just after it: what was seen is of the page it was seen on, and has no picture of the next", async () => {
    await goingOn(() => "after", async () => {
      const { outcome } = await run([() => [shade(RED)], () => [find()], (turn) => [seenIn(viewsIn(turn)[0]![0], "Read")], () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["Read", `Page: /shade/${RED}`, undefined]]);
    });
  });

  test("two looks in one turn, with the page going on to another between them: each is of its own page", async () => {
    await goingOn((nth) => (nth === 1 ? "after" : undefined), async () => {
      let views: number[][] = [];
      const { outcome } = await run([() => [shade(RED)], () => [find(), find(), read()], (turn) => { views = viewsIn(turn); return [seenIn(views[0]![0], "First"), seenIn(views[1]![0], "Second"), seenIn(views[2]![0], "Third")]; }, () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["First", `Page: /shade/${RED}`, undefined], ["Second", "Page: /second", "finding-2.jpg"], ["Third", "Page: /second", "finding-3.jpg"]]);
      assert.deepEqual(views[1], views[2], "looks at one page are one view of it");
    });
  });

  test("a page that goes on to another during a look: which of the two was seen is not known, and none is named or pictured for it", async () => {
    await goingOn((nth) => (nth === 2 ? "within" : undefined), async () => {
      let views: number[][] = [];
      const { outcome, text } = await run([() => [shade(RED)], () => [find(), find(), read()], (turn) => { views = viewsIn(turn); return [seenIn(views[0]![0], "First"), seenIn(views[1]![0], "Second"), seenIn(views[2]![0], "Third")]; }, () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["First", `Page: /shade/${RED}`, undefined], ["Second", "not collected", undefined], ["Third", "Page: /second", "finding-3.jpg"]]);
      assert.match(saidOf(text, 2), /^- Where: not collected$/m);
    });
  });

  test("a page that goes on, during a look, to one whose address differs only in what a record leaves out: which of the two was seen is not known either, and the picture of the next is not given for it", async () => {
    await goingOn((nth) => (nth === 1 ? "within" : undefined), async () => {
      let views: number[][] = [];
      const { outcome, picture } = await run([() => [shade(RED)], () => [find(), read()], (turn) => { views = viewsIn(turn); return [seenIn(views[0]![0], "During"), seenIn(views[1]![0], "After")]; }, () => answered()]);
      assert.notEqual(views[0]![0], views[1]![0], "two views");
      assert.deepEqual(pagesOf(outcome), [["During", "not collected", undefined], ["After", `Page: /shade/${RED}`, "finding-2.jpg"]]);
      assert.ok(near(await middle(await picture("finding-2.jpg")), BLUE));
    }, "?id=2");
  });

  test("a page that goes to another and is back by the end of a look: which of the two was seen is not known", async () => {
    const pageOf = (browser: AgentBrowser) => (browser as unknown as { page: { evaluate: (script: string) => Promise<unknown>; waitForURL: (address: RegExp) => Promise<void> } }).page;
    const restore = aroundReading({
      before: (browser) => pageOf(browser).evaluate(`history.pushState(null, "", "/second")`),
      after: async (browser) => {
        await pageOf(browser).evaluate("history.back()");
        await pageOf(browser).waitForURL(/\/shade\//);
      },
    });
    try {
      const { outcome } = await run([() => [shade(RED)], () => [find()], (turn) => [seenIn(viewsIn(turn)[0]![0], "Read")], () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["Read", "not collected", undefined]]);
    } finally {
      restore();
    }
  });

  test("a window that goes on as the picture that ends a turn is taken: the agent is told of the page it is given a picture of, and what it was told before is of the page before", async () => {
    await asViewed(`(() => { history.pushState(null, "", "/second"); document.documentElement.style.background = "#${BLUE}"; })()`, async (arm) => {
      let shown: Buffer | undefined;
      let views: number[] = [];
      let words = "";
      const { outcome, picture } = await run([
        () => { arm(); return [shade(RED)]; },
        (turn) => { shown = shownIn(turn)[0]; words = wordsOf(turn); views = viewsIn(turn)[0]!; return [seenIn(views[0], "Opened"), seenIn(views.at(-1), "Pictured")]; },
        () => answered(),
      ]);
      assert.ok(near(await middle(shown!), BLUE), "the agent was given the picture of the page after");
      assert.match(words, /\[The window now\. Page: "\/second"/);
      assert.deepEqual(pagesOf(outcome), [["Opened", `Page: /shade/${RED}`, undefined], ["Pictured", "Page: /second", "finding-2.jpg"]]);
      assert.ok(near(await middle(await picture("finding-2.jpg")), BLUE));
    });
  });

  test("a page that goes on to another as the first picture of the test is taken: the first view is of the page in that picture", async () => {
    await asViewed(`(() => { history.pushState(null, "", "/second"); document.documentElement.style.background = "#${BLUE}"; })()`, async (arm) => {
      arm();
      let words = "";
      const { outcome, picture } = await run([(turn) => { words = wordsOf(turn); return [seenIn(1, "First")]; }, () => answered()]);
      assert.match(words, /The window as it is now: Page: "\/second".*\[View 1\.\]/, "the agent is told of the page in the picture it is given");
      assert.deepEqual(pagesOf(outcome), [["First", "Page: /second", "finding-1.jpg"]]);
      assert.ok(near(await middle(await picture("finding-1.jpg")), BLUE));
    });
  });

  test("a window that goes on each time it is pictured is a view of no page that is known, and the test goes on", async () => {
    await asViewed(`history.pushState(null, "", "/moved/" + Math.random().toString(36).slice(2))`, async (arm) => {
      const { outcome } = await run([() => { arm(); return [shade(RED)]; }, (turn) => [seenIn(viewsIn(turn)[0]!.at(-1), "Pictured")], () => answered()]);
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(pagesOf(outcome), [["Pictured", "not collected", undefined]]);
    }, { times: 2 });
  });

  test("a window whose address changes only in what a record leaves out, as the picture that ends a turn is taken, is looked at once more: the words, the picture and the view are of the same page", async () => {
    await asViewed(`(() => { history.pushState(null, "", "?id=2"); document.documentElement.style.background = "#${BLUE}"; })()`, async (arm) => {
      let shown: Buffer | undefined;
      let views: number[] = [];
      let words = "";
      const { outcome, picture } = await run([
        () => { arm(); return [shade(RED)]; },
        (turn) => { shown = shownIn(turn)[0]; words = wordsOf(turn); views = viewsIn(turn)[0]!; return [seenIn(views[0], "Opened"), seenIn(views.at(-1), "Pictured")]; },
        () => answered(),
      ]);
      assert.match(words, new RegExp(`\\[The window now\\. Page: "/shade/${RED}\\?id=2"`));
      assert.ok(near(await middle(shown!), BLUE), "the agent was given the picture of the page it was told of");
      assert.deepEqual(pagesOf(outcome), [["Opened", `Page: /shade/${RED}`, undefined], ["Pictured", `Page: /shade/${RED}`, "finding-2.jpg"]]);
      assert.ok(near(await middle(await picture("finding-2.jpg")), BLUE));
    });
  });

  test("a window whose address changes in what a record leaves out each time it is pictured is a view of no page that is known", async () => {
    await asViewed(`history.replaceState(null, "", location.pathname + "?at=" + Math.random())`, async (arm) => {
      const { outcome } = await run([() => { arm(); return [shade(RED)]; }, (turn) => [seenIn(viewsIn(turn)[0]!.at(-1), "Pictured")], () => answered()]);
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(pagesOf(outcome), [["Pictured", "not collected", undefined]]);
    }, { times: 2 });
  });

  test("a page that goes on to another once a step has said where the window is, with the step still under way: what the step said is of the page it named, and has no picture of the next", async () => {
    let views: number[][] = [];
    let words: string[] = [];
    let within: number[][] = [];
    const { outcome, picture } = await run([
      () => [use("navigate", { url: "/goes-on" })],
      (turn) => { views = viewsIn(turn); words = resultsOf(turn).map((block) => JSON.stringify(block.content)); return [use("navigate", { url: "/goes-on" }), shade(GREEN)]; },
      (turn) => { within = viewsIn(turn); return [seenIn(views[0]![0], "Opened"), seenIn(views[0]!.at(-1), "Shown"), seenIn(within[0]![0], "Opened within")]; },
      () => answered(),
    ]);
    assert.match(words[0]!, /Opened the page\. Page: .{0,3}\/goes-on.{0,60}Alpha.*The window now\. Page: .{0,3}\/shade\/0000c0/s);
    assert.notEqual(views[0]![0], views[0]!.at(-1), "two views");
    assert.deepEqual(pagesOf(outcome), [["Opened", "Page: /goes-on", undefined], ["Shown", `Page: /shade/${BLUE}`, "finding-2.jpg"], ["Opened within", "Page: /goes-on", undefined]]);
    assert.ok(near(await middle(await picture("finding-2.jpg")), BLUE));
  });

  test("the page a fresh session opens goes on to another before the agent is told: what is said of the opening is of the page it names", async () => {
    let views: number[] = [];
    const { outcome } = await run([
      () => [use("fresh_session", { reason: "A clean start." })],
      (turn) => { views = viewsIn(turn)[0]!; return [seenIn(views[0], "Opened"), seenIn(views.at(-1), "Shown")]; },
      () => answered(),
    ], { startPath: "/goes-on" });
    assert.deepEqual(pagesOf(outcome), [["Opened", "Page: /goes-on", undefined], ["Shown", `Page: /shade/${BLUE}`, "finding-2.jpg"]]);
    assert.deepEqual(outcome.findings.map((one) => one.session), [2, 2]);
  });

  test("the page the test begins on goes on to another before the agent is told: the agent is told that, and nothing of the page before stands beside the view of the next", async () => {
    let words = "";
    const { outcome } = await run([(turn) => { words = wordsOf(turn); return [seenIn(1, "First")]; }, () => answered()], { startPath: "/goes-on" });
    assert.doesNotMatch(words, /Alpha/);
    assert.match(words, /The browser has opened the page under test\. It has since gone to another address, or loaded anew, by itself\./);
    assert.deepEqual(pagesOf(outcome), [["First", `Page: /shade/${BLUE}`, "finding-1.jpg"]]);
  });

  /** Has the page in the window load itself again at the same address, and waits until it has. */
  const LOADS_ANEW = "location.reload(); new Promise(() => undefined)";

  test("a page that loads itself again at the same address once it was read: what was read is of the load it was read on, and has no picture and no title of the next", async () => {
    const { refresh } = AgentBrowser.prototype;
    let armed = false;
    // Between the look and the view of it, by a timer of the page's own: as the step is about to be written down, and not as the look itself reads the page's fields.
    AgentBrowser.prototype.refresh = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["refresh"]>) {
      if (armed && given.length === 0) {
        armed = false;
        await (this as unknown as { page: { evaluate: (script: string) => Promise<unknown> } }).page.evaluate(`setTimeout(() => location.reload(), 0); new Promise(() => undefined)`).catch(() => undefined);
      }
      return refresh.apply(this, given);
    };
    try {
      let words = "";
      let views: number[][] = [];
      const { outcome, picture } = await run([
        () => [use("navigate", { url: "/anew" })],
        () => { armed = true; return [read(), read()]; },
        (turn) => { words = wordsOf(turn); views = viewsIn(turn); return [seenIn(views[0]![0], "First"), seenIn(views[1]![0], "Second")]; },
        () => answered(),
      ]);
      assert.match(words, /First load[^]*Second load/);
      assert.equal(outcome.findings[0]!.where, "Page: /anew");
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.match(outcome.findings[1]!.where, /^Page: \/anew \(the page's own title: "Second load"\)/);
      assert.ok(near(await middle(await picture(outcome.findings[1]!.picture)), BLUE));
    } finally {
      AgentBrowser.prototype.refresh = refresh;
    }
  });

  const GOES_ON = `(() => { history.pushState(null, "", "/second"); document.documentElement.style.background = "#0000c0"; })()`;
  for (const [how, script, address, refuses] of [
    ["goes on to another as the picture asked for is taken", GOES_ON, `/shade/${RED}`, 0],
    ["loads itself again at the same address as the picture asked for is taken", LOADS_ANEW, "/anew", 0],
    ["goes on to another as the picture asked for is refused once", GOES_ON, `/shade/${RED}`, 1],
    ["goes on to another as the picture asked for is refused, and refused again", GOES_ON, `/shade/${RED}`, 2],
  ] as const) {
    test(`a page that ${how}: the agent is told that the two may be of two pages, and the view has neither`, async () => {
      await asViewed(script, async (arm, { asked, refused }) => {
        let words = "";
        let shown: Buffer | undefined;
        let given = { asked: 0, refused: false };
        const { outcome, kept } = await run([
          () => [use("navigate", { url: address })],
          () => { arm(); return [use("screenshot")]; },
          (turn) => { given = { asked: asked(), refused: refused() }; words = wordsOf(turn); shown = shownIn(turn)[0]; return [seenIn(viewsIn(turn)[0]![0], "Pictured")]; },
          () => answered(),
        ]);
        if (refuses > 0) assert.equal(given.asked, 2, "one that is refused is asked for once more, and no more than once");
        if (refuses === 2) assert.ok(given.refused);
        if (given.refused) {
          assert.equal(shown, undefined);
          assert.match(words, /No picture could be taken of the window as it is now\. Read the page instead\./);
        } else assert.ok(near(await middle(shown!), BLUE), "the agent was given the picture of the page after");
        assert.match(words, /\[The window went to another address, or loaded its page anew, meanwhile/);
        assert.deepEqual(pagesOf(outcome), [["Pictured", "not collected", undefined]]);
        assert.deepEqual(await kept(), []);
      }, { refuses });
    });
  }

  test("a page that is replaced once its picture was taken, as its fields are asked for: the picture is taken anew with them, and the one of the page before is given to nobody", async () => {
    const kind = (await browserKinds()).page as PageKind & { $: (selector: string) => Promise<unknown> };
    const { screenshot, $: query } = kind;
    let armed = false;
    let taken = 0;
    kind.screenshot = async function (this: unknown, ...given: unknown[]) {
      const picture = await screenshot.apply(this as never, given as never);
      if (armed && (given[0] as { quality?: number }).quality === 72) taken += 1;
      return picture;
    } as typeof kind.screenshot;
    kind.$ = async function (this: { evaluate: (script: string) => Promise<unknown> }, selector: string) {
      const found = await query.call(this, selector);
      if (armed && taken === 1) {
        armed = false;
        await this.evaluate(LOADS_ANEW).catch(() => undefined);
        // Until the page after is drawn: a browser may refuse a picture of one that is not.
        const drawn = () => this.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))").then(() => true, () => false);
        for (let tries = 0; tries < 100 && !(await drawn()); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return found;
    };
    try {
      let shown: Buffer | undefined;
      const { outcome, kept } = await run([
        () => [use("navigate", { url: "/anew" })],
        () => { armed = true; return [use("screenshot")]; },
        (turn) => { shown = shownIn(turn)[0]; return [seenIn(viewsIn(turn)[0]![0], "Pictured")]; },
        () => answered(),
      ]);
      assert.equal(armed, false, "the page was replaced");
      assert.ok(shown, "the agent was given a picture");
      assert.ok(near(await middle(shown), BLUE), "of the page after");
      assert.deepEqual(pagesOf(outcome), [["Pictured", "not collected", undefined]]);
      assert.deepEqual(await kept(), []);
    } finally {
      Object.assign(kind, { screenshot, $: query });
    }
  });

  test("a look at a page that stays has no such words", async () => {
    let words = "";
    await run([() => [shade(RED)], () => [use("screenshot"), read(), find(), use("inspect")], (turn) => { words = wordsOf(turn); return answered(); }]);
    assert.doesNotMatch(words, /The window went to another address/);
  });

  test("a page that writes the address it already has once more has not moved: a look at it has its page and its picture", async () => {
    let words = "";
    const { outcome } = await run([
      () => [use("navigate", { url: "/same-address" })],
      () => [use("wait", { duration: 1 }), use("screenshot"), read(), use("inspect")],
      (turn) => { words = wordsOf(turn); return [seenIn(viewsIn(turn)[1]![0], "Looked at")]; },
      () => answered(),
    ]);
    assert.doesNotMatch(words, /The window went to another address/);
    assert.deepEqual(pagesOf(outcome), [["Looked at", "Page: /same-address", "finding-1.jpg"]]);
  });

  test("a page that loads itself again at the same address as the picture that ends a turn is taken is looked at once more: the words, the picture and the view are of one load", async () => {
    await asViewed(LOADS_ANEW, async (arm) => {
      let words = "";
      let shown: Buffer | undefined;
      let views: number[] = [];
      const { outcome, picture } = await run([
        () => { arm(); return [use("navigate", { url: "/anew" })]; },
        (turn) => { words = wordsOf(turn); shown = shownIn(turn)[0]; views = viewsIn(turn)[0]!; return [seenIn(views[0], "Opened"), seenIn(views.at(-1), "Pictured")]; },
        () => answered(),
      ]);
      assert.ok(near(await middle(shown!), BLUE), "the agent was given the picture of the second load");
      assert.match(words, /\[The window now\. Page: "\/anew" \(the page's own title: "Second load"\)/);
      assert.equal(outcome.findings[0]!.where, "Page: /anew");
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.match(outcome.findings[1]!.where, /Second load/);
      assert.ok(near(await middle(await picture(outcome.findings[1]!.picture)), BLUE));
    });
  });

  test("a window that goes on each time the picture that ends a turn is taken: the agent is told that the words and the picture may be of two pages", async () => {
    await asViewed(`history.pushState(null, "", "/moved/" + Math.random().toString(36).slice(2))`, async (arm) => {
      let words = "";
      await run([() => { arm(); return [shade(RED)]; }, (turn) => { words = wordsOf(turn); return answered(); }]);
      assert.match(words, /\[The window now\. Page: [^]*The window went to another address, or loaded its page anew, meanwhile[^]*\[View \d+\.\]/);
    }, { times: 2 });
  });

  test("a page that loads itself again at the same address as the picture of a finding that names no view is taken: the finding is kept, with no picture and no title of either load", async () => {
    await asPictured(async () => {
      const { outcome, kept } = await run([() => [use("navigate", { url: "/anew" })], () => [finding()], () => answered()]);
      assert.equal(outcome.findings[0]!.where, "Page: /anew");
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.deepEqual(await kept(), []);
    }, LOADS_ANEW);
  });

  test("a step that fails on a page that goes on to another while it is tried: what its words quote of the page before is not given the next page's name and picture", async () => {
    let words = "";
    let views: number[] = [];
    const { outcome } = await run([
      () => [use("navigate", { url: "/covered" }), use("read_page", { filter: "all" })],
      (turn) => [use("left_click", { target: { type: "ref", ref: /button "Under" \[(ref_\d+)\]/.exec(wordsOf(turn))![1]! } })],
      (turn) => { words = wordsOf(turn); views = viewsIn(turn)[0]!; return [seenIn(views[0], "Covered"), seenIn(viewsIn(turn).flat().at(-1), "Shown")]; },
      () => answered(),
    ]);
    assert.match(words, /alpha-cover/);
    assert.deepEqual(pagesOf(outcome), [["Covered", "not collected", undefined], ["Shown", `Page: /shade/${BLUE}`, "finding-2.jpg"]]);
  });

  test("a page that moves just as it is asked where it is: the words and the view name the same page, and the two are one view", async () => {
    let words = "";
    let views: number[] = [];
    const { outcome } = await run([() => [use("navigate", { url: "/asked" })], (turn) => { words = wordsOf(turn); views = viewsIn(turn)[0]!; return [seenIn(views[0], "Opened")]; }, () => answered()]);
    assert.match(words, /^Opened the page\. Page: "\/shade\/by-itself"/);
    assert.equal(views.length, 1);
    assert.deepEqual(pagesOf(outcome), [["Opened", "Page: /shade/by-itself", "finding-1.jpg"]]);
  });

  for (const [how, steps] of [["opened", [use("navigate", { url: "/signs-in/walrus-9-lantern" })]], ["clicked to", [use("navigate", { url: "/to-sign-in" }), use("left_click", { target: { type: "coordinate", x: 100, y: 25 } })]]] as const) {
    test(`what the fields of a page hold is read before anything slow is waited on, where the page is ${how}`, async () => {
      const place = AgentBrowser.prototype.place;
      AgentBrowser.prototype.place = function (this: AgentBrowser) {
        const { page } = this as unknown as { page: { url: () => string; evaluate: (script: string) => Promise<unknown> } };
        if (page.url().includes("/signs-in/")) void page.evaluate(`setTimeout(() => location.replace("/shade/${BLUE}"), 300)`).catch(() => undefined);
        return place.call(this);
      };
      try {
        const { outcome, driver, text } = await run([() => [...steps], (turn) => [seenIn(viewsIn(turn)[steps.length - 1]![0], "Opened")], () => answered()]);
        assert.match(outcome.findings[0]!.where, /^Page: \/signs-in\/(?!walrus)/);
        assert.equal(JSON.stringify([outcome, driver.turns.slice(1).map((turn) => wordsOf(turn)), text]).includes("walrus-9"), false);
      } finally {
        AgentBrowser.prototype.place = place;
      }
    });
  }

  test("what the fields of a page hold is read before anything slow is waited on, where a step fails half way", async () => {
    type Inside = { page: { evaluate: (script: string) => Promise<unknown>; waitForURL: (url: RegExp) => Promise<void> }; failed: (...given: unknown[]) => unknown };
    const browser = AgentBrowser.prototype as unknown as Inside & { place: () => unknown };
    const { failed, place } = browser;
    let page!: Inside["page"];
    browser.place = function (this: Inside) { page = this.page; return place.call(this); };
    browser.failed = function (this: Inside, ...given: unknown[]) {
      void this.page.evaluate(`setTimeout(() => location.replace("/shade/${BLUE}"), 300)`).catch(() => undefined);
      return failed.apply(this, given);
    };
    try {
      const { outcome, driver, text } = await run([
        () => [shade(RED)],
        // The page comes by itself while the agent is asked, so nothing of it was read before the step.
        async () => { await page.evaluate(`void setTimeout(() => location.replace("/signs-in/walrus-9-lantern"), 0)`); await page.waitForURL(/signs-in/); return [use("type", { text: `${"a".repeat(30)}\nb` })]; },
        (turn) => [seenIn(viewsIn(turn)[0]![0], "Typed")],
        () => answered(),
      ]);
      assert.equal(outcome.steps.find((step) => step.tool === "type")!.ok, false);
      assert.match(outcome.findings[0]!.where, /^Page: \/signs-in\/(?!walrus)/);
      assert.equal(JSON.stringify([outcome, driver.turns.slice(1).map((turn) => wordsOf(turn)), text]).includes("walrus-9"), false);
    } finally {
      Object.assign(browser, { failed, place });
    }
  });

  const inTheRead: [string, () => Block[]][] = [
    ["is opened", () => [shade(RED)]],
    ["is clicked", () => [use("left_click", { target: { type: "coordinate", x: 100, y: 100 } })]],
    ["is waited on", () => [use("wait", { duration: 1 })]],
    ["was to be left for a page that is refused", () => [use("navigate", { url: "https://elsewhere.test/" })]],
    ["was to be clicked at an element that is gone", () => [use("left_click", { target: { type: "ref", ref: "ref_999" } })]],
  ];
  for (const [how, step] of inTheRead) {
    test(`a page that ${how}, and that goes on to another while its fields are read: which page it was is not said, and never that it was the next`, async () => {
      type Inside = { page: { evaluate: (script: string) => Promise<unknown>; waitForURL: (url: string) => Promise<void> } };
      const refresh = AgentBrowser.prototype.refresh;
      let armed = false;
      AgentBrowser.prototype.refresh = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["refresh"]>) {
        const { page } = this as unknown as Inside;
        if (armed) {
          armed = false;
          await page.evaluate(`void setTimeout(() => location.replace("/shade/${BLUE}"), 0)`);
          await page.waitForURL(`**/shade/${BLUE}`);
        }
        return refresh.apply(this, given);
      };
      try {
        let words = "";
        const { outcome } = await run([
          () => [shade(RED)],
          () => { armed = true; return step(); },
          (turn) => { words = wordsOf(turn); return [seenIn(viewsIn(turn)[0]![0], "Before"), seenIn(viewsIn(turn).flat().at(-1), "Shown")]; },
          () => answered(),
        ]);
        assert.match(words, /\[The window went to another address/);
        assert.deepEqual(pagesOf(outcome), [["Before", "not collected", undefined], ["Shown", `Page: /shade/${BLUE}`, "finding-2.jpg"]]);
      } finally {
        AgentBrowser.prototype.refresh = refresh;
      }
    });
  }

  test("a page whose address changes while it is measured: which page was measured is not known, and the agent is told", async () => {
    const looks = AgentBrowser.prototype.run;
    let page: { evaluate: (script: string) => Promise<unknown> } | undefined;
    AgentBrowser.prototype.run = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["run"]>) {
      page = (this as unknown as { page: typeof page }).page;
      return looks.apply(this, given);
    };
    try {
      let words = "";
      const { outcome } = await run([
        () => [shade(RED)],
        async () => { await page!.evaluate(`let n = 0; void setInterval(() => history.replaceState(null, "", "?n=" + n++), 1)`); return [use("inspect")]; },
        (turn) => { words = wordsOf(turn); return [seenIn(viewsIn(turn)[0]![0], "Measured")]; },
        () => answered(),
      ]);
      assert.match(words, /Measured by code[^]*\[The window went to another address, or loaded its page anew, meanwhile/);
      assert.deepEqual(pagesOf(outcome), [["Measured", "not collected", undefined]]);
    } finally {
      AgentBrowser.prototype.run = looks;
    }
  });

  test("a page that does not open: what is said of that is not given the name of the page before, and the window it left is a view of its own, with its picture", async () => {
    let words = "";
    let views: number[] = [];
    const { outcome } = await run([() => [shade(RED)], () => [use("navigate", { url: "/breaks" })], (turn) => { words = wordsOf(turn); views = viewsIn(turn).flat(); return [seenIn(views[0], "Does not open"), seenIn(views.at(-1), "Shown")]; }, () => answered()]);
    assert.match(words, /navigate did not work[^]*\[The window went to another address, or loaded its page anew, meanwhile, or may have/);
    assert.deepEqual(pagesOf(outcome).map(([title, where]) => [title, where]), [["Does not open", "not collected"], ["Shown", "Page: a page that is not a web address. Showing 0–800 of 800px down the page."]]);
    assert.deepEqual(outcome.findings.map((one) => one.picture), [undefined, "finding-2.jpg"]);
  });

  test("a navigation that brings no page, and leaves the window where it was: what is said of that is of no known page, and the window has its view", async () => {
    const { outcome } = await run([() => [shade(RED)], () => [use("navigate", { url: "/no-page" })], (turn) => [seenIn(viewsIn(turn)[0]![0], "Brings none"), seenIn(viewsIn(turn).flat().at(-1), "Shown")], () => answered()]);
    assert.deepEqual(pagesOf(outcome), [["Brings none", "not collected", undefined], ["Shown", `Page: /shade/${RED}`, "finding-2.jpg"]]);
  });

  test("a fresh session whose page does not open: what is said of that is of no known page, and the agent is told", async () => {
    let words = "";
    const { outcome } = await run([
      // The run asks for the page itself first, before its browser opens it.
      () => { opensLeft = 1; return [use("fresh_session", { reason: "A clean start." })]; },
      (turn) => { words = wordsOf(turn); return [seenIn(viewsIn(turn)[0]![0], "Does not open")]; },
      () => answered(),
    ], { startPath: "/opens-once" });
    assert.match(words, /the page under test could not be opened in it[^]*\[The window went to another address, or loaded its page anew, meanwhile, or may have/);
    assert.deepEqual(pagesOf(outcome), [["Does not open", "not collected", undefined]]);
  });

  test("a navigation that a limit refuses before it is asked for leaves the window as it is: what is said of it is of that page", async () => {
    const { outcome } = await run([() => [shade(RED)], () => [use("navigate", { url: "https://elsewhere.example/" })], (turn) => { assert.doesNotMatch(wordsOf(turn), /The window went to another address/); return [seenIn(viewsIn(turn)[0]![0], "Refused")]; }, () => answered()]);
    assert.deepEqual(pagesOf(outcome), [["Refused", `Page: /shade/${RED}`, "finding-1.jpg"]]);
  });

  test("a view the browser still fades into from the page before keeps no picture", async () => {
    let view: number | undefined;
    const { outcome, kept } = await run([
      () => [use("navigate", { url: "/fades/8000" })],
      () => [use("left_click", { target: { type: "coordinate", x: 60, y: 115 } })],
      (turn) => { view = viewsIn(turn)[0]![0]; return [seenIn(view)]; },
      () => answered(),
    ]);
    assert.match(outcome.findings[0]!.where, /^Page: \/faded\/8000 /);
    assert.equal(outcome.findings[0]!.picture, undefined);
    assert.deepEqual(await kept(), []);
  });

  test("the agent is given no picture of a page the browser still fades into, and one that is there soon is waited for", async () => {
    for (const [fade, given] of [[8_000, false], [600, true]] as const) {
      const pictures: boolean[] = [];
      const words: string[] = [];
      const look = (turn: Turn) => { pictures.push(JSON.stringify(turn.messages.at(-1)).includes('"image/jpeg"')); words.push(wordsOf(turn)); };
      const { outcome } = await run([
        () => [use("navigate", { url: `/fades/${fade}` })],
        () => [use("left_click", { target: { type: "coordinate", x: 60, y: 115 } }), use("screenshot"), use("zoom", { region: [0, 0, 400, 300] })],
        (turn) => { look(turn); return answered(); },
      ]);
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(pictures, [given], `a fade of ${fade} ms`);
      if (!given) assert.match(words[0]!, /No picture could be taken of the window as it is now\. Read the page instead\./);
    }
  });

  test("a picture asked for as the browser begins to fade waits for the end of a short fade, and shows nothing of a long one, in the page or in a frame of it", async () => {
    const own = AgentBrowser.prototype.run;
    const seen: Record<string, boolean> = {};
    const begins = "void document.startViewTransition(() => { document.querySelector('h1').textContent = 'Changed'; })";
    AgentBrowser.prototype.run = async function (this: AgentBrowser, name: string, input: unknown) {
      const { session } = this as unknown as { session: Session };
      const { page } = session;
      const long = page.url().endsWith("/8000");
      if (name === "screenshot" || name === "zoom") {
        await page.evaluate(begins);
        const made = await own.call(this, name, input);
        seen[`${name}, ${long ? "long" : "short"}`] = made.parts.some((part) => part.type === "image");
        return made;
      }
      if (name === "wait") {
        const frame = page.frames()[1];
        if (frame) await frame.evaluate(begins);
        else await page.evaluate(begins);
        const which = frame ? "in a frame" : long ? "long" : "short";
        seen[`live, ${which}`] = (await liveFrame(session)) !== undefined;
        if (long || frame) seen[`model, ${which}`] = await modelPicture(session).then(() => true, () => false);
      }
      return own.call(this, name, input);
    };
    try {
      const { outcome } = await run([
        () => [use("navigate", { url: "/fades/400" }), use("screenshot"), use("zoom", { region: [0, 0, 400, 300] }), use("wait", { duration: 0 })],
        () => [use("navigate", { url: "/fades/8000" }), use("screenshot")],
        () => [use("navigate", { url: "/fades/8000" }), use("zoom", { region: [0, 0, 400, 300] })],
        () => [use("navigate", { url: "/fades/8000" }), use("wait", { duration: 0 })],
        () => [use("navigate", { url: "/fades-within" }), use("wait", { duration: 0 })],
        () => answered(),
      ]);
      assert.equal(outcome.stopped, undefined);
    } finally {
      AgentBrowser.prototype.run = own;
    }
    assert.deepEqual(seen, {
      "screenshot, short": true, "zoom, short": true, "live, short": true,
      "screenshot, long": false, "zoom, long": false, "live, long": false, "model, long": false,
      "live, in a frame": false, "model, in a frame": false,
    });
  });

  test("a view the browser begins to fade away from as it is pictured keeps no picture", async () => {
    await asViewed("void document.startViewTransition(() => undefined)", async (arm) => {
      const { outcome, kept } = await run([() => { arm(); return [use("navigate", { url: "/fades/8000" })]; }, (turn) => [seenIn(viewsIn(turn)[0]!.at(-1))], () => answered()]);
      assert.match(outcome.findings[0]!.where, /^Page: \/fades\/8000 /);
      assert.equal(outcome.findings[0]!.picture, undefined);
      assert.deepEqual(await kept(), []);
    });
  });

  test("the pictures of views count toward what a session keeps: past it a finding has none, and is kept", async () => {
    const many = 20;
    const { outcome, kept, picture } = await run([
      () => [use("navigate", { url: "/noise-in-part" })],
      (turn) => Array.from({ length: many }, (_, index) => seenIn(viewsIn(turn)[0]![0], `Finding ${index + 1}`)),
      () => answered(),
    ]);
    assert.equal(outcome.findings.length, many);
    const files = await kept();
    const bytes = (await Promise.all(files.map((file) => picture(file)))).reduce((sum, one) => sum + one.length, 0);
    assert.ok(files.length > 1 && files.length < many, `${files.length} pictures kept`);
    assert.ok(bytes <= 3_000_000, `${bytes} bytes kept`);
  });

  test("the record says which view a finding was given for, also where there is none of that number", async () => {
    const { outcome } = await run([() => [shade(RED)], () => [seenIn(2), seenIn(99), finding(), seenIn({ odd: "x" })], () => answered()]);
    assert.deepEqual(outcome.steps.filter((step) => step.tool === "report_finding").map((step) => (step.input as { view?: unknown }).view), [2, 99, undefined, undefined]);
  });

  test("a picture taken before the run learned of a secret is not kept as evidence after it: the page may have shown it", async () => {
    let views: (number | undefined)[] = [];
    const { outcome, driver, kept } = await run([
      () => [use("navigate", { url: "/repeats" })],
      (turn) => { views = [viewsIn(turn)[0]![0]]; return [use("navigate", { url: "/signs-in" })]; },
      (turn) => { views.push(viewsIn(turn)[0]![0]); return [seenIn(views[0], "Before"), seenIn(views[1], "After")]; },
      () => answered(),
    ]);
    assert.deepEqual(outcome.findings.map((one) => [one.title, one.where.split(" (")[0], one.picture]), [["Before", "Page: /repeats", undefined], ["After", "Page: /signs-in", "finding-2.jpg"]]);
    assert.deepEqual(await kept(), ["finding-2.jpg"]);
    assert.match(wordsOf(driver.turns[3]!), /Finding 1 recorded; no picture of view 2 could be kept\./);
  });

  test("a secret the run learns while a picture is being taken is not in one that is kept: the page may have drawn it as text until just then", async () => {
    // The same words, as text until the picture is taken, and in a field that holds a secret by the time the page is read again.
    const swap = `document.body.innerHTML = '<input type="password" value="walrus-9-lantern" aria-label="Password">'`;
    await asViewed(swap, async (arm) => {
      let view: number | undefined;
      const { outcome } = await run([() => { arm(); return [use("navigate", { url: "/repeats" })]; }, (turn) => { view = viewsIn(turn)[0]!.at(-1); return [seenIn(view, "In the view")]; }, () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["In the view", "Page: /repeats", undefined]]);
    }, { after: true });
    await asViewed(swap, async (arm) => {
      const { outcome } = await run([() => [use("navigate", { url: "/repeats" })], () => { arm(); return [finding("As it was swapped"), finding("After")]; }, () => answered()]);
      assert.deepEqual(pagesOf(outcome), [["As it was swapped", "Page: /repeats", undefined], ["After", "Page: /repeats", "finding-2.jpg"]]);
    }, { after: true, quality: 70 });
  });

  for (const [what, first, value] of [["is one of the run's own words", undefined, "password"], ["comes after as many as are kept", "/many-secrets", "walrus-9-lantern"]] as const) {
    test(`a secret that ${what} is not kept as one, and the pictures taken before it was read are let go all the same`, async () => {
      let view: number | undefined;
      const { outcome } = await run([
        ...(first ? [() => [use("navigate", { url: first })]] : []),
        () => [use("navigate", { url: `/hides-later/${value}` })],
        (turn) => { view = viewsIn(turn)[0]![0]; return [use("left_click", { target: { type: "coordinate", x: 100, y: 25 } })]; },
        (turn) => [seenIn(view, "Before"), seenIn(viewsIn(turn)[0]!.at(-1), "After")],
        () => answered(),
      ]);
      assert.deepEqual(pagesOf(outcome), [["Before", `Page: /hides-later/${value}`, undefined], ["After", `Page: /hides-later/${value}`, "finding-2.jpg"]]);
    });
  }

  for (const [what, first, value] of [["is one of the run's own words", undefined, "password"], ["comes after as many as are kept", "/many-secrets", "walrus-9-lantern"]] as const) {
    test(`a secret that ${what}, met a second time: the field that holds it is covered in a picture taken before the field hides it`, async () => {
      const hides = () => use("navigate", { url: `/hides-later/${value}` });
      const press = () => use("left_click", { target: { type: "coordinate", x: 100, y: 25 } });
      let view: number | undefined;
      const { outcome, picture } = await run([
        ...(first ? [() => [use("navigate", { url: first })]] : []),
        () => [hides(), press()],
        () => [hides()],
        (turn) => { view = viewsIn(turn)[0]![0]; return [press()]; },
        () => [seenIn(view, "Before")],
        () => answered(),
      ]);
      assert.deepEqual(pagesOf(outcome), [["Before", `Page: /hides-later/${value}`, "finding-1.jpg"]]);
      // Within the field, clear of its words: the cover, or the white of a field.
      const [inside] = await coloursAt(await picture("finding-1.jpg"), [[140, 311]]);
      assert.ok(near(inside!, "3a3a3a"), `the field is covered (${inside})`);
    });
  }

  test("a secret that is one of the run's own words takes nothing out of what the agent reads of a later page, however many fields it has", async () => {
    let words = "";
    const { outcome } = await run([
      () => [use("navigate", { url: "/hides-later/password" }), use("left_click", { target: { type: "coordinate", x: 100, y: 25 } })],
      () => [use("navigate", { url: "/many-fields" }), use("read_page", { filter: "all" })],
      (turn) => { words = wordsOf(turn); return answered(); },
    ]);
    assert.equal(outcome.stopped, undefined);
    assert.equal(new Set(words.match(/item\d+x/g)).size, 199);
    assert.doesNotMatch(words, /not shown/);
  });

  test("a page that makes every picture slow does not take the pictures of the pages after it", async () => {
    // Slow for as many pictures as the time for them lasts, and one more.
    await asViewed("new Promise((resolve) => setTimeout(resolve, 1200))", async (arm) => {
      const colours = Array.from({ length: 11 }, (_, index) => `${index.toString(16)}00000`);
      let views: number[][] = [];
      const { outcome } = await run([
        () => { arm(); return colours.map(shade); },
        (turn) => { views = viewsIn(turn); return views.slice(0, 10).map((one, index) => seenIn(one[0], `Finding ${index + 1}`)); },
        () => answered(),
      ], { stepDeadlineMs: 6_000 });
      const pictured = outcome.findings.map((one) => one.picture !== undefined);
      assert.ok(pictured.slice(0, 7).includes(false), `the time for them ran out (${pictured})`);
      assert.deepEqual(pictured.slice(-2), [true, true], `${pictured}`);
    }, { times: 6 });
  });

  test("the time for views between steps is not spent by the one that ends a turn: an agent that reads, a turn at a time, has the picture of each", async () => {
    await asViewed("new Promise((resolve) => setTimeout(resolve, 1200))", async (arm) => {
      const { outcome } = await run([
        () => { arm(); return [shade(RED)]; },
        ...Array.from({ length: 6 }, () => () => [read()]),
        (turn) => [seenIn(viewsIn(turn)[0]![0], "Read just now")],
        // Between two steps of a turn after them: the time for such views is still there.
        () => [read(), shade(GREEN)],
        (turn) => [seenIn(viewsIn(turn)[0]![0], "Read between steps")],
        () => answered(),
      ], { stepDeadlineMs: 6_000 });
      assert.deepEqual(pagesOf(outcome), [["Read just now", `Page: /shade/${RED}`, "finding-1.jpg"], ["Read between steps", `Page: /shade/${RED}`, "finding-2.jpg"]]);
    }, { times: 100 });
  });

  test("a page that makes every picture slow holds a test up for a limited time in all: past it, views taken between steps have their page and no picture", async () => {
    await asViewed("new Promise((resolve) => setTimeout(resolve, 1200))", async (arm) => {
      const colours = Array.from({ length: 10 }, (_, index) => `${index}00000`);
      let views: number[][] = [];
      const { outcome } = await run([
        () => { arm(); return colours.map(shade); },
        (turn) => { views = viewsIn(turn); return views.slice(0, 9).map((one, index) => seenIn(one[0], `Finding ${index + 1}`)); },
        () => answered(),
      ], { stepDeadlineMs: 6_000 });
      assert.equal(outcome.stopped, undefined);
      assert.deepEqual(outcome.findings.map((one) => one.where.split(/ \(|\. /)[0]), colours.slice(0, 9).map((colour) => `Page: /shade/${colour}`));
      const pictured = outcome.findings.map((one) => one.picture !== undefined);
      assert.equal(pictured[0], true, "the first has its picture");
      assert.deepEqual(pictured.slice(6), [false, false, false], "the last have none");
    }, { times: 100 });
  });

  test("a picture of a view larger than any that is kept is kept with less detail, at its size", async () => {
    let view: number | undefined;
    const { outcome, kept, picture } = await run([() => [use("navigate", { url: "/noise" })], (turn) => { view = viewsIn(turn)[0]![0]; return [seenIn(view)]; }, () => answered()]);
    assert.equal(outcome.stopped, undefined);
    assert.match(outcome.findings[0]!.where, /^Page: \/noise /);
    const file = await picture(outcome.findings[0]!.picture);
    assert.ok(file.length <= CAPTURE_LIMITS.screenshotBytes, `${file.length} bytes`);
    assert.equal((await kept()).length, 1);
  });

  test("on a page that has stopped answering, a finding seen in an earlier view still has its page and its picture: the page is asked nothing", async () => {
    let view: number | undefined;
    const { outcome, picture } = await run([
      () => [shade(RED)],
      (turn) => { view = viewsIn(turn)[0]![0]; return [use("navigate", { url: "/stops" })]; },
      async () => { await new Promise((resolve) => setTimeout(resolve, 2_500)); return [seenIn(view)]; },
    ], { stepDeadlineMs: 6_000 });
    assert.match(outcome.stopped ?? "", /^The page stopped responding during a step/);
    assert.match(outcome.findings[0]!.where, new RegExp(`^Page: /shade/${RED} `));
    assert.ok(near(await middle(await picture(outcome.findings[0]!.picture)), RED));
  });

  test("a page that freezes as a view is taken holds the test up for no longer than a step, and what was seen before it is kept", async () => {
    await asViewed("for (;;) {}", async (arm) => {
      let view: number | undefined;
      const began = Date.now();
      const { outcome } = await run([
        () => [shade(RED)],
        (turn) => { view = viewsIn(turn)[0]![0]; return [seenIn(view)]; },
        () => { arm(); return [shade(GREEN), read(), shade(BLUE)]; },
        () => answered(),
      ], { stepDeadlineMs: 6_000 });
      assert.ok(Date.now() - began < 25_000, `it returned in ${Date.now() - began} ms`);
      assert.equal(outcome.findings[0]!.picture, "finding-1.jpg");
    });
  });

  test("a window on another website is no view: nothing of it is pictured or named, and no result carries a number for it", async () => {
    const onSite = AgentBrowser.prototype.onSite;
    let away = false;
    AgentBrowser.prototype.onSite = function (this: AgentBrowser, ...given: Parameters<AgentBrowser["onSite"]>) {
      return away && given.length === 0 ? false : onSite.apply(this, given);
    };
    const home = AgentBrowser.prototype.home;
    AgentBrowser.prototype.home = async function (this: AgentBrowser, ...given: Parameters<AgentBrowser["home"]>) {
      return away ? undefined : home.apply(this, given);
    };
    try {
      let views: number[][] = [];
      const { outcome } = await run([
        () => { away = true; return [read()]; },
        // A step that failed is followed by the window as it is: that is no view either.
        (turn) => { views = viewsIn(turn); return [use("left_click", { target: { type: "ref", ref: "ref_999" } })]; },
        (turn) => { views.push(...viewsIn(turn)); away = false; return [seenIn(2)]; },
        () => answered(),
      ]);
      assert.deepEqual(views.flat(), []);
      assert.equal(outcome.findings[0]!.where.split(" (")[0], "Page: /");
    } finally {
      AgentBrowser.prototype.onSite = onSite;
      AgentBrowser.prototype.home = home;
    }
  });
});

describe("the agent core's model", () => {
  test("is its own setting, checked like every other", () => {
    assert.deepEqual(agentRoutingFromEnv({}), { model: SONNET, effort: "high" });
    assert.deepEqual(agentRoutingFromEnv({ RELEASEPROOF_MODEL_AGENT: HAIKU, RELEASEPROOF_EFFORT_AGENT: "low" }), { model: HAIKU, effort: "low" });
    assert.deepEqual(agentRoutingFromEnv({ RELEASEPROOF_MODEL: HAIKU }), { model: HAIKU, effort: "high" });
    assert.throws(() => agentRoutingFromEnv({ RELEASEPROOF_MODEL_AGENT: "gpt-9" }));
    assert.throws(() => agentRoutingFromEnv({ RELEASEPROOF_MODEL_AGENT: OPUS }));
    assert.equal(agentRoutingFromEnv({ RELEASEPROOF_MODEL_AGENT: OPUS, RELEASEPROOF_ALLOW_OPUS: "on" }).model, OPUS);
    assert.deepEqual(agentRoutingFromEnv({ RELEASEPROOF_MODEL_AGENT: SONNET_NEXT }), { model: SONNET_NEXT, effort: "high" });
    assert.throws(() => agentRoutingFromEnv({ RELEASEPROOF_EFFORT_AGENT: "extreme" }));
  });

  test("is chosen for a benchmark sweep by name, and a name the engine would refuse is refused before the sweep", () => {
    assert.deepEqual(configOf("agent").env, {});
    assert.deepEqual(configOf("agent:model=claude-haiku-5-5,effort=low").env, { RELEASEPROOF_MODEL: HAIKU, RELEASEPROOF_EFFORT: "low" });
    assert.deepEqual(configOf("agent:model=claude-opus-5-5").env, { RELEASEPROOF_MODEL: OPUS, RELEASEPROOF_ALLOW_OPUS: "on" });
    assert.deepEqual(configOf("agent:model=claude-sonnet-5-6").env, { RELEASEPROOF_MODEL: SONNET_NEXT });
    assert.throws(() => configOf("agent:model=claude-haiku-9"), /is not a model/);
    // The agent core has no stages to give a model each.
    assert.throws(() => configOf("agent:execute=claude-haiku-5-5"), /not a model setting of agent: model, effort,/);
  });
});
