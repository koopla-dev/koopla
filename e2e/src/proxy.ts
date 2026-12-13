// A TCP proxy the test controls, between a linked local hub and its team
// hub (ADR-0035 §13): it counts the connections it carries, and can cut
// them and refuse new ones, as a dropped network does.
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { freePort } from "./ports.ts";

export class Proxy {
  private readonly open = new Set<Socket>();
  private refusing = false;
  /** Every connection accepted, refused ones too. */
  accepted = 0;

  private constructor(
    private readonly server: Server,
    readonly url: string,
  ) {}

  /** Starts a proxy on a free loopback port to target's host and port. */
  static async start(target: string): Promise<Proxy> {
    const { hostname, port } = new URL(target);
    const listen = await freePort();
    const proxy: { current?: Proxy } = {};
    const server = createServer((client) => {
      proxy.current?.carry(client, hostname, Number(port));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(listen, "127.0.0.1", resolve);
    });
    proxy.current = new Proxy(server, `http://127.0.0.1:${String(listen)}`);
    return proxy.current;
  }

  private carry(client: Socket, host: string, port: number): void {
    this.accepted++;
    if (this.refusing) {
      client.destroy();
      return;
    }
    const upstream = createConnection({ host, port });
    for (const socket of [client, upstream]) {
      this.open.add(socket);
      socket.on("close", () => this.open.delete(socket));
      socket.on("error", () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  }

  /** Cuts every connection it carries, and refuses new ones until resume. */
  cut(): void {
    this.refusing = true;
    for (const socket of this.open) socket.destroy();
    this.open.clear();
  }

  /** Carries new connections again. */
  resume(): void {
    this.refusing = false;
  }

  close(): Promise<void> {
    this.cut();
    return new Promise((resolve) =>
      this.server.close(() => {
        resolve();
      }),
    );
  }
}
