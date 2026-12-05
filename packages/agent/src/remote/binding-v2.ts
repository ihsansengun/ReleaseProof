/**
 * Binding format version 2: its shape, the sequence its fields are hashed in,
 * and the text an approver is shown before signing ("the interpretation").
 * Design: docs/design/BINDING-FORMAT-V2.md, stage 2.
 *
 * USED BY A RUN ONLY WHEN IT IS HANDED BINDING STATEMENTS. A statement can
 * name this version, and a set of version 2 bindings can be found to be the
 * set that was signed (stage 3). The `run-remote` command, given a file of
 * statements, has that done before the run is claimed, and the run then
 * carries each binding of such a set out (approved-run.ts, through the check
 * runner) and reports what it came to, untrusted. A run that is handed none
 * uses nothing here. What is returned is a signed set, never a verified
 * check. The format is not final
 * until stage 4 of the design has been reviewed.
 *
 * The interpretation is written by nobody. It is rendered from the binding's
 * fields and the criteria text by the one template below, as one plain text:
 * UTF-8, line feeds, no markup. Every field that is hashed is in it, so that
 * no field can change how a check is judged without the approver having been
 * shown it. The one field it cannot hold is its own hash.
 */
import { z } from "zod";
import type { AuthorisedRun, TrustedKeys } from "./authority.ts";
import { authoriseBindingSets, Binding, bindingProblems, encodedFields, FORMAT_1, Offset, Sha256, type BindingFormat, type Encoded, type SignedSetOf } from "./binding.ts";
import { pairProblems } from "./check-rules.ts";
import { sha256Hex } from "./request.ts";
import { asRead, SAFEGUARD_VERSION, wordingHits, type WordingKind } from "./safeguard.ts";
import { quotedNumbers } from "../validate.ts";

export const BINDING_FORMAT_VERSION_2 = 2;
/**
 * The wording of the interpretation below. A change of a word of the text rendered for any binding an earlier
 * engine took changes this number, and ends every approval made under the old one.
 */
// A section rendered only for a field that earlier engines refuse is not such a change, and is no new number: the
// section AFTER A JOURNEY and the words of its SETUP are rendered only for a binding with `after` (4 December
// 2026), which every engine and approval kit before it refused by its shape, as a key it does not know. No text an
// earlier engine could render changes, and no binding with `after` can have been rendered under an earlier
// wording. A new number would end every stored approval, the journeys a check after a journey must name among
// them, for no text that changed. What this rests on is held by the vectors: every text they hold is rendered to
// the byte (test/vectors/interpretation-v1.txt, approval-t1-s1.json), and a test pins each file's bytes.
// The words rendered only for a binding with `after` may still change without a new number until a control plane
// carries a kit that knows `after` (the dashboard's stage of the design, docs/design/READ-AFTER-JOURNEY.md): none
// can approve such a binding before then. From then on, a change of those words is a new number too. The words for a
// binding with `after` that sees no value of its own (the owner's decision D1, 5 December 2026) are such words: no
// engine before it took such a binding, and none rendered them.
export const TEMPLATE_VERSION = 1;
/** The questions an approver can be asked about a quote. Part of the format version. */
export const CONFIRMATION_CODES = ["not-a-rate", "condition-established", "whole-statement"] as const;
export type ConfirmationCode = (typeof CONFIRMATION_CODES)[number];
/** The approver's own statement of the comparison, asked on every binding. */
export const AFFIRMED = "equals-not-bound-not-change";
/** What an approver affirms of the text they did not mark as governing a requirement. */
export const NOTHING_ELSE_GOVERNS = "nothing-else-governs";
/**
 * What an approver affirms of the approved journey a check is carried out after: that once it has done every one
 * of its steps, the application is in the state the check's requirement is about. Asked of a check with `after`.
 */
export const JOURNEY_ESTABLISHES_STATE = "journey-establishes-state";
/** How many stretches of text an approver may mark as governing one requirement. */
const MAX_GOVERNING = 10;

const MAX_CONFIRMATIONS = 40;
/** The most code units each kind of text shown around a quote may hold, line breaks counted: the approver must be shown all of it, and must be able to read it. */
const MAX_AROUND = 600;

const Confirmation = z.strictObject({ code: z.enum(CONFIRMATION_CODES), start: Offset, end: Offset });

/**
 * Every field of version 1, and the new ones. Nothing has a default, and nothing is optional but `after`, which
 * only a check carried out after an approved journey has.
 */
export const BindingV2 = z.strictObject({
  ...Binding.shape,
  formatVersion: z.literal(BINDING_FORMAT_VERSION_2),
  /** What is asserted of the observation. Any operator but this one is malformed. */
  comparison: z.strictObject({ operator: z.literal("equals") }),
  affirmed: z.literal(AFFIRMED),
  /**
   * What says something about the value besides the block the quote stands in, as the approver marked it: whole
   * lines of the snapshot's text, by place, in their sequence and apart from one another. And the approver's word
   * that nothing else in the text does. The engine does not look for such text by itself: it judges what is
   * marked, and the block the quote stands in.
   */
  governing: z.strictObject({ spans: z.array(z.strictObject({ start: Offset, end: Offset })).max(MAX_GOVERNING), nothingElse: z.literal(NOTHING_ELSE_GOVERNS) }),
  /** What the approver was asked and confirmed, by place in the snapshot's text. Sorted by start, end, code. */
  confirmations: z.array(Confirmation).max(MAX_CONFIRMATIONS),
  /** Which list of wordings the questions came from. */
  safeguardVersion: z.number().int().min(1).max(1_000_000),
  /** How long a page may take, after it has loaded, to show the value it is going to show. Whole seconds. */
  drawing: z.strictObject({ within: z.number().int().min(1).max(60) }),
  templateVersion: z.number().int().min(1).max(1_000_000),
  /** The hash of the exact text shown to the approver. */
  interpretationSha256: Sha256,
  /**
   * Present only on a check carried out after an approved journey (a "read"; the design of a read after an
   * approved journey, Option F, docs/design/READ-AFTER-JOURNEY.md): the journey, by its id, a binding of the same
   * set, and `bindingV2Sha256` of that binding exactly; and the approver's own word about the association. A
   * proposal carries the first two only; the approver puts in the third. Optional and strict: every engine and
   * approval kit before it refuses a binding that has it, as a key it does not know, so that a read is never
   * taken for a check to be carried out by itself. This engine carries one out only after its journey, in the
   * journey's browser context, through the gate of the design's section c (check.ts); handed to the runner by
   * itself, it is refused before anything is asked of the application.
   */
  after: z.strictObject({ bindingId: Binding.shape.id, bindingSha256: Sha256, affirmed: z.literal(JOURNEY_ESTABLISHES_STATE) }).optional(),
});
export type BindingV2 = z.infer<typeof BindingV2>;

/**
 * Why a check carried out after a journey is refused: by its own fields (`bindingV2Problems`), or with its set
 * (`afterJourneySetProblems`). Fixed words; a binding's id, which is a plain name, is the one thing put in them.
 */
export const AFTER_REFUSALS = {
  itself: "it names itself as the journey it is carried out after",
  setup: "it is carried out after a journey and has a setup of its own",
  steps: "it is carried out after a journey and has a step that types or presses",
  background: "it is carried out after a journey and lists requests the application sends by itself",
  tolerated: "it is carried out after a journey and accepts an error answer to a request that is not a GET or a HEAD",
  notInSet: (read: string) => `binding "${read}" is carried out after a journey that is not a binding of its set at the hash it names`,
  chained: (read: string, journey: string) => `binding "${read}" is carried out after binding "${journey}", which is itself carried out after a journey`,
  noFixture: (read: string) => `binding "${read}" is carried out after a journey that has no fixture`,
  noWrite: (read: string) => `binding "${read}" is carried out after a journey that makes no write after its first condition`,
  otherBrowser: (read: string) => `binding "${read}" is carried out after a journey that sets the browser's language or time zone otherwise`,
  pair: (read: string, problem: string) => `binding "${read}" and the journey it is carried out after break a rule of the two: ${problem}`,
  shared: (journey: string) => `more than one binding is carried out after binding "${journey}"`,
} as const;

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * What is wrong with a version 2 binding beyond its shape, as far as that can
 * be told without the criteria text: the rules of version 1, and that its
 * confirmations are one list in one sequence. Refused, never repaired.
 *
 * And, of a check carried out after a journey (`after`), the rules of such a check by itself: it has no setup of
 * its own, its steps open pages and see values and do nothing else, it lists no request the application sends by
 * itself (so that no write is let go while it is carried out), it accepts an error answer only to a `GET` or a
 * `HEAD`, and it does not name itself. Its own quote, observation, expected value, settling, readings, drawing
 * time, marks, confirmations and affirmations are held to every rule any binding is held to, but one: the rule of
 * version 1 that a binding sees a value before its observation. Its condition is the journey's, observed in the
 * run before it starts, so it need see nothing of its own (the owner's decision D1, 5 December 2026: "An approved
 * journey can serve as a condition for a subsequent read, provided it independently establishes the required
 * application state. The read must not depend on another check producing its expected value."). A `see` of its own,
 * where it has one, is held to every rule. What it must be with its journey are rules of its set
 * (`afterJourneySetProblems`), and the pair rules among them keep it from resting on the journey's comparison.
 */
export function bindingV2Problems(binding: BindingV2): string[] {
  const problems = bindingProblems(binding, { afterJourney: binding.after !== undefined });
  if (binding.after !== undefined) {
    if (binding.after.bindingId === binding.id) problems.push(AFTER_REFUSALS.itself);
    if (binding.setup.kind !== "fresh-browser") problems.push(AFTER_REFUSALS.setup);
    if (binding.steps.some((step) => step.kind !== "open" && step.kind !== "see")) problems.push(AFTER_REFUSALS.steps);
    if (binding.background.length > 0) problems.push(AFTER_REFUSALS.background);
    if (binding.tolerated.some((entry) => entry.method !== "GET" && entry.method !== "HEAD")) problems.push(AFTER_REFUSALS.tolerated);
  }
  const marked = binding.governing.spans;
  if (marked.some((span) => span.end <= span.start)) problems.push("a text marked as governing has a place that ends before it starts");
  else if (marked.some((span, index) => index > 0 && span.start < marked[index - 1]!.end)) problems.push("the texts marked as governing are not in their sequence, or run into one another");
  const list = binding.confirmations;
  if (list.some((entry) => entry.end <= entry.start)) problems.push("a confirmation has a place that ends before it starts");
  const apart = (a: (typeof list)[number], b: (typeof list)[number]) => a.start - b.start || a.end - b.end || byCodeUnit(a.code, b.code);
  if (list.some((entry, index) => index > 0 && apart(list[index - 1]!, entry) === 0)) problems.push("a confirmation is there twice");
  else if (list.some((entry, index) => index > 0 && apart(list[index - 1]!, entry) > 0)) problems.push("its confirmations are not sorted by start, end and code");
  return problems;
}

/**
 * A version 2 binding as it will be hashed: the fields of version 1 in their
 * sequence, then the new ones. Every field of the binding is in it, and
 * nothing else.
 *
 * `after`, where a binding has it, is one member more, the last: `["after", bindingId, bindingSha256, affirmed]`.
 * A binding without it is encoded, and so hashed, exactly as before the field existed, and its set too; one with
 * it is encoded as a list one member longer, so that the two can never be encoded alike.
 */
export function encodedV2(binding: BindingV2): Encoded {
  return [
    binding.formatVersion,
    ...encodedFields(binding),
    [binding.comparison.operator],
    binding.affirmed,
    [binding.governing.spans.map((span) => [span.start, span.end]), binding.governing.nothingElse],
    binding.confirmations.map((entry) => [entry.start, entry.end, entry.code]),
    binding.safeguardVersion,
    [binding.drawing.within],
    binding.templateVersion,
    binding.interpretationSha256,
    ...(binding.after === undefined ? [] : [["after", binding.after.bindingId, binding.after.bindingSha256, binding.after.affirmed]]),
  ];
}

/** The first member of what is hashed for one binding, and for a set: version 2's own, so that neither can be taken for version 1's. */
const BINDING_DOMAIN_2 = "releaseproof-binding-v2";
const SET_DOMAIN_2 = "releaseproof-bindings-v2";

/** The hash of one version 2 binding. */
export function bindingV2Sha256(binding: BindingV2): string {
  return sha256Hex(JSON.stringify([BINDING_DOMAIN_2, encodedV2(binding)]));
}

/** The hash of a set of version 2 bindings: what a statement signs. Sorted by id; ids are unique or it is no set. */
export function bindingsV2Sha256(bindings: readonly BindingV2[]): string {
  const sorted = [...bindings].sort((x, y) => byCodeUnit(x.id, y.id));
  if (sorted.some((binding, index) => index > 0 && sorted[index - 1]!.id === binding.id)) throw new Error("two bindings of one set have the same id");
  return sha256Hex(JSON.stringify([SET_DOMAIN_2, sorted.map(encodedV2)]));
}

/** Why a version 2 binding that is well formed is refused when its statement is checked. Fixed words. */
export const V2_REFUSALS = {
  template: "it was made under another wording of the interpretation than this engine's, and its approval must be renewed",
  safeguard: "it was made under another list of wordings than this engine's: its approver was not asked what this engine would ask",
  noCriteria: "the criteria text it is for is not carried by this run, so the text its approver was shown cannot be rendered",
  notRendered: "the text its approver was shown cannot be rendered",
  otherText: "the text its approver was shown is not the text this engine renders for it",
} as const;

/**
 * Version 2 as the check of a statement needs it. Beyond the shape and the
 * rules of `bindingV2Problems`: the binding was made under this engine's
 * wording of the interpretation and this engine's list of wordings, and the
 * hash it carries is the hash of the text this engine renders for it from the
 * criteria text. So the control plane and the engine cannot have rendered
 * differently without it being seen here.
 *
 * And the confirmations it carries are exactly the questions the engine's own
 * safeguard raises about its text, no more and no fewer, and that text words
 * nothing the design's table refuses (`questionsOf`).
 *
 * NOT YET HERE (stage 4): the rules of carrying a check out, among them that
 * a value is the number written at its place in the quote. Nothing may carry
 * a version 2 binding out until then.
 *
 * And of a set as a whole, once its hash is found to be the one its statement signed: the rules of a check after
 * a journey and its journey (`afterJourneySetProblems`). A set that breaks one is refused with its statement.
 */
export const FORMAT_2: BindingFormat<BindingV2> = {
  version: BINDING_FORMAT_VERSION_2,
  parse: (entry) => {
    const parsed = BindingV2.safeParse(entry);
    return parsed.success ? { ok: true, binding: parsed.data } : { ok: false, problem: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ") };
  },
  problems: (binding, criteria) => {
    const problems = bindingV2Problems(binding);
    if (binding.templateVersion !== TEMPLATE_VERSION) problems.push(V2_REFUSALS.template);
    if (binding.safeguardVersion !== SAFEGUARD_VERSION) problems.push(V2_REFUSALS.safeguard);
    if (problems.length > 0) return problems;
    if (criteria === undefined) return [V2_REFUSALS.noCriteria];
    const rendered = interpretationOf(binding, criteria);
    if (!rendered.ok) return [`${V2_REFUSALS.notRendered}: ${rendered.refusal}`];
    if (rendered.sha256 !== binding.interpretationSha256) return [V2_REFUSALS.otherText];
    // The text is the one that was shown. What it was asked about must be exactly what this engine asks.
    return confirmationProblems(binding, criteria);
  },
  setSha256: (bindings) => bindingsV2Sha256(bindings),
  setProblems: (bindings) => afterJourneySetProblems(bindings),
};

/**
 * The rules of a set that holds a check carried out after a journey (a "read"), each refused, never repaired. A
 * set with no read breaks none of them. For each read of the set:
 *   1. `after.bindingId` names a binding of the same set, and `bindingV2Sha256` of that binding is
 *      `after.bindingSha256`. A read whose journey is in another set, of another snapshot, or is another binding
 *      under the same id, is refused: the association is part of what was signed, and a read signed without its
 *      journey is a set no approver could have approved. It is refused, not reported as one check's Unverified.
 *   2. That binding has no `after`: a journey is never a read, so nothing chains.
 *   3. That binding has a fixture (so that each run makes fresh state of its own for it), at least one write
 *      after its first `see`, and the read's language and time zone (the browser is the journey's).
 *   4. The two pass `pairProblems` (check-rules.ts).
 * And no more than one read names one journey, until the owner decides whether reads after one journey may
 * share its browser: refused, so that it can be relaxed later and never has to be tightened.
 *
 * Pure. Nothing here carries a read out, or lets one be: the check runner carries one out only after its journey,
 * through its gate, and refuses one handed to it by itself.
 */
export function afterJourneySetProblems(bindings: readonly BindingV2[]): string[] {
  const problems: string[] = [];
  const reads = bindings.filter((binding) => binding.after !== undefined);
  for (const read of reads) {
    const after = read.after!;
    const journey = bindings.find((binding) => binding.id === after.bindingId);
    if (journey === undefined || bindingV2Sha256(journey) !== after.bindingSha256) {
      problems.push(AFTER_REFUSALS.notInSet(read.id));
      continue;
    }
    if (journey.after !== undefined) {
      problems.push(AFTER_REFUSALS.chained(read.id, journey.id));
      continue;
    }
    if (journey.setup.kind !== "fixture") problems.push(AFTER_REFUSALS.noFixture(read.id));
    const firstSee = journey.steps.findIndex((step) => step.kind === "see");
    if (firstSee === -1 || !journey.steps.some((step, index) => index > firstSee && step.kind === "act" && step.expects.write === "one")) problems.push(AFTER_REFUSALS.noWrite(read.id));
    if (journey.locale !== read.locale || journey.timezone !== read.timezone) problems.push(AFTER_REFUSALS.otherBrowser(read.id));
    for (const problem of pairProblems(read, journey)) problems.push(AFTER_REFUSALS.pair(read.id, problem));
  }
  const named = reads.map((read) => read.after!.bindingId);
  for (const journey of [...new Set(named)].sort(byCodeUnit)) if (named.filter((id) => id === journey).length > 1) problems.push(AFTER_REFUSALS.shared(journey));
  return problems;
}

/**
 * `authoriseBindings` for a run that may be handed sets of either version. A
 * set is of one version, the one its statement names. Called by the
 * `run-remote` command when it is handed binding statements, and by the
 * demonstration script, which a person runs by hand with a stand-in key of
 * its own. By nothing else.
 *
 * A version 2 set that stands here was signed, its text is the text this
 * engine renders, and its confirmations are the engine's own questions: it
 * may be handed to the check runner, which holds each binding to all of that
 * again and carries it out with its drawing time (stage 4). A version 1 set
 * that stands here is a signed set and no more: the runner carries out none
 * of it. Nothing here makes a verdict trusted.
 */
export function authoriseBindingsOfEitherVersion(authorised: AuthorisedRun, evidence: unknown, trusted: TrustedKeys, now: Date = new Date()): SignedSetOf<Binding | BindingV2>[] {
  return authoriseBindingSets(authorised, evidence, trusted, now, [FORMAT_1, FORMAT_2] as readonly BindingFormat[]) as SignedSetOf<Binding | BindingV2>[];
}

// ---- the interpretation --------------------------------------------------------

/** Why no interpretation can be rendered. Fixed words: nothing of the binding or the criteria is in them. */
export const INTERPRETATION_REFUSALS = [
  "the criteria text is not well-formed text",
  "the criteria text is not the revision the binding is for",
  "the binding was made under another wording of the interpretation",
  "the quote lies outside the criteria text",
  "the quote or a line shown with it holds characters that are not seen",
  "the quote is not whole lines of the criteria text",
  "more text stands around the quote than can be shown",
  "a value's place is not on one line inside the quote",
  "a value cannot be written in the unit of its reading",
  "a confirmation's place lies outside the criteria text",
  "a text marked as governing lies outside the criteria text",
  "a text or a place holds half a character",
] as const;
export type InterpretationRefusal = (typeof INTERPRETATION_REFUSALS)[number];
export type Interpretation = { ok: true; text: string; sha256: string } | { ok: false; refusal: InterpretationRefusal };

class Refused extends Error {
  constructor(readonly refusal: InterpretationRefusal) {
    super(refusal);
  }
}

const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** Control and format characters and blanks that are not space. Asked of one line, with its tabs taken out. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u034f\u115f\u1160\u2800\u3164]/u;

/** A text in escaped form: printable ASCII as it is, everything else by its number. One line, whatever the text holds. */
const escaped = (text: string) => {
  let out = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === '"' || char === "\\") out += `\\${char}`;
    else if (/^[\x20-\x7e]$/.test(char)) out += char;
    else out += `\\u${text.charCodeAt(at).toString(16).padStart(4, "0")}`;
  }
  return `"${out}"`;
};
/** Text that reads the same shown as it is and in escaped form: printable ASCII that neither begins nor ends with a space. */
const plainlyShown = (text: string) => /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(text);
/**
 * One piece of text that is not the template's own, as a block of its own: a
 * line that begins with "> " and holds nothing else. If it does not read the
 * same in escaped form, that form follows on a second line.
 */
const shown = (text: string): string[] => (plainlyShown(text) ? [`> ${text}`] : [`> ${text.replace(/\t/g, " ")}`, `  in escaped form: ${escaped(text)}`]);
/** Text that may hold line breaks or anything else (a fixture's body): in escaped form only. */
const shownEscaped = (text: string): string[] => [`  in escaped form: ${escaped(text)}`];
const blocks = (lines: string[]): string[] => (lines.length === 0 ? ["(none)"] : lines.flatMap(shown));

type Reading = BindingV2["observation"];
type BoundLocator = Reading["locator"];

/** The one spelling of a value in a unit, as the runner compares it; undefined if the unit cannot spell it. */
function spelledIn(value: string, unit: Reading["unit"]): string | undefined {
  if (/^-[0.]*$/.test(value)) return undefined;
  if (unit !== "currency-units") return /^-?[0-9]+$/.test(value) ? value : undefined;
  const match = /^(-?[0-9]+)(?:\.([0-9]{1,2}))?$/.exec(value);
  if (!match) return undefined;
  const spelled = `${match[1]!}.${(match[2] ?? "").padEnd(2, "0")}`;
  return /^-[0.]*$/.test(spelled) ? undefined : spelled;
}

/** A number from its signed decimal string, with its sign in words. Never through anything that depends on a language setting. */
const inWords = (value: string) => (value.startsWith("-") ? `minus ${value.slice(1)}` : value);
const UNIT_WORDS: Record<Reading["unit"], string> = {
  plain: "a plain number with no unit, written without decimals",
  "currency-units": "an amount in whole currency units, written with two decimals",
  "currency-hundredths": "an amount in hundredths of the currency unit, written without decimals",
};
const KIND_WORDS: Record<Reading["valueKind"], string> = {
  number: "No currency sign or code may stand beside it.",
  amount: "One currency sign or code may stand beside it; which currency is shown is not checked.",
};

function valueWords(value: string, reading: Reading): string {
  const spelled = spelledIn(value, reading.unit);
  if (spelled === undefined) throw new Refused("a value cannot be written in the unit of its reading");
  return `exactly ${inWords(value)} (${UNIT_WORDS[reading.unit]}; on the page it reads ${inWords(spelled)}, where its whole part may be grouped in threes with commas). ${KIND_WORDS[reading.valueKind]}`;
}

const locatorWords = (locator: BoundLocator): string[] =>
  locator.by === "testid" ? ["the element with this test id:", ...shown(locator.value)] : [`the element with the role ${locator.role} and this name:`, ...shown(locator.name)];
const readingWords = (reading: Reading): string[] => [`the page at ${reading.path}, in`, ...locatorWords(reading.locator)];

/** The fixed words of each question, as the approver sees them. `n` is the expected value in words. */
const QUESTIONS: Record<ConfirmationCode, (n: string) => string> = {
  "not-a-rate": (n) => `The marked word does not make ${n} an amount per something or added to something: ${n} is the value that is shown. If this is wrong, a correct page can be reported as failed.`,
  "condition-established": () => "The steps of this check (shown) make the marked condition true. If they do not, a correct page can be reported as failed.",
  "whole-statement": (n) => `The marked lines are the whole statement about ${n}; the lines shown around them do not change what it says. If they do, a correct page can be reported as failed.`,
};
const NOTHING_ELSE = (n: string) =>
  `Nothing else in the criteria text says anything about what ${n} must be: no heading, no line that introduces it, no note elsewhere. What says something about it is the quoted text, the lines it stands among, and what is marked above. If something else does, a correct page can be reported as failed, or this check can stand where it should not.`;
const AFFIRMATION = (n: string) =>
  `The requirement says the value is exactly ${n}. It does not say at least ${n}, at most ${n}, about ${n}, or that something changes by ${n}, or that it is ${n} only under a condition that the steps do not make true. If this is wrong, a page that shows another permitted value will be reported as failed.`;
/**
 * The same affirmation, of a check carried out after a journey (`after`): its own steps only open pages and read,
 * so what makes a condition true is the journey's steps with its own. Rendered only for a binding with `after`.
 */
const AFFIRMATION_AFTER = (n: string) =>
  `The requirement says the value is exactly ${n}. It does not say at least ${n}, at most ${n}, about ${n}, or that something changes by ${n}, or that it is ${n} only under a condition that neither the steps of the journey named above nor this check's own make true. If this is wrong, a page that shows another permitted value will be reported as failed.`;
/** The question about a marked condition, of a check carried out after a journey: the journey's steps make it true. */
const CONDITION_ESTABLISHED_AFTER = "The steps of the journey named above, with this check's own (shown), make the marked condition true. If they do not, a correct page can be reported as failed.";
/**
 * The affirmation and the question about a marked condition, of a check carried out after a journey that sees no
 * value of its own (the owner's decision D1, 5 December 2026): its own steps only open pages, so what makes a
 * condition true is the journey's steps alone, and the words say so rather than name conditions of its own that it
 * does not have. Rendered only for a binding with `after` and no `see`.
 */
const AFFIRMATION_AFTER_SEEING_NOTHING = (n: string) =>
  `The requirement says the value is exactly ${n}. It does not say at least ${n}, at most ${n}, about ${n}, or that something changes by ${n}, or that it is ${n} only under a condition that the steps of the journey named above do not make true: this check's own steps only open pages. If this is wrong, a page that shows another permitted value will be reported as failed.`;
const CONDITION_ESTABLISHED_AFTER_SEEING_NOTHING = "The steps of the journey named above make the marked condition true: this check's own steps (shown) only open pages. If they do not, a correct page can be reported as failed.";
/** Whether a binding is a check carried out after a journey that sees no value of its own before it reads. */
const seesNothingAfterJourney = (binding: BindingV2) => binding.after !== undefined && !binding.steps.some((step) => step.kind === "see");
/** The words of a question as the approver of this binding is asked it. */
const questionOf = (binding: BindingV2, code: ConfirmationCode, n: string) =>
  binding.after !== undefined && code === "condition-established" ? (seesNothingAfterJourney(binding) ? CONDITION_ESTABLISHED_AFTER_SEEING_NOTHING : CONDITION_ESTABLISHED_AFTER) : QUESTIONS[code](n);
const affirmationOf = (binding: BindingV2, n: string) => (binding.after === undefined ? AFFIRMATION(n) : seesNothingAfterJourney(binding) ? AFFIRMATION_AFTER_SEEING_NOTHING(n) : AFFIRMATION_AFTER(n));
/**
 * What a check carried out after a journey is, in the text its approver is shown: the journey by its id and its
 * binding's hash, both in full, and what the engine does with the two. True of what the engine does from the first
 * stage that takes `after` (which carries no such check out, and refuses each one before anything is asked of the
 * application) and of the stage that carries one out after its journey.
 */
const AFTER_A_JOURNEY = (journey: string, sha256: string) => [
  `This check has no setup of its own and does nothing in the application. It is carried out only after the journey of the approved check ${journey} (binding ${sha256}), in the browser that journey ran in, in the same run. It is never carried out by itself or in a new browser.`,
  "It is Unverified, with the reason, and never failed, if the journey does not do every one of its steps; if the browser the journey leaves is not known to be at rest, or the journey's own final reading did not settle; if what the journey or this check sent is not all accounted for; if a value the journey typed or was given is one this check expects to read; or for any reason a check of its own would be. If the run's time does not reach it, it is not carried out. This check is carried out whether or not the journey's own value is the one it expects. That can change only whether the journey reads its own value once more before this check starts, or leave this check Unverified.",
];
/**
 * Said of a check carried out after a journey that sees no value of its own (D1 of 5 December 2026), after what it
 * is: what conditions it rests on. True of what the engine does: it is carried out only once the journey has done
 * every one of its steps, and a condition of the journey that is not met stops the journey at that step.
 */
const AFTER_A_JOURNEY_SEEING_NOTHING =
  "This check sees no value of its own before it reads: the conditions it rests on are the journey's, each seen to hold in this run before this check starts.";
/** The approver's word about the association of a check with the journey it is carried out after. */
const ASSOCIATION =
  "You affirm that once that journey has done every one of its steps, with every condition it sees met, the application is in the state this requirement is about. The engine observes the journey's steps and conditions; it does not observe that they are what this requirement needs. If they are not, a correct page can be reported as failed, or a wrong one as verified.";
/** The setup of a check carried out after a journey, in place of a new browser's: it has none of its own. */
const AFTER_A_JOURNEY_SETUP = "None of its own: the browser the journey named above ran in, as the journey left it. Nothing is sent to the application for this check before its steps.";

/**
 * What stands around a quote and is shown with it, by position and not by what the lines say:
 *   - the headings it stands under: going up, the nearest of each higher level;
 *   - the rest of the block it stands in: every line above it and below it up to an empty line;
 *   - the nearest block above that one and the nearest below it (what introduces a list or a table, or goes on
 *     with an item, often stands there, after an empty line).
 * They are shown whole, or nothing is rendered.
 *
 * What is a heading is read simply, and the label in the text says so: a line of one to six "#" and then text;
 * or the lines of a paragraph with a line of "=" or of "-" under it, unless a line of it begins an item, a row
 * or a quotation or is set in. Lines between a pair of code fences are not looked at. This is not a reader of
 * Markdown, and this is as far as it goes: see the design note for what it leaves.
 */
function surroundings(criteria: string, start: number, end: number) {
  const lines = criteria.split("\n").map((line) => line.replace(/\r$/, ""));
  const first = criteria.slice(0, start).split("\n").length - 1;
  const last = criteria.slice(0, end).split("\n").length - 1;
  // Nothing on it but spaces and tabs. Any other blank is text, and is then asked whether it is seen.
  const empty = (at: number) => /^[ \t]*$/.test(lines[at]!);
  // Code fences: opened by three or more of one sign (a backtick fence with no backtick after it on its line),
  // closed by a line of the same sign, at least as many, and nothing else. One that is never closed is no fence.
  const fenced: boolean[] = lines.map(() => false);
  // For each sign, the shortest opening that found no close: none at least as long, further down, finds one either.
  const unclosed: Record<string, number> = { "`": Infinity, "~": Infinity };
  for (let at = 0; at < lines.length; at++) {
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[at]!);
    if (!open || (open[1]!.startsWith("`") && open[2]!.includes("`"))) continue;
    const sign = open[1]![0]!;
    if (open[1]!.length >= unclosed[sign]!) continue;
    let close = at + 1;
    while (close < lines.length) {
      const found = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[close]!);
      if (found && found[1]![0] === sign && found[1]!.length >= open[1]!.length) break;
      close++;
    }
    if (close >= lines.length) {
      unclosed[sign] = open[1]!.length;
      continue;
    }
    for (let line = at; line <= close; line++) fenced[line] = true;
    at = close;
  }
  const marked = (at: number) => (fenced[at] ? null : /^ {0,3}(#{1,6})\s+(?=\S)(?!#+\s*$)/.exec(lines[at]!));
  const underline = (at: number) => (fenced[at] ? null : /^ {0,3}(=+|-+)\s*$/.exec(lines[at]!));
  const notProse = (at: number) => /^(?: {4}|\t|\s*(?:[-*+>|]|\d+[.)]))/.test(lines[at]!);
  /** The heading whose last line of text is this one: its level and where it begins. */
  const heading = (at: number): { level: number; from: number; to: number } | undefined => {
    const sign = marked(at);
    if (sign) return { level: sign[1]!.length, from: at, to: at };
    // A paragraph with a line of "=" or "-" under it, the underline standing above the quote, and no line of the
    // paragraph an item, a row, a quotation or set in by four spaces.
    if (empty(at) || fenced[at] || underline(at) || at + 1 >= first) return undefined;
    const under = underline(at + 1);
    if (!under) return undefined;
    let from = at;
    while (from > 0 && !empty(from - 1) && !fenced[from - 1] && !marked(from - 1) && !underline(from - 1)) from--;
    for (let line = from; line <= at; line++) if (notProse(line)) return undefined;
    return { level: under[1]!.startsWith("=") ? 1 : 2, from, to: at + 1 };
  };
  const headings: string[] = [];
  const headingLines: number[] = [];
  let above = 7;
  for (let at = first - 1; at >= 0 && above > 1; at--) {
    const found = heading(at);
    if (found && found.level < above) {
      headings.unshift(...lines.slice(found.from, found.to + 1));
      for (let line = found.to; line >= found.from; line--) headingLines.unshift(line);
      above = found.level;
    }
  }
  let top = first;
  while (top > 0 && !empty(top - 1)) top--;
  let bottom = last;
  while (bottom < lines.length - 1 && !empty(bottom + 1)) bottom++;
  const before = lines.slice(top, first);
  const after = lines.slice(last + 1, bottom + 1);
  let aboveEnd = top - 1;
  while (aboveEnd >= 0 && empty(aboveEnd)) aboveEnd--;
  let aboveStart = aboveEnd;
  while (aboveStart > 0 && !empty(aboveStart - 1)) aboveStart--;
  const blockAbove = aboveEnd >= 0 ? lines.slice(aboveStart, aboveEnd + 1) : [];
  let belowStart = bottom + 1;
  while (belowStart < lines.length && empty(belowStart)) belowStart++;
  let belowEnd = belowStart;
  while (belowEnd < lines.length - 1 && !empty(belowEnd + 1)) belowEnd++;
  const blockBelow = belowStart < lines.length ? lines.slice(belowStart, belowEnd + 1) : [];
  // Each of the five, with its line breaks, in no more code units than this.
  if ([headings, before, after, blockAbove, blockBelow].some((list) => list.join("\n").length > MAX_AROUND)) throw new Refused("more text stands around the quote than can be shown");
  return { headings, headingLines, before, after, blockAbove, blockBelow, topLine: top, aboveLines: aboveEnd >= 0 ? ([aboveStart, aboveEnd] as const) : undefined };
}

/**
 * The fixed words in which an approver is asked what only they can say of a binding: the two affirmations that
 * every binding carries, and each question by its code. They are the very sentences `interpretationOf` writes
 * into the text that is approved, handed out so that a screen asks in the engine's words and does not read them
 * back out of that text. Pure, and it decides nothing: whether anything is asked at all is `questionsOf`'s.
 *
 * And, only for a check carried out after a journey (`after`), the affirmation of that association, which is
 * asked by itself: `association`; and the affirmation and the question about a marked condition in the words of
 * such a check, whose condition the journey's steps make true. A binding without `after` is given exactly what
 * it was given before.
 */
export type WordsAsked = {
  affirmed: { code: typeof AFFIRMED; words: string };
  nothingElse: { code: typeof NOTHING_ELSE_GOVERNS; words: string };
  questions: Record<ConfirmationCode, string>;
  association?: { code: typeof JOURNEY_ESTABLISHES_STATE; words: string };
};
export function wordsAsked(binding: BindingV2): WordsAsked {
  const n = inWords(binding.expected.value);
  return {
    affirmed: { code: AFFIRMED, words: affirmationOf(binding, n) },
    nothingElse: { code: NOTHING_ELSE_GOVERNS, words: NOTHING_ELSE(n) },
    questions: { "not-a-rate": questionOf(binding, "not-a-rate", n), "condition-established": questionOf(binding, "condition-established", n), "whole-statement": questionOf(binding, "whole-statement", n) },
    ...(binding.after === undefined ? {} : { association: { code: JOURNEY_ESTABLISHES_STATE, words: ASSOCIATION } }),
  };
}

/**
 * The text an approver is shown before signing, and its hash.
 *
 * `criteria` is the snapshot's text, whole and exactly as approved. Pure. It
 * decides nothing about whether the binding is a good one: the rules of
 * `bindingV2Problems`, of the runner and of the wording safeguard apply
 * besides, whatever is rendered here.
 */
export function interpretationOf(binding: BindingV2, criteria: string): Interpretation {
  try {
    const text = render(binding, criteria);
    return { ok: true, text, sha256: sha256Hex(text) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal };
    throw error;
  }
}

function render(binding: BindingV2, criteria: string): string {
  if (typeof criteria !== "string" || LONE_HALF.test(criteria)) throw new Refused("the criteria text is not well-formed text");
  if (sha256Hex(criteria) !== binding.snapshotSha256) throw new Refused("the criteria text is not the revision the binding is for");
  if (binding.templateVersion !== TEMPLATE_VERSION) throw new Refused("the binding was made under another wording of the interpretation");
  const { start, end } = binding.quote;
  if (end <= start || end > criteria.length) throw new Refused("the quote lies outside the criteria text");
  const quote = criteria.slice(start, end);
  // Whole lines, as the runner asks: otherwise the rest of a line would be left out of what is shown.
  const endsLine = end === criteria.length || criteria[end] === "\n" || (criteria[end] === "\r" && criteria[end + 1] === "\n");
  if ((start > 0 && criteria[start - 1] !== "\n") || !endsLine || /[\r\n]$/.test(quote)) throw new Refused("the quote is not whole lines of the criteria text");
  const quoteLines = quote.split("\n").map((line) => line.replace(/\r$/, ""));
  const around = surroundings(criteria, start, end);
  const unseen = (line: string) => UNSEEN.test(line.replace(/\t/g, ""));
  if ([...quoteLines, ...around.headings, ...around.before, ...around.after, ...around.blockAbove, ...around.blockBelow].some(unseen)) throw new Refused("the quote or a line shown with it holds characters that are not seen");

  /** Where in the quote a value was taken from: the number itself, and what stands before and after it on its line, each a block of its own. */
  const place = (span: { start: number; end: number }): string[] => {
    const taken = quote.slice(span.start, span.end);
    if (span.end <= span.start || span.end > quote.length || /[\r\n]/.test(taken)) throw new Refused("a value's place is not on one line inside the quote");
    const lineStart = quote.lastIndexOf("\n", span.start - 1) + 1;
    const lineEnd = quote.indexOf("\n", span.end) === -1 ? quote.length : quote.indexOf("\n", span.end);
    return [
      `It is taken from the requirement at characters ${span.start} to ${span.end} of the quoted text. On its line, what stands before it:`,
      ...shown(quote.slice(lineStart, span.start)),
      "the number itself:",
      ...shown(taken),
      "and what stands after it:",
      ...shown(quote.slice(span.end, lineEnd).replace(/\r$/, "")),
    ];
  };

  const n = inWords(binding.expected.value);
  const out: string[] = [];
  const section = (title: string, lines: string[]) => out.push("", title, ...lines);

  out.push(`ReleaseProof: what this check does and asserts. Wording version ${binding.templateVersion}.`);
  out.push(`Check ${binding.id}, binding format version ${binding.formatVersion}.`);
  out.push(`Criteria ${binding.snapshotId}, revision ${binding.snapshotSha256}.`);

  section("REQUIREMENT", [
    `The quoted text, characters ${start} to ${end} of the criteria text:`,
    ...blocks(quoteLines),
    "The headings it stands under, as far as the engine tells a heading, the outermost first:",
    ...blocks(around.headings),
    "The lines directly above it, up to the nearest line with nothing on it:",
    ...blocks(around.before),
    "The lines directly below it, up to the nearest line with nothing on it:",
    ...blocks(around.after),
    "The nearest lines with text above those, as far as they run together:",
    ...blocks(around.blockAbove),
    "The nearest lines with text below those, as far as they run together:",
    ...blocks(around.blockBelow),
  ]);

  const governs: string[] = ["Text you marked as saying something about this value, besides the lines the quoted text stands among:"];
  if (binding.governing.spans.length === 0) governs.push("(none)");
  binding.governing.spans.forEach((span, index) => {
    if (span.end <= span.start || span.end > criteria.length) throw new Refused("a text marked as governing lies outside the criteria text");
    const lines = criteria.slice(span.start, span.end).split("\n").map((line) => line.replace(/\r$/, ""));
    if (lines.some(unseen)) throw new Refused("the quote or a line shown with it holds characters that are not seen");
    governs.push(`Marked text ${index + 1} of ${binding.governing.spans.length}, characters ${span.start} to ${span.end} of the criteria text:`, ...blocks(lines));
  });
  governs.push(`(${binding.governing.nothingElse})`, NOTHING_ELSE(n));
  section("WHAT GOVERNS THIS REQUIREMENT", governs);

  section("WHAT IS CHECKED", [
    `Comparison: ${binding.comparison.operator}.`,
    "After the steps below,",
    ...readingWords(binding.observation),
    `must show ${valueWords(binding.expected.value, binding.observation)}`,
    ...place(binding.expected),
    "Any other number shown there on every reading can be reported as a failure of this requirement. No rounding, no tolerance, no conversion between units.",
  ]);

  const steps: string[] = [];
  binding.steps.forEach((step, index) => {
    const label = `Step ${index + 1} of ${binding.steps.length}:`;
    switch (step.kind) {
      case "open":
        steps.push(`${label} open the page at ${step.path}.`);
        break;
      case "fill":
        steps.push(`${label} on the page at ${step.path}, type into`, ...locatorWords(step.locator));
        if (step.value.from === "literal") steps.push("this text, which is not from the criteria text:", ...shown(step.value.text));
        else steps.push(`the value the setup gave back in its field ${step.value.field}, which is not from the criteria text.`);
        break;
      case "act":
        steps.push(`${label} on the page at ${step.path}, press`, ...locatorWords(step.locator));
        steps.push(step.expects.write === "one" ? `It must send exactly one write: ${step.expects.method} ${step.expects.path}.` : "It must send no write.");
        break;
      case "see":
        steps.push(`${label} before the check goes on,`, ...readingWords(step.reading), `must show ${valueWords(step.expected.value, step.reading)}`);
        if (step.expected.from === "quote") steps.push(...place(step.expected));
        else steps.push("This value is not from the criteria text.");
        steps.push("If it does not, the check says nothing about the requirement: that is never a failure.");
        break;
    }
  });
  section("STEPS", steps);

  // Only for a check carried out after a journey: a binding without `after` is rendered as it always was.
  const after = binding.after;
  if (after !== undefined) {
    const [what, unverified] = AFTER_A_JOURNEY(after.bindingId, after.bindingSha256);
    section("AFTER A JOURNEY", [what!, ...(seesNothingAfterJourney(binding) ? [AFTER_A_JOURNEY_SEEING_NOTHING] : []), unverified!, `(${after.affirmed})`, ASSOCIATION]);
  }

  section(
    "SETUP",
    binding.setup.kind === "fresh-browser"
      ? [after === undefined ? "A new browser with nothing stored. Nothing is sent to the application before the steps." : AFTER_A_JOURNEY_SETUP]
      : [
          `A new browser with nothing stored. Before the steps, the engine sends ${binding.setup.method} ${binding.setup.path} with this body, with a key of its own for the run where {{key}} stands:`,
          ...shownEscaped(binding.setup.body),
        ],
  );

  section("WHAT IS NOT COUNTED OR IS TOLERATED", [
    "Requests the application sends by itself, which are not counted as writes:",
    ...(binding.background.length === 0 ? ["(none)"] : binding.background.map((entry) => `- ${entry.method} ${entry.path}`)),
    "Answers of 400 or above that are accepted as normal:",
    ...(binding.tolerated.length === 0 ? ["(none)"] : binding.tolerated.map((entry) => `- ${entry.method} ${entry.path} answering ${entry.status}`)),
  ]);

  section("HOW THE BROWSER IS SET", [`Language: ${binding.locale}. Time zone: ${binding.timezone}.`]);

  const seconds = (count: number) => `${count} ${count === 1 ? "second" : "seconds"}`;
  section("TIMES", [
    `A page may take up to ${seconds(binding.drawing.within)} after loading to show its value. A number still shown then is taken as the page's value: a page that shows a number first and corrects it later than that can be reported as failed.`,
    `The application may take up to ${seconds(binding.settling.within)} to show a write.`,
    `The value is read ${binding.settling.readings} times on pages opened anew, and once more on one page that is kept open.`,
  ]);

  section("WHAT YOU AFFIRMED", [`(${binding.affirmed})`, affirmationOf(binding, n)]);

  const confirmed: string[] = [`Wording list version ${binding.safeguardVersion}.`];
  if (binding.confirmations.length === 0) confirmed.push("Nothing was asked about the wording of this requirement.");
  binding.confirmations.forEach((entry, index) => {
    if (entry.end <= entry.start || entry.end > criteria.length) throw new Refused("a confirmation's place lies outside the criteria text");
    const raised = criteria.slice(entry.start, entry.end).split("\n").map((line) => line.replace(/\r$/, ""));
    if (raised.some(unseen)) throw new Refused("the quote or a line shown with it holds characters that are not seen");
    confirmed.push(`Question ${index + 1} of ${binding.confirmations.length} (${entry.code}): ${questionOf(binding, entry.code, n)}`, `The marked text, characters ${entry.start} to ${entry.end} of the criteria text:`, ...blocks(raised));
  });
  section("WHAT YOU CONFIRMED", confirmed);

  const text = `${out.join("\n")}\n`;
  // A place that begins or ends inside a pair leaves half of it: text with no one spelling in bytes.
  if (LONE_HALF.test(text)) throw new Refused("a text or a place holds half a character");
  return text;
}

// ---- the questions an approver must have been asked ----------------------------

/** Why the wording of a binding's text refuses it. Fixed words: a place and a kind, nothing of the text. */
const WORDING_PLACES = {
  quote: "its quote, or a line of the block it stands in,",
  governing: "a text marked as governing its quote",
} as const;
type WordingPlace = keyof typeof WORDING_PLACES;
const WORDING_SAYS: Record<Exclude<WordingKind, "if">, string> = {
  bound: "words a bound, a comparison, a range or an approximation",
  negation: "words a negation, or a sign as a word",
  change: "words a change or a share",
  hedge: "words something that holds only sometimes",
  rate: "puts a word that makes a number a rate or an addition directly beside a value taken from it",
  otherwise: "names a condition that is in another sentence",
};
export const QUESTION_REFUSALS = {
  notPlaced: "the wording of its text cannot be placed, so it cannot be asked about",
  notPlain: "its quote, a line of the block it stands in, or a text marked as governing it is not plain text: it holds something that is written one way and drawn another, or a character outside the plain ones",
  tooMuchAround: "more text stands around its quote, or is marked as governing it, than the approver can be shown",
  notWholeLines: "its quote is not whole lines of the criteria text",
  markupBlocks: "its criteria text holds markup, a comment or front matter (or a mark or a line end that can hide one), which can change how a requirement far from it is drawn; such a text is not judged until that is supported",
  governingNotLines: "a text marked as governing it is not whole lines of the criteria text with a line with nothing on it (or an end of the text) on either side, or is nothing but empty lines",
  besideValue: "a value taken from its quote does not stand between words: something other than a letter (a digit, a bracket, a hyphen, a sign of a share) or a word that multiplies it stands beside it in its block, so that it is not plainly that number",
  twoNumbers: "its quote, a line of the block it stands in, or a text marked as governing it joins two numbers as a range or a choice",
  governingInBlock: "a text marked as governing it lies in the block its quote stands in, which is judged already",
  valueNotNumber: "a value is not at one whole number of its quote, as the engine reads numbers",
  missing: "a question this engine asks of its text was not confirmed",
  unasked: "it carries a confirmation of a question this engine does not ask of its text",
  tooManyQuestions: "its text raises more questions than a binding can carry confirmations of",
} as const;

export type Questions = { ok: true; questions: z.infer<typeof Confirmation>[] } | { ok: false; refusals: string[] };

/**
 * Whether a line reads the same written and drawn, as far as a rule can say: nothing in it but letters of the
 * English alphabet, digits, spaces and a short list of plain punctuation ( . , ; : ! ? ' " ( ) % $ and the signs
 * of the pound and the euro, and the hyphen ), after at most one sign at its beginning that makes it a heading
 * ("#" to "######") or an item ("-", "*", "+"), which must have text after it. No mark of emphasis or of code,
 * no backslash, no bracket of a link, nothing that stands for another character, no tab, and no letter, sign or
 * unseen character from outside that list.
 *
 * Nor what is drawn, or read, as something else than it is written:
 * - a line of "-" alone (which makes a heading of the line above it, or a rule), a line that begins as a numbered
 *   item (whose number is drawn by its place), a line set in by four spaces, a second sign of an item or a
 *   number of an item after the first sign (an item within an item);
 * - two hyphens or two full stops together (which stand for a dash and for an ellipsis, and are drawn as those
 *   by some), and a word broken at the end of its line by a hyphen;
 * - the signs "+", "=" and "/" anywhere but as the sign of an item: with the plain characters they spell "plus or
 *   minus", "not equal", a fraction and a choice, which the words looked for do not know in those spellings.
 *
 * A text that is not plain is not judged at all: the engine reads a text as it is written, and the approver
 * reads it as it is drawn, and this is the only kind of text of which the two are known to be the same, line by
 * line. (What stands around a line, far from it, can still change how it is drawn: see the design note.)
 */
export function plainLine(line: string): boolean {
  const parts = /^( {0,3})(#{1,6} +|[-*+] +)?([A-Za-z0-9 .,;:!?'"()%$£€-]*)$/.exec(line);
  if (!parts || /^ {4}/.test(line)) return false;
  const sign = parts[2];
  const body = parts[3] ?? "";
  if (sign !== undefined && body.trim() === "") return false;
  // (After the sign of an item: a heading with a number, "## 2. Scope", is drawn as it is written.)
  if (sign !== undefined && !sign.startsWith("#") && /^(?:[-*+]|\d+[.)])(?: |$)/.test(body)) return false;
  if (sign === undefined && body.includes("-") && /^[- ]*$/.test(body)) return false;
  if (sign === undefined && /^\d+[.)](?: |$)/.test(body)) return false;
  if (/--|\.\./.test(body) || /[A-Za-z]-$/.test(body.trimEnd())) return false;
  // A hyphen that touches a digit: a range, a sign, or a word made of a number ("50-100", "100-", "2-item"), and
  // which of them is not for the engine to say. But for the sign of a number: a hyphen directly before a digit,
  // at the beginning of the text or after a space.
  if (/[0-9]-/.test(body) || /(?<!^)(?<! )-[0-9]/.test(body)) return false;
  return true;
}

/**
 * Whether a text of one or more lines is plain: every line of it is (`plainLine`), and **a list is a block of its
 * own**: if any line of the text is an item, every line of it is. So the sign of an item never stands under a
 * line that is not one, where written it reads as a minus, a plus or a times after the line above ("is" and then
 * "- 100", or "100" and then "- twenty") and drawn it is the mark of an item. A text that introduces a list and
 * the list are two blocks, with a line with nothing on it between them. (Owner's decision, 30 November 2026.)
 */
function plainLines(text: string): boolean {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  if (!lines.every(plainLine)) return false;
  const item = /^ {0,3}[-*+] /;
  const withText = lines.filter((line) => line.trim() !== "");
  return !withText.some((line) => item.test(line)) || withText.every((line) => item.test(line));
}

/**
 * Whether a criteria text holds what can change how lines far from it are drawn, or whether they are drawn at
 * all. A requirement under such a thing may be drawn struck out, folded away or not at all, and no rule of a
 * line can tell. A text that holds one is not judged, wherever in it the requirement stands, until such things
 * are supported. (Owner's decision, 30 November 2026.)
 *
 * - Markup: a "<" directly followed by a letter, "/", "!" or "?", which is how every tag, comment, declaration
 *   and instruction begins, anywhere in the text. Not only at the beginning of a line: a comment opened inside
 *   an item or a quotation runs on over what follows, and a tag opened in the middle of a line and never closed
 *   ("withdrawn: <s>") is carried by a browser into the paragraphs below it.
 * - Front matter: the first line with anything on it begins, after any spaces or tabs, with "---", "+++" or
 *   "{" (the three openers the common site builders take, one of which takes them set in by any amount).
 * - A mark at the very beginning that is not seen (U+FEFF), which hides either from a reader that
 *   does not drop it; and a line that ends in a carriage return alone, which is the end of a line to some
 *   readers and not to this one.
 */
export function holdsMarkupBlocks(criteria: string): boolean {
  if (criteria.startsWith("\ufeff") || /\r(?!\n)/.test(criteria)) return true;
  if (/<[A-Za-z\/!?]/.test(criteria)) return true;
  const first = criteria.split("\n").map((line) => line.replace(/\r$/, "")).find((line) => line.trim() !== "");
  return first !== undefined && /^[ \t]*(?:---|\+\+\+|\{)/.test(first);
}

/**
 * The questions the engine itself raises about the text a binding rests on,
 * or why that text refuses the binding outright. Worked out from the criteria
 * text and the binding alone; what a binding says it was asked plays no part.
 *
 * Two kinds of place are judged, and the engine guesses at neither: the block
 * the quote stands in (every line above and below it up to a line with
 * nothing on it), read as one text; and each text the approver marked as
 * governing the requirement. What else in the criteria text may say something
 * about the value is not looked for: the approver has affirmed that nothing
 * does, and that is a person's word, signed, not the engine's finding.
 *
 * Every line judged must be plain text (`plainLine`). A bound or a negation
 * refuses wherever it stands; so does a change, a hedge or a condition from
 * another sentence. A word that can make a number a rate is asked about,
 * unless it stands directly beside a value in the quote's block, which
 * refuses. A condition is asked about. Lines of the quote's block that are
 * not the quote are asked about.
 */
export function questionsOf(binding: BindingV2, criteria: string): Questions {
  const { start, end } = binding.quote;
  const quote = criteria.slice(start, end);
  const wholeLines = (from: number, to: number) => {
    const endsLine = to === criteria.length || criteria[to] === "\n" || (criteria[to] === "\r" && criteria[to + 1] === "\n");
    return to > from && to <= criteria.length && (from === 0 || criteria[from - 1] === "\n") && endsLine && !/[\r\n]$/.test(criteria.slice(from, to));
  };
  if (!wholeLines(start, end)) return { ok: false, refusals: [QUESTION_REFUSALS.notWholeLines] };
  if (holdsMarkupBlocks(criteria)) return { ok: false, refusals: [QUESTION_REFUSALS.markupBlocks] };

  // Every line, with where it begins in the text.
  const lines: { text: string; at: number }[] = [];
  let offset = 0;
  for (const line of criteria.split("\n")) {
    lines.push({ text: line.replace(/\r$/, ""), at: offset });
    offset += line.length + 1;
  }
  const first = criteria.slice(0, start).split("\n").length - 1;
  const last = criteria.slice(0, end).split("\n").length - 1;
  const lineEnd = (index: number) => lines[index]!.at + lines[index]!.text.length;
  // A line with nothing on it, as the text shown to the approver has it: spaces and tabs only.
  const blank = (index: number) => /^[ \t]*$/.test(lines[index]!.text);

  const refusals = new Set<string>();
  const done = (): Questions => ({ ok: false, refusals: [...refusals].sort(byCodeUnit) });
  const questions = new Map<string, z.infer<typeof Confirmation>>();
  const ask = (code: ConfirmationCode, from: number, to: number) => questions.set(`${from} ${to} ${code}`, { code, start: from, end: to });

  // No more than can be shown: what is judged is what the approver is shown.
  if (quote.length > MAX_AROUND) return { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] };

  // The block the quote stands in: every line above and below it up to a line with nothing on it.
  let top = first;
  while (top > 0 && !blank(top - 1)) top--;
  let bottom = last;
  while (bottom < lines.length - 1 && !blank(bottom + 1)) bottom++;
  const block = { from: lines[top]!.at, to: lineEnd(bottom) };
  if (block.to - block.from > 3 * MAX_AROUND) return { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] };
  if (top < first) ask("whole-statement", block.from, lineEnd(first - 1));
  if (bottom > last) ask("whole-statement", lines[last + 1]!.at, block.to);

  // What the approver marked as governing: whole lines, with something on them, outside that block, and no more
  // of each than can be shown. (That they are in their sequence and apart is a rule of the binding's shape.)
  for (const span of binding.governing.spans) {
    // Whole blocks, as the quote's block is: a wording that runs over the lines of a paragraph is read whole or not at all.
    const firstLine = criteria.slice(0, span.start).split("\n").length - 1;
    const lastLine = criteria.slice(0, Math.max(span.start, span.end - 1)).split("\n").length - 1;
    const wholeBlock = wholeLines(span.start, span.end) && (firstLine === 0 || blank(firstLine - 1)) && (lastLine >= lines.length - 1 || blank(lastLine + 1)) && !blank(firstLine) && !blank(lastLine);
    if (span.start < block.to && span.end > block.from && span.end <= criteria.length) refusals.add(QUESTION_REFUSALS.governingInBlock);
    else if (!wholeBlock) refusals.add(QUESTION_REFUSALS.governingNotLines);
    else if (span.end - span.start > MAX_AROUND) refusals.add(QUESTION_REFUSALS.tooMuchAround);
  }
  if (refusals.size > 0) return done();

  // The values taken from the quote: each is one whole number of it as the engine reads numbers, and it is that
  // number, with its sign, that a word may stand directly beside.
  const numbers = quotedNumbers(quote);
  const values: { from: number; to: number }[] = [];
  for (const value of [binding.expected, ...binding.steps.flatMap((step) => (step.kind === "see" && step.expected.from === "quote" ? [step.expected] : []))]) {
    if (!numbers.some((number) => number.start === value.start && number.end === value.end)) {
      refusals.add(QUESTION_REFUSALS.valueNotNumber);
      continue;
    }
    values.push({ from: start + value.start, to: start + value.end });
  }
  // The block as it is said: the sign of an item or a heading at the beginning of a line is not part of what the
  // line says. (Put out by spaces, so that every place stays as it is.)
  const unsigned = (text: string) => text.replace(/^( {0,3})(#{1,6}|[-*+])(?= )/gm, (_whole, space: string, sign: string) => space + " ".repeat(sign.length));
  const blockSaid = unsigned(criteria.slice(block.from, block.to));
  // A value is plainly its number only by what stands beside it in its block, read as one line: going out from
  // it over space (a line's end is space), quotation marks, a sign of money and the stops of a sentence, the
  // nearest thing on either side is a letter or the end of the block. Not a digit (a group of a longer number,
  // or a second number), not a bracket (a negative amount, or a number put in brackets), not a hyphen (a sign).
  // And the word after it does not multiply it.
  // (Of a block that is plain text: one that is not is refused as that, below, and nothing else is said of it.)
  const blockPlain = plainLines(criteria.slice(block.from, block.to));
  for (const value of blockPlain ? values : []) {
    const before = blockSaid.slice(0, value.from - block.from).replace(/[\s"'$\u00a3\u20ac.,;:!?]+$/, "");
    const after = blockSaid.slice(value.to - block.from).replace(/^[\s"'$\u00a3\u20ac.,;:!?]+/, "");
    const beside = (text: string) => text === "" || /^[A-Za-z]$/.test(text);
    if (!beside(before.slice(-1)) || !beside(after.slice(0, 1)) || /^(?:thousands?|millions?|billions?|trillions?|hundreds?|dozens?|score|lakhs?|crores?|grand|gross)\b/i.test(after)) refusals.add(QUESTION_REFUSALS.besideValue);
  }
  // Between a word and a value: nothing but space, a currency sign, a sign of the number, brackets and quotation marks.
  const onlyMoney = (text: string) => /^[\s$\u00a3\u20ac\-()"']*$/.test(text);

  const look = (place: WordingPlace, from: number, to: number) => {
    const text = criteria.slice(from, to);
    // Plain text, line by line, or it is not judged.
    if (!plainLines(text)) return void refusals.add(QUESTION_REFUSALS.notPlain);
    // The sign of an item or a heading at the beginning of a line is not part of what the line says: a wording
    // that runs from one line to the next is found across it, and the sign of an item is not a hyphen between two numbers.
    const said = unsigned(text);
    // Two numbers joined as a range or a choice: "to", "or" or a hyphen that is not inside a word, with a number
    // within three words of it on either side, and nothing else between but space, the stops of a clause, a
    // sign of money, a bracket or a quotation mark. ("100 units to 200 units"; "100, or 200".)
    // (A word may be joined of words by hyphens and end in a full stop: "gold-tier", "pts.". A hyphen joins two
    // numbers only where no letter stands on either side of it: "2-item" is a word.)
    const between = `[\\s.,;:!?()"'$\\u00a3\\u20ac]`;
    const near = `${between}*(?:[A-Za-z]+(?:-[A-Za-z]+)*${between}+){0,3}`;
    if (new RegExp(`[0-9]${near}(?:\\bto\\b|\\bor\\b|(?<![A-Za-z])-(?![A-Za-z]))${near}[0-9]`, "i").test(said)) refusals.add(QUESTION_REFUSALS.twoNumbers);
    const hits = wordingHits(said);
    if (!hits) return void refusals.add(QUESTION_REFUSALS.notPlaced);
    const refuse = (kind: Exclude<WordingKind, "if">) => void refusals.add(`${WORDING_PLACES[place]} ${WORDING_SAYS[kind]}`);
    for (const hit of hits) {
      const [hitFrom, hitTo] = [from + hit.start, from + hit.end];
      switch (hit.kind) {
        case "bound":
        case "negation":
        case "change":
        case "hedge":
        case "otherwise":
          refuse(hit.kind);
          break;
        case "rate": {
          const said = asRead(criteria.slice(hitFrom, hitTo));
          const before = ["by", "plus", "another", "extra", "additional"].includes(said) && values.some((value) => value.from >= hitTo && onlyMoney(criteria.slice(hitTo, value.from)));
          const after = said === "plus" && values.some((value) => value.to <= hitFrom && onlyMoney(criteria.slice(value.to, hitFrom)));
          if (place === "quote" && (before || after)) refuse("rate");
          else ask("not-a-rate", hitFrom, hitTo);
          break;
        }
        case "if":
          ask("condition-established", hitFrom, hitTo);
          break;
      }
    }
  };
  look("quote", block.from, block.to);
  for (const span of binding.governing.spans) look("governing", span.start, span.end);

  if (refusals.size > 0) return done();
  // A binding carries no more confirmations than its shape allows. A text that raises more could never stand as a
  // binding: it is refused here, in words of its own, so that nobody is asked questions whose answers cannot be signed.
  if (questions.size > MAX_CONFIRMATIONS) return { ok: false, refusals: [QUESTION_REFUSALS.tooManyQuestions] };
  return { ok: true, questions: [...questions.values()].sort((a, b) => a.start - b.start || a.end - b.end || byCodeUnit(a.code, b.code)) };
}

/** What is wrong with the confirmations a binding carries, held against the engine's own questions: none, or fixed words. */
export function confirmationProblems(binding: BindingV2, criteria: string): string[] {
  const asked = questionsOf(binding, criteria);
  if (!asked.ok) return asked.refusals;
  const key = (entry: { code: string; start: number; end: number }) => `${entry.start} ${entry.end} ${entry.code}`;
  const mine = new Set(asked.questions.map(key));
  const theirs = new Set(binding.confirmations.map(key));
  const problems: string[] = [];
  if ([...mine].some((entry) => !theirs.has(entry))) problems.push(QUESTION_REFUSALS.missing);
  if ([...theirs].some((entry) => !mine.has(entry))) problems.push(QUESTION_REFUSALS.unasked);
  return problems;
}
