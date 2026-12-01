/**
 * The wording safeguard: what, in a piece of criteria text, may say that a
 * requirement is NOT a plain equality with what a page shows. Design:
 * docs/design/BINDING-FORMAT-V2.md, "Confirmations" and "The wording
 * safeguard in version 2" (stage 2b).
 *
 * Which words it knows is what the check runner knew before this file
 * existed: the lists were moved here unchanged, and the runner reads them
 * from here. What is new is that every alternative belongs to one KIND (a row
 * of the design's table), and that hits are reported singly, each with its
 * kind and its place in the text as it was given.
 *
 * It is wide on purpose: the question is whether a text might not be an
 * equality, and a miss lets a check rest on the wrong comparison. It refuses
 * or questions much that is harmless. It is English only. It does not see
 * what it has no word for: a bound said in words it does not list, a
 * condition in another sentence, anything a person would infer.
 *
 * Used where an approved check is authorised or carried out, and by no run
 * that is given no signed sets: the runner asks only whether there is a hit
 * of the three kinds it always asked for, and the single hits are read by
 * the second binding format, when a set of it is checked and when a binding
 * of it is carried out.
 */
import { WORDING } from "../validate.ts";

/** Which list of wordings this is. Signed in a version 2 binding. Any change to a list below, or to how a text is read, changes it. */
export const SAFEGUARD_VERSION = 1;

/** The kinds of wording, one for each row of the design's table that the safeguard itself can tell apart. */
export const WORDING_KINDS = ["bound", "negation", "change", "hedge", "rate", "otherwise", "if"] as const;
export type WordingKind = (typeof WORDING_KINDS)[number];

const word = (alternatives: string) => String.raw`(?<![a-z])(?:${alternatives})(?![a-z])`;

/**
 * Every alternative, under its kind. Each is a pattern for the text as read
 * (see `asRead`): lower case, one space for any space, no marks of emphasis.
 */
export const WORDINGS: Record<WordingKind, readonly string[]> = {
  // A bound, a comparison, a range, an approximation, a symbol.
  bound: [
    WORDING.atLeast.source,
    WORDING.atMost.source,
    String.raw`(?<![a-z])[a-z]+er than(?![a-z])`,
    word("more|less|fewer|higher|lower|greater|smaller|larger"),
    String.raw`(?<![a-z])at the (?:very )?(?:most|least|latest|earliest)(?![a-z])`,
    word("as much as|as many as|and up|or so|give or take|tops out|tops"),
    word("under|over|below|above|beyond|within|between|exceed(?:s|ed|ing)?|limit(?:s|ed)?|unlimited|cap(?:s|ped)?|range|until|upwards|starting|threshold|ceiling|floor|bound|tolerance|latest|earliest|atleast|atmost|upto|at-least|at-most|up-to"),
    word("min|max|minimal|maximal|minimum|maximum"),
    word("approximately|approx|about|around|roughly|nearly|almost|circa|ca|some|thereabouts|either"),
    String.raw`(?<![a-z])from(?![a-z]).*(?<![a-z])(?:to|until|through)(?![a-z])`,
    String.raw`[0-9] ?(?:to|or|-) ?[0-9]`,
    String.raw`[<>≤≥≠±≈~∼≃≲≳⩽⩾≦≧]`,
    String.raw`[0-9]\+`,
    String.raw`\+\/-`,
  ],
  // A negation, or a sign written as a word.
  negation: [
    WORDING.negation.source,
    word("[a-z]+n't|isnt|arent|wasnt|werent|doesnt|dont|didnt|cant|wont|shouldnt|wouldnt|couldnt|mustnt|hasnt|havent|hadnt"),
    word("neither|nor|none|nothing|nobody|nowhere|non|nonzero|unless|except|excluding|excludes?|exclusive|instead|anything but|lacks?|ceases?|stops?|hardly|barely|rarely|seldom|zero"),
    word("fails?|failed|refused?|rejects?|rejected|denied|prevents?|blocked|disabled|unable|missing|empty|unavailable"),
    word("minus|negative|debit|credit|owed|owes|overdrawn|deficit"),
  ],
  // A verb of change, or a share.
  change: [word("adds?|added|doubles?|doubled|half|twice|increases?|increased|decreases?|decreased|reduces?|reduced|raises?|raised|drops?|dropped|grows?|gains?|loses?"), String.raw`[0-9] ?%`],
  // Something that holds only sometimes.
  hedge: [word("may|might|could|usually|typically|sometimes|optionally|default")],
  // A word that can make a number an amount for each of something, or one added to something.
  rate: [word("by|plus|per|each|every|extra|additional|another|times")],
  // A condition that is in another sentence.
  otherwise: [word("otherwise")],
  if: [word("if")],
};

const anyOf = (kinds: readonly WordingKind[]) => new RegExp(kinds.flatMap((kind) => WORDINGS[kind]).join("|"));
/**
 * What the check runner asks, as it always did: is there a bound, a negation,
 * or anything else that is not an equality. Three questions, each a yes or a
 * no about a text as read.
 */
export const NOT_EQUALITY = {
  bound: anyOf(["bound"]),
  negation: anyOf(["negation"]),
  change: anyOf(["change", "hedge", "rate", "otherwise", "if"]),
} as const;

const APOSTROPHES = /[‘’ʼʹ`´′＇]/g;
/** Every mark the reader of quoted numbers takes for a minus, but for the tilde, which is a sign of its own here. */
const DASHES = /[-‐-―−﹘﹣－­⁃֊…→]/g;

/**
 * A text as it reads: in one case, with one space wherever there is space or
 * a line break, without the marks of emphasis, with every kind of apostrophe
 * as one and every kind of dash as one.
 */
export const asRead = (text: string) => text.normalize("NFC").toLowerCase().replace(APOSTROPHES, "'").replace(DASHES, "-").replace(/[_*]/g, "").replace(/\s+/gu, " ");

/**
 * Whether a line ends a sentence, as far as a line can tell: it is empty, it is a heading, or it ends with a
 * full stop, an exclamation mark or a question mark that does not belong to an abbreviation. A colon or a
 * semicolon does not end one.
 */
export const endsSentence = (line: string) =>
  line.trim() === "" || /^\s*#/.test(line) || (/[.!?]["')\]*_`]*\s*$/.test(line) && !/(?<![a-z])(?:e\.g|i\.e|max|min|approx|ca|etc|vs|no|nr|incl|excl)\.["')\]*_`]*\s*$/i.test(line));
/** Whether a line begins an item of its own: of a list, a heading, a row of a table. */
export const beginsItem = (line: string) => /^\s*(?:[-*+]|\d+[.)]|#+|\|)\s/.test(line);

export type WordingHit = { kind: WordingKind; start: number; end: number };

/**
 * The text as read, with where each of its characters came from: `from[i]`
 * and `to[i]` are the span, in the text as given, that character `i` of the
 * text as read was rewritten from. Undefined if the text cannot be read one
 * piece at a time to the same result as reading it whole (letters that are
 * put together across pieces; a letter whose small form depends on what
 * stands after it): nothing can then be placed.
 */
function readWithPlaces(text: string): { read: string; from: number[]; to: number[] } | undefined {
  const parts: string[] = [];
  let afterSpace = false;
  const from: number[] = [];
  const to: number[] = [];
  // A piece: a run of space, or one character with the marks that follow it.
  for (const piece of text.matchAll(/\s+|[^\s]\p{M}*/gsu)) {
    const start = piece.index;
    const end = start + piece[0].length;
    const as = /^\s/u.test(piece[0]) ? " " : piece[0].normalize("NFC").toLowerCase().replace(APOSTROPHES, "'").replace(DASHES, "-").replace(/[_*]/g, "");
    // Space after space is one space (marks of emphasis that stood between them are gone): it reaches to the end of the later one.
    if (as === " " && afterSpace) {
      to[to.length - 1] = end;
      continue;
    }
    for (let at = 0; at < as.length; at++) {
      from.push(start);
      to.push(end);
    }
    parts.push(as);
    if (as !== "") afterSpace = as === " ";
  }
  const read = parts.join("");
  return read === asRead(text) ? { read, from, to } : undefined;
}

/**
 * Every hit in a text, singly: its kind, and its place in the text as given
 * (UTF-16 code units, `end` exclusive).
 *
 * For each kind, the text as read is gone through from the left; at each
 * place the longest match of any alternative of that kind is a hit, and the
 * next is looked for after it, so that two hits of one kind never overlap.
 * Hits of different kinds may overlap ("or more" is a bound; a "by" inside a
 * longer bound is still a rate word). A hit's place is the span of the given
 * text that its characters were rewritten from.
 *
 * Sorted by start, end and kind. Undefined if the text cannot be placed (see
 * `readWithPlaces`); a caller must then refuse, never take it for no hits.
 */
export function wordingHits(text: string): WordingHit[] | undefined {
  const placed = readWithPlaces(text);
  if (!placed) return undefined;
  const { read, from, to } = placed;
  const hits: WordingHit[] = [];
  for (const kind of WORDING_KINDS) {
    const alternatives = WORDINGS[kind].map((source) => new RegExp(source, "y"));
    for (let at = 0; at < read.length; ) {
      let longest = 0;
      for (const alternative of alternatives) {
        alternative.lastIndex = at;
        const match = alternative.exec(read);
        if (match && match[0].length > longest) longest = match[0].length;
      }
      if (longest === 0) {
        at++;
        continue;
      }
      hits.push({ kind, start: from[at]!, end: to[at + longest - 1]! });
      at += longest;
    }
  }
  const rank = (kind: WordingKind) => WORDING_KINDS.indexOf(kind);
  return hits.sort((a, b) => a.start - b.start || a.end - b.end || rank(a.kind) - rank(b.kind));
}
