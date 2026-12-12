// The notifier's Electron main process: the window, the desktop notification
// and quitting. It holds the token; the window only gets the connection's
// state and the notifications, through the preload.
import "./env.js";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { ConnectionState } from "@koopla/sdk";
import { app as electron, BrowserWindow, Notification } from "electron";
import { app as notifier, notifications, type Received } from "./koopla.js";

/** The messages the window takes (src/preload.cts). */
const channel = {
  connection: "notifier:connection",
  notification: "notifier:notification",
} as const;

let window: BrowserWindow | undefined;
const received: Received[] = [];
let connection: { state: ConnectionState; error: string | undefined } = {
  state: "idle",
  error: undefined,
};

notifications.onShow((notification) => {
  received.unshift(notification);
  if (Notification.isSupported()) {
    new Notification({
      title: notification.title,
      body: notification.body,
    }).show();
  }
  window?.webContents.send(channel.notification, notification);
});

notifier.onConnection((state, error) => {
  connection = { state, error: error?.message };
  if (state === "offline" && error !== undefined) {
    console.error(`notifier is offline: ${error.message}`);
  }
  window?.webContents.send(channel.connection, connection);
});

function openWindow(): void {
  const opened = new BrowserWindow({
    width: 420,
    height: 560,
    minWidth: 320,
    minHeight: 240,
    title: "Notifier",
    webPreferences: {
      preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The window shows one local page: no new windows, no navigation.
  opened.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  opened.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  // A page that loads again starts empty: send it what it missed.
  opened.webContents.on("did-finish-load", () => {
    opened.webContents.send(channel.connection, connection);
    for (const notification of [...received].reverse()) {
      opened.webContents.send(channel.notification, notification);
    }
  });
  opened.on("closed", () => {
    window = undefined;
  });
  window = opened;
  void opened.loadFile(
    fileURLToPath(new URL("../index.html", import.meta.url)),
  );
}

// Closing the window quits, on every platform, so a closed notifier is
// offline and the hub holds its calls until it opens again.
electron.on("window-all-closed", () => {
  electron.quit();
});
electron.on("before-quit", () => {
  notifier.close();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    electron.quit();
  });
}

// Electron emits ready only once this module has finished evaluating, so a
// top-level await on it would never end.
void electron.whenReady().then(async () => {
  openWindow();
  try {
    // Keeps the connection open and reconnects until close().
    await notifier.connect();
    console.log("notifier connected to the hub");
  } catch (error) {
    console.error(`notifier isn't connected yet: ${String(error)}`);
  }
});
