/**
 * The issuer kit: what a control plane needs to write the exact texts this engine verifies for a run, and to
 * ask the engine's own acceptance of what it is about to hand out, before it hands it out. Design:
 * docs/design/TRUSTED-BINDING.md, "The issuer kit".
 *
 * A control plane does not write the signed texts or the acceptance a second time. It is handed this module,
 * built into one file by `scripts/build-issuer-kit.mts` (which writes where it is told: the file is kept in the
 * control plane's own repository, with the hash this package pins for it), and the engine's vectors to hold its
 * copy to. The engine still checks every statement again when a run is started, so a control plane that used
 * anything else would issue statements that are refused, never ones that are wrongly accepted.
 *
 * NOTHING HERE SIGNS, AND NOTHING HERE READS A PRIVATE KEY OR A FILE. The control plane signs the texts with
 * its own key in its own code: Ed25519 over the text as UTF-8, the signature written in base64url. The kit is
 * given the PUBLIC half only, as the keys file of a worker would hold it, and verifies with it. It keeps no
 * ledger and claims no run: `checkIssued` may be asked any number of times.
 *
 * What it hands on:
 *   - the request: `RemoteRunRequest` (its shape for a target that is not this machine), `REMOTE_REQUEST_VERSION`,
 *     and `sha256Hex` for the hash of a snapshot's text;
 *   - the criteria approval: `Approval`, `APPROVAL_VERSION`, `scopeSha256`, and `signedStatement`, the text signed;
 *   - the statement for a set of approved checks: `BindingApproval`, `BINDING_APPROVAL_VERSION`, and
 *     `signedBindingStatement`, the text signed. One statement layout serves every binding format: a set of
 *     format version 2 is named by `bindingFormatVersion: BINDING_FORMAT_VERSION_2` and by `bindingsV2Sha256`
 *     of its bindings, each read by `BindingV2`;
 *   - `checkIssued`, below.
 *
 * Two things the built file leaves outside itself, which the hash of its bytes therefore does not hold: the
 * schema library (zod; built and tested with 4.6.7, as the other kits) and the runtime (Node 20 or later: it
 * uses `node:crypto` and the global `Buffer`).
 *
 * It is used by no run and by no source file of the engine.
 */
import { z } from "zod";
import { authoriseRemoteRun, trustedKeysOf, unexpected, type ExpectedRun, type TrustedKeys } from "./authority.ts";
import { authoriseBindingsOfEitherVersion } from "./binding-v2.ts";
import { admitRemoteRun, readableTime, RemoteRequestRefused } from "./request.ts";

export { Approval, APPROVAL_VERSION, scopeSha256, signedStatement } from "./authority.ts";
export { BindingApproval, BINDING_APPROVAL_VERSION, signedBindingStatement } from "./binding.ts";
export { BINDING_FORMAT_VERSION_2, BindingV2, bindingsV2Sha256 } from "./binding-v2.ts";
export { REMOTE_REQUEST_VERSION, RemoteRunRequest, sha256Hex } from "./request.ts";

/** What `checkIssued` is handed: everything a worker's engine would be handed for the run, and the one public key. */
export type IssuedForCheck = {
  /** The request, as it would be written to the worker's request file. */
  request: unknown;
  /** The criteria approvals: a list, as the worker's approvals file would hold it. */
  approvals: unknown;
  /** The approved checks: `{ statements, bindings }`, as the worker's file of them would hold it. */
  approvedChecks: unknown;
  /** The id the statements name their key by, and that key's public half in PEM form: one entry of a keys file. */
  keyId: unknown;
  publicKeyPem: unknown;
  /** The time the statements are checked at. */
  now: unknown;
  /** True only where the worker's engine will be told to allow a target on its own machine. */
  allowLocalTarget: unknown;
  /**
   * The run the control plane means to dispatch, if it says so: the engine's caller names the run it asked for
   * (`--expect-run` and its fellows), and a request for another is refused. Left out, that is not asked here.
   */
  expected?: unknown;
};
export type IssuedFinding = { ok: true } | { ok: false; reasons: string[] };

/** Fixed words for what is refused before the engine's own checks are reached. Nothing handed in is in them. */
export const ISSUER_REFUSALS = {
  input: "what was handed in is not a request, its approvals, its approved checks, a key, a time and a yes or no to a target on this machine",
  key: "the key is not one entry of a keys file: a key id and a public key in PEM form",
  now: "the time now cannot be read, so nothing can be checked",
  noChecks: "no approved checks were handed in: this check is of a run that is handed them",
  expected: "the run that is expected is not named by three ids",
  unknown: "the check could not be completed, and nothing is taken as accepted",
} as const;

const Expected = z.strictObject({ runId: z.uuid(), workspaceId: z.uuid(), projectId: z.uuid() });

/**
 * The engine's own acceptance of what a control plane is about to hand a worker, in the sequence the
 * `run-remote` command applies it: the request is admitted (`admitRemoteRun`), it is the run that was asked
 * for (`unexpected`, where `expected` is given), every snapshot has a criteria approval that verifies and fits
 * (`authoriseRemoteRun`), and the statements for the approved checks verify and cover exactly the bindings
 * beside them (`authoriseBindingsOfEitherVersion`).
 *
 * It answers, and never throws, whatever it is handed. On a refusal it gives the engine's reasons as the
 * engine words them; they can quote what was handed in, as the engine's own refusals can.
 *
 * What a yes does NOT say:
 *   - that the run will start: a run starts once, and that is the worker's ledger, which is not asked here;
 *   - that the worker trusts this key: that is the worker's own keys file;
 *   - that any check will be carried out or will pass: the check runner holds each binding to its rules again
 *     and needs a browser. Nothing here makes a verdict trusted.
 * And, unlike the engine, it refuses where no approved checks are handed in at all (the engine takes such a run
 * as one with none): a control plane that asks this means to hand some out.
 */
export function checkIssued(input: IssuedForCheck): IssuedFinding {
  try {
    if (typeof input !== "object" || input === null) return { ok: false, reasons: [ISSUER_REFUSALS.input] };
    const { request, approvals, approvedChecks, keyId, publicKeyPem, now, allowLocalTarget, expected } = input;
    // Whether a target on this machine is allowed is said in so many words, or nothing is checked.
    if (typeof allowLocalTarget !== "boolean") return { ok: false, reasons: [ISSUER_REFUSALS.input] };
    let trusted: TrustedKeys;
    try {
      trusted = trustedKeysOf({ keys: [{ keyId, publicKeyPem }] });
    } catch (error) {
      // The engine's own sentence where it has one (it names the key id, which by then is plain characters).
      return { ok: false, reasons: [error instanceof Error && !(error instanceof z.ZodError) && /^Trusted key "[A-Za-z0-9._-]{1,100}" /.test(error.message) ? error.message : ISSUER_REFUSALS.key] };
    }
    let named: ExpectedRun | undefined;
    if (expected !== undefined) {
      const parsed = Expected.safeParse(expected);
      if (!parsed.success) return { ok: false, reasons: [ISSUER_REFUSALS.expected] };
      named = parsed.data;
    }
    if (approvedChecks === undefined) return { ok: false, reasons: [ISSUER_REFUSALS.noChecks] };
    // The time is the caller's to say. Left out, the engine would read its own clock; a text or a number is not
    // a date, and is not made into one here.
    if (!(now instanceof Date) || readableTime(now) === undefined) return { ok: false, reasons: [ISSUER_REFUSALS.now] };
    const admitted = admitRemoteRun(request, now, { allowLocalTarget });
    if (named !== undefined) {
      const mismatch = unexpected(admitted, named);
      if (mismatch.length > 0) throw new RemoteRequestRefused(mismatch);
    }
    const authorised = authoriseRemoteRun(admitted, approvals, trusted, now);
    authoriseBindingsOfEitherVersion(authorised, approvedChecks, trusted, now);
    return { ok: true };
  } catch (error) {
    if (error instanceof RemoteRequestRefused && error.reasons.length > 0) return { ok: false, reasons: [...error.reasons] };
    return { ok: false, reasons: [ISSUER_REFUSALS.unknown] };
  }
}
