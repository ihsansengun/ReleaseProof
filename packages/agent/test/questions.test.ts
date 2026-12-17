// A run nobody attends ("--questions assume"): open questions about the requirements carry a stated working
// assumption, and only a question that needs the requirement owner holds anything back. Test accounts made up and
// registered through the application's own sign-up, only where the manifest allows it. Pages found through a sitemap.
import assert from "node:assert/strict";
import { test } from "node:test";
import { analystInstructions } from "../src/analyse.ts";
import { listedPaths, pathShape } from "../src/discover.ts";
import { renderEnvironment } from "../src/ingest/context.ts";
import { plannerInstructions } from "../src/plan.ts";
import { renderRunReport } from "../src/report/run.ts";
import { Manifest, type Analysis, type PlanDraft, type RunReport } from "../src/schema.ts";
import { isNewAccount, NEW_ACCOUNT, newIdentity } from "../src/test-accounts.ts";
import { validatePlan } from "../src/validate.ts";

const analysis = (ambiguities: Analysis["ambiguities"]): Analysis => ({
  featureSummary: "",
  requirements: [{ id: "R1", text: "One point per whole dollar", kind: "documented", quote: "one point for every whole dollar", sourceId: "T1", trust: "authoritative", origin: "ticket", relation: "none" }],
  ambiguities,
  risks: [],
  supersessions: [],
  contradictions: [],
  conflicts: [],
});
const question = (id: string, over: Partial<Analysis["ambiguities"][number]> = {}): Analysis["ambiguities"][number] => ({
  id,
  question: `What about ${id}?`,
  why: "It decides the outcome.",
  relatedRequirementIds: ["R1"],
  ...over,
});
const scenario = (ambiguityIds: string[], over: Partial<PlanDraft["scenarios"][number]> = {}): PlanDraft["scenarios"][number] => ({
  id: "S1",
  title: "Points for one order",
  basis: "requirement",
  requirementIds: ["R1"],
  riskIds: [],
  intent: "Buy one item and read the points credited.",
  setup: "",
  fixtures: [],
  observations: [{ name: "total", what: "order total in dollars, as a plain number", unit: "plain", when: "at checkout", type: "number" }],
  status: "runnable",
  blockedReason: "",
  ambiguityIds,
  assertions: [
    { id: "A1", description: "points credited for the order", kind: "number_equals", expectedNumber: null, expectedText: null, expectedFormula: "floor(total)", unit: "plain", alsoVerifies: [], requirementId: "R1" },
  ],
  ...over,
});
const manifest = Manifest.parse({ baseUrl: "http://localhost:1" });

test("asking is unchanged; assuming replaces exactly the rule that forbade resolving a question", () => {
  const asking = analystInstructions(false);
  assert.match(asking, /Where the sources do leave a rule open, do not resolve it yourself, however obvious the answer seems\./);
  assert.doesNotMatch(asking, /assumption/);
  const assuming = analystInstructions(true);
  assert.doesNotMatch(assuming, /do not resolve it yourself/);
  assert.match(assuming, /"assumption"/);
  assert.match(assuming, /"needsAnswer"/);
  // What an assumption may never do.
  assert.match(assuming, /never states an expected value the sources do not state/);
  assert.match(assuming, /never taken from what the application does or shows/);
  assert.equal(
    assuming.replace(/- Where the sources do leave a rule open, nobody can answer[\s\S]*?finds it; that is not a question for the requirement owner\./, "X"),
    asking.replace(/- Where the sources do leave a rule open, do not resolve it yourself, however obvious the answer seems\./, "X"),
  );
  // Either way a question is raised only where its answer would change an expected value or a verdict, and never
  // where the quoted criteria already state the rule.
  for (const text of [asking, assuming]) {
    assert.match(text, /Raise a question only when it is genuinely needed: its answer would change an expected value, or the verdict, of a test/);
    assert.match(text, /Never raise a question that the approved sources already answer\. Read the quoted criteria first: if they state the rule \(how a value is rounded/);
  }

  const planning = plannerInstructions(4, false);
  assert.match(planning, /give it status "blocked", list the ambiguity ids/);
  const planningOnAssumptions = plannerInstructions(4, true);
  assert.doesNotMatch(planningOnAssumptions, /depends on an unanswered ambiguity or only on an inferred requirement, give it status "blocked"/);
  assert.match(planningOnAssumptions, /plan it under that assumption/);
  assert.match(planningOnAssumptions, /never what the value must be/);
  // Everything else the planner is told stays as it was, the rule against expected values from the application included.
  assert.match(planningOnAssumptions, /Never take an expected value from the diff, from how the application currently behaves/);
});

test("a run that assumes goes on under a stated assumption, never past a question that needs an answer", () => {
  const stated = analysis([question("Q1", { assumption: "The order total is the amount charged.", needsAnswer: false })]);
  const open = analysis([question("Q1", { assumption: "Either reading.", needsAnswer: true })]);
  const unstated = analysis([question("Q1")]);
  const run = (a: Analysis, assume: boolean) => validatePlan({ scenarios: [scenario(["Q1"])] }, a, manifest, 4, { declared: true, assume });

  const onAssumption = run(stated, true);
  assert.deepEqual(onAssumption.problems, []);
  assert.equal(onAssumption.plan.scenarios[0]!.status, "runnable");
  assert.deepEqual(onAssumption.plan.scenarios[0]!.ambiguityIds, ["Q1"]);

  for (const [name, a] of [["needs an answer", open], ["has no assumption", unstated]] as const) {
    const held = run(a, true);
    assert.equal(held.plan.scenarios[0]!.status, "blocked", name);
    assert.match(held.plan.scenarios[0]!.blockedReason!, /Q1, which needs an answer before it can be tested/, name);
    assert.match(held.problems.join("\n"), /rests on Q1, which needs the requirement owner's answer/, name);
  }

  // A run that asks leaves the decision to the planner's instructions, as before this option existed.
  assert.equal(run(unstated, false).plan.scenarios[0]!.status, "runnable");
  // A scenario that rests on no question is untouched either way.
  assert.equal(validatePlan({ scenarios: [scenario([])] }, open, manifest, 4, { declared: true, assume: true }).plan.scenarios[0]!.status, "runnable");
});

test("the report shows each working assumption, and which questions need the requirement owner", () => {
  const base = {
    ticketKey: "QT-1",
    pullRequest: { repo: "r", number: 0, headSha: "a".repeat(40), title: "t" },
    environment: { baseUrl: "http://localhost:1", instances: "shared" },
    driver: "test",
    context: { docs: [], changedFiles: [], omitted: [] },
    analysis: analysis([question("Q1", { assumption: "Whole dollars are counted down: $24.99 counts as 24.", needsAnswer: false }), question("Q2", { assumption: "", needsAnswer: true })]),
    analysisNotes: [],
    plan: { scenarios: [], notes: [], clarifications: [] },
    results: [],
    confirmations: {},
    timings: [],
    startedAt: new Date(0).toISOString(),
    ticketHash: "",
  } as unknown as RunReport;
  const assumed = renderRunReport({ ...base, questions: "assume" });
  assert.match(assumed, /- \*\*Q1\*\* What about Q1\?\n {2}- It decides the outcome\.\n {2}- Working assumption, not confirmed by the requirement owner: Whole dollars are counted down: \$24\.99 counts as 24\./);
  assert.match(assumed, /- \*\*Q2\*\* What about Q2\?\n {2}- It decides the outcome\.\n {2}- Needs an answer from the requirement owner\. No working assumption was made\./);
  // A run that asked, or one made before this existed, reads as it always did.
  for (const asked of [renderRunReport({ ...base, questions: "ask" }), renderRunReport(base)]) {
    assert.doesNotMatch(asked, /Working assumption|Needs an answer/);
  }
});

test("test accounts by sign-up need a test environment, and a scenario may ask for one only there", () => {
  assert.equal(manifest.testAccounts, "none");
  const refused = Manifest.safeParse({ baseUrl: "http://localhost:1", testAccounts: "sign-up", writes: "none" });
  assert.equal(refused.success, false);
  assert.match(JSON.stringify(refused.error?.issues), /creating test accounts through sign-up needs writes \\"all\\"/);
  assert.equal(Manifest.safeParse({ baseUrl: "http://localhost:1", testAccounts: "sign-up", writes: "same-origin" }).success, false);
  assert.equal(Manifest.safeParse({ baseUrl: "http://localhost:1", testAccounts: "anything" }).success, false);
  const testEnvironment = Manifest.parse({ baseUrl: "http://localhost:1", testAccounts: "sign-up", writes: "all" });

  assert.equal(isNewAccount(NEW_ACCOUNT, "sign-up"), true);
  assert.equal(isNewAccount(NEW_ACCOUNT, "none"), false);
  assert.equal(isNewAccount("account", "sign-up"), false);

  // The planner is told about it only where it exists.
  assert.match(renderEnvironment(testEnvironment), /- new-account: A fresh identity/);
  assert.doesNotMatch(renderEnvironment(manifest), /new-account/);

  const wanting = { scenarios: [scenario([], { fixtures: [{ alias: "shopper", type: NEW_ACCOUNT }] })] };
  const allowed = validatePlan(wanting, analysis([]), testEnvironment, 4, { declared: true });
  assert.deepEqual(allowed.problems, []);
  assert.deepEqual(allowed.plan.scenarios[0]!.scenario.fixtures, { shopper: NEW_ACCOUNT });
  const elsewhere = validatePlan(wanting, analysis([]), manifest, 4, { declared: true });
  assert.equal(elsewhere.plan.scenarios[0]!.status, "blocked");
  assert.match(elsewhere.problems.join("\n"), /needs a "new-account" fixture, which this environment does not declare/);
});

test("a made-up identity belongs to nobody and is new every time", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const one = newIdentity();
    assert.match(one.email, /^releaseproof-[a-z]{10}@example\.com$/);
    assert.match(one.name, /^Test [A-Z][a-z]{5}$/);
    // Long, with a capital, a digit and a symbol, so that common password rules accept it.
    assert.ok(one.password.length >= 20);
    assert.match(one.password, /[A-Z]/);
    assert.match(one.password, /\d/);
    assert.match(one.password, /[^A-Za-z0-9]/);
    assert.ok(!seen.has(one.email));
    seen.add(one.email);
  }
});

test("pages of one shape are told apart only by their numbers", () => {
  assert.equal(pathShape("/products/12"), pathShape("/products/7"));
  assert.equal(pathShape("/orders/1042?page=3"), "/orders/#?page=#");
  assert.notEqual(pathShape("/products/1"), pathShape("/rewards"));
});

test("a sitemap adds the application's own listed pages, from its own origin only", async () => {
  const origin = "http://shop.test";
  const pages: Record<string, string> = {
    [`${origin}/robots.txt`]: "User-agent: *\nSitemap: http://shop.test/map.xml\nSitemap: https://elsewhere.test/map.xml\n",
    [`${origin}/map.xml`]: "<urlset><url><loc>http://shop.test/rewards</loc></url><url><loc> http://shop.test/products/1?a=1&amp;b=2 </loc></url><url><loc>https://elsewhere.test/x</loc></url><url><loc>http://shop.test/rewards</loc></url></urlset>",
  };
  const asked: { url: string; maxRedirects?: number }[] = [];
  const request = {
    async fetch(url: string, options?: { maxRedirects?: number }) {
      asked.push({ url, maxRedirects: options?.maxRedirects });
      const body = pages[url];
      return { ok: () => body !== undefined, text: async () => body ?? "" };
    },
  };
  assert.deepEqual(await listedPaths(request, origin), ["/rewards", "/products/1?a=1&b=2"]);
  // Only its own origin is asked, and no redirect is followed.
  assert.ok(asked.every((a) => a.url.startsWith(`${origin}/`) && a.maxRedirects === 0));

  // No robots.txt: the usual address is tried. Nothing there, or an error: nothing is added.
  const fallback = { async fetch(url: string) { return { ok: () => url === `${origin}/sitemap.xml`, text: async () => "<loc>http://shop.test/about</loc>" }; } };
  assert.deepEqual(await listedPaths(fallback, origin), ["/about"]);
  const failing = { async fetch(): Promise<never> { throw new Error("connection refused"); } };
  assert.deepEqual(await listedPaths(failing, origin), []);
});
