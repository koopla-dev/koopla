import express, { type Request } from "express";
import { expressHandler } from "@koopla/sdk/express";
import { app } from "./koopla.js";

interface Pay {
  invoiceId: string;
  card: string;
}

const server = express();
// Before any body parser: the SDK checks the hub's signature on the raw body.
server.use("/koopla", expressHandler(app));
server.use(express.json());

/** Takes a card payment. The SDK doesn't serve it. */
server.post("/pay", (req: Request<{}, { paid: boolean }, Pay>, res) => {
  res.json({ paid: req.body.card !== "" });
});

server.listen(4100);
