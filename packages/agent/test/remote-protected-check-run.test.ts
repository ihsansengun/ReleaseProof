// A remote run with approved checks, end to end: signed statements, the engine's check of them, the run's
// scenarios from a recording, each approved check carried out for real in the browser that can reach nothing but
// the target, the counting over the signed sets, and a result of format version 2 that says of itself that it is
// not trusted. A stand-in application made here, on this machine; keys made here; no model.
//
// Whether such a browser can be had depends on the machine. Where it can, one check is verified and one says
// nothing. Where it cannot, both say that the browser could not be had and nothing of theirs is asked of the
// application: there is no other browser for an approved check.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { authoriseForExecution, memoryLedger, scopeSha256, signedStatement, type TrustedKeys } from "../src/remote/authority.ts";
import { signedBindingStatement } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import { pageInventorySha256, type PageInventory } from "../src/remote/inventory.ts";
import { namespaceCommand } from "../src/remote/isolated.ts";
import { admitRemoteRun, sha256Hex } from "../src/remote/request.ts";
import type { RemoteResult } from "../src/remote/result.ts";
import { RemoteRecording, runRemote, type InventoryNotTaken } from "../src/remote/run.ts";
import { pairOf } from "./read-after-journey-pair.ts";

const can = namespaceCommand() !== undefined;
const required = process.env.RELEASEPROOF_REQUIRE_ISOLATION === "1";
test("where a run's approved checks are to be shown carried out, the browser for them can be had", { skip: required ? false : "not asked for here" }, () => assert.equal(can, true));

const ownTemporary = mkdtempSync(path.join(tmpdir(), "rpr-"));
process.env.TMPDIR = ownTemporary;
after(() => rmSync(ownTemporary, { recursive: true, force: true }));

const RUN = "a0000000-0000-4000-8000-000000000441";
const WORKSPACE = "a0000000-0000-4000-8000-00000000000a";
const PROJECT = "a0000000-0000-4000-8000-000000000101";
const KEY_ID = "control-plane-2026-11";
const controlPlane = generateKeyPairSync("ed25519");
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const signed = (text: string) => sign(null, Buffer.from(text, "utf8"), controlPlane.privateKey).toString("base64url");

const RULES = { id: "checkout-rules-r3", content: "After a first paid order of 60.00 the loyalty balance is 160.\n" };
const QUOTE = "After a first paid order of 60.00 the loyalty balance is 160.";
const JOURNEY = { id: "journey-r1", content: "100 is the value shown when the journey is done." };
const snapshotOf = (of: { id: string; content: string }) => ({ ...of, sha256: sha256Hex(of.content), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-20T09:30:00Z" });

/**
 * A stand-in application. One page shows a loyalty balance, for the run's scenario. Under /journey there is a
 * balance and a count that start at nothing, a page to buy on, and a purchase that adds 100 and counts one: so
 * the first check that makes the journey finds it as approved, and a second finds that a purchase was made before it.
 * Under /pair there is the same, with stars that the purchase makes 129, and a fixture: for a journey and a check
 * carried out after it (test/read-after-journey-pair.ts).
 */
async function app(): Promise<{ baseUrl: string; server: Server; requests: string[] }> {
  const held = { balance: 0, count: 0 };
  const pair = { balance: 0, count: 0, stars: 0 };
  const requests: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const key = `${request.method} ${(request.url ?? "/").split("?")[0]}`;
      requests.push(key);
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<html><body style="margin:0">${body}</body></html>`);
      if (key === "GET /account") return void html('<p>Loyalty balance <span data-testid="loyalty-balance">160</span></p>');
      if (key === "GET /journey/account") return void html(`<p data-testid="balance">${held.balance}</p><p data-testid="count">${held.count}</p>`);
      if (key === "GET /journey/buy") return void html(`<button onclick="fetch('/journey/purchase', { method: 'POST' })">Buy</button>`);
      if (key === "POST /journey/purchase") {
        held.balance += 100;
        held.count += 1;
        return void response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      }
      if (key === "POST /pair/fixture") return void response.writeHead(200, { "content-type": "application/json" }).end('{"ready":"yes"}');
      if (key === "GET /pair/account") return void html(`<p data-testid="balance">${pair.balance}</p><p data-testid="count">${pair.count}</p><p data-testid="stars">${pair.stars}</p>`);
      if (key === "GET /pair/buy") return void html(`<button onclick="fetch('/pair/purchase', { method: 'POST' })">Buy</button>`);
      if (key === "POST /pair/purchase") {
        pair.balance += 100;
        pair.count += 1;
        pair.stars = 129;
        return void response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      }
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // By name: a request never carries an address, and this name is taken only because the test asks for it.
  return { baseUrl: `http://localhost:${(server.address() as AddressInfo).port}`, server, requests };
}

const reading = (id: string) => ({ path: "/journey/account", locator: { by: "testid" as const, value: id }, valueKind: "number" as const, unit: "plain" as const });
const see = (id: string, value: string) => ({ kind: "see" as const, reading: reading(id), expected: { from: "literal" as const, value } });
/** "After a purchase the balance is 100", as an approver would have signed it: the count and the balance before, the purchase, its witness, the balance after. */
function bound(id: string): BindingV2 {
  const made = BindingV2.parse({
    formatVersion: 2,
    id,
    snapshotId: JOURNEY.id,
    snapshotSha256: sha256Hex(JOURNEY.content),
    quote: { start: 0, end: JOURNEY.content.length },
    locale: "en-GB",
    timezone: "Europe/London",
    background: [],
    tolerated: [],
    settling: { within: 1, readings: 3 },
    setup: { kind: "fresh-browser" },
    steps: [
      see("count", "0"),
      see("balance", "0"),
      { kind: "open", path: "/journey/buy" },
      { kind: "act", path: "/journey/buy", locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: "/journey/purchase" } },
      see("count", "1"),
    ],
    observation: reading("balance"),
    expected: { start: 0, end: 3, value: "100" },
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [],
    safeguardVersion: 1,
    drawing: { within: 1 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  });
  const rendered = interpretationOf(made, JOURNEY.content);
  assert.ok(rendered.ok);
  return BindingV2.parse({ ...made, interpretationSha256: rendered.sha256 });
}

const recording = RemoteRecording.parse({
  recordingVersion: 1,
  analysis: { featureSummary: "Loyalty points at checkout.", requirements: [{ id: "R1", text: QUOTE, kind: "documented", sourceId: RULES.id, quote: QUOTE, relation: "none", relatedRequirementId: "" }], ambiguities: [], risks: [], supersessions: [], contradictions: [] },
  plan: {
    scenarios: [
      {
        id: "S1",
        title: "Loyalty balance after a first paid order",
        basis: "requirement",
        requirementIds: ["R1"],
        riskIds: [],
        intent: "Read the loyalty balance on the account page.",
        setup: "",
        fixtures: [],
        observations: [],
        status: "runnable",
        blockedReason: "",
        ambiguityIds: [],
        assertions: [{ id: "A1", description: "Loyalty balance after the first paid order", kind: "number_equals", expectedNumber: 160, expectedText: null, expectedFormula: null, unit: "plain", requirementId: "R1", alsoVerifies: [] }],
      },
    ],
  },
  steps: {
    S1: [
      { tool: "navigate", input: { path: "/account" }, ok: true, summary: "recorded" },
      { tool: "check", input: { assertionId: "A1", target: { source: "page", by: "testid", value: "loyalty-balance" } }, ok: true, summary: "recorded" },
      { tool: "finish", input: { outcome: "completed", reason: "All assertions checked." }, ok: true, summary: "recorded" },
    ],
  },
});

test("a remote run carries its approved checks out for real, after its scenarios, and reports them beside those in format version 2, untrusted", { timeout: 240_000 }, async () => {
  const { baseUrl, server, requests } = await app();
  try {
    const now = new Date();
    const raw = {
      requestVersion: 1,
      runId: RUN,
      workspaceId: WORKSPACE,
      projectId: PROJECT,
      target: { baseUrl: `${baseUrl}/`, allowedHosts: [new URL(baseUrl).host] },
      criteria: [snapshotOf(RULES), snapshotOf(JOURNEY)],
      limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 10 },
    };
    const common = (snapshot: { id: string; sha256: string }) => ({
      keyId: KEY_ID,
      workspaceId: WORKSPACE,
      projectId: PROJECT,
      runId: RUN,
      targetOrigin: new URL(baseUrl).origin,
      scopeSha256: scopeSha256(raw as never),
      snapshotId: snapshot.id,
      snapshotSha256: snapshot.sha256,
      issuedAt: new Date(now.getTime() - 60_000).toISOString(),
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    });
    const approvals = raw.criteria.map((snapshot) => {
      const statement = { approvalVersion: 1 as const, ...common(snapshot), approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt };
      return { ...statement, signature: signed(signedStatement(statement)) };
    });
    // Two checks of the same journey. The application keeps what the first one bought.
    const bindings = [bound("first-journey"), bound("second-journey")];
    const statement = { bindingApprovalVersion: 1 as const, ...common(snapshotOf(JOURNEY)), bindingFormatVersion: 2, bindingCount: 2, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z" };

    const run = authoriseForExecution(admitRemoteRun(raw, now, { allowLocalTarget: true }), approvals, trusted, { expected: { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT }, ledger: memoryLedger(), now });
    const approvedSets = authoriseBindingsOfEitherVersion(run, { statements: [{ ...statement, signature: signed(signedBindingStatement(statement)) }], bindings }, trusted, now);
    const dir = mkdtempSync(path.join(ownTemporary, "out-"));
    // As the command calls it: the run's own function carries each check out, and nothing stands in for it.
    const made = await runRemote({ run, recording, outDir: dir, approvedSets });

    const text = readFileSync(path.join(dir, "result.json"), "utf8");
    const result = JSON.parse(text) as RemoteResult;
    assert.equal(result.formatVersion, 2);
    assert.equal(result.verdictsTrusted, false);
    assert.equal(result.approvedChecks!.trusted, false);
    assert.deepEqual(result.approvedChecks!.sets, [{ snapshotId: JOURNEY.id, snapshotSha256: sha256Hex(JOURNEY.content), bindingsSha256: bindingsV2Sha256(bindings), bindingFormatVersion: 2, bindingCount: 2 }]);
    assert.deepEqual(result.approvedChecks!.checks.map((check) => [check.bindingId, check.bindingSha256]), [["first-journey", bindingV2Sha256(bindings[0]!)], ["second-journey", bindingV2Sha256(bindings[1]!)]]);
    assert.deepEqual(made.approvedChecks, result.approvedChecks);
    // The scenario ran and matched, as an observation; the approved checks neither raise nor lower that.
    assert.equal(result.verdictBasis.observed, "passed");
    assert.equal(result.verdict, "unverified");
    assert.equal(result.coverage.requirements.verified, 0);
    assert.equal(result.executionStatus, "completed");
    assert.equal("endedEarly" in result, false);
    assert.doesNotMatch(text + readFileSync(path.join(dir, "remote-run.json"), "utf8"), /"(trusted|verdictsTrusted)":\s*true/);
    const outcomes = result.approvedChecks!.checks.map((check) => [check.outcome, check.reason, check.contradictionSeen, check.observedValue]);
    const journey = requests.filter((request) => request.includes("/journey/"));
    if (can) {
      // The first journey is as approved. The second finds one purchase already made: a precondition is unmet,
      // which says nothing of the requirement and is no failure. The first carries the number it read; the second
      // carries none, not even the one its unmet condition showed.
      assert.deepEqual(outcomes, [["verified", undefined, false, "100"], ["unverified", "condition-not-met", false, undefined]]);
      assert.equal(result.approvedChecks!.standing, "unverified");
      assert.deepEqual(result.approvedChecks!.counts, { total: 2, verified: 1, failed: 0, unverified: 1 });
      assert.equal(journey.filter((request) => request === "POST /journey/purchase").length, 1, "the application took one purchase, the first check's");
    } else {
      // No other browser is tried: the checks say nothing, and nothing of theirs reached the application.
      assert.deepEqual(outcomes, [["unverified", "browser-not-had", false, undefined], ["unverified", "browser-not-had", false, undefined]]);
      assert.deepEqual(journey, []);
      assert.notEqual(result.verdict, "errored");
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// ---- a page inventory after an approved check's journey ---------------------------------

/** A run of the two checks above against `baseUrl`, signed here: the request, its approvals and the signed set, as files are made of them. */
function signedRun(baseUrl: string, now: Date) {
  const raw = {
    requestVersion: 1,
    runId: RUN,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    target: { baseUrl: `${baseUrl}/`, allowedHosts: [new URL(baseUrl).host] },
    criteria: [snapshotOf(RULES), snapshotOf(JOURNEY)],
    limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 10 },
  };
  const common = (snapshot: { id: string; sha256: string }) => ({ keyId: KEY_ID, workspaceId: WORKSPACE, projectId: PROJECT, runId: RUN, targetOrigin: new URL(baseUrl).origin, scopeSha256: scopeSha256(raw as never), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, issuedAt: new Date(now.getTime() - 60_000).toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  const approvals = raw.criteria.map((snapshot) => {
    const statement = { approvalVersion: 1 as const, ...common(snapshot), approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt };
    return { ...statement, signature: signed(signedStatement(statement)) };
  });
  const bindings = [bound("first-journey"), bound("second-journey")];
  const statement = { bindingApprovalVersion: 1 as const, ...common(snapshotOf(JOURNEY)), bindingFormatVersion: 2, bindingCount: 2, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z" };
  const checks = { statements: [{ ...statement, signature: signed(signedBindingStatement(statement)) }], bindings };
  return { raw, approvals, bindings, checks };
}
/** A run's result and record, without what differs from one run to the next by time alone, and with the stand-in's port, which is another each time, as one word. */
const timeless = (dir: string, baseUrl: string) => ["result.json", "remote-run.json"].map((name) => JSON.stringify(JSON.parse(readFileSync(path.join(dir, name), "utf8")), (key, value) => (/^(durationMs|atMs|startedAt|finishedAt|endedAt|at)$/.test(key) ? "(time)" : value), 2).replaceAll(new URL(baseUrl).host, "(target)")).join("\n");

test("an inventory after an approved check's journey is taken in that journey's context and written by the command, bound to the run and the check, with none of what the check came to; the result is the same with it and without it", { timeout: 480_000 }, async () => {
  const dir = mkdtempSync(path.join(ownTemporary, "inventory-"));
  const servers: Server[] = [];
  try {
    // Without it: as the run is carried out today.
    const plain = await app();
    servers.push(plain.server);
    const now = new Date();
    const plainRun = signedRun(plain.baseUrl, now);
    const run = authoriseForExecution(admitRemoteRun(plainRun.raw, now, { allowLocalTarget: true }), plainRun.approvals, trusted, { expected: { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT }, ledger: memoryLedger(), now });
    const plainOut = path.join(dir, "plain");
    await runRemote({ run, recording, outDir: plainOut, approvedSets: authoriseBindingsOfEitherVersion(run, plainRun.checks, trusted, now) });

    // With it, by the command, after the first check: the journey that buys.
    const shop = await app();
    servers.push(shop.server);
    const made = signedRun(shop.baseUrl, now);
    const file = (name: string, value: unknown) => (writeFileSync(path.join(dir, name), JSON.stringify(value)), path.join(dir, name));
    const inventoryFile = path.join(dir, "inventory.json");
    const withOut = path.join(dir, "with");
    const ledger = mkdtempSync(path.join(dir, "ledger-"));
    const argv = [
      "--import", "tsx", path.resolve(import.meta.dirname, "../src/cli.ts"), "run-remote", file("request.json", made.raw),
      "--approvals", file("approvals.json", made.approvals),
      "--authority-keys", file("keys.json", { keys: [{ keyId: KEY_ID, publicKeyPem: controlPlane.publicKey.export({ type: "spki", format: "pem" }).toString() }] }),
      "--expect-run", RUN, "--expect-workspace", WORKSPACE, "--expect-project", PROJECT,
      "--ledger", ledger, "--recording", file("recording.json", recording), "--out", withOut, "--allow-local-target",
      "--approved-checks", file("checks.json", made.checks),
      "--inventory-after", "first-journey", "--inventory-paths", "/journey/account,/journey/buy", "--inventory-out", inventoryFile,
    ];
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: ownTemporary, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "" };
    const done = await promisify(execFile)(process.execPath, argv, { env, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (ran) => ({ code: 0, text: ran.stdout + ran.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );
    assert.equal(done.code, 0, done.text);
    // The record and the result: the same as without it, but for how long things took.
    assert.equal(timeless(withOut, shop.baseUrl), timeless(plainOut, plain.baseUrl));

    if (can) {
      // The application took one purchase, the first check's, and was asked for the two pages once each, after it.
      const purchase = shop.requests.indexOf("POST /journey/purchase");
      assert.equal(shop.requests.filter((request) => request === "POST /journey/purchase").length, 1);
      const pagesAfter = shop.requests.slice(purchase);
      assert.ok(pagesAfter.includes("GET /journey/account") && pagesAfter.includes("GET /journey/buy"));
      // The file: an inventory and what it was taken after, readable by its owner alone, bound by its hash.
      const text = readFileSync(inventoryFile, "utf8");
      assert.equal(statSync(inventoryFile).mode & 0o777, 0o600);
      const inventory = JSON.parse(text) as PageInventory;
      assert.deepEqual(Object.keys(inventory), ["origin", "afterJourney", "pages", "sha256"]);
      assert.deepEqual(inventory.afterJourney, { runId: RUN, bindingId: "first-journey", bindingSha256: bindingV2Sha256(made.bindings[0]!) });
      assert.equal(inventory.origin, new URL(shop.baseUrl).origin);
      assert.equal(inventory.sha256, pageInventorySha256(inventory));
      // Taken after the purchase, in its context: the balance and the count are there, as numbers, written as signs.
      const listed = inventory.pages.map((page) => [page.path, page.notTaken, page.elements.map((element) => (element.locator.by === "testid" ? `testid:${element.locator.value}` : `${element.locator.role}:${element.locator.name}`))]);
      assert.deepEqual(listed, [["/journey/account", undefined, ["testid:balance", "testid:count"]], ["/journey/buy", undefined, ["button:Buy"]]]);
      // None of what the check came to, expected, read or typed: no outcome, no value, no expected value, no key.
      assert.doesNotMatch(JSON.stringify({ ...inventory, sha256: "" }), /\b100\b|verified|failed|outcome|observed|expected|fixture|typed|value shown/);
      assert.ok(inventory.pages.every((page) => !/\d/.test(page.title + page.elements.map((element) => element.nearbyText).join(""))), text);
      // What is printed: counts, fixed words and the hash.
      assert.match(done.text, /^Inventory of 2 pages, taken after the approved check's journey, in the context it ran in, with no model\. It is not evidence and establishes nothing\.$/m);
      assert.match(done.text, new RegExp(`^inventory sha256 ${inventory.sha256}$`, "m"));
      assert.doesNotMatch(done.text, /\/journey\/|first-journey/);
    } else {
      assert.match(done.text, /^No inventory was taken after the journey: the browser that can reach nothing but the target could not be had\. Nothing was written to the inventory's file\.$/m);
      assert.ok(!existsSync(inventoryFile));
      assert.deepEqual(shop.requests.filter((request) => request.includes("/journey/")), []);
    }

    // After the second check, whose journey finds a purchase already made and does not run to its end: no inventory, and the result is the same.
    const again = await app();
    servers.push(again.server);
    const second = signedRun(again.baseUrl, now);
    const secondRun = authoriseForExecution(admitRemoteRun(second.raw, now, { allowLocalTarget: true }), second.approvals, trusted, { expected: { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT }, ledger: memoryLedger(), now });
    const handed: (PageInventory | { readonly notTaken: InventoryNotTaken })[] = [];
    const secondOut = path.join(dir, "second");
    await runRemote({ run: secondRun, recording, outDir: secondOut, approvedSets: authoriseBindingsOfEitherVersion(secondRun, second.checks, trusted, now), inventoryAfter: { bindingId: "second-journey", paths: ["/journey/account"], taken: (taken) => void handed.push(taken) } });
    assert.deepEqual(handed, [{ notTaken: can ? "journey-not-completed" : "browser-not-had" }]);
    assert.equal(timeless(secondOut, again.baseUrl), timeless(plainOut, plain.baseUrl));
    assert.equal(again.requests.filter((request) => request === "GET /journey/account").length, plain.requests.filter((request) => request === "GET /journey/account").length);
  } finally {
    for (const server of servers) (server.closeAllConnections(), server.close());
  }
});

// ---- a check carried out after an approved journey (stage 2: carried out with its journey) -----

/** A run of the journey alone, or of the journey and the check after it, against `baseUrl`, signed here. */
function pairRun(baseUrl: string, now: Date, withRead: boolean, ids: { journeyId?: string; readId?: string } = {}) {
  const made = pairOf({ prefix: "/pair", ...ids });
  const snapshot = snapshotOf({ id: made.snapshotId, content: made.criteria });
  const raw = { requestVersion: 1, runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT, target: { baseUrl: `${baseUrl}/`, allowedHosts: [new URL(baseUrl).host] }, criteria: [snapshotOf(RULES), snapshot], limits: { maxUsd: 0, maxScenarios: 5, maxMinutes: 10 } };
  const common = (of: { id: string; sha256: string }) => ({ keyId: KEY_ID, workspaceId: WORKSPACE, projectId: PROJECT, runId: RUN, targetOrigin: new URL(baseUrl).origin, scopeSha256: scopeSha256(raw as never), snapshotId: of.id, snapshotSha256: of.sha256, issuedAt: new Date(now.getTime() - 60_000).toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  const approvals = raw.criteria.map((of) => {
    const statement = { approvalVersion: 1 as const, ...common(of), approvedBy: of.approvedBy, approvedAt: of.approvedAt };
    return { ...statement, signature: signed(signedStatement(statement)) };
  });
  const bindings = withRead ? [made.journey, made.read] : [made.journey];
  const statement = { bindingApprovalVersion: 1 as const, ...common(snapshot), bindingFormatVersion: 2, bindingCount: bindings.length, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: "owner-a@releaseproof.test", approvedAt: "2026-11-21T10:00:00Z" };
  const run = authoriseForExecution(admitRemoteRun(raw, now, { allowLocalTarget: true }), approvals, trusted, { expected: { runId: RUN, workspaceId: WORKSPACE, projectId: PROJECT }, ledger: memoryLedger(), now });
  const approvedSets = authoriseBindingsOfEitherVersion(run, { statements: [{ ...statement, signature: signed(signedBindingStatement(statement)) }], bindings }, trusted, now);
  return { run, approvedSets, made };
}

test("a run handed a signed set of a journey and the check after it carries the journey out once, as it does alone, and the check after it in the journey's browser, whatever the order of their ids", { timeout: 480_000 }, async () => {
  const servers: Server[] = [];
  try {
    const outcomes = async (withRead: boolean, ids: { journeyId?: string; readId?: string } = {}) => {
      const stand = await app();
      servers.push(stand.server);
      const now = new Date();
      const { run, approvedSets, made } = pairRun(stand.baseUrl, now, withRead, ids);
      // The set is the signed set: the check after the journey stands with it.
      assert.deepEqual(approvedSets.map((set) => set.bindings.length), [withRead ? 2 : 1]);
      const dir = mkdtempSync(path.join(ownTemporary, withRead ? "pair-" : "journey-"));
      // As the command calls it: the run's own function carries each check out, and nothing stands in for it.
      await runRemote({ run, recording, outDir: dir, approvedSets });
      const result = JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")) as RemoteResult;
      assert.equal(result.verdictsTrusted, false);
      assert.equal(result.approvedChecks!.trusted, false);
      const checks = result.approvedChecks!.checks.map((check) => [check.bindingId, check.bindingSha256, check.outcome, check.reason, check.observedValue]);
      return { checks, counts: result.approvedChecks!.counts, standing: result.approvedChecks!.standing, requests: stand.requests.filter((request) => request.startsWith("GET /pair/") || request.startsWith("POST /pair/")), made, text: readFileSync(path.join(dir, "result.json"), "utf8") + readFileSync(path.join(dir, "remote-run.json"), "utf8") };
    };
    const alone = await outcomes(false);
    const journeyHash = bindingV2Sha256(alone.made.journey);
    // The journey: what it comes to alone, it comes to with the check after it in its set.
    const journey = can ? ["pair-journey", journeyHash, "verified", undefined, "100"] : ["pair-journey", journeyHash, "unverified", "browser-not-had", undefined];
    assert.deepEqual(alone.checks, [journey]);
    for (const ids of [{}, { journeyId: "z-journey", readId: "a-read" }]) {
      const both = await outcomes(true, ids);
      const [journeyId, readId] = [both.made.journey.id, both.made.read.id];
      const named = (row: unknown[]) => [journeyId, bindingV2Sha256(both.made.journey), ...row.slice(2)];
      // The check after the journey: carried out after it, in its browser, whichever id comes first; or, where no
      // browser can be had, it says so too, and nothing of it is asked.
      const read = can ? [readId, bindingV2Sha256(both.made.read), "verified", undefined, "129"] : [readId, bindingV2Sha256(both.made.read), "unverified", "browser-not-had", undefined];
      assert.deepEqual(new Map(both.checks.map((check) => [check[0], check])), new Map([[journeyId, named(journey)], [readId, read]]));
      assert.deepEqual(both.counts, can ? { total: 2, verified: 2, failed: 0, unverified: 0 } : { total: 2, verified: 0, failed: 0, unverified: 2 });
      assert.equal(both.standing, can ? "all-verified" : "unverified");
      // What the application was asked is the journey's, request for request (its fixture once, its purchase once,
      // its pages as often), and after it the check's reads, all of them reads.
      assert.deepEqual(both.requests.slice(0, alone.requests.length), alone.requests);
      const after = both.requests.slice(alone.requests.length);
      if (can) {
        assert.equal(both.requests.filter((request) => request === "POST /pair/fixture").length, 1);
        assert.equal(both.requests.filter((request) => request === "POST /pair/purchase").length, 1);
        assert.ok(after.length >= 2 && after.every((request) => request === "GET /pair/account"), JSON.stringify(after));
      } else assert.deepEqual(both.requests, []);
      assert.doesNotMatch(both.text, /"(trusted|verdictsTrusted)":\s*true/);
    }
  } finally {
    for (const server of servers) (server.closeAllConnections(), server.close());
  }
});
