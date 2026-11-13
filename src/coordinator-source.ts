import type { WorkRow } from "./shared/records.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { T3 } from "./t3.ts";
import { toldTaskStatus } from "./task-settlement.ts";
const active = new Set([
  "saved",
  "sending",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "waiting_for_workers",
  "recovering",
  "unverified",
]);
export const workById = (store: Pick<Store, "all">, id: string) => store.all("work", "id=?", id)[0];

export function retainUnassessedAssignment(store: Store, work: WorkRow) {
  const input = store.get(`provider-input:${work.id}`),
    source = store.get(`work-source:${work.id}`);
  if (
    work.status === "completed" &&
    input?.nativeClient &&
    input.phase === "terminal" &&
    input.status === "completed" &&
    source?.backend === "tot-t3" &&
    source.sessionId === store.get("chat-current-session") &&
    source.epoch === store.get(`chat-session:${source.sessionId}`)?.epoch &&
    !store.get(`stop:${work.id}`) &&
    !store.get(`provider-outcome:${work.id}`) &&
    !store.get(`assessment-source:${work.id}`) &&
    store.get(`workers:${work.id}`, []).length &&
    // Workers that finished and were told settle the task; reopening it would undo that forever.
    !toldTaskStatus(store, work.id)
  ) {
    work = { ...work, status: "waiting_for_workers" };
    store.put("work", work);
  }
  return work;
}

export function coordinatorSource(
  store: Store,
  t3: T3,
  { workId, coordinatorRunId, sourceWorkId = workId }: CoordinatorBinding,
) {
  if (
    ["tot-provider", "tot-t3"].includes(store.get(`work-source:${sourceWorkId}`)?.backend ?? "")
  ) {
    if (!t3.roles?.provider) throw new Error("The Tot-provider source service is unavailable.");
    return t3.roles.provider.source({ workId, coordinatorRunId, sourceWorkId });
  }
  const target = workById(store, workId),
    source = workById(store, sourceWorkId);
  t3 = sourceClient(store, t3, source);
  if (!target || !source?.thread_id)
    throw new Error("The coordinator source is no longer available.");
  const sourceThreadId = source.thread_id;
  const environmentId = t3.connection()?.environmentId;
  const assertCurrent = () => {
    const now = workById(store, sourceWorkId),
      original = workById(store, workId);
    if (
      !environmentId ||
      t3.connection()?.environmentId !== environmentId ||
      !now ||
      !original ||
      store.get(`work-environment:${sourceWorkId}`) !== environmentId ||
      now.run_id !== coordinatorRunId ||
      !active.has(now.status) ||
      store.get(`stop:${sourceWorkId}`) ||
      store.get(`stop:${workId}`) ||
      store.get(`stopped-run:${coordinatorRunId}`) ||
      !(
        (store.get(`work-environment:${workId}`) === environmentId &&
          original.thread_id === now.thread_id &&
          original.coordinator_id === now.coordinator_id) ||
        retainedSource(store, original, now)
      ) ||
      store.all("coordinators", "id=?", now.coordinator_id)[0]?.thread_id !== now.thread_id
    )
      throw new Error(
        "This request has no current coordinator source in the authorized environment.",
      );
    if (sourceWorkId !== workId && !["blocked", "waiting_for_workers"].includes(original.status))
      throw new Error(
        "Only an unfinished blocked dependency assignment can use a separate coordinator source.",
      );
  };
  assertCurrent();
  const verify = async () => {
    const data = await t3.call("t3_thread_read", {
      threadId: sourceThreadId,
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    });
    assertCurrent();
    if (
      data.thread.projectId !==
        store.all("coordinators", "id=?", source.coordinator_id)[0]?.project_id ||
      data.thread.threadId !== source.thread_id ||
      data.thread.activeRunId !== coordinatorRunId
    )
      throw new Error("The coordinator source is no longer the live run.");
    let provenance: {
      workId: string;
      environmentId?: string;
      threadId: string;
      runId: string;
      messageId?: string;
      itemId?: string;
    } = {
      workId: sourceWorkId,
      environmentId,
      threadId: sourceThreadId,
      runId: coordinatorRunId,
    };
    if (sourceWorkId !== workId) {
      if (!source.message_id)
        throw new Error("The current source has no accepted message identity.");
      const itemId = `turn-item:message:${encodeURIComponent(source.message_id)}`;
      const page = await t3.call("t3_thread_read", {
        threadId: sourceThreadId,
        itemId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      });
      const item = page.items?.find((item: { itemId: string }) => item.itemId === itemId);
      assertCurrent();
      if (
        page.thread.activeRunId !== coordinatorRunId ||
        !item ||
        item.runId !== coordinatorRunId ||
        item.messageId !== source.message_id ||
        item.sourceThreadId !== source.thread_id ||
        item.visibility !== "local" ||
        item.type !== "user_message"
      )
        throw new Error("The current source message/run provenance could not be verified.");
      provenance = { ...provenance, messageId: source.message_id, itemId };
    }
    return { thread: data.thread, provenance };
  };
  return { target, source, environmentId, assertCurrent, verify };
}
import { sourceClient, retainedSource } from "./connections.ts";
import type { Store } from "./store.ts";
