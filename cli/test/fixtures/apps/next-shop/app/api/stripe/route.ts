import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, orders } from "../../../lib/db";
import { verifyStripeEvent } from "../../../lib/stripe";

/** Stripe calls this when a checkout completes. */
export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature") ?? "";
  const event = verifyStripeEvent(await request.text(), signature);
  if (event === undefined) {
    return NextResponse.json({ error: "bad signature" }, { status: 400 });
  }
  if (event.type !== "checkout.session.completed") {
    return NextResponse.json({ received: true });
  }

  const orderId = event.data.object.metadata.orderId;
  await db.update(orders).set({ status: "paid" }).where(eq(orders.id, orderId));
  return NextResponse.json({ received: true });
}
