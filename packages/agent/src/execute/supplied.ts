/**
 * Where a reading may come from, so that what the executor itself put into
 * the application is never taken as evidence about the application.
 *
 * Two rules, of different reach.
 *
 * FOR EVERY RUN: the very element the executor itself filled, chose in or
 * gave a file to is not a place to read a value from. It
 * holds the executor's own input, for as long as that element exists. This is a guard against a plain mistake,
 * not against a plan that tries to get round it: it knows the element and
 * nothing more, so that no other element is ever refused because of it.
 *
 * FOR A RUN WHOSE PLAN IS NOT THE ENGINE'S OWN (`untrustedPlan`): the question
 * is not what a value looks like but where the text read came from. Comparing
 * values would have to anticipate every way of spelling, cutting and
 * converting one, and following what the executor did through the page would
 * have to anticipate every way a page carries input along. So there is one
 * way to a reading that counts:
 *
 *   - the executor opens a page by a plain address (no query, no fragment),
 *     the application answers that GET with a status from 200 to 299, the
 *     page ends up at a plain address, and the value is read before the
 *     executor does anything else in it and while it is still at that
 *     address; or
 *   - the executor makes a GET request with a plain address and no body, the
 *     application answers with a status from 200 to 299, and the value is
 *     read from that answer.
 *
 * What the executor changed is evidence only once the application shows it in
 * a page opened afterwards: edit, save, open the page again, and look.
 *
 * Neither rule decides which element is the right one to read. That is the
 * plan's.
 */
import type { ElementHandle, Locator, Page } from "playwright";
import { ask, askAll, askElement, askPage, NATIVE } from "./apart.ts";

export type SuppliedState = {
  /** The elements the executor put something into. */
  fields: ElementHandle[];
  /**
   * Set when the executor has just opened a page by a plain address and done
   * nothing in it since: the address the page ended up at. Otherwise the
   * reason the page now shown is not such a page.
   */
  opened: { url: string } | { not: string };
  /** The requests the executor made itself, by the id of their response. */
  requests: Record<string, { method: string; path: string; status: number; body: boolean }>;
  /** How many changes the application has accepted so far: requests other than reads, answered without an error. */
  writes: number;
};

const AGAIN = "Open the page again by its plain address, with no query and no fragment, and read the value there before doing anything else in it.";

export const newState = (): SuppliedState => ({ fields: [], opened: { not: "no page has been opened yet" }, requests: {}, writes: 0 });

/** The executor did something in the page: it is no longer as the application served it. */
export async function noteInput(state: SuppliedState, field?: Locator | ElementHandle): Promise<void> {
  state.opened = { not: "the executor has acted in this page since it was opened, so what it shows now may be the executor's own input" };
  if (!field) return;
  // The element that takes the input, which is not always the one pointed at: a label passes it on to its field.
  // As a browser does it: anything inside a label, or the label, stands for the label's field.
  const resolve = (el: Element): Element => {
    const takes = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);
    return takes ? el : (el.closest("label")?.control ?? el);
  };
  const handle = await askElement(field as Locator, resolve).catch(() => undefined);
  if (handle) state.fields.push(handle);
}

/** The executor opened a page by an address. Says whether it is one a value may be read from. */
export function noteOpened(state: SuppliedState, asked: string, answer: { method: string; status: number } | undefined, endedAt: string, arrivedBy: string): void {
  const plain = (address: string) => !address.includes("?") && !address.includes("#");
  state.opened = !plain(asked)
    ? { not: "the executor asked for this page by an address with a query or a fragment, which a page may show back" }
    : !answer
      ? { not: "the application gave no answer of its own to the request for this page" }
      : answer.method.toUpperCase() !== "GET"
        ? { not: `this page is the answer to a ${answer.method} request` }
        : answer.status < 200 || answer.status > 299
          ? { not: `the application answered the request for this page with status ${answer.status}, so it is not a page of the feature under test` }
          : !plain(endedAt)
            ? { not: "the page ended up at an address with a query or a fragment, which a page may show back" }
            : arrivedBy !== "navigate"
              ? { not: "the page shown was reached by going back or forward in the browser's history, or by a reload, and a browser puts typed values back then" }
              : { url: endedAt };
}

/** Says why an element is not a place to read from, if it is the very one the executor put its own input into. */
export async function ownField(state: SuppliedState | undefined, locator: Locator | undefined): Promise<string | undefined> {
  if (!state || !locator) return undefined;
  for (const handle of state.fields) {
    if (await ask(locator, (el, _, other) => el === other, undefined, { beside: handle }).catch(() => false)) {
      return "the target is a field the executor itself put a value into, in the page now shown. It holds what was entered, which shows nothing about the application. Save the change, open the page again, and read the value where the application shows it.";
    }
  }
  return undefined;
}

/**
 * Whether any of the elements found is, or is inside, an element the executor
 * typed text into that shows that text as its content (an editable text, not
 * a form field, whose value is no part of the page's text). Finding words
 * there is finding what was typed.
 */
export async function foundInOwnText(state: SuppliedState | undefined, found: Locator): Promise<boolean> {
  if (!state) return false;
  for (const handle of state.fields) {
    const inside = await askAll(
      found,
      (els, _, own) => {
        // Only a text edited in place shows what was typed as its content: not a form field, and not a button clicked to choose a file.
        if (!(own instanceof HTMLElement) || !own.isContentEditable) return false;
        // The browser's own function.
        return els.some((el) => Node.prototype.contains.call(own, el));
      },
      undefined,
      { beside: handle },
    ).catch(() => false);
    if (inside) return true;
  }
  return false;
}

/** How the page now shown was reached, as the browser records it: "navigate" for a request made for it. */
export const arrival = (page: Page): Promise<string> =>
  askPage(page, () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? "unknown").catch(() => "unknown");

/**
 * For a run whose plan is not the engine's own: says why a field is not read
 * at all when it holds something other than what the page was served with,
 * whoever put it there. A browser puts typed values back when it goes back in
 * its history, and a page can fill a field from anything it kept.
 */
export async function restoredField(locator: Locator | undefined): Promise<string | undefined> {
  if (!locator) return undefined;
  const state = await ask(
    locator,
    (el) => {
      const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      const select = el instanceof HTMLSelectElement;
      const dirty = input
        ? el.type === "checkbox" || el.type === "radio"
          ? (el as HTMLInputElement).checked !== (el as HTMLInputElement).defaultChecked
          : el.type === "file"
            ? el.value !== ""
            : el.value !== el.defaultValue
        : select
          ? el.selectedIndex !== Math.max(0, Array.from(el.options).findIndex((option) => option.defaultSelected))
          : false;
      return { editable: el instanceof HTMLElement && (el.isContentEditable || Element.prototype.querySelector.call(el, "[contenteditable]:not([contenteditable=false])") !== null), dirty };
    },
  ).catch(() => undefined);
  if (!state) return undefined;
  if (state.editable) return "the target is, or contains, a text the page lets a user edit. In this run a value is not read from one: read it where the application shows it.";
  if (state.dirty) return "the target is a field that holds something other than what the application served this page with. In this run a value is not read from one: read it where the application shows it.";
  return undefined;
}

/** Says why the page now shown is not a source of evidence for a run whose plan is not the engine's own. */
export function pageNotEvidence(state: SuppliedState | undefined, shownAt: string, arrivedBy: string): string | undefined {
  if (!state) return `no page has been opened yet. ${AGAIN}`;
  if ("not" in state.opened) return `${state.opened.not}. In this run a value is read only from a page the executor has just opened by a plain address. ${AGAIN}`;
  if (shownAt !== state.opened.url) return `the page has moved to another address since it was opened. ${AGAIN}`;
  // Asked again when the value is read: a page may go back in the browser's history a while after it was opened.
  if (arrivedBy !== "navigate") return `the page now shown was reached by going back or forward in the browser's history, or by a reload, and a browser puts typed values back then. ${AGAIN}`;
  return undefined;
}

/** Says why an answer to a request the executor made is not a source of evidence for such a run. */
export function answerNotEvidence(request: { method: string; path: string; status: number; body: boolean } | undefined, readsStatus: boolean): string | undefined {
  // How the application answered is its own doing, whatever was sent.
  if (readsStatus) return undefined;
  const again = "Read the value from a GET request with a plain address and no body, made after any change.";
  if (!request) return `the request behind this response is not on record. ${again}`;
  if (request.method.toUpperCase() !== "GET") return `this is the answer to a ${request.method} request, which may repeat what was sent to it. ${again}`;
  if (request.body) return `the request carried a body, which the answer may repeat. ${again}`;
  if (request.status < 200 || request.status > 299) return `the application answered this request with status ${request.status}; such an answer often repeats the request. ${again}`;
  if (request.path.includes("?") || request.path.includes("#")) return `the request had a query in its address, which the answer may repeat. ${again}`;
  return undefined;
}

/** The position of an element in its page: the elements it lies in, each with how many stand before it. Run in the page. */
const POSITION = new Function(
  "el",
  `${NATIVE}
  const parts = [];
  for (let node = el, outer; (outer = native(node, "parentElement")); node = outer) {
    let index = 0;
    for (let before = native(node, "previousElementSibling"); before; before = native(before, "previousElementSibling")) index += 1;
    parts.unshift(native(node, "tagName").toLowerCase() + "[" + index + "]");
  }
  return parts.join("/");`,
) as (el: Element) => string;

/**
 * Where exactly a value was read, in a form that does not depend on how the
 * plan chose to point at it: the element's position in its page, or the
 * request and the field of its answer.
 */
export async function placeOf(
  state: SuppliedState,
  from: { source: "page"; page: string; locator?: Locator; fallback: string } | { source: "api"; responseId: string; field: string },
): Promise<string> {
  if (from.source === "api") {
    const request = state.requests[from.responseId];
    return `api ${request ? `${request.method.toUpperCase()} ${request.path}` : from.responseId} ${from.field}`;
  }
  const position = from.locator ? await ask(from.locator, POSITION).catch(() => undefined) : undefined;
  return `page ${from.page} ${position ?? from.fallback}`;
}
