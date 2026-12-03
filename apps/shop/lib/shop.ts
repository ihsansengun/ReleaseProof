import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db";

export const WELCOME_POINTS = 100;
const SUCCESS_CARD = "4242424242424242";

export type Customer = { id: number; email: string; name: string };
export type CartLine = {
  productId: number;
  name: string;
  priceCents: number;
  quantity: number;
  lineCents: number;
};

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * One point per whole currency unit spent.
 *
 * A fault can be planted here for demonstrations, and only in test mode: with
 * `SHOP_PLANTED_FAULT=points-rounding` the points are rounded to the nearest
 * unit instead of counted in whole units, so $129.95 earns 130 points, not 129.
 * The fault is in the rule itself: the points credited for a paid order and the
 * points shown on the rewards page are both wrong.
 */
export const purchasePoints = (cents: number) =>
  process.env.TEST_MODE === "1" && process.env.SHOP_PLANTED_FAULT === "points-rounding"
    ? Math.round(cents / 100)
    : Math.floor(cents / 100);

/**
 * A second fault for demonstrations, only in test mode: with
 * `SHOP_PLANTED_FAULT=payment-not-settled` the card is accepted and the order
 * is placed, but the payment is never settled (as if the provider's event were
 * lost): the order stays pending, nothing is credited, and the customer has no
 * paid order. A check that needs a paid order finds its starting condition
 * unmet; it says nothing about how points are counted.
 */
const paymentNotSettled = () =>
  process.env.TEST_MODE === "1" && process.env.SHOP_PLANTED_FAULT === "payment-not-settled";

// ---- customers ------------------------------------------------------------

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 32).toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const actual = scryptSync(password, Buffer.from(salt, "hex"), 32);
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

export function createCustomer(email: string, name: string, password: string): Customer {
  const res = db()
    .prepare("INSERT INTO customers (email, name, password_hash) VALUES (?, ?, ?)")
    .run(email, name, hashPassword(password));
  return { id: Number(res.lastInsertRowid), email, name };
}

export function deleteCustomerByEmail(email: string): void {
  const row = db().prepare("SELECT id FROM customers WHERE email = ?").get(email) as
    | { id: number }
    | undefined;
  if (!row) return;
  const d = db();
  for (const table of ["payment_events", "order_items"]) {
    d.prepare(`DELETE FROM ${table} WHERE order_id IN (SELECT id FROM orders WHERE customer_id = ?)`).run(row.id);
  }
  for (const table of ["cart_items", "orders", "loyalty_transactions"]) {
    d.prepare(`DELETE FROM ${table} WHERE customer_id = ?`).run(row.id);
  }
  d.prepare("DELETE FROM customers WHERE id = ?").run(row.id);
}

export function authenticate(email: string, password: string): Customer | null {
  const row = db()
    .prepare("SELECT id, email, name, password_hash FROM customers WHERE email = ?")
    .get(email) as (Customer & { password_hash: string }) | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) return null;
  return { id: row.id, email: row.email, name: row.name };
}

export function getCustomer(id: number): Customer | null {
  const row = db().prepare("SELECT id, email, name FROM customers WHERE id = ?").get(id);
  return (row as Customer | undefined) ?? null;
}

// ---- catalogue and cart ---------------------------------------------------

export function getProducts() {
  return db().prepare("SELECT id, name, price_cents AS priceCents FROM products ORDER BY id").all() as {
    id: number;
    name: string;
    priceCents: number;
  }[];
}

export function getCart(customerId: number) {
  const lines = db()
    .prepare(
      `SELECT p.id AS productId, p.name, p.price_cents AS priceCents, c.quantity,
              p.price_cents * c.quantity AS lineCents
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.customer_id = ? ORDER BY p.id`,
    )
    .all(customerId) as CartLine[];
  const subtotalCents = lines.reduce((sum, l) => sum + l.lineCents, 0);
  return { lines, subtotalCents, potentialPoints: purchasePoints(subtotalCents) };
}

export function addToCart(customerId: number, productId: number): void {
  db()
    .prepare(
      `INSERT INTO cart_items (customer_id, product_id, quantity) VALUES (?, ?, 1)
       ON CONFLICT (customer_id, product_id) DO UPDATE SET quantity = quantity + 1`,
    )
    .run(customerId, productId);
}

export function setQuantity(customerId: number, productId: number, quantity: number): void {
  if (quantity <= 0) {
    db()
      .prepare("DELETE FROM cart_items WHERE customer_id = ? AND product_id = ?")
      .run(customerId, productId);
  } else {
    db()
      .prepare("UPDATE cart_items SET quantity = ? WHERE customer_id = ? AND product_id = ?")
      .run(quantity, customerId, productId);
  }
}

// ---- checkout, payment and loyalty ----------------------------------------

export type CheckoutResult =
  | { ok: true; orderId: number }
  | { ok: false; reason: "empty_cart" | "payment_declined"; orderId?: number };

/**
 * Creates the order, charges the (fake) card and, on success, settles it (except
 * with the test-only fault `payment-not-settled`, above, which leaves it pending).
 */
export function checkout(customerId: number, cardNumber: string): CheckoutResult {
  const cart = getCart(customerId);
  if (cart.lines.length === 0) return { ok: false, reason: "empty_cart" };

  const res = db()
    .prepare("INSERT INTO orders (customer_id, total_cents, status) VALUES (?, ?, 'pending')")
    .run(customerId, cart.subtotalCents);
  const orderId = Number(res.lastInsertRowid);
  // What the order holds, as it was when it was placed: the cart's lines, kept with the order.
  const line = db().prepare(
    "INSERT INTO order_items (order_id, product_id, name, price_cents, quantity) VALUES (?, ?, ?, ?, ?)",
  );
  for (const l of cart.lines) line.run(orderId, l.productId, l.name, l.priceCents, l.quantity);

  if (cardNumber.replace(/\D/g, "") !== SUCCESS_CARD) {
    db().prepare("UPDATE orders SET status = 'payment_failed' WHERE id = ?").run(orderId);
    return { ok: false, reason: "payment_declined", orderId };
  }

  if (!paymentNotSettled()) applyPaymentEvent({ eventId: `evt_checkout_${orderId}`, orderId, type: "payment.succeeded" });
  db().prepare("DELETE FROM cart_items WHERE customer_id = ?").run(customerId);
  return { ok: true, orderId };
}

export type PaymentEvent = { eventId: string; orderId: number; type: string };

/**
 * Settles an order from a payment-provider event. Each event id is processed
 * at most once, and an order that is already paid is never credited again.
 */
export function applyPaymentEvent(event: PaymentEvent): "applied" | "duplicate" | "ignored" {
  const d = db();
  const seen = d.prepare("SELECT 1 FROM payment_events WHERE event_id = ?").get(event.eventId);
  if (seen) return "duplicate";
  d.prepare("INSERT INTO payment_events (event_id, order_id, type) VALUES (?, ?, ?)").run(
    event.eventId,
    event.orderId,
    event.type,
  );

  if (event.type !== "payment.succeeded") return "ignored";
  const order = d
    .prepare("SELECT id, customer_id AS customerId, total_cents AS totalCents, status FROM orders WHERE id = ?")
    .get(event.orderId) as
    | { id: number; customerId: number; totalCents: number; status: string }
    | undefined;
  if (!order || order.status === "paid") return "ignored";

  const paidBefore = d
    .prepare("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status = 'paid'")
    .get(order.customerId) as { n: number };
  d.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(order.id);

  const credit = d.prepare(
    "INSERT INTO loyalty_transactions (customer_id, order_id, points, reason) VALUES (?, ?, ?, ?)",
  );
  credit.run(order.customerId, order.id, purchasePoints(order.totalCents), "purchase");
  if (paidBefore.n === 0) {
    credit.run(order.customerId, order.id, WELCOME_POINTS, "welcome");
  }
  return "applied";
}

export function getAccount(customerId: number) {
  const d = db();
  const balance = d
    .prepare("SELECT COALESCE(SUM(points), 0) AS balance FROM loyalty_transactions WHERE customer_id = ?")
    .get(customerId) as { balance: number };
  const transactions = d
    .prepare(
      "SELECT id, order_id AS orderId, points, reason FROM loyalty_transactions WHERE customer_id = ? ORDER BY id",
    )
    .all(customerId);
  const orders = d
    .prepare("SELECT id, total_cents AS totalCents, status FROM orders WHERE customer_id = ? ORDER BY id")
    .all(customerId) as { id: number; totalCents: number; status: string }[];
  return { balance: balance.balance, transactions, orders, latestPaid: getLatestPaidOrder(customerId) };
}

/** The points recorded as credited to the customer in all, by reason: 0 before any order is paid. */
export function getCreditedInAll(customerId: number): { purchase: number; welcome: number } {
  const credited = (reason: string) =>
    (
      db()
        .prepare("SELECT COALESCE(SUM(points), 0) AS points FROM loyalty_transactions WHERE customer_id = ? AND reason = ?")
        .get(customerId, reason) as { points: number }
    ).points;
  return { purchase: credited("purchase"), welcome: credited("welcome") };
}

export type PaidOrderSummary = {
  /** How many of the customer's orders are paid. */
  paidOrders: number;
  id: number;
  totalCents: number;
  lines: { productId: number; name: string; quantity: number }[];
  /** The points credited to the customer for this order, as recorded, by reason. */
  purchasePointsCredited: number;
  welcomePointsCredited: number;
};

/** The customer's paid order with the highest order number (the one placed last of those paid): what it holds and the points recorded as credited for it, or null. */
export function getLatestPaidOrder(customerId: number): PaidOrderSummary | null {
  const d = db();
  const paid = d
    .prepare("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status = 'paid'")
    .get(customerId) as { n: number };
  const order = d
    .prepare(
      "SELECT id, total_cents AS totalCents FROM orders WHERE customer_id = ? AND status = 'paid' ORDER BY id DESC LIMIT 1",
    )
    .get(customerId) as { id: number; totalCents: number } | undefined;
  if (!order) return null;
  const lines = d
    .prepare("SELECT product_id AS productId, name, quantity FROM order_items WHERE order_id = ? ORDER BY product_id")
    .all(order.id) as { productId: number; name: string; quantity: number }[];
  const credited = (reason: string) =>
    (
      d
        .prepare("SELECT COALESCE(SUM(points), 0) AS points FROM loyalty_transactions WHERE order_id = ? AND reason = ?")
        .get(order.id, reason) as { points: number }
    ).points;
  return {
    paidOrders: paid.n,
    id: order.id,
    totalCents: order.totalCents,
    lines,
    purchasePointsCredited: credited("purchase"),
    welcomePointsCredited: credited("welcome"),
  };
}

/** A name as a test id, the same on every page: lower case words joined by hyphens, with nothing else in it. */
export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z]+/g, "-")
    .replace(/^-|-$/g, "");
