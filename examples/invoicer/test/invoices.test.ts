import { describe, expect, it } from "vitest";
import { CreateInvoiceInput, Invoices } from "../src/invoices.ts";

const input = { billTo: "ana@example.com", amount: 129.9, currency: "EUR" };

describe("Invoices", () => {
  it("creates an open invoice from the call's input", () => {
    const invoices = new Invoices();

    expect(invoices.create(input, "call_1")).toEqual({
      id: "inv_0001",
      status: "open",
      ...input,
    });
  });

  it("returns the first invoice for a retried call, and creates no second one", () => {
    const invoices = new Invoices();
    const first = invoices.create(input, "call_1");

    const retried = invoices.create({ ...input, amount: 1 }, "call_1");

    expect(retried).toBe(first);
    expect(invoices.list()).toEqual([first]);
  });

  it("lists the invoices newest first", () => {
    const invoices = new Invoices();
    const first = invoices.create(input, "call_1");
    const second = invoices.create(input, "call_2");

    expect(invoices.list()).toEqual([second, first]);
  });
});

describe("CreateInvoiceInput", () => {
  it("accepts what the rule maps from order.paid", () => {
    expect(CreateInvoiceInput.safeParse(input).success).toBe(true);
  });

  it.each([
    ["an address that isn't an email", { ...input, billTo: "ana" }],
    ["an amount of zero", { ...input, amount: 0 }],
    ["a currency that isn't ISO 4217", { ...input, currency: "eur" }],
  ])("refuses %s", (_name, value) => {
    expect(CreateInvoiceInput.safeParse(value).success).toBe(false);
  });
});
