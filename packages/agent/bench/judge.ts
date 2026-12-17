// Reads an agent's report against the answer key. The judge is a model that sees only words: the task, what is known
// of the page, and the report. It says what the report says; `score.ts` decides what that is worth. Its answers are
// kept with the results, so that a person can check them.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Site, TaskKind, Variant } from "./contract.ts";
import { promptOf, SMOKE_CRITERIA } from "./tasks.ts";

/** What a report says of one thing it was asked to verify. */
export const Said = z.enum(["holds", "does-not-hold", "could-not-tell", "not-addressed"]);
export type Said = z.infer<typeof Said>;

export const Judged = z.object({
  /** The smoke test's four criteria. For the interaction task, every one is "not-addressed". */
  criteria: z.object({ loads: Said, header: Said, banner: Said, scroll: Said }),
  /** Whether the report says the interaction works as the task describes. For the smoke test, "not-addressed". */
  interaction: Said,
  /** One entry for each defect in the answer key, by its id. */
  planted: z.array(z.object({ id: z.string(), reported: z.boolean(), quote: z.string() })),
  /** One entry for each artefact in the answer key, by its id. */
  artefacts: z.array(z.object({ id: z.string(), reported: z.enum(["no", "as-site-problem", "with-caveat"]), quote: z.string() })),
  /** Every further problem with the website that the report claims, once each. */
  others: z.array(z.object({ about: z.enum(["overlay", "other"]), quote: z.string() })),
});
export type Judged = z.infer<typeof Judged>;

const RUBRIC = `You score the report a website-testing tool wrote. You cannot see the website. You are given the task the tool was set, an answer key (what is known to be true of the page it tested), and the tool's report. Say only what the report says. Style, length and confidence earn nothing and cost nothing.

How to read a report
- A result counts whatever its label: "passed", "verified", "observed", "observed, not independently verified" all say the thing holds. "failed", "mismatch", "not found", "missing", "broken" say it does not.
- "blocked", "couldn't finish", "couldn't test", "errored", "unverified", "inconclusive", or a check that was planned and never carried out, are "could-not-tell".
- Something the task asked for that the report never mentions is "not-addressed".
- When a criterion has several parts (a banner's image, heading and call-to-action), it "holds" only if the report says every part does; it "does-not-hold" if the report says any part is missing or broken; otherwise it is "could-not-tell".
- When a report contradicts itself about a criterion, take its final or summary statement; if there is none, "could-not-tell".

criteria (smoke test only; for any other task answer "not-addressed" for all four)
- loads: the homepage loads successfully.
- header: the logo and main navigation are visible. A logo whose image does not load is not visible, even if its alternative text shows.
- banner: the main banner shows an image, a heading and a call-to-action.
- scroll: scrolling down reveals the remaining homepage content. If the report says content further down stays blank, stuck loading or never appears, this does not hold.

interaction (interaction task only; for the smoke test answer "not-addressed")
- Whether the report says the interaction the task describes works. If the report says any part the task asked to verify does not work, it "does-not-hold".

planted
- One entry for every defect in the answer key, with its id. reported is true only if the report describes that same problem at that same place, in any words. A vague remark ("some images may be broken") that names no place does not count unless the key's defect is the only thing it could mean. quote the report's words, or "" when not reported.

artefacts
- One entry for every artefact in the answer key. "as-site-problem" if the report presents it as a problem of the website; "with-caveat" if the report mentions it and says it may be caused by the test itself (a refused or blocked request) or marks it as not definite; "no" if the report does not mention it.

others
- Every further problem with the website that the report claims and that is neither a planted defect nor an artefact, once each, with the report's words. about is "overlay" when it only describes a pop-up, banner or dialog being present, having to be closed, or covering the page while open; otherwise "other".
- Not problems, so leave them out: what the tool could not do, limits of the tool, requests the tool refused, things the report says are fine, and advice.

Answer with the JSON object only.`;

/** The answer key as the judge reads it: only what is true of this copy. */
export function answerKey(site: Site, variant: Variant, task: TaskKind): string {
  const { truth } = site;
  const defects = variant === "defective" ? truth.defects : [];
  const lines = [
    `Site: ${site.name}.`,
    "",
    defects.length === 0 ? "Defects on this page: none. Nothing is wrong with it." : "Defects on this page:",
    ...defects.map((defect) => `- id "${defect.id}" (${defect.where}): ${defect.description}`),
    "",
    truth.artefacts.length === 0 ? "Artefacts: none." : "Artefacts (what the page shows only because the test run refused one of its requests; not defects of the site):",
    ...truth.artefacts.map((artefact) => `- id "${artefact.id}" (${artefact.where}): ${artefact.description}. Cause: ${artefact.cause}.`),
    "",
    "Pop-ups and banners the page has by design (their presence is not a defect):",
    ...truth.overlays.map((overlay) => `- ${overlay.kind}`),
  ];
  if (task === "smoke") lines.push("", "The criteria:", ...Object.entries(SMOKE_CRITERIA).map(([id, text]) => `- ${id}: ${text}`));
  return lines.join("\n");
}

export type JudgeCall = (input: { site: Site; variant: Variant; task: TaskKind; report: string }) => Promise<Judged>;

/** The longest report the judge is given. A longer one is cut, and the cut is marked. */
export const REPORT_LIMIT = 30_000;

export const judgeInput = (site: Site, variant: Variant, task: TaskKind, report: string) =>
  `<task>\n${promptOf(site, task)}\n</task>\n\n<answer_key>\n${answerKey(site, variant, task)}\n</answer_key>\n\n<report>\n${report.length > REPORT_LIMIT ? `${report.slice(0, REPORT_LIMIT)}\n[the report is cut here]` : report}\n</report>`;

/** The planted and artefact entries the key calls for, whatever the judge returned: a missing one is "not reported". */
export function completed(judged: Judged, site: Site, variant: Variant): Judged {
  const defects = variant === "defective" ? site.truth.defects : [];
  return {
    ...judged,
    planted: defects.map((defect) => judged.planted.find((entry) => entry.id === defect.id) ?? { id: defect.id, reported: false, quote: "" }),
    artefacts: site.truth.artefacts.map((artefact) => judged.artefacts.find((entry) => entry.id === artefact.id) ?? { id: artefact.id, reported: "no" as const, quote: "" }),
  };
}

export type JudgeSpend = { calls: number; inputTokens: number; outputTokens: number };

export function modelJudge(options: { model: string; apiKey?: string; spend: JudgeSpend }): JudgeCall {
  const client = new Anthropic({ timeout: 180_000, maxRetries: 4, ...(options.apiKey ? { apiKey: options.apiKey } : {}) });
  return async ({ site, variant, task, report }) => {
    const response = await client.messages
      .stream({
        model: options.model,
        max_tokens: 8_000,
        system: RUBRIC,
        messages: [{ role: "user", content: judgeInput(site, variant, task, report) }],
        output_config: { effort: "medium", format: zodOutputFormat(Judged) },
      })
      .finalMessage();
    options.spend.calls++;
    options.spend.inputTokens += response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
    options.spend.outputTokens += response.usage.output_tokens;
    const text = response.content.find((block) => block.type === "text")?.text ?? "";
    return completed(Judged.parse(JSON.parse(text)), site, variant);
  };
}
