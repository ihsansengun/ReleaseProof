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
   what to report) and a list of constraints. Two constraints are held by code, whatever the model says:
   - *Stay on this page.* A link that leaves it is not clicked, an address elsewhere is not opened, and a move
     the page starts by itself is stopped before the request is sent: in the window, and in any window the page
     opens. A route of the page kept in the address's fragment (`#/rooms`) is another page; a jump within the
     page (`#foot`) is not.
   - *Submit no form.* A form's button is not pressed and Enter is not pressed in its fields.

   Both are held where they take effect, not only where they can be foreseen (see "Where the limits are held").

   Any other limit the customer wrote ("do not open the menu") is given to the model as an instruction and
   printed in the report; code does not hold it. Nothing is discovered that the task does not call for.
2. **It sees the page.** After each action that may have changed the window, the model is given a picture of it
   and a line made by code: the page, how far it is scrolled and how long it is, and what this run refused
   meanwhile. It can ask for the accessibility tree (each thing that can be operated with a short reference
   and where it lies), for the visible text, and for a closer picture of a region. Fields that hold secrets
   (a password, a card number, a one-time code) are covered in every picture, as they are in evidence pictures
   today, and what they hold is left out of every listing of the page. It is never given the page's source, and
   cannot run script in it.
3. **It acts as a person does.** Click (by reference or at a point), type, press any key, scroll, hover, drag,
   wait, go back, open an address within scope: the actions of the model API's own browser toolset, which the
   models are trained to use. An action that fails says why, and the agent may try another way.

   Every action goes through the run's safeguards as the same action of the existing engine does, on the
   element it will really reach:
   - A click at a point is checked on what the browser itself says is at that point, through frames within
     frames and inside closed components, which no listing of the page shows.
   - A key that acts is checked as the click it amounts to: Enter in a field, a line break in typed text, and
     Space or Enter on a button. Text is typed with `type`, so that what the field would then hold can be
     checked before a character is sent.
   - A key press is keys held (Control, Shift, Alt, Meta) and then exactly one key; anything else is refused
     whole, so that no key is pressed without the check its kind calls for. The keys held during a click are
     those four and no other.
   - Where the element cannot be established (a frame that cannot be read; a component that holds the keyboard
     focus and shows nothing of what is inside it), the action is refused and the agent is told to record it as
     not tested. Such a component can still be clicked; typing into a field inside one is not possible.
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
   look made in the session the finding came from, or in the turn that opened the fresh one (before anything of
   it was seen), and a test may open two fresh sessions at most. A finding
   seen twice by the same agent is still an observation, and the report says so; one not seen again is still
   reported, with both looks.
7. **The page is data.** What a page shows reaches the model between `<page_content>` tags, and a page's title
   as "the page's own title"; the instructions say that nothing there is an instruction. More to the point, the
   limits are code: the request filter, the scope, the refusal of writes and the two constraints above do not
   depend on the model declining. A page's words are written into the report as words: they draw no link, no
   picture and no heading there. Wherever code tells the model something in its own voice (a step's outcome,
   what `inspect` measured, a note about a refusal), a word that came from the page is put in quotes and has its
   brackets and line breaks taken out, so a page cannot write a line that reads as the run's. The measurements
   run apart from the page's own script, which cannot change what they return.

   What a field holds is left out by its value as well as by its place: the run reads what each secret field
   holds and removes that text wherever it would otherwise reach the model or a record. If the fields of the
   page cannot be read, nothing of the page is sent.
8. **Refusals do not end a run, and are not ignored.** A refused request is still refused and recorded. A ping, a
   beacon or a tracking pixel cannot change what a page shows, and the run goes on. Anything else that was refused
   may have: a script, a frame, and any request a script sends to another website whose answer the page could
   read (a search, a query for data, a live connection, which the run closes as the page opens it). The run goes
   on, the model is told at its next turn, and the report says at its head that what follows may differ from
   what a visitor sees and is not definite. A refused action of the agent's own is refused as that action, and
   listed in the report with the other limits the run met, in fixed words that hold no address.

   The website's own refusals are told apart. A bot challenge, a firewall's block, a refusal of the page itself,
   "too many requests", and several refusals close together still end the test: the run does not press on
   against a website that has said no. One request for data answered 403 on or just after an action does not
   end it. It is counted, the model is told that a website may answer an automated browser so and that this
   alone is no fault of the site, and the report says so at its head.

   Whose doing a finding is: the agent may name the resource a finding rests on, and code checks that name
   against the run's record of every request it refused (well past the 200 the report lists), by how the request
   was sent as well as where. Two cases are kept apart, and the report says which one a finding is:
   - *Tied by code.* The resource is a picture whose own request this run refused. That is the run's doing.
   - *The agent's reading.* The run refused a request the page could have read the answer of, and the agent
     reads what it saw as the result. Code confirms the refusal, not the explanation.

   Either way the finding is reported apart, under "Put down to this run's limits, not to the website", and does
   not count against a checklist item: an item answered "does not hold" on nothing else is changed by code to
   "could not tell". A failure of the site's own is not the run's because the run refused a different request
   to the same address, and a kind of finding no refused request explains (wording, layout) is never moved. An
   item answered "holds" with a finding about the website recorded against it is at odds with itself, and is
   left as "could not tell".
9. **What it reports.** Observations, each labelled "not independently verified", with the picture and any
   measurement. They never read as Passed by themselves. Verdicts stay with code, and with Phase 2. The records
   (`run.json`, `report.md`, the live log) hold no address with its query or fragment, in the model's words as
   in the run's own, and nothing that was typed. Pictures are kept where every scenario of a run keeps its
   evidence (`scenarios/agent/`). The live log tells the steps in the words every run's log uses, reports no
   comparison (the agent's answers are its own), and ends as every run's does.
10. **Which model drives is measured**, on the benchmark, for accuracy, time and cost, under the $2 limit of a
    run. The targets for the homepage test are three minutes and one dollar: targets to validate, not promises.

## Where the limits are held

An earlier version of this core decided, before each action, whether the element it was about to reach would
leave the page or send a form, and refused the action if so. An independent review showed how much that
misses: a button outside its form, a label, a field that submits when its value changes, a key held during a
click, a control inside a frame drawn at another scale. Predicting what a page will do from how it looks cannot
be made complete.

So each limit is now held at the point where it would take effect, in the browser, whatever started it:

- **Sending a form.** With "submit no form", any navigation the browser itself says began with a form being
  sent is stopped before its request leaves, as is any navigation that is not a plain read. A form sent by
  script as a background request is a write, and the request filter refuses it as it always has.
- **Leaving the page.** With "stay on this page", any navigation of the window to another page is stopped
  before its request leaves, in the window and in any window the page opens.
- **Another website.** A navigation to another website is stopped before its request leaves, whoever began it.
  One case cannot be stopped there: a page of the website under test that answers with a redirect to another
  website. The browser follows a redirect within one request, so the other website receives one plain read.
  Nothing of what it answers is read, pictured or recorded, and the window is brought back.
- **An address that acts when opened** (it unsubscribes, it confirms a deletion) is not opened, by the agent or
  by the page.

The checks made before an action remain, because they give the agent a better answer sooner ("that would send
a form", before anything is pressed). They are no longer what the limit rests on.

One rule for the code follows from how it is built: a function that runs inside the page must name no function
within itself. The build step wraps a named inner function in a helper that does not exist in the page, the
call fails there, and a check that fails silently reads as "nothing found". A test scans the page functions
for this.

## What it cannot do yet

- A control whose element cannot be established is refused, not tried: one in a frame that cannot be read, or
  Enter and Space on a component that holds the focus and shows nothing of its inside. Typing into a field
  inside such a component is not possible.
- A request a page's script sends to another website is refused when it is a write, as in every run. Many
  commercial pages search or load their catalogue that way, so on those the report will carry the "may differ
  from what a visitor sees" line. That is the standing policy, not a choice of this core.
- A page that sends the window to another website each time it is brought back ends with an empty window.
- A start address that redirects to another host (a bare domain to its `www`) must be given as the final host.
- A short token in a path (under twenty characters) is kept in the records as part of the path.

## What stays exactly as it is

Browser isolation and its refusal to run without it. The request filter. Read-only scope and the refusal of
writes. Pacing. Redaction of secrets and of sensitive paths in what is stored and what is sent to a model. No
customer data, no signed-in page of a real account, in a model request. The cost limit. The rule that a picture or
a successful navigation never establishes Passed. The existing pipeline, which remains the default until the owner
has tested the new core and said otherwise.

## The switch

`releaseproof run --core agent`, or `RELEASEPROOF_CORE=agent`. The default is `pipeline`, the engine as it was.
The agent core takes the model API driver only, and the customer's instructions from the ticket's description.
It carries out read-only tests and no other: a manifest whose scope is not `read_only` is refused before
anything is asked of the website. At its start it is held to what every run is: the access given must be
taken, the website must run the commit the run is held to (unless `--allow-sha-mismatch`), and a refusal there
ends the test before the agent takes a turn.
Which model drives is `RELEASEPROOF_MODEL_AGENT` (and `RELEASEPROOF_EFFORT_AGENT`), checked like every other
model setting. It writes `run.json` in the shape every run has, with a section of its own (`agent`), and
`report.md`. Its result is never "passed" or "failed": "unverified" when the agent finished, "blocked" when the
run could not finish. The command's exit code is 0 either way, since no verdict was given.

## How it is judged

By the benchmark, before and after: made-up websites with known defects and clean controls, scored on answers,
defects found, false alarms, instructions kept, time and cost (`packages/agent/bench/README.md`). Then by the
owner, on a website of the owner's choosing. Phase 2 does not begin before that.
