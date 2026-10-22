import type { Connections } from "./connections.ts";
import type { T3 } from "./t3.ts";
import type { WorkerStream } from "./provider/worker-stream.ts";

type Slot = `env-${string}`;

/**
 * Live event streams for additional worker environments. Each remote has its own WorkerStream with
 * its own read grant, so a completion on that computer wakes the one Tot conversation. Streams exist
 * for every registered remote that is connected, including ones turned off for new work, because
 * their running work still has to report back.
 */
export class EnvironmentStreams {
  streams = new Map<Slot, WorkerStream>();
  connections: Connections;
  make: (client: T3, slot: Slot) => WorkerStream;

  constructor(connections: Connections, make: (client: T3, slot: Slot) => WorkerStream) {
    this.connections = connections;
    this.make = make;
  }
  /** Matches streams to the registry; a removed or reauthorized environment gets a fresh stream. */
  sync() {
    const live = new Set<string>();
    for (const [slot, client] of this.connections.remotes) {
      live.add(slot);
      const existing = this.streams.get(slot as Slot);
      if (existing && existing.worker === client) continue;
      existing?.close();
      this.streams.set(slot as Slot, this.make(client, slot as Slot));
    }
    for (const [slot, stream] of this.streams)
      if (!live.has(slot)) {
        stream.close();
        this.streams.delete(slot);
      }
  }
  stream(slot: string) {
    this.sync();
    const stream = this.streams.get(slot as Slot);
    if (!stream) throw new Error("That worker environment is no longer registered.");
    return stream;
  }
  /** Stores the supported orchestration:read pairing for one remote. The code is never kept. */
  authorize(slot: string, credential: string) {
    return this.stream(slot).authorize({ credential });
  }
  view(slot: string) {
    const view = this.streams.get(slot as Slot)?.view();
    return view
      ? {
          authenticated: view.authenticated,
          phase: view.state.phase,
          reason: view.state.reason ?? null,
        }
      : null;
  }
  /** Called on the host's recovery tick, next to the primary stream. */
  tick() {
    this.sync();
    for (const stream of this.streams.values()) {
      void stream.recover();
      void stream.wake();
    }
  }
  close() {
    for (const stream of this.streams.values()) stream.close();
    this.streams.clear();
  }
}
