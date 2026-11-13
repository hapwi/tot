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
  const result = await processes.run({
    projectId: "p",
    cwd: root,
    command: "sleep 30",
    waitSeconds: 1,
  });
  assert.ok(Date.now() - started < 3000);
  assert.equal(result.status, "running");
  processes.command({ action: "stop", id: result.id });
  await new Promise((resolve) => setTimeout(resolve, 300));
});

test("tot_run drops Tot's own secrets and keeps the user's environment", async (t) => {
  const { root, processes } = await fixture(t);
  const names = [
    "TOT_PUSH_PRIVATE_KEY",
    "TOT_SERVICE_TOKEN",
    "TOT_RUN_PUBLIC",
    "SSH_AUTH_SOCK",
    "GH_TOKEN",
  ];
  const prior = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of prior) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) process.env[name] = `value-of-${name}`;
  const result = await processes.run({
    projectId: "p",
    cwd: root,
    command: `node -e 'console.log(${JSON.stringify(names)}.map((name) => name + "=" + (process.env[name] ?? "")).join(" "))'`,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(
    result.output.trim(),
    "TOT_PUSH_PRIVATE_KEY= TOT_SERVICE_TOKEN= TOT_RUN_PUBLIC=value-of-TOT_RUN_PUBLIC SSH_AUTH_SOCK=value-of-SSH_AUTH_SOCK GH_TOKEN=value-of-GH_TOKEN",
  );
});

test("waitFor is a literal search so '(a+)+$' does not hang or discard the command", async (t) => {
  const { root, processes } = await fixture(t);
  const started = Date.now();
  const missed = await processes.run({
    projectId: "p",
    cwd: root,
    command: "node -e \"console.log('ok')\"",
    waitFor: "(a+)+$",
    waitSeconds: 5,
  });
  assert.ok(Date.now() - started < 3000, "a bad regex needle returns without stalling the wait");
  assert.equal(missed.status, "exited");
  assert.equal(missed.exitCode, 0);
  assert.match(missed.output, /ok/);
  const matchedAt = Date.now();
  const matched = await processes.run({
    projectId: "p",
    cwd: root,
    command: "node -e 'console.log(\"(a+)+$\"); setInterval(() => {}, 1000)'",
    waitFor: "(a+)+$",
    waitSeconds: 5,
  });
  assert.ok(Date.now() - matchedAt < 3000, "literal text matches before the wait limit");
  assert.equal(matched.status, "running");
  assert.match(matched.output, /\(a\+\)\+\$/);
  processes.command({ action: "stop", id: matched.id });
  const alternative = await processes.run({
    projectId: "p",
    cwd: root,
    command: "node -e 'console.log(\"Server LISTENING\"); setInterval(() => {}, 1000)'",
    waitFor: "ready|listening",
    waitSeconds: 5,
  });
  assert.equal(alternative.status, "running", "either alternative ends the wait, ignoring case");
  processes.command({ action: "stop", id: alternative.id });
});
