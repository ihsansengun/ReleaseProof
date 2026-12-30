// What a test tries of each item of its checklist, written down as it goes: the separate rules an item holds, and for
// each rule the cases that were tried or are to be, with what should happen and what did.
//
// An item can be answered after one look at one part of it, and one part that fails settles the answer. This list is
// what shows the rest: finish waits for it (`agent/core.ts`), and the report says what was not tried. The agent fills
// it. Code gives the ids, holds that a result rests on a view, and never judges whether a case was a telling one.
// Nothing here changes an answer. No browser and no model in this file.
import type { Brief } from "./brief.ts";
import type { View } from "./views.ts";

/** The most rules an agent may add to one item: what the site states about itself, and the item rests on. */
export const MOST_ADDED = 8;
/** The most cases of one rule. */
export const MOST_CASES = 4;
/** The most cases in all. The first of a rule is always taken, so that no rule is left untried for this. */
export const MOST_CASES_IN_ALL = 40;
/** The most of them that finish names at once. */
const MOST_NAMED = 12;
/** How long the words of a rule and of a case may be in the report. */
const [RULE_MOST, TRY_MOST, SAW_MOST] = [600, 300, 600];

export const SOURCES = ["instructions", "site", "working order"] as const;
export type Case = {
  id: string;
  /** What the agent did, or would have. */
  tried: string;
  /** What should then happen, and what says so: the instructions, the site itself, or plain working order. */
  expected: string;
  from: (typeof SOURCES)[number];
  /** The agent marked it as one that sends something that changes the site. */
  sends?: true;
  /** "to try" only while the test goes on: at its end such a case is "not tried". */
  result: "to try" | "as expected" | "problem" | "not tried";
  /** What the agent saw, or why it was not tried. */
  saw?: string;
  /** The findings that record the problem. */
  findings?: number[];
  /** The step, and the device, of the view the result rests on. */
  step?: number;
  device?: string;
};
export type Rule = {
  id: string;
  /** The item it is of. */
  checkId: string;
  text: string;
  /** Read from the instructions before the test began, or added by the agent as something the site states. */
  from: "instructions" | "site";
  cases: Case[];
  /** Why it was not tried, or in one case only. Absent where nothing was said. */
  why?: string;
};

/** One entry as the agent sends it, its words already as a record keeps them. */
export type Entry = {
  rule: string;
  newRule?: string;
  case?: string;
  try?: string;
  expect?: string;
  from?: Case["from"];
  sends?: boolean;
  result?: "to_try" | "as_expected" | "problem" | "not_tried";
  saw?: string;
  /** The view it names, where there is one. */
  view?: View;
  /** Those of the findings it names that there are. */
  findings: number[];
};

const wasTried = ({ result }: Case): boolean => result === "as expected" || result === "problem";
export const isTried = ({ cases }: Pick<Rule, "cases">): boolean => cases.some(wasTried);
/** A case that is still to be tried, or whose problem no finding records. */
const isOpen = ({ result, findings }: Case): boolean => result === "to try" || (result === "problem" && !findings?.length);
/** The id of the nth case of a rule, counted from 0: c2.1a, and after c2.1z comes c2.1aa. */
const caseId = (rule: string, nth: number): string => `${rule}${nth < 26 ? "" : String.fromCharCode(96 + Math.floor(nth / 26))}${String.fromCharCode(97 + (nth % 26))}`;
/** A rule nobody has tried, and nobody has said why. */
const isUntouched = ({ cases, why }: Rule): boolean => why === undefined && cases.every(({ result }) => result === "to try");

export class Cases {
  readonly rules: Rule[];
  /** The last view there was when a case was written down, by the case's id: what it is said to have shown was seen after that. */
  private readonly writtenAt = new Map<string, number>();

  constructor({ checks, rules = [] }: Pick<Brief, "checks" | "rules">) {
    this.rules = checks.flatMap(({ id, text }) => {
      const own = rules.filter((rule) => rule.checkId === id).map((rule) => rule.text);
      // An item that was read as saying one thing is that one rule.
      return (own.length > 0 ? own : [text]).map((words, index): Rule => ({ id: `${id}.${index + 1}`, checkId: id, text: words, from: "instructions", cases: [] }));
    });
  }

  /** The rules of an item. */
  of(checkId: string): Rule[] {
    return this.rules.filter((rule) => rule.checkId === checkId);
  }

  /** Those of an item with several that nobody has tried, and nobody has said why. */
  untouched(checkId: string): Rule[] {
    const rules = this.of(checkId);
    return rules.length < 2 ? [] : rules.filter(isUntouched);
  }

  /**
   * Takes one entry. Gives the id of what was written down, and what of the entry was not, with why. `latest`: the
   * number of the last view so far.
   */
  take(entry: Entry, latest: number): { id?: string; not?: string } {
    if (entry.case) {
      const named = entry.case.trim().toLowerCase();
      const one = this.rules.flatMap(({ cases }) => cases).find(({ id }) => id === named);
      if (!one) return { not: "there is no case by the id you gave" };
      const { id, not } = this.settle(one, entry, this.writtenAt.get(one.id)!);
      return not === undefined ? { id } : { not };
    }
    const named = entry.rule.trim().toLowerCase();
    let rule = this.rules.find(({ id }) => id === named);
    const checkId = rule?.checkId ?? this.rules.find((one) => one.checkId === named)?.checkId;
    if (checkId === undefined) return { not: "there is no rule or item by the id you gave" };
    const own = this.of(checkId);
    if (entry.newRule) {
      rule = own.find(({ text }) => text === entry.newRule);
      if (!rule) {
        if (own.filter(({ from }) => from === "site").length >= MOST_ADDED) return { not: `${checkId} has the ${MOST_ADDED} rules that may be added to one item` };
        rule = { id: `${checkId}.${own.length + 1}`, checkId, text: entry.newRule, from: "site", cases: [] };
        this.rules.splice(this.rules.indexOf(own.at(-1)!) + 1, 0, rule);
      }
    } else rule ??= own.length === 1 ? own[0] : undefined;
    if (!rule) return { not: `${checkId} holds several rules: name the one it is of (${own.map(({ id }) => id).join(", ")})` };
    if (!entry.try) {
      // Of the rule itself: why nobody tries it, or why one case is enough. What was still to be tried of it is not, then.
      if (entry.result === "not_tried" && entry.saw) {
        rule.why = entry.saw;
        for (const one of rule.cases) if (one.result === "to try") Object.assign(one, { result: "not tried", saw: entry.saw });
      } else if (entry.result !== undefined || !entry.newRule) return { not: `${rule.id}: say what you try, or why it is not tried` };
      return { id: rule.id };
    }
    if (!entry.expect || !entry.from) return { not: `${rule.id}: say what should then happen, and what says so` };
    if (rule.cases.length >= MOST_CASES) return { not: `${rule.id} has its ${MOST_CASES} cases` };
    if (rule.cases.length > 0 && this.rules.reduce((sum, { cases }) => sum + cases.length, 0) >= MOST_CASES_IN_ALL) return { not: `this test has its ${MOST_CASES_IN_ALL} cases: only a rule with none yet is given one` };
    const one: Case = { id: caseId(rule.id, rule.cases.length), tried: entry.try, expected: entry.expect, from: entry.from, ...(entry.sends ? { sends: true as const } : {}), result: "to try" };
    rule.cases.push(one);
    this.writtenAt.set(one.id, latest);
    // Something the agent has already seen is written down with its result: any view it had may show it.
    return this.settle(one, entry, 0);
  }

  /** Gives a case the result an entry has for it. It rests on a view after `from`, and one that was not tried on a reason. */
  private settle(one: Case, { result, saw, view, findings }: Entry, from: number): { id: string; not?: string } {
    const { id } = one;
    // A problem written down before the finding that records it: its number is taken by itself.
    if (one.result === "problem" && findings.length > 0 && !view && (result ?? "problem") === "problem") {
      one.findings = findings;
      return { id };
    }
    if (result === undefined || result === "to_try") return { id };
    if (!saw) return { id, not: `the result of ${id}: say ${result === "not_tried" ? "why it was not tried" : "what you saw"}` };
    if (result === "not_tried") {
      one.result = "not tried";
      one.saw = saw;
      return { id };
    }
    if (!view) return { id, not: `the result of ${id}: name the view that shows it` };
    if (view.number <= from) return { id, not: `the result of ${id}: view ${view.number} is from before the case was written down. Try it, and name a view of what came of it` };
    Object.assign(one, { result: result === "problem" ? "problem" : "as expected", saw, step: view.step, device: view.device });
    if (findings.length > 0) one.findings = findings;
    else if (result !== "problem") delete one.findings;
    return { id };
  }

  /** Closes the open cases that send something, where nothing more is sent, with the reason. Gives their ids. */
  closeSending(why: string): string[] {
    const open = this.rules.flatMap(({ cases }) => cases.filter((one) => one.sends && one.result === "to try"));
    for (const one of open) Object.assign(one, { result: "not tried", saw: why });
    return open.map(({ id }) => id);
  }

  /** How much of the list is settled so far: more of it than before means that the agent went on. */
  settled(): number {
    return this.rules.reduce((sum, { cases, why }) => sum + (why === undefined ? 0 : 1) + cases.filter(({ result }) => result !== "to try").length + cases.filter(({ findings }) => findings).length, 0);
  }

  /** What finish waits for, in words for the agent, or undefined for nothing. `quoted`: puts words of a rule or a case in quotes, cut to a length. */
  open(quoted: (words: string, most: number) => string): string | undefined {
    const untouched = this.rules.filter((rule) => rule.cases.length === 0 && rule.why === undefined);
    const cases = this.rules.flatMap((rule) => rule.cases.filter(isOpen));
    const once = this.rules.filter((rule) => rule.cases.length === 1 && rule.why === undefined && wasTried(rule.cases[0]!));
    const list = (some: readonly { id: string; words: string }[]): string => `${some.slice(0, MOST_NAMED).map(({ id, words }) => `${id} ${quoted(words, 80)}`).join("; ")}${some.length > MOST_NAMED ? `; and ${some.length - MOST_NAMED} more` : ""}`;
    const toTry = [...untouched.map(({ id, text }) => ({ id, words: text })), ...cases.filter(({ result }) => result === "to try").map(({ id, tried }) => ({ id, words: tried }))];
    const unnamed = cases.filter(({ result }) => result === "problem").map(({ id }) => id);
    const parts = [
      toTry.length > 0 ? `Not tried yet: ${list(toTry)}. Try each, or close it as not_tried and say why. Begin with rules that nobody has tried at all.` : "",
      once.length > 0 ? `Tried in one case only: ${list(once.map(({ id, text }) => ({ id, words: text })))}. Try the case most likely to show a fault, or give the rule not_tried with no case, and say why no other makes sense.` : "",
      unnamed.length > 0 ? `A problem that no finding is named for: ${unnamed.join(", ")}. Record it with report_finding, and give the case its number.` : "",
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" ") : undefined;
  }

  /** The list once the test is over: a case that is still open was not tried, and `why` is what is said of it. Of a rule with nothing written down that alone is said, for the agent may have looked at it all the same. */
  ended(why: string): Rule[] {
    return this.rules.map((rule) => ({
      ...rule,
      cases: rule.cases.map((one) => (one.result === "to try" ? { ...one, result: "not tried" as const, saw: why } : one)),
      ...(rule.why === undefined && rule.cases.length === 0 ? { why: "nothing was written down of it before the test ended" } : {}),
    }));
  }
}

/** The list as the report keeps it. Words are cut only here, once every secret the test learned of is taken out of them: none is then left in part. */
export const shortened = (rules: readonly Rule[]): Rule[] =>
  rules.map((rule) => ({
    ...rule,
    text: rule.text.slice(0, RULE_MOST),
    cases: rule.cases.map((one) => ({ ...one, tried: one.tried.slice(0, TRY_MOST), expected: one.expected.slice(0, TRY_MOST), ...(one.saw === undefined ? {} : { saw: one.saw.slice(0, SAW_MOST) }) })),
    ...(rule.why === undefined ? {} : { why: rule.why.slice(0, SAW_MOST) }),
  }));

/** Why a rule was not tried, as far as anything says: of the rule itself, or of its last case. */
const whyNot = ({ why, cases }: Rule): string | undefined => why ?? cases.at(-1)?.saw;

/** What is said beside an item of the rules it holds, with `shown` for words of the agent's: "" where all there is to say is that its one rule was tried. */
export function triedWords(rules: readonly Rule[], shown: (words: string) => string): string {
  const not = rules.filter((rule) => !isTried(rule));
  if (rules.length === 0 || (rules.length === 1 && not.length === 0)) return "";
  const because = (rule: Rule): string => (whyNot(rule) === undefined ? "" : ` (${shown(whyNot(rule)!)})`);
  return `Rules recorded as tried: ${rules.length - not.length} of ${rules.length}${rules.length === 1 ? because(not[0]!) : ""}.${rules.length > 1 && not.length > 0 ? ` The others: ${not.map((rule) => `"${shown(rule.text)}"${because(rule)}`).join("; ")}.` : ""}`;
}

/** The same of the whole test, for its result. "" where every rule was tried. */
export function notTriedWords(rules: readonly Rule[]): string {
  const not = rules.filter((rule) => !isTried(rule)).length;
  return not === 0 ? "" : `${not} of ${rules.length} ${rules.length === 1 ? "rule" : "rules"} ${not === 1 ? "was" : "were"} not tried, as far as the agent recorded.`;
}

/**
 * One list of what the parts of a shared test tried. A rule that several parts had is one, with the cases of each: it
 * counts as not tried only where no part tried it. Ids are given anew, for two parts may have used the same.
 */
export function joinedRules(checks: Brief["checks"], parts: readonly (readonly Rule[])[]): Rule[] {
  return checks.flatMap(({ id: checkId }) => {
    const rules: Rule[] = [];
    for (const rule of parts.flat()) {
      if (rule.checkId !== checkId) continue;
      const same = rules.find(({ text, from }) => text === rule.text && from === rule.from);
      if (!same) {
        rules.push({ ...rule, cases: [...rule.cases] });
        continue;
      }
      same.cases.push(...rule.cases);
      const why = [...new Set([same.why, rule.why])].filter((words) => words !== undefined).join(" ");
      delete same.why;
      if (why !== "" && !isTried(same)) same.why = why;
    }
    return rules.map((rule, index) => ({ ...rule, id: `${checkId}.${index + 1}`, cases: rule.cases.map((one, at) => ({ ...one, id: caseId(`${checkId}.${index + 1}`, at) })) }));
  });
}
