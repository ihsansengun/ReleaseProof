/**
 * Binding format version 2: its shape, the sequence its fields are hashed in,
 * and the text an approver is shown before signing ("the interpretation").
 * Design: docs/design/BINDING-FORMAT-V2.md, stage 2.
 *
 * NOT USED BY ANY RUN. Nothing here is called when a run starts, is carried
 * out or is reported. A statement can name this version and a set of version
 * 2 bindings can be found to be the set that was signed (stage 3), by a
 * function nothing calls; no version 2 binding of a signed set is carried
 * out (the check runner can carry out one handed to it directly, and is
 * itself used by no run), and what is returned is a signed set, never a
 * verified check. The format is not final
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
import { sha256Hex } from "./request.ts";
import { SAFEGUARD_VERSION } from "./safeguard.ts";

export const BINDING_FORMAT_VERSION_2 = 2;
/** The wording of the interpretation below. Changing a word of it changes this number, and ends every approval made under the old one. */
export const TEMPLATE_VERSION = 1;
/** The questions an approver can be asked about a quote. Part of the format version. */
export const CONFIRMATION_CODES = ["not-a-rate", "condition-established", "heading-not-about-value", "whole-statement"] as const;
export type ConfirmationCode = (typeof CONFIRMATION_CODES)[number];
/** The approver's own statement of the comparison, asked on every binding. */
export const AFFIRMED = "equals-not-bound-not-change";

const MAX_CONFIRMATIONS = 40;
/** The most code units each kind of text shown around a quote may hold, line breaks counted: the approver must be shown all of it, and must be able to read it. */
const MAX_AROUND = 600;

const Confirmation = z.strictObject({ code: z.enum(CONFIRMATION_CODES), start: Offset, end: Offset });

/** Every field of version 1, and the new ones. Nothing is optional and nothing has a default. */
export const BindingV2 = z.strictObject({
  ...Binding.shape,
  formatVersion: z.literal(BINDING_FORMAT_VERSION_2),
  /** What is asserted of the observation. Any operator but this one is malformed. */
  comparison: z.strictObject({ operator: z.literal("equals") }),
  affirmed: z.literal(AFFIRMED),
  /** What the approver was asked and confirmed, by place in the snapshot's text. Sorted by start, end, code. */
  confirmations: z.array(Confirmation).max(MAX_CONFIRMATIONS),
  /** Which list of wordings the questions came from. */
  safeguardVersion: z.number().int().min(1).max(1_000_000),
  /** How long a page may take, after it has loaded, to show the value it is going to show. Whole seconds. */
  drawing: z.strictObject({ within: z.number().int().min(1).max(60) }),
  templateVersion: z.number().int().min(1).max(1_000_000),
  /** The hash of the exact text shown to the approver. */
  interpretationSha256: Sha256,
});
export type BindingV2 = z.infer<typeof BindingV2>;

const byCodeUnit = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * What is wrong with a version 2 binding beyond its shape, as far as that can
 * be told without the criteria text: the rules of version 1, and that its
 * confirmations are one list in one sequence. Refused, never repaired.
 */
export function bindingV2Problems(binding: BindingV2): string[] {
  const problems = bindingProblems(binding);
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
 */
export function encodedV2(binding: BindingV2): Encoded {
  return [
    binding.formatVersion,
    ...encodedFields(binding),
    [binding.comparison.operator],
    binding.affirmed,
    binding.confirmations.map((entry) => [entry.start, entry.end, entry.code]),
    binding.safeguardVersion,
    [binding.drawing.within],
    binding.templateVersion,
    binding.interpretationSha256,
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
 * NOT YET HERE (stage 3, second part): that the confirmations it carries are
 * exactly the questions the engine's own safeguard raises for its quote, and
 * the refusals of the design's table. Until then a set that stands here is
 * not one whose wording has been looked at, and nothing may carry it out.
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
    return rendered.sha256 === binding.interpretationSha256 ? [] : [V2_REFUSALS.otherText];
  },
  setSha256: (bindings) => bindingsV2Sha256(bindings),
};

/**
 * `authoriseBindings` for a run that may be handed sets of either version. A
 * set is of one version, the one its statement names. Called by nothing.
 *
 * NOTHING MAY CARRY OUT A VERSION 2 SET THIS RETURNS, YET. Until the second
 * part of stage 3, a version 2 set that stands here is one that was signed
 * and whose text is the text this engine renders: not one whose wording has
 * been looked at, and not one whose confirmations have been held against the
 * engine's own questions.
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
  "heading-not-about-value": (n) => `The marked heading does not make ${n} a change or something that holds only sometimes. If it does, a correct page can be reported as failed.`,
  "whole-statement": (n) => `The marked lines are the whole statement about ${n}; the lines shown around them do not change what it says. If they do, a correct page can be reported as failed.`,
};
const AFFIRMATION = (n: string) =>
  `The requirement says the value is exactly ${n}. It does not say at least ${n}, at most ${n}, about ${n}, or that something changes by ${n}, or that it is ${n} only under a condition that the steps do not make true. If this is wrong, a page that shows another permitted value will be reported as failed.`;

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
  let above = 7;
  for (let at = first - 1; at >= 0 && above > 1; at--) {
    const found = heading(at);
    if (found && found.level < above) {
      headings.unshift(...lines.slice(found.from, found.to + 1));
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
  return { headings, before, after, blockAbove, blockBelow };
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

  section(
    "SETUP",
    binding.setup.kind === "fresh-browser"
      ? ["A new browser with nothing stored. Nothing is sent to the application before the steps."]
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

  section("WHAT YOU AFFIRMED", [`(${binding.affirmed})`, AFFIRMATION(n)]);

  const confirmed: string[] = [`Wording list version ${binding.safeguardVersion}.`];
  if (binding.confirmations.length === 0) confirmed.push("Nothing was asked about the wording of this requirement.");
  binding.confirmations.forEach((entry, index) => {
    if (entry.end <= entry.start || entry.end > criteria.length) throw new Refused("a confirmation's place lies outside the criteria text");
    const raised = criteria.slice(entry.start, entry.end).split("\n").map((line) => line.replace(/\r$/, ""));
    if (raised.some(unseen)) throw new Refused("the quote or a line shown with it holds characters that are not seen");
    confirmed.push(`Question ${index + 1} of ${binding.confirmations.length} (${entry.code}): ${QUESTIONS[entry.code](n)}`, `The marked text, characters ${entry.start} to ${entry.end} of the criteria text:`, ...blocks(raised));
  });
  section("WHAT YOU CONFIRMED", confirmed);

  const text = `${out.join("\n")}\n`;
  // A place that begins or ends inside a pair leaves half of it: text with no one spelling in bytes.
  if (LONE_HALF.test(text)) throw new Refused("a text or a place holds half a character");
  return text;
}
