import type { BackgroundActivityItem } from "./background-activity.ts";

const same = (a: BackgroundActivityItem, b: BackgroundActivityItem) =>
  a.id === b.id &&
  a.title === b.title &&
  a.driver === b.driver &&
  a.model === b.model &&
  a.label === b.label &&
  a.spinning === b.spinning &&
  a.attention === b.attention &&
  a.detail === b.detail &&
  a.project?.id === b.project?.id &&
  a.project?.title === b.project?.title &&
  a.project?.environmentId === b.project?.environmentId &&
  a.project?.faviconPath === b.project?.faviconPath &&
  a.project?.location === b.project?.location &&
  a.status === b.status &&
  a.startedAt === b.startedAt &&
  a.completedAt === b.completedAt &&
  a.agent?.runId === b.agent?.runId &&
  a.agent?.resumable === b.agent?.resumable &&
  a.agent?.threadId === b.agent?.threadId &&
  a.agent?.environmentId === b.agent?.environmentId;

/** Presentation only: bridge brief empty updates without changing execution or request state. */
export class ActivityPresentation {
  private shown: BackgroundActivityItem[] = [];
  private removing = new Map<string, number>();
  private graceMs: number;
  constructor(graceMs = 1600) {
    this.graceMs = graceMs;
  }

  update(incoming: BackgroundActivityItem[], now: number) {
    const current = new Map(incoming.map((row) => [row.id, row]));
    const next: BackgroundActivityItem[] = [];
    for (const previous of this.shown) {
      const row = current.get(previous.id);
      if (row) {
        this.removing.delete(row.id);
        next.push(same(previous, row) ? previous : row);
        current.delete(row.id);
      } else {
        const until = this.removing.get(previous.id) ?? now + this.graceMs;
        if (now < until) {
          this.removing.set(previous.id, until);
          next.push(previous);
        } else this.removing.delete(previous.id);
      }
    }
    for (const row of current.values()) {
      this.removing.delete(row.id);
      next.push(row);
    }
    if (next.length !== this.shown.length || next.some((row, index) => row !== this.shown[index]))
      this.shown = next;
    return this.shown;
  }

  nextRemoval() {
    return this.removing.size ? Math.min(...this.removing.values()) : null;
  }
}
