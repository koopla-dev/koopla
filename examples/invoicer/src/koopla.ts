// The invoicer joins the hub here: it serves one action, create_invoice.
import { koopla } from "@koopla/sdk";
import { CreateInvoiceInput, Invoices, type Invoice } from "./invoices.ts";

export const invoices = new Invoices();

export const app = koopla({ name: "invoicer" });

// actions other apps can call
app.action("create_invoice", CreateInvoiceInput, (input, call): Invoice =>
  invoices.create(input, call.id),
);
