import { ownerRequestId } from "../request-owner.ts";
import type { Store } from "../store.ts";
import type { ChatRun } from "./contracts.ts";
import type { ChatProviderSession } from "../shared/settings.ts";
import { automationPaused } from "./automation-pause.ts";

export function pendingUpdateRun(
  store: Pick<Store, "get">,
  environmentId: string,
  threadId: string,
  runId: string,
) {
  const pause = store.get("chat-update-pause");
  return (
    pause?.environmentId === environmentId &&
    pause.runs.some((run) => run.threadId === threadId && run.runId === runId) &&
    !store.get(`native-update-source:${runId}`) &&
    !store.get(`stopped-run:${runId}`)
  );
}

/** Rebind only the native runtime's explicit continuation edge. Never send new work here. */
export function adoptRestartedRun(
  store: Store,
  environmentId: string,
  run: ChatRun,
  session?: ChatProviderSession,
) {
  const previous = run.restartContinuationOfRunId;
  if (
    !previous ||
    run.userMessageId !== `message:restart-continuation:${previous}` ||
    store.get(`stopped-run:${previous}`) ||
    store.get(`stopped-run:${run.id}`)
  )
    return;
  const itemId = `turn-item:message:${encodeURIComponent(run.userMessageId)}`;
  store.set(`native-update-continuation:${run.id}`, {
    environmentId,
    threadId: run.threadId,
    from: previous,
    to: run.id,
    itemId,
  });
  store.set(`native-update-source:${previous}`, {
    environmentId,
    threadId: run.threadId,
    to: run.id,
  });
  const previousMessageId = session && store.get(`chat-run:${session.id}:${previous}`)?.userMessageId;
  const previousInputId = session && previousMessageId
    ? store.get(`chat-message-input:${session.id}:${previousMessageId}`) : null;
  const previousInput = previousInputId ? store.get(`provider-input:${previousInputId}`) : null;
  const pausedInput =
    session && previousInput?.recovery === "observe-only" &&
    previousInput.id === previousInputId && previousInput.sessionId === session.id &&
    previousInput.messageId === previousMessageId &&
    store.get(`chat-message-work:${session.id}:${previousMessageId}`) === previousInput.workId
      ? previousInput : null;
  for (const work of store.all("work")) {
    if (store.get(`stop:${work.id}`)) continue;
    const goal = ownerRequestId(store, work.id);
    if (
      store
        .get("ordered-work")
        ?.items.some(
          (item) =>
            item.workId &&
            (ownerRequestId(store, item.workId)) === goal &&
            item.gate !== "continue",
        )
    )
      continue;
    const workers = store.get(`workers:${work.id}`, []);
    const continued = workers.some(
      (worker) =>
        worker.environmentId === environmentId &&
        worker.threadId === run.threadId &&
        worker.runId === previous,
    );
    // A task settled by its stopped runs reopens when the native runtime continues one of them.
    if (continued && ["interrupted", "cancelled"].includes(work.status))
      store.put("work", { ...work, status: "waiting_for_workers", error: null });
    if (continued)
      store.set(
        `workers:${work.id}`,
        workers.map((worker) =>
          worker.environmentId === environmentId &&
          worker.threadId === run.threadId &&
          worker.runId === previous
            ? {
                ...worker,
                previousRunId: previous,
                runId: run.id,
                status: run.status,
                startedAt: run.startedAt,
                completedAt: run.completedAt,
                continuations: [
                  ...(worker.continuations ?? []),
                  { from: previous, to: run.id, itemId },
                ],
                continuationObservedAt: new Date().toISOString(),
              }
            : worker,
        ),
      );
    if (
      !session ||
      session.threadId !== run.threadId ||
      session.environmentId !== environmentId ||
      automationPaused(store, session)
    )
      continue;
    const source = store.get(`work-source:${work.id}`);
    const retainedPrimary = pausedInput?.workId === work.id ? pausedInput : null;
    const input = retainedPrimary ?? store.get(`provider-input:${work.id}`);
    if (
      source?.sessionId !== session.id ||
      source.epoch !== session.epoch ||
      source.environmentId !== environmentId ||
      source.threadId !== run.threadId ||
      !input
    )
      continue;
    const observedAfterLostAck =
      retainedPrimary && input.phase === "uncertain" && !work.run_id && !input.runId;
    if (!observedAfterLostAck && (work.run_id !== previous || input.runId !== previous)) continue;
    const primary = retainedPrimary !== null || input.delivery !== "steer";
    store.set(`provider-input:${input.id}`, {
      ...input,
      runId: run.id,
      messageId: primary ? run.userMessageId : input.messageId,
      ...(retainedPrimary && input.delivery === "steer" ? { delivery: "start" } : {}),
      phase: "accepted",
      status: run.status,
      restartSources: [
        ...(input.restartSources ?? []),
        { runId: previous, messageId: input.messageId! },
      ],
    });
    store.set(`work-source:${work.id}`, {
      ...source,
      runId: run.id,
      primaryMessageId: run.userMessageId,
      ...(primary ? { messageId: run.userMessageId } : {}),
    });
    store.put("work", { ...work, run_id: run.id, status: "recovering", error: null });
    if (primary) {
      store.set(`chat-message-work:${session.id}:${run.userMessageId}`, work.id);
      store.set(`chat-message-input:${session.id}:${run.userMessageId}`, input.id);
    }
    const retained = store.get(`chat-retained-request:${work.id}`);
    if (retained?.runId === previous && retained.status === "pending")
      store.set(`chat-retained-request:${work.id}`, { ...retained, runId: run.id });
  }
  if (
    session?.threadId === run.threadId &&
    session.environmentId === environmentId &&
    session.activeRunId === previous &&
    !automationPaused(store, session) &&
    store
      .all("work", "run_id=?", run.id)
      .some((work) => store.get(`work-source:${work.id}`)?.sessionId === session.id)
  )
    store.set(`chat-session:${session.id}`, { ...session, activeRunId: run.id, state: "running" });
}
