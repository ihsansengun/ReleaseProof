// The one place a paid drafting run is opened: under the owner's approval file, with the ledger that holds every
// paid run of this account (paid-ledger.ts), a budget of the approved per-run limit, and the API key from the
// environment (never printed, never written). Used by the draft-checks command with `--proposer model`, and by
// nothing else. What a run would send the model is worked out here too (`asksOf`, `paidRunOf`), from the same code
// that builds it, for the command to print (`--print-model-input`, `--print-approval-request`) without asking
// anything; what is sent is held to the approved hashes where it is sent.
import { lstatSync, readFileSync } from "node:fs";
import { Budget, DEFAULT_PRICES } from "../budget.ts";
import { sha256Hex } from "../remote/request.ts";
import { ApiAsker, firstAskOf, MODEL_API_URL, MODEL_API_VERSION, MODEL_CLIENT_ENVIRONMENT, ModelProposer, NODE_NETWORK_ENVIRONMENT, NODE_NETWORK_OPTIONS, nodeNetworkSteering, NOT_KEPT_STANDS_FOR, repairAskOf, type Ask } from "./model-proposer.ts";
import { approvalProblems, asksProblems, EARLIER_APPROVAL, hasOtherStatement, isEarlierApproval, OTHER_STATEMENT, PaidApprovalFile, setupsSha256, type PaidApproval, type PaidAsks, type PaidRun } from "./paid-approval.ts";
import { defaultLedgerFile, ledgerOf, startPaidRun, type LedgerState } from "./paid-ledger.ts";
import type { DraftInput } from "./propose.ts";

/** For the command to print: where every request goes, the API version it is sent with, and what a paid run is refused while it is set. */
export { MODEL_API_URL, MODEL_API_VERSION, MODEL_CLIENT_ENVIRONMENT, NODE_NETWORK_ENVIRONMENT, NODE_NETWORK_OPTIONS };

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
  /** Writes how the run ended into the ledger, and says what the ledger now holds, and why each request that was not sent was not (in fixed words). */
  close(): { spentUsd: number; stillAsking: boolean; notSent: readonly string[]; ledger: LedgerState | { problem: string } };
};

/** For the tests alone: where the ledger is, and the asker (with a stand-in API behind its one way out). The command gives neither. */
export type PaidDraftingOptions = { ledgerFile?: string; askerFor?: (model: string, budget: Budget, apiKey: string) => ApiAsker; /** The options Node was started with: process.execArgv unless given. */ execArgv?: readonly string[]; /** All of the process's arguments: process.argv unless given. */ argv?: readonly string[] };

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
  // Nor is a file with other words than the owner's: an earlier wording is not read as the owner's approval of this.
  if (hasOtherStatement(parsed)) return { problems: [OTHER_STATEMENT] };
  const approval = PaidApprovalFile.safeParse(parsed);
  if (!approval.success) return { problems: ["the approval file is not an approval of paid drafting as the owner writes one (see --print-approval-request)"] };
  const problems = [...approvalProblems(approval.data, run), ...asksProblems(approval.data, run)];
  const key = environment.ANTHROPIC_API_KEY ?? "";
  if (key.trim() === "") problems.push("there is no ANTHROPIC_API_KEY in the environment");
  // What the client would read to send elsewhere, otherwise or more: refused by name, whatever its value (never read out).
  const steering = MODEL_CLIENT_ENVIRONMENT.filter((name) => environment[name] !== undefined);
  if (steering.length > 0) problems.push(`${steering.join(", ")} ${steering.length === 1 ? "is" : "are"} set in the environment, which the model client could read to change where a request goes, how it is authenticated or what it carries: no paid run is made while ${steering.length === 1 ? "it is" : "any of them is"} set, whatever ${steering.length === 1 ? "its value" : "their values"} (not printed)`);
  // What Node itself would read to route the request elsewhere or not verify where it goes: refused by name likewise.
  const routing = nodeNetworkSteering(environment, options.execArgv ?? process.execArgv, options.argv ?? process.argv);
  if (routing.length > 0) problems.push(`${routing.join(", ")} ${routing.length === 1 ? "is" : "are"} set, which Node could read to send a request through a proxy, to a server whose certificate it did not verify, or with the keys of its connection written to a file: no paid run is made while ${routing.length === 1 ? "it is" : "any of them is"} set, whatever ${routing.length === 1 ? "its value" : "their values"} (not printed)`);
  if (problems.length > 0) return { problems };
  // The approval is known by what it says, not by its bytes: saving it again with other spacing is the same approval.
  const approvalSha256 = sha256Hex(JSON.stringify(approval.data, Object.keys(approval.data).sort()));
  const started = startPaidRun(approvalSha256, approval.data, run, ledgerFile);
  if ("problem" in started) return { problems: [started.problem] };
  const budget = new Budget({ maxUsd: approval.data.maxUsdPerRun, maxTokens: 2_000_000, maxMinutes: 10 }, DEFAULT_PRICES);
  const asker = (options.askerFor ?? ((model, within, apiKey) => new ApiAsker(model, within, { apiKey })))(run.model, budget, key);
  // The proposer hands each ask to the asker with the approved hash its body is held to as it is sent.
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
      return { spentUsd, stillAsking, notSent: asker.notSent, ledger: ledgerOf(approvalSha256, ledgerFile) };
    },
  };
}
