// Where a run starts: the manifest's start path, a page on the application's own origin and nowhere else. Discovery
// opens it first, every scenario is told to start there, and the report records its path alone. Local pages, a real
// browser; no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import { discover } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { briefing } from "../src/execute/briefing.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { runTool } from "../src/execute/tools.ts";
import type { AuthorityInputs } from "../src/ingest/context.ts";
import { runPipeline } from "../src/pipeline.ts";
import { renderRunReport } from "../src/report/run.ts";
import { Manifest, START_PATH_REFUSED, startAddress, type PullRequest, type Scenario, type Ticket } from "../src/schema.ts";
import { Authority } from "../src/sources.ts";
import { HIDDEN_PATH } from "../src/execute/safeguards.ts";
import { targetAccessOf } from "../src/target-access.ts";

const BASE = "https://app.example.test";

async function site() {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url ?? "/");
    request.resume();
    const url = new URL(request.url ?? "/", "http://x");
    const known = url.pathname === "/" || url.pathname.startsWith("/guides/");
    response.writeHead(known ? 200 : 404, { "content-type": "text/html" });
    response.end(`<!doctype html><html><head><meta charset="utf-8"><title>${known ? "Page" : "Missing"}</title></head><body><h1>${url.pathname === "/" ? "Home" : "Guide"}</h1><a href="/">Home</a></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, close: () => server.close() };
}

const noModel: Driver = {
  label: "stand-in (test)",
  live: true,
  async task() {
    throw new Error("no model in this test");
  },
  async session() {
    throw new Error("no model in this test");
  },
  async close() {},
};

/** The messages a manifest with this start path is refused with, for its start path. */
function refusals(startPath: string): string[] {
  const parsed = Manifest.safeParse({ baseUrl: BASE, startPath });
  return parsed.success ? [] : parsed.error.issues.filter((issue) => issue.path[0] === "startPath").map((issue) => issue.message);
}

test("a start path is a path on the application's own origin, resolved as the browser resolves it, and nothing else", () => {
  for (const good of ["/", "/guides/start", "/guides/start?lang=en&page=2", "/a-b_c.d/~e"]) {
    assert.deepEqual(refusals(good), [], good);
    assert.equal(startAddress({ baseUrl: BASE, startPath: good })?.href, `${BASE}${good}`);
  }
  // Encoded slashes are part of a path, read as given and never decoded first: the address stays on the origin.
  assert.deepEqual(refusals("/%2F%2Fevil.com"), []);
  const encoded = startAddress({ baseUrl: BASE, startPath: "/%2F%2Fevil.com" })!;
  assert.equal(encoded.origin, BASE);
  assert.equal(encoded.pathname, "/%2F%2Fevil.com");
  // Whatever leads to another origin is refused in fixed words, whichever way it is written.
  for (const elsewhere of ["//evil.com", "/\\evil.com", "https://evil.com/guides", "http://app.example.test.evil.com/", "\\\\evil.com"]) {
    assert.equal(startAddress({ baseUrl: BASE, startPath: elsewhere }), undefined, elsewhere);
    assert.ok(refusals(elsewhere).includes(START_PATH_REFUSED), `${elsewhere}: ${refusals(elsewhere).join("; ")}`);
  }
  // Not a plain path: refused, though it would stay on the origin.
  for (const bad of ["", "guides", "/guides#part", "/guides/../admin", "/./guides", "/guides start", "/guides\tstart", `/${"a".repeat(512)}`, "/caf\u00e9"]) {
    assert.notDeepEqual(refusals(bad), [], JSON.stringify(bad));
  }
  // Absent: the run starts at "/" as before.
  assert.equal(Manifest.parse({ baseUrl: BASE }).startPath, undefined);
  assert.equal(startAddress({ baseUrl: BASE })?.href, `${BASE}/`);
});

test("discovery opens the start path first, with its query; a start path that leads elsewhere refuses the run and loads nothing", async () => {
  const app = await site();
  try {
    const map = await discover(Manifest.parse({ baseUrl: app.baseUrl, startPath: "/guides/start?lang=en" }), noModel, mkdtempSync(path.join(tmpdir(), "rp-start-")));
    assert.equal(map.views[0]!.pages[0]!.path, "/guides/start?lang=en");
    // A manifest object that was never checked is refused all the same, and never started at "/" in its place.
    const before = app.hits.length;
    await assert.rejects(
      discover({ ...Manifest.parse({ baseUrl: app.baseUrl }), startPath: "/\\evil.com" }, noModel, mkdtempSync(path.join(tmpdir(), "rp-start-"))),
      new RegExp(`^Error: The start path does not lead to a page on the application's own origin\\.$`),
    );
    assert.deepEqual(app.hits.slice(before).filter((hit) => hit !== "/robots.txt" && hit !== "/sitemap.xml"), [], "no page was loaded");
  } finally {
    app.close();
  }
});

test("each scenario is told to start at the start path; with none, its briefing is as it was", () => {
  const scenario: Scenario = { id: "S1", title: "t", basis: "requirement", requirementIds: ["R1"], intent: "Read the guide.", fixtures: {}, assertions: [] };
  const given = briefing(scenario, Manifest.parse({ baseUrl: BASE, startPath: "/guides/start?lang=en" }), {});
  assert.match(given, /^Where to start: navigate to "\/guides\/start\?lang=en" first, the address the run was given, unless the scenario says to start elsewhere\.$/m);
  assert.doesNotMatch(briefing(scenario, Manifest.parse({ baseUrl: BASE }), {}), /Where to start/);
});

test("the navigate tool opens only pages of the application: a path written to reach another website is refused", async () => {
  const app = await site();
  const manifest = Manifest.parse({ baseUrl: app.baseUrl });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-start-")),
    ...manifestPolicy(manifest),
  });
  try {
    for (const elsewhere of ["/\\evil.com", "//evil.com"]) {
      const refused = await runTool(opened.session, "navigate", { path: elsewhere });
      assert.equal(refused.ok, false, elsewhere);
      assert.equal(opened.session.steps.at(-1)?.failure, "form");
    }
    assert.equal((await runTool(opened.session, "navigate", { path: "/guides/start" })).ok, true);
  } finally {
    opened.session.outcome ??= { kind: "completed", reason: "done" };
    await closeSession(opened, { mode: "agent" });
    app.close();
  }
});

test("the report records where the run started, by its path alone", async () => {
  const app = await site();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-start-run-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  await writeFile(manifestFile, "x");
  const ticket: Ticket = { key: "website", summary: "The guide", description: "Acceptance criteria:\n1. The guide shows its title.", comments: [] };
  const pullRequest: PullRequest = { repo: "acme/site", number: 1, title: "The guide", body: "", headSha: "a".repeat(40), headRef: "f", baseRef: "main", files: [] };
  const authority: AuthorityInputs = {
    ticketProvenance: { via: "jira-api", site: "example.atlassian.net" },
    authority: Authority.parse({ requirementOwners: { github: [], jira: [], fixtureAuthors: [] } }),
    protectedRevision: "c".repeat(40),
    approvedDocs: [],
    commits: [pullRequest.headSha],
    comments: [],
  };
  const run = (manifest: Manifest, out: string, app?: Parameters<typeof runPipeline>[0]["app"]) =>
    runPipeline({ ticket, pullRequest, manifest, manifestFile, authority, driver: noModel, budget: new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES), outDir: path.join(dir, out), maxScenarios: 5, concurrency: 1, allowShaMismatch: true, ...(app ? { app } : {}) });
  try {
    const report = await run(Manifest.parse({ baseUrl: app.baseUrl, startPath: "/guides/start?token=abc" }), "given");
    assert.equal(report.environment.startPath, "/guides/start");
    assert.doesNotMatch(JSON.stringify(report), /token=abc/);
    assert.match(renderRunReport(report), /- Environment: http:\/\/127\.0\.0\.1:\d+, started at \/guides\/start, commit/);
    const without = await run(Manifest.parse({ baseUrl: app.baseUrl }), "none");
    assert.equal("startPath" in without.environment, false);
    // Decoded, as any page's path is recorded, and with the run's withheld values taken out in whatever encoding they
    // were written; one that cannot be decoded is not shown.
    const secret = "Kp7+wq/Zr3=Tn9xVb4";
    const access = { access: targetAccessOf({ origin: app.baseUrl, headers: { "x-vercel-protection-bypass": secret, "x-vercel-set-bypass-cookie": "true" } }, app.baseUrl) };
    const encoded = await run(Manifest.parse({ baseUrl: app.baseUrl, startPath: `/guides/${encodeURIComponent(secret)}/caf%C3%A9` }), "encoded", access);
    assert.equal(encoded.environment.startPath, "/guides/{{secret:access.x-vercel-protection-bypass}}/café");
    assert.doesNotMatch(JSON.stringify(encoded), /Kp7|Zr3|xVb4/);
    const unreadable = await run(Manifest.parse({ baseUrl: app.baseUrl, startPath: "/guides/%E0%A4%A" }), "unreadable");
    assert.equal(unreadable.environment.startPath, HIDDEN_PATH);
    const refused = await run({ ...Manifest.parse({ baseUrl: app.baseUrl }), startPath: "https://evil.com/" }, "refused");
    assert.equal(refused.stopped, "Stopped before execution: The start path does not lead to a page on the application's own origin.");
  } finally {
    app.close();
  }
});
