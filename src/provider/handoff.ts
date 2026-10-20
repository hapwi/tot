import { firstBy } from "../shared/first-by.ts";
import type { ProviderHandoffRecord } from "../shared/settings.ts";
import { isRecord } from "../shared/json.ts";
import { randomUUID, createHash } from "node:crypto";
import { coordinatorSource } from "../coordinator-source.ts";
import { RuntimeTransition } from "../runtime-transition.ts";
import type { Connections } from "../connections.ts";
import type { Store } from "../store.ts";
import type { ProviderCoordinator } from "./coordinator.ts";
import type { WorkerStream } from "./worker-stream.ts";
const now = () => new Date().toISOString();
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class ProviderHandoff {
  store: Store;
  roles: Connections;
  coordinator: ProviderCoordinator;
  stream: WorkerStream;
  notify: (topics?: string[]) => void;
  inspector: RuntimeTransition;

  constructor(
    store: Store,
    roles: Connections,
    coordinator: ProviderCoordinator,
    stream: WorkerStream,
    notify: (topics?: string[]) => void,
  ) {
    this.store = store;
    this.roles = roles;
    this.coordinator = coordinator;
    this.stream = stream;
    this.notify = notify;
    this.inspector = new RuntimeTransition(store, roles);
  }
  async prepare() {
    const existing = this.store.get("provider-handoff");
    if (existing?.phase === "awaiting-ack") return this.prepareTarget(existing);
    if (this.coordinator.active())
      throw new Error(
        "Tot already owns the provider session. Prepare a guarded rollback to change backends.",
      );
    const readiness = await this.coordinator.readiness();
    if (!this.stream.view().authenticated)
      throw new Error("Authorize the separate normal-worker event stream before handoff.");
    const legacyWorks = this.store
      .all("work", "1 ORDER BY created_at DESC,rowid DESC")
      .filter((w) => !this.coordinator.owns(w));
    const retained = new Set(
      legacyWorks
        .filter((w) => !["completed", "cancelled", "rolled_back"].includes(w.status) || !w.result)
        .map((w) => w.coordinator_id),
    );
    if (legacyWorks[0]) retained.add(legacyWorks[0].coordinator_id);
    const from = this.store
      .all("coordinators")
      .filter(
        (c) =>
          retained.has(c.id) &&
          c.thread_id &&
          !this.store.get(`runtime-retired:${c.id}`) &&
          this.store.get(`coordinator-environment:${c.id}`),
      )
      .map((c) => ({
        coordinatorId: c.id,
        environmentId: this.store.get(`coordinator-environment:${c.id}`) ?? undefined,
        threadId: c.thread_id,
        projectId: c.project_id,
      }));
    if (
      !from.length &&
      this.store
        .all("work")
        .some(
          (w: { status: string }) => !["completed", "cancelled", "rolled_back"].includes(w.status),
        )
    )
      throw new Error("The original coordinator references are unavailable.");
    const epoch = randomUUID(),
      workIds = this.store.all("work").map((w) => w.id);
    const target = await this.coordinator.prepareSession(epoch);
    const record: ProviderHandoffRecord = {
      epoch,
      phase: "awaiting-ack",
      direction: "tot-provider",
      from,
      workIds,
      readinessHash: digest(readiness),
      to: {
        backend: "tot-provider",
        sessionId: target.id,
        coordinatorId: `tot-provider:${target.id}`,
      },
      sourceAcks: [],
      acceptedUserCursor:
        this.store.db
          .prepare(
            "SELECT rowid AS position,id FROM messages WHERE role='user' ORDER BY rowid DESC LIMIT 1",
          )
          .get() ?? null,
      createdAt: now(),
    };
    this.store.transaction(() => {
      if (existing) this.store.set(`provider-handoff:${existing.epoch}`, existing);
      this.store.set("provider-handoff", record);
      for (const work of this.store.all("work"))
        if (!work.run_id) this.store.set(`runtime-held:${work.id}`, epoch);
    });
    this.notify(["connection"]);
    return this.prepareTarget(record);
  }
  async prepareTarget(record: ProviderHandoffRecord) {
    const readiness = await this.coordinator.readiness();
    if (digest(readiness) !== record.readinessHash || !this.stream.view().authenticated)
      throw new Error(
        "Target readiness changed. Preserve this epoch and reconcile its exact profile before native setup.",
      );
    await this.coordinator.ensureSession(this.coordinator.requireSession(record.to.sessionId));
    const target = this.coordinator.requireSession(record.to.sessionId),
      current = this.store.get("provider-handoff");
    if (!current || current.epoch !== record.epoch || current.phase !== "awaiting-ack")
      throw new Error("The source handoff changed during target setup. No cutover occurred.");
    const prepared = {
      ...current,
      targetSetupAck: {
        sessionId: target.id,
        nativeThreadId: target.nativeThreadId,
        instructionHash: target.instructionHash,
        effectivePolicy: target.effectivePolicy,
        at: now(),
      },
    };
    this.store.set("provider-handoff", prepared);
    this.notify(["connection"]);
    return prepared;
  }
  async acknowledge({
    epoch,
    workId,
    coordinatorRunId,
  }: {
    epoch: string;
    workId: string;
    coordinatorRunId: string;
  }) {
    const record = this.store.get("provider-handoff");
    if (!record || record.epoch !== epoch || record.phase !== "awaiting-ack")
      throw new Error("Choose the exact pending handoff epoch.");
    const authority = coordinatorSource(this.store, this.roles.worker, {
      workId,
      coordinatorRunId,
    });
    const verified = await authority.verify();
    const source = record.from.find(
      (source) =>
        source.coordinatorId === authority.source.coordinator_id &&
        source.threadId === verified.provenance.threadId &&
        source.environmentId === verified.provenance.environmentId,
    );
    if (!source)
      throw new Error("Only the exact recorded source owner can acknowledge this handoff.");
    authority.assertCurrent();
    const ack = { ...source, workId, runId: coordinatorRunId, acknowledgedAt: now() };
    const current = this.store.get("provider-handoff");
    if (!current || current.epoch !== epoch || current.phase !== "awaiting-ack")
      throw new Error("The handoff changed during acknowledgement.");
    this.store.set("provider-handoff", {
      ...current,
      sourceAcks: [
        ...current.sourceAcks.filter((a) => a.coordinatorId !== source.coordinatorId),
        ack,
      ],
    });
    this.notify(["connection"]);
    return {
      epoch,
      acknowledged: true,
      activation: "Still requires source/children quiescence and app-validated target readiness.",
    };
  }
  assertNoUncertainty() {
    const settings = this.store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key LIKE 'stop:%' OR key LIKE 'project-route:%' OR key LIKE 'provider-input:%' OR key LIKE 'pending-input-attempt:%'",
      )
      .all();
    for (const row of settings) {
      const value: unknown = JSON.parse(String(row.value));
      if (typeof row.key !== "string" || !isRecord(value)) continue;
      if (
        row.key.startsWith("stop:")
          ? !value.completed
          : ["dispatching", "uncertain", "unconfirmed", "pending", "sending"].includes(
              String(value.phase),
            )
      )
        throw new Error(
          "A stop, pending decision or uncertain delivery must be reconciled before cutover.",
        );
    }
    if (this.coordinator.pending().length)
      throw new Error("A provider permission or question is still pending.");
  }
  async activate({ epoch }: { epoch: string }) {
    const record = this.store.get("provider-handoff");
    if (!record || record.epoch !== epoch || record.phase !== "awaiting-ack")
      throw new Error("Choose the exact pending handoff.");
    this.assertNoUncertainty();
    const readiness = await this.coordinator.readiness();
    if (digest(readiness) !== record.readinessHash || !this.stream.view().authenticated)
      throw new Error(
        "Target readiness changed. Preserve the handoff and refresh its intended selection.",
      );
    const snapshot = await this.inspector.quiescent(record);
    for (const source of snapshot.sources)
      if (
        !record.sourceAcks.some(
          (ack) =>
            ack.coordinatorId === source.coordinatorId &&
            ack.threadId === source.threadId &&
            ack.runId === source.latestRunId,
        )
      )
        throw new Error(
          "The exact source owner must acknowledge this epoch, then finish its turn and accepted children.",
        );
    await this.coordinator.ensureSession(this.coordinator.requireSession(record.to.sessionId));
    const target = this.coordinator.requireSession(record.to.sessionId);
    const finalSnapshot = await this.inspector.quiescent(record);
    if (
      digest(snapshot.cursors) !== digest(finalSnapshot.cursors) ||
      snapshot.sources.some(
        (source, i: number) => source.latestRunId !== finalSnapshot.sources[i]?.latestRunId,
      )
    )
      throw new Error("Source work changed while preparing the target. No cutover occurred.");
    this.assertNoUncertainty();
    const acknowledgements = firstBy(record.sourceAcks, (ack) => ack.coordinatorId);
    const targetAck = {
      sessionId: target.id,
      nativeThreadId: target.nativeThreadId,
      instructionHash: target.instructionHash,
      readinessHash: record.readinessHash,
      at: now(),
    };
    this.store.transaction(() => {
      if (this.store.get("provider-handoff")?.epoch !== epoch || this.coordinator.active())
        throw new Error("The handoff ownership changed.");
      const activated = {
        ...record,
        phase: "active",
        snapshot: finalSnapshot,
        targetAck,
        acceptedEventCursor:
          this.store.db.prepare("SELECT MAX(sequence) AS sequence FROM coordinator_events").get()
            ?.sequence ?? 0,
        activatedAt: now(),
      };
      this.store.set("provider-handoff", activated);
      for (const source of record.from) {
        const receipt = {
          ...activated,
          from: source,
          acknowledgedAt: acknowledgements.get(source.coordinatorId)?.acknowledgedAt,
        };
        this.store.set(
          `runtime-handoff:${source.coordinatorId}:${record.to.coordinatorId}`,
          receipt,
        );
        this.store.set(`runtime-retired:${source.coordinatorId}`, {
          epoch,
          acknowledgedAt: receipt.acknowledgedAt,
        });
      }
      for (const work of this.store.all("work"))
        if (
          this.store.get(`runtime-held:${work.id}`) === epoch &&
          !work.run_id &&
          !this.store.get(`stop:${work.id}`)
        ) {
          this.store.set(`work-source-history:${work.id}`, {
            environmentId: this.store.get(`work-environment:${work.id}`),
            coordinatorId: work.coordinator_id,
            threadId: work.thread_id,
            runId: work.run_id,
            messageId: work.message_id,
            epoch,
          });
          this.store.set(`work-source:${work.id}`, {
            backend: "tot-provider",
            sessionId: target.id,
            epoch,
          });
          this.coordinator.update(work.id, { status: "queued" });
          this.store.set(`runtime-held:${work.id}`, null);
        }
      this.store.set("coordinator-backend", "tot-provider");
    });
    this.coordinator.recover();
    this.notify();
    return this.store.get("provider-handoff");
  }
  cancel({ epoch }: { epoch: string }) {
    const record = this.store.get("provider-handoff");
    if (!record || record.epoch !== epoch || record.phase !== "awaiting-ack")
      throw new Error("Only an unactivated handoff can be cancelled.");
    this.store.transaction(() => {
      this.store.set("provider-handoff", { ...record, phase: "cancelled", cancelledAt: now() });
      for (const work of this.store.all("work"))
        if (this.store.get(`runtime-held:${work.id}`) === epoch)
          this.store.set(`runtime-held:${work.id}`, null);
    });
    this.notify();
    return { epoch, phase: "cancelled" };
  }
  async rollback({ epoch, targetAck }: { epoch: string; targetAck: string }) {
    const record = this.store.get("provider-handoff"),
      session = this.coordinator.session();
    if (
      !record ||
      record.epoch !== epoch ||
      record.phase !== "active" ||
      !this.coordinator.active() ||
      session?.state !== "idle" ||
      !targetAck ||
      targetAck !== session.instructionHash
    )
      throw new Error(
        "Rollback needs the exact active epoch, idle provider session and current target acknowledgement hash.",
      );
    this.assertNoUncertainty();
    if (
      this.store
        .all("work")
        .some(
          (w) =>
            this.coordinator.owns(w) &&
            !["completed", "failed", "blocked", "interrupted", "cancelled"].includes(w.status),
        )
    )
      throw new Error("Finish the provider-owned work and accepted children before rollback.");
    await this.inspector.quiescent(record);
    this.assertNoUncertainty();
    // Rollback pauses intake. It never revives the superseded T3 thread architecture.
    const rollbackEpoch = randomUUID();
    this.store.transaction(() => {
      this.store.set("provider-handoff", {
        ...record,
        phase: "rolled-back",
        rollbackEpoch,
        rolledBackAt: now(),
        rollback:
          "intake-paused; original references preserved; prepare a supported new Tot-provider session to resume",
      });
      this.coordinator.saveSession({ ...session, state: "retired" });
      this.store.set("coordinator-backend", "paused");
    });
    this.notify();
    return this.store.get("provider-handoff");
  }
  async resume({ rollbackEpoch, targetAck }: { rollbackEpoch: string; targetAck: string }) {
    const record = this.store.get("provider-handoff"),
      session = this.coordinator.session();
    if (
      this.store.get("coordinator-backend") !== "paused" ||
      record?.phase !== "rolled-back" ||
      record.rollbackEpoch !== rollbackEpoch ||
      session?.state !== "retired" ||
      targetAck !== session.instructionHash
    )
      throw new Error("Choose the exact paused rollback boundary and provider acknowledgement.");
    this.assertNoUncertainty();
    const readiness = await this.coordinator.readiness();
    if (digest(readiness) !== record.readinessHash || !this.stream.view().authenticated)
      throw new Error(
        "The paused target profile, policy or worker grant changed. Reconcile the intended profile without replaying input.",
      );
    const snapshot = await this.inspector.quiescent(record);
    if (
      snapshot.sources.some(
        (source) =>
          !record.sourceAcks.some(
            (ack) => ack.coordinatorId === source.coordinatorId && ack.runId === source.latestRunId,
          ),
      )
    )
      throw new Error(
        "An old source advanced after its acknowledgement. Preserve the paused boundary and obtain a new source handoff.",
      );
    await this.coordinator.ensureSession(session);
    const epoch = randomUUID();
    const acknowledgements = firstBy(record.sourceAcks, (ack) => ack.coordinatorId);
    this.store.transaction(() => {
      if (
        this.store.get("coordinator-backend") !== "paused" ||
        this.store.get("provider-handoff")?.rollbackEpoch !== rollbackEpoch
      )
        throw new Error("The paused ownership changed.");
      const next = {
        ...record,
        epoch,
        previousEpoch: record.epoch,
        phase: "active",
        snapshot,
        resumedAt: now(),
        operatorResumeAck: { rollbackEpoch, targetAck, at: now() },
      };
      this.store.set(`provider-handoff:${record.epoch}`, record);
      this.store.set("provider-handoff", next);
      for (const source of record.from)
        this.store.set(`runtime-handoff:${source.coordinatorId}:${record.to.coordinatorId}`, {
          ...next,
          from: source,
          acknowledgedAt: acknowledgements.get(source.coordinatorId)?.acknowledgedAt,
        });
      this.coordinator.saveSession({
        ...this.coordinator.requireSession(this.store.get("provider-current-session") ?? ""),
        epoch,
        state: "idle",
      });
      this.store.set("coordinator-backend", "tot-provider");
    });
    this.notify();
    this.coordinator.recover();
    return this.store.get("provider-handoff");
  }
}
