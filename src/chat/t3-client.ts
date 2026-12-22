import type { PullRequestActivity, PullRequestDetail } from "../../backend/packages/contracts/src/pullRequest.ts";
import { resolveProjectScripts } from "../../backend/packages/shared/src/projectScripts.ts";
import { timeHandoffRpc } from "../handoff-timing.ts";
import { MAX_PHOTO_BYTES } from "../photo-limits.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { ChatProjection, PublicChatMessage } from "./contracts.ts";
import type { ProjectPullRequestListInput, ProjectPullRequestListPage } from "./project-pull-requests.ts";
import type { PluginSessionRefresh } from "../shared/provider-plugins.ts";
import type {
  ManagedWorktreeCleanup,
  ManagedWorktreeCleanupReport,
} from "../shared/managed-worktree-cleanup.ts";
export type DiscoveredServers = {
  servers: {
    url: string;
    pid: number | null;
    terminal: { threadId: string; terminalId: string } | null;
  }[];
};
export type NativeMethods = ChatMethods & {
  "secrets.answerRequest": {
    input: { threadId: string; turnItemId: string; answer: { type: "decline" } | { type: "save"; secret: string } };
    output: unknown;
    event: never;
  };
  "server.voiceResearch": {
    input: { threadId: string; messageId: string; context: string; proof: string };
    output: { answer: string; sources: string[] };
    event: never;
  };
  "server.groupIntent": {
    input: { threadId: string; messageId: string; context: string; proof: string };
    output: unknown;
    event: never;
  };
  "server.generateVoiceOverview": {
    input: { threadId: string; callId: string; transcript: string; proof: string };
    output: unknown;
    event: never;
  };
  "orchestration.subscribeCommandOutput": {
    input: { threadId: string; itemId: string };
    output: void;
    event: { kind: "replace" | "append"; text: string; truncated: boolean; running: boolean };
  };
  "orchestration.mainPublicFacts": {
    input: { threadId: string; after: string | null };
    output: { threadId: string; messages: PublicChatMessage[]; next: string | null };
    event: never;
  };
  "orchestration.projectActivity": {
    input: { projectIds: string[]; from: string; before: string };
    output: {
      projectId: string;
      threadId: string;
      runId: string;
      title: string;
      status: string;
      requestedAt: string;
      startedAt: string | null;
      completedAt: string | null;
      count: number;
      summary: string | null;
    }[];
    event: never;
  };
  "pullRequests.reportState": {
    input: { reference: { projectId: string; host: string; repository: string; number: number }; state: "open" | "closed" | "merged" };
    output: void;
    event: never;
  };
  "pullRequests.detail": {
    input: { projectId: string; host: string; repository: string; number: number };
    output: PullRequestDetail;
    event: never;
  };
  "pullRequests.runAction": {
    input: {
      projectId: string;
      host: string;
      repository: string;
      number: number;
      action: "merge" | "ready" | "enable-auto-merge" | "disable-auto-merge";
      mergeMethod?: "merge" | "squash" | "rebase";
    };
    output: unknown;
    event: never;
  };
  "pullRequests.comment": {
    input: { projectId: string; host: string; repository: string; number: number; body: string };
    output: unknown;
    event: never;
  };
  "pullRequests.activity": {
    input: { projectId: string; host: string; repository: string; number: number };
    output: PullRequestActivity;
    event: never;
  };
  "pullRequests.list": {
    input: ProjectPullRequestListInput;
    output: ProjectPullRequestListPage;
    event: never;
  };
  subscribeDiscoveredLocalServers: {
    input: { configuredUrls?: string[] };
    output: void;
    event: DiscoveredServers;
  };
  "provider.auth.respond": {
    input: { instanceId: string; flowId: string; interactionId: string; response: { type: "credentials"; values: { code: string } } };
    output: ChatMethods["provider.auth.start"]["output"];
    event: never;
  };
  "provider.refreshPlugins": {
    input: { threadId: string; instanceId: string };
    output: PluginSessionRefresh;
    event: never;
  };
  "server.runStorageCleanup": {
    // `projectId` needs the totProjectStorageCleanup capability. Older servers ignore it and
    // sweep every project, so callers must check the descriptor first.
    input: { worktree: ManagedWorktreeCleanup } | { projectId: string; review?: { preview: boolean; paths: string[] } };
    output: ManagedWorktreeCleanupReport;
    event: never;
  };
};
import type { StoredPhoto } from "../shared/settings.ts";
type PendingRpc = {
  socket: WebSocket;
  tag: string;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
  onItem?: (item: unknown) => void;
  mutation: boolean;
};
type RpcFrame = {
  _tag: string;
  requestId: string;
  values?: unknown[];
  exit?: {
    _tag: string;
    value?: unknown;
    cause?: {
      _tag: string;
      error?: { _tag?: string; message?: unknown; detail?: unknown; reason?: unknown; rejectedBeforeCommit?: boolean };
    }[];
  };
};
type RequestOptions<E> = {
  onItem?: (item: E) => void;
  mutation?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
};
type ShellProjects = Extract<
  ChatMethods["orchestration.subscribeShell"]["event"],
  { kind: "snapshot" }
>["snapshot"]["projects"];
type ShellSnapshot = Extract<
  ChatMethods["orchestration.subscribeShell"]["event"],
  { kind: "snapshot" }
>["snapshot"];
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolvePhotoPath } from "../photos.ts";
import type { Store } from "../store.ts";

const run = promisify(execFile);
export const renewalLeadMs = 5 * 60_000;
// The coordinator and background readers share one persisted host credential.
const provisioning = new WeakMap<Store, Promise<void>>();
const scopes = [
  "orchestration:read",
  "diagnostics:read",
  "orchestration:operate",
  "settings:write",
  "providers:manage",
  "filesystem:read",
  "filesystem:write",
  "preview:operate",
  "terminal:read",
  "terminal:operate",
];
const digest = (bytes: string | NodeJS.ArrayBufferView<ArrayBufferLike> | NonSharedBuffer) =>
  createHash("sha256").update(bytes).digest("hex");

// Public T3 environment auth and Effect RPC framing. No private T3 storage access.
export class T3ChatClient {
  store;
  requests: Map<string, PendingRpc>;
  socket: WebSocket | null = null;
  connecting: Promise<void> | null = null;
  counter;
  closed;

  constructor(store: Store) {
    this.store = store;
    this.requests = new Map();
    this.counter = 0;
    this.closed = false;
  }
  runtime() {
    const runtime = this.store.get("chat-t3-runtime");
    const url = runtime?.endpoint && new URL(runtime.endpoint);
    if (
      !runtime?.environmentId ||
      !url ||
      url.hostname !== "127.0.0.1" ||
      url.protocol !== "http:" ||
      url.pathname !== "/"
    )
      throw new Error("Provision the isolated Tot chat backend first.");
    if (
      runtime.environmentId === this.store.get("connection")?.environmentId &&
      this.store.get("connection")?.owner !== "tot"
    )
      throw new Error("Tot chat and project workers must use different T3 environments.");
    return runtime;
  }
  async descriptor() {
    const runtime = this.runtime();
    const response = await fetch(runtime.endpoint + "/.well-known/t3/environment", {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const value = response.ok && (await response.json());
    if (value?.environmentId !== runtime.environmentId || value.orchestrationProtocolVersion !== 2)
      throw new Error("The dedicated Tot chat environment identity changed.");
    return value;
  }
  authorized(leadMs = 0) {
    const auth = this.store.get("chat-t3-auth");
    if (!auth) return false;
    const runtime = this.runtime();
    return Boolean(
      auth.environmentId === runtime.environmentId &&
      auth.endpoint === runtime.endpoint &&
      auth.expiresAt > Date.now() + leadMs &&
      scopes.every((scope) => auth.scopes.includes(scope)),
    );
  }
  async provisionAuthorization() {
    if (!this.authorized(renewalLeadMs)) {
      let pending = provisioning.get(this.store);
      if (!pending) {
        pending = this.exchangeAuthorization().finally(() => provisioning.delete(this.store));
        provisioning.set(this.store, pending);
      }
      await pending;
    }
    return this.view();
  }
  private async exchangeAuthorization() {
    const runtime = this.runtime();
    await this.descriptor();
    if (digest(await readFile(runtime.executable)) !== runtime.executableSha256)
      throw new Error("The Tot backend executable does not match its recorded digest.");
    const args = [
      "auth",
      "pairing",
      "create",
      "--base-dir",
      runtime.baseDir,
      "--ttl",
      "5m",
      "--label",
      "Tot chat backend",
      "--json",
      "--log-level",
      "error",
      ...scopes.flatMap((scope) => ["--scope", scope]),
    ];
    const { stdout } = await run(runtime.executable, args, { timeout: 15000, maxBuffer: 65536 });
    const grant = JSON.parse(stdout);
    if (
      !grant.credential ||
      !Array.isArray(grant.scopes) ||
      scopes.some((scope) => !grant.scopes.includes(scope)) ||
      grant.scopes.length !== scopes.length
    )
      throw new Error("The dedicated chat pairing grant has unexpected scopes.");
    const response = await fetch(runtime.endpoint + "/oauth/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: grant.credential,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        scope: scopes.join(" "),
        client_label: "Tot chat backend",
        client_device_type: "bot",
      }),
    });
    const result = response.ok && (await response.json());
    if (
      result?.token_type !== "Bearer" ||
      !result.access_token ||
      !(result.expires_in > 0) ||
      result.scope.split(" ").sort().join(" ") !== [...scopes].sort().join(" ")
    )
      throw new Error("The Tot chat backend did not authorize its exact chat scopes.");
    const current = this.runtime();
    if (current.environmentId !== runtime.environmentId || current.endpoint !== runtime.endpoint ||
        current.executableSha256 !== runtime.executableSha256 || current.baseDir !== runtime.baseDir)
      throw new Error("The Tot backend changed during authorization.");
    const auth = {
      environmentId: runtime.environmentId,
      endpoint: runtime.endpoint,
      accessToken: result.access_token,
      expiresAt: Date.now() + result.expires_in * 1000,
      grantId: grant.id,
    };
    this.store.transaction(() => {
      this.store.set("chat-t3-auth", { ...auth, scopes });
      const connection = this.store.get("connection");
      if (connection?.owner === "tot" && connection.environmentId === auth.environmentId &&
          connection.endpoint === auth.endpoint)
        this.store.set("worker-stream-auth", auth);
    });
  }
  async connect() {
    if (this.closed) throw new Error("The Tot chat connection is closed.");
    if (this.socket?.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }
  /** Exchange a one-use native pairing credential for the upstream browser session. */
  async browserSession(label = "Tot Code browser") {
    const runtime = this.runtime();
    await this.descriptor();
    if (digest(await readFile(runtime.executable)) !== runtime.executableSha256)
      throw new Error("The owned Tot runtime executable changed.");
    // Use T3's standard browser-client grant, just as its own pairing UI does.
    const { stdout } = await run(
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
        label,
        "--json",
        "--log-level",
        "error",
      ],
      { timeout: 15000, maxBuffer: 500000 },
    );
    const grant = JSON.parse(stdout);
    const response = await fetch(runtime.endpoint + "/api/auth/browser-session", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: grant.credential }),
    });
    const value = response.ok && (await response.json());
    if (!value?.authenticated || !response.headers.getSetCookie().length)
      throw new Error("Tot Code browser authorization failed.");
    return { cookies: response.headers.getSetCookie(), expiresAt: value.expiresAt };
  }
  /** Native simulator media uses fixed owned-backend routes, with no credential on the client. */
  async simulatorMedia(
    hostId: string,
    deviceId: string,
    kind: "stream" | "screenshot",
    signal: AbortSignal,
  ) {
    const runtime = this.runtime();
    const auth = this.store.get("chat-t3-auth");
    if (!auth || !this.authorized() || auth.endpoint !== runtime.endpoint)
      throw new Error("Authorize the Tot host before viewing the simulator.");
    const device = encodeURIComponent(deviceId);
    const path = kind === "stream"
      ? `/api/device-hub/vendor/serve-sim/helper/${device}/stream.mjpeg`
      : "/api/device-hub/vendor/serve-sim/api/screenshot";
    const url = new URL(path, auth.endpoint);
    url.searchParams.set("hostId", hostId);
    if (kind === "screenshot") {
      url.searchParams.set("device", deviceId);
      url.searchParams.set("format", "png");
    }
    return fetch(url, {
      method: kind === "screenshot" ? "POST" : "GET",
      redirect: "error",
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      signal,
    });
  }

  async *olderFindingMessages(threadId: string, assertCurrent: () => void) {
    const runtime = this.runtime();
    const auth = this.store.get("chat-t3-auth");
    if (!auth || !this.authorized() || auth.endpoint !== runtime.endpoint)
      throw new Error("Tot's saved conversation is unavailable.");
    const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}`;
    const signal = AbortSignal.timeout(5_000);
    const read = async <T>(suffix: string): Promise<T> => {
      assertCurrent();
      const response = await fetch(new URL(path + suffix, auth.endpoint), {
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          "x-t3-orchestration-protocol": "2",
        },
        redirect: "error",
        signal,
      });
      if (!response.ok)
        throw new Error(`Saved conversation history returned HTTP ${response.status}.`);
      const data: T = await response.json();
      assertCurrent();
      return data;
    };

    const snapshot = await read<{
      projection: Pick<ChatProjection, "thread" | "messages">;
      historyCursor: string | null;
    }>("/bounded?compactTurnItems=1");
    if (snapshot.projection.thread.id !== threadId)
      throw new Error("The findings thread changed.");
    yield snapshot.projection.messages;

    let cursor = snapshot.historyCursor;
    for (let page = 0; cursor && page < 4; page++) {
      const history = await read<{
        items: ChatProjection["visibleTurnItems"];
        nextCursor: string | null;
      }>(`/history?${new URLSearchParams({ cursor, view: "conversation" })}`);
      yield history.items.flatMap(({ sourceThreadId, item }) => {
        const createdAt = item.completedAt ?? item.updatedAt;
        if (sourceThreadId !== threadId || item.threadId !== threadId ||
            item.type !== "assistant_message" || item.status !== "completed" ||
            typeof item.messageId !== "string" || typeof item.text !== "string" ||
            typeof item.runId !== "string" || typeof createdAt !== "string")
          return [];
        return [{
          id: item.messageId,
          threadId,
          role: "assistant" as const,
          runId: item.runId,
          text: item.text,
          streaming: item.streaming === true,
          createdAt,
        }];
      });
      cursor = history.nextCursor === cursor ? null : history.nextCursor;
    }
  }

  async simulatorInput(hostId: string, deviceId: string) {
    const runtime = this.runtime();
    const auth = this.store.get("chat-t3-auth");
    if (!auth || !this.authorized() || auth.endpoint !== runtime.endpoint)
      throw new Error("Authorize the Tot host before controlling the simulator.");
    const response = await fetch(new URL("/api/auth/websocket-ticket", auth.endpoint), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const ticket = response.ok && (await response.json());
    if (!ticket?.ticket) throw new Error("The Tot host did not authorize simulator input.");
    const url = new URL("/api/device-hub/vendor/serve-sim/helper/ws", auth.endpoint);
    url.protocol = "ws:";
    url.search = new URLSearchParams({ hostId, device: deviceId, wsTicket: ticket.ticket }).toString();
    return new WebSocket(url);
  }

  async open() {
    await this.descriptor();
    // A suspended host can reconnect before its next scheduled recovery pass.
    if (!this.authorized()) {
      const saved = this.store.get("chat-t3-auth");
      const runtime = this.runtime();
      if (!saved || saved.environmentId !== runtime.environmentId || saved.endpoint !== runtime.endpoint)
        throw new Error("Authorize the dedicated Tot chat backend. Normal T3 project authorization is separate.");
      await this.provisionAuthorization();
    }
    const auth = this.store.get("chat-t3-auth");
    if (!auth) throw new Error("Authorize the dedicated Tot chat backend.");
    const response = await fetch(auth.endpoint + "/api/auth/websocket-ticket", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const ticket = response.ok && (await response.json());
    if (!ticket?.ticket)
      throw new Error("The dedicated Tot chat backend rejected its connection ticket.");
    if (this.closed) throw new Error("The Tot chat connection closed while authorizing.");
    const url = new URL("/ws", auth.endpoint);
    url.protocol = "ws:";
    url.searchParams.set("wsTicket", ticket.ticket);
    url.searchParams.set("orchestrationProtocol", "2");
    const socket = new WebSocket(url);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => {
        reject(new Error("The Tot chat backend did not open its stream."));
        socket.close();
      }, 15000);
      socket.addEventListener(
        "open",
        () => {
          opened = true;
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("The Tot chat connection failed."));
          socket.close();
        },
        { once: true },
      );
      socket.addEventListener("message", (event) => this.receive(event, socket));
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        if (!opened) reject(new Error("The Tot Chat stream closed before opening."));
        if (this.socket === socket) this.socket = null;
        for (const [id, request] of this.requests) {
          if (request.socket !== socket) continue;
          this.requests.delete(id);
          if (request.timer) clearTimeout(request.timer);
          request.reject(
            new Error(
              request.mutation
                ? "Chat command acceptance is uncertain. Reconcile its exact command/message IDs before retrying."
                : "The Tot chat stream disconnected.",
            ),
          );
        }
      });
    });
  }
  receive(event: MessageEvent<unknown>, socket = this.socket) {
    if (!socket || this.socket !== socket) return;
    try {
      // Native projections have their own bounds. Do not disconnect every worker and
      // command receipt when a valid conversation history grows beyond a client-only cap.
      if (typeof event.data !== "string") throw new Error("Invalid Tot chat frame.");
      const frame = JSON.parse(event.data) as RpcFrame;
      if (frame._tag === "Ping") {
        socket.send(JSON.stringify({ _tag: "Pong" }));
        return;
      }
      const request = this.requests.get(String(frame.requestId));
      if (!request || request.socket !== socket) return;
      if (frame._tag === "Chunk" && Array.isArray(frame.values)) {
        try {
          for (const item of frame.values) request.onItem?.(item);
        } catch (error) {
          // A failed observer belongs to its subscription, not the shared V2 connection.
          this.requests.delete(String(frame.requestId));
          if (request.timer) clearTimeout(request.timer);
          request.reject(error);
          socket.send(JSON.stringify({ _tag: "Interrupt", requestId: frame.requestId }));
        }
        socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
      } else if (frame._tag === "Exit") {
        this.requests.delete(String(frame.requestId));
        if (request.timer) clearTimeout(request.timer);
        if (frame.exit?._tag === "Success") request.resolve(frame.exit.value);
        else {
          const failure = frame.exit?.cause?.find?.(
            (reason: { _tag: string }) => reason._tag === "Fail",
          )?.error;
          const message = String(
            failure?.message ??
              failure?.detail ??
              failure?.reason ??
              `The Tot chat backend rejected ${request.tag}. Reconcile its saved command before retrying.`,
          )
            .split(/\r?\n/)[0]
            .replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+/gi, "[redacted]")
            .slice(0, 1000);
          request.reject(Object.assign(new Error(message), {
            publicTag: failure?._tag,
            ...(failure?.rejectedBeforeCommit === true ? { rejectedBeforeCommit: true } : {}),
          }));
        }
      }
    } catch {
      socket.close();
    }
  }
  request<K extends keyof NativeMethods>(
    tag: K,
    payload: NativeMethods[K]["input"],
    options: RequestOptions<NativeMethods[K]["event"]> = {},
  ): Promise<NativeMethods[K]["output"]> {
    if (options.onItem) return this.requestUntimed(tag, payload, options);
    const identity = payload as { threadId?: string; runId?: string };
    return timeHandoffRpc(
      this.store,
      `chat-rpc.${tag}`,
      {
        ...(typeof identity.threadId === "string" ? { threadId: identity.threadId } : {}),
        ...(typeof identity.runId === "string" ? { runId: identity.runId } : {}),
      },
      () => this.requestUntimed(tag, payload, options),
    );
  }
  async requestUntimed<K extends keyof NativeMethods>(
    tag: K,
    payload: NativeMethods[K]["input"],
    {
      onItem,
      mutation = false,
      timeoutMs = 30000,
      signal,
    }: RequestOptions<NativeMethods[K]["event"]> = {},
  ): Promise<NativeMethods[K]["output"]> {
    signal?.throwIfAborted();
    await this.connect();
    signal?.throwIfAborted();
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN)
      throw new Error("The Tot chat stream disconnected before the request was sent.");
    const id = String(++this.counter);
    const abort = () => {
      const pending = this.requests.get(id);
      if (!pending) return;
      this.requests.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(signal?.reason ?? new Error("Request cancelled."));
      if (socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
        } catch {
          /* Socket closed. */
        }
      }
    };
    return new Promise<NativeMethods[K]["output"]>((resolve, reject) => {
      const timer = onItem
        ? null
        : setTimeout(() => {
            this.requests.delete(id);
            reject(
              new Error(
                mutation
                  ? "Chat command acceptance timed out. Reconcile its exact command/message IDs; do not resend."
                  : "The Tot chat request timed out.",
              ),
            );
            // Release the server-side RPC fiber too. A mutation's acceptance remains unknown.
            if (socket.readyState === WebSocket.OPEN)
              try {
                socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
              } catch {
                /* The socket is already closing. */
              }
          }, timeoutMs);
      this.requests.set(id, {
        socket,
        tag,
        resolve: (value) => resolve(value as NativeMethods[K]["output"]),
        reject,
        timer,
        onItem: onItem ? (item) => onItem(item as NativeMethods[K]["event"]) : undefined,
        mutation,
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
      } catch (error) {
        if (timer) clearTimeout(timer);
        this.requests.delete(id);
        reject(error);
      }
    }).finally(() => signal?.removeEventListener("abort", abort));
  }
  async config() {
    const config = await this.request("server.getConfig", {});
    if (config.environment?.environmentId !== this.runtime().environmentId)
      throw new Error("The chat catalog belongs to a different backend environment.");
    return {
      ...config,
      providers: config.providers.map((provider) => {
        if (!provider) throw new Error("The Tot chat provider catalog is incomplete.");
        return provider;
      }),
    };
  }
  async previewScripts(project: ShellProjects[number]) {
    const { settings } = await this.config();
    return resolveProjectScripts(
      {
        defaultProjectScripts: settings.defaultProjectScripts ?? [],
        projectScriptOverrides: settings.projectScriptOverrides ?? {},
        projectSettingsOverrides: settings.projectSettingsOverrides ?? {},
        projectSettingsFolded: settings.projectSettingsFolded,
      },
      project,
    );
  }
  async projectSnapshot(): Promise<ShellProjects> {
    // Projects only: the thread inventory is the slow part of a snapshot on a long-used host.
    return (await this.shellSnapshot(undefined, 15000, { projectsOnly: true })).projects;
  }
  async shellSnapshot(
    projectSnapshot?: { projectId: string; leadThreadId: string },
    timeoutMs = 15000,
    options: { projectsOnly?: true } = {},
  ) {
    // Take just the initial frame on the existing authenticated RPC connection.
    const subscription = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<ShellSnapshot>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Tot Chat did not provide its project snapshot.")), timeoutMs);
        void this.request("orchestration.subscribeShell", projectSnapshot ? { projectSnapshot } : options, {
          signal: subscription.signal,
          onItem: (item) => {
            if (item.kind === "snapshot" && item.resolvedRepositoryIdentityRoots === undefined) resolve(item.snapshot);
          },
        }).then(() => reject(new Error("Tot Chat ended the stream without a project snapshot.")), reject);
      });
    } finally {
      clearTimeout(timer);
      subscription.abort();
    }
  }
  async readImageAttachment(
    image: Pick<StoredPhoto, "id" | "name" | "mimeType" | "sizeBytes">,
    environmentId: string,
  ) {
    const { id, name, mimeType, sizeBytes } = image;
    if (
      !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mimeType) ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes <= 0 ||
      sizeBytes > MAX_PHOTO_BYTES
    )
      throw new Error("Unsupported image attachment.");
    return this.readThreadAttachment({ id, name, mimeType, sizeBytes, type: "image" }, environmentId);
  }

  async readThreadAttachment(
    attachment: Pick<StoredPhoto, "id" | "name" | "mimeType" | "sizeBytes"> & { type: "image" | "file" },
    environmentId: string,
  ) {
    const { id, name, mimeType, sizeBytes, type } = attachment;
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 ||
      sizeBytes > (type === "image" ? MAX_PHOTO_BYTES : 50 * 1024 * 1024))
      throw new Error("This attachment exceeds the download limit.");
    const runtime = this.runtime();
    if (runtime.environmentId !== environmentId)
      throw new Error("The Tot Chat environment for this attachment is unavailable.");
    const { relativeUrl } = await this.request("assets.createUrl", {
      resource: {
        _tag: "attachment",
        attachmentId: id,
        fileName: name,
        mimeType,
        disposition: type === "image" ? "inline" : "attachment",
      },
    });
    const url = new URL(relativeUrl, runtime.endpoint);
    if (this.runtime().environmentId !== environmentId || url.origin !== runtime.endpoint || !url.pathname.startsWith("/api/assets/"))
      throw new Error("The Tot Chat attachment address changed origin.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok || !response.body || (type === "image" && response.headers.get("content-type")?.split(";", 1)[0] !== mimeType))
      throw new Error("The attachment could not be loaded.");
    const bytes = Buffer.alloc(sizeBytes);
    let offset = 0;
    const body = response.body.getReader();
    try {
      while (true) {
        const chunk = await body.read();
        if (chunk.done) break;
        if (offset + chunk.value.length > sizeBytes) {
          await body.cancel();
          throw new Error("The attachment has an unexpected size.");
        }
        bytes.set(chunk.value, offset);
        offset += chunk.value.length;
      }
    } finally {
      body.releaseLock();
    }
    if (offset !== sizeBytes) throw new Error("The attachment has an unexpected size.");
    return { bytes, mimeType: type === "image" ? mimeType : "application/octet-stream" };
  }

  async readVisualAttachment(attachmentId: string, environmentId: string) {
    const runtime = this.runtime();
    if (runtime.environmentId !== environmentId || !/^[a-z0-9_-]{1,120}-html$/i.test(attachmentId))
      throw new Error("The environment for this visualization is unavailable.");
    const { relativeUrl } = await this.request("assets.createUrl", {
      resource: {
        _tag: "attachment",
        attachmentId,
        fileName: "visual.html",
        mimeType: "text/html",
        disposition: "inline",
      },
    });
    const url = new URL(relativeUrl, runtime.endpoint);
    if (url.origin !== runtime.endpoint || !url.pathname.startsWith("/api/assets/"))
      throw new Error("The visualization address changed origin.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0] !== "text/html")
      throw new Error("The published visualization could not be loaded.");
    return response.text();
  }
  async upload(photo: StoredPhoto, sessionId: string, assertCurrent = () => {}, recipient?: string) {
    assertCurrent();
    const { endpoint, environmentId } = this.runtime();
    const current = () => {
      assertCurrent();
      const runtime = this.runtime();
      if (runtime.environmentId !== environmentId || runtime.endpoint !== endpoint)
        throw new Error("The Tot Chat attachment upload environment changed.");
    };
    const key = `chat-upload:${sessionId}:${photo.id}${recipient ? ":" + recipient : ""}` as const;
    let saved = this.store.get(key);
    if (!saved || (saved.phase !== "uploaded" && new Date(saved.expiresAt).getTime() <= Date.now())) {
      const upload = await this.request(
        "attachments.createUploadUrl",
        {
          type: photo.type === "file" ? "file" : "image",
          name: photo.name,
          mimeType: photo.mimeType,
          sizeBytes: photo.sizeBytes,
        } as ChatMethods["attachments.createUploadUrl"]["input"],
        { mutation: true },
      );
      current();
      const url = new URL(upload.relativeUrl, endpoint);
      if (
        !upload.relativeUrl.startsWith("/") ||
        url.origin !== endpoint ||
        !upload.attachmentId
      )
        throw new Error("The Tot Chat upload address changed origin.");
      saved = {
        attachmentId: upload.attachmentId,
        relativeUrl: upload.relativeUrl,
        expiresAt: upload.expiresAt,
        phase: "prepared",
      };
      this.store.set(key, saved);
    }
    if (saved.phase !== "uploaded") {
      const bytes = await readFile(resolvePhotoPath(this.store, photo.path));
      current();
      const auth = this.store.get("chat-t3-auth");
      if (!auth) throw new Error("Authorize the dedicated Tot chat backend.");
      const response = await fetch(new URL(saved.relativeUrl, endpoint), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(300000),
        headers: { Authorization: `Bearer ${auth.accessToken}`, "content-type": photo.mimeType },
        body: bytes,
      });
      if (!response.ok)
        throw new Error(
          "The Tot Chat attachment upload was not acknowledged. Its saved upload identity and draft are retained.",
        );
      current();
      this.store.set(key, { ...saved, phase: "uploaded" });
    }
    return {
      type: photo.type === "file" ? "file" : "image",
      id: saved.attachmentId,
      name: photo.name,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
    };
  }
  view() {
    // Setup saves the runtime record before the backend reports its environment.
    let runtime;
    try {
      runtime = this.runtime();
    } catch {
      return null;
    }
    const auth = this.store.get("chat-t3-auth");
    return {
      environmentId: runtime.environmentId,
      endpoint: runtime.endpoint,
      version: runtime.version,
      authorized: this.authorized(),
      expiresAt: auth?.expiresAt ?? null,
      streaming: this.socket?.readyState === WebSocket.OPEN,
    };
  }
  close() {
    this.closed = true;
    this.socket?.close();
  }
}
