# The synthetic shop on the protected path: a demonstration

**Status: an engineering trial. The fixture below has not yet been approved by the owner as an authoritative
example, and nothing here is a trusted result.** Trusted verdicts are disabled. This is run by hand; no run of
the product uses it.

## What it shows

The engine carries out approved checks against the real synthetic shop (`apps/shop`, a Next.js application)
in a browser that can reach nothing but the shop, and that cannot see the engine's files or processes. Every
request the browser sends is held by the engine and let go one by one through the engine's own proxy; anything
the engine did not let go is refused there and makes the check say nothing.

The journey: sign in with the account the shop's own test fixture makes, add one Canvas Tote Bag ($24.99) to
the cart, type a quantity of two, submit, and read what the cart shows.

## The statements

| | Statement | Where it comes from |
|---|---|---|
| F1 (fixture) | With two Canvas Tote Bags in the cart, the cart subtotal is $49.98. | The shop's README: a subtotal is the sum of price × quantity. |
| F2 (fixture) | With two Canvas Tote Bags in the cart, the cart shows 49 potential loyalty points. | SHOP-101: the cart shows the points that could be earned, and changes to the cart update them; the product owner's comment: one point for each whole currency unit. |
| O1 (original) | After a customer's first paid order of $24.99 the loyalty balance is 124 points. | The owner's requirement, as it stands. |

The fixture statements are written from the shop's requirements, not from what the shop happens to show. The
original requirement is not rewritten to fit.

## Results (29 November 2026, locally)

Against the shop as it is:

```
F1 VERIFIED    approved 49.98; read 49.98 five times; 3 writes; 147 requests seen, 147 let go and forwarded, 0 unaccounted
F2 VERIFIED    approved 49; read 49 five times; 3 writes; 147 requests seen, 147 let go and forwarded, 0 unaccounted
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
numbers, and something not observed must never be reported as a failure; so a check whose final readings come
from a page that cancelled a read of its own can be verified but not failed. For an application whose pages
cancel nothing, the same wrong value is reported Failed (the engine's tests hold that against a stand-in
application). Letting it be Failed for the shop needs the approver to say which loads a page may cancel: a
field of the binding, and the owner's decision.

F2 says nothing there, and rightly, for its own reason: its precondition (the subtotal reading $49.98 after
the change) was not met, and an unmet precondition is never reported as a failure of the statement.

## Why the original requirement is Unverified

A version 1 binding must show, for each write of the journey, a second value on a page that changes with that
write (a witness), so that a final value that was there all along cannot pass for the journey's result. The
shop shows nothing but the loyalty balance itself that changes with the payment. The engine therefore refuses
the binding, and the requirement stays Unverified. The shop and the requirement are not changed to fit; what
would let it be bound is a later version of the binding format.

## Running it

```
npm run build -w apps/shop
TEST_MODE=1 GIT_SHA=demonstration PORT=3900 DATABASE_FILE=/tmp/shop-demonstration.db node_modules/.bin/next start apps/shop -p 3900 &
BASE=http://127.0.0.1:3900 npx tsx eval/demonstrations/shop-protected/run.mts
```

It needs a machine that lets an ordinary user make the namespaces the isolated browser lives in (see
`docs/design/NETWORK-CHECKPOINT.md`). Where it does not, every statement is Unverified and nothing is asked of
the shop. For the bug, apply `deliberate-bug.patch` to a copy of `apps/shop`, build and start the copy on
another port, and run with `BASE` set to it.

## What it does not show

- Reading a ticket and planning the test: the statements and journeys here are written by hand. Planning uses a
  paid model, which is not approved yet.
- A trusted result: verdicts are untrusted until the remaining gates are closed and the owner activates them.
- https: the shop is reached over plain http on the same machine.
