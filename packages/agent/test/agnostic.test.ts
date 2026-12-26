import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fillTemplate } from "../src/env.ts";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

// Vocabulary, routes and selectors of the demonstration applications. None of
// it may appear in the agent: what it knows about an application has to come
// from the ticket, the manifest and the application itself. Extend this list
// whenever a demonstration application is added.
//
// "approve" used to be on this list for the time-off application. It was
// taken off when the agent gained its own, unrelated use of the word: the
// approval of requirement changes by a requirement owner.
//
// The second group is for the first application that was not written for
// this project (a project-management tool in PHP): its name, its nouns, and
// the names of its controllers and form dialogs.
//
// "column" was on the second group, as that tool's word for a stage of work.
// It was taken off when the agent gained its own, unrelated use of the word:
// the column of a table, by whose header a cell is identified.
const APPLICATION_TERMS =
  /\b(loyalty|cart|checkout|customers?|products?|orders?|payments?|welcome|shop|points|employees?|managers?|time-?off|leave requests?)\b|(?<!\/rest)\/api\/|\/login|data-testid|\b(kanban|kanboard|swimlanes?|boards?|subtasks?|php)\b|controller=|modal-content|csrf_token/i;

// "payment" and "order" are allowed in one file only, execute/safeguards.ts,
// with the owner's approval of 13 December 2026. The generic safeguards must
// recognise real-payment and pay-button wording on any website, to stop before
// a real payment, so there these words are the safeguard's subject, not an
// application's vocabulary. In that file "payment" is allowed in any form on
// any line, and "order" only on the line that defines the pay-button pattern
// (PAYS). Every other term on those lines is still refused, and every other
// file keeps the whole list.
const SAFEGUARDS = path.join("execute", "safeguards.ts");
const PAYMENT_WORDS = /\bpayments?\b/gi;
const ORDER_WORDS = /\borders?\b/gi;
/** The safeguards' pay-button pattern, found by what its line holds, not by its number. */
const PAY_BUTTONS = /^const PAYS = \//;

// "order" and "cart" are allowed on one line of agent/press.ts as well, with the
// owner's approval of 26 December 2026: the pattern of what a control may set off
// (ACTS), by which a press on a control that says nothing in words is held back.
const PRESS = path.join("agent", "press.ts");
const ACTS_LINE = /^export const ACTS = \//;
const ACTS_WORDS = /\b(?:orders?|cart)\b/gi;

// agent/ruled-out.ts reads what a person's instructions rule out ("do not place
// an order", "leave the basket alone") on any website. The words for it are its
// subject, and are allowed in it on any line, with the owner's approval of
// 26 December 2026. Routes, selectors and every other term are still refused.
const RULED_OUT = path.join("agent", "ruled-out.ts");
const RULED_OUT_WORDS = /\b(?:orders?|payments?|cart|checkout|products?|shop|customers?|managers?)\b/gi;

/** A line of the agent's source as the vocabulary check reads it: without the words allowed there. */
function checked(file: string, line: string): string {
  if (file === PRESS && ACTS_LINE.test(line)) return line.replace(ACTS_WORDS, " ");
  if (file === RULED_OUT) return line.replace(RULED_OUT_WORDS, " ");
  if (file !== SAFEGUARDS) return line;
  const read = line.replace(PAYMENT_WORDS, " ");
  return PAY_BUTTONS.test(line) ? read.replace(ORDER_WORDS, " ") : read;
}

test("agent source contains no application-specific vocabulary, routes or selectors", async () => {
  const files = (await readdir(SRC, { recursive: true })).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 5);
  for (const file of files) {
    const lines = (await readFile(path.join(SRC, file), "utf8")).split("\n");
    lines.forEach((line, i) => {
      assert.doesNotMatch(checked(file, line), APPLICATION_TERMS, `${file}:${i + 1}`);
    });
  }
});

test("the words allowed in the safeguards are allowed there alone, and nothing else with them", async () => {
  const flagged = (file: string, line: string) => APPLICATION_TERMS.test(checked(file, line));
  const payButtons = String.raw`const PAYS = /^\s*(place\s+(your\s+|my\s+)?order|submit\s+(order|payment))\b/i;`;
  // In the safeguards: "payment" in any form on any line, and "order" on the pay-button pattern.
  for (const line of [`  "real-payment": "a real payment would be needed",`, "// Payments are refused.", "const PAYMENT = /payments/;", payButtons]) {
    assert.equal(flagged(SAFEGUARDS, line), false, line);
  }
  // "order" on any other line of the safeguards, and any other term on any of its lines, are still refused.
  for (const line of ["// the order of the steps", "const ORDERS = /orders?/;", "  // place your order", "a payment at checkout", `${payButtons} // shop`, "const PAY = /place order/i;"]) {
    assert.equal(flagged(SAFEGUARDS, line), true, line);
  }
  // In every other file, both words are refused, on any line, the pay-button pattern's among them.
  for (const file of [path.join("execute", "run.ts"), path.join("remote", "safeguard.ts"), "safeguards.ts", path.join("other", "execute", "safeguards.ts")]) {
    for (const line of [`  "real-payment": "a real payment would be needed",`, "const payment = true;", payButtons]) {
      assert.equal(flagged(file, line), true, `${file}: ${line}`);
    }
  }
  // The pay-button pattern is one line of the safeguards, and the line the exemption is for.
  const lines = (await readFile(path.join(SRC, SAFEGUARDS), "utf8")).split("\n").filter((line) => PAY_BUTTONS.test(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /\borders?\b/i);
});

test("the words allowed in the pattern of what a control may set off are allowed on that line alone, and nothing else with them", async () => {
  const flagged = (file: string, line: string) => APPLICATION_TERMS.test(checked(file, line));
  const acts = "export const ACTS = /order|buy|cart|delet/i;";
  assert.equal(flagged(PRESS, acts), false);
  for (const line of ["// the order of the steps", "const CART = /cart/;", "export const ACTS = /checkout/i;", `${acts} // shop`]) assert.equal(flagged(PRESS, line), true, line);
  for (const file of ["press.ts", path.join("agent", "browser.ts"), SAFEGUARDS]) assert.equal(flagged(file, acts), true, file);
  assert.equal((await readFile(path.join(SRC, PRESS), "utf8")).split("\n").filter((line) => ACTS_LINE.test(line)).length, 1);
});

test("the words for what instructions rule out are allowed in the file that reads them alone, and no route or selector with them", () => {
  const flagged = (file: string, line: string) => APPLICATION_TERMS.test(checked(file, line));
  for (const line of ["const ORDERS = /orders?|payments?/;", "// Do not go to the checkout, and leave the cart alone.", "// the shop's customers"]) {
    assert.equal(flagged(RULED_OUT, line), false, line);
    for (const file of ["ruled-out.ts", path.join("agent", "browser.ts"), path.join("agent", "brief.ts")]) assert.equal(flagged(file, line), true, `${file}: ${line}`);
  }
  for (const line of ["fetch('/api/orders')", "open('/login')", "[data-testid=cart]", "loyalty points", "the kanban board"]) assert.equal(flagged(RULED_OUT, line), true, line);
});

test("fixture bodies are templates owned by the application's manifest", () => {
  assert.deepEqual(fillTemplate({ user: { handle: "u-{{key}}" }, tags: ["{{key}}"], n: 1 }, "sc-1-a"), {
    user: { handle: "u-sc-1-a" },
    tags: ["sc-1-a"],
    n: 1,
  });
  assert.equal(fillTemplate(undefined, "k"), undefined);
});
