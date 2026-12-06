import type { ServerResponse } from "node:http";
import { writeEvent } from "../event-stream.ts";
import type { T3ChatClient } from "./t3-client.ts";

const changed = "event: thread-changed\ndata: threads\n\n";
const interval = 150;

type Reader = { response: ServerResponse; authorized: () => boolean };
type Subscription = {
  readers: Set<Reader>;
  abort: AbortController;
  sequence: number;
  ready: boolean;
  cooldown?: { timer: ReturnType<typeof setTimeout>; dirty: boolean };
};

// The RPC's cursor orders dirty signals. The reader's history cursor, not the stream,
// owns transcript recovery. No upstream message, reasoning, or attachment travels here.
export class ThreadUpdates {
  private subscriptions = new Map<string, Subscription>();
  private rpc: Pick<T3ChatClient, "request">;

  constructor(rpc: Pick<T3ChatClient, "request">) {
    this.rpc = rpc;
  }

  open(environmentId: string, threadId: string, reader: Reader) {
    const key = JSON.stringify([environmentId, threadId]);
    let subscription = this.subscriptions.get(key);
    if (!subscription && this.subscriptions.size >= 32) return false;
    reader.response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    const start = !subscription;
    if (!subscription) {
      subscription = {
        readers: new Set(),
        abort: new AbortController(),
        sequence: -1,
        ready: false,
      };
      this.subscriptions.set(key, subscription);
    }
    const current = subscription;
    current.readers.add(reader);
    reader.response.once("close", () => {
      current.readers.delete(reader);
      if (!current.readers.size) this.closeSubscription(key, current);
    });
    if (start) this.follow(key, threadId, current);
    else if (current.ready) this.write(reader, changed);
    return true;
  }

  heartbeat() {
    for (const current of this.subscriptions.values())
      if (current.ready)
        for (const reader of current.readers) this.write(reader, ": heartbeat\n\n");
  }

  close() {
    for (const [key, current] of this.subscriptions) this.closeSubscription(key, current);
  }

  private write(reader: Reader, frame: string) {
    if (!reader.authorized()) reader.response.end();
    else writeEvent(reader.response, frame);
  }

  private closeSubscription(key: string, current: Subscription) {
    if (this.subscriptions.get(key) !== current) return;
    this.subscriptions.delete(key);
    clearTimeout(current.cooldown?.timer);
    current.abort.abort();
    for (const reader of current.readers) reader.response.end();
  }

  private notify(current: Subscription) {
    const cooldown = {
      dirty: false,
      timer: setTimeout(() => {
        current.cooldown = undefined;
        if (cooldown.dirty) this.notify(current);
      }, interval),
    };
    cooldown.timer.unref();
    current.cooldown = cooldown;
    for (const reader of current.readers) this.write(reader, changed);
  }

  private follow(key: string, threadId: string, current: Subscription) {
    const opening = setTimeout(() => this.closeSubscription(key, current), 12000);
    opening.unref();
    void this.rpc
      .request(
        "orchestration.subscribeThread",
        {
          threadId,
          acceptBoundedSnapshot: true,
          acceptCompactTurnItems: true,
        },
        {
          signal: current.abort.signal,
          onItem: (item) => {
            if (current.abort.signal.aborted || item.kind === "synchronized") return;
            const sequence = item.kind === "snapshot" ? item.snapshotSequence : item.sequence;
            if (!Number.isSafeInteger(sequence) || sequence <= current.sequence) return;
            current.sequence = sequence;
            if (item.kind === "snapshot") {
              if (item.projection.thread.id !== threadId) {
                this.closeSubscription(key, current);
                return;
              }
              clearTimeout(opening);
              current.ready = true;
              for (const reader of current.readers) this.write(reader, changed);
              return;
            }
            if (!current.ready) return;
            if (current.cooldown) current.cooldown.dirty = true;
            else this.notify(current);
          },
        },
      )
      .catch(() => {})
      .finally(() => {
        clearTimeout(opening);
        this.closeSubscription(key, current);
      });
  }
}
