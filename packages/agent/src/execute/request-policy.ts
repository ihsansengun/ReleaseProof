import type { APIResponse, Request, Route } from "playwright";
import { accessHeadersFor, type TargetAccess } from "../target-access.ts";
import { PRELOADING_RULES_HEADER } from "./preloading.ts";
import { requestAllowed, type Session } from "./tools.ts";

/** A request the browser is about to send, as the run's network filter sees it. */
export type BrowserRequest = {
  url: string;
  method: string;
  /** Playwright's resource type: document, script, stylesheet, image, font, media, fetch, xhr, and the rest. */
  resourceType: string;
  /** Whether the request loads a document into a frame (the page itself, or a frame in it). */
  isNavigation: boolean;
  /**
   * Set, in a run held to safeguards, for a GET or HEAD the page sends by itself, outside the run's actions, that does
   * not load a document into a page itself (`SessionGuard.pageRead`). See `browserRequestAllowed`.
   */
  byPage?: boolean;
};

export type RequestPolicy = {
  /** The application's own origin. */
  origin: string;
  /** Which state-changing requests may go to the application's own origin. */
  writes: Session["writes"];
  /** Whether a page may load what it renders with from other origins. See `crossOriginAllowed`. */
  thirdPartyAssets: boolean;
  /**
   * Headers that let the run past the target's deployment protection (`target-access.ts`). Added only to what is
   * sent from here, and only where the address is on exactly their origin: see `networkFilter`.
   */
  access?: TargetAccess;
};

/** What a page renders with. Read with GET, or asked about with HEAD. */
const RENDERED_WITH = new Set(["script", "stylesheet", "image", "font", "media"]);
/** Reads a page's own script makes. Only GET. */
const SCRIPT_READS = new Set(["fetch", "xhr"]);
/** The methods that only read. */
const READS = new Set(["GET", "HEAD"]);

/**
 * Names that are never public: a single label (such as "localhost" or a machine on a private network), and the
 * suffixes reserved for local, private or test networks, among them the private networks of hosting platforms.
 */
const LOCAL_SUFFIXES = ["localhost", "local", "localdomain", "internal", "intranet", "private", "lan", "home", "corp", "home.arpa", "test", "invalid", "example", "flycast"];

/**
 * Whether the browser may send a request.
 *
 * To the application's own origin: whatever its write policy allows (every GET and HEAD, and the writes it names).
 *
 * To any other origin: nothing, unless `thirdPartyAssets` is on. Then only a GET or HEAD of a script, stylesheet,
 * image, font or media file, or a GET made by fetch or XMLHttpRequest, and only over https on the default port to a
 * host that is a public name (see `publicHttpsAddress`). A navigation to another origin, a frame from another
 * origin, and every request to another origin that is not a GET or HEAD are refused.
 *
 * But for a read the page sends by itself in a run held to safeguards (`byPage`): with `thirdPartyAssets` on, it may
 * be any GET or HEAD on the same terms, a frame from another origin among them. A navigation of a page itself to
 * another origin, and every write to another origin, are refused whoever sends them.
 *
 * The same question is asked of the address a redirect sends a request on to, before the browser is given the
 * redirect: see `networkFilter`, which also says which redirects are not seen.
 *
 * What this cannot see: where a name resolves to (a public name can be pointed at a private address). The engine
 * resolves no name. That is for the network the browser runs on: the dashboard's hosted machines for test runs refuse
 * every private address at their firewall, and its local runner's proxy lets through only the hosts it lists, and only
 * where every address the name resolves to is public.
 */
export function browserRequestAllowed(policy: RequestPolicy, request: BrowserRequest): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin === policy.origin) return requestAllowed(policy.writes, request.method, url.pathname);
  return policy.thirdPartyAssets && (crossOriginAllowed(url, request) || pageReadAllowed(url, request));
}

/** What the network filter tells of, beyond letting a request go or not. */
export type FilterNotices = {
  /**
   * The application answered a request with a redirect to an address the policy refuses, and the request was
   * stopped there: the browser was never given the redirect. `to` is the address it named.
   */
  redirectRefused?: (request: Request, to: string) => void;
  /**
   * The filter refused a request: the policy does not allow it ("policy"), its answer redirected it to an address the
   * policy refuses ("redirect"), or it was carried on through too many redirects ("redirects"). Told after
   * `redirectRefused`, for every refusal.
   */
  refused?: (request: Request, why: "policy" | "redirect" | "redirects") => void;
  /**
   * The application answered a request that was sent from here with a redirect the policy allows, and it is about to be
   * followed to `next`: from here, where it carries a write on, else by the browser. `false`: it is not followed, and
   * the request ends there.
   */
  followed?: (request: Request, status: number, next: BrowserRequest) => boolean;
  /**
   * The filter is about to give the browser its own answer to a request it sent from here (a navigation, or a write):
   * told before the browser has it. For a document, the moment from which it can begin to load.
   */
  answering?: (request: Request) => void;
  /**
   * The target set cookies in its answer to a page load that asked for the bypass cookie: their values (each of
   * `ACCESS_COOKIE_LEAST` characters or more). Such a cookie lets anyone who holds it past the protection on that
   * host while it lasts, so its value is to be withheld as the secret is.
   */
  accessCookies?: (values: string[]) => void;
};

/**
 * The fewest characters a cookie value set in answer to the access has, to be withheld (`accessCookies`). A shorter
 * value carries too little to stand for a credential, and taking it out of every text would garble ordinary words.
 */
export const ACCESS_COOKIE_LEAST = 16;

/** The values of the cookies an answer sets, each of `ACCESS_COOKIE_LEAST` characters or more. */
export function setCookieValues(response: { headersArray(): { name: string; value: string }[] }): string[] {
  return response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .flatMap((header) => header.value.split("\n"))
    .map((line) => {
      const pair = line.split(";")[0] ?? "";
      const at = pair.indexOf("=");
      return at < 0 ? "" : pair.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
    })
    .filter((value) => value.length >= ACCESS_COOKIE_LEAST);
}

/** How many redirects that carry a write on with its body (307, 308) are followed before the write is stopped. */
const MOST_CARRIED = 5;

/** The route as the filter uses it. */
type FilterRoute = Pick<Route, "request" | "continue" | "abort" | "fetch" | "fulfill">;

/**
 * The run's network filter, for `context.route("**\/*", ...)`. Each request is refused or let go by
 * `browserRequestAllowed`. The policy is asked for again on every request, so a session can be tightened while it
 * runs. `byPage` tells a read the page sends by itself (`BrowserRequest.byPage`); without it, none is one.
 *
 * Redirects. Playwright hands a route only the first request of a chain: the browser follows a redirect without
 * asking the route again. So a navigation and every write are not let go to the browser's own network stack.
 * They are sent from here with no redirect followed (`route.fetch({ maxRedirects: 0 })`), and a redirect in the
 * answer is checked before the browser is given it:
 *
 * - to an address the policy refuses (another origin for a navigation, or for a write; a write the list does not
 *   name): the request is stopped, and the browser is never given the redirect;
 * - one that turns the request into a read (301 or 302 after a POST, 303): the browser is given it and follows it
 *   to the address just checked;
 * - one that carries a write on with its body (307, 308): it is followed from here, and checked again, up to
 *   `MOST_CARRIED` times. The browser is given the last answer under the first request's address, so a write
 *   that is carried on and then answered with a page leaves the browser at the first address.
 *
 * Not seen in the browser: a redirect in the answer to an address the browser was sent on to (the second hop of a
 * chain of reads), and a redirect in the answer to any other read (a script, an image, a fetch with GET). Those
 * are reads, but they can reach an address the policy refuses. The caller watches the page's own chain (see
 * `openSession`); the rest is for a network-layer filter. Requests sent from here leave from the engine's own
 * process, not the browser's, so such a filter has to hold that process too.
 *
 * Access headers (`policy.access`). They are added only to what is sent from here, and only to an address on exactly
 * their origin: the first request, and a write carried on by a 307 or 308 only where its next address is on that
 * origin too. A page load alone asks for the bypass cookie; the target's answer to that, a redirect to the same
 * address that sets it, is followed from here with the bypass header, and the cookie lands in the browser context.
 * The values of the cookies that answer sets are handed to `notices.accessCookies`, to be withheld.
 * A read the browser sends itself (`route.continue()`) never gets the headers: Playwright would keep headers given
 * there on every redirect the browser then follows, wherever it went. Those reads pass on the cookie.
 */
export function networkFilter(policy: () => RequestPolicy, notices: FilterNotices = {}, byPage?: (request: Request) => boolean) {
  return async (route: FilterRoute): Promise<void> => {
    const request = route.request();
    const seen: BrowserRequest = { url: request.url(), method: request.method(), resourceType: request.resourceType(), isNavigation: request.isNavigationRequest(), ...(byPage?.(request) ? { byPage: true } : {}) };
    const current = policy();
    if (!browserRequestAllowed(current, seen)) {
      notices.refused?.(request, "policy");
      return route.abort();
    }
    if (!seen.isNavigation && READS.has(seen.method.toUpperCase())) return route.continue();
    return answerHere(route, current, seen, notices);
  };
}

/** Sends a navigation or a write from here, and checks a redirect in its answer before the browser gets it. */
async function answerHere(route: FilterRoute, policy: RequestPolicy, first: BrowserRequest, notices: FilterNotices): Promise<void> {
  let response: APIResponse;
  try {
    // The headers the browser would have sent, and the access headers on top, for an address on their origin alone.
    // With none, the request is sent as the browser made it.
    // Every request sent from here goes through this one call: no redirect followed, and the access headers asked
    // for again for each address.
    const send = async (url: string, next: boolean, pageLoad: boolean): Promise<APIResponse> => {
      const access = accessHeadersFor(policy.access, url, { pageLoad });
      const headers = access === undefined ? {} : { headers: { ...(await route.request().allHeaders()), ...access } };
      return route.fetch({ ...(next ? { url } : {}), maxRedirects: 0, ...headers });
    };
    // A page load alone asks the target for the cookie that lets the page's own reads through.
    const pageLoad = first.isNavigation && READS.has(first.method.toUpperCase());
    const askedCookie = pageLoad && accessHeadersFor(policy.access, first.url) !== undefined;
    response = await send(first.url, false, pageLoad);
    // What the answer sets is withheld before anything of the page is read: a page can print the cookies it is sent.
    if (askedCookie) notices.accessCookies?.(setCookieValues(response));
    // The target answers that with a redirect to the very same address, which sets the cookie. It is followed from
    // here, once, with the bypass header: the page is loaded on the header whether or not the cookie took. The
    // cookie itself is in the browser context already: a request sent from here shares the context's cookie store.
    const again = askedCookie ? redirectOf(response, first) : undefined;
    if (again !== undefined && again.url === first.url && again.method === first.method) response = await send(first.url, true, false);
    let at = first;
    for (let carried = 0; ; carried += 1) {
      const next = redirectOf(response, at);
      if (next === undefined) break;
      if (!browserRequestAllowed(policy, next)) {
        notices.redirectRefused?.(route.request(), next.url);
        notices.refused?.(route.request(), "redirect");
        return await route.abort();
      }
      if (notices.followed?.(route.request(), response.status(), next) === false) return await route.abort();
      if (READS.has(next.method)) break;
      if (carried >= MOST_CARRIED) {
        notices.refused?.(route.request(), "redirects");
        return await route.abort();
      }
      // The method and the body stay those of the request the browser made.
      response = await send(next.url, true, false);
      at = next;
    }
  } catch {
    // Not answered (the address did not answer, or the page went away): the browser is told the request failed.
    return route.abort().catch(() => {});
  }
  // The body was decoded when it was fetched; the browser is not to decode it again. Nor is it told of files of
  // preloading rules: what the browser would load from them is asked of no route (`preloading.ts`).
  const headers = Object.fromEntries(Object.entries(response.headers()).filter(([name]) => name !== "content-encoding" && name !== "content-length" && name !== PRELOADING_RULES_HEADER));
  notices.answering?.(route.request());
  return route.fulfill({ response, headers }).catch(() => route.abort().catch(() => {}));
}

/** Where a redirect in an answer sends the request on to, and with which method; nothing if it is not a redirect. */
export function redirectOf(response: { status(): number; headers(): Record<string, string> }, at: BrowserRequest): BrowserRequest | undefined {
  const status = response.status();
  if (![301, 302, 303, 307, 308].includes(status)) return undefined;
  const location = response.headers()["location"];
  if (location === undefined) return undefined;
  let url: string;
  try {
    url = new URL(location, at.url).href;
  } catch {
    // Not an address: refused like any other that cannot be read.
    url = location;
  }
  const method = at.method.toUpperCase();
  // As the browser does: 303 turns everything but HEAD into a GET, and 301 and 302 turn a POST into one.
  const next = status === 303 ? (method === "HEAD" ? "HEAD" : "GET") : (status === 301 || status === 302) && method === "POST" ? "GET" : at.method;
  return { url, method: next, resourceType: at.resourceType, isNavigation: at.isNavigation, ...(at.byPage ? { byPage: true } : {}) };
}

/**
 * A script for `context.addInitScript`: the page is not given the ways of sending that the request filter does not
 * see. A worker shared between pages sends its requests where no route of the page's is asked (`SharedWorker`). A
 * request put by for the browser to send later (`fetchLater`), a beacon (`navigator.sendBeacon`) and a request with
 * `keepalive` are sent after their page has gone when it is being left, and then pass the filter. And whatever a
 * document sends once it is being left (from `pagehide`, while it is hidden, in `unload`) is not routed by
 * Playwright at all: a POST, an image, anything (seen here with Chromium 153; `beforeunload` is still routed).
 *
 * So: `SharedWorker` and `fetchLater` are taken away; `navigator.sendBeacon` sends nothing and says so (false);
 * `fetch` and `Request` treat `keepalive: true` as false, so that such a request is an ordinary one, which the
 * filter sees while the page is there; the page's own script is not told that it is being left (`pagehide`,
 * `unload`, `freeze`, and `visibilitychange` to hidden, the four the remote check runner looks for, do not reach
 * its listeners; `unload` only where the document's permissions policy allows it, as elsewhere it never fires), so it
 * does not run then; and should anything run then all the same, `fetch` fails and
 * `XMLHttpRequest` sends nothing. The listeners are added before the page's own script runs, so they are the
 * first to hear, and what the script uses is kept from before the page could replace it. It runs in every
 * document the page loads, frames and blank windows included, as the remote check runner's own init script does.
 * A string, so that no build step can change it.
 *
 * What changes for the application: what it does as its page is left (saving a draft, a last report) does not
 * happen. Where this script applies the run may not send most of that anyway, and what it could send would not be
 * seen.
 *
 * Not covered: what a dedicated worker or a service worker does itself (its requests are routed, its WebSockets
 * are not), and anything a page could reach that this script does not run in. Those are for a filter on the
 * network the browser runs on.
 */
export const UNSEEN_SENDS_REMOVED = `(() => {
  const apply = Reflect.apply;
  const construct = Reflect.construct;
  const get = Reflect.get;
  const has = Reflect.has;
  const defineProperty = Object.defineProperty;
  const ProxyOf = Proxy;
  const stopNow = Event.prototype.stopImmediatePropagation;
  const visibility = (Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState") || {}).get || function () { return this.visibilityState; };
  for (const name of ["SharedWorker", "fetchLater"]) {
    try { delete globalThis[name]; } catch (e) {}
  }
  try {
    if (typeof Navigator === "function" && "sendBeacon" in Navigator.prototype) {
      defineProperty(Navigator.prototype, "sendBeacon", { configurable: true, writable: true, value: function sendBeacon() { return false; } });
    }
  } catch (e) {}
  let leaving = false;
  const left = (event) => { leaving = true; apply(stopNow, event, []); };
  // Where the document's permissions policy refuses unload, the browser never fires it and reports each listener
  // added for it as a violation, which the page's console then shows as an error of the page's own.
  let unloads = true;
  try {
    const policy = document.featurePolicy;
    if (policy && typeof policy.allowsFeature === "function") unloads = policy.allowsFeature("unload") !== false;
  } catch (e) {}
  for (const name of unloads ? ["pagehide", "unload", "freeze"] : ["pagehide", "freeze"]) addEventListener(name, left, { capture: true });
  addEventListener("visibilitychange", (event) => {
    if (apply(visibility, document, []) === "hidden") left(event);
    else leaving = false;
  }, { capture: true });
  for (const name of ["pageshow", "resume"]) addEventListener(name, () => { leaving = false; }, { capture: true });
  const XHR = globalThis.XMLHttpRequest;
  if (typeof XHR === "function") {
    const nativeSend = XHR.prototype.send;
    defineProperty(XHR.prototype, "send", { configurable: true, writable: true, value: function send(body) {
      if (leaving) throw new DOMException("Not sent: the page is being left.", "NetworkError");
      return apply(nativeSend, this, [body]);
    } });
  }
  const keptAlive = (input, init) =>
    (init !== null && typeof init === "object" && Boolean(init.keepalive)) || (input !== null && typeof input === "object" && input.keepalive === true);
  const notKeptAlive = (input, init) => {
    if (!keptAlive(input, init)) return init;
    const given = init !== null && typeof init === "object" ? init : {};
    return new ProxyOf(given, {
      get: (target, key) => (key === "keepalive" ? false : get(target, key)),
      has: (target, key) => key === "keepalive" || has(target, key),
    });
  };
  const NativeRequest = globalThis.Request;
  if (typeof NativeRequest === "function") {
    const Request = function Request(input, init) {
      if (new.target === undefined) return NativeRequest(input, init);
      return construct(NativeRequest, [input, notKeptAlive(input, init)], new.target);
    };
    Request.prototype = NativeRequest.prototype;
    defineProperty(NativeRequest.prototype, "constructor", { configurable: true, writable: true, value: Request });
    defineProperty(globalThis, "Request", { configurable: true, writable: true, value: Request });
  }
  const nativeFetch = globalThis.fetch;
  if (typeof nativeFetch === "function") {
    defineProperty(globalThis, "fetch", { configurable: true, writable: true, enumerable: true, value: function fetch(input, init) {
      if (leaving) return Promise.reject(new TypeError("Not sent: the page is being left."));
      return apply(nativeFetch, this, [input, notKeptAlive(input, init)]);
    } });
  }
})();`;

/**
 * A read the page sends by itself (`BrowserRequest.byPage`): a GET or HEAD of any kind, a frame's document among them,
 * to a public https address. Never a navigation of a page itself: `byPage` is not set for one.
 */
function pageReadAllowed(url: URL, request: BrowserRequest): boolean {
  return request.byPage === true && READS.has(request.method.toUpperCase()) && publicHttpsAddress(url);
}

function crossOriginAllowed(url: URL, request: BrowserRequest): boolean {
  if (request.isNavigation || request.resourceType === "document") return false;
  const method = request.method.toUpperCase();
  const allowed = RENDERED_WITH.has(request.resourceType) ? method === "GET" || method === "HEAD" : SCRIPT_READS.has(request.resourceType) ? method === "GET" : false;
  return allowed && publicHttpsAddress(url);
}

/**
 * Whether an address is https on its default port, carries no credentials, and names a host that could be public:
 * not an IP address, not a single label, no empty label, and not under a suffix kept for local, private or test
 * networks.
 */
export function publicHttpsAddress(url: URL): boolean {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  // The parser writes every form of an IPv4 address (decimal, hexadecimal, short) as four dotted numbers, and an
  // IPv6 address in brackets. One dot at the end is the root of the name, the same host.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) return false;
  const labels = host.split(".");
  // "localhost.." is not "localhost." to this check, but may be to a resolver.
  if (labels.length < 2 || labels.some((label) => label === "")) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Whether an address names this machine or a private network: a loopback, private or link-local IP address, or a
 * name that is never public (one label, an empty label, or under a suffix in `LOCAL_SUFFIXES`). Where Chromium's
 * Local Network Access would place a page served from it, as far as can be told without resolving the name.
 */
export function localAddress(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    // Loopback, unspecified, unique local (fc00::/7), link-local (fe80::/10), and IPv4 written as IPv6.
    return v6 === "::1" || v6 === "::" || /^f[cd][0-9a-f]{0,2}:/.test(v6) || /^fe[89ab][0-9a-f]?:/.test(v6) || v6.startsWith("::ffff:");
  }
  if (/^[0-9.]+$/.test(host)) {
    const [a = -1, b = -1] = host.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const labels = host.split(".");
  return labels.length < 2 || labels.some((label) => label === "") || LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
