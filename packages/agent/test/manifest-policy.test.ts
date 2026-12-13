// The manifest's write policy and confinement reach every scenario a run carries out: the first attempt, both
// kinds of confirmation, the escalated attempt and its repeat. A stand-in for a live model drives the scenarios, so
// every branch of the pipeline is taken; no model is used.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Budget, DEFAULT_PRICES } from "../src/budget.ts";
import { discover } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { runTool, type Session } from "../src/execute/tools.ts";
import type { AuthorityInputs } from "../src/ingest/context.ts";
import { retestRun, runPipeline } from "../src/pipeline.ts";
import { renderRunReport } from "../src/report/run.ts";
import { Manifest, type AnalysisDraft, type PlanDraft, type PullRequest, type Ticket } from "../src/schema.ts";
import { Authority } from "../src/sources.ts";

const QUOTE = "After sending, the page shows 1 message.";
const ticket: Ticket = { key: "QT-1", summary: "Sending a message", description: `Acceptance criteria:\n1. ${QUOTE}`, comments: [] };
const pullRequest: PullRequest = { repo: "acme/site", number: 1, title: "QT-1", body: "", headSha: "a".repeat(40), headRef: "f", baseRef: "main", files: [] };
const authority: AuthorityInputs = {
  ticketProvenance: { via: "jira-api", site: "example.atlassian.net" },
  authority: Authority.parse({ requirementOwners: { github: [], jira: [], fixtureAuthors: [] } }),
  protectedRevision: "c".repeat(40),
  approvedDocs: [],
  commits: [pullRequest.headSha],
  comments: [],
};
const analysis: AnalysisDraft = {
  featureSummary: "A message can be sent.",
  requirements: [{ id: "R1", text: "One message after sending", kind: "documented", sourceId: "T2", quote: QUOTE, relation: "none", relatedRequirementId: "" }],
  ambiguities: [],
  risks: [],
  supersessions: [],
  contradictions: [],
};
const scenario = (id: string, assertionId: string): PlanDraft["scenarios"][number] => ({
  id,
  title: `Scenario ${id}`,
  basis: "requirement",
  requirementIds: ["R1"],
  riskIds: [],
  intent: "send a message and count the messages shown",
  setup: "",
  fixtures: [],
  observations: [],
  status: "runnable",
  blockedReason: "",
  ambiguityIds: [],
  assertions: [{ id: assertionId, description: "messages shown", kind: "number_equals", expectedNumber: 1, expectedText: null, expectedFormula: null, unit: "plain", alsoVerifies: [], requirementId: "R1" }],
});
const plan: PlanDraft = { scenarios: [scenario("S1", "A1"), scenario("S2", "A2")] };

type Attempt = { scenario: string; stage?: string; writes: Session["writes"]; arrived?: boolean };

/**
 * Stands in for a live model. Each scenario opens the form and presses Send. S1 then records a mismatch, so it is
 * confirmed by a repeat, escalated, and its escalated failure repeated; S2 ends blocked by an error answer, so it
 * is confirmed by the second kind of repeat, and escalated. With `submit` false it opens the form and leaves Send
 * alone, as a model keeps to a read-only test: there, pressing Send ends the scenario as couldn't test.
 */
function standInModel(attempts: Attempt[], submit = true): Driver {
  return {
    label: "stand-in for a live model (test)",
    live: true,
    async task(job) {
      if (job.name === "analyse") return job.schema.parse(analysis);
      if (job.name === "plan" || job.name === "plan-repair") return job.schema.parse(plan);
      throw new Error(`no answer for ${job.name}`);
    },
    async session(session, job) {
      await runTool(session, "navigate", { path: "/form" });
      if (submit) await runTool(session, "click", { element: { by: "role", role: "button", value: "Send" } });
      attempts.push({ scenario: session.scenario.id, stage: job.stage, writes: session.writes, arrived: session.arrived });
      if (session.scenario.id === "S1") {
        session.assertionResults.push({ assertionId: "A1", expected: 1, actual: 2, pass: false, target: { source: "page", by: "text", value: "messages" } });
        session.outcome = { kind: "completed", reason: "compared" };
      } else {
        (session.appErrors ??= []).push({ step: 2, source: "response", request: { method: "POST", path: "/submit", status: 500 }, text: "" });
        session.outcome = { kind: "blocked", reason: "the application answered with an error", cause: "application-error" };
      }
      return undefined;
    },
    async close() {},
  };
}

/** The application, and another host its form page opens a WebSocket to. Each load of the form is numbered. */
async function servers() {
  const loads: number[] = [];
  const posts: number[] = [];
  const sockets: number[] = [];
  const other = createServer((_req, res) => res.end());
  other.on("upgrade", (req, socket) => {
    sockets.push(Number(new URL(req.url ?? "/", "http://x").searchParams.get("n")));
    socket.destroy();
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherPort = (other.address() as AddressInfo).port;
  const app = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "text/html" });
    if (req.method === "POST") {
      posts.push(Number(url.searchParams.get("n")));
      res.end("<!doctype html><title>Sent</title><p>Sent</p>");
    } else if (url.pathname === "/form") {
      const n = loads.push(loads.length + 1);
      res.end(`<!doctype html><title>Form</title><h1>Message</h1>
        <form method="post" action="/submit?n=${n}"><button type="submit">Send</button></form>
        <script>try { new WebSocket("ws://127.0.0.1:${otherPort}/ws?n=${n}"); } catch (e) {}</script>`);
    } else {
      res.end("<!doctype html><title>Home</title><h1>Home</h1>");
    }
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}`,
    loads,
    posts,
    sockets,
    close: () => {
      app.close();
      other.close();
    },
  };
}

async function runWith(settings: Record<string, unknown>, submit = true) {
  const site = await servers();
  const dir = await mkdtemp(path.join(tmpdir(), "rp-manifest-policy-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  await writeFile(manifestFile, "x");
  const attempts: Attempt[] = [];
  try {
    const report = await runPipeline({
      ticket,
      pullRequest,
      manifest: Manifest.parse({ baseUrl: site.baseUrl, ...settings }),
      manifestFile,
      authority,
      driver: standInModel(attempts, submit),
      budget: new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES),
      outDir: path.join(dir, "out"),
      maxScenarios: 5,
      concurrency: 1,
      allowShaMismatch: true,
      escalation: true,
    });
    return { report, attempts, loads: [...site.loads], posts: [...site.posts], sockets: [...site.sockets] };
  } finally {
    site.close();
  }
}

/** First attempts, both kinds of confirmation, the escalated attempts and the escalated repeat: seven in all. */
function assertEveryBranchRan(run: Awaited<ReturnType<typeof runWith>>) {
  assert.deepEqual(
    run.attempts.map((a) => `${a.scenario}${a.stage ? ` ${a.stage}` : ""}`),
    ["S1", "S2", "S1 escalate", "S2 escalate"],
    "the model's attempts",
  );
  assert.deepEqual(run.report.escalations?.map((e) => e.scenarioId), ["S1", "S2"]);
  // Each of the seven scenario runs opened the form once: four driven by the model, three repeated without one.
  assert.equal(run.loads.length, 7, `form loads: ${JSON.stringify(run.loads)}`);
}

test("with the defaults, every scenario run of the pipeline sends its writes and is not confined, as before", async () => {
  const run = await runWith({});
  assertEveryBranchRan(run);
  for (const attempt of run.attempts) {
    assert.equal(attempt.writes, "all");
    assert.equal(attempt.arrived, undefined, "a session that is not confined does not track where its page is");
  }
  assert.deepEqual(run.posts, run.loads, "every load of the form was followed by its write");
  assert.deepEqual(run.sockets.sort((a, b) => a - b), run.loads, "every load of the form opened its socket to the other host");
});

test("writes none and confine reach the first attempt, both confirmations, the escalated attempt and its repeat", async () => {
  // Writes "none" is a read-only test (`safeguards.ts`). A model that keeps to it opens the form and does not send it.
  const run = await runWith({ writes: "none", confine: true }, false);
  assertEveryBranchRan(run);
  for (const attempt of run.attempts) {
    assert.equal(attempt.writes, "none", `${attempt.scenario} ${attempt.stage ?? ""}`);
    assert.equal(attempt.arrived, true, `${attempt.scenario} ${attempt.stage ?? ""} was confined`);
  }
  assert.deepEqual(run.posts, [], "no write left any browser of the run");
  assert.deepEqual(run.sockets, [], "no socket to another host was opened by any browser of the run");
  // One that presses Send all the same sends nothing, and the scenario ends as couldn't test. What it records after
  // that is not evidence: it is neither confirmed nor escalated, as a stronger model would meet the same rule.
  const pressed = await runWith({ writes: "none", confine: true });
  assert.deepEqual(pressed.attempts.map((a) => `${a.scenario}${a.stage ? ` ${a.stage}` : ""}`), ["S1", "S2"]);
  assert.deepEqual(pressed.report.results.map((r) => [r.scenarioId, r.verdict, r.safeguards?.stop?.kind]), [
    ["S1", "blocked", "safeguard-interfered"],
    ["S2", "blocked", "safeguard-interfered"],
  ]);
  assert.equal(pressed.report.escalations?.length ?? 0, 0);
  assert.equal(pressed.loads.length, 2, "nothing was repeated");
  assert.deepEqual(pressed.posts, [], "no write left any browser of the run");
  assert.deepEqual(pressed.sockets, []);
});

test("the run report records the policy its browsers were held to, and a retest records its own", async () => {
  const site = await servers();
  const dir = await mkdtemp(path.join(tmpdir(), "rp-manifest-policy-"));
  const manifestFile = path.join(dir, "releaseproof.yml");
  await writeFile(manifestFile, "x");
  const budget = () => new Budget({ maxUsd: 1, maxTokens: 1_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
  try {
    const first = await runPipeline({
      ticket,
      pullRequest,
      manifest: Manifest.parse({ baseUrl: site.baseUrl, writes: ["POST /submit"], thirdPartyAssets: true }),
      manifestFile,
      authority,
      driver: standInModel([]),
      budget: budget(),
      outDir: path.join(dir, "out"),
      maxScenarios: 5,
      concurrency: 1,
      allowShaMismatch: true,
    });
    assert.deepEqual(first.browserPolicy, { writes: ["POST /submit"], confine: false, thirdPartyAssets: true });
    assert.match(
      renderRunReport(first),
      /The browser was held to: only these writes to the application: `POST \/submit`; the page not confined to the application; what pages render with, and GET reads, from public https hosts elsewhere/,
    );
    assert.ok(site.posts.length > 0, "the run's own writes were sent");

    // The same scenarios again, under a stricter manifest: the retest's browsers are held to it, and say so.
    const before = site.posts.length;
    const retest = await retestRun({
      previous: first,
      pullRequest,
      manifest: Manifest.parse({ baseUrl: site.baseUrl, writes: "none", confine: true }),
      driver: standInModel([]),
      budget: budget(),
      outDir: path.join(dir, "retest"),
      concurrency: 1,
      allowShaMismatch: true,
    });
    assert.deepEqual(retest.browserPolicy, { writes: "none", confine: true, thirdPartyAssets: false });
    assert.match(renderRunReport(retest), /The browser was held to: no write to the application; the page confined to the application; no request to other origins/);
    assert.ok(site.loads.length > 2, "the retest opened the form again");
    assert.equal(site.posts.length, before, "no write left a browser of the retest");
  } finally {
    site.close();
  }
});

test("discovery, confined and with assets allowed, still skips links that could change state and signs in with placeholders only", async () => {
  const asked: string[] = [];
  const app = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      req.url === "/"
        ? `<!doctype html><title>Home</title><a href="/settings">Settings</a> <a href="/logout">Sign out</a> <a href="/items/3/delete">Delete item</a> <a href="/unsubscribe?u=1">Leave the list</a>`
        : "<!doctype html><title>Page</title><p>Page</p>",
    );
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const PASSWORD = "not-for-the-model-7731";
  const briefings: string[] = [];
  const driver: Driver = {
    label: "stand-in (test)",
    live: true,
    task: async () => {
      throw new Error("no task in discovery");
    },
    async session(_session, job) {
      briefings.push(job.briefing);
      return undefined;
    },
    async close() {},
  };
  try {
    // The sign-in request discovery may send has to be among the writes the manifest allows (see the schema).
    const manifest = Manifest.parse({
      baseUrl,
      writes: ["POST /sign-in"],
      // A confined run states its scope (see the schema): this one writes.
      scope: "functional",
      confine: true,
      thirdPartyAssets: true,
      accounts: { member: { description: "a member", username: "member@example.test", password: PASSWORD } },
      signIn: { allow: ["POST /sign-in"] },
    });
    const map = await discover(manifest, driver, await mkdtemp(path.join(tmpdir(), "rp-discover-")));
    assert.equal(briefings.length, 1);
    assert.match(briefings[0]!, /\{\{secret:member\.password\}\}/);
    assert.ok(!briefings[0]!.includes(PASSWORD), "the password itself is never in what the model is given");
    for (const view of map.views) {
      assert.ok(view.pages.some((p) => p.path === "/settings"), `${view.as}: an ordinary link is followed`);
      assert.deepEqual(view.skippedLinks.sort(), ["Delete item (/items/3/delete)", "Leave the list (/unsubscribe?u=1)", "Sign out (/logout)"], view.as);
    }
    assert.deepEqual(asked.filter((a) => /logout|delete|unsubscribe/.test(a)), [], "no link that could change state was followed");
    assert.deepEqual(asked.filter((a) => !a.startsWith("GET ")), [], "nothing but reads reached the application");
  } finally {
    app.close();
  }
});

test("a list of writes lets only those through, in every scenario run", async () => {
  const run = await runWith({ writes: ["POST /elsewhere"] });
  assertEveryBranchRan(run);
  for (const attempt of run.attempts) assert.deepEqual(attempt.writes, ["POST /elsewhere"]);
  assert.deepEqual(run.posts, []);
});
