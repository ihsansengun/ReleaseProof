// The cases of the approval vectors (binding format version 2, stage 5): for a criteria text and a draft binding,
// the questions the engine asks or the reasons it refuses to ask any, the text it renders for the approver, that
// text's hash and the binding's own hash. Design: docs/design/BINDING-FORMAT-V2.md, "The approval experience".
//
// A control plane that shows an approver something else than the engine renders makes bindings the engine refuses.
// These are what its renderer is held to. A change of any expected value here is a change of the wording or of the
// safeguard, and so a new template or safeguard version: never a correction made in place.
import { BindingV2, bindingV2Sha256, interpretationOf, questionsOf, TEMPLATE_VERSION } from "../../src/remote/binding-v2.ts";
import { SAFEGUARD_VERSION } from "../../src/remote/safeguard.ts";
import { sha256Hex } from "../../src/remote/request.ts";

type Case = {
  name: string;
  lines: string[];
  quoted: string;
  value: string;
  governing?: string[];
  drawing?: number;
  unit?: "plain" | "currency-units" | "currency-hundredths";
  /** The fuller journey: an element found by its role, a fixture, every kind of step, and what is not counted or is tolerated. */
  full?: true;
  /** Where the value is taken to begin within the quote, if not where it first stands. */
  valueAt?: number;
};
const FILLER = Array.from({ length: 45 }, () => "Another line of plain text that says little.");

const CASES: Case[] = [
  { name: "an equality and nothing else: no question", lines: ["The balance is 100."], quoted: "The balance is 100.", value: "100" },
  { name: "a negative whole number, after other text", lines: ["Terms.", "", "The adjustment shown is -12 exactly."], quoted: "The adjustment shown is -12 exactly.", value: "-12" },
  { name: "money in whole units, written with two decimals", lines: ["The subtotal shown is 49.98."], quoted: "The subtotal shown is 49.98.", value: "49.98", unit: "currency-units" },
  { name: "money in hundredths of the unit", lines: ["The amount charged is 4998."], quoted: "The amount charged is 4998.", value: "4998", unit: "currency-hundredths" },
  { name: "an item of a list under a heading, the heading marked: one question, whether the item is the whole statement", lines: ["# Summary", "", "- After one purchase the balance is 100.", "- Other."], quoted: "- After one purchase the balance is 100.", value: "100", governing: ["# Summary"] },
  { name: "a condition in the quote and the word per in a marked heading: two questions", lines: ["# Balance per tier", "", "If the member is gold the balance is 100."], quoted: "If the member is gold the balance is 100.", value: "100", governing: ["# Balance per tier"] },
  { name: "conditions in the quote and in two marked blocks: six questions", lines: ["# Balance per tier", "", "If gold, by tier:", "", "Gold.", "For every member, if active, the balance is 100."], quoted: "For every member, if active, the balance is 100.", value: "100", governing: ["# Balance per tier", "If gold, by tier:"] },
  { name: "the fuller journey: a fixture, every kind of step, a value seen from the quote, an element found by its role", lines: ["With 20 shown first, after one act the balance is 100."], quoted: "With 20 shown first, after one act the balance is 100.", value: "100", full: true },
  { name: "a quote of two lines", lines: ["After one act", "the balance is 100."], quoted: "After one act\nthe balance is 100.", value: "100" },
  { name: "the word per directly after the value: one question, whether it is a rate", lines: ["The balance is 100 per month."], quoted: "The balance is 100 per month.", value: "100" },
  { name: "the longest drawing time", lines: ["The balance is 100."], quoted: "The balance is 100.", value: "100", drawing: 60 },
  { name: "refused: a bound", lines: ["The balance is at least 100."], quoted: "The balance is at least 100.", value: "100" },
  { name: "refused: a bound and a negation in the line above, in the quote's block", lines: ["No more than this:", "The balance is 100."], quoted: "The balance is 100.", value: "100" },
  { name: "refused: a negation in what is marked", lines: ["# Never shown", "", "The balance is 100."], quoted: "The balance is 100.", value: "100", governing: ["# Never shown"] },
  { name: "refused: emphasis is not plain text", lines: ["The balance is **100**."], quoted: "The balance is **100**.", value: "100" },
  { name: "refused: a list with a line that is no item", lines: ["- The balance is 100.", "unless told otherwise"], quoted: "- The balance is 100.", value: "100" },
  { name: "refused: markup anywhere in the criteria text", lines: ["The balance is 100.", "", "<details>", "", "Other."], quoted: "The balance is 100.", value: "100" },
  { name: "refused: a hyphen touching a digit", lines: ["The balance for tier-2 is 100."], quoted: "The balance for tier-2 is 100.", value: "100" },
  { name: "refused: two numbers as a range", lines: ["The balance is 100 to 200."], quoted: "The balance is 100 to 200.", value: "100" },
  { name: "refused: a change", lines: ["The balance increases to 100."], quoted: "The balance increases to 100.", value: "100" },
  { name: "refused: something that holds only sometimes", lines: ["The balance is usually 100."], quoted: "The balance is usually 100.", value: "100" },
  { name: "refused: an otherwise, which is read as a negation too", lines: ["The balance is 100, otherwise it is hidden."], quoted: "The balance is 100, otherwise it is hidden.", value: "100" },
  { name: "refused: a word beside the value that makes it an addition", lines: ["The balance is another 100."], quoted: "The balance is another 100.", value: "100" },
  { name: "refused: a quote that is not whole lines", lines: ["The balance is 100."], quoted: "balance is 100.", value: "100" },
  { name: "refused: a value that is part of a number", lines: ["The balance is 1100."], quoted: "The balance is 1100.", value: "100" },
  { name: "refused: a value that is the second half of a decimal", lines: ["The balance is 7.100 in all."], quoted: "The balance is 7.100 in all.", value: "100" },
  { name: "refused: what is marked is not whole lines", lines: ["# Summary of it", "", "The balance is 100."], quoted: "The balance is 100.", value: "100", governing: ["# Summary"] },
  { name: "refused: more text around the quote than can be shown", lines: [...FILLER, "The balance is 100."], quoted: "The balance is 100.", value: "100" },
  { name: "refused: what is marked stands in the quote's block", lines: ["Above.", "The balance is 100."], quoted: "The balance is 100.", value: "100", governing: ["Above."] },
];

const READING = { path: "/account", locator: { by: "testid", value: "balance" }, valueKind: "number", unit: "plain" };

export type ApprovalVector = {
  name: string;
  criteria: string;
  /** The draft: no confirmation, and nothing yet for the hash of its text. */
  draft: unknown;
  questions: { ok: true; questions: { code: string; start: number; end: number }[] } | { ok: false; refusals: string[] };
  /** Only where questions are asked: of the draft with exactly those questions as its confirmations. */
  interpretation?: { text: string; sha256: string };
  /** Only with an interpretation: the hash of the binding that carries those confirmations and that text's hash. */
  bindingSha256?: string;
};

export function approvalVectors(): { templateVersion: number; safeguardVersion: number; vectors: ApprovalVector[] } {
  const vectors = CASES.map((given): ApprovalVector => {
    const criteria = `${given.lines.join("\n")}\n`;
    const start = criteria.indexOf(given.quoted);
    const at = given.valueAt ?? given.quoted.indexOf(given.value);
    if (start < 0 || at < 0) throw new Error(given.name);
    const draft = BindingV2.parse({
      formatVersion: 2,
      id: "the-balance",
      snapshotId: "T-1",
      snapshotSha256: sha256Hex(criteria),
      quote: { start, end: start + given.quoted.length },
      locale: "en-GB",
      timezone: "Europe/London",
      background: given.full ? [{ method: "GET", path: "/status" }] : [],
      tolerated: given.full ? [{ method: "GET", path: "/missing", status: 404 }] : [],
      settling: given.full ? { within: 120, readings: 10 } : { within: 5, readings: 3 },
      setup: given.full ? { kind: "fixture", method: "POST", path: "/fixtures/members", body: '{"key":"{{key}}"}' } : { kind: "fresh-browser" },
      steps: given.full
        ? [
            { kind: "open", path: "/start" },
            { kind: "fill", path: "/start", locator: { by: "role", role: "textbox", name: "Member" }, value: { from: "fixture", field: "name" } },
            { kind: "fill", path: "/start", locator: { by: "testid", value: "note" }, value: { from: "literal", text: "a note" } },
            { kind: "see", reading: { ...READING, path: "/start" }, expected: { from: "quote", start: given.quoted.indexOf("20"), end: given.quoted.indexOf("20") + 2, value: "20" } },
            { kind: "act", path: "/start", locator: { by: "role", role: "button", name: "Go on" }, expects: { write: "one", method: "POST", path: "/acts" } },
            { kind: "act", path: "/start", locator: { by: "role", role: "link", name: "Summary" }, expects: { write: "none" } },
          ]
        : [{ kind: "see", reading: { ...READING, path: "/start" }, expected: { from: "literal", value: "0" } }],
      observation: given.full ? { path: "/account", locator: { by: "role", role: "status", name: "Balance" }, valueKind: "number", unit: "plain" } : { ...READING, unit: given.unit ?? "plain" },
      expected: { start: at, end: at + given.value.length, value: given.value },
      comparison: { operator: "equals" },
      affirmed: "equals-not-bound-not-change",
      governing: { spans: (given.governing ?? []).map((text) => ({ start: criteria.indexOf(text), end: criteria.indexOf(text) + text.length })), nothingElse: "nothing-else-governs" },
      confirmations: [],
      safeguardVersion: SAFEGUARD_VERSION,
      drawing: { within: given.drawing ?? 2 },
      templateVersion: TEMPLATE_VERSION,
      interpretationSha256: "0".repeat(64),
    });
    const questions = questionsOf(draft, criteria);
    if (!questions.ok) return { name: given.name, criteria, draft, questions };
    const confirmed = BindingV2.parse({ ...draft, confirmations: questions.questions });
    const rendered = interpretationOf(confirmed, criteria);
    if (!rendered.ok) throw new Error(`${given.name}: ${rendered.refusal}`);
    // What a draft's own shape gets wrong is not a vector of what is asked: a case here must be a binding that stands.
    const whole = BindingV2.parse({ ...confirmed, interpretationSha256: rendered.sha256 });
    return { name: given.name, criteria, draft, questions, interpretation: { text: rendered.text, sha256: rendered.sha256 }, bindingSha256: bindingV2Sha256(whole) };
  });
  return { templateVersion: TEMPLATE_VERSION, safeguardVersion: SAFEGUARD_VERSION, vectors };
}

/** The file of a pair of versions: neither changes without the name changing. */
export const approvalVectorsFile = (templateVersion: number, safeguardVersion: number) => `approval-t${templateVersion}-s${safeguardVersion}.json`;

export const approvalVectorsText = () => `${JSON.stringify(approvalVectors(), null, 2)}\n`;
