// What a scenario's browser can send that the request filter does not see, and redirects, which the browser follows
// without asking the filter. In a real browser, against applications made here. No model is used.
//
// "Elsewhere" in these tests is another port on this machine: another origin to the browser.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { closeSession, openSession, type SessionOptions } from "../src/execute/run.ts";
import { Manifest, type Scenario } from "../src/schema.ts";

type Seen = { method: string; url: string; body: string };
type Handler = (req: IncomingMessage, body: string) => { status?: number; headers?: Record<string, string | string[]>; type?: string; body?: string | Buffer } | undefined;

/** A server that records every request, every WebSocket it is asked for and every message sent through one. */
function server(handler: Handler) {
  const seen: Seen[] = [];
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", body });
      const answer = handler(req, body) ?? { body: "<!doctype html><title>ok</title><p>ok</p>" };
      res.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "text/html", "access-control-allow-origin": "*", ...(answer.headers ?? {}) });
      res.end(answer.body ?? "");
    });
  });
  s.on("upgrade", (req, socket) => {
    seen.push({ method: "UPGRADE", url: req.url ?? "", body: "" });
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", () => seen.push({ method: "WS-MESSAGE", url: req.url ?? "", body: "" }));
    socket.on("error", () => {});
  });
  return new Promise<{ origin: string; seen: Seen[]; close: () => void }>((resolve) =>
    s.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => s.close() })),
  );
}

// One comparison, so that a session can pass: a scenario with nothing to compare never does. The tests that look at
// the verdict record it as made and matched, and so see what the session itself does to the verdict.
const scenario: Scenario = {
  id: "S1",
  title: "t",
  basis: "exploratory",
  requirementIds: [],
  intent: "",
  fixtures: {},
  assertions: [{ id: "A1", description: "a comparison", kind: "number_equals", expected: { literal: 1 } }],
};
const compared = (open: Awaited<ReturnType<typeof openSession>>) => open.session.assertionResults.push({ assertionId: "A1", expected: 1, actual: 1, pass: true, target: {} });
const writesOf = (seen: Seen[]) => seen.filter((s) => s.method !== "GET" && s.method !== "HEAD").map((s) => `${s.method} ${s.url}`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function session(baseUrl: string, settings: Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">) {
  const dir = await mkdtemp(path.join(tmpdir(), "rp-sends-"));
  return openSession({ scenario, manifest: Manifest.parse({ baseUrl }), outDir: dir, ...settings });
}

/**
 * An application whose first page sends in every way the filter cannot see: WebSockets to itself and elsewhere, a
 * worker shared between pages that posts to both, a request put by for later, and, when it is left, beacons and
 * requests kept alive past the page, to both. The page's title says what it was given.
 */
async function sendingApplication() {
  const elsewhere = await server(() => undefined);
  const E = elsewhere.origin;
  const app = await server((req) => {
    if (req.url === "/shared.js") return { type: "text/javascript", body: `onconnect = () => { fetch("/w/shared", { method: "POST", body: "s" }).catch(() => {}); fetch("${E}/x/shared", { method: "POST", body: "s", mode: "no-cors" }).catch(() => {}); };` };
    if (req.url === "/leave") {
      return {
        body: `<!doctype html><title>leave</title><script>
          addEventListener("pagehide", () => {
            navigator.sendBeacon("/w/beacon", "b"); navigator.sendBeacon("${E}/x/beacon", "b");
            fetch("/w/keepalive", { method: "POST", body: "k", keepalive: true }).catch(() => {});
            fetch(new Request("${E}/x/keepalive", { method: "POST", body: "k", keepalive: true, mode: "no-cors" })).catch(() => {});
            // Not even a read: nothing a page sends as it is left is routed.
            fetch("/w/plain", { method: "POST", body: "p" }).catch(() => {});
            new Image().src = "/w/image"; new Image().src = "${E}/x/image";
          });
        </script>`,
      };
    }
    if (req.url === "/") {
      return {
        body: `<!doctype html><title>start</title><script>
          // Each socket says when it opened (after sending) or closed, so the test waits for both and no longer.
          window.sockets = {};
          const own = new WebSocket(location.origin.replace("http", "ws") + "/socket");
          own.onopen = () => { own.send("DELETE account 42"); sockets.own = "open"; }; own.onclose = () => { sockets.own ??= "closed"; };
          const far = new WebSocket("${E.replace("http", "ws")}/socket");
          far.onopen = () => { far.send("m"); sockets.far = "open"; }; far.onclose = () => { sockets.far ??= "closed"; };
          try { new SharedWorker("/shared.js").port.start(); } catch (e) {}
          try { fetchLater("/w/later", { method: "POST", body: "z", activateAfter: 0 }); } catch (e) {}
          document.title = [
            "SharedWorker " + typeof SharedWorker,
            "fetchLater " + typeof fetchLater,
            "beacon " + (typeof navigator.sendBeacon === "function" ? navigator.sendBeacon("/w/beacon-now", "b") : "none"),
            "keepalive " + new Request("/x", { method: "POST", body: "k", keepalive: true }).keepalive,
            "instanceof " + (new Request("/x") instanceof Request),
          ].join(", ");
        </script>`,
      };
    }
    return undefined;
  });
  return { app, elsewhere, close: () => (app.close(), elsewhere.close()) };
}

async function visit(settings: Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">) {
  const { app, elsewhere, close } = await sendingApplication();
  try {
    const open = await session(app.origin, settings);
    const page = open.session.page;
    await page.goto(app.origin, { waitUntil: "load" });
    await page.waitForFunction(() => Object.keys((window as unknown as { sockets: object }).sockets).length === 2, null, { timeout: 10_000 });
    await pause(1200);
    const title = await page.title();
    await page.goto(`${app.origin}/leave`, { waitUntil: "load" });
    await page.goto(app.origin, { waitUntil: "load" });
    await pause(1200);
    open.session.outcome = { kind: "completed", reason: "done" };
    await closeSession(open, { mode: "replay" });
    await pause(300);
    const sent = [...writesOf(app.seen), ...app.seen.filter((s) => s.method === "GET" && s.url.startsWith("/w/")).map((s) => `GET ${s.url}`)];
    return { title, app: sent, elsewhere: elsewhere.seen.map((s) => `${s.method} ${s.url}`) };
  } finally {
    close();
  }
}

test("with writes none, nothing the filter cannot see reaches the application or anywhere else, confined or not", async () => {
  for (const confine of [false, true]) {
    const seen = await visit({ writes: "none", confine, thirdPartyAssets: true });
    assert.equal(seen.title, "SharedWorker undefined, fetchLater undefined, beacon false, keepalive false, instanceof true", `confine ${confine}`);
    // No WebSocket to the application itself, no shared worker's post, no beacon, no request kept alive, and
    // nothing sent as the page was left.
    assert.deepEqual(seen.app, [], `confine ${confine}: what reached the application`);
    assert.deepEqual(seen.elsewhere, [], `confine ${confine}: what reached elsewhere`);
  }
});

test("a write list opens no WebSocket either, and takes the same ways of sending from the page", async () => {
  const seen = await visit({ writes: ["POST /login"], confine: false, thirdPartyAssets: false });
  assert.match(seen.title, /^SharedWorker undefined, fetchLater undefined, beacon false, keepalive false/);
  assert.deepEqual(seen.app, []);
  assert.deepEqual(seen.elsewhere, []);
});

test("with every write allowed and the page confined, a WebSocket goes to the application only, and the page is still not given the rest", async () => {
  const seen = await visit({ writes: "all", confine: true, thirdPartyAssets: false });
  assert.match(seen.title, /^SharedWorker undefined, fetchLater undefined, beacon false, keepalive false/);
  assert.ok(seen.app.includes("UPGRADE /socket"), `the application's own socket opens: ${JSON.stringify(seen.app)}`);
  assert.ok(seen.app.includes("WS-MESSAGE /socket"));
  assert.ok(!seen.app.some((w) => w.startsWith("POST")), `no shared worker's post, beacon or request kept alive: ${JSON.stringify(seen.app)}`);
  assert.ok(!seen.app.includes("GET /w/image"), "nothing sent as the page was left");
  assert.deepEqual(seen.elsewhere, []);
});

test("with the defaults, the page keeps what it had and its WebSockets open anywhere, as before", async () => {
  const seen = await visit({});
  assert.match(seen.title, /^SharedWorker function, fetchLater function, beacon true, keepalive true/);
  assert.ok(seen.app.includes("UPGRADE /socket"));
  assert.ok(seen.app.includes("GET /w/image"), `the page still does what it does as it is left: ${JSON.stringify(seen.app)}`);
  assert.ok(seen.elsewhere.includes("UPGRADE /socket"), `the socket elsewhere opens: ${JSON.stringify(seen.elsewhere)}`);
});

// ---- redirects --------------------------------------------------------------

/** An application that redirects in every way at issue, and another origin it redirects to. */
async function redirectingApplication() {
  const elsewhere = await server(() => undefined);
  const E = elsewhere.origin;
  const page = (title: string, body = "") => ({ body: `<!doctype html><title>${title}</title>${body}` });
  const app = await server((req, body) => {
    const url = req.url ?? "/";
    if (url === "/out") return { status: 302, headers: { location: `${E}/landed` } };
    if (url === "/hop1") return { status: 302, headers: { location: "/hop2" } };
    if (url === "/hop2") return { status: 302, headers: { location: `${E}/two-hops` } };
    if (url === "/login" && req.method === "POST") return { status: 307, headers: { location: `${E}/stolen` } };
    if (url === "/a" && req.method === "POST") return { status: 307, headers: { location: "/b" } };
    if (url === "/b" && req.method === "POST") return { status: 303, headers: { location: `/c?got=${encodeURIComponent(body)}` } };
    if (url === "/forms") {
      return page(
        "forms",
        `<form method="post" action="/login"><input name="password" value="hunter2"><button>Sign in</button></form>
         <form method="post" action="/a"><input name="v" value="carried"><button>Carry</button></form>`,
      );
    }
    return undefined;
  });
  return { app, elsewhere, close: () => (app.close(), elsewhere.close()) };
}

test("a redirect of the page to another origin is refused, and the scenario cannot pass, confined or not", async () => {
  const { app, elsewhere, close } = await redirectingApplication();
  try {
    for (const confine of [false, true]) {
      const open = await session(app.origin, { writes: "all", confine, thirdPartyAssets: true });
      const failed = await open.session.page.goto(`${app.origin}/out`).then(() => "", (error: Error) => error.message.split("\n")[0]!);
      assert.match(failed, /net::ERR_FAILED/, `confine ${confine}`);
      assert.equal(open.session.sentAway, elsewhere.origin);
      open.session.outcome = { kind: "completed", reason: "Finished." };
      compared(open);
      const result = await closeSession(open, { mode: "replay" });
      assert.equal(result.verdict, "blocked", `confine ${confine}`);
      assert.match(result.reason, new RegExp(`sent the page on to ${elsewhere.origin.replace(/[.:/]/g, "\\$&")} with a redirect`));
    }
    assert.deepEqual(elsewhere.seen, [], "the browser never went there");
  } finally {
    close();
  }
});

test("a 307 that would carry an allowed sign-in and its password to another origin is refused, whatever the settings", async () => {
  const { app, elsewhere, close } = await redirectingApplication();
  try {
    for (const writes of [["POST /login"], "all"] as const) {
      const open = await session(app.origin, { writes: writes === "all" ? "all" : [...writes], confine: true, thirdPartyAssets: true });
      await open.session.page.goto(`${app.origin}/forms`);
      await open.session.page.getByRole("button", { name: "Sign in" }).click();
      await pause(500);
      open.session.outcome = { kind: "completed", reason: "Finished." };
      await closeSession(open, { mode: "replay" });
    }
    assert.deepEqual(writesOf(app.seen), ["POST /login", "POST /login"], "the sign-in itself was sent, once each time");
    assert.deepEqual(elsewhere.seen, [], "nothing, and no password, reached the other origin");
  } finally {
    close();
  }
});

test("a write carried on to the application by a 307 is checked again, and a page the browser is sent to after it opens", async () => {
  const { app, close } = await redirectingApplication();
  try {
    // Allowed: the write is carried on with its body, and the 303 after it takes the page to its address.
    let open = await session(app.origin, { writes: ["POST /a", "POST /b"], confine: true });
    await open.session.page.goto(`${app.origin}/forms`);
    await open.session.page.getByRole("button", { name: "Carry" }).click();
    await open.session.page.waitForURL("**/c?**");
    assert.equal(new URL(open.session.page.url()).searchParams.get("got"), "v=carried");
    open.session.outcome = { kind: "completed", reason: "Finished." };
    compared(open);
    assert.equal((await closeSession(open, { mode: "replay" })).verdict, "passed");
    assert.deepEqual(writesOf(app.seen), ["POST /a", "POST /b"]);
    // Not allowed: the list names /a but not /b, so the write stops at /a and /b hears nothing.
    app.seen.length = 0;
    open = await session(app.origin, { writes: ["POST /a"], confine: true });
    await open.session.page.goto(`${app.origin}/forms`);
    await open.session.page.getByRole("button", { name: "Carry" }).click();
    await pause(500);
    open.session.outcome = { kind: "completed", reason: "Finished." };
    await closeSession(open, { mode: "replay" });
    assert.deepEqual(writesOf(app.seen), ["POST /a"]);
  } finally {
    close();
  }
});

test("a page sent on by a redirect the browser follows without asking the filter is seen, and the scenario cannot pass", async () => {
  // /hop1 sends the page to /hop2, which the filter allows; the browser asks /hop2 itself, and /hop2 sends it on
  // to another origin. That second redirect is not refused here (it is for a filter on the network): it is seen.
  const { app, elsewhere, close } = await redirectingApplication();
  try {
    const open = await session(app.origin, { writes: "none", confine: false });
    await open.session.page.goto(`${app.origin}/hop1`).catch(() => {});
    assert.equal(open.session.sentAway, elsewhere.origin);
    open.session.outcome = { kind: "completed", reason: "Finished." };
    compared(open);
    assert.equal((await closeSession(open, { mode: "replay" })).verdict, "blocked");
  } finally {
    close();
  }
});

test("pages the filter sends for the browser keep their cookies and arrive decoded", async () => {
  const cookies = await server((req): ReturnType<Handler> => {
    // Two cookies in one answer, as a sign-in may set them.
    if (req.url === "/sign-in" && req.method === "POST") return { status: 303, headers: { location: "/account", "set-cookie": ["sid=1.abc; Path=/; HttpOnly; SameSite=Lax", "theme=dark; Path=/"] } };
    if (req.url === "/account") return { body: `<!doctype html><title>account</title><p id="who">${req.headers.cookie ?? "no cookie"}</p>` };
    if (req.url === "/zipped") return { headers: { "content-encoding": "gzip" }, body: gzipSync(Buffer.from("<!doctype html><title>zipped</title><p id=z>unzipped</p>")) };
    return { body: `<!doctype html><title>start</title><form method="post" action="/sign-in"><button>Sign in</button></form>` };
  });
  try {
    const open = await session(cookies.origin, { writes: "all", confine: true });
    const page = open.session.page;
    await page.goto(cookies.origin);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/account");
    assert.equal(await page.locator("#who").innerText(), "sid=1.abc; theme=dark");
    const sid = (await open.session.context.cookies()).find((c) => c.name === "sid");
    assert.equal(sid?.httpOnly, true, "the cookie keeps what it was set with");
    await page.goto(`${cookies.origin}/zipped`);
    assert.equal(await page.locator("#z").innerText(), "unzipped");
    open.session.outcome = { kind: "completed", reason: "Finished." };
    compared(open);
    assert.equal((await closeSession(open, { mode: "replay" })).verdict, "passed");
  } finally {
    cookies.close();
  }
});
