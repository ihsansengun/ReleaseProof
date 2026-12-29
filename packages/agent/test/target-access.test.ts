// A protected preview, tested with its protection left on: headers that let the run past the target's deployment
// protection go to the target's own origin alone, never through a redirect elsewhere or to a third party, and their
// secret is kept out of everything the run writes, shows or gives a model. Stand-in routes, a real browser, servers
// on this machine and a stand-in for the model.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { request as apiRequest } from "playwright";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import { listedPaths } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { createFixtures, deployedSha } from "../src/env.ts";
import { networkFilter, type RequestPolicy } from "../src/execute/request-policy.ts";
import { closeSession, forgetShownInRun, manifestPolicy, openSession, runScenario } from "../src/execute/run.ts";
import { Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { runTool, scrubbed } from "../src/execute/tools.ts";
import type { AuthorityInputs } from "../src/ingest/context.ts";
import { LiveLog } from "../src/live.ts";
import { runPipeline } from "../src/pipeline.ts";
import { Manifest, type AnalysisDraft, type Evidence, type PlanDraft, type PullRequest, type Scenario, type ScenarioResult, type Step, type Ticket } from "../src/schema.ts";
import { scrubStrings, secretForms, SecretVault, withheldScrubber } from "../src/secrets.ts";
import { Authority } from "../src/sources.ts";
import {
  ACCESS_FILE_MOST_BYTES,
  ACCESS_HEADER_NAMES,
  accessHeadersFor,
  accessSecrets,
  engineFetch,
  loadTargetAccess,
  targetAccessOf,
  TargetAccessRefused,
  type TargetAccess,
} from "../src/target-access.ts";

const SECRET = "Prv8ypass_7f3a9c2e81d4b6a0Qz";
/** A secret with the characters an address, a page or JSON writes another way. */
const SPECIAL = "Prv8+pass/7f3a9c2e=81d4_b6a0Qz~x";
const BYPASS = "x-vercel-protection-bypass";
const SET_COOKIE = "x-vercel-set-bypass-cookie";
const APP = "https://preview-1a2b.example.app";
const CDN = "https://cdn.assets-host.net";
const PLACEHOLDER = `{{secret:access.${BYPASS}}}`;
const COOKIE_PLACEHOLDER = "{{secret:access.cookie}}";
/** The value of the bypass cookie the protected test server sets: long enough to be withheld, as a real one is. */
const COOKIE = "ck9Jw2bq7Tz4Lp0Xv3Nr8Ms5Hd1Fg6Ya";
const good = (over: Record<string, unknown> = {}) => ({ origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" }, ...over });

/** The refusal's message for `value`, which must never repeat the secret, nor its first 20 characters. */
function refused(value: unknown, baseUrl = APP): string {
  try {
    targetAccessOf(value, baseUrl);
  } catch (error) {
    assert.ok(error instanceof TargetAccessRefused, String(error));
    assert.ok(!error.message.includes(SECRET.slice(0, 20)), `the message never repeats the secret: ${error.message}`);
    return error.message;
  }
  assert.fail(`taken: ${JSON.stringify(value)}`);
}

/** A file only its owner may read and write, unless another mode is given. */
function writePrivate(file: string, text: string, mode = 0o600): string {
  writeFileSync(file, text);
  chmodSync(file, mode);
  return file;
}

/** The first of `secret`'s forms, or a 12-character start of one, that `text` holds. */
function leakIn(text: string, secret: string): string | undefined {
  return secretForms(secret)
    .flatMap((form) => [form, form.slice(0, 12)])
    .find((form) => text.includes(form));
}

test("a target-access file is taken in its one form", () => {
  const access = targetAccessOf(good(), `${APP}/some/page?q=1`);
  assert.deepEqual(access, { origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } });
  assert.ok(Object.isFrozen(access.headers));
  assert.deepEqual(ACCESS_HEADER_NAMES, [BYPASS, SET_COOKIE]);
  assert.equal(targetAccessOf(good({ headers: { [BYPASS]: SPECIAL, [SET_COOKIE]: "true" } }), APP).headers[BYPASS], SPECIAL);
  // Plain http only to this machine, for trials here.
  for (const local of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
    assert.equal(targetAccessOf(good({ origin: local }), `${local}/`).origin, local);
  }
});

test("anything else is refused, every problem named, and nothing of the file's repeated", () => {
  for (const value of [null, [], "text", 7]) assert.match(refused(value), /JSON object with "origin" and "headers"/);
  // A field or a header name the engine does not know is counted, never named: a secret can stand where a name should.
  const extra = refused(good({ note: SECRET }));
  assert.match(extra, /it has 1 field it must not: only "origin" and "headers" are taken/);
  assert.ok(!extra.includes('"note"'));
  assert.match(refused(good({ note: 1, more: 2 })), /it has 2 fields it must not/);
  // The origin is the run's target, exactly: not another host, port or scheme, and not an address with a path.
  assert.match(refused(good({ origin: "https://other.example.app" })), /exactly the run's target origin \(https:\/\/preview-1a2b\.example\.app\)/);
  assert.match(refused(good({ origin: `${APP}/` })), /exactly the run's target origin/);
  assert.match(refused(good(), `${APP}:8443/`), /exactly the run's target origin/);
  assert.match(refused(good({ origin: 7 })), /"origin" must be the target's origin, as text/);
  assert.match(refused(good({ origin: "http://preview-1a2b.example.app" }), "http://preview-1a2b.example.app/"), /must be https/);
  assert.match(refused(good({ origin: "http://10.0.0.8" }), "http://10.0.0.8/"), /must be https/);
  // Only the two names, in lower case, both together.
  for (const name of ["authorization", "cookie", "X-Vercel-Protection-Bypass", "x-vercel-protection-bypass ", "x-forwarded-host", "x-\u0000evil\nname"]) {
    const message = refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", [name]: SECRET } }));
    assert.match(message, /1 header name is not taken: only x-vercel-protection-bypass and x-vercel-set-bypass-cookie, in lower case/);
    assert.ok(!message.includes(JSON.stringify(name)), `the name is not repeated: ${message}`);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(message), "no control character of the file's");
  }
  assert.match(refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", a: "1", b: "2" } })), /2 header names are not taken/);
  assert.match(refused(good({ headers: { [BYPASS]: SECRET } })), /x-vercel-protection-bypass needs x-vercel-set-bypass-cookie too/);
  assert.match(refused(good({ headers: { [SET_COOKIE]: "true" } })), /x-vercel-set-bypass-cookie is taken only with x-vercel-protection-bypass/);
  assert.match(refused(good({ headers: {} })), /"headers" names no header/);
  for (const headers of [undefined, [], "x"]) assert.match(refused(good({ headers })), /"headers" must be an object/);
  // Values of their form: no line break or other character a header could be split with, and of a bounded length.
  // And it starts with a letter or a digit, so that no written form of it starts with an escape.
  for (const value of ["tooShort1", "a".repeat(257), `${SECRET}\r\nx-other: 1`, `${SECRET} `, `${SECRET};`, 12345678901234567, "", `+${SECRET}`, `/${SECRET}`, `_${SECRET}`, `-${SECRET}`]) {
    const message = refused(good({ headers: { [BYPASS]: value, [SET_COOKIE]: "true" } }));
    assert.match(message, /the value of x-vercel-protection-bypass must be 16 to 256 letters, digits or the characters/);
    if (typeof value === "string" && value.length >= 8) assert.ok(!message.includes(value), "the message never repeats the value");
  }
  // The cookie is asked for in its one form: "samesitenone" would only weaken it.
  for (const value of ["yes", "samesitenone", "TRUE"]) {
    assert.match(refused(good({ headers: { [BYPASS]: SECRET, [SET_COOKIE]: value } })), /the value of x-vercel-set-bypass-cookie must be "true"$/m);
  }
  // Every problem at once.
  const all = refused({ origin: "https://other.example.app", headers: { authorization: SECRET }, extra: 1 });
  assert.equal(all.split("\n").filter((line) => line.startsWith("  - ")).length, 3, all);
});

test("a secret written where a name or the origin should be is not repeated by the refusal", () => {
  const probe = "ProbeSecretValue0123456789abcdef";
  const cases: unknown[] = [
    // The header written as one "name: value" key.
    { origin: APP, headers: { [`${BYPASS}: ${probe}`]: "", [SET_COOKIE]: "true" } },
    // Name and value swapped.
    { origin: APP, headers: { [probe]: BYPASS, [SET_COOKIE]: "true" } },
    // The secret as another top-level field.
    { origin: APP, headers: { [BYPASS]: probe, [SET_COOKIE]: "true" }, [probe]: true },
    // The secret in a mistyped origin.
    { origin: `${APP}/?${BYPASS}=${probe}`, headers: { [BYPASS]: probe, [SET_COOKIE]: "true" } },
    // In a value of the wrong form, and split by a line break.
    { origin: APP, headers: { [BYPASS]: `${probe}\nmore`, [SET_COOKIE]: "true" } },
  ];
  for (const value of cases) {
    const message = refused(value);
    assert.ok(!message.includes(probe.slice(0, 16)), message);
    assert.ok(!message.includes(probe.slice(-16)), message);
  }
});

test("a file is read only if it is a regular file, small, and its owner's alone; it is left where it is", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  const file = (name: string) => path.join(dir, name);
  const refusal = (pattern: RegExp) => (error: Error) => error instanceof TargetAccessRefused && pattern.test(error.message) && !error.message.includes(SECRET.slice(0, 20));
  await assert.rejects(loadTargetAccess(file("missing.json"), APP), refusal(/the file could not be read/));
  writePrivate(file("broken.json"), `{"origin": "${APP}", "headers": {"${BYPASS}": "${SECRET}"`);
  await assert.rejects(loadTargetAccess(file("broken.json"), APP), refusal(/the file is not JSON/));
  // Its owner's alone: read and written by nobody else.
  const text = JSON.stringify(good());
  for (const mode of [0o600, 0o400]) assert.equal((await loadTargetAccess(writePrivate(file(`ok-${mode.toString(8)}.json`), text, mode), APP)).origin, APP);
  for (const mode of [0o644, 0o640, 0o604, 0o620, 0o602, 0o660, 0o700]) {
    await assert.rejects(loadTargetAccess(writePrivate(file(`wide-${mode.toString(8)}.json`), text, mode), APP), refusal(/its mode must be 0600 or narrower/), mode.toString(8));
  }
  // Not through a link, and nothing but a regular file.
  symlinkSync(file("ok-600.json"), file("link.json"));
  await assert.rejects(loadTargetAccess(file("link.json"), APP), refusal(/the file is a symbolic link: only a regular file is read/));
  mkdirSync(file("folder.json"), { mode: 0o700 });
  await assert.rejects(loadTargetAccess(file("folder.json"), APP), refusal(/the file is not a regular file/));
  execFileSync("mkfifo", ["-m", "600", file("pipe.json")]);
  await assert.rejects(loadTargetAccess(file("pipe.json"), APP), refusal(/the file is not a regular file/));
  // Small.
  const large = JSON.stringify({ ...good(), headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }).padEnd(ACCESS_FILE_MOST_BYTES + 1, " ");
  await assert.rejects(loadTargetAccess(writePrivate(file("large.json"), large), APP), refusal(new RegExp(`the file is larger than ${ACCESS_FILE_MOST_BYTES} bytes`)));
  assert.equal((await loadTargetAccess(writePrivate(file("edge.json"), large.slice(0, ACCESS_FILE_MOST_BYTES)), APP)).origin, APP);
  // Read, never moved or removed.
  assert.ok(existsSync(file("ok-600.json")));
  assert.ok(existsSync(file("wide-644.json")));
});

test("the headers are for exactly their origin, the cookie is asked for on a page load alone, and the secret is the bypass value alone", () => {
  const access = targetAccessOf(good(), APP);
  assert.deepEqual(accessHeadersFor(access, `${APP}/a/b?c=1#d`, { pageLoad: true }), access.headers);
  assert.deepEqual(accessHeadersFor(access, `${APP}/a/b?c=1#d`), { [BYPASS]: SECRET }, "anything but a page load: the bypass header alone");
  assert.deepEqual(accessHeadersFor(access, `${APP}:443/`, { pageLoad: true }), access.headers, "the default port written out is the same origin");
  for (const other of [`${APP}:8443/`, "http://preview-1a2b.example.app/", "https://x.preview-1a2b.example.app/", "https://preview-1a2b.example.app.evil.net/", "https://example.app/", CDN, "not an address", ""]) {
    assert.equal(accessHeadersFor(access, other), undefined, other);
    assert.equal(accessHeadersFor(access, other, { pageLoad: true }), undefined, other);
  }
  assert.equal(accessHeadersFor(undefined, APP), undefined);
  assert.deepEqual(accessSecrets(access), [[BYPASS, SECRET]]);
  assert.deepEqual(accessSecrets(undefined), []);
});

test("the engine's own requests go through one call: the headers for that address alone, and never a redirect followed", async () => {
  const access = targetAccessOf(good(), APP);
  const calls: [string, Record<string, unknown>][] = [];
  const request = {
    fetch: async (url: string, options: Record<string, unknown>) => {
      calls.push([url, options]);
      return "answer";
    },
  };
  assert.equal(await engineFetch(request, `${APP}/v`, access, { method: "POST", data: { a: 1 }, timeout: 5 }), "answer");
  // The bypass header alone: asked for the cookie, the target would answer with a redirect instead.
  assert.deepEqual(calls.at(-1), [`${APP}/v`, { method: "POST", data: { a: 1 }, timeout: 5, maxRedirects: 0, headers: { [BYPASS]: SECRET } }]);
  assert.ok(!Object.isFrozen(calls.at(-1)![1].headers), "a copy, which the request may change");
  await engineFetch(request, `${CDN}/v`, access);
  assert.deepEqual(calls.at(-1), [`${CDN}/v`, { maxRedirects: 0 }], "another origin: nothing added");
  await engineFetch(request, `${APP}/v`, undefined);
  assert.deepEqual(calls.at(-1), [`${APP}/v`, { maxRedirects: 0 }], "no access: as before");
  // No caller can have a redirect followed.
  await engineFetch(request, `${APP}/v`, access, { maxRedirects: 5 } as never);
  assert.equal(calls.at(-1)![1].maxRedirects, 0);
});

test("a value is taken out as a browser writes it into an address that a page puts it in as it is", () => {
  // As Chromium writes them: it encodes some characters and leaves others, and not the same ones in a path, behind the
  // question mark and behind the number sign. The last two, where given: a script that sets the path or the query alone.
  const written: readonly [value: string, path: string, query: string, fragment: string, ...alone: string[]][] = [
    ["correct horse/battery 12", "correct%20horse/battery%2012", "correct%20horse/battery%2012", "correct%20horse/battery%2012"],
    ["Kestrel&Ümber 5519/Wharf+Q", "Kestrel&%C3%9Cmber%205519/Wharf+Q", "Kestrel&%C3%9Cmber%205519/Wharf+Q", "Kestrel&%C3%9Cmber%205519/Wharf+Q"],
    ["it's {a} |b| ^c^ `d` [e]", "it's%20%7Ba%7D%20%7Cb%7C%20%5Ec%5E%20%60d%60%20[e]", "it%27s%20{a}%20|b|%20^c^%20`d`%20[e]", "it's%20{a}%20|b|%20^c^%20%60d%60%20[e]"],
    ["aB<3^k#9`x|Q", "aB%3C3%5Ek#9%60x|Q", "aB%3C3^k#9%60x|Q", "aB%3C3^k#9%60x|Q", "aB%3C3%5Ek%239%60x%7CQ", "aB%3C3^k%239`x|Q"],
    ["G@^k?H'm{#^'S", "G@%5Ek?H%27m{#^'S", "G@^k?H%27m{#^'S", "G@^k?H'm{#^'S", "G@%5Ek%3FH'm%7B%23%5E'S", "G@^k?H%27m{%23^%27S"],
    ["Qx7Vw3\\Zk9m %5", "Qx7Vw3/Zk9m%20%5", "Qx7Vw3\\Zk9m%20%5", "Qx7Vw3\\Zk9m%20%5"],
    ["two words", "two%20words", "two%20words", "two%20words"],
  ];
  for (const [value, path, query, fragment, ...alone] of written) {
    const scrub = withheldScrubber([value]);
    assert.equal(scrub(`/files/${path}/a.png`), "/files/[withheld]/a.png", value);
    assert.equal(scrub(`/a.png?q=${query}`), "/a.png?q=[withheld]", value);
    assert.equal(scrub(`/a.png#k=${fragment}`), "/a.png#k=[withheld]", value);
    for (const one of alone) assert.equal(scrub(`/go/${one}`), "/go/[withheld]", value);
    assert.equal(scrub(`/go?to=${path.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase())}&x=1`), "/go?to=[withheld]&x=1", value);
    assert.equal(scrub(`/find?${new URLSearchParams({ q: value }).toString()}`), "/find?q=[withheld]", value);
  }
  // A script may encode it itself (`encodeURI`), which writes what a browser leaves.
  assert.equal(withheldScrubber(["a[b]/c%d"])(`/go?to=${encodeURI("a[b]/c%d")}`), "/go?to=[withheld]");
  // Half of a character that takes two is taken out as it is.
  assert.equal(withheldScrubber(["half \ud83d/of it"])("seen half \ud83d/of it."), "seen [withheld].");
});

test("a withheld value is taken out in every form an application writes it, also where a text was cut", () => {
  const value = "Ab+c/d=e_f.g~h-ij";
  const forms = secretForms(value);
  for (const form of [
    value,
    encodeURIComponent(value),
    new URLSearchParams([["v", value]]).toString().slice(2),
    "Ab+c\\/d=e_f.g~h-ij",
    "Ab%2Bc%2Fd%3De%5Ff%2Eg%7Eh%2Dij",
    "Ab%2bc%2fd%3de%5ff%2eg%7eh%2dij",
    "Ab&#43;c&#47;d&#61;e&#95;f&#46;g&#126;h&#45;ij",
    "Ab&#x2B;c&#x2F;d&#x3D;e&#x5F;f&#x2E;g&#x7E;h&#x2D;ij",
    "Ab&#x2b;c&#x2f;d&#x3d;e&#x5f;f&#x2e;g&#x7e;h&#x2d;ij",
  ]) {
    assert.ok(forms.includes(form), form);
  }
  assert.deepEqual(secretForms("Ab0123456789cdefgh"), ["Ab0123456789cdefgh"], "letters and digits alone have one form");
  const scrub = withheldScrubber([value]);
  for (const form of forms) assert.equal(scrub(`at /p/${form}?q=${form}`), "at /p/[withheld]?q=[withheld]");
  // Cut short by the engine in the middle of the value: the start the cut left is taken out with it.
  assert.equal(scrub(`seen ${value.slice(0, 9)}…`), "seen [withheld]…");
  assert.equal(scrub(`seen ${encodeURIComponent(value).slice(0, 6)}… and on`), "seen [withheld]… and on");
  assert.equal(scrub(`seen ${value.slice(0, 3)}…`), `seen ${value.slice(0, 3)}…`, "three characters say nothing of it");
  assert.equal(scrub(`seen ${value.slice(0, 9)} then`), `seen ${value.slice(0, 9)} then`, "only before the cut mark");
});

test("a walk over the values scrubs every text and number written out, and leaves the rest as it was", () => {
  const digits = "1234567890123456";
  const scrub = withheldScrubber([digits]);
  const value = { other: 98765432109876540, same: Number(digits), within: 123456789012345680, small: 7, list: [`a ${digits} b`, 7, true, null], [`key ${digits}`]: true, nested: { s: digits } };
  // A number written out with the value in it is given back as text, scrubbed; any other is kept as it is.
  assert.deepEqual(scrubStrings(value, scrub), {
    other: 98765432109876540,
    same: "[withheld]",
    within: "[withheld]80",
    small: 7,
    list: ["a [withheld] b", 7, true, null],
    "key [withheld]": true,
    nested: { s: "[withheld]" },
  });
  // A JSON text with the value inside a number is not broken, as a replacement in the text would break it.
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(scrubStrings({ n: 123456789012345680, s: digits }, scrub))));
});

test("a withheld value is scrubbed from every text, and its placeholder is never resolved", () => {
  const vault = new SecretVault();
  assert.equal(vault.withholds, false);
  vault.withhold(`access.${BYPASS}`, SECRET);
  assert.equal(vault.withholds, true);
  assert.equal(vault.scrub(`seen ${SECRET} twice ${SECRET}`), `seen ${PLACEHOLDER} twice ${PLACEHOLDER}`);
  assert.equal(vault.scrubWithheld(`seen ${SECRET}`), `seen ${PLACEHOLDER}`);
  assert.equal(vault.scrub(`at /p/${SECRET.replaceAll("_", "%5F")}`), `at /p/${PLACEHOLDER}`, "in its other forms too");
  assert.equal(vault.scrub(`cut ${SECRET.slice(0, 10)}…`), `cut ${PLACEHOLDER}…`);
  // The model can write the placeholder; nothing turns it into the secret.
  assert.equal(vault.resolve(PLACEHOLDER), PLACEHOLDER);
  assert.deepEqual(vault.resolve({ text: PLACEHOLDER, list: [PLACEHOLDER] }), { text: PLACEHOLDER, list: [PLACEHOLDER] });
  // A fixture's secret is still resolved, and scrubbed beside it.
  const masked = vault.maskFixtures({ user: { password: "hunter2-long-enough" } }) as { user: { password: string } };
  assert.equal(vault.resolve(masked.user.password), "hunter2-long-enough");
  assert.equal(vault.scrub(`hunter2-long-enough ${SECRET}`), `{{secret:user.password}} ${PLACEHOLDER}`);
  assert.equal(vault.scrubWithheld("hunter2-long-enough"), "hunter2-long-enough", "the withheld values alone");
});

test("the live log writes no withheld value, whichever part of the engine gives it, and scrubs before it clips", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-live-"));
  const log = new LiveLog(dir);
  log.withhold([SPECIAL]);
  log.emit({ kind: "visit", as: "anonymous", path: `/landing/${encodeURIComponent(SPECIAL)}`, title: `Inside ${SPECIAL}` });
  log.emit({ kind: "step", scenario: "S1", attempt: "first", step: 1, tool: "navigate", ok: false, note: `${"x".repeat(285)}${SPECIAL}`, path: `/p/${"a".repeat(180)}${SPECIAL.slice(0, 7)}…` });
  log.emit({ kind: "check", scenario: "S1", attempt: "first", check: "A1", description: "d", matched: false, expected: "1", observed: SPECIAL.replaceAll("/", "\\/") });
  log.emit({ kind: "ended", stopped: `stopped at ${SPECIAL.replace("+", "%2B").replace("/", "%2F").replace("=", "%3D").replace("~", "%7E").replace("_", "%5F")}` });
  const text = readFileSync(path.join(dir, "events.jsonl"), "utf8");
  assert.equal(text.trim().split("\n").length, 4);
  assert.equal(leakIn(text, SPECIAL), undefined);
  assert.ok(!text.includes(SPECIAL.slice(0, 7)));
  assert.ok(text.includes("[withheld]"));
});

/** A route as Playwright gives one to the filter, recording what was done with it and with which headers. */
type Answer = { status: number; location?: string; setCookie?: string };
function standIn(url: string, method: string, resourceType: string, isNavigation: boolean, answers: Answer[] = [{ status: 200 }]) {
  const did: string[] = [];
  const shown = (headers: Record<string, string> | undefined) => (headers === undefined ? "" : ` ${Object.entries(headers).map(([name, value]) => `${name}=${value}`).sort().join(" ")}`);
  const route = {
    request: () => ({ url: () => url, method: () => method, resourceType: () => resourceType, isNavigationRequest: () => isNavigation, allHeaders: async () => ({ "user-agent": "browser", cookie: "a=1" }) }),
    continue: async (options?: { headers?: Record<string, string> }) => void did.push(`continue${shown(options?.headers)}`),
    abort: async () => void did.push("abort"),
    fetch: async (options: { url?: string; maxRedirects?: number; headers?: Record<string, string> }) => {
      did.push(`fetch ${options.url ?? url} maxRedirects=${options.maxRedirects}${shown(options.headers)}`);
      const answer = answers.shift() ?? { status: 200 };
      const headers = { ...(answer.location === undefined ? {} : { location: answer.location }), ...(answer.setCookie === undefined ? {} : { "set-cookie": answer.setCookie }) };
      return { status: () => answer.status, headers: () => headers, headersArray: () => Object.entries(headers).map(([name, value]) => ({ name, value })) };
    },
    fulfill: async (options: { response: { status(): number } }) => void did.push(`fulfill ${options.response.status()}`),
  };
  return { route: route as unknown as Parameters<ReturnType<typeof networkFilter>>[0], did };
}

test("the network filter adds the headers only to what it sends itself to their origin, and follows no redirect with them", async () => {
  const access = targetAccessOf(good(), APP);
  const policy = (over: Partial<RequestPolicy> = {}): RequestPolicy => ({ origin: APP, writes: "all", thirdPartyAssets: true, access, ...over });
  const cookies: string[][] = [];
  const run = async (over: Partial<RequestPolicy>, url: string, method: string, type: string, navigation: boolean, answers?: Answer[]) => {
    const { route, did } = standIn(url, method, type, navigation, answers);
    await networkFilter(() => policy(over), { accessCookies: (values) => cookies.push(values) })(route);
    return did;
  };
  // The browser's own headers, and the access headers on top: a page load asks for the cookie, nothing else does.
  const withAccess = `cookie=a=1 user-agent=browser ${BYPASS}=${SECRET} ${SET_COOKIE}=true`;
  const withBypass = `cookie=a=1 user-agent=browser ${BYPASS}=${SECRET}`;
  // A page and a write of the application: sent from the filter, with them.
  assert.deepEqual(await run({}, `${APP}/`, "GET", "document", true), [`fetch ${APP}/ maxRedirects=0 ${withAccess}`, "fulfill 200"]);
  assert.deepEqual(await run({}, `${APP}/api/x`, "POST", "fetch", false), [`fetch ${APP}/api/x maxRedirects=0 ${withBypass}`, "fulfill 200"]);
  // The target's answer to the cookie being asked for: a redirect to the very same address that sets it. Followed from
  // here once, with the bypass header alone; a second one is the browser's.
  assert.deepEqual(await run({}, `${APP}/start`, "GET", "document", true, [{ status: 307, location: `${APP}/start` }]), [
    `fetch ${APP}/start maxRedirects=0 ${withAccess}`,
    `fetch ${APP}/start maxRedirects=0 ${withBypass}`,
    "fulfill 200",
  ]);
  assert.deepEqual(await run({}, `${APP}/start`, "GET", "document", true, [{ status: 307, location: "/start" }, { status: 307, location: "/start" }]), [
    `fetch ${APP}/start maxRedirects=0 ${withAccess}`,
    `fetch ${APP}/start maxRedirects=0 ${withBypass}`,
    "fulfill 307",
  ]);
  // Without access, as before: the browser is given it.
  assert.deepEqual(await run({ access: undefined }, `${APP}/start`, "GET", "document", true, [{ status: 307, location: `${APP}/start` }]), [`fetch ${APP}/start maxRedirects=0`, "fulfill 307"]);
  // The values of the cookies set in answer to a page load that asked for the cookie are handed on, to be withheld:
  // each one long enough to be a credential, and nothing of an answer to anything else.
  cookies.length = 0;
  await run({}, `${APP}/start`, "GET", "document", true, [{ status: 307, location: "/start", setCookie: `bypass_ok=${COOKIE}; Path=/; HttpOnly\nshort=1; Path=/\nquoted="${COOKIE}x"` }]);
  assert.deepEqual(cookies, [[COOKIE, `${COOKIE}x`]]);
  cookies.length = 0;
  await run({}, `${APP}/api/x`, "POST", "fetch", false, [{ status: 200, setCookie: `session=${COOKIE}` }]);
  await run({ access: undefined }, `${APP}/start`, "GET", "document", true, [{ status: 307, location: "/start", setCookie: `bypass_ok=${COOKIE}` }]);
  assert.deepEqual(cookies, [], "only a page load that asked for the cookie");
  // A read the page makes, of its own resources or of another origin's: the browser sends it, with nothing added.
  assert.deepEqual(await run({}, `${APP}/a.js`, "GET", "script", false), ["continue"]);
  assert.deepEqual(await run({}, `${CDN}/a.js`, "GET", "script", false), ["continue"]);
  assert.deepEqual(await run({}, `${CDN}/data.json`, "GET", "fetch", false), ["continue"]);
  // A page or a write of another origin is stopped before anything is sent.
  assert.deepEqual(await run({}, `${CDN}/`, "GET", "document", true), ["abort"]);
  assert.deepEqual(await run({}, `${CDN}/collect`, "POST", "fetch", false), ["abort"]);
  // A redirect elsewhere in the answer: stopped, and its address is never asked.
  assert.deepEqual(await run({}, `${APP}/start`, "GET", "document", true, [{ status: 302, location: `${CDN}/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withAccess}`, "abort"]);
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 307, location: `${CDN}/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withBypass}`, "abort"]);
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 308, location: `${APP}:8443/x` }]), [`fetch ${APP}/start maxRedirects=0 ${withBypass}`, "abort"]);
  // A write carried on to the same origin: sent on with them, and its next redirect elsewhere stopped.
  assert.deepEqual(await run({}, `${APP}/start`, "POST", "fetch", false, [{ status: 307, location: "/then" }, { status: 307, location: `${CDN}/x` }]), [
    `fetch ${APP}/start maxRedirects=0 ${withBypass}`,
    `fetch ${APP}/then maxRedirects=0 ${withBypass}`,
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

type Seen = { method: string; url: string; bypass?: string; askedCookie: boolean; cookie: boolean; status: number };

function serve(handler: (request: IncomingMessage, response: ServerResponse, seen: Seen) => void) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const bypass = request.headers[BYPASS];
    const entry: Seen = {
      method: request.method ?? "",
      url: request.url ?? "",
      ...(typeof bypass === "string" ? { bypass } : {}),
      askedCookie: request.headers[SET_COOKIE] === "true",
      cookie: (request.headers.cookie ?? "").split(/;\s*/).includes(`bypass_ok=${COOKIE}`),
      status: 200,
    };
    seen.push(entry);
    request.resume();
    request.on("end", () => handler(request, response, entry));
  });
  return new Promise<{ origin: string; seen: Seen[]; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() })),
  );
}

/** Another origin, which must hear nothing of the run's. */
const elsewhereServer = () =>
  serve((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("x");
  });

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * A preview behind deployment protection, as Vercel's works. A request with the right bypass header (`secret`) that
 * asks for the cookie (`x-vercel-set-bypass-cookie: true`) is answered with a redirect to the same address that sets
 * the cookie; one with the right bypass header alone, or with that cookie, is let through to the application; any
 * other is refused. With `echo`, the application shows the bypass value it was sent, as an application could. With
 * `ownReads`, its page reads nothing of another origin by itself.
 */
function protectedApp(elsewhere: string, options: { echo?: boolean; secret?: string; ownReads?: boolean } = {}) {
  const secret = options.secret ?? SECRET;
  const readsElsewhere = !options.ownReads;
  return serve((request, response, entry) => {
    const byHeader = entry.bypass === secret;
    if (!byHeader && !entry.cookie) {
      entry.status = 401;
      response.writeHead(401, { "content-type": "text/plain" });
      return response.end("Authentication required");
    }
    if (byHeader && entry.askedCookie) {
      entry.status = 307;
      response.writeHead(307, { location: request.url ?? "/", "set-cookie": `bypass_ok=${COOKIE}; Path=/; HttpOnly; SameSite=Lax` });
      return response.end();
    }
    const send = (status: number, type: string, body: string | Buffer, more: Record<string, string> = {}) => {
      entry.status = status;
      response.writeHead(status, { "content-type": type, ...more });
      response.end(body);
    };
    const html = (title: string, body: string) => send(200, "text/html", `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`);
    const shown = options.echo && typeof entry.bypass === "string" ? entry.bypass : "";
    // An application that prints the cookies it is sent, the bypass cookie among them.
    const cookiesShown = options.echo ? (request.headers.cookie ?? "none") : "";
    const at = new URL(request.url ?? "/", "http://x").pathname;
    const prefix = ["/landing/", "/about/", "/listed/"].find((start) => at.startsWith(start));
    switch (`${request.method} ${prefix ?? at}`) {
      // The links that lead to addresses holding what the application was sent name what the criteria are about
      // ("items"), so that discovery, guided by the criteria in every run, follows them.
      case "GET /":
        return html(
          `Inside ${shown}`,
          `<h1>Inside</h1><p data-testid="echo">Sent ${shown}</p><p data-testid="encoded">${encodeURIComponent(shown)}</p><p data-testid="count">1</p>
          <p data-testid="cookies">Cookies ${cookiesShown}</p>
          <img alt="" src="/pixel.png" onload="document.body.dataset.picture = 'loaded'">
          ${readsElsewhere ? `<img alt="" src="${elsewhere}/elsewhere.png">` : ""}
          <script src="/app.js"></script>
          <iframe title="framed" src="/framed"></iframe>
          <a href="/hop">Hop</a> <a href="/away">Away</a> <a href="/popup" target="_blank">Popup</a>
          <a href="/reflect">Reflect the items</a> <a href="/about/${encodeURIComponent(shown)}">About the items</a>
          <form method="post" action="/write"><button type="submit">Send</button></form>
          <form method="post" action="/write-away"><button type="submit">Send away</button></form>`,
        );
      case "GET /app.js":
        return send(200, "text/javascript", `document.body.dataset.script = "ran"; fetch("/data.json").then((r) => r.json()).then((d) => { document.body.dataset.read = d.state; }); ${readsElsewhere ? `fetch("${elsewhere}/read").catch(() => {});` : ""}`);
      case "GET /data.json":
        return send(200, "application/json", JSON.stringify({ state: "read" }));
      case "GET /pixel.png":
        return send(200, "image/png", PIXEL);
      case "GET /framed":
        return html("Framed", "<h1>Framed</h1>");
      case "GET /popup":
        return html("Popup", "<h1>Popup</h1>");
      case "GET /hop":
        return send(302, "text/plain", "", { location: "/landed" });
      case "GET /landed":
        return html("Landed", "<h1>Landed</h1>");
      // What it was sent, after a backslash, beside a value to compare.
      case "GET /slashed":
        return html("Slashed", `<div><p>Key \\${shown}</p><p data-testid="count">1</p></div>`);
      // An application that puts what it was sent into its own addresses.
      case "GET /reflect":
        return send(302, "text/plain", "", { location: `/landing/${shown}?seen=${encodeURIComponent(shown)}` });
      case "GET /landing/":
        return html("Landing", "<h1>Landing</h1>");
      // An application that puts what it was sent, and the cookies it was sent, into the address of a page that lists
      // numbers and has a search box and a field for a name.
      case "GET /listing":
        return send(302, "text/plain", "", { location: `/listed/${shown}?seen=${encodeURIComponent(shown)}&cookies=${encodeURIComponent(cookiesShown)}` });
      case "GET /listed/":
        return html(
          "Listed",
          `<form role="search"><input type="search" aria-label="Search"></form><label>Full name <input type="text"></label>
          <ul aria-label="Prices"><li>$3.00</li><li>$12.00</li><li>$5.00</li><li>$20.00</li></ul>`,
        );
      case "GET /about/":
        return html("About", "<h1>About</h1>");
      case "GET /api-echo":
        return send(200, "application/json", JSON.stringify({ sent: shown }));
      case "POST /fixture":
        return send(200, "application/json", JSON.stringify({ email: "someone@example.test", password: "pw-long-enough-1", note: shown }));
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

test("in the browser: a protected preview opens with its protection on, frames and new windows too, and nothing of the access goes anywhere else", async () => {
  const elsewhere = await elsewhereServer();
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
      // The cookie the target's redirect set, though the engine sent that request and followed the redirect itself,
      // is in the browser context: the page's own reads above passed on it.
      assert.deepEqual((await page.context().cookies(app.origin)).map((c) => c.name), ["bypass_ok"]);
      // A frame of the application's own, and a window it opens.
      await page.frameLocator("iframe[title='framed']").getByRole("heading", { name: "Framed" }).waitFor({ timeout: 5_000 });
      const [popup] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("link", { name: "Popup" }).click()]);
      await popup.waitForLoadState("load");
      assert.equal(await popup.title(), "Popup");
      await popup.close();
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
    const engineSent = app.seen.filter((s) => s.method !== "GET" || ["/", "/hop", "/away", "/framed", "/popup"].includes(s.url));
    for (const url of ["/framed", "/popup"]) assert.ok(engineSent.some((s) => s.url === url), `${url} was loaded`);
    for (const s of engineSent) assert.equal(s.bypass, SECRET, `${s.method} ${s.url} carried the header`);
    // Each page load asked for the cookie, was answered with the redirect to the same address that sets it, and that
    // redirect was followed by the engine with the bypass header; nothing else asked for the cookie.
    for (const url of ["/", "/hop", "/away", "/framed", "/popup"]) {
      const loads = app.seen.filter((s) => s.url === url);
      assert.ok(loads.some((s) => s.askedCookie && s.status === 307), `${url}: the cookie was asked for`);
      assert.ok(loads.some((s) => !s.askedCookie && s.bypass === SECRET && s.status !== 307), `${url}: the redirect that sets it was followed with the header`);
    }
    assert.deepEqual(app.seen.filter((s) => s.askedCookie && (s.method !== "GET" || s.status !== 307)), [], "only page loads asked for the cookie");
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

test("in the browser: a run held to safeguards and given access sends the headers to its own origin alone, paced, and its stop rules still hold", async () => {
  /** The run's pace, counting the slots taken, too fast to notice. */
  class Counted extends Pacer {
    taken = 0;
    override async take(): Promise<number> {
      this.taken += 1;
      return super.take();
    }
  }
  const elsewhere = await elsewhereServer();
  // A page that reads nothing of another origin by itself: a run held to safeguards stops at such a read, which the
  // request filter refuses here, as the other origin is no public https address.
  const app = await protectedApp(elsewhere.origin, { ownReads: true });
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin, writes: "all", scope: "functional" });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, manifest.baseUrl);
    const pacer = new Counted(1000, 1000);
    const safeguards = new Safeguards("functional", undefined, { pacer });
    const open = await openSession({ scenario, manifest, outDir: dir, app: { access }, guard: { safeguards, attempt: "first" }, ...manifestPolicy(manifest) });
    let result;
    try {
      assert.equal(open.session.outcome, undefined, "the engine's own first look got through");
      // The engine's own first look at the application took a slot of the pace, and carried the header.
      assert.equal(pacer.taken, 1);
      assert.ok(app.seen.some((s) => s.method === "GET" && s.url === "/" && s.bypass === SECRET && !s.askedCookie), JSON.stringify(app.seen));
      const run = (tool: string, input: unknown) => runTool(open.session, tool, input);
      const opened = await run("navigate", { path: "/" });
      assert.ok(opened.ok, opened.output);
      await open.session.page.locator("body[data-script='ran'][data-read='read'][data-picture='loaded']").waitFor({ timeout: 5_000 });
      // A write carried on by a 307 on the application: counted by the safeguards as the run's one submission.
      assert.ok((await run("click", { element: { by: "role", role: "button", value: "Send" } })).ok);
      await open.session.page.getByRole("heading", { name: "Done" }).waitFor({ timeout: 5_000 });
      assert.equal(safeguards.record.created.submissions.length, 1);
      assert.equal(pacer.taken, 3, "each action took a slot of the pace");
      // A redirect elsewhere is not followed, and stops the scenario as in any run held to safeguards.
      await run("navigate", { path: "/away" });
      const before = app.seen.length;
      const after = await run("navigate", { path: "/" });
      assert.equal(after.ok, false, "nothing more is done once the scenario is stopped");
      assert.equal(app.seen.length, before, "nor sent");
    } finally {
      result = await closeSession(open, { mode: "agent" });
    }
    assert.equal(result.safeguards?.stop?.kind, "safeguard-interfered");
    assert.deepEqual(result.safeguards?.interference?.map((i) => i.kind), ["redirect-away"]);
    // Nothing of the application's was refused by its protection.
    assert.deepEqual(app.seen.filter((s) => s.status === 401), [], "nothing was refused by the protection");
    // What the engine sent itself carried the header: page loads, the frame, and the write and the 307 it followed.
    const engineSent = app.seen.filter((s) => s.method !== "GET" || ["/", "/away", "/framed"].includes(s.url));
    for (const url of ["/", "/away", "/framed", "/write", "/written"]) assert.ok(engineSent.some((s) => s.url === url), `${url} was sent`);
    for (const s of engineSent) assert.equal(s.bypass, SECRET, `${s.method} ${s.url} carried the header`);
    // The browser's own reads went on the cookie, with no header.
    for (const url of ["/app.js", "/data.json", "/pixel.png", "/done"]) {
      const reads = app.seen.filter((s) => s.url === url);
      assert.ok(reads.length > 0, `${url} was read`);
      for (const s of reads) assert.deepEqual([s.bypass, s.cookie], [undefined, true], `${url}: the browser's own read, on the cookie`);
    }
    // The other origin heard nothing: the redirect to it was not followed.
    assert.deepEqual(elsewhere.seen, [], "nothing was sent elsewhere");
    assert.equal(result.evidence.trace, "not recorded");
  } finally {
    app.close();
    elsewhere.close();
  }
});

/**
 * An application whose every answer to the engine's own reads is a redirect to another origin: Playwright's request
 * context would follow it, with the headers it was given, unless told not to.
 */
async function redirectingApp(elsewhere: string) {
  let robots: "redirect" | "names-elsewhere" = "redirect";
  const app = await serve((request, response, entry) => {
    if (entry.bypass !== SECRET && !entry.cookie) {
      entry.status = 401;
      response.writeHead(401);
      return response.end();
    }
    const away = (status: number, to: string) => {
      entry.status = status;
      response.writeHead(status, { location: `${elsewhere}${to}` });
      response.end();
    };
    const at = new URL(request.url ?? "/", "http://x").pathname;
    if (at === "/robots.txt" && robots === "names-elsewhere") {
      response.writeHead(200, { "content-type": "text/plain" });
      return response.end(`Sitemap: ${elsewhere}/sitemap.xml\n`);
    }
    if (request.method === "POST") return away(307, at);
    if (request.method === "GET") return away(302, at);
    response.writeHead(404);
    response.end();
  });
  return { ...app, robots: (to: typeof robots) => void (robots = to) };
}

/** Runs `read` against a redirecting application with access given, and checks where its requests went. */
async function readsWithRedirects(paths: string[], read: (app: { origin: string; robots: (to: "redirect" | "names-elsewhere") => void }, access: ReturnType<typeof targetAccessOf>) => Promise<void>) {
  const elsewhere = await elsewhereServer();
  const app = await redirectingApp(elsewhere.origin);
  try {
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, app.origin);
    await read(app, access);
    for (const at of paths) assert.ok(app.seen.some((s) => s.url === at && s.bypass === SECRET), `${at} was asked, with the header: ${JSON.stringify(app.seen)}`);
    assert.deepEqual(app.seen.filter((s) => s.askedCookie), [], "the engine's own reads do not ask for the cookie");
    assert.deepEqual(elsewhere.seen, [], "the redirect elsewhere was not followed");
  } finally {
    app.close();
    elsewhere.close();
  }
}

test("a redirect elsewhere is not followed by the version read", async () => {
  await readsWithRedirects(["/version"], async (app, access) => {
    const request = await apiRequest.newContext();
    try {
      assert.equal(await deployedSha(request, Manifest.parse({ baseUrl: app.origin, version: { path: "/version" } }), access), undefined);
    } finally {
      await request.dispose();
    }
  });
});

test("a redirect elsewhere is not followed by fixture creation", async () => {
  await readsWithRedirects(["/fixture"], async (app, access) => {
    const request = await apiRequest.newContext();
    const manifest = Manifest.parse({ baseUrl: app.origin, fixtures: { account: { description: "An account", path: "/fixture", body: { key: "{{key}}" } } } });
    try {
      await assert.rejects(createFixtures(request, manifest, "S1", { user: "account" }, access));
    } finally {
      await request.dispose();
    }
  });
});

test("a redirect elsewhere is not followed by the sitemap reads, and a sitemap elsewhere is not read", async () => {
  await readsWithRedirects(["/robots.txt", "/sitemap.xml"], async (app, access) => {
    const request = await apiRequest.newContext();
    try {
      assert.deepEqual(await listedPaths(request, app.origin, access), []);
      app.robots("names-elsewhere");
      assert.deepEqual(await listedPaths(request, app.origin, access), []);
    } finally {
      await request.dispose();
    }
  });
});

test("a redirect elsewhere is not followed by the date read, nor by the executor's api_request", async () => {
  await readsWithRedirects(["/", "/api-away"], async (app, access) => {
    const manifest = Manifest.parse({ baseUrl: app.origin });
    const open = await openSession({ scenario, manifest, outDir: mkdtempSync(path.join(tmpdir(), "rp-access-")), app: { access }, ...manifestPolicy(manifest) });
    try {
      assert.equal(open.session.outcome, undefined, "a redirect is not a refusal of the access");
      const answer = await runTool(open.session, "api_request", { method: "GET", path: "/api-away" });
      assert.ok(answer.ok, answer.output);
      assert.equal((JSON.parse(answer.output) as { status: number }).status, 302, "the redirect is reported, not followed");
      // The cause is the engine's: the executor cannot give it.
      const claimed = await runTool(open.session, "finish", { outcome: "blocked", reason: "Refused.", cause: "target-access-refused" });
      assert.equal(claimed.ok, false, claimed.output);
      assert.equal(open.session.outcome, undefined);
      open.session.outcome = { kind: "completed", reason: "done" };
    } finally {
      await closeSession(open, { mode: "replay" });
    }
  });
});

test("access the target refuses blocks the scenario, with a reason that names the access and no value of it", async () => {
  for (const status of [401, 403]) {
    const app = await serve((_request, response, entry) => {
      entry.status = status;
      response.writeHead(status, { "content-type": "text/plain" });
      response.end("Authentication required");
    });
    try {
      const manifest = Manifest.parse({ baseUrl: app.origin });
      const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, app.origin);
      // With a comparison planned, and with none to miss: blocked either way, with the engine's own cause.
      const checked: Scenario = { ...scenario, assertions: [{ id: "A1", description: "The page says it", kind: "text_equals", expected: { literal: "Inside" } }] };
      for (const planned of [checked, scenario]) {
        const open = await openSession({ scenario: planned, manifest, outDir: mkdtempSync(path.join(tmpdir(), "rp-access-")), app: { access }, ...manifestPolicy(manifest) });
        assert.equal(open.session.outcome?.kind, "blocked");
        const result = await closeSession(open, { mode: "replay" });
        assert.equal(result.verdict, "blocked");
        assert.equal(result.blockedCause, "target-access-refused");
        assert.match(result.reason, new RegExp(`answered HTTP ${status} to the engine's own request made with the target access given: the preview's protection refused that access \\(it may be wrong, revoked or rotated\\)`));
        assert.ok(!JSON.stringify(result).includes(SECRET));
        assert.equal(result.steps.length, 0, "nothing was executed");
      }
      assert.ok(app.seen.some((s) => s.bypass === SECRET), "the access was tried");
      // Without access given, the same answer is the application's own, and is not taken as a refused access.
      const plain = await openSession({ scenario, manifest, outDir: mkdtempSync(path.join(tmpdir(), "rp-access-")), ...manifestPolicy(manifest) });
      assert.equal(plain.session.outcome, undefined);
      plain.session.outcome = { kind: "completed", reason: "done" };
      await closeSession(plain, { mode: "replay" });
    } finally {
      app.close();
    }
  }
});

const PICTURE = /\.(png|jpe?g|webp)$/;
const TEXT = /\.(json|jsonl|md|txt|html)$/;

/**
 * Every text file under `dir`, read. Pictures are left out, and are checked by nothing here: a picture shows what the
 * page displayed, and an application that displays the secret on its page displays it in a picture of that page.
 * That limit is stated in docs/CI-SECURITY.md. Any other kind of file fails the test, so that none is skipped unseen.
 */
function textFilesUnder(dir: string): [string, string][] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => path.join(dir, name))
    .filter((file) => statSync(file).isFile() && !PICTURE.test(file))
    .map((file) => {
      assert.match(file, TEXT, `a file of a kind this test does not read: ${file}`);
      return [file, readFileSync(file, "utf8")];
    });
}

test("the secret is in nothing the run writes or shows, even from an application that shows what it was sent", async () => {
  const elsewhere = await elsewhereServer();
  const app = await protectedApp(elsewhere.origin, { echo: true });
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin, version: { path: "/" } });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, manifest.baseUrl);
    const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
    const echo = { source: "page", by: "testid", value: "echo" };
    const cookies = { source: "page", by: "testid", value: "cookies" };
    const steps = [
      step("api_request", { method: "GET", path: "/api-echo" }),
      step("navigate", { path: "/reflect" }),
      step("navigate", { path: "/" }),
      step("check", { assertionId: "A1", target: echo }),
      step("check", { assertionId: "A2", target: cookies }),
      step("finish", { outcome: "completed", reason: "Done." }),
    ];
    const echoed: Scenario = {
      ...scenario,
      assertions: [
        { id: "A1", description: "The page says what it was sent", kind: "text_equals", expected: { literal: "Sent nothing" } },
        { id: "A2", description: "The page says which cookies it was sent", kind: "text_equals", expected: { literal: "Cookies none" } },
      ],
    };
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
    assert.ok(app.seen.some((s) => s.url === "/api-echo" && s.bypass === SECRET), "the api_request step itself carried the header");
    assert.ok(app.seen.some((s) => s.url.startsWith("/landing/") && s.url.includes(SECRET) && s.status === 200), "the application put it into its own address");
    assert.deepEqual(result.steps.map((s) => s.tool), steps.map((s) => s.tool), "every step was taken");
    assert.deepEqual(app.seen.filter((s) => s.status === 401), []);
    const written = JSON.stringify(result);
    assert.ok(written.includes(PLACEHOLDER), "what was read of it is in the result as its placeholder");
    assert.match(String(result.assertionResults[0]?.actual ?? ""), new RegExp(`Sent ${PLACEHOLDER.replace(/[{}.]/g, "\\$&")}`), "the comparison read it, as its placeholder");
    // The page printed the bypass cookie the target set: it was read, and is withheld as the secret is.
    assert.equal(result.assertionResults[1]?.actual, `Cookies bypass_ok=${COOKIE_PLACEHOLDER}`);
    assert.equal(leakIn(written, SECRET), undefined);
    assert.equal(leakIn(written, COOKIE), undefined);
    // Nothing written anywhere holds it: the result, the report, the live events.
    const files = [...textFilesUnder(path.join(dir, "scenario")), ...textFilesUnder(live)];
    for (const name of ["result.json", "report.md", "events.jsonl"]) assert.ok(files.some(([file]) => file.endsWith(name)), name);
    for (const [file, text] of files) {
      assert.equal(leakIn(text, SECRET), undefined, `${path.relative(dir, file)} holds the secret`);
      assert.equal(leakIn(text, COOKIE), undefined, `${path.relative(dir, file)} holds the bypass cookie`);
    }
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("evidence is scrubbed text by text: a backslash a page writes before a withheld value costs no comparison", async () => {
  // A value whose first form starts with an escape: after a backslash the page wrote, scrubbing the evidence's JSON
  // text left an escape JSON does not have, and the comparison was lost with it.
  const leading = "+Prv8pass7f3a9c2e81d4b6a0Qzx";
  const vault = new SecretVault();
  vault.withhold(`access.${BYPASS}`, leading);
  const evidence = { target: { locatedBy: "x", element: { tag: "p", context: `Key \\${leading} 1` } } } as unknown as Evidence;
  assert.throws(() => JSON.parse(vault.scrub(JSON.stringify(evidence))), SyntaxError, "scrubbing the JSON text breaks it");
  assert.deepEqual(scrubbed(vault, evidence), { target: { locatedBy: "x", element: { tag: "p", context: `Key ${PLACEHOLDER} 1` } } });

  // Through the check tool. A file is refused a value that starts so, but the engine does not rely on that.
  const elsewhere = await elsewhereServer();
  const app = await protectedApp(elsewhere.origin, { echo: true, secret: leading });
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin });
    const access: TargetAccess = { origin: app.origin, headers: { [BYPASS]: leading, [SET_COOKIE]: "true" } };
    const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
    const steps = [
      step("navigate", { path: "/slashed" }),
      step("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "count" } }),
      step("finish", { outcome: "completed", reason: "Done." }),
    ];
    const counted: Scenario = { ...scenario, assertions: [{ id: "A1", description: "One is shown", kind: "number_equals", expected: { literal: 1 } }] };
    const result = await runScenario({
      scenario: counted,
      manifest,
      outDir: mkdtempSync(path.join(tmpdir(), "rp-access-")),
      app: { access },
      mode: { kind: "replay", steps },
      ...manifestPolicy(manifest),
    });
    assert.ok(app.seen.some((s) => s.url === "/slashed" && s.bypass === leading && s.status === 200), "the page showed it");
    assert.equal(result.verdict, "passed", result.reason);
    assert.ok(JSON.stringify(result.assertionResults[0]?.evidence).includes(PLACEHOLDER), "the evidence has it as its placeholder");
    assert.equal(leakIn(JSON.stringify(result), leading), undefined);
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("a list read as an observation, a value marked to be shown and a replay's rewritten files hold neither the secret nor the bypass cookie", async () => {
  const elsewhere = await elsewhereServer();
  const app = await protectedApp(elsewhere.origin, { echo: true });
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  try {
    const manifest = Manifest.parse({ baseUrl: app.origin });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true" } }, manifest.baseUrl);
    const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
    const search = (text: string) => step("fill", { element: { by: "label", value: "Search" }, text });
    const finish = step("finish", { outcome: "completed", reason: "Done." });
    const prices: Scenario = { ...scenario, assertions: [{ id: "A1", description: "Prices run lowest first", kind: "numbers_ascending", requirementId: "R1" }] };
    const hidden: string[] = [];

    // A replay that confirms a failure: a run the report does not hold, kept only as its files. The page it reads a
    // list on has the secret and the bypass cookie in its address.
    const replayDir = path.join(dir, "confirmations", "S1");
    const live = path.join(dir, "live");
    const replay = await runScenario({
      scenario: prices,
      manifest,
      outDir: replayDir,
      app: { access },
      hidden,
      mode: {
        kind: "replay",
        steps: [
          step("navigate", { path: "/" }),
          step("navigate", { path: "/listing" }),
          search("Brass hinge"),
          // Parts of the secret and of the cookie, as a recording could hold them: before the whole values, so that
          // only the vault can hide them, not a value entered hidden earlier.
          search(SECRET.slice(0, 9)),
          search(COOKIE.slice(0, 9)),
          search(SECRET),
          search(COOKIE),
          search(PLACEHOLDER),
          step("check", { assertionId: "A1", target: { source: "page", by: "matching", value: "^\\$[\\d,.]+$", all: true, within: { by: "role", role: "list", value: "Prices" } } }),
          finish,
        ],
      },
      live: { log: new LiveLog(live), attempt: "first" },
      ...manifestPolicy(manifest),
    });
    assert.ok(app.seen.some((s) => s.url.startsWith("/listed/") && s.url.includes(SECRET) && s.url.includes(COOKIE) && s.status === 200), "the application put both into its address");
    assert.ok(replay.steps.every((s) => s.ok), replay.steps.map((s) => s.summary).join("\n"));
    // Only the plain search is shown; the secret, the cookie, a part of either and the placeholder are not.
    assert.deepEqual(
      replay.steps.filter((s) => s.tool === "fill").map((s) => s.shown === true),
      [true, false, false, false, false, false],
    );
    const shownInLive = readFileSync(path.join(live, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind: string; value?: string })
      .filter((event) => event.kind === "step" && event.value !== undefined)
      .map((event) => event.value);
    assert.deepEqual(shownInLive, ["Brass hinge"], "the live log shows the plain search alone");
    // The list was read whole, and decided by code against the plan's direction, with evidence whose address holds
    // both as their placeholders.
    assert.equal(replay.verdict, "failed", replay.reason);
    const reading = replay.assertionResults[0];
    assert.equal(reading?.assertionId, "A1");
    assert.deepEqual(reading?.evidence?.sequence?.values.map((v) => v.value), [3, 12, 5, 20]);
    const page = reading?.evidence?.resource.page ?? "";
    assert.ok(page.includes(PLACEHOLDER) && page.includes(COOKIE_PLACEHOLDER), page);
    assert.equal(leakIn(JSON.stringify(replay), SECRET), undefined);
    assert.equal(leakIn(JSON.stringify(replay), COOKIE), undefined);

    // A scenario the run holds enters the shown value into a field for a name, which hides it in the whole run.
    const held = await runScenario({
      scenario,
      manifest,
      outDir: path.join(dir, "scenarios", "S1"),
      app: { access },
      hidden,
      mode: { kind: "replay", steps: [step("navigate", { path: "/listing" }), step("fill", { element: { by: "label", value: "Full name" }, text: "Brass hinge" }), finish] },
      ...manifestPolicy(manifest),
    });
    assert.ok(hidden.includes("Brass hinge"));
    const file = path.join(replayDir, "result.json");
    const before = readFileSync(file, "utf8");
    assert.equal((JSON.parse(before) as ScenarioResult).steps[2]?.shown, true, "the replay's file was written before the value was hidden");
    await forgetShownInRun([held], [held.evidence.dir], hidden, [replayDir]);
    const rewritten = readFileSync(file, "utf8");
    assert.notEqual(rewritten, before, "the replay's file was rewritten");
    const after = JSON.parse(rewritten) as ScenarioResult;
    assert.equal(after.steps[2]?.shown, undefined);
    assert.equal(after.assertionResults[0]?.evidence?.resource.page, page, "the result is rewritten as it was, placeholders and all");

    // Nothing written anywhere holds either: the replay's rewritten files, the held scenario's, the live events.
    const files = [...textFilesUnder(path.join(dir, "confirmations")), ...textFilesUnder(path.join(dir, "scenarios")), ...textFilesUnder(live)];
    for (const name of ["confirmations/S1/result.json", "confirmations/S1/report.md", "scenarios/S1/result.json", "events.jsonl"]) {
      assert.ok(files.some(([written]) => written.endsWith(name)), name);
    }
    for (const [written, text] of files) {
      assert.equal(leakIn(text, SECRET), undefined, `${path.relative(dir, written)} holds the secret`);
      assert.equal(leakIn(text, COOKIE), undefined, `${path.relative(dir, written)} holds the bypass cookie`);
    }
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("the vault touches a withheld value, and any part of it, in each of its forms: an entry of one is never shown", () => {
  const vault = new SecretVault();
  vault.withhold(`access.${BYPASS}`, SPECIAL);
  vault.withhold("access.cookie", COOKIE);
  for (const text of [SPECIAL, encodeURIComponent(SPECIAL), SPECIAL.slice(0, 9), `see ${SPECIAL}`, COOKIE, COOKIE.slice(4, 13).toUpperCase()]) {
    assert.ok(vault.touches(text), text);
  }
  for (const text of ["Brass hinge", "Prv", ""]) assert.ok(!vault.touches(text), text);
});

// A whole run with access given, against an application that repeats the secret in its pages, its addresses, its
// answers and the fixtures it makes, driven by a stand-in for the model that keeps everything a model would be given.
const QUOTE = "The page shows 1 item.";
const ticket: Ticket = { key: "the ticket", summary: "Items", description: `Acceptance criteria:\n1. ${QUOTE}`, comments: [] };
const pullRequest: PullRequest = { repo: "acme/site", number: 1, title: "The change", body: "", headSha: "a".repeat(40), headRef: "f", baseRef: "main", files: [] };
const authority: AuthorityInputs = {
  ticketProvenance: { via: "jira-api", site: "example.atlassian.net" },
  authority: Authority.parse({ requirementOwners: { github: [], jira: [], fixtureAuthors: [] } }),
  protectedRevision: "c".repeat(40),
  approvedDocs: [],
  commits: [pullRequest.headSha],
  comments: [],
};
const analysis: AnalysisDraft = {
  featureSummary: "Items are counted.",
  requirements: [{ id: "R1", text: "One item shown", kind: "documented", sourceId: "T2", quote: QUOTE, relation: "none", relatedRequirementId: "" }],
  ambiguities: [],
  risks: [],
  supersessions: [],
  contradictions: [],
};
const plan: PlanDraft = {
  scenarios: [
    {
      id: "S1",
      title: "One item shown",
      basis: "requirement",
      requirementIds: ["R1"],
      riskIds: [],
      intent: "open the first page and count the items",
      setup: "",
      fixtures: [{ alias: "user", type: "account" }],
      observations: [],
      status: "runnable",
      blockedReason: "",
      ambiguityIds: [],
      assertions: [{ id: "A1", description: "items shown", kind: "number_equals", expectedNumber: 1, expectedText: null, expectedFormula: null, unit: "plain", alsoVerifies: [], requirementId: "R1" }],
    },
  ],
};

test("a whole run: discovery, fixtures and the text a model is given hold no form of the secret, nor do the files written", async () => {
  const elsewhere = await elsewhereServer();
  const app = await protectedApp(elsewhere.origin, { echo: true, secret: SPECIAL });
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-run-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  writeFileSync(manifestFile, "x");
  const given: string[] = [];
  const keep = (...texts: string[]) => void given.push(...texts);
  const driver: Driver = {
    label: "stand-in for a live model (test)",
    live: true,
    async task(job) {
      keep(job.instructions, job.input);
      if (job.name === "analyse") return job.schema.parse(analysis);
      if (job.name === "plan" || job.name === "plan-repair") return job.schema.parse(plan);
      throw new Error(`no answer for ${job.name}`);
    },
    async session(session, job) {
      keep(job.system, job.briefing);
      const calls: [string, Record<string, unknown>][] = job.name.startsWith("sign-in")
        ? [["finish", { outcome: "completed", reason: "Signed in." }]]
        : [
            ["navigate", { path: "/reflect", rationale: "Follow the link." }],
            ["api_request", { method: "GET", path: "/api-echo" }],
            ["navigate", { path: "/", rationale: "The first page shows the items." }],
            ["check", { assertionId: "A1", target: { source: "page", by: "testid", value: "count" }, rationale: "Count them." }],
            ["finish", { outcome: "completed", reason: "Compared." }],
          ];
      for (const [tool, input] of calls) keep((await runTool(session, tool, input)).output);
      return undefined;
    },
    async close() {},
  };
  try {
    const manifest = Manifest.parse({
      baseUrl: app.origin,
      fixtures: { account: { description: "An account to sign in with", path: "/fixture", body: { key: "{{key}}" }, account: true } },
    });
    const access = targetAccessOf({ origin: app.origin, headers: { [BYPASS]: SPECIAL, [SET_COOKIE]: "true" } }, app.origin);
    const report = await runPipeline({
      ticket,
      pullRequest,
      manifest,
      manifestFile,
      authority,
      driver,
      budget: new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES),
      outDir: path.join(dir, "out"),
      maxScenarios: 5,
      concurrency: 1,
      allowShaMismatch: true,
      questions: "assume",
      app: { access },
      live: new LiveLog(path.join(dir, "live")),
    });
    assert.equal(report.results[0]?.verdict, "passed", JSON.stringify(report.results[0]?.reason));

    // The access was used: discovery, both fixture creations and the scenario's own requests went with the header,
    // and nothing was refused.
    assert.deepEqual(app.seen.filter((s) => s.status === 401), []);
    assert.ok(app.seen.filter((s) => s.method === "POST" && s.url === "/fixture" && s.bypass === SPECIAL).length >= 2, "the fixtures were made with it");
    // The browser follows a redirect within the application itself, on the cookie.
    assert.ok(app.seen.some((s) => s.url.startsWith("/landing/") && s.status === 200), "discovery followed the application's address with it in");
    assert.ok(app.seen.some((s) => s.url.startsWith("/about/") && s.url.length > "/about/".length && s.bypass === SPECIAL), "and its link with it in, encoded");
    assert.ok(app.seen.some((s) => s.url === "/api-echo" && s.bypass === SPECIAL));
    assert.deepEqual(elsewhere.seen.filter((s) => s.bypass !== undefined), []);

    // What a model was given: the instructions and input of each task (the app map among them), each session's
    // briefing (with the fixtures) and every tool's answer. The application's repeats are there, as the placeholder.
    const shown = given.join("\n");
    assert.ok(shown.includes("Account to sign in with"), "the sign-in briefing was given");
    assert.ok(shown.includes(PLACEHOLDER), "what the application repeated reached the model as the placeholder");
    assert.equal(leakIn(shown, SPECIAL), undefined, "a model is given no form of the secret");
    assert.ok(shown.includes(COOKIE_PLACEHOLDER), "the cookies a page printed reached the model with the bypass cookie's value withheld");
    assert.equal(leakIn(shown, COOKIE), undefined, "a model is given no form of the bypass cookie");

    // The files: the app map, the run, the reports, discovery's and each scenario's results, and the live events.
    const files = [...textFilesUnder(path.join(dir, "out")), ...textFilesUnder(path.join(dir, "live"))];
    for (const name of ["appmap.json", "run.json", "report.md", "result.json", "events.jsonl"]) assert.ok(files.some(([file]) => path.basename(file) === name), name);
    const appmap = files.find(([file]) => path.basename(file) === "appmap.json")![1];
    assert.ok(appmap.includes("/landing/"), "the app map has the page the application sent discovery to");
    for (const [file, text] of files) {
      assert.equal(leakIn(text, SPECIAL), undefined, `${path.relative(dir, file)} holds the secret`);
      assert.equal(leakIn(text, COOKIE), undefined, `${path.relative(dir, file)} holds the bypass cookie`);
    }
  } finally {
    app.close();
    elsewhere.close();
  }
});

test("the command takes the access for run alone, before anything else, and never prints a value", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rp-access-"));
  const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  const run = (args: string[], more: Record<string, string> = {}) =>
    promisify(execFile)(process.execPath, ["--import", "tsx", cli, ...args], { env: { ...env, ...more }, cwd: path.resolve(import.meta.dirname, "..") }).then(
      (out) => ({ code: 0, text: out.stdout + out.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, text: error.stdout + error.stderr }),
    );
  const at = (name: string) => path.join(dir, name);
  writeFileSync(at("manifest.yml"), `baseUrl: ${APP}\n`);
  writePrivate(at("bad.json"), JSON.stringify({ origin: APP, headers: { [BYPASS]: SECRET, [SET_COOKIE]: "true", authorization: `Bearer ${SECRET}` } }));
  writePrivate(at("open.json"), JSON.stringify(good()), 0o644);
  writePrivate(at("good.json"), JSON.stringify(good({ headers: { [BYPASS]: SPECIAL, [SET_COOKIE]: "true" } })));
  // The ticket and the pull request are not there: the access is refused before either is read.
  const common = ["--ticket", at("ticket.json"), "--pr-file", at("pr.json"), "--manifest", at("manifest.yml"), "--out", at("out")];
  const others = ["run-remote", "inventory", "draft-checks", "check-remote-request", "retest", "run-scenario", "replay"];
  // A path that holds the secret, in two of its forms: what the command cannot read is named in its error.
  const named = `${dir}/${SPECIAL}-${encodeURIComponent(SPECIAL)}.json`;
  const [bad, open, missing, debug, star, printed, ...elsewhere] = await Promise.all([
    run(["run", ...common, "--target-access", at("bad.json")]),
    run(["run", ...common, "--target-access", at("open.json")]),
    run(["run", ...common, "--target-access", at("missing.json")]),
    run(["run", ...common, "--target-access", at("good.json")], { DEBUG: "pw:api" }),
    run(["run", ...common, "--target-access", at("good.json")], { DEBUG: "*" }),
    run(["run", "--ticket", named, "--pr-file", at("pr.json"), "--manifest", at("manifest.yml"), "--out", at("out"), "--target-access", at("good.json")]),
    ...others.map((command) => run([command, at("scenario.json"), "--manifest", at("manifest.yml"), "--out", at("out"), "--target-access", at("good.json")])),
  ]);
  assert.equal(bad!.code, 2, bad!.text);
  assert.match(bad!.text, /The target access was refused:\n {2}- 1 header name is not taken/);
  assert.equal(open!.code, 2, open!.text);
  assert.match(open!.text, /its mode must be 0600 or narrower/);
  assert.equal(missing!.code, 2);
  assert.match(missing!.text, /the file could not be read/);
  // Playwright's own log would print the headers of every request.
  for (const refusedRun of [debug!, star!]) {
    assert.equal(refusedRun.code, 2, refusedRun.text);
    assert.match(refusedRun.text, /--target-access is refused while DEBUG turns on Playwright's own log/);
  }
  // Every other command refuses it, before it does anything at all.
  others.forEach((command, index) => {
    assert.equal(elsewhere[index]!.code, 2, `${command}: ${elsewhere[index]!.text}`);
    assert.match(elsewhere[index]!.text, /--target-access is taken by run alone\./, command);
  });
  // An error after the access was taken is printed without the secret, in any of its forms.
  assert.equal(printed!.code, 2, printed!.text);
  assert.match(printed!.text, /is not a file/);
  assert.match(printed!.text, /\[withheld\]-\[withheld\]\.json/);
  for (const result of [bad!, open!, missing!, debug!, star!, printed!, ...elsewhere]) {
    assert.equal(leakIn(result.text, SECRET), undefined, result.text);
    assert.equal(leakIn(result.text, SPECIAL), undefined, result.text);
  }
  assert.equal(existsSync(at("out")), false, "nothing was run");
});
