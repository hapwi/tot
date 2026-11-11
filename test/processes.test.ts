import test from "node:test";
import assert from "node:assert/strict";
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

test("a slow command returns at the wait limit without blocking on it", async (t) => {
  const { root, processes } = await fixture(t);
  const started = Date.now();
  const result = await processes.run({ projectId: "p", cwd: root, command: "sleep 30", waitSeconds: 1 });
  assert.ok(Date.now() - started < 3000);
  assert.equal(result.status, "running");
  processes.command({ action: "stop", id: result.id });
  await new Promise((resolve) => setTimeout(resolve, 300));
});

test("tot_run child env keeps PATH and drops service secrets", async (t) => {
  const { root, processes } = await fixture(t);
  const marker = "svc-token-9f3a";
  const safe = "visible-tot-value";
  const prior = {
    TOT_SERVICE_TOKEN: process.env.TOT_SERVICE_TOKEN,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    UNRELATED_PLAIN: process.env.UNRELATED_PLAIN,
    TOT_RUN_PUBLIC: process.env.TOT_RUN_PUBLIC,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.TOT_SERVICE_TOKEN = marker;
  process.env.OPENAI_API_KEY = marker;
  process.env.UNRELATED_PLAIN = marker;
  process.env.TOT_RUN_PUBLIC = safe;
  const result = await processes.run({
    projectId: "p",
    cwd: root,
    command:
      "node -e 'const e=process.env; console.log([e.PATH?\"path\":\"\", e.TOT_SERVICE_TOKEN?\"leaked\":\"\", e.OPENAI_API_KEY?\"leaked\":\"\", e.UNRELATED_PLAIN?\"leaked\":\"\", e.TOT_RUN_PUBLIC||\"\"].join(\"|\"))'",
  });
  assert.equal(result.status, "exited");
  assert.equal(result.exitCode, 0);
  assert.equal(result.output.trim(), `path||||${safe}`);
  assert.equal(result.output.includes(marker), false);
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
});
