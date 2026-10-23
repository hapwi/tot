import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { HostAppUpdates } from "../src/host-app-update.ts";
import { updateRemoteHost, type HostUpdateView } from "../desktop/host-update-client.ts";
import {
  writeUpdateIntent,
  readUpdateIntent,
  clearUpdateIntent,
  matchesUpdateIntent,
} from "../desktop/update-intent.ts";
const old = "0.6.0-alpha.6",
  target = "0.6.0-alpha.7";
async function fixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "tot-update-transaction-"));
  const store = new Store(dir);
  store.set("pairing:instanceId", "same-host");
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  let now = 1000;
  const host = new HostAppUpdates(
    store,
    old,
    async () => ({ version: target }),
    () => now,
  );
  const controller = (input = {}) => host.controller({ id: "desktop", version: old, ...input });
  return { dir, store, host, controller, advance: () => (now += 50000) };
}
test("remote update persists through backend restart and completes only for the exact app/backend pair", async (t) => {
  const f = await fixture(t);
  f.controller();
  const accepted = await f.host.request(target);
  const id = accepted.request!.id;
  assert.equal((await f.host.request(target)).request!.id, id);
  await assert.rejects(f.host.request("0.6.0-alpha.8"), /already in progress/);
  f.controller({ requestId: id, phase: "downloading" });
  f.controller({ requestId: id, phase: "installing" });
  assert.equal(
    f.host.controller({ id: "new-desktop", version: target }).request!.phase,
    "installing",
  );
  const restarted = new HostAppUpdates(f.store, target, async () => ({ version: target }));
  assert.equal(
    restarted.controller({ id: "new-desktop", version: target }).request!.phase,
    "completed",
  );
  assert.equal(restarted.view().instanceId, "same-host");
});
test("updates reject unavailable owners, stale targets and competing desktop owners", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.host.request(target), /Open Tot/);
  f.controller();
  await assert.rejects(f.host.request(old), /offered Tot version changed/);
  assert.throws(() => f.host.controller({ id: "other", version: old }), /Another hosting desktop/);
  f.advance();
  await assert.rejects(f.host.request(target), /Open Tot/);
});
test("a failed install remains failed without claiming a new host version", async (t) => {
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "error", error: "Installer refused" });
  assert.equal(f.host.view().request!.phase, "error");
  assert.equal(f.host.view().backendVersion, old);
  assert.notEqual((await f.host.request(target)).request!.id, id);
});
test("update authorization survives app replacement but cannot follow a different version or host", async (t) => {
  const f = await fixture(t);
  const file = join(f.dir, "intent.json");
  const intent = { version: target, origin: "http://127.0.0.1:4317", instanceId: "same-host" };
  assert.equal(await readUpdateIntent(file), null);
  await writeUpdateIntent(file, intent);
  assert.deepEqual(await readUpdateIntent(file), intent);
  assert.equal(matchesUpdateIntent(intent, target, intent.origin, "same-host"), true);
  assert.equal(matchesUpdateIntent(intent, old, intent.origin, "same-host"), false);
  assert.equal(matchesUpdateIntent(intent, target, intent.origin, "different-host"), false);
  await clearUpdateIntent(file, { ...intent, version: old });
  assert.deepEqual(await readUpdateIntent(file), intent);
  await clearUpdateIntent(file, intent);
  assert.equal(await readUpdateIntent(file), null);
});
const view = (phase: "queued" | "completed", version = target): HostUpdateView => ({
  instanceId: "same-host",
  backendVersion: version,
  appVersion: version,
  available: true,
  request: { id: "request", version: target, phase },
});
test("remote clients reconnect across backend downtime and verify both versions", async () => {
  let calls = 0;
  const progress: string[] = [];
  const result = await updateRemoteHost({
    version: target,
    wait: async () => {},
    attempts: 3,
    progress: (s) => progress.push(s),
    transport: async (input) => {
      calls++;
      if (calls === 1) return { ...view("queued"), request: null };
      if (input) {
        assert.equal(input.instanceId, "same-host");
        return view("queued");
      }
      if (calls === 3) throw Error("Connection closed for restart");
      return view("completed");
    },
  });
  assert.equal(result.request!.phase, "completed");
  assert.ok(progress.length > 0);
  await assert.rejects(
    updateRemoteHost({
      version: target,
      wait: async () => {},
      attempts: 1,
      progress: () => {},
      transport: async (input) => (input ? view("completed", old) : view("queued")),
    }),
    /did not confirm/,
  );
});

test("a replacement desktop resumes a saved download but exposes a failed app replacement", async (t) => {
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "downloading" });
  f.advance();
  assert.equal(f.host.controller({ id: "replacement", version: old }).request!.phase, "queued");
  f.host.controller({ id: "replacement", version: old, requestId: id, phase: "downloading" });
  f.host.controller({ id: "replacement", version: old, requestId: id, phase: "installing" });
  f.advance();
  assert.equal(f.host.controller({ id: "restored-old-app", version: old }).request!.phase, "error");
});
