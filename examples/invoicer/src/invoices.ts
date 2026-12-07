// The invoicer's invoices, in memory. A real invoicer keeps them in its
// database; the example forgets them when it stops.
import { z } from "zod";

/** What create_invoice takes. koopla.json's input schema describes it too. */
export const CreateInvoiceInput = z.object({
  billTo: z.email(),
  amount: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export type CreateInvoiceInput = z.infer<typeof CreateInvoiceInput>;

/** An invoice, as create_invoice returns it and GET /invoices lists it. */
export interface Invoice {
  id: string;
  status: "open";
  billTo: string;
  amount: number;
  currency: string;
}

/**
 * The invoices, keyed by the call that created each one. The hub sends the
 * same call id on every retry, so a retried call gets the first invoice back
 * and creates no second one.
 */
export class Invoices {
  private readonly byCall = new Map<string, Invoice>();

  /** Creates the invoice for a call, or returns the one it already created. */
  create(input: CreateInvoiceInput, callId: string): Invoice {
    const created = this.byCall.get(callId);
    if (created !== undefined) {
      return created;
    }
    const invoice: Invoice = {
      id: `inv_${String(this.byCall.size + 1).padStart(4, "0")}`,
      status: "open",
      ...input,
    };
    this.byCall.set(callId, invoice);
    return invoice;
  }

  /** Every invoice, newest first. */
  list(): Invoice[] {
    return [...this.byCall.values()].reverse();
  }
}
