/**
 * One approved check, carried out in a browser that can reach nothing but the
 * target, with every request it sends held by the engine and let go, one by
 * one, through the network checkpoint. Design: docs/design/NETWORK-CHECKPOINT.md,
 * "The three parts together".
 *
 * NOT USED BY ANY RUN. Nothing here is called when a run starts, is carried
 * out or is reported, and no verdict depends on it. A remote run reports
 * `verdictsTrusted: false` exactly as before. A test holds a tripwire on that.
 *
 * It puts three parts together and adds one rule of its own:
 *   - the checkpoint (`checkpoint.ts`), opened for the target's origin alone;
 *   - the browser (`isolated.ts`), whose only way out is that checkpoint, and
 *     which is kept from the engine's files and processes. **If it cannot be
 *     had, the check is unverified and nothing is asked of the application.**
 *     There is no other browser to fall back on;
 *   - the check runner (`check.ts`), which sees the browser's requests and
 *     puts the checkpoint's mark on those to the target that it lets go.
 *   - The rule: when the check is over, what the checkpoint counted is held
 *     against what the runner saw. **Anything the checkpoint refused, anything
 *     that failed on the way, and anything forwarded that the runner did not
 *     see, makes the check unverified**, whatever it had come to. The browser
 *     sends things no page event shows (measured: a page's speculative
 *     loading of another page); the checkpoint is where those are stopped,
 *     and this is where they are noticed.
 *
 * What it gives back holds numbers and fixed words only. No address, path,
 * header or body of any request is kept, written or printed here: the
 * checkpoint's notes, which hold paths, are not read at all.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { carryOutCheck, type CheckOptions, type CheckRecord } from "./check.ts";
import { CHECKPOINT_MARK_HEADER, CHECKPOINT_OUTCOMES, openCheckpoint, type Checkpoint, type CheckpointOutcome } from "./checkpoint.ts";
import { launchIsolatedBrowser, type IsolatedBrowser } from "./isolated.ts";

export type ProtectedCheckOptions = Omit<CheckOptions, "browser" | "released">;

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
 * Refused: something reached the checkpoint that the engine had not let go, or that was for elsewhere. Failed on
 * the way: an answer was not had whole. More forwarded than seen: something bore the mark that the runner did
 * not see leave. (Fewer is ordinary: a request the browser gave up before sending.)
 */
export function notAccounted(counts: NetworkCounts, requestsSeen: number): "request-not-accounted" | "request-failed" | undefined {
  for (const outcome of CHECKPOINT_OUTCOMES) if (!Number.isSafeInteger(counts[outcome]) || counts[outcome] < 0) return "request-not-accounted";
  if (counts["refused-unmarked"] + counts["refused-origin"] + counts["refused-upgrade"] + counts["refused-malformed"] > 0) return "request-not-accounted";
  if (!Number.isSafeInteger(requestsSeen) || counts.forwarded > requestsSeen) return "request-not-accounted";
  if (counts["upstream-failed"] > 0) return "request-failed";
  return undefined;
}

/**
 * Carries out one approved check in a browser that can reach nothing but the target. Never throws for anything
 * the application, the binding or the machine does: every such thing is an outcome.
 */
export async function carryOutProtectedCheck(options: ProtectedCheckOptions): Promise<ProtectedCheckRecord> {
  let directory: string | undefined;
  let checkpoint: Checkpoint | undefined;
  let isolated: IsolatedBrowser | undefined;
  let over = false;
  /** Ends whatever has been started so far. Asked more than once, it does what is left to do. */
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
    const browser = async (): Promise<Browser> => {
      try {
        const origin = new URL(options.baseUrl).origin;
        directory = await mkdtemp(path.join(tmpdir(), "rp-check-"));
        const socket = path.join(directory, "c.sock");
        checkpoint = await openCheckpoint({ origins: [origin], listen: { path: socket } });
        isolated = await launchIsolatedBrowser({ checkpointSocket: socket, keyPin: checkpoint.keyPin });
        if (over) throw new Error("the check is over");
        return isolated.browser;
      } finally {
        // A check that was given up while its browser was still starting has already been tidied up after:
        // what was started since is nobody's, and is ended here.
        if (over) await tidy();
      }
    };
    const record = await carryOutCheck({
      ...options,
      browser,
      // Read when a request is let go, which is after the checkpoint has been opened.
      released: {
        header: CHECKPOINT_MARK_HEADER,
        get value() {
          return checkpoint!.mark;
        },
      },
    });
    if (checkpoint === undefined) return record;
    const network = { ...(checkpoint as Checkpoint).counts() };
    const why = notAccounted(network, record.requestsSeen);
    // A check that already says nothing keeps its own reason. One that had come to a verdict loses it.
    if (why === undefined || record.outcome === "unverified") return { ...record, network };
    return { ...record, outcome: "unverified", reason: why, network };
  } finally {
    over = true;
    await tidy();
  }
}
