// RPAI-33 part c1: an approved check carried out in the browser that can reach nothing but the target, with what
// it sends held by the engine and let go through the network checkpoint. Stand-in applications made here, on
// this machine; no model. Nothing here is used by a run, and a test below holds a tripwire on that.
//
// Whether such a browser can be had depends on the machine. Where it can, these tests carry checks out in it.
// Where it cannot, they show that the check says nothing and asks nothing of the application.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Binding } from "../src/remote/binding.ts";
import { UNVERIFIED_REASONS } from "../src/remote/check.ts";
import { CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES } from "../src/remote/checkpoint.ts";
import { namespaceCommand } from "../src/remote/isolated.ts";
import { carryOutProtectedCheck, notAccounted, type NetworkCounts, type ProtectedCheckRecord } from "../src/remote/protected-check.ts";
import { sha256Hex } from "../src/remote/request.ts";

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
type Extra = { account?: string; purchase?: (ledger: Ledger) => void };
/** An account with a balance, a page to buy on, and a purchase that adds 100 to the balance. The address has something in it nobody else is to see. */
const TOKEN = "tok-5f1d-not-for-reports";
async function app(extra: Extra = {}): Promise<{ baseUrl: string; server: Server; ledger: Ledger }> {
  const ledger: Ledger = { balance: 0, count: 0, requests: [], marked: 0 };
  const page = (body: string) => `<html><body style="margin:0">${body}</body></html>`;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      ledger.requests.push(`${request.method} ${request.url}`);
      if (request.headers[CHECKPOINT_MARK_HEADER] !== undefined) ledger.marked += 1;
      const key = `${request.method} ${(request.url ?? "/").split("?")[0]}`;
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(page(body));
      if (key === `GET /${TOKEN}/account`) return void html(`<p data-testid="balance">${ledger.balance}</p><p data-testid="count">${ledger.count}</p>${extra.account ?? ""}`);
      if (key === `GET /${TOKEN}/buy`) return void html(`<button onclick="fetch('/${TOKEN}/purchase', { method: 'POST' })">Buy</button>`);
      if (key === `POST /${TOKEN}/purchase`) {
        (extra.purchase ?? ((held) => void ((held.balance += 100), (held.count += 1))))(ledger);
        return void response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      }
      if (key === "POST /fixture") return void response.writeHead(200, { "content-type": "application/json" }).end("{}");
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, ledger };
}
const close = (server: Server) => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve())));

// ---- a binding -----------------------------------------------------------------

const testid = (value: string) => ({ by: "testid" as const, value });
const reading = (id: string) => ({ path: `/${TOKEN}/account`, locator: testid(id), valueKind: "number" as const, unit: "plain" as const });
const see = (id: string, value: string) => ({ kind: "see" as const, reading: reading(id), expected: { from: "literal" as const, value } });
/** "After a purchase the balance is 100": the count and the balance before, the purchase, its witness, the balance after. */
function bound(change: Record<string, unknown> = {}): { binding: Binding; criteria: string } {
  const criteria = "100 is the value shown when the journey is done.";
  const binding = Binding.parse({
    formatVersion: 1,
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
  return { binding, criteria };
}
const carry = (baseUrl: string, change: Record<string, unknown> = {}, runId = "run-1") => carryOutProtectedCheck({ baseUrl, runId, ...bound(change) });

const NONE: NetworkCounts = { forwarded: 0, "refused-unmarked": 0, "refused-origin": 0, "refused-upgrade": 0, "refused-malformed": 0, "upstream-failed": 0 };
/** What a record may hold: fixed words and numbers. Nothing of any request. */
function holdsNothingOfARequest(record: ProtectedCheckRecord, baseUrl: string) {
  const text = JSON.stringify(record);
  for (const kept of [TOKEN, "/account", "/purchase", "/buy", new URL(baseUrl).host, new URL(baseUrl).port, CHECKPOINT_MARK_HEADER]) assert.equal(text.includes(kept), false, `the record holds ${kept}`);
  assert.deepEqual(Object.keys(record).filter((key) => !["bindingId", "bindingSha256", "outcome", "reason", "refused", "contradictionSeen", "expected", "finalReadings", "stepsDone", "writesCounted", "requestsSeen", "lastWriteAfterMs", "durationMs", "network"].includes(key)), []);
  if (record.network) assert.deepEqual(Object.keys(record.network).sort(), [...CHECKPOINT_OUTCOMES].sort());
}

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
    assert.deepEqual({ ...record.network, forwarded: 0 }, NONE);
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

  test("an application that does not do what the criteria say is failed, as before", async () => {
    const { baseUrl, server, ledger } = await app({ purchase: (held) => void (held.count += 1) });
    try {
      const record = await carry(baseUrl);
      assert.equal(record.outcome, "failed", JSON.stringify(record));
      assert.equal(record.contradictionSeen, true);
      assert.equal(ledger.count, 1);
      assert.deepEqual({ ...record.network!, forwarded: 0 }, NONE);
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
      assert.deepEqual({ ...record.network!, forwarded: 0 }, NONE);
      assert.equal(reached, 0);
    } finally {
      await close(server);
      await close(other);
    }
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

// ---- the rule by itself --------------------------------------------------------

test("anything refused, anything that failed on the way, and anything forwarded that was not seen, is unaccounted", () => {
  assert.equal(notAccounted(NONE, 0), undefined);
  assert.equal(notAccounted({ ...NONE, forwarded: 12 }, 12), undefined);
  // Fewer forwarded than seen is ordinary: the browser gave a request up before it was sent.
  assert.equal(notAccounted({ ...NONE, forwarded: 11 }, 12), undefined);
  assert.equal(notAccounted({ ...NONE, forwarded: 13 }, 12), "request-not-accounted");
  for (const outcome of ["refused-unmarked", "refused-origin", "refused-upgrade", "refused-malformed"] as const) assert.equal(notAccounted({ ...NONE, forwarded: 3, [outcome]: 1 }, 12), "request-not-accounted", outcome);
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

// ---- used by nothing -----------------------------------------------------------

test("the protected check is used by nothing: no run calls it, and nothing here writes a trusted result", async () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const source = path.join(root, "packages", "agent", "src", "remote", "protected-check.ts");
  const text = await readFile(source, "utf8");
  const exported = [...text.matchAll(/^export\s+(?:async\s+)?[a-z]+\s+([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]!).sort();
  assert.equal(exported.length, [...text.matchAll(/^export\b/gm)].length, "every export is one this test can name");
  assert.deepEqual(exported, ["NetworkCounts", "ProtectedCheckOptions", "ProtectedCheckRecord", "carryOutProtectedCheck", "notAccounted"]);
  const refers = new RegExp(`protected-check|\\b(?:${exported.join("|")})\\b`);
  let files = 0;
  for (const file of await readdir(root, { recursive: true })) {
    const parts = file.split(path.sep);
    if (!/\.(?:[cm]?[jt]sx?|json|ya?ml|sh)$/.test(file) || parts.includes("node_modules") || parts[0] === ".git") continue;
    files += 1;
    const full = path.join(root, file);
    const body = await readFile(full, "utf8");
    // Named by its own tests, by the job that runs them, and by the tripwires of the three parts it puts together, which name it to let it be.
    const names = ["remote-protected-check.test.ts", "remote-check.test.ts", "remote-checkpoint.test.ts", "remote-isolated.test.ts", path.join(".github", "workflows", "tests.yml")];
    if (full !== source && !names.some((name) => file.endsWith(name))) assert.doesNotMatch(body, refers, `${file} refers to the protected check`);
    // And those name it; they do not call it.
    if (names.slice(1, 4).some((name) => file.endsWith(name))) assert.doesNotMatch(body, /carryOutProtectedCheck|\bimport\b[^;]*protected-check/, `${file} uses the protected check`);
    if (full.startsWith(path.join(root, "packages", "agent", "src"))) assert.doesNotMatch(body, /verdictsTrusted\s*[:=]\s*true/, `${file} writes a trusted result`);
  }
  assert.ok(files > 20);
  // It gives back a record and nothing else: it writes no file of its own and says nothing aloud.
  assert.doesNotMatch(text, /console\.|writeFile|appendFile|createWriteStream|process\.std(out|err)/);
  // And it does not read the checkpoint's notes, which hold paths.
  assert.doesNotMatch(text, /\.notes\(/);
});
