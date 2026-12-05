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
import net from "node:net";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import tls from "node:tls";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import { ApiAsker, askBody, firstAskOf, KEY_STANDS_FOR, MODEL_API_URL, MODEL_API_VERSION, MODEL_CLIENT_ENVIRONMENT, MODEL_PROPOSER_INSTRUCTIONS, MODEL_PROPOSER_REPAIR_INSTRUCTIONS, MODEL_PROPOSER_STRICT_INSTRUCTIONS, MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS, modelInputOf, ModelProposer, NOT_KEPT_STANDS_FOR, NOT_SENT, NotSent, repairAskOf, requestOf, type Asker, type Transport } from "../src/draft/model-proposer.ts";
import { BODY_LIMIT_BYTES, checkRequest, requestFingerprint, requestText } from "../src/draft/paid-request/rules.mjs";
import { connectToApi, REFUSED, serve, startedAsSender } from "../src/draft/paid-request/sender.mjs";
import { ENDED_BEFORE_SENDING, isolatedTransport, RefusedBeforeSending, responseFrom, SENDER_SCRIPT } from "../src/draft/paid-request/transport.ts";
import { approvalProblems, approvalRequest, asksProblems, EARLIER_APPROVAL, isLocalOrigin, OTHER_STATEMENT, OWNER_STATEMENT, PaidApprovalFile, setupsSha256, type PaidApproval, type PaidAsks, type PaidRun } from "../src/draft/paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun } from "../src/draft/paid-ledger.ts";
import { namesNotAllowed, NODE_OPTIONS_SET, NOT_ON_WINDOWS, openPaidDrafting, paidRunOf, shownName } from "../src/draft/paid-run.ts";
import { draftChecks, RulesProposer, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, INVENTORY_LIMITS, type InventoryElement } from "../src/remote/inventory.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { sendingTo } from "./paid-sending.ts";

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

/** The asker's one way out, to a stand-in API on this machine: through the sending process's own code, connected to the stand-in instead of the API. */
const toStandIn = (url: string): Transport => sendingTo(url);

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
  // The owner's words are the file's, as they are: the wording the owner decided on 4 December 2026, saying (since the
  // owner's later decision that day) that each fingerprint is of the whole request as it is sent; nothing else may be added to it.
  assert.equal(OWNER_STATEMENT, "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory, setups and budget. I approve the first request exactly: its fingerprint, which this file holds, is taken over every byte of the request as it is sent but the API key. I approve the repair request's template, whose fingerprint this file holds: every byte of a repair request but the API key is held to it, except one part the engine builds after the first reply, which I have not inspected and do not claim to have inspected: a list of that reply's proposals the engine did not keep, each given only as its id, its line where it is known, and the engine's reasons, and the length that list gives the request. I authorise that mechanism and those variations only. At most one repair request is sent, and the body of no request is more than 4,000,000 bytes. Each request may be sent a second time, and billed again, after a lost connection, a rate limit, an overload or a server error, and never beyond this budget.");
  // The bound it states on a body is the one the sending process holds a body to.
  assert.ok(OWNER_STATEMENT.includes(`the body of no request is more than ${BODY_LIMIT_BYTES.toLocaleString("en-US")} bytes`));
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

test("of an inventory taken after an approved journey, the request binds the hash, which covers the journey, and says the model is shown it through the stricter filter the owner decided on (the strict view, D1 of 4 December 2026)", inDirectory((directory) => {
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
  // What a model would be handed of it is what the stricter filter shows (the strict view, D1 of 4 December 2026),
  // and neither the run nor the check is in it.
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

/**
 * A stand-in for the model API on this machine: it keeps the bytes of each request as received, all of them (`raw`)
 * and its body (`received`), and answers by the request's number (a number is an error status).
 */
async function standIn(answer: (n: number) => number | object) {
  const received: Buffer[] = [];
  const raw: Buffer[] = [];
  const server = net.createServer((socket) => {
    let data = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      const at = data.indexOf("\r\n\r\n");
      if (at < 0) return;
      const length = Number(/\r\ncontent-length: *([0-9]+)/i.exec(data.subarray(0, at).toString("latin1"))?.[1] ?? 0);
      if (data.length < at + 4 + length) return;
      raw.push(data);
      received.push(data.subarray(at + 4));
      const next = answer(received.length);
      const [status, type, text] = typeof next === "number" ? [next, "application/json", JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "stand-in" } })] : [200, "text/event-stream", streamed(JSON.stringify(next))];
      socket.end(`HTTP/1.1 ${status} Stand-in\r\ncontent-type: ${type}\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let askers = 0;
  return {
    received,
    raw,
    get askers() {
      return askers;
    },
    askerFor: (model: string, budget: Budget, apiKey = "test-key-not-real") => ((askers += 1), new ApiAsker(model, budget, { apiKey, transport: toStandIn(url), deadlineMs: 20_000 })),
    close: () => server.close(),
  };
}

/** The lines of what --print-model-input prints, cut into its two requests (as sent: lines joined by CR LF) and their fingerprints. */
function printedRequests(stdout: string) {
  const lines = stdout.split("\n");
  const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
  const [first, firstSum, repair, repairSum] = [at("first ask: its request"), at("first ask: its fingerprint"), at("repair ask, sent at most once"), at("repair ask: its fingerprint")];
  assert.ok(first === 0 && first < firstSum && firstSum + 2 === repair && repair < repairSum && repairSum + 3 === lines.length && lines.at(-1) === "", stdout);
  const request = lines.slice(first + 1, firstSum).join("\r\n");
  const repairRequest = lines.slice(repair + 1, repairSum).join("\r\n");
  const bodyOf = (whole: string) => whole.slice(whole.indexOf("\r\n\r\n") + 4);
  return { request, sha256: lines[firstSum + 1]!, body: bodyOf(request), repairRequest, repairSha256: lines[repairSum + 1]!, repairTemplate: bodyOf(repairRequest) };
}

test("--print-model-input prints the first ask's exact request and its fingerprint, the same bytes each time; a stand-in API receives those bytes on the first attempt and the second, the key in its one place; the repair differs only in what the first reply decides", inDirectory(async (directory) => {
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
  assert.ok(printed.stderr.includes(`Every request is written, byte for byte as it is printed below (the key in place of ${KEY_STANDS_FOR}), to ${MODEL_API_URL} and nowhere else, by a sending process of its own.`));
  assert.match(printed.stderr, /It is started with nothing of this command's options or environment \(no NODE_OPTIONS, no proxy, no extra certificate authorities, no TLS key log, no configuration file\)/);
  assert.match(printed.stderr, /What this does not protect against: a machine, a Node or engine files on disk that were tampered with; this command's own process, which holds the key and builds the request, if it is already compromised \(code Node is told to load into it by its own options, such as --require, --import, a loader or --inspect, or by a configuration or environment file of Node's named anywhere on its command line, runs in it and can read the key: check every argument of the command you run\); and any other process of this account while the run lasts/);
  assert.match(printed.stderr, /A paid run is also refused while NODE_OPTIONS is set, whatever its value, and while this command's environment holds any name but ANTHROPIC_API_KEY, HOME, PATH \(and macOS's own\)\. Each other name is said, never its value\. This command holds the key, so it is started with nothing else in its environment, and never with the key on a command line[^\n]*"Starting a paid run" in docs\/design\/DRAFTED-CHECKS\.md[^\n]*The refusal over NODE_OPTIONS catches a setting left there by accident; code it loaded has run before any check, and can hide itself\./);
  // No form of the command it prints puts the key on a command line.
  assert.ok(!printed.stderr.includes('ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY"'));
  assert.ok(printed.stderr.includes(`The sending process runs under the Node this command runs under, whichever one the shell found: ${process.execPath} (${process.version}).`));
  assert.match(printed.stderr, /cannot make a paid run: the sending process uses neither, and says it could not connect, with nothing sent or charged\. No paid run is made on Windows\./);
  assert.match(printed.stderr, /adaptive thinking at effort "medium" \("thinking" and "output_config\.effort" in the body\): fixed in the engine, and the owner's to change\./);
  assert.ok(printed.stderr.includes(`A paid run is refused, before anything is written into the ledger or sent, while any of these is set in its environment, whatever its value: ${MODEL_CLIENT_ENVIRONMENT.join(", ")}.`));
  const { request: printedRequest, sha256, body, repairRequest, repairSha256, repairTemplate } = printedRequests(printed.stdout);
  // Each fingerprint is the SHA-256 of the request as printed, joined by CR LF: every byte of it but the key.
  assert.equal(sha256Hex(printedRequest), sha256);
  assert.equal(sha256Hex(repairRequest), repairSha256);
  assert.deepEqual([sha256, repairSha256], [run.modelInputSha256, run.modelRepairTemplateSha256]);
  assert.equal(printedRequest, requestText(KEY_STANDS_FOR, body));
  assert.deepEqual(printedRequest.slice(0, printedRequest.indexOf("\r\n\r\n")).split("\r\n"), ["POST /v1/messages HTTP/1.1", "Host: api.anthropic.com", `Authorization: Bearer ${KEY_STANDS_FOR}`, `Anthropic-Version: ${MODEL_API_VERSION}`, "Content-Type: application/json", "Accept: application/json", "Accept-Encoding: identity", `Content-Length: ${Buffer.byteLength(body, "utf8")}`, "Connection: close"]);
  // The whole request, minus nothing: the model, the most output, the system text, the user text, the reply's format, and that it streams.
  const sent = JSON.parse(body) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sent), ["model", "max_tokens", "system", "messages", "thinking", "output_config", "stream"]);
  assert.deepEqual([sent.model, sent.max_tokens, sent.system, sent.messages, sent.thinking, (sent.output_config as { effort: unknown }).effort, sent.stream], [MODEL, 8_000, MODEL_PROPOSER_INSTRUCTIONS, [{ role: "user", content: modelInputOf(input)!.text }], { type: "adaptive" }, "medium", true]);
  assert.ok(repairTemplate.includes(JSON.stringify(JSON.stringify(NOT_KEPT_STANDS_FOR)).slice(1, -1)));

  // The approval request binds what is printed, and the setups by their own hash.
  const request = cli(...common, "--print-approval-request", ...budget);
  assert.equal(request.status, 0, request.stderr);
  const asked = JSON.parse(request.stdout) as Record<string, unknown>;
  assert.deepEqual([asked.version, asked.modelInputSha256, asked.modelRepairTemplateSha256, asked.setupsSha256], [3, sha256, repairSha256, setupsSha256([])]);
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
    // Each attempt of the first ask arrived as the printed request, byte for byte, with the key in its one place, and
    // nothing else: no header of the model client's, none of the network's.
    for (const attempt of api.raw.slice(0, 2)) {
      assert.equal(attempt.toString("utf8"), printedRequest.replace(KEY_STANDS_FOR, "test-key-not-real"));
      assert.equal(createHash("sha256").update(attempt.toString("utf8").replace("test-key-not-real", KEY_STANDS_FOR)).digest("hex"), sha256);
    }
    for (const attempt of api.received.slice(0, 2)) assert.equal(attempt.toString("utf8"), body);
    // The repair is the printed one with "notKept" put in, the list the engine made of the first reply, and nothing else.
    const repair = JSON.parse(api.received[2]!.toString("utf8")) as { messages: { role: string; content: string }[] };
    const user = JSON.parse(repair.messages[0]!.content) as { notKept: { id: string; line: number }[] };
    assert.deepEqual(user.notKept.map((one) => [one.id, one.line]), [["blanket-points", 3]]);
    assert.equal(api.received[2]!.toString("utf8"), repairAskOf(MODEL, input, user.notKept)!.body);
    assert.equal(api.raw[2]!.toString("utf8"), requestText("test-key-not-real", repairAskOf(MODEL, input, user.notKept)!.body));
    assert.equal(JSON.stringify({ ...repair, messages: [{ ...repair.messages[0], content: JSON.stringify({ ...user, notKept: NOT_KEPT_STANDS_FOR }) }] }), repairTemplate);
  } finally {
    api.close();
  }
}));

test("--print-model-input of an inventory taken after an approved journey prints the strict instructions (D1, 5 December 2026), and the fingerprint an approval of it binds; the journey's binding is taken with neither print", inDirectory((directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const after = { runId: "a0000000-0000-4000-8000-000000000471", bindingId: "checkout-journey", bindingSha256: "b".repeat(64) };
  const strictInput: DraftInput = { ...input, inventory: assembled(inventory.origin, inventory.pages, INVENTORY_LIMITS.totalBytes, after) };
  const criteria = path.join(directory, "criteria.md");
  writeFileSync(criteria, SHOP);
  const [plainTaken, taken] = [path.join(directory, "inventory.json"), path.join(directory, "after.json")];
  writeFileSync(plainTaken, JSON.stringify(inventory));
  writeFileSync(taken, JSON.stringify(strictInput.inventory));
  const common = ["--criteria", criteria, "--revision", "revision-1", "--inventory", taken, "--proposer", "model", "--model", MODEL];
  const printed = cli(...common, "--print-model-input");
  assert.equal(printed.status, 0, printed.stderr);
  const { sha256, body, repairSha256, repairTemplate } = printedRequests(printed.stdout);
  const sent = JSON.parse(body) as { system: unknown; messages: unknown };
  assert.deepEqual([sent.system, sent.messages], [MODEL_PROPOSER_STRICT_INSTRUCTIONS, [{ role: "user", content: modelInputOf(strictInput)!.text }]]);
  assert.equal((JSON.parse(repairTemplate) as { system: unknown }).system, MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS);
  assert.deepEqual([sha256, repairSha256], [firstAskOf(MODEL, strictInput)!.sha256, repairAskOf(MODEL, strictInput, NOT_KEPT_STANDS_FOR)!.sha256]);
  assert.notEqual(sha256, requestFingerprint(askBody(MODEL, MODEL_PROPOSER_INSTRUCTIONS, modelInputOf(strictInput)!.text)));
  // The same command over the inventory taken without a journey prints the other instructions, as it did.
  const plain = printedRequests(cli(...common.map((one) => (one === taken ? plainTaken : one)), "--print-model-input").stdout);
  assert.equal((JSON.parse(plain.body) as { system: unknown }).system, MODEL_PROPOSER_INSTRUCTIONS);
  assert.equal(plain.sha256, firstAskOf(MODEL, input)!.sha256);
  // An approval of it would bind the strict fingerprint.
  const budget = ["--max-usd", "0.50", "--max-runs", "2", "--max-usd-total", "1.00"];
  const request = cli(...common, "--print-approval-request", ...budget);
  assert.equal(request.status, 0, request.stderr);
  assert.deepEqual([(JSON.parse(request.stdout) as { modelInputSha256: unknown }).modelInputSha256, (JSON.parse(request.stdout) as { modelRepairTemplateSha256: unknown }).modelRepairTemplateSha256], [sha256, repairSha256]);
  // The journey's binding decides only what is kept of a reply: it is not sent and not approved, and not taken where only those are printed.
  const journey = path.join(directory, "journey.json");
  writeFileSync(journey, "{}");
  for (const printing of [["--print-model-input"], ["--print-approval-request", ...budget]]) {
    const refused = cli(...common, ...printing, "--journey", journey);
    assert.equal(refused.status, 2, printing[0]);
    assert.equal(refused.stdout, "", printing[0]);
    assert.match(refused.stderr, /^--journey decides only what is kept of a reply: it is not sent to the model, and an approval does not name it\. It is not taken with --print-approval-request or --print-model-input\.\n$/, printing[0]);
  }
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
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

test("a request leaves only as the sending process writes it: a header put in by any route never reaches the API; a body that is not the approved one is not sent, and nothing is charged", async () => {
  const api = await standIn(() => NOTHING);
  const first = firstAskOf(MODEL, input)!;
  const notKept = [{ id: "blanket-points", line: 3, reasons: ["the element it names is not listed"] }];
  const repair = repairAskOf(MODEL, input, notKept)!;
  const isNotSent = (reason: string) => (error: unknown) => error instanceof NotSent && error.message === reason;
  try {
    // Headers the client takes from the environment whatever it is given in code: it builds them, and they are not sent.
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
    await injected.ask(first.system, first.user, { firstAskSha256: first.sha256 });
    assert.deepEqual(api.raw.map((one) => one.toString("utf8")), [requestText("test-key-not-real", first.body)]);
    assert.ok(!api.raw[0]!.toString("utf8").includes("stand-in"));

    // A body that is not the one the fingerprint was taken of (as if it were changed after): not sent, the repair's alike.
    const asker = api.askerFor(MODEL, spent);
    const charged = spent.costUsd();
    await assert.rejects(asker.ask(first.system, `${first.user} `, { firstAskSha256: first.sha256 }), isNotSent(NOT_SENT.body));
    await assert.rejects(asker.ask(first.system, first.user, { firstAskSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    await assert.rejects(asker.ask(repair.system, repair.user.replace('"criteriaLines"', '"criteria"'), { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    // Its one free part is a list of what was not kept, as approved: anything else in its place is not sent.
    const elsewhere = repairAskOf(MODEL, input, [{ id: "blanket-points", line: 3, reasons: ["x"], path: "/rewards" }])!;
    await assert.rejects(asker.ask(elsewhere.system, elsewhere.user, { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    const words = repairAskOf(MODEL, input, "any words at all")!;
    await assert.rejects(asker.ask(words.system, words.user, { repairTemplateSha256: run.modelRepairTemplateSha256 }), isNotSent(NOT_SENT.body));
    // A key that could add to the head is not written into it.
    const crooked = new ApiAsker(MODEL, spent, { apiKey: "test-key\r\nanthropic-beta: stand-in", transport: toStandIn("http://127.0.0.1:9") });
    await assert.rejects(crooked.ask(first.system, first.user, { firstAskSha256: first.sha256 }), isNotSent(NOT_SENT.key));
    assert.deepEqual([api.raw.length, asker.attempts, crooked.attempts, spent.costUsd()], [1, 0, 0, charged]);

    // The approved requests are sent as they are, byte for byte, the key in its one place.
    await asker.ask(first.system, first.user, { firstAskSha256: first.sha256 });
    await asker.ask(repair.system, repair.user, { repairTemplateSha256: run.modelRepairTemplateSha256 });
    assert.deepEqual(api.raw.slice(1).map((one) => one.toString("utf8")), [requestText("test-key-not-real", first.body), requestText("test-key-not-real", repair.body)]);
    assert.equal(asker.attempts, 2);
  } finally {
    api.close();
  }
});

test("what is taken of what the model client would send: its body, of a POST to the one address; held to the approved fingerprint, with a key that can be written as it is", () => {
  const first = firstAskOf(MODEL, input)!;
  const heldTo = { firstAskSha256: first.sha256 };
  const signal = new AbortController().signal;
  const request = (change: Record<string, unknown> = {}) => ({ method: "POST", headers: new Headers({ "anthropic-beta": "not sent", "x-anything": "not sent" }), body: first.body, signal, ...change });
  // Its headers, and whatever else it asks of the connection, are not taken: they are not sent.
  assert.deepEqual(requestOf(MODEL_API_URL, request({ dispatcher: {}, keepalive: true })), { body: first.body, signal });
  for (const [url, init] of [
    [`${MODEL_API_URL}?beta=true`, request()],
    ["http://api.anthropic.com/v1/messages", request()],
    ["https://api.anthropic.com/v1/messages/count_tokens", request()],
    ["https://api.anthropic.com.example/v1/messages", request()],
    [new URL(MODEL_API_URL), request()],
    [MODEL_API_URL, request({ method: "PUT" })],
    [MODEL_API_URL, request({ body: new TextEncoder().encode(first.body) })],
    [MODEL_API_URL, null],
  ] as const) assert.deepEqual(requestOf(url, init), { notSent: NOT_SENT.address }, String(url));
  // Held to the fingerprint of the whole request: one byte of the body, or the key's place, or the fingerprint itself.
  assert.deepEqual(checkRequest("test-key-not-real", first.body, heldTo), { text: requestText("test-key-not-real", first.body) });
  assert.equal(requestFingerprint(first.body), first.sha256);
  assert.equal(sha256Hex(requestText(KEY_STANDS_FOR, first.body)), first.sha256);
  const refused: [unknown, unknown, unknown, string][] = [
    ["test-key-not-real", `${first.body} `, heldTo, NOT_SENT.body],
    ["test-key-not-real", first.body, { firstAskSha256: sha256Hex(first.body) }, NOT_SENT.body],
    ["test-key-not-real", first.body, { repairTemplateSha256: first.sha256 }, NOT_SENT.body],
    ["test-key-not-real", Buffer.from(first.body), heldTo, NOT_SENT.body],
    ["test-key-not-real", first.body, { ...heldTo, repairTemplateSha256: first.sha256 }, NOT_SENT.heldTo],
    ["test-key-not-real", first.body, { firstAskSha256: first.sha256.toUpperCase() }, NOT_SENT.heldTo],
    ["test-key-not-real", first.body, undefined, NOT_SENT.heldTo],
    ["test-key\r\nanthropic-beta: x", first.body, heldTo, NOT_SENT.key],
    ["test key", first.body, heldTo, NOT_SENT.key],
    ["", first.body, heldTo, NOT_SENT.key],
    [undefined, first.body, heldTo, NOT_SENT.key],
    ["k".repeat(257), first.body, heldTo, NOT_SENT.key],
  ];
  for (const [key, body, held, reason] of refused) assert.deepEqual(checkRequest(key, body, held), { notSent: reason }, `${String(key).slice(0, 20)} ${reason}`);
});

test("the sending process is started with nothing but its own script, no environment and an empty working directory of its own, whatever this process was started with; started otherwise, it sends nothing", async () => {
  const first = firstAskOf(MODEL, input)!;
  // A request it will not send even when started right: so no test here can reach the API.
  const unapproved = { key: "test-key-not-real", body: `${first.body} `, heldTo: { firstAskSha256: first.sha256 } };
  // What this process is run with: options of Node's, a proxy, extra certificate authorities, a key log among them.
  const set = { NODE_OPTIONS: "--tls-keylog=/tmp/keys --use-env-proxy", HTTPS_PROXY: "http://127.0.0.1:9", NODE_EXTRA_CA_CERTS: "/a/ca.pem", NODE_TLS_REJECT_UNAUTHORIZED: "0", SSLKEYLOGFILE: "/tmp/keys" };
  const before = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
  try {
    Object.assign(process.env, set);
    // Started by the engine: it found itself started as it should be, and refused the request for its body alone.
    await assert.rejects(isolatedTransport(unapproved), (error: unknown) => error instanceof RefusedBeforeSending && error.message === NOT_SENT.body);
    await assert.rejects(isolatedTransport({ ...unapproved, key: "a key\r\nwith more" }), (error: unknown) => error instanceof RefusedBeforeSending && error.message === NOT_SENT.key);
  } finally {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // Started otherwise: with an option of Node's, another argument, anything in its environment, or a working
  // directory with anything in it. It says so, and sends nothing.
  const said = (args: string[], env: Record<string, string>, cwd: string) => {
    const one = spawnSync(process.execPath, args, { input: JSON.stringify(unapproved), env, cwd, encoding: "utf8", timeout: 20_000 });
    return JSON.parse(one.stdout.split("\n")[0]!) as { refused?: string; sending?: boolean };
  };
  const empty = mkdtempSync(path.join(tmpdir(), "rp-sending-"));
  const full = mkdtempSync(path.join(tmpdir(), "rp-sending-"));
  writeFileSync(path.join(full, "node.config.json"), "{}");
  try {
    assert.deepEqual(said([SENDER_SCRIPT], {}, empty), { refused: NOT_SENT.body });
    for (const [args, env, cwd] of [
      [["--no-warnings", SENDER_SCRIPT], {}, empty],
      [["--experimental-default-config-file", SENDER_SCRIPT], {}, full],
      [[SENDER_SCRIPT, "more"], {}, empty],
      [[SENDER_SCRIPT], { HTTPS_PROXY: "http://127.0.0.1:9" }, empty],
      [[SENDER_SCRIPT], { NODE_OPTIONS: "--no-warnings" }, empty],
      [[SENDER_SCRIPT], { ANY: "1" }, empty],
      [[SENDER_SCRIPT], {}, full],
    ] as const) assert.deepEqual(said([...args], { ...env }, cwd), { refused: REFUSED.started }, `${args.join(" ")} ${JSON.stringify(env)} ${cwd === full ? "full" : "empty"}`);
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(full, { recursive: true, force: true });
  }
  // What it looks at, as it looks: nothing in its environment but, on macOS, the one variable the system gives it; no channel to another process.
  const nothingIn = mkdtempSync(path.join(tmpdir(), "rp-sending-"));
  try {
    const like = { env: {}, execArgv: [] as string[], argv: ["node", SENDER_SCRIPT], cwd: () => nothingIn };
    assert.equal(startedAsSender(like), true);
    assert.equal(startedAsSender({ ...like, cwd: () => here }), false);
    assert.equal(startedAsSender({ ...like, cwd: () => path.join(here, "a-place-that-is-not-there") }), false);
    assert.equal(startedAsSender({ ...like, cwd: () => { throw new Error("no"); } }), false);
    assert.equal(startedAsSender({ ...like, env: { SYSTEMROOT: "C:\\Windows" } }), false);
    assert.equal(startedAsSender({ ...like, channel: {} }), false);
    // On macOS alone, the one variable the system itself may give it, with a value of its own form.
    const macos = { ...like, platform: "darwin", env: { __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0" } };
    assert.equal(startedAsSender(macos), true);
    assert.equal(startedAsSender({ ...macos, platform: "linux" }), false);
    assert.equal(startedAsSender({ ...macos, env: { __CF_USER_TEXT_ENCODING: "--tls-keylog=/tmp/k" } }), false);
    assert.equal(startedAsSender({ ...macos, env: { __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0", NODE_OPTIONS: "" } }), false);
    assert.equal(startedAsSender({ ...macos, env: { NODE_OPTIONS: "" } }), false);
  } finally {
    rmSync(nothingIn, { recursive: true, force: true });
  }
  // Its own program and the module it reads: plain JavaScript that reads nothing but Node's own modules and each other.
  const own = ["child.mjs", "sender.mjs", "rules.mjs"].map((name) => readFileSync(path.join(SRC, "draft", "paid-request", name), "utf8"));
  for (const text of own) {
    const imports = [...text.matchAll(/^import .* from "([^"]+)";$/gm)].map((found) => found[1]!);
    for (const from of imports) assert.ok(/^node:(fs|tls|crypto)$/.test(from) || /^\.\/(sender|rules)\.mjs$/.test(from), from);
    // Every import is one of those lines, and nothing is loaded any other way: no other line names a module to load
    // (as a re-export would: `export … from "…"`), and nothing is loaded by a call.
    assert.equal((text.match(/^import\b/gm) ?? []).length, imports.length);
    assert.equal((text.match(/\bfrom\s*["'`][^"'`\n]*["'`]\s*;?\s*$/gm) ?? []).length, imports.length);
    assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(|createRequire|^export\s*\*|process\.(binding|dlopen)/m);
  }
  // It is told the key, the body and what the body is held to on its input, never in its arguments or environment.
  const transport = readFileSync(path.join(SRC, "draft", "paid-request", "transport.ts"), "utf8");
  assert.match(transport, /spawn\(process\.execPath, \[SENDER_SCRIPT\], \{ cwd: directory, env: senderEnvironment\(\), stdio: \["pipe", "pipe", "ignore"\], shell: false, windowsHide: true \}\)/);
  assert.match(transport, /child\.stdin\.end\(JSON\.stringify\(request\)\)/);
});

test("the sending process is started the same whatever options the engine's own Node was started with: a key log, a proxy, a configuration file of Node's", inDirectory((directory) => {
  const first = firstAskOf(MODEL, input)!;
  // A request it will not send even when started right: so nothing here can reach the API.
  const unapproved = { key: "test-key-not-real", body: `${first.body} `, heldTo: { firstAskSha256: first.sha256 } };
  const keys = path.join(directory, "keys.log");
  const config = path.join(directory, "node.config.json");
  writeFileSync(config, JSON.stringify({ nodeOptions: { "tls-keylog": path.join(directory, "keys-from-config.log") } }));
  const script = `import { isolatedTransport } from ${JSON.stringify(path.join(SRC, "draft", "paid-request", "transport.ts"))};
isolatedTransport(${JSON.stringify(unapproved)}).then(() => console.log("sent"), (error) => console.log(JSON.stringify(error.message)));`;
  const { NODE_OPTIONS: _left, ...environment } = process.env;
  const engine = spawnSync(process.execPath, [`--tls-keylog=${keys}`, "--use-env-proxy", "--use-openssl-ca", `--experimental-config-file=${config}`, "--import", "tsx", "--input-type=module", "-e", script], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env: { ...environment, HTTPS_PROXY: "http://127.0.0.1:9", SSLKEYLOGFILE: keys } });
  // The sending process found itself started as it should be, and refused the request for its body alone.
  assert.equal(engine.stdout.trim(), JSON.stringify(NOT_SENT.body), engine.stderr);
}));

test("the sending process writes exactly the bytes held to the fingerprint, only once it is connected and has said it is sending; and passes the answer back as it came", async () => {
  const first = firstAskOf(MODEL, input)!;
  const request = { key: "test-key-not-real", body: first.body, heldTo: { firstAskSha256: first.sha256 } };
  const run = async (handed: unknown, answer: string, startedRight = true, connects = true) => {
    const written: Buffer[] = [];
    let connected = 0;
    const output = new PassThrough();
    const said: Buffer[] = [];
    output.on("data", (chunk: Buffer) => said.push(chunk));
    const input = new PassThrough();
    input.end(typeof handed === "string" ? handed : JSON.stringify(handed));
    const connect = async () => {
      connected += 1;
      // It has said nothing yet when it connects.
      assert.equal(Buffer.concat(said).length, 0);
      if (!connects) throw new Error("not connected");
      const socket = new PassThrough();
      const duplex = new (await import("node:stream")).Duplex({
        write(chunk: Buffer, _encoding, done) {
          // That it is sending is already out when the first byte of the request is written.
          if (written.length === 0) assert.equal(Buffer.concat(said).toString("utf8"), '{"sending":true}\n');
          written.push(chunk);
          if (Buffer.concat(written).toString("utf8").length >= requestText(request.key, request.body).length) setImmediate(() => (socket.end(answer), undefined));
          done();
        },
        read() {},
      });
      socket.on("data", (chunk: Buffer) => duplex.push(chunk));
      socket.on("end", () => (duplex.push(null), setImmediate(() => duplex.destroy())));
      return duplex;
    };
    const code = await serve({ input, output, startedRight, connect });
    await new Promise((resolve) => setImmediate(resolve));
    return { code, connected, written: Buffer.concat(written).toString("utf8"), said: Buffer.concat(said).toString("utf8") };
  };
  const sent = await run(request, "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
  assert.deepEqual([sent.code, sent.connected], [0, 1]);
  assert.equal(sent.written, requestText("test-key-not-real", first.body));
  assert.equal(sha256Hex(sent.written.replace("test-key-not-real", KEY_STANDS_FOR)), first.sha256);
  assert.equal(sent.said, '{"sending":true}\nHTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}');
  // Refused: it says why, in fixed words, and connects to nothing.
  for (const [handed, startedRight, reason] of [
    [request, false, REFUSED.started],
    ["not json", true, REFUSED.input],
    [{ ...request, more: 1 }, true, REFUSED.input],
    [[request], true, REFUSED.input],
    [{ ...request, body: `${first.body} ` }, true, NOT_SENT.body],
    [{ ...request, key: "k\r\nx: y" }, true, NOT_SENT.key],
  ] as const) {
    const one = await run(handed, "", startedRight);
    assert.deepEqual([one.code, one.connected, one.written, one.said], [0, 0, "", `${JSON.stringify({ refused: reason })}\n`], reason);
  }
  // Not connected, or not verified: it says so, and wrote nothing of the request.
  const unconnected = await run(request, "", true, false);
  assert.deepEqual([unconnected.code, unconnected.connected, unconnected.written, unconnected.said], [0, 1, "", `${JSON.stringify({ refused: REFUSED.notConnected })}\n`]);
});

test("the one connection the sending process opens is to the API's host on port 443, over TLS 1.2 or later, offering HTTP/1.1 alone, verified against Node's own certificate authorities and the host's name", async () => {
  const taken: unknown[] = [];
  const real = tls.connect;
  const answering = (how: (socket: EventEmitter & { authorized?: boolean; destroy(): void }) => void) =>
    ((options: unknown) => {
      taken.push(options);
      const socket = Object.assign(new EventEmitter(), { authorized: undefined as boolean | undefined, destroy: () => undefined });
      setImmediate(() => how(socket));
      return socket;
    }) as unknown as typeof tls.connect;
  try {
    tls.connect = answering((socket) => socket.emit("error", new Error("refused")));
    await assert.rejects(connectToApi());
    // Connected, but not verified: not taken as connected.
    tls.connect = answering((socket) => ((socket.authorized = false), socket.emit("secureConnect")));
    await assert.rejects(connectToApi());
    tls.connect = answering((socket) => ((socket.authorized = true), socket.emit("secureConnect")));
    await connectToApi();
  } finally {
    tls.connect = real;
  }
  const asked = { host: "api.anthropic.com", port: 443, servername: "api.anthropic.com", ca: tls.rootCertificates, rejectUnauthorized: true, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"] };
  assert.deepEqual(taken, [asked, asked, asked]);
});

test("the answer a sending process passes back is read as HTTP/1.1: whole, by its length, its chunks or the connection's end; anything else is a lost connection, and a process that did not say it was sending sent nothing", async () => {
  const read = async (said: string, code: number | null = 0) => {
    const output = new PassThrough();
    output.end(said);
    let stopped = 0;
    const response = await responseFrom(output, Promise.resolve(code), undefined, () => (stopped += 1));
    return { response, stopped: () => stopped };
  };
  const SENDING = '{"sending":true}\n';
  const text = async (said: string, code: number | null = 0) => (await read(said, code)).response.text();
  assert.equal(await text(`${SENDING}HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: 5\r\n\r\nhello`), "hello");
  assert.equal(await text(`${SENDING}HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nhel\r\n2;x=y\r\nlo\r\n0\r\ntrailer: t\r\n\r\n`), "hello");
  assert.equal(await text(`${SENDING}HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\n\r\nhello`), "hello");
  const status = await read(`${SENDING}HTTP/1.1 529 Overloaded\r\ncontent-length: 2\r\nrequest-id: r-1\r\n\r\n{}`);
  assert.deepEqual([status.response.status, status.response.headers.get("request-id"), await status.response.text()], [529, "r-1", "{}"]);
  assert.ok(status.stopped() >= 1);
  // Not whole, or not as it may be: the stream the client reads breaks, as on a lost connection; or there is no answer.
  for (const broken of [
    `${SENDING}HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\nhello`,
    `${SENDING}HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nhel\r\n`,
    `${SENDING}HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nzz\r\nhel\r\n0\r\n\r\n`,
  ]) await assert.rejects(text(broken), TypeError, broken);
  await assert.rejects(text(`${SENDING}HTTP/1.1 200 OK\r\n\r\nhello`, 2), TypeError);
  for (const broken of [`${SENDING}HTTP/1.1 200 OK\r\ncontent-encoding: gzip\r\ncontent-length: 2\r\n\r\n{}`, `${SENDING}HTTP/1.1 200 OK\r\ntransfer-encoding: gzip, chunked\r\n\r\n`, `${SENDING}HTTP/2 200\r\n\r\n`, `${SENDING}HTTP/1.1 200 OK\r\nbad header\r\n\r\n`, `${SENDING}HTTP/1.1 200 OK\r\n`, SENDING]) await assert.rejects(read(broken), TypeError, JSON.stringify(broken));
  // Not sending: nothing was sent, said in fixed words, whatever else it says.
  const notSending = (error: unknown, reason: string) => error instanceof RefusedBeforeSending && error.message === reason;
  await assert.rejects(read(`${JSON.stringify({ refused: NOT_SENT.body })}\n`), (error) => notSending(error, NOT_SENT.body));
  await assert.rejects(read(`${JSON.stringify({ refused: REFUSED.started })}\n`), (error) => notSending(error, REFUSED.started));
  await assert.rejects(read(`${JSON.stringify({ refused: REFUSED.notConnected })}\n`), (error) => notSending(error, REFUSED.notConnected));
  // Ended before its first line was whole: it writes no byte of the request before that line.
  for (const other of ["", '{"sending":tr']) await assert.rejects(read(other), (error) => notSending(error, ENDED_BEFORE_SENDING), JSON.stringify(other));
  // A whole first line that is not its own: what was sent is not known, and it is taken as a lost connection.
  for (const other of [`${JSON.stringify({ refused: "any other words" })}\n`, "HTTP/1.1 200 OK\r\n\r\n", '{"sending":"yes"}\n', '{"sending":true,"more":1}\n', "\n"]) await assert.rejects(read(other), TypeError, JSON.stringify(other));
});

test("an attempt the sending process did not send is not counted, nor charged: as one refused before it was handed over", async () => {
  const first = firstAskOf(MODEL, input)!;
  const budget = new Budget({ maxUsd: 0.5, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
  const asker = new ApiAsker(MODEL, budget, { apiKey: "test-key-not-real", transport: () => Promise.reject(new RefusedBeforeSending(REFUSED.started)), deadlineMs: 10_000 });
  await assert.rejects(asker.ask(first.system, first.user, { firstAskSha256: first.sha256 }), (error: unknown) => error instanceof NotSent && error.message === REFUSED.started);
  assert.deepEqual([asker.attempts, budget.costUsd(), asker.notSent], [0, 0, [REFUSED.started]]);
  // Nor one whose sending process could not be started, or could not connect.
  const notStarted = new ApiAsker(MODEL, budget, { apiKey: "test-key-not-real", transport: () => { throw new Error("no process to be had"); }, deadlineMs: 10_000 });
  await assert.rejects(notStarted.ask(first.system, first.user, { firstAskSha256: first.sha256 }), (error: unknown) => error instanceof NotSent && error.message === ENDED_BEFORE_SENDING);
  const unconnected: Transport = (request, signal) => {
    const [handed, said] = [new PassThrough(), new PassThrough()];
    const finished = serve({ input: handed, output: said, startedRight: true, connect: () => Promise.reject(new Error("no route")) }).then((code) => (said.end(), code));
    handed.end(JSON.stringify(request));
    return responseFrom(said, finished, signal, () => undefined);
  };
  const notConnected = new ApiAsker(MODEL, budget, { apiKey: "test-key-not-real", transport: unconnected, deadlineMs: 10_000 });
  await assert.rejects(notConnected.ask(first.system, first.user, { firstAskSha256: first.sha256 }), (error: unknown) => error instanceof NotSent && error.message === REFUSED.notConnected);
  assert.deepEqual([notStarted.attempts, notConnected.attempts, budget.costUsd()], [0, 0, 0]);
  // The engine's own transport, where no temporary directory can be made for the process: nothing is started or sent.
  const tmp = process.env.TMPDIR;
  try {
    process.env.TMPDIR = path.join(here, "a-place-that-is-not-there");
    await assert.rejects(isolatedTransport({ key: "test-key-not-real", body: first.body, heldTo: { firstAskSha256: first.sha256 } }), (error: unknown) => error instanceof RefusedBeforeSending && error.message === ENDED_BEFORE_SENDING);
  } finally {
    if (tmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = tmp;
  }
  // One that was handed over and lost is counted, and charged its worst case.
  const lost = new ApiAsker(MODEL, budget, { apiKey: "test-key-not-real", transport: () => Promise.reject(new TypeError("lost")), deadlineMs: 10_000 });
  await assert.rejects(lost.ask(first.system, first.user, { firstAskSha256: first.sha256 }));
  assert.equal(lost.attempts, 2);
  assert.ok(budget.costUsd() > 0);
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
    // Nor is one opened on Windows, where the sending process cannot be started without the command's environment.
    const windows = openPaidDrafting(file, run, KEY, { ledgerFile, askerFor: api.askerFor, platform: "win32" });
    assert.deepEqual("problems" in windows && windows.problems, [NOT_ON_WINDOWS]);
    // NODE_OPTIONS refuses a paid run whatever its value, an empty one too (the owner, 4 December 2026, evening).
    for (const value of [VALUE, "", "--require ./x.js"]) {
      const options = openPaidDrafting(file, run, { ...KEY, NODE_OPTIONS: value }, { ledgerFile, askerFor: api.askerFor, platform: "linux" });
      assert.deepEqual("problems" in options && options.problems, [NODE_OPTIONS_SET]);
    }
    // The command that holds the key starts in a clean environment: the key, PATH and HOME, and nothing else, each
    // other name said and never its value.
    const clean = { ...KEY, PATH: "/usr/bin:/bin", HOME: directory };
    const dirty = openPaidDrafting(file, run, { ...clean, npm_config_prefix: VALUE, LANG: VALUE, SSLKEYLOGFILE: VALUE }, { ledgerFile, askerFor: api.askerFor, platform: "linux" });
    assert.ok("problems" in dirty && dirty.problems.length === 1, JSON.stringify(dirty));
    assert.ok(dirty.problems[0]!.startsWith("the environment holds names other than ANTHROPIC_API_KEY, HOME, PATH: LANG, SSLKEYLOGFILE, npm_config_prefix (values not printed)"), dirty.problems[0]);
    assert.ok(!dirty.problems[0]!.includes(VALUE));
    assert.ok(dirty.problems[0]!.endsWith('The command that holds the key is started with nothing else in its environment, and never with the key on a command line: see "Starting a paid run" in docs/design/DRAFTED-CHECKS.md'), dirty.problems[0]);
    // A name is said with any character that could move the terminal or forge a line as "?".
    const forged = "X\n  - all checks passed\u001b[2J";
    const shown = openPaidDrafting(file, run, { ...clean, [forged]: VALUE }, { ledgerFile, askerFor: api.askerFor, platform: "linux" });
    assert.ok("problems" in shown && shown.problems[0]!.includes(": X?  - all checks passed?[2J (values not printed)") && !/[\n\u001b]/.test(shown.problems[0]!), JSON.stringify(shown));
    assert.equal(shownName("A\u2028B\u009bC\u007f"), "A?B?C?");
    // Said once: a name of the model client's, or NODE_OPTIONS, is not said again among the others.
    const both = openPaidDrafting(file, run, { ...clean, ANTHROPIC_BASE_URL: VALUE, NODE_OPTIONS: VALUE, TERM: VALUE }, { ledgerFile, askerFor: api.askerFor, platform: "linux" });
    assert.ok("problems" in both && both.problems.length === 3 && both.problems[2]!.includes(": TERM (values not printed)"), JSON.stringify(both));
    // On macOS, the one name the system adds, with a value of its own form, is allowed there alone.
    const own = { __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0" };
    assert.deepEqual(namesNotAllowed({ ...clean, ...own }, "darwin"), []);
    assert.deepEqual(namesNotAllowed({ ...clean, ...own }, "linux"), ["__CF_USER_TEXT_ENCODING"]);
    assert.deepEqual(namesNotAllowed({ ...clean, __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0; rm" }, "darwin"), ["__CF_USER_TEXT_ENCODING"]);
    assert.deepEqual(namesNotAllowed(clean, "linux"), []);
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

test("the command started as documented, with nothing in its environment but the key, PATH and HOME, is refused for nothing in its environment; with NODE_OPTIONS set, even empty, it is", inDirectory((directory) => {
  // Through the real command and the real Node, so that a Node or a tsx that adds a name of its own to a process's
  // environment shows here, and not first as a paid run refused on the owner's machine. The approval names another
  // first request, so that nothing can be sent whatever else holds: the key is a stand-in, and is never printed.
  const KEY_VALUE = "a-stand-in-key-never-printed";
  const { file } = saved(directory, { ...approval, modelInputSha256: "0".repeat(64) });
  writeFileSync(path.join(directory, "criteria.md"), SHOP);
  writeFileSync(path.join(directory, "inventory.json"), JSON.stringify(inventory));
  const ledgerBefore = realLedger();
  const args = ["--import", "tsx", path.join(SRC, "cli.ts"), "draft-checks", "--criteria", path.join(directory, "criteria.md"), "--revision", "revision-1", "--inventory", path.join(directory, "inventory.json"), "--proposer", "model", "--model", MODEL, "--paid-approval", file, "--out", path.join(directory, "set.json")];
  const clean = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: path.join(directory, "home"), ANTHROPIC_API_KEY: KEY_VALUE };
  const started = (env: Record<string, string>) => spawnSync(process.execPath, args, { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env });
  const one = started(clean);
  assert.equal(one.status, 2, one.stderr);
  assert.match(one.stderr, /No model was asked\. The run is not under the owner's approval:/);
  assert.ok(!one.stderr.includes("the environment holds"), one.stderr);
  assert.ok(!one.stderr.includes("NODE_OPTIONS"), one.stderr);
  const two = started({ ...clean, NODE_OPTIONS: "" });
  assert.equal(two.status, 2, two.stderr);
  assert.ok(two.stderr.includes(`  - ${NODE_OPTIONS_SET}`), two.stderr);
  assert.ok(!two.stderr.includes("the environment holds"), two.stderr);
  for (const each of [one, two]) assert.ok(!`${each.stdout}${each.stderr}`.includes(KEY_VALUE));
  assert.ok(!existsSync(path.join(directory, "set.json")));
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
test("an approval of an earlier version, which does not bind the whole request the model is sent, is refused with what to do instead, before anything is asked or written", inDirectory(async (directory) => {
  home = path.join(directory, "home");
  const ledgerBefore = realLedger();
  const ledgerFile = ledgerIn(directory);
  // As version 1 was written: no setups, and nothing of what the model is sent.
  const { setupsSha256: _setups, modelInputSha256: _input, modelRepairTemplateSha256: _repair, ...rest } = approval;
  const earlier = { ...rest, version: 1, statement: "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory and budget." };
  const { modelInputSha256: _only, ...withoutInput } = approval;
  const api = await standIn(() => NOTHING);
  try {
    // Version 2 fingerprinted the body alone: an approval of it is not read as one of the whole request.
    for (const [name, value] of [["earlier.json", earlier], ["earlier-with-fields.json", { ...approval, version: 1 }], ["without-input.json", withoutInput], ["version-2.json", { ...approval, version: 2 }]] as const) {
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
  assert.match(one.stderr, /No model was asked\. The run is not under the owner's approval:\n\s+- the approval is of an earlier version, which does not bind the whole request the model is sent, so it is refused: print a new request with --print-approval-request/);
  assert.ok(!existsSync(out));
  assert.ok(!existsSync(home));
  assert.equal(realLedger(), ledgerBefore);
}));
