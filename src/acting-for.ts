import type { Store } from "./store.ts";

/**
 * The accepted user request a helper turn acts for. Tot records it when a dispatch is accepted and
 * binds it to that exact environment, thread and run (project workers), message (personas) or
 * thread (private research children). Every helper route reads the same record, so background work,
 * follow-ups, provider changes and routed results keep the initiating request as owner without
 * re-proving it. It carries no authority of its own: a stop on the request or its task ends it, and holds,
 * approval gates, credential boundaries and resource scope are still enforced by the caller.
 */
export type HelperRoute = "worker" | "child" | "persona";
export interface ActingForTarget {
  environmentId: string;
  threadId: string;
  runId?: string | null;
  messageId?: string | null;
}
export interface ActingFor {
  originId: string;
  originRunId?: string;
  route: HelperRoute;
  environmentId: string;
  threadId: string;
  runId?: string;
  messageId?: string;
  /** The accepted dispatch receipt that created this binding. */
  dispatch: string;
  taskId?: string;
  projectId?: string;
  boundAt: string;
}

const slot = (target: ActingForTarget) =>
  target.runId
    ? `run:${target.runId}`
    : target.messageId
      ? `message:${target.messageId}`
      : "thread";
const actingForKey = (target: ActingForTarget) =>
  `acting-for:${target.environmentId}:${target.threadId}:${slot(target)}` as const;

/** Records the request an accepted dispatch acts for. A later accepted dispatch to the same slot supersedes it. */
export function bindActingFor(
  store: Pick<Store, "get" | "set">,
  binding: Omit<ActingFor, "boundAt"> & { boundAt?: string },
) {
  if (!binding.originId || !binding.environmentId || !binding.threadId || !binding.dispatch)
    throw new Error("An acting-for binding needs its accepted request, exact thread and dispatch.");
  const value: ActingFor = { ...binding, boundAt: binding.boundAt ?? new Date().toISOString() };
  store.set(actingForKey(value), value);
  // The inverse link: every exact owner that accepted work for this request, newest last.
  const key = `request-owners:${value.originId}` as const;
  const owners = (store.get<ActingFor[]>(key) ?? []).filter(
    (owner) => actingForKey(owner) !== actingForKey(value),
  );
  store.set(key, [...owners, value].slice(-20));
  return value;
}

/** Accepted project delegations and follow-ups, including intervening runs on a reused worker. */
export function projectWorkerBindings(store: Pick<Store, "db">, environmentId: string, projectId?: string) {
  const rows = store.db.prepare(`
    SELECT value FROM settings
    WHERE key GLOB 'acting-for:*'
      AND json_extract(value, '$.environmentId') = ?
      AND json_extract(value, '$.route') = 'child'
      AND json_extract(value, '$.dispatch') GLOB 'project-bot-delegate:*'
      AND (? IS NULL OR json_extract(value, '$.projectId') = ?)
    ORDER BY rowid
  `).all(environmentId, projectId ?? null, projectId ?? null);
  return rows.map(row => JSON.parse(String(row.value)) as ActingFor)
    .filter(owner => owner.projectId && owner.originId && owner.threadId);
}

/** A steer can replace the active run binding. Its earlier accepted asks are history only. */
export function projectWorkerHistory(store: Pick<Store, "db">, environmentId: string, projectId: string) {
  const history = store.db.prepare(`
    SELECT owner.value FROM settings AS s, json_each(s.value) AS owner
    WHERE s.key GLOB 'request-owners:*'
      AND json_extract(owner.value, '$.environmentId') = ?
      AND json_extract(owner.value, '$.projectId') = ?
      AND json_extract(owner.value, '$.route') = 'child'
      AND json_extract(owner.value, '$.dispatch') GLOB 'project-bot-delegate:*'
    ORDER BY s.rowid, owner.key
  `).all(environmentId, projectId).map(row => JSON.parse(String(row.value)) as ActingFor);
  // The inverse index is bounded per request. Keep the original receipts as well.
  const unique = new Map<string, ActingFor>();
  for (const owner of [...history, ...projectWorkerBindings(store, environmentId, projectId)])
    unique.set(JSON.stringify([owner.originId, owner.threadId, owner.runId, owner.taskId]), owner);
  return [...unique.values()].sort((a, b) => String(a.boundAt).localeCompare(String(b.boundAt)));
}

/**
 * The exact owners that accepted work for a request, newest last. Each entry names its route,
 * environment, thread, run or message and project, so a follow-up continues that owner instead of
 * starting another. Stopped requests report their owners marked stopped.
 */
export function requestOwners(store: Pick<Store, "get">, originId: string) {
  const owners = store.get<ActingFor[]>(`request-owners:${originId}`) ?? [];
  const stopped = !!store.get(`stop:${originId}`);
  return owners.map((owner) => ({
    ...owner,
    stopped: stopped || Boolean(owner.originRunId && store.get(`stopped-run:${owner.originRunId}`)),
  }));
}

/** Earlier releases kept one-route origin keys; they still identify only their exact slot. */
function legacy(store: Pick<Store, "get">, target: ActingForTarget): ActingFor | null {
  const originId = target.runId
    ? store.get<string>(`worker-request-origin:${target.threadId}:${target.runId}`)
    : target.messageId
      ? store.get<string>(`persona-request-origin:${target.threadId}:${target.messageId}`)
      : null;
  if (typeof originId !== "string" || !originId) return null;
  return {
    originId,
    route: target.runId ? "worker" : "persona",
    environmentId: target.environmentId,
    threadId: target.threadId,
    ...(target.runId ? { runId: target.runId } : { messageId: target.messageId! }),
    dispatch: "legacy",
    boundAt: "",
  };
}

/**
 * The request this exact helper slot acts for, or null. Only the named slot is read: a run binding
 * never borrows another run's request, and a thread binding is consulted only when no run or message
 * is named. A stopped request is still returned, marked stopped, so callers refuse rather than fall
 * back to some other request's scope or computer.
 */
export function actingFor(
  store: Pick<Store, "get">,
  target: ActingForTarget,
): (ActingFor & { stopped: boolean }) | null {
  const saved = store.get<ActingFor>(actingForKey(target)) ?? legacy(store, target);
  if (!saved || saved.environmentId !== target.environmentId || saved.threadId !== target.threadId)
    return null;
  const stopped = !!(
    store.get(`stop:${saved.originId}`) ||
    (saved.originRunId && store.get(`stopped-run:${saved.originRunId}`)) ||
    (saved.taskId && store.get(`stop:${saved.taskId}`))
  );
  return { ...saved, stopped };
}
