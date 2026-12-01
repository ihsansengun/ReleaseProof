// Binding format version 2, stage 3 (second part): the questions the engine itself raises about the text a binding
// rests on, and that the confirmations a binding carries are exactly those. Design: docs/design/BINDING-FORMAT-V2.md,
// "Confirmations". Used by a run only when it is handed binding statements.
//
// By the owner's two decisions of 29 November 2026: a text is judged only if it is plain text (it reads the same
// written and drawn), and the engine does not look for what governs a requirement beyond the block its quote
// stands in: the approver marks that, and affirms that nothing else does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BindingV2, bindingV2Problems, confirmationProblems, FORMAT_2, holdsMarkupBlocks, interpretationOf, plainLine, QUESTION_REFUSALS, questionsOf } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";

type Raw = Record<string, unknown>;
const READING = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" };
/**
 * A binding for `quoted`, which stands in `criteria`; its value is the first "100" of the quote, and `seen`, if
 * given, is another number of the quote that a step sees.
 */
function bound(criteria: string, quoted: string, seen?: string, confirmations: unknown[] = [], governing: string[] = []): BindingV2 {
  const start = criteria.indexOf(quoted);
  assert.ok(start >= 0, quoted);
  const binding: Raw = {
    formatVersion: 2,
    id: "the-balance",
    snapshotId: "T-1",
    snapshotSha256: sha256Hex(criteria),
    quote: { start, end: start + quoted.length },
    locale: "en-GB",
    timezone: "Europe/London",
    background: [],
    tolerated: [],
    settling: { within: 5, readings: 3 },
    setup: { kind: "fresh-browser" },
    steps: [{ kind: "see", reading: { ...READING, path: "/start" }, expected: seen === undefined ? { from: "literal", value: "0" } : { from: "quote", start: quoted.indexOf(seen), end: quoted.indexOf(seen) + seen.length, value: seen } }],
    observation: READING,
    expected: { start: quoted.indexOf("100"), end: quoted.indexOf("100") + 3, value: "100" },
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    // What the approver marked as governing: each text given, where it first stands in the criteria.
    governing: { spans: governing.map((text) => ({ start: criteria.indexOf(text), end: criteria.indexOf(text) + text.length })), nothingElse: "nothing-else-governs" },
    confirmations,
    safeguardVersion: 1,
    drawing: { within: 2 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  };
  return BindingV2.parse(binding);
}
/** What is asked of a text, as "code:the marked text", or the refusals. */
function asked(lines: string[], quoted: string, seen?: string, governing: string[] = []): string[] | { refused: string[] } {
  const criteria = `${lines.join("\n")}\n`;
  const result = questionsOf(bound(criteria, quoted, seen, [], governing), criteria);
  return result.ok ? result.questions.map((question) => `${question.code}:${criteria.slice(question.start, question.end)}`) : { refused: result.refusals };
}
const Q = "The balance is 100.";
const refusedFor = (place: string, says: string) => ({ refused: [`${place} ${says}`] });
const BOUND = "words a bound, a comparison, a range or an approximation";
const NEGATION = "words a negation, or a sign as a word";
const CHANGE = "words a change or a share";
const HEDGE = "words something that holds only sometimes";
const BESIDE = "puts a word that makes a number a rate or an addition directly beside a value taken from it";
const OTHERWISE = "names a condition that is in another sentence";
const QUOTE = "its quote, or a line of the block it stands in,";
const MARKED = "a text marked as governing its quote";
const NOT_PLAIN = { refused: [QUESTION_REFUSALS.notPlain] };

test("a text that words an equality and nothing else raises no question", () => {
  assert.deepEqual(asked(["# Points", "", Q, "", "Other."], Q), []);
  assert.deepEqual(asked(["# Points", "", "Members", "", "- The balance is 100."], "- The balance is 100."), []);
  assert.deepEqual(asked(["After a customer's first paid order of $24.99 the loyalty balance is 100 points."], "After a customer's first paid order of $24.99 the loyalty balance is 100 points."), []);
});

test("every wording that refuses, refuses in the block the quote stands in", () => {
  assert.deepEqual(asked(["The balance is at least 100."], "The balance is at least 100."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is about 100."], "The balance is about 100."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is 100 or more."], "The balance is 100 or more."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is not 100."], "The balance is not 100."), refusedFor(QUOTE, NEGATION));
  assert.deepEqual(asked(["The balance is minus 100."], "The balance is minus 100."), refusedFor(QUOTE, NEGATION));
  assert.deepEqual(asked(["The balance doubles to make 100."], "The balance doubles to make 100."), refusedFor(QUOTE, CHANGE));
  assert.deepEqual(asked(["The balance is 100, which is 5% of it."], "The balance is 100, which is 5% of it."), refusedFor(QUOTE, CHANGE));
  assert.deepEqual(asked(["The balance usually is 100."], "The balance usually is 100."), refusedFor(QUOTE, HEDGE));
  assert.deepEqual(asked(["Otherwise the balance is 100."], "Otherwise the balance is 100."), refusedFor(QUOTE, OTHERWISE));
});

test("the block a quote stands in is read as one text and judged as the quote is; no guess is made at sentences, items or what introduces what", () => {
  // Lines above and below in the block, whatever they begin with.
  assert.deepEqual(asked(["- Maximum values", `- ${Q}`], `- ${Q}`), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["- At most", "  - Gold: 100"], "  - Gold: 100"), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is 100", "and never otherwise"], "The balance is 100"), { refused: [`${QUOTE} ${OTHERWISE}`, `${QUOTE} ${NEGATION}`].sort() });
  assert.deepEqual(asked(["This paragraph lists maximum values only.", Q], Q), refusedFor(QUOTE, BOUND));
  // A wording that begins on one line and ends on the next, in either direction and across the quote's edge.
  const split: [string[], string][] = [
    [["Members can hold up", "to 100 points."], "to 100 points."],
    [["Members can hold at", "most 100 points."], "most 100 points."],
    [["Members hold at", "least 100 points."], "least 100 points."],
    [["Members can hold as many", "as 100 points."], "as 100 points."],
    [["The balance is 100 or", "so points."], "The balance is 100 or"],
    [["The balance is 100 and", "up."], "The balance is 100 and"],
  ];
  for (const [lines, quoted] of split) assert.deepEqual(asked(lines, quoted), refusedFor(QUOTE, BOUND), lines.join(" / "));
  // Two numbers joined over the end of a line are a range, and refused as one besides.
  for (const [lines, quoted] of [[["The reward is 50 to", "100 points."], "100 points."], [["The balance goes from 50", "to 100 points."], "to 100 points."]] as [string[], string][])
    assert.deepEqual(asked(lines, quoted), { refused: [`${QUOTE} ${BOUND}`, QUESTION_REFUSALS.twoNumbers].sort() }, lines.join(" / "));
  // The sign of an item at the beginning of a line does not part a wording that runs on from the item above.
  assert.deepEqual(asked(["- The balance is at", "- least 100"], "- least 100"), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["# The balance is up", "to 100"], "to 100"), refusedFor(QUOTE, BOUND));
  // The other lines of the block are asked about, above and below, each once.
  assert.deepEqual(asked(["Gold members.", Q, "Shown on the account page."], Q), ["whole-statement:Gold members.", "whole-statement:Shown on the account page."]);
  assert.deepEqual(asked(["Gold members.", "Since 2020.", Q], Q), ["whole-statement:Gold members.\nSince 2020."]);
});

test("the engine does not look for what governs a requirement outside the block its quote stands in: what the approver does not mark is not judged", () => {
  // Each of these would refuse if it were judged. It is not marked, so the approver has affirmed that it does not
  // say anything about the value: a person's word, signed. (That it was shown is the interpretation's part.)
  for (const above of ["# Maximum balances", "Maximum values:", "None of these holds", "What a purchase adds", "These may show:", "Otherwise:", "**Maximum balances**", "No more than:"]) {
    assert.deepEqual(asked([above, "", Q], Q), [], above);
    assert.deepEqual(asked([above, "", "For members", "", Q], Q), [], above);
  }
  assert.deepEqual(asked([Q, "", "At most, that is."], Q), []);
});

test("what the approver marks as governing is judged, wherever it stands: every wording that refuses, refuses there", () => {
  const marked = (above: string, between: string[] = []) => asked([above, "", ...between, Q], Q, undefined, [above]);
  assert.deepEqual(marked("# Maximum balances"), refusedFor(MARKED, BOUND));
  assert.deepEqual(marked("Maximum values:"), refusedFor(MARKED, BOUND));
  assert.deepEqual(marked("None of these holds"), refusedFor(MARKED, NEGATION));
  assert.deepEqual(marked("What a purchase adds"), refusedFor(MARKED, CHANGE));
  assert.deepEqual(marked("These may show:"), refusedFor(MARKED, HEDGE));
  assert.deepEqual(marked("# Default settings"), refusedFor(MARKED, HEDGE));
  assert.deepEqual(marked("Otherwise:"), refusedFor(MARKED, OTHERWISE));
  // Further up than the nearest text above, which is what the engine could not find by itself.
  assert.deepEqual(marked("No more than:", ["For members", ""]), { refused: [`${MARKED} ${BOUND}`, `${MARKED} ${NEGATION}`].sort() });
  // Below the quote as above it.
  assert.deepEqual(asked([Q, "", "Other.", "", "At most, that is."], Q, undefined, ["At most, that is."]), refusedFor(MARKED, BOUND));
  // More than one marked text: each is judged, and a refusal is given once.
  assert.deepEqual(asked(["# Upper limits", "", "Never less:", "", Q], Q, undefined, ["# Upper limits", "Never less:"]), { refused: [`${MARKED} ${BOUND}`, `${MARKED} ${NEGATION}`].sort() });
  // What is marked and words nothing of the kind raises nothing.
  assert.deepEqual(marked("# Gold members"), []);
  assert.deepEqual(marked("Gold members:"), []);
  // A marked text of several lines is read as one text: a wording that runs over its lines is found.
  assert.deepEqual(asked(["Members can hold up", "to these values:", "", Q], Q, undefined, ["Members can hold up\nto these values:"]), refusedFor(MARKED, BOUND));
});

test("what is a question is asked, singly, at its place: in the quote's block and in what is marked", () => {
  // A word that can make a number a rate, where it is not directly beside a value.
  assert.deepEqual(asked(["For each member the balance is 100."], "For each member the balance is 100."), ["not-a-rate:each"]);
  assert.deepEqual(asked(["Points by tier:", "", `- ${Q}`], `- ${Q}`, undefined, ["Points by tier:"]), ["not-a-rate:by"]);
  assert.deepEqual(asked(["# Points per tier", "", Q], Q, undefined, ["# Points per tier"]), ["not-a-rate:per"]);
  // Directly beside nothing of the quote, a marked text's rate word is always a question.
  assert.deepEqual(asked(["It goes up by", "", Q], Q, undefined, ["It goes up by"]), ["not-a-rate:by"]);
  // "if", wherever it stands.
  assert.deepEqual(asked(["If the member is gold the balance is 100."], "If the member is gold the balance is 100."), ["condition-established:If"]);
  assert.deepEqual(asked(["If the member is gold:", "", `- ${Q}`], `- ${Q}`, undefined, ["If the member is gold:"]), ["condition-established:If"]);
  // Every question at every place, in the sequence of the text, and two of one word are two.
  assert.deepEqual(
    asked(["# Points per tier", "", "If gold, by tier:", "", "Gold.", "For every member, if active, the balance is 100."], "For every member, if active, the balance is 100.", undefined, ["# Points per tier", "If gold, by tier:"]),
    ["not-a-rate:per", "condition-established:If", "not-a-rate:by", "whole-statement:Gold.", "not-a-rate:every", "condition-established:if"],
  );
});

test("what is marked as governing must be whole lines with something on them, outside the quote's block, in sequence and apart, and no more than can be shown", () => {
  const criteria = "# Gold members\n\nNotes for the reader.\n\nGold.\nThe balance is 100.\n";
  const withSpans = (spans: { start: number; end: number }[]) => BindingV2.safeParse({ ...bound(criteria, Q), governing: { spans, nothingElse: "nothing-else-governs" } });
  const of = (spans: { start: number; end: number }[]) => {
    const made = withSpans(spans);
    assert.ok(made.success);
    return questionsOf(made.data, criteria);
  };
  const heading = { start: 0, end: 14 };
  const notes = { start: 16, end: 37 };
  assert.equal(criteria.slice(heading.start, heading.end), "# Gold members");
  assert.equal(criteria.slice(notes.start, notes.end), "Notes for the reader.");
  assert.deepEqual(of([heading, notes]), { ok: true, questions: [{ code: "whole-statement", start: 39, end: 44 }] });
  // Not whole lines: begins or ends inside a line, or takes the end of its line with it.
  for (const span of [{ start: 2, end: 14 }, { start: 0, end: 6 }, { start: 0, end: 15 }, { start: 16, end: 38 }]) assert.deepEqual(of([span]), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] }, JSON.stringify(span));
  // Nothing but an empty line, or a line of spaces; beyond the text.
  assert.deepEqual(of([{ start: 15, end: 16 }]), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] });
  const spaced = "# Gold members\n\n   \n\nThe balance is 100.\n";
  assert.deepEqual(questionsOf(BindingV2.parse({ ...bound(spaced, Q), governing: { spans: [{ start: 16, end: 19 }], nothingElse: "nothing-else-governs" } }), spaced), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] });
  // Part of a paragraph: a wording that runs over its lines would not be read whole. All of it, or none.
  const para = "All values below are at\nmost what is shown here:\n\nThe balance is 100.\n";
  assert.deepEqual(questionsOf(bound(para, Q, undefined, [], ["most what is shown here:"]), para), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] });
  assert.deepEqual(questionsOf(bound(para, Q, undefined, [], ["All values below are at"]), para), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] });
  assert.deepEqual(questionsOf(bound(para, Q, undefined, [], ["All values below are at\nmost what is shown here:"]), para), { ok: false, refusals: [`${MARKED} ${BOUND}`] });
  // Two blocks marked as one, with the empty line between them, are whole lines between empty lines: judged as one text.
  assert.deepEqual(of([{ start: 0, end: 37 }]), { ok: true, questions: [{ code: "whole-statement", start: 39, end: 44 }] });
  assert.deepEqual(of([{ start: 0, end: criteria.length + 5 }]), { ok: false, refusals: [QUESTION_REFUSALS.governingNotLines] });
  // In the block the quote stands in, which is judged already; or running into it.
  assert.deepEqual(of([{ start: 39, end: 44 }]), { ok: false, refusals: [QUESTION_REFUSALS.governingInBlock] });
  assert.deepEqual(of([{ start: 16, end: 44 }]), { ok: false, refusals: [QUESTION_REFUSALS.governingInBlock] });
  // Out of sequence, twice, or running into one another: a rule of the binding's shape, whatever the text.
  for (const spans of [[notes, heading], [heading, heading], [{ start: 0, end: 37 }, notes]]) {
    const made = withSpans(spans);
    assert.ok(made.success);
    assert.deepEqual(bindingV2Problems(made.data), ["the texts marked as governing are not in their sequence, or run into one another"]);
  }
  const backwards = withSpans([{ start: 14, end: 0 }]);
  assert.ok(backwards.success);
  assert.deepEqual(bindingV2Problems(backwards.data), ["a text marked as governing has a place that ends before it starts"]);
  // More of them than an approver may mark, or without the approver's word that nothing else governs: not a binding at all.
  assert.equal(withSpans(Array.from({ length: 11 }, (_unused, index) => ({ start: index, end: index + 1 }))).success, false);
  assert.equal(BindingV2.safeParse({ ...bound(criteria, Q), governing: { spans: [] } }).success, false);
  assert.equal(BindingV2.safeParse({ ...bound(criteria, Q), governing: { spans: [], nothingElse: "yes" } }).success, false);
  assert.equal(BindingV2.safeParse((({ governing: _governing, ...rest }) => rest)(bound(criteria, Q))).success, false);
  // More than can be shown.
  const long = `${"Gold members of long standing. ".repeat(25).trim()}\n\n${Q}\n`;
  assert.deepEqual(questionsOf(bound(long, Q, undefined, [], [long.split("\n")[0]!]), long), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
});

test("a line is plain text only if it reads the same written and drawn", () => {
  for (const line of ["", "The balance is 100.", "After a customer's first paid order of $24.99 the loyalty balance is 124 points.", "# Points", "###### Points", "- Gold: 100", "* Gold: 100", "+ Gold: 100", "   - Gold: 100", 'He said "100" (first order); 50% of it!', "It costs \u00a35 or \u20ac6?", "A - B", "-Gold", "-100", "well-known", "a.b", "## 2. Scope", "# 1) Scope"])
    assert.equal(plainLine(line), true, JSON.stringify(line));
  const notPlain = [
    // Marks of emphasis and of code, a backslash, the brackets of a link or an image, a table, a quotation, markup.
    "It is *100* now.", "It is **100** now.", "It is _100_ now.", "snake_case", "It is `100` now.", "It is 100\\% now.", "100\\-200", "ends with a backslash\\", "[100](http://x.test)", "![x](y)", "| Gold | 100 |", "Gold | 100", "> The balance is 100.", "It is ~~50~~ 100.", "<b>100</b>", "a < 100", "a > 100", "{100}", "100^2", "@user", "a & b",
    // Something that stands for another character.
    "It is &ge; 100.", "It is &#8805; 100.",
    // A sign of a heading or an item elsewhere than at the beginning, or a seventh "#", or no space after it.
    "Points # one", "####### Points", "#Points", "- - Gold *",
    // Drawn as something else than written: a line under a heading or a rule, a numbered item, a line set in.
    "===", "---", "- - -", "  ---  ", "=", "-", "1. The balance is 100.", "12) The balance is 100.", "1.", "    The balance is 100.",
    // An item with nothing in it, an item within an item, a numbered item after an item's sign.
    "+", "- ", "* ", "#", "## ", "- + x", "+ +", "- - 100", "- 7. The balance is 100", "* 1) one",
    // Two hyphens or two full stops together, a word broken at the end of its line, and the signs that spell other things.
    "100--200", "100 -- 200", "100---200", "100...200", "100..200", "100 .. 200", "and so on..", "The mini-", "x = 100", "a+b", "100 +- 5", "100 + 5", "100 +", "+100", "balance != 100", "balance =/= 100", "and/or", "100 / 200", "1/2", "http://x.test",
    // Outside the plain characters: other letters, other signs, other spaces, and what is not seen.
    "Le solde est \u00e9gal \u00e0 100.", "na\u0131ve", "The balance is 100\u00a0points.", "a\tb", "\u2022 Gold: 100", "100\u2013200", "100 \u2014 200", "\u2264 100", "\u2265 100", "\u00a5100", "customer\u2019s", "\u201c100\u201d", "The bal\ufe0fance", "The bal\ufe0eance", "The bal\u200bance", "The bal\u00adance", "\ufeffThe balance", "cafe\u0301", "100 \ud83d\ude00", "x\ry",
  ];
  for (const line of notPlain) assert.equal(plainLine(line), false, JSON.stringify(line));
});

test("a text that is not plain is not judged at all: in the quote, in a line of its block, in what is marked", () => {
  for (const line of ["The balance is **100**.", "The balance is `100`.", "The balance is 100\\%.", "The balance is [100](http://x.test).", "The balance is &ge; 100.", "Le solde est \u00e9gal \u00e0 100.", "The bal\ufe0fance is 100.", "| Gold | 100 |", "1. The balance is 100.", "The balance is 100\u00a0points."])
    assert.deepEqual(asked([line], line), NOT_PLAIN, JSON.stringify(line));
  // A line of the block that is not the quote.
  assert.deepEqual(asked(["*Members*", Q], Q), NOT_PLAIN);
  assert.deepEqual(asked([Q, "| a | b |"], Q), NOT_PLAIN);
  // A line under the quote that makes a heading of it, written on one line or on two.
  assert.deepEqual(asked([Q, "==="], Q), NOT_PLAIN);
  assert.deepEqual(asked(["Members hold at", "least 100 points.", "---"], "least 100 points."), NOT_PLAIN);
  // What is marked as governing: a heading written on two lines with its line under it, markup, other letters.
  assert.deepEqual(asked(["Upper", "limits", "===", "", Q], Q, undefined, ["Upper\nlimits\n==="]), NOT_PLAIN);
  assert.deepEqual(asked(["**Maximum balances**", "", Q], Q, undefined, ["**Maximum balances**"]), NOT_PLAIN);
  assert.deepEqual(asked(["Soldes \u00e0 100", "", Q], Q, undefined, ["Soldes \u00e0 100"]), NOT_PLAIN);
  // Not being plain is said once, and nothing else is said of a text that is not judged.
  assert.deepEqual(asked(["The balance is at least **100**."], "The balance is at least **100**."), NOT_PLAIN);
  // What is neither in the block nor marked may be anything: it is not judged.
  assert.deepEqual(asked(["**Notes** for the reader, &c.", "", Q, "", "| a | b |"], Q), []);
});

test("a word that makes a number a rate or an addition refuses where it stands directly beside a value taken from the quote", () => {
  const beside = ["The balance goes to another 100.", "The balance is extra $100.", "The balance is 100 plus the bonus.", "The balance is plus  100.", 'It goes up by "100".', "It goes up by \u00a3100."];
  // (A hyphen directly before the number is the number's sign, as the engine reads numbers: the value is then not that number.)
  assert.deepEqual(asked(["It goes up by -100."], "It goes up by -100."), { refused: [QUESTION_REFUSALS.valueNotNumber] });
  for (const line of beside) assert.deepEqual(asked([line], line), refusedFor(QUOTE, BESIDE), line);
  // On the line above or below in its block, as on its own line.
  assert.deepEqual(asked(["The balance goes up by", "100 points."], "100 points."), refusedFor(QUOTE, BESIDE));
  assert.deepEqual(asked(["The balance is 100", "plus the bonus."], "The balance is 100"), refusedFor(QUOTE, BESIDE));
  // Beside a value that a step sees, taken from the quote, as beside the final one.
  assert.deepEqual(asked(["After an additional 3 purchases the balance is 100."], "After an additional 3 purchases the balance is 100.", "3"), refusedFor(QUOTE, BESIDE));
  // The same word beside a number that no value is taken from, or with a word between, is a question.
  assert.deepEqual(asked(["After an additional 3 purchases the balance is 100."], "After an additional 3 purchases the balance is 100."), ["not-a-rate:additional"]);
  assert.deepEqual(asked(["By then the balance is 100."], "By then the balance is 100."), ["not-a-rate:By"]);
  assert.deepEqual(asked(["The balance, 100, counts every purchase."], "The balance, 100, counts every purchase."), ["not-a-rate:every"]);
  // "per" and "each" directly before a value are a question; so is a currency code between.
  assert.deepEqual(asked(["The balance is per 100."], "The balance is per 100."), ["not-a-rate:per"]);
  assert.deepEqual(asked(["It goes up by USD 100."], "It goes up by USD 100."), ["not-a-rate:by"]);
});

test("a value must be one whole number of the quote, as the engine reads numbers", () => {
  const criteria = "The balance is 100.\n";
  const binding = bound(criteria, Q);
  assert.deepEqual(questionsOf(binding, criteria), { ok: true, questions: [] });
  for (const change of [{ start: binding.expected.start + 1 }, { start: binding.expected.start - 1 }, { end: binding.expected.end + 1 }]) {
    const other = BindingV2.parse({ ...binding, expected: { ...binding.expected, ...change } });
    assert.deepEqual(questionsOf(other, criteria), { ok: false, refusals: [QUESTION_REFUSALS.valueNotNumber] });
  }
});

test("a value is plainly its number only between words: a digit, a bracket, a hyphen or a word that multiplies it beside it in its block refuses", () => {
  const not = { refused: [QUESTION_REFUSALS.besideValue] };
  const refusedBeside = (lines: string[], quoted = lines.join("\n")) => {
    const result = asked(lines, quoted);
    assert.ok(!Array.isArray(result) && result.refused.includes(QUESTION_REFUSALS.besideValue), `${JSON.stringify(lines)}: ${JSON.stringify(result)}`);
  };
  for (const line of ["The balance is 100 000 points.", "The balance is 1 100 points.", "The balance is 100 thousand.", "The balance is 100 million points.", "The balance is 100 dozen.", "The balance is 100 thousands.", "The balance is (100).", "The balance is - 100."]) assert.deepEqual(asked([line], line), not, line);
  assert.deepEqual(asked(["It goes up by (100)."], "It goes up by (100)."), { refused: [QUESTION_REFUSALS.besideValue, `${QUOTE} ${BESIDE}`].sort() });
  // A value a step sees, taken from the quote, is held to the same.
  assert.deepEqual(asked(["After 3 000 purchases the balance is 100."], "After 3 000 purchases the balance is 100.", "3"), not);
  // Over the end of a line as on one line, whether the next line is of the quote or only of its block; over two
  // spaces; over the sign of an item or a heading.
  refusedBeside(["The balance is 100", "000 points."]);
  refusedBeside(["The balance is 100", "000 points."], "The balance is 100");
  refusedBeside(["The balance is 100", "thousand points."]);
  refusedBeside(["The balance is 100", "# thousand"], "The balance is 100");
  refusedBeside(["The balance is -", "100 points."]);
  refusedBeside(["The balance is 1", "100 points."], "100 points.");
  refusedBeside(["The balance is (", "100", ") points."]);
  refusedBeside(["The balance is 100  000 points."]);
  const crlf = "The balance is 100 \r\n000 points.\r\n";
  const crlfResult = questionsOf(bound(crlf, "The balance is 100 \r\n000 points."), crlf);
  assert.ok(!crlfResult.ok && crlfResult.refusals.includes(QUESTION_REFUSALS.besideValue));
  // With a sign of money, a space, a stop or a quotation mark between the value and what stands beside it.
  for (const line of ["It is - $100.", "It is ( 100 ).", "It is ( $100 ).", "It is ($100).", "It is 100 -.", "It is 100, 000.", "It is 100 ,000.", "It is 100'000.", "It is 100 (000).", "It is 100 (thousand).", "It is 100. 5 of them.", 'It is "100" 000.', "It is 100 (after the first one)."]) refusedBeside([line]);
  // What is plainly the number stands: a sign of money, a unit, a stop, quotation marks, a word in brackets further on.
  for (const line of ["The balance is $100.", "The balance is 100 points.", "The balance is 100, as shown.", "The balance is 100 kilos.", "The track is 100 m long.", 'The balance is "100".', "The balance is 100; it is shown (as a number).", "The balance is \u00a3100!"]) assert.deepEqual(asked([line], line), [], line);
  // A sign of money after the value as before it; a sign of a share anywhere beside it refuses.
  for (const line of ["The balance is 100 \u20ac.", "The balance is 100$."]) assert.deepEqual(asked([line], line), [], line);
  for (const line of ["The balance is 100.% of it.", "The balance is 100 .% of it.", 'The badge shows "100" % of the goal.']) refusedBeside([line]);
});

test("a list is a block of its own: a block that holds an item and a line that is not one is not plain", () => {
  // Written, the sign of an item under a line that is not one reads as a minus, a plus or a times after it;
  // drawn, it is the mark of an item. Whatever the item begins with, and whatever stands between.
  for (const [lines, quoted] of [
    [["The adjustment shown is", "- 100 units."], "The adjustment shown is\n- 100 units."],
    [["The adjustment shown is", "- 100 units."], "- 100 units."],
    [["The total shown is 50 units", "+ 100 bonus units."], "The total shown is 50 units\n+ 100 bonus units."],
    [["The balance is 100", "- twenty units."], "The balance is 100"],
    [["The balance is 100", "* two for gold members."], "The balance is 100"],
    [["The balance is 100 units", "+ twenty units."], "The balance is 100 units"],
    [["# Total 100", "- twenty"], "# Total 100"],
    [["The adjustment shown is", "- net", "- 100 units."], "- 100 units."],
    [["The tiers are:", "- low tier", "- 100 units"], "- 100 units"],
    [["The adjustment shown is", "- , 100 units."], "- , 100 units."],
    [["Rules for members:", `- ${Q}`], `- ${Q}`],
    [["Rules for members", `- ${Q}`], `- ${Q}`],
    [["## Rules", `- ${Q}`], `- ${Q}`],
    [[`- ${Q}`, "as shown on the page"], `- ${Q}`],
    [["Balance:", "- 100"], "- 100"],
  ] as [string[], string][])
    assert.deepEqual(asked(lines, quoted), NOT_PLAIN, lines.join(" / "));
  // In what is marked as governing, too.
  assert.deepEqual(asked(["Reduced by", "- twenty units", "", Q], Q, undefined, ["Reduced by\n- twenty units"]), NOT_PLAIN);
  // What introduces a list and the list are two blocks, with a line with nothing on it between them; and a block
  // that is nothing but items is a list, whatever its items begin with.
  assert.deepEqual(asked(["Rules for members:", "", `- ${Q}`], `- ${Q}`), []);
  assert.deepEqual(asked(["Rules for members:", "", "- Other.", `- ${Q}`], `- ${Q}`), ["whole-statement:- Other."]);
  assert.deepEqual(asked(["- 50 units", "- 100 units"], "- 100 units"), ["whole-statement:- 50 units"]);
  assert.deepEqual(asked(["- 100 units"], "- 100 units"), []);
  assert.deepEqual(asked(["* Gold", "+ 100 units", "- Silver"], "+ 100 units"), ["whole-statement:* Gold", "whole-statement:- Silver"]);
});

test("a hyphen that touches a digit is not plain, but for the sign of a number at the beginning of the text or after a space", () => {
  for (const line of ["50-100", "100-", "2-item cart", "a 3-day balance", "USD 100-USD 200", "100-EUR 200", "100 EUR-200 EUR", "50-unit", "5-to-7", "(-5)", "x-5", "$-5", "2026-11-29"]) assert.equal(plainLine(line), false, line);
  for (const line of ["-100", "is -100", "from -5 to 5", "well-known", "A - B", "100 - 200", "- 100"]) assert.equal(plainLine(line), true, line);
  // A binding whose text holds one is refused as not plain, whichever number its value is.
  for (const line of ["The fee is $100-$200.", "The fee is \u00a3100-\u00a3200.", "It is USD 100-USD 200.", "It is 100-EUR 200.", "A 2-item cart shows a total of 100.", "In a 2-item cart the 3-day balance is 100."]) assert.deepEqual(asked([line], line), NOT_PLAIN, line);
  const other = "It is 100 EUR-200 EUR, and 100 is shown.\n";
  assert.deepEqual(questionsOf(bound(other, other.trim()), other), { ok: false, refusals: [QUESTION_REFUSALS.notPlain] });
});

test("a criteria text that holds markup, a comment or front matter is refused, wherever in it they stand and wherever the requirement stands", () => {
  const refused = { refused: [QUESTION_REFUSALS.markupBlocks] };
  assert.deepEqual(asked(["<del>", "", Q, "", "</del>", "", "The balance is 250."], Q), refused);
  assert.deepEqual(asked(["<!-- superseded", "", "Old rules", "", Q, "", "-->", "", "The balance is 250."], Q), refused);
  assert.deepEqual(asked(["<details>", "<summary>Old</summary>", "", Q, "", "</details>"], Q), refused);
  assert.deepEqual(asked(["---", "max: 1", "---", "", Q], Q), refused);
  assert.deepEqual(asked(["+++", "max = 1", "+++", "", Q], Q), refused);
  // Below the requirement as above it, set in, and whatever the markup is.
  assert.deepEqual(asked([Q, "", "   <aside>note</aside>"], Q), refused);
  assert.deepEqual(asked([Q, "", "<br>"], Q), refused);
  // Not at the beginning of a line: opened inside an item or a quotation, it runs on over what follows.
  assert.deepEqual(asked(["- <!--", "", "  The balance is 100.", "", "  -->"], "  The balance is 100."), refused);
  for (const opener of ["1. <!--", "- <details>", "- <del>", "- <pre>", "- <script>", "- <style>", "- <?", "> <!--", " > <!--"]) assert.deepEqual(asked([opener, "", Q], Q), refused, opener);
  // In the middle of a line and never closed: a browser carries it into the paragraphs below.
  for (const line of ["Old rules, withdrawn: <s>", 'Note <font color="white">', "Note <style>", "Note <title>", "Note <textarea>", "see </div>", "a <!DOCTYPE x>"]) assert.deepEqual(asked([line, "", Q], Q), refused, line);
  // Front matter after empty lines, or with a word on its first line.
  assert.deepEqual(asked(["", "", "---", "max: 1", "---", "", Q], Q), refused);
  assert.deepEqual(asked(["---yaml", "max: 1", "---", "", Q], Q), refused);
  // Set in by any amount, by spaces or a tab; and the opener of the third kind.
  for (const opener of ["   ---", "    ---", "\t---", "        +++", "{", '  { "a": 1,']) assert.deepEqual(asked([opener, "note: Old", "", Q, "", "---"], Q), refused, JSON.stringify(opener));
  // What can hide either from this engine and not from another reader: a mark at the very beginning that is not
  // seen, and a line that ends in a carriage return alone.
  const marked = "\ufeff<!--\n\nfiller\n\nThe balance is 100.\n";
  assert.deepEqual(questionsOf(bound(marked, Q), marked), { ok: false, refusals: [QUESTION_REFUSALS.markupBlocks] });
  const plainMarked = "\ufeffNotes.\n\nThe balance is 100.\n";
  assert.deepEqual(questionsOf(bound(plainMarked, Q), plainMarked), { ok: false, refusals: [QUESTION_REFUSALS.markupBlocks] });
  for (const text of ["intro\r<!--\n\nfiller\n\nThe balance is 100.\n\n-->\n", "intro\rmore\n\nfiller\n\nThe balance is 100.\n", "---\rnote: 1\n\nfiller\n\nThe balance is 100.\n"])
    assert.deepEqual(questionsOf(bound(text, Q), text), { ok: false, refusals: [QUESTION_REFUSALS.markupBlocks] }, JSON.stringify(text));
  // A sign of less-than that begins nothing (a space or a digit after it) is text of a line that is not judged.
  // A line of hyphens that is not the first line with anything on it is a rule. Line ends of two characters are line ends.
  assert.deepEqual(asked(["Notes: a < b and 3 <5 in what follows.", "", Q], Q), []);
  assert.deepEqual(asked(["Notes.", "", "---", "", Q], Q), []);
  const crlf = "Notes.\r\n\r\nThe balance is 100.\r\n";
  assert.deepEqual(questionsOf(bound(crlf, Q), crlf), { ok: true, questions: [] });
  assert.equal(holdsMarkupBlocks("---\na: 1\n---\n"), true);
  assert.equal(holdsMarkupBlocks("Text.\n\n    <set in by four>\n"), true);
  assert.equal(holdsMarkupBlocks("Text.\r\n<div>\r\n"), true);
  assert.equal(holdsMarkupBlocks("Text < more.\n"), false);
  assert.equal(holdsMarkupBlocks(""), false);
});

test("two numbers joined as a range or a choice are refused, in the spellings plain text leaves", () => {
  const joined = [
    "The fee is $100 - $200.", "The fee is $100 to $200.", "The fee is 100 to $200.", "The fee is $100 or $200.", "The fee is 100 (or 200).", "The fee is 100 - (200).",
    "It is 100 units to 200 units.", "It is 100 units or 200 units.", "It is 100 units - 200 units.", "It is 100 EUR to 200 EUR.",
    // Words on either side of what joins them, and the stops of a clause.
    "It is 100 to USD 200.", "It is 100 or EUR 200.", "It is USD 100 - USD 200.", "It is GBP 100 to GBP 200.", "It is 100 or maybe 200.", "It is 100 to maybe 200.", "It is 100 big gold units to 200.", "It is 100, or 200.", "It is 100 units, or 200.", "It is 100 or, 200.", "It is 100, to 200.", "It is 100 to: 200.",
    // A word joined by hyphens, or ending in a full stop; and over the end of a sentence.
    "It is 100 loyalty-units to 200 loyalty-units.", "It is 100 gold-tier units or 200.", "It is 100 or gold-tier 200.", "It is 100 pts. to 200 pts.", "It is 100 pts. or 200 pts.", "It is 100. Or 200.", "It is 100! Or 200.",
  ];
  for (const line of joined) {
    const result = asked([line], line);
    assert.ok(!Array.isArray(result) && result.refused.includes(QUESTION_REFUSALS.twoNumbers), `${line}: ${JSON.stringify(result)}`);
  }
  // Over the end of a line; and in what is marked as governing.
  const over = asked(["The fee is 100 units or", "200 units."], "The fee is 100 units or");
  assert.ok(!Array.isArray(over) && over.refused.includes(QUESTION_REFUSALS.twoNumbers));
  const marked = asked(["Fees of 50 to 100:", "", Q], Q, undefined, ["Fees of 50 to 100:"]);
  assert.ok(!Array.isArray(marked) && marked.refused.includes(QUESTION_REFUSALS.twoNumbers));
  // Two numbers that are not joined so are two numbers; a hyphen inside a word joins nothing; and the signs of
  // the items of a list are not hyphens between its numbers.
  assert.deepEqual(asked(["After 3 purchases the balance is 100."], "After 3 purchases the balance is 100."), []);
  assert.deepEqual(asked(["On visit 7 the total for the member is 100."], "On visit 7 the total for the member is 100."), []);
  assert.deepEqual(asked(["After 3 well-known steps the balance is 100."], "After 3 well-known steps the balance is 100."), []);
  assert.deepEqual(asked(["- 50 units", "- 100 units"], "- 100 units"), ["whole-statement:- 50 units"]);
});

test("a quote that is not whole lines, or more text than can be shown, is refused before anything is judged", () => {
  const criteria = "Gold: the balance is 100.\n";
  assert.deepEqual(questionsOf(bound(criteria, "the balance is 100."), criteria), { ok: false, refusals: [QUESTION_REFUSALS.notWholeLines] });
  const long = `${"x".repeat(601)} 100\n`;
  assert.deepEqual(questionsOf(bound(long, long.trim()), long), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
  const tall = `${Array.from({ length: 40 }, () => "Gold members of long standing, as listed in the register.").join("\n")}\n${Q}\n`;
  assert.deepEqual(questionsOf(bound(tall, Q), tall), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
});

test("the confirmations a binding carries must be exactly the engine's own questions: the same codes at the same places, no more and no fewer", () => {
  const criteria = "# Points per tier\n\nIf gold, by tier:\n\nGold.\nFor every member, if active, the balance is 100.\n";
  const quoted = "For every member, if active, the balance is 100.";
  const governing = ["# Points per tier", "If gold, by tier:"];
  const own = questionsOf(bound(criteria, quoted, undefined, [], governing), criteria);
  assert.ok(own.ok);
  assert.equal(own.questions.length, 6);
  const withList = (confirmations: unknown[]) => confirmationProblems(bound(criteria, quoted, undefined, confirmations, governing), criteria);
  assert.deepEqual(withList(own.questions), []);
  // None, one too few (each in turn), one too many, another code at a place, a place one off.
  assert.deepEqual(withList([]), [QUESTION_REFUSALS.missing]);
  for (let at = 0; at < own.questions.length; at++) assert.deepEqual(withList(own.questions.filter((_question, index) => index !== at)), [QUESTION_REFUSALS.missing], String(at));
  assert.deepEqual(withList([{ code: "whole-statement", start: 0, end: 5 }, ...own.questions]), [QUESTION_REFUSALS.unasked]);
  const other = own.questions.map((question, index) => (index === 0 ? { ...question, code: "condition-established" } : question)).sort((a, b) => a.start - b.start || a.end - b.end || (a.code < b.code ? -1 : 1));
  assert.deepEqual(withList(other), [QUESTION_REFUSALS.missing, QUESTION_REFUSALS.unasked]);
  const moved = own.questions.map((question, index) => (index === 0 ? { ...question, end: question.end + 1 } : question));
  assert.deepEqual(withList(moved), [QUESTION_REFUSALS.missing, QUESTION_REFUSALS.unasked]);
  // Confirming one "if" does not confirm the other.
  const ifs = own.questions.filter((question) => question.code === "condition-established");
  assert.equal(ifs.length, 2);
  assert.deepEqual(withList(own.questions.filter((question) => question !== ifs[1])), [QUESTION_REFUSALS.missing]);
  // The questions of what is marked are asked only while it is marked: unmarked, the same confirmations are too many.
  assert.deepEqual(confirmationProblems(bound(criteria, quoted, undefined, own.questions, []), criteria), [QUESTION_REFUSALS.unasked]);
  // A blanket of every code on a text that raises no question is refused; a code that is no longer one is not a binding.
  const plain = `${Q}\n`;
  const blanket = ["condition-established", "not-a-rate", "whole-statement"].map((code) => ({ code, start: 0, end: 3 }));
  assert.deepEqual(confirmationProblems(bound(plain, Q, undefined, blanket), plain), [QUESTION_REFUSALS.unasked]);
  assert.throws(() => bound(plain, Q, undefined, [{ code: "heading-not-about-value", start: 0, end: 3 }]));
  // No confirmation makes what is refused stand.
  const atLeast = "The balance is at least 100.\n";
  assert.deepEqual(confirmationProblems(bound(atLeast, atLeast.trim(), undefined, [{ code: "not-a-rate", start: 15, end: 23 }]), atLeast), [`${QUOTE} ${BOUND}`]);
});

test("a version 2 binding stands when its statement is checked only with exactly those confirmations, and its text says what was marked and affirmed", () => {
  const criteria = "# Points per tier\n\nIf the member is gold the balance is 100.\n";
  const quoted = "If the member is gold the balance is 100.";
  const withHash = (confirmations: unknown[], governing: string[] = ["# Points per tier"]) => {
    const binding = bound(criteria, quoted, undefined, confirmations, governing);
    const rendered = interpretationOf(binding, criteria);
    assert.ok(rendered.ok);
    return BindingV2.parse({ ...binding, interpretationSha256: rendered.sha256 });
  };
  const own = questionsOf(bound(criteria, quoted, undefined, [], ["# Points per tier"]), criteria);
  assert.ok(own.ok);
  assert.deepEqual(own.questions.map((question) => question.code), ["not-a-rate", "condition-established"]);
  assert.deepEqual(FORMAT_2.problems(withHash(own.questions), criteria), []);
  assert.deepEqual(FORMAT_2.problems(withHash([]), criteria), [QUESTION_REFUSALS.missing]);
  assert.deepEqual(FORMAT_2.problems(withHash([own.questions[0]]), criteria), [QUESTION_REFUSALS.missing]);
  assert.deepEqual(FORMAT_2.problems(withHash([...own.questions, { code: "whole-statement", start: 19, end: 60 }]), criteria), [QUESTION_REFUSALS.unasked]);
  // With the heading not marked, only the quote's own question is asked, and the binding stands with that one.
  assert.deepEqual(FORMAT_2.problems(withHash([own.questions[1]], []), criteria), []);
  // What was marked, what was affirmed of the rest, and the questions asked are in the text that was signed.
  const text = interpretationOf(withHash(own.questions), criteria);
  assert.ok(text.ok);
  assert.ok(text.text.includes("WHAT GOVERNS THIS REQUIREMENT") && text.text.includes("Marked text 1 of 1, characters 0 to 17 of the criteria text:\n> # Points per tier\n") && text.text.includes("(nothing-else-governs)\nNothing else in the criteria text says anything about what 100 must be"));
  assert.ok(text.text.includes("Question 1 of 2 (not-a-rate):") && text.text.includes("\n> per\n") && text.text.includes("Question 2 of 2 (condition-established):") && text.text.includes("\n> If\n"));
  const unmarked = interpretationOf(withHash([own.questions[1]], []), criteria);
  assert.ok(unmarked.ok && unmarked.text.includes("besides the lines the quoted text stands among:\n(none)\n(nothing-else-governs)\n"));
  // Marking another text, or none, is another text signed and another binding.
  assert.notEqual(text.ok && text.sha256, unmarked.ok && unmarked.sha256);
});
