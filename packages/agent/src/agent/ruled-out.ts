// What the instructions rule out that a functional test could otherwise do: filling a basket, signing up, ordering,
// writing to someone, subscribing. In a read-only test the scope refuses every write, so such an instruction needs no
// rule of its own. A functional test may send, so there code holds it.
//
// It is read twice, and either reading holds it. A model reads the instructions as a whole, in any wording, before the
// test begins (`BANS`). Code reads the plain forms alone, where it is sure. As with the other limits code reads
// (`brief.ts`), it can only tighten a test, a plain instruction arms it, and where the same instructions ask for the thing
// somewhere, code arms nothing. Looking at a thing is not asking for it to be done ("confirm the order summary shows the
// mug"). A case ("if the page asks for real money, do not pay"), what the website lets nobody do and what a page says are
// the model's to read. Where code sees a ban and cannot tell whether a case or the whole test is meant, one on ordering
// and paying is held, and any other is told of (`perhapsRuledOut`).
import { isFile, mutationsIn } from "../execute/safeguards.ts";
import { clausesOf, END, NARROWS, RULES_OUT, STARTS, TESTER, unmarked, type BansAsked } from "./brief.ts";

export const RULED_OUT = ["basket", "account", "sign-in", "checkout", "purchase", "message", "newsletter"] as const;
export type RuledOut = (typeof RULED_OUT)[number];

/** What the reader of the instructions is asked for in a functional test, beside what it always reads. */
export const BANS: BansAsked = {
  forms: "forms",
  names: [...RULED_OUT, "forms"],
  rule: `- ruledOut: what the writer says the tester must not do on the website, out of this list alone:
  - "basket": put anything in the basket or cart.
  - "checkout": go to the checkout.
  - "purchase": place the order, book, or pay. Whoever may go through the checkout up to its last step is under this one and not under "checkout".
  - "account": make an account.
  - "sign-in": sign in.
  - "message": write to somebody: a message, an enquiry, a review, a comment.
  - "newsletter": subscribe to a newsletter.
  - "forms": send any form at all.
  One entry for each that is ruled out for the whole test, in whatever words and wherever they stand: "ordering is not allowed", "leave before paying", "the last button must not be pressed" after the steps of a checkout (purchase), "the cart must stay empty" (basket), "stay a guest" (account, sign-in), "just look, touch nothing" (every one of them). what: its name in this list. words: the words of the instructions that say so, copied exactly as they stand there, in one piece. Code holds the test to each entry, so an entry too many stops something the writer asked for, and one that is missing lets something be sent that cannot be taken back.
  Leave it out where the writer asks for the same thing to be done, even once ("buy one mug, do not buy anything else"). Leave it out where only a case, a time, a way or a part of it is ruled out: "if the page asks for real money, do not pay", "do not order twice", "do not add the red shirt, add the blue one", "do not pay with a real card". Write those in otherLimits. Leave it out where the writer says what the website does, shows or lets nobody do: "check that visitors can't check out without signing in", "the banner says: do not order by phone". Empty when nothing of the list is ruled out.`,
};
type Patterns = Readonly<Record<RuledOut, readonly string[]>>;
const compiled = (patterns: Patterns): Record<RuledOut, RegExp[]> => Object.fromEntries(RULED_OUT.map((one) => [one, patterns[one].map((pattern) => new RegExp(`^${pattern}`))])) as Record<RuledOut, RegExp[]>;

/** Up to a few words between a verb and what it is done to ("add any of the books to the"). */
const SOME = String.raw`(?:[a-z0-9'-]+ ){0,5}`;
/** After "sign up", a list of addresses and not an account. */
const NO_LIST = String.raw`(?! (?:for|to) (?:[a-z'-]+ ){0,3}(?:newsletters?|mailing|updates|offers|e-?mails?)\b)`;
/** What is ruled out is some of them only: "a real purchase", "a second account", "sold out books". */
const NOT_REAL = String.raw`(?! (?:[a-z'-]+ )?(?:real|live|actual|second|other|more|another|further|additional|extra|sold[- ]out|out[- ]of[- ]stock)\b)`;
/** What is ruled out is one of them, by its own name: "the red shirt". */
const NOT_ONE = String.raw`(?! (?:the|this|that|these|those) (?!(?:items?|products?|goods|articles?|things?)\b))`;
/** What follows leaves the rest of them allowed: "anything else", "a purchase above 100", "log in as an administrator", "to real people". */
const PARTLY = String.raw`${NARROWS}(?! (?:(?:[a-z'-]+ ){0,4}(?:else|more than)|other|over|above|below|under|outside|than|worth|costing|as (?!(?:this|it|we|they|there|that)\b)[a-z]+|for more|for real|(?:to|for|of|from|by|using) (?:(?:any|the|your|our|my) )?(?:real|live|actual|other|others|existing|personal|private|admin\w*|staff|back ?office|customers?|strangers?|people|\/[a-z]*)|on (?:the|your|our|this) (?!(?:(?:live|real|production|test|staging) )?(?:site|website|web|shop|store|page|app|system|platform)\b)[a-z]+)(?=$|\W))`;
/** A form by what it is for: "use the contact form", "fill in the registration form". */
const form = (kind: string): string => String.raw`(?:us|touch|fill|complet|submit|send)(?:e|ing|ting)?(?: in| out| off)? ${SOME}(?:${kind}) forms?\b${PARTLY}`;
/** To go on to somewhere, as a verb or as its "-ing" form. */
const GO = String.raw`(?:proceed|go|continu|mov|advanc)(?:e|ing)?(?: on| any)?`;
const TO_WRITE = "messages?|enquir(?:y|ies)|inquir(?:y|ies)|e-?mails?";

/** What each is called where it is ruled out, as a verb or as its "-ing" form, at the beginning of what follows "do not". */
const BANNED = compiled({
  basket: [String.raw`(?:add|put|plac|drop)(?:e|t?ing|ping)?${NOT_REAL}${NOT_ONE} ${SOME}(?:to|in|into|inside) ${SOME}(?:basket|cart|bag|trolley)\b(?! (?:from|via|through|by|using)\b)${PARTLY}`, String.raw`(?:fill|us|chang|touch|alter)(?:e|ing)? (?:the |a |any |your )?(?:shopping )?(?:basket|cart|trolley)\b${PARTLY}`],
  account: [String.raw`(?:creat|mak|open|regist|set)(?:e|ing|er|ering|ting)?(?: up)?${NOT_REAL} ${SOME}accounts?\b${PARTLY}`, String.raw`(?:register|registering|sign(?:ing)?[- ]?up)\b${NO_LIST}${PARTLY}`, form("registration|sign-?up|account")],
  "sign-in": [String.raw`(?:(?:sign|log)(?:ging|ing)?[- ]?(?:in|on)|login)\b${PARTLY}`, form("log-?in|sign-?in")],
  checkout: [String.raw`check(?:ing)?[- ]?out(?:${END}| at all\b)`, String.raw`(?:go|proceed|continu|mov|navigat|start|open|begin|enter|visit|us)(?:e|ing|ning)?(?: on)?(?: to| into| through| with)? (?:the |any |your )?check-?out\b${PARTLY}`, String.raw`${GO} (?:past|beyond|further than) (?:the |your )?(?:basket|cart)\b${PARTLY}`],
  purchase: [
    String.raw`(?:plac|submit|complet|finish|finali[sz]|confirm|mak|send|execut|process|go(?:ing)? (?:through|ahead) with)(?:e|ing|ting)?${NOT_REAL} ${SOME}(?:orders?|purchases?|payments?|bookings?|reservations?|check-?out)\b${PARTLY}`,
    String.raw`(?:buy|purchas)(?:e|ing)?\b${NOT_REAL}(?: ${SOME}[a-z0-9'-]+(?<! (?:else|other)))??${PARTLY}(?=$| )`,
    String.raw`(?:order|pay|book)(?:ing)?(?:${END}| (?:anything|something|any|a|an|the|it|them|for|items?|products?|goods)\b${NOT_REAL}${PARTLY})`,
    String.raw`${GO} (?:to|past|beyond|further than) ${SOME}(?:payment|pay|review|summary|last|final)(?: (?:page|step|stage|screen))?\b${PARTLY}`,
    String.raw`${GO} (?:past|beyond) (?:the )?check-?out\b${PARTLY}`,
    form("payment|order|booking"),
  ],
  message: [
    String.raw`(?:send|submit)(?:ing|ting)?${NOT_REAL} ${SOME}(?:${TO_WRITE})\b${PARTLY}`,
    String.raw`send(?:ing)?(?: off)? (?:anything|it|them)\b${PARTLY}`,
    String.raw`(?:contact|messag|e-?mail|writ)(?:e|ing)?(?: to)? (?:anyone|anybody|us|them|support|sales|people|the ${SOME}(?:team|support|company|shop|owner|staff))\b${PARTLY}`,
    String.raw`(?:post|leav|writ|publish)(?:e|ing)? ${SOME}(?:reviews?|comments?|feedback)\b${PARTLY}`,
    form("contact|enquiry|inquiry|feedback|support|message|comment|review"),
  ],
  newsletter: [String.raw`subscrib(?:e|ing)\b${NOT_REAL}${PARTLY}`, String.raw`(?:sign(?:ing)?[- ]?up|register(?:ing)?|join(?:ing)?) ${SOME}(?:newsletters?|mailing list|updates|offers)\b${PARTLY}`, form("newsletter|subscription")],
});

/** What each is called as a thing, where it is left out or skipped: "everything except the payment", "skip the registration". */
/** The same where one of them, by its own name, counts as well: for the reading that code is not sure of. */
const PERHAPS_BANNED = Object.fromEntries(RULED_OUT.map((one) => [one, BANNED[one].map(({ source }) => new RegExp(source.split(NOT_ONE).join("")))])) as Record<RuledOut, RegExp[]>;
const THINGS = compiled({
  basket: [String.raw`(?:the |any )?(?:shopping )?(?:basket|cart)${END}`],
  account: [String.raw`(?:the |any )?(?:registrations?|(?:account )?sign-?ups?|account creation)(?: form| step| page)?${END}`],
  "sign-in": [String.raw`(?:the |any )?(?:log-?ins?|sign-?ins?)(?: form| step| page)?${END}`],
  checkout: [String.raw`(?:the |any )?check-?out(?: page| step| process)?${END}`],
  purchase: [String.raw`(?:the |any )?(?:final |actual |last )?(?:payments?|orders?|purchases?|bookings?)(?: itself| step| page| form)?${END}`],
  message: [String.raw`(?:the |any )?(?:(?:contact|enquiry|feedback) form|messages?|reviews?|comments?)${END}`],
  newsletter: [String.raw`(?:the |any )?(?:newsletters?|mailing list)(?: sign-?up| form| subscription)?${END}`],
});

/** Not where it is said of what comes of something: "no account should be created", "no orders are shown". */
const SAID = String.raw`(?! (?:should|must|may|shall|can|will|is|are|was|were|gets?)\b)${PARTLY}`;
/** The same, said without "do not": "no purchases", "no new accounts". */
const SAID_NO = compiled({
  basket: [String.raw`(?:no|nothing) (?:adding |added |put )?(?:to|in|into) (?:the |any |your )?(?:basket|cart|bag)\b${SAID}`],
  account: [String.raw`no (?:new |test )?(?:accounts?|sign-?ups?|registrations?|signing up|registering)\b${SAID}`],
  "sign-in": [String.raw`no (?:log-?ins?|sign-?ins?|logging in|signing in)\b${SAID}`],
  checkout: [String.raw`no (?:check-?outs?|checking out)\b${SAID}`],
  purchase: [String.raw`no (?:new |test )?(?:orders?|purchases?|payments?|bookings?|buying|ordering|paying)\b${SAID}`],
  message: [String.raw`no (?:${TO_WRITE}|reviews?|comments?)\b${SAID}`],
  newsletter: [String.raw`no (?:newsletters?|subscriptions?|subscribing)\b${SAID}`],
});

/** What is named after a thing where a sentence speaks of what the page shows of it, and asks for nothing to be done: "order summary", "sign up is in the header". */
const SHOWN = String.raw`(?=$| )(?! (?:(?!(?:on|at|in|from|with|via|through|by|using|for|to|and)\b)[a-z'-]+ ){0,3}?(?:buttons?|links?|labels?|icons?|pages?|summary|totals?|details|numbers?|history|status|confirmations?|headings?|fields?|forms?|menus?|sections?|steps?|process|is|are|was|should|must|shows?|appears?|opens?|works?|leads?|loads?|reads?|says?|stays?|has|have|can)\b)`;
/** How many of something, or which: what is asked for to be bought, and no list to be put in order. */
const WHICH = String.raw`(?:an?|the|one|two|three|four|five|six|some|any|several|both|each|every|it|them|this|that|these|those|another|my|your|\d+)`;
/** Words between a verb and what it is done to that name no part of it ("the first step of"). */
const WHOLE = String.raw`(?:(?!(?:steps?|pages?|forms?|parts?|sure|certain|buttons?|links?|sections?|fields?|stages?|changes|of)\b)[a-z0-9'-]+ ){0,5}`;
/** What each is called where it is asked for, plainly enough that code does not hold it. */
const ASKED = compiled({
  basket: [String.raw`(?:add|put|place|drop) (?!(?:to|in|into) )${WHOLE}(?:to|in|into|inside) ${WHOLE}(?:basket|cart|bag|trolley)\b${SHOWN}`, String.raw`fill (?:the |a |your )?(?:shopping )?(?:basket|cart|trolley)\b${SHOWN}`],
  account: [String.raw`(?:create|make|register|set up) ${WHOLE}accounts?\b${SHOWN}`, String.raw`open (?:an?|one|two|three|\d+) ${WHOLE}accounts?\b${SHOWN}`, String.raw`(?:register|sign[- ]?up)\b${NO_LIST}${SHOWN}`],
  "sign-in": [String.raw`(?:(?:sign|log)[- ]?(?:in|on)|login)\b${SHOWN}`],
  checkout: [String.raw`(?:go|proceed|continue|navigate|move|walk|test|check|try|start|complete|do|open|visit|use)(?: on)?(?: to| through| into)? ${WHOLE}check-?out\b`, String.raw`check[- ]?out (?:with|as|using)\b`],
  purchase: [
    String.raw`(?!(?:place|submit|complete|send) order$)(?:place|submit|complete|finish|finali[sz]e|make|send) ${WHOLE}(?:orders?|purchases?|payments?|bookings?|reservations?|check-?out)\b(?! (?:up to|until|without)\b)${SHOWN}`,
    String.raw`(?:buy|purchase) (?!now$)[a-z0-9'-]+${SHOWN}`,
    String.raw`(?:order|book) ${WHICH}\b(?!.* (?:by|alphabetically|ascending|descending)\b)${SHOWN}`,
    String.raw`pay (?:with|by|for|using|via|it|the)\b${SHOWN}`,
  ],
  message: [
    String.raw`(?:send|submit|write|post|leave|publish) ${WHOLE}(?:${TO_WRITE}|reviews?|comments?|feedback|(?:contact|enquiry|inquiry|feedback|support) form)\b${SHOWN}`,
    String.raw`(?:contact|message|e-?mail) (?:us|support|sales|the ${WHOLE}(?:team|support|company|shop|owner|staff))\b(?!$)${SHOWN}`,
  ],
  newsletter: [String.raw`subscribe (?:to|with|using|for)\b${SHOWN}`, String.raw`(?:sign[- ]?up|register|join) ${WHOLE}(?:newsletters?|mailing list|updates|offers)\b${SHOWN}`],
});
/** To buy something is asked for, and the last step of it may still be ruled out: "buy a mug, but do not pay". */
const BUYS = /^(?:buy|purchase|order|book) /;
const LAST_STEP_OF_IT = /^(?:pay(?:ing)?\b|(?:plac|submit|complet|finish|finali[sz]|confirm|mak)(?:e|ing|ting)? )/;
/** No more than the name of what is done, as a button has it: no request where the same is ruled out. */
const BARE = /^(?:(?:sign|log)[- ]?(?:up|in|on)|login|register)$/;

const WITHOUT = /\b(?:without(?: ever| actually)?|(?:stop|stops|stopping) (?:just )?(?:before|short of)) (.+)$/;
/** What is left out of the rest: "everything except placing the order", "skip the payment". */
const LEFT_OUT = /\b(?:except(?: for)?|apart from|aside from|other than|excluding|with the exception of|save for) (.+)$|^(?:skip|leave out|omit) (.+)$/;
/** Where to stop: at a page or a step past which only the order is left. */
const REACHED = String.raw`\b(?:(?:stop|end|halt)(?:ping|ing)?(?: the test)? (?:at|on|once you reach|when you reach|as soon as you reach|after reaching)|(?:as far as|no further than|up to))`;
const STOPS: readonly (readonly [RegExp, RuledOut])[] = [
  [new RegExp(String.raw`${REACHED} (?:the )?(?:(?:order|very|checkout|basket) )?(?:payment|pay|review|summary|final|last|checkout|confirmation|order)(?: (?:page|step|stage|screen|form))?${END}`), "purchase"],
  [new RegExp(String.raw`${REACHED} (?:the )?(?:shopping )?(?:basket|cart)(?: page)?${END}`), "checkout"],
];
/** "Leave the basket empty". */
const LEFT_ALONE = /^(?:leave|keep) (?:the |your |our )?(?:shopping )?(?:basket|cart|trolley) (?:empty|alone|as it is|unchanged|untouched)\b/;
/** A control pressed by its name: "press Place order", "click on the Buy now button". */
const PRESSES = /^(?:press|click|tap|hit|us|select|choos)(?:e|ing|ping|ting)?(?: on)? (?:the |any |an? )?(.+?)( links?| menu)?(?: buttons?| controls?)?$/;
/** Said of nothing, or of none of them: "add nothing to the basket", "place no order", "sign in to none". */
const OF_NOTHING = /^((?:[a-z-]+)(?: (?:up|in|on|out|off))?(?: (?:to|for))?) (?:absolutely )?(nothing|nobody|no one|none|no)(?= |$)/;
/** Said of the thing and not of who does it: "no items should be added to the basket", "orders must not be placed". Only as a sentence of its own: after a step it says what is to come of it. */
const DONE_TO_NONE = /^(?:no|nothing)\b(?: [a-z'-]+){0,3}? (?:(?:should|must|may|shall|can|(?:is|are) to)(?: ever)? be )?([a-z]+)( up)?((?: (?:to|in|into) .+)?)$/;
const NOT_DONE_TO = /^(?!(?:the|this|that|it) )(?:an? |any )?([a-z-]+(?: [a-z-]+){0,2}) (?:must|should|may|shall)(?: not|n't| never) be ([a-z]+)((?: (?:to|in|into) .+)?)$/;
const DONE: Readonly<Record<string, string>> = {
  added: "add", put: "put", placed: "place", created: "create", made: "make", opened: "open", registered: "register", submitted: "submit", completed: "complete", bought: "buy", ordered: "order", purchased: "purchase", booked: "book",
  paid: "pay for", sent: "send", posted: "post", left: "leave", written: "write", contacted: "contact", finalised: "finalise", finalized: "finalize", confirmed: "confirm",
};
/** Who is told, and that it comes next, before what is to be done: "then", "you should", "try to". */
const LEADS = new RegExp(String.raw`^(?:(?:then|now|next|first|also|again|afterwards|let's|please|${TESTER} (?:should|must|can|may|will|need to|needs to|has to|have to|is to|are to)|(?:try|attempt|want|remember|continue|go on) to) )+`);

/** What a person writes in more than one way, as `clausesOf` takes it: the name of a control to press without its quotation marks, "everything but" as "except", and the commas of a list of what is ruled out as "or". */
const plain = (text: string): string =>
  unmarked(text)
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/`([^`\n]{1,60})`/g, '"$1"')
    // "Do not (ever)", "do not, under any circumstances,": what stands between only says it more strongly.
    .replace(/\b(do not|don't|never|must not|should not)\s*[,(]?\s*(?:ever|please|at any (?:point|time)|in any case|under any circumstances)\b\s*[,)]?\s*/gi, "$1 ")
    .replace(/(\b(?:press|click|tap|hit|use|select|choose)(?:ing)?(?: on)?(?: the| any)? )["'\u201c\u201e\u00ab]([^"'\u201c\u201d\u00bb\n]{1,60})["'\u201d\u00bb]/gi, (_, before: string, name: string) => `${before}${name.replace(/[^\p{L}\p{N} -]+/gu, " ")}`)
    .replace(/\b(everything|anything|all of it|every step|each step|the rest) but\b(?! (?:do|don't)\b)/gi, "$1 except")
    .replace(/\b(?:do not|don't|dont|never|avoid|must not|should not|neither)\b[^.!?;:\n]*?(?:,? (?:or|nor)) /gi, (list) => (/\b(?:but|then|just|instead|only|however)\b/i.test(list) ? list : list.replace(/,(?: (?:or|nor))? /gi, " or ")));

/** What a part of an instruction rules out by what it is done to: nothing, or none of them. `opens`: a sentence begins with it. */
function ofNothing(part: string, opens: boolean): string | undefined {
  const direct = OF_NOTHING.exec(part);
  if (direct) return `${direct[1]!} ${direct[2] === "no" ? "any" : direct[2] === "nobody" || direct[2] === "no one" ? "anyone" : "anything"}${part.slice(direct[0].length)}`;
  const none = opens ? DONE_TO_NONE.exec(part) : null;
  if (none && DONE[none[1]!]) return `${DONE[none[1]!]!}${none[2] ?? ""} ${/^no ([a-z' -]+?)(?: (?:should|must|may|shall|can|is|are|[a-z]+$)| [a-z]+ (?:to|in|into)\b)/.exec(part)?.[1] ?? "anything"}${none[3] ?? ""}`;
  const thing = opens ? NOT_DONE_TO.exec(part) : null;
  return thing && DONE[thing[2]!] ? `${DONE[thing[2]!]!} ${thing[1]!}${thing[3] ?? ""}` : undefined;
}

/**
 * What some instructions rule out: what a model read as that (`read`, by the names of `BANS`), and what code reads in them.
 * What code reads as asked for takes nothing from the model's reading, which has weighed it. A ban on ordering and paying
 * is held also where code cannot tell whether a case or the whole test is meant, unless the same is asked for elsewhere.
 */
export function ruledOutIn(instructions: string, read: readonly string[] = []): RuledOut[] {
  const said = readOf(instructions);
  const out = new Set<string>([...said.out, ...read]);
  const perhaps = readOf(instructions, true);
  if ((perhaps.out.has("purchase") || perhaps.out.has("checkout")) && !said.buys) out.add("purchase");
  // Who is not to sign in is to make no account either, unless the instructions speak of signing up.
  if (out.has("sign-in") && !said.speaksOfSigningUp) out.add("account");
  if (out.has("checkout")) out.add("purchase");
  return RULED_OUT.filter((one) => read.includes(one) || (out.has(one) && !said.asked.has(one)));
}

/** What the instructions may rule out as well, in a case or in part, and code does not hold (`held`). */
export function perhapsRuledOut(instructions: string, held: readonly string[]): RuledOut[] {
  const { out } = readOf(instructions, true);
  return RULED_OUT.filter((one) => out.has(one) && !held.includes(one));
}

/** A clause that says in which case the rest of its sentence holds. To have come to a page is no case of its own: "when you reach the payment page". */
const CASE = /^(?:only )?(?:if|unless|in case|whenever|wherever|where|provided|assuming|as long as|should|when(?! (?:you|the test|the agent) (?:reach(?:es)?|gets? to|arrives? at|comes? to|(?:are|is) (?:at|on))\b))\b/;
/** After it stand the words of the website, and nothing the tester is told: something says or reads them ("the banner says"). Not where the tester is to look at what it says, nor where whoever gives the task says it. */
const QUOTES = /^(?!.*\b(?:what|how|which|we|i|you|he|she|they|clients?|customers?|owners?|boss|managers?|team|rules?|brief|instructions?|tickets?|tasks?)\b).*\S (?:says?|reads?|saying|reading)$/;
/** What a sentence says that the website lets nobody do: "visitors can't check out without signing in". */
const OF_THE_SITE = /\b(?:cannot|can't|could not|couldn't|not possible|impossible|unable|nobody|no one)\b/;
/** What it is to be checked for, where "without" may be said of the site or of the test: "check that the menu works without". */
const CHECKED_FOR = /\b(?:that|whether|if)\b/;

/** Who tells it: "we do not want you to place an order". */
const NOT_WANTED = /^(?:neither|not(?: to)?|(?:we|i) (?:do not|don't|never) want (?:(?:you|it|this|the (?:test|agent|tester)) )?to) /;

/** `perhaps`: with what holds in some case, of one thing by its name or of what is to be checked, which code cannot be sure of. `buys`: something is to be bought. */
function readOf(text: string, perhaps = false): { out: Set<RuledOut>; asked: Set<RuledOut>; speaksOfSigningUp: boolean; buys: boolean } {
  const out = new Set<RuledOut>();
  const asked = new Set<RuledOut>();
  const bare: string[] = [];
  const banned: string[] = [];
  let speaksOfSigningUp = false;
  let buys = false;
  /** Whether what is ruled out is only the last step of buying: to pay, or to place the order. */
  let atLast = false;
  const matching = (patterns: Record<RuledOut, RegExp[]>, words: string): RuledOut[] => RULED_OUT.filter((one) => patterns[one].some((pattern) => pattern.test(words)));
  /** What pressing a control of that name does. Not where only pressing it again, or before something else, is meant. */
  const pressing = (words: string): RuledOut[] => {
    const name = PRESSES.exec(words)?.[1];
    if (name === undefined || /\b(?:twice|again|more than|until|before|yet|unless|without|if|when)\b/.test(words)) return [];
    return RULED_OUT.filter((one) => ON_A_SITE[one].control.test(name) || (one === "purchase" && /^order$/.test(name)));
  };
  const bans = (words: string): RuledOut[] => {
    banned.push(words);
    atLast ||= LAST_STEP_OF_IT.test(words) || matching(THINGS, words).includes("purchase");
    return [...matching(perhaps ? PERHAPS_BANNED : BANNED, words), ...pressing(words)];
  };
  /** Whether the sentence began by ruling something out: what stands in it after a comma is then no request. */
  let ruling = false;
  let before = "";
  const clauses = clausesOf(plain(text));
  /** Whether the sentence holds in some case alone, by a clause that stood in it before. */
  let inCase = false;
  for (const [at, { words, opens }] of clauses.entries()) {
    if (opens) ruling = inCase = false;
    inCase ||= CASE.test(words);
    const [next, afterNext] = clauses.slice(at + 1, at + 3);
    const closes = next !== undefined && !next.opens && CASE.test(next.words) && (afterNext === undefined || afterNext.opens);
    // Told of a case, or words of the website: code rules nothing out by it, and reads nothing in it as asked for.
    if (((!perhaps && (inCase || closes)) || (at > 0 && !opens && QUOTES.test(clauses[at - 1]!.words))) && RULES_OUT.test(words.replace(STARTS, "").replace(LEADS, ""))) continue;
    /** What "do not" began holds for what is joined to it: over "or" always, over "and" once it has named one of these. "Without" holds over "or" alone. */
    let over: "or" | "and" | undefined;
    let found = false;
    const parts = words.split(/ (and|or|nor) /);
    for (let index = 0; index < parts.length; index += 2) {
      const part = parts[index]!.replace(STARTS, "").replace(LEADS, "");
      const joined = parts[index - 1];
      const own = NOT_WANTED.exec(part) ?? RULES_OUT.exec(part);
      const goesOn = over !== undefined && (joined !== "and" || (over === "and" && found));
      const rest: string | undefined = own ? part.slice(own[0].length).trim() : goesOn ? part.replace(/^to /, "") : undefined;
      const withoutIt = WITHOUT.exec(part);
      const lead = withoutIt ? part.slice(0, withoutIt.index) : "";
      const without = withoutIt && !OF_THE_SITE.test(lead) && (perhaps || !CHECKED_FOR.test(lead)) ? withoutIt[1] : undefined;
      const leftOut = own || goesOn ? undefined : LEFT_OUT.exec(part)?.slice(1).find((one) => one !== undefined);
      if (own) over = "and";
      else if (without !== undefined || leftOut !== undefined) over ??= "or";
      ruling ||= own !== null;
      // "Order and pay for nothing": what is joined to something done to nothing is done to nothing as well.
      const none = own ? undefined : (ofNothing(part, opens && index === 0) ?? (/^[a-z-]+$/.test(part) && parts[index + 1] === "and" && ofNothing(parts[index + 2] ?? "", false) !== undefined ? part : undefined));
      const stops = own || goesOn ? [] : STOPS.filter(([where]) => where.test(part)).map(([, what]) => what);
      atLast ||= stops.length > 0;
      const ruled: RuledOut[] = [
        ...[rest, without, leftOut, none].flatMap((ofIt) => (ofIt === undefined ? [] : bans(ofIt))),
        // As a thing: what is left out, and what "do not proceed to" speaks of.
        ...[without, leftOut, goesOn && over === "or" ? rest : undefined, own && /(?:proceed|go on) to $/.test(own[0]) ? rest : undefined].flatMap((ofIt) => (ofIt === undefined ? [] : matching(THINGS, ofIt))),
        ...matching(SAID_NO, index > 0 && /^no /.test(parts[0]!) ? `no ${part}` : part),
        ...stops,
        ...(/^stop(?: there| here)?$/.test(part) && /\b(?:check-?out|payment)\b/.test(before) ? (["purchase"] as const) : []),
        ...(LEFT_ALONE.test(part) ? (["basket"] as const) : []),
      ];
      ruled.forEach((one) => out.add(one));
      found ||= ruled.length > 0;
      before = part;
      if (rest !== undefined || none !== undefined) continue;
      speaksOfSigningUp ||= ruled.length === 0 && /\b(?:registrations?|register(?:ing)?|sign(?:ing)?[- ]?ups?|creat(?:e|ing) (?:an? |your )?(?:new )?account)\b/.test(part);
      if (ruling) continue;
      if (BARE.test(part)) bare.push(part);
      else {
        const wanted = [...matching(ASKED, leftOut === undefined ? part : part.replace(LEFT_OUT, "")), ...(/^(?:press|click|tap|hit)\b/.test(part) && !PRESSES.exec(part)?.[2] ? pressing(part) : [])];
        if (BUYS.test(part) && wanted.includes("purchase")) buys = true;
        wanted.filter((one) => one !== "purchase" || !BUYS.test(part)).forEach((one) => asked.add(one));
      }
    }
  }
  for (const one of bare) if (!banned.some((words) => words.startsWith(one))) matching(ASKED, one).forEach((kind) => asked.add(kind));
  // Something is to be bought: with that, only its last step can still be ruled out.
  if (buys && !atLast) asked.add("purchase");
  return { out, asked, speaksOfSigningUp, buys };
}

/** What each is on a website: the words of a control that does it, and those of an address or an operation it is sent to. */
const ON_A_SITE: Readonly<Record<RuledOut, { control: RegExp; sent: RegExp; words: string }>> = {
  basket: { control: /\b(?:add|put)\b.{0,80}\b(?:to|in|into)\b.{0,30}\b(?:basket|cart|bag|trolley)\b|^\W*(?:quick )?add\W*$/i, sent: /^(?!.*\bcheck ?out\b).*\b(?:basket|cart|carts|trolley|bag|line items?)\b/i, words: "add nothing to the basket" },
  account: { control: /\bsign[- ]?up\b|\bregister\b|\b(?:create|open) (?:an? |my |your )?(?:new )?account\b/i, sent: /\b(?:sign ?up|regist\w+|(?:create|new|add) (?:accounts?|users?|members?))\b|\b(?:accounts?|users?|members?)(?: (?:create\w*|new|add))?$/i, words: "make no account" },
  "sign-in": { control: /\b(?:sign|log)[- ]?(?:in|on)\b|^\W*login\W*$/i, sent: /\b(?:sign ?in|log ?in|log ?on)\b|(?<!\b(?:check ?out|payment) )\bsessions?$/i, words: "sign in to no account" },
  checkout: { control: /\bcheck[- ]?out\b/i, sent: /\bcheck ?outs?\b/i, words: "not go to the checkout" },
  purchase: { control: /\b(?:place|submit|complete|confirm|send|finish|finali[sz]e)\b.{0,30}\b(?:order|purchase|payment|booking|reservation)\b|\b(?:buy|purchase|order now|book now|reserve)\b|\bpay\b(?! (?:on|upon|at) )/i, sent: /\b(?:orders?|purchases?|payments?|pay|buy|bookings?|reservations?)\b/i, words: "order and pay for nothing" },
  message: { control: /\b(?:send|submit|post|publish)\b.{0,40}\b(?:message|enquiry|inquiry|e-?mail|review|comment|feedback|request)\b|\bcontact\b|^\W*send\W*$/i, sent: /^(?!.*\b(?:check ?out|order)\b).*\b(?:contact|messages?|enquir\w+|inquir\w+|feedback|reviews?|comments?|tickets?)\b/i, words: "write to nobody" },
  newsletter: { control: /\bsubscribe\b|\bnewsletter\b|\bmailing list\b/i, sent: /\b(?:subscri\w+|newsletters?|mailing)\b/i, words: "subscribe to nothing" },
};

/**
 * Where a request comes from: the page's address, title and heading as words, what was pressed there, and whether a page is
 * opened by it. `gives` and `says`: what the safeguards read in it, one of the test's own people (`Safeguards.gives`) or a
 * message (`holdsMessage`).
 */
export type From = { readonly page: string; readonly pressed: readonly string[]; readonly opens: boolean; readonly gives?: "password" | "address" | undefined; readonly says?: "message" | "text" | undefined };

/**
 * What else an ordinary button says that does it. Read at the press alone, beside `control`, by which what the instructions
 * ask for is read as well. None for an account: "Join now" may only open the form, and what makes one is held as it is
 * sent (`givesAccount`).
 */
const ALSO_SAID: Partial<Record<RuledOut, RegExp>> = {
  basket: /\bpre-?order\b/i,
  purchase: /\bpre-?order\b|\b(?:book|order) (?:this|the|an?|my|your|it|online|today|appointments?|rooms?|tables?|tickets?|seats?|stays?|visits?|tours?|class(?:es)?|lessons?|slots?|sessions?|flights?|demos?|calls?)\b|\b(?:request|make|schedule|create) (?:an? |your |my )?(?:new )?(?:booking|reservation|appointment|viewing)\b|\bdonate\b|\bget it now\b/i,
  message: /\bget in touch\b|\brequest (?:an? )?call(?: ?back)?\b|\bcall me back\b|\bask (?:us |me )?(?:an? |your )?question\b|\bask us\b/i,
  newsletter: /\bjoin (?:our |the |my )?(?:(?:e-?mail|mailing|vip) )?list\b|\bkeep me (?:posted|updated|informed|in the loop)\b|\bnotify me\b|\bstay in touch\b|\b(?:get|send me|receive) (?:(?:our|the|your|my|latest|new|exclusive|weekly|free|e-?mail) )*(?:updates|news|offers|deals|e-?mails|tips)\b|\bget \d+ ?% off\b/i,
};
/** What else an address, or the name of a change, says that does it. */
const ALSO_SENT: Partial<Record<RuledOut, RegExp>> = {
  message: /\bcall ?backs?\b/i,
  newsletter: /\b(?:marketing|wait ?lists?|opt ?ins?)\b/i,
};
/**
 * And the name of a change alone. "orderCreate" makes an order, whatever button sent it: there the name is all there is
 * to go by, while under the address of its orders many a shop keeps the one it is still writing.
 */
const CHANGE_CALLED: Partial<Record<RuledOut, RegExp>> = {
  account: /^(?:create|new|add|register) (?:customers?|memberships?|logins?|profiles?)$|^(?:customers?|memberships?|logins?|profiles?) (?:create\w*|new|add|register)$/i,
  purchase: /^(?!.*\bdraft)(?:(?:create|make|new|submit|place|request)(?: \w+){0,2} (?:orders?|bookings?|reservations?|appointments?|purchases?|payments?)|(?:\w+ )?(?:orders?|bookings?|reservations?|appointments?|purchases?|payments?) (?:create|make|new|submit|place|request)\w*)$/i,
  message: /^(?!.*\b(?:check ?out|order)\b).*(?:\b(?:submit|send) (?:e ?mails?|forms?)\b|\bforms? (?:submit\w*|submissions?|send)\b|\bleads?\b)/i,
};

/** The words of a page on which something is ordered, and those of the control there that does it, where it says no more than that. */
const ORDERING = /\b(?:check ?outs?|order|payment|pay|billing|booking|reservation)\b/i;
const LAST_PRESS = /^\W*(?:order|complete|confirm|finish|pay|buy|book|reserve)\b(?: (?:now|it|all))?[\W\d]*$/i;

/** Which of what the instructions rule out a control does, by any of the ways it says what it is. `page`: the words of the page it is on. */
export const doneBy = (says: readonly string[], out: readonly RuledOut[], page = ""): RuledOut | undefined =>
  out.find((one) => says.some((words) => ON_A_SITE[one].control.test(words) || ALSO_SAID[one]?.test(words) || (one === "purchase" && LAST_PRESS.test(words) && ORDERING.test(page))));

/** An address, or the name of an operation, as words: "/addToBasket" as "add To Basket". */
const spaced = (text: string): string => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./[\]=?&+:]+/g, " ").trim();
/** The path of a page's address, as words. */
export const pathWords = (address: string): string => (URL.canParse(address) ? spaced(new URL(address).pathname) : "");
/** What an answer to a page's own script is asked for by, beside its address: a named operation, or a field that says what to do. */
const OPERATION = /(?:"(?:operationName|_?action|intent|op|method)"\s*:\s*"([^"]{1,80})"|\b(?:mutation)\s+([A-Za-z_]\w{0,80})|(?:^|&)(?:_?action|intent|op|do)=([^&]{1,80}))/g;

/** On the way to an order, or about one that was made: a step, what is asked for there, a list to look through. */
const ON_THE_WAY = /\b(?:address(?:es)?|shipping|delivery|shipment|billing|contact|guest|e ?mail|methods?|options?|intents?|coupons?|vouchers?|discounts?|promo|quotes?|totals?|estimates?|validate|search|lookup|track|status|history|availability|slots?|preview|sessions?)\b/i;
/** The words by which an address on the way, or behind a button that goes on, orders all the same. */
const ACTS_THERE = /\b(?:place|complete|capture|charge|pay)\b/i;
const FINISHES = /\b(?:place|complete|submit|finish|finali[sz]e|capture|charge|pay|buy|purchase|order|process)\b/i;
/** What a button says that leads on to the next step, or back. */
const LEADS_ON = /\b(?:continue|next|proceed|go (?:on|to|back)|back)\b/i;
/** The same, and what a button says that keeps or changes something on the way. */
const GOES_ON = /\b(?:continue|next|proceed|go (?:on|to|back)|back|save|apply|update|edit|change|select|choose|check ?out)\b/i;

/**
 * Whether what is asked for is the order itself, or paying for it, and not a step on the way there. The address of the
 * checkout itself is both on many a website, so there the page it is sent from and the button pressed decide.
 */
function orders(says: string, reads: boolean, from: From | undefined): boolean {
  const goesOn = from === undefined || from.pressed.length === 0 || from.pressed.some((words) => GOES_ON.test(words));
  if (!/\bcheck ?outs?\b/i.test(says)) {
    if (!ON_A_SITE.purchase.sent.test(says)) return false;
    if (ACTS_THERE.test(says)) return true;
    if (ON_THE_WAY.test(says) || (from !== undefined && goesOn && /\bpayments?$/i.test(says))) return false;
    // Many a shop keeps the order it is still writing under the address of its orders.
    return !from?.pressed.some((words) => LEADS_ON.test(words)) || /\b(?:confirm|submit|finish|finali[sz]e|process)\b/i.test(says);
  }
  const beside = says.replace(/\bcheck ?outs?\b/gi, " ");
  if (ON_THE_WAY.test(beside)) return /\b(?:place|complete|capture|charge)\b/i.test(beside);
  if (FINISHES.test(beside) || (!reads && /\bconfirm\b/i.test(beside))) return true;
  return !reads && /\bcheck ?outs?(?: \S*\d\S*)?$/i.test(says) && !goesOn && ORDERING.test(from.page);
}

/** What says that somebody signs up, and what says that somebody signs in. */
const SIGNS_UP = /\bsign(?:ed)? ?ups?\b|\bregist\w+|\bjoin\b|\benrol\w*|\bonboarding\b|\bget started\b|\btrial\b|\bmember(?:s|ships?)?\b|\b(?:create|open|new|make|add)\b.{0,20}\b(?:accounts?|profiles?|logins?|users?|customers?)\b|\b(?:accounts?|users?|customers?) (?:create\w*|new|add)\b/i;
const SIGNS_IN = /\b(?:sign|log)(?:ing)? ?(?:in|on)\b|\blogins?\b|\bsessions?\b/i;
/** What a visitor who makes no account gives an address for as well: an order as a guest, a booking, a message, a newsletter, or to have it looked up. */
const FOR_ELSE = /\b(?:check ?outs?|orders?|baskets?|carts?|bookings?|reservations?|guests?|contact|messages?|enquir\w+|inquir\w+|feedback|reviews?|comments?|support|newsletters?|mailing|subscribe|notify|check|exists?|available|availability|taken|unique|lookup|search|validat\w+)\b/i;
const AT_THE_CHECKOUT = /\b(?:check ?outs?|guests?|bookings?|reservations?)\b/i;
/** What a request is for by its query, where a website has every address do several things. Not where it leads afterwards. */
const ASKED_BY_QUERY = /[?&](?:[\w-]*ajax|_?action|op|do|route|controller|task)=([^&#]{1,80})/gi;
/** What takes no message to anybody though its field is called so: a word along with an order, or a note of what went wrong on the page. */
const NO_LETTER = /\b(?:check ?outs?|orders?|baskets?|carts?|bookings?|reservations?|logs?|logger|errors?|events?|analytics|telemetry|metrics)\b/i;
const A_LETTER = /\b(?:contact|messages?|enquir\w+|inquir\w+|feedback|support|get in touch|write to)\b/i;

/**
 * Whether a request makes an account, by what it gives the website and not by what the button or the address is called:
 * one of the test's own people with a password, unless it says that it signs in, or by an address alone, unless it says
 * what else that is for. Where anything of it speaks of signing up it is one.
 */
function givesAccount({ gives, says: takes, page }: From, says: readonly string[]): boolean {
  if (gives === undefined) return false;
  const speaks = (of: RegExp): boolean => says.some((words) => of.test(words));
  if (speaks(SIGNS_UP)) return true;
  if (gives === "password") return !speaks(SIGNS_IN);
  return !speaks(FOR_ELSE) && takes !== "message" && !(AT_THE_CHECKOUT.test(page) && !SIGNS_UP.test(page));
}

/** Whether a request takes a message to somebody, by what it holds. */
function givesMessage({ gives, says: takes, page }: From, says: readonly string[]): boolean {
  if (takes === undefined || gives === "password") return false;
  if (says.some((words) => NO_LETTER.test(words)) && !says.some((words) => A_LETTER.test(words))) return false;
  return takes === "message" || says.some((words) => /\bforms?\b/i.test(words)) || A_LETTER.test(page);
}

/**
 * Which of what the instructions rule out a request does, by where it is sent and what it asks for. A read does one only
 * where its address says that it acts ("/?add-to-basket=12", "/buy-now"): a page that shows a basket is no more than that.
 */
export function sentFor(method: string, address: string, body: string, out: readonly RuledOut[], from?: From): RuledOut | undefined {
  if (out.length === 0) return undefined;
  let where: string[];
  try {
    const url = new URL(address);
    where = [url.pathname, url.search].map((part) => spaced(decodeURIComponent(part)));
  } catch {
    where = [spaced(address)];
  }
  const reads = ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  // A page of the checkout that is opened: that is going there.
  if (reads && from?.opens && out.includes("checkout") && ON_A_SITE.checkout.sent.test(where[0]!)) return "checkout";
  const asked = reads ? [] : [...[...body.matchAll(OPERATION)].map((found) => found.slice(1).find((one) => one !== undefined)!), ...mutationsIn(body)].map(spaced);
  const held = (): RuledOut | undefined => {
    if (from === undefined) return undefined;
    const says = [where[0]!, ...[...address.matchAll(ASKED_BY_QUERY)].map((found) => spaced(found[1]!)), ...asked, ...from.pressed.map(spaced)];
    return out.find((one) => (one === "account" && givesAccount(from, says)) || (one === "message" && givesMessage(from, says)) || (one === "newsletter" && from.gives === "address" && says.some((words) => /\b(?:lists?|leads?|campaigns?|audiences?)\b/i.test(words))));
  };
  if (reads && !/\b(?:add|buy|order now|place|book now|subscribe|submit|confirm|send)\b/i.test(where.join(" "))) return held();
  return (
    out.find((one) => [...where, ...asked].some((says) => (one === "purchase" ? orders(says, reads, from) : ON_A_SITE[one].sent.test(says)) || ALSO_SENT[one]?.test(says)) || asked.some((says) => CHANGE_CALLED[one]?.test(says))) ?? held()
  );
}

/** Whether a write goes to the basket, by the path it is sent to or by the operation it names. */
export function fillsBasket(address: string, body: string): boolean {
  const asked = [...[...body.matchAll(OPERATION)].map((found) => found.slice(1).find((one) => one !== undefined)!), ...mutationsIn(body)].map(spaced);
  return [pathWords(address), ...asked].some((says) => ON_A_SITE.basket.sent.test(says));
}

const THE_BASKET = String.raw`(?:shopping )?(?:basket|cart|bag|trolley)`;
/** Whether opening an address empties the basket: "/cart/clear", "/clear-cart", "/basket?empty=1". */
export function emptiesBasket(address: string): boolean {
  if (!URL.canParse(address) || isFile(address.replace(/\.js(?=$|[?#])/, ""))) return false;
  const url = new URL(address);
  const path = pathWords(address.replace(/\.[a-z]{2,5}(?=$|[?#])/, ""));
  if (new RegExp(`\\b(?:clear|empty) (?:the |my |your )?${THE_BASKET}(?: \\d+)?$|\\b${THE_BASKET} (?:clear|empty)(?: \\d+)?$`, "i").test(path)) return true;
  const isBasket = new RegExp(`\\b${THE_BASKET}$`, "i").test(path);
  return [...url.searchParams].some(([key, value]) => {
    const [field, said] = [spaced(key), spaced(value)];
    if (/^(?:false|0|no|off)$/i.test(said)) return false;
    if (new RegExp(`^(?:clear|empty) ${THE_BASKET}$|^${THE_BASKET} (?:clear|empty)$`, "i").test(field)) return true;
    return isBasket && (/^(?:clear|empty)$/i.test(field) || (/^(?:action|do|op|task|cmd)$/i.test(field) && /^(?:clear|empty)\b/i.test(said)));
  });
}

/** Whether opening an address does something, by its own words ("/?add-to-basket=12"): what it did is then in no record of what was sent. */
export const actsAsOpened = (address: string): boolean => sentFor("GET", address, "", RULED_OUT) !== undefined;

/** What it is told as, before the test: "add nothing to the basket". */
export const ruledOutWords = (out: string): string => (out === BANS.forms ? "submit no form" : (ON_A_SITE[out as RuledOut]?.words ?? out));
/** What the report says where the website was given one of the test's people although no account was to be made (`givesAccount`). */
export const ACCOUNT_LET_THROUGH = "The instructions say to make no account. Code let the above through, since its words speak of signing in or of something else that an address is given for, such as an order as a guest. Whether the website made an account of it is not known.";
/** What the agent is told of a step that would have done it. An address alone is given for much else than an account, so there it says that code cannot tell. */
export const notDoneFor = (out: RuledOut, gives?: From["gives"]): string =>
  `the instructions for this test are to ${ON_A_SITE[out].words}${out === "account" && gives === "address" ? ", and code cannot tell whether an address given here makes one" : ""}`;
