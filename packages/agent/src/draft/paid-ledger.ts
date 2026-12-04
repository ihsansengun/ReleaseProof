// THE LEDGER of paid drafting: every paid run this machine's account has made, under every approval file, in ONE
// file at a fixed place (`.releaseproof/paid-drafting-ledger.json` in the account's home directory, as the
// system's account database names it: setting HOME does not move it), so that copying an approval file, or writing
// a second one, starts nothing from nothing: the owner's standing limits (at most two runs and $2 in all,
// docs/MISSION.md) hold across all of them, and each approval's own limits hold for the runs under it.
//
// Before a run, the ledger must leave room, under both, for one more run and for the whole of its per-run limit;
// the run is then written in as having spent all of that limit, BEFORE the model is asked, so a run that is cut
// off is still counted in full. After it, what it spent (every failed attempt charged at its worst case) is
// written in its place; a run in which the model was never asked is taken out; a run whose ask was still going
// when it ended stays at its whole limit. Every read-check-write is done under a lock file of its own.
//
// What this does not do: stop a process running as the same account from deleting or rewriting the ledger. It is
// a record that holds against mistakes and against a run made twice, not against someone set on forging it
// (removing the whole `.releaseproof` directory starts it again). A ledger that is gone while the marker written
// beside it when it was made is there, or that cannot be read, refuses every run. The ceilings are per account on
// one machine, not per API key.
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { PAID_DRAFTING_CEILINGS, Sha256, type PaidApproval, type PaidRun } from "./paid-approval.ts";

/** The one ledger of this account, at a fixed place. */
export const defaultLedgerFile = () => path.join(os.userInfo().homedir, ".releaseproof", "paid-drafting-ledger.json");

const Run = z.strictObject({
  id: z.string().uuid(),
  /** The SHA-256 of the approval file's bytes the run was made under. */
  approvalSha256: Sha256,
  model: z.string(),
  target: z.string(),
  criteriaSha256: Sha256,
  inventorySha256: Sha256,
  startedAt: z.string(),
  usd: z.number().finite().min(0),
  finished: z.boolean(),
});
const LedgerFile = z.strictObject({ kind: z.literal("releaseproof-paid-drafting-ledger"), version: z.literal(2), runs: z.array(Run) });
type Ledger = z.infer<typeof LedgerFile>;

export type Spent = { spentUsd: number; runs: number };
export type LedgerState = { all: Spent; approval: Spent };

function read(file: string): Ledger | { problem: string } {
  if (!existsSync(file)) {
    // A ledger whose marker is there was made, and has been taken away: it is never started again from nothing.
    if (existsSync(path.dirname(file)) && existsSync(`${file}.made`)) return { problem: "the ledger of paid drafting is not there, though one was made: no run is started until it is put back" };
    return { kind: "releaseproof-paid-drafting-ledger", version: 2, runs: [] };
  }
  try {
    return LedgerFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { problem: "the ledger of paid drafting cannot be read, so no run is started" };
  }
}

function write(file: string, ledger: Ledger): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  if (!existsSync(`${file}.made`)) writeFileSync(`${file}.made`, "A ledger of paid drafting was made here. Without it, no paid run is started.\n", { mode: 0o600 });
}

/** Runs `work` holding the ledger's lock: one read-check-write at a time, across processes. */
function locked<T>(file: string, work: () => T): T | { problem: string } {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  let fd: number | undefined;
  for (let tries = 0; fd === undefined; tries++) {
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "EEXIST") return { problem: `the ledger of paid drafting cannot be locked (${lock}): it is not a place this account can write to` };
      if (tries >= 50) return { problem: `the ledger of paid drafting is locked (${lock}): another run is writing to it, or one stopped while it did; remove the lock file only when no run is going` };
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return work();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

const sum = (runs: Ledger["runs"]): Spent => ({ spentUsd: runs.reduce((total, one) => total + one.usd, 0), runs: runs.length });

/** What the ledger says has been spent, and how many runs were started: in all, and under one approval file. */
export function ledgerOf(approvalSha256: string, file = defaultLedgerFile()): LedgerState | { problem: string } {
  const ledger = read(file);
  if ("problem" in ledger) return ledger;
  return { all: sum(ledger.runs), approval: sum(ledger.runs.filter((one) => one.approvalSha256 === approvalSha256)) };
}

/** How a run ended, for the ledger. */
export type RunEnd = { spentUsd: number; asked: boolean; stillAsking: boolean };

/**
 * Starts a run under an approval, or says why not: the ledger must leave room for one more run and for the whole
 * of the per-run limit, both under the approval's own limits and under the standing ceilings. The run is written
 * in as having spent all of that limit before anything is asked; `finish` writes how it ended.
 */
export function startPaidRun(approvalSha256: string, approval: PaidApproval, run: PaidRun, file = defaultLedgerFile()): { finish(end: RunEnd): void } | { problem: string } {
  const id = randomUUID();
  const started = locked(file, () => {
    const ledger = read(file);
    if ("problem" in ledger) return ledger;
    const all = sum(ledger.runs);
    const mine = sum(ledger.runs.filter((one) => one.approvalSha256 === approvalSha256));
    const per = approval.maxUsdPerRun;
    if (all.runs >= PAID_DRAFTING_CEILINGS.maxRuns) return { problem: `the owner's standing limit of ${PAID_DRAFTING_CEILINGS.maxRuns} paid runs in all has been reached` };
    if (all.spentUsd + per > PAID_DRAFTING_CEILINGS.maxUsdTotal + 1e-9) return { problem: `$${all.spentUsd.toFixed(4)} has been spent in all, of the owner's standing $${PAID_DRAFTING_CEILINGS.maxUsdTotal}, and one more run may spend up to $${per}` };
    if (mine.runs >= approval.maxRuns) return { problem: `the approved ${approval.maxRuns} run${approval.maxRuns === 1 ? " has" : "s have"} been made` };
    if (mine.spentUsd + per > approval.maxUsdTotal + 1e-9) return { problem: `$${mine.spentUsd.toFixed(4)} has been spent of the approved $${approval.maxUsdTotal}, and one more run may spend up to $${per}` };
    // The run is known in the ledger by these; the rest of what the approval binds is known by the approval's hash.
    const { model, target, criteriaSha256, inventorySha256 } = run;
    write(file, { ...ledger, runs: [...ledger.runs, { id, approvalSha256, model, target, criteriaSha256, inventorySha256, startedAt: new Date().toISOString(), usd: per, finished: false }] });
    return { ok: true as const };
  });
  if ("problem" in started) return started;
  return {
    finish(end: RunEnd) {
      // A run whose ask is still going, or whose cost is not a number, stays at its whole limit, unfinished.
      if (end.stillAsking || !Number.isFinite(end.spentUsd)) return;
      let done: { ok: true } | { problem: string };
      try {
        done = locked(file, () => {
        const ledger = read(file);
        if ("problem" in ledger) return ledger;
        const index = ledger.runs.findIndex((one) => one.id === id);
        if (index < 0) return { problem: "this run is no longer in the ledger" };
        // A run in which the model was never asked spent nothing and is not counted.
        if (!end.asked) ledger.runs.splice(index, 1);
        else ledger.runs[index] = { ...ledger.runs[index]!, usd: Math.max(end.spentUsd, 0), finished: true };
        write(file, ledger);
        return { ok: true as const };
        });
      } catch {
        done = { problem: "the ledger could not be written" };
      }
      // What cannot be written leaves the run at its whole limit, which is the most it could have spent.
      void done;
    },
  };
}
