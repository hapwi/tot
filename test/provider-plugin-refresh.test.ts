import test from "node:test";
import assert from "node:assert/strict";
import { pluginFixture } from "./fixtures/provider-plugins.ts";

test("session refresh preserves host, profile and active-work approval boundaries", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const view = await f.manager.list("fixture");
  let calls = 0;
  f.manager.host.refreshSession = async (instanceId) => {
    calls++;
    assert.equal(instanceId, "fixture");
    return { status: "queued", message: "Refresh queued, access unverified." };
  };
  await assert.rejects(
    f.manager.refreshSession("fixture", view.profileKey, false),
    /host computer/,
  );
  await assert.rejects(f.manager.refreshSession("fixture", "stale", true), /profile changed/);
  f.setBusy(true);
  assert.equal(
    (await f.manager.refreshSession("fixture", view.profileKey, true)).status,
    "unavailable",
  );
  assert.equal(calls, 0);
  f.setBusy(false);
  assert.equal((await f.manager.refreshSession("fixture", view.profileKey, true)).status, "queued");
  assert.equal(calls, 1);
});
