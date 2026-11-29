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

| How the page is closed | Reached the server | Told of | Reached the server and never told of |
|---|---|---|---|
| Closed as it is | 4,448 | 4,332 | 310 |
| Script switched off first, then closed (as the runner does on the plain path) | 4,885 | 4,852 | 77 |

One run of each, on one machine; the numbers vary from run to run, and are not nothing in any run made.

So: **when a page is closed while its script is sending, some requests reach the application that the browser
library never tells of**, although every request is supposed to wait for the route. Switching script off first
makes it rarer and does not end it.

## What follows

- **This is enough to explain the unresolved failure**: a request sent in the moment a page is closed reaches
  the application, the application cuts it off, and the runner, which was never told of it, has nothing to
  count. It is not shown that this is what happened in the three sightings; it is shown that it can.
- **The plain path cannot close this by itself.** The runner cannot count what it is not told of. The three
  tightenings merged in #71 are still right (each only makes a check unverified), and none of them can see such
  a request.
- **The protected path is where it is closed.** There, nothing reaches the application but through the
  engine's own proxy, with a ticket the engine gave for that one request. A request the engine was never told
  of has no ticket: it is refused before the application sees it, and counted, and the check is unverified.
  That is by construction, and the existing tests of the protected path hold that the application receives
  exactly what was forwarded. A test that sends requests through a closing page on the protected path, and
  holds that the application received none of them unticketed, has not been written yet.
- **The test that fails now and then asserts, of the plain path, something the plain path cannot promise.**
  What to do with it is a decision: keep it as a known intermittent failure until the plain path is retired;
  restate what it claims for the plain path; or move its claim to the protected path, where it holds. It is
  not changed here.
