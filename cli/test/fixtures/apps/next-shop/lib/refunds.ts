import { eq } from "drizzle-orm";
import { db, orders, refunds } from "./db";
import type { Refund } from "./types";

/** Why a refund can't be made. */
export class RefundError extends Error {
  constructor(
    readonly orderId: string,
    message: string,
  ) {
    super(message);
    this.name = "RefundError";
  }
}

/** How much of an order can still be refunded, in cents. */
async function refundable(orderId: string): Promise<number> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (order === undefined) throw new RefundError(orderId, "no such order");
  if (order.status !== "paid") {
    throw new RefundError(orderId, `the order is ${order.status}`);
  }
  const done = await db
    .select()
    .from(refunds)
    .where(eq(refunds.orderId, orderId));
  return order.total - done.reduce((sum, r) => sum + r.amount, 0);
}

/** Refunds part or all of a paid order. */
export async function createRefund(
  orderId: string,
  amount: number,
  reason: string,
): Promise<Refund> {
  if (amount <= 0) throw new RefundError(orderId, "amount must be positive");
  const left = await refundable(orderId);
  if (amount > left) {
    throw new RefundError(orderId, `only ${String(left)} can be refunded`);
  }
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(refunds)
    .values({ id, orderId, amount, reason })
    .returning();
  if (row === undefined) throw new RefundError(orderId, "nothing was saved");
  return { id: row.id, orderId, amount: row.amount, createdAt: row.createdAt };
}
