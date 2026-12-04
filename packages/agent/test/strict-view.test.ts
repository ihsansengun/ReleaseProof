// The stricter filter of pages read signed in (the owner's decision D1, 4 December 2026): what a model is shown of
// them, and that a model's proposal can name nothing else.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { modelInputOf } from "../src/draft/model-proposer.ts";
import { afterJourneyNote, draftChecks, type DraftInput, type DraftSet, type Proposer } from "../src/draft/propose.ts";
import { criteriaWords, criteriaWordsIn, SHOWN_ROLES, shownLocator, TEST_ID_WORD, testIdWords, wordsOf } from "../src/draft/strict-view.ts";
import { pageText } from "../src/remote/inventory.ts";
import { assembled, type InventoryElement, type InventoryLocator, type InventoryPage } from "../src/remote/inventory.ts";
const shownText = (text: unknown, words: ReadonlySet<string>) => criteriaWordsIn(pageText(text, 1_000), words);
import { sha256Hex } from "../src/remote/request.ts";

const WELCOME = "A first paid order earns a welcome bonus of 100 points.";
const BLANKET = "An order of the Wool Throw Blanket alone earns 129 points.";
const SHOP = `${WELCOME}\n\n${BLANKET}\n`;
const WORDS = criteriaWords(SHOP);
// The synthetic shop's own test-id words: the shop's file, given to drafting as --test-id-words gives it.
const ROOT = path.join(import.meta.dirname, "..", "..", "..");
const SHOP_WORDS_FILE = path.join(ROOT, "apps", "shop", "test-id-words.json");
const SHOP_ID_LIST = (JSON.parse(readFileSync(SHOP_WORDS_FILE, "utf8")) as { words: string[] }).words;
const SHOP_ID_WORDS: ReadonlySet<string> = new Set(SHOP_ID_LIST);
const testid = (value: string): InventoryLocator => ({ by: "testid", value });
const role = (name: string, as = "button"): InventoryLocator => ({ by: "role", role: as, name });
const el = (locator: InventoryLocator, kind: InventoryElement["kind"], nearbyText: string, secretField = false): InventoryElement => ({ locator, kind, nearbyText, secretField });
const page = (elements: InventoryElement[], at: string, title: string): InventoryPage => ({ path: at, title, elements, truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false, skippedJourneyValue: 0 });
const JOURNEY = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };

// Pages as a signed-in synthetic customer could see them: a display name, an email, an order number, a control
// named in words the criteria text does not use.
const PAGES = [
  page(
    [
      el(testid("purchase-points-credited"), "number", "Points credited for Ed Ng's order"),
      el(testid("account-email"), "text", "Signed in as ed.ng@example.test"),
      el(role("Pay now"), "button", "Pay now"),
      el(role("Wool Throw Blanket", "link"), "link", "Wool Throw Blanket in your order"),
      el(testid("password"), "field", "Password", true),
      el(role("Welcome bonus", "img"), "text", "Welcome bonus"),
    ],
    "/account",
    "Ed Ng — your account and points",
  ),
  page([el(testid("checkoutPay"), "button", "Complete my order"), el(role("Proceed to checkout"), "button", "Proceed to checkout")], "/checkout", "Checkout"),
];
const signedIn = assembled("http://localhost:3101", PAGES, undefined, JOURNEY);
const signedOut = assembled("http://localhost:3101", PAGES);
const inputOf = (inventory: DraftInput["inventory"]): DraftInput => ({ criteria: { revisionId: "revision-1", sha256: sha256Hex(SHOP), text: SHOP }, inventory, fixtures: [], maxProposals: 10, testIdWords: [...SHOP_ID_LIST] });

test("the words of the criteria text are the only words shown, compared in one form and lower-cased", () => {
  assert.deepEqual([...WORDS].sort(), ["a", "alone", "an", "blanket", "bonus", "earns", "first", "of", "order", "paid", "points", "the", "throw", "welcome", "wool"]);
  assert.deepEqual(wordsOf("ＷＥＬＣＯＭＥ Bonus’s 3x"), ["welcome", "bonus", "s", "x"]);
  assert.equal(shownText("Points credited for Ed Ng's order: 340", WORDS), "points order");
  assert.equal(shownText("Signed in as ed.ng@example.test", WORDS), "");
  assert.equal(shownText(undefined, WORDS), "");
});

test("a test id is shown only in its validated shape; a role only from the list, and named only with words of the criteria text", () => {
  for (const value of ["purchase-points-credited", "points_total", "a", "points-wool-throw-blanket", "latest-order-quantity-wool-throw-blanket", "latestOrderLineCount"]) assert.ok(shownLocator(testid(value), WORDS, SHOP_ID_WORDS), value);
  // Words of an interface that are not the shop's own test-id words are withheld too: the list is the shop's, no more.
  for (const value of ["checkoutPay", "account-email", "order-row", "gift-code", "price", "user-name", "save-page-link"]) assert.ok(!shownLocator(testid(value), WORDS, SHOP_ID_WORDS), value);
  // Every word of a test id must be one of the criteria text's or of the fixed list: never a name, an email, an address or a token.
  assert.deepEqual(testIdWords("latestOrder-line_count"), ["latest", "order", "line", "count"]);
  for (const value of ["customer-jane-doe", "edNgExampleTest", "addr-london-baker-street", "abcdefghijklmnopqrstuvwxyzabcdef", "xKqPzWvRtYuMnBvCxZq", "order-ed"]) assert.ok(!shownLocator(testid(value), WORDS, SHOP_ID_WORDS), value);
  // The test ids of the synthetic shop are shown (one built from a product's name, where the criteria text names it).
  for (const value of ["cart-subtotal", "latest-order-line-count", "latest-order-purchase-points", "latest-order-welcome-points", "loyalty-balance", "order-total", "paid-orders-count", "potential-points", "purchase-points-credited", "welcome-bonus", "welcome-points-credited"]) assert.ok(shownLocator(testid(value), WORDS, SHOP_ID_WORDS), value);
  assert.ok(!shownLocator(testid("points-canvas-tote-bag"), WORDS, SHOP_ID_WORDS));
  // Without the application's list, a test id is shown only if it is made of words of the criteria text.
  for (const value of ["purchase-points-credited", "loyalty-balance", "cart-subtotal"]) assert.ok(!shownLocator(testid(value), WORDS), value);
  for (const value of ["points-wool-throw-blanket", "welcome-bonus"]) assert.ok(shownLocator(testid(value), WORDS), value);
  for (const value of ["row-2041", "a--b", "-a", "a-", "a.b", "a b", "a-b-c-d-e-f-g-h-i", "é-points", "x".repeat(33), `${"abcdefghij-".repeat(6)}abcd`]) assert.ok(!shownLocator(testid(value), WORDS, SHOP_ID_WORDS), value);
  for (const [name, as] of [["Welcome bonus", "heading"], ["Wool Throw Blanket", "link"], ["Points", "button"], ["Order", "cell"]]) assert.ok(shownLocator(role(name!, as), WORDS), `${as} ${name}`);
  for (const [name, as] of [["Pay now", "button"], ["Proceed to checkout", "button"], ["Welcome bonus", "img"], ["Welcome bonus", "generic"], ["Points & bonus", "button"], ["Points  bonus", "button"], ["Ed Ng", "link"]]) assert.ok(!shownLocator(role(name!, as), WORDS), `${as} ${name}`);
  // A name is shown only as written in one form: nothing rides on how it is spelt. (Mixed case is still a spelling the page gave.)
  for (const name of ["\u{1D416}\u{1D428}\u{1D428}\u{1D425} Throw", "\uFF37\uFF4F\uFF4F\uFF4C Throw", "Wo\u043El Throw", "Woo\u0301l Throw", "Wool\u200B Throw"]) assert.ok(!shownLocator(role(name, "link"), WORDS), name);
  assert.ok(SHOWN_ROLES.includes("button") && !SHOWN_ROLES.includes("img") && !SHOWN_ROLES.includes("generic"));
});

test("the synthetic shop's list of test-id words is the one the owner approved, and exactly the words of the shop's own test ids, no more and no fewer", () => {
  // Approved by the owner on 4 December 2026, for the controlled synthetic-shop experiment only (docs/MISSION.md).
  // A change to the list fails here until the owner approves it.
  assert.deepEqual(SHOP_ID_LIST, ["balance", "bonus", "cart", "count", "credited", "latest", "line", "loyalty", "order", "orders", "paid", "points", "potential", "purchase", "quantity", "subtotal", "total", "welcome"]);
  for (const word of SHOP_ID_LIST) assert.match(word, TEST_ID_WORD);
  // Every data-testid the shop writes, as a literal or as the literal part of one built from a product's name: in
  // every file of the shop that git keeps, whatever kind of file it is (what a run leaves behind, such as its
  // database, is not the shop's source).
  const files = execFileSync("git", ["ls-files", "-z", "--", "apps/shop"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((name) => name !== "")
    .map((name) => readFileSync(path.join(ROOT, name), "utf8"));
  const ids = files.flatMap((text) => [...text.matchAll(/data-testid=(?:"([^"]+)"|\{`([^`$]+)-\$\{slug\([a-z.]+\)\}`\})/g)].map((found) => found[1] ?? found[2]!));
  assert.ok(ids.length >= 13, ids.join(" "));
  // Each mention of "testid" in the shop, in any case, is one the pattern above reads: a test id written any other
  // way with that word in it (spaces around "=", a spread, another helper) fails this until it is read. (An attribute
  // name built from parts, or escaped, is not seen here; such a test id adds no word to the list, which must be
  // exactly the words read, so at runtime it is withheld.)
  const mentioned = files.reduce((count, text) => count + (text.match(/data-testid|testid/gi) ?? []).length, 0);
  assert.equal(ids.length, mentioned);
  assert.deepEqual([...SHOP_ID_WORDS].sort(), [...new Set(ids.flatMap(testIdWords))].sort());
});

test("of an inventory read signed in, the model is shown test ids, roles named in criteria words, and criteria words only; the rest is neither described nor counted", () => {
  const sent = modelInputOf(inputOf(signedIn))!;
  assert.deepEqual(JSON.parse(sent.text), {
    criteriaLines: [
      { line: 1, text: WELCOME },
      { line: 3, text: BLANKET },
    ],
    strict: true,
    pages: [
      {
        path: "page-1",
        title: "points",
        elements: [
          { locator: role("Wool Throw Blanket", "link"), kind: "link", nearbyText: "wool throw blanket order" },
          { locator: testid("purchase-points-credited"), kind: "number", nearbyText: "points order" },
        ],
      },
      { path: "page-2", title: "", elements: [] },
    ],
  });
  // Nothing of the customer, the session or the page's other words is in it.
  for (const shown of ["Ed", "Ng", "ed.ng", "example", "Signed", "Pay now", "Proceed", "Password", "credited for", "account and", "Complete", "email", "checkoutPay"]) assert.ok(!sent.text.includes(shown), shown);
  assert.ok(!sent.text.includes("localhost") && !sent.text.includes(JOURNEY.runId) && !sent.text.includes(JOURNEY.bindingId));
  // An inventory read signed out is shown as before: not by this filter.
  const before = JSON.parse(modelInputOf(inputOf(signedOut))!.text) as Record<string, unknown>;
  assert.equal(before.strict, undefined);
  assert.match(JSON.stringify(before), /Pay now/);
});

test("a model's proposal can name only what the stricter filter shows of a page read signed in; another proposer is held to the inventory as before", async () => {
  // A proposal for the blanket line whose condition reads a withheld element (its role is not on the list).
  const reading = (locator: InventoryLocator) => ({
    proposals: [{ line: 3, id: "blanket-award", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "/account", locator, value: { from: "quote", number: 1 } }], observation: { path: "/account", locator: testid("purchase-points-credited") }, rationale: "The points credited for the order." }],
    notProposed: [],
  });
  const asked = (kind: Proposer["kind"], answer: unknown, inventory = signedIn) => draftChecks(inputOf(inventory), { kind, label: `a ${kind} stand-in`, paid: false, propose: () => Promise.resolve(answer) } as Proposer) as Promise<DraftSet>;
  const withheld = await asked("model", reading(role("Welcome bonus", "img")));
  assert.deepEqual(withheld.proposals.length, 0);
  assert.match(JSON.stringify(withheld), /names an element that is not in the inventory for its page/);
  // The same element is there to a proposer that is not a model, and to a model of an inventory read signed out.
  const rules = await asked("fixture", reading(role("Welcome bonus", "img")));
  const outside = await asked("model", reading(role("Welcome bonus", "img")), signedOut);
  for (const set of [rules, outside]) assert.doesNotMatch(JSON.stringify(set), /names an element that is not in the inventory for its page/);
});

test("of an inventory read signed in, a model's draft on elements the filter shows is kept, but never as a proposal: it says which journey its pages were read after", async () => {
  const pages = [page([el(testid("welcome-points-credited"), "number", "Welcome bonus points"), el(testid("purchase-points-credited"), "number", "Points for the Wool Throw Blanket")], "/account", "Account")];
  // A check that opens /account in a new browser and reads it: on pages read signed in, it rests on a sign-in it does not do.
  const answer = {
    proposals: [{ line: 3, id: "blanket-award", setup: { kind: "fresh-browser" }, steps: [{ kind: "open", path: "/account" }, { kind: "see", path: "/account", locator: testid("welcome-points-credited"), value: { from: "quote", number: 1 } }], observation: { path: "/account", locator: testid("purchase-points-credited") }, rationale: "The points credited for the blanket." }],
    notProposed: [],
  };
  const drafted = async (inventory: DraftInput["inventory"]) => (await draftChecks(inputOf(inventory), { kind: "model", label: "a model stand-in", paid: false, propose: () => Promise.resolve(answer) } as Proposer)) as DraftSet;
  // Read signed out, the same draft is a proposal, with nothing said of a journey.
  const out = await drafted(assembled("http://localhost:3101", pages));
  assert.equal(out.proposals.length, 1, JSON.stringify(out.rejected));
  assert.ok(!JSON.stringify(out).includes("was read after the journey") && !JSON.stringify(out).includes("were read after the journey"));
  // Read signed in, after an approved check's journey: not a proposal, listed as waiting for a person, and saying so.
  const signed = await drafted(assembled("http://localhost:3101", pages, undefined, JOURNEY));
  assert.equal(signed.proposals.length, 0);
  assert.equal(signed.needsJourneyApproval.length, 1);
  const [waiting] = signed.needsJourneyApproval;
  assert.deepEqual(waiting!.journey, []);
  assert.deepEqual(waiting!.notes, [...out.proposals[0]!.notes, afterJourneyNote(JOURNEY.bindingId)]);
  assert.match(afterJourneyNote(JOURNEY.bindingId), /^The pages it reads were read after the journey of the approved check "first-journey", in that journey's browser, signed in\. It does not do that journey itself/);
  assert.deepEqual(waiting!.bindingIfApproved, out.proposals[0]!.binding);
  assert.deepEqual(signed.inventoryTakenAfterJourney, JOURNEY);
  // The most proposals a set may hold holds of such drafts too: past it, one is not kept, either way.
  const two = { ...answer, proposals: [answer.proposals[0]!, { ...answer.proposals[0]!, id: "blanket-award-again" }] };
  for (const inventory of [assembled("http://localhost:3101", pages), assembled("http://localhost:3101", pages, undefined, JOURNEY)]) {
    const capped = (await draftChecks({ ...inputOf(inventory), maxProposals: 1 }, { kind: "model", label: "a model stand-in", paid: false, propose: () => Promise.resolve(two) } as Proposer)) as DraftSet;
    assert.equal(capped.proposals.length + capped.needsJourneyApproval.length, 1);
    assert.deepEqual(capped.rejected.map((one) => one.id), ["blanket-award-again"]);
  }
});
