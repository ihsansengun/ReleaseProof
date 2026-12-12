import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { computeVerdict } from "../src/execute/verdict.ts";
import type { Assertion, AssertionResult } from "../src/schema.ts";

const assertions: Assertion[] = [
  { id: "A1", description: "first", kind: "number_equals", expected: { literal: 1 } },
  { id: "A2", description: "second", kind: "number_equals", expected: { literal: 2 } },
];
const result = (assertionId: string, pass: boolean): AssertionResult => ({
  assertionId,
  expected: 1,
  actual: pass ? 1 : 9,
  pass,
  target: {},
});
const completed = { kind: "completed", reason: "done" } as const;

test("passed only when every assertion was compared and matched", () => {
  assert.equal(computeVerdict(assertions, [result("A1", true), result("A2", true)], completed).verdict, "passed");
});

test("a mismatch fails the scenario whatever the executor reports", () => {
  const v = computeVerdict(assertions, [result("A1", true), result("A2", false)], completed);
  assert.equal(v.verdict, "failed");
  assert.match(v.reason, /A2: expected 1, got 9/);
  // Even when other assertions were never reached.
  assert.equal(computeVerdict(assertions, [result("A1", false)], { kind: "blocked", reason: "x" }).verdict, "failed");
});

test("claiming completion without checking everything is not a pass", () => {
  const v = computeVerdict(assertions, [result("A1", true)], completed);
  assert.equal(v.verdict, "unverified");
  assert.match(v.reason, /Not checked: A2/);
});

test("an obstacle reported by the executor is blocked; running out of steps is unverified", () => {
  assert.equal(computeVerdict(assertions, [], { kind: "blocked", reason: "login failed" }).verdict, "blocked");
  assert.equal(computeVerdict(assertions, [], { kind: "stopped", reason: "budget" }).verdict, "unverified");
});

const NOTHING = "Nothing was planned to compare, so this scenario cannot pass.";

test("a scenario with nothing to compare never passes: blocked on an obstacle, unverified otherwise", () => {
  // Pages reached and steps that worked are not a comparison, whatever the executor says of them.
  assert.deepEqual(computeVerdict([], [], completed), { verdict: "unverified", reason: `${NOTHING} done` });
  assert.deepEqual(computeVerdict([], [], { kind: "completed", reason: "Everything works.", byExecutor: true }), { verdict: "unverified", reason: `${NOTHING} Everything works.` });
  assert.deepEqual(computeVerdict([], [], { kind: "stopped", reason: "budget" }), { verdict: "unverified", reason: `${NOTHING} budget` });
  assert.deepEqual(computeVerdict([], [], { kind: "blocked", reason: "login failed" }), { verdict: "blocked", reason: `${NOTHING} login failed` });
  // A comparison that matched but was never planned does not make one.
  assert.equal(computeVerdict([], [result("A1", true)], completed).verdict, "unverified");
  // A recorded mismatch is still a failure.
  assert.equal(computeVerdict([], [result("A1", false)], completed).verdict, "failed");
});

test("the single-scenario command does not pass a scenario with nothing to compare", async () => {
  const server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>home</title><p>Hello</p>"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "rp-verdict-"));
  const at = (name: string) => path.join(dir, name);
  try {
    writeFileSync(at("manifest.yml"), `baseUrl: http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
    writeFileSync(at("scenario.json"), JSON.stringify({ id: "S1", title: "Home", basis: "exploratory", requirementIds: [], intent: "Open the home page.", fixtures: {}, assertions: [] }));
    const step = (tool: string, input: Record<string, unknown>) => ({ tool, input, ok: true, summary: "recorded" });
    writeFileSync(at("steps.json"), JSON.stringify([step("navigate", { path: "/" }), step("finish", { outcome: "completed", reason: "The page opened." })]));
    const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
    const args = ["--import", "tsx", cli, "replay", at("scenario.json"), "--steps", at("steps.json"), "--manifest", at("manifest.yml"), "--out", at("out")];
    // No key: a replay asks no model. Where the browser is kept is passed on.
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) };
    const ran = await promisify(execFile)(process.execPath, args, { env, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (out) => ({ code: 0, text: out.stdout + out.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );
    assert.equal(ran.code, 1, ran.text);
    assert.match(ran.text, new RegExp(`verdict: UNVERIFIED - ${NOTHING.replace(/[.,]/g, "\\$&")} The page opened\\.`));
    assert.doesNotMatch(ran.text, /PASSED/);
  } finally {
    server.close();
  }
});
