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
import { AFFIRMED, BindingV2, NOTHING_ELSE_GOVERNS } from "../../src/remote/binding-v2.ts";
import { preconditionBases, type PreconditionOfStep } from "../../src/remote/check-rules.ts";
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
type Journey = { id: string; statement: string; expected: string; observed: string; observedUnit?: Unit; before: Sight[]; after: Sight[]; then?: Sight[][]; setup?: unknown; withoutSignIn?: boolean };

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
    steps: [...(one.withoutSignIn ? [{ kind: "open", path: PUBLIC_PAGE }] : PREPARATION), ...sights(one.before), ...payment, ...sights(one.after), ...(one.then ?? []).flatMap((list) => [...payment, ...sights(list)])],
    observation: reading(one.observed, one.observedUnit, page),
  });
}

const WELCOME: Journey = { id: "shop-welcome-bonus-first-paid-order", statement: SHOP_WELCOME, expected: "100", observed: "welcome-points-credited", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"]] };
const BLANKET: Journey = {
  id: "shop-blanket-purchase-award", statement: SHOP_BLANKET, expected: "129", observed: "purchase-points-credited",
  before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"]],
  after: [["paid-orders-count", "1"], ["latest-order-line-count", "1"], ["latest-order-quantity-wool-throw-blanket", "1"]],
};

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
  const headed = (heading: string) => `${heading}\n\n${SHOP_WELCOME}\n`;
  const reciprocal: Journey = { ...WELCOME, id: "welcome-witnessing-purchase-points", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["purchase-points-credited", "0"]], after: [["paid-orders-count", "1"], ["purchase-points-credited", "129"]] };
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
