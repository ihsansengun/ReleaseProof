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
import { browserRequestAllowed, localAddress, networkFilter, publicHttpsAddress, redirectOf, type BrowserRequest, type RequestPolicy } from "../src/execute/request-policy.ts";
import { loadManifest } from "../src/env.ts";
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
  // A name with an empty label is not taken for another: "localhost.." is not public, however it resolves.
  for (const address of ["https://localhost../", "https://foo.localhost../", "https://localhost.../", "https://cdn.test../", "https://a..example-cdn.com/", "https://.example-cdn.com/"]) {
    assert.ok(!publicHttpsAddress(new URL(address)), address);
  }
});

test("an application at a local or private address is told apart from one that is not", () => {
  // Only such an application's origin gets the local network back (see `openSession`).
  for (const address of ["http://127.0.0.1:3000/", "http://localhost:3000/", "http://shop.test/", "http://app/", "http://10.1.2.3/", "http://172.20.0.5/", "http://192.168.1.9/", "http://169.254.169.254/", "http://100.64.0.1/", "http://0.0.0.0/", "http://[::1]:8080/", "http://[fd12::1]/", "http://[fe80::1]/", "http://[::ffff:7f00:1]/", "http://my-app.internal/", "http://localhost../"]) {
    assert.ok(localAddress(new URL(address)), address);
  }
  for (const address of ["https://shop.example-host.com/", "http://shop.example-host.com/", "http://93.184.216.34/", "http://172.32.0.1/", "http://[2001:db8::1]/", "https://my-app.fly.dev/"]) {
    assert.ok(!localAddress(new URL(address)), address);
  }
});

/**
 * A route as Playwright hands it to a handler, recording what the handler did with it. `answers` are what sending
 * the request from the handler gets, one after another: a status and a Location.
 */
function standIn(url: string, method: string, resourceType: string, isNavigation: boolean, answers: { status: number; location?: string }[] = [{ status: 200 }]) {
  const did: string[] = [];
  const route = {
    request: () => ({ url: () => url, method: () => method, resourceType: () => resourceType, isNavigationRequest: () => isNavigation }),
    continue: async () => void did.push("continue"),
    abort: async () => void did.push("abort"),
    fetch: async (options: { url?: string; maxRedirects?: number }) => {
      did.push(`fetch ${options.url ?? url} maxRedirects=${options.maxRedirects}`);
      const answer = answers.shift() ?? { status: 200 };
      return { status: () => answer.status, headers: () => ({ ...(answer.location === undefined ? {} : { location: answer.location }), "content-encoding": "gzip", "content-length": "9", "x-kept": "1" }) };
    },
    fulfill: async (options: { response: { status(): number }; headers: Record<string, string> }) => void did.push(`fulfill ${options.response.status()} ${Object.keys(options.headers).sort().join(",")}`),
  };
  return { route: route as unknown as Parameters<ReturnType<typeof networkFilter>>[0], did };
}

test("the network filter reads each request as Playwright gives it, and asks for the policy every time", async () => {
  let current = policy({ thirdPartyAssets: true });
  const filter = networkFilter(() => current);
  // A read that is not a navigation goes to the browser's own network; a navigation and a write are sent from the
  // filter, with no redirect followed, and the browser is given the answer, decoded.
  const sent = (url: string) => [`fetch ${url} maxRedirects=0`, "fulfill 200 x-kept"];
  const cases: [string, string, string, boolean, string[]][] = [
    [`${CDN}/a.js`, "GET", "script", false, ["continue"]],
    [`${APP}/data.json`, "GET", "fetch", false, ["continue"]],
    [`${CDN}/`, "GET", "document", true, ["abort"]],
    [`${CDN}/c`, "POST", "fetch", false, ["abort"]],
    [`${APP}/form`, "POST", "document", true, sent(`${APP}/form`)],
    [`${APP}/`, "GET", "document", true, sent(`${APP}/`)],
    [`${APP}/api/x`, "DELETE", "fetch", false, sent(`${APP}/api/x`)],
  ];
  for (const [url, method, type, navigation, expected] of cases) {
    const { route, did } = standIn(url, method, type, navigation);
    await filter(route);
    assert.deepEqual(did, expected, `${method} ${url} (${type})`);
  }
  // Tightened while it runs: the next request is held to the new policy.
  current = policy({ thirdPartyAssets: true, writes: "none" });
  const own = standIn(`${APP}/form`, "POST", "document", true);
  await filter(own.route);
  assert.deepEqual(own.did, ["abort"]);
});

test("a redirect in the answer to a navigation or a write is checked before the browser is given it", async () => {
  const refused: string[] = [];
  const run = async (over: Partial<RequestPolicy>, method: string, type: string, navigation: boolean, answers: { status: number; location?: string }[]) => {
    const { route, did } = standIn(`${APP}/start`, method, type, navigation, answers);
    await networkFilter(() => policy(over), { redirectRefused: (_request, to) => void refused.push(to) })(route);
    return did;
  };
  const first = `fetch ${APP}/start maxRedirects=0`;
  // A page sent on to another origin: stopped, and the browser never sees the redirect.
  assert.deepEqual(await run({}, "GET", "document", true, [{ status: 302, location: `${CDN}/x` }]), [first, "abort"]);
  assert.deepEqual(refused, [`${CDN}/x`]);
  // To the application: the browser is given the redirect and follows it itself, to the address just checked.
  assert.deepEqual(await run({}, "GET", "document", true, [{ status: 302, location: "/next" }]), [first, "fulfill 302 location,x-kept"]);
  // A POST turned into a read (303, or 302 after a POST): the same.
  assert.deepEqual(await run({ writes: ["POST /start"] }, "POST", "document", true, [{ status: 303, location: "/done" }]), [first, "fulfill 303 location,x-kept"]);
  // A 307 carries the write and its body on. To another origin: stopped, also with every write allowed and assets on.
  assert.deepEqual(await run({ writes: "all", thirdPartyAssets: true }, "POST", "document", true, [{ status: 307, location: `${CDN}/stolen` }]), [first, "abort"]);
  // To a path of the application the write list does not name: stopped.
  assert.deepEqual(await run({ writes: ["POST /start"] }, "POST", "fetch", false, [{ status: 308, location: "/other" }]), [first, "abort"]);
  // To one it names: sent on from the filter, and its own answer checked in turn, here a 303 to a page.
  assert.deepEqual(await run({ writes: ["POST /start", "POST /then"] }, "POST", "document", true, [{ status: 307, location: "/then" }, { status: 303, location: "/done" }]), [
    first,
    `fetch ${APP}/then maxRedirects=0`,
    "fulfill 303 location,x-kept",
  ]);
  // ...and a second 307 from there to another origin is stopped as the first would have been.
  assert.deepEqual(await run({ writes: "all" }, "POST", "fetch", false, [{ status: 307, location: "/then" }, { status: 307, location: `${CDN}/x` }]), [first, `fetch ${APP}/then maxRedirects=0`, "abort"]);
  // A chain of writes carried on is not followed for ever.
  const loop = Array.from({ length: 10 }, () => ({ status: 307, location: "/start" }));
  const looped = await run({ writes: "all" }, "POST", "fetch", false, loop);
  assert.equal(looped.at(-1), "abort");
  assert.equal(looped.filter((d) => d.startsWith("fetch")).length, 6);
  // An address that cannot be read is refused.
  assert.deepEqual(await run({}, "GET", "document", true, [{ status: 302, location: "http://[bad" }]), [first, "abort"]);
});

test("a read the page sends by itself may be any GET or HEAD to a public https host elsewhere, a frame among them; never a write, a navigation of a page, or a local address", async () => {
  const byPage = (url: string, method = "GET", resourceType = "fetch", isNavigation = false): BrowserRequest => ({ ...req(url, method, resourceType, isNavigation), byPage: true });
  const on = policy({ thirdPartyAssets: true, writes: "none" });
  // Let through, with the setting on: a frame from elsewhere, and reads of any kind.
  for (const request of [
    byPage(`${CDN}/frame`, "GET", "document", true),
    byPage(`${CDN}/data.json`, "HEAD", "fetch"),
    ...(["other", "manifest", "eventsource", "texttrack", "script", "image"] as const).map((type) => byPage(`${CDN}/x`, "GET", type)),
    byPage("https://cdn.assets-host.net:443/frame", "GET", "document", true),
  ]) {
    assert.equal(browserRequestAllowed(on, request), true, `${request.method} ${request.url} (${request.resourceType})`);
    assert.equal(browserRequestAllowed(policy({ writes: "none" }), request), false, `the setting off: ${request.url}`);
    assert.equal(browserRequestAllowed(on, { ...request, byPage: false }), request.resourceType === "script" || request.resourceType === "image", `not the page's own: ${request.url} (${request.resourceType})`);
  }
  // Refused all the same: a write, whatever its kind, and an address that is not a public https one.
  for (const request of [
    ...(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const).map((method) => byPage(`${CDN}/collect`, method)),
    byPage(`${CDN}/b`, "POST", "ping"),
    byPage(`${CDN}/form`, "POST", "document", true),
    byPage("http://cdn.assets-host.net/frame", "GET", "document", true),
    byPage("https://cdn.assets-host.net:8443/frame", "GET", "document", true),
    byPage("https://u:p@cdn.assets-host.net/frame", "GET", "document", true),
    ...["https://10.0.0.8/frame", "https://169.254.169.254/latest/meta-data", "https://[fdaa::3]/frame", "https://intranet.corp/frame", "https://metadata.google.internal/x", "https://localhost/frame"].map((url) => byPage(url, "GET", "document", true)),
  ]) {
    assert.equal(browserRequestAllowed(on, request), false, `${request.method} ${request.url} (${request.resourceType})`);
  }
  // The application's own origin keeps its write policy, whoever sends the request.
  assert.equal(browserRequestAllowed(on, byPage(`${APP}/monitoring`, "POST")), false);
  // In the filter: a frame the page loads by itself from elsewhere is sent from the filter, and a redirect in its
  // answer is checked as the frame itself was, a redirect to a local address refused. The same frame, not the page's
  // own read (a navigation of a page itself, or one an action of the run set off), is refused as before.
  const refused: string[] = [];
  const filter = (pageOwn: boolean) => networkFilter(() => on, { refused: (request) => void refused.push(request.url()) }, () => pageOwn);
  const frame = (answers?: { status: number; location?: string }[]) => standIn(`${CDN}/frame`, "GET", "document", true, answers);
  const first = `fetch ${CDN}/frame maxRedirects=0`;
  const plain = frame();
  await filter(true)(plain.route);
  assert.deepEqual(plain.did, [first, "fulfill 200 x-kept"]);
  const away = frame([{ status: 302, location: "https://10.0.0.8/inside" }]);
  await filter(true)(away.route);
  assert.deepEqual(away.did, [first, "abort"]);
  const onward = frame([{ status: 302, location: "https://other.assets-host.net/frame" }]);
  await filter(true)(onward.route);
  assert.deepEqual(onward.did, [first, "fulfill 302 location,x-kept"]);
  const notOwn = frame();
  await filter(false)(notOwn.route);
  assert.deepEqual(notOwn.did, ["abort"]);
  const write = standIn(`${CDN}/collect`, "POST", "fetch", false);
  await filter(true)(write.route);
  assert.deepEqual(write.did, ["abort"]);
  assert.deepEqual(refused, [`${CDN}/frame`, `${CDN}/frame`, `${CDN}/collect`]);
  // Where a redirect sends such a read on, it is still the page's own.
  const answer = { status: () => 302, headers: (): Record<string, string> => ({ location: "/next" }) };
  assert.deepEqual(redirectOf(answer, byPage(`${CDN}/frame`, "GET", "document", true)), { ...byPage(`${CDN}/next`, "GET", "document", true) });
});

test("where a redirect sends a request, and with which method, as the browser would", () => {
  const at = req(`${APP}/a`, "POST", "document", true);
  const answer = (status: number, location?: string) => ({ status: () => status, headers: (): Record<string, string> => (location === undefined ? {} : { location }) });
  assert.equal(redirectOf(answer(200), at), undefined);
  assert.equal(redirectOf(answer(304), at), undefined);
  assert.equal(redirectOf(answer(302), at), undefined, "a redirect with nowhere to go is an answer");
  assert.deepEqual(redirectOf(answer(301, "/b"), at), { ...at, url: `${APP}/b`, method: "GET" });
  assert.deepEqual(redirectOf(answer(302, "b"), at), { ...at, url: `${APP}/b`, method: "GET" });
  assert.deepEqual(redirectOf(answer(303, "/b"), { ...at, method: "PUT" }), { ...at, url: `${APP}/b`, method: "GET" });
  assert.deepEqual(redirectOf(answer(303, "/b"), { ...at, method: "HEAD" }), { ...at, url: `${APP}/b`, method: "HEAD" });
  assert.deepEqual(redirectOf(answer(307, "//elsewhere.example/b"), at), { ...at, url: "https://elsewhere.example/b", method: "POST" });
  assert.deepEqual(redirectOf(answer(308, "/b"), { ...at, method: "DELETE" }), { ...at, url: `${APP}/b`, method: "DELETE" });
  assert.deepEqual(redirectOf(answer(302, "/b"), { ...at, method: "PUT" }), { ...at, url: `${APP}/b`, method: "PUT" });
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

test("with a write policy, the fixtures and the sign-in of discovery must be writes it allows", () => {
  const fixture = (method: string, path: string) => ({ description: "f", method, path });
  const parses = (over: Record<string, unknown>) => Manifest.safeParse({ baseUrl: APP, ...over }).success;
  // A fixture is made by the engine itself, outside the browser's filter, so it has to be within the policy.
  assert.equal(parses({ writes: "none", fixtures: { order: fixture("POST", "/api/orders") } }), false);
  assert.equal(parses({ writes: "none", fixtures: { order: fixture("GET", "/api/orders/new") } }), true, "a read is always allowed");
  assert.equal(parses({ writes: ["POST /api/orders"], fixtures: { order: fixture("POST", "/api/orders?x=1") } }), true, "the query is not part of the path");
  assert.equal(parses({ writes: ["POST /api/*"], fixtures: { order: fixture("POST", "/api/orders") } }), true);
  assert.equal(parses({ writes: ["POST /api/*"], fixtures: { order: fixture("DELETE", "/api/orders") } }), false, "another method");
  assert.equal(parses({ fixtures: { order: fixture("POST", "/api/orders") } }), true, "writes all, as before");
  // Discovery's sign-in requests, a prefix included: within the policy only if every request they match is.
  assert.equal(parses({ writes: "none", signIn: { allow: ["POST /sign-in"] } }), false);
  assert.equal(parses({ writes: ["POST /sign-in"], signIn: { allow: ["POST /sign-in"] } }), true);
  assert.equal(parses({ writes: ["POST /auth/*"], signIn: { allow: ["POST /auth/session/*"] } }), true);
  assert.equal(parses({ writes: ["POST /auth/session"], signIn: { allow: ["POST /auth/*"] } }), false, "a prefix reaches further than one path");
  assert.equal(parses({ writes: ["POST /auth/*"], signIn: { allow: ["POST /au*"] } }), false);
  assert.equal(parses({ signIn: { allow: ["POST /sign-in"] } }), true, "writes all, as before");
});

test("a manifest key the engine does not know is refused, and the repository's own manifests still parse", async () => {
  // A misspelt setting would otherwise be dropped without a word, and the run would go ahead without it.
  for (const typo of [{ write: "none" }, { confined: true }, { thirdPartyAsset: true }]) {
    assert.equal(Manifest.safeParse({ baseUrl: APP, ...typo }).success, false, JSON.stringify(typo));
  }
  for (const app of ["shop", "timeoff"]) {
    const manifest = await loadManifest(path.join(import.meta.dirname, "..", "..", "..", "apps", app, "releaseproof.yml"));
    assert.ok(manifest.baseUrl, app);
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
