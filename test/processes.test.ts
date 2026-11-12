import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Processes } from "../src/processes.ts";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-processes-"));
  const store = new Store(root);
  t.after(async () => {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, processes: new Processes(store, root) };
}

test("a quick command returns its exit code and output in the same call", async (t) => {
  const { root, processes } = await fixture(t);
  const result = await processes.run({ projectId: "p", cwd: root, command: "echo hello; exit 3" });
  assert.equal(result.status, "exited");
  assert.equal(result.exitCode, 3);
  assert.match(result.output, /hello/);
});

test("a server returns once ready and keeps running until stopped", async (t) => {
  const { root, processes } = await fixture(t);
  const started = Date.now();
  const result = await processes.run({
    projectId: "p",
    cwd: root,
    command: "sleep 0.5; echo 'ready at http://localhost:5999/'; sleep 30",
    waitSeconds: 10,
  });
  assert.ok(Date.now() - started < 5000, "returns at readiness, not at the wait limit");
  assert.equal(result.status, "running");
  assert.deepEqual(result.urls, ["http://localhost:5999/"]);
  assert.equal((processes.command({ action: "list" }) as any).processes[0]?.status, "running");
  processes.command({ action: "stop", id: result.id });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((processes.command({ action: "read", id: result.id }) as any).status, "exited");
});

test("a missing working directory does not crash the service", async (t) => {
  const { root, processes } = await fixture(t);
  await assert.rejects(
    processes.run({ projectId: "p", cwd: join(root, "missing-dir"), command: "echo hi" }),
    /could not start/,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("reading a process returns only the tail of a large log", async (t) => {
  const { root, processes } = await fixture(t);
  const result = await processes.run({ projectId: "p", cwd: root, command: "echo ready" });
  writeFileSync(join(root, "processes", `${result.id}.log`), `${"€".repeat(10000)}TAIL-MARKER`);
  const read = processes.command({ action: "read", id: result.id }) as { output: string };
  assert.match(read.output, /TAIL-MARKER$/);
  assert.ok(read.output.length < 4000);
  assert.ok(Buffer.byteLength(read.output) <= 4000);
});

test("a slow command returns at the wait limit without blocking on it", async (t) => {
  const { root, processes } = await fixture(t);
  const started = Date.now();
  const result = await processes.run({ projectId: "p", cwd: root, command: "sleep 30", waitSeconds: 1 });
  assert.ok(Date.now() - started < 3000);
  assert.equal(result.status, "running");
  processes.command({ action: "stop", id: result.id });
  await new Promise((resolve) => setTimeout(resolve, 300));
});
