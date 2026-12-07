import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { HostAppUpdates } from "../src/host-app-update.ts";
import {
  hostUpdateNotice,
  readHostUpdateNotice,
  sameHostUpdate,
  waitingForProviderSession,
} from "../src/shared/host-update.ts";
import { updateRemoteHost, type HostUpdateView } from "../desktop/host-update-client.ts";
import {
  writeUpdateIntent,
  readUpdateIntent,
  clearUpdateIntent,
  matchesUpdateIntent,
  writeAppUpdateHandoff,
  consumeAppUpdateHandoff,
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
  assert.equal((await restarted.request(target)).request?.id, id);
  assert.equal(restarted.view().request?.phase, "completed");
});
test("updates reject unavailable owners, stale targets and competing desktop owners", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.host.request(target), /Open Tot/);
  assert.throws(() => f.controller({ instanceId: "replaced" }), /selected Tot host changed/);
  f.controller({ instanceId: "same-host" });
  await assert.rejects(f.host.request(old), /offered Tot version changed/);
  assert.throws(() => f.host.controller({ id: "other", version: old }), /Another hosting desktop/);
  f.advance();
  await assert.rejects(f.host.request(target), /Open Tot/);
});

test("a local hosting app publishes the same receipt to other devices as a remote request", async (t) => {
  const f = await fixture(t);
  f.controller();
  const requested = await f.host.request(target); // For example, the paired phone tapped Install.
  const prepared = hostUpdateNotice(f.controller({ localTarget: target }));
  assert.deepEqual(prepared.request, {
    id: requested.request!.id,
    phase: "installing",
    version: target,
  });
  assert.equal(prepared.instanceId, "same-host");
  assert.throws(() => f.controller({ localTarget: "0.6.0-alpha.8" }), /already in progress/);
  assert.throws(() => f.controller({ localTarget: old }), /newer exact release/);
  const settling = new HostAppUpdates(f.store, target, async () => ({ version: target }));
  const completed = hostUpdateNotice(settling.controller({ id: "reopened", version: target }));
  assert.equal(completed.request?.phase, "completed");
  assert.equal(sameHostUpdate(prepared, completed), true);
  assert.equal(hostUpdateNotice({ ...settling.view(), backendVersion: old }).request, null);
  assert.equal(
    readHostUpdateNotice({ ...completed, request: { ...completed.request, phase: "unknown" } }),
    undefined,
  );
});

test("the owner can announce an update before shutdown with no remote request", async (t) => {
  const f = await fixture(t);
  const installing = hostUpdateNotice(f.controller({ localTarget: target }));
  assert.equal(installing.request?.phase, "installing");
  const failure = f.controller({
    requestId: installing.request!.id,
    phase: "error",
    error: "/private/installer-path",
  });
  assert.deepEqual(hostUpdateNotice(failure).request, {
    id: installing.request!.id,
    phase: "error",
    version: target,
  });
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
test("a verified installation hides an earlier failure for the installed release", async (t) => {
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "error", error: "Waiting for held work" });
  let ready = false;
  const restarted = new HostAppUpdates(f.store, target, async () => ({ version: target }), Date.now, () => ready);
  assert.equal(restarted.view().request?.phase, "error", "Both versions must match");
  assert.equal(restarted.controller({ id: "desktop", version: target }).request?.phase, "error");
  ready = true;
  assert.equal(restarted.view().request, null);
  assert.equal(restarted.state().request?.id, id, "Keep the earlier attempt in history");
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
test("a client-only relaunch resumes the update screen once for the exact version and connection", async (t) => {
  const f = await fixture(t);
  const file = join(f.dir, "handoff.json");
  const origin = "https://tot.example.ts.net";
  await writeAppUpdateHandoff(file, target, origin);
  assert.equal(await consumeAppUpdateHandoff(file, old, origin), false);
  assert.equal(await consumeAppUpdateHandoff(file, target, origin), false);
  await writeAppUpdateHandoff(file, target, origin);
  assert.equal(await consumeAppUpdateHandoff(file, target, "https://other.example.ts.net"), false);
  await writeAppUpdateHandoff(file, target, origin);
  assert.equal(await consumeAppUpdateHandoff(file, target, origin), true);
  assert.equal(await consumeAppUpdateHandoff(file, target, origin), false);
});
const view = (phase: "queued" | "installing" | "completed", version = target): HostUpdateView => ({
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
    progress: (_reason, _percent, phase) => progress.push(phase),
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
  assert.deepEqual(progress, ["queued", "reconnecting"]);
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

test("a relaunched app reports backend failure to web clients and the failed request can be retried", async (t) => {
  const { hostUpdateFeedback } = await import("../desktop/host-update-progress.ts");
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "downloading" });
  f.controller({ requestId: id, phase: "installing" });
  const next = f.host.controller({ id: "new-desktop", version: target });
  const feedback = hostUpdateFeedback(next.request, {
    currentVersion: target,
    phase: "idle",
    mode: "automatic",
    track: "alpha",
    hostUpdate: {
      version: target,
      phase: "error",
      reason: "Backend authorization failed; previous host restored.",
    },
  });
  const failed = f.host.controller({ id: "new-desktop", version: target, ...feedback });
  assert.equal(failed.request?.phase, "error");
  assert.match(failed.request?.error ?? "", /authorization failed/);
  assert.equal(failed.backendVersion, old);
  assert.notEqual((await f.host.request(target)).request?.id, id);
});

test("waiting for active work and download progress reach remote clients without completing the update", async (t) => {
  const { hostUpdateFeedback } = await import("../desktop/host-update-progress.ts");
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  let v = f.controller({ requestId: id, phase: "downloading" });
  const state = {
    currentVersion: old,
    version: target,
    phase: "downloading",
    mode: "automatic",
    track: "alpha",
    progress: 42,
  } as const;
  v = f.controller(hostUpdateFeedback(v.request, state));
  assert.equal(v.request?.detail, "Downloading Tot: 42%.");
  // Every device can draw a real bar, not just read the percent in the text.
  assert.equal(v.request?.progress, 42);
  v = f.controller({ requestId: id, phase: "installing" });
  assert.equal(v.request?.progress, undefined);
  v = f.host.controller({ id: "new", version: target });
  v = f.host.controller({
    id: "new",
    version: target,
    ...hostUpdateFeedback(v.request, {
      ...state,
      currentVersion: target,
      hostUpdate: {
        phase: "waiting",
        version: target,
        reason: "Waiting for Tot to finish its current turn.",
      },
    }),
  });
  assert.equal(v.request?.phase, "installing");
  assert.match(v.request?.detail ?? "", /current turn/);
  v = f.host.controller({ id: "new", version: target, requestId: id, detail: waitingForProviderSession });
  assert.equal(hostUpdateNotice(v).request?.phase, "queued", "chat remains live while the update waits");
  assert.equal(v.request?.error, undefined);
  assert.equal(v.request?.id, id);
});

test("PWA status distinguishes a failed or disconnected update and reloads only the exact completed pair", async () => {
  const { hostUpdateMessage, completedHostUpdate } =
    await import("../web/src/lib/host-update-status.ts");
  assert.match(
    hostUpdateMessage({ ...view("queued"), available: false }, null),
    /Waiting for Tot on the hosting computer/,
  );
  // An installing host that stops answering is restarting, not broken.
  assert.match(
    hostUpdateMessage({ ...view("installing"), available: false }, null),
    /Restarting Tot on the hosting computer/,
  );
  assert.equal(hostUpdateMessage(view("queued"), "Reconnecting"), "Reconnecting");
  assert.match(
    hostUpdateMessage(
      {
        ...view("queued"),
        request: { id: "request", version: target, phase: "error", error: "Backend rolled back" },
      },
      null,
    ),
    /rolled back/,
  );
  assert.equal(completedHostUpdate(view("completed"), "request", "same-host"), true);
  assert.equal(completedHostUpdate(view("completed", old), "request", "same-host"), false);
  assert.equal(completedHostUpdate(view("completed"), "other-request", "same-host"), false);
  assert.equal(completedHostUpdate(view("completed"), "request", "other-host"), false);
});

test("preparation failures on the original app reach controllers without pretending the target started", async (t) => {
  const { hostUpdateFeedback } = await import("../desktop/host-update-progress.ts");
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "downloading" });
  const v = f.controller({ requestId: id, phase: "installing" });
  const result = f.controller(
    hostUpdateFeedback(v.request, {
      currentVersion: old,
      version: target,
      phase: "error",
      mode: "automatic",
      track: "alpha",
      errorContext: "install",
      error: "Automatic continuation is disabled for active work.",
    }),
  );
  assert.equal(result.request?.phase, "error");
  assert.match(result.request?.error ?? "", /continuation is disabled/);
  assert.equal(result.appVersion, old);
  assert.equal(result.backendVersion, old);
  assert.notEqual((await f.host.request(target)).request?.id, id);
});

test("installer feedback preserves the actual failure instead of the command wrapper", async () => {
  const { hostInstallerError } = await import("../desktop/host-update-progress.ts");
  assert.equal(
    hostInstallerError({
      message: "Command failed: /private/path/host-install.ts",
      stderr:
        "file:///private/path/runtime.ts:433\nError: Backend authorization failed\n    at updateBoundary\n",
    }).message,
    "Backend authorization failed",
  );
  assert.match(hostInstallerError(new Error("unstructured")).message, /installer failed/);
  assert.match(
    hostInstallerError({ message: "x", killed: true, signal: "SIGTERM", stderr: "" }).message,
    /did not finish within 10 minutes/,
  );
  assert.match(
    hostInstallerError({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", stderr: "" }).message,
    /more output than expected/,
  );
  const plain = hostInstallerError({
    stderr: "systemctl: Failed to start /home/me/.config/tot/host.service: unit masked\n",
  }).message;
  assert.match(plain, /^The backend installer failed: systemctl: Failed to start …: unit masked$/);
  assert.doesNotMatch(plain, /home\/me/, "private paths stay hidden");
});

test("completed host updates do not claim the latest release is installed", async () => {
  const { hostUpdateOffer, hostUpdateMessage } =
    await import("../web/src/lib/host-update-status.ts");
  const installed = view("completed");
  const newer = "0.6.0-alpha.8";
  const offer = hostUpdateOffer(installed, { available: true, version: newer });
  assert.equal(offer, newer);
  assert.match(hostUpdateMessage(installed, null, offer), /Outdated.*alpha\.8/);
  assert.doesNotMatch(hostUpdateMessage(installed, null), /up to date/i);
  assert.equal(hostUpdateOffer(installed, { available: false, version: target }), null);
  assert.equal(hostUpdateOffer(installed, { available: false, version: old }), null);
  assert.equal(
    hostUpdateOffer({ ...installed, appVersion: old }, { available: false, version: target }),
    target,
  );
  assert.match(
    hostUpdateMessage(
      { ...installed, request: { ...installed.request!, phase: "downloading" } },
      null,
      newer,
    ),
    /downloading/,
  );
});

test("one Tot version is shown only for a complete host, including partial update recovery", async () => {
  const { hostUpdateVersion, hostUpdateMessage, completedHostUpdate } =
    await import("../web/src/lib/host-update-status.ts");
  assert.equal(hostUpdateVersion(view("completed")), `Version ${target}`);
  assert.equal(hostUpdateVersion(view("queued")), `Updating to ${target}`);
  assert.equal(
    hostUpdateVersion({ ...view("completed"), appVersion: null }),
    "Tot version unavailable",
  );
  for (const partial of [
    { ...view("completed"), backendVersion: old },
    { ...view("completed"), appVersion: old },
  ]) {
    assert.equal(hostUpdateVersion(partial), "Update incomplete");
    assert.match(hostUpdateMessage(partial, null), /did not finish/);
    assert.equal(completedHostUpdate(partial, "request", "same-host"), false);
  }
});

test("the coordinated host update accepts the first stable release after an alpha installation", async (t) => {
  const f = await fixture(t);
  const host = new HostAppUpdates(
    f.store,
    old,
    async () => ({ version: "0.1.0" }),
    () => 1000,
  );
  host.controller({ id: "stable-transition", version: old });
  const requested = await host.request("0.1.0");
  assert.equal(requested.request?.version, "0.1.0");
  assert.equal(requested.request?.phase, "queued");
  assert.doesNotThrow(() => host.controller({ id: "stable-transition", version: "0.1.0" }));
});

test("the exact app/backend pair cannot complete an update while execution remains held", async (t) => {
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "downloading" });
  f.controller({ requestId: id, phase: "installing" });
  let ready = false;
  const restarted = new HostAppUpdates(
    f.store,
    target,
    async () => ({ version: target }),
    Date.now,
    () => ready,
  );
  assert.equal(restarted.controller({ id: "new", version: target }).request?.phase, "installing");
  ready = true;
  assert.equal(restarted.controller({ id: "new", version: target }).request?.phase, "completed");
});

test("a latest-release request pins the fresh host offer while an exact request stays exact", async (t) => {
  const f = await fixture(t);
  f.controller();
  await assert.rejects(f.host.request(old), /offered Tot version changed/);
  const accepted = await f.host.request(old, true);
  assert.equal(accepted.request?.version, target);
  assert.equal((await f.host.request(old, true)).request?.id, accepted.request?.id);
});

test("a same-version Latest update completes only when both installed commits match", async (t) => {
  const { store } = await fixture(t);
  const version = "1.11.4";
  const installed = "a".repeat(40);
  const candidate = "b".repeat(40);
  let hostCommit = installed;
  const makeHost = () =>
    new HostAppUpdates(store, version, async () => ({ version }), Date.now, () => true, () => hostCommit);
  const host = makeHost();
  const controller = { id: "desktop", instanceId: "same-host", version, sourceCommit: installed };
  assert.throws(() => host.controller({
    ...controller, localTarget: version, localTargetCommit: candidate,
  }), /newer exact Tot build/);
  const tracking = { ...controller, channel: "latest" };
  host.controller(tracking);
  await assert.rejects(host.request(version), /tracks Latest/);
  const next = { ...tracking, localTarget: version, localTargetCommit: candidate };
  const failed = host.controller(next).request;
  host.controller({ ...tracking, requestId: failed?.id, phase: "error", error: "Could not restart" });
  assert.equal(host.view().request?.error, "Could not restart");
  const request = host.controller(next).request;
  assert.equal(request?.phase, "installing");
  assert.equal(request?.sourceCommit, candidate);
  assert.equal(host.controller(tracking).request?.phase, "installing");
  await assert.rejects(host.request(version), /already in progress/);
  assert.throws(() => host.controller({ ...tracking, id: "wrong-app" }), /owns the updater/);
  const newDesktop = { ...tracking, id: "reopened", sourceCommit: candidate };
  assert.equal(host.controller(newDesktop).request?.phase, "installing");
  hostCommit = candidate;
  assert.equal(makeHost().controller(newDesktop).request?.phase, "completed");
});

test("superseded active update requests do not keep announcing Updating your Tot host after a newer or matching host is running", async (t) => {
  const f = await fixture(t);
  f.controller();
  const id = (await f.host.request(target)).request!.id;
  f.controller({ requestId: id, phase: "downloading" });
  f.controller({ requestId: id, phase: "installing" });
  const newer = "0.6.0-alpha.8";
  const upgraded = new HostAppUpdates(f.store, newer, async () => ({ version: newer }), () => 60000);
  assert.equal(upgraded.view().request, null);
  assert.equal(hostUpdateNotice(upgraded.view()).request, null);
  const afterController = upgraded.controller({ id: "newer-desktop", version: newer });
  assert.equal(afterController.request, null);

  const f2 = await fixture(t);
  f2.controller();
  const queuedId = (await f2.host.request(target)).request!.id;
  f2.controller({ requestId: queuedId, phase: "downloading" });
  const alreadyInstalled = new HostAppUpdates(f2.store, target, async () => ({ version: target }), () => 60000);
  const installedView = alreadyInstalled.controller({ id: "already-installed", version: target });
  assert.equal(installedView.request, null);
  assert.equal(hostUpdateNotice(installedView).request, null);
  assert.equal(
    hostUpdateNotice({
      instanceId: "same-host",
      backendVersion: target,
      appVersion: target,
      request: { id: queuedId, version: target, phase: "queued" },
    }).request,
    null,
  );
});
