import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServiceSupervisor } from "./fixtures/desktop-contracts/service-supervisor.ts";
import {
  serviceFile,
  serviceStart,
  serviceStatus,
  serviceStop,
  supervisorSpecText,
  type SupervisorSpec,
} from "../src/host-service.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean, ms = 5000) {
  for (const started = Date.now(); Date.now() - started < ms; await wait(25))
    if (await check()) return;
  throw new Error("Timed out.");
}
async function setup(t: test.TestContext, script: string, extra: Partial<SupervisorSpec> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "tot-sup-"));
  const spec: SupervisorSpec = {
    args: ["/bin/sh", "-c", script],
    cwd: directory,
    environment: { PATH: "/usr/bin:/bin", MARK: "from-spec" },
    restart: "on-failure",
    restartSec: 0.05,
    ...extra,
  };
  await writeFile(join(directory, "tot-chat.service.json"), supervisorSpecText(spec));
  const supervisor = new ServiceSupervisor(directory, { graceMs: 2000 });
  await supervisor.listen();
  const previous = process.env.TOT_SUPERVISOR;
  process.env.TOT_SUPERVISOR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOT_SUPERVISOR;
    else process.env.TOT_SUPERVISOR = previous;
    await supervisor.close();
  });
  return { directory, supervisor };
}

test("service calls reach the app's supervisor, which runs the spec with only its environment", async (t) => {
  const { directory } = await setup(t, 'echo "started $MARK $HOME"; exec sleep 30');
  assert.equal(serviceFile("tot-chat.service"), join(directory, "tot-chat.service.json"));
  assert.equal(await serviceStatus("tot-chat.service"), "inactive");
  await serviceStart("tot-chat.service");
  assert.equal(await serviceStatus("tot-chat.service"), "active");
  const log = join(directory, "tot-chat.service.log");
  await until(async () => (await readFile(log, "utf8").catch(() => "")).includes("started"));
  assert.equal((await readFile(log, "utf8")).trim(), "started from-spec");
  const pid = Number(await readFile(join(directory, "tot-chat.service.pid"), "utf8"));
  assert.ok(pid > 1);
  await serviceStop("tot-chat.service");
  assert.equal(await serviceStatus("tot-chat.service"), "inactive");
  assert.throws(() => process.kill(pid, 0));
});

test("a failed service restarts with backoff and a requested stop does not", async (t) => {
  const { directory, supervisor } = await setup(t, "echo run >> runs; sleep 0.1; exit 3");
  await supervisor.start("tot-chat.service");
  const runs = async () =>
    (await readFile(join(directory, "runs"), "utf8").catch(() => "")).split("\n").filter(Boolean)
      .length;
  await until(async () => (await runs()) >= 3);
  await supervisor.stop("tot-chat.service");
  const after = await runs();
  await wait(400);
  assert.equal(await runs(), after);
  assert.equal(supervisor.status("tot-chat.service"), "inactive");
});

test("a clean exit is not restarted", async (t) => {
  const { directory, supervisor } = await setup(t, "echo run >> runs; exit 0");
  await supervisor.start("tot-chat.service");
  await until(() => supervisor.status("tot-chat.service") === "inactive");
  await wait(300);
  assert.equal((await readFile(join(directory, "runs"), "utf8")).trim(), "run");
});

test("a service that ignores SIGTERM is killed after the grace period", async (t) => {
  const { supervisor } = await setup(t, "trap '' TERM; while :; do sleep 0.05; done");
  await supervisor.start("tot-chat.service");
  await wait(100);
  const started = Date.now();
  await supervisor.stop("tot-chat.service");
  assert.ok(Date.now() - started >= 1900);
});

test("an orphan left by a crashed app is stopped before the service starts again", { timeout: 5000 }, async (t) => {
  const script = "setInterval(() => {}, 30000); // unique-orphan-marker";
  const { directory, supervisor } = await setup(t, "", {
    args: [process.execPath, "-e", script],
  });
  const { spawn } = await import("node:child_process");
  const orphan = spawn(process.execPath, ["-e", script], {
    stdio: "ignore",
  });
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 30000); // unrelated"], {
    stdio: "ignore",
  });
  t.after(() => {
    orphan.kill();
    unrelated.kill();
  });
  await Promise.all([orphan, unrelated].map((child) => new Promise((r) => child.once("spawn", r))));
  const exited = new Promise<NodeJS.Signals | null>((resolve) =>
    orphan.once("exit", (_code, signal) => resolve(signal)),
  );
  await writeFile(join(directory, "tot-chat.service.pid"), String(unrelated.pid));
  await supervisor.start("tot-chat.service");
  assert.equal(unrelated.exitCode, null, "a reused pid running something else is left alone");
  assert.doesNotThrow(() => process.kill(unrelated.pid!, 0));
  await supervisor.stop("tot-chat.service");
  await writeFile(
    join(directory, "orphan.service.json"),
    await readFile(join(directory, "tot-chat.service.json")),
  );
  await writeFile(join(directory, "orphan.service.pid"), String(orphan.pid));
  await supervisor.start("orphan.service");
  assert.equal(await exited, "SIGTERM");
  assert.equal(supervisor.status("orphan.service"), "active");
});

test("an invalid spec is refused", async (t) => {
  const { directory, supervisor } = await setup(t, "true");
  await writeFile(join(directory, "tot-chat.service.json"), JSON.stringify({ args: ["sh"] }));
  await assert.rejects(supervisor.start("tot-chat.service"), /spec is invalid/);
  await assert.rejects(serviceStart("tot-chat.service"), /spec is invalid/);
});
