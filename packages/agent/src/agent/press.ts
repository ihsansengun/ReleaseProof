// A press is made on what was checked, and on nothing else. The checks of a step read the page, and the press comes
// after them: a page may change in between, and while the press is on its way. So the press itself is judged in the page,
// by a script that is there before the page's own and hears every press before the page does. It reads what the press is
// about to land on with the safeguards' own reading (`READ_CONTROL`), in the same instant: no script of the page runs
// between that look and what the page then does. What reads as it did when the safeguards let the step through goes on.
// Anything else is stopped there: the page never hears of it, and the agent is told what it was.
//
// It is shut unless a step has opened it, for that step's press alone. So a press on a page that has opened meanwhile,
// or in a frame nobody looked at, is stopped as well.
import { randomBytes } from "node:crypto";
import { selectors, type BrowserContext, type CDPSession, type ElementHandle, type Frame, type Page } from "playwright";
import { ACTS_WHEN_OPENED, ALARMS, DESTRUCTIVE_PATH, READ_CONTROL, type ControlFacts } from "../execute/safeguards.ts";

/**
 * The world of script the engine has for itself in every document: it sees the page, and the page does not see it. The
 * gate runs in it, and is spoken to from outside the page's own world as well (`VOICE`).
 */
export const OWN_WORLD = "releaseproof";

/** What an address says that orders, pays, takes away or asks for something to be done, as the name or the value of what it asks for ("?add-to-cart=12", "?do=confirm"). */
const ACTS = /order|buy|purchas|pay|check-?out|cart|basket|subscri|delet|remov|cancel|confirm|submit|action|(^|&)(do|op|cmd|act)=/i;

/**
 * The gate. Runs in the engine's own world of every document, before any script of the page. It listens at the window, on
 * the way down, where nothing of the page can come before it. `channel` names the events the run speaks to it by
 * (`VOICE`), and `bell` those the page's own world tells it by (`doorbell`).
 */
const gate = (channel: string, bell: string): string => `(() => {
  const channel = ${JSON.stringify(channel)}, bell = ${JSON.stringify(bell)};
  const read = (el, pressed) => {
    const ownWords = true;
    ${READ_CONTROL}
    return { facts, within, thing: within || pressable, part: pressable || el, by: submits ? form : anchor, holds, seenOn, piece };
  };
  const alarms = ${ALARMS};
  const among = (some, all) => some.every((one) => all.includes(one));
  // What the browser does of itself once it is pressed: whether it sends a form, how and where to, or where it leads. What
  // follows the "?" of an address is no part of where a form is sent with GET. A link to a place on the page itself ("#more")
  // is held to that place alone (\`here\`): the page may give itself another address meanwhile, and the link asks for nothing.
  const leading = (submits, method, address) => {
    const to = submits && method === "get" ? address.split(/[?#]/)[0] : address;
    const [page, place] = submits || to === null ? [] : to.split(/(?=#)/);
    return { submits, method, to, here: place !== undefined && page === location.href.split("#")[0] ? place : null };
  };
  const leadsOf = ({ submits, method, action, href }) => leading(submits, method, submits ? action : href);
  const alike = (now, was) => now.submits === was.submits && now.method === was.method && (now.to === was.to || (now.here !== null && now.here === was.here));
  // An address may be set as a link or a button is pressed: to count what leads where, or to send what is written to a preview. The very same
  // link or form may be given another on its site, sent the same way, where neither the address as a whole nor what is new in it acts.
  const plain = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => new TextDecoder().decode(Uint8Array.from(run.slice(1).split("%"), (two) => parseInt(two, 16))));
  const opens = ${ACTS_WHEN_OPENED};
  const mayLead = (now, was) => {
    if (now.submits !== was.submits || now.method !== was.method || !URL.canParse(now.to) || !URL.canParse(was.to)) return false;
    const [to, from] = [new URL(now.to), new URL(was.to)];
    if (to.origin !== from.origin || !to.protocol.startsWith("http")) return false;
    const parts = (url) => [...url.pathname.split("/"), ...url.search.slice(1).split("&"), url.hash.slice(1)];
    // The address it had, taken along as it was ("/out?url=/teas"), is nothing new.
    const had = parts(from), whole = [from.href, from.pathname + from.search + from.hash, from.pathname];
    const fresh = parts(to).filter((part) => !had.includes(part)).map(plain).map((part) => whole.includes(part.split("=").slice(1).join("=")) ? part.split("=")[0] : part).join("&");
    const address = to.pathname + to.search + to.hash;
    return !${ACTS}.test(fresh) && !${DESTRUCTIVE_PATH}.test(fresh) && !opens(address) && !opens(plain(address));
  };
  const summed = (facts) => ({ leads: leadsOf(facts), name: facts.name, said: facts.said, alarms: alarms(facts) });
  const look = (el, pressed) => { const { facts, ...where } = read(el, pressed); return { el, ...where, ...summed(facts) }; };

  // What the step under way was let through on, what of its press was stopped, and what is in the components that show
  // nothing of themselves: an event names only the component.
  let step = null, stopped = null, clicks = 0, heard = false, watching = null, again = null, led = null, last = null;
  const closed = new WeakMap();
  // What the page heard go down and has not heard come up: it waits for that.
  const held = new Set();
  const comesUp = { pointerup: "pointerdown", mouseup: "mousedown", keyup: "keydown" };

  /**
   * Whether all that is new about a control is what it shows while the pointer is on it: a hint, the tools of a row, the
   * button of a card. So it is the very same control; everything it said before is still there, word for word; what has
   * come says by itself what a rule speaks of, and not only together with that; and the pointer is not on that line. What has
   * come and says nothing of the kind may lie under the pointer.
   */
  const showsMore = (now, was) => {
    if (!now.thing || now.thing !== was.thing || now.said.given.join("|") !== was.said.given.join("|")) return false;
    const had = was.said.own.flat(), left = [...had];
    if (!had.length && !was.said.given.join("")) return false;
    const acting = (parts) => alarms({ said: { given: [], own: [parts], around: [] } }).own;
    const come = (parts) => parts.filter((one) => { const at = left.indexOf(one); if (at >= 0) left.splice(at, 1); return at < 0; });
    const more = now.said.own.map((parts) => ({ parts, fresh: come(parts) })).filter(({ parts }) => !among(acting(parts), was.alarms.own));
    if (left.length || more.some(({ fresh }) => !acting(fresh).length)) return false;
    const isNew = (one) => !had.includes(one) && more.some(({ fresh }) => fresh.includes(one));
    // The pointer is on the words of the nearest part around it that says any.
    const says = (node) => [...(node.getAttribute("alt") ? [now.piece(" " + node.getAttribute("alt") + " ")] : []), ...now.seenOn(node).flat()];
    let at = now.el;
    while (at && at !== now.thing && !says(at).length) at = at.parentElement;
    if (!at || (at !== now.thing && !says(at).some((one) => had.includes(one)) && says(at).some(isNew))) return false;
    return !Array.from(at.childNodes).some((node) => node.nodeType === 3 && isNew(now.piece(node.nodeValue)));
  };
  /** Which of the things the step was let through on something still reads as, if any. \`arriving\`: the pointer has only just come to it. */
  const fits = (now, arriving = false) => step === null ? undefined : step.allowed.find((was) => {
    if (!(among(now.alarms.own, was.alarms.own) || (arriving && showsMore(now, was))) || !among(now.alarms.around, [...was.alarms.around, ...was.alarms.own]) || !among(now.alarms.form, was.alarms.form)) return false;
    // What holds the control hears a press of it as well: where the page keeps the rest of the press for that part, it is no more.
    if (was.within && !now.within && now.holds(now.el, was.within)) return now.leads.to === null;
    if (!alike(now.leads, was.leads) && !(now.by === was.by && now.name === was.name && mayLead(now.leads, was.leads))) return false;
    // Another that reads the same is what was checked, drawn anew. The same one may have other words by now: they were just held to the rules.
    if (now.name !== "" && now.name === was.name) return true;
    if (now.within || was.within) return now.within === was.within;
    const label = now.el.closest("label");
    return now.holds(now.part, was.part) || now.holds(was.part, now.part) || (label !== null && label.control === was.el);
  });
  // A place something is drawn to is held to what it says of itself: the area around it, and what else lies there, say what they are.
  const quiet = (now) => now.alarms.own.length + (step.drawn ? 0 : now.alarms.around.length) + now.alarms.form.length === 0;

  const takesText = (el) => el instanceof Element && (el.isContentEditable || el.matches("textarea, input:not([type=button], [type=submit], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color], [type=file])"));
  /** The innermost element an event is about to land on, also inside a component that shows nothing of itself. */
  const landing = (event) => {
    let on = event.composedPath()[0];
    if (!(on instanceof Element)) on = document.documentElement;
    const placed = event instanceof MouseEvent && (event.detail > 0 || event.clientX !== 0 || event.clientY !== 0);
    for (let depth = 0; depth < 20; depth++) {
      const inside = closed.get(on) || on.shadowRoot;
      const inner = inside && (placed ? inside.elementFromPoint(event.clientX, event.clientY) : inside.activeElement);
      if (!inner || inner === on || !inside.contains(inner)) break;
      on = inner;
    }
    return on;
  };
  const halt = (event) => { event.stopImmediatePropagation(); event.preventDefault(); };
  const stop = (event, on, kind = event.type) => { stopped ??= { kind, on, at: Date.now() }; halt(event); };
  const forget = () => { if (watching) watching.disconnect(); watching = again = null; };
  /**
   * Once the page has heard of an event, the browser goes where the control leads by then, or sends its form where it is
   * sent by then. So that is looked at after each thing the page changes while it hears of it, wherever in the page: another
   * base for its addresses, or a button put into another form, is no change of the control. Nor is a new address of the
   * page itself, of which the page's own world tells (\`doorbell\`). \`was\`: what it may lead to, and by which link or form.
   */
  const watch = (event, on, pressed, was) => {
    forget();
    led = was;
    again = () => {
      if (event.eventPhase === 0 || event.defaultPrevented) return forget();
      try {
        const now = look(on, pressed);
        if (alike(now.leads, was.leads) || (now.by === was.by && mayLead(now.leads, was.leads))) return;
      } catch (error) {}
      forget();
      stop(event, on, "leads");
    };
    watching = new MutationObserver(again);
    for (let root = on.getRootNode(); root; root = root instanceof ShadowRoot ? root.host.getRootNode() : null) watching.observe(root, { subtree: true, childList: true, attributes: true });
  };
  // Where the browser says itself that a press takes it somewhere, that is held to as well.
  navigation.addEventListener("navigate", (event) => {
    const by = event.sourceElement;
    if (!event.userInitiated || !by || led === null) return;
    const now = leading(led.leads.submits, led.leads.method, event.destination.url);
    if (alike(now, led.leads) || ((by === led.by || by.form === led.by) && mayLead(now, led.leads))) return;
    stop(event, by, "leads");
  }, true);

  const judge = (event) => {
    if (!event.isTrusted) return;
    const key = event.type.startsWith("key");
    // Any other key presses nothing by itself, and a space in a field is a space.
    if (key && event.key !== "Enter" && !(event.key === " " && !takesText(event.composedPath()[0]))) return;
    forget();
    const up = step !== null && held.has(comesUp[event.type]);
    if (stopped && !up) return halt(event);
    let on = null;
    try {
      on = landing(event);
      const now = look(on, key);
      // Held to the rules alone: what a button or a key comes up on where that is no other control but a layer or the like, for a page
      // that heard it go down waits for it; where a drag ends, which is no press; and what an arrow key chooses among several.
      const ruled = (up && (!now.thing || step.drawn)) || (step !== null && !stopped && (step.keys ? !key : step.drawn && ["pointerup", "mouseup", "drop"].includes(event.type)));
      const was = fits(now, event.type === "pointerdown" && clicks === 0);
      if (!was && !(ruled && quiet(now))) {
        // These come after the press was made, on whatever is there by then: the page is not told, and there is nothing to say of it.
        const after = event.type === "dblclick" || (event.type === "keyup" && (event.key === "Enter" || step === null || !step.allowed.some((was) => was.el === on)));
        // One that begins once the page has heard of another is a part of the same step, and no longer the pointer coming to it.
        return after ? halt(event) : stop(event, on, heard && event.type === "pointerdown" ? "next" : event.type);
      }
      heard = true;
      // What it shows while the pointer is on it, it may go on showing. Anything more is new again.
      if (was && event.type === "pointerdown") was.alarms.own = [...was.alarms.own, ...now.alarms.own];
      if (up) held.delete(comesUp[event.type]);
      else if (event.type.endsWith("down")) held.add(event.type);
      if (event.type === "click") clicks += 1;
      if (event.type === "click" || event.type === "keypress") watch(event, on, key, was && now.leads.to !== null ? was : now);
    } catch (error) {
      stop(event, on);
    }
  };
  /** A form that is sent by what was pressed, and not by the page of itself. */
  const sending = (event) => {
    if (!event.isTrusted || step === null) return;
    if (stopped) return halt(event);
    const by = event.submitter;
    const was = step.allowed.find((one) => one.leads.submits && (by === null ? one.el.form === event.target : one.within === by || one.el === by));
    if (was) watch(event, was.el, by === null, was);
  };
  // Added again, a listener stays where it is. Where the page was written anew, which takes every listener away, it is the first again.
  const listen = () => {
    for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu", "drop", "keydown", "keypress", "keyup"]) addEventListener(kind, judge, { capture: true, passive: false });
    addEventListener("submit", sending, true);
  };
  listen();
  visualViewport.addEventListener(bell + "-anew", listen);
  visualViewport.addEventListener(bell + "-renamed", () => { if (again) again(); });
  visualViewport.addEventListener(bell + "-closed", (event) => { closed.set(event.relatedTarget.host, event.relatedTarget); });

  /** Opens it for a step, which may let through more than one thing. */
  const begin = (number, drawn, keys) => {
    if (step === null || step.number !== number) { step = { number, drawn, keys, allowed: [] }; stopped = led = last = null; clicks = 0; heard = false; }
    listen();
  };
  const answers = {
    allow: ({ number, facts, drawn, keys }, on) => {
      begin(number, drawn, keys);
      if (keys) return {};
      for (let root = on.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) closed.set(root.host, root);
      step.allowed.push({ ...look(on, false), ...(facts ? summed(facts) : {}) });
      return {};
    },
    finger: (asked, on) => {
      if (!stopped && !fits(look(on, false))) stopped = { kind: "touch", on, at: Date.now() };
      return { fits: !stopped };
    },
    rests: ({ number }, on) => {
      // What is drawn may end in another page than it began in: a frame. It is let go of there, and nothing is pressed.
      begin(number, true);
      const now = look(on, false);
      return { rests: !!fits(now) || quiet(now) };
    },
    over: ({ began }) => {
      const was = stopped && stopped.at >= began ? stopped : null;
      const said = { stopped: was && was.kind, clicks };
      forget();
      // Asked once for each thing the step was let through on: the first answer stands.
      if (was) last = was.on;
      step = stopped = null;
      clicks = 0;
      return said;
    },
    which: () => {
      if (last) visualViewport.dispatchEvent(new DragEvent(channel + "-which", { relatedTarget: last }));
      return {};
    },
  };
  visualViewport.addEventListener(channel, (event) => {
    const asked = JSON.parse(event.dataTransfer.getData("text/plain"));
    event.dataTransfer.setData("text/plain", JSON.stringify({ answered: true, ...answers[asked.do](asked, event.relatedTarget) }));
  });
})();`;

/**
 * What only the page's own world can tell the gate, added to it before any script of the page: that a document is being
 * written anew, in the same instant and before what is written runs, for that takes every listener of its window away; what
 * is in a component that shows nothing of itself; and that the page gives itself another address, by which its links may
 * lead elsewhere. It changes nothing of what these functions do. The page can read the text of any function it can reach,
 * and that text names nothing: `bell` is held beside them.
 */
const doorbell = (bell: string): string => `(() => {
  "use strict";
  const [writtenAnew, renamedTo, closedTo] = ["-anew", "-renamed", "-closed"].map((what) => ${JSON.stringify(bell)} + what);
  const apply = Reflect.apply;
  const define = Object.defineProperty;
  const tell = EventTarget.prototype.dispatchEvent;
  const Plain = Event;
  const Naming = MouseEvent;
  const viewOf = Object.getOwnPropertyDescriptor(Document.prototype, "defaultView").get;
  const portOf = Object.getOwnPropertyDescriptor(window, "visualViewport").get;
  const documentOf = Object.getOwnPropertyDescriptor(Node.prototype, "ownerDocument").get;
  const ring = (document, event) => {
    try {
      const view = apply(viewOf, document, []);
      if (view) apply(tell, apply(portOf, view, []), [event]);
    } catch (e) {}
  };
  const put = (on, name, value) => define(on, name, { configurable: true, enumerable: true, writable: true, value });
  const { open, write, writeln } = Document.prototype;
  put(Document.prototype, "open", { open() { const made = apply(open, this, arguments); ring(this, new Plain(writtenAnew)); return made; } }.open);
  // Writing into a document that was closed opens it anew first: nothing is written, then the gate listens again, then what was given is written.
  // A page may take no plain words for markup: then nothing is what the browser itself vouches for.
  const nothing = window.trustedTypes ? trustedTypes.emptyHTML : "";
  const anew = (document) => { apply(write, document, [nothing]); ring(document, new Plain(writtenAnew)); };
  put(Document.prototype, "write", { write() { anew(this); return apply(write, this, arguments); } }.write);
  put(Document.prototype, "writeln", { writeln() { anew(this); return apply(writeln, this, arguments); } }.writeln);
  const { pushState, replaceState } = History.prototype;
  const renamed = () => ring(document, new Plain(renamedTo));
  put(History.prototype, "pushState", { pushState(data, unused) { apply(pushState, this, arguments); renamed(); } }.pushState);
  put(History.prototype, "replaceState", { replaceState(data, unused) { apply(replaceState, this, arguments); renamed(); } }.replaceState);
  const { attachShadow } = Element.prototype;
  put(Element.prototype, "attachShadow", { attachShadow(init) {
    const root = apply(attachShadow, this, arguments);
    if (root.mode === "closed") ring(apply(documentOf, this, []), new Naming(closedTo, { relatedTarget: root }));
    return root;
  } }.attachShadow);
})();`;

type Finger = readonly [kind: "touchstart" | "touchmove" | "touchend", x: number, y: number];
/**
 * Tells an element of a finger at a place in its page, as the browser tells of one, if it still is what was checked
 * (`fits`): asked and told in one go. "taken": the page took it for itself, and the browser then makes no press and no
 * scroll of it. Where it has come to be something else while the finger was on it, it is told that the touch was broken
 * off. Runs in the browser library's world (`VOICE`).
 */
const TELL_FINGER = `(one, [kind, x, y], fits) => {
  if (!fits && kind === "touchstart") return "changed";
  const finger = new Touch({ identifier: 1, target: one, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y, radiusX: 1, radiusY: 1, force: kind === "touchend" ? 0 : 1 });
  const down = kind === "touchend" || !fits ? [] : [finger];
  const taken = !one.dispatchEvent(new TouchEvent(fits ? kind : "touchcancel", { bubbles: true, cancelable: fits, composed: true, touches: down, targetTouches: down, changedTouches: [finger] }));
  return !fits ? "changed" : taken ? "taken" : "told";
}`;

/**
 * How the run speaks to the gate, and has it answer: through a selector engine of the browser library, which runs in a
 * world of script of its own. So nothing of the page hears what is said, nor can say anything itself, and nothing the
 * page has done to its own events is in the way. An event that both of the engine's worlds can hear carries the words, and
 * the element they are of; the answer comes back written on an element that is in no page.
 */
const VOICE = "rpgate";
const VOICE_SOURCE = `({
  query(root, body) { return this.queryAll(root, body)[0]; },
  queryAll(root, body) {
    const { channel, words, finger } = JSON.parse(decodeURIComponent(body));
    const letter = new DragEvent(channel, { relatedTarget: root, dataTransfer: new DataTransfer() });
    letter.dataTransfer.setData("text/plain", JSON.stringify(words));
    const found = [];
    // What a press was stopped on is handed over as the element it is.
    if (words.do === "which") visualViewport.addEventListener(channel + "-which", (event) => { found.push(event.relatedTarget); }, { once: true });
    visualViewport.dispatchEvent(letter);
    if (words.do === "which") return found;
    const answer = document.createElement("i");
    answer.title = letter.dataTransfer.getData("text/plain");
    if (finger) answer.title = (${TELL_FINGER})(root, finger, JSON.parse(answer.title).fits === true);
    return [answer];
  }
})`;
let voice: Promise<void> | undefined;
/** Once in a process: the browser library keeps a selector engine for every page it opens afterwards. */
function voiced(): Promise<void> {
  voice ??= selectors.register(VOICE, VOICE_SOURCE, { contentScript: true });
  // One that failed is tried again by the next session, not remembered.
  voice.catch(() => void (voice = undefined));
  return voice;
}

/**
 * What of a press the gate stopped. `kind`: at which event of it ("touch": before a finger was told of; "leads": it was
 * made, and where it led changed as the page heard of it, so the browser did not go there). `clicks`: how
 * many clicks were made before. `elsewhere`: on another page or in another frame than the one it began in. `on`: what it
 * would have landed on, where that can be told.
 */
export type Stopped = { readonly kind: string; readonly clicks: number; readonly elsewhere: boolean; readonly on?: ElementHandle<Element> };
type Passed = { readonly element: ElementHandle<Element>; readonly facts?: ControlFacts };
type Said = { answered?: boolean; stopped?: string | null; clicks?: number; rests?: boolean };

/** The run's side of the gate. */
export class PressGate {
  private readonly channel = `rp-${randomBytes(12).toString("hex")}`;
  private readonly bell = `rp-${randomBytes(12).toString("hex")}`;
  private number = 0;
  private began = 0;
  /** Something of each page the gate was opened in for the step under way, by which it is spoken to. */
  private opened: ElementHandle<Element>[] = [];
  /** Whether the browser made no click of the last press, as far as every page it was opened in could tell. */
  unclicked = false;

  constructor(private readonly page: Page) {}

  /** Puts the gate into every document that opens from now on. Before the first page is asked for. */
  async stand(context: BrowserContext, control: CDPSession): Promise<void> {
    await voiced();
    await context.addInitScript(doorbell(this.bell));
    await this.standIn(control);
  }

  /** The same through one channel of the browser: the window's, or that of a frame that runs apart from it. */
  async standIn(control: CDPSession): Promise<void> {
    await control.send("Page.addScriptToEvaluateOnNewDocument", { source: gate(this.channel, this.bell), worldName: OWN_WORLD, runImmediately: true });
  }

  /**
   * Opens the gate for one press of what the safeguards let through (`SessionGuard.passed`); what is given with no facts
   * is held to how it reads now. `drawn`: the press begins a drag, which may end elsewhere. False where the gate did
   * not answer: then nothing is to be pressed.
   */
  async open(passed: readonly Passed[], { drawn = false } = {}): Promise<boolean> {
    this.begin();
    for (const { element, facts } of passed) {
      this.opened.push(element);
      if (!(await this.say(element, { do: "allow", number: this.number, drawn, ...(facts ? { facts } : {}) }))) return false;
    }
    return passed.length > 0;
  }

  /** Opens it for a key that presses nothing by itself, in the pages that may hear it: a choice it makes among several is held to the rules on words alone. */
  async openForKeys(frames: readonly Frame[]): Promise<void> {
    this.begin();
    for (const frame of frames) {
      const root = await rootOf(frame);
      if (root && (await this.say(root, { do: "allow", number: this.number, keys: true }))) this.opened.push(root);
    }
  }

  private begin(): void {
    this.number += 1;
    this.began = Date.now();
    this.opened = [];
  }

  /** Tells of a finger what the step was let through on, and nothing that has come of it meanwhile. "changed" also where the page it lay on is gone. */
  async finger(on: ElementHandle<Element>, kind: Finger[0], [x, y]: readonly [number, number]): Promise<"told" | "taken" | "changed"> {
    const told = await this.ask(on, { do: "finger" }, [kind, x, y]);
    return told === "told" || told === "taken" ? told : "changed";
  }

  /** Whether what is drawn may be let go of on this, by what it says of itself. No answer is a no. */
  async rests(on: ElementHandle<Element>): Promise<boolean> {
    this.opened.push(on);
    return (await this.say(on, { do: "rests", number: this.number }))?.rests === true;
  }

  /** Shuts the gate again. What of the press it stopped, if anything: also on a page that has opened meanwhile, or in another frame. */
  async over(): Promise<Stopped | undefined> {
    this.unclicked = true;
    const asked = async (by: ElementHandle<Element> | undefined, all = false) => {
      const said = by && (await this.say(by, { do: "over", began: this.began }));
      if (said ? said.clicks : all) this.unclicked = false;
      return by && said?.stopped ? { said, by } : undefined;
    };
    let found: Awaited<ReturnType<typeof asked>>;
    // Each is asked, for that shuts it; the first that was stopped is what is told of.
    for (const by of this.opened.splice(0)) {
      const one = await asked(by, true);
      found ??= one;
    }
    // What the page it began in heard of it says nothing of the rest: another frame may lie under the pointer by then.
    const elsewhere = found === undefined;
    if (elsewhere) found = (await Promise.all(this.page.frames().map(async (frame) => asked(await rootOf(frame))))).find((one) => one !== undefined);
    if (!found) return undefined;
    const on = await found.by.$(this.voice({ do: "which" })).catch(() => null);
    return { kind: found.said.stopped!, clicks: found.said.clicks ?? 0, elsewhere, ...(on ? { on } : {}) };
  }

  /** Undefined where no gate answered: the page is gone, or is no page that has one. */
  private async say(on: ElementHandle<Element>, words: Record<string, unknown>): Promise<Said | undefined> {
    const said = JSON.parse((await this.ask(on, words)) ?? "{}") as Said;
    return said.answered ? said : undefined;
  }

  /** What was answered, as it was written. Undefined where nothing was, or not soon: a page that is only being opened may not. */
  private async ask(on: ElementHandle<Element>, words: Record<string, unknown>, finger?: Finger): Promise<string | undefined> {
    const answer = async (): Promise<string | undefined> => {
      const written = await on.$(this.voice(words, finger));
      const said = await written?.getAttribute("title");
      void written?.dispose().catch(() => undefined);
      return said ?? undefined;
    };
    return soon(answer(), 4_000);
  }

  private voice(words: Record<string, unknown>, finger?: Finger): string {
    return `${VOICE}=${encodeURIComponent(JSON.stringify({ channel: this.channel, words, ...(finger ? { finger } : {}) })).replaceAll("'", "%27")}`;
  }
}

/** The root element of a frame's page, if it answers soon: one that is only being opened may not. Found by the browser library, whatever the page's own script says it is. */
const rootOf = (frame: Frame): Promise<ElementHandle<Element> | undefined> => soon(frame.$(":root").then((root) => root ?? undefined), 1_000);

/** What comes of it, or undefined where that is not there in time, or is an error. */
function soon<Of>(coming: Promise<Of | undefined>, ms: number): Promise<Of | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([coming.catch(() => undefined), new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}
