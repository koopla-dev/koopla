// Runs once when the server starts: publishes koopla.json, so the dashboard
// shows the shop online before the first order is paid.
export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") {
    return;
  }
  const { app } = await import("./src/koopla");
  try {
    await app.connect(); // uses KOOPLA_TOKEN
    console.log("shop connected to the hub");
  } catch (error) {
    // Paying an order connects again, and says what's wrong on the page.
    console.error(`shop isn't connected: ${String(error)}`);
  }
}
