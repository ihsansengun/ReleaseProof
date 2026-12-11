import { randomBytes } from "node:crypto";

/**
 * Test accounts the engine makes up itself, for an application whose manifest allows creating them through its own
 * sign-up (`testAccounts: "sign-up"`, only on a test environment). Nothing here talks to the application: the
 * identity is registered by whoever drives the browser, through the interface a user would use.
 */

/** The fixture type a scenario names to be given a fresh identity to sign up with. */
export const NEW_ACCOUNT = "new-account";

export const NEW_ACCOUNT_DESCRIPTION =
  "A fresh identity (name, email, password) that does not exist in the application yet. Before using it, create the account through the application's own sign-up, as a new user would; say so in the scenario's setup unless signing up is what the scenario tests.";

/** What the browser's driver is told about such an identity, beside its details. */
export const NEW_ACCOUNT_NOTE =
  "This account does not exist yet. Create it through the application's own sign-up with exactly these details, then use it. If the sign-up asks for something not given here, choose a plain made-up value.";

export type NewIdentity = { name: string; email: string; password: string };

const LETTERS = "abcdefghijkmnpqrstuvwxyz";

function word(length: number): string {
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => LETTERS[b % LETTERS.length]).join("");
}

/**
 * A made-up identity no person has: an address at example.com (reserved, RFC 2606, so no mail reaches anyone), and
 * a long random password with a capital, a digit and a symbol, so that common password rules accept it.
 */
export function newIdentity(): NewIdentity {
  const tag = word(10);
  const name = `Test ${tag.charAt(0).toUpperCase()}${tag.slice(1, 6)}`;
  return {
    name,
    email: `releaseproof-${tag}@example.com`,
    password: `Rp-${randomBytes(12).toString("base64url")}-7x`,
  };
}

/** Whether a scenario's fixture type is a made-up identity, under this manifest. */
export const isNewAccount = (type: string, testAccounts: "none" | "sign-up"): boolean => testAccounts === "sign-up" && type === NEW_ACCOUNT;
