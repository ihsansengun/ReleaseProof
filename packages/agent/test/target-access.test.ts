// A protected preview, tested with its protection left on: headers that let the run past the target's deployment
// protection go to the target's own origin alone, never through a redirect elsewhere or to a third party, and their
// secret is kept out of everything the run writes or shows. Stand-in routes, a real browser, and servers on this
// machine; no model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { networkFilter, type RequestPolicy } from "../src/execute/request-policy.ts";
import { closeSession, manifestPolicy, openSession, runScenario } from "../src/execute/run.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest, type Scenario, type Step } from "../src/schema.ts";
import { SecretVault } from "../src/secrets.ts";
import { ACCESS_HEADER_NAMES, accessHeadersFor, accessSecrets, loadTargetAccess, targetAccessOf, TargetAccessRefused } from "../src/target-access.ts";

const SECRET = "Prv8ypass_7f3a9c2e81d4b6a0Qz";
const BYPASS = "x-vercel-protection-bypass";
const SET_COOKIE = "x-vercel-set-bypass-cookie";
const APP = "https://preview-1a2b.example.app";
const CDN = "https://cdn.assets-host.net";
const good = (over: Record<string, unknown> = {}) => ({ origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" }, ...over });

/** The refusal's message for `value`, which must never repeat the secret. */
function refused(value: unknown, baseUrl = APP): string {
  try {
    targetAccessOf(value, baseUrl);
  } catch (error) {
    assert.ok(error instanceof TargetAccessRefused, String(error));
    assert.ok(!error.message.includes(SECRET), "the message never repeats the secret");
    return error.message;
  }
  assert.fail(`taken: ${JSON.stringify(value)}`);
}

test("a target-access file is taken in its one form", () => {
  const access = targetAccessOf(good(), `${APP}/some/page?q=1`);
  assert.deepEqual(access, { origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } });
  assert.ok(Object.isFrozen(access.headers));
  assert.deepEqual(ACCESS_HEADER_NAMES, [BYPASS, SET_COOKIE]);
  assert.deepEqual(targetAccessOf(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "samesitenone" } }), APP).headers[SET_COOKIE], "samesitenone");
  // Plain http only to this machine, for trials here.
  for (const local of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
    assert.equal(targetAccessOf(good({ origin: local }), `${local}/`).origin, local);
  }
});

test("anything else is refused, every problem named, and never a value", () => {
  for (const value of [null, [], "text", 7]) assert.match(refused(value), /JSON object with "origin" and "headers"/);
  assert.match(refused(good({ note: SECRET })), /fields it must not: "note"/);
  // The origin is the run's target, exactly: not another host, port or scheme, and not an address with a path.
  assert.match(refused(good({ origin: "https://other.example.app" })), /exactly the run's target origin \(https:\/\/preview-1a2b\.example\.app\)/);
  assert.match(refused(good({ origin: `${APP}/` })), /exactly the run's target origin/);
  assert.match(refused(good(), `${APP}:8443/`), /exactly the run's target origin/);
  assert.match(refused(good({ origin: 7 })), /"origin" must be the target's origin, as text/);
  assert.match(refused(good({ origin: "http://preview-1a2b.example.app" }), "http://preview-1a2b.example.app/"), /must be https/);
  assert.match(refused(good({ origin: "http://10.0.0.8" }), "http://10.0.0.8/"), /must be https/);
  // Only the two names, in lower case, both together.
  for (const name of ["authorization", "cookie", "X-Vercel-Protection-Bypass", "x-vercel-protection-bypass ", "x-forwarded-host"]) {
    const message = refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", [name]: SECRET } }));
    assert.match(message, new RegExp(`the header ${JSON.stringify(name).replace(/[-]/g, "\\-")} is not taken: only x-vercel-protection-bypass and x-vercel-set-bypass-cookie, in lower case`));
  }
  // A name is shown made safe: no control character of the file's reaches the message.
  assert.match(refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", "x-\u0000evil\nname": "1" } })), /the header "x-\?evil\?name" is not taken/);
  assert.match(refused(good({ headers: { [BYPASS]: SECRET } })), /x-vercel-protection-bypass needs x-vercel-set-bypass-cookie too/);
  assert.match(refused(good({ headers: { [SET_COOKIE]: "true" } })), /x-vercel-set-bypass-cookie is taken only with x-vercel-protection-bypass/);
  assert.match(refused(good({ headers: {} })), /"headers" names no header/);
  for (const headers of [undefined, [], "x"]) assert.match(refused(good({ headers })), /"headers" must be an object/);
  // Values of their form: no line break or other character a header could be split with, and of a bounded length.
  for (const value of ["tooShort1", "a".repeat(257), `${SECRET}\r\nx-other: 1`, `${SECRET} `, `${SECRET};`, 12345678901234567, ""]) {
    const message = refused(good({ headers: { [BYPASS]: value, [SET_COOKIE]: "true" } }));
    assert.match(message, /the value of x-vercel-protection-bypass must be 16 to 256 letters, digits or the characters/);
    if (typeof value === "string" && value !== "") assert.ok(!message.includes(value), "the message never repeats the value");
  }
  assert.match(refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "yes" } })), /the value of x-vercel-set-bypass-cookie must be "true" or "samesitenone"/);
  // Every problem at once.
  const all = refused({ origin: "https://other.example.app", headers: { authorization: SECRET }, extra: 1 });
  assert.equal(all.split("\n").filter((line) => line.startsWith("  - ")).length, 3, all);
});

test("a file that cannot be read or is not JSON is refused the same way", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  const file = path.join(dir, "access.json");
  await assert.rejects(loadTargetAccess(path.join(dir, "missing.json"), APP), (error: Error) => error instanceof TargetAccessRefused && /could not be read/.test(error.message));
  writeFileSync(file, `{"origin": "${APP}", "headers": {"${BYPASS}": "${SECRET}"`);
  await assert.rejects(loadTargetAccess(file, APP), (error: Error) => error instanceof TargetAccessRefused && /is not JSON/.test(error.message) && !error.message.includes(SECRET));
  writeFileSync(file, JSON.stringify(good()));
  assert.equal((await loadTargetAccess(file, APP)).origin, APP);
});

test("the headers are for exactly their origin, and the secret is the bypass value alone", () => {
  const access = targetAccessOf(good(), APP);
  assert.deepEqual(accessHeadersFor(access, `${APP}/a/b?c=1#d`), access.headers);
  assert.deepEqual(accessHeadersFor(access, `${APP}:443/`), access.headers, "the default port written out is the same origin");
  for (const other of [`${APP}:8443/`, "http://preview-1a2b.example.app/", "https://x.preview-1a2b.example.app/", "https://preview-1a2b.example.app.evil.net/", "https://example.app/", CDN, "not an address", ""]) {
    assert.equal(accessHeadersFor(access, other), undefined, other);
  }
  assert.equal(accessHeadersFor(undefined, APP), undefined);
  assert.deepEqual(accessSecrets(access), [[BYPASS, SECRET]]);
  assert.deepEqual(accessSecrets(undefined), []);
});

test("a withheld value is scrubbed from every text, and its placeholder is never resolved", () => {
  const vault = new SecretVault();
  assert.equal(vault.withholds, false);
  vault.withhold(`access.${BYPASS}`, SECRET);
  assert.equal(vault.withholds, true);
  const placeholder = `{{secret:access.${BYPASS}}}`;
  assert.equal(vault.scrub(`seen ${SECRET} twice ${SECRET}`), `seen ${placeholder} twice ${placeholder}`);
  assert.equal(vault.scrubWithheld(`seen ${SECRET}`), `seen ${placeholder}`);
  // The model can write the placeholder; nothing turns it into the secret.
  assert.equal(vault.resolve(placeholder), placeholder);
  assert.deepEqual(vault.resolve({ text: placeholder, list: [placeholder] }), { text: placeholder, list: [placeholder] });
  // A fixture's secret is still resolved, and scrubbed beside it.
  const masked = vault.maskFixtures({ user: { password: "hunter2-long-enough" } }) as { user: { password: string } };
  assert.equal(vault.resolve(masked.user.password), "hunter2-long-enough");
  assert.equal(vault.scrub(`hunter2-long-enough ${SECRET}`), `{{secret:user.password}} ${placeholder}`);
  assert.equal(vault.scrubWithheld("hunter2-long-enough"), "hunter2-long-enough", "the withheld values alone");
});

/** A route as Playwright gives one to the filter, recording what was done with it and with which headers. */
function standIn(url: string, method: string, resourceType: string, isNavigation: boolean, answers: { status: number; location?: string }[] = [{ status: 200 }]) {
  const did: string[] = [];
  const shown = (headers: Record<string, string> | undefined) => (headers === undefined ? "" : ` ${Object.entries(headers).map(([name, value]) => `${name}=${value}`).sort().join(" ")}`);
  const route = {
    request: () => ({ url: () => url, method: () => method, resourceType: () => resourceType, isNavigationRequest: () => isNavigation, allHeaders: async () => ({ "user-agent": "browser", cookie: "a=1" }) }),
    continue: async (options?: { headers?: Record<string, string> }) => void did.push(`continue${shown(options?.headers)}`),
    abort: async () => void did.push("abort"),
    fetch: async (options: { url?: string; maxRedirects?: number; headers?: Record<string, string> }) => {
      did.push(`fetch ${options.url ?? url} maxRedirects=${options.maxRedirects}${shown(options.headers)}`);
      const answer = answers.shift() ?? { status: 200 };
      return { status: () => answer.status, headers: () => ({ ...(answer.location === undefined ? {} : { location: answer.location }) }) };
    },
    fulfill: async (options: { response: { status(): number } }) => void did.push(`fulfill ${options.response.status()}`),
  };
  return { route: route as unknown as Parameters<ReturnType<typeof networkFilter>>[0], did };
}

test("the network filter adds the headers only to what it sends itself to their origin, and follows no redirect with them", async () => {
  const access = targetAccessOf(good(), APP);
  const policy = (over: Partial<RequestPolicy> = {}): RequestPolicy => ({ origin: APP, writes: "all", thirdPartyAssets: true, access, ...over });
  const run = async (over: Partial<RequestPolicy>, url: string, method: string, type: string, navigation: boolean, answers?: { status: number; location?: string }[]) => {
    const { route, did } = standIn(url, method, type, navigation, answers);
    await networkFilter(() => policy(over))(route);
    return did;
  };
  // The browser's own headers, and the access headers on top.
  const withAccess = `cookie=a=1 user-agent=browser ${BYPASS}=${SECRET} ${SET_COOKIE}=true`;
  // A page and a write of the application: sent from the filter, with them.
  assert.deepEqual(await run({}, `${APP}/`, "GET", "document", true), [`fetch ${APP}/ maxRedirects=0 ${withAccess}`, "fulfill 200"]);
  assert.deepEqual(await run({}, `${APP}/api/x`, "POST", "fetch", false), [`fetch ${APP}/api/x maxRedirects=0 ${withAccess}`, "fulfill 200"]);
  // A read the page makes, of its own resources or of another origin's: the browser sends it, with nothing added.
  assert.deepEqual(await run({}, `${APP}/a.js`, "GET", "script", false), ["continue"]);
  assert.deepEqual(await run({}, `${CDN}/a.js`, "GET", "script", false), ["continue"]);
  assert.deepEqual(await run({}, `${CDN}/data.json`, "GET", "fetch", false), ["continue"]);
  // A page or a write of another origin is stopped before anything is sent.
  assert.deepEqual(await run({}, `${CDN}/`, "GET", "document", true), ["abort"]);
  assert.deepEqual(await run({}, `${CDN}/collect`, "POST", "fetch", false), ["abort"]);
  // A redirect elsewhere in the answer: stopped, and its address is never asked.
  assert.deepEqual(await run({}, `${APP}/start`, "GET", "document", true, [{ status: 302, location: `${CDN}/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withAccess}`, "abort"]);
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 307, location: `${CDN}/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withAccess}`, "abort"]);
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 308, location: `${APP}:8443/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withAccess}`, "abort"]);
  // A write carried on to the same origin: sent on with them, and its next redirect elsewhere stopped.
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 307, location: "/then" }, { status: 307, location: `${CDN}/x` }]), [
    `fetch ${APP}/start maxRedirects=0 ${withAccess}`,
    `fetch ${APP}/then maxRedirects=0 ${withAccess}`,
    "abort",
  ]);
  // A redirect to a page of the application: the browser is given it, and follows it itself, on the cookie.
  assert.deepEqual(await run({}, `${APP}/start`, "GET", "document", true, [{ status: 302, location: "/next" }]), [`fetch ${APP}/start maxRedirects=0 ${withAccess}`, "fulfill 302"]);
  // Headers for another origin than the policy's: none are added to anything.
  const elsewhere = targetAccessOf(good({ origin: "https://other.example.app" }), "https://other.example.app");
  assert.deepEqual(await run({ access: elsewhere }, `${APP}/`, "GET", "document", true), [`fetch ${APP}/ maxRedirects=0`, "fulfill 200"]);
  // With no access, a request is sent as the browser made it, as before.
  assert.deepEqual(await run({ access: undefined }, `${APP}/`, "GET", "document", true), [`fetch ${APP}/ maxRedirects=0`, "fulfill 200"]);
});

type Seen = { method: string; url: string; bypass?: string; cookie: boolean; status: number };

function serve(handler: (request: IncomingMessage, response: ServerResponse, seen: Seen) => void) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const bypass = request.headers[BYPASS];
    const entry: Seen = { method: request.method ?? "", url: request.url ?? "", ...(typeof bypass === "string" ? { bypass } : {}), cookie: /(^|;\s*)bypass_ok=1(;|$)/.test(request.headers.cookie ?? ""), status: 200 };
    seen.push(entry);
    request.resume();
    request.on("end", () => handler(request, response, entry));
  });
  return new Promise<{ origin: string; seen: Seen[]; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() })),
  );
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * A preview behind deployment protection, as Vercel's works: a request with the right bypass header, or with the
 * cookie that one with `x-vercel-set-bypass-cookie` was answered with, is let through; any other is refused. With
 * `echo`, the page shows the bypass value it was sent, as an application could.
 */
function protectedApp(elsewhere: string, echo = false) {
  return serve((request, response, entry) => {
    const byHeader = entry.bypass === SECRET;
    if (!byHeader && !entry.cookie) {
      entry.status = 401;
      response.writeHead(401, { "content-type": "text/plain" });
      return response.end("Authentication required");
    }
    const headers: Record<string, string> = byHeader && request.headers[SET_COOKIE] === "true" ? { "set-cookie": "bypass_ok=1; Path=/; HttpOnly; SameSite=Lax" } : {};
    const send = (status: number, type: string, body: string | Buffer, more: Record<string, string> = {}) => {
      entry.status = status;
      response.writeHead(status, { ...headers, "content-type": type, ...more });
      response.end(body);
    };
    const html = (title: string, body: string) => send(200, "text/html", `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`);
    const shown = echo && typeof entry.bypass === "string" ? entry.bypass : "";
    switch (`${request.method} ${new URL(request.url ?? "/", "http://x").pathname}`) {
      case "GET /":
        return html(
          `Inside ${shown}`,
          `<h1>Inside</h1><p data-testid="echo">Sent ${shown}</p>
          <img alt="" src="/pixel.png" onload="document.body.dataset.picture = 'loaded'">
          <img alt="" src="${elsewhere}/elsewhere.png">
          <script src="/app.js"></script>
          <a href="/hop">Hop</a> <a href="/away">Away</a>
          <form method="post" action="/write"><button type="submit">Send</button></form>
          <form method="post" action="/write-away"><button type="submit">Send away</button></form>`,
        );
      case "GET /app.js":
        return send(200, "text/javascript", `document.body.dataset.script = "ran"; fetch("/data.json").then((r) => r.json()).then((d) => { document.body.dataset.read = d.state; }); fetch("${elsewhere}/read").catch(() => {});`);
      case "GET /data.json":
        return send(200, "application/json", JSON.stringify({ state: "read" }));
      case "GET /pixel.png":
        return send(200, "image/png", PIXEL);
      case "GET /hop":
        return send(302, "text/plain", "", { location: "/landed" });
      case "GET /landed":
        return html("Landed", "<h1>Landed</h1>");
      case "GET /away":
        return send(302, "text/plain", "", { location: `${elsewhere}/caught` });
      case "POST /write":
        return send(307, "text/plain", "", { location: "/written" });
      case "POST /written":
        return send(303, "text/plain", "", { location: "/done" });
      case "GET /done":
        return html("Done", "<h1>Done</h1>");
      case "POST /write-away":
        return send(307, "text/plain", "", { location: `${elsewhere}/caught` });
      default:
        return send(404, "text/plain", "Not found");
    }
  });
}

const scenario: Scenario = { id: "S1", title: "Protected", basis: "exploratory", requirementIds: [], intent: "", fixtures: {}, assertions: [] };

test("in the browser: a protected preview opens with its protection on, and nothing of the access goes anywhere else", async () => {
  const elsewhere = await serve((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("x");
  });
  const app = await protectedApp(elsewhere.origin);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin, thirdPartyAssets: true });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, manifest.baseUrl);
    const open = await openSession({ scenario, manifest, outDir: dir, app: { access }, ...manifestPolicy(manifest) });
    let result;
    try {
      const page = open.session.page;
      assert.equal(open.session.outcome, undefined, "the engine's own reads before the scenario got through");
      await page.goto(app.origin, { waitUntil: "load" });
      await page.locator("body[data-script='ran'][data-read='read'][data-picture='loaded']").waitFor({ timeout: 5_000 });
      // A redirect on the application, followed by the browser itself on the cookie.
      await page.goto(`${app.origin}/hop`, { waitUntil: "load" });
      assert.equal(await page.title(), "Landed");
      // A write carried on by a 307 on the application, then sent on to a page.
      await page.goto(app.origin, { waitUntil: "load" });
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("heading", { name: "Done" }).waitFor({ timeout: 5_000 });
      // A write carried on by a 307 elsewhere: stopped.
      await page.goto(app.origin, { waitUntil: "load" });
      await page.getByRole("button", { name: "Send away" }).click({ noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(500);
      // A redirect elsewhere: stopped.
      await page.goto(`${app.origin}/away`).catch(() => {});
      await page.waitForTimeout(300);
      open.session.outcome = { kind: "completed", reason: "done" };
    } finally {
      result = await closeSession(open, { mode: "replay" });
    }

    // Nothing of the application's was refused: every request carried the header or the cookie it set.
    assert.deepEqual(app.seen.filter((s) => s.status === 401), [], "nothing was refused by the protection");
    // The engine's own requests carried the header; the browser's own reads carried the cookie and no header.
    const engineSent = app.seen.filter((s) => s.method !== "GET" || ["/", "/hop", "/away"].includes(s.url));
    assert.ok(engineSent.length > 0);
    for (const s of engineSent) assert.equal(s.bypass, SECRET, `${s.method} ${s.url} carried the header`);
    assert.ok(app.seen.some((s) => s.method === "POST" && s.url === "/written" && s.bypass === SECRET), "the write carried on by a 307 on the application carried it");
    for (const url of ["/app.js", "/data.json", "/pixel.png", "/landed", "/done"]) {
      const reads = app.seen.filter((s) => s.url === url);
      assert.ok(reads.length > 0, `${url} was read`);
      for (const s of reads) assert.deepEqual([s.bypass, s.cookie], [undefined, true], `${url}: the browser's own read, on the cookie`);
    }
    // The other origin got nothing: not the header, and not the redirects' requests.
    assert.deepEqual(elsewhere.seen.filter((s) => s.bypass !== undefined), [], "no request elsewhere carried the header");
    assert.deepEqual(elsewhere.seen.filter((s) => s.url === "/caught"), [], "no redirect elsewhere was followed");
    // No browser trace, which would hold the headers sent.
    assert.equal(result.evidence.trace, "not recorded");
    assert.equal(existsSync(path.join(dir, "trace.zip")), false);
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("in the browser: headers for another origin than the run's are sent nowhere", async () => {
  const elsewhere = await serve((_request, response) => response.end("x"));
  const app = await protectedApp(elsewhere.origin);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin });
    const other = targetAccessOf({ origin: elsewhere.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, elsewhere.origin);
    const open = await openSession({ scenario, manifest, outDir: dir, app: { access: other }, ...manifestPolicy(manifest) });
    await open.session.page.goto(app.origin).catch(() => {});
    open.session.outcome = { kind: "completed", reason: "done" };
    const result = await closeSession(open, { mode: "replay" });
    assert.ok(app.seen.length > 0);
    assert.deepEqual(app.seen.filter((s) => s.bypass !== undefined), []);
    assert.deepEqual(elsewhere.seen, []);
    // With no access of its own, a run records its trace as before.
    assert.equal(result.evidence.trace, "trace.zip");
  } finally {
    app.close();
    elsewhere.close();
  }
});

/** Every file under `dir`, as bytes. */
function filesUnder(dir: string): [string, Buffer][] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => path.join(dir, name))
    .filter((file) => statSync(file).isFile())
    .map((file) => [file, readFileSync(file)]);
}

test("the secret is in nothing the run writes or shows, even from an application that shows what it was sent", async () => {
  const elsewhere = await serve((_request, response) => response.end("x"));
  const app = await protectedApp(elsewhere.origin, true);
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin, version: { path: "/" } });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, manifest.baseUrl);
    const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
    const echo = { source: "page", by: "testid", value: "echo" };
    const steps = [
      step("navigate", { path: "/" }),
      step("observe", { name: "echo", target: echo }),
      step("check", { assertionId: "A1", target: echo }),
      step("api_request", { method: "GET", path: "/" }),
      step("finish", { outcome: "completed", reason: "Done." }),
    ];
    const echoed: Scenario = { ...scenario, assertions: [{ id: "A1", description: "The page says what it was sent", kind: "text_equals", expected: { literal: "Sent nothing" } }] };
    const live = path.join(dir, "live");
    const result = await runScenario({
      scenario: echoed,
      manifest,
      outDir: path.join(dir, "scenario"),
      app: { access },
      mode: { kind: "replay", steps },
      capture: true,
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(live), attempt: "first" },
      ...manifestPolicy(manifest),
    });
    // The application did show the secret, and the run did read it: the page was let through on the header.
    assert.ok(app.seen.some((s) => s.url === "/" && s.bypass === SECRET));
    assert.deepEqual(app.seen.filter((s) => s.status === 401), []);
    const placeholder = `{{secret:access.${BYPASS}}}`;
    const written = JSON.stringify(result);
    assert.ok(written.includes(placeholder), "what was read of it is in the result as its placeholder");
    assert.ok(!written.includes(SECRET));
    assert.ok(result.steps.every((s) => !s.summary.includes(SECRET)));
    // Nothing written anywhere holds it: the result, the report, the live events, the pictures.
    const files = [...filesUnder(path.join(dir, "scenario")), ...filesUnder(live)];
    assert.ok(files.some(([file]) => file.endsWith("result.json")));
    assert.ok(files.some(([file]) => file.endsWith("report.md")));
    assert.ok(files.some(([file]) => file.endsWith("events.jsonl")));
    for (const [file, bytes] of files) assert.equal(bytes.includes(SECRET), false, `${path.relative(dir, file)} holds the secret`);
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("the command refuses a bad target-access file before anything runs, and names no value", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, ["--import", "tsx", cli, ...args], { env, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (out) => ({ code: 0, text: out.stdout + out.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );
  writeFileSync(path.join(dir, "manifest.yml"), `baseUrl: ${APP}\n`);
  writeFileSync(path.join(dir, "bad.json"), JSON.stringify({ origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", authorization: `Bearer ${SECRET}` } }));
  // The ticket and the pull request are not there: the access is refused before either is read.
  const at = (name: string) => path.join(dir, name);
  const common = ["--ticket", at("ticket.json"), "--pr-file", at("pr.json"), "--manifest", at("manifest.yml"), "--out", at("out")];
  const bad = await run("run", ...common, "--target-access", at("bad.json"));
  assert.equal(bad.code, 2, bad.text);
  assert.match(bad.text, /The target access was refused:\n {2}- the header "authorization" is not taken/);
  assert.ok(!bad.text.includes(SECRET));
  assert.equal(existsSync(path.join(dir, "out")), false, "nothing was run");
  const missing = await run("run", ...common, "--target-access", at("missing.json"));
  assert.equal(missing.code, 2);
  assert.match(missing.text, /the file could not be read/);
  // Taken by run alone.
  const elsewhere = await run("run-scenario", at("scenario.json"), "--manifest", at("manifest.yml"), "--target-access", at("bad.json"));
  assert.equal(elsewhere.code, 2);
  assert.match(elsewhere.text, /--target-access is taken by run alone/);
});
