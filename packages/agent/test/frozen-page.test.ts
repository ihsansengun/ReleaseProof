// A page whose own script never ends answers nothing. A step on it ends, as one that took too long; that the page gave
// no answer is never read as there being no check that the visitor is human. A real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { challengeFound, Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { runTool } from "../src/execute/tools.ts";
import { Manifest } from "../src/schema.ts";

test("a step on a page that is frozen for good ends as a timeout, and the page is not taken for one without a check", { timeout: 180_000 }, async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><h1>Stock</h1><p data-testid="left">4</p>`);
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
  let ended: { ok: boolean; output: string } | undefined;
  let found: unknown;
  let took = 0;
  try {
    assert.ok((await runTool(session, "navigate", { path: "/" })).ok);
    assert.equal(await challengeFound(session.page), undefined);
    void session.page.evaluate("for (;;);").catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    found = await challengeFound(session.page, 500).catch((error: Error) => error.name);
    const began = Date.now();
    ended = await Promise.race([runTool(session, "observe", { name: "left", target: { source: "page", by: "testid", value: "left" } }), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 90_000).unref())]);
    took = Date.now() - began;
  } finally {
    await opened.browser.close();
    server.close();
  }
  assert.equal(found, "TimeoutError");
  assert.ok(ended, "the step ended by itself");
  assert.equal(ended.ok, false);
  assert.match(ended.output, /gave no answer within 30 seconds/);
  assert.equal(session.steps.at(-1)!.failure, "timeout");
  assert.deepEqual(session.observations, {});
  assert.ok(took < 45_000, `${took} ms`);
});
