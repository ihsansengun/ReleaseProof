// WHAT A MODEL MAY BE SHOWN OF PAGES READ SIGNED IN: the stricter filter the owner decided on (D1, 4 December 2026,
// docs/MISSION.md): "Permit only validated, non-sensitive test IDs, element roles and permitted words from the
// approved criteria." (The decision goes on to name what must never be exposed: see docs/MISSION.md.)
//
// An inventory taken after an approved check's journey (`afterJourney`) was read in that journey's signed-in
// browser. Of such an inventory a model is shown, page by page, only:
//   - elements whose locator is a test id of a validated shape (letters, in at most eight parts joined by "-" or
//     "_") made only of words of the criteria text and of the application's own test-id words, given beside the
//     inventory (`--test-id-words`; not in it, nor in its hash), or a role from a fixed list whose accessible name is made only of words of
//     the criteria text;
//   - the element's kind, which the engine decides (number, amount, text, field, button, link);
//   - of its nearby words and of the page's title, only words of the criteria text, lower-cased, in sequence.
// Every other element is left out, and every other word is left out; neither is counted.
// Fields of a secret kind are left out whatever they are named. A number is never shown: the criteria text's own
// numbers reach the model in its lines, not from a page.
//
// What it does not do: a test id an application builds of such words alone is shown whatever it was built from
// (`amount-blue-lamp`, of an item's name the criteria text names). It is no guarantee that what it shows of any
// application is safe to send: the owner approved one application's list of test-id words, for one controlled
// experiment on synthetic data (docs/design/DRAFTED-CHECKS.md), and nothing more.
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
 * A word an application may give as one of its own test-id words: lower-case ASCII letters, at most 32. Such words
 * are the application's knowledge, not the engine's: they are given beside the inventory (not in it, nor in its hash), from a file the application keeps
 * (`--test-id-words`), and are held to its own test ids by a test of that application. A test id is shown only if
 * every word of it (split at "-", "_" and where a lower-case letter meets a capital) is one of these or a word of the
 * criteria text, so a test id built from a name, an email, an address or a token is withheld. Without such a list,
 * only the criteria text's words make a test id that is shown.
 */
export const TEST_ID_WORD = /^[a-z]{1,32}$/;
/** At most this many test-id words an application may give. */
export const TEST_ID_WORDS_MOST = 64;
const NO_WORDS: ReadonlySet<string> = new Set();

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
 * the criteria text and of the application's test-id words, or a role of the list named only with words of the criteria text, written
 * as they are in one form (NFKC), so that nothing rides on how a name is spelt. (The inventory's own rule,
 * `listable`, holds as well where it is shown.)
 */
export function shownLocator(locator: Locator, words: ReadonlySet<string>, idWords: ReadonlySet<string> = NO_WORDS): boolean {
  if (locator.by === "testid") return TEST_ID.test(locator.value) && testIdWords(locator.value).every((word) => words.has(word) || idWords.has(word));
  return SHOWN_ROLES.includes(locator.role) && locator.name.length <= NAME_LENGTH && locator.name === locator.name.normalize("NFKC") && NAME_OF_WORDS.test(locator.name) && wordsOf(locator.name).every((word) => words.has(word));
}

/** Whether an element of a page read signed in may be shown: never a field of a secret kind, and only by a locator that may be. */
export function shownElement(element: { locator: Locator; secretField: boolean }, words: ReadonlySet<string>, idWords: ReadonlySet<string> = NO_WORDS): boolean {
  return !element.secretField && shownLocator(element.locator, words, idWords);
}

/** A text as it may be shown of a page read signed in: its words that are words of the criteria text, lower-cased, in sequence; nothing else. */
export function criteriaWordsIn(text: string, words: ReadonlySet<string>): string {
  return wordsOf(text)
    .filter((word) => words.has(word))
    .join(" ");
}
