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
 * What it gives back holds numbers and fixed words only. No address, path,
 * header or body of any request is kept, written or printed here: the
 * checkpoint's notes, which hold paths, are not read at all.
 */
import { X509Certificate } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { carryOutCheck, type CheckOptions, type CheckRecord } from "./check.ts";
import { CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES, openCheckpoint, type Checkpoint, type CheckpointOutcome } from "./checkpoint.ts";
import { BROWSER_OWN_NAMES, launchIsolatedBrowser, type IsolatedBrowser } from "./isolated.ts";

export type ProtectedCheckOptions = Omit<CheckOptions, "browser" | "released"> & {
  /**
   * Authorities the application's certificate is verified against at the checkpoint, IN PLACE OF the ones this
   * machine trusts. For an application whose certificate comes from an authority of its owner's, and for tests.
   * It can only narrow whom the checkpoint takes the application to be; there is no way to switch the
   * verification off. Given, it must be one certificate or several, each of which reads as one: anything else
   * (nothing at all, an empty list, text that is no certificate) starts no check, since Node would take some of
   * those for "use the machine's own" and others for "trust nobody" without a word.
   */
  applicationAuthorities?: string | Buffer | (string | Buffer)[];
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
 * Carries out one approved check in a browser that can reach nothing but the target. Never throws for anything
 * the application, the binding or the machine does: every such thing is an outcome.
 */
export async function carryOutProtectedCheck({ applicationAuthorities, ...options }: ProtectedCheckOptions): Promise<ProtectedCheckRecord> {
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
  try {
    // The browser is asked for by the runner only once the binding has been found sound, so that a binding that
    // is refused starts nothing; and before the setup, so that a machine that cannot hold a browser asks nothing
    // of the application.
    const start = async (): Promise<Browser> => {
      // Nothing is started where the application could not be verified as the note says it is: with authorities
      // that do not read as certificates, or on a machine told to verify no certificate at all (which the
      // checkpoint does not heed, and the engine's own setup call would).
      const authorities = applicationAuthorities === undefined ? undefined : authoritiesRead(applicationAuthorities);
      if (applicationAuthorities !== undefined && authorities === undefined) throw new Error("the authorities given for the application are not certificates");
      if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("this machine is told to verify no certificate");
      const origin = new URL(options.baseUrl).origin;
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
    const record = await carryOutCheck({
      ...options,
      browser,
      released: {
        header: CHECKPOINT_MARK_HEADER,
        // Read when a request is let go, which is after the checkpoint has been opened.
        mark: () => checkpoint!.mark,
        followed: (seen) => void (seenToFollow = seen),
      },
    });
    // A check that was given up while its browser was still starting: the start is waited for, so that what it
    // started is ended before this returns.
    await starting;
    if (checkpoint === undefined) return record;
    // The browser is ended first: what the checkpoint has counted by then is all there will be.
    await (isolated as IsolatedBrowser | undefined)?.close().catch(() => {});
    const network = { ...(checkpoint as Checkpoint).counts() };
    const why = notAccounted(network, record.requestsSeen);
    // A check that already says nothing keeps its own reason. One that had come to a verdict loses it.
    if (why === undefined || record.outcome === "unverified") return { ...record, network };
    return { ...record, outcome: "unverified", reason: why, network };
  } finally {
    await starting;
    await tidy();
  }
}
