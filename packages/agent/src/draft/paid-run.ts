// The one place a paid drafting run is opened: under the owner's approval file, with the ledger that holds every
// paid run of this account (paid-ledger.ts), a budget of the approved per-run limit, and the API key from the
// environment (never printed, never written). Used by the draft-checks command with `--proposer model`, and by
// nothing else.
import { lstatSync, readFileSync } from "node:fs";
import { Budget, DEFAULT_PRICES } from "../budget.ts";
import { sha256Hex } from "../remote/request.ts";
import { ApiAsker, ModelProposer } from "./model-proposer.ts";
import { approvalProblems, PaidApprovalFile, type PaidApproval, type PaidRun } from "./paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun, type LedgerState } from "./paid-ledger.ts";

export type PaidDrafting = {
  proposer: ModelProposer;
  approval: PaidApproval;
  budget: Budget;
  /** Writes how the run ended into the ledger, and says what the ledger now holds. */
  close(): { spentUsd: number; stillAsking: boolean; ledger: LedgerState | { problem: string } };
};

/** For the tests alone: where the ledger is, and the asker (a stand-in API). The command gives neither. */
export type PaidDraftingOptions = { ledgerFile?: string; askerFor?: (model: string, budget: Budget, apiKey: string) => ApiAsker };

/** Opens a paid drafting run, or says every reason it may not be: nothing is asked of anyone before this succeeds. */
export function openPaidDrafting(approvalFile: string, run: PaidRun, environment: NodeJS.ProcessEnv = process.env, options: PaidDraftingOptions = {}): PaidDrafting | { problems: string[] } {
  const ledgerFile = options.ledgerFile ?? defaultLedgerFile();
  let bytes: Buffer;
  try {
    const found = lstatSync(approvalFile);
    if (!found.isFile() || found.size > 16_000) throw new Error("not taken");
    bytes = readFileSync(approvalFile);
  } catch {
    return { problems: ["the approval file could not be read: it is not a file that is there, or it is too large"] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { problems: ["the approval file is not JSON"] };
  }
  // The engine's own request, saved as it was printed, is not the owner's approval.
  const { approvedBy, approvedOn } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as { approvedBy?: unknown; approvedOn?: unknown };
  if ([approvedBy, approvedOn].some((value) => typeof value === "string" && value.includes("<"))) return { problems: ["the approval is the engine's request, not completed by the owner"] };
  const approval = PaidApprovalFile.safeParse(parsed);
  if (!approval.success) return { problems: ["the approval file is not an approval of paid drafting as the owner writes one (see --print-approval-request)"] };
  const problems = approvalProblems(approval.data, run);
  const key = environment.ANTHROPIC_API_KEY ?? "";
  if (key.trim() === "") problems.push("there is no ANTHROPIC_API_KEY in the environment");
  if (problems.length > 0) return { problems };
  // The approval is known by what it says, not by its bytes: saving it again with other spacing is the same approval.
  const approvalSha256 = sha256Hex(JSON.stringify(approval.data, Object.keys(approval.data).sort()));
  const started = startPaidRun(approvalSha256, approval.data, run, ledgerFile);
  if ("problem" in started) return { problems: [started.problem] };
  const budget = new Budget({ maxUsd: approval.data.maxUsdPerRun, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
  const asker = (options.askerFor ?? ((model, within, apiKey) => new ApiAsker(model, within, { apiKey })))(run.model, budget, key);
  const proposer = new ModelProposer(asker);
  let closed = false;
  return {
    proposer,
    approval: approval.data,
    budget,
    close() {
      const spentUsd = budget.costUsd();
      const stillAsking = asker.busy;
      if (!closed) started.finish({ spentUsd, asked: asker.attempts > 0, stillAsking });
      closed = true;
      return { spentUsd, stillAsking, ledger: ledgerOf(approvalSha256, ledgerFile) };
    },
  };
}
