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
| `fixture-start` | The reading is seen after the check's setup, which is a fixture **action the owner approves as a journey item**, and before the check's first write after its starting state: runtime evidence of the state that approved action produced. | Worked out in code. |
| `follows-from-steps` | The value is fixed by what named approved steps of the check do (how many things were added or paid), not by a rule of the application that a statement states (for the blanket journey: "one product, one blanket" is fixed by steps 5 and 6, the one add-to-cart, and step 11, the one payment; a welcome bonus of 100 is not: that is the application's rule, which a statement states). | The approver records it, naming the steps. |
| `own-quote-condition` | The quoted statement itself states the value as a **starting condition** ("a first paid order" → one paid order), not as another answer it expects. | The approver records it, with the words of the quote that state the condition. |
| `signed-configuration` | A value from signed configuration. | Later, when there is any. |

**When a basis worked out in code is not enough.** A value that **equals a figure another line of the criteria
text states, or the check's own expected value**, is flagged (a comparison of numbers, as the dashboard's
`borrowed.ts` already makes; matches on 0 and 1 will be common, which is why it is a flag and not a refusal).
For a flagged precondition, `witnessed` and `fixture-start` do not settle it by themselves: the approver must
record a basis from the list, and the page shows which line's figure it equals. This is what stops a witnessed
pair (welcome 0 → 100 seen before reading purchase points, and the reverse) and a mirror element (a balance
going 0 → 100 as a precondition of the 100-point check, which would turn a real failure into "unverified").

**What the flag cannot catch.** A value derived from figures (a balance 0 → 229, which is 100 + 129) matches no stated figure, so a witness settles it. It can only turn a real failure into "unverified", never into a pass, and its literal value already went through a person (a literal never stands as a proposal). The page says so under such a step: "a witnessed value that depends on what this check reads can hide a failure as Unverified".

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

## The shop journeys under this rule

- `paid-orders-count` 0 and the points credited 0, seen after the fixture and before paying: `fixture-start`,
  matching no figure of another line (the statements state 100 and 129) and not the check's own (100, 129).
- `paid-orders-count` 1 after paying: `witnessed` (0 before, itself `fixture-start`).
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

Nothing here changes trusted verdicts (they stay disabled) or calls a model.
