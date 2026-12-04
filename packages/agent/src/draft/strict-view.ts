// WHAT A MODEL MAY BE SHOWN OF PAGES READ SIGNED IN: the stricter filter the owner decided on (D1, 4 December 2026,
// docs/MISSION.md): "Permit only validated, non-sensitive test IDs, element roles and permitted words from the
// approved criteria. Do not expose credentials, session tokens, customer details or arbitrary page contents."
//
// An inventory taken after an approved check's journey (`afterJourney`) was read in that journey's signed-in
// browser. Of such an inventory a model is shown, page by page, only:
//   - elements whose locator is a test id of a validated shape (letters, in at most eight parts joined by "-" or
//     "_"), or a role from a fixed list whose accessible name is made only of words of the criteria text;
//   - the element's kind, which the engine decides (number, amount, text, field, button, link);
//   - of its nearby words and of the page's title, only words of the criteria text, lower-cased, in their order.
// Every other element is left out (counted, never described), and every other word is left out (not counted).
// Fields of a secret kind are left out whatever they are named. A number is never shown: the criteria text's own
// numbers reach the model in its lines, not from a page.
//
// What it does not do: a test id an application builds of such words alone is shown whatever it was built from
// (`points-wool-throw-blanket`, of a product's name the criteria text names). Synthetic data only is approved
// (docs/design/DRAFTED-CHECKS.md).
//
// It imports nothing: drafting (propose.ts) holds a model's reply to it, and drafting reaches no file that reads
// pages. The model proposer composes it with the inventory's own rules (`listable`, `pageText`).

/** A locator as an inventory lists one. */
type Locator = { by: "testid"; value: string } | { by: "role"; role: string; name: string };

/** The roles an element may have to be shown by its role: those of controls and of places a value is shown. */
export const SHOWN_ROLES: readonly string[] = Object.freeze([
  "button",
  "link",
  "heading",
  "textbox",
  "searchbox",
  "spinbutton",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "listbox",
  "option",
  "tab",
  "menuitem",
  "cell",
  "row",
  "columnheader",
  "rowheader",
  "status",
  "alert",
  "region",
  "dialog",
  "listitem",
  "term",
  "definition",
]);

/** A test id of a validated shape: ASCII letters only, in one to eight parts joined by "-" or "_", at most 64 characters. */
const TEST_ID = /^(?=.{1,64}$)[A-Za-z]{1,32}(?:[-_][A-Za-z]{1,32}){0,7}$/;

/**
 * Words of an application's interface that a test id may be made of besides the criteria text's own: generic words
 * of controls, of a shop and of an account, and never a word a customer's details would be made of. A test id is
 * shown only if every word of it (split at "-", "_" and where a lower-case letter meets a capital) is one of these or
 * a word of the criteria text. The list only narrows what is shown: a test id built from a name, an email, an address
 * or a token is withheld. Changing it widens or narrows what a model is shown, so it is the owner's to review.
 */
export const TEST_ID_WORDS: ReadonlySet<string> = new Set([
  // Controls and pages.
  "add", "apply", "back", "button", "cancel", "close", "confirm", "continue", "delete", "done", "edit", "field", "form",
  "header", "footer", "link", "list", "menu", "message", "next", "open", "page", "previous", "remove", "row", "save",
  "search", "section", "submit", "summary", "title", "update", "view",
  // An account.
  "account", "email", "login", "logout", "name", "password", "profile", "sign", "signin", "signout", "status", "user",
  // A shop.
  "amount", "balance", "basket", "bonus", "buy", "cart", "checkout", "code", "count", "coupon", "credit", "credited",
  "currency", "date", "delivery", "discount", "earned", "gift", "history", "item", "items", "last", "latest", "line",
  "lines", "loyalty", "new", "number", "order", "orders", "paid", "pay", "payment", "place", "points", "potential",
  "price", "product", "products", "promo", "purchase", "quantity", "receipt", "reward", "rewards", "shipping",
  "subtotal", "tax", "tier", "total", "value", "welcome",
]);

/** The words of a test id, lower-cased: split at "-", "_" and where a lower-case letter meets a capital. */
export function testIdWords(value: string): string[] {
  return value.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().split(/[-_]/);
}
/** The longest accessible name shown. */
const NAME_LENGTH = 80;
/** An accessible name of words only: letters, single spaces, and a hyphen or an apostrophe inside a word. */
const NAME_OF_WORDS = /^\p{L}+(?:[ '’-]\p{L}+)*$/u;

/** The words of a text as they are compared: brought to one form, lower-cased, each a run of letters. */
export function wordsOf(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().split(/[^\p{L}]+/u).filter((word) => word !== "");
}

/** The words of the approved criteria text: the only words of a page read signed in that a model is shown. */
export function criteriaWords(criteriaText: string): ReadonlySet<string> {
  return new Set(wordsOf(criteriaText));
}

/**
 * Whether a locator of a page read signed in may be shown: a test id of the validated shape made only of words of
 * the criteria text and of TEST_ID_WORDS, or a role of the list named only with words of the criteria text, written
 * as they are in one form (NFKC), so that nothing rides on how a name is spelt. (The inventory's own rule,
 * `listable`, holds as well where it is shown.)
 */
export function shownLocator(locator: Locator, words: ReadonlySet<string>): boolean {
  if (locator.by === "testid") return TEST_ID.test(locator.value) && testIdWords(locator.value).every((word) => words.has(word) || TEST_ID_WORDS.has(word));
  return SHOWN_ROLES.includes(locator.role) && locator.name.length <= NAME_LENGTH && locator.name === locator.name.normalize("NFKC") && NAME_OF_WORDS.test(locator.name) && wordsOf(locator.name).every((word) => words.has(word));
}

/** Whether an element of a page read signed in may be shown: never a field of a secret kind, and only by a locator that may be. */
export function shownElement(element: { locator: Locator; secretField: boolean }, words: ReadonlySet<string>): boolean {
  return !element.secretField && shownLocator(element.locator, words);
}

/** A text as it may be shown of a page read signed in: its words that are words of the criteria text, lower-cased, in their order; nothing else. */
export function criteriaWordsIn(text: string, words: ReadonlySet<string>): string {
  return wordsOf(text)
    .filter((word) => words.has(word))
    .join(" ");
}
