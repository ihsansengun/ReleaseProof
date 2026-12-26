/**
 * What a run is doing while it does it, for someone watching: a line for each
 * thing that actually happened, and a picture of the browser after each step.
 *
 * Every event is written by code at the moment the thing it records
 * happened. Nothing here is made up to show progress, and nothing here is a
 * verdict: a scenario's end is reported with the verdict its own attempt got,
 * which a repeat, a confirmation or an escalation may still change. The run's
 * report stays the only record of results.
 *
 * It leaves the machine, so it is kept clean and small:
 *
 *   - a value the executor typed or chose is written only where code decided it
 *     may be shown (`shown` on the step: a search term, the name of a thing, an
 *     option, never a secret, test account data or personal details). Every
 *     other step names the tool and the element it acted on, never the text it
 *     entered, and where the executor's own words repeat such a value, the
 *     value reads {{typed}};
 *   - every text is passed through the session's vault, so a secret the page
 *     or the executor repeated is replaced by its placeholder;
 *   - a page is named by its path alone, without its query;
 *   - a picture is covered as the run's step pictures are (`capture.ts`): every
 *     password, card and one-time-code field, and every field a secret was
 *     typed into. When a field cannot be covered, no picture is written;
 *   - there are limits on events, on each line, on pictures and their bytes.
 *     Past one, what is left out is counted, never written in part.
 *
 * Writing it never stops or fails the run: once a write fails, nothing more
 * is written.
 */
import { appendFileSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { StepFailure } from "./schema.ts";
import { scrubStrings, withheldScrubber } from "./secrets.ts";

export const LIVE_LIMITS = {
  /** Events written in one run. With the longest line, the file stays well under what a reader takes (8 MiB). */
  events: 1_500,
  /** The longest event line, in bytes. A longer one is left out. */
  lineBytes: 4_000,
  /** Scenarios named in the plan event. */
  planned: 12,
  /** The longest free text in an event: a rationale, a reason, a description. */
  text: 300,
  /** Pictures written in one run. */
  frames: 400,
  /** The largest picture, in bytes. */
  frameBytes: 300_000,
  /** All pictures of one run together, in bytes. */
  frameBytesTotal: 60_000_000,
} as const;

/** What a value the executor typed or chose reads as, wherever its own words, or the page, repeat it. */
export const TYPED = "{{typed}}";

/** Values shorter than this are left as they are: they would be found inside ordinary words. */
export const MIN_TYPED = 4;

/** Text with each of `values` (longest first, in any case) replaced by TYPED. */
export function typedHidden(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of [...values].filter((v) => v.length >= MIN_TYPED).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), TYPED);
  }
  return out;
}

/** Which attempt of a scenario a step belongs to. */
export type LiveAttempt = "first" | "repeat" | "escalation" | "discovery";

export type LiveEvent =
  /** A stage of the run began or ended. `failed`: it ended with an error. */
  | { kind: "stage"; stage: string; state: "started" | "ended"; seconds?: number; failed?: boolean }
  /** A page the discovery read, as the view of `as` (an anonymous visitor or an account). */
  | { kind: "visit"; as: string; path: string; title: string; frame?: string }
  /** What the analysis found in the criteria. Counts only: the questions themselves are in the report. */
  | { kind: "analysis"; requirements: number; questions: number; assumed: number; waiting: number }
  /**
   * The scenarios planned, each with whether it will run. `questionsSetAside`: how many of the questions the analysis
   * event counted were set aside because no planned scenario depends on them (`Analysis.setAsideQuestions`), so that
   * they are not waiting for an answer after all. Absent when none were, and in runs made before questions were set aside.
   */
  | { kind: "plan"; scenarios: { id: string; title: string; status: "runnable" | "blocked" | "deferred"; why?: string; checks: number }[]; questionsSetAside?: number }
  /** An attempt of a scenario began. */
  | { kind: "scenario"; state: "started"; scenario: string; title: string; attempt: LiveAttempt }
  /** An attempt of a scenario ended, with the verdict that attempt got. Not final: see the file comment. */
  /** `executorReason`: the executor's own words, when it ended the scenario itself. See `ScenarioResult.executorReason`. */
  | { kind: "scenario"; state: "ended"; scenario: string; attempt: LiveAttempt; verdict: string; reason: string; executorReason?: string }
  /**
   * One step the executor took. `target`: what it acted on, never what it typed. `note`: the first line of what the
   * tool answered, for a step that failed, and `failure` what kind of failure it met. `rationale`: the executor's own
   * words for why it took the step. `shown` and `value`: for a fill or select step whose value code decided may be
   * shown, the value it entered. Absent for every other step: the value is hidden. `box`: where the element the step
   * acted on or read lies in `frame`, in CSS pixels from the top left of the viewport the frame shows, measured after
   * the action, just before the frame was taken. Only with a frame, and only when that element was still in the page,
   * shown, and at least partly within the viewport; a place and a size, never anything the element shows. `browser`: in
   * a test that several browsers share at the same time (`agent/team.ts`), which of them took the step, counted from 1:
   * the steps of all of them are in the one log, as they were told, one after another. Absent where there is one browser, and
   * nothing for a reader that does not know it to mind: each step names its own page, picture and box, as ever.
   */
  | {
      kind: "step";
      scenario: string;
      attempt: LiveAttempt;
      step: number;
      tool: string;
      target?: string;
      ok: boolean;
      note?: string;
      failure?: StepFailure;
      rationale?: string;
      path?: string;
      frame?: string;
      box?: { x: number; y: number; width: number; height: number };
      shown?: true;
      value?: string;
      browser?: number;
    }
  /** One planned comparison was made, by code, against the expectation fixed in the plan. */
  | { kind: "check"; scenario: string; attempt: LiveAttempt; check: string; description: string; matched: boolean; expected: string; observed: string }
  /** The run ended. `stopped`: why it ended early, when it did. */
  | { kind: "ended"; stopped?: string };

const clip = (text: string, max: number = LIVE_LIMITS.text) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The longest path that `livePath` has judged (`kept`): a longer one is not judged, and reads as nothing. */
const PATH_JUDGED = 1_000;

/**
 * A path without its query or fragment, clipped. Never the address of another site. `kept`, when given, is what is
 * kept of the whole path, before it is clipped: a part cut short by the clip could no longer be told for what it is.
 * A path longer than 1,000 characters is then not judged, and reads "/…": judging it could take very long.
 */
export function livePath(address: string, origin?: string, kept?: (path: string) => string): string | undefined {
  try {
    const url = new URL(address, origin ?? "http://application.invalid");
    if (origin !== undefined && url.origin !== new URL(origin).origin) return undefined;
    if (kept === undefined) return clip(url.pathname, 200);
    return url.pathname.length > PATH_JUDGED ? "/…" : clip(kept(url.pathname), 200);
  } catch {
    return undefined;
  }
}

export class LiveLog {
  readonly dir: string;
  private seq = 0;
  private frameCount = 0;
  private frameBytes = 0;
  /** Pictures named so far, taken back ones included: a name is never given twice. */
  private framesNamed = 0;
  /** The size of each picture kept, by its name, so that one can be taken back (`unframe`). */
  private readonly frameSizes = new Map<string, number>();
  private broken = false;
  /** What the limits left out. */
  readonly leftOut = { events: 0, frames: 0 };
  /** Takes the withheld values out of a text (`withhold`). */
  private scrub: ((text: string) => string) | undefined;
  private withheld: string[] = [];

  constructor(dir: string) {
    this.dir = dir;
    try {
      mkdirSync(path.join(dir, "frames"), { recursive: true });
    } catch {
      this.broken = true;
    }
  }

  /**
   * Values never written, in any of their forms (`secretForms`), whatever part of the engine gives them: every text of
   * every later event, keys and values, has them replaced, before it is clipped. The run's access secret is one.
   */
  withhold(values: readonly string[]): void {
    const added = values.filter((value) => value !== "" && !this.withheld.includes(value));
    if (added.length === 0) return;
    this.withheld.push(...added);
    this.scrub = withheldScrubber(this.withheld);
  }

  /**
   * Writes one event. Clips its free text; leaves it out whole when it is still too long, or past the limit. Whether
   * it was written: a picture it names that was not is taken back (`unframe`).
   */
  emit(event: LiveEvent): boolean {
    if (this.broken) return false;
    if (this.seq >= LIVE_LIMITS.events) {
      this.leftOut.events += 1;
      return false;
    }
    // Scrubbed before it is clipped: a clip could otherwise leave part of a withheld value.
    const shown = this.scrub === undefined ? event : scrubStrings(event, this.scrub);
    const line = `${JSON.stringify({ seq: this.seq + 1, at: new Date().toISOString(), ...clipped(shown) })}\n`;
    if (Buffer.byteLength(line) > LIVE_LIMITS.lineBytes) {
      this.leftOut.events += 1;
      return false;
    }
    try {
      appendFileSync(path.join(this.dir, "events.jsonl"), line);
      this.seq += 1;
      return true;
    } catch {
      this.broken = true;
      return false;
    }
  }

  /**
   * Keeps a picture and gives back its name, to be put in the event it belongs to. Written whole under a
   * temporary name and then renamed, so that a reader never finds it half written.
   */
  frame(picture: Buffer | undefined): string | undefined {
    if (this.broken || picture === undefined) return undefined;
    if (this.frameCount >= LIVE_LIMITS.frames || picture.length > LIVE_LIMITS.frameBytes || this.frameBytes + picture.length > LIVE_LIMITS.frameBytesTotal) {
      this.leftOut.frames += 1;
      return undefined;
    }
    const name = `${this.framesNamed + 1}.jpg`;
    try {
      const file = path.join(this.dir, "frames", name);
      writeFileSync(`${file}.part`, picture);
      renameSync(`${file}.part`, file);
    } catch {
      this.broken = true;
      return undefined;
    }
    this.framesNamed += 1;
    this.frameCount += 1;
    this.frameBytes += picture.length;
    this.frameSizes.set(`frames/${name}`, picture.length);
    return `frames/${name}`;
  }

  /**
   * Takes back a picture `frame` kept, when the event that was to name it was not written: no picture stays that no
   * event names, to count toward the limits on pictures. Its place under the limits is given back; its name is not
   * given again. A picture that cannot be removed stays, and is still counted.
   */
  unframe(name: string): void {
    const size = this.frameSizes.get(name);
    if (size === undefined) return;
    try {
      unlinkSync(path.join(this.dir, name));
    } catch {
      return;
    }
    this.frameSizes.delete(name);
    this.frameCount -= 1;
    this.frameBytes -= size;
    this.leftOut.frames += 1;
  }
}

/** The event with each free text clipped. */
function clipped(event: LiveEvent): LiveEvent {
  switch (event.kind) {
    case "visit":
      return { ...event, title: clip(event.title, 120) };
    case "plan":
      return { ...event, scenarios: event.scenarios.slice(0, LIVE_LIMITS.planned).map((s) => ({ ...s, title: clip(s.title, 120), ...(s.why === undefined ? {} : { why: clip(s.why, 160) }) })) };
    case "scenario":
      return event.state === "started"
        ? { ...event, title: clip(event.title, 160) }
        : { ...event, reason: clip(event.reason), ...(event.executorReason === undefined ? {} : { executorReason: clip(event.executorReason) }) };
    case "step":
      return {
        ...event,
        ...(event.target === undefined ? {} : { target: clip(event.target, 160) }),
        ...(event.value === undefined ? {} : { value: clip(event.value, 120) }),
        ...(event.note === undefined ? {} : { note: clip(event.note) }),
        ...(event.rationale === undefined ? {} : { rationale: clip(event.rationale) }),
      };
    case "check":
      return { ...event, description: clip(event.description), expected: clip(event.expected, 120), observed: clip(event.observed, 120) };
    case "ended":
      return event.stopped === undefined ? event : { ...event, stopped: clip(event.stopped) };
    default:
      return event;
  }
}
