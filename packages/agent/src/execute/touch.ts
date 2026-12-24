// A tap on a phone ends on what the finger came down on, or on nothing.
//
// A mouse click is made of what the button went down on and what it came up on, so a page that takes the first away
// meanwhile gets no click. A tap is not: the browser looks for what lies under the finger once it has lifted, and presses
// that. A notice that closes as it is touched then has what lay below it pressed, and a finger that moves a few pixels
// presses what it ended on: things nobody looked at before the tap was made. So in a phone's session every page, and
// every frame in it, holds back a press that a tap would make of anything but what the finger came down on.
import { randomBytes } from "node:crypto";
import type { BrowserContext, ElementHandle, Page } from "playwright";

/** What a visitor presses as one thing, however it is drawn: what is pressed in it may be drawn anew under the finger. */
const CONTROLS = ["a", "button", "input", "select", "textarea", "label", "summary", "option", ...["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "radio", "switch"].map((role) => `[role=${role}]`)].join(", ");

/**
 * Put into a page before any script of its own, and once more before a tap, for a page that writes itself anew loses what
 * listened to it. A string, so that nothing is added to it on the way. It listens on the window, in the phase before any
 * part of the page hears of an event. `name`: the event it answers to, which no page knows.
 *
 * What the finger came down on is what lies at the place. The browser may tell it to another thing: to a button up to ten
 * pixels away, however small the finger is said to be. Of such a touch the page then hears nothing (`astray`).
 */
const KEEPER = `(name) => {
  const asked = { there: false, begins: true };
  dispatchEvent(new CustomEvent(name, { detail: asked }));
  if (asked.there) return;
  const controlOf = (path) => path.find((one) => one instanceof Element && one.matches(${JSON.stringify(CONTROLS)})) || null;
  const pathOf = (node) => {
    const path = [];
    for (let at = node; at; at = at.assignedSlot || at.parentNode || at.host || null) path.push(at);
    return path;
  };
  const placeOf = (x, y) => {
    let found = document.elementFromPoint(x, y);
    for (let depth = 0; depth < 8 && found && found.shadowRoot; depth++) {
      const inner = found.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === found) break;
      found = inner;
    }
    return found;
  };
  const byFinger = (event) => event.isTrusted && (event.pointerType === "touch" || (event.sourceCapabilities ? event.sourceCapabilities.firesTouchEvents : event.type.startsWith("touch")));
  let down = null, astray = false, labelled = null, ended = null;
  addEventListener(name, (event) => {
    if (event.detail === null || typeof event.detail !== "object") return;
    event.detail.there = true;
    // Another tap is about to be made, in this frame or in another: what became of the last one is no answer to it.
    if (event.detail.begins) down = labelled = ended = null;
    event.detail.ended = ended;
  });
  addEventListener("pointerdown", (event) => {
    if (!byFinger(event)) return;
    const told = event.composedPath();
    const on = placeOf(event.clientX, event.clientY);
    const path = pathOf(on);
    const control = controlOf(path);
    down = { on, control };
    // The thing itself, what holds it, or the same button drawn in more than one part.
    astray = !(path.includes(told[0]) || (control !== null && control === controlOf(told)));
    labelled = ended = null;
  }, true);
  for (const kind of ["pointerdown", "touchstart", "pointermove", "touchmove", "pointerup", "touchend"]) addEventListener(kind, (event) => {
    if (astray && byFinger(event)) event.stopImmediatePropagation();
  }, { capture: true, passive: true });
  const keep = (event) => {
    if (!byFinger(event)) return;
    const path = event.composedPath();
    const control = controlOf(path);
    const same = control ? (down !== null && control === down.control) || control === labelled : down !== null && down.control === null && path.includes(down.on);
    if (!same) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (event.type !== "click") return;
    // The press of a label is followed by one of what it is the label of, which the browser makes.
    labelled = same && control ? control.control || null : null;
    if (ended === null) ended = { other: same ? null : path[0] };
    down = null;
  };
  for (const kind of ["mousedown", "mouseup", "click"]) addEventListener(kind, keep, true);
}`;

/** What became of a tap: `other`, what it would have ended on, where that was not what the finger came down on. Undefined where the page heard of no press at all. */
export type TapEnd = { other?: ElementHandle<Element> };

/** The taps of one phone's session, kept to what the finger came down on. */
export class Taps {
  private readonly name = `releaseproof-${randomBytes(16).toString("hex")}`;
  private constructor(private readonly context: BrowserContext) {}

  static async in(context: BrowserContext): Promise<Taps> {
    const taps = new Taps(context);
    await context.addInitScript(`(${KEEPER})(${JSON.stringify(taps.name)})`);
    return taps;
  }

  /** Before a finger comes down: sees that the page and each frame in it holds back what it must. A frame that does not answer is not waited on for long. */
  async ready(page: Page): Promise<void> {
    await Promise.all(page.frames().map((frame) => soon(frame.evaluate(`(${KEEPER})(${JSON.stringify(this.name)})`))));
  }

  /** After it lifted: what the tap ended on, once the browser has made its press, which can take it a third of a second (it may wait for a second tap). */
  async end(page: Page): Promise<TapEnd | undefined> {
    const until = Date.now() + PRESS_WITHIN_MS;
    do {
      for (const frame of page.frames()) {
        const ended = await soon(
          frame.evaluateHandle((name) => {
            const asked: { ended?: { other: Element | null } | null } = {};
            dispatchEvent(new CustomEvent(name, { detail: asked }));
            return asked.ended ? (asked.ended.other ?? true) : false;
          }, this.name),
        );
        if (!ended) continue;
        const other = ended.asElement() as ElementHandle<Element> | null;
        if (other) return { other };
        if (await soon(ended.jsonValue())) return {};
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < until);
    return undefined;
  }
}

/** How long the browser may take to make a tap's press after the finger has lifted. */
const PRESS_WITHIN_MS = 600;

/** What a frame answers, or undefined where it does not, or not soon: one that is gone, or that is busy. */
async function soon<T>(answer: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), 1_000)));
  return Promise.race([answer.catch(() => undefined), late]).finally(() => clearTimeout(timer));
}
