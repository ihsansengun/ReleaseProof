// THE OWNER'S APPROVAL OF PAID DRAFTING, as a file the owner writes, and the ledger that holds every run to it.
//
// A model is asked to draft checks only with an approval file that the OWNER wrote and saved. The engine never
// writes one: it prints what such a file would have to say (`--print-approval-request`), for the owner to read,
// decide on, complete and save. The file binds the approval to exactly one model, one target origin, one criteria
// text (its SHA-256), one inventory (its SHA-256), one list of setups (its SHA-256), what the model is sent (the
// fingerprint of the first ask's request, every byte of it as it is sent but the key, and of the repair ask's
// request with the one part a reply decides standing in for it, as `--print-model-input` prints them) and a budget: the most per run, the most runs, and
// the most in all. A run whose model, target, criteria, inventory, setups or requests are not the approved ones is
// refused before anything is asked. An approval of an earlier version, which bound less, is refused, never read as
// one that binds what it does not.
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
import { sha256Hex } from "../remote/request.ts";

/** The owner's standing limits on paid drafting, which no approval file can raise. */
export const PAID_DRAFTING_CEILINGS = Object.freeze({ maxUsdPerRun: 1, maxUsdTotal: 2, maxRuns: 2 });

/**
 * The words the owner writes into the file, as they are: that it is their decision. On 4 December 2026 the owner
 * decided that the statement "explicitly cover the setup fingerprints and the exact model requests, including
 * permitted repair attempts" (docs/MISSION.md's decision record; RPAI-32); these words carry that out, and are shown
 * to the owner in the pull request that sets them. They say what is fingerprinted as it is: since the owner's
 * decision of 4 December 2026 that "the approval fingerprint must correspond to the actual request transmitted", the
 * whole request as the sending process writes it (paid-request/rules.mjs), its head and its body, with a fixed text
 * in place of the key; the repair's fingerprint is of its request with the one part built from the first reply
 * standing as a fixed text (modelRepairTemplateSha256), which also gives the request its length; and an ask may be
 * attempted twice (MODEL_PROPOSER_ATTEMPTS). The owner approved version 3 "in substance" on 4 December 2026 (evening),
 * and asked that it "clearly distinguish the exact initial request from the bounded, dynamically constructed repair
 * request. The owner authorises the repair mechanism and its permitted variations, rather than claiming to have
 * inspected future response-dependent bytes". These words are the engine's revision of that version 3 wording, made
 * to carry the request out: what bounds the part built from the reply is said (the sending process's own check of
 * it, paid-request/rules.mjs, and its BODY_LIMIT_BYTES). They are put to the owner, exactly, with the approval request,
 * and are the owner's words only once the owner writes them into the file. They must not be changed without the owner.
 */
export const OWNER_STATEMENT = "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory, setups and budget. I approve the first request exactly: its fingerprint, which this file holds, is taken over every byte of the request as it is sent but the API key. I approve the repair request's template, whose fingerprint this file holds: every byte of a repair request but the API key is held to it, except one part the engine builds after the first reply, which I have not inspected and do not claim to have inspected: a list of that reply's proposals the engine did not keep, each given only as its id, its line where it is known, and the engine's reasons, and the length that list gives the request. I authorise that mechanism and those variations only. At most one repair request is sent, and the body of no request is more than 4,000,000 bytes. Each request may be sent a second time, and billed again, after a lost connection, a rate limit, an overload or a server error, and never beyond this budget.";

/** Why a file with other words (an earlier wording among them) is not read as the owner's approval, and what to do instead. */
export const OTHER_STATEMENT = "the approval's statement is not the owner's words this engine asks for (an earlier wording, it may be), so it is refused: print a new request with --print-approval-request";

/** Whether a file states other words than OWNER_STATEMENT (read before its shape, to say so). */
export function hasOtherStatement(parsed: unknown): boolean {
  const statement = typeof parsed === "object" && parsed !== null ? (parsed as { statement?: unknown }).statement : undefined;
  return typeof statement === "string" && statement !== OWNER_STATEMENT;
}

/**
 * The version of the approval file: 2 binds the setups and what the model is sent, which version 1 did not; 3 binds
 * the whole request as it is sent (its head too), where 2 bound its body.
 */
export const PAID_APPROVAL_VERSION = 3;

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Usd = z.number().finite().positive();

export const PaidApprovalFile = z.strictObject({
  kind: z.literal("releaseproof-paid-drafting-approval"),
  version: z.literal(PAID_APPROVAL_VERSION),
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
  /** The setups offered (`--setups`), as setupsSha256 hashes them. They are not sent to the model: they decide what is kept of a reply that names one. */
  setupsSha256: Sha256,
  /** The fingerprint of the first ask's request: the SHA-256 of every byte of it as it is sent, with a fixed text in place of the key (`--print-model-input`). A second attempt sends the same bytes. */
  modelInputSha256: Sha256,
  /** The fingerprint of the repair ask's request, likewise, with its list of what was not kept, the one part built from the first reply, standing as a fixed text. */
  modelRepairTemplateSha256: Sha256,
  maxUsdPerRun: Usd,
  maxRuns: z.number().int().positive(),
  maxUsdTotal: Usd,
});
export type PaidApproval = z.infer<typeof PaidApprovalFile>;

/** What a run is: the model, the target, the two texts it is asked about, and the setups that decide what is kept. */
export type PaidRun = { model: string; target: string; criteriaSha256: string; inventorySha256: string; setupsSha256: string };
/** What a run would send the model, by hash: worked out by the code that sends it (`paidRunOf`). */
export type PaidAsks = { modelInputSha256: string; modelRepairTemplateSha256: string };

/** The SHA-256 of the setups as the engine reads them: each as [name, method, path, body, fields], in the sequence given, as JSON. None is "[]". */
export function setupsSha256(setups: readonly { name: string; method: string; path: string; body: string; fields: readonly string[] }[]): string {
  return sha256Hex(JSON.stringify(setups.map((setup) => [setup.name, setup.method, setup.path, setup.body, setup.fields])));
}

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
export function approvalRequest(run: PaidRun & PaidAsks, budget: { maxUsdPerRun: number; maxRuns: number; maxUsdTotal: number }): Record<string, unknown> {
  return { kind: "releaseproof-paid-drafting-approval", version: PAID_APPROVAL_VERSION, statement: OWNER_STATEMENT, approvedBy: "<the owner's name, written by the owner>", approvedOn: "<YYYY-MM-DD, written by the owner>", model: run.model, target: run.target, criteriaSha256: run.criteriaSha256, inventorySha256: run.inventorySha256, setupsSha256: run.setupsSha256, modelInputSha256: run.modelInputSha256, modelRepairTemplateSha256: run.modelRepairTemplateSha256, ...budget };
}

/** Said of a file that is an approval of paid drafting of an earlier version, or without what the model is sent: never read as this version. */
export const EARLIER_APPROVAL = "the approval is of an earlier version, which does not bind the whole request the model is sent, so it is refused: print a new request with --print-approval-request (and what the model would be sent with --print-model-input) for the owner to read and approve";

/** Whether a file's content is an approval of paid drafting made before this version (or without what the model is sent). */
export function isEarlierApproval(parsed: unknown): boolean {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const { kind, version } = parsed as { kind?: unknown; version?: unknown };
  return kind === "releaseproof-paid-drafting-approval" && (version !== PAID_APPROVAL_VERSION || !Object.hasOwn(parsed, "modelInputSha256"));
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
  if (approval.setupsSha256 !== run.setupsSha256) problems.push("the setups are not the approved ones");
  if (approval.maxUsdPerRun > PAID_DRAFTING_CEILINGS.maxUsdPerRun) problems.push(`the most per run is above the owner's standing limit of $${PAID_DRAFTING_CEILINGS.maxUsdPerRun}`);
  if (approval.maxUsdTotal > PAID_DRAFTING_CEILINGS.maxUsdTotal) problems.push(`the most in all is above the owner's standing limit of $${PAID_DRAFTING_CEILINGS.maxUsdTotal}`);
  if (approval.maxRuns > PAID_DRAFTING_CEILINGS.maxRuns) problems.push(`the most runs is above the owner's standing limit of ${PAID_DRAFTING_CEILINGS.maxRuns}`);
  if (approval.maxUsdPerRun > approval.maxUsdTotal) problems.push("the most per run is above the most in all");
  return problems;
}

/**
 * The problems with what a run would send the model, against the approval: none means each ask is built as the
 * owner approved. Checked before the run is opened (nothing in the ledger, nothing sent), and again by the model
 * proposer itself before each ask.
 */
export function asksProblems(approval: PaidApproval, asks: PaidAsks): string[] {
  const problems: string[] = [];
  if (approval.modelInputSha256 !== asks.modelInputSha256) problems.push("what the model would be sent first is not what was approved (modelInputSha256): see it with --print-model-input, and print a new request with --print-approval-request");
  if (approval.modelRepairTemplateSha256 !== asks.modelRepairTemplateSha256) problems.push("the repair the model could be sent is not built as was approved (modelRepairTemplateSha256): see it with --print-model-input, and print a new request with --print-approval-request");
  return problems;
}

