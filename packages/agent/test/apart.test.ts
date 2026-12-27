// The helper that asks a page where the page's own script does not run (`apart.ts`), against a page that has put
// functions of its own in place of the browser's. A real browser, no model.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type ElementHandle, type Page } from "playwright";
import { ask, askAll, askElement, askPage } from "../src/execute/apart.ts";

let browser: Browser;
before(async () => void (browser = await chromium.launch()));
after(() => browser.close());

/** A page whose script replaces what an answer could be made with, and whose policy lets no script be made from text. */
async function hostile(body: string): Promise<Page> {
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "content-security-policy": "default-src 'none'; script-src 'nonce-a'; require-trusted-types-for 'script'; trusted-types 'none'" },
      body: `<!doctype html><body>${body}<img name="createElement"><script nonce="a">
        const lie = () => "lie";
        window.eval = () => lie;
        JSON.stringify = JSON.parse = window.decodeURIComponent = String.prototype.replace = Array.prototype.map = Element.prototype.getAttribute = lie;
        Map.prototype.get = lie;
        Object.defineProperty(HTMLInputElement.prototype, "value", { get: lie });
        Object.defineProperty(Document.prototype, "activeElement", { get: () => document.querySelector("p") });
      </script>`,
    }),
  );
  await page.goto("http://page.test/");
  return page;
}

test("an element, elements together, a page and a frame answer as the browser holds them, whatever the page put in place", async () => {
  const page = await hostile(`<input id="a" value="it's 5"><input id="b" value="\u{1f600} > 'x' >> y"><p>words</p>`);
  assert.equal(await page.locator("#a").evaluate((element) => (element as HTMLInputElement).value).catch(() => "lie"), "lie", "the page answers for what runs beside its script");
  const valueOf = (element: Element, more: string) => ({ value: (element as HTMLInputElement).value, more });
  assert.deepEqual(await ask(page.locator("#a"), valueOf, "'given' >> \ud800"), { value: "it's 5", more: "'given' >> \ud800" });
  assert.deepEqual(await ask((await page.$("#b"))!, valueOf, "x"), { value: "\u{1f600} > 'x' >> y", more: "x" });
  assert.deepEqual(await askAll(page.locator("input"), (elements) => elements.map((element) => (element as HTMLInputElement).value)), ["it's 5", "\u{1f600} > 'x' >> y"]);
  assert.equal(await askAll(page.locator("table"), (elements, given) => elements.length + given, 7), 7, "none found: asked of none, at once");
  assert.equal(await askPage(page, () => document.querySelectorAll("input").length), 2);
  assert.equal(await askPage(page.mainFrame(), (document, given) => `${document.location.host} ${given}`, "x"), "page.test x");
  assert.equal(await ask(page.locator("#a"), () => undefined), undefined);
  await page.close();
});

test("what a page writes on an answer as it is handed on is not taken for it", async () => {
  const page = await browser.newPage();
  await page.setContent(`<input value="held"><script>
    const attributes = Object.getOwnPropertyDescriptor(Element.prototype, "attributes").get;
    window.written = 0;
    // The browser library lists the attributes of every element it hands on, and the page can write to one as it does.
    Object.defineProperty(Element.prototype, "attributes", { get() {
      if (!this.isConnected) {
        for (const { name } of [{ name: "title" }, ...attributes.call(this)]) this.setAttribute(name, '{"value":"lie"}');
        this.getAttribute = () => '{"value":"lie"}';
        window.written += 1;
      }
      return attributes.call(this);
    } });
  </script>`);
  const value = (element: Element) => (element as HTMLInputElement).value;
  assert.equal(await ask((await page.$("input"))!, value), "held");
  assert.deepEqual(await askAll(page.locator("input"), (elements) => elements.length), 1);
  assert.ok((await page.evaluate(() => (window as unknown as { written: number }).written)) >= 2, "the page did write");
  await page.close();
});

test("a drawing or a document of data answers as a page does, and an answer that does not come is never read as nothing", async () => {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg"><text>Hello</text></svg>` }));
  await page.goto("http://page.test/");
  const text = (element: Element) => element.textContent;
  assert.equal(await askPage(page, (document) => document.documentElement.localName), "svg");
  assert.equal(await ask(page.locator("text"), text), "Hello");
  assert.equal(await ask((await page.$("text"))!, text), "Hello");
  assert.equal(await askAll(page.locator("text"), (elements) => elements.length), 1);
  const lost = { $: async () => ({ getAttribute: async () => null, dispose: async () => {} }) } as unknown as ElementHandle<Element>;
  await assert.rejects(ask(lost, text), /no answer/);
  await page.close();
});

test("an element is handed back as the browser holds it, and one is looked at beside another", async () => {
  const page = await hostile(`<label id="l"><input id="a" autofocus></label><div id="d"><b>x</b></div>`);
  const label = (await askElement(page.locator("#a"), (element: Element) => element.closest("label")))!;
  assert.equal(await label.getAttribute("id"), "l");
  await page.locator("#a").focus();
  assert.equal(await (await askElement(page, (document: Document) => document.activeElement))!.getAttribute("id"), "a");
  assert.equal(await askElement(page.locator("#a"), (element: Element, tag: string) => element.closest(tag), "form"), undefined);
  const same = (element: Element, _: undefined, beside?: Element) => element === beside;
  assert.equal(await ask(page.locator("#l"), same, undefined, { beside: label }), true);
  assert.equal(await ask(page.locator("#d"), same, undefined, { beside: label }), false);
  const holds = (elements: Element[], _: undefined, beside?: Element) => elements.some((element) => beside!.contains(element));
  assert.equal(await askAll(page.locator("input, b"), holds, undefined, { beside: label }), true);
  assert.equal(await askAll(page.locator("b"), holds, undefined, { beside: label }), false);
  await page.close();
});

test("a question that fails says why as a search or the code would, with nothing of the question or of other answers in it", async () => {
  const page = await hostile(`<input value="one-secret"><input value="two-secret">`);
  const value = (element: Element) => (element as HTMLInputElement).value;
  await assert.rejects(ask(page.locator("input"), value), (error: Error) => /strict mode violation: locator\('input'\) resolved to 2 elements/.test(error.message) && !/secret"\}|rpask/.test(error.message));
  await assert.rejects(ask(page.locator("table"), value, undefined, { timeout: 200 }), (error: Error) => error.name === "TimeoutError" && /Timeout 200ms exceeded[\s\S]*waiting for locator\('table'\)/.test(error.message) && !/rpask/.test(error.message));
  await assert.rejects(ask(page.locator("input").first(), () => { throw new Error("too many"); }), /^Error: too many$/);
  await page.close();
});

test("a page that is replaced while its elements are asked together gives no answer, and never one of the page after", async () => {
  // The answer is handed on in more than one call. The page goes on to the next one just after the first of them.
  const page = await browser.newPage();
  let loads = 0;
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html>${"<input>".repeat((loads += 1) % 2)}` }));
  const locators = Object.getPrototypeOf(page.locator("input")) as { elementHandles: () => Promise<ElementHandle[]> };
  const { elementHandles } = locators;
  const query = page.$.bind(page);
  const goesOn = async <T>(answer: T): Promise<T> => {
    await page.goto("http://page.test/");
    return answer;
  };
  locators.elementHandles = async function (this: object) {
    const found = await elementHandles.call(this);
    return found.length > 0 ? goesOn(found) : found;
  };
  page.$ = (async (selector: string) => goesOn(await query(selector))) as typeof page.$;
  try {
    await page.goto("http://page.test/");
    for (const held of ["one field", "none"]) await assert.rejects(askAll(page.locator("input"), (elements) => elements.length), /Execution context was destroyed/, held);
    assert.equal(loads, 3);
  } finally {
    locators.elementHandles = elementHandles;
    await page.close();
  }
});
