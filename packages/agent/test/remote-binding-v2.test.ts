// Binding format version 2, stage 2: the shape, the sequence its fields are hashed in, and the text an approver
// is shown. Used by a run only when it is handed binding statements. Design: docs/design/BINDING-FORMAT-V2.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { AFFIRMED, BindingV2, bindingV2Problems, CONFIRMATION_CODES, encodedV2, INTERPRETATION_REFUSALS, interpretationOf, TEMPLATE_VERSION } from "../src/remote/binding-v2.ts";
import { Binding, bindingSha256 } from "../src/remote/binding.ts";
import { expectedInUnit } from "../src/remote/check.ts";
import { sha256Hex } from "../src/remote/request.ts";

const CRITERIA = "# Points\n\nRules for members:\n- After one purchase the balance is 100.\n- Other.\n";
const START = CRITERIA.indexOf("- After");
const END = CRITERIA.indexOf("\n- Other");
const QUOTE = CRITERIA.slice(START, END);

type Raw = Record<string, unknown>;
/** A version 2 binding as it would arrive, before it is parsed. `criteria` decides the revision it names. */
function raw(criteria = CRITERIA, change: (binding: Raw) => void = () => {}): Raw {
  const binding: Raw = {
    formatVersion: 2,
    id: "balance-after-purchase",
    snapshotId: "T-1",
    snapshotSha256: sha256Hex(criteria),
    quote: { start: START, end: END },
    locale: "en-GB",
    timezone: "Europe/London",
    background: [{ method: "GET", path: "/api/ping" }],
    tolerated: [{ method: "GET", path: "/favicon.ico", status: 404 }],
    settling: { within: 5, readings: 3 },
    setup: { kind: "fixture", method: "POST", path: "/api/test/members", body: '{"key":"{{key}}"}' },
    steps: [
      { kind: "open", path: "/sign-in" },
      { kind: "fill", path: "/sign-in", locator: { by: "role", role: "textbox", name: "Email" }, value: { from: "fixture", field: "email" } },
      { kind: "fill", path: "/sign-in", locator: { by: "testid", value: "pass" }, value: { from: "literal", text: "caf\u00e9 pass" } },
      { kind: "act", path: "/sign-in", locator: { by: "role", role: "button", name: "Sign in" }, expects: { write: "one", method: "POST", path: "/sign-in" } },
      { kind: "see", reading: { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" }, expected: { from: "literal", value: "0" } },
      { kind: "see", reading: { path: "/account", locator: { by: "testid", value: "purchases" }, valueKind: "number", unit: "plain" }, expected: { from: "literal", value: "0" } },
      { kind: "open", path: "/buy" },
      { kind: "act", path: "/buy", locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "none" } },
      { kind: "act", path: "/buy", locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: "/buy" } },
      { kind: "see", reading: { path: "/account", locator: { by: "testid", value: "purchases" }, valueKind: "number", unit: "plain" }, expected: { from: "quote", start: QUOTE.indexOf("one"), end: QUOTE.indexOf("one") + 3, value: "1" } },
    ],
    observation: { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" },
    expected: { start: QUOTE.indexOf("100"), end: QUOTE.indexOf("100") + 3, value: "100" },
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    governing: { spans: [{ start: 0, end: 8 }], nothingElse: "nothing-else-governs" },
    confirmations: [{ code: "not-a-rate", start: 0, end: 8 }],
    safeguardVersion: 1,
    drawing: { within: 2 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  };
  change(binding);
  return binding;
}
const parsed = (criteria = CRITERIA, change?: (binding: Raw) => void) => BindingV2.parse(raw(criteria, change));
const textOf = (binding: BindingV2, criteria = CRITERIA) => {
  const rendered = interpretationOf(binding, criteria);
  assert.ok(rendered.ok, rendered.ok ? "" : rendered.refusal);
  return rendered.text;
};

test("a version 2 binding has every field of version 1 and every new one, and none is optional", () => {
  const whole = raw();
  assert.ok(BindingV2.safeParse(whole).success);
  assert.deepEqual(bindingV2Problems(parsed()), []);
  for (const field of Object.keys(whole)) {
    const without = raw(CRITERIA, (binding) => delete binding[field]);
    assert.ok(!BindingV2.safeParse(without).success, `a binding without ${field} was taken`);
  }
  // Every field of version 1 is a field of version 2.
  for (const field of Object.keys(Binding.shape)) assert.ok(field in whole, field);
  assert.ok(!BindingV2.safeParse({ ...whole, more: 1 }).success);
  // Neither version is taken for the other.
  assert.ok(!Binding.safeParse(whole).success);
  assert.ok(!BindingV2.safeParse({ ...whole, formatVersion: 1 }).success);
});

test("any operator but equals is malformed, and so is any other affirmation, drawing time or code", () => {
  const not = (change: (binding: Raw) => void, what: string) => assert.ok(!BindingV2.safeParse(raw(CRITERIA, change)).success, what);
  for (const operator of ["at-least", "at-most", "not-equals", "approximately", "", "EQUALS", "equals "]) not((binding) => (binding.comparison = { operator }), `operator ${operator}`);
  not((binding) => (binding.comparison = { operator: "equals", tolerance: "1" }), "a comparison with more in it");
  not((binding) => (binding.comparison = {}), "a comparison with no operator");
  for (const affirmed of ["", "yes", "equals", true, null]) not((binding) => (binding.affirmed = affirmed), `affirmed ${String(affirmed)}`);
  for (const within of [0, 61, 1.5, -1, "2", null]) not((binding) => (binding.drawing = { within }), `drawing ${String(within)}`);
  not((binding) => (binding.drawing = { within: 2, readings: 3 }), "a drawing with more in it");
  for (const code of ["", "bound-is-equality", "not-a-bound", "NOT-A-RATE"]) not((binding) => (binding.confirmations = [{ code, start: 0, end: 1 }]), `code ${code}`);
  not((binding) => (binding.confirmations = [{ code: "not-a-rate", start: 0, end: 1, by: "someone" }]), "a confirmation with more in it");
  not((binding) => (binding.confirmations = Array.from({ length: 41 }, (_unused, at) => ({ code: "not-a-rate", start: at, end: at + 1 }))), "too many confirmations");
  for (const version of [0, 1.5, "1", null]) {
    not((binding) => (binding.safeguardVersion = version), `safeguard version ${String(version)}`);
    not((binding) => (binding.templateVersion = version), `template version ${String(version)}`);
  }
  not((binding) => (binding.interpretationSha256 = "0".repeat(63)), "a short hash");
  not((binding) => (binding.interpretationSha256 = "A".repeat(64)), "a hash in capitals");
  assert.equal(AFFIRMED, "equals-not-bound-not-change");
  assert.deepEqual([...CONFIRMATION_CODES], ["not-a-rate", "condition-established", "whole-statement"]);
});

test("confirmations are one list in one sequence: sorted by start, end and code, none twice, each with a place", () => {
  const withList = (confirmations: unknown[]) => bindingV2Problems(parsed(CRITERIA, (binding) => (binding.confirmations = confirmations)));
  const a = { code: "not-a-rate", start: 3, end: 5 };
  const b = { code: "condition-established", start: 3, end: 5 };
  const c = { code: "not-a-rate", start: 3, end: 6 };
  const d = { code: "not-a-rate", start: 4, end: 5 };
  assert.deepEqual(withList([]), []);
  assert.deepEqual(withList([b, a, c, d]), []);
  assert.deepEqual(withList([a, b]), ["its confirmations are not sorted by start, end and code"]);
  assert.deepEqual(withList([b, c, a]), ["its confirmations are not sorted by start, end and code"]);
  assert.deepEqual(withList([d, a]), ["its confirmations are not sorted by start, end and code"]);
  assert.deepEqual(withList([a, a]), ["a confirmation is there twice"]);
  assert.deepEqual(withList([{ code: "not-a-rate", start: 5, end: 5 }]), ["a confirmation has a place that ends before it starts"]);
  // The rules of version 1 hold for version 2.
  assert.ok(bindingV2Problems(parsed(CRITERIA, (binding) => (binding.steps = [{ kind: "open", path: "/x" }]))).some((problem) => problem.startsWith("it has no condition")));
});

test("the interpretation of a binding is this exact text, with this hash", () => {
  const rendered = interpretationOf(parsed(), CRITERIA);
  assert.ok(rendered.ok);
  const expected = readFileSync(new URL("./vectors/interpretation-v1.txt", import.meta.url), "utf8");
  assert.equal(rendered.text, expected);
  assert.equal(rendered.sha256, sha256Hex(expected));
  assert.equal(rendered.sha256, "2906fac2c26908b0daab04210e6717d0af734c43664a19ba630a5f1923538454");
  assert.equal(TEMPLATE_VERSION, 1, "a change of the wording is a new template version, with new vectors");
  // Rendered twice, it is the same text.
  assert.equal(textOf(parsed()), rendered.text);
});

/** Every value of a binding that is not itself a list or an object, by the way to it. */
function leaves(value: unknown, at: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => leaves(entry, [...at, index]));
  if (value !== null && typeof value === "object") return Object.entries(value).flatMap(([key, entry]) => leaves(entry, [...at, key]));
  return [at];
}
/** Another value of the same kind that is valid at that place, so that the binding still parses. */
const OTHER: Record<string, (value: string) => string> = {
  method: (value) => (value === "POST" ? "PUT" : "POST"),
  by: (value) => value,
  kind: (value) => value,
  from: (value) => value,
  write: (value) => value,
  valueKind: (value) => (value === "number" ? "amount" : "number"),
  unit: (value) => (value === "plain" ? "currency-hundredths" : "plain"),
  code: (value) => (value === "not-a-rate" ? "whole-statement" : "not-a-rate"),
  locale: () => "de-DE",
  timezone: () => "Europe/Berlin",
  value: (value) => (value === "0" ? "3" : /^-?[0-9]+$/.test(value) ? `${value}7` : `${value}x`),
  body: (value) => `${value} `,
  path: (value) => `${value}x`,
};

test("every field that is hashed changes the text the approver is shown", () => {
  const whole = raw();
  const before = interpretationOf(BindingV2.parse(whole), CRITERIA);
  assert.ok(before.ok);
  const ways = leaves(whole);
  // What stands for a kind and cannot be another value of the same shape, the two values no binding may differ
  // in, and the one field the text cannot hold: its own hash.
  const skipped = new Set(["by", "kind", "from", "write"]);
  let changed = 0;
  for (const way of ways) {
    const key = way[way.length - 1]!;
    const name = way.join(".");
    if (typeof key === "string" && skipped.has(key)) continue;
    if (name === "formatVersion" || name === "comparison.operator" || name === "affirmed" || name === "governing.nothingElse") continue;
    const copy = structuredClone(whole);
    let holder = copy as Record<string | number, unknown>;
    for (const part of way.slice(0, -1)) holder = holder[part] as Record<string | number, unknown>;
    const value = holder[key];
    if (typeof value === "number") holder[key] = name === "templateVersion" ? value + 1 : name.endsWith(".end") ? value - 1 : value + 1;
    else if (typeof value === "string") holder[key] = name === "snapshotSha256" || name === "interpretationSha256" ? "1".repeat(64) : (OTHER[String(key)] ?? ((text: string) => `${text}x`))(value);
    else assert.fail(`${name} is neither text nor a number`);
    assert.notDeepEqual(copy, whole, name);
    const taken = BindingV2.safeParse(copy);
    assert.ok(taken.success, `${name} was changed to something that is no binding`);
    const binding = taken.data;
    assert.notEqual(JSON.stringify(encodedV2(binding)), JSON.stringify(encodedV2(BindingV2.parse(whole))), `${name} is not in what is hashed`);
    const after = interpretationOf(binding, CRITERIA);
    if (name === "interpretationSha256") {
      assert.ok(after.ok && after.text === before.text, "the text holds its own hash");
      continue;
    }
    // A text that cannot be rendered is no text the approver could have been shown instead.
    assert.ok(!after.ok || after.text !== before.text, `a binding that differs in ${name} is shown as the same text`);
    changed++;
  }
  assert.equal(changed, 71, "every value of the binding but the fixed ones and its own hash");
  // The fields whose kind is fixed are stated in the text as they are.
  assert.match(before.text, /binding format version 2\./);
  assert.match(before.text, /\nComparison: equals\.\n/);
  assert.match(before.text, /\n\(equals-not-bound-not-change\)\n/);

  // Whole entries added or taken away, and each kind for another.
  const variants: [string, (binding: Raw) => void][] = [
    ["no background", (binding) => (binding.background = [])],
    ["one more background", (binding) => (binding.background as unknown[]).push({ method: "GET", path: "/api/ping" })],
    ["no tolerated answer", (binding) => (binding.tolerated = [])],
    ["no confirmation", (binding) => (binding.confirmations = [])],
    ["one more confirmation", (binding) => (binding.confirmations as unknown[]).push({ code: "not-a-rate", start: 0, end: 8 })],
    ["a new browser for a fixture", (binding) => ((binding.setup = { kind: "fresh-browser" }), ((binding.steps as Raw[])[1]!.value = { from: "literal", text: "a" }))],
    ["one step fewer", (binding) => (binding.steps as unknown[]).splice(5, 1)],
    ["one step more", (binding) => (binding.steps as unknown[]).splice(6, 0, { kind: "open", path: "/buy" })],
    ["a step that sends nothing for one that sends a write", (binding) => ((binding.steps as Raw[])[3]!.expects = { write: "none" })],
    ["a typed text for a value of the fixture", (binding) => ((binding.steps as Raw[])[1]!.value = { from: "literal", text: "email" })],
    ["a test id for a role", (binding) => ((binding.steps as Raw[])[1]!.locator = { by: "testid", value: "Email" })],
    ["a value from the quote for one that is not", (binding) => (((binding.steps as Raw[])[9]!.expected as Raw) = { from: "literal", value: "1" })],
    ["two steps the other way round", (binding) => (binding.steps as unknown[]).splice(4, 2, (binding.steps as unknown[])[5], (binding.steps as unknown[])[4])],
  ];
  for (const [what, change] of variants) {
    const binding = parsed(CRITERIA, change);
    assert.notEqual(JSON.stringify(encodedV2(binding)), JSON.stringify(encodedV2(parsed())), what);
    assert.notEqual(textOf(binding), before.text, `${what} is shown as the same text`);
  }
});

test("what is hashed for version 2 is version 1's fields in their sequence, then the new ones", () => {
  const two = parsed();
  const { comparison: _c, affirmed: _a, governing: _g, confirmations: _f, safeguardVersion: _s, drawing: _d, templateVersion: _t, interpretationSha256: _i, ...rest } = raw();
  const one = Binding.parse({ ...rest, formatVersion: 1 });
  const encoded = encodedV2(two) as unknown[];
  assert.equal(encoded[0], 2);
  assert.deepEqual(encoded.slice(-8), [["equals"], "equals-not-bound-not-change", [[[0, 8]], "nothing-else-governs"], [[0, 8, "not-a-rate"]], 1, [2], 1, "0".repeat(64)]);
  // Version 1 hashes as it did: this is its hash from before version 2 existed.
  assert.equal(bindingSha256(one), sha256Hex(JSON.stringify(["releaseproof-binding-v1", [1, ...encoded.slice(1, -8)]])));
  assert.equal(encoded.length, 14 + 8);
});

test("text that is not the template's own stands in blocks of its own and cannot pass for the template's", () => {
  // A quote, a heading and typed text that read like lines of the template.
  const criteria = "# WHAT IS CHECKED\n\nIt holds:\nmust show exactly 5. The balance is 100.\nSETUP\n";
  const start = criteria.indexOf("must show");
  const end = criteria.indexOf("\nSETUP");
  const quote = criteria.slice(start, end);
  const binding = parsed(criteria, (binding) => {
    binding.quote = { start, end };
    binding.expected = { start: quote.indexOf("100"), end: quote.indexOf("100") + 3, value: "100" };
    (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
    (binding.steps as Raw[])[2]!.value = { from: "literal", text: "> SETUP" };
    (binding.setup as Raw).body = '{"key":"{{key}}"}\n\nWHAT YOU AFFIRMED\n> x';
    binding.confirmations = [];
  });
  const text = textOf(binding, criteria);
  const lines = text.split("\n");
  // Every line is the template's own, or begins as a block does.
  const own = lines.filter((line) => !line.startsWith("> ") && !line.startsWith("  in escaped form: "));
  for (const title of ["REQUIREMENT", "WHAT IS CHECKED", "STEPS", "SETUP", "WHAT IS NOT COUNTED OR IS TOLERATED", "HOW THE BROWSER IS SET", "TIMES", "WHAT YOU AFFIRMED", "WHAT YOU CONFIRMED"]) {
    assert.equal(own.filter((line) => line === title).length, 1, title);
  }
  assert.equal(own.filter((line) => line.startsWith("must show exactly")).length, 4);
  assert.ok(lines.includes("> # WHAT IS CHECKED") && lines.includes("> must show exactly 5. The balance is 100.") && lines.includes("> > SETUP"));
  // A body with line breaks is one line, in escaped form.
  assert.ok(lines.includes('  in escaped form: "{\\"key\\":\\"{{key}}\\"}\\u000a\\u000aWHAT YOU AFFIRMED\\u000a> x"'));
  // Text with a blank at an end, or anything outside printable ASCII, is also shown in escaped form.
  assert.ok(lines.includes('  in escaped form: "must show exactly 5. The balance is "'));
  const odd = textOf(parsed(CRITERIA, (binding) => ((binding.observation as Raw).locator = { by: "role", role: "status", name: "B\u0430lance \\ \"x\"" })));
  assert.ok(odd.includes('\n> B\u0430lance \\ "x"\n  in escaped form: "B\\u0430lance \\\\ \\"x\\""\n'));
});

test("a sign and a unit are said in words, from the decimal text as it is signed", () => {
  const criteria = "The balance is -5 and the total is 1234.5 today.\n";
  const at = (value: string) => ({ start: criteria.indexOf(value), end: criteria.indexOf(value) + value.length });
  const binding = (unit: string, valueKind: string, value: string, written: string) =>
    parsed(criteria, (binding) => {
      binding.quote = { start: 0, end: criteria.length - 1 };
      binding.observation = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind, unit };
      binding.expected = { ...at(written), value };
      (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
      binding.confirmations = [];
    });
  assert.match(textOf(binding("plain", "number", "-5", "-5"), criteria), /\nmust show exactly minus 5 \(a plain number with no unit, written without decimals; on the page it reads minus 5, where its whole part may be grouped in threes with commas\)\. No currency sign or code may stand beside it\.\n/);
  assert.match(
    textOf(binding("currency-units", "amount", "1234.5", "1234.5"), criteria),
    /\nmust show exactly 1234\.5 \(an amount in whole currency units, written with two decimals; on the page it reads 1234\.50, where its whole part may be grouped in threes with commas\)\. One currency sign or code may stand beside it; which currency is shown is not checked\.\n/,
  );
  assert.match(textOf(binding("currency-hundredths", "amount", "-5", "-5"), criteria), /exactly minus 5 \(an amount in hundredths of the currency unit, written without decimals; on the page it reads minus 5, /);
  assert.match(textOf(binding("plain", "number", "-5", "-5"), criteria), /It does not say at least minus 5, at most minus 5, about minus 5,/);
  // A value its unit cannot spell is not rendered at all; the renderer and the runner agree on which those are.
  const refused = interpretationOf(binding("plain", "number", "1234.5", "1234.5"), criteria);
  assert.deepEqual(refused, { ok: false, refusal: "a value cannot be written in the unit of its reading" });
  for (const unit of ["plain", "currency-units", "currency-hundredths"] as const) {
    for (const value of ["0", "-0", "-0.0", "5", "-5", "5.5", "5.50", "5.505", "1234.5", "007"]) {
      if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) continue;
      const rendered = interpretationOf(binding(unit, "number", value, "-5"), criteria);
      const spelled = expectedInUnit(value, unit);
      assert.equal(rendered.ok, spelled !== undefined, `${value} in ${unit}`);
      if (rendered.ok && spelled !== undefined) assert.ok(rendered.text.includes(`on the page it reads ${spelled.startsWith("-") ? `minus ${spelled.slice(1)}` : spelled}, where`), `${value} in ${unit}`);
    }
  }
});

test("what stands around a quote is shown with it: its headings, the rest of its block, and the nearest blocks above and below", () => {
  const base = (criteria: string, quoted: string) => {
    const start = criteria.indexOf(quoted);
    return parsed(criteria, (binding) => {
      binding.quote = { start, end: start + quoted.length };
      binding.expected = { start: quoted.indexOf("100"), end: quoted.indexOf("100") + 3, value: "100" };
      (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
      binding.confirmations = [];
    });
  };
  const around = (criteria: string, quoted: string) => {
    const text = textOf(base(criteria, quoted), criteria);
    return text.slice(text.indexOf("The headings it stands under"), text.indexOf("\n\nWHAT GOVERNS THIS REQUIREMENT"));
  };
  const said = (headings: string[], before: string[], after: string[], above: string[], below: string[]) => {
    // A line that begins or ends with a space is followed by its escaped form (these lines are plain otherwise).
    const block = (list: string[]) => (list.length === 0 ? ["(none)"] : list.flatMap((line) => (/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(line) ? [`> ${line}`] : [`> ${line}`, `  in escaped form: ${JSON.stringify(line).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)}`])));
    return [
      "The headings it stands under, as far as the engine tells a heading, the outermost first:",
      ...block(headings),
      "The lines directly above it, up to the nearest line with nothing on it:",
      ...block(before),
      "The lines directly below it, up to the nearest line with nothing on it:",
      ...block(after),
      "The nearest lines with text above those, as far as they run together:",
      ...block(above),
      "The nearest lines with text below those, as far as they run together:",
      ...block(below),
    ].join("\n");
  };
  const Q = "The balance is 100.";
  const cases: [string, string[], string, string[], string[], string[], string[], string[]][] = [
    ["a row of a table", ["# Tiers", "", "| Tier | Points |", "| --- | --- |", "| Silver | 50 |", "| Gold | 100 |", "| Black | 500 |"], "| Gold | 100 |", ["# Tiers"], ["| Tier | Points |", "| --- | --- |", "| Silver | 50 |"], ["| Black | 500 |"], ["# Tiers"], []],
    ["the middle of a sentence", ["## Later", "When a member has bought", "three things, the balance", "is 100 and", "#or more, never exactly that.", "- or less"], "three things, the balance\nis 100 and", ["## Later"], ["## Later", "When a member has bought"], ["#or more, never exactly that.", "- or less"], [], []],
    ["a heading directly above", ["# Limits", Q], Q, ["# Limits"], ["# Limits"], [], [], []],
    ["the sentence before, in its paragraph", ["This paragraph lists maximums only.", Q], Q, [], ["This paragraph lists maximums only."], [], [], []],
    ["a line above an item, with no colon", ["Each of these is a ceiling the page must stay under", "- The balance is 100."], "- The balance is 100.", [], ["Each of these is a ceiling the page must stay under"], [], [], []],
    ["an introducing paragraph of two lines, after a line with nothing on it", ["Each value below is an upper limit, never exact,", "for all members:", "", "- The balance is 100."], "- The balance is 100.", [], [], [], ["Each value below is an upper limit, never exact,", "for all members:"], []],
    ["a line of spaces and tabs is a line with nothing on it", ["Above.", " \t ", Q, "\t", "Below."], Q, [], [], [], ["Above."], ["Below."]],
    ["the item above", ["- Suspended members never see this", "  - The balance is 100."], "  - The balance is 100.", [], ["- Suspended members never see this"], [], [], []],
    ["the head of a table after a line with nothing on it", ["| Tier | Maximum |", "| --- | --- |", "", "| Gold | 100 |"], "| Gold | 100 |", [], [], [], ["| Tier | Maximum |", "| --- | --- |"], []],
    ["a line below that looks like an item", ["The balance is 100", "- or more, for gold members."], "The balance is 100", [], [], ["- or more, for gold members."], [], []],
    ["what goes on with an item below it", ["- The balance is 100.", "", "  This is a maximum, not an exact value.", "  Really.", "", "Later."], "- The balance is 100.", [], [], [], [], ["  This is a maximum, not an exact value.", "  Really."]],
    // Headings.
    ["a sign with no text is no heading", ["# Maximum balances (upper limits, not exact values)", "", "#", "", "# ", "", "## ##", "", Q], Q, ["# Maximum balances (upper limits, not exact values)"], [], [], ["## ##"], []],
    ["a line that only begins with the sign is no heading", ["# Maximum balances", "", "#gold", "", Q], Q, ["# Maximum balances"], [], [], ["#gold"], []],
    ["a sign four spaces in is no heading; three is", ["   # Maximum balances", "", "    ## Gold", "", Q], Q, ["   # Maximum balances"], [], [], ["    ## Gold"], []],
    ["the nearest of each higher level", ["# Maximum balances", "", "## Gold", "", "### Now", "", "## Silver", "", "#### Deep", "", Q], Q, ["# Maximum balances", "## Silver", "#### Deep"], [], [], ["#### Deep"], []],
    ["headings by underlining", ["Maximum balances", "================", "", "Gold", "----", "", Q], Q, ["Maximum balances", "================", "Gold", "----"], [], [], ["Gold", "----"], []],
    ["a heading of two lines, underlined", ["Upper limits, never exact values, for", "Gold members", "====", "", Q], Q, ["Upper limits, never exact values, for", "Gold members", "===="], [], [], ["Upper limits, never exact values, for", "Gold members", "===="], []],
    ["a rule under an item is no heading", ["## Usually shown balances", "", "- see below", "---", "", "### Gold", "", "Intro.", "", Q], Q, ["## Usually shown balances", "### Gold"], [], [], ["Intro."], []],
    ["a sign inside a code fence is no heading", ["# Maximum balances (upper limits)", "", "```", "# Not this", "```", "", Q], Q, ["# Maximum balances (upper limits)"], [], [], ["```", "# Not this", "```"], []],
    ["a fence of the other sign", ["# Upper limits", "", "~~~", "# Not this", "~~~", "", Q], Q, ["# Upper limits"], [], [], ["~~~", "# Not this", "~~~"], []],
    ["a line that only begins like a fence hides no heading", ["```js``` is code in a line", "", "# Upper limits only", "", Q], Q, ["# Upper limits only"], [], [], ["# Upper limits only"], []],
    ["a longer fence holds a shorter one", ["````", "```", "# Not this", "````", "", "# Upper limits only", "", Q], Q, ["# Upper limits only"], [], [], ["# Upper limits only"], []],
    ["a fence never closed is no fence", ["# Top", "", "```", "code", "", "## Upper limits only", "", Q], Q, ["# Top", "## Upper limits only"], [], [], ["## Upper limits only"], []],
    ["a rule under an item that runs on is no heading", ["## Upper limits only", "", "- item", "continued", "---", "", Q], Q, ["## Upper limits only"], [], [], ["- item", "continued", "---"], []],
    ["a rule under a row, a quotation, a numbered item or text set in is no heading", ["## Upper limits only", "", "| a |", "---", "", "> said", "---", "", "1. one", "---", "", "    set in", "---", "", Q], Q, ["## Upper limits only"], [], [], ["    set in", "---"], []],
    ["an underline that is the quote's own first line makes no heading", ["Limits apply", "---", "The balance is 100."], "---\nThe balance is 100.", [], ["Limits apply"], [], [], []],
    ["a line of a blank that is not a space or a tab is text", ["Holds only for some:", "\u00a0", Q], Q, [], ["Holds only for some:", "\u00a0"], [], [], []],
  ];
  for (const [what, lines, quoted, headings, before, after, above, below] of cases) {
    const criteria = `${lines.join("\n")}\n`;
    assert.equal(around(criteria, quoted), said(headings, before, after, above, below), what);
  }
  // A line with nothing on it but a character that is not seen is text, and refused as such, not passed over.
  for (const blank of ["\ufeff", "\u2028", "\u000b", "\u000c", "\u200b"]) {
    const criteria = `Holds only for some:\n${blank}\nNote.\n${Q}\n`;
    assert.deepEqual(interpretationOf(base(criteria, Q), criteria), { ok: false, refusal: "the quote or a line shown with it holds characters that are not seen" }, JSON.stringify(blank));
  }
  // A long line of blanks after the sign takes no time to tell from a heading.
  const slow = `# ${" ".repeat(150_000)}#\n\n\n${Q}\n`;
  const began = Date.now();
  assert.deepEqual(interpretationOf(base(slow, Q), slow), { ok: false, refusal: "more text stands around the quote than can be shown" });
  assert.ok(Date.now() - began < 2_000, `${Date.now() - began} ms`);
  // Nor do a great many openings of a fence that is never closed.
  for (const opening of ["~~~x", "```x", "~~~~", "````"]) {
    const many = `${`${opening}\n`.repeat(35_000)}\n# Upper limits\n\n${Q}\n`;
    const from = Date.now();
    const text = textOf(base(many, Q), many);
    assert.ok(text.includes("the outermost first:\n> # Upper limits\n"), opening);
    assert.ok(Date.now() - from < 2_000, `${opening}: ${Date.now() - from} ms`);
  }
  // More than can be shown, in any of the five: nothing is rendered. Six hundred code units with their line breaks are shown; one more is not.
  const of = (length: number) => "w".repeat(length);
  const places: ((much: string) => string)[] = [(much) => `${much}\n${Q}\n`, (much) => `${Q}\n${much}\n`, (much) => `${much}\n\n${Q}\n`, (much) => `${Q}\n\n${much}\n`, (much) => `# ${much.slice(2)}\n\nx\n\n${Q}\n\nx\n`];
  for (const place of places) {
    for (const much of [of(600), `${of(299)}\n${of(300)}`]) assert.ok(interpretationOf(base(place(much), Q), place(much)).ok);
    for (const much of [of(601), `${of(300)}\n${of(300)}`]) {
      if (place === places[4] && much.includes("\n")) continue;
      assert.deepEqual(interpretationOf(base(place(much), Q), place(much)), { ok: false, refusal: "more text stands around the quote than can be shown" });
    }
  }
});

test("what cannot be rendered is refused in fixed words that hold nothing of the binding or the criteria", () => {
  const refusal = (binding: BindingV2, criteria: string) => {
    const rendered = interpretationOf(binding, criteria);
    assert.ok(!rendered.ok);
    assert.ok(INTERPRETATION_REFUSALS.includes(rendered.refusal));
    return rendered.refusal;
  };
  assert.equal(refusal(parsed(), `${CRITERIA} `), "the criteria text is not the revision the binding is for");
  assert.equal(refusal(parsed(), "\ud800"), "the criteria text is not well-formed text");
  assert.equal(refusal(parsed(CRITERIA, (binding) => (binding.templateVersion = 2)), CRITERIA), "the binding was made under another wording of the interpretation");
  assert.equal(refusal(parsed(CRITERIA, (binding) => (binding.quote = { start: START, end: CRITERIA.length + 1 })), CRITERIA), "the quote lies outside the criteria text");
  assert.equal(refusal(parsed(CRITERIA, (binding) => ((binding.expected as Raw).end = 400)), CRITERIA), "a value's place is not on one line inside the quote");
  assert.equal(refusal(parsed(CRITERIA, (binding) => (((binding.steps as Raw[])[9]!.expected as Raw).end = 400)), CRITERIA), "a value's place is not on one line inside the quote");
  assert.equal(refusal(parsed(CRITERIA, (binding) => (binding.confirmations = [{ code: "not-a-rate", start: 0, end: CRITERIA.length + 1 }])), CRITERIA), "a confirmation's place lies outside the criteria text");
  // A quote that is not whole lines would leave the rest of a line unshown: the middle of a line, from the line
  // break above it, and with the line break after it.
  const parts: [string, number, number][] = [
    ["If the member is not premium, the balance is 100 or more.\n", 30, 48],
    ["A.\nIt is never true that\nthe balance is 100.\n", 24, 44],
    ["The balance is 100\nor more.\n", 0, 19],
    ["The balance is 100\r\nor more.\r\n", 0, 19],
  ];
  for (const [criteria, start, end] of parts) {
    const binding = parsed(criteria, (binding) => {
      const quoted = criteria.slice(start, end);
      binding.quote = { start, end };
      binding.expected = { start: quoted.indexOf("100"), end: quoted.indexOf("100") + 3, value: "100" };
      (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
      binding.confirmations = [];
    });
    assert.equal(refusal(binding, criteria), "the quote is not whole lines of the criteria text", JSON.stringify(criteria));
  }
  // A value's place that runs over a line break.
  const two = "The balance\nis 100.\n";
  assert.equal(
    refusal(
      parsed(two, (binding) => {
        binding.quote = { start: 0, end: two.length - 1 };
        binding.expected = { start: 8, end: 15, value: "100" };
        (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
        binding.confirmations = [];
      }),
      two,
    ),
    "a value's place is not on one line inside the quote",
  );
  // Characters that are not seen: in the quote, and in each kind of text shown with it, one at a time.
  const Q = "The balance is 100.";
  for (const unseen of ["\u200b", "\u202e", "\u00ad", "\r", "\u0007", "\u2028", "\ufeff", "\u034f", "\u115f", "\u1160", "\u2800", "\u3164"]) {
    const odd = `No${unseen}te`;
    const texts: [string, string][] = [
      ["the quote", `Fine.\n\nThe bal${unseen}ance is 100.\n`],
      ["a heading", `# ${odd}\n\nFine.\n\n${Q}\n`],
      ["a line directly above", `Fine.\n\n${odd}\n${Q}\n`],
      ["a line directly below", `Fine.\n\n${Q}\n${odd}\n`],
      ["the lines above those", `${odd}\nFine.\n\n${Q}\n`],
      ["the lines below those", `${Q}\n\nFine.\n${odd}\n`],
    ];
    for (const [what, criteria] of texts) {
      const quoted = criteria.split("\n").find((line) => line.includes("100"))!;
      const start = criteria.indexOf(quoted);
      const binding = parsed(criteria, (binding) => {
        binding.quote = { start, end: start + quoted.length };
        binding.expected = { start: quoted.indexOf("100"), end: quoted.indexOf("100") + 3, value: "100" };
        (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
        binding.confirmations = [];
      });
      assert.equal(refusal(binding, criteria), "the quote or a line shown with it holds characters that are not seen", `${what}: ${JSON.stringify(criteria)}`);
    }
    // And in what a question marks, which here is shown nowhere else.
    const far = `Fine.\n\n${Q}\n\nFine.\n\nFine.\n\n${odd}\n`;
    const marks = parsed(far, (binding) => {
      binding.quote = { start: 7, end: 7 + Q.length };
      binding.expected = { start: 15, end: 18, value: "100" };
      (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
      binding.confirmations = [{ code: "not-a-rate", start: far.indexOf("No"), end: far.indexOf("te\n") + 2 }];
    });
    assert.equal(refusal(marks, far), "the quote or a line shown with it holds characters that are not seen", JSON.stringify(far));
  }
  // A place that begins or ends inside a pair of code units that make one character.
  const pair = `# Points \ud83d\ude00\n\n${Q}\n`;
  const cut = parsed(pair, (binding) => {
    binding.quote = { start: pair.indexOf(Q), end: pair.indexOf(Q) + Q.length };
    binding.expected = { start: 15, end: 18, value: "100" };
    (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
    binding.confirmations = [{ code: "not-a-rate", start: 0, end: 10 }];
  });
  assert.equal(refusal(cut, pair), "a text or a place holds half a character");
  // A line that ends with a carriage return and a line feed is a line: the carriage return is not shown and not refused.
  const windows = "# Points\r\n\r\nThe balance is 100.\r\n";
  const start = windows.indexOf("The");
  const text = textOf(
    parsed(windows, (binding) => {
      binding.quote = { start, end: windows.length - 2 };
      binding.expected = { start: 15, end: 18, value: "100" };
      (binding.steps as Raw[])[9]!.expected = { from: "literal", value: "1" };
      binding.confirmations = [];
    }),
    windows,
  );
  assert.ok(text.includes("\n> The balance is 100.\nThe headings it stands under, as far as the engine tells a heading, the outermost first:\n> # Points\n") && !text.includes("\r"));
});
