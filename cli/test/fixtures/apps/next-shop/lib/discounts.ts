"use server";

export interface DiscountInput {
  /** What customers type at checkout. */
  code: string;
  percent: number;
  expiresAt?: string;
}

export interface Discount {
  id: string;
  code: string;
  percent: number;
  active: boolean;
}

/** Creates a discount code. */
export async function createDiscount(input: DiscountInput): Promise<Discount> {
  return { id: crypto.randomUUID(), code: input.code, percent: input.percent, active: true };
}
