// The wording safeguard (binding format version 2, stage 2b): the lists the check runner always had, with a kind
// for every alternative and a place for every hit. Design: docs/design/BINDING-FORMAT-V2.md.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { asRead, NOT_EQUALITY, SAFEGUARD_VERSION, WORDING_KINDS, WORDINGS, wordingHits, type WordingKind } from "../src/remote/safeguard.ts";

// ---- what the runner knew before the lists were moved: copied as it stood, and never to be edited ----

const OLD_WORDING = {
  atLeast: /\b(at least|or more|minimum|no less than|not less than|or greater|or above)\b/,
  atMost: /\b(at most|or less|maximum|no more than|not more than|up to|or fewer|or below)\b/,
  negation: /\b(not|no|never|without|hidden|removed|absent|cannot|can't|isn't|doesn't)\b/,
} as const;
/** Every mark the reader of quoted numbers takes for a minus. */
const OLD_DASH = /[-\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u00ad\u2043\u058a~\u2026\u2192]/;
const oldAsRead = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc\u02b9`\u00b4\u2032\uff07]/g, "'")
    .replace(new RegExp(OLD_DASH.source.replace("~", ""), "g"), "-")
    .replace(/[_*]/g, "")
    .replace(/\s+/gu, " ");
const OLD_NOT_EQUALITY = {
  bound: new RegExp(
    [
      String.raw`(?<![a-z])[a-z]+er than(?![a-z])|(?<![a-z])(?:more|less|fewer|higher|lower|greater|smaller|larger)(?![a-z])`,
      String.raw`(?<![a-z])at the (?:very )?(?:most|least|latest|earliest)(?![a-z])|(?<![a-z])(?:as much as|as many as|and up|or so|give or take|tops out|tops)(?![a-z])`,
      String.raw`(?<![a-z])(?:under|over|below|above|beyond|within|between|exceed(?:s|ed|ing)?|limit(?:s|ed)?|unlimited|cap(?:s|ped)?|range|until|upwards|starting|threshold|ceiling|floor|bound|tolerance|latest|earliest|atleast|atmost|upto|at-least|at-most|up-to)(?![a-z])`,
      String.raw`(?<![a-z])(?:min|max|minimal|maximal|minimum|maximum)(?![a-z])`,
      String.raw`(?<![a-z])(?:approximately|approx|about|around|roughly|nearly|almost|circa|ca|some|thereabouts|either)(?![a-z])`,
      String.raw`(?<![a-z])from(?![a-z]).*(?<![a-z])(?:to|until|through)(?![a-z])`,
      String.raw`[0-9] ?(?:to|or|-) ?[0-9]`,
      String.raw`[<>\u2264\u2265\u2260\u00b1\u2248~\u223c\u2243\u2272\u2273\u2a7d\u2a7e\u2266\u2267]|[0-9]\+|\+\/-`,
    ].join("|"),
  ),
  negation: new RegExp(
    [
      String.raw`(?<![a-z])(?:[a-z]+n't|isnt|arent|wasnt|werent|doesnt|dont|didnt|cant|wont|shouldnt|wouldnt|couldnt|mustnt|hasnt|havent|hadnt)(?![a-z])`,
      String.raw`(?<![a-z])(?:neither|nor|none|nothing|nobody|nowhere|non|nonzero|unless|except|excluding|excludes?|exclusive|instead|anything but|lacks?|ceases?|stops?|hardly|barely|rarely|seldom|zero)(?![a-z])`,
      String.raw`(?<![a-z])(?:fails?|failed|refused?|rejects?|rejected|denied|prevents?|blocked|disabled|unable|missing|empty|unavailable)(?![a-z])`,
      // A sign that is written out as a word.
      String.raw`(?<![a-z])(?:minus|negative|debit|credit|owed|owes|overdrawn|deficit)(?![a-z])`,
    ].join("|"),
  ),
  /** A value that is a change, a rate or a share, or that holds only sometimes: not what a page shows as one number. */
  change: new RegExp(
    [
      String.raw`(?<![a-z])(?:by|adds?|added|plus|per|each|every|extra|additional|another|doubles?|doubled|half|twice|times|increases?|increased|decreases?|decreased|reduces?|reduced|raises?|raised|drops?|dropped|grows?|gains?|loses?)(?![a-z])`,
      String.raw`[0-9] ?%`,
      String.raw`(?<![a-z])(?:if|otherwise|may|might|could|usually|typically|sometimes|optionally|default)(?![a-z])`,
    ].join("|"),
  ),
} as const;

const oldWording = (text: string) => {
  const said = oldAsRead(text);
  return {
    bound: OLD_WORDING.atLeast.test(said) || OLD_WORDING.atMost.test(said) || OLD_NOT_EQUALITY.bound.test(said),
    negation: OLD_WORDING.negation.test(said) || OLD_NOT_EQUALITY.negation.test(said),
    change: OLD_NOT_EQUALITY.change.test(said),
  };
};
const newWording = (text: string) => {
  const said = asRead(text);
  return { bound: NOT_EQUALITY.bound.test(said), negation: NOT_EQUALITY.negation.test(said), change: NOT_EQUALITY.change.test(said) };
};

/** Every text a list of words stands for, where it is a plain list: "a|b(?:s|ed)?|c?" and the like. */
function spelled(alternatives: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let part = "";
  const parts: string[] = [];
  for (const char of alternatives) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "|" && depth === 0) {
      parts.push(part);
      part = "";
    } else part += char;
  }
  parts.push(part);
  for (const one of parts) {
    const group = /^(.*)\(\?:([^()]*)\)\?$/.exec(one);
    if (group) out.push(group[1]!, ...group[2]!.split("|").map((ending) => `${group[1]!}${ending}`));
    else if (/^[a-z' -]+\?$/.test(one)) out.push(one.slice(0, -1), one.slice(0, -2));
    else if (/^[a-z' -]+$/.test(one)) out.push(one);
    // A pattern, not a word ("[a-z]+n't"): held by the samples below and by the texts put together at random.
    else assert.match(one, /\[a-z\]\+/, `neither a plain word nor a known pattern: ${one}`);
  }
  return out;
}
/** The plain lists of words inside a pattern: what stands in "(?:...)" between the two guards, or in "\b(...)\b". */
const listsIn = (source: string) => [...source.matchAll(/\(\?<!\[a-z\]\)\(\?:((?:[^()]|\(\?:[^()]*\))*)\)\(\?!\[a-z\]\)|\\b\(([^()]*)\)\\b/g)]
    .map((match) => match[1] ?? match[2]!)
    // The second half of "from ... to": no wording by itself.
    .filter((list) => list !== "to|until|through");

/** What every kind is in the design's table, with words the design names. */
const NAMED: [WordingKind, string[]][] = [
  ["bound", ["at least", "at most", "more", "between", "about", "maximum", "up to", "<", "\u2265", "5+", "+/-", "3 to 5", "3-5", "from 3 to", "higher than", "or so"]],
  ["negation", ["not", "never", "isn't", "none", "minus", "negative", "debit", "overdrawn", "zero", "failed"]],
  ["change", ["increases", "adds", "doubles", "reduced", "half", "twice", "gains", "loses", "grows", "drops", "raises", "5%", "5 %"]],
  ["hedge", ["may", "might", "could", "usually", "typically", "sometimes", "optionally", "default"]],
  ["rate", ["by", "per", "each", "every", "plus", "times", "another", "extra", "additional"]],
  ["otherwise", ["otherwise"]],
  ["if", ["if"]],
];

test("every alternative the runner knew is in the safeguard under one kind, and none is left out", () => {
  assert.equal(SAFEGUARD_VERSION, 1);
  assert.deepEqual([...WORDING_KINDS], ["bound", "negation", "change", "hedge", "rate", "otherwise", "if"]);
  assert.deepEqual(Object.keys(WORDINGS), [...WORDING_KINDS]);
  // Every word of every plain list of the old patterns, by itself, is a hit over the whole of it, of a kind the
  // old runner gave the same answer for.
  const oldSources: [keyof ReturnType<typeof oldWording>, string][] = [
    ["bound", OLD_WORDING.atLeast.source],
    ["bound", OLD_WORDING.atMost.source],
    ["bound", OLD_NOT_EQUALITY.bound.source],
    ["negation", OLD_WORDING.negation.source],
    ["negation", OLD_NOT_EQUALITY.negation.source],
    ["change", OLD_NOT_EQUALITY.change.source],
  ];
  const asked = (kind: WordingKind) => (kind === "bound" || kind === "negation" ? kind : "change");
  let words = 0;
  for (const [answer, source] of oldSources) {
    for (const list of listsIn(source)) {
      for (const spelling of spelled(list)) {
        // "[a-z]+n't" and "[a-z]+er than" are not plain words; they are held below.
        const hits = wordingHits(spelling);
        assert.ok(hits, spelling);
        const whole = hits.filter((hit) => hit.start === 0 && hit.end === spelling.length);
        assert.ok(whole.some((hit) => asked(hit.kind) === answer), `"${spelling}" is not a hit of the kind the runner took it for (${answer}): ${JSON.stringify(hits)}`);
        words++;
      }
    }
  }
  assert.equal(words, 210, "every plain word of the old lists");
  // And the other way: every plain word of the safeguard's lists was in the old ones, under the same answer.
  for (const kind of WORDING_KINDS) {
    for (const source of WORDINGS[kind]) {
      for (const list of listsIn(source)) for (const spelling of spelled(list)) assert.equal(oldWording(spelling)[asked(kind)], true, `"${spelling}" (${kind}) is new`);
    }
  }
  // What the design's table names, under the kind it names.
  for (const [kind, samples] of NAMED) {
    for (const sample of samples) {
      const hits = wordingHits(sample);
      assert.ok(hits?.some((hit) => hit.kind === kind && hit.start === 0 && hit.end === sample.length), `"${sample}" is not a ${kind}: ${JSON.stringify(hits)}`);
    }
  }
  // The words of the four kinds that the runner asked for as one are each of one kind only.
  for (const kind of ["change", "hedge", "rate", "otherwise", "if"] as const) {
    for (const source of WORDINGS[kind]) {
      for (const list of listsIn(source)) {
        for (const spelling of spelled(list)) {
          const kinds = wordingHits(spelling)!.filter((hit) => !["bound", "negation"].includes(hit.kind)).map((hit) => hit.kind);
          assert.deepEqual(kinds, [kind], spelling);
        }
      }
    }
  }
});

test("the runner's three questions have the answers they always had, for any text", () => {
  // A vocabulary of every listed word, some that are near to one, numbers, signs and marks; and texts put together from it.
  const vocabulary = new Set<string>(["the", "balance", "is", "100", "5", "3", "points", "a", "to", "or", "than", "bigger than", "couldn't", "won't", "\u2019", "\u2018t", "can\u2019t", "\u2014", "\u2212", "~", "+", "+/-", "%", "<", ">", "\u2264", "**", "_", "\n", "  ", "\t", "BY", "Per", "IF", "ifs", "bye", "maybe", "defaults", "from", "through", "until", "nt", "er", "5+", "5-7", "5 to 7", "5%"]);
  for (const source of [OLD_WORDING.atLeast, OLD_WORDING.atMost, OLD_WORDING.negation, OLD_NOT_EQUALITY.bound, OLD_NOT_EQUALITY.negation, OLD_NOT_EQUALITY.change]) {
    for (const list of listsIn(source.source)) for (const spelling of spelled(list)) vocabulary.add(spelling);
  }
  const all = [...vocabulary];
  let seed = 20261129;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  let texts = 0;
  const same = (text: string) => {
    assert.deepEqual(newWording(text), oldWording(text), JSON.stringify(text));
    assert.equal(asRead(text), oldAsRead(text), JSON.stringify(text));
    // And a text has a hit of a kind exactly when the runner's question for that kind is answered yes.
    const hits = wordingHits(text);
    assert.ok(hits, JSON.stringify(text));
    const answers = newWording(text);
    assert.equal(hits.some((hit) => hit.kind === "bound"), answers.bound, JSON.stringify(text));
    assert.equal(hits.some((hit) => hit.kind === "negation"), answers.negation, JSON.stringify(text));
    assert.equal(hits.some((hit) => !["bound", "negation"].includes(hit.kind)), answers.change, JSON.stringify(text));
    texts++;
  };
  for (const one of all) for (const text of [one, one.toUpperCase(), `x${one}`, `${one}x`, `the ${one} 5`, `5${one}5`, `*${one}*`]) same(text);
  for (let round = 0; round < 6_000; round++) {
    const length = 1 + (next() % 6);
    same(Array.from({ length }, () => all[next() % all.length]!).join(next() % 5 === 0 ? "" : " "));
  }
  // Every character there is, where a sign, an apostrophe, a dash or a space would stand.
  for (let code = 0; code <= 0x2ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    for (const text of [`a${char}b ${char}`, `5${char}7`, `isn${char}t`, `at${char}least`]) {
      assert.equal(asRead(text), oldAsRead(text), `U+${code.toString(16)}`);
      assert.deepEqual(newWording(text), oldWording(text), `U+${code.toString(16)} in ${JSON.stringify(text)}`);
    }
  }
  assert.ok(texts > 7_000);
});

test("a hit has one place, in the text as it was given", () => {
  const places = (text: string) => wordingHits(text)!.map((hit) => `${hit.kind}:${text.slice(hit.start, hit.end)}`);
  assert.deepEqual(places("The balance is 100."), []);
  // Case, space, line breaks, marks of emphasis, apostrophes and dashes are read through; the place is where it stood.
  assert.deepEqual(places("The balance is AT  LEAST 100."), ["bound:AT  LEAST"]);
  assert.deepEqual(places("The balance is at\nleast 100."), ["bound:at\nleast"]);
  assert.deepEqual(places("The balance is **at least** 100."), ["bound:at least"]);
  assert.deepEqual(places("It is at *least* 100."), ["bound:at *least"]);
  assert.deepEqual(places("It isn\u2019t 100."), ["negation:isn\u2019t"]);
  assert.deepEqual(places("It is 3\u20135 points."), ["bound:3\u20135"]);
  assert.deepEqual(places("It is ~100."), ["bound:~"]);
  // A letter with its mark written apart reads as the one letter, and the place covers both.
  assert.deepEqual(places("It is ma\u0301ximum? No: maximum 100."), ["negation:No", "bound:maximum"]);
  // The longest match at a place is the hit, and the next is looked for after it.
  assert.deepEqual(places("no more than 100"), ["negation:no", "bound:no more than"]);
  assert.deepEqual(places("or more or less"), ["bound:or more", "bound:or less"]);
  assert.deepEqual(places("from 3 to 5 or so"), ["bound:from 3 to", "bound:or so"]);
  assert.deepEqual(places("couldn't be bigger than 5"), ["negation:couldn't", "bound:bigger than"]);
  // Kinds are told apart, and each hit is single.
  assert.deepEqual(places("If it adds 5 per order, it may be 100, otherwise 0 by default."), ["if:If", "change:adds", "rate:per", "hedge:may", "otherwise:otherwise", "rate:by", "hedge:default"]);
  assert.deepEqual(places("by by BY"), ["rate:by", "rate:by", "rate:BY"]);
  // Marks of emphasis between two spaces leave one space, and a wording across them is found where it stood.
  assert.deepEqual(places("the ** 5"), []);
  assert.deepEqual(places("at ** least 5"), ["bound:at ** least"]);
  assert.deepEqual(wordingHits("by by")!.map((hit) => [hit.start, hit.end]), [[0, 2], [3, 5]]);
  // Sorted by start, end and kind.
  const hits = wordingHits("It cannot be more than 5% or zero, plus not less than twice that, if at all.")!;
  for (let at = 1; at < hits.length; at++) {
    const [a, b] = [hits[at - 1]!, hits[at]!];
    assert.ok(a.start < b.start || (a.start === b.start && (a.end < b.end || (a.end === b.end && WORDING_KINDS.indexOf(a.kind) < WORDING_KINDS.indexOf(b.kind)))), JSON.stringify([a, b]));
  }
  // No two hits of one kind overlap.
  for (const kind of WORDING_KINDS) {
    const mine = hits.filter((hit) => hit.kind === kind);
    for (let at = 1; at < mine.length; at++) assert.ok(mine[at - 1]!.end <= mine[at]!.start);
  }
  // A place is a span of the text given, never outside it.
  for (const text of ["", " ", "*", "__if__", "if", "\n\nif\n\n", "x".repeat(2_000) + " if"]) for (const hit of wordingHits(text)!) assert.ok(hit.start >= 0 && hit.end > hit.start && hit.end <= text.length, JSON.stringify(text));
});

test("a text that cannot be read piece by piece to the same result is not placed at all", () => {
  // Letters of a script that are put together across pieces when the text is read whole.
  assert.equal(wordingHits("\u1100\u1161 if"), undefined);
  // A letter whose small form depends on what stands after it.
  assert.equal(wordingHits("\u039f\u0394\u039f\u03a3 if"), undefined);
  assert.equal(asRead("\u1100\u1161"), "\uac00");
  assert.ok(wordingHits("\uac00 if"));
});

test("a long text takes no time", () => {
  for (const long of ["The balance is 100 if the total is 5 as of now. ".repeat(400), "a ".repeat(100_000), "5 ".repeat(100_000)]) {
    const began = Date.now();
    assert.ok(wordingHits(long));
    assert.ok(Date.now() - began < 2_500, `${long.slice(0, 10)}: ${Date.now() - began} ms`);
  }
});

test("the safeguard is used by the runner, for its three questions, and by the second binding format, for its own; by nothing else", () => {
  const src = path.join(import.meta.dirname, "../src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(file)) files.push(file);
    }
  };
  walk(src);
  const mine = path.join(src, "remote", "safeguard.ts");
  const uses = files.filter((file) => file !== mine && /safeguard(\.[cm]?[jt]s)?["'`]|wordingHits|WORDING_KINDS|WORDINGS\b|SAFEGUARD_VERSION/.test(readFileSync(file, "utf8"))).map((file) => path.relative(src, file));
  // And the second binding format, which works out the questions an approver must have been asked. No run uses it.
  // And the approval kit, which hands on the safeguard's version number to a control plane and takes nothing else
  // from it: remote-binding.test.ts holds the kit's lines exactly. No run uses the kit.
  // And drafting, which writes the safeguard's version number into the bindings it suggests and takes nothing else
  // from it: the questions are asked of the second binding format, not here. No run uses it.
  assert.deepEqual(uses, [path.join("draft", "propose.ts"), path.join("remote", "approval-kit.ts"), path.join("remote", "binding-v2.ts"), path.join("remote", "check.ts")]);
  const drafting = readFileSync(path.join(src, "draft", "propose.ts"), "utf8");
  assert.deepEqual(drafting.match(/^.*safeguard\.ts.*$/gm), ['import { SAFEGUARD_VERSION } from "../remote/safeguard.ts";']);
  assert.doesNotMatch(drafting, /wordingHits|WORDING_KINDS|WORDINGS\b|asRead|NOT_EQUALITY/);
  assert.deepEqual(readFileSync(path.join(src, "remote", "approval-kit.ts"), "utf8").match(/^.*safeguard.*$/gim), ['export { SAFEGUARD_VERSION } from "./safeguard.ts";']);
  const second = readFileSync(path.join(src, "remote", "binding-v2.ts"), "utf8");
  assert.equal((second.match(/safeguard\.ts/g) ?? []).length, 1);
  assert.match(second, /import \{ asRead, SAFEGUARD_VERSION, wordingHits, type WordingKind \} from "\.\/safeguard\.ts";/);
  const runner = readFileSync(path.join(src, "remote", "check.ts"), "utf8");
  assert.match(runner, /import \{ asRead, beginsItem, endsSentence, NOT_EQUALITY \} from "\.\/safeguard\.ts";/);
  assert.doesNotMatch(runner, /wordingHits|WORDING_KINDS|WORDINGS\b|SAFEGUARD_VERSION/);
});
