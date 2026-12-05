/**
 * One approved check, carried out in a browser that can reach nothing but the
 * target, with every request the engine is shown held by it and let go, one
 * by one, through the network checkpoint, where what it was not shown stops. Design: docs/design/NETWORK-CHECKPOINT.md,
 * "The three parts together".
 *
 * CALLED IN ONE PLACE: by what carries out the approved checks of a remote
 * run that was given signed sets (approved-run.ts). A run that is given none
 * calls nothing here. What a check comes to is reported beside the run's
 * verdict, untrusted, and never raises or lowers it: a remote run reports
 * `verdictsTrusted: false` exactly as before. A test holds a tripwire on both.
 *
 * It puts three parts together and adds one rule of its own:
 *   - the checkpoint (`checkpoint.ts`), opened for the target's origin alone;
 *   - the browser (`isolated.ts`), whose only way out is that checkpoint, and
 *     which is kept from the engine's files and processes. **If it cannot be
 *     had, the check is unverified and nothing is asked of the application.**
 *     There is no other browser to fall back on;
 *   - the check runner (`check.ts`), which sees the browser's requests and
 *     gives each one to the target that it lets go the checkpoint's mark and
 *     **a ticket of its own, good for one request**. The browser can send a
 *     request a second time by itself, with the same header and without a
 *     word to the engine (measured: after an answer that asks for a
 *     password, and after one that says the request timed out). The
 *     checkpoint refuses a used ticket before the application sees it, unless
 *     the engine says it has seen that very request follow from the first
 *     (the browser sent on by an answer), once for each one seen.
 *   - The rule: when the check is over and the browser is ended, what the
 *     checkpoint counted is held against what the runner saw. **Anything
 *     the checkpoint refused that is not the browser's own asking for its
 *     maker's services, anything that failed on the way, more forwarded than
 *     the runner saw, or nothing forwarded where the runner saw something,
 *     makes the check unverified**, whatever it had come to. The browser
 *     sends things no page event shows (measured: a page's speculative
 *     loading of another page); the checkpoint is where those are stopped,
 *     and this is where they are noticed.
 *
 * AND ONE OTHER THING, WHICH CARRIES NO CHECK OUT: `readPagesProtected` opens given pages in the same browser,
 * behind the same checkpoint, to be looked at for the page inventory (inventory.ts), its one caller. Each page is
 * held to what a check with no `act` is held to. No verdict, record or result comes of it, and no run calls it.
 * The same looking is done after one approved check's journey, in the context it ran in, when a remote run is
 * told to (`afterJourney`, below): each page is held to the same rule, and what it does not account for counts
 * against the check too.
 *
 * What it gives back holds numbers and fixed words only. No address, path,
 * header or body of any request is kept, written or printed here. The
 * checkpoint's notes, which hold paths, are read for one thing alone: where
 * the window of a check after a journey does not account for itself, they are
 * matched, in memory, against the requests that check's pages were seen to
 * start (`chargedToReadAlone`), and what comes of that is yes or no. Nothing
 * of them is put in a record, written or printed.
 */
import { X509Certificate } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { carryOutCheck, CHECK_LIMITS, defaultLimitMs, lookAtPage, type CheckOptions, type CheckRecord, type PageLooked, type UnverifiedReason } from "./check.ts";
import { CHECKPOINT_LIMITS, CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES, openCheckpoint, type Checkpoint, type CheckpointNote, type CheckpointOutcome } from "./checkpoint.ts";
import { BROWSER_OWN_NAMES, IsolationRefused, launchIsolatedBrowser, type IsolatedBrowser, type IsolationRefusal } from "./isolated.ts";

export type ProtectedCheckOptions = Omit<CheckOptions, "browser" | "released" | "afterJourney" | "readAfter"> & {
  /**
   * Authorities the application's certificate is verified against at the checkpoint, IN PLACE OF the ones this
   * machine trusts. For an application whose certificate comes from an authority of its owner's, and for tests.
   * It can only narrow whom the checkpoint takes the application to be; there is no way to switch the
   * verification off. Given, it must be one certificate or several, each of which reads as one: anything else
   * (nothing at all, an empty list, text that is no certificate) starts no check, since Node would take some of
   * those for "use the machine's own" and others for "trust nobody" without a word.
   */
  applicationAuthorities?: string | Buffer | (string | Buffer)[];
  /**
   * FOR THE PAGE INVENTORY AFTER AN APPROVED JOURNEY, and nothing else: given by what carries out a remote run's
   * approved checks (approved-run.ts), for the one check the run is told to take an inventory after. The check is
   * carried out exactly as without it. Then, only if its journey ran to its end (every step done, the check verified
   * or failed), time is left, and everything the checkpoint counted for the check is accounted for, each path is
   * opened in the context the journey ran in and looked at with `look`, held to the rule `readPagesProtected` holds
   * a page to (`carryOutProtectedCheck` says how the check is counted then). `read` is told once, when the browser
   * is ended, what came of it: the pages, or why none was opened. It is never told anything of the check's.
   */
  afterJourney?: {
    /** The pages to open, each a static path of the target. */
    readonly paths: readonly string[];
    readonly pageLimitMs: number;
    /** The most all the pages may take together. */
    readonly mostMs: number;
    /**
     * Asked first, when the journey is over: how long is left for everything after it, the inventory and the
     * ending of the check included. What the pages may take is that, less the most the counts are waited on to
     * come to rest and three of the runner's graces (`afterJourneyMs`). Nothing left, and nothing is waited for
     * and no page is opened.
     */
    readonly timeLeftMs: () => number;
    readonly look: (page: PageLooked) => Promise<unknown>;
    readonly read: (answer: { readonly pages: readonly ProtectedPage<unknown>[] } | { readonly notTaken: AfterJourneyNotTaken }) => void;
  };
  /**
   * FOR THE ONE CHECK CARRIED OUT AFTER THIS CHECK'S JOURNEY (a "read", whose `after` names this check), and nothing
   * else: given by what carries out a remote run's approved checks (approved-run.ts), for a journey a read of its
   * set names. Never with `afterJourney`: handed both, the read is not carried out. The journey is carried out
   * exactly as without it; then the read is held to the gate and, if the gate lets it through, carried out in the
   * context the journey ran in, behind the same checkpoint (`carryOutProtectedCheck` says how each is counted).
   * Its record is the `readAfter` of the record this returns; there is none where it was not started.
   */
  readAfter?: {
    /** The read: a check of the kind the runner is handed (what its own limit is worked out of). */
    readonly binding: Parameters<typeof defaultLimitMs>[0];
    /**
     * Asked first, when the journey is over: how long is left for everything after it, the read and its ending
     * included. What the read may take is that, less the most the gate may take and three of the runner's graces
     * (`readAfterMs`), and never more than its own limit. Nothing left: it is not started, and nothing is waited for.
     */
    readonly timeLeftMs: () => number;
  };
};

/**
 * Why no page of an inventory after a journey was opened. The journey did not run to its end; the browser could not
 * be had; a value the journey used was longer than a page's text can be held against
 * (`journey-value-too-long`), or its fixture's answer held more values than are taken from one
 * (`journey-values-too-many`); not enough time was left; or the checkpoint's counts for the check did not come to
 * rest, or did not account for it, so that what the check sent was not known to be over.
 */
type AfterJourneyNotTaken = "journey-not-completed" | "browser-not-had" | "journey-value-too-long" | "journey-values-too-many" | "no-time-left" | "journey-not-accounted-for";

/**
 * What was given as authorities, as certificates and nothing else: every certificate in it, each written out
 * anew from what it was read as. Undefined if any part of it is not a certificate (text before, between or
 * after, a key, something cut short), or if there is none: Node would pass over such parts without a word.
 */
function authoritiesRead(given: unknown): string[] | undefined {
  const list = Array.isArray(given) ? given : [given];
  const read: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string" && !Buffer.isBuffer(entry)) return undefined;
    const text = typeof entry === "string" ? entry : entry.toString("latin1");
    const blocks = text.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]*-----END CERTIFICATE-----/g) ?? [];
    // In text: nothing but certificates and the space between them. Not in text: one certificate, as it is.
    const parts: (string | Buffer)[] = blocks.length > 0 || typeof entry === "string" ? blocks : [entry];
    if (blocks.length > 0 && blocks.reduce((rest, block) => rest.replace(block, ""), text).trim() !== "") return undefined;
    if (parts.length === 0) return undefined;
    for (const part of parts) {
      try {
        read.push(new X509Certificate(part).toString());
      } catch {
        return undefined;
      }
    }
  }
  return read.length > 0 ? read : undefined;
}

/** How many times each thing came about at the checkpoint during the check. Numbers only. */
export type NetworkCounts = Readonly<Record<CheckpointOutcome, number>>;

export type ProtectedCheckRecord = CheckRecord & {
  /** What the checkpoint counted. Absent if no checkpoint was opened. */
  readonly network?: NetworkCounts;
  /**
   * Given `readAfter`: the record of the check carried out after this one's journey, where one was made (it was
   * not, where there was no time for it). Its `network` is what the checkpoint counted in its window, where it had
   * one. Never on a record given without `readAfter`.
   */
  readonly readAfter?: CheckRecord & { readonly network?: NetworkCounts };
};

/** What the checkpoint refused, but the browser's own asking after its maker's services: each makes a check say nothing (`notAccounted`). */
const REFUSED = ["refused-unmarked", "refused-origin", "refused-reused", "refused-upgrade", "refused-malformed"] as const satisfies readonly CheckpointOutcome[];

/**
 * Whether everything the checkpoint counted is accounted for by what the check runner saw. Undefined if so;
 * otherwise the reason the check says nothing.
 *
 * Refused, and not the browser's own asking after its maker's services: something reached the checkpoint that
 * the engine had not let go, that came a second time on a ticket, or that was for somewhere nobody knows.
 * Failed on the way: an answer was not had whole. More forwarded than seen, or none forwarded where some were
 * seen: what went through is not what the runner saw go. (Fewer forwarded than seen is a request the browser
 * gave up before sending. It cannot stand in for one the engine did not see: every forwarding is of a ticket
 * the engine made for a request it saw, used once, and once more for each request it saw follow from that one.)
 */
export function notAccounted(counts: NetworkCounts, requestsSeen: number): "request-not-accounted" | "request-failed" | undefined {
  for (const outcome of CHECKPOINT_OUTCOMES) if (!Number.isSafeInteger(counts[outcome]) || counts[outcome] < 0) return "request-not-accounted";
  if (counts["refused-unmarked"] + counts["refused-origin"] + counts["refused-reused"] + counts["refused-upgrade"] + counts["refused-malformed"] > 0) return "request-not-accounted";
  if (!Number.isSafeInteger(requestsSeen) || counts.forwarded > requestsSeen || (counts.forwarded === 0 && requestsSeen > 0)) return "request-not-accounted";
  if (counts["upstream-failed"] > 0) return "request-failed";
  return undefined;
}

/** A request a page of a check after a journey was seen to start, as the runner hands it on (check.ts, `CheckOptions.readAfter`). */
type StartedByRead = NonNullable<Parameters<NonNullable<CheckOptions["readAfter"]>["recorded"]>[1]>[number];

/**
 * Whether a read's window, which does not account for itself, is charged to the read alone: the read is held to it
 * as always, and the journey is held to everything counted less it. The owner's decision D4 of 5 December 2026
 * (docs/design/READ-AFTER-JOURNEY.md, "Accounting" in d): only where the engine can establish that what is against
 * the window is the read's, and could not have changed what the application holds. Yes only where all of these
 * hold; otherwise the window stays on the journey too.
 *   1. The read was started: the gate let it through, its watch was made, and it has a record (`read.started`).
 *   2. Nothing in the window can have reached the application unaccounted for. Every count is a whole number, none
 *      failed on the way, and with its refusals left aside the window accounts for itself by `notAccounted`'s own
 *      rule (no more forwarded than the read saw, and some where it saw some). What is against it is refusals, and
 *      a refused request never reached the application.
 *   3. Each of those refusals is the read's, by what was seen. `notes` are the checkpoint's notes of the window, and
 *      must be all of them: as many of each outcome (but the browser's own asking) as the window counts. Every
 *      request forwarded or refused in the window is then matched, one to one, with a request a page of the read's
 *      was seen to start (`read.seen`): the same method, the same origin (the target's, or, for a note's `other`, any
 *      other), the same path, and a query on both or on neither. The forwarded take theirs first, so that no request
 *      seen stands for two. A note the checkpoint did not keep as the request came (its method or path kept as `?`,
 *      a path as long as one is cut to, a tunnel asked for, which it keeps as `CONNECT` and `/`) matches nothing. Nor
 *      does a refused socket (`refused-upgrade`) or a request no page makes (`refused-malformed`): neither is ever
 *      shown to the engine as a request a page started, and the checkpoint may keep `/` for its path, so a match
 *      could only be a likeness. Nothing is matched by a ticket, a query's text or a time: two requests alike in all
 *      that is compared are not told apart.
 * Pure: it reads what it is handed and keeps nothing.
 */
export function chargedToReadAlone(window: NetworkCounts, notes: readonly CheckpointNote[], origin: string, read: { readonly started: boolean; readonly requestsSeen: number; readonly seen: readonly StartedByRead[] }): boolean {
  // 1. The read was started.
  if (read.started !== true) return false;
  // 2. Nothing that could have reached the application unaccounted for: every count is a refusal's.
  for (const outcome of CHECKPOINT_OUTCOMES) if (!Number.isSafeInteger(window[outcome]) || window[outcome] < 0) return false;
  if (window["upstream-failed"] !== 0) return false;
  const refusalsAside = Object.fromEntries(CHECKPOINT_OUTCOMES.map((outcome) => [outcome, (REFUSED as readonly string[]).includes(outcome) ? 0 : window[outcome]])) as NetworkCounts;
  if (notAccounted(refusalsAside, read.requestsSeen) !== undefined) return false;
  // 3. Each refusal matched, one to one, with a request a page of the read's was seen to start.
  const dealt = notes.filter((note) => note.outcome !== "refused-browser-own");
  for (const outcome of CHECKPOINT_OUTCOMES) if (outcome !== "refused-browser-own" && dealt.filter((note) => note.outcome === outcome).length !== window[outcome]) return false;
  const left = new Map<string, number>();
  for (const one of read.seen) {
    const key = keyOf(one.method, one.origin === origin ? origin : "other", one.path, one.query);
    if (key !== undefined) left.set(key, (left.get(key) ?? 0) + 1);
  }
  const matched = (note: CheckpointNote): boolean => {
    if (note.outcome === "refused-upgrade" || note.outcome === "refused-malformed") return false;
    const key = keyOf(note.method, note.origin, note.path, note.query);
    const there = key === undefined ? 0 : (left.get(key) ?? 0);
    if (there === 0) return false;
    left.set(key!, there - 1);
    return true;
  };
  return dealt.filter((note) => note.outcome === "forwarded").every(matched) && dealt.filter((note) => (REFUSED as readonly string[]).includes(note.outcome)).every(matched);
}

/**
 * What a request is compared by: its method, origin, path and whether it had a query, as the checkpoint keeps
 * them. Undefined for what is not kept as it came (a method or a path not plain, which the checkpoint keeps as
 * `?`; a tunnel, which it keeps as `CONNECT` and `/`) or may have been cut (a path as long as the longest the
 * checkpoint keeps).
 */
function keyOf(method: string, origin: string, path: string, query: boolean): string | undefined {
  if (!/^[A-Z]{1,16}$/.test(method) || method === "CONNECT" || !/^\/[\x21-\x7e]*$/.test(path) || path.length >= CHECKPOINT_LIMITS.path) return undefined;
  return JSON.stringify([method, origin, path, query === true]);
}

/**
 * The three parts every use of this file starts from, put together and not yet started: the checkpoint for the
 * target's origin, the browser behind it, and what the runner is handed to let requests go by. Nothing is opened
 * until `browser` is asked for. `started` is the starting, once it has begun (it is waited for before anything
 * is tidied up); `checkpoint` is the checkpoint, once one was opened; `endBrowser` ends the browser alone, so
 * that what the checkpoint has counted by then is all there will be; `tidy` ends whatever has been started, and
 * asked more than once does what is left to do.
 */
function protectedBrowser(baseUrl: string, applicationAuthorities: ProtectedCheckOptions["applicationAuthorities"]) {
  let directory: string | undefined;
  let checkpoint: Checkpoint | undefined;
  let isolated: IsolatedBrowser | undefined;
  /** The starting of the browser, once it has begun: it is waited for before anything is tidied up. */
  let starting: Promise<unknown> | undefined;
  /** The runner's answer to "have you seen this request follow from the one you let go on this ticket?". Until it has one, no. */
  let seenToFollow: (asked: { ticket: string; method: string; origin: string; target: string }) => Promise<boolean> = async () => false;
  /** Ends whatever has been started. Asked more than once, it does what is left to do. */
  const tidy = async () => {
    const [browser, door, written] = [isolated, checkpoint, directory];
    await browser?.close().catch(() => {});
    await door?.close().catch(() => {});
    if (written !== undefined) await rm(written, { recursive: true, force: true }).catch(() => {});
  };
  const start = async (): Promise<Browser> => {
    // Nothing is started where the application could not be verified as the note says it is: with authorities
    // that do not read as certificates, or on a machine told to verify no certificate at all (which the
    // checkpoint does not heed, and the engine's own setup call would).
    const authorities = applicationAuthorities === undefined ? undefined : authoritiesRead(applicationAuthorities);
    if (applicationAuthorities !== undefined && authorities === undefined) throw new Error("the authorities given for the application are not certificates");
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("this machine is told to verify no certificate");
    const origin = new URL(baseUrl).origin;
    directory = await mkdtemp(path.join(tmpdir(), "rp-check-"));
    const socket = path.join(directory, "c.sock");
    checkpoint = await openCheckpoint({
      origins: [origin],
      listen: { path: socket },
      singleUse: { again: (asked) => seenToFollow(asked) },
      browserOwn: BROWSER_OWN_NAMES,
      ...(authorities === undefined ? {} : { upstreamCa: authorities }),
    });
    isolated = await launchIsolatedBrowser({ checkpointSocket: socket, keyPin: checkpoint.keyPin });
    return isolated.browser;
  };
  const browser = (): Promise<Browser> => {
    const begun = start();
    starting = begun.catch(() => {});
    return begun;
  };
  const released: NonNullable<CheckOptions["released"]> = {
    header: CHECKPOINT_MARK_HEADER,
    // Read when a request is let go, which is after the checkpoint has been opened.
    mark: () => checkpoint!.mark,
    followed: (seen) => void (seenToFollow = seen),
  };
  return { browser, released, started: () => starting, checkpoint: () => checkpoint, endBrowser: async () => void (await isolated?.close().catch(() => {})), tidy };
}

/**
 * Carries out one approved check in a browser that can reach nothing but the target. Never throws for anything
 * the application, the binding or the machine does: every such thing is an outcome.
 *
 * WITH `afterJourney`, the check is carried out the same way, and its record is made by the same code. What is
 * added comes after the record is made:
 *   - Where the values the journey used cannot all be held against a page's text, no page is opened and nothing is
 *     waited for (`journey-value-too-long`, `journey-values-too-many`).
 *   - How long is left is asked first (`afterJourneyMs`). With nothing left, no page is opened and nothing is waited for.
 *   - Then the checkpoint's counts are waited on to come to rest: to count nothing more (but the browser's own asking
 *     after its maker's services) for `JOURNEY_QUIET.quietMs`, for `JOURNEY_QUIET.mostMs` at most. Only if they do,
 *     and they account for the check (`notAccounted`), is the first page opened. This is a gate for the pages, and
 *     nothing more: the check is not held to those counts.
 *   - The check is held, as without an inventory, to everything the checkpoint counted by the time the browser was
 *     ended, LESS what each page of the inventory accounted for on its own: each page's counts (what was counted
 *     from its opening to the next page's, or to the browser's end) are taken off the check's where `notAccounted`
 *     finds nothing against them, whatever else stopped that page (a write it was kept from sending, an answer of an
 *     error), and left on the check where it finds something. With no page opened, nothing is taken off.
 * So an inventory can never give a check a verdict, and can take one away: what a page sends or has refused that it
 * cannot account for counts against the check too, as does anything refused or failed that the browser sends for
 * the check after its counts came to rest (it falls in some page's counts, which then do not account for
 * themselves). Where the inventory accounts for everything, the check's record is what it would be without one.
 * Nothing reaches the application either way. `network` in the record is the counts the check was held to.
 *
 * WITH `readAfter` (and no `afterJourney`), the journey is carried out the same way, and its record is made by the
 * same code; then the check after it is held to the runner's gate and, if it passes, carried out in the journey's
 * context (check.ts, `CheckOptions.readAfter`). What is added here:
 *   - Its time: what `readAfter.timeLeftMs` says is left once the journey is over, less what the gate and the
 *     endings may take (`readAfterMs`). With nothing left it is not started and has no record.
 *   - The gate's fourth question: the checkpoint's counts, waited on to come to rest as for an inventory, account
 *     for the journey. Where they do, the read's window starts at them.
 *   - The read is held to its window: what was counted from there to the browser's end. Its record's `network` is
 *     that window, and it loses a verdict where `notAccounted` finds something against it.
 *   - The journey is held to everything counted, LESS the window where the window accounts for itself.
 *   - Where it does not, the window is charged to the read alone (the owner's decision D4 of 5 December 2026) only
 *     where `chargedToReadAlone` finds that it can be: the read was started; nothing in the window was forwarded
 *     beyond what the read accounts for, and nothing failed on the way, so that all that is against it is refusals,
 *     which never reached the application; and every request the checkpoint forwarded or refused in the window is
 *     matched, one to one, with a request a page of the read's was seen to start (its notes of the window, read
 *     here for that and for nothing else). The journey is then held to everything less the window, and the read,
 *     to the window, stays Unverified with its reason. Anywhere else the window stays on the journey too: a request
 *     in it is not known to be the read's, or could have reached the application. What a page sends as it is left
 *     or unloaded, and what the browser loads ahead for a page, are never seen by the engine: refused in a window,
 *     they keep both Unverified.
 *   - With no window (the gate stopped before its fourth question, or the read was not started), the journey is held
 *     to everything.
 * So a read can never give the journey a verdict, and can take one away only where what it sent is not known to be
 * its own or could have reached the application; where the window accounts for itself, or is charged to the read
 * alone, the journey's record is what it would be without the read.
 */
export async function carryOutProtectedCheck({ applicationAuthorities, afterJourney, readAfter, ...options }: ProtectedCheckOptions): Promise<ProtectedCheckRecord> {
  const held = protectedBrowser(options.baseUrl, applicationAuthorities);
  /**
   * With a check after the journey: the counts its window starts at (those the gate found at rest), the checkpoint's
   * notes as they were then (only to tell the window's own from them), its record, and the requests its pages were
   * seen to start, where its watch was made. Held in memory, here, until this returns.
   */
  let readFrom: NetworkCounts | undefined;
  let notesBefore: ReadonlySet<CheckpointNote> | undefined;
  let readRecord: CheckRecord | undefined;
  let readSeen: readonly StartedByRead[] | undefined;
  /** What the runner is handed for a check carried out after the journey. Asked nothing of the journey but how many requests it saw. */
  const reading: CheckOptions["readAfter"] =
    readAfter === undefined || afterJourney !== undefined
      ? undefined
      : {
          binding: readAfter.binding,
          limitMs: () => readAfterMs(readAfter.timeLeftMs(), defaultLimitMs(readAfter.binding)),
          // The gate's fourth question: the checkpoint's counts, waited on to come to rest as for an inventory after
          // a journey, account for the journey. Where they do, the read's window starts at them.
          countsAtRest: async (journey) => {
            const checkpoint = held.checkpoint();
            if (checkpoint === undefined) return false;
            const counts = await restingCounts(checkpoint);
            if (counts === undefined || notAccounted(counts, journey.requestsSeen) !== undefined) return false;
            readFrom = counts;
            // The notes as they are now, taken with no wait after the counts: a note made in between would be one the
            // window's notes lack, and they would not be all of the window's (`chargedToReadAlone`, 3).
            notesBefore = new Set(checkpoint.notes());
            return true;
          },
          recorded: (read, seen) => {
            if (readRecord !== undefined) return;
            readRecord = read;
            readSeen = seen;
          },
        };
  /** With an inventory after the journey: its pages, read one by one, until the browser is ended and the last of them is counted. */
  let inventory: ReturnType<typeof pagesRead<unknown>> | undefined;
  let notTaken: Exclude<AfterJourneyNotTaken, "browser-not-had"> = "journey-not-completed";
  /** What the runner is handed to call when the journey ran to its end. Asked nothing of the check but how many requests it saw. */
  const hook: CheckOptions["afterJourney"] =
    afterJourney === undefined
      ? undefined
      : async (record, lookHere) => {
          const checkpoint = held.checkpoint();
          if (checkpoint === undefined) return;
          // Values of the journey's that no page could be held against: no page, and nothing waited for.
          if (typeof lookHere !== "function") return void (notTaken = lookHere.notHeld);
          const asked = performance.now();
          const totalMs = afterJourneyMs(afterJourney.timeLeftMs(), afterJourney.mostMs);
          if (totalMs === undefined) return void (notTaken = "no-time-left");
          const counts = await restingCounts(checkpoint);
          if (counts === undefined || notAccounted(counts, record.requestsSeen) !== undefined) return void (notTaken = "journey-not-accounted-for");
          inventory = pagesRead<unknown>(checkpoint, counts);
          // Never later than the time asked for allows, however soon the counts came to rest.
          const until = Math.min(performance.now() + totalMs, asked + JOURNEY_QUIET.mostMs + totalMs);
          await inventory.read(afterJourney.paths, afterJourney.pageLimitMs, until, (path, limitMs) => lookHere(path, limitMs, afterJourney.look));
        };
  try {
    // The browser is asked for by the runner only once the binding has been found sound, so that a binding that
    // is refused starts nothing; and before the setup, so that a machine that cannot hold a browser asks nothing
    // of the application.
    const record = await carryOutCheck({ ...options, browser: held.browser, released: held.released, ...(hook === undefined ? {} : { afterJourney: hook }), ...(reading === undefined ? {} : { readAfter: reading }) });
    // A check that was given up while its browser was still starting: the start is waited for, so that what it
    // started is ended before this returns.
    await held.started();
    // Why no page of an inventory was opened, if none was: the browser could not be had (whether or not the
    // checkpoint was opened for it), or what the hook found.
    const notOpened = { notTaken: record.reason === "browser-not-had" ? "browser-not-had" : notTaken } as const;
    const checkpoint = held.checkpoint();
    if (checkpoint === undefined) {
      afterJourney?.read(notOpened);
      // (A read after a journey whose browser could not be had was not carried out: its record says so.)
      return withRead(record, readRecord === undefined ? undefined : { ...readRecord });
    }
    // The browser is ended first: what the checkpoint has counted by then is all there will be.
    await held.endBrowser();
    const pages = inventory?.end(afterJourney!.paths);
    const counted: NetworkCounts = { ...checkpoint.counts() };
    // A read after the journey: its window runs from the counts the gate found at rest to the browser's end, and
    // it is held to that. Where nothing is against the window, the journey is not held to it. Where something is,
    // the window is charged to the read alone only where what is against it is refusals, each matched with a
    // request a page of the read's was seen to start (`chargedToReadAlone`); otherwise a request in it is not known
    // to be the read's, or could have reached the application, and it stays on the journey too. (With no window,
    // the read was not started: everything counted is the journey's.)
    const window = readFrom === undefined ? undefined : lessOf(counted, readFrom);
    const windowWhy = window === undefined ? undefined : notAccounted(window, readRecord?.requestsSeen ?? Number.NaN);
    const readAlone =
      window !== undefined &&
      windowWhy !== undefined &&
      notesBefore !== undefined &&
      chargedToReadAlone(window, checkpoint.notes().filter((note) => !notesBefore!.has(note)), new URL(options.baseUrl).origin, {
        started: readRecord !== undefined && readSeen !== undefined,
        requestsSeen: readRecord?.requestsSeen ?? Number.NaN,
        seen: readSeen ?? [],
      });
    // The check's counts: all of them, less what each page of an inventory, or the read, accounted for on its own
    // or was charged with alone.
    const network = inventory !== undefined ? lessOf(counted, inventory.accounted()) : window !== undefined && (windowWhy === undefined || readAlone) ? lessOf(counted, window) : counted;
    if (afterJourney !== undefined) afterJourney.read(pages === undefined ? notOpened : { pages });
    const read = readRecord === undefined ? undefined : window === undefined ? { ...readRecord } : heldTo(readRecord, window, windowWhy);
    return withRead(heldTo(record, network, notAccounted(network, record.requestsSeen)), read);
  } finally {
    await held.started();
    await held.tidy();
  }
}

/** A record, held to counts: one that already says nothing keeps its own reason; one that had come to a verdict loses it where `why` is something against them. */
function heldTo(record: CheckRecord, network: NetworkCounts, why: ReturnType<typeof notAccounted>): CheckRecord & { readonly network: NetworkCounts } {
  if (why === undefined || record.outcome === "unverified") return { ...record, network };
  // And with the verdict, the value it stood on: a check that says nothing reports no value.
  const { observedValue: _dropped, ...rest } = record;
  return { ...rest, outcome: "unverified", reason: why, network };
}

/** The journey's record, with the read's where one was made. */
const withRead = (record: ProtectedCheckRecord, read: ProtectedCheckRecord["readAfter"]): ProtectedCheckRecord => (read === undefined ? record : { ...record, readAfter: read });

/**
 * How long a check carried out after a journey may take, from how long is left when the journey is over: that,
 * less the most the gate may take (the closing checks' own limit and a grace, `CHECK_LIMITS.restMs` and
 * `CHECK_LIMITS.graceMs`, and the most the checkpoint's counts are waited on to come to rest,
 * `JOURNEY_QUIET.mostMs`) and three of the runner's graces (a read that keeps the browser busy past its limit is
 * given one, the closing of its pages under it one more, and the closing of the journey's context a third), and
 * never more than the read's own limit. Undefined when nothing is left: the read is not started, and nothing is
 * waited for.
 */
export function readAfterMs(timeLeftMs: number, ownLimitMs: number): number | undefined {
  const totalMs = Math.min(ownLimitMs, timeLeftMs - (CHECK_LIMITS.restMs + CHECK_LIMITS.graceMs) - JOURNEY_QUIET.mostMs - 3 * CHECK_LIMITS.graceMs);
  return Number.isFinite(totalMs) && totalMs > 0 ? totalMs : undefined;
}

/**
 * How long the pages of an inventory after a journey may take together, from how long is left when the journey is
 * over: that, less the most the checkpoint's counts are waited on to come to rest (`JOURNEY_QUIET.mostMs`) and
 * three of the runner's graces (`CHECK_LIMITS.graceMs`: a page that keeps the browser busy past its limit is given
 * one, its closing under it is waited on for one more, and the closing of the journey's context for a third), and
 * never more than `mostMs`. Undefined when nothing is left: no page is opened, and nothing is waited for.
 */
export function afterJourneyMs(timeLeftMs: number, mostMs: number): number | undefined {
  const totalMs = Math.min(mostMs, timeLeftMs - JOURNEY_QUIET.mostMs - 3 * CHECK_LIMITS.graceMs);
  return Number.isFinite(totalMs) && totalMs > 0 ? totalMs : undefined;
}

/** Counts, less other counts, outcome by outcome; and counts with others added. */
function lessOf(counts: NetworkCounts, taken: NetworkCounts): NetworkCounts {
  return Object.fromEntries(CHECKPOINT_OUTCOMES.map((outcome) => [outcome, counts[outcome] - taken[outcome]])) as NetworkCounts;
}
function plusOf(counts: NetworkCounts, added: NetworkCounts): NetworkCounts {
  return Object.fromEntries(CHECKPOINT_OUTCOMES.map((outcome) => [outcome, counts[outcome] + added[outcome]])) as NetworkCounts;
}

/**
 * Once a journey is over: how long the checkpoint must have counted nothing (but the browser's own asking after its
 * maker's services, which is no request of the check's) before what it counted is taken as all of the check's, and
 * how long that is waited for at most. What the browser sends for a page as it is left is told within a quarter
 * of a second (`CHECK_LIMITS.leftMs`), and the check has waited that long and more before its record is made.
 */
const JOURNEY_QUIET = { quietMs: 1_000, mostMs: CHECK_LIMITS.restMs } as const;

/** The checkpoint's counts once they have stayed the same for `JOURNEY_QUIET.quietMs`, or undefined if they never did. */
async function restingCounts(checkpoint: Checkpoint): Promise<NetworkCounts | undefined> {
  const until = performance.now() + JOURNEY_QUIET.mostMs;
  const same = (one: NetworkCounts, other: NetworkCounts) => CHECKPOINT_OUTCOMES.every((outcome) => outcome === "refused-browser-own" || one[outcome] === other[outcome]);
  let held: NetworkCounts = { ...checkpoint.counts() };
  let since = performance.now();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const counts: NetworkCounts = { ...checkpoint.counts() };
    if (!same(counts, held)) [held, since] = [counts, performance.now()];
    else if (performance.now() - since >= JOURNEY_QUIET.quietMs) return counts;
    if (performance.now() >= until) return undefined;
  }
}

/**
 * Pages read one after another behind one checkpoint, from counts already taken, each held against what the
 * checkpoint counted while it was open: `read` opens each path in turn while there is time, and `end`, once the
 * browser is ended, counts the last one and gives back every page, those not reached included. `accounted` is
 * what the pages accounted for between them: the counts of each page that `notAccounted` finds nothing against,
 * whether or not the page was stopped for something else.
 */
function pagesRead<T>(checkpoint: Checkpoint, from: NetworkCounts) {
  const pages: ProtectedPage<T>[] = [];
  let before: NetworkCounts = from;
  let accounted: NetworkCounts = lessOf(from, from);
  /** The page that was looked at last, until what was counted for it is held against what was seen. */
  let last: Awaited<ReturnType<typeof lookAtPage<T>>> | undefined;
  let reached = 0;
  const account = () => {
    if (last === undefined) return;
    const after: NetworkCounts = { ...checkpoint.counts() };
    const during = lessOf(after, before);
    before = after;
    const against = notAccounted(during, last.requestsSeen);
    if (against === undefined) accounted = plusOf(accounted, during);
    const why = last.stopped ?? against;
    pages.push(why !== undefined ? { stopped: why } : { taken: last.taken as T, otherHostBlocked: last.otherHostBlocked });
    last = undefined;
  };
  return {
    /** Opens the pages in turn, each given no more than what is left until `until`. */
    async read(paths: readonly string[], pageLimitMs: number, until: number, open: (path: string, limitMs: number) => Promise<Awaited<ReturnType<typeof lookAtPage<T>>>>): Promise<void> {
      for (const path of paths) {
        const left = until - performance.now();
        if (!(left > 0)) break;
        account();
        last = await open(path, Math.min(pageLimitMs, left));
        reached += 1;
      }
    },
    /** Once the browser is ended, so that what was counted by then is all there will be: the last page, and those never reached. */
    end(paths: readonly string[]): readonly ProtectedPage<T>[] {
      account();
      for (let index = reached; index < paths.length; index++) pages.push({ stopped: "time-ran-out", notReached: true });
      return pages;
    },
    /** What the pages accounted for between them, by `end`. */
    accounted: (): NetworkCounts => accounted,
  };
}

/** Why no page was read: the isolated browser's own refusal, or anything else that kept the protected browser from being had. */
export type ProtectedRefusal = IsolationRefusal | "browser-not-had";

/** One page read behind the checkpoint: what `look` made of it, or the reason nothing of it was taken. */
export type ProtectedPage<T> = { readonly taken: T; readonly otherHostBlocked: boolean } | { readonly stopped: UnverifiedReason; readonly notReached?: true };

/**
 * Opens given pages of the target for looking at, and nothing else, in the same browser an approved check is
 * carried out in, behind the same checkpoint: for the page inventory (inventory.ts), which is its one caller.
 * No check is carried out and no verdict or record comes of it.
 *
 * **If that browser cannot be had, nothing is asked of the application** and the answer is the refusal: the
 * isolated browser's own reason where it gave one. There is no other browser to fall back on.
 *
 * Each page is held to the rule a check is held to. It is opened by the runner as a check with no `act` opens
 * one (check.ts, `lookAtPage`), in a browser context of its own, and when it is closed what the checkpoint
 * counted since the page before is held against what the runner saw, by `notAccounted`: a page with anything
 * refused, failed or unaccounted for gives nothing. (For the last page that is opened the browser is ended
 * first, as for a check. For the others it is not: something the browser sends late for one page, as the page is
 * left, is counted against the next. So a page that tried something as it was left can be taken, and the page
 * after it stopped in its place. Nothing reaches the application either way, and no page is let through that a
 * count stands against: the count only falls on the wrong one of two.)
 *
 * All the pages together have `totalLimitMs`, the starting of the browser included. A page that would be opened
 * when that time is over is not opened: it is given back as stopped for time and `notReached`. A page under way
 * then has only what is left of the time.
 */
export async function readPagesProtected<T>(
  options: { readonly baseUrl: string; readonly paths: readonly string[]; readonly pageLimitMs: number; readonly totalLimitMs: number; readonly applicationAuthorities?: ProtectedCheckOptions["applicationAuthorities"] },
  look: (page: PageLooked) => Promise<T>,
): Promise<{ readonly refused: ProtectedRefusal } | { readonly pages: readonly ProtectedPage<T>[] }> {
  const until = performance.now() + (Number.isFinite(options.totalLimitMs) ? Math.max(0, options.totalLimitMs) : 0);
  const held = protectedBrowser(options.baseUrl, options.applicationAuthorities);
  try {
    let browser: Browser;
    try {
      browser = await held.browser();
    } catch (error) {
      return { refused: error instanceof IsolationRefused ? error.reason : "browser-not-had" };
    }
    const checkpoint = held.checkpoint();
    if (checkpoint === undefined) return { refused: "browser-not-had" };
    const reader = pagesRead<T>(checkpoint, { ...checkpoint.counts() });
    await reader.read(options.paths, options.pageLimitMs, until, (path, limitMs) => lookAtPage({ browser, released: held.released, baseUrl: options.baseUrl, path, limitMs }, look));
    // The last page that was opened: the browser is ended first, so that what was counted by then is all there will be.
    await held.endBrowser();
    return { pages: reader.end(options.paths) };
  } finally {
    await held.started();
    await held.tidy();
  }
}
