import { paymentEventAccepted, SIGNATURE_HEADER } from "@/lib/payment-events";
import { applyPaymentEvent } from "@/lib/shop";

// Receives payment-provider events. The provider is simulated inside the shop, so outside test mode an event is
// taken only with the signature only the running shop can make (lib/payment-events.ts).
export async function POST(request: Request) {
  const raw = await request.text();
  if (!paymentEventAccepted(raw, request.headers.get(SIGNATURE_HEADER))) {
    return Response.json({ error: "the event is not signed by the payment provider" }, { status: 401 });
  }
  let body: { eventId?: unknown; orderId?: unknown; type?: unknown } | null;
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    body = null;
  }
  if (
    !body ||
    typeof body.eventId !== "string" ||
    typeof body.orderId !== "number" ||
    typeof body.type !== "string"
  ) {
    return Response.json({ error: "eventId, orderId and type are required" }, { status: 400 });
  }
  const outcome = applyPaymentEvent({ eventId: body.eventId, orderId: body.orderId, type: body.type });
  return Response.json({ outcome });
}
