import { T3ChatClient } from "./chat/t3-client.ts";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { FleetWatchEvent, FleetWatchThread } from "./shared/host-links.ts";
import type { WatchedThread } from "./chat/thread-watches.ts";
import { isRecord } from "./shared/json.ts";

const statuses = new Set([
  "idle",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);
const kinds = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
  "dynamic_tool_call",
  "user_input",
  "auth_refresh",
]);
const smallText = (value: unknown, limit = 200): value is string =>
  typeof value === "string" && value.length <= limit;
function validThread(value: unknown): value is FleetWatchThread {
  if (
    !isRecord(value) ||
    !smallText(value.id) ||
    !value.id ||
    !smallText(value.projectId) ||
    !value.projectId ||
    !smallText(value.title) ||
    !(value.latestRunId === null || smallText(value.latestRunId)) ||
    typeof value.status !== "string" ||
    !statuses.has(value.status) ||
    !(value.lastError === null || smallText(value.lastError, 1000))
  )
    return false;
  const request = value.pendingRuntimeRequest,
    message = value.latestVisibleMessage;
  return (
    (request === null ||
      (isRecord(request) &&
        smallText(request.id) &&
        typeof request.kind === "string" &&
        kinds.has(request.kind) &&
        smallText(request.createdAt))) &&
    (message === null ||
      (isRecord(message) &&
        smallText(message.id) &&
        ["user", "assistant", "system"].includes(String(message.role)) &&
        smallText(message.text, 1000) &&
        smallText(message.updatedAt)))
  );
}
export function checkedWatchEvent(value: unknown, environmentId: string): FleetWatchEvent {
  if (
    !isRecord(value) ||
    value.environmentId !== environmentId ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) < 0
  )
    throw new Error("The Tot host watch identity or cursor changed.");
  if (["snapshot-start", "snapshot-end", "cursor"].includes(String(value.kind)))
    return value as FleetWatchEvent;
  if (value.kind === "thread" && typeof value.archived === "boolean" && validThread(value.thread))
    return value as FleetWatchEvent;
  if (
    value.kind === "snapshot-part" &&
    typeof value.archived === "boolean" &&
    Array.isArray(value.threads) &&
    value.threads.length <= 50 &&
    value.threads.every(validThread)
  )
    return value as FleetWatchEvent;
  throw new Error("The Tot host returned an invalid watch frame.");
}
function observation(thread: WatchedThread): FleetWatchThread {
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title.slice(0, 200),
    latestRunId: thread.latestRunId,
    status: thread.status,
    pendingRuntimeRequest: thread.pendingRuntimeRequest
      ? {
          id: thread.pendingRuntimeRequest.id,
          kind: thread.pendingRuntimeRequest.kind,
          createdAt: thread.pendingRuntimeRequest.createdAt,
        }
      : null,
    latestVisibleMessage: thread.latestVisibleMessage
      ? {
          id: thread.latestVisibleMessage.id,
          role: thread.latestVisibleMessage.role,
          updatedAt: thread.latestVisibleMessage.updatedAt,
          text: thread.latestVisibleMessage.text.slice(0, 1000),
        }
      : null,
    lastError: thread.lastError?.slice(0, 1000) ?? null,
  };
}

/** Native shell updates, filtered on the serving host. One stream is independent of its desktop. */
export function serveHostWatch(
  chat: T3ChatCoordinator,
  environmentId: string,
  afterSequence: number | undefined,
  onItem: (item: FleetWatchEvent) => void,
  onEnd: () => void,
  assertCurrent: () => void,
) {
  if (
    chat.rpc.runtime().environmentId !== environmentId ||
    (afterSequence !== undefined && (!Number.isSafeInteger(afterSequence) || afterSequence < 0))
  )
    throw new Error("Choose the exact Tot environment and a valid watch cursor.");
  const client = new T3ChatClient(chat.store);
  let closed = false;
  const projects = new Set<string>();
  const close = () => {
    if (closed) return;
    closed = true;
    client.close();
  };
  const emit = (event: FleetWatchEvent) => {
    if (closed) return;
    assertCurrent();
    if (chat.rpc.runtime().environmentId !== environmentId)
      throw new Error("The Tot watch environment changed.");
    onItem(event);
  };
  const publicProject = (project: { id: string; workspaceRoot: string }) =>
    project.workspaceRoot !== chat.rpc.runtime().workspace &&
    project.id !== chat.session()?.projectId;
  const visible = (thread: WatchedThread) =>
    projects.has(thread.projectId) && !thread.lineage.parentThreadId && !thread.deletedAt;
  const snapshot = async (value: Awaited<ReturnType<T3ChatClient["shellSnapshot"]>>) => {
    projects.clear();
    for (const project of value.projects) if (publicProject(project)) projects.add(project.id);
    const sequence = value.snapshotSequence;
    emit({ kind: "snapshot-start", environmentId, sequence });
    for (const [archived, threads] of [
      [false, value.threads],
      [true, value.archivedThreads],
    ] as const) {
      const rows = threads.filter(visible).map(observation);
      for (let offset = 0; offset < rows.length; offset += 50) {
        if (closed) return;
        emit({
          kind: "snapshot-part",
          environmentId,
          sequence,
          archived,
          threads: rows.slice(offset, offset + 50),
        });
        // Let the socket flush between bounded chunks, without interleaving shell deltas.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    emit({ kind: "snapshot-end", environmentId, sequence });
  };
  let pending = Promise.resolve(),
    queued = 0;
  const enqueue = (operation: () => void | Promise<void>) => {
    if (closed) return;
    if (++queued > 256) {
      close();
      onEnd();
      return;
    }
    pending = pending
      .then(async () => {
        if (!closed) await operation();
      })
      .catch(() => {
        if (!closed) {
          close();
          onEnd();
        }
      })
      .finally(() => {
        queued--;
      });
  };
  void (async () => {
    // The initial snapshot establishes the sequence cursor before the live subscription starts.
    // react-doctor-disable-next-line react-doctor/async-defer-await
    const initial = await chat.rpc.shellSnapshot();
    if (closed) return;
    await snapshot(initial);
    if (closed) return;
    await client.request(
      "orchestration.subscribeShell",
      { afterSequence: afterSequence ?? initial.snapshotSequence },
      {
        onItem: (item) => {
          if (closed || item.kind === "synchronized") return;
          if (item.kind === "snapshot") {
            enqueue(() => snapshot(item.snapshot));
            return;
          }
          enqueue(() => {
            if (item.kind === "project.updated") {
              if (publicProject(item.project)) projects.add(item.project.id);
              else projects.delete(item.project.id);
            } else if (item.kind === "project.removed") projects.delete(item.projectId);
            if (item.kind === "thread.updated" && visible(item.thread))
              emit({
                kind: "thread",
                environmentId,
                sequence: item.sequence,
                archived: item.location === "archive",
                thread: observation(item.thread),
              });
            else emit({ kind: "cursor", environmentId, sequence: item.sequence });
          });
        },
      },
    );
  })().then(
    () => {
      if (!closed) {
        close();
        onEnd();
      }
    },
    () => {
      if (!closed) {
        close();
        onEnd();
      }
    },
  );
  return { close };
}

/** Bounded SSE frames. Abort only the watch transport; never touch Tot's chat connection. */
export function readHostWatch(
  fetchResponse: (signal: AbortSignal) => Promise<Response>,
  environmentId: string,
  assertCurrent: () => void,
  onItem: (item: FleetWatchEvent) => void,
  onEnd: (reason: string) => void,
) {
  const controller = new AbortController();
  let closed = false,
    lastRead = Date.now();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const watchdog = setInterval(() => {
    if (Date.now() - lastRead > 45000) controller.abort();
  }, 15000);
  watchdog.unref();
  const close = () => {
    closed = true;
    clearTimeout(timeout);
    clearInterval(watchdog);
    controller.abort();
  };
  void (async () => {
    const response = await fetchResponse(controller.signal);
    clearTimeout(timeout);
    if (closed) {
      await response.body?.cancel();
      return;
    }
    if (
      !response.ok ||
      !response.headers.get("content-type")?.includes("text/event-stream") ||
      !response.body
    ) {
      await response.body?.cancel();
      throw new Error(
        response.status === 401 || response.status === 403
          ? "The Tot host watch grant was revoked or expired. Pair this host again in Settings → Host & devices."
          : response.status === 404
            ? "Update the other Tot host to enable automatic watches."
            : "The Tot host watch could not connect. Check Tailscale and that Tot is running on the peer.",
      );
    }
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!closed) {
        const next = await reader.read();
        if (next.done) break;
        lastRead = Date.now();
        assertCurrent();
        buffer += decoder.decode(next.value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (frame.length > 262144)
            throw new Error("The Tot host watch frame exceeded its supported bound.");
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) onItem(checkedWatchEvent(JSON.parse(data), environmentId));
          if (closed) break;
        }
        if (buffer.length > 262144)
          throw new Error("The Tot host watch frame exceeded its supported bound.");
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!closed)
      throw new Error(
        "The Tot host watch disconnected. Its cursor and report receipts remain saved.",
      );
  })().catch((error) => {
    if (closed) return;
    const aborted = controller.signal.aborted;
    const reason =
      error instanceof SyntaxError
        ? "The Tot host returned an invalid watch frame."
        : error instanceof Error && !aborted
          ? error.message.slice(0, 400)
          : "The Tot host watch connection stalled. Its cursor and report receipts remain saved.";
    close();
    onEnd(reason);
  });
  return { close };
}

export type FleetWatchSnapshot = {
  snapshotSequence: number;
  threads: FleetWatchThread[];
  archivedThreads: FleetWatchThread[];
};
/** Commit a snapshot only after every chunk arrives; a disconnect never advances its cursor. */
export class WatchSnapshotBuffer {
  private pending: FleetWatchSnapshot | null = null;
  private ids = new Set<string>();
  accept(event: FleetWatchEvent): FleetWatchSnapshot | null {
    if (event.kind === "snapshot-start") {
      if (this.pending) throw new Error("The Tot host started an overlapping watch snapshot.");
      this.pending = { snapshotSequence: event.sequence, threads: [], archivedThreads: [] };
      this.ids.clear();
      return null;
    }
    if (event.kind === "snapshot-part" || event.kind === "snapshot-end") {
      const pending = this.pending;
      if (!pending || pending.snapshotSequence !== event.sequence)
        throw new Error("The Tot host watch snapshot was incomplete.");
      if (event.kind === "snapshot-part") {
        for (const thread of event.threads) {
          if (this.ids.has(thread.id) || this.ids.size >= 20000)
            throw new Error("The Tot host watch snapshot is invalid or too large.");
          this.ids.add(thread.id);
          (event.archived ? pending.archivedThreads : pending.threads).push(thread);
        }
        return null;
      }
      this.pending = null;
      this.ids.clear();
      return pending;
    }
    if (this.pending) throw new Error("The Tot host watch snapshot was interrupted.");
    return null;
  }
}
