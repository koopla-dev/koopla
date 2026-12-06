// The "Add the SDK" sample of the Docs quickstart artboard
// (design/source/Docs.dc.html), as it is. Only the refunds import and the
// last two lines are not on the artboard: the sample uses refunds without
// importing it, and leaves out the line that serves calls (ADR-0011 §1).
import { koopla } from "../../../src/index.js";
import { refunds } from "./refunds.js";
import { OrderPaid, RefundInput } from "./schemas.js";

const app = koopla({ name: "shop" });

// events this app publishes
app.event("order.paid", OrderPaid);

// actions other apps can call
// eslint-disable-next-line @typescript-eslint/require-await -- the artboard's sample, as it is
app.action("refund_order", RefundInput, async (input) => {
  return refunds.create(input);
});

await app.connect(); // uses KOOPLA_TOKEN

export const POST = app.fetch;
export { app };
