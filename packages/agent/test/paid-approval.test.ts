// The owner's approval of paid drafting, and the ledger that holds every run to it. Nothing here asks a model: the
// asker is a stand-in, and the command is only ever run where it refuses, or prints a request, before any call.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ModelProposer, type Asker } from "../src/draft/model-proposer.ts";
import { approvalProblems, approvalRequest, isLocalOrigin, OWNER_STATEMENT, PaidApprovalFile, type PaidApproval, type PaidRun } from "../src/draft/paid-approval.ts";
import { ledgerFileOf, ledgerOf, startPaidRun } from "../src/draft/paid-ledger.ts";
import { openPaidDrafting } from "../src/draft/paid-run.ts";
import { draftChecks, RulesProposer, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, type InventoryElement } from "../src/remote/inventory.ts";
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

test("the ledger counts each run at its whole limit before it is asked, then at what it spent; two runs and $1 in all, then no more", inDirectory((directory) => {
  const { file, sha256 } = saved(directory, approval);
  const first = startPaidRun(file, sha256, approval);
  assert.ok(!("problem" in first));
  assert.deepEqual(ledgerOf(file, sha256), { spentUsd: 0.5, runs: 1 });
  first.finish(0.2134, true);
  assert.deepEqual(ledgerOf(file, sha256), { spentUsd: 0.2134, runs: 1 });
  // A run cut off before it finishes stays counted at its whole limit.
  const second = startPaidRun(file, sha256, approval);
  assert.ok(!("problem" in second));
  assert.deepEqual(ledgerOf(file, sha256), { spentUsd: 0.7134, runs: 2 });
  assert.deepEqual(startPaidRun(file, sha256, approval), { problem: "the approved 2 runs have been made" });
  const kept = JSON.parse(readFileSync(ledgerFileOf(file), "utf8")) as { runs: { finished: boolean }[] };
  assert.deepEqual(kept.runs.map((one) => one.finished), [true, false]);
}));

test("the total holds across runs: a run is not started when its whole limit would go past what is left", inDirectory((directory) => {
  const wide: PaidApproval = { ...approval, maxUsdPerRun: 0.75 };
  const { file, sha256 } = saved(directory, wide);
  const first = startPaidRun(file, sha256, wide);
  assert.ok(!("problem" in first));
  first.finish(0.3, true);
  assert.deepEqual(startPaidRun(file, sha256, wide), { problem: "$0.3000 has been spent of $1, and one more run may spend up to $0.75" });
}));

test("a run in which the model was never asked is not counted; one that was asked is, even at nothing", inDirectory((directory) => {
  const { file, sha256 } = saved(directory, approval);
  const refused = startPaidRun(file, sha256, approval);
  assert.ok(!("problem" in refused));
  refused.finish(0, false);
  assert.deepEqual(ledgerOf(file, sha256), { spentUsd: 0, runs: 0 });
  const asked = startPaidRun(file, sha256, approval);
  assert.ok(!("problem" in asked));
  asked.finish(0, true);
  assert.deepEqual(ledgerOf(file, sha256), { spentUsd: 0, runs: 1 });
}));

test("a ledger that cannot be read, or that is of another approval file, refuses every run and is never started again", inDirectory((directory) => {
  const { file, sha256 } = saved(directory, approval);
  writeFileSync(ledgerFileOf(file), "{");
  assert.deepEqual(startPaidRun(file, sha256, approval), { problem: "the ledger of this approval cannot be read, so no run is started under it" });
  writeFileSync(ledgerFileOf(file), JSON.stringify({ kind: "releaseproof-paid-drafting-ledger", approvalSha256: "0".repeat(64), runs: [] }));
  assert.deepEqual(startPaidRun(file, sha256, approval), { problem: "the ledger is of another approval file (the file was changed after a run): no run is started under it" });
  assert.equal(readFileSync(ledgerFileOf(file), "utf8").includes("0".repeat(64)), true);
}));

// ---- opening a paid run ---------------------------------------------------------------

test("a paid run is opened only with the owner's completed approval of this run and a key, and nothing is written before that", inDirectory((directory) => {
  const key = { ANTHROPIC_API_KEY: "test-key-not-real" };
  const { file } = saved(directory, approval);
  const problemsOf = (opened: ReturnType<typeof openPaidDrafting>) => ("problems" in opened ? opened.problems : []);
  assert.deepEqual(problemsOf(openPaidDrafting(file, run, {})), ["there is no ANTHROPIC_API_KEY in the environment"]);
  assert.deepEqual(problemsOf(openPaidDrafting(file, { ...run, inventorySha256: "0".repeat(64) }, key)), ["the inventory is not the approved one"]);
  assert.deepEqual(problemsOf(openPaidDrafting(saved(directory, approvalRequest(run, { maxUsdPerRun: 0.5, maxRuns: 2, maxUsdTotal: 1 }), "request.json").file, run, key)), ["the approval is the engine's request, not completed by the owner"]);
  assert.deepEqual(problemsOf(openPaidDrafting(saved(directory, { ...approval, note: "x" }, "odd.json").file, run, key)), ["the approval file is not an approval of paid drafting as the owner writes one (see --print-approval-request)"]);
  assert.deepEqual(problemsOf(openPaidDrafting(path.join(directory, "none.json"), run, key)), ["the approval file could not be read: it is not a file that is there, or it is too large"]);
  // Not one ledger was written by any of these.
  assert.deepEqual(readdirSync(directory).filter((name) => name.endsWith(".ledger.json")), []);

  const opened = openPaidDrafting(file, run, key);
  assert.ok(!("problems" in opened));
  assert.equal(opened.proposer.model, "claude-sonnet-5-5");
  assert.equal(opened.budget.limits.maxUsd, 0.5);
  assert.equal(JSON.parse(readFileSync(ledgerFileOf(file), "utf8")).runs.length, 1);
  // Closed without asking: nothing was spent, and the run is not counted.
  assert.deepEqual(opened.close(), { spentUsd: 0, ledgerSpentUsd: 0, ledgerRuns: 0 });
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

const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(SRC, "cli.ts"), "draft-checks", ...args], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env: { ...process.env, ANTHROPIC_API_KEY: "" } });

test("the command prints the request for the owner to decide on, asks nothing and writes nothing", inDirectory((directory) => {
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

  const refused: [string[], RegExp][] = [
    [[...common], /needs the budget asked for/],
    [[...common, "--max-usd", "1.50", "--max-runs", "2", "--max-usd-total", "2"], /not one to ask for/],
    [[...common, "--max-usd", "0.50", "--max-runs", "3", "--max-usd-total", "1"], /not one to ask for/],
    [[...common, "--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "2.50"], /not one to ask for/],
    [[...common, "--max-usd", "0.123", "--max-runs", "2", "--max-usd-total", "1"], /needs the budget asked for/],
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

test("the command refuses a paid run without a key, before any ledger is written or anything is asked", inDirectory((directory) => {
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
  assert.ok(!existsSync(ledgerFileOf(file)));
}));
