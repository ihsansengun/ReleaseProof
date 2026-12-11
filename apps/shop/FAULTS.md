# Planted faults (for demonstrations; not a requirement)

This file is deliberately **not** listed in `releaseproof.yml`: it describes
faults planted for demonstrations, and nothing that drafts or carries out
checks may be given it. The shop's requirements are in `README.md`. The
Docker image leaves this file out, and nothing the shop serves names a fault:
no route, page, comment, test id, class name, header or source map.

## Switching faults on

- `SHOP_PLANTED_FAULTS` is a comma-separated list of the names below, for
  example `search-letter-case,cart-quantity-one-removes`. It works without
  `TEST_MODE`, so the public test shop can have faults while its test
  fixtures (`/api/test/...`) stay switched off. `none`, or an empty value,
  switches nothing on.
- `SHOP_PLANTED_FAULT` (one name) works as it always has: only together with
  `TEST_MODE=1`. The existing demonstrations use it.
- Both can be set; the faults named in either are on. A name the shop does
  not know is ignored, and the server says so once in its log when it starts.

Without either variable the shop is unchanged. The existing demonstrations
(`eval/demonstrations/shop-*`) expect the correct shop and must not be run
with a fault switched on.

## `points-rounding`

Purchase points are rounded to the nearest dollar instead of counted in whole
dollars, everywhere the shop counts them: the rewards page, the cart's points
preview, and the points credited when an order is paid. $129.95 earns 130
points instead of 129. Public (the rewards page) and signed in (the cart).

## `payment-not-settled`

At checkout the card is accepted, the order is placed and the cart is emptied,
but the payment is never settled, as if the payment provider's event had been
lost: the order stays pending, no points are credited, and the customer has no
paid order. The points rule itself is untouched. Signed in, and needs a
checkout.

It is there to show that a check that only *needs* a paid order as its starting
condition (such as the points checks) is left unverified when that condition
is not met, and is never reported as a failure of the requirement it is for.

It does break the shop's own behaviour that an order is `paid` once its
payment succeeds (`README.md`): a check that observes that would rightly fail
against this shop.

## `search-letter-case`

Product search matches letter case exactly: "Tote" finds the Canvas Tote Bag,
"tote" finds nothing and the page says no products match. Public.

## `price-sort-text`

Sorting the product list by price compares the prices as text instead of as
amounts, so "$129.95" sorts between "$12.00" and "$24.99": in "Price: low to
high" the Wool Throw Blanket comes second instead of last. Public.

## `product-page-old-price`

The Ceramic Pour-Over Set is reduced from $64.00 to $59.50. The product list
shows $59.50 with "Was $64.00", but its own product page shows $64.00 as the
price and no reduction. The cart and checkout still charge $59.50. Public.

## `register-mismatch-message`

On the registration form, when the two passwords do not match, the message
says "Password must be at least 8 characters." instead of "Passwords do not
match.", even for a long password. Public (the form), and it writes nothing:
the account is not created.

## `cart-quantity-one-removes`

In the cart, changing a product's quantity to 1 removes the product from the
cart instead of keeping one. Quantities of 2 or more, and 0 (remove), work.
Signed in.

## `subtotal-quantity-cap`

The cart subtotal counts at most 9 of any one product. With 10 Wool Throw
Blankets each line total says $1299.50 but the subtotal (and so the checkout
total, the order total and the points) says $1169.55. Nine or fewer of each
product are counted correctly. Signed in.
