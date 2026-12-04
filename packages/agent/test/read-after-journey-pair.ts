// A journey and a check carried out after it (a "read after an approved journey", design Option F, stage 1), as
// a control plane would have them approved: one criteria text of two statements, one binding for each, every
// question the engine asks answered, and the hash of the text the engine renders for each. The read names the
// journey by its id and the hash of the journey's binding. Built with the engine's own functions, for the tests
// of the format, of the runner, of a run and of the kits. Every id, path and value here is made up.
import { BindingV2, bindingV2Sha256, interpretationOf, JOURNEY_ESTABLISHES_STATE, questionsOf } from "../src/remote/binding-v2.ts";
import { sha256Hex } from "../src/remote/request.ts";

export type Raw = Record<string, unknown>;

export const JOURNEY_QUOTE = "100 is the value shown when the journey is done.";
export const READ_QUOTE = "129 is the value read after the journey.";
export const PAIR_CRITERIA = `${JOURNEY_QUOTE}\n\n${READ_QUOTE}\n`;

export type PairOptions = {
  /** Put before every path, so that a stand-in application can hold the pair's pages beside its own. */
  readonly prefix?: string;
  readonly snapshotId?: string;
  readonly journeyId?: string;
  readonly readId?: string;
  readonly criteria?: string;
};

/**
 * Builds the pair. The journey: a fixture of its own, then the count, the balance and the stars seen at nothing, a
 * purchase, and the count seen at one; its value is the balance, 100. The read: no setup of its own, the count seen
 * at one, and its value the stars, 129. `journeyRaw` and `readRaw` hand out each as it would arrive before it is
 * parsed, with a change of the caller's put in, so that a test can make one that breaks a rule.
 */
export function pairOf(options: PairOptions = {}) {
  const prefix = options.prefix ?? "";
  const criteria = options.criteria ?? PAIR_CRITERIA;
  const snapshotId = options.snapshotId ?? "pair-r1";
  const reading = (id: string, unit = "plain") => ({ path: `${prefix}/account`, locator: { by: "testid", value: id }, valueKind: "number", unit });
  const see = (id: string, value: string, unit = "plain") => ({ kind: "see", reading: reading(id, unit), expected: { from: "literal", value } });
  const quote = (text: string) => ({ start: criteria.indexOf(text), end: criteria.indexOf(text) + text.length });
  const common = (): Raw => ({
    formatVersion: 2,
    snapshotId,
    snapshotSha256: sha256Hex(criteria),
    locale: "en-GB",
    timezone: "Europe/London",
    background: [],
    tolerated: [],
    settling: { within: 1, readings: 3 },
    comparison: { operator: "equals" },
    affirmed: "equals-not-bound-not-change",
    governing: { spans: [], nothingElse: "nothing-else-governs" },
    confirmations: [],
    safeguardVersion: 1,
    drawing: { within: 1 },
    templateVersion: 1,
    interpretationSha256: "0".repeat(64),
  });
  const buy = [
    { kind: "open", path: `${prefix}/buy` },
    { kind: "act", path: `${prefix}/buy`, locator: { by: "role", role: "button", name: "Buy" }, expects: { write: "one", method: "POST", path: `${prefix}/purchase` } },
  ];
  const journeyRaw = (change: (binding: Raw) => void = () => {}): Raw => {
    const binding: Raw = {
      ...common(),
      id: options.journeyId ?? "pair-journey",
      quote: quote(JOURNEY_QUOTE),
      setup: { kind: "fixture", method: "POST", path: `${prefix}/fixture`, body: '{"key":"{{key}}"}' },
      steps: [see("count", "0"), see("balance", "0"), see("stars", "0"), ...buy, see("count", "1")],
      observation: reading("balance"),
      expected: { start: 0, end: 3, value: "100" },
    };
    // A copy of its own, so that a change made to it reaches nothing that is shared.
    const own = structuredClone(binding);
    change(own);
    return own;
  };
  /** The read, naming `journey` (by default the journey of the pair as it is sealed) at its binding's hash. */
  const readRaw = (change: (binding: Raw) => void = () => {}, journey: BindingV2 = sealed(journeyRaw(), criteria)): Raw => {
    const binding: Raw = {
      ...common(),
      id: options.readId ?? "pair-read",
      quote: quote(READ_QUOTE),
      setup: { kind: "fresh-browser" },
      steps: [see("count", "1")],
      observation: reading("stars"),
      expected: { start: 0, end: 3, value: "129" },
      after: afterOf(journey),
    };
    const own = structuredClone(binding);
    change(own);
    return own;
  };
  const journey = sealed(journeyRaw(), criteria);
  const read = sealed(readRaw(undefined, journey), criteria);
  return { criteria, snapshotId, reading, see, buy, journeyRaw, readRaw, journey, read };
}

/** What a read carries to name `journey`, with the approver's word about the association. */
export const afterOf = (journey: BindingV2) => ({ bindingId: journey.id, bindingSha256: bindingV2Sha256(journey), affirmed: JOURNEY_ESTABLISHES_STATE });

/**
 * A binding as an approver would have signed it: every question the engine asks of its quote confirmed, and the
 * hash of the text the engine renders for it. Or, where nothing can be rendered or asked, as it is (it is then
 * refused for that, which a test that makes such a binding means).
 */
export function sealed(raw: Raw, criteria: string): BindingV2 {
  const draft = BindingV2.parse(raw);
  const asked = questionsOf(draft, criteria);
  const confirmed = asked.ok ? BindingV2.parse({ ...draft, confirmations: asked.questions }) : draft;
  const rendered = interpretationOf(confirmed, criteria);
  return rendered.ok ? BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 }) : confirmed;
}
