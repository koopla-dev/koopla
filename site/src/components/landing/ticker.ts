/** The ticker's six sample calls (Main.dc.html; spec §13). Sample data. */
export interface TickerCall {
  readonly from: string;
  readonly to: string;
  readonly status: string;
  readonly ok: boolean;
}

export const CALLS: readonly TickerCall[] = [
  {
    from: "shop.order.paid",
    to: "invoicer.create_invoice",
    status: "✓ 38 ms",
    ok: true,
  },
  {
    from: "notes.entry.saved",
    to: "crm.upsert_contact",
    status: "✓ 112 ms",
    ok: true,
  },
  {
    from: "invoicer.invoice.paid",
    to: "mailer.send_receipt",
    status: "✓ 64 ms",
    ok: true,
  },
  {
    from: "stock.level.low",
    to: "calendar.create_event",
    status: "✓ 51 ms",
    ok: true,
  },
  {
    from: "crm.contact.updated",
    to: "budget.sync_row",
    status: "↻ retry 2/5",
    ok: false,
  },
  {
    from: "shop.refund.created",
    to: "invoicer.void_invoice",
    status: "✓ 29 ms",
    ok: true,
  },
];
