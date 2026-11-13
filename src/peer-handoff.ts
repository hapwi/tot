import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
import type { PeerHandoffSelection, PeerHandoffProof } from "./shared/routing.ts";
import { canonicalTaskId, continuationGate } from "./autonomous-coordination.ts";
import { workerEnvironment } from "./connections.ts";

export interface PeerHandoffInspection {
  selection: PeerHandoffSelection;
  callerRuntimeMode: string;
  workerRuntimeMode: string;
}

/** A fresh inspection bridge for dispatch, never an adoption of a peer run.
 * The live caller explicitly classifies the selected messages as handoff-only.
 * Native provenance proves the chain; a new accepted send remains necessary.
 */
export async function inspectPeerHandoff(
  store: Store,
  t3: T3,
  work: WorkRow,
  owner: WorkerRecord,
  data: T3ToolOutput<"t3_thread_read">,
  inspection: PeerHandoffInspection,
): Promise<PeerHandoffProof> {
  const { selection: selected } = inspection;
  const thread = data.thread;
  const environmentId = t3.connection()?.environmentId;
  const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
  const fail = () => {
    throw new Error(
      "Peer handoff inspection is stale, foreign, busy, stopped or outside the caller/worker authority. Inspect and prepare again.",
    );
  };
  const sameIdleThread = (value: typeof thread) =>
    value.threadId === owner.threadId &&
    value.projectId === owner.projectId &&
    value.latestRunId === selected.latestRunId &&
    value.providerInstanceId === thread.providerInstanceId &&
    value.model === thread.model &&
    value.runtimeMode === thread.runtimeMode &&
    !value.parentThreadId &&
    !value.archived &&
    !value.settled &&
    !value.activeRunId &&
    value.pendingRequestCount === 0 &&
    ["completed", "idle"].includes(value.status);
  const originalReceipt = owner.routingReceipt?.startsWith("native-mcp:")
    ? store.get(owner.routingReceipt as `native-mcp:${string}`)
    : owner.routingReceipt?.startsWith("project-route:")
      ? store.get(owner.routingReceipt as `project-route:${string}`)
      : null;
  const validLocal = () =>
    environmentId &&
    environmentId === t3.connection()?.environmentId &&
    owner.environmentId === environmentId &&
    workerEnvironment(store, work.id) === environmentId &&
    !continuationGate(store, work.id) &&
    [
      "waiting_for_workers",
      "running",
      "queued",
      "blocked",
      "failed",
      "recovering",
      "unverified",
    ].includes(store.all("work", "id=?", work.id)[0]?.status ?? "") &&
    store
      .get(`workers:${work.id}`, [])
      .some(
        (saved) =>
          saved.threadId === owner.threadId &&
          saved.runId === owner.runId &&
          saved.routingReceipt === owner.routingReceipt,
      ) &&
    !store
      .all("work")
      .some(
        (other) =>
          canonicalTaskId(store, other.id) !== canonicalTaskId(store, work.id) &&
          store
            .get(`workers:${other.id}`, [])
            .some(
              (saved) => saved.environmentId === environmentId && saved.threadId === owner.threadId,
            ),
      );
  if (
    !validLocal() ||
    selected.workId !== work.id ||
    selected.threadId !== owner.threadId ||
    selected.anchorRunId !== owner.runId ||
    !sameIdleThread(thread) ||
    originalReceipt?.phase !== "accepted" ||
    originalReceipt.environmentId !== environmentId ||
    originalReceipt.assignmentWorkId !== work.id ||
    originalReceipt.accepted?.threadId !== owner.threadId ||
    originalReceipt.accepted.runId !== selected.anchorRunId ||
    !modes.includes(thread.runtimeMode) ||
    !modes.includes(inspection.callerRuntimeMode) ||
    !modes.includes(inspection.workerRuntimeMode) ||
    modes.indexOf(thread.runtimeMode) > modes.indexOf(inspection.callerRuntimeMode) ||
    modes.indexOf(thread.runtimeMode) > modes.indexOf(inspection.workerRuntimeMode)
  )
    fail();
  const runs = data.recentRuns ?? [];
  const anchor = runs.find((run) => run.runId === selected.anchorRunId);
  const latest = runs.find((run) => run.runId === selected.latestRunId);
  if (
    !anchor ||
    !latest ||
    latest.ordinal <= anchor.ordinal ||
    latest.ordinal - anchor.ordinal > 16
  )
    fail();
  const chain = runs
    .filter((run) => run.ordinal >= anchor!.ordinal && run.ordinal <= latest!.ordinal)
    .sort((a, b) => a.ordinal - b.ordinal);
  if (
    chain.length !== selected.links.length + 1 ||
    chain.length !== latest!.ordinal - anchor!.ordinal + 1 ||
    chain.some(
      (run, index) =>
        run.ordinal !== anchor!.ordinal + index ||
        run.status !== "completed" ||
        run.providerInstanceId !== thread.providerInstanceId ||
        run.model !== thread.model ||
        store.get(`stopped-run:${run.runId}`),
    )
  )
    fail();
  const readItem = async (itemId: string) => {
    const read = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      itemId,
      maxCharsPerItem: 16000,
      runLimit: 1,
    });
    if (!sameIdleThread(read.thread)) fail();
    const item = read.items.find((item) => item.itemId === itemId);
    if (
      !item ||
      item.visibility !== "local" ||
      item.sourceThreadId !== owner.threadId ||
      item.textTruncated ||
      !item.text
    )
      fail();
    return item!;
  };
  const terminal = await readItem(selected.originalTerminalItemId);
  if (
    terminal.runId !== owner.runId ||
    terminal.type !== "assistant_message" ||
    terminal.createdBy !== "agent" ||
    terminal.creationSource !== "provider" ||
    terminal.status !== "completed"
  )
    fail();
  for (let index = 0; index < selected.links.length; index++) {
    const link = selected.links[index]!,
      run = chain[index + 1]!;
    if (link.runId !== run.runId || !link.senderThreadId || link.senderThreadId === owner.threadId)
      fail();
    // Verify bounded handoff evidence in order and stop at the first invalid source.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    const item = await readItem(link.itemId);
    if (
      item.runId !== run.runId ||
      item.type !== "user_message" ||
      item.createdBy !== "agent" ||
      item.creationSource !== "mcp" ||
      item.senderThreadId !== link.senderThreadId ||
      !item.messageId ||
      item.updatedAt !== run.requestedAt ||
      item.position <= terminal.position
    )
      fail();
    const peer = await t3.call("t3_thread_read", {
      threadId: link.senderThreadId,
      limit: 1,
      maxCharsPerItem: 1,
    });
    if (
      peer.thread.threadId !== link.senderThreadId ||
      peer.thread.projectId !== thread.projectId ||
      peer.thread.parentThreadId ||
      peer.thread.archived ||
      ["interrupted", "cancelled"].includes(peer.thread.status)
    )
      fail();
  }
  // Reject any independent input or undeclared steer, even inside a peer run.
  const needed = new Set(selected.links.map((link) => link.itemId));
  let afterPosition = terminal.position;
  let complete = false;
  for (let page = 0; page < 8; page++) {
    const read = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      view: "messages",
      afterPosition,
      limit: 100,
      maxCharsPerItem: 1,
      runLimit: 1,
    });
    if (!sameIdleThread(read.thread)) fail();
    for (const item of read.items)
      if (item.type === "user_message") {
        if (!needed.delete(item.itemId)) fail();
      }
    if (!read.hasMore) {
      complete = true;
      break;
    }
    if (read.nextPosition == null || read.nextPosition <= afterPosition) fail();
    afterPosition = read.nextPosition!;
  }
  if (!complete || needed.size) fail();
  const pending = await t3.call("t3_pending_request_list", { threadId: owner.threadId });
  if (!Array.isArray(pending.requestIds) || pending.requestIds.length) fail();
  const fresh = await t3.call("t3_thread_read", {
    threadId: owner.threadId,
    limit: 1,
    maxCharsPerItem: 1,
  });
  if (
    !sameIdleThread(fresh.thread) ||
    !validLocal() ||
    chain.some((run) => store.get(`stopped-run:${run.runId}`))
  )
    fail();
  return {
    environmentId: environmentId!,
    threadId: owner.threadId,
    anchorRunId: owner.runId!,
    latestRunId: selected.latestRunId,
    originalTerminalItemId: terminal.itemId,
    links: selected.links,
    observedAt: new Date().toISOString(),
  };
}
