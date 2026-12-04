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
// What it does not do: a test id is the application's own name for an element, and its shape cannot say whether an
// application built it from a customer's details (`order-jane`). Test ids are kept because the application's
// authors write them; synthetic data only is approved (docs/design/DRAFTED-CHECKS.md).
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

/** Whether a locator of a page read signed in may be shown: a test id of the validated shape, or a role of the list named by words of the criteria text only. (The inventory's own rule, `listable`, holds as well where it is shown.) */
export function shownLocator(locator: Locator, words: ReadonlySet<string>): boolean {
  if (locator.by === "testid") return TEST_ID.test(locator.value);
  return SHOWN_ROLES.includes(locator.role) && locator.name.length <= NAME_LENGTH && NAME_OF_WORDS.test(locator.name) && wordsOf(locator.name).every((word) => words.has(word));
}

/** A text as it may be shown of a page read signed in: its words that are words of the criteria text, lower-cased, in their order; nothing else. */
export function criteriaWordsIn(text: string, words: ReadonlySet<string>): string {
  return wordsOf(text)
    .filter((word) => words.has(word))
    .join(" ");
}
