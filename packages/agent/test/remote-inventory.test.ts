// The page inventory, as far as it can be held without a browser: how a page's text is kept as data, what an
// element is taken to be, the limits, the hash, and what is refused before anything is started. No browser is
// started here and no model is involved. What it does with pages is in remote-inventory-pages.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { afterJourneyInventory, afterJourneyProblems, assembled, candidatesOf, describedAs, INVENTORY_LIMITS, inventoryInputProblems, inventoryPages, kindOf, listable, pageInventorySha256, pageText, tokenLike, type AfterJourney, type InventoryElement, type InventoryPage, type PageInventory } from "../src/remote/inventory.ts";
import { SECRET_FIELDS } from "../src/execute/capture.ts";
import type { PageLooked } from "../src/remote/check.ts";
import { comparedForm, JOURNEY_TEXT_MARGIN, JOURNEY_VALUE_LONGEST, JOURNEY_VALUE_WITHIN_WORDS, journeyValueTest, numbersWritten } from "../src/remote/journey-values.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, "..", "src", "remote", "inventory.ts"), "utf8");

// ---- a page's text, as data ------------------------------------------------------

test("every number in a page's text is written as one sign, however it is spelled and however long it is", () => {
  assert.equal(pageText("Balance: 7319", 160), "Balance: #");
  assert.equal(pageText("Total $1,284.56 due", 160), "Total $# due");
  assert.equal(pageText("3 items, 12 left, 100% of 5", 160), "# items, # left, #% of #");
  // The length of a number is not kept either: a short one and a long one read the same.
  assert.equal(pageText("Qty 2", 160), pageText("Qty 2000000", 160));
  // Digits of other scripts, wide digits, and numerals that are not digits.
  assert.equal(pageText("\u0661\u0662\u0663 and \uff11\uff12 and \u2462 and x\u00b2 and \u2167 and \u00bd", 160), "# and # and # and x# and # and #");
  // Han numerals, plain and financial, and the pictures of a number.
  assert.equal(pageText("\u4e00\u4e07\u4e8c\u5343\u4e09\u767e\u56db\u5341\u4e94 \u5143 and \u58f9\u4f70 and \u3007 and \u{1f51f} and \u{1f4af}", 160), "# \u5143 and # and # and # and #");
  // The Han numerals for twenty, thirty, forty and two hundred, and the Japanese financial one, two and three.
  assert.equal(pageText("\u5eff and \u5345 and \u534c and \u7695 and \u58f1 and \u5f10 and \u53c2", 160), "# and # and # and # and # and # and #");
  // A sign that stands before a number goes with it: whether a balance is below nothing is part of what it shows.
  assert.equal(pageText("Balance -5 and +7 and \u22123.50 and a-b and well-known", 160), "Balance # and # and # and a-b and well-known");
  // A number written in words, or in Latin letters, is not taken for one. The documentation says so.
  assert.equal(pageText("twelve items, chapter VIII", 160), "twelve items, chapter VIII");
  // A number written with a space or an apostrophe between its groups is one number.
  assert.equal(pageText("1 284 and 1'284 and 1 284", 160), "# and # and #");
  for (const text of ["7319", "0", "-5", "1,284.56", "१२"]) assert.doesNotMatch(pageText(text, 160), /\p{N}/u, text);
});

test("characters that are not seen, or that change the direction of reading, are taken out before numbers are looked for", () => {
  // A zero-width character between two digits does not make them two things that are not a number.
  assert.equal(pageText("1​2‍3", 160), "#");
  assert.equal(pageText("Acc‮ount‬ ⁦name⁩﻿", 160), "Account name");
  assert.equal(pageText("a\u0000b\u0007c­d e", 160), "abcde");
  assert.equal(pageText("line one\n\tline two\r\n", 160), "line one line two");
  // Half of a pair with no other half is not text.
  assert.equal(pageText("a\ud800b", 160), "ab");
  for (const text of ["‮", "​‌", "\ud83d", "   "]) assert.equal(pageText(text, 160), "");
  // What is not text is no text.
  for (const odd of [undefined, null, 7, {}, ["a"]]) assert.equal(pageText(odd, 160), "");
});

test("a text is cut to its length, and a cut never leaves half a character", () => {
  assert.equal(pageText("word ".repeat(1_000), 160).length, 159);
  const cut = pageText(`${"xyz ".repeat(39)}xyz\ud83d\ude00`, 160);
  assert.equal(cut, `${"xyz ".repeat(39)}xyz`);
  assert.equal(pageText("ab ".repeat(400_000), 40).length, 40);
});

test("a word that looks like a key or a token is dropped whole from a page's text, not written with signs in it", () => {
  for (const token of ["sk-ab12cd34ef", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc", "eyJhbGciOiJIUzIxxxxxxxxxxx", "550e8400-e29b-41d4-a716-446655440000", "d41d8cd98f00b204e9800998ecf8427e", "AKIAIOSFODNN7EXAMPLE", "ghp_abcdEFGHijklMNOPqrstUVWX", "x".repeat(65)]) {
    assert.equal(tokenLike(token), true, token);
    assert.equal(pageText(`key ${token} end`, 160), "key end", token);
    // No recognisable part of it is left, whatever stands around it.
    assert.equal(pageText(`"${token}",`, 160), "", token);
  }
  for (const word of ["Balance", "internationalization", "well-known", "Subtotal:", "JavaScript", "e-mail", "USD", "1,284.56", "2024", "\u00a35", "H2O", "3rd", "user@example.org", "account-settings-notification-preferences"]) assert.equal(tokenLike(word), false, word);
  // What is unseen between the letters of a token does not hide it.
  assert.equal(pageText("key sk-ab\u200b12cd34ef end", 160), "key end");
  // And a token in a text is not there in the one form a text is brought to either.
  assert.equal(pageText("key \uff53\uff4b-ab12cd34ef end", 160), "key end");
});

test("a locator is listed letter for letter or not at all: none with a number, an unseen character, a token or more than a short length", () => {
  const testid = (value: string) => ({ by: "testid" as const, value });
  const role = (name: string) => ({ by: "role" as const, role: "button", name });
  for (const fine of [testid("balance"), testid("account-settings-notification-preferences"), role("Buy now"), role("Read the terms and conditions")]) assert.equal(listable(fine), true, JSON.stringify(fine));
  for (const not of [testid("line-2"), testid("\u4e8c"), testid("bal\u200bance"), testid("eyJhbGciOiJIUzIxxxxxxxxxxx"), testid("ghp_abcdEFGHijklMNOPqrstUVWX"), testid("a".repeat(65)), testid(""), testid(" padded "), role("Add 2 more"), role("Pay\u202e now"), role("Use key AbCdEfGhIjKlMnOpQrStUvWx"), role(`${"word ".repeat(16)}more`), role("two\nlines"), { by: "role" as const, role: "h2", name: "x" }]) assert.equal(listable(not), false, JSON.stringify(not));
});

// ---- what an element is ----------------------------------------------------------

const candidate = (change: Record<string, unknown> = {}) => candidatesOf({ title: "", candidates: [{ place: "1/0", kind: "other", marks: ["m"], role: "", name: "", secret: false, valuePlace: true, read: "", own: "", near: [], ...change }], more: false })!.candidates[0]!;

test("a number or an amount is text the runner's own strict grammar reads as one, in a place a value is shown", () => {
  for (const read of ["0", "7319", "1,284", "-5"]) assert.equal(kindOf(candidate({ read })), "number", read);
  for (const read of ["$1,284.56", "24.99", "24.99 EUR", "£5", "USD 100"]) assert.equal(kindOf(candidate({ read })), "amount", read);
  // Anything the grammar does not read is text: the inventory has no reading of numbers of its own.
  for (const read of ["", "about 5", "1.5", "1,28", "01", "5 items", "$", "five", "٥"]) assert.equal(kindOf(candidate({ read })), "text", read);
  // Not in a heading, a label or a field, whatever it shows.
  assert.equal(kindOf(candidate({ read: "7319", valuePlace: false })), "text");
  for (const kind of ["field", "button", "link"]) assert.equal(kindOf(candidate({ kind, read: "7319" })), kind);
});

test("what an element showed is in none of what is listed for it", () => {
  const shown = describedAs(candidate({ read: "7319", own: "7319", near: ["Balance:", "Your account 2024"] }), { by: "testid", value: "balance" });
  assert.deepEqual(shown, { locator: { by: "testid", value: "balance" }, kind: "number", nearbyText: "Balance: | Your account #", secretField: false });
  // Of a number or an amount, its own text is not listed even as a sign.
  assert.equal(describedAs(candidate({ read: "$24.99", own: "$24.99", near: [] }), { by: "testid", value: "total" }).nearbyText, "");
  // Of anything else its own words are, with their numbers as signs.
  assert.equal(describedAs(candidate({ read: "In stock since 2024", own: "In stock since 2024", near: ["Status"] }), { by: "testid", value: "state" }).nearbyText, "Status | In stock since #");
  assert.equal(describedAs(candidate({ kind: "field", secret: true, near: ["Password"] }), { by: "testid", value: "secret" }).secretField, true);
  // However much a page puts near an element, what is kept has a length.
  const long = describedAs(candidate({ near: Array.from({ length: 6 }, (_, index) => `${"word ".repeat(38)}${"abcdef"[index]}`) }), { by: "testid", value: "x" });
  assert.ok(long.nearbyText.length <= INVENTORY_LIMITS.textLength);
});

test("what a page hands back is held to its shape, and what is not of that shape is dropped and said to be missing", () => {
  assert.equal(candidatesOf(undefined), undefined);
  assert.equal(candidatesOf("text"), undefined);
  assert.equal(candidatesOf({ candidates: "many" }), undefined);
  const read = candidatesOf({
    title: 7,
    more: "yes",
    candidates: [
      { place: "1/0", kind: "field", marks: ["a", 5, "b".repeat(201), "c"], role: 9, name: "n".repeat(500), secret: "true", valuePlace: 1, read: {}, own: null, near: ["x", {}, "y"] },
      { place: "1/0'); alert(1); ('", kind: "field" },
      { place: "1/1", kind: "press-me" },
      null,
      "text",
    ],
  })!;
  assert.equal(read.title, "");
  assert.equal(read.more, true, "something was dropped");
  // (`widened`: the texts as the page handed them back, with nothing more to them here than is kept, since no margin was asked for.)
  assert.deepEqual(read.candidates, [{ place: "1/0", kind: "field", marks: ["a", "c"], role: "", name: "n".repeat(200), secret: false, valuePlace: false, read: "", own: "", near: ["x", "y"], widened: ["", "n".repeat(200), "x", "y", ""] }]);
  // No more than the limit, however many a page hands back.
  const many = candidatesOf({ title: "", more: false, candidates: Array.from({ length: INVENTORY_LIMITS.candidates + 5 }, () => ({ place: "1", kind: "other" })) })!;
  assert.equal(many.candidates.length, INVENTORY_LIMITS.candidates);
  assert.equal(many.more, true);
});

// ---- the whole, its limits and its hash --------------------------------------------

const element = (value: string, change: Partial<InventoryElement> = {}): InventoryElement => ({ locator: { by: "testid", value }, kind: "text", nearbyText: "", secretField: false, ...change });
const page = (pathOf: string, elements: InventoryElement[], change: Partial<InventoryPage> = {}): InventoryPage => ({ path: pathOf, title: "", elements, truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, otherHostBlocked: false, ...change });

test("an inventory lists a page's elements in one sequence whatever sequence the page had them in, and hashes to the same thing", () => {
  const role = (name: string): InventoryElement => ({ locator: { by: "role", role: "button", name }, kind: "button", nearbyText: "", secretField: false });
  const one = assembled("https://app.example", [page("/a", [element("b"), role("Zed"), element("a"), role("Add")])]);
  const other = assembled("https://app.example", [page("/a", [role("Add"), element("a"), role("Zed"), element("b")])]);
  assert.deepEqual(one, other);
  assert.deepEqual(one.pages[0]!.elements.map((listed) => (listed.locator.by === "testid" ? listed.locator.value : listed.locator.name)), ["Add", "Zed", "a", "b"]);
  assert.match(one.sha256, /^[0-9a-f]{64}$/);
  assert.equal(one.sha256, pageInventorySha256(one));
  // Pages stay in the sequence they were asked for in.
  assert.deepEqual(assembled("https://app.example", [page("/b", []), page("/a", [])]).pages.map((listed) => listed.path), ["/b", "/a"]);
});

test("the hash holds every field: a change to any of them is another hash", () => {
  const base = { origin: "https://app.example", pages: [page("/a", [element("a", { nearbyText: "Balance" })], { title: "Account" })] };
  const hash = pageInventorySha256(base);
  const changed: (typeof base)[] = [
    { ...base, origin: "https://other.example" },
    { ...base, pages: [{ ...base.pages[0]!, path: "/b" }] },
    { ...base, pages: [{ ...base.pages[0]!, title: "Accounts" }] },
    { ...base, pages: [{ ...base.pages[0]!, truncated: true }] },
    { ...base, pages: [{ ...base.pages[0]!, skippedAmbiguous: 1 }] },
    { ...base, pages: [{ ...base.pages[0]!, skippedWithDigits: 1 }] },
    { ...base, pages: [{ ...base.pages[0]!, skippedUnaddressable: 1 }] },
    { ...base, pages: [{ ...base.pages[0]!, otherHostBlocked: true }] },
    { ...base, pages: [{ ...base.pages[0]!, notTaken: "uncounted-write" }] },
    { ...base, pages: [{ ...base.pages[0]!, notTaken: "time-ran-out" }] },
    { ...base, pages: [{ ...base.pages[0]!, notTaken: "time-ran-out", notReached: true }] },
    { ...base, pages: [{ ...base.pages[0]!, skippedJourneyValue: 0 }] },
    { ...base, pages: [{ ...base.pages[0]!, skippedJourneyValue: 1 }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [] }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [element("b", { nearbyText: "Balance" })] }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [element("a", { nearbyText: "Balances" })] }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [element("a", { nearbyText: "Balance", kind: "number" })] }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [element("a", { nearbyText: "Balance", secretField: true })] }] },
    { ...base, pages: [{ ...base.pages[0]!, elements: [{ locator: { by: "role", role: "a", name: "a" }, kind: "text", nearbyText: "Balance", secretField: false }] }] },
    { ...base, pages: [...base.pages, page("/c", [])] },
  ];
  const hashes = changed.map((one) => pageInventorySha256(one));
  assert.equal(new Set([hash, ...hashes]).size, changed.length + 1);
  // And it is a hash of what is in it, not of how the object was put together.
  assert.equal(pageInventorySha256(JSON.parse(JSON.stringify(base)) as typeof base), hash);
});

// ---- an inventory taken after an approved journey -----------------------------------

const JOURNEY: AfterJourney = { runId: "a0000000-0000-4000-8000-000000000441", bindingId: "first-journey", bindingSha256: "b".repeat(64) };
/** The fields of a page in the sequence they are hashed in, written out again here, so that what is hashed is said twice. */
const encoded = (one: InventoryPage) => [one.path, one.title, one.elements.map((listed) => [listed.locator.by === "testid" ? ["testid", listed.locator.value] : ["role", listed.locator.role, listed.locator.name], listed.kind, listed.nearbyText, listed.secretField]), one.truncated, one.skippedAmbiguous, one.skippedWithDigits, one.skippedUnaddressable, one.otherHostBlocked, one.notTaken ?? null, one.notReached === true, ...(one.skippedJourneyValue === undefined ? [] : [one.skippedJourneyValue])];
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

test("an inventory taken after an approved journey is hashed under a first member of its own, with what it was taken after; any other is hashed as it always was, byte for byte", () => {
  const base = { origin: "https://app.example", pages: [page("/a", [element("a", { nearbyText: "Balance" })], { title: "Account" }), page("/b", [], { notTaken: "time-ran-out", notReached: true })] };
  // Without a journey: the hash the engine gave this very inventory before E1 (commit 8c40c11), and the formula it had.
  assert.equal(pageInventorySha256(base), "6232fa485b4aac1ceb5e113663d25ba4c875bf65448731d599f7c38c952914db");
  assert.equal(pageInventorySha256(base), sha(JSON.stringify(["releaseproof-page-inventory-v1", base.origin, base.pages.map(encoded)])));
  assert.equal(pageInventorySha256({ ...base, afterJourney: undefined }), pageInventorySha256(base));
  // With one: another first member, and the run, the check's id and the check's hash after the origin.
  const after = { ...base, afterJourney: JOURNEY };
  assert.equal(pageInventorySha256(after), sha(JSON.stringify(["releaseproof-page-inventory-v2", base.origin, [JOURNEY.runId, JOURNEY.bindingId, JOURNEY.bindingSha256], base.pages.map(encoded)])));
  assert.notEqual(pageInventorySha256(after), pageInventorySha256(base));
  // Each of the three is bound: a change to any of them is another hash.
  const changed = [{ runId: "a0000000-0000-4000-8000-000000000442" }, { bindingId: "second-journey" }, { bindingSha256: "c".repeat(64) }].map((change) => pageInventorySha256({ ...base, afterJourney: { ...JOURNEY, ...change } }));
  assert.equal(new Set([pageInventorySha256(base), pageInventorySha256(after), ...changed]).size, 5);
  // And the pages are still bound under it, how many texts were left out for holding a value of the journey's among them.
  assert.notEqual(pageInventorySha256({ ...after, pages: [{ ...base.pages[0]!, title: "Accounts" }, base.pages[1]!] }), pageInventorySha256(after));
  const counted = { ...after, pages: base.pages.map((one) => ({ ...one, skippedJourneyValue: 0 })) };
  assert.equal(pageInventorySha256(counted), sha(JSON.stringify(["releaseproof-page-inventory-v2", base.origin, [JOURNEY.runId, JOURNEY.bindingId, JOURNEY.bindingSha256], counted.pages.map(encoded)])));
  assert.equal(new Set([pageInventorySha256(after), pageInventorySha256(counted), pageInventorySha256({ ...counted, pages: [{ ...counted.pages[0]!, skippedJourneyValue: 2 }, counted.pages[1]!] })]).size, 3);

  // Put together: what it was taken after by those three fields and no other, whatever it was handed, and the hash of the whole.
  const handed = { ...JOURNEY, outcome: "verified", observedValue: "100", expected: "100", fixtureKey: "key-7", typed: "held-5566" } as AfterJourney;
  const made = assembled(base.origin, base.pages, INVENTORY_LIMITS.totalBytes, handed);
  assert.deepEqual(Object.keys(made), ["origin", "afterJourney", "pages", "sha256"]);
  assert.deepEqual(made.afterJourney, JOURNEY);
  assert.equal(made.sha256, pageInventorySha256(after));
  for (const word of ["verified", "100", "key-7", "held-5566", "outcome", "observed", "expected", "fixture", "typed"]) assert.ok(!JSON.stringify({ ...made, sha256: "" }).includes(word), word);
  // One put together without a journey is what it always was.
  assert.deepEqual(assembled(base.origin, base.pages), { origin: base.origin, pages: base.pages, sha256: "6232fa485b4aac1ceb5e113663d25ba4c875bf65448731d599f7c38c952914db" });

  // What the run is handed for it: the inventory's own limits and reading, and the pages put together the same way.
  const asked = afterJourneyInventory(base.origin, ["/a", "/b"], handed);
  assert.deepEqual([asked.paths, asked.pageLimitMs, asked.mostMs], [["/a", "/b"], INVENTORY_LIMITS.pageMs, INVENTORY_LIMITS.totalMs]);
  // Every page of it says how many of its texts were left out for holding a value of the journey's: none, of a page not taken.
  const taken = { title: "Account", elements: [element("a", { nearbyText: "Balance" })], truncated: false, skippedAmbiguous: 0, skippedWithDigits: 0, skippedUnaddressable: 0, skippedJourneyValue: 0 };
  assert.deepEqual(asked.assemble([{ taken, otherHostBlocked: false }, { stopped: "time-ran-out", notReached: true }]), assembled(base.origin, counted.pages, INVENTORY_LIMITS.totalBytes, handed));
  // A page of which nothing came back is the engine's error, and is said to be: nothing is made up for it.
  assert.equal(asked.assemble([{ taken, otherHostBlocked: false }]).pages[1]!.notTaken, "engine-error");
});

/** A page as the runner hands one to be looked at, made here: it hands back `answer`, and its finder finds every locator once, where it was said to be. */
const pageHanding = (answer: unknown, journeyValueIn?: (text: string) => boolean): PageLooked => ({ ask: async () => answer, finds: async () => "one-there", ...(journeyValueIn === undefined ? {} : { journeyValueIn }) });
const said = (change: Record<string, unknown>) => ({ place: "1", kind: "other", marks: [], role: "", name: "", secret: false, valuePlace: false, read: "", own: "", near: [], ...change });

test("a journey's values are compared as letters and digits only, in one form and case, as typed and with their numbers as the file writes them; a short one as whole words", () => {
  assert.equal(comparedForm("  JANE\n​Fixture  "), "janefixture");
  assert.equal(comparedForm("Ｊａｎｅ　Ｆｉｘｔｕｒｅ"), "janefixture");
  assert.equal(comparedForm("Jane | Fixture"), comparedForm("jane.fixture"));
  assert.equal(comparedForm("STRASSE"), comparedForm("Straße"));
  assert.equal(comparedForm("İSTANBUL"), "istanbul");
  assert.equal(numbersWritten("Flat 4 Rose Street, 1,284 and Ⅷ"), "Flat # Rose Street, # and #");
  const test = journeyValueTest(["Jane Fixture", "jane.fixture@example.test", "Amy", "ab12", "Kq7x", "istanbul", "12345", "!!"])!;
  // Separators between the letters, and none at all; any case; any form of the same letters.
  for (const separator of ["", " ", "\n", "\u00a0", " | ", "\u200b", ".", "-", "\t \t", "\u2028"]) {
    for (const text of [`Jane${separator}Fixture`, `JANE${separator}FIXTURE`, `jane${separator}fixture`, `Signed in as jAnE${separator}fIxTuRe, welcome`]) assert.equal(test(text), true, JSON.stringify(text));
  }
  // A part of a value between characters that are not letters or digits, three characters or more, as a whole
  // word ("example", "test", "fixture"); six or more, anywhere too. A piece of one inside a word is not looked for:
  // the margin is what keeps such a piece from being written.
  for (const text of ["re@example.test", "an example", "TEST", "fixture-free", "Fixtures", "the jane way"]) assert.equal(test(text), true, text);
  for (const text of ["ure@exam", "testing", "janet", "xamp"]) assert.equal(test(text), false, text);
  assert.equal(test("Ｊａｎｅ Ｆｉｘｔｕｒｅ"), true);
  assert.equal(test("i̇stanbul and İSTANBUL"), true);
  // A short one: as whole words, joined or not, never inside a word.
  for (const text of ["Amy", "Hi, AMY!", "A my", "Am​y", "(amy)"]) assert.equal(test(text), true, text);
  for (const text of ["Amyloid", "Tammy", "dreamy days"]) assert.equal(test(text), false, text);
  // With digits: as typed, and as the file writes it ("ab#", "Kq#x"), which is short: as whole words. ("KQ 31 X" is
  // neither, and is found once it is written, as "KQ # X": what is written is tested too.)
  for (const text of ["ab12", "AB12", "code ab12 here", "ab #", "AB 99", "ab#", "Kq7x", "Kq#x", "KQ # X", "kq x"]) assert.equal(test(text), true, text);
  for (const text of ["abc", "lab 13", "kqxz"]) assert.equal(test(text), false, text);
  // A value, or a part of one, that is nothing but numbers is not looked for: the file writes none, only "#". Nor
  // is a value with no letter or digit.
  for (const text of ["Order 12345", "12345", "Total 12 345"]) assert.equal(test(text), false, text);
  assert.equal(journeyValueTest(["0", "42", "100", "٤٢", "Ⅻ", "一二"])!("0 items, 42 left, 100%, ٤٢, 一二"), false);
  assert.equal(journeyValueTest(["Unit 42"])!("Unit 7"), true, "a value's words are looked for, its numbers are not");
  assert.equal(journeyValueTest(["42-100", "7 500,25"])!("42 to 100, then 42-100 and 7 500,25"), false);
  assert.equal(test("!!"), false);
  assert.equal(test(""), false);
  // A value longer than the longest that can be held against a page's text gives no test at all.
  assert.equal(journeyValueTest(["x".repeat(JOURNEY_VALUE_LONGEST)]) === undefined, false);
  assert.equal(journeyValueTest(["x".repeat(JOURNEY_VALUE_LONGEST + 1)]), undefined);
  assert.equal(JOURNEY_VALUE_WITHIN_WORDS, 4);
  assert.ok(JOURNEY_TEXT_MARGIN >= 2 * JOURNEY_VALUE_LONGEST);
});

test("after a journey, nothing that holds a value the journey used is listed, however its case, its spacing or its form differs, alone or split between two texts: it is left out and counted, and the title is blanked", async () => {
  // What the check holds: the values of its fixture's answer and what it typed. The page is handed a test of them, and never them.
  const used = ["jane.fixture@example.test", "Jane Fixture", "gift  WRAP please", "Flat 4 Rose Street", "ab"];
  const journeyValueIn = journeyValueTest(used)!;
  const answer = {
    title: "Jane   FIXTURE — your account",
    more: false,
    candidates: [
      said({ place: "1", marks: ["thanks"], own: "Thank you", near: ["Your purchase"] }),
      // In the words near it, in another case.
      said({ place: "2", kind: "button", role: "button", name: "Sign out", near: ["Signed in as JANE.Fixture@Example.TEST"] }),
      // In its own words, with other spacing.
      said({ place: "3", marks: ["who"], own: "Jane\n   Fixture" }),
      // In its accessible name, in another form of the same letters.
      said({ place: "4", kind: "button", role: "button", name: "Ｊａｎｅ Ｆｉｘｔｕｒｅ" }),
      // In its test id.
      said({ place: "5", marks: ["Jane.Fixture@example.test"], own: "Mail" }),
      // What was typed, as the page shows it.
      said({ place: "6", marks: ["note"], own: "Gift wrap   please" }),
      // Hidden by a word that looks like a token, which the inventory would take out.
      said({ place: "7", marks: ["hidden"], own: "Jane x9y8z7w6v5 Fixture" }),
      // With a number in it, which the inventory writes as "#".
      said({ place: "8", marks: ["address"], own: "FLAT 4 Rose Street" }),
      // Split between two texts near it: each alone holds no value, together they do.
      said({ place: "9", marks: ["split"], own: "Profile", near: ["Jane", "Fixture"] }),
      // Joined with no space at all, as two text nodes are.
      said({ place: "10", marks: ["joined"], own: "JaneFixture" }),
      // Beyond what is kept of a text near it, from its end: the part that is kept holds no value, what was handed back does.
      said({ place: "11", marks: ["edge"], own: "Continue", near: [[-80, `jane.fixture@example.test, thank you, it will be at your door shortly and well wrapped`]] }),
      // A short value, as a whole word.
      said({ place: "12", marks: ["plan"], own: "Plan ab", near: ["Plan"] }),
      // And inside a word, where it is no matter.
      said({ place: "13", marks: ["about"], own: "About this", near: ["Lab notes"] }),
      // What the page wrote as its role, before it was cut to one word.
      said({ place: "14", kind: "button", role: "jane", roleText: "jane fixture", name: "Open" }),
    ],
  };
  const asked = afterJourneyInventory("https://app.example", ["/me"], JOURNEY);
  const questions: unknown[][] = [];
  const page: PageLooked = { ...pageHanding(answer, journeyValueIn), ask: async (...values) => (questions.push(values.slice(1)), answer) };
  const taken = await asked.look(page);
  const inventory: PageInventory = asked.assemble([{ taken, otherHostBlocked: false }]);
  const [listed] = inventory.pages;
  assert.deepEqual(listed!.elements.map((one) => (one.locator.by === "testid" ? one.locator.value : one.locator.name)), ["about", "thanks"]);
  assert.equal(listed!.title, "");
  // Twelve elements and the title.
  assert.equal(listed!.skippedJourneyValue, 13);
  assert.equal(inventory.sha256, pageInventorySha256(inventory));
  // None of it is anywhere in the file, in any case or spacing: not in a locator, a title or a text.
  const file = JSON.stringify(inventory);
  for (const value of [/jane\W*fixture/i, /example\W*test/i, /gift\W*wrap/i, /rose\W*street/i]) assert.doesNotMatch(file, value);
  // (Of what pages wrote: the origin is the target's, and "app.example" holds a part of the email's domain.)
  assert.equal(journeyValueIn(JSON.stringify(inventory.pages)), false);
  // The page was asked with numbers only, the margin among them: nothing of a value is handed to it.
  assert.deepEqual(questions, [[SECRET_FIELDS, INVENTORY_LIMITS.candidates, INVENTORY_LIMITS.visited, INVENTORY_LIMITS.collectMs, JOURNEY_TEXT_MARGIN]]);

  // Without the test, a page after a journey gives nothing: it is never listed unfiltered.
  await assert.rejects(asked.look(pageHanding(answer)));
});

test("what the page hands back of a text near an element is cut here, after the test, to what is kept of it: from its start, or from its end", () => {
  const margin = JOURNEY_TEXT_MARGIN;
  const before = `${"o".repeat(600)} last words`;
  const read = candidatesOf({ title: "", more: false, candidates: [said({ near: [[-80, before.slice(-(80 + margin))], [120, "h".repeat(120 + margin)], [200, "s".repeat(200 + margin + 1)], [0, "none"], [201, "x"], "plain"], own: "w".repeat(200 + margin), name: "n".repeat(200 + margin) })] }, margin)!;
  const [one] = read.candidates;
  // Kept: the last 80 of the first, the first 120 of the second; the third is longer than was asked for and is dropped, as are a nothing and a length a page does not keep to.
  assert.deepEqual(one!.near, [before.slice(-80).trim(), "h".repeat(120), "plain"]);
  assert.deepEqual([one!.own.length, one!.name.length], [200, 200]);
  // What was handed back is there whole for the test.
  assert.ok(one!.widened.includes(before.slice(-(80 + margin))));
  assert.ok(one!.widened.includes("w".repeat(200 + margin)));
  // Without a margin, no more than is kept is taken.
  assert.deepEqual(candidatesOf({ title: "", more: false, candidates: [said({ near: [[-80, before.slice(-(80 + margin))]] })] })!.candidates[0]!.near, []);
});

test("the paths of an inventory after a journey are held to the rule for any inventory's, at the most pages there are", () => {
  assert.deepEqual(afterJourneyProblems(["/account", "/checkout"]), []);
  assert.deepEqual(afterJourneyProblems(Array.from({ length: INVENTORY_LIMITS.pages }, (_, index) => `/p${"abcdefghijklmnopqrstuvwxyz"[index]}`)), []);
  const refused: unknown[] = [[], undefined, "/account", [""], ["account"], ["https://evil.example/x"], ["//evil.example/x"], ["/a?b=1"], ["/a#b"], ["/a", "/a"], [7], Array.from({ length: INVENTORY_LIMITS.pages + 1 }, (_, index) => `/p${index}`)];
  for (const paths of refused) assert.ok(afterJourneyProblems(paths).length > 0, JSON.stringify(paths));
  assert.match(afterJourneyProblems(Array.from({ length: INVENTORY_LIMITS.pages + 1 }, (_, index) => `/p${index}`)).join("\n"), /more paths are given than the most pages \(20\)/);
  // Which path is wrong is said by its place, not by the path.
  assert.ok(afterJourneyProblems(["/fine", "/secret-7c1f?token=x"]).every((problem) => !problem.includes("secret") && !problem.includes("token=")));
});

test("an inventory holds no more than its size, and a page that was cut says so", () => {
  const many = Array.from({ length: 50 }, (_, index) => element(`e-${"abcdefghij"[index % 10]}${"abcdefghij"[Math.floor(index / 10)]}`, { nearbyText: "w".repeat(100) }));
  const size = Buffer.byteLength(JSON.stringify(many[0]), "utf8");
  const cut = assembled("https://app.example", [page("/a", many), page("/b", many), page("/c", many)], size * 60);
  assert.deepEqual(cut.pages.map((listed) => [listed.elements.length, listed.truncated]), [[50, false], [10, true], [0, true]]);
  assert.ok(Buffer.byteLength(JSON.stringify(cut.pages.flatMap((listed) => listed.elements)), "utf8") <= size * 60 + 200);
  // A page that was already cut stays cut.
  assert.equal(assembled("https://app.example", [page("/a", [], { truncated: true })]).pages[0]!.truncated, true);
});

// ---- what is refused before anything is started -------------------------------------

const asked = (change: Record<string, unknown> = {}) => ({ target: "https://app.example", paths: ["/", "/account"], maxPages: 5, maxElementsPerPage: 50, ...change }) as Parameters<typeof inventoryPages>[0];
const problemsOf = (change: Record<string, unknown>) => {
  const read = inventoryInputProblems(asked(change));
  return "problems" in read ? read.problems : [];
};

test("a target is admitted by the rule for a remote run's target: a host name, never an address, and this machine only by name and only when allowed", () => {
  assert.deepEqual(inventoryInputProblems(asked()), { origin: "https://app.example", maxPages: 5, maxElementsPerPage: 50 });
  assert.deepEqual(inventoryInputProblems(asked({ target: "https://app.example:8443/" })), { origin: "https://app.example:8443", maxPages: 5, maxElementsPerPage: 50 });
  for (const target of ["http://127.0.0.1:3000", "http://10.0.0.5", "http://[::1]:3000", "http://localhost:3000", "http://app.localhost", "http://db.localdomain", "https://user:secret@app.example", "ftp://app.example", "file:///etc/passwd", "javascript:alert(1)", "app.example", "", "https://app.example/path", "https://app.example/?q=1", "https://app.example/#x", "https://APP.example", 7, undefined]) {
    assert.ok(problemsOf({ target }).length > 0, String(target));
  }
  // This machine, by its one name, when asked for; and nothing else of this machine then either.
  assert.deepEqual(inventoryInputProblems(asked({ target: "http://localhost:3000", allowLocalTarget: true })), { origin: "http://localhost:3000", maxPages: 5, maxElementsPerPage: 50 });
  for (const target of ["http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost:3000", "http://0.0.0.0"]) assert.ok(problemsOf({ target, allowLocalTarget: true }).length > 0, target);
  for (const allowLocalTarget of ["true", 1, {}]) assert.ok(problemsOf({ target: "http://localhost:3000", allowLocalTarget }).length > 0);
});

test("a path is held to the rule for a path of a binding, and which one is wrong is said by its place, not by the path", () => {
  for (const paths of [["/"], ["/account"], ["/a/b-c_d.e"], ["/~x"]]) assert.deepEqual(problemsOf({ paths }), [], paths[0]);
  const bad = ["", "account", "/a?b=1", "/a#b", "/a/../b", "/a/./b", "//other.example/a", "/a//b", "/a\\b", "/a%20b", "/café", "/a b", "/a​b", "/a\nb", "https://other.example/a", `/${"a".repeat(500)}`, 7, null, {}];
  for (const one of bad) {
    const problems = problemsOf({ paths: ["/fine", one] });
    assert.ok(problems.length > 0, String(one));
    for (const problem of problems) {
      assert.match(problem, /^path 2 /);
      if (typeof one === "string" && one.length > 3) assert.ok(!problem.includes(one), "the refusal repeats the path");
    }
  }
  assert.ok(problemsOf({ paths: [] }).length > 0);
  assert.ok(problemsOf({ paths: "/a,/b" }).length > 0);
  assert.ok(problemsOf({ paths: ["/a", "/a"] }).some((problem) => /more than once/.test(problem)));
});

test("no page is left out without a word: more paths than the most pages is refused, and the limits cannot be raised", () => {
  assert.ok(problemsOf({ paths: ["/a", "/b", "/c"], maxPages: 2 }).some((problem) => /more paths/.test(problem)));
  assert.deepEqual(inventoryInputProblems(asked({ maxPages: 1_000, maxElementsPerPage: 1_000_000 })), { origin: "https://app.example", maxPages: INVENTORY_LIMITS.pages, maxElementsPerPage: INVENTORY_LIMITS.elementsPerPage });
  assert.ok(problemsOf({ paths: Array.from({ length: INVENTORY_LIMITS.pages + 1 }, (_, index) => `/${"abcdefghijklmnopqrstuvwxyz"[index]}`), maxPages: 1_000 }).length > 0);
  // The time for the whole: left out it is the limit, and what is given is a whole number of seconds.
  assert.deepEqual(inventoryInputProblems(asked({ maxSeconds: 30 })), { origin: "https://app.example", maxPages: 5, maxElementsPerPage: 50 });
  for (const odd of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "5", null]) assert.ok(problemsOf({ maxSeconds: odd }).length > 0, String(odd));
  for (const odd of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "5", undefined]) {
    assert.ok(problemsOf({ maxPages: odd }).length > 0, String(odd));
    assert.ok(problemsOf({ maxElementsPerPage: odd }).length > 0, String(odd));
  }
});

test("what is refused for what was asked starts nothing, and the refusal has one shape", async () => {
  for (const change of [{ target: "http://127.0.0.1:9" }, { paths: ["/a?b"] }, { paths: [] }, { maxPages: 0 }, { target: "http://localhost:9" }]) {
    const refused = await inventoryPages(asked(change));
    assert.ok("refused" in refused && refused.refused === "input-not-accepted" && refused.problems.length > 0 && refused.problems.every((problem) => typeof problem === "string"), JSON.stringify(change));
    assert.deepEqual(Object.keys(refused).sort(), ["problems", "refused"]);
  }
  for (const odd of [undefined, null, "text", 7]) {
    const refused = await inventoryPages(odd as unknown as Parameters<typeof inventoryPages>[0]);
    assert.ok("refused" in refused && refused.refused === "input-not-accepted");
  }
});

// ---- the command ----------------------------------------------------------------

const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "cli.ts"), "inventory", ...args], { encoding: "utf8", cwd: path.join(here, ".."), timeout: 60_000 });

test("the command refuses what it cannot take before anything is started, with status 2, and writes over nothing", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "rp-inv-"));
  try {
    const out = path.join(directory, "inventory.json");
    const missing = cli("--target", "https://app.example");
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Missing: --paths, --out/);
    // A target that is an address, or this machine without being asked for by name: refused, and no file.
    for (const target of ["http://127.0.0.1:9", "http://localhost:9"]) {
      const refused = cli("--target", target, "--paths", "/sensitive-place", "--out", out);
      assert.equal(refused.status, 2, refused.stderr);
      assert.match(refused.stderr, /The inventory was refused/);
      assert.ok(!existsSync(out));
      assert.ok(!`${refused.stdout}${refused.stderr}`.includes("sensitive-place"), "a path was printed");
    }
    const badPath = cli("--target", "https://app.example", "--paths", "/fine,/sensitive-place?token=1", "--out", out);
    assert.equal(badPath.status, 2);
    assert.match(badPath.stderr, /path 2 /);
    assert.ok(!`${badPath.stdout}${badPath.stderr}`.includes("sensitive-place"));
    for (const flag of ["--max-pages", "--max-elements", "--max-seconds"]) assert.equal(cli("--target", "https://app.example", "--paths", "/", "--out", out, flag, "many").status, 2, flag);
    // Nowhere to write it: found out first.
    const nowhere = cli("--target", "https://app.example", "--paths", "/", "--out", path.join(directory, "missing", "inventory.json"));
    assert.equal(nowhere.status, 2);
    assert.match(nowhere.stderr, /directory is not there/);
    // A file that is there is not written over, and nothing is asked of anything first.
    writeFileSync(out, "kept");
    const over = cli("--target", "https://app.example", "--paths", "/", "--out", out);
    assert.equal(over.status, 2);
    assert.match(over.stderr, /already there/);
    assert.equal(readFileSync(out, "utf8"), "kept");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ---- what the file is and is not ---------------------------------------------------

test("the inventory presses, types and sends nothing, calls no model, and writes and says nothing itself", () => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // What runs in the page reads. Nothing in it acts on an element, sends an event, or reads what a field holds.
  const inPage = /const COLLECT = `([\s\S]*?)`;/.exec(source)?.[1] ?? "";
  assert.ok(inPage.length > 1_000 && (source.match(/`function \(/g) ?? []).length === 1, "one function is run in a page, and this test has it");
  assert.doesNotMatch(inPage, /\.click\(|\.focus\(|\.submit\(|\.requestSubmit\(|dispatchEvent|\.fill\(|\.type\(|\.press\(|\.check\(|\.select(Option)?\(|scrollIntoView|\.value\b|\.checked\b|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|\.open\(|location\s*=|\.assign\(|\.replace\(\s*["'`]http|setAttribute|innerHTML|\beval\(|new Function|cookie|localStorage|sessionStorage/);
  // And it takes no text but through the one function that takes text nodes that are drawn: nothing in it asks
  // an element for all the text under it, which would bring what a field holds, a script or hidden text with it.
  // (`innerText` is asked for once, by the browser's own getter, to tell a number from words: it is kept nowhere.)
  assert.doesNotMatch(inPage, /textContent|innerHTML|outerHTML|outerText|nodeValue|wholeText|\.text\b|\.labels\b|defaultValue|\.selectedOptions|\.options\b/);
  assert.equal((inPage.match(/innerText/g) ?? []).length, 1);
  assert.equal((inPage.match(/dataOf\(/g) ?? []).length, 1, "text is read from a text node in one place");
  // Nothing is asked of a node by a property of its own, which a form or a document answers for with an element of that name.
  assert.doesNotMatch(inPage, /\b(el|at|node|cell|row|table|label|previous|parent|doc|document|this)\.(getAttribute|hasAttribute|matches|closest|querySelector(All)?|getBoundingClientRect|parentNode|parentElement|previousSibling|previousElementSibling|firstElementChild|children|attributes|localName|nodeType|getElementById|createTreeWalker|createRange|title|documentElement|cells|rows|tHead|cellIndex|multiple|size|id)\b/);
  // It has no browser of its own and names none: pages are opened for it by the one part that has the browser.
  assert.doesNotMatch(code, /from "playwright"|chromium|newContext|newPage|\.goto\(|launch/);
  assert.deepEqual(code.match(/^import .*$/gm), [
    'import { SECRET_FIELDS } from "../execute/capture.ts";',
    'import { CHECK_LIMITS, readStrictNumber, staticPathProblems, UNSEEN_IN_TEXT, type PageLooked, type UnverifiedReason } from "./check.ts";',
    'import { readPagesProtected, type ProtectedRefusal } from "./protected-check.ts";',
    'import { JOURNEY_TEXT_MARGIN, NUMERAL, NUMBERS } from "./journey-values.ts";',
    'import { admitRemoteRun, REMOTE_REQUEST_VERSION, RemoteRequestRefused, sha256Hex } from "./request.ts";',
  ]);
  assert.doesNotMatch(code, /drivers\/|Driver\b|anthropic|claude|model/i);
  assert.doesNotMatch(code, /console\.|writeFile|appendFile|createWriteStream|process\.std(out|err)/);
  // And nothing in it speaks of a verdict or of trust.
  assert.doesNotMatch(code, /verdict|trusted|verified["']|["']failed["']|["']passed["']/i);
});

test("no run and no other part of the engine takes an inventory: the command does, and a remote run only when told to after a journey", () => {
  const src = path.join(here, "..", "src");
  const files = (spawnSync("find", [src, "-type", "f", "-name", "*.ts"], { encoding: "utf8" }).stdout || "").split("\n").filter(Boolean);
  assert.ok(files.length > 20);
  const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // (In their code: the two parts that open pages for it say so in their notes, and take nothing from it.)
  const naming = /inventory\.ts|inventoryPages|PageInventory|pageInventorySha256|afterJourneyInventory|afterJourneyProblems/;
  const users = files.filter((file) => !file.endsWith(path.join("remote", "inventory.ts")) && naming.test(code(file))).map((file) => path.relative(src, file));
  assert.deepEqual(users.sort(), ["cli.ts", "draft/model-proposer.ts", "remote/run.ts"]);
  // A remote run takes one only when told to, after one approved check's journey: these are its lines that name
  // the inventory, and no others. It refuses paths by the inventory's own rule before anything is carried out,
  // and hands what was read to the inventory to put together, after the record and the result are written.
  assert.deepEqual(code(path.join(src, "remote", "run.ts")).split("\n").map((line) => line.trim()).filter((line) => naming.test(line)), [
    'import { afterJourneyInventory, afterJourneyProblems, type PageInventory } from "./inventory.ts";',
    "inventoryAfter?: { readonly bindingId: string; readonly paths: readonly string[]; readonly taken: (inventory: PageInventory | { readonly notTaken: InventoryNotTaken }) => void };",
    "...afterJourneyProblems(options.inventoryAfter.paths).map((problem) => `the inventory after the journey: ${problem}`),",
    "const inventory = afterJourney === undefined || options.inventoryAfter === undefined ? undefined : afterJourneyInventory(new URL(baseUrl).origin, options.inventoryAfter.paths, { runId: request.runId, ...afterJourney });",
  ]);
  // The model proposer reads an inventory it is given, and takes none: it checks the hash, and masks the words
  // again, with the inventory's own pure helpers, and imports nothing else of it.
  const proposer = readFileSync(path.join(src, "draft", "model-proposer.ts"), "utf8");
  assert.deepEqual(proposer.match(/^import .*inventory\.ts";$/gm), ['import { listable, pageInventorySha256, pageText } from "../remote/inventory.ts";']);
  assert.doesNotMatch(proposer, /inventoryPages|readPagesProtected|PageLooked/);
});
