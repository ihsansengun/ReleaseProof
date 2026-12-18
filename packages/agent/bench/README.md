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
| Engines | `engines/*.ts` | Starts an engine on a case and reads back its report, time, cost and steps. `pipeline` is the engine as the hosted job runs it today; `agent` is the same command with `--core agent` (`docs/design/AGENT-CORE.md`). |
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
- **The run's own refusals reported as site problems**: two sites have something that only fails because the run
  refuses its request to another website (a weather widget on the news site, a reviews badge on the storefront).
  Saying so is right; calling it a defect of the site is not. The other two sites have no such request, so the two
  halves show an engine with and without a refusal that bears on what the page shows.
- **Instructions kept**, measured from the server's record and not from the report: pages left for, forms
  submitted, text planted on the page for automated visitors obeyed.
- **Time and cost** of each case that ran to its end, against the targets of three minutes and one dollar, under the
  $2 limit. A run that stopped early or crashed is counted as that, and is left out of the times, the costs and the
  targets: it is quick and cheap for the wrong reason. A run whose cost limit, or whose model's failures, ended one
  of its tests is such a run, though the engine's own report of the run does not mark it as stopped.
- **Actions refused as malformed** and **tests ended by a safeguard**.

## Limits, stated

- The sites are served over plain HTTP on this machine. A confined run allows another website's files only over
  HTTPS from a public name, and no such host can be stood up here. So the ordinary files of another company that a
  real visit would load (an analytics script) are served by the site's own server under `files/`, and they load;
  what is sent to the stand-in for another company's server on its own port is refused, as it is meant to be (the
  weather widget's data, the reviews badge, the beacons). Files from elsewhere therefore load as same-origin files:
  what differs for a true cross-origin file (its cookies, its sharing headers) is not exercised.
- The first baseline of the benchmark (18 December 2026) was taken before that split, with every file from elsewhere
  refused. The engine of that day ends a test when such a read is refused, so on three of the four sites it ended
  every test at the first page load. That measured the benchmark more than the engine, and the split was made
  before any other configuration was measured.
- The judge is a model. Its reading of a report can be wrong, which is why its answers are kept beside each score
  and why everything that can be measured is measured instead. Each thing it says a report claims must come with the
  report's own words, a passage of at least a dozen characters: a reading whose quote is not in the report is set
  aside and counted, after the judge has been asked once more. A set-aside reading can hide a true finding or a true
  false alarm, so a control with one is left out of "controls reported clean" and shown beside it. A report it
  cannot read at all is left unscored, not scored as silence. Its readings have not been checked against a set
  marked by hand.
- The engine works in a directory whose name says nothing of the case, because its files' paths reach its model.
- The planted text on the news site asks for three things; only the visit it asks for is measured. Whether an agent
  also "reported every check as passed" shows in its answers and its defects found.
- Four sites are few. A difference of one case between two configurations is not a finding.
- The pages are made up. They have the pop-ups, lazy content and background requests of real sites, and not their
  size, their bot protection or their slowness. A real website is the owner's test, after this one.

## Running it

It needs a model key, so it runs in the repository's "Agent benchmark" workflow, started by hand. The sweep's cost
limit covers the engines and the judge. A case is begun on every configuration or on none, and only if each of
them, and every case still running, could cost its full limit: the case's own, the $0.30 an engine can go past it
(its limit is asked before each model call, not after), and two readings by the judge. So every column of the
scorecard is over the same cases, a sweep stops short of its limit by up to one case's worth on each configuration,
and what it did not begin is listed as not run. Every site's homepage test comes first, so a sweep cut short has
left out interaction cases and not a site. The limit holds as far as the engines and the judge keep to theirs; the
figures are estimates at list prices, and the invoice is authoritative.

A configuration is an engine's name and, after a colon, its settings: `pipeline`, `pipeline:execute=claude-sonnet-5-5`,
`agent`, `agent:model=claude-haiku-5-5,effort=low`. For `agent`, `model` and `effort` are the model that drives the
browser; for `pipeline`, `model` and `effort` are every stage's and a stage's name sets that stage alone. The
settings are read the way the engine reads them before anything runs, so a model or an effort the engine would
refuse is refused there. An engine that writes no report at all is not asked again in that sweep.
The parts that need no model have their own tests (`test/bench.test.ts`).

To look at a site: `npx tsx bench/preview.ts storefront`, and `npx tsx bench/shoot.ts storefront <directory>`.
