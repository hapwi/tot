import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, resolve } from "node:path";
import { createRepositoryGroup, repositoryGroupRoot } from "../backend/packages/shared/src/repositoryGroup.ts";
import { safeIcon } from "./project-icons.ts";
import { seedProjectContext } from "./project-context.ts";
import { resolveProjectScripts } from "../backend/packages/shared/src/projectScripts.ts";
import { T3, validateEndpoint } from "./t3.ts";
import type { Store } from "./store.ts";
import type { ConnectionRecord, RuntimeRecord } from "./shared/settings.ts";
import { renewalLeadMs, type T3ChatClient } from "./chat/t3-client.ts";
import { localWorkerConnection } from "./provider/host-source.ts";
import { PREVIOUS_T3_LABEL } from "./shared/environments.ts";
import type {
  ProjectInspection,
  ProjectStorageCleanupResult,
} from "./shared/project-management.ts";

const execute = promisify(execFile);
const hash = (value: string | NonSharedBuffer) => createHash("sha256").update(value).digest("hex");
const scopes = [
  "orchestration:read",
  "orchestration:operate",
  "settings:write",
  "source-control:write",
];

/** Hide app-owned runtime folders in Settings without changing registrations or execution references. */
export function settingsProjects<T extends { workspaceRoot?: string }>(
  projects: T[],
  runtime: Pick<RuntimeRecord, "workspace" | "baseDir"> | null,
): T[] {
  if (!runtime) return projects;
  const internal = new Set([resolve(runtime.workspace), resolve(runtime.baseDir, "scratch")]);
  return projects.filter(
    (project) => !project.workspaceRoot || !internal.has(resolve(project.workspaceRoot)),
  );
}

export function assertExternalProjectIdle(store: Store, projectId: string, environmentId: string) {
  for (const work of store.all("work"))
    if (
      store
        .get(`workers:${work.id}`, [])
        .some(
          (worker) =>
            worker.projectId === projectId &&
            worker.environmentId !== environmentId &&
            ["preparing", "queued", "starting", "running", "waiting"].includes(worker.status),
        )
    )
      throw new Error(
        "Previous T3 work is still active for this project. Finish or stop its existing owner before starting Tot-owned project work.",
      );
}

const ACTIVE_THREAD = ["preparing", "queued", "starting", "running", "waiting"];

export interface ProjectImportSource {
  connected: boolean;
  endpoint: string | null;
  projectCount: number;
  /** `never`: no link and nothing imported. `disconnected`: imported before, no grant now. */
  state: "connected" | "expired" | "pending" | "disconnected" | "never";
  lastImport: {
    at: number | null;
    endpoint: string | null;
    imported: number;
    unavailable: { title: string; reason: string }[];
  } | null;
}

class DeletedProjectId extends Error {}

/** Projects execute in Tot's installed backend. Regular T3 is only a legacy source. */
export class TotProjects {
  private initializing: Promise<void> | null = null;
  readonly store: Store;
  readonly client: T3;
  readonly rpc: T3ChatClient;
  readonly importClient: T3;
  constructor(store: Store, client: T3, rpc: T3ChatClient) {
    this.store = store;
    this.client = client;
    this.rpc = rpc;
    const keys: Record<string, string> = {
      connection: "tot-project-import-connection",
      pendingAuth: "tot-project-import-pending-auth",
    };
    this.importClient = new T3(
      {
        get: ((key: string, fallback?: unknown) =>
          store.get(keys[key] ?? `project-import:${key}`, fallback)) as Store["get"],
        set: ((key: string, value: unknown) =>
          store.set(keys[key] ?? `project-import:${key}`, value)) as Store["set"],
      },
      { clientName: "Tot project import", authorizationScopes: ["orchestration:read"] },
    );
  }

  /** What Settings shows about T3 Code as a folder source. Never includes credentials. */
  importSource(): ProjectImportSource {
    const saved = this.importClient.connection();
    const pending = this.store.get("tot-project-import-pending-auth");
    const source = this.store.get("tot-project-import-source");
    const last = this.store.get("tot-project-import-completed");
    const connected = Boolean(saved && saved.expiresAt > Date.now());
    return {
      connected,
      endpoint: saved?.endpoint ?? null,
      projectCount: source?.projects.length ?? 0,
      state: connected
        ? "connected"
        : saved
          ? "expired"
          : pending
            ? "pending"
            : source || last
              ? "disconnected"
              : "never",
      lastImport: last
        ? {
            at: last.at ?? null,
            endpoint: last.endpoint ?? null,
            imported: last.imported.length,
            unavailable: last.unavailable,
          }
        : null,
    };
  }

  /**
   * Forgets Tot's read-only T3 Code grant. Imported projects stay registered, the cached folder
   * list and the previous worker identity stay for history, and no run reference changes.
   */
  disconnectImport() {
    this.store.transaction(() => {
      this.store.set("tot-project-import-connection", null);
      this.store.set("tot-project-import-pending-auth", null);
    });
    return this.importSource();
  }
  async beginImport(endpoint: string, redirect: string) {
    const url = new URL(endpoint);
    const approved =
      url.protocol === "https:" && url.hostname.endsWith(".ts.net")
        ? url.origin
        : process.env.TOT_T3_PUBLIC_ENDPOINT;
    const source = await this.importClient.descriptor(validateEndpoint(endpoint, approved));
    if (source.environmentId === this.client.connection()?.environmentId)
      throw new Error("Choose your separate T3 Code instance, not this Tot host.");
    return this.importClient.beginAuth(endpoint, redirect, approved);
  }
  async finishImport(query: URLSearchParams) {
    await this.importClient.finishAuth(query);
    return this.importProjects();
  }

  initialize() {
    return (this.initializing ??= this.prepare().finally(() => {
      this.initializing = null;
    }));
  }
  async recover() {
    const connection = this.client.connection();
    if (connection?.owner !== "tot") return;
    const runtime = this.store.get("chat-t3-runtime");
    if (runtime?.phase !== "ready" || runtime.environmentId !== connection.environmentId ||
        runtime.endpoint !== connection.endpoint) return;
    if (connection.expiresAt <= Date.now() + renewalLeadMs) return this.initialize();
    // Chat and project grants have independent lifetimes. Chat-only rotation
    // also updates the worker stream without rediscovering or importing projects.
    if (!this.rpc.authorized(renewalLeadMs)) await this.rpc.provisionAuthorization();
    else this.syncWorkerAuthorization(connection);
  }

  private syncWorkerAuthorization(connection: ConnectionRecord) {
    const auth = this.store.get("chat-t3-auth");
    if (!auth || auth.environmentId !== connection.environmentId || auth.endpoint !== connection.endpoint)
      return;
    const stream = this.store.get("worker-stream-auth");
    if (stream && stream.grantId === auth.grantId && stream.expiresAt === auth.expiresAt &&
        stream.accessToken === auth.accessToken && stream.endpoint === auth.endpoint &&
        stream.environmentId === auth.environmentId) return;
    const { scopes: _, ...credential } = auth;
    this.store.set("worker-stream-auth", credential);
  }

  private async authorize(): Promise<ConnectionRecord> {
    const runtime = this.rpc.runtime();
    const descriptor = await this.rpc.descriptor();
    if (descriptor.capabilities?.totProjectWorkers !== true)
      throw new Error(
        "Install the Tot backend with owned project-worker support before activating project execution. Existing T3 work is preserved.",
      );
    // Pin the advertised native intake to this exact owned environment. Older
    // installed backends retain their compatibility path until they are updated.
    this.store.set(
      "tot-native-project-dispatch",
      descriptor.capabilities?.totNativeProjectDispatch === true
        ? { environmentId: runtime.environmentId }
        : null,
    );
    const saved = this.store.get("tot-project-connection");
    if (
      saved &&
      saved.environmentId === runtime.environmentId &&
      saved.endpoint === runtime.endpoint &&
      saved.expiresAt > Date.now() + renewalLeadMs
    )
      return saved;
    if (hash(await readFile(runtime.executable)) !== runtime.executableSha256)
      throw new Error("Tot's installed project runtime executable changed.");
    // Use the backend's supported authorization flow, scoped to its verified loopback identity.
    // This private adapter never authorizes, changes or reads another application's database.
    const keys = {
      connection: "tot-project-connection",
      pendingAuth: "tot-project-pending-auth",
    } as const;
    const storage = {
      get: ((key: string, fallback?: unknown) =>
        this.store.get(keys[key as keyof typeof keys] ?? key, fallback)) as Store["get"],
      set: ((key: string, value: unknown) =>
        this.store.set(keys[key as keyof typeof keys] ?? key, value)) as Store["set"],
    };
    const local = new T3(storage);
    const { url } = await local.beginAuth(
      runtime.endpoint,
      `${runtime.endpoint}/tot-project-auth/callback`,
    );
    const { stdout } = await execute(
      runtime.executable,
      [
        "auth",
        "pairing",
        "create",
        "--base-dir",
        runtime.baseDir,
        "--ttl",
        "5m",
        "--label",
        "Tot project execution",
        "--json",
        "--log-level",
        "error",
        ...scopes.flatMap((scope) => ["--scope", scope]),
      ],
      { timeout: 15000, maxBuffer: 65536 },
    );
    const grant = JSON.parse(stdout);
    const decision = await local.http<{ redirectTo: string }>(
      runtime.endpoint,
      "/oauth/mcp/decision",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authorization: Object.fromEntries(new URL(url).searchParams),
          decision: { _tag: "pairing-code", access: "full-access", code: grant.credential },
        }),
      },
    );
    const redirect = new URL(decision.redirectTo);
    if (redirect.origin !== runtime.endpoint || redirect.pathname !== "/tot-project-auth/callback")
      throw new Error("Tot project authorization returned a different callback.");
    await local.finishAuth(redirect.searchParams);
    const connection = local.connection();
    if (!connection || connection.environmentId !== runtime.environmentId)
      throw new Error("Tot project authorization did not retain the owned environment.");
    return { ...connection, owner: "tot", label: "Tot projects" };
  }

  private async prepare() {
    const previous = this.client.connection();
    const previousCatalog = this.client.catalog();
    await this.rpc.provisionAuthorization();
    const connection = await this.authorize();
    const runtime = this.rpc.runtime();
    if (runtime.environmentId !== connection.environmentId)
      throw new Error("Tot's project runtime changed.");
    // Preserve exact external execution references and their grants. They are history, never new
    // Tot launches. A repository registration is not a migration of threads, runs or permissions.
    if (previous && previous.environmentId !== connection.environmentId) {
      const slot = `env-${hash(previous.environmentId).slice(0, 16)}` as const;
      const registry = this.store.get("environment-registry") ?? {
        version: 1 as const,
        remotes: [],
      };
      this.store.transaction(() => {
        this.store.set(`connection:${slot}`, previous);
        if (previousCatalog) this.store.set(`discovery:${slot}`, previousCatalog);
        const auth = this.store.get("worker-stream-auth");
        if (auth?.environmentId === previous.environmentId)
          this.store.set(`worker-stream-auth:${slot}`, auth);
        if (!registry.remotes.some((row) => row.slot === slot))
          registry.remotes.push({
            slot,
            endpoint: previous.endpoint,
            label: PREVIOUS_T3_LABEL,
            enabled: false,
            addedAt: Date.now(),
            historical: true,
          });
        this.store.set("environment-registry", registry);
        this.store.set("tot-project-import-source", {
          environmentId: previous.environmentId,
          projects: localWorkerConnection(previous) ? (previousCatalog?.projects ?? []) : [],
        });
      });
    }
    this.store.transaction(() => {
      this.store.set("connection", connection);
      this.store.set("tot-project-connection", connection);
      if (previous?.owner !== "tot")
        this.store.set("environment-registry", {
          ...(this.store.get("environment-registry") ?? { version: 1, remotes: [] }),
          localEnabled: true,
        });
      if (this.store.get("discovery")?.environmentId !== connection.environmentId)
        this.store.set("discovery", null);
      this.syncWorkerAuthorization(connection);
    });
    this.client.roles?.syncRemotes();
    await this.client.discover();
    const source = this.store.get("tot-project-import-source");
    if (source && !this.store.get("tot-project-import-completed")) {
      const result = await this.importProjects(source.projects);
      this.store.set("tot-project-import-completed", result);
    }
  }

  /** Deleted project ids. Their creation command ids replay a tombstoned registration. */
  private tombstones() {
    return new Set(this.store.get("tot-project-tombstones", []));
  }
  private tombstone(projectId: string) {
    const ids = this.tombstones();
    if (!ids.has(projectId))
      this.store.set("tot-project-tombstones", [...ids, projectId].slice(-1000));
  }

  /** The current registration, refusing Tot's private conversation and scratch folders. */
  private async owned(projectId: string) {
    if (this.client.connection()?.owner !== "tot")
      throw new Error("Tot project execution is not ready yet.");
    const snapshot = await this.rpc.shellSnapshot();
    const project = snapshot.projects.find((row) => row.id === projectId && !row.deletedAt);
    if (project && !settingsProjects([project], this.rpc.runtime()).length)
      throw new Error("Tot's private workspace is not a project and cannot be changed here.");
    return { snapshot, project };
  }

  private activeWork(
    projectId: string,
    threads: { projectId: string; status: string; activeRunId: string | null }[],
  ) {
    const environmentId = this.rpc.runtime().environmentId;
    let count = threads.filter(
      (thread) =>
        thread.projectId === projectId &&
        (thread.activeRunId !== null || ACTIVE_THREAD.includes(thread.status)),
    ).length;
    for (const work of this.store.all("work"))
      for (const worker of this.store.get(`workers:${work.id}`, []))
        if (
          worker.projectId === projectId &&
          (!worker.environmentId || worker.environmentId === environmentId) &&
          ACTIVE_THREAD.includes(worker.status)
        )
          count++;
    return count;
  }

  async preferences(id: string, change?: Record<string, unknown>): Promise<{ projectId: string; title: string; icon: string; checkout: string; pull: boolean | null; actions: readonly { id: string; name: string; command: string }[]; revision: string }> {
    const { project } = await this.owned(id);
    if (!project) throw new Error("This project is no longer registered.");
    const { settings } = await this.rpc.config();
    const override = settings.projectSettingsOverrides?.[id] ?? {};
    const actions = resolveProjectScripts({
      defaultProjectScripts: settings.defaultProjectScripts ?? [],
      projectScriptOverrides: settings.projectScriptOverrides ?? {},
      projectSettingsOverrides: settings.projectSettingsOverrides ?? {},
      projectSettingsFolded: settings.projectSettingsFolded,
    }, project);
    const revision = hash(JSON.stringify([project.title, project.faviconPath, override, actions]));
    if (!change) return { projectId: id, title: project.title, icon: project.faviconPath ?? "",
      checkout: override.defaultThreadEnvMode ?? "inherit", pull: override.defaultAutoPull ?? null,
      actions, revision };
    if (change.revision !== revision) throw new Error("Project settings changed. Reopen the project to edit the latest values.");
    if (change.kind === "identity") {
      if (typeof change.title !== "string" || !change.title.trim() || change.title.length > 160 ||
          typeof change.icon !== "string" || change.icon.length > 4096) throw new Error("Enter a project name and an optional image path.");
      const icon = change.icon.trim();
      if (icon && icon !== project.faviconPath && !safeIcon(await realpath(project.workspaceRoot), icon))
        throw new Error("Choose an image file inside this repository.");
      await this.rpc.request("projects.mutate", { type: "project.update", projectId: id,
        commandId: randomUUID(), title: change.title.trim(), faviconPath: icon || null }, { mutation: true });
      await this.client.discover();
    } else {
      const next = { ...override };
      if (change.kind === "checkout") {
        if (change.value === "inherit") delete next.defaultThreadEnvMode;
        else if (change.value === "local" || change.value === "worktree") next.defaultThreadEnvMode = change.value;
        else throw new Error("Choose a supported checkout.");
      } else if (change.kind === "pull") {
        if (change.value === null) delete next.defaultAutoPull;
        else if (typeof change.value === "boolean") next.defaultAutoPull = change.value;
        else throw new Error("Choose an automatic pull setting.");
      } else if (change.kind === "inheritActions") {
        delete next.defaultProjectScripts;
      } else if (change.kind === "addAction") {
        if (typeof change.name !== "string" || !change.name.trim() || change.name.length > 160 ||
            typeof change.command !== "string" || !change.command.trim() || change.command.length > 8192)
          throw new Error("Enter an action name and command.");
        next.defaultProjectScripts = [...actions, { id: randomUUID(), name: change.name.trim(),
          command: change.command.trim(), icon: "play", runOnWorktreeCreate: false }];
      } else if (change.kind === "removeAction" && actions.some(a => a.id === change.id)) {
        next.defaultProjectScripts = actions.filter(a => a.id !== change.id);
      } else throw new Error("Unknown project setting.");
      await this.rpc.request("server.updateSettings", { patch: { projectSettingsOverrides: {
        [id]: Object.keys(next).length ? next : null,
      } } }, { mutation: true });
    }
    return this.preferences(id);
  }

  async inspect(projectId: string): Promise<ProjectInspection> {
    const { snapshot, project } = await this.owned(projectId);
    if (!project) throw new Error("This project is no longer registered in Tot.");
    const all = [...snapshot.threads, ...snapshot.archivedThreads];
    return {
      projectId,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      threads: snapshot.threads.filter((thread) => thread.projectId === projectId).length,
      archivedThreads: snapshot.archivedThreads.filter((thread) => thread.projectId === projectId)
        .length,
      activeWork: this.activeWork(projectId, all),
    };
  }

  /**
   * Deletes one Tot project and every active and archived thread in it. The folder stays on disk.
   * The caller confirms with the exact project name, and running work must stop first.
   */
  async delete(input: { projectId: string; confirmTitle: string }) {
    const { snapshot, project } = await this.owned(input.projectId);
    if (!project) {
      // A retry after a delete that committed converges instead of failing.
      if (this.tombstones().has(input.projectId)) {
        await this.client.discover();
        return { projectId: input.projectId, deletedThreads: 0 };
      }
      throw new Error("This project is no longer registered in Tot.");
    }
    if (input.confirmTitle !== project.title)
      throw new Error(`Type “${project.title}” exactly to delete this project.`);
    const threads = [...snapshot.threads, ...snapshot.archivedThreads];
    if (this.activeWork(input.projectId, threads))
      throw new Error(
        "Work is still running in this project. Stop it before deleting the project. Nothing was deleted.",
      );
    // Recorded first, so a later re-add never reuses this creation id even if Tot stops mid-delete.
    this.tombstone(input.projectId);
    await this.rpc.request(
      "projects.mutate",
      {
        type: "project.delete",
        commandId: `tot-project-delete:${hash(input.projectId)}`,
        projectId: input.projectId,
        force: true,
      },
      { mutation: true },
    );
    await this.client.discover();
    return {
      projectId: input.projectId,
      deletedThreads: threads.filter((thread) => thread.projectId === input.projectId).length,
    };
  }

  /**
   * Removes this project's eligible Tot-managed worktrees under the existing retention and ownership
   * rules. Never falls back to a host-wide sweep: older backends would ignore the project scope.
   */
  async cleanStorage(projectId: string, review?: { preview: boolean; paths: string[] }): Promise<ProjectStorageCleanupResult> {
    const { project } = await this.owned(projectId);
    if (!project) throw new Error("This project is no longer registered in Tot.");
    const descriptor = await this.rpc.descriptor();
    if (descriptor.capabilities?.totProjectStorageCleanup !== true)
      throw new Error("Update the Tot host to clean one project's storage. Nothing was removed.");
    if (review && !descriptor.capabilities.totProjectStorageReview)
      throw new Error("Update the Tot host to review project storage.");
    const report = await this.rpc.request(
      "server.runStorageCleanup",
      { projectId, ...(review ? { review } : {}) },
      { mutation: true, timeoutMs: 300000 },
    );
    const entries = review ? report.entries : report.entries.map(({ path, outcome, reason }) => ({ path, outcome, reason }));
    return {
      projectId,
      removed: entries.filter((entry) => entry.outcome === "removed").length,
      kept: entries.filter((entry) => entry.outcome === "kept").length,
      failed: entries.filter((entry) => entry.outcome === "failed").length,
      bytesFreed: report.bytesFreed ?? 0,
      entries,
    };
  }

  async group(title: string, projectIds: unknown) {
    if (this.client.connection()?.owner !== "tot") throw new Error("Tot project execution is not ready.");
    if (!title.trim() || title.trim().length > 160) throw new Error("Choose a group name of up to 160 characters.");
    if (!Array.isArray(projectIds) || projectIds.length < 2 || projectIds.length > 32)
      throw new Error("Select between 2 and 32 repositories.");
    const runtime = this.rpc.runtime();
    if (!runtime.environmentId) throw new Error("The hosting environment is unavailable.");
    const available = settingsProjects(await this.rpc.projectSnapshot(), runtime);
    const selected = projectIds.map(id => {
      const project = available.find(p => p.id === id && !p.deletedAt);
      if (!project?.workspaceRoot || repositoryGroupRoot(runtime.baseDir, project.workspaceRoot))
        throw new Error("Choose registered repositories on this host.");
      return project;
    });
    const group = await createRepositoryGroup(runtime.baseDir, runtime.environmentId, selected);
    return this.add({ ...group, title });
  }

  async add(input: { workspaceRoot: string; title?: string; projectId?: string }) {
    if (this.client.connection()?.owner !== "tot")
      throw new Error("Tot project execution is not ready yet.");
    const project = await this.register(input, await this.rpc.projectSnapshot());
    await this.client.discover();
    return project;
  }

  async createWorkspace(title: string, requestId: string) {
    if (this.client.connection()?.owner !== "tot")
      throw new Error("Tot project execution is not ready yet.");
    if (!title.trim() || title.trim().length > 160 ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))
      throw new Error("Choose a project name of up to 160 characters.");
    const workspaceRoot = resolve(this.rpc.runtime().baseDir, "project-workspaces", requestId.toLowerCase());
    await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
    return this.add({ workspaceRoot, title });
  }

  private async register(
    input: { workspaceRoot: string; title?: string; projectId?: string },
    projects: Awaited<ReturnType<T3ChatClient["projectSnapshot"]>>,
  ) {
    if (!isAbsolute(input.workspaceRoot))
      throw new Error("Choose an absolute folder on the Tot host.");
    const workspaceRoot = await realpath(input.workspaceRoot);
    if (!(await stat(workspaceRoot)).isDirectory()) throw new Error("Choose a project folder.");
    if (workspaceRoot === (await realpath(this.rpc.runtime().workspace)))
      throw new Error("Tot's private conversation workspace cannot be a project.");
    const existing = projects.find(
      (project) => project.workspaceRoot === workspaceRoot && !project.deletedAt,
    );
    if (existing) return existing;
    const title = (input.title?.trim() || basename(workspaceRoot)).slice(0, 160);
    const tombstones = this.tombstones();
    if (input.projectId && !tombstones.has(input.projectId)) {
      if (projects.some((project) => project.id === input.projectId))
        throw new Error("This project identifier already belongs to another folder.");
      try {
        return await this.create(input.projectId, title, workspaceRoot, projects);
      } catch (error) {
        if (!(error instanceof DeletedProjectId)) throw error;
        this.tombstone(input.projectId);
        tombstones.add(input.projectId);
      }
    }
    // A deleted id stays reserved in the backend, so a re-added folder takes the next derived id.
    // Each id is deterministic, so a retried add converges on the same registration.
    for (let generation = 0; generation < 64; generation++) {
      const projectId = input.projectId?.startsWith("tot-group:")
        ? `${input.projectId}:r${generation + 1}`
        : `tot-project:${hash(generation ? `${workspaceRoot}\0${generation}` : workspaceRoot).slice(0, 32)}`;
      if (tombstones.has(projectId) || projects.some((project) => project.id === projectId))
        continue;
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        return await this.create(projectId, title, workspaceRoot, projects);
      } catch (error) {
        // A deletion Tot did not record still reserves its id. Skip it and use the next one.
        if (!(error instanceof DeletedProjectId)) throw error;
        this.tombstone(projectId);
        tombstones.add(projectId);
      }
    }
    throw new Error("Tot could not find a free project identifier for this folder.");
  }

  private async create(
    projectId: string,
    title: string,
    workspaceRoot: string,
    projects: Awaited<ReturnType<T3ChatClient["projectSnapshot"]>>,
  ) {
    const project = await this.rpc
      .request(
        "projects.mutate",
        {
          type: "project.create",
          commandId: `tot-project-create:${hash(projectId)}`,
          projectId,
          title,
          workspaceRoot,
          createWorkspaceRootIfMissing: false,
        },
        { mutation: true },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          /already exists and cannot be created twice/.test(error.message)
        )
          throw new DeletedProjectId();
        throw error;
      });
    if (project.deletedAt) throw new DeletedProjectId();
    if (project.id !== projectId || project.workspaceRoot !== workspaceRoot)
      throw new Error(
        "Tot returned a different project registration. Reconcile the saved folder before retrying.",
      );
    const environmentId = this.rpc.runtime().environmentId;
    if (environmentId) seedProjectContext(this.store, environmentId, projectId);
    projects.push(project);
    return project;
  }

  async importProjects(projects = this.store.get("tot-project-import-source")?.projects ?? []) {
    if (this.client.connection()?.owner !== "tot")
      throw new Error("Tot project execution is not ready yet.");
    if (this.importClient.connection()) {
      if (!this.importSource().connected)
        throw new Error(
          "Reconnect T3 Code to refresh its project folders. Existing Tot projects are unchanged.",
        );
      const source = this.importClient.connection()!;
      const local: boolean = localWorkerConnection(source);
      if (!local) {
        const host = await this.importClient.descriptor("http://127.0.0.1:3773").catch(() => null);
        if (host?.environmentId !== source.environmentId)
          throw new Error(
            "These T3 Code folders belong to another computer. Import from T3 Code on your Tot host, or add folders on this host instead.",
          );
      }
      const discovered: typeof projects = [];
      const seen = new Set<number>();
      let cursor: number | null = 0;
      do {
        if (seen.has(cursor) || discovered.length >= 10000)
          throw new Error(
            "T3 Code returned an incomplete project list. No new folders were imported.",
          );
        seen.add(cursor);
        const page: { projects: typeof projects; nextCursor?: number | null } =
          await this.importClient.call("t3_project_list", { limit: 100, cursor });
        discovered.push(...page.projects);
        cursor = page.nextCursor ?? null;
      } while (cursor !== null);
      if (this.importClient.connection()?.environmentId !== source.environmentId)
        throw new Error("The project source changed. Retry the import.");
      projects = discovered;
      this.store.set("tot-project-import-source", {
        environmentId: source.environmentId,
        projects,
      });
    }
    const registered = await this.rpc.projectSnapshot();
    const imported: string[] = [],
      unavailable: { title: string; reason: string }[] = [];
    const importedIds = new Set<string>();
    for (const project of projects) {
      if ("deletedAt" in project && project.deletedAt) continue;
      try {
        if (typeof project.workspaceRoot !== "string")
          throw new Error("This project has no local folder on the Tot host.");
        // Registration updates the shared project registry used to deduplicate subsequent imports.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const saved = await this.register(
          { projectId: project.id, title: project.title, workspaceRoot: project.workspaceRoot },
          registered,
        );
        if (!importedIds.has(saved.id)) {
          importedIds.add(saved.id);
          imported.push(saved.id);
        }
      } catch (error) {
        unavailable.push({
          title: project.title,
          reason: error instanceof Error ? error.message : "Folder unavailable.",
        });
      }
    }
    if (imported.length) await this.client.discover();
    return {
      imported,
      unavailable,
      at: Date.now(),
      endpoint: this.importClient.connection()?.endpoint ?? null,
    };
  }
}
