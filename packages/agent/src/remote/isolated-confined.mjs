// Runs as the FIRST process of a process namespace and a mount namespace made for one browser, started by
// `isolated-inside.mjs` through `unshare`, inside the network namespace that program has already made sure of.
// Plain JavaScript, run by node itself. Used only where an approved check is carried out: see isolated.ts.
//
// It gives the browser a view of the machine with next to nothing in it, and only then starts the browser:
//   - files: a new, empty root. Into it go, read-only, the system's programs and libraries, the fonts, and the
//     browser's own installation; an empty place to write that is gone with the browser; and nothing else. The
//     engine's files, the project, home directories and whatever holds a credential are not left out one by
//     one: they were never put in.
//   - processes: a list of processes of its own, in which this program is number one. Nothing outside it can
//     be seen, named or signalled from inside, and when this program ends the kernel ends everything in it.
//   - rights: the browser is started as an ordinary user that has no rights in here at all, which is also what
//     lets the browser's own sandbox be on. It is never told to go without it.
//   - what it is told: a short, fixed environment. Nothing of the engine's own.
// It then looks, itself, at whether that is so, and only then starts the browser. Whatever it cannot do or
// cannot show, it says by the number it ends with, and the browser is not started.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The number this ends with when the view could not be made or shown. `isolated-inside.mjs` knows it. */
const NOT_CONFINED = 80;
/** The user and group the browser runs as in here: one with no rights. */
const NOBODY = "65534";
const refuse = () => process.exit(NOT_CONFINED);

// `root` is an empty directory the engine made for this and removes afterwards: the place the new root is put together at.
const [root, browserPath, ...browserArguments] = process.argv.slice(2);
/** What must not be there once the view is made: this program's own file, which lies among the engine's. */
const mustBeGone = [process.argv[1]];

const run = (tool, tooled) => spawnSync(tool, tooled, { stdio: "ignore", timeout: 10_000, killSignal: "SIGKILL" }).status === 0;
const must = (tool, tooled) => {
  if (!run(tool, tooled)) refuse();
};

try {
  // Number one of a list of its own, or nothing here is what it is taken for.
  if (process.pid !== 1 || typeof browserPath !== "string" || !path.isAbsolute(browserPath) || typeof root !== "string" || !path.isAbsolute(root) || readdirSync(root).length !== 0) refuse();

  must("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", root]);
  const inRoot = (place) => path.join(root, place);
  /** Puts a directory of the machine at the same place in the new root, for reading only. */
  const readOnly = (place) => {
    mkdirSync(inRoot(place), { recursive: true });
    must("mount", ["--rbind", place, inRoot(place)]);
    must("mount", ["-o", "remount,bind,ro", inRoot(place)]);
  };
  readOnly("/usr");
  // Where the system keeps these as other names for places under /usr, so does the new root. Otherwise as they are.
  for (const place of ["bin", "sbin", "lib", "lib32", "lib64", "libx32"]) {
    if (!existsSync(`/${place}`)) continue;
    if (run("test", ["-L", `/${place}`])) must("cp", ["-P", `/${place}`, inRoot(place)]);
    else readOnly(`/${place}`);
  }
  mkdirSync(inRoot("/etc"));
  for (const place of ["/etc/fonts", "/etc/alternatives"]) if (existsSync(place)) readOnly(place);
  if (existsSync("/etc/ld.so.cache")) {
    writeFileSync(inRoot("/etc/ld.so.cache"), "");
    must("mount", ["--bind", "/etc/ld.so.cache", inRoot("/etc/ld.so.cache")]);
    must("mount", ["-o", "remount,bind,ro", inRoot("/etc/ld.so.cache")]);
  }
  // The browser's installation: the directory its program is in, and the one above, which is the installation's own.
  const installation = path.dirname(path.dirname(browserPath));
  if (installation === "/" || path.dirname(installation) === "/") refuse();
  if (!installation.startsWith("/usr/")) readOnly(installation);

  for (const place of ["/dev", "/dev/shm", "/proc", "/tmp", "/old"]) mkdirSync(inRoot(place));
  for (const device of ["null", "zero", "full", "random", "urandom"]) {
    writeFileSync(inRoot(`/dev/${device}`), "");
    must("mount", ["--bind", `/dev/${device}`, inRoot(`/dev/${device}`)]);
  }
  must("mount", ["-t", "tmpfs", "tmpfs", inRoot("/dev/shm")]);
  must("mount", ["-t", "tmpfs", "tmpfs", inRoot("/tmp")]);
  // The list of processes that goes with this program's own namespace, and no other.
  must("mount", ["-t", "proc", "proc", inRoot("/proc")]);

  // The new root becomes the root, and the old one is let go of for good.
  process.chdir(root);
  must("pivot_root", [".", "old"]);
  process.chdir("/");
  must("umount", ["-l", "/old"]);
  rmdirSync("/old");
  mkdirSync("/tmp/home");
  mkdirSync("/tmp/profile");
  must("mount", ["-o", "remount,bind,ro", "/"]);

  // Looked at, not taken for done. Nothing of the engine's is there; nothing can be written outside the one
  // place for it; and the only processes to be seen are this one and what it started.
  if (mustBeGone.some((file) => existsSync(file))) refuse();
  for (const place of ["/x", "/usr/x", path.join(installation, "x")]) {
    let written = true;
    try {
      writeFileSync(place, "");
    } catch {
      written = false;
    }
    if (written) refuse();
  }
  const listed = readdirSync("/proc").filter((entry) => /^\d+$/.test(entry));
  if (!listed.includes("1") || listed.some((entry) => entry !== "1" && entry !== String(process.pid))) refuse();
} catch {
  refuse();
}

// The browser keeps what it writes in the one place there is for it, whatever place it was told outside.
const told = browserArguments.filter((argument) => !argument.startsWith("--user-data-dir="));
// What a page registers for being left (`unload` among it) is registered, and so can be seen, judged and run as it
// was before Chromium began to refuse `unload` listeners by default (DeprecateUnload): a page's wish to act as it is
// left is never hidden from the engine by the browser. Chromium obeys only the last --disable-features, so the name
// is joined to that one (the browser library's own list), or given alone where there is none.
{
  const end = told.includes("--") ? told.indexOf("--") : told.length;
  const last = told.slice(0, end).findLastIndex((argument) => argument.startsWith("--disable-features="));
  if (last === -1) told.splice(end, 0, "--disable-features=DeprecateUnload");
  else told[last] = `${told[last]},DeprecateUnload`;
}
// A browser told to go without its own sandbox is not started here.
if (told.some((argument) => /^--?no-sandbox(=|$)/.test(argument))) refuse();
// As a user with no rights in here, told nothing of the engine's, with what it speaks to the engine through
// (descriptors 3 and 4) passed on as they are.
const browser = spawn("unshare", ["--user", `--map-user=${NOBODY}`, `--map-group=${NOBODY}`, "--", browserPath, ...told, "--user-data-dir=/tmp/profile"], {
  stdio: ["ignore", "inherit", "inherit", 3, 4],
  env: { PATH: "/usr/bin:/bin", HOME: "/tmp/home", TMPDIR: "/tmp", LANG: "C.UTF-8" },
});
browser.on("error", () => process.exit(NOT_CONFINED));
browser.on("exit", (code, signal) => process.exit(signal ? 72 : (code ?? 0)));
// This program is number one in here: when it ends, the kernel ends everything else in here with it.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => process.exit(72));
