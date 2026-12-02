import { getProducts, money, purchasePoints, WELCOME_POINTS } from "@/lib/shop";

/** A name as a test id: lower case words joined by hyphens, with nothing else in it. */
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * The loyalty programme, open to anyone. Every number on it is worked out by the
 * shop's own rules (`purchasePoints`, `WELCOME_POINTS`), the same ones that credit
 * points when an order is paid: what it shows is what a customer would be given.
 */
export default function RewardsPage() {
  return (
    <>
      <h1>Rewards</h1>
      <p>
        Welcome bonus on a first paid order: <strong data-testid="welcome-bonus">{WELCOME_POINTS}</strong> points
      </p>
      <h2>Points for an order of one item</h2>
      <p>Points are counted on the order total: one point per whole dollar.</p>
      <table>
        <thead>
          <tr>
            <th>Product</th>
            <th>Price</th>
            <th>Points for this item alone</th>
          </tr>
        </thead>
        <tbody>
          {getProducts().map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{money(p.priceCents)}</td>
              <td data-testid={`points-${slug(p.name)}`}>{purchasePoints(p.priceCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
