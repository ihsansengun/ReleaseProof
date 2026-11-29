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
