import { z } from "zod";

/** The payload of order.paid. koopla.json's event schema describes it too. */
export const OrderPaid = z.object({
  order: z.object({ id: z.string() }),
  customer: z.object({ email: z.email() }),
  total: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
