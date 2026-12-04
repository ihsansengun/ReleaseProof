// The one place a paid drafting run is opened: under the owner's approval file, with the ledger that holds every
// paid run of this account (paid-ledger.ts), a budget of the approved per-run limit, and the API key from the
// environment (never printed, never written). Used by the draft-checks command with `--proposer model`, and by
// nothing else. What a run would send the model is worked out here too (`asksOf`, `paidRunOf`), from the same code
// that sends it, for the command to print (`--print-model-input`, `--print-approval-request`) without asking anything.
import { lstatSync, readFileSync } from "node:fs";
import { Budget, DEFAULT_PRICES } from "../budget.ts";
import { sha256Hex } from "../remote/request.ts";
import { ApiAsker, firstAskOf, ModelProposer, NOT_KEPT_STANDS_FOR, repairAskOf, type Ask } from "./model-proposer.ts";
import { approvalProblems, asksProblems, EARLIER_APPROVAL, isEarlierApproval, PaidApprovalFile, setupsSha256, type PaidApproval, type PaidAsks, type PaidRun } from "./paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun, type LedgerState } from "./paid-ledger.ts";
import type { DraftInput } from "./propose.ts";

/**
 * What a paid run of this model over this input would send: the first ask, exactly, and the repair ask as it is
 * approved (its list of what was not kept standing as NOT_KEPT_STANDS_FOR). Nothing is asked, read or written.
 * Undefined if the inventory is not what its hash says it is.
 */
export function asksOf(model: string, input: DraftInput): { first: Ask; repair: Ask } | undefined {
  const first = firstAskOf(model, input);
  const repair = repairAskOf(model, input, NOT_KEPT_STANDS_FOR);
  return first === undefined || repair === undefined ? undefined : { first, repair };
}

/** What a paid run of this model over this input is, for the approval: undefined if the inventory is not what its hash says it is. */
export function paidRunOf(model: string, input: DraftInput): (PaidRun & PaidAsks) | undefined {
  const asks = asksOf(model, input);
  if (asks === undefined) return undefined;
  return { model, target: input.inventory.origin, criteriaSha256: input.criteria.sha256, inventorySha256: input.inventory.sha256, setupsSha256: setupsSha256(input.fixtures), modelInputSha256: asks.first.sha256, modelRepairTemplateSha256: asks.repair.sha256 };
}

export type PaidDrafting = {
  proposer: ModelProposer;
  approval: PaidApproval;
  budget: Budget;
  /** Writes how the run ended into the ledger, and says what the ledger now holds. */
  close(): { spentUsd: number; stillAsking: boolean; ledger: LedgerState | { problem: string } };
};

/** For the tests alone: where the ledger is, and the asker (a stand-in API). The command gives neither. */
export type PaidDraftingOptions = { ledgerFile?: string; askerFor?: (model: string, budget: Budget, apiKey: string) => ApiAsker };

/**
 * Opens a paid drafting run, or says every reason it may not be: nothing is asked of anyone, and nothing is written
 * into the ledger, before this succeeds. `run` is what `paidRunOf` says of the input that will be drafted.
 */
export function openPaidDrafting(approvalFile: string, run: PaidRun & PaidAsks, environment: NodeJS.ProcessEnv = process.env, options: PaidDraftingOptions = {}): PaidDrafting | { problems: string[] } {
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
  // An approval that binds less than this version does is never read as one that binds it.
  if (isEarlierApproval(parsed)) return { problems: [EARLIER_APPROVAL] };
  const approval = PaidApprovalFile.safeParse(parsed);
  if (!approval.success) return { problems: ["the approval file is not an approval of paid drafting as the owner writes one (see --print-approval-request)"] };
  const problems = [...approvalProblems(approval.data, run), ...asksProblems(approval.data, run)];
  const key = environment.ANTHROPIC_API_KEY ?? "";
  if (key.trim() === "") problems.push("there is no ANTHROPIC_API_KEY in the environment");
  if (problems.length > 0) return { problems };
  // The approval is known by what it says, not by its bytes: saving it again with other spacing is the same approval.
  const approvalSha256 = sha256Hex(JSON.stringify(approval.data, Object.keys(approval.data).sort()));
  const started = startPaidRun(approvalSha256, approval.data, run, ledgerFile);
  if ("problem" in started) return { problems: [started.problem] };
  const budget = new Budget({ maxUsd: approval.data.maxUsdPerRun, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
  const asker = (options.askerFor ?? ((model, within, apiKey) => new ApiAsker(model, within, { apiKey })))(run.model, budget, key);
  // The proposer holds each ask to the approval again, as it builds it, before it is sent.
  const proposer = new ModelProposer(asker, { modelInputSha256: approval.data.modelInputSha256, modelRepairTemplateSha256: approval.data.modelRepairTemplateSha256 });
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
