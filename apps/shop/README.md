# Northwind Goods (demonstration app A)

A small online store. Customers sign in, add products to a cart, pay at
checkout and see their orders on the account overview.

## Behaviour

- Prices are in dollars. A cart's subtotal is the sum of price × quantity.
- Payment is simulated. An order is `paid` once its payment succeeds; a
  declined payment leaves the order `payment_failed` and the cart unchanged.
- The payment provider reports results to `POST /api/webhooks/payment` with
  `{ eventId, orderId, type }`. Each event id is processed at most once.
- `GET /rewards`, open to anyone, shows the welcome bonus and the points each
  product earns, worked out by the same rules that credit points.
- `GET /api/account` returns the signed-in customer, their orders and their
  loyalty transactions as JSON.

## Running

`TEST_MODE=1 GIT_SHA=<commit> npm start` after `npm run build`. Test fixtures
under `/api/test/` exist only in test mode.

## A planted fault, for demonstrations

In test mode only, `SHOP_PLANTED_FAULT=points-rounding` rounds purchase
points to the nearest dollar instead of counting whole dollars. The Wool
Throw Blanket ($129.95) then earns 130 points instead of 129, on the rewards
page and when an order is paid. Without the variable the shop is correct.
