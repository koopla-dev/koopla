// The window's only script. The page itself runs none (index.html's CSP):
// this preload, isolated from the page, draws the connection's state and the
// notifications the main process sends. It is CommonJS, as a sandboxed
// preload must be, and gets nothing else from Node or the main process.
import electron = require("electron");

interface Connection {
  readonly state: "idle" | "connecting" | "online" | "offline" | "closed";
  readonly error: string | undefined;
}

interface Received {
  readonly title: string;
  readonly body: string;
  readonly at: string;
}

/** What each state says, beside its dot. */
const label: Record<Connection["state"], string> = {
  idle: "Starting",
  connecting: "Connecting to the hub",
  online: "Connected",
  offline: "Offline: calls wait at the hub",
  closed: "Disconnected",
};

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`index.html has no #${id}`);
  return found;
}

function showConnection(connection: Connection): void {
  const status = element("status");
  status.dataset["state"] = connection.state;
  element("status-label").textContent = label[connection.state];
  element("status-detail").textContent = connection.error ?? "";
}

function showNotification(notification: Received): void {
  const item = document.createElement("li");
  const title = document.createElement("p");
  title.className = "title";
  title.textContent = notification.title;
  const body = document.createElement("p");
  body.className = "body";
  body.textContent = notification.body;
  const time = document.createElement("time");
  time.dateTime = notification.at;
  time.textContent = new Date(notification.at).toLocaleTimeString();
  item.append(title, body, time);
  element("notifications").prepend(item);
  element("empty").hidden = true;
}

// The main process sends each message after the page has loaded.
electron.ipcRenderer.on("notifier:connection", (_event, connection) => {
  showConnection(connection as Connection);
});
electron.ipcRenderer.on("notifier:notification", (_event, notification) => {
  showNotification(notification as Received);
});
