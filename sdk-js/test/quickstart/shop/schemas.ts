import { z } from "zod";

export const OrderPaid = z.object({
  order: z.object({ id: z.string() }),
  customer: z.object({ email: z.email() }),
  total: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const RefundInput = z.object({
  orderId: z.string(),
  reason: z.string().optional(),
});
