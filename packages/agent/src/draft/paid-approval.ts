// THE OWNER'S APPROVAL OF PAID DRAFTING, as a file the owner writes, and the ledger that holds every run to it.
//
// A model is asked to draft checks only with an approval file that the OWNER wrote and saved. The engine never
// writes one: it prints what such a file would have to say (`--print-approval-request`), for the owner to read,
// decide on, complete and save. The file binds the approval to exactly one model, one target origin, one criteria
// text (its SHA-256), one inventory (its SHA-256) and a budget: the most per run, the most runs, and the most in
// all. A run whose model, target, criteria or inventory is not the approved one is refused before anything is
// asked.
//
// The file records the owner's decision; it does not prove who wrote it (anything that can write files as the
// owner's account could write one). A paid call stays the owner's own only while the owner's API key is in no
// environment an agent runs in; that no agent writes an approval file is a rule of conduct, not enforced here.
// See docs/design/DRAFTED-CHECKS.md.
//
// The budget holds across runs through a ledger (paid-ledger.ts). This file reads and writes nothing: drafting
// (propose.ts) checks an approval with it, and stays a thing that writes nothing.
//
// Whatever a file says, these hold (the owner's standing limits, docs/MISSION.md): at most $1 a run, at most $2 in
// all, at most two runs, local synthetic targets only. And the model must be one the price list names.
import { z } from "zod";
import { MODEL_PRICES } from "../budget.ts";

/** The owner's standing limits on paid drafting, which no approval file can raise. */
export const PAID_DRAFTING_CEILINGS = Object.freeze({ maxUsdPerRun: 1, maxUsdTotal: 2, maxRuns: 2 });

/** The words the owner writes into the file, as they are: that it is their decision. */
export const OWNER_STATEMENT = "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory and budget.";

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Usd = z.number().finite().positive();

export const PaidApprovalFile = z.strictObject({
  kind: z.literal("releaseproof-paid-drafting-approval"),
  version: z.literal(1),
  /** The owner's own words, exactly OWNER_STATEMENT. */
  statement: z.literal(OWNER_STATEMENT),
  /** Who approved: the owner's name, as the owner writes it. */
  approvedBy: z.string().trim().min(2).max(100),
  /** When, as the owner writes it (YYYY-MM-DD). */
  approvedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  model: z.string().min(1).max(100),
  /** The target's origin, as the inventory names it. */
  target: z.string().min(1).max(300),
  criteriaSha256: Sha256,
  inventorySha256: Sha256,
  maxUsdPerRun: Usd,
  maxRuns: z.number().int().positive(),
  maxUsdTotal: Usd,
});
export type PaidApproval = z.infer<typeof PaidApprovalFile>;

/** What a run is: the model, the target and the two texts it is asked about. */
export type PaidRun = { model: string; target: string; criteriaSha256: string; inventorySha256: string };

/** Whether an origin is on this machine: a target of local synthetic data. */
export function isLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.pathname === "/" && url.origin === origin.replace(/\/$/, "");
  } catch {
    return false;
  }
}

/** What an approval file would have to say for this run: for the owner to read, decide on, complete and save. */
export function approvalRequest(run: PaidRun, budget: { maxUsdPerRun: number; maxRuns: number; maxUsdTotal: number }): Record<string, unknown> {
  return { kind: "releaseproof-paid-drafting-approval", version: 1, statement: OWNER_STATEMENT, approvedBy: "<the owner's name, written by the owner>", approvedOn: "<YYYY-MM-DD, written by the owner>", model: run.model, target: run.target, criteriaSha256: run.criteriaSha256, inventorySha256: run.inventorySha256, ...budget };
}

/** The problems with an approval for a run: none means the run is the one approved, within the ceilings. */
export function approvalProblems(approval: PaidApproval, run: PaidRun): string[] {
  const problems: string[] = [];
  if (approval.approvedBy.includes("<") || approval.approvedOn.includes("<")) problems.push("the approval is the engine's request, not completed by the owner");
  if (!Object.hasOwn(MODEL_PRICES, approval.model)) problems.push("the approved model is not one the price list names");
  if (approval.model !== run.model) problems.push("the model is not the approved one");
  if (approval.target !== run.target) problems.push("the target is not the approved one");
  if (!isLocalOrigin(run.target)) problems.push("the target is not on this machine: only local synthetic data is approved");
  if (approval.criteriaSha256 !== run.criteriaSha256) problems.push("the criteria text is not the approved one");
  if (approval.inventorySha256 !== run.inventorySha256) problems.push("the inventory is not the approved one");
  if (approval.maxUsdPerRun > PAID_DRAFTING_CEILINGS.maxUsdPerRun) problems.push(`the most per run is above the owner's standing limit of $${PAID_DRAFTING_CEILINGS.maxUsdPerRun}`);
  if (approval.maxUsdTotal > PAID_DRAFTING_CEILINGS.maxUsdTotal) problems.push(`the most in all is above the owner's standing limit of $${PAID_DRAFTING_CEILINGS.maxUsdTotal}`);
  if (approval.maxRuns > PAID_DRAFTING_CEILINGS.maxRuns) problems.push(`the most runs is above the owner's standing limit of ${PAID_DRAFTING_CEILINGS.maxRuns}`);
  if (approval.maxUsdPerRun > approval.maxUsdTotal) problems.push("the most per run is above the most in all");
  return problems;
}

