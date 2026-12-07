import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.ts";
import { serviceStop as realServiceStop } from "../src/host-service.ts";
import { sourceIdentity } from "../src/source-identity.ts";
import { HostUpdateBusyError } from "../src/shared/host-update.ts";
import { ProviderSessionUpdatePending } from "../src/chat/update-pause.ts";

test("Linux host updates defer busy turns, recheck after stopping intake, and restore failed installs", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-host-rollback-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "linux" });
  const oldXdg = process.env.XDG_DATA_HOME;
  const oldPath = process.env.PATH;
  process.env.XDG_DATA_HOME = home;
  process.env.PATH = home;
  await writeFile(join(home, "systemctl"), "#!/bin/sh\nexit 5\n", { mode: 0o700 });
  const base = join(home, "tot-host");
  const dataDir = join(base, "state");
  const bundle = join(home, "bundle");
  const units = {
    "tot-local.service": join(home, "host.plist"),
    "tot-chat.service": join(home, "native.plist"),
  };
  await mkdir(join(bundle, "src"), { recursive: true });
  await writeFile(join(bundle, "src/server.ts"), "export {};\n");
  await writeFile(join(bundle, "package.json"), JSON.stringify({ version: "0.4.0-alpha.10" }));
  await writeFile(
    join(bundle, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      version: "0.4.0-alpha.10",
      sourceCommit: "a".repeat(40),
      sourceDigest: sourceIdentity(bundle).sourceDigest,
      platform: "linux",
      arch: process.arch,
    }),
  );
  await mkdir(base, { recursive: true });
  await writeFile(units["tot-local.service"], "original host");
  await writeFile(join(base, "host.env"), "PRIVATE_SETTING=preserved\n");
  const identity = {
    instanceId: "same-instance",
    chatEnvironmentId: "same-chat",
    workerEnvironmentId: "same-worker",
  };
  await writeFile(
    join(base, "installation.json"),
    JSON.stringify({
      version: "0.4.0-alpha.9",
      sourceCommit: "b".repeat(40),
      root: "previous",
      unitSha256: createHash("sha256").update("original host").digest("hex"),
      dataDir,
      port: 4317,
      servicePath: "/old/path",
      ...identity,
    }),
  );
  const store = new Store(dataDir);
  const backend = join(dataDir, "chat/backend-data");
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-t3-runtime", { baseDir: backend } as never);
  store.set("retained-fixture", "original");
  store.db.close();
  await mkdir(join(backend, "userdata"), { recursive: true });
  const nativePath = join(backend, "userdata/statev2.sqlite");
  const native = new DatabaseSync(nativePath);
  native.exec("CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('original');");
  native.close();
  // The running native server holds its data-less ownership lock like upstream T3.
  const ownerPath = join(backend, "userdata/server-owner.sqlite");
  let owner: DatabaseSync | null = new DatabaseSync(ownerPath);
  owner.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
  const calls: string[] = [];
  let hostState = "active";
  let activeRunId: string | null = "busy-run";
  let controlled = false;
  let providerSessionPending = false;
  let statusInstance = identity.instanceId;
  let boundaryStatus = 200;
  const services = {
    serviceFile: (unit: keyof typeof units) => units[unit],
    serviceStatus: async (unit: string) =>
      unit === "tot-local.service" ? hostState : controlled ? "active" : "inactive",
    serviceStart: async (unit: string) => {
      calls.push(`start:${unit}`);
    },
    serviceStop: async (unit: string) => {
      calls.push(`stop:${unit}`);
      if (unit === "tot-chat.service") await realServiceStop("tot-chat.service");
    },
    serviceReload: async () => {},
    launchAgent: () => "new host",
  };
  let refuseBoundary: false | "busy" | "invalid" = false;
  let installAttempts = 0;
  class Runtime {
    store: Store;
    constructor(value: Store) {
      this.store = value;
    }
    async updateBoundary(_saved: unknown, options: { pauseActive?: boolean } = {}) {
      if (refuseBoundary) {
        this.store.set("retained-fixture", "migration-before-refusal");
        if (refuseBoundary === "busy") throw new HostUpdateBusyError("Waiting for current turn");
        throw new Error("Not at an idle boundary");
      }
      if (controlled) {
        assert.equal(options.pauseActive, true);
        this.store.set("retained-fixture", "pause-sealed");
        const db = new DatabaseSync(nativePath);
        db.exec("UPDATE fixture SET value = 'paused'");
        db.close();
      }
    }
    async install() {
      installAttempts++;
      if (controlled)
        assert.equal(
          JSON.parse(await readFile(join(backend, "runtime/tot-update-hold.json"), "utf8")).version,
          "0.4.0-alpha.10",
        );
      assert.ok(calls.includes("stop:tot-local.service"), "inactive launchd job must be unloaded");
      owner?.close();
      owner = null;
      this.store.set("retained-fixture", "mutated");
      const db = new DatabaseSync(nativePath);
      db.exec("UPDATE fixture SET value = 'mutated'");
      db.close();
      throw new Error("Native install failed before creating its unit");
    }
  }
  const observeProviderSessionUpdateWait = async () => providerSessionPending
    ? new ProviderSessionUpdatePending("worker-thread", "starting-run") : undefined;
  Reflect.set(globalThis, "__totHostFixture", { home, services, Runtime, observeProviderSessionUpdateWait });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/scripts/host-install.ts")) {
        if (specifier === "node:os")
          return next(
            "data:text/javascript,export const homedir=()=>globalThis.__totHostFixture.home",
            context,
          );
        if (specifier.endsWith("/host-service.ts"))
          return next(
            "data:text/javascript,export const {serviceFile,serviceStart,serviceStop,serviceReload,serviceStatus,launchAgent}=globalThis.__totHostFixture.services;export const supervisorDirectory=()=>null,supervisorSpecText=(s)=>JSON.stringify(s);",
            context,
          );
        if (specifier.endsWith("/chat/runtime.ts"))
          return next(
            "data:text/javascript,export const {Runtime:TotChatRuntime,observeProviderSessionUpdateWait}=globalThis.__totHostFixture",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(async () => {
    hook.deregister();
    owner?.close();
    Reflect.deleteProperty(globalThis, "__totHostFixture");
    Object.defineProperty(process, "platform", platform);
    if (oldXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = oldXdg;
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    await rm(home, { recursive: true, force: true });
  });
  const fetched: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const target = String(url);
    fetched.push(target);
    if (hostState === "active") {
      const path = new URL(target).pathname;
      if (path === "/api/machines")
        return Response.json({ ...identity, ...(controlled ? { projectExecution: "tot" } : {}) });
      if (path === "/api/host-update-boundary" && boundaryStatus !== 200)
        return Response.json({ error: "Boundary unavailable" }, { status: boundaryStatus });
      return Response.json({
        instanceId: statusInstance,
        coordinator: {
          backend: "tot-t3",
          session: {
            environmentId: identity.chatEnvironmentId,
            state: activeRunId ? "running" : "idle",
            activeRunId,
          },
        },
      });
    }
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
  });
  const { installHost } = await import("../scripts/host-install.ts");
  const busy = await installHost(bundle);
  assert.ok(fetched.some((url) => url.includes("/api/machines?identity=1")));
  assert.ok(fetched.some((url) => url.endsWith("/api/host-update-boundary")));
  assert.equal(
    fetched.some((url) => url.includes("/api/state")),
    false,
  );
  assert.deepEqual(busy.deferred, {
    version: "0.4.0-alpha.10",
    reason: "Waiting for Tot to finish its current turn.",
  });
  assert.equal(calls.length, 0, "busy preflight must not stop either service");
  await assert.rejects(lstat(join(base, "releases")), { code: "ENOENT" });
  boundaryStatus = 404;
  const legacyBusy = await installHost(bundle);
  assert.deepEqual(legacyBusy.deferred, busy.deferred);
  assert.ok(fetched.some((url) => url.endsWith("/api/state?messages=1&native=1")));
  assert.equal(calls.length, 0, "a busy older host must stay untouched");
  statusInstance = "other-host";
  await assert.rejects(installHost(bundle), /identity could not be verified/);
  assert.equal(calls.length, 0, "fallback must still verify the exact host identity");
  statusInstance = identity.instanceId;
  const legacyFetches = fetched.filter((url) => url.includes("/api/state")).length;
  for (const status of [403, 500]) {
    boundaryStatus = status;
    await assert.rejects(installHost(bundle), /could not confirm its chat update boundary/);
  }
  assert.equal(
    fetched.filter((url) => url.includes("/api/state")).length,
    legacyFetches,
    "authorization and server errors must not use the legacy fallback",
  );
  assert.equal(calls.length, 0);
  boundaryStatus = 200;
  statusInstance = "other-host";
  await assert.rejects(installHost(bundle), /identity could not be verified/);
  assert.equal(calls.length, 0, "unverified host must stay untouched");
  statusInstance = identity.instanceId;
  activeRunId = null;
  refuseBoundary = "busy";
  const raced = await installHost(bundle);
  assert.equal(raced.deferred?.reason, "Waiting for current turn");
  assert.equal(installAttempts, 0, "a new turn after preflight must prevent native replacement");
  assert.ok(calls.includes("stop:tot-local.service"));
  assert.ok(calls.includes("start:tot-local.service"));
  assert.equal(calls.includes("stop:tot-chat.service"), false);
  const racedStore = new Store(dataDir);
  assert.equal(racedStore.get("retained-fixture"), "original");
  racedStore.db.close();
  refuseBoundary = false;
  hostState = "activating";
  await assert.rejects(installHost(bundle), /Native install failed/);
  assert.equal(installAttempts, 1, "idle retry reaches the native installer");
  assert.equal(await readFile(units["tot-local.service"], "utf8"), "original host");
  await assert.rejects(readFile(units["tot-chat.service"]), { code: "ENOENT" });
  assert.equal(await readFile(join(base, "host.env"), "utf8"), "PRIVATE_SETTING=preserved\n");
  const restored = new Store(dataDir);
  assert.equal(restored.get("retained-fixture"), "original");
  restored.db.close();
  const db = new DatabaseSync(nativePath);
  assert.equal(db.prepare("SELECT value FROM fixture").get()?.value, "original");
  db.close();
  assert.ok((await lstat(ownerPath)).isFile(), "the ownership lock must never be unlinked");
  assert.ok(calls.includes("stop:tot-chat.service"));
  assert.equal(calls.includes("start:tot-chat.service"), false);
  const stoppedNative = calls.filter((value) => value === "stop:tot-chat.service").length;
  refuseBoundary = "invalid";
  await assert.rejects(installHost(bundle), /idle boundary/);
  const unchanged = new Store(dataDir);
  assert.equal(unchanged.get("retained-fixture"), "original");
  unchanged.db.close();
  assert.equal(
    calls.filter((value) => value === "stop:tot-chat.service").length,
    stoppedNative,
    "refusing an update must preserve the running native service",
  );
  const owned = new Store(dataDir);
  owned.set("connection", { owner: "tot" } as never);
  owned.close();
  controlled = true;
  activeRunId = "busy-owned-run";
  hostState = "active";
  refuseBoundary = false;
  providerSessionPending = true;
  const callsBeforeWait = calls.length;
  const waiting = await installHost(bundle);
  assert.deepEqual(waiting.deferred, {
    version: "0.4.0-alpha.10",
    reason: "Waiting for active work to save a resumable provider session.",
    retry: "provider-session",
  });
  assert.equal(calls.length, callsBeforeWait, "the waiting updater must leave intake and the backend running");
  providerSessionPending = false;
  await assert.rejects(installHost(bundle), /Native install failed/);
  const paused = new Store(dataDir);
  assert.equal(
    paused.get("retained-fixture"),
    "pause-sealed",
    "rollback must retain the sealed pause rather than pre-pause state",
  );
  paused.close();
  const pausedNative = new DatabaseSync(nativePath);
  assert.equal(pausedNative.prepare("SELECT value FROM fixture").get()?.value, "paused");
  pausedNative.close();
  await assert.rejects(lstat(join(backend, "runtime/tot-update-hold.json")), { code: "ENOENT" });
  assert.ok(
    calls.includes("start:tot-chat.service"),
    "rollback resumes the source backend after releasing its hold",
  );
});
