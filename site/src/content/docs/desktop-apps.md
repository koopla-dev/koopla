---
title: Desktop apps
description: Connect a desktop app, such as an Electron app, that dials out to its hub over WebSocket. Calls made while it is closed wait at the hub and arrive when it opens again.
---

A desktop app has no address the hub can call. It opens a WebSocket to its hub instead and takes its calls on that connection. It uses `@koopla/sdk` as a web app does ([Web apps](/docs/web-apps/)): this page covers only what differs. The examples come from the notifier, an Electron app in the repo's `examples/` folder that shows a desktop notification for each order paid in the shop.

Desktop apps need the hub and `@koopla/sdk` 0.2 or later.

## Set the transport

In `koopla.json`, set the transport to `websocket`, with no URL:

```json title="koopla.json" check="manifest"
{
  "koopla": "0.1",
  "app": "notifier",
  "version": "1.0.0",
  "transport": { "kind": "websocket" },
  "actions": {
    "show_notification": {
      "input": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "body": { "type": "string" }
        },
        "required": ["title", "body"]
      },
      "output": {
        "type": "object",
        "properties": { "shown": { "type": "boolean" } },
        "required": ["shown"]
      },
      "idempotent": true
    }
  },
  "events": {}
}
```

[`koopla init`](/docs/cli/init/) writes an `http` transport on a first run. Change it to `websocket` once; later runs keep it. [`koopla pair`](/docs/cli/pair/) pairs the app as for a web app and saves its token in `.env.local`. It ignores `KOOPLA_APP_URL` for a `websocket` app, as the SDK does.

Nothing else changes in code: declare actions and events with `app.action` and `app.event`, and publish events with `publish`. The app never mounts `app.fetch`.

## Connect from the main process

Create the app and connect in Electron's main process, never in a window. The token stays there: a window is a web page, and it couldn't send the token to the hub anyway.

```ts title="src/main.ts"
import "./env.js"; // loads .env.local first
import { app as electron } from "electron";
import { app } from "./koopla.js";

electron.on("before-quit", () => {
  app.close();
});

void electron.whenReady().then(async () => {
  openWindow();
  try {
    await app.connect(); // KOOPLA_HUB and KOOPLA_TOKEN
  } catch (error) {
    console.error(`notifier isn't connected yet: ${String(error)}`);
  }
});
```

- **`connect()` publishes `koopla.json`, then opens the connection.** Its promise settles with the first attempt, as for a web app. From then on, the SDK keeps the app connected until `close()`: after a failure it tries again after 1 second, doubling up to 60 seconds. So an app that starts while its hub is down comes online when the hub does.
- **It stops trying** when retrying can't help: the token was revoked or lacks a scope, or `koopla.json` is invalid, doesn't match the code, or conflicts with the version the hub has. Run `koopla pair` again, or fix `koopla.json`, and restart the app.
- **`close()`** closes the connection at once, so the hub shows the app offline. Call it on `before-quit`.
- **Don't `await` at the top level of Electron's main module.** Electron emits `ready` only once that module has finished loading, so `await electron.whenReady()` there never ends.
- **Pass the manifest yourself.** The SDK reads `koopla.json` from the working directory by default, and a packaged app's working directory isn't its folder. Read it beside your code and pass it as `manifest`, as the notifier does.
- **The SDK never reads `.env` files.** Load `.env.local` with `process.loadEnvFile()` in a module that the main module imports first, before `koopla()` runs. Variables already set win.

The SDK needs a global `WebSocket` whose constructor takes headers: Node 22.4 or later, and Electron's main process. Without one, `connect()` fails with a `ConfigError`.

## Show the connection

`app.connection` says where the connection stands, and `app.onConnection()` calls you on every change, with the error behind `offline` or `closed`. It returns a function that removes the listener.

```ts
app.onConnection((state, error) => {
  window?.webContents.send("notifier:connection", {
    state,
    error: error?.message,
  });
});
```

| `connection` | Means                                                                                 |
| ------------ | ------------------------------------------------------------------------------------- |
| `idle`       | `connect()` hasn't run yet                                                            |
| `connecting` | an attempt is running: publishing `koopla.json`, then opening the connection          |
| `online`     | the connection is open, and calls arrive on it                                        |
| `offline`    | the connection closed or the attempt failed. The SDK tries again after its backoff    |
| `closed`     | `close()` ran, or an error that retrying can't fix stopped it. `error` says which one |

## While the app is closed

The hub shows a `websocket` app online exactly while it has a connection open, and offline the moment it closes.

- **Calls wait at the hub.** While the app is offline, the hub sends it nothing and holds its calls, for up to 72 hours. When it connects again, each one goes out as attempt 1, in order.
- **Offline isn't failing.** A held call makes no attempt, so the app shows no failing calls, and nothing it holds pauses a rule.
- **A call cut off by a close may have run.** If the connection closes after the hub sent a call and before the answer, the hub records the attempt as interrupted, and retries it only when the action is `idempotent`. Use `call.id` to run each call once: the notifier remembers the ids it has shown.

Events don't wait: `publish` makes one attempt over HTTPS, as for a web app, and rejects with a `HubUnreachableError` when the hub can't be reached.

## The wire

The SDK speaks the protocol for you. To write a client in another language, [spec §7, "Over WebSocket"](/spec/0.1/#over-websocket) has all of it: the handshake on `GET /api/v1/apps/{app}/socket` with the app's token and the `koopla.v1` subprotocol, the `ping` every 30 seconds, and the close codes. The route answers [`409 not_websocket`](/docs/errors/not-websocket/) when the app's current manifest has another transport.
