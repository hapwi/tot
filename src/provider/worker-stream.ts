import { firstBy } from "../shared/first-by.ts";
import type { WorkerEvent, WorkerUpdate } from "../shared/worker-events.ts";
import type { ChatThreadEvent, ChatRun, ChatProjection } from "../chat/contracts.ts";
import { coordinatorEvent, coordinatorTurnItem } from "../chat/contracts.ts";
import { isRecord, errorMessage } from "../shared/json.ts";
import type { PendingInputConnections } from "../pending-input.ts";
import type { OrderedFollowThrough } from "../ordered-work.ts";
import type { Settings } from "../shared/settings.ts";
type StreamTarget = {
  key: string;
  environmentId: string | undefined;
  threadId: string;
  projectId?: string;
  runs: { workId: string; runId: string }[];
};
import type { T3 } from "../t3.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
type PublicRead = "server.getConfig" | "orchestration.getThreadProjection";
import {
  AutonomousCoordination,
  assertWriterAvailable,
  canonicalTaskId,
  continuationGate,
  retryWake,
} from "../autonomous-coordination.ts";
import { createHash } from "node:crypto";
import { localProviderDirectory } from "./host-source.ts";
import { retainUnassessedAssignment } from "../coordinator-source.ts";
import { reconcileTaskReports } from "../task-reports.ts";
import type { Coordinators } from "../chat/coordinators.ts";
import type { Store } from "../store.ts";
type WorkerCoordinator = Pick<
  Coordinators,
  "active" | "pending" | "canRetryReport" | "work" | "retainedEventWork" | "session" | "dispatch"
>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const now = () => new Date().toISOString();
const workerStatuses = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

// T3's scoped environment auth and Effect JSON stream framing, adapted without Effect.
export class WorkerStream {
  store: Store;
  worker: T3;
  coordinator: WorkerCoordinator | undefined;
  notify: (topics?: string[]) => void;
  waking: Promise<void> | null = null;
  pendingInputs?: Pick<PendingInputConnections, "refresh" | "view">;
  followthrough?: OrderedFollowThrough;
  sockets: Map<string, WebSocket>;
  autonomy: AutonomousCoordination;
  closed = false;
  recovering = false;

  constructor(
    store: Store,
    worker: T3,
    coordinator: WorkerCoordinator | undefined,
    notify: (topics?: string[]) => void,
  ) {
    this.store = store;
    this.worker = worker;
    this.coordinator = coordinator;
    this.notify = notify;
    this.sockets = new Map();
    this.autonomy = new AutonomousCoordination(store, () => worker.connection()?.environmentId);
  }
  view() {
    const auth = this.store.get("worker-stream-auth");
    return {
      authenticated: Boolean(
        auth &&
        auth.expiresAt > Date.now() &&
        auth.environmentId === this.worker.connection()?.environmentId,
      ),
      environmentId: auth?.environmentId ?? this.worker.connection()?.environmentId,
      expiresAt: auth?.expiresAt ?? null,
      state: this.store.get("worker-stream-state", {
        phase: "awaiting-pairing",
        reason:
          "Create a normal T3 pairing link with orchestration:read only, then connect it here. Existing MCP auth cannot read WebSocket events.",
      }),
      subscriptions: this.sockets.size,
    };
  }
  async authorize({ credential }: { credential: string }) {
    if (
      typeof credential !== "string" ||
      credential.length !== 12 ||
      !/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]+$/.test(credential)
    )
      throw new Error("Supply the supported 12-character T3 pairing code privately in settings.");
    const connection = this.worker.connection();
    if (!connection) throw new Error("Connect normal T3 project workers first.");
    const descriptor = await this.worker.descriptor(connection.endpoint);
    if (descriptor.environmentId !== connection.environmentId)
      throw new Error("The worker environment changed.");
    const response = await fetch(`${connection.endpoint}/oauth/token`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: credential,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        scope: "orchestration:read",
        client_label: "Tot worker events",
        client_device_type: "bot",
      }),
    });
    if (!response.ok)
      throw new Error(
        "T3 did not approve this worker event connection. Use a current read-only pairing link from normal T3.",
      );
    const result: unknown = await response.json();
    if (
      !isRecord(result) ||
      result.token_type !== "Bearer" ||
      result.scope !== "orchestration:read" ||
      typeof result.access_token !== "string" ||
      !result.access_token ||
      typeof result.expires_in !== "number" ||
      !(result.expires_in > 0)
    )
      throw new Error("The worker stream grant is not the exact read-only bearer grant.");
    const sessionResponse = await fetch(`${connection.endpoint}/api/auth/session`, {
      headers: { Authorization: `Bearer ${result.access_token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const rawSession: unknown = sessionResponse.ok ? await sessionResponse.json() : null;
    const session = isRecord(rawSession) ? rawSession : null;
    const permissions = session?.permissions ?? session?.scopes;
    if (
      !session?.authenticated ||
      !Array.isArray(permissions) ||
      permissions.length !== 1 ||
      permissions[0] !== "orchestration:read"
    )
      throw new Error("The separately paired worker read grant could not be verified.");
    this.store.set("worker-stream-auth", {
      environmentId: connection.environmentId,
      endpoint: connection.endpoint,
      accessToken: result.access_token,
      expiresAt: Date.now() + result.expires_in * 1000,
      grantId: hash([connection.environmentId, now()]),
    });
    this.store.set("worker-stream-state", { phase: "authorized", observedAt: now() });
    this.notify(["connection"]);
    void this.recover();
    return this.view();
  }
  async providerConfig() {
    return this.publicRead(
      "server.getConfig",
      {},
      (value) => value.environment?.environmentId === this.worker.connection()?.environmentId,
    );
  }
  async threadControls(threadId: string) {
    return this.publicRead(
      "orchestration.getThreadProjection",
      { threadId },
      (value) => value.thread?.id === threadId,
    );
  }
  async publicRead<K extends PublicRead>(
    tag: K,
    payload: ChatMethods[K]["input"],
    valid: (value: ChatMethods[K]["output"]) => boolean,
  ): Promise<ChatMethods[K]["output"]> {
    const auth = this.store.get("worker-stream-auth"),
      connection = this.worker.connection();
    if (!auth || !this.view().authenticated || auth.endpoint !== connection?.endpoint)
      throw new Error(
        "Reading public T3 state needs the separate orchestration:read pairing. Existing CLI authentication is unchanged.",
      );
    const descriptor = await this.worker.descriptor(auth.endpoint);
    if (descriptor.environmentId !== auth.environmentId)
      throw new Error("The worker environment changed.");
    const response = await fetch(`${auth.endpoint}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new Error("The worker read grant did not authorize a T3 connection ticket.");
    const ticket: unknown = await response.json();
    if (!isRecord(ticket) || typeof ticket.ticket !== "string")
      throw new Error("The worker read ticket is invalid.");
    const url = new URL("/ws", auth.endpoint);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("wsTicket", ticket.ticket);
    url.searchParams.set("orchestrationProtocol", "2");
    return new Promise<ChatMethods[K]["output"]>((resolve, reject) => {
      const socket = new WebSocket(url);
      const finish = (error: unknown, value?: ChatMethods[K]["output"]) => {
        clearTimeout(timer);
        socket.close();
        if (error) reject(error);
        else resolve(value!);
      };
      const timer = setTimeout(
        () => finish(new Error("Public T3 state was not confirmed.")),
        15000,
      );
      socket.addEventListener("open", () =>
        socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] })),
      );
      socket.addEventListener("message", (event) => {
        try {
          if (typeof event.data !== "string" || Buffer.byteLength(event.data) > 4 * 1024 * 1024)
            throw new Error("Public T3 state exceeds the frame bound.");
          const frame: unknown = JSON.parse(event.data);
          if (!isRecord(frame)) throw new Error("Invalid worker frame envelope.");
          if (frame._tag === "Ping") {
            socket.send(JSON.stringify({ _tag: "Pong" }));
            return;
          }
          if (frame._tag !== "Exit" || frame.requestId !== "1") return;
          const exit = isRecord(frame.exit) ? frame.exit : null;
          if (exit?._tag !== "Success")
            throw new Error("The read grant could not read public T3 state.");
          const value = exit.value as ChatMethods[K]["output"];
          if (this.worker.connection()?.environmentId !== auth.environmentId || !valid(value))
            throw new Error("The public T3 read returned a different identity.");
          finish(null, value);
        } catch (error) {
          finish(error);
        }
      });
      socket.addEventListener("error", () =>
        finish(new Error("The public T3 read connection failed.")),
      );
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        reject(new Error("The public T3 read connection closed before confirmation."));
      });
    });
  }
  async providerProfile(providerInstanceId: string | undefined) {
    if (!providerInstanceId) throw new Error("Choose the exact selected T3 provider instance.");
    const value = await this.providerConfig();
    if (!(await localProviderDirectory(value, this.worker.connection())))
      throw new Error(
        "T3 provider paths are not verified on this Tot host. Configure the provider executable and login once on the Tot Linux host. Remote clients need no provider setup.",
      );
    const provider = value.providers?.find((p) => p?.instanceId === providerInstanceId);
    const configured = value.settings?.providerInstances?.[providerInstanceId];
    const instance =
      configured ?? (providerInstanceId === "codex" ? { driver: "codex", config: {} } : null);
    if (
      !provider ||
      provider.driver !== "codex" ||
      !provider.enabled ||
      !instance ||
      instance.driver !== "codex" ||
      instance.enabled === false
    )
      throw new Error("The exact selected T3 provider instance is not an enabled Codex instance.");
    const config = instance.driver === "codex" && isRecord(instance.config) ? instance.config : {};
    return {
      environmentId: value.environment.environmentId,
      providerInstanceId,
      settingsMode: configured ? "configured" : "implicit-default",
      providerVersion: provider.version,
      models: provider.models,
      binaryPath: (typeof config.binaryPath === "string" && config.binaryPath) || "codex",
      homePath:
        (typeof config.homePath === "string" && config.homePath) ||
        provider.runtimePaths?.homePath ||
        "",
      launchArgs: typeof config.launchArgs === "string" ? config.launchArgs : "",
      customModels: Array.isArray(config.customModels) ? config.customModels : [],
      shadowHome: Boolean(
        (typeof config.shadowHomePath === "string" && config.shadowHomePath.trim()) ||
        provider.runtimePaths?.shadowHomePath,
      ),
      environmentOverrides: Boolean(instance.environment?.length),
    };
  }
  targets() {
    const targets = new Map<string, StreamTarget>(),
      environmentId = this.worker.connection()?.environmentId;
    for (const work of this.store
      .all("work")
      .map((work) => retainUnassessedAssignment(this.store, work))
      .filter(
        (work) =>
          !this.store.get(`stop:${work.id}`) &&
          !["completed", "cancelled", "interrupted", "rolled_back"].includes(work.status),
      ))
      for (const accepted of this.store.get(`workers:${work.id}`, [])) {
        if (
          ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
            accepted.status,
          )
        )
          continue;
        if (
          accepted.environmentId !== environmentId ||
          !accepted.threadId ||
          !accepted.runId ||
          this.store.get(`work-worker-environment:${work.id}`) !== environmentId
        )
          continue;
        const key = hash([environmentId, accepted.threadId]);
        const target = targets.get(key) ?? {
          key,
          environmentId,
          threadId: accepted.threadId,
          projectId: accepted.projectId,
          runs: [],
        };
        if (
          !target.runs.some(
            (owner) =>
              canonicalTaskId(this.store, owner.workId) === canonicalTaskId(this.store, work.id) &&
              owner.runId === accepted.runId,
          )
        )
          target.runs.push({ workId: work.id, runId: accepted.runId });
        targets.set(key, target);
      }
    return targets;
  }
  async recover() {
    if (this.closed || this.recovering) return;
    this.recovering = true;
    try {
      const auth = this.store.get("worker-stream-auth");
      if (!auth || !this.view().authenticated) return;
      for (const target of this.targets().values())
        if (!this.closed && !this.sockets.has(target.key)) {
          if (this.store.get(`worker-stream-bounded:${target.key}`))
            // eslint-disable-next-line react-doctor/async-await-in-loop -- recovery opens one worker stream at a time and rechecks closure between targets
            await this.reconcileBounded(target);
          else await this.subscribe(target, auth);
        }
      for (const [key, socket] of this.sockets)
        if (!this.targets().has(key)) {
          socket.close();
          this.sockets.delete(key);
        }
    } catch {
      this.store.set("worker-stream-state", {
        phase: "unverified",
        reason:
          "The authenticated worker event stream disconnected. Cursors and accepted work remain saved.",
        observedAt: now(),
      });
    } finally {
      this.recovering = false;
    }
  }
  async reconcileBounded(target: StreamTarget) {
    const page = await this.worker.call("t3_thread_read", {
      threadId: target.threadId,
      view: "activity",
      limit: 1,
      maxCharsPerItem: 1,
      runLimit: 50,
    });
    if (
      this.closed ||
      page.thread?.threadId !== target.threadId ||
      page.thread.projectId !== target.projectId ||
      this.worker.connection()?.environmentId !== target.environmentId
    )
      throw new Error("Worker snapshot identity mismatch.");
    const runs = firstBy(page.recentRuns ?? [], (run) => run.runId);
    this.store.transaction(() => {
      for (const owner of this.targets().get(target.key)?.runs ?? []) {
        const run = owner.runId ? runs.get(owner.runId) : undefined;
        if (!workerStatuses.has(run?.status ?? "")) continue;
        const workers = this.store.get(`workers:${owner.workId}`, []);
        this.store.set(
          `workers:${owner.workId}`,
          workers.map((worker) =>
            worker.environmentId === target.environmentId &&
            worker.threadId === target.threadId &&
            worker.runId === owner.runId
              ? { ...worker, status: run!.status }
              : worker,
          ),
        );
        const key =
          `worker-wake:bounded-${hash([owner.workId, target.environmentId, target.threadId, owner.runId, run!.status, page.thread.itemCount, page.thread.pendingRequestCount])}` as const;
        if (!this.store.get(key))
          this.store.set(key, {
            key,
            workId: owner.workId,
            environmentId: target.environmentId,
            threadId: target.threadId,
            runId: owner.runId,
            status: run!.status === "running" ? "activity" : run!.status,
            phase: "pending",
            observedAt: now(),
          });
      }
      this.store.set("worker-stream-state", {
        phase: "bounded-polling",
        threadId: target.threadId,
        reason:
          "The worker snapshot exceeded the stream frame bound. Tracking exact accepted runs through bounded T3 reads.",
        observedAt: now(),
      });
    });
    this.notify();
    await this.wake();
  }
  async subscribe(target: StreamTarget, auth: Settings["worker-stream-auth"]) {
    if (this.closed) return;
    const descriptor = await this.worker.descriptor(auth.endpoint);
    if (descriptor.environmentId !== target.environmentId)
      throw new Error("The worker environment changed.");
    const response = await fetch(`${auth.endpoint}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Worker stream ticket was rejected.");
    const ticket: unknown = await response.json();
    if (!isRecord(ticket) || typeof ticket.ticket !== "string")
      throw new Error("The worker stream ticket is invalid.");
    if (this.closed) return;
    const url = new URL("/ws", auth.endpoint);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("wsTicket", ticket.ticket);
    url.searchParams.set("orchestrationProtocol", "2");
    const socket = new WebSocket(url);
    this.sockets.set(target.key, socket);
    let disconnectReason = "The worker stream connection closed.";
    socket.addEventListener("open", () => {
      const cursor = this.store.get(`worker-stream-cursor:${target.key}`, 0);
      socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: "orchestration.subscribeThread",
          payload: {
            threadId: target.threadId,
            afterSequence: cursor,
            requestCompletionMarker: true,
            acceptBoundedSnapshot: true,
            acceptCompactTurnItems: true,
          },
          headers: [],
        }),
      );
    });
    socket.addEventListener("message", (event) => {
      try {
        if (typeof event.data !== "string") throw new Error("Worker frame is not JSON text.");
        if (Buffer.byteLength(event.data) > 4 * 1024 * 1024) {
          disconnectReason = `Worker frame exceeds bound (${Buffer.byteLength(event.data)} bytes).`;
          this.store.set(`worker-stream-bounded:${target.key}`, {
            reason: disconnectReason,
            observedAt: now(),
          });
          socket.close();
          return;
        }
        const frame: unknown = JSON.parse(event.data);
        if (!isRecord(frame)) throw new Error("Invalid worker frame envelope.");
        if (frame._tag === "Ping") {
          socket.send(JSON.stringify({ _tag: "Pong" }));
          return;
        }
        if (frame._tag === "Chunk" && frame.requestId === "1" && Array.isArray(frame.values)) {
          for (const item of frame.values) {
            if (!isRecord(item) || typeof item.kind !== "string")
              throw new Error("Invalid worker event envelope.");
            this.receive(target, item as ChatThreadEvent);
          }
          socket.send(JSON.stringify({ _tag: "Ack", requestId: "1" }));
        } else if (frame._tag === "Exit") {
          const exit = isRecord(frame.exit) ? frame.exit : null;
          const cause = Array.isArray(exit?.cause) ? exit.cause[0] : null;
          const error = isRecord(cause) && isRecord(cause.error) ? cause.error : null;
          disconnectReason = `Worker subscription ended: ${String(exit?._tag ?? "unknown").slice(0, 80)} (${String(error?._tag ?? "no public error tag").slice(0, 80)}).`;
          socket.close();
        }
      } catch (error) {
        disconnectReason = [
          "Worker frame exceeds bound.",
          "Worker snapshot identity mismatch.",
          "Untracked worker event.",
        ].includes(errorMessage(error))
          ? errorMessage(error)
          : "Worker frame could not be reconciled with the exact accepted references.";
        socket.close();
      }
    });
    const disconnect = () => {
      if (this.sockets.get(target.key) === socket) this.sockets.delete(target.key);
      this.store.set("worker-stream-state", {
        phase: "disconnected",
        reason: disconnectReason,
        threadId: target.threadId,
        observedAt: now(),
      });
      this.notify(["connection"]);
    };
    socket.addEventListener("close", disconnect);
    socket.addEventListener("error", () => socket.close());
  }
  receive(target: StreamTarget, item: ChatThreadEvent) {
    if (
      !this.targets().has(target.key) ||
      target.environmentId !== this.worker.connection()?.environmentId
    )
      throw new Error("Untracked worker event.");
    if (item.kind === "synchronized") {
      this.store.set("worker-stream-state", { phase: "streaming", observedAt: now() });
      this.notify(["connection"]);
      return;
    }
    const sequence = item.kind === "snapshot" ? item.snapshotSequence : item.sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 0) return;
    const cursor = this.store.get(`worker-stream-cursor:${target.key}`, 0);
    if (sequence <= cursor && item.kind !== "snapshot") return;
    if (
      item.kind === "snapshot" &&
      (item.projection?.thread?.id !== target.threadId ||
        item.projection?.thread?.projectId !== target.projectId)
    )
      throw new Error("Worker snapshot identity mismatch.");
    const event = item.kind === "event" ? coordinatorEvent(item.event) : null;
    const runValue =
      event?.type === "run.updated"
        ? "run" in event.payload && isRecord(event.payload.run)
          ? (event.payload.run as ChatRun)
          : event.payload
        : null;
    const changes = item.kind === "snapshot" ? item.projection.runs : runValue ? [runValue] : [];
    const activity =
      event?.type === "runtime-request.updated" ||
      event?.type === "turn-item.updated" ||
      event?.type === "message.updated"
        ? event.payload
        : null;
    this.store.transaction(() => {
      for (const run of changes)
        for (const owner of this.targets().get(target.key)?.runs ?? [])
          if (run?.threadId === target.threadId && run.id === owner.runId) {
            const status = run.status;
            if (!workerStatuses.has(status)) continue;
            const workers = this.store.get(`workers:${owner.workId}`, []);
            const previous = workers.find(
              (worker) =>
                worker.environmentId === target.environmentId &&
                worker.threadId === target.threadId &&
                worker.runId === owner.runId,
            );
            if (previous?.status === status) continue;
            this.store.set(
              `workers:${owner.workId}`,
              workers.map((worker) =>
                worker.environmentId === target.environmentId &&
                worker.threadId === target.threadId &&
                worker.runId === owner.runId
                  ? { ...worker, status, completedAt: run.completedAt ?? worker.completedAt }
                  : worker,
              ),
            );
            const key =
              `worker-wake:${hash([canonicalTaskId(this.store, owner.workId), target.environmentId, target.threadId, owner.runId, sequence])}` as const;
            this.store.set(key, {
              key,
              environmentId: target.environmentId,
              threadId: target.threadId,
              runId: owner.runId,
              workId: owner.workId,
              sequence,
              status,
              observedAt: now(),
              phase: "pending",
            });
          }
      // Public results and questions can change without a run-status transition.
      if (
        activity?.runId &&
        (event?.type === "runtime-request.updated" ||
          (activity.type === "assistant_message" && activity.streaming === false) ||
          (activity.role === "assistant" && activity.streaming === false))
      ) {
        for (const owner of this.targets().get(target.key)?.runs ?? [])
          if (owner.runId === activity.runId) {
            const key =
              `worker-wake:${hash([canonicalTaskId(this.store, owner.workId), target.environmentId, target.threadId, owner.runId, sequence])}` as const;
            this.store.set(key, {
              key,
              environmentId: target.environmentId,
              threadId: target.threadId,
              runId: owner.runId,
              workId: owner.workId,
              sequence,
              status: "activity",
              observedAt: now(),
              phase: "pending",
            });
          }
      }
      this.store.set(`worker-stream-cursor:${target.key}`, Math.max(sequence, cursor));
    });
    this.notify();
    void this.wake();
  }
  wake() {
    return (this.waking ??= this.flush().finally(() => {
      this.waking = null;
    }));
  }
  async inspect(event: WorkerEvent): Promise<WorkerUpdate | { defer: true } | null> {
    if (["preparing", "queued", "starting", "running"].includes(event.status)) return null;
    const page = await this.worker.call("t3_thread_read", {
      threadId: event.threadId,
      view: "activity",
      limit: 1,
      maxCharsPerItem: 1,
      runLimit: 50,
    });
    const accepted = this.store
      .get(`workers:${event.workId}`, [])
      .find(
        (worker) =>
          worker.environmentId === event.environmentId &&
          worker.threadId === event.threadId &&
          worker.runId === event.runId,
      );
    if (
      !accepted ||
      page.thread.threadId !== event.threadId ||
      page.thread.projectId !== accepted.projectId ||
      this.worker.connection()?.environmentId !== event.environmentId
    )
      throw new Error("The worker notification no longer matches its accepted source.");
    const run = page.recentRuns?.find((run) => run.runId === event.runId);
    if (
      !run ||
      this.store.get(`stopped-run:${run.runId}`) ||
      ["cancelled", "interrupted", "rolled_back"].includes(run.status)
    )
      return null;
    if (page.thread.pendingRequestCount && this.pendingInputs) {
      await this.pendingInputs.refresh();
      const questions = this.pendingInputs
        .view()
        .filter(
          (request) =>
            request.environmentId === event.environmentId &&
            request.threadId === event.threadId &&
            request.status === "pending",
        );
      if (questions.length) {
        if (event.terminalRecheck) return { defer: true };
        if (["completed", "failed"].includes(run.status)) {
          const key =
            `worker-wake:terminal-${hash([event.workId, event.environmentId, event.threadId, event.runId])}` as const;
          if (!this.store.get(key))
            this.store.set(key, {
              ...event,
              key,
              status: run.status,
              terminalRecheck: true,
              phase: "pending",
            });
        }
        return {
          kind: "question",
          state: hash(questions.map((request) => [request.requestId, request.schemaHash])),
          questions: questions.map(({ key, requestId, schemaHash, questions }) => ({
            key,
            requestId,
            schemaHash,
            questions,
          })),
        };
      }
    }
    if (
      run.status === "failed" &&
      this.view().authenticated &&
      !continuationGate(this.store, event.workId)
    ) {
      let projection: ChatProjection | undefined;
      try {
        projection = await this.threadControls(event.threadId);
      } catch (error) {
        this.store.set(`budget-inspection:${event.workId}`, {
          reason: errorMessage(error),
          observedAt: now(),
        });
      }
      const failureItem = projection?.turnItems
        .map(coordinatorTurnItem)
        .filter((item) => item?.runId === event.runId && item.type === "error")
        .at(-1);
      const failure = failureItem?.type === "error" ? failureItem.failure : null;
      if (
        projection &&
        failure?.class === "usage_limit" &&
        typeof failure.resetAt === "string" &&
        Number.isFinite(Date.parse(failure.resetAt)) &&
        projection.thread?.id === event.threadId &&
        projection.thread.latestRunId === event.runId
      ) {
        const wake = this.autonomy.schedule({
          workId: event.workId,
          threadId: event.threadId,
          runId: event.runId,
          kind: "usage-reset",
          at: failure.resetAt,
          timeZone: "UTC",
          identity: `usage-reset:${failure.resetAt}`,
          reason: "Provider budget reached. Continue the same authorized scope after its reset.",
        });
        this.store.set(`task-budget-wait:${canonicalTaskId(this.store, event.workId)}`, {
          ...wake,
          providerInstanceId: projection.thread.providerInstanceId,
        });
      }
    }
    if (["completed", "failed"].includes(run.status))
      return { kind: run.status, state: run.status };
    // Waiting alone is neither completion nor a question. Do not spend a model
    // turn (or reserve a timer row) to rediscover that nothing needs reporting.
    if (run.status === "waiting" || event.status !== "activity") return null;
    if (Date.now() - Date.parse(event.observedAt ?? "") < 3000) return { defer: true };
    const recent = await this.worker.call("t3_thread_read", {
      threadId: event.threadId,
      view: "messages",
      afterPosition: Math.max(0, page.thread.itemCount - 20) - 1,
      limit: 20,
      maxCharsPerItem: 1200,
      runLimit: 1,
    });
    const result = recent.items
      ?.filter(
        (item) =>
          item.runId === event.runId &&
          item.sourceThreadId === event.threadId &&
          item.visibility === "local" &&
          item.type === "assistant_message" &&
          item.status === "completed" &&
          item.text?.trim(),
      )
      .at(-1);
    return result
      ? { kind: "progress", state: hash([result.itemId, result.text]), itemId: result.itemId }
      : null;
  }
  wakeRows(sql: string) {
    return this.store.db
      .prepare(sql)
      .all()
      .flatMap((row) => {
        if (typeof row.key !== "string" || !row.key.startsWith("worker-wake:")) return [];
        const key = row.key as `worker-wake:${string}`;
        const value = this.store.get(key);
        return value ? [{ key, value }] : [];
      });
  }
  async flush() {
    this.autonomy.pump();
    reconcileTaskReports(this.store);
    const coordinator = this.coordinator;
    const session = coordinator?.session();
    if (
      !coordinator?.active() ||
      session?.state !== "idle" ||
      coordinator
        .pending()
        .some((request) => !("blocking" in request) || request.blocking !== false)
    ) {
      await this.followthrough?.pump();
      return;
    }
    // Message-mode questions can outlive a terminal provider turn. The native
    // pending-request poll remains authoritative even after its stream closes.
    for (const request of this.pendingInputs?.view() ?? [])
      if (
        request.status === "pending" &&
        request.environmentId === this.worker.connection()?.environmentId
      ) {
        for (const owner of this.store
          .all("work")
          .filter(
            (work) =>
              !["cancelled", "interrupted", "rolled_back"].includes(work.status) &&
              !this.store.get(`work-kind:${work.id}`)?.endsWith("control") &&
              !this.store.get(`stop:${work.id}`),
          )) {
          const accepted = this.store
            .get(`workers:${owner.id}`, [])
            .find(
              (worker) =>
                worker.environmentId === request.environmentId &&
                worker.threadId === request.threadId,
            );
          if (!accepted?.runId) continue;
          const key =
            `worker-wake:${hash(["question", request.environmentId, request.threadId, accepted.runId, request.requestId, request.schemaHash])}` as const;
          if (!this.store.get(key))
            this.store.set(key, {
              key,
              environmentId: request.environmentId,
              threadId: request.threadId,
              runId: accepted.runId,
              workId: owner.id,
              status: "activity",
              sequence: 0,
              observedAt: now(),
              phase: "pending",
            });
        }
      }
    // Recover a crash after dispatch using its durable receipt, never by issuing
    // a fresh command for an uncertain notification.
    for (const row of this.wakeRows(
      "SELECT key,value FROM settings WHERE key LIKE 'worker-wake:%' AND json_extract(value,'$.phase') IN ('dispatching','uncertain')",
    )) {
      const wake = row.value,
        input = this.store.get(`provider-input:${wake.inputId}`);
      if (["accepted", "terminal"].includes(input?.phase ?? ""))
        this.store.set(row.key, { ...wake, phase: "accepted" });
      else if (!input && wake.phase === "dispatching")
        this.store.set(row.key, { ...wake, phase: "pending" });
    }
    for (const row of this.wakeRows(
      "SELECT key,value FROM settings WHERE key LIKE 'worker-wake:%' AND key NOT LIKE 'worker-wake:ordered-%' AND json_extract(value,'$.phase')='accepted'",
    )) {
      const wake = row.value,
        input = this.store.get(`provider-input:${wake.inputId}`),
        report = wake.event?.reportKey && this.store.get(wake.event.reportKey);
      if (wake.event?.wakeKey && input?.phase === "terminal" && input.status === "failed") {
        const attempt = (wake.event.deliveryAttempt ?? 0) + 1;
        if (attempt > 4) {
          this.store.set(row.key, {
            ...wake,
            phase: "retry-blocked",
            error:
              "The coordinator could not continue this wake. Reconcile its saved failed input.",
          });
          continue;
        }
        const event = {
          ...wake.event,
          key: `${row.key}:retry-${attempt}`,
          deliveryAttempt: attempt,
        };
        this.store.set(row.key, {
          ...wake,
          event,
          phase: "pending",
          nextAttemptAt: new Date(
            Date.now() + Math.min(300000, 5000 * 2 ** (attempt - 1)),
          ).toISOString(),
        });
        continue;
      }
      if (
        !wake.event?.reportKey ||
        !report ||
        ["delivered", "dismissed"].includes(report.phase) ||
        input?.phase !== "terminal" ||
        ["cancelled", "interrupted"].includes(input.status ?? "") ||
        this.store.get(`stop:${input.workId}`)
      )
        continue;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each report retry is decided and recorded before the next wake is examined
        if (!(await coordinator.canRetryReport(input))) continue;
      } catch (error) {
        this.store.set(row.key, { ...wake, error: errorMessage(error) });
        continue;
      }
      if (this.store.get(wake.event.reportKey)?.phase === "delivered") continue;
      const attempt = (wake.event.deliveryAttempt ?? 0) + 1;
      if (attempt > 4) {
        this.store.set(row.key, {
          ...wake,
          phase: "retry-blocked",
          error:
            "The result could not be visibly delivered after bounded retries. Reconcile its saved provider input.",
        });
        continue;
      }
      if (wake.nextAttemptAt && Date.parse(wake.nextAttemptAt) > Date.now()) continue;
      const event = {
        ...wake.event,
        key: `${row.key}:report-${attempt}`,
        deliveryAttempt: attempt,
        reportOnly: coordinator.work(wake.workId)?.status === "completed",
        reportText: report.text,
      };
      this.store.set(row.key, {
        ...wake,
        event,
        phase: "pending",
        nextAttemptAt: new Date(
          Date.now() + Math.min(300000, 5000 * 2 ** (attempt - 1)),
        ).toISOString(),
      });
    }
    const rows = this.wakeRows(
      "SELECT settings.key,settings.value FROM settings JOIN work ON work.id=json_extract(settings.value,'$.workId') WHERE settings.key LIKE 'worker-wake:%' AND settings.key NOT LIKE 'worker-wake:ordered-%' AND json_extract(settings.value,'$.phase')='pending' AND work.status NOT IN ('cancelled','interrupted','rolled_back') ORDER BY CASE WHEN json_extract(settings.value,'$.event.update.kind')='question' OR json_extract(settings.value,'$.status')='waiting' THEN 0 WHEN json_extract(settings.value,'$.status') IN ('completed','failed') THEN 1 ELSE 2 END, settings.rowid LIMIT 32",
    );
    for (const row of rows) {
      const saved = row.value;
      if (!saved.environmentId || !saved.threadId || !saved.runId || !saved.status) continue;
      if (saved.nextAttemptAt && Date.parse(saved.nextAttemptAt) > Date.now()) continue;
      const { key, environmentId, threadId, runId, workId, sequence, status, observedAt } = saved;
      let event: WorkerEvent = saved.event ?? {
          key,
          environmentId,
          threadId,
          runId,
          workId,
          sequence,
          status,
          observedAt,
          ...(saved.terminalRecheck ? { terminalRecheck: true } : {}),
        },
        work = coordinator.work(event.workId);
      if (
        !work ||
        this.store.get(`stop:${work.id}`) ||
        this.store.get(`stopped-run:${event.runId}`) ||
        ["interrupted", "cancelled"].includes(event.status)
      )
        continue;
      try {
        if (event.wakeKey) {
          work = retainUnassessedAssignment(this.store, work);
          const gate = continuationGate(this.store, work.id);
          if (gate) {
            this.store.set(event.wakeKey, {
              ...this.store.get(event.wakeKey),
              phase: "held",
              blockedReason: gate,
            });
            continue;
          }
          const page = await this.worker.call("t3_thread_read", {
            threadId,
            limit: 1,
            runLimit: 50,
            maxCharsPerItem: 1,
          });
          if (
            page.thread?.latestRunId !== runId ||
            page.thread.projectId !== event.projectId ||
            page.thread.archived ||
            page.thread.settled
          ) {
            this.store.set(row.key, { ...saved, phase: "observed" });
            continue;
          }
          if (page.thread.activeRunId || page.thread.pendingRequestCount) continue;
          await assertWriterAvailable(this.store, work.id, threadId, this.worker);
          const [pending, queued] = await Promise.all([
            this.worker.call("t3_pending_request_list", { threadId }),
            this.worker.call("t3_queue_list", { threadId, limit: 1 }),
          ]);
          if (
            !Array.isArray(pending.requestIds) ||
            pending.requestIds.length ||
            !Array.isArray(queued.items) ||
            queued.items.length ||
            queued.nextCursor != null
          )
            continue;
        }
        if (!saved.event) {
          const update = await this.inspect(event);
          if (update && "defer" in update && update.defer) continue;
          if (!update || "defer" in update) {
            this.store.set(row.key, { ...saved, phase: "observed" });
            continue;
          }
          const legacyKey =
            `worker-report:${hash([environmentId, threadId, runId, update.kind, update.state])}` as const;
          const reportKey: `worker-report:${string}` =
            this.store.get(legacyKey)?.event.workId === workId
              ? legacyKey
              : `worker-report:${hash([workId, environmentId, threadId, runId, update.kind, update.state])}`;
          const earlier = this.store.get(reportKey);
          if (earlier && earlier.key !== key) {
            this.store.set(row.key, {
              ...saved,
              phase: "coalesced",
              reportKey,
              coalescedInto: earlier.key,
            });
            continue;
          }
          event = { ...event, update, reportKey };
          this.store.set(reportKey, { key, event, phase: "pending", observedAt: now() });
        }
        // Every wake has a separate system control, including same-session work.
        // A monitoring turn must not overwrite the original user request/run.
        if (coordinator.work(event.workId)?.status === "completed") event.reportOnly = true;
        work = coordinator.retainedEventWork(event);
      } catch (error) {
        retryWake(this.store, row.key, error);
        continue;
      }
      const source = this.store.get(`work-source:${work.id}`);
      if (!source || source.sessionId !== session.id || source.epoch !== session.epoch) continue;
      if (
        coordinator.session()?.state !== "idle" ||
        coordinator
          .pending()
          .some((request) => !("blocking" in request) || request.blocking !== false)
      )
        return;
      const inputId = `worker:${hash([event])}`;
      this.store.transaction(() => {
        this.store.set(row.key, { ...saved, ...event, event, inputId, phase: "dispatching" });
        if (event.reportKey)
          this.store.set(event.reportKey, {
            ...this.store.get(event.reportKey),
            key,
            inputId,
            event,
            observedAt: now(),
          });
      });
      try {
        await coordinator.dispatch(work, [event]);
        this.store.set(row.key, {
          ...event,
          event,
          inputId,
          phase:
            event.reportKey && this.store.get(event.reportKey)?.phase === "delivered"
              ? "delivered"
              : "accepted",
        });
      } catch (error) {
        if ((isRecord(error) && error.nonAccepted) || !this.store.get(`provider-input:${inputId}`))
          retryWake(this.store, row.key, error);
        else
          this.store.set(row.key, {
            ...this.store.get(row.key),
            phase: "uncertain",
            error: errorMessage(error),
          });
      }
      return;
    }
    await this.followthrough?.pump();
  }
  close() {
    this.closed = true;
    for (const socket of this.sockets.values()) socket.close();
    this.sockets.clear();
  }
}
