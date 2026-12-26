// The made-up accounts of a functional test. They are made once, for the whole test, so that one signed up in one
// browser can sign in in the next. The agent is given their placeholders, and never a value: the real one is put in as
// something is entered into a field, before the safeguards read what the field would hold.
import type { ElementHandle } from "playwright";
import { ask } from "../execute/apart.ts";
import { WRITE_LIMITS } from "../execute/safeguards.ts";
import type { Session } from "../execute/tools.ts";
import { newIdentity, type NewIdentity } from "../test-accounts.ts";
import type { RuledOut } from "./ruled-out.ts";

export type Account = NewIdentity & { readonly alias: string };

/**
 * What a functional test has beside a read-only one's limits: its accounts (none where the manifest allows none), the
 * person's instructions, for what of them may not be entered, and what those rule out of all it could otherwise send.
 */
export type Functional = { readonly accounts: readonly Account[]; readonly instructions: string; readonly ruledOut?: readonly RuledOut[] };

/** As many as a run may make. Made whether or not the test comes to use them: an account is one only once a website is given it. */
export const madeUpAccounts = (count: number = WRITE_LIMITS.accounts): Account[] => Array.from({ length: count }, (_, index) => ({ alias: `account${index + 1}`, ...newIdentity() }));

const FIELDS = ["name", "email", "password"] as const;
/** The name the agent has for a value of an account. */
export const placeholderOf = (account: Pick<Account, "alias">, field: (typeof FIELDS)[number]): string => `{{secret:${account.alias}.${field}}}`;
/** Such a name, wherever it stands in a text. */
const PLACEHOLDER = /\{\{\s*secret:\s*([^{}]*?)\s*\}\}/g;

/**
 * Makes the accounts known to a session: its safeguards let their addresses be used, and whatever it tells or records
 * has their values replaced by their placeholders, an address and a password in each form an address, a page or JSON
 * writes them.
 */
export function handTo(session: Session, accounts: readonly Account[]): void {
  for (const { alias, name, email, password } of accounts) {
    session.vault.maskFixtures({ [alias]: { name, email, password } }, { [alias]: ["name", "email"] });
    // As a page may show them: in every encoding, and in capitals.
    for (const [field, value] of [["email", email], ["password", password]] as const) for (const form of [value, value.toUpperCase(), value.toLowerCase()]) session.vault.withhold(`${alias}.${field}`, form);
    session.guard?.issue(email);
  }
  if (accounts.length > 0) session.credentialed = true;
}

/** The accounts as the agent is told of them, before the test: by their placeholders alone. */
export const accountWords = (accounts: readonly Account[]): string[] =>
  accounts.length === 0
    ? ["This test has no accounts. Sign up nowhere, sign in nowhere, and enter no password."]
    : ["The made-up accounts of this test, by their placeholders. None is on the website before you sign up with it:", ...accounts.map((account) => `- ${account.alias}: name ${placeholderOf(account, "name")}, e-mail address ${placeholderOf(account, "email")}, password ${placeholderOf(account, "password")}`)];

/** A text with each placeholder in it replaced by what it stands for. `password`: one of them was a password's. `unknown`: one of them is of no account of this test. */
export function filled(text: string, accounts: readonly Account[]): { text: string; password: boolean; unknown: boolean } {
  let password = false;
  let unknown = false;
  const real = text.replace(PLACEHOLDER, (whole, named: string) => {
    const [alias, field, ...more] = named.split(".");
    const known = FIELDS.find((one) => one === field);
    const account = accounts.find((one) => one.alias === alias);
    if (!account || !known || more.length > 0) {
      unknown = true;
      return whole;
    }
    password ||= known === "password";
    return account[known];
  });
  return { text: real, password, unknown };
}

const listed = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
/** Said of a placeholder that stands for nothing. */
export const noSuchValue = (accounts: readonly Account[]): string =>
  `Not done: this test has no value of that name. Nothing was entered. ${accounts.length === 0 ? "It has no accounts." : `The accounts it has are ${listed(accounts.map(({ alias }) => alias))}, each with a name, an e-mail address and a password.`}`;
export const NOT_A_PASSWORD_FIELD = "Not done: a password goes only into a password field of the website under test, and this is not one. Nothing was entered. If the page shows what is typed there, have it hide it first.";

/** Words that name no password by themselves ("signing in with a wrong password"): only where one is introduced ("the password: test"). */
const ONLY_A_WORD = /^(pass(word|code|phrase)s?|test(ing)?|wrong|incorrect|invalid|bad|false|weak|short|common|simple)$/i;
const REFUSED = "(?:refused|rejected|denied|declined|turned\\s+down|not\\s+(?:accepted|allowed|taken)|invalid|too\\s+(?:short|weak|simple|common|long))(?!\\s+(?:when|if|after|unless|until|once|while|before|only|on|from|in|at)\\b)";
/** What may stand between a password and the word that it is refused, where that is said of it and of nothing else: "abc as the password: it should be". */
const IT_IS = "\\s*(?:as\\s+(?:the\\s+|a\\s+)?password)?\\s*[:,]?\\s*(?:(?:and\\s+)?(?:check|verify|confirm|make\\s+sure|see)\\s+(?:that\\s+)?)?(?:(?:it|this|(?:this|that)\\s+password)\\s+)?(?:(?:should|must|has\\s+to|needs\\s+to|will)\\s+)?(?:is|be|gets)\\s+";
/** What makes a password read as somebody's, whatever is said of it: whose it is, or who signs in with it. */
const SOMEBODYS = /\b(my|our|his|her|their|real|own|actual|correct|right|valid|existing|current|old|former|previous|last|expired|leaked|user\s?names?|admin)\b|@|\b(log|sign)\w*[- ]?in\s+as\b/i;

/** What a sentence says that has something tried or expected. Without it, "abc is refused" is what somebody reports of a password they have. */
const EXPECTED = /\b(should|must|will|shall|needs?\s+to|(has|have|ought)\s+to|expect\w*|check|verify|confirm|make\s+sure|ensure|see\s+(that|whether|if)|try|test\s+(that|whether|if))\b/i;
/** What asks for the cause of a fault, or tells since when, how often or for whom there is one. */
const A_FAULT = /\b(why|find\s+out|broken|since|no\s+longer|any\s?more|yesterday|every(body|one)|sometimes|for\s+(some|many|several|most|certain|a\s+few)(?!\s+(second|minute|hour|day|time)s?))\b/i;

/**
 * Whether the instructions name this password, and in one place at least not as one that the website is to refuse. That
 * is said of it by "the wrong password abc", or by "abc is refused", in a sentence that has it tried or expected. That a
 * password is common or weak says nothing of it: people's are.
 */
function maySomebodyHave(given: string, instructions: string): boolean {
  // One space for each run of them: a search over many takes longer than the test has.
  const password = given.replace(/\s+/g, " ");
  const written = password.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = `(?<![\\p{L}\\p{N}])["'\u201c\u2018]?${written}["'\u201d\u2019]?(?![\\p{L}\\p{N}])`;
  const introduced = new RegExp(`\\bpass(?:word|code|phrase)?\\s*(?:of|:|=${/^(pass|test)/i.test(password) ? "|is" : ""})?\\s*${whole}`, "iu");
  const named = ONLY_A_WORD.test(password) ? introduced : new RegExp(whole, "iu");
  const toBeRefused = new RegExp(`\\b(?:wrong|incorrect|invalid|false)\\s+pass(?:word|code|phrase)\\s*(?:of|like|such\\s+as|:)?\\s*${whole}|${whole}${IT_IS}${REFUSED}\\b`, "iu");
  const sentences = instructions.split(/(?<=[.!?;])\s+|\n/).map((sentence) => sentence.replace(/\s+/g, " "));
  return sentences.some((sentence) => named.test(sentence) && (SOMEBODYS.test(sentence) || A_FAULT.test(sentence) || !EXPECTED.test(sentence) || !toBeRefused.test(sentence)));
}

/** Why a password the agent did not take from an account of the test's is not entered, or nothing where it may be. */
export function passwordNotEntered(text: string, { accounts, instructions }: Functional): string | undefined {
  if (accounts.length === 0) return "Not done: this test has no account of its own, so it enters no password. Nothing was entered.";
  if (text.trim() !== "" && maySomebodyHave(text.trim(), instructions)) return "Not done: that password stands in the instructions, so it may be a real person's, and this test signs in with its own made-up accounts only. Nothing was entered.";
  return undefined;
}

/**
 * Puts a password into a password field of the website, in one go: the field is entered, a key is said to go down, and
 * it is looked at and filled with nothing of the page running in between, so that no page can have it land in a field
 * that shows what it holds. The page hears of one key, as of a phone's keyboard: that there was one, and not which.
 * False where it is no such field by then, and nothing was put anywhere.
 */
export const putPassword = (element: ElementHandle<Element>, value: string, origin: string): Promise<boolean> =>
  ask(
    element,
    (node, { value, origin }) => {
      const key = { key: "Unidentified", keyCode: 229, bubbles: true, cancelable: true, composed: true };
      // Looked at before each: entering a field, and a key in it, is where a page may turn it into another.
      for (const step of ["enter", "key", "fill"] as const) {
        if (!(node instanceof HTMLInputElement) || node.type !== "password" || !node.isConnected || node.disabled || node.readOnly || window.origin !== origin) return false;
        if (step === "enter") node.focus();
        else if (step === "key") node.dispatchEvent(new KeyboardEvent("keydown", key));
        else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
      }
      node.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText" }));
      node.dispatchEvent(new KeyboardEvent("keyup", key));
      node.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    { value, origin },
  );
