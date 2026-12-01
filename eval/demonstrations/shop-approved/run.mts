// The whole chain of an approved check, against the synthetic shop, from a signed approval to a signed result:
//
//   criteria text -> approvals signed by a stand-in for the control plane -> the engine's check of those
//   signatures -> each approved check carried out in the isolated browser, through the engine's own proxy -> the
//   standing of the approved checks, counted over the signed sets -> an envelope signed with a key made for the
//   run -> the checks a server would make of that envelope.
//
// A demonstration run by hand. NOT A RUN OF THE PRODUCT. It writes no result and no file of its own (it makes a
// synthetic customer and cart in the shop, as any visit does). The keys are made here, for
// this one run, and are gone with it: there is no control plane and no worker credential yet, so the signatures
// show only that each part fits the next. NOTHING IT PRINTS IS A TRUSTED VERDICT: trusted verdicts are disabled,
// and what the engine works out says of itself that it is not trusted. See README.md.
//
//   BASE=http://localhost:3900 npx tsx eval/demonstrations/shop-approved/run.mts
//
// (The address is this machine's by its name, which is the one form the engine's check of a request takes for a
// target on the machine it runs on, and only when told that such a target is allowed.)
import { generateKeyPairSync, sign } from "node:crypto";
import { approvedChecksOf } from "../../../packages/agent/src/remote/approved-verdict.ts";
import { authoriseRemoteRun, scopeSha256, signedStatement, type TrustedKeys } from "../../../packages/agent/src/remote/authority.ts";
import { signedBindingStatement } from "../../../packages/agent/src/remote/binding.ts";
import { authoriseBindingsOfEitherVersion, BindingV2, bindingsV2Sha256, interpretationOf, questionsOf } from "../../../packages/agent/src/remote/binding-v2.ts";
import type { CheckRecord } from "../../../packages/agent/src/remote/check.ts";
import { envelopeProblems } from "../../../packages/agent/src/remote/envelope.ts";
import { signResultEnvelope } from "../../../packages/agent/src/remote/envelope-signing.ts";
import { carryOutProtectedCheck } from "../../../packages/agent/src/remote/protected-check.ts";
import { admitRemoteRun, sha256Hex } from "../../../packages/agent/src/remote/request.ts";

const base = process.env.BASE ?? "http://localhost:3900";
const now = new Date();
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

// ---- the criteria text: three statements, as one document ------------------------
// The first two are the demonstration's own exact statements (NOT YET APPROVED BY THE OWNER as an authoritative
// example). The third is the shop's original requirement, as it stands: it cannot be written as an approved
// check under the present rules, and is not rewritten to fit.
const F1 = "With two Canvas Tote Bags in the cart, the cart subtotal is $49.98.";
const F2 = "With two Canvas Tote Bags in the cart, the cart shows 49 potential loyalty points.";
const O1 = "After a customer's first paid order of $24.99 the loyalty balance is 124 points.";
const criteria = `Shop demonstration statements\n\n${F1}\n\n${F2}\n\n${O1}\n`;
const snapshot = { id: "shop-demonstration-2", content: criteria, sha256: sha256Hex(criteria), approvedBy: "demonstration-stand-in", approvedAt: at(-60) };

// ---- the approved checks ---------------------------------------------------------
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
const points = { path: "/cart", locator: shown("potential-points"), valueKind: "number", unit: "plain" };
const bound = (id: string, text: string, value: string, steps: unknown[], observation: unknown) => {
  const start = criteria.indexOf(text);
  const place = text.lastIndexOf(value);
  // A binding of the second format, as an approver would have signed it: with a time for a page to show its
  // value, with nothing marked as governing the statement besides the statement itself (each stands in a block
  // of its own) and the approver's word that nothing else does, with exactly the questions the engine asks of
  // its wording confirmed, and with the hash of the text the engine renders for it. A stand-in does the
  // approver's part here: nobody has read these and approved them.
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
  bound("cart-subtotal-two-totes", F1, "49.98", [...signIn, ...addTote, see(subtotal, "24.99"), see(points, "24"), ...twoTotes, see(points, "49")], subtotal),
  bound("cart-points-two-totes", F2, "49", [...signIn, ...addTote, see(points, "24"), see(subtotal, "24.99"), ...twoTotes, see(subtotal, "49.98")], points),
];

// ---- a stand-in for the control plane signs: the criteria, and the set of checks --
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
const criteriaApproval = { ...criteriaStatement, signature: signedBy(signedStatement(criteriaStatement)) };
const bindingStatement = { bindingApprovalVersion: 1 as const, ...common, bindingFormatVersion: 2, bindingCount: bindings.length, bindingsSha256: bindingsV2Sha256(bindings), approvedBy: snapshot.approvedBy, approvedAt: at(-30) };
const bindingApproval = { ...bindingStatement, signature: signedBy(signedBindingStatement(bindingStatement)) };

// ---- the engine checks the signatures, and carries out what was approved ---------
// Both of these throw on any refusal: a signature that does not verify ends the script here, with the reasons.
const authorised = authoriseRemoteRun(admitRemoteRun(request, now, { allowLocalTarget: true }), [criteriaApproval], trusted, now);
const sets = authoriseBindingsOfEitherVersion(authorised, { statements: [bindingApproval], bindings }, trusted, now);
const records: CheckRecord[] = [];
const network: string[] = [];
for (const set of sets) {
  for (const binding of set.bindings) {
    const { network: counted, ...record } = await carryOutProtectedCheck({ baseUrl: base, runId: request.runId, binding, criteria });
    records.push(record);
    const unaccounted = counted ? counted["refused-unmarked"] + counted["refused-origin"] + counted["refused-reused"] + counted["refused-upgrade"] + counted["refused-malformed"] : 0;
    network.push(counted ? `let go and forwarded ${counted.forwarded}; refused as unaccounted ${unaccounted}; failed on the way ${counted["upstream-failed"]}` : "no browser was started");
  }
}
const approved = approvedChecksOf(sets, records);

// ---- a result, signed with a key made for this run, and checked as a server would -
const result = Buffer.from(`${JSON.stringify({ demonstration: true, runId: request.runId, approvedChecks: approved }, null, 2)}\n`, "utf8");
const worker = generateKeyPairSync("ed25519");
const dispatched = { runId: request.runId, workspaceId: request.workspaceId, projectId: request.projectId, snapshots: [{ id: snapshot.id, sha256: snapshot.sha256 }], bindingSets: sets.map((set) => ({ snapshotId: set.snapshotId, bindingsSha256: set.bindingsSha256 })) };
const envelope = signResultEnvelope({ ...dispatched, result, evidence: [] }, worker.privateKey);
const stands = envelopeProblems(envelope, { ...dispatched, runKey: worker.publicKey }, result, new Map());
// The same result with what it says of itself turned round, as someone who held it afterwards might: every check
// verified, and to be believed. (The word is put together here so that no file of this repository states it.)
const forged = { demonstration: true, runId: request.runId, approvedChecks: { ...approved, standing: "all-verified", ["trust" + "ed"]: !approved.trusted } };
const alteredResult = Buffer.from(`${JSON.stringify(forged, null, 2)}\n`, "utf8");
if (alteredResult.equals(result)) throw new Error("the altered result is not altered");
const altered = envelopeProblems(envelope, { ...dispatched, runKey: worker.publicKey }, alteredResult, new Map());
// And the unaltered result presented for another run than the one the server dispatched.
const elsewhere = envelopeProblems(envelope, { ...dispatched, runId: crypto.randomUUID(), runKey: worker.publicKey }, result, new Map());

// ---- what is said ------------------------------------------------------------------
const STANDING = { "all-verified": "every approved check was verified", "some-failed": "at least one approved check failed", unverified: "the approved checks do not all say something" };
const covered = new Map(sets.flatMap((set) => set.bindings).map((binding) => [criteria.slice(binding.quote.start, binding.quote.end), binding.id]));
const lines = [
  `Approved checks against the synthetic shop, on the protected path, against ${base}`,
  "",
  "NOT A TRUSTED RESULT. Trusted verdicts are disabled; the keys below were made for this demonstration.",
  "",
  `Signatures: the criteria approval and the statement for ${sets.reduce((sum, set) => sum + set.bindings.length, 0)} approved checks verified against the stand-in key (a key this script made: it shows that the parts fit, not who signed).`,
  "",
  "The criteria text, and what of it an approved check covers:",
  ...[F1, F2, O1].map((text) => `  ${covered.has(text) ? `[covered by ${covered.get(text)}]` : "[NOT COVERED: no approved check; nothing is said about it]"} ${text}`),
  "",
  ...approved.checks.flatMap((check) => [
    `${check.bindingId}: ${check.outcome.toUpperCase()}${check.reason ? ` (${check.reason})` : ""}${check.contradictionSeen ? "; another value than the approved one was seen" : ""}`,
    `   binding ${check.bindingSha256.slice(0, 16)}…; ${network[records.findIndex((record) => record.bindingSha256 === check.bindingSha256)] ?? "not carried out"}`,
  ]),
  "",
  `The approved checks, counted over the signed set: ${approved.counts.verified} verified, ${approved.counts.failed} failed, ${approved.counts.unverified} saying nothing, of ${approved.counts.total}: ${STANDING[approved.standing]}.`,
  `This says of itself: trusted = ${approved.trusted}. "Every approved check verified" would mean exactly that, and not that all criteria hold: see what is not covered above.`,
  "",
  `The result envelope, checked as a server would check it: ${stands.length === 0 ? "stands" : `does not stand (${stands.join("; ")})`}.`,
  `The same envelope with the result altered afterwards: ${altered.length === 0 ? "STANDS (it must not)" : `refused (${altered.join("; ")})`}.`,
  `The same envelope presented for another run: ${elsewhere.length === 0 ? "STANDS (it must not)" : `refused (${elsewhere.join("; ")})`}.`,
  "(The values the envelope is held against here are the script's own. What it shows is that a signed result is refused once it is altered or moved; a server's own stored values are not part of this.)",
];
console.log(lines.join("\n"));
if (stands.length > 0 || altered.length === 0 || elsewhere.length === 0) process.exitCode = 1;
