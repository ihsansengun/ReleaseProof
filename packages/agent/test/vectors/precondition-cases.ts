// The cases of the precondition vectors (docs/design/PRECONDITION-SUPPORT.md, approved by the owner on 3 December
// 2026, stage 1): for a criteria text and a format-2 binding, what supports each of its preconditions (`see` steps),
// as `preconditionBases` works it out. A control plane that shows an approver another basis than the engine works
// out is held to these (test/vectors/precondition-bases-v1.json, written from them).
//
// Each case says, for each `see` step in order: where it is seen (at the starting state, after the setup actions
// before the check's first sight, or after the journey's own actions), the bases worked out in code ("fixture-start",
// a synthetic starting state seen before any write the check declares, or "witnessed" by the
// write of a step and an earlier sight), the flags ("another-line:N", "own-expected", "own-quote"), and the outcome
// ("settled" by code, "person" must record a basis, or "waits-on:N" until step N has a recorded basis).
//
// The cases of what a person records (`recordedCases`, test/vectors/precondition-recorded-v1.json): for a criteria
// text, a binding and the bases a person recorded for its preconditions, as a control plane stores them with the
// approval, whether every precondition is settled, as `preconditionsSettled` works it out, with each step's outcome
// ("code", "recorded", "witnessed" or "not settled") and its problems, by the names of RECORDED_BASIS_PROBLEMS.
import { AFFIRMED, BindingV2, bindingV2Sha256, JOURNEY_ESTABLISHES_STATE, NOTHING_ELSE_GOVERNS } from "../../src/remote/binding-v2.ts";
import { preconditionBases, preconditionsSettled, RECORDED_BASIS_PROBLEMS, type PreconditionOfStep, type PreconditionsSettled } from "../../src/remote/check-rules.ts";
import { sha256Hex } from "../../src/remote/request.ts";

// ---- the two shop journeys, as the dashboard's scripts/dogfood/journeys.ts writes them ------------------------

export const SHOP_WELCOME = "A first paid order earns a welcome bonus of 100 points.";
export const SHOP_BLANKET = "An order of the Wool Throw Blanket alone earns 129 points.";
const SHOP = `${SHOP_WELCOME}\n\n${SHOP_BLANKET}\n`;

const role = (name: string, kind: "textbox" | "button") => ({ by: "role" as const, role: kind, name });
type Unit = "plain" | "currency-units" | "currency-hundredths";
const reading = (value: string, unit: Unit = "plain", path = "/account") => ({ path, locator: { by: "testid" as const, value }, valueKind: unit === "plain" ? ("number" as const) : ("amount" as const), unit });
const see = (value: string, shown: string, unit: Unit = "plain", path = "/account") => ({ kind: "see" as const, reading: reading(value, unit, path), expected: { from: "literal" as const, value: shown } });
const PREPARATION = [
  { kind: "open", path: "/login" },
  { kind: "fill", path: "/login", locator: role("Email", "textbox"), value: { from: "fixture", field: "email" } },
  { kind: "fill", path: "/login", locator: role("Password", "textbox"), value: { from: "fixture", field: "password" } },
  { kind: "act", path: "/login", locator: role("Sign in", "button"), expects: { write: "one", method: "POST", path: "/login" } },
  { kind: "open", path: "/" },
  { kind: "act", path: "/", locator: role("Add Wool Throw Blanket to cart", "button"), expects: { write: "one", method: "POST", path: "/" } },
];
const PAYMENT = [
  { kind: "open", path: "/checkout" },
  { kind: "fill", path: "/checkout", locator: role("Card number", "textbox"), value: { from: "literal", text: "4242 4242 4242 4242" } },
  { kind: "act", path: "/checkout", locator: role("Pay now", "button"), expects: { write: "one", method: "POST", path: "/checkout" } },
];
const FIXTURE = { kind: "fixture", method: "POST", path: "/api/test/customers", body: '{"key":"{{key}}"}' };
// A journey that needs no sign-in. The engine's runner calls a fixture outside any browser and then opens a browser
// with nothing stored, so a fixture can set state up but cannot sign a browser in: a starting state is seen before
// any write only where a page shows it without signing in. Here the fixture sets the test's shop state up, a public
// page (/stats) shows it, and the item is bought as a guest, on its own page, in one write.
const PUBLIC_FIXTURE = { kind: "fixture", method: "POST", path: "/api/test/shop-state", body: '{"key":"{{key}}"}' };
const PUBLIC_PAGE = "/stats";
const GUEST_PAYMENT = [
  { kind: "open", path: "/buy/wool-throw-blanket" },
  { kind: "fill", path: "/buy/wool-throw-blanket", locator: role("Card number", "textbox"), value: { from: "literal", text: "4242 4242 4242 4242" } },
  { kind: "act", path: "/buy/wool-throw-blanket", locator: role("Pay now", "button"), expects: { write: "one", method: "POST", path: "/buy/wool-throw-blanket" } },
];

/** A sight of a reading: its test id, the value shown, and its unit when it is not a plain number. */
type Sight = [testId: string, value: string, unit?: Unit];
/** `then` are further payments, each followed by what is seen after it: several witness windows. */
type Journey = { id: string; statement: string; expected: string; observed: string; observedUnit?: Unit; before: Sight[]; after: Sight[]; then?: Sight[][]; setup?: unknown; withoutSignIn?: boolean; preparation?: unknown[] };

/** A format-2 binding as an approver would sign it, but for its hash of the text shown, which nothing here reads. */
function bound(criteria: string, statement: string, expected: string, rest: { id: string; setup: unknown; steps: unknown[]; observation: unknown }, quoted = false): BindingV2 {
  const start = criteria.indexOf(statement);
  const place = statement.indexOf(expected);
  if (start < 0 || criteria.indexOf(statement, start + 1) >= 0) throw new Error(`the statement of ${rest.id} does not stand exactly once in its criteria text`);
  if (!quoted && (place < 0 || statement.indexOf(expected, place + 1) >= 0)) throw new Error(`the statement of ${rest.id} does not state its value exactly once`);
  return BindingV2.parse({
    formatVersion: 2, id: rest.id, snapshotId: "revision-1", snapshotSha256: sha256Hex(criteria), quote: { start, end: start + statement.length },
    locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 }, setup: rest.setup, steps: rest.steps,
    observation: rest.observation, expected: { start: place, end: place + expected.length, value: expected },
    comparison: { operator: "equals" }, affirmed: AFFIRMED, governing: { spans: [], nothingElse: NOTHING_ELSE_GOVERNS }, confirmations: [],
    safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64),
  });
}

/**
 * A journey as the shop's are written: sign in and add the item (the setup actions), see the starting values, pay,
 * see what paying did. `withoutSignIn`: the same readings on a public page after a fixture that sets the state up
 * (PUBLIC_FIXTURE), and each payment a guest's, in one write: its starting values are seen before any write.
 */
function journey(criteria: string, one: Journey): BindingV2 {
  const page = one.withoutSignIn ? PUBLIC_PAGE : "/account";
  const payment = one.withoutSignIn ? GUEST_PAYMENT : PAYMENT;
  const sights = (list: Sight[]) => list.map(([testId, value, unit]) => see(testId, value, unit, page));
  return bound(criteria, one.statement, one.expected, {
    id: one.id,
    setup: one.setup ?? (one.withoutSignIn ? PUBLIC_FIXTURE : FIXTURE),
    steps: [...(one.withoutSignIn ? [{ kind: "open", path: PUBLIC_PAGE }] : (one.preparation ?? PREPARATION)), ...sights(one.before), ...payment, ...sights(one.after), ...(one.then ?? []).flatMap((list) => [...payment, ...sights(list)])],
    observation: reading(one.observed, one.observedUnit, page),
  });
}

const WELCOME: Journey = { id: "shop-welcome-bonus-first-paid-order", statement: SHOP_WELCOME, expected: "100", observed: "welcome-points-credited", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"]] };
const BLANKET: Journey = {
  id: "shop-blanket-purchase-award", statement: SHOP_BLANKET, expected: "129", observed: "purchase-points-credited",
  before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"]],
  after: [["paid-orders-count", "1"], ["latest-order-line-count", "1"], ["latest-order-quantity-wool-throw-blanket", "1"]],
};
// The checkout journey (the dashboard's `shop-checkout-journey`, 5 December 2026): the blanket journey's order, the
// starting values of both credited reasons and of the paid orders seen before paying, the welcome bonus observed.
const CHECKOUT: Journey = {
  id: "shop-checkout-journey", statement: SHOP_WELCOME, expected: "100", observed: "welcome-points-credited",
  before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "0"]],
  after: [["paid-orders-count", "1"], ["latest-order-line-count", "1"], ["latest-order-quantity-wool-throw-blanket", "1"]],
};
// One side of the witnessed reciprocal pair the owner rejected (3 December 2026): the welcome check sees the purchase
// points go from 0 to 129, another statement's figure.
const RECIPROCAL: Journey = { ...WELCOME, id: "welcome-witnessing-purchase-points", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["purchase-points-credited", "0"]], after: [["paid-orders-count", "1"], ["purchase-points-credited", "129"]] };
const headed = (heading: string) => `${heading}\n\n${SHOP_WELCOME}\n`;
// A statement that is its value alone, on a line of its own under a heading that states no figure.
const VALUE_ALONE = "The welcome bonus, in points, for a first paid order:\n100\n";
// Statements whose value stands first, or last: words on one side of it only.
const VALUE_FIRST = "100 points are the welcome bonus of a first paid order.";
const VALUE_LAST = "A first paid order earns a welcome bonus in points of 100.";
/** A quote with a letter outside the basic plane (one character, two code units), and one with a letter and its combining mark. */
const ASTRAL = "A first paid order from \u{20BB7} earns a welcome bonus of 100 points.";
const MARKED = "A first paid order at Cafe\u0301 Lune earns a welcome bonus of 100 points.";
/** A quote with no word but its figures. */
const SUM = "100 + 29 = 129";
/**
 * A check carried out after the checkout journey (a read, design Option F): it opens the account page in the
 * journey's browser once the journey is done, sees the paid orders there, and reads the purchase points.
 */
function readAfterCheckout(): BindingV2 {
  const journeyBinding = journey(SHOP, CHECKOUT);
  return BindingV2.parse({
    ...bound(SHOP, SHOP_BLANKET, "129", { id: "purchase-points-after-checkout", setup: { kind: "fresh-browser" }, steps: [{ kind: "open", path: "/account" }, see("paid-orders-count", "1")], observation: reading("purchase-points-credited") }),
    after: { bindingId: journeyBinding.id, bindingSha256: bindingV2Sha256(journeyBinding), affirmed: JOURNEY_ESTABLISHES_STATE },
  });
}
/** A check whose only act declares no write (a notice dismissed), in a new browser: it has no write at all. */
const noticeOnly = (criteria: string) =>
  bound(criteria, SHOP_WELCOME, "100", {
    id: "welcome-after-a-notice-dismissed",
    setup: { kind: "fresh-browser" },
    steps: [{ kind: "open", path: "/account" }, { kind: "act", path: "/account", locator: role("Dismiss the notice", "button"), expects: { write: "none" } }, see("paid-orders-count", "0")],
    observation: reading("welcome-points-credited"),
  });

// ---- the read-only checks of the dogfooding statements ----------------------------------------------------------

const D1 = "The results page of the prepared run Checkout loyalty points shows 2 requirements as verified.";
const D2 = "The results page of the prepared run Checkout loyalty points shows 1 requirement as unverified.";
const D8 = "The overview of the prepared workspace shows 8 requirements as verified.";
const DOGFOOD = `${D1}\n\n${D2}\n\n${D8}\n`;
const RESULTS = "/runs/a0000000-0000-4000-8000-000000000402/results";
const at = (path: string, value: string) => ({ path, locator: { by: "testid" as const, value }, valueKind: "number" as const, unit: "plain" as const });

// ---- the cases ---------------------------------------------------------------------------------------------------

export type PreconditionCase = { name: string; criteria: string; binding: BindingV2; expected: string[] };

/** One step's outcome, in the short form the cases are written in. */
export function summary(step: PreconditionOfStep): string {
  const worked = step.worked.map((basis) => (basis.basis === "witnessed" ? `witnessed(write ${basis.write}, before ${basis.before})` : basis.basis));
  const flags = step.flags.map((flag) => (flag.flag === "another-line" ? `another-line:${flag.line}` : flag.flag));
  const outcome = step.settled ? "settled" : step.waitsOn !== undefined ? `waits-on:${step.waitsOn}` : "person";
  const seenAt = { "starting-state": "start", "after-setup-actions": "after setup", "after-journey-actions": "after journey" }[step.seenAt];
  return `step ${step.step} = ${step.value} (${seenAt}): [${worked.join(", ")}] [${flags.join(", ")}] ${outcome}`;
}

export function preconditionCases(): PreconditionCase[] {
  const shopWithWords = `${SHOP_WELCOME}\n\nAn order of the Wool Throw Blanket alone earns one hundred and twenty-nine points.\n`;
  const shopWithArabicIndic = `${SHOP_WELCOME}\n\nAn order of the Wool Throw Blanket alone earns ١٢٩ points.\n`;
  const reciprocal = RECIPROCAL;
  const ownAnswer = "The summary shows 2 verified and 1 unverified.";
  const ownAnswerText = `${ownAnswer}\n`;
  const ownAnswerBinding = (setup: unknown) =>
    bound(ownAnswerText, ownAnswer, "2", {
      id: "own-second-answer",
      setup,
      steps: [{ kind: "see", reading: at("/summary", "count-unverified"), expected: { from: "quote", start: ownAnswer.indexOf("1 unverified"), end: ownAnswer.indexOf("1 unverified") + 1, value: "1" } }],
      observation: at("/summary", "count-verified"),
    });
  // Money read in one unit and stated in the other (an amount, as the engine's own `holdsValue` takes it).
  const ORDER_TOTAL = "The order total is $24.99.";
  const shopWithPrice = `${SHOP_WELCOME}\n\nThe Wool Throw Blanket costs $24.99.\n`;
  const shopWithCents = `${SHOP_WELCOME}\n\nThe card is charged 2499 cents for the Wool Throw Blanket.\n`;
  // Another statement hard-wrapped so that its figure begins a line, as a number of a list would.
  const shopWrapped = `${SHOP_WELCOME}\n\nAn order of the Wool Throw Blanket alone earns points numbering\n129. They are credited once it is paid.\n`;
  const headedZero = headed("# Release 0, 3 December 2026");
  const CENTS = "The amount charged is 2499 cents.";
  const FEE = "The first paid order is charged 100 cents.";
  const DELIVERY = "The delivery fee is $1.00.";
  const WHOLE_TOTAL = "The order total is $2499.";
  const ONE_CENT = "The service fee is 1 cent.";
  const PRICED = "A first order of $24.99 earns a welcome bonus of 100 points.";
  // A known limit of the reader of figures, not patched spelling by spelling: a decimal comma.
  const shopWithDecimalComma = `${SHOP_WELCOME}\n\nThe Wool Throw Blanket costs 24,99 EUR.\n`;
  const readOnly = (statement: string, expected: string, path: string, observed: string, seen: string, value: string, id: string) => bound(DOGFOOD, statement, expected, { id, setup: { kind: "fresh-browser" }, steps: [{ kind: "see", reading: at(path, seen), expected: { from: "literal", value } }], observation: at(path, observed) });

  return [
    {
      name: "the welcome bonus journey: its starting values are seen after signing in and adding to the cart, so they are no synthetic starting state: a person records a basis, and the witnessed paid order waits on it",
      criteria: SHOP,
      binding: journey(SHOP, WELCOME),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "the blanket journey: the order's line count and quantity are seen only after paying, so a person records follows-from-steps or own-quote-condition",
      criteria: SHOP,
      binding: journey(SHOP, BLANKET),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7", "step 13 = 1 (after journey): [] [] person", "step 14 = 1 (after journey): [] [] person"],
    },
    {
      name: "the checkout journey: its three starting values are seen after signing in and adding to the cart, so a person records a basis for each (approved-setup-state is offered), the witnessed paid order waits on the first, and the order's line count and quantity need a basis of their own",
      criteria: SHOP,
      binding: journey(SHOP, CHECKOUT),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 1 (after journey): [] [] person", "step 15 = 1 (after journey): [] [] person"],
    },
    {
      name: "a quote that is its value alone: it has no words to state a starting condition, so own-quote-condition is not offered for its starting values",
      criteria: VALUE_ALONE,
      binding: journey(VALUE_ALONE, { ...WELCOME, id: "welcome-quote-value-alone", statement: "100" }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "a witnessed reciprocal pair, one side: the purchase points seen 0 then 129 across the payment are witnessed, and 129 is the figure line 3 states",
      criteria: SHOP,
      binding: journey(SHOP, reciprocal),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 129 (after journey): [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "a witnessed reciprocal pair, the other side: the welcome points seen 0 then 100 are witnessed, and 100 is the figure line 1 states",
      criteria: SHOP,
      binding: journey(SHOP, { ...BLANKET, id: "blanket-witnessing-welcome-points", before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"], ["welcome-points-credited", "100"]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 100 (after journey): [witnessed(write 12, before 9)] [another-line:1] person"],
    },
    {
      name: "a mirror element: a balance seen 0 then 100 as a precondition of the 100-point check is witnessed and is the check's own expected value",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-balance-mirror", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["loyalty-balance", "0"]], after: [["paid-orders-count", "1"], ["loyalty-balance", "100"]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 100 (after journey): [witnessed(write 12, before 9)] [own-expected] person"],
    },
    {
      name: "a read-only check with no precondition: nothing is invented (the format still asks every binding for a condition, and refuses this one for that)",
      criteria: DOGFOOD,
      binding: { ...readOnly(D8, "8", "/overview", "total-verified", "total-not-verified", "6", "no-precondition"), steps: [{ kind: "open", path: "/overview" }] },
      expected: [],
    },
    {
      name: "a read-only check whose precondition is another statement's answer (dogfooding statement 1): flagged, and a person records a basis",
      criteria: DOGFOOD,
      binding: readOnly(D1, "2", RESULTS, "count-verified", "count-not-verified", "1", "dogfood-statement-1"),
      expected: ["step 1 = 1 (start): [] [another-line:3] person"],
    },
    {
      name: "a read-only check whose precondition no line states (dogfooding statement 8): nothing flags it, nothing settles it, a person records a basis",
      criteria: DOGFOOD,
      binding: readOnly(D8, "8", "/overview", "total-verified", "total-not-verified", "6", "dogfood-statement-8"),
      expected: ["step 1 = 6 (start): [] [] person"],
    },
    {
      name: "a quote's own second answer, in a new browser: flagged as the quote's, a person records own-quote-condition or another basis",
      criteria: ownAnswerText,
      binding: ownAnswerBinding({ kind: "fresh-browser" }),
      expected: ["step 1 = 1 (start): [] [own-quote] person"],
    },
    {
      name: "a quote's own second answer after a fixture: fixture-start is worked out, and does not settle a flagged value by itself",
      criteria: ownAnswerText,
      binding: ownAnswerBinding(FIXTURE),
      expected: ["step 1 = 1 (start): [fixture-start] [own-quote] person"],
    },
    {
      name: "figures in a heading, a version label and a date that equal no precondition: nothing flagged",
      criteria: headed("# Release notes, version 2.4, 3 December 2026"),
      binding: journey(headed("# Release notes, version 2.4, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "a heading's figure that happens to equal a precondition: flagged only, never a refusal; the witnessed step it flags needs a recorded basis of its own",
      criteria: headed("# Release 1, version 2.1, 3 December 2026"),
      binding: journey(headed("# Release 1, version 2.1, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [another-line:1] person"],
    },
    {
      name: "another statement's figure written in words is flagged as its digits are",
      criteria: shopWithWords,
      binding: journey(shopWithWords, reciprocal),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 129 (after journey): [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "another statement's figure written in Arabic-Indic digits is flagged as its digits are",
      criteria: shopWithArabicIndic,
      binding: journey(shopWithArabicIndic, reciprocal),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 129 (after journey): [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "a witness whose value before is flagged waits for that step's recorded basis (that value is seen after setup actions here, so it needs one anyway: the case without sign-in below shows the flag alone doing it)",
      criteria: headed("# Release 0, 3 December 2026"),
      binding: journey(headed("# Release 0, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0 (after setup): [] [another-line:1] person", "step 8 = 0 (after setup): [] [another-line:1] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "a mirror element read in hundredths: the order total in cents seen 0 then 2499 is the check's own expected 24.99 in units, and is flagged",
      criteria: `${ORDER_TOTAL}\n`,
      binding: journey(`${ORDER_TOTAL}\n`, {
        id: "order-total-with-cents-mirror", statement: ORDER_TOTAL, expected: "24.99", observed: "order-total", observedUnit: "currency-units",
        before: [["order-total", "0.00", "currency-units"], ["total-cents", "0", "currency-hundredths"]], after: [["total-cents", "2499", "currency-hundredths"]],
      }),
      expected: ["step 7 = 0.00 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 2499 (after journey): [witnessed(write 11, before 8)] [own-expected] person"],
    },
    {
      name: "a witnessed reciprocal value read in hundredths: the amount charged seen 0 then 2499 is the price $24.99 that line 3 states, and is flagged",
      criteria: shopWithPrice,
      binding: journey(shopWithPrice, { ...WELCOME, id: "welcome-witnessing-amount-charged", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["charged", "0", "currency-hundredths"]], after: [["paid-orders-count", "1"], ["charged", "2499", "currency-hundredths"]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 2499 (after journey): [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "a witnessed reciprocal value read in units: the amount charged seen 0.00 then 24.99 is the 2499 cents that line 3 states, and is flagged",
      criteria: shopWithCents,
      binding: journey(shopWithCents, { ...WELCOME, id: "welcome-witnessing-amount-in-units", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["charged", "0.00", "currency-units"]], after: [["paid-orders-count", "1"], ["charged", "24.99", "currency-units"]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0.00 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 24.99 (after journey): [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "several witness windows: each sight is witnessed across its own write by the last sight before it since the write before, and a sight two writes back witnesses nothing",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-paid-twice", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["points-balance", "0"]], after: [["paid-orders-count", "1"]], then: [[["paid-orders-count", "2"], ["points-balance", "229"]]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 17 = 2 (after journey): [witnessed(write 16, before 13)] [] waits-on:7", "step 18 = 229 (after journey): [] [] person"],
    },
    {
      name: "a wait that passes through more than one step: each witness in the chain waits on the first step that needs a recorded basis",
      criteria: headedZero,
      binding: journey(headedZero, { ...WELCOME, id: "welcome-paid-twice-flagged-start", after: [["paid-orders-count", "1"]], then: [[["paid-orders-count", "2"]]] }),
      expected: ["step 7 = 0 (after setup): [] [another-line:1] person", "step 8 = 0 (after setup): [] [another-line:1] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7", "step 16 = 2 (after journey): [witnessed(write 15, before 12)] [] waits-on:7"],
    },
    {
      name: "another statement's figure that a hard wrap puts at the start of a line, as a list's number stands, is flagged as any other",
      criteria: shopWrapped,
      binding: journey(shopWrapped, reciprocal),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 129 (after journey): [witnessed(write 12, before 9)] [another-line:4] person"],
    },
    {
      name: "a mirror element read in units against a value expected in hundredths: 24.99 in units is the check's own 2499 cents, and is flagged",
      criteria: `${CENTS}\n`,
      binding: journey(`${CENTS}\n`, {
        id: "charged-cents-with-units-mirror", statement: CENTS, expected: "2499", observed: "charged-cents", observedUnit: "currency-hundredths",
        before: [["charged-cents", "0", "currency-hundredths"], ["order-total", "0.00", "currency-units"]], after: [["order-total", "24.99", "currency-units"]],
      }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0.00 (after setup): [] [] person", "step 12 = 24.99 (after journey): [witnessed(write 11, before 8)] [own-expected] person"],
    },
    {
      name: "money of another amount is not the check's own value: 2499.00 in units against an expected 24.99 in units is not flagged",
      criteria: `${ORDER_TOTAL}\n`,
      binding: journey(`${ORDER_TOTAL}\n`, {
        id: "order-total-with-another-amount", statement: ORDER_TOTAL, expected: "24.99", observed: "order-total", observedUnit: "currency-units",
        before: [["order-total", "0.00", "currency-units"], ["store-credit", "0.00", "currency-units"]], after: [["store-credit", "2499.00", "currency-units"]],
      }),
      expected: ["step 7 = 0.00 (after setup): [] [] person", "step 8 = 0.00 (after setup): [] [] person", "step 12 = 2499.00 (after journey): [witnessed(write 11, before 8)] [] waits-on:8"],
    },
    {
      name: "a count is no amount: a count of 1 against a value expected as 100 in hundredths is not flagged",
      criteria: `${FEE}\n`,
      binding: journey(`${FEE}\n`, {
        id: "fee-with-paid-count", statement: FEE, expected: "100", observed: "charged-cents", observedUnit: "currency-hundredths",
        before: [["paid-orders-count", "0"], ["charged-cents", "0", "currency-hundredths"]], after: [["paid-orders-count", "1"]],
      }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "the same figure in another unit is flagged: 2499 in hundredths against an expected $2499 in units",
      criteria: `${WHOLE_TOTAL}\n`,
      binding: journey(`${WHOLE_TOTAL}\n`, {
        id: "whole-total-with-cents-figure", statement: WHOLE_TOTAL, expected: "2499", observed: "order-total", observedUnit: "currency-units",
        before: [["order-total", "0.00", "currency-units"], ["total-cents", "0", "currency-hundredths"]], after: [["total-cents", "2499", "currency-hundredths"]],
      }),
      expected: ["step 7 = 0.00 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 2499 (after journey): [witnessed(write 11, before 8)] [own-expected] person"],
    },
    {
      name: "the same figure in another unit is flagged: 1 in units against an expected 1 in hundredths",
      criteria: `${ONE_CENT}\n`,
      binding: journey(`${ONE_CENT}\n`, {
        id: "one-cent-with-units-figure", statement: ONE_CENT, expected: "1", observed: "fee-cents", observedUnit: "currency-hundredths",
        before: [["fee-cents", "0", "currency-hundredths"], ["credit", "0.00", "currency-units"]], after: [["credit", "1", "currency-units"]],
      }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0.00 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 8)] [own-expected] person"],
    },
    {
      name: "a count is no amount in units either: a balance of 100 against a value expected as $1.00 is not flagged",
      criteria: `${DELIVERY}\n`,
      binding: journey(`${DELIVERY}\n`, {
        id: "delivery-fee-with-balance", statement: DELIVERY, expected: "1.00", observed: "delivery-fee", observedUnit: "currency-units",
        before: [["delivery-fee", "0.00", "currency-units"], ["points-balance", "0"]], after: [["points-balance", "100"]],
      }),
      expected: ["step 7 = 0.00 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 100 (after journey): [witnessed(write 11, before 8)] [] waits-on:8"],
    },
    {
      name: "a count that is the same figure as a value expected in hundredths: a balance of 100 against an expected 100 cents is flagged as the same figure",
      criteria: `${FEE}\n`,
      binding: journey(`${FEE}\n`, {
        id: "fee-with-balance-figure", statement: FEE, expected: "100", observed: "charged-cents", observedUnit: "currency-hundredths",
        before: [["charged-cents", "0", "currency-hundredths"], ["points-balance", "0"]], after: [["points-balance", "100"]],
      }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 100 (after journey): [witnessed(write 11, before 8)] [own-expected] person"],
    },
    {
      name: "money read in hundredths that is another figure of the check's own quote in units: 2499 against the quote's $24.99 is flagged as the quote's",
      criteria: `${PRICED}\n`,
      binding: journey(`${PRICED}\n`, { ...WELCOME, id: "welcome-with-own-price", statement: PRICED, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["charged", "0", "currency-hundredths"]], after: [["paid-orders-count", "1"], ["charged", "2499", "currency-hundredths"]] }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 9 = 0 (after setup): [] [] person", "step 13 = 1 (after journey): [witnessed(write 12, before 7)] [] waits-on:7", "step 14 = 2499 (after journey): [witnessed(write 12, before 9)] [own-quote] person"],
    },
    {
      name: "a known limit, pinned: a decimal comma (\"24,99\") is read as 24 and 99, so 2499 hundredths charged is not flagged, and where its value before is a synthetic starting state code settles it",
      criteria: shopWithDecimalComma,
      binding: journey(shopWithDecimalComma, { ...WELCOME, id: "welcome-witnessing-amount-decimal-comma", withoutSignIn: true, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["charged", "0", "currency-hundredths"]], after: [["paid-orders-count", "1"], ["charged", "2499", "currency-hundredths"]] }),
      expected: ["step 2 = 0 (start): [fixture-start] [] settled", "step 3 = 0 (start): [fixture-start] [] settled", "step 4 = 0 (start): [fixture-start] [] settled", "step 8 = 1 (after journey): [witnessed(write 7, before 2)] [] settled", "step 9 = 2499 (after journey): [witnessed(write 7, before 4)] [] settled"],
    },
    {
      name: "a journey that needs no sign-in, after a fixture that sets its state up: its starting values are seen on a public page before any write, a synthetic starting state (fixture-start), and code settles them and the witnessed paid order",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-without-sign-in", withoutSignIn: true }),
      expected: ["step 2 = 0 (start): [fixture-start] [] settled", "step 3 = 0 (start): [fixture-start] [] settled", "step 7 = 1 (after journey): [witnessed(write 6, before 2)] [] settled"],
    },
    {
      name: "a synthetic starting state does not settle a flagged value by itself: a start seen before any write that equals another line's figure",
      criteria: headedZero,
      binding: journey(headedZero, { ...WELCOME, id: "welcome-without-sign-in-flagged-start", withoutSignIn: true }),
      expected: ["step 2 = 0 (start): [fixture-start] [another-line:1] person", "step 3 = 0 (start): [fixture-start] [another-line:1] person", "step 7 = 1 (after journey): [witnessed(write 6, before 2)] [] waits-on:2"],
    },
    {
      name: "no fixture: a value seen before any write is a starting state, but nothing a fixture created, and code settles nothing",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-in-a-new-browser", setup: { kind: "fresh-browser" }, withoutSignIn: true }),
      expected: ["step 2 = 0 (start): [] [] person", "step 3 = 0 (start): [] [] person", "step 7 = 1 (after journey): [witnessed(write 6, before 2)] [] waits-on:2"],
    },
    {
      name: "a check carried out after a journey (a read) that sees a value of its own: it is seen in the journey's browser once the journey is done, a result of the journey, not a starting state; nothing is worked out in code, and approved setup state is not offered",
      criteria: SHOP,
      binding: readAfterCheckout(),
      expected: ["step 2 = 1 (after journey): [] [] person"],
    },
    {
      name: "a sight after an act that declares no write, and no write at all: nothing the check does fixes a value, so follows-from-steps is not offered",
      criteria: SHOP,
      binding: noticeOnly(SHOP),
      expected: ["step 3 = 0 (start): [] [] person"],
    },
    {
      name: "a quote whose value stands first: its words after the value can state a starting condition, so own-quote-condition is offered",
      criteria: `${VALUE_FIRST}\n`,
      binding: journey(`${VALUE_FIRST}\n`, { ...WELCOME, id: "welcome-value-first", statement: VALUE_FIRST }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "a quote whose value stands last: its words before the value can state a starting condition, so own-quote-condition is offered",
      criteria: `${VALUE_LAST}\n`,
      binding: journey(`${VALUE_LAST}\n`, { ...WELCOME, id: "welcome-value-last", statement: VALUE_LAST }),
      expected: ["step 7 = 0 (after setup): [] [] person", "step 8 = 0 (after setup): [] [] person", "step 12 = 1 (after journey): [witnessed(write 11, before 7)] [] waits-on:7"],
    },
    {
      name: "a quote with no word but its figures: nothing in it can state a starting condition, so own-quote-condition is not offered, and nothing else is",
      criteria: `${SUM}\n`,
      binding: bound(`${SUM}\n`, SUM, "129", { id: "points-as-a-sum", setup: { kind: "fresh-browser" }, steps: [{ kind: "open", path: "/account" }, see("paid-orders-count", "0")], observation: reading("purchase-points-credited") }),
      expected: ["step 2 = 0 (start): [] [] person"],
    },
    // The flag alone, where everything else is settled: a witnessed value that is another line's figure, or the
    // check's own expected value, stays with a person while the value before it is settled in code.
    {
      name: "a witnessed reciprocal pair without sign-in: the purchase points seen 0 then 129 are witnessed from a settled starting state, and 129 is still a person's, for it is the figure line 3 states",
      criteria: SHOP,
      binding: journey(SHOP, { ...reciprocal, id: "welcome-witnessing-purchase-points-without-sign-in", withoutSignIn: true }),
      expected: ["step 2 = 0 (start): [fixture-start] [] settled", "step 3 = 0 (start): [fixture-start] [] settled", "step 4 = 0 (start): [fixture-start] [] settled", "step 8 = 1 (after journey): [witnessed(write 7, before 2)] [] settled", "step 9 = 129 (after journey): [witnessed(write 7, before 4)] [another-line:3] person"],
    },
    {
      name: "a mirror element without sign-in: a balance seen 0 then 100 is witnessed from a settled starting state, and 100 is still a person's, for it is the check's own expected value",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-balance-mirror-without-sign-in", withoutSignIn: true, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["loyalty-balance", "0"]], after: [["paid-orders-count", "1"], ["loyalty-balance", "100"]] }),
      expected: ["step 2 = 0 (start): [fixture-start] [] settled", "step 3 = 0 (start): [fixture-start] [] settled", "step 4 = 0 (start): [fixture-start] [] settled", "step 8 = 1 (after journey): [witnessed(write 7, before 2)] [] settled", "step 9 = 100 (after journey): [witnessed(write 7, before 4)] [own-expected] person"],
    },
    {
      name: "several witness windows without sign-in: a chain of witnesses from a settled starting state is settled link by link, and a sight two writes back witnesses nothing",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-paid-twice-without-sign-in", withoutSignIn: true, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["points-balance", "0"]], after: [["paid-orders-count", "1"]], then: [[["paid-orders-count", "2"], ["points-balance", "229"]]] }),
      expected: ["step 2 = 0 (start): [fixture-start] [] settled", "step 3 = 0 (start): [fixture-start] [] settled", "step 4 = 0 (start): [fixture-start] [] settled", "step 8 = 1 (after journey): [witnessed(write 7, before 2)] [] settled", "step 12 = 2 (after journey): [witnessed(write 11, before 8)] [] settled", "step 13 = 229 (after journey): [] [] person"],
    },
  ];
}

/** The vectors as they are written to the file: each case with the engine's whole answer, words and all. */
export function preconditionVectorsText(): string {
  const vectors = preconditionCases().map(({ name, criteria, binding }) => ({ name, criteria, binding, bases: preconditionBases(binding, criteria) }));
  return `${JSON.stringify({ design: "docs/design/PRECONDITION-SUPPORT.md", vectors }, null, 2)}\n`;
}

// ---- what a person records, held -------------------------------------------------------------------------------

export type RecordedCase = { name: string; criteria: string; binding: BindingV2; recorded: unknown; expected: string[] };

/** A problem by its name in RECORDED_BASIS_PROBLEMS. */
const problemName = (problem: string) => Object.entries(RECORDED_BASIS_PROBLEMS).find(([, words]) => words === problem)?.[0] ?? `unknown: ${problem}`;

/** What `preconditionsSettled` says, in the short form the cases are written in: each step, the problems of no step, and the outcome. */
export function settledSummary(result: PreconditionsSettled): string[] {
  return [
    ...result.steps.map((step) => `step ${step.step}: ${step.settledBy ?? "not settled"}${step.recorded === undefined ? "" : ` (${step.recorded})`}${step.problems.length === 0 ? "" : ` [${step.problems.map(problemName).join(", ")}]`}`),
    ...result.problems.map((problem) => `problem: ${problemName(problem)}`),
    result.settled ? "settled" : "not settled",
  ];
}

/** Approved setup state for step `step`: the value as the person confirms it, and the setup steps named (by default the sign-in and the adding to the cart). */
const setupState = (step: number, value: string, steps: number[] = [4, 6]) => ({ step, basis: "approved-setup-state", steps, value });
const follows = (step: number, steps: number[]) => ({ step, basis: "follows-from-steps", steps });
/** Own-quote-condition for step `step`: words of the statement, at their first place in it. */
const quoted = (step: number, statement: string, words: string) => {
  const start = statement.indexOf(words);
  if (start < 0) throw new Error(`"${words}" is not in the statement`);
  return { step, basis: "own-quote-condition", words: { start, end: start + words.length, text: words } };
};

export function recordedCases(): RecordedCase[] {
  const headedZero = headed("# Release 0, 3 December 2026");
  const PRICED = "A first order of $24.99 earns a welcome bonus of 100 points.";
  const ownAnswer = "The summary shows 2 verified and 1 unverified.";
  const ownAnswerBinding = bound(`${ownAnswer}\n`, ownAnswer, "2", {
    id: "own-second-answer",
    setup: { kind: "fresh-browser" },
    steps: [{ kind: "see", reading: at("/summary", "count-unverified"), expected: { from: "quote", start: ownAnswer.indexOf("1 unverified"), end: ownAnswer.indexOf("1 unverified") + 1, value: "1" } }],
    observation: at("/summary", "count-verified"),
  });
  // A sign-in and the adding to the cart with, between them, an act that declares no write (a notice dismissed).
  const withNotice = [...PREPARATION.slice(0, 5), { kind: "act", path: "/", locator: role("Dismiss the notice", "button"), expects: { write: "none" } }, PREPARATION[5]];
  const noPrecondition = { ...bound(DOGFOOD, D8, "8", { id: "no-precondition", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", reading: at("/overview", "total-not-verified"), expected: { from: "literal", value: "6" } }], observation: at("/overview", "total-verified") }), steps: [{ kind: "open" as const, path: "/overview" }] };
  const welcome = journey(SHOP, WELCOME);
  const blanket = journey(SHOP, BLANKET);
  const starts = [setupState(7, "0"), setupState(8, "0")];
  const mirror = journey(SHOP, { ...WELCOME, id: "welcome-with-balance-mirror", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["loyalty-balance", "0"]], after: [["paid-orders-count", "1"], ["loyalty-balance", "100"]] });
  const welcomeAfterSetup = journey(SHOP, { ...BLANKET, id: "blanket-with-welcome-points-after-setup", before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "100"]] });
  const dogfood = (statement: string, expected: string, path: string, observed: string, seen: string, value: string, id: string) =>
    bound(DOGFOOD, statement, expected, { id, setup: { kind: "fresh-browser" }, steps: [{ kind: "see", reading: at(path, seen), expected: { from: "literal", value } }], observation: at(path, observed) });
  // Another text at the same places: line 1's figure 100 written as 101, so nothing flags the welcome points seen 100.
  const shopOtherRevision = SHOP.replace("bonus of 100", "bonus of 101");
  const read = readAfterCheckout();

  return [
    // The shop's three journeys, as the dashboard writes them (scripts/dogfood/journeys.ts), with the bases the design names.
    {
      name: "the welcome bonus journey: the paid orders and the welcome points seen 0 after signing in and adding to the cart are approved setup state, named by setup steps 4 and 6, and the paid order seen 1 after paying is witnessed from it",
      criteria: SHOP,
      binding: welcome,
      recorded: starts,
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "settled"],
    },
    {
      name: "the blanket journey: its starting values are approved setup state, and the order's line count and quantity follow from the adding and the paying, or are the quote's own condition",
      criteria: SHOP,
      binding: blanket,
      recorded: [...starts, follows(13, [6, 11]), quoted(14, SHOP_BLANKET, "An order of the Wool Throw Blanket alone")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "step 13: recorded (follows-from-steps)", "step 14: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "the checkout journey: its three starting values are approved setup state, its paid order is witnessed from it, and the order's line count and quantity follow from named steps",
      criteria: SHOP,
      binding: journey(SHOP, CHECKOUT),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), follows(14, [5, 6, 12]), follows(15, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: recorded (follows-from-steps)", "step 15: recorded (follows-from-steps)", "settled"],
    },
    {
      name: "the welcome bonus journey with other bases: own-quote-condition ('A first paid order') for no paid order before, and approved setup state naming the sign-in alone",
      criteria: SHOP,
      binding: welcome,
      recorded: [quoted(7, SHOP_WELCOME, "A first paid order"), setupState(8, "0", [4])],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "settled"],
    },
    {
      name: "an approval that records nothing (one made before the bases existed): no starting value is settled, and the witness waits",
      criteria: SHOP,
      binding: welcome,
      recorded: [],
      expected: ["step 7: not settled [missing]", "step 8: not settled [missing]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "what is recorded is not a list: nothing is recorded",
      criteria: SHOP,
      binding: welcome,
      recorded: null,
      expected: ["step 7: not settled [missing]", "step 8: not settled [missing]", "step 12: not settled [witnessUnsettled]", "problem: notAList", "not settled"],
    },
    // Approved setup state, held to its rule.
    {
      name: "approved-setup-state names steps that are not writes: an open and a fill",
      criteria: SHOP,
      binding: welcome,
      recorded: [setupState(7, "0", [1, 3]), setupState(8, "0")],
      expected: ["step 7: not settled (approved-setup-state) [notAWrite]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "approved-setup-state names an act that declares no write: it is no write",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-a-notice-dismissed", preparation: withNotice }),
      recorded: [setupState(8, "0", [4, 6]), setupState(9, "0", [4, 7])],
      expected: ["step 8: not settled (approved-setup-state) [notAWrite]", "step 9: recorded (approved-setup-state)", "step 13: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "approved-setup-state names steps after the check's first see: the paying, and a sight",
      criteria: SHOP,
      binding: welcome,
      recorded: [setupState(7, "0", [4, 11]), setupState(8, "0", [6, 7])],
      expected: ["step 7: not settled (approved-setup-state) [notBeforeFirstSee]", "step 8: not settled (approved-setup-state) [notAWrite, notBeforeFirstSee]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "approved-setup-state at the starting state: a value seen before any write is no setup state (here in a new browser, with no fixture)",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-in-a-new-browser", setup: { kind: "fresh-browser" }, withoutSignIn: true }),
      recorded: [setupState(2, "0", [6]), setupState(3, "0", [6])],
      expected: ["step 2: not settled (approved-setup-state) [notAfterSetup, notBeforeFirstSee]", "step 3: not settled (approved-setup-state) [notAfterSetup, notBeforeFirstSee]", "step 7: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "approved-setup-state after the journey's own actions: the order's line count is a journey result, not setup state",
      criteria: SHOP,
      binding: blanket,
      recorded: [...starts, setupState(13, "1"), follows(14, [6, 11])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "step 13: not settled (approved-setup-state) [notAfterSetup]", "step 14: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "the value confirmed is not the step's value as written",
      criteria: SHOP,
      binding: welcome,
      recorded: [setupState(7, "00"), setupState(8, "0")],
      expected: ["step 7: not settled (approved-setup-state) [notTheValue]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "a named step that is not a step of the check, and named steps not listed once each, lowest first",
      criteria: SHOP,
      binding: blanket,
      recorded: [setupState(7, "0", [4, 99]), setupState(8, "0", [6, 4]), follows(13, []), follows(14, [6, 6, 11])],
      expected: ["step 7: not settled (approved-setup-state) [notOfCheck]", "step 8: not settled (approved-setup-state) [stepsList]", "step 12: not settled [witnessUnsettled]", "step 13: not settled (follows-from-steps) [stepsList]", "step 14: not settled (follows-from-steps) [stepsList]", "not settled"],
    },
    // No reciprocal preconditions: approved setup state never settles a flagged value.
    {
      name: "a flagged starting value: 0 seen after the setup actions is the figure of the heading 'Release 0', so approved-setup-state does not settle it, and own-quote-condition still can",
      criteria: headedZero,
      binding: journey(headedZero, WELCOME),
      recorded: [quoted(7, SHOP_WELCOME, "A first paid order"), setupState(8, "0")],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: not settled (approved-setup-state) [flagged]", "step 12: witnessed", "not settled"],
    },
    {
      name: "another statement's answer as setup state: the blanket check sees the welcome points 100 after the setup actions, the figure line 1 states, and approved-setup-state does not settle it",
      criteria: SHOP,
      binding: welcomeAfterSetup,
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "100"), follows(14, [6, 12]), follows(15, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (approved-setup-state) [flagged]", "step 13: witnessed", "step 14: recorded (follows-from-steps)", "step 15: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "the check's own expected value as setup state: a balance of 100 seen after the setup actions of the 100-point check, and approved-setup-state does not settle it",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-balance-after-setup", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["loyalty-balance", "100"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "100")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (approved-setup-state) [flagged]", "step 13: witnessed", "not settled"],
    },
    {
      name: "another figure of the check's own quote as setup state: 2499 hundredths in the cart is the quote's $24.99, and approved-setup-state does not settle it",
      criteria: `${PRICED}\n`,
      binding: journey(`${PRICED}\n`, { ...WELCOME, id: "welcome-with-own-price-after-setup", statement: PRICED, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["cart-total", "2499", "currency-hundredths"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "2499")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (approved-setup-state) [flagged]", "step 13: witnessed", "not settled"],
    },
    {
      name: "the witnessed reciprocal pair, one side: approved setup state settles its starting values, and does not settle the 129 seen after paying (no setup state, and flagged)",
      criteria: SHOP,
      binding: journey(SHOP, RECIPROCAL),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), setupState(14, "129")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: not settled (approved-setup-state) [notAfterSetup, flagged]", "not settled"],
    },
    {
      name: "the mirror element: approved setup state settles its starting values, and does not settle the balance of 100 seen after paying (no setup state, and flagged)",
      criteria: SHOP,
      binding: mirror,
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), setupState(14, "100")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: not settled (approved-setup-state) [notAfterSetup, flagged]", "not settled"],
    },
    // A flagged value under the owner's decision of 5 December 2026 (option (a)): neither approved-setup-state nor
    // follows-from-steps settles one, under any label; own-quote-condition still does, on the approver's word that the
    // requirement's own words state the starting condition. Code cannot judge that: each check below that the
    // reviewer found settled is pinned both ways, refused under follows-from-steps and still settled by the quote's
    // words, so that the reliance on the approver's word is explicit. The control plane's own refusals of these checks
    // (the dashboard's borrowed.ts) stay.
    {
      name: "refused: one side of the witnessed reciprocal pair, the 129 seen after paying recorded as following from the adding and the paying",
      criteria: SHOP,
      binding: journey(SHOP, RECIPROCAL),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), follows(14, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: not settled (follows-from-steps) [followsFlagged]", "not settled"],
    },
    {
      name: "still settled on the approver's word: one side of the witnessed reciprocal pair, the 129 seen after paying recorded as the welcome quote's own condition, 'A first paid order'",
      criteria: SHOP,
      binding: journey(SHOP, RECIPROCAL),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), quoted(14, SHOP_WELCOME, "A first paid order")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "refused: the other side of the witnessed reciprocal pair, the welcome points 100 seen after paying recorded as following from the adding and the paying",
      criteria: SHOP,
      binding: journey(SHOP, { ...BLANKET, id: "blanket-witnessing-welcome-points", before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"], ["welcome-points-credited", "100"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), follows(14, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: not settled (follows-from-steps) [followsFlagged]", "not settled"],
    },
    {
      name: "still settled on the approver's word: the other side of the witnessed reciprocal pair, the welcome points 100 seen after paying recorded as the blanket quote's own condition with the words 'An order'",
      criteria: SHOP,
      binding: journey(SHOP, { ...BLANKET, id: "blanket-witnessing-welcome-points", before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"], ["welcome-points-credited", "100"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), quoted(14, SHOP_BLANKET, "An order")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "refused: the mirror element, the balance of 100 seen after paying recorded as following from the paying",
      criteria: SHOP,
      binding: mirror,
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), follows(14, [12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: not settled (follows-from-steps) [followsFlagged]", "not settled"],
    },
    {
      name: "still settled on the approver's word: the mirror element, the balance of 100 seen after paying recorded as the quote's own condition, 'A first paid order'",
      criteria: SHOP,
      binding: mirror,
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0"), quoted(14, SHOP_WELCOME, "A first paid order")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 14: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "refused: another statement's answer seen after the setup actions, recorded as following from the sign-in and the adding",
      criteria: SHOP,
      binding: welcomeAfterSetup,
      recorded: [setupState(7, "0"), setupState(8, "0"), follows(9, [4, 6]), follows(14, [6, 12]), follows(15, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (follows-from-steps) [followsFlagged]", "step 13: witnessed", "step 14: recorded (follows-from-steps)", "step 15: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "still settled on the approver's word: another statement's answer seen after the setup actions, recorded as the blanket quote's own condition, 'An order of the Wool Throw Blanket alone'",
      criteria: SHOP,
      binding: welcomeAfterSetup,
      recorded: [setupState(7, "0"), setupState(8, "0"), quoted(9, SHOP_BLANKET, "An order of the Wool Throw Blanket alone"), follows(14, [6, 12]), follows(15, [6, 12])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (own-quote-condition)", "step 13: witnessed", "step 14: recorded (follows-from-steps)", "step 15: recorded (follows-from-steps)", "settled"],
    },
    {
      name: "still settled on the approver's word: dogfooding statement 1, whose condition is statement 2's answer, seen before any write (no step fixes it), recorded as the quote's own condition with the word 'The'",
      criteria: DOGFOOD,
      binding: dogfood(D1, "2", RESULTS, "count-verified", "count-not-verified", "1", "dogfood-statement-1"),
      recorded: [quoted(1, D1, "The")],
      expected: ["step 1: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "still settled on the approver's word: dogfooding statement 8, whose condition 6 no line states (nothing flags it), recorded as the quote's own condition with the word 'The'",
      criteria: DOGFOOD,
      binding: dogfood(D8, "8", "/overview", "total-verified", "total-not-verified", "6", "dogfood-statement-8"),
      recorded: [quoted(1, D8, "The")],
      expected: ["step 1: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "a flagged starting value seen after the setup actions: neither approved-setup-state nor follows-from-steps settles it",
      criteria: headedZero,
      binding: journey(headedZero, WELCOME),
      recorded: [follows(7, [4, 6]), setupState(8, "0")],
      expected: ["step 7: not settled (follows-from-steps) [followsFlagged]", "step 8: not settled (approved-setup-state) [flagged]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    // The other bases a person records, held to their rules.
    {
      name: "follows-from-steps names steps before the value, none a sight, at least one a write",
      criteria: SHOP,
      binding: blanket,
      recorded: [...starts, follows(13, [7, 11, 14]), follows(14, [5, 9, 10])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "step 13: not settled (follows-from-steps) [namesSee, notBefore]", "step 14: not settled (follows-from-steps) [noWrite]", "not settled"],
    },
    {
      name: "follows-from-steps names steps of the check: a step beyond its last is none, though an act of it is named beside it",
      criteria: SHOP,
      binding: blanket,
      recorded: [...starts, follows(13, [6, 11, 99]), follows(14, [6, 11])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "step 13: not settled (follows-from-steps) [notOfCheck]", "step 14: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "own-quote-condition names words of the quote at their place, not the value it expects",
      criteria: SHOP,
      binding: blanket,
      recorded: [...starts, { step: 13, basis: "own-quote-condition", words: { start: 0, end: 8, text: "An Order" } }, quoted(14, SHOP_BLANKET, "earns 129")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "step 13: not settled (own-quote-condition) [wordsNotInQuote]", "step 14: not settled (own-quote-condition) [wordsAnswer]", "not settled"],
    },
    {
      name: "follows-from-steps naming an act that declares no write, and no write: a notice dismissed fixes no value",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-a-notice-dismissed", preparation: withNotice }),
      recorded: [follows(8, [5, 6]), setupState(9, "0", [4, 7])],
      expected: ["step 8: not settled (follows-from-steps) [noWrite]", "step 9: recorded (approved-setup-state)", "step 13: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "follows-from-steps: a write named after the value is no write before it (the payment named beside the notice dismissed)",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-a-notice-dismissed", preparation: withNotice }),
      recorded: [follows(8, [6, 12]), setupState(9, "0", [4, 7])],
      expected: ["step 8: not settled (follows-from-steps) [notBefore, noWrite]", "step 9: recorded (approved-setup-state)", "step 13: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition: whole words up to the word before the value, or from the word after it, do not take it in",
      criteria: SHOP,
      binding: welcome,
      recorded: [quoted(7, SHOP_WELCOME, "A first paid order earns a welcome bonus of"), quoted(8, SHOP_WELCOME, "points")],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: recorded (own-quote-condition)", "step 12: witnessed", "settled"],
    },
    {
      name: "own-quote-condition: words that end with a space up to the value, or start with one after it, are not whole words",
      criteria: SHOP,
      binding: welcome,
      recorded: [quoted(7, SHOP_WELCOME, "A first paid order earns a welcome bonus of "), quoted(8, SHOP_WELCOME, " points.")],
      expected: ["step 7: not settled (own-quote-condition) [wordsNotWhole]", "step 8: not settled (own-quote-condition) [wordsNotWhole]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition: words that begin or end inside a word are not whole words",
      criteria: SHOP,
      binding: welcome,
      recorded: [quoted(7, SHOP_WELCOME, "irst paid order"), quoted(8, SHOP_WELCOME, "A first pai")],
      expected: ["step 7: not settled (own-quote-condition) [wordsNotWhole]", "step 8: not settled (own-quote-condition) [wordsNotWhole]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition: words that end with the quote's full stop are not whole words, though nothing follows it",
      criteria: `${VALUE_FIRST}\n`,
      binding: journey(`${VALUE_FIRST}\n`, { ...WELCOME, id: "welcome-value-first", statement: VALUE_FIRST }),
      recorded: [quoted(7, VALUE_FIRST, "a first paid order."), setupState(8, "0")],
      expected: ["step 7: not settled (own-quote-condition) [wordsNotWhole]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition: words that begin with a sign are not whole words, though a space comes before it (the $ of $24.99)",
      criteria: `${PRICED}\n`,
      binding: journey(`${PRICED}\n`, { ...WELCOME, id: "welcome-with-own-price-after-setup", statement: PRICED, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["cart-total", "2499", "currency-hundredths"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), quoted(9, PRICED, "$24.99 earns a welcome bonus of")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (own-quote-condition) [wordsNotWhole]", "step 13: witnessed", "not settled"],
    },
    {
      name: "own-quote-condition: a letter and its combining mark are one word, and words that stop between them are not whole",
      criteria: `${MARKED}\n`,
      binding: journey(`${MARKED}\n`, { ...WELCOME, id: "welcome-at-a-marked-name", statement: MARKED }),
      recorded: [quoted(7, MARKED, "A first paid order at Cafe\u0301"), quoted(8, MARKED, "A first paid order at Cafe")],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: not settled (own-quote-condition) [wordsNotWhole]", "step 12: witnessed", "not settled"],
    },
    {
      name: "own-quote-condition: a letter outside the basic plane is one character, and a word of it ends or begins with it whole",
      criteria: `${ASTRAL}\n`,
      binding: journey(`${ASTRAL}\n`, { ...WELCOME, id: "welcome-from-an-astral-name", statement: ASTRAL }),
      recorded: [quoted(7, ASTRAL, "A first paid order from \u{20BB7}"), quoted(8, ASTRAL, "\u{20BB7} earns")],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: recorded (own-quote-condition)", "step 12: witnessed", "settled"],
    },
    {
      name: "own-quote-condition: words that end or begin between the two halves of one character are not whole words",
      criteria: `${ASTRAL}\n`,
      binding: journey(`${ASTRAL}\n`, { ...WELCOME, id: "welcome-from-an-astral-name", statement: ASTRAL }),
      recorded: [
        { step: 7, basis: "own-quote-condition", words: { start: 0, end: ASTRAL.indexOf("\u{20BB7}") + 1, text: ASTRAL.slice(0, ASTRAL.indexOf("\u{20BB7}") + 1) } },
        { step: 8, basis: "own-quote-condition", words: { start: ASTRAL.indexOf("\u{20BB7}") + 1, end: ASTRAL.indexOf(" a welcome"), text: ASTRAL.slice(ASTRAL.indexOf("\u{20BB7}") + 1, ASTRAL.indexOf(" a welcome")) } },
      ],
      expected: ["step 7: not settled (own-quote-condition) [wordsNotWhole]", "step 8: not settled (own-quote-condition) [wordsNotWhole]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition: a figure of the quote alone states no condition, though it is a whole word apart from the value expected (the quote's own $24.99 for 2499 hundredths in the cart)",
      criteria: `${PRICED}\n`,
      binding: journey(`${PRICED}\n`, { ...WELCOME, id: "welcome-with-own-price-after-setup", statement: PRICED, before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["cart-total", "2499", "currency-hundredths"]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), quoted(9, PRICED, "24.99")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: not settled (own-quote-condition) [wordsBlank]", "step 13: witnessed", "not settled"],
    },
    {
      name: "own-quote-condition: words given past the end of the quote, and no words at all, are not the quote at the place given",
      criteria: SHOP,
      binding: welcome,
      recorded: [
        { step: 7, basis: "own-quote-condition", words: { start: SHOP_WELCOME.indexOf(" points."), end: SHOP_WELCOME.length + 3, text: " points." } },
        { step: 8, basis: "own-quote-condition", words: { start: 3, end: 3, text: "" } },
      ],
      expected: ["step 7: not settled (own-quote-condition) [wordsNotInQuote]", "step 8: not settled (own-quote-condition) [wordsNotInQuote]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "own-quote-condition of a quote whose value stands first: its words after the value",
      criteria: `${VALUE_FIRST}\n`,
      binding: journey(`${VALUE_FIRST}\n`, { ...WELCOME, id: "welcome-value-first", statement: VALUE_FIRST }),
      recorded: [quoted(7, VALUE_FIRST, "a first paid order"), setupState(8, "0")],
      expected: ["step 7: recorded (own-quote-condition)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "settled"],
    },
    {
      name: "a check carried out after a journey (a read): its sight is the journey's result, so approved setup state does not settle it, and the quote's own condition does",
      criteria: SHOP,
      binding: read,
      recorded: [setupState(2, "1", [1])],
      expected: ["step 2: not settled (approved-setup-state) [notAfterSetup, notAWrite]", "not settled"],
    },
    {
      name: "a check carried out after a journey (a read), with the quote's own condition recorded",
      criteria: SHOP,
      binding: read,
      recorded: [quoted(2, SHOP_BLANKET, "An order of the Wool Throw Blanket alone")],
      expected: ["step 2: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "the criteria text is not the revision the check is for: another text at the same places, where the figure that flags the welcome points is gone, is not worked from",
      criteria: shopOtherRevision,
      binding: welcomeAfterSetup,
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "100"), follows(14, [6, 12]), follows(15, [6, 12])],
      expected: ["problem: otherText", "not settled"],
    },
    {
      name: "as many bases as may be read (100): each is read, here every one for one step",
      criteria: SHOP,
      binding: welcome,
      recorded: Array.from({ length: 100 }, () => setupState(7, "0")),
      expected: ["step 7: not settled [twice]", "step 8: not settled [missing]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "more bases than may be read (101): none of them is read",
      criteria: SHOP,
      binding: welcome,
      recorded: [...starts, ...Array.from({ length: 99 }, () => setupState(7, "0"))],
      expected: ["step 7: not settled [missing]", "step 8: not settled [missing]", "step 12: not settled [witnessUnsettled]", "problem: tooMany", "not settled"],
    },
    {
      name: "as many step numbers named as may be read (100): the list is read, and each number held to the rule",
      criteria: SHOP,
      binding: blanket,
      recorded: [setupState(7, "0", Array.from({ length: 100 }, (_, at) => at + 1)), setupState(8, "0"), follows(13, Array.from({ length: 100 }, (_, at) => at + 1)), follows(14, [6, 11])],
      expected: ["step 7: not settled (approved-setup-state) [notAWrite, notBeforeFirstSee, notOfCheck]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "step 13: not settled (follows-from-steps) [namesSee, notBefore, notOfCheck]", "step 14: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "more step numbers named than may be read (101): the list is not read",
      criteria: SHOP,
      binding: blanket,
      recorded: [setupState(7, "0", Array.from({ length: 101 }, (_, at) => at + 1)), setupState(8, "0"), follows(13, Array.from({ length: 101 }, (_, at) => at + 1)), follows(14, [6, 11])],
      expected: ["step 7: not settled (approved-setup-state) [stepsList]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "step 13: not settled (follows-from-steps) [stepsList]", "step 14: recorded (follows-from-steps)", "not settled"],
    },
    {
      name: "a quote's own second answer, read as a starting condition: own-quote-condition with the quote's words settles it",
      criteria: `${ownAnswer}\n`,
      binding: ownAnswerBinding,
      recorded: [quoted(1, ownAnswer, "1 unverified")],
      expected: ["step 1: recorded (own-quote-condition)", "settled"],
    },
    {
      name: "a quote's own second answer: approved-setup-state does not settle it (no setup actions, flagged, and the step named is the sight itself), nor do words that state nothing",
      criteria: `${ownAnswer}\n`,
      binding: ownAnswerBinding,
      recorded: [setupState(1, "1", [1])],
      expected: ["step 1: not settled (approved-setup-state) [notAfterSetup, flagged, notAWrite, notBeforeFirstSee]", "not settled"],
    },
    {
      name: "own-quote-condition with words that state nothing: a sign alone is no whole word, and has no letter",
      criteria: `${ownAnswer}\n`,
      binding: ownAnswerBinding,
      recorded: [quoted(1, ownAnswer, ".")],
      expected: ["step 1: not settled (own-quote-condition) [wordsNotWhole, wordsBlank]", "not settled"],
    },
    {
      name: "signed-configuration is on the list, and there is none yet",
      criteria: SHOP,
      binding: welcome,
      recorded: [{ step: 7, basis: "signed-configuration" }, setupState(8, "0")],
      expected: ["step 7: not settled (signed-configuration) [noSignedConfiguration]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "a basis worked out in code, or one not on the list, is not recorded by a person",
      criteria: SHOP,
      binding: welcome,
      recorded: [{ step: 7, basis: "witnessed" }, { step: 8, basis: "line" }],
      expected: ["step 7: not settled [workedInCode]", "step 8: not settled [notOnList]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "a record of another shape: a field the engine does not read, or one missing",
      criteria: SHOP,
      binding: welcome,
      recorded: [{ ...setupState(7, "0"), note: "seen by hand" }, { step: 8, basis: "approved-setup-state", steps: [4, 6] }],
      expected: ["step 7: not settled (approved-setup-state) [shape]", "step 8: not settled (approved-setup-state) [shape]", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "two bases recorded for one step",
      criteria: SHOP,
      binding: welcome,
      recorded: [setupState(7, "0"), quoted(7, SHOP_WELCOME, "A first paid order"), setupState(8, "0")],
      expected: ["step 7: not settled [twice]", "step 8: recorded (approved-setup-state)", "step 12: not settled [witnessUnsettled]", "not settled"],
    },
    {
      name: "nothing is recorded for a step code settles (a synthetic starting state) or for one witnessed from a step that is recorded",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-without-sign-in", withoutSignIn: true }),
      recorded: [setupState(2, "0", [6]), follows(7, [6])],
      expected: ["step 2: code (approved-setup-state) [settledInCode]", "step 3: code", "step 7: code (follows-from-steps) [settledInCode]", "not settled"],
    },
    {
      name: "nothing is recorded for a step witnessed from a step that waits for a person: it is settled once that step is",
      criteria: SHOP,
      binding: welcome,
      recorded: [...starts, follows(12, [9, 11])],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed (follows-from-steps) [waits]", "not settled"],
    },
    {
      name: "a basis for a step that is no sight, and records that are none, belong to no step",
      criteria: SHOP,
      binding: welcome,
      recorded: [follows(4, [1]), { step: 0, basis: "approved-setup-state", steps: [4], value: "0" }, "approved-setup-state", ...starts],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 12: witnessed", "problem: notASee", "problem: notARecord", "problem: notARecord", "not settled"],
    },
    {
      name: "a chain of witnesses from approved setup state: each link is witnessed once the setup state is recorded, and a value worked from figures needs a basis of its own",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-paid-twice", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["points-balance", "0"]], after: [["paid-orders-count", "1"]], then: [[["paid-orders-count", "2"], ["points-balance", "229"]]] }),
      recorded: [setupState(7, "0"), setupState(8, "0"), setupState(9, "0")],
      expected: ["step 7: recorded (approved-setup-state)", "step 8: recorded (approved-setup-state)", "step 9: recorded (approved-setup-state)", "step 13: witnessed", "step 17: witnessed", "step 18: not settled [missing]", "not settled"],
    },
    {
      name: "a check with no precondition: nothing to record and nothing to settle",
      criteria: DOGFOOD,
      binding: noPrecondition,
      recorded: [],
      expected: ["settled"],
    },
    {
      name: "a check with no precondition: a basis recorded for it is a problem",
      criteria: DOGFOOD,
      binding: noPrecondition,
      recorded: [follows(1, [1])],
      expected: ["problem: notASee", "not settled"],
    },
  ];
}

/** The vectors of what a person records, as they are written to the file: each case with the engine's whole answer. */
export function recordedVectorsText(): string {
  const vectors = recordedCases().map(({ name, criteria, binding, recorded }) => ({ name, criteria, binding, recorded, settled: preconditionsSettled(binding, criteria, recorded) }));
  return `${JSON.stringify({ design: "docs/design/PRECONDITION-SUPPORT.md", vectors }, null, 2)}\n`;
}
