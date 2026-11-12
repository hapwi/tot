import type { Server } from "node:http";

/**
 * Tot's own model client keeps HTTP connections to the host's tool endpoint open for up to about
 * 90 seconds. Node closes an idle connection after 5, so a tool call made after a short pause could
 * land on a connection the host had just closed and fail with "error sending request", which the
 * model then reported as a broken connection. The host keeps idle connections open longer than
 * the client does, so the client always retires a connection first.
 */
export const IDLE_CONNECTION_MS = 120_000;

export function keepIdleConnections(server: Server) {
  server.keepAliveTimeout = IDLE_CONNECTION_MS;
  // Headers for a request on a kept connection must still be allowed to arrive after the idle time.
  server.headersTimeout = IDLE_CONNECTION_MS + 5_000;
  return server;
}
