// Model routing, spending limits and escalation. None of this may change a
// verdict: these tests cover which model is asked, what a call may cost, when
// a run stops, and which scenarios get a second attempt.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { z } from "zod";
import { Budget, BudgetExceeded, DEFAULT_PRICES, pricesFor, stageLimitsFromEnv } from "../src/budget.ts";
import { modelJudge } from "../bench/judge.ts";
import type { Site } from "../bench/contract.ts";
import { EXECUTOR_MODELS, tighten } from "../src/ci/run.ts";
import { ApiDriver } from "../src/drivers/driver.ts";
import type { Session } from "../src/execute/tools.ts";
import { needsEscalation, replayNeedsModel } from "../src/pipeline.ts";
import { DEFAULT_ROUTING, describeRouting, HAIKU, OPUS, routingFromEnv, SONNET, SONNET_NEXT, supportsFallbacks } from "../src/routing.ts";
import type { Assertion, ScenarioResult } from "../src/schema.ts";
import { SecretVault } from "../src/secrets.ts";

test("by default no stage uses the dearest model, and each stage can be set on its own", () => {
  const routing = routingFromEnv({});
  assert.deepEqual(routing.models, { analyse: SONNET, plan: SONNET, discover: HAIKU, execute: HAIKU, escalate: SONNET });
  assert.deepEqual(routing, DEFAULT_ROUTING);
  assert.ok(!Object.values(routing.models).includes(OPUS));
  assert.equal(describeRouting(routing), `${SONNET} (analysis and planning), ${HAIKU} (discovery and execution), ${SONNET} (escalation)`);

  // One stage, every stage, and one stage over every stage.
  assert.equal(routingFromEnv({ RELEASEPROOF_MODEL_EXECUTE: SONNET }).models.execute, SONNET);
  assert.deepEqual(new Set(Object.values(routingFromEnv({ RELEASEPROOF_MODEL: SONNET }).models)), new Set([SONNET]));
  const mixed = routingFromEnv({ RELEASEPROOF_MODEL: SONNET, RELEASEPROOF_MODEL_DISCOVER: HAIKU });
  assert.deepEqual([mixed.models.discover, mixed.models.execute], [HAIKU, SONNET]);
  // An unset or empty variable means the default, as an unset repository variable arrives empty.
  assert.equal(routingFromEnv({ RELEASEPROOF_MODEL_PLAN: "", RELEASEPROOF_MODEL: "  " }).models.plan, SONNET);
  // A request's choice of executor wins over the environment for that stage only.
  assert.deepEqual(routingFromEnv({ RELEASEPROOF_MODEL_EXECUTE: HAIKU }, { execute: SONNET }).models, { ...DEFAULT_ROUTING.models, execute: SONNET });

  // Effort per stage.
  const efforts = routingFromEnv({ RELEASEPROOF_EFFORT: "low", RELEASEPROOF_EFFORT_ANALYSE: "high" }).efforts;
  assert.deepEqual([efforts.analyse, efforts.plan, efforts.execute], ["high", "low", "low"]);
  assert.equal(routingFromEnv({ RELEASEPROOF_ESCALATION: "off" }).escalation, false);
});

test("an unknown model, an unknown effort or the dearest model without permission is an error, never a silent fallback", () => {
  assert.throws(() => routingFromEnv({ RELEASEPROOF_MODEL_EXECUTE: "claude-haiku" }), /not a model this system uses for the execute stage/);
  assert.throws(() => routingFromEnv({ RELEASEPROOF_MODEL: "gpt-something" }), /not a model/);
  assert.throws(() => routingFromEnv({ RELEASEPROOF_EFFORT_PLAN: "extreme" }), /not an effort level for the plan stage/);
  assert.throws(() => routingFromEnv({ RELEASEPROOF_MODEL_ESCALATE: OPUS }), /escalate stage is set to claude-opus-5-5, which is off unless RELEASEPROOF_ALLOW_OPUS is "on"/);
  assert.throws(() => routingFromEnv({ RELEASEPROOF_MODEL: OPUS }), /off unless RELEASEPROOF_ALLOW_OPUS/);
  assert.equal(routingFromEnv({ RELEASEPROOF_MODEL_ESCALATE: OPUS, RELEASEPROOF_ALLOW_OPUS: "on" }).models.escalate, OPUS);
  // A request cannot choose the dearest model for execution at all.
  assert.ok(!EXECUTOR_MODELS.includes(OPUS));
  assert.equal(tighten({ limits: { maxTokens: 1, maxUsd: 2, maxMinutes: 1 }, maxScenarios: 1 }, { executorModel: OPUS }).executorModel, undefined);
  assert.equal(tighten({ limits: { maxTokens: 1, maxUsd: 2, maxMinutes: 1 }, maxScenarios: 1 }, { executorModel: SONNET }).executorModel, SONNET);
  // Declined requests are re-run by the API only for the models that support it.
  assert.deepEqual([supportsFallbacks(SONNET), supportsFallbacks(OPUS), supportsFallbacks(HAIKU)], [true, true, false]);
});

test("the newest Sonnet can be chosen, at its own price and with the API's fallback, and is no stage's default", () => {
  assert.equal(SONNET_NEXT, "claude-sonnet-5-6");
  assert.equal(Object.values(DEFAULT_ROUTING.models).includes(SONNET_NEXT), false, "no stage runs it unasked");
  assert.deepEqual(new Set(Object.values(routingFromEnv({ RELEASEPROOF_MODEL: SONNET_NEXT }).models)), new Set([SONNET_NEXT]));
  assert.equal(supportsFallbacks(SONNET_NEXT), true);
  assert.deepEqual(pricesFor(SONNET_NEXT, 500_000), { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 });
  // A change under test still cannot choose it for a run in CI.
  assert.equal(EXECUTOR_MODELS.includes(SONNET_NEXT), false);
});

test("cost counts input, output, cache reads and cache writes, on the long-prompt rate card where it applies", () => {
  const usd = (model: string, usage: Parameters<Budget["record"]>[0]) => {
    const budget = new Budget({ maxTokens: 1e9, maxUsd: 100, maxMinutes: 10 }, DEFAULT_PRICES);
    budget.record(usage, model);
    return budget.costUsd();
  };
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
  // Every kind of token is charged.
  close(usd(HAIKU, { input_tokens: 100_000, output_tokens: 0 }), 0.01);
  close(usd(HAIKU, { input_tokens: 0, output_tokens: 1_000_000 }), 0.5);
  close(usd(SONNET, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 0.1);
  close(usd(SONNET, { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000 }), 2.5);
  // A prompt of 100,000 tokens or fewer is on the first card, counting cached tokens as part of the prompt.
  close(usd(HAIKU, { input_tokens: 10_000, output_tokens: 1_000, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 10_000 }), (10_000 * 0.1 + 1_000 * 0.5 + 80_000 * 0.01 + 10_000 * 0.125) / 1e6);
  // One token more and the whole request, output included, is on the second.
  close(usd(HAIKU, { input_tokens: 10_001, output_tokens: 1_000, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 10_000 }), (10_001 * 0.5 + 1_000 * 2.5 + 80_000 * 0.05 + 10_000 * 0.625) / 1e6);
  assert.deepEqual(pricesFor(HAIKU, 100_000).input, 0.1);
  assert.deepEqual(pricesFor(HAIKU, 100_001).input, 0.5);
  assert.deepEqual(pricesFor(SONNET, 500_000).input, 2);
  // A model nobody priced is charged at the dearest known rates, so it can only be over-estimated.
  close(usd("some-new-model", { input_tokens: 1_000_000, output_tokens: 0 }), DEFAULT_PRICES.input);
});

test("a call that could pass the limit is refused before it is made, for the run and for a stage", () => {
  // Once a limit has been reached, that is reported as before.
  const spent = new Budget({ maxTokens: 1e9, maxUsd: 1, maxMinutes: 10 }, DEFAULT_PRICES);
  spent.enter("execute");
  spent.record({ input_tokens: 0, output_tokens: 180_000 }, SONNET);
  assert.match(spent.exceeded()!, /cost limit of \$1 reached/);

  const run = new Budget({ maxTokens: 1e9, maxUsd: 1, maxMinutes: 10, stageUsd: { escalate: 0.4 } }, DEFAULT_PRICES);
  run.enter("execute");
  run.record({ input_tokens: 0, output_tokens: 90_000 }, SONNET); // $0.90 spent, under the limit
  assert.equal(run.exceeded(), undefined);
  // The worst case of the next call: the whole prompt written to cache, the whole output allowance used.
  const worst = Budget.worstCase(SONNET, 30_000, 8_000);
  assert.ok(Math.abs(worst - (30_000 * 2.5 + 8_000 * 10) / 1e6) < 1e-9);
  assert.match(run.refuses(worst)!, /cost limit of \$1 would be passed by the next model call/);
  assert.equal(run.refuses(Budget.worstCase(HAIKU, 30_000, 8_000)), undefined, "a cheaper call still fits");
  assert.ok(Math.abs(run.remainingUsd() - 0.1) < 1e-9);
  // The long-prompt card is used for the worst case as well.
  assert.ok(Math.abs(Budget.worstCase(HAIKU, 200_000, 1_000) - (200_000 * 0.625 + 1_000 * 2.5) / 1e6) < 1e-9);

  // A stage with its own ceiling stops at it although the run has money left.
  const staged = new Budget({ maxTokens: 1e9, maxUsd: 2, maxMinutes: 10, stageUsd: { escalate: 0.4 } }, DEFAULT_PRICES);
  staged.enter("escalate");
  staged.record({ input_tokens: 0, output_tokens: 35_000 }, SONNET); // $0.35 in this stage
  assert.equal(staged.exceeded(), undefined);
  assert.match(staged.refuses(0.1)!, /the escalate stage's limit of \$0\.4 would be passed/);
  assert.ok(Math.abs(staged.remainingUsd() - 0.05) < 1e-9);
  staged.enter("execute");
  assert.equal(staged.refuses(0.1), undefined, "other stages are unaffected");

  // Stage ceilings: escalation is held to two fifths of the run's limit unless set, and never above the run's.
  assert.deepEqual(stageLimitsFromEnv({}, 2), { escalate: 0.8 });
  assert.deepEqual(stageLimitsFromEnv({ RELEASEPROOF_MAX_USD_ESCALATE: "0.25", RELEASEPROOF_MAX_USD_EXECUTE: "9", RELEASEPROOF_MAX_USD_PLAN: "x" }, 2), { escalate: 0.25, execute: 2 });
});

test("a turn of a conversation costs its list price, and counts against the limit at the most it may be charged at", () => {
  const budget = new Budget({ maxTokens: 1e6, maxUsd: 2, maxMinutes: 10 }, DEFAULT_PRICES);
  const usage = { input_tokens: 0, output_tokens: 1_000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 10_000 };
  budget.recordTurn(usage, SONNET);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  // Written at $2.50 and read at $0.10 a million, by the list. A write kept for an hour is $4, and the other models read at $0.20.
  near(budget.costUsd(), 0.01 + 0.01 + 0.025);
  assert.equal(budget.summary().estimatedUsd, 0.045);
  near(budget.left().usd, 2 - (0.01 + 0.02 + 0.04));
  // The next call is let through only where it fits beside that.
  assert.equal(budget.refuses(1.93), undefined);
  assert.match(budget.refuses(1.94)!, /^cost limit of \$2 would be passed by the next model call \(about \$0\.0[45] spent, for which up to \$0\.07 may be charged, up to \$1\.94 more\)$/);
  // A call that is not one of a conversation counts at its price alone, as before.
  const other = new Budget({ maxTokens: 1e6, maxUsd: 2, maxMinutes: 10 }, DEFAULT_PRICES);
  other.record(usage, SONNET);
  near(other.left().usd, 2 - 0.045);
  assert.match(other.refuses(1.96)!, /\(about \$0\.0[45] spent, up to \$1\.96 more\)$/);
});

test("the most a turn can cost has both attempts in it where the API may make two", () => {
  // 100,000 tokens with a margin of 5% and 1,000, as a cache write kept for an hour, and 8,000 of an answer.
  const once = (106_000 * 4 + 8_000 * 10) / 1e6;
  assert.ok(Math.abs(Budget.worstTurn(SONNET, 100_000, 8_000, 1) - once) < 1e-9);
  assert.ok(Math.abs(Budget.worstTurn(SONNET, 100_000, 8_000, 2) - 2 * once) < 1e-9);
});

// ---- the driver, against a local stand-in for the model API

type Seen = { body: { model?: string; max_tokens?: number; output_config?: { effort?: string }; fallbacks?: unknown; betas?: unknown } };
async function fakeApi(responses: unknown[]): Promise<{ server: Server; url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      seen.push({ body });
      const message = responses.shift() as { content: { text?: string }[]; stop_reason: string; usage: { output_tokens: number } } | undefined;
      if (!message) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "nothing scripted" } }));
      }
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify(message));
      }
      const events: [string, unknown][] = [
        ["message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } }],
        ...message.content.flatMap((block, index): [string, unknown][] => [
          ["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }],
          ["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }],
          ["content_block_stop", { type: "content_block_stop", index }],
        ]),
        ["message_delta", { type: "message_delta", delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: message.usage.output_tokens } }],
        ["message_stop", { type: "message_stop" }],
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}
const reply = (content: unknown[], stop_reason: string, model: string) => ({ id: "m", type: "message", role: "assistant", model, content, stop_reason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
const finish = { type: "tool_use", id: "t1", name: "finish", input: { outcome: "completed", reason: "done", rationale: "r" } };
const session = () => ({ steps: [], assertionResults: [], observations: {}, vault: new SecretVault(), scenario: { assertions: [] } }) as unknown as Session;
const job = { name: "S1", system: "sys", briefing: "do it", tools: ["navigate", "finish"] as const, maxToolCalls: 5 };

test("each stage's request goes to that stage's model at that stage's effort", async () => {
  const api = await fakeApi([
    reply([{ type: "text", text: '{"n":1}' }], "end_turn", SONNET),
    reply([{ type: "text", text: '{"n":2}' }], "end_turn", SONNET),
    reply([finish], "tool_use", HAIKU),
    reply([finish], "tool_use", HAIKU),
    reply([finish], "tool_use", SONNET),
  ]);
  const budget = new Budget({ maxTokens: 1e9, maxUsd: 2, maxMinutes: 10 }, DEFAULT_PRICES);
  const routing = routingFromEnv({ RELEASEPROOF_EFFORT_ANALYSE: "high" });
  const driver = new ApiDriver({ routing, budget, client: { baseURL: api.url, apiKey: "k" } });
  try {
    const schema = z.object({ n: z.number() });
    await driver.task({ name: "analyse", instructions: "i", input: "x", schema });
    await driver.task({ name: "plan-repair", instructions: "i", input: "x", schema });
    await driver.session(session(), { ...job, stage: "discover" });
    await driver.session(session(), job);
    await driver.session(session(), { ...job, stage: "escalate" });
    assert.deepEqual(api.seen.map((s) => s.body.model), [SONNET, SONNET, HAIKU, HAIKU, SONNET]);
    assert.deepEqual(api.seen.map((s) => s.body.output_config?.effort), ["high", "medium", "low", "medium", "medium"]);
    // The fallback parameters go only to a model that accepts them.
    assert.deepEqual(api.seen.slice(2).map((s) => s.body.fallbacks), [undefined, undefined, "default"]);
    // Each call was charged at the price of the model that served it.
    const expected = (3 * (100 * 2 + 20 * 10) + 2 * (100 * 0.1 + 20 * 0.5)) / 1e6;
    assert.ok(Math.abs(budget.costUsd() - expected) < 1e-9);
    assert.equal(driver.label, describeRouting(routing));
  } finally {
    api.server.close();
  }
});

test("an answer the API could not hold to its schema is not read: the task is asked once more, and fails if that one is no better", async () => {
  const schema = z.object({ n: z.number() });
  const broken = () => reply([{ type: "text", text: '{"n":7}' }], "schema_enforcement_failed", SONNET_NEXT);
  const run = async (responses: unknown[], maxUsd = 2) => {
    const api = await fakeApi(responses);
    const budget = new Budget({ maxTokens: 1e9, maxUsd, maxMinutes: 10 }, DEFAULT_PRICES);
    const driver = new ApiDriver({ routing: routingFromEnv({ RELEASEPROOF_MODEL: SONNET_NEXT }), budget, client: { baseURL: api.url, apiKey: "k" } });
    try {
      return { answer: await driver.task({ name: "plan", instructions: "i", input: "x", schema }).catch((error: Error) => error), asked: api.seen.length, calls: budget.total().calls };
    } finally {
      api.server.close();
    }
  };
  // The first answer reads as if it were good, and is not used. Both calls are paid for.
  assert.deepEqual(await run([broken(), reply([{ type: "text", text: '{"n":8}' }], "end_turn", SONNET_NEXT)]), { answer: { n: 8 }, asked: 2, calls: 2 });
  const twice = await run([broken(), broken(), reply([{ type: "text", text: '{"n":9}' }], "end_turn", SONNET_NEXT)]);
  assert.match(String(twice.answer), /The plan task's answer did not keep to its form\./);
  assert.deepEqual([twice.asked, twice.calls], [2, 2]);
  // However little of it there is: cut short, of another shape, or nothing at all.
  for (const content of [[{ type: "text", text: '{"n":' }], [{ type: "text", text: '{"m":"seven"}' }], []]) {
    const cut = await run([reply(content, "schema_enforcement_failed", SONNET_NEXT), reply([{ type: "text", text: '{"n":8}' }], "end_turn", SONNET_NEXT)]);
    assert.deepEqual(cut, { answer: { n: 8 }, asked: 2, calls: 2 }, JSON.stringify(content));
  }
  // The second time of asking is held to what the first left of the budget: here, not enough for one more answer.
  const costly = { ...broken(), usage: { input_tokens: 100, output_tokens: 7_000 } };
  const spent = await run([costly, reply([{ type: "text", text: '{"n":8}' }], "end_turn", SONNET_NEXT)], 0.1);
  assert.ok(spent.answer instanceof BudgetExceeded, String(spent.answer));
  assert.deepEqual([spent.asked, spent.calls], [1, 1]);
});

test("an answer that cannot be read is paid for all the same, and the task says what was wrong with it", async () => {
  const schema = z.object({ n: z.number() });
  const run = async (content: unknown[], stop: string) => {
    const api = await fakeApi([reply(content, stop, SONNET)]);
    const budget = new Budget({ maxTokens: 1e9, maxUsd: 2, maxMinutes: 10 }, DEFAULT_PRICES);
    const driver = new ApiDriver({ routing: DEFAULT_ROUTING, budget, client: { baseURL: api.url, apiKey: "k" } });
    try {
      const answer = await driver.task({ name: "plan", instructions: "i", input: "x", schema }).catch((error: Error) => error.message);
      return { answer, asked: api.seen.length, usd: Number(budget.costUsd().toFixed(6)) };
    } finally {
      api.server.close();
    }
  };
  const usd = (100 * 2 + 20 * 10) / 1e6;
  assert.deepEqual(await run([{ type: "text", text: '{"n":' }], "max_tokens"), { answer: "The plan output was cut off at the output limit.", asked: 1, usd });
  assert.deepEqual(await run([{ type: "text", text: '{"n":' }], "end_turn"), { answer: "The plan task did not return JSON.", asked: 1, usd });
  // On one line, which is all of it that a stopped run says, and with nothing of what the model wrote.
  const shape = await run([{ type: "text", text: '{"n":"as the page says","m":1}' }], "end_turn");
  assert.deepEqual(shape, { answer: "The plan task's answer did not keep to its form (n: Invalid input: expected number, received string).", asked: 1, usd });
  assert.deepEqual(await run([{ type: "text", text: "No." }], "refusal"), { answer: "The model declined the plan task.", asked: 1, usd });
  // Where the model wrote more than once, the last of it is the answer.
  assert.deepEqual(await run([{ type: "text", text: '{"n":' }, { type: "text", text: '{"n":4}' }], "end_turn"), { answer: { n: 4 }, asked: 1, usd });
});

test("the benchmark's judge is not believed where its reading did not end as asked, and the reading is counted", async () => {
  const site = { id: "s", name: "S", truth: { overlays: [], defects: [], artefacts: [] } } as unknown as Site;
  const reading = { criteria: { loads: "holds", header: "holds", banner: "holds", scroll: "holds" }, interaction: "not-addressed", planted: [], artefacts: [], others: [] };
  const before = process.env.ANTHROPIC_BASE_URL;
  const read = async (stop: string, texts: string[]) => {
    const api = await fakeApi([reply(texts.map((text) => ({ type: "text", text })), stop, SONNET)]);
    process.env.ANTHROPIC_BASE_URL = api.url;
    const spend = { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
    try {
      const judged = await modelJudge({ model: SONNET, apiKey: "k", spend })({ site, variant: "control", task: "smoke", report: "fine" }).catch((error: Error) => error.message);
      return { judged, calls: spend.calls, output: spend.outputTokens };
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = before;
      api.server.close();
    }
  };
  assert.deepEqual(await read("end_turn", ["{", JSON.stringify(reading)]), { judged: reading, calls: 1, output: 20 });
  // It reads as if it were whole, and is not used; cut short, it is counted at what it came to, not at the most it could.
  for (const text of [JSON.stringify(reading), "{"]) {
    assert.deepEqual(await read("schema_enforcement_failed", [text]), { judged: "the judge's reading ended early (schema_enforcement_failed)", calls: 1, output: 20 });
  }
});

test("the log says when another model answered than the one that was asked", async () => {
  const api = await fakeApi([reply([finish], "tool_use", SONNET_NEXT), reply([finish], "tool_use", SONNET)]);
  const budget = new Budget({ maxTokens: 1e9, maxUsd: 2, maxMinutes: 10 }, DEFAULT_PRICES);
  const driver = new ApiDriver({ routing: DEFAULT_ROUTING, agent: { model: SONNET_NEXT, effort: "medium" }, budget, client: { baseURL: api.url, apiKey: "k" } });
  const said: string[] = [];
  const log = console.log;
  console.log = (line: string) => void said.push(line);
  try {
    const turn = { system: "s", tools: [], messages: [{ role: "user" as const, content: "x" }], promptTokens: 10, maxTokens: 1_000 };
    await driver.converse(turn);
    assert.deepEqual(said, []);
    await driver.converse(turn);
    assert.deepEqual(said, ["driver: claude-sonnet-5-5 answered in place of claude-sonnet-5-6"]);
  } finally {
    console.log = log;
    api.server.close();
  }
});

test("a session or task that the remaining budget cannot cover makes no call, and says why", async () => {
  const api = await fakeApi([]);
  try {
    // Sonnet's worst case for one turn is well over three cents, and three
    // cents buys less output than a planning call is worth starting with.
    const tight = new Budget({ maxTokens: 1e9, maxUsd: 0.03, maxMinutes: 10 }, DEFAULT_PRICES);
    const driver = new ApiDriver({ routing: routingFromEnv({ RELEASEPROOF_MODEL: SONNET }), budget: tight, client: { baseURL: api.url, apiKey: "k" } });
    const s = session();
    await driver.session(s, job);
    assert.equal((s.outcome as { kind: string }).kind, "stopped");
    assert.match((s.outcome as { reason: string }).reason, /Run budget exhausted: cost limit of \$0\.03 would be passed by the next model call/);
    await assert.rejects(driver.task({ name: "plan", instructions: "i", input: "x", schema: z.object({}) }), BudgetExceeded);
    assert.equal(api.seen.length, 0);
    assert.equal(tight.costUsd(), 0);
  } finally {
    api.server.close();
  }
  // With some budget left, a task's output allowance is cut to what that budget can pay for.
  const partial = await fakeApi([reply([{ type: "text", text: "{}" }], "end_turn", SONNET)]);
  try {
    const budget = new Budget({ maxTokens: 1e9, maxUsd: 0.1, maxMinutes: 10 }, DEFAULT_PRICES);
    await new ApiDriver({ routing: DEFAULT_ROUTING, budget, client: { baseURL: partial.url, apiKey: "k" } }).task({ name: "plan", instructions: "i", input: "x", schema: z.object({}) });
    const allowed = partial.seen[0]!.body.max_tokens!;
    assert.ok(allowed < 32_000 && allowed >= 4_000, String(allowed));
    assert.ok(allowed * 10 / 1e6 <= 0.1);
  } finally {
    partial.server.close();
  }
});

test("escalation is for uncertainty: a failure that reproduced stays a failure", () => {
  const result = (verdict: ScenarioResult["verdict"], reason = "r", steps = 3) => ({ verdict, reason, steps: Array(steps).fill({}) }) as unknown as ScenarioResult;
  // Conclusive: no second attempt.
  assert.equal(needsEscalation(result("passed"), undefined), undefined);
  assert.equal(needsEscalation(result("failed"), "reproduced"), undefined);
  // Inconclusive evidence.
  assert.match(needsEscalation(result("failed"), "replay diverged")!, /not reproduced by the repeat without a model \(replay diverged\)/);
  assert.match(needsEscalation(result("failed"), "not reproduced")!, /not reproduced/);
  assert.match(needsEscalation(result("failed"), undefined)!, /no repeat/);
  // Uncertainty and blocked execution.
  assert.match(needsEscalation(result("unverified", "Not checked: A1. Step budget of 60 tool calls exhausted."), undefined)!, /without completing its comparisons/);
  assert.match(needsEscalation(result("blocked", "Not checked: A1. The page never showed the form."), undefined)!, /could not get through it/);
  // Not a matter of model ability: nothing was executed, or the money ran out.
  assert.equal(needsEscalation(result("blocked", "The application could not be started for this scenario", 0), undefined), undefined);
  assert.equal(needsEscalation(result("unverified", "Not checked: A1. Run budget exhausted: cost limit of $2 would be passed by the next model call."), undefined), undefined);
});

test("a scenario left unverified only by observations of a list's direction is not escalated or run again on a retest; any other gap still is", () => {
  const assertions: Assertion[] = [
    { id: "A1", description: "prices run lowest first", kind: "numbers_ascending", requirementId: "R1" },
    { id: "A2", description: "the total", kind: "number_equals", expected: { literal: 5 }, requirementId: "R1", unit: "plain" },
    { id: "A3", description: "ratings run highest first", kind: "numbers_descending", requirementId: "R1" },
  ];
  const matched = { assertionId: "A2", expected: 5, actual: 5, pass: true, target: {} };
  const observation = (assertionId: string) => ({ assertionId, evidence: { step: 1, expected: { kind: "numbers_ascending" }, resource: {}, before: [], target: { locatedBy: "x" } } });
  const result = (verdict: ScenarioResult["verdict"], compared: unknown[], observed: string[]) =>
    ({ verdict, reason: "Not checked: …", steps: [{}, {}], assertionResults: compared, ...(observed.length ? { sequenceObservations: observed.map(observation) } : {}) }) as unknown as ScenarioResult;
  // Every assertion without a result was observed, and every other one compared: a stronger model cannot settle it either.
  assert.equal(needsEscalation(result("unverified", [matched], ["A1", "A3"]), undefined, assertions), undefined);
  assert.equal(needsEscalation(result("unverified", [], ["A1"]), undefined, [assertions[0]!]), undefined);
  // Beside an observation, an assertion that was not compared for another reason escalates as before.
  assert.match(needsEscalation(result("unverified", [], ["A1", "A3"]), undefined, assertions)!, /without completing its comparisons/, "A2 was never compared");
  assert.match(needsEscalation(result("unverified", [matched], ["A1"]), undefined, assertions)!, /without completing its comparisons/, "A3 was refused, not observed");
  // Blocked by an obstacle the executor reported: escalated as before, observations or not.
  assert.match(needsEscalation(result("blocked", [matched], ["A1", "A3"]), undefined, assertions)!, /could not get through it/);
  // Without the plan's assertions nothing can be told apart, and it escalates as before.
  assert.match(needsEscalation(result("unverified", [matched], ["A1", "A3"]), undefined)!, /without completing its comparisons/);
  // An observation held back only because its target named a value it read: another attempt may find the list
  // otherwise, so it escalates. One held back by the list itself (an item hidden) does not.
  const held = (safeguard: string) =>
    ({ ...result("unverified", [matched], []), sequenceObservations: ["A1", "A3"].map((id) => ({ ...observation(id), unmet: [{ safeguard, detail: "d" }] })) }) as unknown as ScenarioResult;
  assert.match(needsEscalation(held("not-circular"), undefined, assertions)!, /without completing its comparisons/);
  assert.equal(needsEscalation(held("every-item-read"), undefined, assertions), undefined);

  // A retest keeps a replay left unverified only by such observations, and runs every other unverified or blocked
  // replay again with the model, as before.
  assert.equal(replayNeedsModel(result("unverified", [matched], ["A1", "A3"]), assertions), false);
  assert.equal(replayNeedsModel(result("unverified", [], ["A1"]), [assertions[0]!]), false);
  assert.equal(replayNeedsModel(result("unverified", [], ["A1", "A3"]), assertions), true, "A2 was never compared");
  assert.equal(replayNeedsModel(result("unverified", [matched], ["A1"]), assertions), true, "A3 was refused, not observed");
  assert.equal(replayNeedsModel(result("unverified", [], []), assertions), true, "nothing was read");
  assert.equal(replayNeedsModel(result("blocked", [matched], ["A1", "A3"]), assertions), true);
  assert.equal(replayNeedsModel(result("blocked", [], []), assertions), true);
  // A replay that passed or failed is kept, as before.
  assert.equal(replayNeedsModel(result("passed", [matched], []), [assertions[1]!]), false);
  assert.equal(replayNeedsModel(result("failed", [{ ...matched, actual: 6, pass: false }], ["A1", "A3"]), assertions), false);
});
