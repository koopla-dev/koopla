import { createServer } from "node:net";

/** A loopback port that is free now, found as dashboard/e2e/run.ts does. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") {
          reject(new Error("The system gave no free port."));
        } else {
          resolve(address.port);
        }
      });
    });
  });
}
