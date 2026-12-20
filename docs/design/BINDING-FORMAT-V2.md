# Design: binding format version 2

Status: **design only. Nothing here is implemented.** It is reviewed
independently for security before any of it is built (the first review's
findings are in the last section). Trusted verdicts stay disabled.

(That status line is the one this note was first reviewed under. Stages 2 to
4 below have been built since, each marked where it is done. Since 1
December 2026 a remote run that is given signed sets of version 2 carries
their bindings out through the check runner and reports them, untrusted;
before that the runner was used by no run, and the stage notes below say
what was so when each stage was done.)

This note extends [TRUSTED-BINDING.md](TRUSTED-BINDING.md). It changes what a
binding holds and, with that, the first member and field sequence of the set
hash. It does not change who is trusted, the lines of the signed statement,
or the request format.

## Why a second version

Two things were learned from building and reviewing the runner
(`docs/check-runner.md`):

1. **What a sentence means cannot be read off its words.** Version 1 has no
   field for the comparison: every check is an equality, and a list of words
   refuses quotes that seem to say something else. Three review rounds showed
   that each widening of the list closes the cases named, leaves another
   class open, and refuses more ordinary criteria.
2. **How long a page takes to draw its value is not how long the application
   takes to show a write.** Version 1 has one time, `settling`, and the runner
   borrows it for both.

A third matter, what a page does as it is left, was to be part of this
version and is **not**: see "Leaving".

## Decisions made by the owner (23 November 2026)

These are fixed; the design below implements them.

- An **explicit, signed comparison operator**, stored with the expected
  value, its unit and the exact criteria revision.
- The **complete human-readable interpretation** is shown to the approver
  before signing.
- The operator and value **must be consistent with the approved requirement**.
  An AI may not invent or silently change their meaning.
- **Exact equality first.** Bounds and ranges only after dedicated validation
  and negative tests.
- **Unsupported, contradictory or ambiguous** interpretations stay
  Unverified, never automatically Failed or Passed.
- The **wording checks stay as an additional conservative safeguard**, not as
  the authority for what a requirement means.
- The approval experience **asks the customer to confirm an ambiguous
  interpretation before execution**, and does not guess.
- A **separately approved page-rendering time**, distinct from the settling
  time after a write. Running out of time alone never makes a failure; with
  no approved time and no reliably observable state, the outcome is
  Unverified.
- Any way to let leave-time script be ignored must be **explicitly approved,
  narrowly scoped, and fail closed** whenever ignoring activity could
  invalidate the check. It must not be a general way to ignore application
  activity.
- **Backward compatibility** is preserved.

And, on the first draft of this note (23 November 2026):

- **Clarification, not override.** The customer may clarify wording that is
  genuinely harmless. An actual contradiction in meaning cannot be
  overridden: a requirement that states a bound or a negation is never
  treated as an equality because someone confirmed a warning. If the
  intended meaning changes, that takes a **new approved revision of the
  criteria**. The engine validates every permitted clarification
  independently; a general approval checkbox is not enough.
- **The page-rendering time** may be up to 60 seconds, set and explicitly
  approved per binding, with a separate limit for the run as a whole. Running
  out of it is Unverified, unless a separately supported and approved
  requirement about a deadline can be verified (none is supported here).
- **Leave-time setting: deferred.** The investigation stays documented. No
  unreliable mechanism is introduced; where reliable verification is not
  possible the outcome is Unverified.
- **The synthetic shop** may have a separate exact-equality demonstration
  fixture. Its complete requirement and expected outcome are shown to the
  owner for approval before it is used as an authoritative example. The
  original business requirements are not modified to suit the engine.
- **The pre-run Review & Confirm Requirements workflow is preserved.** The
  AI identifies material uncertainty before execution and groups the
  clarification questions for the customer.
- The priority is one complete approved requirement demonstrated correctly,
  not more kinds of verification.

## What changes in a binding

```
Binding (version 2): every field of version 1, and
  formatVersion          2
  comparison             what is asserted of the observation   (see Comparison)
  affirmed               the approver's own statement of the comparison (see Affirmation)
  governing              spans: what the approver marked as saying something about
                         the value, besides the block the quote stands in; and
                         nothingElse: the approver's word that nothing else does
                         (see Stages, 3b)
  confirmations          what the approver was asked and confirmed (see Confirmations)
  safeguardVersion       which list of wordings the questions came from
  drawing                within: how long a page may take to show a value
                         after it has loaded, in whole seconds, 1 to 60
  templateVersion        which wording of the interpretation was rendered
  interpretationSha256   the hash of the exact text shown to the approver
  after                  OPTIONAL, only on a check carried out after an
                         approved journey: bindingId, bindingSha256 (the
                         journey's binding, of the same set) and affirmed:
                         "journey-establishes-state"
```

Nothing has a default, and nothing is optional but `after`. A version 2
binding without one of the other fields is malformed.

**`after` (since 4 December 2026; the design of a read after an approved
journey, Option F, stage 1).** A binding with `after` is a check carried out
only after the named journey, in the browser that journey ran in. The field
is strict: those three members and nothing else. It is hashed as one member
more, the last, `["after", bindingId, bindingSha256, affirmed]`, so that a
binding without it is encoded and hashed exactly as before the field
existed, and no binding without it is encoded as one with it. Its text gains
a section, AFTER A JOURNEY (between STEPS and SETUP), that names the journey
by its id and its binding's full hash and carries the approver's word about
the association; its SETUP says it has none of its own. The words of that
affirmation are handed out by `wordsAsked` as `association`, only for such a
binding.

`TEMPLATE_VERSION` stays 1: the new words are rendered only for a binding
with `after`, which every earlier engine and approval kit refuses by its
shape, so no text an earlier engine could render changes. A test pins every
file of vectors to its bytes (test/remote-read-after-journey.test.ts).

The rules, each refused and never repaired:

- *Of the check by itself* (`bindingV2Problems`): a fresh-browser setup
  only; steps that open and see, nothing that types or presses; no
  background request; an error answer tolerated only for `GET` or `HEAD`;
  it does not name itself. The rule that every binding sees a value before
  its observation holds for it too, until the owner decides otherwise.
- *Of the set* (`afterJourneySetProblems`, asked by the check of the signed
  statements once a set's hash is found to be the one signed, and again where
  a run holds its sets): the journey is a binding of the same set at the hash
  named; it is no check after a journey itself; it has a fixture, a write
  after its first `see`, and the check's language and time zone; the two pass
  `pairProblems` (check-rules.ts: the check's reading is seen by the journey
  with another value at its last sight before the journey's write, and not
  after it; neither's value is a condition of the other, in any unit; the
  journey types none of the values the check reads; the check does not see the
  place of the journey's observation, nor read it: its observation is not that
  place); and no more than one check names one journey. A set that breaks one is
  refused with its statement.
- *At run time*: carried out only with its journey, in the journey's browser
  context, after the journey's record is made, and only if the gate of
  READ-AFTER-JOURNEY.md section c lets it through; otherwise it is `unverified`
  with the gate's reason, and never failed. Handed to the runner by itself, it
  is refused `unverified` `binding-refused` before the browser is asked for.
  The journey's own record is the same with or without it, except where what
  the check sent is not accounted for: that stays on the journey too.

### Comparison

```
Comparison
  operator           "equals"
```

- **In version 2 the operator is `equals`. Any other name is malformed.**
  There are no reserved names. A further operator is a new format version,
  with its own interpretation template, its own rules for what a
  contradiction is, its own negative suite and its own review. Nothing that
  is not `equals` can be signed before its meaning exists.
- An approver's wish for a bound ("this should be at least 100") is recorded
  by the control plane outside any signed binding. It reaches no engine.
- The operator stands beside what it compares, all in one signed binding:
  `expected` (the value, by position in the quote), the observation's `unit`
  and `valueKind`, and `snapshotSha256` (the revision of the text).
- `equals` means what the runner does today: the number read, by the strict
  grammar of its unit, is the expected number in that unit's one spelling.
  No rounding, no tolerance, no conversion between units. For an amount the
  currency sign or code shown is **not** compared. Every `see` is the same
  kind of equality; a `see` that does not match is a condition not met,
  never a failure.

### The interpretation

The approver must see, before signing, everything the engine will do and
assert. That text is **not written by anyone**. It is rendered from the
binding's fields by a fixed template. For `equals` it reads, in outline:

> **Requirement.** "After one purchase the balance is 100." (criteria
> revision `3f2a…`, shown in full on request)
>
> **What is checked.** After the steps below, the page at `/account` must
> show **exactly 100**, a plain number, in the element with test id
> `balance`. The value is taken from the requirement here: "…the balance is
> **[100]**." Any other number shown there on every reading is a failure of
> this requirement. The currency shown, if any, is not checked.
>
> **Steps.** (one line each, with every value; a value that is not from the
> requirement is marked "not from the criteria text")
>
> **Setup.** (the fixture's method, path and body in full, or "a new browser
> with nothing stored")
>
> **What is not counted or is tolerated.** (every `background` request and
> every `tolerated` answer, or "nothing")
>
> **How the browser is set.** (language, time zone)
>
> **Times.** "A page may take up to 2 seconds after loading to show its
> value. A number still shown then is taken as the page's value: a page that
> shows a number first and corrects it later than that can be reported as
> failed. The application may take up to 5 seconds to show a write. The
> value is read 3 times."
>
> **What you confirmed.** (each confirmation, with the text that raised it)

Rules:

- **The rendering covers every field of the version 2 hash sequence.** A
  test takes each field in turn, changes it, and requires the rendered text
  to change. Nothing is cut short or abbreviated, the revision hash aside,
  which is available in full. This is what stops a model that drafts a
  binding from changing how a check is judged through a field nobody looks
  at (a write listed as `background`, an error listed as `tolerated`).
  The one field it cannot cover is its own hash.
- **What is rendered is one plain text**: UTF-8, line feeds, no markup. The
  screen displays that text. It holds, besides the fields: the fixed words
  of the affirmation; the fixed words of every question that was asked, each
  with the text that raised it; and what the approver is shown around the
  quote (the block it stands in, the heading above, the header and earlier
  rows of its table, the adjoining lines of its sentence). The engine has
  the criteria text and renders all of it.
- **The hash of that text is in the binding** (`interpretationSha256`), so
  it is signed. The engine renders the text again and **refuses the binding
  if the hash differs**. So the control plane and the engine cannot render
  differently without it being seen. The control plane's renderer must pass
  the engine's test vectors.
- **`templateVersion` is signed too.** The wording of the template will be
  corrected over time. A binding made under another template version than
  the engine's is refused with a fixed reason of its own, so that "made
  under an older wording, renew it" can be told from "rendered wrongly".
  **A change of the template ends every existing approval**, as a change of
  the criteria text does; that is stated to whoever changes it. The
  template's exact text, with vectors, is written out in the stage that
  implements it.
- **Numbers are rendered from the signed decimal string**, never through any
  formatting that depends on a language setting. The **sign** and the
  **unit** are stated in words ("minus 5"; "5 in whole currency units,
  written with two decimals").
- **The place the value was taken from is marked in the quote**, for the
  final value and for every `see` value taken from the quote, so that "3" in
  "After 3 purchases the balance is 100" is not approved as the balance.
- **The quote and what stands around it are shown as separate blocks**,
  never run into the sentence, so that text inside a quote cannot pass for
  the end of it. Any character outside printable ASCII in a locator, a typed
  value or a line of context is also shown in escaped form. **A line of
  context that holds characters that are not seen refuses the binding**, as
  the quote does.

### Affirmation

The wording safeguard asks questions only where its list finds something,
and the list misses wordings. So that the approver is asked about the
comparison **every time**, and not only when a word happens to be listed:

```
affirmed           "equals-not-bound-not-change"
```

One fixed value, which the control plane may store only as the result of
the approver's own act on a question that is asked on every binding, never
filled in from a draft: *"The requirement says the value is exactly N. It
does not say at least N, at most N, about N, or that something changes by
N, or that it is N only under a condition that the steps do not make true.
If this is wrong, a page that shows another permitted value will be
reported as failed."* A binding without it is malformed.

**The engine cannot tell whether anyone was asked.** The field records that
the control plane says so, as the signature records that the control plane
says someone approved. What gives it content is that its words are part of
the rendered text whose hash is signed. It lets nothing through: every rule
below applies whether or not it is there.

### Confirmations

Some things about a quote are neither contradictions nor certain. Version 1
refuses all of them, which is safe and leaves few real criteria bindable.
Version 2 separates three cases. The engine works all of them out itself,
from the criteria text and the binding.

**Unsupported.** The unit cannot spell the value. Refused, as today.

**Contradictory: refused, and nothing overrides it.** No confirmation, no
affirmation and no setting makes a requirement that states a bound, a
negation, a change or a possibility into an equality. If what was meant is
an equality, the remedy is a **new approved revision of the criteria text**
that says so; the binding is then for that revision. Otherwise it waits for
a format version whose operator says what the text says.

**Ambiguous: a question the approver is asked**, singly, in fixed words,
with the text that raised it shown and the consequence of a wrong answer
stated.

Which is which, by the kind of wording and where it stands:

| What the safeguard finds | In the quote | In a line that introduces the quote's list, or in any row above it in its table | In the heading above |
| --- | --- | --- | --- |
| A bound, a comparison, a range, an approximation, a symbol | **refused** | **refused** | **refused** |
| A negation, or a sign written as a word | **refused** | **refused** | **refused** |
| A verb of change or a share ("increases", "adds", "doubles", "reduced", a percentage) | **refused** | **refused** | question `heading-not-about-value` |
| A hedge ("may", "might", "could", "usually", "typically", "sometimes", "optionally", "default") | **refused** | **refused** | question `heading-not-about-value` |
| "by", "plus", "another", "extra", "additional" directly before a number taken from the quote (the expected value, or a `see` value; only space or a currency sign between), or "plus" directly after it | **refused** | n/a | n/a |
| Otherwise a bare "by", "per", "each", "every", "plus", "times", "another", "extra", "additional" | question `not-a-rate` | question `not-a-rate` | question `not-a-rate` |
| "otherwise" (its condition is in another sentence) | **refused** | **refused** | question `heading-not-about-value` |
| "if" | question `condition-established` | question `condition-established` | question `condition-established` |

- **A bound or a negation in the heading refuses**, although the engine
  cannot tell "Maximum balances" from "Limits and balances". Under the
  first, a line "Gold: 100" states a bound, and the owner's decision is that
  no confirmation makes a bound into an equality. By the owner's answer
  (below) this cell stays the strict one for the first version: nothing under such a heading can be
  bound, and the remedy is a new revision of the criteria with another
  heading. A verb
  of change or a hedge in a heading stays a question: the owner's rule names
  bounds and negations, and a heading such as "Default settings" is seldom
  about the value; it is asked, never passed over in silence.
- **A refusal anywhere wins.** Otherwise every question at every place is
  asked: a word in the quote and another in the heading are two questions.
- The rows name kinds, with examples. **The stage that implements this
  writes out which row every alternative of the safeguard's lists belongs
  to** ("half", "twice", "gains", "loses", "grows", "drops" and "raises"
  among the verbs of change), **with a test that none is left out.**
- **A hit has one place.** It is the leftmost, longest match of its kind
  that overlaps no other; its place is the span of the snapshot's text that
  the match was rewritten from. The safeguard matches on a copy of the text
  in one case, without marks of emphasis and with space collapsed; the
  mapping back is part of the definition and is tested, as it is for the
  reader of quoted numbers.

And for where the quote begins and ends:

- If the quote may begin or end in the middle of a sentence, the engine
  applies the "in the quote" column to **the adjoining lines up to where
  the sentence ends**. Going outwards from the quote, that is up to and
  including the first line that ends a sentence with punctuation, and up to
  but not including an empty line, a heading, a line that begins an item, or
  the start or end of the text (the runner's own tests). Anything there that
  the table refuses, refuses; so do unseen characters and letters outside
  the English alphabet, as in the quote; so do more adjoining lines than the
  quote itself may hold, since the approver must be shown all of them.
  Otherwise the approver is asked `whole-statement`, with those lines
  shown.

The questions, in the fixed words the approver sees:

| Code | Question |
| --- | --- |
| `not-a-rate` | "The marked word does not make N an amount per something or added to something: N is the value that is shown. If this is wrong, a correct page can be reported as failed." |
| `condition-established` | "The steps of this check (shown) make the marked condition true. If they do not, a correct page can be reported as failed." |
| `heading-not-about-value` | "The marked heading does not make N a change or something that holds only sometimes. If it does, a correct page can be reported as failed." |
| `whole-statement` | "The marked lines are the whole statement about N; the lines shown around them do not change what it says. If they do, a correct page can be reported as failed." |

```
Confirmations      a list, sorted by start, end, code; no duplicates
  code               one of those above (three since stage 3b: see Stages)
  start, end         where the text that raised the question stands, as
                     offsets into the snapshot's text
```

Rules:

- **The signed list must equal the engine's own list of questions exactly**:
  the same codes at the same places, no more and no fewer. A question with
  no confirmation refuses the binding, so the control plane cannot skip one.
  A confirmation with no question refuses it too, so a binding cannot carry
  every code as a blanket. Confirming one "by" does not confirm another.
- **`safeguardVersion` is signed.** The list of wordings will change. A
  binding made under another version of the list than the engine's is
  refused with a fixed reason: its approver was not asked what this engine
  would ask. Changing the list is therefore a deliberate, versioned act
  that makes existing approvals need renewal.
- The runner's safeguard reports fewer kinds today than this table has, and
  one undivided answer for what stands above a quote. Version 2 needs its hits singly, each with its kind and its
  place; **which words it knows does not change** in this design.
- A confirmation changes **only** whether the binding is carried out. It
  never changes what is compared, and never turns an outcome into another.
- The codes and the table are part of the format version.

**This is clarification, not a checkbox.** Each permitted clarification is
one named question about one marked place in the text, and the engine
checks, independently and from the text, that exactly those questions arose
at exactly those places. The affirmation above is asked as well, on every
binding; it is not what lets a binding with a warning through, and it
overrides nothing.

A wrong answer to a question gives a check that compares the wrong thing.
That is a person's judgement recorded and signed, which is where the owner's
decisions put it; it is listed under the residual risks.

### Drawing

`drawing.within` is the approver's statement of how long a page of this
application may take, **after its load event**, to show the value it is
going to show. It is not `settling.within`, which is how long the
application may take to show a write.

For every reading (a `see`, a final reading, the held reading):

1. The page is opened and brought to rest as today. **If it is not at rest
   by the end of the drawing time, the reading is not clean.**
2. From then to the end of the drawing time the value is sampled, one
   sample after another. **A sample is a full reading under all the rules**
   (one element, displayed, legible, a number by the strict grammar), which
   takes a moment itself. A sample that finds the element missing, not
   displayed or not a number is recorded as such and the sampling goes on;
   a sample that stops for any other reason ends the check with that
   reason.
3. **The last sample begins no earlier than the end of the drawing time,
   counted from the load event. The reading is the number of that sample.
   It is clean only if that sample, and every sample begun within the
   engine's fixed moment before it, of which there is at least one, are that
   same number.** Earlier samples that differ are allowed and recorded.
   Something that is not a number never counts as the same.
   *As built (stage 4, first part).* The rule above, as written, with
   these particulars:
   - The page is brought to rest once, when it is opened. **A sample does
     not wait for the page**: it reads what is shown, whether or not the
     page has a request under way. (As first built, a sample waited for
     rest; two reviews showed that this left to the page how long the
     engine looked away, and it was taken out.)
   - Samples begin a tenth of a second apart; the moment is four tenths of
     a second; and the engine may go three tenths of a second without a read.
   - **A sample does no more than it must (approved by the owner on 11 December
     2026, "with the existing verification rules and timing requirements
     preserved").**
     On a page that is sampled, the element is scrolled to at its first sample,
     not at every sample; the debugging session and the engine's own world in
     the page are made once and kept from one sample to the next, and made
     again when the page's main frame navigates or the world is found gone; and
     where the locator's one element is still the node at the place it was
     found at the sample before, it is not found again from its box (the
     browser library is not asked for the box, nor the browser for what lies at
     its centre). What proves the element displayed is asked at every sample,
     as before, of the element at that place: it has a box of non-zero size, is
     visible and not made unseen, its centre and every letter of its text lie
     in the viewport, and the browser's own hit test at its centre and at three
     places across every letter finds the element or its text. Measured on the
     synthetic shop's checkout journey behind the checkpoint, six runs on each
     engine, as the median and the largest time one sample took: idle, 53 and
     135 ms before, 20 and 149 ms after; on two cores with two busy loops, 81
     and 217 ms before, 34 and 215 ms after; with four, 142 and 348 ms before,
     55 and 312 ms after. The longest the engine went without a read, against
     the three tenths allowed: 161, 235 and 290 ms before; 151, 202 and 175 ms
     after. No time of the rule is changed. (Measured before the change in the
     next item, which adds work only to a sample whose first look does not
     find the element displayed.)
   - **Still one look at the element per sample** (as built, after the review
     of that change). Before it, every sample began by scrolling to the
     element where that was needed, and then looked at it once. A sample that
     does not scroll first looks at the element; if that look finds it
     displayed, the scroll would have changed nothing, and the look is the
     sample. If it does not, the element is scrolled to then, as every sample
     began before, and the engine asks the browser where the visual viewport
     lies in the document just before and just after. If the view did not
     move, the scroll would not have moved it before either: the look is the
     sample, and the element was not displayed at it. If the view moved, that
     look was taken where no sample before looked; the sample is the one look
     taken after the scroll, as every sample was taken before, and the element
     is found from its box then and at the next sample. Never more than one
     look after the first. So an element that is covered, of no size, hidden
     or no longer laid out where it is in view is not displayed at the sample
     that finds it so, and that sample is not looked at again; and one the page
     scrolls or moves out of view is scrolled to and read as it was at every
     sample before. (Where only a box inside the page scrolls, and not the
     view, the look stands as not displayed: the unverified way.)
   - **A page can keep the browser itself busy, and the engine reads through
     the page's own thread, so the page decides when the engine can read.**
     (The third review showed three ways to a clean reading through that.)
     So the rule asks, besides what is written above, that the engine kept
     reading. What counts is when the text itself was read (the instants
     just before and after the element is asked for it), not when a sample
     began or was over, since a sample does more than read the text. The
     reading rests on every sample whose text had been read within the
     moment before the last read began, or since; each is the same number;
     the first had been read no more than three tenths of a second into the
     moment; from the beginning of each read to the end of the next is no
     more than three tenths of a second; one of them, other than the last,
     had been read by the end of the time; and the last read began no more
     than three tenths of a second after the end. In the hold, every sample
     must be the number of its first reading, and three tenths of a second
     from the beginning of one read to the end of the next gives no
     verdict; that is counted from the last read of the hold's own first
     reading, so that what a page does between its reading and its hold is
     within the hold. (A review of the change below found that stretch left
     uncounted: a page could show another number there for a second and a
     half.) (The fourth review found that, counted from the ends of
     samples, the engine could go about twice as long without reading the
     text; that is what counting the reads themselves closes.)
   - **The limit that remains, stated plainly (owner's decision, 29
     November 2026: the strictest practical sampling rule within this
     architecture, with the limit documented).** Sampling proves what was
     observed at particular times, not what remained visible between
     readings. A clean reading says: at every time the engine read the
     value over the moment, at most three tenths of a second apart, it was
     this number. It does not say the number was displayed without
     interruption, and nothing the engine reports may say so. What a page
     shows for less than three tenths of a second between two reads is not
     seen, and a page that keeps the browser busy in bursts shorter than
     that chooses the instants at which it is read. An application that
     does that to show one number to the engine and another to a person is
     falsifying what it shows, which the engine does not claim to detect
     (the threat model of TRUSTED-BINDING.md). An honest page is read as
     what it shows, or is not read: a page with one long task of its own of
     a fifth of a second or more near the end of its time or in the hold,
     or one that moves the value on the page as it is being read, can end
     with no verdict. Reading what the browser
     painted instead of the page's text would be a separate and larger
     piece of work, not decided on.
   - On a slow or loaded worker a sample can take longer than the engine may
     go without a read, and then every reading ends not drawn in time: the
     safe direction, and the page is not at fault. Measured: a sample takes
     40 to 170 ms on an idle machine (72 at the middle), and with sixteen
     busy processes on four cores up to 290.
   - **A page that asks its application again by itself** (every second,
     say) has a read under way much of the time, and a page closed with a
     read under way ends the check as not at rest. So, once a reading has
     been made, a page that has sent anything since it came to rest, or has
     something under way, is given a short time (a second and a half at
     the most) for what is under way, or the next thing it sends, to be
     answered; then it is closed. **Nothing is read in that time: the
     reading was made at its time and is not later for it**, and what the
     page sends is seen and counted as at any other time. A page that sends
     nothing by itself is not kept. (Approved by the owner, 29 November
     2026, on condition that it never extends the drawing time or weakens
     the rules of the network.) **What this changes besides:** a read of the
     page's own that is under way at its last sample and is answered within
     that time no longer ends the check, whatever its answer then does to
     the page; before, such a page ended as not at rest. Nothing is claimed
     of a page after its last read, as of any reading. And the page's script
     runs for that much longer: a write it sends then reaches the
     application and ends the check, as a write nobody approved does at any
     other time. A page that sent one thing after it came to rest and
     nothing more is kept the whole time, on every page. What remains: a page that asks again more
     often than it can be at rest for three tenths of a second is never at
     rest when opened, and cannot be read; and a read that takes longer
     than the time given still ends the check as not at rest.
   - A page whose own read is still under way when the engine closes it
     ends the check as not at rest, as before, whatever was read.
   - The samples themselves are not kept in the record; the record holds
     each reading's value or the reason it was not clean.

What follows, and what does not:

- A reading that is not clean never counts towards `verified` or `failed`.
  Its reason is `not-drawn-in-time`, except where the last sample, at the
  end of the time, found no number at all: then it says what that sample
  found (`element-missing`, `element-not-displayed`,
  `reading-not-a-number`); and except where every sample found the element
  displayed and the expected number, no look in the reading found it not
  displayed (a sample looked at again after scrolling moved the view
  included), the first sample began early enough in the drawing time that
  samples taken on time would have met the rule, and the rule failed only
  because the engine's reads were too far apart, one took too long, or the
  last began too late: then it is `sampled-too-seldom` (the reason approved
  by the owner on 11 December 2026). A page that keeps the browser busy can cause
  that as well as a busy machine can. A sample in which the browser gave an error, or
  did not place the element within two seconds, is also reported as an
  element that is not displayed, so on a machine under load that reason
  can stand for a page the engine could not keep reading. (A browser that
  does not answer at all ends the check at its limit, as `time-ran-out`.)
  All five are treated alike. A `see` after a write treats it as it treats a
  value that has not arrived: tried again until the settling time has
  passed. A try that has begun is finished, and at least one is made, so
  with a settling time shorter than the drawing time there is exactly one.
- A page that shows a placeholder and then its value within the drawing
  time is read as its value.
- **A number that is still shown at the end of the drawing time is taken as
  the page's value, whatever the page does later.** A placeholder that is a
  number and stays for longer than the approved time is read as the value on
  every page, and such a check can end `failed`; if the placeholder happens
  to be the expected number, `verified`. The drawing time does not remove
  this limit of the runner; it gives it its own approved number, and the
  approval screen says so in those words. So the true statement is:
  **running out of the drawing time without a stable number can only end a
  check as unverified; a stable number at its end is evidence, as the
  approver said it would be.**
- **The held reading stays.** It is one page, kept open from its opening
  until the later of (its load, plus the drawing time, plus the settling
  time) and (the last write, plus the settling time). It is sampled
  throughout, to a last sample that begins at its end. (As built, the hold
  has its own rule, which is the stricter: every sample is the number of
  its first reading, and the engine never goes more than three tenths of a
  second without a read.) A sample in the hold that is another number, or not a number,
  gives no verdict. A verdict needs the same number at its first clean reading and at
  its end. This is longer than today's hold, never shorter.
- A `failed` needs everything it needs today, on readings that are all
  clean.
- The engine's interval and moment are constants of the engine. They decide
  only when a value counts as stable, never an outcome by themselves.
- **There is no default and no fallback.** A version 1 binding has no
  drawing time; see "Backward compatibility".

Bounds and cost. The drawing time is 1 to 60 seconds, set and approved per
binding. Every reading takes at least that long, so a check with three
conditions and three final readings and a drawing time of two seconds takes
about fourteen seconds longer than today, plus the longer hold; with sixty
seconds, most of ten minutes. **The run has its own limit, separate from
any binding's times.** The engine's time limit for a check includes the
drawing time of every reading, and a binding whose worst case exceeds what
the run allows is refused when it is approved, not left to run out of time.
That is per binding: a set whose checks together exceed the run's limit
ends its later checks as `time-ran-out`, which is unverified.
The approval screen warns when a drafted drawing time is the minimum.

A requirement that itself states a deadline ("the balance is shown within 2
seconds") is not what the drawing time is for. That is another kind of
comparison, which version 2 does not have: such a requirement cannot be
bound, and stays Unverified.

## Leaving: not part of version 2

Today: if any frame of a page the engine closes has a listener for
`pagehide`, `unload`, `visibilitychange` or `freeze`, the engine keeps it
from running and the check ends `leave-script-suppressed`. **That stays the
rule, for version 2 as for version 1.** Version 2 has no field about it.

**Chromium's `unload` deprecation (3 December 2026).** From Chromium 158/159
(Playwright 1.65), Chromium refuses `unload` listeners by default
(`DeprecateUnload`). It registers none, so none is found where listeners are
asked for, and it only reports "unload is not allowed in this document". A page
with an `unload` beacon then ended *verified* (found by the engine's own test
when Playwright was moved to 1.65.2). Two changes keep the rule:

- The isolated browser is started with `DeprecateUnload` disabled, added to
  the browser library's own `--disable-features` list
  (`isolated-confined.mjs`), so `unload` listeners are registered, seen and run
  on leaving as before. The leave tests of the protected browser cover a beacon
  sent on `unload`.
- In any other browser, the browser's report that it refused an `unload`
  listener counts as such a listener (`check.ts`): the check ends
  `leave-script-suppressed`. A page can print that text itself, which only
  takes its own verdict away.

Playwright 1.65 also reports a request still in flight as failed once its frame
loads a new document or is removed (independent review of the move, finding
M1). Every path that reaches leaves the check unverified, never verified.

The first draft of this note proposed approving exact named requests that a
page may send when hidden, observed by hiding the page while it is still
open. The independent review tried it, and the result is recorded here so
that it is not tried again without cause:

- **No way was found to make a page really hidden** (a real window manager
  and a browser profile kept between runs were not tried) in the engine's
  browser
  (headless, the newer headless, and with a window): bringing another page
  to the front, activating another tab, switching focus emulation off,
  setting the page's lifecycle state to frozen, minimising or moving the
  window, idle and screen overrides. `document.visibilityState` stayed
  `visible` and no listener ran. An event made by script runs the listeners,
  but the page can tell.
- **Really leaving a page runs `pagehide` first, while the page is still
  visible, then `visibilitychange`** (measured). So hiding, even if it
  worked, would not run a `pagehide` listener, which statistics scripts
  commonly register as well; nor, it is expected though it was not measured,
  a `freeze` listener.
- What a page sends as it is really left is seen neither by the browser
  library nor by the browser's own debugging interface. **It is seen by a
  forwarding proxy that the engine owns** (measured for a page that is
  closed, against a plain `http` target only). That is another mechanism (watch
  the real leaving, not an imitation of it). It would have to end the
  encrypted connection for an `https` target, and does not know which page
  sent what.

By the owner's decision the setting is **deferred**: it does not hold up
the main work, and no unreliable mechanism is introduced.

Consequences:

- Applications with a leave-time listener stay uncheckable under version 2:
  they end Unverified.
  That is a cost, stated here and in `docs/check-runner.md`.
- If the owner wants this pursued, it is **a separate design for a later
  format version**, starting from the proxy, and it needs at least: requests
  limited to POST, to a path that no step, fixture or `background` entry of
  the binding uses; few entries, each sent at most once per leaving; the
  observed list produced and recorded by the engine and never by a model; a
  plain statement that what a listener writes to the browser's storage is
  not seen; and its own security review. Whether a listed request changes
  what a check reads would still rest on the approver's word, which may not
  be narrow enough for the owner's rule. That is the question to answer
  first.
- **Not approved, and not to be added without the owner:** any setting that
  lets a check go on although leave-time listeners were kept from running.

## The wording safeguard in version 2

- It is the runner's present check. Which words it knows is unchanged here;
  it reports its hits singly, with kind and place.
- Its hits no longer decide what a binding means. Per the table above a hit
  refuses, or is a question that must have been confirmed at that place.
- It has a version, which is signed.
- It may be narrowed later (it refuses "add" and dates, and refuses
  or raises a question for every ordinary heading with a listed word in it), but only as
  a new safeguard version, with its own review. Until then it stays as wide
  as it is.
- The runner's doc keeps saying what it does not see.

## The approval experience (requirements, not a design of screens)

These bind the control plane and the dashboard (stage 5 of RPAI-33). None of
it exists.

**It is part of the pre-run Review & Confirm Requirements workflow**, which
this design preserves: before anything is executed, the AI identifies what
is materially uncertain about the requirements and puts the clarification
questions to the customer in groups. For bindings that means:

- The AI may **raise** uncertainty and may **group** questions (by
  requirement, by kind) so that they can be reviewed together. Grouping is
  how they are presented; each question is still answered by itself.
- The engine's own questions (the table above) are always among them. The
  AI can add questions and can hold a binding back; it can never remove,
  merge or pre-answer one of the engine's.
- **A question the AI raises is marked as the AI's.** It is shown apart
  from the engine's questions and never beside the interpretation; it is not
  part of the rendered text or of the signed binding; and its answer is
  never a confirmation. It can lead only to a binding being held back or to
  a new revision of the criteria, never to an approval.
- Nothing is executed for a binding until its questions are answered. An
  unanswered question leaves the requirement Unverified.

1. **The interpretation is shown in full before signing**, as rendered: the
   requirement, what is checked, every step, the setup, what is not counted
   or tolerated, how the browser is set, the times in words, the
   confirmations. It is the text whose hash is signed, and nothing else is
   shown in its place.
2. **The quote is shown in its place**: the whole block of lines it stands
   in, the nearest heading, for a row of a table its header, and a note if
   the same line occurs elsewhere in the text. Shown as blocks, never
   inline.
3. **The affirmation is asked on every binding**, and **every question is
   asked singly**, in its fixed words, with the text that raised it marked
   and the consequence stated. Nothing is pre-answered, from a draft or
   otherwise, and there is no "confirm all". (The one exception is the
   re-approval of bindings that are genuinely unchanged, item 7: there
   nothing new is asked, because nothing that was answered has changed.)
4. **A contradiction cannot be confirmed away.** The screen says why the
   binding cannot be approved and what would change that.
5. **A draft made by a model is marked as a draft.** Approving it is the
   same act as approving one written by hand. Nothing a model wrote is shown
   as explanation beside the interpretation.
6. **Nothing is approved in bulk** but what the next item allows. One
   binding, one interpretation, one act of signing.
7. **Re-approval** after a change of the criteria text, of the safeguard
   version or of the template version shows what differs from the binding
   approved before. **Each binding is rendered again, under the template and
   safeguard versions in force and against the new revision.** It is
   genuinely unchanged only if that text, its questions and their places
   included, is the same as what was approved in everything but the
   revision; a question that a newer safeguard would raise, or a heading
   that has changed, makes it changed. Bindings that are genuinely unchanged
   may be approved again together, by one explicit act, with an itemised
   review (each listed with its interpretation). Where a binding differs in
   anything else, every question is asked again for it.
8. **What is not covered is shown**: the criteria text with the bound
   sentences marked, and beside each sentence that is not bound, why not, if
   the engine knows.
9. **A record is kept, and must be**: per approval, who and when; each
   question with the hash of the exact text shown and its answer; the
   template and safeguard versions; who drafted the binding, and whether
   the draft came from a model; for a re-approval, that it was one, and
   whether it was one of several approved by one act. A
   result carries, per outcome, the operator, the confirmations and the
   times it rested on, and a verdict that rests on confirmations is marked
   as such wherever it is shown.
10. Who may approve is as in version 1: the role that may approve criteria.
    A person may draft a binding and approve it, as two distinct recorded
    acts; an enterprise may require another person by policy. **An AI agent
    cannot approve**, whatever role it acts under.

## Backward compatibility

- **The signed statement is unchanged**: the same lines in the same
  sequence, the same first line. `bindingFormatVersion` may now be `2`. A
  set is of one format version; a statement names it.
- **The hashes.** Version 2 has its own first members
  (`releaseproof-bindings-v2` for a set, `releaseproof-binding-v2` for one
  binding) and its own field sequence, which covers every new field.
  Confirmations are hashed in their one sequence. A version 1 set hashes
  exactly as today. A version 2 binding cannot be presented under a version
  1 statement or the reverse: the hashes differ, and the engine checks the
  version of every binding against its statement.
- **Vectors**, written with the implementation: two bindings that differ
  only in one confirmation, only in the drawing time, only in the
  safeguard version, only in the template version, only in the
  interpretation hash; the same content as version 1 and as version 2; a set
  in two input sequences; and the refusals (a duplicate or unsorted
  confirmation, an unknown code, any operator but `equals`, a missing
  affirmation, each version under the other's statement).
- **Version 1 can never take part in a trusted verdict.** Enforced in three
  places, each of which holds by itself:
  - *Engine:* from the stage that carries version 2 out (stage 4), a version
    1 binding is not carried out at all: nothing is sent to the application,
    its outcome is unverified with a fixed reason, and it counts among the
    bindings of the run. A run with a version 1 binding therefore cannot be
    `passed`. Until that stage the runner carries version 1 out as today,
    for its own tests, and nothing uses it.
  - *Server:* the constraint that will one day allow `verdictsTrusted: true`
    allows it only if every stored set of the run is version 2.
  - *Control plane:* no version 1 statement is issued for a project with
    trust enabled, and a version 2 binding is never derived from a version 1
    approval: every new field is approved afresh.
- **The request format and the criteria approval are not touched.** A run
  with no binding statement runs as today.
- **`after`** is refused by every engine and approval kit built before it, as
  a key it does not know: a check carried out after a journey is never taken
  for one to be carried out by itself. The kits built before it are kept as
  their exact bytes in test/vectors/kits-without-after/, and a test holds that
  each refuses one.
- **The result format** gains the new reasons below only with the result
  format version that stage 6 of RPAI-33 introduces. Until then no result
  of a run carries them. (The runner's own record of a check does. Since
  that result format exists, a run that is given signed sets reports them.)
- An engine that knows only version 1 refuses a version 2 statement as
  malformed (it takes the versions it is given, and is given version 1
  alone), which is the right failure. Since stage 3a the words of that
  refusal name the version field in another way than before; what is
  refused is the same.

## Reasons

Two are added to the fixed list, both unverified, neither able to become a
verdict:

| Reason | When |
| --- | --- |
| `not-drawn-in-time` | No number had stayed to the end of the drawing time: the last sample found a number that had not stayed, or the engine could not keep reading while some sample found another number or none, or the page was already past its drawing time when the reading began |
| `sampled-too-seldom` | (Added on 11 December 2026.) Every sample found the element displayed and the expected number, and no look in the reading found it not displayed, from early enough in the drawing time, but the engine could not read it often enough to say it stayed |
| `version-1-not-carried-out` | The binding is of format version 1: nothing is asked of the application |

(An earlier draft of this document called the second
`binding-version-untrusted`. The name in the code is the one above.) A
reading whose last sample found no number keeps the reason it already had:
`element-missing`, `element-not-displayed` or `reading-not-a-number`.

A binding that is refused (a missing or surplus confirmation, another
safeguard or template version, an interpretation hash that does not match,
a contradiction) ends `binding-refused` with a fixed sentence, as refusals
do today.

The table of outcomes in `docs/check-runner.md` is brought into line in the
stage that changes the runner, not before.

## Threats considered

| # | Threat | Answer |
| --- | --- | --- |
| 1 | A model drafts `equals 100` for "at least 100" and the approver signs without reading | The safeguard refuses the plain cases; the affirmation is asked every time in words that name the alternative and the consequence; the rest is the approver's signature. Residual risk 1 |
| 2 | A model drafts a field nobody looks at (`background`, `tolerated`, a fixture body) to change how the check is judged | The rendering covers every hashed field, and a test holds that |
| 3 | The control plane renders one text and the engine another | The hash of the rendered text is signed; the engine renders again and refuses on a difference |
| 4 | The control plane shows the approver one thing and signs another on purpose | Out of scope here as in version 1: the control plane holds the key |
| 5 | The control plane skips a question, or attaches every code | The signed confirmations must equal the engine's questions exactly, by code and place |
| 6 | The list of wordings changes and old confirmations cover words nobody was asked about | `safeguardVersion` is signed; another version refuses |
| 7 | An operator other than `equals` is signed before its meaning exists, or carried out as an equality | Any other name is malformed in version 2 |
| 8 | A drawing time set short, so that a placeholder is read as the value | Not prevented: a stable number at the end of the approved time is taken as the value. Stated to the approver in words; minimum of one second; a warning on a drafted minimum. Residual risk 3 |
| 9 | A drawing time set long, so that a value that comes and goes is missed | The reading is the value at the end, stable over the engine's moment; every reading and both ends of the held reading must agree |
| 10 | A long drawing time used to run every check out of time | The check's limit includes it, the run has its own limit, and a binding that cannot finish within it is refused at approval |
| 11 | A version 1 binding is used for a trusted verdict | Three places, above |
| 12 | Two bindings that differ only in a new field hash alike | The field sequence covers every field; vectors and a test |
| 13 | Text shown to the approver passes for something else (a quote that imitates the end of the sentence; look-alike letters in a locator; unseen characters in the lines around a quote) | Blocks, not inline; escaped form beside anything outside printable ASCII; lines of context with unseen characters refuse the binding as the quote does |
| 14 | The wrong number of the sentence is taken as the value | Its place is marked in the quote |

## Residual risks, stated plainly

1. Whether `equals` is what the sentence means is the approver's judgement.
   The engine guarantees the value, the revision, and that the text whose
   hash is signed says "exactly"; not that it was read.
2. A confirmation is a person's answer to a question. A wrong answer gives a
   check that compares the wrong thing, and the engine reports its outcome
   as trustworthy. A verdict that rests on confirmations is marked as such.
3. A number that a page shows for longer than the approved drawing time,
   and then replaces, is taken as its value.
4. Criteria text may have been written by people other than the approver,
   or drafted by a model. A drafter chooses which sentence to quote and
   where to stop. The approver is shown the block and its heading; what a
   paragraph further up says is theirs to know.
5. The wording safeguard still misses wordings. It is not what the meaning
   rests on, and must not be described as if it were.
6. Applications with leave-time listeners cannot be checked.
7. Everything in "Residual risks" of TRUSTED-BINDING.md and in "Gates before
   activation" of `docs/check-runner.md` stands. In particular the
   legibility gate is not touched by this design. The second gate there
   (a separate drawing time) is met by this design only once it is built
   and reviewed, and its wording is corrected then.

## Stages

Each is a small pull request with independent review. None changes what a
run reports. The shape and its hash are fixed only after the things they
must cover are written.

1. This note, reviewed independently. No code.
2. Engine: the version 2 binding as a type and its field sequence; the
   interpretation template for `equals`, with vectors and the test that
   every field changes the text; the safeguard reporting its hits singly,
   with kind, place and a version, and the assignment of every alternative
   of its lists to a row of the table. Used by nothing.
   *Done in two parts.* **2a (done):** the type, the field sequence and
   the interpretation template, wording version 1
   (`packages/agent/src/remote/binding-v2.ts`; the reference text is
   `packages/agent/test/vectors/interpretation-v1.txt`). What 2a decided
   beyond this note, some of it after its independent review:
   - Text of the criteria, a locator's text and typed text each stand on a
     line of their own beginning with "> ", followed by the escaped form on
     a second line wherever the text is not plain printable ASCII or begins
     or ends with a space. A fixture's body is shown in escaped form only.
     Paths, names, methods, the language and the time zone stand inside the
     template's own lines: their shapes allow no space and no line break,
     so they cannot pass for the template's words.
   - The place a value was taken from is shown as three blocks (what stands
     before it on its line, the number, what stands after), not by marks
     put into the quote, which text of the quote could imitate.
   - **What is shown around a quote** is fixed by position, not by what the
     lines say: the headings it stands under (going up, the nearest of each
     higher level); every line directly above and directly below it up to a
     line with nothing on it (the block it stands in); and the nearest
     block above that one and the nearest below it. Each of the five may
     hold at most 600 code units, line breaks counted, or nothing is
     rendered: a long table or a long paragraph around a quote cannot be
     bound until it is shorter.
   - **What a heading is, is read simply, and the text's own label says
     so** ("as far as the engine tells a heading"): up to three spaces, one
     to six "#", a blank, and text; or the lines of a paragraph with a line
     of "=" or "-" under it, above the quote, unless a line of that
     paragraph begins an item, a row or a quotation or is set in by four
     spaces or a tab. Lines of a code fence are not looked at: a fence opens with
     three or more backticks or tildes (backticks: with no backtick after
     them on the line) and closes with a line of the same sign, at least as
     many, and nothing else; one that is never closed is no fence. A line
     with nothing on it is one with only spaces and tabs.
   - **This is not a reader of Markdown, it is not the runner's rule
     either** (the runner takes the nearest line that begins with "#",
     however it goes on), **and after three independent reviews it is left
     here.** A document can be written, and now and then is written, so
     that a line a person takes for a heading is not shown as one, or a
     line that is none is shown as one and stands in place of a heading
     further up. Such a line is still shown if it stands in the quote's
     block or in the nearest block above; otherwise the approver has the
     full revision on request. This is a residual risk of the same kind as
     number 4 below: an approver may affirm an equality under a heading
     they were not shown, and a correct page can then be reported as
     failed (never a wrong page as passed). The stage that asks the
     `heading-not-about-value` question (2b, 3) must show the line its
     question is about, whichever rule found it. If this proves too weak
     in use, the structural answer is to have the approver mark the
     headings themselves, not a better guess.
   - A quote that is not whole lines is refused by the renderer too.
   - The renderer refuses, in fixed words, what it cannot show whole.
   - Whoever displays the text must keep its spaces as they are (a fixed
     pitch, no collapsing): two spaces inside a line have no escaped form.
   - A place (of a value, of a confirmation) that cuts a character in two,
     or a text of the binding that holds half of one, is refused: the text
     must have one spelling in bytes.
   Known and left: the renderer keeps its own copies of four of the
   runner's small rules (which characters are not seen; half a surrogate
   pair; what whole lines are; how a value is spelled in its unit). Only
   the last is held against the runner's by a test. They go into one place
   when stage 4 moves the runner to version 2. Which characters count as
   not seen follows the Unicode tables of the engine's runtime: another
   renderer on other tables may refuse where the engine renders, or the
   reverse, and never renders another text.
   **2b (done):** the safeguard as a module of its own
   (`packages/agent/src/remote/safeguard.ts`), version 1. The runner's
   lists were moved there unchanged and the runner reads them from there;
   a test holds the runner's three answers against a copy of the lists as
   they stood, for every listed word and for texts put together at random.
   Every alternative is under one of seven kinds: `bound` (a bound, a
   comparison, a range, an approximation, a symbol), `negation` (a
   negation, or a sign written as a word), `change` (a verb of change or a
   share: "adds", "doubles", "half", "twice", "increases", "decreases",
   "reduces", "raises", "drops", "grows", "gains", "loses", a percentage),
   `hedge`, `rate` ("by", "plus", "per", "each", "every", "extra",
   "additional", "another", "times"), `otherwise` and `if`. Hits are
   reported singly: for each kind, from the left, the longest match at a
   place, the next looked for after it; hits of different kinds may
   overlap. A hit's place is the span of the given text its characters
   were rewritten from (case, space, marks of emphasis, apostrophes and
   dashes are read through). A text that cannot be read piece by piece to
   the same result as whole (letters put together across pieces) is not
   placed at all, and whoever asks must refuse. Left to stage 3, which has
   the binding: which place a hit stands in (the quote, an introducing
   line, a heading), and the row of the table that needs to know where a
   number taken from the quote stands ("by", "plus" and the like directly
   before it). The single hits are read by nothing yet.
3. Engine: the version 2 hashes with vectors, and the statement accepting
   either version. A version 2 binding parses and hashes and **is not
   carried out**. Negative suite: any operator but `equals`; a missing
   affirmation; a question without a confirmation and the reverse; wrong
   offsets; a duplicate; an unknown code; another safeguard or template
   version; an interpretation hash that does not match; and each cell of
   the table that refuses.
   *Done in two parts.* **3a (done):** the two hashes, with vectors
   (`releaseproof-binding-v2`, `releaseproof-bindings-v2`); a statement may
   name version 2, and a set is read, judged and hashed by the version its
   statement names; each version under the other's statement is refused;
   an engine asked for version 1 alone refuses version 2 as before. A
   version 2 binding stands only if it was made under this engine's
   template and safeguard versions and the hash it carries is the hash of
   the text this engine renders for it. Called by nothing; nothing carries
   a version 2 binding out. **3b (done, #81):** the engine's own list of
   questions for a binding, and that the confirmations signed are exactly
   that list. Built twice. The first building had the engine look for what
   governs a quote (the lines beside it, what introduces it, the headings
   above) and see through markup; three reviews each found bindings that
   stood although the table refuses them, every one from the engine
   guessing at the structure of a text or reading as written what a person
   reads as drawn. It was not merged. The second building is on **two
   rules the owner decided on 29 November 2026**, and this is what it
   does, which differs from "Confirmations" above where that section says
   the engine finds headings and introducing lines by itself:

   - **Plain text only.** A line is judged only if it reads the same
     written and drawn: letters of the English alphabet, digits, spaces,
     and `. , ; : ! ? ' " ( ) % $ £ € -`, after at most one sign at its
     beginning that makes it a heading (`#` to `######`) or an item (`-`,
     `*`, `+`), which must have text after it. No mark of emphasis or of
     code, no backslash, no bracket of a link, no table, no markup, nothing
     that stands for another character, no tab, no letter or sign from
     outside that list, no character that is not seen. Nor what is drawn,
     or read, as something else than it is written: a line of `-` alone, a
     numbered item, a line set in by four spaces, an item within an item;
     two hyphens or two full stops together, a word broken by a hyphen at
     the end of its line; and the signs `+`, `=` and `/`, which with the
     plain characters spell "plus or minus", "not equal", a fraction and a
     choice in ways the list of wordings does not know. **A text that is not plain is not judged
     at all: the binding is refused**, and the requirement can be bound
     once its text is written plainly, which is a new approved revision of
     the criteria. This refuses much ordinary writing (a curly apostrophe,
     an accented letter, a bold word); that is the price of knowing that
     what was judged is what was read.
   - **The approver marks what governs a requirement.** The engine judges
     two kinds of place and guesses at neither: the block the quote stands
     in (every line above and below it up to a line with nothing on it),
     read as one text; and each text the approver marked as governing
     (`governing.spans`: by place, at most ten, outside that block, each
     whole lines with a line with nothing on it or an end of the text on
     either side, as the quote's block is, so that a wording that runs over
     the lines of a paragraph is read whole; each no more than 600 code
     units, and the quote's block no more than 1,800). The approver also affirms (`governing.nothingElse`) that
     nothing else in the criteria text says anything about the value.
     **The engine does not look for such text by itself.** A heading that
     says "Maximum balances" and is not marked is not judged: that it does
     not govern the requirement is the approver's word, signed, and shown
     in the text they signed under "WHAT GOVERNS THIS REQUIREMENT". The
     headings and neighbouring blocks are still shown there, so that the
     approver can see what there is to mark.
   - In the quote's block and in what is marked alike: a bound, a
     negation, a change, a hedge or a condition from another sentence
     refuses; a word that can make a number a rate is asked about
     (`not-a-rate`), unless it stands directly beside a value in the
     quote's block, which refuses; a condition is asked about
     (`condition-established`). Lines of the quote's block that are not
     the quote are asked about (`whole-statement`). The code
     `heading-not-about-value` is gone: a heading is either marked, and
     judged as any marked text, or it is the approver's word that it says
     nothing of the value.
   - **A value must stand between words.** Its block is read as one line
     (a line's end is space; the sign of an item or a heading at the
     beginning of a line is left out). Going out from the value on either
     side over space, quotation marks, a sign of money and the stops of a
     sentence, the nearest thing must be a letter, or the end of the block.
     Anything else there refuses: a digit (a group of a longer number
     written with spaces, or a second number), a bracket (a negative
     amount, or a number in brackets), a hyphen (a sign), the sign of a
     share; so does a word after it that
     multiplies it ("thousand", "million", "dozen" and a few more: a short
     list, not complete). This says what may stand beside a value, not what
     may not, and it refuses some plain writing: "100 (after the first
     one)", "Step 2: 100".
   - **Two numbers joined are refused**: "to", "or" or a hyphen with no
     letter on either side of it ("2-item" is a word), with a number within
     three words of it on either side and nothing else between but space,
     stops, a sign of money, a bracket or a quotation mark ("$100 to $200",
     "100 units or 200 units", "100, or 200", "USD 100 - USD 200", "100
     pts. to 200 pts.", "100. Or 200."). A word here may be joined by
     hyphens and end in a full stop. This also refuses plain sentences in
     which "to" stands between two unrelated numbers ("adding 2 items to
     the cart shows 100"): the safe side, at a cost.
   - **A list is a block of its own** (owner's decision, 30 November
     2026). If any line of a judged text is an item, every line of it is.
     So the sign of an item never stands under a line that is not one,
     where written it reads as a minus, a plus or a times ("The balance is
     100" and under it "- twenty units") and drawn it is the mark of an
     item. A line that introduces a list, or a heading, and the list are
     two blocks, with a line with nothing on it between them; written
     without one, the requirement cannot be bound.
   - **A hyphen that touches a digit is not plain** (owner's decision, 30
     November 2026): "50-100", "USD 100-USD 200", "100-", and also "2-item
     cart", since which of a range, a sign and a word it is, is not for the
     engine to say. But for the sign of a number, a hyphen directly before
     a digit at the beginning of the text or after a space ("is -100").
   - **A criteria text that holds markup, a comment or front matter is
     refused** (owner's decision, 30 November 2026), wherever in it they
     stand and wherever the requirement stands. Such a thing can make a
     requirement far below it be drawn struck out, folded away or not at
     all, and no rule of a line can tell. Refused: a "<" directly followed
     by a letter, "/", "!" or "?" (how every tag, comment, declaration and
     instruction begins) anywhere in the text, since a comment opened inside
     an item or a quotation, and a tag opened in the middle of a line and
     never closed, reach what follows as one at the beginning of a line
     does; a first line with anything on it that begins, after any spaces
     or tabs, with "---", "+++" or "{" (the openers of front matter that
     the common site builders take); a mark at the very beginning that is not seen (U+FEFF); and a
     carriage return that is not followed by a line feed, which ends a line
     for some readers and not for this engine. A "<" that begins nothing
     ("a < b") is text. Until such things are supported, a text that holds
     one is not judged. **Not covered:** ways of folding or hiding text
     that are not Markdown's own and use no "<" (the ":::" containers of
     some site builders, a block of settings in the middle of a document
     for some converters); and a requirement inside a block of code
     (opened by a fence, closed or not), which most renderers draw with the
     same characters but with the sign of an item as a hyphen, and which
     some sites draw as a picture when the block is named as a diagram, as
     mathematics or as a map. Nor, in the requirement's own block, a pair
     of dollar signs, which some sites draw as mathematics with the spaces
     gone and the digits kept. A file saved with the mark at its beginning
     by some editors is refused until the mark is taken out.
   - **The engine never changes an approved requirement** (owner's
     decision, 30 November 2026). Every refusal here means the text must
     be written another way, and that is a new revision of the criteria,
     approved as any other. Nothing rewrites, normalises or repairs a text.
   - Both new fields are hashed and are in the text the approver signs.
     The wording version of that text is still 1: no version 2 approval
     has been stored or signed outside this engine's tests.
   - **A limit that remains.** The list of wordings is English and is not
     complete (residual risk 5): conditions other than "if" ("when",
     "once", "after", "provided"), many hedges ("should", "normally",
     "expected"), approximations ("close to", "in excess of"), changes
     ("rises", "becomes", "credited"), rates ("a month", "monthly", "out
     of"), words that multiply beyond the short list, and ways of joining
     two numbers other than "to", "or" and a hyphen ("and", "through", a
     comma alone) stand with no question. Each is an addition to the list
     under a new safeguard version; none is added here. The approver's
     affirmation is what stands against them until then.

   *How this stage came to these rules.* Rebuilt on the two rules of 29
   November, it had no high finding at its first review; each of the next
   three found one or two, every one in a rule added to answer the review
   before, of the kind that lists what may not stand in a plain text. The
   three rules of 30 November say what a plain text is instead, and took
   the place of two of those lists (an item under a line; a hyphen against
   a letter between two numbers).

   Until 3b is merged a version 2 set that stands is not one whose wording
   has been looked at.
4. **4a (done, after six reviews: the first three and the fifth each found
   a high-severity way to a reading that should not have been clean, all
   fixed; the fourth and the sixth found none; see "As built" under
   "Drawing"):** the runner carries out a version 2 binding handed to it
   directly, with the drawing time in every reading and the held reading as
   defined here, and refuses one that is not whole or whose text is not the
   text this engine renders. Version 1 is carried out as before, except
   that the runner now holds what it is handed to the whole shape of the
   version it names before carrying any of it out: what names neither version,
   or is not whole, is refused where it was once carried out as far as it
   went, or made the runner throw. The reason `not-drawn-in-time` is in the
   runner's list of reasons; no result format carries it yet. Nothing
   hands the runner a version 2 binding from a signed set: that waits for
   3b. A page that is not at rest within the engine's own limit for rest
   (ten seconds) still ends as not at rest, not as not drawn in time; with a
   drawing time above ten seconds that limit, not the drawing time, is what
   ends such a reading. Not done: refusing at approval a binding whose worst
   case exceeds what a run allows (stage 5), and the new reason in the
   result format (stage 6 of RPAI-33). **4b (done):** a signed set of version 2
   that stands may be handed to the runner, and **version 1 is no longer
   carried out**: for a binding of the first format the runner asks
   nothing of the application and returns a record that says so
   (`version-1-not-carried-out`), and the count of a run's approved checks
   takes of such a binding only that record, so a run that holds one
   cannot come to "every check verified". The runner's own suite, the
   suite of the protected path and both demonstrations carry out bindings
   of the second format. Two things were learned in moving them:
   a reading that is not clean because its last sample found no number at
   all now says what it found (no such element, one not displayed, text
   that is not a number), where it said only that the page had not drawn
   in time; and **on a worker that carries out many checks at once,
   readings stop being clean** (measured on four cores with a drawing time
   of one second: none of 77 at six checks at once, 2 of 77 at eight, 10
   of 63 at twelve), which ends checks as not drawn in time: the safe
   direction, and a limit on how many checks a worker may run side by
   side that whoever builds the worker must respect. The whole of stage 4 as designed:
   Engine: version 2 carried out, with the drawing time in every reading
   and the held reading as defined here; the runner's whole suite moved to
   version 2 bindings; version 1 no longer carried out. Negative suite for
   the drawing time: a placeholder within and beyond the time; a value that
   never settles; a value that agrees, changes and changes back; something
   that is not a number; a page not at rest by the end; the limit; a failure
   that still needs every clean reading.
5. Dashboard and control plane: the approval experience above (with stage 5
   of RPAI-33), whose renderer passes the engine's vectors.

   *First part (done, #84): the approval kit.* The rules for what an
   approver is asked and shown (the plain-text rules, the safeguard, the
   questions, the template) are some thousand lines, and a second writing of
   them in the dashboard would differ from the first sooner or later. A
   difference is safe (the engine renders every binding again and refuses
   one whose text or confirmations are not its own) but it would make
   approvals that cannot be used. So the control plane is not asked to write
   a renderer. It is handed the engine's:
   `packages/agent/src/remote/approval-kit.ts` names what is handed on and
   holds no code of its own; `scripts/build-approval-kit.mts` builds it into
   one file that reaches for nothing but the schema library and a hash; and
   `test/vectors/approval-t1-s1.json` (named by template and safeguard
   version; once merged it is not written again) holds, for a set of
   drafts, the questions or the refusals, the rendered text, its hash and
   the binding's hash. The engine's tests hold the vectors to the engine to
   the byte, the built file to the vectors, and the built file to a hash
   (`test/vectors/approval-kit-v1.sha256`). The hash changes when a rule
   changes, and also when the builder does (esbuild, held to one exact
   version for that reason): whoever sees it change finds out which, and
   the dashboard takes the new file. The tests hold exactly which names the
   kit hands on, and that the built file reaches for nothing but the schema
   library and a function that hashes. By those two, and by the hash, the
   kit gives no verdict, signs and verifies nothing and reads no key, and no source file of the engine
   uses it. The dashboard, for its part, is to check its copy against the
   pinned hash and run the vectors against it with its own copy of the
   schema library, which is how "the control plane's renderer must pass the
   engine's vectors" (above) is to be met; nothing in this repository can
   hold the dashboard to it. What neither the kit nor a second
   renderer covers is how the dashboard draws the text on a screen (white
   space, fonts): that is for the screens' own stage.
   What remains of this stage is in the dashboard: carrying the file, the
   screens, and (with stage 5 of RPAI-33) what is stored and signed.

   *The words asked (in review).* `wordsAsked` hands out the fixed words of
   the two affirmations and of each question for a binding's value. They are
   the sentences the template writes into the text that is approved, and a
   test holds that, for every vector that is asked and not refused, each
   stands in that text in its place;
   so a screen asks in the engine's words without reading them back out of
   the text. And `questionsOf` refuses, in words of its own, a text that
   raises more questions than a binding can carry confirmations of (40).
   Before, such a text was asked about and could then never stand as a
   binding; no binding that stood before is refused now, so the safeguard
   version is unchanged.

**Format version 2 is not final until stage 4 has been reviewed.** No
version 2 approval is stored before that, so that no field is fixed before
the rule it serves exists.

## The synthetic shop demonstration

By the owner's instruction: the shop's original business requirements are
**not rewritten to fit the parser**, and what the engine cannot support
stays Unverified.

- **Before the fixture is used as an authoritative example, its complete
  requirement text and the expected outcome of each statement are shown to
  the owner for approval.**
- The demonstration uses a **fixture of exact-equality statements** about
  the shop. It is **its own criteria snapshot**, named as a demonstration
  fixture in its id and wherever it is shown, and approved separately. It is
  written from the shop's requirements, not from what the shop happens to
  show.
- **Every original criterion that is not itself bound is listed Unverified**,
  with the engine's reason. A fixture statement may be noted beside an
  original criterion as "related, in the judgement of (a named person) on (a
  date)". It never gives the original criterion another status and never
  counts towards it.
- The headline of the report reads, in these terms: "**Fixture: n of N
  statements verified. Original criteria: 0 of M verified.**" The second
  number stays nought for as long as no original criterion is bound.
- Trusted verdicts stay disabled; the run reports `verdictsTrusted: false`,
  and the demonstration says what it would take for that to change.

## The owner's answers to the open questions (23 November 2026)

The first version of this note ended with four questions. The answers:

1. **The cells of the table: conservative for the first version.** A heading
   or other context that may contradict an equality must not silently become
   an equality check, so the table stands as written, with a bound or a
   negation in a heading refusing. Refusals that prove unnecessarily broad
   are revisited separately, as a new safeguard version with its own review.
2. **Drafting and approving.** An authorised user may draft a binding and
   approve it, through two distinct acts that are each recorded. An
   enterprise may, by policy, require that the approver is another person
   than the drafter. **An AI agent cannot approve.**
3. **Re-approval.** Bindings that are genuinely unchanged may be approved
   again together, by one explicit act, with an itemised review (each
   binding listed with its interpretation) and with every check of snapshot,
   template and safeguard version made for each. "Genuinely unchanged" is as
   defined above: the rendered text differs in nothing but the revision.
   This is the one exception to "nothing is approved in bulk".
4. **How long a confirmation stands.** A confirmation holds for the exact
   criteria revision, binding and environment it was given for, until one of
   them changes materially, it is revoked, or a policy's time limit ends it.
   A scheduled run that changes nothing does not need approval again. The
   "maximum age of a durable approval" of TRUSTED-BINDING.md is that time
   limit of the policy, and nothing besides.

Still to be settled, with the stage that implements each: what "environment"
names exactly (the target's origin at least); the policy's time limit; and
how the two-person rule is expressed.

## What the first review found, and what changed

An independent security review of the first draft (23 November 2026) found
it fit to implement with changes. Its blockers and what was done:

| Finding | Change |
| --- | --- |
| Reserved operators could be signed before their meaning existed | Any operator but `equals` is malformed; a new operator is a new format version |
| The approver was not shown every field the engine acts on | The rendering covers every hashed field, with a test; the setup, what is not counted or tolerated, the browser's setting and the confirmations are named |
| Contradictions in the text were classed as ambiguous and could be confirmed away | The table: by kind of wording and by place, with the adjoining lines of a sentence checked by the engine |
| The held reading was in effect removed, and two claims about the drawing time were false | The held reading is defined and is longer than today's; the limit (a stable number at the end of the time is taken as the value) is stated in the rule, the threats, the risks and the approver's text |

And of its other findings: the hash of the rendered text is signed; a
confirmation names its place and the safeguard has a signed version; the
drawing rule is one rule (the value at the end, stable over the engine's
moment); where version 1 is kept out of trust is named in three places; the
hashes' first members, sequences and vectors are listed; the affirmation is
asked on every binding; the audit record is required; the synthetic shop's
original criteria stay Unverified whatever the fixture shows; leaving is
taken out of version 2 with the experiment's result recorded.
