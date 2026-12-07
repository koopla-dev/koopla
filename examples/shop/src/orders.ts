// The shop's test orders, made up and held in memory. A real shop reads
// them from its database.

export interface Order {
  id: string;
  customer: { name: string; email: string };
  item: string;
  total: number;
  currency: string;
  /** The id of the order.paid event, once the order is paid. */
  paidEvent?: string;
  /**
   * True while order.paid is being published, so a second Pay, such as a
   * double-click, publishes nothing.
   */
  paying?: boolean;
}

/** The order the end-to-end test pays (ADR-0018 §3). Keep its id. */
export const FIRST_ORDER = "ord_1001";

function testOrders(): Map<string, Order> {
  const orders: Order[] = [
    {
      id: FIRST_ORDER,
      customer: { name: "Ana Pereira", email: "ana@example.com" },
      item: "Walnut desk organiser",
      total: 129.9,
      currency: "EUR",
    },
    {
      id: "ord_1002",
      customer: { name: "Jonas Berg", email: "jonas@example.com" },
      item: "Linen notebook, set of three",
      total: 42,
      currency: "EUR",
    },
    {
      id: "ord_1003",
      customer: { name: "Mei Tanaka", email: "mei@example.com" },
      item: "Brass desk lamp",
      total: 89.5,
      currency: "EUR",
    },
  ];
  return new Map(orders.map((order) => [order.id, order]));
}

// Next.js may load this module once per route bundle. Keeping the orders on
// globalThis gives the page and the Pay route the same ones.
const store = globalThis as { shopOrders?: Map<string, Order> };

/** The test orders, for this process. */
export const orders: Map<string, Order> = (store.shopOrders ??= testOrders());

/** The order.paid payload for an order: what the shop publishes when it's paid. */
export function orderPaidPayload(order: Order): {
  order: { id: string };
  customer: { email: string };
  total: number;
  currency: string;
} {
  return {
    order: { id: order.id },
    customer: { email: order.customer.email },
    total: order.total,
    currency: order.currency,
  };
}
