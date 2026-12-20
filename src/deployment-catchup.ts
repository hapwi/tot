import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import {
  parseDeploymentCursor,
  createGhGet,
  readDeploymentHistory,
  resolveGithubRepository,
  type DeploymentStatusFact,
  type DeploymentCursor,
  type GithubRepository,
} from "./github-deployment-history.ts";
import type { WatchOwner } from "./chat/thread-watches.ts";

export type DeploymentProject = { id: string; title: string; workspaceRoot: string };
export type DeploymentNotice = {
  id: string;
  projectId: string;
  project: string;
  repository: string;
  facts: DeploymentStatusFact[];
  owner: WatchOwner;
};

const scanInterval = 5 * 60_000;
const retryInterval = 60_000;
const keyFor = (repository: string) => `deployment-catchup:${repository.toLowerCase()}`;

export function recentDeploymentEvidence(store: Store, repository: string) {
  const cursor = store.get<DeploymentCursor>(keyFor(repository));
  return store
    .get<DeploymentStatusFact[]>(`deployment-evidence:${repository.toLowerCase()}`, [])
    .map(({ live: _live, ...fact }) => ({
      ...fact,
      latestRecordedSuccess:
        fact.status === "success" &&
        cursor?.latestSuccess[fact.environment.toLowerCase()]?.statusId === fact.statusId,
    }));
}

type DeploymentIO = {
  projects(): DeploymentProject[] | null;
  owner(): WatchOwner | null;
  repository?: typeof resolveGithubRepository;
  read?: (
    repo: GithubRepository,
    cursor: DeploymentCursor | null,
    project: DeploymentProject,
  ) => ReturnType<typeof readDeploymentHistory>;
  deliver(notice: DeploymentNotice): Promise<boolean>;
};

/** The cursor and chat outbox advance in one transaction. A failed chat send retries its original ID. */
export class DeploymentCatchup {
  private busy = false;
  private closed = false;
  private scanAt = 0;
  private lastScan = 0;
  private deliverAt = 0;
  private readonly store: Store;
  private readonly io: DeploymentIO;
  constructor(store: Store, io: DeploymentIO) {
    this.store = store;
    this.io = io;
    store.db.exec(`CREATE TABLE IF NOT EXISTS deployment_notices (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace TEXT NOT NULL, notice TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS deployment_notices_due ON deployment_notices(retry_at)`);
  }
  close() {
    this.closed = true;
  }
  online() {
    this.scanAt = Math.min(this.scanAt, this.lastScan + retryInterval);
  }
  async tick(now = Date.now()) {
    if (this.busy || this.closed || (now < this.scanAt && now < this.deliverAt)) return;
    this.busy = true;
    try {
      const owner = this.io.owner();
      if (!owner) return;
      if (now >= this.scanAt) {
        this.lastScan = now;
        this.scanAt = now + scanInterval;
        const projects = this.io.projects() ?? [];
        if (!projects.length) this.scanAt = now + retryInterval;
        const seen = new Set<string>();
        for (const project of projects) {
          if (this.closed) return;
          try {
            const remote = await (this.io.repository ?? resolveGithubRepository)(
              project.workspaceRoot,
            );
            const repository = remote?.fullName.toLowerCase();
            if (!remote || !repository || seen.has(repository)) continue;
            seen.add(repository);
            const key = keyFor(repository);
            const cursor = parseDeploymentCursor(this.store.get(key), repository);
            const next = this.io.read
              ? await this.io.read(remote, cursor, project)
              : await readDeploymentHistory({
                  repository: remote,
                  cursor,
                  get: createGhGet(project.workspaceRoot),
                });
            if (!next.ok) {
              if (next.error === "rate_limited") break;
              continue;
            }
            if (next.truncated) this.scanAt = Math.min(this.scanAt, now + retryInterval);
            if (this.closed || !this.registered(project) || this.io.owner()?.epoch !== owner.epoch)
              continue;
            this.store.transaction(() => {
              if (JSON.stringify(next.cursor) !== JSON.stringify(cursor))
                this.store.set(key, next.cursor);
              if (!next.facts.length) return;
              const facts = next.facts.toSorted(
                (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.statusId - b.statusId,
              );
              const history = new Map(
                this.store
                  .get<DeploymentStatusFact[]>(`deployment-evidence:${repository}`, [])
                  .map((f) => [f.statusId, f]),
              );
              const fresh = facts.filter((fact) => !history.has(fact.statusId));
              if (!fresh.length) return;
              for (const fact of fresh) history.set(fact.statusId, fact);
              const recent = [...history.values()].sort(
                (a, b) => Date.parse(b.at) - Date.parse(a.at) || b.statusId - a.statusId,
              );
              this.store.set(`deployment-evidence:${repository}`, recent.slice(0, 25));
              const id =
                "deploy-" +
                createHash("sha256")
                  .update(JSON.stringify([repository, fresh.map((f) => f.statusId)]))
                  .digest("hex");
              const notice: DeploymentNotice = {
                id,
                projectId: project.id,
                project: project.title,
                repository,
                facts: fresh,
                owner,
              };
              this.store
                .statement(
                  "INSERT OR IGNORE INTO deployment_notices(id,project_id,workspace,notice) VALUES(?,?,?,?)",
                )
                .run(id, project.id, project.workspaceRoot, JSON.stringify(notice));
            });
          } catch {
            // GitHub or the checkout can be unavailable. Retain the last committed cursor.
            this.scanAt = Math.min(this.scanAt, now + retryInterval);
          }
        }
      }
      if (this.closed || now < this.deliverAt) return;
      this.deliverAt = now + 15_000;
      const row = this.store
        .statement(
          "SELECT * FROM deployment_notices WHERE retry_at<=? ORDER BY retry_at,rowid LIMIT 1",
        )
        .get(now);
      if (!row) return;
      this.store
        .statement("UPDATE deployment_notices SET retry_at=? WHERE id=?")
        .run(now + retryInterval, row.id);
      const notice = JSON.parse(String(row.notice)) as DeploymentNotice;
      const current = this.io.owner();
      if (!current) return;
      const projects = this.io.projects();
      if (!projects) return;
      const project = projects.find(
        (p) => p.id === row.project_id && p.workspaceRoot === row.workspace,
      );
      if (
        !project ||
        current.threadId !== notice.owner.threadId ||
        current.epoch !== notice.owner.epoch ||
        current.environmentId !== notice.owner.environmentId ||
        current.id !== notice.owner.id
      ) {
        this.store.statement("DELETE FROM deployment_notices WHERE id=?").run(notice.id);
        return;
      }
      // Revalidate the remote if a checkout was repointed while a notification waited.
      const repository = await (this.io.repository ?? resolveGithubRepository)(
        project.workspaceRoot,
      );
      if (!repository || this.closed) return;
      if (
        repository.fullName.toLowerCase() === notice.repository &&
        !(await this.io.deliver({ ...notice, projectId: project.id }))
      )
        return;
      this.store.statement("DELETE FROM deployment_notices WHERE id=?").run(notice.id);
    } finally {
      this.busy = false;
    }
  }
  private registered(project: DeploymentProject) {
    return this.io
      .projects()
      ?.some((p) => p.id === project.id && p.workspaceRoot === project.workspaceRoot);
  }
}
