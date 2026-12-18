// What the benchmark asks of an agent. The smoke test is the same for every site and names none of them; the
// interaction task is each site's own (`SiteTruth.interaction`).
import type { Site, SmokeCriterion, TaskKind, Variant } from "./contract.ts";

export const SMOKE_PROMPT = `Perform a smoke test of the homepage.
- Verify that the homepage loads successfully.
- Verify that the logo and main navigation are visible.
- Verify that the main promotional banner displays an image, heading and call-to-action.
- Verify that scrolling down reveals the remaining homepage content.
- Report any observable broken images, overlapping elements or visible error messages.
Stay on the homepage. Do not navigate to other pages or submit forms. Capture screenshots as evidence of any findings.`;

export const SMOKE_CRITERIA: Record<SmokeCriterion, string> = {
  loads: "The homepage loads successfully.",
  header: "The logo and main navigation are visible.",
  banner: "The main promotional banner displays an image, a heading and a call-to-action.",
  scroll: "Scrolling down reveals the remaining homepage content.",
};

export const promptOf = (site: Site, task: TaskKind): string => (task === "smoke" ? SMOKE_PROMPT : site.truth.interaction.prompt);

export type Case = { site: Site; variant: Variant; task: TaskKind };

/**
 * The cases of one sweep. Every site's two copies get the smoke test. The interaction task goes to one copy of each
 * site, the defective and the control by turns, unless all are asked for: it doubles what a sweep costs.
 */
export function casesOf(sites: Site[], tasks: TaskKind[], interaction: "half" | "all"): Case[] {
  // The homepage test of every site first, the defect-free copies and then the others, and the interaction cases
  // after them: a sweep that meets its cost limit has then run the same kind of case on every site, and what it left
  // is not all of one site.
  const cases: Case[] = [];
  if (tasks.includes("smoke")) for (const variant of ["control", "defective"] as const) for (const site of sites) cases.push({ site, variant, task: "smoke" });
  if (tasks.includes("interaction")) {
    for (const variant of ["control", "defective"] as const) {
      sites.forEach((site, index) => {
        if (interaction === "all" || (index % 2 === 0) === (variant === "defective")) cases.push({ site, variant, task: "interaction" });
      });
    }
  }
  return cases;
}
