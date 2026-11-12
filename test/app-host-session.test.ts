import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appHostSession, appHostOwner, ownerForStop } from "../src/app-host-session.ts";
import { DesktopHostSession } from "../desktop/host-session.ts";
import { desktopLifecycle } from "../desktop/lifecycle.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("app ownership refuses a customized service or an unrelated installation", () => {
  const unit = "exact installed Tot unit";
  const receipt = {
    product: "Tot",
    instanceId: "instance",
    dataDir: "/private/tot",
    unitSha256: createHash("sha256").update(unit).digest("hex"),
  };
  assert.equal(appHostOwner(receipt, unit).instanceId, "instance");
  assert.throws(() => appHostOwner(receipt, unit + " changed"), /preserved/);
  assert.throws(() => appHostOwner({ ...receipt, product: "Other" }, unit), /preserved/);
  assert.throws(() => appHostOwner({ ...receipt, dataDir: "relative" }, unit), /preserved/);
});

test("a fresh helper stops only the instance the desktop recorded", () => {
  const installed = { instanceId: "kept", dataDir: "/data", unitSha256: "abc" };
  assert.deepEqual(ownerForStop(null, "kept", installed), installed);
  assert.deepEqual(ownerForStop(installed, null, installed), installed);
  assert.throws(() => ownerForStop(null, "other", installed), /preserved/);
  assert.throws(() => ownerForStop(null, undefined, installed), /no recorded/);
  assert.throws(() => ownerForStop(null, "kept", null), /preserved/);
  assert.throws(
    () => ownerForStop({ ...installed, instanceId: "memory" }, "memory", installed),
    /preserved/,
  );
});

test("stop forwards the desktop's recorded instance id", async () => {
  const events = new EventEmitter();
  const stopped: Array<string | undefined> = [];
  appHostSession(
    {
      receive: (listener) => events.on("message", listener),
      disconnected: (listener) => events.on("disconnect", listener),
      send: () => {},
      finish: () => {},
    },
    {
      start: async () => ({ instanceId: "kept" }),
      install: async () => {},
      stop: async (instanceId?: string) => {
        stopped.push(instanceId);
      },
    },
  );
  events.emit("message", { id: "stop-kept", action: "stop", instanceId: "kept" });
  await tick();
  assert.deepEqual(stopped, ["kept"]);
});

test("losing the app during an accepted install waits for it before stopping the host", async () => {
  const events = new EventEmitter(),
    calls: string[] = [];
  let finishInstall!: () => void;
  const install = new Promise<void>((resolve) => {
    finishInstall = resolve;
  });
  appHostSession(
    {
      receive: (listener) => events.on("message", listener),
      disconnected: (listener) => events.on("disconnect", listener),
      send: () => {},
      finish: (failed) => {
        assert.equal(failed, false);
        calls.push("finished");
      },
    },
    {
      start: async () => {
        calls.push("start");
      },
      install: async () => {
        calls.push("install");
        await install;
        calls.push("installed");
      },
      stop: async () => {
        calls.push("stop");
      },
    },
  );
  events.emit("message", { id: "install", action: "install" });
  await tick();
  events.emit("disconnect");
  await tick();
  assert.deepEqual(calls, ["install"]);
  finishInstall();
  await tick();
  assert.deepEqual(calls, ["install", "installed", "stop", "finished"]);
});

test("a failed shutdown retains the owned helper for an explicit quit retry", async () => {
  const events = new EventEmitter(),
    replies: { id: string; kind: string }[] = [];
  let stops = 0,
    finished = false;
  appHostSession(
    {
      receive: (listener) => events.on("message", listener),
      disconnected: (listener) => events.on("disconnect", listener),
      connected: () => true,
      send: (message) => replies.push(message),
      finish: () => {
        finished = true;
      },
    },
    {
      start: async () => {},
      install: async () => {},
      stop: async () => {
        if (++stops === 1) throw new Error("Service changed");
      },
    },
  );
  events.emit("message", { id: "quit-1", action: "stop" });
  await tick();
  assert.equal(finished, false);
  assert.equal(replies[0].kind, "error");
  events.emit("message", { id: "quit-2", action: "stop" });
  await tick();
  assert.equal(stops, 2);
  assert.equal(finished, true);
  assert.equal(replies[1].kind, "result");
});

test("quit awaits owned-host shutdown and coalesces repeated quit events", async () => {
  const app = new EventEmitter() as EventEmitter & { quit(): void };
  let quits = 0,
    stops = 0,
    complete!: () => void;
  app.quit = () => {
    quits++;
  };
  const lifecycle = desktopLifecycle(app as never, {
    stop: () => {
      stops++;
      return new Promise<void>((resolve) => {
        complete = resolve;
      });
    },
    failed: (error) => {
      throw error;
    },
  });
  let prevented = 0;
  assert.equal(lifecycle.canCloseMainWindow(), false);
  const event = {
    preventDefault: () => {
      prevented++;
    },
  };
  app.emit("before-quit", event);
  app.emit("before-quit", event);
  await tick();
  assert.equal(stops, 1);
  assert.equal(quits, 0);
  assert.equal(prevented, 2);
  complete();
  await tick();
  assert.equal(quits, 1);
  assert.equal(lifecycle.canCloseMainWindow(), true);
  app.emit("before-quit", event);
  assert.equal(prevented, 2, "the completed shutdown permits the final quit");
});

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-app-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "bin"));
  await mkdir(join(root, "scripts"));
  await symlink(process.execPath, join(root, "bin/node"));
  const implementation = pathToFileURL(resolve("src/app-host-session.ts")).href;
  await writeFile(
    join(root, "scripts/desktop-host-session.ts"),
    `
import {appendFileSync,writeFileSync} from 'node:fs';
import {appHostSession} from ${JSON.stringify(implementation)};
const log=${JSON.stringify(join(root, "events"))};
writeFileSync(${JSON.stringify(join(root, "helper-pid"))},String(process.pid));
const note=x=>appendFileSync(log,x+'\\n');
appHostSession({receive:f=>process.on('message',f),disconnected:f=>process.once('disconnect',f),
send:x=>{if(process.connected)process.send(x)},finish:failed=>{process.exitCode=failed?1:0;if(process.connected)process.disconnect()}},
{start:async()=>{note('start')},prepareUpdate:async()=>{note('sealed-runs')},install:async progress=>{progress('staging');note('install');return {version:'test'}},
stop:async()=>{note('stop-intake');note('stop-native')}});
`,
  );
  return root;
}

test("the desktop session uses one owned channel for startup, in-app install and shutdown", async (t) => {
  const root = await fixture(t),
    session = new DesktopHostSession(root);
  const progress: string[] = [];
  await session.start();
  await session.prepareUpdate();
  assert.deepEqual(await session.install((text) => progress.push(text)), { version: "test" });
  await session.stop();
  assert.deepEqual(progress, ["staging"]);
  assert.equal(
    await readFile(join(root, "events"), "utf8"),
    "start\nsealed-runs\ninstall\nstop-intake\nstop-native\n",
  );
});

test("a connecting client that never owns the host starts and stops no helper", async (t) => {
  const root = await fixture(t),
    session = new DesktopHostSession(root);
  await session.stop();
  await assert.rejects(readFile(join(root, "helper-pid")), { code: "ENOENT" });
});

test("an abrupt hosting-app exit disconnects IPC and stops the owned host", async (t) => {
  const root = await fixture(t);
  const owner = pathToFileURL(resolve("desktop/host-session.ts")).href;
  const main = join(root, "parent.mjs");
  await writeFile(
    main,
    `import {DesktopHostSession} from ${JSON.stringify(owner)};
const session=new DesktopHostSession(${JSON.stringify(root)});await session.start();process.send('ready');setInterval(()=>{},1000);`,
  );
  const parent = spawn(process.execPath, [main], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  t.after(() => {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
  });
  const ready = await Promise.race([
    once(parent, "message"),
    once(parent, "exit").then(() => {
      throw Error("Fixture exited before ready");
    }),
  ]);
  assert.equal(ready[0], "ready");
  parent.kill("SIGKILL");
  await once(parent, "exit");
  const deadline = Date.now() + 3000;
  let events = "";
  while (Date.now() < deadline) {
    events = await readFile(join(root, "events"), "utf8");
    if (events.endsWith("stop-native\n")) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(events, "start\nstop-intake\nstop-native\n");
});
