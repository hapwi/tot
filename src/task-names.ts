import type { Store } from "./store.ts";
import type { T3ChatClient } from "./chat/t3-client.ts";
import { workById } from "./coordinator-source.ts";
import { nameableTitle, requestTitle, workSummary } from "./work-summary.ts";
import { errorMessage } from "./shared/json.ts";

const RETRY_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const PER_PASS = 4;

/**
 * Names tasks whose title only repeats the user's request or was clipped mid-sentence, using the
 * backend's thread-title model. A generated name never replaces a rename or a complete title Tot
 * chose; work-summary.ts applies it only while the shown title is still one of those.
 */
export class TaskNamer {
  private store: Store;
  private rpc: Pick<T3ChatClient, "request">;
  private fallbackCwd: string;
  private notify: () => void;
  private pending: Promise<void> | null = null;

  constructor(
    store: Store,
    rpc: Pick<T3ChatClient, "request">,
    fallbackCwd: string,
    notify: () => void = () => {},
  ) {
    this.store = store;
    this.rpc = rpc;
    this.fallbackCwd = fallbackCwd;
    this.notify = notify;
  }

  run(now = Date.now()) {
    return (this.pending ??= this.pass(now)
      .catch((error) => this.store.set("task-name-error", errorMessage(error)))
      .finally(() => {
        this.pending = null;
      }));
  }

  /** Tasks shown now whose title is just the request, and that are due a (re)try. */
  candidates(now = Date.now()) {
    return workSummary(this.store, [], now).items.flatMap((item) => {
      if (this.store.get(`task-title:${item.id}`)) return [];
      const request = workById(this.store, item.id)?.request?.trim();
      if (!request || !nameableTitle(item.title, request, item.project)) return [];
      const named = this.store.get(`task-name:${item.id}`);
      if (named?.request === request) {
        if (named.title || named.attempts >= MAX_ATTEMPTS) return [];
        if (now - Date.parse(named.triedAt) < RETRY_MS) return [];
      }
      // A clipped label still says what Tot set out to do; a vague request ("work on that more")
      // alone cannot name the task.
      const label = item.title === requestTitle(request, item.project) ? null : item.title;
      return [{ id: item.id, projectId: item.projectId, request, label }];
    });
  }

  private cwd(projectId: string | null) {
    const project = projectId
      ? this.store.get("discovery")?.projects?.find((candidate) => candidate.id === projectId)
      : null;
    return project?.workspaceRoot || this.fallbackCwd;
  }

  private async pass(now: number) {
    let changed = false;
    for (const task of this.candidates(now).slice(0, PER_PASS)) {
      const previous = this.store.get(`task-name:${task.id}`);
      const attempts = previous?.request === task.request ? previous.attempts + 1 : 1;
      let title: string | null = null;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- one model call at a time
        const result = await this.rpc.request(
          "server.generateTitle",
          {
            message: (task.label
              ? `Task: ${task.label}\n\nUser request: ${task.request}`
              : task.request
            ).slice(0, 8000),
            cwd: this.cwd(task.projectId),
            ...(task.projectId ? { projectId: task.projectId } : {}),
          },
          { timeoutMs: 120_000 },
        );
        title = cleanTitle(result.title);
      } catch {
        title = null;
      }
      this.store.set(`task-name:${task.id}`, {
        title,
        request: task.request,
        attempts,
        triedAt: new Date(now).toISOString(),
      });
      if (title) changed = true;
    }
    if (changed) this.notify();
  }
}

/** One line, no wrapping quotes or trailing period, and short enough for a row. */
export function cleanTitle(value: unknown) {
  if (typeof value !== "string") return null;
  const title = value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, "")
    .replace(/\.$/, "")
    .trim();
  if (!title || title === "New thread") return null;
  return title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title;
}
