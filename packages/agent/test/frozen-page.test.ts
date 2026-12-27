// A page whose own script never ends answers nothing. A step on it ends, as one that took too long; that the page gave
// no answer is never read as there being no check that the visitor is human. A real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { challengeFound, Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { inTime, runTool, type Session } from "../src/execute/tools.ts";
import { Manifest, type ScenarioResult } from "../src/schema.ts";

/** A session on a page that is frozen for good (`freeze`), up to the end of `work`. */
async function frozen<T>(work: (session: Session) => Promise<T>, freeze = true): Promise<{ given: T; result: ScenarioResult; closing: number }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><h1>Stock</h1><p data-testid="left">4</p><label>Name <input></label><button>Save</button>`);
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

test("a page that gave no answer is looked at again before the next step, whatever step that is", { timeout: 240_000 }, async () => {
  await frozen(async (session) => {
    const { page } = session;
    const evaluate = page.evaluate.bind(page);
    page.evaluate = (() => new Promise(() => undefined)) as typeof page.evaluate;
    const first = await step(session, "observe", STEPS[0]![1]);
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
