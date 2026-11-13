import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { ThreadWatches, type WatchOwner, type WatchBatch } from "./thread-watches.ts";
import type { FleetWatchThread } from "../shared/host-links.ts";
import { WatchSnapshotBuffer } from "../host-watch-stream.ts";
import { errorMessage, isRecord } from "../shared/json.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Peer = {
  watches: ThreadWatches<FleetWatchThread>;
  subscription: { close(): void } | null;
  identity: string | null;
  connected: boolean;
  revision: number;
};

/** Peer reports belong to the primary conversation, while observations stay in separate host namespaces. */
export class PeerWatches {
  readonly chat: T3ChatCoordinator;
  readonly current: () => WatchOwner | null;
  readonly deliver: (owner: WatchOwner, batch: WatchBatch) => Promise<boolean>;
  readonly peers = new Map<string, Peer>();
  constructor(
    chat: T3ChatCoordinator,
    current: () => WatchOwner | null,
    deliver: (owner: WatchOwner, batch: WatchBatch) => Promise<boolean>,
  ) {
    this.chat = chat;
    this.current = current;
    this.deliver = deliver;
  }
  private owner(id: string): WatchOwner | null {
    const current = this.current(),
      record = this.chat.hostLinks?.records().find((record) => record.id === id);
    return current && record ? { ...current, environmentId: record.environmentId } : null;
  }
  private peer(id: string) {
    let peer = this.peers.get(id);
    if (!peer) {
      peer = {
        subscription: null,
        identity: null,
        connected: false,
        revision: 0,
        watches: new ThreadWatches<FleetWatchThread>(
          this.chat.store,
          () => this.owner(id),
          () => true,
          (thread) =>
            Boolean(
              this.chat.store.db
                .prepare(
                  "SELECT 1 FROM settings, json_each(settings.value) AS worker WHERE settings.key GLOB 'workers:*' AND json_extract(worker.value,'$.environmentId')=? AND json_extract(worker.value,'$.threadId')=? AND json_extract(worker.value,'$.runId')=? LIMIT 1",
                )
                .get(this.owner(id)?.environmentId ?? "", thread.id, thread.latestRunId),
            ),
          `host:${id}`,
          {
            hostId: id,
            hostLabel:
              this.chat.hostLinks?.records().find((record) => record.id === id)?.label ??
              "Tot host",
          },
        ),
      };
      this.peers.set(id, peer);
    }
    return peer;
  }
  view() {
    return (this.chat.hostLinks?.records() ?? []).flatMap((record) => {
      const owner = this.owner(record.id);
      return owner
        ? [{ hostId: record.id, label: record.label, ...this.peer(record.id).watches.view(owner) }]
        : [];
    });
  }
  canDeliver(batchId: string) {
    for (const [id, peer] of this.peers) {
      const owner = this.owner(id);
      if (!owner || !peer.connected || peer.watches.state(owner).batch?.id !== batchId) continue;
      try {
        this.chat.hostLinks!.require(id);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
  async configure(input: unknown, assertCurrent: () => void) {
    if (!isRecord(input) || typeof input.hostId !== "string")
      throw new Error("Choose an exact paired Tot hostId.");
    const id = input.hostId;
    const record = this.chat.hostLinks?.records().find((record) => record.id === id),
      owner = this.owner(id);
    if (!record || !owner) throw new Error("That Tot host is not linked to this conversation.");
    if (input.environmentId !== undefined && input.environmentId !== record.environmentId)
      throw new Error("The watch host and environment do not match. No other host was used.");
    const action = String(input.action),
      peer = this.peer(id);
    const revision = peer.revision;
    const snapshot = ["watch", "watch_all"].includes(action)
      ? await this.chat.hostLinks!.watchSnapshot(id, assertCurrent)
      : undefined;
    assertCurrent();
    if (revision !== peer.revision)
      throw new Error("Watch settings changed during enrollment. Existing watches were kept.");
    if (action !== "read") peer.revision++;
    const result = peer.watches.configure(
      owner,
      action,
      typeof input.threadId === "string" ? input.threadId : undefined,
      snapshot,
    );
    const state = peer.watches.state(owner);
    if (!state.all && !Object.keys(state.threads).length) this.disconnect(peer);
    return { hostId: id, label: record.label, ...result };
  }
  clear(assertCurrent: () => void) {
    for (const record of this.chat.hostLinks?.records() ?? []) {
      const owner = this.owner(record.id);
      if (!owner) continue;
      assertCurrent();
      const peer = this.peer(record.id);
      peer.revision++;
      peer.watches.configure(owner, "unwatch_all");
      this.disconnect(peer);
    }
  }
  async tick() {
    const current = this.current(),
      links = this.chat.hostLinks;
    if (!current || !links) {
      this.disconnectAll();
      return;
    }
    const records = links.records();
    for (const [id, peer] of this.peers)
      if (!records.some((record) => record.id === id)) {
        this.disconnect(peer);
        this.peers.delete(id);
      }
    for (const record of records) {
      const owner = this.owner(record.id);
      if (!owner) continue;
      const peer = this.peer(record.id),
        state = peer.watches.state(owner);
      if (!state.all && !Object.keys(state.threads).length && !state.batch) {
        this.disconnect(peer);
        continue;
      }
      try {
        links.require(record.id);
        const identity = hash([owner, record]);
        if (identity !== peer.identity) this.disconnect(peer);
        if (!peer.subscription) {
          const buffer = new WatchSnapshotBuffer();
          peer.identity = identity;
          peer.subscription = links.subscribe(
            record.id,
            state.cursor,
            (event) => {
              if (peer.identity !== identity || hash(this.owner(record.id)) !== hash(owner)) return;
              const snapshot = buffer.accept(event);
              if (snapshot) {
                const known = peer.watches.state(owner).threads;
                peer.watches.observe(
                  owner,
                  [
                    ...snapshot.threads,
                    ...snapshot.archivedThreads.filter((thread) => Object.hasOwn(known, thread.id)),
                  ],
                  snapshot.snapshotSequence,
                );
                peer.connected = true;
              } else if (event.kind === "thread")
                peer.watches.observe(owner, [event.thread], event.sequence);
              else if (event.kind === "cursor") peer.watches.observe(owner, [], event.sequence);
            },
            (reason) => {
              if (peer.identity !== identity) return;
              this.disconnect(peer);
              if (hash(this.owner(record.id)) === hash(owner)) this.error(peer, owner, reason);
            },
          );
        }
        if (peer.connected)
          // Flushes deliver into the same coordinator conversation and must preserve notification order.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await peer.watches.flush(owner, (batch) => this.deliver(current, batch));
      } catch (error) {
        this.disconnect(peer);
        if (hash(this.owner(record.id)) === hash(owner))
          this.error(peer, owner, errorMessage(error).slice(0, 400));
      }
    }
  }
  private error(peer: Peer, owner: WatchOwner, error: string) {
    const state = peer.watches.state(owner);
    if (state.error !== error) peer.watches.save(owner, { ...state, error });
  }
  private disconnect(peer: Peer) {
    const subscription = peer.subscription;
    peer.subscription = null;
    peer.identity = null;
    peer.connected = false;
    subscription?.close();
  }
  disconnectAll() {
    for (const peer of this.peers.values()) this.disconnect(peer);
  }
  close() {
    this.disconnectAll();
    this.peers.clear();
  }
}
