// The synthetic shop, checked on the protected path: an isolated browser whose only way out is the engine's own
// proxy, every request let go one by one. A demonstration run by hand. NOT A RUN OF THE PRODUCT: it writes no
// result anywhere, and nothing it prints is a trusted verdict (trusted verdicts are disabled). See README.md.
//
//   BASE=http://127.0.0.1:3900 npx tsx eval/demonstrations/shop-protected/run.mts
import { BindingV2, interpretationOf, questionsOf } from "../../../packages/agent/src/remote/binding-v2.ts";
import { carryOutProtectedCheck } from "../../../packages/agent/src/remote/protected-check.ts";
import { sha256Hex } from "../../../packages/agent/src/remote/request.ts";

const base = process.env.BASE ?? "http://127.0.0.1:3900";
const role = (role: string, name: string) => ({ by: "role" as const, role, name });
const shown = (value: string) => ({ by: "testid" as const, value });
const see = (reading: unknown, value: string) => ({ kind: "see", reading, expected: { from: "literal", value } });

// The journey, as a person would make it: sign in with the account the shop's own test fixture made, put one
// Canvas Tote Bag ($24.99) in the cart, change its quantity to two.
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
const pay = [
  { kind: "open", path: "/checkout" },
  { kind: "fill", path: "/checkout", locator: role("textbox", "Card number"), value: { from: "literal", text: "4242424242424242" } },
  { kind: "act", path: "/checkout", locator: role("button", "Pay now"), expects: { write: "one", method: "POST", path: "/checkout" } },
];
const subtotal = { path: "/cart", locator: shown("cart-subtotal"), valueKind: "amount", unit: "currency-units" };
const points = { path: "/cart", locator: shown("potential-points"), valueKind: "number", unit: "plain" };
const balance = { path: "/account", locator: shown("loyalty-balance"), valueKind: "number", unit: "plain" };

type Statement = { id: string; kind: "fixture" | "original"; text: string; value: string; steps: unknown[]; observation: unknown };
const statements: Statement[] = [
  // The demonstration fixture: exact statements written from the shop's requirements (SHOP-101: the cart shows
  // the points that could be earned, and changes to the cart update them; README: a subtotal is price × quantity;
  // the product owner's comment: one point for each whole currency unit).
  { id: "F1", kind: "fixture", text: "With two Canvas Tote Bags in the cart, the cart subtotal is $49.98.", value: "49.98", steps: [...signIn, ...addTote, see(subtotal, "24.99"), see(points, "24"), ...twoTotes, see(points, "49")], observation: subtotal },
  { id: "F2", kind: "fixture", text: "With two Canvas Tote Bags in the cart, the cart shows 49 potential loyalty points.", value: "49", steps: [...signIn, ...addTote, see(points, "24"), see(subtotal, "24.99"), ...twoTotes, see(subtotal, "49.98")], observation: points },
  // The original requirement, as it stands. Not rewritten to fit.
  { id: "O1", kind: "original", text: "After a customer's first paid order of $24.99 the loyalty balance is 124 points.", value: "124", steps: [...signIn, ...addTote, see(balance, "0"), ...pay], observation: balance },
];

const WORDS: Record<string, string> = {
  "binding-refused": "the journey cannot be written as an approved check under the present rules",
  "condition-not-met": "something the journey relies on was not as approved before the final reading",
  "request-not-accounted": "something was sent that the engine had not let go",
  "browser-not-had": "the isolated browser could not be started on this machine",
  "read-given-up": "every reading showed another value than the approved one, but the page had given up some of its own loading, so this is not reported as a failure",
};
const verified = { fixture: 0, original: 0 };
const lines: string[] = [];
for (const statement of statements) {
  const at = statement.text.lastIndexOf(statement.value);
  // A binding of the second format, made as an approver's would be: a time for a page to show its value, nothing
  // marked as governing the statement besides itself, the questions the engine asks of its wording confirmed, and
  // the hash of the text the engine renders for it. Where the engine refuses the wording or can render no text,
  // the binding is handed over as it is, and the engine says so itself.
  const draft = BindingV2.parse({
    formatVersion: 2, id: `shop-demonstration-${statement.id.toLowerCase()}`, snapshotId: "shop-demonstration-fixture-1", snapshotSha256: sha256Hex(statement.text),
    quote: { start: 0, end: statement.text.length }, locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 },
    setup: { kind: "fixture", method: "POST", path: "/api/test/customers", body: '{"key":"{{key}}"}' },
    steps: statement.steps, observation: statement.observation, expected: { start: at, end: at + statement.value.length, value: statement.value },
    comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [], safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64),
  });
  const asked = questionsOf(draft, statement.text);
  // This script stands in for nobody: a question the engine would put to an approver is not answered here.
  if (asked.ok && asked.questions.length > 0) throw new Error(`the wording of "${statement.id}" raises questions only an approver can answer`);
  const confirmed = asked.ok ? BindingV2.parse({ ...draft, confirmations: asked.questions }) : draft;
  const rendered = interpretationOf(confirmed, statement.text);
  const binding = rendered.ok ? BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 }) : confirmed;
  const record = await carryOutProtectedCheck({ baseUrl: base, runId: `shop-demonstration-${statement.id}-${Date.now()}`, binding, criteria: statement.text });
  if (record.outcome === "verified") verified[statement.kind] += 1;
  const read = record.finalReadings.map((reading) => reading.value ?? `not read (${reading.problem ?? "no reason given"})`);
  const why = record.outcome === "unverified" ? ` (${WORDS[record.reason ?? ""] ?? record.reason}${record.refused ? `: ${record.refused.join("; ")}` : ""})` : "";
  lines.push(
    `${statement.id} [${statement.kind}] ${statement.text}`,
    `   ${record.outcome.toUpperCase()}${why}`,
    `   approved value ${record.expected ?? statement.value}; read ${read.length > 0 ? read.join(", ") : "nothing"}; steps done ${record.stepsDone}; writes ${record.writesCounted}; requests seen ${record.requestsSeen}; reads the pages gave up themselves ${record.readsGivenUp}` +
      (record.network ? `; let go and forwarded ${record.network.forwarded}; refused as unaccounted ${record.network["refused-unmarked"] + record.network["refused-origin"] + record.network["refused-reused"] + record.network["refused-upgrade"] + record.network["refused-malformed"]}; the browser's own, refused ${record.network["refused-browser-own"]}` : ""),
  );
}
const fixtures = statements.filter((statement) => statement.kind === "fixture").length;
console.log([`Shop demonstration on the protected path, against ${base}`, "", ...lines, "", `Fixture: ${verified.fixture} of ${fixtures} statements verified. Original criteria: ${verified.original} of ${statements.length - fixtures} verified.`, "Trusted verdicts are disabled: nothing above is a trusted result."].join("\n"));
