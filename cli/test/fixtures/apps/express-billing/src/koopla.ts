// What billing declares through the SDK: one action and one event.
import { koopla } from "@koopla/sdk";
import { typed } from "./typed.js";

/** An invoice, as other apps see it. */
export interface Invoice {
  id: string;
  orderId: string;
  /** In cents. */
  total: number;
}

export const app = koopla({ name: "billing" });

/** Creates the invoice for an order. */
app.action(
  "create_invoice",
  typed<{ orderId: string; total: number }>(),
  async (input): Promise<Invoice> => ({ id: "inv_1", ...input }),
);

/** An invoice was paid in full. */
export const invoicePaid = app.event("invoice.paid", typed<Invoice>());
