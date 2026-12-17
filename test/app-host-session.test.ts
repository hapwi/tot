import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { appHostSession, appHostOwner, ownerForStop } from "../src/app-host-session.ts";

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
