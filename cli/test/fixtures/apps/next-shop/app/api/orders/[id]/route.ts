import { NextResponse } from "next/server";
import { findOrder } from "../../../../lib/orders";

/** One order, with its lines. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const order = await findOrder(id);
  if (order === undefined) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json(order);
}
