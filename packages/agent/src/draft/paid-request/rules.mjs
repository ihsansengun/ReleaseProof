// THE REQUEST A PAID RUN SENDS, BYTE FOR BYTE, AND WHAT IT IS HELD TO. Plain JavaScript that imports node:crypto
// alone, read by both sides of the one way a paid request leaves the machine:
//   - the engine (its proposer that asks a model), which builds the request, prints it for the owner and works out the
//     fingerprints the owner's approval binds;
//   - the sending process (sender.mjs), which holds the request it is handed to the approved fingerprint and writes
//     exactly these bytes to the model API, and nothing else.
// So what is approved and what is sent are worked out by one piece of code.
//
// A request is its head (`requestText`): fixed lines, each ending CR LF, then an empty line, then the body. Nothing
// in it comes from the environment, a configuration file or the model client: the address, the headers and their
// values are written here. Its fingerprint is the SHA-256 of all of it with KEY_STANDS_FOR in place of the key. The
// repair's fingerprint is that of the request made of its body with "notKept" standing as NOT_KEPT_STANDS_FOR.
import { createHash } from "node:crypto";

/** Where every paid request goes: this host, on port 443, over TLS, at this path. */
export const MODEL_API_HOST = "api.anthropic.com";
export const MODEL_API_PATH = "/v1/messages";
export const MODEL_API_URL = `https://${MODEL_API_HOST}${MODEL_API_PATH}`;
/** The API version every request is sent with. */
export const MODEL_API_VERSION = "2026-10-21";

/** What stands for the key in a request as it is printed and fingerprinted: the key itself is never printed. */
export const KEY_STANDS_FOR = "<ANTHROPIC_API_KEY>";

/**
 * What stands, in the repair request that is approved, for the one part a reply decides: the list of the first
 * reply's proposals the engine did not keep, each with the id the model gave it (where it is a name a check could
 * have), the line it named where the criteria text holds that line, and the engine's reasons in its own words.
 */
export const NOT_KEPT_STANDS_FOR = "<built from the first reply: each of its proposals the engine did not keep, as { id, line, reasons }>";

/** The longest body a request may have. */
export const BODY_LIMIT_BYTES = 4_000_000;

/** A key as it may be written into a request: letters, digits, "-" and "_" only, so nothing can be added to the head through it. */
const KEY = /^[A-Za-z0-9_-]{1,256}$/;

/** A fingerprint as an approval holds one. */
const SHA256 = /^[0-9a-f]{64}$/;

/** Why a request was not sent, in fixed words. */
export const NOT_SENT = Object.freeze({
  key: "the request was not sent: the key is not one that can be written into a request as it is (letters, digits, \"-\" and \"_\" only)",
  body: "the request was not sent: its body is not the approved one",
  heldTo: "the request was not sent: it is not held to one approved fingerprint",
});

/** The SHA-256 of a text's UTF-8 bytes, in hex. */
export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The request, exactly as it is written to the connection: the request line and the headers, in this order, each
 * line ending CR LF, an empty line, then the body. The key goes in one place only, after "Bearer ".
 */
export function requestText(key, body) {
  return [
    `POST ${MODEL_API_PATH} HTTP/1.1`,
    `Host: ${MODEL_API_HOST}`,
    `Authorization: Bearer ${key}`,
    `Anthropic-Version: ${MODEL_API_VERSION}`,
    "Content-Type: application/json",
    "Accept: application/json",
    "Accept-Encoding: identity",
    `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");
}

/** The fingerprint of the request made of this body: its SHA-256, with KEY_STANDS_FOR in place of the key. */
export function requestFingerprint(body) {
  return sha256Hex(requestText(KEY_STANDS_FOR, body));
}

/** A list of what was not kept as the repair's approval describes it: entries of an id, a line and the engine's reasons, nothing else. */
function notKeptList(value) {
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
      const { id, line, reasons, ...rest } = entry;
      return Object.keys(rest).length === 0 && typeof id === "string" && (line === undefined || Number.isSafeInteger(line)) && Array.isArray(reasons) && reasons.every((reason) => typeof reason === "string");
    })
  );
}

/**
 * The body of a repair request as it is approved: this body with its "notKept" standing as NOT_KEPT_STANDS_FOR; or
 * undefined if it is not a repair body as the engine builds one (its bytes exactly what JSON writes of it, one
 * message whose text is JSON written the same way, and a list of what was not kept of the approved shape).
 */
export function repairTemplateOf(body) {
  try {
    const sent = JSON.parse(body);
    if (typeof sent !== "object" || sent === null || JSON.stringify(sent) !== body || !Array.isArray(sent.messages) || sent.messages.length !== 1) return undefined;
    const message = sent.messages[0];
    if (typeof message !== "object" || message === null || typeof message.content !== "string") return undefined;
    const user = JSON.parse(message.content);
    if (typeof user !== "object" || user === null || Array.isArray(user) || JSON.stringify(user) !== message.content || !notKeptList(user.notKept)) return undefined;
    return JSON.stringify({ ...sent, messages: [{ ...message, content: JSON.stringify({ ...user, notKept: NOT_KEPT_STANDS_FOR }) }] });
  } catch {
    return undefined;
  }
}

/**
 * Whether a request may be sent, and if so its exact text; or why not, in fixed words (NOT_SENT). It may be sent
 * only with a key that can be written as it is, and a body under the limit whose request is the approved one:
 * `heldTo` is exactly one of `{ firstAskSha256 }` (the fingerprint of the whole request) and
 * `{ repairTemplateSha256 }` (the fingerprint of the request made of its body's template, `repairTemplateOf`).
 */
export function checkRequest(key, body, heldTo) {
  if (typeof key !== "string" || !KEY.test(key)) return { notSent: NOT_SENT.key };
  if (typeof heldTo !== "object" || heldTo === null || Array.isArray(heldTo)) return { notSent: NOT_SENT.heldTo };
  const names = Object.keys(heldTo);
  if (names.length !== 1 || (names[0] !== "firstAskSha256" && names[0] !== "repairTemplateSha256") || typeof heldTo[names[0]] !== "string" || !SHA256.test(heldTo[names[0]])) return { notSent: NOT_SENT.heldTo };
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > BODY_LIMIT_BYTES) return { notSent: NOT_SENT.body };
  if (names[0] === "firstAskSha256") {
    if (requestFingerprint(body) !== heldTo.firstAskSha256) return { notSent: NOT_SENT.body };
  } else {
    const template = repairTemplateOf(body);
    if (template === undefined || requestFingerprint(template) !== heldTo.repairTemplateSha256) return { notSent: NOT_SENT.body };
  }
  return { text: requestText(key, body) };
}
