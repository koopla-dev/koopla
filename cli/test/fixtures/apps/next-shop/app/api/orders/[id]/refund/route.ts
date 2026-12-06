import { NextResponse } from "next/server";
import { createRefund } from "../../../../../lib/refunds";

/** What a refund request carries. */
interface RefundRequest {
  /** In the order's currency, in cents. */
  amount: number;
  /** Free text from the support form. */
  reason: any;
}

/** Refunds an order, in full or in part. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body: RefundRequest = await request.json();
  const refund = await createRefund(id, body.amount, String(body.reason));
  return NextResponse.json(refund);
}
