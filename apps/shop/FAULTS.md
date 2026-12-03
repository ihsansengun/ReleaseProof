# Planted faults (for demonstrations; not a requirement)

This file is deliberately **not** listed in `releaseproof.yml`: it describes
a fault planted for demonstrations, and nothing that drafts or carries out
checks may be given it. The shop's requirements are in `README.md`.

## `points-rounding`

Active only when both `TEST_MODE=1` and `SHOP_PLANTED_FAULT=points-rounding`
are set. Purchase points are then rounded to the nearest dollar instead of
counted in whole dollars, everywhere the shop counts them: the rewards page,
the cart's points preview, and the points credited when an order is paid.

Without the variable, or without test mode, the shop is unchanged. The
existing demonstrations (`eval/demonstrations/shop-*`) expect the correct
shop and must not be run with the variable set.

## `payment-not-settled`

Active only when both `TEST_MODE=1` and `SHOP_PLANTED_FAULT=payment-not-settled`
are set. At checkout the card is accepted, the order is placed and the cart is
emptied, but the payment is never settled, as if the payment provider's event
had been lost: the order stays pending, no points are credited, and the
customer has no paid order. The points rule itself is untouched.

It is there to show that a check that only *needs* a paid order as its starting
condition (such as the points checks) is left unverified when that condition
is not met, and is never reported as a failure of the requirement it is for.

It does break the shop's own behaviour that an order is `paid` once its
payment succeeds (`README.md`): a check that observes that would rightly fail
against this shop.
