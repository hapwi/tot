import test from "node:test";
import assert from "node:assert/strict";
import { quoteHostValue } from "../scripts/host-install.ts";

test("systemd host values reject control characters and still quote a normal value", () => {
  assert.equal(quoteHostValue("plain"), `"plain"`);
  assert.equal(quoteHostValue("/usr/bin/node", true), `"/usr/bin/node"`);
  assert.throws(() => quoteHostValue("PATH=/bin\nExecStart=/bin/sh"), /control character/);
  assert.throws(() => quoteHostValue("bad\u007f"), /control character/);
});
