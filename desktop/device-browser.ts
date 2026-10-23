import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createCdpRelayConnection, type CdpRelayConnection } from "./cdp-relay.ts";
import {
  readBrowserLines,
  desktopBrowserKey,
  type DesktopBrowserKey,
} from "../src/shared/browser-transport.ts";

type Page = { id: string; wc: WebContents };
type Attached = Page & {
  key: DesktopBrowserKey;
  relay: CdpRelayConnection | null;
  humanAt: number;
  agentAt: number;
  dispose: () => void;
};
/** The page stays in Electron on this device; only native automation messages reach the host. */
export class DeviceBrowser {
  origin: string;
  fetchHost: typeof fetch;
  identityFile: string;
  label: string;
  create: (url: string, key: DesktopBrowserKey) => Promise<Page>;
  pages: () => Page[];
  closePage: (id: string) => Promise<unknown>;
  changed: () => void;
  clientId?: string;
  error?: string;
  attached = new Map<string, Attached>();
  closed = false;
  controller = new AbortController();
  pending = new Map<string, Promise<void>>();
  sending = false;
  outbox: Record<string, unknown>[] = [];
  constructor(options: {
    origin: string;
    fetchHost: typeof fetch;
    identityFile: string;
    label: string;
    create: DeviceBrowser["create"];
    pages: DeviceBrowser["pages"];
    closePage: DeviceBrowser["closePage"];
    changed: () => void;
  }) {
    Object.assign(this, options);
    this.origin = options.origin;
    this.fetchHost = options.fetchHost;
    this.identityFile = options.identityFile;
    this.label = options.label;
    this.create = options.create;
    this.pages = options.pages;
    this.closePage = options.closePage;
    this.changed = options.changed;
  }
  async post(input: Record<string, unknown>) {
    const response = await this.fetchHost(`${this.origin}/api/desktop-browser`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tot-request": "1" },
      body: JSON.stringify({ clientId: this.clientId, ...input }),
      signal: AbortSignal.timeout(20000),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "The device browser connection failed.");
    return value;
  }
  send(event: Record<string, unknown>) {
    if (this.closed) return;
    if (this.outbox.length >= 256) {
      this.error = "Browser automation fell behind. Reconnect Tot.";
      this.changed();
      return;
    }
    this.outbox.push(event);
    if (!this.sending) {
      this.sending = true;
      queueMicrotask(() => void this.flush());
    }
  }
  async flush() {
    try {
      while (this.outbox.length && !this.closed) {
        const events: Record<string, unknown>[] = [];
        let bytes = 0;
        while (this.outbox.length && events.length < 64) {
          const size = JSON.stringify(this.outbox[0]).length;
          if (events.length && bytes + size > 16 * 1024 * 1024) break;
          bytes += size;
          events.push(this.outbox.shift()!);
        }
        await this.post({ action: "events", events });
      }
    } catch (error) {
      this.outbox = [];
      this.error = error instanceof Error ? error.message : "Browser connection failed";
      this.changed();
    } finally {
      this.sending = false;
    }
  }
  async start() {
    let instanceId: string;
    try {
      instanceId = (await readFile(this.identityFile, "utf8")).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      instanceId = randomUUID();
      await writeFile(this.identityFile, instanceId, { mode: 0o600, flag: "wx" });
    }
    while (!this.closed) {
      try {
        const registration = await this.post({ action: "register", instanceId, label: this.label });
        this.clientId = registration.clientId;
        this.error = undefined;
        this.changed();
        const response = await this.fetchHost(
          `${this.origin}/api/desktop-browser/stream?clientId=${encodeURIComponent(this.clientId!)}`,
          { signal: this.controller.signal },
        );
        if (!response.ok || !response.body)
          throw new Error("Could not connect this computer's browser.");
        await readBrowserLines(response.body, (command) => this.command(command));
      } catch (error) {
        if (!this.closed) {
          this.error = error instanceof Error ? error.message : "Browser connection lost";
          this.changed();
        }
      }
      if (!this.closed) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  share(page: Page) {
    const existing = this.pending.get(page.id);
    if (existing) return existing;
    const request = this.post({
      action: "open",
      localTabId: page.id,
      url: page.wc.getURL() || "about:blank",
    })
      .then(async (key) => this.attach(page, key))
      .finally(() => this.pending.delete(page.id));
    this.pending.set(page.id, request);
    return request;
  }
  attach(page: Page, key: DesktopBrowserKey) {
    const existing = this.attached.get(page.id);
    if (existing && desktopBrowserKey(existing.key) === desktopBrowserKey(key)) {
      if (!page.wc.debugger.isAttached()) page.wc.debugger.attach("1.3");
      this.send({ type: "attached", ...key, localTabId: page.id });
      return;
    }
    existing?.dispose();
    const wc = page.wc;
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const tab: Attached = { ...page, key, relay: null, humanAt: 0, agentAt: 0, dispose: () => {} };
    const message = (_event: unknown, method: string, params: unknown, sessionId: string) =>
      tab.relay?.event(method, params, sessionId);
    const detached = () => {
      tab.relay = null;
      this.send({ type: "detached", ...key });
    };
    const input = () => {
      if (Date.now() - tab.agentAt > 100) tab.humanAt = Date.now();
    };
    const closed = () => {
      this.attached.delete(page.id);
      tab.dispose();
      this.send({ type: "closed", ...key });
    };
    wc.debugger.on("message", message);
    wc.debugger.on("detach", detached);
    wc.on("before-input-event", input);
    wc.ipc.on("tot:browser-human-input", input);
    const reopenDebugger = () => this.attach(page, key);
    wc.on("devtools-closed", reopenDebugger);
    wc.once("destroyed", closed);
    tab.dispose = () => {
      wc.debugger.off("message", message);
      wc.debugger.off("detach", detached);
      wc.off("before-input-event", input);
      wc.ipc.off("tot:browser-human-input", input);
      wc.off("destroyed", closed);
      wc.off("devtools-closed", reopenDebugger);
    };
    this.attached.set(page.id, tab);
    this.send({ type: "attached", ...key, localTabId: page.id });
  }
  relay(tab: Attached) {
    return (tab.relay ??= createCdpRelayConnection(
      {
        send: async (method, params, sessionId) => {
          if (/^(Input\.|Page\.navigate|Runtime\.(evaluate|callFunctionOn))/.test(method)) {
            if (Date.now() - tab.humanAt < 1500)
              throw new Error(
                "The user is interacting with this local browser. Wait for them to finish.",
              );
            tab.agentAt = Date.now();
          }
          if (
            method === "DOM.setFileInputFiles" &&
            Array.isArray(params.files) &&
            params.files.length
          )
            throw new Error(
              "File uploads must be chosen on this computer; host file paths are not device-local files.",
            );
          if (
            method === "Browser.setDownloadBehavior" ||
            method === "Page.setInterceptFileChooserDialog"
          )
            return {};
          return tab.wc.debugger.sendCommand(method, params, sessionId);
        },
        targetId: async () =>
          (await tab.wc.debugger.sendCommand("Target.getTargetInfo")).targetInfo.targetId,
        url: () => tab.wc.getURL(),
        title: () => tab.wc.getTitle(),
        userAgent: () => tab.wc.getUserAgent(),
        setDownloadDirectory: () => {
          /* Native user downloads stay on this device. */
        },
      },
      (message) => this.send({ type: "cdp", ...tab.key, message }),
    ));
  }
  async command(command: Record<string, unknown>) {
    if (command.type === "heartbeat") return;
    if (command.type === "inventory") {
      for (const page of this.pages())
        void this.share(page).catch((error) => {
          this.error = error.message;
          this.changed();
        });
      return;
    }
    if (typeof command.threadId !== "string" || typeof command.tabId !== "string") return;
    const key = { threadId: command.threadId, tabId: command.tabId };
    let tab = [...this.attached.values()].find(
      (item) => desktopBrowserKey(item.key) === desktopBrowserKey(key),
    );
    if (command.type === "open") {
      const page =
        this.pages().find((page) => page.id === command.localTabId) ??
        (await this.create(typeof command.url === "string" ? command.url : "about:blank", key));
      this.attach(page, key);
      return;
    }
    if (!tab || tab.wc.isDestroyed()) return;
    if (command.type === "cdp" && typeof command.message === "string")
      this.relay(tab).receive(command.message);
    if (command.type === "release") tab.relay = null;
    if (command.type === "close") await this.closePage(tab.id);
  }
  stop() {
    this.closed = true;
    this.controller.abort();
    for (const tab of this.attached.values()) tab.dispose();
    this.attached.clear();
  }
}
