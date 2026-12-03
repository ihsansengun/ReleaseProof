// The cases of the precondition vectors (docs/design/PRECONDITION-SUPPORT.md, approved by the owner on 3 December
// 2026, stage 1): for a criteria text and a format-2 binding, what supports each of its preconditions (`see` steps),
// as `preconditionBases` works it out. A control plane that shows an approver another basis than the engine works
// out is held to these (test/vectors/precondition-bases-v1.json, written from them).
//
// Each case says, for each `see` step in order: the bases worked out in code ("fixture-start", or "witnessed" by the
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
const reading = (value: string) => ({ path: "/account", locator: { by: "testid" as const, value }, valueKind: "number" as const, unit: "plain" as const });
const see = (value: string, shown: string) => ({ kind: "see" as const, reading: reading(value), expected: { from: "literal" as const, value: shown } });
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

type Journey = { id: string; statement: string; expected: string; observed: string; before: [string, string][]; after: [string, string][]; setup?: unknown };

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

function journey(criteria: string, one: Journey): BindingV2 {
  return bound(criteria, one.statement, one.expected, {
    id: one.id,
    setup: one.setup ?? FIXTURE,
    steps: [...PREPARATION, ...one.before.map(([testId, value]) => see(testId, value)), ...PAYMENT, ...one.after.map(([testId, value]) => see(testId, value))],
    observation: reading(one.observed),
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
  return `step ${step.step} = ${step.value}: [${worked.join(", ")}] [${flags.join(", ")}] ${outcome}`;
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
  const readOnly = (statement: string, expected: string, path: string, observed: string, seen: string, value: string, id: string) => bound(DOGFOOD, statement, expected, { id, setup: { kind: "fresh-browser" }, steps: [{ kind: "see", reading: at(path, seen), expected: { from: "literal", value } }], observation: at(path, observed) });

  return [
    {
      name: "the welcome bonus journey: the starting state is fixture-start, the paid order is witnessed, and code settles all three",
      criteria: SHOP,
      binding: journey(SHOP, WELCOME),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 12 = 1: [witnessed(write 11, before 7)] [] settled"],
    },
    {
      name: "the blanket journey: the order's line count and quantity are seen only after paying, so a person records follows-from-steps or own-quote-condition",
      criteria: SHOP,
      binding: journey(SHOP, BLANKET),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 12 = 1: [witnessed(write 11, before 7)] [] settled", "step 13 = 1: [] [] person", "step 14 = 1: [] [] person"],
    },
    {
      name: "a witnessed reciprocal pair, one side: the purchase points seen 0 then 129 across the payment are witnessed, and 129 is the figure line 3 states",
      criteria: SHOP,
      binding: journey(SHOP, reciprocal),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 9 = 0: [fixture-start] [] settled", "step 13 = 1: [witnessed(write 12, before 7)] [] settled", "step 14 = 129: [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "a witnessed reciprocal pair, the other side: the welcome points seen 0 then 100 are witnessed, and 100 is the figure line 1 states",
      criteria: SHOP,
      binding: journey(SHOP, { ...BLANKET, id: "blanket-witnessing-welcome-points", before: [["paid-orders-count", "0"], ["purchase-points-credited", "0"], ["welcome-points-credited", "0"]], after: [["paid-orders-count", "1"], ["welcome-points-credited", "100"]] }),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 9 = 0: [fixture-start] [] settled", "step 13 = 1: [witnessed(write 12, before 7)] [] settled", "step 14 = 100: [witnessed(write 12, before 9)] [another-line:1] person"],
    },
    {
      name: "a mirror element: a balance seen 0 then 100 as a precondition of the 100-point check is witnessed and is the check's own expected value",
      criteria: SHOP,
      binding: journey(SHOP, { ...WELCOME, id: "welcome-with-balance-mirror", before: [["paid-orders-count", "0"], ["welcome-points-credited", "0"], ["loyalty-balance", "0"]], after: [["paid-orders-count", "1"], ["loyalty-balance", "100"]] }),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 9 = 0: [fixture-start] [] settled", "step 13 = 1: [witnessed(write 12, before 7)] [] settled", "step 14 = 100: [witnessed(write 12, before 9)] [own-expected] person"],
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
      expected: ["step 1 = 1: [] [another-line:3] person"],
    },
    {
      name: "a read-only check whose precondition no line states (dogfooding statement 8): nothing flags it, nothing settles it, a person records a basis",
      criteria: DOGFOOD,
      binding: readOnly(D8, "8", "/overview", "total-verified", "total-not-verified", "6", "dogfood-statement-8"),
      expected: ["step 1 = 6: [] [] person"],
    },
    {
      name: "a quote's own second answer, in a new browser: flagged as the quote's, a person records own-quote-condition or another basis",
      criteria: ownAnswerText,
      binding: ownAnswerBinding({ kind: "fresh-browser" }),
      expected: ["step 1 = 1: [] [own-quote] person"],
    },
    {
      name: "a quote's own second answer after a fixture: fixture-start is worked out, and does not settle a flagged value by itself",
      criteria: ownAnswerText,
      binding: ownAnswerBinding(FIXTURE),
      expected: ["step 1 = 1: [fixture-start] [own-quote] person"],
    },
    {
      name: "figures in a heading, a version label and a date that equal no precondition: nothing flagged, the journey is settled as before",
      criteria: headed("# Release notes, version 2.4, 3 December 2026"),
      binding: journey(headed("# Release notes, version 2.4, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 12 = 1: [witnessed(write 11, before 7)] [] settled"],
    },
    {
      name: "a heading's figure that happens to equal a precondition: flagged only, never a refusal; a person records a basis for that step alone",
      criteria: headed("# Release 1, version 2.1, 3 December 2026"),
      binding: journey(headed("# Release 1, version 2.1, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 12 = 1: [witnessed(write 11, before 7)] [another-line:1] person"],
    },
    {
      name: "another statement's figure written in words is flagged as its digits are",
      criteria: shopWithWords,
      binding: journey(shopWithWords, reciprocal),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 9 = 0: [fixture-start] [] settled", "step 13 = 1: [witnessed(write 12, before 7)] [] settled", "step 14 = 129: [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "another statement's figure written in Arabic-Indic digits is flagged as its digits are",
      criteria: shopWithArabicIndic,
      binding: journey(shopWithArabicIndic, reciprocal),
      expected: ["step 7 = 0: [fixture-start] [] settled", "step 8 = 0: [fixture-start] [] settled", "step 9 = 0: [fixture-start] [] settled", "step 13 = 1: [witnessed(write 12, before 7)] [] settled", "step 14 = 129: [witnessed(write 12, before 9)] [another-line:3] person"],
    },
    {
      name: "a witness whose value before is flagged waits for that step's recorded basis",
      criteria: headed("# Release 0, 3 December 2026"),
      binding: journey(headed("# Release 0, 3 December 2026"), WELCOME),
      expected: ["step 7 = 0: [fixture-start] [another-line:1] person", "step 8 = 0: [fixture-start] [another-line:1] person", "step 12 = 1: [witnessed(write 11, before 7)] [] waits-on:7"],
    },
  ];
}

/** The vectors as they are written to the file: each case with the engine's whole answer, words and all. */
export function preconditionVectorsText(): string {
  const vectors = preconditionCases().map(({ name, criteria, binding }) => ({ name, criteria, binding, bases: preconditionBases(binding, criteria) }));
  return `${JSON.stringify({ design: "docs/design/PRECONDITION-SUPPORT.md", vectors }, null, 2)}\n`;
}
