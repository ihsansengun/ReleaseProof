import { applicationErrorLines } from "./errors.ts";
import { exampleLines } from "./examples.ts";
import { selectionLines } from "./selection.ts";
import { STANDING_TEXT } from "./standing.ts";
import type { RunReport } from "../schema.ts";
import { authorityLines } from "./authority.ts";
import { assess, headline, READINESS_LABEL } from "./readiness.ts";

const cell = (value: unknown) => String(value).replace(/\|/g, "\\|").replace(/\s+/g, " ");

/** Which documented requirements were actually compared against the application. */
export function coverage(run: RunReport) {
  const assessment = assess(run);
  const documented = run.analysis.requirements.filter((r) => r.kind === "documented");
  return { documented, covered: assessment.counts.verified + assessment.counts.failed, assessment };
}

export const MODES = {
  autonomous: "autonomous (a live model analysed, planned and executed this run)",
  replay: "replay (scenarios from an earlier autonomous run, re-run on this commit)",
  recorded: "recorded (no live model; an earlier run's decisions were replayed)",
} as const;

/** The QA report for one ticket and pull request. */
export function renderRunReport(run: RunReport): string {
  const { documented, assessment } = coverage(run);
  const count = (verdict: string) => run.results.filter((r) => r.verdict === verdict).length;
  const blocked = run.plan.scenarios.filter((s) => s.status === "blocked");
  const lines: string[] = [];

  lines.push(
    `# QA report: ${run.ticketKey} — pull request #${run.pullRequest.number}`,
    "",
    `**${run.pullRequest.title}** · ${run.pullRequest.repo} @ \`${run.pullRequest.headSha.slice(0, 10)}\``,
    "",
    `## Release readiness: ${READINESS_LABEL[assessment.readiness]}`,
    "",
    headline(assessment),
    "",
    ...(assessment.reasons.length > 0 ? ["Why it is not \"ready\":", "", ...assessment.reasons.map((r) => `- ${r}`), ""] : []),
    "## Execution results",
    "",
    `- Scenarios executed: ${run.results.length} — ${count("passed")} passed, ${count("failed")} failed, ${count("errored")} stopped by an application error, ${count("blocked")} blocked during execution, ${count("unverified")} unverified`,
    `- Scenarios planned but not run: ${blocked.length} (waiting on a decision or a missing capability)`,
    ...(assessment.deferred > 0 ? [`- Scenarios planned and not run because of the scenario limit: ${assessment.deferred}`] : []),
    `- Documented requirements: ${assessment.counts.verified} verified, ${assessment.counts.failed} failed, ${assessment.counts.errored} stopped by an application error, ${assessment.counts.blocked} blocked, ${assessment.counts.unverified} unverified, ${assessment.counts.exercised} exercised only, ${assessment.counts.deferred} not run (limit), ${assessment.counts["not planned"]} not planned (of ${documented.length})`,
    `- Clarification requests: ${run.analysis.ambiguities.length + run.plan.clarifications.length}`,
    `- Environment: ${run.environment.baseUrl}${run.environment.startPath === undefined ? "" : `, started at ${run.environment.startPath}`}, commit \`${run.environment.deployedSha ?? "not reported by the application"}\`${!run.environment.deployedSha && run.environment.commitEstablished ? `; established otherwise: ${run.environment.commitEstablished}` : ""}`,
    ...(run.environment.instances === "per-scenario" ? ["- Every scenario, and every repeat of one, ran against its own freshly started application."] : []),
    ...(run.browserPolicy ? [`- The browser was held to: ${policyWords(run.browserPolicy)}`] : []),
    ...(run.safeguards ? [`- Safeguards: ${safeguardWords(run.safeguards)}`] : []),
    `- Execution mode: ${MODES[run.executionMode ?? "recorded"]}`,
    `- Model work done by: ${run.driver}`,
  );
  if (run.usage?.apiErrors?.length) {
    lines.push(`- Model API errors after retries: ${run.usage.apiErrors.map((e) => `${e.stage}: ${e.error}`).join("; ")}`);
  }
  if (run.usage) {
    const t = run.usage.total;
    lines.push(
      `- Model usage: ${t.calls} calls, ${t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens} input and ${t.outputTokens} output tokens, about $${run.usage.estimatedUsd.toFixed(2)} (limit $${run.usage.limits.maxUsd}); ${run.usage.minutes} of ${run.usage.limits.maxMinutes} minutes`,
    );
  }
  if (run.retestOf) {
    lines.push(`- This run re-ran the scenarios planned for commit \`${run.retestOf.headSha.slice(0, 10)}\`; it did not plan afresh`);
  }
  if (run.stopped) lines.push(`- **Ended early:** ${run.stopped}`);
  lines.push("");

  const created = run.safeguards?.created;
  if (created && created.accounts.length + created.submissions.length + created.writes.length > 0) {
    lines.push("## What the run created on the website", "", "| Scenario | Attempt | Step | What | Where |", "|---|---|---|---|---|");
    for (const a of created.accounts) lines.push(`| ${cell(a.scenario)} | ${a.attempt} | ${a.step} | Test account ${cell(a.address)} | |`);
    for (const s of created.submissions) {
      const sent = s.requests.map((r) => `${r.method} ${r.path ?? "(another address)"}${r.status === undefined ? "" : ` ${r.status}`}`).join(", ");
      lines.push(`| ${cell(s.scenario)} | ${s.attempt} | ${s.step} | Submission by ${s.tool}: ${cell(sent || "nothing sent")} | ${cell(s.page ?? "")} |`);
    }
    // Every other write that reached the application: one an action of the run made the page send, counted against the
    // same limit, or one the page sent by itself, recorded and not counted.
    for (const w of created.writes) {
      const sent = `${w.method} ${w.path ?? "(another address)"}${w.status === undefined ? "" : ` ${w.status}`}`;
      const what = w.sentBy === undefined ? `Other write after ${w.tool} (not a submission)` : "Write the page sent by itself (not counted)";
      lines.push(`| ${cell(w.scenario)} | ${w.attempt} | ${w.step} | ${what}: ${cell(sent)} | |`);
    }
    lines.push("");
  }

  // What pages sent by themselves, outside the run's actions: reads of other websites let through, and writes the
  // run's scope refused, after which a comparison that did not match is not counted as a failure.
  const byPage = run.results.filter((r) => (r.safeguards?.pageRequests?.length ?? 0) > 0);
  if (byPage.length > 0) {
    lines.push(
      "## What pages sent by themselves",
      "",
      "Requests a page sent outside the run's actions, as it loaded, as it settled or later. Its reads of other websites were let through. Its writes that the run's scope does not allow were refused; after one, a comparison that did not match is couldn't test, never a failure.",
      "",
      "| Scenario | Attempt | Reads of other websites let through | Writes refused |",
      "|---|---|---|---|",
    );
    for (const r of byPage) {
      const requests = r.safeguards?.pageRequests ?? [];
      const through = requests.filter((p) => p.outcome === "let through").length;
      const more = r.safeguards?.pageRequestsNotKept ? ` (and ${r.safeguards.pageRequestsNotKept} more requests not listed)` : "";
      const refused = requests.filter((p) => p.outcome !== "let through");
      const listed = refused.slice(0, 10).map((p) => `${p.method} ${p.address}`).join(", ");
      const attempts = [...new Set(requests.map((p) => p.attempt))].join(", ");
      lines.push(`| ${cell(r.scenarioId)} | ${attempts} | ${through}${more} | ${refused.length === 0 ? "none" : cell(`${listed}${refused.length > 10 ? `, and ${refused.length - 10} more` : ""}`)} |`);
    }
    lines.push("");
  }

  if (run.retestOf) {
    lines.push("## Change since the previous run", "", "| Scenario | Before | Now | Re-run by |", "|---|---|---|---|");
    for (const row of run.retestOf.rows) lines.push(`| ${row.scenarioId} | ${row.before} | ${row.after} | ${row.how} |`);
    lines.push("");
  }

  const failures = run.results.filter((r) => r.verdict === "failed");
  lines.push(...selectionLines(run, (text) => String(text), "##"));
  lines.push("## Failures", "");
  if (failures.length === 0) lines.push("None.", "");
  for (const failure of failures) {
    const planned = run.plan.scenarios.find((s) => s.scenario.id === failure.scenarioId)!;
    lines.push(`### ${failure.scenarioId} ${failure.title}`, "");
    for (const outcome of failure.assertionResults.filter((a) => !a.pass)) {
      const assertion = planned.scenario.assertions.find((a) => a.id === outcome.assertionId)!;
      const source = run.analysis.requirements.find((r) => r.id === assertion.requirementId);
      lines.push(
        `- **${assertion.description}**: expected ${outcome.expected}, actual ${outcome.actual}`,
        ...(outcome.standing ? [`  - Standing: ${STANDING_TEXT[outcome.standing]}`] : []),
        `  - Requirement ${source?.id}: "${source?.quote}"`,
        `  - Evidence: [screenshot](scenarios/${failure.scenarioId}/${outcome.screenshot}), [steps](scenarios/${failure.scenarioId}/report.md)`,
      );
    }
    lines.push(`- Repeatability (the same steps and locators replayed without a model; says nothing about whether the locators were right): ${run.confirmations[failure.scenarioId] ?? "not attempted"}`, "");
  }

  lines.push(...applicationErrorLines(run, (text) => cell(String(text)), "##"));
  lines.push(...exampleLines(assessment, (text) => cell(String(text)), "##"));

  const inconclusive = run.results.filter((r) => r.verdict === "blocked" || r.verdict === "unverified");
  if (inconclusive.length > 0) {
    lines.push("## Not verified", "", "These scenarios ran or were due to run, and produced no pass or fail:", "");
    for (const r of inconclusive) lines.push(`- **${r.scenarioId}** (${r.verdict}) ${cell(r.title)}: ${cell(r.reason)}`);
    lines.push("");
  }

  lines.push(
    "## Requirement coverage",
    "",
    "| Id | Status | Requirement | Source quote | Source | Basis |",
    "|---|---|---|---|---|---|",
    ...assessment.requirements.map(
      (r) =>
        `| ${r.id} | ${r.status === "verified" ? "verified" : `**${r.status}**`} | ${cell(r.text)} | "${cell(r.quote)}" | ${cell(r.origin ?? "not recorded")} | ${cell(r.detail)} |`,
    ),
    "",
  );
  lines.push(
    ...authorityLines(
      { headSha: run.pullRequest.headSha, context: run.context, analysis: run.analysis },
      (text, max = 400) => cell(String(text ?? "")).slice(0, max),
      "###",
    ),
  );
  const inferred = run.analysis.requirements.filter((r) => r.kind === "inferred");
  if (inferred.length > 0) {
    lines.push("Inferred, not stated in any source (never used as an expected value):", "");
    for (const r of inferred) lines.push(`- ${r.id}: ${r.text}`);
    lines.push("");
  }

  lines.push("## Clarification requests", "");
  if (run.analysis.ambiguities.length + run.plan.clarifications.length === 0) lines.push("None.", "");
  for (const q of run.analysis.ambiguities) {
    lines.push(`- **${q.id}** ${q.question}`, `  - ${q.why}`);
    if (run.questions !== "assume") continue;
    lines.push(
      q.needsAnswer || !q.assumption?.trim()
        ? "  - Needs an answer from the requirement owner. No working assumption was made."
        : `  - Working assumption, not confirmed by the requirement owner: ${q.assumption.trim()}`,
    );
  }
  for (const q of run.plan.clarifications) lines.push(`- (from planning ${q.scenarioId}) ${q.question}`);
  lines.push("");

  lines.push("## Scenarios", "", "| Id | Basis | Title | Result | Detail |", "|---|---|---|---|---|");
  for (const planned of run.plan.scenarios) {
    const result = run.results.find((r) => r.scenarioId === planned.scenario.id);
    lines.push(
      result
        ? `| [${result.scenarioId}](scenarios/${result.scenarioId}/report.md) | ${planned.scenario.basis} | ${cell(result.title)} | ${result.verdict} | ${cell(result.reason)} |`
        : `| ${planned.scenario.id} | ${planned.scenario.basis} | ${cell(planned.scenario.title)} | not run | ${cell(planned.blockedReason)} |`,
    );
  }
  lines.push("");

  if (run.analysis.risks.length > 0) {
    lines.push("## Risks identified", "");
    for (const k of run.analysis.risks) {
      const probes = run.plan.scenarios.filter((s) => s.riskIds.includes(k.id)).map((s) => s.scenario.id);
      lines.push(`- **${k.id}** ${k.description} — ${probes.length ? `probed by ${probes.join(", ")}` : "not probed"}`);
    }
    lines.push("");
  }

  const notes = [...run.analysisNotes, ...run.plan.notes, ...run.context.omitted.map((o) => `Not read: ${o}`)];
  if (notes.length > 0) {
    lines.push("## Notes from automatic checks", "");
    for (const n of notes) lines.push(`- ${n}`);
    lines.push("");
  }

  lines.push(
    "## Inputs and timing",
    "",
    `- Documentation read: ${run.context.docs.join(", ") || "none"}`,
    `- Changed files: ${run.context.changedFiles.join(", ")}`,
    `- Stages: ${run.timings.map((t) => `${t.stage} ${t.seconds}s`).join(", ")}`,
    `- Tool calls in execution: ${run.results.reduce((n, r) => n + r.steps.length, 0)}`,
    "",
  );
  return lines.join("\n");
}

/** The safeguards a run was held to, in words. */
function safeguardWords(safeguards: NonNullable<RunReport["safeguards"]>): string {
  const scope = safeguards.scope === "functional" ? "functional testing" : "read-only";
  const { pacing, refusals, writes } = safeguards.limits;
  const limits =
    safeguards.scope === "functional"
      ? `, at most ${writes.accounts} test accounts and ${writes.submissions} writes the run's actions send (a form submission counts once, and so does every other write an action sets off); what pages write by themselves is recorded and not counted, and the run ends past ${safeguards.limits.pageWrites} of those`
      : "";
  return `${scope}; at most ${pacing.perSecond} actions a second with bursts of ${pacing.burst}${limits}; the run ends after ${refusals.count} refusals within ${refusals.withinMs / 1000} seconds or a bot challenge. ${safeguards.actions} actions, ${safeguards.refusals} refusals counted. The browser's user-agent ended with \`${safeguards.userAgent}\`.`;
}

/** The browser policy a run was held to, in words. */
function policyWords(policy: NonNullable<RunReport["browserPolicy"]>): string {
  const writes = policy.writes === "all" ? "every write to the application allowed" : policy.writes === "none" ? "no write to the application" : `only these writes to the application: ${policy.writes.map((w) => `\`${w}\``).join(", ")}`;
  const confine = policy.confine ? "the page confined to the application" : "the page not confined to the application";
  const assets = policy.thirdPartyAssets ? "what pages render with, and GET reads, from public https hosts elsewhere" : "no request to other origins";
  return `${writes}; ${confine}; ${assets} (\`writes\`, \`confine\` and \`thirdPartyAssets\` in the manifest).`;
}
