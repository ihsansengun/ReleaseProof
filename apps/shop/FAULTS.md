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
