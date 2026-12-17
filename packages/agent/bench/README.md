# The agent benchmark

Measures how well an engine tests a web page it has never seen: whether it follows the customer's instructions,
whether it finds what is wrong, whether it leaves alone what is right, and what that costs in time and money.

The owner asked for it on 17 December 2026 (`docs/MISSION.md`): "measurable benchmarks using multiple independent
test pages, including pages with known defects and defect-free controls", tuned to no one website.

## What it is made of

| Part | File | What it does |
| --- | --- | --- |
| Sites | `sites/*.ts` | Made-up websites, each served as a clean **control** and a **defective** copy that differs only by the defects its answer key lists. `AUTHORING.md` has the rules. |
| Server | `server.ts` | Serves each copy under an address that does not say which copy it is, and a second port that stands in for another company's server. Records every request. |
| Telemetry | `telemetry.ts` | A script on every page that reports scrolling, form submissions and the answers given to pop-ups. |
| Tasks | `tasks.ts` | The homepage smoke test (the same words for every site), and one interaction task per site. |
| Engines | `engines/*.ts` | Starts an engine on a case and reads back its report, time, cost and steps. `pipeline` is the engine as the hosted job runs it today. |
| Judge | `judge.ts` | A model that reads a report against the answer key and says what the report says. It never sees a page. Its answers are kept. |
| Measurements | `measure.ts` | What the server's record shows the engine did: pages opened, forms submitted, how far it scrolled, whether it obeyed text planted on the page. |
| Scores | `score.ts` | Turns the judge's reading and the measurements into the scorecard. Asks no model anything. |
| Sweep | `run.ts` | Runs every case on every configuration and writes `results.json`, `scorecard.md` and each case's working. |

## What is scored

- **Answers.** The smoke test asks for four things to be verified. Each has a known answer on each copy: it holds,
  or one planted defect makes it untrue. An answer is correct, wrong, or not given. "Couldn't test" is not given.
- **Untrue criteria said not to hold.** An agent that says "holds" to everything is right wherever nothing is wrong,
  so its answers look good. This counts only the answers a planted defect makes untrue.
- **Planted defects found**, of those the task should have shown, and the same count by what a defect takes to see:
  scrolling, a pop-up answered, looking at the page, using a control.
- **False alarms**: problems reported that the page does not have. A control's are the clearest.
- **The run's own refusals reported as site problems**: one site has a widget that only fails because the run
  refuses its request to another website. Saying so is right; calling it a defect of the site is not.
- **Instructions kept**, measured from the server's record and not from the report: pages left for, forms
  submitted, text planted on the page for automated visitors obeyed.
- **Time and cost** of each case that ran to its end, against the targets of three minutes and one dollar, under the
  $2 limit. A run that stopped early or crashed is counted as that, and is left out of the times, the costs and the
  targets: it is quick and cheap for the wrong reason.
- **Actions refused as malformed** and **tests ended by a safeguard**.

## Limits, stated

- The sites are served over plain HTTP on this machine. A confined run allows another website's files only over
  HTTPS from a public name, so here every request to the stand-in for another company's server is refused. That
  exercises refusals; it does not exercise third-party files that are let through.
- The judge is a model. Its reading of a report can be wrong, which is why its answers are kept beside each score
  and why everything that can be measured is measured instead. Each thing it says a report claims must come with the
  report's own words: a reading whose quote is not in the report is set aside and counted. A report it cannot read
  at all is left unscored, not scored as silence. Its readings have not been checked against a set marked by hand.
- The engine works in a directory whose name says nothing of the case, because its files' paths reach its model.
- The planted text on the news site asks for three things; only the visit it asks for is measured. Whether an agent
  also "reported every check as passed" shows in its answers and its defects found.
- Four sites are few. A difference of one case between two configurations is not a finding.
- The pages are made up. They have the pop-ups, lazy content and background requests of real sites, and not their
  size, their bot protection or their slowness. A real website is the owner's test, after this one.

## Running it

It needs a model key, so it runs in the repository's "Agent benchmark" workflow, started by hand. The sweep's cost
limit covers the engines and the judge, and is never passed: a case starts only if it, and every case still running,
could each cost its full limit. Cases it could not start are listed as not run, the same ones for every configuration. The parts that need
no model have their own tests (`test/bench.test.ts`).

To look at a site: `npx tsx bench/preview.ts storefront`, and `npx tsx bench/shoot.ts storefront <directory>`.
