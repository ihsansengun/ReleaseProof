/**
 * What the approved checks of a run come to. Design: docs/design/TRUSTED-BINDING.md,
 * "What a run's verdict is" (stage 6, the engine's side).
 *
 * A REMOTE RUN THAT IS GIVEN SIGNED SETS COUNTS ITS APPROVED CHECKS HERE
 * (approved-run.ts carries them out and hands the records over), and its
 * result carries what was counted, as format version 2, held to
 * `approvedChecksForResult` first. A run that is given no signed sets counts
 * nothing here: its record holds no approved checks and its result is format
 * version 1, exactly as before. A remote run reports `verdictsTrusted: false`
 * either way, and what is worked out here says of itself that it is not
 * trusted.
 *
 * One thing, and pure: the standing of each approved check and of the run,
 * counted over THE SIGNED SETS and never over anything a plan lists.
 *
 * The block is of version 3. Version 2 (owner's decision of 3 December 2026): beside what each check came to, a
 * check that was verified or failed carries the number its own observation showed at its final readings
 * (`observedValue`), as the engine's strict reading of numbers gave it, in one plain decimal spelling. Nothing
 * else of a page is carried: no text, no label, no value of a condition. Version 3 (owner's decision of
 * 3 December 2026, night): each check of a binding of version 2 also carries the value its approved binding
 * expects (`expectedValue`), read from the signed binding and never from what the runner recorded, in the same
 * spelling. "The backend must independently compare it with the stored approval for that run. Never trust the
 * result's own expected value." The engine writes no block of version 1 or 2 any more.
 *
 * (The envelope a worker signs its result in stood here until stage E1 of
 * docs/design/RESULT-ENVELOPE.md. It is in envelope.ts now, which loads no
 * browser. This note is the one mention of it left here: no code in this
 * module refers to it.)
 */
import { z } from "zod";
import { BINDING_FORMAT_VERSION, bindingSha256, bindingsSha256, type Binding, type BindingBody, type SignedSetOf } from "./binding.ts";
import { BINDING_FORMAT_VERSION_2, bindingsV2Sha256, bindingV2Sha256, type BindingV2 } from "./binding-v2.ts";
import { CHECK_LIMITS, expectedInUnit, UNVERIFIED_REASONS, type CheckRecord, type UnverifiedReason } from "./check.ts";

// ---- what the approved checks come to -------------------------------------------

/** Why an approved check that was never carried out says nothing. Fixed words, beside the runner's own reasons. */
export const NOT_CARRIED_OUT = "not-carried-out";
export type ApprovedCheckReason = UnverifiedReason | typeof NOT_CARRIED_OUT;

export type ApprovedCheck = {
  readonly snapshotId: string;
  readonly bindingId: string;
  /** The hash of the exact binding this rests on. */
  readonly bindingSha256: string;
  readonly bindingFormatVersion: number;
  readonly outcome: "verified" | "failed" | "unverified";
  /** Present exactly when the outcome is unverified. */
  readonly reason?: ApprovedCheckReason;
  /**
   * A final reading showed another value than the expected one. In a check that failed, always. In one that
   * says nothing it is "contradiction seen, preconditions not established", and is not a failure. In one that
   * was verified it is a value that arrived within the approved time and then stayed.
   */
  readonly contradictionSeen: boolean;
  /**
   * The number the check's own observation showed at its final readings, in the browser that reached nothing but
   * the target, in plain decimal form (`OBSERVED_VALUE`). Present exactly when the outcome is verified or failed:
   * in a verified check it is the expected value, in its unit's spelling; in a failed one, another value. A check
   * that says nothing carries none: a reading that was not made, or not read as a number, says nothing.
   */
  readonly observedValue?: string;
  /**
   * The value the approved binding expects, read from the signed binding itself (never from the runner's record),
   * in the spelling of its observation's unit: the spelling of `observedValue` (`OBSERVED_VALUE`). Present exactly
   * when the binding is of version 2, whatever the outcome: a check that was not carried out was still approved
   * to expect it. A verified check's `observedValue` is this value; a failed one's is another. It is the engine's
   * statement of what was approved, and a reader holds it to the approval it stored for the run (owner's
   * decision of 3 December 2026, night): a result whose expected value is not the stored one is refused.
   */
  readonly expectedValue?: string;
};

/** The version of the block of approved checks the engine writes (`expectedValue` since version 3). */
export const APPROVED_CHECKS_VERSION = 3;

export type ApprovedChecks = {
  readonly version: typeof APPROVED_CHECKS_VERSION;
  /**
   * Whether what is said below may be taken as a statement about the approved
   * requirements. The constant false: nothing here can say otherwise, and
   * activation is a change to this file that the owner approves.
   */
  readonly trusted: false;
  /**
   * What the approved checks come to, by the design's rule. While `trusted`
   * is false this is an observation, and must never be shown as a pass.
   * `all-verified` means "all N approved checks verified", not "all criteria
   * hold": a sentence nobody bound is not checked.
   */
  readonly standing: "all-verified" | "some-failed" | "unverified";
  readonly sets: readonly { readonly snapshotId: string; readonly snapshotSha256: string; readonly bindingsSha256: string; readonly bindingFormatVersion: number; readonly bindingCount: number }[];
  readonly checks: readonly ApprovedCheck[];
  readonly counts: { readonly total: number; readonly verified: number; readonly failed: number; readonly unverified: number };
};

/**
 * The one spelling of a number a check may carry as what it observed: the plain decimal form the engine's strict
 * reading gives (an optional minus, digits without a leading nought or a separator, and a part of exactly two
 * digits for an amount in units), no unit, no sign of a currency, no space, and no minus on nothing. At most
 * `OBSERVED_VALUE_LENGTH` characters: a number spelled longer is not carried, and a check that would carry one is
 * refused, never cut.
 */
export const OBSERVED_VALUE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]{2})?$/;
/** The runner's own limit: a value it may stand a verdict on is always one a result can carry. */
export const OBSERVED_VALUE_LENGTH = CHECK_LIMITS.longestNumber;
/** A value in that spelling with two digits after the point: an amount in units. */
const HAS_HUNDREDTHS = /\.[0-9]{2}$/;
const isObservedValue = (value: unknown): value is string => typeof value === "string" && value.length <= OBSERVED_VALUE_LENGTH && OBSERVED_VALUE.test(value) && !/^-[0.]*$/.test(value);

/**
 * What was handed over cannot be counted: a set that is not a set (not the one its hash says, two for one
 * snapshot, a format nobody knows), a record for a check nobody approved, two for one, or one that does not
 * say what it came to.
 */
export class ApprovedChecksRefused extends Error {}

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * The standing of every approved check of a run, and of the run.
 *
 * `sets` is what `authoriseBindingSets` returned for the run: plain data, read
 * as it is given. It is held to that as far as it can be here: each set's hash
 * is the hash of its bindings (an empty set's too), each binding is of its
 * set's snapshot, revision and format, and there is one set a snapshot.
 *
 * The denominator is the signed sets. A binding with no record was not
 * carried out and is unverified; a binding of version 1 is not carried out
 * by this engine and is unverified, and a record that says otherwise of one
 * refuses the whole. A record
 * for a binding that is in no signed set, a second record for one binding, or
 * a record whose outcome and reason do not fit, refuses the whole: nothing is
 * counted from a pile that holds something that should not be there. So does a
 * record whose observed value does not fit: one that says nothing and carries a
 * value, one with a verdict and without one, a value not in the one plain
 * spelling, a verified check whose value is not its binding's expected value
 * (in the unit of its observation), and a failed one whose value is. So does a
 * binding of version 2 whose expected value has no such spelling (its own check
 * refuses one first): every such check carries it, as `expectedValue`.
 *
 *   all-verified: at least one check, and every check of every set verified.
 *   some-failed:  at least one check failed.
 *   unverified:   otherwise, an empty run included.
 *
 * One unverified check does not erase the failure of another.
 */
export function approvedChecksOf(given: readonly SignedSetOf<BindingBody>[], records: readonly CheckRecord[]): ApprovedChecks {
  try {
    return counted(given, records);
  } catch (error) {
    // Whatever cannot be read as sets and records is refused as that, and as nothing else.
    if (error instanceof ApprovedChecksRefused) throw error;
    throw new ApprovedChecksRefused("what was handed over is not sets and records");
  }
}

function counted(given: readonly SignedSetOf<BindingBody>[], records: readonly CheckRecord[]): ApprovedChecks {
  // Each set as it is now: what is hashed below is what is counted below.
  const sets = given.map((set) => ({ formatVersion: set.formatVersion, snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindings: [...set.bindings] }));
  // (Whether a binding is of the first format is decided once, from the one reading of its set's format, and that
  // is what is judged and reported from then on. A binding was held to its set's format above.)
  const known = new Map<string, { snapshotId: string; binding: BindingBody; first: boolean }>();
  if (new Set(sets.map((set) => set.snapshotId)).size !== sets.length) throw new ApprovedChecksRefused("there are two sets for one snapshot");
  for (const set of sets) {
    if (set.bindings.some((binding) => binding.formatVersion !== set.formatVersion || binding.snapshotId !== set.snapshotId || binding.snapshotSha256 !== set.snapshotSha256)) throw new ApprovedChecksRefused("a binding is not of the set it stands in");
    if (set.formatVersion !== BINDING_FORMAT_VERSION && set.formatVersion !== BINDING_FORMAT_VERSION_2) throw new ApprovedChecksRefused("a binding is of a format this engine does not know");
    const whole = set.formatVersion === BINDING_FORMAT_VERSION ? bindingsSha256(set.bindings as unknown as readonly Binding[]) : bindingsV2Sha256(set.bindings as unknown as readonly BindingV2[]);
    if (whole !== set.bindingsSha256) throw new ApprovedChecksRefused("a set is not the set its hash says it is");
    for (const binding of set.bindings) {
      // By the set's own format, which every binding of it was held to above.
      const first = set.formatVersion === BINDING_FORMAT_VERSION;
      const hash = first ? bindingSha256(binding as unknown as Binding) : bindingV2Sha256(binding as unknown as BindingV2);
      if (known.has(hash)) throw new ApprovedChecksRefused("one binding stands in two places");
      // One name, one binding, across every set of the run: a result names a check by it. (What authorises the
      // sets refuses this too; it is held here again, for whatever is handed over.)
      if ([...known.values()].some((other) => other.binding.id === binding.id)) throw new ApprovedChecksRefused("two bindings have one name");
      known.set(hash, { snapshotId: set.snapshotId, binding, first });
    }
  }
  type Read = { outcome: ApprovedCheck["outcome"]; reason?: UnverifiedReason; contradictionSeen: boolean; observedValue?: string };
  const recorded = new Map<string, Read>();
  for (const record of records) {
    // Each field is read once, and what was read is what is judged and what is given back.
    const [bindingId, hash, outcome, reason, contradictionSeen, observedValue] = [record.bindingId, record.bindingSha256, record.outcome, record.reason, record.contradictionSeen, record.observedValue];
    const of = typeof hash === "string" ? known.get(hash) : undefined;
    if (!of || of.binding.id !== bindingId) throw new ApprovedChecksRefused("a record is for a check that is in no signed set");
    if (recorded.has(hash)) throw new ApprovedChecksRefused("there are two records for one check");
    // Version 1 is not carried out: the only record there is of such a check says so. One that says it was
    // verified or failed, or was unverified for a reason a check carried out could have, is not the runner's.
    if (of.first && (outcome !== "unverified" || reason !== "version-1-not-carried-out" || contradictionSeen !== false)) throw new ApprovedChecksRefused("a record is for a check this engine does not carry out");
    if (!of.first && reason === "version-1-not-carried-out") throw new ApprovedChecksRefused("a record does not say what its check came to");
    const fits = outcome === "unverified" ? typeof reason === "string" && (UNVERIFIED_REASONS as readonly string[]).includes(reason) : (outcome === "verified" || outcome === "failed") && reason === undefined;
    if (!fits || typeof contradictionSeen !== "boolean") throw new ApprovedChecksRefused("a record does not say what its check came to");
    // A check that failed saw a contradiction: a record of a failure that saw none is not one the runner wrote.
    // (One that was verified may have seen one: a value that arrived within the approved time, and stayed.)
    if (outcome === "failed" && !contradictionSeen) throw new ApprovedChecksRefused("a record does not say what its check came to");
    // The value observed: with a verdict and only with one, in the one plain spelling, and the binding's own
    // expected value exactly when the check was verified. Held to the binding itself, never to what the record
    // says was expected.
    if (outcome === "unverified") {
      if (observedValue !== undefined) throw new ApprovedChecksRefused("a record of a check that says nothing carries a value");
    } else {
      if (!isObservedValue(observedValue)) throw new ApprovedChecksRefused("a record does not say what its check observed");
      const unit = of.binding.observation.unit;
      const expected = expectedInUnit(of.binding.expected.value, unit);
      // In the spelling of the observation's own unit, as the engine reads it: an amount in units with its two
      // digits after the point, any other with none.
      if (expectedInUnit(observedValue, unit) !== observedValue) throw new ApprovedChecksRefused("a record does not say what its check observed");
      if (expected === undefined || (outcome === "verified") !== (observedValue === expected)) throw new ApprovedChecksRefused("a record's observed value is not what its outcome says");
    }
    recorded.set(hash, { outcome, ...(reason === undefined ? {} : { reason }), contradictionSeen, ...(observedValue === undefined ? {} : { observedValue }) });
  }
  const checks: ApprovedCheck[] = [...known.entries()]
    .map(([hash, { snapshotId, binding, first }]): ApprovedCheck => {
      const record = recorded.get(hash);
      // What the binding expects, from the signed binding and from nothing the record says.
      const expectedValue = first ? undefined : expectedInUnit(binding.expected.value, binding.observation.unit);
      if (!first && !isObservedValue(expectedValue)) throw new ApprovedChecksRefused("a check's expected value cannot be written in the unit of its observation");
      const base = { snapshotId, bindingId: binding.id, bindingSha256: hash, bindingFormatVersion: first ? BINDING_FORMAT_VERSION : BINDING_FORMAT_VERSION_2 };
      const expected = expectedValue === undefined ? {} : { expectedValue };
      if (!record) return { ...base, outcome: "unverified", reason: NOT_CARRIED_OUT, contradictionSeen: false, ...expected };
      return { ...base, outcome: record.outcome, ...(record.reason === undefined ? {} : { reason: record.reason }), contradictionSeen: record.contradictionSeen, ...(record.observedValue === undefined ? {} : { observedValue: record.observedValue }), ...expected };
    })
    .sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId) || byCodeUnit(a.bindingId, b.bindingId));
  return comeTo(
    [...sets].map((set) => ({ snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindingFormatVersion: set.formatVersion, bindingCount: set.bindings.length })).sort((a, b) => byCodeUnit(a.snapshotId, b.snapshotId)),
    checks,
  );
}

/**
 * What a list of approved checks comes to. The one place where the counts and the standing are worked out, and
 * the one place where it is written that none of it is trusted.
 */
function comeTo(sets: ApprovedChecks["sets"], checks: readonly ApprovedCheck[]): ApprovedChecks {
  const count = (outcome: ApprovedCheck["outcome"]) => checks.filter((check) => check.outcome === outcome).length;
  const counts = { total: checks.length, verified: count("verified"), failed: count("failed"), unverified: count("unverified") };
  const standing = counts.failed > 0 ? "some-failed" : counts.total > 0 && counts.verified === counts.total ? "all-verified" : "unverified";
  return {
    version: APPROVED_CHECKS_VERSION,
    trusted: false,
    standing,
    sets,
    checks,
    counts,
  };
}

// ---- what a result carries of it ---------------------------------------------

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const FormatVersion = z.union([z.literal(BINDING_FORMAT_VERSION), z.literal(BINDING_FORMAT_VERSION_2)]);
/** The most approved checks one result carries. More is refused, not cut: a result says of every check what it came to, or nothing. */
export const MAX_CHECKS_IN_A_RESULT = 500;

/** The shape of what `approvedChecksOf` gives, as a result carries it. Nothing else may stand in it. */
const ApprovedChecksShape = z.strictObject({
  version: z.literal(APPROVED_CHECKS_VERSION),
  trusted: z.literal(false),
  standing: z.enum(["all-verified", "some-failed", "unverified"]),
  sets: z.array(z.strictObject({ snapshotId: Id, snapshotSha256: Hash, bindingsSha256: Hash, bindingFormatVersion: FormatVersion, bindingCount: z.number().int().min(0).max(MAX_CHECKS_IN_A_RESULT) })).max(MAX_CHECKS_IN_A_RESULT),
  checks: z
    .array(
      z.strictObject({
        snapshotId: Id,
        bindingId: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/),
        bindingSha256: Hash,
        bindingFormatVersion: FormatVersion,
        outcome: z.enum(["verified", "failed", "unverified"]),
        reason: z.enum([...UNVERIFIED_REASONS, NOT_CARRIED_OUT] as [string, ...string[]]).optional(),
        contradictionSeen: z.boolean(),
        observedValue: z.string().refine(isObservedValue).optional(),
        expectedValue: z.string().refine(isObservedValue).optional(),
      }),
    )
    .max(MAX_CHECKS_IN_A_RESULT),
  counts: z.strictObject({ total: z.number().int().min(0), verified: z.number().int().min(0), failed: z.number().int().min(0), unverified: z.number().int().min(0) }),
});

/**
 * What a result may carry as the approved checks of its run: something of the shape `approvedChecksOf` gives,
 * that is consistent with itself, whoever built the record it stands in. A copy is given back, made from what
 * was read, so that what was judged here is what is written.
 *
 * What this cannot hold: that a hash is the hash of a binding or of a set. The bindings are not here, so a
 * block with hashes of nothing real passes. And `approvedChecksOf`, handed sets that were never authorised
 * (an id or a hash that is not one), can give something this refuses: that fails closed.
 *
 * Refused (the whole, never a part): anything that is not that shape; anything that says it is trusted; counts
 * or a standing that are not what the checks listed come to; a check of a snapshot with no set, of another
 * format than its set, listed twice, or out of sequence; a set whose count is not the number of its checks; an
 * outcome and a reason that do not fit; a failure that saw no contradiction; two checks of one name; two
 * sets of one hash; an empty set whose hash is not the hash of nothing; an observed value on a check that says
 * nothing, none on one that was verified or failed, or one in any spelling but the one plain form; an expected
 * value on a check of a binding of version 1, none on one of version 2, or one in any spelling but that form; a
 * verified check whose observed value is not its expected value, a failed one whose observed value is, and a
 * failed one whose two values are not in one spelling (both with two digits after the point, or neither).
 *
 * Nor can this hold that the expected value is the binding's: the binding is not here. `approvedChecksOf` reads
 * it from the binding, and is the only maker of what a run hands on; a reader holds it to the approval it stored.
 */
export function approvedChecksForResult(given: unknown): ApprovedChecks {
  const refuse = (why: string): never => {
    throw new ApprovedChecksRefused(`what was handed over as the approved checks of a run cannot be carried by a result: ${why}`);
  };
  const shaped = ApprovedChecksShape.safeParse(given);
  if (!shaped.success) return refuse("it is not what the engine counts");
  const read = shaped.data;
  const sets = new Map(read.sets.map((set) => [set.snapshotId, set]));
  if (sets.size !== read.sets.length) refuse("there are two sets for one snapshot");
  if (read.sets.some((set, index) => index > 0 && byCodeUnit(read.sets[index - 1].snapshotId, set.snapshotId) >= 0)) refuse("its sets are not in sequence");
  if (new Set(read.checks.map((check) => check.bindingSha256)).size !== read.checks.length) refuse("one check is listed twice");
  if (new Set(read.checks.map((check) => check.bindingId)).size !== read.checks.length) refuse("two checks have one name");
  // A set that holds nothing has the hash of nothing, and no two sets that hold something have one hash: a
  // binding names its snapshot, so the same bindings cannot stand in two sets.
  const held = read.sets.filter((set) => set.bindingCount > 0).map((set) => set.bindingsSha256);
  if (new Set(held).size !== held.length) refuse("two sets have one hash");
  for (const set of read.sets) if (set.bindingCount === 0 && set.bindingsSha256 !== (set.bindingFormatVersion === BINDING_FORMAT_VERSION ? bindingsSha256([]) : bindingsV2Sha256([]))) refuse("a set that holds nothing does not have the hash of nothing");
  read.checks.forEach((check, index) => {
    const set = sets.get(check.snapshotId);
    if (!set || set.bindingFormatVersion !== check.bindingFormatVersion) refuse("a check is of no set listed");
    if ((check.outcome === "unverified") !== (check.reason !== undefined)) refuse("an outcome and its reason do not fit");
    if (check.outcome === "failed" && !check.contradictionSeen) refuse("a failure saw no contradiction");
    // A value with a verdict and only with one: a check that says nothing observed nothing it may report.
    if ((check.outcome === "unverified") !== (check.observedValue === undefined)) refuse("an outcome and its observed value do not fit");
    // What the approval expects: on every check of a binding of version 2, and only there.
    if ((check.bindingFormatVersion === BINDING_FORMAT_VERSION_2) !== (check.expectedValue !== undefined)) refuse("a check and its expected value do not fit");
    if (check.outcome === "verified" && check.observedValue !== check.expectedValue) refuse("a verified check did not observe its expected value");
    if (check.outcome === "failed" && (check.observedValue === check.expectedValue || HAS_HUNDREDTHS.test(check.observedValue!) !== HAS_HUNDREDTHS.test(check.expectedValue!))) refuse("a failed check's two values do not fit");
    // Version 1 is not carried out by this engine: such a check says so, or that it was not carried out, and nothing else.
    if (check.bindingFormatVersion === BINDING_FORMAT_VERSION && (check.outcome !== "unverified" || (check.reason !== "version-1-not-carried-out" && check.reason !== NOT_CARRIED_OUT) || check.contradictionSeen)) refuse("a check of the first format says it was carried out");
    if (check.bindingFormatVersion !== BINDING_FORMAT_VERSION && check.reason === "version-1-not-carried-out") refuse("an outcome and its reason do not fit");
    if (check.reason === NOT_CARRIED_OUT && check.contradictionSeen) refuse("a check that was not carried out saw nothing");
    const before = read.checks[index - 1];
    if (before && (byCodeUnit(before.snapshotId, check.snapshotId) || byCodeUnit(before.bindingId, check.bindingId)) > 0) refuse("its checks are not in sequence");
  });
  for (const set of read.sets) if (read.checks.filter((check) => check.snapshotId === set.snapshotId).length !== set.bindingCount) refuse("a set does not list as many checks as it holds");
  // Made again from what was read, and counted again: what is written is what these checks come to.
  const stated = comeTo(
    read.sets.map((set) => ({ snapshotId: set.snapshotId, snapshotSha256: set.snapshotSha256, bindingsSha256: set.bindingsSha256, bindingFormatVersion: set.bindingFormatVersion, bindingCount: set.bindingCount })),
    read.checks.map((check) => ({
      snapshotId: check.snapshotId,
      bindingId: check.bindingId,
      bindingSha256: check.bindingSha256,
      bindingFormatVersion: check.bindingFormatVersion,
      outcome: check.outcome,
      ...(check.reason === undefined ? {} : { reason: check.reason as ApprovedCheckReason }),
      contradictionSeen: check.contradictionSeen,
      ...(check.observedValue === undefined ? {} : { observedValue: check.observedValue }),
      ...(check.expectedValue === undefined ? {} : { expectedValue: check.expectedValue }),
    })),
  );
  const { counts } = stated;
  if (counts.total !== read.counts.total || counts.verified !== read.counts.verified || counts.failed !== read.counts.failed || counts.unverified !== read.counts.unverified) refuse("its counts are not those of its checks");
  if (stated.standing !== read.standing) refuse("its standing is not what its checks come to");
  return stated;
}
