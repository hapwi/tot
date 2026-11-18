import { randomBytes } from "node:crypto";
import { projectIconVersion } from "./project-icons.ts";
import type { Coordinators } from "./chat/coordinators.ts";
import {
  environmentLabel,
  isHistoricalEnvironment,
  isLoopbackEndpoint,
  validateRemoteEndpoint,
  type EnvironmentRegistry,
  type EnvironmentsView,
  type EnvironmentView,
  type RemoteEnvironmentEntry,
} from "./shared/environments.ts";
import type { WorkRow } from "./shared/records.ts";
import type { DiscoveryRecord, WorkSource, SourceLink } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { T3 } from "./t3.ts";
export const isTotSource = (source: WorkSource | null): source is WorkSource =>
  ["tot-provider", "tot-t3"].includes(source?.backend ?? "");

export const workerEnvironment = (store: Pick<Store, "get">, workId: string) => {
  const assigned = store.get(`work-worker-environment:${workId}`);
  // A stored JSON null is a present row, so Store.get would ignore its fallback.
  return assigned ?? store.get(`work-environment:${workId}`);
};
/** Leave the key absent until a real worker environment is known. JSON null must not be stored. */
export function recordWorkerEnvironment(
  store: Pick<Store, "set" | "delete">,
  workId: string,
  environmentId: string | null | undefined,
) {
  const key = `work-worker-environment:${workId}`;
  if (environmentId == null) store.delete(key);
  else store.set(key, environmentId);
}
export const sourceClient = (store: Store, t3: T3, work: WorkRow) =>
  t3.roles ? t3.roles.forWork(work) : t3;
export function retainedSource(store: Store, target: WorkRow, source: WorkRow) {
  const binding = store.get(`work-source:${source.id}`);
  const handoff = store.get(`runtime-handoff:${target.coordinator_id}:${source.coordinator_id}`);
  if (isTotSource(binding)) {
    const original = store.get(`work-source:${target.id}`);
    const fromMatches = isTotSource(original)
      ? handoff?.from.backend === original.backend && handoff.from.sessionId === original.sessionId
      : handoff?.from.environmentId === store.get(`work-environment:${target.id}`) &&
        handoff.from.threadId === target.thread_id;
    return (
      handoff?.phase === "active" &&
      handoff.acknowledgedAt &&
      handoff.workIds.includes(target.id) &&
      fromMatches &&
      handoff.to.sessionId === binding.sessionId &&
      handoff.epoch === binding.epoch
    );
  }
  return (
    handoff?.phase === "active" &&
    handoff.acknowledgedAt &&
    handoff.workIds.includes(target.id) &&
    handoff.from.environmentId === store.get(`work-environment:${target.id}`) &&
    handoff.from.threadId === target.thread_id &&
    handoff.to.environmentId === store.get(`work-environment:${source.id}`) &&
    handoff.to.threadId === source.thread_id
  );
}

export function assertWorker(
  store: Store,
  t3: T3,
  workId: string,
  reference: Pick<SourceLink, "environmentId"> | null = null,
) {
  const environmentId = t3.connection()?.environmentId;
  if (
    !environmentId ||
    workerEnvironment(store, workId) !== environmentId ||
    (reference && reference.environmentId !== environmentId)
  )
    throw new Error("This worker belongs to another or unverified T3 environment.");
  return environmentId;
}

const TERMINAL_WORK = ["completed", "failed", "cancelled", "interrupted", "rolled_back", "blocked"];
const MAX_REMOTE_ENVIRONMENTS = 8;

/** One place work can start: an authorized, enabled T3 with a discovered project catalog. */
export interface LaunchTarget {
  key: string;
  kind: "local" | "remote";
  label: string;
  environmentId: string;
  client: T3;
  catalog: DiscoveryRecord;
  projects: DiscoveryRecord["projects"];
}

/** Environment ids of every connected project-worker T3, read straight from the store. */
export function workerEnvironmentIds(store: Pick<Store, "get">) {
  return [
    store.get("connection")?.environmentId,
    ...(store.get("environment-registry")?.remotes ?? []).map(
      (entry) => store.get(`connection:${entry.slot}` as `connection:env-${string}`)?.environmentId,
    ),
  ].filter((id): id is string => Boolean(id));
}
/** Whether any connected worker environment lists the project (disabled ones included). */
export function projectAuthorized(
  store: Pick<Store, "get">,
  projectId: string,
  environmentId?: string,
) {
  return [
    { discovery: store.get("discovery"), environmentId: store.get("connection")?.environmentId },
    ...(store.get("environment-registry")?.remotes ?? []).map((entry) => ({
      discovery: store.get(`discovery:${entry.slot}` as `discovery:env-${string}`),
      environmentId: store.get(`connection:${entry.slot}` as `connection:env-${string}`)
        ?.environmentId,
    })),
  ].some(
    (entry) =>
      (!environmentId || entry.environmentId === environmentId) &&
      entry.discovery?.projects?.some((project) => project.id === projectId),
  );
}

/**
 * The client that owns a saved assignment's environment, primary or additional. Unlike assertWorker
 * this lets work on a remote computer (or on an environment now turned off) keep being read,
 * stopped and reconciled through the connection it started in.
 */
export function workerClient(
  store: Store,
  t3: T3,
  workId: string,
  reference: Pick<SourceLink, "environmentId"> | null = null,
) {
  const environmentId = workerEnvironment(store, workId);
  const client = environmentId
    ? t3.connection()?.environmentId === environmentId
      ? t3
      : [...(t3.roles?.remotes.values() ?? [])].find(
          (remote) => remote.connection()?.environmentId === environmentId,
        )
    : null;
  if (!client || !environmentId || (reference && reference.environmentId !== environmentId))
    throw new Error("This worker belongs to another or unverified T3 environment.");
  return { client, environmentId };
}

export class Connections {
  provider?: Coordinators;
  store;
  worker;
  managed;
  /** Additional worker environments for this one Tot conversation, by registry slot. */
  remotes = new Map<string, T3>();
  readonly ownedProjects: boolean;

  constructor(store: Store, { ownedProjects = false } = {}) {
    this.store = store;
    this.ownedProjects = ownedProjects;
    this.worker = new T3(store);
    this.managed = new T3(store, { role: "managed" });
    this.worker.roles = this;
    this.managed.roles = this;
    this.syncRemotes();
    this.migrate();
  }
  registry(): EnvironmentRegistry {
    return this.store.get("environment-registry") ?? { version: 1, remotes: [] };
  }
  private saveRegistry(next: EnvironmentRegistry) {
    this.store.set("environment-registry", next);
    this.syncRemotes();
  }
  /** Keeps one client per registry entry. Disabled entries keep their client for existing work. */
  syncRemotes() {
    const entries = new Map(this.registry().remotes.map((entry) => [entry.slot, entry]));
    for (const slot of this.remotes.keys()) if (!entries.has(slot)) this.remotes.delete(slot);
    for (const entry of entries.values()) {
      if (this.remotes.get(entry.slot)?.authorizedEndpoint === entry.endpoint) continue;
      const client = new T3(this.store, {
        role: entry.slot,
        authorizedEndpoint: entry.endpoint,
      });
      client.roles = this;
      this.remotes.set(entry.slot, client);
    }
  }
  clients() {
    return [this.worker, this.managed, ...this.remotes.values()];
  }
  /** A remote worker may not be this host's own T3, Tot's runtime, or another registered worker. */
  assertDistinctEnvironment(client: T3, environmentId: string) {
    const own = [
      this.store.get("chat-t3-runtime")?.environmentId,
      this.store.get("managed-runtime")?.environmentId,
    ];
    if (client.authorizedEndpoint && own.includes(environmentId))
      throw new Error("That is Tot's own runtime, not a project worker. Choose another computer.");
    if (
      client.authorizedEndpoint &&
      this.clients().some(
        (other) => other !== client && other.connection()?.environmentId === environmentId,
      )
    )
      throw new Error("That T3 environment is already connected to Tot.");
  }
  localEnabled() {
    return this.registry().localEnabled !== false;
  }
  /** The T3 on this Tot host. Absent when the primary worker connection is a remote address. */
  localClient() {
    const c = this.worker.connection();
    // The host's own T3 is reached over loopback, or over its approved private HTTPS address.
    const own =
      isLoopbackEndpoint(c?.endpoint) || c?.endpoint === process.env.TOT_T3_PUBLIC_ENDPOINT;
    return c && own ? this.worker : null;
  }
  setLocalEnabled(enabled: boolean) {
    if (typeof enabled !== "boolean") throw new Error("Choose on or off.");
    if (!this.localClient()) throw new Error("No T3 on this host is connected.");
    this.saveRegistry({ ...this.registry(), localEnabled: enabled });
  }
  addEnvironment(input: { endpoint: string; label?: unknown }) {
    const endpoint = validateRemoteEndpoint(input.endpoint);
    const registry = this.registry();
    if (registry.remotes.length >= MAX_REMOTE_ENVIRONMENTS)
      throw new Error("Remove an unused worker environment before adding another.");
    if (
      registry.remotes.some((entry) => entry.endpoint === endpoint) ||
      this.worker.connection()?.endpoint === endpoint
    )
      throw new Error("That address is already connected to Tot.");
    const label = environmentLabel(input.label);
    if (isHistoricalEnvironment({ label }))
      throw new Error("Choose another name for this computer.");
    const entry: RemoteEnvironmentEntry = {
      slot: `env-${randomBytes(8).toString("hex")}`,
      label,
      endpoint,
      enabled: true,
      addedAt: Date.now(),
    };
    this.saveRegistry({
      ...registry,
      version: 1,
      remotes: [...registry.remotes, entry],
    });
    return entry;
  }
  private entry(slot: string) {
    const entry = this.registry().remotes.find((item) => item.slot === slot);
    if (!entry) throw new Error("That worker environment is no longer registered.");
    return entry;
  }
  setEnvironmentEnabled(slot: string, enabled: boolean) {
    if (typeof enabled !== "boolean") throw new Error("Choose on or off.");
    if (enabled && isHistoricalEnvironment(this.entry(slot)))
      throw new Error(
        "Previous T3 work is kept so earlier runs stay readable. It can't take new project work.",
      );
    const registry = this.registry();
    this.saveRegistry({
      ...registry,
      remotes: registry.remotes.map((item) => (item.slot === slot ? { ...item, enabled } : item)),
    });
  }
  /** Saved assignments (any status) bound to an environment, and those still in flight. */
  workIn(environmentId: string | null | undefined) {
    const rows = environmentId
      ? this.store
          .all("work")
          .filter((row) => workerEnvironment(this.store, row.id) === environmentId)
      : [];
    return {
      total: rows.length,
      active: rows.filter((row) => !TERMINAL_WORK.includes(row.status)).length,
    };
  }
  removeEnvironment(slot: string) {
    this.entry(slot);
    const client = this.remotes.get(slot);
    const environmentId = client?.connection()?.environmentId;
    const work = this.workIn(environmentId);
    if (work.total)
      throw new Error(
        `${work.total} saved assignment${work.total === 1 ? " still references" : "s still reference"} this computer. Turn it off for new work instead; its work stays visible.`,
      );
    this.store.transaction(() => {
      if (client)
        for (const key of [client.connectionKey, client.discoveryKey, client.pendingAuthKey])
          this.store.set(key, null);
      const registry = this.registry();
      this.saveRegistry({
        ...registry,
        remotes: registry.remotes.filter((item) => item.slot !== slot),
      });
    });
  }
  beginEnvironmentAuth(slot: string, redirectUri: string) {
    const entry = this.entry(slot);
    const client = this.remotes.get(slot);
    if (!client) throw new Error("That worker environment is no longer registered.");
    return client.beginAuth(entry.endpoint, redirectUri);
  }
  /** Completes an OAuth return for whichever registered environment started it. */
  async finishEnvironmentAuth(query: URLSearchParams) {
    const state = query.get("state");
    const match = [...this.remotes.entries()].find(
      ([, client]) => state && this.store.get(client.pendingAuthKey)?.state === state,
    );
    if (!match) throw new Error("This connection request expired. Start again in Tot.");
    await match[1].finishAuth(query);
    await match[1].discover();
    return match[0];
  }
  /** Refreshes each connected environment's project catalog; one unreachable computer does not hide the rest. */
  async discoverEnvironments() {
    if (this.worker.connection()?.owner === "tot") return [];
    // Each remote has its own client and saved slot, so discovery runs on all of them at once.
    const results = await Promise.all(
      [...this.remotes]
        .filter(([, client]) => client.connection())
        .map(async ([slot, client]) => {
          try {
            await client.discover();
            return null;
          } catch (error) {
            return {
              slot,
              message: error instanceof Error ? error.message : "Discovery failed.",
            };
          }
        }),
    );
    return results.filter((failure) => failure !== null);
  }
  migrate() {
    const environmentId = this.worker.connection()?.environmentId;
    if (!environmentId) return;
    this.store.transaction(() => {
      for (const work of this.store.all("work")) {
        const saved = this.store.get(`work-environment:${work.id}`);
        if (saved === environmentId && !this.store.get(`work-worker-environment:${work.id}`))
          this.store.set(`work-worker-environment:${work.id}`, environmentId);
      }
      for (const coordinator of this.store.all("coordinators")) {
        if (this.store.get(`coordinator-environment:${coordinator.id}`)) continue;
        const environments = new Set(
          this.store
            .all("work", "coordinator_id=?", coordinator.id)
            .map((work) => this.store.get(`work-environment:${work.id}`))
            .filter(Boolean),
        );
        if (environments.size === 1)
          this.store.set(`coordinator-environment:${coordinator.id}`, [...environments][0]);
      }
    });
  }
  current() {
    if (this.ownedProjects) return this.worker;
    const role = this.store.get("runtime-coordinator-role", "worker");
    if (!["worker", "managed"].includes(role))
      throw new Error("The saved coordinator role is invalid.");
    return this[role];
  }
  forEnvironment(environmentId: unknown) {
    if (!environmentId)
      throw new Error("The saved execution reference has no verified environment.");
    const clients = this.clients().filter(
      (client) => client.connection()?.environmentId === environmentId,
    );
    if (clients.length !== 1)
      throw new Error("The saved execution environment has no unique authorized connection.");
    return clients[0];
  }
  forWork(work: WorkRow | null | undefined) {
    if (!work) throw new Error("This assignment is unavailable.");
    if (isTotSource(this.store.get(`work-source:${work.id}`)))
      throw new Error(
        "A Tot-owned conversation source cannot route through the project-worker T3 client.",
      );
    const environmentId = this.store.get(`work-environment:${work.id}`);
    const coordinatorEnvironment = this.store.get(`coordinator-environment:${work.coordinator_id}`);
    if (!environmentId || environmentId !== coordinatorEnvironment)
      throw new Error("The saved coordinator source environment could not be verified.");
    return this.forEnvironment(environmentId);
  }
  forCoordinator(threadId: string) {
    const matches = this.store
      .all("coordinators")
      .filter((coordinator) => coordinator.thread_id === threadId);
    const environments = new Set(
      matches.map((coordinator) => this.store.get(`coordinator-environment:${coordinator.id}`)),
    );
    if (!matches.length || environments.size !== 1)
      throw new Error("Choose an unambiguous saved coordinator reference.");
    return this.forEnvironment([...environments][0]);
  }
  /**
   * Where new work may start. Turning an environment off removes it here only: its saved work,
   * live runs and stored catalog stay reachable through forEnvironment/forWork.
   */
  launchTargets(): LaunchTarget[] {
    if (this.ownedProjects && this.worker.connection()?.owner !== "tot") return [];
    const targets: LaunchTarget[] = [];
    const add = (client: T3, key: string, kind: "local" | "remote", label: string) => {
      const connection = client.connection();
      const catalog = client.catalog();
      if (!connection || !catalog || catalog.environmentId !== connection.environmentId) return;
      targets.push({
        key,
        kind,
        label,
        environmentId: connection.environmentId,
        client,
        catalog,
        projects: catalog.projects ?? [],
      });
    };
    const local = this.localClient();
    if (!local || this.localEnabled())
      add(
        this.worker,
        "primary",
        local ? "local" : "remote",
        this.worker.connection()?.label ?? "T3 Code",
      );
    for (const entry of this.registry().remotes) {
      if (this.worker.connection()?.owner === "tot") continue;
      const client = this.remotes.get(entry.slot);
      if (!entry.enabled || !client || (client.connection()?.expiresAt ?? 0) <= Date.now())
        continue;
      add(client, entry.slot, "remote", entry.label);
    }
    return targets;
  }
  /** Throws the plain reason when an environment may not start new work. */
  forNewWork(environmentId: unknown) {
    const client = this.forEnvironment(environmentId);
    if (this.ownedProjects && this.worker.connection()?.owner !== "tot")
      throw new Error(
        "Tot project execution is not ready. Update its owned backend; regular T3 will not receive new work.",
      );
    if (this.worker.connection()?.owner === "tot" && client !== this.worker)
      throw new Error(
        "New project work belongs to Tot. External T3 references are retained for existing work only.",
      );
    if (client === this.worker && this.localClient() && !this.localEnabled())
      throw new Error(
        "Local work is turned off. Use an enabled remote computer, or turn local work back on in Settings → Host & devices → Where work runs.",
      );
    const entry = this.registry().remotes.find((item) => this.remotes.get(item.slot) === client);
    if (entry && !entry.enabled)
      throw new Error(
        `${entry.label} is turned off for new work. Turn it on in Settings → Host & devices → Where work runs.`,
      );
    return client;
  }
  /** Resolves a project to the one environment that may run new work for it. */
  resolveProject(projectId: string, environmentId?: string | null) {
    const matches = this.launchTargets().filter(
      (target) =>
        (!environmentId || target.environmentId === environmentId) &&
        target.projects.some((project) => project.id === projectId),
    );
    if (matches.length > 1)
      throw new Error(
        "That project exists on more than one connected computer. Name the environmentId to use.",
      );
    if (!matches.length) {
      const known = this.clients().some((client) =>
        client.catalog()?.projects?.some((project) => project.id === projectId),
      );
      throw new Error(
        known
          ? "That project's computer is turned off or unavailable for new work."
          : "Choose a project authorized by a connected T3 environment.",
      );
    }
    const [target] = matches;
    return {
      ...target,
      project: target.projects.find((project) => project.id === projectId)!,
    };
  }
  /** A project-worker client (primary or additional) by its T3 environment id; never Tot's runtimes. */
  workerEnvironmentClient(environmentId: unknown) {
    return [this.worker, ...this.remotes.values()].find(
      (client) => client.connection()?.environmentId === environmentId,
    );
  }
  discovery() {
    const coordinator = this.current().catalog();
    if (!coordinator) return null;
    const targets = this.launchTargets();
    const primary = targets.find((target) => target.key === "primary");
    return {
      ...coordinator,
      // A remote project's root is a path on that computer. It is exposed only as
      // remoteWorkspaceRoot so host-local file, Git and icon readers cannot mistake it for a host path.
      projects: targets.flatMap((target) =>
        target.projects.map(({ workspaceRoot, ...project }) =>
          target.key === "primary"
            ? {
                ...project,
                workspaceRoot,
                environmentId: target.environmentId,
                faviconVersion: projectIconVersion(this.store, project.id, target.environmentId),
                location: "local" as const,
              }
            : {
                ...project,
                environmentId: target.environmentId,
                location: "remote" as const,
                remoteWorkspaceRoot: workspaceRoot,
              },
        ),
      ),
      projectEnvironmentId: (primary ?? targets[0])?.environmentId ?? null,
      environments: targets.map(({ key, kind, label, environmentId }) => ({
        key,
        kind,
        label,
        environmentId,
      })),
    };
  }
  environmentsView(): EnvironmentsView {
    const now = Date.now();
    const local = this.localClient();
    const row = (
      client: T3,
      key: string,
      kind: "local" | "remote",
      label: string,
      endpoint: string | null,
      enabled: boolean,
    ): EnvironmentView => {
      const c = client.connection();
      const authorized = Boolean(c && c.expiresAt > now);
      const catalog = client.catalog();
      const work = this.workIn(c?.environmentId);
      return {
        key,
        kind,
        label: c?.label && key === "primary" ? c.label : label,
        endpoint: c?.endpoint ?? endpoint,
        environmentId: c?.environmentId ?? null,
        version: c?.version ?? null,
        connected: Boolean(c),
        authorized,
        expiresAt: c?.expiresAt ?? null,
        enabled,
        projectCount: catalog?.projects?.length ?? 0,
        workCount: work.total,
        unavailable: !c
          ? "Not connected yet."
          : !authorized
            ? "Approval expired. Reconnect to start new work here."
            : !catalog
              ? "Project list not loaded yet."
              : !enabled
                ? "Off for new work."
                : null,
      };
    };
    const environments: EnvironmentView[] = [];
    if (this.worker.connection())
      environments.push(
        row(
          this.worker,
          "primary",
          local ? "local" : "remote",
          "T3 Code",
          null,
          local ? this.localEnabled() : true,
        ),
      );
    for (const entry of this.registry().remotes) {
      const client = this.remotes.get(entry.slot);
      if (client)
        environments.push({
          ...row(client, entry.slot, "remote", entry.label, entry.endpoint, entry.enabled),
          ...(isHistoricalEnvironment(entry) && { historical: true }),
        });
    }
    return {
      host: {
        chatEnvironmentId: this.store.get("chat-t3-runtime")?.environmentId ?? null,
      },
      projectExecution: this.worker.connection()?.owner === "tot" ? "tot" : null,
      local: local
        ? {
            enabled: this.localEnabled(),
            environmentId: local.connection()!.environmentId,
            connected: true,
          }
        : null,
      environments,
      pending: this.registry().remotes.flatMap((entry) => {
        const pending = this.store.get(`pendingAuth:${entry.slot}` as `pendingAuth:env-${string}`);
        return pending
          ? [
              {
                slot: entry.slot,
                label: entry.label,
                endpoint: entry.endpoint,
                expired: now - pending.createdAt > 600000,
              },
            ]
          : [];
      }),
    };
  }
  view() {
    const describe = (client: T3) => {
      const c = client.connection();
      return c
        ? {
            environmentId: c.environmentId,
            endpoint: c.endpoint,
            version: c.version,
            label: c.label,
            expiresAt: c.expiresAt,
            authorized: c.expiresAt > Date.now(),
            scope: c.scope,
          }
        : null;
    };
    const runtime = this.store.get("managed-runtime");
    const migration = this.store.get("runtime-migration");
    const chat =
      this.store.get("coordinator-backend") === "tot-t3" ? this.store.get("chat-t3-runtime") : null;
    const auth = chat && this.store.get("chat-t3-auth");
    return {
      coordinatorRole: chat ? "tot-chat" : this.current().role,
      worker: describe(this.worker),
      coordinator: chat
        ? {
            environmentId: chat.environmentId,
            endpoint: chat.endpoint,
            version: chat.version,
            label: "Tot Chat",
            expiresAt: auth?.expiresAt ?? 0,
            authorized: Boolean(
              auth?.environmentId === chat.environmentId && (auth?.expiresAt ?? 0) > Date.now(),
            ),
            scope: auth?.scopes.join(" ") ?? "",
          }
        : describe(this.current()),
      managed: describe(this.managed),
      environments: this.environmentsView(),
      runtime: chat
        ? {
            version: chat.version,
            environmentId: chat.environmentId,
            endpoint: chat.endpoint,
            unit: chat.unit,
            phase: chat.phase,
          }
        : runtime
          ? {
              version: runtime.version,
              environmentId: runtime.environmentId,
              endpoint: runtime.endpoint,
              unit: runtime.unit,
              phase: runtime.phase,
              error: runtime.error,
            }
          : null,
      managedCatalog: this.managed.catalog(),
      managedSelection: this.store.get(this.managed.selectionKey),
      migration: migration
        ? {
            epoch: migration.epoch,
            phase: migration.phase,
            direction: migration.direction,
            error: migration.error,
            handoff: migration.handoff
              ? {
                  phase: migration.handoff.phase,
                  threadId: migration.handoff.threadId,
                  runId: migration.handoff.runId,
                  messageId: migration.handoff.messageId,
                }
              : null,
            acknowledgedAt: migration.acknowledgedAt,
            activatedAt: migration.activatedAt,
          }
        : null,
    };
  }
}
