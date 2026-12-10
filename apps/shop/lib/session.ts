import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCustomer, type Customer } from "./shop";

// The cookie holds the customer id with a signature, so that nobody can be
// signed in as another customer by writing a number into it. The key is made
// when the server starts (or given as SHOP_SESSION_SECRET), so a restart signs
// everyone out; the shop's data starts afresh then anyway.
const COOKIE = "sid";
const held = globalThis as unknown as { shopSessionKey?: Buffer };

function key(): Buffer {
  held.shopSessionKey ??= process.env.SHOP_SESSION_SECRET ? Buffer.from(process.env.SHOP_SESSION_SECRET, "utf8") : randomBytes(32);
  return held.shopSessionKey;
}

const signature = (id: string) => createHmac("sha256", key()).update(`sid:${id}`).digest("base64url");

export async function currentCustomer(): Promise<Customer | null> {
  const [id = "", given = ""] = ((await cookies()).get(COOKIE)?.value ?? "").split(".");
  if (!/^[1-9][0-9]{0,15}$/.test(id) || !given) return null;
  const expected = Buffer.from(signature(id));
  const offered = Buffer.from(given);
  if (expected.length !== offered.length || !timingSafeEqual(expected, offered)) return null;
  return getCustomer(Number(id));
}

export async function requireCustomer(): Promise<Customer> {
  const customer = await currentCustomer();
  if (!customer) redirect("/login");
  return customer;
}

export async function signIn(customerId: number) {
  (await cookies()).set(COOKIE, `${customerId}.${signature(String(customerId))}`, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    // Behind https (the public deployment) the cookie is sent over https only.
    secure: process.env.SHOP_SECURE_COOKIES === "1",
  });
}

export async function signOut() {
  (await cookies()).delete(COOKIE);
}
