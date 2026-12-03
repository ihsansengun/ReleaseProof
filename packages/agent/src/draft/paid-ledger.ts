// THE LEDGER of paid drafting: every run under an owner's approval file, in a file of its own next to it
// (`<approval>.ledger.json`).
//
// Before a run, the ledger must leave room for one more run and for the whole of its per-run limit; the run is then
// written into the ledger as having spent all of that limit, BEFORE the model is asked, so a run that is cut off is
// still counted in full. After it, what it spent (with every failed attempt charged at its worst case) is written
// in its place; a run in which the model was never asked is taken out. A ledger that cannot be read refuses every
// run: it is never started again from nothing.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { PAID_DRAFTING_CEILINGS, Sha256, type PaidApproval } from "./paid-approval.ts";

const LedgerFile = z.strictObject({
  kind: z.literal("releaseproof-paid-drafting-ledger"),
  /** The SHA-256 of the approval file's bytes this ledger holds runs to. */
  approvalSha256: Sha256,
  runs: z.array(z.strictObject({ startedAt: z.string(), usd: z.number().finite().min(0), finished: z.boolean() })),
});
type Ledger = z.infer<typeof LedgerFile>;

/** The ledger's file for an approval file. */
export const ledgerFileOf = (approvalFile: string) => `${approvalFile}.ledger.json`;

function writeLedger(file: string, ledger: Ledger): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/** What the ledger says has been spent and how many runs were started under an approval. */
export function ledgerOf(approvalFile: string, approvalSha256: string): { spentUsd: number; runs: number } | { problem: string } {
  const file = ledgerFileOf(approvalFile);
  if (!existsSync(file)) return { spentUsd: 0, runs: 0 };
  let ledger: Ledger;
  try {
    ledger = LedgerFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { problem: "the ledger of this approval cannot be read, so no run is started under it" };
  }
  if (ledger.approvalSha256 !== approvalSha256) return { problem: "the ledger is of another approval file (the file was changed after a run): no run is started under it" };
  return { spentUsd: ledger.runs.reduce((sum, run) => sum + run.usd, 0), runs: ledger.runs.length };
}

/**
 * Starts a run under an approval, or says why not: the ledger must leave room for one more run and for the whole
 * of the per-run limit. The run is written in as having spent all of that limit before anything is asked; `finish`
 * writes what it spent in its place.
 */
export function startPaidRun(approvalFile: string, approvalSha256: string, approval: PaidApproval): { finish(spentUsd: number, asked: boolean): void } | { problem: string } {
  const now = ledgerOf(approvalFile, approvalSha256);
  if ("problem" in now) return now;
  const runs = Math.min(approval.maxRuns, PAID_DRAFTING_CEILINGS.maxRuns);
  const total = Math.min(approval.maxUsdTotal, PAID_DRAFTING_CEILINGS.maxUsdTotal);
  if (now.runs >= runs) return { problem: `the approved ${runs} run${runs === 1 ? " has" : "s have"} been made` };
  if (now.spentUsd + approval.maxUsdPerRun > total + 1e-9) return { problem: `$${now.spentUsd.toFixed(4)} has been spent of $${total}, and one more run may spend up to $${approval.maxUsdPerRun}` };
  const file = ledgerFileOf(approvalFile);
  const previous = existsSync(file) ? LedgerFile.parse(JSON.parse(readFileSync(file, "utf8"))) : { kind: "releaseproof-paid-drafting-ledger" as const, approvalSha256, runs: [] };
  const index = previous.runs.length;
  writeLedger(file, { ...previous, runs: [...previous.runs, { startedAt: new Date().toISOString(), usd: approval.maxUsdPerRun, finished: false }] });
  return {
    finish(spentUsd: number, asked: boolean) {
      const ledger = LedgerFile.parse(JSON.parse(readFileSync(file, "utf8")));
      // A run in which the model was never asked (refused before any attempt) spent nothing and is not counted.
      // Otherwise, what was spent, as the budget counted it (every failed attempt at its worst case).
      if (!asked && spentUsd === 0) ledger.runs.splice(index, 1);
      else ledger.runs[index] = { ...ledger.runs[index]!, usd: Math.max(spentUsd, 0), finished: true };
      writeLedger(file, ledger);
    },
  };
}
