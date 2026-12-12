import { constants } from "node:fs";
import { open } from "node:fs/promises";

/**
 * Headers a run sends to its target's own origin to pass the target's deployment protection, so that a protected
 * preview can be tested without its owner turning the protection off. Given by trusted code from outside the request
 * the model sees (`run --target-access <file>`), never by the plan, the model or the application.
 *
 * Only the names below are taken. Vercel's "Protection Bypass for Automation" is a secret the project's owner makes in
 * their own project, which leaves the protection on: a request that carries it in `x-vercel-protection-bypass` is let
 * through, and with `x-vercel-set-bypass-cookie` the answer sets a cookie for that host, so that the browser's own
 * later requests there pass too.
 *
 * Where they go (`accessHeadersFor`): only on a request whose origin is exactly the target's (scheme, host and port),
 * and only on the requests the engine sends itself with no redirect followed: a page load and a write, which the run's
 * network filter sends (`networkFilter`), and the engine's own requests of the application, which all go through
 * `engineFetch`: the version and server-date reads, fixture creation, discovery's sitemap reads and the executor's
 * `api_request`. No redirect is followed with them but the cookie redirect below; a write carried on by a 307 or 308 is
 * sent on with the bypass header only when its next address is on the same origin. Only a page load asks for the
 * cookie; the target answers that with a redirect to the same address which sets it, and the filter follows that
 * redirect itself, with the bypass header. The cookie lands in the browser context (a request the filter sends shares
 * the context's cookie store), and a read the page makes of its own resources (a script, a style, an image, a fetch)
 * goes from the browser without the headers and passes on it, as the browser keeps it to that host. So nothing of them
 * goes to another host, a redirect's target elsewhere or a third party.
 *
 * The secret is kept out of everything the run writes or shows: it is withheld by the session's vault (scrubbed from
 * every text that is), the run's live log and the files the run writes are scrubbed of it, the browser's trace, which
 * would record the headers sent, is not recorded, and a refusal or an error never repeats it.
 */
export type TargetAccess = {
  /** The target's origin, exactly as `new URL(baseUrl).origin` reads it. */
  origin: string;
  headers: Readonly<Record<string, string>>;
};

/** `pageLoads`: sent only on a page load (`accessHeadersFor`). */
type HeaderRule = { value: RegExp; secret: boolean; what: string; pageLoads?: true };

/** The header names taken, with the form of each one's value. Lower case, as written in the file. */
const HEADERS: Readonly<Record<string, HeaderRule>> = {
  // It starts with a letter or a digit: no written form of it then starts with an escape (`secretForms`).
  "x-vercel-protection-bypass": { value: /^[A-Za-z0-9][A-Za-z0-9._~+/=-]{15,255}$/, secret: true, what: "16 to 256 letters, digits or the characters . _ ~ + / = -, starting with a letter or a digit" },
  // "samesitenone" is not taken: the target is always the top-level page (a frame from another origin is refused), so
  // all it would do is weaken the cookie's SameSite. Asked for on page loads alone: the target answers a request that
  // carries it with a redirect to the same address that sets the cookie, which a write or one of the engine's own
  // reads has no use for.
  "x-vercel-set-bypass-cookie": { value: /^true$/, secret: false, what: '"true"', pageLoads: true },
};

export const ACCESS_HEADER_NAMES: readonly string[] = Object.keys(HEADERS);

/** The most a target-access file may hold, in bytes. */
export const ACCESS_FILE_MOST_BYTES = 4096;

/**
 * A target-access file that is refused. The message names rules, and the fields and header names the engine itself
 * knows, never anything of the file's own: a name the file gives is not repeated (a secret can stand where a name
 * should), and as a backstop every text the file holds, and every word shaped like a secret, is taken out of it.
 */
export class TargetAccessRefused extends Error {
  constructor(problems: string[], given?: unknown, target?: string) {
    super(withheldFrom(`The target access was refused:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`, given, target));
    this.name = "TargetAccessRefused";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A word of the characters a secret is made of, long enough to be one. */
const SECRET_SHAPED = /[A-Za-z0-9._~+/=-]{16,}/g;

/** Every text a parsed file holds, its keys among them, at any depth. */
function textsOf(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value) textsOf(item, into);
  else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      into.push(key);
      textsOf(item, into);
    }
  }
  return into;
}

/**
 * The message with nothing of the file's in it: each text the file holds that is not one of the engine's own words
 * (a field or header name it knows, the run's target origin) is replaced, and so is each word shaped like a secret
 * that is not part of those.
 */
function withheldFrom(message: string, given: unknown, target?: string): string {
  const own = [...new Set<string>(["origin", "headers", "true", ...ACCESS_HEADER_NAMES, ...(target === undefined ? [] : [target])])].sort((a, b) => b.length - a.length);
  // The engine's own words are set aside first, so that a text of the file's that runs into one of them (a header
  // name with a space after it) takes nothing of them away.
  let out = message.replaceAll("\u0000", "");
  own.forEach((word, index) => (out = out.split(word).join(`\u0000${index}\u0000`)));
  const texts = [...new Set(textsOf(given))].filter((text) => text.length >= 8 && !own.includes(text)).sort((a, b) => b.length - a.length);
  for (const text of texts) out = out.split(text).join("[withheld]");
  out = out.replace(SECRET_SHAPED, "[withheld]");
  return out.replace(/\u0000(\d+)\u0000/g, (_whole, index: string) => own[Number(index)] ?? "[withheld]");
}

/**
 * The target access a file's JSON holds, for a run whose target is `baseUrl`, or a refusal listing every problem.
 *
 *   { "origin": "https://<the target's host>", "headers": { "x-vercel-protection-bypass": "<secret>", "x-vercel-set-bypass-cookie": "true" } }
 *
 * - nothing but `origin` and `headers` (a field it does not know is counted, never named);
 * - `origin` is the target's own origin, exactly: an https origin, or http on this machine's loopback (for trials here),
 *   so that a secret is never sent over plain http elsewhere;
 * - `headers` names only the headers above, in lower case, each once, with a value of its form (a name it does not
 *   know is counted, never named: a secret can stand where a name should);
 * - `x-vercel-protection-bypass` comes with `x-vercel-set-bypass-cookie`: the page's own reads carry no header, and pass
 *   only on the cookie that one asks for.
 * Pure.
 */
export function targetAccessOf(value: unknown, baseUrl: string): TargetAccess {
  const problems: string[] = [];
  let target: string;
  try {
    target = new URL(baseUrl).origin;
  } catch {
    throw new TargetAccessRefused(["the run's target is not an address"], value);
  }
  if (!isRecord(value)) throw new TargetAccessRefused(['it must be a JSON object with "origin" and "headers"'], value, target);
  const extra = Object.keys(value).filter((key) => key !== "origin" && key !== "headers").length;
  if (extra > 0) problems.push(`it has ${extra} ${extra === 1 ? "field" : "fields"} it must not: only "origin" and "headers" are taken`);

  const origin = value.origin;
  if (typeof origin !== "string") problems.push('"origin" must be the target\'s origin, as text');
  else if (origin !== target) problems.push(`"origin" must be exactly the run's target origin (${target})`);
  else {
    const url = new URL(origin);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) problems.push('"origin" must be https: a secret is never sent over plain http, except to this machine');
  }

  const headers: Record<string, string> = {};
  if (!isRecord(value.headers)) problems.push('"headers" must be an object of header names and values');
  else {
    const given = Object.entries(value.headers);
    if (given.length === 0) problems.push('"headers" names no header');
    let unknown = 0;
    for (const [name, text] of given) {
      const rule = Object.hasOwn(HEADERS, name) ? HEADERS[name] : undefined;
      if (rule === undefined) {
        unknown += 1;
        continue;
      }
      if (typeof text !== "string" || !rule.value.test(text)) {
        problems.push(`the value of ${name} must be ${rule.what}`);
        continue;
      }
      headers[name] = text;
    }
    if (unknown > 0) {
      problems.push(`${unknown} header ${unknown === 1 ? "name is" : "names are"} not taken: only ${ACCESS_HEADER_NAMES.join(" and ")}, in lower case`);
    }
    if (Object.hasOwn(headers, "x-vercel-protection-bypass") && !Object.hasOwn(headers, "x-vercel-set-bypass-cookie")) {
      problems.push("x-vercel-protection-bypass needs x-vercel-set-bypass-cookie too: the page's own reads pass only on the cookie it asks for");
    }
    if (Object.hasOwn(headers, "x-vercel-set-bypass-cookie") && !Object.hasOwn(headers, "x-vercel-protection-bypass")) {
      problems.push("x-vercel-set-bypass-cookie is taken only with x-vercel-protection-bypass");
    }
  }
  if (problems.length > 0) throw new TargetAccessRefused(problems, value, target);
  return { origin: target, headers: Object.freeze(headers) };
}

/**
 * Reads a target-access file (`targetAccessOf`). Only a regular file is read, not through a symbolic link, of at most
 * `ACCESS_FILE_MOST_BYTES`, that its owner alone may read or write (mode 0600 or narrower). Any other, and a file
 * that cannot be read or is not JSON, is refused the same way. The file is left where it is.
 */
export async function loadTargetAccess(file: string, baseUrl: string): Promise<TargetAccess> {
  let text: string;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Not through a link, and without waiting on a pipe or a device that has nothing to give.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw new TargetAccessRefused([(error as NodeJS.ErrnoException).code === "ELOOP" ? "the file is a symbolic link: only a regular file is read" : "the file could not be read"]);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new TargetAccessRefused(["the file is not a regular file"]);
    if (stat.size > ACCESS_FILE_MOST_BYTES) throw new TargetAccessRefused([`the file is larger than ${ACCESS_FILE_MOST_BYTES} bytes`]);
    if ((stat.mode & 0o177) !== 0) throw new TargetAccessRefused(["its mode must be 0600 or narrower: only its owner may read or write it"]);
    const buffer = Buffer.alloc(ACCESS_FILE_MOST_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > ACCESS_FILE_MOST_BYTES) throw new TargetAccessRefused([`the file is larger than ${ACCESS_FILE_MOST_BYTES} bytes`]);
    text = buffer.subarray(0, bytesRead).toString("utf8");
  } catch (error) {
    if (error instanceof TargetAccessRefused) throw error;
    throw new TargetAccessRefused(["the file could not be read"]);
  } finally {
    await handle.close().catch(() => {});
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TargetAccessRefused(["the file is not JSON"], text);
  }
  return targetAccessOf(parsed, baseUrl);
}

/**
 * The access headers for a request to `url`: those of `access` when the address is on exactly its origin, and none
 * otherwise (another host, another port, another scheme, or an address that cannot be read). The header that asks
 * for the bypass cookie (`x-vercel-set-bypass-cookie`) only with `pageLoad`: the target answers it with a redirect to
 * the same address that sets the cookie, which only a page load, whose own reads pass on that cookie, has a use for.
 * Pure.
 */
export function accessHeadersFor(access: TargetAccess | undefined, url: string, options: { pageLoad?: boolean } = {}): Readonly<Record<string, string>> | undefined {
  if (access === undefined) return undefined;
  try {
    if (new URL(url).origin !== access.origin) return undefined;
  } catch {
    return undefined;
  }
  return options.pageLoad ? access.headers : Object.fromEntries(Object.entries(access.headers).filter(([name]) => HEADERS[name]?.pageLoads !== true));
}

/** What the engine's own requests of the application may set; the rest is `engineFetch`'s. */
export type EngineFetchOptions = { method?: string; data?: unknown; timeout?: number };

/**
 * Every request the engine itself sends to the application, outside the browser, goes through here: the access
 * headers for that very address (`accessHeadersFor`, asked again for each, without the one that asks for the cookie),
 * and never a redirect followed. Playwright's request context follows redirects unless told not to, and keeps the
 * headers it was given when it does, wherever the redirect leads; so no request with them is sent any other way.
 */
export function engineFetch<R>(
  request: { fetch(url: string, options: EngineFetchOptions & { maxRedirects: number; headers?: Record<string, string> }): Promise<R> },
  url: string,
  access: TargetAccess | undefined,
  options: EngineFetchOptions = {},
): Promise<R> {
  const headers = accessHeadersFor(access, url);
  return request.fetch(url, { ...options, maxRedirects: 0, ...(headers === undefined ? {} : { headers: { ...headers } }) });
}

/** The values the run must keep out of everything it writes or shows, by header name. */
export function accessSecrets(access: TargetAccess | undefined): [name: string, value: string][] {
  if (access === undefined) return [];
  return Object.entries(access.headers).filter(([name]) => HEADERS[name]?.secret === true);
}
