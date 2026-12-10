import type { Route } from "playwright";
import { requestAllowed, type Session } from "./tools.ts";

/** A request the browser is about to send, as the run's network filter sees it. */
export type BrowserRequest = {
  url: string;
  method: string;
  /** Playwright's resource type: document, script, stylesheet, image, font, media, fetch, xhr, and the rest. */
  resourceType: string;
  /** Whether the request loads a document into a frame (the page itself, or a frame in it). */
  isNavigation: boolean;
};

export type RequestPolicy = {
  /** The application's own origin. */
  origin: string;
  /** Which state-changing requests may go to the application's own origin. */
  writes: Session["writes"];
  /** Whether a page may load what it renders with from other origins. See `crossOriginAllowed`. */
  thirdPartyAssets: boolean;
};

/** What a page renders with. Read with GET, or asked about with HEAD. */
const RENDERED_WITH = new Set(["script", "stylesheet", "image", "font", "media"]);
/** Reads a page's own script makes. Only GET. */
const SCRIPT_READS = new Set(["fetch", "xhr"]);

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
 * origin, and every request to another origin that is not a GET or HEAD are refused, whatever the setting.
 *
 * What this cannot see: where a name resolves to (a public name can be pointed at a private address), and the
 * request a redirect makes after the first. Both are for the network the browser runs on.
 */
export function browserRequestAllowed(policy: RequestPolicy, request: BrowserRequest): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin === policy.origin) return requestAllowed(policy.writes, request.method, url.pathname);
  return policy.thirdPartyAssets && crossOriginAllowed(url, request);
}

/**
 * The run's network filter, for `context.route("**\/*", ...)`: each request is continued or aborted by
 * `browserRequestAllowed`. The policy is asked for again on every request, so a session can be tightened while it
 * runs.
 */
export function networkFilter(policy: () => RequestPolicy) {
  return (route: Pick<Route, "request" | "continue" | "abort">): Promise<void> => {
    const request = route.request();
    const seen = { url: request.url(), method: request.method(), resourceType: request.resourceType(), isNavigation: request.isNavigationRequest() };
    return browserRequestAllowed(policy(), seen) ? route.continue() : route.abort();
  };
}

function crossOriginAllowed(url: URL, request: BrowserRequest): boolean {
  if (request.isNavigation || request.resourceType === "document") return false;
  const method = request.method.toUpperCase();
  const allowed = RENDERED_WITH.has(request.resourceType) ? method === "GET" || method === "HEAD" : SCRIPT_READS.has(request.resourceType) ? method === "GET" : false;
  return allowed && publicHttpsAddress(url);
}

/**
 * Whether an address is https on its default port, carries no credentials, and names a host that could be public:
 * not an IP address, not a single label, and not under a suffix kept for local, private or test networks.
 */
export function publicHttpsAddress(url: URL): boolean {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  // The parser writes every form of an IPv4 address (decimal, hexadecimal, short) as four dotted numbers, and an
  // IPv6 address in brackets.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) return false;
  if (!host.includes(".")) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
