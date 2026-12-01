# The synthetic shop on the protected path: a demonstration

**Status: an engineering trial. The fixture below (its checks, and F2's wording) is not approved by the
owner; F1's text is one of the two statements approved on 1 December 2026. Nothing here is a trusted result.** Trusted verdicts are disabled. This is run by hand; no run of
the product uses it.

**Since 1 December 2026** the owner has approved two statements for the synthetic demonstration, and ruled on
the two questions this page left open. The approved statements are carried by `../shop-approved`. F1 below is
the first of them, word for word. F2 below is the earlier wording, which is **not** the approved statement
(that one reads "the cart shows 49 purchase points for this purchase"). This script and its results of
29 November are left as they were.

## What it shows

The engine carries out approved checks against the real synthetic shop (`apps/shop`, a Next.js application)
in a browser that can reach nothing but the shop, and that is kept from the engine's files and processes
(underneath it is still the same user of the machine as the engine: it is kept out by being able neither to
see nor to name them; see `docs/design/NETWORK-CHECKPOINT.md`). Every request the engine is shown is held by
it and let go one by one through the engine's own proxy. Anything the engine did not let go is refused there,
and makes the check say nothing, with one exception that is counted apart: what the browser asks its own
maker's services for, by itself and for no page, is refused like the rest and does not stop a check.

The journey: sign in with the account the shop's own test fixture makes, add one Canvas Tote Bag ($24.99) to
the cart, type a quantity of two, submit, and read what the cart shows.

## The statements

| | Statement | Where it comes from |
|---|---|---|
| F1 (fixture) | With two Canvas Tote Bags in the cart, the cart subtotal is $49.98. | The shop's README: a subtotal is the sum of price × quantity. |
| F2 (fixture) | With two Canvas Tote Bags in the cart, the cart shows 49 potential loyalty points. | SHOP-101: the cart shows the points that could be earned, and changes to the cart update them; the product owner's comment: one point for each whole currency unit. **This rests on a reading of the requirement that the owner should rule on:** see below. |
| O1 (original) | After a customer's first paid order of $24.99 the loyalty balance is 124 points. | The owner's requirement, as it stands. |

F1 follows from the shop's requirements directly (2 × $24.99). **F2 takes one of two possible readings of
SHOP-101.** The ticket says the cart shows "the loyalty points that could be earned from the purchase", and the
same ticket gives a new customer 100 welcome points on a first qualifying order (the original requirement
below counts them: 124 = 100 + 24). The demonstration's customer is new. F2 reads "points that could be
earned from the purchase" as the points for the amount alone (49), which is also what the shop shows; a
reader could hold that the cart should show 149 for this customer. The earn-rate comment F2 cites speaks of a
paid order's total, not of the cart. So F2 is not established by the requirements alone, and was put to the
owner with the fixture's text. **Decided, 1 December 2026**, in the owner's words: "Statement 2 means 49 points
earned from this purchase, not 149 total points. Keep the original $24.99 → 124-point requirement separate
and uncovered until actually tested." The shop is not changed either way. The original requirement is not
rewritten to fit.

## Results (29 November 2026, locally; the script's output, condensed)

Against the shop as it is:

```
F1 VERIFIED    approved 49.98; read 49.98 five times; 3 writes; 147 requests seen, 147 let go and forwarded,
               0 unaccounted; 1 of the browser's own refused; 30 to 40 reads (it varies) the pages gave up themselves
F2 VERIFIED    approved 49; read 49 five times; 3 writes; 147 requests seen, 147 let go and forwarded,
               0 unaccounted; 1 of the browser's own refused
O1 UNVERIFIED  the journey cannot be written as an approved check under the present rules
Fixture: 2 of 2 statements verified. Original criteria: 0 of 1 verified.
```

Against a copy of the shop with one deliberate bug (`deliberate-bug.patch`: a cart line of two or more is one
cent short):

```
F1 UNVERIFIED  every reading showed another value than the approved one, but the page had given up some of
               its own loading, so this is not reported as a failure
               approved 49.98; read 49.97 five times
F2 UNVERIFIED  something the journey relies on was not as approved before the final reading
Fixture: 0 of 2 statements verified. Original criteria: 0 of 1 verified.
```

The bug is caught and shown with its evidence (49.97 read five times against an approved 49.98), and the
statement is no longer verified. It is **not reported as Failed**, and that is a limit of the present rules,
stated plainly: the shop's framework begins to load pages ahead for its links and cancels those loads itself,
on every page. The engine cannot tell such a cancelled load from a page that stopped waiting for its own
numbers, and something not observed must never be reported as a failure; so a check in which any page
cancelled a read of its own can be verified but not failed. For an application whose pages
cancel nothing, the same wrong value is reported Failed (the engine's tests hold that against a stand-in
application). Letting it be Failed for the shop would have needed the approver to say which loads a page may
cancel. **Decided, 1 December 2026:** no such field is added. In the owner's words: "Never allow an approver
to turn missing network evidence or abandoned reads into a Failed verdict. Uncertainty remains Unverified."

F2 says nothing there, and rightly, for its own reason: its precondition (the subtotal reading $49.98 after
the change) was not met, and an unmet precondition is never reported as a failure of the statement.

## Why the original requirement is Unverified

A version 1 binding must show, for each write of the journey, a second value on a page that changes with that
write (a witness), so that a final value that was there all along cannot pass for the journey's result. With
the payment, things on the shop's pages appear (the order in the account's table) and vanish (the cart's
lines), but apart from the loyalty balance itself no value that can be read has one value before the payment
and another after it. The engine therefore refuses
the binding, and the requirement stays Unverified. The shop and the requirement are not changed to fit; what
would let it be bound is a later version of the binding format.

## Running it

```
npm run build -w apps/shop
TEST_MODE=1 GIT_SHA=demonstration PORT=3900 DATABASE_FILE=/tmp/shop-demonstration.db node_modules/.bin/next start apps/shop -p 3900 &
BASE=http://127.0.0.1:3900 npx tsx eval/demonstrations/shop-protected/run.mts
```

The script only prints, and ends with success whatever the statements come to. It needs a machine that lets an ordinary user make the namespaces the isolated browser lives in (see
`docs/design/NETWORK-CHECKPOINT.md`). Where it does not, every statement is Unverified and nothing is asked of
the shop. For the bug, apply `deliberate-bug.patch` to a copy of `apps/shop`, build and start the copy on
another port, and run with `BASE` set to it.

## What it does not show

- Reading a ticket and planning the test: the statements and journeys here are written by hand. Planning uses a
  paid model, which is not approved yet.
- A trusted result: verdicts are untrusted until the remaining gates are closed and the owner activates them.
- https: the shop is reached over plain http on the same machine.
