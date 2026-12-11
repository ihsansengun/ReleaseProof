# Design: the network checkpoint

Status: **built (`packages/agent/src/remote/checkpoint.ts`) and used only where an approved check is carried
out.** One part of the engine uses it: the one that carries a check out behind it ("The three parts together",
below). Since 1 December 2026 a remote run that is given signed sets of approved checks calls that part for
each check and reports what the checks came to, untrusted; a run that is given none calls none of it. (A
test would notice any other use of it. That test is a tripwire against wiring it in by accident, not a lock
against doing so on purpose.) Trusted verdicts stay disabled. The research behind it is in
`docs/research/rpai-33-network-boundary/`.

## Why

The check runner decides what a page did from what the browser tells it. Three review rounds showed that this
has no end: each rule about which document sent what rested on the order or the completeness of the browser's
reports, and the reports are neither ordered across channels nor complete (requests of a popup, of a service
worker, of a socket, and everything sent as a page is left are not told of on a page's session).

The owner's decision of 23 November 2026 is to stop inferring and to own the path instead:

- The engine holds every request of the page before it is sent and decides while it is held.
- The only way from the browser to the application is a proxy of the engine's own, which forwards what the
  engine released and nothing else.

This note is about the second part.

## The threat model it serves (owner's decision, 23 November 2026)

1. **Against a hostile application** the engine protects its own boundaries, its evidence and the integrity
   of its result. Acts stay bound to the authorised origin and document.
2. **For an honest application**, however it is built, a verdict reflects what could be observed of the
   approved journey.

ReleaseProof does not claim to establish the truth of data that a malicious application deliberately
falsifies.

## What the checkpoint does

One rule: **nothing reaches the application unless the engine released it.**

- A checkpoint is opened for one check, with the list of origins that check may reach (at most eight).
- It makes a **mark** (32 random bytes) and a **key** (P-256), both held in memory only, for that checkpoint
  alone.
- The engine attaches the mark, in the header `x-releaseproof-released`, to each request it lets go. The
  checkpoint forwards a request only if it bears exactly the mark (compared in constant time, given once) and
  is for an origin on the list; it removes the mark first. The application never sees it.
- Everything else is refused and counted: a request without the mark, for another origin, for a socket
  (`Upgrade`), or one that names one origin and asks another. What is not a request at all (bytes the
  reader of requests rejects) ends its connection with nothing said and is not counted.
- A released request whose `Connection` header names its own length, its encoding or its addressee for
  removal is refused: sent on without its length, its body would be read by the application as a second
  request that nobody released. (A browser does not let a page set that header; whoever holds the mark could.)
- For an `https` origin the checkpoint ends the browser's connection with a certificate it makes itself for
  that one name under its key, and opens its own connection to the application, **whose certificate it
  verifies itself** against the authorities Node trusts (its own list, and any added through
  `NODE_EXTRA_CA_CERTS`; not the operating system's store). A site that does not verify is not spoken to (502).
- The browser is told to accept the key by its pin (`keyPin`, for `--ignore-certificate-errors-spki-list`).
  There is no authority certificate: nothing exists that could sign for another key, and nothing is put in any
  trust store. Two things this does not say: under the pin the browser accepts any certificate with that key,
  whatever name is on it (the key is the checkpoint's alone, so the name adds nothing); and the browser still
  trusts the public authorities it always trusts, which matters only if it can reach something other than the
  checkpoint, and that is the next part's business.
- Answers, redirects included, are handed back. The checkpoint follows nothing. Requests and answers are
  written out again on the way, so the spelling of header names, the framing of bodies and, for an http
  origin, a path the address rules normalise can differ from what was sent; what is said in them does not. An answer that is
  not a final answer (a status outside 200 to 599, a change of protocol, nothing at all within the time) is a
  failure: the browser gets 502.
- A request is counted as **forwarded from the moment the connection to the application stands** (verified,
  for https), because from then the application may have acted on it, whatever it answers or does not.
- Closing it ends every connection, the application's side included, and lets go of the mark and of what the
  browser's connections are ended with. Nothing is counted afterwards.
- It listens on the loopback address only, or on a socket path that only its owner may use. A connection of
  the browser's lasts ten minutes at most and there are 256 at most.

## What it keeps

In memory, and nowhere else:

- **Counts** of how requests were dealt with, by outcome (a fixed list). These always go on.
- **Notes**, one per request, up to 2,000: the outcome, the method, the origin, the path **without its query**
  (at most 512 characters), and whether there was a query. The origin is one from the list or the word
  `other`: a name that is not on the list is the asker's text and is not kept.

- **Tickets that have been used**, where tickets are asked for ("The three parts together"): random text of
  the engine's making and nothing of a request, up to 100,000; past that nothing more is forwarded on a ticket.

No query, header, cookie or body is kept. The module writes no file and prints nothing; tests hold that, by
its text and by running it in a process of its own.

What is kept is copied out of the request, so that the rest of the request is let go: a test looks through
everything a process holds after requests have passed and finds their paths and none of their queries or
cookies. At most 2,000 notes of at most 512 characters of path: about a megabyte of text (measured: two to
three megabytes of memory under a flood of 30,000 long addresses, and no growth beyond that).

**A path is kept, and a path can carry something secret** (a link to reset a password, a session in the
address). It is also text a page chose. The checkpoint never writes or prints one.

**Gate before activation (owner's decision, 23 November 2026):** paths from these notes must be made safe
before they reach any report a customer sees or any log that is kept. That is to be done in the part that
uses the checkpoint, and is mandatory before trusted verdicts are activated. It is not enforced here.

The checkpoint does see everything the page sends and receives in clear while it passes. That is what ending
the connection means. By the owner's decision it is approved **for controlled testing with dedicated
synthetic accounts and test data only**; real customer credentials and sensitive production information are
not to pass through it at this stage.

## What it is not

- **Not the whole boundary.** A browser can send what goes through no proxy: measured, a page made the browser
  send UDP packets by WebRTC straight to an address of its choosing, and the browser's own settings did not
  stop it. That is closed by the operating system (a network namespace whose only way out is the checkpoint),
  which is the next part, and by the owner's rule a check refuses to run if the browser cannot be isolated.
- **Not a judge of which request is the intended one.** It forwards what bears the mark. Which request the
  engine releases, and how it tells the intended act's request from another, is decided where the requests
  are held, and is a later part with its own review.
- **Not for sockets.** An `Upgrade` is refused. Applications that need one cannot be checked through it yet.
- **Not HTTP/2 towards the browser.** It speaks HTTP/1.1 to the browser.
- **Not for an address in place of a name over https**, nor for an address in brackets or a name with a
  trailing dot. Over http a plain address is served, as tests and local applications have.

## Limits to know about

### The plain browser path cannot account for a request it is never told of

The check runner can be handed an ordinary browser (the "plain path": the
runner's own tests use it) or the isolated browser behind this checkpoint
(the "protected path"). They differ in what "every request is accounted
for" can mean.

**On the plain path the engine knows of a request only if the browser
library tells it.** As a page is closed, a browser sends some requests the
library never reports (`eval/investigations/unseen-requests`: in 1,478
runs in which an application was asked for such a request, the runner was
never told in 6, each arriving 3 to 6 ms after the engine had closed its
page; all 6 ended verified, and none of the 1,472 it was told of did). A
plain-path check can therefore end verified although the application
received a request, as a page was closed, that failed or was never
counted. **Nothing in this engine claims that the plain path detects a
request it receives no information about**, and its test says only: a
request the engine is told of is never passed over.

**On the protected path the claim holds, and is tested there.** The
browser can reach nothing but the checkpoint; the checkpoint forwards only
what bears a ticket the engine issued; what the engine was never shown
bears none and is refused before the application sees it, and the refusal
is counted and ends the check (`remote-protected-check.test.ts`, "what the
browser sends that the engine was never shown is stopped at the
checkpoint", which shows it every time). So whatever the library does or
does not report, the application receives nothing the engine did not let
go, and a check is verified only if the checkpoint refused nothing and
nothing failed on the way (the same file, "every request is accounted for
as a page is left", across the moments of leaving).

What that does not say: that a request the application cuts off always
ends the check. A read the engine let go just as its page is left, whose
failure is not learned before the page is gone, is an accounted request
whose answer was never seen: the engine does not count a read cancelled by
its own leaving of a page, and the checkpoint does not count as failed a
request whose browser went away before any answer. Where the failure is
learned (the usual case: the checkpoint answers for the application, and
the engine sees an error), there is no verdict.

No trusted verdict is to come from the plain path. Whether and when any
verdict is trusted is the owner's to activate (docs/MISSION.md).

(Owner's decision, 30 November 2026: the strong test of accounting moves
to the protected path, and the plain path's limit is stated.)

### Other limits

- **Where a name is** is asked of the system's resolver by the checkpoint. A name on the list that resolves to
  an address inside the worker's own network would be reached. The worker's network rules stand against that,
  not the checkpoint.
- **The mark is as secret as the engine keeps it.** It is sent only on the loopback connection to the
  checkpoint and stripped there. Script of a page does not see request headers the engine adds while a request
  is held (measured in the research). If it ever leaked to a page, that page could have its own requests
  forwarded; they would still be for a listed origin only.
- **A request the engine marks for an origin that is not on the list** is refused before any connection, so
  the mark is not sent there. The engine is to mark only requests for listed origins all the same.
- **The mark is one value for the whole check**, not tied to a method or an address. Which requests get it
  is the engine's decision, made where they are held.
- **A hostile application can waste a check**, not falsify it: it can answer slowly a byte at a time (the
  time limit is on its silence, not on the whole answer) or send bodies of any size. Answers that are not
  final ones do not count as an answer begun. A connection of the
  browser's ends after ten minutes whatever is said on it.
- **One connection to the application for each request**; none is kept for the next.
- **The oldest version of TLS spoken** is 1.2, by this code and by Node's own default.
- **Notes are in the order requests were dealt with**, not the order they were sent; and a request the
  browser gave up on after it was sent and before any answer began is counted as forwarded and as failed;
  one it gives up on in the middle of an answer is counted as forwarded only.
- **Answers before the final one** (a status in the 100s) are not passed on.
- **Anything on the machine that can reach the loopback address** can ask the checkpoint, fill its notes
  (the counts go on) and use up its 256 connections for as long as it keeps them, which keeps the browser
  out: a check that cannot run, not a wrong result. It cannot have anything forwarded without the mark.
- **Put right since the third review of the checkpoint** (each with a test):
  - *Only the application's own silence ends a request or an answer.* The checkpoint keeps its own clock
    for it: before an answer and between the pieces of one. Time in which the browser is the slow side
    does not count: while it is still sending its request (a large upload), and while it is not reading an
    answer (a large download), over http and https alike. An answer that is cut off, by that clock or by
    the application breaking it off, is counted as a failure after having been counted as sent on.
    What still ends a request whichever side is slow is the time one connection of the browser's may last
    (ten minutes); a download ended that way, or by the browser itself going away, is not counted as the
    application's failure. A request the browser never finished sending, ended by that same limit, is
    counted as sent on and as failed, though the browser was the slow side: the count cannot tell the two
    apart there.
  - *An https application that takes the connection and never greets* is a failure the browser is told of
    (502) after the time allowed.
  - *An answer whose end is told by a `Transfer-Encoding` other than `chunked`* is not handed to the
    browser: it is a failure.
  - *A request with an `Expect` nobody here knows of* is refused here (417) and counted. (Node decides
    what it knows: a value that has `100-continue` in it among other things, and any `Expect` in a request
    of the oldest version of the protocol, are sent on with the header as it came.)
- **One browser build** was used for the browser tests.
- **No measurement of speed** beyond the tests passing.

## The browser's side

Built as a part by itself (`packages/agent/src/remote/isolated.ts`, `isolated-inside.mjs` and
`isolated-confined.mjs`) and **used only by the part that carries a check out in it** (see "The three
parts together"), which a remote run calls for the signed sets it is given.

A browser is not asked to stay behind the checkpoint: it is put where there is nothing else. The engine starts
it in a **network namespace of its own**, which the operating system makes with one interface, the loopback.
What runs first inside that namespace is the engine's own small program, which:

1. raises the loopback (with `ip`, or by asking the kernel through `python3` where there is no `ip`);
2. reads the kernel's list of interfaces and stops unless it is the loopback alone;
3. opens the one door: a listener on that loopback which hands every connection to the checkpoint's socket
   on the file system outside;
4. goes through the door once itself, so that a loopback that was not really raised, or a socket nobody
   listens on, is found out before any browser exists;
5. writes down the namespace's name and its interfaces for the engine;
6. only then starts the browser, not as it is but in a view of the machine of its own (below). It ends the
   browser when it is told to end, and when the engine that started it is gone. (If this program itself is killed outright, the browser lives on in the
   namespace, with no door, until the engine ends it.)

The namespace is made **as a user namespace's own administrator**, and in no other way (owner's decision,
28 November 2026). There was a second way, as the machine's own administrator; it is gone: measured, a
process started that way in a plain network namespace can step back into the machine's own network, and one
in a user namespace cannot (on the kernel this was measured on, as the administrator and as an ordinary
user). Where the machine does not allow a user namespace, no browser is started.

The browser is told that its proxy is the door, that it resolves no name itself, and which one key to accept.

**If any of this cannot be done, no browser is started, or the one that was is ended** (owner's rule, 23
November 2026: isolation is mandatory, and a check refuses to run without it). The engine does not take it on
trust, in two steps:

- it reads what was written down, and refuses unless the namespace is another than its own and has the
  loopback and nothing else;
- it then asks the browser for its processes and asks the kernel, from outside, about each one, and about
  every other process that descends from the program inside the namespace (below, "The engine looks").
  What is written down alone would be the word of whatever was started; this is the browser itself, looked
  at.

Every way out of starting a browser is a refusal from a fixed list, with the browser ended and what the
launcher wrote removed, whatever went wrong and whatever it was handed. Each wait has an end: five seconds for
each of the two tools that can raise the loopback, three for each of the two times the door is tried, thirty
for the browser to start, thirty more for it to say what its processes are, and five for it to end when
asked. The one thing with no end set here is the
engine itself being killed: then the browser ends because its line to the engine is cut, and the directory
the launcher wrote stays.

What the tests show, on a machine that lets a namespace be made: a page that tries WebRTC (three ways),
WebTransport, and direct connections by address sends nothing that arrives outside, at the machine's loopback
or at its other addresses; the same page in an ordinary browser sends packets and opens connections there, so
the looking works. And that nothing is
started, or is left running, when the tool for namespaces is missing or says no; when what answers to its
name makes no namespace; when it makes none and writes down exactly what the engine hopes to read; when what
is written down is nothing or nonsense; when the loopback cannot be raised or the tool for it does not come
back; and when the socket is not there, is not a socket, or has nobody behind it.

### The browser's files and processes (owner's requirement, 28 November 2026)

The network is not all. A browser that had been taken over by a page, in a namespace with no way out, could
still read the engine's files, signal its processes, or open the checkpoint's socket itself. So inside the
network namespace the browser is started through one more small program of the engine's
(`isolated-confined.mjs`), which is the first process of a **process namespace and a mount namespace of its
own** and makes, before any browser exists:

- **Files: a new, empty root.** Into it go, for reading only, the system's programs and libraries (`/usr`
  and the names that lead there), the fonts' settings, the library cache, and the browser's own
  installation; five ordinary devices; a list of processes; and one empty place to write, in memory, that
  is gone with the browser. Nothing else. The project, the engine's files, home directories, the evidence,
  the checkpoint's socket and whatever holds a credential are not left out one by one: they were never put
  in. The old root is then let go of for good.
- **Processes: a list of its own**, in which that program is number one. Nothing outside it can be seen,
  named or signalled from inside. When number one ends, the kernel ends everything else in the list, so
  ending a browser ends all of it.
- **Rights: none.** The browser is started as an ordinary user with no capability in there. That is also
  what lets **the browser's own sandbox be on**: it is never told to go without it, and a browser that is
  told so is not started. With it on, the processes that handle a page's content are held a second time, by
  the browser itself: no files at all, no network at all, and a filter on what they may ask of the kernel.
- **What it is told: four fixed lines** of environment. Nothing of the engine's own is passed on.

The program then looks, itself: the engine's files are not there, nothing can be written outside the one
place, and the only processes to be seen are its own. If any step cannot be done or shown, it ends with a
number that means so, the answer is the refusal `not-confined`, and no browser is started.

**The engine looks, from outside**, before it hands a browser over. The browser gives its processes by the
numbers they have in its own list; the kernel says which numbers each process has in every list it is in, so
each is found among what descends from the program inside the namespace. A number that is not found there,
or found twice, is a refusal. Then, for every process found there, named by the browser or not:

- its network has the loopback and nothing else and is not the engine's (the browser's sandbox gives some
  of its processes a network of their own with nothing in it, which is no way out either);
- its list of processes and its view of the files are not the engine's;
- the engine's own program is not among the files it has (or it has no files at all).

And the browser's first process is in the very network namespace that is held, and was not told to go
without its sandbox. A process that ends while it is looked at makes that look worthless; three looks are
taken before the answer is a refusal.

What the tests show (as an ordinary user and as the administrator): asked through the browser itself, a
file of the project, its directory, home directories and the tests' own temporary directory are not there,
its root holds only what was put in, and its list of processes holds only its own; from outside, it is in
none of the engine's namespaces, has no capability, was told nothing of the engine's, and the processes that
draw a page are under the kernel filter in a list of their own. And that no browser is started, or the one
that was is ended, when the machine does not let such lists be made; when something says it made them and
made nothing; when the browser is told to go without its sandbox (in either spelling); and when it has a
list of processes of its own but the engine's files are still there for it.

### Limits to know about

- **Underneath, the browser is still the same user of the machine as the engine.** A user namespace made
  without the administrator can only stand for the user who made it. What keeps the browser from the
  engine's files and processes is that it can neither see nor name them, not that the kernel would refuse
  it if it could. So the list of what is put into its view is the boundary, and it is short on purpose.
- **What is in its view** is the system's programs and libraries, read-only, and the browser's
  installation where it is on the machine: the directories that lead to it are there by name, with nothing
  else in them (under a home directory, that is the user's name and no more). An engine installed under
  `/usr`, or a browser installed among the engine's files, makes every launch a refusal (the engine's own
  program would be there for the browser), and does not make an unconfined browser.
- **Not confined: how much processor time and memory the browser uses.** That is the worker's business
  when hosted. The places the browser can write are kept in memory and have no size set, so writing to them
  uses the machine's memory like anything else the browser does.
- **How the browser's own sandboxed processes are ended.** The browser's sandbox gives the processes that
  handle a page a network of their own, so they are not in the network namespace the engine holds and are
  not found by its sweep of that namespace. They are ended because the first process of their list of
  processes is ended, and the kernel then ends everything in that list; that first process is in the
  namespace held, so the sweep ends it even when it is stopped dead. Shown by the review of this part (with
  that process and the browser both stopped dead, nothing was left); no test in the repository counts those
  processes on their own.
- **Against a fault in the kernel itself this is no protection**; the machine the worker runs on is (when
  hosted, a virtual machine of its own).
- **The machine must let an ordinary user make these namespaces, the nested ones included**, and mount a
  list of processes in one. Where it does not (containers that cover parts of `/proc` are one case), the
  answer is a refusal. Not yet tried where the worker is to be hosted.
- **`unshare` must know `--map-user`** (util-linux 2.38 or later), and `mount`, `umount`, `pivot_root`
  and `cp` must be there. Without them: a refusal.
- **The machine must allow user namespaces.** Where it does not (some shared build machines, as they
  come), the answer is a refusal, the administrator's rights notwithstanding, and the tests there show only
  the refusals.
- **One of two ordinary tools** must be present to raise the loopback.
- **The processes looked at** are the ones the browser names and everything else that descends from the
  program inside the namespace and is in a list of processes of its own, its helpers and crash reporters
  included. A tool for namespaces that set out to deceive could still start part of a browser elsewhere,
  outside that descent; the tools on the engine's own path are trusted not to.
- **The socket's path is at most 107 bytes.** A longer one would be cut short without a word and lead to
  whatever is at the shortened path, so it is refused.
- **The looking is done once, when the browser has started.** It is not done again later. The kernel's
  names for namespaces are used again after one is gone, so a name says nothing across launches; what is
  compared is taken within one launch.
- **A machine whose kernel puts other interfaces into every new namespace** (some do, for tunnels) would
  get a refusal at every launch. Not met here; a reviewer showed the refusal with an added interface, and no
  test in the repository does.
- **Put right since the third review of this part** (each with a test):
  - *Ending a browser takes a set time.* It is asked to end and given five seconds; then every process
    still in its namespace is ended outright, whatever state it is in. A browser all of whose processes
    are stopped dead, its crash reporters included, no longer holds a launch or a close for ever, and
    nothing of it is left.
  - *The engine holds the namespace itself, not its name, until that is done.* The kernel gives the name
    of a namespace that is gone to the next one made, within a fraction of a second (measured: 80 to 350
    milliseconds). Ending "everything in the namespace called so" a moment too late would end something
    unrelated. So before it ends anything, from when it reads what was written down, the engine keeps the
    namespace open, which keeps its name from being given away; what is ended is what is in the namespace held; and the hold is let go of
    only afterwards. A browser is ended once: asking again does nothing. (Found by the review of the first
    version of this fix, which ended by name and could be asked twice.)
  - *What is handed over is read once*, where an error in the reading is a refusal like any other.
  - *The limit on a socket path's length* is held by a test at the last byte that fits and the first that
    does not; so is the browser being gone once the engine is killed.
- **Known and left as it is:** an engine that is gone before the program inside the namespace has begun is
  not noticed by that program. The browser is started and ends by itself within a second, because its line
  to the engine is cut.
- **Not held by a test in the repository**, though each was shown by a reviewer: the time given to a browser
  to say what its processes are (the time given it to start is held); that a shorter time asked for in a
  test cannot be a longer one; one process of a browser being outside the namespace while the rest are in.
- **End a browser through the launcher's own ending**, not through the browser library's. Ended the other
  way, its processes are gone and the launcher's ending then finds nothing to do, which is harmless; but
  what the launcher wrote, and its hold on the namespace, stay until its ending is asked for.
- **Linux only**, one browser build, and a start that takes a few tenths of a second longer than without.

## The three parts together (part c1)

`packages/agent/src/remote/protected-check.ts` carries out one approved check with the checkpoint, the
browser above and the check runner. It is **called in one place**: for each approved check of a remote run
that was given signed sets (`approved-run.ts`, since 1 December 2026). What the checks come to is reported
beside the run's verdict, untrusted, and a remote run reports `verdictsTrusted: false` exactly as before.

1. The binding is looked at first, as before. One that is refused starts nothing.
2. The checkpoint is opened for the target's origin alone, on a socket in a directory made for this check.
3. The browser is started behind it. **If it cannot be had, the check is unverified (`browser-not-had`) and
   nothing is asked of the application, the setup included.** There is no other browser to fall back on.
4. The check runner carries the check out as it always has: it sees every request the browser tells it of,
   keeps the page from other hosts, counts writes. What is added: a request to the target which it lets go
   bears the checkpoint's mark and **a ticket of the runner's own making, a new one for every request it lets
   go**. The page never sees either, and the application is shown neither.
5. **A ticket is good for one request.** The checkpoint forwards a ticket once. If the same ticket comes
   again, the checkpoint asks the runner whether this is a request it has seen follow from the first: the
   browser sent on by an answer, to that method and that address. The runner says yes once for each such
   request the browser has told it of, and waits up to a second for the browser to tell it. Anything else on
   a used ticket is refused before the application sees it (`refused-reused`). It is counted as refused from
   the moment it comes, and stays so unless the engine says yes: a browser that gives the request up while
   the engine is being asked does not make it uncounted.
6. When the check is over **and the browser is ended**, what the checkpoint counted is held against what the
   runner saw. The check is **unverified, whatever it had come to**, if:
   - the checkpoint refused anything that was for the target (something without the mark, something on a
     used ticket, an upgrade, something malformed), or anything that was for a place nobody knows:
     `request-not-accounted`;
   - more was forwarded than the runner saw leave, or nothing was forwarded where the runner saw something:
     `request-not-accounted`;
   - anything failed on the way to the application: `request-failed`.
   A check that already said nothing keeps its own reason.
7. The browser and the checkpoint are ended and the directory removed before this part returns, however the
   check ended. A check given up while its browser was still starting waits for that start to end, and ends
   what it started.

Why tickets, found by the independent review of the first version of this part: the browser sends a request
a second time by itself, with every header of the first and without a word to the engine, when an answer asks
for a password the page's script has given, and when an answer says the request timed out. With a mark alone
the second sending was forwarded. Counting did not catch it for certain: a page can make a request that is
seen and never sent, and then as many were seen as went through. A check was "verified" whose purchase was
made by a request the engine never saw. With tickets the second sending is refused where it arrives, and a
test holds that case as the review made it.

Why the sixth step is still needed, measured: a page can tell the browser to load another page ahead of time
(speculation rules). The browser does that from where no page event shows it, so the runner neither sees it
nor lets it go, and it bears no mark. Without the checkpoint such a request reaches the application unseen.
With it, it is refused there, and the check says nothing. A test holds this.

**The browser's own asking.** The browser, as it is shipped, also asks for things for itself and for no page:
its maker's services for signing in, for updating its parts, for the time and for messages (measured; some
tens of askings in a check). Each is refused at the checkpoint like anything else that is not the target, and
nothing leaves. They are counted apart (`refused-browser-own`), by a short list of names kept beside the
browser's launcher, and do not make a check say nothing. A request for any other place that is not the
target does: nobody can say whose it was. (Held by the checkpoint's own tests and the test of the rule, by
hand: the browser used here does not load ahead of time from another host, so no test shows it end to end.)
A target under one of the listed names is refused when the checkpoint is opened. A test starts the browser as
it is shipped and holds that every name it asks for by itself is on the list; a browser that begins to ask for another makes that test fail and
checks say nothing, not wrongly something. (The first version told the browser where not to send these; that
did not hold for the browser as shipped, and the launcher is as it was.)

**Leaving a page (part c2a).** Outside this part the runner switches a page's script off before closing it,
and a page that had anything registered for being left makes its check say nothing, because what such a page
sends as it is left is shown to nobody. Behind tickets that reason is gone. What a page sends as it is left
is, as the browser library has it, not shown to the engine at all (measured by the review of this part: in
about fifty runs, never), so it bears no ticket and is refused at the checkpoint, which ends the check when
the counts are read. Were it shown to the engine, it would be counted like any other request, and a write
nobody approved ends the check. A third thing happens too: the browser does not send it at all before it is
ended, and then nothing happened and the check goes on; so the same page may be verified in one run and say
nothing in the next, and in neither has the application heard anything. So here a page is left as a person leaves it, with its script on, and is judged by what it
sends and not by its having something registered. A page whose framework only notes that it is going (as
the synthetic shop's does) can be verified. Tests hold: such a page is verified; a page that writes as it is
left, by a beacon, by a request that outlives it, or by an ordinary request, is never verified or failed.
The rule outside this part is unchanged.

**A write nobody approved (part c2b).** Behind tickets, a write (anything but GET or HEAD, and not one the
binding lists as background) that is sent while no act is under way is held by the runner before it is sent,
and is not sent: the application does not hear of it, and the check says nothing (`uncounted-write`). Outside
this part such a write is let go and then ends the check, as before. (This is about what the runner is shown
to hold. Where an act's own write is answered by sending the browser on with its method kept, the request
that follows is not shown to the runner to hold; it is let through once as a request that follows, and the
check says nothing, as before this part.)

**A read the page gives up itself (part c2b).** A request that is cancelled ended a check, unless the engine
had caused it (a page it closed, an act it carried out). Measured on the synthetic shop: its framework begins
to load, ahead of time, the pages its links lead to, by requests of its own script, and gives those up again
itself; in the browser as it is shipped every page of the shop does so, with or without the checkpoint, and
so no check of the shop could come to anything. So a read (GET or HEAD) that the page asked for by its own
script and that was cancelled, with no act under way and the page not being closed, no longer ends a check by
itself, and the record says how many there were (`readsGivenUp`). What the engine cannot tell is a read given
up on purpose from one the page stopped waiting for (a page that shows a placeholder until its own numbers
come, and gives up after a while). Therefore:

- a check that is **verified** stays verified, as far as this rule goes (behind the checkpoint see the end
  of this part): the expected value was shown, steadily, on pages opened anew;
- a check whose final readings all showed another value, in which any page gave a read up, is **not
  failed**: it says nothing (`read-given-up`), and the record keeps that the other value was seen. Something
  not observed is never a failure. (Found by the independent review of this part, with a page that stops
  waiting for a slow answer: the first version called an application with the right balance failed.)

For an application whose every page gives reads up, as the synthetic shop's does, this means a wrong value is
reported as seen and not as a failure. Letting such a check fail needs the approver to say which reads a
page may give up, which is a field of the binding (format version 2) and the owner's decision.

A write that is given up, a page or a part of a page (script, style, picture, a stream, a frame's page) that
is given up, and a request that fails in any other way, stop the check as before. (An earlier version of this
note said that behind the checkpoint a read given up after it was sent on and before its answer had begun was
counted there as failed on the way. That is no longer so: the checkpoint does not count as failed a request
whose browser went away before any answer, as "A request the browser gives up before any answer" above sets
out, so such a read is passed over as any other given-up read is.)

**A request still under way when the engine closes its page (part c2b, approved by the owner on 11 December
2026).** The browser library tells nothing more of a request that is still under way when its page is closed:
neither that it finished nor that it failed (measured: a read of the page's own, held open by the application,
was never told of again in thirty runs of thirty). The engine kept such a request in flight to the end of the
check, the next wait for rest waited for it in vain for the whole of `CHECK_LIMITS.restMs`, and the check ended
`page-not-at-rest`. The synthetic shop loads ahead after a write about three tenths of a second after it (from
269 to 313 ms in forty runs), which is the engine's quiet time; so on a slow machine a page was now and then
closed with those reads under way, and the check said nothing for it. Now, once the engine has closed a page,
it takes every request of that page still in flight out of its count and accounts for it there and then:

- a read the page asked for by its own script (GET or HEAD, as the rule above tells one) counts as a read given
  up, in the same field and with the same consequence: the check can be verified with it, never failed;
- anything else still under way makes the check say nothing (`request-open-at-close`): a write, whether or not
  the binding lists it as background, a page or a part of one, a request to another host. What became of it is
  not known, and a write is never passed over.

What reached the application is counted at the checkpoint as before, and the counts are held against what the
engine saw as before: this changes neither, nor the engine's quiet time or any other time. Outside this part,
a request still under way when the engine closes its page leaves the check `page-not-at-rest`, as it did, and
now without the wait; so does a page looked at for an inventory, which is then not taken and counts no read
given up. And where a check is carried out after a journey, a request still under way when any page of the
journey's is closed, at any step or at the closing checks, a read included (`Watch.leftUnderWay`), leaves the
browser not known to be at rest, as it did when such a request stayed in flight: the check after the journey is
`journey-state-unknown` (docs/design/READ-AFTER-JOURNEY.md, c, item 2), and no inventory is taken after the
journey (`journey-not-completed`). The journey's own record is as above. The check after the journey is refused in
every case it was refused before; only the reason can differ, since a journey that stopped part way for such a
request gave `journey-not-completed`.

**Which request is the pressed element's own: not built here.** An act that is to cause a write is told, as
before, by method and address, by there being exactly one write while the act is under way, and by the
runner's rules about which document sent it. Two versions of a further rule were built and withdrawn: reading
the form the pressed element belongs to, and counting a write as "form-bound" when it carried that form's
fields. Two independent reviews showed that it could not be made to mean what it said at this layer. What a
form will send is the page's to change up to the moment it is sent; reading it as the browser would is a
large surface with many small differences; a page's own script can send the same fields itself while the act
is under way, and nothing tells that from the press; and one widely used library sends, beside the form's
fields, a field of its own that says what the server is to do with them. A count that can be wrong is worse
than none, so none is given. The structural answer is in the binding, not in the page: **the approver signs
what the act's request must carry** (which fields, with which values, typed or fixed), and the runner holds
the request against that. That needs a field of the binding and of the text the approver sees, which is
format version 2 (docs/design/BINDING-FORMAT-V2.md), and it is a gate before any trusted verdict: until then
an act's write is identified no better than by method, address and count.

**What is given back** is the runner's record and eight numbers from the checkpoint. Fixed words and numbers
only: no address, path, header or body of any request is kept, written or printed by this part, and the
checkpoint's notes, which hold paths, are not read. A test looks for a made-up secret in the path and finds
none in the record, and holds that nothing is said aloud.

### Limits to know about

- **The setup call is the engine's own**, made from outside any browser as before, and does not go through
  the checkpoint.
- **Carried out against applications made in the tests, on this machine, over plain http and over https.**
  Over https the three parts together carry a check out and verify it, fail one that should fail, let nothing
  reach another origin, and ask nothing of an application whose certificate the checkpoint cannot verify
  (from another authority than the one it was given, or from none this machine trusts). The application's
  certificate is verified against this machine's authorities, or against those given in their place
  (`applicationAuthorities`, for an owner's own authority and for tests); the verification cannot be switched
  off. What is given there must read as certificates, or no check is started: an empty text would otherwise
  have meant "the machine's own" without a word. A certificate for another name is no certificate for this
  one. "Asked nothing" is of the application as an application: it does see a connection and the start of a
  handshake, which is not completed. "This machine's authorities" are the ones Node holds and any the machine
  adds to them, which on a machine behind an inspecting proxy includes that proxy's. No protected check is
  started on a machine told to verify no certificate at all (`NODE_TLS_REJECT_UNAUTHORIZED=0`): the checkpoint
  does not heed that, but the engine's own setup call would, and would then send what it sends to whoever
  answered. Not shown: an application on another machine; a real authority's certificate; a setup call over
  https to an application with an authority of its owner's (the setup call is the engine's own and does not
  take that option yet); a replayed request inside the secure connection through all three parts (shown at
  the checkpoint by itself). An application that asks the browser for a certificate of its own cannot be
  verified.
- **A page that uses a socket (WebSocket) to its own host** was let through by the runner; behind the
  checkpoint it is refused there, and the check is unverified. So is a page that offers a file to save.
- **An application that asks for a password in the browser's own way (HTTP authentication) cannot be
  verified**: the browser's second sending is refused. Signing in through a page's own form is not affected.
- **The list of the browser's own names is by name only.** A request nobody saw, for one of those names, is
  taken for the browser's own. It is refused all the same and reaches nothing.
- **Not tried by the review**: what the browser may send of itself for an answer's early hints, for a newer
  protocol an answer advertises, for reports an answer asks for, and anything over https.
- **A page that loads something ahead of time, or anything else the browser sends unseen, makes its check
  unverified.** That is the rule working, and it means such applications cannot be verified yet.
- **What the act's request must carry is not held against anything yet**: see "Which request is the pressed
  element's own" above. A gate before any trusted verdict.
- **What a page writes to the browser's own storage as it is left** is seen by nothing here. Each check has
  a browser of its own, ended with the check, so nothing of it outlives the check.
- **A start of about a second** is added to every check, for the browser.

### A request the browser gives up before any answer (found in CI, 29 November 2026)

The checkpoint counted its own ending of a request, after the browser had gone away before any answer began,
as the application failing. A page that gives up a read of its own at the wrong moment therefore made a check
unverified with the reason "request-failed", now and then: this failed a test in CI once. It erred to the safe
side, and it was wrong: this note already said that a browser gone first is not the application's failure, and
the code did so only once an answer had begun. Now it does so from the start. A request that had been sent on
stays counted as forwarded (one given up before the connection to the application stood is counted as nothing,
and nothing reached the application); the engine, which sees the page give it up, judges it by its own rules
(a read given up never lets a check end failed; a write given up stops the check). An application that says
nothing to a browser that stays is counted as before, and so is a request cut off by the checkpoint itself
(its connection's time was up; what came on the connection could not be read as a request; or what came
next on it was refused and the connection turned away): the browser gave nothing up. A browser that breaks its
connection off, or ends it in the middle of what it was sending, has gone away, although the reader of requests
reports that as an error of its own: three of its words for an error are taken to mean this (the connection
reset, the pipe broken, the end in the middle of a message), and every other one is still the checkpoint's cut,
which errs towards unverified. Not covered: a request under way when the
checkpoint is closed is counted as it stood, and the counts are read after the browser has been ended.

What this means, plainly: a read that a page asks for and gives up before the application answers no longer
makes a check unverified by itself, even if the application would never have answered it or would have
answered with an error. The check can be verified with it, never failed. That was already so for a read given
up after its answer had begun.

## Stages

| Part | What | State |
|---|---|---|
| a | This checkpoint, by itself | built |
| b | A browser that cannot go round it, kept from the engine's files and processes; a check refuses to run otherwise | built |
| c1 | The check runner uses a and b, and a check with anything unaccounted says nothing | built; used by a remote run for the signed sets it is given, untrusted |
| c2a | Leave-time by what is observed | built; used as c1 is |
| c2b | A write nobody approved is not sent; a read the page gives up itself stops no check | built; used as c1 is |
| later | What the act's request must carry, signed by the approver (format version 2) | not started; a gate |

Each part is merged only after independent security review, passing tests and the owner's approval. The
existing restrictions of the runner stay as they are until c is built and reviewed.
