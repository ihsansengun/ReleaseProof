import type { BrowserContext, CDPSession, Page, Response } from "playwright";

/**
 * Preloading: a page can tell the browser which pages to fetch, or load whole, before anyone goes to them (its
 * speculation rules). The browser then sends those requests itself: at once, or as the pointer comes over a link or
 * presses on it. Playwright routes none of them, so the request filter is not asked (`networkFilter`), the run's
 * safeguards do not see them, and nothing records them (seen with Chromium 157: a link whose address acts when it is
 * opened was fetched as the pointer came over it, and another website was reached with third-party loading off).
 *
 * No switch of the browser's turns it off (tried: the features that name it, the hold-back setting, and the
 * protocol's own switch, which stops whole-page loading alone). So, in a run held to safeguards, the page's rules
 * are kept from the browser, in three places:
 *
 * - a script, run before any of the page's own in every document, takes a rules script out as it is put in, in the
 *   document and in every shadow tree it can reach (`PRELOADING_RULES_REMOVED`). The browser reads a rules script
 *   after the page's script has been told of the insertion, so one taken out then is never read;
 * - an answer's header can name files of rules (`PRELOADING_RULES_HEADER`). The filter does not hand that header on
 *   with a page it answers itself, in any run; where the browser followed a redirect to the page without asking the filter, the
 *   files the header names are answered here with no rules, and the website is not asked for them
 *   (`withoutPreloading`);
 * - a rules script the page's script world cannot reach (a closed shadow tree the parser builds from a template) is
 *   taken out by the engine when the browser says it has read it.
 *
 * What changes for the application: nothing it can see. Preloading is a matter of speed; a page that is gone to is
 * loaded then, through the filter, like any other.
 *
 * Not covered: rules in such a closed tree that ask for a load at once, not on a link's approach. The browser may
 * have sent that request before the engine can take the rules out. It is one the page chose to send as it loaded,
 * never one an action of the run set off; like the other reads the filter cannot check, it is for a filter on the
 * network the browser runs on.
 */
export const PRELOADING_RULES_HEADER = "speculation-rules";

/**
 * A script for `context.addInitScript`: takes a preloading-rules script out as it is put in. What it uses is kept
 * from before the page could replace it. A string, so that no build step can change it.
 */
export const PRELOADING_RULES_REMOVED = `(() => {
  const apply = Reflect.apply;
  const Observer = MutationObserver;
  const observe = Observer.prototype.observe;
  const remove = Element.prototype.remove;
  const attribute = Element.prototype.getAttribute;
  const within = Element.prototype.querySelectorAll;
  const withinRoot = DocumentFragment.prototype.querySelectorAll;
  const attach = Element.prototype.attachShadow;
  const rootOf = (Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot") || {}).get;
  const nameOf = (Object.getOwnPropertyDescriptor(Element.prototype, "localName") || {}).get;
  const kindOf = (Object.getOwnPropertyDescriptor(Node.prototype, "nodeType") || {}).get;
  const lower = String.prototype.toLowerCase;
  const trim = String.prototype.trim;
  const watched = new WeakSet();
  const rules = (element) => {
    if (apply(lower, String(apply(nameOf, element, [])), []) !== "script") return false;
    const type = apply(attribute, element, ["type"]);
    return type !== null && apply(lower, apply(trim, String(type), []), []) === "speculationrules";
  };
  const open = (host) => {
    const root = rootOf ? apply(rootOf, host, []) : null;
    if (!root || watched.has(root)) return;
    for (const inner of apply(withinRoot, root, ["*"])) clear(inner, false);
    watch(root);
  };
  const clear = (node, deep) => {
    if (apply(kindOf, node, []) !== 1) return;
    if (rules(node)) return void apply(remove, node, []);
    open(node);
    if (deep) for (const inner of apply(within, node, ["*"])) clear(inner, false);
  };
  const seen = (records) => {
    for (const record of records) {
      clear(record.target, false);
      for (const node of record.addedNodes) clear(node, true);
    }
  };
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    apply(observe, new Observer(seen), [root, { childList: true, subtree: true, attributes: true, attributeFilter: ["type"] }]);
  };
  watch(document);
  Object.defineProperty(Element.prototype, "attachShadow", { configurable: true, writable: true, value: function attachShadow(init) {
    const root = apply(attach, this, arguments);
    try { watch(root); } catch (e) {}
    return root;
  } });
})();`;

/** The addresses of the rules files an answer's header names, for the document at `base`. One that cannot be read names none. */
export function ruleFilesNamed(header: string, base: string): string[] {
  const named: string[] = [];
  // A list of quoted strings, as the header is written; a backslash keeps the character after it.
  for (const [, quoted] of header.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    try {
      named.push(new URL((quoted ?? "").replace(/\\(.)/g, "$1"), base).href);
    } catch {
      // Not an address: the browser asks for nothing either.
    }
  }
  return named;
}

/** How many rules files' addresses are remembered: a website that names more than a page ever would is not kept count of. */
const MOST_FILES = 500;

/**
 * Keeps a context's pages from preloading: see the note at the top. Call once, after the request filter is in place
 * (a route added later is asked first), and before any page loads.
 */
export async function withoutPreloading(context: BrowserContext): Promise<void> {
  await context.addInitScript(PRELOADING_RULES_REMOVED);

  // A document's answer is heard of before the browser asks for anything the document names, so a rules file is
  // known here by the time the browser asks for it.
  const files = new Set<string>();
  context.on("response", (response: Response) => {
    let header: string | undefined;
    try {
      if (response.request().resourceType() !== "document") return;
      header = response.headers()[PRELOADING_RULES_HEADER];
    } catch {
      return;
    }
    if (header === undefined) return;
    for (const file of ruleFilesNamed(header, response.url())) if (files.size < MOST_FILES) files.add(file);
  });
  // Answered with no rules, not refused: a refusal is an error in the page's console that no visitor sees.
  await context.route("**/*", (route, request) => {
    if (request.method() !== "GET" || request.resourceType() !== "other" || !files.has(request.url())) return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/speculationrules+json", body: "{}" }).catch(() => {});
  });

  for (const page of context.pages()) await takeOutWhatIsRead(page);
  context.on("page", (page) => void takeOutWhatIsRead(page));
}

/** The engine's own hold: a rules script the browser says it has read is taken out of its document. */
async function takeOutWhatIsRead(page: Page): Promise<void> {
  let client: CDPSession;
  try {
    client = await page.context().newCDPSession(page);
  } catch {
    // The page went away before it could be watched.
    return;
  }
  client.on("Preload.ruleSetUpdated", ({ ruleSet }) => {
    const { backendNodeId } = ruleSet;
    // Rules from a file have no script to take out: the file was answered with none (`withoutPreloading`).
    if (backendNodeId === undefined) return;
    void (async () => {
      const { object } = await client.send("DOM.resolveNode", { backendNodeId });
      if (object.objectId !== undefined) await client.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { this.remove(); }" });
    })().catch(() => {
      // Gone already: the script in the page took it out first.
    });
  });
  await client.send("Preload.enable").catch(() => {});
}
