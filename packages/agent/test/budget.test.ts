import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceeded } from "../src/budget.ts";

test("each call is charged at the price of the model that served it, per stage", () => {
  const budget = new Budget({ maxTokens: 10_000_000, maxUsd: 3, maxMinutes: 10 });
  const million = { input_tokens: 1_000_000, output_tokens: 0 };
  budget.enter("plan");
  budget.record(million, "claude-opus-5-5");
  budget.enter("execute");
  budget.record(million, "claude-sonnet-5-5");
  budget.record({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, "claude-sonnet-5-5");
  const summary = budget.summary();
  assert.equal(summary.byStage.plan!.usd, 4);
  assert.equal(Math.round(summary.byStage.execute!.usd * 100) / 100, 2.1);
  assert.equal(summary.estimatedUsd, 6.1);
  assert.match(budget.exceeded() ?? "", /cost limit of \$3 reached/);
  // A model with no listed price is charged at the default, never at zero.
  const other = new Budget();
  other.record(million, "some-future-model");
  assert.equal(other.summary().estimatedUsd, 4);
});

const ROOMY = { maxTokens: 1_000_000, maxUsd: 1, maxMinutes: 10 };
/** What a call costs in these tests: so many output tokens at the default price of $20 a million. */
const bill = (usd: number) => ({ input_tokens: 0, output_tokens: Math.round((usd * 1_000_000) / 20) });
/** Whether a promise is settled once everything that could settle it by itself has run. */
const settled = async (promise: Promise<unknown>): Promise<boolean> => {
  let done = false;
  promise.then(() => (done = true), () => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return done;
};

test("a call that is open counts at the most it can cost, until its bill is known", async () => {
  const budget = new Budget(ROOMY);
  assert.equal(budget.refuses(0.6), undefined);
  const done = await budget.reserve(0.6);
  assert.match(budget.refuses(0.5) ?? "", /^cost limit of \$1 would be passed by the next model call \(about \$0\.00 spent, up to \$0\.60 in calls under way, up to \$0\.50 more\)$/);
  assert.equal(budget.refuses(0.4), undefined);
  assert.equal(Math.round(budget.remainingUsd() * 100) / 100, 0.4);
  budget.record(bill(0.1));
  done();
  // Ended twice is ended once: another call's room is not given away.
  const other = await budget.reserve(0.6);
  done();
  assert.equal(Math.round(budget.remainingUsd() * 100) / 100, 0.3);
  other();
  assert.equal(budget.refuses(0.9), undefined);
  assert.match(budget.refuses(0.95) ?? "", /\(about \$0\.10 spent, up to \$0\.95 more\)$/);
  assert.equal(budget.summary().estimatedUsd, 0.1, "an open call is no money spent");
});

test("a call that does not fit only because others are open waits for them, in the order asked", async () => {
  const budget = new Budget(ROOMY);
  const first = await budget.reserve(0.6);
  const second = budget.reserve(0.6);
  // Smaller, and it would fit now: were it let past, one with a long conversation could wait for ever.
  const third = budget.reserve(0.3);
  assert.equal(await settled(second), false);
  assert.equal(await settled(third), false);
  budget.record(bill(0.05));
  first();
  const endSecond = await second;
  const endThird = await third;
  assert.match(budget.refuses(0.1) ?? "", /up to \$0\.90 in calls under way/);
  endSecond();
  endThird();
  assert.equal(budget.refuses(0.9), undefined);
});

test("when room is for one call at a time, each conversation has its turn, however quick another is to ask", async () => {
  const budget = new Budget(ROOMY);
  const served: string[] = [];
  /** How many calls of others came before one that waited. */
  const passed: number[] = [];
  const converse = async (name: string, calls: number, pause: number): Promise<void> => {
    for (let call = 0; call < calls; call += 1) {
      for (let wait = 0; wait < pause; wait += 1) await new Promise((resolve) => setImmediate(resolve));
      const asked = served.length;
      const done = await budget.reserve(0.6);
      passed.push(served.length - asked);
      served.push(name);
      await new Promise((resolve) => setImmediate(resolve));
      budget.record(bill(0.005));
      done();
    }
  };
  await Promise.all([converse("quick", 20, 0), converse("slow", 6, 7), converse("slower", 4, 15)]);
  assert.equal(served.length, 30);
  assert.equal(Math.max(...passed) <= 2, true, `nobody waits for more than one call of each other: ${passed.join(" ")}`);
});

test("a call that would not fit with nothing else open is refused at once, and one that waited is refused when the others cost too much", async () => {
  const budget = new Budget(ROOMY);
  const first = await budget.reserve(0.6);
  await assert.rejects(budget.reserve(1.2), (error: Error) => error instanceof BudgetExceeded && /^Run budget exhausted: cost limit of \$1 would be passed/.test(error.message));
  const second = budget.reserve(0.6);
  assert.equal(await settled(second), false);
  budget.record(bill(0.6));
  first();
  await assert.rejects(second, /cost limit of \$1 would be passed by the next model call \(about \$0\.60 spent, up to \$0\.60 more\)/);
});

test("a stage's own limit and the token limit hold for calls that are open together", async () => {
  const staged = new Budget({ ...ROOMY, stageUsd: { agent: 0.5 } });
  staged.enter("agent");
  const one = await staged.reserve(0.3);
  const two = staged.reserve(0.3);
  assert.equal(await settled(two), false);
  one();
  (await two)();
  // Tokens are known only once spent, so one call may pass their limit, as it always could: several at once may not.
  const tokens = new Budget({ ...ROOMY, maxTokens: 1_000 });
  const long = await tokens.reserve(0, 900);
  const next = await tokens.reserve(0, 900);
  const after = tokens.reserve(0, 900);
  assert.equal(await settled(after), false);
  tokens.record({ input_tokens: 500, output_tokens: 0 });
  long();
  assert.equal(await settled(after), false, "the second is still open, and counts whole");
  tokens.record({ input_tokens: 600, output_tokens: 0 });
  next();
  await assert.rejects(after, /token limit of 1000 reached \(1100 used\)/);
});

test("nobody waits for room past the run's time limit", async () => {
  const budget = new Budget({ ...ROOMY, maxMinutes: 0.2 / 60 });
  await budget.reserve(0.9);
  const asked = Date.now();
  await assert.rejects(budget.reserve(0.9), /Run budget exhausted: time limit of 0\.00\d+ minutes reached/);
  assert.equal(Date.now() - asked < 2_000, true, "refused as the time ran out");
});
