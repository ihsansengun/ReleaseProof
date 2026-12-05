# Precondition support: a general safeguard (design, approved)

Status: **approved to proceed** by the owner, 3 December 2026 (evening): "Approve proceeding with the general
precondition-provenance design in #112. Each required precondition must be supported by approved setup actions,
signed configuration or independent runtime evidence. Do not invent preconditions for read-only checks that
require no special initial state." Building it is staged below; each stage is independently reviewed. The
dashboard's specific refusals (`borrowed.ts`) stay until the structural rule replaces them after that review.

Open point 1 **decided** by the owner, 5 December 2026: option A, `approved-setup-state` (see "The open points that
remain"). The engine's side is built: the basis is on the closed list, and `preconditionsSettled` in `check-rules.ts`,
handed on in the approval kit, checks what a person records. The dashboard's side is stage 2.

A flagged precondition seen after setup actions **decided** by the owner, 5 December 2026 (second set): option (a),
`follows-from-steps` refused for a flagged value (see "A flagged value: only the requirement's own words"). Built in
the engine with `approved-setup-state` (#135).

## The rule it serves

The owner, 3 December 2026: "every precondition must be independently supported by approved setup actions or
permitted runtime evidence. Another requirement's expected answer alone is not proof that a precondition
holds." And: keep the specific refusals of the rejected shop and dogfooding checks; no blanket, product-wide ban
on checks that reference other observations; do not break legitimate existing checks.

A **precondition** here is a `see` step of a check (binding format 2): before the check reads its value, it must
see a reading show a stated value, or it says nothing about the requirement (never a failure).

## What goes wrong today

A check's precondition value can come from three places (`ConditionValueSource`, draft/propose.ts): the quoted
line itself, another line of the criteria text, or the proposer (`literal`). A value the proposer states is
already kept apart for a person (`needsConditionValue`, 2 December 2026). But a value taken from **another line**
stands as an ordinary proposal (`CONDITION_VALUES_THAT_STAND = ["quote", "line"]`), and the engine's rules
proposer takes every condition that way: for statement A it reads A's element after seeing B's element show B's
figure, and for B the reverse. Nothing in the check establishes that B's figure is what the application holds:
it is B's expected answer, used as proof that a precondition of A holds. That is exactly what the rule forbids,
and it is what the owner rejected for the two shop checks and dogfooding statements 1 and 2.

## The safeguard: every precondition records one basis, from a closed list

(Revised after an independent review of the first draft, which found that it refused a legitimate shop journey
and let the reciprocal pattern back in through "witnessed" readings.)

Every `see` step of a check must have **one basis**, from this closed list. "Line N of the criteria text" is not
on the list, and cannot be.

| Basis | What it means | Who settles it |
| --- | --- | --- |
| `witnessed` | The reading is seen **after** an approved write of the check, with a value other than the one it was seen with **before** that write (the engine's witness windows in `checkProblems`), and the value before is itself supported (a `fixture-start`, an earlier `witnessed`, or a basis the approver recorded). It supports only the value after the write. | Worked out in code. |
| `fixture-start` (a **synthetic starting state**) | The reading is seen after the check's setup, which is a fixture **action the owner approves as a journey item**, and **before any write the check declares** (an `act` step that expects one write): runtime evidence of the state that fixture created, as far as the check's declared writes go. An `act` that declares no write, or a request the binding lists as background, may still come before it (see "The open points that remain"). It is never evidence that the application did anything for its users. | Worked out in code. |
| `follows-from-steps` | The value is fixed by what named approved steps of the check do (how many things were added or paid), not by a rule of the application that a statement states (for the blanket journey: "one product, one blanket" is fixed by steps 5 and 6, the one add-to-cart, and step 11, the one payment; a welcome bonus of 100 is not: that is the application's rule, which a statement states). The named steps come before the value's step, none is a `see`, and at least one is a write (an `act` that expects one write). **Never for a flagged value** (the owner, 5 December 2026, option (a)). | The approver records it, naming the steps. |
| `own-quote-condition` | The quoted statement itself states the value as a **starting condition** ("a first paid order" → one paid order), not as another answer it expects: only where the requirement's own words state it. The words are the quote's own, at their place in it, whole words (none begins or ends inside a word or a character, or with a space or a sign), with a letter (a figure alone states no condition), and do not take in the value the check expects. For a flagged value, the only basis a person can record. | The approver records it, with the words of the quote that state the condition. Code checks where the words are, not what they mean. |
| `approved-setup-state` (the owner, 5 December 2026) | The value is what named approved **setup steps** of the check leave: each a write (an `act` that expects one write) that comes before the check's first `see`. Only for a value seen `after-setup-actions`, and **never for a flagged value**. The approver confirms the value as written in the step. It is not a synthetic starting state, not a journey result, and not evidence that the application did anything for its users; the engine still sees the value at every run before the check relies on it. | The approver records it, naming the setup steps and confirming the value. |
| `signed-configuration` | A value from signed configuration. | Later, when there is any: until then it is refused. |

**When a basis worked out in code is not enough.** A value that **equals a figure another line of the criteria
text states, or the check's own expected value**, is flagged (a comparison of numbers, as the dashboard's
`borrowed.ts` already makes; matches on 0 and 1 will be common, which is why it is a flag and not a refusal).
Each value is compared as an amount in the unit of its own reading, as the engine's `holdsValue` takes money:
2499 read in hundredths equals a stated 24.99, and 24.99 read in units a stated 2499 (a figure of the text carries
no unit, so either count of it may be meant, and a flag too many is the safe side). The check's own expected
value carries the unit of its observation: it is met by the same figure in whatever units (2499 hundredths and
2499.00 units), and by the same amount where both are money (2499 hundredths and 24.99 units; not 2499.00 units
and 24.99 units). A plain number is a count, no amount: it meets the expected value only as the same figure (a
count of 1 is not 100 hundredths).
For a flagged precondition, `witnessed` and `fixture-start` do not settle it by themselves, and neither
`approved-setup-state` nor `follows-from-steps` can be recorded for it: the one basis a person can record is
`own-quote-condition`, where the quote itself states the value as a starting condition, and the page shows which
line's figure it equals. Where the quote does not state it, the check stays out and the statement Unverified (see
"Approved setup state does not settle a flagged value" and "A flagged value: only the requirement's own words").
This is what keeps code, and what named steps do, from settling a witnessed pair (welcome 0 → 100 seen before
reading purchase points, and the reverse) and a mirror element (a balance going 0 → 100 as a precondition of the
100-point check, which would turn a real failure into "unverified"). What it does not do is judge the words a
person records: see "The reciprocal pair and the mirror, as they stand".

**What the flag cannot catch.** A value derived from figures (a balance 0 → 229, which is 100 + 129) matches no stated figure, so a witness settles it. It can only turn a real failure into "unverified", never into a pass, and its literal value already went through a person (a literal never stands as a proposal). The page says so under such a step: "a witnessed value that depends on what this check reads can hide a failure as Unverified".
The same holds for what a person records for an unflagged value. Setup steps can do what a journey does, paying
included: a starting balance of 229 seen after setup steps that pay is not flagged, so `approved-setup-state` (or
`follows-from-steps`) is offered for it, and a person may confirm it. That too can only hide a failure as
Unverified, never make a pass: the engine sees the value at every run, and where it is not shown the check says
nothing. The words under an offered `approved-setup-state` say so: "Setup steps can do what a journey does, paying
included, and a value worked out from figures (229, which is 100 and 129) equals no figure the text states, so
nothing flags it: an approved setup state that depends on what this check reads can hide a failure as Unverified."

**Known limits of the reader of figures.** Figures are read as written, each by itself (`statedFigures` in
`check-rules.ts`): a number at the start of a line is read like any other, since a list's number and a figure that
a hard wrap puts there ("...points numbering" / "129. They are...") look the same. Some spellings are not read as
the figure they state: European thousands ("1.250" is read as 1.25) and grouping by spaces, Indian grouping
("1,00,000"), a decimal comma ("24,99" is read as 24 and 99, "1.234,56" as 1.234 and 56), number words joined by a dash other than a hyphen ("twenty–nine"), digits and words together
("2 thousand"), ordinals, fractions, words of other languages, and numerals that are not decimal digits (CJK and
Roman numerals, superscripts, circled digits). These are not patched spelling by spelling (the owner's ruling):
the structural rule covers them. A missed figure is not flagged, but that settles nothing by itself: a step is
settled in code only by `witnessed` or `fixture-start`, a value with neither waits for a person's recorded basis,
and a missed figure on a witnessed or fixture-start value can do only what "What the flag cannot catch" says:
turn a real failure into Unverified, never into a pass.

**Not a basis, and never enough:** another statement's expected answer; a value a page merely shows with
nothing claimed about it; a fixture's free-text description in the application's manifest (the manifest is
the application's, approved by nobody: DRAFTED-CHECKS.md, REQUIREMENT-AUTHORITY.md). The owner approves the
setup **action**; the state it produces is then observed, not taken from its description.

**The rule, in code:** a check is shown for approval only if every precondition has a basis that settles it, or
the approver is asked for one; it is approved only when every precondition has one, recorded with the approval
(as the journey items are), checked again by the database trigger and the backend's re-check at start, and at
import. A precondition with no basis keeps the check out, with the reason in words; the statement stays
Unverified; nothing is invented to fill the gap. An approval made before the bases existed (the shop journeys
approved so far) records none: it is refused at start, with the reason, until the check is approved again.

**Three kinds of state, told apart** (the owner, 3 December 2026: "Distinguish fixture-created state, approved
setup actions and state produced by the actual customer journey."). Every `see` step also says where it stands
(`seenAt` in `preconditionBases`, with the writes before it):

- `starting-state`: before any write the check declares. After a fixture, the state that fixture created:
  `fixture-start`, labelled a synthetic starting state. Without a fixture, nothing is worked out for it.
- `after-setup-actions`: after writes that come before the check's first `see` (signing in, adding an item), and
  before the check's first write after that. What it shows may have been produced by those approved actions, so it
  is not a synthetic starting state, and code does not settle it: a person records a basis. Where the value is not
  flagged, `approved-setup-state` is offered: **approved setup state**, a value the person confirms as what named
  setup steps leave.
- `after-journey-actions`: after a write that follows the check's first `see`: state the journey produced,
  `witnessed` where the same reading is seen to change across that write. Every `see` of a check carried out after a
  journey (a read, `after`) is here too: it is seen in the journey's browser once the journey has done every one of
  its steps, so what it shows is a result of the journey's actions, never a starting state, whatever the read's own
  steps (it declares no write of its own). Only `own-quote-condition` can be recorded for it.

(A check cannot hold both of the first two, by the definitions alone: if any `see` comes before every write, the
first one does, so no write comes before the check's first `see`, and there are no setup actions in this sense.)

The three stay apart in the engine's types and in the words an approver is shown: `seenAt` says where a step
stands; `fixture-start` (worked out in code) is offered only at `starting-state`, `approved-setup-state` (recorded by a
person) only at `after-setup-actions`, and `witnessed` (worked out in code) is always `after-journey-actions`. A value
the journey produced is never approved setup state (refused: "approved-setup-state is recorded only for a value seen
after the setup actions ..."), and approved setup state is never called a synthetic starting state or a result of the
journey. The words for an offered `approved-setup-state` say so: "Approved setup state is a value a person confirms as
what named approved setup steps leave. It is not a synthetic starting state, not a result of the journey, and not
evidence that the application did anything for its users."

**What a fixture can set up.** The engine's runner calls the fixture outside any browser, then opens a browser with
nothing stored (`check.ts`, step 1 and 2): a fixture can set state up in the application, but cannot sign a browser
in or fill its cart. So a journey that must sign in sees its starting values only after its sign-in, a declared
write, and they are never `fixture-start`. Under the cutoff as approved, **every journey that needs a signed-in
browser** has its starting values `after-setup-actions`, and open point 1 (decided: `approved-setup-state`) governs
all of them, not only how the shop's two are written. A starting state is `fixture-start` only where a page shows it
without signing in (the vectors' journeys "without sign-in": a public page after a fixture that sets the state up,
and a guest's purchase in one write).

## Approved setup state does not settle a flagged value

`approved-setup-state` is **refused outright** for a flagged value (the engine's problem: "approved-setup-state does
not settle a flagged value: one equal to a figure another line states, the check's own expected value or another
figure of its own quote"), and it is not offered for one. Why a refusal, and not a choice with a warning:

- What a person confirms setup steps leave is open-ended: the setup steps are whatever writes the journey approves
  before its first `see` (signing in, adding to the cart, and in another journey a payment). Confirmed for a value
  equal to **another line's figure**, it is another requirement's expected answer standing as a precondition: the
  reciprocal pattern the owner rejected (3 December 2026: "Another requirement's expected answer alone is not proof
  that a precondition holds"; the shop checks and dogfooding statements 1 and 2). The decision says: "Do not
  reintroduce reciprocal preconditions."
- For the check's **own expected value**, it is the mirror element, which turns a real failure into Unverified. For
  **another figure of its own quote**, it is the circularity within one statement (see "What else it changes").
- When this was decided, `follows-from-steps` and `own-quote-condition` still settled a flagged value. The owner's
  decision on option (a), the same day, took `follows-from-steps` away from one too (next section): only
  `own-quote-condition` remains.
- One basis per step, recorded with the approval: a stored record that settles nothing would read as a reason it is
  not.

The earlier ruling that an unrelated figure (a heading's number, a version label) "only flags, it never refuses a
check by itself" still holds for the check: a flag takes `approved-setup-state` and `follows-from-steps` away from
that step only. The cost is plain: a starting 0 flagged by an unrelated figure elsewhere in the text (a heading
"Release 0") can be settled only by `own-quote-condition`, where the quote states it as a starting condition, or the
check stays out and the statement Unverified (the safe side). The vectors hold such a case.

## A flagged value: only the requirement's own words

The owner, 5 December 2026 (second set): "Approve option (a). Refuse follows-from-steps for a flagged precondition
observed after setup actions. Keep own-quote-condition available only where the check's own approved requirement
explicitly establishes that starting condition. Preserve the existing reciprocal-precondition refusals. Relabelling a
condition must not bypass the restriction. Accept the conservative limitation that some legitimate conditions may
remain Unverified when their independent basis cannot be established." And: "Since neither option affects the current
shop journeys, keep the change narrowly scoped."

The question it settles: the review of #135 found that `follows-from-steps` settled a flagged value seen after setup
actions, so that the reciprocal pair and the mirror element were accepted with steps named for them, though this
document said they stayed refused.

As built (#135):

- `follows-from-steps` is refused for a flagged value ("follows-from-steps does not settle a flagged value: what named
  steps do is no basis for a value equal to a figure another line states, the check's own expected value or another
  figure of its own quote"), and not offered for one. **Under any label:** `follows-from-steps` must name a write
  before its step, so every step it could settle is seen after setup actions, whether `seenAt` says after the setup
  actions or after the journey's. Moving a sight past one more write turns `after-setup-actions` into
  `after-journey-actions`; the refusal does not depend on which.
- `approved-setup-state` stays refused for a flagged value, and only at `after-setup-actions`. A read after a journey
  is `after-journey-actions` (its sight is the journey's result), so neither can be recorded for it.
- `signed-configuration` settles nothing while there is none; `witnessed` and `fixture-start` never settle a flagged
  value; a witness whose root is refused stays unsettled.
- `own-quote-condition` is what remains for a flagged value, and only as a structural check: the words are whole words
  of the check's own quote, at their place, with a letter, apart from the value the check expects, and the criteria
  text is the revision the check is for (by its hash). The words offered under such a step say: "Only the
  requirement's own words can settle step N: where the quote itself states this starting condition, an approver
  records those words; where it does not, the check stays out and the statement Unverified." No spelling-based or
  stop-word rule is added (the owner's ruling of 3 December 2026 on spelling-based patches). Whether the words state
  the condition is not checked by code: as built, it rests on the approver's word. The owner accepted that for now
  (5 December 2026), with the trust limitation stated: point 3 of "The open points that remain".
- Some legitimate conditions stay Unverified, as the owner accepted: where an unrelated figure flags a starting value
  (a heading "Release 0" and a starting 0 seen after signing in), `approved-setup-state` and `follows-from-steps` are
  gone for it, and unless the quote's own words state that starting condition, there is nothing an approver can
  rightly record, and the check stays out. The engine still offers `own-quote-condition` there (it cannot tell), and
  the vectors pin the case.

### The reciprocal pair and the mirror, as they stand

The engine refuses `follows-from-steps` and `approved-setup-state` for their flagged values, and code settles none of
them. It still takes `own-quote-condition` for them: any whole words of the check's own quote with a letter, apart
from the value it expects, such as "A first paid order" or "An order" for the reciprocal pair and the mirror, "An
order of the Wool Throw Blanket alone" for a check that takes another statement's answer as setup state, and "The"
for dogfooding statement 1 (a starting-state check, where `follows-from-steps` never applied). One word ("A") would do
as well. The vectors pin each of these as taken, and "The" for dogfooding statement 8, whose condition (6, which no
line states) is not flagged at all. Code checks where the words are, not what they mean, so these rest on the
approver's word that the words state the starting condition: for a statement that `borrowed.ts` does not list, a
reciprocal-pair or mirror precondition is settled by recording one whole word of its quote. That is why the
dashboard's specific refusals (`borrowed.ts`) stay, as the owner said: "Preserve the existing reciprocal-precondition
refusals." They cannot be retired while this holds. The owner accepted the approver's word here for now, with the
trust limitation stated (point 3 of "The open points that remain").

## The shop journeys under this rule

The shop's three journeys (welcome bonus, blanket, and the checkout journey READ-AFTER-JOURNEY.md proposes) sign in
at step 4 and add to the cart at step 6, both writes, before their first `see`; each pays once after its starting
values. The vectors (`precondition-bases-v1.json`, `precondition-recorded-v1.json`) hold them as the engine works them
out.

- `paid-orders-count` 0 and the points credited 0 (steps 7 and 8; the checkout journey sees three such values, steps 7
  to 9), seen after the fixture and after signing in and adding to the cart, before paying: `after-setup-actions`,
  not `fixture-start` (the stricter cutoff the owner approved). Matching no figure of another line (the statements
  state 100 and 129) and not the check's own (100, 129), they are not flagged, and code settles none of them. **The
  approver records `approved-setup-state` for each, naming steps 4 and 6 and confirming 0.** (For the welcome
  journey's paid orders, `own-quote-condition` with "A first paid order" fits as well; the vectors hold both.)
- `paid-orders-count` 1 after paying: `witnessed` (0 before), and it waits on the basis recorded for step 7: it is
  settled once that basis holds, and not before.
- The blanket check's `latest-order-line-count` 1 and `latest-order-quantity-wool-throw-blanket` 1, after paying
  (steps 13 and 14): `after-journey-actions`, not on the page before a paid order, so neither `witnessed` nor
  `fixture-start`, and not approved setup state (a journey result). The approver records `follows-from-steps` (the
  add-to-cart, step 6, and the payment, step 11) or `own-quote-condition` ("An order of the Wool Throw Blanket
  alone"). The checkout journey's line count and quantity (steps 14 and 15) likewise, `follows-from-steps`.
- With those recorded, each of the three is settled (`preconditionsSettled`); with any starting value left out, or
  nothing recorded (an approval made before the bases existed), none is.
- A journey that needs no sign-in, whose starting values a public page shows after the fixture, sees them before
  any write: `fixture-start`, settled in code, and so is a witnessed value that follows from them unless it is
  flagged (the vectors show it, with a reciprocal pair, a mirror element and several witness windows). The shop's
  journeys cannot be written that way: the runner cannot sign a browser in from a fixture.
- Under option (a) nothing changes for the three: none of their values is flagged, and the bases offered for each
  step are as before (the vectors hold them).
- The reciprocal pair and the mirror element: approved setup state settles their starting 0s, and neither it nor
  `follows-from-steps` can be recorded for the 129 or the balance of 100 seen after paying (flagged). Only
  `own-quote-condition` can, on the approver's word ("The reciprocal pair and the mirror, as they stand"); the
  dashboard's refusals of these checks stay.

## What a person records, and how it is checked

A person records one basis for each `see` step that `preconditionBases` says a person must record (`personMustRecord`),
chosen from the bases it offers for that step (`offered`), and nothing for any other step. The recorded shape, stored
with the approval as a list (`RecordedBasis` in `check-rules.ts`; steps counted from 1, as the approver is shown them;
exactly these fields):

```ts
type RecordedBasis =
  | { step: number; basis: "follows-from-steps"; steps: number[] }
  | { step: number; basis: "own-quote-condition"; words: { start: number; end: number; text: string } }
  | { step: number; basis: "approved-setup-state"; steps: number[]; value: string }
  | { step: number; basis: "signed-configuration" };
```

Named steps are listed once each, lowest first, at most 100 of them. The words of `own-quote-condition` are given by
their place in the quote (from its first character, as the binding's `expected` gives the value's place) and as
written there; they are whole words (each end on a word boundary: a letter, a combining mark or a digit of any
script inside, none just outside, read as whole characters), with a letter, apart from the value the check expects.
`approved-setup-state` names setup steps (each a write before the check's first `see`) and confirms the value exactly
as the step states it. `follows-from-steps` names steps before the value, none a `see`, at least one a write.

`preconditionsSettled(binding, criteria, recorded)` is pure: it reads what was recorded from whatever it is (nothing
is taken for granted, and nothing thrown), and gives for each `see` step whether it is settled (`code`, `recorded`, or
`witnessed` from a recorded value) and what is wrong, in fixed words (`RECORDED_BASIS_PROBLEMS`), and `settled` only
when every precondition is settled and nothing is wrong. `signed-configuration` is refused while there is none.
The criteria text must be the revision the binding is for (its hash is the binding's `snapshotSha256`): against
another text, nothing recorded is worked out and the answer is not settled (`otherText`). At most 100 bases are read;
a longer list is refused whole (`tooMany`).
`witnessed` and `fixture-start` are not recorded by a person. Each basis `preconditionBases` offers for a step is
one this function takes for it, and no other (a test holds the two to each other for every vector).

**A recorded basis is a reason to rely on a value, never the value.** The engine's runner reads every `see` step at
every run (`check.ts`): where the reading does not show the value, it is read again until the settling time after the
last write, and then the run stops with `condition-not-met` and takes no final reading. The outcome is Unverified,
never a pass and never a failure. A read after a journey is carried out only once the journey has carried out every
step in the same run, its `see` steps included. Nothing in the runner reads a recorded basis, so no path relies on a
recorded value without seeing it (checked for this change; pinned by `remote-check.test.ts`, "a condition that is not
met is a precondition unmet: unverified, never failed").

## What else it changes, and does not

- **Drafting:** `"line"` leaves `CONDITION_VALUES_THAT_STAND` (draft/propose.ts), so a draft whose condition is
  another line's figure goes to the existing `needsConditionValue` list, for a person, instead of standing as a
  proposal. The rules proposer's read-only drafts all go there. A read-only check can still be approved, with a
  recorded basis (`own-quote-condition` most often). A condition taken from the check's own quote is not
  automatically a basis either: the same statement's other expected answer ("2 verified and 1 unverified") is
  the same circularity within one statement, so it too needs the approver's `own-quote-condition`.
- **The engine's vectors** stay valid bindings: the rule applies where checks are proposed, shown, approved and
  started, not to the binding format (`FORMAT_2.problems`) or the issuer. The engine's runner does not enforce
  it; while the dashboard is the only way to approve, that is enough. Another control plane would have to apply
  it too.
- **The specific refusals** stay (dashboard `borrowed.ts`: the shop statements, dogfooding statements 1, 2, 8), and
  cannot be retired while `own-quote-condition` takes whole words such as "The" or "An order" for a flagged value on
  the approver's word ("The reciprocal pair and the mirror, as they stand").

## Stages

1. **Engine:** in `check-rules.ts` (engine #110), a pure `preconditionBases(binding, criteria)` giving, for
   each `see` step, the bases worked out in code and any flag (which line's figure, or the check's own value),
   with words; handed on in the approval kit (rebuilt, new pinned hash). `"line"` out of
   `CONDITION_VALUES_THAT_STAND`. Vectors for each case: the shop journeys, a witnessed reciprocal pair, a mirror
   element, a read-only check, a quote's own second answer. Then, for open point 1 (5 December 2026):
   `approved-setup-state` on the closed list, `offered` per step, and a pure `preconditionsSettled(binding, criteria,
   recorded)` checking what a person records, handed on in the approval kit (rebuilt, new pinned hash), with
   vectors of what is recorded (`precondition-recorded-v1.json`).
2. **Dashboard:** under each verification item, its basis in words (`preconditionBases`'s `words`, as the engine
   gives them). Where a person must record one (`personMustRecord`), a choice among the bases offered for that step
   (`offered`), and no other: naming steps for `follows-from-steps`; naming setup steps (of `writesBefore`) and
   confirming the value as written for `approved-setup-state`; the quote's words, by their place, whole words with a
   letter, for `own-quote-condition` (for a flagged value the only choice, with the engine's words that only the
   requirement's own words can settle it, and that otherwise the check stays out). The choices are stored with the approval as a `RecordedBasis[]` (in the approval's answers,
   as the journey items are), as the approver gave them, and held to `preconditionsSettled` from the approval kit
   at its pinned hash, not reimplemented: when the approval is recorded (refused unless `settled`), at import, and
   by the backend's re-check at start, each refusal in the engine's fixed words. The database trigger checks what it
   can of the structure (a list of records of exactly those fields); the meaning is the function's. An approval with
   no list (the shop journeys approved so far) is refused at start until the check is approved again. `borrowed.ts`
   stays until the structural rule replaces it after review.

## The open point, settled

The owner, 3 December 2026: "Do not invent preconditions for read-only checks that require no special initial
state." A read-only check with no `see` step needs no basis and is given no precondition. A precondition a check
does have needs a basis from the closed list, as any other.

Also settled the same day: figures written as words or in other numeral characters are read consistently where
their meaning matters, by one reader of figures used for the flag, not by spelling-based patches; and an
unrelated figure (a heading's number, a version label, a date) only flags, it never refuses a check by itself.

## The fixture-start cutoff, settled

The owner, 3 December 2026 (night), on #115: "Approve the stricter fixture-start cutoff and the 'synthetic starting
state' label. Distinguish fixture-created state, approved setup actions and state produced by the actual customer
journey. Do not claim that fixture-created state proves customer-facing functionality worked. Preserve legitimate
approved setup journeys and independently observed preconditions."

As built: `fixture-start` only for a value seen after a fixture and before any write the check declares, in words
that call it a synthetic starting state and say it is not evidence that the application did anything for a
customer. A value seen after the setup actions is `after-setup-actions` and needs a person's basis. `witnessed` (an
independently observed precondition) is unchanged.

## The open points that remain

Points 1 and 3 are settled; point 2 is the owner's. Code still settles nothing for a value seen after setup actions
(the stricter option as it was put): under point 1 as decided, a person records a basis for it. The dashboard's
stage 2 is merged (dashboard #63).

1. **Settled by the owner, 5 December 2026:** "PRECONDITION-SUPPORT open point 1: Approve option A, introducing
   approved-setup-state. The owner confirms the starting value and identifies the approved setup steps that establish
   it. The engine must independently observe the value before relying on it. Keep fixture-created state, approved
   setup state and journey results distinct. Do not reintroduce reciprocal preconditions."

   As built in the engine: `approved-setup-state` is on the closed list, offered and taken only for a value seen
   `after-setup-actions` that is not flagged; the approver names setup steps, each a write before the check's first
   `see`, and confirms the value as written in the step; the runner sees the value at every run, and where it is not
   shown the check says nothing (see "What a person records, and how it is checked"); the three kinds of state stay
   apart in types and words; a flagged value is refused ("Approved setup state does not settle a flagged value"). The
   question as it was put, for the record:

   **Which basis a person records for a value seen after approved setup actions.** This governs every journey that
   needs a signed-in browser (see "What a fixture can set up"), not only the shop's two. The closed list has no
   basis that names setup actions as such: `follows-from-steps` fits a value that named steps fix, such as one item
   in the order, and `own-quote-condition` fits the welcome journey's "a first paid order" (no paid order before),
   but the blanket journey's starting 0s are the fixture's customer as the setup actions left it, which no basis on
   the list clearly names. Three ways:
   - *A (recommended):* add `approved-setup-state` to the closed list, recorded by the approver, naming the setup
     steps whose result the value is. The page shows those steps; code checks that they are writes before the
     check's first `see`. A person confirms each such value, and the three kinds of state stay apart. Its cost: the
     approver records a basis for the starting values of every signed-in journey, and it needs a new basis in the
     engine's list, in the approval kit and in the dashboard's stage 2.
   - *B:* code settles a value seen after setup actions alone, under its own label ("state after approved setup
     actions"), with the flags still applying. No approver work. Its risk: code would settle values that the setup
     actions themselves may have produced, which is what the approved stricter option said a person would rule
     on; the cutoff would then change labels and not what is settled.
   - *C:* neither: the approver records one of the existing bases. The welcome journey fits `own-quote-condition`;
     the blanket journey's 0s fit none clearly, so the approver would have to stretch `follows-from-steps`, which
     sits uneasily with "Preserve legitimate approved setup journeys".
2. **Still open: whether an `act` that declares no write ends the starting state too.** A write, for the cutoff, is
   an `act` step that expects one write. An `act` that expects none (a sign-in whose request the binding lists as
   background) can come before a sight that is then still `fixture-start`. Ending the starting state at any `act`
   would be stricter still: such a sight would be `after-setup-actions`, and a person would rule on it. Until the
   owner decides, the words say "before any write the check declares", and no more.
3. **Settled by the owner, 5 December 2026 (evening), option A for now:** "For Q1, accept the approver's declaration
   for now, but document the trust limitation explicitly."

   **The trust limitation, stated.** For `own-quote-condition`, the engine checks only the shape of what is recorded:
   whole words of the check's own quote, at their place, with a letter, none of them overlapping the place of the
   value the check expects (the same figure elsewhere in the quote is taken), against the revision the check is for. It does not check, and code cannot check, that those words state the starting
   condition. That rests on the approver's declaration alone. So:
   - one whole word of the quote ("A", "order", "The") recorded by an approver settles the precondition as far as the
     engine is concerned, whether or not the requirement establishes that condition;
   - a careless or mistaken declaration can therefore let a check stand on a starting condition its requirement does
     not establish, a reciprocal-pair or mirror precondition included, for any statement that the dashboard's
     specific refusals (`borrowed.ts`) do not list. In the cases this document describes, that turns a real failure
     into Unverified;
   - what still holds: the value is observed on every run before the check relies on it, and where it is not shown
     the check says nothing about the requirement (never a pass, never a failure); `follows-from-steps` and
     `approved-setup-state` stay refused for a flagged value; `borrowed.ts` stays; and drafting never records a basis
     (below);
   - an approval records who declared it, not that the declaration is true.

   Accepted for now, as the owner said; it is listed in `docs/MISSION.md` among the open items (the owner set no date
   for looking at it again). Of the bases the dashboard's owner guide suggests for the shop's three journeys
   (`docs/OWNER-LOCAL-RUN.md` there), only the blanket journey's step 14 is `own-quote-condition` ("An order of the
   Wool Throw Blanket alone"); the checkout journey's are `approved-setup-state` and `follows-from-steps`. The read
   in the engine's recorded reply has no `see` of its own and asks for none, but what a live model drafts is not
   known: a drafted read may have a `see` of its own (READ-AFTER-JOURNEY.md, h), seen after the journey's actions,
   where `own-quote-condition` is the only basis offered. If the first paid run's read has one, this limitation
   applies to it, and recording it, or leaving the read out, is the owner's choice.

   The question as it was put, for the record: **what checks that a requirement "explicitly establishes" a starting
   condition.** The owner's decision of 5 December 2026 (second set) keeps `own-quote-condition` "available only where
   the check's own approved requirement explicitly establishes that starting condition". No code enforces
   "explicitly establishes": `preconditionsSettled` checks where the words are (whole words of the check's own quote,
   with a letter, apart from the value it expects, against the revision the check is for), not what they mean. So for
   a statement that `borrowed.ts` does not list, a reciprocal-pair or mirror precondition is settled by recording one
   whole word of its quote ("A", "order", "The"). As built, the approver's attestation is the only check of meaning.
   The options:
   - *A:* accept the approver's attestation as the only check. `own-quote-condition` is on the closed list the owner
     approved on 3 December (on main); #135 adds the first check of a record of it, narrows what it takes (whole words,
     a letter, the revision the check is for), and takes the other bases away from a flagged value.
   - *B:* narrow it further in code. Code can check structure, never meaning. What is mechanically possible:
     - by the flag: refuse `own-quote-condition` for a value equal to another line's figure or to the check's own
       expected value (the reciprocal pair, the mirror, dogfooding statement 1, another statement's answer as setup
       state), and keep it only for a value flagged by another figure of its own quote. A value flagged by an
       unrelated line (a heading "Release 0") would then stay Unverified even where its quote states the condition
       (the welcome journey's "A first paid order");
     - by the words: require them to state the step's value as a figure (by the one reader of figures, number words
       included). That refuses "A first paid order" for a starting 0, which states no figure, keeps a quote's own
       second answer ("1 unverified", the circularity within one statement), and is a spelling-based test of the kind
       the owner ruled against;
     - a least number of words, or a list of words that state nothing: arbitrary, and a stop-word rule.
   - *C:* withdraw `own-quote-condition` for a flagged value: every flagged precondition stays out and its statement
     Unverified, the legitimate ones included (a quote's own second answer; a "Release 0" heading over the welcome
     journey).

   None of these touches an unflagged value: dogfooding statement 8's condition is not flagged, and only `borrowed.ts`
   refuses it. **Drafting never fills a basis.** Nothing in the engine's drafting (`draft/propose.ts` with its rules
   proposer, `draft/model-proposer.ts` and the model's instructions, the paid request) names `own-quote-condition` or
   any recorded basis: a draft is a binding, and a recorded basis is made only by an approver, with the approval.

Nothing here changes trusted verdicts (they stay disabled) or calls a model.
