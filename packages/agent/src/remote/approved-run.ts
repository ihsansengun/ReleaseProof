/**
 * The approved checks of a remote run: carried out one after another, each in
 * the browser that can reach nothing but the target, and counted over the
 * signed sets. Design: docs/design/TRUSTED-BINDING.md, "What a check's outcome
 * is" and "What a run's verdict is".
 *
 * USED BY A REMOTE RUN THAT IS GIVEN SIGNED SETS, and by nothing else. A run
 * that is given none does nothing here and writes what it wrote before. What
 * is counted here says of itself that it is not trusted, a remote run reports
 * `verdictsTrusted: false` exactly as before, and nothing here raises or
 * lowers a run's verdict from its comparisons. One thing here does decide a
 * verdict: approved checks that could not be carried out or counted make the
 * run end in error (the owner's decision of 1 December 2026), and the result
 * says so in fixed words.
 *
 * The rules, each of which only ever makes less of a check:
 *   - A set is carried out only if it is this very object out of the check of
 *     the signed statements, for this run (`isSignedSetFor`). That is asked
 *     before the run starts.
 *   - A check is carried out against the criteria text its set is for: the
 *     run's own snapshot of that id and hash. A set whose snapshot the run
 *     does not hold is not carried out.
 *   - Every check goes to the one function that carries a check out in the
 *     browser kept from everything but the target. There is no other browser:
 *     where that one cannot be had the check is unverified and nothing is
 *     asked of the application. A binding of format version 1 is handed to
 *     the same function, which carries none of it out and says so.
 *   - A check is not started once the run's time limit is reached, and one
 *     that is started is given no longer than what is left of it.
 *   - A check with no record is unverified, as not carried out. Nothing here
 *     writes a record: only the function that carried the check out does.
 *   - If carrying a check out throws, the run ends in error. The checks that
 *     had been carried out to their end before that keep what they came to:
 *     their records came from the one function that may write one. The check
 *     that threw has no record, and neither has any check after it: each is
 *     unverified, as not carried out. No word of what was thrown is kept.
 *   - If what was recorded cannot be counted, or what was counted cannot be
 *     carried by a result, nothing in that pile is vouched for: every check
 *     of the signed sets is reported unverified, as not carried out, and the
 *     run ends in error. If even that cannot be counted, nothing is reported
 *     of the checks and the run ends in error.
 */
import { approvedChecksForResult, approvedChecksOf, type ApprovedChecks } from "./approved-verdict.ts";
import { isSignedSetFor, type Binding, type SignedSetOf } from "./binding.ts";
import type { BindingV2 } from "./binding-v2.ts";
import { defaultLimitMs, type CheckRecord } from "./check.ts";
import { carryOutProtectedCheck, type ProtectedCheckOptions } from "./protected-check.ts";

/** The signed sets of a run, as `authoriseBindingsOfEitherVersion` returned them. */
export type ApprovedSets = readonly SignedSetOf<Binding | BindingV2>[];

/** Carries out one approved check. In a run this is `carryOutProtectedCheck` and nothing else: see `runRemote`. */
export type CarryOutOne = (options: ProtectedCheckOptions) => Promise<CheckRecord>;

/** Why a run ended in error over its approved checks. Fixed: nothing of what went wrong is in it. */
export type ApprovedChecksError = "approved-checks-not-carried-out" | "approved-checks-not-reported";

export type ApprovedOutcome = {
  /** What the approved checks came to, in the shape a result carries. Absent only if nothing could be counted. */
  readonly approvedChecks?: ApprovedChecks;
  /** Present when the checks could not be carried out or counted. */
  readonly erroredBecause?: ApprovedChecksError;
  /** The run's time limit was reached while the checks were being carried out. */
  readonly reachedLimit: boolean;
};

/**
 * What is wrong with what a run was handed as its signed sets, found before the run starts. Anything that is
 * not a list of sets that came out of the check of the signed statements, for this run, is refused whole.
 */
export function setsRefused(sets: unknown, request: Parameters<typeof isSignedSetFor>[1]): string[] {
  if (!Array.isArray(sets)) return ["what was handed to the run as its signed sets of approved checks is not a list"];
  return sets.every((set) => isSignedSetFor(set, request)) ? [] : ["a set of approved checks handed to the run did not come out of the check of the signed statements for this run"];
}

/**
 * Carries out every approved check of the signed sets and counts them. Never throws: whatever goes wrong is in
 * what it gives back, in fixed words.
 */
export async function carryOutApprovedChecks(of: {
  readonly sets: ApprovedSets;
  /** The run's own criteria snapshots, as authorised. */
  readonly snapshots: readonly { readonly id: string; readonly sha256: string; readonly content: string }[];
  /** The run's approved target. */
  readonly baseUrl: string;
  readonly runId: string;
  /** The run's clock, and the moment by it at which the run's time limit is reached. */
  readonly now: () => number;
  readonly deadline: number;
  readonly applicationAuthorities?: ProtectedCheckOptions["applicationAuthorities"];
  /** In a run, absent. `runRemote` says who may give it. */
  readonly carryOut?: CarryOutOne;
}): Promise<ApprovedOutcome> {
  let reachedLimit = false;
  // The record of every check that was carried out to its end. A check whose carrying out threw never has one.
  const records: CheckRecord[] = [];
  let threw = false;
  try {
    const carryOut = of.carryOut ?? carryOutProtectedCheck;
    carrying: for (const set of of.sets) {
      // The text a check is carried out against is the run's own snapshot of that id and that hash, or none.
      const snapshot = of.snapshots.find((candidate) => candidate.id === set.snapshotId && candidate.sha256 === set.snapshotSha256);
      if (snapshot === undefined) continue;
      for (const binding of set.bindings) {
        const left = of.deadline - of.now();
        if (!(left > 0)) {
          reachedLimit = true;
          break carrying;
        }
        records.push(
          await carryOut({
            baseUrl: of.baseUrl,
            runId: of.runId,
            binding,
            criteria: snapshot.content,
            // No longer than the check's own limit, and never past the run's.
            limitMs: Math.max(1, Math.min(defaultLimitMs(binding), left)),
            ...(of.applicationAuthorities === undefined ? {} : { applicationAuthorities: of.applicationAuthorities }),
          }),
        );
        // From the clock, never from what a record says of itself.
        if (!(of.now() < of.deadline)) reachedLimit = true;
      }
    }
  } catch {
    // Nothing of what was thrown is read. What was recorded before it stands; the rest was not carried out.
    threw = true;
  }
  try {
    // Counted over the signed sets, and held to what a result may carry before anything is written.
    const approvedChecks = approvedChecksForResult(approvedChecksOf(of.sets, records));
    return threw ? { approvedChecks, erroredBecause: "approved-checks-not-carried-out", reachedLimit } : { approvedChecks, reachedLimit };
  } catch {
    // What was recorded cannot be counted: nothing in a pile that is refused is vouched for, and none of it is reported.
    try {
      return { approvedChecks: approvedChecksForResult(approvedChecksOf(of.sets, [])), erroredBecause: "approved-checks-not-carried-out", reachedLimit };
    } catch {
      return { erroredBecause: "approved-checks-not-reported", reachedLimit };
    }
  }
}
