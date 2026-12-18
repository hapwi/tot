import type { Store } from "./store.ts";

type Activity = { environmentId: string | null; latestByProject: Record<string, string> };

function activityKey(environment: string, messagesOnly: boolean) {
  return `${messagesOnly ? "project-message-recency" : "project-recency"}:${environment}`;
}

export function savedProjectActivity(store: Pick<Store, "get">, environment: string, messagesOnly = false) {
  return store.get<Record<string, string>>(activityKey(environment, messagesOnly), {});
}

/** A delayed inventory or a completed thread disappearing must never move a project backwards. */
export function rememberProjectActivity(store: Pick<Store, "get" | "set">, activity: Activity, messagesOnly = false) {
  if (!activity.environmentId) return { changed: false, activity };
  const saved = savedProjectActivity(store, activity.environmentId, messagesOnly);
  const latest = new Map(Object.entries(saved));
  let changed = false;
  for (const [id, value] of Object.entries(activity.latestByProject)) {
    const at = Date.parse(value);
    const previous = latest.get(id);
    if (Number.isFinite(at) && (previous === undefined || at > Date.parse(previous))) {
      latest.set(id, value);
      changed = true;
    }
  }
  const latestByProject = changed ? Object.fromEntries(latest) : saved;
  if (changed) store.set(activityKey(activity.environmentId, messagesOnly), latestByProject);
  return { changed, activity: { ...activity, latestByProject } };
}

export function pinnedProjects(store: Pick<Store, "get">, environment: string) {
  return new Set(store.get<string[]>(`project-pins:${environment}`, []));
}

export function setProjectPinned(
  store: Store, environment: string, projectId: string, pinned: boolean,
) {
  return store.transaction(() => {
    const ids = pinnedProjects(store, environment);
    if (ids.has(projectId) === pinned) return false;
    if (pinned) ids.add(projectId);
    else ids.delete(projectId);
    store.set(`project-pins:${environment}`, [...ids]);
    return true;
  });
}

export function sortProjectChannels<T extends { projectId?: string; name: string; id: string }>(
  projects: T[], latest: Record<string, string>, pins: ReadonlySet<string> = new Set(),
) {
  const time = (p: T) => Date.parse(latest[p.projectId ?? ""] ?? "") || 0;
  return projects.sort((a, b) =>
    Number(pins.has(b.projectId ?? "")) - Number(pins.has(a.projectId ?? "")) ||
    time(b) - time(a) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  );
}


type ShellActivityThread = {
  id: string;
  projectId: string;
  lineage: { parentThreadId: string | null; relationshipToParent: string | null };
  deletedAt: string | null;
  latestRunId: string | null;
  activeRunId: string | null;
  latestRunRequestedAt?: string | null;
  latestRunStartedAt?: string | null;
  latestRunCompletedAt?: string | null;
  activityRunStartedAt?: string | null;
  latestUserAuthoredMessageAt?: string | null;
  latestVisibleMessage: { role: string; updatedAt: string } | null;
};

/** Uses real conversation/run dates from the owned Tot shell, independent of the remote agent
 * inventory. Renames, pinning, archive/unarchive and thread creation are not project work. */
export function ownedShellProjectActivity(
  environmentId: string,
  threads: readonly ShellActivityThread[],
  registered: ReadonlySet<string>,
  ownerProject: (threadId: string) => string | undefined,
  messagesOnly = false,
): Activity {
  const dates = new Map<string, string>();
  const owners = new Map<string, string | undefined>();
  for (const thread of threads) {
    if (thread.deletedAt || !registered.has(thread.projectId)) continue;
    const owner = (id: string) => {
      if (!owners.has(id)) owners.set(id, ownerProject(id));
      return owners.get(id);
    };
    const parent = thread.lineage.relationshipToParent === "subagent"
      ? thread.lineage.parentThreadId : null;
    if ((owner(thread.id) ?? (parent ? owner(parent) : undefined)) !== thread.projectId) continue;
    const sawRun = thread.latestRunId || thread.activeRunId;
    for (const date of [
      thread.latestUserAuthoredMessageAt,
      thread.latestVisibleMessage?.role === "user" || thread.latestVisibleMessage?.role === "assistant"
        ? thread.latestVisibleMessage.updatedAt : null,
      ...(sawRun && !messagesOnly ? [thread.latestRunRequestedAt, thread.latestRunStartedAt,
        thread.latestRunCompletedAt, thread.activityRunStartedAt] : []),
    ]) {
      if (!date) continue;
      const time = Date.parse(date), previous = dates.get(thread.projectId);
      if (Number.isFinite(time) && (!previous || time > Date.parse(previous)))
        dates.set(thread.projectId, date);
    }
  }
  return { environmentId, latestByProject: Object.fromEntries(dates) };
}
