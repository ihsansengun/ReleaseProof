/**
 * A browser that can reach nothing but the network checkpoint. Design:
 * docs/design/NETWORK-CHECKPOINT.md, "The browser's side".
 *
 * USED ONLY WHERE AN APPROVED CHECK IS CARRIED OUT. One part of the engine
 * uses it: the one that carries a check out behind it, which a remote run
 * calls for the signed sets of approved checks it is given, and no other run
 * calls at all. No verdict depends on it: what such a check comes to is
 * reported untrusted, beside the run's verdict. A test would notice any other
 * use; it is a tripwire, not a lock. (That same part also opens pages in it
 * to be looked at for the page inventory, with no check carried out: no run
 * calls that.)
 *
 * A browser can send what goes through no proxy (measured: WebRTC sends
 * packets straight to an address a page chooses, whatever the browser is told
 * about proxies). So the browser is not asked to stay in: it is started in a
 * network namespace of its own, which the operating system makes with one
 * interface, the loopback, and nothing else. On that loopback one door
 * listens and hands every connection to the checkpoint's socket outside.
 * There is no other way out to find.
 *
 * **If that cannot be done, no browser is started** (owner's rule, 23
 * November 2026). The engine does not take the namespace on trust either.
 * What was made is written down from inside it before the browser starts,
 * and read here; and then the browser is asked for its processes and the
 * kernel is asked, from outside, which namespace each one is in. Unless
 * every one of them is in a namespace other than the engine's, with the
 * loopback and nothing else, the browser is ended and the answer is a
 * refusal.
 *
 * The network is not all (owner's rule, 28 November 2026). Inside that
 * namespace the browser is started in a list of processes of its own and a
 * view of the files of its own, as a user without rights, with its own
 * sandbox on: `isolated-confined.mjs` says what is in that view. That is not
 * taken on trust either. The kernel is asked, from outside, about every
 * process of the browser: that it is in none of the engine's namespaces,
 * that the engine's own files are not there for it, and that the browser
 * was not told to go without its sandbox.
 *
 * What this does not do: underneath, the browser is still the same user of
 * the machine as the engine; what keeps it from the engine's files and
 * processes is that it can neither see nor name them. It does not limit the
 * processor time or the memory the browser uses. See the design note.
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, readdir, readlink, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";

/** Why no isolated browser was started. A fixed list. */
export const ISOLATION_REFUSALS = [
  /** Network namespaces are a Linux matter. */
  "not-linux",
  /** The operating system would not make a namespace, with the rights this process has. */
  "namespace-refused",
  /** Inside the namespace the loopback could not be raised: neither tool for it is there. */
  "loopback-not-raised",
  /** Inside the namespace there was an interface besides the loopback, or they could not be listed. */
  "other-interfaces",
  /** The door to the checkpoint could not be opened inside the namespace. */
  "door-not-opened",
  /** The browser did not start, or nothing was written down about its namespace. */
  "browser-not-started",
  /** What was written down does not show a namespace other than the engine's own with only a loopback. */
  "not-isolated",
  /** A list of processes and a view of the files of its own could not be made for the browser, or could not be shown to be so. */
  "not-confined",
] as const;
export type IsolationRefusal = (typeof ISOLATION_REFUSALS)[number];

export class IsolationRefused extends Error {
  constructor(readonly reason: IsolationRefusal) {
    super(`no isolated browser: ${reason}`);
  }
}

export type IsolatedBrowserOptions = {
  /** The path of the socket the checkpoint listens on, when it is opened to listen on a path. */
  checkpointSocket: string;
  /** The checkpoint's `keyPin`: the one key the browser accepts in place of a verified certificate. */
  keyPin: string;
  /** A shorter time for the browser to start and to answer in, for tests that wait for it. Never longer. */
  shorter?: { startMs?: number };
};

export type IsolatedBrowser = {
  readonly browser: Browser;
  /** The namespace every process of the browser was found in, as the kernel names it. Never the engine's own. */
  readonly namespace: string;
  /**
   * Ends the browser and everything in its namespace, and removes what was written for it. Once: a second call
   * does nothing. End the browser through this and not through the browser itself.
   */
  close(): Promise<void>;
};

/** The port of the door on the namespace's own loopback. Nothing outside the namespace can see it. */
const DOOR_PORT = 3128;
/** How long a browser may take to start. One that takes longer is one that did not start. */
const START_MS = 30_000;
/** How long a browser is given to end when asked, before everything in its namespace is ended for it. */
const END_MS = 5_000;
/** The longest path a socket on the file system can have here, in bytes. */
const SOCKET_PATH_BYTES = 107;
const INSIDE = fileURLToPath(new URL("./isolated-inside.mjs", import.meta.url));
/**
 * Names this browser asks for by itself, for no page: its maker's services for signing in, for updating its
 * parts, for the time, for messages, and (where a page has a form that is typed into) for what kind of
 * fields a form has. Measured, with the browser as it is shipped; a test holds the list
 * against what the browser asks for. Behind the checkpoint every one of them is refused like anything else
 * that is not the target. The list is only for telling them, when they are counted, from a request nobody
 * can account for.
 */
export const BROWSER_OWN_NAMES = Object.freeze(["accounts.google.com", "android.clients.google.com", "clients2.google.com", "content-autofill.googleapis.com", "update.googleapis.com", "www.google.com"] as const);
/** How often the browser's processes are looked at before the answer is that they could not be shown confined. */
const LOOKS = 3;

/**
 * How a namespace is made here: as a user namespace's own administrator, which has no rights over the machine's
 * own network and cannot step back into it. There is no other way: where the machine does not allow this one,
 * the answer is undefined and no browser is started. (As the machine's own administrator a namespace can be
 * made too, and a process in it can step back out; that way is not taken.)
 */
export function namespaceCommand(): string[] | undefined {
  if (process.platform !== "linux") return undefined;
  const command = ["unshare", "--user", "--map-root-user", "--net"];
  return spawnSync(command[0]!, [...command.slice(1), "true"], { stdio: "ignore", timeout: 10_000 }).status === 0 ? command : undefined;
}

/**
 * A hold on a namespace itself. The kernel's name for a namespace is given to another as soon as the first is
 * gone, within a fraction of a second: a name alone says nothing a moment later. While this hold is open the
 * namespace is not gone, so nothing else can come to bear its name.
 */
type Hold = { handle: FileHandle; device: number; inode: number };

/** Takes hold of the namespace a process is in, if it is the one named and is not the engine's own. */
async function holdOn(namespace: unknown, pid: unknown, own: string): Promise<Hold | undefined> {
  const named = typeof namespace === "string" ? /^net:\[(\d+)\]$/.exec(namespace) : null;
  if (named === null || namespace === own || typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1) return undefined;
  const handle = await open(`/proc/${pid}/ns/net`, "r").catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const found = await handle.stat();
    const mine = await stat("/proc/self/ns/net");
    // What was opened is the namespace that was named, and not the engine's.
    if (String(found.ino) === named[1] && !(found.ino === mine.ino && found.dev === mine.dev)) return { handle, device: found.dev, inode: found.ino };
  } catch {}
  await handle.close().catch(() => {});
  return undefined;
}

/** Ends, at once, every process that is in the namespace held. */
async function endEverythingIn(held: Hold): Promise<void> {
  for (const entry of await readdir("/proc").catch(() => [] as string[])) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    const where = await stat(`/proc/${entry}/ns/net`).catch(() => undefined);
    if (where === undefined || where.ino !== held.inode || where.dev !== held.device) continue;
    try {
      process.kill(Number(entry), "SIGKILL");
    } catch {}
  }
}

/** Asks a browser to end, waits a set time, ends whatever is still in its namespace, and lets go of the namespace. */
async function end(browser: Browser | undefined, held: Hold | undefined): Promise<void> {
  if (browser !== undefined) await Promise.race([browser.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, END_MS).unref())]);
  if (held === undefined) return;
  try {
    await endEverythingIn(held);
  } finally {
    await held.handle.close().catch(() => {});
  }
}

/** Whether two answers of the kernel name the same thing. */
const same = (one: { dev: number; ino: number }, other: { dev: number; ino: number }) => one.dev === other.dev && one.ino === other.ino;

/**
 * Whether every process of the browser is where it was put, as the kernel says from outside. Undefined if so;
 * otherwise what could not be shown.
 *
 * The browser gives its processes by the numbers they have in its own list. The kernel says, for each process
 * the engine can see, which numbers it has in the lists it is in, the outermost first: so each number the
 * browser gave is looked up among what descends from the program that was started inside the namespace. Then,
 * for every process found there, whether the browser named it or not:
 *   - its network has the loopback and nothing else, and is not the engine's (the browser's own sandbox gives
 *     some of its processes a network of their own with nothing in it, which is no way out either);
 *   - its list of processes and its view of the files are not the engine's;
 *   - the engine's own program is not among the files it has.
 * And the browser itself is in the very namespace that is held, and was not told to go without its sandbox.
 */
async function confinedAs(named: { type: string; id: number }[], inside: number, held: Hold): Promise<IsolationRefusal | undefined> {
  const mine = { net: await stat("/proc/self/ns/net"), pid: await stat("/proc/self/ns/pid"), mnt: await stat("/proc/self/ns/mnt") };
  // Every process the engine can see: its number here, who started it, and its numbers in the lists it is in.
  const all = new Map<number, { parent: number; numbers: number[] }>();
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const status = await readFile(`/proc/${entry}/status`, "utf8").catch(() => "");
    const parent = /^PPid:\s+(\d+)$/m.exec(status);
    const numbers = /^NSpid:\s+([\d\s]+)$/m.exec(status);
    if (parent && numbers) all.set(Number(entry), { parent: Number(parent[1]), numbers: numbers[1]!.trim().split(/\s+/).map(Number) });
  }
  const descends = (pid: number): boolean => {
    for (let at = all.get(pid)?.parent, steps = 0; at !== undefined && at > 1 && steps < 64; at = all.get(at)?.parent, steps++) if (at === inside) return true;
    return false;
  };
  // In a list of processes of its own: the kernel gives such a process more than one number.
  const confined = [...all].filter(([pid, one]) => one.numbers.length > 1 && descends(pid)).map(([pid, one]) => ({ pid, inner: one.numbers[1]! }));

  let browsers = 0;
  for (const one of named) {
    const found = confined.filter((process) => process.inner === one.id);
    if (found.length !== 1) return "not-isolated";
    if (one.type !== "browser") continue;
    browsers++;
    try {
      if (!same(await stat(`/proc/${found[0]!.pid}/ns/net`), { dev: held.device, ino: held.inode })) return "not-isolated";
      if ((await readFile(`/proc/${found[0]!.pid}/cmdline`, "utf8")).split("\0").some((argument) => /^--?no-sandbox(=|$)/.test(argument))) return "not-confined";
    } catch {
      return "not-isolated";
    }
  }
  if (browsers !== 1) return "not-isolated";

  for (const { pid } of confined) {
    try {
      const interfaces = (await readFile(`/proc/${pid}/net/dev`, "utf8")).split("\n").slice(2).map((line) => line.split(":")[0]!.trim()).filter((name) => name !== "");
      if (interfaces.length !== 1 || interfaces[0] !== "lo" || same(await stat(`/proc/${pid}/ns/net`), mine.net)) return "not-isolated";
      if (same(await stat(`/proc/${pid}/ns/pid`), mine.pid) || same(await stat(`/proc/${pid}/ns/mnt`), mine.mnt)) return "not-confined";
      // The engine's own program, looked for among the files this process has. Not there, and said so plainly:
      // there is no such file, or (what the browser's own sandbox does to its processes) the place this
      // process's files begin at is itself gone, and it has no files at all.
      const there = await stat(`/proc/${pid}/root${INSIDE}`).then(() => "there", (error: NodeJS.ErrnoException) => (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ESRCH" ? "not-there" : "not-shown"));
      if (there !== "not-there") return "not-confined";
    } catch {
      // A process that has ended since it was listed shows nothing; the look is not to be relied on.
      return "not-isolated";
    }
  }
  return undefined;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const namespaceOf = (pid: number | "self") => readlink(`/proc/${pid}/ns/net`).catch(() => undefined);

/**
 * Starts a browser in a network namespace of its own, whose only way out is
 * the checkpoint. Throws `IsolationRefused`, and nothing else, having started
 * nothing or ended what it started, if that cannot be done and shown.
 */
export async function launchIsolatedBrowser(options: IsolatedBrowserOptions): Promise<IsolatedBrowser> {
  if (process.platform !== "linux") throw new IsolationRefused("not-linux");
  // What it was handed is looked at first: the same answer on every machine, whatever that machine allows.
  // Each thing is read once, and a thing that cannot even be read is a refusal like any other.
  let keyPin: unknown, socket: unknown, startMs: unknown;
  try {
    if (typeof options !== "object" || options === null) throw new IsolationRefused("browser-not-started");
    keyPin = options.keyPin;
    socket = options.checkpointSocket;
    startMs = options.shorter?.startMs;
  } catch {
    throw new IsolationRefused("browser-not-started");
  }
  if (typeof keyPin !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(keyPin)) throw new IsolationRefused("browser-not-started");
  const startIn = typeof startMs === "number" && startMs > 0 ? Math.min(startMs, START_MS) : START_MS;
  // The door leads to a socket on the file system, named in full, that is there.
  // And no longer than a socket's path can be: a longer one is cut short without a word, and would lead elsewhere.
  if (typeof socket !== "string" || !path.isAbsolute(socket) || socket.includes("\0") || Buffer.byteLength(socket) > SOCKET_PATH_BYTES || !(await stat(socket).then((found) => found.isSocket(), () => false))) throw new IsolationRefused("door-not-opened");
  const command = namespaceCommand();
  if (command === undefined) throw new IsolationRefused("namespace-refused");
  const own = await namespaceOf("self");
  if (own === undefined) throw new IsolationRefused("not-isolated");

  let directory: string | undefined;
  let browser: Browser | undefined;
  // A hold on the namespace that was written down, once it has been: what is in it is ended whatever else happens.
  let held: Hold | undefined;
  const undo = async () => {
    await end(browser, held);
    if (directory !== undefined) await rm(directory, { recursive: true, force: true }).catch(() => {});
  };
  try {
    directory = await mkdtemp(path.join(tmpdir(), "rp-isolated-"));
    const report = path.join(directory, "report.json");
    const starter = path.join(directory, "browser");
    // The empty place the browser's own root is put together at.
    const root = path.join(directory, "root");
    await mkdir(root);
    // What Playwright starts in place of the browser: the namespace, then the part that runs inside it, then the browser.
    await writeFile(starter, `#!/bin/sh\nexec ${[...command, "--", process.execPath, INSIDE, report, String(DOOR_PORT), socket, root, chromium.executablePath()].map(quoted).join(" ")} "$@"\n`, { mode: 0o700 });
    /** What was written down inside, if it is something written down. */
    const written = async (): Promise<Record<string, unknown> | undefined> => {
      try {
        const found: unknown = JSON.parse(await readFile(report, "utf8"));
        return typeof found === "object" && found !== null && !Array.isArray(found) ? (found as Record<string, unknown>) : undefined;
      } catch {
        return undefined;
      }
    };
    try {
      browser = await chromium.launch({
        executablePath: starter,
        timeout: startIn,
        // Never told to go without its own sandbox.
        chromiumSandbox: true,
        proxy: { server: `http://127.0.0.1:${DOOR_PORT}`, bypass: "<-loopback>" },
        // The browser resolves no name itself, and accepts the checkpoint's key and no other in place of verification.
        args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", `--ignore-certificate-errors-spki-list=${keyPin}`],
      });
    } catch {
      const left = await written();
      held = await holdOn(left?.namespace, left?.pid, own);
      const said = left?.refused;
      throw new IsolationRefused((ISOLATION_REFUSALS as readonly unknown[]).includes(said) ? (said as IsolationRefusal) : said === "interfaces-not-read" ? "other-interfaces" : "browser-not-started");
    }
    // What was written down inside, before the browser was started: a namespace other than the engine's, with
    // the loopback and nothing else.
    const found = await written();
    if (found === undefined) throw new IsolationRefused("browser-not-started");
    const { namespace, interfaces } = found;
    held = await holdOn(namespace, found.pid, own);
    if (typeof namespace !== "string" || !/^net:\[\d+\]$/.test(namespace) || namespace === own || !Array.isArray(interfaces) || interfaces.length !== 1 || interfaces[0] !== "lo") throw new IsolationRefused("not-isolated");
    // And not taken on that word alone. The browser is asked for its processes, and the kernel is asked, from
    // here, which namespace each of them is in: every one in the namespace that was written down.
    // A browser that does not answer in the time it had to start in has not shown where it is.
    // Without a hold on the namespace nothing in it could be ended for certain later, and nothing in it found.
    if (held === undefined) throw new IsolationRefused("not-isolated");
    const asked = browser;
    const holding0 = held;
    const shown = await Promise.race([
      (async () => {
        const session = await asked.newBrowserCDPSession();
        try {
          // A process that ends while it is looked at makes one look worthless, not the browser unconfined.
          let last: IsolationRefusal = "not-isolated";
          for (let look = 0; look < LOOKS; look++) {
            const { processInfo } = await session.send("SystemInfo.getProcessInfo");
            const said = await confinedAs(processInfo, found.pid as number, holding0);
            if (said === undefined) return undefined;
            last = said;
          }
          return last;
        } finally {
          await session.detach().catch(() => {});
        }
      })(),
      new Promise<IsolationRefusal>((resolve) => setTimeout(() => resolve("not-isolated"), startIn).unref()),
    ]);
    if (shown !== undefined) throw new IsolationRefused(shown);

    const [started, kept, holding] = [browser, directory, held];
    // Ended once. A second asking does nothing: by then the namespace is let go of, and its name may be another's.
    let ended: Promise<void> | undefined;
    return {
      browser: started,
      namespace,
      close: () =>
        (ended ??= (async () => {
          await end(started, holding);
          await rm(kept, { recursive: true, force: true }).catch(() => {});
        })()),
    };
  } catch (error) {
    await undo();
    throw error instanceof IsolationRefused ? error : new IsolationRefused(browser === undefined ? "browser-not-started" : "not-isolated");
  }
}
