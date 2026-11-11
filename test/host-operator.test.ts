import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingHttpHeaders } from "node:http";
import { hostOperatorRequest } from "../src/pairing.ts";

const origin = "http://127.0.0.1:4317";
const port = 4317;

function decide(
  headers: IncomingHttpHeaders,
  options: { device?: unknown; requireRemoteDevices?: boolean } = {},
) {
  return hostOperatorRequest(
    { headers },
    {
      device: options.device ?? null,
      origin,
      port,
      requireRemoteDevices: options.requireRemoteDevices ?? false,
    },
  );
}

test("loopback without the host window header is the operator only outside remote pairing", () => {
  assert.equal(decide({ host: "127.0.0.1:4317" }), true);
  assert.equal(decide({ host: "localhost:4317", origin: "http://localhost:4317" }), true);
  assert.equal(decide({ host: "127.0.0.1:4317", origin }), true);
  assert.equal(decide({ host: "127.0.0.1:4317" }, { requireRemoteDevices: true }), false);
  assert.equal(decide({ host: "localhost:4317" }, { requireRemoteDevices: true }), false);
  assert.equal(
    decide({ host: "127.0.0.1:4317", origin: "http://localhost:4317" }, { requireRemoteDevices: true }),
    false,
  );
  assert.equal(
    decide({ host: "127.0.0.1:4317", "x-tot-host-ui": "0" }, { requireRemoteDevices: true }),
    false,
  );
  assert.equal(decide({ host: "127.0.0.1:4317", "x-tot-host-ui": "0" }), true);
});

test("the host window header keeps a loopback request as the operator", () => {
  for (const requireRemoteDevices of [false, true]) {
    assert.equal(
      decide({ host: "127.0.0.1:4317", "x-tot-host-ui": "1" }, { requireRemoteDevices }),
      true,
    );
    assert.equal(
      decide(
        { host: "localhost:4317", origin: "http://localhost:4317", "x-tot-host-ui": "1" },
        { requireRemoteDevices },
      ),
      true,
    );
    assert.equal(
      decide({ host: "127.0.0.1:4317", origin, "x-tot-host-ui": "1" }, { requireRemoteDevices }),
      true,
    );
  }
});

test("a forwarded request is never the host operator", () => {
  for (const requireRemoteDevices of [false, true]) {
    for (const name of ["x-forwarded-for", "x-forwarded-host", "forwarded", "Tailscale-User-Login"]) {
      assert.equal(
        decide(
          { host: "127.0.0.1:4317", origin, "x-tot-host-ui": "1", [name]: "127.0.0.1" },
          { requireRemoteDevices },
        ),
        false,
      );
    }
  }
});

test("a public host is never the host operator", () => {
  for (const requireRemoteDevices of [false, true]) {
    assert.equal(
      decide(
        { host: "tot.example", origin: "https://tot.example", "x-tot-host-ui": "1" },
        { requireRemoteDevices },
      ),
      false,
    );
    assert.equal(
      decide({ host: "192.168.1.20:4317", "x-tot-host-ui": "1" }, { requireRemoteDevices }),
      false,
    );
  }
});

test("a paired device or foreign origin is not the host operator", () => {
  const device = { deviceId: "paired" };
  assert.equal(
    decide({ host: "127.0.0.1:4317", origin, "x-tot-host-ui": "1" }, { device, requireRemoteDevices: true }),
    false,
  );
  assert.equal(
    decide({ host: "127.0.0.1:4317", origin, "x-tot-host-ui": "1" }, { device }),
    false,
  );
  assert.equal(
    decide(
      { host: "127.0.0.1:4317", origin: "https://evil.example", "x-tot-host-ui": "1" },
      { requireRemoteDevices: false },
    ),
    false,
  );
});
