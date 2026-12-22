// What a run reports while it runs, for someone watching (`--live`): an event for each thing that happened, when it
// happened, and a covered picture of the browser after each step. Nothing typed is in it, a page is named by its
// path alone, and limits hold. A real browser, a stand-in application on this machine, no model.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { keptWords } from "../src/agent/browser.ts";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { runScenario } from "../src/execute/run.ts";
import { runTool } from "../src/execute/tools.ts";
import type { AuthorityInputs } from "../src/ingest/context.ts";
import { LIVE_LIMITS, LiveLog, livePath, typedHidden } from "../src/live.ts";
import { runPipeline } from "../src/pipeline.ts";
import { Manifest, type AnalysisDraft, type PlanDraft, type PullRequest, type Scenario, type Step, type Ticket } from "../src/schema.ts";
import { Authority } from "../src/sources.ts";

async function app(): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://app");
    const html = (title: string, body: string) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><head><title>${title}</title></head><body style="margin:0">${body}</body></html>`);
    };
    // The link names what the criteria are about: discovery, guided by them in every run, follows it.
    if (url.pathname === "/") return html("Home", `<h1>Home</h1><a href="/form">Messages</a>`);
    if (url.pathname === "/boxed") {
      const at = (top: number, left: number, width: number, height: number) => `position:absolute;box-sizing:border-box;margin:0;border:0;padding:0;top:${top}px;left:${left}px;width:${width}px;height:${height}px`;
      return html(
        "Boxed",
        `<label style="${at(10, 10, 60, 20)}" for="n">Name</label><input id="n" type="text" style="${at(50, 100, 200, 30)}">
        <button style="${at(120, 40, 90, 24)}" onclick="this.remove()">Vanish</button>
        <button style="${at(160, 40, 90, 24)}" onclick="this.style.display='none'">Hide</button>
        <button style="${at(200, 300, 120, 36)}" onclick="this.textContent='Pressed'">Stay</button>
        <p data-testid="near" style="${at(260, 20, 80, 20)}">60</p>
        <button style="${at(300, 300, 120, 36)}" onclick="this.style.top='5000px'">Away</button>`,
      );
    }
    if (url.pathname === "/quiet") return html("Quiet", `<h1>Quiet page</h1><p data-testid="value">60</p><a href="/form">Next</a>`);
    if (url.pathname === "/form") {
      return html("Form", `<h1>Form</h1><p data-testid="count">2</p><label>Name <input type="text"></label>
        <label for="p" style="display:block;font-size:40px">Password</label><input id="p" type="password" style="display:block;width:1200px;height:500px;font-size:300px">`);
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("Not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

type Event = Record<string, unknown> & { seq: number; at: string; kind: string };
const eventsOf = (dir: string): Event[] =>
  readFileSync(path.join(dir, "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Event);

const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
const FINISH = step("finish", { outcome: "completed", reason: "Done." });
const SCENARIO: Scenario = {
  id: "S1",
  title: "Points shown",
  basis: "requirement",
  requirementIds: [],
  intent: "Look at pages.",
  fixtures: {},
  assertions: [
    { id: "A1", description: "The points shown", kind: "text_equals", expected: { literal: "60" } },
    { id: "A2", description: "The points shown again", kind: "text_equals", expected: { literal: "61" } },
  ],
};

async function replay(steps: Step[]): Promise<{ events: Event[]; live: string }> {
  const { baseUrl, server } = await app();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-"));
  const live = path.join(dir, "live");
  try {
    await runScenario({
      scenario: SCENARIO,
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "scenario"),
      mode: { kind: "replay", steps },
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(live), attempt: "first" },
    });
    return { events: eventsOf(live), live };
  } finally {
    server.close();
  }
}

async function pixel(file: string, x: number, y: number): Promise<number[]> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(
      async ({ data, x, y }) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
      },
      { data: readFileSync(file).toString("base64"), x, y },
    );
  } finally {
    await browser.close();
  }
}

test("a step's picture says where the element it acted on lies, once the action is done, and only while it is shown", async () => {
  const { events } = await replay([
    step("navigate", { path: "/boxed" }),
    step("fill", { element: { by: "label", value: "Name" }, text: "Ada" }),
    step("click", { element: { by: "role", role: "button", value: "Stay" } }),
    // Gone from the page, or hidden, once the action is done: no place to show.
    step("click", { element: { by: "role", role: "button", value: "Vanish" } }),
    step("click", { element: { by: "role", role: "button", value: "Hide" } }),
    // Moved out of the viewport by the action: no place within the picture.
    step("click", { element: { by: "role", role: "button", value: "Away" } }),
    // A reading: the element read, where it lies in the picture.
    step("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "near" } }),
    FINISH,
  ]);
  const steps = events.filter((e) => e.kind === "step");
  assert.deepEqual(steps.map((e) => e.tool), ["navigate", "fill", "click", "click", "click", "click", "check", "finish"]);
  assert.ok(steps.every((e) => e.ok), JSON.stringify(steps.map((e) => e.note)));
  assert.ok(steps.slice(0, 7).every((e) => typeof e.frame === "string"), "each step on the page has its picture");
  assert.deepEqual(
    steps.map((e) => e.box),
    [undefined, { x: 100, y: 50, width: 200, height: 30 }, { x: 300, y: 200, width: 120, height: 36 }, undefined, undefined, undefined, { x: 20, y: 260, width: 80, height: 20 }, undefined],
  );
  // A place and a size, and nothing the element shows.
  for (const event of steps.filter((e) => e.box !== undefined)) assert.deepEqual(Object.keys(event.box as object).sort(), ["height", "width", "x", "y"]);
});

test("each step is reported as it is taken: the tool, what it acted on, the page it ended on and a picture of it", async () => {
  const { events, live } = await replay([step("navigate", { path: "/quiet" }), step("click", { element: { by: "role", role: "link", value: "Next" } }), FINISH]);
  assert.deepEqual(
    events.map((e) => `${e.kind}${e.kind === "scenario" ? ` ${String(e.state)}` : e.kind === "step" ? ` ${String(e.tool)}` : ""}`),
    ["scenario started", "step navigate", "step click", "step finish", "scenario ended"],
  );
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4, 5], "numbered in the order they happened");
  const [started, navigate, click, finish, ended] = events;
  assert.equal(started!.scenario, "S1");
  assert.equal(started!.title, "Points shown");
  assert.equal(started!.attempt, "first");
  assert.deepEqual([navigate!.step, navigate!.target, navigate!.path, navigate!.ok], [1, "/quiet", "/quiet", true]);
  assert.deepEqual([click!.step, click!.target, click!.path], [2, 'role link "Next"', "/form"]);
  assert.deepEqual([finish!.step, finish!.target, finish!.rationale], [3, "completed", "Done."]);
  // The verdict of this attempt, as the engine computed it: two planned comparisons were never made.
  assert.equal(ended!.state, "ended");
  assert.equal(typeof ended!.verdict, "string");
  assert.notEqual(ended!.verdict, "passed");
  for (const taken of [navigate, click, finish]) {
    const frame = taken!.frame as string;
    assert.match(frame, /^frames\/\d+\.jpg$/);
    const bytes = readFileSync(path.join(live, frame));
    assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xd8], "a JPEG");
    assert.ok(bytes.length <= LIVE_LIMITS.frameBytes);
  }
  assert.deepEqual(readdirSync(path.join(live, "frames")).filter((name) => name.endsWith(".part")), [], "no picture is left half written");
  for (const event of events) assert.ok(!Number.isNaN(Date.parse(event.at)));
});

test("nothing typed is written, and a page is named by its path alone: never its query", async () => {
  const { events, live } = await replay([
    step("navigate", { path: "/form?token=abc123secret" }),
    step("fill", { element: { by: "label", value: "Name" }, text: "Ada-Lovelace-7731" }),
    step("fill", { element: { by: "label", value: "Password" }, text: "{{secret:user.password}}" }),
    step("click", { element: { by: "text", value: "Name" }, rationale: "Check that ada-lovelace-7731 stays in the field." }),
    { ...FINISH, input: { outcome: "completed", reason: "Typed Ada-Lovelace-7731 and finished." } },
  ]);
  const written = readFileSync(path.join(live, "events.jsonl"), "utf8");
  for (const kept of ["Ada-Lovelace-7731", "7731", "abc123secret", "token", "secret:user"]) assert.ok(!written.includes(kept), `${kept} is in ${written}`);
  // Where the executor's own words, or what the run said back, repeat a value it typed, the value is hidden.
  for (const event of events) for (const words of [event.rationale, event.note, event.reason]) if (typeof words === "string") assert.ok(!/lovelace/i.test(words), words);
  const fills = events.filter((e) => e.tool === "fill");
  assert.deepEqual(fills.map((e) => e.target), ['label "Name"', 'label "Password"'], "what was acted on, and nothing of what was typed");
  assert.deepEqual(events.filter((e) => e.kind === "step").map((e) => e.path), ["/form", "/form", "/form", "/form", "/form"]);
  assert.equal(events.find((e) => e.tool === "click")!.rationale, "Check that {{typed}} stays in the field.");
  assert.equal(events.find((e) => e.tool === "finish")!.rationale, "Typed {{typed}} and finished.");
  assert.deepEqual(typedHidden("a {{secret:x}} and ADA here", ["{{secret:x}}", "ada", "ADA-x"]), "a {{typed}} and ADA here", "values shorter than four are left");
});

test("a picture is covered where a password field is, as the run's step pictures are", async () => {
  const { events, live } = await replay([
    step("navigate", { path: "/form" }),
    step("fill", { element: { by: "label", value: "Password" }, text: "{{secret:user.password}}" }),
    FINISH,
  ]);
  const shots = events.filter((e) => e.kind === "step" && typeof e.frame === "string");
  assert.equal(shots.length, 3);
  for (const shot of shots) {
    // The middle of the field, read back out of the picture: one flat colour, not what was typed. A JPEG is near it.
    const [r, g, b] = await pixel(path.join(live, shot.frame as string), 600, 400);
    for (const channel of [r!, g!, b!]) assert.ok(Math.abs(channel - 0x3a) <= 4, `step ${String(shot.step)}: ${r},${g},${b}`);
  }
});

test("a comparison is reported as code made it: the planned description, what was expected, what was read and whether they matched", async () => {
  const { events } = await replay([
    step("navigate", { path: "/quiet" }),
    step("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "value" } }),
    step("check", { assertionId: "A2", target: { source: "page", by: "testid", value: "value" } }),
    FINISH,
  ]);
  const checks = events.filter((e) => e.kind === "check");
  assert.deepEqual(
    checks.map((e) => [e.check, e.description, e.expected, e.observed, e.matched]),
    [
      ["A1", "The points shown", "60", "60", true],
      ["A2", "The points shown again", "61", "60", false],
    ],
  );
  // Each comes right after the step that made it.
  const order = events.map((e) => (e.kind === "check" ? `check ${String(e.check)}` : e.kind === "step" ? `step ${String(e.step)}` : e.kind));
  assert.deepEqual(order, ["scenario", "step 1", "step 2", "check A1", "step 3", "check A2", "step 4", "scenario"]);
});

test("a path is named without its query, and never when it is on another site", () => {
  assert.equal(livePath("/account/orders?session=abc#top"), "/account/orders");
  assert.equal(livePath("http://127.0.0.1:4000/cart?x=1", "http://127.0.0.1:4000"), "/cart");
  assert.equal(livePath("https://elsewhere.example/cart", "http://127.0.0.1:4000"), undefined);
  assert.equal(livePath("about:blank", "http://127.0.0.1:4000"), undefined);
  assert.equal(livePath(`/${"a".repeat(500)}`)!.length, 201, "clipped to 200 and marked");
});

test("a path is read for tokens whole, before it is clipped: a token cut short by the clip would no longer read as one", () => {
  const token = "9f8e7d6c5b4a39281706f5e4d3c2b1a0";
  // The token begins ten characters before the clip and ends well after it.
  const address = `/${"x".repeat(188)}/${token}/end`;
  assert.equal(livePath(address, undefined, keptWords), `/${"x".repeat(188)}/…/end`);
});

test("a path longer than 1,000 characters is not judged and reads as nothing, so the work stays small however long it is", () => {
  const token = "9f8e7d6c5b4a39281706f5e4d3c2b1a0";
  // A path of 1,000 characters is still judged whole, and one more makes it too long to judge.
  const judged = `/${token}/${"x".repeat(1_000 - token.length - 2)}`;
  assert.equal(judged.length, 1_000);
  assert.equal(livePath(judged, undefined, keptWords), `/…/${"x".repeat(197)}…`);
  assert.equal(livePath(`${judged}x`, undefined, keptWords), "/…");
  // Two million characters with a digit in one part. The filter's e-mail rule takes time that grows with the square
  // of the length: about an hour on this one, if it were judged.
  const huge = `/u/${"a.".repeat(1_000_000)}1/end`;
  const began = performance.now();
  assert.equal(livePath(huge, undefined, keptWords), "/…");
  const took = performance.now() - began;
  assert.ok(took < 100, `a path of two million characters took ${Math.round(took)} ms`);
  // A path is judged only where something judges it: without `kept`, a long one is clipped as before.
  assert.equal(livePath(`/${"a".repeat(1_500)}`)!.length, 201);
});

test("a part of a path with an escaped mark of a query or a parameter in it reads as nothing", () => {
  assert.equal(livePath("/x/name%3DJane%20Roe/end", undefined, keptWords), "/x/…/end");
  assert.equal(livePath("/s/a%26b/end", undefined, keptWords), "/s/…/end");
  assert.equal(livePath("/s/next%3Fpage/end", undefined, keptWords), "/s/…/end");
});

test("a path that names a page as words do stays readable, in any script", () => {
  for (const named of ["/products/blue-shirt/reviews", "/menu/caf%C3%A9", "/city/%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0", "/a//b/"]) {
    assert.equal(livePath(named, undefined, keptWords), named);
  }
});

test("limits hold: events past the limit and lines too long are left out and counted, never written in part", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-limits-"));
  const log = new LiveLog(dir);
  log.emit({ kind: "step", scenario: "S1", attempt: "first", step: 1, tool: "navigate", ok: true, path: `/${"p".repeat(LIVE_LIMITS.lineBytes)}` });
  assert.equal(log.leftOut.events, 1, "a line longer than the limit is left out whole");
  log.emit({ kind: "step", scenario: "S1", attempt: "first", step: 1, tool: "click", ok: true, rationale: "r".repeat(5_000), target: "t".repeat(5_000), note: "n".repeat(5_000) });
  const [clipped] = eventsOf(dir);
  assert.equal((clipped!.rationale as string).length, LIVE_LIMITS.text + 1);
  assert.equal((clipped!.target as string).length, 161);
  for (let i = 0; i < LIVE_LIMITS.events + 5; i += 1) log.emit({ kind: "stage", stage: "execute", state: "started" });
  assert.equal(eventsOf(dir).length, LIVE_LIMITS.events);
  assert.equal(log.leftOut.events, 1 + 5 + 1);
});

test("limits hold for pictures: one too large, or past the count, is left out and counted", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-frames-"));
  const log = new LiveLog(dir);
  assert.equal(log.frame(undefined), undefined);
  assert.equal(log.frame(Buffer.alloc(LIVE_LIMITS.frameBytes + 1)), undefined);
  assert.equal(log.leftOut.frames, 1);
  const names = Array.from({ length: LIVE_LIMITS.frames }, () => log.frame(Buffer.from([0xff, 0xd8, 0xff])));
  assert.equal(new Set(names).size, LIVE_LIMITS.frames);
  assert.ok(names.every((name) => name !== undefined && existsSync(path.join(dir, name))));
  assert.equal(log.frame(Buffer.from([0xff, 0xd8, 0xff])), undefined);
  assert.equal(log.leftOut.frames, 2);
});

test("an event says whether it was written, and a picture that no written event names can be taken back", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-taken-back-"));
  const log = new LiveLog(dir);
  const picture = Buffer.from([0xff, 0xd8, 0xff]);
  assert.equal(log.emit({ kind: "stage", stage: "execute", state: "started" }), true);
  const name = log.frame(picture)!;
  assert.equal(log.emit({ kind: "step", scenario: "S1", attempt: "first", step: 1, tool: "click", ok: true, path: `/${"p".repeat(LIVE_LIMITS.lineBytes)}`, frame: name }), false, "a line too long is not written");
  log.unframe(name);
  assert.equal(existsSync(path.join(dir, name)), false, "the picture no event names is taken away");
  assert.deepEqual(readdirSync(path.join(dir, "frames")), []);
  // Its place among the run's pictures is given back; its name is never given again.
  const names = Array.from({ length: LIVE_LIMITS.frames }, () => log.frame(picture));
  assert.ok(names.every((one) => one !== undefined && one !== name));
  assert.equal(log.frame(picture), undefined);
  // Past the limit on events, nothing is written either.
  for (let i = 0; i < LIVE_LIMITS.events; i += 1) log.emit({ kind: "stage", stage: "execute", state: "started" });
  assert.equal(log.emit({ kind: "ended" }), false);
});

test("a live log that cannot be written stops writing and never stops the run", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-broken-"));
  const blocked = path.join(dir, "not-a-directory");
  writeFileSync(blocked, "x");
  const log = new LiveLog(blocked);
  assert.doesNotThrow(() => log.emit({ kind: "ended" }));
  assert.equal(log.emit({ kind: "ended" }), false, "an event not written says so");
  assert.equal(log.frame(Buffer.from([0xff, 0xd8])), undefined);
});

// The whole run, driven by a stand-in for a live model: the stages in order, what discovery read, what the analysis
// found, the plan, each attempt with its steps and comparisons, the repeat of a mismatch, and the end.
const QUOTE = "The page shows 1 message.";
const ticket: Ticket = { key: "QT-1", summary: "Messages", description: `Acceptance criteria:\n1. ${QUOTE}`, comments: [] };
const pullRequest: PullRequest = { repo: "acme/site", number: 1, title: "QT-1", body: "", headSha: "a".repeat(40), headRef: "f", baseRef: "main", files: [] };
const authority: AuthorityInputs = {
  ticketProvenance: { via: "jira-api", site: "example.atlassian.net" },
  authority: Authority.parse({ requirementOwners: { github: [], jira: [], fixtureAuthors: [] } }),
  protectedRevision: "c".repeat(40),
  approvedDocs: [],
  commits: [pullRequest.headSha],
  comments: [],
};
const analysis: AnalysisDraft = {
  featureSummary: "Messages are counted.",
  requirements: [{ id: "R1", text: "One message shown", kind: "documented", sourceId: "T2", quote: QUOTE, relation: "none", relatedRequirementId: "" }],
  ambiguities: [{ id: "Q1", question: "Which page shows the messages?", why: "It decides where to read.", relatedRequirementIds: ["R1"], assumption: "The form page shows them.", needsAnswer: false }],
  risks: [],
  supersessions: [],
  contradictions: [],
};
const plan: PlanDraft = {
  scenarios: [
    {
      id: "S1",
      title: "Messages shown on the form",
      basis: "requirement",
      requirementIds: ["R1"],
      riskIds: [],
      intent: "open the form and count the messages shown",
      setup: "",
      fixtures: [],
      observations: [],
      status: "runnable",
      blockedReason: "",
      ambiguityIds: [],
      assertions: [{ id: "A1", description: "messages shown", kind: "number_equals", expectedNumber: 1, expectedText: null, expectedFormula: null, unit: "plain", alsoVerifies: [], requirementId: "R1" }],
    },
  ],
};
const standIn: Driver = {
  label: "stand-in for a live model (test)",
  live: true,
  async task(job) {
    if (job.name === "analyse") return job.schema.parse(analysis);
    if (job.name === "plan" || job.name === "plan-repair") return job.schema.parse(plan);
    throw new Error(`no answer for ${job.name}`);
  },
  async session(session) {
    await runTool(session, "navigate", { path: "/form", rationale: "The form shows the messages." });
    await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "count" }, rationale: "Read the count." });
    await runTool(session, "finish", { outcome: "completed", reason: "Compared." });
    return undefined;
  },
  async close() {},
};

test("a whole run is reported in the order it happened, from discovery to the repeat of a mismatch and the end", async () => {
  const { baseUrl, server } = await app();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-live-run-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  writeFileSync(manifestFile, "x");
  try {
    const report = await runPipeline({
      ticket,
      pullRequest,
      manifest: Manifest.parse({ baseUrl }),
      manifestFile,
      authority,
      driver: standIn,
      budget: new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES),
      outDir: path.join(dir, "out"),
      maxScenarios: 5,
      concurrency: 1,
      allowShaMismatch: true,
      questions: "assume",
      live: new LiveLog(path.join(dir, "live")),
    });
    const events = eventsOf(path.join(dir, "live"));
    const line = (e: Event) => {
      switch (e.kind) {
        case "stage":
          return `${String(e.stage)} ${String(e.state)}`;
        case "scenario":
          return `${String(e.scenario)} ${String(e.attempt)} ${String(e.state)}${e.state === "ended" ? ` ${String(e.verdict)}` : ""}`;
        case "step":
          return `  ${String(e.attempt)} ${String(e.tool)}`;
        case "check":
          return `  ${String(e.attempt)} check ${String(e.check)} ${e.matched ? "matched" : "mismatch"}`;
        case "visit":
          return `  visit ${String(e.path)}`;
        default:
          return e.kind;
      }
    };
    assert.deepEqual(events.map(line), [
      "ingest started",
      "ingest ended",
      "discover started",
      "  visit /",
      "  visit /form",
      "discover ended",
      "analyse started",
      "analyse ended",
      "analysis",
      "plan started",
      "plan ended",
      "plan",
      "execute started",
      "S1 first started",
      "  first navigate",
      "  first check",
      "  first check A1 mismatch",
      "  first finish",
      "S1 first ended failed",
      "execute ended",
      "confirm started",
      "S1 repeat started",
      "  repeat navigate",
      "  repeat check",
      "  repeat check A1 mismatch",
      "  repeat finish",
      "S1 repeat ended failed",
      "confirm ended",
      "ended",
    ]);
    const counts = events.find((e) => e.kind === "analysis")!;
    assert.deepEqual([counts.requirements, counts.questions, counts.assumed, counts.waiting], [1, 1, 1, 0]);
    const planned = events.find((e) => e.kind === "plan")!.scenarios as { id: string; title: string; status: string; checks: number }[];
    assert.deepEqual(planned, [{ id: "S1", title: "Messages shown on the form", status: "runnable", checks: 1 }]);
    for (const visit of events.filter((e) => e.kind === "visit")) {
      assert.equal(visit.as, "anonymous");
      assert.ok(existsSync(path.join(dir, "live", visit.frame as string)), "each page read has its picture");
    }
    // The report is the record: what the live log said of the attempts is what the run reports.
    assert.equal(report.results[0]!.verdict, "failed");
    assert.equal(report.confirmations.S1, "reproduced");
  } finally {
    server.close();
  }
});
