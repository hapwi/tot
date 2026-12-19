import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { writeEvent } from "../event-stream.ts";
import type { T3ChatClient } from "./t3-client.ts";
import { boundedRecentHistory, maxThreadHistoryFrameBytes, scopedHistoryFrame } from "./thread-history-delta.ts";

const changed = "event: thread-changed\ndata: threads\n\n";
const interval = 150;

type Reader = {
  response: ServerResponse;
  authorized: () => boolean;
  suggestions?: boolean;
  content?: {
    load: (sequence: number) => Promise<unknown>;
    compact?: boolean;
    base?: NonNullable<Parameters<typeof scopedHistoryFrame>[0]>;
    pending?: number;
    loading?: boolean;
    digest?: string;
  };
};
type Subscription = {
  readers: Set<Reader>;
  abort: AbortController;
  sequence: number;
  ready: boolean;
  suggestionFrame?: string;
  followingSuggestions?: boolean;
  cooldown?: { timer: ReturnType<typeof setTimeout>; dirty: boolean };
};

// The RPC sequence orders wakeups, not transcript rows. Only the host's authorized
// history view can supply content. Reconnect starts with a replacement history window.
export class ThreadUpdates {
  private subscriptions = new Map<string, Subscription>();
  private mainView?: { threadId: string; abort: AbortController };
  private compactReaders = new Set<Reader>();
  private rpc: Pick<T3ChatClient, "request">;

  constructor(rpc: Pick<T3ChatClient, "request">) {
    this.rpc = rpc;
  }

  // Main's coordinator stays subscribed in the background. Share a separate
  // presence signal across visible clients without opening a second transcript.
  setMainView(threadId: string | null) {
    if (this.mainView?.threadId === threadId) return;
    this.mainView?.abort.abort();
    this.mainView = undefined;
    if (!threadId) return;
    const view = { threadId, abort: new AbortController() };
    this.mainView = view;
    void this.rpc.request("orchestration.subscribeThread", {
      threadId, viewer: "presence", changesOnly: true, acceptMinimalSnapshot: true,
    }, { signal: view.abort.signal, onItem: () => {} }).catch(() => {}).finally(() => {
      // The next host heartbeat restores presence after a backend reconnect.
      if (this.mainView === view) this.mainView = undefined;
    });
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
    if (reader.content?.compact && this.compactReaders.size < 32) this.compactReaders.add(reader);
    reader.response.once("close", () => {
      this.compactReaders.delete(reader);
      if (reader.content) reader.content.base = undefined;
      current.readers.delete(reader);
      if (!current.readers.size) this.closeSubscription(key, current);
    });
    if (start) this.follow(key, threadId, current);
    else if (current.ready) this.refresh(reader, current.sequence);
    if (reader.suggestions) {
      if (current.suggestionFrame) this.write(reader, current.suggestionFrame);
      if (!current.followingSuggestions) this.followSuggestions(threadId, current);
    }
    return true;
  }

  // Share one optional stream across desktop readers. Older hosts may only support history.
  private followSuggestions(threadId: string, current: Subscription) {
    current.followingSuggestions = true;
    void this.rpc.request("orchestration.subscribePromptSuggestion", { threadId }, {
      signal: current.abort.signal,
      onItem: (item) => {
        if (current.abort.signal.aborted) return;
        const hint = item?.text.trim() ? { threadId, runId: item.runId, text: item.text.trim() } : null;
        const frame = `event: prompt-suggestion\ndata: ${JSON.stringify(hint)}\n\n`;
        current.suggestionFrame = frame;
        for (const reader of current.readers)
          if (reader.suggestions) this.write(reader, frame);
      },
    }).catch(() => {}).finally(() => {
      current.followingSuggestions = false;
      current.suggestionFrame = undefined;
    });
  }

  heartbeat() {
    for (const current of this.subscriptions.values())
      if (current.ready)
        for (const reader of current.readers) this.write(reader, ": heartbeat\n\n");
  }

  close() {
    this.setMainView(null);
    for (const [key, current] of this.subscriptions) this.closeSubscription(key, current);
  }

  private write(reader: Reader, frame: string) {
    if (reader.response.destroyed || reader.response.writableEnded) return;
    if (!reader.authorized()) this.revoke(reader);
    else writeEvent(reader.response, frame);
  }

  private revoke(reader: Reader) {
    // Unlike end(), destroy() drops bytes still queued for a reader without access.
    if (reader.content) reader.response.destroy();
    else reader.response.end();
  }

  private refresh(reader: Reader, sequence: number) {
    const content = reader.content;
    if (!content) return this.write(reader, changed);
    if (reader.response.destroyed || reader.response.writableEnded) return;
    content.pending = sequence;
    if (content.loading) {
      if (!reader.authorized()) this.revoke(reader);
      return;
    }
    content.loading = true;
    void (async () => {
      try {
        while (content.pending !== undefined && !reader.response.destroyed && !reader.response.writableEnded) {
          const id = content.pending;
          content.pending = undefined;
          if (!reader.authorized()) { this.revoke(reader); break; }
          const page = await content.load(id);
          if (reader.response.destroyed || reader.response.writableEnded) break;
          if (!reader.authorized()) { this.revoke(reader); break; }
          const boundedPage = this.compactReaders.has(reader) ? boundedRecentHistory(page) : null;
          const data = page == null ? null : JSON.stringify(boundedPage ?? page);
          if (!data || Buffer.byteLength(data) > maxThreadHistoryFrameBytes) {
            content.digest = undefined;
            content.base = undefined;
            writeEvent(reader.response, changed);
            continue;
          }
          const digest = createHash("sha256").update(data).digest("hex");
          if (digest === content.digest) continue;
          content.digest = digest;
          if (boundedPage) {
            const payload = scopedHistoryFrame(content.base, id, boundedPage);
            if (Buffer.byteLength(payload) <= maxThreadHistoryFrameBytes) {
              if (writeEvent(reader.response, `id: ${id}\nevent: thread-history-v1\ndata: ${payload}\n\n`))
                content.base = { sequence: id, page: boundedPage };
              continue;
            }
          }
          content.base = undefined;
          writeEvent(reader.response, `id: ${id}\nevent: thread-history\ndata: ${data}\n\n`);
        }
      } catch {
        // Projection unavailable. Let the existing history reader classify the failure.
        content.digest = undefined;
        content.base = undefined;
        this.write(reader, changed);
      } finally {
        content.loading = false;
        if (content.pending !== undefined) this.refresh(reader, content.pending);
      }
    })();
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
    for (const reader of current.readers) this.refresh(reader, current.sequence);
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
          acceptMinimalSnapshot: true,
          changesOnly: true,
          viewer: "visible",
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
              for (const reader of current.readers) this.refresh(reader, sequence);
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
