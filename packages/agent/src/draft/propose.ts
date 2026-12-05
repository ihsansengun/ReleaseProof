/**
 * Drafted checks: suggestions for approved checks ("bindings", format version 2), made by software from a
 * criteria text and a page inventory. Design: docs/design/DRAFTED-CHECKS.md.
 *
 * A DRAFT SET IS A SUGGESTION. NOTHING IN IT IS APPROVED, AND NOTHING IN IT IS EVIDENCE. No check is carried
 * out here, nothing is compared with a page, and no outcome of any kind comes of it. A draft becomes a check
 * only when a person has read it on the approval screen and approved it there; what it then comes to is
 * decided by the engine when it carries the check out.
 *
 * Two parts, kept apart:
 *
 *   - A PROPOSER says which line of the criteria text could be checked on which page, by which steps, in which
 *     element. Its reply is data nobody trusts: later it may be the output of a language model that has read
 *     the words of a hostile page. It is copied as plain data within limits, read by a strict shape, and never
 *     run.
 *   - CODE, here, does everything else. It builds each binding itself. The quote is the criteria line the
 *     proposer named by its number, taken from the criteria text. The expected value and its place are a
 *     number the engine's own reader of quoted numbers finds in that line. The criteria's id and hash, the
 *     places and the versions are worked out here. The times, the language and the time zone are fixed here.
 *     What only an approver can say (the two affirmations, the answers to the engine's questions, which other
 *     text governs the requirement, the hash of the text that was approved) is never produced.
 *
 * A proposal is kept only if the engine's own rules for approval, and the rules the runner holds a check to
 * before it carries it out, have nothing against the binding built from it, and everything it names is in the
 * inventory. One whose condition rests on a value of the proposer's own is not kept as a proposal: it is listed
 * apart, as one that still needs that value from someone who knows it. Everything else is listed with the reason, in fixed words
 * that repeat nothing a proposer or a page wrote.
 *
 * Of an inventory taken after an approved check's journey, given that journey's binding (`journey`, held to the one
 * the inventory names by its id and hash), a draft that only opens pages and reads is a check carried out after that
 * journey: code writes `after` (the journey's id and hash) and the journey's language and time zone, and holds the
 * draft to the rules of such a check and of the two together. It needs no condition of its own: the journey's are its
 * conditions (the owner's decision D1, 5 December 2026, docs/design/READ-AFTER-JOURNEY.md). Nothing here affirms that
 * the journey establishes the state the requirement is about: only its approver does.
 *
 * No model is called from this file, nothing is sent anywhere, and nothing is written or said aloud.
 */
import { z } from "zod";
import { AFFIRMED, BindingV2, bindingV2Sha256, FORMAT_2, interpretationOf, JOURNEY_ESTABLISHES_STATE, NOTHING_ELSE_GOVERNS, QUESTION_REFUSALS, questionsOf, TEMPLATE_VERSION, type ConfirmationCode } from "../remote/binding-v2.ts";
import { FIXTURE_KEY_PLACEHOLDER } from "../remote/binding.ts";
import { PAIR_WORDS, pairProblems } from "../remote/check-rules.ts";
import { checkProblems, criteriaProblems } from "../remote/check.ts";
import { sha256Hex } from "../remote/request.ts";
import { SAFEGUARD_VERSION } from "../remote/safeguard.ts";
import { quotedNumbers } from "../validate.ts";
import { approvalProblems, PaidApprovalFile, setupsSha256, type PaidApproval } from "./paid-approval.ts";
import { criteriaWords, shownElement, TEST_ID_WORD, TEST_ID_WORDS_MOST } from "./strict-view.ts";

// ---- limits ----------------------------------------------------------------------

/** The most a draft set, and what it is made from, may hold. */
export const DRAFT_LIMITS = {
  /** Code units of criteria text: the farthest place a binding can name. */
  criteriaLength: 200_000,
  /** Lines with text in the criteria. Each is judged by the engine's rules once for each number it states. */
  lines: 400,
  /** Proposals kept, whatever is asked for. */
  proposals: 200,
  /** Entries of each list of a reply that are read at all. */
  replyEntries: 400,
  /** Values (texts, numbers, lists, objects) one entry of a reply may be made of, and how deep they may lie. */
  entryValues: 2_000,
  entryDepth: 12,
  /** The longest text anywhere in a reply, and the longest a reason of a proposer's may be. */
  replyText: 4_000,
  rationaleLength: 500,
  noteLength: 300,
  /** Steps of one check: the format's own limit, held again by the format's shape. */
  steps: 60,
  /** What an inventory may hold: the page inventory's own limits. */
  pages: 20,
  elementsPerPage: 200,
  /** Setups an application offers. */
  fixtures: 10,
  /** How long a proposer is waited for, each time it is asked, unless another time is given; and the longest that may be given. */
  answerMs: 120_000,
  mostAnswerMs: 600_000,
} as const;

/** Where the value of a condition can come from: the quoted line, another line of the criteria text, or the proposer itself. */
export type ConditionValueSource = "quote" | "line" | "literal";
/**
 * THE ONE PLACE THAT SAYS which of those let a draft stand as an ordinary proposal. A value the quoted line
 * itself states does. A value of the proposer's own ("literal") does not, by the owner's ruling of 2 December
 * 2026 (preconditions come from owner-approved requirements, signed configuration or independently observed
 * runtime state; the AI never invents one). Nor, since the owner approved the precondition design of 3 December
 * 2026 (docs/design/PRECONDITION-SUPPORT.md), does a figure ANOTHER line of the criteria text states ("line"):
 * that is another statement's expected answer, and "another requirement's expected answer alone is not proof
 * that a precondition holds". A draft that rests on either is listed apart (`needsConditionValue`), for a person
 * to confirm or replace, so that nothing can take a guess, or another statement's answer, for knowledge.
 */
export const CONDITION_VALUES_THAT_STAND: readonly ConditionValueSource[] = Object.freeze(["quote"] as const);
/** What is said of a value of the proposer's own, wherever one is listed. */
export const PROPOSERS_OWN_VALUE = "unverified suggestion of the proposer, not from the criteria";
/**
 * Why a draft of an inventory taken after an approved check's journey waits for a person:
 *   - "journey-not-given": that journey's binding was not given (`journey`), so nothing here holds the draft to it;
 *   - "journey-steps": it has a setup of its own, or a step that types or presses: a journey of its own;
 *   - "condition-value": it only opens pages and reads, but a condition of its own sees a value its own line does
 *     not state (another line's figure, or the proposer's own). The rules of such a check and its journey are not
 *     asked of it here (the owner's decision of 5 December 2026 on repair requests): no value of the proposer's own
 *     is held against the journey while drafting. So such a read can wait though no value a person states would let
 *     it stand (one that reads the journey's own element, say). The approval kit's rules of a set ask them of it once
 *     its values are stated, and the runner before it runs; the dashboard cannot yet make a check of a read with
 *     stated values. Where such a read is placed is put to the owner (5 December 2026).
 */
export type AfterJourneyWait = "journey-not-given" | "journey-steps" | "condition-value";
/**
 * Said of every draft of an inventory taken after an approved check's journey (`afterJourney`) that is no proposal:
 * its pages were read in that journey's browser, signed in, and why it waits. Without the journey's binding, no
 * draft of such an inventory is a proposal: it would read those pages in a new browser, without the journey, and a
 * check must never assume silently that its starting state holds. A person decides what it is run after. (The words
 * for that case are the ones every such draft carried before the journey could be given.)
 */
export function afterJourneyNote(bindingId: string, why: AfterJourneyWait = "journey-not-given"): string {
  const read = `The pages it reads were read after the journey of the approved check "${bindingId}", in that journey's browser, signed in.`;
  if (why === "journey-steps") return `${read} It has a setup of its own, or a step that types or presses: it is a journey of its own, never a check carried out after that one, and as it stands it would read those pages in a new browser, without it. A person approves its journey, or replaces it.`;
  if (why === "condition-value") return `${read} It only opens pages and reads, and would be carried out after that journey; but a condition of its own sees a value its own line of the criteria text does not state (another line's figure, or the proposer's own), and such a value is no basis for a condition. A person states each such value first. The rules of a check carried out after a journey, taken with that journey, were not asked of it here, so that no value of the proposer's own is held against the journey while drafting: the engine's approval kit holds them, for an approval screen to ask of it with that journey before it is approved, and the runner asks them again before a run and before it is carried out.`;
  return `${read} It does not do that journey itself: as it stands it would read those pages in a new browser, without it. Nothing says it is run after that journey; a person decides what it is run after.`;
}
/**
 * Said of every proposal drafted with the approved journey its inventory was taken after: a check carried out after
 * that journey (`after`), by the owner's decision D1 of 5 December 2026. What only its approver can affirm is named,
 * and not affirmed.
 */
export function readAfterJourneyNote(bindingId: string, sha256: string, seesNothing: boolean): string {
  return `It is carried out only after the journey of the approved check "${bindingId}" (binding ${sha256}), in that journey's browser, in the same run, and never by itself: the pages it reads were read there, signed in. It has no setup of its own and does nothing in the application; its language and time zone are the journey's.${seesNothing ? " It sees no value of its own before it reads: the conditions it rests on are the journey's." : ""} Whoever approves it affirms that the journey establishes the state its requirement is about (${JOURNEY_ESTABLISHES_STATE}); nothing here affirms it. A set holds at most one check carried out after one journey.`;
}
/** What is said of a value that is a figure another line of the criteria text states, wherever one is listed. */
export const ANOTHER_LINES_FIGURE = "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition";

/**
 * What every draft carries where a format-2 binding has a setting of the engine's own. A proposer cannot
 * choose any of them: they are the values the checks written by hand so far use.
 */
export const DRAFT_DEFAULTS = {
  locale: "en-US",
  timezone: "UTC",
  /** How long the application may take to show a write, in seconds, and how many final readings are made. */
  settling: { within: 2, readings: 3 },
  /** How long a page may take to show its value, in seconds. */
  drawing: { within: 2 },
} as const;

// ---- what is read: the inventory, the setups, the criteria -----------------------

const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** Control and format characters and blanks that are not space: the rule for criteria text. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}͏ᅟᅠ⠀ㅤ]/u;
/** One line of text that reads as what it is. */
const seenText = (text: string) => !LONE_HALF.test(text) && !UNSEEN.test(text);

/** The rules of a binding's own shape for a path and for a locator, asked of that shape. */
const READING = BindingV2.shape.observation.shape;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const Name = z.string().regex(NAME);
const WriteMethod = z.enum(["POST", "PUT", "PATCH", "DELETE"]);

const ListedElement = z.strictObject({
  locator: READING.locator,
  kind: z.enum(["number", "amount", "text", "field", "button", "link"]),
  nearbyText: z.string().max(1_000),
  secretField: z.boolean(),
});
const ListedPage = z.strictObject({
  path: READING.path,
  title: z.string().max(1_000),
  elements: z.array(ListedElement).max(DRAFT_LIMITS.elementsPerPage),
  truncated: z.boolean(),
  skippedAmbiguous: z.number().int().min(0),
  skippedWithDigits: z.number().int().min(0),
  skippedUnaddressable: z.number().int().min(0),
  /** Only in an inventory taken after an approved journey: how many texts were left out for holding a value that journey used. A number. */
  skippedJourneyValue: z.number().int().min(0).optional(),
  otherHostBlocked: z.boolean(),
  /** Present when nothing of the page was taken. Such a page can be named by no draft. */
  notTaken: z.string().max(100).optional(),
  /** Present, with `notTaken`, when the page was never opened: the time for the whole inventory was over before its turn. */
  notReached: z.literal(true).optional(),
});
/**
 * A page inventory as it is read here: the shape the engine's inventory of pages writes, held strictly, since
 * it comes from a file. Whether its hash is the hash of what it holds is asked by whoever reads the file.
 *
 * One taken after an approved check's journey says so (`afterJourney`: the run, and that check's id and hash),
 * and its hash covers that. It is carried into what is drafted. Without that check given (`journey`), no draft of it
 * is a proposal: each rests on that journey's starting state, which it does not reach itself, and says so
 * (`afterJourneyNote`). With it, a draft that only opens pages and reads may be one: a check carried out after that
 * journey (`readAfterJourneyNote`).
 */
export const DraftInventory = z.strictObject({
  origin: z.string().max(300),
  afterJourney: z.strictObject({ runId: z.uuid(), bindingId: Name, bindingSha256: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  pages: z.array(ListedPage).max(DRAFT_LIMITS.pages),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type DraftInventory = z.infer<typeof DraftInventory>;
type Listed = z.infer<typeof ListedElement>;
type ListedLocator = Listed["locator"];

/**
 * One setup an application offers: a write the engine sends before the steps, with a key of its own for the
 * run where the placeholder stands in the body. It is given by whoever asks for drafts, never by a proposer:
 * a proposer names a setup by `name`, and may fill a field with one of `fields` of what the setup gives back.
 */
export const DraftFixture = z.strictObject({
  name: Name,
  method: WriteMethod,
  path: READING.path,
  body: z.string().min(1).max(4_000),
  fields: z.array(Name).max(20),
});
export type DraftFixture = z.infer<typeof DraftFixture>;

const DraftInputShape = z.strictObject({
  criteria: z.strictObject({ revisionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), sha256: z.string().regex(/^[0-9a-f]{64}$/), text: z.string().min(1).max(DRAFT_LIMITS.criteriaLength) }),
  inventory: DraftInventory,
  fixtures: z.array(DraftFixture).max(DRAFT_LIMITS.fixtures),
  maxProposals: z.number().int().min(1),
  // The application's own test-id words, from a file it keeps (strict-view.ts): only for what a model is shown of
  // pages read signed in. Each once, in no particular sequence.
  testIdWords: z
    .array(z.string().regex(TEST_ID_WORD))
    .max(TEST_ID_WORDS_MOST)
    .refine((words) => new Set(words).size === words.length, { message: "a test-id word is given twice" })
    .optional(),
  // The approved check whose journey the inventory was taken after (`--journey`), as it was approved: held to the
  // inventory's `afterJourney` by its id and hash. Never handed to a proposer: it decides only what is kept.
  journey: BindingV2.optional(),
});
export type DraftInput = z.infer<typeof DraftInputShape>;

// ---- what a proposer may say -----------------------------------------------------

/** Why a line has no draft. `text-not-judged` and `no-answer` only code says; the others a proposer may say too, and where code knows a reason for a line, code's is the one that is given. */
export const NOT_PROPOSED_REASONS = [
  /** The line states no number, as the engine reads numbers. */
  "no-number",
  /** The engine's wording rules refuse the line: it words a bound, a negation, a change, a rate, or two numbers joined. */
  "not-an-equality",
  /** The engine does not judge the line's text at all: it is not plain text, holds characters that are not seen, or cannot be shown whole. */
  "text-not-judged",
  /** The proposer said nothing of the line. */
  "no-answer",
  "no-element",
  "ambiguous-element",
  "unsupported-step",
  /**
   * An element was found for the line, and no value is known for a condition that a check of it must see on the
   * way: such a value must be stated (by the line itself, or by the steps before it), and what a page shows is not
   * in an inventory. A proposer that says it may say why in its own words; the rules proposer's are in its note.
   */
  "no-condition-value",
] as const;
export type NotProposedReason = (typeof NOT_PROPOSED_REASONS)[number];
const SAID_BY_PROPOSER = ["no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value"] as const;

const Count = z.number().int().min(1).max(100_000);
const ProposedReading = { path: z.string().max(500), locator: READING.locator, unit: z.enum(["currency-units", "currency-hundredths"]).optional() };
/**
 * Where a condition's value comes from. `quote`: the number of the quoted line, by its count in the line.
 * `line`: a number another line of the criteria text states, by that line's number and the count in it (code
 * takes the value from the text). `literal`: a value of the proposer's own, which nothing here can hold
 * against anything.
 */
const ProposedValue = z.discriminatedUnion("from", [
  z.strictObject({ from: z.literal("quote"), number: Count }),
  z.strictObject({ from: z.literal("line"), line: Count, number: Count }),
  z.strictObject({ from: z.literal("literal"), value: z.string().max(40) }),
]);
const ProposedStep = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open"), path: z.string().max(500) }),
  z.strictObject({
    kind: z.literal("fill"),
    path: z.string().max(500),
    locator: READING.locator,
    value: z.discriminatedUnion("from", [z.strictObject({ from: z.literal("literal"), text: z.string().max(500) }), z.strictObject({ from: z.literal("fixture"), field: z.string().max(64) })]),
  }),
  z.strictObject({
    kind: z.literal("act"),
    path: z.string().max(500),
    locator: READING.locator,
    expects: z.discriminatedUnion("write", [z.strictObject({ write: z.literal("one"), method: WriteMethod, path: z.string().max(500) }), z.strictObject({ write: z.literal("none") })]),
  }),
  z.strictObject({ kind: z.literal("see"), ...ProposedReading, value: ProposedValue }),
]);
const Proposal = z.strictObject({
  /** The line of the criteria text the check is for, counted from 1. Its text is taken from the criteria, never from here. */
  line: Count,
  /** Which number of that line is the expected value, counted from 1. May be left out where the line states one. */
  number: Count.optional(),
  id: Name,
  setup: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("fresh-browser") }), z.strictObject({ kind: z.literal("fixture"), name: z.string().max(64) })]),
  steps: z.array(ProposedStep).min(1).max(DRAFT_LIMITS.steps),
  observation: z.strictObject(ProposedReading),
  rationale: z.string().min(1).max(DRAFT_LIMITS.rationaleLength),
});
/** What a proposer may say of one line: where it is read, how it is come to, and why. Nothing else. */
export type ModelProposal = z.infer<typeof Proposal>;
const Said = z.strictObject({ line: Count, reason: z.enum(SAID_BY_PROPOSER), note: z.string().max(DRAFT_LIMITS.noteLength) });
/** The whole of a proposer's reply. */
export type ProposerReply = { proposals: ModelProposal[]; notProposed: z.infer<typeof Said>[] };
/**
 * The shape of a whole reply, for telling a model what to answer with. A reply is still judged entry by entry
 * below, as any other proposer's is: this shape decides nothing about what is kept.
 */
export const PROPOSER_REPLY_SHAPE = z.strictObject({ proposals: z.array(Proposal).max(DRAFT_LIMITS.replyEntries), notProposed: z.array(Said).max(DRAFT_LIMITS.replyEntries) });

/**
 * Said of a proposal that was not kept for a rule asked of it against what its proposer is not shown, and that is
 * therefore never handed back for the one repair (the owner's decision of 5 December 2026 on repair requests: "Close
 * the path that allows the model to validate its own guesses."). Its reasons are kept here, for a person.
 */
export const NOT_HANDED_BACK = "not handed back to the proposer: it was refused for a rule asked of it against what the proposer is not shown, or not shown whole (the journey it would be carried out after; of a model, a setup, or the words found near a field), and the proposer is told nothing of it, not even that it was not kept";

/**
 * A proposal that was not kept, with the engine's reasons: as it is handed back for the one repair, or, with
 * `notHandedBack`, as it is kept for a person alone.
 */
export type Rejected = { id: string; line?: number; reasons: string[]; notHandedBack?: typeof NOT_HANDED_BACK };

/**
 * What suggests. `paid` says whether asking it costs money: nothing here asks one that does. `repair`, where
 * there is one, is asked at most once, with the proposals that were not kept for a reason it can check against
 * what it was given, and the engine's reasons. One not kept for a rule asked against anything it was not given (the
 * journey a check would be carried out after; of a model, the setups and what it is not shown of a page) is never
 * handed to it (`notHandedBack`), and nothing tells it apart from one that was kept.
 */
export interface Proposer {
  readonly kind: "fixture" | "rules" | "model";
  readonly label: string;
  readonly paid: boolean;
  propose(input: DraftInput): Promise<unknown>;
  repair?(input: DraftInput, rejected: readonly Rejected[]): Promise<unknown>;
}

export type NotProposed = { line: number; reason: NotProposedReason; note: string; by: "code" | "proposer" };
export type Drafted = {
  line: number;
  /** A format-2 binding as a proposal carries one: with nothing of an approver's own. Not approved by anyone. */
  binding: Record<string, unknown>;
  /** The proposer's own words for why. They are a proposer's, and establish nothing. */
  rationale: string;
  /** The questions the engine will put to an approver about the wording, by their codes. Nobody has answered them. */
  questions: ConfirmationCode[];
  /** What code has to say of the draft, in fixed words. */
  notes: string[];
};
/**
 * A proposal that would stand but for one thing: a condition of it sees a value that only the proposer states,
 * or a figure that another line of the criteria text states (another statement's answer).
 * It is NOT a proposal and must not be put before an approver as one. Someone who knows what the page shows
 * has to state each such value first.
 */
export type NeedsConditionValue = {
  /** Always this: what it is, so that nothing can take it for a proposal. */
  kind: "needs-condition-value-not-a-proposal";
  line: number;
  id: string;
  /**
   * Each condition whose value does not stand (`CONDITION_VALUES_THAT_STAND`): where it is read, and the value
   * suggested, said to be the proposer's own or a figure another line of the criteria text states.
   */
  conditions: { step: number; path: string; locator: Record<string, unknown>; suggestedValue: string; standing: typeof PROPOSERS_OWN_VALUE | typeof ANOTHER_LINES_FIGURE }[];
  /** The binding as it would be if every suggested value were confirmed by someone who knows. Until then it is no draft. */
  bindingIfConfirmed: Record<string, unknown>;
  rationale: string;
  questions: ConfirmationCode[];
  notes: string[];
};
/** What is said of a step that types or presses, wherever one is listed. */
export const JOURNEY_NOT_APPROVED = "a step of a journey the proposer suggests: nobody has approved it";
/** One step of a draft that types into a field or presses something, as it is put before a person. */
export type JourneyStep =
  | { step: 0; kind: "setup"; name: string; method: string; path: string; standing: typeof JOURNEY_NOT_APPROVED }
  | { step: number; kind: "fill"; path: string; locator: Record<string, unknown>; value: { from: "fixture"; field: string } | { from: "literal"; suggestedText: string; standing: typeof PROPOSERS_OWN_VALUE }; standing: typeof JOURNEY_NOT_APPROVED }
  | { step: number; kind: "act"; path: string; locator: Record<string, unknown>; expects: { write: "none" } | { write: "one"; method: string; path: string }; standing: typeof JOURNEY_NOT_APPROVED };
/**
 * A draft that would stand but that it types into a field or presses something before it reads: a journey. By
 * the owner's ruling of 2 December 2026, drafting covers at first pages reached directly, with no journey before
 * them, and a journey comes only from a setup a person has explicitly approved; the proposer never invents a
 * credential, a permission or a business expectation. So it is NOT a proposal and must not be put before an
 * approver as one: each step it lists, and each text it would type, is the proposer's suggestion, for a person
 * to approve or replace. Any condition's value of the proposer's own is listed with it, as for
 * `NeedsConditionValue`.
 */
export type NeedsJourneyApproval = {
  /** Always this: what it is, so that nothing can take it for a proposal. */
  kind: "needs-journey-approval-not-a-proposal";
  line: number;
  id: string;
  /**
   * Every step that types or presses, in the sequence of the draft. It is empty for a draft listed here only
   * because the pages it reads were read after an approved check's journey (`afterJourneyNote`, in its notes).
   */
  journey: JourneyStep[];
  /** Each condition whose value is the proposer's own, as `NeedsConditionValue` lists them. It may be empty. */
  conditions: NeedsConditionValue["conditions"];
  /** The binding as it would be if a person approved every step listed and confirmed every value. Until then it is no draft. */
  bindingIfApproved: Record<string, unknown>;
  rationale: string;
  questions: ConfirmationCode[];
  notes: string[];
};
export type DraftOptions = {
  /** How long the proposer is waited for, each time it is asked, in milliseconds. */
  timeoutMs?: number;
  /**
   * The owner's approval of paid drafting, read from the file the owner wrote (paid-approval.ts). Without it, a
   * proposer that costs money is refused. With it, only a model proposer of the approved model is asked, and only
   * for the approved criteria text, inventory and setups, on a local target, within the owner's standing ceilings.
   */
  paidApproval?: PaidApproval;
};
export type DraftSet = {
  /** Always this: a set of suggestions. Nothing in it is approved and nothing in it is evidence. */
  kind: "suggestions-not-approved";
  proposals: Drafted[];
  /** Not proposals: each waits for a condition's value from someone who knows it. */
  needsConditionValue: NeedsConditionValue[];
  /** Not proposals: each types or presses something first, and waits for a person to approve that journey. */
  needsJourneyApproval: NeedsJourneyApproval[];
  notProposed: NotProposed[];
  /**
   * Proposals that were not kept, with the engine's reasons. Those marked `notHandedBack` were refused for a rule
   * asked against what the proposer was not shown, and were not handed back for the one repair.
   */
  rejected: Rejected[];
  /** What was wrong with a reply as a whole, in fixed words. */
  replyProblems: string[];
  proposer: { kind: Proposer["kind"]; label: string; paid: boolean };
  /** How often the proposer was handed back what was not kept: never more than once. */
  repairRounds: 0 | 1;
  /** The lines of the criteria text that hold text, counted. Each is in one of the five lists above. */
  lines: number;
  inputSha256: string;
  /**
   * Present when the inventory was taken after an approved check's journey: which run and which check, as the
   * inventory says (its hash covers it). Then, without that check's binding (`journeyGiven` absent), no draft is a
   * proposal: each that would be one is listed in `needsJourneyApproval`. Every draft listed apart says, in its
   * notes, what journey its pages were read after and why it waits (`afterJourneyNote`).
   */
  inventoryTakenAfterJourney?: { runId: string; bindingId: string; bindingSha256: string };
  /**
   * Present when that check's binding was given (`journey`), and found to be the one the inventory names. Then a
   * draft that only opens pages and reads is a check carried out after that journey (`after`), held to the rules of
   * such a check; one whose conditions are all of its own line, or that has none, is held to the rules of the two
   * together too, and is a proposal, and says what it is carried out after (`readAfterJourneyNote`). One that sees a
   * value its own line does not state waits for a person, and the rules of the two are not asked of it here
   * (`afterJourneyNote`, "condition-value").
   */
  journeyGiven?: true;
};
export type DraftRefused = { refused: "input-not-accepted"; problems: string[] };

// ---- the criteria text, line by line ---------------------------------------------

export type CriteriaLine = {
  /** Counted from 1, lines with nothing on them counted too. */
  line: number;
  start: number;
  end: number;
  text: string;
  /** The numbers the line states, as the engine reads them, each with whether the engine's rules would take it as an expected value. */
  numbers: { start: number; end: number; value: string; refusals: string[] }[];
  /** Whether a check can be drafted for the line at all, and why not. */
  standing: { ok: true } | { ok: false; reason: "no-number" | "not-an-equality" | "text-not-judged"; note: string };
};

const NOT_SCREENED = "the engine's rules could not be asked about it";
type Screened = { ok: true; questions: ConfirmationCode[]; whole: BindingV2 } | { ok: false; reasons: string[] };

/**
 * Whether the engine would take a draft: the very questions an approval screen asks of the engine's rules, in
 * their sequence, and then the two sets of rules the runner holds a check to before it carries it out (those
 * that need the criteria text, and those about the journey), so that nothing is kept here that the runner would
 * refuse outright. Both are asked of the binding and the text alone: no browser is had, and nothing is carried
 * out. What only an approver can say is put in as nothing (no marks, no answers), and is not kept: of a check carried
 * out after a journey, that includes its approver's word that the journey establishes the state (`after.affirmed`).
 */
function screened(draft: Record<string, unknown>, criteria: string): Screened {
  try {
    const after = draft.after as Record<string, unknown> | undefined;
    const shaped = BindingV2.safeParse({ ...draft, confirmations: [], affirmed: AFFIRMED, governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS }, interpretationSha256: "0".repeat(64), ...(after === undefined ? {} : { after: { ...after, affirmed: JOURNEY_ESTABLISHES_STATE } }) });
    // Where it is wrong, and not the sentence of the shape's own: that can repeat what a proposer wrote.
    if (!shaped.success) return { ok: false, reasons: shaped.error.issues.slice(0, 5).map((issue) => `${issue.path.map((part) => String(part).replace(/[^A-Za-z0-9]/g, "?").slice(0, 40)).join(".") || "the draft"}: not what a binding holds there (${issue.code})`) };
    const asked = questionsOf(shaped.data, criteria);
    if (!asked.ok) return { ok: false, reasons: asked.refusals };
    const confirmed = BindingV2.safeParse({ ...shaped.data, confirmations: asked.questions });
    if (!confirmed.success) return { ok: false, reasons: [QUESTION_REFUSALS.tooManyQuestions] };
    const rendered = interpretationOf(confirmed.data, criteria);
    if (!rendered.ok) return { ok: false, reasons: [rendered.refusal] };
    const whole = { ...confirmed.data, interpretationSha256: rendered.sha256 };
    const problems = FORMAT_2.problems(whole, criteria);
    if (problems.length > 0) return { ok: false, reasons: problems };
    const whenCarriedOut = [...criteriaProblems(whole, criteria), ...checkProblems(whole)];
    if (whenCarriedOut.length > 0) return { ok: false, reasons: whenCarriedOut };
    return { ok: true, questions: asked.questions.map((question) => question.code), whole };
  } catch {
    return { ok: false, reasons: [NOT_SCREENED] };
  }
}

/** The refusals that say the text is not judged at all, and not that it words something other than an equality. */
const NOT_JUDGED = new Set<string>([QUESTION_REFUSALS.notPlaced, QUESTION_REFUSALS.notPlain, QUESTION_REFUSALS.tooMuchAround, QUESTION_REFUSALS.notWholeLines, QUESTION_REFUSALS.markupBlocks, QUESTION_REFUSALS.valueNotNumber, QUESTION_REFUSALS.tooManyQuestions]);
const WORDED = new Set<string>([QUESTION_REFUSALS.besideValue, QUESTION_REFUSALS.twoNumbers]);

/** Everything of a draft that does not depend on what a proposer said. */
function fixedFields(criteria: DraftInput["criteria"]) {
  return {
    formatVersion: 2,
    snapshotId: criteria.revisionId,
    snapshotSha256: criteria.sha256,
    locale: DRAFT_DEFAULTS.locale,
    timezone: DRAFT_DEFAULTS.timezone,
    background: [],
    tolerated: [],
    settling: { ...DRAFT_DEFAULTS.settling },
    comparison: { operator: "equals" },
    safeguardVersion: SAFEGUARD_VERSION,
    drawing: { ...DRAFT_DEFAULTS.drawing },
    templateVersion: TEMPLATE_VERSION,
  };
}

/**
 * The lines of a criteria text that hold text, each with the numbers it states and what the engine's own rules
 * say of it as the text of a check. The rules are asked with a stand-in for everything a proposer would
 * choose, so that what is said here is said of the line and of nothing else. A line the rules refuse for every
 * number it states has no draft, whatever a proposer says.
 */
export function criteriaLines(criteria: DraftInput["criteria"]): CriteriaLine[] {
  const lines: CriteriaLine[] = [];
  let offset = 0;
  criteria.text.split("\n").forEach((raw, index) => {
    const text = raw.replace(/\r$/, "");
    const start = offset;
    offset += raw.length + 1;
    if (text.trim() === "") return;
    const numbers = quotedNumbers(text).map((number) => {
      const value = number.text.replaceAll(",", "");
      // A stand-in reading: an amount in whole units for a number written with decimals, a plain number otherwise.
      const reading = { path: "/", locator: { by: "testid", value: "stand-in" }, ...(value.includes(".") ? { valueKind: "amount", unit: "currency-units" } : { valueKind: "number", unit: "plain" }) };
      const probe = { ...fixedFields(criteria), id: "stand-in", quote: { start, end: start + text.length }, setup: { kind: "fresh-browser" }, steps: [{ kind: "see", reading, expected: { from: "literal", value: "0" } }], observation: reading, expected: { start: number.start, end: number.end, value } };
      const found = screened(probe, criteria.text);
      return { start: number.start, end: number.end, value, refusals: found.ok ? [] : found.reasons };
    });
    let standing: CriteriaLine["standing"] = { ok: true };
    if (numbers.length === 0) standing = { ok: false, reason: "no-number", note: "the line states no number, as the engine reads numbers" };
    else if (numbers.every((number) => number.refusals.length > 0)) {
      const said = [...new Set(numbers.flatMap((number) => number.refusals))].sort();
      // A wording the engine refuses: one of its sentences about what a text words, or about what stands beside a value.
      const worded = said.some((refusal) => WORDED.has(refusal) || (!NOT_JUDGED.has(refusal) && / words | puts a word | names a condition /.test(refusal)));
      standing = { ok: false, reason: worded ? "not-an-equality" : "text-not-judged", note: `the engine's rules refuse it: ${said.slice(0, 4).join("; ")}` };
    }
    lines.push({ line: index + 1, start, end: start + text.length, text, numbers, standing });
  });
  return lines;
}

// ---- a reply, as plain data -------------------------------------------------------

class NotPlain extends Error {}
const REFUSED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * A copy of a value as plain data, or nothing: texts, finite numbers, true and false, lists, and objects with
 * no prototype of their own and no property that is computed when it is read. Nothing of the value is called,
 * and no more of it is looked at than the limits allow, so a value that refers to itself ends here too.
 */
function plainCopy(value: unknown, budget: { left: number }, depth = 0): unknown {
  if (--budget.left < 0 || depth > DRAFT_LIMITS.entryDepth) throw new NotPlain();
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new NotPlain();
    return value;
  }
  if (typeof value === "string") {
    if (value.length > DRAFT_LIMITS.replyText) throw new NotPlain();
    return value;
  }
  if (typeof value !== "object") throw new NotPlain();
  if (Array.isArray(value)) {
    const length: unknown = value.length;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length > DRAFT_LIMITS.replyEntries) throw new NotPlain();
    const list: unknown[] = [];
    for (let at = 0; at < length; at++) list.push(plainCopy(held(value, String(at)), budget, depth + 1));
    return list;
  }
  const kind = Object.getPrototypeOf(value) as unknown;
  if (kind !== Object.prototype && kind !== null) throw new NotPlain();
  const keys = Reflect.ownKeys(value);
  if (keys.length > 40) throw new NotPlain();
  const copy: Record<string, unknown> = {};
  for (const key of keys) {
    if (typeof key !== "string" || REFUSED_KEYS.has(key)) throw new NotPlain();
    copy[key] = plainCopy(held(value, key), budget, depth + 1);
  }
  return copy;
}
/** What an object holds under a key, without running anything of the object's: a property that is computed is no data. */
function held(value: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, key);
  if (property === undefined || !("value" in property) || property.enumerable !== true) throw new NotPlain();
  return property.value as unknown;
}

const REPLY = {
  none: "the proposer gave no reply",
  notRead: "the reply is not plain data with a list of proposals and a list of what was not proposed, and nothing else",
  tooMany: "the reply holds more entries than are read",
  saidNotRead: "an entry of what was not proposed could not be read, and was passed over",
  notHandedBack: "the repair named a proposal that was not handed back, which was passed over",
  late: "the proposer did not answer in the time it was given",
} as const;

/** The two lists of a reply, each entry still as it was given, or why there are none. Nothing of an entry is read here. */
function listsOf(reply: unknown): { proposals: unknown[]; said: unknown[] } | { problem: string } {
  try {
    if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return { problem: REPLY.notRead };
    const kind = Object.getPrototypeOf(reply) as unknown;
    const keys = Reflect.ownKeys(reply);
    if ((kind !== Object.prototype && kind !== null) || keys.length !== 2 || !keys.includes("proposals") || !keys.includes("notProposed")) return { problem: REPLY.notRead };
    const lists: unknown[][] = [];
    for (const key of ["proposals", "notProposed"]) {
      const list = held(reply, key);
      if (!Array.isArray(list)) return { problem: REPLY.notRead };
      const length: unknown = list.length;
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) return { problem: REPLY.notRead };
      if (length > DRAFT_LIMITS.replyEntries) return { problem: REPLY.tooMany };
      const entries: unknown[] = [];
      for (let at = 0; at < length; at++) {
        // An entry that cannot even be taken out of the list is one that cannot be read: said of it, below.
        try {
          entries.push(held(list, String(at)));
        } catch {
          entries.push(undefined);
        }
      }
      lists.push(entries);
    }
    return { proposals: lists[0]!, said: lists[1]! };
  } catch {
    return { problem: REPLY.notRead };
  }
}

// ---- one proposal, judged ----------------------------------------------------------

const WHY = {
  notPlain: "it is not plain data within the limits of a proposal",
  noLine: "it names a line the criteria text does not hold, or one with nothing on it",
  lineRefused: "the line it names is one the engine's rules take for no check",
  noNumber: "it names a number its line does not state",
  whichNumber: "it does not say which number of its line is expected, and the line states several",
  rationale: "its reason is not plain text: it holds a line break or characters that are not seen",
  sameId: "its id is the id of another proposal",
  noFixture: "it names a setup that was not offered",
  noKeyPlace: "the setup it names has no place for the engine's key of the run",
  offPage: (what: string) => `${what} names a page that is not in the inventory, or one nothing was taken of`,
  offElement: (what: string) => `${what} names an element that is not in the inventory for its page`,
  notAValue: (what: string) => `${what} reads an element the inventory does not list as showing a number or an amount`,
  notAUnit: (what: string) => `${what} gives a unit of money for an element the inventory lists as showing a plain number`,
  notAField: (what: string) => `${what} types into an element the inventory does not list as a field`,
  notPressed: (what: string) => `${what} presses an element the inventory does not list as a button or a link`,
  secretLiteral: (what: string) => `${what} types a text of its own into a field for a secret`,
  noField: (what: string) => `${what} types a value its setup is not said to give back`,
  conditionLine: (what: string) => `${what} takes its value from a line, or a number of a line, that the criteria text does not hold or the engine's rules do not take`,
  noCondition: "it has no condition whose element is in the inventory: no step sees a value before the final observation",
  /** One for each rule of a check carried out after a journey taken with that journey (`pairProblems`), in its own words. */
  pair: (problem: string) => `with the journey it would be carried out after, it breaks a rule of the two: ${problem}`,
  selfCondition: (what: string) => `${what} sees the element the observation reads, with nothing pressed after it: a check whose condition is its own observation can never fail`,
  overCap: "more proposals stood than the most that was asked for, and this one came after them",
} as const;

/** The words by which a field says it is one for a secret, where a page did not mark it as one: the engine's own words for such fields. */
const SECRET_WORDS = /pass(word|phrase)?|secret|token|api[-_]?key|credential/i;

const locatorKey = (locator: ListedLocator) => JSON.stringify(locator.by === "testid" ? ["testid", locator.value] : ["role", locator.role, locator.name]);

/** The approved journey the inventory was taken after, where it was given: its binding and that binding's hash. */
type GivenJourney = { binding: BindingV2; sha256: string };
/**
 * `model`: the proposer is a model, which is shown less than the input holds (what it is sent, `modelInputOf`): no
 * setup, no field of a secret kind, and, of pages read signed in, only what the stricter filter shows. `pages` then
 * holds only what it is shown, and what is judged against the rest is not handed back to it.
 */
type Context = { input: DraftInput; journey?: GivenJourney; lines: CriteriaLine[]; byLine: Map<number, CriteriaLine>; pages: Map<string, Map<string, Listed>>; model: boolean };
/** `read`: a check carried out after the given journey (it has `after`), and whether it sees nothing of its own. */
type Kept = Drafted & { id: string; at: number; ownValues: NeedsConditionValue["conditions"]; journey: JourneyStep[]; read?: { seesNothing: boolean } };
type Judged = { kept?: Kept; rejected?: Rejected };

/** Builds the binding a proposal stands for, and keeps it or says why not. Every word of a reason is this file's or the engine's. */
function judged(entry: unknown, index: number, context: Context): Judged {
  const stand = `proposal-${index + 1}`;
  let copy: unknown;
  try {
    copy = plainCopy(entry, { left: DRAFT_LIMITS.entryValues });
  } catch {
    return { rejected: { id: stand, reasons: [WHY.notPlain] } };
  }
  const named = typeof copy === "object" && copy !== null && !Array.isArray(copy) ? (copy as Record<string, unknown>) : {};
  // A name is repeated only if it is one a binding could have: nothing else of a proposal is ever repeated.
  const id = typeof named.id === "string" && NAME.test(named.id) ? named.id : stand;
  const line = typeof named.line === "number" && context.byLine.has(named.line) ? named.line : undefined;
  // Not handed back (`notHandedBack`): refused for a rule asked against what the proposer is not shown. Whether a
  // draft is handed back, and with which reasons, never depends on what it was not shown: every rule asked of what it
  // is shown is asked first, and a draft is handed back only for those.
  let unseen = false;
  const rejected = (reasons: string[], withheld = unseen): Judged => ({ rejected: { id, ...(line === undefined ? {} : { line }), reasons: [...new Set(reasons)].slice(0, 20), ...(withheld ? { notHandedBack: NOT_HANDED_BACK } : {}) } });

  const parsed = Proposal.safeParse(copy);
  if (!parsed.success) return rejected(parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.map((part) => String(part).replace(/[^A-Za-z0-9]/g, "?").slice(0, 40)).join(".") || "the proposal"}: not what a proposal holds there (${issue.code})`));
  const proposal = parsed.data;
  // A model is shown no setup: what is said of one it names (that no such setup was offered, that it has no place for
  // the run's key, which fields it gives back) would tell it what it was not shown. So nothing of a model's draft that
  // names one is handed back, whatever it is refused for. (It is told to name none.)
  unseen = context.model && proposal.setup.kind === "fixture";
  const quoted = context.byLine.get(proposal.line);
  if (quoted === undefined) return rejected([WHY.noLine]);
  if (!quoted.standing.ok) return rejected([WHY.lineRefused]);
  // With the approved journey the pages were read after: a draft that only opens pages and reads is a check carried
  // out after that journey. Its conditions are the journey's: it is not asked for one of its own (D1 of 5 December
  // 2026). What a proposer says has no part in this: its reply has no field for it, and the journey is never handed
  // to it.
  const after = proposal.setup.kind === "fresh-browser" && proposal.steps.every((step) => step.kind === "open" || step.kind === "see") ? context.journey : undefined;

  const reasons: string[] = [];
  /** Reasons found against what a model is not shown whole: asked last, after every other rule, and not handed back. */
  const unshown: string[] = [];
  const notes: string[] = [];
  const ownValues: NeedsConditionValue["conditions"] = [];
  const journey: JourneyStep[] = [];
  if (!seenText(proposal.rationale) || /[\n\r]/.test(proposal.rationale)) reasons.push(WHY.rationale);
  if (proposal.number === undefined && quoted.numbers.length > 1) reasons.push(WHY.whichNumber);
  const expected = quoted.numbers[(proposal.number ?? 1) - 1];
  if (expected === undefined) reasons.push(WHY.noNumber);

  // The setup: a new browser, or one the caller offered, written as the caller gave it.
  let setup: Record<string, unknown> = { kind: "fresh-browser" };
  let fields: readonly string[] = [];
  if (proposal.setup.kind === "fixture") {
    const name = proposal.setup.name;
    const offered = context.input.fixtures.find((fixture) => fixture.name === name);
    if (offered === undefined) reasons.push(WHY.noFixture);
    else if (!offered.body.includes(FIXTURE_KEY_PLACEHOLDER)) reasons.push(WHY.noKeyPlace);
    else {
      setup = { kind: "fixture", method: offered.method, path: offered.path, body: offered.body };
      // A setup brings about a state before the first page is opened: a journey of its own, by the owner's ruling.
      journey.push({ step: 0, kind: "setup", name: offered.name, method: offered.method, path: offered.path, standing: JOURNEY_NOT_APPROVED });
      fields = offered.fields;
    }
  }

  const element = (what: string, path: string, locator: ListedLocator): Listed | undefined => {
    const page = context.pages.get(path);
    if (page === undefined) return void reasons.push(WHY.offPage(what));
    const listed = page.get(locatorKey(locator));
    if (listed === undefined) return void reasons.push(WHY.offElement(what));
    return listed;
  };
  /** A reading of an element the inventory lists as a place a value is shown, in the kind and unit that listing allows. */
  const reading = (what: string, read: { path: string; locator: ListedLocator; unit?: "currency-units" | "currency-hundredths" }) => {
    const listed = element(what, read.path, read.locator);
    if (listed !== undefined && listed.kind !== "number" && listed.kind !== "amount") reasons.push(WHY.notAValue(what));
    if (listed?.kind === "number" && read.unit !== undefined) reasons.push(WHY.notAUnit(what));
    const amount = listed?.kind === "amount";
    return { path: read.path, locator: read.locator, valueKind: amount ? "amount" : "number", unit: amount ? (read.unit ?? "currency-units") : "plain" };
  };

  let sees = 0;
  const steps = proposal.steps.map((step, at): Record<string, unknown> => {
    const what = `step ${at + 1}`;
    switch (step.kind) {
      case "open":
        if (!context.pages.has(step.path)) reasons.push(WHY.offPage(what));
        return { kind: "open", path: step.path };
      case "fill": {
        const listed = element(what, step.path, step.locator);
        if (listed !== undefined && listed.kind !== "field") reasons.push(WHY.notAField(what));
        if (step.value.from === "literal") {
          // The field's locator is the proposer's own words; the words near it a model is not shown whole (masked, and of
          // pages read signed in only those of the criteria text), so what they say of it is not handed back to one.
          if (listed?.secretField === true || SECRET_WORDS.test(step.locator.by === "testid" ? step.locator.value : step.locator.name)) reasons.push(WHY.secretLiteral(what));
          else if (SECRET_WORDS.test(listed?.nearbyText ?? "")) (context.model ? unshown : reasons).push(WHY.secretLiteral(what));
          journey.push({ step: at + 1, kind: "fill", path: step.path, locator: { ...step.locator }, value: { from: "literal", suggestedText: step.value.text, standing: PROPOSERS_OWN_VALUE }, standing: JOURNEY_NOT_APPROVED });
          return { kind: "fill", path: step.path, locator: step.locator, value: { from: "literal", text: step.value.text } };
        }
        if (!fields.includes(step.value.field)) reasons.push(WHY.noField(what));
        journey.push({ step: at + 1, kind: "fill", path: step.path, locator: { ...step.locator }, value: { from: "fixture", field: step.value.field }, standing: JOURNEY_NOT_APPROVED });
        return { kind: "fill", path: step.path, locator: step.locator, value: { from: "fixture", field: step.value.field } };
      }
      case "act": {
        const listed = element(what, step.path, step.locator);
        if (listed !== undefined && listed.kind !== "button" && listed.kind !== "link") reasons.push(WHY.notPressed(what));
        if (step.expects.write === "one" && !context.pages.has(step.expects.path)) reasons.push(WHY.offPage(`${what}, for the write it expects,`));
        journey.push({ step: at + 1, kind: "act", path: step.path, locator: { ...step.locator }, expects: step.expects.write === "one" ? { write: "one", method: step.expects.method, path: step.expects.path } : { write: "none" }, standing: JOURNEY_NOT_APPROVED });
        return { kind: "act", path: step.path, locator: step.locator, expects: step.expects.write === "one" ? { write: "one", method: step.expects.method, path: step.expects.path } : { write: "none" } };
      }
      case "see": {
        const before = reasons.length;
        const read = reading(what, step);
        if (reasons.length === before) sees += 1;
        let value: Record<string, unknown>;
        if (step.value.from === "quote") {
          const number = quoted.numbers[step.value.number - 1];
          if (number === undefined) reasons.push(WHY.noNumber);
          value = { from: "quote", start: number?.start ?? 0, end: number?.end ?? 0, value: number?.value ?? "" };
        } else if (step.value.from === "line") {
          const other = context.byLine.get(step.value.line);
          const number = other?.numbers[step.value.number - 1];
          if (other === undefined || other.line === quoted.line || !other.standing.ok || number === undefined || number.refusals.length > 0) reasons.push(WHY.conditionLine(what));
          else {
            notes.push(`The value of the condition in step ${at + 1} is the number line ${other.line} of the criteria text states. The check carries it as a value of its own: the text to approve says of it that it is not from the criteria text, since it is not from the quoted line. Another statement's answer is no basis for a precondition: a person must state the value, or record a basis for it.`);
            if (!CONDITION_VALUES_THAT_STAND.includes("line")) ownValues.push({ step: at + 1, path: step.path, locator: { ...step.locator }, suggestedValue: number.value, standing: ANOTHER_LINES_FIGURE });
          }
          value = { from: "literal", value: number?.value ?? "" };
        } else {
          notes.push(`The value of the condition in step ${at + 1} is the proposer's own. It is not from the criteria text, and nothing here holds it against anything: what a page shows is not in an inventory.`);
          if (!CONDITION_VALUES_THAT_STAND.includes("literal")) ownValues.push({ step: at + 1, path: step.path, locator: { ...step.locator }, suggestedValue: step.value.value, standing: PROPOSERS_OWN_VALUE });
          value = { from: "literal", value: step.value.value };
        }
        return { kind: "see", reading: read, expected: value };
      }
    }
  });
  const observation = reading("the observation", proposal.observation);
  if (sees === 0 && after === undefined) reasons.push(WHY.noCondition);
  // A condition read in the observation's own element, with no press after it to change what that element shows,
  // asks the page the same question twice: the check could pass or say nothing, and never fail.
  const observed = locatorKey(proposal.observation.locator);
  proposal.steps.forEach((step, at) => {
    if (step.kind === "see" && step.path === proposal.observation.path && locatorKey(step.locator) === observed && !proposal.steps.slice(at + 1).some((later) => later.kind === "act")) reasons.push(WHY.selfCondition(`step ${at + 1}`));
  });
  if (reasons.length > 0 || expected === undefined) return rejected(reasons);

  const binding: Record<string, unknown> = {
    ...fixedFields(context.input.criteria),
    // Carried out in the journey's browser: its language and time zone are the journey's.
    ...(after === undefined ? {} : { locale: after.binding.locale, timezone: after.binding.timezone }),
    id: proposal.id,
    quote: { start: quoted.start, end: quoted.end },
    setup,
    steps,
    observation,
    expected: { start: expected.start, end: expected.end, value: expected.value },
    // What it is carried out after, written by code: the journey's id and its binding's hash. Its approver's word on it (`affirmed`) is never written here.
    ...(after === undefined ? {} : { after: { bindingId: after.binding.id, bindingSha256: after.sha256 } }),
  };
  // The engine's rules, asked first with stand-ins for what no proposer is shown of the journey a read would be
  // carried out after: its id (one that is not the draft's), its hash, and its browser's language and time zone
  // (drafting's own). What they refuse is the draft's own doing, and is handed back.
  const asShown = after === undefined ? binding : { ...binding, locale: DRAFT_DEFAULTS.locale, timezone: DRAFT_DEFAULTS.timezone, after: { bindingId: proposal.id === "journey" ? "journey-2" : "journey", bindingSha256: "0".repeat(64) } };
  const found = screened(asShown, context.input.criteria.text);
  if (!found.ok) return rejected(found.reasons);
  // From here on, what a draft is judged against is what its proposer is not shown: nothing of it is handed back.
  if (unshown.length > 0) return rejected(unshown, true);
  // A read that rests on a value of the proposer's own (another line's figure, or its own) is not judged against the
  // journey here at all: it waits for a person, who states each such value, and the rules of the two are asked of it
  // before it is approved and before it is carried out (the owner's decision of 5 December 2026 on repair requests:
  // "The model must not establish the authority of its own expected values or preconditions."). Every other read is
  // asked them now, with the journey as it is; one that breaks one is not kept, and is not handed back.
  // The questions an approver is asked are those of the binding as it is kept: of the screen with the journey, where
  // it ran. Where it did not, the first screen's: of a draft that is no read, that screen was of the binding itself;
  // of a read that waits for its values, the stand-ins change nothing the questions are asked of (`questionsOf` reads
  // the quote, the text, the governing spans and the values taken from the quote, never the language, the time zone
  // or `after`).
  let questions = found.questions;
  if (after !== undefined && ownValues.length === 0) {
    const whole = screened(binding, context.input.criteria.text);
    if (!whole.ok) return rejected(whole.reasons, true);
    // The rules of the two together: one reason for each rule it breaks, in the engine's words.
    const broken = pairProblems(whole.whole, after.binding);
    if (broken.length > 0) return rejected(broken.map((problem) => WHY.pair(Object.values(PAIR_WORDS).includes(problem as never) ? problem : NOT_SCREENED)), true);
    questions = whole.questions;
  }
  return { kept: { id: proposal.id, at: expected.start, line: quoted.line, binding, rationale: proposal.rationale, questions, notes, ownValues, journey, ...(after === undefined ? {} : { read: { seesNothing: !proposal.steps.some((step) => step.kind === "see") } }) } };
}

type Round = { kept: Kept[]; rejected: Rejected[]; said: Map<number, NotProposed>; problems: string[] };

/** One reply, judged entry by entry. `only`: in a repair, the ids that were handed back; anything else is passed over. */
function round(reply: unknown, context: Context, only?: ReadonlySet<string>): Round {
  const out: Round = { kept: [], rejected: [], said: new Map(), problems: [] };
  const lists = listsOf(reply);
  if ("problem" in lists) return { ...out, problems: [lists.problem] };
  const ids = new Set<string>();
  lists.proposals.forEach((entry, index) => {
    const one = judged(entry, index, context);
    const id = one.kept?.id ?? one.rejected!.id;
    if (only !== undefined && !only.has(id)) {
      if (!out.problems.includes(REPLY.notHandedBack)) out.problems.push(REPLY.notHandedBack);
      return;
    }
    // One name, one proposal: the first of a name is judged as it is, and each later one is refused under a name of its own.
    if (ids.has(id)) return void out.rejected.push({ id: `proposal-${index + 1}`, ...(one.kept ? { line: one.kept.line } : one.rejected!.line === undefined ? {} : { line: one.rejected!.line }), reasons: [WHY.sameId] });
    ids.add(id);
    if (one.kept) out.kept.push(one.kept);
    else out.rejected.push(one.rejected!);
  });
  for (const entry of lists.said) {
    let said: z.infer<typeof Said> | undefined;
    try {
      const parsed = Said.safeParse(plainCopy(entry, { left: 20 }));
      if (parsed.success && context.byLine.has(parsed.data.line) && seenText(parsed.data.note) && !/[\n\r]/.test(parsed.data.note)) said = parsed.data;
    } catch {
      said = undefined;
    }
    if (said === undefined) {
      if (!out.problems.includes(REPLY.saidNotRead)) out.problems.push(REPLY.saidNotRead);
    } else if (!out.said.has(said.line)) out.said.set(said.line, { line: said.line, reason: said.reason, note: said.note, by: "proposer" });
  }
  return out;
}

// ---- the whole ---------------------------------------------------------------------

const INPUT_DOMAIN = "releaseproof-draft-input-v1";

/**
 * The hash of what a draft set was made from: the criteria's id and hash, every field of the inventory and of
 * each setup in a fixed sequence, and the most proposals asked for, written as JSON after a first member that
 * says what is hashed. Two inputs with the same hash are the same input. (A page's two fields that only some pages
 * have, how many texts were left out for a journey's values and that it was never reached, are hashed only where
 * they are there, last: an input without them is hashed as it always was. So is the approved journey the inventory
 * was taken after, by its id and its binding's hash, where it was given.)
 */
export function draftInputSha256(input: DraftInput): string {
  const locator = (one: ListedLocator) => (one.by === "testid" ? ["testid", one.value] : ["role", one.role, one.name]);
  return sha256Hex(
    JSON.stringify([
      INPUT_DOMAIN,
      [input.criteria.revisionId, input.criteria.sha256],
      [input.inventory.origin, input.inventory.sha256, input.inventory.pages.map((page) => [page.path, page.title, page.elements.map((element) => [locator(element.locator), element.kind, element.nearbyText, element.secretField]), page.truncated, page.skippedAmbiguous, page.skippedWithDigits, page.skippedUnaddressable, page.otherHostBlocked, page.notTaken ?? null, ...(page.skippedJourneyValue === undefined ? [] : [page.skippedJourneyValue]), ...(page.notReached === true ? [true] : [])])],
      input.fixtures.map((fixture) => [fixture.name, fixture.method, fixture.path, fixture.body, fixture.fields]),
      input.maxProposals,
      // What an inventory taken after an approved journey was taken after. Of any other inventory, nothing: its input is hashed as it always was.
      ...(input.inventory.afterJourney === undefined ? [] : [[input.inventory.afterJourney.runId, input.inventory.afterJourney.bindingId, input.inventory.afterJourney.bindingSha256]]),
      // The application's test-id words, sorted, where they were given. Without them, nothing: hashed as it always was.
      ...(input.testIdWords === undefined ? [] : [["test-id-words", [...input.testIdWords].sort()]]),
      // The approved journey, by its id and its binding's hash, where it was given. Without it, nothing: hashed as it always was.
      ...(input.journey === undefined ? [] : [["journey", input.journey.id, journeySha256(input.journey)]]),
    ]),
  );
}

function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

/** Why the approved journey given with an inventory (`journey`, `--journey`) is not taken. Fixed words. */
export const JOURNEY_REFUSALS = {
  noJourney: "a journey is given (--journey), and the inventory was not taken after one",
  notThatJourney: "the journey given (--journey) is not the approved check the inventory was taken after: its id, or the SHA-256 of its binding, is not the one the inventory records",
  otherRevision: "the journey given (--journey) is an approved check of another revision of the criteria text: a check carried out after it is approved in one set with it, for one revision",
  chained: "the journey given (--journey) is itself carried out after a journey, and nothing is carried out after such a check",
  noFixture: "the journey given (--journey) has no fixture, and nothing is carried out after a journey without one",
  noWrite: "the journey given (--journey) makes no write after its first condition, and nothing is carried out after such a journey",
  browser: "the journey given (--journey) sets the browser to a language or a time zone that is not one, and the runner would carry out neither it nor a check after it",
  notTaken: (problem: string) => `the journey given (--journey) is not a check the engine takes with this criteria text: ${problem}`,
} as const;

/**
 * Why a proposer that costs money is not asked of an inventory taken after an approved check's journey without that
 * check given (`journey`). The owner, 5 December 2026: "Require --journey with a valid approved journey for strict
 * paid runs during the initial Option F experiment. This is a restriction for the current milestone, not a permanent
 * requirement for autonomous QA." The command (draft-checks) refuses such a run before it reads a key or builds a
 * request; this refuses it again here.
 */
export const PAID_RUN_NEEDS_JOURNEY = "a proposer that costs money is not asked of an inventory taken after an approved check's journey without that check (--journey): for the current milestone, the initial Option F experiment, a paid run of such an inventory needs the approved journey the inventory was taken after (the owner's decision of 5 December 2026), which is not a lasting requirement";

/**
 * The SHA-256 of the approved journey given (`journey`), as the inventory records the check it was taken after. The
 * one binding drafting hashes, and the one place it does: to hold the journey to that record, to name it in a read's
 * `after` and in the input's hash.
 */
function journeySha256(journey: BindingV2): string {
  return bindingV2Sha256(journey);
}

/**
 * What is wrong with the approved journey given with an inventory, besides its shape: it is the check the inventory
 * names, by id and hash; and it could have a check carried out after it at all, by the rules of a set (one revision,
 * no `after` of its own, a fixture, a write after its first `see`), the runner's first question of a browser (a
 * language and a time zone it can be set to), and the engine's own (its text renders as it was
 * approved, with this criteria text; and the two sets of rules the runner holds a check to before it carries it
 * out, as `screened` asks them of each draft). What decides it alone decides it for every draft, so it is asked
 * once, here.
 */
function journeyProblems(journey: BindingV2, input: Pick<DraftInput, "criteria" | "inventory">): string[] {
  const taken = input.inventory.afterJourney;
  if (taken === undefined) return [JOURNEY_REFUSALS.noJourney];
  if (journey.id !== taken.bindingId || journeySha256(journey) !== taken.bindingSha256) return [JOURNEY_REFUSALS.notThatJourney];
  if (journey.snapshotId !== input.criteria.revisionId || journey.snapshotSha256 !== input.criteria.sha256) return [JOURNEY_REFUSALS.otherRevision];
  const problems: string[] = [];
  if (journey.after !== undefined) problems.push(JOURNEY_REFUSALS.chained);
  if (journey.setup.kind !== "fixture") problems.push(JOURNEY_REFUSALS.noFixture);
  const firstSee = journey.steps.findIndex((step) => step.kind === "see");
  if (firstSee === -1 || !journey.steps.some((step, index) => index > firstSee && step.kind === "act" && step.expects.write === "one")) problems.push(JOURNEY_REFUSALS.noWrite);
  // The runner sets the browser to its language and time zone before it asks anything of the application, and ends
  // the journey there if either is not one (as its shape allows: "en-US-GB" is written like a language tag and is not
  // one). A read after it is carried out in that browser, with them: so it is asked here, as the runner asks it.
  try {
    Intl.getCanonicalLocales(journey.locale);
    new Intl.DateTimeFormat("en", { timeZone: journey.timezone });
  } catch {
    problems.push(JOURNEY_REFUSALS.browser);
  }
  if (problems.length > 0) return problems;
  try {
    const format = FORMAT_2.problems(journey, input.criteria.text);
    // Then, in the sequence `screened` asks them of a draft, the runner's two sets of rules. A journey the runner
    // refuses is never carried out, and a read after it could only end Unverified (its journey not completed): so
    // nothing is drafted after it, and no model is asked for it.
    const refused = format.length > 0 ? format : [...criteriaProblems(journey, input.criteria.text), ...checkProblems(journey)];
    return refused.slice(0, 5).map((problem) => JOURNEY_REFUSALS.notTaken(problem));
  } catch {
    return [JOURNEY_REFUSALS.notTaken(NOT_SCREENED)];
  }
}

/** What is wrong with what drafts were asked for, or the input as it is used: read by its shape, with nothing kept that the shape does not name. */
function admitted(input: unknown): { input: DraftInput; lines: CriteriaLine[] } | { problems: string[] } {
  let read: ReturnType<typeof DraftInputShape.safeParse>;
  try {
    read = DraftInputShape.safeParse(input);
  } catch {
    return { problems: ["what drafts were asked for could not be read"] };
  }
  if (!read.success) return { problems: read.error.issues.slice(0, 10).map((issue) => `${issue.path.map((part) => String(part).replace(/[^A-Za-z0-9]/g, "?").slice(0, 40)).join(".") || "the input"}: not what is asked for there (${issue.code})`) };
  const problems: string[] = [];
  const { criteria, inventory, fixtures } = read.data;
  if (LONE_HALF.test(criteria.text)) problems.push("the criteria text is not well-formed text");
  else if (sha256Hex(criteria.text) !== criteria.sha256) problems.push("the criteria text is not the text its hash was taken of");
  if (new Set(inventory.pages.map((page) => page.path)).size !== inventory.pages.length) problems.push("the inventory holds a page twice");
  if (inventory.pages.some((page) => new Set(page.elements.map((element) => locatorKey(element.locator))).size !== page.elements.length)) problems.push("the inventory holds an element twice on one page");
  if (new Set(fixtures.map((fixture) => fixture.name)).size !== fixtures.length) problems.push("two setups have the same name");
  if (problems.length > 0) return { problems };
  if (read.data.journey !== undefined) {
    const refused = journeyProblems(read.data.journey, read.data);
    if (refused.length > 0) return { problems: refused };
  }
  if (criteria.text.split("\n").filter((line) => line.trim() !== "").length > DRAFT_LIMITS.lines) return { problems: [`the criteria text holds more lines with text than drafts are made for (${DRAFT_LIMITS.lines})`] };
  return { input: read.data, lines: criteriaLines(criteria) };
}

/**
 * What is wrong with what drafts are asked for, by the admission `draftChecks` makes of it (its shape, the revision's
 * form, the criteria text's hash and its lines with text, a page, an element or a setup given twice, a journey that
 * is not the one the inventory was taken after or could have nothing carried out after it), with nothing
 * asked of anyone: for the command to refuse, before it prints anything for it or opens a paid run for it, an input
 * that would never be drafted.
 */
export function draftInputProblems(input: unknown): string[] {
  const read = admitted(input);
  return "problems" in read ? read.problems : [];
}

const NO_ANSWER = "the proposer said nothing of this line";
const LATE = Symbol("late");

/**
 * Drafts checks for a criteria text from a page inventory, with a proposer. What comes back is a set of
 * suggestions: each kept one is a format-2 binding as a proposal carries it, which the engine's own rules for
 * approval have nothing against and which names nothing that is not in the inventory. Every line of the
 * criteria text that holds text is accounted for: it has a draft, or a reason why not, or a proposal that was
 * not kept.
 *
 * It does not throw for anything a proposer does or says. A proposer is asked once, and once more, at most,
 * for the proposals that were not kept, if it can repair. Each time it is waited for no longer than
 * `timeoutMs`: one that has not answered by then has said nothing.
 */
export async function draftChecks(input: DraftInput, proposer: Proposer, options: DraftOptions = {}): Promise<DraftSet | DraftRefused> {
  const read = admitted(input);
  if ("problems" in read) return { refused: "input-not-accepted", problems: read.problems };
  let kind: unknown;
  let label: unknown;
  let paid: unknown;
  try {
    ({ kind, label, paid } = proposer);
  } catch {
    kind = undefined;
  }
  if ((kind !== "fixture" && kind !== "rules" && kind !== "model") || typeof label !== "string" || label.length > 200 || !seenText(label)) return { refused: "input-not-accepted", problems: ["the proposer does not say what it is"] };
  // A proposer that costs money is asked only under the owner's approval of exactly this model, target, criteria
  // text and inventory: a decision of its own, taken by the owner, in a file the owner wrote.
  let approval: unknown;
  try {
    ({ paidApproval: approval } = options);
  } catch {
    return { refused: "input-not-accepted", problems: ["how drafts were asked for could not be read"] };
  }
  if (paid !== false) {
    if (paid !== true || approval === undefined) return { refused: "input-not-accepted", problems: ["the proposer is one that costs money to ask, and none such is asked without the owner's approval"] };
    // Of pages read after an approved journey, only with that journey's approved check (the owner's decision of 5
    // December 2026, for the initial Option F experiment). The command refuses such a run before it reads a key.
    if (read.input.inventory.afterJourney !== undefined && read.input.journey === undefined) return { refused: "input-not-accepted", problems: [PAID_RUN_NEEDS_JOURNEY] };
    const approved = PaidApprovalFile.safeParse(approval);
    let model: unknown;
    let heldTo: unknown[] = [];
    try {
      let asks: unknown;
      ({ model, approved: asks } = proposer as { model?: unknown; approved?: unknown });
      if (typeof asks === "object" && asks !== null) heldTo = [(asks as Record<string, unknown>).modelInputSha256, (asks as Record<string, unknown>).modelRepairTemplateSha256];
    } catch {
      model = undefined;
    }
    if (!approved.success || kind !== "model" || typeof model !== "string") return { refused: "input-not-accepted", problems: ["the owner's approval, or the proposer it is for, cannot be read"] };
    const problems = approvalProblems(approved.data, { model, target: read.input.inventory.origin, criteriaSha256: read.input.criteria.sha256, inventorySha256: read.input.inventory.sha256, setupsSha256: setupsSha256(read.input.fixtures) });
    // What the model is sent is held, where it is sent, to the hashes the proposer holds: they must be the approved ones.
    if (heldTo[0] !== approved.data.modelInputSha256 || heldTo[1] !== approved.data.modelRepairTemplateSha256) problems.push("the model's requests are not held to the approved hashes (modelInputSha256, modelRepairTemplateSha256)");
    if (problems.length > 0) return { refused: "input-not-accepted", problems: problems.map((problem) => `not under the owner's approval: ${problem}`) };
  } else if (approval !== undefined) return { refused: "input-not-accepted", problems: ["an approval of paid drafting is given for a proposer that costs nothing"] };

  let timeoutMs: unknown;
  try {
    ({ timeoutMs } = options);
  } catch {
    return { refused: "input-not-accepted", problems: ["how drafts were asked for could not be read"] };
  }
  if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DRAFT_LIMITS.mostAnswerMs)) return { refused: "input-not-accepted", problems: [`the time a proposer is waited for must be a whole number of milliseconds, from 1 to ${DRAFT_LIMITS.mostAnswerMs}`] };
  const waited = (timeoutMs as number | undefined) ?? DRAFT_LIMITS.answerMs;

  // A model names only elements it could be shown: never a field of a secret kind, and of pages read signed in only
  // what the stricter filter shows (the strict view, D1 of 4 December 2026). One it names that it was not shown is
  // not there to it, whether or not the page has it, so that what it is told of a draft never says which it was.
  // (Of every locator an inventory lists, a model is shown the ones that can be listed: the inventory lists no other.)
  const words = criteriaWords(read.input.criteria.text);
  const idWords: ReadonlySet<string> = new Set(read.input.testIdWords ?? []);
  const shownTo = (element: { locator: ListedLocator; secretField: boolean }) => kind !== "model" || (read.input.inventory.afterJourney === undefined ? !element.secretField : shownElement(element, words, idWords));
  // The approved journey decides what is kept, and nothing else: it is held apart, and never handed to a proposer.
  const { journey: given, ...forProposer } = read.input;
  const context: Context = {
    input: frozen(forProposer),
    ...(given === undefined ? {} : { journey: frozen({ binding: given, sha256: journeySha256(given) }) }),
    lines: read.lines,
    byLine: new Map(read.lines.map((line) => [line.line, line])),
    pages: new Map(read.input.inventory.pages.filter((page) => page.notTaken === undefined).map((page) => [page.path, new Map(page.elements.filter(shownTo).map((element) => [locatorKey(element.locator), element]))])),
    model: kind === "model",
  };
  const nothing = (problem: string): Round => ({ kept: [], rejected: [], said: new Map(), problems: [problem] });
  // Waited for, and no longer than the time given: a proposer that never answers has said nothing. (What it was
  // doing is left to itself; nothing it says later is read.)
  const asked = async (ask: () => unknown, only?: ReadonlySet<string>): Promise<Round> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<typeof LATE>((resolve) => (timer = setTimeout(() => resolve(LATE), waited)));
      const reply = await Promise.race([Promise.resolve().then(ask), late]);
      return reply === LATE ? nothing(REPLY.late) : round(reply, context, only);
    } catch {
      return nothing(REPLY.none);
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await asked(() => proposer.propose(context.input));
  let { kept, rejected } = first;
  const said = first.said;
  const problems = [...first.problems];
  let repairRounds: 0 | 1 = 0;
  // Once, and only for what was not kept for a reason the proposer can check against what it was given. What a repair
  // says of anything else is passed over. A draft refused for a rule asked against what it was not given (the rules of
  // a check and the journey it would be carried out after, above all) is never handed back, and nothing is said of it:
  // no outcome of those rules reaches a proposer (the owner's decision of 5 December 2026 on repair requests: "Close
  // the path that allows the model to validate its own guesses.").
  const back = rejected.filter((one) => !one.reasons.includes(WHY.sameId) && one.notHandedBack === undefined);
  let repair: unknown;
  try {
    repair = proposer.repair;
  } catch {
    repair = undefined;
  }
  if (back.length > 0 && typeof repair === "function") {
    repairRounds = 1;
    const names = new Set(back.map((one) => one.id));
    const second = await asked(() => (repair as NonNullable<Proposer["repair"]>).call(proposer, context.input, frozen(back.map((one) => ({ ...one, reasons: [...one.reasons] })))), names);
    for (const problem of second.problems) if (!problems.includes(problem)) problems.push(problem);
    const answered = new Set([...second.kept.map((one) => one.id), ...second.rejected.map((one) => one.id)]);
    kept = [...kept, ...second.kept];
    // What the repair said nothing of stays refused for its first reasons; what it tried again is refused for the new ones.
    rejected = [...rejected.filter((one) => !answered.has(one.id) || !names.has(one.id)), ...second.rejected];
    for (const [line, entry] of second.said) if (!said.has(line)) said.set(line, entry);
  }

  // One sequence, whatever sequence a reply had: by line, by the place of the expected value, by name.
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const inSequence = (a: (typeof kept)[number], b: (typeof kept)[number]) => a.line - b.line || a.at - b.at || byName(a.id, b.id);
  kept.sort(inSequence);
  // What types or presses anything is no proposal, nor is what rests on a value of the proposer's own: each is
  // listed apart, a journey before anything else, and takes no place among the proposals.
  // Nor, without the approved journey its pages were read after, is a draft of pages read after that journey: it
  // rests on that journey's starting state, signed in, which it does not reach itself. Each such draft is listed
  // apart, and says so. With that journey, a draft that only opens pages and reads is a check carried out after it
  // (`after`), and is a proposal if its conditions, where it has any, are all of its own line; every other draft is
  // listed apart, and says why.
  // The most proposals holds of what would be one either way: of such an inventory, past it a draft is not kept.
  const after = context.input.inventory.afterJourney;
  const saysAfter = (why: AfterJourneyWait) => (one: (typeof kept)[number]) => (after === undefined ? one : { ...one, notes: [...one.notes, afterJourneyNote(after.bindingId, why)] });
  const waiting = kept.filter((one) => one.journey.length === 0 && one.ownValues.length > 0).map(saysAfter(context.journey === undefined ? "journey-not-given" : "condition-value"));
  let outright = kept.filter((one) => one.journey.length === 0 && one.ownValues.length === 0);
  const most = Math.min(context.input.maxProposals, DRAFT_LIMITS.proposals);
  for (const over of outright.slice(most)) rejected.push({ id: over.id, line: over.line, reasons: [WHY.overCap] });
  outright = outright.slice(0, most);
  const reads = after === undefined || context.journey === undefined ? [] : outright;
  const journeys = [...kept.filter((one) => one.journey.length > 0), ...(after === undefined || context.journey !== undefined ? [] : outright)].sort(inSequence).map(saysAfter(context.journey === undefined ? "journey-not-given" : "journey-steps"));
  // A read says what it is carried out after. (With the journey, every draft that is not listed apart is a read.)
  const sayRead = (one: (typeof kept)[number]) => (context.journey === undefined || one.read === undefined ? one : { ...one, notes: [...one.notes, readAfterJourneyNote(context.journey.binding.id, context.journey.sha256, one.read.seesNothing)] });
  kept = after === undefined ? outright : reads.map(sayRead);
  rejected.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || byName(a.id, b.id));

  const drafted = new Set([...kept, ...waiting, ...journeys].map((one) => one.line));
  const refused = new Set(rejected.flatMap((one) => (one.line === undefined ? [] : [one.line])));
  const notProposed: NotProposed[] = [];
  for (const line of context.lines) {
    if (drafted.has(line.line)) continue;
    // What code knows of a line is said by code, whatever a proposer said of it.
    if (!line.standing.ok) notProposed.push({ line: line.line, reason: line.standing.reason, note: line.standing.note, by: "code" });
    else if (said.has(line.line)) notProposed.push(said.get(line.line)!);
    else if (!refused.has(line.line)) notProposed.push({ line: line.line, reason: "no-answer", note: NO_ANSWER, by: "code" });
  }

  return {
    kind: "suggestions-not-approved",
    proposals: kept.map(({ line, binding, rationale, questions, notes }) => ({ line, binding, rationale, questions, notes })),
    needsConditionValue: waiting.map(({ line, id, ownValues, binding, rationale, questions, notes }) => ({ kind: "needs-condition-value-not-a-proposal" as const, line, id, conditions: ownValues, bindingIfConfirmed: binding, rationale, questions, notes })),
    needsJourneyApproval: journeys.map(({ line, id, journey, ownValues, binding, rationale, questions, notes }) => ({ kind: "needs-journey-approval-not-a-proposal" as const, line, id, journey, conditions: ownValues, bindingIfApproved: binding, rationale, questions, notes })),
    notProposed,
    rejected,
    replyProblems: problems,
    proposer: { kind: kind as Proposer["kind"], label, paid: paid === true },
    repairRounds,
    lines: context.lines.length,
    inputSha256: draftInputSha256(read.input),
    ...(context.input.inventory.afterJourney === undefined ? {} : { inventoryTakenAfterJourney: { ...context.input.inventory.afterJourney } }),
    ...(context.journey === undefined ? {} : { journeyGiven: true as const }),
  };
}

// ---- two proposers that cost nothing ------------------------------------------------

/**
 * Replays a reply that was recorded earlier, and, if one was recorded, a reply to the one repair. Nothing is
 * asked of anything: what it gives back is what it was handed, which is judged like any other reply.
 */
export class FixtureProposer implements Proposer {
  readonly kind = "fixture" as const;
  readonly label = "recorded suggestions, no live model";
  readonly paid = false as const;
  readonly repair?: Proposer["repair"];
  constructor(
    private readonly recordedReply: unknown,
    recordedRepair?: unknown,
  ) {
    if (recordedRepair !== undefined) this.repair = () => Promise.resolve(recordedRepair);
  }
  propose(): Promise<unknown> {
    return Promise.resolve(this.recordedReply);
  }
}

/** Words that say nothing about which element a line is read from. */
const PASSED_OVER = new Set(["the", "an", "of", "is", "are", "as", "in", "on", "to", "for", "and", "or", "at", "by", "be", "it", "its", "this", "that", "has", "have", "show", "shown", "page", "there", "which", "was", "were", "will"]);
/** Words that say a state must first be brought about: steps, which this proposer does not write. */
const STATE_FIRST = /\b(?:after|before|when|whenever|once|with|while|having|given|if|then|during|following|upon|until)\b/i;

/** The words of a text, as this proposer compares them: letters only, in lower case, a plural's last "s" taken off, and the words above passed over. */
function wordsOf(text: string): Set<string> {
  const words = text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(words.map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word)).filter((word) => word.length > 1 && !PASSED_OVER.has(word)));
}

/**
 * A proposer with no model: for a line that states one number, the one element whose words fit the line's
 * words best. It drafts only checks that open one page and do nothing on it, and it is here as a baseline that
 * costs nothing and can be read through, not because it drafts well.
 *
 * How it chooses, for each line with text that the engine's rules take and that states exactly one number:
 *   1. A line that words a state to be brought about first ("after", "with", "when", "once", "if" and their
 *      like) is not drafted: `unsupported-step`.
 *   2. The line's words are compared with the words of every listed element that shows a number (for a number
 *      written with decimals or with a sign of money before it: an amount). An element's words are those of
 *      its locator and of the text near it. A word of the line that begins with "un" or "non" and whose rest
 *      is a word of some element is read as "not" and that word.
 *   3. Elements are ranked by: more words in common with the line; then more words of the line in the title
 *      and path of the element's page; then fewer words of the element that the line does not have. No word in
 *      common: `no-element`. More than one element ranked first: `ambiguous-element`.
 *   4. A check must have a condition, and a condition must state the value that is to be seen. An inventory
 *      holds no value a page shows. So the only value this proposer can state is one the criteria text states:
 *      the number of another line, chosen for another element OF THE SAME PAGE by these same rules. The nearest
 *      such line is taken (the earlier one of two equally near). Where there is none: `no-condition-value`.
 *      Such a value is another statement's answer, which is no basis for a precondition (the owner, 3 December
 *      2026: docs/design/PRECONDITION-SUPPORT.md). So every draft of this proposer waits for a person
 *      (`needsConditionValue`) and none is an ordinary proposal.
 */
export class RulesProposer implements Proposer {
  readonly kind = "rules" as const;
  readonly label = "rules of the engine's own, no model";
  readonly paid = false as const;

  propose(input: DraftInput): Promise<unknown> {
    const lines = criteriaLines(input.criteria);
    const pages = input.inventory.pages.filter((page) => page.notTaken === undefined);
    const listed = pages.flatMap((page) => {
      const ofPage = wordsOf(`${page.title} ${page.path}`);
      return page.elements.filter((element) => element.kind === "number" || element.kind === "amount").map((element) => ({ page, element, ofPage, words: wordsOf(`${element.locator.by === "testid" ? element.locator.value : element.locator.name} ${element.nearbyText}`) }));
    });
    const known = new Set(listed.flatMap((one) => [...one.words]));

    type Choice = { one: (typeof listed)[number]; common: number; ofPage: number } | { reason: "no-element" | "ambiguous-element" | "unsupported-step"; note: string };
    const chosen = new Map<number, Choice>();
    for (const line of lines) {
      if (!line.standing.ok) continue;
      if (line.numbers.length !== 1) {
        chosen.set(line.line, { reason: "unsupported-step", note: "the line states several numbers, and these rules draft for a line that states one" });
        continue;
      }
      if (STATE_FIRST.test(line.text)) {
        chosen.set(line.line, { reason: "unsupported-step", note: "the line words a state that steps would have to bring about, and these rules draft only checks that open one page and do nothing on it" });
        continue;
      }
      const number = line.numbers[0]!;
      const amount = number.value.includes(".") || /[$£€]\s*$/.test(line.text.slice(0, number.start));
      const said = wordsOf(line.text);
      for (const word of [...said]) {
        const parts = /^(?:un|non)([a-z]{4,})$/.exec(word);
        if (parts && !known.has(word) && known.has(parts[1]!)) {
          said.add("not");
          said.add(parts[1]!);
        }
      }
      const ranked = listed
        .filter((one) => one.element.kind === (amount ? "amount" : "number"))
        .map((one) => ({ one, common: [...one.words].filter((word) => said.has(word)).length, ofPage: [...one.ofPage].filter((word) => said.has(word)).length, apart: [...one.words].filter((word) => !said.has(word)).length }))
        .filter((rank) => rank.common > 0)
        .sort((a, b) => b.common - a.common || b.ofPage - a.ofPage || a.apart - b.apart);
      const best = ranked[0];
      if (best === undefined) chosen.set(line.line, { reason: "no-element", note: "no listed element that shows such a value has a word in common with the line" });
      else if (ranked.filter((rank) => rank.common === best.common && rank.ofPage === best.ofPage && rank.apart === best.apart).length > 1) chosen.set(line.line, { reason: "ambiguous-element", note: "more than one listed element fits the line's words equally well" });
      else chosen.set(line.line, { one: best.one, common: best.common, ofPage: best.ofPage });
    }

    const proposals: unknown[] = [];
    const notProposed: unknown[] = [];
    for (const line of lines) {
      const choice = chosen.get(line.line);
      if (choice === undefined) continue;
      if ("reason" in choice) {
        notProposed.push({ line: line.line, reason: choice.reason, note: choice.note });
        continue;
      }
      // The condition: the number another line states for another element of the same page. The nearest such line.
      const others = lines
        .flatMap((other) => {
          const theirs = chosen.get(other.line);
          return other.line !== line.line && theirs !== undefined && "one" in theirs && theirs.one.page === choice.one.page && theirs.one.element !== choice.one.element ? [{ other, element: theirs.one.element }] : [];
        })
        .sort((a, b) => Math.abs(a.other.line - line.line) - Math.abs(b.other.line - line.line) || a.other.line - b.other.line);
      const condition = others[0];
      if (condition === undefined) {
        notProposed.push({ line: line.line, reason: "no-condition-value", note: "an element was found for the line, and no value is known for a condition that a check of it must see on the way: these rules state none of their own, no other line states a number for another element of the same page, and what a page shows is not in an inventory" });
        continue;
      }
      proposals.push({
        line: line.line,
        id: `line-${line.line}`,
        setup: { kind: "fresh-browser" },
        steps: [{ kind: "see", path: choice.one.page.path, locator: condition.element.locator, value: { from: "line", line: condition.other.line, number: 1 } }],
        observation: { path: choice.one.page.path, locator: choice.one.element.locator },
        rationale: `Rules, no model. The element was chosen by its words: ${choice.common} in common with line ${line.line}, ${choice.ofPage} of the line's words in its page's title and path. The condition is the number line ${condition.other.line} states, read in the element these rules chose for that line on the same page. Nobody has looked at the page.`,
      });
    }
    return Promise.resolve({ proposals, notProposed });
  }
}
