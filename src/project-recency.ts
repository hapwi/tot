import type { Store } from "./store.ts";

type Activity = { environmentId: string | null; latestByProject: Record<string, string> };

export function savedProjectActivity(store: Pick<Store, "get">, environment: string) {
  return store.get<Record<string, string>>(`project-recency:${environment}`, {});
}

/** A delayed inventory or a completed thread disappearing must never move a project backwards. */
export function rememberProjectActivity(store: Pick<Store, "get" | "set">, activity: Activity) {
  if (!activity.environmentId) return { changed: false, activity };
  const saved = savedProjectActivity(store, activity.environmentId);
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
  if (changed) store.set(`project-recency:${activity.environmentId}`, latestByProject);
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
