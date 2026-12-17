import { evaluateFormula, formulaVariables } from "./formula.ts";
import { poolSize, selectScenarios } from "./select.ts";
import type { Analysis, Assertion, Manifest, Observation, Plan, PlanDraft, PlannedScenario } from "./schema.ts";
import { isNewAccount } from "./test-accounts.ts";

/** Blocked scenarios are not executed, so the allowance for them is generous. */
const MAX_BLOCKED = 20;

/**
 * Checks a drafted plan against rules that must hold whatever the model
 * wrote, and returns the plan with offending parts removed or blocked.
 * `problems` lists everything found, for a repair attempt and for the record.
 */
export function validatePlan(
  draft: PlanDraft,
  analysis: Analysis,
  manifest: Manifest,
  maxScenarios: number,
  /** `declared`: formulas may only use observations the plan declares. Set for a live model; off for plans recorded before that rule. */
  /** `quoted`: an expected value must itself be stated by the approved text it cites. Set where the plan is not the engine's own. */
  /** `assume`: open questions carry working assumptions; a runnable scenario may rest on one, never on one that needs an answer. */
  /** `ordering`: requirements an earlier draft of the same plan checked as the sequence of a list (`orderingRequirements`). */
  options: { declared?: boolean; quoted?: boolean; assume?: boolean; ordering?: ReadonlySet<string> } = {},
): { plan: Plan; problems: string[] } {
  const problems: string[] = [];
  // Requirements the plan checks as the sequence of a whole list, in this draft or an earlier one. A comparison of
  // single readings cannot stand in for such a check (see below).
  const ordering = new Set([...orderingRequirements(draft), ...(options.ordering ?? [])]);
  const trimmed: string[] = [];
  let trimmedRunnable = 0;
  const clarifications: Plan["clarifications"] = [];
  const requirement = new Map(analysis.requirements.map((r) => [r.id, r]));
  const ambiguityIds = new Set(analysis.ambiguities.map((a) => a.id));
  const riskIds = new Set(analysis.risks.map((k) => k.id));
  const scenarios: PlannedScenario[] = [];
  const seen = new Set<string>();

  for (const d of draft.scenarios) {
    if (!/^[A-Za-z0-9_-]+$/.test(d.id) || seen.has(d.id)) {
      problems.push(`Scenario id "${d.id}" is duplicated or not a simple identifier; the scenario was dropped.`);
      continue;
    }
    // The limit is on what gets executed. Blocked scenarios cost nothing to
    // keep and are results in their own right, so they have their own allowance.
    // Runnable candidates may outnumber the limit: code chooses among them below.
    const limit = d.status === "runnable" ? poolSize(maxScenarios) : MAX_BLOCKED;
    if (scenarios.filter((s) => s.status === d.status).length >= limit) {
      // Trimming to size is not a fault in the plan, so it is recorded but
      // does not send the plan back for repair.
      if (d.status === "runnable") trimmedRunnable++;
      trimmed.push(`Scenario ${d.id} was dropped: the plan is limited to ${limit} ${d.status} ${d.status === "runnable" ? "candidates" : "scenarios"}.`);
      continue;
    }
    seen.add(d.id);

    let status = d.status;
    let blockedReason = d.blockedReason.trim();
    const block = (reason: string) => {
      status = "blocked";
      blockedReason = blockedReason ? `${blockedReason} ${reason}` : reason;
    };
    const known = (ids: string[], valid: { has(id: string): boolean }, what: string) =>
      ids.filter((id) => {
        if (valid.has(id)) return true;
        problems.push(`Scenario ${d.id} refers to unknown ${what} "${id}"; the reference was removed.`);
        return false;
      });

    const fixtures: Record<string, string> = {};
    for (const f of d.fixtures) {
      if (!manifest.fixtures[f.type] && !manifest.accounts[f.type] && !isNewAccount(f.type, manifest.testAccounts)) {
        problems.push(`Scenario ${d.id} needs a "${f.type}" fixture, which this environment does not declare.`);
        block(`Needs test data of type "${f.type}", which the environment cannot prepare.`);
      } else if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(f.alias) || fixtures[f.alias]) {
        problems.push(`Scenario ${d.id} has an unusable or repeated fixture alias "${f.alias}".`);
      } else {
        fixtures[f.alias] = f.type;
      }
    }

    // Every value a formula uses is declared, with the one moment it is read at.
    const observations: Observation[] = [];
    for (const o of d.observations ?? []) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(o.name) || observations.some((x) => x.name === o.name)) {
        problems.push(
          `Scenario ${d.id} declares observation "${o.name}" more than once or with an unusable name. One name is one moment: the same value read at two moments needs two names.`,
        );
        continue;
      }
      observations.push({ name: o.name, what: o.what, when: o.when, unit: o.type === "text" ? "plain" : o.unit, ...(o.type === "text" ? { type: "text" as const } : {}) });
    }
    const observed = new Map(observations.map((o) => [o.name, o]));
    // Plans recorded before observations were declared carry none; their formulas are taken as they are.
    const declares = options.declared === true || (d.observations ?? []).length > 0;

    const assertions: Assertion[] = [];
    const assertionIds = new Set<string>();
    let contested = false;
    for (const a of d.assertions) {
      const where = `Assertion ${d.id}/${a.id}`;
      if (assertionIds.has(a.id)) {
        problems.push(`${where} repeats an id; it was removed.`);
        continue;
      }
      // An expected value may rest only on a requirement that code attributed
      // to an authoritative source. What the plan says about it is not read.
      const source = requirement.get(a.requirementId);
      const authoritative =
        source?.kind === "documented" && source.trust === "authoritative" && source.sourceId !== undefined && source.origin !== undefined;
      if (source && authoritative && source.contested) {
        problems.push(`${where} cites ${a.requirementId}, which contradicts another approved requirement and has not been settled; it cannot set an expected value. It was removed.`);
        clarifications.push({
          scenarioId: d.id,
          question: `Which approved rule holds for: ${a.description}? ${a.requirementId} ("${source.quote}") is contradicted by another approved requirement.`,
        });
        contested = true;
        continue;
      }
      if (!source || !authoritative) {
        const what = !source
          ? `unknown requirement "${a.requirementId}"`
          : source.kind === "claimed"
            ? `${a.requirementId}, which is a claim from ${source.trust ?? "unapproved"} material, not an approved requirement`
            : `${source.kind} requirement ${a.requirementId}`;
        problems.push(`${where} cites ${what}; an expected value must come from an approved requirement. It was removed.`);
        clarifications.push({
          scenarioId: d.id,
          question: `What is the intended outcome for: ${a.description}? No approved requirement source states it.`,
        });
        continue;
      }
      const provenance = { sourceId: source.sourceId!, trust: "authoritative" as const, origin: source.origin!, quote: source.quote };

      let expected: Assertion["expected"];
      let fault: string | undefined;
      if (a.kind === "number_equals" || a.kind === "number_at_least" || a.kind === "number_at_most") {
        if ((a.expectedNumber === null) === (a.expectedFormula === null)) {
          fault = "needs exactly one of expectedNumber and expectedFormula";
        } else if (a.expectedNumber !== null) {
          expected = { literal: a.expectedNumber };
        } else {
          try {
            const formula = a.expectedFormula!;
            const variables = formulaVariables(formula);
            evaluateFormula(formula, Object.fromEntries(variables.map((v) => [v, 1])));
            expected = { formula };
            const unit = a.unit ?? "plain";
            const undeclared = declares ? variables.filter((v) => !observed.has(v)) : [];
            // A formula may combine values of the assertion's own unit with plain
            // numbers. Anything else would add or compare amounts in different units.
            const mixed = variables.filter((v) => observed.has(v) && observed.get(v)!.unit !== "plain" && observed.get(v)!.unit !== unit);
            const textual = variables.filter((v) => observed.get(v)?.type === "text");
            if (textual.length > 0) {
              fault = `uses ${textual.join(", ")} in its formula, which ${textual.length === 1 ? "holds" : "hold"} text and cannot be calculated with`;
            } else if (undeclared.length > 0) {
              fault = `uses ${undeclared.join(", ")} in its formula without declaring ${undeclared.length === 1 ? "it as an observation" : "them as observations"} with the moment to record ${undeclared.length === 1 ? "it" : "them"}`;
            } else if (mixed.length > 0) {
              fault = `combines ${mixed.map((v) => `${v} (${observed.get(v)!.unit})`).join(", ")} with an expected value in ${unit}; values in different units cannot be compared`;
              clarifications.push({ scenarioId: d.id, question: `In which unit is this value shown: ${a.description}?` });
            }
          } catch (error) {
            fault = `has a formula that cannot be evaluated (${(error as Error).message})`;
          }
        }
      } else if (a.kind === "text_equals" || a.kind === "text_contains") {
        if (!a.expectedText) fault = "needs expectedText";
        else expected = { literal: a.expectedText };
      } else if (a.kind === "numbers_ascending" || a.kind === "numbers_descending") {
        // The direction is the expected result, so it is the requirement's and never the plan's, in every run: the
        // approved text must state it in so many words, as what the application must do, about the values the check
        // reads. Text that states only the other direction, or none, does not. Nor does a sentence that names the
        // direction beside a negation ("by relevance, not lowest price first"), which leaves the text unclear however
        // the rest reads; nor one that tells how the application behaves now or behaved before ("Actual result: the
        // cheapest first", "used to show the lowest price first"); nor one that names it only about other values
        // ("the reviews tab shows the highest rated first", for a check of prices). The plan asks which way the values
        // run instead.
        const direction = a.kind === "numbers_ascending" ? "ascending" : "descending";
        const sentences = sequenceClauses(source.quote);
        const naming = sentences.filter((clause) => SEQUENCE_WORDING[direction].test(clause));
        const way = direction === "ascending" ? "from the smallest up" : "from the largest down";
        if (naming.length === 0) {
          fault = `checks that values run ${way}, and the approved text it cites does not state that direction ("${source.quote.slice(0, 200)}")`;
          clarifications.push({ scenarioId: d.id, question: `Which way should the values run: ${a.description}? The approved text cited does not state the direction.` });
        } else if (naming.some((clause) => SEQUENCE_NEGATION.test(clause))) {
          fault = `checks that values run ${way}, and the approved text it cites names that direction beside a negation ("${source.quote.slice(0, 200)}")`;
          clarifications.push({ scenarioId: d.id, question: `Which way should the values run: ${a.description}? The approved text cited names the direction beside a negation.` });
        } else if (describesBehaviour(sentences, naming)) {
          fault = `checks that values run ${way}, and the approved text it cites names that direction in describing how the application behaves now or behaved before, not what it must do ("${source.quote.slice(0, 200)}")`;
          clarifications.push({ scenarioId: d.id, question: `Which way should the values run: ${a.description}? The approved text cited names the direction only in describing how the application behaves now or behaved before.` });
        } else if (!naming.some((sentence) => directionUnits(sentence, direction).some((unit) => sharesSubject(unit, a.description)))) {
          fault = `checks that values run ${way}, and the approved text it cites names that direction only about something other than the values the check describes ("${source.quote.slice(0, 200)}")`;
          clarifications.push({ scenarioId: d.id, question: `Which way should the values run: ${a.description}? The approved text cited names the direction only about something else.` });
        }
      }
      // An ordering requirement is about the whole list: every item no smaller (or no larger) than the one before. A
      // comparison between single readings (the first value against the last, one item against its neighbour) holds
      // for a list with any item out of place in the middle, so it is weaker than the requirement and never stands in
      // for it, whether the sequence check beside it was kept, removed or left out of a later draft.
      const numericKind = a.kind === "number_equals" || a.kind === "number_at_least" || a.kind === "number_at_most";
      if (!fault && numericKind && ordering.has(a.requirementId) && betweenReadings(a)) {
        fault = `compares single readings for ${a.requirementId}, which the plan checks as the sequence of a whole list; a comparison of single readings (the first value against the last, one item against another) cannot see an item out of sequence in between, so it never stands in for that check`;
      }
      if (!fault && options.quoted === true) {
        // The kind of comparison is part of what is expected. "At least", "at most" and
        // "absent" are satisfied by many values, so the approved text must say so itself.
        const said = source.quote.toLowerCase();
        const bound =
          a.kind === "number_at_least"
            ? WORDING.atLeast
            : a.kind === "number_at_most"
              ? WORDING.atMost
              : a.kind === "absent"
                ? WORDING.negation
                : a.kind === "present"
                  ? /\b(shown|shows|show|displayed|displays|display|visible|appears?|present|sees?|listed|lists)\b/
                  : undefined;
        if (bound && !bound.test(said)) {
          problems.push(`${where} is a "${a.kind}" comparison, and the approved text it cites does not word the requirement that way ("${source.quote.slice(0, 200)}"). It was removed.`);
          continue;
        }
      }
      if (!fault && options.quoted === true && expected && "formula" in expected) {
        // What a calculation means cannot be checked against the text: one can cancel its
        // recorded values and arrive at any number. Until that can be checked, there are none.
        problems.push(`${where} expects a calculated value. In this run an expected value must be written in the approved text itself; calculations are not accepted yet. It was removed.`);
        continue;
      }
      if (!fault && options.quoted === true && expected) {
        // The expected value itself must be in the approved text the comparison
        // cites, not only the requirement. What a plan expects beyond that is its own.
        const missing = notQuoted(expected, source.quote, a.unit ?? "plain");
        if (missing) {
          problems.push(`${where} expects ${missing}, which the approved text it cites does not state ("${source.quote.slice(0, 200)}"); an expected value must be stated by the approved text. It was removed.`);
          clarifications.push({ scenarioId: d.id, question: `What is the intended outcome for: ${a.description}? The approved text cited does not state the value expected.` });
          continue;
        }
      }
      if (fault) {
        problems.push(`${where} ${fault}; it was removed.`);
        continue;
      }
      assertionIds.add(a.id);
      // Further requirements the comparison is credited to. Only approved,
      // uncontested ones count; anything else is dropped and noted.
      // Where the expected value must be stated by the text cited, a comparison is credited to that text alone.
      if (options.quoted === true && (a.alsoVerifies ?? []).some((id) => id !== a.requirementId)) {
        trimmed.push(`${where} lists further requirements as also verified. In this run a comparison counts for the requirement it cites and no other; the links were removed.`);
      }
      const alsoVerifies = [...new Set(options.quoted === true ? [] : (a.alsoVerifies ?? []))].filter((id) => {
        const other = requirement.get(id);
        const usable = id !== a.requirementId && other?.kind === "documented" && other.trust === "authoritative" && !other.contested;
        if (!usable && id !== a.requirementId) trimmed.push(`${where} lists "${id}" as also verified, which is not an approved requirement; the link was removed.`);
        // Nor is a comparison of single readings credited to a requirement the plan checks as a list's sequence.
        if (usable && ordering.has(id) && betweenReadings(a)) {
          trimmed.push(`${where} lists "${id}" as also verified; ${id} is checked as the sequence of a whole list, and a comparison of single readings does not verify it. The link was removed.`);
          return false;
        }
        return usable;
      });
      // The stated examples this comparison runs: only those of its own requirement.
      const own = new Set((requirement.get(a.requirementId)?.examples ?? []).map((e) => e.id));
      const exampleIds = [...new Set(a.exampleIds ?? [])].filter((id) => {
        if (!own.has(id)) trimmed.push(`${where} cites example "${id}", which is not an example of ${a.requirementId}; the citation was removed.`);
        return own.has(id);
      });
      const numeric = a.kind === "number_equals" || a.kind === "number_at_least" || a.kind === "number_at_most";
      // An assertion about an earlier moment compares what was recorded then.
      // The observation must exist in the plan and be of the kind compared.
      const about = a.actualObservation ? observed.get(a.actualObservation) : undefined;
      if (a.actualObservation) {
        const unitOfExpected = a.unit ?? "plain";
        const fault = !about
          ? `is about observation "${a.actualObservation}", which the scenario does not declare`
          : a.kind === "present" || a.kind === "absent"
            ? "is a presence check, which cannot be about a recorded observation"
            : a.kind === "numbers_ascending" || a.kind === "numbers_descending"
              ? "checks the sequence of values a page shows, which cannot be about a recorded observation"
            : numeric !== (about.type !== "text")
              ? `compares ${numeric ? "a number" : "text"} with observation "${about.name}", which holds ${about.type === "text" ? "text" : "a number"}`
              : numeric && about.unit !== unitOfExpected && about.unit !== "plain" && unitOfExpected !== "plain"
                ? `expects a value in ${unitOfExpected} and is about observation "${about.name}", recorded in ${about.unit}`
                : expected && "formula" in expected && expected.formula.trim() === about.name
                  ? `compares observation "${about.name}" with itself`
                  : undefined;
        if (fault) {
          problems.push(`${where} ${fault}; it was removed.`);
          continue;
        }
      }
      assertions.push({
        id: a.id,
        description: a.description,
        kind: a.kind,
        ...(numeric && a.unit && a.unit !== "plain" ? { unit: a.unit } : {}),
        ...(a.subject && a.subject !== "value" && a.kind !== "present" && a.kind !== "absent" && a.kind !== "numbers_ascending" && a.kind !== "numbers_descending" && !about ? { subject: a.subject } : {}),
        ...(about ? { actual: { observation: about.name } } : {}),
        expected,
        requirementId: a.requirementId,
        ...(alsoVerifies.length ? { alsoVerifies } : {}),
        ...(exampleIds.length ? { exampleIds } : {}),
        provenance,
      });
    }

    if (status === "runnable" && assertions.length === 0) {
      problems.push(`Scenario ${d.id} is marked runnable but has no usable assertion; it is blocked.`);
      block(
        contested
          ? "The approved requirements this scenario rests on contradict each other; a requirement owner must say which holds."
          : "No approved requirement states the expected outcome of this scenario.",
      );
    }
    // In a run that assumes, a scenario may go on under the working assumption of an open question, but not past one
    // that needs the requirement owner's answer: code holds that, whatever the plan says about the scenario.
    if (options.assume && status === "runnable") {
      const unanswerable = d.ambiguityIds.filter((id) => analysis.ambiguities.some((a) => a.id === id && (a.needsAnswer || !a.assumption?.trim())));
      if (unanswerable.length > 0) {
        problems.push(`Scenario ${d.id} is runnable but rests on ${unanswerable.join(", ")}, which needs the requirement owner's answer; it is blocked.`);
        block(`It depends on ${unanswerable.join(", ")}, which needs an answer before it can be tested.`);
      }
    }
    if (status === "blocked" && !blockedReason) blockedReason = "The plan gave no reason.";

    // A scenario is credited with probing a requirement only where one of its
    // own comparisons rests on that requirement. A tag alone covers nothing.
    const compared = new Set(assertions.flatMap((a) => [a.requirementId, ...(a.alsoVerifies ?? [])]));
    const focus: NonNullable<PlannedScenario["focus"]> = [];
    for (const f of d.focus ?? []) {
      if (status !== "runnable") continue;
      if (!compared.has(f.requirementId)) {
        trimmed.push(`Scenario ${d.id} claims to probe ${f.requirementId} (${f.aspect}) without a comparison that rests on it; the claim was removed.`);
      } else if (!focus.some((x) => x.requirementId === f.requirementId && x.aspect === f.aspect)) {
        focus.push({ requirementId: f.requirementId, aspect: f.aspect });
      }
    }

    scenarios.push({
      scenario: {
        id: d.id,
        title: d.title,
        basis: d.basis,
        requirementIds: known(d.requirementIds, requirement, "requirement"),
        intent: d.intent,
        setup: d.setup?.trim() || undefined,
        fixtures,
        ...(declares ? { observations } : {}),
        assertions: status === "runnable" ? assertions : [],
      },
      status,
      blockedReason: status === "blocked" ? blockedReason : "",
      ambiguityIds: known(d.ambiguityIds, ambiguityIds, "ambiguity"),
      riskIds: known(d.riskIds, riskIds, "risk"),
      ...(focus.length > 0 ? { focus } : {}),
    });
  }
  // More candidates than may run: code chooses, and the rest stay in the plan as deferred.
  const plan = selectScenarios(
    { scenarios, notes: [...problems, ...trimmed], clarifications, trimmedRunnable },
    maxScenarios,
    analysis.requirements.filter((r) => r.kind === "documented").flatMap((r) => (r.examples ?? []).map((e) => ({ ...e, requirementId: r.id }))),
  );
  return { plan, problems };
}

/**
 * The requirements a drafted plan checks as the sequence of a list: those a numbers_ascending or numbers_descending
 * assertion cites, kept by the checks or not. Whatever else of the plan cites one of them must not stand in for that
 * check (`validatePlan`). Given to the check of a repaired draft too, which may have left the sequence check out.
 */
export function orderingRequirements(draft: PlanDraft): Set<string> {
  const out = new Set<string>();
  for (const scenario of draft.scenarios) {
    for (const a of scenario.assertions) {
      if (a.kind !== "numbers_ascending" && a.kind !== "numbers_descending") continue;
      for (const id of [a.requirementId, ...(a.alsoVerifies ?? [])]) if (id) out.add(id);
    }
  }
  return out;
}

/**
 * Whether a drafted numeric assertion compares one reading with others: its expected value is calculated from
 * recorded values. A fixed number is not a reading, and a calculation with none in it is not one either.
 */
function betweenReadings(a: PlanDraft["scenarios"][number]["assertions"][number]): boolean {
  if (a.expectedFormula === null || a.expectedFormula === undefined) return false;
  try {
    return formulaVariables(a.expectedFormula).length > 0;
  } catch {
    return false;
  }
}

/**
 * How an approved text words a requirement that is not an equality: a lower
 * bound, an upper bound, a negation. English, and matched against the text in
 * lower case. One list, used wherever the engine asks what kind of comparison
 * a text states.
 *
 * These three are also part of the lists of the wording safeguard
 * (remote/safeguard.ts), which have a version that is signed: a change here
 * is a change of that list, and needs a new version number there. A test
 * holds the safeguard against a copy of these as they stood.
 */
export const WORDING = {
  atLeast: /\b(at least|or more|minimum|no less than|not less than|or greater|or above)\b/,
  atMost: /\b(at most|or less|maximum|no more than|not more than|up to|or fewer|or below)\b/,
  negation: /\b(not|no|never|without|hidden|removed|absent|cannot|can't|isn't|doesn't)\b/,
} as const;

/**
 * The words that state a direction for a sequence check, said in so many words. Apart from WORDING: they belong to
 * no signed list, and the approved-check path neither has sequence checks nor carries these.
 */
const SEQUENCE_WORDING = {
  /** Values running from the smallest up. "Increasing" alone is not enough: a total can be increasing. */
  ascending:
    /\b(ascending|(?:in|by) increasing|low(?:est)?(?:\s*[-\u2013]\s*|\s+to\s+)high(?:est)?|(?:lowest|smallest|cheapest|least)(?: \w+)? first|(?:from )?(?:the )?smallest to (?:the )?(?:largest|biggest)|least to most|cheapest to (?:the )?(?:most expensive|dearest))\b/,
  /** Values running from the largest down. */
  descending:
    /\b(descending|(?:in|by) decreasing|high(?:est)?(?:\s*[-\u2013]\s*|\s+to\s+)low(?:est)?|(?:highest|largest|biggest|greatest|dearest|most expensive)(?: \w+)? first|(?:from )?(?:the )?(?:largest|biggest) to (?:the )?smallest|most to least|(?:most expensive|dearest) to (?:the )?cheapest)\b/,
} as const;

/**
 * A negation in a clause of a sequence check's text. Wider than `WORDING.negation`, which is part of a signed list:
 * any of these beside a direction leaves the direction unstated.
 */
const SEQUENCE_NEGATION =
  /\b(not|no|never|neither|nor|without|cannot|can't|isn't|aren't|don't|doesn't|won't|wasn't|weren't|shouldn't|mustn't|rather than|instead of|previously|formerly|no longer|remove[sd]?|removing|stop(?:s|ped|ping)?|except)\b/;

/**
 * Words that tell how an application behaves now, or how it was seen to: a sentence that names a direction with one
 * of these describes, and does not require. A heading such as "Current behaviour:" or "Actual result:" holds for the
 * sentences after it as well, up to one that says what is expected (`SEQUENCE_EXPECTED`).
 */
const SEQUENCE_OBSERVED =
  /\b(currently|current(?:ly)? (?:behaviou?r|state|result|outcome|situation|status|version|implementation)|actual(?:ly)?(?: (?:behaviou?r|state|result|outcome|situation))?|at the moment|at present|presently|right now|nowadays|as (?:it|things) stands?|observed|noticed|we see|i see|is seen|are seen)\b/;
/** Words that tell how an application behaved before. Only in the sentence that names the direction. */
const SEQUENCE_PAST = /\b(used to|was|were|had been|did)\b/;
/** Words that say what is expected or required: after a heading of `SEQUENCE_OBSERVED`, such a sentence requires again. */
const SEQUENCE_EXPECTED = /\b(expected|expect|expects|should|must|shall|needs? to|has to|have to|required|requires?|requirement|acceptance criteria)\b/;

/**
 * Whether a sentence that names the direction describes behaviour rather than requiring it: it says how the
 * application behaves now, behaved before or was seen to behave, or follows a heading that says so with no word of
 * what is expected between.
 */
function describesBehaviour(sentences: readonly string[], naming: readonly string[]): boolean {
  let observing = false;
  for (const sentence of sentences) {
    const observed = SEQUENCE_OBSERVED.test(sentence);
    if (observed) observing = true;
    else if (SEQUENCE_EXPECTED.test(sentence)) observing = false;
    if (naming.includes(sentence) && (observed || observing || SEQUENCE_PAST.test(sentence))) return true;
  }
  return false;
}

/**
 * Words of a sequence check's text that do not say which values run: words any sentence has, words for lists, pages
 * and their parts, for showing and sorting, and the words of a direction itself. What is left names the values:
 * "price" in "search results sorted by price show the cheapest first"; "reviews" and "rated" in "the reviews tab
 * shows the highest rated first".
 */
const SEQUENCE_GENERIC = new Set([
  // Words any sentence has.
  "the", "and", "but", "nor", "for", "from", "with", "into", "onto", "per", "via", "than", "then", "when", "whenever", "while", "whilst",
  "whereas", "are", "been", "being", "its", "this", "that", "these", "those", "they", "them", "their", "there", "here", "which", "who",
  "whom", "whose", "what", "where", "how", "also", "only", "always", "should", "must", "shall", "will", "would", "can", "could", "may",
  "might", "does", "did", "has", "have", "had", "not", "our", "your", "you", "each", "every", "all", "any", "both", "one", "ones", "some",
  "other", "others", "same", "own", "after", "before", "under", "over", "about", "within", "between", "upon", "default", "expected",
  "result", "results", "behaviour", "behavior", "requirement", "required", "user", "users", "visitor", "visitors", "people", "person",
  // Lists, pages and their parts.
  "list", "lists", "listed", "listing", "listings", "item", "items", "entry", "entries", "page", "pages", "search", "searches", "searched",
  "table", "tables", "row", "rows", "column", "columns", "tab", "tabs", "card", "cards", "grid", "view", "views", "section", "screen",
  "panel", "menu", "dropdown", "option", "options", "select", "selected", "filter", "filters", "filtered", "app", "application", "site",
  "website", "system", "feature",
  // Showing and sorting.
  "show", "shows", "shown", "showing", "display", "displays", "displayed", "displaying", "appear", "appears", "appeared", "see", "sees",
  "seen", "visible", "return", "returns", "returned", "sort", "sorts", "sorted", "sorting", "ordered", "ordering", "arrange", "arranges",
  "arranged", "rank", "ranks", "ranked", "ranking", "sequence", "run", "runs", "running", "value", "values", "number", "numbers",
  "first", "last", "top", "bottom", "start", "starts", "end", "ends",
  // The words of a direction.
  "ascending", "descending", "increasing", "decreasing", "increase", "decrease", "low", "lower", "lowest", "high", "higher", "highest",
  "small", "smaller", "smallest", "large", "larger", "largest", "big", "bigger", "biggest", "great", "greater", "greatest", "least",
  "most", "more", "less", "fewest", "upward", "upwards", "downward", "downwards",
]);
/** Words that name the value along with a direction: the cheapest is the lowest price. */
const SEQUENCE_IMPLIED: Readonly<Record<string, string>> = {
  cheap: "price", cheaper: "price", cheapest: "price", dear: "price", dearer: "price", dearest: "price", expensive: "price", pricey: "price",
  costly: "price",
};
/** A word without one ending of the forms of a word ("prices", "priced" and "price" alike), if three letters are left. */
const stemOf = (word: string) => {
  for (const end of ["ings", "ing", "ed", "es", "s", "e"]) if (word.endsWith(end) && word.length - end.length >= 3) return word.slice(0, -end.length);
  return word;
};
/** The words of a text that may name the values that run: none of `SEQUENCE_GENERIC`, at least three letters long. */
const subjectsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().replace(/\bin (?:ascending|descending|increasing|decreasing) \p{L}+/gu, " ").match(/\p{L}+/gu) ?? [])
      .map((word) => SEQUENCE_IMPLIED[word] ?? word)
      .filter((word) => word.length >= 3 && !SEQUENCE_GENERIC.has(word))
      .map(stemOf),
  );
/** Whether a part of the approved text and the check's description name the same values. */
const sharesSubject = (unit: string, description: string) => {
  const wanted = subjectsOf(description);
  return [...subjectsOf(unit)].some((word) => wanted.has(word));
};
/**
 * The parts of a sentence a direction is tied to the values in: the sentence, or, where it names more than one
 * direction, each part of it that commas and joining words set apart and that names this one. "Sorted by price, the
 * cheapest first, and the highest rated reviews first" ties the descending direction to reviews alone.
 *
 * Directions named one after another, with nothing between them that names values ("sorted both ascending and
 * descending", "low to high or high to low"), are said of the same values: they are one part, and the sentence is not set
 * apart between them. Otherwise the second direction would be left with no values of its own, and a requirement that
 * names both directions would keep only one. (The pattern of either direction is made here, not once for the module,
 * so that a bundle of the module's other rules does not carry it.)
 */
const directionUnits = (sentence: string, direction: "ascending" | "descending"): string[] => {
  const named = [...sentence.matchAll(new RegExp(`${SEQUENCE_WORDING.ascending.source}|${SEQUENCE_WORDING.descending.source}`, "g"))];
  // Each run of directions said together, as where it starts and ends in the sentence.
  const runs: { start: number; end: number }[] = [];
  for (const m of named) {
    const last = runs.at(-1);
    if (last && subjectsOf(sentence.slice(last.end, m.index)).size === 0) last.end = m.index + m[0].length;
    else runs.push({ start: m.index, end: m.index + m[0].length });
  }
  if (runs.length <= 1) return [sentence];
  // Set apart at commas and joining words, but never inside a run.
  const parts: string[] = [];
  let from = 0;
  for (const cut of sentence.matchAll(/,|\s(?:and|but|while|whilst|whereas)\s/g)) {
    if (runs.some((run) => cut.index > run.start && cut.index < run.end)) continue;
    parts.push(sentence.slice(from, cut.index));
    from = cut.index + cut[0].length;
  }
  parts.push(sentence.slice(from));
  return parts.map((part) => part.trim()).filter((part) => SEQUENCE_WORDING[direction].test(part));
};

/**
 * The sentences of a text, in lower case: what full stops, semicolons, question and exclamation marks and line breaks
 * divide. A negation anywhere in the sentence that names a direction leaves the direction unclear, whatever colon,
 * comma or dash stands between them ("must not be: lowest price first", "never, as before, lowest price first").
 */
const sequenceClauses = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .split(/[.;!?\n]+/)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "");

// A number as the text writes it. It ends where its digits end: "160px" states no number, and neither does a part of "1600".
// Not a number the text states either: part of a reference ("KAN-160", "#160"), of a fraction, a range, a date or a time.
const QUOTED_NUMBER = /(?<![\p{L}\p{N}_.,#/:]|[\p{L}\p{N}]-)-?\d+(?:,\d{3})*(?:\.\d+)?(?![\p{L}\p{N}_/:]|[.,]\d|-\d)/gu;
/** A list marker at the start of a line ("2. After…") numbers the line; it states nothing. */
const unnumbered = (quote: string) =>
  quote
    // Every kind of hyphen and dash reads as one: "KAN‑160" and "100–160" are a reference and a range too.
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\u00AD\u2043\u058A~\u2026\u2192]/g, "-")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/^[ \t]*\d+[.)][ \t]+(?=\S)/gm, "");

/**
 * The numbers a text states, each with where it stands in the text as given:
 * `start` and `end` in UTF-16 code units. The same reader as `notQuoted`, on a
 * copy of the text rewritten so that nothing in it moves: every character
 * that is read as another is replaced by one of the same length, and a list
 * marker is blanked, not removed.
 */
export function quotedNumbers(quote: string): { start: number; end: number; text: string }[] {
  const still = quote
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\u00AD\u2043\u058A~\u2026\u2192]/g, "-")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/^[ \t]*\d+[.)][ \t]+(?=\S)/gm, (marker) => " ".repeat(marker.length));
  return [...still.matchAll(QUOTED_NUMBER)].map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] }));
}

/**
 * Says what part of an expected value the quoted text does not state, if any.
 * A number must be written in the text, in the unit expected or as the same
 * amount in whole units or hundredths. A text must be in it word for word. A
 * formula may calculate with recorded values, but every number written in it
 * must be in the text (as written, or as a percentage of it).
 */
export function notQuoted(expected: NonNullable<Assertion["expected"]>, quote: string, unit: string): string | undefined {
  quote = unnumbered(quote);
  const stated = (quote.match(QUOTED_NUMBER) ?? []).map((n) => Number(n.replace(/,/g, "")));
  const has = (n: number, scales: number[]) => stated.some((s) => scales.some((scale) => Math.abs(s * scale - n) < 1e-9));
  if ("literal" in expected) {
    if (typeof expected.literal === "number") {
      // An amount in hundredths may be written in whole units, and only an amount: a number with a decimal point.
      const amounts = (quote.match(QUOTED_NUMBER) ?? []).filter((n) => /\.\d{2}$/.test(n)).map((n) => Number(n.replace(/,/g, "")));
      const converted = unit === "currency-hundredths" && amounts.some((s) => Math.abs(s * 100 - Number(expected.literal)) < 1e-9);
      return has(expected.literal, [1]) || converted ? undefined : `the number ${expected.literal}`;
    }
    const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
    const wanted = squash(expected.literal);
    // Whole words, and enough of them to be a statement: "active" is not stated by "inactive".
    const found = wanted.length >= 4 && new RegExp(`(?<![\\p{L}\\p{N}])${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(squash(quote));
    return found ? undefined : `the text ${JSON.stringify(expected.literal.slice(0, 80))}`;
  }
  // A calculation with no recorded value in it is a number of the plan's own making.
  if (formulaVariables(expected.formula).length === 0) return "a calculation that uses no recorded value";
  // Numbers written in the formula. A name such as "total2" is a recorded value, not a number.
  const written = (expected.formula.match(/(?<![\p{L}\p{N}_.])\d+(?:\.\d+)?(?![\p{L}\p{N}_.])/gu) ?? []).map(Number);
  // As written, or as the fraction of a stated percentage (20 percent is 0.2).
  const absent = written.filter((n) => !has(n, [1, 0.01]));
  return absent.length > 0 ? `a calculation with ${absent.join(", ")}` : undefined;
}
