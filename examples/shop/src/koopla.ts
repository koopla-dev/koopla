// The shop joins the hub here: it publishes one event, order.paid.
import { koopla } from "@koopla/sdk";
import { OrderPaid } from "./schemas";

export const app = koopla({ name: "shop" });

// events this app publishes
export const orderPaid = app.event("order.paid", OrderPaid);
