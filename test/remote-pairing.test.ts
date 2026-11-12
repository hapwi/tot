import assert from "node:assert/strict";
import test from "node:test";
import { remotePairingRequired } from "../src/pairing.ts";

test("a non-loopback public origin requires remote pairing", () => {
  assert.equal(remotePairingRequired("https://private.example.invalid"), true);
  assert.equal(remotePairingRequired("http://127.0.0.1"), false);
  assert.equal(remotePairingRequired("http://127.0.0.1:4317"), false);
  assert.equal(remotePairingRequired("http://localhost"), false);
  assert.equal(remotePairingRequired("http://localhost:4317"), false);
  assert.equal(remotePairingRequired("http://[::1]"), false);
  assert.equal(remotePairingRequired("http://[::1]:4317"), false);
});
