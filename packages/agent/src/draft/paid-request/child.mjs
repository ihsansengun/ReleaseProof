// The sending process's own program: what transport.ts starts, with nothing else, for each attempt of a paid ask.
// See sender.mjs for what it does and how it is started. It looks at how it was started before it reads anything.
import { SENDER_LIMITS, serve, startedAsSender } from "./sender.mjs";

// SIGUSR1 would open Node's debugger to anyone on this machine; with a handler of its own it does nothing.
process.on("SIGUSR1", () => {});
setTimeout(() => process.exit(3), SENDER_LIMITS.lifetimeMs).unref();
// The engine no longer reading what it says is the engine gone: nothing more is done.
process.stdout.on("error", () => process.exit(2));
const startedRight = startedAsSender(process);
serve({ input: process.stdin, output: process.stdout, startedRight }).then(
  (code) => (process.exitCode = code),
  () => (process.exitCode = 2),
);
