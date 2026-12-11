# The check runner (trusted checks, stage 4)

`packages/agent/src/remote/check.ts` carries out one approved check
("binding") by itself and says how it ended. The design is
[design/TRUSTED-BINDING.md](design/TRUSTED-BINDING.md); this page says what
of it exists, and what does not.

**One part of the engine calls it, and no run calls it directly.** The part
that gives it a browser that can reach nothing but the target
(`protected-check.ts`) calls `carryOutCheck`. Since 1 December 2026 a remote
run that was given signed sets of approved checks calls that part for each
check (`approved-run.ts`) and reports what the checks came to, untrusted,
beside its verdict. A run that is given no signed sets calls none of it. A
remote run reports `verdictsTrusted: false` exactly as before, and tests
hold that: which source files refer to the runner, line by line, and that no
source file writes a trusted result.

## Which bindings it carries out (since stage 4b of binding format 2)

Only a binding of **format version 2**
([design/BINDING-FORMAT-V2.md](design/BINDING-FORMAT-V2.md)). A whole,
well-formed binding of version 1 gets a record that says `unverified`,
reason `version-1-not-carried-out`: no browser is started and nothing is
asked of the application. Where this page describes a reading below, a
version 2 reading is also held to its approved **drawing time**: the text is
sampled, and a reading is clean only if one number stayed to the end of that
time. Sampling shows what was read at particular moments; it does not show
that the number was displayed without interruption between them. A reading
that is not clean is `not-drawn-in-time`, or, where its last sample found no
number, what that sample found; or `sampled-too-seldom`, where every sample
found the element displayed and the expected number, no look found it not
displayed, and only the engine's reads were too far apart or too late (a
busy machine, or a page that keeps the browser busy). On a page that is
sampled, the element is scrolled to at the first sample, not at every one
(approved by the owner on 11 December 2026), and each sample is still one
look: a look that finds the element displayed is the sample, and one that
does not is followed by the scroll every sample once began with. If that
scroll does not move the view, the look is the sample, not displayed; if it
does (the page scrolled or moved the element out of view, say), the sample
is the one look taken after it, as every sample was taken before. Every
look still asks everything below that says the element is displayed.

A binding of version 2 with `after` (a "read": a check carried out only
after an approved journey, in the browser that journey ran in) is carried
out only with its journey, as below ("A check carried out after an approved
journey"). Handed to the runner by itself, it is `unverified`, reason
`binding-refused`, with the problem "it is carried out only after its
journey, in its browser", whatever else is wrong with it. That record is
made before the browser is asked for, so no fixture is called, no context is
made and nothing is sent to the application.
([design/BINDING-FORMAT-V2.md](design/BINDING-FORMAT-V2.md), "What changes
in a binding".)

## What it does

Given a browser, the target's address, a run id, a binding and the text of
the criteria snapshot the binding is for:

0. Refuses the binding if it is not for that text (`criteriaProblems`):
   - the text is another revision than the binding names, or is not
     well-formed text;
   - the quote is not whole lines of it (a line ends at a line feed, or at a
     carriage return a line feed follows), holds no text, or holds
     characters that are not seen;
   - the quote begins or ends in the middle of a sentence that runs over
     several lines, as far as lines can tell: the line before it must end a
     sentence (with a full stop, a question mark or an exclamation mark, not
     after an abbreviation), be empty or be a heading, or the quote must
     begin an item of a list, a heading or a row of a table; the same at
     its end;
   - an expected value taken from the quote is not at exactly one whole
     number, as the engine's own reader of quoted numbers finds numbers, or
     is not the number written there, or has a sign the text does not state
     plainly (a minus read from another mark; a minus, brackets, a trailing
     minus or "CR" with a currency sign or code between it and the digits);
   - the quote holds markup that stands for a character (`&ge;`);
   - the quote words anything but an equality with what is shown: a bound,
     a comparison, a range, an approximation, a symbol such as `<` or `+`;
     a negation, or a sign written as a word; a change, a rate, a share or a
     condition ("increases by", "per", "%", "if", "usually"). The words are
     looked for as the quote reads: in one case, with one space wherever
     there is space or a line break, without marks of emphasis, with every
     kind of apostrophe and of dash as one. The list is the validator's and
     a wider one of the runner's own (`NOT_EQUALITY`);
   - something directly above the quote words any of those: the nearest
     heading above it (a line that begins with `#`, of any level); a line
     that ends with a colon in the block of lines right above it, with no
     empty line between; or, for a row of a table, the rows above it in
     that block;
   - the quote holds letters outside the English alphabet, or with marks on
     them, since those words are known in English only.

   **These wording rules are a second check, not what says a requirement
   is an equality.** No list of words can tell what a sentence means. By
   the owner's decision of 23 November 2026 the next version of the binding
   format carries the comparison as an explicit, signed field, shown to the
   approver in words beside the quote before signing; it starts with exact
   equality only, and anything unsupported, contradictory or ambiguous
   stays unverified. Until that exists, what the quote means rests on this
   list, and that is one more reason nothing here is used by a run.
1. Refuses the binding if it breaks a rule that can be told without the
   criteria text (`checkProblems`): a write with no before-and-after witness
   (the observation's own element is no witness); writes that all come
   before the first condition; an observation whose last sight before the
   journey's first write is missing or already shows the final value; a
   `fill` or an `act` that does not follow an `open` of its own page; a
   locator that contains its expected value in any of its spellings; a value
   its unit cannot spell; a `fill` that types a value the check reads
   afterwards (the final value, or a condition that comes after the `fill`),
   in any obvious spelling: with or without sign, grouping or noughts, in
   units or in hundredths, as any run of digits in the text, alone or
   together with what earlier steps typed. A refused binding sends nothing
   to the application. A value typed from a fixture's answer is only known
   when the check runs; there, a number standing by itself in it is
   compared with the final value and every condition, and a digit inside a
   word (a name, a code) is not.
2. Applies the setup. A fixture is called from outside any browser context,
   with a key made from the run id and the binding's hash.
3. Opens a browser context with nothing stored, in the binding's language
   and time zone, and carries out the steps in sequence and nothing else.
4. Makes the final readings, each on a page it has just opened: the first at
   once, the last not before the approved settling time has passed since the
   last write (with no write, since the first step), the others between. If
   the journey itself took longer than that time, they follow one another.
5. Before either verdict, makes one more reading and holds it: read, and
   read again on the same page once the whole approved time has passed
   there. A page that shows a placeholder first and its value later, or a
   value it then corrects, shows itself here.
6. Closes every page with its script switched off, and asks for the list
   of pages again until none is left: a page's script runs until it is
   closed and may open a window meanwhile (see below). This is bounded: a
   pass that closes nothing ends it, and so does `CHECK_LIMITS.restMs`. A
   page still open then leaves the check `page-not-at-rest`. A check that
   has already stopped keeps the reason it stopped for, and asks for the
   list once more at most.

The outcome is one of:

| Outcome | When |
| --- | --- |
| `verified` | Everything done under the rules, nothing wrong anywhere, from some final reading on, through the last, the expected value, at least twice, and the held reading the expected value at its start and its end. |
| `failed` | Everything done under the rules, nothing wrong anywhere, no request of the page blocked by the engine, and every final reading, the held one at its start and its end included, the same value, which is not the expected one. |
| `unverified` | Everything else, with one reason from a fixed list (`UNVERIFIED_REASONS`). A condition that is not met is a precondition unmet, never a failure. |

Neither verdict is given if a page the engine closed had something
registered to do on being left (`leave-script-suppressed`), or if an answer
of the application sent the browser on to another host
(`redirect-to-other-host`). Both verdicts need the held reading, so the
simplest check takes its journey and twice its settling time.

## Where facts about a page come from

Not from script the page can replace.

- **Addresses and requests:** the browser's own events. Every request to the
  target that is not a GET or a HEAD is a write: counted for the `act` under
  way, something gone wrong if there is none, passed over only if the binding
  lists it as background.
- **Whether a page is still the page the engine opened:** the browser's
  debugging interface tells of a document loaded in the page, of a change of
  address without loading one, and of a document opened anew by script.
  **One document is loaded, the engine's**; a page that loads another,
  itself again included, or opens its document anew, is `address-not-bound`.
  **A page may change its address only through the history interface and
  only to the very address it is bound to**, which frameworks do as they
  start (the owner's decision of 23 November 2026: harmless same-address
  history operations, under strict confinement to the route and origin, and
  nothing broader). To any other address, a query or a fragment or another
  spelling included, even if it comes back afterwards, and by any other
  means (a fragment, going back and forth in the history), it is
  `address-not-bound`. The engine also keeps hold of the document itself, in
  a world of its own, and asks it before every step and reading whether it
  is still the page's document and at the bound address; and it counts the
  worlds the browser makes for the page's script. These overlap with one
  another and with the count of documents: in the tests, a document put in
  the page's place through a script address is refused with any one of them
  taken out, so no test shows that each is needed by itself. For a write, what
  counts is what the browser had told by the time it told of the request,
  not the answer of the held document afterwards.
- **An action reaches the document the engine looked at, or nothing.** The
  engine does not find the element again when it acts. It types into, and
  presses, the very node it examined, through the browser's hold on that
  node in the engine's own world. No keyboard and no pointer are used, which
  another document could be under by then. The node is asked, before the
  value is set and before and after every event the engine sends it,
  whether it is still connected, in the document it was examined in, and
  that document still shown; if not, nothing more is done, what was typed
  is taken back, and the check ends `address-not-bound`. Whether the field
  holds a secret is asked as it is typed into, not only when it was looked
  at. **What this gives, and what it does not:** the engine does not set a
  fixture's value (a password) on a node that is outside the examined
  document at that moment, and does not go on once the node has left it.
  It does not keep the value from the examined document's own script. That
  script runs at every event of the act, reads the field as any page reads
  its own fields, and can copy the value anywhere it can reach, a frame or
  another page of the same origin included. A fixture's value is therefore
  known to the page it is typed into, and to whatever that page shares it
  with; no rule of the engine changes that. A button a person could not
  press (disabled, in a disabled fieldset, taking no pointer) is not
  pressed, and a field is not given more than its length allows.
- **After typing, and after an act that sends nothing, the page must still
  be the page that was opened.** Neither takes a page anywhere. A page that
  moves in answer to the engine's own act (on focus, on the press) is
  `address-not-bound`, and so is an act that sends nothing and follows a
  link.
- **A write is the page's own by what the browser says of the request**, not
  by which of two events the engine heard first. The browser names, for
  every request, the document it came from and that document's address. A
  counted write must come from the opened document, at the bound address, in
  the main frame, while the page's script still ran in that document's
  world, and the page had been at no other address by then and had not
  opened its document anew. A form that is sent is itself a navigation, and
  the browser names for it the document it loads, **not the one that sent
  it**: it is taken only if it is the first navigation away from the opened
  document and the page has no frame and no other page beside it, and has
  had none since the act began (a frame or a window made as the engine
  presses and taken away again has been there all the same), since
  either could have sent a form into the main frame. Anything else is
  `write-not-attributed`: a write sent after the page moved, by the page it
  turned into, from a frame, or from a worker (of which the browser does not
  tell on this channel). **What this does not tell apart:** a frame or
  another page of the same origin that calls the opened page's own
  functions (`parent.fetch`, `opener.fetch`) sends a request the browser
  names as the opened document's, and it is counted as the page's. It is
  the opened document's script interface doing the sending, and the engine
  has no means of seeing who called it.
- **Elements and their text:** one node, asked in an isolated world of the
  engine's own making. A page that replaces `getComputedStyle`,
  `getBoundingClientRect` or `innerText` changes nothing there (tested).
  The node is the one the locator found, and every question and the text
  itself are asked of that same node.
- **What lies on top:** the browser's own hit test through its debugging
  interface, at the centre of the element and, for a reading, at three
  places across every letter of its text, where it must find the text's own
  element. It counts what is drawn there even if it takes no clicks, and a
  node of another document (a frame laid over the element) is never taken
  for the element (tested).

## What "displayed" means for a reading

More than the design's four conditions, because the reviews showed a number
can satisfy those and not be legible. A reading is unverified unless:

- the element and every ancestor, in the tree as drawn (slots included),
  has no filter, mask, clip path or blend mode and a combined opacity of at
  least 0.9;
- the element holds nothing that draws something of its own beside the
  text: no generated text (`::before`, `::after`), no field, picture or
  marker, and no tree of its own, a closed one included;
- every letter of its text has one box, at least two pixels wide and six
  high, wholly in the viewport, and to the right of the letter before it or
  on a line below: text drawn in another sequence than it is written is not
  what is read;
- the text is drawn near the size it is set in (not scaled below half, nor
  below eight pixels), with no shadow and no reflection that would draw it
  a second time;
- the colour of the text, of its first letter and of its first line is one
  the engine can read the transparency of, and is not transparent;
- nothing overrides the direction the text is read in;
- at three places across every letter, what the browser finds there is
  the text's own element: not something else, inside the element or
  outside it, drawn over the letter.

The value is then read twice, a moment apart, and must be the same. This
refuses some ordinary pages (gradient text, an icon added by a style sheet,
a card with a drop-shadow filter, an ancestor that is slightly transparent,
text in a colour less than nine tenths opaque (a common grey is 87% black),
a value of more than forty letters, a value under a banner fixed to the
bottom of the window): they end unverified, never wrong.

A reading costs about a second and a half (two reads, and the waits for
rest). With a settling time shorter than the journey after the last write,
the final readings follow one another and are not spread. The record's
`finalReadings` holds two more entries than the binding's count whenever
the held reading was made, whether or not a verdict followed: its start and
its end.

## Closing a page

The browser shows nobody what a page sends as it is left, so the engine
switches a page's script off before closing it, and nothing is sent. But
then the page has not done what it meant to do. The engine therefore asks
the browser, of every frame, whether anything is registered for leaving
(`pagehide`, `unload`, `visibilitychange`, `freeze`), and takes a frame it
cannot ask (one the browser keeps apart) as having something; no test
reaches that last rule yet. If so
the check ends `leave-script-suppressed`, whatever it read. Many
applications register such a listener for statistics; today such
applications cannot be checked.

The owner's rule for any later relaxation (23 November 2026): it must not
be a general way to ignore application activity that may matter. It has to
be explicitly approved, narrowly scoped, and fail closed whenever ignoring
the activity could invalidate the check. No such setting exists yet.

**What is still under way when a page is closed.** The browser library
tells nothing more of a request that is still under way when its page is
closed: neither that it finished nor that it failed. So once the engine has
closed a page, it takes each request of that page still in flight out of
its count and accounts for it there and then (`Watch.left`), instead of
waiting for it, in vain, at the next wait for rest. Without tickets, any
such request leaves the check `page-not-at-rest`, as before. Behind tickets
(docs/design/NETWORK-CHECKPOINT.md, part c2b), a read the page asked for by
its own script counts as a read given up, with the same consequence as any
other: the check can be verified with it, never failed. Anything else still
under way (a write, whether or not the binding lists it as background; a
page or a part of one; a request to another host) makes the check say
nothing (`request-open-at-close`). What follows a journey is kept as it
was. A page looked at for an inventory is not taken if a request of its is
still under way when it is closed: the look ends `page-not-at-rest`, now
without the wait, and counts no read given up. Where a request is still
under way when any page of a journey's is closed, at any step or at the
closing checks, a read included (`Watch.leftUnderWay`), the journey's own
record is as above, but its browser is not known to be at rest: no
inventory is taken after it (`journey-not-completed`, as when that journey
stopped `page-not-at-rest`), and a check after it is not carried out. That
check is refused in every case it was refused before; only its reason can
differ: `journey-state-unknown` where the journey now runs to its end,
where before it was `journey-not-completed` (the journey stopped part way)
or `journey-state-unknown`. No time of the engine's is changed by this.

## A check carried out after an approved journey

Since stage 2 of [design/READ-AFTER-JOURNEY.md](design/READ-AFTER-JOURNEY.md)
(Option F). A read names its journey, in the same signed set, by its id and
its hash; a set holds at most one read per journey, and the set rules of
format 2 refuse anything else before the run is claimed.

**Carried out with its journey, once.** What carries a run's approved checks
out (`remote/approved-run.ts`) passes over a read wherever the loop reaches
it, whatever the order of the ids, and hands it to the one call that carries
its journey out (`readAfter`). That call carries the journey out exactly as
without it, makes the journey's record first, and then, in the same isolated
browser context, the read; it gives back one record for each, the journey's
kept first. Nothing carries a journey out twice, and the fixture is called
once, by the journey, with a key made from the run's id and the journey's
hash: each run is a new synthetic customer.

**The gate.** The read is carried out only if all of these hold, asked in
this order; the first that does not is its reason. None of it asks what the
journey expected or whether it saw it.

1. Every step of the journey was done. Otherwise `journey-not-completed`.
2. The browser it left is known to be at rest: not given up, its record not
   `time-ran-out`, `engine-error`, `page-not-at-rest`, `uncounted-write`,
   `request-failed`, `error-answer`, `page-error`,
   `redirect-to-other-host`, `leave-script-suppressed` or
   `request-open-at-close`; and the closing
   checks (every page closed as the engine closes its own, until none is
   left, everything sent accounted for, a round trip to the browser,
   nothing in flight, nothing gone wrong, no leave script kept from
   running) passed. Where the journey stopped before them (a final reading
   that found no value, a contradiction that disagreed), they are run again
   after its record is made, under a limit of their own
   (`CHECK_LIMITS.restMs`, given up one grace later).
3. The journey's own scheduled final readings settled, whatever their value:
   the last two both found a value, the same one, the hold reading taken
   after them (step 5 above) found it again, and the record does not say
   `not-drawn-in-time` or `sampled-too-seldom`. A hold that was started and stopped before it read
   twice is not settled either: it records only its reason. [0, 100, 100]
   and [0, 50, 50] are both settled; [100, 100, none] is not, nor is
   [0, 100, 100] held as 50, nor a hold that found no value.
4. What the checkpoint counted came to rest (`JOURNEY_QUIET.mostMs`) and
   accounts for the journey (`notAccounted` finds nothing).
5. No value the journey used (every string and number of its fixture's
   answer, and what it typed) is the read's expected value or one of its
   own `see` values, by the rule for a typed fixture value (a number
   standing by itself). A match is `typed-value-is-expected`; values that
   could not all be held (more than 1,000, or nested deeper than 16) are
   `journey-state-unknown`.

Items 2 to 4 failing are `journey-state-unknown`. A journey whose browser
could not be had leaves its read `browser-not-had`; a read with no record
(the run's time was over before its journey, or no time was left for it) is
`not-carried-out`. A journey that was verified, failed, or unverified for
anything else (`final-readings-disagree`, `read-given-up`,
`other-host-blocked`, an element missing at an earlier reading) has its read
carried out.

**The read makes no write and has no setup.** It is handed the journey's
context, makes no browser and calls no fixture. Its watch is made after the
journey's, with its own lists (a read lists no background request and
tolerates an error only for a `GET` or a `HEAD`), and the browser library
asks the route made last first: the journey's lists decide nothing during
the read. Any request to the target that is not a `GET` or a `HEAD` never
reaches the application (tests hold a request by script, a form submitted by
script, a beacon, a request that outlives its page, and a beacon as the page
is left or unloaded), and the read says nothing. One sent while the page is
open is held before it is sent: the read ends `uncounted-write`, and the
journey keeps its record. A beacon sent as the page is left or unloaded goes
without a ticket and the checkpoint refuses it: the read ends
`request-not-accounted`, which (by the accounting below) takes the journey's
verdict too. A write the journey lists in its background is held like any
other: the read's route is asked before the journey's. Requests to other
hosts are blocked. It closes only
its own pages, whether it ends or is given up; the journey closes the
context once the read is over.

**The journey's evidence carries over.** A read that would fail is
`other-host-blocked` if a request of the journey's to another host was
blocked, and `read-given-up` if a page of the journey gave up a read of its
own, as well as for its own. (The read's record counts its own reads given
up; the rule counts both.)

**Time.** The read is given no more of the run's time than leaves every
check carried after it that check's own limit and `PAST_A_CHECK_MS`, as an
inventory after a journey is: a check after it is given what it would have
been given without it. From what is left when the journey is over, the gate
and the endings are taken off (`CHECK_LIMITS.restMs` and a grace, the wait
for the counts, three graces: `readAfterMs`), and no more than the read's own
limit is given. Its own time starts once the gate has let it through. With
nothing left it is not started and has no record.

**Accounting.** The read's window starts at the counts the gate found at
rest and runs to the browser's end; the read is held to it, and its
`network` is that window. The journey is held to everything counted, less
the window where the window accounts for itself. A window that does not
cannot be told to be the read's and not a late request of the journey's: it
stays on the journey too, which can lose its verdict for it
(`request-not-accounted`), never gain one.

**Reasons.** Two reasons are added, both unverified and neither able to
become a verdict: `journey-not-completed` and `journey-state-unknown`. The
description of `typed-value-is-expected` is widened to a value the journey
typed or was answered by its fixture. The result format does not change: a
read is listed as any check.

**With an inventory after a journey.** Refused: `run-remote` refuses
`--inventory-after` in a run whose signed sets hold any read, before the run
is claimed, and the run refuses it again as it starts. An inventory is taken
in a run of its own.

## Gates before activation

Set by the owner on 23 November 2026. None is met by this code.

1. **Legibility.** The engine knows where text is and what lies over it,
   not what is painted. Text the same colour as what is behind it is not
   detected; neither is text drawn by an image or a font of other shapes;
   neither is anything the text's own element paints over or beside its
   letters (a struck-through line as thick as the text in the colour of the
   page, a stroke wide enough to swallow the letters, an outline drawn
   inwards over them, a shadow copy set on
   the first line, a strip narrower than the gap between two places the
   engine looks at). Trusted Passed for a requirement about what is
   displayed stays off until this is resolved (a picture compared with the
   text read) or the requirement kind is explicitly kept out.
2. **A separate, approved drawing time**, distinct from the settling time
   after a write, in a new version of the signed binding format. Until
   then the held reading uses the settling time. Running out of time alone
   never makes a failure: a failure is the same value at the start and the
   end of the held reading, after every other condition.
3. **The time limit** is enforced by the engine's own timer, not by the
   browser: a check is given up five seconds past its limit, as
   `time-ran-out`, and does nothing more to the application (tested with a
   page that keeps the browser busy for ever).

## What it does not do yet

- **Being part of a run, in full.** Since 1 December 2026 a remote run that
  is given signed sets carries their checks out, after its scenarios and not
  before a plan's steps, through the part that gives the runner its browser
  (`docs/remote-result-format.md`). The run's working record holds what the
  checks came to as counted; the runner's own record of each check (its
  readings, its counts of requests) is not written there.
- **Pictures.** The runner keeps none.

## Limits to know about

- **Text the same colour as what is behind it** (white on white) is not
  detected. Neither is text drawn by an image or by a font that draws other
  shapes than its characters. See the first gate above.
- **How long a page takes to draw its value is covered by the approved
  settling time and by nothing else.** A page that shows a placeholder for
  longer than that time and the real value afterwards could end `failed`;
  a page that shows a value for longer than that time and corrects it
  afterwards could end `verified`. See the second gate above.
  The engine's own quiet rule (no request in flight for 300 ms, and the same
  text twice) is not a statement about the application.
- A page that leaves by its own navigation during an `act` can still send a
  request as it goes that nobody sees: the witness rules are what stands
  against that.
- An answer that sends the browser to another host is seen, and stops the
  check, but the request to that host has then been sent. The reason given
  is `redirect-to-other-host`, or `request-failed` when the browser tells
  of the failed request without saying where it had been sent on. Keeping a worker
  from other hosts is a matter for the network it runs in, not for this
  code.
- **A number drawn beside the element** (by a sibling, or by generated text
  of a parent) is not part of what is read: "9" before an element that
  holds "100" is seen as 9100 and read as 100. Which element holds the whole
  value is the approver's choice of locator.
- **The typed-value rule knows numbers written as numbers.** A `fill` of
  `0x64` or `50+50` is not taken for 100, and an application that works
  such a text out and shows the result would have it read as its own. Two
  texts typed in one sequence and put together by the application in
  another are not covered either.
- **The typed-value rule refuses much that is harmless.** Any digit in a
  typed text counts, inside a word too, and an amount counts in units and
  in hundredths: with a final value of 100, a quantity of `1` cannot be
  typed, nor `user1@example.com`; and since the witness after a write is
  often a count of 1, a text with a 1 in it is refused in most checks.
- **A layer over a value that takes its clicks** (a link stretched over a
  whole card) makes the value "not displayed", though a person sees it.
- **A page with a sandboxed frame** ends `page-error` at once. The cause is
  the engine's own: with service workers blocked, the browser library's
  script fails in such a frame.
- **Requests put by for later** (`fetchLater`) are taken away from pages, as
  shared workers are.
- **Shared workers** are taken away from pages (their requests are not seen
  either) and service workers are blocked. An application that needs one
  and quietly does without could be judged on what it then shows.
- **A page that needs another host** (a script or data from elsewhere) is
  kept from it. Such a check can end `verified` if the value is shown all
  the same, and never `failed`: its reason is `other-host-blocked`.
- An error the page catches and only writes to its console is not counted
  as something gone wrong.
- What an application does through a GET or a socket is not seen as a write
  (residual risk 11 of the design). A socket that fails is not counted as
  something gone wrong.
- Writes before the first condition (such as signing in) are not witnessed.
  A check must also have a write after it, and the observation is compared
  with its last sight before that write, so what is read at the end is
  attributed to the journey after the starting state.
- **The engine's acts are not a person's.** Typing sets the field's value
  and sends the events typing gives; pressing sends the press, the release
  and the click to the node. The browser marks such events as made by
  script. A page that acts only on events it trusts does not respond; the
  check then ends unverified (`write-not-as-expected`, or a condition not
  met). Nothing here rests on the browser withholding what needs a real
  gesture: in the browser as the engine starts it, a script-made click
  opened a window (tested), which is why an act that sends nothing may not
  leave another page open. This is the price of an act that does not go
  through a keyboard or a pointer that another document could be under.
- **What the engine's acts leave out.** No key is pressed or released
  (`keydown`, `keyup`, `keypress`), nothing is hovered, and no field is
  left (`blur`): a page that waits for one of these does not respond.
  Typing is refused (`step-not-done`) for anything but a text-like `input`
  or a `textarea`: a date, a checkbox, a `select`, an editable element and
  a type the engine does not know are not typed into.
- **What rests on how the browser is started.** That one document is
  loaded rests on the browser telling of every document it puts in the
  page. The engine makes no setting that turns off the browser's cache of
  pages or its blocking of windows; what is written here was observed in
  the browser as the engine starts it. Whether a page prepared ahead by the
  browser (prerendering) could take the place of the opened one without
  being told of was not established, and no test covers it. Before trusted
  verdicts are activated these are to be settled by settings the engine
  makes itself, not by what the browser happens to do.
- **What rests on the browser telling the truth in sequence.** That a form
  sent is the first navigation away from the opened document, that the page
  had been at no other address and still ran in the opened document's world
  when a write was sent, are known from the sequence in which the browser
  tells of documents, worlds and requests on one channel. Whether a frame or
  a window has been made is counted partly on that channel and partly on
  the one the engine drives the browser through, and it is compared when
  the engine decides, after the page has come to rest, not at the moment
  the write was told of. No way was found to get a later document's form
  counted; it is the browser's behaviour, not a promise it makes.
- **Two behaviours of the browser that the rule for forms rests on.** A
  timer that makes a frame, has it send a form to the top and takes it away
  again, all just before the act begins, would leave no frame to be seen and
  none counted since. It was not got to work in 574 tries, for two reasons
  that were measured and are not promised: while a navigation of the main
  frame is pending the browser answers none of the engine's questions, so
  the press cannot be finished on the old document; and the form's
  navigation waits its turn in the same queue as those questions. If either
  changes in a later browser, this opens. It is a gate before trusted
  verdicts are activated.
- **Dialogs** (`alert`, `confirm`) are dismissed by the engine and count for
  nothing.
- **An act that expects a write may open a window**, which stays open to
  the end of the check; only typing and an act that sends nothing are held
  to opening none (a window opened and closed again counts too).
- **Which document sent a write, not what caused it.** A write the page
  sends by itself while the engine's act is under way (on a timer, say) is
  counted as the act's if it is the one expected. The rules say where a
  write came from; they do not say the press brought it about.
- **A script address before the engine first looks.** A page that puts
  another document in its own place through a script address as it loads,
  before the engine has taken its first count, is the document the engine
  opened, as one that writes over itself while it is parsed is. Later it is
  refused.
- **Pressed where a person would not have reached.** The engine does not
  ask what lies on top while it presses. A button that hides itself or is
  covered at the press, and a handler on an element inside the button
  (a person's click lands on the inner element; the engine's on the
  button), behave otherwise than under a person's hand: the first is
  pressed all the same, the second is not triggered and the check ends
  unverified.
- **A field that changes what is typed** (to capitals, say, or by adding a
  space) ends `step-not-done`: the engine takes a fill as done only if the
  field then holds exactly the text.
- **Ordinary pages that end `write-not-attributed`:** one whose click sends
  its write from a frame or a worker; one that changes its address first and
  sends afterwards; one that sends a form and has any frame in it (an
  embedded widget, an analytics frame) or another page open beside it; one
  that adds a frame as the form is sent; and one whose form leads to a page
  that has a frame in it, since the frames of the page it lands on have been
  counted by the time the engine decides. That last refusal is broader than
  the rule needs (those frames cannot have sent the form) and is left so
  rather than rest more on the order of the browser's events.
- **A page that writes a new document over itself as it is parsed**
  (`document.write` before it has loaded) is the document the engine opened.
  A page can draw anything by script in any case; the rules are about where
  the page is and which document acts, not what it draws.
- **Ordinary pages that are `address-not-bound`:** a router that works by
  fragment or adds one on starting; one that adds or removes a trailing
  slash; one that keeps its state in a query; one that restores a scroll
  position with a fragment; any client-side redirect; a page that opens or
  writes its document anew after it has loaded; a page that takes over
  navigations (the Navigation API), where even a same-address history call
  is told of as something else; an act that sends nothing and follows a
  link.
- Choices the design leaves open, fixed in the code: a viewport of 1280 by
  720; half a second between two tries of a condition after a write, which
  is also tried again while its element is missing or not yet a number; a
  minus sign only at the very start of a number; exactly two decimals for an
  amount in units.
- **The quote's language is told only by its letters.** A quote in another
  language that is written with the plain alphabet is not refused, and its
  words for a bound or a negation are not known.
- **A reading in hundredths cannot be bound to a quote that writes the amount
  in units** ("21.60" in the text, 2160 on the page): the expected value is
  the number written in the quote, and it must be one the reading's unit can
  spell.
- **The words that refuse a quote are common ones.** A sentence with "no",
  "not", "never", "over", "under", "about", "around", "some", "within",
  "between", "limit", "empty", "missing", "zero", "by", "per", "each",
  "every", "if", "may", "more", "less" or "from … to" anywhere in it cannot
  be bound, whatever the word is about; nor can one with an accented letter
  in a name, with `>` in it (a block quote, an arrow), or struck through.
- **Common ways of writing criteria cannot be bound.** One requirement to a
  line without full stops, and lines of "Given … When … Then …", are
  refused as the middle of a sentence; so is a line after a bold label or
  after a line that ends with a bracket; so are lists marked with letters
  or bullets other than `-`, `*`, `+` and numbers, and tables written
  without spaces. These are refused because a line break alone does not say
  where a sentence ends.
- **The list is still a list.** A bound or a negation worded in a way that
  is not on it ("no fewer" is, "peaks at" is not) is taken for an
  equality. What the sentence means is the approver's judgement, and the
  approval screen is to show the quote with the lines around it.
- **A sentence that goes on after a full stop** is not seen to go on: "The
  balance is 100. It may be more after a refund." can be bound by its first
  line. Neither is a line that carries on a sentence and happens to begin
  like an item of a list, or what a paragraph further up says about the
  quote.
- **What is above a quote is read only so far.** A line that introduces a
  list and is followed by an empty line, an introducing sentence that ends
  with a full stop, a heading above the nearest one, a heading written by
  underlining or in bold, and rows of a table below the quote are not read.
  A bound stated there is not seen.
- **A whole section can be unbindable.** Under a heading with a listed word
  in it ("Add to cart", "Sort by price", "Limits and balances", "Default
  settings", "Pricing per seat", "About the account"), or with a date or a
  range of versions in it, nothing can be bound. A line of a code block
  that begins with `#` is taken for a heading. A row of a table with a
  listed word in it refuses every row below it.
- **Dates, telephone numbers and the like refuse a quote** (a digit, a
  dash, a digit reads as a range), and so do "min" for minutes, "May" for
  the month and `R&D;`.
- **A number's sign: what is refused though it is harmless**, and what is
  not seen. Refused: a number right after an opening bracket ("(100
  items)"), a number with a dash after it ("100 – always", "a 100-point
  scale"), a number after a dash that is not a plain list marker (a list
  marked with a longer dash, "- $100 off"). Not seen as a sign: a currency
  code that is not three capitals before the number ("-usd 5", "-kr 5",
  "-Rs. 5"), and "5 (CR)".
- **Characters.** The first line of a file that begins with a byte-order
  mark cannot be bound. Neither can a quote with a picture made of several
  joined ones, a flag of a region, or a number in a keycap. Which
  characters count as unassigned depends on the version of Unicode the
  engine's runtime knows.
- A line that ends "… is no." or "…, etc." or with a full stop inside curly
  quotes is not taken to end a sentence.
- A word broken over a line with a hyphen ("at le-" and "ast") is not put
  together again.
- A number that begins a line and is followed by a full stop and a space is
  read as the number of a list item, and cannot be bound.
- The engine's own limits (`CHECK_LIMITS`) only ever end a check as
  unverified. A check is given up five seconds past its limit even if a page
  keeps the browser busy.
- Once, on this machine and once on a reviewer's, the browser the tests
  share stopped in the middle of a run; every check after it ended
  `engine-error` or `setup-failed`, none with a verdict. It did not happen
  again and the cause is not known.
- The tests that hold the runner unused read source text. They list what the
  runner exports and look for those names everywhere code lives; they are
  not a proof.
- For an amount, the currency sign or code is not compared.

## The page inventory (not evidence)

`packages/agent/src/remote/inventory.ts`, and the command
`releaseproof inventory --target <origin> --paths /,/account --out <file>`
(with `--allow-local-target` for a target named `localhost`, as for a remote
run, and for nothing else on this machine).

**What it is.** A list of what could be read and operated on given pages of
a target: for each page its title and, for each element a binding could
address, a locator, a kind (`number`, `amount`, `text`, `field`, `button`,
`link`), a few words of the page near it, and whether it is a field for a
secret. It is meant as material for drafting approved checks later, by a
person or by a program. No model is involved in taking it.

**What it is not.** It is not evidence and it establishes nothing. No check
is carried out, nothing is compared, and no verdict, record or result comes
of it. No run takes one unless it is told to take one after an approved
check's journey (below): otherwise the command does, and a test holds that
nothing else in the engine's source uses it. A remote run reports
`verdictsTrusted: false` exactly as before. An inventory is signed by
nobody; its `sha256` says that two inventories hold the same things and
nothing about where one came from. What it says is what a page said when it
was looked at, and a page can say anything.

**How it is taken.**

- Only the paths it is given are opened. Each is a static path of the one
  target, held to the rule a binding's `open` step is held to; the target is
  admitted by the rule for a remote run's target. Nothing is followed,
  pressed, typed or sent.
- Only in the browser an approved check is carried out in
  (`protected-check.ts`): it can reach nothing but the target, and every
  request is let go by the engine one by one. **Where that browser cannot be
  had, nothing is asked of the target and the answer is the refusal**, in
  the isolated browser's own word where it gave one.
- A page is held to what a check with no `act` is held to, and gives nothing
  where such a check would say nothing. A page that sends a write as it
  loads has the write held and not sent, and is listed as not taken
  (`uncounted-write`). A page that opens a socket to the target, or sends
  anything nobody can account for, is not taken (`request-not-accounted`).
  So is one that is answered with an error, sends the browser on, has an
  error of its own or never comes to rest. A request to another host is
  blocked, as for a check; the page is still read, and its entry says it was
  kept from something (`otherHostBlocked`). Each page is opened in a browser
  context of its own (after an approved journey, in that journey's: below), and what one page does is not held against another,
  with one exception: what was refused on the way is counted when a page
  has been closed, and something a page sends late, as it is left, can be
  counted after that. It is then held against the page that follows, which
  gives nothing in its place. Nothing reaches the application either way;
  the count only falls on the wrong one of two pages. (For the last page
  opened the browser is ended before the count, so nothing comes late.)
- An element is listed only if a locator of the two kinds a binding may use
  (a test id, or a role and an accessible name) finds exactly one element on
  the page by the runner's own finder, hidden ones counted, and that element
  is the very one described. Elements under a locator that finds several
  are left out and counted (`skippedAmbiguous`), and so are fields, buttons
  and links that no such locator finds (`skippedUnaddressable`).
- The page's text is data, and is taken by one rule about where a text
  stands. Text is taken only from text nodes, read in a world of the
  engine's own which the page's script cannot reach, and only from a text
  node that is both:
  - not inside anything that holds something other than words a person
    reads on the page: a script, a style, a template, a `noscript`, a field
    of any kind (`input`, `textarea`, `select`, `option`, `datalist`,
    anything `contenteditable` or made editable by its style
    (`-webkit-user-modify`), the whole page when it is in `designMode`,
    anything with the role of a field), a frame,
    an object, the head; nor inside anything marked `hidden` or
    `aria-hidden`; and
  - drawn: it has a box with a width and a height, on the page and not off
    its top or left edge; it is visible; the browser says its element is
    drawn (what a closed `details` holds is not, other than its summary,
    whether the text is wrapped in an element or stands directly in it);
    and nothing above it is not displayed, has no opacity, has transparent
    text (by colour or text fill, in any colour notation, or with an
    alpha of a hundredth or less), is clipped, or is cut down to a point with its overflow hidden.
    "Above it" is as it is drawn: text or an element placed into a slot of
    an open shadow tree is judged by that slot and what holds it in the
    shadow tree, not only by the element it is written in.

  Besides text nodes, three attributes an author writes on an element to
  name it are taken: `aria-label`, `placeholder`, and the `value` of an
  `input` whose type is `submit`, `button` or `reset`, which is the label
  drawn on it. (Of an image `input` only an `aria-label` is taken. An
  `input` of any other type is a field, whatever role it states, and
  nothing of its own is taken.) They are taken **only of an element that
  is itself drawn** by the same tests, is not marked `hidden` or
  `aria-hidden`, and has nothing above it that fails them; and a
  placeholder only while the browser shows it, that is, while its field is
  empty, and only if its own style does not make it transparent (by
  colour or text fill), hidden, or of no size. Asking whether a field is empty is all that is
  asked of the field. Other attributes (`title`, which is drawn only as a
  tooltip, `alt` of an image, `aria-description`, `data-*` other than as a
  test id, `href`) are not taken. So a filled field named only by its
  placeholder, or an element named only by its `title`, has no name here
  and is counted as unaddressable.

  So **what a field holds is never read**: no property of a field is asked
  for, and a field's text is not taken. (To tell a number from words, an
  element's text is read as the runner reads it; that is not done of an
  element that holds a field, which is then listed as `text`.) Nor is inline data of a script, a
  comment, or text kept for screen readers only (other than the naming
  attributes above, of an element that is drawn). The same rule makes an
  element's own words, its label, what stands before it, its row, its
  column and the heading above it. Tests hold each case, and that a marker
  put in every such place is nowhere in the inventory.
- What is taken is then cut to a length; characters that are not seen or
  that change the direction of reading are taken out, by the rule for
  criteria text; **a word that looks like a key or a token is dropped
  whole**; and **every number is written as `#`**, one sign however long
  the number was and whatever its sign. The page's title is treated the
  same. Of an element that shows a number or an amount, its own text is not
  kept at all. This is so that nothing can later choose an element because
  it happened to show the expected value, and so that a secret a page shows
  is less likely to be carried on.
  - "A number" is: every character Unicode calls a number (digits of any
    script, the Roman numeral characters, superscripts, fractions, circled
    numbers), the Han numerals (plain and financial), and a run of those
    with the marks that group them, with a sign before it. **A number
    written in words ("twelve") or in Latin letters ("VIII") is not taken
    for one and stays as it is.** The Han numerals include those for
    twenty, thirty, forty and two hundred and the Japanese financial
    one, two and three.
  - "A word that looks like a key or a token" is: eight characters or more
    with a letter and a numeral in it; twenty or more of letters, digits
    and `+ / _ = . ~ -` with upper and lower case mixed; or more than
    sixty-four characters. It is a plain rule and a conservative one. It
    drops some ordinary words (a long name in camel case, "COVID-19"), and
    it does not know a secret that reads like a word.
- A locator has to be kept letter for letter to find its element, so
  nothing can be written over in it. An element is left out and counted if
  its only locator holds a number (`skippedWithDigits`), or holds a
  character that is not seen, a word that looks like a token, or more than
  a short length (64 characters for a test id, 80 for a name;
  `skippedUnaddressable`). An element whose accessible name would come from
  what a field holds or from text that is not drawn is not listed either:
  the name is put together from drawn words, and from the naming
  attributes above of an element that is drawn, and listed only if the
  runner's finder finds the element by exactly that name.
  **A locator that is listed is still the page's own words**: a test id or
  a name is whatever the page's author wrote there.
- There are limits on pages (20), elements of a page (200), the length of
  each text, the size of the whole, the time a page may take (the runner's
  own limits, a minute at most) and the time of the whole (five minutes,
  or less with `--max-seconds`). A page that was cut says `truncated`. A
  page whose turn came after the time of the whole was over is not opened:
  it says `notTaken: "time-ran-out"` and `notReached`. More paths than the
  limit is refused: no page is left out without a word.
- The file is created for its owner alone (mode 0600), and never over a
  file that is there.

**Limits to know about.**

- `kind` is a hint. Whether a check may read an element (that it is
  displayed, legible, with nothing over it) is decided by the runner when a
  check is carried out, not here. An element is passed over here only when
  it has no box at all.
- The role and name of an element are guessed for common elements and then
  asked of the runner's finder. An element whose accessible name comes about
  in a less common way is not found by its guess, and is counted as
  unaddressable although a locator for it may exist.
- Elements inside frames or shadow trees are not listed. Text placed into
  a closed shadow tree is judged by the page around it only: what the
  closed tree does with it cannot be seen from outside, so text such a
  tree keeps for screen readers only, or in a closed `details`, is taken.
- What is "drawn" is judged from the page's layout and styles. Text in the
  colour of what is behind it, or under something else, is taken as drawn.
  Text a page shows on purpose is taken, whatever it is: a page that prints
  a secret as ordinary words has it in the inventory, unless it looks like
  a token.
- "Drawn" is judged by plain tests, and some text that no person sees passes
  them and is taken: text clipped by a box with its overflow hidden that is
  larger than a point (the hidden slides of a carousel), text off the right
  or the bottom of the page or fixed below the window, text scaled down to
  almost nothing, text made invisible by a filter or a mask, text of an
  opacity or a colour only just above a hundredth, and SVG text with no
  fill. An element that holds an element made editable by its style alone
  is still read to tell a number from words (its own text, never more than
  whether it is a number).
- The token rule judges one word at a time. A secret shown in groups of a
  few characters (a two-factor secret in groups of four, a key in groups of
  hex digits), or a token parted by spaces, passes it in pieces, with its
  numerals written as `#`; and a token of letters alone is a word to it.
  Pages are opened without a session, which is where such secrets are
  usually shown (but see "After an approved journey", below).
- A form answers for a property with whatever field of its own bears that
  name. The inventory's own reading does not ask elements for their
  properties, so such a page is read; an element inside a form whose
  "parent" is one of its fields has no place that can be told and is left
  out (`truncated`). Two names, `getAttribute` and `hasAttribute`, stop the
  finder itself, which is the browser library's: such a page is not taken
  (`engine-error`), as a check on it would say nothing.
- Pages are opened with nothing stored and no setup (other than after an
  approved journey, below): a page that needs a signed-in session shows
  what it shows without one. They are opened with
  the browser's own language and time zone, not with a binding's.
- The words near an element are chosen by simple rules (a label, what
  stands before it, its row and column, the heading above). A hostile page
  can put any words there. They can mislead whoever drafts a check from
  them; the approver's review and the runner's own rules are what stand
  against that.
- The file holds the paths it was given. The command prints none of them,
  and nothing of a page: counts, the engine's fixed words and the hash.
- It was built and tested against stand-in pages made for its tests. It has
  not been used on a real application.

### After an approved journey

`releaseproof run-remote ... --approved-checks <file> --inventory-after <check id>
--inventory-paths /account,/checkout --inventory-out <file>`: all three or
none, and only with `--approved-checks`. Anything wrong with them (an id
that is not exactly one check of format version 2 among the run's verified
signed sets, a path the rule above refuses, more than 20 paths, an output
file that is there already) refuses the run before it is claimed.

**What it is.** The same inventory of the given pages, taken after one
approved check's journey **in the isolated browser context that check ran
in**, with its cookies and storage, and **only if the journey ran to its
end**: every step done, and the check verified or failed, and no page of
the journey closed with a request of its still under way (such a journey
stopped `page-not-at-rest` before the engine accounted for that request at
the close, and had no inventory then either). The file (new,
mode 0600) is a page inventory with `afterJourney: { runId, bindingId,
bindingSha256 }` added. Nothing of what the check came to (outcome,
observed or expected value) is in it. Where no page was opened, no file is
written and one line says why, in fixed words: the journey did not run to
its end, or closed a page with a request still under way
(`journey-not-completed`), the browser could not be had
(`browser-not-had`), too little of the run's time was left
(`no-time-left`), the checkpoint's counts for the check did not come to
rest or did not account for it (`journey-not-accounted-for`), the check
was not carried out (`check-not-carried-out`), a value the journey used
is longer than 256 characters (`journey-value-too-long`), its fixture's
answer held more than 1,000 values or was nested deeper than 16
(`journey-values-too-many`), or what was read could not be put together
(`not-assembled`). The exit status and the result are the
run's either way. A file that could not be written whole is removed (one
that was there already is never touched).

**What the journey used is filtered out, as far as a filter can.** This is
a best-effort filter of the values the journey is known to have used, not
a guarantee that the file holds nothing of the account. The check holds
every value of its fixture's answer (each string and number in it) and
every text it typed. The pages are handed a test of whether a text holds
one of those values, never the values
(`packages/agent/src/remote/journey-values.ts`).

- *The comparison.* Value and text are both put in one Unicode form
  (NFKC), case-folded, and stripped of everything that is not a letter or
  a digit, so `Jane<br>Fixture`, `JANE | fixture` and `janefixture` are
  one text. Each value is looked for as typed and with every number in it
  written as `#`, as the file writes a page's text. A value of four
  characters or more in that form is looked for anywhere in the text; a
  shorter one as a whole word, or words standing next to each other
  (`Amy` in `Hi, AMY!` and in `A<b>my</b>`, not in `Amyloid`).
- *Parts of a value.* Each value is also split at every character that
  is not a letter or a digit, and each part of three characters or more
  is looked for as a whole word (six or more: anywhere, too). So
  `zebracorn@example.test` is also looked for as `zebracorn`, `example`
  and `test`, and a value a page shows in pieces, one per element, is
  found in each piece that is a whole part of it. A text with such a word
  in it is left out whether it shows the value or not.
- *Numbers.* A value or part that is nothing but numbers (`0`, `42`,
  `100`) is not looked for: the file writes no number, only `#`.
- It finds more than the values; that is meant.
- *Before anything is cut.* The page's reader hands back every text it
  cuts 512 characters longer than it keeps, on the side it cuts it on (the
  margin is the one number it is given; it is given no value), and the
  test is made on that, in Node, before the text is cut to what is kept.
  A value no longer than 256 characters that reaches into what is kept is
  then wholly in what was tested. A journey that used a longer value has
  no inventory after it (above).
- *Texts together.* An element is left out if any of its texts holds a
  value, each alone or all of them joined (so a value split between an
  element's label and its placeholder is found): its test ids, the role
  the page wrote, its name, its own words, the texts near it, both as
  handed back and as kept, and its locator and nearby text as written. A
  title is blanked if it holds one, as the page had it or as it is
  written.
- *Elements apart.* The page's reader joins the text nodes of an element
  as they stand, so `<span>Amy</span><span>Lee</span>` is `AmyLee` in the
  file, as before. For the test alone, it also hands back each text with
  a space between every two text nodes (`Amy Lee`), so the words of
  elements next to each other are words apart there; both are tested.
  What is written, and the hashes, do not change.

Each page says how many of its texts were left out
(`skippedJourneyValue`, a number, on every page of such an inventory;
hashed only where it is there).

**What the filter does not catch.**

- a value split inside a word across elements: in
  `<span>zebra</span><span>corn</span>` the element holding both is left
  out, each span alone is listed;
- a value glued to other letters inside one text node, where it is
  shorter than four characters (`asAmy`) or the part of it that is glued
  is shorter than six (`mytest` for `zebracorn@example.test`);
- a value spread over more than 512 characters of other text where a text
  is cut;
- a part of a value shorter than three characters shown on its own (`Ed`
  and `Ng` of `Ed Ng`, each in a link of its own);
- a value the application itself shows cut short (`zebrac…`);
- a value the page shows in another encoding, or transliterated, or in
  other words (a number written out);
- any text the application shows that the journey did not type and its
  fixture's answer does not hold: a display name the application keeps
  for the seeded account, for one, is listed like any other words.

On 4 December 2026 the owner decided (D1) that such a file of synthetic
pages may be sent to a paid model, subject to the final approval of the
spending, through a stricter filter only: a model drafting checks is shown
test ids made of words of the criteria text and of the synthetic shop's
own test-id words (`apps/shop/test-id-words.json`, given with
`--test-id-words`, approved by the owner on 4 December 2026 for that
experiment only), roles named only with words of the criteria text, each
such element's kind (which the engine decides), and words of the criteria
text; nothing is counted (docs/design/DRAFTED-CHECKS.md). The best-effort
filter above is not what decides what reaches the model. And no check
drafted from such a file is a proposal unless the approved check whose
journey it was taken after is given (`--journey`): then a draft that only
opens pages and reads is proposed as a check carried out after that
journey (stage 3 of design/READ-AFTER-JOURNEY.md), unless it breaks a rule
of the two together, and every other waits for a person. Each says which
approved check's journey its pages were read after. For the current
milestone, the initial Option F experiment, a paid model run of such a file
is made only with that check given (the owner's decision of 5 December 2026;
docs/design/DRAFTED-CHECKS.md).

**What it changes of the check.** Each page is held as above (a write is
held and not sent and ends that page; other hosts are blocked; nothing is
pressed or typed), and the check is never given a verdict by it, but can
lose one:

- How much of the run's time is left is asked first, when the journey is
  over: the pages are given what is left, less what the checks after this
  one may take (each its own limit and 15 s), less ten seconds for the
  counts to come to rest and three of the runner's five-second graces for
  the inventory's own ending. So the run's limit is not passed for it,
  whether a check comes after it or not. Nothing left: no page is opened
  and nothing is waited for.
- Then the checkpoint's counts must count nothing new for a second (at
  most ten seconds are waited) and account for the check. That is only the
  gate for opening pages: the check is not held to those counts.
- The check is held, as without an inventory, to everything the
  checkpoint counted by the time the browser is ended, less what each page
  of the inventory accounted for on its own: a page's counts (from its
  opening to the next page's, or to the browser's end) are taken off where
  nothing is against them (nothing refused or failed, no more forwarded
  than that page's own requests), whatever else ended that page. A page
  whose counts do not account for themselves leaves them on the check,
  which then loses its verdict (`request-not-accounted` or
  `request-failed`); so does anything refused or failed on the way that
  the browser sends for the check after its counts came to rest, since it
  falls in some page's counts. With no page opened, nothing is taken
  off. A write a page of the inventory sends is held and not sent; the
  page is not closed until the browser says each such write is over (for
  no longer than the page's own time and the five-second grace), since the
  browser library drops what it was told to do with a request of a page it
  has begun to close, and the browser would then let that write go without
  the engine's mark (the checkpoint would refuse it and the check lose its
  verdict). The record's `network` is the counts the check was held to.
- Where every page accounts for itself, the check's record and the result
  are what they would be without the inventory, and tests hold that.

The pages share the journey's cookies and storage with each other. A
route the browser library made later is asked first and falls back to no
other, so the check's own approved background writes and tolerated
answers do not apply to a page of the inventory (a test holds that).
Nothing reaches the application that the engine did not let go, either way.

**It is not evidence, and it is bound by its hash**, taken under a first
member of its own, `releaseproof-page-inventory-v2`, with the run, the
check's id and the check's hash; an inventory without `afterJourney` is
hashed as before, byte for byte. `draft-checks` carries `afterJourney` into
its set (`inventoryTakenAfterJourney`). Without that check given
(`--journey`), no draft of such an inventory is a proposal: each waits for a
person and says which approved check's journey its pages were read after;
with it, a draft that only opens pages and reads may be proposed as a check
carried out after that journey (docs/design/DRAFTED-CHECKS.md). It reads a page that was never reached
(`notReached: true`, with `notTaken: "time-ran-out"`) as the inventory
writes it, plain or after a journey; no draft names such a page, and the
draft input's hash covers the field only where it is there. An approval of paid drafting binds the
inventory's SHA-256, which covers the journey.

## Drafted checks (suggestions, not approvals)

`packages/agent/src/draft/propose.ts`, and the command
`releaseproof draft-checks`. Design:
[design/DRAFTED-CHECKS.md](design/DRAFTED-CHECKS.md).

From a criteria text and a page inventory, software can suggest approved
checks. **What it writes is a set of suggestions: nothing in it is approved,
nothing in it is evidence, and no check is carried out to make it.** A
proposer says which line could be read on which page, by which steps, in
which element. Code builds each binding itself: the quote is the line the
proposer named, taken from the criteria text; the expected value is a number
the engine reads in that line; the times are fixed; and nothing of an
approver's own is produced. A suggestion is kept only if the engine's rules
for approval, and the rules this runner holds a binding to before it carries
it out (`criteriaProblems`, `checkProblems`), have nothing against it and it
names nothing outside the inventory. Every line of the criteria text is accounted for: suggested, not
suggested with a reason, or not kept with a reason.

No model is called. Two proposers exist and neither costs anything: one
replays suggestions recorded in a file, one chooses elements by their
words. No run makes or takes a draft set, and the runner is not changed by
any of this: a check is carried out only when it was approved and signed, as
before.

One limit to know here, since it is the runner's rule that makes it: a check
must have a condition, a `see` step, and a `see` states the number that must
be shown. A check carried out after an approved journey (a read, above) is
the one exception: the journey's conditions, each seen to hold in the run
before the read starts, are its conditions, so it needs no `see` of its own
(the owner's decision D1 of 5 December 2026,
[design/READ-AFTER-JOURNEY.md](design/READ-AFTER-JOURNEY.md)); handed to the
runner by itself it is refused, as every read is. An inventory holds no number a page shows. So a suggestion made
from an inventory alone can only take a condition's value from the criteria
text; the design note says what follows from that.
