// sink, an http app on the team hub (ADR-0035 §13). It serves record at
// KOOPLA_APP_URL, appending each call to outbox.jsonl, and POST /tick on
// the same port publishes tick.sent.
import { readFileSync } from "node:fs";
import { koopla } from "@koopla/sdk";
import { loadEnvLocal, Message } from "../../daemon/message.ts";
import { control, record } from "../control.ts";

loadEnvLocal();
const url = new URL(process.env["KOOPLA_APP_URL"] ?? "");
const manifest = JSON.parse(readFileSync("koopla.json", "utf8")) as unknown;
const app = koopla({ name: "sink", manifest });
const tick = app.event("tick.sent", Message);

app.action("record", Message, (input, call) => {
  record({
    id: call.id,
    attempt: call.attempt,
    rule: call.rule,
    event: call.event,
    input,
  });
  return { recorded: true };
});

control(
  Number(url.port),
  { "/tick": async (input) => tick.publish(input) },
  (request) => app.fetch(request),
);
void app.connect().then(() => {
  console.log("sink ready");
});
