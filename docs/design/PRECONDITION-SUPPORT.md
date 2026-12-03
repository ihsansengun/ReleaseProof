# Precondition support: a general safeguard (design, proposed)

Status: **proposed** for the owner, 3 December 2026. Nothing here is built yet. It is to be reviewed
independently before any of it is built, and is not a decision of the owner's until the owner says so.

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

## The safeguard: every precondition carries its support, worked out in code

For every `see` step, the engine works out, **mechanically and from the binding alone (and the criteria text)**,
which of these supports it has. A precondition may have more than one.

1. **Witnessed by an approved action of the check** (`witnessed`). The same reading is seen with one value
   before an approved write of the check and with another value after it (the engine's existing witness rule
   in `checkProblems`: "a reading other than the observation's is seen before it with one value and after it
   with another"). The check itself produces the evidence: for the shop journeys, `paid-orders-count` 0 before
   paying and 1 after.
2. **The starting state of an approved setup** (`setup`). The check's setup is a declared fixture of the
   application's manifest (approved configuration), the step is seen before the journey's first write after the
   starting state, and the approver confirms, as one item of the journey, that the value follows from the
   fixture's declared description (for the shop: "A customer with no orders and no loyalty history" supports
   `paid-orders-count` 0 and points credited 0). The engine cannot read meaning into a description, so this is
   always a confirmation a person makes, shown with the fixture's words; it is never assumed.
3. **Seen at run time with nothing claimed about it** is *not* a support by itself: a page showing a value is
   runtime evidence only that the page shows it, and a precondition's job is to say what must hold. So a
   precondition that is neither witnessed nor from an approved setup needs a basis of its own:
4. **An approver's own condition, with its basis** (`approver-basis`). The value is written in the check and
   the approver confirms a basis that is not another statement's expected answer: an approved requirement that
   states it as a starting condition, or signed configuration. Shown as a question to answer, like the engine's
   existing confirmations; the answer is recorded with the approval. (Not built in the first stage: see below.)

And one classification that is **never a support by itself**:

- **Another statement's figure** (`other-statement`): the value is a number another line of the criteria text
  states. It is recorded so that a person sees it, and it does no harm alongside a real support (a witnessed
  count that happens to equal another statement's figure is still witnessed). Alone, it is not enough.

**The rule, in code:** a check is shown for approval only if **every** precondition has at least one of
`witnessed`, `setup` (confirmed), `approver-basis` (confirmed). A precondition whose only support is
`other-statement`, or that has none, keeps the check out, with the reason in words: "this precondition's value
is only line N's expected answer; nothing in the check establishes it". The statement stays Unverified unless a
person gives the check a real support; nothing is invented to fill the gap.

## Why this does not break legitimate existing checks

- **The shop journeys** (dashboard PR 50): every precondition is witnessed (paid orders 0 → 1; points credited
  0 → n are the observation, which the engine already requires to be seen with another value before the write)
  or is the fixture's starting state (0 paid orders, 0 points). They stand.
- **The issuer and approval vectors** of the engine (test/vectors): they test the binding format, signing and
  issuing, and some take another statement's figure as a precondition. The safeguard is applied where a check
  is **proposed, shown and approved** (drafting, the approval kit, the dashboard's approval page and its
  backend re-check), not in the binding format's validity (`FORMAT_2.problems`) or the issuer. The vectors stay
  valid bindings; they would simply not be approvable as checks of a real requirement, which they are not.
- **The specific refusals** stay as they are (dashboard `borrowed.ts`, the shop and dogfooding statements): they
  are a narrower rule, and the general one agrees with them on those checks.

What it does change, and the owner should know before it is built:

- **The engine's rules proposer** draws every condition from another line (its only way to state a value: an
  inventory holds no values). Under this rule none of its read-only drafts stands as an ordinary proposal by
  itself any more. They move to a list apart, "needs a supported precondition", beside `needsConditionValue`,
  for a person to support or leave. Journeys (which can witness their own preconditions) are unaffected. The
  model proposer is held to the same rule.
- **Read-only checks** (no write) can then stand only with `approver-basis`, so stage 2 is what makes them
  possible again.

## Stages

1. **Engine:** a pure `preconditionSupport(binding, criteria)` in `check-rules.ts`, handed on in the approval
   kit, returning for each `see` step its supports (`witnessed`, `setup-candidate`, `other-statement`) and the
   words for each. Drafting moves drafts whose preconditions lack a support out of `proposals`. Vectors for
   each case, including the shop journeys and a reciprocal pair. No change to the binding format.
2. **Dashboard:** the approval page shows, under each verification item of a check, its support in words; a
   `setup` support is a confirmation item the approver ticks, recorded in the approval's answers (and checked by
   the database trigger and the backend re-check like the journey items); a check with an unsupported
   precondition is refused on the page, at import and at start, with the reason. The specific refusals stay.
3. **Later, if the owner wants it:** `approver-basis`, a confirmation with a stated basis, for read-only checks.

## Open points for the owner (asked once, with this design)

- Whether `setup` support should be a confirmation the approver ticks (proposed) or follow from the fixture
  being approved configuration without a separate tick.
- Whether read-only checks should wait for stage 3, or stage 3 should come with stage 2.

Nothing here changes trusted verdicts (they stay disabled) or calls a model.
