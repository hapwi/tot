import { connect, createServer, type Socket } from "node:net";

// A terminal may exit and another process can acquire its port. Connect to the upstream
// before checking the owner so a recycled port cannot receive a browser request.
export async function openTerminalPreviewRelay(
  address: string,
  loopback: string,
  port: number,
  stillOwned: (connectedAddress: string) => Promise<boolean>,
  externalPort = port,
) {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(port, loopback);
    sockets.add(client);
    sockets.add(upstream);
    const close = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("error", close).on("close", close);
    upstream.on("error", close).on("close", close);
    upstream.once("connect", async () => {
      if (!upstream.remoteAddress || !(await stillOwned(upstream.remoteAddress).catch(() => false)))
        return close();
      client.pipe(upstream).pipe(client);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(externalPort, address, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.unref();
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("Preview listener unavailable.");
  return {
    port: bound.port,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
