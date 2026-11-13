// Adapted from T3 Code (MIT), packages/client-runtime/src/{connection/supervisor,state/threads}.ts.
// Copyright (c) 2026 T3 Tools Inc. See LICENSE.t3.
// Tot owns this lifecycle; it talks only to the authenticated Tot host.
import { ChatAccessRequired, type ChatRpc } from "./rpc.ts";

// The reference allows slow snapshot/replay loading separately from socket establishment.
const SYNCHRONIZATION_TIMEOUT_MS = 75000;

type SyncView = {
  status: () => string;
  connect: (
    current: () => boolean,
    progress: () => void,
  ) => { cancel: () => void; done: Promise<unknown> };
  disconnected: (error: Error) => void;
};

export class ThreadSync {
  private active = false;
  private generation = 0;
  private failures = 0;
  private waiting = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private stream: { cancel: () => void; done: Promise<unknown> } | undefined;
  private checking: Promise<void> | undefined;

  private readonly rpc: ChatRpc;
  private readonly view: SyncView;
  constructor(rpc: ChatRpc, view: SyncView) {
    this.rpc = rpc;
    this.view = view;
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.connect();
  }

  synchronized() {
    this.waiting = false;
    clearTimeout(this.syncTimer);
    this.failures = 0;
  }

  private connect() {
    if (!this.active) return;
    const generation = ++this.generation;
    this.waiting = true;
    const current = () => this.active && generation === this.generation;
    const progress = () => {
      if (!this.waiting) return;
      clearTimeout(this.syncTimer);
      let deadline = Date.now() + SYNCHRONIZATION_TIMEOUT_MS;
      const expired = () => {
        if (!current()) return;
        // A sleeping page cannot observe failure. Give it a fresh window after waking.
        if (Date.now() > deadline + 1000) {
          deadline = Date.now() + SYNCHRONIZATION_TIMEOUT_MS;
          this.syncTimer = setTimeout(expired, SYNCHRONIZATION_TIMEOUT_MS);
          return;
        }
        // A stuck thread subscription must not retire a healthy transport or uncertain sends.
        this.reconnect(false);
      };
      this.syncTimer = setTimeout(expired, SYNCHRONIZATION_TIMEOUT_MS);
    };
    progress();
    this.stream = this.view.connect(current, progress);
    const ended = (error: Error) => {
      if (!current()) return;
      clearTimeout(this.syncTimer);
      this.view.disconnected(error);
      if (error instanceof ChatAccessRequired) return;
      // Equal jitter, as in the reference supervisor, avoids synchronized reconnect storms.
      const ceiling = Math.min(15000, 500 * 2 ** Math.min(this.failures++, 5));
      this.retryTimer = setTimeout(
        () => this.connect(),
        Math.round((ceiling / 2) * (1 + Math.random())),
      );
    };
    void this.stream.done.then(
      () => ended(new Error("The conversation stream ended.")),
      (error: Error) => ended(error),
    );
  }

  reconnect = (reset = true) => {
    if (!this.active) return;
    this.retire();
    if (reset) this.rpc.reset();
    this.connect();
  };

  resume = (): Promise<void> => {
    if (!this.active || ["connecting", "synchronizing"].includes(this.view.status()))
      return Promise.resolve();
    if (this.checking) return this.checking;
    const generation = this.generation;
    const attempt = (async () => {
      if (this.view.status() === "live" && (await this.rpc.checkConnection())) return;
      if (this.active && generation === this.generation) this.reconnect();
    })().finally(() => {
      if (this.checking === attempt) this.checking = undefined;
    });
    this.checking = attempt;
    return attempt;
  };

  offline = () => {
    // Like the reference supervisor, treat browser connectivity as a hint.
    // A false offline report must not cancel an accepted, in-flight message.
    void this.resume();
  };

  private retire() {
    this.generation++;
    clearTimeout(this.retryTimer);
    clearTimeout(this.syncTimer);
    this.stream?.cancel();
    this.stream = undefined;
    this.checking = undefined;
  }

  stop() {
    this.active = false;
    this.retire();
  }
}
