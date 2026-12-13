import type { Step } from "../schema.ts";
import { captureStep } from "./capture.ts";
import { runTool, type Session } from "./tools.ts";

export type ReplayLimits = {
  /**
   * The one origin the page may be on. The request filter does not see every
   * way a page gets elsewhere (a redirect the browser follows after a first
   * one, another window writing into it), so where the page is is checked
   * here, before and after every step, together with every address the page
   * committed to in between. No comparison from a step during which the page
   * was elsewhere is kept. A redirect of the page to another origin stops a
   * replay with or without this (`Session.sentAway`).
   */
  confineTo?: string;
  /** Says whether the time allowed has run out. Asked before every step. */
  expired?: () => boolean;
};

type Stray = { origin: string; how: "was on" | "sent to" };

/**
 * Where the page went that it should not have: the origin the application sent it to with a redirect (refused
 * or not, in any session: see `Session.sentAway`), or, in a confined session, the origin it is on if that is not
 * the one it is confined to. A page not yet opened has left nothing.
 */
function strayed(session: Session, confineTo: string | undefined): Stray | undefined {
  if (session.sentAway !== undefined) return { origin: session.sentAway, how: "sent to" };
  if (confineTo === undefined) return undefined;
  // Once elsewhere, always counted: a page that came back is not trusted again.
  if (session.leftTo !== undefined) return { origin: session.leftTo, how: "was on" };
  const address = session.page.url();
  if (address === "about:blank") return session.arrived ? { origin: "a blank page", how: "was on" } : undefined;
  let origin: string;
  try {
    origin = new URL(address).origin;
  } catch {
    origin = "an address that could not be read";
  }
  return origin === confineTo ? undefined : { origin, how: "was on" };
}

/** What a session held before a step: enough to take back everything the step read (`takeBack`). */
export type Held = {
  compared: number;
  observed: number;
  taken: number;
  observations: Session["observations"];
  texts: Session["texts"];
  signals: number;
  errors: number;
};

/** Notes what the session holds before a step, so that what the step reads can be taken back. */
export function holdBefore(session: Session): Held {
  return {
    compared: session.assertionResults.length,
    observed: session.sequenceObservations?.length ?? 0,
    taken: session.steps.length,
    observations: { ...session.observations },
    texts: session.texts ? { ...session.texts } : undefined,
    signals: session.errorSignals?.length ?? 0,
    errors: session.appErrors?.length ?? 0,
  };
}

/**
 * Takes back everything a step read while the page was not on the application under test: its comparisons, the
 * values of a list it recorded as an observation, the numbers and texts it observed and the errors it saw. Its steps
 * stay in the record, each marked as not kept.
 */
export function takeBack(session: Session, held: Held): void {
  session.assertionResults.length = held.compared;
  if (session.sequenceObservations) session.sequenceObservations.length = held.observed;
  session.observations = held.observations;
  session.texts = held.texts;
  if (session.errorSignals) session.errorSignals.length = held.signals;
  if (session.appErrors) session.appErrors.length = held.errors;
  for (const kept of session.steps.slice(held.taken)) kept.summary = "Not kept: the page was not on the application under test during this step.";
}

/**
 * Re-runs recorded tool calls with no model involved. Steps that failed when
 * recorded were dead ends and are skipped. If a step that used to work now
 * fails, the replay stops: the recording no longer fits the application.
 */
export async function replaySteps(session: Session, recorded: Step[], limits: ReplayLimits = {}): Promise<void> {
  const left = ({ origin, how }: Stray, when: string): void => {
    const where = how === "was on" ? `The page was on ${origin.slice(0, 200)} ${when}` : `The application sent the page with a redirect ${when} to ${origin.slice(0, 200)}`;
    session.outcome = {
      kind: "blocked",
      reason: `${where}, not on the application under test (${limits.confineTo ?? new URL(session.baseUrl).origin}). No comparison from that step was kept, and the scenario was stopped.`,
    };
  };
  for (const step of recorded.filter((s) => s.ok)) {
    if (limits.expired?.()) {
      session.outcome = { kind: "stopped", reason: "The run reached its time limit before this scenario finished." };
      return;
    }
    const before = strayed(session, limits.confineTo);
    if (before !== undefined) return left(before, `before ${step.tool}`);
    const held = holdBefore(session);
    const began = Date.now();
    const { ok, output } = await runTool(session, step.tool, step.input);
    const after = strayed(session, limits.confineTo);
    // A picture and a time for the step, where the run collects them. Never of a page that is not the application.
    await captureStep(session, began, after === undefined ? { ok: true } : { ok: false, why: "The page was not on the application under test." });
    if (after !== undefined) {
      // What a step read while the page was somewhere else is not evidence about the application.
      takeBack(session, held);
      return left(after, `during ${step.tool}`);
    }
    if (!ok) {
      session.outcome = {
        kind: "stopped",
        reason: `Replay diverged at ${step.tool} ${JSON.stringify(step.input)}: ${output}`,
      };
      return;
    }
    if (session.outcome) return;
  }
  session.outcome ??= { kind: "stopped", reason: "Recording ended without a finish step." };
}
