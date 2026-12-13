// echo, a websocket app on a linked local hub (ADR-0035 §13). It serves
// record over the WebSocket it keeps open to its local hub, appending each
// call to outbox.jsonl, slowly once the test asks. The test drives it on
// CONTROL_PORT: POST /ping publishes ping.sent, POST /slow sets the delay.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { koopla } from "@koopla/sdk";
import { loadEnvLocal, Message } from "../../daemon/message.ts";
import { control, record } from "../control.ts";

loadEnvLocal();
const manifest = JSON.parse(readFileSync("koopla.json", "utf8")) as unknown;
const app = koopla({ name: "echo", manifest });
const ping = app.event("ping.sent", Message);
let delayMs = 0;

app.action("record", Message, async (input, call) => {
  await sleep(delayMs);
  record({
    id: call.id,
    attempt: call.attempt,
    rule: call.rule,
    event: call.event,
    input,
  });
  return { recorded: true };
});

app.onConnection((state) => {
  console.log(`echo ${state}`);
});

control(Number(process.env["CONTROL_PORT"]), {
  "/ping": async (input) => ping.publish(input),
  "/slow": (input) => {
    delayMs = (input as { ms: number }).ms;
    return Promise.resolve({ delayMs });
  },
});
void app.connect();
