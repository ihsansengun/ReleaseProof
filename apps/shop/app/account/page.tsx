import { requireCustomer } from "@/lib/session";
import { getAccount, getCreditedInAll, money, slug } from "@/lib/shop";

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string }>;
}) {
  const customer = await requireCustomer();
  const account = getAccount(customer.id);
  const creditedInAll = getCreditedInAll(customer.id);
  const { order } = await searchParams;

  return (
    <>
      <h1>Account overview</h1>
      {order && (
        <p role="status" className="notice">
          Order #{order} confirmed. Thank you for your purchase.
        </p>
      )}
      <p>
        Signed in as {customer.name} ({customer.email})
      </p>

      <h2>Loyalty</h2>
      <p>
        Loyalty balance: <strong data-testid="loyalty-balance">{account.balance}</strong> points
      </p>
      <p>
        Points credited to you in all: purchase points{" "}
        <strong data-testid="purchase-points-credited">{creditedInAll.purchase}</strong>, welcome bonus{" "}
        <strong data-testid="welcome-points-credited">{creditedInAll.welcome}</strong>.
      </p>

      <h2>Latest paid order</h2>
      {account.latestPaid === null ? (
        <p>
          No paid orders yet (<span data-testid="paid-orders-count">0</span> paid orders).
        </p>
      ) : (
        <section aria-label="Latest paid order">
          <p>
            Paid orders: <strong data-testid="paid-orders-count">{account.latestPaid.paidOrders}</strong>
          </p>
          {account.latestPaid.lines.length === 0 ? (
            // An order placed before orders kept their products: what it held is not known, and is not shown as nothing.
            <p>
              Order #{account.latestPaid.id}, {money(account.latestPaid.totalCents)}: what it holds was not recorded.
            </p>
          ) : (
            <>
              <p>
                Order #{account.latestPaid.id}, {money(account.latestPaid.totalCents)}, holds{" "}
                <strong data-testid="latest-order-line-count">{account.latestPaid.lines.length}</strong>{" "}
                {account.latestPaid.lines.length === 1 ? "product" : "products"}:
              </p>
              <ul>
                {account.latestPaid.lines.map((l) => (
                  <li key={l.productId}>
                    {l.name} × <span data-testid={`latest-order-quantity-${slug(l.name)}`}>{l.quantity}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p>
            Points credited for this order: purchase points{" "}
            <strong data-testid="latest-order-purchase-points">{account.latestPaid.purchasePointsCredited}</strong>,
            welcome bonus{" "}
            <strong data-testid="latest-order-welcome-points">{account.latestPaid.welcomePointsCredited}</strong>.
          </p>
        </section>
      )}

      <h2>Orders</h2>
      {account.orders.length === 0 ? (
        <p>No orders yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {account.orders.map((o) => (
              <tr key={o.id}>
                <td>#{o.id}</td>
                <td>{money(o.totalCents)}</td>
                <td>{o.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
