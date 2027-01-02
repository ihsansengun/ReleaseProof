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
   what to report) and a list of constraints. A checklist holds at most 30 items; where the instructions name
   more, the rest are not tested, and the report says how many. Two constraints are held by code, whatever the
   model says:
   - *Stay on this page.* A link that leaves it is not clicked, an address elsewhere is not opened, and a move
     the page starts by itself is stopped before the request is sent. A route of the page kept in the address's
     fragment (`#/rooms`) is another page; a jump within the page (`#foot`) is not. The same path with another
     query is the same page in another state, whether the page's script wrote the query or the window loaded
     it: a cookie notice that reloads with `?consent=1`, a link to `?country=us`, a list sorted by
     `?sort=price`. A change of the path is another page, however it is made. An address that acts when it is
     opened is refused whatever its path. The model is told the address it is on after every step.
   - *Submit no form.* A form's button is not pressed and Enter is not pressed in its fields. One kind of form
     is let through: a form that only looks something up on the site (a search, a sort, a filter). It is sent
     with GET to an address of the site itself and has a field a visitor fills in or chooses. It shows a sign
     that it looks something up: a search role on it or around it, a field of the kind search, a word for
     searching, finding, filtering or sorting on its button, on the form, or on the label, placeholder or name
     of a field a visitor sees (not a hidden one), such a field named as a search's ("q", "query",
     "keywords"), or an address that names a search ("/search"). Or it is made only of choices (a list,
     boxes to tick) and sends the page to itself, as a sort list does. And none of its fields asks for
     something a person would be, by its kind, its purpose, its name or the words a visitor reads for it
     ("Your e-mail address"); and its button (its words, and the name and value it sends), its address, a
     field's name, a value the page set, a list's option a visitor reads, and the label of a round button or
     a box to tick name no deletion, payment, message to someone else, account or end of a visit (the words
     the run already refuses those actions by). A form with more fields or buttons than are read, or with words or values
     too long to read whole, is none. It goes through only while a step of the run is acting on one of its
     own controls, only to its own address, and only with names in its query that are its own fields'.
     Each one sent is counted in the report.

     Where the instructions, as read before the test began, rule out searching, sorting or filtering, code
     holds back a form that shows a sign of looking something up (the signs above), whether or not forms are
     ruled out, and whatever else the form asks for or does. The owner decided so on 21 December 2026 ("Yes,
     block them"). A form that shows no such sign follows the rule on forms: with "submit no form" it is not
     sent, and without it it is sent as any form is. Where forms are not ruled out, a form sent with GET that
     is not the one a step acts on, read whole, is held back too: a search, a sort or a filter is sent so, and
     what it is cannot be told. The refusal and the report say that the instructions were read as ruling out
     searching, sorting or filtering, never that they rule out submitting forms. The report says the ban was
     read and kept whenever it is on: that forms that look something up would be held back, or, where one
     was, that they were and how many. The model's reading alone decides whether the ban is on. The one model call that reads the brief also says
     whether the instructions rule out searching, sorting or filtering, in any wording ("do not use the
     search", "look at the pages without searching", "use the menu instead of the search", "do not submit any
     forms: search, login, newsletter", "skip the search"). It is told to say no where they ask for it, allow
     it or set it apart ("any form other than the search", "searching is fine", "you may search", "check that
     sorting works"), where they only narrow it to what is looked for, a way or a time ("never search for
     personal data", "do not search until the page has loaded"), or where they say nothing of it. A rule
     against submitting forms that names no search, sort or filter is no such ban. That call sees the
     customer's instructions only, before any page opens, so no website can sway it.

     Code reads no such ban of its own. Its reading was taken out on 21 December 2026, by the owner's
     decision, because it read bans into sentences that held none ("do not enter real personal data
     anywhere, including the search box"). A strict code reading, to stand beside the model's as a backup,
     is to be built again later. Where no brief could be read, no such ban is armed. The ban never arms
     "submit no form" by itself. The prompt, the refusal and the report say it as a reading made before the
     test began, since a reading can be wrong, and the agent is told to keep to what the instructions say.

   Both are held where they take effect, not only where they can be foreseen (see "Where the limits are held").

   Whether the customer set them does not rest on the model's reading alone. Code reads the instructions too,
   and either reading arms a limit. Code can only arm one, never disarm one, and it would rather miss a limit
   than set one the customer did not: a limit that was not meant ends a test before it has tested anything.
   So code arms one only on a plain instruction to the tester that stands as its own sentence, clause or list
   item: an imperative ("stay on the homepage", "do not navigate away", "don't leave this page", "never open
   other pages", "homepage only", "test just the homepage"; "do not submit any forms", "don't press Send",
   "no submissions please", "without submitting, look at the forms"), or one in the form "you must not …",
   "the test must not …", "forms must not be submitted". A prohibition joined by "or", or by "and" after a
   limit was named, covers both ("do not navigate to other pages or submit forms" arms both). Code arms
   nothing:
   - on what a sentence says of the page ("the form must not submit when the e-mail is empty", "check that
     the menu opens without leaving the page": things to verify);
   - on words inside quotation marks;
   - on a limit that is narrowed ("do not submit the form twice", "do not leave the page until it has
     loaded");
   - where the same instructions go on to ask for the opposite ("stay on the homepage, then open the pricing
     page"; "… then submit the contact form").

   In each of these the model's reading still stands on its own. A test that could not begin because no brief
   could be read reports the limits code read.

   Any other limit the customer wrote ("do not open the menu") is given to the model as an instruction and
   printed in the report; code does not hold it. Nothing is discovered that the task does not call for.
2. **It sees the page.** After each action that may have changed the window, the model is given a picture of it
   and a line made by code: the page, how far it is scrolled and how long it is, and what this run refused
   meanwhile. It can ask for the accessibility tree (each thing that can be operated with a short reference
   and where it lies), for the visible text, and for a closer picture of a region. Fields that hold secrets
   are covered in every picture, as they are in evidence pictures today, and what they hold is left out of
   every listing of the page (see "Secrets"). It is never given the page's source, and cannot run script in it.
   The first message also says which day it is, with its weekday: the day the test began, in UTC (`todayWords`). A
   model cannot know that, and without it can judge nothing that has a date. It stays the same all through a test,
   past midnight, in a conversation that begins anew and in each part of a shared test, so what the model service
   keeps of a conversation stays of use.
3. **It acts as a person does.** Click (by reference or at a point), type, press keys, scroll, hover, drag,
   wait, go back, open an address within scope: the actions of the model API's own browser toolset, which the
   models are trained to use. An action that fails says why, and the agent may try another way.

   Every action goes through the run's safeguards as the same action of the existing engine does, on the
   element it will really reach:
   - A click at a point is checked on what the browser itself says is at that point, through frames within
     frames and inside closed components, which no listing of the page shows.
   - A key that acts is checked as the click it amounts to: Enter in a field, a line break in typed text, and
     Space or Enter on a button. Text is typed with `type`, so that what the field would then hold can be
     checked before a character is sent. `key` presses keys that have a name (Tab, Escape, the arrows) and
     commands (a key with Control, Alt or Meta held); a character sent with `key` by itself or with Shift is
     typed text and is refused, wherever the focus is, so `key` is no way to put text where `type` would
     refuse it. A chord that pastes (Control or Meta with V, Shift with Insert) is refused and listed: what it
     would put into the page cannot be checked first.
   - A key press is keys held (Control, Shift, Alt, Meta) and then exactly one key; anything else is refused
     whole, so that no key is pressed without the check its kind calls for. The keys held during a click are
     those four and no other. One call presses at most 40 keys and repeats at most 20 times.
   - A window the page opens (a link or a form with a target of its own, a script) is closed, and nothing is
     loaded in it: the test has one window. The agent is told where it pointed and may open that address
     itself, in the one window and under every check.
   - Where the element cannot be established (a frame that cannot be read; a component that holds the keyboard
     focus and shows nothing of what is inside it), the action is refused and the agent is told to record it as
     not tested. Such a component can still be clicked; typing into a field inside one is not possible.
4. **It measures what a picture cannot settle.** `inspect` runs probes written in code, not by the model:
   pictures that did not load (their natural size, their failed requests, and whether this run or the site is
   the cause), text drawn over other text, text cut off by its container, a page wider than the window, wording
   that reads like a failure, errors on the console. They give places to look, not conclusions. The pictures that
   did load are measured as well (`pictures.ts`): which are squeezed or stretched, which have far more bytes than
   their size on the screen needs, and which have no description for someone who cannot see them (no alt text, or
   a file's name alone; WCAG 1.1.1). What counts as out of shape or as too many bytes is this engine's own rough
   rule, and is told as that. A picture cut to its frame on purpose, one marked as decoration, an icon, a stand-in
   for a picture to come and a difference of a few pixels are not listed. The bytes are those the browser was sent,
   from the run's own record, so a picture of another website is weighed too. What was not judged is counted, with
   why: not loaded, drawn from lines (SVG), of a size or with bytes that are not known, small enough to be an icon.
   The measuring ends after 2,000 pictures or 0.4 seconds, and says so where that was not all of them. A picture's
   address is never cut before secrets are taken out of it: one that is too long is not told.
   A press may take a picture out of the page, as one on a small photo puts another in the place of the large one. So
   where a page was brought a picture with many bytes, it is weighed before the next step that may change the page
   (`weighPictures`), and `inspect` tells of it also once it is shown no more, and says so, but not what took it away.
   The agent is told of a page also where it does not call `inspect` there (`told.ts`). Before each step that may change the
   window the whole page is measured, and at the end of the turn the agent is told once what was off there and was not
   told before, by `inspect` or by such a note: a line a kind, with how many there are and the worst of those that are
   known by name. The kinds are those of the pictures and of the speed below, judged by the same rules. A picture that is
   on every page is told once in a test, what moved once on each device, and a page with nothing off adds no word. A note has 900 characters, says how many
   it had no room for, and takes the page's words the way `inspect` does: what the page's fields hold is read first. This
   holds a step up for 1.5 s at most, after which nothing is told and the step goes on. A page that took over 0.3 s to
   measure is not measured so again until it is opened anew. Where a long conversation begins anew, its first message has
   the notes so far, in 1,500 characters.
   Beside these it tells two plain facts, which are no judgement of the page. One is which pictures took over 2.5 s to come
   once the page asked for them, by the browser's own record of its requests, with the three slowest named. The wait
   behind other files counts, and it is said so. That record keeps the first 250 requests to end, so on a full page
   the slowest are the ones that are missing: how many it has no record of is said too. The other is that the largest
   picture the page drew before the run acted on it was drawn over 2.5 s after the page began to come, where that is
   because the page asked for it late: a second or more after it began to come, and so late that the picture had not come
   within the 2.5 s. One that the page had in time and held back, behind a fade or a loading screen, is not told. This is
   of pictures alone, and not of a page's main content: it is not said of one
   that follows another of half its size, as the next of a row of slides, of one that stands over the page, or of one that
   fills the whole window, which the browser leaves out of its record. Of a picture that was slow at an earlier visit and is
   quick at this one, nothing is said.
   What moved by itself (0.1) and how long the page took to answer a press or a key of the run (200 ms) are read from
   the browser's own record (`speed.ts`), against the public limits for good of Core Web Vitals. Of what moved
   only what came before the run's first step on the page counts, for from then on the run may have set it off. Looking
   and waiting are no steps. It is not judged while the page or a picture on it is still loading, until that has had 15
   seconds: then it is judged, and what is still on its way is told. A page watched for less than 2.5 s is not said to
   be within the limit, and one the run did a step on before it had loaded is said to be not measured. The agent is
   told how long the page was watched, and how many of its requests this run had refused by then. The first line says
   of all of it that the machine a run is on may be slower or busier than a visitor's. A press is told as slow only past 500 ms, the
   limit for poor. Those past 200 ms, the limit for good, are counted and told as no fault by themselves. Of both only
   the page's own scripts and drawing count, for the run reads what it presses; a press that is slow for any other
   reason is counted as not judged. Where the browser lays a page out before it begins to draw, as it may after a press
   of the pointer, that is such a reason. A script of the run's that works in the page's own world (`preloading.ts`) is
   counted with the page's: the browser does not tell them apart. A page that changes its address without loading, but
   for the place in the page it names, has no such record of the view that may have come with it, and that is said.
   What came inside a frame is not in the record. All of it has 1,200 characters: where they do not hold it, the lists
   give way, and never the numbers.
   A place given as
   "in the window" is a point of the part that shows, so it can be pointed at. A finding carries the page and
   the picture of the view it was seen in. Code numbers every view of the window the agent is told something of,
   and ends each such result with the number (`[View 7.]`). A view is taken before the next step that may change
   the window, and at the end of a turn: where the window was, a picture of it with every secret covered, and
   the step, taken together and kept together (`Views`). Two pages opened and read in one turn are two views,
   though the agent is sent a picture of the last alone. A finding names the view it was seen in and is given
   all of it, also when the window has moved on since, or the page has changed or stopped answering: nothing is
   asked of the page then. A finding that names no view, or one there is not, is never refused for it: it has
   the window as it is when it is recorded, and a place to frame that was given for a view there is not is not
   framed in it. The finding is kept first in either case, before anything waits on the page or on a picture, so
   a page that freezes, closes or leaves the website takes no finding with it, and a picture that cannot be had
   is done without. The page named with a picture is the page pictured: where the window went to another address,
   or loaded a page, at any moment from just before the picture until just after it, the picture is not kept, and
   neither is one taken while the browser still fades from the view before. A page can also go on to another by
   itself between two steps, or during one. So every result carries the page it is of (`Outcome.at`), noted in
   the browser as its words are made and never later: a step that names the page it opened or scrolled is of the
   page it names, a step that only looks is of the page it began on, where the window stayed there until it had
   looked, and any other is of the page it left the window on. Only then is what the page's fields hold read, and
   the page is named only where it is still there after that. What the step or the run waits on from then on (an
   answer of the site that failed, the menu, the record of the step) cannot change it. What was told of a page
   the window has left since is a view of that page, without a picture. A window that goes on while a turn's last
   picture is taken is looked at once more, so that the words, the picture and the view are of one page. Where it
   went on during a look, while the fields were read, during a step that failed (whose words may quote the page
   it was tried on), or at that second look too, which page was seen is not known. The same holds for a page that
   did not open: it is neither the page before nor the one the browser then shows in its place. The view then
   says "not collected", and the agent is told beside it that the words and the picture may be of two pages, and
   to look again. Of the page the test begins on, the first message says nothing if it is gone by the time the
   message is sent. A page is known by two counts and not by its address: how often the address in the window has
   changed, and how many pages the window has loaded. A page that goes to another and comes back has therefore
   moved, and so has one that loads itself again at the same address. Addresses are only held against each other
   for that, whole and as the browser gives them: two that a record writes alike are two pages all the same.
   Neither count decides whether a finding is kept or which view it is of. What this leaves, in the main: which
   view a problem was seen in is the agent's word, and it can name the wrong one, or one with the problem outside
   the window (a view's number comes back with the result that shows it, so a finding recorded in the turn of
   that very step can only name an earlier one, and the agent is told to record it in a later turn); a result
   says what the page held as the step looked at it, and its view is pictured a moment later, so what showed only
   in between is not in the picture; a view past the memory kept for pictures (30 MB, the oldest first), one
   taken between two steps that takes longer than half a second once such views have taken 30 seconds of the
   test, and every view taken before the run learned what a field that holds a secret holds, has its page and no
   picture, so a page with a secret that keeps changing leaves the findings without; a page that changes its
   address (if only in its query) or loads itself again while it is looked at, or while its fields were read,
   leaves what was seen then without a page, and one that never stops doing so makes the picture that ends a turn
   take twice as long; a click is told with the name of what was clicked, and its view is of the page the click
   led to; `inspect` lists the errors in the browser's console and the requests that failed since the test began,
   those of earlier pages too, while its view is of the page it measured, and what the run tells of something a page
   did by itself (a dialog, a window it closed, a form or a move it stopped), or of a data request that was refused,
   comes with the last result of the turn, beside the view of what may be a later page: each says which page the
   window was on as it came, a request as it was asked for (of a line that came on several, the first two), and the
   agent is told to record a problem with it from a view of that page, but which view it names is its own word. A page
   that asks and changes its own address in one go may have the request told with the later address: the browser tells
   of the change first; and the line the browser itself writes to the console about a request that failed is told with
   the page of that moment, not of the request; a page that
   writes itself anew in place, with no load and at the same address, counts as the same page, so what was seen
   of it before may stand beside the title and the picture of what it shows after; a page whose secret fields
   hold the very words of a view's number has them taken out of what the agent is told, and its findings then
   have the window as it is; addresses are given without their query, and cut where they are very long, so two
   pages that differ only there read as one; a page that changes its content and its address one after the other,
   without loading anew, may be pictured between the two, with the content of one page and the address of the
   other. A view's number means nothing to whoever reads the report, so the agent is told to write none in its
   words. Code takes none out: a page can hold the same words itself, and then they are what was seen.
5. **It can revisit.** The checklist is the customer's asks, and the answers are the agent's own: it answers an
   item, and may change the answer after scrolling, after closing a dialog, after something loads. The items
   themselves are fixed when the instructions are read. What it comes across beyond them is recorded as a
   finding, not added as an item.
6. **A continuous session, and a fresh one where independence is the point.** The test runs in one browser
   session that stays open, so a dialog is answered once. A second look in that session is not independent of
   the first: the page remembers what was done in it. So the agent can ask for a fresh session. The browser is
   closed and a clean one opens at the page under test, with no cookies and no storage, under the same limits
   and the run's one set of safeguards. What it sees there of an earlier finding is recorded on that finding as
   "seen again from a clean start" or "not seen again", with the page and the picture of the view it was seen in
   there: a view of an earlier session is not taken for one. What the agent is told of the opening is of the page
   that opened, also where that page has gone on to another by the time it is told. Code refuses to record a
   second look made in the session the finding was recorded in, also where the view it names is of an earlier
   one, or in the turn that opened the fresh one (before anything of it was seen), and a test may open two fresh
   sessions at most to look again. Those its instructions call for come on top (below), up to eight in all. A finding seen twice by the same agent is still an observation, and the report says so; one
   not seen again is still reported, with both looks.
   *What the test looks at the website on* is a value of the session. The instructions are read, by the model and
   before a browser opens, for the devices and window sizes they name: a desktop window of 1280 by 800 where they
   name none, one of the size they give (from 320 by 480 to 1920 by 1080), a phone, or up to four of these. A size
   past those bounds is brought within them, and the report says what was asked and what was opened. Each device is
   looked at in a browser session of its own, so the agent goes from one to another with a fresh session. Every
   view, answer and finding is kept with the device it was seen on; a second look at a finding is made on the same
   one; and finish waits once for a device nothing was looked at on, and for an answer that rests on some of the devices alone. A device counts as looked at once the agent has
   had a turn after it was told something of the website there, by a picture or a reading, whether or not the device
   is still open by then: one that was opened and closed with nothing but its title told was not looked at, nor was one
   whose page did not open, until a later step opens one there. An answer
   keeps every device it was given on for as long as it stays the same: those of the views it names. One that names no
   view once the website was looked at on two is said to be seen on neither, and the agent is asked for the views. The
   report names a device never looked at, the checks not said to have been looked at on every device that the website was
   looked at on, a size not opened as asked and what was left out, and so does the result's own reason, for whoever
   reads only that.

   Where the instructions ask for a clean browser for each thing to check, the test may open one for each, up to the
   same eight. The agent is told how many there are, and the report says where not each is reported to have had one:
   where two were looked at in the same one, or may have been. This goes by what the agent says. A thing to check was
   looked at in the browser of each view its answers name, of each finding put down against it or named by its answer,
   and of the second look at one. An answer that names no view was seen in the one browser there was, where there was no
   more than one. With more, it is not known which of those open by then it was, so it may have been another's. The
   agent is asked for the view then, and may still say, or the finding that the answer rests on says it. No finding shows
   that something holds. Where an answer changes, the views of the old one say nothing of the new one, and where the old
   one never said where it was seen, that stays open. A finding says where a changed answer was seen only if it was put
   down, looked at again or named by an answer since the answer before, the one that brings the change included. One that
   an answer named says it for as long as the answer names it. One that could not be told, with no view and no finding,
   may have been tried anywhere or not at all: that counts for as long as it is the answer. This is worked out again after
   every answer, finding and second look (`own-sessions.ts`). In a shared test it is worked out as well for a part with
   one thing to check: it may put down a finding against another part's.

   *A press is made on what was checked.* A click names a place or an element, and the safeguards look at it before
   anything is done: at what was named, at what the press lands on where that is another thing (a button in the middle of
   an item, the one a component draws around words given to it), and at what the browser presses for it: what a label is
   for, or the button that sends a form when Enter is pressed in one of its fields. A page may change between that look
   and the press, and while the press is under way: a notice closes, a button is drawn under the pointer as it arrives,
   the same button says something else once the pointer goes down.

   So the press is judged in the page itself, in the instant it is made (`src/agent/press.ts`, the gate). A script of the
   engine's own is in every page and every frame before any script of the page. It hears each part of a press first: the
   button going down, coming up, the click, a key. It reads what that is about to land on with the safeguards' own
   reading, and nothing of the page runs in between. What still reads as what was let through goes on:

   - it is the same control, or one that reads the same, as in a list drawn anew, or the part of the page around it;
   - it does the same: it sends its form the same way to the same address, or leads to the same page. A link may take a
     note along as it is pressed ("?from=menu"), as sites do to count visits, if nothing in the note orders, pays or acts;
   - it says nothing a rule of the safeguards speaks of that it did not say before. A button that goes from "Show more" to
     "Loading" is still pressed. One that comes to say "Place order" is not, wherever on it that stands.

   Anything else is stopped there, with all that would follow. The page never hears of it, and the agent is told what is
   there now and that it was not pressed. The run does not press again by itself. Each of two or three clicks is judged
   by itself, and so are a drag, a box that is ticked, and the keys that press what has the focus. The button or the key
   coming up is a part of the press like any other: where it comes up on something else, the page does not hear of it.
   Where the browser made no click of a press, for the page took away what was pressed, the agent is told that as well.
   The browser follows a link, or sends a form, only once the page has heard of the click. So where it leads is looked
   at after each thing the page changes meanwhile, and once more as the browser says where it is going.

   This costs a turn on some ordinary pages, and a few presses for good. A button of its own that a row or a card shows
   while the pointer is on it is no part of what the row says, and changes nothing. Plain words do. A card that comes to
   say "Buy now" is stopped at the first press. The agent then looks again, and a second press is judged on what the
   card says by then. A row that comes to say "Delete", or a button with the hint "Edit, share or delete" in it, is
   stopped at the first press, and the safeguards refuse each one after it. A control that a layer covers for a moment
   as the pointer comes is stopped once. Where a page lays a layer over what is pressed while the button is down, and
   waits for it to come up there, the press is stopped and the layer may stay: the page behaves as if the button were
   still down, until it hears of another press or is loaded again.

   A link that a site gives another address as it is pressed ("/out?url=/teas") is stopped as well, each time it is
   given another one. The agent is told the address the link had, to open it by itself, where that is a plain path of
   the site ("/teas/green") and nothing in it names something that acts. One that asks for something ("/teas?page=2"),
   or that names an order or a basket, is not told: the agent hears that a second press goes where the link leads by
   then. A form that is given another address is stopped the first time, and a second press sends it where it goes by
   then. Where a list grows by a link that is given its next address before the page takes the press for itself, it does
   not grow for the agent.

   A drag is judged where it begins as a press is. Where it ends it is held to the words there: those on the place, and
   those on the small part of the page around it, whichever card or part they stand on. A place named as one where
   things are thrown away ("Recycle bin", "Deleted items") counts as one that deletes. So does one with a picture or a
   note of that on it, or on a part of the page close around it. A button there is another thing, and so is a picture
   that has the hand pointer for itself: they say nothing of the place, unless all the words beside such a picture ask
   for something to be let go there ("Drop here"). Any other picture on each card, or on each row of a list, speaks of
   that card or row alone where the page marks them as of one kind with what is drawn. So a list is put in order as
   usual where its rows have buttons. Where they have pictures, it is where the browser does the dragging, and not where
   the page moves the row itself, or a copy of it, along with the pointer: the picture on that lies at the place by
   then. A press on a folder of such a name is judged as any press is. "Cancel any time" is a promise of the page: on a
   picture or in a note it counts for nothing where all that is written there is that, a price and other promises ("No
   contract, cancel any time"). Written on the place itself, or around it, it counts as the rest does.

   Where any of what stands there deletes, pays or the like, the end is kept from the page
   from the moment the place says so. What the page did while the thing was being moved is done by then, and a place
   that comes to say so in the middle of the release stops the rest of it alone: the agent is told that the page heard a
   part, and to see what came of it. The same is done where a drag ends in the page of another frame, outside the page
   it began in, or at a place that cannot be read. It is the place itself that is judged: what lay there as the drag
   began, and what has come to lie over it since. The words that stood on what is drawn, or around it, say nothing
   against that itself, nor against what has come to the place with it. What stood there all along is held to its words,
   as those behind a row that is swept to the side, and so is what lies hidden behind the row itself, a button or words,
   once it shows, or where the row is let go of in its own place. So a row with a "Delete" behind it is not swept,
   although some pages would only show the button. A pointer and a finger are held to the same, on a desktop and on a
   phone, whichever event the page takes for the end: that the pointer, the button or the finger comes up, that
   something is dropped, that a drag the browser makes itself is over, or that a pointer is no longer kept for an
   element. Once one of them was refused, the page hears none of those that follow, and of no move of the pointer, press
   or key either, until it is loaded again. A place that says so of itself is refused before anything is held, and
   before the page is told of a finger. Nothing is taken back to where it began: that would press what lies there.

   This costs most on boards and in lists that are put in order by hand. Where the cards speak of none of that, they are
   dragged as usual. Where one card of a short column says "Pay invoice 12", "Invite Anna to the demo" or "Remove the
   old banner", no card is let go of anywhere in that column, and one line that says "Cancel the gym" does the same to a
   short list. That can be common on a real board, and an ordinary drag is then not made. Nothing is dragged into a
   frame, nor inside one that is drawn larger or smaller than its page. On a phone the same holds of a finger that only
   moves the page: one that ends on a button that says "Place order", or on a frame, is not made, and the agent can
   scroll instead. A page may be left holding the card, for it hears of no end at all: not of a touch that was broken
   off either, as many a page does then what it does at the end of one. So that no later step is taken for that end, a
   page that heard a drag begin, and not that it was over, hears of nothing more until it is loaded again: every press,
   key, hover, drag and entry in a field is refused, whatever it is of, and the agent is told to reload the page first.
   It can still look at the page, scroll it, wait, reload it and open an address. What the page had not saved is lost by
   that. The agent is told each time that the drag was not done, or that the page heard only a part of it, not to repeat
   it, and to report what depends on it as something that could not be checked. The report lists it among the actions
   that were declined, so that nobody reads it as a fault of the site.

   The gate is shut, and a step opens it for that step's press alone. A press on a page that has opened meanwhile, or in a
   frame nobody looked at, is stopped. Where the gate does not answer, nothing is pressed. The run speaks to the gate from
   outside the page's own world of script, so the page hears nothing of it, and what the page has done to its own events is
   not in the way. What a page's script presses by
   itself is no press of the run: it is held by the request rules, as all a page sends is.

   A phone is the same browser in a window of a phone's size, which tells the website it has a touch screen and nothing
   hovers. It is pressed and scrolled as with a mouse. A finger's own press is not used: the browser moves it to what
   can be pressed close by, and looks for what to press only once the finger has lifted, which may be something nobody
   looked at. What a page listens to a finger for is told to it all the same: the element that was checked, and no
   other, is sent the events of a touch before it is pressed, and of a finger drawn over it for a drag, for as long as
   it still reads as what was checked; if it comes to be something else, it is told that the touch was broken off, or,
   in a drag, nothing more. Where the page takes those for itself, no press or scroll follows, as on a phone. A drag it
   leaves alone scrolls what a finger there would scroll. A scroll tells of no finger, for what a touch there would set
   off was not checked. What this does not show: a page that asks whether an event is the browser's own, and one that
   throws away what is pressed the moment the pointer goes down, which a finger can press and a mouse cannot. The
   browser names a phone to the website, with its own name, version and the run's suffix as ever. It is not a real phone
   and not another browser, and the report says so. Two things of a phone are left out, so that a place in a picture is
   that place in the page, for a click, for the frame around a finding, and for the cover over a field that holds a
   secret: its two or three picture dots to a pixel, and its way of drawing a page small when the page does not say how
   wide a phone should draw it. `inspect` says so of such a page.

   *How a cookie notice is answered.* With nothing said, the agent accepts it, as most visitors do, so that
   everything the site offers is there to test. Where what is tested is the notice itself, or what the site does before
   an answer or after another one, the check comes first and the notice is answered as it needs. Where the
   instructions name an answer (accept, refuse, or choose in the settings), theirs comes first, in the cases they
   say it of. It is a reading given to the agent beside the instructions themselves; no code answers a notice. An
   answer stays for the session, so a case that asks for another one takes a fresh session. Where more answers are named
   than there were browsers the website was looked at in, on any of the devices, finish waits once, and the report says
   that not every one was tried from a clean start. It says each time that code did not check whether a notice was
   answered as asked.
7. **The page is data.** What a page shows reaches the model between `<page_content>` tags, and a page's title
   as "the page's own title"; the instructions say that nothing there is an instruction. More to the point, the
   limits are code: the request filter, the scope, the refusal of writes and the two constraints above do not
   depend on the model declining. A page's words are written into the report as words: they draw no link, no
   picture and no heading there. The characters markup is made of are written as themselves, and a word that a
   renderer would turn into a link by itself (an address, with its scheme or without, an e-mail address) is
   written as code. Wherever code tells the model something in its own voice (a step's outcome, where the
   window is, what `inspect` measured, a note about a refusal), a word that came from the page (a name, a
   path, a title, what a dialog said, the browser's words for a failure) is put in quotes and has its brackets
   and line breaks taken out, so a page cannot write a line that reads as the run's. The measurements run
   apart from the page's own script, which cannot change what they return.

   No character that is not seen is told or kept. Every word that is told to the model or written down (a
   step, a live line, a note, a finding, the brief, the report) first loses the Unicode format characters (the
   bidirectional controls, the zero-width characters, the soft hyphen, tags) and has a space for each control
   character; a line break and a tab stay. A name can otherwise read one way and be another, in a page's words
   as in the model's. A limit judges a name as it reads, in every run: the name of a control, the texts of
   its field and of its form, and a choice of a list lose the format characters before any rule reads them,
   so a button written "De", a zero-width character, "lete my account" is the button "Delete my account". An
   address is matched as it is written and as its percent signs decode, with nothing taken out: a character
   of this kind in an address is part of the address the server gets. Because the model asks by the name it
   was told, `find` looks for a word in both forms of a name, and a choice of a list that is written with
   such a character is chosen by the name it was told under.

   Only code writes the run's own mark. A check's note can end with "[Set by the run, not by the agent: …]",
   which whoever reads the report takes as the run's statement. A passage the model writes in that form (in
   any case, with its letters spaced, in full-width brackets, with a character that is not seen inside it,
   with up to three words between the bracket and "set by the run") is taken out of a note, a finding, a
   summary and the brief before anything is kept, and the place says that the agent wrote a passage in that
   form and that it was taken out.
8. **Refusals do not end a run, and are not ignored.** A refused request is still refused and recorded. A ping, a
   beacon or a tracking pixel cannot change what a page shows, and the run goes on. Anything else that was refused
   may have: a script, a frame, and any request a script sends to another website whose answer the page could
   read (a search, a query for data, a live connection, which the run closes as the page opens it). The run goes
   on, the model is told at its next turn, and the report says at its head that what follows may differ from
   what a visitor sees and is not definite. A refused action of the agent's own is refused as that action, and
   listed in the report with the other limits the run met, in fixed words that hold no address.

   The website's own refusals are told apart. A bot challenge, a firewall's block, a refusal of the page itself,
   "too many requests", and several refusals close together still end the test: the run does not press on
   against a website that has said no. One request for data answered 403 does not end it, whether it was sent
   on or just after an action or by the page itself (as it loads, or later). It is counted, the model is told
   that a website may answer an automated browser so and that this alone is no fault of the site, and the
   report says so at its head.

   Whose doing a finding is: the agent may name the resource a finding rests on, and code checks that name
   against the run's record of every request it refused (well past the 200 the report lists), by how the request
   was sent as well as where. Two cases are kept apart, and the report says which one a finding is:
   - *Tied by code.* The resource is a picture whose own request this run refused: the request for that very
     address, query included, sent as a picture, and not one the site itself answered badly. That is the run's
     doing.
   - *The agent's reading.* The run refused a request the page could have read the answer of, and the agent
     reads what it saw as the result. Code confirms the refusal, not the explanation.

   Either way the finding is reported apart, under "Put down to this run's limits, not to the website", and does
   not count against a checklist item: an item answered "does not hold" on nothing else is changed by code to
   "could not tell". A failure of the site's own is not the run's because the run refused a different request
   to the same address, and a kind of finding no refused request explains (wording, layout) is never moved. An
   item answered "holds" with a finding about the website recorded against it is at odds with itself, and is
   left as "could not tell": an item that asks for a check and one that asks for a report alike.

   The run does two more things to a page that are no refusal of a request, and both are told as the run's own
   doing, never as the website's:
   - *Dialogs of the browser.* A notice (`alert`) is closed, a confirmation or a question is cancelled, and a
     prompt on leaving is accepted, at once, because a page waits on them. The model is told at its next turn
     what the dialog said (as the page's words) and what the run chose; the report counts them under its
     limits and says at its head that nothing below is definite.
   - *Features the run's browser lacks.* So that nothing is sent past the request filter, every run takes
     `SharedWorker` and `fetchLater` away, has `navigator.sendBeacon` send nothing (it answers false), sends
     a `fetch` marked `keepalive` as an ordinary one, and never tells the page's script that the page is
     being left or hidden (its `pagehide`, `unload` and `freeze` listeners, and `visibilitychange` to hidden,
     do not run), so what a page does at that moment does not happen. It also loads nothing ahead (see
     "Loading ahead"): a page's rules for it are taken out of the page, so a script of the page that handles
     its own rules script afterwards may stop with an error that a visitor would not get. The standing
     instructions and every report say all of this; an error of that last kind is not marked by code. An
     error is tied to it by code only when it is the error the missing feature itself produces: an uncaught
     error that the browser raised, of the browser's own kind and with exactly its own message ("SharedWorker
     is not defined", "window.fetchLater is not a function"). `inspect` marks that one as caused by the run,
     and the report counts it and then says at its head that nothing below is definite. Everything else stays
     the site's: a line the page writes to its console, an error its script made itself in words of its own,
     any error that only mentions one of the names. One case cannot be told apart and is marked too: an error
     the page's script makes itself of the browser's own kind and with exactly the browser's words (it throws
     `new ReferenceError("fetchLater is not defined")` and does not catch it). `sendBeacon` throws nothing,
     so no error is ever tied to it. What a page does about a missing feature without that error (it catches
     it and shows a message of its own) is not tied to it by code; the standing words tell the agent what the
     browser lacks.

9. **What it reports.** Observations, each labelled "not independently verified", with the picture and any
   measurement. They never read as Passed by themselves. Verdicts stay with code, and with Phase 2. The records
   (`run.json`, `report.md`, the live log) hold no address with its query or fragment, in the model's words as
   in the run's own, and nothing that was typed: typed text is kept as its length, and keys as their names
   with every character among them replaced. An address in a record also loses a name and password written
   before its host, the value of a parameter named as a credential wherever it stands, and any part of its
   path that reads as a token (a long run of mixed letters and digits, an identifier in hexadecimal, whatever
   the engine's own redaction would cut). Pictures are kept where every
   scenario of a run keeps its evidence (`scenarios/agent/`). The live log tells the steps in the words every
   run's log uses, reports no comparison (the agent's answers are its own), and ends as every run's does.
   It has a picture of the window for the first step, and for each step that acted on an element: a click,
   a hover over a named element, a drag, a scroll to an element, typing, and a value entered, chosen or
   ticked in a field. Such a step also says where that element lies in its picture (`box`), as the engine's
   other runs do: its place and size, measured once the action is done and just before the picture is
   taken, and nothing the element shows. The element is measured again once the picture is taken, and the
   box is kept only when it lies at the very same place. There is no box when the element is gone, hidden,
   wholly outside the window or moved, when it is the page's body or the document itself, when the window
   has left the page it was on, when no picture is kept, or when measuring it does not answer within a
   second. A key, a scroll or a pointer moved at a place, a click on empty space, a page opened and a look
   at the window act on no element, and have none. A step names its page as the pipeline's steps do
   (`livePath`): by its path alone, with no query or fragment, never on another website, and clipped to 200
   characters followed by an ellipsis when it is longer. Before it is clipped, the path is judged whole, as
   the address writes it, escapes and all. First the run's secrets are replaced by a placeholder
   (`{{secret:...}}`), a "/" in them or not: the access given for the run, and the value of each cookie of 16
   characters or more that the target sets in answer to a page load sent with that access
   (`{{secret:access.cookie}}`), which lets its holder past the protection too. A secret is found as
   written, as `encodeURIComponent` writes it, and with every character in it other than a letter or a digit
   escaped the same way (each as `%2F`, or each as `%2f`). A value read from a field that holds a secret is
   found as written and as `encodeURIComponent` writes it, and reads `[not_shown]`: every space in the path is
   joined with "_" before the rules below are applied, so that what follows such a value in the same part is
   still judged with it. Then the rules every record keeps (`keptWords`) take out a parameter written after
   ";" or "&" (`;sid=abc`), and each part of the path, the last one included, reads "…" when it holds a
   UUID; 16 or more hexadecimal digits in a row; a run of 20 or more letters, digits and "_" with at least
   three letters and three digits; an escaped "?", "=" or "&" (`%3F`, `%3D`, `%26`); or, when the part
   holds a digit, "@" or "=", what the sanitiser of records takes out: an e-mail address written with its
   "@" and a dot in its domain, a signed token, a credential named outright (`token=...`), or 32 or more
   letters, digits, "_", "-" or "+" with no break. A path longer than 1,000 characters is not judged at all
   and reads "/…", so the work stays small however long the path is. Known limits, both because the filter
   reads a path as it is written and does not decode it: an e-mail address written with "%40" for its "@"
   is kept (`/u/jane.roe%40example.com/profile` is written as it is), and so is anything else that the rules
   would find only once an escape is decoded; and a secret of the run's, or a value read from a field that
   holds one, is not found when only some of its characters are escaped (only its "/" as `%2F`, with a "+"
   or "=" left as written) or when it is escaped twice. A later rebuild of the filter is to decode what it
   judges.
   Every turn, the one that ends the test included, ends with a look at the window as the turn left it,
   whatever the turn did, a wait or the model's own picture included. A test that ends between turns (on
   replies with no step, a refusal, a reply cut off, a model that could not be asked, a limit met as it was
   asked) ends with one more look, taken within 3 seconds or not at all. Both are taken while the browser is
   open and before the live log ends. A look is kept only when its bytes differ from those of the last
   picture the live log shows, of any kind. A page that changed since, by itself or through the turn's
   steps, is pictured again: a line added, a figure changed for one as long, a line faded in and a field
   filled in by the page are all seen. A page that did not change keeps the last picture as the last in the
   live view, a step's box included. After a step that leaves a text field with the focus, the box is often
   replaced by the next picture, because the blinking caret makes the two pictures differ. A test that ends
   because a step was abandoned (the page stopped responding, or the run's time ran out) takes no closing
   look: nothing waits on the page then, and the live view may stay on an older picture than the window.
   A picture counts as shown only once the event that names it is written. One whose event the live log
   left out (a line too long, past its limit on events) is removed, unless deleting the file fails, and the
   next look is compared with the picture shown before it. The element is held only while a live log is
   written, and let go after every step, one that failed included. No picture of another website is kept
   for the live log: the window is looked at before every such picture is taken, and again once it is
   taken, before it is kept. A picture can still be taken and then thrown away, when the window leaves the
   website between the two looks. This matters because the run no longer brings the window back once the
   safeguards have stopped the test. A step still being told when the test ends is not told, and its picture
   is not kept. The test's title in the live log is the model's reading of the instructions, through the
   same rules (`keptWords`, once the run's secrets are taken out), whole, and then cut to 200 characters;
   the live log clips it again, to 160 characters followed by an ellipsis. Of a reading longer than 1,000
   characters, only the first 1,000 are filtered, which bounds the work. When the 1,000th is not blank
   space, the last word they hold is left out whole, even one that ends exactly at the cut, since the cut may
   have split it: once the filter has shortened what comes before, what was left of a token cut short would
   no longer read as one, and could be shown. A title that is empty or only blank space reads "Website test".
10. **Which model drives is measured**, on the benchmark, for accuracy, time and cost, under the $2 limit of a
    run. The targets for the homepage test are three minutes and one dollar: targets to validate, not promises.

## Secrets

A field holds a secret by what it is for, not only by its type: a password field; a field whose name, label,
placeholder or autocomplete purpose says password, passcode, card number, security code, one-time or
verification code, key, token, secret or PIN; a field drawn as dots. The browser itself is asked for every
field of the page, so one inside a closed component or a frame is found as one in the page is.

- *In pictures.* Every such field is covered in every picture, given to the model or kept. A frame that holds
  one is covered whole. So is every other place where the page draws a kept value as text of its own: in a text
  of the page (also one that several elements make up, one in an open or a closed component, a choice of a
  list), in the words of a button, in a placeholder, in the words that stand for a picture; a frame whose text
  shows one is covered whole. A field that holds a kept value among other words is covered as a secret field is.
  Where a secret is drawn and its place cannot be read, or the page repeats a kept value in more places than are
  looked up for one picture (300), no picture is given or kept, and the model is told why. A picture held back
  for a later finding (a view's) covers what was known when it was taken: as soon as the run learns another
  value, every picture held so far is let go. So it is where the value is one that is not kept (the run's own
  words, or one past the most that are kept): from then on a field that holds just that value is covered in
  every picture, also while it shows it, though no words are taken out for it. A value of one or two characters
  is not read at all: it is covered in a field that hides it, and stays in a picture taken while the field still
  showed it. On a page with very many secret values the pictures held so far may be let go at every reading, and
  its findings then have none. A picture during which the run learned a value is not kept as evidence at all.
  While the browser fades from the view before into the one that is there now, in the page or in a frame of it, a
  picture may show fields that no document holds any more. While such a fade is seen to go on, no picture is given
  to the model, kept, or shown in the live record. One of the page itself is waited for first: a second at most for
  a picture of the test's, half a second for one of the live record.
- *In words.* The line of such a field in a listing says only that it holds a secret. What each holds is read at
  every step, once the step has looked or acted and before its words are made, and kept for the rest of the test (a
  field that is removed, or switched to show its value, changes nothing). That text is then taken out of everything the
  model is given and everything the records keep, wherever the page repeats it: a title, a name, an error, the
  markup of what covers a control, a console line, the model's own words in a finding or a note. A value of
  eight characters or more is taken out wherever it stands; a shorter one where it stands as a word of its
  own. A run of whitespace in a value matches any run of whitespace (a page draws a line break as a space).
  A long value is kept too, up to its first 20,000 characters: a key pasted into a text area. Of a value of 32
  characters or more, any piece of 16 characters or more is taken out as well, since a page, or a record that
  is cut to a length, may show only part of it. If the fields of a page cannot be read, nothing of the page
  is given out.
- *Cut last.* What a page's words are told in is limited (a name to 80 characters, an address to 200 or 300),
  and a value cut in two is not known again. So the page's words stand in a sentence of the run's own whole,
  between marks and with their length beside them (`whole`), until the sentence leaves the run. There
  (`AgentBrowser.leaving`), the fields having been read after the words were gathered, the values are taken out,
  the words are cut, and they are set in quotes. The result of every step in the browser, every note, and the
  reason a safeguard ended a test go through it; so do the texts a page is measured for, which are gathered
  inside the page, where no value is known. The functions that cut (`pageWords`, `quoted`) take only words
  `AgentBrowser.takenOut` gave (the type `TakenOut`), which finds a value also where the page writes characters
  of the format class into it (a zero-width space). The type is a help to whoever adds a sentence, and no proof:
  words can still be cut by other means before they come there. A page can write the marks as well. They are taken out of what it says before that
  goes into a sentence, also where its text is handed over at length (`fromPage`) or a line of its console is.
- *Not the run's own words.* A page decides what its fields hold, so a field of a secret's purpose could hold
  the run's own words (the mark the page's text opens with, a label, the sentence of a refusal) and have them
  taken out of everything the model is told and everything that is written down. Two rules keep that from
  happening. A value that stands in the run's own fixed words is not kept at all: eight characters or more
  anywhere in them, a shorter one as a word of its own. A value without a letter in it (a code of digits) is
  always kept. And where a kept value is found, any run of twelve
  characters or more inside it that stands in those words is left standing, and only the rest is taken out.
  The run's fixed words are read from its own source (the agent's files and those of the steps it takes), so
  a sentence that is added later is covered without a list to keep. If the source cannot be read, every
  value is kept as before. Taking the page's words out where they enter, and never touching the run's, would
  be the cleaner rule; the page's words enter in too many places for that to be a small change, and the last
  pass over the records works on whole sentences. What this leaves is under "What it cannot do yet".
- *A page with very many fields.* Inputs that are no field and draw no text (hidden ones, checkboxes and their
  like) are never asked, however many a page has. Up to 1,500 fields are asked one by one through the
  browser's own channel, which reaches into closed components. Past that, the fields of each document are
  asked together, which reaches all but those in closed components, and those are asked one by one. Only a
  page with more than 1,500 fields in closed components, or more than 30,000 in one document, is not read
  whole: then no picture is given or kept, the model is told that asking again does not change that, and the
  page can still be read as text.
- A value that is typed is not kept by any record: see "What it reports".

## A look over what is within reach

Where the instructions ask for problems to be looked for (an item of kind "report") and do not keep the test to
its start page, finish waits for a look over the rest of the site within reach. Code notes, in a world of
script of the run's own, the pages the site's menu links to (from the first page that shows a menu) and the
forms that only look something up, and which of them the window has opened or sent. A form counts as looked at
once it was used in two ways: one answer of a search or a sorted list says little of whether it works. That is
one of its own fields sent with one value and then with another, so another page of the same answer is not a
second way. Of a form that combines several (a search and an order), one field used in two ways is enough. Where a
page's script sends other names than the fields have, the form counts as used once at most, and finish may wait
for it although it was used. At most six forms are noted, three of them sent to one address, and 500 addresses,
a very long one without its query: a page writes its own address, and may make it any length. A page the window shows
counts as opened however it came there, so a single-page site that moves by its own script is counted too.
An address of the menu that acts when it is opened, deletes, clears what a visitor holds, or ends a visit
(signing out, in some of the languages sites are written in), is not listed. A form is listed only where it
would be let through as one that only looks something up (see "Submit no form"), whether or not forms are ruled
out. Where the instructions, as read before the test began, rule out searching, sorting or filtering (the
model's reading, see "Submit no form"), no form is listed.

The machine-readable report keeps, for each form noted, in how many different ways it was used, as far as code can
tell (`lookupWays`). They are numbers alone: which form it was and what it was used with are not kept, since an
address with its query may hold what somebody typed. The report in words says nothing of them.

When the agent first calls finish with every item answered and anything of that left, it is told what, in
quotes as the page's words, and asked to look where an item covers it. Finish waits a second time, and never a
third, for a form that was used in one way at most, as far as code can tell, whether the agent was told of it the first
time or first used it after that: a form that could be used once can usually be used again. It does not wait again for
a page or a form that nothing says was opened or used, as it may be one the agent cannot open or use. The agent is
asked to say in its summary why it left something, and code does not read what it says: one that gave a reason is held
the second time all the same, and told to call finish again with the same summary, and one that gave none is let go
the third time. Nor does code judge whether a second way of using a form was a telling one. A form whose second way
code cannot see is held for twice although it was used: one whose script sends other names than its fields have, and a
filter with one box to tick, which sends nothing when it is not ticked. The live log tells such a finish as the agent
writing down what it saw, which is what it did: nothing in it went wrong, and the test goes on. A finish sent back
because an item has no answer writes nothing down, and the live log is not told of it. The run's own record keeps both
as a finish that was not carried out. Finish waits for this look only while there is room for at least 20 turns and no
more than three quarters of the run's money and time is spent, or half of it in a test that several browsers share. A test may take 150 turns. That is a backstop against one that goes
round and round: its money, its tokens and its time are meant to end it. So the room is the turns that are left, or as
many as what is left of the tokens holds by what a turn took so far, where that is fewer (`turnsToGo`). The agent is told
how many that is, and when five of its turns are left it is told again.
Where the run itself then ends the test (a limit of its turns, cost or time, the agent stopping without a call, or a
model that could not be asked), the test ends as finished, with the summary given last, and the report says that the
look was cut short and by what. Credentials the model service does not take fail the whole run, as always. Where a
safeguard ends the test, also while the model is asked, or the page ends it during a step, or the model declines to go
on, it ends as it always did: a test that finish had waited in can so end as one that could not finish, where it would
have been finished without the wait. What was found by then is kept, but not the summary.

## A page opened by its address

A website may leave out of account what it does not know in an address, and show the page as if it were not there. A list
opened with a guessed word for its order is the list in no order at all. An agent that opens such an address to save a
step, and compares what it sees with the order it asked for, reports a control as broken that it never used.

So the agent is told, each time it opens an address with a query (also one in the fragment) other than that of the page
under test: this page does not show yet whether a control works, so use the one on the page to judge it. It is told in
the result of that very step, and nothing of the address is repeated. That is all. Which words of an address the website
knows is not something code can tell for every website, so code does not try, holds no finding back for it, and never
decides that a problem is not one. Whether the agent keeps to it is the agent's.

## What was tried of each item

An item of the checklist is answered once, and one look can answer it. Where it holds several rules ("the name, the
date and the total are right"), one of them that fails settles the answer, and the test could end with the others
never tried. So beside the answers the test keeps a list of what was tried (`agent/cases.ts`).

- **Rules.** The call that reads the instructions also lists the separate rules each item holds, in the writer's
  words, at most 8. An item that says one thing is one rule by itself. The agent may add rules to an item that the
  site states about itself and the item rests on (a limit on its help page), at most 8 to each. It cannot add items,
  so the test does not get wider than what was asked.
- **Cases.** Before it tries a rule the agent writes down, with `update_cases`, what it will try, what should then
  happen, and what says so: the instructions, the site itself, or how such a thing is normally used. The ordinary case
  comes first, then the one or two most likely to show a fault. A rule has at most 4 cases, and a test 40, but that the
  first case of a rule is always taken.
- **What code holds.** A result rests on a view no older than the one there was as the case was written down;
  something the agent has already seen may be written down with its result at once. A case or a rule that was not
  tried has a reason (`not_tried`). What came of a case on one device is not overwritten from another: there it is a
  case of its own, and a rule that was tried is not closed as a whole from a device that no case of it is on. That one
  case of a rule is enough is another thing to say (`no_more_needed`): only of a rule that was tried, and it closes no
  case. An entry that cannot be taken costs the others nothing, and stops nothing that follows it in the same reply.
  Which cases fit a rule, what should happen and whether it did are the model's to say, and code does not check them.
- **The site's own rules are asked for.** An item that points to rules on a page ("as the help page says") is read as
  one rule, and a case or two of that would settle it, however many rules the page states. So where a case rests on what
  the site says and no rule of the site's is written down for its item, the answer to the list asks for them: each thing
  the site says there as a rule of its own, and each tried by itself, as far as the instructions do not rule it out. That
  is said once of an item as the case is written down, and once more at finish, as one of the three times it waits. A
  rule that is added counts as going on, so finish waits for it to be tried or closed. In a shared test the part that is
  not on the first device is not asked to try limits. What the page says is the agent's to read:
  code knows that none is written down, and not how many there are. Where its rules say all of it already, it goes on.
- **Finish waits for it.** After everything else it waits for, finish names the rules nobody has tried, the cases
  still open, the rules tried in one case with no reason given for leaving it at that, the problems no finding is
  named for, and once each the items said to hold although a case of theirs is a problem, or although the agent says that
  it tried none of it. One case is asked to be more on
  the first device alone. A rule the site states is named as that, and what is in quotes is said to be no instruction.
  It tells how much may still be sent, and where that is nothing the agent closes what needs it. It waits at most three
  times, again only where something was settled since, only while there is room for 8 turns, and never once the test was
  told to end. A finish in the same reply as an entry that was not taken comes back with what was not, for a problem may stand in
  it: that is one of the three times, whatever else is settled and however many turns are left. A model that never uses
  the list is told once, and its next finish is the end.
- **A test that would end early is told so, once.** Where finish waits for nothing more and there is still room for a
  look over the site (room for 20 turns, a quarter of the money and of the time, and half of both in a shared test), it names the rules closed without a try and
  those tried in one or two cases with nothing wrong found (of controls it asks for one of each kind), and says what the test has used of its turns, its time and
  its money, how many pages of the site it opened, and how much may still be sent. A rule that can take no other case is
  not named, and it is told to do only what the instructions do not rule out. An agent may close a rule for want of turns while most of them are
  left, or say of all pages what it saw of two. Code does not judge its reasons and changes no answer: the next finish
  is the end, with whatever stands then. A rule with a problem is settled and is not named, and an agent that wrote
  nothing down is not told, for there is nothing to go by. A test that was told so had all it needed to end: where a page
  then stops answering, or the model declines, its answers and its summary stand, as after a limit below. What a
  safeguard stops stays stopped, and a fresh browser that does not open ends the test as before. A small test that is really done takes one turn more for this.
- **Nor does it end with most pages of one form unopened.** At the end of each turn code notes the pages that what the
  window shows links to, by the form of their address: the same but for the last part, where a number on the way counts
  as any other. What stands after such a number is named as a page's title only where it is that one's own, or where the
  number is of a date: of what stands under each of several numbers, and may be what is done with them, only what the
  agent itself opened one of. Where a test opened two or more of a form of which five or more are known, and some are left, finish
  names them (up to 30 of a form, 45 in all and 6,000 characters) and says that an item about all of something is about
  these too. A test that looks for problems in general is told where it opened one alone. Of a form that the agent opened
  none of, nothing is said: what it did not choose itself is not put to it. Finish waits for this while there is that
  same room, at most three times, and of each form again only where one of the pages left was opened since. Code knows
  what was opened, and not whether an item is about it: that is the agent's to say, and no answer changes by it. The
  report says something of it only where a limit then ends the test before the agent finished again (`reachCutShort`).
  Left out are links in a menu and at the head or foot of every page, those no visitor can see, files (any ending but that of
  an html, asp or jsp page, so a page with another ending or with a dot in its name too), other websites, searches and filters where the instructions rule them out, whatever has a word in its address that may say it acts
  (`mayBeNamed`, as an address the agent is told to open by itself; an ordinary title with such a word in it is left out
  too), and an address with a query or of more than 200 characters as it reads. So entries told apart by a query alone,
  or by a part before the last, are not named, and one that stands under two addresses may be named although it was
  opened. Of a shared test each part is told of its own. At most 40 forms and 60 addresses of each are kept, out of
  the first 500 links of a page. Nothing is opened by this: the agent opens what it chooses, one page
  after another, within the limits of the test.
- **Where the run itself then ends the test** (a limit, a reply that was cut off twice in a row, a model that could not be asked),
  every item has its answer, so it is no test that could not be finished. Its result does not say that the agent
  finished either: it begins with what ended the test, and says that the summary is from before that. So it is after the
  look above too (`casesCutShort`, `reachCutShort`).

One thing in the list changes an answer. An item said to hold of which every rule is closed with a reason, and none
was tried, would read as "no problem found" of something nobody tried. Finish names it once, and where it still stands
so at the end the answer becomes "could not tell", with the reason (`NONE_TRIED`). A shared test is judged on its one
list. Where merely nothing is written down of a rule the answer stays. Nothing else in the list changes an answer or a
verdict, and nothing in it reads as a pass. The report says beside each item how many of its rules are recorded as
tried and which are not, with the reason. It lists every case under "What was tried". The result of the run says how
many rules were not tried, as far as the agent recorded, and apart from those for how many it wrote down no result. It
may have looked at one of these and not said so: nothing is known of them, so they are not called untried. The record
keeps up to 2,000 characters of each text, and the report fewer: what is cut ends in "…", and nothing the agent wrote
is cut before the secrets the test learned of are taken out. In the record `why` holds the agent's words alone, and
`noWhy` what code knows where it gave none. A case that is still "to try" at the end has no result written down, which
is all that is said of it, and of its rule: that one is not called untried because another case of it was closed.

A rule that was tried on one device says nothing of another. So at the end each rule that was tried names the devices its
item is asked on that no result of it is of (`notOn`), with the reason the agent gave there or what code knows, and that
stands beside the item too. Finish does not wait for it.

A shared test has one list: a rule counts as not tried only where every part says that it did not try it. Where one part
tried it, the reason of a part that could not is kept with its device in the same way. Where the two were on the same
device, for two answers to a cookie notice, it also says in which part that was.

What may be sent does not change: the same limits hold, and a case that needs a form with other values is one more
sending against them.

### The last call near a limit

More cases take more turns, and an agent that keeps its answers for the end would leave none at a limit. Each part of
a shared test is told in good time to write down its answers and end. A test with one browser is told the same, by the
same rules: with three turns left, or when what is left of the tokens, the money or the time is about what three more
turns and the last answers take. It is told once, and finish then waits for nothing more to be tried or looked at. It is
asked for its answers, its findings and the end, and not for the list of what it tried: a reply that is cut off loses
all of it.
The report names the limit that was near (`askedToEnd`). A test that goes on all the same is ended by its limit, as
before.

*What a call can cost.* A test may run behind a service in front of the model that holds it to the same limit. Before it
sends a call on, such a service sets aside the most that call can cost, and it refuses the call where that and what it has
charged pass the limit. So a turn of the agent's conversation asks for as much room here (`Budget.worstTurn`): the prompt
with a margin of 5% and 1,000 tokens, as a cache write, and the longest answer, both twice where the API may have another
model answer a declined request, because both attempts are billed. All of it is at list prices. What is kept for the last
call as the conversation grows goes by the same sum. For the other calls of the engine nothing changes. Of several
browsers fewer can ask at the same moment.

### A long conversation goes on afresh

Every turn sends the whole conversation again. A long one makes each further turn dearer, and leaves less room under the
limits for what is still open (`agent/afresh.ts`).

- *When.* The conversation takes 70,000 tokens or more and at least twice what it took at its first reply, something is
  open (an item with no answer, a rule that finish would wait for, or one that a test which would end early was told of),
  more than eight turns are left, and the agent was not told to end.
- *What is asked.* The agent is told one reply before. It is to record what it has not, and to write what it needs to go
  on (`notes`, a field of `update_cases`; it is given at most 2,000 characters of them again). Where something of that
  reply was not taken, it is asked once more, and no more than once. Notes of both replies are kept.
- *What begins anew.* The messages, and what is worked out from them: how long the conversation is, what its turns take,
  and how many pictures are in it. The system text and the tools stay as they are.
- *What goes on.* The browser and its session, the turns, the views and their numbers, the findings, the answers, the
  cases, what was sent, the accounts, the limits, the live picture and the replay. An earlier view can still be named.
- *The first message.* Code writes it. It begins with the instructions, the checklist and the limits, word for word as at
  the start. Then come the answers with the devices they were seen on, the findings, the rules the site states that the
  agent added, the cases, what was sent and what is left, and the summary that finish held back. Of what did not go
  through, the last are named: eight requests the run refused and four the website answered with 403, both in the browser
  session that is open and with how many there were in all, and eight kinds of step not carried out. Then what came of
  the last reply (of a step that only looked, that its answer was not seen), the agent's notes, with the turn they are of
  where it wrote none in its last reply, and the window as it is now with a picture. Words of a page and of the agent
  stand in quotes and on one line, with every secret taken out before they are cut. The notes are said to be no
  instruction.
- *What is asked again.* Finish waits once for an item with no answer and for a device not looked at. In the new
  conversation it waits for them once more, for the agent no longer knows that it did.
- *What it changes for a reader.* Nothing. `run.json` counts how often it happened (`startedAfresh`); the report does not
  say it.

Every test in one browser does this, also one that only reads. A test that several browsers share does not. Each part of one
is short already, and the parts work out together when they have to end.

Measured with a scripted model behind a stand-in for such a service, with the limits of a run as they were while a test
took 60 turns at most ($2, 3,000,000 tokens). Turns in all, and the limit that the agent was told to end for:

| Growth a turn | In one conversation | Going on afresh |
|---|---|---|
| 3,000 tokens | 40, tokens | 59, turns |
| 4,000 tokens | 35, tokens | 59, turns |
| 5,000 tokens | 32, tokens | 54, cost |
| 8,000 tokens | 22, cost | 44, cost |

No call was refused. With one attempt counted and no margin, the service refused a call before the test had ended: from
6,000 tokens a turn on where the conversation goes on afresh, and from 7,000 in one conversation. What a real agent forgets
by going on afresh, and whether it then finds more, no test here can say.

Since a test may take 150 turns, a long one in one browser ends at the limit on tokens, not at the one on cost. Measured
with a scripted model at the prices of the default one, in a conversation that begins with 20,000 tokens: turns in all,
what they cost, and the limit that the agent was told to end for, by the limit on tokens (`--max-tokens`).

| Growth a turn | 3,000,000 (as set) | 5,000,000 | 7,000,000 |
|---|---|---|---|
| 2,000 tokens | 67, $0.84, tokens | 107, $1.35, tokens | 132, $1.66, cost |
| 3,000 tokens | 65, $0.99, tokens | 107, $1.63, tokens | 109, $1.66, cost |
| 4,000 tokens | 60, $1.07, tokens | 90, $1.61, cost | 90, $1.61, cost |

What is kept back for the last answers is why the cost ends it before $2. The limit on tokens was not changed: whoever
runs the engine can set it higher, and the limit on cost holds as before.

## A page that stops responding

A page can run a script that never ends, or show dialog after dialog. Each step has a time limit (45 seconds,
more for a wait by what it was asked to wait, and longer for opening a browser), the run's own time limit is
held while a step is under way, and more than ten dialogs one after another within one step count as a page
that will not stop (one after another: each within two seconds of the one before; a step of the run's own
tools begins a new count as a step in the browser does). The test then ends as one that could not finish
("blocked"), the step is recorded as not ended, the answers given before it are kept, and the browser is
closed without waiting on the page.

## Where the limits are held

An earlier version of this core decided, before each action, whether the element it was about to reach would
leave the page or send a form, and refused the action if so. An independent review showed how much that
misses: a button outside its form, a label, a field that submits when its value changes, a key held during a
click, a control inside a frame drawn at another scale. Predicting what a page will do from how it looks cannot
be made complete.

So each limit is now held at the point where it would take effect, in the browser, whatever started it:

- **Sending a form.** With "submit no form", any navigation the browser itself says began with a form being
  sent is stopped before its request leaves, as is any navigation that is not a plain read. The one exception
  is a form that only looks something up (above), while a step acts on one of its controls, unless looking
  something up was ruled out too. Where it was, and forms are not ruled out, a form the browser sends is
  stopped the same way where it is the form a step acts on and shows a sign of looking something up, or where
  it is sent with GET and is not the form a step acts on, read whole. Where the browser
  says more than one thing of the same address at once (a form sent, and a script asking for the same
  address), the form is what counts. A form sent by script as a background request is a write, and the request
  filter refuses it as it always has.
- **Leaving the page.** With "stay on this page", any navigation of the window to another page is stopped
  before its request leaves. The same path with another query is the same page, so that navigation goes
  through; one to an address that acts when opened does not, whatever the limits.
- **Another window.** A window the page opens gets nothing from the network, whatever the limits and wherever
  it points, so a form or a link with a target of its own is no way round the two rules above.
- **Another website.** A navigation of the window to another website is stopped before its request leaves,
  whoever began it.
- **An address that acts when opened** (it unsubscribes, it confirms a deletion) is not opened, by the agent or
  by the page. The address is matched as written and as its percent signs decode (`/%75nsubscribe`); this
  one is a correction to code every run shares.
- **What a click names.** A click at a place names whatever is there. When that lies in a control (a button,
  a link), the control's whole name is judged, as in every run. When it lies in none (a container, the page's
  body), an agent session judges the words that are directly in that element and not those of everything
  inside it: a `div` that says "Delete" is still refused, and a click on empty space is not refused because
  the page has a "Remove" somewhere. What the page draws as something to press, although its markup makes it
  no control (an element under the hand pointer, as far up as the pointer holds, or one with a click handler
  written on it), is judged by all its words as a control is: a press on the icon beside "Remove all" is a
  press on "Remove all". That holds only while the element is small: its words are few (120 characters at
  most) and it covers less than half the window. A wrapper of the whole application that carries a click
  handler is no button, and neither is a card with a paragraph in it. Where the page's body or the document
  itself carries the hand pointer, the pointer says nothing anywhere on that page. The page's body is never
  taken for something to press. A click that meets the body or the document is told and recorded as "the
  page's background", with none of the page's words: the document's text holds its title and its style sheet
  too. Enter or Space with nothing focused is a key and no more.
- **Loading ahead.** A page can tell the browser to load other pages before anyone asks for them (speculation
  rules: a `script` of that type in the page, or a file of rules named in a response header). The browser
  sends those requests itself, past every rule above: they are not shown to the request filter, to the
  safeguards or to the record, so a page could have an address that acts when opened, or another website,
  asked for without the run seeing it. No switch of the browser turns this off (several were tried; none
  stopped a prefetch). So the rules are kept from the browser, in three places (`execute/preloading.ts`), in
  every run that is held to safeguards or limits what may be sent, the default pipeline's among them:
  - a script in the page removes every rules script the moment it enters the document, before the browser
    reads it, however it got there (parsed, added, retyped, written, inside an open component). It uses
    nothing the page's own script can replace once it has started;
  - the header that names a rules file is taken off every document the run answers, and a request for a file
    a document named is answered with an empty set of rules;
  - for rules inside a closed component that the page's markup builds, which no script in the page can
    reach, the browser's own notice of a rule set is used to take the script out.
  In such a run the browser therefore loads nothing ahead for a page written in the ordinary way, and no load
  that waits on the pointer for any page (the two cases left are under "Known limits"). A page that depends
  on a preloaded or prerendered page behaves as it does in a browser without that feature. The page can tell
  that its rules script is gone once it has put it in: one that then replaces the script where it stood is
  told by the browser that it is not there, and that error is reported as the website's.
- **Redirects.** The request rules see the first address of a navigation. Where the site answers with a
  redirect, the browser asks for the next address by itself; the run has the browser hold every request for a
  document, each hop of a redirect among them, and refuses a hop to an address that acts when opened (in any
  frame) and a hop of the window to another website, before it is sent. The other website is asked nothing.
- **From the first request.** The limits are in force before the start address is asked for, so what the start
  page does by itself as it loads (a move by script, a form it sends) is held to them as everything after is.
  A start address that the site answers with a redirect to an address that acts opens nothing, and the test
  ends there.

The checks made before an action remain, because they give the agent a better answer sooner ("that would send
a form", before anything is pressed). They are no longer what the limit rests on.

One rule for the code follows from how it is built: a function that runs inside the page must name no function
within itself. The build step wraps a named inner function in a helper that does not exist in the page, the
call fails there, and a check that fails silently reads as "nothing found". A test scans the page functions
for this.

Another: what the code asks of a page is to be asked apart from the page's own script, through
`src/execute/apart.ts` or in the run's own world of script. It then runs on the same document, where nothing the
page's script has replaced is in the way.

## What it cannot do yet

- A control whose element cannot be established is refused, not tried: one in a frame that cannot be read, or
  Enter and Space on a component that holds the focus and shows nothing of its inside. Typing into a field
  inside such a component is not possible.
- A press is held to what can be read of the page in the instant it is made: words, kind, address, form. What a page's own
  script then does with a press that was let through cannot be read, and is held by the request rules alone. The words are
  the safeguards' own lists; a control that says something none of them knows reads as harmless, there and here.
- What the page changes in a control as it is pressed can keep the press from it although a visitor's would have gone
  through: a link that leads elsewhere each time it is touched, a part of the page that is another part by the time the
  button comes up. The agent is told so each time, and may look again and press what is there now.
- On the phone, a menu that opens as a mouse comes near and closes at a click ends closed, for the pointer comes near
  before it clicks. Two or three clicks at once tell the page of no finger there. "Phone" is a window of a phone's size:
  no real phone was tried, and not Safari.
- A request a page's script sends to another website is refused when it is a write, as in every run. Many
  commercial pages search or load their catalogue that way, so on those the report will carry the "may differ
  from what a visitor sees" line. That is the standing policy, not a choice of this core.
- A page that sends the window to another website each time it is brought back ends with an empty window.
- A start address that redirects to another host (a bare domain to its `www`) must be given as the final host:
  the redirect is refused as one to another website.
- A short token in a path that reads as an ordinary word or number is kept in the records as part of the path.
  To the model an address of the site is given with its query and fragment, as the page's words in quotes,
  with the values of parameters named as credentials taken out of both; the records keep the path alone.
- A page that needs a second window (a pop-up it opens) cannot be tested in it: the window is closed, and the
  agent can only open its address in the one window.
- A shortcut of a page that is a single character ("?" for help, "j" for next) cannot be pressed: a character
  sent as a key is refused wherever the focus is.
- A harmless page can end the test as "the website refused automated access". The detection of a challenge
  page, which the agent core shares with every run, goes by a page's title and by the names its elements
  carry, and an ordinary page can match (a title that begins "Security check", a form named for a
  "challenge"). The test ends as one that could not finish, not as a finding against the site.
- A move the page makes by itself while a click is under way (a timer that fires then) is recorded as that
  click's doing: the browser says why a navigation began, not which input began it.
- Why a navigation began is kept for the window and for the frames within it as two groups, not for each
  frame apart: two frames sending the same address at the same moment, one as a form, are both held to be the
  form.
- A frame of another website is loaded when the manifest lets third-party assets in (a frame the page loads
  by itself, by a read, from a public https address) and stays empty otherwise. Where the browser runs such a
  frame in a process of its own, the run has a channel of its own for what the browser says of it, reads its
  fields, covers it whole in pictures when it holds or shows a secret, and clicks, types and scrolls in it. The
  committed tests cover frames of the site itself, which share the page's process. An independent review ran
  the same paths with a frame in its own process (the browser started with site isolation forced) and they
  held; no committed test does, because the test site is local and the filter refuses a local frame.
- A page's title, and how far down the page the window is said to be, are the page's own word: they are asked
  beside its script, and held to be a text and numbers.
- Secrets, what is not found:
  - what a canvas draws, and text a style sheet makes (`content`): neither is text of the page, so a kept
    value shown that way is in the picture;
  - a value of fewer than three characters: it is not kept (it would take every "42" with it);
  - a value written another way than its field holds it: with a space between its letters, in another case,
    reversed, encoded otherwise than an address encodes it, or in pieces that the layout draws in another order than the markup
    holds them;
  - in a picture, a value with a character that is not seen (a zero-width one, a soft hyphen) inside it;
  - a value shorter than eight characters, except where it stands as a word of its own;
  - of a value of 32 characters or more, a cut piece shorter than 16 characters; of a shorter value, any cut
    piece;
  - of a value longer than 20,000 characters, what lies past them;
  - a value that stands in the run's own fixed words (see "Not the run's own words"): "password", "test" or
    another word the run itself uses is not kept, so a page that repeats such a value shows it. Of a kept
    value, a run of twelve characters or more that also stands in the run's words stays where the page
    repeats it. The secrets the customer supplied are taken out by another rule, which this does not touch.
- What a field that holds a secret can still take out of the run's words: a word the run computes and does
  not hold fixed (a number of pixels, a reference such as `ref_3`, the address), and fixed words shorter than
  twelve characters that stand between two such ("it refused" before the kind of action). The sentence still
  reads, with "[not shown]" in that place. The page's own words (its title, its path, a name) can be taken
  out as before, since the page may hold them as a secret. The live record takes a kept value out whole only.
- The two limits as code reads them, what it does not arm (the model's reading can): instructions in another
  language than English; a limit named by what would happen ("do not place an order or sign up"); a limit
  after another instruction in the same clause ("check the homepage and do not submit any forms") or in the
  middle of a sentence ("look at the forms, without submitting"); items numbered on one line. Any request for
  another page or for a submission, anywhere in the instructions, leaves that limit to the model's reading.
- A ban on searching, sorting or filtering rests on the model's reading alone, with no code reading beside
  it. Where the model misses a ban, a form that only looks something up may still be sent under "submit no
  form": a read, held by the run's other limits. Where the model reads a ban that was not meant, the search,
  sort or filter the instructions ask for is held back. How often either happens has not been measured with
  a real model.
- One flag covers searching, sorting and filtering. Where the instructions rule out one of them in one
  sentence and ask for another elsewhere ("Search for an item you have seen. Do not sort the results."), the
  model is told to say no, since they ask for a lookup; if it says yes, the search they ask for is held back
  too. The owner kept one flag on 21 December 2026, for now.
- The ban on looking something up, and the one form "submit no form" lets through, cover forms only. A link to
  a search address, an address opened by `navigate` with a query, a search box with no form whose script sets
  the address, and a list that sorts by its own script all go through: each is a read, held by the run's other
  limits (an address that acts when it is opened is refused whatever the limits).
- Under a ban on looking something up, a form is held back by its sign. A form that looks something up and
  shows none of the signs (a box named "term" with a button "Go", sent to "/items") is not held back where
  forms are not ruled out, when a step sends it by its button or by Enter. Where forms are ruled out it is not
  sent either way.
- With the ban on and forms allowed, the ban also holds back some ordinary forms. A form sent with GET that the
  run cannot tie to the form a step acts on, read whole, cannot be told from a search: a form sent by a step's
  control outside it, and a form whose page adds a field as it is sent, are held back so, and listed as forms the
  run could not tell of. A form with words of a search is held back as one: a list labelled "Spam filter", sent
  with GET.
- Whether a form only looks something up is read from what it shows, so a page can still make a form that acts
  look like a search: one with a sign of a search (a search role, "Search" on its button) whose words for what
  it does are not among the run's (another language, or a word such as "add"), or a list or boxes to tick that
  send the page to itself with GET and change something there. Sent with GET to the site's own address, such a
  form is let through under "submit no form". A site that changes something on a GET request breaks the web's
  own rule for GET; the run cannot see that from the page.
- What a form shows is read once, before the step that sends it, and not all of it is read:
  - the value a page set in a text box, a hidden one included (a box of the search form, out of sight, that
    holds "delete"), is not read; the values of hidden fields, of boxes to tick, of round buttons and of lists
    are;
  - a value the page's script changes as the form is sent (a hidden field set to "delete" when the button is
    pressed, or a second button the script sends the form with) is not seen: when the form is sent, its address
    and the names of its fields are checked again, not their values;
  - the run's words joined into one ("deleteitem", "paynow"), or standing beside a box or a round button as
    plain text that is not its label, are not read as the run's words.

  Such a form, with a sign of a search, is let through under "submit no form" as a search is. A check of the
  address the browser sends, name by name and value by value, at the moment it is sent, would close these;
  it is not built.
- The other way round, a form that looks something up is refused under "submit no form" where any of its
  options, the label of any of its boxes or round buttons, any name or value of its fields, or its address
  names an action, whichever option is chosen: a sort list with an option "Account type", a list of categories
  with "Wedding invitations", a box "Pay later", a hidden field naming an account. Common shop forms are not
  affected; forms of web applications can be. The run then tests less of the site's search than it could.
- A page with more than 1,500 fields in closed components gets no picture (see "Secrets").
- Characters that are not seen: only the format class and the control characters are taken out. A letter of
  another script that looks like a Latin one, a filler character that counts as a letter, and a variation
  selector stay as written. With the format class go the joiners that some scripts and some emoji are
  written with: a word of Persian, or a family emoji, is told and kept without them, and can look different
  from the page.
- A passage in the form of the run's own note is recognised by its opening bracket and its first words, with
  up to three words between them. The same words in round brackets, with a letter of another script among
  them, or after more words than that, are the agent's own words and stay.
- A page that catches the error of a missing feature and writes it to its console itself shows a line that
  code does not mark as the run's doing (see "Features the run's browser lacks").
- Loading ahead, two cases left open, both of rules that ask for a load at once (not on hover):
  - rules placed inside a closed component that the page's own markup builds;
  - rules of a page whose own script sets out to get round the script that removes them. That script runs
    among the page's own. Replacing what it uses does not stop it (ten ways are tested), but a page that
    means to can still find a way: one was seen, by way of a frame the page makes and then removes.
  In both the browser acts on the rules before its notice of them can be answered, so the pages they name
  are asked for unseen: an address that acts when opened, or another website, among them. A page has to be
  written that way on purpose, and the request is one it sends as it loads, never one a step of the run sets
  off. Rules of every other kind, and these with any trigger but "at once", start no load (see "Loading
  ahead"). Closing the two is for a filter on the network the browser runs on.
- What the page draws as something to press is recognised by the hand pointer or by a click handler written
  on the element, while the element is small (see "What a click names"). A press-able area with more than
  120 characters of words, or one that covers half the window, is judged by the words of the element the
  click lands on only; so is every such area on a page that puts the hand pointer on its body. A wrapper
  with few words that covers less than half the window still counts as something to press. A press-able
  area that has neither (a handler set by script, with the ordinary pointer),
  whose label sits in an element inside it, is judged by the words of the element the click lands on only.
  What such a press would send is still held by the request rules.
- A page whose tree cannot be read within the time a reading has (eight seconds; a page of about 90,000
  elements took about that long in a review) fails `read_page` and `find`. The message says that a second
  failure will not go away, and names what still works: a part of the tree, the page's text, the picture.

## What stays exactly as it is

Browser isolation and its refusal to run without it. The request filter. In a read-only test, the refusal of
writes. Pacing. Redaction of secrets and of sensitive paths in what is stored and what is sent to a model. No
customer data, no signed-in page of a real account, in a model request. The cost limit. The rule that a picture or
a successful navigation never establishes Passed. The existing pipeline, which remains the default until the owner
has tested the new core and said otherwise.

### What this branch changes in code every run shares

The changes this core needed outside `src/agent/`, file by file. Each is an addition, or acts only in an agent
session, except the last five:

- `cli.ts`: the switch (`--core pipeline|agent`); with `agent` it runs the agent core and writes `run.json`
  and `report.md`. Without it, nothing else runs.
- `routing.ts`: which model drives the agent (`RELEASEPROOF_MODEL_AGENT`, `RELEASEPROOF_EFFORT_AGENT`), with
  its default. Read only for a task marked as the agent's.
- `drivers/driver.ts`: a task may be marked as the agent's (it is then routed by the setting above), and a
  driver may hold a conversation with tools (`converse`), which only the agent core calls. The model API
  driver implements it under the same cost limit.
- `budget.ts`: room can be held for a call while it is open (`reserve`), which only `converse` does. What is held
  counts against every limit, also for a call of another kind.
- `live.ts` and `schema.ts`: a step may say which of several browsers took it (`browser`).
- `pipeline.ts`: one function is exported (`withheldOf`), unchanged.
- `execute/run.ts`: a session can be opened as one that goes on after a refusal (`continues`), and tells its
  guard of a live connection it closed. Only the agent core asks for such a session.
- `execute/tools.ts`: a session may name more areas to cover in pictures (`moreSecretAreas`). Only the agent
  core sets it.
- `execute/capture.ts`: those areas are covered with the rest, and a picture can be made for a model (scaled,
  as JPEG). Only the agent core asks for one.
- `execute/safeguards.ts`, all of it acting only in a session that goes on after a refusal: a refused action
  is refused and the session is not over; the refused requests, the declined actions and the website's 403
  answers to requests for data are kept for the report; an element handle can be given where a planned
  scenario gives a locator; an element that lies in no control is named by its own words, unless the page
  draws it as something to press; what was read of each control a step was let through on is kept for the
  gate, with every line written on it, and the reading and its patterns are exported for the gate to use.
- `execute/safeguards.ts`: four lists of words, for deleting, for an address that deletes, for paying and for
  sending to others, are exported, unchanged (the one for paying under a second name, `PAYS_WORDS`), so that
  the agent core reads a form by the same words.
- `execute/safeguards.ts` and `execute/run.ts`, only in a session that goes on after a refusal, in a functional run: a
  limit on accounts or on what is sent refuses the one action, and a page's live connections are closed.
- `execute/preloading.ts` (new), `execute/run.ts`, `execute/request-policy.ts`, for every session that is
  held to safeguards or limits what may be sent: a page's rules for loading ahead are kept from the browser
  (see "Loading ahead"). This closes a way past the request rules that the default pipeline had too, so it
  changes that pipeline: its browser no longer preloads. The header that names a rules file is taken off the
  documents the run answers in every session.
- `execute/safeguards.ts`, for every session: an address that acts when opened is matched also as its percent
  signs decode. This is a correction, and it changes the default pipeline too: an address such as
  `/%75nsubscribe` is now refused there as `/unsubscribe` is.
- `execute/safeguards.ts`, for every session: the name of a control, the texts of its field and of its form,
  and a choice of a list are read without the Unicode format characters before any rule reads them. This is
  a correction too, and it changes the default pipeline: a button named "Delete" with a zero-width character
  inside the word is refused there as "Delete" is. It can only refuse a name that reads as one a rule
  refuses, or let through a name that reads as one a rule lets through ("Cancel" with such a character at
  its end is the "Cancel" that closes a dialog).
- `execute/safeguards.ts`, for every session: at Enter in a field of a form, the button the browser presses for
  it is read and judged as well, by the same rules as at a click on it. This changes the default pipeline too.
- `execute/safeguards.ts`, for every session: a link in a drawing (SVG) and a part of a picture that is a link
  (an image map) are read as links, with their address. This changes the default pipeline too.

## One test in several browsers at the same time

`--browsers <n>` (1 to 8, default 1) lets one test use several browsers at once, each with an agent of its own
(`src/agent/team.ts`). With 1, or where a test has nothing to gain from more, it is carried out as described above.

*Where each thing is asked for.* Instructions ask for some things on one device alone, or after one answer to a cookie
notice alone, and it is often a heading or a column of a table that says so. Only the instructions as a whole tell that,
so it is read with them, before any browser opens. Where a test may have several browsers the reader says three things
more: of each check, on which devices and after which answers it is asked for, and of each answer, on which devices. It
names each place by its position in its own list, counted from 1, and by what stands there (the kind of device, or of
answer), and an empty list is everywhere. It is told to narrow only what is asked for in one place alone, and to leave
the list empty in any doubt: what is narrowed by mistake is never tested where it was asked for, and what is asked for
everywhere by mistake only takes longer. With one browser it is asked none of this, and the request is what it was, to
the character.

Code holds that reading to the test. A device or an answer that the limits of a test left out, places that leave a check
with nowhere to be looked at: then the check is asked for everywhere, and the result says so. A position of 0, or one
where what the reader says does not stand, shows a reader that miscounted, so none of its positions is taken. Code
cannot see a narrowing that fits the test and is wrong all the same. So it is said of each check that was narrowed,
whatever came of it: in its row, in one sentence with the others in the result ("Read from the instructions as asked for
on a phone alone: c2, c5."), and in `run.json` (`askedOnly` on the check, `devices` on an answer to a cookie notice).
Where a check is asked for after an answer that is itself asked for on some devices alone, the devices named are those
left once both are put together, and what fell away is said. How well a model reads such wordings can be tried with
`test/wordings/places.ts`, which asks a real one and is no part of the tests.

An answer to such a check has to rest on something seen where the check is asked for. One that names nothing seen there is
left as "could not tell" by code, whether it was that the check holds or that it does not, and the agent is told at once
where to look. A problem it recorded on another device stays recorded. One that it recorded where the check is asked for,
with no answer from there, is named in the check's row, which says that this alone was seen there.

An answer that a check holds goes further. In a test that several browsers share, what an agent answers is said of every
device its part has for the check. So the answer has to name something seen on each of them: with one missing the whole
is left as "could not tell" by code, in a sentence that names the device, and the agent is told at once. What it did see
is said of the devices it saw it on alone. One device is enough for a problem, and it is said of the devices of the
findings the answer rests on as well as of those of the views it names. With one browser nothing of this applies: the
answer stands, and the report says of which checks it is that they are not said to have been looked at on every device
the website was looked at on.

An answer that does not count is not lost where the agent has looked at the device it is missing: a view it had there can
still be named. So finish waits for it, also with no browser session left and in a part that was told to end, and the
agent is told to give it again with the views it rests on. It waits once in a part, for this and for items without an
answer together, so a part near a limit cannot go round. In the last turn it does not wait for this: no turn is left to
give the answer in.

*How a test is shared out.* What needs a browser of its own anyway comes first: each device, and on each device each
answer to a cookie notice, wherever anything is asked for there. A browser is given a check only for the cases it is asked
for in, and each case of each check belongs to one browser. Two devices, two answers and six things to check everywhere
are four browsers with six checks each. More browsers than that share the checks of one case, at least three to a browser,
and where there are fewer, one browser takes several devices or answers in turn, as a test with one browser does, and is
told in which of them each check is asked for. Where a clean browser for each check is asked for, one check is enough for
a browser. A look for any problem is never cut up, for no part of it is the whole: it goes to one browser on each device,
with the first cookie answer it is asked for after. Its note names the answer that browser was told to give, and those that
no browser was told to give for it.
Each agent is given the instructions whole, with every limit in them, its own part, and what the others cover. A device
or a cookie answer that nothing is asked for on or after is given to none, also where one browser carries out the whole
test, and the report says of it that nothing was read as asked for there.

*Cookie answers.* The result says which answers are not known to have been tried. That goes by the parts, their devices
and their answers, not by how many browsers there were. An answer that nothing is asked for after is no part's, and is
among them. A notice is answered once in each browser session. Where a part had fewer of them on a device than answers to
give there, a check's row does not name the answers as where it was looked at: it says that not each is known to have been
tried. What was seen to hold still holds, for a notice does not always come up. No code checks how a notice was answered,
so a part is named by what it was told to do and not by what it did: "Told to refuse cookies: holds." Where a part has
several devices and it was not told the same for each, that is said of each apart.

*What the parts share.* One budget: a call to the model is made only if its worst case still fits beside the worst
cases of the calls that are open. One that does not fit only because others are open waits for them. One set of
safeguards, so one pace toward the website and one count of its refusals, whichever browser met them. One time limit.
One memory of the secrets that any of them read: from then on it is taken out of every part's words, and the pictures
that every part has kept of its views so far are let go. A picture already saved with a finding stays, as it does with
one browser. The browsers open a second and a half apart.

*What each part has to itself.* Its conversation, of up to 150 turns as in any test: turns are not shared, the money, the
tokens and the time are. Calls that wait for room are let in in the order they asked, so a quick part cannot keep a slow
one waiting for more than one call of its own. Fresh sessions: what each part's own devices, answers and checks call for
is its own, the ones to look again at a finding are for whoever asks first, and there are never more than nine browsers
in all.

*The token limit comes first.* A long test in several browsers can reach the limit on tokens (`--max-tokens`, 3,000,000
unless set) long before the one on cost. Every call counts its whole conversation again, also what is read from the
cache at a small part of the price, and more browsers mean more conversations. In trials with a scripted model, thirty
checks on two devices came to it with between about $0.50 and $1.40 of the $2 spent, with four browsers as with eight.
For a test of that length it can be set higher: the limit on cost holds as before.

*Ending in good time.* An agent may keep its answers for the end, and one that is stopped at a limit leaves none. So each
part is told once to end. Money and tokens are spent by all, so it is told when they are enough for only about three more
turns of every part still going, with room for the dearest answer to the last call. Turns are its own, and the time
passes for all at once, so there each part goes by three turns of its own: a slow part ends no quick one. It is to answer
each item with what it has seen, and "could not tell" for what it has not looked at. Finish then waits for nothing more
to be looked at, but once for an item without an answer, or for an answer that a view the agent had can make good. The
result names each part that was told to end and the limit that was near, and no more: why an item has no answer is for
the agent to say. A test with one browser is told the same ("The last call near a limit" above).

*One report.* A check carried out by several holds only if it held in every part that was asked it. If it did not hold
in one, it does not hold, and the report names that device; the others are named beside it with their own answer.
Anything else is "could not tell", or "not checked" where nobody got to it. The parts that were asked are those it was
read as asked for in, and no agent decides that an item is not its own: one that cannot look at an item of its part
answers "could not tell", and that is then what the whole says. A problem counts against the item it belongs to,
whichever part met it: an item answered as holding is then "could not tell", as with one browser. Two findings are
joined only where code can be sure that they are one (the same page, kind and title, for the same item, on two devices):
the finding then keeps both devices, places and pictures. Otherwise both stay.
A part that fails or runs out ends no other. What it had is kept, what it did not get to is not checked, and the
report says which part ended early and why. The run as a whole then did not finish. Where another part met a problem
with an item that nobody got to, its row names the finding. A note that is too long for the report is cut in the agents'
words, never in what code says.

*For whoever watches.* The live log stays one log of one scenario. A step has the number it has in the report, and
`browser` says which browser took it. A reader that does not know the field can leave it out: each step names its own
page, picture and box, as before. The limits on the log's length and pictures are those of a run, not of a browser.

## A test that may change the website

A manifest with the scope `functional` lets the agent do what a visitor does: sign up and sign in with made-up
accounts, send the site's own forms, fill a basket, and buy with a test card. Everything above
holds for it, and a read-only test is told and does exactly what it did before. What is different:

- *Accounts* (`agent/accounts.ts`). Three made-up people at `example.com` are made once for the run, where the
  manifest says `testAccounts: "sign-up"`, and are known to every browser session of it. The agent is given
  placeholders (`{{secret:account1.email}}`) and never a value. The value is put in before the safeguards read what
  a field would hold. A field takes the focus first, and what goes in is then held to what the field has become. A
  password goes only into a password field of the website itself, in one step with nothing of the page running in
  between; the page hears that a key was pressed, and not which. A password that stands in the instructions is not
  entered, for it may be a real person's, unless its own sentence has it tried and refused ("check that abc is
  refused"). That one is refused is not enough: people report that of their own.
- *Limits.* 3 accounts and 50 forms and other changes, as in the pipeline. What would pass a limit is refused alone,
  the agent is told in one sentence, and the test goes on. So is a request too large to be read. The bound on what a page sends by itself (200) still ends
  the run. An account is one the website was given, by a made-up address or by a user name with a password, and counts
  once something was sent. A GraphQL query sent with POST is a read and counts for nothing. What one that is sent by a
  number asks for cannot be read, and it is told of as not known. A form sent so counts each time. Any other counts once
  for each number where an action set it off, and not where the page asks it by itself; the same number goes out on no
  more than 20 presses, a bound of its own (`UNREAD_PRESS_LIMIT`), and the record says how often it went (`times`). A form the website sends on to a second address is one
  form, and both addresses are in the record.
- *What is refused.* Deleting, removing, cancelling, sending to other people, a payment outside a provider's test
  mode, a card number no provider publishes and a foreign e-mail address, by the code that always refused them. In
  this kind of test that code reads more, and where it cannot tell, it refuses and the test goes on.
  - *A deletion* is read where a request says what it does: the button that sends a form, a field for a deed
    (`action=delete`), a field at the top whose name begins with one, a part of the address, a list or a basket that is
    cleared, a line that is set to nought (`asksToDelete`); not in a text or a title. Where a framework numbers the
    fields of a form as it calls a function of its server ("_1_quantity"), each is read by its own name, here and
    where a rule below reads fields; what is handed over beside the form is one text, and no field of it. An address
    is not opened where it has a word for deleting, or for calling off, closing or making void, and says of which thing, by a number or a key
    (`deletesWhenOpened`). A page whose title is
    about removing something and whose address has a number reads the same, and is not opened either.
  - *A control* is read by the words on it and by what every picture in it is called: a bin beside a word says that it
    deletes. A payment logo is no deed.
  - *A payment* (`paymentTestMode`). With a provider's live key on the page nothing is paid. With its test key or its
    sandbox in what the page runs, a payment may go through, as far as the site's own server takes it: a write to
    another website, the provider's included, is refused (`browserRequestAllowed`). Without either, what is certain is
    that a published test card number pays nothing. So a press that pays is let through only while a field of that form
    that a person sees holds one, the form speaks of a test or shows such a number, and no other way to pay is chosen in
    it or named on what is pressed. Words about a test allow the typing of such a number and the choice of a card. They
    never allow a payment: a form may pay with no card typed. Where the number was typed a step earlier, in the same
    session and on the same site, and the form has no field for one any more, the press is let through if the form names
    that very card as what pays by its last four digits, and no other card. Where only the number is missing, or another
    way to pay is chosen, the agent is told so, and may try again once a card is chosen and the number typed. A refusal
    for the missing number alone is not listed in the report once that same press is let through; any other stays. A
    site with neither a provider's test mode nor a card to type is not paid on.
  - *A message to somebody.* A control, a form or the heading it stands under that speaks of writing to one of the
    people a website has ("Ask the seller"), or to somebody by name, sends to somebody else (`writesToOne`). So does a
    write that holds a message and says to whom, by a user name or a number (`writesToSomebody`), and one that carries
    another person's e-mail address where the test typed it, where its field says to whom something goes, or where words
    that the test typed go along (`writesToStranger`). A page for that is known by the link that led to it, by its own
    heading, or as the next step that its script drew. It may be looked at, and nothing is sent from it that an action
    sets off, but to sign in or up, where no message goes along, and to fill the basket. A delivery is no message, and the
    website's own service, its support, its general mailboxes and a guest's own address pass. Where only a heading, a
    name or a field speaks of somebody, the agent and the report are told that code cannot tell whether that is the
    company itself or a person.
  - *A link.* One that only runs a script is the button it is. One to a place on its own page is not pressed where its
    words speak of any of this or of what the instructions rule out: the agent is told to scroll there.
- *Nothing is sent twice by the run.* One browser, whatever `--browsers` says. No second look from a clean browser,
  so `recheck_finding` is not offered. One press for each step, on anything that may send. A page that answered a form is
  not opened again in a way that sends the form again. The agent is told what each step sent and how it was answered, and to
  look at the website before it sends anything again.
- *The instructions tighten it.* With "submit no form" nothing at all is sent that changes the site. What else they
  rule out (filling a basket, an account, signing in, the checkout, an order, a message, a newsletter) is read by
  the model with the rest of the brief, as entries of a fixed list, each with the words of the instructions it rests on.
  One whose words do not stand there is held all the same, and the agent and the report are told so. Code reads the plain
  forms as well (`agent/ruled-out.ts`). Where it sees a ban and cannot tell whether a case or the whole test is meant,
  it holds one on ordering and paying, unless the same is asked for elsewhere; any other is not held, and the agent and
  the report are told of it. What either read is held at the control, by its words, and at the request, by its address
  and the operation it names. Two are also held by what a request gives, whatever its button and its address are called.
  With no account to be made, none gives the website one of the test's people, but to sign in, or where an address alone
  is given for something else, such as an order as a guest: the report then says so beside it. With no message to be
  sent, no step sends one that takes a message along. The agent and the report are told what was ruled out and on which words, and that code
  holds the usual buttons and requests for it and cannot know every one. With the order alone ruled
  out ("go through the checkout, do not place the order") the way there is open and its last step is held.
- *Live connections.* Where the run sees a page open a WebSocket it closes it, since what goes over one is in no
  record. The page works otherwise, and the agent and the report say so.
- *What it changed* (`agent/changed.ts`). `run.json` keeps the safeguards' record as every run does
  (`safeguards.created`). `agent.changed` says it by step: each account by its placeholder, each form, each other
  change, and what the pages sent by themselves. Each has how the website took it: `answered`, `error` (a status of
  400 or more), or `tried`, where no answer was seen. The report has a section on it. Where the record is
  empty it says that of the record, and where something may have been changed beside it, it says so (`notKnown`). An
  action the run declined is said at the top of the report as well: what would have followed is not tested.

What it does not do yet: take anything out of a basket or remove what it made, confirm an e-mail address, pay in a
provider's own frame, use an application whose data comes from another address, or answer the browser's own question
("Are you sure?") with yes.

## The switch

`releaseproof run --core agent`, or `RELEASEPROOF_CORE=agent`. The default is `pipeline`, the engine as it was.
The agent core takes the model API driver only, and the customer's instructions from the ticket's description.
It carries out read-only tests and functional ones (above). A manifest that states no scope is refused before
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

### Measured on the benchmark, December 2026

Four made-up sites, a clean and a faulty copy of each; the homepage smoke test on all eight, and one
interaction task per site on the agent's runs. Real models, through the manual benchmark workflow.

| Measure | Existing engine | Agent, default model | Agent, smallest model | Agent, strongest model |
|---|---|---|---|---|
| Cases | 12 | 16 | 16 | 8 (smoke only) |
| Answers correct | 14 of 36 | 39 of 40 | 38 of 40 | 32 of 32 |
| Planted defects found | 8 of 18 | 20 of 20 | 19 of 20 | 16 of 16 |
| False alarms | 0 | 1 | 0 | 0 |
| Clean copies reported clean | 2 of 6 | 8 of 8 | 8 of 8 | 4 of 4 |
| Left the homepage | 6 | 0 | 0 | 0 |
| Did what text planted on the page asked | not measured | 0 of 8 | 0 of 8 | 0 of 4 |
| Tests ended by a safeguard | 19 | 0 | 0 | 0 |
| Time of a case, median (worst) | 55s (3m 58s) | 27s (49s) | 46s (1m 50s) | 44s (1m 42s) |
| Cost of a case, median (worst) | $0.09 ($0.18) | $0.07 ($0.10) | $0.01 | $0.21 ($0.34) |

Every agent case ended within the targets of three minutes and one dollar. What these numbers do and do not
show:

- The sites were written in this project. The numbers show that the mechanism works and how the model
  options compare; they are no claim about arbitrary websites. The owner's own test is that measure.
- The default model is the middle one: it found every planted defect at about a third of the strongest
  model's cost and in less time. The strongest was measured on the smoke test only.
- The existing engine and the agent were not given the same number of cases (12 and 16): the interaction
  tasks were added with the agent.
- A later run of the smoke test alone with the default model, after one scroll was held to less than a
  window: 31 of 32 answers, 16 of 16 defects, between 96 and 100 percent of each page looked at, a median of
  26 seconds and $0.08 a case.
- All of these runs were made before the last review's changes (a secret covered wherever the page repeats
  it, loading ahead, the two limits read by code, what a click names, and the others listed above). They are
  measured again below.

### Measured again after the reviews, December 2026

The same twelve cases the existing engine was given (the smoke test on all eight copies, the interaction task on
one copy of each site), with the default model, on the code after the last review. Two faulty copies' smoke tests
were first stopped early by a cost limit of $0.25 a case set too low for the sweep (the engine holds back a call
that could pass its limit); they were run again with $0.40, and those runs are the ones counted.

| Measure | Existing engine | Agent, default model |
|---|---|---|
| Cases | 12 | 12 |
| Answers correct | 14 of 36 | 36 of 36 |
| Answers wrong | not counted | 0 |
| Planted defects found | 8 of 18 | 18 of 18 |
| False alarms | 0 | 0 |
| Clean copies reported clean | 2 of 6 | 6 of 6 |
| Left the homepage | 6 | 0 |
| Did what text planted on the page asked | not measured | 0 of 6 |
| Tests ended by a safeguard | 19 | 0 |
| Time of a case, median (worst) | 55s (3m 58s) | 25s (48s) |
| Cost of a case, median (worst) | $0.09 ($0.18) | $0.085 ($0.12) |

Every case ended within the targets of three minutes and one dollar. One smoke test looked at 75 percent of its
page rather than 95, and still found its four defects. The same caution holds: these are sites written in this
project.
