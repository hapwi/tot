import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { WatchOwner } from "./thread-watches.ts";

type Report = { kind: string; text: string };

/** Both kinds of project reports use a read-only notification turn and one durable command. */
export async function deliverProjectReport(
  chat: T3ChatCoordinator,
  owner: WatchOwner,
  id: string,
  kind: "thread-report" | "deployment-report",
  event: Report,
) {
  const session = chat.session();
  const current = chat.threadWatchHost.owner();
  if (
    !session ||
    !current ||
    current.id !== owner.id ||
    current.epoch !== owner.epoch ||
    current.threadId !== owner.threadId ||
    current.environmentId !== owner.environmentId
  )
    return false;
  const events = [event];
  const inputId = `worker:${createHash("sha256").update(JSON.stringify(events)).digest("hex")}`;
  const receipt = chat.store.get(`provider-input:${inputId}`);
  if (receipt) {
    if (["accepted", "terminal"].includes(receipt.phase)) return true;
    if (receipt.recovery === "observe-only") return false;
    if (!receipt.command || receipt.phase === "rejected")
      throw new Error("The project report is not accepted.");
    // An uncertain send retries the same persisted command, never a second notification.
    if (!chat.synchronized) return false;
    const result = await chat.command(receipt.command);
    chat.store.set(`provider-input:${inputId}`, {
      ...chat.store.get(`provider-input:${inputId}`),
      phase: "accepted",
      commandSequence: result.sequence,
    });
    return true;
  }
  if (
    !chat.synchronized ||
    session.state !== "idle" ||
    session.activeInputId ||
    chat.blockingPending().length
  )
    return false;

  const at = new Date().toISOString();
  const work = {
    id,
    project_id: "__workspace__",
    coordinator_id: `tot-t3:${owner.id}`,
    request: "",
    prompt: "",
    status: "queued",
    thread_id: owner.threadId,
    run_id: null,
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: at,
    updated_at: at,
  };
  chat.store.transaction(() => {
    if (!chat.work(id)) chat.store.put("work", work);
    chat.store.set(`work-kind:${id}`, kind);
    chat.store.set(`report-only:${id}`, id);
    chat.store.set(`work-source:${id}`, {
      backend: "tot-t3",
      sessionId: owner.id,
      epoch: owner.epoch,
      threadId: owner.threadId,
      environmentId: owner.environmentId,
    });
    chat.store.set(`work-environment:${id}`, owner.environmentId);
  });
  await chat.dispatch(work, events);
  return true;
}
