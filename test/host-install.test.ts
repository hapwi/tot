import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  readlink,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../src/store.ts";
import { sourceIdentity } from "../src/source-identity.ts";

test("failed Mac host activation restores both databases and services, including a loaded inactive host", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-host-rollback-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const base = join(home, "Library/Application Support/tot-host");
  const dataDir = join(base, "state");
  const bundle = join(home, "bundle");
  const units = {
    "tot-local.service": join(home, "host.plist"),
    "tot-chat.service": join(home, "native.plist"),
  };
  await mkdir(join(bundle, "src"), { recursive: true });
  await writeFile(join(bundle, "src/server.ts"), "export {};\n");
  await writeFile(join(bundle, "src/tot-chat-migrations.json"), '[[64,"TurnItemMessageOrdinalIndex"]]');
  await mkdir(join(bundle, "runtime/dependencies"), { recursive: true });
  await writeFile(join(bundle, "runtime/dependencies/package.js"), "export {};\n");
  await symlink("dependencies/package.js", join(bundle, "runtime/dependency.js"));
  await writeFile(join(bundle, "package.json"), JSON.stringify({ version: "1.11.5" }));
  await writeFile(
    join(bundle, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      version: "1.11.5",
      sourceCommit: "a".repeat(40),
      sourceDigest: sourceIdentity(bundle).sourceDigest,
      platform: "darwin",
      arch: process.arch,
    }),
  );
  await mkdir(base, { recursive: true });
  await writeFile(units["tot-local.service"], "original host");
  await writeFile(units["tot-chat.service"], "original native");
  await writeFile(join(base, "host.env"), "PRIVATE_SETTING=preserved\n");
  const identity = {
    instanceId: "same-instance",
    chatEnvironmentId: "same-chat",
    workerEnvironmentId: "same-worker",
  };
  await writeFile(
    join(base, "installation.json"),
    JSON.stringify({
      version: "1.11.4",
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
  native.exec(`CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('original');
    CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO effect_sql_migrations VALUES (64, 'TurnItemMessageOrdinalIndex');`);
  native.close();
  const calls: string[] = [];
  const newHost = { version: "1.11.5", sourceCommit: "a".repeat(40) };
  const oldHost = { version: "1.11.4", sourceCommit: "b".repeat(40) };
  let runningHost: typeof newHost | null = null;
  let unitReloaded = false;
  let reconnectDuringInstall = false;
  let runtimeInstalls = 0;
  const services = {
    serviceFile: (unit: keyof typeof units) => units[unit],
    serviceStatus: async (unit: string) => (unit === "tot-local.service" ? "inactive" : "active"),
    serviceStart: async (unit: string) => {
      calls.push(`start:${unit}`);
      if (unit === "tot-local.service" && !runningHost)
        runningHost = unitReloaded ? newHost : oldHost;
    },
    serviceStop: async (unit: string) => {
      calls.push(`stop:${unit}`);
      if (unit === "tot-local.service") runningHost = null;
    },
    serviceReload: async () => {
      unitReloaded = (await readFile(units["tot-local.service"], "utf8")) === "new host";
    },
    launchAgent: () => "new host",
  };
  class Runtime {
    store: Store;
    root: string;
    constructor(value: Store, _directory: string, root: string) {
      this.store = value;
      this.root = root;
    }
    async updateBoundary() {}
    async install() {
      runtimeInstalls++;
      const link = join(this.root, "runtime/dependency.js");
      assert.equal(await readlink(link), "dependencies/package.js");
      assert.ok(
        (await realpath(link)).startsWith(this.root + "/"),
        "installed runtime links must resolve inside its own release",
      );
      assert.ok(calls.includes("stop:tot-local.service"), "inactive launchd job must be unloaded");
      this.store.set("retained-fixture", "mutated");
      const db = new DatabaseSync(nativePath);
      db.exec("UPDATE fixture SET value = 'mutated'");
      db.close();
      await writeFile(units["tot-chat.service"], "new native");
      // A desktop reconnect can start the old loaded unit before the installer replaces it.
      if (reconnectDuringInstall) runningHost = oldHost;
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
            "data:text/javascript,export const {serviceFile,serviceStart,serviceStop,serviceReload,serviceStatus,launchAgent}=globalThis.__totHostFixture.services;export const supervisorDirectory=()=>null,supervisorSpecText=(s)=>JSON.stringify(s);",
            context,
          );
        if (specifier.endsWith("/chat/runtime.ts"))
          return next(
            "data:text/javascript,export const TotChatRuntime=globalThis.__totHostFixture.Runtime,observeProviderSessionUpdateWait=async()=>undefined",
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
    await rm(home, { recursive: true, force: true });
  });
  let fetches = 0;
  let wrongInstance = true;
  let wrongVersion = false;
  let slowReadiness = false;
  let failureDuringSetup = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
      if (String(url).endsWith("/api/chat/setup")) {
        assert.equal(options?.method, "POST");
        assert.equal(failureDuringSetup, true);
        return Response.json({ error: "private fixture details" }, { status: 409 });
      }
      if (++fetches === 1)
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        });
      if (slowReadiness) await delay(1100, undefined, { signal: options?.signal ?? undefined });
      return Response.json({
        ...identity,
        ...(failureDuringSetup ? { chatEnvironmentId: null } : {}),
        instanceId: wrongInstance ? "wrong-instance" : identity.instanceId,
        host: wrongVersion ? oldHost : runningHost,
      });
    },
  );
  const { installHost } = await import("../scripts/host-install.ts");
  await assert.rejects(installHost(bundle, undefined, true), /same instance/);
  assert.equal(await readFile(units["tot-local.service"], "utf8"), "original host");
  assert.equal(await readFile(units["tot-chat.service"], "utf8"), "original native");
  assert.equal(await readFile(join(base, "host.env"), "utf8"), "PRIVATE_SETTING=preserved\n");
  const restored = new Store(dataDir);
  assert.equal(restored.get("retained-fixture"), "original");
  restored.db.close();
  const db = new DatabaseSync(nativePath);
  assert.equal(db.prepare("SELECT value FROM fixture").get()?.value, "original");
  db.close();
  assert.ok(calls.includes("stop:tot-chat.service"));
  assert.equal(calls.at(-1), "start:tot-chat.service");

  const future = new DatabaseSync(nativePath);
  future.exec("INSERT INTO effect_sql_migrations VALUES (65, 'UnknownSnapshotChange')");
  future.close();
  fetches = 0;
  await assert.rejects(installHost(bundle, undefined, true), /migration 65/);
  assert.equal(runtimeInstalls, 1, "an incompatible snapshot must stop before the target engine");
  assert.equal(await readFile(units["tot-local.service"], "utf8"), "original host");
  const checked = new DatabaseSync(nativePath);
  assert.equal(checked.prepare("SELECT value FROM fixture").get()?.value, "original");
  assert.equal(checked.prepare("SELECT name FROM effect_sql_migrations WHERE migration_id=65").get()?.name, "UnknownSnapshotChange");
  checked.exec("DELETE FROM effect_sql_migrations WHERE migration_id=65");
  checked.close();

  wrongInstance = false;
  wrongVersion = true;
  fetches = 0;
  await assert.rejects(installHost(bundle), /version, source/);
  assert.equal(await readFile(units["tot-local.service"], "utf8"), "original host");
  assert.equal(
    JSON.parse(await readFile(join(base, "installation.json"), "utf8")).version,
    oldHost.version,
  );

  wrongVersion = false;
  const receipt = await readFile(join(base, "installation.json"), "utf8");
  const { chatEnvironmentId: _chat, ...pendingSetup } = JSON.parse(receipt);
  await writeFile(join(base, "installation.json"), JSON.stringify(pendingSetup));
  failureDuringSetup = true;
  fetches = 0;
  await assert.rejects(installHost(bundle), (error: Error) => {
    assert.match(error.message, /could not initialize Tot Chat \(HTTP 409\)/);
    assert.doesNotMatch(error.message, /private fixture details/);
    return true;
  });
  assert.equal(await readFile(units["tot-local.service"], "utf8"), "original host");
  assert.equal(await readFile(units["tot-chat.service"], "utf8"), "original native");
  assert.deepEqual(JSON.parse(await readFile(join(base, "installation.json"), "utf8")), pendingSetup);
  await writeFile(join(base, "installation.json"), receipt);
  failureDuringSetup = false;

  // A healthy machines response can exceed one second while inspecting private networking.
  slowReadiness = true;
  reconnectDuringInstall = true;
  fetches = 0;
  const stages: string[] = [];
  const installed = await installHost(bundle, (stage) => stages.push(stage));
  assert.deepEqual(stages, ["preparing", "stopping", "backend", "host", "ready"]);
  assert.equal(installed.version, newHost.version);
  assert.deepEqual(runningHost, newHost, "the running process must use the reloaded unit");
});
