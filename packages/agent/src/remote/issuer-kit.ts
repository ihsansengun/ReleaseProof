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
import { admitRemoteRun, readableTime, RemoteRequestRefused, unsupported } from "./request.ts";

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
  written: "the request, its approvals or its approved checks cannot be written as JSON, so they are not what a worker would be handed",
  expected: "the run that is expected is not named by three ids",
  unknown: "the check could not be completed, and nothing is taken as accepted",
} as const;

const Expected = z.strictObject({ runId: z.uuid(), workspaceId: z.uuid(), projectId: z.uuid() });

/** What a file would hold of this, read back: a worker is handed files, not the objects a control plane built them from. */
function asWritten(value: unknown): { read: unknown } | undefined {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? { read: JSON.parse(text) as unknown } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The engine's own acceptance of what a control plane is about to hand a worker: every check the `run-remote`
 * command makes of a request, its approvals and its approved checks before the run is claimed, in the command's
 * sequence. The request is admitted (`admitRemoteRun`); it asks nothing this engine cannot yet do
 * (`unsupported`); every snapshot has a criteria approval that verifies and fits (`authoriseRemoteRun`); the
 * statements for the approved checks verify and cover exactly the bindings beside them
 * (`authoriseBindingsOfEitherVersion`); and it is the run that was asked for (`unexpected`, where `expected` is
 * given). The first of these that refuses is the one whose reasons are given, as with the command.
 *
 * Before any of that, what is wrong with what the kit itself was handed is said in fixed words
 * (`ISSUER_REFUSALS`): the switch, the key, the expected run, the time, approved checks that are absent. The
 * command says such things in another sequence and in other words, since it reads them from its own flags.
 *
 * What is checked is what would be written: the request, the approvals and the approved checks are each
 * written as JSON and read back, and the engine is asked about what was read. The time is read once, and
 * every check is made at that one time.
 *
 * It answers, and never throws, whatever it is handed. On a refusal it gives the engine's reasons as the
 * engine words them; they can quote what was handed in, as the engine's own refusals can.
 *
 * What a yes does NOT say:
 *   - that the run will start: a run starts once, and that is the worker's ledger, which is not asked here;
 *   - that the worker trusts this key: that is the worker's own keys file;
 *   - that the statements will still stand when the worker checks them: they may have expired by then, and
 *     on a worker whose clock is behind this one they may read as dated in the future;
 *   - that the request names the run that was dispatched, where `expected` is left out: the engine's caller
 *     always names the run it asked for, and a control plane that asks this should too;
 *   - that a target on the worker's own machine will be allowed: `allowLocalTarget` is the caller's word
 *     about how the worker's engine will be started;
 *   - anything of what the worker brings itself: its recording, its manifest, its output directory;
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
      let said: string | undefined;
      try {
        if (error instanceof Error && !(error instanceof z.ZodError) && typeof error.message === "string" && /^Trusted key "[A-Za-z0-9._-]{1,100}" [A-Za-z0-9 ]{1,80}\.$/.test(error.message)) said = error.message;
      } catch {
        said = undefined;
      }
      return { ok: false, reasons: [said ?? ISSUER_REFUSALS.key] };
    }
    let named: ExpectedRun | undefined;
    if (expected !== undefined) {
      const parsed = Expected.safeParse(expected);
      if (!parsed.success) return { ok: false, reasons: [ISSUER_REFUSALS.expected] };
      named = parsed.data;
    }
    // The time is the caller's to say. Left out, the engine would read its own clock; a text or a number is not
    // a date, and is not made into one here. It is read once, by the standard way of reading a date, and every
    // check below is made at that one time, whatever the value handed in would answer if it were asked again.
    const time = now instanceof Date ? readableTime(now) : undefined;
    if (time === undefined) return { ok: false, reasons: [ISSUER_REFUSALS.now] };
    const at = new Date(time);
    if (approvedChecks === undefined) return { ok: false, reasons: [ISSUER_REFUSALS.noChecks] };
    const written = [asWritten(request), asWritten(approvals), asWritten(approvedChecks)];
    if (written.some((one) => one === undefined)) return { ok: false, reasons: [ISSUER_REFUSALS.written] };
    const [requestRead, approvalsRead, checksRead] = written.map((one) => one!.read);
    const admitted = admitRemoteRun(requestRead, at, { allowLocalTarget });
    const cannot = unsupported(admitted);
    if (cannot.length > 0) throw new RemoteRequestRefused(cannot);
    const authorised = authoriseRemoteRun(admitted, approvalsRead, trusted, at);
    authoriseBindingsOfEitherVersion(authorised, checksRead, trusted, at);
    if (named !== undefined) {
      const mismatch = unexpected(admitted, named);
      if (mismatch.length > 0) throw new RemoteRequestRefused(mismatch);
    }
    return { ok: true };
  } catch (error) {
    // Whatever was thrown is asked nothing that it could answer by throwing again: if it does, the fixed words.
    let reasons: string[] | undefined;
    try {
      if (error instanceof RemoteRequestRefused) {
        const given: unknown = error.reasons;
        if (Array.isArray(given) && given.length > 0 && given.every((reason) => typeof reason === "string")) reasons = [...(given as string[])];
      }
    } catch {
      reasons = undefined;
    }
    return { ok: false, reasons: reasons ?? [ISSUER_REFUSALS.unknown] };
  }
}
