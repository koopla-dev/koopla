import { Router } from "express";

export const ordersRouter = Router();

/** Every open order. */
ordersRouter.get("/", (_req, res) => {
  res.json([]);
});

/** Places an order. */
ordersRouter.post("/", (req, res) => {
  const order = {
    id: "o_1",
    status: "open",
    total: req.body.items.length * 100,
    placedAt: new Date(),
  };
  res.status(201).json(order);
});

/** One order. */
ordersRouter.get("/:id", (req, res) => {
  const order = {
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
