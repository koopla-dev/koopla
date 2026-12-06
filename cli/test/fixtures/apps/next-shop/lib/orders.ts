import { eq } from "drizzle-orm";
import { db, orders } from "./db";
import type { Order } from "./types";

export async function findOrder(id: string): Promise<Order | undefined> {
  const [row] = await db.select().from(orders).where(eq(orders.id, id));
  if (row === undefined) return undefined;
  return { ...row, lines: [] };
}
