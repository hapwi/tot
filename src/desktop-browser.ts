import { terminalRunStatuses } from "./shared/live-thread.ts";
import { isHostPreviewAddress } from "./chat/agent-terminals.ts";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { T3 } from "./t3.ts";
import type { Store } from "./store.ts";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { WorkClientAccess } from "./shared/work-area.ts";
import { isRecord } from "./shared/json.ts";
import { desktopBrowserKey, type DesktopBrowserKey } from "./shared/browser-transport.ts";
import { BrowserSockets, socketSink, type BrowserSink } from "./browser-sockets.ts";
import type { WebSocket } from "ws";
import type { BrowserTabRequest, NativeBrowserAction } from "./shared/browser-tab-management.ts";
import { DEVICE_PRESETS, validViewport } from "./shared/browser-viewport.ts";
import { browserScreenshotDirectory } from "./artifacts.ts";

class BrowserTabRejected extends Error {}
class MissingObservation extends Error {}
export class BrowserHeldByUser extends Error {}
export class BrowserActionUnavailable extends Error {}

type NativeResult = Awaited<ReturnType<T3["rpc"]>>;
type Tab = DesktopBrowserKey & {
  clientId: string;
  localTabId?: string;
  attached?: boolean;
  closed?: boolean;
  failure?: string;
  claimed?: boolean;
  pendingRelease?: string;
  agentCreated?: boolean;
  creatorThreadId?: string;
  ownerId?: string;
  claimPending?: boolean;
  workerProject?: string;
  keepOpen?: boolean;
  borrowed?: { scopeId: string; control: boolean };
  controlledBy?: "tot" | "you" | null;
  controlRevision?: number;
  observationRequired?: boolean;
};
type ResumeBrowserOwner = (ownerId: string) => boolean;
type BrowserDiscovery = { scopeId: string; assertCurrent: () => void; workerProject?: string; projectLead?: string };
type Client = { id: string; device: string; response?: BrowserSink; label: string; engine?: "rune-webkit" | "rune-chromium"; hosting?: true };
const NATIVE_ACTIONS: Readonly<Record<string, NativeBrowserAction | undefined>> = Object.freeze({
  preview_status: "status", preview_navigate: "navigate", preview_snapshot: "snapshot",
  preview_wait_for: "wait_for", preview_click: "click", preview_type: "type",
  preview_press: "press", preview_scroll: "scroll", preview_select: "select",
});
function nativeViewport(args: Record<string, unknown>) {
  const { mode, preset, orientation, width, height } = args;
  if (Object.keys(args).some((key) => !["mode", "preset", "orientation", "width", "height", "timeoutMs"].includes(key)))
    throw new Error("Unsupported viewport field.");
  if (mode === "fill" && preset === undefined && orientation === undefined && width === undefined && height === undefined)
    return { _tag: "fill" } as const;
  if (mode === "freeform" && preset === undefined && orientation === undefined &&
      typeof width === "number" && typeof height === "number" && validViewport(width, height))
    return { _tag: "freeform", width, height } as const;
  if (mode === "preset" && width === undefined && height === undefined &&
      (orientation === undefined || orientation === "portrait" || orientation === "landscape")) {
    const selected = DEVICE_PRESETS.find((item) => item.id === preset);
    if (selected) {
      const swap = orientation === "landscape" ? selected.height > selected.width :
        orientation === "portrait" && selected.width > selected.height;
      return {
        _tag: "preset", presetId: selected.id,
        width: swap ? selected.height : selected.width, height: swap ? selected.width : selected.height,
      } as const;
    }
  }
  throw new Error("Invalid browser viewport.");
}
const DEVICE_TAB_LIMIT = 128;
const SETTLED_TAB_CLEANUP_MS = 12000;
/** Application-level liveness, so a device notices a path the host already dropped. */
const SOCKET_HEARTBEAT_MS = 15000;
function ready(socket: WebSocket) {
  socket.send(JSON.stringify({ type: "ready", heartbeatMs: SOCKET_HEARTBEAT_MS }));
  const heartbeat = setInterval(() => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "heartbeat" }));
  }, SOCKET_HEARTBEAT_MS);
  heartbeat.unref();
  socket.once("close", () => clearInterval(heartbeat));
}
const device = (access: WorkClientAccess) => access.device?.deviceId ?? "local";
const identity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length < 500;
const result = (value: Record<string, unknown>) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});
function observeBrowserControl(tab: Tab, value: Record<string, unknown>) {
  const { controlledBy, controlRevision } = value;
  if ((controlledBy !== "tot" && controlledBy !== "you" && controlledBy !== null) ||
      typeof controlRevision !== "number" || !Number.isSafeInteger(controlRevision) ||
      controlRevision <= (tab.controlRevision ?? -1)) return;
  tab.controlledBy = controlledBy;
  tab.controlRevision = controlRevision;
  tab.observationRequired = controlledBy === "tot" && value.returnedToTot === true;
}
type ControlStatus = Pick<Tab, "controlledBy" | "observationRequired" | "attached">;
function controlStatus(tab?: ControlStatus) {
  return {
    ...(tab?.controlledBy !== undefined && { controlledBy: tab.controlledBy }),
    ...(tab?.controlledBy === "you" && {
      controlNote: "The user is using this tab. Wait for Hand back and keep this tab ID.",
    }),
    ...(tab?.observationRequired && {
      observationRequired: true,
      controlNote: "The user handed back this tab. Take a fresh snapshot before continuing.",
    }),
  };
}
function tabSite(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // Omit local addresses and private page content from inventory.
  }
  return "local or blank page";
}
type PageStatus = { navStatus?: { _tag?: string; url?: string } };
const address = (page: PageStatus) => page.navStatus?.url;
function sameAddress(page: PageStatus | undefined, url: unknown) {
  const current = page && address(page);
  return typeof url === "string" && current &&
    URL.canParse(current) && URL.canParse(url) && new URL(current).href === new URL(url).href;
}

function alreadyOnPage(page: PageStatus | undefined, url: unknown) {
  return page?.navStatus?._tag !== "LoadFailed" && sameAddress(page, url);
}

/** Prefer the exact page, then another page of this task on the same web origin. */
function matchingPage<T extends PageStatus>(pages: readonly T[], url: unknown) {
  if (typeof url !== "string") return;
  const site = tabSite(url);
  if (site === "local or blank page") return;
  return (
    pages.findLast((page) => sameAddress(page, url)) ??
    pages.findLast((page) => tabSite(address(page) ?? "") === site)
  );
}
function snapshotTimedOut(value: NativeResult) {
  const matches = (data: unknown) => {
    const error = isRecord(data) && isRecord(data.error) ? data.error : data;
    return isRecord(error) && error._tag === "PreviewAutomationTimeoutError" && error.operation === "snapshot";
  };
  if (matches(value.structuredContent)) return true;
  return value.isError && value.content?.some((block) => {
    if (block.type !== "text" || typeof block.text !== "string") return false;
    if (/^Preview automation snapshot timed out after [0-9]+ms\./.test(block.text)) return true;
    try {
      return matches(JSON.parse(block.text));
    } catch {
      return false;
    }
  });
}

const unavailable = (value: NativeResult) => {
  if (value.isError) return false;
  if (isRecord(value.structuredContent)) return value.structuredContent.available === false;
  for (const block of value.content ?? []) {
    if (block.type !== "text" || typeof block.text !== "string") continue;
    try {
      const status: unknown = JSON.parse(block.text);
      if (isRecord(status) && status.available === false) return true;
    } catch {
      /* Non-status content is returned unchanged. */
    }
  }
  return false;
};

/** Routes Tot's native CDP relay only to the desktop which owns a tab. */
export class DesktopBrowsers {
  store: Store;
  chat: T3ChatCoordinator;
  clients = new Map<string, Client>();
  tabs = new Map<string, Tab>();
  runtime?: BrowserSink;
  sockets = new BrowserSockets();
  private claims = new Set<string>();
  private opening = new Map<string, Promise<void>>();
  private workerTabCleanup = new Map<string, ReturnType<typeof setTimeout>>();
  private hostOwners: Map<string, string>;
  private managementRequests = new Map<
    string,
    {
      clientId: string;
      channel: BrowserSink;
      finish: (value: unknown) => void;
      cancel: () => void;
    }
  >();
  private tabReferences = new Map<
    string,
    {
      clientId: string | null;
      hostThreadId?: string;
      threadId: string;
      channel?: BrowserSink;
      runtime: BrowserSink | undefined;
      localTabId: string;
      url: string;
      expiresAt: number;
      scopeId: string;
    }
  >();
  waiting = new Map<
    string,
    {
      promise: Promise<void>;
      resolve: () => void;
      reject: (error: Error) => void;
      requested: boolean;
    }
  >();
  private readonly hostHasDesktop: boolean;
  constructor(store: Store, chat: T3ChatCoordinator, hostHasDesktop = false) {
    this.store = store;
    this.chat = chat;
    this.hostHasDesktop = hostHasDesktop;
    this.hostOwners = new Map(
      Object.entries(store.get<Record<string, string>>("browser-host-task-owners", {})),
    );
    for (const tab of store.get<Tab[]>("desktop-browser-tabs", []))
      this.tabs.set(desktopBrowserKey(tab), {
        ...tab,
        claimed: tab.claimed ?? true,
        attached: false,
      });
  }
  ownsCreatedTab(clientId: string | null, threadId: string, tabId: string, ownerId: string) {
    return this.createdTabOwner(clientId, threadId, tabId) === ownerId;
  }
  private createdTabOwner(clientId: string | null, threadId: string, tabId: string) {
    const key = desktopBrowserKey({ threadId, tabId });
    if (!clientId) return this.hostOwners.get(key);
    const tab = this.tabs.get(key);
    return (
      tab?.clientId === clientId &&
      tab.agentCreated === true &&
      tab.claimed === true &&
      !tab.closed &&
      !tab.claimPending &&
      !tab.pendingRelease
    ) ? tab.ownerId ?? tab.threadId : undefined;
  }
  resumeTab(
    clientId: string | null, threadId: string, tabId: string, ownerId: string,
    canResume: ResumeBrowserOwner,
  ) {
    const key = desktopBrowserKey({ threadId, tabId });
    const previous = this.createdTabOwner(clientId, threadId, tabId);
    if (!previous || previous === ownerId || !canResume(previous)) return false;
    if (clientId) {
      const tab = this.tabs.get(key)!;
      if (tab.controlledBy === "you") return false;
      tab.ownerId = ownerId;
      this.save();
    } else {
      this.hostOwners.set(key, ownerId);
      this.store.set("browser-host-task-owners", Object.fromEntries(this.hostOwners));
    }
    return true;
  }
  /** Existing tab ownership survives a new input or host restart, including while its device is offline. */
  workerTabClient(threadId: string, tabId?: string) {
    const clients = new Set<string>();
    for (const tab of this.tabs.values()) {
      if (
        tab.threadId === threadId &&
        (!tabId || tab.tabId === tabId) &&
        tab.claimed &&
        !tab.closed &&
        !tab.pendingRelease &&
        !tab.claimPending
      )
        clients.add(tab.clientId);
    }
    if (clients.size > 1)
      throw new Error(
        "This worker has tabs on several computers. Select the exact tabId to continue.",
      );
    return clients.values().next().value;
  }
  // Derive supervision from the host, never a thread name, shared project or tool argument.
  private async supervisedThreads(threadId: string) {
    const owned = new Set<string>();
    if (!this.chat.rpc.shellSnapshot) return owned;
    const snapshot = await this.chat.rpc.shellSnapshot(undefined, 2500).catch(() => null);
    if (!snapshot) return owned;
    const children = new Map<string, string[]>();
    const main = this.chat.session?.()?.threadId === threadId;
    const ownerOf = main ? this.chat.actAs?.threadOwnerLookup() : undefined;
    for (const thread of snapshot.threads) {
      if (thread.deletedAt || thread.id === threadId) continue;
      const parent = ownerOf?.(thread.id)
        ? threadId
        : thread.lineage?.relationshipToParent === "subagent" && thread.lineage.parentThreadId;
      if (!parent) continue;
      const group = children.get(parent) ?? [];
      group.push(thread.id);
      children.set(parent, group);
    }
    const queue = [threadId];
    for (const parent of queue) {
      for (const id of children.get(parent) ?? []) {
        if (owned.has(id)) continue;
        owned.add(id);
        queue.push(id);
      }
    }
    return owned;
  }
  private browserThreads() {
    const owners = new Set<string>();
    for (const tab of this.tabs.values()) if (!tab.closed && tab.claimed) owners.add(tab.threadId);
    for (const key of this.hostOwners.keys()) owners.add(JSON.parse(key)[0]);
    return [...owners];
  }
  // Only server pages created by this process are eligible. A pre-existing
  // host session cannot be inferred to be disposable from its URL or owner.
  private temporaryHostTabs = new Set<string>();
  cleanupThreads() {
    const owners = new Set(this.workerTabCleanup.keys());
    for (const tab of this.tabs.values())
      if (tab.claimed && !tab.closed && ((tab.agentCreated && !tab.keepOpen) || tab.borrowed))
        owners.add(tab.threadId);
    for (const key of this.temporaryHostTabs) owners.add(JSON.parse(key)[0]);
    return owners;
  }
  workerActivity(threadId: string, projectId: string, finished: boolean) {
    const pending = this.workerTabCleanup.get(threadId);
    if (!finished) {
      clearTimeout(pending);
      this.workerTabCleanup.delete(threadId);
      return;
    }
    if (pending) return;
    const timer = setTimeout(() => {
      void this.cleanWorkerTabs(threadId, projectId, timer).catch(() => {
        // No verified projection means no cleanup. Reconcile on the next shell update.
      }).finally(() => {
        if (this.workerTabCleanup.get(threadId) === timer) this.workerTabCleanup.delete(threadId);
      });
    }, SETTLED_TAB_CLEANUP_MS).unref();
    this.workerTabCleanup.set(threadId, timer);
  }
  private async cleanWorkerTabs(threadId: string, projectId: string, timer: ReturnType<typeof setTimeout>) {
    const current = () => {
      if (this.workerTabCleanup.get(threadId) !== timer)
        throw new BrowserTabRejected("The browser owner resumed work.");
    };
    const eligible = (tab: Tab) => tab.threadId === threadId &&
      (!tab.workerProject || tab.workerProject === projectId) && tab.claimed && !tab.closed &&
      !tab.pendingRelease && !tab.claimPending && tab.localTabId && tab.controlledBy !== "you" &&
      !tab.observationRequired && !this.claims.has(JSON.stringify([tab.clientId, tab.localTabId])) &&
      (tab.borrowed || (tab.agentCreated && !tab.keepOpen));
    const candidates = [...this.tabs.values()].filter(eligible);
    const host = [...this.temporaryHostTabs].filter(key => JSON.parse(key)[0] === threadId);
    if (!candidates.length && !host.length) return;
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId });
    current();
    if (projection.thread.id !== threadId || projection.thread.projectId !== projectId ||
        !projection.runs.length || projection.runs.some(run => !terminalRunStatuses.has(run.status)) ||
        projection.runtimeRequests.some(request => request.status === "pending")) return;
    const finished = (ownerId?: string) => {
      if (!ownerId || ownerId === threadId) return true;
      const work = this.store.all("work", "id=?", ownerId)[0];
      const retained = this.store.get(`chat-retained-request:${ownerId}`);
      return !!work && terminalRunStatuses.has(work.status) &&
        retained?.status !== "pending" && retained?.status !== "blocked";
    };
    await Promise.allSettled([
      ...candidates.map(tab => this.serializeOpen(JSON.stringify([tab.clientId, threadId]), async () => {
        const owner = tab.ownerId;
        const check = () => {
          current();
          if (this.tabs.get(desktopBrowserKey(tab)) !== tab || !eligible(tab) ||
              tab.ownerId !== owner || !finished(owner))
            throw new BrowserTabRejected("The browser page is no longer idle.");
        };
        if (!this.clients.get(tab.clientId)?.response) return;
        await this.manage(tab.clientId, threadId, tab.borrowed ? "preview_release" : "preview_close",
          { tabId: tab.tabId }, check, "idle", owner);
      })),
      ...host.map(key => this.serializeOpen(JSON.stringify([null, threadId]), async () => {
        const owner = this.hostOwners.get(key);
        const check = () => {
          current();
          if (!owner || !this.temporaryHostTabs.has(key) || this.hostOwners.get(key) !== owner || !finished(owner))
            throw new BrowserTabRejected("The host page is no longer idle.");
        };
        await this.manage(null, threadId, "preview_close", { tabId: JSON.parse(key)[1] }, check, "idle", owner);
      })),
    ]);
  }
  save() {
    this.store.set(
      "desktop-browser-tabs",
      [...this.tabs.values()].map(
        ({ attached: _attached, failure: _failure, claimPending: _claimPending,
          controlledBy: _controller, controlRevision: _revision, observationRequired: _observation, ...tab }) => tab,
      ),
    );
  }
  register(input: Record<string, unknown>, access: WorkClientAccess, hostControls = false) {
    if (input.hosting === true && (!hostControls || access.device))
      throw new Error(
        "Only the local hosting app can register its browser as the Tot host browser.",
      );
    if (typeof input.instanceId !== "string" || !/^[a-f0-9-]{36}$/.test(input.instanceId))
      throw new Error("Invalid desktop browser identity.");
    const id = createHash("sha256")
      .update(`${device(access)}:${input.instanceId}`)
      .digest("hex");
    let client = this.clients.get(id);
    const engine = input.engine === "rune-webkit" || input.engine === "rune-chromium"
      ? input.engine
      : undefined;
    if (client && client.engine !== engine)
      throw new Error("The desktop browser registration changed engines.");
    if (!client) {
      if (this.clients.size >= 64) throw new Error("Too many browser clients.");
      client = {
        id,
        device: device(access),
        label: typeof input.label === "string" ? input.label.slice(0, 80) : "This computer",
        engine,
      };
      this.clients.set(id, client);
    }
    if (input.hosting === true) client.hosting = true;
    return { clientId: id };
  }
  /**
   * Select once for a web/PWA request; explicit desktop requests never use this fallback.
   * `hostOnly` (the native app) never borrows another computer's browser: it uses the registered
   * hosting browser, or the host's own browser profile on a standalone host. An app-owned host
   * may be accepting phone requests before its desktop has registered for the first time.
   */
  backgroundClientId(hostOnly = false) {
    const host = this.store.get<string>("desktop-browser-host-client");
    const connected = [...this.clients.values()].filter(
      (client) => client.response && !client.response.destroyed,
    );
    if (host && connected.some((client) => client.id === host)) return host;
    const hosts = connected.filter((client) => client.hosting);
    if (hosts.length === 1) {
      const selected = hosts[0]!.id;
      this.store.set("desktop-browser-host-client", selected);
      return selected;
    }
    if (hosts.length > 1)
      throw new Error("More than one Tot host browser is connected. No browser was selected.");
    if (hostOnly && (host || this.hostHasDesktop || [...this.clients.values()].some((client) => client.hosting)))
      throw new Error(
        "The host computer's Tot browser is offline. Open Tot on the host computer, then retry; no other computer's browser was used.",
      );
    if (hostOnly) return null;
    const other = connected.sort((a, b) => a.id.localeCompare(b.id))[0];
    if (other) return other.id;
    if (host || this.hostHasDesktop || this.clients.size)
      throw new Error(
        "No connected Tot desktop browser is available. Keep Tot open on the main workstation or another connected desktop, then retry from this device.",
      );
    // Standalone hosts without a registered desktop retain their native host-browser profile.
    return null;
  }
  client(id: unknown, access?: WorkClientAccess) {
    const client = typeof id === "string" ? this.clients.get(id) : undefined;
    if (!client || (access && client.device !== device(access)))
      throw new Error(
        "This computer's Tot browser is not registered with the host. Reopen Tot on this computer.",
      );
    return client;
  }
  windowBrowser(id: unknown, access: WorkClientAccess) {
    // An ID from a previous host process has no authority until this device registers it again.
    if (typeof id === "string" && /^[a-f0-9]{64}$/.test(id) && !this.clients.has(id))
      return { id, pending: true };
    return { id: this.client(id, access).id, pending: false };
  }
  /** Whether this browser is registered and connected right now. */
  available(id: string) {
    const client = this.clients.get(id);
    return Boolean(client?.response && !client.response.destroyed);
  }
  registeredOnDevice(id: string, deviceId: string) {
    return this.clients.get(id)?.device === deviceId;
  }
  connected(id: string) {
    const client = this.clients.get(id);
    if (!client)
      throw new Error(
        "The saved Tot browser is not registered with the host. Reconnect that desktop. If the browser was replaced, send a new request from the replacement or explicitly rebind the routine. No other browser was used.",
      );
    if (!client.response || client.response.destroyed)
      throw new Error(
        `Tot's browser on ${client.label} is disconnected. Keep Tot open on that computer.`,
      );
    if (!this.runtime || this.runtime.destroyed)
      throw new Error(
        "Tot's browser automation connection is unavailable. Reconnect Tot's backend to control device tabs.",
      );
    return client;
  }
  private connectionChanged() {
    return new Error("The browser tab or connection changed. The action was not replayed.");
  }
  /** A replaced client, runtime, or closed tab aborts a pending reattach. Detach itself does not. */
  private failWaits(match: (tab: Tab) => boolean) {
    const error = this.connectionChanged();
    for (const tab of this.tabs.values()) {
      if (match(tab)) this.waiting.get(desktopBrowserKey(tab))?.reject(error);
    }
  }
  /**
   * Reattach one known page for at most 15 seconds. One open, with no URL, is sent per
   * tab generation. pin() requires the local page id; call() still waits without one.
   */
  private async ensureAttached(tab: Tab, requireLocalId: boolean) {
    if (tab.claimPending)
      throw new Error("This tab claim is still pending. Check its status before acting.");
    if (tab.failure) throw new Error(tab.failure);
    if (tab.attached || tab.closed) return;
    if (requireLocalId && !tab.localTabId)
      throw new Error(
        `Tot browser tab ${tab.tabId} has no known local page. It was not reopened, reloaded, or moved to another computer.`,
      );
    const key = desktopBrowserKey(tab);
    const channel = this.clients.get(tab.clientId)?.response;
    const runtime = this.runtime;
    let waiting = this.waiting.get(key);
    if (!waiting) {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((resolveWait, rejectWait) => {
        let settled = false;
        const finish = (done: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.waiting.get(key)?.promise === promise) this.waiting.delete(key);
          done();
        };
        const timer = setTimeout(() => {
          finish(() =>
            rejectWait(
              new Error(
                `Tot browser tab ${tab.tabId} on ${this.client(tab.clientId).label} exists but its debugger link did not reconnect within 15 seconds. The page was not reloaded or reopened, and no other computer was used.`,
              ),
            ),
          );
        }, 15000);
        resolve = () => finish(resolveWait);
        reject = (error) => finish(() => rejectWait(error));
      });
      waiting = { promise, resolve, reject, requested: false };
      this.waiting.set(key, waiting);
    }
    if (tab.localTabId && !waiting.requested) {
      waiting.requested = true;
      this.write(channel, {
        type: "open",
        threadId: tab.threadId,
        tabId: tab.tabId,
        localTabId: tab.localTabId,
      });
    }
    await waiting.promise;
    if (
      this.clients.get(tab.clientId)?.response !== channel ||
      this.runtime !== runtime ||
      this.tabs.get(key) !== tab ||
      !tab.attached ||
      tab.closed
    )
      throw this.connectionChanged();
  }
  write(response: BrowserSink | undefined, value: unknown) {
    if (!response || response.destroyed) return false;
    if (response.writableLength > 32 * 1024 * 1024) {
      response.destroy();
      return false;
    }
    return response.write(JSON.stringify(value) + "\n");
  }
  stream(response: ServerResponse) {
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    this.write(response, { type: "heartbeat" });
    const heartbeat = setInterval(() => this.write(response, { type: "heartbeat" }), 15000);
    response.once("close", () => clearInterval(heartbeat));
  }
  attachClient(id: unknown, access: WorkClientAccess, response: ServerResponse) {
    if (this.client(id, access).engine)
      throw new Error("Rune browser registration requires its ticketed socket.");
    this.stream(response);
    this.connectClient(id, access, response);
  }
  private connectClient(id: unknown, access: WorkClientAccess, response: BrowserSink) {
    const client = this.client(id, access);
    const previous = client.response;
    client.response = response;
    if (client.hosting) {
      const host = this.store.get<string>("desktop-browser-host-client");
      const incumbent = host ? this.clients.get(host)?.response : undefined;
      if (!incumbent || incumbent.destroyed) this.store.set("desktop-browser-host-client", client.id);
    }
    for (const tab of this.tabs.values())
      if (tab.clientId === client.id && tab.attached) {
        tab.attached = false;
        if (!client.engine)
          this.write(this.runtime, { type: "detached", threadId: tab.threadId, tabId: tab.tabId });
      }
    if (previous && previous !== response) this.failWaits((tab) => tab.clientId === client.id);
    previous?.destroy();
    response.once("close", () => {
      for (const pending of this.managementRequests.values())
        if (pending.channel === response) pending.cancel();
      if (client.response !== response) return;
      client.response = undefined;
      for (const tab of this.tabs.values())
        if (tab.clientId === client.id && tab.attached) {
          tab.attached = false;
          if (!client.engine)
            this.write(this.runtime, { type: "detached", threadId: tab.threadId, tabId: tab.tabId });
        }
      this.failWaits((tab) => tab.clientId === client.id);
    });
    // Restore released ownership if the previous connection dropped before the device saw it.
    for (const tab of this.tabs.values())
      if (tab.clientId === client.id && !tab.claimed && tab.pendingRelease)
        this.write(response, {
          type: "release-control",
          threadId: tab.threadId,
          tabId: tab.tabId,
          releaseId: tab.pendingRelease,
        });
    this.write(response, { type: "inventory" });
    if ([...this.tabs.values()].some((tab) => tab.clientId === client.id && tab.localTabId))
      void this.listDeviceTabs(client.id, response, () => {
        if (client.response !== response || response.destroyed) throw this.connectionChanged();
      }).catch(() => {});
  }
  deviceTicket(id: unknown, access: WorkClientAccess, connected: (socket: WebSocket) => void) {
    const client = this.client(id, access);
    return this.sockets.ticket(
      "/api/desktop-browser/socket",
      (socket) => {
        connected(socket);
        const sink = socketSink(socket);
        ready(socket);
        this.connectClient(client.id, access, sink);
        socket.on("message", (data, binary) => {
          if (client.response !== sink || sink.destroyed) return;
          if (binary) return socket.terminate();
          try {
            void this.event(client.id, access, JSON.parse(data.toString()), sink).catch(() =>
              socket.terminate(),
            );
          } catch {
            socket.terminate();
          }
        });
      },
      `device:${client.id}`,
    );
  }
  runtimeTicket() {
    return this.sockets.ticket(
      "/chat/browser-runtime/socket",
      (socket) => {
        const sink = socketSink(socket, "runtime");
        ready(socket);
        this.connectRuntime(sink);
        socket.on("message", (data, binary) => {
          if (this.runtime !== sink || sink.destroyed) return;
          if (binary) return socket.terminate();
          try {
            this.command(JSON.parse(data.toString()));
          } catch {
            socket.terminate();
          }
        });
      },
      "runtime",
    );
  }
  async authorizeRuntime(req: IncomingMessage) {
    if (
      req.headers.origin ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")
    )
      throw new Error("Only the owned backend can connect its browser channel.");
    const secret = (await readFile(this.chat.rpc.runtime().secretFile, "utf8")).trim();
    const expected = createHmac("sha256", secret).update("tot-desktop-browser-v1").digest("hex");
    const supplied = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    )
      throw new Error("Invalid backend browser channel.");
  }
  attachRuntime(response: ServerResponse) {
    this.stream(response);
    this.connectRuntime(response);
  }
  private connectRuntime(response: BrowserSink) {
    this.runtime?.destroy();
    this.runtime = response;
    // A new pipe generation must establish fresh CDP sessions, never replay prior commands.
    for (const tab of this.tabs.values()) {
      if (this.clients.get(tab.clientId)?.engine) continue;
      tab.attached = false;
      this.write(this.clients.get(tab.clientId)?.response, {
        type: "release",
        threadId: tab.threadId,
        tabId: tab.tabId,
      });
    }
    this.failWaits(() => true);
    for (const client of this.clients.values()) this.write(client.response, { type: "inventory" });
    response.once("close", () => {
      if (this.runtime === response) {
        this.runtime = undefined;
        for (const tab of this.tabs.values()) {
          if (this.clients.get(tab.clientId)?.engine) continue;
          tab.attached = false;
          this.write(this.clients.get(tab.clientId)?.response, {
            type: "release",
            threadId: tab.threadId,
            tabId: tab.tabId,
          });
        }
        this.failWaits(() => true);
      }
    });
  }
  command(value: unknown) {
    if (!isRecord(value) || !identity(value.threadId) || !identity(value.tabId))
      throw new Error("Invalid browser command.");
    const tab = this.tabs.get(desktopBrowserKey({ threadId: value.threadId, tabId: value.tabId }));
    if (tab && this.clients.get(tab.clientId)?.engine) return;
    const response = tab && this.clients.get(tab.clientId)?.response;
    if (!tab?.attached || !response || response.destroyed) {
      this.write(this.runtime, { type: "detached", threadId: value.threadId, tabId: value.tabId });
      return;
    }
    this.write(response, value);
  }
  async event(clientId: unknown, access: WorkClientAccess, value: unknown, source?: BrowserSink) {
    const client = this.client(clientId, access);
    const native = client.engine !== undefined;
    if (native && (!source || source !== client.response || source.destroyed))
      throw new Error("The native browser event does not belong to the active device socket.");
    if (isRecord(value) && value.type === "managed-tabs" && identity(value.requestId)) {
      const pending = this.managementRequests.get(value.requestId);
      if (!pending) return;
      if (pending.clientId !== client.id || pending.channel !== client.response)
        throw new Error("This browser management request is stale or belongs to another device.");
      pending.finish(value.result);
      return;
    }
    if (!isRecord(value) || !identity(value.threadId) || !identity(value.tabId))
      throw new Error("Invalid browser event.");
    const key = { threadId: value.threadId, tabId: value.tabId };
    const id = desktopBrowserKey(key),
      tab = this.tabs.get(id);
    // Final debugger frames and close notifications may outlive the tab binding.
    // Discard them without forwarding anything or dropping the shared device socket.
    if (!tab && ["closed", "detached", "cdp", "control-changed"].includes(String(value.type)))
      return;
    if (!tab || tab.clientId !== client.id) throw new Error("This tab belongs to another device.");
    if (value.type === "control-changed") {
      observeBrowserControl(tab, value);
      if (tab.controlledBy === "you" && !tab.keepOpen) {
        tab.keepOpen = true;
        this.save();
      }
      return;
    }
    if (value.type === "control-released") {
      if (tab.pendingRelease && tab.pendingRelease === value.releaseId) {
        delete tab.pendingRelease;
        this.save();
      }
      return;
    }
    if (value.type === "closed") {
      if (tab.localTabId) this.forgetDevicePage(client.id, tab.localTabId);
      else this.forgetTabs([tab]);
    } else if (value.type === "error") {
      if (typeof value.message !== "string" || !value.message || value.message.length > 2000)
        throw new Error("Invalid browser failure.");
      tab.failure = value.message;
      if (identity(value.localTabId)) {
        if (tab.localTabId && tab.localTabId !== value.localTabId)
          throw new Error("The local browser identity changed.");
        tab.localTabId = value.localTabId;
      }
      tab.attached = false;
      if (!native) this.write(this.runtime, { type: "detached", ...key });
      this.waiting.get(id)?.reject(new Error(value.message));
      if (!tab.localTabId) {
        // A confirmed failure before a local page existed must not leave a permanent reservation.
        tab.closed = true;
        this.tabs.delete(id);
        this.save();
        await this.chat.rpc.request("preview.close", key);
      }
    } else if (value.type === "attached") {
      delete tab.failure;
      observeBrowserControl(tab, value);
      if (identity(value.localTabId)) {
        if (tab.localTabId && tab.localTabId !== value.localTabId)
          throw new Error("The local browser identity changed.");
        tab.localTabId = value.localTabId;
        this.save();
      }
      tab.attached = true;
      delete tab.claimPending;
      const confirmation = this.confirmBinding(tab);
      if (!native) this.write(this.runtime, { type: "attached", ...key });
      this.waiting.get(id)?.resolve();
      await confirmation;
    } else if (value.type === "detached") {
      tab.attached = false;
      if (!native) this.write(this.runtime, { type: "detached", ...key });
    } else if (
      value.type === "cdp" &&
      !native &&
      typeof value.message === "string" &&
      value.message.length <= 32 * 1024 * 1024
    ) {
      if (!tab.attached || tab.closed) return;
      this.write(this.runtime, { type: "cdp", ...key, message: value.message });
    } else throw new Error("Unsupported browser event.");
  }
  private async confirmBinding(tab: Tab) {
    delete tab.claimPending;
    const previous = [...this.tabs.values()].filter(
      (old) =>
        old !== tab &&
        old.clientId === tab.clientId &&
        identity(tab.localTabId) &&
        old.localTabId === tab.localTabId &&
        !old.closed,
    );
    for (const old of previous) {
      // The page survives a claim. Its original opener survives the binding change too.
      tab.creatorThreadId ??= old.creatorThreadId ?? (old.agentCreated ? old.threadId : undefined);
      old.closed = true;
      old.attached = false;
      this.tabs.delete(desktopBrowserKey(old));
      this.write(this.runtime, { type: "detached", threadId: old.threadId, tabId: old.tabId });
    }
    this.save();
    for (const old of previous)
      // Close old bindings in order on the shared preview RPC stream.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await this.chat.rpc.request("preview.close", { threadId: old.threadId, tabId: old.tabId });
  }
  async open(
    clientId: string,
    threadId: string,
    input: Record<string, unknown>,
    claimed = false,
    reserve = false,
    ownerId?: string,
  ) {
    const client = this.connected(clientId);
    if (input.profileId && input.profileId !== "default")
      throw new Error("Device-local tabs use this computer's Tot browser logins.");
    if (identity(input.localTabId)) {
      const old = [...this.tabs.values()].find(
        (tab) =>
          tab.clientId === clientId &&
          tab.localTabId === input.localTabId &&
          tab.threadId === threadId,
      );
      if (old) {
        const list = await this.chat.rpc.request("preview.list", { threadId });
        if (list.sessions.some((tab) => tab.tabId === old.tabId)) return old;
        this.tabs.delete(desktopBrowserKey(old));
      }
    }
    const deviceTabCount = () =>
      [...this.tabs.values()].filter((tab) => tab.clientId === clientId && !tab.closed).length;
    if (deviceTabCount() >= DEVICE_TAB_LIMIT) {
      const channel = client.response!;
      const runtime = this.runtime;
      await this.listDeviceTabs(clientId, channel, () => {
        if (this.connected(clientId).response !== channel || this.runtime !== runtime)
          throw this.connectionChanged();
      });
      if (deviceTabCount() >= DEVICE_TAB_LIMIT)
        throw new Error("Close unused browser tabs on this computer before opening more.");
    }
    const snapshot = await this.chat.rpc.request("preview.open", {
      threadId,
      runtime: "server",
      desktopRequired: true,
      reveal: false,
      ...(typeof input.url === "string" && input.url !== "about:blank" ? { url: input.url } : {}),
    });
    const tab: Tab = {
      threadId,
      tabId: snapshot.tabId,
      clientId,
      claimed,
      agentCreated: claimed && !identity(input.localTabId),
      ...(ownerId ? { ownerId } : {}),
      ...(identity(input.localTabId) ? { localTabId: input.localTabId } : {}),
    };
    this.tabs.set(desktopBrowserKey(tab), tab);
    this.save();
    if (!reserve)
      this.write(client.response, {
        type: "open",
        threadId,
        tabId: tab.tabId,
        localTabId: tab.localTabId,
        url: input.url ?? "about:blank",
      });
    return tab;
  }
  private async requestTab(
    clientId: string,
    channel: BrowserSink,
    current: () => void,
    command: BrowserTabRequest,
  ) {
    current();
    if (this.managementRequests.size >= 64) throw new Error("Too many pending tab requests.");
    const requestId = randomUUID();
    const timeoutMs = command.operation === "action"
      ? command.action === "navigate" ? 32000
        : this.clients.get(clientId)?.engine === "rune-chromium" ? 9500 : 5000
      : 5000;
    const reply = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.managementRequests.delete(requestId);
        reject(
          new Error(
            "The desktop did not confirm the tab request. The tab operation may be uncertain. List again before acting.",
          ),
        );
      }, timeoutMs);
      this.managementRequests.set(requestId, {
        clientId,
        channel,
        cancel: () => {
          clearTimeout(timer);
          this.managementRequests.delete(requestId);
          reject(this.connectionChanged());
        },
        finish: (value) => {
          clearTimeout(timer);
          this.managementRequests.delete(requestId);
          resolve(value);
        },
      });
      this.write(channel, { ...command, type: "manage-tabs", requestId });
    });
    current();
    if (!isRecord(reply)) throw new Error("Invalid desktop tab response.");
    // Device failures are fixed protocol messages, never page or native error text.
    if (typeof reply.error === "string") {
      const errors: Record<string, string> = {
        changed: "The tab navigated since it was listed. List again before acting.",
        busy: "The user or browser automation is using this tab. Nothing was changed. Wait and list again.",
        protected:
          "The page prevented closing, possibly due to unsaved changes. Close it manually on the requesting computer.",
        failed: "The desktop could not confirm the operation. List again before acting.",
        "resize-failed": "The desktop could not apply the requested viewport.",
        unsupported: "This browser action or option is unavailable in Rune. No script or debugger command was run.",
        "verification-required": "Google requires human verification. Pause and ask the user to take control. Do not retry the search.",
        unavailable: "The native page is not ready. Check this tab's status before continuing.",
        "load-failed": "The page could not load. Its tab stayed in the background.",
      };
      const message = errors[reply.error] ?? "The desktop rejected this tab request.";
      if (command.operation === "action" && command.action === "snapshot" && reply.error === "failed")
        throw new MissingObservation(message);
      if (command.operation === "action" && reply.error === "unsupported")
        throw new BrowserActionUnavailable(message);
      throw ["changed", "busy", "protected"].includes(reply.error)
        ? new BrowserTabRejected(message)
        : new Error(message);
    }
    return reply;
  }
  private forgetDevicePage(clientId: string, localTabId: string) {
    this.forgetTabs([...this.tabs.values()].filter(
      (tab) => tab.clientId === clientId && tab.localTabId === localTabId,
    ));
  }
  private forgetTabs(tabs: readonly Tab[]) {
    if (!tabs.length) return;
    const closed: DesktopBrowserKey[] = [];
    for (const tab of tabs) {
      const key = desktopBrowserKey(tab);
      if (this.tabs.get(key) !== tab) continue;
      if (!tab.closed) closed.push({ threadId: tab.threadId, tabId: tab.tabId });
      tab.closed = true;
      tab.attached = false;
      this.tabs.delete(key);
      this.waiting.get(key)?.reject(new Error("This browser tab closed on the requesting computer."));
    }
    this.save();
    for (const key of closed) void this.chat.rpc.request("preview.close", key).catch(() => {});
  }
  private async listDeviceTabs(clientId: string, channel: BrowserSink, current: () => void) {
    const saved = [...this.tabs.values()].filter(
      (tab) => tab.clientId === clientId && !tab.attached && identity(tab.localTabId),
    );
    const reply = await this.requestTab(clientId, channel, current, { operation: "list" });
    if (!Array.isArray(reply.tabs) || reply.tabs.length > DEVICE_TAB_LIMIT)
      throw new Error("Invalid desktop tab listing.");
    const rows = reply.tabs.map((row: unknown) => {
      if (
        !isRecord(row) ||
        !identity(row.localTabId) ||
        typeof row.url !== "string" ||
        row.url.length > 16384
      )
        throw new Error("Invalid desktop tab identity.");
      return { localTabId: row.localTabId, url: row.url, selected: row.selected, binding: row.binding };
    });
    const livePages = new Set(rows.map((row) => row.localTabId));
    // Only this device's complete listing proves a detached local page is gone.
    this.forgetTabs(saved.filter((tab) =>
      tab.localTabId && !livePages.has(tab.localTabId) && !tab.attached && !tab.claimPending,
    ));
    return rows;
  }
  private async transferPage(
    old: Tab, threadId: string, ref: { localTabId: string; url: string },
    channel: BrowserSink, current: () => void, inherit: boolean, ownerId?: string, borrowed?: Tab["borrowed"],
  ) {
    const clientId = old.clientId;
    const tab = await this.open(
      clientId,
      threadId,
      { localTabId: ref.localTabId },
      true,
      true,
      ownerId,
    );
    // Preserve the original protections across verified project handoffs.
    // The device still rejects pending actions, recent input and user takeovers.
    if (inherit) {
      tab.agentCreated = true;
      tab.keepOpen = old.keepOpen;
    } else if (borrowed) tab.borrowed = borrowed;
    tab.claimPending = true;
    let attempted = false;
    try {
      current();
      attempted = true;
      const reply = await this.requestTab(clientId, channel, current, {
        operation: "claim",
        localTabId: ref.localTabId,
        expectedUrl: ref.url,
        previous: { threadId: old.threadId, tabId: old.tabId },
        target: { threadId, tabId: tab.tabId },
      });
      if (reply.status !== "claimed")
        throw new Error("The desktop did not confirm the tab claim. List again before acting.");
      if (!tab.attached)
        throw new Error("The tab claim has not attached yet. List again before acting.");
      return tab;
    } catch (error) {
      // A lost reply is uncertain: retain an attached claim rather than opening or navigating again.
      if (!tab.attached && (!attempted || error instanceof BrowserTabRejected)) {
        tab.closed = true;
        this.tabs.delete(desktopBrowserKey(tab));
        this.save();
        await this.chat.rpc.request("preview.close", { threadId, tabId: tab.tabId });
      }
      throw error;
    }
  }

  /** Rebind the exact live page only after the previous sibling has finished.
   * A matching project, title or URL alone conveys no authority. */
  private async finishedProjectPage(
    clientId: string, threadId: string, url: string, discovery: BrowserDiscovery,
    channel: BrowserSink, current: () => void,
  ) {
    const eligible = (tab: Tab) => tab.clientId === clientId && tab.threadId !== threadId &&
      tab.workerProject === discovery.workerProject && tab.agentCreated && !tab.ownerId &&
      tab.claimed && tab.attached && !tab.closed && !tab.claimPending && !tab.pendingRelease &&
      tab.controlledBy !== "you" && !tab.observationRequired && tab.localTabId;
    const candidates = [...this.tabs.values()].filter(eligible);
    if (!candidates.length || tabSite(url) === "local or blank page") return;
    const rows = await this.listDeviceTabs(clientId, channel, current);
    current();
    const match = rows.flatMap(row => {
      const binding = row.binding;
      if (!isRecord(binding) || !sameAddress({ navStatus: row }, url)) return [];
      const old = candidates.find(tab => tab.localTabId === row.localTabId &&
        tab.threadId === binding.threadId && tab.tabId === binding.tabId);
      return old && eligible(old) ? [{ old, row }] : [];
    }).at(-1);
    if (!match) return;
    const { old, row } = match;
    const key = JSON.stringify([clientId, row.localTabId]);
    if (this.claims.has(key)) return;
    this.claims.add(key);
    try {
      const previous = await this.chat.rpc.request("orchestration.getThreadProjection", {
        threadId: old.threadId,
      });
      current();
      const { thread, runs, runtimeRequests } = previous;
      if (thread.id !== old.threadId || thread.projectId !== discovery.workerProject ||
        thread.lineage?.relationshipToParent !== "subagent" ||
        thread.lineage.parentThreadId !== discovery.projectLead ||
        !runs.length || !runs.every(run => ["completed", "failed", "cancelled", "interrupted"].includes(run.status)) ||
        runtimeRequests.some(request => request.status === "pending") || !eligible(old)) return;
      return await this.transferPage(old, threadId, row, channel, current, true);
    } finally {
      this.claims.delete(key);
    }
  }

  async manage(
    clientId: string | null,
    threadId: string,
    operation: string,
    args: Record<string, unknown>,
    assertCurrent: () => void,
    scopeId: string,
    ownerId?: string,
  ): Promise<NativeResult> {
    assertCurrent();
    for (const [key, ref] of this.tabReferences)
      if (ref.expiresAt < Date.now()) this.tabReferences.delete(key);
    if (operation === "preview_list" && (Object.keys(args).some(key => key !== "userAuthorized") ||
        (args.userAuthorized !== undefined && args.userAuthorized !== true)))
      throw new Error("Use userAuthorized only for a user-requested tab listing.");
    if (!clientId) return this.manageHost(threadId, operation, args, assertCurrent, scopeId);
    const client = this.connected(clientId);
    const channel = client.response!;
    const runtime = this.runtime;
    const current = () => {
      assertCurrent();
      if (this.connected(clientId).response !== channel || this.runtime !== runtime)
        throw this.connectionChanged();
    };
    const request = (command: BrowserTabRequest) =>
      this.requestTab(clientId, channel, current, command);
    if (operation === "preview_list") {
      const rows = await this.listDeviceTabs(clientId, channel, current);
      for (const [key, ref] of this.tabReferences)
        if (ref.clientId === clientId && ref.threadId === threadId && ref.scopeId === scopeId)
          this.tabReferences.delete(key);
      // A fresh device inventory resolves uncertain claims without replaying a transfer.
      for (const row of rows) {
        if (
          !isRecord(row.binding) ||
          !identity(row.binding.threadId) ||
          !identity(row.binding.tabId)
        )
          continue;
        const tab = this.tabs.get(
          desktopBrowserKey({ threadId: row.binding.threadId, tabId: row.binding.tabId }),
        );
        if (
          tab?.clientId === clientId &&
          tab.localTabId === row.localTabId &&
          !tab.closed &&
          [...this.tabs.values()].some(
            (other) =>
              other.clientId === clientId &&
              other.localTabId === row.localTabId &&
              other.claimPending,
          )
        ) {
          current();
          // Binding confirmation updates shared browser ownership; complete it before advancing.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await this.confirmBinding(tab);
        }
      }
      const supervised = [...this.tabs.values()].some((tab) =>
        tab.clientId === clientId && tab.agentCreated && tab.threadId !== threadId && !tab.closed)
        ? await this.supervisedThreads(threadId) : new Set<string>();
      current();
      const tabs = rows.flatMap((row) => {
        const owner = [...this.tabs.values()].find(
          (tab) => tab.clientId === clientId && tab.localTabId === row.localTabId && !tab.closed,
        );
        if (args.userAuthorized !== true && (!owner?.agentCreated || owner.controlledBy === "you")) return [];
        const tabRef = randomUUID();
        this.tabReferences.set(tabRef, {
          clientId,
          threadId,
          channel,
          runtime,
          localTabId: row.localTabId,
          url: row.url,
          expiresAt: Date.now() + 60000,
          scopeId,
        });
        const creator =
          owner?.creatorThreadId ?? (owner?.agentCreated ? owner.threadId : undefined);
        return {
          tabRef,
          site: tabSite(row.url),
          ...(owner?.agentCreated && supervised.has(owner.threadId) && {
            managedByYou: true, workerThreadId: owner.threadId,
          }),
          ...(creator && {
            openedBy: creator === threadId ? "this conversation" : creator,
          }),
          ...(owner?.agentCreated &&
            owner.threadId === threadId &&
            owner.claimed && {
              tabId: owner.tabId,
            }),
          ...(row.selected === true && { selected: true }),
          ...controlStatus(owner),
          owner: owner?.claimed
            ? owner.threadId === threadId
              ? ownerId && owner.ownerId !== ownerId
                ? "another task in this conversation"
                : "this conversation"
              : "another worker or conversation"
            : "unclaimed",
        };
      });
      while (this.tabReferences.size > 512)
        this.tabReferences.delete(this.tabReferences.keys().next().value!);
      return result({
        device: client.label,
        browserThreads: this.browserThreads(),
        tabs,
        note: "References expire in 60 seconds. For an explicit request about the current page, use the selected tab. Ask if the target is ambiguous. Listing does not authorize closing.",
      });
    }
    if (operation === "preview_release") {
      if (!identity(args.tabId) || Object.keys(args).some((key) => key !== "tabId"))
        throw new Error("Release requires an exact owned tabId.");
      const tab = [...this.tabs.values()].find(
        (tab) =>
          tab.clientId === clientId &&
          tab.threadId === threadId &&
          (!ownerId || tab.ownerId === ownerId) &&
          tab.tabId === args.tabId &&
          !tab.closed,
      );
      if (!tab) throw new Error("This worker does not own that tab on this computer.");
      if (tab.claimed) {
        tab.claimed = false;
        tab.pendingRelease = randomUUID();
        this.save();
      }
      if (tab.pendingRelease)
        this.write(channel, {
          type: "release-control",
          threadId,
          tabId: tab.tabId,
          releaseId: tab.pendingRelease,
        });
      return result({ status: "released", tabId: tab.tabId, device: client.label });
    }
    if (operation === "preview_claim") {
      if (!identity(args.tabRef) ||
          (args.userAuthorized !== undefined && args.userAuthorized !== true) ||
          (args.control !== undefined && (args.control !== true || args.userAuthorized !== true)) ||
          Object.keys(args).some((key) => !["tabRef", "userAuthorized", "control"].includes(key)))
        throw new Error("Claim requires a fresh tabRef from tot_browser_list.");
      const ref = this.tabReferences.get(args.tabRef);
      if (
        !ref ||
        ref.clientId !== clientId ||
        ref.threadId !== threadId ||
        ref.channel !== channel ||
        ref.runtime !== runtime ||
        ref.scopeId !== scopeId
      )
        throw new Error(
          "That tab reference is stale or belongs to another conversation or computer. List again.",
        );
      this.tabReferences.delete(args.tabRef);
      let existing = [...this.tabs.values()].find(
        (tab) => tab.clientId === clientId && tab.localTabId === ref.localTabId && !tab.closed,
      );
      // Rune does not bind manually opened pages before the user explicitly shares them.
      // The claim below still verifies the exact URL and live local ID.
      if (!existing && client.engine && args.userAuthorized === true) {
        current();
        existing = await this.open(clientId, threadId, { localTabId: ref.localTabId });
        await this.ensureAttached(existing, true);
        current();
      }
      const old = existing;
      if (!old)
        throw new Error(
          "The local tab is not attached yet. List again once its browser connection is ready.",
        );
      const borrowed = !old.agentCreated && !old.creatorThreadId
        ? { scopeId, control: args.control === true } : undefined;
      if (borrowed && args.userAuthorized !== true)
        throw new Error("This is the user's tab. Open your own tab unless the user asked to share this exact tab.");
      if (ownerId && old.ownerId && old.ownerId !== ownerId && old.claimed) {
        const previous = this.store.get(`chat-retained-request:${old.ownerId}`);
        if (previous && ["pending", "blocked"].includes(previous.status))
          throw new Error(
            "Another unfinished task owns this tab. Open a separate tab for this job.",
          );
      }
      const claimKey = JSON.stringify([clientId, ref.localTabId]);
      if (this.claims.has(claimKey))
        throw new Error("Another claim is already pending for this tab.");
      this.claims.add(claimKey);
      try {
        const supervised = old.agentCreated && old.threadId !== threadId &&
          (await this.supervisedThreads(threadId)).has(old.threadId);
        current();
        if (old.closed || old.claimPending || old.pendingRelease || old.controlledBy === "you" ||
            this.tabs.get(desktopBrowserKey(old)) !== old)
          throw new BrowserTabRejected("This tab changed or is in use. Wait and list again.");
        if (old.claimed && old.threadId !== threadId && !supervised) {
          const owner = await this.chat.rpc.request("orchestration.getThreadProjection", {
            threadId: old.threadId,
          });
          current();
          if (
            owner.thread.id !== old.threadId ||
            owner.runs.some((run) =>
              ["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
            )
          )
            throw new BrowserTabRejected(
              "Another worker is using this tab. Use an unclaimed tab or open a new one.",
            );
        }
        current();
        if (old.threadId === threadId) {
          const reply = await request({
            operation: "claim",
            localTabId: ref.localTabId,
            expectedUrl: ref.url,
            previous: { threadId, tabId: old.tabId },
            target: { threadId, tabId: old.tabId },
          });
          if (reply.status !== "claimed")
            throw new Error("The desktop did not confirm the tab claim.");
          old.claimed = true;
          if (borrowed) old.borrowed = borrowed;
          if (ownerId) old.ownerId = ownerId;
          this.save();
          return result({ status: "claimed", tabId: old.tabId, device: client.label });
        }
        const tab = await this.transferPage(old, threadId, ref, channel, current, !!supervised, ownerId, borrowed);
        return result({ status: "claimed", tabId: tab.tabId, device: client.label });
      } finally {
        this.claims.delete(claimKey);
      }
    }
    if (operation !== "preview_close") throw new Error("Unsupported tab operation.");
    // Routine cleanup is limited to pages this exact thread created. A claim of
    // the user's existing page never grants permission to close it.
    if (identity(args.tabId) && args.tabRef === undefined) {
      if (Object.keys(args).some((key) => key !== "tabId"))
        throw new Error("Pass only the owned tabId for routine cleanup.");
      const tab = [...this.tabs.values()].find(
        (item) =>
          item.clientId === clientId &&
          item.threadId === threadId &&
          item.tabId === args.tabId &&
          !item.closed,
      );
      if (!tab?.agentCreated || !tab.claimed || tab.keepOpen || !tab.localTabId || (ownerId && tab.ownerId !== ownerId))
        throw new Error(
          "Only a tab created and still owned by this thread can be closed without a user-authorized tabRef.",
        );
      const inventory = await request({ operation: "list" });
      if (inventory.ownedTabCleanup !== true)
        throw new Error(
          "This desktop does not support owned-tab cleanup yet. Keep the tab until it can verify ownership at close time.",
        );
      if (!Array.isArray(inventory.tabs)) throw new Error("Invalid desktop tab listing.");
      const page = inventory.tabs.find(
        (item: { localTabId: string; binding?: DesktopBrowserKey }) =>
          item.localTabId === tab.localTabId &&
          item.binding?.threadId === threadId &&
          item.binding?.tabId === tab.tabId,
      );
      if (!page || this.tabs.get(desktopBrowserKey(tab)) !== tab || !tab.claimed || tab.closed)
        throw new Error("The owned tab changed before cleanup. Inspect it again before closing.");
      const reply = await request({
        operation: "close",
        localTabId: tab.localTabId,
        expectedUrl: page.url,
        expectedOwner: { threadId, tabId: tab.tabId },
      });
      if (!["closed", "already-closed"].includes(String(reply.status)))
        throw new Error("The desktop did not confirm closing. Inspect it again before acting.");
      this.forgetDevicePage(clientId, tab.localTabId);
      return result({ status: reply.status, device: client.label });
    }
    if (
      args.userAuthorized !== true ||
      !identity(args.tabRef) ||
      Object.keys(args).some((key) => !["tabRef", "userAuthorized"].includes(key))
    )
      throw new Error(
        "Closing requires explicit user authorization and a fresh tabRef from tot_browser_list.",
      );
    const ref = this.tabReferences.get(args.tabRef);
    if (
      !ref ||
      ref.clientId !== clientId ||
      ref.threadId !== threadId ||
      ref.channel !== channel ||
      ref.runtime !== runtime ||
      ref.scopeId !== scopeId
    )
      throw new Error(
        "That tab reference is stale or belongs to another conversation or computer. List again.",
      );
    this.tabReferences.delete(args.tabRef);
    const reply = await request({
      operation: "close",
      localTabId: ref.localTabId,
      expectedUrl: ref.url,
    });
    if (!["closed", "already-closed"].includes(String(reply.status)))
      throw new Error("The desktop did not confirm closing. List again before acting.");
    this.forgetDevicePage(clientId, ref.localTabId);
    return result({ status: reply.status, device: client.label });
  }
  restoreThread(clientId: string, input: Record<string, unknown>) {
    if (!identity(input.localTabId)) {
      if (input.threadId !== undefined || input.tabId !== undefined)
        throw new Error("Invalid local page identity.");
      return undefined;
    }
    const owned = [...this.tabs.values()].filter(
      (tab) => tab.clientId === clientId && !tab.closed && tab.localTabId === input.localTabId,
    );
    if (input.threadId !== undefined || input.tabId !== undefined) {
      const tab = owned.find((tab) => tab.threadId === input.threadId && tab.tabId === input.tabId);
      if (!tab) throw new Error("This page is not registered to that device and conversation.");
      return tab.threadId;
    }
    if (owned.length > 1) throw new Error("This local page has ambiguous conversation ownership.");
    return owned[0]?.threadId;
  }
  private async serializeOpen<T>(key: string, run: () => Promise<T>) {
    const previous = this.opening.get(key);
    const next = Promise.resolve(previous).then(run);
    const settled = next.then(() => {}, () => {});
    this.opening.set(key, settled);
    try {
      return await next;
    } finally {
      if (this.opening.get(key) === settled) this.opening.delete(key);
    }
  }

  call(
    clientId: string,
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
    ownerId?: string,
    discovery?: BrowserDiscovery,
    requestOwnerId = ownerId,
    canResume?: ResumeBrowserOwner,
  ) {
    const run = () =>
      this.callDevice(clientId, threadId, name, args, invoke, ownerId, discovery, requestOwnerId, canResume);
    return name === "preview_open" || (name === "preview_status" && canResume)
      ? this.serializeOpen(JSON.stringify([clientId, threadId]), run)
      : run();
  }

  private ownedDeviceTabs(clientId: string, threadId: string, ownerId?: string, scopeId?: string) {
    return [...this.tabs.values()].filter((tab) =>
      tab.clientId === clientId && tab.threadId === threadId &&
      (!ownerId || tab.ownerId === ownerId) && tab.claimed &&
      (!tab.borrowed || tab.borrowed.scopeId === scopeId) &&
      !tab.closed && !tab.pendingRelease && !tab.claimPending,
    );
  }

  /** Applies the same host preview address to device-local and host-owned agent tabs. */
  private async agentNavigation(
    threadId: string, name: string, args: Record<string, unknown>, projectId?: string,
  ) {
    if (name !== "preview_open" && name !== "preview_navigate") return args;
    const target = isRecord(args.target) ? args.target : undefined;
    let url = typeof args.url === "string" && args.target === undefined ? args.url : undefined;
    if (name === "preview_navigate" && target && args.url === undefined && args.reload === undefined) {
      if (target.kind === "url" && typeof target.url === "string" &&
          Object.keys(target).every((key) => key === "kind" || key === "url")) {
        url = target.url;
      } else if (target.kind === "environment-port" && typeof target.port === "number" &&
          Number.isInteger(target.port) && target.port > 0 && target.port < 65536 &&
          (target.protocol === undefined || target.protocol === "http" || target.protocol === "https") &&
          (target.path === undefined || typeof target.path === "string") &&
          Object.keys(target).every((key) => ["kind", "port", "protocol", "path"].includes(key))) {
        const path = typeof target.path === "string" ? target.path : "";
        url = `${target.protocol ?? "http"}://localhost:${target.port}/${path.replace(/^\//, "")}`;
      }
    }
    const address = url && URL.parse(url);
    if (!address || !isHostPreviewAddress(address) || args.reload !== undefined) return args;
    const resolved = await this.chat.terminals.browserPreviewUrl(address.href, threadId, projectId);
    if (resolved === address.href) return args;
    const { target: _target, ...input } = args;
    return { ...input, url: resolved };
  }

  private async callDevice(
    clientId: string,
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
    ownerId?: string,
    discovery?: BrowserDiscovery,
    requestOwnerId?: string,
    canResume?: ResumeBrowserOwner,
  ): Promise<NativeResult> {
    discovery?.assertCurrent();
    const initialClient = this.connected(clientId);
    const channel = initialClient.response;
    const runtime = this.runtime;
    args = await this.agentNavigation(threadId, name, args, discovery?.workerProject);
    if (this.connected(clientId).response !== channel || this.runtime !== runtime)
      throw this.connectionChanged();
    discovery?.assertCurrent();
    let owned = this.ownedDeviceTabs(clientId, threadId, ownerId, discovery?.scopeId);
    const reusable = (item: Tab) =>
      item.agentCreated && item.controlledBy !== "you" && !item.observationRequired;
    const retainable = ownerId && canResume && args.tabId === undefined &&
      (name === "preview_status" || (name === "preview_open" && args.reuseExistingTab !== false))
      ? this.ownedDeviceTabs(clientId, threadId).filter((item) =>
          reusable(item) && item.ownerId && item.ownerId !== ownerId && canResume(item.ownerId))
      : [];
    const resume = (item: Tab) => {
      if (!ownerId || !canResume || !this.resumeTab(clientId, threadId, item.tabId, ownerId, canResume))
        throw new Error("The Tot browser tab changed owners. Inspect its status before trying again.");
      owned = [...owned, item];
      return item;
    };
    let tab: Tab | undefined;
    let reused = false;
    let keepPage = false;
    if (name === "preview_open") {
      if (args.localTabId !== undefined) throw new Error("Use a fresh authorized tab reference to share an existing page.");
      if (args.profileId && args.profileId !== "default")
        throw new Error("Device-local tabs use this computer's Tot browser logins.");
      tab = owned.find((item) => item.tabId === args.tabId);
      if (tab?.borrowed && !tab.borrowed.control)
        throw new Error("This personal tab is read-only. Use a snapshot to inspect it.");
      if (args.tabId !== undefined && !tab)
        throw new Error(
          "That tab is closed or unavailable on the requesting computer. If browser work must continue, open a new background tab unless the user asked you to stop.",
        );
      const candidates = owned.filter(reusable);
      // A focused step can continue a page opened earlier in this same request.
      const requestTabs =
        requestOwnerId && requestOwnerId !== ownerId
          ? this.ownedDeviceTabs(clientId, threadId, requestOwnerId).filter(reusable)
          : [];
      const eligible = [...retainable, ...requestTabs, ...candidates];
      if (args.tabId === undefined && args.reuseExistingTab !== false && eligible.length) {
        const current = () => {
          if (this.connected(clientId).response !== channel || this.runtime !== runtime)
            throw this.connectionChanged();
          discovery?.assertCurrent();
        };
        // Rune navigates locally. Its backend reservation can still name the original URL.
        // Match only the current page of an eligible, still-bound agent tab.
        let pages: (PageStatus & { tabId: string })[];
        if (channel && (initialClient.engine || (discovery?.projectLead && eligible.every(item => item.localTabId)))) {
          const rows = await this.listDeviceTabs(clientId, channel, current);
          current();
          pages = eligible.flatMap((item) => {
            const row = rows.find((r) => r.localTabId === item.localTabId && isRecord(r.binding) &&
              r.binding.threadId === threadId && r.binding.tabId === item.tabId);
            return row && reusable(item) ? [{ tabId: item.tabId, navStatus: { url: row.url } }] : [];
          });
        } else {
          const { sessions } = await this.chat.rpc.request("preview.list", { threadId });
          current();
          const sessionById = new Map(sessions.map((session) => [session.tabId, session]));
          pages = eligible.map((item) => sessionById.get(item.tabId)).filter((page) => page !== undefined);
        }
        const page = matchingPage(pages, args.url);
        tab =
          eligible.find((item) => item.tabId === page?.tabId &&
            (args.open !== true || alreadyOnPage(page, args.url) ||
              (discovery?.projectLead && candidates.includes(item)))) ??
          (args.open !== true
            ? candidates.findLast((item) => item.attached) ?? candidates.at(-1) ??
              retainable.findLast((item) => item.attached) ?? retainable.at(-1)
            : undefined);
        if (tab && retainable.includes(tab)) resume(tab);
        keepPage = tab?.tabId === page?.tabId && Boolean(alreadyOnPage(page, args.url));
        if (tab && !owned.includes(tab)) owned = [...owned, tab];
      }
      if (!tab && !ownerId && channel && discovery?.workerProject && discovery.projectLead &&
          args.tabId === undefined && args.reuseExistingTab !== false && typeof args.url === "string") {
        tab = await this.finishedProjectPage(clientId, threadId, args.url, discovery, channel, () => {
          discovery.assertCurrent();
          if (this.connected(clientId).response !== channel || this.runtime !== runtime)
            throw this.connectionChanged();
        });
        if (tab) {
          keepPage = true;
          owned.push(tab);
        }
      }
      reused = Boolean(tab);
      if (!tab) {
        tab = await this.open(clientId, threadId, args, true, false, ownerId);
        owned = [...owned, tab];
      }
      if (discovery?.workerProject && tab.agentCreated) {
        tab.workerProject = discovery.workerProject;
        this.save();
      }
    } else if (args.tabId !== undefined) {
      tab = owned.find((tab) => tab.tabId === args.tabId);
      if (!tab)
        throw new Error(
          "That tab is closed or unavailable on the requesting computer. If browser work must continue, open a new background tab unless the user asked you to stop.",
        );
    } else tab = owned.filter((item) => item.attached).at(-1) ?? owned.at(-1);
    if (!tab && name === "preview_status") {
      const previous = retainable.findLast((item) => item.attached) ?? retainable.at(-1);
      if (previous) tab = resume(previous);
    }
    const label = this.client(clientId).label;
    const discoverExisting = async () => {
      const inventory = discovery
        ? await this.manage(
            clientId,
            threadId,
            "preview_list",
            {},
            discovery.assertCurrent,
            discovery.scopeId,
            ownerId,
          )
        : null;
      return result({
        available: true,
        tabId: null,
        url: null,
        title: null,
        loading: false,
        tabs: [],
        profiles: [],
        device: label,
        browser: { owner: "tot", route: "device", device: label, connected: true },
        ...(isRecord(inventory?.structuredContent) && {
          existingTabs: inventory.structuredContent.tabs,
        }),
        note: "This request has no owned tab. Use tot_browser_open to open your own tab. Only if the user asks to use their open page, call tot_browser_list with userAuthorized=true and claim the requested tabRef with userAuthorized=true.",
      });
    };
    if (!tab) {
      if (name === "preview_status") return discoverExisting();
      throw new Error(
        `This request has no Tot browser tab on ${label}. To use an existing desktop tab, list and claim it first.`,
      );
    }
    if (!tab.attached) {
      try {
        await this.ensureAttached(tab, false);
      } catch (error) {
        // A restarted desktop can confirm that a saved local page no longer exists.
        // Only implicit open/status may discard that exact closed page. No navigation
        // or action has run yet; replaced channels and explicit tab targets still fail.
        if (
          !tab.closed ||
          !tab.localTabId ||
          (name === "preview_open" && !reused) ||
          this.tabs.has(desktopBrowserKey(tab)) ||
          args.tabId !== undefined ||
          !["preview_open", "preview_status"].includes(name) ||
          this.connected(clientId).response !== channel ||
          this.runtime !== runtime
        )
          throw error;
        owned = owned.filter((item) => item !== tab);
        tab = undefined;
        if (name === "preview_open") {
          tab = await this.open(clientId, threadId, args, true, false, ownerId);
          owned.push(tab);
          reused = false;
          keepPage = false;
          await this.ensureAttached(tab, false);
        } else {
          return discoverExisting();
        }
      }
    }
    let existingPage: NativeResult | undefined;
    if (reused && initialClient.engine && typeof args.url === "string") {
      const status = await this.runDeviceOperation(tab, "preview_status", { tabId: tab.tabId }, invoke, discovery?.assertCurrent);
      keepPage = isRecord(status.structuredContent) && Boolean(alreadyOnPage(status.structuredContent, args.url));
      if (keepPage) existingPage = status;
    }
    const willNavigate = reused && !keepPage && name === "preview_open" && typeof args.url === "string";
    let value = existingPage ?? await this.runDeviceOperation(
      tab,
      willNavigate ? "preview_navigate" : name === "preview_open" ? "preview_status" : name,
      willNavigate ? { tabId: tab.tabId, url: args.url, readiness: "domContentLoaded" } :
        name === "preview_open" ? { tabId: tab.tabId } : { ...args, tabId: tab.tabId },
      invoke,
      discovery?.assertCurrent,
    );
    if ((name === "preview_open" || name === "preview_status") && unavailable(value)) {
      // Device attachment precedes the backend's async CDP initialization. Only
      // repeat this read of the exact tab; never repeat open, navigation or actions.
      const deadline = Date.now() + 15000;
      const assertCurrent = () => {
        const current = this.connected(clientId);
        if (current.response !== channel || this.runtime !== runtime || tab.closed || !tab.claimed || !tab.attached)
          throw this.connectionChanged();
      };
      while (unavailable(value)) {
        assertCurrent();
        if (Date.now() >= deadline)
          throw new Error(
            "The Tot browser tab is open, but its backend connection is not ready. The page was not opened again; retry its status.",
          );
        await delay(100);
        assertCurrent();
        value = await invoke("preview_status", { tabId: tab.tabId });
        assertCurrent();
      }
    }
    if (name === "preview_open" && args.open === true && !value.isError) {
      if (!channel || !tab.localTabId) throw new Error("The desktop could not show the preview tab.");
      const current = () => {
        discovery?.assertCurrent();
        if (this.connected(clientId).response !== channel || this.runtime !== runtime || tab.closed)
          throw this.connectionChanged();
        if (tab.controlledBy === "you") throw new BrowserHeldByUser(controlStatus(tab).controlNote);
      };
      // Confirm that this exact page is ready in the background before selecting it.
      // Network errors must not open the work area or replace the user's selected tab.
      const deadline = Date.now() + 5000;
      let status = value.structuredContent;
      while (isRecord(status) && status.loading === true && Date.now() < deadline) {
        await delay(100);
        current();
        value = await this.runDeviceOperation(tab, "preview_status", { tabId: tab.tabId }, invoke, current);
        status = value.structuredContent;
      }
      if (value.isError || (isRecord(status) && isRecord(status.navStatus) && status.navStatus._tag === "LoadFailed"))
        throw new Error("The page could not load. Its tab stayed in the background.");
      if (isRecord(status) && status.loading === true)
        throw new Error("The page is still loading in its background tab.");
      const shown = await this.requestTab(clientId, channel, current, {
        operation: "reveal", localTabId: tab.localTabId,
        binding: { threadId: tab.threadId, tabId: tab.tabId },
      });
      if (shown.status !== "revealed") throw new Error("The desktop could not show the preview tab.");
      if (tab.agentCreated && !tab.keepOpen) {
        tab.keepOpen = true;
        this.save();
      }
    }
    if (name === "preview_resize" && !initialClient.engine && !value.isError) {
      const current = () => {
        discovery?.assertCurrent();
        if (
          this.connected(clientId).response !== channel ||
          this.runtime !== runtime ||
          tab.closed ||
          !tab.attached
        )
          throw this.connectionChanged();
      };
      value = await this.confirmDesktopViewport(tab, channel, current, value);
    }
    if (name === "preview_close" && !initialClient.engine) {
      tab.closed = true;
      this.write(this.client(clientId).response, { type: "close", threadId, tabId: tab.tabId });
    }
    return this.filtered(value, owned, label);
  }
  private async runDeviceOperation(
    tab: Tab,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
    verify?: () => void,
  ) {
    if (!tab.claimed || tab.pendingRelease || tab.claimPending || tab.closed)
      throw new Error("This request no longer owns that browser tab. Open your own tab to continue.");
    if (tab.borrowed && !tab.borrowed.control &&
        !["preview_status", "preview_snapshot", "preview_wait_for"].includes(name))
      throw new Error("This personal tab is read-only. Control requires an explicit user request.");
    const savedScreenshot =
      name === "preview_snapshot" && args.save === true && args.includeImage !== true &&
      (!Array.isArray(args.confirm) || args.confirm.length === 0);
    if (savedScreenshot && tab.controlledBy === "you")
      throw new BrowserHeldByUser(controlStatus(tab).controlNote);
    if (!["preview_status", "preview_snapshot", "preview_wait_for"].includes(name)) {
      const state = controlStatus(tab);
      if (tab.controlledBy === "you") throw new BrowserHeldByUser(state.controlNote);
      if (state.controlNote) throw new Error(state.controlNote);
    }
    const revision = tab.controlRevision;
    const value = this.client(tab.clientId).engine
      ? await this.runNativeOperation(tab, name, args, verify)
      : await invoke(name, args);
    if (name === "preview_snapshot" && !savedScreenshot && !value.isError && !unavailable(value) &&
        tab.controlRevision === revision) tab.observationRequired = false;
    return value;
  }
  private async runNativeOperation(
    tab: Tab,
    name: string,
    args: Record<string, unknown>,
    verify?: () => void,
  ): Promise<NativeResult> {
    const channel = this.connected(tab.clientId).response!;
    const runtime = this.runtime;
    const current = () => {
      verify?.();
      if (this.connected(tab.clientId).response !== channel || this.runtime !== runtime)
        throw this.connectionChanged();
      // A successful close removes the binding before its acknowledgement.
      if (name !== "preview_close" && (this.tabs.get(desktopBrowserKey(tab)) !== tab ||
          !tab.attached || !tab.claimed || !tab.localTabId || tab.pendingRelease || tab.claimPending || tab.closed))
        throw this.connectionChanged();
    };
    const binding = { threadId: tab.threadId, tabId: tab.tabId };
    const localTabId = tab.localTabId;
    if (!localTabId) throw this.connectionChanged();
    const request = (command: BrowserTabRequest) => this.requestTab(tab.clientId, channel, current, command);
    const { tabId: _target, ...input } = args;
    if (name === "preview_resize") {
      const setting = nativeViewport(input);
      const reply = await request({
        operation: "resize", localTabId, binding,
        viewport: setting._tag === "fill" ? null : setting,
      });
      if (reply.status !== "resized" || !isRecord(reply.viewport))
        throw new Error("The desktop viewport could not be confirmed.");
      return result({ tabId: tab.tabId, setting, viewport: reply.viewport });
    }
    if (name === "preview_close") {
      if (!tab.agentCreated || Object.keys(input).length)
        throw new Error("Only a tab created and still owned by this request can be closed without a user-authorized tabRef.");
      const reply = await request({ operation: "close", localTabId, expectedOwner: binding, expectedUrl: "" });
      if (reply.status !== "closed" && reply.status !== "already-closed")
        throw new Error("The native tab close could not be confirmed.");
      this.forgetDevicePage(tab.clientId, localTabId);
      return result({ tabId: tab.tabId, status: reply.status });
    }
    const action = Object.hasOwn(NATIVE_ACTIONS, name) ? NATIVE_ACTIONS[name] : undefined;
    if (!action)
      throw new BrowserActionUnavailable("This action is unavailable in this Tot desktop browser.");
    if (action === "press") {
      if (input.key !== "Enter" || (input.modifiers !== undefined &&
          (!Array.isArray(input.modifiers) || input.modifiers.length !== 0)) ||
          Object.keys(input).some((key) => key !== "key" && key !== "modifiers"))
        throw new BrowserActionUnavailable("Rune supports only Enter without modifiers on the focused page control.");
      delete input.modifiers;
    }
    const save = action === "snapshot" && input.save === true;
    const inlineImage = action === "snapshot" && input.includeImage === true;
    const captureRevision = tab.controlRevision;
    if (action === "snapshot") {
      if (input.save !== undefined && typeof input.save !== "boolean") throw new Error("Invalid snapshot save option.");
      if (save) input.includeImage = true;
      delete input.save;
    }
    if (action === "navigate") {
      if (input.readiness !== undefined && !["none", "load", "domContentLoaded"].includes(String(input.readiness)))
        throw new Error("Invalid navigation readiness.");
      if (input.target !== undefined) {
        const target = input.target;
        if (!isRecord(target) || input.url !== undefined || input.reload !== undefined)
          throw new Error("Provide exactly one URL, target, or reload request.");
        if (target.kind === "url" && typeof target.url === "string" &&
            Object.keys(target).every((key) => key === "kind" || key === "url")) {
          input.url = target.url;
        } else if (target.kind === "environment-port" && typeof target.port === "number" &&
            Number.isInteger(target.port) && target.port > 0 && target.port < 65536 &&
            (target.protocol === undefined || target.protocol === "http" || target.protocol === "https") &&
            (target.path === undefined || typeof target.path === "string") &&
            Object.keys(target).every((key) => ["kind", "port", "protocol", "path"].includes(key))) {
          const path = typeof target.path === "string" ? target.path : "";
          input.url = `${target.protocol ?? "http"}://localhost:${target.port}/${path.replace(/^\//, "")}`;
        } else {
          throw new Error("Invalid device browser navigation target.");
        }
        delete input.target;
      }
    }
    if (input.timeoutMs !== undefined && (typeof input.timeoutMs !== "number" ||
        !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 30000))
      throw new Error("Browser action timeout must be between 1 and 30000 ms.");
    if (Buffer.byteLength(JSON.stringify(input)) > 32 * 1024)
      throw new Error("The native browser action exceeds its input limit.");
    const deadline = Date.now() + (typeof input.timeoutMs === "number" ? input.timeoutMs : 5000);
    do {
      const read = () => request({ operation: "action", action, localTabId, binding, input });
      const reply = await read().catch(async (error: unknown) => {
        if (!(error instanceof MissingObservation) || action !== "snapshot" || save) throw error;
        // A navigation can briefly remove the renderer. Only repeat a read on
        // the exact same desktop, local tab and uninterrupted control lease.
        await delay(150);
        current();
        if (tab.localTabId !== localTabId || tab.controlRevision !== captureRevision ||
            tab.controlledBy !== "tot") throw error;
        return read();
      });
      if (reply.status !== "acted" || !isRecord(reply.data) || reply.data.tabId !== tab.tabId)
        throw new Error("The native browser action could not be confirmed.");
      if (typeof reply.data.browserError === "string")
        throw new Error(reply.data.browserError.slice(0, 360));
      if (action === "snapshot") {
        const { image, ...data } = reply.data;
        const bytes = typeof image === "string" && image.length <= 2_796_204 && /^[\w+/]+={0,2}$/.test(image)
          ? Buffer.from(image, "base64") : null;
        const png = tab.controlledBy === "tot" && tab.controlRevision === captureRevision &&
          bytes && bytes.length <= 2 * 1024 * 1024 &&
          bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? bytes : null;
        if (save) {
          if (!png) throw new Error("Rune could not capture a current image to save.");
          const directory = browserScreenshotDirectory(this.store.directory);
          const filename = `browser-screenshot-rune-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.png`;
          const screenshotPath = join(directory, filename);
          await mkdir(directory, { recursive: true, mode: 0o700 });
          if (await realpath(directory) !== directory)
            throw new Error("The managed browser artifact directory is unavailable.");
          current();
          if (tab.controlledBy !== "tot" || tab.controlRevision !== captureRevision)
            throw new Error("Control of the browser tab changed before saving the image.");
          await writeFile(screenshotPath, png, { flag: "wx", mode: 0o600 });
          current();
          data.screenshotPath = screenshotPath;
        }
        if (input.includeImage === true && !png && !data.omitted)
          data.omitted = "Rune could not capture a current image of this tab.";
        const value = result(data);
        return png && inlineImage ? {
          ...value,
          content: [...value.content, { type: "image", data: png.toString("base64"), mimeType: "image/png" }],
        } : value;
      }
      if (action !== "wait_for" || reply.data.matched === true) return result(reply.data);
      if (Date.now() >= deadline) break;
      await delay(Math.min(150, deadline - Date.now()));
    } while (Date.now() < deadline);
    throw new Error("The native browser page did not match the wait condition before it timed out.");
  }
  private async confirmDesktopViewport(
    tab: Tab,
    channel: BrowserSink | undefined | null,
    assertCurrent: () => void,
    value: NativeResult,
  ) {
    const data = value.structuredContent;
    if (!tab.localTabId || !channel || !isRecord(data) || !isRecord(data.setting))
      throw new Error("The desktop viewport could not be confirmed.");
    const { setting } = data;
    const reply = await this.requestTab(tab.clientId, channel, assertCurrent, {
      operation: "resize",
      localTabId: tab.localTabId,
      binding: { threadId: tab.threadId, tabId: tab.tabId },
      viewport: setting._tag === "fill" ? null : {
        width: Number(setting.width),
        height: Number(setting.height),
        ...(typeof setting.presetId === "string" && { presetId: setting.presetId }),
      },
    });
    if (reply.status !== "resized" || !isRecord(reply.viewport))
      throw new Error("The desktop viewport could not be confirmed.");
    return result({ ...data, viewport: reply.viewport });
  }
  private async manageHost(
    threadId: string,
    operation: string,
    args: Record<string, unknown>,
    assertCurrent: () => void,
    scopeId: string,
  ): Promise<NativeResult> {
    if (operation === "preview_list") {
      const threads = new Set([threadId, this.chat.requireSession().threadId]);
      for (const key of this.hostOwners.keys()) threads.add(JSON.parse(key)[0]);
      const inventories = await Promise.all(
        [...threads].map((id) => this.chat.rpc.request("preview.list", { threadId: id })),
      );
      assertCurrent();
      for (const [key, ref] of this.tabReferences)
        if (ref.clientId === null && ref.threadId === threadId && ref.scopeId === scopeId)
          this.tabReferences.delete(key);
      const tabs = inventories.flatMap(({ sessions }) =>
        sessions
          .filter((tab) => tab.runtime === "server" && !tab.desktopRequired && (tab.automationOwner || args.userAuthorized === true))
          .map((tab) => {
            const tabRef = randomUUID();
            const url = tab.navStatus._tag === "Idle" ? "" : tab.navStatus.url;
            this.tabReferences.set(tabRef, {
              clientId: null,
              threadId,
              scopeId,
              runtime: undefined,
              hostThreadId: tab.threadId,
              localTabId: tab.tabId,
              url,
              expiresAt: Date.now() + 60000,
            });
            const own = tab.threadId === threadId && Boolean(tab.automationOwner);
            return {
              tabRef,
              site: tabSite(url),
              ...(own && { tabId: tab.tabId }),
              ...(tab.automationOwner && { openedBy: own ? "this conversation" : tab.threadId }),
            };
          }),
      );
      while (this.tabReferences.size > 512)
        this.tabReferences.delete(this.tabReferences.keys().next().value!);
      return result({ device: "Tot host", browserThreads: this.browserThreads(), tabs });
    }
    if (operation !== "preview_close")
      throw new Error("Claim and release require a device-local Tot Desktop tab.");
    let targetThread = threadId;
    let tabId = args.tabId;
    const own = identity(tabId) && Object.keys(args).length === 1;
    if (!own) {
      const ref = identity(args.tabRef) && this.tabReferences.get(args.tabRef);
      if (
        !ref ||
        args.userAuthorized !== true ||
        Object.keys(args).length !== 2 ||
        ref.clientId !== null ||
        !ref.hostThreadId ||
        ref.threadId !== threadId ||
        ref.scopeId !== scopeId
      )
        throw new Error(
          "Closing another tab requires user authorization and a fresh host tab reference.",
        );
      this.tabReferences.delete(args.tabRef as string);
      targetThread = ref.hostThreadId;
      tabId = ref.localTabId;
    }
    const { sessions } = await this.chat.rpc.request("preview.list", { threadId: targetThread });
    assertCurrent();
    const tab = sessions.find((item) => item.threadId === targetThread && item.tabId === tabId);
    if (!tab && !own) return result({ status: "already-closed", device: "Tot host" });
    if (!tab || tab.runtime !== "server" || tab.desktopRequired || (own && !tab.automationOwner))
      throw new Error(
        "Use an agent-created tabId from this conversation or list the requested host tab.",
      );
    await this.chat.rpc.request("preview.close", { threadId: targetThread, tabId: tab.tabId });
    this.temporaryHostTabs.delete(desktopBrowserKey(tab));
    if (this.hostOwners.delete(desktopBrowserKey(tab)))
      this.store.set("browser-host-task-owners", Object.fromEntries(this.hostOwners));
    return result({ status: "closed", device: "Tot host" });
  }
  callHost(
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
    ownerId?: string,
    requestOwnerId = ownerId,
    canResume?: ResumeBrowserOwner,
  ) {
    const run = () => this.callHostBrowser(threadId, name, args, invoke, ownerId, requestOwnerId, canResume);
    return name === "preview_open" || (name === "preview_status" && canResume)
      ? this.serializeOpen(JSON.stringify([null, threadId]), run)
      : run();
  }

  private ownsHostPage(
    threadId: string,
    tab: { tabId: string; desktopRequired?: boolean | null; automationOwner?: unknown },
    ownerId?: string,
  ) {
    if (tab.desktopRequired) return false;
    const recorded = this.hostOwners.get(desktopBrowserKey({ threadId, tabId: tab.tabId }));
    return ownerId ? recorded === ownerId : !!tab.automationOwner || recorded === threadId;
  }

  private async callHostBrowser(
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
    ownerId?: string,
    requestOwnerId?: string,
    canResume?: ResumeBrowserOwner,
    retrySnapshot = true,
  ): Promise<NativeResult> {
    args = await this.agentNavigation(threadId, name, args);
    const { sessions } = await this.chat.rpc.request("preview.list", { threadId });
    const owned = sessions.filter(tab => this.ownsHostPage(threadId, tab, ownerId));
    const retainable = args.tabId === undefined && ownerId && canResume &&
      (name === "preview_status" || (name === "preview_open" && args.reuseExistingTab !== false))
      ? sessions.filter((tab) => {
          const previous = this.hostOwners.get(desktopBrowserKey({ threadId, tabId: tab.tabId }));
          return !tab.desktopRequired && previous && previous !== ownerId && canResume(previous);
        })
      : [];
    const resume = (tab: (typeof sessions)[number]) => {
      if (!ownerId || !canResume || !this.resumeTab(null, threadId, tab.tabId, ownerId, canResume))
        throw new Error("The Tot browser tab changed owners. Inspect its status before trying again.");
      owned.push(tab);
      return tab;
    };
    let tab =
      args.tabId === undefined ? owned.at(-1) : owned.find((tab) => tab.tabId === args.tabId);
    if (args.tabId !== undefined && !tab)
      throw new Error("That tab belongs to a desktop device. Open a browser on this client.");
    if (name === "preview_open") {
      let target = args.tabId !== undefined ? tab : undefined;
      if (args.tabId === undefined && args.reuseExistingTab !== false) {
        const candidatesFor = (owner: string) => sessions.filter(
          (item) => !item.desktopRequired &&
            (item.profileId ?? "default") === (args.profileId ?? "default") &&
            this.hostOwners.get(desktopBrowserKey({ threadId, tabId: item.tabId })) === owner,
        );
        const candidates = candidatesFor(ownerId ?? threadId);
        const requestTabs = requestOwnerId && requestOwnerId !== ownerId
          ? candidatesFor(requestOwnerId)
          : [];
        const previous = retainable.filter(
          (item) => (item.profileId ?? "default") === (args.profileId ?? "default"),
        );
        target = matchingPage([...previous, ...requestTabs, ...candidates], args.url) ??
          candidates.at(-1) ?? previous.at(-1);
        if (target && previous.includes(target)) resume(target);
      }
      const value = await invoke(name, {
        ...args,
        // Autonomous Tot/persona browsing must not reveal the work area by default.
        open: args.open ?? args.show ?? false,
        profileId: args.profileId ?? "default",
        ...(alreadyOnPage(target, args.url) ? { url: undefined } : {}),
        ...(target ? { tabId: target.tabId, reuseExistingTab: true } : { reuseExistingTab: false }),
      });
      if (target && !value.isError && (args.open ?? args.show) === true)
        this.temporaryHostTabs.delete(desktopBrowserKey({ threadId, tabId: target.tabId }));
      if (target || value.isError)
        return this.filtered(value, target && !owned.includes(target) ? [...owned, target] : owned);
      const next = await this.chat.rpc.request("preview.list", { threadId });
      const previous = new Set(sessions.map((item) => item.tabId));
      const created = next.sessions.filter(
        (item) => !item.desktopRequired && !previous.has(item.tabId),
      );
      let opened = value.structuredContent;
      if (!isRecord(opened)) {
        const block = value.content?.find((item) => item.type === "text");
        try {
          opened = JSON.parse(String(block?.text));
        } catch {
          // Older providers may omit the structured preview status.
        }
      }
      const openedId = isRecord(opened) ? opened.tabId : undefined;
      const page = openedId
        ? created.find((item) => item.tabId === openedId)
        : created.length === 1 && created[0]?.automationOwner
          ? created[0]
          : undefined;
      if (page)
        this.hostOwners.set(
          desktopBrowserKey({ threadId, tabId: page.tabId }),
          ownerId ?? threadId,
        );
      if (page && (args.open ?? args.show) !== true)
        this.temporaryHostTabs.add(desktopBrowserKey({ threadId, tabId: page.tabId }));
      while (this.hostOwners.size > 128) {
        const key = this.hostOwners.keys().next().value!;
        this.hostOwners.delete(key);
        this.temporaryHostTabs.delete(key);
      }
      this.store.set("browser-host-task-owners", Object.fromEntries(this.hostOwners));
      return this.filtered(
        value,
        next.sessions.filter(tab => this.ownsHostPage(threadId, tab, ownerId)),
      );
    }
    if (!tab && name === "preview_status" && retainable.length) tab = resume(retainable.at(-1)!);
    if (!tab) {
      if (name === "preview_status")
        return result({
          available: true,
          visible: false,
          tabs: [],
          tabId: null,
          url: null,
          title: null,
          loading: false,
          browser: { owner: "tot", route: "host", device: "Tot host" },
          note: "This request has no desktop Tot browser, so it uses Tot's host browser. No host tab is open for this conversation yet. Use tot_browser_open.",
        });
      throw new Error(
        "No Tot host browser tab is open for this conversation. Use tot_browser_open.",
      );
    }
    // Vite may still be compiling a module after the document is interactive.
    // Wait for DOM readiness on reload and preserve explicit load/timeout requests.
    const input = name === "preview_navigate" && args.reload === true
      ? { readiness: "domContentLoaded", timeoutMs: 30_000, ...args, tabId: tab.tabId }
      : { ...args, tabId: tab.tabId };
    const value = await invoke(name, input);
    if (retrySnapshot && name === "preview_snapshot" && args.save !== true && snapshotTimedOut(value)) {
      // Re-check ownership after the stall. Never fall through to a different tab,
      // replay an action or retry a capture that could already have saved a file.
      return this.callHostBrowser(threadId, name, input, invoke, ownerId, requestOwnerId, canResume, false);
    }
    return this.filtered(value, owned);
  }
  /** Resolve once for a compound action; a changed channel invalidates the lease, never retries it. */
  async pin(
    clientId: string | null, threadId: string, tabId?: unknown, ownerId?: string,
    verifyInvocation?: () => void, scopeId?: string,
  ) {
    if (tabId !== undefined && !identity(tabId)) throw new Error("Invalid browser tab.");
    const client = clientId ? this.connected(clientId) : null;
    const channel = client?.response;
    const runtime = this.runtime;
    const owned = clientId
      ? this.ownedDeviceTabs(clientId, threadId, ownerId, scopeId)
      : (await this.chat.rpc.request("preview.list", { threadId })).sessions.filter(
          tab => this.ownsHostPage(threadId, tab, ownerId),
        );
    const tab =
      tabId === undefined
        ? (owned.filter((tab) => "attached" in tab && tab.attached).at(-1) ?? owned.at(-1))
        : owned.find((tab) => tab.tabId === tabId);
    if (!tab)
      throw new Error(
        "No matching Tot browser tab exists on the requesting computer. Open it first.",
      );
    if (clientId) {
      const deviceTab = tab as Tab;
      await this.ensureAttached(deviceTab, true);
    }
    const assertCurrent = () => {
      verifyInvocation?.();
      if (!clientId) return;
      const current = this.connected(clientId);
      if (
        current.response !== channel ||
        this.runtime !== runtime ||
        this.tabs.get(desktopBrowserKey({ threadId, tabId: tab.tabId })) !== tab ||
        !("attached" in tab && tab.attached) ||
        !("claimed" in tab && tab.claimed) ||
        ("borrowed" in tab && tab.borrowed && tab.borrowed.scopeId !== scopeId) ||
        ("closed" in tab && tab.closed) ||
        (ownerId && "ownerId" in tab && tab.ownerId !== ownerId)
      )
        throw new Error("The browser tab or connection changed. The action was not replayed.");
    };
    assertCurrent();
    const revision = "controlRevision" in tab ? tab.controlRevision : undefined;
    return {
      tabId: tab.tabId,
      openPrivateSignIn: client?.engine && clientId && channel ? async (expectedUrl: string) => {
        assertCurrent();
        if (!("localTabId" in tab) || typeof tab.localTabId !== "string" || !tab.agentCreated ||
            tab.controlledBy !== "tot" || typeof revision !== "number" || revision !== tab.controlRevision) return false;
        const reply = await this.requestTab(clientId, channel, assertCurrent, {
          operation: "sign-in", localTabId: tab.localTabId, expectedUrl, revision,
          binding: { threadId, tabId: tab.tabId },
        });
        return reply.status === "revealed";
      } : undefined,
      run: async (
        operation: string,
        args: Record<string, unknown>,
        invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
      ) => {
        assertCurrent();
        if (args.tabId !== undefined && args.tabId !== tab.tabId)
          throw new Error("The browser target changed.");
        if (operation === "preview_open" || operation === "preview_close")
          throw new Error("Open and close tabs separately.");
        const input = { ...args, tabId: tab.tabId };
        let value = clientId
          ? await this.runDeviceOperation(tab as Tab, operation, input, invoke, assertCurrent)
          : await invoke(operation, input);
        if (operation === "preview_resize" && clientId && !client?.engine && !value.isError)
          value = await this.confirmDesktopViewport(tab as Tab, channel, assertCurrent, value);
        if (operation === "preview_snapshot" || operation === "preview_wait_for") assertCurrent();
        return this.filtered(value, owned, client?.label);
      },
    };
  }
  close() {
    for (const timer of this.workerTabCleanup.values()) clearTimeout(timer);
    this.workerTabCleanup.clear();
    this.runtime?.destroy();
    for (const client of this.clients.values()) client.response?.destroy();
  }
  /**
   * Keeps only the caller's tabs. The backend's visible flag counts host screencast viewers,
   * which device-rendered tabs never have, so device results report attachment instead.
   */
  filtered(
    value: NativeResult,
    owned: ({ tabId: string } & ControlStatus)[],
    label?: string,
  ): NativeResult {
    const rows = new Map(owned.map((tab) => [tab.tabId, tab]));
    const filter = (item: Record<string, unknown>) => {
      if (!Array.isArray(item.tabs))
        return label && typeof item.tabId === "string" ? { ...item, ...controlStatus(rows.get(item.tabId)) } : item;
      const tabs = item.tabs.filter((row) => isRecord(row) && rows.has(row.tabId as string));
      if (!label)
        return { ...item, tabs, browser: { owner: "tot", route: "host", device: "Tot host" } };
      const { visible: _visible, ...status } = item;
      return {
        ...status,
        ...(typeof item.tabId === "string"
          ? { attached: rows.get(item.tabId)?.attached === true, ...controlStatus(rows.get(item.tabId)) }
          : {}),
        tabs: tabs.map((row) => {
          const { visible: _hidden, ...tab } = row as Record<string, unknown>;
          const state = rows.get(tab.tabId as string);
          return { ...tab, attached: state?.attached === true, ...controlStatus(state) };
        }),
        profiles: [],
        device: label,
        browser: { owner: "tot", route: "device", device: label, connected: true },
      };
    };
    return {
      ...value,
      ...(value.structuredContent ? { structuredContent: filter(value.structuredContent) } : {}),
      ...(value.content
        ? {
            content: value.content.map((block) => {
              if (block.type !== "text" || typeof block.text !== "string") return block;
              try {
                const parsed: unknown = JSON.parse(block.text);
                return isRecord(parsed) ? { ...block, text: JSON.stringify(filter(parsed)) } : block;
              } catch {
                return block;
              }
            }),
          }
        : {}),
    };
  }
}
