import type { Coordinators } from "./chat/coordinators.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkSource, SourceLink } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { T3 } from "./t3.ts";
export const isTotSource = (source: WorkSource | null): source is WorkSource =>
  ["tot-provider", "tot-t3"].includes(source?.backend ?? "");

export const workerEnvironment = (store: Pick<Store, "get">, workId: string) =>
  store.get(`work-worker-environment:${workId}`, store.get(`work-environment:${workId}`));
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

export class Connections {
  provider?: Coordinators;
  store;
  worker;
  managed;

  constructor(store: Store) {
    this.store = store;
    this.worker = new T3(store);
    this.managed = new T3(store, { role: "managed" });
    this.worker.roles = this;
    this.managed.roles = this;
    this.migrate();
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
    const role = this.store.get("runtime-coordinator-role", "worker");
    if (!["worker", "managed"].includes(role))
      throw new Error("The saved coordinator role is invalid.");
    return this[role];
  }
  forEnvironment(environmentId: unknown) {
    if (!environmentId)
      throw new Error("The saved execution reference has no verified environment.");
    const clients = [this.worker, this.managed].filter(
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
  discovery() {
    const coordinator = this.current().catalog();
    const worker = this.worker.catalog();
    return coordinator
      ? {
          ...coordinator,
          projects: worker?.projects ?? [],
          projectEnvironmentId: worker?.environmentId ?? null,
        }
      : null;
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
