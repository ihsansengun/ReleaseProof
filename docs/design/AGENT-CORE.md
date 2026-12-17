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

One agent, one browser session, one loop: look, decide, act, note.

1. **The customer's words first.** Before the browser opens, the instructions become a checklist (what to verify,
   what to report) and a list of constraints (stay on this page; submit nothing). Constraints are held by code:
   a navigation that leaves the page it was told to stay on is refused as an action, whatever the model says.
   Nothing is discovered that the task does not call for.
2. **It sees the page.** Each look gives the model a picture of the viewport and a digest made by code: the
   address, the title, how far the page is scrolled and how long it is, what can be operated (each with a short
   reference and its box), any dialog in the way, console errors, files that failed to load, requests refused.
   Fields that hold secrets are covered in the picture, as they are in evidence pictures today.
3. **It acts as a person does.** Click (by reference or at a point), type, press any key, scroll, hover, wait, go
   back, open an address within scope. An action that fails says why, and the agent may try another way. No action
   has a schema that an ordinary description of it could fail.
4. **It measures what a picture cannot settle.** `inspect` runs probes written in code, not by the model: pictures
   that did not load (their natural size, their failed requests), elements whose boxes overlap text, text cut off
   by its container, errors on the console. A finding carries the measurement with the picture.
5. **It can revisit.** The checklist is the agent's own: it marks an item, and may come back to it after
   scrolling, after closing a dialog, after something loads. It adds items for what it comes across.
6. **A continuous session.** Dialogs are answered once. A fresh session is opened where independence is the
   point: to confirm a reported problem appears again from a clean start.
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

## How it is judged

By the benchmark, before and after: made-up websites with known defects and clean controls, scored on answers,
defects found, false alarms, instructions kept, time and cost (`packages/agent/bench/README.md`). Then by the
owner, on a website of the owner's choosing. Phase 2 does not begin before that.
