import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { TotProjects, assertExternalProjectIdle } from "../src/projects.ts";
import { isNativeRequest } from "../src/chat/web-client.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";
import type { DiscoveryRecord } from "../src/shared/settings.ts";

test("Tot project-list and registration routes reach its own authenticated handlers", () => {
  for (const path of ["/api/projects", "/api/projects/add", "/api/projects/import"])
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
    `#!${process.execPath}\nconsole.log(JSON.stringify({credential:"private-test-code"}));\n`,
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
  const projects: { id: string; title: string; workspaceRoot: string; deletedAt: null }[] = [];
  const mutations: unknown[] = [];
  const rpc = {
    runtime: () => runtime,
    descriptor: async () => ({
      environmentId: "tot-env",
      capabilities: { totProjectWorkers: true },
    }),
    provisionAuthorization: async () => {},
    projectSnapshot: async () => [...projects],
    request: async (
      tag: string,
      command: { projectId: string; title: string; workspaceRoot: string },
    ) => {
      assert.equal(tag, "projects.mutate");
      mutations.push(command);
      const project = {
        id: command.projectId,
        title: command.title,
        workspaceRoot: command.workspaceRoot,
        deletedAt: null,
      };
      projects.push(project);
      return project;
    },
  };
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
      else if (url.pathname === "/register") value = { client_id: "tot-only" };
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
    store,
    roles,
    rpc,
    projects,
    mutations,
    service: new TotProjects(store, roles.worker, rpc as unknown as T3ChatClient),
  };
}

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

test("new project registration is independent of T3, canonicalizes aliases and reports missing folders", async (t) => {
  const f = await fixture(t);
  await f.service.initialize();
  const root = join(f.directory, "new-project");
  await mkdir(root);
  const alias = join(f.directory, "alias");
  await symlink(root, alias);
  const first = await f.service.add({ workspaceRoot: root, title: "New project" });
  const second = await f.service.add({ workspaceRoot: alias });
  assert.equal(first.id, second.id);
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

test("an older backend cannot activate owned execution or fall back to external T3", async (t) => {
  const f = await fixture(t);
  t.mock.method(f.rpc, "descriptor", async () => ({ environmentId: "tot-env", capabilities: {} }));
  await assert.rejects(f.service.initialize(), /owned project-worker support/);
  assert.equal(f.store.get("connection"), null);
  assert.deepEqual(f.roles.launchTargets(), []);
});

test("native project dispatch is pinned to the advertised owned backend and clears for an older artifact", async t => {
  const f = await fixture(t);
  let native = true;
  t.mock.method(f.rpc, "descriptor", async () => ({ environmentId: "tot-env",
    capabilities: { totProjectWorkers: true, totNativeProjectDispatch: native } }));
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
