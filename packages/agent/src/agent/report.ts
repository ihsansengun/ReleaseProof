// What a test by the agent core leaves behind: `run.json` in the shape every run has, with the agent's own section,
// and the report a person reads.
//
// Nothing here is a verdict. What the agent saw is an AI observation: it is worded as one everywhere, a check that
// held is never "Passed", and a run whose own limits may have changed what the page showed says so before anything
// else. What a refusal of the run caused is kept apart from what is wrong with the site.
import path from "node:path";
import type { Budget } from "../budget.ts";
import { manifestPolicy } from "../execute/run.ts";
import { WRITE_LIMITS, type RunSafeguards } from "../execute/safeguards.ts";
import type { Manifest, PullRequest, RunReport, ScenarioResult } from "../schema.ts";
import { answersOn, askedAfter, casesOn, cutTo, MOST_CHECKS, type Brief, type CookieAnswer } from "./brief.ts";
import { DIALOG_ANSWERED } from "./browser.ts";
import { isTried, NO_WHY, notTriedWords, placeOf, shortened, triedWords, type Case, type Rule } from "./cases.ts";
import { changedNothing, NOT_KNOWN, type Changed, type SentRequest, type Taken } from "./changed.ts";
import { COOKIE_WORDS, cookiesUntriedWords, cutShortWords, EVIDENCE_DIR, notOnEach, runsOwnIn, SCENARIO_ID, type AgentOutcome, type Check, type Finding } from "./core.ts";
import { devicesLeftOutWords, deviceWords, neverLookedAtWords, notAsAskedWords, notAskedForWords, PHONE_NAME } from "./device.ts";
import type { Thing } from "./pages.ts";
import { REMOVED_FEATURES } from "./probes.ts";
import { ACCOUNT_LET_THROUGH, ruledOutWords } from "./ruled-out.ts";

/** The agent core's part of `run.json`. */
export type AgentSection = {
  instructions: string;
  /** How the instructions were read, before any browser opened. */
  /**
   * `checksLeftOut`: things to check the instructions named past the most a test takes; not tested. Absent where none
   * were. `devicesLeftOut`: the same of devices and window sizes. `cookies`: how the instructions say to answer a cookie
   * notice, as a model read them; absent where they say nothing of it. `placesDropped`: the checks, and those answers,
   * that were read as asked for in some places alone where that did not fit the test, and so were taken as asked for
   * everywhere; absent where there are none. Where each check was read as asked for alone is with the check.
   * `ruledOut`, `ruledOutUnfound`, `ruledOutPerhaps`: in a test that may change the website, what of the instructions
   * code held, what of that rests on words that were not found in them, and what they may rule out as well and code did
   * not hold (`Brief`); each absent where there is nothing.
   */
  brief: { summary: string; stayOnStartPage: boolean; noFormSubmission: boolean; noLookups?: true; otherLimits: string[]; unclear: string[]; checksLeftOut?: number; devicesLeftOut?: number; cookies?: CookieAnswer[]; cleanEach?: true; placesDropped?: Brief["placesDropped"]; ruledOut?: Brief["ruledOut"]; ruledOutUnfound?: string[]; ruledOutPerhaps?: string[] };
  /** What the test was to look at the website on, each with the browser sessions it was looked at in (`AgentOutcome.devices`). A finding and a check name them by id. */
  devices: AgentOutcome["devices"];
  checks: Check[];
  findings: Finding[];
  /** The agent's own closing words. Informational: nothing is decided from them. */
  summary?: string;
  refused: AgentOutcome["refused"];
  refusedNotListed: number;
  /** How many of those not listed may have changed what the page showed, or came too late for the run to tell. */
  refusedNotListedMay: number;
  declined: AgentOutcome["declined"];
  turns: number;
  /** Browser sessions the test opened: the one it ran in, and each fresh one opened to look again from a clean start. */
  sessions: number;
  /** How many browsers the test was shared out among at the same time (`AgentOutcome.browsers`). Absent where there was one. */
  browsers?: number;
  /** What the test did not try as the instructions may mean it, as code knows it of what its browsers were given (`AgentOutcome.untried`). Absent where there is nothing of the kind. */
  untried?: string[];
  /** The instructions ask for each check to begin in a browser of its own, and not each is reported to have had one (`AgentOutcome.sharedSessions`). Absent otherwise. */
  sharedSessions?: true;
  /** A request this run refused, or one the website refused it, may have changed what the page showed, so nothing in the run is definite. */
  evidenceMayBeAffected: boolean;
  /** How many requests for data the website answered with 403 Forbidden: sent on or just after an action of the run, or by the page itself. Absent when none. */
  siteRefused?: number;
  /** How many dialogs of the browser the run answered itself. Absent when none. */
  dialogs?: number;
  /** How many forms that only look something up (a search, a sort, a filter) were sent while the instructions rule out forms. Absent when none. */
  lookups?: number;
  /** How many forms that look something up were held back because the instructions were read as ruling that out. Absent when none. */
  lookupsHeld?: number;
  /** In how many different ways each form that only looks something up was used, as far as code can tell: numbers alone. Absent when none was noted. */
  lookupWays?: number[];
  /** On how many of the pages opened on each device code measured each thing that an answer may rest on (`AgentOutcome.pages`): numbers alone. Absent where that is not known. */
  pages?: AgentOutcome["pages"];
  /** What ended a look over the rest of the site within reach that finish waited for, every item having an answer (`AgentOutcome.reachCutShort`). Absent otherwise. */
  reachCutShort?: string;
  /** What ended a test in which finish waited for rules that nobody had tried, every item having an answer (`AgentOutcome.casesCutShort`). Absent otherwise. */
  casesCutShort?: string;
  /** What was tried of each item, as its agent wrote it down (`agent/cases.ts`): the rules it holds, and the cases of each. No answer rests on it. Absent where the agent never took a turn. */
  rules?: Rule[];
  /** The limit that was near when the agent of a test with one browser was asked to end it: "turns", "cost", "tokens" or "time" (`AgentOutcome.askedToEnd`). Absent otherwise. */
  askedToEnd?: AgentOutcome["askedToEnd"];
  /** How often the agent's conversation began anew (`AgentOutcome.startedAfresh`). Nothing in the report a person reads says it. */
  startedAfresh?: number;
  /** How many different errors of the page's script named a feature this run's browser takes away. Absent when none. */
  removedFeatureErrors?: number;
  /** What a functional test changed on the website, as far as the run knows. Absent in a read-only test, and where no browser was opened. */
  changed?: Changed;
};

export type AgentRunReport = RunReport & { agent: AgentSection };

export const OBSERVED = "Observed — not independently verified";
export const MISMATCH = "Mismatch observed — not independently verified";
export const COULD_NOT_CONFIRM = "Couldn't confirm";
export const NOT_CHECKED = "Not checked";
export const SEEN_AGAIN = "Seen again from a clean start — still not independently verified";
export const NOT_SEEN_AGAIN = "Not seen again from a clean start";
export const SEEN_ONCE = "Seen in one browser session; not looked at again from a clean start";

export const wordsOf = (check: Pick<Check, "status">): string =>
  check.status === "holds" ? OBSERVED : check.status === "does not hold" ? MISMATCH : check.status === "could not tell" ? COULD_NOT_CONFIRM : NOT_CHECKED;

export type ReportContext = {
  ticketKey: string;
  pullRequest: PullRequest;
  manifest: Manifest;
  /** The model that drove the browser. */
  model: string;
  budget: Budget;
  outDir: string;
  safeguards?: RunSafeguards;
};

/** Said where the instructions named more things to check than a test takes: those were not tested. */
export const leftOutWords = (count: number): string =>
  `The instructions named ${count} more ${count === 1 ? "thing" : "things"} to check than one test takes (${MOST_CHECKS}); ${count === 1 ? "it was" : "they were"} not tested.`;

/** Said where the instructions ask for each check to begin in a browser of its own, and not each is reported to have had one (`AgentOutcome.sharedSessions`): two shared one, or it is not said where one was looked at, or that one was at all. */
const SHARED_SESSIONS = "The instructions ask for a new browser session for each thing to check. Not each is reported to have had one of its own.";

/** Said where some answers are not said to rest on every device the website was looked at on: one that names none may rest on each. */
function notOnEachWords(of: { brief: Pick<AgentSection["brief"], "cookies">; checks: AgentSection["checks"]; devices: AgentSection["devices"] }): string | undefined {
  const partly = notOnEach(of.checks, of.devices, of.brief.cookies);
  return partly.length === 0 ? undefined : `Not every check is said to have been looked at on every device the website was looked at on: ${partly.map((check) => check.id).join(", ")} ${partly.length === 1 ? "is" : "are"} not.`;
}

/** What is said of the ways to answer a cookie notice that no browser was opened to try, of a test that began. Where code knows more of it that is in `untried`: of a test that several browsers shared, how many sessions they opened together says nothing of it, and an answer that nothing is asked for after is not one that a session was missing for. */
function cookiesWords(of: { brief: Pick<AgentSection["brief"], "cookies">; devices: AgentSection["devices"]; turns: number; browsers?: number; untried?: string[] }): string | undefined {
  const untried = of.turns > 0 && of.browsers === undefined && of.untried === undefined ? cookiesUntriedWords(of.brief, of.devices) : undefined;
  return untried && `${untried.short[0]!.toUpperCase()}${untried.short.slice(1)}. ${untried.why}`;
}

const AFTER: Record<CookieAnswer["answer"], string> = { accept: "accepting cookies", reject: "refusing cookies", manage: "choosing in the settings of the cookie notice" };

/** Devices of a test, in words: by the kind where it has no other of that, and by the size where it has. */
function onWords(on: readonly AgentSection["devices"][number][], devices: AgentSection["devices"]): string {
  const [one] = on;
  return `on ${on.length === 1 && devices.every((other) => other === one || other.kind !== one!.kind) ? `a ${one!.kind}` : on.map(deviceWords).join(" and ")}`;
}

type AskedCheck = Pick<Check, "askedOnly">;
/**
 * The places that a check was read as asked for in alone, in words: "on a phone", "on a desktop after accepting cookies".
 * Its devices are those that are left once the answers to a cookie notice it is asked for after are put to them: no other
 * was it given to.
 */
function placeWords(check: AskedCheck, cookies: Brief["cookies"], devices: AgentSection["devices"]): string {
  const on = devices.filter(({ id }) => askedAfter(check, cookies, id).length > 0);
  const after = check.askedOnly?.cookies;
  return [on.length < devices.length ? onWords(on, devices) : "", after ? `after ${after.map((answer) => AFTER[answer]).join(" or ")}` : ""].filter(Boolean).join(" ");
}

/** The answers to a cookie notice that a check is asked for after alone and that are not asked for on every device it is asked for on: each with the devices it is missing on, in words. */
const gapsOf = ({ askedOnly }: AskedCheck, cookies: Brief["cookies"], devices: AgentSection["devices"]): { answer: CookieAnswer["answer"]; on: string }[] =>
  (askedOnly?.cookies ?? []).flatMap((answer) => {
    const without = devices.filter(({ id }) => (askedOnly?.devices?.includes(id) ?? true) && !answersOn(cookies, id).includes(answer));
    return without.length === 0 ? [] : [{ answer, on: onWords(without, devices) }];
  });

/**
 * How the instructions were read where they ask for something in some places alone, a sentence each. It is a reading, and
 * a wrong one leaves something out that nobody looked at: so it is said of every test that has one, whatever came of it.
 */
function readingWords({ brief, checks, devices }: { brief: Pick<AgentSection["brief"], "cookies" | "placesDropped">; checks: AgentSection["checks"]; devices: AgentSection["devices"] }): string[] {
  /** Each place with what is asked for in it alone, in one line. */
  const byPlace = (some: readonly (readonly [string, string])[]): string => {
    const places = new Map<string, Set<string>>();
    for (const [place, what] of some) places.set(place, (places.get(place) ?? new Set()).add(what));
    return [...places].map(([place, what]) => `${place} alone: ${[...what].join(", ")}`).join("; ");
  };
  const only = byPlace(checks.flatMap((check) => (check.askedOnly ? [[placeWords(check, brief.cookies, devices), check.id] as const] : [])));
  // The same answer can be named for several devices, once for each.
  const ways = byPlace(
    [...new Set(brief.cookies?.map((one) => one.answer))].flatMap((answer) => {
      const on = devices.filter(({ id }) => answersOn(brief.cookies, id).includes(answer));
      return on.length === devices.length ? [] : [[onWords(on, devices), COOKIE_WORDS[answer]] as const];
    }),
  );
  const gaps = new Map<string, string[]>();
  for (const check of checks)
    for (const { answer, on } of gapsOf(check, brief.cookies, devices)) {
      const gap = `${AFTER[answer][0]!.toUpperCase()}${AFTER[answer].slice(1)} was not read as asked for ${on}`;
      gaps.set(gap, [...(gaps.get(gap) ?? []), check.id]);
    }
  const { checks: lost = [], cookies: lostWays = [] } = brief.placesDropped ?? {};
  return [
    only === "" ? "" : `Read from the instructions as asked for ${only}.`,
    ways === "" ? "" : `Read from the instructions as the way to answer a cookie notice ${ways}.`,
    ...[...gaps].map(([gap, ids]) => `${gap}, so ${ids.join(", ")} ${ids.length === 1 ? "was" : "were"} taken as not asked for after it there.`),
    lost.length === 0 ? "" : `${lost.join(", ")} ${lost.length === 1 ? "was" : "were"} read as asked for in some places alone, and that reading does not fit the devices and the cookie answers of this test. So ${lost.length === 1 ? "it was" : "they were"} taken as asked for on every device and after every answer.`,
    lostWays.length === 0 ? "" : `A way to answer a cookie notice was read as asked for on some devices alone, and that reading does not fit the devices of this test: ${lostWays.map((answer) => COOKIE_WORDS[answer]).join("; ")}. So it was taken as asked for on every device.`,
  ].filter(Boolean);
}

/** What is said of the devices the instructions name that the website was not looked at on: those the test never came to, and those that nothing was read as asked for on. None in a test on one device: there it is said by why the test stopped. */
function unseenWords({ brief, checks, devices, turns }: { brief: Pick<AgentSection["brief"], "cookies">; checks: AgentSection["checks"]; devices: AgentSection["devices"]; turns: number }): { short: string; why: string }[] {
  const unseen = turns > 0 && devices.length > 1 ? devices.filter((device) => device.sessions.length === 0) : [];
  const unasked = unseen.filter(({ id }) => casesOn({ checks, cookies: brief.cookies }, id).length === 0);
  const missed = unseen.filter((one) => !unasked.includes(one));
  return [...(missed.length > 0 ? [neverLookedAtWords(missed)] : []), ...(unasked.length > 0 ? [notAskedForWords(unasked)] : [])];
}

/** Said where the agent was asked to end the test: it may have had more to look at. Not of a test that its limit then ended all the same, for that says so itself. */
const askedToEndWords = ({ askedToEnd }: Pick<AgentOutcome, "askedToEnd">): string => `The agent was asked to end the test because the limit on ${askedToEnd} was near.`;

/** What the instructions name that the test did not do as they say, in words, a sentence or two each, and how they were read where that decided what was done where. */
function notAsInstructed(outcome: Pick<AgentOutcome, "brief" | "checks" | "devices" | "turns" | "browsers" | "sharedSessions" | "untried">): string[] {
  return [
    (outcome.brief.checksLeftOut ?? 0) > 0 ? leftOutWords(outcome.brief.checksLeftOut!) : undefined,
    ...unseenWords(outcome).map(({ short, why }) => `${short} ${why}`),
    notOnEachWords(outcome),
    ...outcome.devices.map(notAsAskedWords),
    outcome.brief.devicesLeftOut ? devicesLeftOutWords(outcome.brief.devicesLeftOut) : undefined,
    cookiesWords(outcome),
    ...readingWords(outcome),
    ...(outcome.untried ?? []),
    outcome.sharedSessions ? SHARED_SESSIONS : undefined,
  ].filter((words): words is string => words !== undefined);
}

/** The run as `run.json` holds it. */
export function agentReport(outcome: AgentOutcome, context: ReportContext): AgentRunReport {
  const { manifest } = context;
  const stopped = outcome.stopped;
  const unanswered = outcome.checks.filter((check) => check.status === "not checked").length;
  const leftOut = outcome.brief.checksLeftOut ?? 0;
  // Whoever reads only the result reads this: what was not done as the instructions say is in it, and not in the report alone.
  const notDone = [...notAsInstructed(outcome), ...(outcome.askedToEnd && stopped === undefined ? [askedToEndWords(outcome)] : []), notTriedWords(outcome.rules ?? [])].filter(Boolean).map((words) => ` ${words}`).join("");
  // What ended the test may be words with no full stop of their own.
  const ended = stopped !== undefined && notDone !== "" && !/[.!?]["')\]]*$/.test(stopped) ? `${stopped}.` : stopped;
  // Every refusal counts here, listed or not: one that was only counted may have mattered as much as one that was listed.
  // So does everything else the run itself did to the page: a dialog it answered, an error it caused by what its browser lacks.
  const mayBeAffected =
    outcome.refused.some((request) => request.weight === "may") || outcome.refusedNotListedMay > 0 || (outcome.stoppedOfThePage ?? 0) > 0 || (outcome.siteRefused ?? 0) > 0 || (outcome.dialogs ?? 0) > 0 || (outcome.removedFeatureErrors ?? 0) > 0;
  const reason = stopped
    ? `Couldn't finish: ${ended}${notDone}`
    : `${cutShortWords(outcome) ?? "The agent finished."} What it reports are AI observations, not independently verified${unanswered > 0 ? `; ${unanswered} of ${outcome.checks.length} checks were not carried out` : ""}.${notDone}`;
  const result: ScenarioResult = {
    scenarioId: SCENARIO_ID,
    title: outcome.brief.summary.slice(0, 200) || "Website test",
    mode: "agent",
    driver: context.model,
    // Never passed and never failed: no code compared anything. A run that was stopped could not finish.
    verdict: stopped ? "blocked" : "unverified",
    reason,
    ...(outcome.summary ? { executorReason: outcome.summary } : {}),
    environment: { baseUrl: manifest.baseUrl, ...outcome.environment },
    assertionResults: [],
    observations: {},
    steps: outcome.steps,
    // Where every scenario of a run keeps its evidence, so that what reads a run finds the pictures where it looks.
    evidence: { trace: "not recorded", dir: path.join(context.outDir, EVIDENCE_DIR) },
    startedAt: outcome.startedAt,
    durationMs: outcome.durationMs,
  };
  return {
    ticketKey: context.ticketKey,
    pullRequest: { repo: context.pullRequest.repo, number: context.pullRequest.number, headSha: context.pullRequest.headSha, title: context.pullRequest.title },
    environment: {
      baseUrl: manifest.baseUrl,
      ...(manifest.startPath ? { startPath: outcome.startPath.split("?")[0]! } : {}),
      ...(outcome.environment?.deployedSha ? { deployedSha: outcome.environment.deployedSha } : {}),
      ...(outcome.environment?.commitEstablished ? { commitEstablished: outcome.environment.commitEstablished } : {}),
    },
    driver: context.model,
    context: { docs: [], changedFiles: [], omitted: [] },
    analysis: {
      featureSummary: outcome.brief.summary,
      // The asks as the agent read them. A reading by a model, so none is "documented".
      requirements: outcome.checks.map((check) => ({ id: check.id, text: check.text, kind: "inferred" as const, quote: "" })),
      ambiguities: outcome.brief.unclear.map((question, index) => ({ id: `q${index + 1}`, question, why: "The instructions can be read more than one way.", relatedRequirementIds: [] })),
      risks: [],
    },
    analysisNotes: [],
    plan: { scenarios: [], notes: ["The agent plans as it tests: no plan is made beforehand."], clarifications: [] },
    results: [result],
    confirmations: {},
    timings: [
      { stage: "analyse", seconds: Math.round(outcome.briefMs / 100) / 10 },
      { stage: "execute", seconds: Math.round((outcome.durationMs - outcome.briefMs) / 100) / 10 },
    ],
    startedAt: outcome.startedAt,
    executionMode: "autonomous",
    usage: context.budget.summary(),
    ...(stopped ? { stopped } : {}),
    browserPolicy: manifestPolicy(manifest),
    ...(context.safeguards ? { safeguards: context.safeguards } : {}),
    agent: {
      instructions: outcome.instructions,
      brief: { summary: outcome.brief.summary, stayOnStartPage: outcome.brief.stayOnStartPage, noFormSubmission: outcome.brief.noFormSubmission, ...(outcome.brief.noLookups ? { noLookups: true as const } : {}), otherLimits: outcome.brief.otherLimits, unclear: outcome.brief.unclear, ...(leftOut > 0 ? { checksLeftOut: leftOut } : {}), ...(outcome.brief.devicesLeftOut ? { devicesLeftOut: outcome.brief.devicesLeftOut } : {}), ...(outcome.brief.cookies ? { cookies: outcome.brief.cookies } : {}), ...(outcome.brief.cleanEach ? { cleanEach: true as const } : {}), ...(outcome.brief.placesDropped ? { placesDropped: outcome.brief.placesDropped } : {}), ...(outcome.brief.ruledOut ? { ruledOut: outcome.brief.ruledOut } : {}), ...(outcome.brief.ruledOutUnfound ? { ruledOutUnfound: outcome.brief.ruledOutUnfound } : {}), ...(outcome.brief.ruledOutPerhaps ? { ruledOutPerhaps: outcome.brief.ruledOutPerhaps } : {}) },
      devices: outcome.devices,
      checks: outcome.checks,
      findings: outcome.findings,
      ...(outcome.summary ? { summary: outcome.summary } : {}),
      ...(outcome.lookups ? { lookups: outcome.lookups } : {}),
      ...(outcome.lookupsHeld ? { lookupsHeld: outcome.lookupsHeld } : {}),
      ...(outcome.lookupWays ? { lookupWays: outcome.lookupWays } : {}),
      ...(outcome.pages ? { pages: outcome.pages } : {}),
      ...(outcome.reachCutShort ? { reachCutShort: outcome.reachCutShort } : {}),
      ...(outcome.casesCutShort ? { casesCutShort: outcome.casesCutShort } : {}),
      ...(outcome.askedToEnd ? { askedToEnd: outcome.askedToEnd } : {}),
      ...(outcome.startedAfresh ? { startedAfresh: outcome.startedAfresh } : {}),
      ...(outcome.rules ? { rules: shortened(outcome.rules) } : {}),
      refused: outcome.refused,
      refusedNotListed: outcome.refusedNotListed,
      refusedNotListedMay: outcome.refusedNotListedMay,
      declined: outcome.declined,
      turns: outcome.turns,
      sessions: outcome.sessions,
      ...(outcome.browsers ? { browsers: outcome.browsers } : {}),
      ...(outcome.untried ? { untried: outcome.untried } : {}),
      ...(outcome.sharedSessions ? { sharedSessions: true as const } : {}),
      evidenceMayBeAffected: mayBeAffected,
      ...((outcome.siteRefused ?? 0) > 0 ? { siteRefused: outcome.siteRefused } : {}),
      ...((outcome.dialogs ?? 0) > 0 ? { dialogs: outcome.dialogs } : {}),
      ...((outcome.removedFeatureErrors ?? 0) > 0 ? { removedFeatureErrors: outcome.removedFeatureErrors } : {}),
      ...(outcome.changed ? { changed: outcome.changed } : {}),
    },
  };
}

/** Where, in a word, something begins that a renderer may draw as a link by itself: a scheme, an address written without one, or an e-mail address. */
const LINKABLE = /[A-Za-z][A-Za-z0-9+.-]*:(?=[^\s:])|www\.|[A-Za-z0-9._%+-]+@(?=[^\s@])|[A-Za-z0-9-]+\.[A-Za-z]{2}/i;
const escaped = (words: string): string => words.replace(/[\\`*_[\]~]/g, "\\$&").replace(/</g, "&lt;");

/** A word as code, between more backticks than it holds in a row: nothing inside is read as markup, and no renderer draws a link in it. */
const asCode = (word: string): string => {
  const fence = "`".repeat(Math.max(0, ...(word.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = word.startsWith("`") || word.endsWith("`") ? " " : "";
  return `${fence}${pad}${word}${pad}${fence}`;
};

/**
 * One line of a table or a list: no line breaks, no cell breaks, and nothing that starts markup of its own. Much of
 * what is written here is a page's own words (a title, a name, what the agent quoted of it), and a page must not be
 * able to draw a link, a picture or a heading in the report of its own test. The characters markup is made of are
 * written as themselves. A word that a renderer may turn into a link by itself (an address, with its scheme or
 * without, an e-mail address) is written as code from where the address begins: escaping does not hold against every
 * renderer, and code does.
 */
const line = (text: string, most = 600) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, most)
    .split(/([ |])/)
    .map((word) => {
      if (word === " ") return word;
      if (word === "|") return "\\|";
      const found = LINKABLE.exec(word)?.index;
      if (found === undefined) return escaped(word);
      // A backtick before the address would stand against the code's own: the whole word is code then.
      const from = word.slice(0, found).includes("`") ? 0 : found;
      return `${escaped(word.slice(0, from))}${asCode(word.slice(from))}`;
    })
    .join("");
/** A picture of the test's, by where it is kept under the run's directory. */
const pictureAt = (file: string) => `${EVIDENCE_DIR}/${file}`;
const clock = (ms: number) => `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
const many = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;

/** What something was seen on, in words: only of the devices the website was looked at on. Empty where the test had one device: the whole report is then of that one. */
const seenOn = (ids: readonly string[], devices: AgentSection["devices"]): string =>
  devices.length > 1 ? devices.filter((device) => device.sessions.length > 0 && ids.includes(device.id)).map(deviceWords).join("; ") : "";

const MEASURED: Record<Thing, string> = { pictures: "Pictures measured", movement: "Movement measured", presses: "Presses timed" };
/** Of an answer that holds and rests on what code measured: on how many of the pages opened it was measured. */
function measuredWords({ status, measured = [] }: Check, { pages = [], devices }: AgentSection): string {
  if (status !== "holds" || pages.length === 0) return "";
  const named = ({ id, kind, ...size }: AgentSection["devices"][number]) => (devices.length === 1 ? "" : ` on ${devices.some((other) => other.id !== id && other.kind === kind) ? deviceWords({ kind, ...size }) : kind}`);
  const on = (thing: Thing) => pages.map((of, at) => `on ${of[thing]} of ${at === 0 ? `the ${many(of.opened, "page")} opened` : of.opened}${devices.filter(({ id }) => id === of.device).map(named).join("")}`).join(", and ");
  return measured.map((thing) => ` ${MEASURED[thing]} ${on(thing)}.`).join("");
}

function findingLines(finding: Finding, { checks, devices }: AgentSection): string[] {
  const check = finding.checkId ? checks.find((entry) => entry.id === finding.checkId) : undefined;
  return [
    `### ${finding.id}. ${line(finding.title, 200)}`,
    "",
    `- Kind: ${finding.kind}`,
    ...(seenOn([finding.device], devices) ? [`- Seen on: ${seenOn([finding.device], devices)}`] : []),
    `- Where: ${line(finding.where, 300)}`,
    ...(check ? [`- For: ${line(check.text, 300)}`] : []),
    `- Seen: ${line(finding.seen, 1200)}`,
    finding.picture ? `- Picture, as the browser showed it at step ${finding.seenAt ?? finding.step}: ![finding ${finding.id}](${pictureAt(finding.picture)})` : `- Picture: not collected`,
    ...againLines(finding),
    // The same problem as another browser of the same test saw it: its own look, with its own picture.
    ...(finding.also ?? []).flatMap((also) => [
      `- Also seen${seenOn([also.device], devices) ? ` on: ${seenOn([also.device], devices)}` : " in another browser of this test"}. ${line(also.seen, 700)} Where: ${line(also.where, 300)} ${also.picture ? `Picture, as the browser showed it at step ${also.seenAt ?? also.step}: ![finding ${finding.id}](${pictureAt(also.picture)})` : "Picture: not collected"}`,
      ...againLines({ id: finding.id, again: also.again }, "Second look there"),
    ]),
    "",
  ];
}

/**
 * What a fresh browser session showed of a finding. Both looks are the same agent's, so seeing it twice makes it no
 * more than an observation, and not seeing it again takes nothing back: the first look is still reported.
 */
function againLines(finding: Pick<Finding, "id" | "again">, named = "Second look"): string[] {
  const again = finding.again;
  if (!again) return [`- ${named}: ${SEEN_ONCE}.`];
  const picture = again.picture ? ` Picture, as the fresh browser showed it at step ${again.seenAt ?? again.step}: ![finding ${finding.id}, second look](${pictureAt(again.picture)})` : " Picture of the second look: not collected.";
  if (again.seen) return [`- ${named}: ${SEEN_AGAIN}. The browser was closed and a clean one opened; the agent saw the same problem. ${line(again.note, 700)}${picture}`];
  return [`- ${named}: ${NOT_SEEN_AGAIN}. The browser was closed and a clean one opened; the agent did not see the problem there. It may come and go, or may depend on what was done in the first session. ${line(again.note, 700)}${picture}`];
}

/** A device of the test by its id, in words, whether or not anything was looked at on it. */
const namedIn = (devices: AgentSection["devices"]) => (id: string): string => devices.filter((device) => device.id === id).map(deviceWords).join("") || id;
const FROM: Record<Case["from"], string> = { instructions: "from the instructions", site: "from what the site says", "normal use": "from how it is normally used" };
/** Words of the list of what was tried, for the report: less of them than the record keeps, and where they are cut it shows. */
const inBrief = (words: string, most: number): string => line(cutTo(words.replace(/\s+/g, " ").trim(), most), most);
/** What was tried of one rule, in the agent's words, a line for each case. */
function ruleLines({ id, text, from, cases, why, noWhy, notOn = [] }: Rule, { devices }: AgentSection): string[] {
  const end = (words: string): string => (/[.!?…]$/.test(words) ? words : `${words}.`);
  return [
    `- **${id}** ${end(inBrief(text, 300))}${from === "site" ? " (A rule the site states, added by the agent.)" : ""}`,
    ...cases.map(({ id, tried, expected, from, result, saw, noWhy, findings = [], device }) => {
      const on = device === undefined ? "" : seenOn([device], devices);
      return `  - ${id}, ${result === "problem" ? `a problem (${findings.length > 0 ? `finding ${findings.join(", ")}` : "no finding was recorded for it"})` : noWhy ? NO_WHY[noWhy] : result}${on ? `, on ${on}` : ""}: ${end(inBrief(tried, 300))} Expected, ${FROM[from]}: ${end(inBrief(expected, 300))}${saw === undefined ? "" : ` ${result === "not tried" ? "Why not" : "Seen"}: ${end(inBrief(saw, 600))}`}`;
    }),
    ...(why !== undefined ? [`  - ${isTried({ cases }) ? "No other case" : "Not tried"}: ${end(inBrief(why, 600))}`] : noWhy ? ["  - No try is written down."] : []),
    ...notOn.map((one) => `  - Not recorded as tried on ${placeOf(one, namedIn(devices))}: ${end(inBrief(one.why ?? NO_WHY[one.noWhy ?? "nothing written"], 600))}`),
  ];
}

/** A path, or a placeholder, as code on one line: a page chooses its own paths. */
const inCode = (words: string): string => asCode(words.replace(/\s+/g, " ").slice(0, 200));
const TAKEN: Record<Taken, string> = { answered: "the website answered", error: "the website answered with an error", tried: "tried; no answer was seen, so it may or may not have arrived" };
const requestWords = ({ method, path, status, times = 1 }: SentRequest): string => {
  const answer = status === undefined ? `(${TAKEN.tried})` : status >= 400 ? `answered with an error (${status})` : `answered with ${status}`;
  return `${method}${path === undefined ? "" : ` ${inCode(path)}`}${times > 1 ? `, sent ${times} times, the last ${answer}` : status === undefined ? ` ${answer}` : `, ${answer}`}`;
};
const more = (count: number, most: number): string[] => (count > most ? [`- and ${count - most} more`] : []);

/** What a functional test changed on the website: each account, form and other change with its step and how it was taken. Never a value that was entered. */
function changedLines(changed: Changed | undefined, ruledOut: readonly string[]): string[] {
  if (changed === undefined) return ["Nothing: no page of the website was opened in a browser.", ""];
  if (changedNothing(changed)) return ["Nothing was recorded: the record of what was sent to the website holds no account, no form and no other change.", ""];
  const { accounts, forms, others, byPage, notKnown = [] } = changed;
  const lines: string[] = [];
  if (accounts.length + forms.length + others.length > 0) lines.push("What was sent stays on the website: this test takes back nothing that it sent. That the website answered says that it was reached, not that it did what was asked.", "");
  else lines.push("The record of what the agent sent the website holds no account, no form and no other change.", "");
  // What was held and what was done are never left to stand side by side without a word.
  if (accounts.length + forms.length + others.length > 0 && ruledOut.length > 0) lines.push(`The instructions rule this out: ${ruledOut.map(ruledOutWords).join("; ")}. Code holds the usual buttons and requests for it and cannot know every one, so look here for one that did it all the same.`, "");
  if (accounts.length > 0) lines.push(`Made-up accounts the website was given: ${accounts.length} of the ${WRITE_LIMITS.accounts} a test may use.`, "", ...accounts.map(({ address, step, taken }) => `- ${inCode(address)}, first at step ${step}: ${TAKEN[taken]}.`), "", ...(ruledOut.includes("account") ? [ACCOUNT_LET_THROUGH, ""] : []));
  if (forms.length > 0) lines.push(`Forms sent: ${forms.length}.`, "", ...forms.map(({ step, page, requests }) => `- Step ${step}${page === undefined ? "" : `, on ${inCode(page)}`}: ${requests.slice(0, 5).map(requestWords).join("; ")}${requests.length > 5 ? `; and ${requests.length - 5} more` : ""}.`), "");
  if (others.length > 0) lines.push(`Other changes the agent's actions sent, such as a basket that a script fills: ${others.reduce((sum, { times = 1 }) => sum + times, 0)}.`, "", ...others.map((one) => `- Step ${one.step}: ${requestWords(one)}.`), "");
  if (byPage.length > 0) lines.push("Sent by the website's own pages, by themselves:", "", ...byPage.slice(0, 10).map(({ method, path, times }) => `- ${method}${path === undefined ? "" : ` ${inCode(path)}`}, ${many(times, "time")}`), ...more(byPage.length, 10), "");
  if (notKnown.length > 0) lines.push(`Whether anything else was changed is not known. ${notKnown.map((why) => NOT_KNOWN[why]).join(" ")}`, "");
  return lines;
}

/** The report a person reads. */
export function renderAgentReport(report: AgentRunReport): string {
  const { agent } = report;
  const result = report.results[0]!;
  const own = agent.findings.filter((finding) => finding.ownRefusal);
  const site = agent.findings.filter((finding) => !finding.ownRefusal);
  const may = agent.refused.filter((request) => request.weight === "may");
  const lines: string[] = [];
  lines.push(`# Website test: ${line(agent.brief.summary, 200) || report.environment.baseUrl}`, "");
  // A test in which the agent never took a turn saw nothing, and its report must not read as if it had: no browser
  // opened, or one opened and the page could not be used (its access was turned away, it runs another commit).
  const began = agent.turns > 0;
  if (began) lines.push(`**AI observations — not independently verified.** An AI agent used the page in a browser and reports what it saw. Nothing below was checked by a second, independent method, so nothing below is a pass or a fail.`, "");
  else lines.push(`**Couldn't start.** ${line(report.stopped ?? "The test did not begin.")} ${agent.sessions === 0 ? "No browser was opened and nothing" : "Nothing"} was looked at, so this report says nothing about the website.`, "");
  if (report.stopped && began) lines.push(`**Couldn't finish.** ${line(report.stopped)} What was seen before that is below; a check that was not reached says nothing about the website.`, "");
  if (agent.reachCutShort) lines.push(`The agent had answered every item when finish was held for that look. It was then asked to look over the rest of the site within reach, and the test ended before that look was done: ${line(agent.reachCutShort, 300)} Its closing words are the ones it gave then; what it recorded after them is below as well.`, "");
  if (agent.casesCutShort) lines.push(`The agent had answered every item when finish was held for its list of what was tried, and the test ended before it was done with that: ${line(agent.casesCutShort, 300)} Its closing words are the ones it gave then; what it recorded after them is below as well.`, "");
  if (agent.askedToEnd && !report.stopped) lines.push(askedToEndWords(agent), "");
  const saidNo = agent.siteRefused ?? 0;
  const functional = report.safeguards?.scope === "functional";
  // In a test that may change the website: an answer beside a check may rest on a step that was refused, which the agent alone would say.
  const notDone = functional ? agent.declined.length : 0;
  if (agent.evidenceMayBeAffected) {
    const count = may.length + agent.refusedNotListedMay;
    if (count > 0) lines.push(`**This run's own limits may have changed what the page showed.** It refused ${many(count, "request")} that the page may depend on (under "Limits this run met"). What is reported below may differ from what a visitor sees, and is not definite.`, "");
    else if ((agent.dialogs ?? 0) > 0 || (agent.removedFeatureErrors ?? 0) > 0) lines.push(`**This run itself may have changed what the page showed.** ${[(agent.dialogs ?? 0) > 0 ? `It answered ${many(agent.dialogs ?? 0, "dialog")} of the page itself` : "", (agent.removedFeatureErrors ?? 0) > 0 ? `${(agent.dialogs ?? 0) > 0 ? "its" : "Its"} browser lacks a feature the page's script used` : ""].filter(Boolean).join(", and ")} (under "Limits this run met"). What is reported below may differ from what a visitor sees, and is not definite.`, "");
    else if (saidNo === 0 && notDone === 0) lines.push(`**This run's own limits may have changed what the page showed.** It stopped something the page did by itself (under "Limits this run met"). What is reported below may differ from what a visitor sees, and is not definite.`, "");
    if (saidNo > 0) lines.push(`**The website refused part of what the page asked for.** It answered ${many(saidNo, "request")} for data with 403 Forbidden, as a website may answer an automated browser. What is reported below may differ from what a visitor sees, and is not definite.`, "");
  }
  if (notDone > 0) lines.push(`**This run's own limits may have changed what the page showed.** It declined ${many(notDone, "action")} of the agent (under "Limits this run met"), and what would have followed is not tested. What is reported below may differ from what a visitor sees, and is not definite.`, "");
  lines.push(`Tested: ${report.environment.baseUrl}${report.environment.startPath ?? ""}`, "");
  // A device nothing was looked at on is said before the answers are read: they say nothing of it.
  for (const { short, why } of unseenWords(agent)) lines.push(`**${short}** ${why}`, "");

  lines.push("## What was asked", "");
  for (const text of agent.instructions.trim().split("\n")) lines.push(`> ${text.replace(/</g, "&lt;")}`);
  lines.push("");
  const limits = [agent.brief.stayOnStartPage ? "stay on the page it started on" : "", agent.brief.noFormSubmission ? "submit no form" : "", ...agent.brief.otherLimits.map((limit) => line(limit, 200))].filter(Boolean);
  if (limits.length > 0) lines.push(`Limits read from the instructions: ${limits.join("; ")}.`, "");
  // What stopped something the writer may have wanted, or let through what they did not, is said with the words it rests on.
  // No code knows every button and every address, and it is not said that it does.
  const { ruledOut = [] } = agent.brief;
  if (ruledOut.length > 0) lines.push(`Ruled out, as the instructions were read: ${ruledOut.map(({ what, words }) => `${ruledOutWords(what)}${words === undefined ? "" : ` ("${line(words, 300)}")`}`).join("; ")}. Code holds the usual buttons and requests for this, and cannot know every one.`, "");
  if (agent.brief.ruledOutUnfound) lines.push(`The words named for this were not found in the instructions, and it was taken as ruled out all the same: ${agent.brief.ruledOutUnfound.map(ruledOutWords).join("; ")}.`, "");
  if (agent.brief.ruledOutPerhaps) lines.push(`The instructions may also rule this out, in a case or in part. Code did not hold it, and the agent was told so: ${agent.brief.ruledOutPerhaps.map(ruledOutWords).join("; ")}.`, "");
  // The ban was read and kept whether or not forms are ruled out: said as held back only where one was.
  if (agent.brief.noLookups) {
    const held = agent.lookupsHeld ?? 0;
    const read = "before the test began, the instructions were read as ruling out searching, sorting or filtering.";
    lines.push(held > 0 ? `Forms that look something up (a search, a sort, a filter) were held back: ${read} ${held === 1 ? "1 was" : `${held} were`} refused.` : `Forms that look something up (a search, a sort, a filter) would be held back: ${read}`, "");
  }
  if (agent.brief.noFormSubmission && (agent.lookups ?? 0) > 0) lines.push(`Forms that only look something up (a search, a sort, a filter) were let through under that limit: ${agent.lookups === 1 ? "1 was" : `${agent.lookups} were`} sent.`, "");
  if (agent.brief.cookies) lines.push(`How to answer a cookie notice, as read from the instructions: ${agent.brief.cookies.map(({ answer, words }) => `${COOKIE_WORDS[answer]}${words === "" ? "" : ` ("${line(words, 300)}")`}`).join("; ")}. Code did not check whether it was answered so.`, "");
  for (const device of agent.devices) if (notAsAskedWords(device)) lines.push(notAsAskedWords(device)!, "");
  if (agent.brief.devicesLeftOut) lines.push(devicesLeftOutWords(agent.brief.devicesLeftOut), "");
  const partly = notOnEachWords(agent);
  if (partly) lines.push(partly, "");
  const untried = cookiesWords(agent);
  if (untried) lines.push(untried, "");
  // These are code's own words, every one of them: nothing in them is cut.
  for (const words of [...readingWords(agent), ...(agent.untried ?? [])]) lines.push(line(words, Infinity), "");
  if (agent.sharedSessions) lines.push(SHARED_SESSIONS, "");
  for (const unclear of agent.brief.unclear) lines.push(`Read one way where the instructions allow more than one: ${line(unclear, 400)}`, "");

  lines.push("## Checklist", "");
  if ((agent.brief.checksLeftOut ?? 0) > 0) lines.push(leftOutWords(agent.brief.checksLeftOut ?? 0), "");
  // What several browsers said of one check stands in one note. The agents' words in it are cut where it is put together (`mergeOutcomes`), so that no sentence of the run's own is lost here.
  const noteMost = agent.browsers ? Infinity : 700;
  /** A note with the agent's words in it cut, and never the sentence that the run put at its end. */
  const noted = (note: string): string => {
    const own = runsOwnIn(note);
    return [line(note.slice(0, note.length - own.length), noteMost), line(own, own.length)].filter(Boolean).join(" ");
  };
  lines.push("| | Asked | Result | What the agent saw |", "|---|---|---|---|");
  for (const check of agent.checks) {
    const about = check.findings.length > 0 ? ` (finding ${check.findings.join(", ")})` : "";
    // One browser of several may have met a problem with an item that another was to answer and did not get to.
    const met = agent.browsers ? site.filter((finding) => finding.checkId === check.id || check.findings.includes(finding.id)).map((finding) => finding.id) : [];
    const saw = check.status === "not checked" ? `The agent did not get to this.${met.length > 0 ? ` A problem with it was recorded (finding ${met.join(", ")}).` : ""}` : `${noted(check.note)}${about}${seenOn(check.devices ?? [], agent.devices) ? ` Seen on: ${seenOn(check.devices ?? [], agent.devices)}.` : agent.devices.length > 1 ? " Seen on: not said." : ""}`;
    const gaps = gapsOf(check, agent.brief.cookies, agent.devices).map(({ answer, on }) => `, and ${AFTER[answer]} as not asked for ${on}`).join("");
    const read = check.askedOnly ? ` (Read from the instructions as asked for ${placeWords(check, agent.brief.cookies, agent.devices)} alone${gaps}.)` : "";
    const rules = (agent.rules ?? []).filter((rule) => rule.checkId === check.id);
    // An item the agent did not get to says that already.
    const tried = check.status === "not checked" && !rules.some(isTried) ? "" : triedWords(rules, (words) => inBrief(words, 200), namedIn(agent.devices));
    lines.push(`| ${check.id} | ${line(check.text, 400)}${read} | ${wordsOf(check)} | ${saw}${measuredWords(check, agent)}${tried === "" ? "" : ` ${tried}`} |`);
  }
  lines.push("");

  lines.push("## Findings", "");
  if (!began) lines.push("None: nothing was tested.", "");
  else if (site.length === 0 && own.length > 0) lines.push(`The agent recorded nothing as a problem with the website itself. ${many(own.length, "thing")} it saw ${own.length === 1 ? "is" : "are"} listed below as put down to this run's own limits: whether the website has a fault there could not be told.`, "");
  else if (site.length === 0) lines.push(agent.checks.some((check) => check.status === "not checked" || check.status === "could not tell") || report.stopped ? "The agent recorded no problem with the website. Not everything asked for was checked, so this is not a finding that there is none." : "The agent recorded no problem with the website.", "");
  for (const finding of site) lines.push(...findingLines(finding, agent));

  if (own.length > 0) {
    lines.push("## Put down to this run's limits, not to the website", "");
    lines.push("What follows was seen on the page. For each, this run itself refused a request the page made; code confirmed the refusal. A visitor's browser sends that request, so a visitor may not see any of it. Whether the website has a fault there could not be told.", "");
    for (const finding of own) {
      const lines_ = findingLines(finding, agent);
      const cause = finding.ownRefusalTied
        ? "- Cause: tied to the run's own refusal by code: the picture's own request was one this run refused."
        : "- Cause: put down to the run's own refusal by the agent. Code confirmed that the request was refused, not that it explains what was seen.";
      lines.push(...lines_.slice(0, -1), cause, "");
    }
  }

  if (agent.rules?.length) {
    lines.push("## What was tried", "", "What the agent wrote down of each rule: what it did, what should have happened, and what it saw. These are its own words, and code did not check them.", "", ...agent.rules.flatMap((rule) => ruleLines(rule, agent)), "");
  }

  if (functional) lines.push("## What this test changed on the website", "", ...changedLines(agent.changed, ruledOut.map(({ what }) => what)));

  lines.push("## Limits this run met", "");
  if (agent.refused.length === 0 && agent.declined.length === 0 && saidNo === 0 && (agent.dialogs ?? 0) === 0 && (agent.removedFeatureErrors ?? 0) === 0) lines.push("None: the run refused no request and declined no action.", "");
  if (saidNo > 0) lines.push(`The website answered ${many(saidNo, "request")} for data with 403 Forbidden (sent on or just after an action of this run, or by the page itself). The test went on; what those answers would have shown is missing from what the agent saw.`, "");
  if ((agent.dialogs ?? 0) > 0) lines.push(`${DIALOG_ANSWERED} This happened ${many(agent.dialogs ?? 0, "time")}.`, "");
  if ((agent.removedFeatureErrors ?? 0) > 0) lines.push(`The page's script raised ${many(agent.removedFeatureErrors ?? 0, "error")} that a browser raises for a feature it does not have, and this run's browser takes that feature away (below). That is this run's doing: a visitor's browser has the feature, and what followed from the error on the page may not be what a visitor sees.`, "");
  if (agent.refused.length > 0) {
    const group = (weight: "may" | "unlikely" | "harmless", heading: string) => {
      const of = agent.refused.filter((request) => request.weight === weight);
      if (of.length === 0) return;
      lines.push(`${heading} (${of.length}):`, "");
      for (const request of of.slice(0, 25)) lines.push(`- ${request.method} ${line(request.address, 200)} (${request.resourceType}): ${line(request.why, 200)}`);
      if (of.length > 25) lines.push(`- and ${of.length - 25} more`);
      lines.push("");
    };
    group("may", "Requests refused that may have changed what the page showed");
    group("unlikely", "Requests refused that are unlikely to have changed what the page showed");
    group("harmless", "Requests refused whose answer a page cannot read");
    if (agent.refusedNotListed > 0) {
      const mayToo = agent.refusedNotListedMay > 0 ? ` ${agent.refusedNotListedMay} of them may have changed what the page showed.` : "";
      lines.push(`A further ${many(agent.refusedNotListed, "refused request")} ${agent.refusedNotListed === 1 ? "is" : "are"} counted and not listed.${mayToo}`, "");
    }
  }
  if (agent.declined.length > 0) {
    lines.push(`Actions the run declined to carry out (${agent.declined.length}):`, "");
    for (const declined of agent.declined.slice(0, 25)) lines.push(`- ${declined.step > 0 ? `Step ${declined.step}: ` : ""}${line(declined.words, 300)}`);
    lines.push("");
  }

  // Said of every test: it holds whether or not this page ran into it.
  if (began) lines.push(`In every test, this run's browser is not quite a visitor's: ${REMOVED_FEATURES}`, "");

  lines.push("## How the test ran", "");
  const usd = report.usage?.estimatedUsd;
  lines.push(`- ${report.stopped ? "Stopped before the agent finished" : cutShortWords(agent) ? "Ended before the agent was done," : "The agent finished"} after ${many(agent.turns, "turn")} and ${many(result.steps.length, "action")}, in ${clock(result.durationMs)}.`);
  lines.push(`- Model cost, estimated at list prices: ${usd === undefined ? "Not collected" : `$${usd.toFixed(2)}`}${report.usage ? ` (limit $${report.usage.limits.maxUsd})` : ""}.`);
  const fresh = Math.max(0, agent.sessions - 1);
  lines.push(
    `- Driven by ${report.driver}. ${agent.sessions === 0 ? "No browser was opened." : agent.turns === 0 ? "A browser was opened, and the test did not begin in it." : agent.browsers ? `The test was shared out among ${agent.browsers} browsers at the same time, each with an agent of its own; ${many(agent.sessions, "browser session")} ${agent.sessions === 1 ? "was" : "were"} opened in all.` : fresh === 0 ? "One browser session, kept open for the whole test." : functional ? `One browser session kept open for the test, then ${many(fresh, "fresh session")} opened with nobody signed in.` : `One browser session kept open for the test, then ${many(fresh, "fresh session")} opened from a clean start ${agent.devices.length > 1 || agent.brief.cookies || agent.brief.cleanEach ? "for another device, cookie answer or check the instructions ask one for, or to look again at what was found" : "to look again at what was found"}.`}`,
  );
  if (functional && began) lines.push("- This test may change the website, so it ran in one browser, and no problem was looked at a second time from a clean one: the same steps again would have sent everything twice.");
  // Of several, those the website was looked at through: that nothing was on the others is said at the top.
  const looked = agent.devices.length > 1 ? agent.devices.filter((device) => device.sessions.length > 0) : agent.sessions > 0 ? agent.devices : [];
  if (looked.length > 0) lines.push(`- ${looked.length === 1 ? "Window" : "Windows"}: ${looked.map(deviceWords).join("; ")}.`);
  const named = looked.flatMap((device) => device.models ?? []);
  if (looked.some((device) => device.kind === "phone")) lines.push(`- A phone here is a window of a phone's size in the same browser, which names a common phone (${PHONE_NAME}) and its touch screen to the website. It is pressed and scrolled as with a mouse, and what is pressed is told of a finger as well. No real phone was used, and no other browser.${named.length > 0 ? ` The instructions name ${named.map((model) => line(model, 80)).join(", ")}: not used.` : ""}`);
  if (agent.summary) lines.push("", "The agent's closing words (informational; nothing above is decided from them):", "", `> ${line(agent.summary, agent.browsers ? 4_000 : 1500)}`);
  return `${lines.join("\n")}\n`;
}
