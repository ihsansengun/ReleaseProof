// The model proposer: what it would send, how it would ask, what it may spend, and that nothing asks it yet.
// No model is called: the API is a stand-in on this machine. All data is synthetic (the synthetic shop's two
// approved statements and an inventory written by hand in the inventory's own shape).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Budget, BudgetExceeded, DEFAULT_PRICES } from "../src/budget.ts";
import { ApiAsker, askBody, firstAskOf, MODEL_PROPOSER_INSTRUCTIONS, MODEL_PROPOSER_MAX_OUTPUT_TOKENS, MODEL_PROPOSER_REPAIR_INSTRUCTIONS, MODEL_PROPOSER_STRICT_INSTRUCTIONS, MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS, ModelProposer, modelInputOf, NOT_A_PAGE_KEY, NOT_KEPT_STANDS_FOR, repairAskOf, withPaths, type ApprovedAsks, type Asker } from "../src/draft/model-proposer.ts";
import { CONDITION_VALUES_THAT_STAND, draftChecks, FixtureProposer, JOURNEY_NOT_APPROVED, PROPOSER_REPLY_SHAPE, PROPOSERS_OWN_VALUE, type DraftInput, type DraftSet } from "../src/draft/propose.ts";
import { assembled, INVENTORY_LIMITS, type InventoryElement, type InventoryPage } from "../src/remote/inventory.ts";
import { requestFingerprint } from "../src/draft/paid-request/rules.mjs";
import { sha256Hex } from "../src/remote/request.ts";
import { sendingTo } from "./paid-sending.ts";
import { pairOf } from "./read-after-journey-pair.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- the synthetic shop ------------------------------------------------------------

const WELCOME = "A first paid order earns a welcome bonus of 100 points.";
const BLANKET = "An order of the Wool Throw Blanket alone earns 129 points.";
const SHOP = `${WELCOME}\n\n${BLANKET}\n`;
const el = (value: string, kind: InventoryElement["kind"], nearbyText: string, secretField = false): InventoryElement => ({ locator: { by: "testid", value }, kind, nearbyText, secretField });
const page = (elements: InventoryElement[], at = "/rewards", title = "Rewards"): InventoryPage => ({ path: at, title, elements, truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false });
// Words as a page could hold them, with numbers in them that the input must not carry, and a path with an order's
// number in it: the input is masked again, and names each page by a key.
const inventory = assembled("http://localhost:3101", [
  page([el("welcome-bonus", "number", "Welcome bonus on a first paid order: points"), el("points-wool-throw-blanket", "number", "Wool Throw Blanket $129.95 Points for this item alone"), el("points-canvas-tote-bag", "number", "Canvas Tote Bag $24.00 Points for this item alone"), el("promo-code", "field", "Promotion code", true), el("row-2041", "number", "Order 2041")]),
  page([el("order-total", "amount", "Total $154.00")], "/orders/1042", "Order 1042 for synthetic customer"),
]);
const input: DraftInput = { criteria: { revisionId: "revision-1", sha256: sha256Hex(SHOP), text: SHOP }, inventory, fixtures: [], maxProposals: 10 };
/** What an approval of asking this model about this input binds the model to be sent. */
const approvedFor = (model: string, of: DraftInput = input): ApprovedAsks => ({ modelInputSha256: firstAskOf(model, of)!.sha256, modelRepairTemplateSha256: repairAskOf(model, of, NOT_KEPT_STANDS_FOR)!.sha256 });

/** A reply a model could give: the shape of PROPOSER_REPLY_SHAPE, pages named by their keys, each condition's value taken from the other line. */
const reply = {
  proposals: [
    { line: 1, id: "welcome-bonus", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "page-1", locator: { by: "testid", value: "points-wool-throw-blanket" }, value: { from: "line", line: 3, number: 1 } }], observation: { path: "page-1", locator: { by: "testid", value: "welcome-bonus" } }, rationale: "The element beside the words welcome bonus on a first paid order." },
    { line: 3, id: "blanket-purchase-award", setup: { kind: "fresh-browser" }, steps: [{ kind: "see", path: "page-1", locator: { by: "testid", value: "welcome-bonus" }, value: { from: "line", line: 1, number: 1 } }], observation: { path: "page-1", locator: { by: "testid", value: "points-wool-throw-blanket" } }, rationale: "The points for the Wool Throw Blanket alone, in its row." },
  ],
  notProposed: [],
};

// ---- what is sent -------------------------------------------------------------------

test("a model would be given the criteria lines and the inventory masked again: no secret field, no digit a page shows, no path", () => {
  const sent = modelInputOf(input)!;
  const shown = JSON.parse(sent.text) as { criteriaLines: { line: number; text: string }[]; pages: { path: string; title: string; elements: { locator: { value: string }; nearbyText: string }[] }[] };
  assert.deepEqual(shown.criteriaLines, [
    { line: 1, text: WELCOME },
    { line: 3, text: BLANKET },
  ]);
  assert.deepEqual(shown.pages.map((one) => one.path), ["page-1", "page-2"]);
  assert.deepEqual([...sent.paths], [["page-1", "/rewards"], ["page-2", "/orders/1042"]]);
  // The secret field, and the locator with a number in it, are left out.
  assert.deepEqual(shown.pages[0]!.elements.map((one) => one.locator.value).sort(), ["points-canvas-tote-bag", "points-wool-throw-blanket", "welcome-bonus"]);
  assert.match(shown.pages[0]!.elements.find((one) => one.locator.value === "points-wool-throw-blanket")!.nearbyText, /Wool Throw Blanket \$#/);
  // Every digit sent is one the criteria text states.
  assert.deepEqual(JSON.stringify(shown.pages).match(/[0-9]+/g)?.filter((digits) => !/^[12]$/.test(digits)) ?? [], []);
  assert.doesNotMatch(JSON.stringify(shown.pages), /129|1042|2041|154|24\.00/);
  assert.doesNotMatch(sent.text, /promo|revision-1|sha256|localhost|orders/i);
});

test("an inventory that is not what its hash says is not sent, and nothing is asked", async () => {
  const tampered: DraftInput = { ...input, inventory: { ...inventory, pages: inventory.pages.map((one, index) => (index === 0 ? { ...one, title: "Rewards 129" } : one)) } };
  assert.equal(modelInputOf(tampered), undefined);
  let asked = 0;
  const asker: Asker = { model: "claude-sonnet-5-5", ask: () => ((asked += 1), Promise.resolve(reply)) };
  assert.equal(await new ModelProposer(asker, approvedFor("claude-sonnet-5-5")).propose(tampered), undefined);
  assert.equal(asked, 0);
});

test("the page keys of a reply are put back as the paths they stand for; anything else given as a path, a real path among them, stands for no page", () => {
  const back = withPaths({ ...reply, proposals: [...reply.proposals, { ...reply.proposals[0], observation: { path: "page-9", locator: { by: "testid", value: "x" } } }, { ...reply.proposals[0], observation: { path: "/rewards", locator: { by: "testid", value: "x" } } }] }, modelInputOf(input)!.paths) as typeof reply;
  assert.deepEqual(back.proposals.map((one) => [one.observation.path, one.steps[0]!.path]), [["/rewards", "/rewards"], ["/rewards", "/rewards"], [NOT_A_PAGE_KEY, "/rewards"], [NOT_A_PAGE_KEY, "/rewards"]]);
});

test("the instructions forbid a value of the model's own, allow a journey only as an unapproved suggestion, and name the reply's reasons", () => {
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Never invent a value/);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /You may propose the journey a user would take before the check reads, across pages/);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Such a check is never run as you propose it: a person is shown it as an unapproved suggestion, and approves its journey, each text it types and each write it expects, or does not\. A text you type is your suggestion, never an expected value\./);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /never a password, a key or another secret/);
  for (const reason of ["no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value"]) assert.ok(MODEL_PROPOSER_INSTRUCTIONS.includes(`"${reason}"`), reason);
});

test("the instructions tell the model what the engine keeps: only a value the checked line states lets a check be proposed", () => {
  // The engine's rule (propose.ts): a condition's value stands only if the quoted line states it.
  assert.deepEqual([...CONDITION_VALUES_THAT_STAND], ["quote"]);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /\{"from":"quote","number":n\}: n is another number the checked line itself states, as that starting state, never the number the check reads and never another answer the line expects\. Only such a check can be proposed\./);
  // A line that states one number has no condition among its numbers: the model is not steered to see that number
  // on another element (a mirror element, docs/design/PRECONDITION-SUPPORT.md), which could only turn a real failure
  // into unverified. A starting state the line's words or the steps fix may be suggested, as a value of the
  // proposer's own that waits for a person (D2, 4 December 2026: the AI's preconditions are unapproved suggestions).
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Where the checked line states its starting state only in words, or the steps before the "see" bring it about, give that value as \{"from":"literal","value":\.\.\.\} and say in the rationale which words or steps fix it: such a check is not proposed, it waits for a person to confirm the value and record its basis\./);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /A value another line of the criteria text states is that statement's expected answer, never this check's starting state\./);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Where nothing in the checked line or the steps fixes the starting state, propose no check for that line: say so in "notProposed" with "no-condition-value"\./);
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /Never invent a value: a check's expected value is a number the checked line states, and a condition's value is another number it states or a starting state its words or the steps fix\./);
  // And the engine keeps such a value out of the proposals, as the instructions say.
  assert.ok(!(CONDITION_VALUES_THAT_STAND as readonly string[]).includes("literal"));
  assert.match(MODEL_PROPOSER_INSTRUCTIONS, /where the input says "strict": true, no number is shown at all/);
});

test("a journey a model proposes across pages is put before a person as an unapproved suggestion, never as a proposal: its page keys put back, what it types its own suggestion", async () => {
  const shop = assembled("http://localhost:3101", [
    page([el("cart-points", "number", "Points for this order"), el("cart-subtotal", "amount", "Subtotal")], "/cart", "Cart"),
    page([el("quantity", "field", "Quantity"), el("add-to-cart", "button", "Add to cart")], "/products/wool-throw-blanket", "Wool Throw Blanket"),
  ]);
  const of: DraftInput = { ...input, inventory: shop };
  const see = (value: string, literal: unknown) => ({ kind: "see", path: "page-1", locator: { by: "testid", value }, value: literal });
  const journey = {
    proposals: [
      {
        line: 3,
        id: "blanket-cart-points",
        setup: { kind: "fresh-browser" },
        steps: [
          { kind: "open", path: "page-1" },
          see("cart-points", { from: "literal", value: "0" }),
          see("cart-subtotal", { from: "literal", value: "0.00" }),
          { kind: "open", path: "page-2" },
          { kind: "fill", path: "page-2", locator: { by: "testid", value: "quantity" }, value: { from: "literal", text: "3" } },
          { kind: "act", path: "page-2", locator: { by: "testid", value: "add-to-cart" }, expects: { write: "one", method: "POST", path: "page-1" } },
          { kind: "open", path: "page-1" },
          see("cart-subtotal", { from: "line", line: 1, number: 1 }),
        ],
        observation: { path: "page-1", locator: { by: "testid", value: "cart-points" } },
        rationale: "The points the cart shows for the blanket alone.",
      },
    ],
    notProposed: [],
  };
  const back = withPaths(journey, modelInputOf(of)!.paths);
  const set = (await draftChecks(of, { kind: "model", label: "a model stand-in", paid: false, propose: () => Promise.resolve(back) })) as DraftSet;
  assert.deepEqual(set.proposals, []);
  assert.equal(set.needsJourneyApproval.length, 1, JSON.stringify(set.rejected));
  const [waiting] = set.needsJourneyApproval;
  assert.equal(waiting!.kind, "needs-journey-approval-not-a-proposal");
  assert.deepEqual(waiting!.journey.map((step) => [step.kind, step.path, step.standing]), [["fill", "/products/wool-throw-blanket", JOURNEY_NOT_APPROVED], ["act", "/products/wool-throw-blanket", JOURNEY_NOT_APPROVED]]);
  assert.deepEqual(waiting!.journey[0]!.kind === "fill" && waiting!.journey[0]!.value, { from: "literal", suggestedText: "3", standing: PROPOSERS_OWN_VALUE });
  // The page the write is expected to go to is put back from its key.
  assert.deepEqual(waiting!.journey[1]!.kind === "act" && waiting!.journey[1]!.expects, { write: "one", method: "POST", path: "/cart" });
  // The values the model gave of its own wait for a person, as conditions of the journey.
  assert.ok(waiting!.conditions.length >= 2);
});

// ---- pages read after an approved journey: the strict input (stage 3 of docs/design/READ-AFTER-JOURNEY.md) ----------

const AFTER = { runId: "a0000000-0000-4000-8000-000000000461", bindingId: "checkout-journey", bindingSha256: "b".repeat(64) };
const strictInput: DraftInput = { ...input, inventory: assembled("http://localhost:3101", inventory.pages as InventoryPage[], INVENTORY_LIMITS.totalBytes, AFTER) };
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

test("the instructions for pages read after an approved journey say what the owner decided (D1, 5 December 2026): a check that only opens and reads is carried out after that journey and needs no condition of its own; one that types or presses waits; the journey's own check is not shown, and one that rests on it is refused", () => {
  const strict = MODEL_PROPOSER_STRICT_INSTRUCTIONS;
  assert.match(strict, /The input says "strict": true: its pages were read after an approved journey, in that journey's browser, signed in\./);
  assert.match(strict, /You are not shown the journey, and you do not choose it\./);
  assert.match(strict, /A check that only opens pages and reads is carried out after the approved journey, in its browser: the journey's steps and conditions establish the state the page is in, so the check needs no "see" step of its own\./);
  // (Since the follow-ups to stage 3, the model is no longer told to keep away from "the element the journey's own
  // check reads", which it is never shown: it is told plainly that it is not shown it, that the engine refuses such a
  // check, and that the one repair names the rule, in fixed words. The new hash, below, is shown to the owner with
  // the paid request before any paid run; no approval of it is recorded.)
  assert.match(strict, /If it has one, a "see" step \(with the page's key as "path"\) reads another listed element of the same page, and its "value" is \{"from":"quote","number":n\}: n is another number the checked line itself states, never the number the check reads\./);
  assert.match(strict, /A value another line of the criteria text states is that statement's expected answer, never this check's: a check that sees one, or a value of your own \(\{"from":"literal","value":\.\.\.\}\), is not proposed, it waits for a person\./);
  assert.match(strict, /is a journey of its own: it is not carried out after the approved journey, and it is never proposed as you write it\. A person is shown it as an unapproved suggestion, and approves each step, each text it types and each write it expects, or does not\./);
  // (Since the owner's decision of 5 December 2026 on repair requests, "Close the path that allows the model to
  // validate its own guesses", no outcome of the rules of a check and its journey reaches the model: a check refused
  // for one is not handed back, and the words say so; and a check resting on another line's figure or a value of its
  // own waits, without those rules asked of it. Before, they said the one repair named such a rule.)
  assert.match(strict, /The approved journey has a check of its own, and you are not told which element that check reads or which value it expects, nor what else the journey sees or types\. The engine holds a check that only opens pages and reads, and sees no value but those its own line states, to the rules of a check and the journey it is carried out after: one that breaks such a rule is not kept, it is not handed back to you, and nothing is said of it, so the one repair never names such a rule\. A check that sees another line's figure or a value of your own is not held to those rules here: it waits for a person, who states each such value, and the rules are asked of it after that, never in answer to you\./);
  assert.ok(!strict.includes("the one repair names the rule"));
  // When "no-condition-value" is the reason, where a check that only opens and reads needs no condition of its own.
  assert.match(strict, /A check that only opens pages and reads needs no "see" step, so "no-condition-value" is never the reason not to propose one: whether the journey brings about the state its line's value holds under is for whoever approves it to affirm\. "no-condition-value" is for a line whose value holds only under a condition that a check's own steps would have to bring about, by typing or pressing, where the line states no other number for that check to see: such a check is a journey of its own, and must see a value first\./);
  for (const words of ["never the element the journey's own check reads", "Do not repeat the journey's own check"]) assert.ok(!strict.includes(words), words);
  assert.match(strict, /never a password, a key or another secret/);
  assert.match(strict, /Never invent a value: a check's expected value is a number the checked line states\. Never choose an element the inventory does not list\./);
  assert.match(strict, /Only what the owner allows is shown of them: elements found by a test id, or by a role named only with words of the criteria text; and of the words near an element and of a page's title, only words of the criteria text\. Every other element is left out, and every other word is left out\. Do not guess at what is left out\./);
  for (const reason of ["no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value"]) assert.ok(strict.includes(`"${reason}"`), reason);
  assert.ok(strict.endsWith("Answer with the JSON object only."));
  // What the other instructions say that the decision changes is not said here: no condition is asked of every check,
  // and no journey before the read is invited.
  for (const words of ["A check must see the state the page is in", "Only such a check can be proposed", "Where nothing in the checked line or the steps fixes the starting state", "You may propose the journey a user would take", "starting state", "masked as #", 'Where the input says "strict": true']) assert.ok(!strict.includes(words), words);
  // The repair of a strict input: these instructions, and what a repair is, saying what "notKept" leaves out. (The
  // other repair's words are as they were: of any other input, nothing is left out of it but a check that names a
  // setup or types a text of its own near a word for a secret, both of which those instructions say never to do.)
  assert.equal(MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS, `${strict}\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep for a reason you can check against what you were given, with its reasons. A check that was not kept for a rule of a check and the journey it is carried out after, or for anything else you are not given, is not in it, and nothing is said of it. Answer for those listed only.`);
  assert.equal(MODEL_PROPOSER_REPAIR_INSTRUCTIONS.slice(MODEL_PROPOSER_INSTRUCTIONS.length), '\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep, with its reasons. Answer for those only.');
  // The instructions for every other input are, byte for byte, what they were before the decision.
  assert.deepEqual([sha(MODEL_PROPOSER_INSTRUCTIONS), sha(MODEL_PROPOSER_REPAIR_INSTRUCTIONS)], ["29860e1bf5705a6707ff82cd717e827b1400ebdb1e8df7d81f4ac42a39b03630", "f78dbc0ea7e8d766c28e8c03df600193cb05b3c9c4970520587f72f7782c5de9"]);
  // And the strict instructions, and their repair, are these bytes: the text the owner is shown with a paid request
  // of a strict input, whose fingerprint (modelInputSha256, and the repair template's) changes with any change here.
  // (They changed with the owner's decision of 5 December 2026 on repair requests; they were 49c19904... and
  // 6708593a... The new ones are shown to the owner with the paid request before any paid run; no approval of them is
  // recorded here.)
  assert.deepEqual([sha(MODEL_PROPOSER_STRICT_INSTRUCTIONS), sha(MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS)], ["b11ae63361739c083128373712326acf194ac548ff5638a99f720c0b0983fc77", "7d160f836fb694bf822c829b1353f905544e4c85c114a18b0ece85104e4126bc"]);
});

test("a strict input is asked with the strict instructions, first and in its repair, and any other input as before; the journey is sent in neither, and changes neither fingerprint", async () => {
  const [first, repair] = [firstAskOf("a-model", strictInput)!, repairAskOf("a-model", strictInput, NOT_KEPT_STANDS_FOR)!];
  assert.deepEqual([first.system, repair.system], [MODEL_PROPOSER_STRICT_INSTRUCTIONS, MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS]);
  assert.equal(first.user, modelInputOf(strictInput)!.text);
  assert.equal((JSON.parse(first.user) as { strict?: unknown }).strict, true);
  assert.deepEqual([firstAskOf("a-model", input)!.system, repairAskOf("a-model", input, NOT_KEPT_STANDS_FOR)!.system], [MODEL_PROPOSER_INSTRUCTIONS, MODEL_PROPOSER_REPAIR_INSTRUCTIONS]);
  // The fingerprint an owner approves is of the strict instructions: not the one the other instructions would give.
  assert.equal(first.sha256, requestFingerprint(askBody("a-model", MODEL_PROPOSER_STRICT_INSTRUCTIONS, first.user)));
  assert.notEqual(first.sha256, requestFingerprint(askBody("a-model", MODEL_PROPOSER_INSTRUCTIONS, first.user)));
  // The journey's binding is never part of what a model is sent: given or not, the asks are the same bytes.
  const { journey } = pairOf();
  const withJourney: DraftInput = { ...strictInput, journey };
  assert.deepEqual(firstAskOf("a-model", withJourney), first);
  assert.deepEqual(repairAskOf("a-model", withJourney, NOT_KEPT_STANDS_FOR), repair);
  for (const ask of [first, repair]) for (const word of [journey.id, "pair-journey", AFTER.bindingId, AFTER.bindingSha256, AFTER.runId]) assert.ok(!ask.request.includes(word), word);
  // The proposer asks what was approved, with those instructions.
  const systems: string[] = [];
  const asker: Asker = { model: "a-model", ask: (system) => (systems.push(system), Promise.resolve({ proposals: [], notProposed: [] })) };
  const proposer = new ModelProposer(asker, approvedFor("a-model", strictInput));
  await proposer.propose(strictInput);
  await proposer.repair(strictInput, [{ id: "one", line: 1, reasons: ["a reason"] }]);
  assert.deepEqual(systems, [MODEL_PROPOSER_STRICT_INSTRUCTIONS, MODEL_PROPOSER_STRICT_REPAIR_INSTRUCTIONS]);
  // One approved for the other instructions is not asked.
  await assert.rejects(new ModelProposer(asker, approvedFor("a-model", input)).propose(strictInput), /the first ask is not the approved one/);
});

// ---- nothing asks it ----------------------------------------------------------------

test("draftChecks refuses the model proposer without the owner's approval, since it costs money, and the model is never asked", async () => {
  let asked = 0;
  const asker: Asker = { model: "a-model", ask: () => ((asked += 1), Promise.resolve(reply)) };
  const set = await draftChecks(input, new ModelProposer(asker, approvedFor("a-model")));
  assert.deepEqual(set, { refused: "input-not-accepted", problems: ["the proposer is one that costs money to ask, and none such is asked without the owner's approval"] });
  assert.equal(asked, 0);
});

test("only the paid run names the proposer, and only the draft-checks command opens a paid run, once, under the owner's approval file", () => {
  const files = (directory: string): string[] => readdirSync(directory).flatMap((name) => (statSync(path.join(directory, name)).isDirectory() ? files(path.join(directory, name)) : [path.join(directory, name)]));
  const src = path.join(here, "..", "src");
  const naming = files(src).filter((file) => file !== path.join(src, "draft", "model-proposer.ts") && /ModelProposer|model-proposer|ApiAsker/.test(readFileSync(file, "utf8")));
  assert.deepEqual(naming, [path.join(src, "draft", "paid-run.ts")]);
  const opening = files(src).filter((file) => file !== path.join(src, "draft", "paid-run.ts") && /paid-run|openPaidDrafting/.test(readFileSync(file, "utf8")));
  assert.deepEqual(opening, [path.join(src, "cli.ts")]);
  const cli = readFileSync(path.join(src, "cli.ts"), "utf8");
  assert.equal(cli.match(/openPaidDrafting\(/g)?.length, 1);
  assert.match(cli, /openPaidDrafting\(values\["paid-approval"\]!, run\)/);
});

test("a reply in the shape a model is asked for is judged like any other: here each check takes its condition from the other statement, so both wait for a person", async () => {
  const paths = modelInputOf(input)!.paths;
  const set = (await draftChecks(input, new FixtureProposer(withPaths(reply, paths)))) as DraftSet;
  assert.ok(!("refused" in set));
  // Each condition's value is the figure the other statement states: the reciprocal pair the owner rejected for the
  // two shop checks. Since the owner approved docs/design/PRECONDITION-SUPPORT.md (3 December 2026) another
  // statement's answer is no basis for a precondition, so neither is a proposal (until then both were): each waits
  // for a person, with the value said to be what it is.
  const ANOTHER = "a figure another line of the criteria text states: another statement's answer, not a basis for a precondition";
  assert.deepEqual(set.proposals, []);
  assert.deepEqual(set.needsConditionValue.map((one) => [one.line, (one.bindingIfConfirmed as { expected: { value: string } }).expected.value, one.conditions.map((condition) => [condition.suggestedValue, condition.standing])]), [
    [1, "100", [["129", ANOTHER]]],
    [3, "129", [["100", ANOTHER]]],
  ]);
  // A value of the model's own is never a proposal either, and is said to be its own.
  const own = structuredClone(reply);
  own.proposals[0]!.steps[0]!.value = { from: "literal", value: "129" } as never;
  const waiting = (await draftChecks(input, new FixtureProposer(withPaths(own, paths)))) as DraftSet;
  assert.deepEqual(waiting.proposals, []);
  assert.deepEqual(waiting.needsConditionValue.map((one) => [one.line, one.conditions.map((condition) => condition.standing)]), [
    [1, ["unverified suggestion of the proposer, not from the criteria"]],
    [3, [ANOTHER]],
  ]);
});

// ---- how it would ask, against a stand-in for the API ------------------------------

type Seen = { body: Record<string, unknown> };
type Answer = { status: number; body?: unknown } | "hang";
const message = (text: string, stop_reason = "end_turn", usage = { input_tokens: 2_000, output_tokens: 600 }) => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text }], stop_reason, stop_sequence: null, usage });
function sse(msg: ReturnType<typeof message>): string {
  const events: [string, unknown][] = [
    ["message_start", { type: "message_start", message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: msg.content[0]!.text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } }],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}
async function fakeApi(answer: (n: number) => Answer): Promise<{ server: Server; url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      seen.push({ body: JSON.parse(raw || "{}") as Record<string, unknown> });
      const next = answer(seen.length);
      if (next === "hang") return;
      if (next.status !== 200) {
        res.writeHead(next.status, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stand-in error" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse(next.body as ReturnType<typeof message>));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}
const limits = (maxUsd: number) => ({ maxTokens: 1_000_000, maxUsd, maxMinutes: 10 });
/** The asker's one way out, to the stand-in: through the sending process's own code, connected to the stand-in instead of the API. */
const to = sendingTo;
/** An ask held to its own request's fingerprint, as an approval of exactly it would hold it. */
const held = (system: string, user: string) => ({ firstAskSha256: requestFingerprint(askBody("claude-sonnet-5-5", system, user)) });
const close = (server: Server) => (server.closeAllConnections(), server.close());
const sentText = modelInputOf(input)!.text;

test("one call: streamed, the reply's shape as its format, no retry of the client's own, what was billed charged", async () => {
  const api = await fakeApi(() => ({ status: 200, body: message(JSON.stringify(reply)) }));
  try {
    const budget = new Budget(limits(0.5), DEFAULT_PRICES);
    const asker = new ApiAsker("claude-sonnet-5-5", budget, { apiKey: "test-key-not-real", transport: to(api.url) });
    const got = (await new ModelProposer(asker, approvedFor("claude-sonnet-5-5")).propose(input)) as typeof reply;
    assert.deepEqual(got.proposals.map((one) => one.observation.path), ["/rewards", "/rewards"]);
    assert.equal(api.seen.length, 1);
    const body = api.seen[0]!.body as { model: string; max_tokens: number; system: string; messages: { content: string }[]; thinking: unknown; output_config: { effort: string; format: unknown }; stream?: boolean };
    assert.equal(body.model, "claude-sonnet-5-5");
    assert.equal(body.max_tokens, MODEL_PROPOSER_MAX_OUTPUT_TOKENS);
    assert.equal(body.system, MODEL_PROPOSER_INSTRUCTIONS);
    assert.equal(body.messages[0]!.content, sentText);
    assert.equal(body.stream, true);
    assert.deepEqual(body.output_config.format, JSON.parse(JSON.stringify(zodOutputFormat(PROPOSER_REPLY_SHAPE))));
    // Adaptive thinking, at effort "medium": fixed, and in the body as it is printed and approved.
    assert.deepEqual([body.thinking, body.output_config.effort], [{ type: "adaptive" }, "medium"]);
    // Sonnet's list prices: 2000 in at $2/M, 600 out at $10/M, in the "draft" stage; the stage before is back.
    assert.equal(Math.round(budget.costUsd() * 1e6) / 1e6, 0.01);
    assert.equal(budget.currentStage(), "setup");
  } finally {
    close(api.server);
  }
});

test("a failed attempt is charged its worst case; one more attempt at most, each checked against the budget first", async () => {
  const api = await fakeApi(() => ({ status: 500 }));
  try {
    const budget = new Budget(limits(0.5), DEFAULT_PRICES);
    const asker = new ApiAsker("claude-sonnet-5-5", budget, { apiKey: "test-key-not-real", transport: to(api.url) });
    const worst = asker.worstCase(MODEL_PROPOSER_INSTRUCTIONS, sentText);
    await assert.rejects(asker.ask(MODEL_PROPOSER_INSTRUCTIONS, sentText, held(MODEL_PROPOSER_INSTRUCTIONS, sentText)));
    assert.equal(api.seen.length, 2);
    assert.equal(Math.round(budget.costUsd() * 1e9), Math.round(2 * worst * 1e9));
    // With room for only one worst case, the second attempt is refused before it is sent.
    const tight = new Budget(limits(worst * 1.5), DEFAULT_PRICES);
    const again = await fakeApi((n) => (n === 1 ? { status: 529 } : { status: 200, body: message(JSON.stringify(reply)) }));
    try {
      await assert.rejects(new ApiAsker("claude-sonnet-5-5", tight, { apiKey: "test-key-not-real", transport: to(again.url) }).ask(MODEL_PROPOSER_INSTRUCTIONS, sentText, held(MODEL_PROPOSER_INSTRUCTIONS, sentText)), BudgetExceeded);
      assert.equal(again.seen.length, 1);
    } finally {
      close(again.server);
    }
  } finally {
    close(api.server);
  }
});

test("at its deadline the ask is aborted and charged its worst case, and not tried again", async () => {
  const api = await fakeApi(() => "hang");
  try {
    const budget = new Budget(limits(0.5), DEFAULT_PRICES);
    const asker = new ApiAsker("claude-sonnet-5-5", budget, { apiKey: "test-key-not-real", transport: to(api.url), deadlineMs: 2_000 });
    await assert.rejects(asker.ask(MODEL_PROPOSER_INSTRUCTIONS, sentText, held(MODEL_PROPOSER_INSTRUCTIONS, sentText)));
    assert.equal(api.seen.length, 1);
    assert.ok(budget.costUsd() >= asker.worstCase(MODEL_PROPOSER_INSTRUCTIONS, sentText) - 1e-12);
  } finally {
    close(api.server);
  }
});

test("no call is made when its worst case would pass the limit; a cut-off or unreadable reply is no reply", async () => {
  const api = await fakeApi((n) => ({ status: 200, body: n === 1 ? message("{", "max_tokens") : message("not json") }));
  try {
    // 8000 output tokens at $10/M alone is $0.08: a limit of $0.05 refuses before anything is sent.
    const poor = new ApiAsker("claude-sonnet-5-5", new Budget(limits(0.05), DEFAULT_PRICES), { apiKey: "test-key-not-real", transport: to(api.url) });
    await assert.rejects(poor.ask(MODEL_PROPOSER_INSTRUCTIONS, sentText, held(MODEL_PROPOSER_INSTRUCTIONS, sentText)), BudgetExceeded);
    assert.equal(api.seen.length, 0);
    const asker = new ApiAsker("claude-sonnet-5-5", new Budget(limits(0.5), DEFAULT_PRICES), { apiKey: "test-key-not-real", transport: to(api.url) });
    assert.equal(await asker.ask("x", "y", held("x", "y")), undefined);
    assert.equal(await asker.ask("x", "y", held("x", "y")), undefined);
  } finally {
    close(api.server);
  }
});

test("one ask at a time in the process, whichever asker makes it", async () => {
  const api = await fakeApi(() => "hang");
  try {
    const budget = new Budget(limits(0.5), DEFAULT_PRICES);
    const first = new ApiAsker("claude-sonnet-5-5", budget, { apiKey: "test-key-not-real", transport: to(api.url), deadlineMs: 2_000 });
    const second = new ApiAsker("claude-sonnet-5-5", budget, { apiKey: "test-key-not-real", transport: to(api.url) });
    const pending = first.ask("x", "y", held("x", "y"));
    await assert.rejects(second.ask("x", "y", held("x", "y")), BudgetExceeded);
    await assert.rejects(pending);
    assert.equal(api.seen.length, 1);
  } finally {
    close(api.server);
  }
});

test("the worst case counts the prompt as one token a byte, with the format: text of any script is not undercounted", () => {
  const asker = new ApiAsker("claude-sonnet-5-5", new Budget(limits(1), DEFAULT_PRICES), { apiKey: "test-key-not-real" });
  const latin = asker.worstCase("x", "a".repeat(3_000));
  const cjk = asker.worstCase("x", "積".repeat(3_000));
  assert.ok(cjk - latin >= (6_000 * 2.5) / 1_000_000 - 1e-12);
  assert.ok(asker.worstCase("", "") > (MODEL_PROPOSER_MAX_OUTPUT_TOKENS * 10) / 1_000_000);
});

test("a model the price list does not name is refused, and a limit that is not a number is refused", () => {
  assert.throws(() => new ApiAsker("an-unknown-model", new Budget(limits(1), DEFAULT_PRICES), { apiKey: "test-key-not-real" }), BudgetExceeded);
  assert.throws(() => new Budget({ maxTokens: 1_000, maxUsd: Number("abc"), maxMinutes: 10 }), RangeError);
  assert.throws(() => new Budget({ maxTokens: 1_000, maxUsd: Infinity, maxMinutes: 10 }), RangeError);
});
