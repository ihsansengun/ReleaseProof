// A step that did not work says what kind of failure it met, decided by code from where the error came from and never
// from its words, so that a reader can be told what happened without being shown the executor's malformed input or the
// engine's notes to the executor. The executor's own words for how a scenario ended are kept apart from the engine's.
// A real browser, a stand-in application on this machine, no model.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium, errors as browserErrors, type ElementHandle } from "playwright";
import { ask, askAll, askElement, askPage } from "../src/execute/apart.ts";
import { closeSession, openSession, runScenario } from "../src/execute/run.ts";
import { failureOf, FormError, NotFound, runTool } from "../src/execute/tools.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest, type Scenario, type ScenarioResult, type Step } from "../src/schema.ts";

const PAGE = `<!doctype html><html><head><title>Shop</title></head><body>
<h1>Shop</h1><p data-testid="total">42</p><button disabled>Pay</button><button>Save</button><button>Save</button>
<a href="/next">Next</a></body></html>`;

const scenario: Scenario = {
  id: "S1",
  title: "Total shown",
  basis: "requirement",
  requirementIds: [],
  intent: "i",
  fixtures: {},
  assertions: [{ id: "A1", description: "the total", kind: "text_equals", expected: { literal: "42" } }],
};

async function app(): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

type Run = (tool: string, input: Record<string, unknown>) => Promise<{ ok: boolean; output: string }>;

/** One session on the stand-in application, driven step by step, closed as a run closes it. */
async function session(work: (run: Run) => Promise<void>): Promise<ScenarioResult> {
  const { baseUrl, server } = await app();
  const open = await openSession({ scenario, manifest: Manifest.parse({ baseUrl }), outDir: mkdtempSync(path.join(tmpdir(), "rp-failures-")) });
  try {
    await open.session.page.goto(baseUrl);
    // The browser's own wait, short, so that a control that never becomes usable times out within the test.
    open.session.page.setDefaultTimeout(1_500);
    await work((tool, input) => runTool(open.session, tool, input));
    open.session.outcome ??= { kind: "stopped", reason: "The executor stopped without calling finish." };
    return await closeSession(open, { mode: "agent" });
  } finally {
    server.close();
  }
}

const failures = (result: ScenarioResult) => result.steps.map((step) => [step.tool, step.ok, step.failure]);

test("each step that did not work says what kind of failure it met, and a step that worked says none", async () => {
  const result = await session(async (run) => {
    await run("teleport", { to: "/" });
    await run("click", { element: { by: "sideways", value: "Pay" } });
    await run("click", { element: { by: "role", value: "Pay" } });
    await run("navigate", { path: "next" });
    await run("click", { element: { by: "role", role: "button", value: "Checkout" } });
    await run("click", { element: { by: "role", role: "button", value: "Save" } });
    await run("click", { element: { by: "role", role: "button", value: "Pay" } });
    await run("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "total" } });
    await run("check", { assertionId: "A9", target: { source: "page", by: "testid", value: "total" } });
    await run("fill", { element: { by: "testid", value: "total" }, text: "7" });
  });
  assert.deepEqual(failures(result), [
    // Not in a form the tools take: a tool that does not exist, input the tool does not accept, a role left out, a
    // path that is not one.
    ["teleport", false, "form"],
    ["click", false, "form"],
    ["click", false, "form"],
    ["navigate", false, "form"],
    // Nothing on the page fits, or more than one thing does.
    ["click", false, "not-found"],
    ["click", false, "not-found"],
    // The one button that fits never becomes usable, and the browser's wait runs out.
    ["click", false, "timeout"],
    ["check", true, undefined],
    // The engine's own rule: the plan has no such comparison.
    ["check", false, "refused"],
    // The browser cannot type into a paragraph.
    ["fill", false, "browser"],
  ]);
  // What the executor is told is unchanged: the failure's own words, for it to act on.
  assert.match(result.steps[0]!.summary, /^Error: Unknown tool "teleport"\.$/);
  assert.equal(result.assertionResults.length, 1, "the comparison that could be made was made");
});

test("the kind comes from where the error came from, never from its words", () => {
  const timeout = new browserErrors.TimeoutError("locator.click: Timeout 1500ms exceeded.");
  assert.equal(failureOf(timeout), "timeout");
  assert.equal(failureOf(new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/")), "browser");
  assert.equal(failureOf(new Error("locator.fill: Error: Element is not an <input>")), "browser");
  assert.equal(failureOf(new FormError("Invalid input")), "form");
  assert.equal(failureOf(new NotFound("Expected exactly one element")), "not-found");
  // Words that read like the browser's, or like a timeout, from the engine itself: still the engine's.
  assert.equal(failureOf(new Error("Timeout: the plan says locator.click")), "refused");
  assert.equal(failureOf(new Error("Assertion A1 has no expected value in the plan.")), "refused");
  assert.equal(failureOf("a string, not an error"), "refused");
  for (const fault of [new TypeError("x is undefined"), new RangeError("bad length"), new ReferenceError("y"), new SyntaxError("z")]) {
    assert.equal(failureOf(fault), "internal", fault.name);
  }
});

test("a question to a page that gets no answer is the browser's failure, not a rule of the engine's", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<input>" }));
    await page.goto("http://page.test/");
    const kindOf = (asked: Promise<unknown>) => asked.then(() => "answered", failureOf);
    const fails = () => { throw new TypeError("no such thing"); };
    const field = page.locator("input");
    const held = (await page.$("input")) as ElementHandle<Element>;
    const failed = await Promise.all([ask(field, fails), ask(held, fails), askAll(field, fails), askPage(page, fails), askElement(field, fails)].map(kindOf));
    assert.deepEqual(failed, failed.map(() => "browser"));
    // An element whose page has gone.
    await page.goto("http://page.test/next");
    const gone = await Promise.all([ask(held, () => 1), ask(field, () => 1, undefined, { beside: held }), askElement(held, () => null)].map(kindOf));
    assert.deepEqual(gone, gone.map(() => "browser"));
  } finally {
    await browser.close();
  }
});

test("the executor's own words for how a scenario ended are kept apart from the engine's, and only when they are its own", async () => {
  const completed = await session(async (run) => {
    await run("finish", { outcome: "completed", reason: "The total was the only thing to read." });
  });
  assert.equal(completed.executorReason, "The total was the only thing to read.");
  assert.ok(completed.reason.includes("The total was the only thing to read."), "the reason is as it was, with the engine's words around them");
  assert.notEqual(completed.reason, completed.executorReason);

  const blocked = await session(async (run) => {
    await run("finish", { outcome: "blocked", reason: "No way to the cart from here." });
  });
  assert.equal(blocked.verdict, "blocked");
  assert.equal(blocked.executorReason, "No way to the cart from here.");

  // Ended by the engine: there are no words of the executor's to keep.
  const stopped = await session(async (run) => {
    await run("click", { element: { by: "role", role: "button", value: "Checkout" } });
  });
  assert.equal(stopped.executorReason, undefined);
  assert.match(stopped.reason, /The executor stopped without calling finish\./);

  // A finish the engine refused ended nothing, and its words are nobody's reason.
  const refused = await session(async (run) => {
    const answer = await run("finish", { outcome: "blocked", reason: "The application failed.", cause: "application-error" });
    assert.equal(answer.ok, false);
  });
  assert.equal(refused.executorReason, undefined);
  assert.equal(refused.steps[0]!.failure, "refused");
});

test("a run watched live is told the kind of each failure and, apart, the executor's own words when it ended", async () => {
  const { baseUrl, server } = await app();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-failures-live-"));
  const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
  const events = async (name: string, steps: Step[]) => {
    const live = path.join(dir, name);
    await runScenario({
      scenario,
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, `${name}-scenario`),
      mode: { kind: "replay", steps },
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(live), attempt: "first" },
    });
    return readFileSync(path.join(live, "events.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  };
  try {
    // A recorded step that worked then and does not now: the replay stops there, and the engine ended the scenario.
    const diverged = await events("diverged", [step("click", { element: { by: "role", role: "button", value: "Checkout" } }), step("finish", { outcome: "completed", reason: "Done." })]);
    const failed = diverged.find((event) => event.kind === "step")!;
    assert.deepEqual([failed.ok, failed.failure, typeof failed.note], [false, "not-found", "string"]);
    const stopped = diverged.find((event) => event.kind === "scenario" && event.state === "ended")!;
    assert.equal(stopped.executorReason, undefined);

    const finished = await events("finished", [step("navigate", { path: "/" }), step("finish", { outcome: "completed", reason: "Read what there was to read." })]);
    for (const event of finished.filter((one) => one.kind === "step")) assert.deepEqual([event.ok, event.failure], [true, undefined]);
    const ended = finished.find((event) => event.kind === "scenario" && event.state === "ended")!;
    assert.equal(ended.executorReason, "Read what there was to read.");
    assert.notEqual(ended.reason, ended.executorReason);
  } finally {
    server.close();
  }
});
