import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pairing } from "../src/pairing.ts";
import { Store } from "../src/store.ts";

test("direct remote desktop access requires an approved device cookie and revocation invalidates it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-direct-device-"));
  const store = new Store(directory);
  const endpoint = "https://tot.private.invalid";
  const pairing = new Pairing(store, {
    endpoint,
    localOrigins: new Set([endpoint, "http://127.0.0.1:4317"]),
  });
  pairing.requireRemoteDevices = true;
  const server = createServer(async (req, res) => {
    try {
      const access = await pairing.guard(req, res, new URL(req.url!, endpoint));
      if (!access) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ deviceId: access.device?.deviceId ?? null }));
    } catch (error) {
      res.writeHead(
        error && typeof error === "object" && "status" in error ? Number(error.status) : 500,
      );
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const call = (
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) =>
    new Promise<Response>((resolve, reject) => {
      const req = request(url, { method: options.method, headers: options.headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode,
              headers: Object.fromEntries(
                Object.entries(res.headers)
                  .filter((entry) => entry[1] !== undefined)
                  .map(([key, value]) => [
                    key,
                    Array.isArray(value) ? value.join(", ") : String(value),
                  ]),
              ),
            }),
          ),
        );
      });
      req.on("error", reject);
      req.end(options.body);
    });
  const headers = { Host: new URL(endpoint).host, Origin: endpoint };
  assert.equal((await call(`${base}/api/state`, { headers })).status, 401);
  for (const proxyHeader of [
    "x-forwarded-for",
    "x-forwarded-host",
    "forwarded",
    "tailscale-user-login",
  ]) {
    assert.equal(
      (
        await call(`${base}/api/state`, {
          headers: { Host: "127.0.0.1:4317", [proxyHeader]: "remote" },
        })
      ).status,
      401,
    );
  }
  const invitation = pairing.approve({ origin: endpoint, access: "control" });
  const paired = await call(`${base}/pairing/exchange`, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      "x-tot-instance": pairing.instanceId,
    },
    body: JSON.stringify({ code: invitation.code, deviceLabel: "Mac fixture" }),
  });
  assert.equal(paired.status, 201);
  assert.match(
    paired.headers.get("set-cookie")!,
    /HttpOnly; Secure; SameSite=Strict; Max-Age=34560000/,
  );
  const device = await paired.json();
  assert.equal(device.expiresAt, null);
  const cookie = { ...headers, Cookie: `tot-device=${device.accessToken}` };
  const approved = await call(`${base}/api/state`, { headers: cookie });
  assert.equal((await approved.json()).deviceId, device.deviceId);
  assert.match(approved.headers.get("set-cookie")!, /Max-Age=34560000/);
  assert.equal(
    (await call(`${base}/api/state`, { headers: { ...cookie, Origin: "https://foreign.invalid" } }))
      .status,
    401,
  );
  assert.equal(
    (await call(`${base}/api/state`, { headers: { ...cookie, "sec-fetch-site": "cross-site" } }))
      .status,
    401,
  );
  assert.equal(
    (await call(`${base}/api/machines/invite`, { method: "DELETE", headers: cookie })).status,
    403,
  );
  const changedProjects = `${base}/api/workbench/changed-projects`;
  const bearer = {
    ...headers,
    authorization: `Bearer ${device.accessToken}`,
    "x-tot-instance": pairing.instanceId,
  };
  assert.equal((await call(changedProjects, { headers })).status, 401);
  for (const auth of [cookie, bearer]) {
    assert.equal((await call(changedProjects, { headers: auth })).status, 200);
    assert.equal((await call(changedProjects, { method: "POST", headers: auth })).status, 403);
    assert.equal((await call(`${changedProjects}/other`, { headers: auth })).status, 403);
    assert.equal((await call(`${base}/api/prompt-stash`, { headers: auth })).status, 200);
    for (const path of ["/api/photo/adopt", "/api/prompt-stash", "/api/routines"]) {
      assert.equal((await call(`${base}${path}`, { method: "POST", headers: auth })).status, 200);
      assert.equal(
        (await call(`${base}${path}/other`, { method: "POST", headers: auth })).status,
        403,
      );
      assert.equal((await call(`${base}${path}`, { method: "DELETE", headers: auth })).status, 403);
    }
  }
  const readInvitation = pairing.approve({ origin: endpoint, access: "read" });
  const readPairing = await call(`${base}/pairing/exchange`, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      "x-tot-instance": pairing.instanceId,
    },
    body: JSON.stringify({ code: readInvitation.code, deviceLabel: "Read-only fixture" }),
  });
  assert.equal(readPairing.status, 201);
  const reader = await readPairing.json();
  for (const auth of [
    { ...headers, Cookie: `tot-device=${reader.accessToken}` },
    {
      ...headers,
      authorization: `Bearer ${reader.accessToken}`,
      "x-tot-instance": pairing.instanceId,
    },
  ]) {
    assert.equal((await call(`${base}/api/prompt-stash`, { headers: auth })).status, 200);
    for (const path of ["/api/photo/adopt", "/api/prompt-stash", "/api/routines"])
      assert.equal((await call(`${base}${path}`, { method: "POST", headers: auth })).status, 403);
  }
  pairing.revoke(device.deviceId);
  assert.equal((await call(`${base}/api/state`, { headers: cookie })).status, 401);
  assert.equal((await call(changedProjects, { headers: cookie })).status, 401);
  assert.equal((await call(changedProjects, { headers: bearer })).status, 401);
  // The local host retains management access; no remote grant is silently promoted.
  assert.equal(
    (await call(`${base}/api/state`, { headers: { Host: "127.0.0.1:4317" } })).status,
    200,
  );
});
