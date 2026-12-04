// The owner's approval of paid drafting, and the ledger that holds every run to it. Nothing here asks a model: the
// asker is a stand-in, and the command is only ever run where it refuses, or prints a request, before any call.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import { ApiAsker, askBody, checkedRequest, firstAskOf, MODEL_API_URL, MODEL_API_VERSION, MODEL_CLIENT_ENVIRONMENT, NODE_NETWORK_ENVIRONMENT, NODE_NETWORK_OPTIONS, plainDispatcher, MODEL_PROPOSER_INSTRUCTIONS, MODEL_PROPOSER_REPAIR_INSTRUCTIONS, modelInputOf, ModelProposer, NOT_KEPT_STANDS_FOR, NOT_SENT, NotSent, repairAskOf, type Asker, type Transport } from "../src/draft/model-proposer.ts";
import { approvalProblems, approvalRequest, asksProblems, EARLIER_APPROVAL, isLocalOrigin, OTHER_STATEMENT, OWNER_STATEMENT, PaidApprovalFile, setupsSha256, type PaidApproval, type PaidAsks, type PaidRun } from "../src/draft/paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun } from "../src/draft/paid-ledger.ts";
import { openPaidDrafting, paidRunOf } from "../src/draft/paid-run.ts";
import { draftChecks, RulesProposer, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, INVENTORY_LIMITS, type InventoryElement } from "../src/remote/inventory.ts";
import { sha256Hex } from "../src/remote/request.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "..", "src");

const SHOP = "A first paid order earns a welcome bonus of 100 points.\n\nAn order of the Wool Throw Blanket alone earns 129 points.\n";
const el = (value: string, nearbyText: string): InventoryElement => ({ locator: { by: "testid", value }, kind: "number", nearbyText, secretField: false });
const inventory = assembled("http://localhost:3101", [{ path: "/rewards", title: "Rewards", elements: [el("welcome-bonus", "Welcome bonus on a first paid order: points"), el("points-wool-throw-blanket", "Wool Throw Blanket Points for this item alone")], truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false }]);
const input: DraftInput = { criteria: { revisionId: "revision-1", sha256: sha256Hex(SHOP), text: SHOP }, inventory, fixtures: [], maxProposals: 10 };
const run: PaidRun & PaidAsks = paidRunOf("claude-sonnet-5-5", input)!;
// As the owner would complete the request: their name and the date in place of the two placeholders.
const approval: PaidApproval = PaidApprovalFile.parse({ ...approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }), approvedBy: "A. Owner", approvedOn: "2026-12-03" });

const SETUP = { name: "new-customer", method: "POST" as const, path: "/api/test/customers", body: '{"key":"{{key}}"}', fields: ["email"] };

const inDirectory = (body: (directory: string) => void | Promise<void>) => async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-paid-"));
  try {
    await body(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};
const saved = (directory: string, value: unknown, name = "approval.json") => {
  const file = path.join(directory, name);
  writeFileSync(file, JSON.stringify(value, null, 2));
  return { file, sha256: sha256Hex(readFileSync(file, "utf8")) };
};

/** The asker's one way out, to a stand-in API on this machine: a request checked for the API's own address is sent to the stand-in instead. */
const toStandIn = (url: string): Transport => (target, init) => fetch(target.replace("https://api.anthropic.com", url), init);

// ---- the approval ---------------------------------------------------------------------

test("an approval holds for exactly its model, target, criteria text and inventory, on this machine, within the ceilings", () => {
  assert.deepEqual(approvalProblems(approval, run), []);
  const problemsOf = (change: Partial<PaidApproval>, of: Partial<PaidRun> = {}) => approvalProblems({ ...approval, ...change }, { ...run, ...of });
  assert.deepEqual(problemsOf({}, { model: "claude-opus-5-5" }), ["the model is not the approved one"]);
  assert.deepEqual(problemsOf({ model: "a-model" }, { model: "a-model" }), ["the approved model is not one the price list names"]);
  assert.deepEqual(problemsOf({}, { target: "http://localhost:3102" }), ["the target is not the approved one"]);
  assert.deepEqual(problemsOf({ target: "https://shop.example" }, { target: "https://shop.example" }), ["the target is not on this machine: only local synthetic data is approved"]);
  assert.deepEqual(problemsOf({}, { criteriaSha256: "0".repeat(64) }), ["the criteria text is not the approved one"]);
  assert.deepEqual(problemsOf({}, { inventorySha256: "0".repeat(64) }), ["the inventory is not the approved one"]);
  assert.deepEqual(problemsOf({}, { setupsSha256: "0".repeat(64) }), ["the setups are not the approved ones"]);
  // What the model is sent is held to the approval apart, by what builds it.
  assert.deepEqual(asksProblems(approval, run), []);
  assert.deepEqual(asksProblems(approval, { ...run, modelInputSha256: "0".repeat(64) }).map((problem) => problem.split(":")[0]), ["what the model would be sent first is not what was approved (modelInputSha256)"]);
  assert.deepEqual(asksProblems(approval, { ...run, modelRepairTemplateSha256: "0".repeat(64) }).map((problem) => problem.split(":")[0]), ["the repair the model could be sent is not built as was approved (modelRepairTemplateSha256)"]);
  assert.deepEqual(problemsOf({ maxUsdPerRun: 1.01, maxUsdTotal: 2 }), ["the most per run is above the owner's standing limit of $1"]);
  assert.deepEqual(problemsOf({ maxUsdTotal: 2.5 }), ["the most in all is above the owner's standing limit of $2"]);
  assert.deepEqual(problemsOf({ maxRuns: 3 }), ["the most runs is above the owner's standing limit of 2"]);
  assert.deepEqual(problemsOf({ maxUsdPerRun: 0.9, maxUsdTotal: 0.5 }), ["the most per run is above the most in all"]);
  // The engine's own request is not an approval: the owner writes the name and the date.
  assert.equal(PaidApprovalFile.safeParse(approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 })).success, false);
  assert.deepEqual(problemsOf({ approvedBy: "<the owner's name, written by the owner>" }), ["the approval is the engine's request, not completed by the owner"]);
  // The owner's words are the file's, as they are, in the wording the owner decided on 4 December 2026; nothing else may be added to it.
  assert.equal(OWNER_STATEMENT, "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory, setups and budget, and for exactly these model requests: the first request, whose body's fingerprint this file holds; and at most one repair request, whose body's fingerprint this file holds except for its list of the first reply's proposals the engine did not keep, a list the engine builds from that reply. Each may be sent a second time, and billed again, after a lost connection, a rate limit, an overload or a server error.");
  assert.equal(approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }).statement, OWNER_STATEMENT);
  assert.equal(PaidApprovalFile.safeParse({ ...approval, statement: OWNER_STATEMENT.replace("exactly", "") }).success, false);
  assert.equal(PaidApprovalFile.safeParse({ ...approval, approvedByEngine: true }).success, false);
  for (const usd of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(PaidApprovalFile.safeParse({ ...approval, maxUsdPerRun: usd }).success, false, String(usd));
});

test("only an origin on this machine, over http and with nothing after it, is a local target", () => {
  for (const origin of ["http://localhost:3101", "http://127.0.0.1:3101", "http://[::1]:3101", "http://localhost"]) assert.ok(isLocalOrigin(origin), origin);
  for (const origin of ["https://localhost:3101", "http://localhost.example:3101", "http://10.0.0.2", "http://localhost:3101/shop", "http://user@localhost:3101", "not a url"]) assert.ok(!isLocalOrigin(origin), origin);
});

// ---- the ledger -----------------------------------------------------------------------

const ledgerIn = (directory: string) => path.join(directory, "home", ".releaseproof", "paid-drafting-ledger.json");
const started = (sha: string, approved: PaidApproval, file: string) => {
  const one = startPaidRun(sha, approved, run, file);
  assert.ok(!("problem" in one), "problem" in one ? one.problem : "");
  return one;
};
const asked = (spentUsd: number) => ({ spentUsd, asked: true, stillAsking: false });

test("the ledger counts each run at its whole limit before it is asked, then at what it spent; two runs and $1 in all, then no more", inDirectory((directory) => {
  const file = ledgerIn(directory);
  const sha = "a".repeat(64);
  const first = started(sha, approval, file);
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0.5, runs: 1 }, approval: { spentUsd: 0.5, runs: 1 } });
  first.finish(asked(0.2134));
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0.2134, runs: 1 }, approval: { spentUsd: 0.2134, runs: 1 } });
  // A run cut off before it finishes stays counted at its whole limit.
  started(sha, approval, file);
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0.7134, runs: 2 }, approval: { spentUsd: 0.7134, runs: 2 } });
  assert.deepEqual(startPaidRun(sha, approval, run, file), { problem: "the owner's standing limit of 2 paid runs in all has been reached" });
  const kept = JSON.parse(readFileSync(file, "utf8")) as { runs: { finished: boolean; model: string; inventorySha256: string }[] };
  assert.deepEqual(kept.runs.map((one) => [one.finished, one.model, one.inventorySha256]), [[true, "claude-sonnet-5-5", inventory.sha256], [false, "claude-sonnet-5-5", inventory.sha256]]);
}));

test("an approval's own limits hold: one run of $0.75 leaves no room for another under a total of $1", inDirectory((directory) => {
  const file = ledgerIn(directory);
  const wide: PaidApproval = { ...approval, maxUsdPerRun: 0.75 };
  started("a".repeat(64), wide, file).finish(asked(0.3));
  assert.deepEqual(startPaidRun("a".repeat(64), wide, run, file), { problem: "$0.3000 has been spent of the approved $1, and one more run may spend up to $0.75" });
  const once: PaidApproval = { ...approval, maxRuns: 1 };
  started("b".repeat(64), once, path.join(directory, "other.json")).finish(asked(0.1));
  assert.deepEqual(startPaidRun("b".repeat(64), once, run, path.join(directory, "other.json")), { problem: "the approved 1 run has been made" });
}));

test("a copy of the approval file, or a second approval, starts nothing again: the standing limits hold across all of them", inDirectory((directory) => {
  const file = ledgerIn(directory);
  started("a".repeat(64), approval, file).finish(asked(0.2));
  started("b".repeat(64), approval, file).finish(asked(0.2));
  // A third approval file (a copy, or one written anew) has no runs of its own, and still no run is started.
  assert.deepEqual(ledgerOf("c".repeat(64), file), { all: { spentUsd: 0.4, runs: 2 }, approval: { spentUsd: 0, runs: 0 } });
  assert.deepEqual(startPaidRun("c".repeat(64), approval, run, file), { problem: "the owner's standing limit of 2 paid runs in all has been reached" });
}));

test("a run never asked is not counted; one asked is, even at nothing; one still asking, or with a cost that is not a number, stays at its whole limit", inDirectory((directory) => {
  const file = ledgerIn(directory);
  const sha = "a".repeat(64);
  started(sha, approval, file).finish({ spentUsd: 0, asked: false, stillAsking: false });
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0, runs: 0 }, approval: { spentUsd: 0, runs: 0 } });
  started(sha, approval, file).finish(asked(0));
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0, runs: 1 }, approval: { spentUsd: 0, runs: 1 } });
  started(sha, approval, file).finish({ spentUsd: 0, asked: false, stillAsking: true });
  assert.deepEqual(ledgerOf(sha, file), { all: { spentUsd: 0.5, runs: 2 }, approval: { spentUsd: 0.5, runs: 2 } });

  const other = path.join(directory, "nan.json");
  started(sha, approval, other).finish({ spentUsd: Number.NaN, asked: true, stillAsking: false });
  assert.deepEqual(ledgerOf(sha, other), { all: { spentUsd: 0.5, runs: 1 }, approval: { spentUsd: 0.5, runs: 1 } });
}));

test("a ledger that cannot be read, that was taken away, or that is locked refuses every run", inDirectory((directory) => {
  const file = ledgerIn(directory);
  const sha = "a".repeat(64);
  started(sha, approval, file).finish(asked(0.1));
  writeFileSync(file, "{");
  assert.deepEqual(startPaidRun(sha, approval, run, file), { problem: "the ledger of paid drafting cannot be read, so no run is started" });
  rmSync(file);
  assert.deepEqual(startPaidRun(sha, approval, run, file), { problem: "the ledger of paid drafting is not there, though one was made: no run is started until it is put back" });
  const fresh = path.join(directory, "fresh", "ledger.json");
  started(sha, approval, fresh);
  writeFileSync(`${fresh}.lock`, "");
  const locked = startPaidRun(sha, approval, run, fresh);
  assert.ok("problem" in locked && /is locked/.test(locked.problem));
}));

// ---- opening a paid run ---------------------------------------------------------------

test("an approval saved again with other spacing is the same approval: its own limits still hold", inDirectory((directory) => {
  const ledgerFile = ledgerIn(directory);
  const once: PaidApproval = { ...approval, maxRuns: 1 };
  const key = { ANTHROPIC_API_KEY: "test-key-not-real" };
  const first = openPaidDrafting(saved(directory, once, "once.json").file, run, key, { ledgerFile });
  assert.ok(!("problems" in first));
  // The first run is counted at its whole limit until it is closed.
  const spaced = path.join(directory, "spaced.json");
  writeFileSync(spaced, JSON.stringify(once));
  assert.deepEqual(openPaidDrafting(spaced, run, key, { ledgerFile }), { problems: ["the approved 1 run has been made"] });
}));

test("a paid run is opened only with the owner's completed approval of this run and a key, and nothing is written before that", inDirectory((directory) => {
  const key = { ANTHROPIC_API_KEY: "test-key-not-real" };
  const ledgerFile = ledgerIn(directory);
  const { file } = saved(directory, approval);
  const problemsOf = (opened: ReturnType<typeof openPaidDrafting>) => ("problems" in opened ? opened.problems : []);
  const open = (approvalFile: string, of: PaidRun & PaidAsks, environment: NodeJS.ProcessEnv) => openPaidDrafting(approvalFile, of, environment, { ledgerFile });
  assert.deepEqual(problemsOf(open(file, run, {})), ["there is no ANTHROPIC_API_KEY in the environment"]);
  assert.deepEqual(problemsOf(open(file, { ...run, inventorySha256: "0".repeat(64) }, key)), ["the inventory is not the approved one"]);
  assert.deepEqual(problemsOf(open(saved(directory, approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }), "request.json").file, run, key)), ["the approval is the engine's request, not completed by the owner"]);
  assert.deepEqual(problemsOf(open(saved(directory, { ...approval, note: "x" }, "odd.json").file, run, key)), ["the approval file is not an approval of paid drafting as the owner writes one (see --print-approval-request)"]);
  assert.deepEqual(problemsOf(open(path.join(directory, "none.json"), run, key)), ["the approval file could not be read: it is not a file that is there, or it is too large"]);
  // Not one ledger was written by any of these.
  assert.ok(!existsSync(ledgerFile));

  const opened = open(file, run, key);
  assert.ok(!("problems" in opened));
  assert.equal(opened.proposer.model, "claude-sonnet-5-5");
  assert.equal(opened.budget.limits.maxUsd, 0.5);
  assert.equal(JSON.parse(readFileSync(ledgerFile, "utf8")).runs.length, 1);
  // Closed without asking: nothing was spent, and the run is not counted.
  const closed = opened.close();
  assert.deepEqual([closed.spentUsd, closed.stillAsking, closed.ledger], [0, false, { all: { spentUsd: 0, runs: 0 }, approval: { spentUsd: 0, runs: 0 } }]);
}));

test("a run that asked a stand-in API, which refused, is counted at the attempt's worst case", inDirectory(async (directory) => {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "stand-in refusal" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const ledgerFile = ledgerIn(directory);
    const { file } = saved(directory, approval);
    const opened = openPaidDrafting(file, run, { ANTHROPIC_API_KEY: "test-key-not-real" }, { ledgerFile, askerFor: (model, budget, apiKey) => new ApiAsker(model, budget, { apiKey, transport: toStandIn(url), deadlineMs: 5_000 }) });
    assert.ok(!("problems" in opened));
    const set = await draftChecks(input, opened.proposer, { paidApproval: opened.approval });
    assert.ok(!("refused" in set));
    const closed = opened.close();
    assert.ok(closed.spentUsd > 0.05 && closed.spentUsd < 0.5, String(closed.spentUsd));
    assert.equal(closed.stillAsking, false);
    assert.deepEqual(closed.ledger, { all: { spentUsd: closed.spentUsd, runs: 1 }, approval: { spentUsd: closed.spentUsd, runs: 1 } });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}));

// ---- drafting under it ----------------------------------------------------------------

test("draftChecks asks a model only under an approval of exactly this run, and says the set was paid for", async () => {
  let asked = 0;
  const asker: Asker = { model: "claude-sonnet-5-5", ask: () => ((asked += 1), Promise.resolve({ proposals: [], notProposed: [{ line: 1, reason: "no-element" }, { line: 3, reason: "no-element" }] })) };
  const elsewhere = await draftChecks(input, new ModelProposer(asker, approval), { paidApproval: { ...approval, inventorySha256: "0".repeat(64) } });
  assert.deepEqual(elsewhere, { refused: "input-not-accepted", problems: ["not under the owner's approval: the inventory is not the approved one"] });
  const otherModel = await draftChecks(input, new ModelProposer({ ...asker, model: "claude-opus-5-5" }, approval), { paidApproval: approval });
  assert.deepEqual(otherModel, { refused: "input-not-accepted", problems: ["not under the owner's approval: the model is not the approved one"] });
  const otherSetups = await draftChecks({ ...input, fixtures: [SETUP] }, new ModelProposer(asker, approval), { paidApproval: approval });
  assert.deepEqual(otherSetups, { refused: "input-not-accepted", problems: ["not under the owner's approval: the setups are not the approved ones"] });
  assert.equal(asked, 0);
  // An approval is no reason to hand it to a proposer that costs nothing.
  assert.deepEqual(await draftChecks(input, new RulesProposer(), { paidApproval: approval }), { refused: "input-not-accepted", problems: ["an approval of paid drafting is given for a proposer that costs nothing"] });

  const set = (await draftChecks(input, new ModelProposer(asker, approval), { paidApproval: approval })) as DraftSet;
  assert.ok(!("refused" in set));
  assert.equal(asked, 1);
  assert.deepEqual(set.proposer, { kind: "model", label: set.proposer.label, paid: true });
  assert.deepEqual(set.notProposed.map((one) => one.line), [1, 3]);
});

// ---- the command ----------------------------------------------------------------------

// With no key, nothing else of the model client's (whatever the environment the tests run in sets), and a HOME of its
// own (which does not move the ledger: the ledger of this account must be as it was).
let home = "";
const realLedger = () => (existsSync(defaultLedgerFile()) ? readFileSync(defaultLedgerFile(), "utf8") : null);
const clientFree = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("ANTHROPIC_")));
const cliWith = (environment: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(SRC, "cli.ts"), "draft-checks", ...args], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env: { ...clientFree(), HOME: home, ANTHROPIC_API_KEY: "", ...environment } });
const cli = (...args: string[]) => cliWith({}, ...args);

test("the command prints the request for the owner to decide on, asks nothing and writes nothing", inDirectory((directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const taken = path.join(directory, "inventory.json");
  writeFileSync(taken, JSON.stringify(inventory));
  const common = ["--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "model", "--model", "claude-sonnet-5-5", "--print-approval-request"];
  const printed = cli(...common, "--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "1.00");
  assert.equal(printed.status, 0, printed.stderr);
  assert.deepEqual(JSON.parse(printed.stdout), approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }));
  assert.match(printed.stderr, /Nothing was asked and nothing was written/);
  assert.deepEqual(readdirSync(directory).sort(), ["criteria.md", "inventory.json"]);
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);

  const refused: [string[], RegExp][] = [
    [[...common], /needs the budget asked for/],
    [[...common, "--max-usd", "1.50", "--max-runs", "2", "--max-usd-total", "2"], /not one to ask for/],
    [[...common, "--max-usd", "0.50", "--max-runs", "3", "--max-usd-total", "1"], /not one to ask for/],
    [[...common, "--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "2.50"], /not one to ask for/],
    [[...common, "--max-usd", "0.123", "--max-runs", "2", "--max-usd-total", "1"], /needs the budget asked for/],
    [[...common, "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1", "--out", path.join(directory, "x.json")], /drafts nothing: --out, --max-proposals and --fixture are not taken with it/],
    [[...common, "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1", "--max-proposals", "3"], /drafts nothing: --out, --max-proposals and --fixture are not taken with it/],
    [[...common, "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1", "--fixture", criteria], /drafts nothing: --out, --max-proposals and --fixture are not taken with it/],
    [[...common.map((one) => (one === "claude-sonnet-5-5" ? "a-model" : one)), "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1"], /not in the engine's price list/],
  ];
  for (const [args, said] of refused) {
    const one = cli(...args);
    assert.equal(one.status, 2, args.join(" "));
    assert.match(one.stderr, said, args.join(" "));
    assert.equal(one.stdout, "", args.join(" "));
  }
  // A target that is not on this machine is never asked about.
  const remote = path.join(directory, "remote.json");
  writeFileSync(remote, JSON.stringify(assembled("https://shop.example", inventory.pages)));
  const away = cli("--criteria", criteria, "--revision", "revision-1", "--inventory", remote, "--proposer", "model", "--model", "claude-sonnet-5-5", "--print-approval-request", "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1");
  assert.equal(away.status, 2);
  assert.match(away.stderr, /not on this machine/);
}));

test("of an inventory taken after an approved journey, the request binds the hash, which covers the journey, and says the model is shown it through the stricter filter the owner decided on (D1)", inDirectory((directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const journey = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };
  const after = assembled(inventory.origin, inventory.pages, INVENTORY_LIMITS.totalBytes, journey);
  assert.notEqual(after.sha256, inventory.sha256);
  writeFileSync(path.join(directory, "criteria.md"), SHOP);
  const budget = ["--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "1.00"];
  const printedFor = (taken: unknown) => {
    writeFileSync(path.join(directory, "inventory.json"), JSON.stringify(taken));
    return cli("--criteria", path.join(directory, "criteria.md"), "--revision", "revision-1", "--inventory", path.join(directory, "inventory.json"), "--proposer", "model", "--model", "claude-sonnet-5-5", "--print-approval-request", ...budget);
  };
  const printed = printedFor(after);
  assert.equal(printed.status, 0, printed.stderr);
  assert.deepEqual(JSON.parse(printed.stdout), approvalRequest(paidRunOf(run.model, { ...input, inventory: after })!, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }));
  assert.match(printed.stderr, /Nothing was asked and nothing was written/);
  assert.match(printed.stderr, /Values of the check's fixture answer and texts it typed were filtered out of it, as far as a filter of known values can\. On 4 December 2026 the owner decided \(D1\) that such an inventory of synthetic pages may be sent to the model, subject to the final approval of the spending, through the stricter filter only: .* Every other element and word is left out\./);
  // Of any other inventory, nothing is said of it.
  const plain = printedFor(inventory);
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stderr, /D1|journey/);
  assert.deepEqual(readdirSync(directory).sort(), ["criteria.md", "inventory.json"]);
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
  // What a model would be handed of it is the stricter view (D1), and neither the run nor the check is in it.
  const strict = modelInputOf({ ...input, inventory: after })!.text;
  assert.notEqual(strict, modelInputOf(input)!.text);
  assert.equal((JSON.parse(strict) as { strict?: unknown }).strict, true);
  for (const of of [journey.runId, journey.bindingId, journey.bindingSha256]) assert.ok(!strict.includes(of), of);
}));

test("the command refuses a paid run without a key, before any ledger is written or anything is asked", inDirectory((directory) => {
  home = path.join(directory, "home");
  const before = realLedger();
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const taken = path.join(directory, "inventory.json");
  writeFileSync(taken, JSON.stringify(inventory));
  const { file } = saved(directory, approval);
  const out = path.join(directory, "set.json");
  const one = cli("--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "model", "--model", "claude-sonnet-5-5", "--paid-approval", file, "--out", out);
  assert.equal(one.status, 2);
  assert.match(one.stderr, /No model was asked\. The run is not under the owner's approval:\n\s+- there is no ANTHROPIC_API_KEY in the environment/);
  assert.ok(!existsSync(out));
  assert.ok(!existsSync(path.join(home, ".releaseproof")));
  assert.equal(realLedger(), before);
}));

// ---- what the model is sent, and the approval of it ------------------------------------

const MODEL = "claude-sonnet-5-5";
// A stand-in, handed to the paid run as its environment: never the process's own.
const KEY = { ANTHROPIC_API_KEY: "test-key-not-real" };
const FIRST = "what the model would be sent first is not what was approved (modelInputSha256)";
const REPAIR = "the repair the model could be sent is not built as was approved (modelRepairTemplateSha256)";
/** A first reply with one proposal the engine does not keep (its element is not listed), so that the one repair is asked. */
const NOT_LISTED = { proposals: [{ line: 3, id: "blanket-points", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "page-1", locator: { by: "testid", value: "welcome-bonus" }, value: { from: "line", line: 1, number: 1 } }], observation: { path: "page-1", locator: { by: "testid", value: "not-listed" } }, rationale: "The points beside the blanket." }], notProposed: [] };
const NOTHING = { proposals: [], notProposed: [] };

/** A reply of the stand-in API, streamed as the API streams one. */
function streamed(text: string): string {
  const message = { id: "msg_1", type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 2_000, output_tokens: 0 } };
  const events: [string, unknown][] = [
    ["message_start", { type: "message_start", message }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 600 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** A stand-in for the model API on this machine: it keeps the bytes of each request's body as received, and its headers, and answers by the request's number (a number is an error status). */
async function standIn(answer: (n: number) => number | object) {
  const received: Buffer[] = [];
  const headers: Record<string, string | string[] | undefined>[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(Buffer.concat(chunks));
      headers.push({ ...req.headers, ":method": req.method, ":path": req.url });
      const next = answer(received.length);
      if (typeof next === "number") {
        res.writeHead(next, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "stand-in" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(streamed(JSON.stringify(next)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let askers = 0;
  return {
    received,
    headers,
    get askers() {
      return askers;
    },
    askerFor: (model: string, budget: Budget, apiKey = "test-key-not-real") => ((askers += 1), new ApiAsker(model, budget, { apiKey, transport: toStandIn(url), deadlineMs: 20_000 })),
    close: () => (server.closeAllConnections(), server.close()),
  };
}

test("--print-model-input prints the first ask's exact request body and its SHA-256, the same bytes each time; a stand-in API receives those bytes on the first attempt and the second; the repair differs only in what the first reply decides", inDirectory(async (directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const taken = path.join(directory, "inventory.json");
  writeFileSync(taken, JSON.stringify(inventory));
  const setups = path.join(directory, "setups.json");
  writeFileSync(setups, JSON.stringify([SETUP]));
  const common = ["--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "model", "--model", MODEL];
  const budget = ["--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "1.00"];
  const printed = cli(...common, "--print-model-input");
  assert.equal(printed.status, 0, printed.stderr);
  // Byte for byte the same each time; and the setups, which are not sent, change nothing of it.
  assert.equal(cli(...common, "--print-model-input").stdout, printed.stdout);
  assert.equal(cli(...common, "--print-model-input", "--setups", setups).stdout, printed.stdout);
  assert.match(printed.stderr, /Nothing was asked, no key was read, no connection was opened and nothing was written\./);
  assert.match(printed.stderr, /A second attempt of an ask \(after a lost connection, a rate limit, an overload or a server error\) sends the same bytes as the first\./);
  assert.match(printed.stderr, /The repair ask depends on the first reply in one part only: "notKept"/);
  assert.match(printed.stderr, /The setups \(--setups\) are not sent to the model/);
  // Where it goes, how it is sent, how the model is asked to think, and what in the environment refuses a paid run.
  assert.ok(printed.stderr.includes(`Every request is a POST to ${MODEL_API_URL} and nowhere else, and is held there, as it is sent, to the approved SHA-256 of its body.`));
  assert.match(printed.stderr, /no other anthropic-\* header is sent/);
  assert.match(printed.stderr, /adaptive thinking at effort "medium" \("thinking" and "output_config\.effort" in the body\): fixed in the engine, and the owner's to change\./);
  assert.ok(printed.stderr.includes(`A paid run is refused, before anything is written into the ledger or sent, while any of these is set in its environment, whatever its value: ${MODEL_CLIENT_ENVIRONMENT.join(", ")}.`));
  const lines = printed.stdout.split("\n");
  assert.equal(lines.length, 11, printed.stdout);
  const [, body, , sha256, , repairTemplate, , repairSha256, , version, end] = lines;
  assert.equal(end, "");
  assert.equal(version, MODEL_API_VERSION);
  assert.equal(sha256Hex(body!), sha256);
  assert.equal(sha256Hex(repairTemplate!), repairSha256);
  assert.deepEqual([sha256, repairSha256], [run.modelInputSha256, run.modelRepairTemplateSha256]);
  // The whole request, minus nothing: the model, the most output, the system text, the user text, the reply's format, and that it streams.
  const sent = JSON.parse(body!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sent), ["model", "max_tokens", "system", "messages", "thinking", "output_config", "stream"]);
  assert.deepEqual([sent.model, sent.max_tokens, sent.system, sent.messages, sent.thinking, (sent.output_config as { effort: unknown }).effort, sent.stream], [MODEL, 8_000, MODEL_PROPOSER_INSTRUCTIONS, [{ role: "user", content: modelInputOf(input)!.text }], { type: "adaptive" }, "medium", true]);
  assert.ok(repairTemplate!.includes(JSON.stringify(JSON.stringify(NOT_KEPT_STANDS_FOR)).slice(1, -1)));

  // The approval request binds what is printed, and the setups by their own hash.
  const request = cli(...common, "--print-approval-request", ...budget);
  assert.equal(request.status, 0, request.stderr);
  const asked = JSON.parse(request.stdout) as Record<string, unknown>;
  assert.deepEqual([asked.version, asked.modelInputSha256, asked.modelRepairTemplateSha256, asked.setupsSha256], [2, sha256, repairSha256, setupsSha256([])]);
  const withSetups = JSON.parse(cli(...common, "--print-approval-request", ...budget, "--setups", setups).stdout) as Record<string, unknown>;
  assert.deepEqual(withSetups, { ...asked, setupsSha256: setupsSha256([SETUP]) });

  // Refused: with what drafts or approves, with a budget, without --proposer model, for a model the price list does not name, for a target elsewhere.
  const remote = path.join(directory, "remote.json");
  writeFileSync(remote, JSON.stringify(assembled("https://shop.example", inventory.pages)));
  const ONLY = /--print-model-input prints what the model would be sent, and does nothing else/;
  const refused: [string[], RegExp][] = [
    [[...common, "--print-model-input", "--paid-approval", criteria], ONLY],
    [[...common, "--print-model-input", "--out", path.join(directory, "set.json")], ONLY],
    [[...common, "--print-model-input", "--print-approval-request", ...budget], ONLY],
    [[...common, "--print-model-input", "--max-usd", "0.50"], ONLY],
    [["--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "rules", "--print-model-input"], /--print-model-input is taken only with --proposer model/],
    [[...common.map((one) => (one === MODEL ? "a-model" : one)), "--print-model-input"], /not in the engine's price list/],
    [[...common.map((one) => (one === taken ? remote : one)), "--print-model-input"], /not on this machine: .* what the model would be sent is not printed/],
  ];
  for (const [args, said] of refused) {
    const one = cli(...args);
    assert.equal(one.status, 2, args.join(" "));
    assert.match(one.stderr, said, args.join(" "));
    assert.equal(one.stdout, "", args.join(" "));
  }
  // Nothing was written by any of it, and the ledger is as it was.
  assert.deepEqual(readdirSync(directory).sort(), ["criteria.md", "inventory.json", "remote.json", "setups.json"]);
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);

  // Under the owner's approval of that request: the first attempt is overloaded, the second answers with a proposal
  // the engine does not keep, and the one repair with nothing.
  const api = await standIn((n) => (n === 1 ? 529 : n === 2 ? NOT_LISTED : NOTHING));
  try {
    const { file } = saved(directory, PaidApprovalFile.parse({ ...asked, approvedBy: "A. Owner", approvedOn: "2026-12-04" }));
    const opened = openPaidDrafting(file, paidRunOf(MODEL, input)!, KEY, { ledgerFile: ledgerIn(directory), askerFor: api.askerFor });
    assert.ok(!("problems" in opened), "problems" in opened ? opened.problems.join("; ") : "");
    const set = (await draftChecks(input, opened.proposer, { paidApproval: opened.approval })) as DraftSet;
    assert.equal(set.repairRounds, 1);
    assert.ok(opened.close().spentUsd > 0);
    assert.equal(api.received.length, 3);
    // Each request as it arrived: a POST to the messages path, with the headers the engine sends and the client's own
    // x-stainless-*, and no other (besides what the network's own fetch adds below the check: the host, the
    // connection, the length, and that any encoding, language and mode of fetching is taken).
    const FETCHS_OWN = new Set(["host", "connection", "content-length", "accept-encoding", "accept-language", "sec-fetch-mode"]);
    for (const one of api.headers) {
      // The client's own are exactly the nine it may send.
      assert.deepEqual(Object.keys(one).filter((name) => name.startsWith("x-stainless-")).sort(), ["x-stainless-arch", "x-stainless-helper-method", "x-stainless-lang", "x-stainless-os", "x-stainless-package-version", "x-stainless-retry-count", "x-stainless-runtime", "x-stainless-runtime-version", "x-stainless-timeout"]);
      const kept = Object.entries(one).filter(([name]) => !FETCHS_OWN.has(name) && !name.startsWith("x-stainless-"));
      assert.deepEqual(Object.fromEntries(kept), { ":method": "POST", ":path": "/v1/messages", accept: "application/json", "anthropic-version": MODEL_API_VERSION, authorization: "Bearer test-key-not-real", "content-type": "application/json", "user-agent": "Anthropic/JS 1.10.0" });
    }
    // Each attempt of the first ask is the printed bytes: their SHA-256 is the printed one.
    for (const attempt of api.received.slice(0, 2)) {
      assert.equal(createHash("sha256").update(attempt).digest("hex"), sha256);
      assert.equal(attempt.toString("utf8"), body);
    }
    // The repair is the printed one with "notKept" put in, the list the engine made of the first reply, and nothing else.
    const repair = JSON.parse(api.received[2]!.toString("utf8")) as { messages: { role: string; content: string }[] };
    const user = JSON.parse(repair.messages[0]!.content) as { notKept: { id: string; line: number }[] };
    assert.deepEqual(user.notKept.map((one) => [one.id, one.line]), [["blanket-points", 3]]);
    assert.equal(api.received[2]!.toString("utf8"), repairAskOf(MODEL, input, user.notKept)!.body);
    assert.equal(JSON.stringify({ ...repair, messages: [{ ...repair.messages[0], content: JSON.stringify({ ...user, notKept: NOT_KEPT_STANDS_FOR }) }] }), repairTemplate);
  } finally {
    api.close();
  }
}));

test("a change to the criteria text, the inventory, the setups, the model or the system text changes what is bound, and the run is refused before any request, any entry in the ledger or any charge", inDirectory(async (directory) => {
  const ledgerFile = ledgerIn(directory);
  const { file } = saved(directory, approval);
  const api = await standIn(() => NOTHING);
  try {
    const problemsOf = (of: PaidRun & PaidAsks, approvalFile = file) => {
      const opened = openPaidDrafting(approvalFile, of, KEY, { ledgerFile, askerFor: api.askerFor });
      return "problems" in opened ? opened.problems.map((problem) => problem.split(":")[0]) : [];
    };
    const text = SHOP.replace("129 points", "130 points");
    const byCriteria = paidRunOf(MODEL, { ...input, criteria: { ...input.criteria, sha256: sha256Hex(text), text } })!;
    const byInventory = paidRunOf(MODEL, { ...input, inventory: assembled(inventory.origin, inventory.pages.map((one) => ({ ...one, title: "Rewards and points" }))) })!;
    const bySetups = paidRunOf(MODEL, { ...input, fixtures: [SETUP] })!;
    const byModel = paidRunOf("claude-opus-5-5", input)!;
    for (const changed of [byCriteria, byInventory, byModel]) assert.ok(changed.modelInputSha256 !== run.modelInputSha256 && changed.modelRepairTemplateSha256 !== run.modelRepairTemplateSha256);
    // The setups are not sent: what is sent is the same, and the setups are bound by their own hash.
    assert.deepEqual([bySetups.modelInputSha256, bySetups.modelRepairTemplateSha256], [run.modelInputSha256, run.modelRepairTemplateSha256]);
    assert.notEqual(bySetups.setupsSha256, run.setupsSha256);
    assert.deepEqual(problemsOf(byCriteria), ["the criteria text is not the approved one", FIRST, REPAIR]);
    assert.deepEqual(problemsOf(byInventory), ["the inventory is not the approved one", FIRST, REPAIR]);
    assert.deepEqual(problemsOf(bySetups), ["the setups are not the approved ones"]);
    assert.deepEqual(problemsOf(byModel), ["the model is not the approved one", FIRST, REPAIR]);
    // An approval of the same run with another system text (an engine that asks otherwise) binds another hash: refused.
    const otherSystem = sha256Hex(askBody(MODEL, MODEL_PROPOSER_INSTRUCTIONS.replace("Never invent a value", "Invent no value"), modelInputOf(input)!.text));
    assert.notEqual(otherSystem, run.modelInputSha256);
    assert.deepEqual(problemsOf(run, saved(directory, { ...approval, modelInputSha256: otherSystem }, "other-system.json").file), [FIRST]);
    assert.deepEqual(problemsOf(run, saved(directory, { ...approval, modelRepairTemplateSha256: sha256Hex("another repair") }, "other-repair.json").file), [REPAIR]);
    // Not one asker made, not one request, nothing in the ledger.
    assert.deepEqual([api.askers, api.received.length, existsSync(ledgerFile)], [0, 0, false]);
    // The approved run itself is opened.
    const opened = openPaidDrafting(file, run, KEY, { ledgerFile, askerFor: api.askerFor });
    assert.ok(!("problems" in opened));
    opened.close();
  } finally {
    api.close();
  }
}));

test("drafting refuses a model proposer that holds its requests to other hashes than the approval's, and the proposer asks nothing that is not the ask it holds", async () => {
  const api = await standIn(() => NOT_LISTED);
  try {
    const budget = new Budget({ maxUsd: 0.5, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
    const asker = api.askerFor(MODEL, budget);
    for (const other of [{ ...approval, modelInputSha256: "0".repeat(64) }, { ...approval, modelRepairTemplateSha256: "0".repeat(64) }]) {
      assert.deepEqual(await draftChecks(input, new ModelProposer(asker, other), { paidApproval: approval }), { refused: "input-not-accepted", problems: ["not under the owner's approval: the model's requests are not held to the approved hashes (modelInputSha256, modelRepairTemplateSha256)"] });
    }
    // Held to other hashes, the proposer itself asks nothing: neither ask is the one it holds.
    await assert.rejects(new ModelProposer(asker, { ...approval, modelInputSha256: "0".repeat(64) }).propose(input), /the first ask is not the approved one, and was not asked/);
    await assert.rejects(new ModelProposer(asker, { ...approval, modelRepairTemplateSha256: "0".repeat(64) }).repair(input, [{ id: "blanket-points", line: 3, reasons: ["not listed"] }]), /the repair ask is not built as approved, and was not asked/);
    assert.deepEqual([api.received.length, asker.attempts, budget.costUsd()], [0, 0, 0]);
  } finally {
    api.close();
  }
});

test("a request leaves only as it was checked: a header put in by any route, or a body that is not the approved one, is refused before anything is sent, and nothing is charged", async () => {
  const api = await standIn(() => NOTHING);
  const first = firstAskOf(MODEL, input)!;
  const notKept = [{ id: "blanket-points", line: 3, reasons: ["the element it names is not listed"] }];
  const repair = repairAskOf(MODEL, input, notKept)!;
  const isNotSent = (reason: string) => (error: unknown) => error instanceof NotSent && error.message === reason;
  try {
    // Headers the client takes from the environment whatever it is given in code: not sent.
    const spent = new Budget({ maxUsd: 0.5, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
    const before = process.env.ANTHROPIC_CUSTOM_HEADERS;
    let injected: ApiAsker;
    try {
      process.env.ANTHROPIC_CUSTOM_HEADERS = "anthropic-beta: stand-in\nanthropic-workspace-id: stand-in";
      injected = api.askerFor(MODEL, spent);
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_CUSTOM_HEADERS;
      else process.env.ANTHROPIC_CUSTOM_HEADERS = before;
    }
    await assert.rejects(injected.ask(first.system, first.user, { firstAskSha256: first.sha256 }), isNotSent(NOT_SENT.header));
    assert.deepEqual([api.received.length, injected.attempts, spent.costUsd(), injected.notSent], [0, 0, 0, [NOT_SENT.header]]);

    // A body that is not the one the hash was taken of (as if it were changed after): not sent, the repair's alike.
    const asker = api.askerFor(MODEL, spent);
    await assert.rejects(asker.ask(first.system, `${first.user} `, { firstAskSha256: first.sha256 }), isNotSent(NOT_SENT.body));
    await assert.rejects(asker.ask(first.system, first.user, { firstAskSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    await assert.rejects(asker.ask(repair.system, repair.user.replace('"criteriaLines"', '"criteria"'), { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    // Its one free part is a list of what was not kept, as approved: anything else in its place is not sent.
    const elsewhere = repairAskOf(MODEL, input, [{ id: "blanket-points", line: 3, reasons: ["x"], path: "/rewards" }])!;
    await assert.rejects(asker.ask(elsewhere.system, elsewhere.user, { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    const words = repairAskOf(MODEL, input, "any words at all")!;
    await assert.rejects(asker.ask(words.system, words.user, { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    assert.deepEqual([api.received.length, asker.attempts, spent.costUsd()], [0, 0, 0]);

    // The approved bodies are sent as they are, byte for byte.
    await asker.ask(first.system, first.user, { firstAskSha256: first.sha256 });
    await asker.ask(repair.system, repair.user, { repairTemplateSha256: run.modelRepairTemplateSha256 });
    assert.deepEqual(api.received.map((one) => one.toString("utf8")), [first.body, repair.body]);
    assert.equal(asker.attempts, 2);
  } finally {
    api.close();
  }
});

test("what may be sent, request by request: the one address, a POST, the headers the engine sends with their one value each, and the approved body", () => {
  const first = firstAskOf(MODEL, input)!;
  const heldTo = { firstAskSha256: first.sha256 };
  const headers = () => new Headers({ "content-type": "application/json", accept: "application/json", authorization: "Bearer test-key-not-real", "anthropic-version": MODEL_API_VERSION, "user-agent": "Anthropic/JS 1.10.0", "x-stainless-lang": "js", "x-stainless-retry-count": "0" });
  const request = (change: Record<string, unknown> = {}) => ({ method: "POST", headers: headers(), body: first.body, signal: new AbortController().signal, ...change });
  const withHeader = (name: string, value: string) => {
    const one = headers();
    one.set(name, value);
    return request({ headers: one });
  };
  const without = (name: string) => {
    const one = headers();
    one.delete(name);
    return request({ headers: one });
  };
  const sent = checkedRequest(MODEL_API_URL, request(), "test-key-not-real", heldTo);
  assert.ok(!("notSent" in sent));
  assert.deepEqual([sent.url, sent.init.method, sent.init.body, [...(sent.init.headers as Headers).keys()].length], [MODEL_API_URL, "POST", first.body, 7]);
  const refused: [unknown, unknown, string][] = [
    [`${MODEL_API_URL}?beta=true`, request(), NOT_SENT.address],
    ["http://api.anthropic.com/v1/messages", request(), NOT_SENT.address],
    ["https://api.anthropic.com/v1/messages/count_tokens", request(), NOT_SENT.address],
    ["https://api.anthropic.com.example/v1/messages", request(), NOT_SENT.address],
    [new URL(MODEL_API_URL), request(), NOT_SENT.address],
    [MODEL_API_URL, request({ method: "PUT" }), NOT_SENT.address],
    [MODEL_API_URL, request({ dispatcher: {} }), NOT_SENT.connection],
    [MODEL_API_URL, withHeader("anthropic-beta", "stand-in"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("anthropic-workspace-id", "stand-in"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("anthropic-anything", "stand-in"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-api-key", "test-key-not-real"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("traceparent", "00-0-0-01"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("anthropic-version", "2023-06-01"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("authorization", "Bearer another-key"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("user-agent", "another client"), NOT_SENT.header],
    [MODEL_API_URL, without("anthropic-version"), NOT_SENT.header],
    [MODEL_API_URL, request({ body: `${first.body} ` }), NOT_SENT.body],
    [MODEL_API_URL, request({ body: new TextEncoder().encode(first.body) }), NOT_SENT.body],
    // The client's own headers by their names only, each with what its value may be.
    [MODEL_API_URL, withHeader("x-stainless-helper", "stand-in"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-anything", "stand-in"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-lang", "python"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-package-version", "1.11.0"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-helper-method", "create"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-retry-count", "1"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-timeout", "six hundred"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-os", "Linux; more"), NOT_SENT.header],
    [MODEL_API_URL, withHeader("x-stainless-runtime-version", "v".repeat(65)), NOT_SENT.header],
  ];
  for (const [url, init, reason] of refused) assert.deepEqual(checkedRequest(url, init, "test-key-not-real", heldTo), { notSent: reason }, `${String(url)} ${reason}`);
  // Each of the nine, with a value it may have, is sent.
  const nine = headers();
  for (const [name, value] of [["x-stainless-package-version", "1.10.0"], ["x-stainless-helper-method", "stream"], ["x-stainless-timeout", "600"], ["x-stainless-os", "MacOS"], ["x-stainless-arch", "arm64"], ["x-stainless-runtime", "node"], ["x-stainless-runtime-version", "v22.23.5"]] as const) nine.set(name, value);
  const all = checkedRequest(MODEL_API_URL, request({ headers: nine }), "test-key-not-real", heldTo);
  assert.ok(!("notSent" in all) && [...(all.init.headers as Headers).keys()].length === 14);
  // Each platform the pinned client can name (its detect-platform), as it names it.
  for (const [os, arch] of [["Windows", "x64"], ["Windows", "other:ia32"], ["Linux", "arm"], ["FreeBSD", "x32"], ["Other:sunos", "other:s390x"]]) {
    const on = new Headers(nine);
    on.set("x-stainless-os", os!);
    on.set("x-stainless-arch", arch!);
    assert.ok(!("notSent" in checkedRequest(MODEL_API_URL, request({ headers: on }), "test-key-not-real", heldTo)), `${os} ${arch}`);
  }
});

test("what Node itself could read to send a request through a proxy, or to a server whose certificate it did not verify, refuses a paid run, by name and never by value; the machine's trusted authorities do not", inDirectory(async (directory) => {
  const ledgerFile = ledgerIn(directory);
  const { file } = saved(directory, approval);
  const api = await standIn(() => NOTHING);
  const VALUE = "a-value-never-printed";
  const ends = "set, which Node could read to send a request through a proxy, to a server whose certificate it did not verify, or with the keys of its connection written to a file: no paid run is made while";
  try {
    assert.deepEqual([...NODE_NETWORK_ENVIRONMENT], ["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_USE_ENV_PROXY"]);
    const refusedFor = (environment: Record<string, string>, execArgv: string[] = [], argv: string[] = []) => {
      const opened = openPaidDrafting(file, run, { ...KEY, ...environment }, { ledgerFile, askerFor: api.askerFor, execArgv, argv });
      assert.ok("problems" in opened);
      assert.ok(opened.problems.every((problem) => !problem.includes(VALUE)));
      return opened.problems;
    };
    for (const name of NODE_NETWORK_ENVIRONMENT) for (const value of [VALUE, "", "1"]) assert.deepEqual(refusedFor({ [name]: value }), [`${name} is ${ends} it is set, whatever its value (not printed)`]);
    // Every spelling Node reads as the option: "_" for "-", quotes anywhere in it, a value after "=".
    for (const options of ["--use-env-proxy", `--max-old-space-size=4096 --use-env-proxy --title=${VALUE}`, '"--use-env-proxy"', "--use-env-proxy=1", "--use_env_proxy", '--use-env-"proxy"', '"--use-env"-proxy', "--use_env-proxy"]) assert.deepEqual(refusedFor({ NODE_OPTIONS: options }), [`--use-env-proxy in NODE_OPTIONS is ${ends} it is set, whatever its value (not printed)`], options);
    for (const options of ["--tls-keylog=/tmp/keys", "--tls_keylog /tmp/keys", '"--tls-keylog=/a b/keys"']) assert.deepEqual(refusedFor({ NODE_OPTIONS: options }), [`--tls-keylog in NODE_OPTIONS is ${ends} it is set, whatever its value (not printed)`], options);
    for (const started of [["--import", "tsx", "--use-env-proxy"], ["--use_env_proxy"]]) assert.deepEqual(refusedFor({}, started), [`--use-env-proxy among the options Node was started with is ${ends} it is set, whatever its value (not printed)`]);
    assert.deepEqual(refusedFor({}, ["--tls-keylog=/tmp/keys"]), [`--tls-keylog among the options Node was started with is ${ends} it is set, whatever its value (not printed)`]);
    // A configuration file of Node's can set either without its being among the options.
    for (const started of [["--experimental-default-config-file"], ["--experimental-config-file=node.config.json"], ["--experimental_config_file", "node.config.json"], ["--experimental-default-config-file-x"]]) assert.equal(refusedFor({}, started).length, 1, started.join(" "));
    // Node's reader of such a file finds the option among all of the process's arguments, after the script too, by the start of its name.
    const script = ["/usr/bin/node", "/a/cli.ts", "draft-checks", "--proposer", "model"];
    for (const [option, after] of [["--experimental-config-file", ["--", "--experimental-config-file=k.json"]], ["--experimental-config-file", ["--experimental-config-file", "k.json"]], ["--experimental-default-config-file", ["--", "--experimental-default-config-file"]], ["--experimental-default-config-file", ["--experimental-default-config-file-anything"]]] as const) {
      assert.deepEqual(refusedFor({}, [], [...script, ...after]), [`${option} among the process's arguments is ${ends} it is set, whatever its value (not printed)`], after.join(" "));
    }
    // Node's reader of an environment file finds it among the arguments after the script too, and applies its NODE_OPTIONS without their showing in the environment.
    for (const after of [["--env-file=evil.env"], ["--env-file", "evil.env"], ["--env-file-if-exists=evil.env"], ["--", "--env-file=evil.env"]]) {
      assert.deepEqual(refusedFor({}, [], [...script, ...after]), [`--env-file among the process's arguments is ${ends} it is set, whatever its value (not printed)`], after.join(" "));
    }
    assert.deepEqual(NODE_NETWORK_OPTIONS, ["--use-env-proxy", "--tls-keylog", "--experimental-config-file", "--experimental-default-config-file"]);
    assert.deepEqual(refusedFor({ NODE_USE_ENV_PROXY: "1", NODE_OPTIONS: "--use-env-proxy" }).map((problem) => problem.split(" set, which")[0]), ["NODE_USE_ENV_PROXY, --use-env-proxy in NODE_OPTIONS are"]);
    // Not refused: which authorities the machine trusts, a proxy Node's fetch does not use, another option alike in name.
    for (const [index, environment] of [{ NODE_EXTRA_CA_CERTS: "/a/ca.pem" }, { NODE_OPTIONS: "--use-openssl-ca --max-old-space-size=4096" }, { NODE_OPTIONS: "--use-system-ca --no-use-env-proxy" }, { NODE_OPTIONS: '--title="--use-env-proxy"' }, { HTTPS_PROXY: "http://127.0.0.1:9" }].entries()) {
      const opened = openPaidDrafting(file, run, { ...KEY, ...environment }, { ledgerFile: ledgerIn(path.join(directory, `elsewhere-${index}`)), askerFor: api.askerFor, execArgv: ["--use-openssl-ca"], argv: ["/usr/bin/node", "/a/cli.ts", "draft-checks", "--proposer", "model", "--config", "a-config-file.json"] });
      assert.ok(!("problems" in opened), JSON.stringify(environment));
      opened.close();
    }
    // Not one request for any of them.
    assert.equal(api.received.length, 0);
    assert.equal(existsSync(ledgerFile), false);
  } finally {
    api.close();
  }
}));

test("through the network's own fetch, a request is sent only by its plain agent: never while a proxy or another dispatcher is set for the process, and then nothing is sent or charged", async () => {
  const key = Symbol.for("undici.globalDispatcher.1");
  const held = (globalThis as Record<symbol, unknown>)[key];
  class EnvHttpProxyAgent {}
  class Agent {}
  try {
    for (const dispatcher of [new EnvHttpProxyAgent(), { dispatch: () => true }, Object.create(null)]) {
      (globalThis as Record<symbol, unknown>)[key] = dispatcher;
      assert.equal(plainDispatcher(), false);
      const budget = new Budget({ maxUsd: 0.5, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
      // No transport given: the network's own fetch, which is never reached.
      const asker = new ApiAsker(MODEL, budget, { apiKey: "test-key-not-real", deadlineMs: 10_000 });
      const first = firstAskOf(MODEL, input)!;
      await assert.rejects(asker.ask(MODEL_PROPOSER_INSTRUCTIONS, first.user, { firstAskSha256: first.sha256 }));
      assert.deepEqual([asker.attempts, budget.costUsd(), asker.notSent], [0, 0, [NOT_SENT.dispatcher]]);
    }
    for (const dispatcher of [undefined, new Agent()]) {
      (globalThis as Record<symbol, unknown>)[key] = dispatcher;
      assert.equal(plainDispatcher(), true);
    }
  } finally {
    (globalThis as Record<symbol, unknown>)[key] = held;
  }
});

test("anything in the environment the model client could read to send a request elsewhere, otherwise or with more refuses a paid run, by name and never by value, before any request or entry in the ledger", inDirectory(async (directory) => {
  const ledgerFile = ledgerIn(directory);
  const { file } = saved(directory, approval);
  const api = await standIn(() => NOTHING);
  const VALUE = "a-value-never-printed";
  try {
    for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_IDENTITY_TOKEN_FILE", "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_OPEN_TELEMETRY_PROPAGATION"]) assert.ok(MODEL_CLIENT_ENVIRONMENT.includes(name), name);
    for (const name of MODEL_CLIENT_ENVIRONMENT) {
      for (const value of [VALUE, ""]) {
        const opened = openPaidDrafting(file, run, { ...KEY, [name]: value }, { ledgerFile, askerFor: api.askerFor });
        assert.ok("problems" in opened && opened.problems.length === 1, name);
        assert.ok(opened.problems[0]!.startsWith(`${name} is set in the environment, which the model client could read to change where a request goes, how it is authenticated or what it carries: no paid run is made while it is set`), opened.problems[0]);
        assert.ok(!opened.problems[0]!.includes(VALUE));
      }
    }
    const two = openPaidDrafting(file, run, { ...KEY, ANTHROPIC_BASE_URL: VALUE, ANTHROPIC_CUSTOM_HEADERS: VALUE }, { ledgerFile, askerFor: api.askerFor });
    assert.deepEqual("problems" in two && two.problems.map((problem) => problem.split(" set in")[0]), ["ANTHROPIC_BASE_URL, ANTHROPIC_CUSTOM_HEADERS are"]);
    // Not one asker made, not one request, nothing in the ledger.
    assert.deepEqual([api.askers, api.received.length, existsSync(ledgerFile)], [0, 0, false]);
  } finally {
    api.close();
  }
  // And at the command, which names it and not its value.
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  writeFileSync(path.join(directory, "criteria.md"), SHOP);
  writeFileSync(path.join(directory, "inventory.json"), JSON.stringify(inventory));
  const one = cliWith({ ANTHROPIC_CUSTOM_HEADERS: `anthropic-beta: ${VALUE}` }, "--criteria", path.join(directory, "criteria.md"), "--revision", "revision-1", "--inventory", path.join(directory, "inventory.json"), "--proposer", "model", "--model", MODEL, "--paid-approval", file, "--out", path.join(directory, "set.json"));
  assert.equal(one.status, 2);
  assert.match(one.stderr, /No model was asked\. The run is not under the owner's approval:\n(.*\n)*\s+- ANTHROPIC_CUSTOM_HEADERS is set in the environment/);
  assert.ok(!`${one.stdout}${one.stderr}`.includes(VALUE));
  assert.ok(!existsSync(path.join(directory, "set.json")));
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
}));

test("what a paid run is refused for is every variable the installed model client reads, but those that cannot steer a request", () => {
  const client = path.dirname(createRequire(import.meta.url).resolve("@anthropic-ai/sdk"));
  const read = new Set<string>();
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const at = path.join(directory, name);
      if (statSync(at).isDirectory()) walk(at);
      else if (name.endsWith(".mjs")) for (const [, byReadEnv, byProcess] of readFileSync(at, "utf8").matchAll(/readEnv\(['"]([A-Z0-9_]+)['"]\)|process\.env\[['"]([A-Z0-9_]+)['"]\]/g)) read.add((byReadEnv ?? byProcess)!);
    }
  };
  walk(client);
  assert.ok(read.size > 20);
  const cannotSteer = new Set([
    // The key: read by the paid run alone, and handed to the client in code.
    "ANTHROPIC_API_KEY",
    // Its logging, set to "off" in code; a key it would check webhooks with, which it is not asked to.
    "ANTHROPIC_LOG",
    "ANTHROPIC_WEBHOOK_SIGNING_KEY",
    // Read only by the client's worker for hosted environments, which nothing here runs.
    "ANTHROPIC_WORK_ID",
    "ANTHROPIC_WORK_SECRET",
    "ANTHROPIC_ENVIRONMENT_ID",
    "ANTHROPIC_ENVIRONMENT_KEY",
    "ANTHROPIC_SESSION_ID",
    // Read only to find a configuration directory, by the credential lookup a key given in code skips; and the
    // search path of the client's own tools for agents.
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "XDG_CONFIG_HOME",
    "PATH",
  ]);
  assert.deepEqual([...read].filter((name) => !cannotSteer.has(name) && !MODEL_CLIENT_ENVIRONMENT.includes(name)).sort(), []);
  assert.deepEqual(MODEL_CLIENT_ENVIRONMENT.filter((name) => !read.has(name)), []);
});

test("an input drafting would refuse gets no request, nothing of what the model would be sent, and no paid run: before anything is printed or written into the ledger", inDirectory((directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const long = path.join(directory, "long.md");
  writeFileSync(long, Array.from({ length: 401 }, (_, index) => `Line ${index + 1} states 7.`).join("\n"));
  const taken = path.join(directory, "inventory.json");
  writeFileSync(taken, JSON.stringify(inventory));
  const twice = path.join(directory, "setups.json");
  writeFileSync(twice, JSON.stringify([SETUP, SETUP]));
  const { file } = saved(directory, approval);
  const out = path.join(directory, "set.json");
  const of = (criteriaFile: string, revision: string, ...more: string[]) => ["--criteria", criteriaFile, "--revision", revision, "--inventory", taken, "--proposer", "model", "--model", MODEL, ...more];
  const inputs: [string[], RegExp][] = [
    [of(criteria, "not a revision!"), /criteria\.revisionId: not what is asked for there/],
    [of(long, "revision-1"), /the criteria text holds more lines with text than drafts are made for \(400\)/],
    [of(criteria, "revision-1", "--setups", twice), /two setups have the same name/],
  ];
  const ways: [string[], RegExp][] = [
    [["--print-model-input"], /^Nothing was printed and no model was asked:\n/],
    [["--print-approval-request", "--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "1.00"], /^Nothing was printed and no model was asked:\n/],
    [["--paid-approval", file, "--out", out], /^Nothing was drafted and no model was asked:\n/],
  ];
  for (const [args, problem] of inputs) {
    for (const [way, said] of ways) {
      const one = cli(...args, ...way);
      assert.equal(one.status, 2, [...args, ...way].join(" "));
      assert.match(one.stderr, said, one.stderr);
      assert.match(one.stderr, problem, one.stderr);
      assert.doesNotMatch(one.stderr, /under the owner's approval/);
      assert.equal(one.stdout, "");
    }
  }
  assert.deepEqual(readdirSync(directory).sort(), ["approval.json", "criteria.md", "inventory.json", "long.md", "setups.json"]);
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
}));
test("an approval of the earlier version, which does not bind what the model is sent, is refused with what to do instead, before anything is asked or written", inDirectory(async (directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const ledgerFile = ledgerIn(directory);
  // As version 1 was written: no setups, and nothing of what the model is sent.
  const { setupsSha256: _setups, modelInputSha256: _input, modelRepairTemplateSha256: _repair, ...rest } = approval;
  const earlier = { ...rest, version: 1, statement: "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory and budget." };
  const { modelInputSha256: _only, ...withoutInput } = approval;
  const api = await standIn(() => NOTHING);
  try {
    for (const [name, value] of [["earlier.json", earlier], ["earlier-with-fields.json", { ...approval, version: 1 }], ["without-input.json", withoutInput]] as const) {
      assert.deepEqual(openPaidDrafting(saved(directory, value, name).file, run, KEY, { ledgerFile, askerFor: api.askerFor }), { problems: [EARLIER_APPROVAL] }, name);
    }
    // A file of this version, and of this very run, with the earlier wording of the owner's statement: refused, and said why.
    assert.deepEqual(openPaidDrafting(saved(directory, { ...approval, statement: earlier.statement }, "earlier-words.json").file, run, KEY, { ledgerFile, askerFor: api.askerFor }), { problems: [OTHER_STATEMENT] });
    assert.match(OTHER_STATEMENT, /print a new request with --print-approval-request/);
    assert.match(EARLIER_APPROVAL, /print a new request with --print-approval-request/);
    assert.deepEqual([api.askers, api.received.length, existsSync(ledgerFile)], [0, 0, false]);
    // Handed to drafting as it is, it is not read as an approval.
    assert.deepEqual(await draftChecks(input, new ModelProposer(api.askerFor(MODEL, new Budget({ maxUsd: 0.5, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES)), approval), { paidApproval: earlier as never }), { refused: "input-not-accepted", problems: ["the owner's approval, or the proposer it is for, cannot be read"] });
    assert.equal(api.received.length, 0);
  } finally {
    api.close();
  }
  // And at the command, which says what to do.
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const taken = path.join(directory, "inventory.json");
  writeFileSync(taken, JSON.stringify(inventory));
  const out = path.join(directory, "set.json");
  const one = cli("--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "model", "--model", MODEL, "--paid-approval", path.join(directory, "earlier.json"), "--out", out);
  assert.equal(one.status, 2);
  assert.match(one.stderr, /No model was asked\. The run is not under the owner's approval:\n\s+- the approval is of an earlier version, which does not bind what the model is sent \(it has no modelInputSha256\), so it is refused: print a new request with --print-approval-request/);
  assert.ok(!existsSync(out));
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
}));
