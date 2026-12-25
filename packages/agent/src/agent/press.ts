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
import type { BrowserContext, CDPSession, ElementHandle, Frame, Page } from "playwright";
import { ALARMS, READ_CONTROL, type ControlFacts } from "../execute/safeguards.ts";

/** The world of script the engine has for itself in every document: it sees the page, and the page does not see it. */
export const OWN_WORLD = "releaseproof";

/** What an address says that orders, pays, takes away or asks for something to be done, as the name or the value of what it asks for ("?add-to-cart=12", "?do=confirm"). */
const ACTS = /order|buy|purchas|pay|check-?out|cart|basket|subscri|delet|remov|cancel|confirm|submit|action|(^|&)(do|op|cmd|act)=/i;

/**
 * The gate. Runs in the engine's own world of every document, before any script of the page. It listens at the window, on
 * the way down, where nothing of the page can come before it. `channel` names the events the run speaks to it by (`SAY`).
 */
const gate = (channel: string): string => `(() => {
  const channel = ${JSON.stringify(channel)};
  const read = (el, pressed) => {
    const ownWords = true;
    ${READ_CONTROL}
    return { facts, within, part: pressable || el, holds };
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
  // A link may take a note along as it is pressed, as sites do to count what leads where: it is the same page, asked for all it was asked
  // for before, and nothing of what is added acts.
  const noted = (now, was) => {
    if (!URL.canParse(now) || !URL.canParse(was)) return false;
    const [one, other] = [new URL(now), new URL(was)];
    const asked = [one, other].map((address) => Array.from(address.searchParams, ([name, value]) => name + "=" + value));
    return one.origin === other.origin && one.pathname === other.pathname && one.hash === other.hash && among(asked[1], asked[0]) && !${ACTS}.test(asked[0].filter((part) => !asked[1].includes(part)).join("&"));
  };
  const alike = (now, was) => now.submits === was.submits && now.method === was.method && (now.to === was.to || (now.here !== null && now.here === was.here) || (!now.submits && now.to !== null && was.to !== null && noted(now.to, was.to)));
  const summed = (facts) => ({ leads: leadsOf(facts), name: facts.name, alarms: alarms(facts) });
  const look = (el, pressed) => { const { facts, ...where } = read(el, pressed); return { el, ...where, ...summed(facts) }; };

  // What the step under way was let through on, what of its press was stopped, and what is in the components that show
  // nothing of themselves: an event names only the component.
  let step = null, stopped = null, clicks = 0, heard = false, watching = null, again = null, led = null, last = null;
  const closed = new WeakMap();

  /** Which of the things the step was let through on something still reads as, if any. */
  const fits = (now) => step === null ? undefined : step.allowed.find((was) => {
    if (!among(now.alarms.own, was.alarms.own) || !among(now.alarms.around, [...was.alarms.around, ...was.alarms.own]) || !among(now.alarms.form, was.alarms.form)) return false;
    // What holds the control hears a press of it as well: where the page keeps the rest of the press for that part, it is no more.
    if (was.within && !now.within && now.holds(now.el, was.within)) return now.leads.to === null;
    if (!alike(now.leads, was.leads)) return false;
    // Another that reads the same is what was checked, drawn anew. The same one may have other words by now: they were just held to the rules.
    if (now.name !== "" && now.name === was.name) return true;
    if (now.within || was.within) return now.within === was.within;
    const label = now.el.closest("label");
    return now.holds(now.part, was.part) || now.holds(was.part, now.part) || (label !== null && label.control === was.el);
  });
  const quiet = (now) => now.alarms.own.length + now.alarms.around.length + now.alarms.form.length === 0;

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
   * page itself, of which the page's own world tells (\`doorbell\`). \`leads\`: where it may.
   */
  const watch = (event, on, pressed, leads) => {
    forget();
    led = leads;
    again = () => {
      if (event.eventPhase === 0 || event.defaultPrevented) return forget();
      try {
        if (alike(look(on, pressed).leads, leads)) return;
      } catch (error) {}
      forget();
      stop(event, on, "leads");
    };
    watching = new MutationObserver(again);
    for (let root = on.getRootNode(); root; root = root instanceof ShadowRoot ? root.host.getRootNode() : null) watching.observe(root, { subtree: true, childList: true, attributes: true });
  };
  // And where the browser says itself that a press takes it somewhere, that is held to as well, also for a kind of link the reading knows
  // nothing of. It says nothing in a frame that is walled off from its site, or that a script filled.
  navigation.addEventListener("navigate", (event) => {
    if (!event.userInitiated || !event.sourceElement || led === null || alike(leading(led.submits, led.method, event.destination.url), led)) return;
    stop(event, event.sourceElement, "leads");
  }, true);

  const judge = (event) => {
    if (!event.isTrusted) return;
    const key = event.type.startsWith("key");
    // Any other key presses nothing by itself, and a space in a field is a space.
    if (key && event.key !== "Enter" && !(event.key === " " && !takesText(event.composedPath()[0]))) return;
    heard = true;
    forget();
    if (stopped) return halt(event);
    let on = null;
    try {
      on = landing(event);
      const now = look(on, key);
      // Held to the rules alone: where a drag ends, which is no press, and what an arrow key chooses among several.
      const ruled = step !== null && (step.keys ? !key : step.drawn && ["pointerup", "mouseup", "drop"].includes(event.type));
      const was = fits(now);
      if (!was && !(ruled && quiet(now))) {
        // These come after the press was made, on whatever is there by then: the page is not told, and there is nothing to say of it.
        const after = event.type === "dblclick" || (event.type === "keyup" && (event.key === "Enter" || step === null || !step.allowed.some((was) => was.el === on)));
        return after ? halt(event) : stop(event, on);
      }
      if (event.type === "click") clicks += 1;
      if (event.type === "click" || event.type === "keypress") watch(event, on, key, was && now.leads.to !== null ? was.leads : now.leads);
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
    if (was) watch(event, was.el, by === null, was.leads);
  };
  // Added again, a listener stays where it is. Where the page was written anew, which takes every listener away, it is the first again.
  const listen = () => {
    for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu", "drop", "keydown", "keypress", "keyup"]) addEventListener(kind, judge, { capture: true, passive: false });
    addEventListener("submit", sending, true);
  };
  listen();
  visualViewport.addEventListener(channel + "-anew", listen);
  visualViewport.addEventListener(channel + "-renamed", () => { if (again) again(); });
  visualViewport.addEventListener(channel + "-closed", (event) => { closed.set(event.relatedTarget.host, event.relatedTarget); });

  const answers = {
    allow: ({ number, facts, drawn, keys }, on) => {
      if (step === null || step.number !== number) { step = { number, drawn, keys, allowed: [] }; stopped = led = last = null; clicks = 0; heard = false; }
      listen();
      if (keys) return {};
      for (let root = on.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) closed.set(root.host, root);
      step.allowed.push({ ...look(on, false), ...(facts ? summed(facts) : {}) });
      return {};
    },
    finger: (asked, on) => {
      if (!stopped && !fits(look(on, false))) stopped = { kind: "touch", on, at: Date.now() };
      return { fits: !stopped };
    },
    over: ({ began }) => {
      const was = stopped && stopped.at >= began ? stopped : null;
      const said = { stopped: was && was.kind, clicks, heard };
      forget();
      // Asked once for each thing the step was let through on: the first answer stands.
      if (was) last = was.on;
      step = stopped = null;
      heard = false;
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
 * lead elsewhere. It changes nothing of what these functions do.
 */
const doorbell = (channel: string): string => `(() => {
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
  put(Document.prototype, "open", { open() { const made = apply(open, this, arguments); ring(this, new Plain(${JSON.stringify(`${channel}-anew`)})); return made; } }.open);
  // Writing into a document that was closed opens it anew first: nothing is written, then the gate listens again, then what was given is written.
  const anew = (document) => { apply(write, document, [""]); ring(document, new Plain(${JSON.stringify(`${channel}-anew`)})); };
  put(Document.prototype, "write", { write() { anew(this); return apply(write, this, arguments); } }.write);
  put(Document.prototype, "writeln", { writeln() { anew(this); return apply(writeln, this, arguments); } }.writeln);
  const { pushState, replaceState } = History.prototype;
  const renamed = () => ring(document, new Plain(${JSON.stringify(`${channel}-renamed`)}));
  put(History.prototype, "pushState", { pushState(data, unused) { apply(pushState, this, arguments); renamed(); } }.pushState);
  put(History.prototype, "replaceState", { replaceState(data, unused) { apply(replaceState, this, arguments); renamed(); } }.replaceState);
  const { attachShadow } = Element.prototype;
  put(Element.prototype, "attachShadow", { attachShadow(init) {
    const root = apply(attachShadow, this, arguments);
    if (root.mode === "closed") ring(apply(documentOf, this, []), new Naming(${JSON.stringify(`${channel}-closed`)}, { relatedTarget: root }));
    return root;
  } }.attachShadow);
})();`;

/** Says something to the gate of the page this runs in, of an element of it, and gives back what it answered. A drag's event carries both: an element, and words either side can write. */
const SAY = (on: Element, [channel, words]: readonly [string, string]): string => {
  const letter = new DragEvent(channel, { relatedTarget: on, dataTransfer: new DataTransfer() });
  letter.dataTransfer!.setData("text/plain", words);
  visualViewport!.dispatchEvent(letter);
  return letter.dataTransfer!.getData("text/plain");
};

/** The element a press was stopped on, or null in a frame that may run no script, which cannot be told of it. */
const WHICH = (_: Element, channel: string): Element | null => {
  const found: Element[] = [];
  visualViewport!.addEventListener(`${channel}-which`, (event) => { found.push((event as DragEvent).relatedTarget as Element); }, { once: true });
  const letter = new DragEvent(channel, { dataTransfer: new DataTransfer() });
  letter.dataTransfer!.setData("text/plain", '{"do":"which"}');
  visualViewport!.dispatchEvent(letter);
  return found[0] ?? null;
};

/**
 * Tells an element of a finger at a place in its page, as the browser tells of one, if it still is what was checked: asked
 * and told in one go. "taken": the page took it for itself, and the browser then makes no press and no scroll of it.
 * Where it has come to be something else while the finger was on it, it is told that the touch was broken off.
 */
const TELL_FINGER = (one: Element, [channel, kind, x, y]: readonly [string, string, number, number]): "told" | "taken" | "changed" => {
  const letter = new DragEvent(channel, { relatedTarget: one, dataTransfer: new DataTransfer() });
  letter.dataTransfer!.setData("text/plain", '{"do":"finger"}');
  visualViewport!.dispatchEvent(letter);
  const fits = letter.dataTransfer!.getData("text/plain").includes('"fits":true');
  if (!fits && kind === "touchstart") return "changed";
  const finger = new Touch({ identifier: 1, target: one, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y, radiusX: 1, radiusY: 1, force: kind === "touchend" ? 0 : 1 });
  const down = kind === "touchend" || !fits ? [] : [finger];
  const taken = !one.dispatchEvent(new TouchEvent(fits ? kind : "touchcancel", { bubbles: true, cancelable: fits, composed: true, touches: down, targetTouches: down, changedTouches: [finger] }));
  return !fits ? "changed" : taken ? "taken" : "told";
};

/**
 * What of a press the gate stopped. `kind`: at which event of it ("touch": before a finger was told of; "leads": it was
 * made, and where it led changed as the page heard of it, so the browser did not go there). `clicks`: how
 * many clicks were made before. `elsewhere`: on another page or in another frame than the one it began in. `on`: what it
 * would have landed on, where that can be told.
 */
export type Stopped = { readonly kind: string; readonly clicks: number; readonly elsewhere: boolean; readonly on?: ElementHandle<Element> };
type Passed = { readonly element: ElementHandle<Element>; readonly facts?: ControlFacts };
type Said = { answered?: boolean; stopped?: string | null; clicks?: number; heard?: boolean };

/** The run's side of the gate. */
export class PressGate {
  private readonly channel = `rp-${randomBytes(12).toString("hex")}`;
  private number = 0;
  private began = 0;
  /** Something of each page the gate was opened in for the step under way, by which it is spoken to. */
  private opened: ElementHandle<Element>[] = [];

  constructor(private readonly page: Page) {}

  /** Puts the gate into every document that opens from now on. Before the first page is asked for. */
  async stand(context: BrowserContext, control: CDPSession): Promise<void> {
    await context.addInitScript(doorbell(this.channel));
    await this.standIn(control);
  }

  /** The same through one channel of the browser: the window's, or that of a frame that runs apart from it. */
  async standIn(control: CDPSession): Promise<void> {
    await control.send("Page.addScriptToEvaluateOnNewDocument", { source: gate(this.channel), worldName: OWN_WORLD, runImmediately: true });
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
  async finger(on: ElementHandle<Element>, kind: "touchstart" | "touchmove" | "touchend", [x, y]: readonly [number, number]): Promise<"told" | "taken" | "changed"> {
    return on.evaluate(TELL_FINGER, [this.channel, kind, x, y] as const).catch(() => "changed" as const);
  }

  /** Shuts the gate again. What of the press it stopped, if anything: also on a page that has opened meanwhile, or in another frame. */
  async over(): Promise<Stopped | undefined> {
    const over = { do: "over", began: this.began };
    const answers: { said: Said; by: ElementHandle<Element> }[] = [];
    for (const by of this.opened.splice(0)) {
      const said = await this.say(by, over);
      if (said) answers.push({ said, by });
    }
    const elsewhere = !answers.some(({ said }) => said.heard || said.stopped);
    if (elsewhere) {
      for (const frame of this.page.frames()) {
        const by = await rootOf(frame);
        const said = by && (await this.say(by, over));
        if (by && said) answers.push({ said, by });
      }
    }
    const found = answers.find(({ said }) => said.stopped);
    if (!found) return undefined;
    const on = (await found.by.evaluateHandle(WHICH, this.channel).catch(() => undefined))?.asElement() as ElementHandle<Element> | null | undefined;
    return { kind: found.said.stopped!, clicks: found.said.clicks ?? 0, elsewhere, ...(on ? { on } : {}) };
  }

  /** Undefined where no gate answered: the page is gone, or is no page that has one. */
  private async say(on: ElementHandle<Element>, words: Record<string, unknown>): Promise<Said | undefined> {
    try {
      const said = JSON.parse(await on.evaluate(SAY, [this.channel, JSON.stringify(words)] as const)) as Said;
      return said.answered ? said : undefined;
    } catch {
      return undefined;
    }
  }
}

/** The root element of a frame's page, if it answers soon: one that is only being opened may not. */
async function rootOf(frame: Frame): Promise<ElementHandle<Element> | undefined> {
  const root = frame.evaluateHandle(() => document.documentElement).then((handle) => handle.asElement() ?? undefined, () => undefined);
  return Promise.race([root, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_000))]);
}
