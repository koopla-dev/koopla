/** An order, as other apps see it. */
export interface Order {
  id: string;
  status: "open" | "paid" | "refunded";
  /** In cents. */
  total: number;
  currency: string;
  lines: OrderLine[];
  createdAt: Date;
}

export interface OrderLine {
  sku: string;
  quantity: number;
  /** In cents, per item. */
  price: number;
}

export interface Refund {
  id: string;
  orderId: string;
  /** In cents. */
  amount: number;
  createdAt: Date;
}
