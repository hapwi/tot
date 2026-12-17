import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate, setTimeout } from "node:timers/promises";
import { ServiceSupervisor } from "./fixtures/desktop-contracts/service-supervisor.ts";
import { supervisorSpecText } from "../src/host-service.ts";

const unit = "tot-chat.service";
const childScript = "setInterval(() => {}, 10_000)";

async function fixture(t: test.TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), "tot-pid-lifecycle-"));
  const supervisor = new ServiceSupervisor(directory, { graceMs: 500 });
  const pidFile = join(directory, `${unit}.pid`);
  const args = [process.execPath, "-e", childScript, directory];
  t.after(async () => {
    await supervisor.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  await fs.writeFile(
    join(directory, `${unit}.json`),
    supervisorSpecText({
      args,
      cwd: directory,
      environment: {},
      restart: "no",
      restartSec: 0,
    }),
  );
  return { supervisor, pidFile, args, directory };
}

async function publishedPid(pidFile: string, signal: AbortSignal, previous?: number) {
  for (;;) {
    const pid = Number(await fs.readFile(pidFile, "utf8").catch(() => ""));
    if (pid > 1 && pid !== previous) return pid;
    await setTimeout(10, undefined, { signal });
  }
}

test("stopping and restarting a unit leaves the replacement PID recorded", { timeout: 5000 }, async (t) => {
  const { supervisor, pidFile } = await fixture(t);
  await supervisor.start(unit);
  const originalPid = await publishedPid(pidFile, t.signal);
  const removalStarted = Promise.withResolvers<void>();
  const allowRemoval = Promise.withResolvers<void>();
  const rm = fs.rm;
  let delayFirstRemoval = true;
  const mock = t.mock.method(fs, "rm", async (path: string, options?: Parameters<typeof rm>[1]) => {
    if (path === pidFile && delayFirstRemoval) {
      delayFirstRemoval = false;
      removalStarted.resolve();
      await allowRemoval.promise;
    }
    await rm(path, options);
  });
  syncBuiltinESMExports();
  try {
    const stopped = supervisor.stop(unit);
    await removalStarted.promise;
    const stopState = await Promise.race([
      stopped.then(() => "stop returned before PID cleanup"),
      setImmediate("stop is waiting for PID cleanup"),
    ]);
    const restarted = supervisor.start(unit);
    allowRemoval.resolve();
    await Promise.all([stopped, restarted]);
    assert.equal(stopState, "stop is waiting for PID cleanup");
    const replacementPid = await publishedPid(pidFile, t.signal, originalPid);
    assert.equal(process.kill(replacementPid, 0), true);
    assert.equal(await fs.readFile(pidFile, "utf8"), String(replacementPid));
  } finally {
    allowRemoval.resolve();
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a stop requested during startup waits and leaves no running unit or PID file", { timeout: 5000 }, async (t) => {
  const { supervisor, pidFile } = await fixture(t);
  await Promise.all([supervisor.start(unit), supervisor.stop(unit)]);
  assert.equal(supervisor.status(unit), "inactive");
  await assert.rejects(fs.readFile(pidFile), { code: "ENOENT" });
});

test("the same unit ignores an unrelated PID and terminates a matching orphan", { timeout: 5000 }, async (t) => {
  const { supervisor, pidFile, args, directory } = await fixture(t);
  const ownedChild = async (marker: string) => {
    const child = spawn(args[0], ["--no-warnings", ...args.slice(1, -1), marker], { stdio: "ignore" });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    });
    await once(child, "spawn");
    return { child, exited };
  };
  const unrelated = await ownedChild(`${directory}-different`);
  const orphan = await ownedChild(directory);
  await fs.writeFile(pidFile, String(unrelated.child.pid));
  await supervisor.start(unit);
  assert.equal(unrelated.child.kill(0), true);
  await supervisor.stop(unit);

  await fs.writeFile(pidFile, String(orphan.child.pid));
  await supervisor.start(unit);
  const exit = await Promise.race([
    orphan.exited,
    setTimeout(1000, null, { ref: false, signal: t.signal }),
  ]);
  assert.deepEqual(exit, [null, "SIGTERM"]);
  const replacementPid = await publishedPid(pidFile, t.signal, orphan.child.pid);
  assert.equal(process.kill(replacementPid, 0), true);
  assert.equal(unrelated.child.kill(0), true);
});
