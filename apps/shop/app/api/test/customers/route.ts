import { createCustomer, deleteCustomerByEmail } from "@/lib/shop";

const notFound = () => new Response("Not found", { status: 404 });

/**
 * Test fixture: creates a customer with no orders and no loyalty history.
 * The same key always yields the same identity; calling it again resets that
 * customer. Only available when the server runs with TEST_MODE=1.
 */
export async function POST(request: Request) {
  if (process.env.TEST_MODE !== "1") return notFound();
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key.toLowerCase().replace(/[^a-z0-9-]/g, "-") : "";
  if (!key) return Response.json({ error: "key is required" }, { status: 400 });

  const email = `${key}@fixtures.test`;
  const password = `pw-${key}`;
  const name = `Test Customer ${key}`;
  deleteCustomerByEmail(email);
  const customer = createCustomer(email, name, password);
  return Response.json({ id: customer.id, email, password, name });
}

// Without test mode the fixture is not there, whatever the method: every method answers as for an address the shop
// does not have, and not "method not allowed", which would say that something is there.
const otherMethod = () => (process.env.TEST_MODE === "1" ? new Response("Method not allowed", { status: 405, headers: { allow: "POST" } }) : notFound());
export const GET = otherMethod;
export const HEAD = otherMethod;
export const PUT = otherMethod;
export const PATCH = otherMethod;
export const DELETE = otherMethod;
export const OPTIONS = otherMethod;
