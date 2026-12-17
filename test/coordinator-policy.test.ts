import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import type { CoordinatorRow, WorkRow } from "../src/shared/records.ts";
import type { Provider, ModelOption } from "../native-viewers/src/lib/api.ts";
import { Store } from "../src/store.ts";
import { Engine, WORKSPACE_ID } from "../src/engine.ts";

const role = readFileSync(new URL("../src/coordinator.md", import.meta.url), "utf8");
const reminder = role.split("\n## Operating details\n")[0];
const project = { id: "project-a", title: "Project A", workspaceRoot: "/projects/a" };
const discovery = { projects: [project], providers: [], runtimeMode: "approval-required" };
const coordinator: CoordinatorRow = {
  project_id: project.id,
  title: "Tot",
  thread_id: "coordinator-thread",
  launch_state: "ready",
  id: "coordinator",
  selection: '{"providerId":"directgrok","modelId":"grok-model"}',
};
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-policy-"));
  const store = new Store(directory),
    calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  store.set("discovery", discovery);
  const t3 = new T3(store);
  store.set("connection", { environmentId: "fixture", credentialId: "fixture" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    calls.push({ name, args });
    return { runId: "update-run", messageId: "update-message", status: "running" };
  });
  const engine = new Engine(store, t3, () => {}, { memoryOrigin: "http://127.0.0.1:4317" });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, calls, engine };
}
function assertBoundaries(prompt: string) {
  assert.match(prompt, /status questions directly from fresh evidence; do not start an agent/);
  assert.match(
    prompt,
    /steer the existing owner with `steer` or `auto`, never interrupt or restart/,
  );
  assert.match(prompt, /Protect busy owners of independent work and user-stopped runs/);
  assert.match(prompt, /Only explicit Stop, Pause or Restart/);
  assert.match(prompt, /Use extra agents only when the user explicitly requests them/);
  assert.match(prompt, /require an explicit request for a new, separate or top-level conversation/);
  assert.match(
    prompt,
    /Naming a provider authorizes delegation to that provider, not a new ordinary thread/,
  );
  assert.match(
    prompt,
    /exact provider instance, model and options through `orchestrator_capabilities`/,
  );
  assert.match(prompt, /matching model name on another provider is not a substitute/);
  assert.match(prompt, /Direct project edits here require the user's explicit request/);
  assert.match(prompt, /report that exact gap instead of inventing permission/);
  assert.match(prompt, /worker's terminal turn or handoff is not delivery/);
  assert.match(prompt, /Workers must not commit, push, create or merge PRs, update\/restart apps/);
  assert.match(
    prompt,
    /Tot directly owns task tracking, local SCM, commits, PRs\/merges, app updates\/releases/,
  );
  assert.match(
    prompt,
    /report the bootstrap delivery constraint; never send delivery back to a worker/,
  );
  assert.match(prompt, /smallest necessary checks/);
  assert.match(prompt, /Shipments require a server-verified release receipt/);
  assert.match(
    prompt,
    /standing request for fresh threads for new independent project implementation/,
  );
  assert.match(prompt, /Settled or delivered assignments are historical read-only context/);
  assert.match(prompt, /do not bypass it with raw T3 sends, launches or unsettles/);
}
function assertReceipts(prompt: string) {
  for (const endpoint of ["/api/work/reference", "/api/releases/receipt", "/api/work/route"])
    assert.equal([...prompt.matchAll(new RegExp(`${endpoint}(?![\\w/])`, "g"))].length, 1);
  for (const field of [
    "workId",
    "coordinatorRunId",
    "itemId",
    "threadId",
    "runId",
    "projectId",
    "repository",
    "commit",
    "version",
    "summary",
    "changes:string[]",
    "checks:string[]",
  ])
    assert.ok(prompt.includes(field), field);
  assert.match(prompt, /Origin: http:\/\/127\.0\.0\.1:4317, x-tot-request: 1/);
  assert.match(prompt, /stage: 'release'/);
  assert.match(
    prompt,
    /Registration must succeed before promising monitoring; report failures and retain ownership/,
  );
  assert.match(prompt, /Never submit an active run as its own terminal receipt/);
}
function assertRuntimeContract(prompt: string) {
  assert.match(prompt, /http:\/\/127\.0\.0\.1:4317\/api\/runtime\/instructions/);
  assert.match(prompt, /exact work\/environment\/thread\/run identities/);
  assert.match(prompt, /stop and permission gates/);
  assert.match(prompt, /verified terminal receipts/);
  assert.match(prompt, /Register accepted work before promising monitoring/);
}
test("bootstrap and continuation carry the same routing boundaries, without full-role repetition", (t) => {
  const f = fixture(t);
  const first = f.engine.preparePrompt(
    "first",
    { id: WORKSPACE_ID, title: "Workspace" },
    "What is running?",
    discovery,
    coordinator,
  );
  assertBoundaries(first.prompt);
  assertReceipts(first.prompt);
  f.store.set("coordinator-context:coordinator", first.snapshot);
  const request =
    "Use direct Grok, not another provider with a Grok model. Do not use Claude or any additional agents.";
  const next = f.engine.preparePrompt(
    "next",
    { id: WORKSPACE_ID, title: "Workspace" },
    request,
    discovery,
    coordinator,
  );
  assertBoundaries(next.prompt);
  assertRuntimeContract(next.prompt);
  assert.ok(next.prompt.includes(request));
  assert.match(next.prompt, /Current assignment ID: next\n/);
  assert.ok(next.prompt.includes(reminder));
  assert.ok(next.prompt.startsWith("<tot-live-context>"));
  assert.ok(Buffer.byteLength(role) < 9000);
  assert.doesNotMatch(next.prompt, /### Close the loop within authority/);
  assert.doesNotMatch(
    next.prompt,
    /## Operating details|Response preferences:|"recentConversation":/,
  );
  assert.match(next.prompt, /History: .*\/api\/memory .*read-only/);
  assert.match(next.prompt, /Workflow pin for engineering only: Hapstack 0\.6\.0/);
  assert.match(next.prompt, /exact commit 78efe0542358a668405902d6a8023ef43f520f4b/);
  assert.equal(f.calls.length, 0, "prompt composition performs no agent/tool dispatch");
});
test("preference refresh preserves custom exclusions and never reinjects the full history", (t) => {
  const f = fixture(t);
  const first = f.engine.preparePrompt("first", project, "Inspect.", discovery, coordinator);
  f.store.set("coordinator-context:coordinator", first.snapshot);
  f.store.set("preferences", {
    hapstack: false,
    customInstructions: "Use Codex only. No Claude or additional agents.",
  });
  const refresh = f.engine.preparePrompt("refresh", project, "Continue.", discovery, coordinator);
  assert.notEqual(refresh.snapshot.policy, first.snapshot.policy);
  assert.match(refresh.prompt, /## Operating details/);
  assert.doesNotMatch(refresh.prompt, /"recentConversation":/);
  f.store.set("coordinator-context:coordinator", refresh.snapshot);
  const next = f.engine.preparePrompt("next", project, "Continue.", discovery, coordinator);
  assert.match(next.prompt, /Use Codex only\. No Claude or additional agents\./);
  assert.match(next.prompt, /Hapstack is disabled\./);
  assert.doesNotMatch(next.prompt, /## Operating details/);
});
test("history and project memory remain scoped and requests retain separate assessment identities", (t) => {
  const f = fixture(t);
  for (const [id, projectId, text] of [
    ["own", project.id, "Project A fact"],
    ["other", "project-b", "Other private history"],
  ]) {
    f.store.put("messages", {
      id,
      project_id: projectId,
      role: "user",
      text,
      created_at: "2026-10-18T00:00:00Z",
    });
    f.store.put("knowledge", { project_id: projectId, text, updated_at: "2026-10-18T00:00:00Z" });
  }
  const prompt = f.engine.preparePrompt(
    "request-a",
    project,
    "Check A.",
    discovery,
    coordinator,
  ).prompt;
  assert.match(prompt, /Project A fact/);
  assert.doesNotMatch(prompt, /Other private history/);
  assert.match(prompt, /Current assignment ID: request-a/);
  assert.match(prompt, /each request's original work ID and finish criteria distinct/);
  assert.match(prompt, /<tot-outcome work-id="EXACT_ID"/);
});
test("lifecycle wake-up retains the same capsule and linked receipt contract, then deduplicates", async (t) => {
  const f = fixture(t);
  const work: WorkRow = {
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    id: "work-a",
    project_id: project.id,
    coordinator_id: "coordinator",
    request: "Deliver A.",
    prompt: "",
    thread_id: "coordinator-thread",
    run_id: "request-run",
    status: "waiting_for_workers",
    created_at: "2026-10-18T00:00:00Z",
    updated_at: "2026-10-18T00:00:00Z",
  };
  f.store.put("work", work);
  const workers = [{ threadId: "owner", runId: "owner-run", status: "waiting" }];
  await f.engine.publishWorkerUpdate(work, workers);
  const sent = f.calls[0];
  assert.equal(sent.name, "t3_thread_send");
  assert.equal(sent.args.mode, "queue");
  assert.ok(typeof sent.args.message === "string");
  assertBoundaries(sent.args.message);
  assertRuntimeContract(sent.args.message);
  assert.match(sent.args.message, /waiting status alone does not mean approval/);
  assert.match(sent.args.message, /Do not launch or restart work/);
  assert.equal(await f.engine.publishWorkerUpdate(work, workers), null);
  assert.equal(f.calls.length, 1);
  assert.equal(f.engine.policy().hash, createHash("sha256").update(role).digest("hex"));
  assert.equal(f.engine.policy().reminderHash, createHash("sha256").update(reminder).digest("hex"));
});

test("setup facts distinguish provider instances, disabled entries and validated selected options without secrets", (t) => {
  const f = fixture(t);
  const option: ModelOption = {
    label: "Reasoning effort",
    id: "reasoningEffort",
    type: "select",
    options: [
      { id: "high", label: "High" },
      { id: "low", label: "Low" },
    ],
  };
  const providers: (Provider & { token?: string })[] = [
    {
      providerInstanceId: "grok",
      displayName: "Grok",
      driverKind: "grok",
      canRunChildTask: true,
      constraints: [],
      models: [{ id: "same-model", options: [option] }],
      token: "catalog-secret",
    },
    {
      providerInstanceId: "cursor",
      displayName: "Cursor",
      driverKind: "cursor",
      canRunChildTask: true,
      models: [{ id: "same-model", options: [] }],
    },
    {
      providerInstanceId: "pi",
      driverKind: "pi",
      displayName: "Pi",
      canRunChildTask: false,
      constraints: ["Provider instance is disabled.", "Provider executable is not installed."],
      models: [{ id: "default" }],
    },
  ];
  f.store.set("preferences", {
    customInstructions: "Respect my provider restrictions.",
    credentials: "preference-secret",
    progressUpdates: false,
  });
  const selected = {
    ...coordinator,
    selection: JSON.stringify({
      providerId: "grok",
      modelId: "same-model",
      options: { reasoningEffort: "high", token: "selection-secret" },
      runtimeMode: "full-access",
      apiKey: "coordinator-secret",
    }),
  };
  const catalogWithCredential = {
    ...discovery,
    providers,
    environmentId: "env",
    checkedAt: "2026-10-18T00:00:00Z",
    credentialId: "discovery-secret",
  };
  const setup = f.engine.setupContext(catalogWithCredential, selected);
  assert.equal(setup.selected.providerInstanceId, "grok");
  assert.equal(setup.providers[1].providerInstanceId, "cursor");
  assert.deepEqual(setup.selected.options, { reasoningEffort: "high" });
  assert.equal(
    setup.selected.optionsVerified,
    false,
    "unknown options stay unverified and are not echoed",
  );
  assert.equal(setup.selected.runtimeMode, "full-access");
  assert.equal(setup.providers[2].canRunChildTask, false);
  assert.equal(setup.providers[2].modelCount, 1);
  assert.match(setup.providers[2].constraints.join(" "), /disabled.*not installed/);
  assert.match(setup.readiness, /not authenticated readiness/);
  assert.equal(setup.preferences.progressUpdates, false);
  assert.doesNotMatch(
    JSON.stringify(setup),
    /catalog-secret|preference-secret|selection-secret|coordinator-secret|discovery-secret|apiKey|credentialId/,
  );
  assert.equal(f.calls.length, 0);
});
test("catalog and selected-runtime changes refresh setup without replaying the full role or unchanged catalog", (t) => {
  const f = fixture(t);
  const catalog = {
    ...discovery,
    checkedAt: "2026-10-18T00:00:00Z",
    providers: [
      {
        providerInstanceId: "grok",
        driverKind: "grok",
        displayName: "Grok",
        canRunChildTask: true,
        models: [{ id: "grok-model", options: [] }],
      },
    ],
  };
  const selected = {
    ...coordinator,
    selection: '{"providerId":"grok","modelId":"grok-model","runtimeMode":"full-access"}',
  };
  const first = f.engine.preparePrompt("first", project, "Inspect.", catalog, selected);
  assert.match(first.prompt, /persistent local head developer and project lead/);
  assert.match(first.prompt, /T3 Code is the execution runtime/);
  assert.match(first.prompt, /same Tot service when private access is configured/);
  assert.equal(first.prompt.split('"providerCount":').length - 1, 1);
  f.store.set("coordinator-context:coordinator", first.snapshot);
  const refreshedTime = { ...catalog, checkedAt: "2026-10-18T00:01:00Z" };
  const unchanged = f.engine.preparePrompt("next", project, "Status?", refreshedTime, selected);
  assert.equal(
    unchanged.snapshot.setup,
    first.snapshot.setup,
    "refresh timestamp alone is not a catalog change",
  );
  assert.match(unchanged.prompt, /T3 setup unchanged/);
  assert.doesNotMatch(unchanged.prompt, /"providerCount":|## Operating details/);
  const changed = f.engine.preparePrompt(
    "third",
    project,
    "Continue.",
    {
      ...refreshedTime,
      providers: [
        ...catalog.providers,
        {
          providerInstanceId: "new-provider",
          driverKind: "fixture",
          models: [],
          displayName: "New",
          canRunChildTask: false,
        },
      ],
    },
    selected,
  );
  assert.notEqual(changed.snapshot.setup, first.snapshot.setup);
  assert.equal(changed.snapshot.policy, first.snapshot.policy);
  assert.match(changed.prompt, /T3 setup context changed/);
  assert.match(changed.prompt, /new-provider/);
  assert.doesNotMatch(changed.prompt, /## Operating details|"recentConversation":/);
  const mode = f.engine.preparePrompt("fourth", project, "Continue.", catalog, {
    ...selected,
    selection: '{"providerId":"grok","modelId":"grok-model","runtimeMode":"approval-required"}',
  });
  assert.match(mode.prompt, /T3 setup context changed/);
  assert.match(mode.prompt, /"runtimeMode":"approval-required"/);
});
test("large catalog setup is bounded and preserves selected model identity beyond its sample", (t) => {
  const f = fixture(t);
  const providers = Array.from({ length: 30 }, (_, i) => ({
    providerInstanceId: "provider-" + i,
    driverKind: "fixture",
    canRunChildTask: true,
    models: Array.from({ length: 60 }, (_, j) => ({ id: "model-" + j })),
  }));
  const setup = f.engine.setupContext(
    { ...discovery, providers },
    { ...coordinator, selection: '{"providerId":"provider-0","modelId":"model-59"}' },
  );
  assert.equal(setup.providerCount, 30);
  assert.equal(setup.providers.length, 16);
  assert.equal(setup.providers[0].modelCount, 60);
  assert.equal(setup.providers[0].models.length, 6);
  assert.ok(setup.providers[0].models.includes("model-59"));
  assert.ok(JSON.stringify(setup).length < 8000);
  const selectedOutside = f.engine.setupContext(
    { ...discovery, providers },
    { ...coordinator, selection: '{"providerId":"provider-29","modelId":"model-59"}' },
  );
  assert.equal(selectedOutside.providers[0].providerInstanceId, "provider-29");
  assert.ok(selectedOutside.providers[0].models.includes("model-59"));
  const changed = f.engine.setupContext({
    ...discovery,
    providers: providers.map((p, i) =>
      i === 29 ? { ...p, models: [{ id: "changed-hidden-model" }] } : p,
    ),
  });
  assert.notEqual(
    setup.catalogHash,
    changed.catalogHash,
    "omitted provider/model changes still invalidate the summary",
  );
});
