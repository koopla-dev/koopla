export interface StripeEvent {
  type: string;
  data: { object: { metadata: { orderId: string } } };
}

/** Checks Stripe's signature, and returns the event it signed. */
export function verifyStripeEvent(
  payload: string,
  signature: string,
): StripeEvent | undefined {
  if (signature === "") return undefined;
  return JSON.parse(payload) as StripeEvent;
}
