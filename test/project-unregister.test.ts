import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { TotProjects } from "../src/projects.ts";
import { unregisterProject } from "../src/chat/project-unregister.ts";
import { coordinatorTools } from "../src/provider/coordinator.ts";
import type { T3 } from "../src/t3.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "tot-unregister-"));
  const store = new Store(directory);
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const workspace = join(directory, "workspace");
  const root = join(directory, "airplay");
  await mkdir(workspace);
  await mkdir(root);
  type Thread = { id: string; projectId: string; status: string; activeRunId: string | null };
  const projects = [
    { id: "airplay", title: "AirPlay", workspaceRoot: root, deletedAt: null as string | null },
  ];
  const threads: Thread[] = [{ id: "t1", projectId: "airplay", status: "idle", activeRunId: null }];
  const archivedThreads: Thread[] = [
    { id: "t2", projectId: "airplay", status: "completed", activeRunId: null },
  ];
  const mutations: unknown[] = [];
  const rpc = {
    runtime: () => ({ environmentId: "tot-env", workspace, baseDir: directory }),
    shellSnapshot: async () => ({
      projects: projects.filter((row) => !row.deletedAt),
      threads: [...threads],
      archivedThreads: [...archivedThreads],
    }),
    request: async (tag: string, command: { projectId: string }) => {
      assert.equal(tag, "projects.mutate");
      mutations.push(command);
      projects.find((row) => row.id === command.projectId)!.deletedAt = "now";
      threads.length = archivedThreads.length = 0;
    },
  };
  const client = { connection: () => ({ owner: "tot" }), discover: async () => {} };
  const service = new TotProjects(
    store,
    client as unknown as T3,
    rpc as unknown as T3ChatClient,
  );
  let authorized = 0;
  const context = (request: string, control = false) => ({
    projects: service,
    store,
    request,
    control,
    authorize: async () => {
      authorized++;
    },
  });
  const args = {
    projectId: "airplay",
    environmentId: "tot-env",
    confirmTitle: "AirPlay",
    evidence: "remove the AirPlay project",
  };
  return { store, root, threads, mutations, context, args, authorized: () => authorized };
}

const request = "Please remove the AirPlay project and its files.";

test("chat exposes project removal as a Tot tool", () => {
  const tool = coordinatorTools.find((row) => row.name === "tot_project_unregister");
  assert.deepEqual(tool?.inputSchema?.required, [
    "projectId",
    "environmentId",
    "confirmTitle",
    "evidence",
  ]);
});

test("removes a Tot project registration through Settings' delete, leaving files untouched", async (t) => {
  const f = await fixture(t);
  const result = await unregisterProject(f.args, f.context(request));
  assert.equal(f.authorized(), 1);
  assert.equal(f.mutations.length, 1);
  assert.deepEqual(
    { ...result, summary: undefined },
    {
      status: "unregistered",
      projectId: "airplay",
      title: "AirPlay",
      workspaceRoot: f.root,
      deletedThreads: 2,
      folder: "present",
      filesChanged: false,
      summary: undefined,
    },
  );
  assert.match(result.summary, /still on disk and was not changed/);
  // A retry converges without a second mutation.
  const again = await unregisterProject(f.args, f.context(request));
  assert.equal(again.status, "already-unregistered");
  assert.equal(f.mutations.length, 1);
});

test("removes a registration whose folder is already gone", async (t) => {
  const f = await fixture(t);
  await rm(f.root, { recursive: true });
  const result = await unregisterProject(f.args, f.context(request));
  assert.equal(result.status, "unregistered");
  assert.equal(result.folder, "missing");
  assert.match(result.summary, /already gone; no files were changed/);
});

test("refuses without current user authority, exact target, local host or idle work", async (t) => {
  const f = await fixture(t);
  const refuse = (args: Record<string, unknown>, ctx = f.context(request), pattern: RegExp) =>
    assert.rejects(unregisterProject({ ...f.args, ...args }, ctx), pattern);
  await refuse({}, f.context(request, true), /background turn/);
  await refuse({ evidence: "delete everything" }, undefined, /verbatim quote/);
  await refuse({ evidence: "" }, undefined, /verbatim quote/);
  await refuse({ environmentId: "laptop" }, undefined, /another computer/);
  await refuse({ confirmTitle: "airplay" }, undefined, /named “AirPlay”/);
  f.threads[0]!.status = "running";
  await refuse({}, undefined, /still running/);
  f.threads[0]!.status = "idle";
  // Previous T3 work on another environment also blocks removal.
  f.store.put("work", {
    id: "w1",
    project_id: "airplay",
    coordinator_id: "tot",
    request: "Work",
    prompt: "",
    status: "running",
    created_at: "2026-11-19",
    updated_at: "2026-11-19",
  });
  f.store.set("workers:w1", [
    { projectId: "airplay", environmentId: "old-t3", status: "running" },
  ] as never);
  await refuse({}, undefined, /still running/);
  assert.equal(f.mutations.length, 0);
  assert.equal(f.authorized(), 0);
});
