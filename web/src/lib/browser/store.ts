import type { ChatRpc } from "../chat/rpc.ts";
import { browserKey, type BrowserEvent, type BrowserTab } from "./types.ts";

export type BrowserState = { tabs: BrowserTab[]; error: string | null; connected: boolean };
export const EMPTY_BROWSERS: BrowserState = { tabs: [], error: null, connected: false };

/** Native T3 owns tabs and control. Tot mirrors exact thread/tab identities, never another environment. */
export class SharedBrowsers {
  private state: BrowserState = EMPTY_BROWSERS;
  private listeners = new Set<() => void>();
  private threads = new Set<string>();
  private epoch: string | null = null;
  private revisions = new Map<string, number>();
  private stream?: ReturnType<ChatRpc["subscribe"]>;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = true;
  private generation = 0;
  readonly environmentId: string;
  readonly threadId: string;
  readonly rpc: ChatRpc;
  constructor(environmentId: string, threadId: string, rpc: ChatRpc) {
    this.environmentId = environmentId;
    this.threadId = threadId;
    this.rpc = rpc;
    this.threads.add(threadId);
  }
  key = (tab: Pick<BrowserTab, "threadId" | "tabId">) =>
    browserKey(this.environmentId, tab.threadId, tab.tabId);
  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(next: Partial<BrowserState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
  private adopt(tab: BrowserTab) {
    if (!this.threads.has(tab.threadId) || tab.runtime !== "server" || tab.desktopRequired) return;
    const key = this.key(tab);
    this.set({ tabs: [...this.state.tabs.filter((item) => this.key(item) !== key), tab] });
  }
  allowThreads(threadIds: string[]) {
    for (const id of threadIds)
      if (!this.threads.has(id)) {
        this.threads.add(id);
        if (!this.stopped) void this.refresh(id).catch((error) => this.failed(error));
      }
  }
  /** A new server epoch belongs to every allowed thread. Refresh the others instead of publishing an empty list. */
  private noteEpoch(epoch: string, exceptThread: string) {
    if (this.epoch === epoch) return false;
    this.epoch = epoch;
    this.revisions.clear();
    for (const id of this.threads)
      if (id !== exceptThread) void this.refresh(id).catch((error) => this.failed(error));
    return true;
  }
  receive = (event: BrowserEvent) => {
    if (this.stopped || !this.threads.has(event.threadId)) return;
    if (this.noteEpoch(event.serverEpoch, event.threadId))
      this.set({ tabs: this.state.tabs.filter((tab) => tab.threadId !== event.threadId) });
    if (event.revision <= (this.revisions.get(event.threadId) ?? -1)) return;
    this.revisions.set(event.threadId, event.revision);
    if (event.type === "opened" || event.type === "navigated" || event.type === "resized")
      this.adopt(event.snapshot);
    else if (event.type === "closed")
      this.set({ tabs: this.state.tabs.filter((tab) => this.key(tab) !== this.key(event)) });
    else if (event.type === "failed") {
      const tab = this.state.tabs.find((tab) => this.key(tab) === this.key(event));
      if (tab)
        this.adopt({
          ...tab,
          navStatus: {
            _tag: "LoadFailed",
            url: event.url,
            title: event.title,
            code: event.code,
            description: event.description,
          },
        });
    }
  };
  async refresh(threadId = this.threadId) {
    if (!this.threads.has(threadId))
      throw new Error("This browser thread is outside Tot's conversation.");
    const generation = this.generation;
    const epoch = this.epoch;
    const list = await this.rpc.request("preview.list", { threadId });
    if (this.stopped || generation !== this.generation) return;
    // A previous server's slow list must not replace events from a new server.
    if (this.epoch !== epoch && this.epoch !== list.serverEpoch) return;
    if (this.epoch === list.serverEpoch && list.revision < (this.revisions.get(threadId) ?? -1))
      return;
    this.noteEpoch(list.serverEpoch, threadId);
    this.revisions.set(threadId, list.revision);
    this.set({
      connected: true,
      error: null,
      tabs: [
        ...this.state.tabs.filter((tab) => tab.threadId !== threadId),
        ...list.sessions.filter(
          (tab) => tab.threadId === threadId && tab.runtime === "server" && !tab.desktopRequired,
        ),
      ],
    });
  }
  failed(error: unknown) {
    this.set({ error: error instanceof Error ? error.message : "Browser connection failed." });
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.generation++;
    const connect = () => {
      if (this.stopped) return;
      const generation = ++this.generation;
      const stream = this.rpc.subscribe("subscribePreviewEvents", {}, (event) => {
        if (generation === this.generation) this.receive(event);
      });
      this.stream = stream;
      void Promise.all([...this.threads].map((id) => this.refresh(id))).catch((error) =>
        generation === this.generation ? this.failed(error) : undefined,
      );
      void stream.done
        .catch((error) => {
          if (!this.stopped && generation === this.generation) this.failed(error);
        })
        .finally(() => {
          if (this.stopped || this.stream !== stream) return;
          this.generation++;
          this.set({ connected: false });
          this.timer = setTimeout(connect, 1500);
        });
    };
    connect();
  }
  stop() {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.timer);
    this.stream?.cancel();
    this.stream = undefined;
    this.set({ connected: false });
  }
  async open(url?: string) {
    const tab = await this.rpc.request(
      "preview.open",
      {
        threadId: this.threadId,
        runtime: "server",
        profileId: "default",
        reveal: true,
        ...(url ? { url } : {}),
      },
      { mutation: true },
    );
    if (tab.threadId !== this.threadId || tab.runtime !== "server" || tab.desktopRequired)
      throw new Error("The browser returned another thread's tab.");
    // An event may have navigated or closed this tab while its open reply was in flight.
    await this.refresh().catch((error) => this.failed(error));
    return tab;
  }
  async close(key: string) {
    const tab = this.state.tabs.find((tab) => this.key(tab) === key);
    if (!tab) return;
    await this.rpc.request(
      "preview.close",
      { threadId: tab.threadId, tabId: tab.tabId },
      { mutation: true },
    );
    this.set({ tabs: this.state.tabs.filter((item) => this.key(item) !== key) });
  }
}
