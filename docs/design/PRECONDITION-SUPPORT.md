# Precondition support: a general safeguard (design, approved)

Status: **approved to proceed** by the owner, 3 December 2026 (evening): "Approve proceeding with the general
precondition-provenance design in #112. Each required precondition must be supported by approved setup actions,
signed configuration or independent runtime evidence. Do not invent preconditions for read-only checks that
require no special initial state." Building it is staged below; each stage is independently reviewed. The
dashboard's specific refusals (`borrowed.ts`) stay until the structural rule replaces them after that review.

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
| `fixture-start` (a **synthetic starting state**) | The reading is seen after the check's setup, which is a fixture **action the owner approves as a journey item**, and **before any write the check declares** (an `act` step that expects one write): runtime evidence of the state that fixture created, as far as the check's declared writes go. An `act` that declares no write, or a request the binding lists as background, may still come before it (see "The open points that remain"). It is never evidence that the application did anything for a customer. | Worked out in code. |
| `follows-from-steps` | The value is fixed by what named approved steps of the check do (how many things were added or paid), not by a rule of the application that a statement states (for the blanket journey: "one product, one blanket" is fixed by steps 5 and 6, the one add-to-cart, and step 11, the one payment; a welcome bonus of 100 is not: that is the application's rule, which a statement states). | The approver records it, naming the steps. |
| `own-quote-condition` | The quoted statement itself states the value as a **starting condition** ("a first paid order" → one paid order), not as another answer it expects. | The approver records it, with the words of the quote that state the condition. |
| `signed-configuration` | A value from signed configuration. | Later, when there is any. |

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
For a flagged precondition, `witnessed` and `fixture-start` do not settle it by themselves: the approver must
record a basis from the list, and the page shows which line's figure it equals. This is what stops a witnessed
pair (welcome 0 → 100 seen before reading purchase points, and the reverse) and a mirror element (a balance
going 0 → 100 as a precondition of the 100-point check, which would turn a real failure into "unverified").

**What the flag cannot catch.** A value derived from figures (a balance 0 → 229, which is 100 + 129) matches no stated figure, so a witness settles it. It can only turn a real failure into "unverified", never into a pass, and its literal value already went through a person (a literal never stands as a proposal). The page says so under such a step: "a witnessed value that depends on what this check reads can hide a failure as Unverified".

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
  is not a synthetic starting state, and code does not settle it: a person records a basis.
- `after-journey-actions`: after a write that follows the check's first `see`: state the journey produced,
  `witnessed` where the same reading is seen to change across that write.

(A check cannot hold both of the first two, by the definitions alone: if any `see` comes before every write, the
first one does, so no write comes before the check's first `see`, and there are no setup actions in this sense.)

**What a fixture can set up.** The engine's runner calls the fixture outside any browser, then opens a browser with
nothing stored (`check.ts`, step 1 and 2): a fixture can set state up in the application, but cannot sign a browser
in or fill its cart. So a journey that must sign in sees its starting values only after its sign-in, a declared
write, and they are never `fixture-start`. Under the cutoff as approved, **every journey that needs a signed-in
browser** has its starting values `after-setup-actions`, and the open point below governs all of them, not only
how the shop's two are written. A starting state is `fixture-start` only where a page shows it without signing in
(the vectors' journeys "without sign-in": a public page after a fixture that sets the state up, and a guest's
purchase in one write).

## The shop journeys under this rule

- `paid-orders-count` 0 and the points credited 0, seen after the fixture and after signing in and adding to the
  cart (steps 4 and 6), before paying: `after-setup-actions`, not `fixture-start` (the stricter cutoff the owner
  approved). Matching no figure of another line (the statements state 100 and 129) and not the check's own (100,
  129), but settled by nothing in code: **a person records a basis** for each (see "The open points that remain").
- `paid-orders-count` 1 after paying: `witnessed` (0 before), and it waits on the basis recorded for step 7.
- A journey that needs no sign-in, whose starting values a public page shows after the fixture, sees them before
  any write: `fixture-start`, settled in code, and so is a witnessed value that follows from them unless it is
  flagged (the vectors show it, with a reciprocal pair, a mirror element and several witness windows). The shop's
  journeys cannot be written that way: the runner cannot sign a browser in from a fixture.
- The blanket check's `latest-order-line-count` 1 and `latest-order-quantity-wool-throw-blanket` 1, after paying:
  not on the page before a paid order, so neither `witnessed` nor `fixture-start`. The approver records
  `follows-from-steps` (one add-to-cart, one payment) or `own-quote-condition` ("an order of the Wool Throw Blanket
  alone"). They stand once recorded.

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
- **The specific refusals** stay (dashboard `borrowed.ts`: the shop statements, dogfooding statements 1, 2, 8).

## Stages

1. **Engine:** in `check-rules.ts` (engine #110), a pure `preconditionBases(binding, criteria)` giving, for
   each `see` step, the bases worked out in code and any flag (which line's figure, or the check's own value),
   with words; handed on in the approval kit (rebuilt, new pinned hash). `"line"` out of
   `CONDITION_VALUES_THAT_STAND`. Vectors for each case: the shop journeys, a witnessed reciprocal pair, a mirror
   element, a read-only check, a quote's own second answer.
2. **Dashboard:** under each verification item, its basis in words; where none is settled in code, a choice of
   basis from the closed list (naming steps for `follows-from-steps`), recorded in the approval's answers and
   checked by the database trigger, at import and by the backend re-check.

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

For the owner. Until they are decided, code settles nothing for a value seen after setup actions (the stricter
option as it was put), and the dashboard's stage 2 is not built.

1. **Which basis a person records for a value seen after approved setup actions.** This governs every journey that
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
2. **Whether an `act` that declares no write ends the starting state too.** A write, for the cutoff, is an `act`
   step that expects one write. An `act` that expects none (a sign-in whose request the binding lists as
   background) can come before a sight that is then still `fixture-start`. Ending the starting state at any `act`
   would be stricter still: such a sight would be `after-setup-actions`, and a person would rule on it. Until the
   owner decides, the words say "before any write the check declares", and no more.

Nothing here changes trusted verdicts (they stay disabled) or calls a model.
