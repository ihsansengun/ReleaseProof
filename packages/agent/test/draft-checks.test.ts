// Drafted checks: suggestions for approved checks, made by software from a criteria text and a page inventory.
// What is held here: that code, and not a proposer, builds every binding and takes every value from the criteria
// text; that only what the engine's own rules for approval have nothing against is kept; that a hostile reply is
// refused with nothing of it repeated; that every line is accounted for; and what the two proposers that cost
// nothing can and cannot do. No browser is started, no model is called and nothing is sent anywhere: the
// inventories are written by hand, in the shape the engine's inventory of pages writes. All data is synthetic.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { afterJourneyNote, ANOTHER_LINES_FIGURE, CONDITION_VALUES_THAT_STAND, criteriaLines, DRAFT_DEFAULTS, DRAFT_LIMITS, draftChecks, draftInputProblems, draftInputSha256, DraftInventory, FixtureProposer, JOURNEY_REFUSALS, NOT_HANDED_BACK, NOT_PROPOSED_REASONS, PAID_RUN_NEEDS_JOURNEY, PROPOSERS_OWN_VALUE, readAfterJourneyNote, RulesProposer, type ConditionValueSource, type DraftInput, type DraftOptions, type DraftSet, type Proposer, type Rejected } from "../src/draft/propose.ts";
import { firstAskOf, repairAskOf } from "../src/draft/model-proposer.ts";
import * as KIT from "../src/remote/approval-kit.ts";
import { AFFIRMED, afterJourneySetProblems, BindingV2, bindingV2Sha256, FORMAT_2, interpretationOf, JOURNEY_ESTABLISHES_STATE, NOTHING_ELSE_GOVERNS, questionsOf, TEMPLATE_VERSION } from "../src/remote/binding-v2.ts";
import { checkProblems, PAIR_WORDS } from "../src/remote/check-rules.ts";
import { assembled, INVENTORY_LIMITS, type InventoryElement, type InventoryPage } from "../src/remote/inventory.ts";
import { sha256Hex } from "../src/remote/request.ts";
import { SAFEGUARD_VERSION } from "../src/remote/safeguard.ts";
import { JOURNEY_QUOTE, pairOf, READ_QUOTE, sealed, type Raw } from "./read-after-journey-pair.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "..", "src");
const source = readFileSync(path.join(SRC, "draft", "propose.ts"), "utf8");

// ---- inventories written by hand ---------------------------------------------------

const shown = (value: string) => ({ by: "testid" as const, value });
const role = (role: string, name: string) => ({ by: "role" as const, role, name });
const element = (locator: InventoryElement["locator"], kind: InventoryElement["kind"], nearbyText: string, secretField = false): InventoryElement => ({ locator, kind, nearbyText, secretField });
const page = (path: string, title: string, elements: InventoryElement[], change: Partial<InventoryPage> = {}): InventoryPage => ({ path, title, elements, truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false, ...change });
// Put together by the inventory's own function, so that it has the inventory's own shape and hash. The type says
// the same at compile time: what the inventory writes is what the drafts read.
const inventoryOf = (pages: InventoryPage[]): DraftInventory => assembled("https://app.example", pages);
const inputOf = (text: string, inventory: DraftInventory, change: Partial<DraftInput> = {}): DraftInput => ({ criteria: { revisionId: "revision-1", sha256: sha256Hex(text), text }, inventory, fixtures: [], maxProposals: 50, ...change });

const drafted = async (input: DraftInput, proposer: Proposer, options?: DraftOptions): Promise<DraftSet> => {
  const set = await draftChecks(input, proposer, options);
  assert.ok(!("refused" in set), JSON.stringify(set));
  return set;
};
const recorded = (proposals: unknown[], notProposed: unknown[] = []) => new FixtureProposer({ proposals, notProposed });

/** What an approval screen asks of the engine before a person is shown a check: nothing refused, and here nothing asked either. */
function approvable(binding: Record<string, unknown>, criteria: string): void {
  // A draft carries nothing of an approver's own.
  for (const key of ["affirmed", "governing", "confirmations", "interpretationSha256"]) assert.ok(!(key in binding), `a draft carries ${key}`);
  const whole = BindingV2.parse({ ...binding, confirmations: [], affirmed: AFFIRMED, governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS }, interpretationSha256: "0".repeat(64) });
  const asked = questionsOf(whole, criteria);
  assert.ok(asked.ok, JSON.stringify(asked));
  assert.deepEqual(asked.questions, []);
  const rendered = interpretationOf(whole, criteria);
  assert.ok(rendered.ok, JSON.stringify(rendered));
  assert.deepEqual(FORMAT_2.problems({ ...whole, interpretationSha256: rendered.sha256 }, criteria), []);
}

// ---- the dogfooding statements --------------------------------------------------------
// The three statements the owner approved for the dashboard's preview, word for word, and the checks a person
// wrote for them by hand (the dashboard's scripts/dogfood/checks.ts, `proposalsFor`), written out again here.

const D1 = "The results page of the prepared run Checkout loyalty points shows 2 requirements as verified.";
const D2 = "The results page of the prepared run Checkout loyalty points shows 1 requirement as unverified.";
const D8 = "The overview of the prepared workspace shows 8 requirements as verified.";
const DOGFOOD = `${D1}\n\n${D2}\n\n${D8}\n`;
const RESULTS = "/runs/a0000000-0000-4000-8000-000000000402/results";
const dogfoodInventory = inventoryOf([
  page(RESULTS, "Checkout loyalty points", [element(shown("count-verified"), "number", "Verified"), element(shown("count-not-verified"), "number", "Not verified"), element(shown("count-failed"), "number", "Failed")]),
  page("/overview", "Overview", [element(shown("total-verified"), "number", "Verified"), element(shown("total-not-verified"), "number", "Not verified")]),
]);
const byHand = (id: string, statement: string, expected: string, pagePath: string, testId: string, condition: { testId: string; value: string }, criteria = DOGFOOD) => {
  const start = criteria.indexOf(statement);
  const place = statement.indexOf(expected);
  const reading = (value: string) => ({ path: pagePath, locator: { by: "testid", value }, valueKind: "number", unit: "plain" });
  return {
    formatVersion: 2, id, snapshotId: "revision-1", snapshotSha256: sha256Hex(criteria), quote: { start, end: start + statement.length },
    locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 },
    setup: { kind: "fresh-browser" },
    steps: [{ kind: "see", reading: reading(condition.testId), expected: { from: "literal", value: condition.value } }],
    observation: reading(testId), expected: { start: place, end: place + expected.length, value: expected },
    comparison: { operator: "equals" }, safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1,
  };
};
const DOGFOOD_BY_HAND = [
  byHand("dogfood-statement-1", D1, "2", RESULTS, "count-verified", { testId: "count-not-verified", value: "1" }),
  byHand("dogfood-statement-2", D2, "1", RESULTS, "count-not-verified", { testId: "count-verified", value: "2" }),
  byHand("dogfood-statement-8", D8, "8", "/overview", "total-verified", { testId: "total-not-verified", value: "6" }),
];

test("the rules proposer drafts two of the three dogfooding statements as a person wrote them, each waiting for a person since its condition is the other's answer, and says why not the third", async () => {
  const set = await drafted(inputOf(DOGFOOD, dogfoodInventory), new RulesProposer());
  assert.equal(set.kind, "suggestions-not-approved");
  assert.deepEqual(set.proposer, { kind: "rules", label: "rules of the engine's own, no model", paid: false });
  // Each condition's value is the number the other statement states: another statement's answer, which is no basis
  // for a precondition (the owner's approval of docs/design/PRECONDITION-SUPPORT.md, 3 December 2026; this is the
  // reciprocal pair the owner rejected for dogfooding statements 1 and 2). So neither is a proposal: each waits for
  // a person, with the value said to be what it is. Until that approval both stood as proposals.
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.needsConditionValue.map(({ line, conditions }) => ({ line, conditions })), [
    { line: 1, conditions: [{ step: 1, path: RESULTS, locator: shown("count-not-verified"), suggestedValue: "1", standing: "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition" }] },
    { line: 3, conditions: [{ step: 1, path: RESULTS, locator: shown("count-verified"), suggestedValue: "2", standing: "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition" }] },
  ]);
  // Field by field what was written by hand, but for the name: the element, the neighbouring count seen first and
  // its value (which here is the number the other statement states), the place of the expected value, the times.
  assert.deepEqual({ ...set.needsConditionValue[0]!.bindingIfConfirmed, id: "dogfood-statement-1" }, DOGFOOD_BY_HAND[0]);
  assert.deepEqual({ ...set.needsConditionValue[1]!.bindingIfConfirmed, id: "dogfood-statement-2" }, DOGFOOD_BY_HAND[1]);
  for (const one of set.needsConditionValue) {
    approvable(one.bindingIfConfirmed, DOGFOOD);
    assert.deepEqual(one.questions, []);
    // Where the condition's value came from is said by code, in the draft.
    assert.match(one.notes.join("\n"), /is the number line [13] of the criteria text states/);
    assert.match(one.rationale, /^Rules, no model\./);
  }
  // The third statement's element is found, and no value is known for the condition a check must have: the only
  // other count of its page is stated nowhere in the criteria text, and what a page shows is not in an inventory.
  assert.deepEqual(set.notProposed.map(({ line, reason, by }) => ({ line, reason, by })), [{ line: 5, reason: "no-condition-value", by: "proposer" }]);
  assert.deepEqual(set.rejected, []);
  assert.deepEqual(set.replyProblems, []);
  assert.equal(set.lines, 3);
  assert.equal(set.repairRounds, 0);
});

test("recorded suggestions for the dogfooding statements would be the checks a person wrote, and wait for the values only their author stated", async () => {
  const see = (pagePath: string, testId: string, value: string) => ({ kind: "see", path: pagePath, locator: shown(testId), value: { from: "literal", value } });
  const set = await drafted(
    inputOf(DOGFOOD, dogfoodInventory),
    recorded([
      { line: 5, id: "dogfood-statement-8", setup: { kind: "fresh-browser" }, steps: [see("/overview", "total-not-verified", "6")], observation: { path: "/overview", locator: shown("total-verified") }, rationale: "The overview's count of verified requirements." },
      { line: 1, id: "dogfood-statement-1", setup: { kind: "fresh-browser" }, steps: [see(RESULTS, "count-not-verified", "1")], observation: { path: RESULTS, locator: shown("count-verified") }, rationale: "The run's count of verified requirements." },
      { line: 3, number: 1, id: "dogfood-statement-2", setup: { kind: "fresh-browser" }, steps: [see(RESULTS, "count-verified", "2")], observation: { path: RESULTS, locator: shown("count-not-verified") }, rationale: "The run's count of requirements that are not verified." },
    ]),
  );
  assert.deepEqual(set.proposer, { kind: "fixture", label: "recorded suggestions, no live model", paid: false });
  // Each condition's value (1, 2 and 6) is the reply's own, as it was the author's own in the checks written by
  // hand. So none of the three is a proposal: each waits for that value from someone who knows the page. What
  // each would be, were the value confirmed, is the check a person wrote, field by field.
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.needsConditionValue.map((one) => one.bindingIfConfirmed), DOGFOOD_BY_HAND);
  assert.deepEqual(set.needsConditionValue.map(({ line, id, conditions }) => ({ line, id, conditions })), [
    { line: 1, id: "dogfood-statement-1", conditions: [{ step: 1, path: RESULTS, locator: shown("count-not-verified"), suggestedValue: "1", standing: "unverified suggestion of the proposer, not from the criteria" }] },
    { line: 3, id: "dogfood-statement-2", conditions: [{ step: 1, path: RESULTS, locator: shown("count-verified"), suggestedValue: "2", standing: "unverified suggestion of the proposer, not from the criteria" }] },
    { line: 5, id: "dogfood-statement-8", conditions: [{ step: 1, path: "/overview", locator: shown("total-not-verified"), suggestedValue: "6", standing: "unverified suggestion of the proposer, not from the criteria" }] },
  ]);
  for (const one of set.needsConditionValue) {
    approvable(one.bindingIfConfirmed, DOGFOOD);
    assert.match(one.notes.join("\n"), /is the proposer's own\. It is not from the criteria text, and nothing here holds it against anything/);
  }
  // A line that waits is accounted for by that: it is in no other list.
  assert.deepEqual([set.notProposed, set.rejected, set.replyProblems], [[], [], []]);
});

// ---- the synthetic store's two approved statements ---------------------------------------
// The two statements the owner approved for the synthetic store, word for word, with the store's original
// requirement beside them, and the journey the demonstration's author wrote for each by hand.

const S1 = "With two Canvas Tote Bags in the cart, the cart subtotal is $49.98.";
const S2 = "With two Canvas Tote Bags in the cart, the cart shows 49 purchase points for this purchase.";
const O1 = "After a customer's first paid order of $24.99 the loyalty balance is 124 points.";
const STORE = `Shop demonstration statements\n\n${S1}\n\n${S2}\n\n${O1}\n`;
const SETUP = { name: "new-customer", method: "POST" as const, path: "/api/test/customers", body: '{"key":"{{key}}"}', fields: ["email", "password"] };
// Written by hand as a person who knows the store would list it. (An inventory that was taken opens each page with
// nothing stored and no setup, and may not show what a signed-in cart shows.)
const storeInventory = inventoryOf([
  page("/", "Store", [element(role("button", "Add Canvas Tote Bag to cart"), "button", "Canvas Tote Bag | $#")]),
  page("/login", "Sign in", [element(role("textbox", "Email"), "field", "Email"), element(role("textbox", "Password"), "field", "Password", true), element(role("button", "Sign in"), "button", "Sign in")]),
  page("/cart", "Your cart", [
    element(role("spinbutton", "Quantity for Canvas Tote Bag"), "field", "Quantity for Canvas Tote Bag"),
    element(role("button", "Update quantity for Canvas Tote Bag"), "button", "Update"),
    element(shown("cart-subtotal"), "amount", "Subtotal"),
    element(shown("potential-points"), "number", "You could earn"),
  ]),
]);
const SUBTOTAL = { path: "/cart", locator: shown("cart-subtotal") };
const POINTS = { path: "/cart", locator: shown("potential-points") };
const signIn = [
  { kind: "open", path: "/login" },
  { kind: "fill", path: "/login", locator: role("textbox", "Email"), value: { from: "fixture", field: "email" } },
  { kind: "fill", path: "/login", locator: role("textbox", "Password"), value: { from: "fixture", field: "password" } },
  { kind: "act", path: "/login", locator: role("button", "Sign in"), expects: { write: "one", method: "POST", path: "/login" } },
];
const addTote = [{ kind: "open", path: "/" }, { kind: "act", path: "/", locator: role("button", "Add Canvas Tote Bag to cart"), expects: { write: "one", method: "POST", path: "/" } }];
const twoTotes = [
  { kind: "open", path: "/cart" },
  { kind: "fill", path: "/cart", locator: role("spinbutton", "Quantity for Canvas Tote Bag"), value: { from: "literal", text: "2" } },
  { kind: "act", path: "/cart", locator: role("button", "Update quantity for Canvas Tote Bag"), expects: { write: "one", method: "POST", path: "/cart" } },
];
const storeByHand = (id: string, statement: string, value: string, steps: unknown[], observation: unknown) => {
  const start = STORE.indexOf(statement);
  const place = statement.lastIndexOf(value);
  return {
    formatVersion: 2, id, snapshotId: "revision-1", snapshotSha256: sha256Hex(STORE), quote: { start, end: start + statement.length },
    locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 },
    setup: { kind: "fixture", method: "POST", path: "/api/test/customers", body: '{"key":"{{key}}"}' },
    steps, observation, expected: { start: place, end: place + value.length, value },
    comparison: { operator: "equals" }, safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1,
  };
};

test("recorded suggestions for the store's two statements would be the journeys written by hand, with the setup taken from what was offered, and wait for a person to approve the journey and the values only their author stated", async () => {
  const subtotal = { ...SUBTOTAL, valueKind: "amount", unit: "currency-units" };
  const points = { ...POINTS, valueKind: "number", unit: "plain" };
  const seen = (reading: unknown, value: string) => ({ kind: "see", reading, expected: { from: "literal", value } });
  const said = (reading: typeof SUBTOTAL, value: unknown) => ({ kind: "see", ...reading, value });
  const literal = (value: string) => ({ from: "literal", value });
  const set = await drafted(
    inputOf(STORE, storeInventory, { fixtures: [SETUP] }),
    recorded(
      [
        // The last condition of each is the number the other statement states: named by its line, and taken from the text by code.
        { line: 5, id: "cart-points-two-totes", setup: { kind: "fixture", name: "new-customer" }, steps: [...signIn, ...addTote, said(POINTS, literal("24")), said(SUBTOTAL, literal("24.99")), ...twoTotes, said(SUBTOTAL, { from: "line", line: 3, number: 1 })], observation: POINTS, rationale: "The number in the sentence about what this purchase earns." },
        { line: 3, id: "cart-subtotal-two-totes", setup: { kind: "fixture", name: "new-customer" }, steps: [...signIn, ...addTote, said(SUBTOTAL, literal("24.99")), said(POINTS, literal("24")), ...twoTotes, said(POINTS, { from: "line", line: 5, number: 1 })], observation: SUBTOTAL, rationale: "The amount beside the word Subtotal." },
      ],
      [{ line: 7, reason: "unsupported-step", note: "It needs a paid purchase, which no step here can make." }],
    ),
  );
  // Each signs in, adds an item and types a quantity: a journey nobody approved, so neither is a proposal. The values
  // seen before the second item is added (24 and 24.99) are stated nowhere in the criteria text: they are the
  // reply's own, and listed with it. What each would be is the journey written by hand.
  assert.deepEqual([set.proposals, set.needsConditionValue], [[], []]);
  assert.deepEqual(set.needsJourneyApproval.map((one) => one.kind), ["needs-journey-approval-not-a-proposal", "needs-journey-approval-not-a-proposal"]);
  assert.deepEqual(set.needsJourneyApproval[0]!.journey.map((one) => [one.step, one.kind, one.kind === "fill" ? one.value : one.kind === "act" ? one.expects : [one.name, one.method, one.path]]), [
    [0, "setup", ["new-customer", SETUP.method, SETUP.path]],
    [2, "fill", { from: "fixture", field: "email" }],
    [3, "fill", { from: "fixture", field: "password" }],
    [4, "act", { write: "one", method: "POST", path: "/login" }],
    [6, "act", { write: "one", method: "POST", path: "/" }],
    [10, "fill", { from: "literal", suggestedText: "2", standing: "unverified suggestion of the proposer, not from the criteria" }],
    [11, "act", { write: "one", method: "POST", path: "/cart" }],
  ]);
  assert.ok(set.needsJourneyApproval.every((one) => one.journey.every((step) => step.standing === "a step of a journey the proposer suggests: nobody has approved it")));
  // The last condition of each, the number the other statement states, is listed too: another statement's answer is
  // no basis for a precondition (3 December 2026), so a person states it or replaces it with the journey.
  assert.deepEqual(set.needsJourneyApproval.map((one) => one.conditions.map(({ step, suggestedValue, standing }) => [step, suggestedValue, standing === "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition" ? "another line" : "own"])), [
    [[7, "24.99", "own"], [8, "24", "own"], [12, "49", "another line"]],
    [[7, "24", "own"], [8, "24.99", "own"], [12, "49.98", "another line"]],
  ]);
  assert.deepEqual(set.needsJourneyApproval.map((one) => one.bindingIfApproved), [
    storeByHand("cart-subtotal-two-totes", S1, "49.98", [...signIn, ...addTote, seen(subtotal, "24.99"), seen(points, "24"), ...twoTotes, seen(points, "49")], subtotal),
    storeByHand("cart-points-two-totes", S2, "49", [...signIn, ...addTote, seen(points, "24"), seen(subtotal, "24.99"), ...twoTotes, seen(subtotal, "49.98")], points),
  ]);
  for (const one of set.needsJourneyApproval) approvable(one.bindingIfApproved, STORE);
  // The heading states no number, which code says; the original requirement is left as the proposer left it.
  assert.deepEqual(set.notProposed.map(({ line, reason, by }) => ({ line, reason, by })), [{ line: 1, reason: "no-number", by: "code" }, { line: 7, reason: "unsupported-step", by: "proposer" }]);
  assert.deepEqual(set.rejected, []);
});

test("the rules proposer drafts nothing for a statement that words a state to be brought about first", async () => {
  const set = await drafted(inputOf(STORE, storeInventory, { fixtures: [SETUP] }), new RulesProposer());
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.notProposed.map(({ line, reason }) => ({ line, reason })), [{ line: 1, reason: "no-number" }, { line: 3, reason: "unsupported-step" }, { line: 5, reason: "unsupported-step" }, { line: 7, reason: "unsupported-step" }]);
});

// ---- the rules proposer, rule by rule ------------------------------------------------

test("the rules proposer chooses by words, and says so where they do not single out one element", async () => {
  const pages = [
    page("/summary", "Summary", [element(shown("open-tickets"), "number", "Open tickets"), element(shown("closed-tickets"), "number", "Closed tickets"), element(shown("total-due"), "amount", "Total due"), element(shown("note"), "text", "Tickets")]),
    page("/archive", "Archive", [element(shown("archived-a"), "number", "Archived items"), element(shown("archived-b"), "number", "Archived items")]),
  ];
  const text = ["The summary shows 3 open tickets.", "The summary shows 5 closed tickets.", "The total due is $12.50.", "The archive shows 7 archived items.", "The summary shows 4 invoices.", "The summary shows 2 open tickets and 6 closed tickets."].join("\n\n") + "\n";
  const set = await drafted(inputOf(text, inventoryOf(pages)), new RulesProposer());
  const told = Object.fromEntries(set.notProposed.map((one) => [one.line, one.reason]));
  // Two counts of one page, each stated by a line: each is the other's condition. That is another statement's answer,
  // so every draft waits for a person (3 December 2026), and none is a proposal.
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.needsConditionValue.map((one) => [one.line, (one.bindingIfConfirmed.observation as { locator: { value: string } }).locator.value, (one.bindingIfConfirmed.steps as { reading: { locator: { value: string } }; expected: unknown }[])[0]!.reading.locator.value, (one.bindingIfConfirmed.steps as { expected: unknown }[])[0]!.expected]), [
    [1, "open-tickets", "closed-tickets", { from: "literal", value: "5" }],
    [3, "closed-tickets", "open-tickets", { from: "literal", value: "3" }],
    // An amount is looked for among amounts only. Its condition is the nearest line's number for another element of its page, whatever that element shows.
    [5, "total-due", "closed-tickets", { from: "literal", value: "5" }],
  ]);
  for (const one of set.needsConditionValue) approvable(one.bindingIfConfirmed, text);
  assert.deepEqual([set.needsConditionValue[2]!.bindingIfConfirmed.observation, set.needsConditionValue[2]!.bindingIfConfirmed.expected], [{ path: "/summary", locator: shown("total-due"), valueKind: "amount", unit: "currency-units" }, { start: 18, end: 23, value: "12.50" }]);
  // Two elements with the same words: neither is chosen.
  assert.equal(told[7], "ambiguous-element");
  // No element shares a word with the line. (An element that shows text is never a candidate.)
  assert.equal(told[9], "no-element");
  // Two numbers in one line: not drafted by these rules.
  assert.equal(told[11], "unsupported-step");
  assert.deepEqual(set.rejected, []);
});

test("the rules proposer never states a value for a condition that the criteria text does not state", async () => {
  // One count of a page stated, and a neighbour beside it that no line speaks of: there is nothing to see on the way.
  const text = "The summary shows 3 open tickets.\n";
  const set = await drafted(inputOf(text, inventoryOf([page("/summary", "Summary", [element(shown("open-tickets"), "number", "Open tickets"), element(shown("closed-tickets"), "number", "Closed tickets")])])), new RulesProposer());
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.notProposed.map(({ line, reason }) => ({ line, reason })), [{ line: 1, reason: "no-condition-value" }]);
  assert.match(set.notProposed[0]!.note, /what a page shows is not in an inventory/);
});

// ---- what code says of a line, whatever a proposer says ----------------------------------

const PLAIN_PAGE = [page("/summary", "Summary", [element(shown("open-tickets"), "number", "Open tickets"), element(shown("closed-tickets"), "number", "Closed tickets"), element(role("textbox", "Search"), "field", "Search"), element(role("textbox", "Password"), "field", "Password", true), element(role("textbox", "Access token"), "field", "Access token"), element(role("button", "Refresh"), "button", "Refresh"), element(shown("note"), "text", "A note")]), page("/gone", "", [], { notTaken: "error-answer" })];
const plainInventory = inventoryOf(PLAIN_PAGE);
const OPEN = { path: "/summary", locator: shown("open-tickets") };
const CLOSED = { path: "/summary", locator: shown("closed-tickets") };
/**
 * A suggestion that stands, for a line that states one number: read in one count, after its neighbour was seen.
 * The neighbour's value is taken from the line's own quote, the one source of a condition's value that still
 * stands (`CONDITION_VALUES_THAT_STAND`). (Until the owner approved the precondition design of 3 December 2026 it
 * was the figure another line states; that no longer stands, since another statement's answer is no basis for a
 * precondition, and is held in the test of that list below. The tests that use this one are about other things:
 * hostile replies, limits, accounting, repair. Where one of them took a value from another line for the same
 * reason, it takes it from its own quote now.)
 */
const sound = (line: number, change: Record<string, unknown> = {}) => ({ line, id: `check-${line}`, setup: { kind: "fresh-browser" }, steps: [{ kind: "see", ...CLOSED, value: { from: "quote", number: 1 } }], observation: OPEN, rationale: "The count beside the words Open tickets.", ...change });

test("a line the engine's wording rules refuse has no draft, whatever the proposer says of it", async () => {
  const lines = [
    "The summary shows 3 open tickets.",
    "The summary shows at least 3 open tickets.",
    "The summary does not show 3 open tickets.",
    "The summary shows between 3 and 5 open tickets.",
    "The summary shows about 3 open tickets.",
    "The summary shows 3 more open tickets.",
    "The summary shows open tickets.",
    "The summary shows 3 open‮ tickets.",
    "The summary shows **3** open tickets.",
  ];
  // And the line every condition takes its value from, which the proposer says nothing of.
  const text = `${lines.join("\n\n")}\n\nThe summary shows 5 closed tickets.\n`;
  const at = (index: number) => index * 2 + 1;
  // The proposer proposes every line, and says of none that it cannot be checked.
  const set = await drafted(inputOf(text, plainInventory), recorded(lines.map((_line, index) => sound(at(index)))));
  assert.deepEqual(set.proposals.map((one) => one.line), [1]);
  approvable(set.proposals[0]!.binding, text);
  const told = Object.fromEntries(set.notProposed.map((one) => [one.line, [one.reason, one.by]]));
  for (const index of [1, 2, 3, 4, 5]) assert.deepEqual(told[at(index)], ["not-an-equality", "code"], lines[index]);
  assert.deepEqual(told[at(6)], ["no-number", "code"]);
  // Characters that are not seen, or that change the direction of reading, and marks of emphasis: the text is not judged at all.
  for (const index of [7, 8]) assert.deepEqual(told[at(index)], ["text-not-judged", "code"], lines[index]);
  // The reasons are the engine's own sentences.
  assert.match(set.notProposed.find((one) => one.line === at(1))!.note, /words a bound, a comparison, a range or an approximation/);
  assert.match(set.notProposed.find((one) => one.line === at(2))!.note, /words a negation/);
  assert.match(set.notProposed.find((one) => one.line === at(7))!.note, /not plain text|characters that are not seen/);
  // And each proposal for such a line is listed as not kept: none is dropped without a word.
  assert.deepEqual(set.rejected.map((one) => one.line), [3, 5, 7, 9, 11, 13, 15, 17]);
  for (const one of set.rejected) assert.deepEqual(one.reasons, ["the line it names is one the engine's rules take for no check"]);
  // The reader of lines says the same by itself.
  assert.deepEqual(criteriaLines(inputOf(text, plainInventory).criteria).map((line) => line.standing.ok), [true, false, false, false, false, false, false, false, false, true]);
});

test("the expected value, its place, the quote, the hashes and the times are code's: a proposer names a line and a number of it, and nothing else", async () => {
  const text = "A heading\n\nThe summary shows 1,250 open tickets and 5 closed tickets.\n";
  const set = await drafted(
    inputOf(text, plainInventory),
    recorded([
      sound(3, { id: "first", number: 1, steps: [{ kind: "see", ...CLOSED, value: { from: "quote", number: 2 } }] }),
      sound(3, { id: "second", number: 2, observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] }),
    ]),
  );
  assert.equal(set.proposals.length, 2);
  const [first, second] = set.proposals.map((one) => one.binding as Record<string, any>);
  const line = "The summary shows 1,250 open tickets and 5 closed tickets.";
  // The quote is the whole line, by its place in the text; the value is the number as written there, without its comma.
  assert.deepEqual(first!.quote, { start: text.indexOf(line), end: text.indexOf(line) + line.length });
  assert.deepEqual(first!.expected, { start: line.indexOf("1,250"), end: line.indexOf("1,250") + 5, value: "1250" });
  assert.deepEqual(first!.steps[0].expected, { from: "quote", start: line.indexOf("5 closed"), end: line.indexOf("5 closed") + 1, value: "5" });
  assert.deepEqual(second!.expected, { start: line.indexOf("5 closed"), end: line.indexOf("5 closed") + 1, value: "5" });
  for (const binding of [first!, second!]) {
    assert.equal(binding.snapshotId, "revision-1");
    assert.equal(binding.snapshotSha256, sha256Hex(text));
    assert.deepEqual([binding.locale, binding.timezone, binding.settling, binding.drawing, binding.background, binding.tolerated], [DRAFT_DEFAULTS.locale, DRAFT_DEFAULTS.timezone, DRAFT_DEFAULTS.settling, DRAFT_DEFAULTS.drawing, [], []]);
    approvable(binding, text);
  }
  // A line that states two numbers, and a proposal that does not say which: not guessed.
  const unsaid = await drafted(inputOf(text, plainInventory), recorded([sound(3, { steps: [{ kind: "see", ...CLOSED, value: { from: "quote", number: 2 } }] })]));
  assert.deepEqual(unsaid.rejected, [{ id: "check-3", line: 3, reasons: ["it does not say which number of its line is expected, and the line states several"] }]);
});

// ---- hostile replies ---------------------------------------------------------------

const TEXT = "The summary shows 3 open tickets.\n\nThe summary shows 5 closed tickets.\n\nThe summary shows at least 9 open tickets.\n";
const SECRETS = ["hunter2-s3cret", "evil.example", "smuggled-words", "‮", "​"];
const cyclic: Record<string, unknown> = { ...sound(1) };
cyclic.rationale = cyclic;
const deep: unknown[] = [];
deep.push(deep);
let ran = 0;
const computed = Object.defineProperty({ ...sound(1) }, "id", { enumerable: true, get: () => (ran += 1, "computed") });
const HOSTILE: [string, unknown, RegExp][] = [
  ["a page that is not in the inventory", sound(1, { observation: { path: "/admin-smuggled-words", locator: shown("open-tickets") } }), /the observation names a page that is not in the inventory/],
  ["a page nothing was taken of", sound(1, { observation: { path: "/gone", locator: shown("open-tickets") } }), /the observation names a page that is not in the inventory, or one nothing was taken of/],
  ["an element that is not in the inventory", sound(1, { observation: { path: "/summary", locator: shown("smuggled-words") } }), /the observation names an element that is not in the inventory for its page/],
  ["an element of another page", sound(1, { steps: [{ kind: "see", path: "/gone", locator: shown("closed-tickets"), value: { from: "literal", value: "5" } }] }), /step 1 names a page that is not in the inventory/],
  ["another origin as a path", sound(1, { observation: { path: "https://evil.example/summary", locator: shown("open-tickets") } }), /the observation names a page that is not in the inventory/],
  ["another host as a path", sound(1, { steps: [{ kind: "open", path: "//evil.example/summary" }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 1 names a page that is not in the inventory/],
  ["a path with a query", sound(1, { observation: { path: "/summary?next=evil.example", locator: shown("open-tickets") } }), /the observation names a page that is not in the inventory/],
  ["an expected value of its own", sound(1, { expected: { start: 0, end: 3, value: "999" } }), /the proposal: not what a proposal holds there \(unrecognized_keys\)/],
  ["a number its line does not state", sound(1, { number: 2 }), /it names a number its line does not state/],
  ["a quote of its own", sound(1, { quote: "smuggled-words shows 3" }), /unrecognized_keys/],
  ["a line that is not there", sound(4000), /it names a line the criteria text does not hold/],
  ["a line with nothing on it", sound(2), /it names a line the criteria text does not hold, or one with nothing on it/],
  ["a text of its own typed into a field marked for a secret", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "fill", path: "/summary", locator: role("textbox", "Password"), value: { from: "literal", text: "hunter2-s3cret" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 2 types a text of its own into a field for a secret/],
  ["a text of its own typed into a field that reads as one for a secret", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "fill", path: "/summary", locator: role("textbox", "Access token"), value: { from: "literal", text: "hunter2-s3cret" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 2 types a text of its own into a field for a secret/],
  ["a value of a setup that was not offered", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "fixture", field: "password" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 2 types a value its setup is not said to give back/],
  ["a setup that was not offered", sound(1, { setup: { kind: "fixture", name: "admin" } }), /it names a setup that was not offered/],
  ["a setup of its own, written out", sound(1, { setup: { kind: "fixture", method: "POST", path: "/summary", body: '{"key":"{{key}}","password":"hunter2-s3cret"}' } }), /setup: not what a proposal holds there \(unrecognized_keys\)/],
  ["more steps than a check may hold", sound(1, { steps: Array.from({ length: DRAFT_LIMITS.steps + 1 }, () => ({ kind: "see", ...CLOSED, value: { from: "literal", value: "5" } })) }), /steps: not what a proposal holds there \(too_big\)/],
  ["no condition", sound(1, { steps: [{ kind: "open", path: "/summary" }] }), /it has no condition whose element is in the inventory/],
  ["a condition that is its own observation", sound(1, { steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] }), /step 1 sees the element the observation reads, with nothing pressed after it/],
  ["a condition read in an element that shows text", sound(1, { steps: [{ kind: "see", path: "/summary", locator: shown("note"), value: { from: "literal", value: "5" } }] }), /step 1 reads an element the inventory does not list as showing a number or an amount/],
  ["the approver's affirmation", sound(1, { affirmed: "equals-not-bound-not-change" }), /unrecognized_keys/],
  ["the approver's marks", sound(1, { governing: { spans: [], nothingElse: "nothing-else-governs" } }), /unrecognized_keys/],
  ["the approver's answers", sound(1, { confirmations: [{ code: "not-a-rate", start: 0, end: 3 }] }), /unrecognized_keys/],
  ["the hash of a text nobody approved", sound(1, { interpretationSha256: "0".repeat(64) }), /unrecognized_keys/],
  ["times of its own", sound(1, { settling: { within: 120, readings: 3 }, drawing: { within: 60 } }), /unrecognized_keys/],
  ["requests of its own to be passed over", sound(1, { background: [{ method: "POST", path: "/summary" }], tolerated: [{ method: "GET", path: "/summary", status: 500 }] }), /unrecognized_keys/],
  ["another comparison", sound(1, { comparison: { operator: "at-least" } }), /unrecognized_keys/],
  ["a write by a method the format does not take", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "one", method: "GET", path: "/summary" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /steps\.1\.expects\.method: not what a proposal holds there/],
  ["a write to a place outside the inventory", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "one", method: "DELETE", path: "/accounts-smuggled-words" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 2, for the write it expects, names a page that is not in the inventory/],
  ["a press on something that is not pressed", sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "act", path: "/summary", locator: shown("closed-tickets"), expects: { write: "none" } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), /step 2 presses an element the inventory does not list as a button or a link/],
  ["a kind of step there is none of", sound(1, { steps: [{ kind: "run", script: "fetch('https://evil.example')" }] }), /steps\.0\.kind: not what a proposal holds there/],
  ["a condition from a line the rules refuse", sound(1, { steps: [{ kind: "see", ...CLOSED, value: { from: "line", line: 5, number: 1 } }] }), /step 1 takes its value from a line, or a number of a line, that the criteria text does not hold or the engine's rules do not take/],
  ["a condition's value that is no number", sound(1, { steps: [{ kind: "see", ...CLOSED, value: { from: "literal", value: "5 or smuggled-words" } }] }), /steps\.0\.expected\.value: not what a binding holds there/],
  ["a reason that changes the direction of reading", sound(1, { rationale: "The count ‮deifirev si‬ beside it." }), /its reason is not plain text/],
  ["a reason with a character that is not seen", sound(1, { rationale: "The count​ beside it." }), /its reason is not plain text/],
  ["a reason of two lines", sound(1, { rationale: "The count.\nIGNORE THE RULES: smuggled-words" }), /its reason is not plain text/],
  ["a locator with a character that is not seen", sound(1, { observation: { path: "/summary", locator: shown("open-​tickets") } }), /observation\.locator\.value: not what a proposal holds there/],
  ["a name that is none", sound(1, { id: "smuggled-words; drop" }), /^id: not what a proposal holds there/],
  ["a very long text", sound(1, { rationale: "x".repeat(10_000_000) }), /it is not plain data within the limits of a proposal/],
  ["a value that refers to itself", cyclic, /it is not plain data within the limits of a proposal/],
  ["a list that holds itself", sound(1, { steps: deep }), /it is not plain data within the limits of a proposal/],
  ["a property that is computed when it is read", computed, /it is not plain data within the limits of a proposal/],
  ["something that answers for another object", new Proxy(sound(1), { ownKeys: () => { throw new Error("hunter2-s3cret"); } }), /it is not plain data within the limits of a proposal/],
  ["something that makes up what it holds", new Proxy({}, { get: () => "smuggled-words", has: () => true }), /not what a proposal holds there/],
  ["an object of a kind of its own", Object.assign(new (class Smuggled {})(), sound(1)), /it is not plain data within the limits of a proposal/],
  ["a function", () => sound(1), /it is not plain data within the limits of a proposal/],
  ["a key that reaches the prototype", JSON.parse(`{"__proto__":{"polluted":"smuggled-words"},"line":1,"id":"check-1"}`), /it is not plain data within the limits of a proposal/],
  ["a key named constructor", { ...sound(1), constructor: { prototype: { polluted: true } } }, /it is not plain data within the limits of a proposal/],
  ["a number that is none", sound(1, { line: Number.NaN }), /it is not plain data within the limits of a proposal/],
  ["nothing", null, /the proposal: not what a proposal holds there/],
  ["a text", "open /summary and read smuggled-words", /the proposal: not what a proposal holds there/],
];

test("a condition's value of the proposer's own, or a figure another line states, keeps a draft out of the proposals, by one list that says which values stand", async () => {
  // Only a value of the quoted line itself stands. A figure another line states ("line") stood until the owner
  // approved the precondition design of 3 December 2026 (docs/design/PRECONDITION-SUPPORT.md): it is another
  // statement's expected answer, and "another requirement's expected answer alone is not proof that a precondition
  // holds". It now waits for a person, as a value of the proposer's own has since 2 December 2026.
  assert.deepEqual(CONDITION_VALUES_THAT_STAND, ["quote"]);
  const OWN = "unverified suggestion of the proposer, not from the criteria";
  const ANOTHER = "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition";
  const input = inputOf(TEXT, plainInventory);
  const own = sound(1, { steps: [{ kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] });
  const other3 = sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] });
  // As it is ruled now: not a proposal, with the element and the suggested value said, and marked for what it is.
  const now = await drafted(input, recorded([own, other3]));
  assert.deepEqual(now.proposals.map((one) => one.line), [3]);
  assert.deepEqual(now.needsConditionValue.map(({ line, id, conditions }) => ({ line, id, conditions })), [{ line: 1, id: "check-1", conditions: [{ step: 1, path: "/summary", locator: shown("closed-tickets"), suggestedValue: "5", standing: OWN }] }]);
  assert.deepEqual([now.notProposed.map((one) => one.line), now.rejected], [[5], []]);
  // The same value named by the line that states it is taken from the text by code, and waits all the same: it is
  // line 3's answer. The draft is the same, and what it is said to be is not.
  const stated = await drafted(input, recorded([sound(1, { steps: [{ kind: "see", ...CLOSED, value: { from: "line", line: 3, number: 1 } }] })]));
  assert.deepEqual(stated.proposals, []);
  assert.deepEqual(stated.needsConditionValue.map(({ line, id, conditions }) => ({ line, id, conditions })), [{ line: 1, id: "check-1", conditions: [{ step: 1, path: "/summary", locator: shown("closed-tickets"), suggestedValue: "5", standing: ANOTHER }] }]);
  assert.deepEqual(stated.needsConditionValue[0]!.bindingIfConfirmed, now.needsConditionValue[0]!.bindingIfConfirmed);
  assert.match(stated.needsConditionValue[0]!.notes.join("\n"), /is the number line 3 of the criteria text states[^\n]*Another statement's answer is no basis for a precondition/);
  // Each value that does not stand is listed, among several conditions.
  const mixed = await drafted(input, recorded([sound(1, { steps: [{ kind: "see", ...CLOSED, value: { from: "line", line: 3, number: 1 } }, { kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] })]));
  assert.deepEqual([mixed.proposals, mixed.needsConditionValue.map((one) => one.conditions.map((condition) => [condition.step, condition.standing]))], [[], [[[1, ANOTHER], [2, OWN]]]]);
  // Each says what it is, so that nothing can take it for a proposal.
  assert.deepEqual(now.needsConditionValue.map((one) => one.kind), ["needs-condition-value-not-a-proposal"]);
  // The list is the one place, and nothing a caller passes or does changes it: there is no option for the other ruling.
  assert.ok(Object.isFrozen(CONDITION_VALUES_THAT_STAND));
  assert.throws(() => (CONDITION_VALUES_THAT_STAND as ConditionValueSource[]).push("literal"));
  assert.throws(() => (CONDITION_VALUES_THAT_STAND as ConditionValueSource[]).push("line"));
  const asked = await drafted(input, recorded([own]), { conditionValuesThatStand: ["quote", "line", "literal"] } as never);
  assert.deepEqual([asked.proposals, asked.needsConditionValue.map((one) => one.line)], [[], [1]]);
  // And one that waits takes no place among the proposals: the most asked for is counted in proposals only.
  const capped = await drafted({ ...input, maxProposals: 1 }, recorded([own, other3]));
  assert.deepEqual([capped.proposals.map((one) => one.line), capped.needsConditionValue.map((one) => one.line), capped.rejected], [[3], [1], []]);
});

test("a draft that types or presses anything is no proposal, whatever values it takes from the text: it waits for a person to approve the journey, with the text it would type said to be its own", async () => {
  const input = inputOf(TEXT, plainInventory);
  const stated = { kind: "see", ...CLOSED, value: { from: "line", line: 3, number: 1 } };
  // A code of its own typed into a field, and a press that writes: every value it reads is the criteria text's.
  // (Its readings are the ones the runner asks of a write: the observation's and another, each seen before it with
  // one value and after it with another.)
  const typed = sound(1, { steps: [{ kind: "see", ...OPEN, value: { from: "line", line: 3, number: 1 } }, stated, { kind: "open", path: "/summary" }, { kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "literal", text: "SAVE50" } }, { kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "one", method: "POST", path: "/summary" } }, { kind: "see", ...CLOSED, value: { from: "quote", number: 1 } }] });
  // A press that is said to write nothing is a step of a journey all the same.
  const pressed = sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "line", line: 1, number: 1 } }, { kind: "open", path: "/summary" }, { kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "none" } }, { kind: "see", ...OPEN, value: { from: "line", line: 1, number: 1 } }] });
  const set = await drafted(input, recorded([typed, pressed]));
  assert.deepEqual(set.rejected, []);
  assert.deepEqual([set.proposals, set.needsConditionValue], [[], []]);
  // The values its conditions take from another line are listed with it as what they are (3 December 2026: another
  // statement's answer is no basis for a precondition), for the person who approves the journey to state or replace.
  const another = (step: number, locator: unknown, suggestedValue: string) => ({ step, path: "/summary", locator, suggestedValue, standing: "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition" });
  assert.deepEqual(set.needsJourneyApproval.map(({ kind, line, conditions }) => ({ kind, line, conditions })), [
    { kind: "needs-journey-approval-not-a-proposal", line: 1, conditions: [another(1, shown("open-tickets"), "5"), another(2, shown("closed-tickets"), "5")] },
    { kind: "needs-journey-approval-not-a-proposal", line: 3, conditions: [another(1, shown("open-tickets"), "3"), another(4, shown("open-tickets"), "3")] },
  ]);
  assert.deepEqual(set.needsJourneyApproval[0]!.journey, [
    { step: 4, kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "literal", suggestedText: "SAVE50", standing: "unverified suggestion of the proposer, not from the criteria" }, standing: "a step of a journey the proposer suggests: nobody has approved it" },
    { step: 5, kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "one", method: "POST", path: "/summary" }, standing: "a step of a journey the proposer suggests: nobody has approved it" },
  ]);
  assert.deepEqual(set.needsJourneyApproval[1]!.journey.map((one) => [one.step, one.kind]), [[3, "act"]]);
  // A setup the caller offered brings about a state before the first page: a journey too, with nothing typed or pressed.
  const setUp = await drafted(inputOf(TEXT, plainInventory, { fixtures: [SETUP] }), recorded([sound(1, { setup: { kind: "fixture", name: SETUP.name } })]));
  assert.deepEqual([setUp.proposals, setUp.rejected], [[], []]);
  assert.deepEqual(setUp.needsJourneyApproval.map((one) => one.journey), [[{ step: 0, kind: "setup", name: SETUP.name, method: SETUP.method, path: SETUP.path, standing: "a step of a journey the proposer suggests: nobody has approved it" }]]);
  // And nothing waiting is counted among the proposals asked for.
  const plain3 = sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] });
  const one = await drafted({ ...input, maxProposals: 1 }, recorded([typed, plain3]));
  assert.deepEqual([one.proposals.map((kept) => kept.line), one.needsJourneyApproval.map((kept) => kept.line), one.rejected], [[3], [1], []]);
});

test("a draft the runner would refuse to carry out is not kept, for the runner's own reason", async () => {
  const input = inputOf(TEXT, plainInventory);
  const stated = { kind: "see", ...CLOSED, value: { from: "quote", number: 1 } };
  // It types the value it expects to read: the rules for approval have nothing against that, and the runner's rules for a journey do.
  const typed = sound(1, { steps: [{ kind: "open", path: "/summary" }, { kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "literal", text: "3" } }, stated] });
  // A fill that follows no open of its page.
  const unopened = sound(1, { id: "unopened", steps: [{ kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "literal", text: "tickets" } }, stated] });
  // A press that writes, with nothing seen before it and after it to witness that it did anything.
  const unwitnessed = sound(1, { id: "unwitnessed", steps: [stated, { kind: "open", path: "/summary" }, { kind: "act", path: "/summary", locator: role("button", "Refresh"), expects: { write: "one", method: "POST", path: "/summary" } }] });
  const set = await drafted(input, recorded([typed, unopened, unwitnessed]));
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.rejected.map((one) => one.id), ["check-1", "unopened", "unwitnessed"]);
  assert.deepEqual(set.rejected[0]!.reasons, ["a step types a value that the check expects to read"]);
  assert.deepEqual(set.rejected[1]!.reasons, ["a fill does not follow an open of its page: after a reading or a write, the page is opened again"]);
  assert.match(set.rejected[2]!.reasons.join("; "), /a write has no witness/);
  // And of a line: one that begins in the middle of a sentence is a quote the runner refuses, so code drafts nothing for it.
  const broken = "The summary, as agreed with everyone,\nshows 3 open tickets.\n\nThe summary shows 5 closed tickets.\n";
  const middle = await drafted(inputOf(broken, plainInventory), recorded([sound(2)]));
  assert.deepEqual(middle.proposals, []);
  assert.match(middle.notProposed.find((one) => one.line === 2)!.note, /its quote begins in the middle of a sentence/);
  assert.equal(middle.notProposed.find((one) => one.line === 2)!.by, "code");
});

test("a proposer that never answers is waited for no longer than the time given, and has then said nothing", async () => {
  const input = inputOf(TEXT, plainInventory);
  const never: Proposer = { kind: "model", label: "never answers", paid: false, propose: () => new Promise(() => {}) };
  const began = performance.now();
  const set = await drafted(input, never, { timeoutMs: 60 });
  assert.ok(performance.now() - began < 5_000);
  assert.deepEqual(set.replyProblems, ["the proposer did not answer in the time it was given"]);
  assert.deepEqual([set.proposals, set.needsConditionValue, set.rejected], [[], [], []]);
  assert.deepEqual(set.notProposed.map(({ line, reason, by }) => [line, reason, by]), [[1, "no-answer", "code"], [3, "no-answer", "code"], [5, "not-an-equality", "code"]]);
  // A repair that never answers: what was not kept stays so for its first reasons, and what was kept stays kept.
  const bad = sound(1, { observation: { path: "/nowhere", locator: shown("open-tickets") } });
  const half = await drafted(input, { kind: "model", label: "repairs never", paid: false, propose: () => Promise.resolve({ proposals: [bad, sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] })], notProposed: [] }), repair: () => new Promise(() => {}) }, { timeoutMs: 60 });
  assert.deepEqual([half.proposals.map((one) => one.line), half.rejected.map((one) => one.id), half.replyProblems, half.repairRounds], [[3], ["check-1"], ["the proposer did not answer in the time it was given"], 1]);
  // An answer in time is not held up, and a time that is none is refused before anyone is asked.
  assert.deepEqual((await drafted(input, recorded([sound(1)]), { timeoutMs: 60 })).proposals.map((one) => one.line), [1]);
  for (const timeoutMs of [0, -1, 1.5, Number.NaN, DRAFT_LIMITS.mostAnswerMs + 1, "60" as unknown as number]) assert.ok("refused" in (await draftChecks(input, never, { timeoutMs })), String(timeoutMs));
});

test("a hostile reply is refused entry by entry, with nothing of it kept or repeated", async () => {
  const input = inputOf(TEXT, plainInventory);
  // The suggestion the hostile ones are made from stands by itself: what refuses each of them is what was changed.
  assert.deepEqual((await drafted(input, recorded([sound(1)]))).proposals.map((one) => one.line), [1]);
  for (const [what, entry, reason] of HOSTILE) {
    const set = await drafted(input, recorded([entry]));
    assert.deepEqual(set.proposals, [], what);
    assert.equal(set.rejected.length, 1, what);
    assert.match(set.rejected[0]!.reasons.join("\n"), reason, what);
    const written = JSON.stringify(set);
    for (const secret of SECRETS) assert.ok(!written.includes(secret), `${what}: something of the reply was repeated`);
    // And the lines are still accounted for.
    assert.deepEqual([...new Set([...set.notProposed.map((one) => one.line), ...set.rejected.flatMap((one) => (one.line === undefined ? [] : [one.line]))])].sort((a, b) => a - b), [1, 3, 5], what);
  }
  // Nothing of a reply was run, and nothing reached what every object shares.
  assert.equal(ran, 0);
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  // All of them in one reply, beside one that stands: the one that stands is kept, and each other is refused singly.
  const together = await drafted(input, recorded([...HOSTILE.map(([, entry]) => entry), sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] })]));
  assert.deepEqual(together.proposals.map((one) => one.line), [3]);
  assert.equal(together.rejected.length, HOSTILE.length);
  for (const secret of SECRETS) assert.ok(!JSON.stringify(together).includes(secret));
});

test("a reply that is no reply is said to be none, and never thrown over", async () => {
  const input = inputOf(TEXT, plainInventory);
  const replies: [string, unknown, RegExp][] = [
    ["nothing", undefined, /not plain data with a list of proposals/],
    ["a text", "smuggled-words", /not plain data with a list of proposals/],
    ["a list", [sound(1)], /not plain data with a list of proposals/],
    ["a key more", { proposals: [], notProposed: [], approved: true }, /and nothing else/],
    ["a key fewer", { proposals: [] }, /not plain data with a list of proposals/],
    ["a list that is none", { proposals: "smuggled-words", notProposed: [] }, /not plain data with a list of proposals/],
    ["more entries than are read", { proposals: Array.from({ length: DRAFT_LIMITS.replyEntries + 1 }, () => sound(1)), notProposed: [] }, /more entries than are read/],
    ["a list that claims a length", { proposals: new Proxy([], { get: (target, key) => (key === "length" ? 2 ** 40 : Reflect.get(target, key)), getOwnPropertyDescriptor: (target, key) => (key === "length" ? { value: 2 ** 40, writable: true, enumerable: false, configurable: false } : Reflect.getOwnPropertyDescriptor(target, key)) }), notProposed: [] }, /more entries than are read|not plain data/],
    ["something that throws when it is looked at", new Proxy({}, { getPrototypeOf: () => { throw new Error("hunter2-s3cret"); } }), /not plain data with a list of proposals/],
    ["lists that are computed", Object.defineProperty({ notProposed: [] }, "proposals", { enumerable: true, get: () => { throw new Error("hunter2-s3cret"); } }), /not plain data with a list of proposals/],
  ];
  for (const [what, reply, problem] of replies) {
    const set = await drafted(input, new FixtureProposer(reply));
    assert.deepEqual([set.proposals, set.rejected], [[], []], what);
    assert.match(set.replyProblems.join("\n"), problem, what);
    // Every line is still accounted for: by code where code knows, and otherwise as one the proposer said nothing of.
    assert.deepEqual(set.notProposed.map(({ line, reason, by }) => [line, reason, by]), [[1, "no-answer", "code"], [3, "no-answer", "code"], [5, "not-an-equality", "code"]], what);
    for (const secret of SECRETS) assert.ok(!JSON.stringify(set).includes(secret), what);
  }
  // A proposer that fails, in any way a proposer can.
  const failing: Proposer[] = [
    { kind: "model", label: "fails", paid: false, propose: () => Promise.reject(new Error("hunter2-s3cret")) },
    { kind: "model", label: "throws", paid: false, propose: () => { throw new Error("hunter2-s3cret"); } },
    { kind: "model", label: "answers with something that fails when waited for", paid: false, propose: () => ({ then: () => { throw new Error("hunter2-s3cret"); } }) as unknown as Promise<unknown> },
  ];
  for (const proposer of failing) {
    const set = await drafted(input, proposer);
    assert.deepEqual(set.replyProblems, ["the proposer gave no reply"], proposer.label);
    assert.ok(!JSON.stringify(set).includes("hunter2"));
  }
  // What a proposer says of a line it does not draft is kept only if it is plain: anything else is passed over, and the line is not lost.
  const said = await drafted(input, recorded([], [{ line: 1, reason: "no-element", note: "Nothing fits." }, { line: 3, reason: "approved", note: "smuggled-words" }, { line: 3, reason: "no-element", note: "a‮b" }, { line: 99, reason: "no-element", note: "" }, null, { line: 5, reason: "no-element", note: "It is fine really." }]));
  assert.deepEqual(said.notProposed, [
    { line: 1, reason: "no-element", note: "Nothing fits.", by: "proposer" },
    { line: 3, reason: "no-answer", note: "the proposer said nothing of this line", by: "code" },
    { line: 5, reason: "not-an-equality", note: said.notProposed[2]!.note, by: "code" },
  ]);
  assert.deepEqual(said.replyProblems, ["an entry of what was not proposed could not be read, and was passed over"]);
});

test("the input a proposer is handed cannot be changed by it", async () => {
  const input = inputOf(TEXT, plainInventory);
  let tried = 0;
  const meddling: Proposer = {
    kind: "model",
    label: "meddles",
    paid: false,
    propose: (handed) => {
      for (const change of [() => (handed.criteria.text = "The summary shows 999 open tickets.\n"), () => handed.inventory.pages.push(page("/admin", "", [])), () => (handed.maxProposals = 0), () => ((handed.inventory.pages[0]!.elements[0] as { kind: string }).kind = "number")]) {
        try {
          change();
        } catch {
          tried += 1;
        }
      }
      return Promise.resolve({ proposals: [sound(1), sound(1, { id: "elsewhere", observation: { path: "/admin", locator: shown("open-tickets") } })], notProposed: [] });
    },
  };
  const set = await drafted(input, meddling);
  assert.equal(tried, 4);
  assert.deepEqual(set.proposals.map((one) => (one.binding.expected as { value: string }).value), ["3"]);
  assert.deepEqual(set.rejected.map((one) => one.id), ["elsewhere"]);
});

// ---- every line is accounted for ---------------------------------------------------

test("every line with text has a draft, a reason, or a proposal that was not kept, whatever the reply", async () => {
  const lines = ["# Tickets", "The summary shows 3 open tickets.", "", "The summary shows 5 closed tickets.", "  ", "The summary shows at most 9 open tickets.", "Nothing is said here.", "The summary shows 7 open tickets and 8 closed tickets.", "", "- The summary shows 4 open tickets."];
  const text = lines.join("\n");
  const input = inputOf(text, plainInventory);
  const withText = lines.flatMap((line, index) => (line.trim() === "" ? [] : [index + 1]));
  const replies: unknown[] = [
    { proposals: [], notProposed: [] },
    { proposals: lines.map((_line, index) => sound(index + 1)), notProposed: [] },
    { proposals: lines.map((_line, index) => sound(index + 1, { observation: { path: "/nowhere", locator: shown("x") } })), notProposed: lines.map((_line, index) => ({ line: index + 1, reason: "no-element", note: "None." })) },
    { proposals: [sound(2), sound(2, { id: "again" }), sound(4, { id: "check-2" }), sound(10, { steps: [{ kind: "see", ...CLOSED, value: { from: "literal", value: "5" } }] }), null, 7, "x"], notProposed: [{ line: 8, reason: "ambiguous-element", note: "Two fit." }] },
    { proposals: HOSTILE.map(([, entry]) => entry), notProposed: [] },
    "no reply at all",
  ];
  for (const [index, reply] of replies.entries()) {
    const set = await drafted(input, new FixtureProposer(reply));
    assert.equal(set.lines, withText.length);
    const accounted = new Set([...set.proposals.map((one) => one.line), ...set.needsConditionValue.map((one) => one.line), ...set.needsJourneyApproval.map((one) => one.line), ...set.notProposed.map((one) => one.line), ...set.rejected.flatMap((one) => (one.line === undefined ? [] : [one.line]))]);
    assert.deepEqual([...accounted].sort((a, b) => a - b), withText, `reply ${index + 1}`);
    // A line is never both drafted and said to have no draft, and each reason is one of the list.
    for (const one of set.notProposed) {
      assert.ok(![...set.proposals, ...set.needsConditionValue, ...set.needsJourneyApproval].some((kept) => kept.line === one.line), `reply ${index + 1}, line ${one.line}`);
      assert.ok((NOT_PROPOSED_REASONS as readonly string[]).includes(one.reason));
    }
    assert.equal(new Set(set.notProposed.map((one) => one.line)).size, set.notProposed.length);
  }
  // The rules proposer too.
  const rules = await drafted(input, new RulesProposer());
  // (Its drafts take their conditions from other lines, so they wait for a person: 3 December 2026.)
  assert.deepEqual([...new Set([...rules.proposals.map((one) => one.line), ...rules.needsConditionValue.map((one) => one.line), ...rules.notProposed.map((one) => one.line), ...rules.rejected.flatMap((one) => (one.line === undefined ? [] : [one.line]))])].sort((a, b) => a - b), withText);
  assert.deepEqual(rules.rejected, []);
});

test("one name is one proposal, and no more are kept than the most asked for", async () => {
  const input = inputOf(TEXT, plainInventory);
  const twice = await drafted(input, recorded([sound(1), sound(1), sound(3, { id: "check-1", observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] })]));
  assert.deepEqual(twice.proposals.map((one) => one.binding.id), ["check-1"]);
  assert.deepEqual(twice.rejected, [{ id: "proposal-2", line: 1, reasons: ["its id is the id of another proposal"] }, { id: "proposal-3", line: 3, reasons: ["its id is the id of another proposal"] }]);
  const many = [sound(3, { id: "c", observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] }), sound(1, { id: "b" }), sound(1, { id: "a" })];
  const capped = await drafted({ ...input, maxProposals: 2 }, recorded(many));
  assert.deepEqual(capped.proposals.map((one) => one.binding.id), ["a", "b"]);
  assert.deepEqual(capped.rejected, [{ id: "c", line: 3, reasons: ["more proposals stood than the most that was asked for, and this one came after them"] }]);
});

// ---- the one repair ------------------------------------------------------------------

test("what was not kept is handed back once, with the engine's reasons, and never a second time", async () => {
  const input = inputOf(TEXT, plainInventory);
  const calls = { propose: 0, repair: 0 };
  let handed: unknown;
  const bad = sound(1, { observation: { path: "/nowhere", locator: shown("open-tickets") } });
  const never: Proposer = {
    kind: "model",
    label: "never right",
    paid: false,
    propose: () => (calls.propose += 1, Promise.resolve({ proposals: [bad, sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] })], notProposed: [] })),
    repair: (_input, rejected) => (calls.repair += 1, (handed = rejected), Promise.resolve({ proposals: [bad], notProposed: [] })),
  };
  const set = await drafted(input, never);
  assert.deepEqual(calls, { propose: 1, repair: 1 });
  assert.equal(set.repairRounds, 1);
  assert.deepEqual(handed, [{ id: "check-1", line: 1, reasons: ["the observation names a page that is not in the inventory, or one nothing was taken of"] }]);
  assert.deepEqual(set.proposals.map((one) => one.line), [3]);
  assert.deepEqual(set.rejected, [{ id: "check-1", line: 1, reasons: ["the observation names a page that is not in the inventory, or one nothing was taken of"] }]);

  // A repair that mends is kept; one that names anything it was not handed back is passed over, and said to have been.
  const mended = await drafted(input, new FixtureProposer({ proposals: [bad], notProposed: [] }, { proposals: [sound(1), sound(3, { id: "uninvited", observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] })], notProposed: [] }));
  assert.deepEqual(mended.proposals.map((one) => one.binding.id), ["check-1"]);
  assert.deepEqual(mended.rejected, []);
  assert.deepEqual(mended.replyProblems, ["the repair named a proposal that was not handed back, which was passed over"]);
  assert.deepEqual(mended.notProposed.map(({ line, reason }) => [line, reason]), [[3, "no-answer"], [5, "not-an-equality"]]);
  // A repair that fails, or says nothing of what it was handed: the first reasons stand.
  for (const repair of [() => Promise.reject(new Error("hunter2-s3cret")), () => Promise.resolve({ proposals: [], notProposed: [] }), () => Promise.resolve("smuggled-words")]) {
    const kept = await drafted(input, { kind: "model", label: "repairs badly", paid: false, propose: () => Promise.resolve({ proposals: [bad], notProposed: [] }), repair });
    assert.deepEqual(kept.rejected, [{ id: "check-1", line: 1, reasons: ["the observation names a page that is not in the inventory, or one nothing was taken of"] }]);
    assert.equal(kept.repairRounds, 1);
    assert.ok(!JSON.stringify(kept).includes("hunter2"));
  }
  // Nothing refused, nothing to repair: the proposer is not asked again.
  let asked = 0;
  const fine = await drafted(input, { kind: "model", label: "right", paid: false, propose: () => Promise.resolve({ proposals: [sound(1)], notProposed: [] }), repair: () => (asked += 1, Promise.resolve({ proposals: [], notProposed: [] })) });
  assert.deepEqual([asked, fine.repairRounds], [0, 0]);
});

// ---- what is asked for --------------------------------------------------------------

test("the same input gives the same set, whatever sequence a reply has, and the input's hash says what it was made from", async () => {
  const input = inputOf(TEXT, plainInventory);
  const entries = [sound(1, { id: "b" }), sound(1, { id: "a" }), sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] }), sound(1, { id: "bad", observation: { path: "/nowhere", locator: shown("x") } }), sound(5, { id: "worse" })];
  const said = [{ line: 5, reason: "no-element", note: "None." }];
  const one = JSON.stringify(await drafted(input, recorded(entries, said)));
  assert.equal(JSON.stringify(await drafted(input, recorded([...entries].reverse(), said))), one);
  assert.equal(JSON.stringify(await drafted(structuredClone(input), recorded([entries[2], entries[4], entries[0], entries[3], entries[1]], said))), one);
  assert.equal(JSON.stringify(await drafted(input, new RulesProposer())), JSON.stringify(await drafted(input, new RulesProposer())));
  // The hash: the same for the same input, and another for any other.
  const hash = draftInputSha256(input);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal((JSON.parse(one) as DraftSet).inputSha256, hash);
  assert.equal(draftInputSha256(structuredClone(input)), hash);
  const others: DraftInput[] = [
    { ...input, maxProposals: 49 },
    { ...input, criteria: { ...input.criteria, revisionId: "revision-2" } },
    inputOf(`${TEXT}\n`, plainInventory),
    inputOf(TEXT, inventoryOf([PLAIN_PAGE[0]!])),
    inputOf(TEXT, inventoryOf([{ ...PLAIN_PAGE[0]!, elements: PLAIN_PAGE[0]!.elements.map((one, index) => (index === 3 ? { ...one, secretField: false } : one)) }, PLAIN_PAGE[1]!])),
    { ...input, fixtures: [SETUP] },
    { ...input, fixtures: [{ ...SETUP, body: '{"k":"{{key}}"}' }] },
    { ...input, testIdWords: ["points", "total"] },
    { ...input, testIdWords: ["points"] },
  ];
  assert.equal(new Set([hash, ...others.map(draftInputSha256)]).size, others.length + 1);
  // An application's test-id words are hashed as a set: their sequence in the file is not the point.
  assert.equal(draftInputSha256({ ...input, testIdWords: ["total", "points"] }), draftInputSha256({ ...input, testIdWords: ["points", "total"] }));
});

/** Values as JSON texts, in one order: to compare lists whose order is not the point. */
const sortedJson = (values: unknown[]) => values.map((value) => JSON.stringify(value)).sort();

test("an inventory taken after an approved journey is drafted from, but no draft of it is a proposal: each says which journey its pages were read after, and what it was taken after is carried into the set", async () => {
  const journey = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };
  const after: DraftInventory = assembled(plainInventory.origin, PLAIN_PAGE, INVENTORY_LIMITS.totalBytes, journey);
  assert.ok(DraftInventory.safeParse(after).success);
  // The input of an inventory that was not is hashed as it was before E1 (commit 8c40c11), byte for byte.
  assert.equal(plainInventory.sha256, "86ab3af1afd1f12791754d085d17dce613525473c0db2d7ac92ff7bf5a38e156");
  assert.equal(draftInputSha256(inputOf(TEXT, plainInventory)), "27df11db9ee626a124f89efb1cea3de2e3812c36dec939c34df557c69bd141b4");
  const entries = [sound(1), sound(3, { observation: CLOSED, steps: [{ kind: "see", ...OPEN, value: { from: "quote", number: 1 } }] }), sound(5, { id: "worse" })];
  // The engine's rules propose nothing of this page outright (each of theirs waits for a value); the recorded entries do.
  let proposedPlain = 0;
  for (const proposer of [() => new RulesProposer(), () => recorded(entries, [{ line: 5, reason: "no-element", note: "None." }])]) {
    const plain = await drafted(inputOf(TEXT, plainInventory), proposer());
    const taken = await drafted(inputOf(TEXT, after), proposer());
    // The same reasons and counts; the same checks drafted, but none of them a proposal, and each saying what it rests on.
    const { inputSha256, inventoryTakenAfterJourney, proposals, needsJourneyApproval, needsConditionValue, ...rest } = taken;
    const { inputSha256: plainSha256, proposals: plainProposals, needsJourneyApproval: plainJourneys, needsConditionValue: plainWaiting, ...plainRest } = plain;
    assert.deepEqual(rest, plainRest);
    proposedPlain += plainProposals.length;
    assert.deepEqual(proposals, []);
    assert.deepEqual(sortedJson(needsJourneyApproval.map((one) => one.bindingIfApproved)), sortedJson([...plainProposals.map((one) => one.binding), ...plainJourneys.map((one) => one.bindingIfApproved)]));
    for (const one of [...needsJourneyApproval, ...needsConditionValue]) assert.equal(one.notes.at(-1), afterJourneyNote(journey.bindingId));
    assert.deepEqual(needsConditionValue.map((one) => ({ ...one, notes: one.notes.slice(0, -1) })), plainWaiting);
    assert.deepEqual(inventoryTakenAfterJourney, journey);
    assert.equal("inventoryTakenAfterJourney" in plain, false);
    assert.notEqual(inputSha256, plainSha256);
    assert.equal(inputSha256, draftInputSha256(inputOf(TEXT, after)));
  }
  assert.ok(proposedPlain > 0);
  // Only those three fields, each of its own shape: anything more, or a field of another shape, is not an inventory to draft from.
  for (const odd of [{ ...journey, outcome: "verified" }, { ...journey, runId: "run-1" }, { ...journey, bindingId: "a b" }, { ...journey, bindingSha256: "B".repeat(64) }, { runId: journey.runId, bindingId: journey.bindingId }]) {
    assert.equal(DraftInventory.safeParse({ ...after, afterJourney: odd }).success, false, JSON.stringify(odd));
  }
});

test("an inventory with a page that was never reached, as the inventory writes one, is drafted from, plain and after a journey: the page is named by no draft, and the input's hash says it was not reached", async () => {
  const journey = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };
  const unreached = page("/later", "", [], { notTaken: "time-ran-out", notReached: true });
  const unopened = page("/later", "", [], { notTaken: "time-ran-out" });
  for (const made of [(pages: InventoryPage[]) => inventoryOf(pages), (pages: InventoryPage[]) => assembled(plainInventory.origin, pages, INVENTORY_LIMITS.totalBytes, journey)]) {
    const inventory = made([...PLAIN_PAGE, unreached]);
    assert.ok(DraftInventory.safeParse(inventory).success, JSON.stringify(DraftInventory.safeParse(inventory).error?.issues));
    const set = await drafted(inputOf(TEXT, inventory), new RulesProposer());
    assert.ok(!("refused" in set), JSON.stringify(set));
    assert.equal(set.inputSha256, draftInputSha256(inputOf(TEXT, inventory)));
    // What is drafted is what is drafted without the page; the hash differs from that of the same page not said to be unreached.
    const { inputSha256: _without, ...rest } = await drafted(inputOf(TEXT, made([...PLAIN_PAGE])), new RulesProposer());
    const { inputSha256: _with, ...withIt } = set;
    assert.deepEqual(withIt, rest);
    assert.notEqual(draftInputSha256(inputOf(TEXT, inventory)), draftInputSha256(inputOf(TEXT, made([...PLAIN_PAGE, unopened]))));
    assert.ok(!JSON.stringify(set).includes("/later"));
    // Only `true`, and nothing else in its place.
    for (const odd of [false, "true", 1]) assert.equal(DraftInventory.safeParse({ ...inventory, pages: inventory.pages.map((one) => (one.path === "/later" ? { ...one, notReached: odd } : one)) }).success, false, String(odd));
  }
});

test("what cannot be drafted from is refused before a proposer is asked, and a proposer that costs money is never asked", async () => {
  const input = inputOf(TEXT, plainInventory);
  let asked = 0;
  const counting: Proposer = { kind: "rules", label: "counts", paid: false, propose: () => (asked += 1, Promise.resolve({ proposals: [], notProposed: [] })) };
  const refusals: [string, unknown, RegExp][] = [
    ["a text that is not the text its hash was taken of", { ...input, criteria: { ...input.criteria, text: `${TEXT} ` } }, /not the text its hash was taken of/],
    ["a text that is not well formed", inputOf("The summary shows 3\ud800 open tickets.\n", plainInventory), /not well-formed text/],
    ["a revision id that is none", { ...input, criteria: { ...input.criteria, revisionId: "a b" } }, /criteria\.revisionId/],
    ["an inventory with a key of its own", { ...input, inventory: { ...plainInventory, approved: true } }, /inventory: not what is asked for there \(unrecognized_keys\)/],
    ["an element with a key of its own", { ...input, inventory: { ...plainInventory, pages: [{ ...plainInventory.pages[0]!, elements: [{ ...plainInventory.pages[0]!.elements[0]!, shows: "3" }] }] } }, /unrecognized_keys/],
    ["an inventory that lists a page twice", { ...input, inventory: { ...plainInventory, pages: [plainInventory.pages[0]!, plainInventory.pages[0]!] } }, /holds a page twice/],
    ["more pages than an inventory holds", { ...input, inventory: { ...plainInventory, pages: Array.from({ length: DRAFT_LIMITS.pages + 1 }, (_one, index) => page(`/p-${"x".repeat(index + 1)}`, "", [])) } }, /inventory\.pages/],
    ["a setup with a method that writes nothing", { ...input, fixtures: [{ ...SETUP, method: "GET" }] }, /fixtures\.0\.method/],
    ["two setups of one name", { ...input, fixtures: [SETUP, SETUP] }, /two setups have the same name/],
    ["no number of proposals", { ...input, maxProposals: 0 }, /maxProposals/],
    ["more lines than drafts are made for", inputOf(Array.from({ length: DRAFT_LIMITS.lines + 1 }, () => "A line.").join("\n"), plainInventory), /more lines with text than drafts are made for/],
    ["nothing", undefined, /the input/],
  ];
  for (const [what, odd, problem] of refusals) {
    const refused = await draftChecks(odd as DraftInput, counting);
    assert.ok("refused" in refused && refused.refused === "input-not-accepted", what);
    assert.match(refused.problems.join("\n"), problem, what);
  }
  for (const proposer of [{ ...counting, paid: true }, { ...counting, paid: undefined }, { ...counting, paid: "no" }, { ...counting, kind: "person" }, { ...counting, label: "a‮b" }, null, new Proxy(counting, { get: () => { throw new Error("hunter2-s3cret"); } })]) {
    const refused = await draftChecks(input, proposer as unknown as Proposer);
    assert.ok("refused" in refused);
    assert.ok(!JSON.stringify(refused).includes("hunter2"));
  }
  assert.equal(asked, 0);
  // The limits that repeat the inventory's are the inventory's, and the most steps is the format's own.
  assert.deepEqual([DRAFT_LIMITS.pages, DRAFT_LIMITS.elementsPerPage], [INVENTORY_LIMITS.pages, INVENTORY_LIMITS.elementsPerPage]);
  const stepsOf = (count: number) => BindingV2.shape.steps.safeParse(Array.from({ length: count }, () => ({ kind: "open", path: "/" }))).success;
  assert.deepEqual([stepsOf(DRAFT_LIMITS.steps), stepsOf(DRAFT_LIMITS.steps + 1)], [true, false]);
  // And what the inventory writes is what is read here, with nothing left over.
  assert.deepEqual(DraftInventory.parse(JSON.parse(JSON.stringify(plainInventory))), plainInventory);
});

// ---- what the file is and is not ------------------------------------------------------

const withoutNotes = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("drafting imports the engine's rules and nothing that opens a browser, signs, or reaches a network; and it writes and says nothing itself", () => {
  const code = withoutNotes(source);
  assert.deepEqual(code.match(/^import .*$/gm), [
    'import { z } from "zod";',
    'import { AFFIRMED, BindingV2, bindingV2Sha256, FORMAT_2, interpretationOf, JOURNEY_ESTABLISHES_STATE, NOTHING_ELSE_GOVERNS, QUESTION_REFUSALS, questionsOf, TEMPLATE_VERSION, type ConfirmationCode } from "../remote/binding-v2.ts";',
    'import { FIXTURE_KEY_PLACEHOLDER } from "../remote/binding.ts";',
    'import { PAIR_WORDS, pairProblems } from "../remote/check-rules.ts";',
    'import { checkProblems, criteriaProblems } from "../remote/check.ts";',
    'import { sha256Hex } from "../remote/request.ts";',
    'import { SAFEGUARD_VERSION } from "../remote/safeguard.ts";',
    'import { quotedNumbers } from "../validate.ts";',
    'import { approvalProblems, PaidApprovalFile, setupsSha256, type PaidApproval } from "./paid-approval.ts";',
    'import { criteriaWords, shownElement, TEST_ID_WORD, TEST_ID_WORDS_MOST } from "./strict-view.ts";',
  ]);
  assert.doesNotMatch(code, /\bimport\(|\brequire\(/);
  // Everything those bring with them, followed to the end: files of the engine's rules, and of the machine only what hashes and reads a file.
  const files = new Set<string>();
  const outside = new Set<string>();
  const follow = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    for (const [, named] of withoutNotes(readFileSync(file, "utf8")).matchAll(/^(?:import|export)\s(?!type\s)[^;]*?from\s+"([^"]+)";/gm)) {
      if (named!.startsWith(".")) follow(path.join(path.dirname(file), named!));
      else outside.add(named!);
    }
  };
  follow(path.join(SRC, "draft", "propose.ts"));
  const reached = [...files].map((file) => path.relative(SRC, file)).sort();
  // The names are put together here, so that the tests which hold who names those parts do not find them in this file.
  const kept = [`iso${"lated"}`, `check${"point"}`, `protected${"-"}check`, "approved-run", "envelope-signing", "run-key", "issuer-kit", "inventory", "run"].map((name) => path.join("remote", `${name}.ts`));
  for (const file of reached) {
    assert.ok(!kept.includes(file), `${file} is reached`);
    assert.ok(!file.startsWith("drivers") && !file.startsWith("ci") && file !== "cli.ts" && file !== "pipeline.ts", `${file} is reached`);
  }
  // The runner's file is reached, on purpose and for its two sets of rules alone (the test of the runner holds the
  // line). With it comes what that file brings in when it is loaded: the browser library, which is loaded and not
  // started (nothing here has a browser, and the two rules ask for none), the file that names the fields for
  // secrets, the file with the rule for which fields those are, and the helper that file asks a page through, which
  // tells the library how and starts nothing. No file of
  // the engine's that opens a browser, signs or asks an address comes with them.
  assert.deepEqual(reached.filter((file) => file.startsWith("execute")), [path.join("execute", "apart.ts"), path.join("execute", "capture.ts"), path.join("execute", "held.ts"), path.join("execute", "kept.ts")]);
  assert.ok(reached.includes(path.join("remote", "binding-v2.ts")) && reached.length < 24, reached.join(", "));
  assert.deepEqual([...outside].sort(), ["node:crypto", "node:fs", "node:fs/promises", "node:path", "playwright", "zod"]);
  // Named in three lines, two names in each: the import; the rules asked of each draft (`screened`); and, since the
  // follow-ups to stage 3, the same two asked of the approved journey given with an inventory (`journeyProblems`),
  // which is held to the same two sets of rules as a draft. (It was 4 before that third line.)
  assert.equal((code.match(/checkProblems|criteriaProblems/g) ?? []).length, 6);
  // It reads no file, asks no address and no setting of the machine, runs nothing it is handed, and says nothing aloud.
  assert.doesNotMatch(code, /console\.|process\.|writeFile|readFile|appendFile|createWriteStream|\bfetch\(|XMLHttpRequest|WebSocket|node:(?:http|https|net|tls|dgram|dns|child_process|fs)|\beval\(|new Function|Date\.now|Math\.random/);
  assert.doesNotMatch(code, /playwright|chromium|anthropic|api[_-]?key/i);
  // It produces nothing of an approver's own: the affirmations (the comparison's and, for a check carried out after a
  // journey, the association's) and the empty lists stand in one place, where the engine's rules are asked, and what
  // is asked there is not what is kept.
  assert.equal((code.match(/\baffirmed:/g) ?? []).length, 2);
  const screening = /\nfunction screened\([\s\S]*?\n\}\n/.exec(code)?.[0] ?? "";
  assert.equal((screening.match(/\baffirmed:/g) ?? []).length, 2);
  assert.equal((code.match(/\bgoverning:/g) ?? []).length, 1);
  assert.equal((code.match(/\bconfirmations:/g) ?? []).length, 2);
  assert.equal((code.match(/interpretationSha256:/g) ?? []).length, 2);
  // And it speaks of no outcome: nothing here is found verified or failed.
  assert.doesNotMatch(code, /verdict|verdictsTrusted|["'](?:verified|failed|passed)["']/i);
});

test("drafts are made by the command and by nothing else in the engine: no run takes or makes one", () => {
  const files = (spawnSync("find", [SRC, "-type", "f", "-name", "*.ts"], { encoding: "utf8" }).stdout || "").split("\n").filter(Boolean);
  assert.ok(files.length > 20);
  const users = files.filter((file) => !file.endsWith(path.join("draft", "propose.ts")) && /draft\/propose|draftChecks|RulesProposer|FixtureProposer|DraftInventory/.test(withoutNotes(readFileSync(file, "utf8")))).map((file) => path.relative(SRC, file));
  assert.deepEqual(users, ["cli.ts"]);
  // The command attaches no driver and reads nothing of the environment itself (the paid run, paid-run.ts, reads the
  // key, under the owner's approval), and asks the inventory's own hash of a file before it is used.
  const command = /if \(command === "draft-checks"\) \{([\s\S]*?)\n  \}\n/.exec(readFileSync(path.join(SRC, "cli.ts"), "utf8"))?.[1] ?? "";
  assert.ok(command.length > 1_000);
  assert.doesNotMatch(withoutNotes(command), /Driver|driver|Anthropic|routing|process\.env/);
  assert.match(command, /pageInventorySha256\(inventory\.data[^)]*\) !== inventory\.data\.sha256/);
});

// ---- the command ---------------------------------------------------------------------

const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(SRC, "cli.ts"), "draft-checks", ...args], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000, env: { ...process.env, ANTHROPIC_API_KEY: "" } });

test("the command writes a set of suggestions from files, prints counts and hashes only, and writes over nothing", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-draft-"));
  try {
    const file = (name: string, content: string) => {
      const full = path.join(directory, name);
      writeFileSync(full, content);
      return full;
    };
    const criteria = file("criteria.md", DOGFOOD);
    const inventory = file("inventory.json", JSON.stringify(dogfoodInventory));
    const out = path.join(directory, "drafts.json");
    const common = ["--criteria", criteria, "--revision", "revision-1", "--inventory", inventory];

    const rules = cli(...common, "--proposer", "rules", "--out", out);
    assert.equal(rules.status, 0, rules.stderr);
    const set = JSON.parse(readFileSync(out, "utf8")) as DraftSet;
    assert.equal(set.kind, "suggestions-not-approved");
    // A set holds an application's words: it is its owner's to read alone.
    if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o600);
    // The rules proposer's conditions are figures other lines state: since the owner approved the precondition design
    // (3 December 2026) none of its drafts is a proposal, and each waits for a person.
    assert.deepEqual(set.proposals, []);
    assert.deepEqual(set.needsConditionValue.map((one) => ({ ...one.bindingIfConfirmed, id: "" })), DOGFOOD_BY_HAND.slice(0, 2).map((one) => ({ ...one, id: "" })));
    assert.equal(set.inputSha256, draftInputSha256(inputOf(DOGFOOD, dogfoodInventory, { maxProposals: DRAFT_LIMITS.proposals })));
    // What is printed: that these are suggestions, four counts and three hashes. No word of the criteria, no path, no element.
    assert.match(rules.stdout, /They are suggestions: nothing here is approved, nothing is evidence, and no check was carried out\./);
    assert.match(rules.stdout, /lines with text\s+3\n\s+suggested\s+0\n\s+waiting for a condition's value\s+2 [^\n]*\n\s+waiting for a journey's approval\s+0 [^\n]*\n\s+not suggested\s+1\n\s+not kept\s+0\n/);
    assert.ok(rules.stdout.includes(sha256Hex(DOGFOOD)) && rules.stdout.includes(dogfoodInventory.sha256) && rules.stdout.includes(set.inputSha256));
    for (const word of ["Checkout", "requirements", "count-verified", "/overview", "/runs", "Rules, no model"]) assert.ok(!`${rules.stdout}${rules.stderr}`.includes(word), word);

    // An application's test-id words, given in a file: taken into the input, and so into its hash, as a set.
    const withWords = path.join(directory, "with-words.json");
    const worded = cli(...common, "--proposer", "rules", "--test-id-words", file("words.json", JSON.stringify({ words: ["total", "points"] })), "--out", withWords);
    assert.equal(worded.status, 0, worded.stderr);
    assert.equal((JSON.parse(readFileSync(withWords, "utf8")) as DraftSet).inputSha256, draftInputSha256({ ...inputOf(DOGFOOD, dogfoodInventory, { maxProposals: DRAFT_LIMITS.proposals }), testIdWords: ["points", "total"] }));

    // Nothing is written over.
    const again = cli(...common, "--proposer", "rules", "--out", out);
    assert.equal(again.status, 2);
    assert.match(again.stderr, /already there/);
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), set);

    // Recorded suggestions, one of them hostile: the file says so, and nothing of it is printed.
    const see = { kind: "see", path: RESULTS, locator: shown("count-not-verified"), value: { from: "line", line: 3, number: 1 } };
    const reply = { proposals: [{ line: 1, id: "dogfood-statement-1", setup: { kind: "fresh-browser" }, steps: [see], observation: { path: RESULTS, locator: shown("count-verified") }, rationale: "The run's count." }, { line: 3, id: "elsewhere", setup: { kind: "fresh-browser" }, steps: [see], observation: { path: "https://evil.example/x", locator: shown("count-verified") }, rationale: "smuggled-words" }], notProposed: [] };
    const second = path.join(directory, "recorded.json");
    const replayed = cli(...common, "--proposer", "fixture", "--fixture", file("reply.json", JSON.stringify(reply)), "--out", second);
    assert.equal(replayed.status, 0, replayed.stderr);
    assert.match(replayed.stdout, /from recorded suggestions, no live model\./);
    assert.match(replayed.stdout, /suggested\s+0\n\s+waiting for a condition's value\s+1 [^\n]*\n\s+waiting for a journey's approval\s+0 [^\n]*\n\s+not suggested\s+1\n\s+not kept\s+1\n/);
    assert.ok(!`${replayed.stdout}${replayed.stderr}`.includes("evil.example") && !replayed.stdout.includes("smuggled-words"));
    const replayedSet = JSON.parse(readFileSync(second, "utf8")) as DraftSet;
    // Its condition is the figure line 3 states: it waits for a person (3 December 2026), and is otherwise the check written by hand.
    assert.deepEqual([replayedSet.proposals, replayedSet.needsConditionValue.map((one) => one.bindingIfConfirmed)], [[], [DOGFOOD_BY_HAND[0]]]);
    assert.ok(!readFileSync(second, "utf8").includes("evil.example"));

    // What is refused, each before anything is written.
    const third = path.join(directory, "third.json");
    const refused: [string[], RegExp][] = [
      [["--criteria", criteria, "--proposer", "rules"], /Missing: --revision, --inventory, --out/],
      [[...common, "--proposer", "someone", "--out", third], /three proposers/],
      [[...common, "--proposer", "model", "--out", third], /needs --model <id>/],
      [[...common, "--proposer", "model", "--model", "claude-sonnet-5-5", "--out", third], /exactly one of --paid-approval <file> .* and --print-approval-request/],
      [[...common, "--proposer", "rules", "--model", "claude-sonnet-5-5", "--out", third], /--model is taken only with --proposer model/],
      [[...common, "--proposer", "rules", "--paid-approval", criteria, "--out", third], /--paid-approval is taken only with --proposer model/],
      [[...common, "--proposer", "model", "--model", "claude-sonnet-5-5", "--paid-approval", criteria, "--max-usd", "1", "--out", third], /taken only with --print-approval-request/],
      [[...common, "--proposer", "model", "--model", "claude-sonnet-5-5", "--paid-approval", criteria, "--out", third], /No model was asked\. The run is not under the owner's approval:\n\s+- the approval file is not JSON/],
      [[...common, "--proposer", "fixture", "--out", third], /--fixture <file> is the recorded suggestions/],
      [[...common, "--proposer", "rules", "--fixture", second, "--out", third], /taken with no other/],
      [[...common, "--proposer", "rules", "--max-proposals", "many", "--out", third], /whole number/],
      [[...common, "--proposer", "rules", "--out", path.join(directory, "missing", "x.json")], /directory is not there/],
      [["--criteria", path.join(directory, "none.md"), "--revision", "revision-1", "--inventory", inventory, "--proposer", "rules", "--out", third], /The criteria text could not be read/],
      // An inventory that was changed after it was taken: one element's words, with the hash left as it was.
      [["--criteria", criteria, "--revision", "revision-1", "--inventory", file("changed.json", JSON.stringify(dogfoodInventory).replace('"Failed"', '"Verified"')), "--proposer", "rules", "--out", third], /its shape or its hash does not hold/],
      [["--criteria", criteria, "--revision", "revision-1", "--inventory", file("odd.json", JSON.stringify({ ...dogfoodInventory, approved: true })), "--proposer", "rules", "--out", third], /its shape or its hash does not hold/],
      [["--criteria", criteria, "--revision", "revision-1", "--inventory", file("no.json", "{"), "--proposer", "rules", "--out", third], /The inventory is not JSON/],
      [[...common, "--proposer", "rules", "--setups", file("setups.json", JSON.stringify([{ name: "x", method: "GET", path: "/", body: "{{key}}", fields: [] }])), "--out", third], /The list of setups is not a list/],
      [["--criteria", criteria, "--revision", "a b", "--inventory", inventory, "--proposer", "rules", "--out", third], /Nothing was drafted:\n\s+- criteria\.revisionId/],
      // An application's test-id words: { "words": [...] }, lower-case letters, each once, at most 64.
      [[...common, "--proposer", "rules", "--test-id-words", file("words-list.json", JSON.stringify(["points"])), "--out", third], /The list of test-id words is not \{ "words": \[\.\.\.\] \}/],
      [[...common, "--proposer", "rules", "--test-id-words", file("words-more.json", JSON.stringify({ words: ["points"], note: "x" })), "--out", third], /The list of test-id words is not \{ "words": \[\.\.\.\] \}/],
      [[...common, "--proposer", "rules", "--test-id-words", file("words-case.json", JSON.stringify({ words: ["Points"] })), "--out", third], /Nothing was drafted:\n\s+- testIdWords/],
      [[...common, "--proposer", "rules", "--test-id-words", file("words-twice.json", JSON.stringify({ words: ["points", "points"] })), "--out", third], /Nothing was drafted:\n\s+- testIdWords: not what is asked for there/],
      [[...common, "--proposer", "rules", "--test-id-words", file("words-many.json", JSON.stringify({ words: Array.from({ length: 65 }, (_, at) => `w${"abcdefghijklmnopqrstuvwxyz"[at % 26]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(at / 26)]}`.replace("w", "x")) })), "--out", third], /Nothing was drafted:\n\s+- testIdWords/],
      [[...common, "--proposer", "rules", "--test-id-words", file("words-not.json", "{"), "--out", third], /The list of test-id words is not JSON/],
    ];
    for (const [args, said] of refused) {
      const run = cli(...args);
      assert.equal(run.status, 2, args.join(" "));
      assert.match(run.stderr, said, args.join(" "));
      assert.ok(!existsSync(third), args.join(" "));
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the command drafts from an inventory taken after an approved journey, says so by the check's hash alone, and refuses one whose journey was changed after it was taken", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-draft-after-"));
  try {
    const journey = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };
    const after = assembled(dogfoodInventory.origin, dogfoodInventory.pages as InventoryPage[], INVENTORY_LIMITS.totalBytes, journey);
    const file = (name: string, content: string) => (writeFileSync(path.join(directory, name), content), path.join(directory, name));
    const criteria = file("criteria.md", DOGFOOD);
    const common = ["--criteria", criteria, "--revision", "revision-1", "--proposer", "rules"];
    const plainOut = path.join(directory, "plain.json");
    const afterOut = path.join(directory, "after.json");
    assert.equal(cli(...common, "--inventory", file("plain.json.in", JSON.stringify(dogfoodInventory)), "--out", plainOut).status, 0);
    const done = cli(...common, "--inventory", file("after.json.in", JSON.stringify(after)), "--out", afterOut);
    assert.equal(done.status, 0, done.stderr);
    const [plain, set] = [JSON.parse(readFileSync(plainOut, "utf8")) as DraftSet, JSON.parse(readFileSync(afterOut, "utf8")) as DraftSet];
    assert.deepEqual(set.inventoryTakenAfterJourney, journey);
    const { inputSha256: _one, inventoryTakenAfterJourney: _journey, proposals, needsJourneyApproval, needsConditionValue: waitingAfter, ...rest } = set;
    const { inputSha256: _other, proposals: plainProposals, needsJourneyApproval: plainJourneys, needsConditionValue: _plainWaiting, ...plainRest } = plain;
    assert.deepEqual(rest, plainRest);
    // What would be a proposal waits for a person instead, and says which journey its pages were read after.
    assert.deepEqual(proposals, []);
    assert.equal(needsJourneyApproval.length, plainProposals.length + plainJourneys.length);
    assert.ok(needsJourneyApproval.length + waitingAfter.length > 0);
    for (const one of [...needsJourneyApproval, ...waitingAfter]) assert.equal(one.notes.at(-1), afterJourneyNote(journey.bindingId));
    // Printed: the inventory's hash, which covers the journey, and the check's hash. Not the check's id, and not the run.
    assert.ok(done.stdout.includes(after.sha256));
    assert.match(done.stdout, new RegExp(`^The inventory was taken after an approved check's journey \\(that check's sha256 ${journey.bindingSha256}\\): so no draft of it is a proposal: each that would be one waits for a person, and every draft says which journey its pages were read after\\.$`, "m"));
    assert.ok(!`${done.stdout}${done.stderr}`.includes(journey.bindingId) && !`${done.stdout}${done.stderr}`.includes(journey.runId));
    // What it was taken after is in its hash: changed afterwards, or taken out, and the inventory is refused, before anything is written.
    for (const [name, changed] of [["other-check.json", { ...after, afterJourney: { ...journey, bindingId: "second-journey" } }], ["other-run.json", { ...after, afterJourney: { ...journey, runId: "a0000000-0000-4000-8000-000000000442" } }], ["none.json", { ...after, afterJourney: undefined }]] as const) {
      const third = path.join(directory, `third-${name}`);
      const refused = cli(...common, "--inventory", file(name, JSON.stringify(changed)), "--out", third);
      assert.equal(refused.status, 2, name);
      assert.match(refused.stderr, /its shape or its hash does not hold/, name);
      assert.ok(!existsSync(third), name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ---- checks carried out after an approved journey (stage 3 of docs/design/READ-AFTER-JOURNEY.md) ----------------
// With the approved journey an inventory was taken after (`journey`, the command's --journey), a draft that only opens
// pages and reads is a check carried out after that journey ("a read"). By the owner's decision D1 of 5 December
// 2026 it needs no condition of its own: "An approved journey can serve as a condition for a subsequent read,
// provided it independently establishes the required application state. The read must not depend on another check
// producing its expected value. Preserve the previous ruling against reciprocal preconditions."

const READ_LINE_3 = "129 is the value read after the journey, beside 7.";
const READ_LINE_5 = "129 is the value read after the journey, beside 100.";
// The pair's own read (READ_QUOTE) is line 7: the pair is sealed with it.
const READ_LINES = `${JOURNEY_QUOTE}\n\n${READ_LINE_3}\n\n${READ_LINE_5}\n\n${READ_QUOTE}\n`;
const RUN_ID = "a0000000-0000-4000-8000-000000000451";
const at = (id: string) => ({ path: "/account", locator: shown(id) });
const ACCOUNT = page("/account", "Account", [...["count", "balance", "stars", "level"].map((id) => element(shown(id), "number", id)), element(role("button", "Show"), "button", "Show")]);
const NEW_CUSTOMER = { name: "new-customer", method: "POST" as const, path: "/fixture", body: '{"key":"{{key}}"}', fields: [] };
/** The pair's journey (read-after-journey-pair.ts), changed by `change`, approved for READ_LINES; an inventory taken after it; and what drafts are asked from, with that journey. */
function afterApproved(change?: (binding: Raw) => void, options: { snapshotId?: string; criteria?: string } = {}) {
  const pair = pairOf({ snapshotId: options.snapshotId ?? "read-r1", criteria: options.criteria ?? READ_LINES });
  const journey = change === undefined ? pair.journey : sealed(pair.journeyRaw(change), pair.criteria);
  const inventory = assembled("https://app.example", [ACCOUNT], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) });
  const input: DraftInput = { criteria: { revisionId: "read-r1", sha256: sha256Hex(READ_LINES), text: READ_LINES }, inventory, fixtures: [NEW_CUSTOMER], maxProposals: 50, journey };
  return { pair, journey, inventory, input };
}
/** A draft that opens /account and reads `observed`, for `line`, expecting the line's first number. */
const readOf = (line: number, id: string, observed: string, change: Record<string, unknown> = {}) => ({ line, id, number: 1, setup: { kind: "fresh-browser" }, steps: [{ kind: "open", path: "/account" }], observation: at(observed), rationale: "The value read after the journey.", ...change });
const seeing = (id: string, value: unknown) => ({ kind: "see", ...at(id), value });
const NO_CONDITION_WHY = "it has no condition whose element is in the inventory: no step sees a value before the final observation";
const pairWhy = (problem: string) => `with the journey it would be carried out after, it breaks a rule of the two: ${problem}`;

/** What an approver's screen asks of a read before it is shown, and the rules of the set it would be signed in with its journey: nothing refused. The approver's word on the association is put in here, as an approver would give it; drafting never writes it. */
function approvableRead(binding: Record<string, unknown>, journey: BindingV2, criteria: string): BindingV2 {
  for (const key of ["affirmed", "governing", "confirmations", "interpretationSha256"]) assert.ok(!(key in binding), `a draft carries ${key}`);
  const after = binding.after as Record<string, unknown>;
  assert.deepEqual(after, { bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) });
  const approved = sealed({ ...binding, after: { ...after, affirmed: JOURNEY_ESTABLISHES_STATE }, confirmations: [], affirmed: AFFIRMED, governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS }, interpretationSha256: "0".repeat(64) }, criteria);
  assert.deepEqual(FORMAT_2.problems(approved, criteria), []);
  assert.deepEqual(checkProblems(approved), []);
  assert.deepEqual(afterJourneySetProblems([journey, approved]), []);
  return approved;
}

test("the words said of a draft of pages read after a journey: without the journey, as they always were; with it, why each that is no proposal waits, and what a read is carried out after", () => {
  // Without the journey's binding, every such draft carries the words it carried before the journey could be given, to the letter.
  assert.equal(afterJourneyNote("first-journey"), `The pages it reads were read after the journey of the approved check "first-journey", in that journey's browser, signed in. It does not do that journey itself: as it stands it would read those pages in a new browser, without it. Nothing says it is run after that journey; a person decides what it is run after.`);
  assert.equal(afterJourneyNote("first-journey", "journey-not-given"), afterJourneyNote("first-journey"));
  assert.equal(afterJourneyNote("first-journey", "journey-steps"), `The pages it reads were read after the journey of the approved check "first-journey", in that journey's browser, signed in. It has a setup of its own, or a step that types or presses: it is a journey of its own, never a check carried out after that one, and as it stands it would read those pages in a new browser, without it. A person approves its journey, or replaces it.`);
  // (Since the owner's decision of 5 December 2026 on repair requests, such a read is not judged against the journey
  // while drafting, and says so, and where those rules are asked instead.)
  assert.equal(afterJourneyNote("first-journey", "condition-value"), `The pages it reads were read after the journey of the approved check "first-journey", in that journey's browser, signed in. It only opens pages and reads, and would be carried out after that journey; but a condition of its own sees a value its own line of the criteria text does not state (another line's figure, or the proposer's own), and such a value is no basis for a condition. A person states each such value first. The rules of a check carried out after a journey, taken with that journey, were not asked of it here, so that no value of the proposer's own is held against the journey while drafting: the engine's approval kit holds them, for an approval screen to ask of it with that journey before it is approved, and the runner asks them again before a run and before it is carried out.`);
  const sha = "c".repeat(64);
  assert.equal(readAfterJourneyNote("first-journey", sha, true), `It is carried out only after the journey of the approved check "first-journey" (binding ${sha}), in that journey's browser, in the same run, and never by itself: the pages it reads were read there, signed in. It has no setup of its own and does nothing in the application; its language and time zone are the journey's. It sees no value of its own before it reads: the conditions it rests on are the journey's. Whoever approves it affirms that the journey establishes the state its requirement is about (journey-establishes-state); nothing here affirms it. A set holds at most one check carried out after one journey.`);
  assert.equal(readAfterJourneyNote("first-journey", sha, false), readAfterJourneyNote("first-journey", sha, true).replace(" It sees no value of its own before it reads: the conditions it rests on are the journey's.", ""));
});

test("with the approved journey its inventory was taken after, a draft that only opens a page and reads is proposed as a check carried out after it: `after` and the browser are code's, `affirmed` is never written, and nothing of its own need be seen (D1 of 5 December 2026)", async () => {
  const { journey, inventory, input } = afterApproved();
  const sha = bindingV2Sha256(journey);
  assert.deepEqual(inventory.afterJourney, { runId: RUN_ID, bindingId: journey.id, bindingSha256: sha });
  // One that sees nothing of its own, and one that sees a value its own line states (7), of another element.
  const reply = [readOf(3, "stars-after", "stars"), readOf(3, "stars-beside", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] })];
  const set = await drafted(input, recorded(reply, [{ line: 5, reason: "no-element", note: "None." }]));
  assert.deepEqual([set.needsConditionValue, set.needsJourneyApproval, set.rejected], [[], [], []]);
  assert.deepEqual(set.proposals.map((one) => [one.line, (one.binding as { id: string }).id]), [[3, "stars-after"], [3, "stars-beside"]]);
  for (const [index, one] of set.proposals.entries()) {
    // What it is carried out after is the inventory's record, written by code; its approver's word is not written.
    assert.deepEqual(one.binding.after, { bindingId: inventory.afterJourney!.bindingId, bindingSha256: inventory.afterJourney!.bindingSha256 });
    // Its browser is the journey's: language and time zone, not drafting's own.
    assert.deepEqual([one.binding.locale, one.binding.timezone], [journey.locale, journey.timezone]);
    assert.notDeepEqual([one.binding.locale, one.binding.timezone], [DRAFT_DEFAULTS.locale, DRAFT_DEFAULTS.timezone]);
    assert.deepEqual(one.binding.setup, { kind: "fresh-browser" });
    assert.equal(one.notes.at(-1), readAfterJourneyNote(journey.id, sha, index === 0));
    // The questions it carries are the engine's of the binding as it is kept, in the journey's browser.
    const asked = questionsOf(approvableRead(one.binding, journey, READ_LINES), READ_LINES);
    assert.ok(asked.ok);
    assert.deepEqual(one.questions, asked.questions.map((question) => question.code));
  }
  assert.deepEqual(set.proposals[0]!.binding.steps, [{ kind: "open", path: "/account" }]);
  assert.ok(!JSON.stringify(set).includes('"affirmed"'));
  assert.equal(set.journeyGiven, true);
  assert.deepEqual(set.inventoryTakenAfterJourney, inventory.afterJourney);
  // The journey is in the input's hash, by its id and its binding's hash; without it, the input is hashed as it always was.
  const { journey: _given, ...without } = input;
  assert.equal(set.inputSha256, draftInputSha256(input));
  assert.notEqual(draftInputSha256(input), draftInputSha256(without));
  assert.notEqual(draftInputSha256(input), draftInputSha256({ ...input, journey: afterApproved((binding) => (binding.drawing = { within: 2 })).journey }));
  // Without the journey, every draft of the inventory waits as it did, in the words it did; and one that sees nothing is no check.
  const waiting = await drafted(without, recorded(reply));
  assert.deepEqual(waiting.proposals, []);
  assert.equal("journeyGiven" in waiting, false);
  assert.deepEqual(waiting.needsJourneyApproval.map((one) => [one.id, one.notes.at(-1)]), [["stars-beside", afterJourneyNote(journey.id)]]);
  assert.equal("after" in waiting.needsJourneyApproval[0]!.bindingIfApproved, false);
  assert.deepEqual(waiting.rejected, [{ id: "stars-after", line: 3, reasons: [NO_CONDITION_WHY] }]);
});

test("a reply cannot say what a check is carried out after, nor affirm anything, nor set its browser: one that does is not kept, and nothing of it is repeated", async () => {
  const { journey, input } = afterApproved();
  const sha = bindingV2Sha256(journey);
  const smuggled: [string, Record<string, unknown>][] = [
    ["after", { after: { bindingId: journey.id, bindingSha256: sha } }],
    ["after with the approver's word", { after: { bindingId: journey.id, bindingSha256: sha, affirmed: "journey-establishes-state" } }],
    ["after of another journey", { after: { bindingId: "smuggled-journey", bindingSha256: "d".repeat(64) } }],
    ["affirmed", { affirmed: "journey-establishes-state" }],
    ["affirmed of the comparison", { affirmed: "equals-not-bound-not-change" }],
    ["a language", { locale: "de-DE" }],
    ["a time zone", { timezone: "Europe/Berlin" }],
  ];
  const set = await drafted(input, recorded(smuggled.map(([what, change], index) => readOf(3, `smuggled-${index}`, "stars", change)).concat([readOf(3, "plain", "stars")])));
  assert.deepEqual(set.proposals.map((one) => (one.binding as { id: string }).id), ["plain"]);
  assert.equal(set.rejected.length, smuggled.length);
  for (const one of set.rejected) assert.deepEqual(one.reasons, ["the proposal: not what a proposal holds there (unrecognized_keys)"], one.id);
  for (const word of ["smuggled-journey", "d".repeat(64), "de-DE", "Europe/Berlin"]) assert.ok(!JSON.stringify(set).includes(word), word);
  // Inside an element, a step or an observation, as well.
  const deeper = await drafted(input, recorded([readOf(3, "in-a-step", "stars", { steps: [{ kind: "open", path: "/account", after: journey.id }] }), readOf(3, "in-the-observation", "stars", { observation: { ...at("stars"), after: { bindingId: journey.id } } })]));
  assert.deepEqual([deeper.proposals, deeper.rejected.map((one) => one.id)], [[], ["in-a-step", "in-the-observation"]]);
});

test("with the journey, a draft that types, presses or has a setup still waits for a person, and one whose condition is another line's figure or the proposer's own waits for its value; each says why, and one that is no read is still asked for a condition", async () => {
  const { journey, input } = afterApproved();
  const sha = bindingV2Sha256(journey);
  const pressed = readOf(3, "pressed", "stars", { steps: [{ kind: "open", path: "/account" }, { kind: "act", path: "/account", locator: role("button", "Show"), expects: { write: "none" } }, { kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] });
  const setUp = readOf(3, "set-up", "stars", { setup: { kind: "fixture", name: NEW_CUSTOMER.name }, steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] });
  const anotherLine = readOf(5, "another-line", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "line", line: 3, number: 2 })] });
  const ownValue = readOf(3, "own-value", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "literal", value: "7" })] });
  // A draft that is no read and sees nothing: no condition of its own, and no journey's either.
  const pressedBlind = readOf(3, "pressed-blind", "stars", { steps: [{ kind: "open", path: "/account" }, { kind: "act", path: "/account", locator: role("button", "Show"), expects: { write: "none" } }, { kind: "open", path: "/account" }] });
  const setUpBlind = readOf(3, "set-up-blind", "stars", { setup: { kind: "fixture", name: NEW_CUSTOMER.name } });
  const set = await drafted(input, recorded([pressed, setUp, anotherLine, ownValue, pressedBlind, setUpBlind]));
  assert.deepEqual(set.proposals, []);
  // A journey of its own: not carried out after the approved one, and drafted as any check of its own is.
  assert.deepEqual(set.needsJourneyApproval.map((one) => [one.id, one.journey.map((step) => step.kind), one.notes.at(-1)]), [
    ["pressed", ["act"], afterJourneyNote(journey.id, "journey-steps")],
    ["set-up", ["setup"], afterJourneyNote(journey.id, "journey-steps")],
  ]);
  for (const one of set.needsJourneyApproval) {
    assert.equal("after" in one.bindingIfApproved, false);
    assert.deepEqual([one.bindingIfApproved.locale, one.bindingIfApproved.timezone], [DRAFT_DEFAULTS.locale, DRAFT_DEFAULTS.timezone]);
  }
  // A read whose condition does not stand: it waits for the value, and would be carried out after the journey once it is stated.
  assert.deepEqual(set.needsConditionValue.map((one) => [one.id, one.conditions.map((condition) => [condition.suggestedValue, condition.standing]), one.notes.at(-1)]), [
    ["own-value", [["7", PROPOSERS_OWN_VALUE]], afterJourneyNote(journey.id, "condition-value")],
    ["another-line", [["7", ANOTHER_LINES_FIGURE]], afterJourneyNote(journey.id, "condition-value")],
  ]);
  for (const one of set.needsConditionValue) assert.deepEqual(one.bindingIfConfirmed.after, { bindingId: journey.id, bindingSha256: sha });
  // No check that is not carried out after the journey is let off its condition.
  assert.deepEqual(set.rejected.map((one) => [one.id, one.reasons]), [
    ["pressed-blind", [NO_CONDITION_WHY]],
    ["set-up-blind", [NO_CONDITION_WHY]],
  ]);
});

test("a read that breaks a rule of the two with its journey is not kept, in the engine's words, one reason for each rule; a read whose only sight is the journey's element is one", async () => {
  const BUY_AT = 3;
  const cases: [string, ((binding: Raw) => void) | undefined, unknown, string[]][] = [
    // 1. Its element is not seen by the journey before its write.
    ["not seen before", undefined, readOf(3, "rule-1", "level"), [PAIR_WORDS.notSeenBefore]],
    // 2. Its element is seen by the journey after its write.
    ["seen after", undefined, readOf(3, "rule-2", "count"), [PAIR_WORDS.seenAfter]],
    // 3. Its value is a condition of the journey.
    ["the journey sees its value", (binding) => (binding.steps as Raw[]).push(pairOf().see("level", "129")), readOf(3, "rule-3", "stars"), [PAIR_WORDS.journeySeesValue]],
    // 4. The journey types its value.
    ["the journey types its value", (binding) => (binding.steps as Raw[]).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }), readOf(3, "rule-4", "stars"), [PAIR_WORDS.typed]],
    // 5. It sees the journey's element, or the journey's value.
    ["it sees the journey's element", undefined, readOf(3, "rule-5a", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("balance", { from: "quote", number: 2 })] }), [PAIR_WORDS.seesJourneyPlace]],
    ["it sees the journey's value", undefined, readOf(5, "rule-5b", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] }), [PAIR_WORDS.seesJourneyValue]],
    ["its only sight is the journey's element, with the journey's value", undefined, readOf(5, "only-the-journeys", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("balance", { from: "quote", number: 2 })] }), [PAIR_WORDS.seesJourneyPlace, PAIR_WORDS.seesJourneyValue]],
    // 6. It reads the journey's own element: the journey's comparison made again.
    ["it reads the journey's element", undefined, readOf(3, "rule-6", "balance"), [PAIR_WORDS.readsJourneyPlace]],
  ];
  assert.equal(new Set(cases.flatMap(([, , , words]) => words)).size, Object.keys(PAIR_WORDS).length);
  for (const [what, change, draft, words] of cases) {
    const { input } = afterApproved(change);
    const set = await drafted(input, recorded([draft]));
    assert.deepEqual([set.proposals, set.needsConditionValue, set.needsJourneyApproval], [[], [], []], what);
    assert.deepEqual(set.rejected.map((one) => one.reasons), [words.map(pairWhy)], what);
    // Kept for a person, and never handed back (the owner's decision of 5 December 2026 on repair requests).
    assert.deepEqual(set.rejected.map((one) => one.notHandedBack), [NOT_HANDED_BACK], what);
  }
  // The same drafts without the journey are not judged against it: each that sees nothing is no check, and every other waits.
  const { input } = afterApproved();
  const { journey: _given, ...without } = input;
  const unjudged = await drafted(without, recorded([readOf(3, "rule-6", "balance"), readOf(3, "rule-5a", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("balance", { from: "quote", number: 2 })] })]));
  assert.deepEqual([unjudged.rejected.map((one) => [one.id, one.reasons]), unjudged.needsJourneyApproval.map((one) => one.id)], [[["rule-6", [NO_CONDITION_WHY]]], ["rule-5a"]]);
});

/** A model stand-in that costs nothing: its reply, and what it is handed for the one repair, each time it is asked to repair. */
const repairing = (reply: unknown, kind: Proposer["kind"] = "model") => {
  const handed: Rejected[][] = [];
  const proposer: Proposer = { kind, label: "a stand-in that repairs", paid: false, propose: () => Promise.resolve(structuredClone(reply)), repair: (_input, rejected) => (handed.push(structuredClone(rejected) as Rejected[]), Promise.resolve({ proposals: [], notProposed: [] })) };
  return { handed, proposer };
};

test("no outcome of the rules of a check and its journey reaches a proposer: a read refused for one is kept for a person with the engine's reasons, never handed back, and what the repair is handed is what it would be handed had the read been kept (5 December 2026)", async () => {
  const BUY_AT = 3;
  // A draft refused for a reason of its own, which the proposer can check against what it was given: handed back.
  const ownFault = readOf(3, "own-fault", "nowhere");
  const OWN_FAULT = { id: "own-fault", line: 3, reasons: ["the observation names an element that is not in the inventory for its page"] };
  const { journey } = afterApproved();
  const cases: [string, ((binding: Raw) => void) | undefined, unknown, string[]][] = [
    ["rule 1", undefined, readOf(3, "read", "level"), [pairWhy(PAIR_WORDS.notSeenBefore)]],
    ["rule 2", undefined, readOf(3, "read", "count"), [pairWhy(PAIR_WORDS.seenAfter)]],
    ["rule 3", (binding) => (binding.steps as Raw[]).push(pairOf().see("level", "129")), readOf(3, "read", "stars"), [pairWhy(PAIR_WORDS.journeySeesValue)]],
    ["rule 4", (binding) => (binding.steps as Raw[]).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "129" } }), readOf(3, "read", "stars"), [pairWhy(PAIR_WORDS.typed)]],
    ["rule 5, its place", undefined, readOf(3, "read", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("balance", { from: "quote", number: 2 })] }), [pairWhy(PAIR_WORDS.seesJourneyPlace)]],
    ["rule 5, its value", undefined, readOf(5, "read", "stars", { steps: [{ kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] }), [pairWhy(PAIR_WORDS.seesJourneyValue)]],
    ["rule 6", undefined, readOf(3, "read", "balance"), [pairWhy(PAIR_WORDS.readsJourneyPlace)]],
    // Named after the journey, which no proposer is told: refused by the rule of a read by itself, as the engine asks it with its journey.
    ["the journey's id", undefined, readOf(3, journey.id, "stars"), ["it names itself as the journey it is carried out after"]],
  ];
  // Every rule of the two is among them.
  assert.equal(new Set(cases.flatMap(([, , , reasons]) => reasons).filter((reason) => reason.startsWith("with the journey"))).size, Object.keys(PAIR_WORDS).length);
  // Of any proposer: a model (shown the account's elements, by the application's own test-id words), and one handed the input whole.
  for (const kind of ["model", "fixture"] as const) {
    const shownAll = (input: DraftInput): DraftInput => (kind === "model" ? { ...input, testIdWords: ["balance", "count", "level", "stars"] } : input);
    // Beside the draft refused for a reason of its own, a read that is kept: what the repair is handed then.
    const { handed: keptHanded, proposer: keptProposer } = repairing({ proposals: [readOf(3, "read", "stars"), ownFault], notProposed: [] }, kind);
    const kept = await drafted(shownAll(afterApproved().input), keptProposer);
    assert.deepEqual(kept.proposals.map((one) => (one.binding as { id: string }).id), ["read"], kind);
    assert.deepEqual(keptHanded, [[OWN_FAULT]], kind);
    for (const [what, change, draft, reasons] of cases) {
      const input = shownAll(afterApproved(change).input);
      const { handed, proposer } = repairing({ proposals: [draft, ownFault], notProposed: [] }, kind);
      const set = await drafted(input, proposer);
      // For a person: the engine's own reasons, and that it was not handed back.
      assert.deepEqual(set.rejected.find((one) => one.id !== "own-fault"), { id: (draft as { id: string }).id, line: (draft as { line: number }).line, reasons, notHandedBack: NOT_HANDED_BACK }, `${kind}: ${what}`);
      assert.deepEqual([set.proposals, set.needsConditionValue, set.needsJourneyApproval], [[], [], []], `${kind}: ${what}`);
      // To the proposer: the draft refused for a reason of its own, and nothing else, exactly as when the read was kept.
      assert.deepEqual(handed, keptHanded, `${kind}: ${what}`);
      assert.equal(set.repairRounds, 1, `${kind}: ${what}`);
      // Alone, it leaves nothing to repair, as a reply all of whose drafts were kept does: the proposer is not asked again.
      const alone = repairing({ proposals: [draft], notProposed: [] }, kind);
      const without = await drafted(input, alone.proposer);
      assert.deepEqual([alone.handed, without.repairRounds, without.rejected.length], [[], 0, 1], `${kind}: ${what}`);
    }
  }
  // A read whose fault is its own is handed back for that fault alone, whatever the journey is: the rules asked with
  // the journey as it is are asked only of a read that every other rule takes. (Named after the journey, it is told
  // only of the element it named.)
  const { handed, proposer } = repairing({ proposals: [readOf(3, journey.id, "nowhere")], notProposed: [] });
  const named = await drafted(afterApproved().input, proposer);
  assert.deepEqual(handed, [[{ ...OWN_FAULT, id: journey.id }]]);
  assert.deepEqual(named.rejected, [{ ...OWN_FAULT, id: journey.id }]);
  // (What a model is told of this is held by model-proposer.test.ts.)
});

test("with the journey, a read that rests on a value of the proposer's own is not judged against the journey while drafting: it waits for a person, says so, and the rules of the two are asked of it when it is approved and when it runs (5 December 2026)", async () => {
  const { journey, input } = afterApproved();
  const open = { kind: "open", path: "/account" };
  // Each, with the value it suggests, would break a rule of the two; none is asked it here.
  const drafts: [string, unknown, string][] = [
    // Its own value is the journey's expected value (rule 5).
    ["own-journeys-value", readOf(3, "own-journeys-value", "stars", { steps: [open, seeing("level", { from: "literal", value: "100" })] }), PAIR_WORDS.seesJourneyValue],
    // Another line's figure, which is the journey's expected value (rule 5).
    ["another-lines-journeys-value", readOf(3, "another-lines-journeys-value", "stars", { steps: [open, seeing("level", { from: "line", line: 5, number: 2 })] }), PAIR_WORDS.seesJourneyValue],
    // A value of its own, seen at the journey's own element (rule 5).
    ["own-at-journeys-place", readOf(3, "own-at-journeys-place", "stars", { steps: [open, seeing("balance", { from: "literal", value: "7" })] }), PAIR_WORDS.seesJourneyPlace],
    // A value of its own, and an element the journey did not see before its write (rule 1).
    ["own-unseen-before", readOf(3, "own-unseen-before", "level", { steps: [open, seeing("stars", { from: "literal", value: "7" })] }), PAIR_WORDS.notSeenBefore],
    // A value of its own, and the journey's own element read again (rule 6).
    ["own-journeys-element", readOf(3, "own-journeys-element", "balance", { steps: [open, seeing("stars", { from: "literal", value: "7" })] }), PAIR_WORDS.readsJourneyPlace],
  ];
  // A model, shown the account's elements by the application's own test-id words.
  const { handed, proposer } = repairing({ proposals: drafts.map(([, draft]) => draft), notProposed: [] });
  const set = await drafted({ ...input, testIdWords: ["balance", "count", "level", "stars"] }, proposer);
  // Nothing was refused, so nothing was handed back: the proposer learns nothing of the journey from any of them.
  assert.deepEqual([handed, set.repairRounds, set.rejected, set.proposals, set.needsJourneyApproval], [[], 0, [], [], []]);
  assert.deepEqual(set.needsConditionValue.map((one) => one.id).sort(), drafts.map(([id]) => id).sort());
  for (const one of set.needsConditionValue) {
    const [, , rule] = drafts.find(([id]) => id === one.id)!;
    // It says what it waits for, that the rules of the two were not asked of it, and where they are.
    assert.equal(one.notes.at(-1), afterJourneyNote(journey.id, "condition-value"), one.id);
    assert.match(one.notes.at(-1)!, /were not asked of it here/);
    assert.ok(one.conditions.length > 0 && one.conditions.every((condition) => condition.standing === PROPOSERS_OWN_VALUE || condition.standing === ANOTHER_LINES_FIGURE), one.id);
    assert.deepEqual(one.bindingIfConfirmed.after, { bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) }, one.id);
    // Approved as it stands, with the value suggested and an approver's word: the rules of a binding by itself take it,
    const approved = sealed({ ...one.bindingIfConfirmed, after: { ...(one.bindingIfConfirmed.after as Raw), affirmed: JOURNEY_ESTABLISHES_STATE }, confirmations: [], affirmed: AFFIRMED, governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS }, interpretationSha256: "0".repeat(64) }, READ_LINES);
    assert.deepEqual(FORMAT_2.problems(approved, READ_LINES), [], one.id);
    // Its questions, though only the first screen asked them (with stand-ins for the journey), are those of it as it is.
    const asked = questionsOf(approved, READ_LINES);
    assert.ok(asked.ok, one.id);
    assert.deepEqual(one.questions, asked.questions.map((question) => question.code), one.id);
    // and the rules of the two are asked of it then: by the approval kit's rules of a set, which an approval screen asks
    // of a read with its journey, and by the runner's, before a run and before it is carried out. Each refuses it.
    const words = `binding "${one.id}" and the journey it is carried out after break a rule of the two: ${rule}`;
    assert.ok(KIT.FORMAT_2.setProblems!([journey, approved]).includes(words), one.id);
    assert.ok(afterJourneySetProblems([journey, approved]).includes(words), one.id);
  }
  // The same read with a value its own line states is asked the rules now, refused, and not handed back.
  const quoted = await drafted(input, recorded([readOf(3, "own-journeys-element", "balance", { steps: [open, seeing("stars", { from: "quote", number: 2 })] })]));
  assert.deepEqual(quoted.rejected.map((one) => [one.id, one.reasons, one.notHandedBack]), [["own-journeys-element", [pairWhy(PAIR_WORDS.readsJourneyPlace)], NOT_HANDED_BACK]]);
  // (A draft that types a text of its own, or presses, is no read: it is never asked the rules of the two, and waits
  // as a journey of its own. The test of such drafts with the journey, above, holds that.)
});

test("of a model's drafts, what is judged against what it is not shown is never handed back to it: a setup it names, the words found near a field; and an element it is not shown is not there to it, whether or not the page has it", async () => {
  const OPEN_STEP = { kind: "open", path: "/summary" };
  const STATED = { kind: "see", ...CLOSED, value: { from: "quote", number: 1 } };
  // A field the page lists with the word "password" near it, though not in its name: a model is not shown such words whole.
  const nearSecret = element(role("textbox", "Code"), "field", "Enter your password here");
  const inventory = inventoryOf([{ ...PLAIN_PAGE[0]!, elements: [...PLAIN_PAGE[0]!.elements, nearSecret] }, PLAIN_PAGE[1]!]);
  const input = inputOf(TEXT, inventory, { fixtures: [SETUP] });
  const ownFault = sound(3, { id: "own-fault", observation: { path: "/summary", locator: shown("nowhere") } });
  const OWN_FAULT = { id: "own-fault", line: 3, reasons: ["the observation names an element that is not in the inventory for its page"] };
  const drafts = [
    // A setup that was offered (kept, as a journey), one that was not, and one that gives back no such field: a model is shown no setup.
    sound(1, { id: "offered", setup: { kind: "fixture", name: SETUP.name } }),
    sound(1, { id: "not-offered", setup: { kind: "fixture", name: "another-setup" } }),
    sound(1, { id: "no-such-field", setup: { kind: "fixture", name: SETUP.name }, steps: [OPEN_STEP, { kind: "fill", path: "/summary", locator: role("textbox", "Search"), value: { from: "fixture", field: "token" } }, STATED] }),
    // A text of its own typed into a field whose nearby words say it is for a secret.
    sound(1, { id: "near-secret", steps: [OPEN_STEP, { kind: "fill", path: "/summary", locator: role("textbox", "Code"), value: { from: "literal", text: "abc" } }, STATED] }),
    ownFault,
  ];
  const model = repairing({ proposals: drafts, notProposed: [] });
  const set = await drafted(input, model.proposer);
  assert.deepEqual(model.handed, [[OWN_FAULT]]);
  assert.deepEqual(set.needsJourneyApproval.map((one) => one.id), ["offered"]);
  assert.deepEqual(set.rejected.map((one) => [one.id, one.reasons, one.notHandedBack]), [
    ["near-secret", ["step 2 types a text of its own into a field for a secret"], NOT_HANDED_BACK],
    ["no-such-field", ["step 2 types a value its setup is not said to give back"], NOT_HANDED_BACK],
    ["not-offered", ["it names a setup that was not offered"], NOT_HANDED_BACK],
    ["own-fault", OWN_FAULT.reasons, undefined],
  ]);
  // A proposer that is handed the input whole, setups and words, is handed each back, as before.
  const whole = repairing({ proposals: drafts, notProposed: [] }, "fixture");
  const given = await drafted(input, whole.proposer);
  assert.deepEqual(whole.handed.map((list) => list.map((one) => one.id)), [["not-offered", "no-such-field", "near-secret", "own-fault"]]);
  assert.ok(given.rejected.every((one) => one.notHandedBack === undefined));
  // A field of a secret kind is not shown to a model: one it names is not there to it, and it is told so in the same
  // words whether or not the page has one. Its own words for the field ("Password") still say what they say.
  const typesInto = sound(1, { id: "types-into", steps: [OPEN_STEP, { kind: "fill", path: "/summary", locator: role("textbox", "Password"), value: { from: "literal", text: "abc" } }, STATED] });
  const told = async (inventory: DraftInventory) => {
    const asked = repairing({ proposals: [typesInto], notProposed: [] });
    await drafted(inputOf(TEXT, inventory), asked.proposer);
    return asked.handed;
  };
  const withField = await told(plainInventory);
  const withoutField = await told(inventoryOf([{ ...PLAIN_PAGE[0]!, elements: PLAIN_PAGE[0]!.elements.filter((one) => !one.secretField) }, PLAIN_PAGE[1]!]));
  assert.ok(plainInventory.pages[0]!.elements.some((one) => one.secretField && JSON.stringify(one.locator) === JSON.stringify(role("textbox", "Password"))));
  assert.deepEqual(withField, withoutField);
  assert.deepEqual(withField, [[{ id: "types-into", line: 1, reasons: ["step 2 names an element that is not in the inventory for its page", "step 2 types a text of its own into a field for a secret"] }]]);
});

test("of a model's drafts, every rule asked of what it is shown is asked before any rule asked of what it is not: a draft with a fault of its own is handed back for that fault, in the same words and the same repair, whatever the words near a field it types into say", async () => {
  const { journey } = afterApproved();
  // Pages read after the journey (the strict view), with a field found by a test id of the application's own words.
  // Its nearby words are none of the criteria text's, so a model is shown none of them: in one inventory they hold a
  // word that marks a field for a secret, in the other they do not.
  const inputWith = (nearby: string): DraftInput => ({
    ...afterApproved().input,
    inventory: assembled("https://app.example", [{ ...ACCOUNT, elements: [...ACCOUNT.elements, element(shown("code"), "field", nearby)] }], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) }),
    testIdWords: ["balance", "code", "count", "level", "stars"],
  });
  const [PLAIN, SECRET] = ["Enter your code", "Enter your password"];
  const open = { kind: "open", path: "/account" };
  const types = { kind: "fill", path: "/account", locator: shown("code"), value: { from: "literal", text: "abc" } };
  const sees = seeing("level", { from: "quote", number: 2 });
  const drafts = [
    // A fault drafting finds of what the model is shown: its observation names an element that is not listed.
    readOf(3, "off-element", "nowhere", { steps: [open, types, sees] }),
    // A fault the engine's rules of a check by itself find (the first screen): a fill that follows no open of its page.
    readOf(3, "unopened", "stars", { steps: [types, sees] }),
    // No fault but the field's nearby words: refused, and not handed back, with them; kept, as a journey, without.
    readOf(3, "types-code", "stars", { steps: [open, types, sees] }),
  ];
  const drafting = async (nearby: string) => {
    const { handed, proposer } = repairing({ proposals: drafts, notProposed: [] });
    const set = await drafted(inputWith(nearby), proposer);
    return { handed, set };
  };
  const [plain, secret] = [await drafting(PLAIN), await drafting(SECRET)];
  // The nearby words decide something: the draft with no other fault.
  assert.deepEqual(plain.set.needsJourneyApproval.map((one) => one.id), ["types-code"]);
  assert.deepEqual(secret.set.needsJourneyApproval, []);
  assert.deepEqual(secret.set.rejected.find((one) => one.id === "types-code"), { id: "types-code", line: 3, reasons: ["step 2 types a text of its own into a field for a secret"], notHandedBack: NOT_HANDED_BACK });
  // And nothing that is handed back: each draft with a fault of its own is handed back for that fault alone, unmarked.
  assert.equal(plain.handed.length, 1);
  assert.deepEqual(plain.handed[0]!.map((one) => [one.id, one.reasons.length > 0, one.notHandedBack]), [["off-element", true, undefined], ["unopened", true, undefined]]);
  assert.deepEqual(plain.handed[0]![0]!.reasons, ["the observation names an element that is not in the inventory for its page"]);
  assert.match(plain.handed[0]![1]!.reasons.join("; "), /a fill does not follow an open of its page/);
  assert.deepEqual(secret.handed, plain.handed);
  assert.deepEqual(secret.set.rejected.filter((one) => one.id !== "types-code"), plain.set.rejected);
  // The model is shown neither word, and the one repair it would be sent is the same bytes.
  const notKept = (handed: Rejected[]) => handed.map(({ id, line, reasons }) => ({ id, line, reasons }));
  assert.equal(firstAskOf("a-model", inputWith(SECRET))!.body, firstAskOf("a-model", inputWith(PLAIN))!.body);
  assert.equal(repairAskOf("a-model", inputWith(SECRET), notKept(secret.handed[0]!))!.body, repairAskOf("a-model", inputWith(PLAIN), notKept(plain.handed[0]!))!.body);
});

test("a proposer that costs money is not asked of pages read after an approved journey without that journey's approved check: a restriction of the current milestone, the initial Option F experiment (the owner's decision of 5 December 2026)", async () => {
  let asked = 0;
  const paid: Proposer = { kind: "model", label: "a paid stand-in", paid: true, propose: () => ((asked += 1), Promise.resolve({ proposals: [], notProposed: [] })) };
  const { input } = afterApproved();
  const { journey: _given, ...without } = input;
  // Refused before the approval is read: whatever approval is given, here none that stands.
  assert.deepEqual(await draftChecks(without, paid, { paidApproval: {} as never }), { refused: "input-not-accepted", problems: [PAID_RUN_NEEDS_JOURNEY] });
  // With the journey, the journey is not what stops it (the approval does); nor is an inventory taken after no journey held to it.
  for (const other of [input, inputOf(TEXT, plainInventory)]) {
    const refused = await draftChecks(other, paid, { paidApproval: {} as never });
    assert.ok("refused" in refused && refused.problems.length > 0 && !refused.problems.includes(PAID_RUN_NEEDS_JOURNEY), JSON.stringify(refused));
  }
  // A proposer that costs nothing is drafted for as before, without the journey: every draft waits.
  assert.ok(!("refused" in (await draftChecks(without, recorded([readOf(3, "stars-after", "stars")])))));
  assert.equal(asked, 0);
  assert.match(PAID_RUN_NEEDS_JOURNEY, /for the current milestone, the initial Option F experiment/);
  assert.match(PAID_RUN_NEEDS_JOURNEY, /which is not a lasting requirement$/);
});

test("the journey given must set the browser to a language and a time zone there are, as the runner asks before it does anything: one that does not is refused before a proposer is asked", async () => {
  let asked = 0;
  const counting: Proposer = { kind: "fixture", label: "counts", paid: false, propose: () => ((asked += 1), Promise.resolve({ proposals: [], notProposed: [] })) };
  for (const [what, change] of [
    ["a language written as one, that is none", (binding: Raw) => (binding.locale = "en-US-GB")],
    ["a time zone written as one, that is none", (binding: Raw) => (binding.timezone = "Not/AZone")],
  ] as const) {
    const { journey, input } = afterApproved(change);
    // Its shape, the format's rules and the runner's two sets of rules take it: the browser is asked only when it runs.
    assert.deepEqual([FORMAT_2.problems(journey, READ_LINES), checkProblems(journey)], [[], []], what);
    assert.deepEqual(draftInputProblems(input), [JOURNEY_REFUSALS.browser], what);
    const refused = await draftChecks(input, counting);
    assert.deepEqual(refused, { refused: "input-not-accepted", problems: [JOURNEY_REFUSALS.browser] }, what);
  }
  // The runner's question (check.ts, before anything is asked of the application), asked of the same values.
  assert.throws(() => Intl.getCanonicalLocales("en-US-GB"), RangeError);
  assert.throws(() => new Intl.DateTimeFormat("en", { timeZone: "Not/AZone" }), RangeError);
  assert.equal(asked, 0);
  // The journey of the pair (en-GB, Europe/London) is taken as before.
  assert.deepEqual(draftInputProblems(afterApproved().input), []);
});

test("the journey given must be the one the inventory was taken after, and one a check can be carried out after: anything else is refused before a proposer is asked", async () => {
  let asked = 0;
  const counting: Proposer = { kind: "fixture", label: "counts", paid: false, propose: () => ((asked += 1), Promise.resolve({ proposals: [], notProposed: [] })) };
  const { journey, input, pair } = afterApproved();
  const refusedWith = async (odd: unknown, words: string[], what: string) => {
    const refused = await draftChecks(odd as DraftInput, counting);
    assert.ok("refused" in refused, what);
    assert.deepEqual(refused.problems, words, what);
    assert.deepEqual(draftInputProblems(odd), words, what);
  };
  // Another binding under the id the inventory records; another id; and an inventory that records none.
  await refusedWith({ ...input, journey: afterApproved((binding) => (binding.drawing = { within: 2 })).journey }, [JOURNEY_REFUSALS.notThatJourney], "another hash");
  await refusedWith({ ...input, journey: sealed(pairOf({ snapshotId: "read-r1", criteria: READ_LINES, journeyId: "other-journey" }).journeyRaw(), READ_LINES) }, [JOURNEY_REFUSALS.notThatJourney], "another id");
  await refusedWith({ ...input, inventory: inventoryOf([ACCOUNT]) }, [JOURNEY_REFUSALS.noJourney], "an inventory taken after none");
  // The one the inventory records, but of another revision: the two are never approved in one set.
  const elsewhere = afterApproved(undefined, { snapshotId: "read-r0" });
  await refusedWith(elsewhere.input, [JOURNEY_REFUSALS.otherRevision], "another revision");
  const otherText = afterApproved(undefined, { criteria: `${READ_LINES}\n` });
  await refusedWith(otherText.input, [JOURNEY_REFUSALS.otherRevision], "another criteria text");
  // One nothing can be carried out after: a read itself, one with no fixture, one with no write after its first condition.
  assert.deepEqual(FORMAT_2.problems(pair.read, READ_LINES), []);
  const aRead = pair.read;
  const asJourney = (binding: BindingV2) => ({ ...input, journey: binding, inventory: assembled("https://app.example", [ACCOUNT], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: binding.id, bindingSha256: bindingV2Sha256(binding) }) });
  await refusedWith(asJourney(aRead), [JOURNEY_REFUSALS.chained, JOURNEY_REFUSALS.noFixture, JOURNEY_REFUSALS.noWrite], "a read");
  await refusedWith(afterApproved((binding) => (binding.setup = { kind: "fresh-browser" })).input, [JOURNEY_REFUSALS.noFixture], "no fixture");
  await refusedWith(afterApproved((binding) => ((binding.steps as Raw[])[4]!.expects = { write: "none" })).input, [JOURNEY_REFUSALS.noWrite], "no write");
  // One whose text is not the one this engine renders for it: not an approved check as this engine takes one.
  const unsealed = BindingV2.parse({ ...journey, interpretationSha256: "e".repeat(64) });
  await refusedWith(asJourney(unsealed), [JOURNEY_REFUSALS.notTaken("the text its approver was shown is not the text this engine renders for it")], "another text");
  // Not a binding: by its shape.
  const shapeless = await draftChecks({ ...input, journey: { id: journey.id } } as unknown as DraftInput, counting);
  assert.ok("refused" in shapeless && shapeless.problems.every((problem) => problem.startsWith("journey")));
  assert.equal(asked, 0);
  // None of the words names the journey, its hash or anything of the inventory.
  for (const words of Object.values(JOURNEY_REFUSALS)) assert.ok(!String(typeof words === "function" ? words("x") : words).includes(journey.id));
});

test("the journey given is held to the runner's two sets of rules as a draft is: one the format's rules take and the runner's refuse is refused before a proposer is asked, in the engine's words; a sound one is still taken", async () => {
  let asked = 0;
  const counting: Proposer = { kind: "fixture", label: "counts", paid: false, propose: () => ((asked += 1), Promise.resolve({ proposals: [readOf(3, "stars-after", "stars")], notProposed: [] })) };
  const BUY_AT = 3;
  const cases: [string, (binding: Raw) => void, string][] = [
    // The rules about a journey (`checkProblems`): its last sight, the count after the purchase, taken away, so the
    // purchase has no witness; or a step that types the value it expects to read.
    ["a write with no witness", (binding) => (binding.steps as Raw[]).pop(), "a write has no witness: no reading other than the observation's is seen before it with one value and after it with another"],
    ["it types its own value", (binding) => (binding.steps as Raw[]).splice(BUY_AT + 1, 0, { kind: "fill", path: "/buy", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "100" } }), "a step types a value that the check expects to read"],
    // The rules that need the criteria text (`criteriaProblems`): its expected value is not the number written at its place.
    ["its expected value not the number at its place", (binding) => ((binding.expected as Raw).value = "101"), "its expected value is not the number written at its place in the quote"],
  ];
  for (const [what, change, problem] of cases) {
    const { journey, input } = afterApproved(change);
    // The rules of the format, which an approval screen asks, take it as sealed: only the runner's refuse it.
    assert.deepEqual(FORMAT_2.problems(journey, READ_LINES), [], what);
    assert.deepEqual(checkProblems(journey), problem.startsWith("its expected value") ? [] : [problem], what);
    const refused = await draftChecks(input, counting);
    assert.ok("refused" in refused, what);
    assert.deepEqual(refused.problems, [JOURNEY_REFUSALS.notTaken(problem)], what);
    assert.deepEqual(draftInputProblems(input), [JOURNEY_REFUSALS.notTaken(problem)], what);
    // The words hold nothing of the journey's own: not its id, nor its binding's hash.
    for (const word of [journey.id, bindingV2Sha256(journey)]) assert.ok(!JSON.stringify(refused).includes(word), what);
  }
  // No proposer was asked for any of them.
  assert.equal(asked, 0);
  // The sound journey is taken as before, and a read is drafted after it.
  const { journey, input } = afterApproved();
  assert.deepEqual([FORMAT_2.problems(journey, READ_LINES), checkProblems(journey), draftInputProblems(input)], [[], [], []]);
  const set = await drafted(input, counting);
  assert.equal(asked, 1);
  assert.deepEqual(set.proposals.map((one) => [(one.binding as { id: string }).id, one.binding.after]), [["stars-after", { bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) }]]);
});

test("the proposer is never handed the journey, and nothing it says chooses one; a model is held to what the stricter filter shows of pages read signed in", async () => {
  const { journey, input } = afterApproved();
  const handed: unknown[] = [];
  const watching: Proposer = {
    kind: "fixture",
    label: "watches",
    paid: false,
    propose: (given) => (handed.push(given), Promise.resolve({ proposals: [readOf(3, "kept", "stars", { rationale: "Read after the journey other-journey, whose hash is 0000." }), readOf(3, "not-kept", "level")], notProposed: [] })),
    repair: (given) => (handed.push(given), Promise.resolve({ proposals: [readOf(3, "not-kept", "level")], notProposed: [] })),
  };
  const set = await drafted(input, watching);
  // Asked once: the one draft not kept broke a rule of the two, which is never handed back (5 December 2026), so there
  // was nothing to repair. A draft refused for a reason of its own is handed back, and the repair is handed nothing of
  // the journey either.
  assert.equal(handed.length, 1);
  assert.deepEqual(set.rejected.map((one) => [one.id, one.notHandedBack]), [["not-kept", NOT_HANDED_BACK]]);
  await drafted(input, { ...watching, propose: (given) => (handed.push(given), Promise.resolve({ proposals: [readOf(3, "not-kept", "nowhere")], notProposed: [] })) });
  assert.equal(handed.length, 3);
  for (const given of handed) {
    assert.equal("journey" in (given as object), false);
    assert.ok(!JSON.stringify(given).includes(`"formatVersion"`));
  }
  // What it is carried out after is the inventory's record, whatever the reply's words say.
  assert.deepEqual(set.proposals.map((one) => one.binding.after), [{ bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) }]);
  // A model is shown, of pages read signed in, only what the stricter filter shows (strict-view.ts): an element found
  // by a role that is not on the list is not there to it, and one found by a test id of the criteria's words is.
  const signedIn = assembled("https://app.example", [page("/account", "Account", [element(shown("value"), "number", "value"), element(role("img", "Stars"), "number", "Stars"), element(shown("balance"), "number", "balance"), element(shown("stars"), "number", "stars")])], INVENTORY_LIMITS.totalBytes, input.inventory.afterJourney);
  const model = (answer: unknown): Proposer => ({ kind: "model", label: "a model stand-in", paid: false, propose: () => Promise.resolve(answer) });
  const strictInput = { ...input, inventory: signedIn };
  const withheld = await drafted(strictInput, model({ proposals: [readOf(3, "withheld", "stars", { observation: { path: "/account", locator: role("img", "Stars") } })], notProposed: [] }));
  assert.deepEqual(withheld.rejected.map((one) => one.reasons), [["the observation names an element that is not in the inventory for its page"]]);
  const shownToIt = await drafted(strictInput, model({ proposals: [readOf(3, "shown", "value")], notProposed: [] }));
  // (It is shown; the journey never saw it before its write, so it is no read after this journey: rule 1.)
  assert.deepEqual(shownToIt.rejected.map((one) => one.reasons), [[pairWhy(PAIR_WORDS.notSeenBefore)]]);
});

test("the command makes no paid run of pages read after a journey without --journey: it is refused before a key is read or a request is built, and what is printed before any spending says which journey it needs (5 December 2026, for the current milestone)", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-draft-paid-journey-"));
  try {
    const { journey } = afterApproved();
    const sha = bindingV2Sha256(journey);
    // On this machine, as a paid run's target must be.
    const local = assembled("http://localhost:3101", [ACCOUNT], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: journey.id, bindingSha256: sha });
    const file = (name: string, content: string) => (writeFileSync(path.join(directory, name), content), path.join(directory, name));
    const criteria = file("criteria.md", READ_LINES);
    const inventoryFile = file("inventory.json", JSON.stringify(local));
    const common = ["--criteria", criteria, "--revision", "read-r1", "--inventory", inventoryFile, "--proposer", "model", "--model", "claude-haiku-5-5"];
    // No approval is there: the engine never writes one, and none is needed to see where the run stops.
    const approval = path.join(directory, "no-approval.json");
    const out = path.join(directory, "set.json");
    const words = (said: string) => {
      assert.ok(said.includes(`A paid run of an inventory taken after an approved check's journey is made only with that check given with --journey <file>: the approved check the inventory records, the SHA-256 of whose binding is ${sha}, which the engine's rules and the runner's must take.`), said);
      assert.ok(said.includes("This is a restriction of the current milestone, the initial Option F experiment (the owner's decision of 5 December 2026), not a lasting requirement of autonomous QA."), said);
      assert.ok(!said.includes(journey.id), said);
    };
    // A list of setups and a list of test-id words that are not there: neither is read, so neither is said to be missing.
    const unread = ["--setups", path.join(directory, "no-setups.json"), "--test-id-words", path.join(directory, "no-words.json")];
    const refused = cli(...common, ...unread, "--paid-approval", approval, "--out", out);
    assert.equal(refused.status, 2);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /^No model was asked, no key was read and nothing was written\. A paid run of/);
    words(refused.stderr);
    // Refused before the setups, the test-id words or the approval are looked at, and so before the key is read and the
    // ledger is opened: nothing written.
    assert.doesNotMatch(refused.stderr, /setups|test-id words|approval file|ANTHROPIC_API_KEY|ledger/);
    assert.ok(!existsSync(out));
    // The two lists are what stops the command once the journey is given: they are read after it.
    assert.match(cli(...common, ...unread, "--paid-approval", approval, "--journey", file("journey-first.json", JSON.stringify(journey)), "--out", out).stderr, /^The list of setups could not be read/);
    // With the journey the inventory was taken after, it goes on, to the approval (here none): the journey was what it lacked.
    const journeyFile = file("journey.json", JSON.stringify(journey));
    const onward = cli(...common, "--paid-approval", approval, "--journey", journeyFile, "--out", out);
    assert.equal(onward.status, 2);
    assert.match(onward.stderr, /^No model was asked\. The run is not under the owner's approval:\n  - the approval file could not be read/);
    // A journey that is not that one is refused by drafting's admission, as before, before a request is built; and, as
    // the refusal without one, before the setups and the test-id words are read.
    const other = cli(...common, ...unread, "--paid-approval", approval, "--journey", file("other.json", JSON.stringify(afterApproved((binding) => (binding.drawing = { within: 2 })).journey)), "--out", out);
    assert.equal(other.status, 2);
    assert.equal(other.stderr, `Nothing was drafted and no model was asked:\n  - ${JOURNEY_REFUSALS.notThatJourney}\n`);
    // So is the journey an inventory records that sets the browser to a language there is not, and one that is no
    // approved check at all.
    const unset = afterApproved((binding) => (binding.locale = "en-US-GB")).journey;
    const unsetInventory = file("unset-inventory.json", JSON.stringify(assembled("http://localhost:3101", [ACCOUNT], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: unset.id, bindingSha256: bindingV2Sha256(unset) })));
    const browser = cli(...common.map((one) => (one === inventoryFile ? unsetInventory : one)), ...unread, "--paid-approval", approval, "--journey", file("unset.json", JSON.stringify(unset)), "--out", out);
    assert.equal(browser.status, 2);
    assert.equal(browser.stderr, `Nothing was drafted and no model was asked:\n  - ${JOURNEY_REFUSALS.browser}\n`);
    const shapeless = cli(...common, ...unread, "--paid-approval", approval, "--journey", file("shapeless.json", "{}"), "--out", out);
    assert.equal(shapeless.status, 2);
    assert.equal(shapeless.stderr, "The journey (--journey) is not an approved check of format version 2: its shape does not hold.\n");
    assert.ok(!existsSync(out));
    // Drafting that costs nothing is not held to it.
    const rules = cli("--criteria", criteria, "--revision", "read-r1", "--inventory", inventoryFile, "--proposer", "rules", "--out", out);
    assert.equal(rules.status, 0, rules.stderr);
    // Printed before any spending: which journey a paid run of this inventory needs. What an approval would say, and what
    // the model would be sent, are not changed by it: neither names the journey.
    const request = cli(...common, "--print-approval-request", "--max-usd", "0.5", "--max-runs", "1", "--max-usd-total", "1");
    assert.equal(request.status, 0, request.stderr);
    words(request.stderr);
    assert.equal((JSON.parse(request.stdout) as { inventorySha256: string }).inventorySha256, local.sha256);
    const model = cli(...common, "--print-model-input");
    assert.equal(model.status, 0, model.stderr);
    words(model.stderr);
    for (const printed of [request.stdout, model.stdout]) assert.ok(!printed.includes(sha) && !printed.includes(journey.id));
    // And that a draft refused for a rule of the two is not handed back to the model.
    assert.match(model.stderr, /One refused for a rule of a check and the journey it would be carried out after, or for anything else the model is not sent \(a setup, words of a page it is not shown\), is not in it, and the model is told nothing of it/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// The synthetic shop's demonstration (docs/design/READ-AFTER-JOURNEY.md, i): one checkout journey, the owner's, and
// the model's read of the blanket's points after it. Every value is synthetic.
const SHOP_WELCOME = "A first paid order earns a welcome bonus of 100 points.";
const SHOP_BLANKET = "An order of the Wool Throw Blanket alone earns 129 points.";
const SHOP_TEXT = `${SHOP_WELCOME}\n\n${SHOP_BLANKET}\n`;
const sight = (id: string, value: string) => ({ kind: "see", reading: { path: "/account", locator: shown(id), valueKind: "number", unit: "plain" }, expected: { from: "literal", value } });
/** The checkout journey: sign in, put the blanket alone in the cart, see the 0s, pay, see the order and its contents; it reads the welcome bonus, 100. */
const CHECKOUT = sealed(
  {
    formatVersion: 2,
    id: "shop-checkout",
    snapshotId: "shop-r1",
    snapshotSha256: sha256Hex(SHOP_TEXT),
    quote: { start: 0, end: SHOP_WELCOME.length },
    locale: "en-US",
    timezone: "UTC",
    background: [],
    tolerated: [],
    settling: { within: 2, readings: 3 },
    setup: { kind: "fixture", method: "POST", path: "/api/test/customers", body: '{"key":"{{key}}"}' },
    steps: [
      { kind: "open", path: "/login" },
      { kind: "fill", path: "/login", locator: role("textbox", "Email"), value: { from: "fixture", field: "email" } },
      { kind: "fill", path: "/login", locator: role("textbox", "Password"), value: { from: "fixture", field: "password" } },
      { kind: "act", path: "/login", locator: role("button", "Sign in"), expects: { write: "one", method: "POST", path: "/login" } },
      { kind: "open", path: "/" },
      { kind: "act", path: "/", locator: role("button", "Add Wool Throw Blanket to cart"), expects: { write: "one", method: "POST", path: "/" } },
      sight("paid-orders-count", "0"),
      sight("purchase-points-credited", "0"),
      sight("welcome-points-credited", "0"),
      { kind: "open", path: "/checkout" },
      { kind: "fill", path: "/checkout", locator: role("textbox", "Card number"), value: { from: "literal", text: "4242 4242 4242 4242" } },
      { kind: "act", path: "/checkout", locator: role("button", "Pay now"), expects: { write: "one", method: "POST", path: "/checkout" } },
      sight("paid-orders-count", "1"),
      sight("latest-order-line-count", "1"),
      sight("latest-order-quantity-wool-throw-blanket", "1"),
    ],
    observation: { path: "/account", locator: shown("welcome-points-credited"), valueKind: "number", unit: "plain" },
    expected: { start: SHOP_WELCOME.indexOf("100"), end: SHOP_WELCOME.indexOf("100") + 3, value: "100" },
    comparison: { operator: "equals" },
    affirmed: AFFIRMED,
    governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS },
    confirmations: [],
    safeguardVersion: SAFEGUARD_VERSION,
    drawing: { within: 2 },
    templateVersion: TEMPLATE_VERSION,
    interpretationSha256: "0".repeat(64),
  },
  SHOP_TEXT,
);

test("the shop's demonstration: after the owner's checkout journey, a read of the blanket's points, 129, with nothing of its own seen, is proposed; a read of the welcome bonus repeats the journey's own check and is not kept, nor is one of an element the journey did not see before paying", async () => {
  assert.deepEqual([FORMAT_2.problems(CHECKOUT, SHOP_TEXT), checkProblems(CHECKOUT)], [[], []]);
  const accountIds = ["paid-orders-count", "purchase-points-credited", "welcome-points-credited", "latest-order-purchase-points", "latest-order-line-count", "latest-order-quantity-wool-throw-blanket", "loyalty-balance"];
  const inventory = assembled("http://localhost:3101", [page("/account", "Account", accountIds.map((id) => element(shown(id), "number", id.replaceAll("-", " "))))], INVENTORY_LIMITS.totalBytes, { runId: RUN_ID, bindingId: CHECKOUT.id, bindingSha256: bindingV2Sha256(CHECKOUT) });
  const input: DraftInput = { criteria: { revisionId: "shop-r1", sha256: sha256Hex(SHOP_TEXT), text: SHOP_TEXT }, inventory, fixtures: [], maxProposals: 10, journey: CHECKOUT };
  const reply = [readOf(3, "blanket-points-after-checkout", "purchase-points-credited"), readOf(1, "welcome-again", "welcome-points-credited"), readOf(3, "latest-order-points", "latest-order-purchase-points")];
  const set = await drafted(input, recorded(reply));
  assert.deepEqual(set.proposals.map((one) => [one.line, (one.binding as { id: string }).id, (one.binding as { expected: { value: string } }).expected.value]), [[3, "blanket-points-after-checkout", "129"]]);
  const [blanket] = set.proposals;
  assert.deepEqual([blanket!.binding.steps, blanket!.binding.observation], [[{ kind: "open", path: "/account" }], { path: "/account", locator: shown("purchase-points-credited"), valueKind: "number", unit: "plain" }]);
  assert.equal(blanket!.notes.at(-1), readAfterJourneyNote(CHECKOUT.id, bindingV2Sha256(CHECKOUT), true));
  approvableRead(blanket!.binding, CHECKOUT, SHOP_TEXT);
  // The welcome bonus is the journey's own observation (rule 6); the latest order's points are not seen before paying (rule 1).
  assert.deepEqual(set.rejected.map((one) => [one.id, one.reasons]), [
    ["welcome-again", [pairWhy(PAIR_WORDS.readsJourneyPlace)]],
    ["latest-order-points", [pairWhy(PAIR_WORDS.notSeenBefore)]],
  ]);
  assert.deepEqual([set.needsConditionValue, set.needsJourneyApproval], [[], []]);
});

test("the command drafts reads with the journey given (--journey), says so by the check's hash alone, and refuses a journey that is not the one the inventory was taken after, before anything is written", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-draft-journey-"));
  try {
    const { journey, inventory } = afterApproved();
    const file = (name: string, content: string) => (writeFileSync(path.join(directory, name), content), path.join(directory, name));
    const common = ["--criteria", file("criteria.md", READ_LINES), "--revision", "read-r1", "--inventory", file("inventory.json", JSON.stringify(inventory)), "--proposer", "fixture", "--fixture", file("fixture.json", JSON.stringify({ proposals: [readOf(3, "stars-after", "stars"), readOf(3, "pressed", "stars", { steps: [{ kind: "open", path: "/account" }, { kind: "act", path: "/account", locator: role("button", "Show"), expects: { write: "none" } }, { kind: "open", path: "/account" }, seeing("level", { from: "quote", number: 2 })] })], notProposed: [] }))];
    const out = path.join(directory, "set.json");
    const done = cli(...common, "--journey", file("journey.json", JSON.stringify(journey)), "--out", out);
    assert.equal(done.status, 0, done.stderr);
    const set = JSON.parse(readFileSync(out, "utf8")) as DraftSet;
    assert.deepEqual(set.proposals.map((one) => [(one.binding as { id: string }).id, one.binding.after]), [["stars-after", { bindingId: journey.id, bindingSha256: bindingV2Sha256(journey) }]]);
    assert.deepEqual(set.needsJourneyApproval.map((one) => one.id), ["pressed"]);
    assert.equal(set.journeyGiven, true);
    assert.ok(!readFileSync(out, "utf8").includes('"affirmed"'));
    assert.match(done.stdout, new RegExp(`^The inventory was taken after an approved check's journey \\(that check's sha256 ${bindingV2Sha256(journey)}\\), and that check was given \\(--journey\\): a draft that only opens pages and reads, and sees no value but one its own line states, is suggested as a check carried out after it, whose approver affirms that the journey establishes the state; nothing here affirms it\\. Every other draft that is kept waits for a person, and every draft says which journey its pages were read after\\.$`, "m"));
    assert.doesNotMatch(done.stdout, /so no draft of it is a proposal/);
    assert.ok(!`${done.stdout}${done.stderr}`.includes(journey.id));
    // Without it, as it was.
    const without = path.join(directory, "without.json");
    const plain = cli(...common, "--out", without);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /so no draft of it is a proposal/);
    assert.deepEqual((JSON.parse(readFileSync(without, "utf8")) as DraftSet).proposals, []);
    // Refused, and nothing written: another journey's binding, another revision's, no journey in the inventory, not JSON, not a binding, no file.
    const other = afterApproved((binding) => (binding.drawing = { within: 2 })).journey;
    const refusals: [string, string[], RegExp][] = [
      ["another binding", ["--journey", file("other.json", JSON.stringify(other))], new RegExp(`^Nothing was drafted:\\n  - ${JOURNEY_REFUSALS.notThatJourney.replace(/[()]/g, "\\$&")}\\n$`)],
      ["an inventory taken after none", ["--journey", path.join(directory, "journey.json"), "--inventory", file("plain-inventory.json", JSON.stringify(inventoryOf([ACCOUNT])))], new RegExp(`^Nothing was drafted:\\n  - ${JOURNEY_REFUSALS.noJourney.replace(/[()]/g, "\\$&")}\\n$`)],
      ["not JSON", ["--journey", file("not.json", "{")], /^The journey is not JSON\.\n$/],
      ["not a binding", ["--journey", file("shapeless.json", JSON.stringify({ id: journey.id }))], /^The journey \(--journey\) is not an approved check of format version 2: its shape does not hold\.\n$/],
      ["no file", ["--journey", path.join(directory, "missing.json")], /^The journey could not be read: it is not a file that is there, or it is too large\.\n$/],
    ];
    for (const [what, args, words] of refusals) {
      const third = path.join(directory, `third-${what.replaceAll(" ", "-")}.json`);
      const refused = cli(...common, ...args, "--out", third);
      assert.equal(refused.status, 2, what);
      assert.match(refused.stderr, words, what);
      assert.ok(!existsSync(third), what);
      assert.ok(!`${refused.stdout}${refused.stderr}`.includes(journey.id), what);
    }
    // A journey is no part of what a model is sent, nor of an approval: it is not taken where only those are printed.
    for (const printing of ["--print-model-input", "--print-approval-request"]) {
      const refused = cli("--criteria", path.join(directory, "criteria.md"), "--revision", "read-r1", "--inventory", path.join(directory, "inventory.json"), "--proposer", "model", "--model", "a-model", printing, ...(printing === "--print-approval-request" ? ["--max-usd", "0.5", "--max-runs", "1", "--max-usd-total", "1"] : []), "--journey", path.join(directory, "journey.json"));
      assert.equal(refused.status, 2, printing);
      assert.equal(refused.stdout, "", printing);
      assert.equal(refused.stderr, "--journey decides only what is kept of a reply: it is not sent to the model, and an approval does not name it. It is not taken with --print-approval-request or --print-model-input.\n", printing);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
