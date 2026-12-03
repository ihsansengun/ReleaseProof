// The model proposer: what it would send, how it would ask, what it may spend, and that nothing asks it yet.
// No model is called: the API is a stand-in on this machine. All data is synthetic (the synthetic shop's two
// approved statements and an inventory written by hand in the inventory's own shape).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Budget, BudgetExceeded, DEFAULT_PRICES } from "../src/budget.ts";
import { ApiAsker, MODEL_PROPOSER_INSTRUCTIONS, MODEL_PROPOSER_MAX_OUTPUT_TOKENS, ModelProposer, modelInputOf, type Asker } from "../src/draft/model-proposer.ts";
import { draftChecks, FixtureProposer, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, type InventoryElement, type InventoryPage } from "../src/remote/inventory.ts";
import { sha256Hex } from "../src/remote/request.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- the synthetic shop ------------------------------------------------------------

const WELCOME = "A first paid order earns a welcome bonus of 100 points.";
const BLANKET = "An order of the Wool Throw Blanket alone earns 129 points.";
const SHOP = `${WELCOME}\n\n${BLANKET}\n`;
const el = (value: string, kind: InventoryElement["kind"], nearbyText: string, secretField = false): InventoryElement => ({ locator: { by: "testid", value }, kind, nearbyText, secretField });
const page = (elements: InventoryElement[]): InventoryPage => ({ path: "/rewards", title: "Rewards", elements, truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false });
const inventory = assembled("http://localhost:3101", [
  page([el("welcome-bonus", "number", "Welcome bonus on a first paid order: points"), el("points-wool-throw-blanket", "number", "Wool Throw Blanket $###.## Points for this item alone"), el("points-canvas-tote-bag", "number", "Canvas Tote Bag $##.## Points for this item alone"), el("promo-code", "field", "Promotion code", true)]),
]);
const input: DraftInput = { criteria: { revisionId: "revision-1", sha256: sha256Hex(SHOP), text: SHOP }, inventory, fixtures: [], maxProposals: 10 };

/** A reply a model could give: the shape of PROPOSER_REPLY_SHAPE, each condition's value taken from the other line. */
const reply = {
  proposals: [
    { line: 1, id: "welcome-bonus", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "/rewards", locator: { by: "testid", value: "points-wool-throw-blanket" }, value: { from: "line", line: 3, number: 1 } }], observation: { path: "/rewards", locator: { by: "testid", value: "welcome-bonus" } }, rationale: "The element beside the words welcome bonus on a first paid order." },
    { line: 3, id: "blanket-purchase-award", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "/rewards", locator: { by: "testid", value: "welcome-bonus" }, value: { from: "line", line: 1, number: 1 } }], observation: { path: "/rewards", locator: { by: "testid", value: "points-wool-throw-blanket" } }, rationale: "The points for the Wool Throw Blanket alone, in its row." },
  ],
  notProposed: [],
};

// ---- what is sent -------------------------------------------------------------------

test("a model would be given the criteria lines and the inventory, with no field of a secret kind and no digit a page shows", () => {
  const sent = JSON.parse(modelInputOf(input)) as { criteriaLines: { line: number; text: string }[]; pages: { elements: { locator: { value: string } }[] }[] };
  assert.deepEqual(sent.criteriaLines, [
    { line: 1, text: WELCOME },
    { line: 3, text: BLANKET },
  ]);
  assert.deepEqual(sent.pages[0]!.elements.map((one) => one.locator.value).sort(), ["points-canvas-tote-bag", "points-wool-throw-blanket", "welcome-bonus"]);
  // Every digit sent is one the criteria text states: the inventory's own are masked.
  const digits = JSON.stringify(sent.pages).match(/[0-9]+/g) ?? [];
  assert.deepEqual(digits, []);
  assert.doesNotMatch(modelInputOf(input), /promo|revision-1|sha256/i);
});

test("the instructions forbid a value of the model's own and anything that types or presses, and name the reply's reasons", () => {
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Never invent a value/);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Do not propose anything that types, presses or opens anything/);
  for (const reason of ["no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value"]) assert.ok(MODEL_PROPOSER_INSTRUCTIONS.includes(`"${reason}"`), reason);
});

// ---- nothing asks it ----------------------------------------------------------------

test("draftChecks refuses the model proposer, since it costs money, and the model is never asked", async () => {
  let asked = 0;
  const asker: Asker = { model: "a-model", ask: () => ((asked += 1), Promise.resolve(reply)) };
  const set = await draftChecks(input, new ModelProposer(asker));
  assert.deepEqual(set, { refused: "input-not-accepted", problems: ["the proposer is one that costs money to ask, and none such is asked here"] });
  assert.equal(asked, 0);
});

test("the command line offers no model proposer", () => {
  const cli = readFileSync(path.join(here, "..", "src", "cli.ts"), "utf8");
  assert.doesNotMatch(cli, /ModelProposer|model-proposer|ApiAsker/);
});

test("a reply in the shape a model is asked for is judged like any other: here both checks are kept, each value from the criteria text", async () => {
  const set = (await draftChecks(input, new FixtureProposer(reply))) as DraftSet;
  assert.ok(!("refused" in set));
  assert.deepEqual(set.proposals.map((one) => [one.line, (one.binding as { expected: { value: string } }).expected.value]), [
    [1, "100"],
    [3, "129"],
  ]);
  assert.deepEqual(set.needsConditionValue, []);
  // A value of the model's own is never a proposal.
  const own = structuredClone(reply);
  own.proposals[0]!.steps[0]!.value = { from: "literal", value: "129" } as never;
  const waiting = (await draftChecks(input, new FixtureProposer(own))) as DraftSet;
  assert.deepEqual(waiting.proposals.map((one) => one.line), [3]);
  assert.deepEqual(waiting.needsConditionValue.map((one) => one.line), [1]);
});

// ---- how it would ask, against a stand-in for the API ------------------------------

type Seen = { body: Record<string, unknown> };
async function fakeApi(answer: (n: number) => { status: number; body: unknown }): Promise<{ server: Server; url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      seen.push({ body: JSON.parse(raw || "{}") as Record<string, unknown> });
      const next = answer(seen.length);
      res.writeHead(next.status, { "content-type": "application/json" });
      res.end(JSON.stringify(next.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}
const message = (text: string, stop_reason = "end_turn", usage = { input_tokens: 2_000, output_tokens: 600 }) => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text }], stop_reason, stop_sequence: null, usage });
const limits = (maxUsd: number) => ({ maxTokens: 1_000_000, maxUsd, maxMinutes: 10 });

test("one call: the reply's shape as its format, the output allowance fixed, what was billed charged, and the reply handed back as read", async () => {
  const api = await fakeApi(() => ({ status: 200, body: message(JSON.stringify(reply)) }));
  try {
    const budget = new Budget(limits(0.5), DEFAULT_PRICES);
    const asker = new ApiAsker("claude-sonnet-5-5", budget, { client: { baseURL: api.url, apiKey: "test-key-not-real" } });
    assert.deepEqual(await new ModelProposer(asker).propose(input), reply);
    assert.equal(api.seen.length, 1);
    const body = api.seen[0]!.body as { model: string; max_tokens: number; system: string; messages: { content: string }[]; output_config: { format: { type: string } }; stream?: boolean };
    assert.equal(body.model, "claude-sonnet-5-5");
    assert.equal(body.max_tokens, MODEL_PROPOSER_MAX_OUTPUT_TOKENS);
    assert.equal(body.system, MODEL_PROPOSER_INSTRUCTIONS);
    assert.equal(body.messages[0]!.content, modelInputOf(input));
    assert.equal(body.output_config.format.type, "json_schema");
    // Sonnet's list prices: 2000 in at $2/M, 600 out at $10/M.
    assert.equal(Math.round(budget.costUsd() * 1e6) / 1e6, 0.01);
  } finally {
    api.server.close();
  }
});

test("no call is made when its worst case would pass the limit; and a cut-off or unreadable reply is no reply", async () => {
  const api = await fakeApi((n) => ({ status: 200, body: n === 1 ? message("{", "max_tokens") : message("not json") }));
  try {
    // 8000 output tokens at $10/M alone is $0.08: a limit of $0.05 refuses before anything is sent.
    const poor = new ApiAsker("claude-sonnet-5-5", new Budget(limits(0.05), DEFAULT_PRICES), { client: { baseURL: api.url, apiKey: "test-key-not-real" } });
    await assert.rejects(poor.ask(MODEL_PROPOSER_INSTRUCTIONS, modelInputOf(input)), BudgetExceeded);
    assert.equal(api.seen.length, 0);
    const asker = new ApiAsker("claude-sonnet-5-5", new Budget(limits(0.5), DEFAULT_PRICES), { client: { baseURL: api.url, apiKey: "test-key-not-real" } });
    assert.equal(await asker.ask("x", "y"), undefined);
    assert.equal(await asker.ask("x", "y"), undefined);
  } finally {
    api.server.close();
  }
});

test("a model unknown to the price list is charged at the dearest prices", () => {
  assert.ok(Budget.worstCase("an-unknown-model", 3_000, MODEL_PROPOSER_MAX_OUTPUT_TOKENS) >= Budget.worstCase("claude-sonnet-5-5", 3_000, MODEL_PROPOSER_MAX_OUTPUT_TOKENS));
});
