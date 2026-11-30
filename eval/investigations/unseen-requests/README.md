# Requests that reach an application without the engine being told

An investigation run by hand on 29 November 2026, into the unresolved failure of the test "a request that fails
in the last moments of a check is not passed over" (`docs/MISSION.md`, open item 9). It uses the browser library
alone: no part of the engine.

## What was asked

The check runner watches what a page sends through the browser library's events, and holds every request itself
before letting it go. Can a request reach the application without the library ever telling the runner of it?

## What was done

A page sends three numbered requests every millisecond. Every request is held by a route that lets each one go,
as the runner's does. After a few milliseconds the page is closed. The server writes down every number it
receives; the script writes down every number the library told it of. This is repeated 150 times.

## What it showed

The author's runs (150 rounds each, a page sending three requests every millisecond):

| How the page is closed | Reached the server | Told of | Reached the server and never told of |
|---|---|---|---|
| Closed as it is | 4,448 | 4,332 | 310 |
| Script switched off first, then closed (as the runner does on the plain path) | 4,885 | 4,852 | 77 |

An independent reviewer set out to refute this and could not. With a variant that listens on the page as well
as the context, counts the route's own calls, marks each request the route lets go with a header, and keeps
listening for four seconds after the page is closed:

| Variant | Rounds | Reached the server | Never told of | Reached the server without the route's mark |
|---|---|---|---|---|
| Three requests a millisecond, page closed | 40 | 1,155 | 55 | 190 |
| The same, script switched off first | 40 | 1,393 | 26 | 62 |
| The same, page left open (control) | 40 | 1,182 | **0** | 0 |
| **One request on a timer**, page closed | 400 | 330 | **22** | 41 |
| One request on a timer, script switched off first | 400 | 335 | **6** | 21 |

- Not told late: none was told of more than 30 ms after the close. Not told elsewhere: the page and the context
  were told of the same requests. Not a fault of the numbering.
- **Only at closing**: with the page left open under the same load, every request was told of and held.
- **Not only under load**: it happens with a single request on a timer, which is the shape of the failing test.
- **Two kinds, not one.** Some requests are never told of at all, and the route never runs for them. A second,
  larger kind is told of by an event, but the route never runs for it either: it reaches the server without
  having been held. "Every request waits to be let go" is not true at closing for either kind.
- Switching script off first makes both rarer and ends neither. (What is left then is consistent with requests
  begun before the switch and let go at the close; that was not tested directly.)
- The browser itself usually knows: a second session listening to its own network events saw most of the
  requests the library never told of (64 of 89 in one run), and not all.

Numbers vary from run to run and from machine to machine. In no run made were they nothing.

## What follows

- **This is enough to explain the unresolved failure**, in the very shape of the test: one request sent in the
  moment a page is closed reaches the application, the application cuts it off, and the runner, which was
  never told of it, has nothing to count. By a reading of the runner, nothing else in it would stop such a
  check from being verified: everything it counts on the plain path, it counts from the library's events. It
  is not shown that this is what happened in the three sightings; it is shown that it can.
- **The plain path as it is cannot count what it is not told of.** The three tightenings merged in #71 are
  still right (each only makes a check unverified), and none of them can see such a request. Listening to the
  browser's own network events as well would catch most of them and not all, so it would narrow the gap and
  not close it.
- **The protected path is where it is closed.** There, nothing reaches the application but through the
  engine's own proxy, with a ticket the engine gave for that one request, and the ticket is put on in the very
  route these requests go round. A request of either kind therefore arrives without a ticket: it is refused
  before the application sees it, and counted, and the check is unverified. That follows from the code and
  from the measurement above (none of the requests that went round the route bore its mark). The cost: on the
  protected path a page that is still sending when it is closed makes its check unverified. A test that sends
  requests through a closing page on the protected path, and holds that the application received none of
  them, has not been written yet.
- **The test that fails now and then asserts, of the plain path, something the plain path cannot promise.**
  What to do with it is a decision: keep it as a known intermittent failure until the plain path is retired;
  restate what it claims for the plain path; or move its claim to the protected path, where it holds. It is
  not changed here.

## In the runner itself (29 November 2026, later the same day)

The above uses the browser library alone. To find out whether it is what happens in the failing test, the
test's own journey was run many times through the check runner, by a harness in the runner's test file that
is skipped unless asked for and asserts nothing:

```
cd packages/agent
RP_CUT_ROUNDS=60 npx tsx --test --test-force-exit --test-name-pattern="by hand: what the engine was told" test/remote-check.test.ts
RP_CUT_ROUNDS=90 RP_CUT_FROM=2380 RP_CUT_STEP=6 npx tsx --test ...   # aimed at the moments a page is being closed
```

A check of that journey opens five pages, so the engine sees five requests; the request the application cuts
off is a sixth. For every run in which the application was asked for it, the harness says whether the engine
was told (its count of requests), when the request arrived, and how the check ended.

| Batch | Checks | Application asked | Engine told | of those, verified | Engine not told | of those, verified |
|---|---|---|---|---|---|---|
| The suite's moments | 240 | 190 | 189 | 0 | 1 | 1 |
| The same | 360 | 274 | 274 | 0 | 0 | 0 |
| The same | 360 | 290 | 290 | 0 | 0 | 0 |
| Aimed at the closing | 360 | 260 | 258 | 0 | 2 | 2 |
| **All** | **1,320** | **1,014** | **1,011** | **0** | **3** | **3** |

The three:

| Sent after its page loaded | Arrived (ms into the check) | Engine's last reading | Check over | Requests the engine saw |
|---|---|---|---|---|
| 2480 ms | 8495 | 8492 | 8596 | 5 |
| 2560 ms | 8982 | 8976 | 9081 | 5 |
| 2554 ms | 9083 | 9079 | 9183 | 5 |

Each arrived three to six milliseconds after the stamp of the engine's last reading, which is taken once the
engine has closed the page it held (the request was sent before or during the closing and reached the
application just after it), and about a hundred milliseconds before the check was over. The record printed by
the fourth sighting in CI (docs/MISSION.md, open item 9) is of the same kind: five requests seen, none given
up, verified.

**What this establishes.** In 1,014 runs in which the application was asked, the check ended verified exactly
when the engine had not been told of the request, and never when it had. The failure of the test is a request
that reaches the application just after its page has been closed and of which the runner is never told
through the browser library's events: a few in a thousand of the runs in which the application is asked at
these moments (the rate varies from batch to batch). It is not a fault in what the runner does with a request
it is told of. Established for the harness's runs and, by its record, the fourth sighting.

**Checked independently.** A reviewer set out to refute this and could not. The harness again: 186 asked, 2
not told, both verified, 184 told, none verified. And a probe of the reviewer's own around the real runner,
with its own listeners on the context and on each page, the page's close stamped on the server's clock, and
300 ms of listening after the check: 278 asked in two runs, 1 not told (verified), 277 told (none verified);
in that one, the page's close event at 8981.9 ms, the request at the application at 8984.6 ms, and no request
event on the context or the page then or after. The reviewer also confirmed from the code that a request the
runner is told of is always counted, before any rule, and that every one of the 277 came from the held page.
Altogether: 1,478 asked, 6 not told and all 6 verified, 1,472 told and none verified.

**What it does not establish.** Why the runner is not told (the first part of this file shows that the library
does not tell, not why); whether the browser itself reported the request to the library, which was not
measured in the runner (an observer on the browser's own channel, attached to every page, over five hundred
or more asked runs, would settle it); and the two earliest sightings, of which no record was printed. In the
reviewer's one case the application received the request twice, 0.4 ms apart, probably the browser trying
again on a connection that was reset.

**What was done about the test (owner's decision, 30 November 2026).** On the plain path the runner cannot see
such a request, so the test there now says what that path can promise: a request the engine is told of is never
passed over. A run in which the engine was not told is printed as the limit it is, and is not a failure. The
claim that every request is accounted for is made and tested on the protected path, where such a request bears
no ticket and is refused at the checkpoint before it reaches the application
(`packages/agent/test/remote-protected-check.test.ts`, "every request is accounted for as a page is left"). The
limit is written out in `docs/design/NETWORK-CHECKPOINT.md`, "Limits to know about".
