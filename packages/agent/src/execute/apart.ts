// Asking a page something where the page's own script does not run.
//
// `evaluate` runs its code beside the page's own script, with whatever that script has put in place of the browser's
// functions: a page can then answer for the code, with something well formed that is not so. The browser also keeps a
// world of script apart, on the same document, for the browser library's own work. A selector engine of the library's
// may run there, so one is registered here that finds nothing: it runs the code it is given and hands back what the
// code returned. The checks before a step, the pictures, the press and most readings of a page ask this way.
import { randomUUID } from "node:crypto";
import { selectors, type ElementHandle, type Frame, type Locator, type Page } from "playwright";

const ENGINE = "rpask";
/**
 * What a question holds: code (a function, as text) and what it is given; or an element or elements to keep under a
 * name for the question that follows. An answer comes with an element made for it. The library shows that element to the
 * page before it is read here, so nothing is written on it: the answer is known to the world apart alone, under a name
 * made for the one question (`sign`).
 */
type Question = { keep?: string; code?: string; given?: unknown; all?: string; beside?: string; element?: boolean; sign?: string };
const ENGINE_SOURCE = `({
  kept: new Map(),
  query(root, body) { return this.queryAll(root, body)[0]; },
  queryAll(root, body) {
    const question = JSON.parse(decodeURIComponent(body));
    const made = () => document.createElement("i");
    const taken = (name) => { const held = this.kept.get(name); this.kept.delete(name); return held; };
    if (question.keep !== undefined) {
      if (!this.kept.has(question.keep)) this.kept.set(question.keep, { elements: [], mark: made() });
      const held = this.kept.get(question.keep);
      held.elements.push(root);
      return [held.mark];
    }
    const asked = (0, eval)("(" + question.code + ")");
    const about = question.all !== undefined ? (taken(question.all) || { elements: [] }).elements : root;
    const beside = question.beside === undefined ? undefined : (taken(question.beside) || { elements: [] }).elements[0];
    if (question.element) { const found = asked(about, question.given, beside); return found ? [found] : []; }
    let said;
    try { said = JSON.stringify({ value: asked(about, question.given, beside) }); }
    catch (error) { said = JSON.stringify({ error: String((error && error.message) || error) }); }
    const answer = made();
    answer.getAttribute = (name) => (name === question.sign ? said : null);
    return [answer];
  },
})`;
// Before any page is opened: a page opened earlier would not know the engine.
await selectors.register(ENGINE, ENGINE_SOURCE, { contentScript: true });

/**
 * `native`: a property, or a function, of an element, as the browser defines it. `holder`: what an element lies in, as
 * the page is put together: out of a slot to where it is shown, out of a shadow tree to the element that holds it.
 * Written into the code for a page.
 */
export const NATIVE = `
  const native = (node, name) => {
    for (let kind = Object.getPrototypeOf(node); kind; kind = Object.getPrototypeOf(kind)) {
      const held = Object.getOwnPropertyDescriptor(kind, name);
      if (held) return held.get ? held.get.call(node) : (...given) => held.value.apply(node, given);
    }
    return undefined;
  };
  const holder = (node) => native(node, "assignedSlot") || native(node, "parentElement") || ((root) => (root instanceof ShadowRoot ? root.host : null))(native(node, "getRootNode")());
`;

const selectorOf = (question: Question) => `${ENGINE}=${encodeURIComponent(JSON.stringify(question)).replaceAll("'", "%27")}`;
/** A question that has an answer of its own: as a selector, and the name its answer is read under. */
const asking = (question: Question): [string, string] => {
  const sign = `rp-${randomUUID()}`;
  return [selectorOf({ ...question, sign }), sign];
};
const isLocator = (of: object): of is Locator => typeof (of as Partial<Locator>).elementHandle === "function";

/** The page was asked, and the question failed there or got no answer. */
export class NoAnswer extends Error {}

function valueOf<T>(answer: string | null): T {
  if (answer === null) throw new NoAnswer("The page was asked, and no answer came.");
  const { value, error } = JSON.parse(answer) as { value?: T; error?: string };
  if (error !== undefined) throw new NoAnswer(error);
  return value as T;
}

/** The library's words for a search that failed name what was searched for: the question is taken out of them. */
function withoutQuestion(error: unknown): unknown {
  if (error instanceof Error) error.message = error.message.replaceAll(new RegExp(`\\.?locator\\('${ENGINE}=[^']*'\\)`, "g"), "");
  return error;
}

/** Keeps an element for the next question asked in its document, and gives the name it is kept under. */
async function keep(element: ElementHandle): Promise<string> {
  const name = randomUUID();
  await (await element.$(selectorOf({ keep: name })))?.dispose();
  return name;
}

/**
 * What `asked` returns for one element. As with `evaluate`, a locator is waited for and must find one element, and what
 * is given and returned is plain data (as JSON holds it). `beside`: another element, for `asked` to look at with it;
 * absent where it is not in the same document.
 */
export async function ask<T, G = undefined>(of: Locator | ElementHandle<Element>, asked: (element: Element, given: G, beside?: Element) => T, given?: G, options: { timeout?: number; beside?: ElementHandle } = {}): Promise<T> {
  const beside = options.beside && (await keep(options.beside));
  const [question, sign] = asking({ code: String(asked), given, beside });
  if (!isLocator(of)) {
    const answer = (await of.$(question))!;
    const said = await answer.getAttribute(sign);
    void answer.dispose().catch(() => undefined);
    return valueOf<T>(said);
  }
  const wait = options.timeout === undefined ? {} : { timeout: options.timeout };
  const said = await of.locator(question).getAttribute(sign, wait).catch(async (error: unknown) => {
    // More than one element: the library lists what it found, which here are the answers. It is asked for the element alone.
    if (/strict mode violation/.test(String(error))) await of.elementHandle(wait);
    throw withoutQuestion(error);
  });
  return valueOf<T>(said);
}

/** What `asked` returns for every element a locator finds now, together. Not waited for: there may be none. */
export async function askAll<T, G = undefined>(of: Locator, asked: (elements: Element[], given: G, beside?: Element) => T, given?: G, options: { beside?: ElementHandle } = {}): Promise<T> {
  const all = randomUUID();
  const beside = options.beside && (await keep(options.beside));
  const [question, sign] = asking({ code: String(asked), given, all, beside });
  // With no element found nothing is asked, and the page is asked the same of none.
  const answer = (await of.locator(selectorOf({ keep: all })).locator(question).elementHandles())[0] ?? (await of.page().$(question))!;
  const said = await answer.getAttribute(sign);
  void answer.dispose().catch(() => undefined);
  return valueOf<T>(said);
}

/** What `asked` returns for a page, or for a frame in it. */
export async function askPage<T, G = undefined>(of: Page | Frame, asked: (document: Document, given: G) => T, given?: G): Promise<T> {
  return valueOf<T>(await of.getAttribute(...asking({ code: String(asked), given })).catch((error: unknown) => Promise.reject(withoutQuestion(error))));
}

/** The element `asked` returns, for a page, a frame or an element. Undefined where it returns none. */
export async function askElement<G = undefined, R extends Document | Element = Element>(of: Page | Frame | Locator | ElementHandle<Element>, asked: (from: R, given: G) => Element | null | undefined, given?: G): Promise<ElementHandle<Element> | undefined> {
  const from = isLocator(of) ? await of.elementHandle() : of;
  return ((await from?.$(selectorOf({ code: String(asked), given, element: true }))) ?? undefined) as ElementHandle<Element> | undefined;
}
