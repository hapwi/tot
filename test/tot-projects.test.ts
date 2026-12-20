import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { T3 } from "../src/t3.ts";
import { TotProjects, assertExternalProjectIdle } from "../src/projects.ts";
import { editProjectContext, projectContext } from "../src/project-context.ts";
import { isNativeRequest } from "../src/chat/web-client.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import type { DiscoveryRecord } from "../src/shared/settings.ts";

test("Tot project-list and registration routes reach its own authenticated handlers", () => {
  for (const path of [
    "/api/projects",
    "/api/projects/opened",
    "/api/projects/pin",
    "/api/projects/add",
    "/api/projects/create-workspace",
    "/api/projects/context",
    "/api/projects/import",
    "/api/projects/import/connect",
    "/api/projects/import/disconnect",
    "/api/projects/inspect", "/api/projects/preferences", "/api/projects/storage-review",
    "/api/projects/delete",
    "/api/projects/clean-storage",
  ])
    assert.equal(isNativeRequest(path), false, path);
  for (const path of ["/ws", "/api/projects/mutate", "/api/projects/snapshot", "/api/auth/session"])
    assert.equal(isNativeRequest(path), true, path);
});

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "tot-projects-"));
  const store = new Store(directory);
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const workspace = join(directory, "workspace");
  await mkdir(workspace);
  const executable = join(directory, "pairing");
  await writeFile(
    executable,
    `#!${process.execPath}\nconsole.log(JSON.stringify({id:"grant",credential:"private-test-code",scopes:process.argv.filter((_,i,a)=>a[i-1]==="--scope")}));\n`,
    { mode: 0o700 },
  );
  const { readFile } = await import("node:fs/promises");
  const runtime = {
    environmentId: "tot-env",
    endpoint: "http://127.0.0.1:4319",
    workspace,
    executable,
    executableSha256: createHash("sha256")
      .update(await readFile(executable))
      .digest("hex"),
    baseDir: directory,
  };
  store.set("chat-t3-runtime", { ...runtime, phase: "ready" } as never);
  const projects: { id: string; title: string; workspaceRoot: string; deletedAt: null }[] = [];
  // Mirrors the backend: deleted rows keep their id, and a command id replays its first receipt.
  const deleted: { id: string; title: string; workspaceRoot: string; deletedAt: string }[] = [];
  const receipts = new Map<string, unknown>();
  type Thread = { id: string; projectId: string; status: string; activeRunId: string | null };
  const threads: Thread[] = [];
  const archivedThreads: Thread[] = [];
  const capabilities: Record<string, boolean> = { totProjectWorkers: true };
  const cleanups: unknown[] = [];
  const mutations: unknown[] = [];
  const rpc = {
    runtime: () => runtime,
    descriptor: async () => ({ environmentId: "tot-env", capabilities: { ...capabilities } }),
    provisionAuthorization: async () => {},
    projectSnapshot: async () => [...projects],
    shellSnapshot: async () => ({
      projects: [...projects],
      threads: [...threads],
      archivedThreads: [...archivedThreads],
    }),
    request: async (
      tag: string,
      command: {
        type?: string;
        commandId: string;
        projectId: string;
        title: string;
        workspaceRoot: string;
        force?: boolean;
      },
    ) => {
      if (tag === "server.runStorageCleanup") {
        cleanups.push(command);
        return {
          entries: [{ path: "/worktrees/done", outcome: "removed", reason: "Merged" }],
          bytesFreed: 42,
        };
      }
      assert.equal(tag, "projects.mutate");
      mutations.push(command);
      // A replayed command returns the project's current row, including a deleted one.
      if (receipts.has(command.commandId))
        return (
          [...projects, ...deleted].find((row) => row.id === command.projectId) ??
          receipts.get(command.commandId)
        );
      if (command.type === "project.delete") {
        const index = projects.findIndex((row) => row.id === command.projectId);
        if (index < 0) throw new Error("Project not found.");
        if (!command.force) throw new Error("Project is not empty.");
        const [row] = projects.splice(index, 1);
        const gone = { ...row!, deletedAt: new Date().toISOString() };
        deleted.push(gone);
        for (const list of [threads, archivedThreads])
          list.splice(0, list.length, ...list.filter((t) => t.projectId !== command.projectId));
        receipts.set(command.commandId, gone);
        return gone;
      }
      if ([...projects, ...deleted].some((row) => row.id === command.projectId))
        throw new Error(
          `Project command invariant failed (project.create): Project '${command.projectId}' already exists and cannot be created twice.`,
        );
      const project = {
        id: command.projectId,
        title: command.title,
        workspaceRoot: command.workspaceRoot,
        deletedAt: null,
      };
      projects.push(project);
      receipts.set(command.commandId, project);
      return project;
    },
  };
  const exchange = { calls: 0, fail: false };
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(String(input));
      assert.equal(
        url.origin,
        runtime.endpoint,
        "Authorization must stay in Tot's verified runtime",
      );
      let value: unknown;
      if (url.pathname === "/.well-known/t3/environment")
        value = { environmentId: "tot-env", orchestrationProtocolVersion: 2 };
      else if (url.pathname === "/.well-known/oauth-authorization-server")
        value = {
          issuer: runtime.endpoint,
          registration_endpoint: `${runtime.endpoint}/register`,
          authorization_endpoint: `${runtime.endpoint}/authorize`,
          token_endpoint: `${runtime.endpoint}/token`,
        };
      else if (url.pathname === "/api/auth/websocket-ticket") {
        assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer chat-" + exchange.calls);
        throw new Error("Reached ticket request with renewed access");
      } else if (url.pathname === "/oauth/token") {
        exchange.calls++;
        if (exchange.fail) return new Response(null, { status: 503 });
        value = {
          token_type: "Bearer", access_token: "chat-" + exchange.calls, expires_in: 3600,
          scope: (options?.body as URLSearchParams).get("scope"),
        };
      } else if (url.pathname === "/register") value = { client_id: "tot-only" };
      else if (url.pathname === "/oauth/mcp/decision") {
        const body = JSON.parse(String(options?.body));
        assert.equal(body.decision.code, "private-test-code");
        assert.equal(body.decision.access, "full-access");
        const redirect = new URL(body.authorization.redirect_uri);
        redirect.searchParams.set("code", "approved");
        redirect.searchParams.set("state", body.authorization.state);
        redirect.searchParams.set("iss", runtime.endpoint);
        value = { redirectTo: redirect.href };
      } else if (url.pathname === "/token")
        value = {
          access_token: "private-tot-token",
          expires_in: 3600,
          scope: "orchestration:read orchestration:operate",
        };
      else throw new Error(`Unexpected request ${url.pathname}`);
      return Response.json(value);
    },
  );
  const roles = new Connections(store, { ownedProjects: true });
  t.mock.method(roles.worker, "discover", async () => {
    const catalog = {
      environmentId: "tot-env",
      providers: [],
      projects: [...projects],
      checkedAt: new Date().toISOString(),
    } as unknown as DiscoveryRecord;
    store.set("discovery", catalog);
    return catalog;
  });
  return {
    directory,
    exchange,
    store,
    roles,
    rpc,
    projects,
    deleted,
    threads,
    archivedThreads,
    capabilities,
    cleanups,
    mutations,
    service: new TotProjects(store, roles.worker, rpc as unknown as T3ChatClient),
  };
}

test("owned host renews chat independently, shares retries and keeps worker access in sync", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const project = f.store.get("connection")!;
  const rpc = new T3ChatClient(f.store);
  const service = new TotProjects(f.store, f.roles.worker, rpc);
  await service.recover();
  const initial = f.store.get("chat-t3-auth")!;
  assert.equal(initial.accessToken, "chat-1");
  f.store.set("worker-stream-auth", { ...initial, accessToken: "stale", expiresAt: 0 });
  await service.recover();
  assert.equal(f.store.get("worker-stream-auth")?.accessToken, initial.accessToken);
  assert.equal(f.exchange.calls, 1);

  f.store.set("chat-t3-auth", { ...initial, expiresAt: Date.now() + 120_000 });
  f.exchange.fail = true;
  await assert.rejects(service.recover(), /exact chat scopes/);
  assert.equal(rpc.authorized(), true);
  assert.equal(f.store.get("worker-stream-auth")?.accessToken, initial.accessToken);
  f.exchange.fail = false;
  await Promise.all([service.recover(), new T3ChatClient(f.store).provisionAuthorization()]);
  assert.equal(f.exchange.calls, 3);
  assert.equal(f.store.get("chat-t3-auth")?.accessToken, "chat-3");
  assert.equal(f.store.get("worker-stream-auth")?.accessToken, "chat-3");
  assert.deepEqual(f.store.get("connection"), project);

  f.store.set("chat-t3-auth", { ...initial, expiresAt: Date.now() - 1 });
  await assert.rejects(rpc.connect(), /Reached ticket request with renewed access/);
  assert.equal(f.store.get("worker-stream-auth")?.accessToken, "chat-4");
});

test("owned project access rotates early without replacing external grants", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const project = { ...f.store.get("connection")!, expiresAt: Date.now() + 120_000 };
  f.store.set("connection", project);
  f.store.set("tot-project-connection", project);
  await f.service.recover();
  assert.notEqual(f.store.get("connection")?.credentialId, project.credentialId);
  const external = { ...project, owner: undefined, expiresAt: 0 };
  f.store.set("connection", external);
  await f.service.recover();
  assert.equal(f.store.get("connection")?.credentialId, project.credentialId);
});

test("imports current T3 registrations through a separate read-only source without replacing Tot's connection", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const original = f.store.get("connection");
  const roots = [join(f.directory, "source-a"), join(f.directory, "source-b")];
  for (const root of roots) await mkdir(root);
  f.store.set("tot-project-import-connection", {
    endpoint: "http://127.0.0.1:3773",
    environmentId: "source",
    version: "1",
    token: "source-only",
    expiresAt: Date.now() + 60000,
    scope: "orchestration:read",
    credentialId: "source",
  });
  const reads: unknown[] = [];
  t.mock.method(f.service.importClient, "call", async (name: string, input: unknown) => {
    assert.equal(name, "t3_project_list");
    reads.push(input);
    const index = (input as { cursor?: number }).cursor === 0 ? 0 : 1;
    return {
      projects: [
        { id: `source-${index}`, title: `Imported ${index}`, workspaceRoot: roots[index] },
      ],
      nextCursor: index === 0 ? 1 : null,
    };
  });
  const result = await f.service.importProjects();
  assert.equal(result.imported.length, 2);
  assert.equal(result.unavailable.length, 0);
  assert.deepEqual(reads, [
    { limit: 100, cursor: 0 },
    { limit: 100, cursor: 1 },
  ]);
  assert.deepEqual(f.store.get("connection"), original);
  assert.equal(f.service.importClient.authorizationScopes?.join(" "), "orchestration:read");
  await f.service.importProjects();
  assert.equal(f.mutations.length, 2, "repeated import reuses the same folder registrations");
});

test("project import authorization requests read-only access and keeps its OAuth state separate", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const original = f.store.get("connection");
  let registration: Record<string, unknown> | undefined;
  let scope = "orchestration:read orchestration:operate";
  t.mock.method(
    f.service.importClient,
    "http",
    async (...[_endpoint, path, options]: Parameters<typeof f.service.importClient.http>) => {
      if (path === "/.well-known/t3/environment")
        return { environmentId: "source", orchestrationProtocolVersion: 2, serverVersion: "1" };
      if (path === "/.well-known/oauth-authorization-server")
        return {
          issuer: "http://127.0.0.1:3773",
          registration_endpoint: "http://127.0.0.1:3773/register",
          authorization_endpoint: "http://127.0.0.1:3773/authorize",
          token_endpoint: "http://127.0.0.1:3773/token",
        };
      if (path === "/token") return { access_token: "source-only", expires_in: 600, scope };
      registration = JSON.parse(String(options?.body));
      return { client_id: "project-import-client" };
    },
  );
  const result = await f.service.beginImport(
    "http://127.0.0.1:3773/mcp",
    "http://127.0.0.1:4617/auth/projects/callback",
  );
  assert.equal(new URL(result.url).searchParams.get("scope"), "orchestration:read");
  assert.equal(registration?.client_name, "Tot project import");
  assert.ok(f.store.get("tot-project-import-pending-auth"));
  assert.deepEqual(f.store.get("connection"), original);
  assert.equal(f.store.get("pendingAuth"), null);
  const callback = () =>
    new URLSearchParams({
      state: f.store.get("tot-project-import-pending-auth")!.state,
      code: "approved",
      iss: "http://127.0.0.1:3773",
    });
  await assert.rejects(f.service.importClient.finishAuth(callback()), /Choose read-only access/);
  assert.equal(f.store.get("tot-project-import-connection"), null);
  scope = "orchestration:read";
  await f.service.beginImport(
    "http://127.0.0.1:3773/mcp",
    "http://127.0.0.1:4617/auth/projects/callback",
  );
  await f.service.importClient.finishAuth(callback());
  assert.equal(f.service.importClient.connection()?.scope, "orchestration:read");
  assert.deepEqual(f.store.get("connection"), original);
});

test("imports twenty existing repositories into Tot without moving code or external worker identities", async (t) => {
  const f = await fixture(t);
  const old = {
    endpoint: "http://127.0.0.1:3773",
    environmentId: "regular-t3",
    token: "external-secret",
    expiresAt: Date.now() + 3600000,
    credentialId: "external",
  };
  const oldProjects = [];
  for (let n = 0; n < 20; n++) {
    const root = join(f.directory, `repository-${n}`);
    await mkdir(root);
    await writeFile(join(root, "keep.txt"), "preserved");
    oldProjects.push({ id: `project-${n}`, title: `Project ${n}`, workspaceRoot: root });
  }
  f.store.set("connection", old);
  f.store.set("discovery", {
    projects: oldProjects,
    environmentId: old.environmentId,
    providers: [],
  } as unknown as DiscoveryRecord);
  const accepted = [
    {
      threadId: "external-thread",
      runId: "external-run",
      environmentId: old.environmentId,
      status: "running",
    },
  ];
  f.store.set("workers:original", accepted);
  await f.service.initialize();
  assert.equal(f.store.get("connection")?.owner, "tot");
  assert.equal(f.projects.length, 20);
  assert.equal(f.mutations.length, 20);
  assert.deepEqual(f.store.get("workers:original"), accepted);
  f.store.set("workers:original", [{ ...accepted[0], projectId: "project-0" }]);
  f.store.put("work", {
    id: "original",
    project_id: "project-0",
    coordinator_id: "tot",
    request: "Retained work",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  assert.throws(
    () => assertExternalProjectIdle(f.store, "project-0", "tot-env"),
    /Previous T3 work is still active/,
  );
  assert.doesNotThrow(() => assertExternalProjectIdle(f.store, "project-1", "tot-env"));
  assert.deepEqual(
    f.store.get("tot-project-import-completed")?.imported,
    oldProjects.map((p) => p.id),
  );
  const legacy = [...f.roles.remotes.values()][0];
  assert.deepEqual(legacy.connection(), old);
  assert.deepEqual(
    f.roles.launchTargets().map((target) => target.environmentId),
    ["tot-env"],
  );
  assert.throws(() => f.roles.forNewWork("regular-t3"), /belongs to Tot/);
  await f.service.initialize();
  assert.equal(f.mutations.length, 20, "Restarts do not import twice");
});

test("an unreachable project backend names its owner without changing external T3 errors", async (t) => {
  const { store } = await fixture(t);
  const endpoint = "http://127.0.0.1:4319";
  let unauthorized = false;
  const client = new T3(store, {
    fetchImpl: async () => {
      if (unauthorized) return new Response(null, { status: 401 });
      throw new Error("offline");
    },
  });
  const connection = {
    endpoint, environmentId: "env", token: "test", expiresAt: Date.now() + 60_000,
    credentialId: "test",
  };
  store.set("connection", { ...connection, owner: "tot" });
  await assert.rejects(client.descriptor(endpoint), {
    message: "Tot’s project backend did not answer. Check Tot on the host and try again.",
  });
  await assert.rejects(client.descriptor("http://127.0.0.1:3773"), /Check that T3 Code is running/);
  await assert.rejects(client.request("tools/list", {}, 1000), {
    message: "The connection to Tot’s project backend was interrupted. Saved work will be reconciled before retrying.",
  });
  unauthorized = true;
  await assert.rejects(client.request("tools/list", {}, 1000), {
    message: "Tot’s project backend did not authorize this request. Check Tot on the host.",
  });
  store.set("connection", connection);
  unauthorized = false;
  await assert.rejects(client.request("tools/list", {}, 1000), {
    message: "T3 connection was interrupted. Saved work will be reconciled before retrying.",
  });
});

test("previous T3 work is history, not a configurable worker, and disconnecting T3 Code keeps projects and run references", async (t) => {
  const f = await fixture(t);
  const old = {
    endpoint: "http://127.0.0.1:3773",
    environmentId: "regular-t3",
    token: "external-secret",
    expiresAt: Date.now() + 3600000,
    credentialId: "external",
  };
  const root = join(f.directory, "repository");
  await mkdir(root);
  f.store.set("connection", old);
  f.store.set("discovery", {
    projects: [{ id: "project-0", title: "Project 0", workspaceRoot: root }],
    environmentId: old.environmentId,
    providers: [],
  } as unknown as DiscoveryRecord);
  const run = { threadId: "external-thread", runId: "external-run", environmentId: "regular-t3" };
  f.store.set("workers:original", [run]);
  f.store.put("work", {
    id: "original",
    project_id: "project-0",
    coordinator_id: "tot",
    request: "Retained work",
    prompt: "",
    status: "done",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  f.store.set("work-worker-environment:original", "regular-t3");
  assert.equal(f.service.importSource().state, "never");
  await f.service.initialize();

  const view = f.roles.environmentsView();
  assert.equal(view.projectExecution, "tot");
  const previous = view.environments.find((env) => env.kind === "remote")!;
  assert.equal(previous.historical, true);
  assert.equal(previous.enabled, false);
  assert.equal(previous.workCount, 1, "earlier runs still resolve to the previous environment");
  assert.throws(() => f.roles.setEnvironmentEnabled(previous.key, true), /kept so earlier runs/);
  assert.throws(
    () =>
      f.roles.addEnvironment({ endpoint: "https://mac.example.ts.net", label: "Previous T3 work" }),
    /another name/,
  );

  const imported = f.service.importSource();
  assert.equal(imported.state, "disconnected");
  assert.equal(imported.lastImport?.imported, 1);
  assert.equal(typeof imported.lastImport?.at, "number");

  f.store.set("tot-project-import-connection", {
    ...old,
    environmentId: "source",
    scope: "orchestration:read",
  });
  assert.equal(f.service.importSource().state, "connected");
  const projects = structuredClone(f.projects);
  const source = f.store.get("tot-project-import-source");
  const after = f.service.disconnectImport();
  assert.equal(after.state, "disconnected");
  assert.equal(after.connected, false);
  assert.equal(f.store.get("tot-project-import-connection"), null);
  assert.deepEqual(f.projects, projects, "imported projects stay registered");
  assert.deepEqual(f.store.get("tot-project-import-source"), source);
  assert.deepEqual(f.store.get("workers:original"), [run]);
  assert.deepEqual([...f.roles.remotes.values()][0].connection(), old);
});

test("project import refuses another computer and an expired source before registering folders", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const source = {
    endpoint: "https://other.example.ts.net",
    environmentId: "remote-source",
    version: "1",
    token: "source-only",
    expiresAt: Date.now() + 60000,
    scope: "orchestration:read",
    credentialId: "source",
  };
  f.store.set("tot-project-import-connection", source);
  t.mock.method(f.service.importClient, "descriptor", async () => ({
    environmentId: "different-local-source",
  }));
  t.mock.method(f.service.importClient, "call", async () => {
    assert.fail("must verify the computer before reading project folders");
  });
  await assert.rejects(f.service.importProjects(), /another computer/);
  f.store.set("tot-project-import-connection", { ...source, expiresAt: Date.now() - 1 });
  await assert.rejects(f.service.importProjects(), /Reconnect T3 Code/);
  assert.equal(f.mutations.length, 0);
});

test("new project registration is independent of T3, canonicalizes aliases and reports missing folders", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const root = join(f.directory, "new-project");
  await mkdir(root);
  const alias = join(f.directory, "alias");
  await symlink(root, alias);
  const first = await f.service.add({ workspaceRoot: root, title: "New project" });
  const initial = projectContext(f.store, "tot-env", first.id);
  assert.match(initial.instructions, /project lead.*delegates independent tasks to workers/);
  editProjectContext(f.store, "tot-env", first.id, { revision: initial.revision, kind: "instructions", text: "Use the release checklist." });
  const second = await f.service.add({ workspaceRoot: alias });
  assert.equal(first.id, second.id);
  assert.equal(projectContext(f.store, "tot-env", second.id).instructions, "Use the release checklist.");
  assert.equal(f.mutations.length, 1);
  await assert.rejects(f.service.add({ workspaceRoot: "relative" }), /absolute/);
  await assert.rejects(
    f.service.add({ workspaceRoot: f.rpc.runtime().workspace }),
    /private conversation/,
  );
  const result = await f.service.importProjects([
    { id: "missing", title: "Missing", workspaceRoot: join(f.directory, "absent") },
  ] as DiscoveryRecord["projects"]);
  assert.equal(result.unavailable.length, 1);
  assert.equal(f.projects.length, 1);
});

test("blank workspaces are independent of repositories and a retried create retains the same project", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const requestId = "11ca6123-ad9c-43b8-bc53-fa442ed6b80e";
  const first = await f.service.createWorkspace("Release research", requestId);
  const initial = projectContext(f.store, "tot-env", first.id);
  assert.match(initial.instructions, /project lead.*delegates independent tasks to workers/);
  editProjectContext(f.store, "tot-env", first.id, { revision: initial.revision, kind: "instructions", text: "" });
  const second = await f.service.createWorkspace("Release research", requestId);
  assert.equal(first.id, second.id);
  assert.equal(projectContext(f.store, "tot-env", second.id).instructions, "");
  assert.equal(first.title, "Release research");
  assert.equal(first.workspaceRoot, join(f.directory, "project-workspaces", requestId));
  assert.equal(f.mutations.length, 1);
  await assert.rejects(f.service.createWorkspace("invalid", "../escape"), /Choose a project name/);
});

test("an older backend cannot activate owned execution or fall back to external T3", async (t) => {
  const f = await fixture(t);
  t.mock.method(f.rpc, "descriptor", async () => ({ environmentId: "tot-env", capabilities: {} }));
  await assert.rejects(f.service.initialize(), /owned project-worker support/);
  assert.equal(f.store.get("connection"), null);
  assert.deepEqual(f.roles.launchTargets(), []);
});

test("native project dispatch is pinned to the advertised owned backend and clears for an older artifact", async (t) => {
  const f = await fixture(t);
  let native = true;
  t.mock.method(f.rpc, "descriptor", async () => ({
    environmentId: "tot-env",
    capabilities: { totProjectWorkers: true, totNativeProjectDispatch: native },
  }));
  await f.service.initialize();
  assert.deepEqual(f.store.get("tot-native-project-dispatch"), { environmentId: "tot-env" });
  native = false;
  await f.service.initialize();
  assert.equal(f.store.get("tot-native-project-dispatch"), null);
});

test("owned project discovery excludes Tot's private coordination workspace", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  t.mock.method(f.roles.worker, "rpc", async () => ({
    structuredContent: {
      nextCursor: null,
      projects: [
        {
          id: "tot-chat-project:tot-env",
          title: "Tot Chat",
          workspaceRoot: f.rpc.runtime().workspace,
        },
        { id: "real-project", title: "Real project", workspaceRoot: "/project" },
      ],
    },
  }));
  const page = await f.roles.worker.call("t3_project_list", {});
  assert.deepEqual(
    page.projects.map((project) => project.id),
    ["real-project"],
  );
});

test("project settings hide only the runtime workspace and scratch folder, preserving registrations", async () => {
  const { settingsProjects } = await import("../src/projects.ts");
  const rows = [
    { id: "chat", title: "Tot Chat", workspaceRoot: "/tot/chat/workspace/" },
    { id: "scratch", title: "No project", workspaceRoot: "/tot/chat/backend-data/scratch" },
    { id: "real", title: "Tot Chat", workspaceRoot: "/projects/real" },
  ];
  assert.deepEqual(
    settingsProjects(rows, {
      workspace: "/tot/chat/workspace",
      baseDir: "/tot/chat/backend-data",
    }).map((p) => p.id),
    ["real"],
  );
  assert.equal(rows.length, 3);
  assert.equal(settingsProjects(rows, null), rows);
});

test("deleting a project needs its exact name, waits for running work and removes all its threads", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const root = join(f.directory, "doomed");
  await mkdir(root);
  const other = join(f.directory, "kept");
  await mkdir(other);
  const project = await f.service.add({ workspaceRoot: root, title: "Doomed" });
  const keep = await f.service.add({ workspaceRoot: other, title: "Kept" });
  f.threads.push(
    { id: "a", projectId: project.id, status: "running", activeRunId: "run" },
    { id: "b", projectId: keep.id, status: "idle", activeRunId: null },
  );
  f.archivedThreads.push({
    id: "c",
    projectId: project.id,
    status: "completed",
    activeRunId: null,
  });
  assert.deepEqual(
    { ...(await f.service.inspect(project.id)), workspaceRoot: "" },
    {
      projectId: project.id,
      title: "Doomed",
      workspaceRoot: "",
      threads: 1,
      archivedThreads: 1,
      activeWork: 1,
    },
  );
  await assert.rejects(
    f.service.delete({ projectId: project.id, confirmTitle: "doomed" }),
    /exactly/,
  );
  await assert.rejects(
    f.service.delete({ projectId: project.id, confirmTitle: "Doomed" }),
    /still running/,
  );
  f.threads[0]!.status = "idle";
  f.threads[0]!.activeRunId = null;
  f.store.put("work", {
    id: "w1",
    project_id: project.id,
    coordinator_id: "tot",
    request: "Work",
    prompt: "",
    status: "running",
    created_at: "2026-11-18",
    updated_at: "2026-11-18",
  });
  f.store.set("workers:w1", [
    { projectId: project.id, environmentId: "tot-env", status: "waiting" },
  ] as never);
  await assert.rejects(
    f.service.delete({ projectId: project.id, confirmTitle: "Doomed" }),
    /still running/,
  );
  f.store.set("workers:w1", [
    { projectId: project.id, environmentId: "tot-env", status: "completed" },
  ] as never);
  const before = f.mutations.length;
  assert.deepEqual(await f.service.delete({ projectId: project.id, confirmTitle: "Doomed" }), {
    projectId: project.id,
    deletedThreads: 2,
  });
  assert.deepEqual(f.mutations.slice(before), [
    {
      type: "project.delete",
      commandId: `tot-project-delete:${createHash("sha256").update(project.id).digest("hex")}`,
      projectId: project.id,
      force: true,
    },
  ]);
  assert.deepEqual(
    [...f.threads, ...f.archivedThreads].map((thread) => thread.id),
    ["b"],
  );
  assert.deepEqual(
    f.projects.map((row) => row.id),
    [keep.id],
  );
  const { stat } = await import("node:fs/promises");
  assert.ok((await stat(root)).isDirectory(), "the folder stays on disk");
  // A retry after the delete committed converges without another mutation.
  await f.service.delete({ projectId: project.id, confirmTitle: "Doomed" });
  assert.equal(f.mutations.length, before + 1);
});

test("a deleted folder can be added again under a fresh id, also when the tombstone was lost", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const root = join(f.directory, "again");
  await mkdir(root);
  const first = await f.service.add({ workspaceRoot: root, title: "Again" });
  await f.service.delete({ projectId: first.id, confirmTitle: "Again" });
  const second = await f.service.add({ workspaceRoot: root, title: "Again" });
  assert.notEqual(second.id, first.id);
  assert.deepEqual(
    f.projects.map((row) => row.id),
    [second.id],
  );
  // The same derived id after a retry: registration converges instead of creating twice.
  assert.equal((await f.service.add({ workspaceRoot: root })).id, second.id);
  await f.service.delete({ projectId: second.id, confirmTitle: "Again" });
  f.store.set("tot-project-tombstones", []);
  const third = await f.service.add({ workspaceRoot: root, title: "Again" });
  assert.ok(![first.id, second.id].includes(third.id));
  assert.deepEqual(
    f.projects.map((row) => row.id),
    [third.id],
  );
  // An import naming a deleted id falls back to a fresh registration for its folder.
  await f.service.delete({ projectId: third.id, confirmTitle: "Again" });
  const imported = await f.service.importProjects([
    { id: first.id, title: "Again", workspaceRoot: root },
  ] as DiscoveryRecord["projects"]);
  assert.equal(imported.unavailable.length, 0);
  assert.ok(![first.id, second.id, third.id].includes(imported.imported[0]!));
});

test("project storage cleanup is scoped to one project and never sweeps on an older backend", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const root = join(f.directory, "storage");
  await mkdir(root);
  const project = await f.service.add({ workspaceRoot: root, title: "Storage" });
  await assert.rejects(f.service.cleanStorage(project.id), /Update the Tot host/);
  assert.equal(f.cleanups.length, 0, "an unscoped sweep is never sent");
  f.capabilities.totProjectStorageCleanup = true;
  assert.deepEqual(await f.service.cleanStorage(project.id), {
    projectId: project.id,
    removed: 1,
    kept: 0,
    failed: 0,
    bytesFreed: 42,
    entries: [{ path: "/worktrees/done", outcome: "removed", reason: "Merged" }],
  });
  assert.deepEqual(f.cleanups, [{ projectId: project.id }]);
  await assert.rejects(f.service.cleanStorage("unknown"), /no longer registered/);
});

test("Tot's private workspace cannot be deleted or cleaned", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  f.projects.push({
    id: "tot-chat-project:tot-env",
    title: "Tot Chat",
    workspaceRoot: f.rpc.runtime().workspace,
    deletedAt: null,
  });
  f.capabilities.totProjectStorageCleanup = true;
  await assert.rejects(
    f.service.delete({ projectId: "tot-chat-project:tot-env", confirmTitle: "Tot Chat" }),
    /private workspace/,
  );
  await assert.rejects(f.service.cleanStorage("tot-chat-project:tot-env"), /private workspace/);
  assert.equal(f.mutations.length, 0);
  assert.equal(f.cleanups.length, 0);
});
