import type { T3 } from "./t3.ts";
import type { WorkClient, WorkClientAccess, WorkAreaRecord } from "./shared/work-area.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { WorkAreaTarget } from "../native-viewers/src/lib/work-area-client.ts";
import type { ChangeTarget } from "../native-viewers/src/lib/workbench.ts";
import type { ThreadWindowOptions } from "./thread-window.ts";
import { isRecord } from "./shared/json.ts";
import { workerClient, sourceClient, isTotSource } from "./connections.ts";
import { environmentClient } from "./shipment-closeout.ts";
import { randomUUID } from "node:crypto";
import { browserUrl } from "./desktop-support/guards.ts";
import { coordinatorSource, workById } from "./coordinator-source.ts";
import { readThreadWindow } from "./thread-window.ts";
import type { Store } from "./store.ts";

const active = new Set([
  "saved",
  "sending",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "waiting_for_workers",
  "recovering",
]);
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 1000;
const deviceKey = (access: WorkClientAccess) => access?.device?.deviceId ?? "local";
const renewableMs = 24 * 60 * 60 * 1000;
export class WorkArea {
  store: Store;
  t3: T3;
  origin: string;
  bootId: string;
  clients = new Map<string, WorkClient>();
  opening = new Set<string>();

  constructor(store: Store, t3: T3, origin: string) {
    this.store = store;
    this.t3 = t3;
    this.origin = origin;
    this.bootId = randomUUID();
  }
  session(token: unknown, access: WorkClientAccess) {
    const client = typeof token === "string" ? this.clients.get(token) : null;
    if (
      !client ||
      client.device !== deviceKey(access) ||
      client.expiresAt <= Date.now() ||
      client.environmentId !== this.t3.connection()?.environmentId
    )
      throw new Error(
        "This Tot client is disconnected. Open Tot and send the request from that app.",
      );
    return client;
  }
  register(
    input: {
      windowKey?: unknown;
      clientToken?: unknown;
      nativePreview?: unknown;
      sharedBrowser?: unknown;
      browserClientId?: unknown;
      visible?: unknown;
      open?: unknown;
      projectId?: unknown;
    },
    access: WorkClientAccess,
    pendingBrowserId?: string,
  ) {
    const now = Date.now();
    const environmentId = this.t3.connection()?.environmentId;
    for (const [token, client] of this.clients)
      if (client.expiresAt <= now - renewableMs) this.clients.delete(token);
    // A suspended phone page misses heartbeats but keeps its token: it renews as the same window.
    // Rune also identifies concurrent registration and sends with a private per-window key.
    let client: WorkClient | null | undefined =
      typeof input.clientToken === "string" ? this.clients.get(input.clientToken) : null;
    if (
      client &&
      (client.device !== deviceKey(access) ||
        client.environmentId !== environmentId)
    )
      client = null;
    if (input.windowKey !== undefined) {
      const key = input.windowKey;
      if (typeof key !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key))
        throw new Error("Invalid Tot window identity.");
      const existing = [...this.clients.values()].find(candidate => candidate.windowKey === key &&
        candidate.device === deviceKey(access) && candidate.environmentId === environmentId);
      if (client && ((existing && existing !== client) || (client.windowKey && client.windowKey !== key)))
        throw new Error("The sending window changed.");
      client ??= existing;
    }
    if (!client) {
      for (const [token, lapsed] of [...this.clients].sort(
        (a, b) => a[1].expiresAt - b[1].expiresAt,
      ))
        if (this.clients.size >= 64 && lapsed.expiresAt <= now) this.clients.delete(token);
      if (this.clients.size >= 64) throw new Error("Too many active Tot clients.");
      client = {
        clientToken: randomUUID(),
        clientId: randomUUID(),
        bootId: this.bootId,
        device: deviceKey(access),
        environmentId,
        registeredAt: Date.now(),
        expiresAt: Date.now() + 30000,
        nativePreview: false,
        visible: false,
        open: false,
        projectId: null,
      };
      this.clients.set(client.clientToken, client);
    }
    if (typeof input.windowKey === "string") client.windowKey = input.windowKey;
    const projects = this.store.get("discovery");
    client.nativePreview = input.nativePreview === true;
    client.sharedBrowser = !client.nativePreview && input.sharedBrowser === true;
    client.browserClientId =
      client.nativePreview && typeof input.browserClientId === "string"
        ? input.browserClientId
        : undefined;
    client.pendingBrowserId = client.nativePreview ? pendingBrowserId : undefined;
    client.visible = input.visible === true;
    client.open = input.open === true;
    // Context only: a project on another computer may be current, but its files stay unavailable here.
    client.projectId =
      typeof input.projectId === "string" &&
      ((projects &&
        projects.environmentId === client.environmentId &&
        projects.projects.some((p) => p.id === input.projectId)) ||
        this.remoteProject(input.projectId))
        ? input.projectId
        : null;
    client.expiresAt = Date.now() + 30000;
    this.expire();
    return { clientToken: client.clientToken, clientId: client.clientId, bootId: this.bootId };
  }
  bind(workId: string, token: unknown, access: WorkClientAccess) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(workId ?? ""))
      throw new Error("A stable Tot message ID is required.");
    if (!token) return;
    const client = this.session(token, access),
      previous = this.store.get(`work-client:${workId}`);
    if (previous) return;
    this.store.set(`work-client:${workId}`, {
      clientId: client.clientId,
      nativePreview: client.nativePreview,
      browserClientId:
        client.browserClientId ??
        (client.nativePreview ? `disconnected:${client.clientId}` : undefined),
      ...(client.pendingBrowserId && {
        pendingBrowser: { id: client.pendingBrowserId, deviceId: client.device },
      }),
      bootId: this.bootId,
      environmentId: client.environmentId,
    });
  }
  /**
   * Binds one accepted request to its sender. A window token keeps that window's exact browser.
   * A native app without a Tot browser declares `clientBrowser: "none"`: like a PWA, its request
   * then uses the host's background browser, selected once on first use.
   */
  bindRequest(workId: string, input: Record<string, unknown>, access: WorkClientAccess) {
    if (input.clientBrowser !== undefined && input.clientBrowser !== "none")
      throw new Error("Invalid client browser declaration.");
    if (input.clientToken || input.clientBrowser !== "none")
      return this.bind(workId, input.clientToken, access);
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(workId ?? ""))
      throw new Error("A stable Tot message ID is required.");
    if (this.store.get(`work-client:${workId}`)) return;
    this.store.set(`work-client:${workId}`, {
      clientId: `browserless:${deviceKey(access)}`,
      nativePreview: false,
      bootId: this.bootId,
      environmentId: this.t3.connection()?.environmentId,
    });
  }
  clientFor(workId: string) {
    const binding = this.store.get(`work-client:${workId}`);
    return binding?.bootId === this.bootId
      ? [...this.clients.values()].find(
          (client) =>
            client.clientId === binding.clientId &&
            client.environmentId === binding.environmentId &&
            client.expiresAt > Date.now() &&
            client.environmentId === this.t3.connection()?.environmentId,
        )
      : null;
  }
  context(workId: string) {
    const client = this.clientFor(workId);
    return client
      ? {
          available: client.visible,
          workAreaOpen: client.open,
          projectId: client.projectId,
          nativePreview: client.nativePreview,
          clientId: client.clientId,
        }
      : {
          available: false,
          reason:
            "No live originating Tot client is associated with this request. Ask the user to send a new request in Tot. Do not open another app.",
        };
  }
  /** The exact connected computer that runs this assignment, or null when it is unresolved. */
  route(workId: string) {
    try {
      return workerClient(this.store, this.t3, workId);
    } catch {
      return null;
    }
  }
  /** A project listed only by a computer other than the primary connection. */
  remoteProject(projectId: string) {
    return [...(this.t3.roles?.remotes.values() ?? [])].some((client) =>
      client.catalog()?.projects.some((project) => project.id === projectId),
    );
  }
  records() {
    return this.store.get("work-area-actions", []);
  }
  expire() {
    const records = this.records();
    let changed = false;
    for (const record of records)
      if (
        record.status === "pending" &&
        (!this.valid(record) || !this.clientFor(record.workId)?.visible)
      ) {
        Object.assign(record, {
          status: "failed",
          error:
            "The originating Tot client/run became unavailable. This action will not be replayed.",
          observedAt: new Date().toISOString(),
        });
        changed = true;
      }
    if (changed) this.store.set("work-area-actions", records);
  }
  valid(record: WorkAreaRecord) {
    const work = workById(this.store, record.sourceWorkId ?? record.workId);
    return (
      record.bootId === this.bootId &&
      record.environmentId === this.t3.connection()?.environmentId &&
      // The Tot client is bound to the primary conversation; the worker may be on another computer.
      this.route(record.workId) !== null &&
      (record.sourceSessionId
        ? this.store.get(`work-source:${record.sourceWorkId ?? record.workId}`)?.sessionId ===
            record.sourceSessionId &&
          this.store.get(`work-source:${record.sourceWorkId ?? record.workId}`)?.epoch ===
            record.sourceEpoch
        : this.store.get(`work-environment:${record.workId}`) ===
          (record.sourceEnvironmentId ?? record.environmentId)) &&
      work?.run_id === record.coordinatorRunId &&
      active.has(work.status) &&
      !this.store.get(`stop:${record.workId}`) &&
      !this.store.get(`stopped-run:${record.coordinatorRunId}`) &&
      record.expiresAt > Date.now()
    );
  }
  async target(input: unknown): Promise<WorkAreaTarget> {
    if (
      !isRecord(input) ||
      typeof input.kind !== "string" ||
      ![
        "conversation",
        "removeProject",
        "worker",
        "assignment",
        "project",
        "file",
        "changelog",
        "preview",
        "coordinator",
      ].includes(input.kind)
    )
      throw new Error("Choose a supported Tot destination.");
    if (input.kind === "conversation") return { kind: "conversation" };
    if (input.kind === "assignment" || input.kind === "coordinator") {
      if (!id(input.workId)) throw new Error("Choose the exact accepted assignment.");
      const work = workById(this.store, input.workId);
      const route = work && this.route(work.id);
      if (!work || !route) throw new Error("This assignment is unavailable in this environment.");
      if (work.project_id !== "__workspace__") this.project(work.project_id, route.client);
      return { kind: input.kind, workId: work.id };
    }
    if (input.kind === "worker") {
      if (!id(input.threadId)) throw new Error("An existing thread identity is required.");
      const threadId = input.threadId;
      // A worker thread on another computer is named with that computer's environment.
      const client =
        input.environmentId === undefined
          ? this.t3
          : id(input.environmentId)
            ? environmentClient(this.t3, input.environmentId)
            : null;
      const environmentId = client?.connection()?.environmentId;
      if (!client || !environmentId)
        throw new Error("This worker belongs to another or unverified T3 environment.");
      const coordinator = this.store.all("coordinators").find((c) => c.thread_id === threadId);
      if (coordinator) {
        if (
          !this.store
            .all("work", "coordinator_id=?", coordinator.id)
            .some((work) => this.route(work.id))
        )
          throw new Error("This Tot conversation belongs to another environment.");
        return { kind: "conversation" };
      }
      const page = await client.call("t3_thread_read", {
        threadId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      });
      const thread = page.thread;
      this.project(thread.projectId, client);
      if (thread.threadId !== threadId) throw new Error("The requested thread identity changed.");
      const discovery = client.catalog();
      const runId = thread.activeRunId ?? thread.latestRunId;
      const run = page.recentRuns.find((run) => run.runId === runId);
      return {
        kind: "worker",
        threadId,
        agent: {
          threadId,
          ...(client === this.t3 ? {} : { environmentId }),
          title: thread.title?.slice(0, 160) ?? "Worker",
          projectId: thread.projectId,
          projectTitle:
            discovery?.projects.find((project) => project.id === thread.projectId)?.title ?? null,
          status: thread.status,
          runId,
          providerInstanceId: thread.providerInstanceId,
          model: thread.model,
          driverKind:
            discovery?.providers.find(
              (provider) => provider.providerInstanceId === thread.providerInstanceId,
            )?.driverKind ?? null,
          updatedAt: thread.updatedAt,
          startedAt: run?.startedAt ?? null,
          requestedAt: run?.requestedAt ?? null,
          parentThreadId: thread.parentThreadId,
          ownedByTot: this.store
            .all("work")
            .some((work) =>
              this.store
                .get(`workers:${work.id}`, [])
                .some(
                  (worker) =>
                    worker.threadId === threadId && worker.environmentId === environmentId,
                ),
            ),
        },
      };
    }
    const projectId = this.project(input.projectId);
    if (input.kind === "removeProject") return { kind: "removeProject", projectId };
    if (input.kind === "preview") {
      const url = browserUrl(input.url, this.origin);
      if (!/^https?:/.test(url)) throw new Error("Use an HTTP(S) preview URL.");
      return { kind: "preview", projectId, url };
    }
    let workspace: ChangeTarget = { kind: "checkout" };
    if (
      isRecord(input.workspace) &&
      input.workspace.kind === "thread" &&
      id(input.workspace.threadId)
    ) {
      const { thread } = await this.t3.call("t3_thread_read", {
        threadId: input.workspace.threadId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      });
      if (
        thread.projectId !== projectId ||
        thread.threadId !== input.workspace.threadId ||
        this.store.all("coordinators").some((c) => c.thread_id === thread.threadId)
      )
        throw new Error("This workspace is not a worker in the selected project.");
      workspace = { kind: "thread", threadId: thread.threadId };
    } else if (
      input.workspace != null &&
      (!isRecord(input.workspace) || input.workspace.kind !== "checkout")
    )
      throw new Error("Choose a checkout or thread workspace.");
    if (input.kind === "project") {
      if (input.view !== "files" && input.view !== "changes")
        throw new Error("Choose Files or Changes.");
      if (input.scope != null && input.scope !== "branch" && input.scope !== "working-tree")
        throw new Error("Choose a supported changes scope.");
      return {
        kind: "project",
        projectId,
        view: input.view,
        workspace,
        scope: input.scope ?? "working-tree",
      };
    }
    if (input.kind === "file") {
      if (
        !id(input.path) ||
        input.path.startsWith("/") ||
        input.path.split("/").includes("..") ||
        /[\0\\]/.test(input.path)
      )
        throw new Error("Use a relative project file path.");
      return { kind: "file", projectId, path: input.path, workspace };
    }
    return { kind: "changelog", projectId, workspace };
  }
  project(projectId: unknown, client: T3 = this.t3) {
    const discovery = client.catalog();
    const environmentId = client.connection()?.environmentId;
    if (
      !id(projectId) ||
      !discovery ||
      !environmentId ||
      discovery.environmentId !== environmentId ||
      !discovery.projects.some((p) => p.id === projectId)
    ) {
      // Files, Git, the changelog and previews read this host's checkouts and cannot reach another computer.
      if (client === this.t3 && id(projectId) && this.remoteProject(projectId))
        throw new Error(
          "This project is on another computer. Its files, Git changes and changelog are not available in Tot.",
        );
      throw new Error("This project is not authorized in the current environment.");
    }
    return projectId;
  }
  async open(input: CoordinatorBinding & { requestId: string; target: unknown }) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.requestId ?? ""))
      throw new Error("Use a stable 16-80 character action requestId.");
    const key = `${this.t3.connection()?.environmentId}:${input.requestId}`;
    if (this.opening.has(key))
      throw new Error("This action is being prepared. Read its receipt before retrying.");
    this.opening.add(key);
    try {
      const fingerprint = JSON.stringify({
        workId: input.workId,
        coordinatorRunId: input.coordinatorRunId,
        target: input.target,
      });
      this.expire();
      const previous = this.records().find(
        (record) =>
          record.environmentId === this.t3.connection()?.environmentId &&
          record.requestId === input.requestId,
      );
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new Error("This action identity belongs to different content.");
        return this.receipt(previous);
      }
      const authority = coordinatorSource(this.store, this.t3, input);
      if (input.sourceWorkId && input.sourceWorkId !== input.workId)
        throw new Error("UI actions must belong to the current request.");
      const client = this.clientFor(input.workId);
      if (!client?.visible)
        throw new Error(
          "The originating Tot client is unavailable or hidden. Send the request from the visible Tot app.",
        );
      const target = await this.target(input.target);
      if (target.kind === "preview" && !client.nativePreview)
        throw new Error(
          "This Tot client cannot show native previews. Send the request from Tot Desktop.",
        );
      const verified = await authority.verify();
      authority.assertCurrent();
      if (this.clientFor(input.workId) !== client || !client.visible)
        throw new Error("The originating Tot client disconnected.");
      const record: WorkAreaRecord = {
        requestId: input.requestId,
        fingerprint,
        workId: input.workId,
        sourceWorkId: input.sourceWorkId ?? input.workId,
        coordinatorRunId: input.coordinatorRunId,
        environmentId: this.t3.connection()?.environmentId,
        sourceEnvironmentId: verified.provenance.environmentId,
        sourceSessionId: this.store.get(`work-source:${input.sourceWorkId ?? input.workId}`)
          ?.sessionId,
        sourceEpoch: this.store.get(`work-source:${input.sourceWorkId ?? input.workId}`)?.epoch,
        clientId: client.clientId,
        bootId: this.bootId,
        target,
        status: "pending",
        createdAt: new Date().toISOString(),
        expiresAt: Date.now() + 30000,
      };
      this.store.set("work-area-actions", [...this.records().slice(-127), record]);
      return this.receipt(record);
    } finally {
      this.opening.delete(key);
    }
  }
  receipt(record: WorkAreaRecord) {
    if (record.status === "pending" && (!this.valid(record) || !this.clientFor(record.workId)))
      return {
        ...record,
        fingerprint: undefined,
        status: "failed",
        error: "The action expired or its originating client/run disconnected.",
      };
    return { ...record, fingerprint: undefined };
  }
  read(requestId: string | null) {
    this.expire();
    const record = this.records().find(
      (r) => r.requestId === requestId && r.environmentId === this.t3.connection()?.environmentId,
    );
    if (!record) throw new Error("This Tot action receipt is unavailable.");
    return this.receipt(record);
  }
  pending(token: unknown, access: WorkClientAccess) {
    this.expire();
    const client = this.session(token, access);
    return {
      requests: this.records()
        .filter(
          (record) =>
            record.clientId === client.clientId &&
            record.status === "pending" &&
            this.valid(record),
        )
        .map((record) => this.receipt(record)),
    };
  }
  check(input: { clientToken?: unknown; requestId?: unknown }, access: WorkClientAccess) {
    const client = this.session(input.clientToken, access),
      record = this.records().find(
        (r) =>
          r.requestId === input.requestId &&
          r.clientId === client.clientId &&
          r.environmentId === client.environmentId,
      );
    if (!record || !this.valid(record) || !client.visible)
      throw new Error(
        "This Tot action is stopped, stale, or no longer addressed to this visible app.",
      );
    return record;
  }
  acknowledge(
    input: {
      clientToken?: unknown;
      requestId?: unknown;
      status: string;
      surfaceId?: string;
      tabId?: string;
      error?: unknown;
    },
    access: WorkClientAccess,
  ) {
    const record = this.check(input, access);
    if (record.status !== "pending") return this.receipt(record);
    if (
      !["accepted", "failed"].includes(input.status) ||
      (input.status === "accepted" &&
        (!id(input.surfaceId) ||
          (record.target.kind === "preview" && !/^preview-\d+$/.test(input.tabId ?? ""))))
    )
      throw new Error("Acknowledge the actual local destination or report failure.");
    const records = this.records(),
      saved = records.find(
        (r) => r.requestId === record.requestId && r.environmentId === record.environmentId,
      );
    if (!saved) throw new Error("The acknowledged action is no longer available.");
    Object.assign(saved, {
      status: input.status,
      surfaceId: input.surfaceId ?? null,
      tabId: input.tabId ?? null,
      error:
        input.status === "failed"
          ? String(input.error ?? "Tot could not open this view.").slice(0, 500)
          : null,
      observedAt: new Date().toISOString(),
    });
    this.store.set("work-area-actions", records);
    return this.receipt(saved);
  }
  async activity(workId: string | null, options: ThreadWindowOptions = {}) {
    if (!workId) throw new Error("Choose the exact Tot activity assignment.");
    const work = workById(this.store, workId);
    if (
      isTotSource(this.store.get(`work-source:${workId}`)) ||
      this.store.get(`work-activity-provider-session:${workId}`)
    ) {
      const provider = this.t3.roles?.provider;
      if (!provider) throw new Error("The Tot activity backend is unavailable.");
      return provider.activity(workId, options);
    }
    const client = sourceClient(this.store, this.t3, work),
      environmentId = client.connection()?.environmentId;
    const coordinator = work && this.store.all("coordinators", "id=?", work.coordinator_id)[0];
    if (
      !work ||
      !environmentId ||
      this.store.get(`work-environment:${workId}`) !== environmentId ||
      coordinator?.thread_id !== work.thread_id
    )
      throw new Error("This Tot activity is unavailable in this environment.");
    if (!work.thread_id || !coordinator)
      throw new Error("The exact coordinator thread is unavailable.");
    const data = await readThreadWindow(client, work.thread_id, options);
    if (
      client.connection()?.environmentId !== environmentId ||
      data.thread.threadId !== coordinator.thread_id ||
      data.thread.projectId !== coordinator.project_id
    )
      throw new Error("The Tot coordinator binding changed.");
    const labels: Record<string, string> = {
      command_execution: "Command",
      file_change: "File change",
      dynamic_tool: "Tool activity",
      notification: "Runtime event",
      context_compaction: "Context compacted",
    };
    return {
      title: "Tot activity",
      status: data.thread.status,
      historyBefore: data.historyBefore,
      nextPosition: data.nextPosition,
      hasMore: data.hasMore,
      items: data.items
        .filter((item) => labels[item.type] && (!item.runId || item.runId === work.run_id))
        .map((item) => ({
          itemId: item.itemId,
          position: item.position,
          type: item.type,
          title: labels[item.type],
          status:
            typeof item.status === "string" && /^[a-zA-Z_-]{1,40}$/.test(item.status)
              ? item.status
              : null,
          createdAt:
            typeof item.createdAt === "string" && Number.isFinite(Date.parse(item.createdAt))
              ? new Date(item.createdAt).toISOString()
              : null,
        })),
    };
  }
}
