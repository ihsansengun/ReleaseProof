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
 *     the signed statements, for this run, under a key the run itself was
 *     authorised with (`isSignedSetFor`). That is asked before the run
 *     starts, of one frozen copy of the list the run was handed, and asked
 *     again of each set at the moment it is carried out (a set that then is
 *     not the run's ends the carrying out, as a check that throws does). A list the counting
 *     would refuse (one set twice, two sets for one snapshot) is refused
 *     before the run starts too, so that nothing is carried out twice.
 *   - A set that holds a check carried out after an approved journey is
 *     asked again, before the run starts, whether that check names a
 *     binding of its own set at the hash it names, and stands with it by the
 *     rules of such a set (binding-v2.ts, `afterJourneySetProblems`): the
 *     check of the signed statements has asked that already, and a list that
 *     does not stand is refused.
 *   - A check carried out after an approved journey (a "read", whose
 *     `after` names its journey) is carried out with its journey, never on
 *     its own: the one call that carries the journey out is handed the read
 *     (`readAfter`), carries it out after the journey in the journey's
 *     context, and gives back a record for each; the journey's is kept
 *     first, the read's after it. Where the loop reaches a read itself, it
 *     passes over it, whichever of the two ids comes first: the read was or
 *     will be carried with its journey. Nothing carries a journey out twice. A
 *     read is given no more of the run's time than leaves, for every check
 *     carried after it, that check's own limit and more (`PAST_A_CHECK_MS`),
 *     as an inventory after a journey is: a check after it is given the time
 *     it would have been given without it. A read whose journey has an
 *     inventory taken after it is not handed (a run refuses the two
 *     together: run.ts), and has no record.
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
 *   - A run told to take a page inventory after one approved check's journey
 *     (run.ts, `inventoryAfter`) names that check by its id: it must be one
 *     binding of format version 2, and only one, among the sets
 *     (`approvedJourney`). That check alone is handed `afterJourney`, and is
 *     carried out exactly as the others: the protected check says how the
 *     inventory is kept apart from it. The inventory is given no more of the
 *     run's time than leaves, for every check after it, that check's own
 *     limit and more (`PAST_A_CHECK_MS`), and, for its own ending, what the
 *     protected check takes off (`afterJourneyMs`): so a check after it is
 *     given the time it would have been given without it, and the run's
 *     limit is never passed for it, whether a check comes after it or not.
 *   - If what was recorded cannot be counted as a whole, the records are
 *     counted one by one, in the sequence they were made. Two records that
 *     name one check are both left out first: which is the check's cannot
 *     be known. A record that
 *     stands with the signed sets and the records kept before it is kept, so
 *     that what its check came to (a failure too) is reported. A record that
 *     does not is left out: its check then has no record and is unverified,
 *     as not carried out, and the run ends in error. If not even the signed
 *     sets alone can be counted, nothing is reported of the checks and the
 *     run ends in error.
 */
import { approvedChecksForResult, approvedChecksOf, type ApprovedChecks } from "./approved-verdict.ts";
import { isSignedSetFor, type Binding, type SignedSetOf } from "./binding.ts";
import { afterJourneySetProblems, bindingV2Sha256, type BindingV2 } from "./binding-v2.ts";
import { defaultLimitMs, type CheckRecord } from "./check.ts";
import { carryOutProtectedCheck, type ProtectedCheckOptions } from "./protected-check.ts";

/** The signed sets of a run, as `authoriseBindingsOfEitherVersion` returned them. */
export type ApprovedSets = readonly SignedSetOf<Binding | BindingV2>[];

/**
 * Carries out one approved check, and, handed `readAfter`, the read after its journey: whose record is then the
 * `readAfter` of what it gives back, where one was made. In a run this is `carryOutProtectedCheck` and nothing
 * else: see `runRemote`.
 */
export type CarryOutOne = (options: ProtectedCheckOptions) => Promise<CheckRecord & { readonly readAfter?: CheckRecord }>;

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
 * Past a check's own limit, what a check may still take, counted generously: the grace the runner gives a page that
 * keeps the browser busy (five seconds), the closing of its context under it (five more at most), and the ending of
 * its browser. An inventory after a journey leaves each check after it this much beside its own limit.
 */
const PAST_A_CHECK_MS = 15_000;

/**
 * The one binding of format version 2 among the sets that has this id, by its id and its hash, or undefined if
 * there is none, or more than one: what a run told to take an inventory after a journey names, and is refused
 * without. Its hash is worked out here, where bindings are, so that the run names no binding module.
 */
export function approvedJourney(sets: ApprovedSets, bindingId: unknown): { readonly bindingId: string; readonly bindingSha256: string } | undefined {
  const found = sets.flatMap((set) => set.bindings).filter((binding) => (binding as { formatVersion?: unknown }).formatVersion === 2 && binding.id === bindingId);
  return found.length === 1 ? { bindingId: found[0]!.id, bindingSha256: bindingV2Sha256(found[0] as BindingV2) } : undefined;
}

/** Whether a binding is a check carried out after an approved journey: of format version 2, with an `after`. */
const isRead = (binding: Binding | BindingV2): boolean => (binding as { formatVersion?: unknown }).formatVersion === 2 && (binding as { after?: unknown }).after !== undefined;

/** Whether any set holds a check carried out after an approved journey: a run told to take an inventory after a journey is refused with one. */
export function holdsReadAfterJourney(sets: ApprovedSets): boolean {
  return sets.some((set) => set.bindings.some(isRead));
}

/**
 * The check of this set carried out after this journey: the one that names it by its id and its hash. Undefined
 * if the binding is not a journey of format version 2, or if no check, or more than one, names it (`heldSets` has
 * refused that already).
 */
function readAfterOf(set: ApprovedSets[number], journey: Binding | BindingV2): BindingV2 | undefined {
  if ((journey as { formatVersion?: unknown }).formatVersion !== 2 || isRead(journey)) return undefined;
  const hash = bindingV2Sha256(journey as BindingV2);
  const found = set.bindings.filter((binding) => isRead(binding) && (binding as BindingV2).after?.bindingId === journey.id && (binding as BindingV2).after?.bindingSha256 === hash);
  return found.length === 1 ? (found[0] as BindingV2) : undefined;
}

/** The checks of a set in the sequence they are carried out in: each read right after its journey, and nowhere else. */
const inCarryingOrder = (set: ApprovedSets[number]): readonly (Binding | BindingV2)[] =>
  set.bindings.flatMap((binding) => {
    if (isRead(binding)) return [];
    const read = readAfterOf(set, binding);
    return read === undefined ? [binding] : [binding, read];
  });

/** The record of the read a call that carried a journey out gives back, where it gave one. Nothing else of it is read. */
function readRecordOf(made: Awaited<ReturnType<CarryOutOne>>): CheckRecord | undefined {
  try {
    const read: unknown = made.readAfter;
    return typeof read === "object" && read !== null ? (read as CheckRecord) : undefined;
  } catch {
    return undefined;
  }
}

/** The run a set must have been authorised for: the very object that may start. */
type OwnRun = Parameters<typeof isSignedSetFor>[1];

/**
 * The signed sets a run was handed, as the run holds them from then on: ONE frozen copy of the list, made here
 * with each place read once, so that nothing the caller still holds (the list, a place in it that answers
 * differently the second time) can change what is carried out. Or the reasons it is refused, found before the
 * run starts: it is not a list, it cannot be read, a set in it did not come out of the check of the signed
 * statements for this run, a check after a journey in it does not stand with that journey in its set, or the sets
 * cannot be counted together (one set twice, two for one snapshot).
 */
export function heldSets(given: unknown, run: OwnRun): { readonly sets: ApprovedSets } | { readonly refused: string[] } {
  try {
    if (!Array.isArray(given)) return { refused: ["what was handed to the run as its signed sets of approved checks is not a list"] };
    const sets: ApprovedSets = Object.freeze(Array.from(given as ApprovedSets));
    if (!sets.every((set) => isSignedSetFor(set, run))) return { refused: ["a set of approved checks handed to the run did not come out of the check of the signed statements for this run"] };
    // A check after a journey names a binding of its own set at the hash it names, and stands with it: asked again here.
    if (sets.some((set) => set.formatVersion === 2 && afterJourneySetProblems(set.bindings as readonly BindingV2[]).length > 0)) return { refused: ["a set of approved checks handed to the run holds a check after a journey that does not stand with that journey in its set"] };
    // Held to what a result can carry, too: of a list a run accepts, something can always be reported.
    if (countable(sets, []) === undefined) return { refused: ["the sets of approved checks handed to the run cannot be read or counted together"] };
    return { sets };
  } catch {
    return { refused: ["the sets of approved checks handed to the run cannot be read or counted together"] };
  }
}

/** Whether this is something a result may carry as what these records come to over these sets. */
function countable(sets: ApprovedSets, records: readonly CheckRecord[]): ApprovedChecks | undefined {
  try {
    return approvedChecksForResult(approvedChecksOf(sets, records));
  } catch {
    return undefined;
  }
}

/**
 * Carries out every approved check of the signed sets and counts them. Never throws: whatever goes wrong is in
 * what it gives back, in fixed words.
 */
export async function carryOutApprovedChecks(of: {
  /** The frozen copy `heldSets` gave. */
  readonly sets: ApprovedSets;
  /** The run itself, as it was authorised to start: each set is asked again whether it is this run's. */
  readonly run: OwnRun;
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
  /**
   * For a run told to take a page inventory after one approved check's journey: that check's id, the most time
   * the inventory may take, and what the protected check is handed for it. Given to that check alone.
   */
  readonly afterJourney?: { readonly bindingId: string } & Omit<NonNullable<ProtectedCheckOptions["afterJourney"]>, "timeLeftMs">;
}): Promise<ApprovedOutcome> {
  let reachedLimit = false;
  // The record of every check that was carried out to its end. A check whose carrying out threw never has one.
  const records: CheckRecord[] = [];
  let threw = false;
  try {
    const carryOut = of.carryOut ?? carryOutProtectedCheck;
    // The checks to be carried out, in their sequence (each read right after its journey): of what comes after the
    // one an inventory or a read is taken after, as much time is left for them as they may take.
    const planned = of.sets.flatMap((set) => (of.snapshots.some((snapshot) => snapshot.id === set.snapshotId && snapshot.sha256 === set.snapshotSha256) ? inCarryingOrder(set) : []));
    const reserveAfter = (check: (typeof planned)[number]) => planned.slice(planned.indexOf(check) + 1).reduce((sum, later) => sum + defaultLimitMs(later) + PAST_A_CHECK_MS, 0);
    let inventoried = false;
    carrying: for (const set of of.sets) {
      // Asked again, of this very set, now: what is carried out is what was signed for this run, or nothing is.
      if (!isSignedSetFor(set, of.run)) {
        // Nothing of it is carried out, and nothing after it. What was recorded before stands, as when a check throws.
        threw = true;
        break carrying;
      }
      // The text a check is carried out against is the run's own snapshot of that id and that hash, or none.
      const snapshot = of.snapshots.find((candidate) => candidate.id === set.snapshotId && candidate.sha256 === set.snapshotSha256);
      if (snapshot === undefined) continue;
      for (const binding of set.bindings) {
        // A read is carried with its journey, never by itself: passed over here, whichever of the two comes first.
        if (isRead(binding)) continue;
        const left = of.deadline - of.now();
        // The only place the limit is found to be reached: a check that was cut short by it says so itself.
        if (!(left > 0)) {
          reachedLimit = true;
          break carrying;
        }
        // The one check an inventory is taken after, once: of format version 2, by its id.
        const named = of.afterJourney !== undefined && !inventoried && (binding as { formatVersion?: unknown }).formatVersion === 2 && binding.id === of.afterJourney.bindingId;
        let afterJourney: ProtectedCheckOptions["afterJourney"];
        if (named && of.afterJourney !== undefined) {
          inventoried = true;
          const { bindingId: _named, ...given } = of.afterJourney;
          const reserve = reserveAfter(binding);
          // What is left of the run's time, when the journey is over, less what the checks after it may take. The
          // protected check takes what the inventory's ending may take off that too: the last check included, the
          // run's limit is not passed for it.
          afterJourney = { ...given, timeLeftMs: () => of.deadline - of.now() - reserve };
        }
        // The read after this journey, if its set holds one, and no inventory is taken after it: carried in the
        // same call, after the journey. What is left of the run's time, when the journey is over, less what the
        // checks after the read may take; the protected check takes off that what the gate and the read's ending
        // may take.
        const read = afterJourney === undefined ? readAfterOf(set, binding) : undefined;
        let readAfter: ProtectedCheckOptions["readAfter"];
        if (read !== undefined) {
          const reserve = reserveAfter(read);
          readAfter = { binding: read, timeLeftMs: () => of.deadline - of.now() - reserve };
        }
        const made = await carryOut({
          baseUrl: of.baseUrl,
          runId: of.runId,
          binding,
          criteria: snapshot.content,
          // No longer than the check's own limit, and never past the run's.
          limitMs: Math.max(1, Math.min(defaultLimitMs(binding), left)),
          ...(of.applicationAuthorities === undefined ? {} : { applicationAuthorities: of.applicationAuthorities }),
          ...(afterJourney === undefined ? {} : { afterJourney }),
          ...(readAfter === undefined ? {} : { readAfter }),
        });
        records.push(made);
        // The read's record, after the journey's, where one was made. Where none was, the read has none, and is
        // unverified as not carried out.
        const readRecord = readAfter === undefined ? undefined : readRecordOf(made);
        if (readRecord !== undefined) records.push(readRecord);
      }
    }
  } catch {
    // Nothing of what was thrown is read. What was recorded before it stands; the rest was not carried out.
    threw = true;
  }
  // Counted over the signed sets, and held to what a result may carry before anything is written.
  const whole = countable(of.sets, records);
  if (whole !== undefined) return threw ? { approvedChecks: whole, erroredBecause: "approved-checks-not-carried-out", reachedLimit } : { approvedChecks: whole, reachedLimit };
  // The records cannot be counted together. One by one, then: each that stands with the sets and with those kept
  // before it is kept, and what its check came to is reported; one that does not is left out, and its check has
  // no record. Nothing of a record that is left out is read further or reported.
  // First, though: where two records name one check, which of them is the check's cannot be known, and neither
  // stands. (Otherwise the one made first would, and a record that says verified could put out one that says failed.)
  const named = records.map((record) => {
    try {
      return typeof record.bindingSha256 === "string" ? record.bindingSha256 : undefined;
    } catch {
      return undefined;
    }
  });
  const kept: CheckRecord[] = [];
  records.forEach((record, index) => {
    const twice = named[index] !== undefined && named.indexOf(named[index]) !== named.lastIndexOf(named[index]);
    if (!twice && countable(of.sets, [...kept, record]) !== undefined) kept.push(record);
  });
  const approvedChecks = countable(of.sets, kept);
  return approvedChecks === undefined ? { erroredBecause: "approved-checks-not-reported", reachedLimit } : { approvedChecks, erroredBecause: "approved-checks-not-carried-out", reachedLimit };
}
