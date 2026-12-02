export type PinnableProject = {
  id: string;
  pinned?: boolean;
  lastActivityAtMs?: number;
};

/**
 * Orders project channels with pinned projects first while preserving recency
 * (host activity or local visit) descending within both pinned and unpinned groups.
 */
export function sortProjectBots<T extends PinnableProject>(
  projects: readonly T[],
  localVisits?: ReadonlyMap<string, number>,
): T[] {
  const latest = (p: T) => Math.max(p.lastActivityAtMs ?? 0, localVisits?.get(p.id) ?? 0);
  return [...projects].sort((a, b) => {
    const aPinned = a.pinned === true ? 1 : 0;
    const bPinned = b.pinned === true ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    return latest(b) - latest(a);
  });
}

type PendingPin = {
  seq: number;
  desired: boolean;
  serverPinned: boolean;
};

type ConfirmedPin = {
  pinned: boolean;
  settleEpoch: number;
};

/**
 * Tracks in-flight and recently confirmed project pin writes so stale `/api/act-as`
 * refreshes never clobber optimistic or confirmed pin states, and failed writes roll back.
 */
export class ProjectPinController {
  private nextSeq = 0;
  private refreshEpoch = 0;
  private pending = new Map<string, PendingPin>();
  private confirmed = new Map<string, ConfirmedPin>();

  reset() {
    this.pending.clear();
    this.confirmed.clear();
  }

  onRefreshStarted(): number {
    this.refreshEpoch += 1;
    return this.refreshEpoch;
  }

  isPending(id: string): boolean {
    return this.pending.has(id);
  }

  beginWrite(id: string, desired: boolean, currentPinned: boolean): number {
    const existing = this.pending.get(id);
    const serverPinned = existing ? existing.serverPinned : currentPinned;
    this.nextSeq += 1;
    const seq = this.nextSeq;
    this.confirmed.delete(id);
    this.pending.set(id, { seq, desired, serverPinned });
    return seq;
  }

  commitWrite(id: string, seq: number, confirmedPinned: boolean): boolean {
    const existing = this.pending.get(id);
    if (!existing || existing.seq !== seq) return false;
    this.pending.delete(id);
    this.confirmed.set(id, { pinned: confirmedPinned, settleEpoch: this.refreshEpoch });
    return true;
  }

  rollbackWrite(id: string, seq: number): { rolledBack: boolean; serverPinned: boolean } {
    const existing = this.pending.get(id);
    if (!existing || existing.seq !== seq) return { rolledBack: false, serverPinned: false };
    this.pending.delete(id);
    return { rolledBack: true, serverPinned: existing.serverPinned };
  }

  applyCatalog<T extends PinnableProject>(
    requestEpoch: number,
    projects: readonly T[],
    localVisits?: ReadonlyMap<string, number>,
  ): T[] {
    for (const [id, entry] of this.confirmed) {
      if (requestEpoch > entry.settleEpoch) {
        this.confirmed.delete(id);
      }
    }
    const merged = projects.map((project) => {
      const serverPinned = project.pinned === true;
      const pending = this.pending.get(project.id);
      if (pending) {
        pending.serverPinned = serverPinned;
        return { ...project, pinned: pending.desired };
      }
      const confirmed = this.confirmed.get(project.id);
      if (confirmed) {
        return { ...project, pinned: confirmed.pinned };
      }
      return project.pinned === serverPinned ? project : { ...project, pinned: serverPinned };
    });
    return sortProjectBots(merged, localVisits);
  }
}
