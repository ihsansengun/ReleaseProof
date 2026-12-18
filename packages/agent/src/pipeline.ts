import { buildAuditTrail, renderAuditTrail } from "./report/audit.ts";
import { buildDiagnostics, renderDiagnostics } from "./report/diagnostics.ts";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { analyse } from "./analyse.ts";
import type { Budget } from "./budget.ts";
import { discover } from "./discover.ts";
import type { Driver } from "./drivers/driver.ts";
import { approvedTextOf, forgetShownInRun, manifestPolicy, runScenario, type AppAccess, type RunOptions } from "./execute/run.ts";
import { computeVerdict, erroredVerdict } from "./execute/verdict.ts";
import { contradicted, restsOnSingleObservations, sameTarget, standings } from "./report/standing.ts";
import { buildContext, type AuthorityInputs } from "./ingest/context.ts";
import { HIDDEN_PATH, safeguardDecided, Safeguards, stoppedRun } from "./execute/safeguards.ts";
import { fingerprint } from "./sources.ts";
import { plan as makePlan, setAsideUnreferenced } from "./plan.ts";
import { livePath, type LiveAttempt, type LiveLog } from "./live.ts";
import { renderRunReport } from "./report/run.ts";
import type { Assertion, Manifest, PullRequest, RunReport, Scenario, ScenarioResult, Ticket } from "./schema.ts";
import { scrubStrings, SecretVault, withheldScrubber } from "./secrets.ts";
import { accessSecrets } from "./target-access.ts";

export type PipelineOptions = {
  ticket: Ticket;
  pullRequest: PullRequest;
  manifest: Manifest;
  manifestFile: string;
  /** Where requirements may come from, as established by the caller. */
  authority: AuthorityInputs;
  authorityNotices?: string[];
  driver: Driver;
  budget: Budget;
  outDir: string;
  maxScenarios: number;
  concurrency: number;
  /** Skip the check that the environment runs the pull request's head commit. */
  allowShaMismatch?: boolean;
  /** What the caller established about the running application, and how to get one per scenario. */
  app?: AppAccess;
  /** Re-run scenarios that ended without a trustworthy verdict on the escalation model. */
  escalation?: boolean;
  /**
   * How open questions about the requirements are handled. "ask" (the default): a scenario whose outcome depends on
   * one is blocked until someone answers it. "assume": for a run nobody attends, each question is given a stated
   * working assumption, scenarios go on under it, and only a question that needs the requirement owner blocks
   * anything. Either way an expected value comes from the approved requirements alone, never from the application.
   */
  questions?: "ask" | "assume";
  /** Where the run reports what it does as it does it (`live.ts`). Watching only: nothing in the run depends on it. */
  live?: LiveLog;
};

/**
 * Why a scenario's first run does not settle it, or undefined if it does.
 *
 *   - no comparison was completed (unverified), or the executor reported an
 *     obstacle after it had started working (blocked)
 *   - it failed, and the repeat without a model did not reproduce the failure
 *
 *   - it failed and repeats, but every failed comparison is one reading from
 *     the page through one locator. The repeat replays that same locator, so
 *     it shows the reading is stable and nothing about whether the locator
 *     was right. A second attempt has to find the value its own way.
 *
 * A failure that repeats and is backed by the application's own API response,
 * or by a second comparison of the same requirement through another target,
 * is evidence and stays a failure. A scenario that never started (the
 * application did not come up, the commit could not be established) is not a
 * matter of model ability either, and nor is one left unverified only because
 * its checks of a list's direction are recorded as observations: no attempt
 * can verify those. Unverified or blocked for any other reason beside such an
 * observation, it escalates as before.
 */
export function needsEscalation(result: ScenarioResult, confirmation: string | undefined, assertions?: Assertion[]): string | undefined {
  if (result.verdict === "failed") {
    if (confirmation !== "reproduced") return `its failure was not reproduced by the repeat without a model (${confirmation ?? "no repeat"})`;
    return assertions && restsOnSingleObservations(assertions, result)
      ? "its failure repeats but rests on a single page observation that nothing else confirms"
      : undefined;
  }
  // Stopped by the application itself: a stronger model would meet the same error.
  if (result.verdict === "errored") return undefined;
  // Stopped by a safeguard (the website refused the run, paying would have been for real, a write limit was reached),
  // or couldn't test because one of the page's own requests was refused: a stronger model would meet the same rule.
  if (safeguardDecided(result)) return undefined;
  if (result.verdict === "passed" || result.steps.length === 0) return undefined;
  // Stopped for lack of budget: a stronger model would only spend more.
  if (/budget exhausted|limit (of|would)/i.test(result.reason)) return undefined;
  // Left without a verdict only by checks of a list's direction, recorded as observations: no run, on any model, verifies those.
  if (result.verdict === "unverified" && assertions && unverifiedOnlyByObservations(assertions, result)) return undefined;
  return result.verdict === "unverified" ? "it ended without completing its comparisons" : "the executor could not get through it";
}

/**
 * Whether the only assertions of a scenario without a result are checks of a list's direction whose values were
 * recorded as an observation (`SEQUENCE_OBSERVED`): every other assertion was compared. Such a scenario is unverified
 * because the list itself did not let its reading meet every safeguard (an item hidden, a decimal mark only the
 * page's language settled), not for want of a better attempt. One assertion that was refused, or never reached, makes
 * it false; so does an observation held back because its target named a value it read, which another attempt could
 * find otherwise.
 */
function unverifiedOnlyByObservations(assertions: Assertion[], result: ScenarioResult): boolean {
  const compared = new Set(result.assertionResults.map((r) => r.assertionId));
  const observed = new Set(
    (result.sequenceObservations ?? []).filter((o) => !(o.unmet ?? []).some((u) => u.safeguard === "not-circular")).map((o) => o.assertionId),
  );
  const open = assertions.filter((a) => !compared.has(a.id));
  return open.length > 0 && open.every((a) => observed.has(a.id));
}

/**
 * Whether a retest runs a scenario again with the model after replaying its recording: when the replay ended
 * unverified or blocked, the recording may no longer fit the application. Not when the replay is unverified only
 * because its checks of a list's direction were recorded as observations: no model verifies those, so the replay's
 * result stands. Blocked, or unverified for any other reason beside such an observation, it is run again as before.
 */
export function replayNeedsModel(replayed: ScenarioResult, assertions: Assertion[]): boolean {
  if (replayed.verdict === "blocked") return true;
  return replayed.verdict === "unverified" && !unverifiedOnlyByObservations(assertions, replayed);
}

/**
 * Whether an escalated run replaces the first result.
 *
 * Escalation may change how a scenario is carried out, never what it checks. A pass replaces the first result only if
 * it is corroborated: its own repeat without a model came to a pass again (`confirmation` "reproduced"), and every
 * comparison it rests on is one the plan fixed, against the expected value the plan fixed (`keepsPlan`). A pass that
 * does not repeat, or that rests on anything else, settles nothing: the first result stands, or stays unverified.
 *
 * Nor does an escalated run settle anything where it compared an assertion through another element than the first run
 * did and came to the other outcome (one mismatch, one match, either way round, whatever stands behind either): two
 * readings disagree, and neither settles it. And a pass replaces the first result only where every comparison the two runs both made was made
 * through the same element: a pass read somewhere else than the first run read says nothing about what the first run
 * saw there. Its repeat replays its own locator, so repeating does not answer that.
 *
 * A failure has to carry more than its own repetition. Replaying it repeats
 * the same target at the same moment, so a wrong target, or a right one read
 * too late, repeats as faithfully as a defect does. An escalated failure
 * therefore replaces the first result only if it repeats AND at least one of
 * its mismatches is backed by something other than a single page reading:
 * the application's own API response, a second failed comparison of the same
 * requirement through another target, or the first attempt having failed the
 * same assertion through a different target.
 *
 * Otherwise the first result stands as it was, inconclusive if it was
 * inconclusive, and the escalated attempt stays on record as not kept. A real
 * defect seen only once, through one page reading, is then left without a
 * verdict; a person can read the attempt and decide.
 */
export function escalatedRunSettles(assertions: Assertion[], first: ScenarioResult, second: ScenarioResult, confirmation: string | undefined): boolean {
  if (readOtherwiseElsewhere(first, second)) return false;
  if (second.verdict === "passed") return confirmation === "reproduced" && keepsPlan(assertions, second) && readsWhereFirstRead(first, second);
  if (second.verdict !== "failed" || confirmation !== "reproduced") return false;
  return [...standings(assertions, second, first).values()].some((standing) => standing !== "single");
}

/** Whether the two runs compared an assertion through different targets and one matched where the other did not. */
function readOtherwiseElsewhere(first: ScenarioResult, second: ScenarioResult): boolean {
  return second.assertionResults.some((theirs) => first.assertionResults.some((mine) => mine.assertionId === theirs.assertionId && mine.pass !== theirs.pass && !sameTarget(mine.target, theirs.target)));
}

/**
 * Whether every comparison the escalated run made of an assertion that the first run also compared was made through
 * the same target: the same element read. An assertion the first run never compared is free to be read anywhere.
 */
function readsWhereFirstRead(first: ScenarioResult, second: ScenarioResult): boolean {
  return second.assertionResults.every((theirs) => first.assertionResults.filter((mine) => mine.assertionId === theirs.assertionId).every((mine) => sameTarget(mine.target, theirs.target)));
}

/**
 * Whether every comparison of a result is one the plan fixed, made against the expected value the plan fixed, and
 * every assertion the plan fixed has a comparison. The engine already compares only the plan's own assertions; this
 * holds that true of a result before it may replace another, so that no comparison of something else, weaker or not,
 * can stand in for what the requirement asks.
 */
export function keepsPlan(assertions: Assertion[], result: ScenarioResult): boolean {
  const planned = new Map(assertions.map((a) => [a.id, a]));
  const compared = new Set(result.assertionResults.map((r) => r.assertionId));
  if ([...planned.keys()].some((id) => !compared.has(id))) return false;
  return result.assertionResults.every((r) => {
    const assertion = planned.get(r.assertionId);
    if (!assertion) return false;
    const expected = r.evidence?.expected;
    if (!expected) return true;
    if (expected.kind !== assertion.kind) return false;
    const fixed = assertion.expected;
    if (!fixed) return expected.literal === undefined && expected.formula === undefined;
    return "literal" in fixed ? expected.literal === fixed.literal : expected.formula === fixed.formula;
  });
}

/**
 * What becomes of a failed first result when a second attempt settled nothing
 * but disagreed with it: comparisons the two attempts located differently and
 * read differently (one mismatch, one match) are taken out, and the verdict
 * is computed again from the rest. Undefined if there is no such comparison.
 */
export function setAsideDisagreements(assertions: Assertion[], first: ScenarioResult, second: ScenarioResult): ScenarioResult | undefined {
  const disagreed = first.verdict === "failed" ? contradicted(assertions, first, second) : [];
  if (disagreed.length === 0) return undefined;
  const ids = new Set(disagreed.map((d) => d.mine.assertionId));
  const remaining = first.assertionResults.filter((r) => !ids.has(r.assertionId));
  const recomputed = computeVerdict(assertions, remaining, {
    kind: "stopped",
    reason: `Two attempts located ${[...ids].join(", ")} differently and disagreed (one mismatch, one match), so the comparison${ids.size === 1 ? " was" : "s were"} set aside as a locator disagreement, not counted as a defect.`,
  });
  return {
    ...first,
    verdict: recomputed.verdict,
    reason: recomputed.reason,
    assertionResults: remaining,
    setAside: disagreed.map((d) => ({
      assertionId: d.mine.assertionId,
      expected: d.mine.expected,
      actual: d.mine.actual,
      target: d.mine.target,
      otherActual: d.theirs.actual,
      otherTarget: d.theirs.target,
    })),
  };
}

/** Runs `worker` over `items`, at most `limit` at a time, keeping their positions. */
async function pool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await worker(items[index]!);
      }
    }),
  );
  return results;
}

/** Fingerprint of a ticket's text alone. Kept for runs made before sources had trust levels. */
export const ticketHash = (ticket: Ticket) =>
  createHash("sha256")
    .update(JSON.stringify([ticket.summary, ticket.description, ticket.comments.map((c) => c.body)]))
    .digest("hex");

/** A scenario that was planned but never started, recorded as such. */
function notExecuted(scenario: Scenario, manifest: Manifest, reason: string): ScenarioResult {
  return {
    scenarioId: scenario.id,
    title: scenario.title,
    mode: "agent",
    verdict: "unverified",
    reason: `Not executed: ${reason}`,
    environment: { baseUrl: manifest.baseUrl },
    assertionResults: [],
    observations: {},
    steps: [],
    evidence: { dir: "" },
    startedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

function stageTimer(budget: Budget, timings: RunReport["timings"], live?: LiveLog) {
  return async <T>(stage: string, work: () => Promise<T>): Promise<T> => {
    budget.enter(stage);
    const start = Date.now();
    live?.emit({ kind: "stage", stage, state: "started" });
    let failed = false;
    try {
      return await work();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      timings.push({ stage, seconds: Math.round((Date.now() - start) / 100) / 10 });
      console.log(`[${stage}] ${timings.at(-1)!.seconds}s`);
      live?.emit({ kind: "stage", stage, state: "ended", seconds: timings.at(-1)!.seconds, ...(failed ? { failed: true } : {}) });
    }
  };
}

/**
 * Takes a run's withheld values (its access secret) out of every text of what it holds, in all their forms. With
 * none, gives the value back as it is.
 */
export function withheldOf(app: AppAccess | undefined): <T>(value: T) => T {
  const values = accessSecrets(app?.access).map(([, value]) => value);
  if (values.length === 0) return (value) => value;
  const scrub = withheldScrubber(values);
  return (value) => scrubStrings(value, scrub);
}

/**
 * The start path as the run records it: its path alone, decoded, with the run's withheld values taken out, as the
 * record of any page's path is made (`SessionGuard.pathOf`), so that a value written into it in any of its encodings
 * is not echoed. One that cannot be decoded is not shown (`HIDDEN_PATH`).
 */
function startShown(startPath: string, app: AppAccess | undefined): string | undefined {
  const path = livePath(startPath);
  if (path === undefined) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return HIDDEN_PATH;
  }
  const vault = new SecretVault();
  for (const [name, value] of accessSecrets(app?.access)) vault.withhold(`access.${name}`, value);
  const shown = vault.scrub(decoded);
  return shown.length > 200 ? `${shown.slice(0, 200)}…` : shown;
}

async function writeRun(outDir: string, written: RunReport, withheld: <T>(value: T) => T): Promise<RunReport> {
  // Every file below is made from this report, scrubbed once here of what the run withholds.
  const report = withheld(written);
  await writeFile(path.join(outDir, "run.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join(outDir, "report.md"), renderRunReport(report));
  // The audit trail: source -> requirement -> assertion -> evidence.
  const trail = buildAuditTrail(report);
  await writeFile(path.join(outDir, "audit.json"), JSON.stringify(trail, null, 2));
  await writeFile(path.join(outDir, "audit.md"), renderAuditTrail(trail));
  // What did not pass, in a redacted form that is safe to show outside the artifact.
  const diagnostics = buildDiagnostics(report);
  await writeFile(path.join(outDir, "diagnostics.json"), JSON.stringify(diagnostics, null, 2));
  await writeFile(path.join(outDir, "diagnostics.md"), renderDiagnostics(diagnostics));
  return report;
}

/**
 * Ticket and pull request in, executed and evidenced test results out.
 * Each stage's output is written to disk as it completes. A run that hits
 * its budget or loses the model still ends with a report that says so.
 */
export async function runPipeline(options: PipelineOptions): Promise<RunReport> {
  const { manifest, driver, budget, outDir } = options;
  await mkdir(outDir, { recursive: true });
  // The run's access secret is withheld from every file it writes and from its live log, whichever stage gave it.
  const withheld = withheldOf(options.app);
  const save = (name: string, data: unknown) => writeFile(path.join(outDir, name), JSON.stringify(withheld(data), null, 2));
  const timings: RunReport["timings"] = [];
  const live = options.live;
  live?.withhold(accessSecrets(options.app?.access).map(([, value]) => value));
  const timed = stageTimer(budget, timings, live);
  // One set of safeguards for every browser the run opens, discovery's included (`safeguards.ts`).
  const safeguards = Safeguards.of(manifest);
  const expectedSha = options.allowShaMismatch ? undefined : options.pullRequest.headSha;
  const assume = options.questions === "assume";
  // Every scenario the run carries out, first attempts and repeats alike, is held to what the manifest says its
  // browser may do: the writes it may send, whether its page stays on the application, what it may load from elsewhere.
  // Values entered hidden in any scenario of the run: hidden in every later one, and not shown in the run's report.
  const hidden: string[] = [];
  const carryOut = (scenario: Scenario, dir: string, mode: RunOptions["mode"], attempt: LiveAttempt) =>
    runScenario({ scenario, manifest, expectedSha, app: options.app, outDir: dir, mode, hidden, approvedText: approvedTextOf(report.analysis, scenario), ...manifestPolicy(manifest), guard: safeguards && { safeguards, attempt }, ...(live ? { live: { log: live, attempt } } : {}) });

  const report: RunReport = {
    ticketKey: options.ticket.key,
    pullRequest: {
      repo: options.pullRequest.repo,
      number: options.pullRequest.number,
      headSha: options.pullRequest.headSha,
      title: options.pullRequest.title,
    },
    environment: {
      baseUrl: manifest.baseUrl,
      // Its path alone, as the run records any path: a query can carry what the address was given with.
      ...(manifest.startPath === undefined ? {} : { startPath: startShown(manifest.startPath, options.app) }),
      commitEstablished: manifest.version ? undefined : options.app?.commitEstablished,
      instances: options.app?.instance ? "per-scenario" : "shared",
    },
    driver: driver.label,
    executionMode: driver.live ? "autonomous" : "recorded",
    questions: options.questions ?? "ask",
    browserPolicy: manifestPolicy(manifest),
    ...(safeguards ? { safeguards: safeguards.record } : {}),
    context: { docs: [], changedFiles: [], omitted: [] },
    analysis: { featureSummary: "", requirements: [], ambiguities: [], risks: [] },
    analysisNotes: [],
    plan: { scenarios: [], notes: [], clarifications: [] },
    results: [],
    confirmations: {},
    timings,
    startedAt: new Date().toISOString(),
    ticketHash: ticketHash(options.ticket),
  };
  const finish = async (stopped?: string) => {
    // A value one scenario showed and a later one entered hidden is hidden in the whole report, and in each
    // scenario's own result.json.
    // The replays that confirm a failure, and the escalated runs, are not all held: their files are rewritten too.
    const ran = [...report.results, ...(report.escalations ?? []).flatMap((e) => (e.other ? [e.other] : []))];
    const replays = report.results.flatMap((r) => [
      path.join(outDir, "confirmations", r.scenarioId),
      path.join(outDir, "escalations", r.scenarioId),
      path.join(outDir, "escalations", `${r.scenarioId}-repeat`),
    ]);
    await forgetShownInRun(ran, ran.map((r) => r.evidence?.dir), hidden, replays);
    const written = await writeRun(outDir, { ...report, stopped, usage: budget.summary() }, withheld);
    live?.emit({ kind: "ended", ...(stopped === undefined ? {} : { stopped }) });
    return written;
  };

  let runnable: Scenario[];
  try {
    const context = await timed("ingest", () =>
      buildContext(options.ticket, options.pullRequest, manifest, options.manifestFile, options.authority),
    );
    await save("context.json", context);
    report.context = {
      docs: context.docs.map((d) => d.path),
      changedFiles: context.pullRequest.files.map((f) => f.path),
      omitted: context.omitted,
      sources: context.sources.map((s) => ({ id: s.id, kind: s.kind, trust: s.trust, origin: s.origin, basis: s.basis, sha256: s.sha256, identity: s.identity })),
      owners: options.authority.authority.requirementOwners,
      docChanges: context.docChanges,
      approvals: context.approvals,
      authorityNotices: [...(options.authorityNotices ?? []), ...context.authorityNotices],
      protectedRevision: context.protectedRevision,
    };
    // Changes whenever an authoritative source changes, and only then.
    report.ticketHash = fingerprint(context.sources);

    // What discovery read is the model's input to analysis and planning: an application can show what it was sent.
    // For every run, held to a scope or not, the criteria are read before any page is loaded, and lead discovery to the
    // pages they bear on (`crawl`): the ticket's own words, as the requirements come from it, and nothing a model wrote.
    // Criteria with no words to go by leave discovery mapping as it did before it read them.
    const criteria = [context.ticket.summary, context.ticket.description].join("\n");
    const appMap = withheld(await timed("discover", () => discover(manifest, driver, path.join(outDir, "discovery"), live, safeguards, options.app?.access, criteria)));
    await save("appmap.json", appMap);
    // The website refused the run, or challenged it, while it was being mapped: nothing more is asked of it or of a model.
    if (safeguards?.stop) return finish(stoppedRun(safeguards.stop));

    const analysed = await timed("analyse", () => analyse(context, appMap, manifest, driver, { assume }));
    report.analysis = analysed.analysis;
    report.analysisNotes = analysed.notes;
    await save("analysis.json", analysed);
    const questions = report.analysis.ambiguities;
    live?.emit({
      kind: "analysis",
      requirements: report.analysis.requirements.length,
      questions: questions.length,
      assumed: questions.filter((q) => !q.needsAnswer && q.assumption !== undefined).length,
      waiting: questions.filter((q) => q.needsAnswer || q.assumption === undefined).length,
    });

    report.plan = await timed("plan", () =>
      makePlan(context, report.analysis, appMap, manifest, driver, options.maxScenarios, { assume }),
    );
    // A question no planned scenario depends on changes no expected value and no verdict: it is set aside, on
    // record, and not put to the requirement owner as needing an answer. The live log says how many, with the plan.
    const aside = setAsideUnreferenced(report.analysis, report.plan);
    report.analysis = aside.analysis;
    report.analysisNotes = [...report.analysisNotes, ...aside.notes];
    await save("plan.json", report.plan);
    live?.emit({
      kind: "plan",
      scenarios: report.plan.scenarios.map((s) => ({
        id: s.scenario.id,
        title: s.scenario.title,
        status: s.status,
        ...(s.status === "blocked" && s.blockedReason !== "" ? { why: s.blockedReason } : {}),
        checks: s.scenario.assertions.length,
      })),
      ...(report.analysis.setAsideQuestions?.length ? { questionsSetAside: report.analysis.setAsideQuestions.length } : {}),
    });
    runnable = report.plan.scenarios.filter((s) => s.status === "runnable").map((s) => s.scenario);
  } catch (error) {
    // Nothing was executed, so there is nothing to pass or fail: say why.
    return finish(`Stopped before execution: ${(error as Error).message.split("\n")[0]}`);
  }

  report.results = await timed("execute", () =>
    pool(runnable, options.concurrency, async (scenario) => {
      const over = budget.exceeded();
      if (over) return notExecuted(scenario, manifest, `the run's ${over}.`);
      if (safeguards?.stop) return notExecuted(scenario, manifest, stoppedRun(safeguards.stop));
      return carryOut(scenario, path.join(outDir, "scenarios", scenario.id), { kind: "agent", driver }, "first");
    }),
  );
  report.environment.deployedSha = report.results.find((r) => r.environment.deployedSha)?.environment.deployedSha;

  // Replaying a failure shows whether it repeats: the same steps, the same
  // locators. It does not show that the locators were right, so it is reported
  // as repeatability and never as confirmation of a defect.
  await timed("confirm", async () => {
    // A website that refused the run is not asked again.
    if (safeguards?.stop) return;
    for (const result of report.results.filter((r) => r.verdict === "failed")) {
      const scenario = runnable.find((s) => s.id === result.scenarioId)!;
      const replay = await carryOut(scenario, path.join(outDir, "confirmations", scenario.id), { kind: "replay", steps: result.steps }, "repeat");
      report.confirmations[scenario.id] =
        replay.verdict === "failed" ? "reproduced" : replay.verdict === "passed" ? "not reproduced" : "replay diverged";
    }
    // A scenario that got no verdict and met an error answer of the
    // application is repeated the same way. If the same steps meet the same
    // error, the application stopped the scenario: that is a finding, not a
    // gap of the test. Seen once only, it stays on record and changes nothing. Not where one of the page's own requests
    // was refused for the run's scope: the error may be the refusal's doing, not the application's.
    for (const result of report.results.filter((r) => (r.verdict === "blocked" || r.verdict === "unverified") && r.applicationErrors?.length && !r.safeguards?.stop && !r.safeguards?.pageRefused)) {
      const scenario = runnable.find((s) => s.id === result.scenarioId)!;
      const replay = await carryOut(scenario, path.join(outDir, "confirmations", scenario.id), { kind: "replay", steps: result.steps }, "repeat");
      const errored = erroredVerdict(result, replay);
      if (errored) {
        result.verdict = errored.verdict;
        result.reason = errored.reason;
        report.confirmations[scenario.id] = "reproduced";
      }
    }
  });

  // Uncertainty is given one more attempt on a stronger model, within the
  // budget. Whatever comes back is judged by the same code as any other run:
  // an escalated run can end passed or failed only through its own recorded
  // comparisons, and if it settles nothing the first result stands as it was.
  if (options.escalation && driver.live && !safeguards?.stop) {
    await timed("escalate", async () => {
      report.escalations = [];
      for (const first of [...report.results]) {
        const scenario = runnable.find((s) => s.id === first.scenarioId)!;
        const why = needsEscalation(first, report.confirmations[first.scenarioId], scenario.assertions);
        if (!why) continue;
        if (budget.exceeded()) break;
        let second = await carryOut(scenario, path.join(outDir, "escalations", scenario.id), { kind: "agent", driver, stage: "escalate" }, "escalation");
        // A pass, like a failure, is repeated without a model before it may replace the first result: the same steps
        // have to come to the same verdict again.
        let confirmation: RunReport["confirmations"][string] | undefined;
        if (second.verdict === "failed" || second.verdict === "passed") {
          const replay = await carryOut(scenario, path.join(outDir, "escalations", `${scenario.id}-repeat`), { kind: "replay", steps: second.steps }, "repeat");
          confirmation =
            replay.verdict === second.verdict ? "reproduced" : replay.verdict === "failed" || replay.verdict === "passed" ? "not reproduced" : "replay diverged";
        }
        const conclusive = escalatedRunSettles(scenario.assertions, first, second, confirmation);
        // Whichever run is not kept stays on record whole: why it ended as it did, its steps and its comparisons.
        report.escalations.push({
          scenarioId: scenario.id,
          why,
          before: first.verdict,
          after: second.verdict,
          kept: conclusive ? "escalated run" : "first run",
          ...(confirmation ? { repeat: confirmation } : {}),
          other: conclusive ? first : second,
        });
        if (!conclusive) {
          // The first result stands. But where the second attempt pointed at a
          // different element for the same fixed expectation and found it
          // matching, two locators disagree and neither reading settles the
          // comparison. It is set aside, on record, and the verdict is computed
          // again from what is left: never a pass, and still a failure if any
          // other comparison failed.
          const settled = setAsideDisagreements(scenario.assertions, first, second);
          if (settled) {
            report.results[report.results.indexOf(first)] = settled;
            if (settled.verdict !== "failed") delete report.confirmations[scenario.id];
          }
          continue;
        }
        second = { ...second, reason: `${second.reason} (re-run on the escalation model: ${why})` };
        report.results[report.results.indexOf(first)] = second;
        // The confirmations record repeats of failures; a kept pass has none.
        if (second.verdict === "failed" && confirmation) report.confirmations[scenario.id] = confirmation;
        else delete report.confirmations[scenario.id];
      }
    });
  }

  // Each mismatch is labelled with what stands behind it: the application's
  // own API response, a second comparison through another target, a second
  // attempt that found its own way to the value, or one page reading alone.
  for (const result of report.results.filter((r) => r.verdict === "failed")) {
    const assertions = runnable.find((s) => s.id === result.scenarioId)?.assertions ?? [];
    const other = report.escalations?.find((e) => e.scenarioId === result.scenarioId)?.other;
    const standing = standings(assertions, result, other);
    result.assertionResults = result.assertionResults.map((r) => (standing.has(r.assertionId) ? { ...r, standing: standing.get(r.assertionId) } : r));
  }

  const over = budget.exceeded();
  if (safeguards?.stop) return finish(stoppedRun(safeguards.stop));
  return finish(over ? `The run's ${over}; scenarios not started by then are listed as unverified.` : undefined);
}

/**
 * Re-runs a previous run's executed scenarios against the current build:
 * first by replaying the recorded steps, and with the model only where the
 * recording no longer fits the application (see `replayNeedsModel`). Produces
 * a run report of the same shape, carrying over the earlier analysis and plan.
 */
export async function retestRun(options: {
  previous: RunReport;
  pullRequest: PullRequest;
  manifest: Manifest;
  driver: Driver;
  budget: Budget;
  outDir: string;
  concurrency: number;
  allowShaMismatch?: boolean;
  app?: AppAccess;
}): Promise<RunReport> {
  const { previous, manifest, driver, budget, outDir } = options;
  await mkdir(outDir, { recursive: true });
  const timings: RunReport["timings"] = [];
  const timed = stageTimer(budget, timings);
  // Held to the same safeguards as a run: one pace, one count of refusals, one record of what it created.
  const safeguards = Safeguards.of(manifest);
  const expectedSha = options.allowShaMismatch ? undefined : options.pullRequest.headSha;
  const rows: NonNullable<RunReport["retestOf"]>["rows"] = [];
  // As in a run: a value entered hidden in one scenario is hidden in every other, and in the report.
  const hidden: string[] = [];

  const results = await timed("retest", () =>
    pool(previous.results, options.concurrency, async (before) => {
      const scenario = previous.plan.scenarios.find((s) => s.scenario.id === before.scenarioId)!.scenario;
      // A retest is held to the manifest's policy as the run it repeats was.
      const base = { scenario, manifest, expectedSha, app: options.app, hidden, approvedText: approvedTextOf(previous.analysis, scenario), ...manifestPolicy(manifest) };
      let how: "replay" | "model" = "replay";
      let after =
        safeguards?.stop
          ? notExecuted(scenario, manifest, stoppedRun(safeguards.stop))
          : before.steps.length > 0
          ? await runScenario({
              ...base,
              outDir: path.join(outDir, "scenarios", scenario.id),
              mode: { kind: "replay", steps: before.steps },
              guard: safeguards && { safeguards, attempt: "repeat" },
            })
          : notExecuted(scenario, manifest, "the earlier run recorded no steps for it.");
      // A scenario a safeguard stopped, or decided (`safeguardDecided`), is not given to the model: it would meet the
      // same rule.
      if (replayNeedsModel(after, scenario.assertions) && !safeguardDecided(after) && !safeguards?.stop) {
        const over = budget.exceeded();
        if (over) {
          after = notExecuted(scenario, manifest, `its recording no longer fits, and the run's ${over}.`);
        } else {
          how = "model";
          after = await runScenario({
            ...base,
            outDir: path.join(outDir, "scenarios", scenario.id),
            mode: { kind: "agent", driver },
            guard: safeguards && { safeguards, attempt: "first" },
          });
        }
      }
      rows.push({ scenarioId: scenario.id, before: before.verdict, after: after.verdict, how });
      return after;
    }),
  );
  rows.sort((a, b) => a.scenarioId.localeCompare(b.scenarioId, undefined, { numeric: true }));
  await forgetShownInRun(results, results.map((r) => r.evidence?.dir), hidden);

  const over = budget.exceeded();
  return writeRun(outDir, {
    ...previous,
    pullRequest: {
      repo: options.pullRequest.repo,
      number: options.pullRequest.number,
      headSha: options.pullRequest.headSha,
      title: options.pullRequest.title,
    },
    environment: { baseUrl: manifest.baseUrl, deployedSha: results.find((r) => r.environment.deployedSha)?.environment.deployedSha },
    driver: driver.label,
    executionMode: driver.live ? "replay" : "recorded",
    // This retest's own, not the earlier run's.
    browserPolicy: manifestPolicy(manifest),
    results,
    confirmations: {},
    timings,
    startedAt: new Date().toISOString(),
    usage: budget.summary(),
    stopped: safeguards?.stop ? stoppedRun(safeguards.stop) : over ? `The run's ${over}.` : undefined,
    retestOf: { headSha: previous.pullRequest.headSha, rows },
    safeguards: safeguards?.record,
  }, withheldOf(options.app));
}
