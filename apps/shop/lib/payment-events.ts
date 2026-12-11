import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Who may report a payment to the shop. The payment provider is simulated inside the shop (checkout settles its
// own payments), so an event from outside is taken only if it is signed with a key the running shop makes when it
// starts and gives to nobody: outside test mode, nobody outside the shop can mark an order paid. In test mode an
// unsigned event is still taken, as the test fixtures and the demonstrations expect.
const held = globalThis as unknown as { shopPaymentEventKey?: Buffer };
const key = () => (held.shopPaymentEventKey ??= randomBytes(32));

/** The header an event's signature comes in: "sha256=" and the HMAC of the body, in hex. */
export const SIGNATURE_HEADER = "x-payment-signature";

/** Whether an event's body may be taken: signed with the shop's key, or, in test mode only, not signed at all. */
export function paymentEventAccepted(body: string, signature: string | null): boolean {
  if (signature === null) return process.env.TEST_MODE === "1";
  const expected = Buffer.from(`sha256=${createHmac("sha256", key()).update(body, "utf8").digest("hex")}`);
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
