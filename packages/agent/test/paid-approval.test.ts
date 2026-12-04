// The owner's approval of paid drafting, and the ledger that holds every run to it. Nothing here asks a model: the
// asker is a stand-in, and the command is only ever run where it refuses, or prints a request, before any call.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { ApiAsker, modelInputOf, ModelProposer, type Asker } from "../src/draft/model-proposer.ts";
import { approvalProblems, approvalRequest, isLocalOrigin, OWNER_STATEMENT, PaidApprovalFile, type PaidApproval, type PaidRun } from "../src/draft/paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun } from "../src/draft/paid-ledger.ts";
import { openPaidDrafting } from "../src/draft/paid-run.ts";
import { draftChecks, RulesProposer, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, INVENTORY_LIMITS, type InventoryElement } from "../src/remote/inventory.ts";
import { sha256Hex } from "../src/remote/request.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "..", "src");

const SHOP = "A first paid order earns a welcome bonus of 100 points.\n\nAn order of the Wool Throw Blanket alone earns 129 points.\n";
const el = (value: string, nearbyText: string): InventoryElement => ({ locator: { by: "testid", value }, kind: "number", nearbyText, secretField: false });
const inventory = assembled("http://localhost:3101", [{ path: "/rewards", title: "Rewards", elements: [el("welcome-bonus", "Welcome bonus on a first paid order: points"), el("points-wool-throw-blanket", "Wool Throw Blanket Points for this item alone")], truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false }]);
const input: DraftInput = { criteria: { revisionId: "revision-1", sha256: sha256Hex(SHOP), text: SHOP }, inventory, fixtures: [], maxProposals: 10 };
const run: PaidRun = { model: "claude-sonnet-5-5", target: "http://localhost:3101", criteriaSha256: sha256Hex(SHOP), inventorySha256: inventory.sha256 };
// As the owner would complete the request: their name and the date in place of the two placeholders.
const approval: PaidApproval = PaidApprovalFile.parse({ ...approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }), approvedBy: "A. Owner", approvedOn: "2026-12-03" });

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
  assert.deepEqual(problemsOf({ maxUsdPerRun: 1.01, maxUsdTotal: 2 }), ["the most per run is above the owner's standing limit of $1"]);
  assert.deepEqual(problemsOf({ maxUsdTotal: 2.5 }), ["the most in all is above the owner's standing limit of $2"]);
  assert.deepEqual(problemsOf({ maxRuns: 3 }), ["the most runs is above the owner's standing limit of 2"]);
  assert.deepEqual(problemsOf({ maxUsdPerRun: 0.9, maxUsdTotal: 0.5 }), ["the most per run is above the most in all"]);
  // The engine's own request is not an approval: the owner writes the name and the date.
  assert.equal(PaidApprovalFile.safeParse(approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 })).success, false);
  assert.deepEqual(problemsOf({ approvedBy: "<the owner's name, written by the owner>" }), ["the approval is the engine's request, not completed by the owner"]);
  // The owner's words are the file's, as they are; nothing else may be added to it.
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
  const open = (approvalFile: string, of: PaidRun, environment: NodeJS.ProcessEnv) => openPaidDrafting(approvalFile, of, environment, { ledgerFile });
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
    const opened = openPaidDrafting(file, run, { ANTHROPIC_API_KEY: "test-key-not-real" }, { ledgerFile, askerFor: (model, budget) => new ApiAsker(model, budget, { client: { baseURL: url, apiKey: "test-key-not-real" }, deadlineMs: 5_000 }) });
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
  const elsewhere = await draftChecks(input, new ModelProposer(asker), { paidApproval: { ...approval, inventorySha256: "0".repeat(64) } });
  assert.deepEqual(elsewhere, { refused: "input-not-accepted", problems: ["not under the owner's approval: the inventory is not the approved one"] });
  const otherModel = await draftChecks(input, new ModelProposer({ ...asker, model: "claude-opus-5-5" }), { paidApproval: approval });
  assert.deepEqual(otherModel, { refused: "input-not-accepted", problems: ["not under the owner's approval: the model is not the approved one"] });
  assert.equal(asked, 0);
  // An approval is no reason to hand it to a proposer that costs nothing.
  assert.deepEqual(await draftChecks(input, new RulesProposer(), { paidApproval: approval }), { refused: "input-not-accepted", problems: ["an approval of paid drafting is given for a proposer that costs nothing"] });

  const set = (await draftChecks(input, new ModelProposer(asker), { paidApproval: approval })) as DraftSet;
  assert.ok(!("refused" in set));
  assert.equal(asked, 1);
  assert.deepEqual(set.proposer, { kind: "model", label: set.proposer.label, paid: true });
  assert.deepEqual(set.notProposed.map((one) => one.line), [1, 3]);
});

// ---- the command ----------------------------------------------------------------------

// With no key, and a HOME of its own (which does not move the ledger: the ledger of this account must be as it was).
let home = "";
const realLedger = () => (existsSync(defaultLedgerFile()) ? readFileSync(defaultLedgerFile(), "utf8") : null);
const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(SRC, "cli.ts"), "draft-checks", ...args], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env: { ...process.env, HOME: home, ANTHROPIC_API_KEY: "" } });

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
    [[...common, "--max-usd", "0.5", "--max-runs", "2", "--max-usd-total", "1", "--out", path.join(directory, "x.json")], /drafts nothing: --out/],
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

test("of an inventory taken after an approved journey, the request binds the hash, which covers the journey; whether it may be sent at all is said to be the owner's open decision, and is not made here", inDirectory((directory) => {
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
  assert.deepEqual(JSON.parse(printed.stdout), approvalRequest({ ...run, inventorySha256: after.sha256 }, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }));
  assert.match(printed.stderr, /Nothing was asked and nothing was written/);
  assert.match(printed.stderr, /Values of the check's fixture answer and texts it typed were filtered out of it, as far as a filter of known values can: .* other words of the synthetic fixture account's own details .* What the file may be used for beyond this machine, sending it to a paid model among them, is an open decision of the owner's \(D1\)\./);
  // Of any other inventory, nothing is said of it.
  const plain = printedFor(inventory);
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stderr, /D1|journey/);
  assert.deepEqual(readdirSync(directory).sort(), ["criteria.md", "inventory.json"]);
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
  // And what a model would be handed is the same for both: neither the run nor the check is in it.
  assert.equal(modelInputOf({ ...input, inventory: after })!.text, modelInputOf(input)!.text);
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
