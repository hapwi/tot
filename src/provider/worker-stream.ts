import { terminalRunStatuses } from "../shared/live-thread.ts";
import { settleToldTasks } from "../task-settlement.ts";
import { settleFinishedTaskRequests } from "../chat/requests.ts";
import { T3ChatClient } from "../chat/t3-client.ts";
import { traceHandoff } from "../handoff-timing.ts";
import { adoptRestartedRun, pendingUpdateRun } from "../chat/restart-ownership.ts";
import { retryFailure, retryExhaustedMessage } from "../retry-policy.ts";
import { automationPaused } from "../chat/automation-pause.ts";
import type { SQLInputValue } from "node:sqlite";
import { firstBy } from "../shared/first-by.ts";
import { ownedRequests } from "../request-owner.ts";
import type {
  TerminalReport,
  TerminalScan,
  WorkerEvent,
  WorkerUpdate,
  WorkerWake,
} from "../shared/worker-events.ts";
import type { ChatThreadEvent, ChatRun, ChatProjection } from "../chat/contracts.ts";
import { coordinatorEvent, latestExecutedRun, rootProviderFailure } from "../chat/contracts.ts";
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
import type { T3ToolOutput } from "../shared/t3-contracts.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { AgentInventory } from "../agents.ts";
type PublicRead = "server.getConfig" | "orchestration.getThreadProjection";
type PublicOutput<K extends PublicRead> = ChatMethods[K]["output"];
/** A quiet live thread list is re-followed: the backend pings an open subscription. */
const STREAM_SILENCE_MS = 90_000;
type InventoryThread = AgentInventory["threads"][number];
export type LiveInventory = {
  socket: WebSocket | null;
  grantId: string | undefined;
  environmentId: string | undefined;
  /** Pending until the first snapshot arrives; null once the list is live. */
  ready: Promise<AgentInventory> | null;
  lastFrameAt: number;
  sequence?: number;
  snapshot: AgentInventory | null;
  projects: AgentInventory["projects"];
  threads: Map<string, InventoryThread>;
  archivedThreads: Map<string, InventoryThread>;
  cached: AgentInventory | null;
  view(): AgentInventory;
};

/** Applies one shell subscription event to the live thread list. */
export function applyShellEvent(live: LiveInventory, value: unknown) {
  if (!isRecord(value)) return;
  if (value.kind === "snapshot") {
    const snapshot = value.snapshot as AgentInventory;
    if (!Array.isArray(snapshot?.threads) || !Array.isArray(snapshot?.archivedThreads))
      throw new Error("The public T3 inventory returned a different identity.");
    // Repository enrichment frames contain only the affected projects and empty
    // thread arrays. Treating these as a replacement loses every live worker.
    if (Array.isArray(value.resolvedRepositoryIdentityRoots)) {
      if (!live.snapshot) return;
      const updated = new Map(snapshot.projects.map(project => [project.id, project]));
      live.projects = live.projects.map(project => updated.get(project.id) ?? project);
      live.cached = null;
      return;
    }
    live.sequence = snapshot.snapshotSequence;
    live.snapshot = snapshot;
    live.projects = snapshot.projects;
    live.threads = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
    live.archivedThreads = new Map(snapshot.archivedThreads.map((thread) => [thread.id, thread]));
  } else if (!live.snapshot) return;
  else if (value.kind === "thread.updated") {
    const thread = value.thread as InventoryThread;
    const [into, from] =
      value.location === "archive"
        ? [live.archivedThreads, live.threads]
        : [live.threads, live.archivedThreads];
    from.delete(thread.id);
    into.set(thread.id, thread);
  } else if (value.kind === "thread.removed") {
    (value.location === "archive" ? live.archivedThreads : live.threads).delete(
      String(value.threadId),
    );
  } else if (value.kind === "project.updated") {
    const project = value.project as AgentInventory["projects"][number];
    live.projects = [...live.projects.filter((item) => item.id !== project.id), project];
  } else if (value.kind === "project.removed") {
    live.projects = live.projects.filter((item) => item.id !== value.projectId);
  } else return;
  if (typeof value.sequence === "number" && Number.isSafeInteger(value.sequence))
    live.sequence = Math.max(live.sequence ?? 0, value.sequence);
  live.cached = null;
}
import { AutonomousCoordination, assertWriterAvailable, WriterBusyError, canonicalTaskId, classifyWakeFailure, continuationGate, retryWake, wakeBackoffMs } from "../autonomous-coordination.ts";
import { createHash } from "node:crypto";
import { localProviderDirectory } from "./host-source.ts";
import { projectOwner } from "../project-routing.ts";
import { retainUnassessedAssignment } from "../coordinator-source.ts";
import {
  markReportTold,
  acknowledgeSupersededResult,
  reconcileTaskReports,
} from "../task-reports.ts";
import { FACT_MAX_AGE_MS, factMessageId, workerFactText } from "../worker-facts.ts";
import { handoffForRun } from "../worker-handoff.ts";
import { latestProgress } from "../worker-reporting.ts";
import type { Coordinators } from "../chat/coordinators.ts";
import type { Store } from "../store.ts";

const STALE_PROGRESS_MS = 10 * 60_000;
const STALE_WAKE_MS = 24 * 60 * 60_000;
const PROGRESS_TURN_MS = 5 * 60_000;
type WorkerCoordinator = Pick<
  Coordinators,
  "active" | "pending" | "work" | "retainedEventWork" | "session" | "dispatch"
> &
  Partial<Pick<Coordinators, "recordFact">>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const now = () => new Date().toISOString();
/**
 * Results that finish close together reach Tot as one message. A finished result waits only while
 * another worker of the same request still runs, rechecking every few seconds for up to a
 * minute, so a lone result is reported at once and parallel work is reported together.
 */
const RESULT_RECHECK_MS = 3000;
const RESULT_SETTLE_MAX_MS = 60_000;
const RESULT_BATCH_LIMIT = 8;
/** Sends of one result before it counts as handled anyway, as in Upcomputer's task wakes. */
const RESULT_SEND_ATTEMPTS = 5;
const BUDGET_PROBE_MINUTES = [15, 30, 60, 120, 240];
const RESUME_CHECK_MS = 30000;
const TERMINAL_PAGE_CHARS = 20000;
const TERMINAL_SEARCH_PAGES = 10;
const TERMINAL_SCAN_ITEMS = 1000;
const TERMINAL_MAX_CHARS = 40000;
const UNSETTLED_WORKER = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const workerStatuses = new Set([...UNSETTLED_WORKER, ...terminalRunStatuses]);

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
  private lastFrame = new WeakMap<WebSocket, number>();
  autonomy: AutonomousCoordination;
  closed = false;
  recovering = false;
  private targetCache?: {
    revision: number;
    environmentId: string | undefined;
    values: Map<string, StreamTarget>;
  };

  /** One stream per worker environment. Additional environments keep their own grant and state. */
  readonly authKey: "worker-stream-auth" | `worker-stream-auth:env-${string}`;
  readonly stateKey: "worker-stream-state" | `worker-stream-state:env-${string}`;

  constructor(
    store: Store,
    worker: T3,
    coordinator: WorkerCoordinator | undefined,
    notify: (topics?: string[]) => void,
    slot?: `env-${string}`,
  ) {
    this.authKey = slot ? `worker-stream-auth:${slot}` : "worker-stream-auth";
    this.stateKey = slot ? `worker-stream-state:${slot}` : "worker-stream-state";
    this.store = store;
    this.worker = worker;
    this.coordinator = coordinator;
    this.notify = notify;
    this.sockets = new Map();
    this.autonomy = new AutonomousCoordination(store, () => worker.connection()?.environmentId);
  }
  view() {
    const auth = this.store.get(this.authKey);
    return {
      authenticated: Boolean(
        auth &&
        auth.expiresAt > Date.now() &&
        auth.environmentId === this.worker.connection()?.environmentId,
      ),
      environmentId: auth?.environmentId ?? this.worker.connection()?.environmentId,
      expiresAt: auth?.expiresAt ?? null,
      state: this.store.get(this.stateKey, {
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
    this.store.set(this.authKey, {
      environmentId: connection.environmentId,
      endpoint: connection.endpoint,
      accessToken: result.access_token,
      expiresAt: Date.now() + result.expires_in * 1000,
      grantId: hash([connection.environmentId, now()]),
    });
    this.store.set(this.stateKey, { phase: "authorized", observedAt: now() });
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
    const connection = this.worker.connection();
    const runtime = this.store.get("chat-t3-runtime");
    if (connection?.owner === "tot") {
      if (
        !runtime ||
        runtime.environmentId !== connection.environmentId ||
        runtime.endpoint !== connection.endpoint
      )
        throw new Error("The owned worker environment changed.");
      const client = new T3ChatClient(this.store);
      try {
        const projection = await client.request("orchestration.getThreadProjection", { threadId });
        const current = this.worker.connection();
        if (
          current?.owner !== "tot" ||
          current.environmentId !== connection.environmentId ||
          current.endpoint !== connection.endpoint ||
          JSON.stringify(this.store.get("chat-t3-runtime")) !== JSON.stringify(runtime) ||
          projection.thread.id !== threadId
        )
          throw new Error("The owned worker environment changed during the read.");
        return projection;
      } finally {
        client.close();
      }
    }
    return this.publicRead(
      "orchestration.getThreadProjection",
      { threadId },
      (value) => value.thread?.id === threadId,
    );
  }
  /**
   * The environment's thread list, kept current by one live shell subscription like T3's own
   * client. A fresh snapshot per read made the backend rebuild a long thread list every poll.
   */
  isCurrentInventory(view: AgentInventory): boolean {
    const live = this.inventory;
    return !!live && live.ready === null && live.cached === view &&
      live.environmentId === this.worker.connection()?.environmentId &&
      live.grantId === this.store.get(this.authKey)?.grantId &&
      Date.now() - live.lastFrameAt <= STREAM_SILENCE_MS;
  }
  agentInventory(): Promise<AgentInventory> {
    const live = this.inventory;
    const auth = this.store.get(this.authKey);
    if (
      live &&
      (live.grantId !== auth?.grantId ||
        live.environmentId !== this.worker.connection()?.environmentId ||
        (live.ready === null && Date.now() - live.lastFrameAt > STREAM_SILENCE_MS))
    )
      this.stopInventory();
    else if (live) return live.ready ?? Promise.resolve(live.view());
    return this.followInventory();
  }
  private inventory: LiveInventory | null = null;
  private resumeInventory: LiveInventory | null = null;
  private followInventory(): Promise<AgentInventory> {
    let settle!: { resolve: (value: AgentInventory) => void; reject: (error: unknown) => void };
    const ready = new Promise<AgentInventory>((resolve, reject) => (settle = { resolve, reject }));
    const auth = this.store.get(this.authKey);
    const saved = this.resumeInventory;
    this.resumeInventory = null;
    const connection = this.worker.connection();
    // Resume only Tot-owned lists and only with an intact base from this grant.
    const resume = connection?.owner === "tot" && auth?.grantId && saved?.snapshot &&
      saved.environmentId === connection.environmentId && saved.grantId === auth.grantId &&
      saved.sequence !== undefined && Date.now() - saved.lastFrameAt <= STREAM_SILENCE_MS
      ? saved : null;
    const live: LiveInventory = {
      socket: null,
      grantId: auth?.grantId,
      environmentId: auth?.environmentId,
      ready,
      lastFrameAt: Date.now(),
      projects: [],
      threads: new Map(),
      archivedThreads: new Map(),
      snapshot: resume?.snapshot ?? null,
      cached: null,
      view() {
        if (!this.snapshot) throw new Error("The thread list has not arrived.");
        return (this.cached ??= {
          ...this.snapshot,
          projects: this.projects,
          threads: [...this.threads.values()],
          archivedThreads: [...this.archivedThreads.values()],
        });
      },
    };
    if (resume) {
      live.projects = resume.projects;
      live.threads = resume.threads;
      live.archivedThreads = resume.archivedThreads;
      live.sequence = resume.sequence;
    }
    this.inventory = live;
    const end = (error: unknown) => {
      if (this.inventory === live) this.inventory = null;
      live.socket?.close();
      if (live.ready) settle.reject(error);
    };
    const timer = setTimeout(() => end(new Error("Public T3 state was not confirmed.")), 15000);
    void this.publicSocket().then(
      (socket) => {
        if (this.inventory !== live) return socket.close();
        live.socket = socket;
        socket.addEventListener("open", () =>
          socket.send(
            JSON.stringify({
              _tag: "Request",
              id: "1",
              tag: "orchestration.subscribeShell",
              payload: resume
                ? { afterSequence: resume.sequence, requestCompletionMarker: true }
                : {},
              headers: [],
            }),
          ),
        );
        socket.addEventListener("message", (event) => {
          try {
            if (this.inventory !== live) return;
            live.lastFrameAt = Date.now();
            if (typeof event.data !== "string" || Buffer.byteLength(event.data) > 4 * 1024 * 1024)
              throw new Error("Public T3 state exceeds the frame bound.");
            const frame: unknown = JSON.parse(event.data);
            if (!isRecord(frame)) throw new Error("Invalid worker frame envelope.");
            if (frame._tag === "Ping") return socket.send(JSON.stringify({ _tag: "Pong" }));
            if (frame._tag === "Exit" && frame.requestId === "1")
              return end(new Error("The public T3 thread list ended."));
            if (frame._tag !== "Chunk" || frame.requestId !== "1" || !Array.isArray(frame.values))
              return;
            for (const value of frame.values) applyShellEvent(live, value);
            const synchronized = !resume || frame.values.some(value =>
              isRecord(value) && (value.kind === "synchronized" ||
                (value.kind === "snapshot" && !Array.isArray(value.resolvedRepositoryIdentityRoots))));
            if (live.ready && live.snapshot && synchronized) {
              if (this.worker.connection()?.environmentId !== live.environmentId ||
                  this.store.get(this.authKey)?.grantId !== live.grantId)
                throw new Error("The public T3 inventory returned a different identity.");
              clearTimeout(timer);
              live.ready = null;
              settle.resolve(live.view());
            }
          } catch (error) {
            clearTimeout(timer);
            end(error);
          }
        });
        socket.addEventListener("error", () => {
          clearTimeout(timer);
          end(new Error("The public T3 read connection failed."));
        });
        socket.addEventListener("close", () => {
          clearTimeout(timer);
          if (this.inventory === live && !live.ready && this.worker.connection()?.owner === "tot") {
            live.socket = null;
            this.resumeInventory = live;
          }
          end(new Error("The public T3 read connection closed before confirmation."));
        });
      },
      (error) => {
        clearTimeout(timer);
        end(error);
      },
    );
    return ready;
  }
  private stopInventory() {
    this.resumeInventory = null;
    const live = this.inventory;
    this.inventory = null;
    live?.socket?.close();
  }
  private async publicSocket() {
    const auth = this.store.get(this.authKey),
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
    return new WebSocket(url);
  }
  async publicRead<K extends PublicRead>(
    tag: K,
    payload: ChatMethods[K]["input"],
    valid: (value: PublicOutput<K>) => boolean,
  ): Promise<PublicOutput<K>> {
    const auth = this.store.get(this.authKey)!;
    const socket = await this.publicSocket();
    return new Promise<PublicOutput<K>>((resolve, reject) => {
      const finish = (error: unknown, value?: PublicOutput<K>) => {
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
          const value = exit.value as PublicOutput<K>;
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
    const environmentId = this.worker.connection()?.environmentId;
    if (
      this.store.taskReadRevision !== undefined &&
      this.targetCache?.revision === this.store.taskReadRevision &&
      this.targetCache.environmentId === environmentId
    )
      return this.targetCache.values;
    const targets = new Map<string, StreamTarget>();
    for (const work of this.store
      .all("work", "EXISTS (SELECT 1 FROM settings owners WHERE owners.key='workers:' || work.id)")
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
    if (this.store.taskReadRevision !== undefined)
      this.targetCache = { revision: this.store.taskReadRevision, environmentId, values: targets };
    return targets;
  }
  async recover() {
    if (this.closed || this.recovering) return;
    this.recovering = true;
    try {
      const auth = this.store.get(this.authKey);
      if (!auth || !this.view().authenticated) return;
      let failed = false;
      for (const target of this.targets().values()) {
        if (this.closed) break;
        try {
          const socket = this.sockets.get(target.key);
          if (socket) {
            // The backend pings idle subscriptions. Re-follow from the stored
            // sequence even if the OS never notices a broken connection.
            if (Date.now() - (this.lastFrame.get(socket) ?? Date.now()) <= STREAM_SILENCE_MS)
              continue;
            this.sockets.delete(target.key);
            socket.close();
          }
          if (this.store.get(`worker-stream-bounded:${target.key}`))
            await this.reconcileBounded(target);
          else await this.subscribe(target, auth);
        } catch {
          // An unavailable target cannot strand all subsequent subscriptions.
          failed = true;
        }
      }
      for (const [key, socket] of this.sockets)
        if (!this.targets().has(key)) {
          this.sockets.delete(key);
          socket.close();
        }
      if (failed) throw new Error("One or more subscriptions could not be restored.");
    } catch {
      this.store.set(this.stateKey, {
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
        if (
          run?.status === "cancelled" &&
          target.environmentId &&
          pendingUpdateRun(this.store, target.environmentId, target.threadId, owner.runId)
        )
          continue;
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
      this.store.set(this.stateKey, {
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
    this.lastFrame.set(socket, Date.now());
    let disconnectReason = "The worker stream connection closed.";
    socket.addEventListener("open", () => {
      if (this.sockets.get(target.key) !== socket) return;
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
      if (this.sockets.get(target.key) !== socket) return;
      this.lastFrame.set(socket, Date.now());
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
      if (this.sockets.get(target.key) !== socket) return;
      this.sockets.delete(target.key);
      this.store.set(this.stateKey, {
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
      this.store.set(this.stateKey, { phase: "streaming", observedAt: now() });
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
      event?.type === "run.updated" || event?.type === "run.created"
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
    let queued = false;
    this.store.transaction(() => {
      for (const run of [...changes].sort((a, b) => a.ordinal - b.ordinal))
        if (run.threadId === target.threadId && target.environmentId)
          adoptRestartedRun(this.store, target.environmentId, run);
      for (const run of changes)
        for (const owner of this.targets().get(target.key)?.runs ?? [])
          if (run?.threadId === target.threadId && run.id === owner.runId) {
            const status = run.status;
            if (!workerStatuses.has(status)) continue;
            if (
              status === "cancelled" &&
              target.environmentId &&
              pendingUpdateRun(this.store, target.environmentId, target.threadId, run.id)
            )
              continue;
            const workers = this.store.get(`workers:${owner.workId}`, []);
            const previous = workers.find(
              (worker) =>
                worker.environmentId === target.environmentId &&
                worker.threadId === target.threadId &&
                worker.runId === owner.runId,
            );
            if (
              previous?.status === status &&
              (!run.startedAt || previous.startedAt === run.startedAt) &&
              (!run.requestedAt || previous.requestedAt === run.requestedAt) &&
              (!run.completedAt || previous.completedAt === run.completedAt)
            )
              continue;
            if (previous?.status === status) {
              this.store.set(
                `workers:${owner.workId}`,
                workers.map((worker) =>
                  worker === previous
                    ? {
                        ...worker,
                        startedAt: run.startedAt ?? worker.startedAt,
                        requestedAt: run.requestedAt ?? worker.requestedAt,
                        completedAt: run.completedAt ?? worker.completedAt,
                      }
                    : worker,
                ),
              );
              continue;
            }
            if (["completed", "failed"].includes(status))
              traceHandoff(this.store, {
                phase: "completion.received",
                at: now(),
                threadId: target.threadId,
                runId: owner.runId,
                ...(run.completedAt ? { sourceCompletedAt: run.completedAt } : {}),
              });
            this.store.set(
              `workers:${owner.workId}`,
              workers.map((worker) =>
                worker.environmentId === target.environmentId &&
                worker.threadId === target.threadId &&
                worker.runId === owner.runId
                  ? {
                      ...worker,
                      status,
                      startedAt: run.startedAt ?? worker.startedAt,
                      requestedAt: run.requestedAt ?? worker.requestedAt,
                      completedAt: run.completedAt ?? worker.completedAt,
                    }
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
            queued = true;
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
            queued = true;
          }
      }
      this.store.set(`worker-stream-cursor:${target.key}`, Math.max(sequence, cursor));
    });
    // Match T3's semantic stream handling: progress/cursor traffic is not a new result.
    // Store changes invalidate visible state; only an actual queued update needs orchestration.
    if (queued) {
      this.idleRetries = 0;
      void this.wake();
    }
  }
  private pendingWakeCount() {
    const row = this.store.db
      .prepare(
        "SELECT count(*) AS n FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='pending'",
      )
      .get() as { n: number } | undefined;
    return row?.n ?? 0;
  }
  wake() {
    return (this.waking ??= this.flush().finally(() => {
      this.waking = null;
      this.scheduleRetry();
    }));
  }
  private retryTimer: NodeJS.Timeout | null = null;
  // Consecutive retry passes that found nothing to deliver; each doubles the wait, up to 30s.
  private idleRetries = 0;
  /**
   * A result parked while Tot was busy has no new event to wake it. Check again at its retry
   * time, or soon after Tot goes idle, while any result is still pending.
   */
  private scheduleRetry() {
    if (this.closed || this.retryTimer) return;
    const row = this.store.db
      .prepare(
        "SELECT min(coalesce(json_extract(value,'$.nextAttemptAt'),'')) AS due FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='pending'",
      )
      .get() as { due: string | null } | undefined;
    if (row?.due === null || row?.due === undefined) {
      this.idleRetries = 0;
      return;
    }
    const floor = Math.min(30000, 3000 * 2 ** this.idleRetries);
    const delay = Math.min(30000, Math.max(floor, (Date.parse(row.due) || 0) - Date.now()));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const before = this.pendingWakeCount();
      void this.wake().then(() => {
        this.idleRetries = this.pendingWakeCount() < before ? 0 : Math.min(this.idleRetries + 1, 4);
      });
    }, delay);
    this.retryTimer.unref();
  }
  // The worker's own final message for this exact run, validated once and saved with its report so
  // retries and restarts deliver the same facts without rereading the worker thread.
  async terminalReport(
    event: WorkerEvent,
    status: string,
    itemCount: number,
    resume?: TerminalScan,
  ): Promise<{ terminal?: TerminalReport; scan?: TerminalScan }> {
    const exact = (item: { runId: string | null; sourceThreadId: string; visibility: string }) =>
      item.runId === event.runId &&
      item.sourceThreadId === event.threadId &&
      item.visibility === "local";
    // The run's final message can sit far back when later runs followed it, so page backward.
    let item: T3ToolOutput<"t3_thread_read">["items"][number] | undefined;
    const floor = resume?.floor ?? Math.max(0, itemCount - TERMINAL_SCAN_ITEMS);
    let end = resume?.end ?? itemCount;
    for (let pages = 0; !item && end > floor && pages < TERMINAL_SEARCH_PAGES; pages++) {
      const start = Math.max(floor, end - 20);
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each earlier page is read only when the later one lacked the run's final message
      const recent = await this.worker.call("t3_thread_read", {
        threadId: event.threadId,
        view: "messages",
        ...(start > 0 ? { afterPosition: start - 1 } : {}),
        limit: end - start,
        maxCharsPerItem: TERMINAL_PAGE_CHARS,
        runLimit: 1,
      });
      item = recent.items
        ?.filter(
          (item) =>
            exact(item) &&
            item.type === "assistant_message" &&
            item.status === "completed" &&
            item.text?.trim(),
        )
        .at(-1);
      end = start;
    }
    if (!item?.text)
      return {
        scan: { end, floor, scanned: resume?.scanned ?? itemCount - floor, complete: end <= floor },
      };
    let text = item.text,
      offset = item.nextTextOffset ?? null;
    while (offset != null && text.length < TERMINAL_MAX_CHARS) {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each page continues from the offset the previous page returned
      const more = await this.worker.call("t3_thread_read", {
        threadId: event.threadId,
        view: "messages",
        itemId: item.itemId,
        textOffset: offset,
        maxCharsPerItem: TERMINAL_PAGE_CHARS,
      });
      const part = more.items?.find((part) => part.itemId === item.itemId && exact(part));
      if (!part?.text) break;
      text += part.text;
      offset = part.nextTextOffset ?? null;
    }
    const truncated = offset != null || text.length > TERMINAL_MAX_CHARS;
    text = text.slice(0, TERMINAL_MAX_CHARS);
    return {
      terminal: {
        environmentId: event.environmentId,
        threadId: event.threadId,
        runId: event.runId,
        itemId: item.itemId,
        status,
        text,
        textHash: hash(text),
        length: text.length,
        truncated,
        capturedAt: now(),
      },
    };
  }
  // A long thread is searched in bounded passes. Each pass saves where it stopped.
  async continueTerminalSearch(coordinator: WorkerCoordinator) {
    for (const row of this.store.db
      .prepare(
        "SELECT key FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.terminalScan.complete')=0 AND json_extract(value,'$.phase') IN ('pending','prepared') LIMIT 8",
      )
      .all(this.worker.connection()?.environmentId ?? "")) {
      const key = row.key as `worker-report:${string}`,
        report = this.store.get(key);
      if (!report?.terminalScan || report.terminalScan.complete || !coordinator.active()) continue;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each report resumes from its own saved position
        const found = await this.terminalReport(
          report.event,
          report.event.update.kind,
          report.terminalScan.floor,
          report.terminalScan,
        );
        const { terminalScan: _scan, ...rest } = this.store.get(key)!;
        this.store.set(key, {
          ...rest,
          ...(found.terminal ? { terminal: found.terminal } : { terminalScan: found.scan }),
        });
      } catch {
        continue;
      }
    }
  }
  async inspect(
    event: WorkerEvent,
  ): Promise<
    | (WorkerUpdate & { terminal?: TerminalReport; terminalScan?: TerminalScan })
    | { defer: true }
    | null
  > {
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
    if (run.status === "failed") {
      await this.inspectBudget(event);
      const inspection = this.store.get(
        `budget-inspection:${canonicalTaskId(this.store, event.workId)}:${event.runId}`,
      );
      if (inspection?.phase === "pending" && this.worker.connection()?.owner === "tot")
        return { defer: true };
    }
    if (["completed", "failed"].includes(run.status)) {
      const found = await this.terminalReport(event, run.status, page.thread.itemCount);
      return {
        kind: run.status,
        state: run.status,
        ...(found.terminal ? { terminal: found.terminal } : { terminalScan: found.scan }),
      };
    }
    // Waiting alone is neither completion nor a question. Do not spend a model
    // turn (or reserve a timer row) to rediscover that nothing needs reporting.
    if (run.status === "waiting" || event.status !== "activity") return null;
    if (Date.now() - Date.parse(event.observedAt ?? "") < 3000) return { defer: true };
    const recent = await this.worker.call("t3_thread_read", {
      threadId: event.threadId,
      view: "messages",
      ...(page.thread.itemCount > 20 ? { afterPosition: page.thread.itemCount - 21 } : {}),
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
  wakeRows(sql: string, ...params: SQLInputValue[]) {
    return this.store.db
      .prepare(sql)
      .all(...params)
      .flatMap((row) => {
        if (typeof row.key !== "string" || !row.key.startsWith("worker-wake:")) return [];
        const key = row.key as `worker-wake:${string}`;
        const value = JSON.parse(String(row.value)) as Settings[typeof key];
        return value ? [{ key, value }] : [];
      });
  }
  /**
   * When a finished result may be told: null now, or the time to look again. It waits only while
   * another worker on the same request still runs, and at most a minute.
   */
  settleUntil(saved: WorkerWake, sessionId: string) {
    const observed = Date.parse(saved.observedAt ?? ""),
      at = Date.now();
    if (!Number.isFinite(observed) || at - observed >= RESULT_SETTLE_MAX_MS) return null;
    const cap = observed + RESULT_SETTLE_MAX_MS;
    const taskId = canonicalTaskId(this.store, saved.workId);
    if (this.store.get(`stop:${taskId}`)) return null;
    const siblings = ownedRequests(this.store, taskId).filter(
      (id) => canonicalTaskId(this.store, id) === taskId && !this.store.get(`stop:${id}`),
    );
    const running = this.store.db
      .prepare(
        `SELECT 1 FROM json_each(?) sibling
         JOIN settings owner ON owner.key = 'workers:' || sibling.value
         JOIN settings source ON source.key = 'work-source:' || sibling.value
         JOIN json_each(owner.value) worker
         WHERE json_extract(worker.value,'$.status') IN ('preparing','queued','starting','running')
         AND json_extract(source.value,'$.sessionId') = ?
         AND NOT (json_extract(worker.value,'$.environmentId') IS ?
             AND json_extract(worker.value,'$.threadId') IS ? AND json_extract(worker.value,'$.runId') IS ?)
         AND NOT EXISTS (SELECT 1 FROM settings stopped
             WHERE stopped.key = 'stopped-run:' || json_extract(worker.value,'$.runId')
             AND stopped.value NOT IN ('null','false'))
         LIMIT 1`,
      )
      .get(
        JSON.stringify(siblings),
        sessionId,
        saved.environmentId ?? this.worker.connection()?.environmentId ?? null,
        saved.threadId ?? null,
        saved.runId ?? null,
      );
    return running ? new Date(Math.min(cap, at + RESULT_RECHECK_MS)).toISOString() : null;
  }
  /** Finished results of the same conversation that can be told in the same message. */
  resultCompanions(
    primaryKey: string,
    session: { id: string; epoch: string },
    coordinator: WorkerCoordinator,
    primaryWorkId: string,
  ) {
    const taskId = canonicalTaskId(this.store, primaryWorkId);
    const siblings = ownedRequests(this.store, taskId).filter(
      (id) => canonicalTaskId(this.store, id) === taskId,
    );
    const companions: { key: `worker-wake:${string}`; wake: WorkerWake; event: WorkerEvent }[] = [];
    for (const { key, value } of this.wakeRows(
      `SELECT wake.key,wake.value FROM worker_wakes wake
       JOIN settings source ON source.key='work-source:' || json_extract(wake.value,'$.event.workId')
       WHERE wake.key NOT GLOB 'worker-wake:ordered-*'
       AND wake.key != ? AND wake.phase='pending' AND wake.environment_id = ?
       AND json_extract(source.value,'$.sessionId') = ? AND json_extract(source.value,'$.epoch') = ?
       AND (COALESCE(julianday(wake.next_attempt_at),0)<=julianday(?) OR
         json_extract(wake.value,'$.event.workId') IN (SELECT value FROM json_each(?)))
       AND json_extract(wake.value,'$.event.reportKey') IS NOT NULL
       AND json_extract(wake.value,'$.event.update.kind') IN ('completed','failed')
       AND json_extract(wake.value,'$.inputId') IS NULL AND COALESCE(json_extract(wake.value,'$.attempts'),0) = 0
       ORDER BY wake.rowid LIMIT 32`,
      primaryKey,
      this.worker.connection()?.environmentId ?? "",
      session.id,
      session.epoch,
      new Date(Date.now()).toISOString(),
      JSON.stringify(siblings),
    )) {
      if (companions.length >= RESULT_BATCH_LIMIT - 1) break;
      const event = value.event!;
      const report = this.store.get(event.reportKey!);
      if (
        !report ||
        report.toldAt ||
        ["delivered", "dismissed"].includes(report.phase) ||
        !coordinator.work(event.workId) ||
        this.store.get(`stop:${event.workId}`) ||
        this.store.get(`stop:${canonicalTaskId(this.store, event.workId)}`) ||
        this.store.get(`stopped-run:${event.runId}`) ||
        Date.now() - Date.parse(value.observedAt ?? "") > STALE_WAKE_MS
      )
        continue;
      companions.push({ key, wake: value, event });
    }
    return companions;
  }
  /**
   * A notification the backend refused. Like Upcomputer's task wakes, a result whose send keeps
   * failing counts as handled after a few attempts: its card is already in the conversation, and
   * a send that cannot succeed must not pile up as a blocker. Sends waiting on the user's
   * connection keep waiting for it.
   */
  sendFailed(key: `worker-wake:${string}`, error: unknown, event: WorkerEvent) {
    retryWake(this.store, key, error, Date.now(), this.grantFingerprint());
    const wake = this.store.get(key);
    if (!wake || wake.failure === "needs-user" || wake.phase === "historical") return;
    if (wake.failure !== "exhausted" && (wake.attempts ?? 0) < RESULT_SEND_ATTEMPTS) return;
    this.store.transaction(() => {
      if (event.reportKey) markReportTold(this.store, event.reportKey, "retired:send-failed");
      this.store.set(key, { ...wake, phase: "historical" });
    });
  }
  parkWake(key: `worker-wake:${string}`, error: unknown, event?: WorkerEvent) {
    retryWake(this.store, key, error, Date.now(), this.grantFingerprint());
    const saved = this.store.get(key);
    if (event?.reportKey && saved && !saved.event) this.store.set(key, { ...saved, event });
  }
  eventOf(saved: WorkerWake): WorkerEvent {
    const { key, environmentId, threadId, runId, workId, sequence, status, observedAt } = saved;
    return (
      saved.event ?? {
        key,
        environmentId: environmentId!,
        threadId: threadId!,
        runId: runId!,
        workId,
        sequence,
        status: status!,
        observedAt,
        ...(saved.terminalRecheck ? { terminalRecheck: true } : {}),
      }
    );
  }
  // Reads a failed run's native budget state. A failed read, a missing pairing or a limit with no
  // reset time yet stays saved and is retried, so the first failure never drops the wait.
  async inspectBudget(event: Pick<WorkerEvent, "workId" | "environmentId" | "threadId" | "runId">) {
    const id = canonicalTaskId(this.store, event.workId),
      key = `budget-inspection:${id}:${event.runId}` as const;
    const saved = this.store.get(key) ?? {
      workId: event.workId,
      environmentId: event.environmentId,
      threadId: event.threadId,
      runId: event.runId,
      phase: "pending" as const,
      attempts: 0,
      observedAt: now(),
    };
    if (!["pending", "probing"].includes(saved.phase)) return;
    if (saved.nextAttemptAt && Date.parse(saved.nextAttemptAt) > Date.now()) return;
    // A manual hold or stop is never answered with a resume; look again once it is lifted.
    if (continuationGate(this.store, event.workId)) return;
    const save = (next: Partial<typeof saved>) => this.store.set(key, { ...saved, ...next });
    const failedRead = (error: string) => {
      const { exhausted, ...retry } = retryFailure(saved);
      save({
        ...retry,
        phase: exhausted ? "exhausted" : saved.phase,
        error: exhausted ? retryExhaustedMessage : error,
        nextAttemptAt: exhausted
          ? undefined
          : new Date(Date.now() + wakeBackoffMs(retry.attempts)).toISOString(),
      });
      if (exhausted) this.parkRecovery(event, "budget");
    };
    if (this.worker.connection()?.environmentId !== event.environmentId) return;
    if (this.worker.connection()?.owner !== "tot" && !this.view().authenticated)
      return failedRead("Reading public T3 state needs the separate orchestration:read pairing.");
    let projection: ChatProjection;
    try {
      projection = await this.threadControls(event.threadId);
    } catch (error) {
      return failedRead(errorMessage(error));
    }
    saved.attempts = 0;
    saved.retryStartedAt = undefined;
    saved.exhaustedAt = undefined;
    const run = latestExecutedRun(projection.runs);
    if (
      run?.id !== event.runId ||
      run.status !== "failed" ||
      projection.thread.id !== event.threadId
    )
      return save({ phase: "none" });
    const failure = rootProviderFailure(projection, run);
    if (failure?.class !== "usage_limit") return save({ phase: "none" });
    const taskKey = `task-budget-wait:${id}` as const;
    if (
      typeof failure.resetAt === "string" &&
      Date.parse(failure.resetAt) > Date.parse(run.completedAt ?? run.requestedAt)
    ) {
      this.store.set(taskKey, {
        key, workId: event.workId, environmentId: event.environmentId,
        projectId: projection.thread.projectId, threadId: event.threadId, runId: event.runId,
        kind: "usage-reset", at: failure.resetAt, timeZone: "UTC", recordedAt: now(),
        identity: `usage-reset:${failure.resetAt}`, phase: "held",
        providerInstanceId: projection.thread.providerInstanceId,
        reason: "Provider budget reached. Choose whether to resume at reset or continue on another model.",
      });
      return save({
        phase: "armed",
        resetAt: failure.resetAt,
        nativeRecovery: "manual",
        resumeCheckAt: undefined,
        error: undefined,
      });
    }
    // No reset time yet: show the wait, and ask the provider again a bounded number of times.
    const probes = saved.probes ?? 0,
      delay = BUDGET_PROBE_MINUTES[probes];
    const next = delay === undefined ? null : new Date(Date.now() + delay * 60000).toISOString();
    this.store.set(taskKey, {
      key: `budget-probe:${id}:${event.runId}`,
      workId: event.workId,
      environmentId: event.environmentId,
      projectId: projection.thread.projectId,
      threadId: event.threadId,
      runId: event.runId,
      kind: "usage-reset",
      identity: `usage-probe:${event.runId}`,
      reason: next
        ? "Provider budget reached and its reset time is not reported yet. Checking again later."
        : "Provider budget reached and no reset time was reported. Resume this work manually.",
      at: next ?? now(),
      timeZone: "UTC",
      phase: "waiting",
      recordedAt: now(),
      providerInstanceId: projection.thread.providerInstanceId,
      probes: probes + 1,
    });
    return save(
      next
        ? { phase: "probing", probes: probes + 1, nextAttemptAt: next, error: undefined }
        : { phase: "unknown", probes: probes + 1 },
    );
  }
  // A usage-limited worker the user (or T3) resumed natively starts a new run on the same thread.
  // The stream only follows live runs, so this checks the armed or probing ones and, once the exact
  // native continuation is verified, advances the accepted owner so completion is observed.
  async observeNativeResumes() {
    for (const row of this.store.db
      .prepare(
        `SELECT key FROM settings WHERE key GLOB 'budget-inspection:*'
         AND json_extract(value,'$.phase') IN ('armed','probing','unknown')
         AND json_extract(value,'$.environmentId')=?
         AND COALESCE(julianday(json_extract(value,'$.resumeCheckAt')),0)<=julianday(?)
         ORDER BY COALESCE(json_extract(value,'$.resumeCheckAt'),'') LIMIT 16`,
      )
      .all(this.worker.connection()?.environmentId ?? "", now())) {
      const key = row.key as `budget-inspection:${string}`,
        saved = this.store.get(key);
      if (!saved || (saved.resumeCheckAt && Date.parse(saved.resumeCheckAt) > Date.now())) continue;
      const nextReset = Date.parse(saved.resetAt ?? "");
      const checkAt =
        nextReset > Date.now()
          ? Math.min(nextReset, Date.now() + RESUME_CHECK_MS)
          : Date.now() + RESUME_CHECK_MS;
      const later = { resumeCheckAt: new Date(checkAt).toISOString() };
      const tracked = this.store
        .get(`workers:${saved.workId}`, [])
        .find((worker) => worker.threadId === saved.threadId && worker.runId === saved.runId);
      if (
        !tracked ||
        this.store.get(`stop:${saved.workId}`) ||
        this.store.get(`stopped-run:${saved.runId}`)
      ) {
        this.store.set(key, { ...saved, ...later });
        continue;
      }
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each saved budget wait is checked and recorded before the next
        const latest = await this.worker.call("t3_thread_read", {
          threadId: saved.threadId,
          limit: 1,
          runLimit: 1,
          maxCharsPerItem: 1,
        });
        if (latest.thread?.latestRunId === saved.runId) {
          const nativeRecovery = saved.nativeRecovery ? "manual" : undefined;
          if (this.store.get(key)?.phase !== saved.phase) continue;
          if (nativeRecovery === "manual" && saved.nativeRecovery !== "manual") {
            const waitKey =
              `task-budget-wait:${canonicalTaskId(this.store, saved.workId)}` as const;
            const wait = this.store.get(waitKey);
            if (wait?.runId === saved.runId && wait.threadId === saved.threadId)
              this.store.set(waitKey, {
                ...wait,
                phase: "held",
                reason: "Automatic recovery is off for this run. Resume the thread manually.",
              });
          }
          this.store.set(key, { ...saved, ...later, nativeRecovery, resumeFailures: undefined });
          continue;
        }
        // projectOwner verifies the exact native continuation before it advances the owner.
        // eslint-disable-next-line react-doctor/async-await-in-loop -- as above
        const { owner } = await projectOwner(this.store, this.worker, saved.workId, saved.threadId);
        this.store.set(key, {
          ...saved,
          ...later,
          resumeFailures: undefined,
          phase: "resumed",
          resumedRunId: owner.runId,
        });
        void this.recover();
      } catch (error) {
        if (this.store.get(key)?.phase !== saved.phase) continue;
        if (error instanceof WriterBusyError) {
          this.store.set(key, { ...saved, ...later });
          continue;
        }
        const { exhausted, ...retry } = retryFailure(saved.resumeFailures ?? {});
        this.store.set(key, {
          ...saved,
          ...later,
          resumeFailures: retry,
          ...(exhausted
            ? { phase: "exhausted", exhaustedAt: retry.exhaustedAt, error: retryExhaustedMessage }
            : { error: errorMessage(error) }),
        });
        if (exhausted) this.parkRecovery(saved, "budget");
      }
    }
  }
  async retryBudgetInspections() {
    for (const row of this.store.db
      .prepare(
        `SELECT key FROM settings WHERE key GLOB 'budget-inspection:*'
         AND json_extract(value,'$.phase') IN ('pending','probing')
         AND json_extract(value,'$.environmentId')=?
         AND COALESCE(julianday(json_extract(value,'$.nextAttemptAt')),0)<=julianday(?)
         ORDER BY COALESCE(json_extract(value,'$.nextAttemptAt'),'') LIMIT 32`,
      )
      .all(this.worker.connection()?.environmentId ?? "", now())) {
      const saved = this.store.get(row.key as `budget-inspection:${string}`);
      if (!saved) continue;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each saved inspection is read and recorded before the next
        await this.inspectBudget(saved);
      } catch {
        continue;
      }
    }
  }
  // Validates a finished run once and saves its exact report before anything asks the coordinator
  // to act on it. Later retries, restarts and busy coordinators reuse this saved record.
  async captureReport(
    rowKey: `worker-wake:${string}`,
    saved: WorkerWake,
    event: WorkerEvent,
  ): Promise<WorkerEvent | null> {
    const { key, environmentId, threadId, runId, workId } = event;
    const inspected = await this.inspect(event);
    if (inspected && "defer" in inspected && inspected.defer) return null;
    if (!inspected || "defer" in inspected) {
      this.store.set(rowKey, { ...saved, phase: "observed" });
      return null;
    }
    const { terminal, terminalScan, ...update } = inspected;
    const legacyKey =
      `worker-report:${hash([environmentId, threadId, runId, update.kind, update.state])}` as const;
    const reportKey: `worker-report:${string}` =
      this.store.get(legacyKey)?.event.workId === workId
        ? legacyKey
        : `worker-report:${hash([workId, environmentId, threadId, runId, update.kind, update.state])}`;
    const earlier = this.store.get(reportKey);
    if (earlier && earlier.key !== key) {
      this.store.set(rowKey, {
        ...saved,
        phase: "coalesced",
        reportKey,
        coalescedInto: earlier.key,
      });
      return null;
    }
    const next = { ...event, update, reportKey };
    const handoff = handoffForRun(this.store, {
      ...event,
      workId: canonicalTaskId(this.store, event.workId),
    });
    this.store.transaction(() => {
      this.store.set(reportKey, {
        ...earlier,
        key,
        event: next,
        phase: earlier?.phase ?? "pending",
        observedAt: earlier?.observedAt ?? now(),
        ...(terminal && !earlier?.terminal ? { terminal } : {}),
        ...(!terminal && terminalScan && !earlier?.terminal ? { terminalScan } : {}),
        ...(handoff && !earlier?.handoffReceiptId ? { handoffReceiptId: handoff.receiptId } : {}),
      });
      this.store.set(rowKey, { ...saved, event: next, phase: "pending" });
    });
    return next;
  }
  // Runs whether or not the coordinator can take a turn. The worker's facts become visible in
  // the chat without a model turn; assessment and any actions stay queued for the coordinator.
  async settleResults(coordinator: WorkerCoordinator) {
    const rows = this.wakeRows(
      `SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND key NOT GLOB 'worker-wake:ordered-*'
       AND json_extract(value,'$.environmentId')=?
       AND COALESCE(julianday(json_extract(value,'$.nextAttemptAt')),0)<=julianday(?)
       AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stop:' || worker_wakes.work_id AND stop.value!='null')
       AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stopped-run:' || worker_wakes.run_id AND stop.value='true')
       AND phase='pending' AND json_extract(value,'$.event') IS NULL
       AND json_extract(value,'$.status') IN ('completed','failed') LIMIT 32`,
      this.worker.connection()?.environmentId ?? "",
      now(),
    );
    for (const { key, value: saved } of rows) {
      if (!saved.environmentId || !saved.threadId || !saved.runId || !saved.status) continue;
      if (saved.nextAttemptAt && Date.parse(saved.nextAttemptAt) > Date.now()) continue;
      const owner = this.worker.roles?.workerEnvironmentClient(saved.environmentId);
      if (owner && owner !== this.worker) continue;
      const event = this.eventOf(saved);
      if (
        !coordinator.work(event.workId) ||
        this.store.get(`stop:${event.workId}`) ||
        this.store.get(`stopped-run:${event.runId}`)
      )
        continue;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each result is saved before the next is examined
        await this.captureReport(key, saved, event);
      } catch (error) {
        this.parkWake(key, error);
      }
    }
    this.reviveAdoptedResults(coordinator);
    await this.retryBudgetInspections();
    await this.observeNativeResumes();
    await this.continueTerminalSearch(coordinator);
    await this.deliverFacts(coordinator);
    await this.settleUntrackedWorkers().catch(() => undefined);
    reconcileTaskReports(this.store);
  }
  /**
   * A worker record can stay "running" after its task's own row closed, for example when the stream
   * disconnected before the final event. Such records fall outside targets(), so no stream refreshes
   * them and the task list would show them working indefinitely. Read each one's actual run status
   * once and record only a terminal status: no wakes, results or actions follow from this.
   */
  async settleUntrackedWorkers(limit = 8) {
    const environmentId = this.worker.connection()?.environmentId;
    if (this.closed || !environmentId || !this.view().authenticated) return;
    const tracked = new Set(
      [...this.targets().values()].flatMap((target) =>
        target.runs.map((owner) => `${target.threadId}:${owner.runId}`),
      ),
    );
    const stale = new Map<
      string,
      { projectId: string; owners: { workId: string; runId: string }[] }
    >();
    for (const row of this.store.db
      .prepare("SELECT key FROM settings WHERE key GLOB 'workers:*'")
      .all()) {
      const workId = String(row.key).slice("workers:".length);
      for (const worker of this.store.get(`workers:${workId}`, []) ?? []) {
        if (
          !UNSETTLED_WORKER.has(worker.status) ||
          worker.environmentId !== environmentId ||
          !worker.threadId ||
          !worker.runId ||
          worker.delegatedFrom ||
          tracked.has(`${worker.threadId}:${worker.runId}`)
        )
          continue;
        const entry = stale.get(worker.threadId) ?? {
          projectId: String(worker.projectId ?? ""),
          owners: [] as { workId: string; runId: string }[],
        };
        entry.owners.push({ workId, runId: worker.runId });
        stale.set(worker.threadId, entry);
      }
    }
    const batch = [...stale].slice(0, limit);
    const pages = await Promise.all(
      batch.map(([threadId]) =>
        this.worker
          .call("t3_thread_read", {
            threadId,
            view: "activity",
            limit: 1,
            maxCharsPerItem: 1,
            runLimit: 50,
          })
          .catch(() => null),
      ),
    );
    if (this.closed || this.worker.connection()?.environmentId !== environmentId) return;
    this.store.transaction(() => {
      batch.forEach(([threadId, entry], index) => {
        const page = pages[index];
        if (page?.thread?.threadId !== threadId || page.thread.projectId !== entry.projectId)
          return;
        const runs = firstBy(page.recentRuns ?? [], (run) => run.runId);
        for (const owner of entry.owners) {
          const status = runs.get(owner.runId)?.status;
          if (!status || !terminalRunStatuses.has(status)) continue;
          // A run cancelled by an update pause resumes later and keeps its record.
          if (
            status === "cancelled" &&
            pendingUpdateRun(this.store, environmentId, threadId, owner.runId)
          )
            continue;
          const workers = this.store.get(`workers:${owner.workId}`, []) ?? [];
          this.store.set(
            `workers:${owner.workId}`,
            workers.map((worker) =>
              worker.environmentId === environmentId &&
              worker.threadId === threadId &&
              worker.runId === owner.runId &&
              UNSETTLED_WORKER.has(worker.status)
                ? { ...worker, status }
                : worker,
            ),
          );
        }
      });
    });
  }
  // A result parked as history becomes deliverable the moment a new adoption gives it a live owner.
  reviveAdoptedResults(coordinator: WorkerCoordinator) {
    for (const { key, value } of this.wakeRows(
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='historical' AND json_extract(value,'$.event.reportKey') IS NOT NULL LIMIT 32",
    )) {
      const event = value.event!;
      const report = this.store.get(event.reportKey!);
      if (!report || report.toldAt || ["delivered", "dismissed"].includes(report.phase)) continue;
      // Revive only a result that can still be delivered: under a day old and from the current
      // conversation session (or handed to the current background session). Otherwise the stale
      // sweep retires it and this would bring it back on every flush.
      if (Date.now() - Date.parse(value.observedAt ?? "") > STALE_WAKE_MS) continue;
      const source = this.store.get(`work-source:${event.workId}`);
      const session = coordinator.session();
      const current = source && source.sessionId === session?.id;
      if (!current) continue;
      try {
        coordinator.retainedEventWork({
          ...event,
          ...(coordinator.work(event.workId)?.status === "completed" ? { reportOnly: true } : {}),
        });
      } catch {
        continue;
      }
      const { error: _error, failure: _failure, ...wake } = value;
      this.store.set(key, { ...wake, phase: "pending" });
    }
  }
  async deliverFacts(coordinator: WorkerCoordinator) {
    const rows = this.store.db
      .prepare(
        `SELECT key FROM settings WHERE key GLOB 'worker-report:*'
         AND json_extract(value,'$.phase')='pending'
         AND json_extract(value,'$.event.update.kind') IN ('completed','failed')
         AND (json_extract(value,'$.fact.phase') IS NULL OR json_extract(value,'$.fact.phase')='pending')
         AND COALESCE(julianday(json_extract(value,'$.fact.nextAttemptAt')),0)<=julianday(?)
         AND json_extract(value,'$.terminalScan.complete') IS NOT 0
         AND COALESCE(julianday(json_extract(value,'$.observedAt')),julianday(?))>=julianday(?)
         AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stop:' || json_extract(settings.value,'$.event.workId') AND stop.value!='null')
         AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stopped-run:' || json_extract(settings.value,'$.event.runId') AND stop.value='true')
         AND EXISTS (SELECT 1 FROM settings owners, json_each(owners.value) worker
           WHERE owners.key='workers:' || json_extract(settings.value,'$.event.workId')
           AND json_extract(worker.value,'$.environmentId')=json_extract(settings.value,'$.event.environmentId')
           AND json_extract(worker.value,'$.threadId')=json_extract(settings.value,'$.event.threadId')
           AND json_extract(worker.value,'$.runId')=json_extract(settings.value,'$.event.runId'))
         LIMIT 32`,
      )
      .all(now(), now(), new Date(Date.now() - FACT_MAX_AGE_MS).toISOString());
    for (const row of rows) {
      const key = row.key as `worker-report:${string}`,
        report = this.store.get(key);
      if (!report?.event) continue;
      const { event } = report;
      if (report.fact?.nextAttemptAt && Date.parse(report.fact.nextAttemptAt) > Date.now())
        continue;
      // The search for the final report is still running; a fact is posted once, so it waits.
      if (report.terminalScan && !report.terminalScan.complete) continue;
      if (
        this.store.get(`stop:${event.workId}`) ||
        this.store.get(`stopped-run:${event.runId}`) ||
        Date.now() - Date.parse(report.observedAt ?? "") > FACT_MAX_AGE_MS ||
        !this.store
          .get(`workers:${event.workId}`, [])
          .some(
            (worker) =>
              worker.environmentId === event.environmentId &&
              worker.threadId === event.threadId &&
              worker.runId === event.runId,
          )
      )
        continue;
      // A handoff saved after the report was captured still belongs in the fact, which is posted once.
      const handoff = report.handoffReceiptId
        ? null
        : handoffForRun(this.store, {
            ...event,
            workId: canonicalTaskId(this.store, event.workId),
          });
      if (handoff && !report.fact) report.handoffReceiptId = handoff.receiptId;
      const fact = report.fact ?? {
        phase: "pending" as const,
        messageId: factMessageId(key),
        text: workerFactText(this.store, report),
        attempts: 0,
      };
      if (!report.fact) this.store.set(key, { ...report, fact });
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each fact is recorded and saved before the next
        const recorded = await coordinator.recordFact?.({
          messageId: fact.messageId,
          text: fact.text,
          attempt: fact.attempts + 1,
        });
        if (recorded) {
          traceHandoff(this.store, {
            phase: "result.visible",
            at: now(),
            threadId: event.threadId,
            runId: event.runId,
          });
          this.store.set(key, {
            ...this.store.get(key)!,
            fact: { ...fact, phase: "visible", visibleAt: now() },
          });
        }
      } catch (error) {
        const { exhausted, ...retry } = retryFailure(fact);
        this.store.set(key, {
          ...this.store.get(key)!,
          fact: {
            ...fact,
            ...retry,
            phase: exhausted ? "exhausted" : "pending",
            error: exhausted ? retryExhaustedMessage : errorMessage(error),
            nextAttemptAt: exhausted
              ? undefined
              : new Date(Date.now() + wakeBackoffMs(retry.attempts)).toISOString(),
          },
        });
        if (exhausted) this.parkRecovery(event, "fact");
      }
    }
  }
  parkRecovery(
    event: Pick<WorkerEvent, "workId" | "environmentId" | "threadId" | "runId">,
    kind: "budget" | "fact",
  ) {
    const key =
      `worker-wake:recovery-${hash([event.workId, event.environmentId, event.threadId, event.runId, kind])}` as const;
    if (this.store.get(key)?.phase === "retry-blocked") return;
    this.store.set(key, {
      key,
      ...event,
      phase: "retry-blocked",
      failure: "exhausted",
      recoveryKind: kind,
      error: retryExhaustedMessage,
      exhaustedAt: now(),
    });
    this.notify();
  }
  /** Explicit reconciliation retries saved evidence only; task stops and uncertain sends stay gated. */
  retryExhausted() {
    let reset = 0;
    this.store.transaction(() => {
      for (const { key, value } of this.store.db
        .prepare(
          "SELECT key,value FROM worker_wakes WHERE json_extract(value,'$.failure')='exhausted' UNION ALL SELECT key,value FROM settings WHERE (key GLOB 'budget-inspection:*' AND json_extract(value,'$.phase')='exhausted') OR (key GLOB 'worker-report:*' AND json_extract(value,'$.fact.phase')='exhausted') LIMIT 128",
        )
        .all()) {
        const saved = JSON.parse(String(value));
        const workId = saved.event?.workId ?? saved.workId;
        if (typeof workId !== "string" || continuationGate(this.store, workId)) continue;
        const clear = {
          attempts: 0,
          retryStartedAt: undefined,
          exhaustedAt: undefined,
          nextAttemptAt: undefined,
          error: undefined,
          resumeFailures: undefined,
        };
        this.store.set(
          String(key),
          saved.fact
            ? { ...saved, fact: { ...saved.fact, ...clear, phase: "pending" } }
            : {
                ...saved,
                ...clear,
                failure: undefined,
                phase: saved.recoveryKind ? "reconciled" : "pending",
              },
        );
        reset++;
      }
    });
    return { reset };
  }
  // A wake blocked on the user's connection or pairing resumes once that grant actually changes.
  grantFingerprint() {
    const connection = this.worker.connection();
    return hash([
      connection?.environmentId,
      connection?.credentialId,
      this.store.get(this.authKey)?.grantId,
      this.view().authenticated,
    ]);
  }
  // Older hosts parked every failed wake as retry-blocked with no failure class, and nothing
  // re-arms those. Classify them once so they stop reading as a live delivery block.
  classifyLegacyBlockedWakes() {
    for (const { key, value } of this.wakeRows(
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='retry-blocked' AND json_extract(value,'$.failure') IS NULL",
    )) {
      const failure = classifyWakeFailure(value.error ?? "");
      if (failure === "historical") this.store.set(key, { ...value, failure, phase: "historical" });
      else {
        const { nextAttemptAt: _due, blockedBy: _by, blockedOn: _on, ...wake } = value;
        this.store.set(key, { ...wake, phase: "pending" });
      }
    }
  }
  rearmBlockedWakes() {
    this.classifyLegacyBlockedWakes();
    // A result, question, handoff or progress update whose delivery kept failing counts as handled,
    // as in Upcomputer's task wakes, instead of standing as a blocker. Saved budget and card
    // recoveries keep their explicit reconciliation.
    for (const { key, value } of this.wakeRows(
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND key NOT GLOB 'worker-wake:recovery-*' AND phase='retry-blocked' AND json_extract(value,'$.failure')='exhausted' LIMIT 64",
    ))
      this.store.transaction(() => {
        if (value.event?.reportKey)
          markReportTold(this.store, value.event.reportKey, "retired:send-failed");
        this.store.set(key, { ...value, phase: "historical" });
      });
    const grant = this.grantFingerprint();
    for (const { key, value } of this.wakeRows(
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='retry-blocked' AND json_extract(value,'$.failure')='needs-user'",
    )) {
      // Older hosts re-woke Tot until it reported a result, then blocked the result after ten
      // turns. Results are now told once, so those are history; resending them would replay
      // stale results into the conversation.
      if (value.blockedOn === "coordinator") {
        this.store.transaction(() => {
          if (value.event?.reportKey)
            markReportTold(this.store, value.event.reportKey, "retired:coordinator-blocked");
          this.store.set(key, { ...value, phase: "historical" });
        });
        continue;
      }
      if (value.blockedBy !== grant) {
        const { nextAttemptAt: _due, blockedBy: _by, blockedOn: _on, ...wake } = value;
        this.store.set(key, { ...wake, phase: "pending" });
      }
    }
  }
  private retiredAt = 0;
  /**
   * Pending wakes that can never be delivered (their task is gone, cancelled or stopped, or they
   * are past the age a wake may start a turn) are kept as history. Left pending, they keep the
   * retry loop and every flush scanning them forever.
   */
  private retireUnreachableWakes() {
    if (Date.now() - this.retiredAt < 60_000) return;
    this.retiredAt = Date.now();
    const at = new Date().toISOString();
    // Every wake ends in a final state, like T3's effects: stopped or cancelled work cancels its
    // wakes; ones past the age a wake may start a turn become history.
    this.store.db
      .prepare(
        `UPDATE worker_wakes SET value=json_set(value,'$.phase','cancelled') WHERE phase='pending' AND key NOT GLOB 'worker-wake:ordered-*'
         AND (NOT EXISTS (SELECT 1 FROM work WHERE work.id=worker_wakes.work_id AND work.status NOT IN ('cancelled','interrupted','rolled_back'))
           OR EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stop:' || worker_wakes.work_id AND stop.value!='null')
           OR EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stopped-run:' || worker_wakes.run_id AND stop.value='true'))`,
      )
      .run();
    this.store.db
      .prepare(
        `UPDATE worker_wakes SET value=json_set(value,'$.phase','historical') WHERE phase='pending' AND key NOT GLOB 'worker-wake:ordered-*'
         AND ((julianday(?) - julianday(observed_at)) * 86400000 > ?
           OR (json_extract(value,'$.status') IN ('activity','running') AND json_extract(value,'$.event.reportKey') IS NULL
             AND (julianday(?) - julianday(observed_at)) * 86400000 > ?))`,
      )
      .run(at, STALE_WAKE_MS, at, STALE_PROGRESS_MS);
    // Settled wakes are kept a week for diagnosis, then removed so the table stays small.
    this.store.db
      .prepare(
        `DELETE FROM worker_wakes WHERE phase IN ('delivered','coalesced','historical','cancelled','observed') AND key NOT GLOB 'worker-wake:ordered-*'
         AND observed_at IS NOT NULL AND (julianday(?) - julianday(observed_at)) > 7`,
      )
      .run(at);
  }
  async flush() {
    this.retireUnreachableWakes();
    try {
      this.autonomy.pump();
    } catch (error) {
      // One bad scheduled event must not stop the host; the rest of the flush still runs.
      console.error("Tot could not process a scheduled task event.", error);
    }
    this.rearmBlockedWakes();
    reconcileTaskReports(this.store);
    settleToldTasks(this.store);
    settleFinishedTaskRequests(this.store);
    const coordinator = this.coordinator;
    if (coordinator?.active()) await this.settleResults(coordinator);
    const session = coordinator?.session();
    if (automationPaused(this.store, session)) return;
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
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase IN ('dispatching','uncertain')",
    )) {
      const wake = row.value,
        input = this.store.get(`provider-input:${wake.inputId}`);
      if (["accepted", "terminal"].includes(input?.phase ?? ""))
        this.store.set(row.key, { ...wake, phase: "accepted" });
      else if (!input && wake.phase === "dispatching")
        this.store.set(row.key, { ...wake, phase: "pending" });
    }
    // An accepted notification has told the conversation. It is never sent again, whatever Tot
    // replied; a result is not retried until Tot says something specific about it.
    for (const row of this.wakeRows(
      "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND key NOT GLOB 'worker-wake:ordered-*' AND phase='accepted'",
    )) {
      const wake = row.value;
      if (
        !wake.inputId ||
        !["accepted", "terminal"].includes(
          this.store.get(`provider-input:${wake.inputId}`)?.phase ?? "",
        )
      )
        continue;
      this.store.transaction(() => {
        if (wake.event?.reportKey) markReportTold(this.store, wake.event.reportKey, wake.inputId!);
        this.store.set(row.key, { ...wake, phase: "delivered" });
      });
    }
    const rows = this.wakeRows(
      `SELECT wake.key,wake.value FROM worker_wakes wake JOIN work ON work.id=wake.work_id
       WHERE wake.phase='pending' AND wake.key NOT GLOB 'worker-wake:ordered-*'
       AND (wake.environment_id=? OR (?=1 AND json_extract(wake.value,'$.event.taskOwned')=1))
       AND COALESCE(julianday(wake.next_attempt_at),0)<=julianday(?)
       AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stop:' || work.id AND stop.value!='null')
       AND NOT EXISTS (SELECT 1 FROM settings stop WHERE stop.key='stopped-run:' || wake.run_id AND stop.value='true')
       AND work.status NOT IN ('cancelled','interrupted','rolled_back')
       ORDER BY CASE WHEN json_extract(wake.value,'$.event.update.kind')='question' OR json_extract(wake.value,'$.status')='waiting' THEN 0 WHEN json_extract(wake.value,'$.status') IN ('completed','failed') THEN 1 ELSE 2 END, wake.rowid LIMIT 32`,
      this.worker.connection()?.environmentId ?? "",
      this.authKey === "worker-stream-auth" ? 1 : 0,
      now(),
    );
    for (const row of rows) {
      const saved = row.value;
      if (
        !saved.environmentId ||
        !saved.threadId ||
        (!saved.runId && !saved.event?.taskOwned) ||
        !saved.status
      )
        continue;
      if (saved.nextAttemptAt && Date.parse(saved.nextAttemptAt) > Date.now()) continue;
      // A wake that waited too long describes a moment that has passed: progress is replaced by later
      // events within minutes, and nothing a day old should start a turn. Keep it as history instead.
      const age = Date.now() - Date.parse(saved.observedAt ?? "");
      if (
        age > STALE_WAKE_MS ||
        // A bare progress ping goes stale fast; a wake carrying a saved report is a real result.
        (age > STALE_PROGRESS_MS &&
          ["activity", "running"].includes(saved.status) &&
          !saved.event?.reportKey)
      ) {
        this.store.set(row.key, { ...saved, phase: "historical" });
        continue;
      }
      // Each environment's stream delivers only its own wakes; another computer's thread is not ours.
      const owner = this.worker.roles?.workerEnvironmentClient(saved.environmentId);
      if (owner && owner !== this.worker) continue;
      const { key, threadId, runId } = saved;
      let event = this.eventOf(saved),
        work = coordinator.work(event.workId);
      if (
        !work ||
        this.store.get(`stop:${work.id}`) ||
        this.store.get(`stopped-run:${event.runId}`) ||
        ["interrupted", "cancelled", "rolled_back"].includes(event.status)
      ) {
        // Nothing will ever deliver a wake for stopped work; cancel it instead of rescanning it.
        this.store.set(row.key, { ...saved, phase: "cancelled" });
        continue;
      }
      try {
        if (event.wakeKey) {
          if (event.update?.wakeKind === "usage-reset") {
            const inspection = this.store.get(
              `budget-inspection:${canonicalTaskId(this.store, work.id)}:${runId}`,
            );
            if (
              inspection?.nativeRecovery &&
              inspection.threadId === threadId &&
              inspection.environmentId === event.environmentId
            ) {
              // The native thread owns this reset, including a user's decision to disable it.
              // A second reminder from an explicit authorization must not start a coordinator turn.
              this.store.set(row.key, { ...saved, phase: "observed" });
              this.store.set(event.wakeKey, {
                ...this.store.get(event.wakeKey),
                phase: "obsolete",
              });
              continue;
            }
          }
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
          if (!event.taskOwned) {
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
        }
        if (!saved.event) {
          const captured = await this.captureReport(row.key, saved, event);
          if (!captured) {
            // A "still working" ping has no result to capture; the run's later event replaces it.
            if (["activity", "running"].includes(saved.status))
              this.store.set(row.key, { ...saved, phase: "coalesced" });
            continue;
          }
          event = captured;
        }
        const report = event.reportKey ? this.store.get(event.reportKey) : null;
        if (
          event.reportKey &&
          (report?.toldAt ||
            ["delivered", "dismissed"].includes(report?.phase ?? "") ||
            acknowledgeSupersededResult(this.store, event.reportKey))
        ) {
          this.store.set(row.key, { ...saved, phase: "delivered" });
          continue;
        }
        // Progress pings started most of Tot's background turns, which then said nothing. Wake for
        // progress only when the user wants progress updates, and at most once per task per window;
        // results, failures and questions still wake at once.
        if (event.update?.kind === "progress" && !saved.inputId) {
          const turnKey = `progress-turn:${event.workId}` as const;
          const last = Date.parse(this.store.get<string>(turnKey) ?? "");
          if (
            this.store.get("preferences")?.progressUpdates === false ||
            Date.now() - last < PROGRESS_TURN_MS
          ) {
            this.store.set(row.key, { ...saved, event, phase: "coalesced" });
            if (event.reportKey)
              this.store.set(event.reportKey, {
                ...this.store.get(event.reportKey),
                phase: "dismissed",
              });
            continue;
          }
          this.store.set(turnKey, new Date().toISOString());
        }
        if (event.update?.kind === "completed" && !saved.inputId) {
          const until = this.settleUntil(saved, session.id);
          if (until) {
            this.store.set(row.key, { ...this.store.get(row.key)!, nextAttemptAt: until });
            continue;
          }
        }
        // Every wake has a separate system control, including same-session work.
        // A monitoring turn must not overwrite the original user request/run.
        if (coordinator.work(event.workId)?.status === "completed") event.reportOnly = true;
        work = coordinator.retainedEventWork(event);
      } catch (error) {
        this.parkWake(row.key, error, event);
        continue;
      }
      const source = this.store.get(`work-source:${work.id}`);
      if (!source || source.sessionId !== session.id || source.epoch !== session.epoch) {
        // It belongs to a conversation session that has ended; no later session will deliver it.
        if (!source || source.sessionId !== session.id)
          this.store.set(row.key, { ...saved, event, phase: "historical" });
        continue;
      }
      if (
        coordinator.session()?.state !== "idle" ||
        automationPaused(this.store, coordinator.session()) ||
        coordinator
          .pending()
          .some((request) => !("blocking" in request) || request.blocking !== false)
      )
        return;
      // Progress that arrived while this wake waited is folded in, so one delivery carries the latest.
      const latest = latestProgress(this.store, event);
      if (latest && latest !== event.update?.text)
        event = { ...event, update: { ...event.update!, text: latest } };
      // Other finished results of this conversation ride along, so Tot answers them in one turn.
      const companions =
        ["completed", "failed"].includes(event.update?.kind ?? "") && !saved.inputId
          ? this.resultCompanions(row.key, session, coordinator, event.workId)
          : [];
      const events = [event, ...companions.map((companion) => companion.event)];
      const inputId = `worker:${hash(events)}`;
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
        for (const companion of companions)
          this.store.set(companion.key, { ...companion.wake, inputId, phase: "dispatching" });
        const proof = this.store.get(`worker-control:${work.id}`);
        if (proof) {
          const { members: _members, ...control } = proof;
          this.store.set(`worker-control:${work.id}`, {
            ...control,
            ...(companions.length
              ? {
                  members: companions.map(({ event: member }) => ({
                    workId: member.workId,
                    environmentId: member.environmentId,
                    threadId: member.threadId,
                    runId: member.runId,
                    eventKey: member.key,
                    reportKey: member.reportKey,
                  })),
                }
              : {}),
          });
        }
      });
      try {
        traceHandoff(this.store, {
          phase: "wake.dispatch",
          at: now(),
          threadId: event.threadId,
          runId: event.runId,
        });
        await coordinator.dispatch(work, events);
        traceHandoff(this.store, {
          phase: "wake.accepted",
          at: now(),
          threadId: event.threadId,
          runId: event.runId,
        });
        this.store.transaction(() => {
          if (event.reportKey) markReportTold(this.store, event.reportKey, inputId);
          this.store.set(row.key, { ...event, event, inputId, phase: "delivered" });
          for (const companion of companions) {
            if (companion.event.reportKey)
              markReportTold(this.store, companion.event.reportKey, inputId);
            this.store.set(companion.key, { ...companion.wake, inputId, phase: "delivered" });
          }
        });
      } catch (error) {
        const refused =
          (isRecord(error) && error.nonAccepted) || !this.store.get(`provider-input:${inputId}`);
        // Companions follow the message: refused, they wait for the next send on their own;
        // uncertain, they wait for the same receipt as the first result.
        for (const companion of companions)
          this.store.set(
            companion.key,
            refused
              ? { ...companion.wake, phase: "pending" }
              : { ...companion.wake, inputId, phase: "uncertain" },
          );
        if (refused) this.sendFailed(row.key, error, event);
        else
          this.store.set(row.key, {
            ...this.store.get(row.key),
            phase: "uncertain",
            error: errorMessage(error),
          });
      }
      return;
    }
    if (!automationPaused(this.store, coordinator?.session())) await this.followthrough?.pump();
  }
  close() {
    this.closed = true;
    this.stopInventory();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    for (const socket of this.sockets.values()) socket.close();
    this.sockets.clear();
  }
}
