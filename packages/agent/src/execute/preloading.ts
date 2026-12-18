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
 * What changes for the application: a rules script is gone from the page once the page has put it in. A page that
 * goes on to handle that script can tell (one that then replaces it where it stood is told by the browser that it is
 * not there; `REMOVED_FEATURES` says the run's browser takes such scripts out, but the run reports that error as the
 * website's, since code cannot tell it apart). Preloading itself
 * is a matter of speed; a page that is gone to is loaded then, through the filter, like any other.
 *
 * Not covered: a load asked for at once, not on a link's approach, by rules the first of the three does not reach.
 * Those are rules in such a closed tree, and rules of a page whose own script sets out to keep the first from
 * working. That script lives in the page's script world. Replacing what it uses does not stop it (tested), but a
 * page that means to can still get round it: seen with a closed tree made by another frame's functions, once the
 * frame is gone.
 * The browser may have sent such a request before the engine, which is the third, can take the rules out. The engine
 * does take them out, through the browser and not through the page's own functions, so a load that waits on the
 * pointer is still not sent. A request sent this way is one the page
 * chose to send as it loaded, never one an action of the run set off; like the other reads the filter cannot check, it
 * is for a filter on the network the browser runs on.
 */
export const PRELOADING_RULES_HEADER = "speculation-rules";

/**
 * A script for `context.addInitScript`: takes a preloading-rules script out as it is put in. A string, so that no
 * build step can change it.
 *
 * It runs in the page's own script world, so everything it uses later is taken at the start, before the page could
 * replace it, and is called directly: no loop that asks a list how to be gone through, no property read off a
 * prototype the page can reach, no name looked up when it is used. What it hands the browser has no prototype.
 */
export const PRELOADING_RULES_REMOVED = `(() => {
  const apply = Reflect.apply;
  const getter = (owner, name) => (Object.getOwnPropertyDescriptor(owner, name) || {}).get;
  const Observer = MutationObserver;
  const observe = Observer.prototype.observe;
  const remove = Element.prototype.remove;
  const attribute = Element.prototype.getAttribute;
  const within = Element.prototype.querySelectorAll;
  const withinRoot = DocumentFragment.prototype.querySelectorAll;
  const attach = Element.prototype.attachShadow;
  const rootOf = getter(Element.prototype, "shadowRoot");
  const nameOf = getter(Element.prototype, "localName");
  const kindOf = getter(Node.prototype, "nodeType");
  const countOf = getter(NodeList.prototype, "length");
  const item = NodeList.prototype.item;
  const targetOf = getter(MutationRecord.prototype, "target");
  const addedOf = getter(MutationRecord.prototype, "addedNodes");
  const lower = String.prototype.toLowerCase;
  const trim = String.prototype.trim;
  const has = WeakSet.prototype.has;
  const add = WeakSet.prototype.add;
  const watched = new WeakSet();
  // What an observer is asked to watch. The list of attribute names hands over its one name itself: the browser
  // goes through a list the way the list says, and an array says it through a prototype the page can reach.
  const names = { __proto__: null, [Symbol.iterator]: () => {
    let given = false;
    return { __proto__: null, next: () => (given ? { __proto__: null, done: true } : ((given = true), { __proto__: null, done: false, value: "type" })) };
  } };
  const asked = { __proto__: null, childList: true, subtree: true, attributes: true, attributeFilter: names };
  // One node that cannot be dealt with does not keep the others from being dealt with.
  const each = (list, visit) => {
    const count = apply(countOf, list, []);
    for (let i = 0; i < count; i++) {
      try { visit(apply(item, list, [i])); } catch (e) {}
    }
  };
  const rules = (element) => {
    if (apply(lower, apply(nameOf, element, []), []) !== "script") return false;
    const type = apply(attribute, element, ["type"]);
    return type !== null && apply(lower, apply(trim, type, []), []) === "speculationrules";
  };
  const open = (host) => {
    const root = rootOf ? apply(rootOf, host, []) : null;
    if (!root || apply(has, watched, [root])) return;
    each(apply(withinRoot, root, ["*"]), (inner) => clear(inner, false));
    watch(root);
  };
  const clear = (node, deep) => {
    if (apply(kindOf, node, []) !== 1) return;
    if (rules(node)) return void apply(remove, node, []);
    open(node);
    if (deep) each(apply(within, node, ["*"]), (inner) => clear(inner, false));
  };
  const seen = (records) => {
    for (let i = 0; i < records.length; i++) {
      try { clear(apply(targetOf, records[i], []), false); } catch (e) {}
      try { each(apply(addedOf, records[i], []), (node) => clear(node, true)); } catch (e) {}
    }
  };
  const watch = (root) => {
    if (apply(has, watched, [root])) return;
    apply(observe, new Observer(seen), [root, asked]);
    apply(add, watched, [root]);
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
    // Taken out by the browser itself, not by a function of the page's own script world, which the page can replace.
    void (async () => {
      await client.send("DOM.getDocument", { depth: 0 });
      const { nodeIds } = await client.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [backendNodeId] });
      const nodeId = nodeIds[0];
      if (nodeId !== undefined && nodeId !== 0) await client.send("DOM.removeNode", { nodeId });
    })().catch(() => {
      // Gone already: the script in the page took it out first.
    });
  });
  await client.send("Preload.enable").catch(() => {});
}
