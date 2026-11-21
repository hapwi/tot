import type { ReadStore, Store } from "./store.ts";
import type { GoalRecord } from "./shared/settings.ts";

/**
 * Which accepted request owns a request's work, with the exact thread run that accepted it. An
 * independent request owns itself; a follow-up accepted into existing work is owned by the request
 * whose work it continues. It is written once, at acceptance, so later events never re-scope it.
 */
export interface RequestOwner {
  requestId: string;
  ownerRequestId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  projectId?: string;
  acceptedAt: string;
}

const ownerKey = (requestId: string) => `request-owner:${requestId}` as const;
const inverseKey = (ownerRequestId: string) => `owner-requests:${ownerRequestId}` as const;

/** Records a request's owner at acceptance. An existing record is never replaced. */
export function recordRequestOwner(
  store: Pick<Store, "get" | "set">,
  owner: Omit<RequestOwner, "acceptedAt"> & { acceptedAt?: string },
) {
  if (!owner.requestId || !owner.ownerRequestId || !owner.threadId || !owner.runId)
    throw new Error("A request owner needs its request, owner request and exact thread run.");
  const saved = store.get<RequestOwner>(ownerKey(owner.requestId));
  if (saved) return saved;
  const value: RequestOwner = { ...owner, acceptedAt: owner.acceptedAt ?? new Date().toISOString() };
  store.set(ownerKey(owner.requestId), value);
  if (owner.ownerRequestId !== owner.requestId) {
    const linked = store.get<string[]>(inverseKey(owner.ownerRequestId)) ?? [];
    if (!linked.includes(owner.requestId))
      store.set(inverseKey(owner.ownerRequestId), [...linked, owner.requestId]);
  }
  return value;
}

/**
 * An explicit request-to-work link made before any worker run accepted it: a message sent to
 * continue existing work, or one bounded change to paused work. Acceptance records take precedence.
 */
export function associateRequest(
  store: Pick<Store, "get" | "set">,
  requestId: string,
  ownerRequestId: string,
) {
  if (!requestId || !ownerRequestId) throw new Error("Associate a request with an exact owner.");
  store.set(`request-association:${requestId}`, ownerRequestId);
  if (requestId !== ownerRequestId) {
    const linked = store.get<string[]>(inverseKey(ownerRequestId)) ?? [];
    if (!linked.includes(requestId))
      store.set(inverseKey(ownerRequestId), [...linked, requestId]);
  }
}

/** The exact acceptance record for a request accepted after request owners existed. */
export const requestOwner = (store: Pick<ReadStore, "get">, requestId: string) =>
  store.get<RequestOwner>(ownerKey(requestId));

/**
 * The request that owns this request's work. Exact keys only: an explicit association saved by the
 * older task controls, then the acceptance record, then the request itself.
 */
export function ownerRequestId(store: Pick<ReadStore, "get">, requestId: string): string {
  return (
    store.get<string>(`work-goal:${requestId}`) ??
    requestOwner(store, requestId)?.ownerRequestId ??
    store.get<string>(`request-association:${requestId}`) ??
    requestId
  );
}

/** The owner saved for this request, explicitly or at acceptance; null when none was recorded. */
export const recordedOwner = (store: Pick<ReadStore, "get">, requestId: string): string | null =>
  store.get<string>(`work-goal:${requestId}`) ??
  requestOwner(store, requestId)?.ownerRequestId ??
  store.get<string>(`request-association:${requestId}`) ??
  null;

/** Another request this one continues, or null when it owns itself. */
export function continuedOwner(store: Pick<ReadStore, "get">, requestId: string): string | null {
  const owner = ownerRequestId(store, requestId);
  return owner === requestId ? null : owner;
}

/**
 * The owner request and every request accepted into its work. New links come from one exact key;
 * links saved by older releases need their one bounded key-prefix query.
 */
export function ownedRequests(store: Pick<ReadStore, "get" | "db">, ownerId: string): string[] {
  const legacy = (
    store.db
      .prepare(
        "SELECT substr(key,11) AS id FROM settings WHERE key GLOB 'work-goal:*' AND value=json_quote(?)",
      )
      .all(ownerId) as { id: string }[]
  ).map((row) => row.id);
  return [...new Set([ownerId, ...(store.get<string[]>(inverseKey(ownerId)) ?? []), ...legacy])];
}

/**
 * A request's outcome, progress and ordered steps, kept on the owner request. Work accepted before
 * this record existed keeps reading and updating its saved progress row.
 */
export const requestProgress = (store: Pick<ReadStore, "get">, ownerId: string) =>
  store.get(`request-progress:${ownerId}`) ?? store.get(`goal:${ownerId}`);

export function saveRequestProgress(
  store: Pick<Store, "get" | "set">,
  ownerId: string,
  progress: GoalRecord,
) {
  if (store.get(`goal:${ownerId}`)) store.set(`goal:${ownerId}`, progress);
  else store.set(`request-progress:${ownerId}`, progress);
}

type NextStep = { then: string; sourceWorkId: string; recordedAt: string };

/** The user's next ordered step that Tot itself owes after the owner's worker succeeds. */
export const requestNextStep = (store: Pick<ReadStore, "get">, ownerId: string) =>
  store.get(`request-next:${ownerId}`) ?? store.get(`task-then:${ownerId}`);

export function saveRequestNextStep(
  store: Pick<Store, "get" | "set">,
  ownerId: string,
  step: NextStep | null,
) {
  if (store.get(`task-then:${ownerId}`)) store.set(`task-then:${ownerId}`, step);
  else store.set(`request-next:${ownerId}`, step);
}
