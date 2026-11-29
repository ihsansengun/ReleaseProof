// Binding format version 2, stage 3 (second part): the questions the engine itself raises about the text a binding
// rests on, and that the confirmations a binding carries are exactly those. Design: docs/design/BINDING-FORMAT-V2.md,
// "Confirmations". Used by no run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BindingV2, confirmationProblems, FORMAT_2, interpretationOf, QUESTION_REFUSALS, questionsOf } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";

type Raw = Record<string, unknown>;
const READING = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" };
/**
 * A binding for `quoted`, which stands in `criteria`; its value is the first "100" of the quote, and `seen`, if
 * given, is another number of the quote that a step sees.
 */
function bound(criteria: string, quoted: string, seen?: string, confirmations: unknown[] = []): BindingV2 {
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
    confirmations,
    safeguardVersion: 1,
    drawing: { within: 2 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  };
  return BindingV2.parse(binding);
}
/** What is asked of a text, as "code:the marked text", or the refusals. */
function asked(lines: string[], quoted: string, seen?: string): string[] | { refused: string[] } {
  const criteria = `${lines.join("\n")}\n`;
  const result = questionsOf(bound(criteria, quoted, seen), criteria);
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
const ABOVE = "the nearest text above the block its quote stands in";
const HEADING = "a heading above its quote";

test("a text that words an equality and nothing else raises no question", () => {
  assert.deepEqual(asked(["# Points", "", Q, "", "Other."], Q), []);
  assert.deepEqual(asked(["# Points", "", "Members", "", "- The balance is 100."], "- The balance is 100."), []);
});

test("every cell of the table that refuses, refuses: in the quote, in the nearest text above its block, in a heading", () => {
  // In the quote.
  assert.deepEqual(asked(["The balance is at least 100."], "The balance is at least 100."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is about 100."], "The balance is about 100."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is 100+."], "The balance is 100+."), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is not 100."], "The balance is not 100."), refusedFor(QUOTE, NEGATION));
  assert.deepEqual(asked(["The balance is minus 100."], "The balance is minus 100."), refusedFor(QUOTE, NEGATION));
  assert.deepEqual(asked(["The balance doubles to make 100."], "The balance doubles to make 100."), refusedFor(QUOTE, CHANGE));
  assert.deepEqual(asked(["The balance is 100, which is 5% of it."], "The balance is 100, which is 5% of it."), refusedFor(QUOTE, CHANGE));
  assert.deepEqual(asked(["The balance usually is 100."], "The balance usually is 100."), refusedFor(QUOTE, HEDGE));
  assert.deepEqual(asked(["Otherwise the balance is 100."], "Otherwise the balance is 100."), refusedFor(QUOTE, OTHERWISE));
  // In the nearest text above its block, whatever that text is and whatever the quote is.
  for (const quoted of [Q, `- ${Q}`, `\u2022 ${Q}`, `a) ${Q}`, "| Gold | 100 |", "Gold | 100"]) {
    assert.deepEqual(asked(["Maximum values:", "", quoted], quoted), refusedFor(ABOVE, BOUND), quoted);
    assert.deepEqual(asked(["None of these holds", "", quoted], quoted), refusedFor(ABOVE, NEGATION), quoted);
    assert.deepEqual(asked(["What a purchase adds", "", quoted], quoted), refusedFor(ABOVE, CHANGE), quoted);
    assert.deepEqual(asked(["These may show:", "", quoted], quoted), refusedFor(ABOVE, HEDGE), quoted);
    assert.deepEqual(asked(["Otherwise:", "", quoted], quoted), refusedFor(ABOVE, OTHERWISE), quoted);
  }
  assert.deepEqual(asked(["**Maximum balances**", "", "Gold: 100"], "Gold: 100"), refusedFor(ABOVE, BOUND));
  assert.deepEqual(asked(["| Tier | Maximum |", "| --- | --- |", "", "| Gold | 100 |"], "| Gold | 100 |"), refusedFor(ABOVE, BOUND));
  // In a heading: a bound and a negation refuse there too.
  assert.deepEqual(asked(["# Maximum balances", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["# What is not shown", "", Q], Q), refusedFor(HEADING, NEGATION));
  // A heading further up that the approver is shown counts, and so does a line the runner alone takes for the heading.
  assert.deepEqual(asked(["# Upper limits", "", "## Gold", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["# Gold", "", "#maximum", "", "x", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["Upper limits", "===", "", Q], Q), refusedFor(HEADING, BOUND));
  // A refusal anywhere wins over every question, and each is given once.
  assert.deepEqual(asked(["# Default points per tier", "", "If gold, at least:", "", "- The balance is 100 or more, never less."], "- The balance is 100 or more, never less."), { refused: [`${QUOTE} ${BOUND}`, `${QUOTE} ${NEGATION}`, `${ABOVE} ${BOUND}`] });
});

test("the block a quote stands in is read as one text and judged as the quote is; no guess is made at sentences, items or what introduces what", () => {
  // Lines above and below in the block, whatever they begin with.
  assert.deepEqual(asked(["Maximum values:", `- ${Q}`], `- ${Q}`), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["- At most", "  - Gold: 100"], "  - Gold: 100"), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["| Tier | Maximum |", "| --- | --- |", "| Gold | 100 |"], "| Gold | 100 |"), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is 100", "#or more"], "The balance is 100"), refusedFor(QUOTE, BOUND));
  assert.deepEqual(asked(["The balance is 100", "- never otherwise"], "The balance is 100"), { refused: [`${QUOTE} ${OTHERWISE}`, `${QUOTE} ${NEGATION}`].sort() });
  assert.deepEqual(asked(["This paragraph lists maximum values only.", Q], Q), refusedFor(QUOTE, BOUND));
  // A wording that begins on one line and ends on the next, in either direction and across the quote's edge.
  const split: [string[], string][] = [
    [["Members can hold up", "to 100 points."], "to 100 points."],
    [["Members can hold at", "most 100 points."], "most 100 points."],
    [["Members hold at", "least 100 points."], "least 100 points."],
    [["The reward is 50 to", "100 points."], "100 points."],
    [["The balance goes from 50", "to 100 points."], "to 100 points."],
    [["Members can hold as many", "as 100 points."], "as 100 points."],
    [["The balance is 100 or", "so points."], "The balance is 100 or"],
    [["The balance is 100 and", "up."], "The balance is 100 and"],
    [["The balance is 100 -", "200 points."], "The balance is 100 -"],
  ];
  for (const [lines, quoted] of split) assert.deepEqual(asked(lines, quoted), refusedFor(QUOTE, BOUND), lines.join(" / "));
  // Where a mark of a list stands between the two halves, the words do not run on; the approver is asked about the line.
  assert.deepEqual(asked(["Members can hold up", "- to 100 points."], "- to 100 points."), ["whole-statement:Members can hold up"]);
  assert.deepEqual(asked(["The balance is anything", "but 100 points."], "but 100 points."), refusedFor(QUOTE, NEGATION));
  assert.deepEqual(asked(["The discount is 100", "% of it."], "The discount is 100"), refusedFor(QUOTE, CHANGE));
  // Where the block holds more than the quote, the approver is asked whether the quote is the whole statement,
  // with the other lines marked: those above as one, those below as one.
  const lines = ["When a member has bought", "three things, the balance", "is 100 and", "stays so for good.", "", "Later."];
  assert.deepEqual(asked(lines, "three things, the balance\nis 100 and"), ["whole-statement:When a member has bought", "whole-statement:stays so for good."]);
  assert.deepEqual(asked(lines, "is 100 and"), ["whole-statement:When a member has bought\nthree things, the balance", "whole-statement:stays so for good."]);
  assert.deepEqual(asked(["Members:", "- The balance is 100.", "- Other."], "- The balance is 100."), ["whole-statement:Members:", "whole-statement:- Other."]);
  assert.deepEqual(asked(["If the member is gold,", "the balance is 100."], "the balance is 100."), ["condition-established:If", "whole-statement:If the member is gold,"]);
  // A line with nothing on it ends the block; a line of other blanks does not.
  assert.deepEqual(asked(["At most.", " \t", Q], Q), refusedFor(ABOVE, BOUND));
  // The nearest text above is one block: what stands further up is not looked at (and not shown).
  assert.deepEqual(asked(["No more than:", "", "For members", "", "- Gold: 100"], "- Gold: 100"), []);
});

test("what the table makes a question is asked, singly, at its place", () => {
  // A change, a hedge or "otherwise" in a heading.
  assert.deepEqual(asked(["# Default settings", "", Q], Q), ["heading-not-about-value:Default"]);
  assert.deepEqual(asked(["# How the balance increases", "", Q], Q), ["heading-not-about-value:increases"]);
  assert.deepEqual(asked(["# Otherwise", "", Q], Q), ["heading-not-about-value:Otherwise"]);
  // A block above that is nothing but headings the approver is shown is judged as headings.
  assert.deepEqual(asked(["# Default tiers", "", "- Gold: 100"], "- Gold: 100"), ["heading-not-about-value:Default"]);
  // A word that can make a number a rate, wherever it stands and is not directly beside a value.
  assert.deepEqual(asked(["For each member the balance is 100."], "For each member the balance is 100."), ["not-a-rate:each"]);
  assert.deepEqual(asked(["Points by tier:", "", `- ${Q}`], `- ${Q}`), ["not-a-rate:by"]);
  assert.deepEqual(asked(["# Points per tier", "", Q], Q), ["not-a-rate:per"]);
  // "if", wherever it stands.
  assert.deepEqual(asked(["If the member is gold the balance is 100."], "If the member is gold the balance is 100."), ["condition-established:If"]);
  assert.deepEqual(asked(["If the member is gold:", "", `- ${Q}`], `- ${Q}`), ["condition-established:If"]);
  assert.deepEqual(asked(["# If the member is gold", "", Q], Q), ["condition-established:If"]);
  // Every question at every place, and two of one word are two.
  assert.deepEqual(asked(["# Default points per tier", "", "If gold, by tier:", "", "- For every member, if active, the balance is 100."], "- For every member, if active, the balance is 100."), [
    "heading-not-about-value:Default",
    "not-a-rate:per",
    "condition-established:If",
    "not-a-rate:by",
    "not-a-rate:every",
    "condition-established:if",
  ]);
});

test("a word that makes a number a rate or an addition refuses where it stands directly beside a value taken from the quote", () => {
  const beside = [
    "The balance goes to another 100.",
    "The balance is extra $100.",
    "The balance is 100 plus the bonus.",
    "The balance is plus  100.",
    // Marks of emphasis and of code, a backslash, brackets and quotation marks do not part them, and neither does the number's sign.
    "The balance goes up by **100**.",
    "The balance goes up **by** 100.",
    "It goes up b*y* 100.",
    "It is 100 **plus** bonus.",
    "It goes up by `100`.",
    "It goes up by +100.",
    "It goes up by *$*100.",
    "Top the balance up by \\$100 points.",
    "Top it up by [100](http://x.test) points.",
    "The balance is 100\\* plus the bonus.",
    "It goes up by (100).",
    'It goes up by "100".',
  ];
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
  // "per" and "each" directly before a value are a question, as the table has it; so is a currency code between.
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
  assert.deepEqual(asked(["It is _100_ now."], "It is _100_ now."), { refused: [QUESTION_REFUSALS.valueNotNumber] });
});

test("a text that cannot be asked about is refused", () => {
  // Letters of another alphabet, wherever a line is looked at.
  assert.deepEqual(asked(["Der Kontostand betr\u00e4gt 100."], "Der Kontostand betr\u00e4gt 100."), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["the balance is 100 and", "bleibt so f\u00fcr immer."], "the balance is 100 and"), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["# M\u0430ximum balances", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["# \uff4d\uff41\uff58\uff49\uff4d\uff55\uff4d balances", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["\u0410t most:", "", "- Gold: 100"], "- Gold: 100"), { refused: [QUESTION_REFUSALS.notEnglish] });
  // Markup that stands for a character.
  assert.deepEqual(asked(["The balance is &ge; 100."], "The balance is &ge; 100."), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["The balance is &#8805; 100."], "The balance is &#8805; 100."), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["# Balances &le; these", "", Q], Q), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["Values &le; these:", "", `- ${Q}`], `- ${Q}`), { refused: [QUESTION_REFUSALS.markup] });
  // A text the safeguard cannot place.
  assert.deepEqual(asked(["# \u039f\u0394\u039f\u03a3", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish, QUESTION_REFUSALS.notPlaced] });
  // A quote that is not whole lines.
  const criteria = "If gold, the balance is 100 or more.\n";
  assert.deepEqual(questionsOf(bound(criteria, "the balance is 100"), criteria), { ok: false, refusals: [QUESTION_REFUSALS.notWholeLines] });
  // Text too long to be shown is refused before it is looked at.
  const long = "word ".repeat(130).trim();
  assert.deepEqual(asked([long, "and the balance is 100."], "and the balance is 100."), { refused: [QUESTION_REFUSALS.tooMuchAround] });
  for (const far of [`#${"from ".repeat(30_000)}\n\n${"x\n\n".repeat(3)}${Q}\n`, `${"from ".repeat(30_000)}\n\n${Q}\n`]) {
    const began = Date.now();
    assert.deepEqual(questionsOf(bound(far, Q), far), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
    assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
  }
  const wide = `The balance is 100 ${"from ".repeat(30_000)}.\n`;
  const began = Date.now();
  assert.deepEqual(questionsOf(bound(wide, wide.trim()), wide), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
  assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
});

test("the confirmations a binding carries must be exactly the engine's own questions: the same codes at the same places, no more and no fewer", () => {
  const criteria = "# Default points per tier\n\nIf gold, by tier:\n\n- For every member, if active, the balance is 100.\n";
  const quoted = "- For every member, if active, the balance is 100.";
  const own = questionsOf(bound(criteria, quoted), criteria);
  assert.ok(own.ok);
  assert.equal(own.questions.length, 6);
  const withList = (confirmations: unknown[]) => confirmationProblems(bound(criteria, quoted, undefined, confirmations), criteria);
  assert.deepEqual(withList(own.questions), []);
  // None, one too few (each in turn), one too many, another code at a place, a place one off, the same word elsewhere.
  assert.deepEqual(withList([]), [QUESTION_REFUSALS.missing]);
  for (let at = 0; at < own.questions.length; at++) assert.deepEqual(withList(own.questions.filter((_question, index) => index !== at)), [QUESTION_REFUSALS.missing], String(at));
  assert.deepEqual(withList([{ code: "whole-statement", start: 0, end: 5 }, ...own.questions]), [QUESTION_REFUSALS.unasked]);
  const other = own.questions.map((question, index) => (index === 1 ? { ...question, code: "condition-established" } : question)).sort((a, b) => a.start - b.start || a.end - b.end || (a.code < b.code ? -1 : 1));
  assert.deepEqual(withList(other), [QUESTION_REFUSALS.missing, QUESTION_REFUSALS.unasked]);
  const moved = own.questions.map((question, index) => (index === 0 ? { ...question, end: question.end + 1 } : question));
  assert.deepEqual(withList(moved), [QUESTION_REFUSALS.missing, QUESTION_REFUSALS.unasked]);
  // Confirming one "if" does not confirm the other.
  const ifs = own.questions.filter((question) => question.code === "condition-established");
  assert.equal(ifs.length, 2);
  assert.deepEqual(withList(own.questions.filter((question) => question !== ifs[1])), [QUESTION_REFUSALS.missing]);
  // A blanket of every code on a text that raises no question is refused.
  const plain = `${Q}\n`;
  const blanket = ["condition-established", "heading-not-about-value", "not-a-rate", "whole-statement"].map((code) => ({ code, start: 0, end: 3 }));
  assert.deepEqual(confirmationProblems(bound(plain, Q, undefined, blanket), plain), [QUESTION_REFUSALS.unasked]);
  // No confirmation makes what is refused stand.
  const atLeast = "The balance is at least 100.\n";
  assert.deepEqual(confirmationProblems(bound(atLeast, atLeast.trim(), undefined, [{ code: "not-a-rate", start: 15, end: 23 }]), atLeast), [`${QUOTE} ${BOUND}`]);
});

test("a version 2 binding stands when its statement is checked only with exactly those confirmations", () => {
  const criteria = "# Points per tier\n\nIf the member is gold the balance is 100.\n";
  const quoted = "If the member is gold the balance is 100.";
  const withHash = (confirmations: unknown[]) => {
    const binding = bound(criteria, quoted, undefined, confirmations);
    const rendered = interpretationOf(binding, criteria);
    assert.ok(rendered.ok);
    return BindingV2.parse({ ...binding, interpretationSha256: rendered.sha256 });
  };
  const own = questionsOf(bound(criteria, quoted), criteria);
  assert.ok(own.ok);
  assert.deepEqual(own.questions.map((question) => question.code), ["not-a-rate", "condition-established"]);
  assert.deepEqual(FORMAT_2.problems(withHash(own.questions), criteria), []);
  assert.deepEqual(FORMAT_2.problems(withHash([]), criteria), [QUESTION_REFUSALS.missing]);
  assert.deepEqual(FORMAT_2.problems(withHash([own.questions[0]]), criteria), [QUESTION_REFUSALS.missing]);
  assert.deepEqual(FORMAT_2.problems(withHash([...own.questions, { code: "whole-statement", start: 19, end: 60 }]), criteria), [QUESTION_REFUSALS.unasked]);
  // The questions that were asked are in the text that was signed, each with the text that raised it.
  const text = interpretationOf(withHash(own.questions), criteria);
  assert.ok(text.ok && text.text.includes("Question 1 of 2 (not-a-rate):") && text.text.includes("\n> per\n") && text.text.includes("Question 2 of 2 (condition-established):") && text.text.includes("\n> If\n"));
});
