// RPAI-33 part c1: an approved check carried out in the browser that can reach nothing but the target, with what
// it sends held by the engine and let go through the network checkpoint. Stand-in applications made here, on
// this machine; no model. One part of the engine calls it, for the approved checks of a remote run that was given
// signed sets, and a test below holds a tripwire on that.
//
// Whether such a browser can be had depends on the machine. Where it can, these tests carry checks out in it.
// Where it cannot, they show that the check says nothing and asks nothing of the application.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { Binding } from "../src/remote/binding.ts";
import { BindingV2, interpretationOf } from "../src/remote/binding-v2.ts";
import { carryOutCheck, CHECK_LIMITS, fixtureKey, UNVERIFIED_REASONS } from "../src/remote/check.ts";
import { certificateFor, CHECKPOINT_LIMITS, CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES, type CheckpointNote } from "../src/remote/checkpoint.ts";
import { BROWSER_OWN_NAMES, namespaceCommand } from "../src/remote/isolated.ts";
import { afterJourneyMs, carryOutProtectedCheck, chargedToReadAlone, notAccounted, readAfterMs, type NetworkCounts, type ProtectedCheckOptions, type ProtectedCheckRecord } from "../src/remote/protected-check.ts";
import { afterJourneyInventory, type InventoryPage } from "../src/remote/inventory.ts";
import { comparedForm, JOURNEY_VALUE_LONGEST, journeyValueTest } from "../src/remote/journey-values.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { pairOf, sealed } from "./read-after-journey-pair.ts";

const can = namespaceCommand() !== undefined;
const required = process.env.RELEASEPROOF_REQUIRE_ISOLATION === "1";
test("where a protected browser is to be shown, it can be had", { skip: required ? false : "not asked for here" }, () => assert.equal(can, true));

// Everything these tests write is in a directory of their own, so that what is left behind can be counted.
const ownTemporary = mkdtempSync(path.join(tmpdir(), "rpc-"));
process.env.TMPDIR = ownTemporary;
after(() => rmSync(ownTemporary, { recursive: true, force: true }));
const leftBehind = () => readdirSync(ownTemporary).filter((name) => name.startsWith("rp-check-") || name.startsWith("rp-isolated-"));
/** Processes started from this one, however far down. */
const started = () => {
  const parents = new Map<number, number>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {}
  }
  const mine = (pid: number): boolean => {
    for (let at = parents.get(pid), hops = 0; at !== undefined && at > 1 && hops < 64; at = parents.get(at), hops += 1) if (at === process.pid) return true;
    return false;
  };
  return [...parents.keys()].filter(mine).length;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- a stand-in application ----------------------------------------------------

type Ledger = { balance: number; count: number; requests: string[]; marked: number };
type Extra = { account?: string; buy?: string; purchase?: (ledger: Ledger) => void; more?: (key: string, request: IncomingMessage, response: ServerResponse, ledger: Ledger) => boolean };
/** An account with a balance, a page to buy on, and a purchase that adds 100 to the balance. The address has something in it nobody else is to see. */
const TOKEN = "tok-5f1d-not-for-reports";
async function app(extra: Extra = {}, secure?: { key: string; cert: string }): Promise<{ baseUrl: string; server: Server; ledger: Ledger }> {
  const ledger: Ledger = { balance: 0, count: 0, requests: [], marked: 0 };
  const page = (body: string) => `<html><body style="margin:0">${body}</body></html>`;
  const answer = (request: IncomingMessage, response: ServerResponse) => {
    request.resume();
    request.on("end", () => {
      ledger.requests.push(`${request.method} ${request.url}`);
      if (request.headers[CHECKPOINT_MARK_HEADER] !== undefined) ledger.marked += 1;
      const key = `${request.method} ${(request.url ?? "/").split("?")[0]}`;
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(page(body));
      if (extra.more?.(key, request, response, ledger)) return;
      if (key === `GET /${TOKEN}/account`) return void html(`<p data-testid="balance">${ledger.balance}</p><p data-testid="count">${ledger.count}</p>${extra.account ?? ""}`);
      if (key === `GET /${TOKEN}/buy`) return void html(extra.buy ?? `<button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>`);
      if (key === `POST /${TOKEN}/purchase`) {
        (extra.purchase ?? ((held) => void ((held.balance += 100), (held.count += 1))))(ledger);
        return void response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      }
      if (key === "POST /fixture") return void response.writeHead(200, { "content-type": "application/json" }).end("{}");
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    });
  };
  // Over https the application has a name, as an application has: the certificate is for it.
  const server: Server = secure ? (createSecureServer(secure, answer) as unknown as Server) : createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, secure ? "localhost" : "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { baseUrl: secure ? `https://localhost:${port}` : `http://127.0.0.1:${port}`, server, ledger };
}
/** A key and a certificate for the name the secure stand-in answers to, made here: an authority of the application's owner. */
function ownAuthority(name = "localhost"): { key: string; cert: string } {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  const cert = `-----BEGIN CERTIFICATE-----\n${certificateFor(name, key, 60 * 60_000).toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`;
  return { key: key.export({ type: "pkcs8", format: "pem" }) as string, cert };
}
const close = (server: Server) => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve())));

// ---- a binding -----------------------------------------------------------------

const testid = (value: string) => ({ by: "testid" as const, value });
const reading = (id: string) => ({ path: `/${TOKEN}/account`, locator: testid(id), valueKind: "number" as const, unit: "plain" as const });
const see = (id: string, value: string) => ({ kind: "see" as const, reading: reading(id), expected: { from: "literal" as const, value } });
/**
 * "After a purchase the balance is 100": the count and the balance before, the purchase, its witness, the balance
 * after. Of format version 2, with a drawing time of one second, for a criteria text of one plain line, and with
 * the hash of the text this engine renders for it, as an approver would have signed it.
 */
function bound(change: Record<string, unknown> = {}): { binding: BindingV2; criteria: string } {
  const criteria = "100 is the value shown when the journey is done.";
  const made = BindingV2.parse({
    formatVersion: 2,
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [],
    safeguardVersion: 1,
    drawing: { within: 1 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
    id: "balance-after-purchase",
    snapshotId: "criteria-1",
    snapshotSha256: sha256Hex(criteria),
    quote: { start: 0, end: criteria.length },
    locale: "en-GB",
    timezone: "Europe/London",
    background: [],
    tolerated: [],
    settling: { within: 1, readings: 3 },
    setup: { kind: "fresh-browser" },
    steps: [
      see("count", "0"),
      see("balance", "0"),
      { kind: "open", path: `/${TOKEN}/buy` },
      { kind: "act", path: `/${TOKEN}/buy`, locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: `/${TOKEN}/purchase` } },
      see("count", "1"),
    ],
    observation: reading("balance"),
    expected: { start: 0, end: 3, value: "100" },
    ...change,
  });
  // (A binding no text can be rendered for stays as it is: it is refused for that, or for what kept it from being rendered.)
  const rendered = interpretationOf(made, criteria);
  return { binding: rendered.ok ? BindingV2.parse({ ...made, interpretationSha256: rendered.sha256 }) : made, criteria };
}
const carry = (baseUrl: string, change: Record<string, unknown> = {}, runId = "run-1") => carryOutProtectedCheck({ baseUrl, runId, ...bound(change) });

const NONE: NetworkCounts = { forwarded: 0, "refused-unmarked": 0, "refused-origin": 0, "refused-browser-own": 0, "refused-reused": 0, "refused-upgrade": 0, "refused-malformed": 0, "upstream-failed": 0 };
/** The counts with what may be there in any check put to nothing: what was forwarded, and the browser's own asking after its maker's services. */
const butOrdinary = (counts: NetworkCounts): NetworkCounts => ({ ...counts, forwarded: 0, "refused-browser-own": 0 });
/** What a record may hold: fixed words and numbers. Nothing of any request. */
function holdsNothingOfARequest(record: ProtectedCheckRecord, baseUrl: string) {
  const text = JSON.stringify(record);
  for (const kept of [TOKEN, "/account", "/purchase", "/buy", new URL(baseUrl).host, new URL(baseUrl).port, CHECKPOINT_MARK_HEADER]) assert.equal(text.includes(kept), false, `the record holds ${kept}`);
  assert.deepEqual(Object.keys(record).filter((key) => !["bindingId", "bindingSha256", "outcome", "reason", "refused", "contradictionSeen", "expected", "observedValue", "finalReadings", "stepsDone", "writesCounted", "requestsSeen", "readsGivenUp", "lastWriteAfterMs", "durationMs", "network"].includes(key)), []);
  if (record.network) assert.deepEqual(Object.keys(record.network).sort(), [...CHECKPOINT_OUTCOMES].sort());
}

// ---- a page inventory after the journey ----------------------------------------

/** What the inventory after the journey is told came of it. */
type InventoryAnswer = Parameters<NonNullable<ProtectedCheckOptions["afterJourney"]>["read"]>[0];
/**
 * The check, with an inventory of `paths` asked for after its journey, looked at and put together by the
 * inventory's own functions (as a run does): the record, every answer the inventory was given, and the inventory.
 */
async function carryWithInventory(baseUrl: string, paths: string[], change: Record<string, unknown> = {}, runId = "run-1") {
  const answers: InventoryAnswer[] = [];
  const inventory = afterJourneyInventory(baseUrl, paths, { runId, bindingId: "balance-after-purchase", bindingSha256: "b".repeat(64) });
  const record = await carryOutProtectedCheck({ baseUrl, runId, ...bound(change), afterJourney: { paths: inventory.paths, pageLimitMs: inventory.pageLimitMs, mostMs: inventory.mostMs, timeLeftMs: () => Number.POSITIVE_INFINITY, look: inventory.look, read: (answer) => void answers.push(answer) } });
  const answer = answers[0];
  return { record, answers, taken: answer !== undefined && "pages" in answer ? inventory.assemble(answer.pages) : undefined };
}
/**
 * The check, with a fixture whose answer is `fixture` (the values its journey used), and an inventory after it of
 * the stand-in pages given: each a body, or a body with a title of its own.
 */
async function afterAFixture(fixture: Record<string, unknown>, pages: Record<string, string | { title: string; body: string }>) {
  const { baseUrl, server, ledger } = await app(
    withReceipt({
      more: (key, _request, response) => {
        if (key === "POST /fixture") return (response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fixture)), true);
        const name = key.startsWith(`GET /${TOKEN}/`) ? key.slice(`GET /${TOKEN}/`.length) : undefined;
        const page = name === undefined ? undefined : pages[name];
        if (page === undefined) return false;
        const [title, body] = typeof page === "string" ? ["T", page] : [page.title, page.body];
        return (response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0">${body}</body></html>`), true);
      },
    }),
  );
  try {
    const carried = await carryWithInventory(baseUrl, Object.keys(pages).map((name) => `/${TOKEN}/${name}`), { setup: { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' } });
    return { ...carried, requests: [...ledger.requests] };
  } finally {
    await close(server);
  }
}
/** A record, without what differs from one carrying out to the next by time alone: how long things took, and the browser's own asking after its maker's services. */
const untimed = (record: ProtectedCheckRecord) => {
  const { durationMs: _took, lastWriteAfterMs: _last, finalReadings, network, ...rest } = record;
  return { ...rest, finalReadings: finalReadings.map(({ afterMs: _at, ...reading }) => reading), network: network === undefined ? undefined : { ...network, "refused-browser-own": 0 } };
};
/**
 * The stand-in application, with a purchase that also hands the browser a cookie, and a receipt page that
 * thanks a browser holding it and asks any other to sign in: what a page behind a sign-in is to a journey.
 */
const withReceipt = (more: Extra = {}): Extra => ({
  ...more,
  more: (key, request, response, ledger) => {
    if (key === `POST /${TOKEN}/purchase`) {
      (more.purchase ?? ((held) => void ((held.balance += 100), (held.count += 1))))(ledger);
      response.writeHead(200, { "content-type": "application/json", "set-cookie": "bought=yes; Path=/; HttpOnly; SameSite=Strict" }).end('{"ok":true}');
      return true;
    }
    if (key === `GET /${TOKEN}/receipt`) {
      const bought = /(^|;\s*)bought=yes(;|$)/.test(request.headers.cookie ?? "");
      response.writeHead(200, { "content-type": "text/html" }).end(`<html><head><title>Receipt</title></head><body>${bought ? '<p data-testid="thanks">Thank you for your order</p>' : '<p data-testid="sign-in">Please sign in</p>'}</body></html>`);
      return true;
    }
    return more.more?.(key, request, response, ledger) ?? false;
  },
});
const listedOn = (page: InventoryPage) => page.elements.map((element) => (element.locator.by === "testid" ? `testid:${element.locator.value}` : `${element.locator.role}:${element.locator.name}`));
/**
 * Sends one request the engine never let go straight to the checkpoint of the check under way, as a browser
 * sending something by itself does: it is refused there, and counted. Nothing of it reaches the application.
 */
const unmarkedToCheckpoint = (baseUrl: string, at = `/${TOKEN}/late`) => {
  const [checkpointDirectory] = readdirSync(ownTemporary).filter((name) => name.startsWith("rp-check-"));
  const host = new URL(baseUrl).host;
  connect(path.join(ownTemporary, checkpointDirectory!, "c.sock"))
    .on("error", () => {})
    .end(`GET ${baseUrl}${at} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
};

// ---- in the protected browser --------------------------------------------------

describe("a check in the browser that can reach nothing but the target", { skip: can ? false : "this machine does not let such a browser be made; see the tests of the refusal" }, () => {
  test("it is carried out and verified, every request let go through the checkpoint and none unaccounted", async () => {
    const { baseUrl, server, ledger } = await app();
    const [processes, written] = [started(), leftBehind().length];
    const said: string[] = [];
    const [log, error] = [console.log, console.error];
    console.log = console.error = (...parts: unknown[]) => void said.push(parts.join(" "));
    let record: ProtectedCheckRecord;
    try {
      record = await carry(baseUrl);
    } finally {
      [console.log, console.error] = [log, error];
      await close(server);
    }
    assert.equal(record.outcome, "verified", JSON.stringify(record));
    assert.equal(ledger.count, 1);
    // All of it went through the checkpoint, each with the engine's mark, and the application was shown no mark.
    assert.ok(record.network);
    assert.deepEqual(butOrdinary(record.network), NONE);
    assert.equal(record.network.forwarded, ledger.requests.length);
    assert.ok(record.network.forwarded > 0 && record.network.forwarded <= record.requestsSeen);
    assert.equal(ledger.marked, 0);
    // Nothing of any request in what is given back, and nothing said aloud.
    holdsNothingOfARequest(record, baseUrl);
    assert.deepEqual(said, []);
    // And nothing left: no process, nothing written.
    await pause(300);
    assert.equal(started(), processes, "a process was left behind");
    assert.equal(leftBehind().length, written, "something written was left behind");
  });

  test("every request is accounted for as a page is left: nothing reaches the application that the engine did not let go, and a check is verified only with nothing unaccounted", async () => {
    // The account page sends a request, some time after it loads, that the application cuts off. The moments
    // fall about where the engine leaves the page it has held, which is where a browser sends what the engine
    // is not told of (eval/investigations/unseen-requests). On this path that cannot reach the application:
    // what the engine was not shown bears no ticket and is refused at the checkpoint, and the refusal is counted
    // and ends the check. That refusal is shown, every time, by the test below ("what the browser sends that
    // the engine was never shown is stopped at the checkpoint"); a browser sends such a request by itself only
    // a few times in a thousand, so here it is rarely seen. What this test adds is the accounting across the
    // moments of leaving, whatever the engine was or was not told:
    //   - the application received no more than the checkpoint forwarded on a ticket of the engine's;
    //   - a check that ends verified is one in which the checkpoint refused nothing and nothing failed on the way.
    // It does not say that a request the application cuts off always ends the check: a read the engine let go
    // just as the page is left, whose failure is not learned before the page is gone, is an accounted request
    // whose answer was never seen (docs/design/NETWORK-CHECKPOINT.md).
    // (With a binding of the second format the held page is left a little over two seconds after it loads: its
    // drawing time and its settling time, a second each. The moments stand on both sides of that.)
    const moments = [1800, 1950, 2000, 2030, 2060, 2090, 2150, 2300];
    const runs: { after: number; asked: boolean; record: ProtectedCheckRecord; received: number }[] = [];
    for (const after of moments) {
      const { baseUrl, server, ledger } = await app({
        more: (key, request, response) => {
          if (key === `GET /${TOKEN}/account`) {
            response.writeHead(200, { "content-type": "text/html" }).end(`<html><body style="margin:0"><p data-testid="balance">100</p><p data-testid="count">0</p><script>setTimeout(() => fetch("/${TOKEN}/cut").catch(() => {}), ${after})</script></body></html>`);
            return true;
          }
          if (key === `GET /${TOKEN}/cut`) {
            request.socket.destroy();
            return true;
          }
          return false;
        },
      });
      try {
        const record = await carry(baseUrl, { steps: [see("count", "0")] }, `run-cut-${after}`);
        runs.push({ after, asked: ledger.requests.includes(`GET /${TOKEN}/cut`), record, received: ledger.requests.length });
      } finally {
        await close(server);
      }
    }
    for (const run of runs) {
      const said = `cut off ${run.after} ms after the page loaded: ${JSON.stringify(run.record)}`;
      assert.ok(run.record.network, said);
      // Whatever the application received, the checkpoint forwarded, on a ticket of the engine's. (No more: a
      // request the browser gives up as it is connected is forwarded and never received.)
      assert.ok(run.received <= run.record.network.forwarded, said);
      // A check that is verified is one in which nothing was refused and nothing failed on the way.
      if (run.record.outcome === "verified") assert.deepEqual(butOrdinary(run.record.network), NONE, said);
      // And where the engine learned that the request failed, it gave no verdict.
      if (run.record.network["upstream-failed"] > 0 || run.record.network["refused-unmarked"] > 0) assert.equal(run.record.outcome, "unverified", said);
    }
    console.log(`# as a page is left: ${runs.map((run) => `${run.after} ms ${run.asked ? "asked" : "not asked"}, ${run.record.outcome}${run.record.reason ? ` (${run.record.reason})` : ""}, refused without a ticket ${run.record.network?.["refused-unmarked"] ?? "?"}`).join("; ")}`);
    // The page does send it in time in some run, or this test has not seen what it is for.
    assert.ok(runs.some((run) => run.asked), `in no run was the request sent before the page was left: ${runs.map((run) => run.record.durationMs).join(", ")} ms`);
  });

  test("a binding of the first format is not carried out here either: no browser is started, and nothing is asked", async () => {
    const { baseUrl, server, ledger } = await app();
    const [processes, written] = [started(), leftBehind().length];
    try {
      const { binding, criteria } = bound();
      const first = Binding.parse({ ...Object.fromEntries(Object.entries(binding).filter(([name]) => name in Binding.shape)), formatVersion: 1 });
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-first-format", binding: first as never, criteria });
      assert.equal(record.outcome, "unverified");
      assert.equal(record.reason, "version-1-not-carried-out");
      // The proof that no browser was started: a record carries no network counts only where nothing was opened
      // for one. (The count of processes before and after would miss one that came and went.)
      assert.equal(record.network, undefined);
      assert.deepEqual(ledger.requests, []);
      assert.equal(started(), processes, "a process was started");
      assert.equal(leftBehind().length, written, "something was written");
    } finally {
      await close(server);
    }
  });

  test("a check carried out after a journey is not carried out here either: it is refused before its browser is started, and nothing is asked", async () => {
    const { baseUrl, server, ledger } = await app();
    const [processes, written] = [started(), leftBehind().length];
    try {
      const { read, criteria } = pairOf({ prefix: `/${TOKEN}` });
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-after-a-journey", binding: read, criteria });
      assert.equal(record.outcome, "unverified");
      assert.equal(record.reason, "binding-refused");
      assert.deepEqual(record.refused, ["it is carried out only after its journey, in its browser"]);
      // No browser was started and no checkpoint opened for it: its record carries no network counts.
      assert.equal(record.network, undefined);
      assert.deepEqual(ledger.requests, []);
      assert.equal(started(), processes, "a process was started");
      assert.equal(leftBehind().length, written, "something was written");
    } finally {
      await close(server);
    }
  });

  test("an application that does not do what the criteria say is failed, as before", async () => {
    const { baseUrl, server, ledger } = await app({ purchase: (held) => void (held.count += 1) });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "failed", JSON.stringify(record));
      assert.equal(record.contradictionSeen, true);
      assert.equal(ledger.count, 1);
      assert.deepEqual(butOrdinary(record.network!), NONE);
      holdsNothingOfARequest(record, baseUrl);
    } finally {
      await close(server);
    }
  });

  test("what the browser sends that the engine was never shown is stopped at the checkpoint, and the check says nothing", async () => {
    // A page may tell the browser to load another page ahead of time. The browser does that from where no page
    // event shows it: the engine neither sees it nor lets it go. Without the checkpoint it would reach the
    // application unseen. With it, it is refused there, and a check that would have been verified is not.
    const ahead = `<script type="speculationrules">{"prerender":[{"urls":["/${TOKEN}/ahead"]}],"prefetch":[{"urls":["/${TOKEN}/ahead-too"]}]}</script>`;
    const { baseUrl, server, ledger } = await app({ account: ahead });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      assert.equal(record.reason, "request-not-accounted");
      assert.ok(record.network!["refused-unmarked"] > 0);
      // A check that lost its verdict lost the value it stood on with it.
      assert.equal("observedValue" in record, false);
      // The application never heard of it.
      assert.deepEqual(ledger.requests.filter((line) => line.includes("ahead")), []);
      holdsNothingOfARequest(record, baseUrl);
      // The same page with nothing loaded ahead is verified: it is that, and nothing else, that made the difference.
      assert.equal(ledger.count, 1);
    } finally {
      await close(server);
    }
  });

  test("a page that asks for something on another host is kept from it by the engine, as before, and that is no unaccounted request", async () => {
    const other = createServer((_request, response) => response.writeHead(200).end("x"));
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { baseUrl, server } = await app({ account: `<img alt="" src="http://127.0.0.1:${(other.address() as AddressInfo).port}/pixel.png">` });
    let reached = 0;
    other.on("request", () => void (reached += 1));
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.equal(reached, 0);
    } finally {
      await close(server);
      await close(other);
    }
  });

  test("a request the browser sends a second time by itself, with what the engine let the first go on, is refused before the application sees it", async () => {
    // The purchase asks for a password. The page gives one in its script, so the browser, told no, sends the
    // request again by itself with the password: the engine is told of one request and of one answer. What it
    // put on the first is on the second. And the page makes a request that is seen and never sent, so that as
    // many were seen as went through. (The independent review of this part got "verified" this way, with the
    // purchase made by a request the engine never saw.)
    const again = `<button onclick="const x=new XMLHttpRequest();x.open('POST','/${TOKEN}/purchase',true,'u','p');x.onload=()=>{const c=new AbortController();fetch('/${TOKEN}/never',{signal:c.signal}).catch(()=>{});c.abort();location.reload()};x.send()">Buy</button>`;
    const { baseUrl, server, ledger } = await app({
      buy: again,
      more: (key, request, response, held) => {
        if (key !== `POST /${TOKEN}/purchase`) return false;
        if (request.headers.authorization === undefined) return (response.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end(), true);
        held.balance += 100;
        held.count += 1;
        return (response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'), true);
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      // The second sending never reached the application: one purchase request, without a password, and nothing bought.
      assert.deepEqual(ledger.requests.filter((line) => line.includes("/purchase")), [`POST /${TOKEN}/purchase`]);
      assert.equal(ledger.count, 0);
      assert.ok(record.network!["refused-reused"] > 0, JSON.stringify(record.network));
      holdsNothingOfARequest(record, baseUrl);
    } finally {
      await close(server);
    }
  });

  test("the same when the application says the request timed out and the browser tries again", async () => {
    let asked = 0;
    const { baseUrl, server } = await app({
      account: `<script>fetch('/${TOKEN}/slow')</script>`,
      more: (key, _request, response) => {
        if (key !== `GET /${TOKEN}/slow`) return false;
        asked += 1;
        // Once per connection kept open: the browser takes that for a connection gone stale, and asks again.
        return (response.writeHead(asked % 2 === 1 ? 408 : 200, { "content-type": "text/plain", connection: asked % 2 === 1 ? "close" : "keep-alive" }).end("x"), true);
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      // Whichever way the browser took it: nothing went through that the engine had not let go, once.
      assert.ok(record.network!.forwarded <= record.requestsSeen);
      if (record.reason === "request-not-accounted") assert.ok(record.network!["refused-reused"] > 0, JSON.stringify(record.network));
    } finally {
      await close(server);
    }
  });

  test("an answer that sends the browser on, within the target, is followed: the next request is one the engine saw coming", async () => {
    // The purchase answers by sending the browser on to another address of the application's, as many do.
    const { baseUrl, server, ledger } = await app({
      more: (key, _request, response, held) => {
        if (key === `POST /${TOKEN}/purchase`) {
          held.balance += 100;
          held.count += 1;
          return (response.writeHead(303, { location: `/${TOKEN}/done?n=1` }).end(), true);
        }
        if (key === `GET /${TOKEN}/done`) return (response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'), true);
        return false;
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.deepEqual(ledger.requests.filter((line) => line.includes("/done")), [`GET /${TOKEN}/done?n=1`]);
      assert.equal(record.network!.forwarded, ledger.requests.length);
    } finally {
      await close(server);
    }
  });

  test("a request that follows is let through once: the browser sending that one a second time by itself is refused too", async () => {
    // The purchase sends the browser on to itself, keeping its method; the request that follows is asked for a
    // password, which the page's script has given: the browser sends it again by itself. The engine saw one
    // request follow from the one it let go, and says yes for one. (Found by the second review, by taking the
    // "once" out.)
    const again = `<button onclick="const x=new XMLHttpRequest();x.open('POST','/${TOKEN}/purchase',true,'u','p');x.send()">Buy</button>`;
    let asked = 0;
    const { baseUrl, server, ledger } = await app({
      buy: again,
      more: (key, request, response, held) => {
        if (key !== `POST /${TOKEN}/purchase`) return false;
        asked += 1;
        if (asked === 1) return (response.writeHead(307, { location: `/${TOKEN}/purchase` }).end(), true);
        if (request.headers.authorization === undefined) return (response.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end(), true);
        held.balance += 100;
        held.count += 1;
        return (response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'), true);
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      // The one let go, and the one that followed it: two. The third, sent by the browser by itself, never arrived.
      assert.equal(ledger.requests.filter((line) => line.includes("/purchase")).length, 2);
      assert.equal(ledger.count, 0);
      assert.ok(record.network!["refused-reused"] > 0, JSON.stringify(record.network));
    } finally {
      await close(server);
    }
  });

  test("what the browser sends unseen to somewhere nobody knows makes the check say nothing; its own asking after its maker's services does not", async () => {
    // Loaded ahead of time from another host: never shown to the engine, refused at the checkpoint, and not a
    // name the browser is known to ask for by itself.
    const ahead = `<script type="speculationrules">{"prefetch":[{"urls":["http://somewhere-else.example/ahead"]}]}</script><a href="http://somewhere-else.example/ahead">x</a>`;
    const { baseUrl, server } = await app({ account: ahead });
    try {
      const record = await carry(baseUrl);
      // Whether this browser loads ahead from another host at all is its own affair. If it did, the check says nothing.
      if (record.network!["refused-origin"] > 0) assert.deepEqual([record.outcome, record.reason], ["unverified", "request-not-accounted"]);
      else assert.equal(record.outcome, "verified", JSON.stringify(record));
    } finally {
      await close(server);
    }
  });

  test("a check given up while its browser is still starting leaves nothing behind when it returns", async () => {
    const { baseUrl, server, ledger } = await app();
    // A tool for namespaces that takes its time: the check's own limit passes while the browser is being started.
    const slow = mkdtempSync(path.join(ownTemporary, "slow-"));
    const real = (process.env.PATH ?? "").split(":").map((directory) => path.join(directory, "unshare")).find((file) => existsSync(file))!;
    writeFileSync(path.join(slow, "unshare"), `#!/bin/sh\nif [ "$1" = "--user" ] && [ "$#" -gt 5 ]; then sleep 7; fi\nexec ${real} "$@"\n`);
    chmodSync(path.join(slow, "unshare"), 0o755);
    const path0 = process.env.PATH;
    const [processes, written] = [started(), leftBehind().length];
    process.env.PATH = [slow, ...(path0 ?? "").split(":")].join(":");
    try {
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), limitMs: 1 });
      assert.deepEqual([record.outcome, record.reason], ["unverified", "time-ran-out"]);
      // At the moment it returns: no process of its own, nothing written, and nothing asked of the application.
      assert.equal(started(), processes, "a process was left behind");
      assert.equal(leftBehind().length, written, "something written was left behind");
      assert.deepEqual(ledger.requests, []);
    } finally {
      process.env.PATH = path0;
      await close(server);
    }
  });

  test("a page that has something registered for being left, and sends nothing then, is left as a person leaves it and is verified", async () => {
    // As an ordinary framework does: it notes that the page is going, and sends nothing.
    const listens = `<script>for (const kind of ["pagehide", "unload", "visibilitychange", "freeze"]) { addEventListener(kind, () => { window.leaving = true }); document.addEventListener(kind, () => { window.leaving = true }) }</script>`;
    const { baseUrl, server } = await app({ account: listens, buy: `${listens}<button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>` });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
    } finally {
      await close(server);
    }
  });

  const beacon = `navigator.sendBeacon('/${TOKEN}/left', 'x')`;
  for (const [how, sends] of [
    ["a beacon", beacon],
    ["a request that outlives the page", `fetch('/${TOKEN}/left', { method: 'POST', keepalive: true, body: 'x' })`],
    ["an ordinary request", `fetch('/${TOKEN}/left', { method: 'POST', body: 'x' })`],
    ["a read that outlives the page, of an address the application acts on", `fetch('/${TOKEN}/left?do=1', { keepalive: true })`],
  ].map(([how, send]) => [how!, `<script>addEventListener("pagehide", () => { ${send} })</script>`]).concat([
    // Chromium now refuses `unload` listeners by default; the isolated browser is started so that it registers them,
    // however they are registered, and in a frame as in the page.
    ["a beacon, on unload", `<script>addEventListener("unload", () => { ${beacon} })</script>`],
    ["a beacon, on unload, as the window's own handler", `<script>window.onunload = () => { ${beacon} }</script>`],
    ["a beacon, on unload, as the page's body says", `<body onunload="${beacon}">`],
    ["a beacon, on unload, in a frame", `<iframe srcdoc="<script>addEventListener('unload', () => { ${beacon} })</script>"></iframe>`],
    ["a beacon, as the page is hidden", `<script>document.addEventListener("visibilitychange", () => { ${beacon} })</script>`],
  ]) as [string, string][]) {
    test(`a page that writes as it is left, by ${how}, never has its check verified or failed`, async () => {
      let left = 0;
      const { baseUrl, server } = await app({
        account: sends,
        more: (key, _request, response) => {
          if (!key.endsWith(`/${TOKEN}/left`)) return false;
          left += 1;
          return (response.writeHead(204).end(), true);
        },
      });
      try {
        const record = await carry(baseUrl);
        // A read the engine saw and let go is a read like any other. Anything else sent on leaving: the check says nothing.
        if (how.startsWith("a read")) {
          if (record.outcome !== "unverified") assert.deepEqual([record.network!.forwarded <= record.requestsSeen, left], [true, 0]);
        } else {
          assert.equal(record.outcome, "unverified", `${JSON.stringify(record)} (the application heard of it ${left} times)`);
          assert.ok(["uncounted-write", "request-not-accounted", "request-failed", "page-not-at-rest"].includes(record.reason!), record.reason);
          // And the application never heard of it: it was stopped, not only noticed.
          assert.equal(left, 0, "what the page sent as it was left reached the application");
          // As this browser library has it, what a page sends once it is being closed is not shown to the engine at
          // all: it is at the checkpoint that it stops. Held here, so that a library that begins to show it is noticed.
          if (record.reason === "request-not-accounted") assert.ok(record.network!["refused-unmarked"] > 0 && record.requestsSeen <= 9, JSON.stringify(record));
        }
        holdsNothingOfARequest(record, baseUrl);
      } finally {
        await close(server);
      }
    });
  }

  // ---- over https: the three parts together ----

  test("over https it is carried out and verified: the browser speaks to the checkpoint, and the checkpoint verifies the application", async () => {
    const authority = ownAuthority();
    const { baseUrl, server, ledger } = await app({}, authority);
    try {
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), applicationAuthorities: authority.cert });
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.equal(ledger.count, 1);
      assert.ok(record.network);
      assert.deepEqual(butOrdinary(record.network), NONE);
      assert.equal(record.network.forwarded, ledger.requests.length);
      assert.ok(record.network.forwarded > 0 && record.network.forwarded <= record.requestsSeen);
      assert.equal(ledger.marked, 0, "the application was shown the engine's mark");
      holdsNothingOfARequest(record, baseUrl);
    } finally {
      await close(server);
    }
  });

  test("over https a check that should fail fails, and nothing of a page that reaches for another origin gets there", async () => {
    const authority = ownAuthority();
    const wrong = await app({ purchase: (ledger) => void ((ledger.balance += 90), (ledger.count += 1)) }, authority);
    try {
      const record = await carryOutProtectedCheck({ baseUrl: wrong.baseUrl, runId: "run-1", ...bound(), applicationAuthorities: authority.cert });
      assert.equal(record.outcome, "failed", JSON.stringify(record));
      assert.equal(record.contradictionSeen, true);
    } finally {
      await close(wrong.server);
    }
    // The same name on another port is another origin: nothing is let go to it.
    // (Plain http from a secure page the browser does not send at all: the application there is not asked either.)
    const other = await app({}, authority);
    const plain = await app();
    const reaching = (to: string) => `<script>fetch(${JSON.stringify(`${to}/${TOKEN}/account`)}, { mode: "no-cors" }).catch(() => {})</script>`;
    const mixed = await app({ account: reaching(other.baseUrl) + reaching(plain.baseUrl) }, authority);
    try {
      const record = await carryOutProtectedCheck({ baseUrl: mixed.baseUrl, runId: "run-1", ...bound(), applicationAuthorities: authority.cert });
      // The engine holds such a request back itself, as it does over plain http, so nothing of it comes to the checkpoint.
      assert.ok(record.network, JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network), NONE);
      assert.equal(record.network.forwarded, mixed.ledger.requests.length);
      assert.equal(other.ledger.requests.length, 0, "a request reached another origin");
      assert.equal(plain.ledger.requests.length, 0, "a request reached another origin over plain http");
    } finally {
      await close(mixed.server);
      await close(other.server);
      await close(plain.server);
    }
  });

  test("over https an application the checkpoint cannot verify is asked nothing, and the check says nothing", async () => {
    const authority = ownAuthority();
    const another = ownAuthority();
    // Its certificate is from an authority the checkpoint was not given; and, apart from that, one this machine does not trust.
    for (const given of [another.cert, undefined]) {
      const { baseUrl, server, ledger } = await app({}, authority);
      try {
        const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), ...(given === undefined ? {} : { applicationAuthorities: given }) });
        assert.equal(record.outcome, "unverified", JSON.stringify(record));
        assert.equal(ledger.requests.length, 0, "the application was asked");
        // The browser did ask, and the checkpoint did try: it was the application that could not be verified.
        assert.ok(record.network && record.network.forwarded === 0 && record.network["upstream-failed"] >= 1 && record.requestsSeen >= 1, JSON.stringify(record));
      } finally {
        await close(server);
      }
    }
  });

  test("over https a certificate for another name is no certificate for this one", async () => {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    const cert = `-----BEGIN CERTIFICATE-----\n${certificateFor("elsewhere", key, 60 * 60_000).toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`;
    const { baseUrl, server, ledger } = await app({}, { key: key.export({ type: "pkcs8", format: "pem" }) as string, cert });
    try {
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), applicationAuthorities: cert });
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      assert.equal(ledger.requests.length, 0, "the application was asked");
      assert.ok(record.network && record.network.forwarded === 0 && record.network["upstream-failed"] >= 1, JSON.stringify(record));
    } finally {
      await close(server);
    }
  });

  test("over https the authority may be given as text or not, alone or with others", async () => {
    const authority = ownAuthority();
    // (Another authority, of another name: two of one name are not told apart when a certificate is traced back.)
    const another = ownAuthority("elsewhere");
    const der = Buffer.from(authority.cert.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
    for (const given of [der, `${another.cert}${authority.cert}`, [another.cert, Buffer.from(authority.cert)]]) {
      const { baseUrl, server, ledger } = await app({}, authority);
      try {
        const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), applicationAuthorities: given });
        assert.equal(record.outcome, "verified", JSON.stringify(record));
        assert.equal(ledger.count, 1);
      } finally {
        await close(server);
      }
    }
  });

  test("authorities that are not certificates, or a machine told to verify none, start nothing", async () => {
    const authority = ownAuthority();
    const { baseUrl, server, ledger } = await app({}, authority);
    const [processes, written] = [started(), leftBehind().length];
    try {
      const cut = authority.cert.replace(/[A-Za-z0-9+/]{20}/, "");
      const strays = ["", [], [""], "not a certificate", Buffer.alloc(0), [authority.cert, "not a certificate"], null, 0, {}, `${authority.cert}and more`, `a word ${authority.cert}`, `${authority.cert}${cut}`, `${authority.key}${authority.cert}`, Buffer.from("not a certificate")];
      for (const given of strays) {
        const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), applicationAuthorities: given as never });
        assert.equal(record.outcome, "unverified", JSON.stringify(given));
        assert.equal(record.reason, "browser-not-had", JSON.stringify(given));
        assert.equal(record.network, undefined, JSON.stringify(given));
      }
      const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
      try {
        const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), applicationAuthorities: authority.cert });
        assert.equal(record.reason, "browser-not-had", JSON.stringify(record));
      } finally {
        if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
        else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
      }
      assert.equal(ledger.requests.length, 0, "the application was asked");
      assert.equal(started(), processes, "a process was left behind");
      assert.equal(leftBehind().length, written, "something written was left behind");
    } finally {
      await close(server);
    }
  });

  test("a write sent while no act is under way is not let go at all, and the check says nothing", async () => {
    let extra = 0;
    const { baseUrl, server } = await app({
      account: `<script>fetch('/${TOKEN}/extra', { method: 'POST', body: 'x' })</script>`,
      more: (key, _request, response) => {
        if (key !== `POST /${TOKEN}/extra`) return false;
        extra += 1;
        return (response.writeHead(204).end(), true);
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      assert.equal(extra, 0, "the application heard of a write nobody approved");
    } finally {
      await close(server);
    }
  });

  // ---- a read the page gives up itself ----

  /** As a framework does with what it had begun to load ahead for a link nobody followed: asked for, and given up. */
  const givesUp = `<script>{ const stop = new AbortController(); fetch('/${TOKEN}/ahead-of-a-link', { signal: stop.signal }).catch(() => {}); stop.abort(); }</script>`;

  test("a read the page asks for by its own script and gives up itself does not stop a check that is verified", async () => {
    const { baseUrl, server } = await app({ account: givesUp, buy: `${givesUp}<button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>` });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.ok(record.readsGivenUp > 0);
    } finally {
      await close(server);
    }
  });

  test("but no check whose final readings come from a page that gave a read up ends failed: what it showed may be what it shows without it", async () => {
    const { baseUrl, server } = await app({ account: givesUp, purchase: (held) => void (held.count += 1) });
    try {
      const record = await carry(baseUrl);
      assert.deepEqual([record.outcome, record.reason], ["unverified", "read-given-up"], JSON.stringify(record));
      // The other value was seen, and the record says so; it is not called a failure.
      assert.equal(record.contradictionSeen, true);
      assert.ok(record.readsGivenUp > 0);
    } finally {
      await close(server);
    }
  });

  test("a read the page finishes is not given up, though its answer may not be stored: a contradiction on such a page is a failure", async () => {
    // As a framework's prefetches are answered: whole, in parts, and marked not to be stored. The page reads each
    // to the end, and keeps asking while the check goes on. (Chromium 153, Playwright 1.63's, full build and
    // headless shell alike, reported every such read as given up after the page had read it whole: measured,
    // 3 December 2026. A page that does nothing wrong could then only end unverified, read-given-up.)
    const fresh = `<script>{ let i = 0; const ask = () => { if (i >= 12) return; i += 1; fetch('/${TOKEN}/fresh?' + i, { headers: { rsc: '1' } }).then(async (answer) => { const reader = answer.body.getReader(); for (;;) { if ((await reader.read()).done) break; } }); setTimeout(ask, 25); }; addEventListener("load", () => setTimeout(ask, 20)); }</script>`;
    const { baseUrl, server } = await app({
      account: fresh,
      purchase: (held) => void (held.count += 1),
      more: (key, _request, response) => {
        if (key !== `GET /${TOKEN}/fresh`) return false;
        response.writeHead(200, { "content-type": "text/plain", "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate" });
        response.write("x".repeat(20));
        setTimeout(() => (response.write("x".repeat(580)), setTimeout(() => response.end(), 3)), 3);
        return true;
      },
    });
    try {
      const record = await carry(baseUrl);
      assert.deepEqual([record.outcome, record.reason, record.readsGivenUp], ["failed", undefined, 0], JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
    } finally {
      await close(server);
    }
  });

  test("a write given up, and a part of the page given up, stop the check as before", async () => {
    for (const page of [
      `<script>{ const stop = new AbortController(); fetch('/${TOKEN}/purchase', { method: 'POST', signal: stop.signal }).catch(() => {}); stop.abort(); }</script>`,
      `<script>{ const picture = new Image(); picture.src = '/${TOKEN}/slow-picture'; setTimeout(() => { picture.src = ''; }, 30); }</script>`,
    ]) {
      const { baseUrl, server } = await app({
        account: page,
        more: (key, _request, response) => {
          if (key !== `GET /${TOKEN}/slow-picture`) return false;
          setTimeout(() => response.writeHead(200, { "content-type": "image/png" }).end(), 2_000);
          return true;
        },
      });
      try {
        const record = await carry(baseUrl);
        assert.equal(record.outcome, "unverified", `${page}: ${JSON.stringify(record)}`);
      } finally {
        await close(server);
      }
    }
  });

  test("an inventory after the journey whose every page accounts for itself changes nothing of the check, and its pages are opened in the context the journey ran in", async () => {
    const plain = await app(withReceipt());
    let without: ProtectedCheckRecord;
    try {
      without = await carry(plain.baseUrl);
    } finally {
      await close(plain.server);
    }
    const { baseUrl, server, ledger } = await app(withReceipt());
    try {
      const { record, answers, taken } = await carryWithInventory(baseUrl, [`/${TOKEN}/receipt`]);
      // The check: verified, as without it, and its record the same in everything but how long things took, its
      // counts included: what the page counted for itself is taken off what was counted by the browser's end.
      assert.equal(without.outcome, "verified", JSON.stringify(without));
      assert.deepEqual(untimed(record), untimed(without));
      assert.equal(ledger.count, 1);
      // The check's counts are its own: what the checkpoint forwarded for it is what the application received
      // before the inventory's page, which is not among them.
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.equal(record.network!.forwarded, ledger.requests.filter((line) => !line.includes("/receipt")).length);
      holdsNothingOfARequest(record, baseUrl);
      // The inventory: told once, one page, taken in the journey's context, where the purchase's cookie is.
      assert.equal(answers.length, 1, JSON.stringify(answers));
      assert.ok(taken, JSON.stringify(answers));
      assert.deepEqual(taken.pages.map((page) => [page.path, page.notTaken]), [[`/${TOKEN}/receipt`, undefined]]);
      assert.deepEqual(listedOn(taken.pages[0]!), ["testid:thanks"]);
      assert.equal(taken.pages[0]!.title, "Receipt");
      // Asked of the application for it: the page, once, with a plain read, after everything of the check's.
      assert.deepEqual(ledger.requests.filter((line) => line.includes("/receipt")), [`GET /${TOKEN}/receipt`]);
      assert.equal(ledger.requests.at(-1), `GET /${TOKEN}/receipt`);
    } finally {
      await close(server);
    }
  });

  test("a write on a page of the inventory is held and not sent, and ends that page alone: the check and the other pages are as they would be", async () => {
    let written = 0;
    const { baseUrl, server, ledger } = await app(
      withReceipt({
        more: (key, _request, response) => {
          if (key === `GET /${TOKEN}/writes`) return (response.writeHead(200, { "content-type": "text/html" }).end(`<html><body><p data-testid="shown">words</p><script>fetch('/${TOKEN}/changed', { method: 'POST', body: 'x' })</script></body></html>`), true);
          if (key === `POST /${TOKEN}/changed`) return ((written += 1), response.writeHead(204).end(), true);
          return false;
        },
      }),
    );
    try {
      const { record, taken } = await carryWithInventory(baseUrl, [`/${TOKEN}/writes`, `/${TOKEN}/receipt`]);
      // The write is over (it failed, as the browser was told) before its page is closed: so it is never let go
      // unmarked as the page closes, and nothing is counted against the check.
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.ok(taken);
      assert.deepEqual(taken.pages.map((page) => [page.path, page.notTaken]), [[`/${TOKEN}/writes`, "uncounted-write"], [`/${TOKEN}/receipt`, undefined]]);
      assert.deepEqual([taken.pages[0]!.elements, taken.pages[0]!.title], [[], ""]);
      assert.deepEqual(listedOn(taken.pages[1]!), ["testid:thanks"]);
      // The application heard of no write but the check's own purchase.
      assert.equal(written, 0);
      assert.deepEqual(ledger.requests.filter((line) => !line.startsWith("GET ")), [`POST /${TOKEN}/purchase`]);
    } finally {
      await close(server);
    }
  });

  test("a journey that did not run to its end has no inventory, and nothing of one is asked of the application; one that ran to its end and failed has one, and is failed as before", async () => {
    // Stopped by an unmet condition: not every step was done.
    const unmet = await app(withReceipt());
    try {
      const { record, answers, taken } = await carryWithInventory(unmet.baseUrl, [`/${TOKEN}/receipt`], { steps: [see("count", "7")] });
      assert.deepEqual([record.outcome, record.reason], ["unverified", "condition-not-met"], JSON.stringify(record));
      assert.deepEqual(answers, [{ notTaken: "journey-not-completed" }]);
      assert.equal(taken, undefined);
      assert.deepEqual(unmet.ledger.requests.filter((line) => line.includes("/receipt")), []);
    } finally {
      await close(unmet.server);
    }
    // Every step done, and the application does not do what the criteria say: the journey ran to its end.
    const failing = await app(withReceipt({ purchase: (held) => void (held.count += 1) }));
    try {
      const { record, answers, taken } = await carryWithInventory(failing.baseUrl, [`/${TOKEN}/receipt`]);
      assert.equal(record.outcome, "failed", JSON.stringify(record));
      assert.equal(record.contradictionSeen, true);
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.equal(answers.length, 1);
      assert.ok(taken, JSON.stringify(answers));
      assert.deepEqual(listedOn(taken.pages[0]!), ["testid:thanks"]);
    } finally {
      await close(failing.server);
    }
  });

  test("what the checkpoint refuses while a page of the inventory is open, which that page does not account for, is counted against the check too: it loses its verdict, and nothing reaches the application", async () => {
    // The page has the browser load another page ahead of time, unseen by the engine: refused at the checkpoint,
    // as it is for a check (above). Here it comes after the check's record was made.
    const ahead = `<script type="speculationrules">{"prerender":[{"urls":["/${TOKEN}/ahead"]}],"prefetch":[{"urls":["/${TOKEN}/ahead-too"]}]}</script>`;
    const { baseUrl, server, ledger } = await app(
      withReceipt({
        more: (key, _request, response) => {
          if (key !== `GET /${TOKEN}/loads-ahead`) return false;
          return (response.writeHead(200, { "content-type": "text/html" }).end(`<html><body><p data-testid="shown">words</p>${ahead}</body></html>`), true);
        },
      }),
    );
    try {
      const { record, taken } = await carryWithInventory(baseUrl, [`/${TOKEN}/receipt`, `/${TOKEN}/loads-ahead`]);
      // The page that accounted for itself is taken off the check's counts; the one that did not is left on them.
      assert.deepEqual([record.outcome, record.reason, record.observedValue], ["unverified", "request-not-accounted", undefined], JSON.stringify(record));
      assert.ok(record.network!["refused-unmarked"] + record.network!["refused-origin"] > 0, JSON.stringify(record.network));
      assert.ok(taken);
      assert.deepEqual(taken.pages.map((page) => [page.path, page.notTaken]), [[`/${TOKEN}/receipt`, undefined], [`/${TOKEN}/loads-ahead`, "request-not-accounted"]]);
      assert.deepEqual(ledger.requests.filter((line) => line.includes("ahead")), [`GET /${TOKEN}/loads-ahead`]);
      holdsNothingOfARequest(record, baseUrl);
    } finally {
      await close(server);
    }
  });

  test("an inventory that is given no time waits for nothing and opens no page, and the check is held to everything counted by its browser's end, as without one", async () => {
    const { baseUrl, server, ledger } = await app(withReceipt());
    try {
      const answers: InventoryAnswer[] = [];
      const inventory = afterJourneyInventory(baseUrl, [`/${TOKEN}/receipt`], { runId: "run-1", bindingId: "balance-after-purchase", bindingSha256: "b".repeat(64) });
      // Asked when the journey is over, which is after the check's record was made: something the engine never let
      // go reaches the checkpoint then. Exactly the time the counts would be waited on and the ending takes is left.
      let askedAt: number | undefined;
      const timeLeftMs = () => ((askedAt = performance.now()), unmarkedToCheckpoint(baseUrl), 10_000 + 3 * CHECK_LIMITS.graceMs);
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), afterJourney: { paths: inventory.paths, pageLimitMs: inventory.pageLimitMs, mostMs: inventory.mostMs, look: inventory.look, timeLeftMs, read: (answer) => void answers.push(answer) } });
      const returnedAt = performance.now();
      assert.deepEqual(answers, [{ notTaken: "no-time-left" }]);
      assert.deepEqual(ledger.requests.filter((line) => line.includes("/receipt") || line.includes("/late")), []);
      // Nothing is taken off the check's counts: what came after its record counts against it, as it would without an inventory.
      assert.deepEqual([record.outcome, record.reason, record.observedValue], ["unverified", "request-not-accounted", undefined], JSON.stringify(record));
      assert.equal(record.network!["refused-unmarked"], 1);
      // And nothing was waited for once the time was asked: not the second the counts would have to stay the same.
      assert.ok(askedAt !== undefined && returnedAt - askedAt < 1_000, `${returnedAt - askedAt!} ms`);
    } finally {
      await close(server);
    }
  });

  test("counts that do not account for the check once the journey is over open no page, and say so in words of their own; the check is held to all of them", async () => {
    const { baseUrl, server, ledger } = await app(withReceipt());
    try {
      const answers: InventoryAnswer[] = [];
      const inventory = afterJourneyInventory(baseUrl, [`/${TOKEN}/receipt`], { runId: "run-1", bindingId: "balance-after-purchase", bindingSha256: "b".repeat(64) });
      const timeLeftMs = () => (unmarkedToCheckpoint(baseUrl), Number.POSITIVE_INFINITY);
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), afterJourney: { paths: inventory.paths, pageLimitMs: inventory.pageLimitMs, mostMs: inventory.mostMs, look: inventory.look, timeLeftMs, read: (answer) => void answers.push(answer) } });
      assert.deepEqual(answers, [{ notTaken: "journey-not-accounted-for" }]);
      assert.deepEqual(ledger.requests.filter((line) => line.includes("/receipt")), []);
      assert.deepEqual([record.outcome, record.reason], ["unverified", "request-not-accounted"], JSON.stringify(record));
      assert.equal(record.network!["refused-unmarked"], 1);
    } finally {
      await close(server);
    }
  });

  test("the pages of an inventory are given no more time than leaves their ending inside what was left: a page that never gives back is given up, and the check returns in that time", async () => {
    // The time the pages may take is what is left, less the most the counts are waited on and three graces.
    assert.equal(afterJourneyMs(10_000 + 3 * CHECK_LIMITS.graceMs, 300_000), undefined);
    assert.equal(afterJourneyMs(10_000 + 3 * CHECK_LIMITS.graceMs + 2_000, 300_000), 2_000);
    assert.equal(afterJourneyMs(Number.POSITIVE_INFINITY, 300_000), 300_000);
    assert.equal(afterJourneyMs(Number.NaN, 300_000), undefined);
    const { baseUrl, server } = await app(withReceipt());
    try {
      const answers: InventoryAnswer[] = [];
      const inventory = afterJourneyInventory(baseUrl, [`/${TOKEN}/receipt`, `/${TOKEN}/account`], { runId: "run-1", bindingId: "balance-after-purchase", bindingSha256: "b".repeat(64) });
      // As for the last check of a run: what is left is the run's own limit, fixed when the journey is over, two
      // seconds beyond what is taken off.
      let limit: number | undefined;
      const timeLeftMs = () => ((limit ??= performance.now() + 10_000 + 3 * CHECK_LIMITS.graceMs + 2_000), limit - performance.now());
      // A page whose looking never ends.
      const look = () => new Promise<never>(() => {});
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", ...bound(), afterJourney: { paths: inventory.paths, pageLimitMs: inventory.pageLimitMs, mostMs: inventory.mostMs, look, timeLeftMs, read: (answer) => void answers.push(answer) } });
      const returnedAt = performance.now();
      assert.ok(limit !== undefined && returnedAt <= limit, `${returnedAt - limit!} ms past the limit`);
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(answers, [{ pages: [{ stopped: "time-ran-out" }, { stopped: "time-ran-out", notReached: true }] }]);
    } finally {
      await close(server);
    }
  });

  test("the check's own background write and tolerated answer are not a page's of the inventory: the write is held and ends that page, the answer ends the other, and the check is as it would be", async () => {
    // The browser library asks the route made last first, and falls back to no other: each page's own watch,
    // which lists nothing, decides for it. Nothing is taken off what the check's own watch was told.
    const { baseUrl, server, ledger } = await app(
      withReceipt({
        more: (key, _request, response) => {
          const html = (body: string) => (response.writeHead(200, { "content-type": "text/html" }).end(`<html><head><title>T</title></head><body style="margin:0">${body}</body></html>`), true);
          if (key === `GET /${TOKEN}/bgwriter`) return html(`<p data-testid="shown">words</p><script>fetch('/${TOKEN}/beacon', { method: 'POST', body: 'x' })</script>`);
          if (key === `GET /${TOKEN}/tol`) return html(`<p data-testid="shown">words</p><script>fetch('/${TOKEN}/missing')</script>`);
          return false;
        },
      }),
    );
    try {
      const { record, taken } = await carryWithInventory(baseUrl, [`/${TOKEN}/bgwriter`, `/${TOKEN}/tol`, `/${TOKEN}/receipt`], { background: [{ method: "POST", path: `/${TOKEN}/beacon` }], tolerated: [{ method: "GET", path: `/${TOKEN}/missing`, status: 404 }] });
      // Both pages account for themselves: the write was held and never sent, the answer was the application's.
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.deepEqual(butOrdinary(record.network!), NONE);
      assert.ok(taken);
      assert.deepEqual(taken.pages.map((page) => [page.path, page.notTaken]), [[`/${TOKEN}/bgwriter`, "uncounted-write"], [`/${TOKEN}/tol`, "error-answer"], [`/${TOKEN}/receipt`, undefined]]);
      // The application never received the write.
      assert.ok(!ledger.requests.includes(`POST /${TOKEN}/beacon`), ledger.requests.join("\n"));
      assert.deepEqual(ledger.requests.filter((line) => !line.startsWith("GET ")), [`POST /${TOKEN}/purchase`]);
    } finally {
      await close(server);
    }
  });

  test("after a journey that typed and that had a fixture, nothing the inventory writes holds what it typed or what its fixture answered, in any case or spacing: it is left out and counted", async () => {
    const fixture = { email: "jane.fixture@example.test", name: "Jane Fixture", plan: "ab" };
    const typed = "Gift wrap please";
    const me = `<html><head><title>Jane   FIXTURE \u2014 account</title></head><body>
      <section><h2>Your order</h2><p data-testid="thanks">Thank you for your order</p></section>
      <section><h2>Signed in</h2><p>Signed in as jane.fixture@example.test</p><button>Sign out</button></section>
      <section><h2>Who</h2><p data-testid="who">Jane Fixture</p></section>
      <section><h2>Profile</h2><button>Jane Fixture</button></section>
      <section><h2>Mail</h2><span data-testid="Jane.Fixture@Example.test">Mail</span></section>
      <section><h2>Note</h2><p data-testid="note">GIFT   WRAP
        please</p></section>
      <section><h2>Plan</h2><p data-testid="plan">Plan ab</p></section>
    </body></html>`;
    const { baseUrl, server, ledger } = await app(
      withReceipt({
        buy: `<input data-testid="email" aria-label="Email"><input data-testid="note-field" aria-label="Note"><button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>`,
        more: (key, _request, response) => {
          if (key === "POST /fixture") return (response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fixture)), true);
          if (key === `GET /${TOKEN}/me`) return (response.writeHead(200, { "content-type": "text/html" }).end(me), true);
          return false;
        },
      }),
    );
    try {
      const { record, taken } = await carryWithInventory(baseUrl, [`/${TOKEN}/me`], {
        setup: { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' },
        steps: [
          see("count", "0"),
          see("balance", "0"),
          { kind: "open", path: `/${TOKEN}/buy` },
          { kind: "fill", path: `/${TOKEN}/buy`, locator: testid("email"), value: { from: "fixture", field: "email" } },
          { kind: "fill", path: `/${TOKEN}/buy`, locator: testid("note-field"), value: { from: "literal", text: typed } },
          { kind: "act", path: `/${TOKEN}/buy`, locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: `/${TOKEN}/purchase` } },
          see("count", "1"),
        ],
      });
      assert.equal(record.outcome, "verified", JSON.stringify(record));
      assert.ok(ledger.requests.includes("POST /fixture"));
      assert.ok(taken);
      const [page] = taken.pages;
      // Listed: what holds none of it.
      assert.deepEqual(listedOn(page!).sort(), ["testid:thanks"]);
      // Left out: "Sign out" (the email near it), "who" and the button named "Jane Fixture", the test id that is the
      // email, the note that is what was typed, and "Plan ab" (a value shorter than four characters, as a whole
      // word); and the title blanked.
      assert.equal(page!.title, "");
      assert.equal(page!.skippedJourneyValue, 7);
      // None of it anywhere in what is written, in any case or spacing: not in a locator, a title or a text.
      const file = JSON.stringify(taken);
      for (const held of [/jane\W*fixture/i, /example\W*test/i, /gift\W*wrap/i]) assert.doesNotMatch(file, held);
      assert.equal(journeyValueTest([...Object.values(fixture), typed])!(file), false);
    } finally {
      await close(server);
    }
  });

  test("the reviewer's three ways a value got through are closed: texts joined with nothing between them or split between two, a value cut at the edge of a window, and a short value or one with digits", async () => {
    const fixture = { name: "Jane Fixture", email: "jane.fixture@example.test", first: "Amy", city: "istanbul", code: "ab12", other: "Kq7x" };
    const tail = ", thank you for your purchase today; it will be at your door shortly";
    const pages: Record<string, string> = {
      // (a) Two text nodes with nothing between them, and a value split between two texts near an element.
      br: `<p data-testid="who">Jane<br>Fixture</p><p data-testid="kept">Nothing to see</p>`,
      split: `<input data-testid="split" aria-label="Jane" placeholder="Fixture">`,
      // (b) A value cut at the edge of the window of what stands before an element: the part kept is "re@example.test, thank you...".
      edge: `<p>jane.fixture@example.test${tail}</p><button>Continue</button>`,
      // (c) Values shorter than four characters, as whole words; and with digits, as typed and as the file writes them.
      // ("Lab notes" stands first: the text standing before an element is held against the values too, and "KQ 31 X",
      // written as "KQ # X", holds "Kq7x" as the file would write it.)
      short: `<p data-testid="lab">Lab notes</p><p data-testid="first">Amy</p><p data-testid="greeting">Hi, AMY!</p><p data-testid="joined">A<b>my</b></p><p data-testid="amyloid">Amyloid study</p>
        <p data-testid="code">ab12</p><p data-testid="masked">AB 99</p><p data-testid="other">KQ 31 X</p>`,
      tr: `<p data-testid="city" style="text-transform:uppercase">İSTANBUL</p>`,
      plain: `<p data-testid="who-two">Signed in as jane.fixture@example.test</p>`,
    };
    const { taken, record } = await afterAFixture(fixture, pages);
    assert.equal(record.outcome, "verified", JSON.stringify(record));
    assert.ok(taken, "an inventory was taken");
    assert.deepEqual(taken.pages.map((page) => [page.path.split("/").at(-1), page.notTaken, listedOn(page)]), [
      ["br", undefined, ["testid:kept"]],
      ["split", undefined, []],
      ["edge", undefined, []],
      ["short", undefined, ["testid:amyloid", "testid:lab"]],
      ["tr", undefined, []],
      ["plain", undefined, []],
    ]);
    assert.deepEqual(taken.pages.map((page) => page.skippedJourneyValue), [1, 1, 1, 6, 1, 1]);
    const file = JSON.stringify(taken);
    assert.equal(journeyValueTest(Object.values(fixture))!(file), false, file);
    for (const held of [/jane\W*fixture/i, /example\W*test/i, /\bamy\b/i, /ab\W*(12|#)/i, /istanbul/i]) assert.doesNotMatch(file, held);
  });

  test("a value shown in pieces, one in each of elements that stand next to each other, is found in each piece that is a whole part of it, with or without space between them; a value that is only a number is not looked for", async () => {
    const fixture = { email: "zebracorn@example.test", first: "Amy", last: "Lee", name: "Quill Zebedee", count: 42, code: "100", zero: 0 };
    // The pieces a value is shown in, at the edges of its parts, in two elements and in three.
    const SPLITS: [string, string[]][] = [
      ["zebracorn@example.test", ["zebracorn", "@example.test"]],
      ["zebracorn@example.test", ["zebracorn@", "example.test"]],
      ["zebracorn@example.test", ["zebracorn@example", ".test"]],
      ["zebracorn@example.test", ["zebracorn@example.", "test"]],
      ["zebracorn@example.test", ["zebracorn", "@example", ".test"]],
      ["zebracorn@example.test", ["zebracorn@", "example.", "test"]],
      ["Quill Zebedee", ["Quill", "Zebedee"]],
      ["Quill Zebedee", ["QUILL ", "zebedee"]],
    ];
    const BETWEEN = ["", " ", "\n  "];
    const letters = "fghkmnpqrv";
    const split = BETWEEN.flatMap((between, at) => SPLITS.map(([, pieces], kind) => `<div data-testid="g${letters[at]}${letters[kind]}">${pieces.map((piece, index) => `<span data-testid="s${letters[at]}${letters[kind]}${letters[index]}">${piece}</span>`).join(between)}</div>`)).join("");
    const pieces = SPLITS.reduce((all, [, one]) => all + one.length, 0) * BETWEEN.length;
    const { taken, record } = await afterAFixture(fixture, {
      // The reviewer's two: the texts of two spans, written as one word; and a value at a natural edge in two elements.
      react: `<p data-testid="kept">Nothing here</p><div data-testid="names"><span>Amy</span><span>Lee</span></div><h3><span>Amy</span><span>Lee</span></h3><i>-</i><span data-testid="under">ok</span>`,
      split: `<p><span data-testid="user">zebracorn</span><span data-testid="domain">@example.test</span></p>`,
      table: split,
      // A number the fixture answered is shown, and is written as "#" if at all: what shows it is listed.
      numbers: `<p data-testid="items">42 items</p><p data-testid="hundred">Page 100</p><p data-testid="nil">0</p><p data-testid="named">Quill Zebedee</p>`,
    });
    assert.equal(record.outcome, "verified", JSON.stringify(record));
    assert.ok(taken, "an inventory was taken");
    const [react, user, table, numbers] = taken.pages;
    assert.deepEqual([listedOn(react!), react!.skippedJourneyValue], [["testid:kept"], 2]);
    assert.deepEqual([listedOn(user!), user!.skippedJourneyValue], [[], 2]);
    // Every piece and every element that holds the pieces is left out.
    assert.deepEqual([listedOn(table!), table!.skippedJourneyValue], [[], pieces + SPLITS.length * BETWEEN.length]);
    assert.deepEqual([listedOn(numbers!).sort(), numbers!.skippedJourneyValue], [["testid:hundred", "testid:items", "testid:nil"], 1]);
    // Nothing of a value, nor a part of one, is in what the pages are written as.
    const pages = JSON.stringify(taken.pages);
    assert.equal(journeyValueTest(Object.values(fixture).map(String))!(pages), false, pages);
    assert.doesNotMatch(pages, /zebracorn|example|\btest\b|\bamy|\blee\b|quill|zebedee/i);
  });

  test("a value is found whatever stands between its words and in whatever case, in an element's own words, in a heading and in what stands before it", async () => {
    const SEPARATORS = ["", " ", "<br>", " | ", "\n", "&nbsp;"];
    const CASES: [string, string][] = [["Quill", "Zebedee"], ["QUILL", "ZEBEDEE"], ["quill", "zebedee"], ["qUiLl", "ZeBeDeE"]];
    const each = (make: (text: string, id: string) => string) => SEPARATORS.flatMap((separator, at) => CASES.map(([one, two], kind) => make(`${one}${separator}${two}`, `${"abcdef"[at]}${"abcd"[kind]}`))).join("");
    const pages = {
      own: each((text, id) => `<div><p data-testid="o-${id}">${text}</p></div>`),
      heading: each((text, id) => `<div><h3>${text}</h3><i>-</i><span data-testid="h-${id}">ok</span></div>`),
      before: each((text, id) => `<div><p>${text}</p><span data-testid="b-${id}">ok</span></div>`),
    };
    const { taken } = await afterAFixture({ name: "Quill Zebedee" }, pages);
    assert.ok(taken, "an inventory was taken");
    const [own, heading, before] = taken.pages;
    assert.deepEqual([listedOn(own!), own!.skippedJourneyValue], [[], 24]);
    assert.deepEqual([listedOn(heading!), heading!.skippedJourneyValue], [[], 24]);
    // What stands before an element is taken only from an element that holds words and nothing else: a text with a
    // line break element in it is not taken at all, and the element after it is listed with nothing of it.
    assert.deepEqual([listedOn(before!), before!.skippedJourneyValue], [["testid:b-ca", "testid:b-cb", "testid:b-cc", "testid:b-cd"], 20]);
    const file = JSON.stringify(taken);
    assert.equal(journeyValueTest(["Quill Zebedee"])!(file), false, file);
    assert.doesNotMatch(file, /quill|zebedee/i);
  });

  test("a value cut at the edge of a window, at every place across it, is never written in part: each window's text is tested as it was handed back, longer than what is kept", async () => {
    const VALUE = "Quixotic.Zephyr@Jumbled.Vex";
    const L = VALUE.length;
    // Words of filler that share nothing with the value: a prefix that starts with a letter, and a suffix that ends with one.
    const lead = (n: number) => "ob ".repeat(n).slice(0, n);
    const trail = (n: number) => (n === 0 ? "" : " ob".repeat(n).slice(0, n - 1) + "b");
    const id = (k: number) => [...String(k + 1)].map((digit) => "abcdefghij"[Number(digit)]).join("");
    // k: how many of the value's characters are inside the window that is kept, from one outside it to one more than all of it.
    const offsets = Array.from({ length: L + 3 }, (_, at) => at - 1);
    const pages: Record<string, string> = {
      // The last 80 characters of what stands before an element.
      before: offsets.map((k) => `<div><p>${lead(20)}${VALUE}${trail(80 - k)}</p><span data-testid="b-${id(k)}">ok</span></div>`).join("") + `<div><p>${lead(20)}${VALUE}${trail(80 + 512 + 40)}</p><span data-testid="b-far">ok</span></div>`,
      // The first 120 characters of a heading.
      heading: offsets.map((k) => `<div><h3>${lead(120 - k)}${VALUE}${trail(20)}</h3><i>-</i><span data-testid="h-${id(k)}">ok</span></div>`).join(""),
      // The first 200 characters of an element's own words, and the 160 a text near an element is written to.
      own: offsets.map((k) => `<div><p data-testid="o-${id(k)}">${lead(200 - k)}${VALUE}${trail(20)}</p></div>`).join(""),
      written: offsets.map((k) => `<div><p data-testid="w-${id(k)}">${lead(160 - k)}${VALUE}${trail(20)}</p></div>`).join(""),
      // The first 200 characters of what an author wrote on an element to name it.
      named: offsets.map((k) => `<div><span data-testid="a-${id(k)}" aria-label="${lead(200 - k)}${VALUE}${trail(20)}">x</span></div>`).join(""),
    };
    // The title: written to 120 characters of what is left of its first 1,920 once words that look like tokens are
    // taken out. Here they all are, but for the value, which stands across the 1,920th character.
    const titled = (k: number) => `q${"1".repeat(1_920 - k - 2)} ${VALUE} end`;
    const first = Object.fromEntries(offsets.slice(0, 15).map((k) => [`title-${id(k)}`, { title: titled(k), body: "<p>nothing</p>" }]));
    const second = Object.fromEntries(offsets.slice(15).map((k) => [`title-${id(k)}`, { title: titled(k), body: "<p>nothing</p>" }]));
    const runs = [await afterAFixture({ value: VALUE }, { ...pages, ...first }), await afterAFixture({ value: VALUE }, second)];
    const all = runs.flatMap(({ taken }) => (assert.ok(taken, "an inventory was taken"), taken.pages));
    assert.equal(all.length, 5 + offsets.length);
    for (const page of all) assert.equal(page.notTaken, undefined, page.path);
    const byName = (name: string) => all.find((page) => page.path.endsWith(`/${name}`))!;
    // Every element whose window the value reaches into is left out; one whose value is well beyond what is handed back is listed.
    assert.deepEqual([listedOn(byName("before")), byName("before").skippedJourneyValue], [["testid:b-far"], offsets.length]);
    for (const name of ["heading", "own", "written", "named"]) assert.deepEqual([listedOn(byName(name)), byName(name).skippedJourneyValue], [[], offsets.length], name);
    // Every title is blanked.
    for (const page of all.filter((one) => one.path.includes("/title-"))) assert.deepEqual([page.title, page.skippedJourneyValue], ["", 1], page.path);
    // And not a part of the value, four letters long or more, is anywhere in what the pages are written as.
    const compared = comparedForm(JSON.stringify(all.map((page) => ({ title: page.title, elements: page.elements }))));
    const value = comparedForm(VALUE);
    for (let at = 0; at + 4 <= value.length; at++) assert.ok(!compared.includes(value.slice(at, at + 4)), value.slice(at, at + 4));
    assert.ok(compared.includes("obob"), "the filler is written where nothing of the value is");
  });

  test("a value the journey used that is longer than a page's text can be held against, or more values than are taken from an answer, open no page: the inventory says why", async () => {
    const atMost = await afterAFixture({ value: "v".repeat(JOURNEY_VALUE_LONGEST) }, { plain: `<p data-testid="shown">words</p>` });
    assert.ok(atMost.taken, JSON.stringify(atMost.answers));
    assert.deepEqual(listedOn(atMost.taken.pages[0]!), ["testid:shown"]);
    const tooLong = await afterAFixture({ value: "v".repeat(JOURNEY_VALUE_LONGEST + 1) }, { plain: `<p data-testid="shown">words</p>` });
    assert.deepEqual(tooLong.answers, [{ notTaken: "journey-value-too-long" }]);
    assert.equal(tooLong.record.outcome, "verified", JSON.stringify(tooLong.record));
    assert.ok(!tooLong.requests.some((line) => line.includes("/plain")), "a page was opened");
    const tooMany = await afterAFixture({ values: Array.from({ length: 1_001 }, (_, at) => at) }, { plain: `<p data-testid="shown">words</p>` });
    assert.deepEqual(tooMany.answers, [{ notTaken: "journey-values-too-many" }]);
    assert.ok(!tooMany.requests.some((line) => line.includes("/plain")), "a page was opened");
    const tooDeep = await afterAFixture({ deep: JSON.parse(`${"[".repeat(17)}"x"${"]".repeat(17)}`) }, { plain: `<p data-testid="shown">words</p>` });
    assert.deepEqual(tooDeep.answers, [{ notTaken: "journey-values-too-many" }]);
  });

  test("a check that says nothing for a reason of its own keeps that reason", async () => {
    const { baseUrl, server } = await app();
    try {
      const record = await carry(baseUrl, { steps: [see("count", "7")] });
      assert.equal(record.outcome, "unverified");
      assert.equal(record.reason, "condition-not-met");
      assert.ok(record.network);
    } finally {
      await close(server);
    }
  });
});

// ---- a check carried out after an approved journey, in the journey's browser (stage 2) ----

/**
 * What the stand-in application for a journey and the check after it holds and was asked: the journey's balance
 * and count, the stars the purchase makes, every request by method and path, every key a fixture was called with,
 * and how many times the account page was asked for since the purchase (1 for the journey's last step, 2 to 4 for
 * its final readings, 5 for the hold before a verdict).
 */
type PairLedger = { balance: number; count: number; stars: number; requests: string[]; keys: string[]; since: number };
type PairExtra = {
  /** What the fixture answers. */
  fixture?: unknown;
  purchase?: (ledger: PairLedger) => void;
  /** The balance the account page shows (undefined: none is shown), as it is asked for. */
  balance?: (ledger: PairLedger) => string | undefined;
  /** More of the account page, the journey's. */
  account?: (ledger: PairLedger) => string;
  /** More of the stars page, which the journey sees before its purchase and the check after it reads after it. */
  stars?: (ledger: PairLedger) => string;
  more?: (key: string, request: IncomingMessage, response: ServerResponse, ledger: PairLedger) => boolean;
};
/**
 * The stand-in: an account page with a balance and a count, a page to buy on, a purchase that adds 100, counts one,
 * makes the stars 129 and hands the browser a cookie, and a page of stars. After the purchase the stars page asks a
 * browser without the cookie to sign in: so the check after the journey reads its value only in the journey's
 * browser. A fixture whose key is kept.
 */
async function pairApp(extra: PairExtra = {}): Promise<{ baseUrl: string; server: Server; ledger: PairLedger }> {
  const ledger: PairLedger = { balance: 0, count: 0, stars: 0, requests: [], keys: [], since: 0 };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => void chunks.push(chunk));
    request.on("end", () => {
      const key = `${request.method} ${(request.url ?? "/").split("?")[0]}`;
      ledger.requests.push(key);
      if (key === `GET /${TOKEN}/account` && ledger.count > 0) ledger.since += 1;
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<html><body style="margin:0">${body}</body></html>`);
      if (extra.more?.(key, request, response, ledger)) return;
      if (key === `POST /${TOKEN}/fixture`) {
        try {
          ledger.keys.push(String((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { key: unknown }).key));
        } catch {
          ledger.keys.push("(not read)");
        }
        return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(extra.fixture ?? { ready: "yes" }));
      }
      if (key === `GET /${TOKEN}/account`) {
        const balance = extra.balance === undefined ? String(ledger.balance) : extra.balance(ledger);
        return void html(`${balance === undefined ? "" : `<p data-testid="balance">${balance}</p>`}<p data-testid="count">${ledger.count}</p>${extra.account?.(ledger) ?? ""}`);
      }
      if (key === `GET /${TOKEN}/buy`) return void html(`<button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>`);
      if (key === `POST /${TOKEN}/purchase`) {
        (extra.purchase ?? ((held) => void ((held.balance += 100), (held.count += 1), (held.stars = 129))))(ledger);
        return void response.writeHead(200, { "content-type": "application/json", "set-cookie": "bought=yes; Path=/; HttpOnly; SameSite=Strict" }).end('{"ok":true}');
      }
      if (key === `GET /${TOKEN}/stars`) {
        const bought = /(^|;\s*)bought=yes(;|$)/.test(request.headers.cookie ?? "");
        if (ledger.count > 0 && !bought) return void html('<p data-testid="sign-in">Please sign in</p>');
        return void html(`<p data-testid="count">${ledger.count}</p><p data-testid="stars">${ledger.stars}</p>${extra.stars?.(ledger) ?? ""}`);
      }
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, ledger };
}
/**
 * The pair, as an approver would have signed it, for the stand-in: the journey sees the count, the balance and the
 * stars at nothing (the stars on their own page), buys, and sees the count at one; its value is the balance, 100.
 * The check after it sees the count at one and reads the stars, 129, on the stars page.
 */
function pairHere() {
  const pair = pairOf({ prefix: `/${TOKEN}` });
  const onStars = (id: string) => ({ ...pair.reading(id), path: `/${TOKEN}/stars` });
  const journey = sealed(pair.journeyRaw((binding) => void ((binding.steps as unknown[])[2] = { kind: "see", reading: onStars("stars"), expected: { from: "literal", value: "0" } })), pair.criteria);
  const readOf = (change: (binding: Record<string, unknown>) => void = () => {}, of: BindingV2 = journey) =>
    sealed(
      pair.readRaw((binding) => {
        binding.steps = [{ kind: "see", reading: onStars("count"), expected: { from: "literal", value: "1" } }];
        binding.observation = onStars("stars");
        change(binding);
      }, of),
      pair.criteria,
    );
  return { criteria: pair.criteria, journey, read: readOf(), readOf, other: pair.journey };
}
/**
 * The journey carried out, with the check after it handed as `readAfter` (or, with `read: null`, alone), against
 * the stand-in: the journey's record, the read's (where one was made), and what the application holds and was asked.
 */
async function pairCarried(extra: PairExtra = {}, how: { runId?: string; read?: BindingV2 | null; timeLeftMs?: () => number; limitMs?: number } = {}) {
  const { baseUrl, server, ledger } = await pairApp(extra);
  try {
    const pair = pairHere();
    const read = how.read === undefined ? pair.read : how.read;
    const made = await carryOutProtectedCheck({
      baseUrl,
      runId: how.runId ?? "run-1",
      binding: pair.journey,
      criteria: pair.criteria,
      ...(how.limitMs === undefined ? {} : { limitMs: how.limitMs }),
      ...(read === null ? {} : { readAfter: { binding: read, timeLeftMs: how.timeLeftMs ?? (() => Number.POSITIVE_INFINITY) } }),
    });
    const { readAfter, ...journey } = made;
    // What was asked of the stars page after the purchase: the check after the journey's, and nobody else's.
    const purchase = ledger.requests.indexOf(`POST /${TOKEN}/purchase`);
    const readAsked = purchase === -1 ? [] : ledger.requests.slice(purchase).filter((request) => request === `GET /${TOKEN}/stars`);
    return { journey: journey as ProtectedCheckRecord, read: readAfter, ledger, baseUrl, readAsked, pair, made };
  } finally {
    await close(server);
  }
}
/** Sends one request the engine never let go to the checkpoint of the check under way, from the stand-in, as it answers `request`. */
const unmarkedFrom = (request: IncomingMessage, at?: string) => unmarkedToCheckpoint(`http://${request.headers.host}`, at);
/** What the checkpoint refused, but the browser's own asking after its maker's services. */
const refusedIn = (counts: NetworkCounts) => (["refused-unmarked", "refused-origin", "refused-reused", "refused-upgrade", "refused-malformed"] as const).reduce((sum, outcome) => sum + counts[outcome], 0);

describe("a check carried out after an approved journey, in the browser the journey ran in", { skip: can ? false : "this machine does not let such a browser be made; see the tests of the refusal" }, () => {
  test("the journey makes its one purchase, and the check after it reads in the journey's browser and is verified: each record held to its own counts, and the journey's what it is without it", async () => {
    const [processes, written] = [started(), leftBehind().length];
    const both = await pairCarried();
    const alone = await pairCarried({}, { read: null });
    assert.deepEqual([both.journey.outcome, both.journey.observedValue], ["verified", "100"], JSON.stringify(both.journey));
    assert.deepEqual([both.read?.outcome, both.read?.reason, both.read?.observedValue, both.read?.bindingId], ["verified", undefined, "129", "pair-read"], JSON.stringify(both.read));
    // One fixture call, one purchase: the journey's. The check after it called no fixture and wrote nothing.
    assert.deepEqual([both.ledger.keys.length, both.ledger.requests.filter((request) => request.startsWith("POST ")).length], [1, 2]);
    // It read the stars only in the journey's browser: a browser without the journey's cookie is asked to sign in.
    assert.ok(both.readAsked.length >= 2);
    // Each is held to its own counts: the check after the journey to its window, the journey to the rest. Every
    // request that reached the application from the browser went through the checkpoint (the fixture is called from
    // outside it), and none is unaccounted.
    assert.ok(both.read!.network && both.journey.network);
    assert.deepEqual(butOrdinary(both.read!.network), NONE);
    assert.deepEqual(butOrdinary(both.journey.network), NONE);
    assert.ok(both.read!.network.forwarded > 0 && both.read!.network.forwarded <= both.read!.requestsSeen);
    assert.equal(both.journey.network.forwarded + both.read!.network.forwarded, both.ledger.requests.filter((request) => request !== `POST /${TOKEN}/fixture`).length);
    holdsNothingOfARequest(both.journey, both.baseUrl);
    holdsNothingOfARequest(both.read as ProtectedCheckRecord, both.baseUrl);
    // The journey's record is what it is without the check after it, but for how long things took.
    assert.deepEqual(untimed(both.journey), untimed(alone.journey));
    assert.equal(alone.read, undefined);
    assert.deepEqual(alone.readAsked, []);
    assert.equal(started(), processes, "a process was left running");
    assert.equal(leftBehind().length, written, "something was left behind");
  });

  test("two runs are two customers: the fixture is called once in each, with a key of its own", async () => {
    const first = await pairCarried({}, { runId: "run-a" });
    const second = await pairCarried({}, { runId: "run-b" });
    assert.deepEqual([first.read?.outcome, second.read?.outcome], ["verified", "verified"]);
    // The key is made from the run's id and the journey's hash: the check after the journey calls no fixture.
    assert.deepEqual([first.ledger.keys, second.ledger.keys], [[fixtureKey("run-a", first.pair.journey)], [fixtureKey("run-b", second.pair.journey)]]);
    assert.notEqual(first.ledger.keys[0], second.ledger.keys[0]);
  });

  test("a journey that failed its comparison still has the check after it carried out", async () => {
    const { journey, read, ledger } = await pairCarried({ purchase: (held) => void ((held.balance += 150), (held.count += 1), (held.stars = 129)) });
    assert.deepEqual([journey.outcome, journey.observedValue], ["failed", "150"], JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.observedValue], ["verified", "129"], JSON.stringify(read));
    assert.equal(ledger.requests.filter((request) => request === `POST /${TOKEN}/purchase`).length, 1);
  });

  test("final readings of [0, 100, 100] and of [0, 50, 50] both settled: the journey's verdict differs, and the check after it is carried out after each", async () => {
    for (const [then, outcome, reason] of [["100", "verified", undefined], ["50", "unverified", "final-readings-disagree"]] as const) {
      const { journey, read } = await pairCarried({ balance: (held) => (held.since === 2 ? "0" : held.count > 0 ? then : "0") });
      assert.deepEqual(journey.finalReadings.slice(0, 3).map((reading) => reading.value), ["0", then, then], JSON.stringify(journey));
      assert.deepEqual([journey.outcome, journey.reason], [outcome, reason], JSON.stringify(journey));
      assert.deepEqual([read?.outcome, read?.observedValue], ["verified", "129"], JSON.stringify(read));
    }
  });

  test("final readings of [100, 100, none] did not settle: the check after the journey is not carried out, and nothing of it is asked", async () => {
    const { journey, read, readAsked } = await pairCarried({ balance: (held) => (held.since === 4 ? undefined : String(held.balance)) });
    assert.deepEqual(journey.finalReadings.map((reading) => reading.value), ["100", "100", undefined], JSON.stringify(journey));
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "element-missing"]);
    assert.deepEqual([read?.outcome, read?.reason, read?.observedValue], ["unverified", "journey-state-unknown", undefined], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  // What stops the check here is that the journey's final readings did not settle (none found a value): its reason,
  // `element-missing`, is not one that says the browser is not at rest, and by the time the closing checks are run
  // again the request is over. The closing checks run again stand behind the record's rules and the counts: no
  // stand-in page found makes them alone decide (the review of the second stage forced them to pass, and every test
  // of the gate still held by another rule). The record's rules are held each by itself in remote-check.test.ts.
  test("a journey whose element is missing at every final reading while a request of its page is under way: its final readings did not settle, and the check after it is not carried out", async () => {
    let slow = 0;
    const { journey, read, readAsked } = await pairCarried({
      balance: (held) => (held.since >= 2 ? undefined : String(held.balance)),
      account: (held) => (held.since >= 2 ? `<script>setTimeout(() => fetch('/${TOKEN}/slow'), 600)</script>` : ""),
      more: (key, _request, response) => {
        if (key !== `GET /${TOKEN}/slow`) return false;
        slow += 1;
        setTimeout(() => response.writeHead(200, { "content-type": "text/plain" }).end("x"), 2_500);
        return true;
      },
    });
    assert.ok(slow > 0, "no request of the page was under way");
    assert.equal(journey.stepsDone, pairHere().journey.steps.length);
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "element-missing"], JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  test("a journey that did not do every step: the check after it is not carried out, and nothing of it is asked", async () => {
    // The purchase does not count: the journey's last step does not see what it is to see.
    const { journey, read, readAsked } = await pairCarried({ purchase: (held) => void ((held.balance += 100), (held.stars = 129)) });
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "condition-not-met"], JSON.stringify(journey));
    assert.ok(journey.stepsDone < pairHere().journey.steps.length);
    assert.deepEqual([read?.outcome, read?.reason, read?.requestsSeen], ["unverified", "journey-not-completed", 0], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  test("a journey that did every step and left something wrong (a write its page sent while it read) leaves its browser not known to be at rest, and the write never reached the application", async () => {
    let extra = 0;
    const { journey, read, readAsked } = await pairCarried({
      account: (held) => (held.since === 2 ? `<script>fetch('/${TOKEN}/extra', { method: 'POST', body: 'x' })</script>` : ""),
      more: (key, _request, response) => (key === `POST /${TOKEN}/extra` ? ((extra += 1), response.writeHead(204).end(), true) : false),
    });
    assert.equal(journey.stepsDone, pairHere().journey.steps.length);
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "uncounted-write"], JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual([readAsked, extra], [[], 0]);
  });

  test("a journey whose final reading's page never answered within its time leaves its browser not known to be at rest", async () => {
    const { journey, read, readAsked } = await pairCarried(
      {
        more: (key, _request, response, held) => {
          // The first final reading's page is never answered until the stand-in is closed.
          if (key !== `GET /${TOKEN}/account` || held.since !== 2) return false;
          response.writeHead(200, { "content-type": "text/html" }).write("<html><body>");
          return true;
        },
      },
      { limitMs: 25_000 },
    );
    assert.equal(journey.stepsDone, pairHere().journey.steps.length);
    assert.equal(journey.outcome, "unverified", JSON.stringify(journey));
    assert.ok(["time-ran-out", "page-not-at-rest"].includes(journey.reason!), journey.reason);
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  test("a request the engine never let go, counted while the journey ran, leaves the journey not accounted for: the check after it is not carried out, and the journey loses its verdict", async () => {
    const { journey, read, readAsked } = await pairCarried({
      more: (key, request) => {
        if (key === `POST /${TOKEN}/purchase`) unmarkedFrom(request);
        return false;
      },
    });
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "request-not-accounted"], JSON.stringify(journey));
    assert.ok(journey.network!["refused-unmarked"] > 0);
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  test("a request the engine never let go, counted in the window of the check after the journey, takes the verdict of both", async () => {
    let sent = false;
    const { journey, read } = await pairCarried({
      more: (key, request, _response, held) => {
        if (key === `GET /${TOKEN}/stars` && held.count > 0 && !sent) (sent = true), unmarkedFrom(request);
        return false;
      },
    });
    assert.ok(sent);
    assert.deepEqual([read?.outcome, read?.reason, read?.observedValue], ["unverified", "request-not-accounted", undefined], JSON.stringify(read));
    assert.ok(read!.network!["refused-unmarked"] > 0);
    // No page of the check's was seen to start it, so it is not known to be the check's (D4): it is the journey's too.
    assert.deepEqual([journey.outcome, journey.reason, journey.observedValue], ["unverified", "request-not-accounted", undefined], JSON.stringify(journey));
    assert.ok(journey.network!["refused-unmarked"] > 0);
  });

  // The owner's decision D4 (5 December 2026): a window that does not account for itself is charged to the check
  // after the journey alone where all that is against it is refusals, which never reached the application, and each
  // is matched, one to one, with a request a page of that check's was seen to start. Anything else stays on both.
  test("a request a page of the check after the journey was seen to start, refused at the checkpoint, is charged to that check alone: it says nothing, and the journey keeps its verdict", async () => {
    // After the purchase the stars page asks for an address of the application's that answers by sending the
    // browser to another host. The browser tells the engine of the request that follows, from that page, and sends it
    // through the checkpoint, which refuses it: its origin is not on the list. It reaches neither the application nor
    // the other host. (Of the requests a page sends that are refused there, this is the one the engine is told of
    // every time: one let go unmarked as a page is closed is told of about one time in three, and what a page sends
    // as it is left or unloaded, or the browser loads ahead for it, never. Those are held below and in the pure test.)
    let reached = 0;
    const other = createServer((_request, response) => void ((reached += 1), response.writeHead(200).end("x")));
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    try {
      const away = `http://127.0.0.1:${(other.address() as AddressInfo).port}/away`;
      const both = await pairCarried({
        stars: (held) => (held.count > 0 ? `<script>fetch('/${TOKEN}/hop').catch(() => {})</script>` : ""),
        more: (key, _request, response) => (key === `GET /${TOKEN}/hop` ? (response.writeHead(302, { location: away }).end(), true) : false),
      });
      const alone = await pairCarried({}, { read: null });
      assert.equal(reached, 0, "a request of the check after the journey reached the other host");
      assert.ok(both.ledger.requests.includes(`GET /${TOKEN}/hop`));
      // The check after the journey says nothing: its own watch saw the answer send its page elsewhere, and its
      // window, which holds the refusal, does not account for itself.
      assert.deepEqual([both.read?.outcome, both.read?.reason, both.read?.observedValue], ["unverified", "redirect-to-other-host", undefined], JSON.stringify(both.read));
      assert.ok(both.read!.network!["refused-origin"] > 0, JSON.stringify(both.read!.network));
      assert.equal(notAccounted(both.read!.network!, both.read!.requestsSeen), "request-not-accounted");
      // The journey is held to everything less the window: it keeps its verdict, and its record is what it is without the check after it.
      assert.deepEqual([both.journey.outcome, both.journey.reason, both.journey.observedValue], ["verified", undefined, "100"], JSON.stringify(both.journey));
      assert.deepEqual(butOrdinary(both.journey.network!), NONE);
      assert.deepEqual(untimed(both.journey), untimed(alone.journey));
      holdsNothingOfARequest(both.journey, both.baseUrl);
      holdsNothingOfARequest(both.read as ProtectedCheckRecord, both.baseUrl);
    } finally {
      await close(other);
    }
  });

  test("a request alike to those the pages of the check after the journey sent, sent to the checkpoint from elsewhere in its window, is matched with none of them: it takes the verdict of both", async () => {
    // The same method and path as the stars page the check opens, sent as that page is first answered. Every stars
    // page the check opened went through and is matched with its own request: one request seen stands for one sent.
    let sent = false;
    const { journey, read } = await pairCarried({
      more: (key, request, _response, held) => {
        if (key === `GET /${TOKEN}/stars` && held.count > 0 && !sent) (sent = true), unmarkedFrom(request, `/${TOKEN}/stars`);
        return false;
      },
    });
    assert.ok(sent);
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "request-not-accounted"], JSON.stringify(read));
    assert.ok(read!.network!["refused-unmarked"] > 0 && read!.network!.forwarded > 0);
    assert.deepEqual([journey.outcome, journey.reason, journey.observedValue], ["unverified", "request-not-accounted", undefined], JSON.stringify(journey));
  });

  test("a request of the check after the journey that failed on the way keeps both Unverified, refused or not: it reached the application", async () => {
    let cut = 0;
    const { journey, read } = await pairCarried({
      stars: (held) => (held.count > 0 ? `<script>fetch('/${TOKEN}/cut').catch(() => {})</script>` : ""),
      more: (key, request) => (key === `GET /${TOKEN}/cut` ? ((cut += 1), request.socket.destroy(), true) : false),
    });
    assert.ok(cut > 0);
    assert.equal(read?.outcome, "unverified", JSON.stringify(read));
    assert.ok(read!.network!["upstream-failed"] > 0, JSON.stringify(read!.network));
    assert.equal(journey.outcome, "unverified", JSON.stringify(journey));
    assert.ok(["request-failed", "request-not-accounted"].includes(journey.reason!), journey.reason);
    assert.ok(journey.network!["upstream-failed"] > 0, JSON.stringify(journey.network));
  });

  test("a value the journey's fixture answered that the check after it expects to read: it is not carried out; and an answer whose values cannot all be held leaves the journey's state unknown", async () => {
    const holds = await pairCarried({ fixture: { customer: { loyalty: "129" } } });
    assert.equal(holds.journey.outcome, "verified", JSON.stringify(holds.journey));
    assert.deepEqual([holds.read?.outcome, holds.read?.reason], ["unverified", "typed-value-is-expected"], JSON.stringify(holds.read));
    assert.deepEqual(holds.readAsked, []);
    // A number in a sentence is not that value made by the fixture: the check after the journey is carried out.
    const inWords = await pairCarried({ fixture: { note: "order 1290 of 129000" } });
    assert.equal(inWords.read?.outcome, "verified", JSON.stringify(inWords.read));
    // An answer nested deeper than values are taken from.
    let deep: unknown = "1";
    for (let level = 0; level < 20; level++) deep = { inner: deep };
    const unheld = await pairCarried({ fixture: deep });
    assert.equal(unheld.journey.outcome, "verified", JSON.stringify(unheld.journey));
    assert.deepEqual([unheld.read?.outcome, unheld.read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(unheld.read));
    assert.deepEqual(unheld.readAsked, []);
  });

  test("a check after the journey with no time left is not started: it has no record, nothing of it is asked, and the journey is what it is without it", async () => {
    const alone = await pairCarried({}, { read: null });
    // What the gate and the endings may take: the closing checks and a grace, the wait for the counts, three graces.
    const most = CHECK_LIMITS.restMs + CHECK_LIMITS.graceMs + 10_000 + 3 * CHECK_LIMITS.graceMs;
    for (const left of [0, most, -1, Number.NaN]) {
      const { journey, read, readAsked } = await pairCarried({}, { timeLeftMs: () => left });
      assert.equal(read, undefined, String(left));
      assert.deepEqual(readAsked, []);
      assert.deepEqual(untimed(journey), untimed(alone.journey));
    }
  });

  test("a check after the journey can fail, and the journey's evidence carries over to it: a request of the journey's to another host blocked, or a read a page of the journey gave up, keeps it from failing", async () => {
    const fewer = (held: PairLedger) => void ((held.balance += 100), (held.count += 1), (held.stars = 128));
    const plain = await pairCarried({ purchase: fewer });
    assert.equal(plain.journey.outcome, "verified");
    assert.deepEqual([plain.read?.outcome, plain.read?.observedValue], ["failed", "128"], JSON.stringify(plain.read));
    // The journey's account page, before the purchase, reaches for another host, and the engine keeps it from it.
    const elsewhere = await pairCarried({ purchase: fewer, account: (held) => (held.count === 0 ? "<script>fetch('http://elsewhere.invalid/x').catch(() => {})</script>" : "") });
    assert.equal(elsewhere.journey.outcome, "verified", JSON.stringify(elsewhere.journey));
    assert.deepEqual([elsewhere.read?.outcome, elsewhere.read?.reason], ["unverified", "other-host-blocked"], JSON.stringify(elsewhere.read));
    // A page of the journey gives up a read of its own.
    const givesUp = `<script>{ const stop = new AbortController(); fetch('/${TOKEN}/ahead-of-a-link', { signal: stop.signal }).catch(() => {}); stop.abort(); }</script>`;
    const gaveUp = await pairCarried({ purchase: fewer, account: () => givesUp });
    assert.equal(gaveUp.journey.outcome, "verified", JSON.stringify(gaveUp.journey));
    assert.ok(gaveUp.journey.readsGivenUp > 0);
    assert.deepEqual([gaveUp.read?.outcome, gaveUp.read?.reason, gaveUp.read?.readsGivenUp], ["unverified", "read-given-up", 0], JSON.stringify(gaveUp.read));
  });

  // What a page of the check after the journey may try, to write: each is held before it is sent, never reaches the
  // application, and keeps the check from a verdict. The journey is as it is without it.
  for (const [how, page] of [
    ["a request its script sends", `<script>fetch('/${TOKEN}/write', { method: 'POST', body: 'x' })</script>`],
    ["a form its script submits", `<form method="post" action="/${TOKEN}/write"><input name="a" value="1"></form><script>document.forms[0].submit()</script>`],
    ["a beacon", `<script>navigator.sendBeacon('/${TOKEN}/write', 'x')</script>`],
    ["a request that outlives the page", `<script>fetch('/${TOKEN}/write', { method: 'POST', keepalive: true, body: 'x' })</script>`],
    ["a beacon as it is left", `<script>addEventListener("pagehide", () => navigator.sendBeacon('/${TOKEN}/write', 'x'))</script>`],
    ["a beacon on unload", `<script>addEventListener("unload", () => navigator.sendBeacon('/${TOKEN}/write', 'x'))</script>`],
  ] as const) {
    test(`a check after the journey makes no write, by ${how}: it is held, never reaches the application, and the check says nothing`, async () => {
      let writes = 0;
      const { journey, read } = await pairCarried({
        stars: (held) => (held.count > 0 ? page : ""),
        more: (key, _request, response) => (key.endsWith(`/${TOKEN}/write`) ? ((writes += 1), response.writeHead(204).end(), true) : false),
      });
      assert.equal(writes, 0, "a write of the check after the journey reached the application");
      assert.equal(read?.outcome, "unverified", `${JSON.stringify(read)}`);
      assert.ok(["uncounted-write", "request-not-accounted", "page-not-at-rest", "leave-script-suppressed", "request-failed"].includes(read!.reason!), read!.reason);
      // The journey keeps its verdict where the window accounts for itself; where it does not, it loses it, never more.
      assert.ok(journey.outcome === "verified" || (journey.outcome === "unverified" && journey.reason === "request-not-accounted"), JSON.stringify(journey));
      // What a page sends as it is left or unloaded is never told of: the browser library tells the engine of nothing
      // a page sends once it is being closed (nor does the browser's debugging interface, measured). Refused at the
      // checkpoint, it cannot be matched with a request a page of the check's was seen to start, so it is not known
      // to be the check's, and stays on the journey too (D4). Where nothing reached the checkpoint, the window
      // accounts for itself and the journey keeps its verdict.
      if (how === "a beacon as it is left" || how === "a beacon on unload") {
        if (refusedIn(read!.network!) > 0) assert.deepEqual([journey.outcome, journey.reason], ["unverified", "request-not-accounted"], JSON.stringify({ journey, read }));
        else assert.equal(journey.outcome, "verified", JSON.stringify({ journey, read }));
      }
    });
  }

  test("a check after the journey that is given up closes its own pages, never the journey's context: it says nothing, the journey keeps its record, and nothing is left behind", async () => {
    const [processes, written] = [started(), leftBehind().length];
    let hung = 0;
    // Its time: one second and a half beside what the gate and the endings may take.
    const most = CHECK_LIMITS.restMs + CHECK_LIMITS.graceMs + 10_000 + 3 * CHECK_LIMITS.graceMs;
    const { journey, read } = await pairCarried(
      {
        // After the purchase, the page the check reads keeps the browser busy for good once it has loaded.
        stars: (held) => (held.count > 0 ? `<script>addEventListener("load", () => { for (;;) {} })</script>` : ""),
        more: (key, _request, _response, held) => {
          if (key === `GET /${TOKEN}/stars` && held.count > 0) hung += 1;
          return false;
        },
      },
      { timeLeftMs: () => most + 1_500 },
    );
    assert.ok(hung > 0);
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "time-ran-out"], JSON.stringify(read));
    assert.equal(journey.outcome, "verified", JSON.stringify(journey));
    assert.equal(started(), processes, "a process was left running");
    assert.equal(leftBehind().length, written, "something was left behind");
  });

  // A record's reason is only the first that stopped it. Here an element missing at the first of five final readings
  // is the journey's reason, and a page of its kept a request open across the readings after it: the check after it
  // is not carried out, whatever the readings after that showed (review of the second stage; the record's own rules
  // are held each by itself in remote-check.test.ts).
  test("a journey whose page is not at rest at a later final reading, behind an element missing at an earlier one, leaves its browser not known to be at rest: the check after it is not carried out", async () => {
    let slow = 0;
    const { baseUrl, server } = await pairApp({
      balance: (held) => (held.since === 2 ? undefined : String(held.balance)),
      account: (held) => (held.since === 3 ? `<script>fetch('/${TOKEN}/slow')</script>` : ""),
      more: (key, _request, response) => {
        if (key !== `GET /${TOKEN}/slow`) return false;
        slow += 1;
        setTimeout(() => response.writeHead(200, { "content-type": "text/plain" }).end("x"), 11_000);
        return true;
      },
    });
    try {
      const pair = pairOf({ prefix: `/${TOKEN}` });
      const onStars = (id: string) => ({ ...pair.reading(id), path: `/${TOKEN}/stars` });
      const journey = sealed(pair.journeyRaw((binding) => { (binding.steps as unknown[])[2] = { kind: "see", reading: onStars("stars"), expected: { from: "literal", value: "0" } }; binding.settling = { within: 1, readings: 5 }; }), pair.criteria);
      const read = pairHere().readOf(undefined, journey);
      const made = await carryOutProtectedCheck({ baseUrl, runId: "run-masked", binding: journey, criteria: pair.criteria, readAfter: { binding: read, timeLeftMs: () => Number.POSITIVE_INFINITY } });
      assert.ok(slow > 0);
      assert.equal(made.outcome, "unverified", JSON.stringify(made));
      assert.deepEqual([made.readAfter?.outcome, made.readAfter?.reason], ["unverified", "journey-state-unknown"], JSON.stringify({ journey: [made.reason, made.finalReadings], read: made.readAfter }));
    } finally {
      await close(server);
    }
  });

  // The closing checks run again alone decide here: the journey's record says only that an element was missing at
  // its first final reading (no reason that says the browser is not at rest), its last two readings settled, and its
  // counts come to rest; but a window its last reading's page opened sends a slow request once that page is closed.
  // Only the closing checks, run again, find it still under way (staged in the review of the second stage).
  test("a window a journey's page opened, sending a slow request once that page is closed, leaves its browser not known to be at rest: the check after it is not carried out", async () => {
    let slow = 0;
    const { journey, read, readAsked } = await pairCarried({
      balance: (held) => (held.since === 2 ? undefined : String(held.balance)),
      account: (held) => (held.since === 4 ? `<script>window.open('/${TOKEN}/pop3')</script>` : ""),
      more: (key, _request, response) => {
        if (key === `GET /${TOKEN}/pop3`) return response.writeHead(200, { "content-type": "text/html" }).end(`<html><body><p>pop3</p><script>const t = setInterval(() => { if (window.opener === null || window.opener.closed) { clearInterval(t); fetch('/${TOKEN}/slow3'); } }, 25)</script></body></html>`), true;
        if (key !== `GET /${TOKEN}/slow3`) return false;
        slow += 1;
        setTimeout(() => response.writeHead(200, { "content-type": "text/plain" }).end("x"), 11_000);
        return true;
      },
    });
    assert.ok(slow > 0, "the window sent nothing");
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "element-missing"], JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  // Two windows the journey's last step opens, which the engine never reads (a page it is reading is left to read:
  // windows opened from it as it is read can keep it from being read on a slow machine, as CI showed in the review
  // of the second stage). The first, as it is closed, tells the second, which is then still open.
  const windowsWaiting = (start: string) => ({
    account: (held: PairLedger) => (held.since === 1 ? `<script>window.open('/${TOKEN}/w1')</script>` : ""),
    waiting: (key: string, html: (body: string) => void): boolean => {
      if (key === `GET /${TOKEN}/w1`) return html(`<p>w1</p><script>window.open('/${TOKEN}/w2'); addEventListener('pagehide', () => localStorage.setItem('go', String(Date.now())))</script>`), true;
      if (key === `GET /${TOKEN}/w2`) return html(`<p>w2</p><script>addEventListener('storage', (e) => { if (e.key === 'go') { ${start} } })</script>`), true;
      return false;
    },
  });

  // A page's script runs until the page is closed, and may open a window while the others are being closed: the
  // closing asks for the list of pages again until none is left, so no page of the journey's is open when the check
  // after it begins (staged in the review of the second stage: before, such a window stayed open and kept sending).
  test("a window a journey's page opens while the journey's pages are being closed is closed too: none is open when the check after it begins", async () => {
    const at: Record<string, number> = {};
    const waiting = windowsWaiting(`for (let k = 0; k < 6; k++) window.open('/${TOKEN}/pop?k=' + k)`);
    const { journey, read } = await pairCarried({
      account: waiting.account,
      more: (key, request, response) => {
        const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<html><body>${body}</body></html>`);
        if (waiting.waiting(key, html)) return true;
        if (key === `GET /${TOKEN}/pop`) {
          const last = (request.url ?? "").endsWith("k=5");
          return html(`<p>pop</p>${last ? `<script>const t = setInterval(() => { if (window.opener === null || window.opener.closed) { clearInterval(t); setTimeout(() => window.open('/${TOKEN}/pop2'), 700); } }, 25)</script>` : ""}`), true;
        }
        if (key === `GET /${TOKEN}/pop2`) return (at.pop2 = (at.pop2 ?? 0) + 1), html(`<p>pop2</p><script>setTimeout(() => setInterval(() => fetch('/${TOKEN}/ping'), 300), 4000)</script>`), true;
        if (key === `GET /${TOKEN}/ping`) return (at.ping = (at.ping ?? 0) + 1), response.writeHead(200, { "content-type": "text/plain" }).end("pong"), true;
        return false;
      },
    });
    assert.ok((at.pop2 ?? 0) > 0, "no window was opened while the journey's pages were being closed");
    // The window opened while the pages were being closed was closed before it sent anything.
    assert.equal(at.ping ?? 0, 0, JSON.stringify(at));
    assert.equal(journey.outcome, "verified", JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.observedValue], ["verified", "129"], JSON.stringify({ read, at }));
  });

  // A hold that stops before it has read twice records only its reason, not a reading: the journey's own value was
  // not shown where it was held, so its readings are not settled, and the check after it is not carried out
  // (staged in the review of the second stage: before, the gate found nothing wrong in such a record).
  test("a journey whose hold finds no value has not settled: the check after it is not carried out", async () => {
    const { journey, read, readAsked } = await pairCarried({ balance: (held) => (held.since === 5 ? undefined : String(held.balance)) });
    assert.equal(journey.outcome, "unverified", JSON.stringify(journey));
    assert.equal(journey.finalReadings.length, 3, JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  // The closing is bounded: windows that keep opening windows while the pages are being closed are chased for
  // `CHECK_LIMITS.restMs` at most, not for the rest of the journey's time, and the journey says why it stopped
  // (staged in the review of the second stage: before the bound, it took its whole limit and said `time-ran-out`).
  test("windows that keep opening windows while a journey's pages are being closed leave it not at rest within the closing's own bound, not at its limit", async () => {
    const at: Record<string, number> = {};
    const chain = `<script>setTimeout(() => window.open('/${TOKEN}/chain'), 100)</script>`;
    const waiting = windowsWaiting(`setTimeout(() => window.open('/${TOKEN}/chain'), 100)`);
    const began = Date.now();
    const { journey, read, readAsked } = await pairCarried({
      account: waiting.account,
      more: (key, _request, response) => {
        const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<html><body>${body}</body></html>`);
        // The chain starts once the first waiting window is closed, while the journey's pages are being closed.
        if (waiting.waiting(key, html)) return true;
        if (key === `GET /${TOKEN}/chain`) return (at.chain = (at.chain ?? 0) + 1), html(`<p>chain</p>${chain}`), true;
        return false;
      },
    });
    const took = Date.now() - began;
    assert.ok((at.chain ?? 0) > 1, JSON.stringify(at));
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "page-not-at-rest"], JSON.stringify(journey));
    assert.ok(took < 90_000, `the journey and its check took ${took} ms`);
    assert.deepEqual([read?.outcome, read?.reason], ["unverified", "journey-state-unknown"], JSON.stringify(read));
    assert.deepEqual(readAsked, []);
  });

  // Where a journey has already stopped, its pages are closed with one more look at the list at most, and the reason
  // is what stopped it: windows that keep opening windows do not turn it into `time-ran-out` (staged in the review).
  test("a journey that stops while its pages keep opening windows says what stopped it, and does not wait for its limit", async () => {
    const at: Record<string, number> = {};
    const chain = `<script>setTimeout(() => window.open('/${TOKEN}/again'), 100)</script>`;
    const began = Date.now();
    const { journey } = await pairCarried(
      {
        account: (held) => (held.since === 4 ? chain : ""),
        more: (key, _request, response) => {
          if (key !== `GET /${TOKEN}/again`) return false;
          at.again = (at.again ?? 0) + 1;
          return response.writeHead(200, { "content-type": "text/html" }).end(`<html><body><p>again</p>${chain}</body></html>`), true;
        },
      },
      { read: null },
    );
    const took = Date.now() - began;
    assert.ok((at.again ?? 0) > 0, JSON.stringify(at));
    assert.equal(journey.outcome, "unverified", JSON.stringify(journey));
    assert.notEqual(journey.reason, "time-ran-out", JSON.stringify(journey));
    assert.ok(took < 60_000, `the journey took ${took} ms`);
  });

  // The route of the check after the journey is asked before the journey's: a write the journey lists in its
  // background, and its route would let go with a ticket, is held when a page of the check sends it.
  test("a write the journey lists as background is held when a page of the check after it sends it: it never reaches the application", async () => {
    let tracked = 0;
    const { baseUrl, server } = await pairApp({
      stars: (held) => (held.count > 0 ? `<script>fetch('/${TOKEN}/track', { method: 'POST', body: 'x' })</script>` : ""),
      more: (key, _request, response) => (key === `POST /${TOKEN}/track` ? ((tracked += 1), response.writeHead(204).end(), true) : false),
    });
    try {
      const pair = pairOf({ prefix: `/${TOKEN}` });
      const onStars = (id: string) => ({ ...pair.reading(id), path: `/${TOKEN}/stars` });
      const journey = sealed(pair.journeyRaw((binding) => { (binding.steps as unknown[])[2] = { kind: "see", reading: onStars("stars"), expected: { from: "literal", value: "0" } }; binding.background = [{ method: "POST", path: `/${TOKEN}/track` }]; }), pair.criteria);
      const read = pairHere().readOf(undefined, journey);
      const made = await carryOutProtectedCheck({ baseUrl, runId: "run-background", binding: journey, criteria: pair.criteria, readAfter: { binding: read, timeLeftMs: () => Number.POSITIVE_INFINITY } });
      assert.equal(tracked, 0, "a write of the check after the journey reached the application");
      assert.deepEqual([made.readAfter?.outcome, made.readAfter?.reason], ["unverified", "uncounted-write"], JSON.stringify(made.readAfter));
      assert.equal(made.outcome, "verified", JSON.stringify(made));
    } finally {
      await close(server);
    }
  });

  test("what is handed as the check after the journey and is not one, or names another journey, is refused before anything of it is asked", async () => {
    const pair = pairHere();
    for (const [read, said] of [
      [pair.readOf(undefined, pair.other), /is carried out after a journey that is not a binding of its set at the hash it names/],
      [pair.journey, /it is not carried out after the journey whose browser it was handed/],
    ] as const) {
      const { journey, read: record, readAsked } = await pairCarried({}, { read });
      assert.equal(journey.outcome, "verified", JSON.stringify(journey));
      assert.deepEqual([record?.outcome, record?.reason, record?.requestsSeen], ["unverified", "binding-refused", 0], JSON.stringify(record));
      assert.match(record!.refused!.join("\n"), said);
      assert.deepEqual(readAsked, []);
    }
  });
});

// ---- where no such browser can be had ------------------------------------------

describe("where the protected browser cannot be had, the check says nothing and asks nothing", () => {
  const path0 = process.env.PATH;
  const without = async <T>(body: () => Promise<T>): Promise<T> => {
    // As on a machine that does not let a namespace be made: the tool for it is there and says no.
    const refusing = mkdtempSync(path.join(ownTemporary, "no-"));
    writeFileSync(path.join(refusing, "unshare"), "#!/bin/sh\nexit 1\n");
    chmodSync(path.join(refusing, "unshare"), 0o755);
    process.env.PATH = [refusing, ...(path0 ?? "").split(":")].join(":");
    try {
      return await body();
    } finally {
      process.env.PATH = path0;
    }
  };

  test("no other browser is used in its place: the setup is not called, and no page is opened", async () => {
    const { baseUrl, server, ledger } = await app();
    const [processes, written] = [started(), leftBehind().length];
    try {
      const record = await without(() => carry(baseUrl, { setup: { kind: "fixture", method: "POST", path: "/fixture", body: '{"key":"{{key}}"}' } }));
      assert.equal(record.outcome, "unverified", JSON.stringify(record));
      assert.equal(record.reason, "browser-not-had");
      assert.deepEqual(ledger.requests, []);
      assert.deepEqual([record.stepsDone, record.writesCounted, record.requestsSeen, record.finalReadings.length], [0, 0, 0, 0]);
      holdsNothingOfARequest(record, baseUrl);
      await pause(300);
      assert.equal(started(), processes, "a process was left behind");
      assert.equal(leftBehind().length, written, "something written was left behind");
    } finally {
      await close(server);
    }
  });

  test("an inventory after the journey is not taken either: it is told the browser could not be had, and nothing is asked", async () => {
    const { baseUrl, server, ledger } = await app(withReceipt());
    try {
      const { record, answers, taken } = await without(() => carryWithInventory(baseUrl, [`/${TOKEN}/receipt`]));
      assert.deepEqual([record.outcome, record.reason], ["unverified", "browser-not-had"], JSON.stringify(record));
      assert.deepEqual(answers, [{ notTaken: "browser-not-had" }]);
      assert.equal(taken, undefined);
      assert.deepEqual(ledger.requests, []);
    } finally {
      await close(server);
    }
  });

  test("a check after a journey whose browser could not be had says so too, and nothing of either is asked", async () => {
    const { journey, read, ledger } = await without(() => pairCarried());
    assert.deepEqual([journey.outcome, journey.reason], ["unverified", "browser-not-had"], JSON.stringify(journey));
    assert.deepEqual([read?.outcome, read?.reason, read?.requestsSeen], ["unverified", "browser-not-had", 0], JSON.stringify(read));
    assert.deepEqual(ledger.requests, []);
  });

  test("a binding that is refused starts nothing at all", async () => {
    const { baseUrl, server, ledger } = await app();
    try {
      const { binding } = bound();
      const record = await carryOutProtectedCheck({ baseUrl, runId: "run-1", binding, criteria: "Another text altogether, which says 100 somewhere." });
      assert.equal(record.outcome, "unverified");
      assert.equal(record.reason, "binding-refused");
      assert.equal(record.network, undefined);
      assert.deepEqual(ledger.requests, []);
      assert.equal(leftBehind().length, 0);
    } finally {
      await close(server);
    }
  });

  test("an address that is none ends the same way, and nothing is thrown", async () => {
    for (const baseUrl of ["", "not an address", "ftp://127.0.0.1/", "http://"]) {
      const record = await without(() => carry(baseUrl));
      assert.equal(record.outcome, "unverified", baseUrl);
      assert.ok(record.reason === "setup-failed" || record.reason === "browser-not-had", `${baseUrl}: ${record.reason}`);
    }
  });
});

// ---- which request follows from which ------------------------------------------

test("the engine says yes for a request it saw follow, by its ticket, its method and its address, and for each one once", async () => {
  // The check runner by itself, in an ordinary browser, with something in the checkpoint's place that only
  // remembers what it is handed: the application here is shown the header, and asks the questions.
  let seenToFollow: (asked: { ticket: string; method: string; origin: string; target: string }) => Promise<boolean> = async () => false;
  const answers: Record<string, boolean> = {};
  const header = "x-test-released";
  const { baseUrl, server } = await app({
    more: (key, request, response, held) => {
      if (key === `POST /${TOKEN}/purchase`) {
        held.balance += 100;
        held.count += 1;
        return (response.writeHead(303, { location: `/${TOKEN}/done?n=1` }).end(), true);
      }
      if (key !== `GET /${TOKEN}/done`) return false;
      // The request that follows, with the header of the one let go. Asked while it is on its way.
      const ticket = String(request.headers[header]).split(".")[1]!;
      const origin = `http://${request.headers.host}`;
      void (async () => {
        answers["another method"] = await seenToFollow({ ticket, method: "POST", origin, target: `/${TOKEN}/done?n=1` });
        answers["another address"] = await seenToFollow({ ticket, method: "GET", origin, target: `/${TOKEN}/done?n=2` });
        answers["another path"] = await seenToFollow({ ticket, method: "GET", origin, target: `/${TOKEN}/purchase` });
        answers["another origin"] = await seenToFollow({ ticket, method: "GET", origin: "http://127.0.0.1:1", target: `/${TOKEN}/done?n=1` });
        answers["another ticket"] = await seenToFollow({ ticket: "0".repeat(32), method: "GET", origin, target: `/${TOKEN}/done?n=1` });
        answers["the one that followed"] = await seenToFollow({ ticket, method: "GET", origin, target: `/${TOKEN}/done?n=1` });
        answers["the same again"] = await seenToFollow({ ticket, method: "GET", origin, target: `/${TOKEN}/done?n=1` });
        response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      })();
      return true;
    },
  });
  const browser = await chromium.launch();
  try {
    const record = await carryOutCheck({ browser, baseUrl, runId: "run-1", ...bound(), released: { header, mark: () => "m".repeat(64), followed: (seen) => void (seenToFollow = seen) } });
    assert.equal(record.outcome, "verified", JSON.stringify(record));
    assert.deepEqual(answers, { "another method": false, "another address": false, "another path": false, "another origin": false, "another ticket": false, "the one that followed": true, "the same again": false });
  } finally {
    await browser.close();
    await close(server);
  }
});

// ---- what the browser asks for by itself ---------------------------------------

test("what this browser asks for by itself, for no page, is on the list of its own names, every one", async () => {
  // The browser as it is shipped, sent through a stand-in for a proxy that answers nothing and writes down who
  // was asked for. It is shown one page with a form, which is typed into and sent, and left alone. (No request
  // leaves this machine.)
  const asked = new Set<string>();
  const proxy = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? "");
      if (url.hostname !== "page.example") asked.add(url.hostname);
    } catch {}
    // A page with a form in it, as most have: the browser asks its maker about forms too.
    response.writeHead(url200(request) ? 200 : 502, { "content-type": "text/html" }).end(`<form method="post" action="/save"><label>Quantity <input type="number" name="quantity"></label><label>Email <input name="email"></label><label>Card number <input name="card"></label><button name="go" value="buy">Buy</button></form>`);
  });
  const url200 = (request: IncomingMessage) => (request.url ?? "").startsWith("http://page.example/");
  proxy.on("connect", (request, socket) => {
    asked.add((request.url ?? "").replace(/:\d+$/, ""));
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ executablePath: chromium.executablePath(), proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, bypass: "<-loopback>" }, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  try {
    const page = await browser.newPage();
    await page.goto("http://page.example/");
    // Typed into and sent, as a check does.
    await page.fill("input[name=quantity]", "2");
    await page.fill("input[name=email]", "someone@page.example");
    await page.fill("input[name=card]", "4242424242424242");
    await page.click("button");
    await pause(20_000);
  } finally {
    await browser.close();
    await close(proxy);
  }
  const unknown = [...asked].filter((name) => !(BROWSER_OWN_NAMES as readonly string[]).includes(name)).sort();
  assert.deepEqual(unknown, [], `this browser asks, by itself, for names that are not on the list: ${unknown.join(", ")}`);
});

// ---- the rule by itself --------------------------------------------------------

test("anything refused, anything that failed on the way, and anything forwarded that was not seen, is unaccounted", () => {
  assert.equal(notAccounted(NONE, 0), undefined);
  assert.equal(notAccounted({ ...NONE, forwarded: 12 }, 12), undefined);
  // Fewer forwarded than seen is ordinary: the browser gave a request up before it was sent.
  assert.equal(notAccounted({ ...NONE, forwarded: 11 }, 12), undefined);
  assert.equal(notAccounted({ ...NONE, forwarded: 13 }, 12), "request-not-accounted");
  for (const outcome of ["refused-unmarked", "refused-origin", "refused-reused", "refused-upgrade", "refused-malformed"] as const) assert.equal(notAccounted({ ...NONE, forwarded: 3, [outcome]: 1 }, 12), "request-not-accounted", outcome);
  // The browser's own asking after its maker's services, refused like everything else, is accounted for: it is the browser's.
  assert.equal(notAccounted({ ...NONE, forwarded: 3, "refused-browser-own": 40 }, 12), undefined);
  // Seen, and nothing forwarded at all: what the runner saw did not go through the checkpoint.
  assert.equal(notAccounted(NONE, 1), "request-not-accounted");
  assert.equal(notAccounted({ ...NONE, "refused-browser-own": 2 }, 5), "request-not-accounted");
  assert.equal(notAccounted({ ...NONE, forwarded: 3, "upstream-failed": 1 }, 12), "request-failed");
  // A refusal is told before a failure.
  assert.equal(notAccounted({ ...NONE, "upstream-failed": 1, "refused-unmarked": 1 }, 12), "request-not-accounted");
  // Counts that are not counts account for nothing.
  for (const odd of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, undefined as unknown as number, "3" as unknown as number]) {
    assert.equal(notAccounted({ ...NONE, forwarded: odd }, 12), "request-not-accounted", String(odd));
    assert.equal(notAccounted({ ...NONE, forwarded: 1 }, odd), "request-not-accounted", String(odd));
  }
  // Every outcome the checkpoint has is one this rule knows.
  assert.deepEqual([...CHECKPOINT_OUTCOMES].sort(), Object.keys(NONE).sort());
  assert.ok((UNVERIFIED_REASONS as readonly string[]).includes("request-not-accounted") && (UNVERIFIED_REASONS as readonly string[]).includes("browser-not-had"));
});

// The owner's decision D4 of 5 December 2026: a read's window that does not account for itself is charged to the read
// alone only where the read was started (1), nothing in it can have reached the application unaccounted for (2), and
// every request the checkpoint forwarded or refused in it is matched, one to one, with one a page of the read's was
// seen to start (3). Anything else keeps the window on the journey too.
test("a read's window is charged to the read alone only where the read was started, all that is against it is refusals, and each is matched one to one with a request its pages were seen to start", () => {
  const target = "http://127.0.0.1:4100";
  const note = (outcome: CheckpointNote["outcome"], method: string, path: string, more: Partial<CheckpointNote> = {}): CheckpointNote => ({ outcome, method, origin: target, path, query: false, ...more });
  const seen = (method: string, path: string, more: { origin?: string; query?: boolean } = {}) => ({ method, origin: more.origin ?? target, path, query: more.query ?? false });
  // The read opened its page, which asked for two more things; one of them was refused (as a request let go unmarked as a page is closed is).
  const window: NetworkCounts = { ...NONE, forwarded: 2, "refused-unmarked": 1 };
  const notes = [note("forwarded", "GET", "/p/stars"), note("forwarded", "GET", "/p/data"), note("refused-unmarked", "GET", "/p/tick", { query: true })];
  const started = { started: true, requestsSeen: 3, seen: [seen("GET", "/p/stars"), seen("GET", "/p/data"), seen("GET", "/p/tick", { query: true })] };
  assert.equal(notAccounted(window, started.requestsSeen), "request-not-accounted");
  assert.equal(chargedToReadAlone(window, notes, target, started), true);
  // The browser's own asking after its maker's services is no request of anybody's here, as for `notAccounted`.
  assert.equal(chargedToReadAlone({ ...window, "refused-browser-own": 2 }, [...notes, note("refused-browser-own", "CONNECT", "/", { origin: "other" }), note("refused-browser-own", "CONNECT", "/", { origin: "other" })], target, started), true);
  // A request refused unmarked, for somewhere nobody knows, or on a used ticket is matched the same way. A refused
  // socket, or a request no page makes, never is: neither is ever shown to the engine as a request a page started.
  for (const outcome of ["refused-unmarked", "refused-origin", "refused-reused", "refused-upgrade", "refused-malformed"] as const) {
    const one = { ...NONE, forwarded: 2, [outcome]: 1 };
    const kept = note(outcome, "GET", "/p/tick", { query: true, ...(outcome === "refused-origin" ? { origin: "other" } : {}) });
    const was = outcome === "refused-origin" ? [...started.seen.slice(0, 2), seen("GET", "/p/tick", { origin: "http://127.0.0.1:4200", query: true })] : started.seen;
    assert.equal(chargedToReadAlone(one, [...notes.slice(0, 2), kept], target, { ...started, seen: was }), outcome !== "refused-upgrade" && outcome !== "refused-malformed", outcome);
  }
  // A request to another host, kept by the checkpoint as `other`, is matched with one seen to any other origin.
  const away = [...notes.slice(0, 2), note("refused-origin", "GET", "/away", { origin: "other" })];
  assert.equal(chargedToReadAlone({ ...NONE, forwarded: 2, "refused-origin": 1 }, away, target, { ...started, seen: [...started.seen.slice(0, 2), seen("GET", "/away", { origin: "http://127.0.0.1:4200" })] }), true);
  assert.equal(chargedToReadAlone({ ...NONE, forwarded: 2, "refused-origin": 1 }, away, target, { ...started, seen: [...started.seen.slice(0, 2), seen("GET", "/away")] }), false);

  // 1. The read was not started (the gate stopped it, its watch was never made, or it has no record): no.
  assert.equal(chargedToReadAlone(window, notes, target, { ...started, started: false }), false);

  // 2. Anything that could have reached the application unaccounted for: no, however the rest is matched.
  // Failed on the way.
  assert.equal(chargedToReadAlone({ ...window, "upstream-failed": 1 }, [...notes, note("upstream-failed", "GET", "/p/data")], target, started), false);
  // More forwarded than the read saw (here, more than its record counted, though as many as were seen by the end).
  assert.equal(chargedToReadAlone(window, notes, target, { ...started, requestsSeen: 1 }), false);
  // Nothing forwarded where the read saw something.
  assert.equal(chargedToReadAlone({ ...NONE, "refused-unmarked": 1 }, [notes[2]!], target, started), false);
  // Counts that are not counts, and a number seen that is none.
  for (const odd of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.equal(chargedToReadAlone({ ...window, "refused-unmarked": odd }, notes, target, started), false, String(odd));
    assert.equal(chargedToReadAlone(window, notes, target, { ...started, requestsSeen: odd }), false, String(odd));
  }

  // 3. A refusal that no request seen from a page of the read's stands for: no.
  assert.equal(chargedToReadAlone(window, notes, target, { ...started, seen: started.seen.slice(0, 2) }), false);
  // One to one: a refusal alike to a request that was forwarded is not matched with the request seen for that one.
  const twice = [note("forwarded", "GET", "/p/stars"), note("forwarded", "GET", "/p/data"), note("refused-unmarked", "GET", "/p/stars")];
  assert.equal(chargedToReadAlone(window, twice, target, { ...started, seen: started.seen.slice(0, 2) }), false);
  assert.equal(chargedToReadAlone(window, twice, target, { ...started, seen: [...started.seen.slice(0, 2), seen("GET", "/p/stars")] }), true);
  // And a forwarded request that no request seen stands for keeps it there too, whatever the refusals are matched with.
  assert.equal(chargedToReadAlone(window, notes, target, { ...started, seen: [seen("GET", "/p/stars"), seen("GET", "/p/tick", { query: true }), seen("GET", "/p/tick", { query: true })] }), false);
  // Compared by method, origin, path, and a query on both or neither.
  for (const [why, other] of [
    ["another method", seen("HEAD", "/p/tick", { query: true })],
    ["another path", seen("GET", "/p/tock", { query: true })],
    ["no query", seen("GET", "/p/tick")],
    ["another origin", seen("GET", "/p/tick", { origin: "http://127.0.0.1:4200", query: true })],
  ] as const) assert.equal(chargedToReadAlone(window, notes, target, { ...started, seen: [...started.seen.slice(0, 2), other] }), false, why);
  // The notes must be all of the window's: fewer (the checkpoint's notes were full), or more, of an outcome than it counted, and nothing is matched.
  assert.equal(chargedToReadAlone(window, notes.slice(0, 2), target, started), false);
  assert.equal(chargedToReadAlone(window, [...notes, note("refused-unmarked", "GET", "/p/tick", { query: true })], target, { ...started, seen: [...started.seen, seen("GET", "/p/tick", { query: true })] }), false);
  assert.equal(chargedToReadAlone(window, [notes[0]!, notes[2]!], target, started), false);
  // What the checkpoint did not keep as it came matches nothing, whatever was seen: a method or a path kept as `?`,
  // a path that may have been cut, and a tunnel to somewhere nobody knows (kept as CONNECT, with no path).
  const long = `/${"a".repeat(CHECKPOINT_LIMITS.path - 1)}`;
  for (const [why, kept, was] of [
    ["a method not kept", note("refused-unmarked", "?", "/p/tick", { query: true }), seen("?", "/p/tick", { query: true })],
    ["a path not kept", note("refused-unmarked", "GET", "?"), seen("GET", "?")],
    ["a path that may have been cut", note("refused-unmarked", "GET", long), seen("GET", long)],
    ["a tunnel", note("refused-origin", "CONNECT", "/", { origin: "other" }), seen("CONNECT", "/", { origin: "https://elsewhere.example" })],
  ] as const) {
    const outcome = kept.outcome as "refused-unmarked" | "refused-origin";
    assert.equal(chargedToReadAlone({ ...NONE, forwarded: 2, [outcome]: 1 }, [...notes.slice(0, 2), kept], target, { ...started, seen: [...started.seen.slice(0, 2), was] }), false, why);
  }
  assert.equal(long.length, CHECKPOINT_LIMITS.path);
});

test("a check after a journey is given what is left once the journey is over, less what the gate and the endings may take, and never more than its own limit; with nothing left, nothing", () => {
  // The closing checks and a grace, the wait for the counts to rest, and three graces.
  const most = CHECK_LIMITS.restMs + CHECK_LIMITS.graceMs + 10_000 + 3 * CHECK_LIMITS.graceMs;
  assert.equal(readAfterMs(most, 60_000), undefined);
  assert.equal(readAfterMs(most + 1, 60_000), 1);
  assert.equal(readAfterMs(most + 30_000, 60_000), 30_000);
  assert.equal(readAfterMs(Number.POSITIVE_INFINITY, 60_000), 60_000);
  for (const odd of [Number.NaN, Number.NEGATIVE_INFINITY, -1, 0]) assert.equal(readAfterMs(odd, 60_000), undefined, String(odd));
  assert.equal(readAfterMs(Number.POSITIVE_INFINITY, Number.NaN), undefined);
});

test("a check carried out in a journey's context never closes that context: every line of the runner that closes a context is held here, each where no journey's context was handed", async () => {
  const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "remote", "check.ts");
  const code = (await readFile(runner, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.deepEqual(code.split("\n").map((line) => line.trim()).filter((line) => /\b(context|closing|journey|opened\.context|made)\??\.close\(/.test(line) || /\.context\.close\(/.test(line)), [
    // A context the check made itself, closed while it was being made because the check was given up.
    "await context.close().catch(() => {});",
    // A context the check made itself, at the end of its body, where nothing is to be taken after its journey.
    "await context.close();",
    // At the very end: a context the check made itself, or, for a check carried out in a journey's, its own pages.
    "if (closing) await Promise.race([opened === undefined ? closing.close().catch(() => {}) : Promise.all(closing.pages().map((page) => page.close().catch(() => {}))), sleep(CHECK_LIMITS.graceMs)]);",
    // And a page looked at (`lookedAt`, for an inventory), which closes a context only where it made that one itself.
    "if (own) await context.close().catch(() => {});",
    "if (own) await context.close();",
    "if (closing) await Promise.race([own ? closing.close().catch(() => {}) : Promise.all(closing.pages().map((open) => open.close().catch(() => {}))), sleep(CHECK_LIMITS.graceMs)]);",
  ]);
  // The first is reached only where the check made its context (no journey's was handed); the second only where
  // nothing comes after the journey and no journey's context was handed.
  assert.match(code, /if \(opened === undefined\) \{[\s\S]*?context = await browser\.newContext\([\s\S]*?await context\.close\(\)\.catch\(\(\) => \{\}\);[\s\S]*?\} else \{/);
  assert.match(code, /if \(options\.afterJourney === undefined && options\.readAfter === undefined && opened === undefined\) \{\n\s*await context\.close\(\);/);
});

// ---- called in one place -------------------------------------------------------

test("the protected check is called in one place, for the approved checks of a run that was given signed sets, and nothing here writes a trusted result", async () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const source = path.join(root, "packages", "agent", "src", "remote", "protected-check.ts");
  const text = await readFile(source, "utf8");
  const exported = [...text.matchAll(/^export\s+(?:async\s+)?[a-z]+\s+([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]!).sort();
  assert.equal(exported.length, [...text.matchAll(/^export\b/gm)].length, "every export is one this test can name");
  // (And what the page inventory is handed: pages opened to be looked at, behind the same checkpoint, with no check carried out. Held below to its one caller.)
  // (And how long the pages of an inventory after a journey may take, from what is left: arithmetic, for its test.
  // And, since stage 2 of docs/design/READ-AFTER-JOURNEY.md, how long a check after a journey may take: the same.
  // And, since the owner's decision D4, whether a read's window is charged to the read alone: pure, for its test.)
  assert.deepEqual(exported, ["NetworkCounts", "ProtectedCheckOptions", "ProtectedCheckRecord", "ProtectedPage", "ProtectedRefusal", "afterJourneyMs", "carryOutProtectedCheck", "chargedToReadAlone", "notAccounted", "readAfterMs", "readPagesProtected"]);
  const refers = new RegExp(`protected-check|\\b(?:${exported.join("|")})\\b`);
  let files = 0;
  for (const file of await readdir(root, { recursive: true })) {
    const parts = file.split(path.sep);
    if (!/\.(?:[cm]?[jt]sx?|json|ya?ml|sh)$/.test(file) || parts.includes("node_modules") || parts[0] === ".git") continue;
    files += 1;
    const full = path.join(root, file);
    const body = await readFile(full, "utf8");
    // Named by its own tests, by the job that runs them, and by the tripwires of the three parts it puts together, which name it to let it be.
    // And by the demonstration against the synthetic shop, which a person runs by hand and which writes no file itself (the whole-chain one starts a remote run, which writes its own result).
    // Two of them: the checks alone, and the whole chain from a signed approval to a signed result.
    const demonstrations = [path.join("eval", "demonstrations", "shop-protected", "run.mts"), path.join("eval", "demonstrations", "shop-approved", "run.mts")];
    const isDemonstration = demonstrations.includes(file);
    const names = ["remote-protected-check.test.ts", "remote-check.test.ts", "remote-checkpoint.test.ts", "remote-isolated.test.ts", path.join(".github", "workflows", "tests.yml")];
    // And by the one part of the engine that calls it: what carries out the approved checks of a remote run that
    // was given signed sets. Every line of its code that names it is held below. Its tests name it: one to hold
    // that line, one (run with this file, where a browser can be had) by its own name.
    const carrying = path.join("packages", "agent", "src", "remote", "approved-run.ts");
    const ofTheRun = [carrying, path.join("packages", "agent", "test", "remote-run-approved.test.ts"), path.join("packages", "agent", "test", "remote-protected-check-run.test.ts")];
    if (file === carrying) {
      assert.deepEqual(body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").split("\n").map((line) => line.trim()).filter((line) => refers.test(line)), [
        'import { carryOutProtectedCheck, type ProtectedCheckOptions } from "./protected-check.ts";',
        // (Since stage 2 of docs/design/READ-AFTER-JOURNEY.md, what it gives back may hold the record of the check after a journey.)
        "export type CarryOutOne = (options: ProtectedCheckOptions) => Promise<CheckRecord & { readonly readAfter?: CheckRecord }>;",
        'readonly applicationAuthorities?: ProtectedCheckOptions["applicationAuthorities"];',
        // (And, for a run told to take an inventory after one check's journey, the protected check's option for it,
        // which it hands to that one check alone.)
        'readonly afterJourney?: { readonly bindingId: string } & Omit<NonNullable<ProtectedCheckOptions["afterJourney"]>, "timeLeftMs">;',
        "const carryOut = of.carryOut ?? carryOutProtectedCheck;",
        'let afterJourney: ProtectedCheckOptions["afterJourney"];',
        // (And, for a journey a check of its set is carried out after, the protected check's option for that check,
        // which it hands to that journey's call alone.)
        'let readAfter: ProtectedCheckOptions["readAfter"];',
      ]);
    }
    // And by the page inventory, which looks at pages in that browser and carries no check out: every line of
    // its code that names this file is held here. Its tests name it for the same guards as this one.
    const inventory = path.join("packages", "agent", "src", "remote", "inventory.ts");
    const ofTheInventory = [inventory, path.join("packages", "agent", "test", "remote-inventory.test.ts"), path.join("packages", "agent", "test", "remote-inventory-pages.test.ts")];
    if (file === inventory) {
      assert.deepEqual(body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").split("\n").map((line) => line.trim()).filter((line) => refers.test(line)), [
        'import { readPagesProtected, type ProtectedRefusal } from "./protected-check.ts";',
        'export type InventoryRefused = { refused: "input-not-accepted"; problems: string[] } | { refused: ProtectedRefusal };',
        "const read = await readPagesProtected({ baseUrl: input.origin, paths, pageLimitMs: INVENTORY_LIMITS.pageMs, totalLimitMs }, (page) => takePage(page, input.maxElementsPerPage));",
        // (The shape of what it reads, named once, for the pages of an inventory after a journey too: those are
        // opened by the protected check itself, for the one check a run is told to take an inventory after.)
        'type PagesRead = Extract<Awaited<ReturnType<typeof readPagesProtected<Taken>>>, { pages: unknown }>["pages"];',
      ]);
    }
    // The demonstration is that one file, by its whole path, and no other of its name.
    if (full !== source && !isDemonstration && !ofTheRun.includes(file) && !ofTheInventory.includes(file) && !names.some((name) => file.endsWith(name))) assert.doesNotMatch(body, refers, `${file} refers to the protected check`);
    // The inventory's tests do not open pages themselves: the inventory does.
    if (ofTheInventory.slice(1).includes(file)) assert.doesNotMatch(body, /carryOutProtectedCheck|readPagesProtected\(|from "\.\.\/src\/remote\/protected-check/, `${file} uses the protected check`);
    // The tests of the run do not call it themselves: the run does.
    if (ofTheRun.slice(1).includes(file)) assert.doesNotMatch(body, /carryOutProtectedCheck\(|\bimport\b[^;]*protected-check/, `${file} uses the protected check`);
    // Nothing refers to the demonstration in its turn: no code, no workflow, no script of a package runs it.
    // (The test of a run that carries approved checks out names the whole-chain one, to hold how it calls the run. It does not run it.)
    if (!isDemonstration && file !== ofTheRun[1] && !names.slice(0, 2).some((name) => file.endsWith(name))) assert.doesNotMatch(body, /shop-protected|shop-approved|demonstrations[\\/]/, `${file} refers to the demonstration`);
    // And the demonstration only prints: it writes nothing itself, and says nothing of a trusted result. (The
    // whole-chain one starts a remote run, and that run writes its own result, as any remote run does.)
    // (A tripwire on how it is spelled, not proof of what is printed: the review of each demonstration is that.)
    if (isDemonstration) assert.doesNotMatch(body, /writeFile|appendFile|createWriteStream|verdictsTrusted|trusted["']?\s*[:=]\s*["']?true/i, "the demonstration writes something or speaks of trust");
    // And those name it; they do not call it.
    if (names.slice(1, 4).some((name) => file.endsWith(name))) assert.doesNotMatch(body, /carryOutProtectedCheck|\bimport\b[^;]*protected-check/, `${file} uses the protected check`);
    if (full.startsWith(path.join(root, "packages", "agent", "src"))) assert.doesNotMatch(body, /verdictsTrusted\s*[:=]\s*true/, `${file} writes a trusted result`);
  }
  assert.ok(files > 20);
  // It gives back a record and nothing else: it writes no file of its own and says nothing aloud.
  assert.doesNotMatch(text, /console\.|writeFile|appendFile|createWriteStream|process\.std(out|err)/);
  // And it reads the checkpoint's notes, which hold paths, in these two places and nowhere else, since the owner's
  // decision D4: as they are when a read's window starts, only to tell the window's own from them, and the window's
  // own when the browser is ended, handed straight to the one function that matches them with what the read's pages
  // were seen to start, which answers yes or no. (Until D4 it read none: this held that.)
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.deepEqual(code.split("\n").map((line) => line.trim()).filter((line) => /\bnotes|\.notes\(/.test(line)), [
    "export function chargedToReadAlone(window: NetworkCounts, notes: readonly CheckpointNote[], origin: string, read: { readonly started: boolean; readonly requestsSeen: number; readonly seen: readonly StartedByRead[] }): boolean {",
    'const dealt = notes.filter((note) => note.outcome !== "refused-browser-own");',
    "let notesBefore: ReadonlySet<CheckpointNote> | undefined;",
    "notesBefore = new Set(checkpoint.notes());",
    "notesBefore !== undefined &&",
    "chargedToReadAlone(window, checkpoint.notes().filter((note) => !notesBefore!.has(note)), new URL(options.baseUrl).origin, {",
  ]);
  // And what that function gives back is yes or no: nothing of a note leaves it.
  assert.match(code, /export function chargedToReadAlone\([^)]*\): boolean \{/);
});
