import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { isRecord } from "../src/shared/json.ts";
import { nativeRun, nativeMessage } from "./fixtures/native-projection.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { Store } from "../src/store.ts";
import { HapstackUpdates, HAPSTACK_REPOSITORY } from "../src/hapstack-updates.ts";
import { Engine } from "../src/engine.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import {
  effectiveWorkflow,
  privateWorkflowGuidance,
  readPinnedWorkflow,
  workerWorkflowContext,
} from "../src/hapstack-context.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { buildRuntimeInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";

test("the bundled pin gives workers readable skills and a commit-specific remote fallback", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-hapstack-pin-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const pin = effectiveWorkflow(store);
  assert.ok(pin.enabled);
  assert.match(readFileSync(pin.bundle.entryPath, "utf8"), /^---/);
  assert.match(
    readFileSync(join(pin.bundle.root!, "skills/hap-mode/references/runtime.md"), "utf8"),
    /runtime/i,
  );
  assert.equal(readPinnedWorkflow(pin), readFileSync(pin.bundle.entryPath, "utf8"));
  assert.equal(readPinnedWorkflow({ ...pin, bundle: { ...pin.bundle, root: undefined } }), readPinnedWorkflow(pin));
  for (const path of ["hap-mode/references/runtime.md", "hap-mode/playbooks/bug-fix.md"]) {
    assert.equal(readPinnedWorkflow(pin, path), readFileSync(join(pin.bundle.root!, "skills", path), "utf8"));
  }
  assert.throws(() => readPinnedWorkflow(pin, "../CHANGELOG.md"));
  assert.throws(() => readPinnedWorkflow({ enabled: false }));
  const prompt = workerWorkflowContext("Inspect this change", pin);
  assert.ok(prompt.includes(pin.bundle.entryPath));
  assert.ok(
    prompt.includes(
      `https://raw.githubusercontent.com/hapwi/hapstack/${pin.bundle.commit}/skills/`,
    ),
  );
  assert.match(privateWorkflowGuidance(pin), /For engineering|ON for engineering/);
  assert.doesNotMatch(
    privateWorkflowGuidance({ enabled: false }),
    /raw.githubusercontent|SKILL\.md/,
  );
});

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
    sent: { arguments: { message: string } }[] = [];
  const workspace = join(dir, "coordinator");
  mkdirSync(workspace);
  let commit = "a".repeat(40),
    version = "0.7.0",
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
    backend: "tot-t3",
    projectId: "project",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    state: "idle",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
  } satisfies ChatProviderSession);
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  const worker = new T3(store);
  store.set("connection", { environmentId: "regular", credentialId: "grant" });
  t.mock.method(worker, "call", async (name: T3ToolName) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : name === "orchestrator_capabilities"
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
  );
  t.mock.method(worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list")
      return { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] };
    assert.ok(isRecord(input.arguments) && typeof input.arguments.message === "string");
    sent.push({ arguments: { message: input.arguments.message } });
    return {
      structuredContent: {
        threadId: "worker",
        projectId: "project",
        runId: "worker-run",
        status: "running",
      },
      content: [],
    };
  });
  const chat = new T3ChatCoordinator(store, worker, dir, "http://127.0.0.1:4317", () => {});
  t.mock.method(chat.rpc, "runtime", () => ({
    workspace,
    instructionsFile: join(dir, "instructions.txt"),
  }));
  t.mock.method(chat, "blockingPending", () => []);
  chat.engine = new Engine(store, worker, () => {}, { hapstackManager: manager });
  t.after(() => {
    chat.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const workflow = () => {
    const pin = chat.requireSession().workflow;
    assert.ok(pin?.enabled);
    return pin.bundle;
  };
  await chat.refreshInstructions();
  const first = readFileSync(join(dir, "instructions.txt"), "utf8");
  assert.match(first, /Hapstack is ON/);
  assert.ok(first.includes(commit));
  assert.ok(first.includes(manager.current().entryPath));
  assert.match(first, /Read that entry and its references\/runtime.md automatically/);
  assert.equal(workflow().source, "app-managed");
  chat.receiveRun(nativeRun("run", "main", "running", { userMessageId: "input" }));
  chat.adoptNativeMessage(
    nativeMessage("input", {
      id: "input",
      threadId: "main",
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId: "run",
      text: "Fix the bug.",
      createdAt: "2026-10-19T10:00:00Z",
    }),
  );
  chat.receiveRun(nativeRun("run", "main", "running", { userMessageId: "input" }));
  const originalPin = store.get("work-hapstack:input");
  assert.ok(originalPin);
  commit = "b".repeat(40);
  version = "0.7.1";
  await manager.check();
  assert.equal(readFileSync(join(dir, "instructions.txt"), "utf8"), first);
  assert.equal(store.get("work-hapstack:input")?.commit, originalPin.commit);
  t.mock.method(chat, "source", () => ({
    verify: async () => ({
      thread: { threadId: "main", runtimeMode: "approval-required", interactionMode: "default" },
      provenance: { workId: "input", environmentId: "tot", threadId: "main", runId: "run" },
    }),
    assertCurrent() {},
  }));
  const bridge = new WorkerMcp(chat),
    binding = { workId: "input", sourceWorkId: "input", coordinatorRunId: "run" };
  const launch = {
    projectId: "project",
    title: "Fix",
    message: prepareDeveloperBrief(store, chat.work("input")!, {
      projectId: "project",
      intendedBehavior: "Fix the reported bug.",
      context: "Original request.",
      acceptanceCriteria: ["Fix stays scoped."],
    }).message,
  };
  await bridge.call(binding, "t3_thread_launch", launch);
  assert.equal(manager.view().usage.workerCount, 1);
  assert.equal(manager.view().usage.lastVersion, "0.7.0");
  assert.ok(sent[0].arguments.message.includes(originalPin.commit));
  assert.ok(sent[0].arguments.message.includes(originalPin.entryPath));
  assert.ok(!sent[0].arguments.message.includes(commit));
  assert.match(
    sent[0].arguments.message,
    /Delegate only when the user requests it or an allowed workflow calls for it/,
  );
  assert.doesNotMatch(sent[0].arguments.message, /Delegate independent pieces.*when useful/);
  assert.match(sent[0].arguments.message, /name the Hapmode playbook or skill you actually used/);
  assert.match(sent[0].arguments.message, /Cut eyebrows, redundant subtitles/);
  assert.match(sent[0].arguments.message, /Inspect the changed surface at the relevant sizes/);
  const brief = prepareDeveloperBrief(store, chat.work("input")!, {
    projectId: "project",
    intendedBehavior: "Keep the fix scoped.",
    context: "Continue the same accepted task.",
    acceptanceCriteria: ["Retain the recorded workflow pin."],
  });
  assert.equal(brief.message, brief.content);
  assert.ok(!brief.message.includes("tot-workflow-context"));
  // Reconstructing the bridge simulates a Tot restart: only accepted receipts count.
  await new WorkerMcp(chat).call(binding, "t3_thread_send", {
    threadId: "worker",
    message: brief.message,
  });
  assert.equal(manager.view().usage.workerCount, 1, "follow-ups do not inflate the worker count");
  assert.ok(sent[1].arguments.message.startsWith(brief.content));
  assert.ok(!sent[1].arguments.message.includes("tot-workflow-context"));
  assert.ok(sent[1].arguments.message.startsWith(brief.content), "changed context stays first");
  assert.match(sent[1].arguments.message, /Hapstack remains ON at pinned commit/);
  assert.ok(sent[1].arguments.message.includes(originalPin.commit));
  assert.ok(
    !sent[1].arguments.message.includes(originalPin.entryPath),
    "the full initialization is not repeated",
  );
  assert.ok(!sent[1].arguments.message.includes(commit));
  store.set("preferences", { hapstack: false });
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: prepareDeveloperBrief(store, chat.work("input")!, {
      projectId: "project",
      intendedBehavior: "Keep the fix scoped.",
      context: "Same scoped task.",
      acceptanceCriteria: ["Preserve workflow pin."],
    }).message,
  });
  assert.match(sent[2].arguments.message, /Hapstack is OFF/);
  assert.match(sent[2].arguments.message, /Cut eyebrows, redundant subtitles/);
  assert.doesNotMatch(sent[2].arguments.message, /name the Hapmode playbook/);
  assert.ok(!sent[2].arguments.message.includes(originalPin.entryPath));
  assert.ok(!sent[2].arguments.message.includes(originalPin.commit));
  // Accepted retries still return their original receipt after a workflow toggle.
  await bridge.call(binding, "t3_thread_launch", launch);
  assert.equal(sent.length, 3);
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: prepareDeveloperBrief(store, chat.work("input")!, {
      projectId: "project",
      intendedBehavior: "Another scoped follow-up while disabled.",
      context: "Same scoped task.",
      acceptanceCriteria: ["Preserve workflow pin."],
    }).message,
  });
  assert.doesNotMatch(sent[3].arguments.message, /Hapstack remains OFF|tot-workflow-context/);
  for (const sentMessage of [sent[0], sent[2]]) {
    assert.match(sentMessage.arguments.message, /Do not commit, push, release/);
    assert.match(sentMessage.arguments.message, /Tot owns delivery/);
    assert.equal(sentMessage.arguments.message.split("Worker handoff\n").length - 1, 1);
  }
  assert.ok(!sent[3].arguments.message.includes("tot-workflow-context"));
  store.set("preferences", { hapstack: true });
  await bridge.call(binding, "t3_thread_send", {
    threadId: "worker",
    message: prepareDeveloperBrief(store, chat.work("input")!, {
      projectId: "project",
      intendedBehavior: "Resume the pinned workflow configuration.",
      context: "Same scoped task.",
      acceptanceCriteria: ["Preserve workflow pin."],
    }).message,
  });
  assert.match(sent[4].arguments.message, /<tot-workflow-context>/);
  assert.ok(sent[4].arguments.message.includes(originalPin.commit));
  store.set("preferences", { hapstack: false });
  assert.equal(readFileSync(join(dir, "instructions.txt"), "utf8"), first);
  chat.saveSession({
    ...chat.requireSession(),
    state: "idle",
    activeInputId: null,
    activeRunId: null,
  });
  await chat.refreshInstructions();
  assert.match(readFileSync(join(dir, "instructions.txt"), "utf8"), /Hapstack is OFF/);
  assert.ok(!readFileSync(join(dir, "instructions.txt"), "utf8").includes(originalPin.entryPath));
  store.set("preferences", { hapstack: true });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await chat.instructionRefresh;
  assert.ok(readFileSync(join(dir, "instructions.txt"), "utf8").includes(commit));
  assert.equal(workflow().version, "0.7.1");
  commit = "c".repeat(40);
  version = "0.7.2";
  await manager.check();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await chat.instructionRefresh;
  assert.ok(readFileSync(join(dir, "instructions.txt"), "utf8").includes(commit));
  assert.equal(workflow().version, "0.7.2");
  assert.equal(store.get("work-hapstack:input")?.commit, originalPin.commit);
  const success = manager.view().update.lastSuccessfulAt;
  offline = true;
  await manager.check();
  assert.equal(manager.current().commit, commit);
  assert.equal(manager.view().update.status, "check_failed");
  assert.equal(manager.view().update.lastSuccessfulAt, success);
  assert.equal(manager.view().update.stale, true);
  assert.ok(providerInstructions(store).text.includes(commit));
});

test("fresh worker configuration and changed pins require full initialization", () => {
  const bundle = {
    version: "0.5.3",
    commit: "330bc58a7f674e9456c18f24ab4e517e35c773a5",
    root: "/managed/pin",
    entryPath: "/managed/pin/skills/hap-mode/SKILL.md",
    source: "app-managed" as const,
  };
  const pin = { enabled: true as const, bundle };
  for (const previous of [
    undefined,
    { enabled: false as const },
    { enabled: true as const, bundle: { ...bundle, commit: "other" } },
    { enabled: true as const, bundle: { ...bundle, entryPath: "/another/entry" } },
  ]) {
    const message = workerWorkflowContext("Keep only this task scope.", pin, previous);
    assert.match(message, /^Keep only this task scope\.\n\n<tot-workflow-context>/);
    assert.ok(message.includes(bundle.commit));
    assert.match(message, /User and repository permissions still apply/);
    assert.equal(message.split(bundle.entryPath).length - 1, 1);
    assert.match(message, /Use only this pin/);
    assert.match(message, /continue without Hapstack/);
  }
});

test("retained worker pins remain visible without repeating full setup or adding authority", () => {
  const bundle = {
    version: "0.5.3",
    commit: "a".repeat(40),
    root: "/managed",
    entryPath: "/managed/skills/hap-mode/SKILL.md",
    source: "app-managed" as const,
  };
  const pin = { enabled: true as const, bundle };
  const initial = workerWorkflowContext("Implement only this change.", pin, undefined, true);
  assert.match(initial, /hap-mode\/SKILL.md/);
  assert.match(initial, /Tot is the user’s project lead/);
  assert.match(initial, /Perform only authorized delivery/);
  assert.match(initial, /commit only the checked changes you own on the assigned branch, locally/);
  assert.match(initial, /Explicit no-commit instructions/);
  assert.match(initial, /never authorizes pushing/);
  const follow = workerWorkflowContext("Continue with this correction.", pin, pin, true);
  assert.match(follow, /Hapstack remains ON at pinned commit/);
  assert.match(follow, /Routine commands need no workflow/);
  assert.match(follow, /scoped local commit or the exact reason/);
  assert.ok(!follow.includes("tot-workflow-context"));
  assert.equal(
    workerWorkflowContext(follow, pin, pin, true),
    follow,
    "the compact reminder is idempotent",
  );
  assert.equal(
    workerWorkflowContext("Check status.", { enabled: false }, { enabled: false }),
    "Check status.",
  );
  assert.match(
    workerWorkflowContext("Continue locally.", { enabled: false }, { enabled: false }, true),
    /scoped local commit or the exact reason/,
  );
});

test("native project-bot children in a project get the handoff even without a dispatch prompt", (t) => {
  const variables = {
    TOT_CHAT_GATEWAY_URL: "http://127.0.0.1:1",
    TOT_CHAT_INSTRUCTIONS_FILE: "/fixture/tot/instructions.txt",
  };
  for (const [key, value] of Object.entries(variables)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const worker = { harness: "Codex", threadId: "thread:delegated-task:example" };
  assert.match(
    buildRuntimeInstructions({ ...worker, workspace: "/fixture/project" }),
    /commit only the checked changes you own/,
  );
  assert.doesNotMatch(
    buildRuntimeInstructions({ ...worker, workspace: "/fixture/tot/workspace" }),
    /commit only the checked changes you own/,
  );
});
