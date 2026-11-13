import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pairing } from "../src/pairing.ts";
import { Store } from "../src/store.ts";

test("paired browser transport accepts control devices through cookies and bearer tokens", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-browser-auth-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const endpoint = "https://private.example";
  const pairing = new Pairing(store, { endpoint, localOrigins: new Set() });
  pairing.requireRemoteDevices = true;
  const request = (method: string, headers: Record<string, string>) => {
    const req = new IncomingMessage(new Socket());
    req.method = method;
    req.headers = {
      host: "private.example",
      origin: endpoint,
      "sec-fetch-site": "same-origin",
      ...headers,
    };
    return req;
  };
  async function approve(access: "read" | "control") {
    const grant = pairing.approve({ origin: endpoint, label: "Mac fixture", access });
    const req = request("POST", {
      "x-tot-instance": pairing.instanceId,
      "content-type": "application/json",
    });
    req.push(JSON.stringify({ code: grant.code, deviceLabel: "Mac fixture" }));
    req.push(null);
    const res = new ServerResponse(req);
    let body = "";
    t.mock.method(res, "end", (value?: string) => {
      body = value ?? "";
      return res;
    });
    await pairing.guard(req, res, new URL(endpoint + "/pairing/exchange"));
    return JSON.parse(body) as { accessToken: string; deviceId: string };
  }
  const full = await approve("control");
  const read = await approve("read");
  for (const mode of ["cookie", "bearer"] as const) {
    const headers = (device: typeof full): Record<string, string> =>
      mode === "cookie"
        ? { cookie: `tot-device=${device.accessToken}` }
        : { authorization: `Bearer ${device.accessToken}`, "x-tot-instance": pairing.instanceId };
    for (const [method, path] of [
      ["POST", "/api/desktop-browser"],
      ["GET", "/api/desktop-browser/stream"],
    ]) {
      const req = request(method!, headers(full));
      const access = await pairing.guard(req, new ServerResponse(req), new URL(endpoint + path));
      assert.equal(access?.device?.deviceId, full.deviceId, `${mode} ${path}`);
      const limited = request(method!, headers(read));
      await assert.rejects(
        pairing.guard(limited, new ServerResponse(limited), new URL(endpoint + path)),
        /has not been approved/,
      );
    }
    const unknown = request("POST", headers(full));
    await assert.rejects(
      pairing.guard(
        unknown,
        new ServerResponse(unknown),
        new URL(endpoint + "/api/not-a-browser-route"),
      ),
      /has not been approved/,
    );
  }
  pairing.revoke(full.deviceId);
  const revoked = request("POST", { cookie: `tot-device=${full.accessToken}` });
  await assert.rejects(
    pairing.guard(revoked, new ServerResponse(revoked), new URL(endpoint + "/api/desktop-browser")),
    /Approve this device/,
  );
});
