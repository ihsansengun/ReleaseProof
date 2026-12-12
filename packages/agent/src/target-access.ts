import { readFile } from "node:fs/promises";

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
 * and only on the requests the engine sends itself with no redirect followed: a page load and a write, which the
 * run's network filter sends (`networkFilter`), a request the executor makes of the application (`api_request`),
 * and the engine's own reads of it before a scenario starts. A redirect is never followed with them: its next address
 * is sent with them again only when it is on the same origin. A read the page makes of its own resources (a script,
 * a style, an image, a fetch) goes from the browser without them and passes on the cookie, which the browser keeps
 * to that host. So nothing of them goes to another host, a redirect's target elsewhere or a third party.
 *
 * The secret is kept out of everything the run writes or shows: it is withheld by the session's vault (scrubbed from
 * every text that is), the browser's trace, which would record the headers sent, is not recorded, and an error never
 * repeats a value.
 */
export type TargetAccess = {
  /** The target's origin, exactly as `new URL(baseUrl).origin` reads it. */
  origin: string;
  headers: Readonly<Record<string, string>>;
};

type HeaderRule = { value: RegExp; secret: boolean; what: string };

/** The header names taken, with the form of each one's value. Lower case, as written in the file. */
const HEADERS: Readonly<Record<string, HeaderRule>> = {
  "x-vercel-protection-bypass": { value: /^[A-Za-z0-9._~+/=-]{16,256}$/, secret: true, what: "16 to 256 letters, digits or the characters . _ ~ + / = -" },
  "x-vercel-set-bypass-cookie": { value: /^(true|samesitenone)$/, secret: false, what: '"true" or "samesitenone"' },
};

export const ACCESS_HEADER_NAMES: readonly string[] = Object.keys(HEADERS);

/** A target-access file that is refused. The message names fields and rules, never a value. */
export class TargetAccessRefused extends Error {
  constructor(problems: string[]) {
    super(`The target access was refused:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.name = "TargetAccessRefused";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A name as the file gives it, made safe to repeat in a message: never a value. */
const shown = (name: string): string => JSON.stringify(name.slice(0, 64).replace(/[^\x20-\x7e]/g, "?"));

/**
 * The target access a file's JSON holds, for a run whose target is `baseUrl`, or a refusal listing every problem.
 *
 *   { "origin": "https://<the target's host>", "headers": { "x-vercel-protection-bypass": "<secret>", "x-vercel-set-bypass-cookie": "true" } }
 *
 * - nothing but `origin` and `headers`;
 * - `origin` is the target's own origin, exactly: an https origin, or http on this machine's loopback (for trials here),
 *   so that a secret is never sent over plain http elsewhere;
 * - `headers` names only the headers above, in lower case, each once, with a value of its form;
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
    throw new TargetAccessRefused(["the run's target is not an address"]);
  }
  if (!isRecord(value)) throw new TargetAccessRefused(['it must be a JSON object with "origin" and "headers"']);
  const extra = Object.keys(value).filter((key) => key !== "origin" && key !== "headers");
  if (extra.length > 0) problems.push(`it has fields it must not: ${extra.map(shown).join(", ")}`);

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
    for (const [name, text] of given) {
      const rule = Object.hasOwn(HEADERS, name) ? HEADERS[name] : undefined;
      if (rule === undefined) {
        problems.push(`the header ${shown(name)} is not taken: only ${ACCESS_HEADER_NAMES.join(" and ")}, in lower case`);
        continue;
      }
      if (typeof text !== "string" || !rule.value.test(text)) {
        problems.push(`the value of ${name} must be ${rule.what}`);
        continue;
      }
      headers[name] = text;
    }
    if (Object.hasOwn(headers, "x-vercel-protection-bypass") && !Object.hasOwn(headers, "x-vercel-set-bypass-cookie")) {
      problems.push("x-vercel-protection-bypass needs x-vercel-set-bypass-cookie too: the page's own reads pass only on the cookie it asks for");
    }
    if (Object.hasOwn(headers, "x-vercel-set-bypass-cookie") && !Object.hasOwn(headers, "x-vercel-protection-bypass")) {
      problems.push("x-vercel-set-bypass-cookie is taken only with x-vercel-protection-bypass");
    }
  }
  if (problems.length > 0) throw new TargetAccessRefused(problems);
  return { origin: target, headers: Object.freeze(headers) };
}

/** Reads a target-access file (`targetAccessOf`). A file that cannot be read or is not JSON is refused the same way. */
export async function loadTargetAccess(file: string, baseUrl: string): Promise<TargetAccess> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new TargetAccessRefused(["the file could not be read"]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TargetAccessRefused(["the file is not JSON"]);
  }
  return targetAccessOf(parsed, baseUrl);
}

/**
 * The access headers for a request to `url`: those of `access` when the address is on exactly its origin, and none
 * otherwise (another host, another port, another scheme, or an address that cannot be read). Pure.
 */
export function accessHeadersFor(access: TargetAccess | undefined, url: string): Readonly<Record<string, string>> | undefined {
  if (access === undefined) return undefined;
  try {
    return new URL(url).origin === access.origin ? access.headers : undefined;
  } catch {
    return undefined;
  }
}

/** The values the run must keep out of everything it writes or shows, by header name. */
export function accessSecrets(access: TargetAccess | undefined): [name: string, value: string][] {
  if (access === undefined) return [];
  return Object.entries(access.headers).filter(([name]) => HEADERS[name]?.secret === true);
}
