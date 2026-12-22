import { ORIGIN_HOST, githubMirror } from "./cursor-reviews.ts";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { taskPullRequestLinks } from "./task-pull-requests.ts";
import { taskSubject } from "./worker-facts.ts";
import type { PullRequestSummary } from "./github-pull-requests.ts";
import type { ProofRecord } from "./proof-attachments.ts";
import type { Store } from "./store.ts";

/**
 * The review queue: every open pull request on Tot's projects, waiting for the user's decision.
 * Approve merges it (or arms auto-merge while checks run); reject sends the feedback to the
 * project's bot, which picks the work up on the same branch, and the pull request comes back to
 * review once its head moves. Decisions are tied to the exact head commit they were made on, so
 * a push after a decision is always reviewed again.
 */

export type Check = { name: string; status: string; description?: string | null; url?: string | null; required?: boolean };
export type Detail = {
  projectId: string;
  projectTitle: string;
  repository: string;
  number: number;
  title: string;
  body: string;
  url: string;
  author: { login?: string; name?: string | null } | null;
  state: "open" | "closed" | "merged";
  isDraft: boolean;
  mergeability: "mergeable" | "conflicting" | "unknown";
  additions: number;
  deletions: number;
  changedFiles: number;
  headBranch: string;
  headSha?: string;
  baseBranch: string;
  createdAt: string;
  updatedAt: string;
  observedAt?: number;
  mergedAt: string | null;
  closedAt: string | null;
  checks: Check[];
  mergeCapabilities: { merge: boolean; squash: boolean; rebase: boolean };
  viewerPermissions?: { actions: string[] };
  behindBy?: number;
  autoMergeEnabled?: boolean;
};
type ListEntry = {
  host: string;
  repository: string;
  projectId: string;
  projectTitle: string;
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  createdAt?: string;
  updatedAt: string;
  observedAt?: number;
  checksState?: "passing" | "failing" | "pending";
};
export type Ref = { projectId: string; host?: string; repository: string; number: number };

export type ReviewQueueHost = {
  store: Store;
  /** Open (and recent) pull requests on Tot's registered projects. */
  list: (projectIds?: string[]) => Promise<{ registeredIds?: Set<string>; environmentId?: string; entries: ListEntry[]; errors: { projectTitle: string; message: string }[] }>;
  projectTitle?: (projectId: string) => string | undefined;
  workerLinks?: (environmentId: string) => WorkerLink[];
  detail: (ref: Ref) => Promise<Detail>;
  action: (ref: Ref, action: string, options?: { mergeMethod?: string; expectedHead?: string }) => Promise<unknown>;
  comment: (ref: Ref, body: string) => Promise<unknown>;
  /** The project bot for a project, by project ID. */
  projectBot: (projectId: string) => { id: string; name: string } | undefined;
  /** Send a message to a project bot's conversation. */
  send: (botId: string, text: string, sourceId: string) => Promise<{ delivered: boolean; note?: string }>;
  /** Directories that hold proof files, named by their SHA-256. */
  proofDirectories: string[];
  changed: () => void;
};

export type Decision = {
  state: "approved" | "rejected";
  headSha: string;
  at: string;
  feedback?: string;
  /** Approve armed auto-merge rather than merging at once. */
  armed?: boolean;
};
export type Status = "draft" | "needs-review" | "changes-requested" | "updated" | "merging" | "merged" | "closed";
export type ProofFileView = { id: string; name: string; mimeType: string; sizeBytes: number; type: "image" | "file"; recordedAt: string };

const DECISIONS = "review-decisions";
const DETAIL_MS = 60_000;
const MAX_ITEMS = 60;
const DONE_DAYS = 7;
const CONCURRENCY = 6;
const MAX_CHAT_PULL_REQUESTS = 240;
const CHAT_OBSERVATION_MS = 120_000;

const failing = (check: Check) => ["failure", "cancelled", "action-required"].includes(check.status);
const pending = (check: Check) => check.status === "pending";
export const prKey = (ref: { host?: string; repository: string; number: number }) =>
  `${(ref.host ?? "github.com").toLowerCase()}/${ref.repository.toLowerCase()}#${ref.number}`;

type WorkerLink = Ref & {
  threadId: string; linkedAt: string; mergedAt?: string; url?: string; title?: string;
  state?: string; updatedAt?: string | null; syncedAt?: string; isDraft?: boolean;
  checksState?: ListEntry["checksState"] | null;
};
type PullEvent = {
  key: string;
  ref: Ref;
  url: string;
  projectTitle: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  state: string;
  activityAt?: string;
  checksFailing?: boolean;
};

// The forge list is a moving window. Missing rows (including failed reads) are
// never evidence of closure. Keep one opening per PR across refreshes and restarts.
export function recordPullEvents(store: Store, environmentId: string, registeredIds: Set<string>, entries: ListEntry[],
  checkFailures = new Map<string, boolean>(), now = Date.now(), links: WorkerLink[] = []) {
  const events: PullEvent[] = [];
  for (const projectId of registeredIds) {
    const key = `pull-events:${JSON.stringify([environmentId, projectId])}`;
    const saved = store.get<{ since: number; events: PullEvent[] }>(key);
    const since = saved?.since ?? now;
    const rows = new Map(saved?.events.map(event => [event.key, event]));
    let changed = !saved;
    for (const entry of entries) {
      if (entry.projectId !== projectId || !entry.createdAt || !(Date.parse(entry.createdAt) > 0) ||
          !Number.isFinite(Date.parse(entry.updatedAt)) || !["open", "closed", "merged"].includes(entry.state)) continue;
      const id = prKey(entry);
      const previous = rows.get(id);
      // Seed active work without importing old completed PRs. Include PRs that
      // opened and finished between two observations.
      if (!previous && entry.state !== "open" && Date.parse(entry.createdAt) < since) continue;
      if (previous && (previous.state === "merged" || Date.parse(previous.updatedAt) > Date.parse(entry.updatedAt))) continue;
      const state = entry.state === "open" && entry.isDraft ? "draft" : entry.state;
      const checksFailing = entry.state === "open" && (checkFailures.get(id) ?? (entry.checksState === "failing" ||
        (entry.checksState === undefined && previous?.checksFailing === true && previous.updatedAt === entry.updatedAt)));
      if (previous && previous.updatedAt === entry.updatedAt && previous.state === state &&
          !!previous.checksFailing === checksFailing &&
          previous.title === entry.title && previous.projectTitle === entry.projectTitle) continue;
      const { host, repository, number, projectTitle, title, updatedAt } = entry;
      // CI can change without touching the forge's updatedAt. Only resurface
      // transitions, never a title edit, comment or repeated observation.
      const resurfaced = previous && (previous.state !== state || (checksFailing && !previous.checksFailing));
      const activityAt = resurfaced ? new Date(now).toISOString() :
        previous?.activityAt ?? (entry.state !== "open" ? updatedAt : entry.createdAt);
      rows.set(id, { key: id, url: entry.url, ref: { projectId, host, repository, number }, projectTitle, title,
        createdAt: previous?.createdAt ?? entry.createdAt, updatedAt, state, activityAt, checksFailing });
      changed = true;
    }
    // A native worker can verify a merge before the cached project list catches up,
    // or after a busy repository has pushed the PR off its first page.
    for (const link of links) {
      if (link.projectId !== projectId || !link.mergedAt || !Number.isFinite(Date.parse(link.mergedAt))) continue;
      const previous = rows.get(prKey(link));
      if (!previous || previous.state === "merged") continue;
      rows.set(previous.key, { ...previous, state: "merged", checksFailing: false,
        updatedAt: link.mergedAt, activityAt: new Date(now).toISOString() });
      changed = true;
    }
    if (changed) store.set(key, { since, events: [...rows.values()] });
    events.push(...rows.values());
  }
  return events;
}

function freshObservation(at: number | undefined, now: number): at is number {
  return typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at <= now && now - at <= CHAT_OBSERVATION_MS;
}

function chatPullRequest(entry: ListEntry, detail: Detail | undefined, now: number, checkFailures: Map<string, boolean>) {
  const { projectId, host, repository, number, url, state, isDraft, observedAt, checksState } = entry;
  if (host.toLowerCase() !== "github.com" || !projectId.trim() || !Number.isSafeInteger(number) || number <= 0 ||
    !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository) || repository.split("/").some(s => s === "." || s === "..") ||
    url.toLowerCase() !== `https://github.com/${repository.toLowerCase()}/pull/${number}` ||
    (state !== "open" && state !== "closed" && state !== "merged") || typeof isDraft !== "boolean" ||
    !freshObservation(observedAt, now)) return [];

  const failedChecks = detail && state === "open" && detail.state === state && detail.isDraft === isDraft &&
    detail.projectId === projectId && detail.repository.toLowerCase() === repository.toLowerCase() &&
    detail.number === number && detail.url.toLowerCase() === url.toLowerCase() && detail.updatedAt === entry.updatedAt &&
    freshObservation(detail.observedAt, now) && detail.observedAt >= observedAt
    ? detail.checks.filter(failing).length : undefined;
  const checksFailing = checksState === "failing" || (failedChecks ?? 0) > 0;
  if (failedChecks !== undefined || checksState !== undefined) checkFailures.set(prKey(entry), checksFailing);
  return [{ projectId, host: "github.com", repository, number, url, state, isDraft, observedAt,
    ...(state === "open" && checksFailing ? { checksFailing } : {}),
    ...(failedChecks ? { failedChecks } : {}),
  }];
}

function parseUrl(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "cursor.com" || parsed.hostname === "www.cursor.com") {
      const origin = parsed.pathname.match(/^\/codebase\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/);
      return origin ? { host: ORIGIN_HOST, repository: origin[1]!, number: Number(origin[2]) } : null;
    }
    const match = parsed.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/);
    return match ? { host: parsed.host.toLowerCase(), repository: match[1]!, number: Number(match[2]) } : null;
  } catch {
    return null;
  }
}

/** The review state of one pull request from its forge state and the user's last decision. */
export function reviewStatus(detail: Pick<Detail, "state" | "headSha" | "autoMergeEnabled"> & { isDraft?: boolean }, decision?: Decision): Status {
  if (detail.state === "merged") return "merged";
  if (detail.state === "closed") return "closed";
  if (detail.isDraft && !(decision?.state === "rejected" && decision.headSha === detail.headSha)) return "draft";
  if (decision?.state === "approved" && decision.headSha === detail.headSha) return "merging";
  if (decision?.state === "rejected")
    return decision.headSha === detail.headSha ? "changes-requested" : "updated";
  return "needs-review";
}

/** What stands between this pull request and a merge, in the words the review screen shows. */
export function blockers(detail: Detail) {
  const out: { kind: string; text: string; blocking: boolean }[] = [];
  const failed = detail.checks.filter(failing);
  const waiting = detail.checks.filter(pending);
  if (detail.mergeability === "conflicting") out.push({ kind: "conflicts", text: `Conflicts with ${detail.baseBranch}`, blocking: true });
  if (failed.length) out.push({ kind: "checks-failed", text: `${failed.length} check${failed.length === 1 ? "" : "s"} failing`, blocking: true });
  if (waiting.length) out.push({ kind: "checks-pending", text: `${waiting.length} check${waiting.length === 1 ? "" : "s"} running`, blocking: false });
  if (detail.isDraft) out.push({ kind: "draft", text: "Draft", blocking: false });
  if (detail.behindBy) out.push({ kind: "behind", text: `${detail.behindBy} behind ${detail.baseBranch}`, blocking: false });
  return out;
}

export class ReviewQueue {
  private readonly host: ReviewQueueHost;
  private readonly details = new Map<string, { at: number; updatedAt: string; detail: Detail }>();
  private readonly refs = new Map<string, Ref>();

  constructor(host: ReviewQueueHost) {
    this.host = host;
  }

  private get store() {
    return this.host.store;
  }
  decisions() {
    return this.store.get<Record<string, Decision>>(DECISIONS, {}) ?? {};
  }
  private decide(key: string, decision: Decision | null) {
    const all = { ...this.decisions() };
    if (decision) all[key] = decision;
    else delete all[key];
    this.store.set(DECISIONS, all);
    this.host.changed();
  }

  /** Tasks linked to a pull request: the newest link first. */
  private tasks(key: string) {
    return taskPullRequestLinks(this.store)
      .filter((link) => {
        const parsed = parseUrl(link.url);
        return parsed ? prKey(parsed) === key : false;
      })
      .sort((a, b) => b.linkedAt.localeCompare(a.linkedAt));
  }

  /** Proof recorded for a pull request, or for the task it belongs to, newest first. */
  proof(key: string, taskIds: string[]): ProofFileView[] {
    const rows = this.store.statement("SELECT value FROM settings WHERE key LIKE 'proof-attachment:%'")
      .all() as { value: string }[];
    const files: ProofFileView[] = [];
    const seen = new Set<string>();
    const records = rows.flatMap((row) => {
      try {
        return [JSON.parse(row.value) as ProofRecord];
      } catch {
        return [];
      }
    }).filter((record) => (record.pullRequest ? record.pullRequest.toLowerCase() === key : taskIds.includes(record.taskId)))
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    for (const record of records)
      for (const file of record.files) {
        const id = `${file.sha256}${extname(file.name).toLowerCase()}`;
        if (seen.has(id)) continue;
        seen.add(id);
        files.push({ id, name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes, type: file.type, recordedAt: record.recordedAt });
      }
    return files;
  }

  /** A stored proof file's bytes, only when a proof record names it. */
  proofFile(id: string) {
    if (!/^[0-9a-f]{64}\.[a-z0-9]{2,5}$/.test(id)) throw new Error("Unknown proof file.");
    const sha = id.slice(0, 64);
    const known = (this.store.statement("SELECT value FROM settings WHERE key LIKE 'proof-attachment:%' AND value LIKE ?")
      .all(`%${sha}%`) as { value: string }[])
      .flatMap((row) => (JSON.parse(row.value) as ProofRecord).files)
      .find((file) => file.sha256 === sha);
    if (!known) throw new Error("Unknown proof file.");
    for (const directory of this.host.proofDirectories) {
      const path = join(directory, id);
      if (existsSync(path)) return { bytes: readFileSync(path), mimeType: known.mimeType, name: known.name };
    }
    throw new Error("That proof file is no longer stored on this computer.");
  }

  private async cachedDetail(ref: Ref, updatedAt?: string, fresh = false) {
    const key = prKey(ref);
    const cached = this.details.get(key);
    if (!fresh && cached && Date.now() - cached.at < DETAIL_MS && (!updatedAt || cached.updatedAt === updatedAt))
      return cached.detail;
    const detail = await this.host.detail(ref);
    this.details.set(key, { at: Date.now(), updatedAt: detail.updatedAt, detail });
    return detail;
  }

  private item(ref: Ref, detail: Detail) {
    const key = prKey(ref);
    const decision = this.decisions()[key];
    const links = this.tasks(key);
    const task = links[0];
    const subject = task ? taskSubject(this.store, task.taskId, detail.projectId) : null;
    const status = reviewStatus(detail, decision);
    return {
      key,
      ref: { projectId: ref.projectId, host: ref.host ?? "github.com", repository: ref.repository, number: ref.number },
      project: { id: detail.projectId, title: detail.projectTitle },
      title: detail.title,
      url: detail.url,
      author: detail.author?.login ?? detail.author?.name ?? null,
      state: detail.state,
      isDraft: detail.isDraft,
      headSha: detail.headSha ?? null,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      additions: detail.additions,
      deletions: detail.deletions,
      changedFiles: detail.changedFiles,
      updatedAt: detail.updatedAt,
      mergedAt: detail.mergedAt,
      checks: {
        passed: detail.checks.filter((check) => check.status === "success").length,
        failed: detail.checks.filter(failing).length,
        pending: detail.checks.filter(pending).length,
        total: detail.checks.length,
      },
      mergeability: detail.mergeability,
      autoMerge: detail.autoMergeEnabled ?? false,
      blockers: blockers(detail),
      status,
      decision: decision ?? null,
      task: task ? { id: task.taskId, title: subject?.title || null } : null,
      byTot: Boolean(task),
      proofCount: this.proof(key, links.map((link) => link.taskId)).length,
    };
  }

  // A custom PR window can have a newer GitHub result than the cached repository page.
  // Hold only display data, scoped to this host, never approvals or permission to act.
  private readonly observations = new Map<string, ListEntry>();

  observe(environmentId: string, projectId: string, repository: string, pr: PullRequestSummary) {
    const projectTitle = this.host.projectTitle?.(projectId);
    if (!projectTitle || pr.url.toLowerCase() !== `https://github.com/${repository.toLowerCase()}/pull/${pr.number}` ||
        !Number.isFinite(Date.parse(pr.updatedAt))) return false;
    const entry: ListEntry = {
      projectId, projectTitle, repository, host: "github.com", number: pr.number, title: pr.title,
      url: pr.url, createdAt: pr.createdAt, updatedAt: pr.updatedAt, observedAt: Date.now(),
      state: pr.status === "draft" ? "open" : pr.status, isDraft: pr.status === "draft",
      checksState: pr.checks.failed ? "failing" : pr.checks.pending ? "pending" : "passing",
    };
    const key = JSON.stringify([environmentId, projectId, prKey(entry)]);
    const previous = this.observations.get(key);
    if (previous && (previous.state === "merged" || Date.parse(previous.updatedAt) > Date.parse(entry.updatedAt))) return false;
    this.observations.delete(key);
    this.observations.set(key, entry);
    if (this.observations.size > MAX_CHAT_PULL_REQUESTS) this.observations.delete(this.observations.keys().next().value!);
    if (previous && previous.state === entry.state && previous.isDraft === entry.isDraft &&
        previous.updatedAt === entry.updatedAt && previous.checksState === entry.checksState) return false;
    this.details.delete(prKey(entry));
    return true;
  }

  private liveEntries(entries: ListEntry[], environmentId: string, ids: Set<string>, links: WorkerLink[]) {
    const rows = new Map(entries.map(entry => [prKey(entry), entry]));
    const apply = (entry: ListEntry) => {
      const key = prKey(entry);
      const prior = rows.get(key);
      if (!ids.has(entry.projectId)) return;
      if (prior) {
        if (prior.projectId !== entry.projectId || prior.state === "merged") return;
        const newer = Date.parse(prior.updatedAt) > Date.parse(entry.updatedAt) ||
          (prior.observedAt ?? 0) > (entry.observedAt ?? 0);
        if (entry.state !== "merged" && newer) return;
      }
      rows.set(key, { ...entry, createdAt: prior?.createdAt ?? entry.createdAt });
    };
    for (const link of links) {
      if (link.host !== "github.com" || !link.syncedAt || !link.state || !link.title ||
          !link.updatedAt || !ids.has(link.projectId) || !link.url ||
          link.url.toLowerCase() !== `https://github.com/${link.repository.toLowerCase()}/pull/${link.number}`) continue;
      const prior = rows.get(prKey(link));
      const projectTitle = prior?.projectTitle ?? this.host.projectTitle?.(link.projectId);
      if (!projectTitle || (!prior && Date.parse(link.linkedAt) < Date.now() - CHAT_OBSERVATION_MS)) continue;
      apply({ projectId: link.projectId, projectTitle, host: link.host, repository: link.repository,
        number: link.number, url: link.url, state: link.state, title: link.title, isDraft: !!link.isDraft,
        createdAt: link.linkedAt, updatedAt: link.updatedAt, observedAt: Date.parse(link.syncedAt),
        checksState: link.checksState ?? undefined });
    }
    for (const [key, entry] of this.observations) {
      if (!freshObservation(entry.observedAt, Date.now())) this.observations.delete(key);
      else if (key === JSON.stringify([environmentId, entry.projectId, prKey(entry)])) apply(entry);
    }
    return [...rows.values()];
  }

  private withWorkers(events: PullEvent[], links: WorkerLink[]) {
    const workers = new Map<string, Set<string>>();
    for (const link of links) {
      const key = JSON.stringify([link.projectId, prKey(link)]);
      if (!workers.has(key)) workers.set(key, new Set());
      workers.get(key)!.add(link.threadId);
    }
    return events.map(event => {
      const ids = workers.get(JSON.stringify([event.ref.projectId, event.key]));
      return ids ? { ...event, threadIds: [...ids].sort() } : event;
    });
  }

  // Restore the timeline without contacting the forge or changing observation dates.
  savedActivity(environmentId: string, projects: Set<string>) {
    const events = [...projects].flatMap(projectId =>
      this.store.get<{ events: PullEvent[] }>(`pull-events:${JSON.stringify([environmentId, projectId])}`)?.events ?? []);
    return this.withWorkers(events, this.host.workerLinks?.(environmentId) ?? []);
  }

  // Keep chat responsive without fetching review details or scanning every repository.
  async activity(environmentId: string, projects: string[], now = Date.now()) {
    const links = this.host.workerLinks?.(environmentId) ?? [];
    const recent = (at: string) => Date.parse(at) >= now - 60 * 60_000;
    const linked = Map.groupBy(links.filter(link => link.host === "github.com" &&
      (recent(link.linkedAt) || (link.mergedAt && recent(link.mergedAt)))), link => link.projectId);
    const selected = projects.filter(projectId => {
      const saved = this.store.get<{ events: PullEvent[] }>(`pull-events:${JSON.stringify([environmentId, projectId])}`);
      const rows = saved?.events ?? [];
      if (rows.some(event => event.ref.host === "github.com" &&
        (event.state === "open" || event.state === "draft") && recent(event.updatedAt))) return true;
      // Newly linked PRs can predate the active window or have already merged.
      const pending = linked.get(projectId);
      if (!pending) return false;
      const states = new Map(rows.map(event => [event.key, event.state]));
      return pending.some(link => !["merged", "closed"].includes(states.get(prKey(link)) ?? ""));
    });
    if (!selected.length) return [];
    const page = await this.host.list(selected);
    if (page.environmentId !== environmentId) return [];
    const ids = new Set(selected.filter(id => page.registeredIds?.has(id)));
    const entries = this.liveEntries(page.entries, environmentId, ids, links);
    const events = recordPullEvents(this.store, environmentId, ids, entries, undefined, now, links);
    return this.withWorkers(events.filter(event => recent(event.updatedAt) || recent(event.activityAt ?? "") ||
      linked.get(event.ref.projectId)?.some(link => prKey(link) === event.key)), links);
  }

  /** The queue: open pull requests on Tot's projects, plus ones decided in the last week. */
  async list() {
    const { entries: page, errors, registeredIds, environmentId } = await this.host.list();
    const links = environmentId ? this.host.workerLinks?.(environmentId) ?? [] : [];
    const entries = registeredIds && environmentId ? this.liveEntries(page, environmentId, registeredIds, links) : page;
    const recentCutoff = Date.now() - DONE_DAYS * 86_400_000;
    const decisions = this.decisions();
    const wanted = entries.filter((entry) => (entry.state === "open" && (!entry.isDraft || decisions[prKey(entry)]?.state === "rejected")) ||
      (entry.state !== "open" && decisions[prKey(entry)] && Date.parse(entry.updatedAt) > recentCutoff))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MAX_ITEMS);
    const items: ReturnType<ReviewQueue["item"]>[] = [];
    const failures: { title: string; message: string }[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, wanted.length) }, async () => {
      while (next < wanted.length) {
        const entry = wanted[next++]!;
        const ref: Ref = { projectId: entry.projectId, host: entry.host, repository: entry.repository, number: entry.number };
        this.refs.set(prKey(ref), ref);
        try {
          const cached = this.details.get(prKey(ref));
          // eslint-disable-next-line no-await-in-loop -- a small worker pool reads details a few at a time
          const item = this.item(ref, await this.cachedDetail(ref, entry.updatedAt, cached?.detail.isDraft !== entry.isDraft));
          if (item.status !== "draft") items.push(item);
        } catch (error) {
          failures.push({ title: `${entry.projectTitle} #${entry.number}`, message: error instanceof Error ? error.message : String(error) });
        }
      }
    }));
    // The same change may be mirrored on both services. Never collapse
    // unrelated PRs by number, or hide a decision made against either host.
    const mirrors = new Map<string, boolean>();
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.ref.host !== ORIGIN_HOST || !item.headSha || item.decision) continue;
      const github = items.find(other => other.ref.host === "github.com" &&
        other.ref.projectId === item.ref.projectId && other.ref.number === item.ref.number &&
        other.ref.repository.toLowerCase() === item.ref.repository.toLowerCase() &&
        other.headSha === item.headSha && other.baseBranch === item.baseBranch &&
        other.headBranch === item.headBranch && other.state === item.state && other.title === item.title);
      if (github) {
        const repo = item.ref.repository;
        if (!mirrors.has(repo)) mirrors.set(repo, await githubMirror(repo));
        if (mirrors.get(repo)) items.splice(i, 1);
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const now = Date.now();
    const checkFailures = new Map<string, boolean>();
    const chatPullRequests = entries
      .toSorted((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.updatedAt.localeCompare(a.updatedAt))
      .flatMap(entry => chatPullRequest(entry, this.details.get(prKey(entry))?.detail, now, checkFailures))
      .slice(0, MAX_CHAT_PULL_REQUESTS);
    const pullEvents = registeredIds && environmentId
      ? this.withWorkers(recordPullEvents(this.store, environmentId, registeredIds, entries, checkFailures, now, links), links)
      : [];
    // A cached detail can outlive a confirmed merge. Keep it out of the pending badge
    // and avoid rendering a contradictory open link alongside the merged event.
    const merged = new Set(pullEvents.filter(event => event.state === "merged").map(event => event.key));
    const current = items.filter(item => item.state === "merged" || !merged.has(item.key));
    return {
      items: current,
      waiting: current.filter(item => item.status === "needs-review" || item.status === "updated").length,
      chatPullRequests: chatPullRequests.filter(pr => pr.state === "merged" || !merged.has(prKey(pr))),
      pullEvents,
      errors: [...errors.map((error) => ({ title: error.projectTitle, message: error.message })), ...failures],
    };
  }

  /** One pull request with its body, every check and its proof. */
  async read(ref: Ref) {
    const detail = await this.cachedDetail(ref, undefined, true);
    const key = prKey(ref);
    const links = this.tasks(key);
    return {
      ...this.item(ref, detail),
      body: detail.body.slice(0, 20_000),
      allChecks: detail.checks.map(({ name, status, description, url, required }) =>
        ({ name, status, description: description ?? null, url: url ?? null, required: required ?? false })),
      proof: this.proof(key, links.map((link) => link.taskId)),
      canMerge: (detail.viewerPermissions?.actions ?? ["merge"]).includes("merge"),
    };
  }

  private async exact(ref: Ref, expectedHeadSha: unknown) {
    const detail = await this.cachedDetail(ref, undefined, true);
    if (typeof expectedHeadSha !== "string" || !expectedHeadSha || detail.headSha !== expectedHeadSha)
      throw new Error("This pull request changed since you opened it. Look over the new changes, then decide again.");
    return detail;
  }

  /**
   * Approve: merge now when nothing is pending, or arm auto-merge while checks run or the branch
   * catches up. Conflicts and failing checks stop it unless `override` says the user saw them.
   */
  async approve(ref: Ref, expectedHeadSha: unknown, override = false) {
    const detail = await this.exact(ref, expectedHeadSha);
    const key = prKey(ref);
    if (detail.state === "merged") return { status: "merged" as const };
    if (detail.state === "closed") throw new Error("This pull request is closed. Reopen it on the forge to review it again.");
    if (detail.viewerPermissions && !detail.viewerPermissions.actions.includes("merge"))
      throw new Error("Open this pull request on its host to merge it.");
    if (detail.isDraft) throw new Error("This pull request is still a draft.");
    if (reviewStatus(detail, this.decisions()[key]) === "changes-requested")
      throw new Error("You sent this back for changes. Approve it after the branch updates.");
    if (detail.mergeability === "conflicting")
      throw new Error(`It conflicts with ${detail.baseBranch}. Request changes so the agent resolves them.`);
    if (detail.checks.some(failing) && !override)
      throw new Error("Checks are failing. Request changes, or approve anyway if the failures don't matter.");
    const method = detail.mergeCapabilities.squash ? "squash" : detail.mergeCapabilities.merge ? "merge" : "rebase";
    const waiting = detail.checks.some(pending) || Boolean(detail.behindBy);
    let armed = false;
    if (waiting) {
      if (!detail.autoMergeEnabled) {
        try {
          await this.host.action(ref, "enable-auto-merge", { mergeMethod: method });
        } catch (error) {
          throw new Error(`Checks are still running and auto-merge isn't available here (${error instanceof Error ? error.message : String(error)}). Approve again when they finish.`);
        }
      }
      armed = true;
    } else {
      await this.host.action(ref, "merge", { mergeMethod: method, expectedHead: detail.headSha });
    }
    this.details.delete(key);
    this.decide(key, { state: "approved", headSha: detail.headSha!, at: new Date().toISOString(), armed });
    return { status: armed ? "merging" as const : "merged" as const };
  }

  /**
   * Reject with feedback: the project's bot gets it as a request to keep working on the same
   * branch, the feedback is left on the pull request, and an armed auto-merge is disarmed.
   */
  async reject(ref: Ref, expectedHeadSha: unknown, feedback: unknown, options: { comment?: boolean } = {}) {
    const text = typeof feedback === "string" ? feedback.trim() : "";
    if (!text) throw new Error("Say what needs to change so the agent can pick it up.");
    if (text.length > 8_000) throw new Error("Keep the feedback under 8,000 characters.");
    const detail = await this.exact(ref, expectedHeadSha);
    if (detail.state !== "open") throw new Error("Only an open pull request can go back for changes.");
    const key = prKey(ref);
    if (detail.autoMergeEnabled) await this.host.action(ref, "disable-auto-merge").catch(() => undefined);
    const bot = this.host.projectBot(detail.projectId);
    if (!bot) throw new Error("This project has no bot to pick up the changes.");
    const task = this.tasks(key)[0];
    const message = [
      `Review feedback on pull request #${detail.number} "${detail.title}" (${detail.url}), branch ${detail.headBranch}:`,
      "",
      text,
      "",
      "Make these changes on the same branch so this pull request updates; do not open a new one. " +
        "When it's ready, attach fresh proof (screenshots, and a short recording if it's visual) with the pull request URL, and say what changed. " +
        "It returns to the review queue as soon as the branch moves.",
      ...(task ? ["", `This belongs to task ${task.taskId}.`] : []),
    ].join("\n");
    // Each explicit retry must reach the bot even if the stopped attempt never pushed.
    const previous = this.decisions()[key];
    const attempt = previous?.headSha === detail.headSha ? previous.at : crypto.randomUUID();
    const sent = await this.host.send(bot.id, message, `review:${key}:${detail.headSha}:${attempt}`);
    if (!sent.delivered) throw new Error(sent.note ?? `${bot.name} couldn't take the feedback right now.`);
    if (options.comment !== false)
      await this.host.comment(ref, `**Changes requested in Tot review**\n\n${text}`).catch(() => undefined);
    this.details.delete(key);
    this.decide(key, { state: "rejected", headSha: detail.headSha!, at: new Date().toISOString(), feedback: text });
    return { status: "changes-requested" as const, sentTo: bot.name };
  }

  /** Ask the project's bot for proof of the pull request working, without changing its state. */
  async requestProof(ref: Ref, note: unknown) {
    const detail = await this.cachedDetail(ref, undefined, true);
    const bot = this.host.projectBot(detail.projectId);
    if (!bot) throw new Error("This project has no bot to collect proof.");
    const extra = typeof note === "string" && note.trim() ? `\n\nSpecifically: ${note.trim().slice(0, 2000)}` : "";
    const sent = await this.host.send(bot.id, [
      `Before I review pull request #${detail.number} "${detail.title}" (${detail.url}), show me it working.`,
      "Run it from branch " + detail.headBranch + " and attach proof with the pull request URL: screenshots of each changed screen or output, " +
        "and a short screen recording if the change is interactive. Note what each shows." + extra,
    ].join("\n"), `review-proof:${prKey(ref)}:${detail.headSha}`);
    if (!sent.delivered) throw new Error(sent.note ?? `${bot.name} couldn't take the request right now.`);
    return { sentTo: bot.name };
  }

  /** Forget a decision so the pull request is reviewed fresh. */
  async reopen(ref: Ref, expectedHeadSha: unknown) {
    const detail = await this.exact(ref, expectedHeadSha);
    if (reviewStatus(detail, this.decisions()[prKey(ref)]) !== "changes-requested")
      throw new Error("This request is no longer waiting for changes. Refresh the review queue.");
    this.decide(prKey(ref), null);
    return { status: reviewStatus(detail) };
  }
}
