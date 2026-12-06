import { Router, type Request, type Response } from "express";

/** An order, as other apps see it. */
export interface Order {
  id: string;
  status: "open" | "paid" | "cancelled";
  /** In cents. */
  total: number;
  placedAt: Date;
}

interface PlaceOrder {
  items: { sku: string; quantity: number }[];
  note?: string;
}

export const ordersRouter = Router();

/** Every open order. */
ordersRouter.get("/", (_req, res: Response<Order[]>) => {
  res.json([]);
});

/** Places an order. */
ordersRouter.post("/", (req: Request<{}, Order, PlaceOrder>, res) => {
  const order: Order = {
    id: "o_1",
    status: "open",
    total: req.body.items.length * 100,
    placedAt: new Date(),
  };
  res.status(201).json(order);
});

/** One order. */
ordersRouter.get("/:id", (req, res) => {
  const order: Order = {
    id: req.params.id,
    status: "open",
    total: 0,
    placedAt: new Date(),
  };
  res.json(order);
});

ordersRouter.delete("/:id", (_req, res) => {
  res.status(204).end();
});
