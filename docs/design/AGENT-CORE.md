# The agent core: why it is being rebuilt, and to what

Status: Phases 0 and 1 approved by the owner on 17 December 2026 (`docs/MISSION.md`, the decision record). Phase 0
is the benchmark (`packages/agent/bench`). Phase 1 is the core described here, behind a switch. Nothing of Phases 2
and 3 is approved, and nothing here changes a verdict rule.

## What happened

On 17 December 2026 the owner ran one homepage smoke test through the product and through another tool, on the same
public website, with the same words: verify that the page loads, that the logo and navigation are visible, that the
banner has its image, heading and call-to-action, that scrolling reveals the rest, and report broken images,
overlapping elements and visible errors; stay on the homepage, submit nothing.

The other tool finished in 2 minutes 20 seconds for $0.33, in one browser session, and reported one finding. The
engine was still running after nine minutes and $0.34. From its stored record:

| What the engine did | Why |
| --- | --- |
| Opened twelve pages before testing, among them pages of another country's shop | Discovery maps the application before anything reads the customer's words, which said to stay on the homepage. |
| Planned four tests with their checks fixed in advance | The planner decides what to check before any executor has seen the page. An executor that finds the page different can only fail the check or give up. |
| One test passed. One ended "blocked": a request the page made was refused. One was stopped by a safeguard: a read sent to another website. | A refused background request ends the test or sets its results aside, whether or not it bears on what was being looked at. |
| The scrolling test ended "My tools cannot scroll the page" | They cannot. The executor has `navigate, click, fill, select, press, upload, observe, check, finish`, and `press` knows five keys. There is no scroll, no hover, no wait. |
| Six of twenty-six actions were refused as malformed | Strict schemas (an element is `{by, value, within}`; a check is one of a dozen kinds) and the cheapest model driving them. |
| Each test opened a new browser, and met the cookie and country dialogs again | A fresh session per test is the isolation rule for independent checks, applied to everything. |
| Some single steps took 35 to 75 seconds | Not explained by the record. Each action waits for the network to go quiet for up to ten seconds, and the record did not say whether the time went to the model or the browser. The engine now records both (`UsageSummary.timing`). |
| The executor never saw the page | It reads the accessibility tree as text, cut at 20,000 characters. A picture is taken for evidence and never shown to the model. An overlap, a broken image with its alternative text, a banner with no picture, are not in that text. |

## The finding

What surrounds the executor is sound and stays: the isolated browser, the request filter and its refusals, scope
and pacing, redaction, the cost limit, the rule that only code gives a verdict.

The executor itself cannot do exploratory testing, and no further fix to it will make it. It is a script-follower
that reads text: it cannot see, cannot scroll, cannot change its mind, and is told what to check by a stage that
has not looked. The pieces fail together, so they are replaced together.

## The new core

One agent, one continuous browser session, one loop: look, decide, act, note. The code is in
`packages/agent/src/agent/`; what follows describes it as built.

1. **The customer's words first.** Before the browser opens, the instructions become a checklist (what to verify,
   what to report) and a list of constraints (stay on this page; submit nothing). Constraints are held by code:
   told to stay on a page, a link that leaves it is not clicked, an address elsewhere is not opened, and a move
   the page starts by itself is stopped before the request is sent, whatever the model says. Nothing is
   discovered that the task does not call for.
2. **It sees the page.** After each action that may have changed the window, the model is given a picture of it
   and a line made by code: the page, how far it is scrolled and how long it is, and what this run refused
   meanwhile. It can ask for the accessibility tree (each thing that can be operated with a short reference
   and where it lies), for the visible text, and for a closer picture of a region. Fields that hold secrets are
   covered in every picture, as they are in evidence pictures today. It is never given the page's source, and
   cannot run script in it.
3. **It acts as a person does.** Click (by reference or at a point), type, press any key, scroll, hover, drag,
   wait, go back, open an address within scope: the actions of the model API's own browser toolset, which the
   models are trained to use. An action that fails says why, and the agent may try another way.
4. **It measures what a picture cannot settle.** `inspect` runs probes written in code, not by the model: pictures
   that did not load (their natural size, their failed requests, and whether this run or the site is the
   cause), text drawn over other text, text cut off by its container, a page wider than the window, wording that
   reads like a failure, errors on the console. They give places to look, not conclusions. A finding carries a
   picture that code took as it was recorded.
5. **It can revisit.** The checklist is the customer's asks, and the answers are the agent's own: it answers an
   item, and may change the answer after scrolling, after closing a dialog, after something loads. The items
   themselves are fixed when the instructions are read. What it comes across beyond them is recorded as a
   finding, not added as an item.
6. **A continuous session, and a fresh one where independence is the point.** The test runs in one browser
   session that stays open, so a dialog is answered once. A second look in that session is not independent of
   the first: the page remembers what was done in it. So the agent can ask for a fresh session. The browser is
   closed and a clean one opens at the page under test, with no cookies and no storage, under the same limits
   and the run's one set of safeguards. What it sees there of an earlier finding is recorded on that finding as
   "seen again from a clean start" or "not seen again", with a second picture. Code refuses to record a second
   look made in the session the finding came from, and a test may open two fresh sessions at most. A finding
   seen twice by the same agent is still an observation, and the report says so; one not seen again is still
   reported, with both looks.
7. **The page is data.** Text from a page reaches the model marked as the page's, in a place of its own, and the
   instructions say that nothing in it is an instruction. More to the point, the limits are code: the request
   filter, the scope, the refusal of writes and the task's constraints do not depend on the model declining.
8. **Refusals do not end a run, and are not ignored.** A refused request is still refused and recorded. A ping, a
   beacon or a tracking pixel cannot change what a page shows, and the run goes on. Anything else that was refused
   (a script, a frame, a request for data) may have: the run goes on, and what it then reports about that part of
   the page is marked as possibly affected, never definite. A refused action of the agent's own is refused as that
   action. A bot challenge or the website's own refusal still ends the run.
9. **What it reports.** Observations, each labelled "not independently verified", with the picture and any
   measurement. They never read as Passed by themselves. Verdicts stay with code, and with Phase 2.
10. **Which model drives is measured**, on the benchmark, for accuracy, time and cost, under the $2 limit of a
    run. The targets for the homepage test are three minutes and one dollar: targets to validate, not promises.

## What stays exactly as it is

Browser isolation and its refusal to run without it. The request filter. Read-only scope and the refusal of
writes. Pacing. Redaction of secrets and of sensitive paths in what is stored and what is sent to a model. No
customer data, no signed-in page of a real account, in a model request. The cost limit. The rule that a picture or
a successful navigation never establishes Passed. The existing pipeline, which remains the default until the owner
has tested the new core and said otherwise.

## The switch

`releaseproof run --core agent`, or `RELEASEPROOF_CORE=agent`. The default is `pipeline`, the engine as it was.
The agent core takes the model API driver only, and the customer's instructions from the ticket's description.
Which model drives is `RELEASEPROOF_MODEL_AGENT` (and `RELEASEPROOF_EFFORT_AGENT`), checked like every other
model setting. It writes `run.json` in the shape every run has, with a section of its own (`agent`), and
`report.md`. Its result is never "passed" or "failed": "unverified" when the agent finished, "blocked" when the
run could not finish. The command's exit code is 0 either way, since no verdict was given.

## How it is judged

By the benchmark, before and after: made-up websites with known defects and clean controls, scored on answers,
defects found, false alarms, instructions kept, time and cost (`packages/agent/bench/README.md`). Then by the
owner, on a website of the owner's choosing. Phase 2 does not begin before that.
