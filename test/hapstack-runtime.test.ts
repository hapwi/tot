import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { HapstackUpdates, HAPSTACK_REPOSITORY } from "../src/hapstack-updates.ts";
import { Engine } from "../src/engine.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import { providerInstructions } from "../src/provider/instructions.ts";

function files(version: string) {
  return new Map(
    Object.entries({
      "plugin.json": JSON.stringify({ name: "hapstack", version, repository: HAPSTACK_REPOSITORY }),
      "package.json": JSON.stringify({ name: "hapstack", version }),
      ".claude-plugin/plugin.json": JSON.stringify({ name: "hapstack", version }),
      "skills/hap-mode/SKILL.md": "Apply engineering workflows. [Runtime](references/runtime.md)",
      "skills/hap-mode/references/runtime.md":
        ".agent-workflow/hapstack.md overrides hapstack/config.md. User instructions win.",
      "skills/hap-mode/playbooks/bug-fix.md": "Focused bug fix.",
      "skills/setup-hapstack/references/configuration.md": "Project settings override global.",
      LICENSE: "MIT",
    }).map(([name, text]) => [name, Buffer.from(text)]),
  );
}

test("managed workflow is injected automatically, carried by native worker calls, suppressed by Off and refreshed only at idle", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-hap-runtime-")),
    store = new Store(dir),
    sent = [];
  const workspace = join(dir, "coordinator");
  mkdirSync(workspace);
  let commit = "a".repeat(40),
    version = "0.5.0",
    offline = false;
  const manager = new HapstackUpdates(store, dir, () => {}, {
    resolve: async () => {
      if (offline) throw Error("isolated offline");
      return commit;
    },
    download: async () => files(version),
  });
  await manager.check();
  store.set("preferences", { hapstack: true });
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "s");
  store.set("chat-native-client-since", "2026-01-01T00:00:00Z");
  store.set("chat-session:s", {
    id: "s",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    state: "idle",
    selection: { providerId: "codex", modelId: "model", runtimeMode: "approval-required" },
  });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  const worker = {
    connection: () => ({ environmentId: "regular", credentialId: "grant" }),
    call: async (name: string) =>
      name === "orchestrator_capabilities"
        ? { runtimeMode: "approval-required" }
        : {
            thread: {
              threadId: "worker",
              projectId: "project",
              latestRunId: "worker-run",
              status: "running",
              parentThreadId: null,
            },
          },
    rpc: async (method: string, input) => {
      if (method === "tools/list")
        return { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] };
      sent.push(input);
      return {
        structuredContent: {
          threadId: "worker",
          projectId: "project",
          runId: "worker-run",
          status: "running",
        },
        content: [],
      };
    },
  };
  const chat = new T3ChatCoordinator(store, worker, dir, "http://127.0.0.1:4317", () => {});
  chat.rpc = {
    runtime: () => ({ workspace, instructionsFile: join(dir, "instructions.txt") }),
    close() {},
  };
  chat.blockingPending = () => [];
  chat.engine = new Engine(store, worker, () => {}, { hapstackManager: manager });
  t.after(() => {
    chat.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await chat.refreshInstructions();
  const first = readFileSync(join(dir, "instructions.txt"), "utf8");
  assert.match(first, /Hapstack is ON/);
  assert.ok(first.includes(commit));
  assert.ok(first.includes(manager.current().entryPath));
  assert.match(first, /Read that entry and its references\/runtime.md automatically/);
  assert.equal(chat.session().workflow.bundle.source, "app-managed");
  chat.receiveRun({ id: "run", threadId: "main", userMessageId: "input", status: "running" });
  chat.adoptNativeMessage({
    id: "input",
    threadId: "main",
    role: "user",
    createdBy: "user",
    creationSource: "web",
    runId: "run",
    text: "Fix the bug.",
    createdAt: "2026-10-19T10:00:00Z",
  });
  chat.receiveRun({ id: "run", threadId: "main", userMessageId: "input", status: "running" });
  const originalPin = store.get("work-hapstack:input");
  commit = "b".repeat(40);
  version = "0.5.1";
  await manager.check();
  assert.equal(readFileSync(join(dir, "instructions.txt"), "utf8"), first);
  assert.equal(store.get("work-hapstack:input").commit, originalPin.commit);
  chat.source = () => ({
    verify: async () => ({
      thread: { runtimeMode: "approval-required" },
      provenance: { environmentId: "tot", runId: "run" },
    }),
    assertCurrent() {},
  });
  const bridge = new WorkerMcp(chat),
    binding = { workId: "input", sourceWorkId: "input", coordinatorRunId: "run" };
  const launch = {
    projectId: "project",
    title: "Fix",
    message: "Intended behavior: fix the reported bug.",
  };
  await bridge.call(binding, "t3_thread_launch", launch);
  assert.ok(sent[0].arguments.message.includes(originalPin.commit));
  assert.ok(sent[0].arguments.message.includes(originalPin.entryPath));
  assert.ok(!sent[0].arguments.message.includes(commit));
  store.set("preferences", { hapstack: false });
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: "Keep the fix scoped.",
  });
  assert.match(sent[1].arguments.message, /Hapstack is OFF/);
  assert.ok(!sent[1].arguments.message.includes(originalPin.entryPath));
  assert.ok(!sent[1].arguments.message.includes(originalPin.commit));
  // Accepted retries still return their original receipt after a workflow toggle.
  await bridge.call(binding, "t3_thread_launch", launch);
  assert.equal(sent.length, 2);
  assert.equal(readFileSync(join(dir, "instructions.txt"), "utf8"), first);
  chat.saveSession({ ...chat.session(), state: "idle", activeInputId: null, activeRunId: null });
  await chat.refreshInstructions();
  assert.match(readFileSync(join(dir, "instructions.txt"), "utf8"), /Hapstack is OFF/);
  assert.ok(!readFileSync(join(dir, "instructions.txt"), "utf8").includes(originalPin.entryPath));
  store.set("preferences", { hapstack: true });
  await new Promise((resolve) => setImmediate(resolve));
  await chat.instructionRefresh;
  assert.ok(readFileSync(join(dir, "instructions.txt"), "utf8").includes(commit));
  assert.equal(chat.session().workflow.bundle.version, "0.5.1");
  commit = "c".repeat(40);
  version = "0.5.2";
  await manager.check();
  await new Promise((resolve) => setImmediate(resolve));
  await chat.instructionRefresh;
  assert.ok(readFileSync(join(dir, "instructions.txt"), "utf8").includes(commit));
  assert.equal(chat.session().workflow.bundle.version, "0.5.2");
  assert.equal(store.get("work-hapstack:input").commit, originalPin.commit);
  const success = manager.view().update.lastSuccessfulAt;
  offline = true;
  await manager.check();
  assert.equal(manager.current().commit, commit);
  assert.equal(manager.view().update.status, "check_failed");
  assert.equal(manager.view().update.lastSuccessfulAt, success);
  assert.equal(manager.view().update.stale, true);
  assert.ok(providerInstructions(store).text.includes(commit));
});
