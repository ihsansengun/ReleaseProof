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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { authoriseForExecution, memoryLedger, scopeSha256, signedStatement, type TrustedKeys } from "../src/remote/authority.ts";
import { signedBindingStatement } from "../src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, interpretationOf } from "../src/remote/binding-v2.ts";
import { namespaceCommand } from "../src/remote/isolated.ts";
import { admitRemoteRun, sha256Hex } from "../src/remote/request.ts";
import type { RemoteResult } from "../src/remote/result.ts";
import { RemoteRecording, runRemote } from "../src/remote/run.ts";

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
 */
async function app(): Promise<{ baseUrl: string; server: Server; requests: string[] }> {
  const held = { balance: 0, count: 0 };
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
