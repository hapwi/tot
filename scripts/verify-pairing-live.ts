import { isRecord } from "../src/shared/json.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Pairing, pairingOrigin } from "../src/pairing.ts";

if (process.argv.length !== 4)
  throw new Error(
    "Usage: node scripts/verify-pairing-live.ts TOT_HOST_HTTPS_ORIGIN CLIENT_HTTPS_ORIGIN",
  );
const upstream = pairingOrigin(process.argv[2]);
if (!upstream.startsWith("https:"))
  throw new Error("Verification requires the approved private HTTPS origin.");
const origin = pairingOrigin(process.argv[3]);
if (!origin.startsWith("https:"))
  throw new Error("Verification requires the approved HTTPS client origin.");
const directory = mkdtempSync(join(tmpdir(), "tot-live-pairing-"));
const store = new Store(directory);
let pairing: Pairing | undefined;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!pairing) throw new Error("Verification pairing is not ready.");
    if (req.headers.host !== new URL(pairing.endpoint).host) throw new Error("Host rejected.");
    const access = await pairing.guard(req, res, url);
    if (!access) return;
    if (
      req.method !== "GET" ||
      !["/api/state", "/api/agents", "/api/events"].includes(url.pathname)
    )
      throw new Error("Read-only verification facade.");
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const response = await fetch(new URL(`${url.pathname}${url.search}`, upstream), {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]),
    });
    res.writeHead(response.status, {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    if (url.pathname === "/api/events") pairing.stream(access.device, res);
    if (!response.body) throw new Error("The upstream response has no body.");
    for await (const bytes of response.body) {
      if (res.destroyed) break;
      res.write(bytes);
    }
    res.end();
  } catch (error) {
    if (!res.headersSent)
      res.writeHead(isRecord(error) && typeof error.status === "number" ? error.status : 502);
    res.end();
  }
});
try {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}`;
  pairing = new Pairing(store, { endpoint, localOrigins: new Set() });
  const invitation = pairing.approve({
    origin,
    access: "read",
    label: "Disposable live verification",
  });
  const response = await fetch(`${endpoint}/pairing/exchange`, {
    method: "POST",
    headers: {
      Origin: origin,
      "X-Tot-Instance": invitation.instanceId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ code: invitation.code, deviceLabel: "Read-only verification" }),
  });
  assert.equal(response.status, 201);
  const device: unknown = await response.json();
  assert.ok(
    isRecord(device) &&
      typeof device.instanceId === "string" &&
      typeof device.accessToken === "string" &&
      typeof device.deviceId === "string",
  );
  const headers = {
    Origin: origin,
    "X-Tot-Instance": device.instanceId,
    Authorization: `Bearer ${device.accessToken}`,
  };
  const stateResponse = await fetch(`${endpoint}/api/state`, { headers });
  assert.equal(stateResponse.status, 200);
  const state: unknown = await stateResponse.json();
  assert.ok(
    isRecord(state) &&
      isRecord(state.connection) &&
      typeof state.connection.expiresAt === "number" &&
      state.connection.expiresAt > Date.now(),
  );
  assert.ok(
    isRecord(state.discovery) &&
      Array.isArray(state.discovery.projects) &&
      state.discovery.projects.length > 0,
  );
  const agentsResponse = await fetch(`${endpoint}/api/agents?refresh=1`, {
    headers,
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(agentsResponse.status, 200);
  const agents: unknown = await agentsResponse.json();
  assert.ok(isRecord(agents) && Array.isArray(agents.agents));
  assert.ok(
    agents.errors === undefined || (Array.isArray(agents.errors) && agents.errors.length === 0),
  );
  const stream = await fetch(`${endpoint}/api/events`, { headers });
  assert.equal(stream.status, 200);
  assert.ok(stream.body);
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /data:/);
  pairing.revoke(device.deviceId);
  assert.equal((await reader.read()).done, true);
  assert.equal((await fetch(`${endpoint}/api/state`, { headers })).status, 401);
  console.log(
    JSON.stringify({
      privateHttpsState: 200,
      authorizedT3Connection: true,
      freshT3Read: 200,
      t3ReadErrors: 0,
      pairedSSE: 200,
      revokedAccess: 401,
      disposableDirectoryRemovedOnExit: true,
    }),
  );
} finally {
  pairing?.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
