import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { backgroundUpdateChecks } from "../desktop/update-checks.ts";

test("update checks wait for connection and recover a temporary startup failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const results = ["waiting", "retry", "done"] as const;
  let calls = 0;
  const checks = backgroundUpdateChecks(async () => results[calls++] ?? "done");
  t.after(() => checks.close());
  t.mock.timers.tick(60000);
  assert.equal(calls, 0, "a slow backend install must not start the update checker");
  checks.ready();
  checks.ready();
  t.mock.timers.tick(14999);
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(calls, 1);
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(calls, 2);
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(calls, 3, "a failed check retries without a click");
  t.mock.timers.tick(4 * 60 * 60 * 1000 - 1);
  assert.equal(calls, 3);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(calls, 4, "successful checks return to the normal four-hour interval");
  checks.close();
  t.mock.timers.tick(4 * 60 * 60 * 1000);
  assert.equal(calls, 4);
});

test("persistent check errors stop short retries, including rejected checks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const checks = backgroundUpdateChecks(async () => {
    calls++;
    throw new Error("Host unavailable");
  });
  t.after(() => checks.close());
  checks.ready();
  t.mock.timers.tick(15000);
  await setImmediate();
  for (let retry = 0; retry < 3; retry++) {
    t.mock.timers.tick(5000);
    await setImmediate();
  }
  assert.equal(calls, 4);
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(calls, 4);
});
