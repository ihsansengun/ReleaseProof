// What the instructions rule out that a functional test could otherwise do: filling a basket, signing up, ordering,
// writing to someone, subscribing. In a read-only test the scope refuses every write, so such an instruction needs no
// rule of its own. A functional test may send, so here code reads the instruction and holds it.
//
// As with the other limits code reads (`brief.ts`), it can only tighten a test, a plain instruction arms it, and where the
// same instructions ask for the thing somewhere, code arms nothing: what the agent is told then decides.
import { clausesOf, END, NARROWS, RULES_OUT, STARTS } from "./brief.ts";

export const RULED_OUT = ["basket", "account", "purchase", "message", "newsletter"] as const;
export type RuledOut = (typeof RULED_OUT)[number];

/** Up to a few words between a verb and what it is done to ("add any of the books to the"). */
const SOME = String.raw`(?:[a-z0-9'-]+ ){0,5}`;
/** After "sign up", a list of addresses and not an account. */
const NO_LIST = String.raw`(?! (?:for|to) (?:[a-z'-]+ ){0,3}(?:newsletters?|mailing|updates|offers|e-?mails?)\b)`;
/** What follows narrows it to some of them: "a real purchase", "with a real card". */
const NOT_REAL = String.raw`(?! (?:[a-z'-]+ )?(?:real|live|actual|second|other|more)\b)`;

/** What each is called in an instruction, as a verb or as its "-ing" form, at the beginning of what is ruled out or asked for. */
const ASKED: Readonly<Record<RuledOut, readonly string[]>> = {
  basket: [String.raw`(?:add|put|plac|drop)(?:e|t?ing|ping)?${NOT_REAL} ${SOME}(?:to|in|into|inside) ${SOME}(?:basket|cart|bag|trolley)\b${NARROWS}`, String.raw`(?:fill|us)(?:e|ing)? (?:the |a |any |your )?(?:shopping )?(?:basket|cart|trolley)\b${NARROWS}`],
  account: [
    String.raw`(?:creat|mak|open|regist|set)(?:e|ing|er|ering|ting)?(?: up)?${NOT_REAL} ${SOME}accounts?\b${NARROWS}`,
    String.raw`(?:register|registering|(?:sign|log)(?:ing|ging)?[- ]?(?:up|in|on))\b${NO_LIST}${NARROWS}`,
  ],
  purchase: [
    String.raw`(?:plac|submit|complet|finish|confirm|mak|send)(?:e|ing|ting)?${NOT_REAL} ${SOME}(?:orders?|purchases?|payments?|bookings?|checkout)\b${NARROWS}`,
    String.raw`(?:buy|order|pay|purchas|book)(?:e|ing)?(?:${END}| (?:anything|something|any|a|an|the|it|them|for)\b${NOT_REAL}${NARROWS})`,
    String.raw`check(?:ing)?[- ]?out(?:${END}| at all\b)`,
  ],
  message: [
    String.raw`send(?:ing)?${NOT_REAL} ${SOME}(?:messages?|enquir(?:y|ies)|inquir(?:y|ies)|e-?mails?)\b${NARROWS}`,
    String.raw`(?:contact|messag|e-?mail)(?:e|ing)? (?:anyone|anybody|us|them|support|sales|the ${SOME}(?:team|support|company|shop|owner|staff))\b${NARROWS}`,
    String.raw`(?:post|leav|writ|publish)(?:e|ing)? ${SOME}(?:reviews?|comments?|feedback)\b${NARROWS}`,
  ],
  newsletter: [String.raw`subscrib(?:e|ing)\b${NARROWS}`, String.raw`(?:sign(?:ing)?[- ]?up|register(?:ing)?|join(?:ing)?) ${SOME}(?:newsletters?|mailing list|updates|offers)\b${NARROWS}`],
};
/** The same, said without "do not": "no purchases", "no new accounts". */
const SAID_NO: Readonly<Record<RuledOut, RegExp>> = {
  basket: /^(?:no|nothing) (?:adding |added |put )?(?:to|in|into) (?:the |any |your )?(?:basket|cart|bag)\b/,
  account: /^no (?:new |test )?(?:accounts?|sign-?ups?|registrations?|log-?ins?|sign-?ins?)\b/,
  purchase: /^no (?:new |test )?(?:orders?|purchases?|payments?|bookings?|buying|ordering|checkouts?)\b/,
  message: /^no (?:messages?|enquir(?:y|ies)|inquir(?:y|ies)|e-?mails?|reviews?|comments?)\b/,
  newsletter: /^no (?:newsletters?|subscriptions?|subscribing)\b/,
};
const patterns = Object.fromEntries(RULED_OUT.map((one) => [one, ASKED[one].map((pattern) => new RegExp(`^${pattern}`))])) as Record<RuledOut, RegExp[]>;
const WITHOUT = /\b(?:without(?: ever| actually)?|(?:stop|stops|stopping) (?:just )?(?:before|short of)) (.+)$/;

/** What some instructions rule out, read by code. `more`: limits already read out of the same instructions, each in its own words. */
export function ruledOutIn(instructions: string, more: readonly string[] = []): RuledOut[] {
  const out = new Set<RuledOut>();
  const asked = new Set<RuledOut>();
  const named = (words: string): RuledOut[] => RULED_OUT.filter((one) => patterns[one].some((pattern) => pattern.test(words)));
  for (const { words } of clausesOf([instructions, ...more].join("\n"))) {
    /** What "do not" began holds for what is joined to it: over "or" always, over "and" once it has named one of these. */
    let over = false;
    let found = false;
    const parts = words.split(/ (and|or|nor) /);
    for (let index = 0; index < parts.length; index += 2) {
      const part = parts[index]!.replace(STARTS, "");
      const own = RULES_OUT.exec(part);
      const rest: string | undefined = own ? part.slice(own[0].length).trim() : over && (parts[index - 1] !== "and" || found) ? part.replace(/^to /, "") : undefined;
      if (own) over = true;
      const without = WITHOUT.exec(part)?.[1];
      const ruled: RuledOut[] = [...(rest === undefined ? [] : named(rest)), ...(without === undefined ? [] : named(without)), ...RULED_OUT.filter((one) => SAID_NO[one].test(part))];
      ruled.forEach((one) => out.add(one));
      found ||= ruled.length > 0;
      if (rest === undefined && !over) named(part).forEach((one) => asked.add(one));
    }
  }
  return RULED_OUT.filter((one) => out.has(one) && !asked.has(one));
}

/** What each is on a website: the words of a control that does it, and those of an address or an operation it is sent to. */
const ON_A_SITE: Readonly<Record<RuledOut, { control: RegExp; sent: RegExp; words: string }>> = {
  basket: { control: /\b(?:add|put)\b.{0,80}\b(?:to|in|into)\b.{0,30}\b(?:basket|cart|bag|trolley)\b|^\W*(?:quick )?add\W*$/i, sent: /\b(?:basket|cart|carts|trolley|bag|line items?)\b/i, words: "add nothing to the basket" },
  account: { control: /\b(?:sign|log)[- ]?(?:up|in|on)\b|\bregister\b|\bcreate (?:an? |my |your )?(?:new )?account\b/i, sent: /\b(?:sign ?up|sign ?in|log ?in|regist\w+|accounts?|users?|members?|sessions?)\b/i, words: "make no account and sign in to none" },
  purchase: { control: /\b(?:place|submit|complete|confirm|send|finish)\b.{0,30}\b(?:order|purchase|payment|booking)\b|\b(?:buy|pay|purchase|order now|book now|reserve)\b|\bcheck ?out\b/i, sent: /\b(?:orders?|checkouts?|purchases?|payments?|pay|buy|bookings?|reservations?)\b/i, words: "order and pay for nothing" },
  message: { control: /\b(?:send|submit|post|publish)\b.{0,40}\b(?:message|enquiry|inquiry|e-?mail|review|comment|feedback|request)\b|\bcontact\b|^\W*send\W*$/i, sent: /\b(?:contact|messages?|enquir\w+|inquir\w+|feedback|reviews?|comments?|tickets?)\b/i, words: "write to nobody" },
  newsletter: { control: /\bsubscribe\b|\bnewsletter\b|\bmailing list\b/i, sent: /\b(?:subscri\w+|newsletters?|mailing)\b/i, words: "subscribe to nothing" },
};

/** Which of what the instructions rule out a control does, by any of the ways it says what it is. */
export const doneBy = (says: readonly string[], out: readonly RuledOut[]): RuledOut | undefined => out.find((one) => says.some((words) => ON_A_SITE[one].control.test(words)));

/** An address, or the name of an operation, as words: "/addToBasket" as "/add To Basket". */
const spaced = (text: string): string => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./[\]=?&+:]+/g, " ");
/** What an answer to a page's own script is asked for by, beside its address: a named operation, or a field that says what to do. */
const OPERATION = /(?:"(?:operationName|_?action|intent|op|method)"\s*:\s*"([^"]{1,80})"|\b(?:mutation)\s+([A-Za-z_]\w{0,80})|(?:^|&)(?:_?action|intent|op|do)=([^&]{1,80}))/g;

/**
 * Which of what the instructions rule out a request does, by where it is sent and what it asks for. A read does one only
 * where its address says that it acts ("/?add-to-basket=12", "/buy-now"): a page that shows a basket is no more than that.
 */
export function sentFor(method: string, address: string, body: string, out: readonly RuledOut[]): RuledOut | undefined {
  if (out.length === 0) return undefined;
  let where: string;
  try {
    const url = new URL(address);
    where = decodeURIComponent(`${url.pathname}${url.search}`);
  } catch {
    where = address;
  }
  const reads = ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (reads && !/\b(?:add|buy|order now|place|book now|subscribe|submit|confirm|send)\b/i.test(spaced(where))) return undefined;
  const asked = reads ? "" : [...body.matchAll(OPERATION)].map((found) => found.slice(1).find((one) => one !== undefined)).join(" ");
  const says = `${spaced(where)} ${spaced(asked)}`;
  return out.find((one) => ON_A_SITE[one].sent.test(says));
}

/** Whether opening an address does something, by its own words ("/?add-to-basket=12"): what it did is then in no record of what was sent. */
export const actsAsOpened = (address: string): boolean => sentFor("GET", address, "", RULED_OUT) !== undefined;

/** What it is told as, before the test: "add nothing to the basket". */
export const ruledOutWords = (out: RuledOut): string => ON_A_SITE[out].words;
/** What the agent is told of a step that would have done it. */
export const notDoneFor = (out: RuledOut): string => `the instructions for this test are to ${ON_A_SITE[out].words}`;
