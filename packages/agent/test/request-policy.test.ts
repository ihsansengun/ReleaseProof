// What the browser of a run may send: to the application, what its write policy allows; anywhere else, nothing,
// unless the manifest lets pages load what they render with from other origins, and then only that.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { browserRequestAllowed, networkFilter, publicHttpsAddress, type BrowserRequest, type RequestPolicy } from "../src/execute/request-policy.ts";
import { Manifest, type Scenario } from "../src/schema.ts";

const APP = "https://app.example.com";
const CDN = "https://cdn.assets-host.net";
const policy = (over: Partial<RequestPolicy> = {}): RequestPolicy => ({ origin: APP, writes: "all", thirdPartyAssets: false, ...over });
const req = (url: string, method = "GET", resourceType = "fetch", isNavigation = false): BrowserRequest => ({ url, method, resourceType, isNavigation });

// [what, policy, request, allowed]
const MATRIX: [string, Partial<RequestPolicy>, BrowserRequest, boolean][] = [
  // The application's own origin: its write policy, as before.
  ["own page", {}, req(`${APP}/`, "GET", "document", true), true],
  ["own HEAD, writes none", { writes: "none" }, req(`${APP}/x`, "HEAD"), true],
  ["own GET, writes none", { writes: "none" }, req(`${APP}/x?q=1`, "GET", "document", true), true],
  ["own POST, writes all", {}, req(`${APP}/form`, "POST", "document", true), true],
  ["own POST, writes none", { writes: "none" }, req(`${APP}/form`, "POST", "document", true), false],
  ["own DELETE, writes none", { writes: "none" }, req(`${APP}/item/1`, "DELETE"), false],
  ["own POST named", { writes: ["POST /sign-in"] }, req(`${APP}/sign-in`, "POST"), true],
  ["own POST not named", { writes: ["POST /sign-in"] }, req(`${APP}/other`, "POST"), false],
  ["own PUT on a named POST path", { writes: ["POST /sign-in"] }, req(`${APP}/sign-in`, "PUT"), false],
  ["own POST under a named prefix", { writes: ["POST /api/*"] }, req(`${APP}/api/a/b`, "POST"), true],
  ["own POST outside a named prefix", { writes: ["POST /api/*"] }, req(`${APP}/apix`, "POST"), false],
  ["own origin, third-party setting on, writes none", { writes: "none", thirdPartyAssets: true }, req(`${APP}/form`, "POST"), false],
  // Another origin with the setting off: nothing, whatever it is.
  ["script elsewhere, off", {}, req(`${CDN}/a.js`, "GET", "script"), false],
  ["image elsewhere, off", {}, req(`${CDN}/a.png`, "GET", "image"), false],
  ["stylesheet elsewhere, off", {}, req(`${CDN}/a.css`, "GET", "stylesheet"), false],
  ["read elsewhere, off", {}, req(`${CDN}/data.json`, "GET", "fetch"), false],
  ["another port of the same host is another origin", {}, req("https://app.example.com:8443/", "GET", "script"), false],
  // Another origin with the setting on: what a page renders with, read only.
  ...(["script", "stylesheet", "image", "font", "media"] as const).flatMap((type): [string, Partial<RequestPolicy>, BrowserRequest, boolean][] => [
    [`GET ${type} elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/x`, "GET", type), true],
    [`HEAD ${type} elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/x`, "HEAD", type), true],
    [`POST ${type} elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/x`, "POST", type), false],
  ]),
  ["GET fetch elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/data.json`, "GET", "fetch"), true],
  ["GET xhr elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/data.json`, "GET", "xhr"), true],
  ["HEAD fetch elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/data.json`, "HEAD", "fetch"), false],
  ...(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const).flatMap((method): [string, Partial<RequestPolicy>, BrowserRequest, boolean][] => [
    [`${method} fetch elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/collect`, method, "fetch"), false],
    [`${method} xhr elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/collect`, method, "xhr"), false],
    [`${method} elsewhere, on, writes all`, { thirdPartyAssets: true, writes: "all" }, req(`${CDN}/collect`, method, "other"), false],
  ]),
  ["a beacon elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/b`, "POST", "ping"), false],
  // Navigation stays on the application.
  ["navigation elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/`, "GET", "document", true), false],
  ["a frame from elsewhere, on", { thirdPartyAssets: true }, req(`${CDN}/frame`, "GET", "document", true), false],
  ["a document that is not a navigation, on", { thirdPartyAssets: true }, req(`${CDN}/doc`, "GET", "document", false), false],
  ["a navigation typed as a script, on", { thirdPartyAssets: true }, req(`${CDN}/x`, "GET", "script", true), false],
  // Kinds that are neither rendered with nor a read.
  ...(["websocket", "eventsource", "manifest", "texttrack", "other", ""] as const).map((type): [string, Partial<RequestPolicy>, BrowserRequest, boolean] => [`GET ${type || "(no type)"} elsewhere, on`, { thirdPartyAssets: true }, req(`${CDN}/x`, "GET", type), false]),
  // Only https on its default port, to a public name.
  ["http elsewhere, on", { thirdPartyAssets: true }, req("http://cdn.assets-host.net/a.js", "GET", "script"), false],
  ["https on another port, on", { thirdPartyAssets: true }, req("https://cdn.assets-host.net:8443/a.js", "GET", "script"), false],
  ["https on port 443 written out, on", { thirdPartyAssets: true }, req("https://cdn.assets-host.net:443/a.js", "GET", "script"), true],
  ["credentials in the address, on", { thirdPartyAssets: true }, req("https://u:p@cdn.assets-host.net/a.js", "GET", "script"), false],
  ...[
    "https://127.0.0.1/a.js",
    "https://10.0.0.8/a.js",
    "https://192.168.1.1/a.js",
    "https://169.254.169.254/latest/meta-data",
    "https://2130706433/a.js",
    "https://0x7f.1/a.js",
    "https://[::1]/a.js",
    "https://[fdaa::3]/a.js",
    "https://localhost/a.js",
    "https://localhost./a.js",
    "https://assets.localhost/a.js",
    "https://intranet/a.js",
    "https://printer.local/a.js",
    "https://metadata.google.internal/a.js",
    "https://other-app.flycast/a.js",
    "https://cdn.home.arpa/a.js",
    "https://cdn.lan/a.js",
    "https://cdn.test/a.js",
  ].map((url): [string, Partial<RequestPolicy>, BrowserRequest, boolean] => [`not a public name: ${url}`, { thirdPartyAssets: true }, req(url, "GET", "image"), false]),
  ["an address that cannot be read", { thirdPartyAssets: true }, req("not a url", "GET", "image"), false],
];

test("the request policy, case by case", () => {
  for (const [what, over, request, allowed] of MATRIX) {
    assert.equal(browserRequestAllowed(policy(over), request), allowed, what);
  }
});

test("a public https address is a name on the default port with no credentials", () => {
  assert.ok(publicHttpsAddress(new URL("https://fonts.example-cdn.com/a.woff2")));
  assert.ok(publicHttpsAddress(new URL("https://CDN.Example-Cdn.COM./a.js")));
  assert.ok(!publicHttpsAddress(new URL("wss://cdn.example-cdn.com/")));
  assert.ok(!publicHttpsAddress(new URL("https://cdn/a.js")));
});

/** A route as Playwright hands it to a handler, recording what the handler did with it. */
function standIn(url: string, method: string, resourceType: string, isNavigation: boolean) {
  const did: string[] = [];
  const route = {
    request: () => ({ url: () => url, method: () => method, resourceType: () => resourceType, isNavigationRequest: () => isNavigation }),
    continue: async () => void did.push("continue"),
    abort: async () => void did.push("abort"),
  };
  return { route: route as unknown as Parameters<ReturnType<typeof networkFilter>>[0], did };
}

test("the network filter reads each request as Playwright gives it, and asks for the policy every time", async () => {
  let current = policy({ thirdPartyAssets: true });
  const filter = networkFilter(() => current);
  const cases: [string, string, string, boolean, string][] = [
    [`${CDN}/a.js`, "GET", "script", false, "continue"],
    [`${CDN}/`, "GET", "document", true, "abort"],
    [`${CDN}/c`, "POST", "fetch", false, "abort"],
    [`${APP}/form`, "POST", "document", true, "continue"],
  ];
  for (const [url, method, type, navigation, expected] of cases) {
    const { route, did } = standIn(url, method, type, navigation);
    await filter(route);
    assert.deepEqual(did, [expected], `${method} ${url} (${type})`);
  }
  // Tightened while it runs: the next request is held to the new policy.
  current = policy({ thirdPartyAssets: true, writes: "none" });
  const own = standIn(`${APP}/form`, "POST", "document", true);
  await filter(own.route);
  assert.deepEqual(own.did, ["abort"]);
});

test("the manifest's three settings keep their earlier behaviour unless given, and refuse what they cannot mean", () => {
  const plain = Manifest.parse({ baseUrl: APP });
  assert.deepEqual(manifestPolicy(plain), { writes: "all", confine: false, thirdPartyAssets: false });
  const strict = Manifest.parse({ baseUrl: APP, writes: "none", confine: true, thirdPartyAssets: true });
  assert.deepEqual(manifestPolicy(strict), { writes: "none", confine: true, thirdPartyAssets: true });
  assert.deepEqual(Manifest.parse({ baseUrl: APP, writes: ["POST /sign-in", "DELETE /api/*"] }).writes, ["POST /sign-in", "DELETE /api/*"]);
  for (const writes of ["some", ["post /x"], ["POST x"], ["POST /a*b"], ["POST  /x"], ["POST /x y"], [""]]) {
    assert.throws(() => Manifest.parse({ baseUrl: APP, writes }), Error, JSON.stringify(writes));
  }
  for (const value of ["yes", 1, null]) {
    assert.throws(() => Manifest.parse({ baseUrl: APP, confine: value }));
    assert.throws(() => Manifest.parse({ baseUrl: APP, thirdPartyAssets: value }));
  }
});

// ---- in a real browser ------------------------------------------------------

type Seen = { method: string; url: string };
function server(handler: (req: IncomingMessage, seen: Seen[]) => { type?: string; body: string }) {
  const seen: Seen[] = [];
  const s = createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "" });
    const { type = "text/html", body } = handler(req, seen);
    res.writeHead(200, { "content-type": type });
    res.end(body);
  });
  s.on("upgrade", (req, socket) => {
    seen.push({ method: "UPGRADE", url: req.url ?? "" });
    socket.destroy();
  });
  return new Promise<{ origin: string; seen: Seen[]; close: () => void }>((resolve) =>
    s.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => s.close() })),
  );
}

const scenario: Scenario = { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "", fixtures: {}, assertions: [] };

test("in the browser: writes none stops the application's own form, and nothing is sent elsewhere, the setting on or off", async () => {
  const elsewhere = await server(() => ({ type: "text/plain", body: "x" }));
  const app = await server((req) =>
    req.url === "/"
      ? {
          body: `<!doctype html><title>t</title>
            <link rel="stylesheet" href="${elsewhere.origin}/s.css"><script src="${elsewhere.origin}/s.js"></script>
            <img src="${elsewhere.origin}/i.png" alt="">
            <form method="post" action="/submit"><button type="submit">Send</button></form>
            <script>fetch("${elsewhere.origin}/collect", { method: "POST", body: "x" }).catch(() => {}); fetch("${elsewhere.origin}/read").catch(() => {});</script>`,
        }
      : { body: "<!doctype html><title>sent</title><p>Sent</p>" },
  );
  const dir = await mkdtemp(path.join(tmpdir(), "rp-policy-"));
  try {
    for (const thirdPartyAssets of [false, true]) {
      const manifest = Manifest.parse({ baseUrl: app.origin, writes: "none", thirdPartyAssets });
      const open = await openSession({ scenario, manifest, outDir: path.join(dir, String(thirdPartyAssets)), ...manifestPolicy(manifest) });
      const page = open.session.page;
      await page.goto(app.origin, { waitUntil: "load" });
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: "Send" }).click({ noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(500);
      // A navigation elsewhere is refused too.
      await page.goto(`${elsewhere.origin}/page`).catch(() => {});
      open.session.outcome = { kind: "completed", reason: "done" };
      await closeSession(open, { mode: "replay" });
    }
    assert.ok(app.seen.some((s) => s.method === "GET" && s.url === "/"), "the page itself loads");
    assert.deepEqual(app.seen.filter((s) => s.method !== "GET" && s.method !== "HEAD"), [], "no write reached the application");
    // The other origin here is a plain-http address by number: refused even with the setting on.
    assert.deepEqual(elsewhere.seen, [], "nothing reached the other origin");
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("in the browser: with the defaults the application's own form is sent as before", async () => {
  const app = await server((req) =>
    req.url === "/" ? { body: `<!doctype html><title>t</title><form method="post" action="/submit"><button type="submit">Send</button></form>` } : { body: "<!doctype html><title>sent</title><p>Sent</p>" },
  );
  const dir = await mkdtemp(path.join(tmpdir(), "rp-policy-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin });
    const open = await openSession({ scenario, manifest, outDir: dir, ...manifestPolicy(manifest) });
    await open.session.page.goto(app.origin, { waitUntil: "load" });
    await open.session.page.getByRole("button", { name: "Send" }).click();
    await open.session.page.getByText("Sent").waitFor();
    open.session.outcome = { kind: "completed", reason: "done" };
    await closeSession(open, { mode: "replay" });
    assert.deepEqual(app.seen.filter((s) => s.method === "POST").map((s) => s.url), ["/submit"]);
  } finally {
    app.close();
  }
});
