// The invoicer's HTTP server: the hub's calls on POST /koopla, and the
// invoices it created on GET /invoices.
import { expressHandler } from "@koopla/sdk/express";
import express from "express";
import { app, invoices } from "./koopla.ts";

const port = Number(process.env["PORT"] ?? "3001");

const server = express();

// Before any body parser: the SDK checks the hub's signature on the raw body.
server.post("/koopla", expressHandler(app));

server.get("/invoices", (_req, res) => {
  res.json({ invoices: invoices.list() });
});

server.listen(port, () => {
  console.log(`invoicer listening on http://localhost:${String(port)}`);
});

// Publishes koopla.json, so the dashboard shows the invoicer online. When
// the hub can't be reached yet, the first call from the hub connects it.
try {
  await app.connect(); // uses KOOPLA_TOKEN
  console.log("invoicer connected to the hub");
} catch (error) {
  console.error(`invoicer isn't connected: ${String(error)}`);
}
