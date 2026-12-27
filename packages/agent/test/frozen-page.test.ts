// A page whose own script never ends answers nothing. A step on it ends, as one that took too long; that the page gave
// no answer is never read as there being no check that the visitor is human. A real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { discover } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { challengeFound, Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { startCovering } from "../src/execute/capture.ts";
import { inTime, runTool, type Session } from "../src/execute/tools.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest, type ScenarioResult } from "../src/schema.ts";

/** A page that freezes as soon as it is loaded. */
const STUCK = "<!doctype html><h1>Stuck</h1><script>addEventListener('load', () => setTimeout(() => { for (;;); }, 0));</script>";

/** A session on a page that is frozen for good (`freeze`), up to the end of `work`. */
async function frozen<T>(work: (session: Session) => Promise<T>, freeze = true): Promise<{ given: T; result: ScenarioResult; closing: number }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url === "/stuck" ? STUCK : `<!doctype html><h1>Stock</h1><p data-testid="left">4</p><label>Name <input></label><button>Save</button><button onclick="setTimeout(() => { for (;;); }, 0)">Freeze</button>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const manifest = Manifest.parse({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, writes: "none", confine: true, scope: "read_only" });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-frozen-")),
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards("read_only", undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first", continues: true },
  });
  const { session } = opened;
  try {
    assert.ok((await runTool(session, "navigate", { path: "/" })).ok);
    assert.equal(await challengeFound(session.page), undefined);
    if (freeze) void session.page.evaluate("for (;;);").catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const given = await work(session);
    session.outcome ??= { kind: "blocked", reason: "the page stopped answering" };
    const began = Date.now();
    const result = await closeSession(opened, { mode: "agent" });
    return { given, result, closing: Date.now() - began };
  } finally {
    await opened.browser.close();
    server.close();
  }
}

/** One step, given up on after 90 seconds. */
async function step(session: Session, tool: string, input: object) {
  const began = Date.now();
  const ended = await Promise.race([runTool(session, tool, input), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 90_000).unref())]);
  assert.ok(ended, `${tool} ended by itself`);
  return { ...ended, took: Date.now() - began, failure: session.steps.at(-1)!.failure };
}

const STEPS: [string, object][] = [
  ["observe", { name: "left", target: { source: "page", by: "testid", value: "left" } }],
  ["click", { element: { by: "role", role: "button", value: "Save" } }],
  ["fill", { element: { by: "label", value: "Name" }, text: "York" }],
  ["press", { element: { by: "label", value: "Name" }, key: "Tab" }],
];

describe("a page that is frozen for good", { concurrency: 5 }, () => {
for (const [tool, input] of STEPS) {
  test(`${tool} ends as one that took too long, and the scenario ends too`, { timeout: 240_000 }, async () => {
    const { given, result, closing } = await frozen(async (session) => {
      const found = await inTime(challengeFound(session.page), 500).catch((error: Error) => error.name);
      const ended = await step(session, tool, input);
      return { found, ended, last: await step(session, "finish", { outcome: "blocked", reason: "the page stopped answering", cause: "cannot-operate" }) };
    });
    // That the page gave no answer is not read as there being no check on it.
    assert.equal(given.found, "TimeoutError");
    assert.equal(given.ended.ok, false);
    assert.match(given.ended.output, /gave no answer within 30 seconds/);
    assert.equal(given.ended.failure, "timeout");
    assert.ok(given.ended.took < 45_000, `${given.ended.took} ms`);
    assert.ok(given.last.ok, given.last.output);
    assert.ok(given.last.took < 45_000, `${given.last.took} ms to the end`);
    assert.ok(closing < 60_000, `${closing} ms to close`);
    assert.deepEqual(result.observations, {});
    assert.equal(result.verdict, "blocked");
  });
}

test("opening a page that freezes ends too", { timeout: 240_000 }, async () => {
  const { given } = await frozen(async (session) => ({ opened: await step(session, "navigate", { path: "/stuck" }), last: await step(session, "finish", { outcome: "blocked", reason: "it gave no answer", cause: "cannot-operate" }) }), false);
  assert.equal(given.opened.failure, "timeout", given.opened.output);
  assert.ok(given.last.ok, given.last.output);
});

test("a scenario whose work is done ends on such a page at once", { timeout: 240_000 }, async () => {
  const { given } = await frozen((session) => step(session, "finish", { outcome: "completed", reason: "done" }));
  assert.ok(given.ok, given.output);
  assert.ok(given.took < 5_000, `${given.took} ms`);
});

test("the look over a website ends there, keeps what it found, and says so", { timeout: 240_000 }, async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url === "/" ? '<!doctype html><h1>Start</h1><p>Open all day</p><a href="/stuck">Stuck</a>' : STUCK);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const none = async () => {
    throw new Error("no model in this test");
  };
  try {
    const map = await discover(Manifest.parse({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }), { label: "none", live: true, task: none, session: none, async close() {} } as Driver, mkdtempSync(path.join(tmpdir(), "rp-frozen-")));
    const told = JSON.stringify(map);
    assert.match(told, /Open all day/);
    assert.match(told, /\/stuck \(the page gave no answer: the look ended here\)/);
  } finally {
    server.close();
  }
});

test("a click that freezes the page ends while its steps are shown live, and so do the steps after it", { timeout: 300_000 }, async () => {
  const { given } = await frozen(async (session) => {
    session.live = { log: new LiveLog(mkdtempSync(path.join(tmpdir(), "rp-live-"))), attempt: "first" };
    startCovering(session);
    const pressed = await step(session, "click", { element: { by: "role", role: "button", value: "Freeze" } });
    const seen = await step(session, "observe", STEPS[0]![1]);
    return { pressed, seen, last: await step(session, "finish", { outcome: "blocked", reason: "it gave no answer", cause: "cannot-operate" }) };
  }, false);
  assert.equal(given.pressed.failure, "timeout", given.pressed.output);
  assert.equal(given.seen.failure, "timeout", given.seen.output);
  assert.ok(given.last.ok, given.last.output);
});

test("a scenario does not end as done on a page that froze before anyone looked at it", { timeout: 240_000 }, async () => {
  await frozen(async (session) => {
    assert.equal((await step(session, "observe", STEPS[0]![1])).ok, false);
    // Asked once more, the answer is the same: what is owed is still owed.
    for (let time = 0; time < 2; time++) {
      const done = await step(session, "finish", { outcome: "completed", reason: "done" });
      assert.equal(done.ok, false, done.output);
    }
    assert.ok((await step(session, "finish", { outcome: "blocked", reason: "it gave no answer", cause: "cannot-operate" })).ok);
  });
});

test("a page that gave no answer is looked at again before the next step, whatever step that is", { timeout: 240_000 }, async () => {
  await frozen(async (session) => {
    const { page } = session;
    const evaluate = page.evaluate.bind(page);
    page.evaluate = (() => new Promise(() => undefined)) as typeof page.evaluate;
    const first = await step(session, "observe", STEPS[0]![1]);
    // Nor does the scenario end as one whose work is done, while nothing tells whether a check is on the page.
    const done = await step(session, "finish", { outcome: "completed", reason: "done" });
    assert.equal(done.ok, false, done.output);
    page.evaluate = evaluate as typeof page.evaluate;
    assert.equal(first.failure, "timeout");
    await page.evaluate(() => void (document.body.innerHTML = '<div id="challenge-running">Checking</div><button onclick="document.title = \'pressed\'">Save</button>'));
    const next = await step(session, "click", STEPS[1]![1]);
    assert.equal(next.ok, false, next.output);
    assert.equal(await page.title(), "");
    assert.match(next.output, /challenge/);
  }, false);
});
});
