import { ownerRequestId } from "./request-owner.ts";
import type { Store, ReadStore } from "./store.ts";
import { workById } from "./coordinator-source.ts";
import { isRecord } from "./shared/json.ts";

export const EVENT_KINDS = ["checks", "review", "conflict", "state"] as const;
export type TaskEventKind = (typeof EVENT_KINDS)[number];
export type EventResponse = "react" | "context" | "ignore";
export interface TaskEventPolicy {
  responses: Record<TaskEventKind, EventResponse>;
  maxReactionsPerDay: number;
}
export interface TaskEventObservation {
  prId: string;
  kind: TaskEventKind;
  response: EventResponse;
  reason: string;
  observedAt: string;
  limited: boolean;
}
const defaults: TaskEventPolicy = {
  responses: { checks: "react", review: "react", conflict: "react", state: "react" },
  maxReactionsPerDay: 6,
};
const canonical = (store: Pick<ReadStore, "get">, id: string) => ownerRequestId(store, id);
export function taskEventSettings(store: ReadStore, id: string) {
  const taskId = canonical(store, id);
  return {
    taskId,
    policy: store.get<TaskEventPolicy>(`task-event-policy:${taskId}`) ?? structuredClone(defaults),
    observations: store.get<TaskEventObservation[]>(`task-event-context:${taskId}`, []) ?? [],
  };
}
export function configureTaskEvents(store: Store, id: string, value: unknown) {
  const { taskId, policy } = taskEventSettings(store, id);
  if (!workById(store, taskId)) throw new Error("Choose an existing task.");
  const responses = isRecord(value) && isRecord(value.responses) ? value.responses : {};
  if (
    !isRecord(value) ||
    !EVENT_KINDS.every((kind) =>
      ["react", "context", "ignore"].includes(String(responses[kind])),
    ) ||
    !Number.isInteger(value.maxReactionsPerDay) ||
    Number(value.maxReactionsPerDay) < 1 ||
    Number(value.maxReactionsPerDay) > 50
  )
    throw new Error("Choose a response for each event and a daily reaction limit from 1 to 50.");
  const next: TaskEventPolicy = {
    ...policy,
    responses: Object.fromEntries(
      EVENT_KINDS.map((kind) => [kind, responses[kind]]),
    ) as TaskEventPolicy["responses"],
    maxReactionsPerDay: Number(value.maxReactionsPerDay),
  };
  store.set(`task-event-policy:${taskId}`, next);
  return taskEventSettings(store, taskId);
}
/** Persist context and a shared per-task daily ceiling before creating any model wake. */
export function observeTaskEvents(
  store: Store,
  id: string,
  prId: string,
  kinds: TaskEventKind[],
  reason: string,
  at: number,
) {
  const { taskId, policy, observations } = taskEventSettings(store, id);
  const day = new Date(at).toISOString().slice(0, 10);
  const saved = store.get<{ day: string; count: number }>(`task-event-budget:${taskId}`);
  const count = saved?.day === day ? saved.count : 0;
  const reacting = kinds.filter((kind) => policy.responses[kind] === "react");
  const limited = reacting.length > 0 && count >= policy.maxReactionsPerDay;
  const reactKinds = limited ? [] : reacting;
  const next = kinds
    .filter((kind) => policy.responses[kind] !== "ignore")
    .map((kind) => ({
      prId,
      kind,
      response: policy.responses[kind],
      reason,
      observedAt: new Date(at).toISOString(),
      limited,
    }));
  if (next.length)
    store.set(`task-event-context:${taskId}`, [...next, ...observations].slice(0, 20));
  if (reactKinds.length) store.set(`task-event-budget:${taskId}`, { day, count: count + 1 });
  return { reactKinds, limited };
}
