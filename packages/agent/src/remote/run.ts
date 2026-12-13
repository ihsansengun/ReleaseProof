/**
 * A remote run: scenarios executed against a deployed application, given only
 * a target address and criteria snapshots the control plane approved for this
 * run. No pull request, no ticket, no repository and no container.
 *
 * It starts only from a `StartableRun`, which nothing but
 * `authoriseForExecution` produces: by then the request is well formed, every
 * snapshot matches its hash and is approved for this run, the run is the one
 * the caller asked for, and it has not started before.
 *
 * This module takes no model driver, so nothing in it can call a model. What a
 * model would have decided (how to read the criteria, what to test, which
 * steps to take) comes from a RECORDING supplied by the caller. A recording is
 * a proposal like any model output: every requirement in it is checked against
 * the approved snapshots by the same code that checks a live model's, and a
 * comparison that does not cite a requirement quoted from approved text is
 * removed before anything runs.
 *
 * What that check does NOT establish: that the expected value of a comparison
 * is the one the quoted text states, or that the element read is the right
 * one. Both are the recording's. A result from a recording is therefore
 * evidence of what the application showed, not a verdict on the criteria, and
 * the record says which it is (`executionMode`).
 *
 * A run that is also given the signed sets of approved checks for it carries
 * those checks out after its scenarios (approved-run.ts) and reports what they
 * came to beside the rest, in result format version 2. That is an observation
 * too: it says of itself that it is not trusted, and what a check came to
 * never raises or lowers what the comparisons gave. Two things about the
 * checks do reach the verdict, and neither can make it better. A run whose
 * approved checks could not all be carried out or counted ends in error: its
 * verdict is `errored`, whatever the comparisons showed, which stay beside
 * it. And a run that reaches its time limit while carrying its checks out
 * ended early, so what its comparisons showed is not given as `passed`. A
 * run that is given no signed sets does none of this and writes what it
 * wrote before.
 *
 * A run that is told to sign its result (`signResult`, off unless asked for;
 * stage E2 of docs/design/RESULT-ENVELOPE.md) does two things more, and
 * changes no byte of the record or the result. Before any scenario or check
 * is carried out it makes a key of its own (run-key.ts, where the private
 * half stays) and writes the public half to `run-key.pub`, for whoever
 * started the run to register with a server. And when the record and the
 * result are written it signs the result's bytes as they are on disk, with
 * the run's ids, snapshots and signed sets and the pictures that travel, and
 * writes that beside them as `envelope.json`: all three files, or none. It
 * contacts no server and holds no credential, and the result is no more
 * trusted for it: `verdictsTrusted` stays false.
 *
 * A run that is told to take a page inventory after one of its approved
 * checks (`inventoryAfter`, off unless asked for) does one thing more:
 * after that check's journey has run to its end, it lists the given pages
 * in the context the journey ran in (inventory.ts; the pages are opened
 * where the check was carried out), and hands the list to its caller when
 * the record and the result are written. The list is not evidence, and
 * nothing of it reaches the record or the result. The check can lose its
 * verdict for what a page sends that the page does not account for, and
 * can never gain one (the protected check says how); where every page
 * accounts for itself, the record and the result are byte for byte what
 * they would be without it. Nothing that goes wrong in putting the list
 * together changes what the run comes to.
 */
import { trustedRoutes, type EvidenceRoute } from "../execute/kept.ts";
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { attribute } from "../analyse.ts";
import { approvedTextOf, forgetShownInRun, manifestPolicy, runScenario } from "../execute/run.ts";
import { scopeOf } from "../execute/safeguards.ts";
import { AnalysisDraft, Manifest, PlanDraft, Step, type Analysis, type Plan, type ScenarioResult } from "../schema.ts";
import type { SourceRecord } from "../sources.ts";
import { validatePlan } from "../validate.ts";
import { isStartable, type AuthoritativeSnapshot, type StartableRun } from "./authority.ts";
import { RemoteRequestRefused, unsupported } from "./request.ts";
import { remoteResult, REMOTE_VIEWPORT, RUN_KEY_FILE, SIGNED_ENVELOPE_FILE } from "./result.ts";
import { makeRunKey, RemoteResultNotSigned, RunKeyNotWritten, type RunKey } from "./run-key.ts";
import type { ApprovedChecks } from "./approved-verdict.ts";
import { approvedJourney, carryOutApprovedChecks, heldSets, holdsReadAfterJourney, type ApprovedChecksError, type ApprovedSets, type CarryOutOne } from "./approved-run.ts";
import { afterJourneyInventory, afterJourneyProblems, type PageInventory } from "./inventory.ts";

/** The longest quote of approved text a requirement may carry. */
const MAX_QUOTE = 600;

/** The version of the recording format this engine reads. */
export const REMOTE_RECORDING_VERSION = 1;
/** The most steps a recording may hold for one scenario: the same count a live model is allowed. */
export const MAX_RECORDED_STEPS = 60;
/** The largest recording file read. */
export const MAX_RECORDING_BYTES = 2_000_000;

/**
 * What a model decided in an earlier run, or what a person wrote in its place:
 * a reading of the criteria, a plan, and the steps taken for each scenario.
 * None of it is trusted. It is checked exactly as a model's answer would be.
 */
export const RemoteRecording = z.strictObject({
  recordingVersion: z.literal(REMOTE_RECORDING_VERSION),
  analysis: AnalysisDraft,
  plan: PlanDraft,
  /** Recorded steps by scenario id. A scenario with none is not executed. */
  steps: z.record(z.string(), z.array(Step).max(MAX_RECORDED_STEPS)),
});
export type RemoteRecording = z.infer<typeof RemoteRecording>;

/**
 * What is wrong with a recording beyond its shape. Ids become file names and
 * keys in the record, so each is a plain name and names one thing.
 */
export function recordingProblems(recording: RemoteRecording): string[] {
  const problems: string[] = [];
  const plain = /^[A-Za-z0-9_-]{1,64}$/;
  const requirements = new Set<string>();
  for (const requirement of recording.analysis.requirements) {
    if (!plain.test(requirement.id)) problems.push("recording: a requirement id is not a plain name of at most 64 letters, digits, hyphens or underscores");
    else if (requirements.has(requirement.id)) problems.push(`recording: requirement id "${requirement.id}" is used more than once`);
    requirements.add(requirement.id);
  }
  for (const scenario of recording.plan.scenarios) {
    if (!plain.test(scenario.id)) problems.push("recording: a scenario id is not a plain name of at most 64 letters, digits, hyphens or underscores");
    for (const assertion of scenario.assertions) {
      if (!plain.test(assertion.id)) problems.push("recording: an assertion id is not a plain name of at most 64 letters, digits, hyphens or underscores");
    }
  }
  return [...new Set(problems)].slice(0, 20);
}

/** Reads a recording file. Anything wrong with it is a refusal, said plainly. */
export async function loadRemoteRecording(file: string): Promise<RemoteRecording> {
  let raw: unknown;
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    throw new RemoteRequestRefused(["the recording could not be read"]);
  }
  if (size > MAX_RECORDING_BYTES) throw new RemoteRequestRefused([`the recording is larger than ${MAX_RECORDING_BYTES} bytes`]);
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new RemoteRequestRefused(["the recording could not be read as JSON"]);
  }
  return checkedRecording(raw);
}

/** A recording, or a refusal that says what is wrong with it. */
export function checkedRecording(raw: unknown): RemoteRecording {
  const parsed = RemoteRecording.safeParse(raw);
  if (!parsed.success) {
    throw new RemoteRequestRefused(parsed.error.issues.slice(0, 20).map((issue) => `recording: ${issue.path.join(".")} ${issue.message}`));
  }
  const problems = recordingProblems(parsed.data);
  if (problems.length > 0) throw new RemoteRequestRefused(problems);
  return parsed.data;
}

// What this engine cannot yet do for a request (`unsupported`) is written beside the request's own rules, in
// request.ts, so that what asks it without a run (the issuer kit) does not take this module with it. It is
// handed on from here as it always was.
export { unsupported };

/** An approved snapshot as a source of requirements. Only these are authoritative in a remote run. */
export function snapshotSources(snapshots: readonly AuthoritativeSnapshot[]): SourceRecord[] {
  return snapshots.map((snapshot) => ({
    id: snapshot.id,
    kind: "criteria-snapshot",
    trust: "authoritative",
    origin: `criteria snapshot "${snapshot.id}"`,
    basis: `Approved for this run by ${snapshot.authority.approvedBy}, under approval key ${snapshot.authority.keyId}.`,
    text: snapshot.content,
    sha256: snapshot.sha256,
  }));
}

/** The record of a remote run. It has no place for a pull request or a ticket. */
export type RemoteRun = {
  recordVersion: 1;
  runId: string;
  workspaceId: string;
  projectId: string;
  target: { baseUrl: string; /** Present, and true, when the target was on the engine's own machine: a trial, not a worker's run. */ localTarget?: true };
  /** Every snapshot the run used, with its hash and who approved it. */
  snapshots: { id: string; sha256: string; approvedBy: string; approvedAt: string; keyId: string }[];
  /** The paths evidence may name, as the operator's manifest listed them and this engine checked them. Only their ids reach the result. */
  evidenceRoutes: EvidenceRoute[];
  /** Always "recorded" for now: decisions came from a recording, and no model was called. */
  executionMode: "recorded";
  /**
   * Whether a scenario's "passed" may be taken as a verdict on the criteria.
   * Always false for now: which element a comparison reads is still chosen by
   * the recording, so a pass here is evidence of what the application showed.
   * Nothing but a decision recorded in this engine changes it.
   */
  verdictsTrusted: false;
  limits: { maxScenarios: number; maxMinutes: number; maxUsd: number };
  analysis: Analysis;
  analysisNotes: string[];
  plan: Plan;
  /** What the checks removed from the recorded plan, and why. */
  planProblems: string[];
  results: ScenarioResult[];
  /** Why the run stopped before running everything planned. Absent when it did not. */
  endedEarly?: { reason: string };
  /**
   * What the approved checks of the run came to, as `approvedChecksOf` counted them over the signed sets.
   * Present only for a run that was given signed sets of approved checks (an empty list of them too), and then
   * always, unless nothing could be counted (`erroredBecause`). It says of itself that it is not trusted.
   */
  approvedChecks?: ApprovedChecks;
  /**
   * Present when the run ended in error because its approved checks could not be carried out or counted. Then
   * `approvedChecks`, if present, holds what the checks carried out before the error came to, and says of every other that it was not carried out. The result's verdict is
   * `errored`, in the engine's fixed words; nothing of what went wrong is kept, here or there.
   */
  erroredBecause?: ApprovedChecksError;
  startedAt: string;
  durationMs: number;
};

export type RemoteRunOptions = {
  run: StartableRun;
  recording: RemoteRecording;
  /** Fixtures, accounts and sign-in rules for the target. Its address is replaced by the request's. */
  manifest?: Manifest;
  outDir: string;
  /** The clock, for tests. */
  now?: () => number;
  /**
   * The signed sets of approved checks for this run: exactly what `authoriseBindingsOfEitherVersion` returned
   * for it, the very objects. Anything else (a set built by hand, a copy, a set authorised for another run, a
   * set whose statement verified with a key this run was not authorised with, one set twice) is refused before
   * the run starts. The run takes one frozen copy of the list and carries out only what is in that copy. What
   * this shows of a set: it passed the signature check for this run under a key the run was authorised with.
   * That those keys are the control plane's is for whoever names them when the run is authorised. Given, even as an empty list, the run carries the checks out after its
   * scenarios and writes result format version 2. Absent, the run is what it was before.
   */
  approvedSets?: ApprovedSets;
  /**
   * Authorities the application's certificate is verified against while an approved check is carried out, in
   * place of the ones this machine trusts (approved-run.ts hands it on as it is). For an application whose certificate
   * comes from an authority of its owner's, and for tests. It can only narrow whom the application is taken to be.
   */
  applicationAuthorities?: Parameters<CarryOutOne>[0]["applicationAuthorities"];
  /**
   * Whether the run makes a key of its own and signs its result with it. Off unless it is exactly `true`: the
   * run then writes what it wrote before, byte for byte, and makes no key. On, the run writes the public half of
   * its key to `run-key.pub` before it carries anything out, and a signed statement of its result to
   * `envelope.json` when the result is written (run-key.ts says what is signed). The record and the result are
   * the same bytes either way. It makes nothing trusted.
   */
  signResult?: boolean;
  /**
   * A page inventory after one approved check's journey (docs/check-runner.md, "After an approved journey"). Taken
   * only with signed sets, after the check whose id is `bindingId` (one binding of format version 2, and only one,
   * among them), of the static `paths` (no more than an inventory's most pages), in the browser context that
   * check's journey ran in, and only if the journey ran to its end: every step done, the check verified or failed.
   * Anything wrong with it refuses the run before anything is carried out. The check can lose its verdict for it,
   * never gain one; where every page accounts for itself, the check, the record and the result are what they would
   * be without it. `taken` is told once, when the record and the result have been written: the inventory, or why
   * there is none. It is not told if the run throws.
   */
  inventoryAfter?: { readonly bindingId: string; readonly paths: readonly string[]; readonly taken: (inventory: PageInventory | { readonly notTaken: InventoryNotTaken }) => void };
};

/**
 * Why no inventory was taken after the journey. Fixed words, nothing of a page: the journey did not run to its
 * end, the browser could not be had (nothing was asked of the target for the check), a value the journey used was
 * longer than a page's text can be held against or its fixture's answer held more values than are taken from one
 * (so that no page could be looked at without perhaps writing one out), not enough of the run's time was left for
 * it and for the checks after it, what the browser sent for the check was not known to be over or was not
 * accounted for, the check was never carried out (the run's time ran out before it, or it was not reached), or
 * what was read could not be put together as an inventory.
 */
export type InventoryNotTaken = "journey-not-completed" | "browser-not-had" | "journey-value-too-long" | "journey-values-too-many" | "no-time-left" | "journey-not-accounted-for" | "check-not-carried-out" | "not-assembled";

/**
 * FOR THE ENGINE'S OWN TESTS ONLY. What carries out one approved check, in place of the one function a run
 * uses (named in approved-run.ts: the browser that can reach nothing but the target). Whatever is given here
 * decides what a check is said to have come to, so nothing but a test of the engine may give it: it is a second
 * argument of `runRemote`, not part of its options, the command does not pass it, and a test
 * (remote-run-approved.test.ts) holds every call of `runRemote` in the engine's source to one argument. What it
 * returns is still counted by the engine's own rules, and cannot make a result trusted.
 */
export type RemoteRunTestHooks = { standInForCheck?: CarryOutOne };

/**
 * The run was carried out and what it found could not be written. Fixed words: no place on this machine is in
 * them. Of a run that signs its result this is said too, and then no signed statement of the result was left
 * there either: the record, the result and that statement are written together or not at all.
 */
export class RemoteRunNotWritten extends Error {
  constructor() {
    super("The run's record and result could not be written to the output directory. Neither file was left there.");
    this.name = "RemoteRunNotWritten";
  }
}

const notExecuted = (scenario: Plan["scenarios"][number]["scenario"], baseUrl: string, reason: string, at: number): ScenarioResult => ({
  scenarioId: scenario.id,
  title: scenario.title,
  mode: "replay",
  verdict: "unverified",
  reason: `Not executed: ${reason}`,
  environment: { baseUrl },
  assertionResults: [],
  observations: {},
  steps: [],
  evidence: { dir: "" },
  startedAt: new Date(at).toISOString(),
  durationMs: 0,
});

/**
 * Why a target manifest is refused for a remote run, if it is: it states a scope (`scopeOf`), and a remote run does
 * not hold a run to the safeguards a scope asks for. A manifest that states none runs as it did before scopes existed.
 * The engine cannot tell on its own that a manifest is a URL-first run's: the dashboard always states a scope for one.
 */
export function scopeRefusal(manifest: Pick<Manifest, "scope">): string | undefined {
  const scope = scopeOf(manifest);
  if (scope === undefined) return undefined;
  return `the target manifest states the scope "${scope}", and a remote run does not hold a run to the safeguards a scope asks for: it is refused rather than run without them`;
}

/**
 * Runs a startable remote run from a recording and writes `remote-run.json`,
 * `result.json` and one directory per scenario into `outDir`. Calls no model.
 * Told to sign its result, it writes `run-key.pub` first and `envelope.json`
 * last, and throws `RunKeyNotWritten` or `RemoteResultNotSigned`, in fixed
 * words, where it cannot.
 */
export async function runRemote(options: RemoteRunOptions, forTestsOnly?: RemoteRunTestHooks): Promise<RemoteRun> {
  // A type can be cast. This asks whether the object really came out of the authority check.
  if (!isStartable(options.run)) {
    throw new RemoteRequestRefused(["this run was not authorised to start"]);
  }
  // And whether each set of approved checks really came out of the check of the signed statements, for this run.
  // The run keeps a frozen copy of its own of the list: what is checked here is what is carried out later.
  let approvedSets: ApprovedSets | undefined;
  if (options.approvedSets !== undefined) {
    const held = heldSets(options.approvedSets, options.run);
    if ("refused" in held) throw new RemoteRequestRefused(held.refused);
    approvedSets = held.sets;
  }
  // A page inventory after a journey: with signed sets, after one approved check of the second format among them,
  // of static paths, and in a run whose sets hold no check carried out after a journey (a read). Refused before
  // anything is carried out, as the command refuses it before the run is claimed.
  let afterJourney: ReturnType<typeof approvedJourney>;
  if (options.inventoryAfter !== undefined) {
    const journey = approvedSets === undefined ? undefined : approvedJourney(approvedSets, options.inventoryAfter.bindingId);
    const problems = [
      ...(approvedSets === undefined ? ["an inventory after an approved check's journey is taken only in a run that is given signed sets of approved checks"] : journey === undefined ? ["the approved check an inventory is to be taken after is not one binding of format version 2, and only one, among the run's signed sets"] : []),
      ...(approvedSets !== undefined && holdsReadAfterJourney(approvedSets) ? ["an inventory after an approved check's journey is not taken in a run whose signed sets hold a check carried out after a journey"] : []),
      ...afterJourneyProblems(options.inventoryAfter.paths).map((problem) => `the inventory after the journey: ${problem}`),
    ];
    if (problems.length > 0 || journey === undefined) throw new RemoteRequestRefused(problems);
    afterJourney = journey;
  }
  // Checked here as well as by the command, so that no caller can skip either.
  const cannot = unsupported(options.run);
  if (cannot.length > 0) throw new RemoteRequestRefused(cannot);
  const recording = checkedRecording(options.recording);
  const now = options.now ?? Date.now;
  const started = now();
  const { request, snapshots } = options.run;
  const baseUrl = new URL(request.target.baseUrl).href;
  // A remote run is not held to the safeguards a scope asks for (`safeguards.ts`): a target manifest that states one
  // is refused rather than run without them. As the command refuses it before the run is claimed.
  const scoped = options.manifest === undefined ? undefined : scopeRefusal(options.manifest);
  if (scoped !== undefined) throw new RemoteRequestRefused([scoped]);
  // The run goes where the approved request says, whatever address a manifest carries.
  const manifest = Manifest.parse({ ...(options.manifest ?? {}), baseUrl });

  // The recording's reading of the criteria, checked against the approved text.
  // A requirement is documented only if its quote is found in a snapshot;
  // nothing the recording says about trust is read.
  // The paths that evidence may name: the operator's list, each entry checked. Not the recording's, not a page's.
  const evidenceRoutes = trustedRoutes(manifest.evidenceRoutes);
  const sources = snapshotSources(snapshots);
  // In a remote run a quote is the approved text itself or it is nothing: the same characters, in the same case,
  // with the same spaces, and no longer than a requirement is. A quote that only reads like the approved text
  // once formatting is ignored is the recording's own string, and that string would be shown as the requirement.
  const exact = (quote: unknown) => typeof quote === "string" && quote.trim().length > 0 && quote.length <= MAX_QUOTE && snapshots.some((snapshot) => snapshot.content.includes(quote));
  const asRecorded = recording.analysis as { requirements?: unknown };
  const strict = {
    ...recording.analysis,
    ...(Array.isArray(asRecorded.requirements)
      ? { requirements: asRecorded.requirements.map((requirement: { quote?: unknown }) => (requirement !== null && typeof requirement === "object" && !exact(requirement.quote) ? { ...requirement, quote: "" } : requirement)) }
      : {}),
  } as typeof recording.analysis;
  const attributed = attribute(strict, sources);
  const analysis: Analysis = {
    ...attributed.analysis,
    conflicts: attributed.conflicts.map((conflict, index) => ({ ...conflict, id: `C${index + 1}` })),
  };

  // The recorded plan, checked more strictly than a live model's: a comparison
  // is removed unless it cites a requirement quoted from approved text and its
  // expected value is itself stated in that text. The element read remains
  // the recording's.
  const checked = validatePlan(recording.plan, analysis, manifest, request.limits.maxScenarios, { declared: true, quoted: true });

  await mkdir(options.outDir, { recursive: true });
  const at = (name: string) => path.join(options.outDir, name);
  const unfinished = (name: string) => at(`.${name}.unfinished`);
  // A run that signs its result makes its key now, before any scenario or check is carried out, and writes the
  // public half out: whoever started the run registers it with a server, which takes a key before it takes a
  // result. The file is written under another name and then given its own, so that it is never there half
  // written. The run waits for nothing: it cannot know whether its key was registered. Only the public half is
  // ever held here (run-key.ts keeps the other). What the key signs for is fixed now: this run's ids and
  // snapshots, and the run's own frozen copy of the signed sets it was authorised with (none, if it was given none).
  // A run that signs needs an output directory that holds no key and no signed statement yet: one left there by
  // another run could be taken for this run's. And neither of the two files this adds is written through a link
  // at its temporary name: that name is cleared first, and the file is made new there or not at all.
  const there = (name: string) => lstat(at(name)).then(() => true, (error: { code?: string }) => (error?.code === "ENOENT" ? false : true));
  const writeNew = async (name: string, text: string) => {
    await rm(unfinished(name), { force: true });
    await writeFile(unfinished(name), text, { flag: "wx" });
  };
  let runKey: RunKey | undefined;
  if (options.signResult === true) {
    try {
      if ((await there(RUN_KEY_FILE)) || (await there(SIGNED_ENVELOPE_FILE))) throw new RunKeyNotWritten();
      const bindingSets = (approvedSets ?? []).map((set) => ({ snapshotId: set.snapshotId, bindingsSha256: set.bindingsSha256 }));
      runKey = makeRunKey({ runId: request.runId, workspaceId: request.workspaceId, projectId: request.projectId, snapshots: snapshots.map((snapshot) => ({ id: snapshot.id, sha256: snapshot.sha256 })), bindingSets });
      await writeNew(RUN_KEY_FILE, runKey.publicKey);
      await rename(unfinished(RUN_KEY_FILE), at(RUN_KEY_FILE));
    } catch {
      await rm(unfinished(RUN_KEY_FILE), { force: true }).catch(() => {});
      throw new RunKeyNotWritten();
    }
  }
  const deadline = started + request.limits.maxMinutes * 60_000;
  const limitReached = `The run reached its limit of ${request.limits.maxMinutes} ${request.limits.maxMinutes === 1 ? "minute" : "minutes"}.`;
  const results: ScenarioResult[] = [];
  let endedEarly: RemoteRun["endedEarly"];
  let ranOut = false;
  // Values entered hidden in any scenario of the run: hidden in every later one, and taken off the earlier ones.
  const hidden: string[] = [];

  for (const planned of checked.plan.scenarios) {
    if (planned.status !== "runnable") continue;
    const { scenario } = planned;
    if (now() >= deadline) {
      endedEarly ??= { reason: limitReached };
      results.push(notExecuted(scenario, baseUrl, "the run had reached its time limit.", now()));
      continue;
    }
    const steps = Object.hasOwn(recording.steps, scenario.id) ? recording.steps[scenario.id]! : undefined;
    if (steps === undefined || steps.length === 0) {
      results.push(notExecuted(scenario, baseUrl, "the recording holds no steps for this scenario.", now()));
      continue;
    }
    const result = await runScenario({
      scenario,
      manifest,
      outDir: path.join(options.outDir, "scenarios", scenario.id),
      mode: { kind: "replay", steps },
      // The operator's target manifest says which writes may be sent and what may be loaded from elsewhere (with
      // none, every write and nothing from elsewhere, as before). The target and the steps are not this engine's
      // own: the page stays on the target, whatever the manifest says.
      ...manifestPolicy(manifest),
      confine: true,
      // And the plan is not this engine's own: values are read only from pages and answers as the application served them.
      untrustedPlan: true,
      viewport: REMOTE_VIEWPORT,
      // What the browser showed and said is collected, as evidence and not as a verdict.
      capture: true,
      evidenceRoutes,
      expired: () => (ranOut ||= now() >= deadline),
      hidden,
      // Only words copied exactly from the approved sources: the recording's own scenario words are not approved text.
      approvedText: approvedTextOf(analysis, scenario),
    });
    // From the clock, never from what a result says about itself.
    if (ranOut) endedEarly ??= { reason: limitReached };
    // The record names evidence by where it is in the output, not by where that is on this machine.
    results.push({ ...result, evidence: { ...result.evidence, dir: path.posix.join("scenarios", scenario.id) } });
  }

  // In each scenario's result.json as well: it was written when the scenario ended.
  await forgetShownInRun(results, results.map((result) => path.join(options.outDir, "scenarios", result.scenarioId)), hidden);

  // The inventory after a journey, if one was asked for: how its pages are looked at and put together, and what
  // the protected check said came of it. Nothing of it goes into the record or the result.
  const inventory = afterJourney === undefined || options.inventoryAfter === undefined ? undefined : afterJourneyInventory(new URL(baseUrl).origin, options.inventoryAfter.paths, { runId: request.runId, ...afterJourney });
  let inventoryRead: { readonly pages: readonly unknown[] } | { readonly notTaken: InventoryNotTaken } | undefined;
  const inventoryAsked = inventory === undefined || afterJourney === undefined ? undefined : { bindingId: afterJourney.bindingId, mostMs: inventory.mostMs, paths: inventory.paths, pageLimitMs: inventory.pageLimitMs, look: inventory.look, read: (answer: typeof inventoryRead) => void (inventoryRead ??= answer) };
  // The approved checks, if the run was given signed sets: after the scenarios, one after another, within what
  // is left of the run's time. They stand beside the scenarios and change nothing of what those found.
  const approved =
    approvedSets === undefined
      ? undefined
      : await carryOutApprovedChecks({ sets: approvedSets, run: options.run, snapshots, baseUrl, runId: request.runId, now, deadline, applicationAuthorities: options.applicationAuthorities, carryOut: forTestsOnly?.standInForCheck, afterJourney: inventoryAsked });
  if (approved?.reachedLimit) endedEarly ??= { reason: limitReached };

  const run: RemoteRun = {
    recordVersion: 1,
    runId: request.runId,
    workspaceId: request.workspaceId,
    projectId: request.projectId,
    target: { baseUrl, ...(new URL(baseUrl).hostname === "localhost" ? { localTarget: true as const } : {}) },
    evidenceRoutes,
    snapshots: snapshots.map((snapshot) => ({
      id: snapshot.id,
      sha256: snapshot.sha256,
      approvedBy: snapshot.authority.approvedBy,
      approvedAt: snapshot.authority.approvedAt,
      keyId: snapshot.authority.keyId,
    })),
    executionMode: "recorded",
    verdictsTrusted: false,
    limits: { maxScenarios: request.limits.maxScenarios, maxMinutes: request.limits.maxMinutes, maxUsd: request.limits.maxUsd },
    analysis,
    analysisNotes: attributed.notes,
    plan: checked.plan,
    planProblems: checked.problems,
    results,
    ...(endedEarly ? { endedEarly } : {}),
    ...(approved?.approvedChecks ? { approvedChecks: approved.approvedChecks } : {}),
    ...(approved?.erroredBecause ? { erroredBecause: approved.erroredBecause } : {}),
    startedAt: new Date(started).toISOString(),
    durationMs: now() - started,
  };
  // Both files are made whole before either is written: nothing that can be found wrong with the record or the
  // result is found between the two. The result is what the run found, in the format a control plane reads; the
  // record is the working behind it. Each is written under another name first and then given its own, so that
  // neither is ever there half written, and a failure leaves neither behind.
  const files: [string, string][] = [
    ["remote-run.json", `${JSON.stringify(run, null, 2)}\n`],
    ["result.json", `${JSON.stringify(remoteResult(run), null, 2)}\n`],
  ];
  // A run that signs its result writes a third file with these two, and all three or none are left.
  const names = [...files.map(([name]) => name), ...(runKey === undefined ? [] : [SIGNED_ENVELOPE_FILE])];
  try {
    for (const [name, text] of files) await writeFile(unfinished(name), text);
    if (runKey !== undefined) {
      // What is signed is the result as it is on disk: the bytes just written are read back, held to the bytes
      // that were meant, and signed. Giving the file its own name below changes none of them. The run, its
      // snapshots and its sets were fixed when the key was made; the pictures that travel are read from the same
      // bytes that are signed (run-key.ts).
      const written = await readFile(unfinished("result.json"));
      if (!written.equals(Buffer.from(files[1]![1], "utf8"))) throw new RemoteRunNotWritten();
      const statement = await runKey.envelopeFor({ result: written, outDir: options.outDir });
      await writeNew(SIGNED_ENVELOPE_FILE, statement);
    }
    // The signed statement is given its name last: where it is there, the record and the result are too.
    for (const name of names) await rename(unfinished(name), at(name));
  } catch (error) {
    // Only writing or signing itself failed. One file without the others says less than none: all are taken
    // away. What is said of it is fixed: the failure's own words name places on this machine. The public half of
    // the run's key stays where it was written: it may have been registered already, and it says nothing.
    for (const name of names) for (const file of [unfinished(name), at(name)]) await rm(file, { force: true }).catch(() => {});
    throw error instanceof RemoteResultNotSigned ? new RemoteResultNotSigned() : new RemoteRunNotWritten();
  }
  // The record and the result are written: the inventory after the journey, if one was asked for, is handed over
  // now, or why there is none. A check that was never carried out was never asked about it.
  // Nothing of it changes what the run comes to: what cannot be put together is said to be so, and is not thrown.
  if (options.inventoryAfter !== undefined && inventory !== undefined) {
    const [read, taken]: [typeof inventoryRead, typeof options.inventoryAfter.taken] = [inventoryRead, options.inventoryAfter.taken];
    let handed: Parameters<typeof taken>[0];
    try {
      handed = read === undefined ? { notTaken: "check-not-carried-out" } : "pages" in read ? inventory.assemble(read.pages) : { notTaken: read.notTaken };
    } catch {
      handed = { notTaken: "not-assembled" };
    }
    taken(handed);
  }
  return run;
}
