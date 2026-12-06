import { NextResponse } from "next/server";
import { listProducts } from "../../../lib/products";

/** Every product in the shop. */
export async function GET() {
  return NextResponse.json(await listProducts());
}
