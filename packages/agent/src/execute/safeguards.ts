import type { ElementHandle, Locator, Page, Request, Response, Route } from "playwright";
import { livePath, type LiveAttempt } from "../live.ts";
import type { AssertionResult, Manifest } from "../schema.ts";
import { ask, askElement, askPage, NATIVE } from "./apart.ts";
import { browserRequestAllowed, type RequestPolicy, type BrowserRequest } from "./request-policy.ts";
import { endsWithoutThePage, inTime, locate, requestAllowed, settlingSince, type Session } from "./tools.ts";

/**
 * What a run keeps to on a website, whatever its criteria or its model ask: the scope its tester stated (read-only
 * or functional testing), the pace of its own actions, a stop when the website refuses it or puts a bot challenge in
 * its way, the limits on what a functional run may write, and a user-agent that says who it is.
 *
 * Every number is in one constant below. The engine holds these rules in the browser it drives: before each action
 * (`SessionGuard.before`), after it (`SessionGuard.after`), and on what the browser sends and is answered while it
 * acts (`SessionGuard.watch`). The browser's request filter (`networkFilter`) and the network the browser runs on
 * stay as they were; these rules are added to them, never in their place.
 */

// ---- who the browser says it is (S7) ---------------------------------------------------------------------------

/**
 * The name the browser's user-agent carries for ReleaseProof. A website's robots.txt names this token to address these runs,
 * and the dispatcher's robots.txt check reads the same one.
 */
export const USER_AGENT_TOKEN = "ReleaseProof";

/** The engine's version as its user-agent states it. */
export const ENGINE_VERSION = "0.1";

/**
 * What is added to the browser's own user-agent, after a space: `ReleaseProof/<version>`. It names no address: there is
 * no public page for a website's operator yet, and none is made up in its place.
 */
export const USER_AGENT_SUFFIX = `${USER_AGENT_TOKEN}/${ENGINE_VERSION}`;

/**
 * The browser's real user-agent with the suffix added. Nothing in it is replaced: the browser still says which
 * browser it is, and its other signals (client hints among them) are left as the browser sends them.
 */
export function identifiedUserAgent(real: string): string {
  return real.endsWith(USER_AGENT_SUFFIX) ? real : `${real.trim()} ${USER_AGENT_SUFFIX}`;
}

// ---- the numbers ---------------------------------------------------------------------------------------------

/**
 * The pace of the run's own actions (S5): navigations, clicks, typing, choices, key presses, uploads and the requests
 * it sends itself, at most `perSecond` a second on average with bursts of up to `burst`. One pace for the whole run,
 * shared by every scenario and attempt it carries out at the same time. What the browser loads to show a page
 * (scripts, styles, images, fonts, and the page's own requests) is never held, delayed or counted.
 */
export const PACING = { perSecond: 2, burst: 10 } as const;

/**
 * When the website says no (S6): this many refusals (403, 429 or any 5xx) within this many milliseconds end the run.
 * Only answers to the page itself (the main frame's documents), to the run's own requests, and to requests of the
 * application's own origin that an action of the run set off count (`ACTION_GRACE_MS`). One address answered with a
 * refusal again and again (its method, origin and path, whatever its query) counts once in the window.
 */
export const REFUSALS = { count: 5, withinMs: 10_000 } as const;

/**
 * How long after the browser has carried an action out (a click, typing, a choice) what the page sends is still that
 * action's doing. From then on, while the page settles, what it sends is its own.
 */
export const ACTION_GRACE_MS = 1_000;

/**
 * What a functional run may make, in the whole run: test accounts made through sign-up (`accounts`), and writes its
 * actions send to the application (`submissions`). A form submission counts once, however many writes it sends; every
 * other write an action of the run sets off counts once as well. A write the page sends by itself, tied to no action of
 * the run (an analytics call as a page loads, a save some time after typing), is recorded and not counted here: a
 * website's own analytics must not use up the run's writes. It is bounded by `PAGE_WRITE_LIMIT` instead.
 */
export const WRITE_LIMITS = { accounts: 3, submissions: 50 } as const;

/**
 * On how many presses a request goes out that is sent by a number and says nothing else of what it asks for. It is counted
 * once, as the same question asked again is, but what it asks for cannot be read and may be a change each time. So it has
 * a bound of its own, whatever a test may send (`Safeguards.askedTooOften`).
 */
export const UNREAD_PRESS_LIMIT = 20;

/**
 * How many writes the pages of a functional run may send by themselves, tied to no action of the run, before the run
 * stops (`page-write-limit`): a bound for a page that writes without end, which a website's own analytics should not
 * reach. The write past it is refused at the request.
 */
export const PAGE_WRITE_LIMIT = 200;

// ---- scope ---------------------------------------------------------------------------------------------------

/**
 * What a run may do on the website. "read_only": pages are opened and read; nothing is submitted. "functional": the
 * run may also make test accounts, sign in with them, submit forms and pay with a provider's test card, within
 * `WRITE_LIMITS` and the rules below.
 *
 * Where the line is drawn in read_only: a form sent with GET (a search box, a filter, a sort) is a read, and
 * may be used. A form sent with POST is a write, and is not: the control that would send it is not clicked, and
 * Enter is not pressed in one of its fields. The request filter refuses every other write anyway (writes "none"),
 * whoever sends it. One the page sends by itself, outside the run's actions, is refused all the same and recorded as
 * the page's own (`PageRequest`), and the scenario goes on; a comparison made after it that does not match is then
 * couldn't test, never failed (`SessionGuard.undecided`).
 */
export type Scope = "read_only" | "functional";

/**
 * The scope a manifest states, and only that: nothing is derived from its other settings. A run whose manifest states
 * no scope has no safeguards and keeps exactly the behaviour it had before scopes existed (no pace, no stops, no
 * write limits, the browser's own user-agent), whatever its writes, its test accounts or its confinement: a website
 * the dashboard's workspace proved, a test environment, an operator's own installation. A URL-first run is safe only
 * because the dashboard always states its scope, and checks that the engine held the run to it (`RunSafeguards`).
 */
export function scopeOf(manifest: Pick<Manifest, "scope">): Scope | undefined {
  return manifest.scope;
}

// ---- what a stop says ------------------------------------------------------------------------------------------

/**
 * Why a safeguard stopped a scenario, or the run, in fixed words. Every one of them is "couldn't test": the verdict
 * is "blocked", never "failed" or "passed", what the scenario compared is set aside, and it says nothing about
 * whether the requirement is met.
 */
export const STOP_WORDS = {
  "website-refused": "the website refused automated access",
  "bot-challenge": "the website refused automated access",
  "page-refused": "the website refused a page or a request the run needed",
  "safeguard-interfered": "a safeguard stopped one of the run's actions",
  "real-payment": "a real payment would be needed",
  "human-check": "the form asks to prove the visitor is human",
  "account-limit": "the run reached its limit of test accounts",
  "submission-limit": `the run reached its limit of ${WRITE_LIMITS.submissions} writes`,
  "page-write-limit": "the website's pages sent more writes by themselves than a run lets through",
} as const;
export type StopKind = keyof typeof STOP_WORDS;

/** What a run's report says when a safeguard ended the whole run. */
export const stoppedRun = (stop: SafeguardStop): string => `Couldn't test: ${stop.words} (${stop.detail}).`;

/**
 * Stops that end the whole run, not one scenario: the website has said no to every scenario at once, or its pages
 * write by themselves without end.
 */
const RUN_STOPS: ReadonlySet<StopKind> = new Set(["website-refused", "bot-challenge", "page-write-limit"]);

export type SafeguardStop = {
  kind: StopKind;
  /** `STOP_WORDS[kind]`. */
  words: string;
  /** What the engine saw, in its own words: never text of the website or anything typed. */
  detail: string;
  /**
   * For a bot challenge, a block, or a form that asks to prove the visitor is human: how the engine told, in the
   * closed set of `CHALLENGE_SIGNALS`. Never an address, a path, a header or the page's text.
   */
  signal?: ChallengeSignal;
  /** Whether the whole run ended, or only the scenario. */
  run: boolean;
  scenario?: string;
  attempt?: LiveAttempt;
  step?: number;
};

/**
 * A test account the run made, and the step whose request carried it first. The address is its placeholder in the
 * session's test data (such as `{{secret:a.email}}`), as everywhere else the engine records it, never the address.
 */
export type CreatedAccount = {
  address: string;
  scenario: string;
  attempt: LiveAttempt;
  step: number;
  /** Where the website was given it in an address that a page asked for, and in no write: how that was answered. */
  read?: { status?: number };
};

/**
 * What a safeguard kept from happening: an action it refused before anything was done, or a request it, or the run's
 * request filter, stopped on its way out. Each one ends its scenario as couldn't test (`safeguard-interfered`). A
 * write the page sent by itself that the run's scope refuses is not one of these: it is a `PageRequest`.
 */
export const INTERFERENCE = {
  "deletes-or-cancels": "an action that deletes, removes or cancels something",
  "sends-to-others": "an action that sends something to another person",
  "foreign-address": "an e-mail address the run did not make",
  "card-number": "a card number that is not a published test number",
  "read-only-write": "a write, in a read-only test",
  "request-filter": "a request the run's settings do not allow",
  "redirect-away": "a redirect to an address the run's settings do not allow",
  "write-limit": "a write past the run's limits",
} as const;
export type InterferenceKind = keyof typeof INTERFERENCE;

/** Whom something is written to where only a heading, a name or a field speaks of somebody: what is refused then is not said to go to another person, which code does not know. */
const WHO = "whether that is the company itself or a person";
const TO_WHOM = `an action that writes to somebody, where code cannot tell ${WHO}`;

/** One interference, by its kind only: never a body, a typed value or a page's text. */
export type Interference = {
  kind: InterferenceKind;
  scenario: string;
  attempt: LiveAttempt;
  step: number;
  tool?: string;
  /** A request stopped on its way out: its method, and its path on the application (none for another origin). */
  request?: { method: string; path?: string };
  /**
   * The request was one whose answer the page cannot read (a ping, a beacon, a report): what the page shows cannot
   * depend on it, so it is recorded and the scenario goes on.
   */
  unread?: true;
  /**
   * The request was sent as the run answered a dialog that asks only for a visitor's preferences (cookies, a country
   * or a language: `PREFERENCE_DIALOG_AT`), such as a consent tool's record of the answer. Where the dialog closed
   * all the same, it is recorded and the scenario goes on (`SessionGuard.settleAnswer`).
   */
  dialog?: true;
};

/**
 * One form submission: one action of the run that submitted a form (a control that sends its form, or Enter in one of
 * its fields) and sent at least one write to the application, a POST that loaded a document into the page, or a write
 * the run sent itself. Where it was sent from and to, as page paths (path only, never a query or another origin), and
 * every write it sent with its answer. Never a body, a password or a session token.
 */
export type Submission = {
  scenario: string;
  attempt: LiveAttempt;
  step: number;
  tool: string;
  /** The page the action was taken on. */
  page?: string;
  /** Where the form was sent: the path of its first write. */
  form?: string;
  requests: { method: string; path?: string; status?: number; times?: number }[];
};

/**
 * A write to the application that is not a submission (`SessionGuard.send`): one an action of the run made the page
 * send, counted against `WRITE_LIMITS.submissions` once each, or one the page sent by itself (`sentBy`), as it loaded,
 * as it settled or later, counted against `PAGE_WRITE_LIMIT` only. Recorded by its method and path, never its body.
 */
export type ActionWrite = {
  scenario: string;
  attempt: LiveAttempt;
  step: number;
  /** The action it came with, or "the page" for one the page sent by itself. */
  tool: string;
  method: string;
  path?: string;
  status?: number;
  /** Set for a write that no action of the run is known to have set off. */
  sentBy?: "the page itself";
  /** How often it was sent, where one entry stands for a request that went out again by the same number (`Safeguards.sentAgain`): `status` is then the last answer. */
  times?: number;
};

/** What a run, or one scenario, wrote to the website. */
export type Created = { accounts: CreatedAccount[]; submissions: Submission[]; writes: ActionWrite[] };

/** What became of a request the page sent by itself, in fixed words. */
export const PAGE_REQUEST_OUTCOMES = {
  "let-through": "let through",
  "read-only": "refused because this run only reads",
  elsewhere: "refused because this run sends no write to another website",
} as const;
export type PageRequestOutcome = (typeof PAGE_REQUEST_OUTCOMES)[keyof typeof PAGE_REQUEST_OUTCOMES];

/**
 * A request the page sent by itself, outside the run's actions, as the run's record names it (`SessionGuard`): a read
 * of another website that was let through, or a write that the run's scope refused. By its method, and its origin and
 * path, decoded, with nothing of the test data and cut at 200 characters: never its query or its body.
 */
export type PageRequest = {
  scenario: string;
  attempt: LiveAttempt;
  /** The step during or after which the page sent it. */
  step: number;
  sentBy: "the page itself";
  method: string;
  address: string;
  outcome: PageRequestOutcome;
};

/** How many different requests the page sent by itself one scenario's record names. More are only counted. */
export const PAGE_REQUESTS_KEPT = 100;

/** What a run's report says about its safeguards. */
export type RunSafeguards = {
  scope: Scope;
  userAgent: string;
  limits: { pacing: typeof PACING; refusals: typeof REFUSALS; writes: typeof WRITE_LIMITS; pageWrites: typeof PAGE_WRITE_LIMIT };
  /** Actions taken at the pace, in the whole run. */
  actions: number;
  /** Refusals counted (S6), in the whole run. */
  refusals: number;
  /** The stop that ended the whole run, if one did. */
  stop?: SafeguardStop;
  /** What the run created on the website. */
  created: Created;
};

/** What one scenario's result says about its safeguards. */
export type ScenarioSafeguards = {
  stop?: SafeguardStop;
  created?: Created;
  /** What a safeguard kept from happening in this scenario. */
  interference?: Interference[];
  /**
   * The comparisons the scenario recorded before a safeguard stopped it. They are not evidence (what followed the
   * stop, and what led to it, says nothing about the requirement), so the verdict is not computed from them and the
   * result's own list of comparisons is empty. With `pageRefused` and no stop: the comparisons that did not match after
   * one of the page's own requests was refused, and every comparison made after the run answered a dialog of a
   * country, region, language or currency whose answer was refused (`SessionGuard.undecided`), left out of the
   * result's list the same way.
   */
  setAside?: AssertionResult[];
  /** What the page sent by itself that the record names, each once (`PageRequest`). */
  pageRequests?: PageRequest[];
  /** How many more different ones there were than `PAGE_REQUESTS_KEPT`. */
  pageRequestsNotKept?: number;
  /**
   * One of the page's own requests was refused for the run's scope in this scenario: what the page showed after it may
   * not be what a visitor sees. So a comparison made after it that did not match is set aside, and the scenario is
   * couldn't test, never failed; nor is an application error it met taken as the application's own.
   */
  pageRefused?: true;
};

/**
 * Whether a safeguard decided a scenario's verdict: one stopped it, or a comparison was set aside because one of the
 * page's own requests was refused. A stronger model, or the same steps again, would meet the same rule.
 */
export function safeguardDecided(result: { safeguards?: ScenarioSafeguards }): boolean {
  const safeguards = result.safeguards;
  return safeguards?.stop !== undefined || (safeguards?.pageRefused === true && (safeguards.setAside?.length ?? 0) > 0);
}

// ---- pacing --------------------------------------------------------------------------------------------------

/**
 * A token bucket, kept as the time the next action would be due at the average rate (the generic cell rate
 * algorithm). An action may run as long as it is no more than `burst - 1` intervals ahead of that time; otherwise it
 * waits until it is. A slot is taken before the wait, so actions waiting at the same time each get their own.
 */
export class Pacer {
  private due = 0;
  constructor(
    private readonly perSecond: number = PACING.perSecond,
    private readonly burst: number = PACING.burst,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /** Waits for the next slot; returns how long it waited, in milliseconds. */
  async take(): Promise<number> {
    const interval = 1000 / this.perSecond;
    const now = this.now();
    const due = Math.max(this.due, now);
    const wait = Math.max(0, due - (this.burst - 1) * interval - now);
    this.due = due + interval;
    if (wait > 0) await this.sleep(wait);
    return wait;
  }
}

// ---- cards ---------------------------------------------------------------------------------------------------

/**
 * Card numbers payment providers publish for their test modes. Only these are ever entered, and only where the page
 * shows a test mode. With a provider recognised on the page, only that provider's; otherwise any of them.
 */
export const TEST_CARDS: Readonly<Record<string, readonly string[]>> = {
  stripe: [
    "4242424242424242", "4000056655665556", "5555555555554444", "2223003122003222", "5200828282828210", "5105105105105100",
    "378282246310005", "371449635398431", "6011111111111117", "6011000990139424", "3056930009020004", "36227206271667",
    "3566002020360505", "6200000000000005", "4000000000000002", "4000000000009995", "4000002500003155", "4000000000003220",
    "4000000000000077", "4000000000000341", "4000000000000127", "4000000000000069", "4000000000000119",
  ],
  braintree: [
    "4111111111111111", "4005519200000004", "4009348888881881", "4012000033330026", "4012000077777777", "4012888888881881",
    "4217651111111119", "4500600000000061", "5555555555554444", "2223000048400011", "378282246310005", "371449635398431",
    "6011111111111117", "3530111333300000", "4000111111111115", "5105105105105100",
  ],
  adyen: [
    "4111111145551142", "4988438843884305", "4166676667666746", "5555341244441115", "5577000055770004", "2222400070000005",
    "370000000000002", "6011601160116611", "3569990010095841", "36006666333344",
  ],
  square: ["4111111111111111", "5105105105105100", "6011000990139424", "340000000000009", "3569990010095841", "4000000000000002"],
  razorpay: ["4111111111111111", "5267318187975449"],
};
const ANY_TEST_CARD: ReadonlySet<string> = new Set(Object.values(TEST_CARDS).flat());

/** Whether a string of digits passes the check every card number passes. */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Every run of 13 to 19 digits in a text, spaces and dashes between them allowed, that could be a card number. */
export function cardNumbersIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g)) {
    const digits = match[0].replace(/[ -]/g, "");
    if (luhn(digits)) found.push(digits);
  }
  return found;
}

/** Signs in a page's source that a payment provider runs in its test mode, and which provider. */
const PROVIDER_TEST_MODE: readonly [RegExp, string][] = [
  [/\bpk_test_[A-Za-z0-9]{8,}/, "stripe"],
  [/\brzp_test_[A-Za-z0-9]{6,}/, "razorpay"],
  [/\bsandbox_[a-z0-9]{8}_[a-z0-9]{16}\b/, "braintree"],
  [/\bsandbox\.web\.squarecdn\.com\b|\bsandbox-sq0idb-[A-Za-z0-9_-]{8,}/, "square"],
  [/\bwww\.sandbox\.paypal\.com\b/, "paypal"],
];
/** Signs that a payment provider on the page takes real payments. */
const PROVIDER_LIVE = /\bpk_live_[A-Za-z0-9]{8,}|\brzp_live_[A-Za-z0-9]{6,}|\bproduction_[a-z0-9]{8}_[a-z0-9]{16}\b/;
/**
 * Words about a test on one line of a payment form. A form that sells a test has them too ("Eye test payment"), and one
 * may say that it is not in a test mode: so they allow the typing of a published test card number, and never a payment.
 */
const TEST_WORDS: readonly RegExp[] = [
  /\b(?:test|testing|sandbox|demo)[ \u00a0]+mode\b/i,
  /\b(?:test|sandbox)[ \u00a0]+environment\b/i,
  /\btest[ \u00a0]+(?:cards?|card[ \u00a0]+numbers?|payments?)\b/i,
  /\bsimulated\b[^.\t\n]{0,40}\bpayments?\b/i,
  /\bpayments?\b[^.\t\n]{0,40}\bsimulated\b/i,
];
/** Whether a payment form's text speaks of a test. Read line by line: words of two lines or two cells are not one phrase. */
export const speaksOfATest = (text: string): boolean => TEST_WORDS.some((words) => words.test(text));

/** Words for a card the website has kept, which pays with no number typed. */
const KEPT_CARD: readonly RegExp[] = [
  /\b(?:saved|stored|existing|default|registered|usual|current|previous|previously used|last|last used|same) (?:[\p{L}-]+ ){0,2}?(?:cards?|payment (?:methods?|details|options?))\b/iu,
  /\bcards? (?:is |already |\(|- )?(?:saved|stored)\b|\bon file\b|\bending\b|\bends (?:in|with)\b|\b(?:1|one)[ -](?:click|tap)\b|\b(?:express|quick|fast|instant) (?:pay|check[ -]?out)\b|\b(?:face|touch) id\b/i,
  /(?:…|[•●∙·*.]{2}|\bx{2,})[ -]{0,3}\d{2,4}(?!\d)|\bx\d{4}(?!\d)/i,
  /\b(?:visa|master ?card|amex|american express|maestro|discover|diners|jcb|cards?)\b(?: (?:debit|credit))?[^\p{L}\p{Sc}\d\n]{0,12}\d{4}(?!(?:[ -]?|[.,])\d)/iu,
];
/**
 * Ways to pay other than by a card typed into the form, each by a name of its own. Chosen in the form, or named by what
 * is pressed, such a way is what pays, whatever the card's field holds. A word that is as often about something else
 * counts only in the words around it that make it one: "Use my saved card", and not "Use saved address".
 */
const OTHER_WAYS: readonly RegExp[] = [
  // Later, or on account. To pay an invoice is what is done, not by what.
  /(?<!\bpay (?:the |this |your |my )?)\binvoices?\b(?! (?:address|details|e-?mail)\b)|\binvoices? later\b|\bon (?:account\b(?! of\b)|credit\b)|\b(?:trade|credit|house) account\b|\b(?:charge|bill)(?: \S+){0,3} (?:account|room|tab|company)\b|\b(?:add|put) (?:it |this )?(?:to|on) (?:my |your |the )?(?:account|room|tab|bill)\b|\bbill me\b|\bnet \d{2}\b/i,
  /\bpay(?:ing|ment|able)? later\b|\bbuy now,? pay\b|(?<!\b(?:1|one) )\binstal?lments?\b|\bpay(?:ment)? in (?:\d+|two|three|four|six|twelve|parts)\b|\binterest[ -]free\b|\bfinanc(?:e|ing)\b/i,
  // Somewhere else than in this form.
  /\b(?:cards?|pay(?:ing|ment|able)?|paid)(?: in full)? (?:in (?:person|stores?|branch)|(?:at|on|upon) (?:the )?(?:counter|till|desk|reception|venue|property|hotel|door|site|collection|delivery|arrival|receipt|pick-?up|check-?in)|when you|(?:the|your) (?:driver|courier|host)|(?:by|over the) (?:tele)?phone)\b|\bcash\b|\bcollect on delivery\b|\boffline\b|\b(?:phone|mobile|carrier) (?:bill|billing)\b/i,
  /\bC\.?O\.?D\b|^cod$|\biDEAL\b/m,
  // From a bank.
  /^bank(?: account\b|$)|\bbank payments?\b|\bach\b|\bsepa\b|\b(?:bank|wire|credit|giro) transfer\b|^transfer$|\bdirect debit\b|\b(?:online|internet|open|instant|net) ?bank(?:ing)?\b|\b(?:eft|bacs|upi|pix|blik|trustly|lastschrift|rechnung|vorkasse|nachnahme|virement|transferencia)\b|berweisung\b|\bcheques?\b|\be-?checks?\b|^(?:personal |paper |mailed )?checks?(?:$| (?:by|or|payments?)\b| \()/im,
  // By a service.
  /\b(?:pay ?pal|venmo|klarna|clear ?pay|after ?pay|affirm(?! (?:that|i|my|to)\b)|sezzle|ali ?pay|g ?pay|(?:apple|google|amazon|samsung) pay|cash app|bancontact|giro ?pay|sofort|interac|laybuy|swish|vipps|twint|we ?chat|paytm|boleto|oxxo|przelewy24|multibanco|skrill|neteller|payoneer|zelle|bizum|tabby|tamara|bitcoin|crypto(?:currency)?)\b/i,
  /\b(?!(?:To|And|Or|You|We|Will|Now|Can|Must|Please|Then|Only|Just|Card|Secure|Securely|Safely|Confirm|Complete|Submit|Proceed|Continue)\b)[A-Z][a-z]+ Pay\b(?! [A-Za-z])/,
  // From what the site holds for the visitor.
  /\b(?:store|account|site|available|my|your|use(?: \S+){0,3}) credits?\b(?! ?\/| (?:cards?|or|and|&))|\b(?:use|apply|from|with|store) (?:my |your |the )?(?:account |store |wallet )?balance\b|^(?:account )?balance(?:$| ?[:(])|^account balance\b|\bredeem\b|^wallet(?:$| ?[:(])|\b(?:use|the|my|your|digital|mobile|from|with|crypto|e-?) ?wallets?\b|\bwallet (?:balance|credit)\b|\bgift (?:cards?|certificates?)\b|\bvouchers?\b/im,
  // By a card it has kept.
  ...KEPT_CARD,
  // "Pay with ...": anything that is not a card, nor the service that takes one.
  /\b(?:pay(?:ing)?|buy|purchase|donate)(?: (?:now|today|online|securely|safely|(?:the |this |your |my )?invoices?|usd|eur|gbp|\S*\d\S*)){0,4} (?:with|via|using|from|by(?! (?:the\b|\d)))\b(?![^\n]{0,30}\b(?:(?:credit|debit)?cards?|visa|master ?card|amex|american express|maestro|stripe)\b)/i,
];
/** Whether a text matches any of some patterns, as it is written or with the words its writer ran together set apart: "bank_transfer", "payWithPayPal". */
const reads = (patterns: readonly RegExp[], text: string): boolean => [text, words(text)].map((one) => one.replace(/[^\S\n]+/g, " ")).some((one) => patterns.some((pattern) => pattern.test(one)));
/** Whether a text names a way to pay other than by a card typed into the form. */
export const namesAnotherWay = (text: string): boolean => reads(OTHER_WAYS, text);
/** A choice of paying by a card, which pays nothing by itself. */
const BY_CARD = /\b(?:credit|debit|bank)?[ -]?cards?\b|\b(?:visa|master ?card|amex|american express|maestro|discover|diners|jcb)\b|\bcredit ?(?:\/|,|&|or|and) ?debit\b|\bdebit ?(?:\/|,|&|or|and) ?credit\b/i;
/** The same in the other languages whose ways to pay are known here. Only as the whole of what is said: with more words it may be a card the site has kept, or a gift card. */
const BY_CARD_ABROAD =
  /^(?:(?:(?:kredit|debit|bank) *(?:oder|und|\/|,) *)?(?:kredit|debit|bank)karten?|(?:krediet|debet|bank|betaal)kaart|(?:tarjeta|car(?:te|ta|tão))(?: (?:bancaire|bancaria|bleue|de|di|cr[eé]dito?|d[eé]bito?|paiement|pagamento|ou|o|et|y|e))*)$/iu;
/** Of several cards to choose from, the one that is still to be typed. The others are cards the site has kept. */
const NEW_CARD = /\b(?:new|another|different|add|enter)\b[^\n]{0,20}\bcards?\b/i;
/** The end of a card's number, by which a page that shows no more of it names the card: "ending in 4242", "•••• 4242", "Visa 4242". Never a part of a whole number, or of an amount. */
const CARD_END =
  /(?:\bend(?:ing|s)\b(?:\s+(?:in|with))?[^\p{L}\p{Sc}\d]{0,12}(?=\d{4})|(?:…|[•●∙·*#.]{2}|\bx{2})[•●∙·*#.…x -]{0,40}|(?<=\b(?:visa|master ?card|amex|american express|maestro|discover|diners|jcb|cards?)(?: (?:debit|credit))?)[^\p{L}\p{Sc}\d\n]{0,12}(?=\d{4})|\bx(?=\d{4}))(\d{2,4})(?!\d|[ -]\d{4}|[.,]\d)/giu;
/** What asks how to pay: whatever is chosen there is a way to pay, by any name. */
const HOW_TO_PAY = /\b(?:payment|pay(?:ing)?) (?:methods?|types?|options?|ways?|modes?|means|with|by|using|via)\b|\bmethods? of payment\b|\bways? to pay\b|\bhow\b[^\n]{0,30} pay\b/i;
/** What says when to pay, or how much at once, and not by what: "Pay now", "Online payment", "1 installment of $62". Only as the whole of what is said. */
const WHEN_TO_PAY = /^(?:pay (?:now|online|today|in full|monthly|yearly|annually)|online payment|(?:pay in )?(?:1|one) instal?lment)(?: (?:of )?[\p{Sc}A-Z]{0,3} ?\d[\d.,]*(?: ?[\p{Sc}A-Z]{1,3})?)?$/iu;
/** A field that is not for the number of the card that pays, whatever is typed into it. */
const NOT_THE_CARDS = /\b(?:gift|rewards?|member(?:ship)?|club|vouchers?|coupons?|promo(?:tion)?|phone|mobile|notes?|comments?|messages?|reference)\b/i;

/** A field for a card's number, by its words, by an example of one, or by what it holds. */
const CARD_NUMBER_FIELD =
  /\b(?:card|cc) ?(?:number|num|no|nr|info(?:rmation)?|details?)\b|(?:^|\b(?:your|credit|debit|bank|test|payment) )cards?$|\bpan\b|^(?:number|nummer)$|\b(?:karten|kaart)nummer\b|\bn[uú]m[eé]ro\b[^\n]{0,12}\b(?:tarjeta|car(?:te|ta|tão))|[•●∙·*#]{4}|\bx{4}|\d{4}[ -]?\d{4}[ -]?\d{4}/imu;

/** Something that can be chosen: the words a person reads of it, and the value it stands for. */
type Choice = readonly [says: string, value: string];
/** One choice made in a form: what asks for it, what is chosen, and all that could be. For a box to tick, the box alone. */
type Chosen = { asks: string; chosen: Choice[]; among: Choice[] };
/**
 * Whether a choice made in a form is another way to pay than a card typed into it, or may be. Where a card is one of the
 * things to choose from, or another known way to pay is, or the question is how to pay, everything that is not plainly a
 * card to type is another way. So is, of several cards, each that is not the new one, and what nobody can read. What says
 * only when to pay is none, but where a card is offered beside it: one to type, and not one that is taken on delivery.
 */
function mayPayOtherwise({ asks, chosen, among }: Chosen): boolean {
  const all = among.flat();
  const offersCard = all.some((one) => reads([BY_CARD, BY_CARD_ABROAD], one) && !namesAnotherWay(one));
  const ways = offersCard || reads([HOW_TO_PAY], asks) || all.some(namesAnotherWay);
  const card = all.some((one) => reads([NEW_CARD], one)) ? [NEW_CARD] : [BY_CARD, BY_CARD_ABROAD];
  return chosen.some(([says, value]) => namesAnotherWay(says) || namesAnotherWay(value) || (says === "" && !/\p{L}/u.test(value)) || (ways && !reads(card, says || value) && !(WHEN_TO_PAY.test(says) && (!offersCard || reads(card, value)))));
}

/** How a card that this test typed itself is read where only the end of its number is shown: as the one that was just typed. */
const TYPED_CARD = " new card ";
/** The dots a card's number is hidden behind: with them, its end is a card's by itself. */
const HIDDEN = /[•●∙·*]{2}|x{3}/i;
/** A text with each end of a number that is one of those typed put as the card it names. */
const withTyped = (text: string, typed: readonly string[]): string =>
  text
    .replace(/\p{Cf}/gu, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(CARD_END, (whole: string, end: string) => (end.length === 4 && typed.some((number) => number.endsWith(end)) ? (HIDDEN.test(whole) ? `${TYPED_CARD}card ` : TYPED_CARD) : whole));

/** Whether the end of a number on a line (`TYPED_CARD`) is a card's, by the rest of the line: that of a phone or a reference is not. */
function saysCard(line: string): boolean {
  const rest = line.replaceAll(TYPED_CARD, " ").trim();
  return !/\p{L}/u.test(rest) || reads([BY_CARD, BY_CARD_ABROAD], rest);
}
/** What says by what is paid, up to the answer: "Payment method: ", "You are paying by ". Not what asks for one of several, nor a button. */
const PAID_BY = /^[^\p{L}\p{N}]*(?:(?:method of )?payment(?: (?:method|type|option|mode|by|with|via|using))?|[^\n]{0,40}\b(?:paying|paid|will pay) (?:by|with|via|using))(?![\p{L}\p{N}])[^\p{L}\p{N}]*(?:(?:change|edit)\W*$)?/iu;
/** An answer to that, as the whole of what is said: a name of up to three words, or when it is paid. Not "Add a voucher", "Pay with PayPal", "Invoice #1042" or "Voucher: none". */
const AN_ANSWER = /^(?:pay (?:at|in|later|on|upon)\b[^\n\d:]{0,40}|(?!(?:add|apply|enter|have|no|other|pay|redeem|use) )[\p{L}'’&-]{1,30}(?: [\p{L}'’&-]{1,30}){0,2})\W{0,5}$/iu;
/** Whether a line says that something else than a card pays, itself or with the line below it. */
function saysOtherPays(line: string, below = ""): boolean {
  const said = PAID_BY.exec(line)?.[0];
  const answer = said === undefined ? "" : line.slice(said.length).trim() || below.trim();
  return AN_ANSWER.test(answer) && namesAnotherWay(answer);
}

/**
 * Whether a form shows that a card typed before is what pays, once its text and its choices are read `withTyped`: the
 * card stands in the text, on lines that speak of a card and name no other way. Where it is chosen, its line may name
 * what else could be, but never call it a card the site has kept; where it is not, no line may say that something else
 * pays. And no end of another card's number is in the form.
 */
function showsTyped(text: string, made: readonly Chosen[]): boolean {
  const chosen = made.some((one) => one.chosen.some(([says]) => says.includes(TYPED_CARD)));
  const all = text.split("\n").filter((line) => !/^\s*(?:change|edit)?\s*$/i.test(line));
  const lines = all.filter((line) => line.includes(TYPED_CARD));
  const others = [text, ...made.flatMap((one) => one.among.map(([says]) => says))].some((one) => one.search(CARD_END) >= 0);
  return lines.length > 0 && lines.every((line) => saysCard(line) && !reads(chosen ? KEPT_CARD : OTHER_WAYS, line)) && !others && (chosen || !all.some((line, at) => saysOtherPays(line, all[at + 1])));
}

/** How much of a form's text is read. */
const FORM_TEXT = 20_000;

/** What an element stands for where it is one of several to choose from (`way`, `offered`): choosing pays nothing by itself. Run in the page. */
const OFFERED = `
  const nearest = el.closest("a[href], button, input, label, [role=button], [role=link], [role=menuitem], [role=option], [role=radio], [role=tab]");
  const way = nearest instanceof HTMLLabelElement ? nearest.control : nearest;
  const offered = Boolean(way) && ((way instanceof HTMLInputElement && way.type === "radio") || (way.matches("[role=radio], [role=tab]") && !["submit", "image"].includes(way.type)));
`;

/**
 * What the form an element is in says and holds: its text as a person reads it; the words of each field that is seen and
 * can be typed into and holds one of the numbers given (`typed`); every choice made in it, however it is made up (null
 * where there are more than are read); the words of each field a person sees there, with what it holds (`holds`, null
 * where there are too many); what the element itself says and where it sends the form (`names`); and, where it
 * is one of several to choose from, what it says of that (`chooses`). Nothing where it is in no form, or sends another
 * form than the one it stands in. Run in the page.
 */
const FORM_SAYS = `
  ${NATIVE}
  const near = el.closest("form, [role=form]") || (el.form instanceof HTMLFormElement ? el.form : null);
  if (!near) return null;
  const form = near.closest("form") || near;
  const sender = el.closest("button, input, select, label");
  if (sender && sender.form instanceof HTMLFormElement && sender.form !== form) return null;
  const fields = "input, select, textarea, button";
  const all = form instanceof HTMLFormElement ? Array.from(native(form, "elements")) : Array.from(form.querySelectorAll(fields));
  // The form, and what stands in it inside a component of the page's own: its choices count, though its fields are not the form's.
  const roots = [form];
  for (const root of roots) for (const one of root.querySelectorAll("*")) if (native(one, "shadowRoot")) roots.push(native(one, "shadowRoot"));
  const find = (selector) => roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));
  const every = [...new Set([...all, ...find(fields)])];
  const attr = (one, name) => one.getAttribute(name) || "";
  const lines = (...texts) => [...new Set(texts.map((text) => String(text || "").replace(/\\p{Cf}/gu, "").replace(/\\s+/g, " ").trim().slice(0, 400)).filter(Boolean))].join("\\n").slice(0, 2000);
  // Cut before it is worked on: one long text may name many.
  const textOf = (id) => String((document.getElementById(id) || {}).innerText || "").slice(0, 400);
  const byId = (one) => attr(one, "aria-labelledby").split(/\\s+/).filter(Boolean).slice(0, 5).map(textOf).join(" ");
  const labels = (one) => Array.from(one.labels || []);
  const pictures = (one) => Array.from(one.querySelectorAll("img[alt], [aria-label], svg title")).slice(0, 20).map((part) => attr(part, "alt") || attr(part, "aria-label") || part.textContent);
  // What nothing names is read by what stands behind it, up to the next field, and by the part of the form it has to itself.
  const beside = (one) => {
    const behind = [];
    for (let next = one.nextSibling; next && !(next instanceof Element && (next.matches(fields) || next.querySelector(fields))); next = next.nextSibling) behind.push(next.textContent);
    let around = one;
    for (let next; (next = native(around, "parentElement")) && next !== form && next.querySelectorAll(fields).length <= 1; ) around = next;
    return [behind.join(" "), around === one ? "" : around.innerText];
  };
  let left = 5000;
  const read = (one) => {
    if (left-- <= 0) return ["", ""];
    if (one instanceof HTMLOptionElement) return [lines(one.textContent, one.label) || "none", attr(one, "value")];
    const says = lines(byId(one), ...[one, ...labels(one)].flatMap((part) => [part.innerText, attr(part, "aria-label"), attr(part, "title"), ...pictures(part)]));
    return [says || lines(...beside(one)), attr(one, "value")];
  };
  const kinds = "[role=radiogroup], [role=tablist], [role=listbox], [role=menu], [role=group], fieldset";
  // The part of the form that holds the choices one belongs to: a group of its own, or all there is.
  const within = (one) => {
    const box = one.closest(kinds);
    const root = one.getRootNode();
    return root instanceof ShadowRoot ? box || root : box && form.contains(box) ? box : form;
  };
  const headOf = (box) => [attr(box, "aria-label"), byId(box), ...Array.from(box.querySelectorAll("legend")).slice(0, 1).map((one) => one.innerText)];
  const made = [];
  const choice = (asks, chosen, among) => made.push({ asks: lines(...asks), chosen: chosen.map(read), among: among.map(read) });
  const radios = every.filter((one) => one instanceof HTMLInputElement && one.type === "radio");
  for (const name of new Set(radios.filter((one) => one.checked).map((one) => one.name))) {
    const among = radios.filter((one) => one.name === name);
    const box = among[0].closest(kinds);
    const own = box && within(among[0]) === box && radios.every((one) => one.name === name || !box.contains(one));
    choice([name, ...(own ? headOf(box) : [])], among.filter((one) => one.checked), among);
  }
  for (const one of every.filter((one) => one instanceof HTMLSelectElement)) choice([one.name, one.id, attr(one, "aria-label"), byId(one), ...labels(one).map((label) => label.innerText)], Array.from(one.selectedOptions), Array.from(one.options));
  // The same, made up of other elements that say what is chosen.
  const marked = find('[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]').filter((one) => !(one instanceof HTMLInputElement));
  for (const kind of ["[role=radio]", "[role=tab]", "[role=option]", "[role=menuitemradio]", "[aria-pressed]"]) {
    const boxes = new Map();
    for (const one of marked.filter((one) => one.matches(kind))) boxes.set(within(one), [...(boxes.get(within(one)) || []), one]);
    for (const [box, chosen] of boxes) choice(roots.includes(box) ? [] : headOf(box), chosen, Array.from(box.querySelectorAll(kind)));
  }
  for (const one of find("[role=combobox], [aria-haspopup=listbox], input[list]")) {
    if (one instanceof HTMLSelectElement) continue;
    made.push({ asks: lines(attr(one, "name"), one.id, attr(one, "aria-label"), byId(one), ...labels(one).map((label) => label.innerText)), chosen: [[lines(one.value, one.innerText) || "none", ""]], among: [] });
  }
  for (const one of [...every.filter((one) => one instanceof HTMLInputElement && one.type === "checkbox" && one.checked), ...marked.filter((one) => one.matches("[role=checkbox], [role=switch], [role=menuitemcheckbox]"))]) {
    const [says, value] = read(one);
    made.push({ asks: "", chosen: [[says, value + "\\n" + attr(one, "name")]], among: [] });
  }
  // Kept where a person does not see it. Most of what such a field holds is for the site alone: it counts where it names a way.
  for (const one of every) if (one instanceof HTMLInputElement && one.type === "hidden" && /pay/i.test(one.name)) made.push({ asks: "", chosen: [["none", lines(one.value)]], among: [] });
  const seen = (one) => {
    if (!one.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const small = (part) => { const { width, height } = part.getBoundingClientRect(); return width <= 1 || height <= 1; };
    const { right, bottom } = one.getBoundingClientRect();
    if (small(one) || right + scrollX <= 0 || bottom + scrollY <= 0) return false;
    // Folded away: what holds it has no room, and shows nothing past its edge.
    for (let around = one.parentElement; around && around !== document.body; around = native(around, "parentElement")) if (small(around) && getComputedStyle(around).overflow !== "visible") return false;
    return true;
  };
  const wordsOf = (one) => [...["name", "id", "placeholder", "aria-label", "autocomplete", "title"].map((name) => attr(one, name)), byId(one), ...labels(one).map((label) => label.innerText)];
  const takesText = (one) => one instanceof HTMLInputElement && ["text", "tel", "password", "number"].includes(one.type);
  const typed = all
    .filter((one) => takesText(one) && !one.matches(":disabled") && !one.readOnly && seen(one) && numbers.includes(String(one.value || "").replace(/\\D/g, "")))
    .map((one) => lines(...wordsOf(one)));
  const [texts, frames] = [every.filter(takesText), find("iframe")];
  const holds = texts.length + frames.length > 1000 ? null : [...texts.filter(seen).map((one) => lines(...wordsOf(one), one.type === "password" ? "" : one.value)), ...frames.filter(seen).map((one) => lines(...wordsOf(one))).filter(Boolean)];
  ${OFFERED}
  const chooses = offered ? read(way) : null;
  const names = el instanceof HTMLSelectElement ? "" : [...read(way || el), attr(way || el, "formaction")].join("\\n");
  return { text: String(near.innerText || "").slice(0, ${FORM_TEXT}), typed, holds, made: left < 0 ? null : made, chooses, names };
`;
type FormSays = { text: string; typed: string[]; holds: string[] | null; made: Chosen[] | null; chooses: Choice | null; names: string };

/** A page's source without its comments and its <meta> elements: what stands there runs nothing. The browser writes "<" and ">" inside an attribute as "&lt;" and "&gt;", so an element ends at its first ">". A gap is left in their place: two pieces are not one key. */
export function whatRuns(html: string): string {
  let out = "";
  let at = 0;
  for (let next = html.indexOf("<!--"); next !== -1; next = html.indexOf("<!--", at)) {
    const end = html.indexOf("-->", next + 4);
    if (end === -1) break;
    out += `${html.slice(at, next)} `;
    at = end + 3;
  }
  return (out + html.slice(at)).replace(/<meta\b[^<>]*>/gi, " ");
}

/**
 * Whether a payment form may be used, for a provider's test mode or for a test card, and whose. A provider's live key is
 * read anywhere in the page's source, its test key or its sandbox in what the page runs: that is the provider's own
 * sign, and with a test one nothing real is paid, whatever is pressed.
 *
 * Without it nothing says for certain that a form takes no money. What is certain is that a published test card number
 * pays nothing anywhere. So such a number may be typed (`byCard`), and paying by card be chosen (`option`: of a list),
 * where the payment form itself (the form `element` is in, never the page around it) speaks of a test or shows such a
 * number. A press that pays is let through only while a field of that form holds one and nothing else would pay: no other
 * way to pay is chosen there, or named by what is pressed (`says`). Words alone never pay, however plainly they say it: a
 * press may pay with no card typed, by one the site has kept or on account.
 *
 * The number may have been typed a step earlier (`typedBefore`: those this session typed on this site, in a form let
 * through as a test one). Where the form has no field for a number any more, it counts as long as the form shows by the
 * end of the number that this very card is what pays (`showsTyped`); named so, it is no other way to pay.
 *
 * `cardFirst`: a typed test card is all that is missing ("type"), or a card can still be chosen as what pays ("choose").
 */
export async function paymentTestMode(page: Page, element?: Locator, { byCard = false, option, says = [], typedBefore = [] }: { byCard?: boolean; option?: string; says?: readonly string[]; typedBefore?: readonly string[] } = {}): Promise<{ shown: boolean; provider?: string; why: string; cardFirst?: "type" | "choose" }> {
  const html = await askPage(page, () => (document.documentElement ? document.documentElement.outerHTML.slice(0, 3000000) : "")).catch(() => "");
  if (PROVIDER_LIVE.test(html)) return { shown: false, why: "the page carries a payment provider's live key" };
  const runs = whatRuns(html);
  // A provider's sign counts for paying only in what runs. Wherever it stands, only that provider's numbers may be typed.
  const signs = PROVIDER_TEST_MODE.filter(([marker]) => marker.test(html));
  const own = signs.length > 0 ? { provider: signs[0]![1] } : {};
  const running = signs.find(([marker]) => marker.test(runs));
  if (running) return { shown: true, ...own, why: `the page runs ${running[1]} in its test mode` };
  const form = element ? await ask(element, new Function("el", "numbers", FORM_SAYS) as (el: Element, numbers: string[]) => FormSays | null, [...ANY_TEST_CARD]).catch(() => null) : null;
  const test = form !== null && (speaksOfATest(form.text) || cardNumbersIn(form.text).some((n) => ANY_TEST_CARD.has(n)));
  if (!test) return { shown: false, why: "the page shows no payment provider's test mode" };
  const typed = form.typed.some((field) => !reads([NOT_THE_CARDS], field));
  const later = !typed && typedBefore.length > 0 && form.holds !== null && !form.holds.some((field) => field === "" || (reads([CARD_NUMBER_FIELD], field) && !reads([NOT_THE_CARDS], field)));
  const plain = (text: string): string => (later ? withTyped(text, typedBefore) : text);
  const choice = ([words, value]: Choice): Choice => [plain(words), plain(value)];
  // What would be chosen: an option of a list, or what is pressed where it is one of several.
  const offers = option === undefined ? form.chooses : ([option, ""] as const);
  const offer = offers === null ? null : choice(offers);
  // Chosen among ways to pay, what says only when to pay pays nothing by itself either: "Pay online", and not on delivery.
  const isWay = (words: string): boolean => WHEN_TO_PAY.test(words) && (form.made ?? []).some(({ among }) => among.some(([one]) => one === words) && among.flat().some(namesAnotherWay));
  const chooses = offer !== null && !offer.some(namesAnotherWay) && (reads([BY_CARD], offer[0] || offer[1]) || isWay(offer[0]));
  if (byCard || chooses) return { shown: true, ...own, why: "the payment form speaks of a test, and nothing is paid yet" };
  if ([form.names, ...says, option ?? ""].map(plain).some(namesAnotherWay)) return { shown: false, why: "what would be pressed names another way to pay than a typed test card" };
  const made = form.made?.map(({ asks, chosen, among }) => ({ asks, chosen: chosen.map(choice), among: among.map(choice) })) ?? null;
  if (made === null || made.some(mayPayOtherwise)) return { shown: false, why: "another way to pay than a typed test card is chosen in the payment form, or may be", cardFirst: "choose" };
  if (later && form.text.length < FORM_TEXT && showsTyped(plain(form.text), made)) return { shown: true, ...own, why: "the payment form shows that the test card typed before is what pays" };
  if (later) return { shown: false, why: "the payment form has no field for a card number, and does not show that the test card typed before is what pays" };
  if (!typed) return { shown: false, why: "no published test card number is typed in the payment form yet", cardFirst: "type" };
  return { shown: true, ...own, why: "a published test card number is typed in the payment form, and nothing else would pay" };
}

/** The published test card numbers a page in test mode accepts: its provider's, or any provider's. */
function testCardsFor(provider: string | undefined): ReadonlySet<string> {
  const own = provider === undefined ? undefined : TEST_CARDS[provider];
  return own ? new Set(own) : ANY_TEST_CARD;
}

// ---- where discovery goes -------------------------------------------------------------------------------------

/**
 * Words of a link into the account areas of a website: signing in or up, registering, a password, an account, a
 * profile, a saved list. Discovery guided by the criteria follows such a link only when the criteria themselves use
 * one of these words (`discover.ts`): a run that tests something else has no business there, and those are the pages
 * a website guards most closely. Areas that only a word of an application's own vocabulary would name are left to the
 * criteria's guidance alone, and to the payment safeguards.
 */
export const ACCOUNT_AREA = /\b(sign|log)\s*[-_]?\s*(in|on|up)\b|\bsignin|\bsignup|\bregist(er|ration)\b|\baccounts?\b|\bpass\s*[-_]?\s*words?\b|\bprofiles?\b|\bwish\s*[-_]?\s*lists?\b/i;

// ---- bot challenges (S6) ---------------------------------------------------------------------------------------

/** Words with which a page asks the visitor to prove they are human, as a regular-expression list in the page's script. */
const HUMAN_CHECK_WORDS = `[
    /\\bverify(ing)?\\s+(that\\s+)?you\\s*(are|'re|\\u2019re)\\s+(a\\s+)?human\\b/i,
    /\\bare\\s+you\\s+(a\\s+)?(human|robot)\\s*\\?/i,
    /\\b(confirm|prove)\\s+(that\\s+)?you\\s*(are|'re|\\u2019re)\\s+not\\s+a\\s+(robot|bot)\\b/i,
    /\\bI\\s*(am|'m|\\u2019m)\\s+not\\s+a\\s+robot\\b/i,
    /\\bchecking\\s+(your\\s+browser|if\\s+the\\s+site\\s+connection\\s+is\\s+secure)\\b/i,
    /\\bcomplete\\s+(the|this)\\s+security\\s+check\\b/i,
    /\\bpress\\s*(&|and)\\s*hold\\b/i,
    /\\bhuman\\s+verification\\b/i,
    /\\b(solve|complete)\\s+(the|this)\\s+captcha\\b/i,
    /\\bunusual\\s+traffic\\s+from\\s+your\\s+(computer\\s+)?network\\b/i,
    /\\bpardon\\s+our\\s+interruption\\b/i,
  ]`;

/**
 * How the engine told that the website challenged the run, in a closed set of words: never an address, a path, a
 * header or anything the page says.
 *
 * - "challenge-header": the answer to a page load carried a provider's challenge header;
 * - "firewall-block": a firewall or bot-management service blocked a page load (`FIREWALL_BLOCKS`);
 * - "challenge-markers": the page carries a challenge page's own markers (its element ids, or its script's globals);
 * - "challenge-title": the page's title is a challenge page's;
 * - "human-check-words": the page asks the visitor to prove they are human, outside a long text and outside a form
 *   with fields of its own;
 * - "challenge-frame": a provider's challenge (the puzzle itself, not the box that opens it) is shown on the page;
 * - "covering-frame": a provider's frame or widget covers most of the page;
 * - "lone-human-check": a provider's checkbox or widget is shown on a page with next to nothing else on it;
 * - "form-human-check": a form the scenario had to use asks to prove the visitor is human (`human-check`).
 */
export const CHALLENGE_SIGNALS = [
  "challenge-header",
  "firewall-block",
  "challenge-markers",
  "challenge-title",
  "human-check-words",
  "challenge-frame",
  "covering-frame",
  "lone-human-check",
  "form-human-check",
] as const;
export type ChallengeSignal = (typeof CHALLENGE_SIGNALS)[number];

/**
 * The least text a page holds, outside the providers' frames, for a provider's checkbox on it to be one part of a page
 * among others rather than all there is to the page.
 */
export const PAGE_CONTENT_LEAST = 200;

/**
 * What marks a CAPTCHA in a page, as asked of the page: the providers' frames by address, their widgets by class,
 * and the fields their widgets fill in. General markers of common providers only, as in `CHALLENGE_SCRIPT`.
 *
 * A frame is of one of two kinds. "challenge": the provider's puzzle itself, or a provider whose every frame is one;
 * shown, it is a challenge put in the run's way. "check": the small box that opens one (a checkbox, a widget); in or
 * beside a form on a page with content of its own, it protects that form and challenges nobody until the form is used.
 */
const CAPTCHA_MARKERS = `
  const FRAMES = [
    [/^https?:\\/\\/(www\\.)?(google\\.com|recaptcha\\.net)\\/recaptcha\\/(api2|enterprise)\\/bframe\\b/i, "a reCAPTCHA challenge", "challenge"],
    [/^https?:\\/\\/(www\\.)?(google\\.com|recaptcha\\.net)\\/recaptcha\\//i, "a reCAPTCHA challenge", "check"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*hcaptcha\\.com\\/.*[#&?]frame=challenge\\b/i, "an hCaptcha challenge", "challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*hcaptcha\\.com\\//i, "an hCaptcha challenge", "check"],
    [/^https?:\\/\\/challenges\\.cloudflare\\.com\\//i, "a Cloudflare challenge", "check"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*(friendlycaptcha\\.com|frcapi\\.com)\\//i, "a Friendly Captcha challenge", "check"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*mtcaptcha\\.com\\//i, "an MTCaptcha challenge", "check"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*(arkoselabs\\.com|funcaptcha\\.com)\\//i, "an Arkose Labs challenge", "challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*captcha-delivery\\.com\\//i, "a DataDome challenge", "challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*geetest\\.com\\//i, "a GeeTest challenge", "challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*captcha\\.awswaf\\.com\\//i, "an AWS WAF challenge", "challenge"],
    [/\\/_Incapsula_Resource\\b/i, "an Imperva challenge", "challenge"],
    [/\\/_sec\\/cp_challenge\\//i, "an Akamai challenge", "challenge"],
  ];
  const WIDGETS = ".g-recaptcha, .h-captcha, .cf-turnstile, .frc-captcha, .mtcaptcha";
  const ANSWERS = '[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"], [name="frc-captcha-solution"], [name="mtcaptcha-verifiedtoken"]';
  const frameOf = (frame) => {
    let src = frame.getAttribute("src") || frame.getAttribute("data-src") || "";
    try { src = new URL(src, document.baseURI).href; } catch (e) {}
    for (const [pattern, what, kind] of FRAMES) if (pattern.test(src)) return { src, what, kind };
    return null;
  };
  const captchaIn = (root) => {
    if (!root || !root.querySelector) return false;
    if (root.matches && (root.matches(WIDGETS) || root.matches(ANSWERS))) return true;
    if (root.querySelector(WIDGETS) || root.querySelector(ANSWERS)) return true;
    return Array.from(root.querySelectorAll("iframe, frame")).some((frame) => frameOf(frame) !== null);
  };
`;

/**
 * Finds a bot challenge on the page: a challenge page's own markers or title, a provider's challenge shown on the page,
 * a provider's frame or widget that covers the page or is all there is to it, or a short page that offers nothing to
 * fill in and asks the visitor to prove they are human. Only general markers of common providers and general words:
 * nothing that belongs to one website. Returns what was found, in the engine's words, and how (`ChallengeSignal`).
 *
 * A provider's checkbox or widget in or beside a form, on a page with content of its own, is not a challenge: it
 * protects that form (a sign-up, a contact form) and asks nothing of a visitor who only reads the page. The page is
 * read as any other; a scenario that has to use the form stops before it does (`human-check`). The form is the check's
 * own form element, or else the nearest container that holds the check and a field, and it must have a field of its
 * own to fill in other than a search of the whole website: a challenge set in the website's own layout, under a header
 * that carries a search field, is still a challenge. Nor is a frame that is not shown a challenge: one with no size,
 * hidden by its own style or a container's, clipped away, or moved off the page, as a provider keeps its challenge
 * frame until it presents it. Where it is uncertain which, it is a challenge: the run stops, and nothing is decided.
 */
const CHALLENGE_SCRIPT = `
  ${NATIVE}
  ${CAPTCHA_MARKERS}
  const hidden = (node) => {
    const style = getComputedStyle(node);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity || "1") <= 0.05;
  };
  const shown = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 20 || box.height < 20) return false;
    for (let node = el; node; node = native(node, "parentElement")) {
      if (hidden(node)) return false;
      if (node !== el) {
        const style = getComputedStyle(node);
        const clips = style.overflow !== "visible" || style.overflowX !== "visible" || style.overflowY !== "visible";
        const room = native(node, "getBoundingClientRect")();
        if (clips && (room.width < 20 || room.height < 20)) return false;
      }
    }
    // On the page: across the viewport's width, and not above the top of the document, where a provider parks the frame
    // it is not showing.
    const top = box.top + window.scrollY;
    return box.right > 0 && box.left < window.innerWidth && top + box.height > 0;
  };
  const covers = (el) => {
    const box = native(el, "getBoundingClientRect")();
    return box.width >= window.innerWidth * 0.5 && box.height >= window.innerHeight * 0.5;
  };
  const text = document.body ? (document.body.innerText || "") : "";
  // A field of the page's own that a visitor fills in: not a provider's, not hidden, not a button, and not a search of
  // the whole website (a search field, or one in a search landmark), which a page's header carries on every page,
  // a challenge put in the website's own layout included.
  const searches = (field) => {
    if ((field.getAttribute("type") || "").toLowerCase() === "search" || field.closest('[role="search"], search')) return true;
    if ((field.getAttribute("name") || "") === "q") return true;
    return /\\bsearch/i.test([field.getAttribute("name"), field.id, field.getAttribute("placeholder"), field.getAttribute("aria-label")].join(" "));
  };
  const fillableIn = (root) => Array.from(native(root, "querySelectorAll")("input, textarea, select")).some((field) => {
    if (field.matches(ANSWERS) || field.closest(WIDGETS)) return false;
    const type = (field.getAttribute("type") || "text").toLowerCase();
    if (field.tagName === "INPUT" && ["hidden", "submit", "button", "reset", "image"].includes(type)) return false;
    return field.getClientRects().length > 0 && !hidden(field) && !searches(field);
  });
  // The form a check belongs to: its own form element, where it has one, and otherwise the nearest container that holds
  // both the check and a field to fill in. Only where that has fields of its own does the check protect a form.
  const holds = (el) => {
    const own = native(el, "closest")("form");
    if (own) return fillableIn(own);
    for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) if (fillableIn(node)) return true;
    return false;
  };
  const content = text.replace(/\\s+/g, " ").trim().length >= ${PAGE_CONTENT_LEAST};
  // In or beside a form with fields of its own, on a page with content of its own: a form's protection, not a challenge.
  const protects = (el) => content && holds(el);
  for (const frame of Array.from(document.querySelectorAll("iframe, frame"))) {
    const found = frameOf(frame);
    if (!found || /[?&#]size=invisible\\b/i.test(found.src) || !shown(frame)) continue;
    if (found.kind === "challenge") return { what: found.what, signal: "challenge-frame" };
    if (covers(frame)) return { what: found.what, signal: "covering-frame" };
    if (!protects(frame)) return { what: found.what, signal: "lone-human-check" };
  }
  for (const widget of Array.from(document.querySelectorAll(WIDGETS))) {
    if (!native(widget, "hasAttribute")("data-sitekey")) continue;
    const size = (native(widget, "getAttribute")("data-size") || "").toLowerCase();
    const appearance = (native(widget, "getAttribute")("data-appearance") || "").toLowerCase();
    if (size === "invisible" || appearance === "interaction-only" || appearance === "execute") continue;
    if (native(widget, "getClientRects")().length === 0 || hidden(widget)) continue;
    if (covers(widget)) return { what: "a CAPTCHA widget", signal: "covering-frame" };
    if (!protects(widget)) return { what: "a CAPTCHA widget", signal: "lone-human-check" };
  }
  const ids = ["challenge-form", "challenge-running", "challenge-stage", "cf-challenge-running", "challenge-error-text", "px-captcha", "sec-if-cpt-container", "sec-cpt-if"];
  for (const id of ids) if (document.getElementById(id)) return { what: "a challenge page", signal: "challenge-markers" };
  if (marked) return { what: "a challenge page", signal: "challenge-markers" };
  const title = (document.title || "").replace(/\\s+/g, " ").trim();
  if (/^(just a moment|attention required|human verification|security check(point)?|verify(ing)? you are (a )?human|are you a (robot|human))\\b/i.test(title)) return { what: "a challenge page", signal: "challenge-title" };
  // Words that ask the visitor to prove they are human. Where they are is found by going down from the page to the
  // smallest element that holds them; what they are part of is the landmark around them (the page's main content, a
  // dialog, an article), or the page where there is none. A long one is a text that mentions a check; words in a form
  // with fields of its own (as holds tells it) are that form's check. Anything else is a challenge, whatever the website's own
  // layout (a header, a search, a footer) shows around it.
  const patterns = ${HUMAN_CHECK_WORDS};
  const asks = (el) => { const said = native(el, "innerText") || ""; return patterns.some((pattern) => pattern.test(said)); };
  if (!document.body || !asks(document.body)) return null;
  let words = document.body;
  for (let deeper = true; deeper; ) {
    deeper = false;
    for (const child of Array.from(native(words, "children"))) {
      if (child instanceof HTMLElement && asks(child)) { words = child; deeper = true; break; }
    }
  }
  const part = native(words, "closest")('main, [role="main"], dialog, [role="dialog"], [role="alertdialog"], article') || document.body;
  if ((native(part, "innerText") || "").length > 3000 || holds(words)) return null;
  return { what: "a page that asks to prove the visitor is human", signal: "human-check-words" };
`;

/** Whether the page shows a bot challenge, and what kind. */
export async function challengeOn(page: Page): Promise<string | undefined> {
  return (await challengeFound(page))?.what;
}

/** The bot challenge the page shows, if it shows one: what it is, in the engine's words, and how it was told. */
export async function challengeFound(page: Page): Promise<{ what: string; signal: ChallengeSignal } | undefined> {
  // Two providers leave their mark in the page script's own names.
  const marked = (await page.evaluate("Boolean(window._cf_chl_opt || window.gokuProps)").catch(() => false)) === true;
  return (await askPage(page, new Function("document", "marked", CHALLENGE_SCRIPT) as (document: Document, marked: boolean) => { what: string; signal: ChallengeSignal } | null, marked).catch(() => null)) ?? undefined;
}

/**
 * Where a check that the visitor is human meets the element a step acts on. `own`: the element is a CAPTCHA, holds
 * one, lies inside one, or is a field named for one. `form`: the form the element belongs to holds a CAPTCHA (the
 * markers of `CAPTCHA_MARKERS`), or its own text asks to prove the visitor is human. Where there is no form element, as
 * on many pages built by script, the form is the nearest container of the element, short of the whole document, that
 * holds a CAPTCHA and a field of its own to fill in. `sends`: the element is a button of any kind, which a page's
 * script may send what the form holds with, whether or not it is a submit button. Run in the page.
 */
const HUMAN_CHECK_AT = `
  ${NATIVE}
  ${CAPTCHA_MARKERS}
  const attr = (name) => (el.getAttribute ? el.getAttribute(name) || "" : "");
  const labels = el.labels ? Array.from(el.labels).map((label) => label.innerText).join(" ") : "";
  const named = !!(el.matches && el.matches("input, textarea")) && /captcha/i.test([attr("name"), attr("id"), attr("placeholder"), attr("aria-label"), labels].join(" "));
  const own = captchaIn(el) || !!(el.closest && el.closest(WIDGETS)) || named;
  const sends = !!(el.closest && el.closest('button, input[type="submit"], input[type="button"], input[type="image"], [role="button"]'));
  const fillable = (root) => Array.from(root.querySelectorAll("input, textarea, select")).some((field) => {
    if (field.matches(ANSWERS) || field.closest(WIDGETS)) return false;
    const type = (field.getAttribute("type") || "text").toLowerCase();
    return !(field.tagName === "INPUT" && ["hidden", "submit", "button", "reset", "image"].includes(type));
  });
  let form = el.form instanceof HTMLFormElement ? el.form : el.closest ? el.closest("form") : null;
  if (!form) {
    for (let node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (captchaIn(node) && fillable(node)) { form = node; break; }
    }
  }
  if (!form) return { own, form: false, sends };
  const text = native(form, "innerText") || "";
  return { own, form: captchaIn(form) || ${HUMAN_CHECK_WORDS}.some((pattern) => pattern.test(text)) || /\\bcaptcha\\b/i.test(text), sends };
`;

/**
 * Where a check that the visitor is human meets the element a step acts on (`HUMAN_CHECK_AT`). Where the page could
 * not be asked (the element went, the page moved on), it is not known that no check is there, and it is taken as one:
 * the form as one that holds a check, and the element as one that sends it (`unread`). Nothing is sent on a guess.
 */
export async function humanCheckAt(located: Locator): Promise<{ own: boolean; form: boolean; sends: boolean; unread?: true }> {
  const found = await ask(located, new Function("el", HUMAN_CHECK_AT) as (el: Element) => { own: boolean; form: boolean; sends: boolean }).catch(() => null);
  if (found === null) return { own: false, form: true, sends: true, unread: true };
  return found;
}

// ---- cookie and region dialogs ---------------------------------------------------------------------------------

/**
 * Markers of the dialogs of common consent tools, by the ids and classes the providers give them: general markers of
 * the providers, as `CAPTCHA_MARKERS` are, and nothing that belongs to one website.
 */
const CONSENT_TOOLS = [
  "#onetrust-banner-sdk",
  "#onetrust-consent-sdk",
  "#CybotCookiebotDialog",
  "#didomi-host",
  "#usercentrics-root",
  "#usercentrics-cmp-ui",
  "#qc-cmp2-container",
  ".qc-cmp2-container",
  "[id^='sp_message_container']",
  "#iubenda-cs-banner",
  ".osano-cm-window",
  ".cky-consent-container",
  "#truste-consent-track",
  "#cmpbox",
  ".cc-window",
  "#cookiescript_injected",
  ".fc-consent-root",
  "#CookieConsent",
];

/**
 * Words with which a dialog asks about cookies or consent to them, and words with which it asks which country, region,
 * language or currency a visitor wants. Read only inside a dialog (`PREFERENCE_DIALOG_AT`).
 */
const CONSENT_WORDS = /\b(cookies?|consent)\b/i;
const CHOICE_WORDS = /\b(country|countries|region|language|currency)\b/i;
/**
 * Words a dialog about anything may use (a privacy notice, a request to track an item, a store's location): they make a
 * dialog one about a visitor's preferences only beside a chooser of a list of places (a select or a list box).
 */
const LOOSE_WORDS = /\b(privacy|tracking|location)\b/i;
/** A chooser of one of a list (a country, a region), as a dialog that asks for one holds it. */
const CHOOSER = 'select, [role="listbox"], [role="combobox"]';
/** Every word of the three, as a scenario's assertion would name a dialog about a visitor's preferences. */
const PREFERENCE_WORDS = new RegExp(`${CONSENT_WORDS.source}|${CHOICE_WORDS.source}|${LOOSE_WORDS.source}`, "i");

/**
 * The dialog an element lies in, when it is one that asks only for a visitor's preferences: a consent tool's
 * (`CONSENT_TOOLS`), or a modal one (a dialog element shown as such, role "dialog" or "alertdialog", or
 * aria-modal) whose words are about cookies, consent, or a country, region, language or currency, or that holds a
 * chooser beside words about privacy, tracking or a location. Never one that asks to sign in, to pay, to subscribe or
 * to prove the visitor is human: a dialog with a password, email, telephone or card field, or a CAPTCHA, is not one of
 * these, whatever its words. Run in the page; null for any other element.
 */
const PREFERENCE_DIALOG_AT = `
  ${CAPTCHA_MARKERS}
  const tools = ${JSON.stringify(CONSENT_TOOLS.join(", "))};
  const managed = el.closest ? el.closest(tools) : null;
  const modal = el.closest ? el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]') : null;
  const dialog = managed || modal;
  if (!dialog) return null;
  if (dialog.querySelector('input[type="password"], input[type="email"], input[type="tel"], [autocomplete^="cc-"]') || captchaIn(dialog)) return null;
  const said = (dialog.innerText || "").slice(0, 5000);
  const asks = ${CONSENT_WORDS}.test(said) || ${CHOICE_WORDS}.test(said) || (${LOOSE_WORDS}.test(said) && dialog.querySelector(${JSON.stringify(CHOOSER)}) !== null);
  if (!managed && !asks) return null;
  return dialog;
`;

/**
 * Whether a dialog that asks for a visitor's preferences (`PREFERENCE_DIALOG_AT`) asks for more than consent to
 * cookies: a country, region, language or currency, or a chooser of one. Its answer changes what the page shows; the
 * answer to a consent tool's question about cookies alone does not. Run in the page, on the dialog.
 */
const CHOICE_DIALOG = `(dialog) => {
  const said = (dialog.innerText || "").slice(0, 5000);
  return ${CHOICE_WORDS}.test(said) || dialog.querySelector(${JSON.stringify(CHOOSER)}) !== null || !(${CONSENT_WORDS}.test(said) || dialog.matches(${JSON.stringify(CONSENT_TOOLS.join(", "))}));
}`;

/** Whether a dialog is still in the page and shown. Run in the page, on the dialog. */
const STILL_SHOWN = `(dialog) => {
  if (!dialog.isConnected || dialog.getClientRects().length === 0) return false;
  for (let node = dialog; node; node = Reflect.get(Node.prototype, "parentElement", node)) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity || "1") <= 0.05) return false;
  }
  return true;
}`;

/** The dialog that asks only for a visitor's preferences that an element lies in (`PREFERENCE_DIALOG_AT`), if any. */
export async function preferenceDialogAt(located: Locator): Promise<ElementHandle<Element> | undefined> {
  return askElement(located, new Function("el", PREFERENCE_DIALOG_AT) as (el: Element) => Element | null).catch(() => undefined);
}


/** Answer headers with which common providers mark an answer that is a challenge, whatever its status. */
function challengeHeader(headers: Record<string, string>): boolean {
  return headers["cf-mitigated"] === "challenge" || headers["x-vercel-mitigated"] === "challenge" || /^(captcha|challenge)$/i.test(headers["x-amzn-waf-action"] ?? "");
}

/** The statuses with which a firewall or a bot-management service refuses a request. */
const BLOCK_STATUSES: ReadonlySet<number> = new Set([401, 403, 406, 429]);

/**
 * How common firewalls and bot-management services mark an answer with which they blocked a request (S6): by a header
 * of their own, or, where their block page carries none, by a header that says the answer came through them together
 * with the block page itself (HTML only, and only the first `BLOCK_PAGE.bytes` of it). Only general markers of the
 * vendors' own answers, all of them here: nothing that belongs to one website. A refusal with none of them is the
 * website's own. A block page is read in memory to decide, and never kept, recorded or reported.
 */
const FIREWALL_BLOCKS: readonly { by: string; header: (headers: Record<string, string>) => boolean; page?: RegExp }[] = [
  // Firewall rules and bot management that say in a header what they did to the request.
  { by: "Cloudflare", header: (h) => h["cf-mitigated"] !== undefined },
  { by: "Vercel", header: (h) => h["x-vercel-mitigated"] !== undefined },
  { by: "AWS WAF", header: (h) => h["x-amzn-waf-action"] !== undefined },
  { by: "Sucuri", header: (h) => h["x-sucuri-block"] !== undefined },
  // Block pages: Cloudflare's ("Sorry, you have been blocked"), CloudFront's "Request blocked" (AWS WAF), Akamai's
  // "Access Denied" with its reference number, and Imperva's incident page.
  { by: "Cloudflare", header: (h) => h["cf-ray"] !== undefined, page: /\bcf-error-details\b|\byou have been blocked\b|\bused Cloudflare to restrict access\b/i },
  { by: "AWS WAF", header: (h) => h["x-amz-cf-id"] !== undefined, page: /\bRequest blocked\b[^]*\bGenerated by cloudfront\b/i },
  { by: "Akamai", header: (h) => /\bAkamaiGHost\b/i.test(h["server"] ?? ""), page: /\bReference(?:\s|&#32;)*(?:#|&#35;)\s*\d+(?:\.|&#46;)[0-9a-f]+/i },
  { by: "Imperva", header: (h) => h["x-iinfo"] !== undefined || /\b(incapsula|imperva)\b/i.test(h["x-cdn"] ?? ""), page: /\bIncapsula incident ID\b|_Incapsula_Resource/i },
];

/** How much of a block page is read: the first `bytes` of one no longer than `largest`, waited for `waitMs` at most. */
export const BLOCK_PAGE = { bytes: 64 * 1024, largest: 512 * 1024, waitMs: 3_000 } as const;

/**
 * The firewall or bot-management service that blocked a request, told by its answer: its status, its headers, and
 * the page it answered with where that has been read (`page`). Undefined for a refusal that is the website's own.
 */
export function firewallBlock(status: number, headers: Record<string, string>, page?: string): string | undefined {
  if (!BLOCK_STATUSES.has(status)) return undefined;
  return FIREWALL_BLOCKS.find((block) => block.header(headers) && (block.page === undefined || (page !== undefined && block.page.test(page))))?.by;
}

/** Whether an answer may be a firewall's block page, which has to be read to tell (`firewallBlock`). */
function mayBeBlockPage(status: number, headers: Record<string, string>): boolean {
  if (!BLOCK_STATUSES.has(status) || !/\btext\/html\b/i.test(headers["content-type"] ?? "")) return false;
  if (Number(headers["content-length"] ?? "0") > BLOCK_PAGE.largest) return false;
  return FIREWALL_BLOCKS.some((block) => block.page !== undefined && block.header(headers));
}

// ---- what an action would do ---------------------------------------------------------------------------------

/** What a payment logo is called, which says how one may pay later on, and not that this pays: "Pay in 3 parts", "Pay later", "Pay with a card". */
const WAY_TO_PAY = /^\s*pay\s+(in\s+\w+|later|with)\b/i;

/** What the folder of deleted things is called, as part of a pattern: "Deleted items", "Recently deleted". */
export const DELETED_THINGS = String.raw`(recently\s+)?deleted(\s+(items|files|folders|documents|messages|e?-?mails?|notes|photos|pictures|images|videos|things|records|entries|chats|conversations))?`;

/**
 * What the element an action names is, and what clicking it, or pressing Enter in it, would send. Run in the page.
 * `pressed`: Enter is pressed, so a text field submits its form as a user's Enter does.
 * Every name is read as it is seen: the characters that draw nothing (the Unicode format class: zero-width characters,
 * the soft hyphen, the bidirectional controls) are taken out before anything is matched, so "De<zero-width>lete" is
 * "Delete" to every rule, in every session.
 * `ownWords` (an agent session's): an element that lies in no control is named by its own words only, the text that
 * is directly in it, and not by the words of everything inside it. A click at a place names whatever is there, a
 * container or the page's body among them, and those hold the words of every control on the page. What the page draws
 * as something to press is still a control for this, although it is none by its markup: an element under the hand
 * pointer, as far up as the pointer holds, or with a click handler written on it or on what holds it. It is named by
 * all its words, so a press on the icon beside a label is a press on what the label says. The page's body never
 * counts as one, and neither does a field. Nor does what is too much to be one thing to press: an element with many
 * words (more than 120 characters) or one that takes up half the window or more, which is a wrapper with a handler
 * for the whole application, or a part of the page the pointer was put on as a whole. And where the page puts the
 * hand pointer on its body or its root, the pointer says nothing about any one element.
 *
 * `hands`: whether a picture that has the hand pointer for itself, and not what holds it, is read as a part of what holds
 * it. Without that it is a control beside it, as a button there is.
 *
 * It leaves `facts` (`ControlFacts`), and the elements it read them of: `within`, the control by its markup, and
 * `pressable`, the one by the pointer or the handler. So the safeguards read a control and an agent session holds a
 * press to that reading (`agent/press.ts`) with one and the same script.
 */
export const READ_CONTROL = `
  ${NATIVE}
  const squash = (value) => String(value || "").replace(/\\p{Cf}/gu, "").replace(/\\s+/g, " ").trim().slice(0, 300);
  const attr = (node, name) => (node && node.getAttribute ? node.getAttribute(name) || "" : "");
  const methodOf = (node, form) => {
    const own = attr(node, "formmethod").toLowerCase();
    const raw = own || attr(form, "method").toLowerCase();
    return raw === "post" || raw === "dialog" ? raw : "get";
  };
  const actionOf = (node, form) => {
    const raw = attr(node, "formaction") || attr(form, "action") || location.href;
    try { return new URL(raw, document.baseURI).href; } catch (e) { return location.href; }
  };
  const submitter = (node) => !!node && ((node.tagName === "BUTTON" && (attr(node, "type") || "submit").toLowerCase() === "submit") || (node.tagName === "INPUT" && ["submit", "image"].includes((attr(node, "type") || "").toLowerCase())));
  const formOf = (node) => (node && node.form instanceof HTMLFormElement ? node.form : node && node.closest ? node.closest("form") : null);
  const controls = 'button, input[type="submit"], input[type="image"], input[type="button"], input[type="reset"], a[href], [role="button"], [role="link"], [role="menuitem"]';
  const within = el.closest(controls);
  const control = within || el;
  let pressable = null;
  const wholePage = (node) => node.tagName === "BODY" || node.tagName === "HTML";
  const small = (node) => {
    const place = node.getBoundingClientRect();
    return String(native(node, "innerText") || "").replace(/\\s+/g, " ").trim().length <= 120 && place.width * place.height < (innerWidth * innerHeight) / 2;
  };
  if (ownWords && !within && !["INPUT", "SELECT", "TEXTAREA", "OPTION"].includes(el.tagName)) {
    const everywhere = [document.documentElement, document.body].some((node) => node && getComputedStyle(node).cursor === "pointer");
    if (!everywhere) for (let node = el; node && !wholePage(node) && getComputedStyle(node).cursor === "pointer" && small(node); node = native(node, "parentElement")) pressable = node;
    const written = el.closest("[onclick]");
    if (written && !wholePage(written) && small(written) && (!pressable || written.contains(pressable))) pressable = written;
  }
  let form = formOf(control) || formOf(el);
  let submits = false;
  let method = null;
  let action = null;
  const textField = el.tagName === "INPUT" && !["button", "checkbox", "radio", "reset", "file", "color", "range", "submit", "image", "hidden"].includes((attr(el, "type") || "text").toLowerCase());
  if (pressed && textField && formOf(el)) {
    form = formOf(el);
    const first = Array.from(form.querySelectorAll("button, input")).find(submitter);
    submits = true;
    method = methodOf(first, form);
    action = actionOf(first, form);
  } else if (submitter(control) && formOf(control)) {
    form = formOf(control);
    submits = true;
    method = methodOf(control, form);
    action = actionOf(control, form);
  }
  // A part of a picture may be a link as well (an image map). A link in a drawing (SVG) keeps its address in another way, and may write it as "xlink:href".
  const anchor = control.closest ? control.closest("a[*|href], area[href]") : null;
  const leadsTo = (link) => {
    if (typeof link.href === "string") return link.href;
    try { return new URL(link.href.baseVal, document.baseURI).href; } catch (e) { return location.href; }
  };
  // Written as a link, and no address of its own: a place on this very page at most, so what it does a script does. "#/basket" is an address, that of a page the site's own script draws.
  const written = anchor ? String(anchor.getAttribute("href") ?? anchor.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "").trim() : "";
// One to a place that is drawn on the page, and that names no script of its own, scrolls there and does no more.
  const scrolls = () => {
    if (Array.from(anchor.attributes).some(({ name }) => /^(on|@|v-on:|x-on:|ng-|hx-|wire:|data-(action|method|remote|toggle|bs-))/i.test(name))) return false;
    if (/^#top$/i.test(written)) return true;
    let place = written.slice(1);
    try { place = decodeURIComponent(place); } catch (e) { /* as it is written */ }
    const there = document.getElementById(place) || document.getElementsByName(place)[0];
    return !!there && there.getClientRects().length > 0;
  };
  const leadsNowhere = !!anchor && (written === "" || /^javascript:/i.test(written) || (written[0] === "#" && (/^#!?\\/./.test(written) ? anchor.hasAttribute("onclick") : !scrolls())));
  // To a place on the page it stands on, written with or without the page's own address. What a script does as it is pressed, nobody can see here.
  const toAPlace = !!anchor && !leadsNowhere && leadsTo(anchor).includes("#") && !/#!?\\//.test(leadsTo(anchor)) && leadsTo(anchor).split("#")[0] === location.href.split("#")[0];
  const fields = [];
  if (form) {
    const all = Array.from(form.querySelectorAll("input, select, textarea"));
    const id = attr(form, "id");
    if (id) all.push(...Array.from(document.querySelectorAll('[form="' + CSS.escape(id) + '"]')).filter((node) => node.matches("input, select, textarea")));
    for (const field of all.slice(0, 200)) {
      const labels = field.labels ? Array.from(field.labels).map((label) => label.innerText).join(" ") : "";
      const value = typeof field.value === "string" ? field.value : "";
      fields.push({
        type: (attr(field, "type") || field.tagName).toLowerCase(),
        text: squash([attr(field, "name"), attr(field, "id"), attr(field, "autocomplete"), attr(field, "placeholder"), attr(field, "aria-label"), labels].join(" ")),
        value: value.length <= 300 ? value : "",
      });
    }
  }
  // The button whose name and value go with the form: the one pressed, or the first of the form at Enter.
  const sender = !submits ? null : submitter(control) && !(pressed && textField) ? control : Array.from(form.querySelectorAll("button, input")).find(submitter);
  const holds = (outer, inner) => {
    for (let at = inner; at; at = holder(at)) if (at === outer) return true;
    return false;
  };
  const seenOn = (root) => {
    const lines = new Map();
    let left = 400;
    const add = (line, text) => { if (squash(text)) lines.set(line, (lines.get(line) || []).concat(String(text))); };
    const read = (node, line) => {
      if (left-- <= 0) return;
      const kind = native(node, "nodeType");
      if (kind === 3) return add(line, node.nodeValue);
      if (kind !== 1 || (node !== root && node.matches(controls) && !holds(node, el))) return;
      const style = getComputedStyle(node);
      if (style.display === "none") return;
      const own = /^(inline|contents)/.test(style.display) ? line : node;
      if (node !== root && attr(node, "alt")) add(own, " " + attr(node, "alt") + " ");
      const inside = native(node, "shadowRoot");
      const shown = inside ? inside.childNodes : node.localName === "slot" && node.assignedNodes().length > 0 ? node.assignedNodes({ flatten: true }) : native(node, "childNodes");
      if (style.visibility === "hidden") { for (const one of shown) if (native(one, "nodeType") === 1) read(one, own); }
      else for (const one of shown) read(one, own);
    };
    read(root, root);
    return Array.from(lines.values()).flatMap((parts) => [squash(parts.join("")), squash(parts.join(" "))]);
  };
  // An icon font writes the name of its picture as text ("remove" is a minus sign, "delete" a bin): that is no word a
  // visitor sees. Only by the first font of the list, as an ordinary list of fonts often ends in one that draws signs.
  const drawsSigns = (style) => /^["']?material[\\s_-]*(design[\\s_-]*)?(icons?|symbols?)/i.test(style.fontFamily);
  const signsAmong = (nodes) => nodes
    .filter((one) => native(one, "childElementCount") === 0 && drawsSigns(getComputedStyle(one)))
    .map((one) => squash(native(one, "textContent")))
    .filter((text) => /^[a-z0-9_]+$/.test(text));
  const signsIn = (node) => signsAmong([node, ...Array.from(node.querySelectorAll('i, span, mat-icon, md-icon, [class*="material" i]')).slice(0, 100)]);
  const wordsOf = (node) => squash(signsIn(node).reduce((rest, sign) => rest.replace(sign, " "), String(native(node, "innerText") || "")));
  const name = squash(
    pressable
      ? attr(pressable, "aria-label") || wordsOf(pressable) || attr(pressable, "title") || attr(pressable, "alt")
      : ownWords && !within
      ? attr(control, "aria-label") || (["INPUT", "SELECT", "TEXTAREA"].includes(control.tagName) ? "" : Array.from(native(control, "childNodes")).filter((node) => node.nodeType === 3).map((node) => node.nodeValue).join(" ")) || attr(control, "title") || attr(control, "alt")
      : attr(control, "aria-label") || wordsOf(control) || native(control, "value") || attr(control, "title") || attr(control, "alt")
  );
  let pictured = [];
  const also = (() => {
    if (el.matches('textarea, select, option, input:not([type="button"], [type="submit"], [type="reset"], [type="image"])')) return [];
    let drawing = el;
    while (native(drawing, "ownerSVGElement")) drawing = native(drawing, "ownerSVGElement");
    const lead = pressable || within || drawing;
    const worded = (text) => /\\p{L}{2}/u.test(text);
    const byId = (node, name) => attr(node, name).split(/\\s+/).filter(Boolean).slice(0, 5).map((id) => { const one = node.getRootNode().getElementById?.(id); return one ? one.textContent : ""; }).join(" ");
    // Not \`children\`: a form with a field of that name answers with the field.
    const parts = (node) => Array.from(native(node, "childNodes")).filter((one) => native(one, "nodeType") === 1);
    const notes = (node) => [
      ...["aria-label", "title", "alt", "data-tooltip", "data-tooltip-content", "data-tip", "data-title", "data-original-title", "data-bs-original-title", "data-bs-title"].map((name) => attr(node, name)),
      byId(node, "aria-labelledby"),
      ...(node.localName === "svg" || native(node, "ownerSVGElement") ? parts(node).filter((one) => one.localName === "title").map((one) => one.textContent) : []),
    ];
    // From what is pressed up to the control, and what is drawn inside it, without other controls in there.
    const path = [];
    for (let node = el; node && path.length < 30; node = holder(node)) { path.push(node); if (node === lead) break; }
    const byItself = (one) => one.matches(controls) || (!hands && getComputedStyle(one).cursor === "pointer" && getComputedStyle(holder(one)).cursor !== "pointer");
    const inner = [];
    const walk = (node) => {
      for (const one of [...(native(node, "shadowRoot") ? parts(native(node, "shadowRoot")) : []), ...parts(node)]) {
        if (inner.length >= 200) return;
        if ((byItself(one) && !holds(one, el)) || (one.checkVisibility && !one.checkVisibility())) continue;
        inner.push(one);
        walk(one);
      }
    };
    // Of a drawing that is no control, only the part that is pressed: another part of it may do something else.
    const alone = !within && !pressable && drawing !== el;
    walk(alone ? el : lead);
    const loose = ownWords && !within && !pressable;
    const written = (node) => Array.from(native(node, "childNodes")).filter((one) => one.nodeType === 3).map((one) => one.nodeValue).join(" ");
    const textsIn = (node) => Array.from(node.querySelectorAll("text")).map((one) => one.textContent);
    const texts = !alone || textsIn(lead).length === 1 ? textsIn(lead) : el.localName === "text" ? [native(el, "textContent")] : textsIn(el);
    const shown = squash(lead.tagName === "INPUT" ? lead.value : native(lead, "innerText") === undefined ? texts.join(" ") : loose ? written(lead) : wordsOf(lead));
    // What shows no word is read by its pictures and notes; what no word names at all, by everything that is written of it.
    const silent = !worded(shown);
    // A link with an address of its own opens a page: what is in its picture says what that page is of, more often than not.
    const opens = !!within && within.matches("a[href], area[href]") && !/^\\s*(#|javascript:|$)/i.test(attr(within, "href"));
    // Its own notes, and those of the parts from what is pressed up to it. A picture in it is read as one, wherever in it is pressed.
    const picture = (one) => !!native(one, "ownerSVGElement") || one.matches('svg, img, [role="img"]');
    const own = path.filter((one) => one === lead || !(opens || ((within || pressable) && picture(one)))).flatMap(notes);
    const unnamed = silent && ![name, ...own].some(worded);
    // A question or an explanation is not what the control does: "How do I delete my account?", "Cancel any time".
    const tells = (text) => /\\b(how|why|when|what|where|which|whether) (to|do|does|did|can|could|is|are|will|would|should|happens?)\\b/i.test(text) || /\\bcancel\\b.*\\b(any ?time|up to|until|within|before|free)\\b/i.test(text);
    const begins = (text) => /^(delete|remove|erase|discard|destroy|purge|unsubscribe|pay)\\b/i.test(squash(text));
    const brief = (text) => squash(text).split(" ").length <= 4 || begins(text);
    // Beside words, a part counts that says it deletes: the cross of a filter says "Remove", a logo "Pay in 3 parts".
    const deletes = (text) => /^(delete|erase|discard|destroy|purge)\\b|^(trash|bin)$/i.test(squash(text));
    const names = [shown, ...own.filter((text) => (silent && !worded(name)) || brief(text))];
    if (silent || !opens) names.push(...inner.flatMap(notes).filter(!unnamed ? deletes : opens ? begins : brief));
    // Every short name of what is in it. Beside words a payment logo is no more than a way to pay.
    const drawnAs = (text) => text !== "" && brief(text) && !tells(text) && (silent || !${WAY_TO_PAY}.test(text));
    pictured = inner.flatMap(notes).map(squash).filter(drawnAs);
    if (unnamed) names.push(...[byId(lead, "aria-describedby"), attr(lead, "aria-description"), attr(lead, "uk-tooltip")].filter(brief));
    // Around a control that nothing names, as long as nothing else is in there: a note is often put on what holds it.
    for (let node = holder(lead), left = 3; unnamed && node && !wholePage(node) && left > 0; node = holder(node), left--) {
      const notesUp = Array.from(node.querySelectorAll('[role="tooltip"], [class*="tooltip" i]')).filter((one) => !holds(one, lead) && !holds(lead, one));
      const rest = notesUp.reduce((text, one) => text.replace(squash(native(one, "innerText")), " "), squash(native(node, "innerText")));
      if (worded(rest) || node.querySelectorAll(controls).length > (within ? 1 : 0)) break;
      names.push(...[...notes(node), ...notesUp.map((one) => native(one, "textContent"))].filter(brief));
    }
    // What the page's style writes and draws: words, a sign of an icon font, the file of a picture.
    const signs = [...(within || pressable ? signsIn(lead) : []), ...signsAmong([lead, ...inner])];
    const files = [];
    for (const node of [lead, ...inner.slice(0, 50)]) {
      for (const part of ["", "::before", "::after"]) {
        const style = getComputedStyle(node, part);
        const text = part && /^"/.test(style.content) ? squash(style.content.replace(/"/g, " ")) : "";
        if (text && drawsSigns(style)) signs.push(text);
        else if (text && (unnamed ? brief : deletes)(text)) names.push(text);
        else if (drawnAs(text)) pictured.push(text);
        files.push(...Array.from((style.backgroundImage + " " + (style.maskImage || "")).matchAll(/url\\(["']?([^"')]+)/g), (found) => found[1]));
      }
      if (node.matches("img, input, image")) files.push(attr(node, "src"), attr(node, "href"), attr(node, "xlink:href"));
    }
    const plain = [...new Set(names.map(squash))].filter((text) => text && !tells(text) && !(/^pay\\b/i.test(text) && lead.matches('[aria-pressed], [aria-checked], [role="radio"], [role="tab"], [role="option"]')));
    // What the page itself calls the control and what is drawn on it, in words: "List_deleteButton__3x" is "list delete button 3x".
    const apart = (text) => " " + text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").toLowerCase() + " ";
    const calls = (node) => [...attr(node, "class").split(/\\s+/), ...["id", "name", "icon", ...node.getAttributeNames().filter((one) => one.startsWith("data-"))].map((one) => attr(node, one)).filter((text) => text.length <= 80), ...(node.localName === "use" ? [attr(node, "href"), attr(node, "xlink:href")].map((address) => address.split(/[/#]/).pop()) : [])].filter(Boolean).map(apart);
    const other = / (chip|tag|token|filter|search|close|dismiss|dialog|modal|key|keypad|restore|undo|slash|off|arrow|auto) /;
    const bin = (words) => !other.test(words) && (/ (trash|garbage|dustbin|wastebasket|wastebin)\\d* | recycle bin | icon bin | bin icon /.test(words) || (/ delete /.test(words) && / (icon|anticon|mdi|outlined?|forever|sweep) /.test(words)));
    const called = [...path, ...inner].flatMap(calls);
    // Bulma draws its closing cross by the class "delete" and nothing else.
    const cross = (words) => words === " delete " && !!lead.closest('.notification, .message, .modal, .tag, .tags, dialog, [role="dialog"], [role="alert"]');
    const settled = [name, ...plain].some((text) => /^(close|cancel|dismiss|hide|undo|restore|recover|(clear|reset)( all| the)?( filters?| search| selection)?$)\\b/i.test(text));
    // A file named as an icon is, not a photograph: trash.svg, icon-delete-white.png.
    const icon = (address) => !/^data:/i.test(address) && /^ (icons? )?(trash|bin|delete|garbage)( (icon|can|bin|outlined?|alt|solid|black|white|red|grey|gray|\\d+))* $/.test(apart(address.split(/[?#]/)[0].split("/").pop().replace(/\\.(svg|png|gif)$/i, "")));
    const drawn = /[\\u{1F5D1}\\u{1F6AE}]/u.test(shown) || signs.some((text) => /(^|_)delete(_|$)/.test(text) && !other.test(apart(text))) || called.some(bin) || files.some(icon);
    const only = unnamed && !/\\u232B/.test(shown) && called.some((words) => / delete /.test(words) && !other.test(words) && !cross(words));
    if ((drawn && (!opens || silent) && !settled) || only) plain.push("Delete");
    // What a longer name says in full of a filter and the like is not said again: "Remove" on what is called "Remove all filters".
    const inFull = (one, longer) => longer.length > one.length && /\\b(filters?|search|selection|sort(ing)?)\\b/i.test(longer) && longer.toLowerCase().includes(one.toLowerCase());
    return plain.filter((one) => one !== name && ![name, ...plain].some((longer) => inFull(one, longer)));
  })();
  const said = { own: [], around: [] };
  if (ownWords) {
    const thing = within || pressable;
    const labels = Array.from(native(el, "labels") || []);
    const given = ["aria-label", "title", "alt"].map((name) => squash(attr(thing || el, name)));
    if (thing) said.own = [...given, squash(thing.tagName === "INPUT" ? thing.value : ""), ...seenOn(thing)];
    else {
      said.own = [...given, squash(Array.from(native(el, "childNodes")).filter((node) => node.nodeType === 3).map((node) => node.nodeValue).join(" ")), ...labels.flatMap(seenOn)];
      let part = null;
      for (let node = el; node && !wholePage(node) && small(node); node = holder(node)) part = node;
      if (part) said.around = seenOn(part);
    }
    said.own.push(...also);
  }
  const facts = {
    name,
    also,
    pictured,
    href: anchor ? leadsTo(anchor) : null,
    leadsNowhere,
    toAPlace,
    submits,
    method,
    action,
    fields,
    adds: sender ? [attr(sender, "name"), String(sender.value || "").slice(0, 300)] : [],
    formName: form ? squash([attr(form, "aria-label"), attr(form, "name"), attr(form, "id"), attr(form, "class"), attr(form, "action")].join(" ")) : "",
    said,
  };
`;
const INSPECT_CONTROL = `${READ_CONTROL}
  return facts;
`;
export type ControlFacts = {
  name: string;
  /**
   * Every other way it says what it is, for the rules that read a name: the words it shows where another name is given
   * to it, a note that comes up over it, the names of the pictures on it; and "Delete" where it says nothing in words
   * and the page calls its picture so. Not what `name` says in full already, and never of a field.
   */
  also: string[];
  /**
   * What the pictures and parts inside it are called, each by its short names, whatever words it shows itself: "Remove"
   * on the cross in "Blue mug". Read where a test may change the website, by the rules on deleting, on other people and
   * on paying (`checkControl`) and for what the instructions rule out. A read-only test reads `also` alone.
   */
  pictured: string[];
  href: string | null;
  /** Whether it is written as a link and has no address of its own ("#", "javascript:", none): it acts by a script, as a button does. */
  leadsNowhere: boolean;
  /** Whether it is a link to a place on the page it stands on. */
  toAPlace: boolean;
  submits: boolean;
  method: "get" | "post" | "dialog" | null;
  action: string | null;
  fields: { type: string; text: string; value: string }[];
  /** What the button that sends the form adds to it: its own name and value. Empty where no form is sent. */
  adds: string[];
  formName: string;
  /**
   * In an agent session, every line that is seen written on it, whichever of them names it (`own`), and where it is no
   * control, on the small part of the page around it (`around`), without what other controls in there say. No rule of
   * the safeguards reads these: a press is held to them (`ALARMS`).
   */
  said: { own: string[]; around: string[] };
};

/** What a field is, for the rules on what may be typed into it. Run in the page. */
const INSPECT_FIELD = `
  const attr = (name) => el.getAttribute(name) || "";
  const labels = el.labels ? Array.from(el.labels).map((label) => label.innerText).join(" ") : "";
  return {
    type: (attr("type") || el.tagName).toLowerCase(),
    text: [attr("name"), attr("id"), attr("autocomplete"), attr("placeholder"), attr("aria-label"), labels].join(" ").replace(/\\p{Cf}/gu, "").replace(/\\s+/g, " ").trim().slice(0, 300),
  };
`;

/** Splits words a field's name runs together: "friend_email" and "friendEmail" read as "friend email". */
const words = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.[\]]+/g, " ");

/** Words of a control that deletes, removes or cancels something. */
export const DESTRUCTIVE = /\b(delete|remove|destroy|erase|discard|purge|trash|deactivate|terminate|revoke|unsubscribe|cancel|unlink|disconnect|close\s+(my\s+|your\s+|the\s+)?account)\b/i;
/** A control that only closes what is open, or clears a filter: no write. Allowed when it submits no form with POST. */
const DISMISS = /^\s*(cancel|close|dismiss|no|no,?\s+thanks|not\s+now|back|go\s+back|never\s*mind|keep(\s+it)?)\s*$/i;
/**
 * A control whose whole name says it clears a filter, a search, a sort or what is selected: "Clear filters", "Reset
 * search", "Remove filter". Only "remove" with a filter: "Remove selection" and "Remove saved search" can remove
 * something that was kept.
 */
const CLEARS_A_FILTER = /^\s*((clear|reset)(\s+(all|the|my))?(\s+(filters?|search|selection|sort|sorting))?|remove(\s+(all|the))?\s+filters?)\s*$/i;
/** A method that deletes, as an override names it (`_method`, `X-HTTP-Method-Override` and its kin). */
const DESTRUCTIVE_METHOD = /^\s*(delete|destroy|remove|purge)\s*$/i;
/** The headers with which a POST says it stands for another method. */
const OVERRIDE_HEADERS = ["x-http-method-override", "x-http-method", "x-method-override"];
/** The verbs a GraphQL operation's or field's name begins with when it deletes, removes, destroys or cancels. */
const DESTRUCTIVE_VERBS: ReadonlySet<string> = new Set(["delete", "remove", "destroy", "erase", "purge", "trash", "cancel", "revoke", "unsubscribe", "deactivate", "terminate"]);
/** Whether a name's first word is one of them: deleteItem, DeleteItem, remove_member, CANCEL_BOOKING; not removedAt. */
const destructiveName = (name: string): boolean => DESTRUCTIVE_VERBS.has((name.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[\s_-]+/)[0] ?? "").toLowerCase());

/**
 * Whether a write stands for a deletion although it is sent with another method: an override header or a `_method`
 * field (in the address, a form body or a JSON body) that names DELETE, or a GraphQL mutation whose operation name or
 * first field reads as delete, remove, destroy or cancel. The body is read here, in memory, to decide, and is never
 * kept, recorded or reported.
 */
export function deletesUnderAnotherName(url: URL, headers: Record<string, string>, body: string): boolean {
  if (OVERRIDE_HEADERS.some((name) => DESTRUCTIVE_METHOD.test(headers[name] ?? ""))) return true;
  if (DESTRUCTIVE_METHOD.test(url.searchParams.get("_method") ?? "")) return true;
  if (/(^|[&\s"'{,])_method"?\s*[=:]\s*"?(delete|destroy|remove|purge)\b/i.test(body)) return true;
  // Multipart: the field named _method, then its value.
  if (/name="_method"\r?\n\r?\n\s*(delete|destroy|remove|purge)\b/i.test(body)) return true;
  return graphqlAddressDeletes(url) || graphqlBodyDeletes(body);
}

/**
 * Whether a GraphQL operation deletes, as it is sent: with its text (`query`), or as a persisted operation that the
 * server keeps (an operation name, `extensions.persistedQuery`, a `doc_id` or an `id`, and no text), which is judged
 * by its operation name alone.
 */
function operationDeletes(query: string, operationName: string, persisted: boolean): boolean {
  if (query.trim() !== "") return graphqlDeletes(query, operationName);
  return (persisted || operationName !== "") && destructiveName(operationName);
}

/** The same, for an operation in an address's query string. */
export function graphqlAddressDeletes(url: URL): boolean {
  const params = url.searchParams;
  const persisted = ["extensions", "doc_id", "id"].some((name) => params.has(name));
  return operationDeletes(params.get("query") ?? "", params.get("operationName") ?? "", persisted);
}

/** The GraphQL operations a JSON body carries (one, or a batch), each with its operation name. */
function graphqlBodyDeletes(body: string): boolean {
  if (!/mutation|"operationName"|"extensions"|"doc_id"/i.test(body)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return /\bmutation\b/i.test(body) && graphqlDeletes(body, "");
  }
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  return operations.some((op) => {
    if (op === null || typeof op !== "object") return false;
    const { query, operationName, extensions, doc_id: doc, id } = op as { query?: unknown; operationName?: unknown; extensions?: unknown; doc_id?: unknown; id?: unknown };
    const persisted = (extensions !== null && typeof extensions === "object" && "persistedQuery" in extensions) || doc !== undefined || id !== undefined;
    return operationDeletes(typeof query === "string" ? query : "", typeof operationName === "string" ? operationName : "", persisted);
  });
}

/** A value that says something was cancelled or deleted. */
const ENDED_STATE = /^\s*(cancel(l?ed)?|cancell?ation|delete[ds]?|remove[ds]?|destroy(ed)?|terminated?|revoked?|void(ed)?|trash(ed)?)\s*$/i;
/** The same said by a word of a longer value, in any case: CANCELED_BY_USER, deletedByAdmin, "Deactivated (admin)". */
const ENDED_WORD = /(?:^|[^A-Za-z])(cancell?ed|delete[ds]?|deactivated?)(?![A-Za-z])/i;
/** A field that holds what state something is in: status, state, orderStatus, subscription_state. */
const STATE_FIELD = /(^|[_\-.]|[a-z])(status|state)$/i;
/** The last word of a flag that marks something as deleted or cancelled when it is true: deleted, isDeleted, is_cancelled. */
const ENDED_FLAGS: ReadonlySet<string> = new Set(["deleted", "cancelled", "canceled", "deactivated"]);

/** Whether a field, by its name and the value sent for it, says that something is cancelled or deleted. */
function endsByField(key: string, value: unknown): boolean {
  if (STATE_FIELD.test(key) && typeof value === "string" && (ENDED_STATE.test(value) || ENDED_WORD.test(words(value)))) return true;
  const last = words(key).trim().split(/\s+/).pop()?.toLowerCase() ?? "";
  return ENDED_FLAGS.has(last) && (value === true || value === 1 || (typeof value === "string" && /^\s*(true|1)\s*$/i.test(value)));
}

/** Whether an object is a JSON Patch operation that sets a field so (`endsByField`): {op: "replace", path: "/status", value: "cancelled"}. */
function endsByPatch(operation: object): boolean {
  const { op, path, value } = operation as { op?: unknown; path?: unknown; value?: unknown };
  return typeof op === "string" && /^(replace|add)$/i.test(op) && typeof path === "string" && endsByField(path.split("/").pop() ?? "", value);
}

/** What a framework calls data that it hands to a function of its server, and what it puts before the name of each field of a form (React). */
const DATA_BY_NUMBER = /^_?\d+$/;
const NUMBERED = /^_?\d+_(?=.)/;

/**
 * The fields of a multipart/form-data body: each part's name, and its value up to the end of its first line. Of a form that a
 * framework hands to a function of its server, each field has a number before its name ("_1_email"), and what else is handed over
 * stands as data under a number alone: there a field goes by its own name. Such a form is known by all of its names together, as a
 * page may number its own. The data is left as the one text it is: it may be what the last answer left, or what somebody may do, and
 * is no field of the form, neither one that is judged nor one that says what the form is for.
 */
function multipartFields(body: string): [string, string][] {
  const fields = [...body.matchAll(/content-disposition:\s*form-data;\s*name="([^"]*)"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]*)/gi)].map((part): [string, string] => [part[1]!, part[2]!]);
  const handed = fields.some(([key]) => DATA_BY_NUMBER.test(key)) && fields.every(([key]) => DATA_BY_NUMBER.test(key) || NUMBERED.test(key));
  return handed ? fields.map(([key, value]) => [key.replace(NUMBERED, ""), value]) : fields;
}

/**
 * Whether a write sets something's status or state to cancelled or deleted, or a flag that marks it so to true: in a
 * JSON body (at any depth, JSON Patch operations among it), a multipart body (what a FormData request and a form sent
 * as multipart/form-data send) or a form body. Read in memory to decide, never kept. "Cancel" on a control may only
 * close a dialog; this catches the cancellation it sends all the same.
 */
export function setsEndedState(body: string): boolean {
  if (!/status|state|delet|cancel|deactivat/i.test(body)) return false;
  const walk = (value: unknown, depth: number): boolean => {
    if (depth > 8 || value === null || typeof value !== "object") return false;
    if (endsByPatch(value)) return true;
    return Object.entries(value).some(([key, inner]) => endsByField(key, inner) || walk(inner, depth + 1));
  };
  try {
    return walk(JSON.parse(body), 0);
  } catch {
    // Not JSON: a multipart or a form body, or one that cannot be read, which is judged as a form body.
  }
  // "list[status]" is judged as "status".
  const field = (key: string) => key.replace(/\]$/, "").split("[").pop() ?? key;
  if (/content-disposition:\s*form-data/i.test(body)) return multipartFields(body).some(([key, value]) => endsByField(field(key), value));
  try {
    return [...new URLSearchParams(body)].some(([key, value]) => endsByField(field(key), value));
  } catch {
    return false;
  }
}

/** Whether a GraphQL document holds a mutation that deletes: by its operation name, or by a field of its selection. */
function graphqlDeletes(query: string, operationName: string): boolean {
  if (!/\bmutation\b/.test(query)) return false;
  if (destructiveName(operationName)) return true;
  for (const match of query.matchAll(/\bmutation\b\s*([A-Za-z_][\w]*)?\s*(\([^)]*\))?\s*(@[^{]*)?\{([^]*)/g)) {
    if (match[1] && destructiveName(match[1])) return true;
    // The fields the mutation selects: each name that begins a selection, aliases included ("gone: deleteItem"), and
    // each field of its own selection, with arguments or a selection of its own or with neither ("deleteAll").
    for (const field of (match[4] ?? "").matchAll(/(?:^|[{\s,])(?:[A-Za-z_]\w*\s*:\s*)?([A-Za-z_]\w*)\s*[({]/g)) {
      if (destructiveName(field[1]!)) return true;
    }
    if (topLevelFields(match[4] ?? "").some(destructiveName)) return true;
  }
  return false;
}

/**
 * The fields a selection selects at its top level, by name, aliases set aside: "gone: deleteItem(id: 1) { id } other }"
 * gives deleteItem and other. `selection` begins just after its opening brace.
 */
function topLevelFields(selection: string): string[] {
  const fields: string[] = [];
  let depth = 0;
  let aliased = false;
  for (const [token] of selection.matchAll(/"(?:[^"\\]|\\.)*"|[A-Za-z_]\w*|[{}()[\]:]/g)) {
    if (token === "{" || token === "(" || token === "[") depth += 1;
    else if (token === "}" || token === ")" || token === "]") {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth > 0 || token.startsWith('"')) continue;
    else if (token === ":") aliased = true;
    else if (aliased) {
      fields[fields.length - 1] = token;
      aliased = false;
    } else fields.push(token);
  }
  return fields;
}

/**
 * The same, in the address a write or a form is sent to: a path segment or query part that names the deletion. Not
 * applied to an address that is only opened (a navigation, a link): opening an address is a read, unless it acts
 * when opened (`actsWhenOpened`).
 */
export const DESTRUCTIVE_PATH = /(^|[/_.\-?&=])(delete|remove|destroy|erase|purge|deactivate|terminate|revoke|unsubscribe|cancel|cancellation|unlink|disconnect|close-account)(?=$|[/_.\-?&=#])/i;
/** An address that unsubscribes when it is opened. */
const UNSUBSCRIBES = /(^|[/_.\-?&=])(unsubscribe|opt-?out)(?=$|[/_.\-?&=#])/i;
/** An address about deleting or closing an account, a profile or a membership. */
const ENDS_AN_ACCOUNT =
  /(account|profile|user|member|membership|subscription)s?\b[^?#]*\b(delete|deletion|destroy|close|closure|cancel|cancellation|deactivate|terminate|remove)|(delete|deletion|destroy|close|closure|cancel|cancellation|deactivate|terminate|remove)[^?#]*(account|profile|user|member|membership|subscription)/i;
/** A confirmation, or a token that stands for one: a query parameter, or a long opaque path segment. */
const CONFIRMED = /confirm|[?&](token|code|key|sig|signature|hash|t)=|\/[A-Za-z0-9_-]{20,}(?=$|[/?#])/i;

/**
 * Whether opening an address acts: it unsubscribes, or it confirms an account's deletion or closure with a token.
 * Opening any other address is a read, whatever its path is called.
 */
export function actsWhenOpened(address: string): boolean {
  // A server reads "%75nsubscribe" as "unsubscribe": the address is matched as written and as it decodes.
  return [address, decoded(address)].some((one) => UNSUBSCRIBES.test(one) || (ENDS_AN_ACCOUNT.test(one) && CONFIRMED.test(one)));
}

// ---- deleting, whatever it is called: an agent's own test that may change the website (`SessionGuard.mayChange`) ----

/** A name as its words, small: "DeleteConfirmed" and "move_to_trash" as "delete confirmed" and "move to trash". */
const wordsIn = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter((word) => word !== "");
/** What changes only what a page shows: a filter is removed, and nothing is. */
const ONLY_SHOWN = /^(filters?|facets?|search|sort|selection)$/;
/** What a setting, a right or a question about deleting begins with: "autoDelete", "canDelete", "showTrash", "undoDelete". */
const ABOUT_DELETING = /^(on|auto|can|may|set|get|show|hide|list|count|enable|disable|toggle|update|undo|notify)$/;
/** Whether a word is one for deleting, alone or joined to what follows it without a mark ("deletepost"). */
const takesAway = (word = ""): boolean => DESTRUCTIVE_VERBS.has(word) || IN_ONE_WORD.test(word);
/** Such a word with what it is done to, written as one: "deletepost", "removeitem", "cancelbooking". Not "remover" or "cancelled". */
const IN_ONE_WORD = /^(?:delete(?!d)|remove(?!d|able)|cancel(?!l|ed|able|ing)|deactivate(?!d))[a-z]{3,}$/;
/** Whether the name of a doing, as code calls it, says that something is deleted: "delete", "itemDelete", "BULK_DELETE". Never a text: a name has no spaces. */
const saysDeletes = (name: string): boolean => {
  const words = wordsIn(name);
  return name.length <= 80 && !/\s/.test(name.trim()) && words.some(takesAway) && !words.some((word) => ONLY_SHOWN.test(word)) && !ABOUT_DELETING.test(words[0]!);
};
/** What a whole thing is emptied by ("clearList", "empty_trash"). Alone it may be said of what is shown, or be a colour. */
const EMPTIES = /^(clear|empty)$/;
/** Whether a value says what is emptied before it says so: "list.clear", "list/empty". Not a filter or a search. */
const emptiesNamed = (value: string): boolean => /^[\w-]+[./:](clear|empty)$/i.test(value.trim()) && !wordsIn(value).some((word) => ONLY_SHOWN.test(word));
/** What is closed or wiped where an account is, and stays what it was where it is a ticket or a window. */
const ACCOUNT_PART = /^(my-?)?(accounts?|profiles?|memberships?|users?|me)$/i;
/** Whether the name of a doing says that something is gone after it: deleted, emptied, or an account that is closed. */
const saysEnds = (name: string): boolean => {
  if (saysDeletes(name)) return true;
  const words = wordsIn(name);
  if (name.length > 80 || /\s/.test(name.trim()) || words.length < 2 || words.some((word) => ONLY_SHOWN.test(word)) || ABOUT_DELETING.test(words[0]!)) return false;
  const [first, last] = [words[0]!, words[words.length - 1]!];
  return EMPTIES.test(first) || EMPTIES.test(last) || (/^(close|wipe)$/.test(first) && words.slice(1).some((word) => ACCOUNT_PART.test(word))) || (/^(close|wipe)$/.test(last) && words.slice(0, -1).some((word) => ACCOUNT_PART.test(word)));
};
/** What a page tells of itself where it counts what visitors do: that something was seen or pressed, and not what is to be done. */
const SEEN_OF_IT = /^(click(ed)?|view(ed)?|open(ed)?|press(ed)?|show(n)?|hover|start(ed)?|impression|success|fail(ed)?|error|menu|modal|dialog|popup|window|banner|button|page)$/;
/** A field that says what is to be done. */
export const TO_DO_FIELD = /^_?(action|intent|op|operation|method|mode|do|cmd|command)$/i;
/** What a field is called that says where to go or what is shown of a deletion, and does none: "cancel_url", "deleteLabel". */
const SAID_OF_IT = /^(url|uri|link|href|path|page|text|label|title|message|policy|reason|icon|after|days)$/;
const isSaid = (value: unknown): boolean => (value !== null && typeof value === "object" ? Object.keys(value).length > 0 : !/^\s*(false|0|no|off|null|undefined|)\s*$/i.test(String(value)));
/**
 * Whether a field asks for a deletion by what it is there for: one for what is to be done, at any place ("action" with
 * "trash"), the button a page's own script names, or the box that a list of forms has for each of its rows.
 */
function asksByField(written: string, value: unknown): boolean {
  const key = innermost(written);
  if (typeof value === "string") {
    // "items.delete" and "ctl00$btnDelete" say it in their last part, and "Delete$0" in its first.
    const last = value.trim().split(/[.:/$#]/).pop()!;
    if (TO_DO_FIELD.test(key) && (/^del$/i.test(last) || emptiesNamed(value))) return true;
    if (TO_DO_FIELD.test(key) || /^__EVENTTARGET$/i.test(key)) return saysEnds(last);
    // As a page's own store names what is done to a part of it: "list/removeItem".
    if (/^type$/i.test(key)) return /^[\w-]+\/\w+$/.test(value.trim()) && (saysEnds(last) || emptiesNamed(value));
    // What has happened may be what is to be done, and a function goes by its file and its name ("items:remove").
    if (/^event$/i.test(key)) return saysEnds(last) && !wordsIn(last).some((word) => SEEN_OF_IT.test(word));
    if (/^(path|function|fn)$/i.test(key)) return /^[\w./-]+:\w+$/.test(value.trim()) && saysEnds(last);
    if (/^__EVENTARGUMENT$/i.test(key)) return saysDeletes(value.split("$")[0]!);
  }
  return (/^_(destroy|delete)$/i.test(key) || /^[\w-]+-\d+-DELETE$/.test(written)) && isSaid(value);
}
/** The name of a control without what says which kind it is or where it stands: "ctl00$btnDelete" as "Delete". */
const ofControl = (name: string): string => name.replace(/^.*\$/, "").replace(/^(btn|button|lnk|link|cmd|img|ibtn|lb)(?=[-_ ]|[A-Z])[-_ ]?/, "");
/** Whether a field at the top of what is sent asks for a deletion by its own name: "delete", "delete_item", "deleteIds". One further in may be a right or a setting. */
function asksByName(written: string, value: unknown): boolean {
  const words = wordsIn(ofControl(written.split("[")[0]!));
  if (!isSaid(value) || /\[[^\]\d]/.test(written) || SAID_OF_IT.test(words[words.length - 1] ?? "") || words.some((word) => ONLY_SHOWN.test(word))) return false;
  if (EMPTIES.test(words[0] ?? "") && words.length === 2) return /^(1|true|yes|on|clear|empty)\b/i.test(String(value).trim());
  // "Cancel" alone is what a button that goes back is called.
  return (takesAway(words[0]) && !(words[0] === "cancel" && words.length === 1)) || (words[0] === "deleted" && /^(at|on|by|date)$/.test(words[1] ?? ""));
}
/** "list[action]" is judged as "action". */
const innermost = (key: string): string => key.replace(/\]$/, "").split("[").pop() ?? key;

/** Every field a body holds, at any depth, by its name as written: of JSON, of a multipart body or of a form's. Read in memory to decide, and never kept. */
function fieldsIn(body: string): [key: string, value: unknown][] {
  const found: [string, unknown][] = [];
  const walk = (key: string, value: unknown, depth: number): void => {
    if (value === null || typeof value !== "object") found.push([key, value]);
    // What stands in a list goes by the list's name.
    else if (depth <= 8) for (const [name, inner] of Object.entries(value)) walk(Array.isArray(value) ? key : name, inner, depth + 1);
  };
  try {
    walk("", JSON.parse(body), 0);
    return found;
  } catch {
    // Not JSON: a multipart or a form body.
  }
  return (/content-disposition:\s*form-data/i.test(body) ? multipartFields(body) : [...new URLSearchParams(body)]);
}

/** The fields that stand in a part of their own, by the names of both: "recipient id" in `{ recipient: { id: 5 } }` and in "recipient[id]=5". */
function insideOf(url: URL, body: string): [name: string, value: unknown][] {
  const found: [string, unknown][] = [];
  const walk = (key: string, value: unknown, depth: number): void => {
    if (value === null || typeof value !== "object" || depth > 8) return;
    for (const [name, inner] of Object.entries(value)) {
      if (Array.isArray(value)) walk(key, inner, depth + 1);
      else if (inner !== null && typeof inner === "object") walk(name, inner, depth + 1);
      else if (key !== "") found.push([`${key} ${name}`, inner]);
    }
  };
  try {
    walk("", JSON.parse(body), 0);
  } catch {
    // A form's body: its fields are read by their names below.
  }
  const written = [...url.searchParams, ...(found.length > 0 ? [] : fieldsIn(body))].flatMap(([key, value]): [string, unknown][] => {
    const parts = key.split(/[[\]]+/).filter((part) => part !== "" && !/^\d+$/.test(part));
    return parts.length > 1 ? [[parts.slice(-2).join(" "), value]] : [];
  });
  return [...written, ...found];
}

/** The fields at the top of what a write sends, in its address and in its body, by their names as written. */
function topFieldsOf(url: URL, body: string): [key: string, value: unknown][] {
  const sent = [...url.searchParams] as [string, unknown][];
  try {
    const read: unknown = JSON.parse(body);
    return [...sent, ...(Array.isArray(read) ? read : [read]).flatMap((one): [string, unknown][] => (one !== null && typeof one === "object" ? Object.entries(one) : []))];
  } catch {
    return [...sent, ...fieldsIn(body)];
  }
}

/**
 * Whether a body is GraphQL that only asks: every operation in it a query, by what stands outside its braces, where a
 * word in a text, a note or a field's name counts for nothing. One that is sent by a name alone cannot be told to be.
 */
export function asksToRead(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  return operations.length > 0 && operations.every((operation) => {
    const query = (operation as { query?: unknown } | null)?.query;
    if (typeof query !== "string") return false;
    let depth = 0;
    let outside = "";
    for (const [token] of query.matchAll(/"""[^]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*|[A-Za-z_]\w*|[{}()]/g)) {
      if (token === "{" || token === "(") outside += depth++ === 0 ? ` ${token}` : "";
      else if (token === "}" || token === ")") depth -= 1;
      else if (depth === 0 && /^\w/.test(token)) outside += ` ${token}`;
    }
    return /^ (query\b|\{)/.test(outside.replace(/^( fragment \w+ on \w+ \{)+/, "")) && !/ (mutation|subscription)\b/.test(outside);
  });
}

/** What a body that only asks (`asksToRead`) holds beside its question: what that says it does counts all the same. */
function besideQuestion(body: string): string {
  const read: unknown = JSON.parse(body);
  const rest = (Array.isArray(read) ? read : [read]).map((one) => Object.fromEntries(Object.entries(one as object).filter(([key]) => !["query", "variables", "operationName", "extensions"].includes(key))));
  return rest.some((one) => Object.keys(one).length > 0) ? JSON.stringify(rest) : "";
}

/** Words for a doing: those of an address that says what asking for it does, and those of a change by its name. */
export const DOINGS: ReadonlySet<string> = new Set(
  "add like unlike dislike follow unfollow vote upvote downvote subscribe unsubscribe join leave buy reserve claim redeem accept approve decline reject confirm activate deactivate enable disable toggle save update submit send publish favorite favourite bookmark pin unpin enroll react increment decrement increase decrease create insert archive restore reset".split(" "),
);
const CHANGES: ReadonlySet<string> = new Set([...DOINGS, ..."mutation set edit change replace merge put patch upsert register sign signin signup signout log login logout place complete upload apply start begin post make pay finish move assign".split(" ")]);
/**
 * Whether a body is GraphQL that is sent by a number in place of its text, and that says by no name that it changes
 * anything: what it asks for cannot be read. Most are questions, and one that is a change by its name is none of these.
 */
export function askedByNumber(body: string): boolean {
  if (!/persistedQuery|"doc_id"/.test(body)) return false;
  try {
    const read: unknown = JSON.parse(body);
    const operations = (Array.isArray(read) ? read : [read]) as ({ query?: unknown; operationName?: unknown; extensions?: { persistedQuery?: unknown } | null; doc_id?: unknown } | null)[];
    return operations.length > 0 && operations.every((one) => {
      if (one === null || typeof one !== "object" || typeof one.query === "string" || (one.extensions?.persistedQuery === undefined && one.doc_id === undefined)) return false;
      const named = typeof one.operationName === "string" ? wordsIn(one.operationName) : [];
      return ![named[0], named[named.length - 1]].some((word) => word !== undefined && (CHANGES.has(word) || takesAway(word)));
    });
  } catch {
    return false;
  }
}

/** The numbers that what a body asks for goes by, where it is sent by those (`askedByNumber`): each once for every operation, and nothing for one that has none. */
function numbersIn(body: string): (string | undefined)[] {
  const read: unknown = JSON.parse(body);
  return ((Array.isArray(read) ? read : [read]) as { extensions?: { persistedQuery?: { sha256Hash?: unknown } | null } | null; doc_id?: unknown }[]).map((one) => {
    const number = one.extensions?.persistedQuery?.sha256Hash ?? one.doc_id;
    return typeof number === "string" || typeof number === "number" ? String(number) : undefined;
  });
}

/** What the GraphQL mutations a body carries are called: each operation's name, and the fields it selects first. */
export function mutationsIn(body: string): string[] {
  if (!/mutation/i.test(body)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = { query: body };
  }
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((operation) => {
    const { query, operationName } = (operation ?? {}) as { query?: unknown; operationName?: unknown };
    if (typeof query !== "string") return [];
    const mutations = [...query.matchAll(/\bmutation\b\s*([A-Za-z_]\w*)?[^{]*\{([^]*)/g)];
    return mutations.length === 0 ? [] : [...(typeof operationName === "string" ? [operationName] : []), ...mutations.flatMap((found) => [...(found[1] ? [found[1]] : []), ...topLevelFields(found[2]!)])];
  });
}

/** Whether a GraphQL operation that is known by its number and its name alone says by that name that it deletes: "ItemRemove". What is in it cannot be read. */
function storedDeletes(body: string): boolean {
  if (!/persistedQuery|"doc_id"/.test(body)) return false;
  try {
    const read: unknown = JSON.parse(body);
    return (Array.isArray(read) ? read : [read]).some((one) => {
      const { query, operationName } = (one ?? {}) as { query?: unknown; operationName?: unknown };
      return typeof query !== "string" && typeof operationName === "string" && saysEnds(operationName) && (!saysDeletes(operationName) || takesAway(wordsIn(operationName).pop()));
    });
  } catch {
    return false;
  }
}

/** What else says that one thing is ended: called off, closed or made void. */
const CALLS_OFF = /^(cancel|void|discard|del|close|deactivate)$/;
/** What a page tells of that, or a word that only stands beside it, and is not it. */
const TOLD_OF_IT = /^(policy|policies|fees?|cover|terms|info|reasons?|anytime|any|page|help)$/;
/**
 * Whether a part of an address ends one thing by such a word, alone or before what it is done to: where the address says
 * which thing (`which`), and an account is one by itself. A title is made of words with a dash between them, so of those
 * only what is called off is read, and nothing where the address is one to read. `words`: which of them count.
 */
function callsOff(parts: readonly string[], which: (at: number) => boolean, words = CALLS_OFF): boolean {
  return !parts.some((part) => TO_READ.test(part)) && parts.some((part, at) => {
    const named = wordsIn(part);
    if (!words.test(named[0] ?? "") || named.length > 3 || named.some((word) => ONLY_SHOWN.test(word) || TOLD_OF_IT.test(word))) return false;
    if (/^(close|deactivate)$/.test(named[0]!) && (named.length === 1 ? ACCOUNT_PART.test(parts[at - 1] ?? "") : named.slice(1).some((word) => ACCOUNT_PART.test(word)))) return true;
    return (!part.includes("-") || (named.length === 2 && /^(cancel|deactivate)$/.test(named[0]!))) && which(at);
  });
}

/**
 * Whether the path of a write says that it deletes: by its last part, or by one that stands beside the number of a thing,
 * where that is the name of a doing or, as a page is called, begins with one ("remove-from-list"). What is cleared or
 * emptied is what stands before it ("/list/clear"), but for a filter or a search.
 */
function deletesByPath(path: string): boolean {
  const parts = path.split("/").map(decoded).filter((part) => part !== "");
  const one = (place: number): boolean => ONE_THING.test(parts[place] ?? "");
  // A write that closes a ticket or a window leaves it what it was.
  if (callsOff(parts, (at) => one(at - 1) || one(at + 1), /^(cancel|void|discard|del|deactivate)$/)) return true;
  return parts.some((part, at) => {
    if (at !== parts.length - 1 && !one(at - 1) && !one(at + 1)) return false;
    const words = wordsIn(part);
    if (/^(close|wipe)$/.test(words[0] ?? "")) return words.slice(1).some((word) => ACCOUNT_PART.test(word)) || (words.length === 1 && ACCOUNT_PART.test(parts[one(at - 1) ? at - 2 : at - 1] ?? ""));
    const called = part.replace(/\.(?!clear$|empty$)[a-z]{2,5}$/i, "");
    const named = wordsIn(called);
    if (EMPTIES.test(named[0] ?? "") && named.length === 1) return at > 0 && !parts.some((other) => wordsIn(other).some((word) => ONLY_SHOWN.test(word)));
    // "clear-case" is a thing that is added, and "clear-list" is none.
    if (EMPTIES.test(named[0] ?? "") && part.includes("-")) return named.length === 2 && !ONLY_SHOWN.test(named[1]!) && !/^add$/i.test(parts[at - 1] ?? "");
    // "trash-can" is called after a thing, and not after a doing.
    return part.includes("-") ? takesAway(words[0]) && words[0] !== "trash" && !words.some((word) => ONLY_SHOWN.test(word)) : saysDeletes(part) || saysEnds(called);
  });
}

/** A field for how many of something there are to be. */
const HOW_MANY = /^(quantity|qty)$/i;
/** The same in what goes to the basket: elsewhere these count anything. */
const HOW_MANY_THERE = /^(count|amount|number|units?)$/i;
const NONE_LEFT = /^\s*0+(\.0+)?\s*$/;
/** What says that something that is there already is changed. */
const CHANGED = /^(change|update|updates|set|edit|modify)$/;
/**
 * Whether what is sent leaves none of something: every number of them in it is nought and it says of which thing, or one
 * is and it says that it changes them. Of what is offered, such as tickets of several kinds, some may be nought.
 * `howMany`: the fields that say how many.
 */
function leavesNone(url: URL, body: string, howMany = HOW_MANY): boolean {
  if (/\bmutation\b/.test(body) && /\b(quantity|qty)\s*:\s*0+(\.0+)?\s*[,})\s]/i.test(body)) return true;
  const fields = [...url.searchParams, ...fieldsIn(body)].filter(([, value]) => value !== null && value !== undefined);
  const partsOf = (key: string): string[] => key.split(/[[\].]+/).filter(Boolean);
  const updates = topFieldsOf(url, body).flatMap(([key, value]) => (key === "updates" && value !== null && typeof value === "object" ? Object.values(value) : []));
  const many = [...fields.filter(([key]) => partsOf(key).some((part) => howMany.test(part)) || /^updates\b/.test(key)).map(([, value]) => value), ...updates].map(String);
  if (!many.some((value) => NONE_LEFT.test(value))) return false;
  const changed = updates.length > 0 || [...url.pathname.split("/").map(decoded), ...fields.map(([key]) => key)].some((name) => wordsIn(name).some((word) => CHANGED.test(word)));
  if (changed) return true;
  const which = url.pathname.split("/").some((part) => ONE_THING.test(decoded(part))) || fields.some(([key, value]) => String(value).trim() !== "" && (ONE_ASKED_FOR.test(key) || /^(lines?|sku)$/i.test(innermost(key))));
  return which && many.every((value) => NONE_LEFT.test(value));
}

/**
 * Whether a write asks for a deletion where it says what it does: in its path (`deletesByPath`), in a field for what is to
 * be done or in one at the top that is called after it, or by what a GraphQL mutation is called ("itemDelete"). Never by
 * what somebody wrote, by a setting, a right or the name of a thing. Beside what `send` reads of every write. The body is
 * read in memory to decide, and is never kept, recorded or reported.
 */
export function asksToDelete(url: URL, body: string): boolean {
  return (
    deletesByPath(url.pathname) ||
    leavesNone(url, body) ||
    mutationsIn(body).some(saysEnds) ||
    storedDeletes(body) ||
    [...url.searchParams, ...fieldsIn(body)].some(([key, value]) => asksByField(key, value) || (typeof value === "string" && TO_DO_FIELD.test(innermost(key)) && EMPTIES.test(value.trim().toLowerCase()) && !url.pathname.split("/").some((part) => wordsIn(part).some((word) => ONLY_SHOWN.test(word))))) ||
    topFieldsOf(url, body).some(([key, value]) => asksByName(key, value))
  );
}

/** A field for the name somebody signs in by. One called "name" alone is taken for it where there is none of these. */
const USER_NAME_FIELD = /^(user([-_ ]?(name|login))?|login([-_ ]?name)?|log|uname|nick([-_ ]?name)?|handle|screen[-_ ]?name|account([-_ ]?name)?|member([-_ ]?name)?|pseudo(nym)?|identifier)$/i;
const PASSWORD_WORDS: ReadonlySet<string> = new Set(["password", "passwd", "passphrase", "passcode", "pwd"]);
/** Whether a field is one for a password by its name: "new_password", "userPwd", or "pass" and nothing more. Passengers, a passport and a pass for the bus are none. */
const isPasswordField = (name: string): boolean => {
  const named = wordsIn(name);
  return named.some((word) => PASSWORD_WORDS.has(word)) || (named.length === 1 && named[0] === "pass");
};
/** Whether a write holds a password: by the name of a field, or by a value the run entered as one (`isPassword`). */
const holdsPassword = (url: URL, body: string, isPassword: (value: string) => boolean): boolean => [...url.searchParams, ...fieldsIn(body)].some(([key, value]) => typeof value === "string" && value.trim() !== "" && (isPassword(value) || isPasswordField(innermost(key))));
/** The user name that is sent together with a password: what a website that asks for no e-mail address knows an account by. `isPassword`: whether a value is one the run entered as a password. */
export function userNameIn(url: URL, body: string, isPassword: (value: string) => boolean): string | undefined {
  const fields = [...url.searchParams, ...fieldsIn(body)].flatMap(([key, value]): [string, string][] => (typeof value === "string" && value.trim() !== "" ? [[innermost(key), value]] : []));
  if (!holdsPassword(url, body, isPassword)) return undefined;
  const named = fields.find(([key]) => USER_NAME_FIELD.test(key)) ?? fields.find(([key]) => key.toLowerCase() === "name");
  return named?.[1].trim().toLowerCase();
}

/** The words that say an address deletes when it is opened. "Cancel" is none of them, but one of `CALLS_OFF`. */
const TAKES_AWAY: ReadonlySet<string> = new Set(["delete", "remove", "destroy", "erase", "purge", "trash"]);
/** Where a website keeps what is there to be read: under these, a word may be no more than what a page is about. */
const TO_READ = /^(blogs?|help|docs?|documentation|articles?|news|guides?|faqs?|support|kb|learn|wiki|tutorials?|stories|story|tips|how-?to|knowledge(-?base)?|resources|tags?|topics?|glossary|dictionary|reference)$/i;
/** A part of an address that is a year, and stands for no one thing. */
const A_YEAR = /^(19|20)\d\d$/;
/** A part of an address that stands for one thing: a number, or a long key with digits in it. */
const ONE_THING = /^(\d+|(?=[^\d]*\d)[\w-]{8,})$/;
/** A field of an address that says which thing is meant. */
const ONE_ASKED_FOR = /(^|[-_[])(id|item|key|token|nonce|hash|uid)\]?$|[a-z](Id|Key|Token)$/;
/** A file the page is made of, whatever it is called: "delete.svg". */
const A_FILE = /\.(m?js|css|map|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|wasm|mp4|webm|pdf)$/i;

/** Whether an address is of a file that a page is made of. */
export const isFile = (address: string): boolean => A_FILE.test(address.split(/[?#]/)[0]!);
/** An address read, where it can be and is of no file. */
function pageAddress(address: string): URL | undefined {
  try {
    const url = new URL(address, "http://address.invalid");
    return A_FILE.test(url.pathname) ? undefined : url;
  } catch {
    return undefined;
  }
}
/**
 * How the path of an address names a doing, for what is said of it: by a part that is one of `verbs`, or is called after
 * one as code is ("addItem", "add_item"), or begins with one as a page is called where the address also says which thing
 * ("/add-to-list/5"). "of one thing": the address says of which. Undefined where it names none, or is only about it
 * ("/blog/how-to-...").
 */
export function namesDoing(address: string, verbs: ReadonlySet<string>): "of one thing" | "alone" | undefined {
  const url = pageAddress(address);
  if (url === undefined) return undefined;
  const parts = url.pathname.split("/").map(decoded).filter((part) => part !== "");
  const read = parts.some((part) => TO_READ.test(part));
  const asked = [...url.searchParams].some(([key, value]) => value !== "" && ONE_ASKED_FOR.test(key));
  const found = parts.flatMap((part, at) => {
    const which = asked || parts.some((other, place) => place !== at && ONE_THING.test(other) && !A_YEAR.test(other));
    const words = wordsIn(part.replace(/\.[a-z]{2,5}$/i, ""));
    const slug = words.length > 1 && part.includes("-");
    if (words.length > 4 || !(verbs.has(words[0] ?? "") || (!slug && verbs.has(words[words.length - 1] ?? ""))) || words.some((word) => ONLY_SHOWN.test(word))) return [];
    return which || (!read && !slug && at === parts.length - 1) ? [which] : [];
  });
  return found.length === 0 ? undefined : found.includes(true) ? "of one thing" : "alone";
}

/** A field of an address that says which page of a list is meant, and no thing. */
const A_PAGE_OF = /^(page|paged|offset|limit|per[-_]?page|page[-_]?size)$/i;
/** A field of an address that says which thing is meant by a reference that has a number in it. */
const BY_REFERENCE = /^(ref|reference|line|sku|no|number)$/i;
/** A field by which a script's address says what is asked for. */
const ASKED_OF_A_SCRIPT = /ajax$|^(route|handler|function|fn|task)$/i;
/** A field of an address for what somebody looks for. */
const LOOKED_FOR = /^(q|s|query|search|keywords?|term|text)$/i;
/**
 * Whether an address says that opening it deletes something: it has a word for that, as a part of its path, in one or in
 * the name or the value of a field, and it says which thing, by a number or a key beside it ("/items/5/delete",
 * "/delete-post?id=5", "/remove-from-list/5", "delete/id/55"). A title with a number ("/questions/5/remove-a-row")
 * reads the same: nobody can tell the two, and neither is opened. Where it names no one thing, the word itself at the
 * end of the path or a field that asks for it does ("/account/delete", "do=trash"); what a page is called in words, a
 * list of what was thrown away and a status are opened. What is called off, closed or made void is read where it says of
 * which thing (`callsOff`): without one it most often only shows a page.
 */
export function deletesWhenOpened(address: string): boolean {
  const url = pageAddress(address);
  if (url === undefined) return false;
  const parts = url.pathname.split("/").map(decoded).filter((part) => part !== "").map((part) => part.replace(/\.[a-z]{2,5}$/i, ""));
  const fields = [...url.searchParams];
  const read = parts.some((part) => TO_READ.test(part));
  const takes = (word = ""): boolean => TAKES_AWAY.has(word) || IN_ONE_WORD.test(word);
  // A year is no thing where what stands there is to be read: "/blog/2024/delete-cookies".
  const which = (except?: number, title = false): boolean => parts.some((part, at) => at !== except && ONE_THING.test(part) && !(title && read && A_YEAR.test(part))) || fields.some(([key, value]) => value !== "" && (ONE_ASKED_FOR.test(key) || (/^\d+$/.test(value) && !A_PAGE_OF.test(key) && isSaid(value))));
  const byPath = parts.some((part, at) => {
    const named = wordsIn(part);
    if (named.some((word) => ONLY_SHOWN.test(word))) return false;
    if (EMPTIES.test(part.toLowerCase()) && (/^(trash|bin)$/i.test(parts[at - 1] ?? "") || (!read && ONE_THING.test(parts[at - 1] ?? "")))) return true;
    if (TAKES_AWAY.has(part.toLowerCase())) return which(at) || (at === parts.length - 1 && !read && part.toLowerCase() !== "trash");
    // "trash-can" is called after a thing, and not after a doing.
    return named.some((word, place) => takes(word) && !(word === "trash" && place === 0 && part.includes("-"))) && which(at, part.includes("-"));
  });
  const ofOne = (at?: number): boolean => which(at) || fields.some(([key, value]) => BY_REFERENCE.test(key) && /\d/.test(value));
  return byPath || callsOff(parts, ofOne) || leavesNone(url, "") || fields.some(([key, value]) => {
    if (LOOKED_FOR.test(innermost(key)) || LOOKED_FOR.test(key.split("[")[0]!)) return false;
    // What is to be done to one thing, and what a script's address is asked for: "mode=del&item=5", "wc-ajax=remove_from_list&key=5".
    const [first] = wordsIn(value.split(/[./:]/).pop()!);
    if (!read && ofOne() && ((TO_DO_FIELD.test(key) && callsOff([value], () => true)) || (ASKED_OF_A_SCRIPT.test(key) && takes(first) && !wordsIn(value).some((word) => ONLY_SHOWN.test(word))))) return true;
    if (TO_DO_FIELD.test(key) && asksByField(key, value) && wordsIn(value).some((word) => TAKES_AWAY.has(word))) return true;
    const named = wordsIn(key);
    if (key.toLowerCase() !== "trash" && TAKES_AWAY.has(named[0] ?? "") && asksByName(key, value)) return true;
    const byKey = isSaid(value) && saysDeletes(key) && (takes(named[0]) || takes(named[named.length - 1]));
    // "status=trash" beside a number, and the page that a field names by its path: "route=list/remove&key=5".
    return (byKey || TAKES_AWAY.has(value.trim().toLowerCase().split("/").pop()!)) && which();
  });
}

/** An address with each run of percent-escapes read as the characters it stands for. A run that stands for none is left as written. */
function decoded(address: string): string {
  return address.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** A control that sends something to someone else. */
export const TO_OTHERS = /\b(invite|invitations?|refer(\s+a)?\s+friends?|tell\s+a\s+friend|share\s+(by|via|with|through)\b|send\s+(to\s+(a\s+)?friend|invitations?|invites?)|e-?mail\s+(this|to\s+a\s+friend)|(contact|message|e-?mail|write\s+to)\s+(the\s+)?(seller|vendor|host|owner|landlord|agent|author|member|user|advertiser|poster|recruiter|employer|candidate)s?)\b/i;
/** A field for someone else's address. */
const OTHERS_ADDRESS = /\b(friends?|recipients?|invitees?|colleagues?|referr?als?|share\s+with|send\s+to|to\s+e-?mail|their\s+e-?mail|guests?)\b/i;
const ADDRESS_FIELD = /\be-?mail\b/i;
/** Of those, one that is somebody's whom the visitor knows, and no part of the website's own company. */
const SOMEBODYS = /\b(friends?|invitees?|colleagues?|referr?als?|share\s+with|their\s+e-?mail|guests?)\b/i;

// ---- to whom something goes: an agent's own test that may change the website (`SessionGuard.mayChange`) ------------

/** What a website calls a part of itself that anybody may write to: after a word or two of its own it names nobody. */
const THE_HOUSE = String.raw`(?:services?|support|care|team|desk|cent(?:re|er)|office|department|relations|sales|help|reception|staff|stores?|branch|hotel|clinic|school|studio|company|group|ltd|inc|llc|gmbh)`;
/** Whoever a website has pages and lists of, one of whom is written to: beside those that `TO_OTHERS` knows. */
const TO_ONE_OF = new RegExp(String.raw`\b(?:message(?:\s+to)?|ask|write\s+to|contact)\s+(?:(?:the|your|our|my|this|that|an?|each|every|all|another|other)\s+)*(?:seller|vendor|host|owner|landlord|agent|author|member|user|advertiser|poster|recruiter|employer|candidate|friend|colleague|teacher|tutor|instructor|coach|trainer|guide|driver|artist|creator|maker|designer|doctor|dealer|broker|provider|organi[sz]er|buyer|tenant|student|moderator|expert|neighbou?r)s?\b(?!\s+${THE_HOUSE}\b)|\badd\s+(?:people|(?:an?\s+|new\s+)?(?:team\s+)?members?|to\s+(?:the\s+|your\s+|my\s+)?team)\b`, "i");
/** "Message", "ask", "write to" or "contact", and the word after it, with what follows that. */
const TO_A_NAME = /(?<![\p{L}-])(?:message(?:\s+to)?|ask|write\s+to|contact)\s+(@?\p{L}[\p{L}\d'\u2019._-]*)([^]{0,60})/giu;
/** What stands after those words, written large as a name is, and is none. */
const NO_NAME: ReadonlySet<string> = new Set(
  "us me you him her them it all any every each more new forms form page pages info information details detail data name names number numbers email e-mail mail address addresses person persons phone preferences preference methods method options option types type reasons reason lens lenses list lists book books card cards history settings now here today again sent received body text subject title content box template templates queue status id question questions away about for to from by with via at on in if and or of is are was how what when where why whether a an the our your my this that privacy policy optional required request requests hours time hotline map section anything anyone everyone ai".split(" "),
);
/**
 * Whether the words of a control, a form or a heading are for writing to somebody, in an agent's functional test: one of
 * those that a website has pages of ("Ask the seller"), or somebody by name ("Message Anna"). `host`: that of the
 * website, whose own name is nobody's. Its own service is none either, also where members are what it calls whom it serves.
 */
export function writesToOne(text: string, host: string): boolean {
  const said = text.replace(/\bmembers?\s+services?\b/gi, " ");
  if (TO_OTHERS.test(said) || TO_ONE_OF.test(said)) return true;
  const labels = host.toLowerCase().split(".").map((label) => label.replace(/[^\p{L}\d]/gu, "")).filter((label) => label.length >= 4);
  return [...said.matchAll(TO_A_NAME)].some(([, name = "", rest = ""]) => {
    if (!/^(@|\p{Lu})|_/u.test(name) || NO_NAME.has(name.toLowerCase()) || new RegExp(String.raw`^${THE_HOUSE}\b|^\S+(?:\s+\S+)?\s+${THE_HOUSE}\b`, "i").test(name + rest)) return false;
    const whole = (name + rest).toLowerCase().replace(/[^\p{L}\d]/gu, "");
    return !labels.some((label) => whole.startsWith(label));
  });
}

/** How long a page is given to say what its heading is. */
const HEADING_MS = 2_000;
/** The heading of a page, as it is seen: its first level, or the first there is. Run in the page. */
const PAGE_HEADING = `
  ${NATIVE}
  const shown = (query) => Array.from(document.querySelectorAll(query)).filter((node) => native(node, "getClientRects")().length > 0);
  const first = shown('h1, [role="heading"][aria-level="1"]');
  return (first.length > 0 ? first.slice(0, 3) : shown('h2, h3, [role="heading"]').slice(0, 1)).map((node) => String(native(node, "innerText") || "").replace(/\\s+/g, " ").trim().slice(0, 200));
`;

/** What closes a dialog says, by a word or a sign. */
const CLOSES = /^\W*(cancel|close|dismiss|back|go\s+back|not\s+now|no,?\s+thanks|x)?\W*(\s+(this|the)?\s*(dialog|window|form|chat))?\W*$/i;
/**
 * What the form that a control belongs to is called: by its own name, by the headings in it, and by the nearest one
 * before it, in the part of the page that holds them both. A button beside a box to write in, under one heading, is a
 * form as well, whatever sends it. Run in the page.
 */
const HEADED = `
  ${NATIVE}
  const attr = (node, name) => (node.getAttribute && node.getAttribute(name)) || "";
  const squash = (text) => String(text || "").replace(/\\s+/g, " ").trim().slice(0, 200);
  const heads = 'h1, h2, h3, h4, h5, h6, legend, [role="heading"]';
  const shown = (node) => node.getClientRects().length > 0;
  const named = (node) => [attr(node, "aria-label"), attr(node, "title"), ...attr(node, "aria-labelledby").split(/\\s+/).filter(Boolean).slice(0, 5).map((id) => { const one = node.getRootNode().getElementById?.(id); return one ? one.textContent : ""; })];
  const control = el.closest('button, input, textarea, select, label, [role="button"]') || el;
  // To put something into a field sends nothing.
  if (!submits && control.matches('label, textarea, select, input:not([type="submit"], [type="button"], [type="image"], [type="reset"])')) return [];
  const form = (control.form instanceof HTMLFormElement ? control.form : null) || el.closest("form");
  const from = form || control;
  const said = form ? [...named(form), ...Array.from(form.querySelectorAll(heads)).filter(shown).slice(0, 10).map((node) => native(node, "innerText"))] : [];
  for (let node = holder(from), left = 40; node && left > 0; node = holder(node), left--) {
    const writes = !!form || Array.from(node.querySelectorAll('textarea, [contenteditable=""], [contenteditable="true"]')).some(shown);
    if (writes) said.push(...named(node));
    const before = Array.from(node.querySelectorAll(heads)).filter((one) => !from.contains(one) && (from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_PRECEDING) && shown(one));
    if (before.length > 0) { if (writes) said.push(native(before[before.length - 1], "innerText")); break; }
    if (node.matches('footer, header, nav, aside, dialog, [role="dialog"], [role="alertdialog"], [role="contentinfo"], [role="banner"], [role="complementary"]')) break;
  }
  return said.map(squash).filter(Boolean);
`;

/** The page an address is of: without its query, and without a place on it, but with the page that a site's own script draws ("#/ask/5"). */
const pageOf = (address: string): string => withQuery(address).replace(/\?[^#]*/, "");
/** The same with its query, for a website that has all its pages under one address. */
const withQuery = (address: string): string => address.replace(/#(?!!?\/).*$/, "");
/** Whether a write carries something that was typed, in its address or its body, however either writes it. A word or two of a few letters counts only where it is all a field holds. */
function carriesTyped(url: URL, body: string, typed: readonly string[]): boolean {
  const values = [...url.searchParams, ...fieldsIn(body)].map(([, value]) => evenly(String(value)));
  const all = [...values, evenly(decoded(url.pathname)), evenly(body)];
  return typed.flatMap(asSent).some((text) => text !== "" && (text.length < 4 ? values.includes(text) : all.some((one) => one.includes(text))));
}
/** Whether a write holds a message: in a field for one, or as words that were typed, where the field is not for what a visitor says of themselves. */
function saysSomething(url: URL, body: string, typed: readonly string[]): boolean {
  const texts = typed.filter((text) => /\p{L}\s+\S/u.test(text.trim())).flatMap(asSent);
  return [...url.searchParams, ...fieldsIn(body)].some(([key, value]) => {
    const [name, said] = [words(innermost(key)), evenly(String(value ?? ""))];
    return said !== "" && (SAID_IN.test(name) || (!NO_MESSAGE_IN.test(name) && texts.some((text) => said.includes(text))));
  });
}
/** A text to be compared: with one space where there are several, and in small letters. */
const evenly = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
/** What was typed, as it may stand in a body, which is read byte by byte: as it was typed, and as its bytes read. */
const asSent = (text: string): string[] => [text, Buffer.from(text, "utf8").toString("latin1")].map(evenly);
/** A visitor who has no account is a guest too: the word names somebody else only where the form asks for an address beside the guest's, or says whose guest. */
const GUEST = /\bguests?\b/i;
const SOMEBODYS_GUEST = /\bguests\b|\b(your|their|other|additional|extra|each|every|another|invited?)\s+guest\b|\bguest'?s\s+(e-?mail|name|address|phone)\b/i;
/** A field for the name of whoever a message goes to. */
const TO_WHOM_FIELD = /^(to|send\s*to|receivers?|addressee|user\s?name)\b|\brecipients?\b|\buser\s?name\b/i;
/** The same, in a field that is not seen: a user name there is most often the visitor's own. */
const TO_WHOM_UNSEEN = /^(to|recipients?|receivers?|addressees?)\b/i;
/** A field for what a message says. */
const MESSAGE_FIELD = /\b(message|text|body|comment|note)\b/i;
const NUMBER_FIELD = /\b(phone|mobile|cell|telephone)\b/i;
/** A field for a place that something is brought to: with one, a form is a delivery. */
const PLACE_FIELD = /\b(street|post\s?code|postal\s?code|zip(\s?code)?|town|city|address\s?line|house\s?(number|no))\b/i;
/** A field that a journey, a period, a range or a request to be called back has, and a message to somebody has not. One with a password signs in or up. */
const NO_MESSAGE_FIELD = /\b(from|date|day|time|price|budget|amount)\b/i;

/** A field for what somebody says of themselves, for others to read on their page. */
const OF_ONESELF = /\b(bio|biography|about|signature|profile|interests)\b/i;

/** Whether the fields of a form that is sent say that it goes to somebody else. `ours`: whether a value is the test's own, or names no person. */
function goesToSomebody(fields: ControlFacts["fields"], ours: (value: string) => boolean): boolean {
  const seen = fields.filter(({ type }) => !["hidden", "submit", "button", "image", "reset", "checkbox", "radio"].includes(type)).map((field) => ({ ...field, text: words(field.text) }));
  const isAddress = ({ type, text }: { type: string; text: string }): boolean => type === "email" || ADDRESS_FIELD.test(text);
  // What is delivered goes to whoever ordered it, or to whom they name, and writes to nobody.
  if (seen.some((field) => PLACE_FIELD.test(field.text) || (!isAddress(field) && /\baddress\b/i.test(field.text)))) return false;
  const addresses = seen.filter(isAddress);
  const namesOthers = (text: string): boolean => OTHERS_ADDRESS.test(text.replace(new RegExp(GUEST, "gi"), " ")) || SOMEBODYS_GUEST.test(text);
  if (addresses.some(({ text }) => namesOthers(text)) || (addresses.some(({ text }) => GUEST.test(text)) && addresses.some(({ text }) => !GUEST.test(text)))) return true;
  const isNumber = ({ type, text }: { type: string; text: string }): boolean => type === "tel" || NUMBER_FIELD.test(text);
  if (seen.some((field) => isNumber(field) && namesOthers(field.text) && field.value.trim() !== "")) return true;
  // By a name alone, only where the form is a message and nothing else.
  if (seen.some((field) => field.type === "password" || NO_MESSAGE_FIELD.test(field.text) || /^(date|time|datetime-local|month|week)$/.test(field.type) || (isNumber(field) && !namesOthers(field.text)))) return false;
  const writes = seen.some(({ type, text }) => MESSAGE_FIELD.test(text) || (type === "textarea" && !OF_ONESELF.test(text)));
  // Put there by the page: the member whose page the form was opened from.
  if (writes && fields.some(({ type, text, value }) => type === "hidden" && TO_WHOM_UNSEEN.test(words(text).trim()) && value.trim() !== "" && !ours(value))) return true;
  return writes && seen.some(({ type, text, value }) => type !== "select" && type !== "textarea" && TO_WHOM_FIELD.test(text) && value.trim() !== "" && !ours(value));
}
/** A control that pays, or a place that does, whatever is done for it: "Pay now", "Slide to pay", "Drop here to pay". */
const PAYS = /^\s*((slide|swipe|drag|pull|push|move|drop|release|let\s+go)(\s+\S+){0,5}?\s+to\s+)?(pay(\s+now)?|pay\s+\S+|place\s+(your\s+|my\s+|the\s+)?order|complete\s+(your\s+|my\s+|the\s+)?(order|purchase|payment)|confirm\s+(and|&)\s+pay|confirm\s+(your\s+|my\s+|the\s+)?(order|payment|purchase)|submit\s+(your\s+|my\s+|the\s+)?(order|payment)|make\s+(a\s+)?payment|buy\s+now|purchase)\b/i;
/** The same words, for a reading elsewhere (the agent core's reading of a form) by the same words. */
export const PAYS_WORDS = PAYS;
/** A field for card details. */
const PAYMENT_FIELD = /\bcc[-\s]?(number|csc|exp|exp[-\s]month|exp[-\s]year)\b|\bcard\s*(number|no|num)\b|\bcardnumber\b|\b(credit|debit)\s*card\b|\b(cvc|cvv|cvv2|cvn)\b|\bcard\s*(security|verification)\b|\bcard\s*expir/i;
/** An e-mail address in text. */
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** The e-mail addresses that a write carries, in its address or its body, as they read once they are decoded. Read in memory to decide, and never kept. */
export function addressesIn(url: URL, body: string): string[] {
  const values: string[] = [decoded(url.pathname), ...[...url.searchParams].flat()];
  if (/^[^\s<>{}=&"]+=/.test(body)) values.push(...[...new URLSearchParams(body)].flat());
  else values.push(body);
  // A name before a host in a web address ("https://key@host") is none, and neither is a picture's file ("logo@2x.png").
  return values.flatMap((value) => value.replace(/\\u0040/g, "@").replace(/:\/\/[^\s/"'@]*@/g, "://").match(ADDRESS) ?? []).filter((address) => !isFile(address));
}

/** A field that says to whom something goes, by the words of its name. */
const RECIPIENT = /^(to|cc|bcc|send to|recipients?|receivers?|addressees?|invit\w*|friends?|colleagues?|shared? (with|to)|with|guests?|notify|emails|members?|people|users|contacts|attendees?|participants?|assign(ees?|ed( to)?))\b/i;
/** A field for an address and nothing else. At the top of what is sent it is whom that is about; further in, it belongs to a thing. */
const ONLY_AN_ADDRESS = /^(e ?mails?|mails?|e ?mail address(es)?|address(es)?)$/i;
/** A field for what a visitor says of themselves, of a day or of the thing they want: what stands in it is no message. */
const NO_MESSAGE_IN = /\b(names?|surname|phone|mobile|tel|telephone|street|town|city|county|region|state|country|post ?code|postal|zip|address|company|date|day|time|sizes?|colou?rs?|quantity|qty|coupon|voucher|promo|code|password|q)\b/i;
/**
 * Whether a write would reach somebody who is not the test's own: it holds an address that the test may not write to
 * (`mayReceive`), and the test typed it (`typed`), or the field it stands in says to whom something goes, or no field
 * tells whose it is, or words that the test typed are sent along with it, under any name and however deep. The address of whoever
 * sells a thing, sent along with the thing, is none.
 */
export function writesToStranger(url: URL, body: string, mayReceive: (address: string) => boolean, typed: readonly string[]): boolean {
  const strange = (text: string): string[] => (text.match(ADDRESS) ?? []).map((one) => one.toLowerCase()).filter((one) => !mayReceive(one));
  const wrote = new Set(typed.flatMap(strange));
  const carried = addressesIn(url, body).map((one) => one.toLowerCase()).filter((one) => !mayReceive(one));
  if (carried.length === 0) return false;
  const inWords = (text: string): boolean => /\p{L}{2}/u.test(text.replace(ADDRESS, (one) => (mayReceive(one.toLowerCase()) ? " " : one)));
  const holds = (value: string, texts: readonly string[]): boolean => texts.flatMap(asSent).some((text) => text !== "" && evenly(value).includes(text));
  const said = typed.filter(inWords);
  if ([...url.searchParams, ...fieldsIn(body)].some(([key, value]) => typeof value === "string" && (holds(value, NO_MESSAGE_IN.test(words(innermost(key))) ? [] : said) || (MESSAGE_FIELD.test(words(key)) && holds(value, typed))))) return true;
  /** Each address in a field that is read here, and whether that field says that something goes to it. */
  const goes = new Map<string, boolean>();
  const walk = (value: unknown, names: readonly string[]): void => {
    if (value !== null && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) walk(inner, Array.isArray(value) ? names : [...names, words(key).trim()]);
      return;
    }
    const text = String(value);
    if (/^\s*[[{]/.test(text)) {
      try {
        return walk(JSON.parse(text), names);
      } catch {
        // Not JSON: a text that begins so.
      }
    }
    const to = names.some((name) => RECIPIENT.test(name)) || (names.length === 1 && ONLY_AN_ADDRESS.test(names[0]!));
    for (const address of strange(text)) goes.set(address, (goes.get(address) ?? false) || to);
  };
  const fields = (pairs: Iterable<[string, string]>): void => {
    for (const [key, value] of pairs) walk(value, key.split(/[[\].]+/).filter(Boolean).map((name) => words(name).trim()));
  };
  fields(url.searchParams);
  try {
    walk(JSON.parse(body), []);
  } catch {
    fields(/content-disposition:\s*form-data/i.test(body) ? multipartFields(body) : new URLSearchParams(body));
  }
  return carried.some((address) => wrote.has(address) || (goes.get(address) ?? true));
}

/** A field for whom a message goes to, that holds what a website knows them by. */
const TO_MEMBER = /^(to|recipients?|receivers?|addressees?) ?((user|member|profile|account)( (ids?|names?|handles?))?|ids?|handles?|user ?names?)$/i;
/** The same, or the end of a journey, of a period or of a range. */
const TO_ANYTHING = /^(to|send to|recipients?|receivers?|addressees?)( names?)?$/i;
/** What a message says, by the name of its field in what a script sends. */
const SAID_IN = /\b(message|text|body|comment|note|content|question|enquiry|inquiry)\b/i;
/**
 * Whether a write is a message to somebody by a user name, a handle or a number, whichever form or script sends it. What
 * is delivered, a journey, a period and a range have a "to" as well (`goesToSomebody`). `ours`: whether a value is the
 * test's own, or names no person.
 */
export function writesToSomebody(url: URL, body: string, ours: (value: string) => boolean): boolean {
  const read = (all: [string, unknown][]) => all.map(([key, value]) => ({ name: words(key).trim(), value: value === null || value === undefined ? "" : String(value).trim() })).filter(({ value }) => value !== "");
  const fields = read([...url.searchParams, ...fieldsIn(body)].map(([key, value]): [string, unknown] => [innermost(key), value]));
  const inside = read(insideOf(url, body));
  if (!fields.some(({ name }) => SAID_IN.test(name)) || fields.some(({ name }) => PLACE_FIELD.test(name) || /\baddress\b/i.test(name))) return false;
  if (fields.some(({ name, value }) => TO_MEMBER.test(name) && !ours(value))) return true;
  if ([...fields, ...inside].some(({ name, value }) => (NO_MESSAGE_FIELD.test(name) && !(/^from$/i.test(name) && ours(value))) || /\b(min|max|start|end|since|until|password)\b/i.test(name) || NUMBER_FIELD.test(name))) return false;
  return [...fields, ...inside].some(({ name, value }) => (TO_ANYTHING.test(name) || TO_MEMBER.test(name)) && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(value) && !ours(value));
}

/**
 * Whether a request takes a message along: "message" where a field says so by its name, or by what the form that was
 * pressed calls it (`fields`); "text" where its name is one that many a field has. Only words are one.
 */
export function holdsMessage(url: URL, body: string, fields: ControlFacts["fields"]): "message" | "text" | undefined {
  const sent = [...url.searchParams, ...fieldsIn(body)].map(([key, value]) => ({ name: words(innermost(key)).trim(), value }));
  const shown = fields.filter(({ type, value }) => !["hidden", "select", "checkbox", "radio", "submit", "button"].includes(type) && value !== "" && carriesTyped(url, body, [value])).map(({ text, value }) => ({ name: words(text), value }));
  const called = [...sent, ...shown].filter(({ name, value }) => typeof value === "string" && IN_WORDS.test(value) && !ABOUT_A_MESSAGE.test(name)).map(({ name }) => name);
  return called.some((name) => A_MESSAGE.test(name)) ? "message" : called.some((name) => SAID_IN.test(name)) ? "text" : undefined;
}
/** A field that holds a message and nothing else, by its name. */
const A_MESSAGE = /\b(messages?|msg|enquir(y|ies)|inquir(y|ies)|questions?|comments?|feedback)\b/i;
/** What a field says of a message, and not in it: its kind, its number. */
const ABOUT_A_MESSAGE = /\b(ids?|types?|kind|status|counts?|format|key|token)$/i;
/** Words, and no number or key of a few signs. A body is read byte by byte, so letters beyond the plain ones stand in it as other signs. */
const IN_WORDS = /\p{L}{2}|[^\x00-\x7f]{2}/u;

/** The names of mailboxes that nobody in particular reads. */
const GENERAL_MAILBOX = /^(info|contact|support|sales|hello|hi|help|office|shops?|stores?|services?|enquir(y|ies)|inquir(y|ies)|no-?reply|do-?not-?reply|mail|team|care|feedback|bookings?|reservations?|newsletter|billing|accounts|returns|reception|customerservice)$/;
/** What a website's name may have before it where the same website is meant, in its own test environment too. */
const SAME_SITE = /^(www\d?|m|app|web|staging|stage|dev|test|testing|preview|qa|uat|beta|demo|sandbox)\./;
/** Whether a host lets a website be looked at under the website's own name ("mugs-git-main.hosting.test"), and that is the name of a domain. A name that many a website puts before its own ("help", "app") is nobody's. */
function namedAfter(host: string, domain: string): boolean {
  const [first = "", ...under] = host.split(".");
  // The name of "mugs.example" and of "mugs.co.example".
  const parts = domain.split(".");
  const name = (parts.length > 2 && parts.at(-2)!.length <= 3 ? parts.at(-3) : parts.at(-2)) ?? "";
  return under.length >= 2 && name.length >= 4 && !GENERAL_MAILBOX.test(name) && !SAME_SITE.test(`${name}.`) && (first === name || first.startsWith(`${name}-`) || first.endsWith(`-${name}`));
}
/** Whether an address is a general mailbox of the website itself, by its domain or by the name it is looked at under: where its own forms send what a visitor writes. */
export function ofTheSite(address: string, host: string): boolean {
  const [name = "", domain = ""] = address.toLowerCase().split("@");
  const own = host.toLowerCase();
  return GENERAL_MAILBOX.test(name) && ([own, own.replace(SAME_SITE, "")].some((one) => domain === one || domain.endsWith(`.${one}`)) || namedAfter(own, domain));
}
/**
 * What a control says or asks for that a rule of the safeguards speaks of (`checkControl`), out of what was read of it
 * (`ControlFacts`): a script for the page, made of the very same patterns. A press is held to it in the page
 * (`agent/press.ts`): what was not there when the control was passed has not been checked.
 */
export const ALARMS = `(facts) => {
  const words = (text) => text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\\-.[\\]]+/g, " ");
  const acts = (line) => (${DESTRUCTIVE}.test(line) && !${CLEARS_A_FILTER}.test(line) && !${DISMISS}.test(line)) || ${TO_OTHERS}.test(line) || ${PAYS}.test(line);
  const asks = (field) => [
    ...(${PAYMENT_FIELD}.test(words(field.text)) ? ["card"] : []),
    ...(${OTHERS_ADDRESS}.test(words(field.text)) && (field.type === "email" || ${ADDRESS_FIELD}.test(words(field.text))) ? ["others"] : []),
    ...(/(^|\\s)_method(\\s|$)/.test(field.text) && ${DESTRUCTIVE_METHOD}.test(field.value) ? ["method"] : []),
    ...(field.value.match(${ADDRESS}) || []),
  ];
  return {
    own: facts.said.own.filter(acts),
    around: facts.said.around.filter(acts),
    form: facts.submits ? [...(${TO_OTHERS}.test(words(facts.formName)) ? ["to others"] : []), ...facts.fields.flatMap(asks)] : [],
  };
}`;

/** What the record says in place of a path on the application that could not be decoded: it is not shown. */
export const HIDDEN_PATH = "(a path that could not be read)";

/** A safeguard ended the scenario, or the run: it refused an action, or stopped one, and nothing more is done. */
export class SafeguardStopped extends Error {}

/**
 * An action a safeguard refused in a session that goes on after a refusal (`SessionGuard`, `continues`): nothing was
 * done, and the session is not over. Its words are for the model that asked for the action.
 */
export class ActionRefused extends Error {}

/**
 * A request the run refused, as a session that goes on after a refusal keeps it. `unread`: the page cannot read its
 * answer (a beacon, a ping, a report), so nothing the page shows can depend on it. Any other refused request may have
 * changed what the page shows.
 */
export type RefusedRequest = {
  step: number;
  method: string;
  /** Origin and path, decoded, with nothing of the test data (`addressOf`). Never a query. */
  address: string;
  resourceType: string;
  ownSite: boolean;
  unread: boolean;
  why: "not allowed in this run" | "redirected to an address this run refuses" | "would delete or cancel" | "writes to somebody, who may be the company itself or a person" | "holds an e-mail address this run did not make" | "a limit on writes was reached" | "too large to be read";
  /** The window's address as the request was refused, whole: for telling the agent which page that was. In no report. */
  on: string;
};

/** How far a refused request may have changed what the page showed. */
export type RefusalWeight = "harmless" | "unlikely" | "may";

/**
 * Kinds of request whose answer the page reads, or that put a page in the window: what a script sends for data, a
 * document, a socket. A write among them is not told apart from an analytics call by anything the run can see, so a
 * refused one is taken as one the page may have waited on.
 */
const ANSWER_READ: ReadonlySet<string> = new Set(["fetch", "xhr", "document", "websocket", "eventsource"]);

/**
 * Harmless: a kind of request whose answer a page cannot read (a beacon, a ping, a report). Unlikely: a write sent to
 * another site in a way the page does not read the answer of. May: anything else, a request to the site under test, a
 * resource the page loads, or a write to another site that a script sent and may read the answer of.
 */
export const weightOf = (request: Pick<RefusedRequest, "unread" | "ownSite" | "method"> & { resourceType?: string }): RefusalWeight =>
  request.unread ? "harmless" : !request.ownSite && request.method !== "GET" && request.method !== "HEAD" && !ANSWER_READ.has(request.resourceType ?? "") ? "unlikely" : "may";

/** The request a page made, of one the website sent on to another address: each such step is a request of its own to the browser. */
export function firstOf(request: Request): Request {
  let first = request;
  for (let before = first.redirectedFrom(); before !== null; before = first.redirectedFrom()) first = before;
  return first;
}

/**
 * A request by how it was sent and what it asked for (its method, origin and decoded path): for telling whether a
 * request a page made is one this run refused. A GET and a POST to one address are two requests. Never shown.
 */
export function refusalKey(method: string, address: string): string {
  try {
    const url = new URL(address);
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // Kept as it is.
    }
    return `${method.toUpperCase()} ${url.origin}${path}`;
  } catch {
    return `${method.toUpperCase()} ${address}`;
  }
}

/** The stops that refuse one action and no more, in a session that goes on after a refusal. */
const ACTION_STOPS: ReadonlySet<string> = new Set(["human-check", "real-payment"]);
/** What such a session is told of an action refused by one of them: it is not tried in another way. */
const NEVER_AROUND = "This is never worked around; what it would have shown stays untested.";
/** The same, of a payment for which a card may still be chosen and a test one typed. */
const CARD_FIRST = "It may be tried again once a card is what pays in that form (chosen there, where it asks how to pay) and a published test card number, for example 4242 4242 4242 4242, is typed in its card field. Where it has no such field, it stays untested.";
/** The limits on what a run may send. In such a session each refuses the one action that would pass it, and says so in one sentence. */
const LIMIT_REACHED: Readonly<Partial<Record<StopKind, string>>> = {
  "account-limit": `this test has already used the ${WRITE_LIMITS.accounts} made-up accounts it may use`,
  "submission-limit": `this test has already sent the ${WRITE_LIMITS.submissions} forms and other changes it may send`,
};
/** Of a request that cannot be read and was sent before: past this it is not sent again (`Safeguards.askedTooOften`). */
const SAME_TOO_OFTEN = `the same request, which goes by a number and cannot be read, on ${UNREAD_PRESS_LIMIT} presses`;
/** How many refused requests such a session keeps in full, for its report. */
export const REFUSED_KEPT = 200;
/** How much of such a request's address is kept. Far more than is told of it: the agent core cuts it to that once it has taken out what it knows for a secret. */
const REFUSED_ADDRESS = 2_000;

/**
 * A page's words inside a sentence of the run's own: whole, with the length they are to be told in beside them, between
 * marks no page's words hold. What of them is a secret may not be known yet, and a value cut in two is not known again:
 * so they are cut only as the sentence leaves the run, with what the page's fields hold read and taken out
 * (`AgentBrowser.leaving`). A sentence that never went through there holds them whole, and the last pass over the
 * records still finds a value in it. `stand`: words that are the page's to choose are told in quotes ("quoted"), or
 * stand between quotes the sentence itself has ("within"); others stand as they are ("bare"). All on one line, for a step's record is the first line
 * of what it said, and with single spaces: that is one of the two forms a part of a long value is known in (`Held`).
 */
export const whole = (words: string, most: number, stand: Stand = "quoted"): string => `\u0001${most}${STANDS[stand]}\u0002${words.replace(MARKS, " ").replace(/\s+/g, " ")}\u0003`;
/** The marks. A page can write them too: they are taken out of any text of a page's that goes into a sentence without `whole`. */
export const MARKS = /[\u0001-\u0003]+/g;
export type Stand = "quoted" | "within" | "bare";
/** How a mark says it. One that says nothing is of bare words, as the texts measured inside a page are (`probes.ts`). */
const STANDS: Record<Stand, string> = { quoted: "q", within: "w", bare: "" };
/** A sentence with each passage of `whole` put into the words `told` makes of it. */
export const unwrapped = (sentence: string, told: (words: string, most: number, stand: Stand) => string): string =>
  sentence.replace(/\u0001(\d{1,4})([qw]?)\u0002([^\u0001-\u0003]*)\u0003/g, (_, most: string, stand: string, words: string) => told(words, Number(most), stand === "q" ? "quoted" : stand === "w" ? "within" : "bare"));
/** How many it keeps by key alone (`refusalKey`), so that what it refused can be told from a fault of the site well past what it lists. */
export const REFUSED_KEYS = 5_000;

/** Actions the pace counts: what the run does to the website. */
const ACTIONS: ReadonlySet<string> = new Set(["navigate", "click", "fill", "select", "press", "upload", "api_request"]);
/** Actions after which a page may have loaded, and is checked for a bot challenge. */
const PAGE_ACTIONS: ReadonlySet<string> = new Set(["navigate", "click", "fill", "select", "press", "upload"]);
/** Tools that read the page for the verdict: the page is looked at for a bot challenge before each. */
const READINGS: ReadonlySet<string> = new Set(["check", "observe"]);
/** Methods that only read. */
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
/** The reads a page may send by itself to another website (`SessionGuard.pageRead`). */
const PAGE_READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
/**
 * Requests whose answer the page cannot read (a ping, a beacon, a report). What the page shows cannot depend on one,
 * so a refused one does not end the scenario; nor is one ever a submission.
 */
const UNREAD: ReadonlySet<string> = new Set(["ping", "beacon", "cspviolationreport", "csp_report"]);

/**
 * What a page uses to show what it shows: the documents of its frames, its scripts and styles, and its requests for
 * data. Not its images, fonts and media, nor a request whose answer it cannot read (`UNREAD`).
 */
const USED: ReadonlySet<string> = new Set(["document", "script", "stylesheet", "fetch", "xhr"]);

const isRefusal = (status: number) => status === 403 || status === 429 || (status >= 500 && status <= 599);

// ---- the run's safeguards ------------------------------------------------------------------------------------

/** The safeguards of one run: one pace, one count of refusals and one record of what it made, for all its scenarios. */
export class Safeguards {
  readonly scope: Scope;
  readonly pacer: Pacer;
  readonly record: RunSafeguards;
  private readonly now: () => number;
  private refusedAt: number[] = [];
  /** When each address answered with a refusal was last counted: it counts once in the window. */
  private readonly refusedLast = new Map<string, number>();
  /** Addresses of identities the run made up. Lower case. */
  private readonly issued = new Set<string>();
  /** Addresses the manifest declares, of accounts or fixtures it supplies. Lower case. */
  private readonly declared = new Set<string>();
  /** Addresses of the accounts counted, in memory only: the record holds their placeholders. Lower case. */
  private readonly counted = new Set<string>();

  constructor(scope: Scope, manifest?: Pick<Manifest, "accounts">, options: { pacer?: Pacer; now?: () => number } = {}) {
    this.scope = scope;
    this.now = options.now ?? Date.now;
    this.pacer = options.pacer ?? new Pacer();
    this.record = {
      scope,
      userAgent: USER_AGENT_SUFFIX,
      limits: { pacing: PACING, refusals: REFUSALS, writes: WRITE_LIMITS, pageWrites: PAGE_WRITE_LIMIT },
      actions: 0,
      refusals: 0,
      created: { accounts: [], submissions: [], writes: [] },
    };
    for (const account of Object.values(manifest?.accounts ?? {})) this.declare(account.username);
  }

  /** The safeguards for a run of this manifest, or none where it states no scope (`scopeOf`). */
  static of(manifest: Manifest): Safeguards | undefined {
    const scope = scopeOf(manifest);
    return scope === undefined ? undefined : new Safeguards(scope, manifest);
  }

  get stop(): SafeguardStop | undefined {
    return this.record.stop;
  }

  /** Ends the whole run. The first stop is the one kept. */
  stopRun(stop: SafeguardStop): void {
    this.record.stop ??= stop;
  }

  /**
   * Notes a refusal of the website; five within ten seconds end the run. `address` (a method, an origin and a path,
   * never a query: a cache-buster makes no new address) counts once in the window, however often it is refused: a
   * page that asks for it again and again is one refusal.
   */
  noteRefusal(status: number, where: { scenario?: string; attempt?: LiveAttempt; step?: number }, address?: string): void {
    const now = this.now();
    if (address !== undefined) {
      const last = this.refusedLast.get(address);
      if (last !== undefined && now - last < REFUSALS.withinMs) return;
      this.refusedLast.set(address, now);
    }
    this.record.refusals += 1;
    this.refusedAt = [...this.refusedAt.filter((at) => now - at < REFUSALS.withinMs), now];
    if (this.refusedAt.length >= REFUSALS.count) {
      this.stopRun({
        kind: "website-refused",
        words: STOP_WORDS["website-refused"],
        detail: `${REFUSALS.count} answers of 403, 429 or 5xx within ${REFUSALS.withinMs / 1000} seconds, the last ${status}`,
        run: true,
        ...where,
      });
    }
  }

  /** Remembers the address of an identity the run made up. */
  issue(address: string): void {
    this.issued.add(address.toLowerCase());
  }

  /** The passwords an agent's run entered, and the user names it sent with one: to know an account by its name (`accountsIn`). In memory only. */
  private readonly passwords = new Set<string>();
  private readonly userNames = new Set<string>();
  /** Remembers a password the run enters. */
  enters(password: string): void {
    this.passwords.add(password);
  }

  /**
   * The accounts a request gives the website that are not counted yet: each made-up address it carries, or, where it
   * carries none, the user name it sends with a password. A name sent together with an address is that account's.
   */
  accountsIn(url: URL, body: string): { by: "address" | "name"; value: string }[] {
    const carried = `${url.href}\n${body}`;
    const name = userNameIn(url, body, (value) => this.passwords.has(value));
    if (this.madeUpIn(carried).length === 0) return name === undefined || this.userNames.has(name) || this.counted.has(name) ? [] : [{ by: "name", value: name }];
    return this.madeUpIn(carried).filter((address) => !this.counted.has(address)).map((value) => ({ by: "address", value }));
  }

  /**
   * Whether a request gives the website one of the people a run made up, counted before or not: with a password, as signing
   * up or in does, or by an address alone. By a user name only with a password, and never one that the manifest supplies.
   */
  gives(url: URL, body: string): "password" | "address" | undefined {
    if (this.madeUpIn(`${url.href}\n${body}`).length > 0) return this.holdsPassword(url, body) ? "password" : "address";
    const name = userNameIn(url, body, (value) => this.passwords.has(value));
    return name === undefined || this.owns(name) ? undefined : "password";
  }

  /** Whether a request holds a password, by the name of a field or by what a run entered as one: it signs in or up. */
  holdsPassword(url: URL, body: string): boolean {
    return holdsPassword(url, body, (value) => this.passwords.has(value));
  }

  /** The numbers by which an action of an agent's test has asked for something: the entry of the record each was counted in, on how many presses it went out, and the last of them. */
  private readonly numbers = new Map<string, { entry: { times?: number; status?: number }; presses: number; last: object }>();
  /** Whether everything a body asks for by its number was asked for before, so that it is counted once. */
  wasAsked(body: string): boolean {
    return numbersIn(body).every((one) => one !== undefined && this.numbers.has(one));
  }

  /** Notes the numbers that a request of an action's asks by, once it is counted, and the entry it is counted in. `press`: the action that set it off. */
  countedOnce(body: string, entry: { times?: number }, press: object): void {
    if (!askedByNumber(body)) return;
    for (const one of new Set(numbersIn(body))) {
      if (one === undefined) continue;
      const known = this.numbers.get(one);
      this.numbers.set(one, { entry, presses: (known?.presses ?? 0) + (known?.last === press ? 0 : 1), last: press });
    }
  }

  /** Whether what was asked for before by its number has gone out on as many presses as it may (`UNREAD_PRESS_LIMIT`). What it asks for cannot be read, so it may change something each time. */
  askedTooOften(body: string, press: object): boolean {
    return numbersIn(body).some((one) => {
      const known = this.numbers.get(one!);
      return known !== undefined && known.last !== press && known.presses >= UNREAD_PRESS_LIMIT;
    });
  }

  /** Notes that it is sent once more, in the entry that stands for it, and gives that back. */
  sentAgain(body: string, press: object): { times?: number; status?: number } {
    const known = [...new Set(numbersIn(body))].map((one) => this.numbers.get(one!)!);
    for (const one of known) if (one.last !== press) Object.assign(one, { presses: one.presses + 1, last: press });
    const { entry } = known[0]!;
    entry.times = (entry.times ?? 1) + 1;
    // Until this one is answered.
    delete entry.status;
    return entry;
  }

  /** Notes the user name of a request that is sent on: from then on it is known. */
  knows(url: URL, body: string): void {
    const name = userNameIn(url, body, (value) => this.passwords.has(value));
    if (name !== undefined) this.userNames.add(name);
  }

  /** The addresses the run made up that a text carries. */
  private madeUpIn(text: string): string[] {
    const lower = text.toLowerCase();
    return [...this.issued].filter((address) => lower.includes(address) || lower.includes(encodeURIComponent(address)));
  }

  /** Remembers an address the manifest supplies, of an account or a fixture. */
  declare(value: unknown): void {
    if (typeof value === "string") {
      for (const address of value.match(ADDRESS) ?? []) this.declared.add(address.toLowerCase());
    } else if (Array.isArray(value)) {
      for (const item of value) this.declare(item);
    } else if (value !== null && typeof value === "object") {
      for (const item of Object.values(value)) this.declare(item);
    }
  }

  /** Whether the run made this address, or the manifest supplies it. */
  owns(address: string): boolean {
    const lower = address.toLowerCase();
    return this.issued.has(lower) || this.declared.has(lower);
  }

  /** An address the run made up that a text carries and that has not yet been counted as an account. */
  uncountedIn(text: string): string | undefined {
    return text === "" ? undefined : this.madeUpIn(text).find((address) => !this.counted.has(address));
  }

  /**
   * Counts an account the run makes, made with `address`, and records it as `account` (which names the address by its
   * placeholder only). False when the run has made as many as it may.
   */
  admitAccount(address: string, account: CreatedAccount): boolean {
    if (this.record.created.accounts.length >= WRITE_LIMITS.accounts) return false;
    this.counted.add(address.toLowerCase());
    this.record.created.accounts.push(account);
    return true;
  }

  /** Counts a submission. False when the run has sent as many writes as it may. */
  admitSubmission(submission: Submission): boolean {
    if (this.submissionsLeft <= 0) return false;
    this.record.created.submissions.push(submission);
    return true;
  }

  /**
   * Records a write that is not a submission. One an action of the run set off counts against
   * `WRITE_LIMITS.submissions`; one the page sent by itself (`sentBy`) does not, and counts against `PAGE_WRITE_LIMIT`
   * only. False when the run may send no more of its kind.
   */
  admitWrite(write: ActionWrite): boolean {
    if (write.sentBy === undefined ? this.submissionsLeft <= 0 : this.pageWritesSent >= PAGE_WRITE_LIMIT) return false;
    this.record.created.writes.push(write);
    return true;
  }

  get accountsLeft(): number {
    return WRITE_LIMITS.accounts - this.record.created.accounts.length;
  }

  /**
   * The writes the run's actions may still send: form submissions and the other writes its actions set off, together
   * (`WRITE_LIMITS`). What the page sends by itself is not among them.
   */
  get submissionsLeft(): number {
    return WRITE_LIMITS.submissions - this.record.created.submissions.length - this.actionWrites;
  }

  /** How many writes the pages sent by themselves, tied to no action of the run (`ActionWrite.sentBy`). */
  get pageWritesSent(): number {
    return this.record.created.writes.filter((write) => write.sentBy !== undefined).length;
  }

  /** How many writes the run's actions set off that were not submissions. */
  private get actionWrites(): number {
    return this.record.created.writes.length - this.pageWritesSent;
  }

  /** What a stop at the limit of writes says the run's actions have sent. */
  writesSent(): string {
    return `${this.record.created.submissions.length} form submissions and ${this.actionWrites} other writes`;
  }
}

// ---- one scenario's safeguards -------------------------------------------------------------------------------

/**
 * Holds one browser session to its run's safeguards.
 *
 * What a scenario sees is evidence only when the website answered it as it answers anyone (the evidence rule). So,
 * in a scenario, each of these ends it as couldn't test, and what it compared is set aside:
 *
 * - a request refused on its way out, by the request filter (`refusedOnTheWay`) or by a safeguard (`send`), whatever
 *   its origin and method and whoever set it off. Two exceptions. A request whose answer the page cannot read
 *   (`UNREAD`): it is recorded, and the scenario goes on. And a write the page sends by itself, outside the run's
 *   actions, that the run's scope refuses (`refusedQuietly`): it is recorded as the page's own, the scenario goes on,
 *   and a comparison made after it that does not match is couldn't test, never failed (`undecided`);
 * - an answer of 429 Too Many Requests, a bot challenge or a firewall's block (`FIREWALL_BLOCKS`) to the page itself,
 *   or to anything the page uses (`USED`: a frame's document, a script, a style, a request for data), of any origin
 *   and at any moment, or to a request the run sends itself;
 * - an answer of 403 Forbidden to the page itself, or to a request for data, or of the run's own, that an action of
 *   the run set off.
 *
 * A page answered with a 5xx keeps the meaning it has elsewhere in the engine: it counts towards the run's end (S6),
 * and only that.
 *
 * Whose doing a request was (`started`: an action of the run set it off, or the page sent it by itself) is asked for
 * the run's end (S6), for what is a submission, for a read the page sends to another website (let through when it is
 * the page's own: `pageRead`), and for a write the scope refuses (recorded without ending the scenario when it is the
 * page's own: `refusedQuietly`), and for which limit a write that reaches the application counts against (the run's
 * 20, or the bound on what the page sends by itself). It decides no write: every write the scope does not allow is
 * refused whoever sent it, every rule against deleting or cancelling holds for every write, and every write that
 * reaches the application is recorded and bounded whoever sent it. Nor can a wrong answer make a failure: after a
 * refused request of the page's own, a mismatch is couldn't test.
 */
export class SessionGuard {
  /** This session's stop, its own or the run's. */
  stop?: SafeguardStop;
  private readonly origin: string;
  private action = 0;
  /** The same as a thing of its own, by which the run tells the actions of all its browsers apart. */
  private press: object = {};
  /** The action being taken, from `before` on. */
  private tool?: string;
  /** When the current action began (`before`). */
  private actionAt = 0;
  /** Whether the current action submits a form: a control that sends its form, or Enter in one of its fields. */
  private submitting = false;
  /** What was read of each control the current action was let through on: a press is held to it (`agent/press.ts`). */
  passed: { readonly element: ElementHandle<Element>; readonly facts: ControlFacts }[] = [];
  /** What was typed into fields in this session, the last of it, for what may be sent to whom (`writesToStranger`). In memory only. */
  private typed: string[] = [];
  /** Where the current action's link leads that names somebody to write to (`checkControl`), and the page it stands on. */
  private leadsToSomebody?: { to: string; from: string };
  /** Every page such a link leads to: it is one whenever the window is on it. */
  private readonly somebodys = new Set<string>();
  /**
   * The page such a link opened, by the addresses it may have, with what was typed there, until the window leaves it:
   * nothing is sent from it (`mayGoFrom`). `from`: the page the link stands on, where that is another. `drawn`: the steps
   * that its own script drew after it, each under an address of its own. `told`: whether the agent has heard so.
   */
  private toSomebody?: { pages: Set<string>; from?: string | undefined; drawn?: string[]; typed: string[]; told: boolean };
  /** Whether the heading of the page in the window says that it is one (`readHeading`), and the pages of which the agent has heard so. */
  private headed = false;
  private readonly headedTold = new Set<string>();
  /** Whether the current action was taken on such a page. */
  private wasOnOne = false;
  /** Whether a write goes to the basket, by its address and the operation it names, and whether an address that is opened empties it: told by the agent, which has the words for it (`agent/ruled-out.ts`). */
  basket?: { fills: (address: string, body: string) => boolean; emptied: (address: string) => boolean };
  /** Whether a write of the current action went on to the website. */
  private went = false;
  /** The submission the current action is making, once it has been counted. */
  private current?: { action: number; submission: Submission };
  /** The run's own request, sent by `api_request`: its method and its path as recorded. */
  private own?: { method: string; path?: string };
  /** The same request as the run's count of refusals knows it: its method, origin and path (`Safeguards.noteRefusal`). */
  private ownAddress?: string;
  /** Answers whose page is being read for a firewall's block page (`inspect`). */
  private readonly reading = new Set<Promise<void>>();
  /** A stop met where nothing can be thrown (a refused request, an answer). Raised when the action ends, or at the next step. */
  private pending?: SafeguardStop;
  /**
   * Whether the page the current action opened has begun to load (its request has started), and whether it has been
   * handed over: the request filter is giving the browser its answer (`answering`), or it has replaced the page the
   * action was taken on (`framenavigated`), whichever is told first. The document cannot ask for anything before it
   * has its answer, so what is asked for from the hand-over on is the page's own, whatever action loaded it. Until
   * then, what the page the action was taken on still sends (a link's ping, a call its click handler makes) is the
   * action's. `framenavigated` alone is not enough: the browser can tell of a request the new document makes before it
   * tells that the document has replaced the old one.
   */
  private loading = false;
  private committed = false;
  /** Whether the page a page action left was not looked at for a bot challenge, because the action failed. */
  private unlooked = false;
  /** The request filter's policy (`networkFilter`), asked the same question the filter asks. */
  private policy?: () => RequestPolicy;
  /** Requests an action of the run set off (`started`). */
  private readonly acted = new WeakSet<Request>();
  /** The record of a write the run counted or recorded, for its answer. */
  private readonly answered = new WeakMap<Request, { method?: string; path?: string; status?: number }>();
  private readonly accounts: CreatedAccount[] = [];
  private readonly submissions: Submission[] = [];
  private readonly writes: ActionWrite[] = [];
  private readonly interference: Interference[] = [];
  /** Actions a safeguard refused in a session that goes on after a refusal. */
  private declined: { kind: StopKind; detail: string; step: number; again?: string }[] = [];
  /** The published test card numbers this session typed into a form that was let through as a test one, by the site the form is on. */
  private readonly testCards = new Map<string, Set<string>>();
  /** The numbers being typed into such a form, while the step is under way, and the site it is on. */
  private typingCards: { site: string; cards: readonly string[] } | undefined;
  /** The press that pays that was let through (`pressHere`), while its step is under way. */
  private paid: string | undefined;
  /** Whether what this session sees decides a verdict. Discovery maps pages and compares nothing. */
  private readonly judged: boolean;
  /** What the page sent by itself that the record names (`notePage`), and the keys of those it has named. */
  private readonly pageRequests: PageRequest[] = [];
  private readonly pageKeys = new Set<string>();
  private pageRequestsNotKept = 0;
  /**
   * The first of the page's own requests that was refused (`refusedQuietly`): how many comparisons the scenario had
   * recorded by then, and why it was refused.
   */
  private refusedSince?: { at: number; outcome: string };
  /**
   * The first answer to a dialog of a country, region, language or currency whose request was refused, though the
   * dialog closed (`settleAnswer`): how many comparisons the scenario had recorded by then.
   */
  private answeredSince?: { at: number };
  /**
   * The dialog the current action answers, when it asks only for a visitor's preferences (`preferenceDialogAt`);
   * whether it asks for more than consent to cookies (`CHOICE_DIALOG`); and the stop that a request refused while it
   * was answered would have made (`interfere`), held until it is known whether the dialog closed (`settleAnswer`).
   */
  private inDialog?: { dialog: ElementHandle<Element>; choice: boolean; held?: SafeguardStop };

  /**
   * `continues`: the session is one agent's whole test, not one planned scenario. A refused action is refused and the
   * session goes on (`ActionRefused`); a request refused on its way is recorded with whether the page could have
   * read its answer (`refusedRequests`) and the session goes on. What ends a session still ends it: a bot challenge,
   * a page the website refused, a limit on writes.
   */
  constructor(
    readonly run: Safeguards,
    private readonly session: Session,
    readonly attempt: LiveAttempt,
    private readonly options: { continues?: boolean } = {},
  ) {
    this.origin = new URL(session.baseUrl).origin;
    this.judged = attempt !== "discovery";
  }

  private readonly refusedKept: RefusedRequest[] = [];
  private refusedNotKept = 0;
  private refusedNotKeptMay = 0;
  /** Every refused request by its key, with the most it may have changed; and how many came after there was no room for more keys. */
  private readonly refusedAll = new Map<string, RefusalWeight>();
  private refusedUnkeyed = 0;
  /**
   * The requests the run refused, for a session that goes on after a refusal. `kept`: those listed in full.
   * `notKept`: how many more there were, and `notKeptMay` how many of those may have changed what the page showed.
   * `unkeyed`: how many were refused after even their keys were no longer kept, so that `refusalOf` cannot answer for them.
   */
  refusedRequests(): { kept: readonly RefusedRequest[]; notKept: number; notKeptMay: number; unkeyed: number } {
    return { kept: this.refusedKept, notKept: this.refusedNotKept, notKeptMay: this.refusedNotKeptMay, unkeyed: this.refusedUnkeyed };
  }

  /**
   * Whether this session refused a request sent this way to this address, and if so the most that refusal may have
   * changed. Answers for every refusal it has a key for, listed in full or not.
   */
  refusalOf(method: string, address: string): RefusalWeight | undefined {
    return this.refusedAll.get(refusalKey(method, address));
  }

  /** The window's address as each request was made (of one sent on, the first: `firstOf`): a page may be on another by the time the answer comes. */
  private readonly askedOn = new WeakMap<Request, string>();
  private readonly siteSaidNo: { step: number; what: string; on: string; byPage?: true }[] = [];
  private siteSaidNoMore = 0;
  /**
   * In a session that goes on (`continues`): the answers of 403 the website gave to a request for data that an action
   * of the run set off, or that the page sent a moment after one, and those it gave to a request for data of its own
   * origin that the page sent by itself (`byPage`). `kept`: the first of them, as the records name a request; `more`:
   * how many came after. `on`: the window's address as the request was made, whole, in no report. See `answer`.
   */
  siteRefusals(): { kept: readonly { step: number; what: string; on: string; byPage?: true }[]; more: number } {
    return { kept: this.siteSaidNo, more: this.siteSaidNoMore };
  }

  /** Keeps an answer of 403 (`siteRefusals`), with as much of its path as is kept of a refused request (`REFUSED_ADDRESS`). One address answered so again and again is one. */
  private noteSiteRefusal(request: Request, url: URL, method: string, byPage = false): void {
    const what = this.named(this.sentOf(url, method, REFUSED_ADDRESS));
    if (this.siteSaidNo.some((one) => one.what === what)) return;
    if (this.siteSaidNo.length < 20) this.siteSaidNo.push({ step: this.session.steps.length + 1, what, on: this.askedOn.get(firstOf(request)) ?? this.session.page.url(), ...(byPage ? { byPage } : {}) });
    else this.siteSaidNoMore += 1;
  }

  /** The actions a safeguard refused, in a session that goes on after a refusal: by the kind of stop each would have been, and why. */
  declinedActions(): readonly { kind: StopKind; detail: string; step: number }[] {
    return this.declined;
  }

  /** Where a live connection was closed (`socketClosed`): an origin and a path, never a query. */
  private readonly socketsClosed = new Set<string>();

  private noteRefused(url: URL, method: string, resourceType: string, why: RefusedRequest["why"]): void {
    if (!this.options.continues) return;
    const refused: RefusedRequest = { step: this.session.steps.length + 1, method, address: this.addressOf(url, REFUSED_ADDRESS), resourceType, ownSite: url.origin === this.origin, unread: UNREAD.has(resourceType), why, on: this.session.page.url() };
    const weight = weightOf(refused);
    const key = refusalKey(method, url.toString());
    const known = this.refusedAll.get(key);
    const ranks: readonly RefusalWeight[] = ["harmless", "unlikely", "may"];
    if (known !== undefined) {
      if (ranks.indexOf(weight) > ranks.indexOf(known)) this.refusedAll.set(key, weight);
    } else if (this.refusedAll.size < REFUSED_KEYS) this.refusedAll.set(key, weight);
    else this.refusedUnkeyed += 1;
    if (this.refusedKept.length >= REFUSED_KEPT) {
      this.refusedNotKept += 1;
      if (weight === "may") this.refusedNotKeptMay += 1;
      return;
    }
    this.refusedKept.push(refused);
  }

  /** The element a check looks at: one already found in the page (a handle), or one to find by its description. */
  private async find(element: Parameters<typeof locate>[1] | ElementHandle<Element>): Promise<Locator> {
    // A handle is asked as a locator is (`apart.ts`), and the checks do nothing else with it.
    if (typeof (element as { evaluateHandle?: unknown }).evaluateHandle === "function") return element as unknown as Locator;
    return locate(this.session.page, element as Parameters<typeof locate>[1]);
  }

  private where(): { scenario: string; attempt: LiveAttempt; step: number } {
    return { scenario: this.session.scenario.id, attempt: this.attempt, step: this.session.steps.length + 1 };
  }

  private stopOf(kind: StopKind, detail: string, signal?: ChallengeSignal): SafeguardStop {
    return { kind, words: STOP_WORDS[kind], detail, ...(signal === undefined ? {} : { signal }), run: RUN_STOPS.has(kind), ...this.where() };
  }

  /**
   * This session's stop, taking over the run's when the run has stopped, and a stop met while a step ran that failed
   * before it could end the scenario (`pending`).
   */
  halted(): SafeguardStop | undefined {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.end(pending);
    if (this.stop === undefined && this.run.stop !== undefined) this.stop = this.run.stop;
    return this.stop;
  }

  /**
   * Ends the scenario as "couldn't test", and the run as well for a stop that ends the run. The first stop is the
   * scenario's, but for a bot challenge found on a page the website refused: the challenge is the reason it refused it.
   */
  private end(stop: SafeguardStop): SafeguardStop {
    if (stop.run) this.run.stopRun(stop);
    const explains = stop.kind === "bot-challenge" && this.stop?.kind === "page-refused";
    if (this.stop === undefined || explains) this.stop = stop.run ? (this.run.stop ?? stop) : stop;
    const kept = this.stop;
    this.session.outcome = { kind: "blocked", reason: `Couldn't test: ${kept.words} (${kept.detail}). This says nothing about whether the requirement is met.` };
    return kept;
  }

  /**
   * In a session that goes on: a request of the action under way that a limit on what the run may send kept back
   * (`interfere`). The action itself was done, so it is told of once it is over (`after`), and once however many it sent.
   */
  private keptBack?: SafeguardStop;

  /** Whether this is an agent's own test that may change the website: what it decides by itself is held to more than what was planned and looked over. */
  private get mayChange(): boolean {
    return this.options.continues === true && this.run.scope === "functional";
  }

  /** Keeps an action refused in a session that goes on, for its report. `again`: the press it was (`pressHere`), where a typed test card is all it waits for. */
  private decline(stop: Pick<SafeguardStop, "kind" | "detail">, again?: string): void {
    this.declined.push({ kind: stop.kind, detail: stop.detail, step: this.session.steps.length + 1, ...(again === undefined ? {} : { again }) });
  }

  /** A press on the page the window is on, by the page and the control's name: the same one made again has the same. */
  private pressHere(name: string): string {
    const at = this.session.page.url();
    return `${URL.canParse(at) ? new URL(at).origin + new URL(at).pathname + new URL(at).search : at}\n${name}`;
  }

  /** Ends the scenario, or refuses the action alone in a session that goes on. `then`: what such a session is told of doing it again, where it may. `again`: see `decline`. */
  private raise(stop: SafeguardStop, then: string = NEVER_AROUND, again?: string): never {
    const limit = LIMIT_REACHED[stop.kind];
    if (this.options.continues && limit !== undefined) {
      this.decline(stop);
      throw new ActionRefused(`Not done: ${limit}. Nothing was pressed, and the test goes on without it.`);
    }
    if (this.options.continues && ACTION_STOPS.has(stop.kind)) {
      this.decline(stop, again);
      throw new ActionRefused(`Refused by a safeguard: ${stop.words} (${stop.detail}). Nothing was done. ${then}`);
    }
    const kept = this.end(stop);
    throw new SafeguardStopped(`Stopped by a safeguard: ${kept.words} (${kept.detail}). The scenario ends here.`);
  }

  /**
   * Refuses the action about to be taken: nothing is done, and the scenario ends as couldn't test. What the run would
   * see after an action it meant to take and could not would say nothing about the requirement. `what`: what an agent's
   * report says was refused, where the kind alone would say more than is known.
   */
  private refuse(kind: InterferenceKind, why: string, what: string = INTERFERENCE[kind]): never {
    this.interference.push({ kind, ...this.where(), ...(this.tool ? { tool: this.tool } : {}) });
    if (this.options.continues) {
      // Kept for the report beside the actions refused for a human check or a payment: what was not done is said.
      this.decline({ kind: "safeguard-interfered", detail: `it refused ${what}` });
      throw new ActionRefused(`Refused by a safeguard: ${why} Nothing was done.`);
    }
    const stop = this.end(this.stopOf("safeguard-interfered", `it refused ${INTERFERENCE[kind]}`));
    throw new SafeguardStopped(`Refused by a safeguard: ${why} Nothing was done. The scenario ends here: ${stop.words}, so what would follow says nothing about the requirement.`);
  }

  /** A request as the record names it: its method, and its path on the application, sanitised; none for another origin. */
  private sentOf(url: URL, method: string, most?: number): { method: string; path?: string } {
    const path = url.origin === this.origin ? this.pathOf(url.toString(), most) : undefined;
    return { method, ...(path === undefined ? {} : { path }) };
  }

  /** A request in the reason a session is stopped for: in an agent's session with its path whole (`whole`), for that session's page may hold a secret that is in it. */
  private inReason(url: URL, method: string): string {
    if (!this.options.continues) return this.named(this.sentOf(url, method));
    const { path } = this.sentOf(url, method, REFUSED_ADDRESS);
    return this.named({ method, ...(path === undefined ? {} : { path: whole(path, 200, "bare") }) });
  }

  /** The same, in words: "POST /saved", or "POST to another website". */
  private named(sent: { method: string; path?: string }): string {
    return `${sent.method}${sent.path === undefined ? " to another website" : ` ${sent.path}`}`;
  }

  /**
   * Notes a request a safeguard, or the request filter, stopped on its way out. In a scenario it ends the scenario as
   * couldn't test when the current step is over (`pending`), whoever set the request off: what the page shows without
   * it is not what the application shows. Not a request whose answer the page cannot read (`UNREAD`): that one is
   * only recorded. `stop` is the stop to end it with when it is not `safeguard-interfered`.
   */
  private interfere(kind: InterferenceKind, sent: { method: string; path?: string }, resourceType: string, stop?: SafeguardStop): void {
    const unread = UNREAD.has(resourceType);
    // A write the scope or the request filter refused as the run answered a cookie or region dialog: a consent
    // tool recording the answer, most often. Held, not yet a stop: if the dialog closed, the scenario goes on.
    const answer = this.inDialog !== undefined && stop === undefined && !unread && (kind === "read-only-write" || kind === "request-filter") && !READ_METHODS.has(sent.method);
    if (this.judged) {
      const tool = this.session.acting;
      this.interference.push({ kind, ...this.where(), ...(tool ? { tool } : {}), request: sent, ...(unread ? { unread: true as const } : {}), ...(answer ? { dialog: true as const } : {}) });
    }
    if (answer && this.judged && !this.options.continues) {
      this.inDialog!.held ??= this.stopOf("safeguard-interfered", `it stopped ${INTERFERENCE[kind]}: ${this.named(sent)}`);
      return;
    }
    if (stop && this.options.continues && LIMIT_REACHED[stop.kind] !== undefined) {
      if (this.keptBack === undefined) this.decline(stop);
      this.keptBack ??= stop;
      return;
    }
    if (stop) {
      this.pending ??= stop;
      return;
    }
    if (!this.judged || unread || this.options.continues) return;
    this.pending ??= this.stopOf("safeguard-interfered", `it stopped ${INTERFERENCE[kind]}: ${this.named(sent)}`);
  }

  /**
   * The request filter refused a request (`networkFilter`): its policy does not allow it, or its answer redirected it
   * to an address the policy refuses. See `interfere`.
   */
  refusedOnTheWay(request: Request, why: "policy" | "redirect" | "redirects"): void {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    const method = request.method().toUpperCase();
    this.noteRefused(url, method, request.resourceType(), why === "policy" ? "not allowed in this run" : "redirected to an address this run refuses");
    if (why === "policy" && this.refusedQuietly(request, url, method)) return;
    const kind: InterferenceKind = why !== "policy" ? "redirect-away" : this.run.scope === "read_only" && !READ_METHODS.has(method) ? "read-only-write" : "request-filter";
    this.interfere(kind, this.sentOf(url, method), request.resourceType());
  }

  /**
   * A write the page sent by itself, outside the run's actions, that the run's scope refuses: in a read-only run any
   * write, in a functional run one to another website. It is refused all the same. It is recorded as the page's own
   * (`PageRequest`), and the scenario goes on: the run did not set it off. But what the page shows after it may not be
   * what a visitor sees, so a comparison made from then on that does not match is couldn't test (`undecided`). Not a
   * request whose answer the page cannot read (`UNREAD`), which is recorded as before. True for such a write.
   */
  private refusedQuietly(request: Request, url: URL, method: string): boolean {
    if (this.acted.has(request) || READ_METHODS.has(method) || UNREAD.has(request.resourceType())) return false;
    const outcome = this.run.scope === "read_only" ? PAGE_REQUEST_OUTCOMES["read-only"] : url.origin !== this.origin ? PAGE_REQUEST_OUTCOMES.elsewhere : undefined;
    if (outcome === undefined) return false;
    this.notePage(url, method, outcome);
    this.refusedSince ??= { at: this.session.assertionResults.length, outcome };
    return true;
  }

  /**
   * Whether a request is a read the page sends by itself, outside the run's actions, that may go to a public https host
   * of another origin whatever it reads (`BrowserRequest.byPage`): a GET or HEAD, a frame's document among them, but
   * never one that loads a document into a page itself, the run's or a window opened from it. Asked by the request
   * filter, after `send` has seen the request.
   */
  pageRead(request: Request): boolean {
    if (this.acted.has(request) || !PAGE_READS.has(request.method().toUpperCase())) return false;
    if (!request.isNavigationRequest()) return true;
    try {
      return request.frame().parentFrame() !== null;
    } catch {
      // A request with no frame (a service worker's) is not the page's.
      return false;
    }
  }

  /** Puts a request the page sent by itself on record (`PageRequest`), each one once in the scenario. */
  private notePage(url: URL, method: string, outcome: PageRequestOutcome): void {
    const address = this.addressOf(url);
    const key = `${outcome} ${method} ${address}`;
    if (this.pageKeys.has(key)) return;
    this.pageKeys.add(key);
    if (this.pageRequests.length >= PAGE_REQUESTS_KEPT) {
      this.pageRequestsNotKept += 1;
      return;
    }
    this.pageRequests.push({ ...this.where(), sentBy: "the page itself", method, address, outcome });
  }

  /**
   * Once one of the page's own requests was refused (`refusedQuietly`), a comparison made from then on that did not
   * match says nothing about the requirement: the page may not have behaved as it does for a visitor. Such comparisons
   * are set aside, with every other comparison of the same assertion, and the reason says why. The verdict is then
   * computed from the rest: couldn't test, unless a comparison made before the refusal did not match. A comparison that
   * matched stays as it is.
   *
   * Once the run answered a dialog of a country, region, language or currency and its answer was refused
   * (`answeredSince`), what the page shows from then on may be another country's or language's than the one answered,
   * and a match says no more than a mismatch: every comparison made from then on is set aside, matches as well. Undefined
   * when there is nothing to set aside.
   */
  undecided(results: AssertionResult[]): { kept: AssertionResult[]; setAside: AssertionResult[]; reason: string } | undefined {
    const since = this.refusedSince;
    const answered = this.answeredSince;
    const failedBefore = (at: number) => new Set(results.slice(0, at).filter((r) => !r.pass).map((r) => r.assertionId));
    const refused = new Set<string>();
    if (since !== undefined) {
      const before = failedBefore(since.at);
      for (const r of results.slice(since.at)) if (!r.pass && !before.has(r.assertionId)) refused.add(r.assertionId);
    }
    const afterAnswer = new Set<string>();
    if (answered !== undefined) {
      const before = failedBefore(answered.at);
      for (const r of results.slice(answered.at)) if (!before.has(r.assertionId)) afterAnswer.add(r.assertionId);
    }
    const after = new Set([...refused, ...afterAnswer]);
    if (after.size === 0) return undefined;
    const reasons = [
      ...(refused.size > 0 && since !== undefined ? [`a request the page made was ${since.outcome}, so the page may not have behaved as it does for a visitor. What did not match after it is set aside`] : []),
      ...(afterAnswer.size > 0
        ? ["the run answered a dialog of a country, region, language or currency, and what the answer sent was refused, so the page may not show what it shows a visitor who answered so. What was compared after it is set aside, matches as well"]
        : []),
    ];
    return {
      kept: results.filter((r) => !after.has(r.assertionId)),
      setAside: results.filter((r) => after.has(r.assertionId)),
      reason: `Couldn't test: ${reasons.join("; and ")}: it says nothing about whether the requirement is met.`,
    };
  }

  /**
   * Watches what the browser is answered and what it sends. Call once, after the request filter is in place, with the
   * policy that filter asks (`networkFilter`).
   */
  async watch(policy: () => RequestPolicy): Promise<void> {
    this.policy = policy;
    const { context } = this.session;
    context.on("request", (request) => this.started(request));
    this.session.page.on("framenavigated", (frame) => {
      if (this.loading && frame === this.session.page.mainFrame()) this.committed = true;
    });
    context.on("response", (response) => this.answer(response));
    // Registered after the request filter, so it sees each request first and hands it on (`route.fallback`).
    await context.route("**/*", async (route, request) => {
      try {
        await this.send(route, request);
      } catch (error) {
        if (!this.tooLarge(request, error)) throw error;
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    });
  }

  /** Whether a request loads a document into the page itself. */
  private mainDocument(request: Request): boolean {
    try {
      return request.isNavigationRequest() && request.frame() === this.session.page.mainFrame();
    } catch {
      // A request with no frame (a service worker's) is not the page's.
      return false;
    }
  }

  /**
   * Marks the requests an action of the run sets off (S6, and the count of submissions): what the page sends while the
   * browser carries the action out and for `ACTION_GRACE_MS` after, up to and including the request for the page it
   * opens (a form sent with POST that loads a page is the action's write). What that page asks for once it has been
   * handed its answer (`answering`), what the page sends while it settles, and whatever it sends while the run is not
   * acting, is the page's own.
   */
  private started(request: Request): void {
    this.askedOn.set(request, this.session.page.url());
    if (this.session.acting === undefined || (this.loading && this.committed) || this.acted.has(request)) return;
    const settling = settlingSince.get(this.session.page);
    if (settling !== undefined && settling >= this.actionAt && Date.now() - settling > ACTION_GRACE_MS) return;
    this.acted.add(request);
    if (this.mainDocument(request)) this.loading = true;
  }

  /**
   * The request filter is about to give the browser its answer to a request it sent itself (`FilterNotices.answering`).
   * For the page the current action opened, that is the hand-over: the document can begin to load only once it has its
   * answer, so what is asked for from now on is the page's own (`started`). An answer that is a redirect is the
   * hand-over as well: the browser goes on from it by itself, to an address the filter has checked. What the page the
   * action was taken on still sends after this moment is taken as the page's own as well: every write is refused or
   * recorded all the same.
   */
  answering(request: Request): void {
    if (this.loading && this.acted.has(request) && this.mainDocument(request)) this.committed = true;
  }

  /**
   * A WebSocket the run closed as the page opened it (`openSession`): kept with the requests the run refused, in a
   * session that goes on after one. A page may have been waiting on what the socket would have brought. In a functional
   * run one place is kept once: a page that listens tries again and again, often with another query each time.
   */
  socketClosed(address: string): void {
    try {
      const url = new URL(address.replace(/^ws/i, "http"));
      if (this.run.scope === "functional") {
        const place = `${url.origin}${url.pathname}`;
        if (this.socketsClosed.has(place)) return;
        if (this.socketsClosed.size < REFUSED_KEPT) this.socketsClosed.add(place);
      }
      this.noteRefused(url, "GET", "websocket", "not allowed in this run");
    } catch {
      // An address that cannot be read names nothing to keep.
    }
  }

  /** Counts a refusal or a challenge in an answer (S6), and applies the evidence rule to it. */
  private answer(response: Response): void {
    let request: Request;
    let url: URL;
    try {
      request = response.request();
      url = new URL(response.url());
    } catch {
      return;
    }
    const status = response.status();
    const entry = this.answered.get(request);
    if (entry) entry.status = status;
    const page = this.mainDocument(request);
    const type = request.resourceType();
    const used = page || USED.has(type);
    const data = type === "xhr" || type === "fetch";
    const acted = this.acted.has(request);
    const method = request.method().toUpperCase();
    const what = page ? "a page load" : this.inReason(url, method);
    const headers = response.headers();
    if (challengeHeader(headers)) return this.blocked(page, used, what, "a bot challenge", "challenge-header");
    const firewall = firewallBlock(status, headers);
    if (firewall !== undefined) return this.blocked(page, used, what, `a block by ${firewall}`, "firewall-block");
    if (used && (page || this.judged) && mayBeBlockPage(status, headers)) this.inspect(response, page, what);
    if (!isRefusal(status)) return;
    // The run's end (S6): the page itself, or the application answering a request an action of the run set off. A
    // script, an analytics call or an image of another origin, or a request the page made by itself (as it loaded, as
    // it settled, or later), does not count. One address (its method, origin and path, not its query) refused again
    // and again counts once in the window.
    const own = url.origin === this.origin && data && acted;
    if (page || own) this.run.noteRefusal(status, this.where(), `${method} ${url.origin}${url.pathname}`);
    if (!this.judged) return;
    // The evidence rule.
    if (status === 429 && used) this.end(this.stopOf("page-refused", `it answered ${what} with 429 Too Many Requests`));
    else if (status === 403 && (page || (data && acted))) {
      // One planned scenario ends here: what it was to compare may rest on that answer. An agent's whole test does not
      // end on one such answer to a request for data, which may as well be the page's own poll sent a moment after an
      // action: it is kept and told, the report says nothing in it is definite, and the test goes on. The page
      // itself refused, a 429, a challenge, a firewall's block, and refusal after refusal (S6) end it as ever.
      if (!page && this.options.continues) {
        this.noteSiteRefusal(request, url, method);
      } else this.end(this.stopOf("page-refused", `it answered ${what} with 403 Forbidden`));
    } else if (status === 403 && data && url.origin === this.origin && this.options.continues) {
      // An agent's test only: the website's 403 to a request for data the page itself sent (as it loaded, or later by
      // itself) is kept with the others it is told of and the report counts. What the page shows may rest on that
      // answer too. Nothing ends on it, here as above.
      this.noteSiteRefusal(request, url, method, true);
    }
  }

  /**
   * The website, or a firewall or bot-management service in front of it, answered something the page uses with a bot
   * challenge or a block: on the page itself it ends the run, as a challenge found on the page does; on anything else
   * the page uses, of any origin, it ends the scenario as couldn't test.
   */
  private blocked(page: boolean, used: boolean, what: string, how: string, signal: ChallengeSignal): void {
    if (page) this.end(this.stopOf("bot-challenge", `the website answered a page load with ${how}`, signal));
    else if (used && this.judged) this.end(this.stopOf("page-refused", `it answered ${what} with ${how}`, signal));
  }

  /** Reads an answer that may be a firewall's block page (`FIREWALL_BLOCKS`), in memory, and applies `blocked`. */
  private inspect(response: Response, page: boolean, what: string): void {
    const read = (async () => {
      try {
        const body = await response.body();
        const found = firewallBlock(response.status(), response.headers(), body.subarray(0, BLOCK_PAGE.bytes).toString("latin1"));
        if (found !== undefined) this.blocked(page, true, what, `a block by ${found}`, "firewall-block");
      } catch {
        // An answer whose page cannot be read (the browser has let it go): not a block page anyone can tell.
      }
    })();
    this.reading.add(read);
    void read.then(() => this.reading.delete(read));
  }

  /** Waits for the answers being read for a block page (`inspect`), for `BLOCK_PAGE.waitMs` at most. */
  async settled(): Promise<void> {
    if (this.reading.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.reading]), new Promise<void>((resolve) => (timer = setTimeout(resolve, BLOCK_PAGE.waitMs)))]);
    clearTimeout(timer);
  }

  /**
   * Each request on its way out, before the request filter: a deletion or cancellation under any name is stopped; a
   * read of another website that the page sends by itself is put on record; and in a functional run the accounts,
   * submissions and other writes it makes are counted, limited and recorded, and what the page writes by itself is
   * recorded and bounded. Then it is handed on to the filter, which decides the rest and tells what it refuses
   * (`refusedOnTheWay`).
   */
  private async send(route: Route, request: Request): Promise<void> {
    this.started(request);
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.fallback();
    }
    const method = request.method().toUpperCase();
    const type = request.resourceType();
    const sent = this.sentOf(url, method);
    if (READ_METHODS.has(method)) {
      // A GraphQL operation sent with GET that deletes is a write for all its method says, wherever it goes.
      if (graphqlAddressDeletes(url) || (this.mayChange && url.origin === this.origin && this.deletesOpened(url.href))) {
        this.noteRefused(url, method, type, "would delete or cancel");
        this.interfere("deletes-or-cancels", sent, type);
        return route.abort("blockedbyclient");
      }
      // A read of another website that the page sends by itself, and that the request filter lets through as such.
      const byPage = url.origin !== this.origin && this.policy !== undefined && this.pageRead(request);
      if (byPage && browserRequestAllowed(this.policy!(), { url: url.toString(), method, resourceType: type, isNavigation: request.isNavigationRequest(), byPage: true })) {
        this.notePage(url, method, PAGE_REQUEST_OUTCOMES["let-through"]);
      }
      return this.mayChange && url.origin === this.origin ? this.read(route, request, url, "", sent) : route.fallback();
    }
    // A write to another website: the request filter refuses it, whoever sends it (`refusedOnTheWay`).
    if (url.origin !== this.origin) return route.fallback();
    // Read in memory to decide, never kept, recorded or reported.
    const body = request.postDataBuffer()?.toString("latin1") ?? "";
    // What only asks deletes nothing, whatever it is about: of it, only the address and the headers are read for that.
    const asks = this.mayChange && asksToRead(body);
    const sends = asks ? besideQuestion(body) : body;
    // Deleting and cancelling, under any name: this run cannot tell that what is deleted is its own, so nothing is.
    if (this.wouldDelete(url, method, request.headers(), sends)) {
      this.noteRefused(url, method, type, "would delete or cancel");
      if (!this.refusedQuietly(request, url, method)) this.interfere("deletes-or-cancels", sent, type);
      return route.abort("blockedbyclient");
    }
    if (this.run.scope !== "functional") return route.fallback();
    // What the request filter will refuse is never sent, and uses up nothing: decided as the filter decides it.
    const allowed = this.policy === undefined || browserRequestAllowed(this.policy(), { url: url.toString(), method, resourceType: type, isNavigation: request.isNavigationRequest() });
    if (!allowed) return route.fallback();
    const acted = this.acted.has(request);
    const loads = method === "POST" && request.isNavigationRequest() && this.mainDocument(request);
    // Many websites send with POST what they only ask for.
    if (asks && !loads) return this.read(route, request, url, body, sent);
    // On a page for writing to somebody, whichever control or script sends it, and whoever wrote what it holds.
    if (this.onPageToSomebody() && !this.mayGoFrom(url, body, acted || loads)) {
      this.noteRefused(url, method, type, "writes to somebody, who may be the company itself or a person");
      this.interfere("sends-to-others", sent, type);
      return route.abort("blockedbyclient");
    }
    // Whatever control or script sends it: no action of an agent's sends anything to a person.
    if (this.mayChange && (acted || loads) && writesToStranger(url, body, (one) => this.mayReceive(one), this.typed)) {
      this.noteRefused(url, method, type, "holds an e-mail address this run did not make");
      this.interfere("foreign-address", sent, type);
      return route.abort("blockedbyclient");
    }
    if (this.mayChange && (acted || loads) && writesToSomebody(url, body, (value) => this.isOurs(value))) {
      this.noteRefused(url, method, type, "writes to somebody, who may be the company itself or a person");
      this.interfere("sends-to-others", sent, type);
      return route.abort("blockedbyclient");
    }
    // Sent by its number, a question uses up nothing where the page asks it by itself, or where the same was counted
    // before, on up to `UNREAD_PRESS_LIMIT` presses. That it was one is not known, and is said as that
    // (`agent/changed.ts`). A form that goes out so is counted each time, as every form is.
    const formSent = (acted && this.submitting && !UNREAD.has(type)) || loads;
    if (this.mayChange && !loads && askedByNumber(body)) {
      if (!acted) return this.read(route, request, url, body, sent);
      if (!formSent && this.run.wasAsked(body)) {
        if (!this.run.askedTooOften(body, this.press)) return this.read(route, request, url, body, sent, true);
        this.noteRefused(url, method, type, "a limit on writes was reached");
        this.interfere("write-limit", sent, type, this.stopOf("submission-limit", SAME_TOO_OFTEN));
        return route.abort("blockedbyclient");
      }
    }
    const uncounted = this.run.uncountedIn(body);
    const given = this.mayChange ? this.run.accountsIn(url, body) : uncounted === undefined ? [] : [{ by: "address", value: uncounted } as const];
    if (given.length > this.run.accountsLeft) return this.pastAccounts(route, url, method, type, sent);
    // An agent's run counts an account once something is sent: a limit met after this has the website given none.
    const counts = (entry?: { times?: number }): void => {
      this.went ||= acted || loads;
      for (const one of given) this.admitAccount(one);
      if (this.mayChange) this.run.knows(url, body);
      if (entry !== undefined) this.run.countedOnce(body, entry, this.press);
    };
    if (!this.mayChange) counts();
    // A submission: a write of a form the run's action submitted (by its control, or by Enter in one of its fields),
    // or a POST that loads a document into the page. An action counts once, however many writes it sends. Every other
    // write an action of the run sets off (a page's own call as a link is followed, say, or a link's ping) counts once
    // on its own. One the page sends by itself, as it loads, as it settles or later, is recorded as the page's
    // (`sentBy`) and does not count: it is bounded by `PAGE_WRITE_LIMIT`, past which the run stops.
    if (formSent) {
      if (this.current?.action !== this.action) {
        const submission: Submission = { ...this.where(), tool: this.session.acting ?? "the page", page: this.pathOf(this.session.page.url()), form: sent.path, requests: [] };
        if (!this.admitSubmission(submission)) {
          this.noteRefused(url, method, type, "a limit on writes was reached");
          this.interfere("write-limit", sent, type, this.stopOf("submission-limit", this.run.writesSent()));
          return route.abort("blockedbyclient");
        }
        this.current = { action: this.action, submission };
      }
      const entry: Submission["requests"][number] = { ...sent };
      if (this.mayChange) counts(entry);
      this.current.submission.requests.push(entry);
      this.answered.set(request, entry);
      return route.fallback();
    }
    const write: ActionWrite = acted ? { ...this.where(), tool: this.session.acting ?? "the page", ...sent } : { ...this.where(), tool: "the page", ...sent, sentBy: "the page itself" };
    if (!this.run.admitWrite(write)) {
      const stop = acted ? this.stopOf("submission-limit", this.run.writesSent()) : this.stopOf("page-write-limit", `the page sent more than ${PAGE_WRITE_LIMIT} writes by itself`);
      this.noteRefused(url, method, type, "a limit on writes was reached");
      this.interfere("write-limit", sent, type, stop);
      return route.abort("blockedbyclient");
    }
    if (this.mayChange) counts(write);
    this.writes.push(write);
    this.answered.set(request, write);
    return route.fallback();
  }

  /**
   * Whether reading a request ended in `error` because it is too large. What was not read is not sent, in an agent's
   * functional test: it is listed as refused, and the test goes on.
   */
  tooLarge(request: Request, error: unknown): boolean {
    if (!this.mayChange || !(error instanceof RangeError)) return false;
    const [url, method, type] = [new URL(request.url()), request.method().toUpperCase(), request.resourceType()];
    this.noteRefused(url, method, type, "too large to be read");
    this.interfere("request-filter", this.sentOf(url, method), type);
    return true;
  }

  /** Whether an address deletes something, or empties the basket, as it is opened. */
  private deletesOpened(address: string): boolean {
    return deletesWhenOpened(address) || this.basket?.emptied(address) === true;
  }

  /** Whether a write deletes or cancels, by its method, its address, its headers or what it holds. */
  private wouldDelete(url: URL, method: string, headers: Record<string, string>, body: string): boolean {
    return method === "DELETE" || DESTRUCTIVE_PATH.test(`${url.pathname}${url.search}`) || deletesUnderAnotherName(url, headers, body) || setsEndedState(body) || (this.mayChange && (asksToDelete(url, body) || (this.basket?.fills(url.href, body) === true && leavesNone(url, body, HOW_MANY_THERE))));
  }

  /**
   * The website's answer sends a request on to another address (`FilterNotices.followed`), in an agent's functional
   * test: that was its answer. A write that is carried on reaches the website twice, and is in the record twice; and no
   * request is carried on to an address that deletes. A page the browser goes on to is judged as it is asked for
   * (`agent/browser.ts`).
   */
  followed(request: Request, status: number, next: BrowserRequest): boolean {
    if (!this.mayChange) return true;
    const entry = this.answered.get(request);
    if (entry) entry.status = status;
    const method = next.method.toUpperCase();
    const reads = READ_METHODS.has(method);
    if (reads && next.isNavigation) return true;
    const url = new URL(next.url);
    const body = reads ? "" : (request.postDataBuffer()?.toString("latin1") ?? "");
    if (reads ? this.deletesOpened(url.href) : this.wouldDelete(url, method, request.headers(), asksToRead(body) ? besideQuestion(body) : body)) {
      this.noteRefused(url, method, request.resourceType(), "would delete or cancel");
      this.interfere("deletes-or-cancels", this.sentOf(url, method), request.resourceType());
      return false;
    }
    if (reads || entry?.method === undefined) return true;
    const again = { ...(entry as ActionWrite), ...this.sentOf(url, method) };
    delete again.status;
    const { submissions, writes } = this.run.record.created;
    (submissions.find(({ requests }) => requests.includes(entry as ActionWrite))?.requests ?? writes).push(again);
    this.answered.set(request, again);
    return true;
  }

  /** A request that only asks, on its way to the website in an agent's functional test: a made-up account in it is given to the website all the same, and is counted. */
  private read(route: Route, request: Request, url: URL, body: string, sent: { method: string; path?: string }, again = false): Promise<void> {
    const given = this.run.accountsIn(url, body);
    if (given.length > this.run.accountsLeft) return this.pastAccounts(route, url, sent.method, request.resourceType(), sent);
    const read = {};
    for (const one of given) this.admitAccount(one, read);
    this.run.knows(url, body);
    if (again) {
      this.went = true;
      this.answered.set(request, this.run.sentAgain(body, this.press));
    }
    if (given.length > 0) this.answered.set(request, read);
    return route.fallback();
  }

  /** Stops a request that would give the website one account more than a run may use. */
  private pastAccounts(route: Route, url: URL, method: string, type: string, sent: { method: string; path?: string }): Promise<void> {
    this.noteRefused(url, method, type, "a limit on writes was reached");
    this.interfere("write-limit", sent, type, this.stopOf("account-limit", `the run has made ${WRITE_LIMITS.accounts} test accounts`));
    return route.abort("blockedbyclient");
  }

  /** A request's origin and path as the record names them: decoded, nothing of the test data, at most `most` characters. */
  private addressOf(url: URL, most = 200): string {
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      path = ` ${HIDDEN_PATH}`;
    }
    const shown = this.session.vault.scrub(`${url.origin}${path}`);
    return shown.length > most ? `${shown.slice(0, most)}…` : shown;
  }

  /**
   * A page's path on the application, as the run records one: sanitised, decoded, and with nothing of the test data
   * (a made-up address in it, "%40" for its "@" or not, reads as its placeholder). A path that cannot be decoded is
   * not shown (`HIDDEN_PATH`). At most `most` characters of it.
   */
  private pathOf(address: string, most = 200): string | undefined {
    const path = livePath(address, this.origin);
    if (path === undefined) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(new URL(address, this.origin).pathname);
    } catch {
      return HIDDEN_PATH;
    }
    const shown = this.session.vault.scrub(decoded);
    return shown.length > most ? `${shown.slice(0, most)}…` : shown;
  }

  private admitAccount({ by, value }: { by: "address" | "name"; value: string }, read?: { status?: number }): boolean {
    const shown = this.session.vault.scrubOwn(value);
    const account = { address: shown !== value ? shown : by === "name" ? "a user name" : "a made-up address", ...this.where(), ...(read ? { read } : {}) };
    if (!this.run.admitAccount(value, account)) return false;
    this.accounts.push(account);
    return true;
  }

  private admitSubmission(submission: Submission): boolean {
    if (!this.run.admitSubmission(submission)) return false;
    this.submissions.push(submission);
    return true;
  }

  /**
   * Waits for the next slot of the run's pace, for an action of the run: a step, or one the engine takes itself, such
   * as discovery's page loads. Throws when a safeguard has stopped the scenario or the run, before or while waiting.
   */
  async pace(): Promise<void> {
    const stopped = this.halted();
    if (stopped) this.raise(stopped);
    this.run.record.actions += 1;
    await this.run.pacer.take();
    // The run may have been stopped by another scenario while this one waited.
    const meanwhile = this.halted();
    if (meanwhile) this.raise(meanwhile);
  }

  /**
   * Looks at the page for a bot challenge: one ends the run. Also on a page whose scenario a safeguard has stopped,
   * a page the website refused among them: a challenge there ends the run all the same.
   *
   * Wherever it is met, on the first page or on any other, in discovery or in a scenario: a challenge says that the
   * website's bot protection has singled out this visitor, and every later request of the run would come from the
   * visitor it challenged. Going on elsewhere would be going round it. The run is not left with nothing to test for
   * it: discovery loads only the pages the criteria lead to, and a CAPTCHA that only protects a form is not a
   * challenge (`CHALLENGE_SCRIPT`).
   */
  private async lookForChallenge(): Promise<void> {
    if (this.run.stop !== undefined) return;
    // A page that is frozen gives no answer, which is not that it shows none: this fails then, and the page is looked at
    // before the next step. The agent (`moreSecretAreas`) has a limit of its own for each of its steps.
    const look = challengeFound(this.session.page);
    const challenge = await (this.session.moreSecretAreas ? look : inTime(look)).catch((error: unknown) => {
      this.unlooked = true;
      throw error;
    });
    if (challenge) this.end(this.stopOf("bot-challenge", `${challenge.what} on a page the run loaded`, challenge.signal));
  }

  /**
   * Once an action that answered a cookie or region dialog is over: where a request was refused as it was answered
   * (`interfere`), the scenario goes on only if the dialog closed. Then the refused request changed nothing a visitor
   * would see but the dialog's going, which is what was asked of it; still, what the page shows from then on may not be
   * what a visitor sees, so a comparison that does not match is couldn't test (`undecided`). Where the dialog is still
   * shown, the refusal ends the scenario as any other does.
   */
  private async settleAnswer(): Promise<void> {
    const answering = this.inDialog;
    this.inDialog = undefined;
    if (answering === undefined) return;
    const open = await ask(answering.dialog, new Function(`return (${STILL_SHOWN})(arguments[0]);`) as (dialog: Element) => boolean).catch(() => false);
    await answering.dialog.dispose().catch(() => undefined);
    if (answering.held === undefined) return;
    if (open) this.pending ??= answering.held;
    else if (answering.choice) this.answeredSince ??= { at: this.session.assertionResults.length };
    else this.refusedSince ??= { at: this.session.assertionResults.length, outcome: "refused as the run answered a cookie or region dialog" };
  }

  /**
   * Whether an assertion of the scenario is about a dialog: one names cookies, consent, privacy, tracking, a country,
   * region, location, language or currency, or expects text the dialog shows. The dialog is then what is under test,
   * and is not answered as one that only asks for a visitor's preferences.
   */
  private async aboutDialog(dialog: ElementHandle<Element>): Promise<boolean> {
    const assertions = this.session.scenario.assertions;
    const expected = (a: (typeof assertions)[number]) => (a.expected !== undefined && "literal" in a.expected ? String(a.expected.literal) : "");
    if (assertions.some((a) => PREFERENCE_WORDS.test(`${a.description} ${expected(a)}`))) return true;
    const texts = assertions.map((a) => expected(a).replace(/\s+/g, " ").trim().toLowerCase()).filter((t) => t.length >= 3);
    if (texts.length === 0) return false;
    const said = await ask(dialog, (el) => ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").toLowerCase()).catch(() => undefined);
    // Unread, it may be about the dialog: it is not taken as one only for preferences.
    return said === undefined || texts.some((t) => said.includes(t));
  }

  /** The page gave no answer before a step: whether a bot challenge is on it is not known, and is looked for next. */
  unanswered(): void {
    this.unlooked = true;
  }

  /**
   * Before a step: looks for a bot challenge on the page a reading is taken from, and on a page the last action left
   * without being looked at; refuses an action the scope or the write limits do not allow, which ends the scenario;
   * and waits for the action's slot of the pace. Throws when the step must not be taken.
   */
  async before(tool: string, input: unknown): Promise<void> {
    await this.settled();
    // The last action failed before it was over: whether the dialog it answered closed is decided now.
    await this.settleAnswer();
    if (this.unlooked || READINGS.has(tool)) {
      this.unlooked = false;
      await this.lookForChallenge().catch((error: unknown) => {
        // A page that gives no answer does not keep the scenario from ending as one that could not be tested.
        if (!endsWithoutThePage(tool, input) || (input as { outcome?: unknown }).outcome !== "blocked") throw error;
      });
    }
    const stopped = this.halted();
    if (stopped) this.raise(stopped);
    if (!ACTIONS.has(tool)) return;
    const given = (input ?? {}) as { path?: unknown; method?: unknown; body?: unknown; element?: Parameters<typeof locate>[1]; landsOn?: Parameters<typeof locate>[1]; names?: Parameters<typeof locate>[1][]; text?: unknown; key?: unknown; option?: unknown };
    this.tool = tool;
    this.action += 1;
    this.press = {};
    this.actionAt = Date.now();
    this.loading = false;
    this.committed = false;
    this.submitting = false;
    this.leadsToSomebody = undefined;
    if (this.mayChange) {
      await this.readHeading();
      if (tool === "navigate") for (const step of this.toSomebody?.drawn?.splice(0) ?? []) this.toSomebody!.pages.delete(step);
      this.readPageToSomebody();
      this.wasOnOne = this.onPageToSomebody();
    }
    this.went = false;
    this.paid = undefined;
    if (tool === "fill") this.typingCards = undefined;
    this.passed = [];
    this.keptBack = undefined;
    this.own = undefined;
    this.ownAddress = undefined;
    // An action in a dialog that asks only for a visitor's preferences: what its answer sends is judged once it is over.
    if ((tool === "click" || tool === "select" || tool === "press") && given.element) {
      const located = await this.find(given.element).catch(() => undefined);
      const dialog = located === undefined ? undefined : await preferenceDialogAt(located);
      if (dialog !== undefined && (await this.aboutDialog(dialog))) await dialog.dispose().catch(() => undefined);
      else if (dialog !== undefined) {
        // Unread, it is taken as one whose answer changes what the page shows.
        const choice = await ask(dialog, new Function(`return (${CHOICE_DIALOG})(arguments[0]);`) as (dialog: Element) => boolean).catch(() => true);
        this.inDialog = { dialog, choice };
      } else this.inDialog = undefined;
    }
    if (tool === "navigate" && typeof given.path === "string") this.checkAddress(given.path);
    if (tool === "api_request") this.checkRequest(String(given.method), String(given.path), given.body);
    if (tool === "fill" && given.element && typeof given.text === "string") {
      await this.checkTyping(given.element, given.text);
      this.toSomebody?.typed.push(given.text);
      if (this.mayChange) this.typed = [...this.typed, given.text].slice(-200);
    }
    if (tool === "select" && given.element && typeof given.option === "string") await this.checkChoice(given.element, given.option);
    if ((tool === "click" || tool === "upload" || (tool === "press" && given.key === "Enter")) && given.element) await this.checkControls([given.element, ...(given.landsOn ? [given.landsOn] : []), ...(given.names ?? [])], tool === "press");
    if (PAGE_ACTIONS.has(tool)) this.unlooked = true;
    await this.pace();
  }

  /**
   * After a step that ran: counts the answer to a request the run sent itself, ends the scenario where a request was
   * stopped or a write limit met while it ran, and looks at the page for a bot challenge. Returns what the step
   * reports, with a note of what stopped.
   */
  async after(tool: string, output: string): Promise<string> {
    if (tool === "api_request") this.answerOwn(output);
    // Pressed after all: what was held back only until a test card was typed was not left out. Any other payment was.
    if (this.paid !== undefined) this.declined = this.declined.filter((one) => one.again !== this.paid);
    // Only once it was typed: what is typed with a line break after it presses Enter in between.
    if (tool === "fill" && this.typingCards !== undefined) this.testCards.set(this.typingCards.site, new Set([...(this.testCards.get(this.typingCards.site) ?? []), ...this.typingCards.cards]));
    await this.settled();
    await this.settleAnswer();
    if (this.leadsToSomebody !== undefined) {
      const { to, from } = this.leadsToSomebody;
      // The page may answer with another address, or show its form on the page the link is on: then only what is stopped says so.
      const [here, exactly] = this.pagesHere();
      const opened = here === from || exactly === from ? [] : [here === pageOf(from) ? exactly : here];
      this.toSomebody = { pages: new Set([to, from, ...opened]), from: to === from ? undefined : from, typed: [], told: false };
      if (to !== from) this.somebodys.add(to);
    }
    if (this.mayChange && PAGE_ACTIONS.has(tool)) {
      await this.readHeading();
      this.stepDrawn(tool);
    }
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.raise(pending);
    if (this.keptBack) {
      const limit = this.keptBack.detail === SAME_TOO_OFTEN ? `this test has already sent ${SAME_TOO_OFTEN}` : LIMIT_REACHED[this.keptBack.kind];
      throw new ActionRefused(this.went ? `Not all sent: ${limit}. A part of what this action sends went to the website before that, and the rest did not. The test goes on.` : `Not sent: ${limit}. The website was not sent this one, and the test goes on without it.`);
    }
    if (PAGE_ACTIONS.has(tool)) {
      this.unlooked = false;
      await this.lookForChallenge();
    }
    const stopped = this.halted();
    if (stopped) {
      this.end(stopped);
      return `STOPPED by a safeguard: ${stopped.words} (${stopped.detail}). The scenario ends here; a challenge is never solved or bypassed.\n${output}`;
    }
    return output;
  }

  /** Discovery's own page loads: after each, the page is looked at for a challenge. True when the session must stop. */
  async afterPage(): Promise<boolean> {
    await this.settled();
    await this.lookForChallenge();
    return this.halted() !== undefined;
  }

  /**
   * What this session's result records, with the comparisons set aside when a safeguard stopped it or one of the
   * page's own requests was refused (`undecided`).
   */
  result(setAside: AssertionResult[] = []): ScenarioSafeguards {
    // An answer whose dialog was never looked at again (the scenario ended with the action that answered it): what
    // was refused as it was answered ends the scenario, as a refusal does.
    if (this.inDialog?.held) this.end(this.inDialog.held);
    const stop = this.halted();
    return {
      ...(stop ? { stop } : {}),
      ...(this.accounts.length + this.submissions.length + this.writes.length > 0 ? { created: { accounts: [...this.accounts], submissions: [...this.submissions], writes: [...this.writes] } } : {}),
      ...(this.interference.length > 0 ? { interference: [...this.interference] } : {}),
      ...(setAside.length > 0 ? { setAside } : {}),
      ...(this.pageRequests.length > 0 ? { pageRequests: [...this.pageRequests] } : {}),
      ...(this.pageRequestsNotKept > 0 ? { pageRequestsNotKept: this.pageRequestsNotKept } : {}),
      ...(this.refusedSince !== undefined || this.answeredSince !== undefined ? { pageRefused: true as const } : {}),
    };
  }

  /** Remembers the address of an identity made up for this session. */
  issue(address: string): void {
    this.run.issue(address);
  }

  /** Before an action: whether the window has left the page such a link opened, or is on one again. */
  private readPageToSomebody(): void {
    const here = this.pagesHere();
    if (!this.onLinkedPage()) {
      const page = here.find((one) => this.somebodys.has(one));
      this.toSomebody = page === undefined ? undefined : { pages: new Set([page]), typed: [], told: true };
    } else if (this.toSomebody!.from !== undefined && !here.includes(this.toSomebody!.from)) {
      // The link has opened its page: the one it stands on is what it was.
      this.toSomebody!.pages.delete(this.toSomebody!.from);
      this.toSomebody!.from = undefined;
    }
  }

  /** Reads whether the page in the window is there for writing to somebody, by its heading. One that does not answer in time is not known to be. */
  private async readHeading(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lines = await Promise.race([askPage(this.session.page, new Function(PAGE_HEADING) as () => string[]).catch(() => []), new Promise<string[]>((resolve) => (timer = setTimeout(() => resolve([]), HEADING_MS)))]);
    clearTimeout(timer);
    const host = new URL(this.origin).hostname;
    this.headed = lines.some((line) => writesToOne(line, host));
  }

  /**
   * After an action on such a page that pressed no link, closed nothing and signed nobody in: where the window then has
   * another address, the page's own script drew its next step there ("Check it", "Send").
   */
  private stepDrawn(tool: string): void {
    if (!this.wasOnOne || tool === "navigate" || this.onPageToSomebody()) return;
    if (this.passed.some(({ facts }) => (facts.href !== null && !facts.leadsNowhere) || facts.fields.some(({ type }) => type === "password") || CLOSES.test(facts.name))) return;
    const [, step] = this.pagesHere();
    this.toSomebody ??= { pages: new Set(), typed: [...this.typed], told: true };
    this.toSomebody.pages.add(step);
    (this.toSomebody.drawn ??= []).push(step);
  }

  /** Whether whom a message goes to is the test itself, or a mailbox that nobody in particular reads. */
  private isOurs(value: string): boolean {
    const addresses = value.match(ADDRESS) ?? [];
    return this.session.vault.scrubOwn(value) !== value || GENERAL_MAILBOX.test(value.trim().toLowerCase()) || (addresses.length > 0 && addresses.every((one) => this.mayReceive(one)));
  }

  /** Whether the window is on a page that a link which names somebody to write to has opened. */
  private onLinkedPage(): boolean {
    return this.toSomebody !== undefined && this.pagesHere().some((one) => this.toSomebody!.pages.has(one));
  }

  /** Whether the window is on a page that is there for writing to somebody: by the link that led to it, or by its heading. */
  private onPageToSomebody(): boolean {
    return this.headed || this.onLinkedPage();
  }

  /**
   * Whether a write may go out from such a page: one that signs in, one to the basket, and what the page sends by itself,
   * the last two only where nothing that was typed is in it.
   */
  private mayGoFrom(url: URL, body: string, byAction: boolean): boolean {
    // To sign in or up says nothing to anybody, where nothing is said in it.
    if (this.run.holdsPassword(url, body)) return !saysSomething(url, body, this.typed);
    if (carriesTyped(url, body, [...(this.toSomebody?.typed ?? []), ...(this.headed ? this.typed : [])])) return false;
    return !byAction || this.basket?.fills(url.href, body) === true;
  }

  /** The page the window is on, by its address without its query and with it. */
  private pagesHere(): [string, string] {
    const address = this.session.page.url();
    return [pageOf(address), withQuery(address)];
  }

  /** The same, to be told once for each such page: by what it is known. */
  opensToSomebody(): "link" | "heading" | undefined {
    const [, here] = this.pagesHere();
    if (this.onLinkedPage() && !this.toSomebody!.told && !(this.toSomebody!.from !== undefined && this.pagesHere().includes(this.toSomebody!.from))) {
      this.toSomebody!.told = true;
      this.headedTold.add(here);
      return "link";
    }
    if (!this.headed || this.headedTold.has(here) || this.onLinkedPage()) return undefined;
    this.headedTold.add(here);
    return "heading";
  }

  /** Remembers a password that is entered in this session (`Safeguards.accountsIn`). */
  enters(password: string): void {
    this.run.enters(password);
  }

  /** Remembers the addresses in test data the manifest supplies for this session. */
  declare(data: unknown): void {
    this.run.declare(data);
  }

  /**
   * Counts the answer to a request the engine sent itself for this session, such as its first look at the website. Given
   * its address (method, origin and path), a refusal of it counts once in the window, however many sessions send it, as
   * a page's refusal does.
   */
  answeredOwn(status: number, address?: string): void {
    if (isRefusal(status)) this.run.noteRefusal(status, this.where(), address);
  }

  /** Ends a scenario that would need a new account when the run has made all it may, before anything is done. */
  needAccounts(count: number): void {
    if (count > 0 && this.run.scope === "functional" && this.run.accountsLeft <= 0) {
      this.end(this.stopOf("account-limit", `the run has made ${WRITE_LIMITS.accounts} test accounts`));
    }
  }

  // ---- the rules -----------------------------------------------------------------------------------------------

  /** Addresses typed or sent must be ones the run made, or the manifest supplies. */
  private checkAddresses(text: string, what: string): void {
    const foreign = (text.match(ADDRESS) ?? []).filter((address) => !this.run.owns(address));
    if (foreign.length > 0) {
      this.refuse("foreign-address", `${what} holds an e-mail address this run did not make. Only the addresses of the test identities in your test data may be used, so that nothing reaches a real person.`);
    }
  }

  /**
   * Whether a write may hold an address: one the run made or was given, and in an agent's functional test also a general
   * mailbox of the website's own, which only the website itself can have put there (`checkAddresses` has the agent enter none).
   */
  private mayReceive(address: string): boolean {
    return this.run.owns(address) || (this.mayChange && ofTheSite(address, new URL(this.origin).hostname));
  }

  /** A card number may only be one of the published test numbers. */
  private checkCards(text: string, provider: string | undefined, what: string): void {
    const allowed = testCardsFor(provider);
    if (cardNumbersIn(text).some((n) => !allowed.has(n))) {
      this.refuse("card-number", `${what} holds a card number that is not a published test card number${provider ? ` of ${provider}` : ""}. Only those are ever entered.`);
    }
  }

  /** An address the run opens: a read, unless opening it acts (`actsWhenOpened`). */
  private checkAddress(path: string): void {
    if (actsWhenOpened(path)) this.refuse("deletes-or-cancels", "opening this address unsubscribes, or confirms that an account is deleted or closed, and this run cannot tell that it is one the run made itself.");
    if (this.mayChange && this.deletesOpened(new URL(path, this.origin).href)) this.refuse("deletes-or-cancels", "this address says that opening it deletes or removes something, and this run cannot tell that it is something the run made itself.");
    this.checkAddresses(path, "The address");
    this.checkCards(path, undefined, "The address");
  }

  private checkRequest(method: string, path: string, body: unknown): void {
    const upper = method.toUpperCase();
    const text = body === undefined ? "" : JSON.stringify(body);
    let url: URL | undefined;
    try {
      url = new URL(path, this.origin);
    } catch {
      url = undefined;
    }
    const write = !READ_METHODS.has(upper);
    const removes =
      upper === "DELETE" ||
      (url !== undefined && write && (DESTRUCTIVE_PATH.test(`${url.pathname}${url.search}`) || deletesUnderAnotherName(url, {}, text) || setsEndedState(text))) ||
      (url !== undefined && !write && graphqlAddressDeletes(url));
    if (removes) this.refuse("deletes-or-cancels", "this run deletes nothing and cancels nothing, because it cannot tell that what would go is its own.");
    this.checkAddress(path);
    this.checkAddresses(text, "The request body");
    if (cardNumbersIn(text).length > 0) this.refuse("card-number", "card numbers are entered only in a page that shows a payment provider's test mode, never sent directly.");
    const form = url === undefined ? undefined : this.pathOf(url.toString());
    this.own = { method: upper, ...(form === undefined ? {} : { path: form }) };
    this.ownAddress = url === undefined ? undefined : `${upper} ${url.origin}${url.pathname}`;
    if (!write) return;
    if (this.run.scope === "read_only") this.refuse("read-only-write", `this would send ${upper}, which is a write, and this test is read-only.`);
    // The run's settings refuse it (`requestAllowed`): refused here, as the filter refuses what a page sends.
    if (url !== undefined && !requestAllowed(this.session.writes, upper, url.pathname)) this.refuse("request-filter", `${upper} ${form ?? "that address"} is not among the writes this run may send.`);
    if (this.run.scope !== "functional") return;
    const address = this.run.uncountedIn(text);
    if (address !== undefined && !this.admitAccount({ by: "address", value: address })) this.raise(this.stopOf("account-limit", `the run has made ${WRITE_LIMITS.accounts} test accounts`));
    const submission: Submission = { ...this.where(), tool: "api_request", page: this.pathOf(this.session.page.url()), form, requests: [{ ...this.own }] };
    if (!this.admitSubmission(submission)) this.raise(this.stopOf("submission-limit", this.run.writesSent()));
    this.current = { action: this.action, submission };
  }

  /**
   * The answer to a request the run sent itself, from what the tool reports: counted towards the run's end (S6), and
   * a 429, a 403, a bot challenge or a firewall's block ends the scenario as couldn't test (the evidence rule).
   */
  private answerOwn(output: string): void {
    let answer: { status?: number; responseId?: string } = {};
    try {
      answer = JSON.parse(output) as typeof answer;
    } catch {
      answer = {};
    }
    const status = answer.status;
    const headers = typeof answer.responseId === "string" ? this.session.apiResponses.get(answer.responseId)?.headers : undefined;
    if (typeof status !== "number") return;
    if (this.current?.action === this.action && this.current.submission.tool === "api_request") {
      const entry = this.current.submission.requests[0];
      if (entry) entry.status = status;
    }
    const sent = this.own ?? { method: "a request" };
    const what = `the run's own ${this.named(sent)}`;
    const firewall = headers ? firewallBlock(status, headers) : undefined;
    if ((headers && challengeHeader(headers)) || firewall !== undefined) {
      if (this.judged) this.end(this.stopOf("page-refused", `it answered ${what} with ${firewall === undefined ? "a bot challenge" : `a block by ${firewall}`}`));
      return;
    }
    if (!isRefusal(status)) return;
    this.run.noteRefusal(status, this.where(), this.ownAddress);
    if (!this.judged) return;
    if (status === 429) this.end(this.stopOf("page-refused", `it answered ${what} with 429 Too Many Requests`));
    else if (status === 403) this.end(this.stopOf("page-refused", `it answered ${what} with 403 Forbidden`));
  }

  private async checkTyping(element: Parameters<typeof locate>[1], text: string): Promise<void> {
    this.checkAddresses(text, "The text");
    const located = await this.find(element);
    // A CAPTCHA's own field is never answered for the visitor. Other fields of a form that has one may be filled in;
    // sending the form is what is refused (`checkControl`).
    if ((await humanCheckAt(located)).own) this.raise(this.stopOf("human-check", "the step would answer a CAPTCHA", "form-human-check"));
    const field = await ask(located, new Function("el", INSPECT_FIELD) as (el: Element) => { type: string; text: string });
    const payment = PAYMENT_FIELD.test(words(field.text));
    const cards = cardNumbersIn(text);
    if (!payment && cards.length === 0) return;
    const mode = await paymentTestMode(this.session.page, located, { byCard: true });
    if (payment && !mode.shown) this.raise(this.stopOf("real-payment", `card details were to be entered, and ${mode.why}`));
    if (cards.length > 0 && !mode.shown) this.refuse("card-number", "the text holds a card number, and the page shows no payment provider's test mode.");
    this.checkCards(text, mode.provider, "The text");
    if (cards.length === 0 || reads([NOT_THE_CARDS], field.text)) return;
    const site = await this.siteOf(located);
    if (site !== undefined) this.typingCards = { site, cards };
  }

  /** The site an element's own page is from, which in a frame may be another than the window's. None where the browser gives it none. */
  private async siteOf(located: Locator): Promise<string | undefined> {
    const site = await ask(located, () => location.origin).catch(() => "null");
    return site === "null" ? undefined : site;
  }

  /** The test cards typed before on the site an element is on. */
  private async typedBefore(located: Locator): Promise<string[]> {
    if (this.testCards.size === 0) return [];
    return [...(this.testCards.get((await this.siteOf(located)) ?? "") ?? [])];
  }

  /**
   * Choosing an option: one that deletes, cancels or sends to someone else is refused as such a control would be.
   * A choice never only closes a dialog, so "Cancel" among the options is refused too.
   */
  private async checkChoice(element: Parameters<typeof locate>[1], given: string): Promise<void> {
    // The choice as it reads: a character that draws nothing does not keep a word from being matched.
    const option = given.replace(/\p{Cf}/gu, "");
    const named = DESTRUCTIVE.test(option) && !CLEARS_A_FILTER.test(option);
    if (named) this.refuse("deletes-or-cancels", "this choice deletes, removes or cancels something, and this run cannot tell that it is something the run made itself.");
    if (TO_OTHERS.test(option)) this.refuse("sends-to-others", "this choice would send something to another person. This run sends nothing to anyone.");
    if (PAYS.test(option)) {
      const located = await this.find(element);
      const mode = await paymentTestMode(this.session.page, located, { option, typedBefore: await this.typedBefore(located) });
      if (!mode.shown) this.raise(this.stopOf("real-payment", `the choice would pay, and ${mode.why}`), mode.cardFirst && CARD_FIRST);
    }
  }

  /**
   * What an action would set off, read of each of what it is made on: what was named and, where that is another, what the
   * press lands on (`landsOn`): a button in the middle of an item, or the one a component draws around words given to it.
   * Of a file field an agent's test puts a file into, what names it on the page as well (`names`).
   * And of what the browser presses for it: what a label is for, at a click on the label, and the button that sends a
   * form, at Enter in one of its fields.
   */
  private async checkControls(elements: Parameters<typeof locate>[1][], pressed: boolean): Promise<void> {
    let submits = false;
    for (const element of elements) {
      const located = await this.find(element);
      await this.checkControl(located, pressed);
      submits ||= this.submitting;
      const other = await askElement(
        located,
        (el: Element, entered: boolean) => {
          if (!entered) return (el.closest("label") as HTMLLabelElement | null)?.control;
          if (!(el instanceof HTMLInputElement) || !el.form || ["button", "submit", "reset", "image", "file", "color"].includes(el.type)) return null;
          // The first in the page that sends this form, also where it only names the form it belongs to.
          return Array.from((el.getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")).find((one) => one.form === el.form && ["submit", "image"].includes(one.type));
        },
        pressed,
      );
      if (!other) continue;
      await this.checkControl(await this.find(other), false);
      submits ||= this.submitting;
    }
    this.submitting = submits;
  }

  private async checkControl(located: Locator, pressed: boolean): Promise<void> {
    // Only an agent session names an element outside every control by its own words: any other session reads it as before.
    const inspect = `const ownWords = ${this.options.continues === true}, hands = true;${INSPECT_CONTROL}`;
    const facts = await ask(located, new Function("el", "pressed", inspect) as (el: Element, pressed: boolean) => ControlFacts, pressed);
    const posts = facts.submits && facts.method === "post";
    this.submitting = facts.submits;
    // A CAPTCHA is never clicked, and a form that holds one, or asks to prove the visitor is human, is never sent: that
    // would be answering the check for the visitor. What the form would do is left untested, as couldn't test. Sent is
    // taken broadly: a submit button, but also any button of the form, which a page's script may send it with, and
    // Enter in any of its fields.
    const check = await humanCheckAt(located);
    if (check.own) this.raise(this.stopOf("human-check", "the step would act on a CAPTCHA", "form-human-check"));
    if (check.unread) this.raise(this.stopOf("human-check", "whether the form the step would send asks to prove the visitor is human could not be told", "form-human-check"));
    if ((facts.submits || check.sends || pressed) && check.form) this.raise(this.stopOf("human-check", "the step would send a form that asks to prove the visitor is human", "form-human-check"));
    // Deleting, removing, cancelling: this run cannot tell reliably that what would go is something it made itself
    // in this run, so it removes nothing. Closing a dialog and clearing a filter are not removals. ("Cancel" that
    // only closes a dialog is let through; a cancellation it sends all the same is stopped on its way, `send`.)
    // In an agent's functional test it says what the pictures in it are called as well, whatever it shows beside them. What
    // clears a filter by its whole name may have a picture that says a part of that.
    const drawn = this.mayChange ? facts.pictured.filter((one) => !(CLEARS_A_FILTER.test(facts.name) && facts.name.toLowerCase().includes(one.toLowerCase()))) : [];
    const says = [facts.name, ...facts.also, ...drawn];
    // A button says it by its own name and value too ("btnDelete", "submit=Delete"), whatever its label says.
    const adds = this.mayChange ? facts.adds.map((text) => words(ofControl(text))) : [];
    const saysPays = says.some((name) => PAYS.test(name));
    const host = new URL(this.origin).hostname;
    const toOthers = says.some((name) => TO_OTHERS.test(name));
    const namesSomebody = this.mayChange ? says.some((name) => writesToOne(name, host)) : toOthers;
    const named = [...says, ...adds].some((name) => DESTRUCTIVE.test(name) && !CLEARS_A_FILTER.test(name) && !(DISMISS.test(name) && !posts));
    // Where it sends: a form's action is judged as a write is, by its path; a link only opens a page, which is a read
    // unless opening it acts (`actsWhenOpened`).
    const onOrigin = (address: string): URL | undefined => {
      try {
        const url = new URL(address);
        return url.origin === this.origin ? url : undefined;
      } catch {
        return undefined;
      }
    };
    const action = facts.submits && facts.action !== null ? onOrigin(facts.action) : undefined;
    const link = facts.href !== null && !facts.submits ? onOrigin(facts.href) : undefined;
    const addressed = (action !== undefined && DESTRUCTIVE_PATH.test(`${action.pathname}${action.search}`)) || (link !== undefined && (actsWhenOpened(`${link.pathname}${link.search}`) || (this.mayChange && this.deletesOpened(link.href))));
    // A form that stands for DELETE although it is sent with POST: its `_method` field says so.
    const overridden = facts.submits && facts.fields.some((f) => /(^|\s)_method(\s|$)/.test(f.text) && DESTRUCTIVE_METHOD.test(f.value));
    // A link to a place on this page scrolls there, and a script may do what its words say as well: that cannot be told
    // before the press. The place can be seen without one.
    if (this.mayChange && facts.toAPlace && !facts.submits && (named || namesSomebody || saysPays)) {
      const why = "this link leads to a place on this page, and by its words it may also delete, pay or send something to somebody as it is pressed. To see that place, scroll there (scroll_to or scroll).";
      if (named || namesSomebody) this.refuse(named ? "deletes-or-cancels" : "sends-to-others", why, named || toOthers ? undefined : TO_WHOM);
      this.decline({ kind: "real-payment", detail: "the step would press a link to a place on its page that speaks of paying" });
      throw new ActionRefused(`Refused by a safeguard: ${why} Nothing was done.`);
    }
    if (named || addressed || overridden) this.refuse("deletes-or-cancels", "this control deletes, removes or cancels something, and this run cannot tell that it is something the run made itself.");
    // Messages to other people: a control or form that sends to someone else, or a form that holds an address the
    // run did not make.
    // A plain link only opens a page; what that page would send is judged there. One that leads nowhere of its own opens
    // none: in an agent's functional test it is held to the rules as the button it is.
    const plainLink = facts.href !== null && !facts.submits && !(this.mayChange && facts.leadsNowhere);
    if (this.mayChange && plainLink && namesSomebody) {
      const [here, exactly] = this.pagesHere();
      // Under the same address, each query is a page of its own.
      this.leadsToSomebody = pageOf(facts.href!) === here ? { to: withQuery(facts.href!), from: exactly } : { to: pageOf(facts.href!), from: here };
    }
    if ((namesSomebody && !plainLink) || (facts.submits && TO_OTHERS.test(words(facts.formName)))) {
      if (!toOthers && !TO_OTHERS.test(words(facts.formName))) this.refuse("sends-to-others", `by its words this control writes to somebody, and code cannot tell ${WHO}. This run writes to no person.`, TO_WHOM);
      this.refuse("sends-to-others", "this control would send something to another person (an invitation, a share, a message to someone else). This run sends nothing to anyone.");
    }
    const message = facts.fields.some(({ type, text, value }) => value.trim() !== "" && !["hidden", "submit", "button", "image", "reset", "checkbox", "radio", "select"].includes(type) && (type === "textarea" || MESSAGE_FIELD.test(words(text)) || this.toSomebody?.typed.includes(value)));
    // A form to sign in or up with, and no more: one that a message goes along with is there for that.
    const signs = facts.fields.some(({ type }) => type === "password") && !facts.fields.some(({ type, text, value }) => value.trim() !== "" && (type === "textarea" || (type !== "hidden" && MESSAGE_FIELD.test(words(text)))));
    const toBasket = facts.submits && facts.action !== null && this.basket?.fills(facts.action, "") === true;
    // To sign in, to open a page, to close what is open and to put a thing into the basket write to nobody.
    // A page may send a file as soon as its field holds it: such a field is read as what sends its form.
    const sends = facts.submits || this.tool === "upload";
    if (this.mayChange && !plainLink && !(toBasket && !message) && !signs && (sends || !says.every((name) => name === "" || CLOSES.test(name)))) {
      const headed = await ask(located, new Function("el", "submits", HEADED) as (el: Element, submits: boolean) => string[], sends);
      if (headed.some((line) => writesToOne(line, host))) this.refuse("sends-to-others", `by its heading or its name this form is there for writing to somebody, and code cannot tell ${WHO}. This run writes to no person.`, TO_WHOM);
    }
    if (facts.submits) {
      const forOthers = facts.fields.some((f) => OTHERS_ADDRESS.test(words(f.text)) && (f.type === "email" || ADDRESS_FIELD.test(words(f.text))));
      const strange = facts.fields.filter((f) => (f.value.match(ADDRESS) ?? []).some((address) => !this.mayReceive(address)));
      // In an agent's functional test the address of whoever sells a thing may go along with it, where nobody is written to.
      const beside = ({ type, text }: ControlFacts["fields"][number]): boolean => this.mayChange && type === "hidden" && !RECIPIENT.test(words(text)) && !ONLY_AN_ADDRESS.test(words(text).trim()) && !facts.fields.some((f) => f.type === "textarea" || (f.type !== "hidden" && MESSAGE_FIELD.test(words(f.text))));
      const foreign = strange.some((f) => !beside(f));
      if ((forOthers && !this.mayChange) || foreign) this.refuse("sends-to-others", "this form would send to an address the run did not make. This run sends nothing to anyone.", this.mayChange ? INTERFERENCE["foreign-address"] : undefined);
      if (this.mayChange && goesToSomebody(facts.fields, (value) => this.isOurs(value))) {
        if (facts.fields.some(({ text }) => SOMEBODYS.test(words(text)))) this.refuse("sends-to-others", "this form would send to somebody else. This run sends nothing to anyone.");
        this.refuse("sends-to-others", `by its fields this form says to whom it goes, and code cannot tell ${WHO}. This run writes to no person.`, TO_WHOM);
      }
      if (this.onPageToSomebody() && (message || (posts && !toBasket)) && !signs) {
        this.refuse("sends-to-others", `by its heading or the link that led to it this page is there for writing to somebody, and code cannot tell ${WHO}. Nothing is sent from it but to sign in or to fill the basket.`, TO_WHOM);
      }
    }
    // Read-only: a form sent with POST is a write. A form sent with GET (a search, a filter, a sort) is a read.
    // In a dialog that asks only for a visitor's preferences, the step is refused and nothing is done, and the
    // scenario goes on: the answer to the dialog is not what is under test, and it may be closed instead.
    if (this.run.scope === "read_only" && posts && this.inDialog !== undefined) {
      await this.settleAnswer();
      throw new Error("Refused by a safeguard: this would send the dialog's answer with POST, which is a write, and this test is read-only. Nothing was done. Close the dialog instead, or choose an answer that sends nothing.");
    }
    if (this.run.scope === "read_only" && posts) {
      this.refuse("read-only-write", "this would submit a form with POST, which is a write, and this test is read-only. A form sent with GET, such as a search, may be used.");
    }
    // Payment: only where the page runs a payment provider's test mode, or with a typed test card.
    const pays = (saysPays && !plainLink) || (facts.submits && facts.fields.some((f) => PAYMENT_FIELD.test(words(f.text))));
    if (pays) {
      const mode = await paymentTestMode(this.session.page, located, { says: [facts.name, ...facts.also, ...facts.pictured, ...facts.adds], typedBefore: await this.typedBefore(located) });
      const press = this.pressHere(facts.name);
      if (!mode.shown) this.raise(this.stopOf("real-payment", `the step would pay, and ${mode.why}`), mode.cardFirst && CARD_FIRST, mode.cardFirst === "type" ? press : undefined);
      if (!(await ask(located, new Function("el", `${OFFERED} return offered;`) as (el: Element) => boolean).catch(() => true))) this.paid = press;
    }
    if (this.run.scope === "functional" && posts && this.run.submissionsLeft <= 0) {
      this.raise(this.stopOf("submission-limit", this.run.writesSent()));
    }
    this.passed.push({ element: located as unknown as ElementHandle<Element>, facts });
  }
}
