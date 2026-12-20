// The whole chain of an approved check, against the synthetic shop, from a signed approval to a signed result,
// through the run path the engine itself has:
//
//   criteria text (two statements the owner approved, and the original requirement) -> approvals signed by a
//   stand-in for the control plane -> the engine's check of those signatures, as the `run-remote` command makes
//   it -> a remote run that carries the approved checks out itself (`runRemote` with its signed sets), each in
//   the isolated browser, through the engine's own proxy -> the run's result of format version 2, written by the
//   engine -> an envelope signed with a key made for the run -> the checks a server would make of that envelope.
//
// A demonstration run by hand. NOT A RUN OF THE PRODUCT. NOTHING IT PRINTS IS A TRUSTED VERDICT: trusted
// verdicts are disabled, and what the engine works out says of itself that it is not trusted. The keys are made
// here, for this one run, and are gone with it: there is no control plane and no worker credential yet, so the
// signatures show only that each part fits the next, and nothing about who signed. See README.md.
//
// What a person approved, and what nobody did. The owner approved the two STATEMENTS below, word for word, on
// 1 December 2026 (docs/MISSION.md). The signing key is this script's own. Everything else in a check (which
// element of which page is read, the steps on the way, the times) was written by the demonstration's author. It
// is shown in this file. No person approved it through the approval screen.
//
// This script itself only prints. The run it starts writes its own two files (the engine's result and the
// working behind it) into a directory of the machine's temporary files that is removed at the end, or into OUT
// if that is given, where they are kept. (It makes a synthetic customer and a cart in the shop, as any visit does.)
//
//   BASE=http://localhost:3900 [OUT=<an empty directory to keep result.json in>] npx tsx eval/demonstrations/shop-approved/run.mts
//
// (The address is this machine's by its name, which is the one form the engine's check of a request takes for a
// target on the machine it runs on, and only when told that such a target is allowed.)
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ApprovedCheckReason, ApprovedChecks } from "../../../packages/agent/src/remote/approved-verdict.ts";
import { authoriseForExecution, authoriseRemoteRun, memoryLedger, scopeSha256, signedStatement, type TrustedKeys } from "../../../packages/agent/src/remote/authority.ts";
import { signedBindingStatement } from "../../../packages/agent/src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, bindingV2Sha256, interpretationOf, questionsOf } from "../../../packages/agent/src/remote/binding-v2.ts";
import { envelopeProblems } from "../../../packages/agent/src/remote/envelope.ts";
import { signResultEnvelope } from "../../../packages/agent/src/remote/envelope-signing.ts";
import { admitRemoteRun, sha256Hex } from "../../../packages/agent/src/remote/request.ts";
import { checkedRecording, runRemote } from "../../../packages/agent/src/remote/run.ts";

const base = process.env.BASE ?? "http://localhost:3900";
const now = new Date();
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

// ---- the criteria text: three statements, as one document ------------------------
// The first two are the statements the owner approved for the synthetic demonstration on 1 December 2026, word
// for word. ("Statement 2 means 49 points earned from this purchase, not 149 total points.") The third is the
// shop's original requirement, as it stands: the owner's instruction is to keep it separate and uncovered until
// it is actually tested. No check is bound to it, and it is not rewritten to fit.
const S1 = "With two Canvas Tote Bags in the cart, the cart subtotal is $49.98.";
const S2 = "With two Canvas Tote Bags in the cart, the cart shows 49 purchase points for this purchase.";
const O1 = "After a customer's first paid order of $24.99 the loyalty balance is 124 points.";
const criteria = `Shop demonstration statements\n\n${S1}\n\n${S2}\n\n${O1}\n`;
// Who signs is the stand-in, and the record of the run says so: the owner's name is not put under a signature the owner did not make.
const snapshot = { id: "shop-demonstration-3", content: criteria, sha256: sha256Hex(criteria), approvedBy: "demonstration-stand-in", approvedAt: at(-60) };

// ---- the checks: written by the demonstration's author, approved by nobody through the approval screen ----
const role = (role: string, name: string) => ({ by: "role" as const, role, name });
const shown = (value: string) => ({ by: "testid" as const, value });
const see = (reading: unknown, value: string) => ({ kind: "see", reading, expected: { from: "literal", value } });
const signIn = [
  { kind: "open", path: "/login" },
  { kind: "fill", path: "/login", locator: role("textbox", "Email"), value: { from: "fixture", field: "email" } },
  { kind: "fill", path: "/login", locator: role("textbox", "Password"), value: { from: "fixture", field: "password" } },
  { kind: "act", path: "/login", locator: role("button", "Sign in"), expects: { write: "one", method: "POST", path: "/login" } },
];
const addTote = [{ kind: "open", path: "/" }, { kind: "act", path: "/", locator: role("button", "Add Canvas Tote Bag to cart"), expects: { write: "one", method: "POST", path: "/" } }];
const twoTotes = [
  { kind: "open", path: "/cart" },
  { kind: "fill", path: "/cart", locator: role("spinbutton", "Quantity for Canvas Tote Bag"), value: { from: "literal", text: "2" } },
  { kind: "act", path: "/cart", locator: role("button", "Update quantity for Canvas Tote Bag"), expects: { write: "one", method: "POST", path: "/cart" } },
];
const subtotal = { path: "/cart", locator: shown("cart-subtotal"), valueKind: "amount", unit: "currency-units" };
// What statement 2 is read from: the one number the cart page shows in the sentence "You could earn <number>
// loyalty points with this purchase." The check reads the number. It does not read the words round it.
const points = { path: "/cart", locator: shown("potential-points"), valueKind: "number", unit: "plain" };
const bound = (id: string, text: string, value: string, steps: unknown[], observation: unknown) => {
  const start = criteria.indexOf(text);
  const place = text.lastIndexOf(value);
  // A binding of the second format, as an approver would have signed it: with a time for a page to show its
  // value, with nothing marked as governing the statement besides the statement itself (each stands in a block
  // of its own) and the approver's word that nothing else does, with exactly the questions the engine asks of
  // its wording confirmed, and with the hash of the text the engine renders for it. A stand-in does the
  // approver's part here: the owner approved the statement, and nobody read this binding on the approval screen.
  const draft = BindingV2.parse({
    formatVersion: 2, id, snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, quote: { start, end: start + text.length },
    locale: "en-US", timezone: "UTC", background: [], tolerated: [], settling: { within: 2, readings: 3 },
    setup: { kind: "fixture", method: "POST", path: "/api/test/customers", body: '{"key":"{{key}}"}' },
    steps, observation, expected: { start: place, end: place + value.length, value },
    comparison: { operator: "equals" }, affirmed: "equals-not-bound-not-change", governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [], safeguardVersion: 1, drawing: { within: 2 }, templateVersion: 1, interpretationSha256: "0".repeat(64),
  });
  const asked = questionsOf(draft, criteria);
  if (!asked.ok) throw new Error(`the engine refuses the wording of "${id}": ${asked.refusals.join("; ")}`);
  // This script stands in for nobody: a question the engine would put to an approver is not answered here.
  if (asked.questions.length > 0) throw new Error(`the wording of "${id}" raises questions only an approver can answer: ${asked.questions.map((question) => question.code).join(", ")}`);
  const confirmed = BindingV2.parse({ ...draft, confirmations: asked.questions });
  const rendered = interpretationOf(confirmed, criteria);
  if (!rendered.ok) throw new Error(`no text can be rendered for "${id}": ${rendered.refusal}`);
  return BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
};
const bindings = [
  bound("cart-points-two-totes", S2, "49", [...signIn, ...addTote, see(points, "24"), see(subtotal, "24.99"), ...twoTotes, see(subtotal, "49.98")], points),
  bound("cart-subtotal-two-totes", S1, "49.98", [...signIn, ...addTote, see(subtotal, "24.99"), see(points, "24"), ...twoTotes, see(points, "49")], subtotal),
];

// ---- a stand-in for the control plane signs: the criteria, and the set of checks --
// The key is this script's own. It signs for these exact statements and for nothing else, and proves nothing about who signed.
const controlPlane = generateKeyPairSync("ed25519");
const KEY_ID = "demonstration-stand-in-key";
const trusted: TrustedKeys = new Map([[KEY_ID, controlPlane.publicKey]]);
const request = {
  requestVersion: 1,
  runId: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  projectId: crypto.randomUUID(),
  target: { baseUrl: `${new URL(base).origin}/`, allowedHosts: [new URL(base).host] },
  criteria: [snapshot],
  limits: { maxUsd: 1, maxScenarios: 5, maxMinutes: 10 },
};
const common = { keyId: KEY_ID, workspaceId: request.workspaceId, projectId: request.projectId, runId: request.runId, targetOrigin: new URL(base).origin, scopeSha256: scopeSha256(request as never), snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, issuedAt: at(-1), expiresAt: at(60) };
const signedBy = (text: string) => sign(null, Buffer.from(text, "utf8"), controlPlane.privateKey).toString("base64url");
const criteriaStatement = { approvalVersion: 1 as const, ...common, approvedBy: snapshot.approvedBy, approvedAt: snapshot.approvedAt };
const approvals = [{ ...criteriaStatement, signature: signedBy(signedStatement(criteriaStatement)) }];
const bindingStatement = { bindingApprovalVersion: 1 as const, ...common, bindingFormatVersion: 2, bindingCount: bindings.length, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: snapshot.approvedBy, approvedAt: at(-30) };
const approvedChecksEvidence = { statements: [{ ...bindingStatement, signature: signedBy(signedBindingStatement(bindingStatement)) }], bindings };

// ---- the engine checks the signatures, and the run carries out what was approved ---
// The same calls, in the same sequence, as the `run-remote` command makes with `--approved-checks`
// (packages/agent/src/cli.ts). The command is not started here, because it reads its request, keys, approvals
// and statements from files, and this script writes none; the ledger is one held in memory for the same reason.
// Each of these throws on any refusal: a signature that does not verify ends the script here, with the reasons.
const admitted = admitRemoteRun(request, now, { allowLocalTarget: true });
authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitted, approvals, trusted, now), approvedChecksEvidence, trusted, now);
const startable = authoriseForExecution(admitted, approvals, trusted, { expected: { runId: request.runId, workspaceId: request.workspaceId, projectId: request.projectId }, ledger: memoryLedger(), now });
const approvedSets = authoriseBindingsOfEitherVersion(startable, approvedChecksEvidence, trusted, now);
// No scenario is recorded: this run is its approved checks and nothing else. No model is called.
const recording = checkedRecording({ recordingVersion: 1, analysis: { featureSummary: "", requirements: [], ambiguities: [], risks: [], supersessions: [], contradictions: [] }, plan: { scenarios: [] }, steps: {} });
const kept = process.env.OUT !== undefined && process.env.OUT !== "";
const outDir = kept ? path.resolve(process.env.OUT!) : mkdtempSync(path.join(tmpdir(), "shop-approved-"));
let result: Buffer;
try {
  await runRemote({ run: startable, recording, outDir, approvedSets });
  // What is read from here on is the file the engine wrote, as a server would be sent it: not the run's object.
  result = readFileSync(path.join(outDir, "result.json"));
} finally {
  if (!kept) rmSync(outDir, { recursive: true, force: true });
}
const stated = JSON.parse(result.toString("utf8")) as { formatVersion: number; verdict: string; erroredBecause?: string; approvedChecks?: ApprovedChecks };
const approved = stated.approvedChecks;

// ---- the result, signed with a key made for this run, and checked as a server would -
const worker = generateKeyPairSync("ed25519");
const dispatched = { runId: request.runId, workspaceId: request.workspaceId, projectId: request.projectId, snapshots: [{ id: snapshot.id, sha256: snapshot.sha256 }], bindingSets: [{ snapshotId: snapshot.id, bindingsSha256: bindingStatement.bindingsSha256 }] };
const envelope = signResultEnvelope({ ...dispatched, result, evidence: [] }, worker.privateKey);
const stands = envelopeProblems(envelope, { ...dispatched, runKey: worker.publicKey }, result, new Map());
// The same result with what it says of itself turned round, as someone who held it afterwards might: every check
// verified, and to be believed. (The word is put together here so that no file of this repository states it.)
const forged = { ...stated, approvedChecks: { ...(approved ?? {}), standing: "all-verified", ["trust" + "ed"]: !(approved?.trusted ?? false) } };
const alteredResult = Buffer.from(`${JSON.stringify(forged, null, 2)}\n`, "utf8");
if (alteredResult.equals(result)) throw new Error("the altered result is not altered");
const altered = envelopeProblems(envelope, { ...dispatched, runKey: worker.publicKey }, alteredResult, new Map());
// And the unaltered result presented for another run than the one the server dispatched.
const elsewhere = envelopeProblems(envelope, { ...dispatched, runId: crypto.randomUUID(), runKey: worker.publicKey }, result, new Map());

// ---- what is said ------------------------------------------------------------------
const NOT_TRUSTED = "NOT A TRUSTED VERDICT";
const OUTCOME = { verified: "observed as VERIFIED", failed: "observed as FAILED", unverified: "UNVERIFIED" };
const STANDING = { "all-verified": "every approved check was observed as verified", "some-failed": "at least one approved check was observed as failed", unverified: "the approved checks do not all say something: unverified" };
// The engine's fixed reasons, in words. A reason is one word of a fixed list; nothing of a page is in it.
const REASON: Record<ApprovedCheckReason, string> = {
  "binding-refused": "the check breaks a rule of the engine, and was not carried out",
  "version-1-not-carried-out": "the check is of the first format, which is no longer carried out",
  "setup-failed": "the setup the check needs could not be made",
  "fixture-value-unusable": "a value from the test account could not be used",
  "step-not-done": "a step on the way could not be done",
  "address-not-bound": "the page was not at the address the check names",
  "page-not-at-rest": "a page was still loading something of its own",
  "element-missing": "the element to be read was not on the page",
  "element-not-single": "more than one element answered to what was to be read",
  "element-not-displayed": "the element to be read was not displayed",
  "element-not-a-value": "the element is not a place a value is shown",
  "reading-not-a-number": "what was read was not a number",
  "not-drawn-in-time": "the page did not show one number that stayed, within the time given",
  "sampled-too-seldom": "every read found the approved number, but the engine could not read it often enough to say it stayed",
  "secret-field-literal": "a secret field was to be given a fixed text",
  "write-not-as-expected": "a write was not the one the check expects",
  "write-not-attributed": "a write could not be said to come from the page the engine opened",
  "uncounted-write": "a write was sent that the check does not count",
  "condition-not-met": "something the check relies on on the way was not as approved before the final reading (a precondition, not the statement itself)",
  "final-readings-disagree": "the final readings did not all agree",
  "other-host-blocked": "the engine stopped a request of the page to another host",
  "redirect-to-other-host": "the application sent the browser on to another host",
  "typed-value-is-expected": "a value the check types, or one the journey it runs after typed or was given, is one it expects to read",
  "leave-script-suppressed": "a page had something to do on being left, and the engine kept it from it",
  "error-answer": "the application answered a request with an error",
  "request-failed": "a request got no answer",
  "read-given-up": "every final reading showed another value than the approved one, but a page of the check had given up a read of its own, so what was shown may be what is shown without it: not reported as a failure",
  "browser-not-had": "the isolated browser could not be had; nothing was asked of the shop",
  "request-not-accounted": "something was sent that the engine did not see or did not let go",
  "request-open-at-close": "something a page sent was still under way when the engine closed the page, and what became of it is not known",
  "page-error": "a page reported an error of its own",
  "time-ran-out": "the time ran out",
  "engine-error": "an error in the engine",
  "journey-not-completed": "the journey this check runs after did not do every one of its steps",
  "journey-state-unknown": "the journey this check runs after did every step, but what it left in the browser or the shop is not known",
  "not-carried-out": "the check was not carried out",
};
const mine = new Map(bindings.map((binding) => [bindingV2Sha256(binding), binding]));
const textOf = (binding: BindingV2) => criteria.slice(binding.quote.start, binding.quote.end);
const covered = new Map(bindings.map((binding) => [textOf(binding), binding.id]));
const lines = [
  `${NOT_TRUSTED}. Approved checks against the synthetic shop, in a remote run, against ${base}`,
  "Trusted verdicts are disabled. Every outcome below is an observation the engine made in this run, and no more.",
  "",
  "Who approved what:",
  "  The owner approved statements 1 and 2 below, word for word, for the synthetic demonstration, on 1 December 2026.",
  "  The signing key is this script's own: a stand-in for the control plane, made for this run and gone with it. It proves nothing about who signed.",
  "  How each statement is checked (which element is read, the steps, the times) was written by the demonstration's author.",
  "  It is shown in the script. No person approved it through the approval screen.",
  "  The stand-in also gave the affirmations an approver gives (that the statement means equals; that nothing else in the text governs it).",
  "",
  `Signatures: the criteria approval and the statement for ${bindings.length} approved checks were accepted by the engine against the stand-in key, for this run.`,
  `The run wrote a result of format version ${stated.formatVersion}${kept ? `, kept in ${path.join(outDir, "result.json")}` : " (read, then removed with its temporary directory)"}.`,
  "",
  "The criteria text, and what of it an approved check covers:",
  ...[S1, S2, O1].map((text) => `  ${covered.has(text) ? `[covered by ${covered.get(text)}]` : "[NOT COVERED: no approved check; nothing is said about it]"} ${text}`),
  "",
  ...(approved === undefined
    ? [`The result carries no approved checks${stated.erroredBecause ? ` (${stated.erroredBecause})` : ""}: nothing is said of any statement. Unverified. ${NOT_TRUSTED}.`]
    : approved.checks.flatMap((check) => {
        const binding = mine.get(check.bindingSha256);
        return [
          `Statement: ${binding ? textOf(binding) : "(a check this script did not hand over)"}`,
          `   check ${check.bindingId} (binding ${check.bindingSha256.slice(0, 16)}…)`,
          `   outcome: ${OUTCOME[check.outcome]}${check.reason ? `. Reason (${check.reason}): ${REASON[check.reason] ?? "a reason this script has no words for"}` : ""}. An observation, ${NOT_TRUSTED.toLowerCase()}.`,
          `   another value than the approved one seen in a final reading: ${check.contradictionSeen ? (check.outcome === "unverified" ? "yes. In an unverified check this is \"a contradiction was seen, preconditions not established\". It is not a failure" : "yes") : "no"}.`,
          // The number the engine read at the check's own element, carried by the result with a verdict and only with one.
          ...(check.observedValue === undefined ? [] : [`   the number the engine read where the check looks, at its final readings: ${check.observedValue}${binding ? ` (approved: ${binding.expected.value})` : ""}.`]),
          "",
        ];
      })),
  ...(approved === undefined
    ? []
    : [
        `The approved checks, counted over the signed set: ${approved.counts.verified} observed as verified, ${approved.counts.failed} observed as failed, ${approved.counts.unverified} unverified, of ${approved.counts.total}: ${STANDING[approved.standing]}. ${NOT_TRUSTED}.`,
        `The result says of this: trusted = ${approved.trusted}. "Every approved check verified" would mean exactly that, and not that all criteria hold.`,
      ]),
  `The result's own verdict field, worked out without the approved checks (no scenario was recorded): ${stated.verdict}. ${NOT_TRUSTED}.`,
  "",
  `Not covered by any check: "${O1}"`,
  "  The owner's instruction is to keep this requirement separate and uncovered until it is actually tested. Nothing above says anything about it.",
  "",
  `The result envelope, checked as a server would check it: ${stands.length === 0 ? "stands" : `does not stand (${stands.join("; ")})`}.`,
  `The same envelope with the result altered afterwards: ${altered.length === 0 ? "STANDS (it must not)" : `refused (${altered.join("; ")})`}.`,
  `The same envelope presented for another run: ${elsewhere.length === 0 ? "STANDS (it must not)" : `refused (${elsewhere.join("; ")})`}.`,
  "(The values the envelope is held against here are the script's own. What it shows is that a signed result is refused once it is altered or moved; a server's own stored values are not part of this.)",
  "",
  `${NOT_TRUSTED}. Nothing above is a pass or a fail of the shop: it is what one run observed, with keys the script made.`,
];
console.log(lines.join("\n"));
if (stands.length > 0 || altered.length === 0 || elsewhere.length === 0) process.exitCode = 1;
