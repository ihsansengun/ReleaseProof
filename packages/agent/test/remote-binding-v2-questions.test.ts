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
const QUOTE = "its quote";
const SENTENCE = "a line of its sentence beside its quote";
const INTRODUCING = "a line above its quote in its block, or one that introduces its list or table,";
const HEADING = "a heading above its quote";

test("a text that words an equality and nothing else raises no question", () => {
  assert.deepEqual(asked(["# Points", "", "Members:", "- The balance is 100.", "- Other."], "- The balance is 100."), []);
  assert.deepEqual(asked(["# Points", "", "| Tier | Points |", "| --- | --- |", "| Gold | 100 |"], "| Gold | 100 |"), []);
});

test("every cell of the table that refuses, refuses: in the quote, in what introduces it, in a heading", () => {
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
  // In a line that introduces its list, and in a row above it in its table.
  assert.deepEqual(asked(["Maximum values:", `- ${Q}`], `- ${Q}`), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["None of these holds:", `- ${Q}`], `- ${Q}`), refusedFor(INTRODUCING, NEGATION));
  assert.deepEqual(asked(["What each purchase adds:", `- ${Q}`], `- ${Q}`), { refused: [`${INTRODUCING} ${CHANGE}`] });
  assert.deepEqual(asked(["These may show:", `- ${Q}`], `- ${Q}`), refusedFor(INTRODUCING, HEDGE));
  assert.deepEqual(asked(["Otherwise:", `- ${Q}`], `- ${Q}`), refusedFor(INTRODUCING, OTHERWISE));
  assert.deepEqual(asked(["| Tier | Maximum |", "| --- | --- |", "| Gold | 100 |"], "| Gold | 100 |"), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["| Tier | Points |", "| Silver | never |", "| Gold | 100 |"], "| Gold | 100 |"), refusedFor(INTRODUCING, NEGATION));
  // In a heading: a bound and a negation refuse there too.
  assert.deepEqual(asked(["# Maximum balances", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["# What is not shown", "", Q], Q), refusedFor(HEADING, NEGATION));
  // A heading further up that the approver is shown counts, and so does a line the runner alone takes for the heading.
  assert.deepEqual(asked(["# Upper limits", "", "## Gold", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["# Gold", "", "#maximum", "", Q], Q), refusedFor(HEADING, BOUND));
  assert.deepEqual(asked(["Upper limits", "===", "", Q], Q), refusedFor(HEADING, BOUND));
  // A refusal anywhere wins over every question, and each is given once.
  assert.deepEqual(asked(["# Default points per tier", "", "If gold, at least:", "- The balance is 100 or more, never less."], "- The balance is 100 or more, never less."), { refused: [`${INTRODUCING} ${BOUND}`, `${QUOTE} ${BOUND}`, `${QUOTE} ${NEGATION}`] });
});

test("what the table makes a question is asked, singly, at its place", () => {
  // A change, a hedge or "otherwise" in a heading.
  assert.deepEqual(asked(["# Default settings", "", Q], Q), ["heading-not-about-value:Default"]);
  assert.deepEqual(asked(["# How the balance increases", "", Q], Q), ["heading-not-about-value:increases"]);
  assert.deepEqual(asked(["# Otherwise", "", Q], Q), ["heading-not-about-value:Otherwise"]);
  // A word that can make a number a rate, wherever it stands and is not directly beside a value.
  assert.deepEqual(asked(["For each member the balance is 100."], "For each member the balance is 100."), ["not-a-rate:each"]);
  assert.deepEqual(asked(["Points by tier:", `- ${Q}`], `- ${Q}`), ["not-a-rate:by"]);
  assert.deepEqual(asked(["# Points per tier", "", Q], Q), ["not-a-rate:per"]);
  // "if", wherever it stands.
  assert.deepEqual(asked(["If the member is gold the balance is 100."], "If the member is gold the balance is 100."), ["condition-established:If"]);
  assert.deepEqual(asked(["If the member is gold:", `- ${Q}`], `- ${Q}`), ["condition-established:If"]);
  assert.deepEqual(asked(["# If the member is gold", "", Q], Q), ["condition-established:If"]);
  // Every question at every place: a word in the quote and another in the heading are two, and two of one word are two.
  assert.deepEqual(asked(["# Default points per tier", "", "If gold, by tier:", "- For every member, if active, the balance is 100."], "- For every member, if active, the balance is 100."), [
    "heading-not-about-value:Default",
    "not-a-rate:per",
    "condition-established:If",
    "not-a-rate:by",
    "not-a-rate:every",
    "condition-established:if",
  ]);
});

test("a word that makes a number a rate or an addition refuses where it stands directly beside a value taken from the quote", () => {
  assert.deepEqual(asked(["The balance goes to another 100."], "The balance goes to another 100."), refusedFor(QUOTE, BESIDE));
  assert.deepEqual(asked(["The balance is extra $100."], "The balance is extra $100."), refusedFor(QUOTE, BESIDE));
  assert.deepEqual(asked(["The balance is 100 plus the bonus."], "The balance is 100 plus the bonus."), refusedFor(QUOTE, BESIDE));
  assert.deepEqual(asked(["The balance is plus  100."], "The balance is plus  100."), refusedFor(QUOTE, BESIDE));
  // Beside a value that a step sees, taken from the quote, as beside the final one.
  assert.deepEqual(asked(["After an additional 3 purchases the balance is 100."], "After an additional 3 purchases the balance is 100.", "3"), refusedFor(QUOTE, BESIDE));
  // The same word beside a number that no value is taken from, or with a word between, is a question.
  assert.deepEqual(asked(["After an additional 3 purchases the balance is 100."], "After an additional 3 purchases the balance is 100."), ["not-a-rate:additional"]);
  assert.deepEqual(asked(["By then the balance is 100."], "By then the balance is 100."), ["not-a-rate:By"]);
  assert.deepEqual(asked(["The balance is 100 in total, plus nothing else."], "The balance is 100 in total, plus nothing else."), { refused: [`${QUOTE} ${NEGATION}`] });
  assert.deepEqual(asked(["The balance, 100, counts every purchase."], "The balance, 100, counts every purchase."), ["not-a-rate:every"]);
  // "per" and "each" directly before a value are a question, as the table has it.
  assert.deepEqual(asked(["The balance is per 100."], "The balance is per 100."), ["not-a-rate:per"]);
});

test("a quote that begins or ends in the middle of a sentence is judged with the rest of the sentence, and the approver is asked whether it is the whole statement", () => {
  const lines = ["When a member has bought", "three things, the balance", "is 100 and", "stays so for good.", "", "Later."];
  assert.deepEqual(asked(lines, "three things, the balance\nis 100 and"), ["whole-statement:When a member has bought", "whole-statement:stays so for good."]);
  assert.deepEqual(asked(lines, "is 100 and"), ["whole-statement:When a member has bought\nthree things, the balance", "whole-statement:stays so for good."]);
  // What the table refuses in the quote, it refuses in those lines.
  assert.deepEqual(asked(["The balance is 100", "or more for gold members."], "The balance is 100"), refusedFor(SENTENCE, BOUND));
  assert.deepEqual(asked(["It is never true that", "the balance is 100."], "the balance is 100."), refusedFor(SENTENCE, NEGATION));
  assert.deepEqual(asked(["The balance is 100", "plus the bonus."], "The balance is 100"), refusedFor(SENTENCE, BESIDE));
  // And what it asks in the quote, it asks there.
  assert.deepEqual(asked(["If the member is gold,", "the balance is 100."], "the balance is 100."), ["condition-established:If", "whole-statement:If the member is gold,"]);
  // A line that begins another item, an empty line and a heading end it; the line that begins its own item is part of it.
  assert.deepEqual(asked(["- When gold", "  the balance is 100", "- next"], "  the balance is 100"), ["whole-statement:- When gold"]);
  assert.deepEqual(asked(["Above.", "", "the balance is 100", "", "below"], "the balance is 100"), []);
  // More of the sentence than can be shown.
  const long = "word ".repeat(130).trim();
  assert.deepEqual(asked([long, "and the balance is 100."], "and the balance is 100."), { refused: [QUESTION_REFUSALS.tooMuchSentence, QUESTION_REFUSALS.tooMuchAround].sort() });
});

test("a text that cannot be asked about is refused", () => {
  assert.deepEqual(asked(["Der Kontostand betr\u00e4gt 100."], "Der Kontostand betr\u00e4gt 100."), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["\u041f\u0440\u0438 100."], "\u041f\u0440\u0438 100."), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["the balance is 100 and", "bleibt so f\u00fcr immer."], "the balance is 100 and"), { refused: [QUESTION_REFUSALS.notEnglish] });
  // A text the safeguard cannot place.
  assert.deepEqual(asked(["# \u039f\u0394\u039f\u03a3", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish, QUESTION_REFUSALS.notPlaced] });
  // A quote that is not whole lines.
  const criteria = "If gold, the balance is 100 or more.\n";
  const part = bound(criteria, "the balance is 100");
  assert.deepEqual(questionsOf(part, criteria), { ok: false, refusals: [QUESTION_REFUSALS.notWholeLines] });
});

test("the confirmations a binding carries must be exactly the engine's own questions: the same codes at the same places, no more and no fewer", () => {
  const criteria = "# Default points per tier\n\nIf gold, by tier:\n- For every member, if active, the balance is 100.\n";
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


// ---- found by the independent review of this part --------------------------------

test("marks of emphasis and of code between a word and a value do not part them, and neither does the number's sign", () => {
  for (const line of ["The balance goes up by **100**.", "The balance goes up **by** 100.", "It goes up b*y* 100.", "It is 100 **plus** bonus.", "It goes up by `100`.", "It goes up by +100.", "It goes up by *$*100."]) {
    assert.deepEqual(asked([line], line), refusedFor(QUOTE, BESIDE), line);
  }
  // A number between underscores is no number as the engine reads numbers: refused for that.
  assert.deepEqual(asked(["It goes up by _100_."], "It goes up by _100_."), { refused: [QUESTION_REFUSALS.valueNotNumber] });
  // A minus is part of the number as the engine reads it, and is a refusal of its own besides.
  const minus = asked(["It goes up by -100."], "It goes up by -100.");
  assert.ok(!Array.isArray(minus));
});

test("a value must be one whole number of the quote, as the engine reads numbers", () => {
  const criteria = "It goes up by 100.\n";
  const binding = bound(criteria, "It goes up by 100.");
  const part = BindingV2.parse({ ...binding, expected: { ...binding.expected, start: binding.expected.start + 1 } });
  assert.deepEqual(questionsOf(part, criteria), { ok: false, refusals: [QUESTION_REFUSALS.valueNotNumber] });
  const wide = BindingV2.parse({ ...binding, expected: { ...binding.expected, start: binding.expected.start - 1 } });
  assert.deepEqual(questionsOf(wide, criteria), { ok: false, refusals: [QUESTION_REFUSALS.valueNotNumber] });
  assert.deepEqual(questionsOf(binding, criteria), { ok: false, refusals: [`${QUOTE} ${BESIDE}`] });
});

test("every line above a quote in its block is judged, and for an item or a row the nearest lines above its block; no guess is made at which introduces it", () => {
  const item = "- Gold: 100";
  // With an empty line between, with emphasis, without a colon, as the item above, as the words above a table.
  assert.deepEqual(asked(["The balance is at most:", "", item], item), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["None of these apply:", "", "1. Gold: 100"], "1. Gold: 100"), refusedFor(INTRODUCING, NEGATION));
  assert.deepEqual(asked(["**At most:**", "- The balance is 100."], "- The balance is 100."), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["At most the following", item], item), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["- At most", "  - Gold: 100"], "  - Gold: 100"), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["Maximum balances", "| Tier | Pts |", "| --- | --- |", "| Gold | 100 |"], "| Gold | 100 |"), refusedFor(INTRODUCING, BOUND));
  assert.deepEqual(asked(["| Tier | Maximum |", "| --- | --- |", "", "| Gold | 100 |"], "| Gold | 100 |"), { refused: [`${INTRODUCING} ${BOUND}`, QUESTION_REFUSALS.introducingNotShown].sort() });
  // An item whose nearest lines above are items themselves: what introduces them may stand where it is not shown.
  assert.deepEqual(asked(["The balance is at most:", "", "- Silver: 50", "", item], item), { refused: [QUESTION_REFUSALS.introducingNotShown] });
  // A question there is asked there.
  assert.deepEqual(asked(["If the member is gold:", "", item], item), ["condition-established:If"]);
  assert.deepEqual(asked(["Points by tier", item], item), ["not-a-rate:by"]);
  // A paragraph is not introduced by the paragraph above it; a heading alone above an item is judged as a heading.
  assert.deepEqual(asked(["Nothing here is exact.", "", Q], Q), []);
  assert.deepEqual(asked(["# Default tiers", "", item], item), ["heading-not-about-value:Default"]);
  // But the sentence before it in its own paragraph is above it in its block.
  assert.deepEqual(asked(["This paragraph lists maximum values only.", Q], Q), refusedFor(INTRODUCING, BOUND));
});

test("markup that stands for a character, and letters of another alphabet, refuse wherever a line is looked at", () => {
  assert.deepEqual(asked(["The balance is &ge; 100."], "The balance is &ge; 100."), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["The balance is &#8805; 100."], "The balance is &#8805; 100."), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["# Balances &le; these", "", Q], Q), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["Values &le; these:", `- ${Q}`], `- ${Q}`), { refused: [QUESTION_REFUSALS.markup] });
  assert.deepEqual(asked(["# M\u0430ximum balances", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["# \uff4d\uff41\uff58\uff49\uff4d\uff55\uff4d balances", "", Q], Q), { refused: [QUESTION_REFUSALS.notEnglish] });
  assert.deepEqual(asked(["\u0410t most:", "- Gold: 100"], "- Gold: 100"), { refused: [QUESTION_REFUSALS.notEnglish] });
});

test("a line below a quote that only begins with the sign of a heading is part of its sentence", () => {
  assert.deepEqual(asked(["The balance is 100", "#or more"], "The balance is 100"), refusedFor(SENTENCE, BOUND));
  assert.deepEqual(asked(["The balance is 100", "#1 tier and up"], "The balance is 100"), refusedFor(SENTENCE, BOUND));
});

test("text too long to be shown is not looked at for long: it is refused", () => {
  const far = `#${"from ".repeat(30_000)}\n\n${"x\n\n".repeat(3)}${Q}\n`;
  let began = Date.now();
  assert.deepEqual(questionsOf(bound(far, Q), far), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
  assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
  const long = `The balance is 100 ${"from ".repeat(30_000)}.\n`;
  began = Date.now();
  assert.deepEqual(questionsOf(bound(long, long.trim()), long), { ok: false, refusals: [QUESTION_REFUSALS.tooMuchAround] });
  assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
});
