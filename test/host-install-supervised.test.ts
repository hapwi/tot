import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { sourceIdentity } from "../src/source-identity.ts";
import { HostUpdateBusyError, type HostUpdateDecisionRef } from "../src/shared/host-update.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** A Linux host on its systemd units, opened for the first time by an app that supervises it. */
async function fixture(t: test.TestContext, options: {
  failInstall?: boolean;
  blockingDecision?: HostUpdateDecisionRef;
} = {}) {
  const home = await mkdtemp(join(tmpdir(), "tot-host-supervised-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "linux" });
  const saved = {
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    TOT_SUPERVISOR: process.env.TOT_SUPERVISOR,
  };
  process.env.XDG_DATA_HOME = home;
  const supervisor = join(home, "tot-host/supervisor");
  process.env.TOT_SUPERVISOR = supervisor;
  const base = join(home, "tot-host");
  const dataDir = join(home, "tot");
  const bundle = join(home, "bundle");
  const legacyDir = join(home, "systemd");
  const legacy = {
    "tot-local.service": join(legacyDir, "tot-local.service"),
    "tot-chat.service": join(legacyDir, "tot-chat.service"),
  };
  await mkdir(join(bundle, "src"), { recursive: true });
  await writeFile(join(bundle, "src/server.ts"), "export {};\n");
  await writeFile(join(bundle, "package.json"), JSON.stringify({ version: "0.17.0" }));
  await writeFile(
    join(bundle, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      version: "0.17.0",
      sourceCommit: "a".repeat(40),
      sourceDigest: sourceIdentity(bundle).sourceDigest,
      platform: "linux",
      arch: process.arch,
    }),
  );
  await mkdir(join(base, "releases/0.16.3-old"), { recursive: true });
  await mkdir(join(base, "backups/0.16.3-1"), { recursive: true });
  await mkdir(legacyDir, { recursive: true });
  await writeFile(legacy["tot-local.service"], "legacy host unit");
  await writeFile(legacy["tot-chat.service"], "legacy engine unit");
  await writeFile(`${legacy["tot-chat.service"]}.backup-1`, "older engine unit");
  await writeFile(join(base, "host.env"), "PRIVATE_SETTING=kept\n");
  const identity = {
    instanceId: "same-instance",
    chatEnvironmentId: "same-chat",
    workerEnvironmentId: "same-worker",
  };
  await writeFile(
    join(base, "installation.json"),
    JSON.stringify({
      version: "0.16.3",
      sourceCommit: "b".repeat(40),
      root: join(base, "releases/0.16.3-old"),
      unitSha256: hash("legacy host unit"),
      dataDir,
      port: 4317,
      servicePath: "/usr/bin:/bin",
      ...identity,
    }),
  );
  const store = new Store(dataDir);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-t3-runtime", { baseDir: join(dataDir, "chat/backend-data") } as never);
  if (options.blockingDecision)
    store.set("host-app-update", { request: { id: "attempt", version: "0.17.0", phase: "installing" } });
  store.db.close();

  const calls: string[] = [];
  let quitBusy: "always" | "after-stop" | null = null;
  const state: Record<string, string> = {
    "legacy:tot-local.service": "active",
    "legacy:tot-chat.service": "active",
    "supervised:tot-local.service": "inactive",
    "supervised:tot-chat.service": "inactive",
  };
  const manager = (supervisorDir: string | null | undefined) =>
    supervisorDir === null ? "legacy" : "supervised";
  const services = {
    supervisorDirectory: () => process.env.TOT_SUPERVISOR || null,
    supervisorSpecText: (spec: unknown) => JSON.stringify(spec),
    serviceFile: (unit: keyof typeof legacy, _p?: string, _h?: string, dir?: string | null) =>
      (dir === undefined ? process.env.TOT_SUPERVISOR || null : dir) === null
        ? legacy[unit]
        : join(supervisor, `${unit}.json`),
    serviceStatus: async (unit: string, dir?: string | null) => state[`${manager(dir)}:${unit}`],
    serviceStart: async (unit: string, dir?: string | null) => {
      calls.push(`start:${manager(dir)}:${unit}`);
      state[`${manager(dir)}:${unit}`] = "active";
    },
    serviceStop: async (unit: string, dir?: string | null) => {
      calls.push(`stop:${manager(dir)}:${unit}`);
      state[`${manager(dir)}:${unit}`] = "inactive";
    },
    serviceReload: async (dir?: string | null) => {
      calls.push(`reload:${manager(dir)}`);
    },
    launchAgent: () => "unused",
  };
  class Runtime {
    store: Store;
    constructor(value: Store) {
      this.store = value;
    }
    async updateBoundary(_runtime: unknown, { forQuit = false } = {}) {
      if (forQuit && (quitBusy === "always" || (quitBusy === "after-stop" &&
        state["supervised:tot-local.service"] === "inactive")))
        throw new HostUpdateBusyError("A native run is active.");
      // The pause is sealed through the engine's own (legacy) manager.
      calls.push(`boundary:${process.env.TOT_SUPERVISOR ? "supervised" : "legacy"}`);
      if (!forQuit && options.blockingDecision)
        throw new HostUpdateBusyError("A decision is pending.", options.blockingDecision);
    }
    async install() {
      calls.push("engine-install");
      if (options.failInstall) throw new Error("Engine install failed");
      await mkdir(join(dataDir, "chat/runtimes/current"), { recursive: true });
      this.store.set("chat-t3-runtime", {
        baseDir: join(dataDir, "chat/backend-data"),
        distribution: join(dataDir, "chat/runtimes/current"),
      } as never);
      state["supervised:tot-chat.service"] = "active";
    }
  }
  Reflect.set(globalThis, "__totHostFixture", { home, services, Runtime });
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
            "data:text/javascript,export const serviceFile=(...a)=>globalThis.__totHostFixture.services.serviceFile(...a);export const serviceStart=(...a)=>globalThis.__totHostFixture.services.serviceStart(...a);export const serviceStop=(...a)=>globalThis.__totHostFixture.services.serviceStop(...a);export const serviceReload=(...a)=>globalThis.__totHostFixture.services.serviceReload(...a);export const serviceStatus=(...a)=>globalThis.__totHostFixture.services.serviceStatus(...a);export const launchAgent=(...a)=>globalThis.__totHostFixture.services.launchAgent(...a);export const supervisorDirectory=(...a)=>globalThis.__totHostFixture.services.supervisorDirectory(...a);export const supervisorSpecText=(...a)=>globalThis.__totHostFixture.services.supervisorSpecText(...a);",
            context,
          );
        if (specifier.endsWith("/chat/runtime.ts"))
          return next(
            "data:text/javascript,export class TotChatRuntime{constructor(...a){return new globalThis.__totHostFixture.Runtime(...a)}} export const observeProviderSessionUpdateWait=async()=>undefined",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(async () => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totHostFixture");
    Object.defineProperty(process, "platform", platform);
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(home, { recursive: true, force: true });
  });
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    const up =
      state["legacy:tot-local.service"] === "active" ||
      state["supervised:tot-local.service"] === "active";
    if (!up)
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    if (path === "/api/machines")
      return Response.json({
        ...identity,
        host: { version: "0.17.0", sourceCommit: "a".repeat(40) },
      });
    return Response.json({
      instanceId: identity.instanceId,
      coordinator: {
        backend: "tot-t3",
        session: { environmentId: identity.chatEnvironmentId, state: "idle" },
      },
    });
  });
  const { installHost, prepareHostQuit } = await import("../scripts/host-install.ts");
  return { home, base, bundle, supervisor, legacy, calls, state, installHost, prepareHostQuit,
    setQuitBusy: (mode: typeof quitBusy) => { quitBusy = mode; } };
}

test("the first supervised install moves a systemd host under the app and clears old copies", async (t) => {
  const f = await fixture(t);
  const result = await f.installHost(f.bundle);
  assert.equal(result.version, "0.17.0");
  assert.deepEqual(
    f.calls.filter((call) => !call.startsWith("reload")),
    [
      "stop:legacy:tot-local.service",
      "boundary:legacy",
      "stop:legacy:tot-chat.service",
      "engine-install",
      "stop:supervised:tot-local.service",
      "start:supervised:tot-local.service",
    ],
  );
  const spec = JSON.parse(await readFile(join(f.supervisor, "tot-local.service.json"), "utf8"));
  assert.equal(spec.environment.TOT_SUPERVISOR, f.supervisor);
  assert.equal(spec.environment.TOT_PORT, "4317");
  assert.match(spec.args[0], /releases\/0\.17\.0-a{12}\/bin\/node$/);
  const receipt = JSON.parse(await readFile(join(f.base, "installation.json"), "utf8"));
  assert.equal(receipt.unitSha256, hash(JSON.stringify(spec)));
  assert.equal(receipt.instanceId, "same-instance");
  assert.deepEqual(await readdir(join(f.home, "systemd")), [], "legacy units and copies removed");
  assert.deepEqual(await readdir(join(f.base, "releases")), ["0.17.0-aaaaaaaaaaaa"]);
  await assert.rejects(readdir(join(f.base, "backups")), "a finished install keeps no backups");
});

test("a failed move restarts the systemd host and keeps its units", async (t) => {
  const f = await fixture(t, { failInstall: true });
  await assert.rejects(f.installHost(f.bundle), /Engine install failed/);
  assert.equal(f.state["legacy:tot-local.service"], "active");
  assert.equal(f.state["legacy:tot-chat.service"], "active");
  assert.deepEqual((await readdir(join(f.home, "systemd"))).toSorted(), [
    "tot-chat.service",
    "tot-chat.service.backup-1",
    "tot-local.service",
  ]);
  assert.deepEqual(await readdir(join(f.base, "releases")), ["0.16.3-old", "0.17.0-aaaaaaaaaaaa"]);
});

test("a pending decision defers installation and records only the attempted update's review identity", async (t) => {
  const decision = {
    environmentId: "same-chat", projectId: "bbp", threadId: "bbp-worker", requestId: "bbp-question",
  };
  const f = await fixture(t, { blockingDecision: decision });
  await mkdir(f.supervisor, { recursive: true });
  await writeFile(join(f.supervisor, "tot-local.service.json"),
    await readFile(f.legacy["tot-local.service"]));
  f.state["legacy:tot-local.service"] = f.state["legacy:tot-chat.service"] = "inactive";
  f.state["supervised:tot-local.service"] = f.state["supervised:tot-chat.service"] = "active";
  const result = await f.installHost(f.bundle);
  assert.deepEqual(result.deferred, { version: "0.17.0", reason: "A decision is pending." });
  assert.deepEqual(JSON.parse(await readFile(join(f.home, "tot/host-update-decision.json"), "utf8")),
    { attemptId: "attempt", ...decision });
  assert.equal(f.state["supervised:tot-local.service"], "active");
  assert.equal(f.state["supervised:tot-chat.service"], "active");
  assert.ok(!f.calls.includes("engine-install"));
});

test("host quit leaves active work alone and restores intake if an input races the first check", async (t) => {
  const f = await fixture(t);
  await f.installHost(f.bundle);
  f.calls.length = 0;
  await assert.rejects(f.prepareHostQuit("other-instance"), /host changed/);
  f.setQuitBusy("always");
  await assert.rejects(f.prepareHostQuit("same-instance"), HostUpdateBusyError);
  assert.deepEqual(f.calls, []);

  f.setQuitBusy("after-stop");
  await assert.rejects(f.prepareHostQuit("same-instance"), HostUpdateBusyError);
  assert.deepEqual(f.calls, ["boundary:supervised", "stop:supervised:tot-local.service", "start:supervised:tot-local.service"]);
  assert.equal(f.state["supervised:tot-chat.service"], "active");

  f.calls.length = 0;
  f.setQuitBusy(null);
  await f.prepareHostQuit("same-instance");
  assert.deepEqual(f.calls, ["boundary:supervised", "stop:supervised:tot-local.service", "boundary:supervised"]);
  assert.equal(f.state["supervised:tot-local.service"], "inactive");
});
