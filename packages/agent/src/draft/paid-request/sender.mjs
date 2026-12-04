// THE SENDING PROCESS: the one place a paid run's request leaves the machine. Plain JavaScript, run by child.mjs in a
// process of its own, which the engine starts for each attempt (transport.ts) as follows:
//   - the program: the Node the engine itself runs under (process.execPath), and no other;
//   - its arguments: child.mjs alone. No option of Node's: none the engine was started with, none from NODE_OPTIONS,
//     no configuration file;
//   - its environment: empty. So nothing Node or anything else reads from an environment reaches it: no
//     NODE_OPTIONS, no proxy, no extra certificate authorities, no TLS key log, no setting of the model client's.
//     (On macOS the system itself may give a process started with an empty environment one variable,
//     __CF_USER_TEXT_ENCODING, the text encoding of its own libraries: that one is allowed, there alone, with a value
//     of its own form: see MACOS_OWN);
//     (Not on Windows, where Node's process library copies PATH, SYSTEMROOT and others of the engine's own into
//     any environment it starts a process with: there it finds itself not started so, and sends nothing; a paid
//     run is not opened on Windows at all: see NOT_ON_WINDOWS);
//   - its working directory: a new, empty one of its own, removed afterwards;
//   - what it is handed: the key, the body and the fingerprint the body is held to, on its input; never in its
//     arguments or environment.
// It looks, itself, at whether it was started so (`startedAsSender`), and holds the request to the approved
// fingerprint (rules.mjs) before it does anything else. Only then does it open a connection: to api.anthropic.com,
// port 443, over TLS 1.2 or later, verified against the certificate authorities Node carries with it and against
// the host's name, without a proxy. Once it is connected, it says it is sending; once that is written out, it
// writes the exact bytes it held to the fingerprint (the key in its one place) and passes back, unread, what the
// API answers. It writes nothing anywhere else: no log, no file, no error text.
//
// What it says, on its output: first one line, {"sending":true} or {"refused":<fixed words>}; after "sending", the
// API's answer as it arrives. It writes no byte of the request before that line has been written out, so a process
// that ends without it sent nothing, and nothing of it can have been billed: one that could not connect says so
// (REFUSED.notConnected). Its exit code: 0 once it has refused, or once the connection ended as it should; 2 if the
// connection was lost; 3 at the end of its lifetime.
import { readdirSync } from "node:fs";
import tls from "node:tls";
import { BODY_LIMIT_BYTES, checkRequest, MODEL_API_HOST } from "./rules.mjs";

export const SENDER_LIMITS = Object.freeze({
  /** The most the sending process reads of its input: a body at its limit, written as JSON, and the rest. */
  inputBytes: 2 * BODY_LIMIT_BYTES + 64_000,
  /** How long it waits for the connection to be opened and verified. */
  connectMs: 30_000,
  /** The longest it lives, whatever it is doing: longer than any ask may take. */
  lifetimeMs: 15 * 60_000,
});

/** Why the sending process sent nothing, besides what rules.mjs says of the request, in fixed words. */
export const REFUSED = Object.freeze({
  started: "the request was not sent: the sending process was not started as the engine starts it (with nothing but its own script, no environment and an empty working directory of its own)",
  input: "the request was not sent: what the sending process was handed is not one request as the engine hands it over",
  notConnected: "the request was not sent: the sending process could not open a verified connection to the model API (it uses no proxy, and trusts only the certificate authorities Node carries with it)",
});

/** The environment the sending process is started with: nothing. */
export function senderEnvironment() {
  return {};
}

/**
 * The one variable macOS may itself give a process started with an empty environment: the text encoding its own
 * libraries use, three hexadecimal numbers (`0x1F5:0x0:0x0`). Nothing the request is sent with reads it.
 */
export const MACOS_OWN = Object.freeze({ name: "__CF_USER_TEXT_ENCODING", value: /^0x[0-9A-Fa-f]{1,8}:0x[0-9A-Fa-f]{1,8}:0x[0-9A-Fa-f]{1,8}$/ });

/** Whether an environment is empty, but for what the platform itself puts in one (MACOS_OWN, on macOS alone). */
function emptyEnvironment(env, platform) {
  const names = Object.keys(env);
  if (names.length === 0) return true;
  return platform === "darwin" && names.length === 1 && names[0] === MACOS_OWN.name && MACOS_OWN.value.test(String(env[MACOS_OWN.name]));
}

/**
 * Whether this process was started as the engine starts the sending process: with no option of Node's, its script
 * as its one argument, nothing in its environment (see MACOS_OWN), no channel to another process, and an empty
 * working directory. `proc` is the process (or, in the tests, a stand-in with the same fields).
 */
export function startedAsSender(proc) {
  try {
    return proc.execArgv.length === 0 && proc.argv.length === 2 && emptyEnvironment(proc.env, proc.platform) && proc.channel === undefined && readdirSync(proc.cwd()).length === 0;
  } catch {
    return false;
  }
}

/**
 * The one connection the sending process opens: to the model API's host, on port 443, over TLS 1.2 or later,
 * verified against the certificate authorities Node carries (`tls.rootCertificates`) and the host's name; offering
 * HTTP/1.1 alone. Resolves once it is verified; rejects otherwise.
 */
export function connectToApi() {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: MODEL_API_HOST, port: 443, servername: MODEL_API_HOST, ca: tls.rootCertificates, rejectUnauthorized: true, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"] });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("not connected in time"));
    }, SENDER_LIMITS.connectMs);
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      if (socket.authorized !== true) {
        socket.destroy();
        reject(new Error("not verified"));
      } else resolve(socket);
    });
  });
}

/** All of an input, as UTF-8, or undefined if it is longer than `limit` bytes or fails. */
function readInput(input, limit) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    input.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    input.once("end", () => resolve(size > limit ? undefined : Buffer.concat(chunks).toString("utf8")));
    input.once("error", () => resolve(undefined));
  });
}

/**
 * What the sending process does, from its input to its output (see the top of this file). `startedRight` is what
 * `startedAsSender` said of the process; `connect` is `connectToApi` but in the tests, which connect it to a
 * stand-in. Resolves with the exit code.
 */
export async function serve({ input, output, startedRight, connect = connectToApi }) {
  const say = (line) => new Promise((resolve) => output.write(`${JSON.stringify(line)}\n`, () => resolve()));
  const raw = await readInput(input, SENDER_LIMITS.inputBytes);
  if (startedRight !== true) {
    await say({ refused: REFUSED.started });
    return 0;
  }
  let request;
  try {
    request = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    request = undefined;
  }
  if (typeof request !== "object" || request === null || Array.isArray(request) || Object.keys(request).sort().join(",") !== "body,heldTo,key") {
    await say({ refused: REFUSED.input });
    return 0;
  }
  const checked = checkRequest(request.key, request.body, request.heldTo);
  if ("notSent" in checked) {
    await say({ refused: checked.notSent });
    return 0;
  }
  let socket;
  try {
    socket = await connect();
  } catch {
    // Connected to nothing, or to something that was not verified: no byte of the request was written.
    await say({ refused: REFUSED.notConnected });
    return 0;
  }
  // Said, and written out, before any byte of the request is: a process that ends without this line sent nothing.
  await say({ sending: true });
  return new Promise((resolve) => {
    let lost = false;
    socket.on("error", () => (lost = true));
    socket.on("data", (chunk) => {
      if (!output.write(chunk)) {
        socket.pause();
        output.once("drain", () => socket.resume());
      }
    });
    socket.once("close", () => resolve(lost ? 2 : 0));
    // The bytes held to the fingerprint, as they are; the API closes the connection once it has answered.
    socket.write(checked.text, "utf8");
  });
}
