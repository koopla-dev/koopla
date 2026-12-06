import express from "express";
import { ordersRouter } from "./orders.js";

const server = express();
server.use(express.json());
server.use("/api/orders", ordersRouter);

server.get("/health", (_req, res) => {
  res.json({ ok: true });
});

server.listen(4000);
