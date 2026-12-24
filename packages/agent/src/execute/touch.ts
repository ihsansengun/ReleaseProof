// A press on a phone is made only on what was looked at before the finger came down, or on nothing.
//
// A mouse click is made of what the button went down on and what it came up on, so a page that takes the first away
// meanwhile gets no click. A tap is not: the browser looks for what lies under the finger once it has lifted, and presses
// that. A notice that closes as it is touched then has what lay below it pressed, and a finger that moves a few pixels
// presses what it ended on: things nobody looked at before the tap was made. So in a phone's session every page, and
// every frame in it, holds back a press that would be made on anything else.
import { randomBytes } from "node:crypto";
import type { BrowserContext, ElementHandle, Frame, Page } from "playwright";

/** What a visitor presses as one thing, however it is drawn: what is pressed in it may be drawn anew under the finger. */
const CONTROLS = ["a", "button", "input", "select", "textarea", "label", "summary", "option", ...["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "radio", "switch"].map((role) => `[role=${role}]`)].join(", ");

/**
 * The slot in which a component shows words of its own at a place, or null. Of such words the browser tells the
 * component, and presses what the slot lies in: the button or the link that the component draws around them.
 */
export const SLOT_AT = `(one, x, y) => {
  if (!one.shadowRoot) return null;
  for (const node of one.childNodes) {
    if (node.nodeType !== 3 || !node.assignedSlot) continue;
    const words = document.createRange();
    words.selectNodeContents(node);
    if (Array.from(words.getClientRects()).some((part) => x >= part.left && x <= part.right && y >= part.top && y <= part.bottom)) return node.assignedSlot;
  }
  return null;
}`;

/**
 * Put into a page before any script of its own, and once more before a finger comes down, for a page that writes itself
 * anew loses what listened to it. A string, so that nothing is added to it on the way. It listens on the window, in the
 * phase before any part of the page hears of an event. `name`: the event it answers to, which no page knows.
 *
 * What the finger came down on is what lies at the place. The browser may tell it to another thing: to a button up to ten
 * pixels away, however small the finger is said to be. Of such a touch the page then hears nothing (`astray`).
 */
const KEEPER = `(name) => {
  const asked = { there: false };
  dispatchEvent(new CustomEvent(name, { detail: asked }));
  if (asked.there) return;
  const lying = document.elementFromPoint;
  const controlOf = (path) => path.find((one) => one instanceof Element && one.matches(${JSON.stringify(CONTROLS)})) || null;
  const pathOf = (node) => {
    const path = [];
    for (let at = node; at; at = at.assignedSlot || at.parentNode || at.host || null) path.push(at);
    return path;
  };
  const placeOf = (x, y) => {
    let found = lying.call(document, x, y);
    for (let depth = 0; depth < 8 && found && found.shadowRoot; depth++) {
      const inner = found.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === found) break;
      found = inner;
    }
    return found && ((${SLOT_AT})(found, x, y) || found);
  };
  // The thing itself, a part of it, the same button drawn anew, or the component that shows nothing of what lies in it.
  const isOf = (path, thing) => {
    if (path.includes(thing)) return true;
    const own = pathOf(thing), control = controlOf(own);
    return (control !== null && control === controlOf(path)) || own.some((one, at) => one === path[0] && own[at - 1] instanceof ShadowRoot);
  };
  const byFinger = (event) => event.isTrusted && (event.pointerType === "touch" || (event.sourceCapabilities ? event.sourceCapabilities.firesTouchEvents : event.type.startsWith("touch")));
  let checked = null, elsewhere = false, down = null, astray = false, near = null, labelled = null, ended = null;
  addEventListener(name, (event) => {
    const told = event.detail;
    if (told === null || typeof told !== "object") return;
    told.there = true;
    // A finger is about to come down, on something in this frame or in another: what became of the last one is no answer to it.
    if (told.begins) {
      checked = told.on || null;
      elsewhere = checked === null;
      down = near = labelled = ended = null;
      astray = false;
    }
    // It is over: what else a finger does here, a scroll, is on nothing in particular.
    if (told.over) {
      checked = null;
      elsewhere = false;
    }
    told.ended = ended;
    told.near = near;
  });
  addEventListener("pointerdown", (event) => {
    if (!byFinger(event)) return;
    const told = event.composedPath();
    const on = placeOf(event.clientX, event.clientY);
    const path = pathOf(on);
    labelled = ended = near = null;
    if (elsewhere || (checked !== null && !isOf(path, checked))) {
      down = null;
      astray = true;
      ended = { other: on || told[0] };
      return;
    }
    const control = controlOf(path);
    down = { on, control };
    astray = !(path.includes(told[0]) || (control !== null && control === controlOf(told)));
    if (astray) near = told[0];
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

/**
 * What became of a finger. `other`: what its press would have been made on, where that was not what had been checked: it
 * was held back. `near`: what the browser took it to be on instead of the place it came down on: the page heard nothing of it.
 */
export type Ended = { other?: ElementHandle<Element>; near?: ElementHandle<Element> };

/** The fingers of one phone's session, kept to what was checked before they came down. */
export class Taps {
  private readonly name = `releaseproof-${randomBytes(16).toString("hex")}`;
  private constructor(private readonly context: BrowserContext) {}

  static async in(context: BrowserContext): Promise<Taps> {
    const taps = new Taps(context);
    await context.addInitScript(`(${KEEPER})(${JSON.stringify(taps.name)})`);
    return taps;
  }

  /** Before a finger comes down on `on`: sees that the page and each frame in it holds back what it must. Whether the one that `on` is in answered. */
  async ready(page: Page, on: ElementHandle<Element>): Promise<boolean> {
    const name = JSON.stringify(this.name);
    await Promise.all(page.frames().map((frame) => soon(frame.evaluate(`(${KEEPER})(${name}); void dispatchEvent(new CustomEvent(${name}, { detail: { begins: true } }))`))));
    const answered = await soon(
      on.evaluate((node, name) => {
        const asked: { begins: true; on: Element; there?: true } = { begins: true, on: node, there: undefined };
        dispatchEvent(new CustomEvent(name, { detail: asked }));
        return asked.there === true;
      }, this.name),
    );
    return answered === true;
  }

  /** After it lifted: what became of it. `presses`: the browser makes a press of it, which can take it a third of a second (it may wait for a second tap). */
  async end(page: Page, presses: boolean): Promise<Ended> {
    const until = Date.now() + (presses ? PRESS_WITHIN_MS : 0);
    try {
      for (;;) {
        for (const found of await Promise.all(page.frames().map((frame) => this.endedIn(frame, presses)))) if (found) return found;
        if (Date.now() >= until) return {};
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    } finally {
      await Promise.all(page.frames().map((frame) => soon(frame.evaluate((name) => void dispatchEvent(new CustomEvent(name, { detail: { over: true } })), this.name))));
    }
  }

  /** What one frame knows of it, or undefined where it was not there, or not yet. */
  private async endedIn(frame: Frame, presses: boolean): Promise<Ended | undefined> {
    const answer = await soon(
      frame.evaluateHandle(
        ([name, presses]) => {
          const asked: { ended?: { other: Element | null } | null; near?: Element | null } = {};
          dispatchEvent(new CustomEvent(name, { detail: asked }));
          return asked.ended ? (asked.ended.other ?? "pressed") : !presses && asked.near ? { near: asked.near } : null;
        },
        [this.name, presses] as const,
      ),
    );
    if (!answer) return undefined;
    const other = answer.asElement() as ElementHandle<Element> | null;
    if (other) return { other };
    const near = (await soon(answer.getProperty("near")))?.asElement() as ElementHandle<Element> | null | undefined;
    if (near) return { near };
    return (await soon(answer.jsonValue())) === "pressed" ? {} : undefined;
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
