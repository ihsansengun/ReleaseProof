import type { Page, Request, Response, Route } from "playwright";
import { livePath, type LiveAttempt } from "../live.ts";
import type { Manifest } from "../schema.ts";
import { locate, type Session } from "./tools.ts";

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
 * The public page that explains these runs to a website's operator and gives a contact.
 *
 * AWAITING THE OWNER'S CHOICE: the page and its address are not decided yet. This placeholder is on a reserved name
 * (.invalid) that never resolves, so that nothing refers to an address nobody chose.
 */
export const OPERATOR_PAGE_URL = "https://releaseproof.invalid/website-operators";

/** What is added to the browser's own user-agent, after a space: `ReleaseProof/<version> (+<operator page>)`. */
export const USER_AGENT_SUFFIX = `${USER_AGENT_TOKEN}/${ENGINE_VERSION} (+${OPERATOR_PAGE_URL})`;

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
 * Only answers to the page itself (the main frame's documents) and to requests of the application's own origin that
 * the run's actions set off count.
 */
export const REFUSALS = { count: 5, withinMs: 10_000 } as const;

/** What a functional run may make, in the whole run: test accounts made through sign-up, and form submissions. */
export const WRITE_LIMITS = { accounts: 3, submissions: 20 } as const;

// ---- scope ---------------------------------------------------------------------------------------------------

/**
 * What a run may do on the website. "read_only": pages are opened and read; nothing is submitted. "functional": the
 * run may also make test accounts, sign in with them, submit forms and pay with a provider's test card, within
 * `WRITE_LIMITS` and the rules below.
 *
 * Where the line is drawn in read_only: a form sent with GET (a search box, a filter, a sort) is a read, and
 * may be used. A form sent with POST is a write, and is not: the control that would send it is not clicked, and
 * Enter is not pressed in one of its fields. The request filter refuses every other write anyway (writes "none").
 */
export type Scope = "read_only" | "functional";

/**
 * The scope a manifest states, or the one its older settings mean: a test environment (writes "all" and test
 * accounts through sign-up, the switch the dashboard set before scopes existed) is "functional", and a run that may
 * write nothing is "read_only". Undefined for anything else, such as an operator's own installation run from its own
 * repository: such a run keeps exactly the behaviour it had, with no pace and no limits.
 */
export function scopeOf(manifest: Pick<Manifest, "scope" | "writes" | "testAccounts">): Scope | undefined {
  if (manifest.scope !== undefined) return manifest.scope;
  if (manifest.writes === "all" && manifest.testAccounts === "sign-up") return "functional";
  if (manifest.writes === "none") return "read_only";
  return undefined;
}

// ---- what a stop says ------------------------------------------------------------------------------------------

/**
 * Why a safeguard stopped a scenario, or the run, in fixed words. Every one of them is "couldn't test": the verdict
 * is "blocked", never "failed" or "passed", and it says nothing about whether the requirement is met.
 */
export const STOP_WORDS = {
  "website-refused": "the website refused automated access",
  "bot-challenge": "the website refused automated access",
  "real-payment": "a real payment would be needed",
  "account-limit": "the run reached its limit of test accounts",
  "submission-limit": "the run reached its limit of form submissions",
} as const;
export type StopKind = keyof typeof STOP_WORDS;

/** What a run's report says when a safeguard ended the whole run. */
export const stoppedRun = (stop: SafeguardStop): string => `Couldn't test: ${stop.words} (${stop.detail}).`;

/** Stops that end the whole run, not one scenario: the website has said no to every scenario at once. */
const RUN_STOPS: ReadonlySet<StopKind> = new Set(["website-refused", "bot-challenge"]);

export type SafeguardStop = {
  kind: StopKind;
  /** `STOP_WORDS[kind]`. */
  words: string;
  /** What the engine saw, in its own words: never text of the website or anything typed. */
  detail: string;
  /** Whether the whole run ended, or only the scenario. */
  run: boolean;
  scenario?: string;
  attempt?: LiveAttempt;
  step?: number;
};

/** A test account the run made: its synthetic address, and the step whose request carried it first. */
export type CreatedAccount = { address: string; scenario: string; attempt: LiveAttempt; step: number };

/**
 * One form submission: one action of the run that sent at least one write to the application, or one write the run
 * sent itself. Where it was sent from and to, as page paths (path only, never a query or another origin), and every
 * write it sent with its answer. Never a body, a password or a session token.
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
  requests: { method: string; path?: string; status?: number; refused?: true }[];
};

/** What a run's report says about its safeguards. */
export type RunSafeguards = {
  scope: Scope;
  userAgent: string;
  limits: { pacing: typeof PACING; refusals: typeof REFUSALS; writes: typeof WRITE_LIMITS };
  /** Actions taken at the pace, in the whole run. */
  actions: number;
  /** Refusals counted (S6), in the whole run. */
  refusals: number;
  /** The stop that ended the whole run, if one did. */
  stop?: SafeguardStop;
  /** What the run created on the website. */
  created: { accounts: CreatedAccount[]; submissions: Submission[] };
};

/** What one scenario's result says about its safeguards. */
export type ScenarioSafeguards = {
  stop?: SafeguardStop;
  created?: { accounts: CreatedAccount[]; submissions: Submission[] };
};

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
/** Words with which a page says its payments are not real. */
const TEST_MODE_WORDS: readonly RegExp[] = [
  /\b(test|testing|sandbox|demo)\s+mode\b/i,
  /\b(test|sandbox)\s+environment\b/i,
  /\btest\s+(card|cards|card\s+numbers?|payments?)\b/i,
  /\bsimulated\b[^.\n]{0,40}\bpayments?\b/i,
  /\bpayments?\b[^.\n]{0,40}\bsimulated\b/i,
];

/** Whether the page shows a payment provider's test mode, and whose. */
export async function paymentTestMode(page: Page): Promise<{ shown: boolean; provider?: string; why: string }> {
  const { html, text } = await page
    .evaluate("({ html: document.documentElement ? document.documentElement.outerHTML.slice(0, 3000000) : '', text: document.body ? document.body.innerText.slice(0, 300000) : '' })")
    .then((value) => value as { html: string; text: string })
    .catch(() => ({ html: "", text: "" }));
  if (PROVIDER_LIVE.test(html)) return { shown: false, why: "the page carries a payment provider's live key" };
  for (const [marker, provider] of PROVIDER_TEST_MODE) {
    if (marker.test(html)) return { shown: true, provider, why: `the page runs ${provider} in its test mode` };
  }
  if (TEST_MODE_WORDS.some((words) => words.test(text))) return { shown: true, why: "the page says its payments are in a test mode or simulated" };
  if (cardNumbersIn(text).some((n) => ANY_TEST_CARD.has(n))) return { shown: true, why: "the page shows a published test card number" };
  return { shown: false, why: "the page shows no payment provider's test mode" };
}

/** The published test card numbers a page in test mode accepts: its provider's, or any provider's. */
function testCardsFor(provider: string | undefined): ReadonlySet<string> {
  const own = provider === undefined ? undefined : TEST_CARDS[provider];
  return own ? new Set(own) : ANY_TEST_CARD;
}

// ---- bot challenges (S6) ---------------------------------------------------------------------------------------

/**
 * Finds a bot challenge on the page: a challenge provider's frame or widget, a challenge page's own markers, or a
 * short page that asks the visitor to prove they are human. Only general markers of common providers and general
 * words: nothing that belongs to one website. Returns what was found, in the engine's words, or "".
 */
const CHALLENGE_SCRIPT = `(() => {
  const shown = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 20 || box.height < 20) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || "1") > 0.05;
  };
  const vendors = [
    [/^https?:\\/\\/(www\\.)?(google\\.com|recaptcha\\.net)\\/recaptcha\\//i, "a reCAPTCHA challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*hcaptcha\\.com\\//i, "an hCaptcha challenge"],
    [/^https?:\\/\\/challenges\\.cloudflare\\.com\\//i, "a Cloudflare challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*(arkoselabs\\.com|funcaptcha\\.com)\\//i, "an Arkose Labs challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*captcha-delivery\\.com\\//i, "a DataDome challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*geetest\\.com\\//i, "a GeeTest challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*(friendlycaptcha\\.com|frcapi\\.com)\\//i, "a Friendly Captcha challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*captcha\\.awswaf\\.com\\//i, "an AWS WAF challenge"],
    [/^https?:\\/\\/([a-z0-9-]+\\.)*mtcaptcha\\.com\\//i, "an MTCaptcha challenge"],
    [/\\/_Incapsula_Resource\\b/i, "an Imperva challenge"],
    [/\\/_sec\\/cp_challenge\\//i, "an Akamai challenge"],
  ];
  for (const frame of Array.from(document.querySelectorAll("iframe, frame"))) {
    let src = frame.getAttribute("src") || frame.getAttribute("data-src") || "";
    try { src = new URL(src, document.baseURI).href; } catch (e) {}
    if (/[?&#]size=invisible\\b/i.test(src)) continue;
    for (const [pattern, what] of vendors) if (pattern.test(src) && shown(frame)) return what;
  }
  const widgets = document.querySelectorAll(".g-recaptcha[data-sitekey], .h-captcha[data-sitekey], .cf-turnstile[data-sitekey], .frc-captcha[data-sitekey]");
  for (const widget of Array.from(widgets)) {
    const size = (widget.getAttribute("data-size") || "").toLowerCase();
    const appearance = (widget.getAttribute("data-appearance") || "").toLowerCase();
    if (size === "invisible" || appearance === "interaction-only" || appearance === "execute") continue;
    const style = getComputedStyle(widget);
    if (widget.getClientRects().length === 0 || style.visibility === "hidden") continue;
    return "a CAPTCHA widget";
  }
  const ids = ["challenge-form", "challenge-running", "challenge-stage", "cf-challenge-running", "challenge-error-text", "px-captcha", "sec-if-cpt-container", "sec-cpt-if"];
  for (const id of ids) if (document.getElementById(id)) return "a challenge page";
  if (window._cf_chl_opt || window.gokuProps) return "a challenge page";
  const title = (document.title || "").replace(/\\s+/g, " ").trim();
  if (/^(just a moment|attention required|human verification|security check(point)?|verify(ing)? you are (a )?human|are you a (robot|human))\\b/i.test(title)) return "a challenge page";
  const text = document.body ? (document.body.innerText || "") : "";
  if (text.length > 3000) return "";
  const asks = [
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
  ];
  for (const pattern of asks) if (pattern.test(text)) return "a page that asks to prove the visitor is human";
  return "";
})()`;

/** Whether the page shows a bot challenge, and what kind. */
export async function challengeOn(page: Page): Promise<string | undefined> {
  const found = await page.evaluate(CHALLENGE_SCRIPT).catch(() => "");
  return typeof found === "string" && found !== "" ? found : undefined;
}

/** Answer headers with which common providers mark a page load they answered with a challenge. */
function challengeHeader(headers: Record<string, string>): boolean {
  return headers["cf-mitigated"] === "challenge" || headers["x-vercel-mitigated"] === "challenge";
}

// ---- what an action would do ---------------------------------------------------------------------------------

/**
 * What the element an action names is, and what clicking it, or pressing Enter in it, would send. Run in the page.
 * `pressed`: Enter is pressed, so a text field submits its form as a user's Enter does.
 */
const INSPECT_CONTROL = `
  const squash = (value) => String(value || "").replace(/\\s+/g, " ").trim().slice(0, 300);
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
  const control = el.closest('button, input[type="submit"], input[type="image"], input[type="button"], input[type="reset"], a[href], [role="button"], [role="link"], [role="menuitem"]') || el;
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
  const anchor = control.closest ? control.closest("a[href]") : null;
  const fields = [];
  if (form) {
    const all = Array.from(form.querySelectorAll("input, select, textarea"));
    if (form.id) all.push(...Array.from(document.querySelectorAll('[form="' + CSS.escape(form.id) + '"]')).filter((node) => node.matches("input, select, textarea")));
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
  return {
    name: squash(attr(control, "aria-label") || control.innerText || control.value || attr(control, "title") || attr(control, "alt")),
    href: anchor ? anchor.href : null,
    submits,
    method,
    action,
    fields,
    formName: form ? squash([attr(form, "aria-label"), attr(form, "name"), attr(form, "id"), attr(form, "class"), attr(form, "action")].join(" ")) : "",
  };
`;
type ControlFacts = {
  name: string;
  href: string | null;
  submits: boolean;
  method: "get" | "post" | "dialog" | null;
  action: string | null;
  fields: { type: string; text: string; value: string }[];
  formName: string;
};

/** What a field is, for the rules on what may be typed into it. Run in the page. */
const INSPECT_FIELD = `
  const attr = (name) => el.getAttribute(name) || "";
  const labels = el.labels ? Array.from(el.labels).map((label) => label.innerText).join(" ") : "";
  return {
    type: (attr("type") || el.tagName).toLowerCase(),
    text: [attr("name"), attr("id"), attr("autocomplete"), attr("placeholder"), attr("aria-label"), labels].join(" ").replace(/\\s+/g, " ").trim().slice(0, 300),
  };
`;

/** Splits words a field's name runs together: "friend_email" and "friendEmail" read as "friend email". */
const words = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.[\]]+/g, " ");

/** Words of a control that deletes, removes or cancels something. */
const DESTRUCTIVE = /\b(delete|remove|destroy|erase|discard|purge|deactivate|terminate|revoke|unsubscribe|cancel|unlink|disconnect|close\s+(my\s+|your\s+|the\s+)?account)\b/i;
/** A control that only closes what is open, or clears a filter: no write. Allowed when it submits no form with POST. */
const DISMISS = /^\s*(cancel|close|dismiss|no|no,?\s+thanks|not\s+now|back|go\s+back|never\s*mind|keep(\s+it)?)\s*$/i;
const CLEARS_A_FILTER = /\b(remove|clear|reset)\b.{0,25}\b(filters?|search|selection|sort|sorting)\b/i;
/** The same, in an address: a path segment or query part that names the deletion. */
const DESTRUCTIVE_PATH = /(^|[/_.\-?&=])(delete|remove|destroy|erase|purge|deactivate|terminate|revoke|unsubscribe|cancel|cancellation|unlink|disconnect|close-account)(?=$|[/_.\-?&=#])/i;
/** A control that sends something to someone else. */
const TO_OTHERS = /\b(invite|invitations?|refer(\s+a)?\s+friends?|tell\s+a\s+friend|share\s+(by|via|with|through)\b|send\s+(to\s+(a\s+)?friend|invitations?|invites?)|e-?mail\s+(this|to\s+a\s+friend)|(contact|message|e-?mail|write\s+to)\s+(the\s+)?(seller|vendor|host|owner|landlord|agent|author|member|user|advertiser|poster|recruiter|employer|candidate)s?)\b/i;
/** A field for someone else's address. */
const OTHERS_ADDRESS = /\b(friends?|recipients?|invitees?|colleagues?|referr?als?|share\s+with|send\s+to|to\s+e-?mail|their\s+e-?mail|guests?)\b/i;
const ADDRESS_FIELD = /\be-?mail\b/i;
/** A control that pays. */
const PAYS = /^\s*(pay(\s+now)?|pay\s+\S+|place\s+(your\s+|my\s+)?order|complete\s+(your\s+|my\s+)?(order|purchase|payment)|confirm\s+(and|&)\s+pay|confirm\s+(order|payment|purchase)|submit\s+(order|payment)|make\s+(a\s+)?payment|buy\s+now|purchase)\b/i;
/** A field for card details. */
const PAYMENT_FIELD = /\bcc[-\s]?(number|csc|exp|exp[-\s]month|exp[-\s]year)\b|\bcard\s*(number|no|num)\b|\bcardnumber\b|\b(credit|debit)\s*card\b|\b(cvc|cvv|cvv2|cvn)\b|\bcard\s*(security|verification)\b|\bcard\s*expir/i;
/** An e-mail address in text. */
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** The engine declined an action by one of these rules. Nothing was done. */
export class SafeguardRefusal extends Error {}
/** A safeguard ended the scenario, or the run. */
export class SafeguardStopped extends Error {}

const refuse = (why: string): never => {
  throw new SafeguardRefusal(`Refused by a safeguard: ${why} Nothing was done.`);
};

/** Actions the pace counts: what the run does to the website. */
const ACTIONS: ReadonlySet<string> = new Set(["navigate", "click", "fill", "select", "press", "upload", "api_request"]);
/** Actions after which a page may have loaded, and is checked for a bot challenge. */
const PAGE_ACTIONS: ReadonlySet<string> = new Set(["navigate", "click", "fill", "select", "press", "upload"]);

const isRefusal = (status: number) => status === 403 || status === 429 || (status >= 500 && status <= 599);

// ---- the run's safeguards ------------------------------------------------------------------------------------

/** The safeguards of one run: one pace, one count of refusals and one record of what it made, for all its scenarios. */
export class Safeguards {
  readonly scope: Scope;
  readonly pacer: Pacer;
  readonly record: RunSafeguards;
  private readonly now: () => number;
  private refusedAt: number[] = [];
  /** Addresses of identities the run made up. Lower case. */
  private readonly issued = new Set<string>();
  /** Addresses the manifest declares, of accounts or fixtures it supplies. Lower case. */
  private readonly declared = new Set<string>();

  constructor(scope: Scope, manifest?: Pick<Manifest, "accounts">, options: { pacer?: Pacer; now?: () => number } = {}) {
    this.scope = scope;
    this.now = options.now ?? Date.now;
    this.pacer = options.pacer ?? new Pacer();
    this.record = {
      scope,
      userAgent: USER_AGENT_SUFFIX,
      limits: { pacing: PACING, refusals: REFUSALS, writes: WRITE_LIMITS },
      actions: 0,
      refusals: 0,
      created: { accounts: [], submissions: [] },
    };
    for (const account of Object.values(manifest?.accounts ?? {})) this.declare(account.username);
  }

  /** The safeguards for a run of this manifest, or none where it states no scope and means none (`scopeOf`). */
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

  /** Notes a refusal of the website; five within ten seconds end the run. */
  noteRefusal(status: number, where: { scenario?: string; attempt?: LiveAttempt; step?: number }): void {
    const now = this.now();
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
    if (text === "") return undefined;
    const lower = text.toLowerCase();
    const counted = new Set(this.record.created.accounts.map((a) => a.address));
    for (const address of this.issued) {
      if (counted.has(address)) continue;
      if (lower.includes(address) || lower.includes(encodeURIComponent(address))) return address;
    }
    return undefined;
  }

  /** Counts an account the run makes. False when the run has made as many as it may. */
  admitAccount(account: CreatedAccount): boolean {
    if (this.record.created.accounts.length >= WRITE_LIMITS.accounts) return false;
    this.record.created.accounts.push(account);
    return true;
  }

  /** Counts a submission. False when the run has made as many as it may. */
  admitSubmission(submission: Submission): boolean {
    if (this.record.created.submissions.length >= WRITE_LIMITS.submissions) return false;
    this.record.created.submissions.push(submission);
    return true;
  }

  get accountsLeft(): number {
    return WRITE_LIMITS.accounts - this.record.created.accounts.length;
  }

  get submissionsLeft(): number {
    return WRITE_LIMITS.submissions - this.record.created.submissions.length;
  }
}

// ---- one scenario's safeguards -------------------------------------------------------------------------------

/** Holds one browser session to its run's safeguards. */
export class SessionGuard {
  /** This session's stop, its own or the run's. */
  stop?: SafeguardStop;
  private readonly origin: string;
  private action = 0;
  /** The submission the current action is making, if it has sent a write. */
  private current?: { action: number; submission: Submission };
  /** A stop met while an action ran, in a place that cannot throw (the request filter). Raised when the action ends. */
  private pending?: SafeguardStop;
  /** Writes refused while the current action ran. */
  private refusedWrites: string[] = [];
  /** Requests that started while an action of the run was being carried out. */
  private readonly acted = new WeakSet<Request>();
  private readonly answered = new WeakMap<Request, Submission["requests"][number]>();
  private readonly accounts: CreatedAccount[] = [];
  private readonly submissions: Submission[] = [];

  constructor(
    readonly run: Safeguards,
    private readonly session: Session,
    readonly attempt: LiveAttempt,
  ) {
    this.origin = new URL(session.baseUrl).origin;
  }

  private where(): { scenario: string; attempt: LiveAttempt; step: number } {
    return { scenario: this.session.scenario.id, attempt: this.attempt, step: this.session.steps.length + 1 };
  }

  private stopOf(kind: StopKind, detail: string): SafeguardStop {
    return { kind, words: STOP_WORDS[kind], detail, run: RUN_STOPS.has(kind), ...this.where() };
  }

  /**
   * This session's stop, taking over the run's when the run has stopped, and a limit met while a step ran that
   * failed before it could end the scenario (`pending`).
   */
  halted(): SafeguardStop | undefined {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.end(pending);
    if (this.stop === undefined && this.run.stop !== undefined) this.stop = this.run.stop;
    return this.stop;
  }

  /** Ends the scenario as "couldn't test", and the run as well for a stop that ends the run. */
  private end(stop: SafeguardStop): SafeguardStop {
    if (stop.run) this.run.stopRun(stop);
    this.stop ??= stop.run ? (this.run.stop ?? stop) : stop;
    const kept = this.stop;
    this.session.outcome = { kind: "blocked", reason: `Couldn't test: ${kept.words} (${kept.detail}). This says nothing about whether the requirement is met.` };
    return kept;
  }

  private raise(stop: SafeguardStop): never {
    const kept = this.end(stop);
    throw new SafeguardStopped(`Stopped by a safeguard: ${kept.words} (${kept.detail}). The scenario ends here.`);
  }

  /** Watches what the browser is answered, and in a functional run what it sends. Call once, after the request filter is in place. */
  async watch(): Promise<void> {
    const { context } = this.session;
    context.on("request", (request) => {
      if (this.session.acting !== undefined) this.acted.add(request);
    });
    context.on("response", (response) => this.answer(response));
    // Registered after the request filter, so it sees each request first and hands it on (`route.fallback`).
    if (this.run.scope === "functional") await context.route("**/*", (route, request) => this.send(route, request));
  }

  /** Counts a refusal or a challenge in an answer (S6). */
  private answer(response: Response): void {
    let request: Request;
    let url: URL;
    try {
      request = response.request();
      url = new URL(response.url());
    } catch {
      return;
    }
    const entry = this.answered.get(request);
    if (entry) entry.status = response.status();
    let page = false;
    try {
      page = request.isNavigationRequest() && request.frame() === this.session.page.mainFrame();
    } catch {
      // A request with no frame (a service worker's) is not the page's.
    }
    if (page && challengeHeader(response.headers())) {
      this.end(this.stopOf("bot-challenge", "the website answered a page load with a bot challenge"));
      return;
    }
    if (!isRefusal(response.status())) return;
    // The page itself, or the application answering what the run's own action set off. A script, an analytics call
    // or an image of another origin, or one the page fetched by itself, does not count.
    const own = url.origin === this.origin && ["xhr", "fetch"].includes(request.resourceType()) && (this.acted.has(request) || this.session.acting !== undefined);
    if (page || own) this.run.noteRefusal(response.status(), this.where());
  }

  /** A functional run's writes to the application: counted, limited and recorded, then handed on to the request filter. */
  private async send(route: Route, request: Request): Promise<void> {
    const method = request.method();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.fallback();
    }
    if (method === "GET" || method === "HEAD" || method === "OPTIONS" || url.origin !== this.origin) return route.fallback();
    const path = livePath(url.toString(), this.origin);
    // Deleting and cancelling: this run cannot tell that what is deleted is its own, so nothing is.
    if (method === "DELETE" || DESTRUCTIVE_PATH.test(`${url.pathname}${url.search}`)) {
      this.refusedWrites.push(`${method} ${path ?? "/"}`);
      return route.abort("blockedbyclient");
    }
    const acting = this.session.acting !== undefined || this.acted.has(request);
    const body = request.postDataBuffer()?.toString("latin1") ?? "";
    const address = this.run.uncountedIn(body);
    if (address !== undefined && !this.admitAccount(address)) {
      this.pending ??= this.stopOf("account-limit", `the run has made ${WRITE_LIMITS.accounts} test accounts`);
      return route.abort("blockedbyclient");
    }
    if (acting) {
      if (this.current?.action !== this.action) {
        const submission: Submission = { ...this.where(), tool: this.session.acting ?? "action", page: livePath(this.session.page.url(), this.origin), form: path, requests: [] };
        if (!this.admitSubmission(submission)) {
          this.pending ??= this.stopOf("submission-limit", `the run has made ${WRITE_LIMITS.submissions} form submissions`);
          return route.abort("blockedbyclient");
        }
        this.current = { action: this.action, submission };
      }
      const entry = { method, ...(path === undefined ? {} : { path }) };
      this.current.submission.requests.push(entry);
      this.answered.set(request, entry);
    }
    return route.fallback();
  }

  private admitAccount(address: string): boolean {
    const account = { address, ...this.where() };
    if (!this.run.admitAccount(account)) return false;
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
   * Before a step: refuses an action the scope or the write limits do not allow, ends the scenario where a
   * safeguard says so, and waits for the action's slot of the pace. Throws when the step must not be taken.
   */
  async before(tool: string, input: unknown): Promise<void> {
    const stopped = this.halted();
    if (stopped) this.raise(stopped);
    if (!ACTIONS.has(tool)) return;
    const given = (input ?? {}) as { path?: unknown; method?: unknown; body?: unknown; element?: Parameters<typeof locate>[1]; text?: unknown; key?: unknown };
    this.action += 1;
    this.refusedWrites = [];
    if (tool === "navigate" && typeof given.path === "string") this.checkAddress(given.path);
    if (tool === "api_request") this.checkRequest(String(given.method), String(given.path), given.body);
    if (tool === "fill" && given.element && typeof given.text === "string") await this.checkTyping(given.element, given.text);
    if ((tool === "click" || (tool === "press" && given.key === "Enter")) && given.element) await this.checkControl(given.element, tool === "press");
    await this.pace();
  }

  /**
   * After a step that ran: counts the answer to a request the run sent itself, ends the scenario where a write
   * limit was met while it ran, and looks at the page for a bot challenge. Returns what the step reports, with a
   * note of what was refused or stopped.
   */
  async after(tool: string, output: string): Promise<string> {
    if (tool === "api_request") this.answerOwn(output);
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.raise(pending);
    if (PAGE_ACTIONS.has(tool) && this.halted() === undefined) {
      const challenge = await challengeOn(this.session.page);
      if (challenge) this.end(this.stopOf("bot-challenge", `${challenge} on a page the run loaded`));
    }
    const stopped = this.halted();
    if (stopped) {
      this.end(stopped);
      return `STOPPED by a safeguard: ${stopped.words} (${stopped.detail}). The scenario ends here; a challenge is never solved or bypassed.\n${output}`;
    }
    const refused = this.refusedWrites;
    this.refusedWrites = [];
    return refused.length === 0
      ? output
      : `NOTE: a safeguard refused ${refused.join(", ")}: this run deletes and cancels nothing, because it cannot tell that what would be removed is its own.\n${output}`;
  }

  /** Discovery's own page loads: after each, the page is looked at for a challenge. True when the session must stop. */
  async afterPage(): Promise<boolean> {
    if (this.halted() === undefined) {
      const challenge = await challengeOn(this.session.page);
      if (challenge) this.end(this.stopOf("bot-challenge", `${challenge} on a page the run loaded`));
    }
    return this.halted() !== undefined;
  }

  /** What this session's result records. */
  result(): ScenarioSafeguards {
    return {
      ...(this.halted() ? { stop: this.halted() } : {}),
      ...(this.accounts.length + this.submissions.length > 0 ? { created: { accounts: [...this.accounts], submissions: [...this.submissions] } } : {}),
    };
  }

  /** Remembers the address of an identity made up for this session. */
  issue(address: string): void {
    this.run.issue(address);
  }

  /** Remembers the addresses in test data the manifest supplies for this session. */
  declare(data: unknown): void {
    this.run.declare(data);
  }

  /** Counts the answer to a request the engine sent itself for this session, such as its first look at the website. */
  answeredOwn(status: number): void {
    if (isRefusal(status)) this.run.noteRefusal(status, this.where());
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
      refuse(`${what} holds an e-mail address this run did not make. Only the addresses of the test identities in your test data may be used, so that nothing reaches a real person.`);
    }
  }

  /** A card number may only be one of the published test numbers. */
  private checkCards(text: string, provider: string | undefined, what: string): void {
    const allowed = testCardsFor(provider);
    if (cardNumbersIn(text).some((n) => !allowed.has(n))) {
      refuse(`${what} holds a card number that is not a published test card number${provider ? ` of ${provider}` : ""}. Only those are ever entered.`);
    }
  }

  private checkAddress(path: string): void {
    if (DESTRUCTIVE_PATH.test(path)) refuse("the address names a deletion or cancellation, and this run cannot tell that what would be removed is its own.");
    this.checkAddresses(path, "The address");
    this.checkCards(path, undefined, "The address");
  }

  private checkRequest(method: string, path: string, body: unknown): void {
    if (method === "DELETE") refuse("this run deletes nothing, because it cannot tell that what would be deleted is its own.");
    this.checkAddress(path);
    const text = body === undefined ? "" : JSON.stringify(body);
    this.checkAddresses(text, "The request body");
    if (cardNumbersIn(text).length > 0) refuse("card numbers are entered only in a page that shows a payment provider's test mode, never sent directly.");
    if (method === "GET" || this.run.scope !== "functional") return;
    const address = this.run.uncountedIn(text);
    if (address !== undefined && !this.admitAccount(address)) this.raise(this.stopOf("account-limit", `the run has made ${WRITE_LIMITS.accounts} test accounts`));
    const submission: Submission = { ...this.where(), tool: "api_request", page: livePath(this.session.page.url(), this.origin), form: livePath(path, this.origin), requests: [{ method, ...(livePath(path, this.origin) === undefined ? {} : { path: livePath(path, this.origin) }) }] };
    if (!this.admitSubmission(submission)) this.raise(this.stopOf("submission-limit", `the run has made ${WRITE_LIMITS.submissions} form submissions`));
    this.current = { action: this.action, submission };
  }

  /** The status of a request the run sent itself, from what the tool reports. */
  private answerOwn(output: string): void {
    let status: number | undefined;
    try {
      status = (JSON.parse(output) as { status?: number }).status;
    } catch {
      status = undefined;
    }
    if (typeof status !== "number") return;
    if (this.current?.action === this.action && this.current.submission.tool === "api_request") {
      const entry = this.current.submission.requests[0];
      if (entry) entry.status = status;
    }
    if (isRefusal(status)) this.run.noteRefusal(status, this.where());
  }

  private async checkTyping(element: Parameters<typeof locate>[1], text: string): Promise<void> {
    this.checkAddresses(text, "The text");
    const field = (await (await locate(this.session.page, element)).evaluate(new Function("el", INSPECT_FIELD) as (el: Element) => { type: string; text: string })) ?? { type: "", text: "" };
    const payment = PAYMENT_FIELD.test(words(field.text));
    const cards = cardNumbersIn(text);
    if (!payment && cards.length === 0) return;
    const mode = await paymentTestMode(this.session.page);
    if (payment && !mode.shown) this.raise(this.stopOf("real-payment", `card details were to be entered, and ${mode.why}`));
    if (cards.length > 0 && !mode.shown) refuse("the text holds a card number, and the page shows no payment provider's test mode.");
    this.checkCards(text, mode.provider, "The text");
  }

  private async checkControl(element: Parameters<typeof locate>[1], pressed: boolean): Promise<void> {
    const facts = (await (await locate(this.session.page, element)).evaluate(new Function("el", "pressed", INSPECT_CONTROL) as (el: Element, pressed: boolean) => ControlFacts, pressed)) as ControlFacts;
    const posts = facts.submits && facts.method === "post";
    // Deleting, removing, cancelling: this run cannot tell reliably that what would go is something it made itself
    // in this run, so it removes nothing. Closing a dialog and clearing a filter are not removals.
    const named = DESTRUCTIVE.test(facts.name) && !CLEARS_A_FILTER.test(facts.name) && !(DISMISS.test(facts.name) && !posts);
    const target = [facts.href, facts.submits ? facts.action : null].filter((a): a is string => a !== null);
    const addressed = target.some((address) => {
      try {
        const url = new URL(address);
        return url.origin === this.origin && DESTRUCTIVE_PATH.test(`${url.pathname}${url.search}`);
      } catch {
        return false;
      }
    });
    if (named || addressed) refuse("this control deletes, removes or cancels something, and this run cannot tell that it is something the run made itself.");
    // Messages to other people: a control or form that sends to someone else, or a form that holds an address the
    // run did not make.
    // A plain link only opens a page; what that page would send is judged there.
    const link = facts.href !== null && !facts.submits;
    if ((TO_OTHERS.test(facts.name) && !link) || (facts.submits && TO_OTHERS.test(words(facts.formName)))) {
      refuse("this control would send something to another person (an invitation, a share, a message to someone else). This run sends nothing to anyone.");
    }
    if (facts.submits) {
      const toOthers = facts.fields.some((f) => OTHERS_ADDRESS.test(words(f.text)) && (f.type === "email" || ADDRESS_FIELD.test(words(f.text))));
      const foreign = facts.fields.some((f) => (f.value.match(ADDRESS) ?? []).some((address) => !this.run.owns(address)));
      if (toOthers || foreign) refuse("this form would send to an address the run did not make. This run sends nothing to anyone.");
    }
    // Read-only: a form sent with POST is a write. A form sent with GET (a search, a filter, a sort) is a read.
    if (this.run.scope === "read_only" && posts) {
      refuse("this would submit a form with POST, which is a write, and this test is read-only. A form sent with GET, such as a search, may be used.");
    }
    // Payment: only where the page shows a payment provider's test mode.
    const pays = (PAYS.test(facts.name) && !link) || (facts.submits && facts.fields.some((f) => PAYMENT_FIELD.test(words(f.text))));
    if (pays) {
      const mode = await paymentTestMode(this.session.page);
      if (!mode.shown) this.raise(this.stopOf("real-payment", `the step would pay, and ${mode.why}`));
    }
    if (this.run.scope === "functional" && posts && this.run.submissionsLeft <= 0) {
      this.raise(this.stopOf("submission-limit", `the run has made ${WRITE_LIMITS.submissions} form submissions`));
    }
  }
}
