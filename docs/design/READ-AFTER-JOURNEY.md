# Design: a read after an approved journey (Option F)

Status: **design, revised after two independent reviews. Stage 1 (j) is built with this document, stage 2 (the
runner) after it, and stage 3 (drafting, with the owner's decision D1 of 5 December 2026) after that; stage 4, in the
dashboard, is merged there (dashboard #63).** Trusted verdicts stay disabled: every result says
`verdictsTrusted: false`, and nothing here changes that. Each stage below is its own pull request, reviewed
independently. The points that are the owner's are in the last section but one; the stages that do not depend on
them can go ahead.

## The owner's decision (4 December 2026, evening)

"Option F approved. Allow model-drafted reads to be associated with an existing approved journey. The owner must
approve the exact association between the journey and the new check. Execute the approved journey and the approved
check in the same isolated browser session. Preserve all existing action, network and evidence restrictions. The new
check depends on the journey establishing the required application state, not another check returning its expected
value. Do not reintroduce reciprocal preconditions. If the journey cannot establish the required state, report the
check as Unverified with the reason. Do not execute additional actions proposed by the model without approval. Ensure
repeated execution uses fresh synthetic state where necessary and cannot accidentally duplicate payment or other
writes. Option F is our first model-driven execution milestone. Option J, where the AI independently proposes complete
journeys, remains our subsequent goal."

Words used here. A **journey** is an approved binding of format 2 whose steps write (an `act` that expects one write).
A **read** is a binding of format 2 that names a journey in the new field `after`: it opens pages and reads, in the
browser context the journey ran in, after the journey's record is made. A read is a check like any other: it has its
own quote, observation, expected value, approval, record and outcome. Line references are to `packages/agent/src`.

## a. The approved association: one optional field of format 2

```
BindingV2, every field as now, and one more, present only on a read:
  after
    bindingId        the journey's id, a binding of the same set
    bindingSha256    bindingV2Sha256 of that binding, exactly
    affirmed         "journey-establishes-state": the approver's word, as `affirmed` is
```

A proposal carries `after` with `bindingId` and `bindingSha256` only; `affirmed` is put in by the approver (h).

- **Hash.** `encodedV2` appends `["after", bindingId, bindingSha256, affirmed]` as a last member, only when the field
  is present. A binding without it encodes, hashes and renders exactly as today, and its set hashes as today: every
  existing vector (`approval-t1-s1.json`, `interpretation-v1.txt`, the issuer and precondition vectors) stays byte for
  byte, and a test holds that. A binding with it encodes to one member more, so the two cannot encode alike.
- **Shape.** `after` is optional and strict. Today's engine and today's approval kit refuse a binding that has it (a
  key that is not known): it fails closed, and is never taken for a check to be carried out by itself.
- **Stage 1 fails closed at run time too.** Once stage 1 is merged, the engine reads `after` and a set holding a read
  can be authorised, but nothing carries a read with its journey until stage 2. So from stage 1, `carryOutCheck`
  refuses any binding with `after` among the refusals it makes first (`remote/check.ts:679-685`): the read is
  recorded unverified, `binding-refused`, with the problem "it is carried out only after its journey, in its
  browser". That return comes before the browser is asked for, and the protected check opens nothing until it is
  (`remote/protected-check.ts`, the comment before `carryOutCheck`): no fixture call, no context
  (`browser.newContext`, `remote/check.ts:745`), no request. Without it the run loop (`remote/approved-run.ts:201-211`)
  would carry the read by itself, in a new browser. Stage 2 keeps this refusal for any read that reaches
  `carryOutCheck` without its journey's context, so in no stage is a read carried out by itself or in a new browser.
- **Text.** The interpretation gains one section, rendered only when `after` is present, after STEPS:

  > AFTER A JOURNEY. This check has no setup of its own and does nothing in the application. It is carried out only
  > after the journey of the approved check `<id>` (binding `<sha256>`, in full), in the browser that journey ran in,
  > in the same run. It is never carried out by itself or in a new browser. It is Unverified, with the reason, and
  > never failed, if the journey does not do every one of its steps; if the browser the journey leaves is not known to
  > be at rest, or the journey's own final reading did not settle; if what the journey or this check sent is not all
  > accounted for; if a value the journey typed or was given is one this check expects to read; or for any reason a
  > check of its own would be. If the run's time does not reach it, it is not carried out. This check is
  > carried out whether or not the journey's own value is the one it expects. That can change only whether the
  > journey reads its own value once more before this check starts, or leave this check Unverified.
  > (journey-establishes-state) You affirm that once that journey has done every one of its steps, with every
  > condition it sees met, the application is in the state this requirement is about. The engine observes the
  > journey's steps and conditions; it does not observe that they are what this requirement needs. If they are not,
  > a correct page can be reported as failed, or a wrong one as verified.

  The SETUP section of a read (rendered after AFTER A JOURNEY) says "None of its own: the browser the journey named
  above ran in, as the journey left it"
  in place of "A new browser with nothing stored". The test that changes each hashed field and requires the text to
  change covers the three new ones.
- **The affirmation and the question about a marked condition, in a read's words.** A read's own steps only open
  pages and read; what makes its requirement's condition true is the journey's steps with its own. So for a binding
  with `after` (and only for one), WHAT YOU AFFIRMED says "only under a condition that neither the steps of the
  journey named above nor this check's own make true", and the question `condition-established` says "The steps of
  the journey named above, with this check's own (shown), make the marked condition true." `wordsAsked` hands out
  the same words. Every other binding's text is as it was.
- **`TEMPLATE_VERSION` stays 1.** The rule exists so that an approval stands only for the text its approver was shown,
  and so that "made under an older wording" can be told from "rendered wrongly". No text that any engine could render
  before changes, and no binding with `after` can have been rendered under an earlier wording, since earlier engines
  and kits refuse its shape. A new number would end every stored approval, the journeys a read must name among them,
  for no text that changed. The comment at `TEMPLATE_VERSION` ("no version 2 approval has ever been stored... From the
  first one stored, any change of a word is a new number") is out of date and is rewritten: a change to the text
  rendered for any binding an earlier engine took is a new number; a section rendered only for a field earlier
  engines refuse is not. The words rendered only for a binding with `after` may still change without a new number
  until a control plane carries a kit that knows `after` (the dashboard, stage 4), since no approval of such a
  binding can be made before then; from then on, a change of them is a new number too. The vector test is what this
  rests on, and a reviewer should hold it.
- **Why not format version 3.** A statement names one format for its whole set, and a run takes one statement per
  snapshot (`authoriseBindingSets` refuses "more than one statement for its snapshot"). The journey and its read are
  for one snapshot, so a version 3 read would force its journey to version 3: a new approval of every journey, a new
  hash domain, and the dashboard's `binding_drafts` check `formatVersion = 2` changed. An optional field that earlier
  readers refuse gives the same safety without that.
- **Stored approvals.** `docs/MISSION.md` records no approval of a check or journey made by the owner on the
  dashboard: the dogfooding run's approvals were TEST-ONLY fixtures, and the dashboard's `docs/OWNER-LOCAL-RUN.md`
  says how the owner would approve the shop journeys. Whatever the owner's local database holds, nothing here
  changes an existing hash or text, so no approval ends because of it.
- **How the owner approves the exact association.** The read's text names the journey by id and full hash. The
  dashboard shows, beside it, the journey's approved text from the stored approval of exactly that hash, and asks the
  association's affirmation by itself, recorded with the approval as the two affirmations are. The database refuses
  the read's approval unless the journey's approval of that hash stands for the same project and criteria revision,
  and the read's approval stops standing when the journey's is withdrawn. A journey approved again (any change: a
  mark, an answer, a step) has another hash, and every read naming the old one must be approved again.

## b. What a read may hold

Rules of the read alone (`bindingV2Problems`, when `after` is present; refused, never repaired):

- **No setup**: `setup` is `fresh-browser` (the field is required by the shape; the text says what it means here).
- **Steps `open` and `see` only.** No `fill`, no `act`. A draft that types or presses is a journey of its own and waits
  for a person (Option J).
- **`background` empty**, so that no write is let go during a read. `tolerated` may name `GET` and `HEAD` answers only.
- Its own quote, observation, expected value (from its quote), settling, readings, drawing time, governing marks,
  confirmations and affirmations, as any binding.

Rules of the pair (`pairProblems`, asked as set rules, e). The journey has a fixture setup, at least one write after
its first `see`, and the read's locale and time zone (the context is the journey's). "The journey's write" below is
the first write that comes after its first `see`: the one `checkProblems` calls the journey's first (`later[0]`,
`remote/check-rules.ts:170`); the sign-in and the cart before the first `see` are preparation.

1. **The read's value was seen by the journey before its write, with another value.** `checkProblems`' rule (the
   observation's reading "is not seen, with another value than the final one, before the first write of the
   journey", `remote/check-rules.ts:169-173`), with the read's observation and expected value: among the journey's
   `see` steps before its write, those of the same `readingKey` (path, locator, value kind and unit) as the read's
   observation; there must be one, and the **last** of them must expect another value than the read's expected
   value, as written in its unit. Without it a read could verify a value that was on the page before the journey.
2. **The journey does not see the read's place after its write.** No journey `see` after that write has the
   `placeKey` (path and locator, whatever is read there) of the read's observation.
3. **The journey does not see the read's value.** No journey `see`, anywhere in its steps, expects a value that is the
   read's expected value by `sameValue` (`remote/check-rules.ts:236`, each value with its unit: 129.00 units and
   12900 hundredths are the same amount).
4. **Nothing the journey types holds a value the read expects to read** (its expected value or a `see` value of its
   own). For the journey's literals, `checkProblems`' rule as it stands: the stricter "written" reading of
   `holdsValue` (digits inside a word count), of each literal and of the journey's literals joined together, refused
   as "a step types a value that the check expects to read". For the journey's fixture values, a test before the read
   at run time (c, item 5).
5. **The read does not see the journey's observation or value.** No `see` of the read's own has the `placeKey` of the
   journey's observation, and none expects a value that is the journey's expected value by `sameValue`.
6. **The read does not read the journey's observation.** The read's observation does not have the `placeKey` of the
   journey's observation, whatever its kind or unit. With the journey's value it would be the journey's comparison
   made again and counted twice; with another value it could never be verified alongside the journey. Either way it
   is "another check returning its expected value" in the owner's words, not a check of its own.

Rules 2, 3, 5 and 6 together keep the pair free of reciprocity: the read's value is never one of the journey's
conditions (2, 3), and the journey's observed value is never one of the read's, nor its place the read's (5, 6). Without rule 5, a line such as "A
first paid order of the Wool Throw Blanket alone earns a welcome bonus of 100 points and 129 purchase points." would
let a read see `welcome-points-credited` 100 (its own line's value) before reading `purchase-points-credited` 129,
after a journey that observes `welcome-points-credited`: on a shop with a wrong bonus and 130 points, the read would be
Unverified instead of failed, its outcome resting on the journey's comparison. With rules 2, 3 and 5, and the gate of
c (which asks nothing of the journey's expected value), the read rests on the journey's steps and conditions, never
on its comparison.

A place is its path and locator as written (`placeKey`), here as in `checkProblems`. The same element written another
way (a path with a trailing "/", a role and name in place of a test id) is not seen as the same place, so rules 2, 5
and 6 can be met by a pair that in fact sees or reads the same element; rule 3, which compares values, still holds
then. The worst that follows is a read that is Unverified when it need not be, or one that repeats the journey's
comparison (Limits).

**The before-sighting is kept.** "Preserve all existing ... evidence restrictions" keeps rule 1 as it is for any
check. Its consequence: the owner's journey pre-selects which elements a read can target. Only an element the journey
sees before its write, with another value, and does not see after it, can be read after that journey (i).

**Condition binding: the journey is the read's condition (D1 of 5 December 2026, decided).** `bindingProblems` refuses a binding with no
`see` (`remote/binding.ts`, "it has no condition"). For a read, the rule is met by the pair:
the journey has at least one `see`, and the read is carried out only once every one of them was observed to hold in
this run, in this context. A read may have a `see` of its own; drafting lets one stand only with a value its own
line states (`CONDITION_VALUES_THAT_STAND`), and PRECONDITION-SUPPORT.md governs it as any other. Against the
precondition rule: the read's starting condition is owner-approved (the journey, item by item, and the association)
and independently observed (the journey's conditions and witnessed write, in this run); it is never assumed. What
is affirmed and not observed is that those conditions are the ones the read's requirement needs (the owner section,
D1 of 5 December 2026).

**Decided by the owner, 5 December 2026 (D1):** "An approved journey can serve as a condition for a subsequent read, provided it independently establishes the required application state. The read must not depend on another check producing its expected value. Preserve the previous ruling against reciprocal preconditions." So a binding of format 2 with `after` is not asked for a `see`
of its own (`bindingProblems(binding, { afterJourney: true })`, asked so by `bindingV2Problems` and `checkProblems`
for a binding with `after` alone); every other binding is, unchanged. A read with no `see` of its own is held to
every other rule of b and e as any read is: its observation is seen by the journey before its write with another
value, and not after it; its value is neither one the journey sees nor one it types; and it is not the journey's own
place. Those rules are what keeps it from depending on another check producing its expected value: the journey's
comparison is never its condition. The ruling against reciprocal preconditions stands as e sets out, and a `see` of
a read's own still stands in drafting only with its own line's value. The text its approver is shown stays literally
true when it sees nothing of its own: WHAT YOU AFFIRMED says "...only under a condition that the steps of the journey
named above do not make true: this check's own steps only open pages", the condition question for a quote that names
one says "The steps of the journey named above make the marked condition true: this check's own steps (shown) only
open pages", and the AFTER A JOURNEY section adds "This check sees no value of its own before it reads: the
conditions it rests on are the journey's, each seen to hold in this run before this check starts." A read with a `see`
of its own is shown the words it was shown before, byte for byte. No engine before this took a binding with `after`
and no `see`, nor rendered those words, so `TEMPLATE_VERSION` stays 1 (a). Stages 1 and 2 were built and tested on the
no-`see` rule as it stood; the change came with stage 3, with vectors of its own
(`test/vectors/read-after-journey-t1-s1.json`) that the approval kit is held to.

## c. When the journey has established the state

The journey is carried out by the same code as without reads, and its record is made before any read starts: its
steps, readings, outcome and reason are those it would have without them. Two things differ, as with an inventory
today: its context is kept open after its record, with a round trip to the browser in place of the closing
(where `carriedOut` closes its pages), and the accounting in d can make it Unverified. A read is carried out only when all of
these hold, asked in this order:

1. **Every step done.** The record's `stepsDone` is the number of the journey's steps. A `see` that is not met stops
   the journey at that step, so every condition of the journey was observed to hold, in this run, in this context.
2. **The browser known to be at rest.** The closing checks (every page closed as the engine closes its own, and the
   list of pages asked for again until none is left, since a page's script may open a window while the others close:
   `closeEveryPage`, bounded by `CHECK_LIMITS.restMs` and ended by a pass that closes nothing; then `allAccounted`, a
   round trip to the browser, nothing in flight and no page open, `watch.wrong` unset, no leave script suppressed:
   the closing in `carriedOut`, after the final readings and the hold) run today on the way to a verified or failed
   record, and before the stops at `read-given-up` and `final-readings-disagree` that follow them. A final reading
   that finds no value throws before them (as do the other stops between the readings and the closing), and the
   catch only closes the pages, taking the reason first and asking for the list once more at most. So when a read
   follows, the runner runs the same closing checks after the record is made on every path on which every step was
   done and they did not already run (`restAgain`). They get a limit of their own: the journey's give-up timer is
   cleared before the hook, and `closeByEngine` and `settled` take no deadline. The limit is `CHECK_LIMITS.restMs`
   (10 seconds, the bound `allAccounted` already has), on a timer of their own, and the checks are given up one grace
   (`CHECK_LIMITS.graceMs`, 5 seconds) past it. The context is known to be at rest only if they all pass in that time;
   not if one fails, if they run out of time, if the journey was given up, or if its record says one of the reasons
   that the browser is not known to be at rest (`NOT_LEFT_AT_REST`: `time-ran-out`, `engine-error`,
   `page-not-at-rest`, `uncounted-write`, `request-failed`, `error-answer`, `page-error`, `redirect-to-other-host`,
   `leave-script-suppressed`, `request-open-at-close`), as its reason or as the problem of any of its final readings. (A record's reason is
   only the first that stopped it; a page found not at rest at a later reading is not hidden behind an element
   missing at an earlier one.) Nor is it at rest if the journey closed a page with a request of its still under
   way, at any step or at the closing checks, a read of its own included (`Watch.leftUnderWay`): the browser
   library tells nothing more of such a request, and what became of it is not known when the check begins
   (NETWORK-CHECKPOINT.md, part c2b). On the engine before that part, such a request stayed in flight, and the
   journey itself ended `page-not-at-rest`: the check after it was refused then too, as `journey-not-completed`
   where the journey stopped part way and `journey-state-unknown` where it did not. The same checks are refused;
   only that reason can differ.
3. **The journey's own final readings settled, whatever their value.** Of the journey's scheduled final readings
   (step 4 of `carryOutCheck`: the first `settling.readings` entries of its `finalReadings`, the last not before the
   approved settling time after its last write), the last two both found a value, and the same value; and the
   journey's record does not say `not-drawn-in-time` or `sampled-too-seldom`, as its reason or at any of its final
   readings. If either of
   the last two found none, it is not settled, even with two equal values before it: the element may have gone. The
   hold after the scheduled readings (at least three, `settling.readings`) is taken only on the way to a verdict
   (`carryOutCheck`, after the scheduled readings), and so only for some expected values; where it was taken, each of
   its readings must have found the last scheduled value too, or the readings did not settle. A hold that stops
   before it has read twice (its first reading finds no value, or the page stops it) records only its reason, not a
   reading; the runner tells the gate a hold was started (`holdStarted`), and a started hold without both its
   readings is not settled either. Asking it where it was taken can only keep the read from being carried out. Today's verdict rules (verified needs the last two or more
   readings equal to the expected value, failed needs every reading the same other value) would let [0, 100, 100]
   with 100 expected through and stop [0, 50, 50]; this rule treats them alike (`readingsSettled`).
4. **The counts at rest and accounted for**, as for the inventory today: what the checkpoint counted comes to rest
   within `JOURNEY_QUIET.mostMs` (10 seconds, `restingCounts`), and `notAccounted` finds nothing against it.
5. **No value the journey used is one the read expects.** The values the journey used (every string and number of
   its fixture's answer, and what it typed: `journeyValues`, `remote/check.ts`) are tested against the read's
   expected value and its own `see` values, by the rule `check.ts` applies to a typed fixture value at a `fill`
   (`holdsValue`, "made": a number standing by itself). A match: the read is `typed-value-is-expected`, whose
   description is widened to "a value the check typed, or one the journey it runs after typed or was answered, is
   one it expects to read". The values cannot all be held when the fixture's answer has more than 1,000 values or
   is nested more than 16 deep (`valuesOf`, `journeyValuesAll` false); the read is then `journey-state-unknown`. The
   inventory's 256-letter limit (`journeyValueTest`) does not apply: no page text is held against these values.

The journey's outcome and reason play no part beyond 1 to 3, and none of them asks what the journey expected: "not
another check returning its expected value". What the journey expected still shapes how it ends: its hold (one more
reading kept on its page for the settling time) is taken only on the way to a verdict, so only when its readings are
its expected value, or all one other value. The hold loads the journey's observation page once more and takes time,
so it changes when the read starts; and it can end the journey with a reason of item 2, with a page given up that
carries over, or with its value found moving (item 3). Each of these can only change when the read starts, or leave
it Unverified or not carried out. Where the application's state changes with time or with page views, a later start
can change what the read observes; that is what the application shows then, not a verdict borrowed from the
journey. The approver's text says this in its own words.

| What the journey came to | Each read after it |
| --- | --- |
| No record (the run's time was over, the run threw, the set was not the run's) | Not carried out (`not-carried-out`, as today) |
| `browser-not-had` | `browser-not-had`: nothing was asked of the application |
| Fewer steps done than it has, whatever the reason (`condition-not-met`, `write-not-as-expected`, `setup-failed`, a journey given up part way, and every other reason that stops a step) | `journey-not-completed` |
| Every step done, and 2 does not hold: given up; `time-ran-out`; `engine-error`; `page-not-at-rest`, `uncounted-write`, `request-failed`, `error-answer`, `page-error`, `redirect-to-other-host`, `leave-script-suppressed`, `request-open-at-close`; any reason with something still open, in flight or wrong; or the closing checks out of time | `journey-state-unknown` |
| Every step done, at rest, but 3 does not hold: either of the last two scheduled readings found no value, the two differ, or `not-drawn-in-time` or `sampled-too-seldom` | `journey-state-unknown` |
| Every step done, at rest, settled, but the counts did not rest or `notAccounted` finds something | `journey-state-unknown` |
| All of 1 to 4 hold, 5 does not | `typed-value-is-expected`, or `journey-state-unknown` where the values could not all be held |
| All of 1 to 5 hold, whatever the journey came to: verified, failed, or unverified for anything else (its element missing at an earlier reading, `final-readings-disagree`, `read-given-up`, `other-host-blocked`, and the rest) | Carried out, under the evidence rules carried over (d) |

(`version-1-not-carried-out` cannot occur: a journey is of format 2, by the set's rules. `request-not-accounted` on
the journey is found only once the browser is ended, after the reads: see "Accounting" in d.)

## d. Writes made once, fresh state, time

- **The journey is carried out once in a run.** `carryOutApprovedChecks` carries each binding once, in set order and,
  within a set, by id. When it reaches a journey, the one protected call carries the journey and then its read in
  that context, and returns one record for each. When it reaches a read, it passes over it: the read was or will be
  carried with its journey, whatever their ids' order. Nothing re-runs a journey for a read.
- **Nothing retries.** The runner never sends an `act` again; a `see` and each final reading open pages anew (`GET`);
  the fixture is called once; a check whose browser cannot be had is not tried in another; the checkpoint refuses a
  request sent again on a used ticket, so the browser cannot repeat a payment by itself. A run starts once (the start
  ledger). The dashboard's local worker asks its own backend routes again, never the engine's run.
- **Fresh state.** A read has no setup: its state is its journey's, and a journey a read names must have a fixture,
  whose body holds `{{key}}` (refused otherwise) and is sent with a key made from the run's id and the journey's hash.
  Each run, and each journey of a run, has its own synthetic customer; a new run is a new customer and a new
  simulated payment, never the last one repeated. A journey with no fixture would make state that other runs share,
  so no read may name one.
- **A read makes no write.** Its watch is made after the journey's, with its own (empty) `background` and `tolerated`;
  the browser library asks the route registered last first, so the journey's lists decide nothing during a read (as
  for an inventory page, `lookedAt`). A request to the target that is not `GET` or `HEAD` is held before it is sent,
  never reaches the application, and ends the read Unverified (`uncounted-write`); its pages are closed once the held
  write is over. Requests to other hosts are blocked; every request let go bears a ticket of its own. A read never
  closes the context: on its end, or when it is given up, its own pages are closed, as `lookedAt` does.
- **The journey's evidence rules carry over.** A read that would fail is Unverified with `other-host-blocked` if a
  request to another host was blocked during the journey, and with `read-given-up` if a page of the journey gave up
  a read of its own: the rules a single check is held to, over everything in its context.
- **Time, as for the inventory.** A read is given no more of the run's time than leaves, for every check carried after
  the journey and its read, that check's own limit and `PAST_A_CHECK_MS` (15 seconds), as the inventory is
  (`remote/approved-run.ts:195`). From that, what comes before and after the read is taken off: the closing checks
  of c, item 2 (`CHECK_LIMITS.restMs` and one grace), the wait for the counts to rest (`JOURNEY_QUIET.mostMs`), and
  the runner's graces for the read's ending, as `afterJourneyMs` takes them for an inventory. Within what is left, no
  more than its own limit (`defaultLimitMs`). A read with nothing left is not started: it has no record, and is
  unverified as not carried out. A check after the journey is given the time it would have been given without reads.
- **Accounting.** The read's window starts at the gate, at the counts the gate found at rest (item 4 of c), as
  `pagesRead(checkpoint, counts)` starts an inventory's (`remote/protected-check.ts:258`, `:347`), and runs to the
  browser's end; the read is held to it, as an inventory page is. The journey is held, as with an inventory today, to
  everything counted less what the read's window accounted for. A window that is not accounted for stays on the
  journey too, because a request in it cannot be told to be the read's and not a late one of the journey's: the
  journey can become Unverified for it, never verified or failed. The owner decided D4 on 5 December 2026 (the owner
  section): a request may be charged to the read alone where the engine can reliably establish that it is the read's
  and cannot invalidate the journey's evidence. That is not built in stage 3; until it is, this rule stands.
- **One read per journey in a set, refused otherwise (e, rule 5).** This is a refusal that fails closed, and it holds
  whatever the owner says in D3: D3 can only relax it later. (The owner decided D3 on 5 December 2026: no shared
  browser state between independent reads for now, so the refusal stays; grouping reads after a shared journey is a
  future optimisation, RPAI-49.) If it is relaxed so that reads share the journey's
  context, these would hold as well: reads carried out one after another, by id; each window from the counts found
  at rest before it to the moment, after its pages are closed, when the counts have rested again (the last to the
  browser's end); a read's outcome never stops the next, but its ending does if it leaves the context not known to
  be at rest (a page not closed, something in flight or held, counts that did not rest or that `notAccounted` finds
  something against), and so does **a read that was given up**: every later read after that journey is then
  `journey-state-unknown`; the carried-over evidence rules count the reads before too; and what one read leaves in
  the browser (a cookie a `GET` answer sets, what a page's script stores) is there for the next, which the read's
  text would have to say (D3).

## e. No chains, no reciprocal preconditions

Set rules, in a new hook of `BindingFormat` (`setProblems`) that `authoriseBindingSets` calls for each statement's set
once the set's hash matches its statement (`remote/binding.ts:545`, after `setSha256(mine)` is compared with
`bindingsSha256`), before the set is handed on. A set that breaks one is refused with the statement, before the run
is claimed:

1. `after.bindingId` names a binding of the same set, and `bindingV2Sha256` of it is `after.bindingSha256`.
2. That binding has no `after`: a journey is never a read, so no read is anyone's journey and nothing chains.
3. That binding has a fixture setup, at least one write after its first `see`, and the read's locale and time zone.
4. The pair passes rules 1 to 6 of b.
5. No two reads name one journey. This fails closed whatever D3 says; D3 can only relax it later. (D3, decided by the
   owner on 5 December 2026: keep the refusal.)

A journey may have one read; a read has one journey. **Refused, and not Unverified,** where the journey is not in the
set at that hash: the association is part of what was signed, and a control plane that signs a read without its
journey has signed a set the owner could not have approved. Reporting it as one check's Unverified would hide that,
and running the read without the journey is what Option F forbids. This refuses the whole run, not the one check,
which differs from the literal "report the check as Unverified"; the owner section says so. `heldSets` asks every
rule of this section again before the run starts, and the runner asks the pair rules again before it carries a read
out.

No reciprocal precondition can arise, by rules 2, 3, 5 and 6 of b together with the gate of c. The journey's binding
does not name its read, and nothing of the read is asked when the journey is carried out or judged: its steps,
readings, outcome and reason are the same with or without the read. The journey may neither see the read's place
after its write nor see the read's value anywhere (rules 2 and 3), so the read's value is never a condition of the
journey; the read may neither see the journey's observation nor expect the journey's value in a `see` (rule 5), nor
read the journey's observation (rule 6), so the journey's value is never a condition of the read; and the gate asks nothing of the journey's expected value (c,
item 3). The read rests on the journey's steps and conditions, never on its comparison. A `see` of a read's own
stands in drafting only with its own line's value; another line's figure waits for a person, and the dashboard's
refusals of the rejected shop and dogfooding checks (`borrowed.ts`) stay.

## f. With an inventory after the same journey

Refused: `run-remote` refuses `--inventory-after` in a run whose sets hold any read, before the run is claimed. An
inventory is drafting's input, and its hash says only "after the journey"; taken after a read, it would be after more
than that, and the time it reserves for later checks would have to count reads too. An inventory is taken in a run of
its own, which makes one more synthetic customer and one more simulated payment. This can be relaxed later for an
inventory after a journey no read names.

## g. Reasons, and what a result says

Two reasons join `UNVERIFIED_REASONS`, both unverified, neither able to become a verdict:

| Reason | When |
| --- | --- |
| `journey-not-completed` | The journey the check runs after did not do every one of its steps in this run |
| `journey-state-unknown` | The journey did every step, but the browser it left is not known to be at rest, its own final readings did not settle, what it sent is not all accounted for, or the values it used could not all be held to test against this check's: what the application or the browser holds is not known |

One reason is widened, not added: `typed-value-is-expected` also covers a value the journey a check runs after typed or
was answered by its fixture (c, item 5). Its description in `UNVERIFIED_REASONS` and the dashboard's words for it
change; its spelling does not. That keeps the reason list to two new names.

The result format and the block of approved checks (`APPROVED_CHECKS_VERSION` 3) do not change. A read is listed as
any check: snapshot, id, the hash of its exact binding (which covers `after`), outcome, reason, observed value,
expected value. The dashboard's database takes any reason of the agreed spelling; its results page shows words only
for reasons it lists (`REASON_WORDS`), so it gains two sentences. The link to the journey is read where it is held:
the backend holds each check's hash to the stored approval of the dispatch (`binding_checks`), and that approval
holds the association, as the requirement's text is shown today (dashboard #37). The result does not repeat it.

Kept apart, as the owner asked on 4 December: **proposed**, the model's draft, with the association the engine took
from its own inventory record; **approved**, the owner's approval of the read and of the association; **executed**,
the journey's record and the read's, made after it in its context, or the reason the read was not carried out;
**observed**, the number the read's approved element showed, for a read verified or failed. A read's outcome never
changes its journey's; the one way a read touches the journey is the accounting in d, toward Unverified only. A run
counts a read as one of its checks: "all N verified" holds only if the journey and its read are.

## h. Drafting

- `draft-checks` takes the journey's approved binding (`--journey <file>`), held to the inventory's `afterJourney`:
  the same id, and `bindingV2Sha256` of it equal to the recorded hash; refused otherwise. It is not sent to a model.
  Its content is fixed by that hash, which the inventory's hash covers, so the paid approval already binds it.
- With it, a draft of an inventory taken after a journey **becomes a proposal of a read** when it has no setup, only
  `open` and `see` steps, every `see` value from its own line, and passes the rules of b and e with that journey.
  Code writes `after: { bindingId, bindingSha256 }` from the inventory's record, and the locale and time zone from
  the journey; the reply has no such field, and one that names it (or `affirmed`, a language or a time zone) is not
  kept. **`affirmed` is never written by drafting**: it is the approver's, asked at approval. Screening puts it in as
  nothing of the approver's, as `screened` does for the binding's own `affirmed` (`draft/propose.ts`, `screened`),
  and does not keep it.
- **Proposals of reads (D1 decided yes, 5 December 2026; built in stage 3).** `WHY.noCondition` is not asked of a
  read's draft: with the journey given, a draft with no setup, only `open` steps and no `see` of its own is a
  proposal of a read once the rules of b and e with that journey have nothing against it. It is still asked of every
  other draft: one with a setup, a `fill` or an `act`, and every draft without `--journey` (which is not kept, as
  today). Each proposal of a read ends its notes with fixed words naming the journey and its hash
  (`readAfterJourneyNote`); drafting may suggest more than one read of one journey, and a set holds at most one (e,
  rule 5).
- The journey given is refused, and nothing is drafted, unless it is the one the inventory records (its id and
  `bindingV2Sha256`), of the criteria revision drafted for, and one a read can be carried out after (no `after` of its
  own, a fixture, a write after its first `see`, taken by the engine's rules with that criteria text: the rules of
  format 2 and, since the follow-ups to stage 3, the runner's two sets of rules, `criteriaProblems` and
  `checkProblems`, as each draft is held to them). A journey the runner would refuse is never carried out, and a read
  after it could only end Unverified (`journey-not-completed`): nothing is drafted after it, and no model is asked.
  It is never handed to a proposer. It is in the draft input's hash.
- Still waiting for a person, with `afterJourneyNote` reworded to say why: a draft with a `fill`, an `act` or a setup
  (`needsJourneyApproval`: Option J); one with a `see` value from another line or the proposer
  (`needsConditionValue`). **Since the owner's decision of 5 December 2026 on repair requests (below), a draft that
  only opens and reads and sees a value its own line does not state is not judged against the journey while
  drafting**: the pair rules are not asked of it, so no value of the proposer's own is held against what the journey
  sees or types. It waits for a person, who states each such value, and its note says that those rules were not asked
  of it here, and are asked of it with the journey before it is approved (the approval kit's set rules,
  `FORMAT_2.setProblems`) and again by the runner, before a run and before it is carried out. A draft that types is
  never carried out after the journey (it is a journey of its own), so the pair rules were never asked of a text it
  types. **So such a read can wait though no value a person states would let it stand**: one that breaks a rule
  whatever value is stated (it reads the journey's own element, rule 6, or has a `see` of its own at that element,
  rule 5) still waits here, where before the decision it was rejected. For example, with `--journey` and the test
  pair's journey (`test/read-after-journey-pair.ts`, whose observation is its balance), the `rules` proposer drafts
  "The balance shown is 129." and "The stars shown are 7." each with the other line's figure as its condition: both
  were rejected before (rules 6 and 5), and both now wait in `needsConditionValue`. Nothing yet takes a person's
  values for such a read and makes the check of them: the dashboard cannot turn stated values into a read. Whether
  such a read is placed with those that wait is put to the owner; it is not changed here.
- A draft that only opens and reads, sees no value but those its own line states, and breaks a pair rule (its
  observation not seen before the journey's write, or seen after it; its value one the journey sees, or types; a
  `see` of its own on the journey's observation or expecting the journey's value; its observation the journey's
  observation), or names itself as the journey, is `rejected`, in fixed words: "with the journey it would be carried
  out after, it breaks a rule of the two: " and the engine's own words for each rule broken (`PAIR_WORDS`). It is
  marked `notHandedBack` and is never handed back to a proposer (below). It is listed as not kept, with the
  engine's reasons, rather than as waiting for a person. **That is the reading taken here of the owner's words
  "Such drafts must wait for human review", not a decision of the owner's: it was put to the owner on 5 December
  2026 for confirmation.** The reading: those words are of the drafts that rest on the model's own guesses (its own
  values, another line's figure), which wait, as above; and a draft that breaks a pair rule is not one of them,
  because no person can make it stand: the approval kit's set rules refuse it before it is approved, the
  authorisation of a run's signed sets refuses the set that holds it, and the runner refuses it before it is carried
  out, whatever an approver states. Where such a draft is seen today: in the set file the command writes (in
  `rejected`, with the reasons and `notHandedBack`), and in the command's output only as a count ("not kept"). The
  dashboard does not read `rejected`, so it shows no such draft. Without
  `--journey`, every draft of such an inventory waits, as before, and one with no `see` of its own is not kept
  (`WHY.noCondition`), as before; a paid run of such an inventory is not made without it (below).
- **The model's instructions for `"strict": true` inputs are their own (built in stage 3,
  `MODEL_PROPOSER_STRICT_INSTRUCTIONS` and its repair).** They say: such pages were read after an approved journey, in
  its browser; a check that only opens pages and reads is carried out after that journey, and needs no `see` of its
  own; if it has one, its value is one its own line states; a check that types or presses is a journey of its own and
  waits for a person. The model is not shown the journey and chooses none. Of the journey's own check they say,
  plainly, that the model is not told which element it reads or which value it expects, nor what else the journey
  sees or types; that the engine holds a check that only opens and reads, and sees no value but those its own line
  states, to the rules of the two; that one that breaks such a rule is not kept, is not handed back, and nothing is
  said of it, so the one repair never names such a rule; and that a check that sees another line's figure or a value
  of the model's own is not held to those rules while drafting, but waits for a person, who states each such value,
  and the rules are asked of it after that, never in answer to the model. (Until the owner's decision of 5 December
  2026 on repair requests they said that the one repair names the rule broken, in fixed words.) They say when
  `no-condition-value` is the reason:
  never for a check that only opens and reads, which needs no condition (whether the journey brings about the state
  its line's value holds under is for its approver to affirm), but for a line whose value holds only under a
  condition that a check's own steps would have to bring about, by typing or pressing, where the line states no other
  number for that check to see. (Both were reworded in the follow-ups to stage 3: before, the instructions told the
  model to keep away from "the element the journey's own check reads", which it is never shown, and listed
  `no-condition-value` without saying when it applies here.) The sentences of the other instructions that ask every
  check to see a value first, or invite a journey before the read, are not in them. The instructions for every other
  input are unchanged, byte for byte. Each change changes the `modelInputSha256` (and the repair template's
  fingerprint) of every strict input, so the request is printed again (`--print-model-input`) for the owner's
  spending approval; an approval of an earlier request does not stand for it. A test pins the SHA-256 of the strict
  instructions and of their repair: since the decision on repair requests,
  `b11ae63361739c083128373712326acf194ac548ff5638a99f720c0b0983fc77` and
  `7d160f836fb694bf822c829b1353f905544e4c85c114a18b0ece85104e4126bc`, pinned so that a change to either is seen, and
  approved by nobody (the owner approves a printed request, not these). The strict repair says that `notKept` lists
  only what was not kept for a reason the model can check against what it was given, and that nothing is said of a
  check not kept for a rule of a check and its journey, or for anything else it is not given. `--journey` is not
  taken with `--print-model-input` or `--print-approval-request`. They are made on top of the corrected instructions
  (ReleaseProof #127).
- The journey's content is never in what a model is sent, nor in the fingerprints of its requests that an approval
  binds (`modelInputSha256`, `modelRepairTemplateSha256`): the first request and the repair's template are the same
  bytes whether the journey is given or not, and nothing of its binding (its id, its hash, its steps, its conditions,
  its observation or its expected value) is in either. What the model is shown is the inventory of pages read after
  it, through the strict view (DRAFTED-CHECKS.md). The inventory's hash, which an approval binds, and the draft
  input's hash each cover the journey's id and its binding's hash; neither hash is sent.
- **What a repair could confirm of the journey, before the owner's decision of 5 December 2026 on repair requests.**
  The one part of a repair request the engine builds after the first reply (the drafts it did not keep, each with
  its id, its line and the engine's reasons) could reflect the journey. The words were fixed, but a reason read
  against the draft it was given for confirmed or ruled out a guess about the journey, and so did a draft's absence
  from the list. An independent review's probe, with a recorded proposer and a journey that types "order note 4321",
  showed that the repair could confirm:
  - the journey's observation element (pair rule 6), and an element it sees after its write (rule 2);
  - which elements it sees, or does not see, before its write, and whether its last sight of one shows a number the
    criteria text states (rule 1);
  - the values its own conditions expect, among the numbers the criteria text states (rule 3: it compares them with
    the draft's expected value, which is always a number its quoted line states);
  - its expected value (rule 5, against any value the draft sees, one of the model's own included);
  - **a number the journey types, though it is in neither the criteria text nor the inventory** (rule 4). Drafting
    gave `after` to every draft that only opens and sees, those that see a value of the model's own among them, and
    asked the pair rules of each, though such a draft could never be a proposal: the model's own values were judged
    against what the journey types;
  - that a guessed id is the journey's ("it names itself as the journey it is carried out after");
  - that a journey was given at all (without one, a draft with no `see` is not kept for having no condition).

  The bounds were what one reply can hold, one repair a run, literal typed text only (not a fixture's values), and
  synthetic targets only. A reply is held by the model's output limit (`MODEL_PROPOSER_MAX_OUTPUT_TOKENS`, 8,000
  tokens, thinking included), not by the 400 entries the engine takes (`replyEntries`): by the review's estimate,
  some 100 short drafts or about 200 values. Guesses could be grouped: rule 4 answered every value a draft sees with
  one reason, so a draft that sees many numbers learned whether the journey types any of them. The model was answered
  once, in the one repair, and nothing it drafted in the repair was answered in turn: it could narrow a guess by one
  answer, but never test the narrowed guess. Drafts whose groups overlapped, in the first reply, could still together
  pin a typed number down in that one answer.
- **What is built since that decision.** The owner, 5 December 2026: "Repair requests: Close the path that allows the
  model to validate its own guesses. Such drafts must wait for human review. Retain the single bounded repair attempt
  for correcting proposal structure and other independently verifiable problems. The model must not establish the
  authority of its own expected values or preconditions." (`src/draft/propose.ts`, `judged` and `draftChecks`.)
  - **No outcome of the pair rules reaches a proposer.** A draft refused for one is kept in `rejected` with the
    engine's reasons and `notHandedBack`, and is not in the repair's `notKept`. A draft that is not in `notKept` may
    have been kept, or refused so: the proposer cannot tell which, and what it is handed back is the same as if such
    a draft had been kept.
  - **Every rule whose answer is handed back is asked first, without the journey.** The engine's rules of a binding
    and the runner's are asked of a read's draft with stand-ins for what no proposer is shown of the journey: an id
    that is not the draft's, a hash of zeros, and drafting's own language and time zone. What they refuse is the
    draft's own doing, and is handed back. Only then are the rules asked with the journey itself (its id, hash,
    language and time zone, and the pair rules), and nothing they refuse is handed back. So a guessed id that is the
    journey's, and every pair rule, is no longer confirmed.
  - **A read that rests on a value of the proposer's own is not judged against the journey at all** (above): it
    waits for a person, and the rules are asked of it once each value is stated, before it is approved and before it
    is carried out. So it can wait though no stated value would let it stand; where it is placed is put to the owner
    (above).
  - **Of a model, what is judged against what it is not shown is not handed back either.** A draft that names a
    setup (a model is shown none, and is told to name none) is not handed back, whatever it is refused for; a draft
    that types a text of its own into a field whose nearby words alone say it is for a secret (a model is shown
    those words masked, and of pages read signed in only words of the criteria text) is not handed back for it; and
    a field of a secret kind (never shown to a model) is not among the elements a model's draft is judged against, so
    a draft that names one is told what a draft that names an element not listed is told.
  - **Whether a journey was given** is no longer something a model can learn: a paid run of such an inventory is made
    only with it (the owner's decision on strict paid runs, below), and drafting refuses again, before it asks a paid
    proposer, an inventory taken after a journey without it.
  - **What the one repair is still handed**: a draft not kept for a reason the proposer can check against what it
    was given: its shape; the line it names, and whether the engine's rules take that line; the pages and elements it
    names, against those it was shown; the kinds of those elements; its steps, values and units against its line;
    the engine's rules of the text and of a check by itself. The repair is still sent at most once, and is not sent at
    all when nothing is left to hand back.

  What it does not close: a draft the engine keeps or refuses for a reason it can check still says so, and a hostile
  page's words near an element can still steer a suggestion (DRAFTED-CHECKS.md, "Limits"). Nothing here is trusted.
- The `rules` proposer drafts as before: its drafts take another line's figure and wait. With `--journey`, one that
  breaks a rule of the two now waits as well, where it was rejected before (above).
- **A paid run needs the journey, for the current milestone.** The owner, 5 December 2026: "Require --journey with a
  valid approved journey for strict paid runs during the initial Option F experiment. This is a restriction for the
  current milestone, not a permanent requirement for autonomous QA." `draft-checks --proposer model` with an inventory
  taken after a journey (`afterJourney`) and no `--journey` is refused, with exit status 2, after the inventory is
  read and held to its hash and before the setups, the test-id words, the approval file or a key is read and before
  any request is built; it says which check it needs, by the SHA-256 of its binding as the inventory records it (its
  id is not printed), and that this is a restriction of the current milestone. Drafting refuses the same input again
  (`PAID_RUN_NEEDS_JOURNEY`) before it reads the approval. A journey given that is not valid is refused as before
  (`JOURNEY_REFUSALS`), now also one whose language or time zone the runner could not set; and, whichever the
  proposer, the command reads the journey and asks drafting's admission of it at the same point, before the setups
  and the test-id words are read, so every refusal of the journey comes before them. What
  `--print-approval-request` and `--print-model-input` print for such an inventory says, before any spending, that
  the paid run needs `--journey` with that check, named by that hash; both still refuse `--journey` itself, since
  the journey is in neither request. The approval's words and fields are unchanged: the inventory's hash, which an
  approval binds, already covers which check it was taken after. Without `--journey`, a run without a model
  (`--proposer rules` or a fixture) is unchanged. With it, such a run changes in three ways: a read that rests on
  another line's figure or a value of the proposer's own waits, where one that broke a rule of the two was rejected
  before (the `rules` proposer's drafts above); a fixture proposer's repair is no longer handed a refusal for a rule
  of the two, nor one found with the journey's own id, language or time zone; and a journey whose language or time
  zone the runner could not set is refused.

## i. The demonstration on the synthetic shop

The planted defect: `TEST_MODE=1 SHOP_PLANTED_FAULT=points-rounding` (`apps/shop/lib/shop.ts`, `FAULTS.md`; the
dashboard's `owner.mjs --planted-fault`) rounds purchase points, so the Wool Throw Blanket ($129.95) is credited 130,
not 129. On `/account`, `purchase-points-credited` shows 130, `latest-order-purchase-points` 130, `loyalty-balance`
230; `welcome-points-credited` stays 100. `payment-not-settled` leaves no paid order. Before any paid order, a fresh
customer's `/account` shows `paid-orders-count`, `purchase-points-credited`, `welcome-points-credited` and
`loyalty-balance`, each 0; the `latest-order-*` elements appear only after one (`apps/shop/app/account/page.tsx`).

**One checkout journey**, the owner's to approve item by item, in line with the ruling of 3 December 2026 ("For the
welcome bonus, verify a first simulated paid order occurred. For blanket purchase points, verify the relevant order
and its contents", `docs/MISSION.md`):

- the fixture's fresh customer signs in and puts the Wool Throw Blanket alone in the cart (the existing preparation);
- before paying, on `/account`: `paid-orders-count` 0, `purchase-points-credited` 0, `welcome-points-credited` 0;
- it pays with the documented test card;
- after paying: `paid-orders-count` 1, `latest-order-line-count` 1, `latest-order-quantity-wool-throw-blanket` 1 (the
  blanket journey's conditions on the order and its contents);
- it observes `welcome-points-credited`, expecting 100, from "A first paid order earns a welcome bonus of 100 points."

Its own rules hold: the payment is witnessed by `paid-orders-count` 0 then 1, and its observation is seen before
paying with 0. For a read of `purchase-points-credited`, 129, with no `see` of its own (D1, decided yes on
5 December 2026), the pair rules hold: the last sight of it before the payment is 0; no `see` after the payment is of that place;
no `see` expects 129; the card number holds no 129; the read has no `see` to meet rule 5, and reads another place than the journey's (rule 6); and the fixture's values are
tested at run time. `loyalty-balance` could be seen 0 too, but no line states its value after the order (229), so no
read could target it: it is left out.

**One false Unverified, said honestly.** The fixture answers with the new customer's id, a number the shop's
database counts up (`apps/shop/lib/db.ts`, `AUTOINCREMENT`; `apps/shop/app/api/test/customers/route.ts`), and c,
item 5 tests every value of the answer. On the run whose customer is number 129, the read ends
`typed-value-is-expected`, whatever the shop does. It is never a false verdict. The journey is not touched by it: at a
`fill` only what is typed is tested.

**What this shows, plainly.** The model's read of 129 reproduces the hand-written blanket check
(`shop-blanket-purchase-award`: the same element, value and order conditions), now drafted by the model from the
inventory and carried out after the owner's journey. Under the kept before-sighting rule, the owner's journey
pre-selects which elements a read can target: here only `purchase-points-credited` gives a read that is not the
journey's own check (`paid-orders-count` is seen after the payment; `welcome-points-credited` is the journey's own
observation). The milestone shows a model-drafted check, approved by the owner, carried out by the engine after an
approved journey, detecting the planted defect. It does not show the model choosing freely what to check.

The path: (1) the owner approves the criteria revision and the checkout journey on the dashboard; (2) a free run
takes an inventory of `/account` after that journey; (3) the owner approves the paid request, and the model drafts
from that inventory; (4) the drafted set is imported, and the owner approves the read and its association; (5) runs
on the correct shop and with each fault.

**The gaps that stopped it, as of 5 December 2026:**

1. **Closed (dashboard #63): the checkout journey is proposed.** Before it, the dashboard repo's
   `scripts/dogfood/journeys.ts` held two journeys, each seeing only `paid-orders-count` and its own credited value
   before paying: a read of `purchase-points-credited` after the welcome journey breaks pair rule 1, and after the
   blanket journey it would repeat that journey's own check. Its starting values are `after-setup-actions`, governed by
   PRECONDITION-SUPPORT open point 1, decided by the owner on 5 December 2026 (`approved-setup-state`, #135); the
   approver records them with the dashboard's stage 2 (dashboard #63).
2. **Closed (dashboard #62): a dashboard path takes an inventory after the owner's journey.** The local worker passes
   `--inventory-after` for a start that asks for one, and keeps the file on the owner's machine only. Not yet run from
   the dashboard through the real worker and the real engine: the worker's tests use a stand-in engine.
3. **Closed (dashboard #63): the dashboard's import** takes a proposal in an after-journey set (stage 4), where
   dashboard #60 (`fe840b0`) refused it (`DRAFTED_SET_ERRORS.afterJourneyWithProposal`). D1 of 5 December 2026 (b)
   and the instructions (h) are built (stage 3); `test/draft-checks.test.ts` drafts this demonstration's read from a recorded reply after a checkout
   journey of this shape: `purchase-points-credited`, 129, with no `see`, is proposed; `welcome-points-credited` is
   rejected (rule 6) and `latest-order-purchase-points` (rule 1).
4. The paid run needs the owner's separate approval of the exact request, approval file and command, and, for this
   milestone, the checkout journey's approved check given with `--journey` (h).

With those closed, and the model drafting `purchase-points-credited` for "An order of the Wool Throw Blanket alone
earns 129 points." (a choice of `latest-order-purchase-points` breaks pair rule 1 and is rejected with the reason,
kept in the set file; since the owner's decision on repair requests it is not handed back, so the one repair
is not told of it, and the model's first choice decides):

| Shop | Checkout journey (owner's), 100 | Read, 129 (model's) |
| --- | --- | --- |
| Correct | verified, 100 | verified, 129 |
| `points-rounding` | verified, 100 | **failed, observed 130** |
| `payment-not-settled` | unverified, `condition-not-met` | unverified, `journey-not-completed` |

A read of `welcome-points-credited`, 100, that the model may also draft would repeat the journey's own check: pair
rule 6 refuses it (b), so it is not in the table and never reaches the owner for approval as a read. Each result says of itself that it is not trusted, and the run's
standing is never an unqualified Passed.

## j. Stages

Each is one pull request, independently reviewed, smallest first.

Stages 1 and 2 did not depend on D1 (of 5 December 2026): they were built and tested with the no-`see` rule applying to reads unchanged
(a read in their tests has a `see` of its own). D1 was decided on 5 December 2026, and stage 3 is built with it. None
of them waits on D3: one read per journey is refused from stage 1, and the owner decided on 5 December 2026 to keep
that refusal.

1. **Engine: format, text and statement rules.** `src/remote/binding-v2.ts` (`after`, `encodedV2`, the section and
   SETUP words, the read's rules; `TEMPLATE_VERSION` comment), `src/remote/binding.ts` (the `setProblems` hook,
   called once a set's hash matches, with rules 1 to 5 of e), `src/remote/check-rules.ts` (`pairProblems`, pure,
   rules 1 to 6 of b), `src/remote/check.ts` (the refusal of any binding with `after`), the approval kit (rebuilt,
   unchanged in source: the set rules reach it through `FORMAT_2.setProblems`) and the issuer kit (rebuilt, new
   pinned hashes),
   vectors. Tests: every existing vector byte for byte; each new field changes hash and text; a refusal for each rule
   of b and e, the shop example of rule 5 among them; today's kit refuses a binding with `after`; **a set with a
   journey and its read is authorised, the journey is carried out as today, and the read is recorded
   `binding-refused` before any browser is asked for: on a stand-in application with counters, no fixture call and
   no request for it, and no browser context made.** Try to break: two encodings alike; a read naming itself, a
   read, a journey of another snapshot, another hash under the same id; two reads of one journey; a read with
   `background`; a journey that sees the read's place after its write or sees the read's value in another unit; a
   read that sees the journey's element or value; a before-sighting that is not the last one; a text that does not
   show the journey's hash in full; get a read carried out by itself; whether `TEMPLATE_VERSION` 1 is sound.
2. **Engine: carrying reads out.** `src/remote/approved-run.ts` (reads carried with their journey, passed over in
   the loop, the time reserved for later checks; `heldSets`), `src/remote/protected-check.ts` (the gate of c, the
   read's window from the counts the gate found at rest, the journey held to the rest), `src/remote/check.ts` (the
   closing checks on every path that did every step, on a timer of their own, and whether the context is at rest; the
   settling rule of c, item 3; the test of the journey's values; a read in a given context: no setup, a watch of its
   own, the context never closed by it, the carried rules; the two reasons and the widened one), `src/remote/run.ts`
   and `src/cli.ts` (f), `docs/check-runner.md`. Tests, on a stand-in application with counters: one payment in a run
   with a read; a read whose id sorts first still runs after; a journey that failed its comparison still has its
   read; each row of c, among them a journey ending `element-missing` with a request still in flight, one ending
   `final-readings-disagree`, readings [0, 100, 100] and [0, 50, 50] treated alike whatever the journey expects,
   readings [100, 100, element missing] not settled, and closing checks that run out of time; a read page's `POST`
   never reaches the application; an unaccounted request in the read makes it and the journey Unverified; the
   journey's record, `durationMs` left out, the same with and without its read where all is accounted; a fixture
   answer holding the read's value; two runs, two customers; a read with no time left not carried out, and a check
   after it given its full time. Try to break: make a read write (form submitted by script, `sendBeacon`, a write on
   leaving); make a journey run twice; close the shared context from a read given up; slip a late request past the
   window; get a read carried out after a journey whose browser was not at rest, or whose readings had not settled.
3. **Engine: drafting, with D1 of 5 December 2026 (built).** `src/remote/binding.ts`, `src/remote/binding-v2.ts` and
   `src/remote/check-rules.ts` (D1: a binding with `after` is not asked for a `see` of its own; the words of a read
   that sees nothing of its own; the vectors; both kits rebuilt and pinned again), `src/draft/propose.ts`
   (`--journey`, proposals of reads with `after` of two fields, the reworded notes), `src/draft/model-proposer.ts`
   (the strict instructions), `src/cli.ts`, `docs/design/DRAFTED-CHECKS.md`. Tests: recorded replies become reads with
   `after` from the inventory and no `affirmed`; a reply with `after` is not kept; a read's draft with no `see` is
   proposed, and a draft that is no read with no `see` is still not kept (`WHY.noCondition`); `fill`, `act` or setup
   still wait; another line's value still waits; each pair rule's rejection; a journey file of another hash or id is
   refused; `--print-model-input` shows the new body and hash, and the instructions of every other input are
   unchanged; the engine takes a read with no `see` and refuses any other binding with none. Try to break: get the
   model to choose the journey; name an element the strict view withholds; slip `after` or `affirmed` into a reply; a
   read whose only `see` is of the journey's element.
4. **Dashboard.** The new kits (pinned); import (`src/lib/bindings/drafted.ts`: the `afterJourneyWithProposal`
   refusal of #60 changed, so that a proposal in an after-journey set must carry exactly the set's journey;
   `waiting.ts`); approval (`src/lib/approval/review.ts`: the read's text, the journey's approved text beside it, the
   association asked by itself; the kit's `pairProblems` and set rules run before the owner is asked, so that the
   owner is never asked to approve a pair the engine will refuse); a migration (a read's approval stands only while
   its journey's, at that hash, does; a dispatch with a read and not its journey is refused); start page and issuing
   (`src/lib/runs/`, `src/lib/issue/`: a read needs its journey ticked, and one read of a journey at most); results
   (`approved-checks.ts` words, `four-way.ts`); then the worker's inventory job (gap 2) and the checkout journey's
   proposal in `scripts/dogfood/journeys.ts` (gap 1). Try to break: approve a read whose journey is for another
   revision or withdrawn; dispatch a read alone by direct SQL; import a set with a forged `after`.

## For the owner

- **D1. Are a read and its journey, approved together, one complete check with condition binding?** **Decided by
  the owner on 5 December 2026:** "D1 — Approved. An approved journey can serve as a condition for a subsequent read, provided it independently establishes the required application state. The read must not depend on another check producing its expected value. Preserve the previous ruling against reciprocal preconditions." Built in stage 3 (b, h). (This is D1 of 5 December 2026, the D1 of this design wherever it is named here. It is not the owner's decision of 4 December 2026 that DRAFTED-CHECKS.md also calls D1: the strict view, what a model may be shown of pages read signed in.) The question as it was put:
  Two decisions of
  22 November 2026 (`docs/design/TRUSTED-BINDING.md`) bear on a read: "Element binding and condition binding are both
  mandatory." and "A binding is a complete approved check that the engine carries out independently, with its
  preconditions and observations." A read alone need not meet them: it may have a `see` of its own or none, and it is
  carried out only after its journey. The proposed reading is that the read, its journey and the association,
  approved together, are one complete approved check: the journey's conditions, observed in the run before the
  read, are its condition binding, and the engine carries the pair out independently. The read's own requirement
  condition (for 129, "an order of the Wool Throw Blanket alone") is then affirmed by the owner
  (`journey-establishes-state`), not observed, unless the journey's conditions cover it, as the checkout journey's
  do (one paid order, one line, one blanket).
  **Recommended: yes.** Without it no read of a one-number statement can be proposed: its condition value would
  come from another line or from the proposer, and wait for a person. Stages 1 and 2 are built either way, on the
  rule as it stood; stage 3's proposals of reads with no `see` of their own waited on the answer, and so did the
  demonstration (i).
- **D3. Whether reads after one journey may share browser state.** **Decided by the owner on 5 December 2026:** "Do
  not share browser state between independent reads for now. Each read should have independently established state,
  using fresh synthetic data where necessary. Record grouping compatible read-only checks after a shared journey as a
  future execution-efficiency optimisation under RPAI-11." So the refusal of two reads of one journey in a set (e,
  rule 5) stays, as built since stage 1: option (3) below. Each read rests on the state its own journey establishes in
  the run, with the fresh synthetic customer that journey's fixture makes for that run. The grouping of compatible
  read-only checks after a shared journey is recorded as a future execution-efficiency optimisation under RPAI-11, as
  RPAI-49; nothing here builds it. The question as it was put: The engine refuses a set in which two reads name one
  journey (e, rule 5), whatever D3 says: that fails closed, and D3 can only relax it later. Three ways: (1) share:
  reads carried one after another in the journey's context, as d sets out; what one read leaves in the browser is
  there for the next, and one given up or not at rest makes the later ones Unverified. (2) A copy each: every read in
  a new context of the same isolated browser, made from the journey's stored state (cookies and local storage, and
  IndexedDB where asked); session storage and what pages hold in memory are not copied, so a read could see another
  state than the journey left, and whether a new context is the "same isolated browser session" is in doubt. (3)
  Keep the refusal: at most one read per journey per run. Option 1 changes the read's text (it must say that what
  one read leaves is there for the next), and so does option 2 (the SETUP words say "as the journey left it"). Under
  the `TEMPLATE_VERSION` rule (a), a change to the text rendered for a binding an engine has taken is a new number,
  which ends every stored approval, the journeys' included. **Recommended: (3), keep the refusal, for this first
  milestone.** No read can depend on another; more reads mean more runs, each a fresh synthetic customer and a new
  simulated payment, and the demonstration needs one.
- **PRECONDITION-SUPPORT open point 1: decided by the owner on 5 December 2026.** "Approve option A, introducing
  approved-setup-state ..." (`docs/design/PRECONDITION-SUPPORT.md`, "The open points that remain"). The
  before-sightings a read rests on (pair rule 1: the checkout journey's 0s, seen after signing in and filling the
  cart) are such values: the approver records `approved-setup-state` for each, naming the sign-in and the
  add-to-cart. The engine's side is built (`preconditionsSettled`, #135, with the owner's option (a) for a
  flagged precondition); stage 2 of that design, in the dashboard, is merged (dashboard #63).
- **The spending approval for the changed model input.** The instructions change (h), and changed again with the
  decision on repair requests below, so `modelInputSha256` and `modelRepairTemplateSha256` of every strict input
  change. The request is printed again, and the owner approves the exact request, approval file and command before
  any paid run; an approval of an earlier input does not stand for it. The SHA-256 of the strict instructions and of
  their repair, which a test pins, are not approved by being pinned. No spending is authorised yet.
- **What a repair can confirm of the journey (h). Decided by the owner on 5 December 2026:** "Repair requests: Close
  the path that allows the model to validate its own guesses. Such drafts must wait for human review. Retain the
  single bounded repair attempt for correcting proposal structure and other independently verifiable problems. The
  model must not establish the authority of its own expected values or preconditions." **Built** (h, "What is built
  since that decision"): no outcome of the pair rules reaches a proposer (a draft refused for one stays in the set,
  with the engine's reasons, marked `notHandedBack`, and is not in the repair); a read that sees another line's figure
  or a value of the model's own is not judged against the journey while drafting, and waits for a person, its note
  saying that the rules are asked before it is approved and before it is carried out; the rules whose answers are
  handed back are asked first with stand-ins for the journey; and, of a model, what is judged against what it is not
  shown (a setup, the words near a field) is not handed back. The one repair stays, for what the model can check
  against what it was given. What the owner's words "Such drafts must wait for human review" were read to cover, and
  why a draft that breaks a rule of the two is listed as not kept rather than as waiting, is in h; that reading is
  put to the owner (next).
- **Put to the owner on 5 December 2026, for confirmation; not decided.** Two placements that building the decision
  on repair requests took, and that only the owner can confirm:
  - A draft that breaks a rule of a read and its journey is listed in `rejected`, marked `notHandedBack`, not among
    the drafts that wait for a person: "Such drafts must wait for human review" was read as the drafts that rest on
    the model's own guesses (h). Today such a draft is seen only in the set file the command writes, and as a count
    in its output; the dashboard does not read `rejected`, so it shows none. The owner decided on 5 December 2026
    (evening, Q2) that refused drafts are to be visible in the dashboard, with the refusal reason, clearly marked as
    not approvable, after the first paid run. That settles where they are shown, not this placement.
  - A read that rests on another line's figure or a value of the proposer's own waits in `needsConditionValue`
    without the rules of the two asked of it, even one that breaks a rule whatever value is stated (h): it can wait
    though no stated value would let it stand. Nothing yet takes a person's values for such a read and makes the
    check of them; the dashboard cannot turn stated values into a read.
- **Whether a strict paid run must be given `--journey`. Decided by the owner on 5 December 2026:** "Require
  --journey with a valid approved journey for strict paid runs during the initial Option F experiment. This is a
  restriction for the current milestone, not a permanent requirement for autonomous QA." **Built** (h, "A paid run
  needs the journey, for the current milestone"): `draft-checks --proposer model` with an inventory taken after a
  journey and no `--journey` is refused before any key is read and before any request is built, and what
  `--print-approval-request` and `--print-model-input` print for such an inventory says, before any spending, which
  check the paid run needs (by the SHA-256 of its binding). It is a restriction of this milestone: lifting it later is
  the owner's decision, and nothing here decides it.
- **D4: may a read's unaccounted requests take away the journey's verdict?** **Decided by the owner on 5 December
  2026:** "Approved with a safeguard. Attribute unaccounted requests to the read alone when the engine can reliably
  establish that they belong to the read and cannot invalidate the journey's evidence. If attribution is uncertain, or
  the request could invalidate the journey's evidence, keep both affected results Unverified. Do not weaken network
  accounting or evidence requirements." **It is not built in stage 3**; it is to be built in a pull request of its
  own. Until it is, the existing rule stands: a window that does not account for itself stays on the journey too, so
  the journey can become Unverified for it (d, Accounting). The question as it was put: As built (stage 2), a read's
  network window that is not accounted for stays on its journey too: it can turn the journey's Failed, or Verified, into
  Unverified. It never turns an Unverified into a verdict, nor one verdict into the other. This is the existing rule
  for every check (everything sent in its browser context is accounted for, or it says nothing), kept as "Preserve all
  existing ... evidence restrictions" asks. Its consequence: a model-drafted read whose page sends a beacon as it is
  left or unloaded (a common analytics pattern) ends `request-not-accounted`, and the owner's approved journey loses
  its verdict with it (the review of stage 2 showed this). The alternative: charge the read's window to the read
  alone. Before the read begins, the gate (c, items 2 and 4) has found the journey's counts at rest and accounted
  for, and no page left in its context: the closing asks for the list of pages again until none is left, a window a
  page opened meanwhile included (a single pass over the list could miss one; the review of stage 2 staged it). With
  no page left nothing of the journey runs, so what is sent after that is the read's. Either way the read itself is
  Unverified, and nothing unapproved reaches the application; the question is only whether the journey is
  Unverified too. The choice is whether an unapproved suggestion, once approved as a read, can lower the verdict of
  an approved journey. Recommended: charge the read alone, once the owner agrees, since the journey's own evidence was
  complete before the read began. Until then the existing rule stays.
- **For information: a read without its journey refuses the run.** Where a signed set holds a read and not its
  journey at the named hash, the whole statement is refused before the run is claimed (e), and no check of that
  snapshot is carried out. That differs from the literal "report the check as Unverified with the reason", which is
  kept for every case in which the journey was carried out (c). The reason: such a set is not one the owner could have
  approved, and reporting one check Unverified would hide that.

## Limits, stated plainly

- The association's affirmation is a person's word that the journey brings about what the requirement is about; the
  engine checks the journey's steps and conditions, not that judgement.
- The engine takes `GET` and `HEAD` as reads. An application whose `GET` writes is outside what it holds, here as for
  every check and inventory.
- A read shares its journey's context: what the journey left in the browser is what the read sees.
- The read's window begins at the counts the gate found at rest (a second with nothing counted). A request a page of
  the journey sends later than that falls in the read's window: it makes the read and the journey Unverified.
- The test of the journey's fixture values against the read's (c, item 5) inherits the lenient "made" rule of
  `holdsValue`: only a number standing by itself counts, so a value such as "129pts" is not flagged. The journey's
  literals are held to the stricter "written" rule (b, rule 4).
- A place is compared as written (b). A pair that names one element two ways (a path with and without a trailing
  "/", a role and name and a test id) is not seen to share it: a read could then repeat the journey's comparison, or
  the journey see the read's place after its write. The first counts one comparison twice; the second can only make
  the read Unverified, never verified or failed on its own account. Neither is trusted; the dashboard shows both
  readings' places side by side when it asks for the association (stage 4, dashboard #63:
  `src/lib/bindings/after-journey.ts`, shown by the approval form).
- A draft that breaks a rule of a read and its journey is not handed back (h), so a model that chose wrongly is not
  told: the read it might have drafted instead is not drafted in that run. The draft and the reasons are in the set
  file; the command's output gives only a count of what was not kept, and the dashboard does not read `rejected`, so
  a person sees it only in the file, until the dashboard shows refused drafts (the owner's Q2 of 5 December 2026,
  evening, after the first paid run). That follows from the owner's decision on repair requests; where such a draft
  is listed is put to the owner (above).
- A read that sees a value of the model's own waits for a person without the rules of the two being asked of it
  while drafting: one that breaks them is listed as waiting, and is refused once a person states its values and the
  approval kit's set rules are asked of it with the journey. Such a read can wait though no stated value would let it
  stand (one that reads the journey's own element, say). Nothing yet takes a person's values for such a read: the
  dashboard cannot turn stated values into a read, and approves no waiting draft (its approval of reads, stage 4 in
  dashboard #63, asks the rules of a read that was proposed). The runner asks
  them again in any case, before a run and before a read is carried out. Where such a read is placed is put to the
  owner (above).
- A read sees nothing of the journey's comparison, and the journey nothing of the read's. Nothing here is trusted.
