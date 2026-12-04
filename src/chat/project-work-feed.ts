import type { ChatMethods } from "../shared/chat-contracts.ts";

type Event = ChatMethods["orchestration.subscribeShell"]["event"];
type Snapshot = Extract<Event, { kind: "snapshot" }>["snapshot"];
type Thread = Snapshot["threads"][number];
export type ProjectWorkSnapshot = Pick<Snapshot, "projects" | "threads" | "archivedThreads">;
export type ProjectWorkView = {
  snapshot: ProjectWorkSnapshot;
  observedAt: string;
  live: boolean;
};

const tracked = new Set(["pending", "queued", "preparing", "starting", "running", "in_progress", "waiting"]);

/** A small view of the same shell stream that drives project cards. Never retains transcripts. */
export class ProjectWorkFeed {
  private source: object | null = null;
  private environment: string | undefined;
  private observedAt = "";
  private projectRows = new Map<string, Snapshot["projects"][number]>();
  private running = new Map<string, Thread>();
  private recent = new Map<string, Thread[]>();

  update(source: object, environment: string | undefined, event: Event) {
    if (!environment) return;
    if (event.kind === "snapshot") {
      // Enrichment and partial frames do not replace an authoritative work inventory.
      if (event.resolvedRepositoryIdentityRoots !== undefined ||
        !Array.isArray(event.snapshot.projects) || !Array.isArray(event.snapshot.threads)) return;
      this.source = source;
      this.environment = environment;
      this.projectRows = new Map(event.snapshot.projects.map((project) => [project.id, project]));
      this.running.clear();
      this.recent.clear();
      for (const thread of event.snapshot.threads) this.updateThread(thread, true);
      for (const thread of event.snapshot.archivedThreads ?? []) this.updateThread(thread, false);
    } else {
      if (this.source !== source || this.environment !== environment) return;
      switch (event.kind) {
        case "project.updated":
          this.projectRows.set(event.project.id, event.project);
          break;
        case "project.removed":
          this.projectRows.delete(event.projectId);
          this.recent.delete(event.projectId);
          for (const [id, thread] of this.running) if (thread.projectId === event.projectId) this.running.delete(id);
          break;
        case "thread.updated":
          this.updateThread(event.thread, event.location === "active");
          break;
        case "thread.removed":
          if (event.location === "active") this.running.delete(event.threadId);
          for (const [project, threads] of this.recent) {
            if (threads.some((thread) => thread.id === event.threadId))
              this.recent.set(project, threads.filter((thread) => thread.id !== event.threadId));
          }
          break;
        default: break;
      }
    }
    this.observedAt = new Date().toISOString();
  }

  disconnect(source: object) {
    if (this.source !== source) return;
    this.source = null;
    this.observedAt = new Date().toISOString();
  }

  view(environment: string): ProjectWorkView | null {
    if (environment !== this.environment) return null;
    return {
      snapshot: {
        projects: [...this.projectRows.values()],
        threads: [...this.running.values()],
        archivedThreads: [...this.recent.values()].flat(),
      },
      observedAt: this.source ? new Date().toISOString() : this.observedAt,
      live: this.source !== null,
    };
  }

  private updateThread(thread: Thread, active: boolean) {
    const status = thread.activityRunStatus ?? thread.status;
    if (active && !thread.deletedAt && !thread.archivedAt && (thread.activeRunId || tracked.has(status)))
      this.running.set(thread.id, thread);
    else this.running.delete(thread.id);

    const recent = this.recent.get(thread.projectId);
    const isFinishedWorker = !thread.deletedAt && !thread.activeRunId && thread.latestRunCompletedAt &&
      thread.lineage.relationshipToParent === "subagent";
    if (!isFinishedWorker && !recent?.some((row) => row.id === thread.id)) return;
    const candidates = (recent ?? []).filter((row) => row.id !== thread.id);
    if (isFinishedWorker) candidates.push(thread);
    candidates.sort((a, b) => String(b.latestRunCompletedAt).localeCompare(String(a.latestRunCompletedAt)));
    if (candidates.length) this.recent.set(thread.projectId, candidates.slice(0, 4));
    else this.recent.delete(thread.projectId);
  }
}
