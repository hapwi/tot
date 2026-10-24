import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { T3 } from "./t3.ts";
import type { Store } from "./store.ts";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { WorkClientAccess } from "./shared/work-area.ts";
import { isRecord } from "./shared/json.ts";
import { desktopBrowserKey, type DesktopBrowserKey } from "./shared/browser-transport.ts";

type NativeResult = Awaited<ReturnType<T3["rpc"]>>;
type Tab = DesktopBrowserKey & {
  clientId: string;
  localTabId?: string;
  attached?: boolean;
  closed?: boolean;
};
type Client = { id: string; device: string; response?: ServerResponse; label: string };
const device = (access: WorkClientAccess) => access.device?.deviceId ?? "local";
const identity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length < 500;
const result = (value: Record<string, unknown>) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

/** Routes native T3 CDP only to the desktop which owns a tab; it never renders the page. */
export class DesktopBrowsers {
  store: Store;
  chat: T3ChatCoordinator;
  clients = new Map<string, Client>();
  tabs = new Map<string, Tab>();
  runtime?: ServerResponse;
  waiting = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  constructor(store: Store, chat: T3ChatCoordinator) {
    this.store = store;
    this.chat = chat;
    for (const tab of store.get<Tab[]>("desktop-browser-tabs", []))
      this.tabs.set(desktopBrowserKey(tab), { ...tab, attached: false });
  }
  save() {
    this.store.set(
      "desktop-browser-tabs",
      [...this.tabs.values()].map(({ attached: _, ...tab }) => tab),
    );
  }
  register(input: Record<string, unknown>, access: WorkClientAccess) {
    if (typeof input.instanceId !== "string" || !/^[a-f0-9-]{36}$/.test(input.instanceId))
      throw new Error("Invalid desktop browser identity.");
    const id = createHash("sha256")
      .update(`${device(access)}:${input.instanceId}`)
      .digest("hex");
    let client = this.clients.get(id);
    if (!client) {
      if (this.clients.size >= 64) throw new Error("Too many browser clients.");
      client = {
        id,
        device: device(access),
        label: typeof input.label === "string" ? input.label.slice(0, 80) : "This computer",
      };
      this.clients.set(id, client);
    }
    return { clientId: id };
  }
  client(id: unknown, access?: WorkClientAccess) {
    const client = typeof id === "string" ? this.clients.get(id) : undefined;
    if (!client || (access && client.device !== device(access)))
      throw new Error(
        "The requesting computer's Tot browser is not registered with this host. Reopen that Tot app; no other computer or regular T3 browser was used.",
      );
    return client;
  }
  connected(id: string) {
    const client = this.client(id);
    if (!client.response || client.response.destroyed)
      throw new Error(
        `Tot's browser on ${client.label} is disconnected. Keep its Tot app open; no other computer or regular T3 browser was used.`,
      );
    if (!this.runtime || this.runtime.destroyed)
      throw new Error(
        "Tot's backend browser channel is not connected on this host, so device tabs cannot be read or controlled. Restart Tot's backend; no other computer or regular T3 browser was used.",
      );
    return client;
  }
  write(response: ServerResponse | undefined, value: unknown) {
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
    const client = this.client(id, access);
    client.response?.destroy();
    client.response = response;
    this.stream(response);
    response.once("close", () => {
      if (client.response !== response) return;
      client.response = undefined;
      for (const tab of this.tabs.values())
        if (tab.clientId === client.id && tab.attached) {
          tab.attached = false;
          this.write(this.runtime, { type: "detached", threadId: tab.threadId, tabId: tab.tabId });
        }
    });
    this.write(response, { type: "inventory" });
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
    this.runtime?.destroy();
    this.runtime = response;
    this.stream(response);
    for (const tab of this.tabs.values())
      if (tab.attached)
        this.write(response, { type: "attached", threadId: tab.threadId, tabId: tab.tabId });
    for (const client of this.clients.values()) this.write(client.response, { type: "inventory" });
    response.once("close", () => {
      if (this.runtime === response) this.runtime = undefined;
    });
  }
  command(value: unknown) {
    if (!isRecord(value) || !identity(value.threadId) || !identity(value.tabId))
      throw new Error("Invalid browser command.");
    const tab = this.tabs.get(desktopBrowserKey({ threadId: value.threadId, tabId: value.tabId }));
    const response = tab && this.clients.get(tab.clientId)?.response;
    if (!tab?.attached || !response || response.destroyed) {
      this.write(this.runtime, { type: "detached", threadId: value.threadId, tabId: value.tabId });
      return;
    }
    this.write(response, value);
  }
  async event(clientId: unknown, access: WorkClientAccess, value: unknown) {
    const client = this.client(clientId, access);
    if (!isRecord(value) || !identity(value.threadId) || !identity(value.tabId))
      throw new Error("Invalid browser event.");
    const key = { threadId: value.threadId, tabId: value.tabId };
    const id = desktopBrowserKey(key),
      tab = this.tabs.get(id);
    if (!tab || tab.clientId !== client.id) throw new Error("This tab belongs to another device.");
    if (value.type === "closed") {
      if (!tab.closed) await this.chat.rpc.request("preview.close", key);
      this.tabs.delete(id);
      this.save();
    } else if (value.type === "attached") {
      if (identity(value.localTabId)) {
        if (tab.localTabId && tab.localTabId !== value.localTabId)
          throw new Error("The local browser identity changed.");
        tab.localTabId = value.localTabId;
        this.save();
      }
      tab.attached = true;
      this.write(this.runtime, { type: "attached", ...key });
      this.waiting.get(id)?.resolve();
    } else if (value.type === "detached") {
      tab.attached = false;
      this.write(this.runtime, { type: "detached", ...key });
    } else if (
      value.type === "cdp" &&
      typeof value.message === "string" &&
      value.message.length <= 32 * 1024 * 1024
    ) {
      if (!tab.attached) throw new Error("This tab is detached.");
      this.write(this.runtime, { type: "cdp", ...key, message: value.message });
    } else throw new Error("Unsupported browser event.");
  }
  async open(clientId: string, threadId: string, input: Record<string, unknown>) {
    const client = this.connected(clientId);
    if (input.profileId && input.profileId !== "default")
      throw new Error("Device-local tabs use this computer's Tot browser logins.");
    if (this.tabs.size >= 128) throw new Error("Close unused browser tabs before opening more.");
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
      ...(identity(input.localTabId) ? { localTabId: input.localTabId } : {}),
    };
    this.tabs.set(desktopBrowserKey(tab), tab);
    this.save();
    this.write(client.response, {
      type: "open",
      threadId,
      tabId: tab.tabId,
      localTabId: tab.localTabId,
      url: input.url ?? "about:blank",
    });
    return tab;
  }
  async call(
    clientId: string,
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
  ): Promise<NativeResult> {
    this.connected(clientId);
    let owned = [...this.tabs.values()].filter(
      (tab) => tab.clientId === clientId && tab.threadId === threadId && !tab.closed,
    );
    let tab: Tab | undefined;
    let reused = false;
    if (name === "preview_open") {
      tab =
        args.tabId !== undefined
          ? owned.find((item) => item.tabId === args.tabId)
          : args.reuseExistingTab !== false
            ? (owned.filter((item) => item.attached).at(-1) ?? owned.at(-1))
            : undefined;
      if (args.tabId !== undefined && !tab)
        throw new Error("That browser tab is not on the requesting computer.");
      reused = Boolean(tab);
      if (!tab) {
        tab = await this.open(clientId, threadId, args);
        owned = [...owned, tab];
      }
    } else if (args.tabId !== undefined) {
      tab = owned.find((tab) => tab.tabId === args.tabId);
      if (!tab) throw new Error("That browser tab is not on the requesting computer.");
    } else tab = owned.filter((item) => item.attached).at(-1) ?? owned.at(-1);
    const label = this.client(clientId).label;
    if (!tab) {
      if (name === "preview_status")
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
          note: `Tot's browser on ${label} is connected, and this conversation has no tab there yet. Use tot_browser_open.`,
        });
      throw new Error(
        `This conversation has no Tot browser tab on ${label}. Use tot_browser_open.`,
      );
    }
    if (!tab.attached) {
      const key = desktopBrowserKey(tab);
      let waiting = this.waiting.get(key);
      if (!waiting) {
        let complete!: () => void;
        const promise = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.waiting.delete(key);
            reject(
              new Error(
                `Tot browser tab ${tab!.tabId} on ${label} exists but its debugger link did not reconnect within 15 seconds. The page was not reloaded or reopened, and no other computer was used.`,
              ),
            );
          }, 15000);
          complete = () => {
            clearTimeout(timer);
            this.waiting.delete(key);
            resolve();
          };
        });
        waiting = { promise, resolve: complete };
        this.waiting.set(key, waiting);
      }
      // Reattach only the exact known page after a debugger/transport disconnect.
      // Without a local page id the desktop would create a blank page instead.
      if (tab.localTabId)
        this.write(this.client(clientId).response, {
          type: "open",
          threadId: tab.threadId,
          tabId: tab.tabId,
          localTabId: tab.localTabId,
        });
      await waiting.promise;
    }
    if (reused && typeof args.url === "string") {
      const navigated = await invoke("preview_navigate", { tabId: tab.tabId, url: args.url });
      if (navigated.isError) return navigated;
    }
    const value = await invoke(
      name === "preview_open" ? "preview_status" : name,
      name === "preview_open" ? { tabId: tab.tabId } : { ...args, tabId: tab.tabId },
    );
    if (name === "preview_close") {
      tab.closed = true;
      this.write(this.client(clientId).response, { type: "close", threadId, tabId: tab.tabId });
    }
    return this.filtered(value, owned, label);
  }
  async callHost(
    threadId: string,
    name: string,
    args: Record<string, unknown>,
    invoke: (name: string, args: Record<string, unknown>) => Promise<NativeResult>,
  ): Promise<NativeResult> {
    const { sessions } = await this.chat.rpc.request("preview.list", { threadId });
    const owned = sessions.filter((tab) => !tab.desktopRequired);
    const tab =
      args.tabId === undefined ? owned.at(-1) : owned.find((tab) => tab.tabId === args.tabId);
    if (args.tabId !== undefined && !tab)
      throw new Error("That tab belongs to a desktop device. Open a browser on this client.");
    if (name === "preview_open") {
      const value = await invoke(name, {
        ...args,
        profileId: args.profileId ?? "default",
        ...(tab && args.reuseExistingTab !== false
          ? { tabId: tab.tabId }
          : { reuseExistingTab: false }),
      });
      const next = await this.chat.rpc.request("preview.list", { threadId });
      return this.filtered(
        value,
        next.sessions.filter((item) => !item.desktopRequired),
      );
    }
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
      throw new Error("No Tot host browser tab is open for this conversation. Use tot_browser_open.");
    }
    return this.filtered(await invoke(name, { ...args, tabId: tab.tabId }), owned);
  }
  /**
   * Keeps only the caller's tabs. The backend's visible flag counts host screencast viewers,
   * which device-rendered tabs never have, so device results report attachment instead.
   */
  filtered(
    value: NativeResult,
    owned: { tabId: string; attached?: boolean }[],
    label?: string,
  ): NativeResult {
    const rows = new Map(owned.map((tab) => [tab.tabId, tab]));
    const filter = (item: unknown): unknown => {
      if (!isRecord(item) || !Array.isArray(item.tabs)) return item;
      const tabs = item.tabs.filter((row) => isRecord(row) && rows.has(row.tabId as string));
      if (!label)
        return { ...item, tabs, browser: { owner: "tot", route: "host", device: "Tot host" } };
      const { visible: _visible, ...status } = item;
      return {
        ...status,
        ...(typeof item.tabId === "string"
          ? { attached: rows.get(item.tabId)?.attached === true }
          : {}),
        tabs: tabs.map((row) => {
          const { visible: _hidden, ...tab } = row as Record<string, unknown>;
          return { ...tab, attached: rows.get(tab.tabId as string)?.attached === true };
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
                return { ...block, text: JSON.stringify(filter(JSON.parse(block.text))) };
              } catch {
                return block;
              }
            }),
          }
        : {}),
    };
  }
}
