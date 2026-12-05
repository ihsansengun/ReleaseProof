// The cases of the vectors of a check carried out after an approved journey (a "read", the design of a read after an
// approved journey, docs/design/READ-AFTER-JOURNEY.md): a journey, reads that name it (one with a `see` of its own,
// and, since the owner's decision D1 of 5 December 2026, ones that see nothing of their own), and bindings the
// engine refuses. For each binding: its hash, the text the engine renders for its approver and that text's hash, the
// words it is asked, and what the engine's rules say of it by itself and in a set with the journey. A control plane
// that shows an approver something else than the engine renders, or takes what the engine refuses, is held to these.
//
// Every id, path and value here is made up. The words rendered for a binding with `after` may still change without a
// new template version until a control plane carries a kit that knows `after` (TEMPLATE_VERSION's comment); a change
// of them is seen here as a change of this file, made by hand.
import { afterJourneySetProblems, BindingV2, bindingV2Problems, bindingV2Sha256, FORMAT_2, interpretationOf, questionsOf, TEMPLATE_VERSION, wordsAsked } from "../../src/remote/binding-v2.ts";
import { checkProblems, pairProblems } from "../../src/remote/check-rules.ts";
import { SAFEGUARD_VERSION } from "../../src/remote/safeguard.ts";
import { JOURNEY_QUOTE, pairOf, sealed, type Raw } from "../read-after-journey-pair.ts";

/** A read quote that names a condition ("if"): the engine asks whether the steps make it true, and says whose steps those are. */
export const CONDITIONAL_READ_QUOTE = "129 is the value read if the journey is done.";
export const READ_VECTORS_CRITERIA = `${JOURNEY_QUOTE}\n\n129 is the value read after the journey.\n\n${CONDITIONAL_READ_QUOTE}\n`;

export type ReadVector = {
  name: string;
  /** The binding as an approver would have signed it: every question the engine asks confirmed, and the hash of its text. */
  binding: unknown;
  bindingSha256: string;
  questions: unknown;
  /** Where the engine renders a text for it. */
  interpretation?: { text: string; sha256: string };
  wordsAsked: unknown;
  /** The rules of a binding of format version 2 by itself (`bindingV2Problems`), with the criteria text (`FORMAT_2.problems`), and the runner's (`checkProblems`). */
  problems: { binding: string[]; format: string[]; check: string[] };
  /** Of a read: the rules of it and the journey together (`pairProblems`), and of the set of the two (`afterJourneySetProblems`). */
  withJourney?: { pair: string[]; set: string[] };
};

export function readVectors(): { templateVersion: number; safeguardVersion: number; criteria: string; vectors: ReadVector[] } {
  const criteria = READ_VECTORS_CRITERIA;
  const pair = pairOf({ snapshotId: "read-r1", criteria });
  const journey = pair.journey;
  const open = [{ kind: "open", path: "/account" }];
  const conditional = (binding: Raw) => {
    const start = criteria.indexOf(CONDITIONAL_READ_QUOTE);
    binding.quote = { start, end: start + CONDITIONAL_READ_QUOTE.length };
  };
  const cases: [string, BindingV2][] = [
    ["the journey: a fixture, conditions seen, a write, and its own observation", journey],
    ["a read with a see of its own", pair.read],
    ["a read that sees nothing of its own (D1)", sealed(pair.readRaw((binding) => (binding.steps = open)), criteria)],
    ["a read that sees nothing of its own, of a quote that names a condition", sealed(pair.readRaw((binding) => (conditional(binding), (binding.steps = open))), criteria)],
    ["a read with a see of its own, of a quote that names a condition", sealed(pair.readRaw(conditional), criteria)],
    ["refused: a check not carried out after a journey that sees nothing", sealed(pair.readRaw((binding) => (delete binding.after, (binding.steps = open), (binding.id = "plain-read"))), criteria)],
    ["refused with its journey: a read that sees nothing, of the journey's own place", sealed(pair.readRaw((binding) => ((binding.steps = open), (binding.observation = pair.reading("balance")))), criteria)],
    ["refused with its journey: a read that sees nothing, of a place the journey did not see before its write", sealed(pair.readRaw((binding) => ((binding.steps = open), (binding.observation = pair.reading("level")))), criteria)],
  ];
  const vectors = cases.map(([name, binding]): ReadVector => {
    const rendered = interpretationOf(binding, criteria);
    return {
      name,
      binding,
      bindingSha256: bindingV2Sha256(binding),
      questions: questionsOf(binding, criteria),
      ...(rendered.ok ? { interpretation: { text: rendered.text, sha256: rendered.sha256 } } : {}),
      wordsAsked: wordsAsked(binding),
      problems: { binding: bindingV2Problems(binding), format: FORMAT_2.problems(binding, criteria), check: checkProblems(binding) },
      ...(binding.after === undefined ? {} : { withJourney: { pair: pairProblems(binding, journey), set: afterJourneySetProblems([journey, binding]) } }),
    };
  });
  return { templateVersion: TEMPLATE_VERSION, safeguardVersion: SAFEGUARD_VERSION, criteria, vectors };
}

/** The file of the vectors: of a template and a safeguard version, as the approval vectors' is. */
export const READ_VECTORS_FILE = `read-after-journey-t${TEMPLATE_VERSION}-s${SAFEGUARD_VERSION}.json`;

export const readVectorsText = () => `${JSON.stringify(readVectors(), null, 2)}\n`;
