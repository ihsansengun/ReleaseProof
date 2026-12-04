// THE ONE WAY A PAID REQUEST LEAVES THE ENGINE: handed to a sending process of its own (sender.mjs), started anew
// for each attempt with the Node this engine runs under, fixed arguments, an empty environment and an empty
// working directory of its own. Nothing of the engine's own process (its options, its environment, its proxies, its certificate
// authorities, its network's settings, what the model client was told) reaches the request: the sending process
// is given the key, the body and the approved fingerprint, holds the body to that fingerprint, and writes the
// request itself, byte for byte as rules.mjs builds it (the bytes the fingerprint is of). The answer comes back
// through it, and is read here as HTTP/1.1, into what the model client reads (a Response).
//
// What it does not protect against (docs/design/DRAFTED-CHECKS.md): a machine, a Node, or engine files on disk that
// were tampered with; and the engine's own process, which holds the key and builds the request, if it is itself
// compromised (code it was told to load first among it).
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { NOT_SENT as REQUEST_NOT_SENT, type HeldTo } from "./rules.mjs";
import { REFUSED, senderEnvironment } from "./sender.mjs";

/** The sending process's own program. */
export const SENDER_SCRIPT = fileURLToPath(new URL("./child.mjs", import.meta.url));

/** What the sending process is handed: the key, the body and what the body is held to. Nothing else. */
export type PaidRequest = { key: string; body: string; heldTo: HeldTo };

/** Where a request that may be sent is handed: the sending process, or a stand-in in the tests. */
export type Transport = (request: PaidRequest, signal?: AbortSignal) => Promise<Response>;

/** A request the sending process did not send, and why, in fixed words: nothing of it left the machine. */
export class RefusedBeforeSending extends Error {}

/** Said of a sending process that ended, or could not be started, before it said it was sending: it wrote no byte of the request. */
export const ENDED_BEFORE_SENDING = "the request was not sent: the sending process could not be started, or ended before it said it was sending";

/** Every reason the sending process gives for not sending, in its fixed words: any other text is not passed on. */
const REFUSALS: readonly string[] = [...Object.values(REFUSED), ...Object.values(REQUEST_NOT_SENT)];

export const RESPONSE_LIMITS = Object.freeze({
  /** The longest head of an answer read: its status line and its headers. */
  headBytes: 64_000,
  /** The most of an answer read in all. */
  totalBytes: 16_000_000,
});

/** What a request whose answer did not come whole fails with: an error of the connection, as the network's own fetch gives one. */
const lostConnection = (signal: AbortSignal | undefined) => (signal?.aborted ? (signal.reason ?? new DOMException("This operation was aborted", "AbortError")) : new TypeError("the connection to the model API was lost before its answer was whole"));

/**
 * Sends a request through a sending process of its own, started as sender.mjs says, and gives back the API's answer.
 * Rejects with RefusedBeforeSending if nothing was sent. At `signal`, and once the answer has been read, the process
 * is ended. Its working directory is removed once it has ended.
 */
export const isolatedTransport: Transport = (request, signal) => {
  if (signal?.aborted) return Promise.reject(lostConnection(signal));
  // A process that cannot be started (no temporary directory to be had, no process or file to be had) sends nothing.
  let directory: string | undefined;
  let child: ChildProcessByStdio<Writable, Readable, null>;
  try {
    directory = mkdtempSync(path.join(tmpdir(), "releaseproof-sending-"));
    child = spawn(process.execPath, [SENDER_SCRIPT], { cwd: directory, env: senderEnvironment(), stdio: ["pipe", "pipe", "ignore"], shell: false, windowsHide: true });
  } catch {
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    return Promise.reject(new RefusedBeforeSending(ENDED_BEFORE_SENDING));
  }
  const made = directory;
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const finished = new Promise<number | null>((resolve) => {
    let ended = false;
    const end = (code: number | null) => {
      if (ended) return;
      ended = true;
      signal?.removeEventListener("abort", stop);
      rmSync(made, { recursive: true, force: true });
      resolve(code);
    };
    child.once("error", () => end(null));
    child.once("close", (code) => end(code));
  });
  signal?.addEventListener("abort", stop, { once: true });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(request));
  return responseFrom(child.stdout, finished, signal, stop);
};

/**
 * The answer a sending process passes back, read from its output: first its one line (sending, or refused, and
 * why), then an HTTP/1.1 answer as the API wrote it. `finished` is the process's exit code once it has ended;
 * `stop` ends it. Rejects with RefusedBeforeSending where the process refused in its own words or ended before it
 * wrote a whole line (it writes no byte of the request before its line), and with an error of the connection
 * where its line is anything else (what may have been sent is not known then) or the answer's head did not come
 * whole. A body that does not come whole errors the stream the model client reads.
 */
export async function responseFrom(output: Readable, finished: Promise<number | null>, signal: AbortSignal | undefined, stop: () => void): Promise<Response> {
  const source = output[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let buffered: Buffer = Buffer.alloc(0);
  let total = 0;
  let ended = false;
  const more = async (): Promise<boolean> => {
    if (ended) return false;
    const next = await source.next();
    if (next.done) {
      ended = true;
      return false;
    }
    total += next.value.length;
    if (total > RESPONSE_LIMITS.totalBytes) throw lostConnection(signal);
    buffered = buffered.length === 0 ? next.value : Buffer.concat([buffered, next.value]);
    return true;
  };
  /** What comes before `mark`, taken off with the mark; undefined if the output ends first. */
  const until = async (mark: string, limit: number): Promise<Buffer | undefined> => {
    for (let from = 0; ; ) {
      const at = buffered.indexOf(mark, from);
      if (at >= 0) {
        const taken = buffered.subarray(0, at);
        buffered = buffered.subarray(at + mark.length);
        return taken;
      }
      if (buffered.length > limit) throw lostConnection(signal);
      from = Math.max(0, buffered.length - mark.length + 1);
      if (!(await more())) return undefined;
    }
  };
  async function* sized(count: number): AsyncGenerator<Uint8Array> {
    for (let left = count; left > 0; ) {
      if (buffered.length === 0 && !(await more())) throw lostConnection(signal);
      const piece = buffered.subarray(0, Math.min(left, buffered.length));
      buffered = buffered.subarray(piece.length);
      left -= piece.length;
      yield piece;
    }
  }
  async function* chunked(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const line = await until("\r\n", 1_024);
      const size = line === undefined ? undefined : /^([0-9A-Fa-f]{1,8})(?:[ \t]*;[^\r\n]*)?$/.exec(line.toString("latin1"));
      if (!size) throw lostConnection(signal);
      const count = Number.parseInt(size[1]!, 16);
      if (count === 0) {
        // The trailer, if any, up to its empty line.
        for (let lines = 0; ; lines++) {
          const trailer = await until("\r\n", 8_192);
          if (trailer === undefined || lines > 64) throw lostConnection(signal);
          if (trailer.length === 0) return;
        }
      }
      yield* sized(count);
      const end = await until("\r\n", 2);
      if (end === undefined || end.length !== 0) throw lostConnection(signal);
    }
  }
  async function* toTheEnd(): AsyncGenerator<Uint8Array> {
    do {
      if (buffered.length > 0) {
        const piece = buffered;
        buffered = Buffer.alloc(0);
        yield piece;
      }
    } while (await more());
    // Without a length or chunks, the answer is whole only if the connection ended as it should.
    if ((await finished) !== 0) throw lostConnection(signal);
  }
  /** A body as the model client reads it, which ends the sending process once it is read, given up or broken. */
  const reading = (body: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await body.next();
          if (next.done) {
            stop();
            controller.close();
          } else controller.enqueue(new Uint8Array(next.value));
        } catch (error) {
          stop();
          controller.error(error);
        }
      },
      async cancel() {
        stop();
        await body.return(undefined).catch(() => undefined);
      },
    });

  try {
    const said = await until("\n", 1_000);
    // Ended before its line was whole: it wrote no byte of the request.
    if (said === undefined) throw new RefusedBeforeSending(ENDED_BEFORE_SENDING);
    let line: unknown;
    try {
      line = JSON.parse(said.toString("utf8"));
    } catch {
      line = undefined;
    }
    const refused = typeof line === "object" && line !== null ? (line as { refused?: unknown }).refused : undefined;
    if (typeof refused === "string" && REFUSALS.includes(refused)) throw new RefusedBeforeSending(refused);
    // A line that is neither its refusal nor that it is sending is not one it writes: what was sent is not known.
    if (typeof line !== "object" || line === null || (line as { sending?: unknown }).sending !== true || Object.keys(line).length !== 1) throw lostConnection(signal);
    for (;;) {
      const head = await until("\r\n\r\n", RESPONSE_LIMITS.headBytes);
      if (head === undefined) throw lostConnection(signal);
      const [statusLine, ...fields] = head.toString("latin1").split("\r\n");
      const status = /^HTTP\/1\.[01] ([1-5][0-9]{2})(?: [^\r\n]*)?$/.exec(statusLine ?? "");
      if (!status) throw lostConnection(signal);
      const code = Number(status[1]);
      const headers = new Headers();
      for (const field of fields) {
        const parts = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\r\n]*?)[ \t]*$/.exec(field);
        if (!parts) throw lostConnection(signal);
        headers.append(parts[1]!, parts[2]!);
      }
      // An interim answer: the answer follows it.
      if (code < 200) {
        if (code === 101) throw lostConnection(signal);
        continue;
      }
      const encoding = headers.get("content-encoding");
      if (encoding !== null && encoding.toLowerCase() !== "identity") throw lostConnection(signal);
      const transfer = headers.get("transfer-encoding");
      const length = headers.get("content-length");
      let body: AsyncGenerator<Uint8Array>;
      if (transfer !== null) {
        if (transfer.toLowerCase() !== "chunked") throw lostConnection(signal);
        body = chunked();
      } else if (length !== null) {
        if (!/^[0-9]{1,10}$/.test(length)) throw lostConnection(signal);
        body = sized(Number(length));
      } else body = toTheEnd();
      if (code === 204 || code === 205 || code === 304) {
        stop();
        return new Response(null, { status: code, headers });
      }
      return new Response(reading(body), { status: code, headers });
    }
  } catch (error) {
    stop();
    throw error;
  }
}
