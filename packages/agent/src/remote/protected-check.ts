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
 * told to (`afterJourney`, below): each page is held to the same rule and counted apart from the check.
 *
 * What it gives back holds numbers and fixed words only. No address, path,
 * header or body of any request is kept, written or printed here: the
 * checkpoint's notes, which hold paths, are not read at all.
 */
import { X509Certificate } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { carryOutCheck, CHECK_LIMITS, lookAtPage, type CheckOptions, type CheckRecord, type PageLooked, type UnverifiedReason } from "./check.ts";
import { CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES, openCheckpoint, type Checkpoint, type CheckpointOutcome } from "./checkpoint.ts";
import { BROWSER_OWN_NAMES, IsolationRefused, launchIsolatedBrowser, type IsolatedBrowser, type IsolationRefusal } from "./isolated.ts";

export type ProtectedCheckOptions = Omit<CheckOptions, "browser" | "released" | "afterJourney"> & {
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
   * or failed, and everything the checkpoint counted for it accounted for), each path is opened in the context the
   * journey ran in and looked at with `look`, held to the rule `readPagesProtected` holds a page to, and counted
   * apart from the check (`carryOutProtectedCheck` says how). `read` is told once, when the browser is ended, what
   * came of it: the pages, or why none was opened. It is never told anything of the check's.
   */
  afterJourney?: {
    /** The pages to open, each a static path of the target. */
    readonly paths: readonly string[];
    readonly pageLimitMs: number;
    /** Asked when the journey is over: how long all the pages may take together. Nothing left, and none is opened. */
    readonly totalLimitMs: () => number;
    readonly look: (page: PageLooked) => Promise<unknown>;
    readonly read: (answer: { readonly pages: readonly ProtectedPage<unknown>[] } | { readonly notTaken: "journey-not-completed" | "browser-not-had" | "no-time-left" }) => void;
  };
};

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
};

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
 * added comes after the record is made, and changes one thing: when the checkpoint's counts are taken for it.
 *   - Without an inventory, they are taken once the browser is ended, as always: what was counted by then is all
 *     there will be.
 *   - With one, the browser is still needed when the check is over, so they are taken earlier: when the check's
 *     every page has been closed and everything it sent accounted for, and then once the checkpoint has counted
 *     nothing more (but the browser's own asking after its maker's services) for `JOURNEY_QUIET.quietMs`. Only
 *     then, and only if those counts account for the check (`notAccounted`), is the first page of the inventory
 *     opened. The check is held against those counts and nothing later; each page of the inventory against what
 *     was counted while it was open, as `readPagesProtected` holds its pages. So nothing an inventory's page
 *     sends or has refused can make the check unverified, and nothing can make it verified: the check stood on
 *     those counts before any page was opened.
 *   - Where no page is opened after all because no time was left, the check is held against the counts taken for
 *     it, as when pages are opened. Where none is opened for any other reason (the journey did not run to its end,
 *     the counts did not come to rest or do not account for the check), they are taken as always, once the
 *     browser is ended.
 * Where the check could come out otherwise than without an inventory, it is in what the browser sends for it
 * after every page of it is closed, which the browser would not have had the time to send without one:
 *   - sent later than a second after the checkpoint last counted anything for the check, it is counted against
 *     the inventory's first page, which then gives nothing, and not against the check;
 *   - sent while the counts are waited on to come to rest (and they never do, for `JOURNEY_QUIET.mostMs`), it is
 *     counted against the check, as everything counted by the browser's end is: the check can lose its verdict
 *     for it, and never gain one.
 * Nothing reaches the application either way.
 */
export async function carryOutProtectedCheck({ applicationAuthorities, afterJourney, ...options }: ProtectedCheckOptions): Promise<ProtectedCheckRecord> {
  const held = protectedBrowser(options.baseUrl, applicationAuthorities);
  /** With an inventory after the journey: the counts the check is held against, taken before its first page would be opened. */
  let forTheCheck: NetworkCounts | undefined;
  /** And its pages, read one by one, until the browser is ended and the last of them is counted. */
  let inventory: ReturnType<typeof pagesRead<unknown>> | undefined;
  let notTaken: "journey-not-completed" | "no-time-left" = "journey-not-completed";
  /** What the runner is handed to call when the journey ran to its end. Asked nothing of the check but how many requests it saw. */
  const hook: CheckOptions["afterJourney"] =
    afterJourney === undefined
      ? undefined
      : async (record, lookHere) => {
          const checkpoint = held.checkpoint();
          if (checkpoint === undefined) return;
          const counts = await restingCounts(checkpoint);
          if (counts === undefined || notAccounted(counts, record.requestsSeen) !== undefined) return;
          forTheCheck = counts;
          const totalMs = afterJourney.totalLimitMs();
          if (!(Number.isFinite(totalMs) && totalMs > 0)) return void (notTaken = "no-time-left");
          inventory = pagesRead<unknown>(checkpoint, counts);
          await inventory.read(afterJourney.paths, afterJourney.pageLimitMs, performance.now() + totalMs, (path, limitMs) => lookHere(path, limitMs, afterJourney.look));
        };
  try {
    // The browser is asked for by the runner only once the binding has been found sound, so that a binding that
    // is refused starts nothing; and before the setup, so that a machine that cannot hold a browser asks nothing
    // of the application.
    const record = await carryOutCheck({ ...options, browser: held.browser, released: held.released, ...(hook === undefined ? {} : { afterJourney: hook }) });
    // A check that was given up while its browser was still starting: the start is waited for, so that what it
    // started is ended before this returns.
    await held.started();
    // Why no page of an inventory was opened, if none was: the browser could not be had (whether or not the
    // checkpoint was opened for it), or what the hook found.
    const notOpened = { notTaken: record.reason === "browser-not-had" ? "browser-not-had" : notTaken } as const;
    const checkpoint = held.checkpoint();
    if (checkpoint === undefined) {
      afterJourney?.read(notOpened);
      return record;
    }
    // The browser is ended first: what the checkpoint has counted by then is all there will be.
    await held.endBrowser();
    // The check's counts: those it was held against before an inventory's first page was opened, if one was; as always otherwise.
    const network = forTheCheck ?? { ...checkpoint.counts() };
    if (afterJourney !== undefined) afterJourney.read(inventory === undefined ? notOpened : { pages: inventory.end(afterJourney.paths) });
    const why = notAccounted(network, record.requestsSeen);
    // A check that already says nothing keeps its own reason. One that had come to a verdict loses it.
    if (why === undefined || record.outcome === "unverified") return { ...record, network };
    // And with the verdict, the value it stood on: a check that says nothing reports no value.
    const { observedValue: _dropped, ...rest } = record;
    return { ...rest, outcome: "unverified", reason: why, network };
  } finally {
    await held.started();
    await held.tidy();
  }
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
 * browser is ended, counts the last one and gives back every page, those not reached included.
 */
function pagesRead<T>(checkpoint: Checkpoint, from: NetworkCounts) {
  const pages: ProtectedPage<T>[] = [];
  let before: NetworkCounts = from;
  /** The page that was looked at last, until what was counted for it is held against what was seen. */
  let last: Awaited<ReturnType<typeof lookAtPage<T>>> | undefined;
  let reached = 0;
  const account = () => {
    if (last === undefined) return;
    const after: NetworkCounts = { ...checkpoint.counts() };
    const during = Object.fromEntries(CHECKPOINT_OUTCOMES.map((outcome) => [outcome, after[outcome] - before[outcome]])) as NetworkCounts;
    before = after;
    const why = last.stopped ?? notAccounted(during, last.requestsSeen);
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
