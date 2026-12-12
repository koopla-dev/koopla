// receiver, a websocket app in Node for the local daemon's test (ADR-0032
// §9): no Electron. It serves record over the WebSocket it keeps open to
// the hub, and appends each call to outbox.jsonl in its working folder.
import { appendFileSync, readFileSync } from "node:fs";
import { koopla } from "@koopla/sdk";
import { loadEnvLocal, Message } from "../message.ts";

loadEnvLocal();
const manifest = JSON.parse(readFileSync("koopla.json", "utf8")) as unknown;
const app = koopla({ name: "receiver", manifest });

app.action("record", Message, (input, call) => {
  const entry = { id: call.id, attempt: call.attempt, input };
  appendFileSync("outbox.jsonl", `${JSON.stringify(entry)}\n`, "utf8");
  return { recorded: true };
});

app.onConnection((state) => {
  console.log(`receiver ${state}`);
});
void app.connect();
