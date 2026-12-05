/**
 * The approval kit (binding format version 2, stage 5): what a control plane needs to show an approver
 * exactly what this engine will hold a binding to, and nothing that carries a check out. Design:
 * docs/design/BINDING-FORMAT-V2.md, "The approval experience".
 *
 * A control plane does not write these rules a second time. It is handed this module, built into one file by
 * `scripts/build-approval-kit.mts` (which writes where it is told: the file is kept in the control plane's own
 * repository, with the hash this package pins for it), and the engine's vectors to hold its copy to. The
 * engine still renders every binding again and refuses one whose text differs, so a control plane that used
 * anything else would make bindings that are refused, never ones that are wrongly accepted.
 *
 * It also hands on the engine's rules for a check as a whole (`checkProblems`: numbers as each unit spells them,
 * and what a journey must be), so that a control plane does not put before an approver a check the engine will
 * refuse to carry out.
 *
 * And what supports each precondition of a check (`preconditionBases`, with the closed list of bases,
 * `PRECONDITION_BASES`: docs/design/PRECONDITION-SUPPORT.md, approved by the owner on 3 December 2026), so that a
 * control plane shows an approver the bases the engine works out, the figures it flags, and where a person must
 * record a basis, without writing that rule a second time.
 *
 * And the rule a basis a person records is held to (`preconditionsSettled`, with `RECORDED_BASES`, the bases of the
 * list only a person records, and `RECORDED_BASIS_PROBLEMS`, its fixed words), with `approved-setup-state`, which the
 * owner added to the list on 5 December 2026: so that a control plane records a basis under each verification item,
 * and checks it again at import and at start, by the engine's own rule.
 *
 * Nothing here gives a verdict, signs anything or reads a key.
 */
export { BindingV2, bindingV2Problems, bindingV2Sha256, bindingsV2Sha256, BINDING_FORMAT_VERSION_2, confirmationProblems, CONFIRMATION_CODES, FORMAT_2, interpretationOf, questionsOf, TEMPLATE_VERSION, wordsAsked } from "./binding-v2.ts";
export type { ConfirmationCode, Interpretation, Questions, WordsAsked } from "./binding-v2.ts";
export { checkProblems, PRECONDITION_BASES, preconditionBases, preconditionsSettled, RECORDED_BASES, RECORDED_BASIS_PROBLEMS } from "./check-rules.ts";
export type { PreconditionOfStep, PreconditionSettled, PreconditionsSettled, RecordedBasis, RecordedBasisKind } from "./check-rules.ts";
export { SAFEGUARD_VERSION } from "./safeguard.ts";
export { sha256Hex } from "./request.ts";
