import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { directAssetTicket } from "../src/desktop-releases.ts";
import { HostAppUpdates, type HostAppUpdateState } from "../src/host-app-update.ts";
import type { Store } from "../src/store.ts";
import { hostUpdateNotice } from "../src/shared/host-update.ts";

const current = "1.14.1";
const target = "1.15.0";

function fixture(name: string, authorize = async () => ({ version: target })) {
  const saved = new Map<string, unknown>([["pairing:instanceId", name]]);
  const store = saved as unknown as Pick<Store, "get" | "set">;
  let now = 0;
  const host = new HostAppUpdates(store, current, authorize, () => now);
  const controller = (fields = {}) =>
    host.controller({ id: name, instanceId: name, staging: true, version: current, ...fields });
  return { host, store, controller, expire: () => now += 45_001 };
}

test("three hosts prepare concurrently, disclose real download progress, and do not enter install before an exact commit", async () => {
  let admitted = 0;
  let authorize!: () => void;
  const auth = new Promise<void>((resolve) => authorize = resolve);
  const devices = ["connected", "peer-a", "peer-b"].map((name) => fixture(name, async () => {
    admitted++;
    await auth;
    return { version: target };
  }));
  const pending = devices.map(({ host, controller }) => {
    controller();
    return host.stage("prepare", target, undefined);
  });
  assert.equal(admitted, 3);
  assert.ok(devices.every(({ host }) => host.view().request === null));
  authorize();
  const preparations = await Promise.all(pending);
  assert.ok(preparations.every(({ request }) => request?.phase === "preparing"));
  assert.equal(new Set(preparations.map(({ request }) => request!.id)).size, 3);

  const [connected, peerA, peerB] = devices;
  const [a, b, c] = preparations.map(({ request }) => request!.id);
  for (const [i, { controller }] of devices.entries()) {
    const requestId = [a, b, c][i];
    controller({ requestId, phase: "staging", detail: "authorizing" });
    await delay(4);
    controller({ requestId, detail: "downloading", progress: 51 });
    assert.equal(devices[i].host.view().request?.progress, 51);
    assert.equal(hostUpdateNotice(devices[i].host.view()).request, null);
    controller({ requestId, phase: "prepared" });
    assert.equal(devices[i].host.view().request?.phase, "prepared");
    assert.equal(devices[i].host.view().request?.progress, undefined);
  }
  await assert.rejects(connected.host.stage("commit", target, b), /changed/);
  await assert.rejects(connected.host.request(target), /prepared update controls/);
  assert.equal((await peerA.host.stage("commit", target, b)).request?.phase, "committing");
  assert.equal(peerA.controller({ requestId: b, phase: "installing" }).request?.phase, "installing");
  assert.equal(connected.host.view().request?.phase, "prepared");
  assert.equal(peerB.host.view().request?.phase, "prepared");
});

test("failed verification, cancellation and a vanished controller never authorize a restart", async () => {
  const f = fixture("host");
  f.controller({ staging: undefined });
  await assert.rejects(f.host.stage("prepare", target, undefined), /compatible Stable desktop/);
  f.controller();
  const stage = (await f.host.stage("prepare", target, undefined)).request!;
  assert.equal((await f.host.stage("prepare", target, undefined)).request?.id, stage.id);
  await assert.rejects(f.host.stage("commit", target, stage.id), /finish preparing/);
  f.controller({ requestId: stage.id, phase: "staging" });
  f.controller({ requestId: stage.id, phase: "error", error: "Checksum did not match." });
  await assert.rejects(f.host.stage("commit", target, stage.id), /finish preparing/);

  const retry = (await f.host.stage("prepare", target, undefined)).request!;
  assert.notEqual(stage.id, retry.id);
  f.controller({ requestId: retry.id, phase: "staging" });
  assert.equal((await f.host.stage("cancel", target, retry.id)).request, null);
  assert.equal(f.controller({ requestId: retry.id, phase: "prepared" }).request, null);
  await assert.rejects(f.host.stage("commit", target, retry.id), /changed/);
  const last = (await f.host.stage("prepare", target, undefined)).request!;
  f.controller({ requestId: last.id, phase: "staging" });
  f.controller({ requestId: last.id, phase: "prepared" });
  f.expire();
  assert.equal(f.controller({ id: "replacement" }).request?.phase, "error");
  await assert.rejects(f.host.stage("commit", target, last.id), /finish preparing/);
  assert.equal((f.store.get("host-app-update") as HostAppUpdateState).request?.phase, "error");
});

test("a stale offer or a target behind the running desktop cannot be prepared", async () => {
  const f = fixture("host");
  f.controller({ version: "1.16.0" });
  await assert.rejects(f.host.stage("prepare", target, undefined), /version changed/);
  f.controller({ version: current, channel: "latest" });
  await assert.rejects(f.host.stage("prepare", target, undefined), /compatible Stable desktop/);
});

test("known-private ticket authorization skips the denied probe and never fetches the CDN", async () => {
  const name = `Tot-${target}-linux-x64.AppImage`;
  const release = { id: 1, tag_name: `v${target}`, draft: false, prerelease: false,
    published_at: "2026-12-01", assets: [{ id: 21, name, size: 17 }] };
  const calls: string[] = [];
  const fetchFixture = (async (url, init) => {
    calls.push(String(url));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer synthetic-access");
    return new Response(null, { status: 302, headers: {
      location: "https://release-assets.githubusercontent.com/fixture",
    } });
  }) satisfies typeof fetch;
  const ticket = await directAssetTicket(release, name, {
    privateRepository: true, fetch: fetchFixture, authorize: async () => "synthetic-access",
  });
  assert.deepEqual(calls, ["https://api.github.com/repos/hapwi/tot-releases/releases/assets/21"]);
  assert.equal(ticket.name, name);
  assert.equal(ticket.size, 17);
  assert.equal(ticket.url, "https://release-assets.githubusercontent.com/fixture");
});
