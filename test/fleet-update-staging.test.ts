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

const installed = "a".repeat(40);
const snapshot = { version: current, sourceCommit: "b".repeat(40), sequence: 12 };
const betterSnapshot = { ...snapshot, sourceCommit: "c".repeat(40), sequence: 13 };

function latestHost() {
  const store = new Map<string, unknown>([["pairing:instanceId", "latest-host"]]) as unknown as Pick<Store, "get" | "set">;
  let now = 30_000;
  let backendCommit = installed;
  let stableChecks = 0;
  const host = new HostAppUpdates(store, current, async () => {
    stableChecks++;
    return { version: target };
  }, () => now, () => true, () => backendCommit);
  const own = (fields = {}) => host.controller({
    instanceId: "latest-host", id: "desktop", version: current, staging: true,
    latestStaging: true, channel: "latest", installedChannel: "latest",
    sequence: 11, sourceCommit: installed, ...fields,
  });
  const withOffer = (offer = snapshot, fields = {}) => own({
    latestCheck: { offer, expiresAt: now + 90_000 }, ...fields,
  });
  return {
    host, own, withOffer, stableChecks: () => stableChecks, by: (duration: number) => now += duration,
    setBackend: (commit: string) => { backendCommit = commit; },
  };
}

test("a mixed fleet prepares the exact same-version Latest build without consulting Stable", async () => {
  const f = latestHost();
  const stable = fixture("stable-host");
  stable.controller({ channel: "stable", installedChannel: "stable" });
  assert.deepEqual(f.withOffer().latestOffer, snapshot);
  await assert.rejects(f.host.request(target), /tracks Latest/);
  const [accepted, stablePrep] = await Promise.all([
    f.host.stage("prepare", current, undefined, snapshot),
    stable.host.stage("prepare", target, undefined),
  ]);
  const request = accepted.request!;
  assert.equal(request.sourceCommit, snapshot.sourceCommit);
  assert.equal(request.snapshotSequence, 12);
  assert.equal(accepted.channel, "latest");
  assert.equal(stablePrep.channel, "stable");
  assert.equal(stablePrep.request?.snapshotSequence, undefined);
  assert.equal(f.stableChecks(), 0);
  f.own({ requestId: request.id, phase: "staging" });
  f.own({ requestId: request.id, phase: "prepared" });
  await assert.rejects(f.host.stage("commit", current, request.id, betterSnapshot), /changed/);
  await assert.rejects(f.host.stage("commit", current, request.id), /changed/);
  await f.host.stage("commit", current, request.id, snapshot);
  f.own({ requestId: request.id, phase: "installing" });
  assert.equal(f.host.view().request?.phase, "installing");
  f.setBackend(snapshot.sourceCommit);
  assert.throws(() => f.own({
    id: "wrong-relaunch", sourceCommit: snapshot.sourceCommit, sequence: 13,
  }), /another hosting desktop/i);
  assert.equal(f.own({
    id: "relaunch", sourceCommit: snapshot.sourceCommit, sequence: snapshot.sequence,
  }).request?.phase, "completed");
});

test("Latest rejects stale pointers, legacy or headless hosts, and remote switches to Stable", async () => {
  const f = latestHost();
  await assert.rejects(f.host.request(current, false, snapshot), /changed/);
  assert.equal(f.withOffer(snapshot, { latestStaging: undefined }).latestOffer, undefined);
  assert.equal(f.host.view().available, false);
  assert.equal(f.withOffer({ ...snapshot, sourceCommit: installed }).latestOffer, undefined);
  assert.equal(f.withOffer({ ...snapshot, sequence: 10 }).latestOffer, undefined);
  f.setBackend("d".repeat(40));
  assert.equal(f.withOffer().latestOffer, undefined);
  assert.match(f.host.view().latestError!, /same build/);
  f.setBackend(installed);
  f.withOffer();
  await assert.rejects(f.host.request(current, false, { ...snapshot, sequence: 9 }), /changed or expired/);
  const request = (await f.host.stage("prepare", current, undefined, snapshot)).request!;
  f.own({ requestId: request.id, phase: "staging" });
  f.own({ requestId: request.id, phase: "prepared" });
  f.by(1);
  f.withOffer(betterSnapshot);
  await assert.rejects(f.host.stage("commit", current, request.id, snapshot), /changed or expired/);
  await f.host.stage("cancel", current, request.id, snapshot);

  f.withOffer(betterSnapshot);
  f.by(91_000);
  assert.equal(f.own().latestOffer, undefined);
  await assert.rejects(f.host.request(current, false, betterSnapshot), /changed or expired/);
  const selectedStable = f.withOffer(snapshot, { channel: "stable" });
  assert.equal(selectedStable.installedChannel, "latest");
  assert.equal(selectedStable.latestOffer, undefined);
  assert.equal(selectedStable.available, false);
  await assert.rejects(f.host.request(target), /Open Tot on the hosting computer/);
  assert.equal(f.stableChecks(), 0);
});

test("Latest validates the reviewed snapshot again after download before host activation", async () => {
  const f = latestHost();
  f.withOffer();
  const request = (await f.host.request(current, false, snapshot)).request!;
  assert.equal(f.own({ requestId: request.id, phase: "downloading" }).request?.phase, "downloading");
  assert.deepEqual(hostUpdateNotice(f.host.view()).request, {
    id: request.id, version: current, phase: "downloading",
  });
  f.by(1);
  f.withOffer(betterSnapshot);
  assert.throws(() => f.own({ requestId: request.id, phase: "installing" }), /changed or expired/);
  assert.equal(f.host.view().request?.phase, "downloading");
  f.own({ requestId: request.id, phase: "error" });
  assert.equal(f.host.view().request?.phase, "error");
  const next = (await f.host.request(current, false, betterSnapshot)).request!;
  f.own({ requestId: next.id, phase: "downloading" });
  assert.equal(f.own({ requestId: next.id, phase: "installing", channel: "stable" }).request?.phase, "error");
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
