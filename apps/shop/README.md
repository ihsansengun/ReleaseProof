# Northwind Goods (demonstration app A)

A small online store. Customers sign in, add products to a cart, pay at
checkout and see their orders on the account overview.

## Behaviour

- Prices are in dollars. A cart's subtotal is the sum of price × quantity.
- Payment is simulated, and the checkout page says so: card number
  4242 4242 4242 4242 (spaces optional) is accepted and any other number is
  declined. No card is charged. An order is `paid` once its payment succeeds;
  a declined payment leaves the order `payment_failed` and the cart unchanged.
- Every page links to Products, Rewards, Cart and Account. Anyone can create
  an account at `/register`.
- The payment provider reports results to `POST /api/webhooks/payment` with
  `{ eventId, orderId, type }`. Each event id is processed at most once.
- Purchase points are counted on an order's total: one point per whole
  dollar. `GET /rewards`, open to anyone, shows the welcome bonus and the
  points an order of one item on its own earns, worked out by the same rules
  that credit points.
- Each order keeps what it held when it was placed: its products and their
  quantities.
- The account overview shows the latest paid order (of the customer's paid
  orders, the one placed last): how many of the customer's orders are paid,
  the products it holds and their quantities, and the points recorded as
  credited for it, purchase points and welcome bonus apart.
- The account overview also shows the points recorded as credited to the
  customer in all, purchase points and welcome bonus apart, before any order
  is paid as after.
- `GET /api/account` returns the signed-in customer, their orders, their
  loyalty transactions and their latest paid order as JSON.

## Running

`TEST_MODE=1 GIT_SHA=<commit> npm start` after `npm run build`. Test fixtures
under `/api/test/` exist only in test mode.
