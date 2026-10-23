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
      throw new Error("This browser belongs to another or disconnected Tot device.");
    return client;
  }
  connected(id: string) {
    const client = this.client(id);
    if (!client.response || client.response.destroyed || !this.runtime || this.runtime.destroyed)
      throw new Error(
        "The requesting computer's browser is disconnected. Keep its Tot app open; no browser was opened on another computer.",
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
            ? owned.at(-1)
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
    } else tab = owned.at(-1);
    if (!tab) {
      if (name === "preview_status")
        return result({
          available: true,
          visible: false,
          tabId: null,
          url: null,
          title: null,
          loading: false,
          tabs: [],
          profiles: [],
          device: this.client(clientId).label,
        });
      throw new Error("No browser tab is open on the requesting computer. Use preview_open.");
    }
    if (!tab.attached) {
      const key = desktopBrowserKey(tab);
      let waiting = this.waiting.get(key);
      if (!waiting) {
        let complete!: () => void;
        const promise = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.waiting.delete(key);
            reject(new Error("The local browser did not attach. No other computer was used."));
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
    return this.filtered(
      value,
      owned.map((item) => item.tabId),
      this.client(clientId).label,
    );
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
        ...(tab && args.reuseExistingTab !== false
          ? { tabId: tab.tabId }
          : { reuseExistingTab: false }),
      });
      const next = await this.chat.rpc.request("preview.list", { threadId });
      return this.filtered(
        value,
        next.sessions.filter((item) => !item.desktopRequired).map((item) => item.tabId),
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
        });
      throw new Error("No host browser tab is open. Use preview_open.");
    }
    return this.filtered(
      await invoke(name, { ...args, tabId: tab.tabId }),
      owned.map((item) => item.tabId),
    );
  }
  filtered(value: NativeResult, tabIds: string[], label?: string): NativeResult {
    const filter = (item: unknown): unknown => {
      if (!isRecord(item)) return item;
      return {
        ...item,
        ...(Array.isArray(item.tabs)
          ? {
              tabs: item.tabs.filter(
                (row) => isRecord(row) && tabIds.includes(row.tabId as string),
              ),
              visible: true,
              ...(label ? { profiles: [], device: label } : {}),
            }
          : {}),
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
