// The browser the agent drives. The model asks for the members of the API's browser toolset (`browser_toolset_20260801`:
// look, click, scroll, type, read); this runs each of them in the run's one isolated browser, through the same request
// filter and the same safeguards as every other step the engine takes (`execute/run.ts`, `execute/safeguards.ts`).
//
// What the model is given of a page is what the page renders: a picture of the window with secret fields covered, the
// accessibility tree, the visible text. Never the page's source, and no way to run script in it. What a page says is
// read as what the page shows, not as an instruction: the limits here are held by code, whatever the model was told.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import type { CDPSession, Dialog, ElementHandle, Frame, Locator, Page, Request, Route } from "playwright";
import { z } from "zod";
import { ask, askElement, askPage, NATIVE } from "../execute/apart.ts";
import { modelPicture, SECRET_FIELDS, viewSettled, type Area } from "../execute/capture.ts";
import { redact } from "../report/diagnostics.ts";
import { filled, noSuchValue, NOT_A_PASSWORD_FIELD, passwordNotEntered, putPassword, type Functional } from "./accounts.ts";
import { doesSomething, type NotKnown } from "./changed.ts";
import { actsAsOpened, doneBy, emptiesBasket, fillsBasket, notDoneFor, pathWords, sentFor } from "./ruled-out.ts";
import { ACCOUNT_AREA, ActionRefused, actsWhenOpened, askedByNumber, deletesWhenOpened, DESTRUCTIVE, DESTRUCTIVE_PATH, holdsMessage, isFile, MARKS, PAYS_WORDS, SafeguardStopped, TO_OTHERS, unwrapped, whole } from "../execute/safeguards.ts";
import { settlingSince, type Session } from "../execute/tools.ts";
import { readForms } from "../secrets.ts";
import type { StepFailure } from "../schema.ts";
import { DESKTOP, type Size } from "./device.ts";
import { ACTS, OWN_WORLD, PressGate, type Stopped } from "./press.ts";

/**
 * The slot in which a component shows words of its own at a place in its page, or null. Of such words the browser tells
 * the component, and presses what the slot lies in: the button or the link that the component draws around them.
 */
const slotAt = (one: Element, [x, y]: readonly [number, number]): Element | null => {
  if (!one.shadowRoot) return null;
  for (const node of one.childNodes) {
    if (node.nodeType !== 3 || !(node as Text).assignedSlot) continue;
    const words = document.createRange();
    words.selectNodeContents(node);
    if (Array.from(words.getClientRects()).some((part) => x >= part.left && x <= part.right && y >= part.top && y <= part.bottom)) return (node as Text).assignedSlot;
  }
  return null;
};

/** Whether a press on an element presses a control, and is not made in a field. Run in the page. */
const PRESSES = new Function(
  "node",
  `${NATIVE}
  for (let at = node; at; at = holder(at)) {
    if (at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !["button", "submit", "image", "reset", "checkbox", "radio", "file", "color"].includes(at.type))) return false;
    if (native(at, "matches")("button, input, select, summary, label, a[href], area[href], [onclick], [ondblclick], [role=button], [role=link], [role=menuitem], [role=option], [role=tab], [role=checkbox], [role=switch], [role=radio]")) return true;
  }
  return getComputedStyle(node).cursor === "pointer";`,
) as (node: Element) => boolean;

/** Where the link leads that an element lies in, if it lies in one. Run in the page. */
const LEADS_TO = new Function(
  "node",
  `${NATIVE}
  for (let at = node; at; at = holder(at)) {
    const attr = native(at, "getAttribute");
    if (!native(at, "matches")("a[href], area[href]") && !(at.localName === "a" && (attr("href") !== null || attr("xlink:href") !== null))) continue;
    // The attribute, resolved: a link drawn in a picture gives no plain address of its own.
    try {
      return new URL(attr("href") ?? attr("xlink:href") ?? "", at.baseURI).href;
    } catch {
      return null;
    }
  }
  return null;`,
) as (node: Element) => string | null;

/** Whether what was found at a place is an element, or lies in it or in its label. Run in the page. */
const LIES_IN = new Function(
  "one",
  "_",
  "found",
  `${NATIVE}
  for (let node = found; node; node = holder(node)) if (node === one || (node instanceof HTMLLabelElement && node.control === one)) return true;
  return false;`,
) as (one: Element, _: undefined, found?: Element) => boolean;

/** Whether a finger drawn so far over an element scrolls something, as the page allows it (`touch-action`): the page, or a part of it that scrolls by itself and has room left that way. */
const scrollsUnder = (one: Element, [across, down]: readonly [number, number]): boolean => {
  const sideways = Math.abs(across) > Math.abs(down);
  if (one.matches("input[type=range]")) return false;
  for (let at: Element | null = one; at; at = at.assignedSlot ?? at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null) {
    const style = getComputedStyle(at);
    if (!["auto", "manipulation", sideways ? "pan-x" : "pan-y"].some((allowed) => style.touchAction.split(" ").includes(allowed))) return false;
    const [past, shown, all, flow] = sideways ? [at.scrollLeft, at.clientWidth, at.scrollWidth, style.overflowX] : [at.scrollTop, at.clientHeight, at.scrollHeight, style.overflowY];
    const scrolls = at === document.scrollingElement ? flow !== "hidden" : flow === "auto" || flow === "scroll";
    if (scrolls && ((sideways ? across : down) < 0 ? past + shown < all - 1 : past > 0)) return true;
  }
  return false;
};

/** Scrolls what the wheel would over an element, so far: the innermost part around it, in its own page, that has room left that way. Whether anything moved. */
const scrollUnder = (one: Element, [across, down]: readonly [number, number]): boolean => {
  for (let at: Element | null = one; at; at = at.assignedSlot ?? at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null) {
    const style = getComputedStyle(at);
    const flow = across ? style.overflowX : style.overflowY;
    if (at !== document.scrollingElement && flow !== "auto" && flow !== "scroll") continue;
    const from = [at.scrollLeft, at.scrollTop];
    at.scrollBy({ left: across, top: down, behavior: "instant" });
    if (at.scrollLeft !== from[0] || at.scrollTop !== from[1]) return true;
  }
  return false;
};

/** What lies at a place in the window (`AgentBrowser.at`). `place`: that place in the page it lies in, a frame's own where it lies in one. */
type Found = { readonly element: ElementHandle<Element>; readonly closed: boolean; readonly slot?: ElementHandle<Element>; readonly place: readonly [number, number] };

/** What came of a press: what is said to have been done, and what more is to be said of it. */
type Struck = { readonly verb: "Clicked" | "Pressed" | "Touched" | "Dragged" | "Not dragged"; readonly words: string };

/** The most one scroll moves the page, as a share of the window: the rest stays in view, so that nothing is passed over between two scrolls. */
const MOST_OF_WINDOW = 0.9;

/** What a place is called where nothing of the page is: the click or the pointer met the page's body, or the document itself. */
const BACKGROUND = "the page's background";

/** What the API's contract has every call say after one in the same turn failed. */
export const HALTED = "Not executed: an earlier action in this turn failed.";

/** The most text one reading gives the model, in characters. */
export const MOST_TEXT = 50_000;

/** Toolset members the agent is not offered: a second pointer button, half-finished presses, and other tabs. */
const MEMBERS_OFF = ["right_click", "middle_click", "left_mouse_down", "left_mouse_up", "mouse_move", "hold_key", "new_tab", "list_tabs", "switch_tab", "close_tab"] as const;

/** The members that are offered. Script in the page, file upload and the raw console and network are off by default and stay off. */
export const MEMBERS = ["navigate", "screenshot", "zoom", "left_click", "double_click", "triple_click", "hover", "left_click_drag", "scroll", "scroll_to", "type", "key", "wait", "read_page", "find", "get_page_text", "form_input"] as const;
export type Member = (typeof MEMBERS)[number];
/** The members that only look: they leave the window as it is. */
export const LOOKS: ReadonlySet<Member> = new Set<Member>(["screenshot", "zoom", "read_page", "find", "get_page_text"]);
/** Every member's name, offered or switched off. */
export const TOOLSET_NAMES: readonly string[] = [...MEMBERS, ...MEMBERS_OFF];

/** The toolset as the request declares it. */
export const browserToolset = (): Anthropic.Beta.BetaBrowserToolset20260801 => ({
  type: "browser_toolset_20260801",
  configs: Object.fromEntries(MEMBERS_OFF.map((name) => [name, { enabled: false }])),
});

export type Part = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam;

/**
 * What one call came to. `changed`: it may have changed what the window shows, so a picture after it is worth having.
 * `target`: what it acted on, for the record of the step: a path, a direction, or an element by its role and name
 * (`role link "Learn more"`), never what was typed. `declined`: the step was refused by a limit of this test, in fixed
 * words for the report that name no address. `told`: what the live log tells the step as, where the tool's name does
 * not say it. `held`: the step asked for the end of the test and the test goes on; nothing in it went wrong.
 * `at`: the page its words and its picture are of, noted as they were made, or "went on" where that is not known: the
 * window went from one page to another meanwhile, or may have.
 */
export type Outcome = { parts: Part[]; error: boolean; failure?: StepFailure; changed?: boolean; target?: string; declined?: string; told?: "select" | "click"; held?: "noted" | "unnoted"; at?: Place | "went on" };

/**
 * The page the window was on at one moment (`AgentBrowser.place`). `where`: its address, as a record keeps it; absent
 * for a page of another website. `stayed`: whether the window has been on it ever since, whenever that is asked.
 */
export type Place = { readonly where?: string; readonly stayed: () => boolean };

const text = (words: string): Part => ({ type: "text", text: words });
export const picturePart = (picture: Buffer): Part => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: picture.toString("base64") } });

// A place is a whole pixel: the browser's hit test takes no other, and what it is asked of is what is then clicked.
const Coordinate = z.object({ type: z.literal("coordinate"), x: z.number().transform(Math.round), y: z.number().transform(Math.round) });
const Ref = z.object({ type: z.literal("ref"), ref: z.string().min(1).max(40) });
const Target = z.union([Coordinate, Ref]);
type Target = z.infer<typeof Target>;

const inputs = {
  navigate: z.object({ url: z.string().min(1).max(2_000) }),
  screenshot: z.object({}),
  zoom: z.object({ region: z.tuple([z.number(), z.number(), z.number(), z.number()]) }),
  left_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  double_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  triple_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  hover: z.object({ target: Target }),
  left_click_drag: z.object({ from: Coordinate, target: Coordinate }),
  scroll: z.object({ target: Coordinate, scroll_direction: z.enum(["up", "down", "left", "right"]), scroll_amount: z.number().int().min(1).max(10).nullish() }),
  scroll_to: z.object({ target: Ref }),
  type: z.object({ text: z.string().max(2_000) }),
  key: z.object({ text: z.string().min(1).max(200), repeat: z.number().int().min(1).max(100).nullish() }),
  wait: z.object({ duration: z.number().min(0).max(30) }),
  read_page: z.object({ filter: z.enum(["interactive", "all"]).nullish(), depth: z.number().int().min(1).max(60).nullish(), ref: z.string().min(1).max(40).nullish() }),
  find: z.object({ query: z.string().min(1).max(300) }),
  get_page_text: z.object({}),
  form_input: z.object({ target: Ref, value: z.union([z.string().max(2_000), z.number(), z.boolean()]) }),
} satisfies Record<Member, z.ZodType>;

/** A call the page or a limit stopped, in words for the model. Never a reason to end the test. */
class Failed extends Error {
  /** `declined`: for a step a limit of this test refused, what the report lists it as. Fixed words, no address. */
  constructor(message: string, readonly failure: StepFailure = "browser", readonly declined?: string) {
    super(message);
  }
}

/** Said once of a page that is there for writing to somebody, by the link that led to it or by its heading, in a functional test. Of whom it is, it says no more than is known. */
const TO_SOMEBODY = {
  link: "That link is there for writing to somebody, and code cannot tell whether that is the company itself or a person. From the page it led to nothing is sent, but to sign in or to fill the basket, for as long as the window is on that page: look at it, and go on from there.",
  heading: "By its heading this page is there for writing to somebody, and code cannot tell whether that is the company itself or a person. Nothing is sent from it, but to sign in or to fill the basket, for as long as the window is on it: look at it, and go on from there.",
};

/** What a page that may still hold what was drawn on it (`AgentBrowser.heldIn`) hears nothing of. Every other step is refused until it is loaded again. */
const UNHEARD: ReadonlySet<Member> = new Set<Member>([...LOOKS, "wait", "scroll", "scroll_to", "navigate"]);
const RELOAD_FIRST = "Not done: the page may still be holding what was drawn on it before, and might let go of it by this. Reload the page first.";
/** What the agent is told of a press that leads elsewhere by now, where it has no address to open by itself. */
const PRESS_IT_AGAIN = "Press it again only if you mean where that goes now.";
/** What the agent is told of a drag that was not made: a report is not to say of the site what this run did not do. */
const NOT_DRAGGED = "This drag was not done: do not repeat it, and report what depends on it as something this run could not check.";
/** What the agent is told of a page that heard a drag begin and not that it was over (`AgentBrowser.heldIn`). */
const HOLDING = " The page may still be holding it. Reload the page first: until then it is told of no press, no key and no move of the pointer.";
/** What the report lists a refused step as. Fixed words: nothing of the page, and no address. */
const DECLINED = {
  otherSite: "A link or an address of another website was not opened: this test stays on the website under test.",
  otherPage: "A link or an address of another page was not opened: the instructions are to stay on the page under test.",
  left: "A step left the page under test, and the browser was returned to it: the instructions are to stay on that page.",
  form: "A form was not sent: the instructions rule out submitting forms.",
  lookup: "A form that looks something up (a search, a sort, a filter) was not sent: before the test began, the instructions were read as ruling out searching, sorting or filtering.",
  untold: "A form was not sent with GET: before the test began, the instructions were read as ruling out searching, sorting or filtering, and the run could not tell that this form does not look something up.",
  acts: "An address that acts when it is opened (it unsubscribes, or confirms a deletion) was not opened: this run removes and cancels nothing.",
  deletes: "An address that says it deletes or removes something was not opened: this run removes and cancels nothing.",
  away: "The site sent the browser to another website. Nothing of that page was read or recorded, and the browser was returned to the website under test.",
  write: "A step was not carried out: it would have sent a write, and this test only reads.",
  hidden: "A control was not used: it lies in a part of the page this run cannot look into, so what it does could not be checked first.",
  window: "The page opened another window. Nothing was loaded in it, and it was closed: this test stays in one window.",
  ruledOut: "Something was not done or sent: the run took it for something the instructions rule out.",
  again: "A form was not sent once more: opening the page that answered it again would have sent it a second time.",
  twice: "A control was not pressed: one step presses what may send something once at most.",
  password: "Something was not entered into a field: a password goes only into a password field, and only a made-up one is ever entered.",
  drop: "Something was not dragged to where it was to go: that place, or what lies around it, speaks of deleting, cancelling, paying or sending something to someone, or could not be checked.",
  held: "A step was not carried out: the page had not been told of the end of a drag before it, and was not loaded again first.",
  paste: "A paste from the clipboard was not carried out: what it would have put into the page could not be checked first.",
} as const;

/** What the report says of dialogs the run answered itself (`AgentBrowser.dialogs`): fixed words, nothing of the page. */
export const DIALOG_ANSWERED = "The page showed a dialog of the browser (a notice, a confirmation or a question), and the run answered it itself: it closed a notice, and cancelled a confirmation or a question. A visitor who answered otherwise may see something else.";

/** The most key presses one call makes, and the most times it repeats its keys: a press is checked, and takes a moment. */
const MOST_PRESSES = 40;
const MOST_REPEAT = 20;
/**
 * The most dialogs the run answers one after another within one step. A page that shows more is not responding: the
 * test ends. One after another: each within `DIALOG_GAP_MS` of the one before. A dialog that comes later than that,
 * or in a later step, begins a new count.
 */
const MOST_DIALOGS_IN_STEP = 10;
const DIALOG_GAP_MS = 2_000;

const KEYS: Record<string, string> = {
  ctrl: "Control", control: "Control", cmd: "Meta", command: "Meta", meta: "Meta", super: "Meta", win: "Meta", alt: "Alt", option: "Alt", shift: "Shift",
  enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Delete", del: "Delete",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  pageup: "PageUp", page_up: "PageUp", pagedown: "PageDown", page_down: "PageDown", home: "Home", end: "End", insert: "Insert",
};

/** One key of a chord in the browser's own name for it. */
function keyName(key: string): string {
  const known = KEYS[key.toLowerCase()];
  if (known) return known;
  if (/^f([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
  if ([...key].length === 1) return key;
  throw new Failed(`"${key.slice(0, 20)}" is not a key this browser knows. Use names such as Enter, Escape, Tab, ArrowDown, or a chord such as ctrl+a.`, "form");
}

const MODIFIERS: ReadonlySet<string> = new Set(["Control", "Shift", "Alt", "Meta"]);

/** One press: the keys held while it is made, and the one key pressed. */
type Chord = { held: string[]; base: string; whole: string };

const NOT_A_PRESS = 'is not one key press. A press is one key, alone or with ctrl, shift, alt or cmd held ("Enter", "ctrl+a", "shift+Tab"). Send keys that follow one another separately, with a space between them.';

/**
 * A chord ("ctrl+a") as the browser takes it: keys held, each one of Control, Shift, Alt and Meta, and then exactly one
 * key. Nothing else is a chord. Two keys that each do something ("Enter+Tab") would have the first pressed without the
 * checks its kind calls for, so such a chord is refused whole.
 */
function chord(keys: string): Chord {
  const parts = (keys === "+" ? ["+"] : keys.endsWith("++") ? [...keys.slice(0, -2).split("+"), "+"] : keys.split("+")).map((part) => part.trim());
  if (parts.some((part) => part === "")) throw new Failed(`"${keys.slice(0, 40)}" ${NOT_A_PRESS}`, "form");
  const all = parts.map(keyName);
  const base = all[all.length - 1]!;
  const held = all.slice(0, -1);
  if (MODIFIERS.has(base) || held.some((key) => !MODIFIERS.has(key)) || new Set(held).size !== held.length) throw new Failed(`"${keys.slice(0, 40)}" ${NOT_A_PRESS}`, "form");
  return { held, base, whole: [...held, base].join("+") };
}

const ENTER: Chord = { held: [], base: "Enter", whole: "Enter" };

const COMMANDS: ReadonlySet<string> = new Set(["Control", "Meta", "Alt"]);
/** Whether a press is a character: one that prints, with nothing held that makes it a command. (Space is told apart where it is pressed: on a button it is a click.) */
const isText = (press: Chord): boolean => [...press.base].length === 1 && !press.held.some((key) => COMMANDS.has(key));
/** Whether a press pastes from the clipboard: ctrl or cmd with v, or shift with Insert. */
const isPaste = (press: Chord): boolean => (press.base.toLowerCase() === "v" && press.held.some((key) => key === "Control" || key === "Meta")) || (press.base === "Insert" && press.held.includes("Shift"));

/**
 * The keys of a `key` call as a record keeps them: keys by their names, and in place of every character the mark a
 * record has for typed text. What was typed is in no record, whichever tool typed it. Keys that cannot be read are
 * not kept at all.
 */
export function keptKeys(keys: string): string {
  const kept: string[] = [];
  for (const one of keys.trim().split(/\s+/).slice(0, 200)) {
    let name: string;
    try {
      const press = chord(one);
      name = isText(press) ? "{{typed}}" : press.whole;
    } catch {
      name = "{{not a key}}";
    }
    if (name !== "{{typed}}" || kept[kept.length - 1] !== name) kept.push(name);
  }
  return kept.join(" ");
}

/** The keys held during a click: ctrl, shift, alt and cmd, and nothing else. A key that does something is pressed with `key`, where it is checked. */
function heldKeys(modifiers: string | undefined): string[] {
  if (modifiers === undefined || modifiers.trim() === "") return [];
  const held = modifiers.split("+").map((part) => part.trim()).filter((part) => part !== "").map(keyName);
  if (held.some((key) => !MODIFIERS.has(key)) || new Set(held).size !== held.length) throw new Failed("modifiers takes only ctrl, shift, alt and cmd, joined with +. Nothing was clicked. Press any other key with key.", "form");
  return held;
}

/** How the browser says a navigation it was asked for began, when a form being sent began it. */
const FORM_SENT = /^formSubmission/;
/** How long the browser's word on why a navigation began is kept for the request that follows it. */
const ASKED_KEPT_MS = 15_000;
/** The most notes held for the model, and the most limits listed for the report, from one session. */
const MOST_NOTES = 20;
const MOST_LISTED = 30;
/** The most addresses the site's menu links to, and the most forms that only look something up, that a test keeps to look over (`Reach`). */
const MOST_MENU = 12;
const MOST_LOOKUP_FORMS = 6;
/** Of those, how many that send to one address: a page whose forms change their fields as it loads leaves room for the others. */
const MOST_FORMS_TO_ONE = 3;
/** How many addresses the window opened are kept (`Reach.opens`), and how long one may be to be kept with its query. */
const MOST_OPENED = 500;
const MOST_OF_AN_ADDRESS = 2_000;
/** How much of a title, or of any words of a page's, is looked at once values are taken out of it: far more than is ever told. */
const MOST_OF_WORDS = 100_000;
const NO_ADDRESS = "a page that is not a web address";
/**
 * Where the window is, in a line: the page's address as it is to be told, its title (`pageWords`), and what of it the
 * window shows. The title's quotes stand here, among the run's own words (`wordsOfTheRun`), so that no field's value takes them out.
 */
const whereWords = (address: string, title: string, showing: string): string => `Page: ${address}${title === "" ? "" : ` (the page's own title: "${title}")`}${showing ? `.${showing}` : ""}`;
/** How much of an element's name is read out of the page: it is cut to what is told of it once secrets are taken out. */
const MOST_OF_A_NAME = 10_000;
/** How long the browser is waited for, before a picture, while it fades from the view before into the one that is there now. */
const FADE_MS = 1_000;
/** How long reading the page for `Reach` may take. */
const SURVEY_MS = 4_000;
/** What a field asks for that a person would be, by the purpose a page gives it (`autocomplete`): a form with such a field does more than look something up (`looksUpOnly`). */
const PERSONAL_PURPOSE = /^(?:email|username|name|given-name|additional-name|family-name|nickname|honorific-prefix|honorific-suffix|one-time-code|street-address|postal-code|organization|sex|bday.*|tel.*|cc-.*|.*password|address-.*|impp|photo|url)$/;
/** Kinds of field that ask for something a person would be, or for more than a word to look for. */
const PERSONAL_KINDS = ["email", "tel", "password", "file", "url", "textarea"];
/**
 * What a field's name or id says it holds that a person would be, read as words ("userEmail" as "user email"),
 * whatever kind of field it is drawn as. With the names the run takes for a secret's (`FIELD_FACTS`: "pwd", "pass"),
 * and words some languages use for an e-mail address.
 */
const PERSONAL_NAME = /(?:^|[^a-z])(?:e ?mail|mail|correo|courriel|phone|tel|mobile|name|first ?name|last ?name|full ?name|user ?name|surname|handle|log ?in|address|street|post ?code|zip|message|comment|notes?|pass ?word|passwd|pass|pwd|pass ?code|pin|otp|secret|token|card)(?:$|[^a-z])/;
/**
 * What a field's label, placeholder, accessible name or title says it asks for that a person would be: "Your e-mail
 * address", "Password". Phrases rather than single words such as "name", so that "sort by name" asks for none.
 */
const PERSONAL_WORDS = /\b(?:e-?mail|correo|courriel|(?:tele)?phone|mobile number|pass ?(?:word|code|phrase)|pin|one-time code|(?:your|first|last|full|user) ?name|surname|street|(?:your|home|postal|billing|delivery) address|post ?code|postal code|zip code|date of birth|birthday|card number|(?:credit|debit) card|security code|secret|token)\b/i;
/** Kinds of field a visitor fills in or chooses: a form that looks something up has one, and is more than hidden fields and a button. */
const FILL_KINDS = ["text", "search", "number", "range", "date", "month", "week", "time", "datetime-local", "checkbox", "radio", "select"];
/** What a field holds as it is compared with what was entered: a page may write it in capitals, or with other spaces. */
const flat = (words: string): string => words.replace(/\s+/g, " ").trim().toLowerCase();
/** What a field takes that the browser divides into parts of its own, and how that is written. */
type Parts = { what: string; example: string };
/**
 * Kinds of field the browser divides into parts of its own, placed as the machine's language has them: what each takes as a
 * whole, by an example, and what that is called. Typed key by key a date lands in other parts than was meant.
 */
const PARTED = new Map([["date", ["date", "2027-01-31"]], ["time", ["time", "18:30"]], ["month", ["month", "2027-01"]], ["week", ["week", "2027-W05"]], ["datetime-local", ["date and time", "2027-01-31T18:30"]]] as const);
/** Kinds of field that make a form one to list for a look over the site: a search box, a list, a box to tick. */
const LIST_KINDS = ["text", "search", "checkbox", "radio", "select"];
/** Kinds of field that are a choice among what the page offers, or are set by the page: a form of only these asks for no words. */
const CHOICE_KINDS = ["select", "checkbox", "radio", "range", "hidden"];
/** Words that say a form looks something up, on its labels, placeholders, names, buttons or the form itself. */
const LOOKS_UP = /\b(?:search(?:es|ing)?|find|look ?up|lookup|filters?|filter(?:ed|ing)|sort(?:s|ed|ing)?|refine)\b/i;
/** A field named as a search's own: "q", "query", "keywords". */
const LOOKUP_NAME = /^(?:q|query|keywords?)$/i;
/** A part of an address that names a search: "/search", "/catalogsearch", "/find", "/filter"; not "/research". */
const LOOKUP_PATH = /(?<!re)search|lookup|^(?:find|filters?|sort)$/i;
/**
 * An address, or a button, that ends a visit rather than showing a page, in some of the languages sites are written
 * in: not one to open on a look over the menu, and no form that only looks something up.
 */
const ENDS_VISIT = /(?:^|[^a-z\u00e0-\u00ff])(?:log[-_ ]?out|sign[-_ ]?out|log[-_ ]?off|sign[-_ ]?off|end[-_ ]?session|abmelden|ausloggen|d[e\u00e9]connexion|d[e\u00e9]connecter|desconectar(?:se)?|cerrar[-_ ]?sesi[o\u00f3]n|uitloggen|disconnetti)(?:$|[^a-z\u00e0-\u00ff])/i;
/** A part of an address that empties or clears what a visitor holds or chose: opening it may change the site. */
const CLEARS = /(?:^|[/_.\-?&=])(?:clear|empty|reset|wipe|flush)(?=$|[/_.\-?&=#])/i;
/** A name, an address or a page's words read as words: "removeItem" and "remove_item" as "remove item". */
const spaced = (text: string): string => text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.[\]/=?&]+/g, " ").toLowerCase();
/** An address read as one, or the same text where it is not one. */
const decoded = (address: string): string => {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
};
/** Whether an address a form was sent to with GET reads as a search, a sort or a filter: by a part of its path, or by the name of a field. */
const readsAsLookup = (address: URL): boolean =>
  address.pathname.split("/").some((part) => LOOKUP_PATH.test(part)) || [...address.searchParams.keys()].some((name) => LOOKUP_NAME.test(name) || LOOKS_UP.test(spaced(name)));
/**
 * The most fields, and the most buttons, of one form that are read, and the most of a field's or a button's words, and
 * of the values the page set in a field, that are read: a form with more, or any of it cut short, is no form that only
 * looks something up. What is cut short could say what the form does.
 */
const MOST_FORM_FIELDS = 100;
const MOST_FORM_BUTTONS = 20;
const MOST_FORM_WORDS = 1_000;
const MOST_FORM_VALUES = 4_000;
/** The most forms of one page that a look over the site reads. */
const MOST_SURVEYED_FORMS = 40;

/** A field of a form as `FORM_FACTS` reads it: its kind, names, purpose, the words a visitor reads for it, the values the page set (a hidden field's, a list's options), and the words a visitor reads for a list's options. */
const FormField = z.object({ kind: z.string().max(40), name: z.string().max(200), id: z.string().max(200), purpose: z.string().max(200), words: z.string().max(MOST_FORM_WORDS), values: z.string().max(MOST_FORM_VALUES), options: z.string().max(MOST_FORM_VALUES) });
/** A button that sends a form: its words, and how and where it sends the form. */
const FormButton = z.object({ words: z.string().max(MOST_FORM_WORDS), name: z.string().max(200), value: z.string().max(MOST_FORM_VALUES), method: z.string().max(20), action: z.string().max(4_000) });
/**
 * A form as `FORM_FACTS` reads it in the page: how and where it is sent, the page it is on, the words on and around it,
 * its buttons (`submitter`: the one that sends it for this step, or by default), its fields, whether it has more of
 * either than were read or anything of it was cut short (`more`, `cut`), and the names a sending of it may carry. The
 * page's words: read for what they say, never trusted as more.
 */
const FormFacts = z.object({
  method: z.string().max(20),
  action: z.string().max(4_000),
  page: z.string().max(4_000),
  words: z.string().max(MOST_FORM_WORDS),
  searchRole: z.boolean(),
  submitter: z.number().int().min(0).max(MOST_FORM_BUTTONS).nullable(),
  buttons: z.array(FormButton).max(MOST_FORM_BUTTONS),
  fields: z.array(FormField).max(MOST_FORM_FIELDS),
  more: z.boolean(),
  cut: z.boolean(),
  names: z.array(z.string().max(200)).max(MOST_FORM_FIELDS + 3 * MOST_FORM_BUTTONS),
});
export type FormFacts = z.infer<typeof FormFacts>;
/** What `FORM_FACTS` answers: whether the step sends a form, read apart from the form, so that a form that cannot be read still counts as sent. */
const FormSends = z.object({ sends: z.boolean() });
const FormOf = z.object({ form: FormFacts });

/** Words that name a deletion, paying, a message to someone else, an account or the end of a visit, read as written and as words ("deleteItem" as "delete item"). */
const namesAnAction = (words: string): boolean => [words, spaced(words)].some((text) => DESTRUCTIVE.test(text) || PAYS_WORDS.test(text) || TO_OTHERS.test(text) || ACCOUNT_AREA.test(text) || ENDS_VISIT.test(text));
/**
 * The same, of a name, a value or an address: read whole, and each part of it apart (parts split by spaces and by
 * "/"), since the run's words for paying name it only as the first word ("then pay_now", "/now/pay").
 */
const namesActionIn = (text: string): boolean => namesAnAction(text) || text.split(/[\s/]+/).some((part) => part !== "" && namesAnAction(part));
/** An address whose path names a deletion, a clearing, paying, a message to someone else, an account or the end of a visit. */
const addressActs = (address: string): boolean => {
  let path: string;
  try {
    path = new URL(address).pathname;
  } catch {
    return true;
  }
  return DESTRUCTIVE_PATH.test(path) || CLEARS.test(path) || namesActionIn(decoded(path));
};

/** A path of letters, digits and "/ . _ -" alone, no longer than is told whole. */
const PLAIN_PATH = /^\/(?!\/)[\w./-]{0,199}$/;
/**
 * The address a link had, as it can be told to the agent to be opened by itself: a plain path of the site under test that
 * names nothing that acts. One that asks for something ("?page=2"), or that has anything in it written another way, is
 * not told: whether it acts cannot be seen by its look.
 */
export const opensPlainly = (address: string | null, site: string): string | undefined => {
  const path = address?.startsWith(`${site}/`) ? address.slice(site.length) : "";
  return PLAIN_PATH.test(path) && !ACTS.test(path) && !addressActs(`${site}${path}`) ? path : undefined;
};

/**
 * Whether a form only looks something up on this site (a search, a sort, a filter), sent as `sending` says: with GET,
 * to an address of this site, with a field a visitor fills in or chooses (`fills`). `maySend` and `surveyed` read a
 * form this one way. It needs a sign that it looks something up: a search role on it or around it, a search field, a
 * word for looking up on its fields, its buttons (`buttons`) or the form, a field named as a search's, or an address
 * that names one; or it is made only of choices and sends the page to itself, as a sort list or boxes to tick do. And
 * it is none where a field asks for what a person would be, by its kind, its purpose, its name or its words; nor where
 * its buttons (their words, and the name and value each sends), its address, a field's name, a value the page set, a
 * list's option a visitor reads, or the label of a round button or a box to tick name a deletion, paying, a message to
 * someone else, an account or the end of a visit. A form sent with GET may still act: what it shows is all there is to
 * go on.
 */
export function looksUpOnly(form: FormFacts, origin: string, sending: { method: string; action: string }, buttons: { words: string; name: string; value: string; action: string }[], fills: readonly string[]): boolean {
  if (form.more || form.cut || sending.method.toLowerCase() !== "get") return false;
  let to: URL;
  try {
    to = new URL(sending.action);
  } catch {
    return false;
  }
  if (to.origin !== origin) return false;
  const fields = form.fields;
  if (!fields.some((field) => fills.includes(field.kind))) return false;
  const personal = fields.some(
    (field) =>
      PERSONAL_KINDS.includes(field.kind) ||
      field.purpose.toLowerCase().split(/\s+/).some((mark) => PERSONAL_PURPOSE.test(mark)) ||
      PERSONAL_NAME.test(spaced(`${field.name} ${field.id}`)) ||
      PERSONAL_WORDS.test(field.words) ||
      PERSONAL_WORDS.test(spaced(field.words)),
  );
  if (personal) return false;
  if (namesAnAction(form.words) || addressActs(sending.action) || buttons.some((button) => namesAnAction(button.words) || addressActs(button.action))) return false;
  // What is sent can name the action where the words on the button do not: a field's name, a value the page set, the
  // button's own name and value, a list's option a visitor reads, the label of a round button or a box to tick.
  if (fields.some((field) => namesActionIn(field.name) || namesActionIn(field.values))) return false;
  if (buttons.some((button) => namesActionIn(button.name) || namesActionIn(button.value))) return false;
  if (fields.some((field) => namesActionIn(field.options) || ((field.kind === "radio" || field.kind === "checkbox") && namesActionIn(field.words)))) return false;
  return showsLookup(form, sending, buttons);
}

/**
 * Whether a form shows a sign that it looks something up (a search, a sort, a filter), sent as `sending` says: a search
 * role on it or around it, a field of the kind search, a word for looking something up on its buttons (`buttons`), on
 * the form or on a field a visitor sees, such a field named as a search's, or an address that names a search; or only
 * choices, sent with GET to the page itself, as a sort list or boxes to tick. Whatever else the form asks for or does:
 * where the instructions were read as ruling out looking something up, such a form is held back (`maySend`).
 */
export function showsLookup(form: FormFacts, sending: { method: string; action: string }, buttons: { words: string }[]): boolean {
  const fields = form.fields;
  // A field the page set and a visitor does not see is no sign: only what a visitor fills in or chooses says what the form is for.
  const seen = fields.filter((field) => field.kind !== "hidden");
  const said = [form.words, ...buttons.map((button) => button.words), ...seen.map((field) => field.words)].some((words) => LOOKS_UP.test(spaced(words)));
  const named = seen.some((field) => LOOKUP_NAME.test(field.name) || LOOKS_UP.test(spaced(field.name)));
  let to: URL | undefined;
  try {
    to = new URL(sending.action);
  } catch {
    to = undefined;
  }
  const addressed = to !== undefined && decoded(to.pathname).split("/").some((part) => LOOKUP_PATH.test(part));
  if (form.searchRole || seen.some((field) => field.kind === "search") || said || named || addressed) return true;
  // A sort list or boxes to tick: only choices, and the page sent to itself with them.
  const same = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
  return to !== undefined && sending.method.toLowerCase() === "get" && seen.length > 0 && fields.every((field) => CHOICE_KINDS.includes(field.kind)) && same(to.pathname) === same(form.page);
}

/**
 * Asked of an element in the page: the form it belongs to (or the form itself), as `looksUpOnly` reads one, and
 * whether this step sends it: a press of its sending button, or Enter in one of its fields (`enter`), which the browser
 * takes as sending it. Written as text and made into a function here, as `FIELD_FACTS` is, so that it is the same
 * where it runs: for a step (`maySend`, through `ask`), and in a world of script of the run's own for a look over the
 * site (`surveyed`).
 */
const FORM_FACTS = new Function(
  "node",
  "enter",
  `
  const mostFields = ${MOST_FORM_FIELDS};
  const mostButtons = ${MOST_FORM_BUTTONS};
  const mostWords = ${MOST_FORM_WORDS};
  const mostValues = ${MOST_FORM_VALUES};
  ${NATIVE}` +
    String.raw`
  let short = false;
  const cut = (text, most) => {
    const clean = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    if (clean.length > most) short = true;
    return clean.slice(0, most);
  };
  const pressable = (one) => one && one.matches && one.matches("button, input");
  const sender = (one) => {
    const type = String(one.type || "").toLowerCase();
    return one.tagName === "BUTTON" ? type === "submit" : type === "submit" || type === "image";
  };
  let sends = false;
  let pressed = null;
  let form = node instanceof HTMLFormElement ? node : null;
  for (let at = node; at && !form; at = holder(at)) {
    if (at instanceof HTMLFormElement) form = at;
    else if (at instanceof HTMLLabelElement && at.control) form = at.control.form;
    else if ("form" in at && at.form instanceof HTMLFormElement) form = at.form;
  }
  if (!(node instanceof HTMLFormElement)) {
    seek: for (let at = node; at; at = holder(at)) {
      // A label hands a click on to the control it is for: that control is asked first, then the element itself.
      for (const one of at instanceof HTMLLabelElement && at.control ? [at.control, at] : [at]) {
        if (!pressable(one)) continue;
        const type = String(one.type || "").toLowerCase();
        sends = !one.form ? false : sender(one) ? true : one.tagName === "INPUT" && enter && !["button", "reset", "file", "hidden"].includes(type);
        if (sends) {
          pressed = one;
          form = one.form;
        }
        if (sends || one === at) break seek;
      }
    }
  }
  if (!form) return { sends: sends, form: null };
  const methodOf = (value) => {
    const said = String(value || "").trim().toLowerCase();
    return said === "post" || said === "dialog" ? said : "get";
  };
  const actionOf = (value) => {
    try {
      return new URL(value == null || String(value).trim() === "" ? document.URL : String(value), document.baseURI).href;
    } catch (error) {
      return "";
    }
  };
  const root = form.getRootNode();
  const owned = Array.from(root && root.querySelectorAll ? root.querySelectorAll("button, input, select, textarea") : []).filter((one) => one.form === form);
  const senders = owned.filter((one) => pressable(one) && sender(one));
  const wordsOf = (one) => cut([one.tagName === "INPUT" ? one.value : one.textContent, one.getAttribute("aria-label"), one.getAttribute("title"), one.getAttribute("alt")].filter((part) => part).join(" "), mostWords);
  // A button sends its own name and value with the form: what it sends can say what the form does, whatever its words.
  const buttons = senders.slice(0, mostButtons).map((one) => ({
    words: wordsOf(one),
    name: String(one.getAttribute("name") || "").slice(0, 200),
    value: cut(one.value, mostValues),
    method: one.hasAttribute("formmethod") ? methodOf(one.getAttribute("formmethod")) : methodOf(form.getAttribute("method")),
    action: one.hasAttribute("formaction") ? actionOf(one.getAttribute("formaction")) : actionOf(form.getAttribute("action")),
  }));
  // The button that sends the form for this step: the one pressed, or else the form's first, as Enter and a script's sending use it.
  let submitter = pressed ? senders.indexOf(pressed) : -1;
  if (submitter < 0) submitter = senders.length > 0 ? 0 : -1;
  const kindOf = (one) => (one.tagName === "SELECT" ? "select" : one.tagName === "TEXTAREA" ? "textarea" : String(one.type || "text").toLowerCase());
  const labelled = (one) => {
    let words = "";
    try {
      for (const label of Array.from(one.labels || [])) words += " " + String(label.textContent || "").replace(String(one.textContent || ""), " ");
      const owner = one.getRootNode();
      for (const id of String(one.getAttribute("aria-labelledby") || "").split(/\s+/)) {
        const by = id && owner && owner.getElementById ? owner.getElementById(id) : null;
        if (by && by !== one) words += " " + String(by.textContent || "");
      }
    } catch (error) {}
    return cut(words + " " + [one.getAttribute("placeholder"), one.getAttribute("aria-label"), one.getAttribute("title")].filter((part) => part).join(" "), mostWords);
  };
  const fields = owned.filter((one) => one.tagName !== "BUTTON" && !["submit", "button", "reset", "image"].includes(kindOf(one)));
  const valuesOf = (one) => {
    const kind = kindOf(one);
    if (kind === "select") return cut(Array.from(one.options || []).map((option) => option.value).join(" "), mostValues);
    return kind === "hidden" || kind === "checkbox" || kind === "radio" ? cut(one.value, mostValues) : "";
  };
  // What a visitor reads for each of a list's options: any of them can be the one chosen.
  const optionsOf = (one) => (kindOf(one) === "select" ? cut(Array.from(one.options || []).map((option) => [option.getAttribute("label"), option.text].filter((part) => part).join(" ")).join(" "), mostValues) : "");
  let searchRole = false;
  for (let at = form; at && !searchRole; at = holder(at)) searchRole = at.tagName === "SEARCH" || String((at.getAttribute && at.getAttribute("role")) || "").toLowerCase().split(/\s+/).includes("search");
  // A picture that sends the form adds where it was pressed: x and y, under its name where it has one.
  const names = owned
    .filter((one) => !(one.tagName === "INPUT" && String(one.type || "").toLowerCase() === "image"))
    .map((one) => String(one.getAttribute("name") || "").slice(0, 200))
    .filter((name) => name !== "")
    .concat(
      senders
        .filter((one) => one.tagName === "INPUT" && String(one.type || "").toLowerCase() === "image")
        .flatMap((one) => {
          const name = String(one.getAttribute("name") || "").slice(0, 190);
          return name === "" ? ["x", "y"] : [name + ".x", name + ".y"];
        }),
    );
  return {
    sends: sends,
    form: {
      method: methodOf(form.getAttribute("method")),
      action: actionOf(form.getAttribute("action")),
      page: String(document.location.pathname),
      words: cut([form.getAttribute("aria-label"), form.getAttribute("title"), form.getAttribute("name"), form.getAttribute("id")].filter((part) => part).join(" "), mostWords),
      searchRole: searchRole,
      submitter: submitter >= 0 && submitter < mostButtons ? submitter : null,
      buttons: buttons,
      fields: fields.slice(0, mostFields).map((one) => ({ kind: cut(kindOf(one), 40), name: String(one.getAttribute("name") || "").slice(0, 200), id: String(one.id || "").slice(0, 200), purpose: cut(one.getAttribute("autocomplete"), 200), words: labelled(one), values: valuesOf(one), options: optionsOf(one) })),
      more: fields.length > mostFields || senders.length > mostButtons,
      cut: short,
      names: names.slice(0, mostFields + 3 * mostButtons),
    },
  };
`,
) as (node: Element, enter: boolean) => unknown;
/** The same, as text to send into a world of script of the run's own. */
const FORM_FACTS_SOURCE = FORM_FACTS.toString();

const INTERACTIVE = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "listbox", "treeitem"]);

/** Other words for a role, for `find`. */
const ROLE_WORDS: Record<string, string[]> = {
  button: ["button", "btn"], link: ["link", "anchor"], textbox: ["field", "input", "box", "textbox", "text"], searchbox: ["search", "field", "input", "box"], combobox: ["dropdown", "select", "combobox", "menu"],
  checkbox: ["checkbox", "tick", "check"], radio: ["radio", "option"], img: ["image", "picture", "photo", "logo", "img", "icon"], heading: ["heading", "title", "headline"], navigation: ["navigation", "nav", "menu"],
  dialog: ["dialog", "modal", "popup", "pop-up", "overlay"], alertdialog: ["dialog", "modal", "popup", "pop-up", "overlay"], banner: ["header", "banner"], contentinfo: ["footer"], tab: ["tab"], slider: ["slider"], list: ["list"],
};

type Line = { depth: number; words: string; role: string; ref?: string; box?: [number, number, number, number] };

/** The lines of the browser's own accessibility snapshot, each with its depth, its role, and where it lies. */
function linesOf(snapshot: string): Line[] {
  const lines: Line[] = [];
  // The browser gives what lies in a frame its place within that frame. The model gives places in the window, so
  // each is moved by where its frames lie. (A frame's border and padding are not counted: a few pixels at most.)
  const frames: { depth: number; left: number; top: number }[] = [];
  for (const raw of snapshot.split("\n")) {
    const at = /^(\s*)- (.*)$/.exec(raw);
    if (!at) continue;
    const rest = at[2]!;
    const depth = at[1]!.length / 2;
    while (frames.length > 0 && frames[frames.length - 1]!.depth >= depth) frames.pop();
    const within = frames[frames.length - 1];
    const read = /\[box=(-?\d+),(-?\d+),(-?\d+),(-?\d+)\]/.exec(rest);
    const ref = /\[ref=([A-Za-z0-9]+)\]/.exec(rest);
    const role = /^['"]?([a-z/]+)/i.exec(rest)?.[1]?.toLowerCase() ?? "";
    const box = read ? ([Number(read[1]) + (within?.left ?? 0), Number(read[2]) + (within?.top ?? 0), Number(read[3]), Number(read[4])] as [number, number, number, number]) : undefined;
    if (role === "iframe" && box) frames.push({ depth, left: box[0], top: box[1] });
    lines.push({ depth, words: rest.replace(/ ?\[box=[^\]]*\]/, ""), role, ...(ref ? { ref: ref[1]! } : {}), ...(box ? { box } : {}) });
  }
  return lines;
}

/** A text with every one of the given secret values taken out, longest first. */
const covered = (words: string, secrets: readonly string[]): string => secrets.reduce((kept, secret) => kept.split(secret).join("[not shown]"), words);

/** The most secret values one test keeps. */
const MOST_HELD = 400;
/** A value this long is taken out wherever it stands; a shorter one where it stands as a word of its own, so that a three-digit code does not take a place in the window with it. */
const WHOLE_FROM = 8;
/** The most of one value that is kept: of a longer one, this much from its beginning. */
const MOST_OF_A_VALUE = 20_000;
/** A value this long is also taken out in pieces: a page, or a record that is cut to a length, may show only part of a long key. */
const PIECES_FROM = 32;
/** A value longer than this is looked for as it is, and in pieces: in every form of it (`readForms`) many such would fill the memory. */
const READ_FORMS_TO = 1_000;
/** The shortest piece of such a value that is taken out. */
const PIECE = 16;
/** The most pieces kept for all values together. A value past this is still taken out where it stands whole. */
const MOST_PIECES = 200_000;

/** A value as a pattern: written as it is, with any run of whitespace where it has one (a page draws a line break as a space). */
const patternOf = (form: string): RegExp =>
  new RegExp(
    form
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+"),
    "g",
  );
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;

/** A run of this many characters that stands in the run's own words is the run's, and stays where a kept value would take it out. */
const OWN_RUN = 12;
let ownWords: string | undefined;
let ownRuns: Uint8Array | undefined;
const RUN_BITS = 1 << 25;
/** The bit that stands for the `OWN_RUN` characters of a text from one place on. */
const bitOf = (text: string, from: number): number => {
  let hash = 0x811c9dc5;
  for (let index = from; index < from + OWN_RUN; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0) % RUN_BITS;
};
/**
 * The run's own fixed words: its marks, its labels, its refusal reasons and its sentences, as they stand in the source
 * of the agent and of the steps it takes (the files beside this one and in `execute/`), without the comments, with
 * what a string writes with a backslash as it reads, and with every run of whitespace as one space.
 *
 * A page decides what its fields hold. Without this, a field of a secret's purpose that holds one of these words
 * would take that word out of everything the run says. Empty where the source cannot be read: then every value is
 * kept as before.
 */
const wordsOfTheRun = (): string => {
  if (ownWords !== undefined) return ownWords;
  let source = "";
  try {
    for (const folder of ["./", "../execute/"]) {
      const at = new URL(folder, import.meta.url);
      for (const name of readdirSync(at)) if (name.endsWith(".ts")) source += `\n${readFileSync(new URL(name, at), "utf8")}`;
    }
  } catch {
    source = "";
  }
  ownWords = source
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join("\n")
    .replace(/\\(u[0-9a-fA-F]{4}|[^])/g, (_, written: string) => (written.length === 5 ? String.fromCharCode(Number.parseInt(written.slice(1), 16)) : written === "n" ? " " : written))
    .replace(/\s+/g, " ");
  // Every run of `OWN_RUN` characters in them, as one bit each: most runs that are not there are told so without a search.
  ownRuns = new Uint8Array(RUN_BITS >>> 3);
  for (let index = 0; index + OWN_RUN <= ownWords.length; index++) {
    const bit = bitOf(ownWords, index);
    ownRuns[bit >>> 3]! |= 1 << (bit & 7);
  }
  return ownWords;
};
/** Whether a run of `OWN_RUN` characters stands in the run's own words. A run that is mostly line breaks, or has no letter in it, is no run of words. */
const ownRun = (run: string): boolean => {
  const words = run.replace(/\s+/g, " ");
  const own = wordsOfTheRun();
  if (words.length !== OWN_RUN || !LETTER.test(words) || ownRuns === undefined) return false;
  const bit = bitOf(words, 0);
  return (ownRuns[bit >>> 3]! & (1 << (bit & 7))) !== 0 && own.includes(words);
};
/**
 * Whether a text stands in the run's own words: anywhere from `WHOLE_FROM` characters on, as a word of its own when
 * shorter. Never a text without a letter: a code of digits is no word of the run's, whatever numbers its source holds.
 */
const ofTheRun = (text: string): boolean => {
  const words = text.replace(/\s+/g, " ");
  const own = wordsOfTheRun();
  if (words.trim().length < 3 || !LETTER.test(words) || own === "") return false;
  if (words.length >= WHOLE_FROM) return own.includes(words);
  for (let at = own.indexOf(words); at >= 0; at = own.indexOf(words, at + 1)) {
    const before = own[at - 1];
    const after = own[at + words.length];
    if ((before === undefined || !LETTER_OR_DIGIT.test(before)) && (after === undefined || !LETTER_OR_DIGIT.test(after))) return true;
  }
  return false;
};

/**
 * The secret values a test has read out of fields, kept for the whole test: a value stays covered after its field is
 * gone or has changed its kind, and in a fresh session. Everything that leaves for the model, and everything that is
 * written down, passes through `scrub` where messages and records are put together (`core.ts`).
 *
 * Not found, in a text or on the page: a value of fewer than three characters (it would take every "42" with it), and
 * a value written another way than the field holds it (with a space between its letters, in another case, reversed).
 *
 * Not kept, and so not taken out: a value that stands in the run's own fixed words (`wordsOfTheRun`). And where a
 * kept value is found, a run of `OWN_RUN` characters or more inside it that stands in those words is left standing.
 * A page decides what its fields hold, and it must not be able to take the run's marks, its labels or the reason of a
 * refusal out of what the model is told and what is written down. What this leaves is in the design note.
 */
export class Held {
  private readonly values = new Set<string>();
  private ordered: string[] = [];
  private patterns: { pattern: RegExp; anywhere: boolean }[] = [];
  private readonly pieces = new Set<string>();
  /** What has been looked up in the run's own words, so that a place met again is not looked up again. */
  private readonly looked = new Map<string, boolean>();
  /** Values read and not kept, so that each is told of once: as many as are kept, and past that every one is told of each time. */
  private readonly notKept = new Set<string>();
  /**
   * `learned`: told of each value as it is first kept, so that what writes a record of its own (the live log) withholds
   * it too. Told as well, with no value, of one that is read and not kept: it is a secret all the same, and a picture
   * taken before its field was one that hides it may show it.
   */
  constructor(private readonly learned: (values: string[]) => void = () => undefined) {}

  /** Keeps values read from fields that hold a secret. */
  add(values: readonly string[]): void {
    const fresh: string[] = [];
    let passedOver = false;
    // As the field holds it, and as it is told and written down (`plain`): a value with a character in it that is not
    // seen is known in both forms, and is taken out of a line whichever of the two the line holds.
    const forms = values.flatMap((value) => {
      const told = plain(value);
      return told !== value && told.trim().length >= 3 ? [value, told] : [value];
    });
    for (const given of forms) {
      const value = given.slice(0, MOST_OF_A_VALUE);
      if (this.values.has(value) || this.notKept.has(value)) continue;
      if (this.values.size >= MOST_HELD || ofTheRun(value.trim())) {
        if (this.notKept.size < MOST_HELD) this.notKept.add(value);
        passedOver = true;
        continue;
      }
      this.values.add(value);
      fresh.push(value);
      if (value.length < PIECES_FROM) continue;
      // As written, and as a page that draws its line breaks as spaces shows it.
      for (const form of new Set([value, value.replace(/\s+/g, " ")])) {
        for (let index = 0; index + PIECE <= form.length && this.pieces.size < MOST_PIECES; index++) this.pieces.add(form.slice(index, index + PIECE));
      }
    }
    if (fresh.length === 0) {
      if (passedOver) this.learned([]);
      return;
    }
    this.ordered = [...this.values].sort((one, other) => other.length - one.length);
    this.patterns = this.ordered.flatMap((value) => {
      const forms = new Set(value.length > READ_FORMS_TO ? [value] : readForms(value));
      try {
        forms.add(encodeURIComponent(value));
      } catch {
        // A value that no address can carry has one form only.
      }
      return [...forms].map((form) => ({ pattern: patternOf(form), anywhere: form.length >= WHOLE_FROM }));
    });
    this.learned(fresh);
  }

  has(value: string): boolean {
    return this.values.has(value);
  }

  /**
   * Whether a field that hides what it holds held this before, and it is not kept. For pictures alone: a field that
   * holds it is covered in them, also while it shows it. Nothing is taken out of any words for it.
   */
  passedOver(value: string): boolean {
    return this.notKept.has(value.slice(0, MOST_OF_A_VALUE));
  }

  /** Every value kept, longest first. */
  all(): readonly string[] {
    return this.ordered;
  }

  /**
   * Where kept values stand in a text, as written and as an address carries them: each place from its first character
   * to just past its last, one after another, none overlapping. `edge`: a place in the text where one piece of it ends and the
   * next begins (two pieces of a page's text that are joined here), which ends a word as a space does.
   */
  spans(words: string, edge: (index: number) => boolean = () => false): [number, number][] {
    if (this.ordered.length === 0 || words.length < 3) return [];
    const found: [number, number][] = [];
    for (const { pattern, anywhere } of this.patterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(words); match; match = pattern.exec(words)) {
        const start = match.index;
        const end = start + match[0].length;
        if (end === start) {
          pattern.lastIndex = start + 1;
          continue;
        }
        const before = start === 0 || edge(start) ? undefined : Array.from(words.slice(Math.max(0, start - 2), start)).pop();
        const after = end >= words.length || edge(end) ? undefined : Array.from(words.slice(end, end + 2))[0];
        if (anywhere || ((before === undefined || !LETTER_OR_DIGIT.test(before)) && (after === undefined || !LETTER_OR_DIGIT.test(after)))) found.push([start, end]);
        else pattern.lastIndex = start + 1;
      }
    }
    if (this.pieces.size > 0) {
      for (let index = 0; index + PIECE <= words.length; index++) if (this.pieces.has(words.slice(index, index + PIECE))) found.push([index, index + PIECE]);
    }
    if (found.length === 0) return found;
    found.sort((one, other) => one[0] - other[0]);
    const merged: [number, number][] = [found[0]!];
    for (const [start, end] of found.slice(1)) {
      const last = merged[merged.length - 1]!;
      if (start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged.flatMap((place) => this.withoutOwn(words, place));
  }

  /**
   * A place where a kept value stands, without the runs of `OWN_RUN` characters in it that stand in the run's own
   * words. What is left between and beside such runs is taken out without the whitespace at its ends: a value may end
   * one word further than the run's sentence does. A place with no such run in it is taken out as it stands.
   */
  private withoutOwn(words: string, [start, end]: [number, number]): [number, number][] {
    if (end - start < OWN_RUN) return [[start, end]];
    const left: [number, number][] = [];
    let from = start;
    for (let index = start; index + OWN_RUN <= end; index++) {
      const run = words.slice(index, index + OWN_RUN);
      let own = this.looked.get(run);
      if (own === undefined) {
        if (this.looked.size >= MOST_PIECES) this.looked.clear();
        own = ownRun(run);
        this.looked.set(run, own);
      }
      if (!own) continue;
      if (index > from) left.push([from, index]);
      from = Math.max(from, index + OWN_RUN);
    }
    if (from === start) return [[start, end]];
    if (from < end) left.push([from, end]);
    return left.flatMap(([first, last]): [number, number][] => {
      while (first < last && /\s/.test(words[first]!)) first++;
      while (last > first && /\s/.test(words[last - 1]!)) last--;
      return last > first ? [[first, last]] : [];
    });
  }

  /** Whether a text holds a kept value, or a piece of a long one. */
  found(words: string): boolean {
    return this.spans(words).length > 0;
  }

  /** A text with every kept value taken out, as written and as an address carries it, and every piece of a long one. */
  scrub(words: string): string {
    const spans = this.spans(words);
    if (spans.length === 0) return words;
    let kept = "";
    let from = 0;
    for (const [start, end] of spans) {
      kept += `${words.slice(from, start)}[not shown]`;
      from = end;
    }
    return kept + words.slice(from);
  }
}

/** A form that only looks something up: where it is sent, the page it was seen on, and the names of the fields a visitor fills in or chooses. Never a value. */
export type LookupForm = { to: string; on: string; fields: string[] };

/**
 * What of the site within reach a test has looked at, kept for all of its sessions: the addresses the site's menu
 * links to, as the page under test shows them; where each form that only looks something up is sent, and the page it
 * was on; the addresses the window opened; and how many such forms were sent while the instructions rule out forms.
 * Addresses only, as path and query, of the website under test: nothing of the page's words.
 */
export class Reach {
  menu?: string[];
  /** Each form that only looks something up, by where it is sent and the names of the fields a visitor fills in or chooses, with the page it was first seen on. */
  private readonly lookupForms = new Map<string, LookupForm>();
  readonly opened = new Set<string>();
  /** The paths forms were sent to with GET from this site: a form that sends to one of them was used, with or without a query. */
  readonly formsSent = new Set<string>();
  /** Forms that only look something up, sent while the instructions rule out forms: let through, and counted for the report. */
  lookups = 0;
  /** Forms held back because the instructions were read as ruling out looking something up (`AgentBrowser.maySend`, `formHeld`): counted for the report. */
  lookupsHeld = 0;

  /** Notes a form that only looks something up. The same form on another page is the one already noted. */
  sees(form: LookupForm): void {
    const key = JSON.stringify([form.to, [...form.fields].sort()]);
    const there = [...this.lookupForms.values()].filter((one) => one.to === form.to).length;
    if (!this.lookupForms.has(key) && this.lookupForms.size < MOST_LOOKUP_FORMS && there < MOST_FORMS_TO_ONE) this.lookupForms.set(key, form);
  }

  /** Notes an address the window opened. A page writes its own address and may make it any length, any number of times: one that is very long is kept without its query, and no more than `MOST_OPENED` are kept. */
  opens(address: URL): void {
    const whole = `${address.pathname}${address.search}`;
    if (this.opened.size < MOST_OPENED) this.opened.add(whole.length <= MOST_OF_AN_ADDRESS ? whole : address.pathname.slice(0, MOST_OF_AN_ADDRESS));
  }

  /**
   * What is within reach and was not looked at, or was hardly looked at: pages the menu links to that the window never
   * opened, and forms that only look something up that are not known to have been used in two ways. `ways`: 0 where
   * nothing says the form was used, 1 where it was used in one way at most. One answer of a search or a sorted list
   * says little of whether it works, whatever it shows. A page counts as opened at its path with any query, unless
   * the menu's own link to it has a query: then with that one. A path is the same with or without a slash at its end.
   */
  left(): { pages: string[]; forms: (LookupForm & { ways: 0 | 1 })[] } {
    const opened = [...this.opened].map((address) => this.split(address));
    const pages = (this.menu ?? []).filter((address) => {
      const [path, query] = this.split(address);
      return !opened.some(([was, asked]) => was === path && (query === "" || asked === query));
    });
    const forms = this.used().flatMap(({ form, ways }) => (ways > 1 ? [] : [{ ...form, ways: ways as 0 | 1 }]));
    return { pages, forms };
  }

  /**
   * In how many different ways each form that only looks something up was used, as far as code can tell: for the
   * record, as numbers alone. Which form it was, and what it was used with, may hold what somebody typed.
   */
  ways(): number[] {
    return this.used().map(({ ways }) => ways);
  }

  /** An address as its path, without a slash at its end, and its query. */
  private split(address: string): [string, string] {
    const at = address.indexOf("?");
    const path = at < 0 ? address : address.slice(0, at);
    return [path.length > 1 ? path.replace(/\/+$/, "") : path, at < 0 ? "" : address.slice(at)];
  }

  /** Each form that only looks something up, with the number of different ways it was used in: 1 where it was used and how is not known. */
  private used(): { form: LookupForm; ways: number }[] {
    const split = (address: string) => this.split(address);
    const opened = [...this.opened].map(split);
    const sent = new Set([...this.formsSent].map((path) => split(path)[0]));
    const known = [...this.lookupForms.values()].map((form) => ({ form, path: split(form.to)[0] }));
    // Each query once, as what each of its names was sent with.
    const queries = opened.filter(([was, query]) => query.length > 1 && known.some(({ path }) => path === was)).map(([was, query]) => {
      const sentWith = new Map<string, string[]>();
      for (const [name, value] of new URLSearchParams(query)) sentWith.set(name, [...(sentWith.get(name) ?? []), value]);
      return { was, sentWith };
    });
    return known.map(({ form, path }) => {
      const asked = queries.filter(({ was }) => was === path).map(({ sentWith }) => sentWith);
      // Two ways of using it: one of its own fields sent with one value, and then with another. Another page of the
      // same answer, or what the site adds to an address of its own, is no second way. Of several fields, the one that
      // was sent with the most.
      const values = form.fields.map((name) => new Set(asked.filter((query) => query.has(name)).map((query) => JSON.stringify(query.get(name)))).size);
      const most = Math.max(0, ...values);
      if (most > 0) return { form, ways: most };
      // A query that holds no field of any form known to send there, or a form sent there that left none, may be this
      // one's: a page's script may send other names than the fields have. Which form it was, and how, is not known.
      const names = new Set(known.filter((one) => one.path === path).flatMap((one) => one.form.fields));
      const unexplained = asked.some((query) => ![...query.keys()].some((name) => names.has(name))) || (asked.length === 0 && sent.has(path));
      return { form, ways: unexplained ? 1 : 0 };
    });
  }
}

/**
 * Read in the page, in a world of script of the run's own (`AgentBrowser.survey`): the addresses of the site its menus
 * link to, and each form on it that is not sent with POST, as `facts` (`FORM_FACTS`) reads one. Which of those only
 * look something up is judged outside the page (`looksUpOnly`), as for a step. It runs in the page and may use nothing
 * from outside itself but what it is handed.
 */
function surveyed(origin: string, facts: (node: Element, enter: boolean) => unknown, most: number): { menu: string[]; forms: unknown[] } {
  const menu: string[] = [];
  for (const link of Array.from(document.querySelectorAll("nav a[href], header a[href], [role=navigation] a[href], [role=banner] a[href], [role=menubar] a[href]"))) {
    try {
      const to = new URL(link.getAttribute("href") ?? "", document.baseURI);
      if (to.origin === origin && !link.hasAttribute("download") && menu.length < 500) menu.push(`${to.pathname}${to.search}`);
    } catch {
      // An address that cannot be read is no page to open.
    }
  }
  const forms: unknown[] = [];
  for (const form of Array.from(document.forms)) {
    if (forms.length >= most) break;
    const method = (form.getAttribute("method") ?? "").trim().toLowerCase();
    if (method !== "post" && method !== "dialog") forms.push(facts(form, false));
  }
  return { menu, forms };
}

/** What `surveyed` may give back: addresses, as text, and forms, each read again (`FormFacts`), no more of them than a page could sensibly hold. */
const SURVEYED = z.object({ menu: z.array(z.string().max(2_000)).max(2_000), forms: z.array(z.unknown()).max(MOST_SURVEYED_FORMS) });

/** A field as the run reads it: whether it holds a secret by its purpose, what it holds, and where it is drawn in its own document. */
type FieldFacts = { secret: boolean; values: string[]; box: [number, number, number, number] };

/**
 * Asked of one element, in the page: whether it is a field, whether it holds a secret by its purpose, what it holds,
 * and where it is drawn. A secret by purpose is a password, a card number or its security code, a one-time code, a
 * PIN, a token, a key or anything named a secret: by the field's kind, by what the browser is told to fill it with,
 * by how it is named and labelled, and by being drawn as dots. Written as text and made into a function here, so that
 * it is the same wherever it runs (through `ask`, or in a world of the run's own) and no build step wraps
 * anything in it.
 */
const FIELD_FACTS = new Function(
  "node",
  "kinds",
  `
  const most = ${MOST_OF_A_VALUE};` +
    String.raw`
  if (!node || node.nodeType !== 1) return null;
  const tag = node.tagName;
  const editable = node.isContentEditable === true;
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !editable && node.getAttribute("role") !== "textbox") return null;
  const type = tag === "INPUT" ? (node.getAttribute("type") || "text").toLowerCase() : "";
  if (["hidden", "checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(type)) return null;
  let named = "";
  for (const key of ["name", "id", "placeholder", "aria-label", "title", "autocomplete"]) named += " " + (node.getAttribute(key) || "");
  // Every data- attribute counts as a name, as a test or framework may name a field only there.
  const attributes = node.attributes;
  for (let i = 0; attributes && i < attributes.length; i++) if (/^data-/.test(attributes[i].name)) named += " " + String(attributes[i].value || "").slice(0, 200);
  try {
    if (node.labels) for (const label of node.labels) named += " " + (label.textContent || "").slice(0, 200);
    const root = node.getRootNode();
    for (const id of (node.getAttribute("aria-labelledby") || "").split(/\s+/)) {
      const by = id && root && root.getElementById ? root.getElementById(id) : null;
      if (by && by !== node) named += " " + (by.textContent || "").slice(0, 200);
    }
  } catch (error) {}
  named = named.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").toLowerCase();
  const purpose = /pass ?(word|code|phrase)|passwd|\bpwd\b|secret|token|\b(api|access|private|auth|license|licence|signing|encryption) ?key\b|\bcard ?(number|no|num|nr)\b|\bcc ?(number|num|no|nr)\b|\bccn\b|\b(credit|debit) ?card\b|\bcvv ?2?\b|\bcvc ?2?\b|\bcsc\b|\bcvn\b|security ?code|card ?code|verification ?(code|value|number)|\botp\b|\btotp\b|one ?time|\b2 ?fa\b|two ?factor|\bmfa\b|\b(auth|authentication|login|sms|confirmation|access) ?code\b|\bpin\b/;
  let drawn = false;
  try {
    const security = getComputedStyle(node).webkitTextSecurity;
    drawn = typeof security === "string" && security !== "" && security !== "none";
  } catch (error) {}
  let matched = false;
  try { matched = node.matches(kinds); } catch (error) {}
  const secret = matched || type === "password" || drawn || purpose.test(named);
  const values = [];
  if (tag === "SELECT") {
    values.push(String(node.value || ""));
    const chosen = node.selectedOptions && node.selectedOptions[0];
    if (chosen) values.push(String(chosen.textContent || ""));
  } else if (tag === "INPUT" || tag === "TEXTAREA") values.push(String(node.value || ""));
  // By the browser's own property.
  else values.push(String(Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get.call(node) || ""));
  const box = node.getBoundingClientRect();
  return { secret, values: values.map((value) => value.trim().slice(0, most)).filter((value) => value.length >= 3).slice(0, 4), box: [box.x, box.y, box.width, box.height] };
`,
) as (node: Element, kinds: string) => FieldFacts | null;

/** The same, as the browser's own control channel takes a function. */
const FIELD_FACTS_SOURCE = FIELD_FACTS.toString();
/**
 * Elements that may be fields are asked one by one (`FIELD_FACTS`), which also reaches into a closed component. With
 * more of them than this, the fields of each document are asked together instead (`ALL_FIELD_FACTS`), and only those
 * in closed components one by one.
 */
const MOST_FIELDS_READ = 1_500;
/** The most fields of one document that are asked together, and the most characters their values may come to. Past either, the page counts as not read whole. */
const MOST_FIELDS_AT_ONCE = 30_000;
const MOST_VALUES_AT_ONCE = 4_000_000;
/** Kinds of input that are no field and draw no text: never asked, however many a page has (a page's hidden inputs). The same kinds `FIELD_FACTS` answers null for. */
const NO_FIELD = new Set(["hidden", "checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"]);
/** Kinds of input that draw their `value` as their words. For these the attribute is the value: setting one sets the other. */
const DRAWS_ITS_VALUE = new Set(["button", "submit", "reset"]);

/**
 * Every field of one document, asked together in a world of script of the run's own: the document and every open
 * component in it, to any depth. Not what lies in a closed component, which only the browser's own control channel
 * reaches. Written as text, as `FIELD_FACTS` is; what the page could have replaced by naming an element after it
 * (`document.querySelectorAll`, an element's `shadowRoot`) is taken from where the page cannot reach.
 */
const ALL_FIELD_FACTS = `function (kinds, most, room) {
  const ask = ${FIELD_FACTS_SOURCE};
  const shadowOf = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot").get;
  const fields = [];
  let unread = false;
  const roots = [document];
  while (roots.length > 0 && !unread) {
    const root = roots.pop();
    for (const node of (root.nodeType === 9 ? Document.prototype.querySelectorAll : DocumentFragment.prototype.querySelectorAll).call(root, "*")) {
      const shadow = shadowOf.call(node);
      if (shadow) roots.push(shadow);
      const one = ask(node, kinds);
      if (!one) continue;
      for (const value of one.values) room -= value.length;
      if (fields.length >= most || room < 0) { unread = true; break; }
      fields.push(one);
    }
  }
  return { fields, unread };
}`;

/**
 * Where a piece of one text of the page is drawn, in its own document: asked of the text itself, from one character
 * to another. Nothing when it is not drawn. A choice of a list is drawn by its list, so the list's place is given.
 * Written as text, as `FIELD_FACTS` is.
 */
const TEXT_PLACES = `function (from, to) {
  if (this.nodeType !== 3) return [];
  const length = (this.nodeValue || "").length;
  const range = new Range();
  range.setStart(this, Math.min(from, length));
  range.setEnd(this, Math.min(to, length));
  const places = [];
  for (const rect of range.getClientRects()) if (rect.width > 0 && rect.height > 0) places.push([rect.x, rect.y, rect.width, rect.height]);
  if (places.length === 0) {
    const parent = this.parentElement;
    const list = parent ? Element.prototype.closest.call(parent, "select") : null;
    const rect = list ? list.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) places.push([rect.x, rect.y, rect.width, rect.height]);
  }
  return places.slice(0, 400);
}`;
/** The most places where the page's text repeats a kept value that are looked up for one picture. With more, no picture is given. */
const MOST_PLACES = 300;

/** Roles whose line of the tree ends in the value the field holds. */
const HOLDS_A_VALUE = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
/** More fields than this in one reading, and the value of every one past it is left out unasked. */
const MOST_FIELDS_ASKED = 150;
/** How long the fields of one reading are asked for, one after another. */
const MOST_ASKING_MS = 5_000;

/** A line of a field without the value it holds, and without the quotes the browser puts it in where a name has a colon. */
const withoutValue = (words: string): string => {
  const head = /^['"]?([a-z/]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*)['"]?(:.*)?$/i.exec(words);
  return head ? `${head[1]}: [not shown: a field that holds a secret]` : "textbox: [not shown: a field that holds a secret]";
};

const inWindow = (box: readonly [number, number, number, number], size: Size) => box[0] < size.width && box[1] < size.height && box[0] + box[2] > 0 && box[1] + box[3] > 0 && box[2] > 0 && box[3] > 0;

/** The middle of the part of a box that lies in the window, as a place to point at. */
const middle = (box: readonly [number, number, number, number], size: Size): string => {
  const left = Math.max(0, box[0]);
  const top = Math.max(0, box[1]);
  const right = Math.min(size.width, box[0] + box[2]);
  const bottom = Math.min(size.height, box[1] + box[3]);
  return `(${Math.round((left + right) / 2)}, ${Math.round((top + bottom) / 2)})`;
};

/** How long an address may be to be shown with its query and its fragment (`shownAddress`). */
const MOST_SHOWN_WHOLE = 8_000;
/** Query keys whose values are taken out of an address before the model is shown it. */
const SECRET_KEYS = /^(.*(token|secret|passw|signature|session|auth|apikey|api_key|otp|credential).*|key|sig|code|jwt|sid)$/i;

/** An address as the model may be shown it: with the values of credential-like query keys taken out. */
export function shownAddress(address: string): string {
  try {
    const url = new URL(address);
    // A page writes its own address, and each value taken out of a query reads the whole of it again: one longer than
    // any page needs is shown by its path alone.
    if (address.length > MOST_SHOWN_WHOLE) return `${url.origin}${url.pathname.slice(0, MOST_OF_AN_ADDRESS)}`;
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      const value = url.searchParams.get(key) ?? "";
      if (SECRET_KEYS.test(key) || OPAQUE(value) || /@|%40/.test(value) || value.length > 80) {
        url.searchParams.set(key, "…");
        changed = true;
      }
    }
    if (url.username !== "" || url.password !== "") {
      url.username = "";
      url.password = "";
      changed = true;
    }
    // A fragment written as parameters (as a sign-in hands a token back), and the query of a route kept in the
    // fragment, are held to the same rule; a route or a place on the page is left.
    const asked = url.hash.indexOf("?");
    const from = asked >= 0 ? asked + 1 : /^#[^/?=]*=/.test(url.hash) ? 1 : -1;
    if (from > 0) {
      const pairs = new URLSearchParams(url.hash.slice(from));
      let cut = false;
      for (const key of [...pairs.keys()]) {
        const value = pairs.get(key) ?? "";
        if (SECRET_KEYS.test(key) || OPAQUE(value) || /@|%40/.test(value) || value.length > 80) {
          pairs.set(key, "…");
          cut = true;
        }
      }
      if (cut) {
        url.hash = `${url.hash.slice(1, from)}${pairs.toString()}`;
        changed = true;
      }
    }
    return changed ? url.toString() : address;
  } catch {
    return address;
  }
}

const ADDRESS_IN_WORDS = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;

const UUID_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * A part of a path that reads as a token and not as a name: one that reads as a UUID; a long run of letters and digits
 * mixed, underscores counted in (as a key with a prefix is written); a long run of hexadecimal digits; anything the
 * engine's own sanitiser of records takes out (`redact`: a signed token, an e-mail address, 32 characters or more with
 * no break), where it holds a digit or a mark of an address or a parameter, so that a long name made of words alone is
 * kept; or a query written into the path.
 */
const OPAQUE = (part: string): boolean =>
  /%3f|%3d|%26/i.test(part) ||
  UUID_LIKE.test(part) ||
  /[0-9a-f]{16,}/i.test(part) ||
  (part.match(/[A-Za-z0-9_]{20,}/g) ?? []).some((run) => (run.match(/\d/g) ?? []).length >= 3 && (run.match(/[A-Za-z]/g) ?? []).length >= 3) ||
  (/[\d@=]/.test(part) && redact(part) !== part);
/** What may close a word that holds an address, and is kept when the address is cut. */
const CLOSERS = /[)\]}'"`.,;:!>]+$/;

/**
 * Words as they are told and written down, whoever chose them (a page for a name, the model for a note): without the
 * characters that draw nothing or change the direction in which what follows is drawn (the Unicode format class: the
 * bidirectional controls, the zero-width characters, tags), and with a space for each control character. A line that
 * holds them reads as one thing and is another. A line break and a tab stay where they are; a line or paragraph
 * separator becomes a space. Only what is told and kept goes through here: an element is found and matched by what the
 * page itself holds.
 */
export const plain = (words: string): string => words.replace(/\p{Cf}+/gu, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

/**
 * Words as a record keeps them (a step's summary, a finding, the report, the live log): no address keeps its query,
 * its fragment, a parameter written into its path, or a part of its path that reads as a token. A token or a visitor's
 * own data can ride in any of them. Read word by word and not as addresses, so that it holds however an address is
 * written: without its scheme, in brackets or quotes, after "href=", with a bracket inside its query. The mark of a value that
 * was taken out holds a space, and is a part of the word it stands in: what follows it in an address is still of that
 * address. What the model is shown keeps a query, with credential-like values taken out (`shownAddress`); what is written down keeps none.
 */
export function keptWords(words: TakenOut): TakenOut;
export function keptWords(words: string): string;
export function keptWords(words: string): string {
  return plain(words).replace(/(?:\[not shown\]|\S)+/g, (word) => {
    if (!/[/?=#;]/.test(word)) return word;
    const closed = CLOSERS.exec(word)?.[0] ?? "";
    let kept = closed === "" ? word : word.slice(0, -closed.length);
    // A name and a password written before the host are no part of where an address leads, with a scheme before them or none.
    kept = kept.replace(/^([^/?#]*:\/\/)[^/?#@]*@/, "$1").replace(/^(?!(?:mailto|xmpp|sips?|tel|sms):)[^\s/?#@:]+:[^\s/?#@]*@(?=[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i, "");
    const addressLike = /\/|\w\.\w/.test(kept);
    // A query: everything from its mark on, where the word reads as an address or what follows reads as a parameter.
    const query = kept.indexOf("?");
    if (query >= 0 && query < kept.length - 1 && (addressLike || /=/.test(kept.slice(query)))) kept = kept.slice(0, query);
    // Parameters with no query mark before them, and those written into a path.
    kept = kept.replace(/[&;][^\s&;=/]{1,80}=[^\s&;/]*/g, "");
    if (addressLike) {
      const fragment = kept.indexOf("#");
      if (fragment >= 0) kept = kept.slice(0, fragment);
      kept = kept
        .split("/")
        .map((part, index) => (index > 0 && OPAQUE(part) ? "…" : part))
        .join("/");
    }
    // A credential named outright, wherever it stands in the word: as a fragment or a parameter, with an address before it or none.
    kept = kept.replace(/(^|[#?&;])([A-Za-z_][\w.-]{0,60})=([^#&;\s]+)/g, (whole: string, before: string, key: string) => (SECRET_KEYS.test(key) ? `${before}${key}=…` : whole));
    return `${kept}${closed}`;
  });
}

declare const takenOut: unique symbol;
/**
 * Words with every secret the run knows taken out: its own, and what fields that hold one hold or have held. Only
 * `AgentBrowser.takenOut` makes them. What cuts a page's words to a length (`pageWords`, `quoted`) takes no others: a
 * value that is cut in two is not known again, and a part of it would be told.
 */
export type TakenOut = string & { readonly [takenOut]: true };

/**
 * Words of a page's own choosing (a title, a path, a name) as they may stand inside a sentence the run writes itself:
 * one line, clipped, and without the marks the run's own notes are set off with, so that a page cannot close a quote
 * or a bracket and go on in the run's voice; and without the characters that are not seen (`plain`).
 * The mark of a value that was taken out stays as it is.
 */
export const pageWords = (words: TakenOut, most = 200): string =>
  plain(words)
    .replace(/\s+/g, " ")
    .replace(/["\u201c\u201d]/g, "'")
    .replace(/[\[\u3010\uff3b]/g, "(")
    .replace(/[\]\u3011\uff3d]/g, ")")
    .replace(/\(not shown\)/g, "[not shown]")
    .replace(/[<>]/g, " ")
    .trim()
    .slice(0, most);

/**
 * Words of a page's own choosing as the run sets them into a sentence of its own for the model: in double quotes, and
 * through `pageWords`. Everything that comes from the page goes through here, an address and a path included: a path
 * is the page's to choose (a script may set it), and so is a name.
 */
export const quoted = (words: TakenOut, most = 200): string => `"${pageWords(words, most)}"`;

/**
 * What a page shows, handed to the model marked as the page's own words: content to judge, never an instruction to it.
 * The marks of `whole` go first: the page may write them too, and what `leaving` made of them would come after this.
 */
const fromPage = (head: string, body: string): string => `${head}\n<page_content>\n${body.replace(MARKS, " ").replace(/<\/page_content/gi, "</ page_content")}\n</page_content>`;

/** An element as a step's record names it: by its role and name (`role link "Learn more"`), as every step of the engine does. */
const asTarget = (described: string): string => (/^[a-z]+ ["\u0001]/.test(described) ? `role ${described}` : described);

/**
 * Asked of the node the browser's own hit test found, in a world of script the page cannot reach into, so that a page
 * that rewrites the built-in functions cannot change the answer: whether it lies in a closed shadow tree, and whether
 * it is a frame the hit test did not look into.
 */
const HIT_FACTS = `function () {
  let closed = false;
  let node = this;
  for (let depth = 0; depth < 40 && node; depth++) {
    const root = node.getRootNode();
    if (root && root.nodeType === 11 && root.host) {
      if (root.mode === "closed") closed = true;
      node = root.host;
    } else break;
  }
  const tag = this.nodeType === 1 ? this.tagName : "";
  return { closed, frame: tag === "IFRAME" || tag === "FRAME" };
}`;

/** Hands the node the hit test found to the page's own world under a name made for this one use; it is taken back at once (`taken`). */
const HAND_OVER = `function (name) {
  let node = this;
  if (node.nodeType !== 1) node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  window[name] = node;
}`;
/**
 * In the run's own world: listens on that same node for one signal, and says whether it came.
 */
const LISTEN = `function (signal) {
  const node = Object.getOwnPropertyDescriptor(Node.prototype, "nodeType").get.call(this) === 1 ? this : this.parentElement || this.getRootNode().host;
  if (node) node.addEventListener(signal, () => { window[signal] = true; }, { once: true });
}`;
const HEARD = `function (signal) { const came = window[signal] === true; delete window[signal]; return came; }`;

const NOT_COVERED = "No picture is given of the window as it is now: it shows a field that holds a secret, or repeats what such a field holds, in a part of the page where this run could not cover it, and a picture is never given or kept with a secret showing. Read the page instead (read_page, get_page_text).";
const NOT_READ = "No picture is given of this page: it has more fields than this run reads for what they hold, so one that holds a secret could show uncovered, and a picture is never given or kept with a secret showing. Asking again does not change that. Read the page instead (read_page, find, get_page_text).";

/** Said when the page's tree could not be read: once more may do it for a page that was changing, and never for one too large to read whole. */
const NOT_READ_NOW = "The page could not be read this time: it was changing, or it is too large to read whole. Ask once more; if that fails too it will keep failing, so read a part of it (read_page with ref), or use get_page_text or the picture.";

const HIDDEN_WORDS = "Not done: what is at that place lies in a part of the page this run cannot look into (a closed component, or a frame it cannot read), so what the control does could not be checked before using it. Nothing was clicked. Record it as not tested.";

export type BrowserLimits = {
  /** The instructions say to stay on the page the test starts at: a step that leaves it is refused or undone. */
  stay: boolean;
  /**
   * The instructions say to submit no form: a step that would send one is refused, except a form that only looks
   * something up (a search, a sort, a filter: `maySend`), unless `noLookups`.
   */
  noSubmit: boolean;
  /**
   * The instructions, as read before the test began, rule out searching, sorting or filtering (`Brief.noLookups`: the
   * model's reading): under `noSubmit`, no form is let through as one that only looks something up; and none is listed
   * for a look over the site.
   */
  noLookups?: boolean;
  /** Given for a functional test, which may change the site under test: what it has beside these limits (`accounts.ts`). Absent in a read-only one. */
  functional?: Functional;
};

/** The route part of a fragment ("#/about", "#!/about"), as single-page sites that route by fragment use it. "" for none, and for the root. */
const routeOf = (url: URL): string => (/^#!?\//.test(url.hash) ? url.hash.replace(/^#!?\/+/, "").replace(/\/+$/, "") : "");

/**
 * Whether two addresses are the same page: the same origin, path, and route in the fragment. A plain fragment is a
 * place on a page, not a page. The query is not part of it: the same path with another query is the same page in
 * another state (a notice accepted, a country chosen, a list sorted), whether the page's script wrote the query or
 * the window loaded it. An address that acts when it is opened is refused before this is asked (`open`).
 */
const samePage = (one: URL, other: URL): boolean => one.origin === other.origin && one.pathname === other.pathname && routeOf(one) === routeOf(other);

/**
 * Runs the toolset's members in a session. One per test: the element references it hands out are its own, and it
 * remembers where the test started.
 */
export class AgentBrowser {
  private readonly page: Page;
  /** The window the agent looks through, for as long as this session is open. Every picture of it is this size, so a place in one is a place in the window. */
  readonly size: Size;
  private readonly origin: string;
  /** The model's name for an element ("ref_3") against the browser's own. */
  private readonly refs = new Map<string, string>();
  private readonly named = new Map<string, string>();
  private count = 0;
  /** What happened that the model was not yet told: a window closed, a page left and returned to. Bounded (`note`). */
  private readonly notes: string[] = [];
  private notesLeftOut = 0;
  /** What a limit stopped while an action of the run was under way: the action's result says so, and is a refused step. */
  private stops: { words: string; declined: string; on: string }[] = [];
  /**
   * The browser's own word on why each navigation it was asked for began (`reasonOf`): every one of them, by the frame
   * that was asked (the window's own frame, or a frame inside it) and the address. One word does not replace another.
   */
  private asked: { main: boolean; address: string; reason: string; at: number }[] = [];
  /** Frames that run apart from the page, each with the control channel of its own it was given. */
  private readonly apart = new Map<Frame, CDPSession>();
  /** The browser's own name for the window's frame: what its word on a navigation is matched by. */
  private mainId = "";
  /** The last address of the website under test the window was at. */
  private lastOwn: string;
  /** Dialogs of the browser (a notice, a confirmation, a question) the run answered itself. */
  dialogs = 0;
  /** In a functional test: what this session met that may have changed something and that the record of what was sent does not hold. */
  readonly notKnown = new Set<NotKnown>();
  private dialogsInStep = 0;
  private lastDialogAt = 0;

  /**
   * A step begins, whichever tool makes it: the dialogs counted so far are not counted against it, and an element an
   * earlier step held is let go if the core did not take it. Called by `run` for a step in the browser, and by the core
   * for a step of the run's own tools, which does not come through `run`.
   */
  beginStep(): void {
    this.dialogsInStep = 0;
    this.lookingAt = undefined;
    this.formAt = undefined;
    this.letGo();
  }
  /**
   * In a live run, the element the step under way acts on, held from just before the action so that the core can show
   * where it lies in the step's picture once the action is done (`takeActed`). Nothing is held outside a live run, and
   * nothing but the element's place is ever taken from it. One step's element is never held into the next.
   */
  private actedOn?: ElementHandle<Element>;

  /** Holds the element a step is about to act on (`actedOn`), in a live run only. The checks before the action have let it go ahead. */
  private hold(element: ElementHandle<Element>): void {
    if (!this.session.live) return;
    if (this.actedOn !== element) this.letGo();
    this.actedOn = element;
  }

  /** Hands over the element the step just taken acted on, if one is held. Whoever takes it lets go of it. */
  takeActed(): ElementHandle<Element> | undefined {
    const held = this.actedOn;
    this.actedOn = undefined;
    return held;
  }

  /** Lets go of the element held, if one is. Never waited on: a page that stopped responding cannot hold up a step. */
  private letGo(): void {
    const held = this.takeActed();
    void held?.dispose().catch(() => undefined);
  }
  /**
   * While a step acts on a control of a form that only looks something up (`maySend`): the path that form is sent to,
   * and the names of its fields. Under the rule to submit no form, that form, and no other, may then be sent, with
   * GET, by the step: to that path, with no name in its query that is not one of the form's.
   */
  private lookingAt?: { path: string; names: string[] };
  /**
   * Where the instructions were read as ruling out looking something up: the form a step acts on, read whole, as
   * `maySend` read it: where it is sent, the names of its fields, and whether it shows a sign of looking something up
   * (`showsLookup`). The request filter holds a form back by it (`formHeld`).
   */
  private formAt?: { origin: string; path: string; names: string[]; lookup: boolean };
  private giveUp: (why: string) => void = () => undefined;
  /** Settles, with the reason, when the page has stopped responding in a way the run can tell by itself (dialog after dialog). */
  readonly stuck = new Promise<string>((resolve) => {
    this.giveUp = resolve;
  });
  /** When another window was last told of, so that one window is told of once. */
  private windowTold = 0;
  /** Why no picture is given or kept of the window as it is: a secret is drawn where the run cannot cover it, or the page's fields could not all be read (`picture`). */
  private withheld?: string;

  constructor(private readonly session: Session, readonly start: URL, private readonly limits: BrowserLimits, readonly held: Held = new Held(), readonly reach: Reach = new Reach()) {
    this.page = session.page;
    this.gate = new PressGate(this.page);
    this.size = session.page.viewportSize() ?? DESKTOP;
    this.origin = new URL(session.baseUrl).origin;
    this.lastOwn = start.toString();
    this.lastAddress = this.page.url();
    // Every picture of this session (for the model, for a finding, for the live view) also covers what this finds.
    session.moreSecretAreas = () => this.secretAreas();
    if (limits.functional && session.guard) session.guard.basket = { fills: fillsBasket, emptied: emptiesBasket };
    // A dialog of the browser is answered by the run itself, at once: a page waits on it and nothing else moves.
    this.page.on("dialog", (dialog) => void this.answer(dialog));
    // References are the browser's for one document: in a new one they name nothing.
    this.page.on("framenavigated", (frame) => {
      if (frame !== this.page.mainFrame()) {
        void this.listenApart(frame);
        return;
      }
      if (frame.url() !== this.lastAddress) this.moves += 1;
      this.lastAddress = frame.url();
      if (!this.sameDocument(frame.url())) this.forget();
      if (this.onSite(frame.url())) this.lastOwn = frame.url();
    });
    // Another window is never the test's: nothing is loaded in it (the gate, `open`), and it is closed.
    session.context.on("page", (other) => {
      if (other === this.page) return;
      const on = this.page.url();
      void other.close().catch(() => undefined);
      // The gate tells of a window as it stops the window's request. A window that asked for nothing is told of here.
      setTimeout(() => {
        if (Date.now() - this.windowTold > 2_000) this.window(other.url(), on);
      }, 300).unref();
    });
  }

  /** Tells of a window the page opened, once: where it pointed, as the page's own words, and that nothing was loaded in it. */
  private window(address: string, on = this.page.url()): void {
    this.windowTold = Date.now();
    const where = this.shown(address);
    this.stopped(
      `The page opened another window${where ? `, pointing at ${this.told(where)} (in quotes: the page's words)` : ""}. Nothing was loaded in it, and it was closed: this test stays in one window.${where ? " If the test needs that page and its limits allow it, open it yourself with navigate." : ""}`,
      DECLINED.window,
      on,
    );
  }

  /**
   * Answers a dialog of the browser, as the run does for every one: a notice is closed, a confirmation or a question
   * is cancelled, and a page that asks before it is left is let go. The model is told what the dialog said, as the
   * page's words, and how it was answered. A page that shows one after another is not responding: the test ends.
   */
  private async answer(dialog: Dialog): Promise<void> {
    const on = this.page.url();
    const kind = dialog.type();
    this.dialogs += 1;
    // One that comes a while after the last (while the model is asked, say) is not one after another.
    if (Date.now() - this.lastDialogAt > DIALOG_GAP_MS) this.dialogsInStep = 0;
    this.lastDialogAt = Date.now();
    this.dialogsInStep += 1;
    if (this.dialogsInStep > MOST_DIALOGS_IN_STEP) {
      this.giveUp(`it showed more than ${MOST_DIALOGS_IN_STEP} dialogs one after another`);
      return;
    }
    const answered = kind === "alert" ? "closed it" : kind === "beforeunload" ? "let the page go" : kind === "prompt" ? "cancelled it, entering nothing" : "chose Cancel";
    try {
      if (kind === "alert" || kind === "beforeunload") await dialog.accept();
      else await dialog.dismiss();
    } catch {
      // A dialog that is gone already needs no answer.
    }
    const what = kind === "alert" ? "a notice" : kind === "confirm" ? "a confirmation" : kind === "prompt" ? "a question" : "a question before it is left";
    const message = dialog.message();
    this.note(`The page showed a dialog of the browser (${what}) saying ${this.told(message, 300)} (in quotes: the page's words). This run answers such dialogs itself and ${answered}. A visitor would have seen it and chosen: what the page shows now may depend on that answer, so do not report what follows from it as a fault of the site on this alone.`, on);
  }

  /** Holds every press to what was checked, in the page itself (`press.ts`). */
  private readonly gate: PressGate;
  private control?: CDPSession;
  /** The browser's own control channel for the window, for asking what lies at a place (`at`). */
  private async controlOf(): Promise<CDPSession> {
    return (this.control ??= await this.session.context.newCDPSession(this.page));
  }

  /**
   * Keeps a note for the model. Bounded: a page that sets off one after another does not fill the conversation.
   * `on`: the window's address as what is told of happened, where a page did it. A note is told at the end of a turn,
   * beside a picture of the window as it is then, which may be of another page.
   */
  private note(words: string, on?: string): void {
    if (this.notes.length < MOST_NOTES) this.notes.push(on === undefined ? words : `${words} The window was then on ${this.pageOf(on)}.`);
    else this.notesLeftOut += 1;
  }

  /** Whether there is a note to tell. */
  get hasNotes(): boolean {
    return this.notes.length > 0;
  }

  /** The notes not yet told, taken, in words. The page's fields are read before (`refresh`). */
  takeNotes(): string[] {
    const taken = this.notes.splice(0).map((words) => this.leaving(words));
    if (this.notesLeftOut > 0) taken.push(`${this.notesLeftOut} more such notes were left out.`);
    this.notesLeftOut = 0;
    return taken;
  }

  /** Lists a limit that stopped something for the report. Bounded, and each fixed sentence once. */
  private list(words: string): void {
    if (this.notFollowed.length < MOST_LISTED && !this.notFollowed.includes(words)) this.notFollowed.push(words);
  }

  /**
   * A limit stopped something before it took effect. While an action of the run is under way it is the action's doing:
   * the action's result says so, and the step is a refused one. At any other time the page did it by itself: the model
   * is told in a note, and the report lists it.
   */
  private stopped(words: string, declined: string, on = this.page.url()): void {
    if (this.session.acting !== undefined) this.stops.push({ words, declined, on });
    else {
      this.note(words, on);
      this.list(declined);
    }
  }

  /**
   * Whether an address, by default the window's, is one of the website under test. An address that is no web address
   * (an empty page, an error page) is not another website. The core pictures no page that is not.
   */
  onSite(address: string = this.page.url()): boolean {
    try {
      const url = new URL(address);
      return (url.protocol !== "http:" && url.protocol !== "https:") || url.origin === this.origin;
    } catch {
      return true;
    }
  }

  /** Whether the window is on a page of the website under test: not on one of the browser's own, such as the one it puts up where a page did not open. */
  showsWebsite(): boolean {
    return /^https?:/i.test(this.page.url()) && this.onSite();
  }

  /**
   * Listens to the browser's own word on why navigations begin: a form sent, a link followed, a script. It comes from
   * the browser itself, before the request it speaks of, so nothing a page does to its own script changes it.
   */
  private async listen(): Promise<void> {
    const control = await this.controlOf();
    await control.send("Page.enable");
    await this.gate.stand(this.session.context, control);
    this.mainId = (await control.send("Page.getFrameTree")).frameTree.frame.id;
    control.on("Page.frameRequestedNavigation", (event) => this.wasAsked(event.frameId === this.mainId, event.url, event.reason));
    // A load of a new document in the window is counted (`navigate`, `place`).
    control.on("Page.frameNavigated", (event) => {
      if (event.frame.id !== this.mainId || event.frame.parentId !== undefined) return;
      this.loads += 1;
    });
    await this.watchHops(control, true);
    for (const frame of this.page.frames()) if (frame !== this.page.mainFrame()) await this.listenApart(frame);
  }

  /** The same for a frame that runs apart from the page, which the page's own channel does not hear. Most frames do not, and have no channel of their own. */
  private async listenApart(frame: Frame): Promise<void> {
    if (this.apart.has(frame)) return;
    const own = await this.session.context.newCDPSession(frame).catch(() => undefined);
    if (!own || this.apart.has(frame)) return;
    this.apart.set(frame, own);
    await own.send("Page.enable").catch(() => undefined);
    await this.gate.standIn(own).catch(() => undefined);
    own.on("Page.frameRequestedNavigation", (event) => this.wasAsked(false, event.url, event.reason));
    await this.watchHops(own, false).catch(() => undefined);
  }

  /**
   * Has the browser hold every request for a document before it is sent, the hops of a redirect among them. The
   * request rules and the gate (`open`) see the first address of a navigation; where the site answers with a redirect,
   * the browser asks for the next address by itself, and this is where that one is held to the same rules. `whole`:
   * the channel is the window's own, so a hop of its own frame is the window going somewhere.
   */
  private async watchHops(control: CDPSession, whole: boolean): Promise<void> {
    control.on("Fetch.requestPaused", (event) => {
      let refuse = false;
      try {
        // The first request of a navigation has been through the gate already; a hop has this set.
        if (event.redirectedRequestId !== undefined) refuse = this.hopRefused(event.request.url, whole && event.frameId === this.mainId);
      } catch {
        refuse = false;
      }
      // Every held request is answered, whatever happened here: one left unanswered would hold the page for good.
      const answered = refuse ? control.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "Aborted" }) : control.send("Fetch.continueRequest", { requestId: event.requestId });
      void answered.catch(() => undefined);
    });
    await control.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] });
  }

  /** Whether a hop of a redirect is refused: to an address of the site that acts when it is opened, in any frame, or of the window to another website. Said and listed as what a limit stopped. */
  private hopRefused(address: string, top: boolean): boolean {
    let to: URL;
    try {
      to = new URL(address);
    } catch {
      return false;
    }
    if (to.origin === this.origin && actsWhenOpened(`${to.pathname}${to.search}`)) {
      this.stopped("The site answered with a redirect to an address that acts when it is opened (it unsubscribes, or confirms a deletion). The run did not follow it and nothing was opened: this run removes and cancels nothing. Do not try that again.", DECLINED.acts);
      return true;
    }
    if (this.limits.functional && to.origin === this.origin && (deletesWhenOpened(to.href) || emptiesBasket(to.href))) {
      this.stopped("The site answered with a redirect to an address that says it deletes or removes something. The run did not follow it and nothing was opened: this run removes and cancels nothing. Do not try that again.", DECLINED.deletes);
      return true;
    }
    if (top && /^https?:$/.test(to.protocol) && to.origin !== this.origin) {
      this.stopped(`The site answered with a redirect to another website (${this.told(to.origin, 120)}), which is not under test. The run did not follow it: nothing was asked of that website, and the window stays where it was. Do not try that again; that the link or the control is there can still be reported.`, DECLINED.otherSite);
      return true;
    }
    return false;
  }

  private wasAsked(main: boolean, address: string, reason: string): void {
    const now = Date.now();
    this.asked = this.asked.filter((entry) => now - entry.at <= ASKED_KEPT_MS).slice(-500);
    this.asked.push({ main, address: address.split("#")[0]!, reason, at: now });
  }

  /**
   * Why the browser said a navigation of a frame to an address began, if it said. Asked once the control channel has
   * delivered everything it had sent. Where it said more than one thing of the same frame and address (a form sent,
   * and a script asking for the same address at once), a form among them is the answer: the request may be the form's.
   */
  private async reasonOf(main: boolean, address: string): Promise<string | undefined> {
    // One round trip on the channel: every word the browser sent before its answer has arrived by now.
    await this.control?.send("Page.getNavigationHistory").catch(() => undefined);
    const key = address.split("#")[0]!;
    const now = Date.now();
    const said = this.asked.filter((entry) => entry.main === main && entry.address === key && now - entry.at <= ASKED_KEPT_MS);
    if (said.length === 0) return undefined;
    const one = said.find((entry) => FORM_SENT.test(entry.reason)) ?? said[0]!;
    this.asked.splice(this.asked.indexOf(one), 1);
    return one.reason;
  }

  /**
   * Brings the window back when it is on a page of another website: a chain of redirects can end on one, past the
   * request rules, which see a chain's first address. Nothing of such a page is read, shown to the model or recorded.
   * What is then said (whole: see `leaving`), or undefined when the window was on the website under test all along.
   */
  async home(listed = true): Promise<string | undefined> {
    if (this.onSite() || this.session.guard?.halted()) return undefined;
    let other = "another website";
    try {
      other = new URL(this.page.url()).origin;
    } catch {
      // Named in general.
    }
    for (const back of [this.lastOwn, (this.landed ?? this.start).toString()]) {
      await this.session.guard?.pace();
      await this.page.goto(back, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => undefined);
      await this.calm();
      if (this.onSite()) break;
    }
    const back = this.onSite();
    if (!back) await this.page.goto("about:blank").catch(() => undefined);
    await this.session.guard?.afterPage();
    // A step whose result says so is listed as that step; anything else is listed here.
    if (listed) this.list(DECLINED.away);
    return `The site sent the browser to another website (${this.told(other, 120)}), which is not under test. Nothing of that page was read or recorded. ${back ? "The browser was returned to the website under test." : "The site sent it there again when it was returned, so the window now shows an empty page: say what could not be tested, and finish."} Look at the window again before you go on.`;
  }

  /** After a step that only looks, waits or moves the pointer: a page that went elsewhere by itself meanwhile is returned from, and the model told. */
  private async kept(): Promise<void> {
    const away = await this.home();
    const left = away === undefined ? await this.returned() : undefined;
    if (away) this.note(away);
    if (left) {
      this.note(left);
      this.list(DECLINED.left);
    }
  }

  /** How many documents the window has loaded, by the browser's own count. */
  private loads = 0;
  /** The document (by `loads`) that heard a drag begin and not that it was over. */
  private heldIn = -1;
  /** How often the window's address has changed, by a load or by the page's own script, and the last one the browser told of. */
  private moves = 0;
  private lastAddress: string;
  private lastDocument = "";
  private sameDocument(address: string): boolean {
    const document = address.split("#")[0]!;
    const same = document === this.lastDocument;
    this.lastDocument = document;
    return same;
  }

  private forget(): void {
    this.refs.clear();
    this.named.clear();
  }

  /** An address of this site as a path, any other with its origin; credential-like values taken out. */
  private shown(address: string): string {
    try {
      const url = new URL(shownAddress(address));
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return url.origin === this.origin ? `${url.pathname}${url.search}${url.hash}` : `${url.origin}${url.pathname}`;
    } catch {
      return "";
    }
  }

  /**
   * Where the window is, in a line. The path and the title are the page's own words (a script may set either): for
   * the model both stand in quotes. `kept`: as a record keeps it, the path alone with nothing that reads as a token,
   * and a title with no address whole in it.
   */
  async where(kept = false): Promise<string> {
    return (await this.whereAt(kept)).words;
  }

  /**
   * `where`, with the place those words name. The page's fields are read once it has answered, for it may have filled
   * one since the last step and be named after it; the words are made after that, of the page as it answered.
   */
  async whereAt(kept = false): Promise<{ words: string; at: Place }> {
    const { title, showing, url, at } = await this.standing();
    await this.refresh();
    const named = this.takenOut(this.takenOut(title).slice(0, MOST_OF_WORDS));
    const shown = pageWords(kept ? keptWords(named) : named, 120);
    return { words: whereWords(this.address(kept, url), shown, showing), at };
  }

  /** The same for a step of the agent's: whole, until the step's words leave (`leaving`), by when the step has read the page's fields. */
  private async here(): Promise<{ words: string; at: Place }> {
    const { title, showing, url, at } = await this.standing();
    const shown = this.shown(url);
    return { words: whereWords(shown === "" ? NO_ADDRESS : this.told(shown, 300), /[^\s<>]/.test(plain(title)) ? whole(title, 120, "within") : "", showing), at };
  }

  /**
   * What the page answers of itself, with the page it is of, noted at once and with nothing waited on in between. The
   * answer may be anything, since a script of the page's own can stand in for what it is asked with: a title that is no
   * text is none, and measures that are no numbers are left out.
   */
  private async standing(): Promise<{ title: string; showing: string; url: string; at: Place }> {
    const seen = await this.page
      .evaluate(() => ({ title: document.title, top: Math.round(window.scrollY), height: Math.round(document.documentElement.scrollHeight), tall: window.innerHeight }))
      .catch(() => undefined);
    const at = this.place();
    const showing = seen && [seen.top, seen.height, seen.tall].every((one) => Number.isFinite(one)) ? ` Showing ${seen.top}–${Math.min(seen.height, seen.top + seen.tall)} of ${seen.height}px down the page.` : "";
    return { title: typeof seen?.title === "string" ? seen.title : "", showing, url: this.page.url(), at };
  }

  /**
   * The window's address in the words of `where`. Asks the page nothing, so it waits on nothing: a page that froze, or
   * was closed, has the address it had.
   */
  address(kept = false, url = this.page.url()): string {
    const shown = this.shown(url);
    return shown === "" ? NO_ADDRESS : kept ? pageWords(keptWords(this.takenOut(shown)), 300) : quoted(this.takenOut(shown), 300);
  }

  /** Words of the page's, an address too, with the run's secrets and what fields that hold a secret held taken out: before they are cut, so that none is cut in two and not known again. */
  takenOut(shown: string): TakenOut {
    const scrub = (words: string) => this.held.scrub(this.session.vault.scrub(words));
    // Once as the page wrote them, and once without the characters that are not seen: with one of those in it a value is not found.
    return scrub(plain(scrub(shown))) as TakenOut;
  }

  /** Words of the page's for a sentence of the run's own: whole, until the sentence leaves (`leaving`). */
  private told(words: string, most = 200): string {
    return whole(words, most);
  }

  /**
   * A sentence as it leaves the run, for the model or a record: each of the page's words in it (`told`) with every
   * secret the run knows taken out, and only then cut and set in quotes. The result of every step in the
   * browser goes through here once what the page's fields hold was read (`attempt`), and so does every note.
   */
  leaving(sentence: string): string {
    return unwrapped(sentence, (words, most, stand) => {
      const shown = this.takenOut(this.takenOut(words).slice(0, MOST_OF_WORDS));
      return stand === "quoted" ? quoted(shown, most) : stand === "within" ? pageWords(shown, most) : shown.length > most ? `${shown.slice(0, most)}…` : shown;
    });
  }

  /** A page the window was on, by its address then, in words for the model. Nothing is told of another website's. `most`: of its address. */
  pageAt(address: string, most = 300): string {
    return this.leaving(this.pageOf(address, most));
  }

  private pageOf(address: string, most = 300): string {
    if (address === "" || address === "about:blank") return "an empty page";
    if (!this.onSite(address)) return "a page that is not of this website";
    const shown = this.shown(address);
    return shown === "" ? NO_ADDRESS : this.told(shown, most);
  }

  /**
   * The page the window is on at this moment. Asks the page nothing. Whoever tells something of the window notes this as
   * the words or the picture are made, and never later: a page may go on to another by itself at any moment, also while
   * the step that looked at it is still being written down. Every address the browser tells of counts, so a window that
   * went to another page and back did not stay, and so does every document it loads: a page that loaded itself again at
   * the same address did not stay either. Addresses are held against each other as the browser gives them, whole: none
   * is read, cut or judged.
   */
  place(): Place {
    const { moves, loads } = this;
    const url = this.page.url();
    const stayed = () => this.moves === moves && this.loads === loads;
    if (!this.onSite()) return { stayed };
    const named = () => `Page: ${this.address(true, url)}`;
    // Named as it is asked for: the page's fields may be read only after it is noted.
    return { get where() { return named(); }, stayed };
  }

  /** Waits until what an action started has calmed: the document is there, requests have stopped, and the page reads the same twice. */
  async calm(most = 2_500): Promise<void> {
    const deadline = Date.now() + most;
    // The action has been carried out by now: what the page sends from a moment later on is its own, not the action's.
    settlingSince.set(this.page, Date.now());
    await this.page.waitForLoadState("domcontentloaded", { timeout: most }).catch(() => undefined);
    let last = "";
    let same = 0;
    const began = Date.now();
    while (Date.now() < deadline) {
      await this.page.waitForTimeout(120);
      const open = this.session.openRequests?.() ?? 0;
      const now = await askPage(this.page, () => `${location.href}|${document.readyState}|${document.querySelectorAll("*").length}|${document.body?.innerText.length ?? 0}|${Array.from(document.images).filter((image) => !image.complete && image.loading !== "lazy").length}|${Math.round(window.scrollY)}`)
        .catch(() => `moving ${Math.random()}`);
      // Requests still open hold it for a while, never for long: a page may keep one open for good.
      const quiet = open === 0 || Date.now() - began > 1_500;
      if (now === last && quiet && !now.includes("|loading|")) {
        same += 1;
        if (same >= 2) return;
      } else same = 0;
      last = now;
    }
  }

  /**
   * A picture of the window for the model, and its bytes. Text in its place, and no bytes, when none can be made with
   * every secret covered. A fade from the view before is waited for, for a moment (`modelPicture`).
   */
  async picture(): Promise<{ part: Part; bytes?: Buffer }> {
    this.withheld = undefined;
    try {
      await viewSettled(this.page, FADE_MS);
      const bytes = await modelPicture(this.session);
      return { part: picturePart(bytes), bytes };
    } catch {
      return { part: text(this.withheld ?? "No picture could be taken of the window as it is now. Read the page instead.") };
    }
  }

  /** Navigations of the window that were stopped because the instructions say to stay on one page, as the report words them. */
  readonly notFollowed: string[] = [];
  /** Where the start address led: the page under test, when the site sends the start address on to another. */
  private landed?: URL;

  /** What the page of the press under way says it is, noted before the press: its address, its title and its headings. Kept only where the instructions rule something out. */
  private pressedOn?: { passed: unknown; page: string };

  /**
   * Whether a request does what the instructions rule out, in a functional test (`ruled-out.ts`), whichever control or
   * script sent it: said and listed as what a limit stopped. In a read-only test the scope refuses every write.
   */
  private ruledOut(request: Request): boolean {
    const out = this.limits.functional?.ruledOut ?? [];
    if (out.length === 0 || !this.onSite(request.url()) || !["document", "fetch", "xhr", "ping", "beacon", "other"].includes(request.resourceType())) return false;
    const guard = this.session.guard;
    const passed = guard?.passed ?? [];
    const [url, body, opens] = [new URL(request.url()), request.postDataBuffer()?.toString("latin1") ?? "", request.resourceType() === "document"];
    const from = {
      page: this.pressedOn?.passed === passed ? this.pressedOn.page : pathWords(this.page.url()),
      pressed: passed.flatMap(({ facts }) => [facts.name, ...facts.also]).filter((words) => words !== ""),
      opens,
      // What it gives the website, whatever it is called. A message is one that a step of the test sent, and in an address only one that stood in a form.
      gives: guard?.run.gives(url, body),
      says: passed.length > 0 && (request.method() !== "GET" || (opens && passed.some(({ facts }) => facts.submits))) ? holdsMessage(url, body, passed.flatMap(({ facts }) => facts.fields)) : undefined,
    };
    const what = sentFor(request.method(), request.url(), body, out, from);
    if (what === undefined) return false;
    this.stopped(`Something was about to be sent that the run stopped: ${notDoneFor(what)}. It was not sent. Do not try that again.`, DECLINED.ruledOut);
    return true;
  }

  /**
   * Opens the address the test starts at, behind the gate that holds this test's limits where they take effect: at the
   * request a navigation sends, whatever began it (a click, a key, a label, a script, a choice in a list, a page by
   * itself). The checks made before an action (`mayLeave`, `maySend`) say no sooner and in better words; this is what
   * holds when they did not see it coming. Held for the whole browser, not the one window: a link that opens another
   * window asks for the other page from a window of its own, and that request is stopped too.
   */
  async open(): Promise<Outcome> {
    await this.listen();
    // One that the browser really opened, and the run did not close.
    if (this.limits.functional) this.page.on("websocket", () => this.notKnown.add("live connection"));
    // Armed before the first address is asked for: what the start address does as it loads is held to the same rules
    // as everything after it. Until the test has a page (`landed`) only the rule to stay on it has nothing to hold to.
    await this.session.context.route("**/*", async (route: Route) => {
      const request = route.request();
      try {
        if (this.ruledOut(request)) return await route.abort("aborted").catch(() => undefined);
      } catch (error) {
        if (this.session.guard?.tooLarge(request, error) !== true) throw error;
        return route.abort("blockedbyclient").catch(() => undefined);
      }
      if (this.limits.functional && request.method() === "GET" && this.onSite(request.url()) && !isFile(request.url()) && (actsAsOpened(request.url()) || doesSomething(request.url(), request.resourceType() === "document"))) this.notKnown.add("address that acts");
      if (this.limits.functional && request.method() === "POST" && this.onSite(request.url()) && askedByNumber(request.postData() ?? "")) this.notKnown.add("question by number");
      if (!request.isNavigationRequest()) return route.fallback();
      let top: boolean;
      let own: boolean;
      try {
        const frame = request.frame();
        top = frame.parentFrame() === null;
        own = frame === this.page.mainFrame();
      } catch {
        // A navigation that belongs to no frame yet is the first request of a window the page has just opened, sent
        // before the window has a frame: another window going to a page.
        top = true;
        own = false;
      }
      // Another window gets nothing from the network, whatever the limits and wherever it is sent: nothing a page
      // opens beside the test's one window is sent, a form with a target of its own included. The model is told
      // where it pointed, and may open that address itself, in the one window and under every check.
      let ofWindow = own;
      if (!own && !top) {
        try {
          ofWindow = request.frame().page() === this.page;
        } catch {
          ofWindow = false;
        }
      }
      if (!ofWindow) {
        this.window(request.url());
        return route.abort("aborted").catch(() => undefined);
      }
      const reason = await this.reasonOf(own, request.url());
      const sentWithGet = request.method().toUpperCase() === "GET";
      const formSent = reason !== undefined && FORM_SENT.test(reason);
      // Where the instructions were read as ruling out looking something up, a form that does is held back, whether or not
      // forms are ruled out (`formHeld`).
      const held = this.limits.noLookups && formSent ? this.formHeld(request.url(), sentWithGet) : undefined;
      if (held !== undefined) {
        this.reach.lookupsHeld += 1;
        this.stopped(held.words, held.declined);
        return route.abort("aborted").catch(() => undefined);
      }
      // A form: the browser says so itself, and a navigation sent with anything but GET is one whatever it says. A form
      // that only looks something up goes on, when a step of the run acted on one of its controls (`maySend`).
      let lookup = false;
      if (this.limits.noSubmit && (!sentWithGet || formSent)) {
        if (sentWithGet && formSent && this.mayLookUp(request.url())) lookup = true;
        else {
          this.stopped("A form was about to be sent. The instructions for this test are to submit no form, so the run stopped it and nothing was sent. Do not try that again. That the form is there, and what it shows, can still be reported.", DECLINED.form);
          return route.abort("aborted").catch(() => undefined);
        }
      }
      // In a functional test: a page that answered a form, opened again (a reload, a way back), would send that form again.
      // Nothing sent it but the opening, as the browser itself says, and a visitor would be asked first.
      if (this.limits.functional && !sentWithGet && !formSent && request.redirectedFrom() === null) {
        this.stopped("That would send the form that this page answered once more, so the run stopped it and nothing was sent. Go on from the page that is there, or open the page you mean with navigate and its address.", DECLINED.again);
        return route.abort("aborted").catch(() => undefined);
      }
      let to: URL | undefined;
      try {
        to = new URL(request.url());
      } catch {
        to = undefined;
      }
      // An address of the site that acts when it is opened is not opened, whatever would have opened it.
      if (to !== undefined && to.origin === this.origin && actsWhenOpened(`${to.pathname}${to.search}`)) {
        this.stopped("The page was about to open an address that acts when it is opened (it unsubscribes, or confirms a deletion). The run stopped it and nothing was opened: this run removes and cancels nothing. Do not try that again.", DECLINED.acts);
        return route.abort("aborted").catch(() => undefined);
      }
      if (this.limits.functional && to !== undefined && to.origin === this.origin && (deletesWhenOpened(to.href) || emptiesBasket(to.href))) {
        this.stopped("The page was about to open an address that says it deletes or removes something. The run stopped it and nothing was opened: this run removes and cancels nothing. Do not try that again.", DECLINED.deletes);
        return route.abort("aborted").catch(() => undefined);
      }
      // A window does not go to another website: whatever began it, the other site's page is not asked for. (Where a
      // page of the site itself answers with a redirect there, the hop is stopped as the browser asks for it:
      // `watchHops`. `home` is what is left for a way neither sees.)
      if (to !== undefined && top && /^https?:$/.test(to.protocol) && to.origin !== this.origin) {
        this.stopped(`The page tried to go to another website (${this.told(to.origin, 120)}), which is not under test. The run did not follow it and nothing was loaded. Do not try that again; that the link or the control is there can still be reported.`, DECLINED.otherSite);
        return route.abort("aborted").catch(() => undefined);
      }
      // The instructions say to stay on one page: a navigation of the window to any other is stopped before it is sent.
      if (this.limits.stay && this.landed && top && !this.isStart(request.url())) {
        const where = this.shown(request.url()) || "another page";
        this.stopped(`The page tried to go to ${this.told(where)} (in quotes: the page's words). The instructions for this test are to stay on the page under test, so the run did not follow it and nothing was loaded. Do not try that again.`, DECLINED.otherPage);
        return route.abort("aborted").catch(() => undefined);
      }
      if (own && to !== undefined && to.origin === this.origin) this.reach.opens(to);
      if (to !== undefined && to.origin === this.origin && sentWithGet && formSent) this.reach.formsSent.add(to.pathname);
      if (this.limits.functional && to !== undefined && sentWithGet && formSent && !readsAsLookup(to)) this.notKnown.add("form as an address");
      // Counted once nothing else stopped it.
      if (lookup) this.reach.lookups += 1;
      return route.fallback();
    });
    return this.run("navigate", { url: this.start.toString() });
  }

  /** Runs one member. Never throws for what the page or a limit did: that comes back as an error for the model to act on. */
  async run(name: string, input: unknown): Promise<Outcome> {
    if (!(MEMBERS as readonly string[]).includes(name)) return { parts: [text(`"${name.slice(0, 40)}" is not available in this test.`)], error: true, failure: "form" };
    const member = name as Member;
    const parsed = inputs[member].safeParse(input ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { parts: [text(`Invalid input for ${member}: ${issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "it could not be read"}.`)], error: true, failure: "form" };
    }
    this.beginStep();
    this.setAs = undefined;
    const outcome = await this.attempt(member, parsed.data);
    return this.setAs ? { ...outcome, told: this.setAs } : outcome;
  }

  /** What setting a value is told as, once the kind of field is known (`form_input`): whether or not it could then be set. */
  private setAs?: "select" | "click";

  private async attempt(member: Member, input: unknown): Promise<Outcome> {
    const from = this.place();
    let made: Outcome & { at: Place | "went on" };
    let read = false;
    try {
      try {
        // Nothing is read or done on a page of another website: the window is brought back first, and the model looks again.
        const away = this.landed ? await this.home(false) : undefined;
        if (away) made = { parts: [text(`Not done. ${away}`)], error: true, failure: "refused", declined: DECLINED.away, changed: true, at: this.place() };
        else {
          if (this.heldIn === this.loads && !UNHEARD.has(member)) throw new Failed(RELOAD_FIRST, "refused", DECLINED.held);
          const done = await this.member(member, input as never);
          // A step that only looks is of the page it began on; any other is of the page it left the window on, or the one it names.
          made = { ...done, at: done.at ?? (LOOKS.has(member) ? from : this.place()) };
        }
      } catch (error) {
        // What is said of a step that failed may quote the page it was tried on. A navigation that failed once it was asked
        // for is of no known page: that one did not open, and the browser may be about to show a page of its own in its place.
        const at = this.session.acting === "navigate" ? "went on" : from;
        await this.refresh();
        read = true;
        made = { ...this.failed(member, error), at };
      }
      // What the page's fields hold is read before the words leave. A step that only looks has read them itself, after it
      // asked the page for its name, unless it was refused or failed. The page is named only where it is still there after
      // that: from then on it may go on to another by itself, and that changes nothing here.
      if (!read && (made.error || !LOOKS.has(member))) await this.refresh();
      return { ...made, parts: made.parts.map((part) => (part.type === "text" ? text(this.leaving(part.text)) : part)), ...(made.target !== undefined ? { target: this.leaving(made.target) } : {}), at: made.at !== "went on" && made.at.stayed() ? made.at : "went on" };
    } finally {
      // As every step of the engine ends (`runTool`): what the action's answers left to read is read, and no action is under way.
      await Promise.all(this.session.pendingErrors ?? []);
      this.session.pendingErrors = [];
      this.session.acting = undefined;
      // What a limit stopped that no result told of (the action failed first) is told in a note, and listed.
      for (const stop of this.stops.splice(0)) {
        this.note(stop.words, stop.on);
        this.list(stop.declined);
      }
    }
  }

  /** What a step that failed came to, in words for the model. */
  private failed(member: Member, error: unknown): Outcome {
    if (error instanceof ActionRefused) return { parts: [text(error.message)], error: true, failure: "refused" };
    if (error instanceof SafeguardStopped) return { parts: [text(`${error.message.split("\n")[0]} The test ends here.`)], error: true, failure: "refused" };
    if (error instanceof Failed) return { parts: [text(error.message)], error: true, failure: error.failure, ...(error.declined ? { declined: error.declined } : {}) };
    // A step a safeguard refused and the test goes on after (an answer to a dialog that would have been a write): a refused step, not a browser's failure.
    if (/^Refused by a safeguard:/.test((error as Error).message ?? "")) return { parts: [text(this.takenOut(this.leaving((error as Error).message.split("\n")[0]!)).slice(0, 400))], error: true, failure: "refused", declined: DECLINED.write };
    const said = (error as Error).message.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("Call log") && !line.startsWith("- "))[0] ?? "it failed";
    // The browser's own words for a failure can hold the whole address it was asked for, query and all.
    const words = this.takenOut(said.replace(ADDRESS_IN_WORDS, (address) => this.shown(address) || "an address"));
    const failure: StepFailure = /Timeout|timed out/i.test(words) ? "timeout" : "browser";
    // The browser's words for a failure can quote the page (a name, a piece of its markup): they are set off as such.
    return { parts: [text(`${member} did not work. The browser's own words for it, which may quote the page: ${quoted(words, 300)}`)], error: true, failure };
  }

  private async member(member: Member, input: never): Promise<Outcome> {
    const guard = this.session.guard;
    switch (member) {
      case "screenshot": {
        await guard?.before("observe", undefined);
        const { words } = await this.here();
        const { part, bytes } = await this.picture();
        // Taking a picture reads the page's fields. One that could not be taken may not have come to that.
        if (!bytes) await this.refresh();
        return { parts: [text(words), part], error: false };
      }
      case "zoom": {
        const { region } = input as z.infer<typeof inputs.zoom>;
        const [x0, y0, x1, y1] = region;
        if (x1 - x0 < 8 || y1 - y0 < 8 || x0 < 0 || y0 < 0 || x1 > this.size.width || y1 > this.size.height) {
          throw new Failed(`The region must lie within the window (${this.size.width}×${this.size.height}) as [left, top, right, bottom], at least 8 pixels each way.`, "form");
        }
        await guard?.before("observe", undefined);
        try {
          await viewSettled(this.page, FADE_MS);
          // Nothing is pointed at in a part drawn larger: on a phone it may be larger than the narrow window it is of.
          const fit = { width: Math.max(this.size.width, DESKTOP.width), height: Math.max(this.size.height, DESKTOP.height) };
          return { parts: [picturePart(await modelPicture(this.session, [x0, y0, x1, y1], fit))], error: false };
        } catch {
          throw new Failed("No picture could be taken of that part of the window.");
        }
      }
      case "wait": {
        const { duration } = input as z.infer<typeof inputs.wait>;
        await this.page.waitForTimeout(Math.round(duration * 1000));
        await this.kept();
        return { parts: [text(`Waited ${duration} seconds.`)], error: false, changed: true };
      }
      case "navigate":
        return this.navigate((input as z.infer<typeof inputs.navigate>).url);
      case "left_click":
      case "double_click":
      case "triple_click": {
        const { target, modifiers } = input as z.infer<typeof inputs.left_click>;
        return this.click(member, target, modifiers ?? undefined);
      }
      case "hover": {
        const { target } = input as z.infer<typeof inputs.hover>;
        if (this.session.phone) throw new Failed("Not done: this is a phone. Nothing hovers on a phone, so a visitor sees only what a tap brings up: use left_click.", "form");
        await guard?.before("observe", undefined);
        let what = "";
        // At a place, nothing is looked for there: the pointer moves, and no element is held to be shown as hovered.
        if (target.type === "coordinate") await this.page.mouse.move(target.x, target.y, { steps: 4 });
        else {
          const over = this.locator(target.ref);
          const element = await over.elementHandle({ timeout: 4_000 }).catch(() => null);
          if (element) {
            what = await this.describe(element);
            this.hold(element);
          }
          await over.hover({ timeout: 4_000 });
        }
        await this.calm(1_200);
        await this.kept();
        return { parts: [text(target.type === "coordinate" ? `Pointer moved to (${target.x}, ${target.y}).` : `Pointer moved over ${target.ref}.`)], error: false, changed: true, ...(what ? { target: asTarget(what) } : {}) };
      }
      case "left_click_drag": {
        const { from, target } = input as z.infer<typeof inputs.left_click_drag>;
        const found = await this.at(from.x, from.y);
        if (!found) throw new Failed(`Nothing is at (${from.x}, ${from.y}).`, "not-found");
        const { element, slot, place } = found;
        for (const one of slot ? [element, slot] : [element]) {
          await this.mayLeave(one);
          await this.maySend(one, false);
        }
        await guard?.before("click", { element, ...(slot ? { landsOn: slot } : {}) });
        this.hold(element);
        this.session.acting = "click";
        await this.opened("Not dragged", { to: [place[0] + target.x - from.x, place[1] + target.y - from.y] });
        const drawn = await this.draw(from, target, found);
        return this.acted("click", `${drawn.verb} from (${from.x}, ${from.y}) to (${target.x}, ${target.y}).${drawn.words}`, await this.describe(element));
      }
      case "scroll": {
        const { target, scroll_direction: direction, scroll_amount } = input as z.infer<typeof inputs.scroll>;
        const amount = scroll_amount ?? 3;
        await guard?.before("observe", undefined);
        // What may move: the page, a frame (one of another website's among them), or a part under the pointer that scrolls by itself.
        // What lies under the pointer is found only to tell what moved: it is not held to be shown as acted on, since a
        // scroll moves what holds it, and outlining it would say the step was aimed at it.
        const under = (await this.at(target.x, target.y).catch(() => undefined))?.element;
        const places = async (): Promise<{ page: string; frames: string; part: string }> => ({
          page: await askPage(this.page, () => `${window.scrollX},${window.scrollY}`),
          frames: (await Promise.all(this.page.frames().map((frame) => (frame === this.page.mainFrame() ? "" : askPage(frame, () => `${window.scrollX},${window.scrollY}`).catch(() => ""))))).join("|"),
          part: under
            ? await ask(under, (node) => {
                  let at: Element | null = node;
                  let all = "";
                  for (let up = 0; at && up < 200; up++) {
                    all += `${at.scrollLeft},${at.scrollTop};`;
                    at = at.assignedSlot ?? at.parentElement ?? ((at.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
                  }
                  return all;
                })
                .catch(() => "")
            : "",
        });
        const before = await places();
        // One scroll moves the page by a little less than one window at most, however far it was asked to go: what lies
        // between two scrolls has then been in the window, and a picture after each scroll leaves no part of the page unseen.
        const by = Math.min(amount * 120, Math.round((direction === "left" || direction === "right" ? this.size.width : this.size.height) * MOST_OF_WINDOW));
        const [across, down] = [direction === "left" ? -by : direction === "right" ? by : 0, direction === "up" ? -by : direction === "down" ? by : 0];
        // On a phone too, and no finger is told of: what a finger there would set off was not checked. A page that may still hold something is moved by script, with no pointer.
        if (this.heldIn === this.loads) {
          if (!(await under?.evaluate(scrollUnder, [across, down] as const).catch(() => false))) await this.page.evaluate(([x, y]) => scrollBy({ left: x, top: y, behavior: "instant" }), [across, down] as const);
        } else {
          await this.page.mouse.move(target.x, target.y);
          await this.page.mouse.wheel(across, down);
        }
        await this.calm(1_500);
        await this.kept();
        const after = await places();
        // Said of what moved, and "did not move" only of what was measured and stayed where it was.
        const said =
          before.page !== after.page
            ? `Scrolled ${direction}.`
            : before.frames !== after.frames
              ? `Scrolled ${direction} inside a frame under the pointer. The page itself did not move.`
              : before.part !== after.part
                ? `Scrolled ${direction} inside a part of the page under the pointer that scrolls by itself. The page itself did not move.`
                : `Nothing moved: the page is at its ${direction === "down" ? "end" : direction === "up" ? "top" : "edge"} there, or what is under the pointer holds it still.`;
        const { words, at } = await this.here();
        return { parts: [text(`${said} ${words}`)], error: false, changed: true, target: direction, at };
      }
      case "scroll_to": {
        const { target } = input as z.infer<typeof inputs.scroll_to>;
        await guard?.before("observe", undefined);
        const to = this.locator(target.ref);
        const element = await to.elementHandle({ timeout: 4_000 }).catch(() => null);
        const what = element ? await this.describe(element) : "";
        if (element) this.hold(element);
        await to.scrollIntoViewIfNeeded({ timeout: 4_000 });
        await this.calm(1_500);
        await this.kept();
        const { words, at } = await this.here();
        return { parts: [text(`Scrolled ${target.ref} into view. ${words}`)], error: false, changed: true, ...(what ? { target: asTarget(what) } : {}), at };
      }
      case "type": {
        const { text: typed } = input as z.infer<typeof inputs.type>;
        return this.typed(typed, `Typed ${typed.length} characters.`);
      }
      case "key": {
        const { text: keys, repeat } = input as z.infer<typeof inputs.key>;
        const times = repeat ?? 1;
        const presses = keys.trim().split(/\s+/).map(chord);
        if (times > MOST_REPEAT || presses.length * times > MOST_PRESSES) {
          throw new Failed(`Not done: one call presses at most ${MOST_PRESSES} keys, and repeats at most ${MOST_REPEAT} times (this one asked for ${presses.length * times} presses). No key was pressed. Ask again with fewer; to move far down a page, scroll.`, "form");
        }
        if (this.limits.functional && presses.filter(({ base }) => base === "Enter" || base === "Space").length * times > 1) {
          throw new Failed("Not done: one call presses Enter or Space once at most in this test, so that nothing is sent twice. No key was pressed. See what came of one press before you make another.", "refused", DECLINED.twice);
        }
        for (let round = 0; round < times; round++) {
          for (const press of presses) await this.press(press);
        }
        // A character among the keys is typed text, and is in no record: the keys are named as a record keeps them.
        const pressed = keptKeys(keys);
        return { ...(await this.acted("press", `Pressed ${pressed}${times > 1 ? ` ${times} times` : ""}.`)), target: pressed.slice(0, 60) };
      }
      case "form_input": {
        const { target, value } = input as z.infer<typeof inputs.form_input>;
        const field = this.locator(target.ref);
        const element = await field.elementHandle({ timeout: 4_000 });
        if (!element) throw new Failed(this.stale(target.ref), "not-found");
        const kind = await ask(element, (node) => (node instanceof HTMLSelectElement ? "select" : node instanceof HTMLInputElement && (node.type === "checkbox" || node.type === "radio") ? "tick" : "text"));
        if (kind !== "text") this.setAs = kind === "select" ? "select" : "click";
        if (kind === "select") {
          const option = String(value);
          const one = this.limits.functional ? await this.choice(element, option) : undefined;
          await this.mayLeave(element);
          await this.maySend(element, false);
          await guard?.before("select", { element, option: one && one.label !== option ? `${option} ${one.label}` : option });
          this.hold(element);
          this.session.acting = "select";
          if (one) await field.selectOption({ index: one.index }, { timeout: 3_000 });
          else await field
            .selectOption({ label: option }, { timeout: 3_000 })
            .catch(() => field.selectOption(option, { timeout: 3_000 }))
            .catch(async (error: unknown) => {
              // A choice is named to the model without the characters that are not seen (`plain`), and it asks for it
              // by that name: where no choice is written exactly so, the one that reads so is the one meant.
              const labels = await ask(element, (node) => Array.from((node as HTMLSelectElement).options, (one) => one.label));
              const asTold = (words: string) => plain(words).replace(/\s+/g, " ").trim();
              const index = labels.findIndex((label) => asTold(label) === asTold(option));
              if (index < 0) throw error;
              await field.selectOption({ index }, { timeout: 3_000 });
            });
          return this.acted("select", `Chose ${this.told(option, 80)} in ${target.ref}.`, await this.describe(element));
        }
        if (kind === "tick") {
          await this.mayLeave(element);
          await this.maySend(element, false);
          await guard?.before("click", { element });
          this.hold(element);
          this.session.acting = "click";
          await this.opened("Not set");
          const set = await field.setChecked(value === true || value === "true" || value === 1, { timeout: 4_000 }).catch((error: unknown) => ({ error }));
          const stopped = await this.gate.over();
          if (stopped) throw new Failed(`Not set: what lay there changed as it was pressed. ${await this.instead(stopped)} Look again, then retry.`, "browser");
          if (set) throw set.error;
          return this.acted("click", `Set ${target.ref}.`, await this.describe(element));
        }
        const entered = await this.entered(element, String(value));
        await this.maySend(element, false);
        await guard?.before("fill", { element, text: entered.text });
        this.hold(element);
        this.session.acting = "fill";
        // A field may come to be of another kind as it takes the focus: it is entered as what it is by then, and held to what it may then take.
        await element.focus().catch(() => undefined);
        const { text, password } = await this.entered(element, String(value));
        const parted = await this.parted(element, text);
        if (parted && !parted.takes && text !== "") throw new Failed(`Not entered: this field takes a ${parted.what} written as ${parted.example}, and nothing else. What it holds was left as it was.`, "form");
        if (password) await this.password(element, text);
        else await field.fill(text, { timeout: 4_000 });
        return this.acted("fill", `Entered a value in ${target.ref}.`, await this.describe(element), async (done) => {
          const holds = await this.heldBy(element);
          if (holds?.parted) return text === "" && holds.value === "" ? done : done + this.partsOf(holds.parted, holds.value);
          return holds && flat(holds.value) !== flat(text) ? `${done} The field now holds something else than was entered: see what it is.` : done;
        });
      }
      case "read_page": {
        const { filter, depth, ref } = input as z.infer<typeof inputs.read_page>;
        await guard?.before("observe", undefined);
        return { parts: [text(await this.readPage(filter ?? undefined, depth ?? 15, ref ?? undefined))], error: false };
      }
      case "find": {
        const { query } = input as z.infer<typeof inputs.find>;
        await guard?.before("observe", undefined);
        return { parts: [text(await this.find(query))], error: false };
      }
      case "get_page_text": {
        await guard?.before("observe", undefined);
        const { words: where } = await this.here();
        // The page's fields are read before its text and after: the page may go on in between.
        await this.refresh(true);
        const words = await askPage(this.page, () => document.body?.innerText ?? "");
        const shown = this.held.scrub(covered(this.session.vault.scrub(words.replace(/\n{3,}/g, "\n\n").trim()), await this.secrets()));
        const head = `${where} The text the page shows:`;
        return { parts: [text(shown.length > MOST_TEXT ? `${fromPage(head, shown.slice(0, MOST_TEXT))}\n[The text was cut at ${MOST_TEXT} characters of ${shown.length}.]` : shown === "" ? `${head}\n[The page shows no text.]` : fromPage(head, shown))], error: false };
      }
    }
  }

  /**
   * Presses one key or chord, after the checks its kind calls for. A press that activates what holds the focus is
   * checked as the click or the sending of a form that it is: Enter with any modifier, and Space on anything that is
   * not a field. A printable character in a field is text, and text goes through `type`, where what the field would
   * hold is read whole. Anything else (an arrow, Escape, Tab, a page's own shortcut) is a key and no more.
   */
  private async press(press: Chord): Promise<void> {
    const guard = this.session.guard;
    const { held, base } = press;
    // A paste puts into the page what the clipboard holds, which nothing here has read: text reaches a field through
    // `type` alone, where what the field would hold is checked first.
    if (isPaste(press)) throw new Failed("Not done: a paste puts text into the page that this run cannot check first. No key was pressed. Type the text with type.", "refused", DECLINED.paste);
    const focus = await this.focus();
    // A character is typed text, whatever holds the focus: it goes through `type`, where what the field would hold is
    // read whole and where a place the run cannot look into is refused. Sent as a key it would be typed unchecked, also
    // into a closed component or a frame that is edited as a whole, which show no field to check.
    if (isText(press) || (base === "Space" && focus.editable && !held.some((key) => COMMANDS.has(key)))) {
      if (focus.editable) throw new Failed("A character typed into a field is text: use type for it, so that what the field would hold can be checked. key is for keys such as Enter, Escape, Tab, the arrows, and chords such as ctrl+a.", "form");
      throw new Failed("Not done: a character sent with key is typed text, and text is typed with type, into a field this run can see. No key was pressed. key is for keys such as Enter, Escape, Tab, the arrows, and chords such as ctrl+a.", "form");
    }
    // With nothing focused the key goes to the page as a whole: it is a key and no more, and no element is checked as
    // the control it would press. (The page's body holds the words of every control on it.)
    const element = focus.element;
    const enters = base === "Enter";
    if (enters || (base === "Space" && !focus.editable)) {
      if (focus.hidden) throw new Failed(HIDDEN_WORDS.replace("what is at that place", "what holds the focus").replace("Nothing was clicked", "No key was pressed"), "refused", DECLINED.hidden);
      if (focus.element) {
        await this.mayLeave(focus.element);
        await this.maySend(focus.element, enters);
      }
      if (element) await guard?.before(enters ? "press" : "click", enters ? { element, key: "Enter" } : { element });
      else await guard?.before("press", { key: press.whole });
    } else await guard?.before("press", element ? { element, key: press.whole } : { key: press.whole });
    // A frame that has the focus as a whole is what the key goes to, and with nothing in focus the page is.
    const frame = element ? await element.contentFrame().catch(() => null) : this.page.mainFrame();
    if (enters || (base === "Space" && !focus.editable)) {
      const whole = await frame?.$(":root > :is(body, frameset)").catch(() => null);
      await this.opened("Not pressed", {}, whole ? [whole] : []);
    } else await this.gate.openForKeys([...new Set([this.page.mainFrame(), ...(frame ? [frame] : []), ...(element ? [await element.ownerFrame().catch(() => null)] : [])])].filter((one) => one !== null));
    this.session.acting = "press";
    // The held keys go down, the one key is pressed, and they come up: never a chord for the browser to take apart its own way.
    for (const key of held) await this.page.keyboard.down(key);
    try {
      await this.page.keyboard.press(base);
    } finally {
      for (const key of [...held].reverse()) await this.page.keyboard.up(key).catch(() => undefined);
    }
    const stopped = await this.gate.over();
    if (stopped) throw new Failed(`What the key was to press changed as the key went down. ${await this.instead(stopped)} See what the page did, then press what you mean to.`, "browser");
  }

  /**
   * Types text into what holds the focus, as `type` does and as a character sent with `key` does: only into something
   * that takes text and that the run can see, and after the safeguards have read what the field would then hold.
   */
  private async typed(asked: string, done: string): Promise<Outcome> {
    const guard = this.session.guard;
    const focus = await this.focus();
    if (!focus.element || !focus.editable) throw new Failed("Nothing that takes text is focused, or what is focused lies where this run cannot look (a closed component, a frame that is edited as a whole), so what it would hold could not be checked. Nothing was typed. Click a field first.", "form");
    const element = focus.element;
    const { text: typed, password } = await this.entered(element, asked);
    const pieces = typed.split(/\r\n|\r|\n/);
    if (this.limits.functional && pieces.length > 1 && (pieces.length > 2 || pieces[1] !== "") && (await ask(element, (node) => node instanceof HTMLInputElement).catch(() => true))) {
      throw new Failed("Not done: a line break in a field of one line sends its form, so at most one is typed, at the end. Nothing was typed.", "form");
    }
    if (password && pieces.slice(1).some((piece) => piece !== "")) throw new Failed("Not done: a password is typed by itself, with at most a line break after it. Nothing was typed.", "form");
    // A whole date, or a time, goes in as one; anything else is typed into the parts, and what came of it is told.
    const parted = await this.parted(element, pieces[0]!);
    // The safeguards read what the field would hold once this is typed, not this piece of it alone: an address or
    // a number is refused whole, however many pieces it was typed in.
    const whole = await ask(
      element,
      (node, added) => {
        if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
          const from = node.selectionStart ?? node.value.length;
          const to = node.selectionEnd ?? from;
          return `${node.value.slice(0, from)}${added}${node.value.slice(to)}`;
        }
        // The browser's own property.
        return `${Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!.get!.call(node) ?? ""}${added}`;
      },
      pieces.join(" "),
    ).catch(() => pieces.join(" "));
    await guard?.before("fill", { element, text: parted?.takes ? pieces.join(" ") : whole.slice(0, 20_000) });
    this.hold(element);
    const before = await this.heldBy(element);
    for (const [index, piece] of pieces.entries()) {
      // A line break is the Enter key: it goes through the same checks as a press of it (`press`).
      if (index > 0) await this.press(ENTER);
      if (piece === "") continue;
      this.session.acting = "fill";
      if (password) {
        await this.password(element, whole.trimEnd());
        continue;
      }
      if (index === 0 && parted?.takes) {
        await element.fill(piece, { timeout: 4_000 });
        continue;
      }
      await this.gate.openForKeys([(await element.ownerFrame().catch(() => null)) ?? this.page.mainFrame()]);
      await this.page.keyboard.type(piece, { delay: 8 });
      // A space presses what has come to have the focus meanwhile, where that is no field.
      const stopped = await this.gate.over();
      if (stopped) throw new Failed(`Not all of it was typed: something else came to have the focus meanwhile. ${await this.instead(stopped)} See what the field holds, then go on from there.`, "browser");
    }
    return this.acted("fill", done, await this.describe(element), async (done) => {
      const holds = await this.heldBy(element);
      if (holds?.parted) return done + this.partsOf(holds.parted, holds.value);
      if (!holds || !before) return done;
      if (holds.value !== before.value) return pieces.length > 1 || flat(holds.value).includes(flat(typed)) ? done : `${done} The field now holds something else than was typed: see what it is.`;
      if (before.fixed && holds.fixed) return "Nothing was typed into the field: it is read-only, and holds what it did before. The page heard the keys: see what it did.";
      // What a line break set off may have emptied the field again: then nothing is said of it.
      return pieces.length > 1 ? done : `${done} The field holds what it did before.`;
    });
  }

  /** Of a field that the browser divides into parts (`PARTED`): what it takes, and whether it takes this as a whole. */
  private async parted(element: ElementHandle<Element>, text: string): Promise<(Parts & { takes: boolean }) | undefined> {
    const seen = await ask(
      element,
      (node, given) => {
        if (!(node instanceof HTMLInputElement)) return undefined;
        const alike = document.createElement("input");
        alike.type = node.type;
        alike.value = given;
        return { type: node.type, takes: given !== "" && alike.value !== "" };
      },
      text,
    ).catch(() => undefined);
    const kind = seen && PARTED.get(seen.type as "date");
    return kind && { what: kind[0], example: kind[1], takes: seen.takes };
  }

  /** What a field holds, whether it is read-only, and what it takes where the browser divides it into parts. Undefined where it is no such field, or is in the page no more. */
  private async heldBy(element: ElementHandle<Element>): Promise<{ value: string; fixed: boolean; parted?: Parts } | undefined> {
    const seen = await ask(element, (node) => ((node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) && node.isConnected ? { type: node.type, value: String(node.value), fixed: node.readOnly } : undefined)).catch(() => undefined);
    const kind = seen && PARTED.get(seen.type as "date");
    return seen && { value: seen.value, fixed: seen.fixed, ...(kind ? { parted: { what: kind[0], example: kind[1] } } : {}) };
  }

  /** What a field of parts holds, in words: said with the step, as a picture shows its parts otherwise placed. */
  private partsOf({ what, example }: Parts, value: string): string {
    return /^[\dTW:.-]{1,40}$/.test(value) ? ` The field now holds ${value}.` : ` The field holds no whole ${what} now. It takes one written as ${example}.`;
  }

  /**
   * The choice of a list that is meant, in a functional test: found before any is made, so that what the page sends on a
   * choice is sent once. By its words, by its value, or by its words as the agent was told them (`plain`).
   */
  private async choice(element: ElementHandle<Element>, given: string): Promise<{ index: number; label: string }> {
    const { text: option, password, unknown } = filled(given, this.limits.functional!.accounts);
    if (unknown || password) throw new Failed(password ? NOT_A_PASSWORD_FIELD : noSuchValue(this.limits.functional!.accounts), "form");
    const all = await ask(element, (node) => Array.from((node as HTMLSelectElement).options, ({ label, value }) => ({ label, value })));
    const asTold = (words: string) => plain(words).replace(/\s+/g, " ").trim();
    for (const fits of [({ label }: { label: string }) => label === option, ({ value }: { value: string }) => value === option, ({ label }: { label: string }) => asTold(label) === asTold(option)]) {
      const index = all.findIndex(fits);
      if (index >= 0) return { index, label: all[index]!.label };
    }
    throw new Failed("Not done: this list has no such choice. Nothing was chosen. Read the page for the choices it has.", "not-found");
  }

  /**
   * What is really entered for the text the agent gave, in a functional test: a placeholder of one of the test's accounts
   * stands for its value. A password goes into a password field of the website only, and into such a field goes no
   * password that may be a real person's. A read-only test has no accounts, and enters what it is given.
   */
  private async entered(element: ElementHandle<Element>, given: string): Promise<{ text: string; password: boolean }> {
    const { functional } = this.limits;
    if (!functional) return { text: given, password: false };
    const { text: real, password, unknown } = filled(given, functional.accounts);
    if (unknown) throw new Failed(noSuchValue(functional.accounts), "form");
    const field = (await element.getAttribute("type").catch(() => null))?.toLowerCase() === "password";
    if (password && !field) throw new Failed(NOT_A_PASSWORD_FIELD, "refused", DECLINED.password);
    const refused = field && !password ? passwordNotEntered(real, functional) : undefined;
    if (refused !== undefined) throw new Failed(refused, "refused", DECLINED.password);
    if (field) this.session.guard?.enters(real);
    return { text: real, password };
  }

  /** Enters a password of one of the test's accounts (`entered`), where the field is still one that takes it. */
  private async password(element: ElementHandle<Element>, value: string): Promise<void> {
    if (!(await putPassword(element, value, this.origin))) throw new Failed(NOT_A_PASSWORD_FIELD, "refused", DECLINED.password);
  }

  /**
   * After an action ran: what it started is let calm, the safeguards look at the result, and the window is brought
   * back from another website, or from another page when the instructions say to stay on one. What a limit stopped while
   * the action was under way (`stopped`) is part of its result: the step is then a refused one. `then`: what is said of
   * it once the page has calmed, where that is to be seen only by then.
   */
  private async acted(as: string, done: string, what?: string, then?: (done: string) => Promise<string>): Promise<Outcome> {
    await this.calm();
    const words = then ? await then(done) : done;
    const said = (await this.session.guard?.after(as, words)) ?? words;
    return this.resultOf(said, what ? asTarget(what) : undefined);
  }

  /** The result of an action or a navigation, with what a limit stopped or undid while it ran. */
  private async resultOf(said: string, target: string | undefined, place = false): Promise<Outcome> {
    const away = await this.home(false);
    const back = away === undefined ? await this.returned() : undefined;
    const stops = this.stops.splice(0);
    for (const stop of stops.slice(1)) this.list(stop.declined);
    // The page is noted before anything is waited on: from then on it may go on to another by itself.
    const here = place && away === undefined && back === undefined ? await this.here() : undefined;
    // The page a window was opened from is named where the window has gone on to another since.
    const told = stops.map((stop) => (stop.on === this.page.url() ? stop.words : `${stop.words} The window was then on ${this.pageOf(stop.on)}.`));
    const toSomebody = this.session.guard?.opensToSomebody();
    const words = [said, ...told, away, back, toSomebody && TO_SOMEBODY[toSomebody]].filter((part): part is string => part !== undefined);
    if (here) words.push(here.words);
    const declined = away !== undefined ? DECLINED.away : back !== undefined ? DECLINED.left : stops[0]?.declined;
    return { parts: [text(words.join(" "))], error: declined !== undefined, ...(declined !== undefined ? { failure: "refused" as const, declined } : {}), changed: true, ...(target !== undefined ? { target } : {}), ...(here ? { at: here.at } : {}) };
  }

  /** Whether an address is the page the test starts at, in any state (`samePage`): its query and a place on it (a plain fragment) aside, a route in the fragment not. */
  private isStart(address: string): boolean {
    try {
      const url = new URL(address);
      return [this.start, ...(this.landed ? [this.landed] : [])].some((home) => samePage(url, home));
    } catch {
      return false;
    }
  }

  /**
   * Whether the window is still on the page under test: at its path, with any query. A page that writes its state
   * into its query as it is scrolled or filtered, or that loads itself again with another query, has gone nowhere. A
   * change of the path or of a route in the fragment is another page, however it was made.
   */
  private stayed(): boolean {
    return this.isStart(this.page.url());
  }

  /** Returns to the start page when the instructions say to stay on it and the window is elsewhere. What it then says, or undefined. */
  private async returned(): Promise<string | undefined> {
    if (!this.limits.stay || this.stayed() || this.session.guard?.halted()) return undefined;
    const left = this.shown(this.page.url()) || "another page";
    await this.session.guard?.pace();
    await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
    if (!this.isStart(this.page.url())) {
      await this.session.guard?.pace();
      await this.page.goto(this.start.toString(), { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => undefined);
    }
    await this.calm();
    await this.session.guard?.afterPage();
    return `That left the page under test for ${this.told(left)} (in quotes: the page's words), which the instructions for this test do not allow. The browser was returned to the page under test; what the other page showed is not part of this test. Do not follow links away from this page.`;
  }

  /**
   * Refuses, before anything is done, a double or a triple click on what may send something, in a functional test: each
   * press of it would send it once more. On words, and in a field, it marks what it is made on, and goes ahead.
   */
  private async onceOnly(element: ElementHandle<Element>): Promise<void> {
    if (!this.limits.functional) return;
    if (await ask(element, PRESSES).catch(() => true)) throw new Failed("Not done: that would press a control more than once, and what it sends would be sent more than once. Nothing was clicked. Use left_click.", "refused", DECLINED.twice);
  }

  /** Refuses, before anything is done, a step on a link that leads off the site, or off the start page when the instructions say to stay on it. */
  private async mayLeave(element: ElementHandle<Element>): Promise<void> {
    const link = await ask(element, LEADS_TO).catch(() => null);
    if (!link || !/^https?:/i.test(link)) return;
    let to: URL;
    let here: URL;
    try {
      to = new URL(link);
      here = new URL(this.page.url());
    } catch {
      return;
    }
    if (to.origin !== this.origin) throw new Failed(`Not done: that link leads to another site (${this.told(to.origin, 120)}), and this test stays on the site under test. Nothing was clicked.`, "refused", DECLINED.otherSite);
    if (this.limits.stay && !samePage(to, here)) {
      throw new Failed(`Not done: that link leads to another page (${this.told(this.shown(link))}), and the instructions for this test are to stay on this page. Nothing was clicked. That the link is there can still be reported.`, "refused", DECLINED.otherPage);
    }
  }

  /**
   * Refuses, before anything is done, a step that would send a form, when the instructions say to submit none: a press of
   * a form's own sending button, or Enter in one of its fields, which the browser takes as sending it. A form that only
   * looks something up (a search, a sort, a filter: `looksUpOnly`, read the same way for a look over the site) is let
   * through. For the rest of the step that form, and no other, may be sent, with GET, to that address (`mayLookUp`): by
   * its button, by Enter, or by the page's own script when one of its lists or boxes is changed.
   *
   * Where the instructions were read as ruling out looking something up, a form that shows a sign of it (`showsLookup`)
   * is refused, whether or not forms are ruled out, whatever else it asks for or does; any other form follows the rule
   * on forms. The form the step acts on is noted (`formAt`), so that the request filter holds such a form back however
   * it is sent (`formHeld`).
   */
  private async maySend(element: ElementHandle<Element>, entered: boolean): Promise<void> {
    if (!this.limits.noSubmit && !this.limits.noLookups) return;
    const read = await ask(element, FORM_FACTS, entered).catch(() => undefined);
    if (read === undefined) throw new Failed("Not done: whether that would send a form could not be checked. Nothing was sent.", "refused", this.limits.noSubmit ? DECLINED.form : DECLINED.untold);
    const form = FormOf.safeParse(read).data?.form ?? null;
    const sends = FormSends.safeParse(read).data?.sends ?? false;
    // The button that sends the form for this step can send it another way, or to another address, than the form says.
    const submitter = form && form.submitter !== null ? form.buttons[form.submitter] : undefined;
    const sending = submitter ?? form;
    const buttons = submitter ? [submitter] : [];
    let at: { origin: string; path: string } | undefined;
    try {
      const to = sending ? new URL(sending.action) : undefined;
      at = to && { origin: to.origin, path: to.pathname };
    } catch {
      at = undefined;
    }
    if (this.limits.noLookups && form && sending && showsLookup(form, sending, buttons)) {
      if (at) this.formAt = { ...at, names: form.names, lookup: true };
      if (sends) {
        this.reach.lookupsHeld += 1;
        throw new Failed("Not done: that form looks something up (a search, a sort, a filter), and before this test began its instructions were read as ruling out searching, sorting or filtering. Nothing was sent. That the form is there, and what it shows, can still be reported.", "refused", DECLINED.lookup);
      }
      return;
    }
    // A form read whole that shows no such sign may be sent by this step, as the rule on forms says.
    if (this.limits.noLookups && form && at && !form.cut && !form.more) this.formAt = { ...at, names: form.names, lookup: false };
    if (!this.limits.noSubmit) return;
    const lookup = form && sending && at && looksUpOnly(form, this.origin, sending, buttons, FILL_KINDS) ? { path: at.path, names: form.names } : null;
    if (lookup !== null) {
      this.lookingAt = lookup;
      return;
    }
    if (sends) throw new Failed("Not done: that would send a form, and the instructions for this test are to submit no form. Nothing was sent. That the form is there, and what it shows, can still be reported.", "refused", DECLINED.form);
  }

  /**
   * Where the instructions were read as ruling out looking something up: whether a form the browser is sending is held
   * back, and the words that say so. The form a step acts on is held back where it shows a sign of looking something up
   * (`maySend`). A form sent with GET that is not the one a step acts on and read whole as showing none is held back
   * too, where forms are not ruled out: a search, a sort or a filter is sent so, and what it is cannot be told. (Where
   * they are, the rule on forms holds it, in its own words.) Any other form follows the rule on forms. Each is listed
   * for what it was held back as: a form that looks something up, or one the run could not tell of.
   */
  private formHeld(address: string, get: boolean): { words: string; declined: string } | undefined {
    const step = this.session.acting === undefined ? undefined : this.formAt;
    let to: URL | undefined;
    try {
      to = new URL(address);
    } catch {
      to = undefined;
    }
    const tail = "Before this test began, the instructions were read as ruling out searching, sorting or filtering, so the run stopped it and nothing was sent. Do not try that again. That the form is there, and what it shows, can still be reported.";
    const theStep = step !== undefined && to !== undefined && to.origin === step.origin && to.pathname === step.path && (!get || [...to.searchParams.keys()].every((name) => step.names.includes(name)));
    if (theStep && step.lookup) return { words: `A form that looks something up was about to be sent. ${tail}`, declined: DECLINED.lookup };
    if (get && !theStep && !this.limits.noSubmit) return { words: `A form was about to be sent with GET, as a search, a sort or a filter is, and the run could not tell that it does not look something up. ${tail}`, declined: DECLINED.untold };
    return undefined;
  }

  /**
   * Whether a form the browser is sending is the one a step of the run is acting on, and only looks something up
   * (`maySend`): sent to its address on this site, with no name in its query that is not one of its fields'.
   */
  private mayLookUp(address: string): boolean {
    const looking = this.lookingAt;
    if (this.session.acting === undefined || looking === undefined) return false;
    try {
      const to = new URL(address);
      return to.origin === this.origin && to.pathname === looking.path && [...to.searchParams.keys()].every((name) => looking.names.includes(name));
    } catch {
      return false;
    }
  }

  /**
   * Notes, for `Reach`, what the page in the window offers within the site: on the first page noted (the page under
   * test), the addresses its menus link to; on every page, where each form that only looks something up is sent. Read
   * in a world of script of the run's own, so that the page's script is not in the way, and read again here: only
   * addresses of this site; of the menu, none that acts when it is opened, deletes, clears or ends a visit; of the
   * forms, those that only look something up (`looksUpOnly`), whether or not forms are ruled out.
   */
  async survey(): Promise<void> {
    // A page that does not answer holds nothing up: what is not read in time is not noted.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.surveyNow().catch(() => undefined), new Promise<void>((resolve) => (timer = setTimeout(resolve, SURVEY_MS)))]);
    clearTimeout(timer);
  }

  private async surveyNow(): Promise<void> {
    if (!this.onSite()) return;
    let here: URL;
    try {
      here = new URL(this.page.url());
    } catch {
      return;
    }
    const page = `${here.pathname}${here.search}`;
    // The page in the window was opened, however it came there: a single-page site moves by its own script, and asks
    // the server for no page.
    this.reach.opens(here);
    let found: { menu: string[]; forms: unknown[] } | undefined;
    const control = await this.session.context.newCDPSession(this.page).catch(() => undefined);
    if (!control) return;
    try {
      const tree = await control.send("Page.getFrameTree");
      const world = await control.send("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: "releaseproof-survey" });
      // Sent as text, with a stand-in for the helper a TypeScript runner may wrap named functions in: the page has no such helper.
      const answer = await control.send("Runtime.evaluate", { expression: `(() => { const __name = (made) => made; return (${surveyed.toString()})(${JSON.stringify(this.origin)}, ${FORM_FACTS_SOURCE}, ${MOST_SURVEYED_FORMS}); })()`, contextId: world.executionContextId, returnByValue: true });
      found = answer.exceptionDetails ? undefined : SURVEYED.safeParse(answer.result.value).data;
    } catch {
      found = undefined;
    } finally {
      await control.detach().catch(() => undefined);
    }
    if (!found) return;
    const kept = (address: string) => address.startsWith("/") && address.length <= 300 && !actsWhenOpened(address);
    // The menu of the first page that shows one: a menu drawn late is read on a later turn.
    if (!this.reach.menu?.length) this.reach.menu = [...new Set(found.menu)].filter((address) => kept(address) && !DESTRUCTIVE_PATH.test(address) && !CLEARS.test(address) && !ENDS_VISIT.test(decoded(address)) && address !== page).slice(0, MOST_MENU);
    if (this.limits.noLookups) return;
    for (const one of found.forms) {
      const form = FormOf.safeParse(one).data?.form;
      // Where every button that sends the form sends it another way than GET, it does not look anything up.
      if (!form || (form.buttons.length > 0 && form.buttons.every((button) => button.method !== "get"))) continue;
      if (!looksUpOnly(form, this.origin, form, form.buttons, LIST_KINDS)) continue;
      const to = new URL(form.action).pathname;
      if (kept(to)) this.reach.sees({ to, on: here.pathname, fields: [...new Set(form.fields.filter((field) => field.kind !== "hidden" && field.name !== "").map((field) => field.name))] });
    }
  }

  /** What is within reach and was not looked at, or hardly (`Reach.left`), each address as the model is shown one. */
  left(): ReturnType<Reach["left"]> {
    const { pages, forms } = this.reach.left();
    return { pages: pages.map((address) => this.shown(`${this.origin}${address}`)), forms: forms.map((form) => ({ ...form, on: this.shown(`${this.origin}${form.on}`), to: this.shown(`${this.origin}${form.to}`) })) };
  }

  private async navigate(asked: string): Promise<Outcome> {
    const guard = this.session.guard;
    const move = asked.trim().toLowerCase();
    if (move === "back" || move === "forward" || move === "reload") {
      await guard?.before("navigate", { path: this.pathOf(this.page.url()) });
      this.session.acting = "navigate";
      const wait = { waitUntil: "domcontentloaded", timeout: 20_000 } as const;
      await (move === "back" ? this.page.goBack(wait) : move === "forward" ? this.page.goForward(wait) : this.page.reload(wait)).catch((error: unknown) => {
        // What the gate stopped because it would have sent a form again is told as that.
        if (!this.limits.functional || this.stops.length === 0) throw error;
      });
      return this.arrived(move === "reload" ? "Reloaded the page." : `Went ${move}.`);
    }
    let to: URL;
    try {
      const given = asked.trim();
      // A scheme is an address; a name with a dot before any slash is a host; anything else is a path on the site under test.
      to = /^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? new URL(given) : /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/|$)/i.test(given) ? new URL(`https://${given}`) : new URL(given, this.onSite() && /^https?:/.test(this.page.url()) ? this.page.url() : `${this.origin}/`);
    } catch {
      throw new Failed("That is not an address.", "form");
    }
    if (to.protocol !== "http:" && to.protocol !== "https:") throw new Failed("Only http and https addresses can be opened.", "refused");
    if (to.origin !== this.origin) throw new Failed(`Not opened: ${this.told(to.origin, 120)} is another site, and this test stays on the site under test.`, "refused", DECLINED.otherSite);
    if (this.limits.stay && !this.isStart(to.toString())) throw new Failed("Not opened: the instructions for this test are to stay on the page under test.", "refused", DECLINED.otherPage);
    await guard?.before("navigate", { path: `${to.pathname}${to.search}${to.hash}` });
    this.session.acting = "navigate";
    const loads = this.loads;
    let ended = false;
    const going = this.page.goto(to.toString(), { waitUntil: "domcontentloaded", timeout: 30_000 }).then(
      () => true,
      (error: unknown) => {
        // A navigation a limit stopped on its way (a redirect to an address that is refused) is told as that, not as a failure of the browser.
        if (this.stops.length === 0) throw error;
        return false;
      },
    );
    void going.then(() => (ended = true), () => (ended = true));
    // A page that starts a navigation of its own as it loads has the browser wait for that one instead; when a limit
    // stops it, the wait has no end. The page asked for is there by then (a document was loaded since), so the step is
    // done, and what was stopped is the page's own doing.
    const loadedAndStopped = async (): Promise<boolean> => {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (ended) return going;
        if (this.stops.length === 0 || this.loads === loads) continue;
        // The wait gets a moment to end by itself.
        await new Promise((resolve) => setTimeout(resolve, 500));
        return ended ? going : true;
      }
    };
    const opened = await Promise.race([going, loadedAndStopped()]);
    return this.arrived(opened ? "Opened the page." : "The page was not opened.", opened);
  }

  /**
   * Opens the gate for the press the safeguards have just let through, right before it is made. `found`: what is pressed
   * without having been read by them, as it is now. Where the gate does not answer, nothing would hold the press to
   * what was checked, and there is none.
   */
  private async opened(not: string, how: { to?: readonly [number, number] } = {}, found: readonly ElementHandle<Element>[] = []): Promise<void> {
    const passed = this.session.guard?.passed ?? [];
    const out = this.limits.functional?.ruledOut ?? [];
    if (out.length > 0) {
      const headings = await askPage(this.page, () => [document.title, ...Array.from(document.querySelectorAll("h1, h2"), (one) => (one as HTMLElement).innerText).slice(0, 3)].join(" ").slice(0, 500)).catch(() => "");
      this.pressedOn = { passed, page: `${pathWords(this.page.url())} ${headings}` };
    }
    for (const { facts } of passed) {
      // A link opens a page, and what its address would do is judged as it is asked for (`ruledOut`): by its words only one
      // is held that says it adds to a basket, which many a website does by opening an address of any name.
      // One to a place on this page is held by all its words: what a script does as it is pressed is not told by where it leads.
      const link = facts.href !== null && !facts.submits && !facts.leadsNowhere && !facts.toAPlace;
      const what = doneBy([facts.name, ...facts.also, ...facts.pictured], out.filter((one) => !link || one === "basket"), this.pressedOn?.page);
      if (what !== undefined) throw new Failed(`${not}: ${notDoneFor(what)}. ${facts.toAPlace && !facts.submits ? "The link leads to a place on this page: to see it, scroll there (scroll_to or scroll). " : ""}Nothing was pressed.`, "refused", DECLINED.ruledOut);
    }
    if (await this.gate.open([...passed, ...found.map((element) => ({ element }))], how)) return;
    await this.gate.over();
    throw new Failed(`${not}: what was checked could not be held to until it was pressed (the page may be changing). Look again, then retry.`, "browser");
  }

  /** What is at a place in the window, where what it says of itself is against something being drawn to it (`press.ts`). What cannot be told now is judged as it is let go. */
  private async against({ x, y }: { x: number; y: number }): Promise<ElementHandle<Element> | undefined> {
    const found = await this.at(x, y).catch(() => undefined);
    const on = found?.slot ?? found?.element;
    return on && !(await this.gate.rests(on)) ? on : undefined;
  }

  /** An element in brackets, as the page names it. Empty where it has no name. */
  private async asNamed(on: ElementHandle<Element>): Promise<string> {
    const what = await this.describe(on);
    return what === BACKGROUND ? ` (${BACKGROUND})` : what ? ` (as the page names it: ${what})` : "";
  }

  /** What the gate stopped of a press, in words for the agent: what the press would have landed on, or that it leads elsewhere by now. `spot`: where it was made, for where the gate cannot say. */
  private async instead(stopped: Stopped, spot?: { x: number; y: number }): Promise<string> {
    const on = stopped.on ?? (spot && (await this.at(spot.x, spot.y).catch(() => undefined))?.element);
    const named = on ? await this.asNamed(on) : "";
    if (stopped.led?.submits) return `Where or how its form is sent has changed since you looked${named}. That was not checked, so the press was stopped and sent no form. ${PRESS_IT_AGAIN}`;
    if (stopped.led) {
      const before = opensPlainly(stopped.led.to, this.origin);
      return `The address it leads to has changed since you looked${named}. The new one was not checked, so the press was stopped and opened no link. ${before ? `To go where it led then, open that address yourself: navigate to ${this.told(before)}.` : PRESS_IT_AGAIN}`;
    }
    if (stopped.kind === "leads") return `It leads elsewhere now, or sends its form elsewhere${named}. That was not checked, so it was not followed.`;
    return `Something else is there now${named}, which was not checked, so it was not pressed.`;
  }

  /**
   * Presses what was checked at a place in the window, `count` times, and nothing that has come in its place (`press.ts`).
   * On a phone what is pressed, and nothing else, is told of a finger first, and there is no press where the page takes
   * that for itself, as the browser has it. The press is a mouse's there too: a finger's lands on what is near it, and on
   * what is under it once it lifts, whatever was checked.
   */
  private async strike(spot: { x: number; y: number }, on: ElementHandle<Element>, place: readonly [number, number], count: number): Promise<Struck> {
    const touched = this.session.phone === true && count === 1;
    const heard: string[] = [];
    if (touched) for (const kind of ["touchstart", "touchend"] as const) if (!heard.includes("changed")) heard.push(await this.gate.finger(on, kind, place));
    const changed = heard.includes("changed");
    // All of it is sent at once, as each part is judged where it lands: a page that draws itself anew all the time gets few chances to do so in between.
    const clicks = !changed && !heard.includes("taken");
    if (clicks) await this.page.mouse.click(spot.x, spot.y, { clickCount: count });
    const done = await this.struck(count, spot, touched, clicks);
    return changed && done.words === "" ? { verb: "Touched", words: " The page went away as it was touched, or could not be told of the touch: nothing was pressed. See what it did." } : done;
  }

  /** What came of a press once it is over, by what the gate stopped of it. Where no page heard anything of it, the step has failed. */
  private async struck(count: number, spot: { x: number; y: number } | undefined, touched: boolean, clicks: boolean): Promise<Struck> {
    const stopped = await this.gate.over();
    if (!stopped && clicks && this.gate.silent) return { verb: "Pressed", words: " The page did not answer in time after it, so this run cannot tell what it heard of the press. See what came of it." };
    if (!stopped && clicks && this.gate.unclicked) return { verb: "Pressed", words: " The page heard no click of it, as where what is pressed is switched off, goes away or is covered meanwhile, or is a part that the browser works by itself. See what came of it." };
    if (!stopped) return { verb: "Clicked", words: "" };
    const other = await this.instead(stopped, spot);
    const see = stopped.led ? "" : " See what the page did, and click that by itself if you mean to.";
    const made = stopped.clicks - (stopped.kind === "leads" ? 1 : 0);
    if (count > 1 && (made > 0 || stopped.elsewhere)) return { verb: "Clicked", words: ` The page changed after ${made > 1 ? "two clicks" : "the first click"}. ${other}` };
    if (stopped.kind === "touch" || (stopped.kind === "pointerdown" && touched)) return { verb: "Touched", words: `${stopped.led ? "" : " What lay there changed as it was touched, before it was pressed."} ${other}${see}` };
    if (stopped.kind === "pointerdown") throw new Failed(`Not clicked: what lay there changed as the pointer came to it. ${other} Look again, then click what you mean to.`, "browser");
    return { verb: "Pressed", words: `${stopped.led ? "" : " What lay there changed as it was pressed."} ${other}${see}` };
  }

  /**
   * Draws the pointer from one place in the window to another. On a phone what was checked where it begins, and nothing
   * else, is told of a finger drawn so. Where the page takes that for itself, that is all, as the browser has it. Where it
   * does not, what a finger there would scroll is scrolled as far. Where the place it is to end at says of itself that it
   * deletes, pays or the like, nothing is drawn there, by a finger or a pointer. Where that place, or what lies around it,
   * says so as it is let go, or the place is in the page of another frame, the page is not told that it was: it may be
   * left holding it.
   */
  private async draw(from: { x: number; y: number }, to: { x: number; y: number }, { element, slot, place }: Found): Promise<Struck> {
    const [across, down] = [to.x - from.x, to.y - from.y];
    let taken = false;
    let changed = false;
    /** Whether the page was told that a finger was put down. */
    let touched = false;
    const loads = this.loads;
    const mayEnd = async (told: string): Promise<void> => {
      const against = await this.against(to);
      if (!against) return;
      await this.gate.over();
      throw new Failed(`Not dragged: the place it was to be let go at${await this.asNamed(against)} says that it deletes, cancels, pays or sends something to someone, and this run does none of that.${told} ${NOT_DRAGGED}`, "refused", DECLINED.drop);
    };
    if (this.session.phone) {
      await mayEnd("");
      const on = slot ?? element;
      for (let step = 0; step <= 11 && !changed; step++) {
        const [kind, part] = step === 0 ? ["touchstart", 0] as const : step <= 10 ? ["touchmove", step / 10] as const : ["touchend", 1] as const;
        const heard = await this.gate.finger(on, kind, [place[0] + across * part, place[1] + down * part], true);
        taken ||= heard === "taken";
        changed = heard === "changed";
        touched ||= !changed;
      }
      if (!taken && !changed && (await ask(on, scrollsUnder, [across, down] as const).catch(() => false))) {
        await this.page.mouse.move(from.x, from.y);
        await this.page.mouse.wheel(-across, -down);
        taken = true;
      }
    }
    const finger = this.session.phone ? " The page was told of a finger drawn there." : "";
    if (!taken && !changed) {
      await mayEnd(finger);
      await this.page.mouse.move(from.x, from.y);
      await this.page.mouse.down();
      await this.page.mouse.move(to.x, to.y, { steps: 10 });
      await this.page.mouse.up();
    }
    const stopped = await this.gate.over();
    if (this.gate.holding) this.heldIn = loads;
    const holding = this.heldIn === this.loads ? HOLDING : "";
    if (!stopped && changed) return { verb: touched ? "Dragged" : "Not dragged", words: ` The page went away meanwhile, or could not be told of all of it. See what it did.${holding}` };
    if (!stopped) return { verb: "Dragged", words: holding && ` The page may not have been told that it was let go there.${holding}` };
    if (["touchend", "pointerup", "mouseup", "drop", "dragend"].includes(stopped.kind)) {
      const on = stopped.on ?? (await this.at(to.x, to.y).catch(() => undefined))?.element;
      const named = on ? await this.asNamed(on) : "";
      const why = stopped.elsewhere ? "it lies in another page than the drag began in, and this run lets nothing go there" : "that place, or what lies around it, speaks of deleting, cancelling, paying or sending something to someone, or could not be checked";
      // The page has heard the first part of a release, and may have done by that what it does.
      const begun = stopped.kind === "mouseup";
      this.stopped(
        begun
          ? `What lies there changed as it was let go${named}, and the page was told only a part of that: ${why}. See what the page did: do not repeat it, and report what depends on it as something this run could not check.${holding}`
          : `The page was not told that it was let go there${named}: ${why}.${finger}${holding} ${NOT_DRAGGED}`,
        DECLINED.drop,
      );
      return { verb: begun ? "Dragged" : "Not dragged", words: "" };
    }
    const words = await this.instead(stopped, from);
    if (stopped.kind === "pointerdown" && !this.session.phone) throw new Failed(`Not dragged: what lay where the drag begins changed before the pointer went down. ${words} Look again, then retry.`, "browser");
    // By a click the page has heard all of the drag already.
    if (stopped.clicks > 0 || stopped.kind === "click") return { verb: "Dragged", words: ` What lay where the drag begins changed as it was pressed. ${words}` };
    return { verb: "Not dragged", words: ` What lay where the drag begins changed as it was ${stopped.kind === "touch" || stopped.kind === "pointerdown" ? "touched" : "pressed"}. ${words}${holding} ${NOT_DRAGGED}` };
  }

  /**
   * Where an element is pressed: the middle of what of it lies in the window and is not cut off, or of one of its lines
   * (the middle of a link that runs over two lies beside both), where the browser's own hit test finds the element, or
   * something in it, or its label. `there` is what was found. `over`: nowhere is it found, and `there` lies over its
   * middle. Undefined where nothing of it lies in the window.
   */
  private async spotOn(element: ElementHandle<Element>): Promise<{ x: number; y: number; there: Found; over: boolean } | undefined> {
    const box = await element.boundingBox().catch(() => null);
    if (!box) return undefined;
    const lines = await ask(element, (one) => {
      const own = one.getBoundingClientRect();
      return Array.from(one.getClientRects()).slice(0, 8).map((part) => [part.left - own.left, part.top - own.top, part.width, part.height] as const);
    }).catch(() => []);
    let first: { x: number; y: number; there: Found; over: boolean } | undefined;
    // What of it is not cut off by what holds it, as the browser itself works that out, once it has drawn the page.
    const seen = await element
      .evaluate(
        (one) =>
          new Promise<readonly [number, number, number, number] | null>((resolve) => {
            const watch = new IntersectionObserver(([found]) => {
              watch.disconnect();
              const [own, part] = [found!.boundingClientRect, found!.intersectionRect];
              resolve(part.width >= 1 && part.height >= 1 ? [part.left - own.left, part.top - own.top, part.width, part.height] : null);
            });
            watch.observe(one);
            setTimeout(() => resolve(null), 500);
          }),
      )
      .catch(() => null);
    for (const [left, top, width, height] of [seen ?? ([0, 0, box.width, box.height] as const), ...lines]) {
      const [x0, x1] = [Math.max(0, box.x + left), Math.min(this.size.width, box.x + left + width)];
      const [y0, y1] = [Math.max(0, box.y + top), Math.min(this.size.height, box.y + top + height)];
      if (!(x1 - x0 >= 1 && y1 - y0 >= 1)) continue;
      // Whole numbers: the hit test takes no others, and what it is asked of is what is pressed.
      const [x, y] = [Math.min(this.size.width - 1, Math.round((x0 + x1) / 2)), Math.min(this.size.height - 1, Math.round((y0 + y1) / 2))];
      const hit = await this.at(x, y);
      if (!hit) continue;
      const own = await ask(element, LIES_IN, undefined, { beside: hit.slot ?? hit.element }).catch(() => false);
      const spot = { x, y, there: hit, over: !own };
      if (own) return spot;
      first ??= spot;
    }
    return first;
  }

  private pathOf(address: string): string {
    try {
      const url = new URL(address);
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return "/";
    }
  }

  /** `own`: the page asked for was opened, so what a limit stopped since is what that page did by itself as it loaded: told in a note and listed, and the step stands. */
  private async arrived(done: string, own = false): Promise<Outcome> {
    await this.calm(4_000);
    const said = (await this.session.guard?.after("navigate", done)) ?? done;
    if (own) {
      for (const stop of this.stops.splice(0)) {
        this.note(stop.words, stop.on);
        this.list(stop.declined);
      }
    }
    if (!this.landed) {
      // Where the start address led is the page under test, if the site sent it on within itself.
      try {
        const at = new URL(this.page.url());
        this.landed = at.origin === this.origin ? at : this.start;
      } catch {
        this.landed = this.start;
      }
    }
    return this.resultOf(said, keptWords(this.shown(this.page.url())), true);
  }

  /** Said of an element another lies over, on a phone. `what`: the other, as the page names it. */
  private covered(ref: string, what: string): string {
    return `${ref} is covered by something else on the page${what ? ` (as the page names it: ${what})` : ""}, which would take the click. Deal with what covers it first, or scroll.`;
  }

  private async click(member: "left_click" | "double_click" | "triple_click", target: Target, modifiers: string | undefined): Promise<Outcome> {
    const count = member === "left_click" ? 1 : member === "double_click" ? 2 : 3;
    const held = heldKeys(modifiers);
    let element: ElementHandle<Element> | undefined;
    /** What the click lands on, when that is not the element named: the checks are made of both. */
    let struck: ElementHandle<Element> | undefined;
    /** Where the click is made, and of what, where that is by the place and not by the browser's own way to an element. */
    let spot: { x: number; y: number } | undefined;
    let aim: Found | undefined;
    if (target.type === "coordinate") {
      if (target.x < 0 || target.y < 0 || target.x >= this.size.width || target.y >= this.size.height) throw new Failed(`(${target.x}, ${target.y}) is outside the window (${this.size.width}×${this.size.height}). Scroll what you want into view first.`, "form");
      const found = await this.at(target.x, target.y);
      if (!found) throw new Failed(`Nothing is at (${target.x}, ${target.y}).`, "not-found");
      ({ element, slot: struck } = found);
      spot = target;
      aim = found;
    } else {
      const named = this.locator(target.ref);
      element = (await named.elementHandle({ timeout: 4_000 }).catch(() => null)) ?? undefined;
      if (!element) throw new Failed(this.stale(target.ref), "not-found");
      // A reference names what the page's tree shows, and the tree does not show into a closed component. The click
      // lands in the middle of the element: if what is there lies in such a component, that is what is checked.
      await named.scrollIntoViewIfNeeded({ timeout: 4_000 }).catch(() => undefined);
      if (this.session.phone || count > 1) {
        // What is there is found first and checked, and the press is held to it: what is told of a finger, or a first click, may change it.
        // One that is only said to be off (aria-disabled) can be pressed, and may well answer.
        if (await ask(element, (one) => one.matches(":disabled")).catch(() => false)) throw new Failed(`Not clicked: ${target.ref} is switched off (disabled) on the page, and a click on it does nothing.`, "browser");
        const found = await this.spotOn(element);
        if (!found) throw new Failed(`Nothing of ${target.ref} lies in the window, so it cannot be clicked. Look at the page again.`, "browser");
        if (found.over) throw new Failed(this.covered(target.ref, await this.describe(found.there.element)), "browser");
        spot = { x: found.x, y: found.y };
        aim = found.there;
        if (found.there.closed) element = found.there.element;
        else struck = found.there.slot ?? found.there.element;
      }
      const box = spot ? null : await element.boundingBox().catch(() => null);
      if (box) {
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        if (x >= 0 && y >= 0 && x < this.size.width && y < this.size.height) {
          const inside = await this.at(x, y);
          if (inside?.closed) element = inside.element;
          else struck = inside && (inside.slot ?? inside.element);
        }
      }
    }
    const what = await this.describe(element);
    for (const one of struck ? [element, struck] : [element]) {
      if (count > 1) await this.onceOnly(one);
      await this.mayLeave(one);
      await this.maySend(one, false);
    }
    await this.session.guard?.before("click", { element, ...(struck ? { landsOn: struck } : {}) });
    // The page's background is no part of the page: a click on empty space is shown on no element.
    if (what !== BACKGROUND) this.hold(element);
    this.session.acting = "click";
    await this.opened("Not clicked");
    let done: Struck = { verb: "Clicked", words: "" };
    for (const key of held) await this.page.keyboard.down(key);
    try {
      if (spot && aim) done = await this.strike(spot, aim.slot ?? aim.element, aim.place, count);
      // By reference the browser checks first that the click would reach the element: one covered by another is not clicked, and the model is told what covers it.
      else if (target.type === "ref") {
        const clicked = await this.locator(target.ref).click({ timeout: 4_000 }).catch((error: unknown) => ({ error }));
        done = await this.struck(count, undefined, false, clicked === undefined);
        if (clicked && done.words === "") throw clicked.error;
      }
    } catch (error) {
      if (error instanceof Failed) throw error;
      // What covers it is told by its first tag. A value in it may hold the mark a tag ends with: values are taken out first.
      await this.refresh();
      const words = this.takenOut((error as Error).message);
      const covering = /<([^>]{1,160})>[^\n]*intercepts pointer events/.exec(words);
      if (covering) throw new Failed(`${target.type === "ref" ? target.ref : "That place"} is covered by something else on the page (its markup, in quotes as the page's own: ${this.told(covering[1]!, 160)}), which would take the click. Deal with what covers it first, or scroll.`, "browser");
      throw error;
    } finally {
      for (const key of [...held].reverse()) await this.page.keyboard.up(key).catch(() => undefined);
    }
    const named = what === BACKGROUND ? ` (${BACKGROUND}, no part of the page)` : what ? ` (as the page names it: ${what})` : "";
    return this.acted("click", target.type === "coordinate" ? `${done.verb === "Touched" ? "Touched the page" : done.verb} at (${target.x}, ${target.y})${named}.${done.words}` : `${done.verb} ${target.ref}${named}.${done.words}`, what);
  }

  /**
   * The element a click at a place in the window would land on, for the checks made before the click: the one the
   * browser's own hit test finds, which also sees into a closed shadow tree. `closed`: it lies in one. The frames on the
   * way to it are found first: the hit test stops at one that runs in a process of its own, and goes on inside it. Where
   * the element cannot be handed over (a frame that cannot be read, a component that cannot be reached), the place is
   * refused: nothing is clicked on a guess.
   * `slot`: where the element is a component and what is there is words of its own, the slot it shows them in, which is
   * what a click lands on (`slotAt`).
   */
  private async at(x: number, y: number): Promise<Found | undefined> {
    const deepest = (scope: Page | Frame, px: number, py: number) =>
      askElement(
        scope,
        (document: Document, [left, top]: number[]) => {
          let found = document.elementFromPoint(left!, top!);
          for (let depth = 0; depth < 8 && found?.shadowRoot; depth++) {
            const inner = found.shadowRoot.elementFromPoint(left!, top!);
            if (!inner || inner === found) break;
            found = inner;
          }
          return found;
        },
        [px, py],
      );
    const frames: { frame: Frame; x: number; y: number }[] = [];
    let scope: Page | Frame = this.page;
    let px = x;
    let py = y;
    for (let depth = 0; depth < 8; depth++) {
      const handle: ElementHandle<Element> | undefined = await deepest(scope, px, py).catch(() => undefined);
      if (!handle) {
        if (depth === 0) return undefined;
        break;
      }
      const frame: Frame | null = await handle.contentFrame().catch(() => null);
      if (!frame) break;
      // Where the frame's own page begins in the window it lies in: inside its border and its padding.
      const inner = await ask(handle, (node) => {
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return [box.left + node.clientLeft + (parseFloat(style.paddingLeft) || 0), box.top + node.clientTop + (parseFloat(style.paddingTop) || 0)];
        })
        .catch(() => undefined);
      if (!inner) break;
      px -= inner[0]!;
      py -= inner[1]!;
      frames.push({ frame, x: px, y: py });
      scope = frame;
    }
    let hit: { closed: boolean; element?: ElementHandle<Element> };
    try {
      hit = await this.hit(x, y, frames, true);
    } catch (error) {
      if (process.env.RELEASEPROOF_DEBUG === "on") console.error(error);
      throw new Failed("What is at that place could not be checked just now (the page may be changing). Look again, then retry.", "browser");
    }
    // The node the browser's own hit test found is what a click lands on: it follows a frame that is scaled or turned.
    if (hit.element) {
      const slot = hit.closed ? undefined : await askElement(hit.element, slotAt, [px, py] as const).catch(() => undefined);
      return { element: hit.element, closed: hit.closed, place: [px, py], ...(slot ? { slot } : {}) };
    }
    throw new Failed(HIDDEN_WORDS, "refused", DECLINED.hidden);
  }

  /**
   * The browser's own hit test at a place in the window. `closed`: what is there lies in a closed shadow tree, or in a
   * frame the test cannot follow. `element`: the node it found, when it is in a closed tree or `wanted`, and could be
   * handed over; absent when it could not.
   */
  private async hit(x: number, y: number, frames: readonly { frame: Frame; x: number; y: number }[], wanted: boolean): Promise<{ closed: boolean; element?: ElementHandle<Element> }> {
    let control = await this.controlOf();
    const made: CDPSession[] = [];
    try {
      let px = x;
      let py = y;
      let next = 0;
      for (let hop = 0; hop < 8; hop++) {
        // The browser's hit test takes a place in the document, not in the window: on a page scrolled down, a place in
        // the window names another element, or none. Where the document is scrolled to is asked of the browser itself.
        const scrolled = await control
          .send("Page.getLayoutMetrics")
          .then((metrics) => ({ x: metrics.cssVisualViewport.pageX, y: metrics.cssVisualViewport.pageY }))
          .catch(() => ({ x: 0, y: 0 }));
        const found = await control.send("DOM.getNodeForLocation", { x: Math.round(px + scrolled.x), y: Math.round(py + scrolled.y), includeUserAgentShadowDOM: false, ignorePointerEventsNone: false });
        // The facts are asked in a world of script of the engine's own, where nothing the page defined is in the way.
        const world = await control.send("Page.createIsolatedWorld", { frameId: found.frameId, worldName: OWN_WORLD });
        const apart = await control.send("DOM.resolveNode", { backendNodeId: found.backendNodeId, executionContextId: world.executionContextId });
        if (!apart.object.objectId) throw new Error("The node at that place could not be resolved.");
        const facts = (await control.send("Runtime.callFunctionOn", { objectId: apart.object.objectId, functionDeclaration: HIT_FACTS, returnByValue: true })).result.value as { closed: boolean; frame: boolean };
        if (facts.frame) {
          // The hit test stops at a frame that runs in a process of its own: it goes on in that frame's own channel.
          let own: CDPSession | undefined;
          while (next < frames.length && !own) {
            const candidate = frames[next]!;
            next += 1;
            own = await this.session.context.newCDPSession(candidate.frame).catch(() => undefined);
            if (own) {
              px = candidate.x;
              py = candidate.y;
            }
          }
          if (!own) return { closed: true };
          made.push(own);
          control = own;
          continue;
        }
        if (!facts.closed && !wanted) return { closed: false };
        // Handed over through the page's own world, under a name made for this one use.
        const name = `__rp_${randomBytes(12).toString("hex")}`;
        const here = await control.send("DOM.resolveNode", { backendNodeId: found.backendNodeId });
        if (!here.object.objectId) return { closed: facts.closed };
        await control.send("Runtime.callFunctionOn", { objectId: here.object.objectId, functionDeclaration: HAND_OVER, arguments: [{ value: name }] });
        // The element taken is matched to the node by a signal, in the run's own world. An element that does not carry the signal is not taken.
        const signal = `__rp_${randomBytes(12).toString("hex")}`;
        await control.send("Runtime.callFunctionOn", { objectId: apart.object.objectId, functionDeclaration: LISTEN, arguments: [{ value: signal }] });
        let element: ElementHandle<Element> | undefined;
        // Looked for in every frame of the page: the node is in the one the browser found it in.
        for (const scope of this.page.frames()) {
          const taken = await scope
            .evaluateHandle((held) => {
              const all = window as unknown as Record<string, unknown>;
              const node = all[held] ?? null;
              delete all[held];
              return node;
            }, name)
            .catch(() => undefined);
          const one = taken?.asElement() as ElementHandle<Element> | null | undefined;
          if (one && !element) element = one;
        }
        if (element) await ask(element, (node, signal) => void node.dispatchEvent(new Event(signal)), signal).catch(() => undefined);
        const heard = (await control.send("Runtime.callFunctionOn", { objectId: apart.object.objectId, functionDeclaration: HEARD, arguments: [{ value: signal }], returnByValue: true })).result.value === true;
        if (!heard) element = undefined;
        return { closed: facts.closed, ...(element ? { element } : {}) };
      }
      return { closed: true };
    } finally {
      for (const one of made) await one.detach().catch(() => undefined);
    }
  }

  /**
   * What holds the focus, followed into open shadow trees and frames within frames. `editable`: it takes text.
   * `hidden`: the focus lies where the run cannot look, so a key that activates it cannot be checked first. That is
   * read from what the page shows of it: an element that cannot take the focus itself holds it only for something
   * inside a closed shadow tree, and a custom element with no open tree may.
   */
  private async focus(): Promise<{ element?: ElementHandle<Element>; editable: boolean; hidden: boolean }> {
    let scope: Page | Frame = this.page;
    let held: ElementHandle<Element> | undefined;
    for (let depth = 0; depth < 8; depth++) {
      const handle: ElementHandle<Element> | undefined = await askElement(scope, (document: Document) => {
        let active = document.activeElement;
        for (let down = 0; down < 8 && active?.shadowRoot?.activeElement; down++) active = active.shadowRoot.activeElement;
        return !active || active === document.body || active === document.documentElement ? null : active;
      }).catch(() => undefined);
      if (!handle) break;
      held = handle;
      const frame: Frame | null = await handle.contentFrame().catch(() => null);
      if (!frame) break;
      scope = frame;
    }
    if (!held) return { editable: false, hidden: false };
    const facts = await ask(held, (node) => {
        const tag = node.tagName;
        const type = node instanceof HTMLInputElement ? node.type : "";
        const editable = tag === "TEXTAREA" || (tag === "INPUT" && !["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(type)) || (node as HTMLElement).isContentEditable;
        const takesFocus = editable || node.matches("a[href], area[href], button, input, select, textarea, summary, iframe, frame, object, embed, [tabindex], audio[controls], video[controls]");
        const custom = tag.includes("-") && node.shadowRoot === null;
        return { editable, hidden: !takesFocus || custom };
      }).catch(() => ({ editable: false, hidden: true }));
    return { element: held, ...facts };
  }

  /**
   * What an element is, in a few words of the page's own: its role and its name, the name in quotes and through
   * `pageWords`. Never a value it holds, and never what was typed into it. Where the element is the page's body or
   * the document itself (a click on empty space), it is named as that, in the run's words and with none of the page's.
   * The role stands outside quotes: it is one plain word.
   */
  private async describe(element: ElementHandle<Element>): Promise<string> {
    const named = await askElement(element, (node: Element) => node.closest("a, button, [role], input, select, textarea, label, summary") ?? node).catch(() => undefined);
    if (!named) return "";
    const words = await ask(
      named,
      (named, most, node) => {
        const tag = named.tagName.toLowerCase();
        // The page's body, or the document itself: no part of the page, and all the page's text is not its name.
        if (tag === "body" || tag === "html") return { role: "", name: "" };
        const type = (named.getAttribute("type") ?? "").toLowerCase();
        const pressed = ["button", "submit", "reset", "image"].includes(type);
        const implied =
          tag === "a" ? "link" : tag === "button" || tag === "summary" ? "button" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox" : tag === "img" ? "img" : tag === "input" ? (type === "checkbox" || type === "radio" ? type : pressed ? "button" : type === "range" ? "slider" : type === "search" ? "searchbox" : "textbox") : tag;
        const role = ((named.getAttribute("role") ?? implied).replace(/[^a-z]/gi, "").toLowerCase() || "element").slice(0, 30);
        const field = named instanceof HTMLInputElement || named instanceof HTMLTextAreaElement || named instanceof HTMLSelectElement;
        // A field's name is its label, never what it holds; what can be typed into has no name taken from its text.
        const name = named.getAttribute("aria-label") ?? (field ? (named.labels?.[0]?.textContent ?? named.getAttribute("placeholder") ?? (pressed ? named.getAttribute("value") : null) ?? named.getAttribute("name")) : (named as HTMLElement).isContentEditable || (node as HTMLElement).isContentEditable || named.querySelector('input, textarea, select, [contenteditable]:not([contenteditable="false"])') ? "" : named.textContent) ?? "";
        return { role, name: name.replace(/\s+/g, " ").trim().slice(0, most) };
      },
      MOST_OF_A_NAME,
      { beside: element },
    ).catch(() => undefined);
    if (!words) return "";
    if (words.role === "") return BACKGROUND;
    // A field that holds a secret by its purpose has no name given: a page may name it by what it holds.
    const facts = await ask(named, FIELD_FACTS, SECRET_FIELDS).catch(() => undefined);
    if (facts === undefined || (facts !== null && (facts.secret || facts.values.some((value) => this.held.found(value))))) return `${words.role} (a field that holds a secret)`;
    // The page may have filled another field since the last step, and have named this element after it. Read now and not
    // only as the step's words leave: the action may take the page away, and its fields with it.
    await this.refresh();
    return `${words.role} ${this.told(words.name, 80)}`;
  }

  private stale(ref: string): string {
    return `Error: ${ref} is stale or not found on the current page. Re-read the page to get fresh references.`;
  }

  private locator(ref: string): Locator {
    const own = this.refs.get(ref);
    if (!own) throw new Failed(this.stale(ref), "not-found");
    return this.page.locator(`aria-ref=${own}`);
  }

  /** The model's name for one of the browser's references, given out once and kept until the document changes. */
  private name(own: string): string {
    const known = this.named.get(own);
    if (known) return known;
    const name = `ref_${++this.count}`;
    this.named.set(own, name);
    this.refs.set(name, own);
    return name;
  }

  /** The page as a tree, without what its secret fields hold. They are read before it and after: the page may go on in between. */
  private async tree(ref?: string): Promise<Line[]> {
    await this.refresh(true);
    const known = this.secretKnown;
    const snapshot = ref === undefined ? await this.page.ariaSnapshot({ mode: "ai", boxes: true, timeout: 8_000 }) : await this.locator(ref).ariaSnapshot({ mode: "ai", boxes: true, timeout: 8_000 });
    const lines = linesOf(this.held.scrub(covered(this.session.vault.scrub(snapshot), await this.secrets())));
    this.secretKnown ||= known;
    await this.coverSecrets(lines);
    return lines;
  }

  /**
   * Takes out of the tree the value of every field that holds a secret by its purpose (a password, a card number, a
   * one-time code, a key: `FIELD_FACTS`), or that holds a value kept as a secret, as every picture has them covered.
   * The tree gives a field's value on its line; whether a field is secret is asked of the page, element by element,
   * and one that cannot be asked is taken as secret. So are those not asked in time: each that has gone is waited for.
   */
  private async coverSecrets(lines: Line[]): Promise<void> {
    const fields = lines.filter((line) => HOLDS_A_VALUE.has(line.role) && line.ref !== undefined);
    if (fields.length === 0 || !this.secretKnown) return;
    const until = Date.now() + MOST_ASKING_MS;
    for (const [index, line] of fields.entries()) {
      const secret =
        index >= MOST_FIELDS_ASKED ||
        Date.now() > until ||
        (await ask(this.page.locator(`aria-ref=${line.ref}`), FIELD_FACTS, SECRET_FIELDS, { timeout: 1_500 })
          .then((facts) => facts !== null && (facts.secret || facts.values.some((value) => this.held.found(value))))
          .catch(() => true));
      if (secret) {
        line.words = withoutValue(line.words);
        // A list of choices that holds a secret shows it in its choices, and a field with a placeholder in a line of its own: they go with it.
        const from = lines.indexOf(line);
        for (let below = from + 1; below < lines.length && lines[below]!.depth > line.depth; below++) {
          if (lines[below]!.role === "option") lines[below]!.words = "option [not shown: a choice of a field that holds a secret]";
          else if (lines[below]!.role !== "/placeholder") lines[below]!.words = withoutValue(lines[below]!.words);
        }
      }
    }
  }

  /** Whether the last reading of the page's fields found one that holds a secret (`fields`). */
  private secretKnown = false;

  /**
   * Every field of the page, as the browser itself holds the page: through frames, open components and closed ones,
   * which no script of the page's own world can look into. Each is asked what it is and what it holds in a world of
   * script of the run's own (`FIELD_FACTS`), and what a field that holds a secret holds is kept (`Held`).
   *
   * `places`: also where each secret is drawn in the window, for a picture. `area`: where a field that holds a secret
   * is drawn; for one in a frame, the whole of the frame, as every picture of the engine covers a frame that holds
   * such a field. And every other place where the page draws a kept value as its own text: in a text of the page
   * (also one that several elements make up, and a choice of a list), in the words of a button, in a placeholder, in
   * the words that stand for a picture. Each comes back as a secret field with no value and its area.
   * `uncoverable`: a secret is drawn where its place in the window could not be read. `unread`: the page has more
   * fields than are read, so one that holds a secret may have been missed. No picture is given in either case.
   *
   * Not found: what a canvas draws, and text that a style sheet makes (`content`): neither is text of the page.
   */
  private async fields(places = true): Promise<{ secret: boolean; values: string[]; area?: Area }[] & { uncoverable?: boolean; unread?: boolean }> {
    const found: { secret: boolean; values: string[]; area?: Area }[] & { uncoverable?: boolean; unread?: boolean } = [];
    type Node = { nodeType: number; nodeName: string; nodeValue?: string; backendNodeId: number; frameId?: string; attributes?: string[]; children?: Node[]; shadowRoots?: Node[]; shadowRootType?: string; contentDocument?: Node };
    /** The frame a node's document is in, and the frame of the scope's own document it lies under, if any. */
    type Where = { frameId: string; under?: number };
    const scopes: { control: CDPSession; frameId: string; whole?: () => Promise<Area | undefined> }[] = [{ control: await this.controlOf(), frameId: this.mainId || (await (await this.controlOf()).send("Page.getFrameTree")).frameTree.frame.id }];
    for (const frame of this.page.frames()) {
      if (frame === this.page.mainFrame()) continue;
      if (!this.apart.has(frame)) await this.listenApart(frame);
      const own = this.apart.get(frame);
      if (!own) continue;
      const id = await own.send("Page.getFrameTree").then((tree) => tree.frameTree.frame.id).catch(() => undefined);
      // A frame that is going away has no fields to read.
      if (id === undefined) continue;
      scopes.push({
        control: own,
        frameId: id,
        whole: async () => {
          const box = await (await frame.frameElement()).boundingBox();
          return box ? [box.x, box.y, box.width, box.height] : undefined;
        },
      });
    }
    const read: { facts: FieldFacts; scope: number; under?: number }[] = [];
    const walked: {
      control: CDPSession;
      worldOf: (frameId: string) => Promise<number>;
      frameArea: (under: number | undefined) => Promise<Area | undefined> | undefined;
      apart: boolean;
      texts: ({ node: Node; start: number } & Where)[];
      joined: string;
      attributed: ({ node: Node; words: string } & Where)[];
    }[] = [];
    for (const scope of scopes) {
      const { control } = scope;
      const { root } = (await control.send("DOM.getDocument", { depth: -1, pierce: true })) as unknown as { root: Node };
      // `closed`: in a closed component. `own`: in what the browser itself builds inside an element (a field's inner
      // parts), whose text is the element's value and not text of the page.
      const candidates: ({ node: Node; closed: boolean } & Where)[] = [];
      const texts: ({ node: Node; start: number } & Where)[] = [];
      const attributed: ({ node: Node; words: string } & Where)[] = [];
      const documents = new Map<string, number | undefined>();
      const parts: string[] = [];
      let length = 0;
      const walk: ({ node: Node; closed: boolean; own: boolean } & Where)[] = [{ node: root, frameId: scope.frameId, closed: false, own: false }];
      while (walk.length > 0) {
        const { node, frameId, under, closed, own } = walk.pop()!;
        const at: Where = { frameId, ...(under !== undefined ? { under } : {}) };
        if (node.nodeType === 9 && !documents.has(frameId)) documents.set(frameId, under);
        if (node.nodeType === 3 && places && !own && node.nodeValue) {
          texts.push({ node, start: length, ...at });
          parts.push(node.nodeValue);
          length += node.nodeValue.length;
        }
        if (node.nodeType === 1) {
          const name = node.nodeName.toUpperCase();
          const attributes = node.attributes ?? [];
          let field = name === "TEXTAREA" || name === "SELECT";
          let type = "";
          let value = "";
          for (let index = 0; index + 1 < attributes.length; index += 2) {
            const key = attributes[index]!;
            const words = attributes[index + 1]!;
            if (key === "type") type = words.toLowerCase();
            else if (key === "value") value = words;
            else if ((key === "contenteditable" && words !== "false") || (key === "role" && words === "textbox")) field = true;
            // Words an element may draw that are no text of the page: a placeholder, what stands for a picture, the name of a choice.
            else if (places && !own && words.length >= 3 && (key === "placeholder" || key === "alt" || (key === "label" && (name === "OPTION" || name === "OPTGROUP")))) attributed.push({ node, words, ...at });
          }
          if (name === "INPUT") {
            // Asked only where it may be a field: an input that is none by its kind is never one (`FIELD_FACTS`).
            field = !NO_FIELD.has(type);
            if (places && !own && DRAWS_ITS_VALUE.has(type) && value.length >= 3) attributed.push({ node, words: value, ...at });
          }
          if (field) candidates.push({ node, closed, ...at });
        }
        // Pushed last first, so that the texts are met as the page has them, first to last.
        if (node.contentDocument) walk.push({ node: node.contentDocument, frameId: node.frameId ?? node.contentDocument.frameId ?? frameId, under: under ?? node.backendNodeId, closed: false, own: false });
        const roots = node.shadowRoots ?? [];
        for (let index = roots.length - 1; index >= 0; index--) walk.push({ node: roots[index]!, ...at, closed: closed || roots[index]!.shadowRootType === "closed", own: own || roots[index]!.shadowRootType === "user-agent" });
        const children = node.children ?? [];
        for (let index = children.length - 1; index >= 0; index--) walk.push({ node: children[index]!, ...at, closed, own });
      }
      const worlds = new Map<string, Promise<number>>();
      const worldOf = (frameId: string): Promise<number> => {
        let world = worlds.get(frameId);
        if (!world) worlds.set(frameId, (world = control.send("Page.createIsolatedWorld", { frameId, worldName: OWN_WORLD }).then((made) => made.executionContextId)));
        return world;
      };
      const frames = new Map<number | "whole", Promise<Area | undefined>>();
      const frameArea = (under: number | undefined): Promise<Area | undefined> | undefined => {
        const key = under ?? (scope.whole ? "whole" : undefined);
        if (key === undefined) return undefined;
        let area = frames.get(key);
        if (!area) {
          const read: Promise<Area | undefined> =
            key === "whole"
              ? scope.whole!()
              : control.send("DOM.getBoxModel", { backendNodeId: key }).then(({ model }) => {
                  const xs = [model.border[0]!, model.border[2]!, model.border[4]!, model.border[6]!];
                  const ys = [model.border[1]!, model.border[3]!, model.border[5]!, model.border[7]!];
                  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] as Area;
                });
          frames.set(key, (area = read.catch(() => undefined)));
        }
        return area;
      };
      const index = walked.length;
      walked.push({ control, worldOf, frameArea, apart: scope.whole !== undefined, texts, joined: parts.join(""), attributed });
      const ask = async ({ node, frameId, under }: { node: Node } & Where): Promise<void> => {
        try {
          const resolved = await control.send("DOM.resolveNode", { backendNodeId: node.backendNodeId, executionContextId: await worldOf(frameId) });
          if (!resolved.object.objectId) return;
          const facts = (await control.send("Runtime.callFunctionOn", { objectId: resolved.object.objectId, functionDeclaration: FIELD_FACTS_SOURCE, arguments: [{ objectId: resolved.object.objectId }, { value: SECRET_FIELDS }], returnByValue: true })).result.value as FieldFacts | null;
          if (facts) read.push({ facts, scope: index, ...(under !== undefined ? { under } : {}) });
        } catch {
          // An element that went away while it was asked is in no picture taken from here on.
        }
      };
      if (candidates.length <= MOST_FIELDS_READ) await Promise.all(candidates.map(ask));
      else {
        // A page with very many fields: those of each document are asked together, which reaches all but the ones in
        // closed components; those are asked one by one, as far as that goes.
        const apart = candidates.filter((candidate) => candidate.closed);
        if (apart.length > MOST_FIELDS_READ) found.unread = true;
        await Promise.all(apart.slice(0, MOST_FIELDS_READ).map(ask));
        for (const frameId of new Set(candidates.filter((candidate) => !candidate.closed).map((candidate) => candidate.frameId))) {
          try {
            const answer = await control.send("Runtime.evaluate", { expression: `(${ALL_FIELD_FACTS})(${JSON.stringify(SECRET_FIELDS)}, ${MOST_FIELDS_AT_ONCE}, ${MOST_VALUES_AT_ONCE})`, contextId: await worldOf(frameId), returnByValue: true });
            const all = answer.exceptionDetails ? undefined : (answer.result.value as { fields: FieldFacts[]; unread: boolean } | undefined);
            if (!all || all.unread) found.unread = true;
            const under = documents.get(frameId);
            for (const facts of all?.fields ?? []) read.push({ facts, scope: index, ...(under !== undefined ? { under } : {}) });
          } catch {
            found.unread = true;
          }
        }
      }
    }
    // Kept before anything is compared with what is kept: a value read in this reading is found in this reading.
    this.held.add(read.filter(({ facts }) => facts.secret).flatMap(({ facts }) => facts.values));
    await Promise.all(
      read.map(async ({ facts, scope, under }) => {
        const secret = facts.secret || facts.values.some((value) => this.held.found(value) || (places && this.held.passedOver(value)));
        const drawn = facts.box[2] > 0 && facts.box[3] > 0;
        if (!places || !secret || !drawn) return void found.push({ secret, values: facts.values });
        // In the page's own document a field is where it says it is; in a frame, somewhere in the frame's box.
        const within = walked[scope]!.frameArea(under);
        const area = within === undefined ? (facts.box as Area) : await within;
        if (area === undefined && !walked[scope]!.apart) found.uncoverable = true;
        found.push({ secret, values: facts.values, ...(area ? { area } : {}) });
      }),
    );
    if (!places || this.held.all().length === 0) return found;
    // Where the page draws a kept value as text of its own, outside every field.
    for (const { control, worldOf, frameArea, apart, texts, joined, attributed } of walked) {
      const cover = async (under: number | undefined, drawn: Area[]): Promise<void> => {
        if (drawn.length === 0) return;
        const within = frameArea(under);
        // A little more than the letters' own boxes, which a letter may reach out of.
        if (within === undefined) return void found.push(...drawn.map(([left, top, width, height]) => ({ secret: true, values: [], area: [left - 3, top - 3, width + 6, height + 6] as Area })));
        const area = await within;
        if (area === undefined && !apart) found.uncoverable = true;
        if (area) found.push({ secret: true, values: [], area });
      };
      const starts = new Set(texts.map((text) => text.start));
      const pieces: { text: (typeof texts)[number]; from: number; to: number }[] = [];
      let first = 0;
      for (const [start, end] of this.held.spans(joined, (index) => starts.has(index))) {
        while (first + 1 < texts.length && texts[first + 1]!.start <= start) first += 1;
        for (let index = first; index < texts.length && texts[index]!.start < end; index++) {
          const text = texts[index]!;
          const from = Math.max(start, text.start) - text.start;
          const to = Math.min(end, text.start + text.node.nodeValue!.length) - text.start;
          if (to > from) pieces.push({ text, from, to });
        }
      }
      const named = attributed.filter((one) => this.held.found(one.words));
      if (pieces.length + named.length > MOST_PLACES) {
        found.uncoverable = true;
        continue;
      }
      await Promise.all([
        ...pieces.map(async ({ text, from, to }) => {
          try {
            const resolved = await control.send("DOM.resolveNode", { backendNodeId: text.node.backendNodeId, executionContextId: await worldOf(text.frameId) });
            if (!resolved.object.objectId) throw new Error("no text to ask");
            const answer = await control.send("Runtime.callFunctionOn", { objectId: resolved.object.objectId, functionDeclaration: TEXT_PLACES, arguments: [{ value: from }, { value: to }], returnByValue: true });
            if (answer.exceptionDetails || !Array.isArray(answer.result.value)) throw new Error("no answer");
            await cover(text.under, answer.result.value as Area[]);
          } catch {
            // The page's text holds a kept value, and where it is drawn could not be read.
            found.uncoverable = true;
          }
        }),
        ...named.map(async ({ node, under }) => {
          try {
            const { model } = await control.send("DOM.getBoxModel", { backendNodeId: node.backendNodeId });
            const xs = [model.border[0]!, model.border[2]!, model.border[4]!, model.border[6]!];
            const ys = [model.border[1]!, model.border[3]!, model.border[5]!, model.border[7]!];
            await cover(under, [[Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]]);
          } catch (error) {
            // An element that is not drawn has no box, and shows nothing. Any other failure leaves its place unknown.
            if (!/box model/i.test(String(error))) found.uncoverable = true;
          }
        }),
      ]);
    }
    return found;
  }

  /**
   * Reads what the page's fields that hold a secret hold now, and keeps every value for the rest of the test (`Held`).
   * Called before anything of the page is given out or written down. `strict`: a page that cannot be read gives
   * nothing out, so the failure is the caller's; otherwise the values kept so far stand.
   */
  async refresh(strict = false): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        this.secretKnown = (await this.fields(false)).some((field) => field.secret);
        return;
      } catch (error) {
        // A page between two documents cannot be read: asked once more, a moment later.
        if (attempt >= 2) {
          if (strict) throw error;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }

  /**
   * Where a secret is drawn in the window, for every picture of this session (`moreSecretAreas`): the fields that hold
   * one, by purpose and by value, through closed components and frames, and every place where the page repeats a kept
   * value as text of its own. A secret drawn where its place cannot be read fails this, and so does a page with more
   * fields than are read: then no picture is given or kept.
   */
  private async secretAreas(): Promise<Area[]> {
    const fields = await this.fields();
    const secret = fields.filter((field) => field.secret);
    this.secretKnown = secret.length > 0;
    if (fields.unread) {
      this.withheld = NOT_READ;
      throw new Error("the page has more fields than are read for what they hold");
    }
    if (fields.uncoverable) {
      this.withheld = NOT_COVERED;
      throw new Error("a secret is drawn where it could not be covered");
    }
    return secret.flatMap((field) => (field.area ? [field.area] : []));
  }

  /**
   * What the fields that hold a secret hold or have held, in every frame and component, open or closed: taken out of
   * whatever the model is given of the page, wherever the page repeats it (a name that refers to such a field, a role
   * that hides what the field is). The lines of the fields themselves are covered as well (`coverSecrets`).
   */
  private async secrets(): Promise<readonly string[]> {
    await this.refresh(true);
    return this.held.all();
  }

  private written(line: Line, depth = line.depth): string {
    const words = line.words.replace(/\[ref=([A-Za-z0-9]+)\]/, (_, own: string) => `[${this.name(own)}]`).replace(/^(\/url: )(.*)$/, (_, key: string, address: string) => `${key}${shownAddress(address.replace(/^"|"$/g, ""))}`);
    return `${"  ".repeat(depth)}- ${words}`;
  }

  private async readPage(filter: "interactive" | "all" | undefined, depth: number, ref: string | undefined): Promise<string> {
    // Asked first, so that the fields are read after it, and waited on last: a page that does not answer is given up on by the reading below.
    const asked = this.here();
    let lines: Line[];
    try {
      lines = await this.tree(ref);
    } catch (error) {
      if (error instanceof Failed) throw error;
      throw new Failed(ref === undefined ? NOT_READ_NOW : this.stale(ref), ref === undefined ? "browser" : "not-found");
    }
    const kept: string[] = [];
    if (filter === "interactive") {
      for (const line of lines) {
        if (line.box && inWindow(line.box, this.size) && (INTERACTIVE.has(line.role) || line.words.includes("[cursor=pointer]"))) kept.push(`${this.written(line, 0).replace(/:$/, "")} at ${middle(line.box, this.size)}`);
      }
    } else {
      // A line is kept when it lies in the window, or holds one that does; what belongs to a line (its address, its text) goes with it.
      const keep = lines.map((line) => filter === "all" || (line.box !== undefined && inWindow(line.box, this.size)));
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]!;
        if (line.box === undefined && filter !== "all") {
          for (let above = index - 1; above >= 0; above--) {
            if (lines[above]!.depth < line.depth) {
              keep[index] = keep[above]!;
              break;
            }
          }
        }
      }
      // Ancestors of what is kept are kept too, so that the tree still reads as one.
      let need = Infinity;
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]!;
        if (keep[index]) need = Math.min(need === Infinity ? line.depth : need, line.depth);
        else if (line.depth < need && need !== Infinity && line.box !== undefined) {
          keep[index] = true;
          need = line.depth;
        }
        if (line.depth === 0) need = Infinity;
      }
      const base = lines[0]?.depth ?? 0;
      for (const [index, line] of lines.entries()) if (keep[index] && line.depth - base < depth) kept.push(this.written(line));
    }
    const head = `${(await asked).words}${filter === "all" ? " The whole page:" : filter === "interactive" ? " What can be acted on in the window:" : " What the window shows (use filter \"all\" for the whole page):"}`;
    if (kept.length === 0) return `${head}\n[Nothing${filter === "all" ? "" : " in the window"}.]`;
    const body = kept.join("\n");
    return body.length > MOST_TEXT ? `${fromPage(head, body.slice(0, MOST_TEXT))}\n[Cut at ${MOST_TEXT} characters of ${body.length}. Narrow it with a smaller depth or a ref.]` : fromPage(head, body);
  }

  private async find(query: string): Promise<string> {
    const lines = await this.tree().catch(() => {
      throw new Failed(NOT_READ_NOW);
    });
    const wanted = query.toLowerCase().split(/[^\p{L}\p{N}×]+/u).filter((word) => word.length > 1 && !["the", "an", "of", "for", "to", "in", "on", "with", "and", "that", "this"].includes(word));
    if (wanted.length === 0) throw new Failed("Say what to look for in a few words.", "form");
    const scored: { score: number; line: Line }[] = [];
    for (const line of lines) {
      if (line.ref === undefined || line.box === undefined) continue;
      const words = line.words.toLowerCase();
      // A name is told to the model without the characters that are not seen (`plain`), and it asks by the name it
      // was told: a word is looked for in the name as the page holds it and as it was told.
      const told = plain(words);
      const role = ROLE_WORDS[line.role] ?? [line.role];
      let score = 0;
      for (const word of wanted) {
        if (role.includes(word)) score += 1;
        else if (words.includes(word) || told.includes(word)) score += 2;
      }
      if (score > 0) scored.push({ score: score + (inWindow(line.box, this.size) ? 0.5 : 0), line });
    }
    if (scored.length === 0) return `Nothing on the page matches "${query.slice(0, 80)}" by role or name. It may be drawn without a name: look at a screenshot, or read the page.`;
    scored.sort((one, other) => other.score - one.score);
    return fromPage(
      "What on the page matches, by role and name:",
      scored
        .slice(0, 20)
        .map(({ line }) => `${this.written(line, 0).replace(/:$/, "")} ${inWindow(line.box!, this.size) ? `at ${middle(line.box!, this.size)}` : "(outside the window: scroll_to it)"}`)
        .join("\n"),
    );
  }
}
