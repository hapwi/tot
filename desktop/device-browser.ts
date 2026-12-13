import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createCdpRelayConnection, type CdpRelayConnection } from "./cdp-relay.ts";
import { automationPageUrl } from "./browser-address.ts";
import { captureBrowserSnapshot, cropEmulatedPreviewCapture, waitForBrowserCapturePaint } from "./capture.ts";
import {
  browserCaptureSize,
  browserInputParams,
  browserViewport,
  waitForBrowserViewport,
  type BrowserViewport,
} from "./browser-viewport.ts";
import { BrowserAutomationFocus } from "./browser-automation-focus.ts";
import {
  readBrowserLines,
  desktopBrowserKey,
  type DesktopBrowserKey,
} from "../src/shared/browser-transport.ts";
import { connectBrowserDuplex, type BrowserDuplex } from "../src/shared/browser-duplex.ts";
import type { BrowserTabCommand, BrowserTabReply } from "../src/shared/browser-tab-management.ts";

type Page = { id: string; wc: WebContents; selected?: boolean };
/** Who may act on an attached tab. One controller at a time: Tot, the user, or nobody yet. */
export type BrowserTabController = "tot" | "you" | null;
type Attached = Page & {
  key: DesktopBrowserKey;
  relay: CdpRelayConnection | null;
  humanAt: number;
  humanRevision: number;
  agentAt: number;
  pendingCommands: number;
  /** Synthetic CDP input currently being dispatched; native events seen meanwhile are Tot's own. */
  dispatchingInput: number;
  lastRelease?: string;
  closing: boolean;
  controller: BrowserTabController;
  controlRevision: number;
  returnedToTot: boolean;
  focus: BrowserAutomationFocus;
  dispose: () => void;
};
/** Reads and session housekeeping. They never take a user's tab, and are all Tot may send after takeover. */
const PASSIVE_CDP =
  /^(?:(?!Fetch\.)[A-Za-z]+\.(?:enable|disable|get[A-Z]\w*)|DOM\.(?:describeNode|querySelector|querySelectorAll|resolveNode|requestChildNodes|pushNodesByBackendIdsToFrontend)|Page\.(?:captureScreenshot|startScreencast|stopScreencast|screencastFrameAck)|Runtime\.runIfWaitingForDebugger|Target\.setAutoAttach)$/;
const TAKEN_OVER =
  "The user took over this browser tab. When it is handed back, take a fresh snapshot of this same tab before continuing.";
const GUARDED_MOUSE = new Set(["mouseDown", "mouseUp", "mouseWheel", "contextMenu"]);
/** The page stays in Electron on this device; only native automation messages reach the host. */
export class DeviceBrowser {
  origin: string;
  fetchHost: typeof fetch;
  identityFile: string;
  label: string;
  hosting: boolean;
  create: (url: string, key: DesktopBrowserKey) => Promise<Page>;
  pages: () => Page[];
  revealPage?: (id: string) => void;
  closePage: (id: string) => Promise<unknown>;
  resizePage?: (
    id: string,
    viewport: BrowserViewport | null,
  ) => Promise<{ width: number; height: number }>;
  displayScale?: (id: string) => number;
  changed: () => void;
  painting: (id: string, enabled: boolean) => void;
  clientId?: string;
  error?: string;
  attached = new Map<string, Attached>();
  closed = false;
  controller = new AbortController();
  connection?: AbortController;
  duplex?: BrowserDuplex;
  usingDuplex = false;
  outboxBytes = 0;
  pending = new Map<string, Promise<void>>();
  private opening = new Map<string, Promise<Page>>();
  sending = false;
  outbox: Record<string, unknown>[] = [];
  constructor(options: {
    origin: string;
    fetchHost: typeof fetch;
    identityFile: string;
    label: string;
    hosting?: boolean;
    create: DeviceBrowser["create"];
    pages: DeviceBrowser["pages"];
    closePage: DeviceBrowser["closePage"];
    revealPage?: DeviceBrowser["revealPage"];
    resizePage?: DeviceBrowser["resizePage"];
    displayScale?: DeviceBrowser["displayScale"];
    changed: () => void;
    painting?: (id: string, enabled: boolean) => void;
  }) {
    Object.assign(this, options);
    this.origin = options.origin;
    this.fetchHost = options.fetchHost;
    this.identityFile = options.identityFile;
    this.label = options.label;
    this.hosting = options.hosting === true;
    this.create = options.create;
    this.pages = options.pages;
    this.closePage = options.closePage;
    this.changed = options.changed;
    this.painting = options.painting ?? (() => {});
  }
  async post(input: Record<string, unknown>) {
    const response = await this.fetchHost(`${this.origin}/api/desktop-browser`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tot-request": "1" },
      body: JSON.stringify({ clientId: this.clientId, ...input }),
      signal: AbortSignal.any([
        AbortSignal.timeout(20000),
        ...(this.connection ? [this.connection.signal] : []),
      ]),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "The device browser connection failed.");
    return value;
  }
  send(event: Record<string, unknown>) {
    if (this.closed) return;
    if (this.duplex) {
      try {
        this.duplex.send(event);
      } catch {
        this.reconnect("Browser automation is reconnecting after a channel interruption.");
      }
      return;
    }
    const size = Buffer.byteLength(JSON.stringify(event));
    // CDP can emit hundreds of small lifecycle events in one microtask. Match the
    // upstream byte-bounded transport rather than dropping valid bursts by count.
    if (this.outboxBytes + size > 16 * 1024 * 1024) {
      this.reconnect("Browser automation is reconnecting after a busy page.");
      return;
    }
    this.outboxBytes += size;
    this.outbox.push(event);
    if (!this.sending && !this.usingDuplex) {
      this.sending = true;
      queueMicrotask(() => void this.flush());
    }
  }
  async flush() {
    if (this.usingDuplex) {
      this.sending = false;
      return;
    }
    const connection = this.connection;
    try {
      while (this.outbox.length && !this.closed && connection === this.connection) {
        const events: Record<string, unknown>[] = [];
        let bytes = 0;
        while (this.outbox.length && events.length < 64) {
          const size = Buffer.byteLength(JSON.stringify(this.outbox[0]));
          if (events.length && bytes + size > 16 * 1024 * 1024) break;
          bytes += size;
          this.outboxBytes -= size;
          events.push(this.outbox.shift()!);
        }
        await this.post({ action: "events", events });
      }
    } catch (error) {
      if (connection === this.connection)
        this.reconnect(error instanceof Error ? error.message : "Browser connection failed");
    } finally {
      this.sending = false;
      if (this.outbox.length && !this.closed && !this.connection?.signal.aborted) {
        this.sending = true;
        queueMicrotask(() => void this.flush());
      }
    }
  }
  reconnect(reason: string) {
    this.outbox = [];
    this.outboxBytes = 0;
    for (const tab of this.attached.values()) {
      tab.relay = null;
      tab.focus?.reset();
    }
    this.error = reason;
    this.duplex?.close();
    this.connection?.abort();
    this.changed();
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
        this.connection = new AbortController();
        const registration = await this.post({
          action: "register",
          instanceId,
          label: this.label,
          hosting: this.hosting,
        });
        this.clientId = registration.clientId;
        this.error = undefined;
        try {
          this.changed();
        } catch {
          /* A UI refresh failure must not keep this computer's browser offline. */
        }
        if (typeof registration.ticket === "string" && registration.transport === "websocket") {
          this.usingDuplex = true;
          const connection = this.connection;
          this.duplex = await connectBrowserDuplex(
            `${this.origin}/api/desktop-browser/socket`,
            registration.ticket,
            {
              signal: AbortSignal.any([this.controller.signal, connection.signal]),
              role: "device",
              onMessage: (command) => {
                if (connection !== this.connection || connection.signal.aborted) return;
                return this.command(command, connection);
              },
            },
          );
          // Inventory can arrive immediately after ready; pending events belong to this generation.
          for (const event of this.outbox.splice(0)) this.duplex.send(event);
          this.outboxBytes = 0;
          await this.duplex.closed;
          if (!this.closed) throw new Error(this.duplex.error ?? "Browser channel disconnected.");
        } else {
          const response = await this.fetchHost(
            `${this.origin}/api/desktop-browser/stream?clientId=${encodeURIComponent(this.clientId!)}`,
            { signal: AbortSignal.any([this.controller.signal, this.connection.signal]) },
          );
          if (!response.ok || !response.body)
            throw new Error("Could not connect this computer's browser.");
          await readBrowserLines(response.body, (command) => this.command(command));
        }
      } catch (error) {
        if (!this.closed)
          this.error = error instanceof Error ? error.message : "Browser connection lost";
      }
      // Nothing in teardown may end this loop: a stopped loop leaves the app open but
      // permanently disconnected from its host.
      try {
        for (const tab of this.attached.values()) {
          tab.relay = null;
          tab.focus?.reset();
        }
        if (!this.closed) this.changed();
      } catch {
        /* Reported state catches up on the next connection. */
      }
      this.duplex?.close();
      this.connection?.abort();
      this.duplex = undefined;
      this.usingDuplex = false;
      this.outbox = [];
      this.outboxBytes = 0;
      if (!this.closed) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  share(page: Page) {
    if (this.privateContents.has(page.wc)) return Promise.resolve();
    const existing = this.pending.get(page.id);
    if (existing) return existing;
    const connection = this.connection;
    const previous = this.attached.get(page.id)?.key;
    const request = this.post({
      action: "open",
      localTabId: page.id,
      ...previous,
      url: page.wc.getURL() || "about:blank",
    })
      .then(async (key) => {
        if (connection !== this.connection || connection?.signal.aborted)
          throw new Error("Browser connection changed while sharing the tab.");
        if (page.wc.isDestroyed() || this.privateContents.has(page.wc)) {
          this.send({ type: "closed", ...key });
          return;
        }
        this.attach(page, key);
      })
      .finally(() => {
        if (this.pending.get(page.id) === request) this.pending.delete(page.id);
      });
    this.pending.set(page.id, request);
    return request;
  }
  private readonly humanPages = new WeakSet<WebContents>();
  private readonly privateContents = new WeakSet<WebContents>();
  makePrivate(page: Page) {
    this.privateContents.add(page.wc);
    const tab = this.attached.get(page.id);
    if (!tab) return;
    tab.closing = true;
    tab.humanRevision++;
    tab.relay = null;
    this.attached.delete(page.id);
    tab.dispose();
    if (!page.wc.isDestroyed() && page.wc.debugger.isAttached()) page.wc.debugger.detach();
    this.send({ type: "closed", ...tab.key });
  }
  /** `reserve` marks a tab Tot opened or claimed; otherwise the tab keeps its current holder. */
  attach(page: Page, key: DesktopBrowserKey, reserve = false) {
    if (this.privateContents.has(page.wc)) return;
    const existing = this.attached.get(page.id);
    if (existing && desktopBrowserKey(existing.key) === desktopBrowserKey(key)) {
      if (!page.wc.debugger.isAttached()) page.wc.debugger.attach("1.3");
      if (reserve && !existing.controller) this.setControl(existing, "tot");
      this.reportAttached(existing);
      return;
    }
    existing?.dispose();
    const controller = existing?.controller ?? (reserve ? "tot" : null);
    const wc = page.wc;
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const focus = new BrowserAutomationFocus(
      async (enabled) => {
        const owner = this.attached.get(page.id);
        if (wc.isDestroyed() || (owner && owner.focus !== focus)) return;
        // Hidden tabs paint only while automation needs them. Keep Chromium's normal
        // visibility and timer behavior once the tab goes idle again.
        wc.backgroundThrottling = !enabled;
        if (wc.debugger.isAttached())
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled });
      },
      (enabled) => this.painting(page.id, enabled),
    );
    const tab: Attached = {
      ...page,
      key,
      relay: null,
      humanAt: 0,
      humanRevision: 0,
      agentAt: 0,
      pendingCommands: 0,
      dispatchingInput: 0,
      closing: false,
      controller,
      controlRevision: existing?.controlRevision ?? 0,
      returnedToTot: existing?.returnedToTot ?? false,
      focus,
      dispose: () => {},
    };
    const message = (_event: unknown, method: string, params: unknown, sessionId: string) =>
      tab.relay?.event(method, params, sessionId);
    const detached = () => {
      tab.relay = null;
      focus.reset();
      this.send({ type: "detached", ...key });
    };
    // Synthetic CDP input also reaches these hooks. Events during an in-flight dispatch are Tot's
    // own; the short window covers acknowledgements that land just after the command resolves.
    const human = () => tab.dispatchingInput === 0 && Date.now() - tab.agentAt > 100;
    const input = () => {
      if (!human() || tab.controller === "tot") return;
      this.humanPages.add(tab.wc);
      tab.humanAt = Date.now();
      tab.humanRevision++;
      wc.send("tot:browser-agent-pointer", null);
    };
    // While Tot controls the tab, the user's keyboard and clicks are held back at the native
    // entry point instead of racing Tot's actions. Taking over restores them.
    const keyboard = (event: { preventDefault(): void }) => {
      if (tab.controller === "tot" && human()) event.preventDefault();
      else input();
    };
    const mouse = (event: { preventDefault(): void }, value: { type: string }) => {
      if (tab.controller === "tot" && human() && GUARDED_MOUSE.has(value.type))
        event.preventDefault();
    };
    const closed = () => {
      this.attached.delete(page.id);
      tab.dispose();
      this.send({ type: "closed", ...key });
    };
    wc.debugger.on("message", message);
    wc.debugger.on("detach", detached);
    wc.on("before-input-event", keyboard);
    wc.on("before-mouse-event", mouse);
    wc.ipc.on("tot:browser-human-input", input);
    const reopenDebugger = () => this.attach(page, key);
    wc.on("devtools-closed", reopenDebugger);
    wc.once("destroyed", closed);
    tab.dispose = () => {
      focus.close();
      // Electron has already torn down native debugger/ipc getters at destroyed.
      if (wc.isDestroyed()) return;
      wc.debugger.off("message", message);
      wc.debugger.off("detach", detached);
      wc.off("before-input-event", keyboard);
      wc.off("before-mouse-event", mouse);
      wc.ipc.off("tot:browser-human-input", input);
      wc.off("destroyed", closed);
      wc.off("devtools-closed", reopenDebugger);
    };
    this.attached.set(page.id, tab);
    if (tab.controller !== (existing?.controller ?? null) || (existing && existing.key.threadId !== key.threadId))
      this.changed();
    this.reportAttached(tab);
  }
  private reportAttached(tab: Attached) {
    this.send({ type: "attached", ...tab.key, localTabId: tab.id, ...this.controlState(tab) });
  }

  private controlState(tab: Attached) {
    return { controlledBy: tab.controller, controlRevision: tab.controlRevision, returnedToTot: tab.returnedToTot };
  }

  threadOf(pageId: string) {
    return this.attached.get(pageId)?.key.threadId;
  }
  /** The tab's single controller, as shown to the user and enforced on both input paths. */
  controlOf(pageId: string): BrowserTabController {
    return this.attached.get(pageId)?.controller ?? null;
  }
  private setControl(tab: Attached, next: BrowserTabController) {
    if (tab.controller === next) return;
    tab.returnedToTot = tab.controller === "you" && next === "tot";
    tab.controller = next;
    tab.controlRevision++;
    if (this.attached.get(tab.id) === tab) {
      this.send({ type: "control-changed", ...tab.key, ...this.controlState(tab) });
      this.changed();
    }
  }
  /** The user takes the tab from Tot. In-flight Tot input is invalidated, and new actions are refused. */
  takeOver(pageId: string) {
    const tab = this.attached.get(pageId);
    if (!tab || tab.wc.isDestroyed()) return false;
    this.humanPages.add(tab.wc);
    tab.humanAt = Date.now();
    tab.humanRevision++;
    tab.focus.reset();
    tab.wc.send("tot:browser-agent-pointer", null);
    this.setControl(tab, "you");
    return true;
  }
  /** The user returns a taken-over tab; it is Tot's again immediately, without waiting for a command. */
  handBack(pageId: string) {
    const tab = this.attached.get(pageId);
    if (tab?.controller !== "you") return false;
    tab.humanAt = 0;
    this.setControl(tab, "tot");
    return true;
  }
  relay(tab: Attached) {
    if (tab.relay) return tab.relay;
    const connection = this.connection;
    const relay = createCdpRelayConnection(
      {
        send: async (method, params, sessionId) => {
          if (tab.closing) throw new Error("This browser tab is closing on the user's request.");
          const interactive = /^(Input\.|Page\.(?:navigate|reload)|Runtime\.(evaluate|callFunctionOn))/.test(
            method,
          );
          const passive = PASSIVE_CDP.test(method);
          const revisionAtStart = tab.humanRevision;
          // After takeover only reads pass; anything that could change the page waits for hand back.
          if (!passive && tab.controller === "you") throw new Error(TAKEN_OVER);
          if (interactive) {
            if (Date.now() - tab.humanAt < 1500) {
              if (!method.startsWith("Runtime."))
                throw new Error(
                  "The user is interacting with this page. Let their input finish, then take a fresh snapshot and continue; do not reopen or reconnect the browser.",
                );
              const deadline = Date.now() + 5000;
              while (Date.now() - tab.humanAt < 1500) {
                if (Date.now() >= deadline)
                  throw new Error(
                    "The user is still interacting with this page. Observe it again once they finish; the browser session is still connected.",
                  );
                await new Promise((resolve) =>
                  setTimeout(resolve, Math.min(1500, 1500 - (Date.now() - tab.humanAt))),
                );
                if (tab.closing || this.attached.get(tab.id) !== tab)
                  throw new Error("The browser tab changed while waiting for user input.");
              }
            }
            if (method.startsWith("Input.")) tab.agentAt = Date.now();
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
          const humanRevision = tab.humanRevision;
          const started = performance.now();
          tab.pendingCommands++;
          try {
            return await tab.focus.run(async () => {
              if (interactive && humanRevision !== tab.humanRevision)
                throw new Error(
                  "The user interacted with this local browser during automation. Refresh the page observation before acting again.",
                );
              const stream = sessionId ?? "main";
              if (method === "Page.startScreencast") tab.focus.stream(stream, true);
              if (method === "Page.stopScreencast") tab.focus.stream(stream, false);
              if (method === "Page.navigate") automationPageUrl(params.url);
              if (
                method === "Page.captureScreenshot" &&
                !sessionId &&
                params.fromSurface === false &&
                params.format === "png" &&
                !params.clip
              ) {
                await waitForBrowserCapturePaint(tab.wc);
                const painted = browserCaptureSize(tab.wc);
                const data = await captureBrowserSnapshot(
                  tab.wc,
                  () =>
                    !tab.closing &&
                    this.attached.get(tab.id) === tab &&
                    tab.relay === relay &&
                    this.connection === connection &&
                    !connection?.signal.aborted &&
                    browserCaptureSize(tab.wc) === painted,
                  async () => {
                    const screenshot = await tab.wc.debugger.sendCommand("Page.captureScreenshot", {
                      ...params,
                      fromSurface: true,
                    });
                    if (typeof screenshot.data !== "string" || !screenshot.data)
                      throw new Error("The preview has not painted yet.");
                    return screenshot.data;
                  },
                  (image) => painted
                    ? cropEmulatedPreviewCapture(image, painted, this.displayScale?.(tab.id) ?? 1)
                    : image,
                );
                return { data };
              }
              // A queued viewport or focus update must finish before mapping CSS input.
              await waitForBrowserViewport(tab.wc);
              if (tab.closing || this.attached.get(tab.id) !== tab || tab.relay !== relay)
                throw new Error("This browser tab is no longer available to Tot.");
              if (!passive && tab.controller === "you") throw new Error(TAKEN_OVER);
              if (!passive && !interactive && revisionAtStart !== tab.humanRevision)
                throw new Error("The user interacted with this tab before the action ran. Inspect it again.");
              if (interactive && humanRevision !== tab.humanRevision)
                throw new Error(
                  "The user updated this page. Take a fresh snapshot and continue from their changes; the browser session is still connected.",
                );
              let value;
              try {
                // Mark dispatch time, not queue-entry time: delayed synthetic input must
                // not be mistaken for human intervention by the native/preload listeners.
                if (method.startsWith("Input.")) {
                  tab.agentAt = Date.now();
                  tab.dispatchingInput++;
                }
                value = await tab.wc.debugger.sendCommand(
                  method,
                  sessionId ? params : browserInputParams(tab.wc, method, params),
                  sessionId,
                );
              } catch (error) {
                if (method === "Page.startScreencast") tab.focus.stream(stream, false);
                throw error;
              } finally {
                if (method.startsWith("Input.")) {
                  tab.dispatchingInput--;
                  tab.agentAt = Date.now();
                }
              }
              if (interactive && humanRevision !== tab.humanRevision)
                throw new Error(
                  "The user interacted with this local browser during automation. Refresh the page observation before acting again.",
                );
              // Frame sessions use their own coordinates. Report only top-level input that ran.
              if (method === "Input.dispatchMouseEvent" && !sessionId && !tab.wc.isDestroyed() &&
                  this.attached.get(tab.id) === tab && tab.relay === relay &&
                  typeof params.x === "number" && typeof params.y === "number" &&
                  Number.isFinite(params.x) && Number.isFinite(params.y) &&
                  (params.type === "mouseMoved" || params.type === "mousePressed" || params.type === "mouseWheel"))
                tab.wc.send("tot:browser-agent-pointer", {
                  phase: params.type === "mousePressed" ? "click" : "move",
                  x: Math.max(0, params.x),
                  y: Math.max(0, params.y),
                });
              return value;
            }, method === "Page.captureScreenshot");
          } finally {
            tab.pendingCommands--;
            if (process.env.TOT_BROWSER_TIMING === "1")
              console.error(
                JSON.stringify({
                  event: "tot.browser.cdp",
                  method: /^[A-Z][A-Za-z]+\.[A-Za-z]+$/.test(method) ? method : "other",
                  elapsedMs: Math.round((performance.now() - started) * 100) / 100,
                }),
              );
          }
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
      (message) => {
        if (tab.relay === relay && connection === this.connection && !connection?.signal.aborted)
          this.send({ type: "cdp", ...tab.key, message });
      },
    );
    tab.relay = relay;
    return relay;
  }
  async command(command: Record<string, unknown>, connection = this.connection) {
    if (command.type === "heartbeat") return;
    if (command.type === "manage-tabs") {
      if (
        typeof command.requestId !== "string" ||
        command.requestId.length > 128 ||
        !["list", "close", "claim", "resize", "reveal"].includes(String(command.operation))
      )
        return;
      const reply = await this.manageTabs(command as BrowserTabCommand, connection);
      if (connection === this.connection && !connection?.signal.aborted)
        this.send({ type: "managed-tabs", requestId: command.requestId, result: reply });
      return;
    }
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
    const binding = desktopBrowserKey(key);
    const tab = [...this.attached.values()].find((item) => desktopBrowserKey(item.key) === binding);
    if (command.type === "open") {
      if (connection !== this.connection || connection?.signal.aborted) return;
      const localId = typeof command.localTabId === "string" ? command.localTabId : null;
      const existing = localId ? this.pages().find((page) => page.id === localId) : tab;
      if ((localId && !existing) || existing?.wc.isDestroyed()) {
        this.send({ type: "closed", ...key });
        return;
      }
      let page: Page | undefined = existing;
      try {
        if (!page) {
          let pending = this.opening.get(binding);
          if (!pending) {
            pending = this.create(typeof command.url === "string" ? command.url : "about:blank", key)
              .finally(() => this.opening.delete(binding));
            this.opening.set(binding, pending);
          }
          page = await pending;
        }
        if (connection !== this.connection || connection?.signal.aborted) return;
        // A page Tot creates is Tot's; reopening a known local page keeps its current holder.
        this.attach(page, key, !this.attached.has(page.id) && !localId);
      } catch (reason) {
        if (connection !== this.connection || connection?.signal.aborted) return;
        this.error =
          reason instanceof Error ? reason.message : "The browser page could not be opened.";
        this.changed();
        this.send({
          type: "error",
          ...key,
          ...(page ? { localTabId: page.id } : {}),
          message: this.error.slice(0, 2000),
        });
      }
      return;
    }
    if (!tab || tab.wc.isDestroyed()) return;
    if (command.type === "pointer") {
      if (
        connection !== this.connection ||
        connection?.signal.aborted ||
        Date.now() - tab.humanAt < 1500 ||
        !["move", "click"].includes(String(command.phase)) ||
        typeof command.x !== "number" ||
        !Number.isFinite(command.x) ||
        command.x < 0 ||
        typeof command.y !== "number" ||
        !Number.isFinite(command.y) ||
        command.y < 0
      )
        return;
      tab.wc.send("tot:browser-agent-pointer", {
        phase: command.phase,
        x: command.x,
        y: command.y,
      });
    }
    if (command.type === "cdp" && typeof command.message === "string")
      this.relay(tab).receive(command.message);
    // The host sends release when its runtime pipe changes. That ends the CDP session only;
    // a tab Tot holds stays reserved until a change of ownership.
    if (command.type === "release-control") {
      if (typeof command.releaseId !== "string") return;
      if (command.releaseId !== tab.lastRelease) {
        tab.lastRelease = command.releaseId;
        if (tab.controller === "tot") this.setControl(tab, null);
      }
      this.send({ type: "control-released", ...key, releaseId: command.releaseId });
      return;
    }
    if (command.type === "release") {
      tab.relay = null;
      tab.focus.reset();
      tab.wc.send("tot:browser-agent-pointer", null);
    }
    if (command.type === "close") await this.closePage(tab.id);
  }
  private async manageTabs(
    command: BrowserTabCommand,
    connection?: AbortController,
  ): Promise<BrowserTabReply> {
    if (connection !== this.connection || connection?.signal.aborted) return { error: "failed" };
    if (command.operation === "sign-in" || command.operation === "action") return { error: "unsupported" };
    if (command.operation === "list") {
      const pages = this.pages().filter((page) => !page.wc.isDestroyed());
      if (pages.length > 128) return { error: "failed" };
      return {
        ownedTabCleanup: true,
        tabs: pages.map((page) => ({
          localTabId: page.id,
          url: page.wc.getURL(),
          binding: this.attached.get(page.id)?.key,
          ...(page.selected && { selected: true }),
        })),
      };
    }
    if (command.operation === "resize" || command.operation === "reveal") {
      const tab = this.attached.get(command.localTabId);
      if (
        !tab ||
        tab.wc.isDestroyed() ||
        !command.binding ||
        desktopBrowserKey(tab.key) !== desktopBrowserKey(command.binding)
      )
        return { error: "changed" };
      if (command.operation === "reveal") {
        if (tab.closing || !this.revealPage) return { error: "unavailable" };
        this.revealPage(tab.id);
        return { status: "revealed" };
      }
      if (tab.closing || tab.controller !== "tot" || tab.pendingCommands > 0)
        return { error: "busy" };
      if (!this.resizePage) return { error: "failed" };
      try {
        const viewport = browserViewport(command.viewport as BrowserViewport | null);
        return { status: "resized", viewport: await this.resizePage(tab.id, viewport) };
      } catch {
        return { error: "resize-failed" };
      }
    }
    if (typeof command.localTabId !== "string" || typeof command.expectedUrl !== "string")
      return { error: "failed" };
    const page = this.pages().find((page) => page.id === command.localTabId);
    if (!page || page.wc.isDestroyed()) return { status: "already-closed" };
    const tab = this.attached.get(page.id);
    if (command.operation === "close") {
      // Unattended cleanup checks the live binding. An explicitly authorized close
      // uses the local page ID even if navigation or input happened since listing.
      if (command.expectedOwner) {
        if (!tab || desktopBrowserKey(command.expectedOwner) !== desktopBrowserKey(tab.key))
          return { error: "changed" };
        if (tab.controller === "you" || tab.pendingCommands > 0) return { error: "busy" };
        if (this.humanPages.has(page.wc) || this.privateContents.has(page.wc)) return { error: "protected" };
      }
      if (tab) tab.closing = true;
      try {
        await this.closePage(page.id);
        return { status: "closed" };
      } catch {
        return { error: "failed" };
      } finally {
        if (tab) tab.closing = false;
      }
    }
    if (
      !tab ||
      tab.closing ||
      tab.controller === "you" ||
      tab.pendingCommands > 0 ||
      Date.now() - tab.humanAt < 1500 ||
      Date.now() - tab.agentAt < 1500
    )
      return { error: "busy" };
    if (page.wc.getURL() !== command.expectedUrl) return { error: "changed" };
    const validKey = (key: unknown): key is DesktopBrowserKey =>
      Boolean(
        key &&
        typeof key === "object" &&
        typeof (key as DesktopBrowserKey).threadId === "string" &&
        (key as DesktopBrowserKey).threadId.length > 0 &&
        typeof (key as DesktopBrowserKey).tabId === "string" &&
        (key as DesktopBrowserKey).tabId.length > 0,
      );
    if (
      !validKey(command.previous) ||
      !validKey(command.target) ||
      desktopBrowserKey(tab.key) !== desktopBrowserKey(command.previous)
    )
      return { error: "changed" };
    if (desktopBrowserKey(command.previous) === desktopBrowserKey(command.target)) {
      this.setControl(tab, "tot");
      return { status: "claimed" };
    }
    // Rebind only the debugger identity. The page, login, URL and foreground stay intact.
    tab.relay = null;
    tab.wc.send("tot:browser-agent-pointer", null);
    this.send({ type: "detached", ...tab.key });
    this.attach(page, command.target, true);
    return { status: "claimed" };
  }
  stop() {
    this.closed = true;
    this.controller.abort();
    this.duplex?.close();
    this.connection?.abort();
    this.outbox = [];
    this.outboxBytes = 0;
    for (const tab of this.attached.values()) tab.dispose();
    this.attached.clear();
  }
}
