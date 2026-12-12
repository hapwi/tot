// Origin REST shapes and check mapping follow T3 Code's source-control-cursor-origin
// (MIT, Copyright 2026 T3 Tools Inc., see backend/LICENSE). The CLI owns authentication.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord } from "./shared/json.ts";
import type { ProjectPullRequestListInput, ProjectPullRequestListPage as Page } from "./chat/project-pull-requests.ts";
import type { Check, Detail, Ref } from "./review-queue.ts";

export const ORIGIN_HOST = "origin.cursor.com";
type Project = { id: string; title: string; workspaceRoot: string };
export const ORIGIN_CURSOR = ORIGIN_HOST + " ";
type Api = (path: string, body?: Record<string, string>) => Promise<unknown>;
const run = promisify(execFile);

async function repositories(root: string) {
  const { stdout } = await run("git", ["-C", root, "remote", "-v"], { timeout: 4_000 });
  const found = new Set<string>();
  for (const line of stdout.split("\n")) {
    const url = line.match(/^\S+\s+(\S+)\s+\(fetch\)$/)?.[1];
    const repo = url?.replace(/\/$/, "").replace(/\.git$/i, "")
      .match(/^(?:https:\/\/|ssh:\/\/(?:git@)?|git@)origin\.cursor\.com[/:]([\w.-]+\/[\w.-]+)$/i)?.[1];
    if (repo && !repo.split("/").some(part => part === "." || part === "..")) found.add(repo);
  }
  return [...found];
}

async function cli(args: string[], body?: Record<string, string>): Promise<unknown> {
  const invoke = (binary: string) => {
    const task = run(binary, args, { timeout: 12_000, maxBuffer: 4_000_000, cwd: homedir() });
    task.child.stdin?.on("error", () => {}).end(body ? JSON.stringify(body) : "");
    return task;
  };
  try {
    const { stdout } = await invoke("origin").catch(err => {
      if (err.code !== "ENOENT") throw err;
      return invoke(join(homedir(), ".local/bin/origin"));
    });
    return stdout.trim() ? JSON.parse(stdout) : {};
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") throw new Error("Install the Cursor Origin CLI on the Tot host.");
    if (error instanceof Error && /not authenticated|not logged in|auth login|unauthorized/i.test(error.message))
      throw new Error("Sign in on the Tot host with origin auth login.");
    throw new Error("Cursor Origin could not complete the request. Check access and refresh.");
  }
}

const originApi: Api = (path, body) =>
  cli(["api", path, ...(body ? ["-X", "POST", "--input", "-"] : [])], body);

export async function githubMirror(repository: string) {
  const repo = await cli(["repo", "view", repository, "--json", "mirrorStatus,githubNodeId"]).catch(() => null);
  return isRecord(repo) && typeof repo.mirrorStatus === "string" &&
    repo.mirrorStatus !== "no-mirror" && !!repo.githubNodeId;
}

function pull(raw: unknown, project: Project, repository: string): Detail {
  if (!isRecord(raw) || !isRecord(raw.head) || !isRecord(raw.base) ||
      typeof raw.head.ref !== "string" || typeof raw.base.ref !== "string" ||
      typeof raw.title !== "string" || !Number.isSafeInteger(Number(raw.number)) || Number(raw.number) <= 0)
    throw new Error("Invalid Cursor Origin pull request.");
  const number = Number(raw.number);
  const author = isRecord(raw.author) ? raw.author : {};
  const user = isRecord(author.user) ? author.user : {};
  const version = isRecord(raw.version) ? raw.version : {};
  const headSha = typeof raw.head.sha === "string" && /^[a-f0-9]{40,64}$/i.test(raw.head.sha) ? raw.head.sha : undefined;
  const status = headSha && version.headSha === headSha && isRecord(version.potentialMergeCommit)
    ? version.potentialMergeCommit.state : null;
  const date = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null;
  const createdAt = date(raw.createdAt) ?? new Date(0).toISOString();
  const stacked = isRecord(raw.stack) && !!raw.stack.parentPullRequest;
  return {
    projectId: project.id, projectTitle: project.title, repository, number, title: raw.title,
    url: `https://cursor.com/codebase/${repository}/pull/${number}`,
    body: typeof raw.body === "string" ? raw.body : "",
    author: typeof user.handle === "string" ? { login: user.handle } : null,
    state: raw.merged || raw.mergedAt || raw.state === "merged" ? "merged" : raw.state === "closed" ? "closed" : "open",
    isDraft: raw.draft === true || raw.state === "draft",
    headSha, headBranch: raw.head.ref, baseBranch: raw.base.ref, createdAt,
    updatedAt: date(raw.updatedAt) ?? createdAt, mergedAt: date(raw.mergedAt), closedAt: date(raw.closedAt),
    additions: Number(raw.additions) || 0, deletions: Number(raw.deletions) || 0, changedFiles: Number(raw.changedFiles) || 0,
    checks: [], mergeability: status === "prepared" ? "mergeable" : status === "merge_conflict" ? "conflicting" : "unknown",
    mergeCapabilities: { squash: true, merge: true, rebase: false },
    viewerPermissions: { actions: stacked || !headSha || raw.state !== "open" ? [] : ["merge"] },
  };
}

function check(run: unknown): Check {
  if (!isRecord(run) || typeof run.name !== "string") throw new Error("Invalid Cursor check.");
  const status = run.status !== "completed" ? (run.status === "failing" ? "failure" : "pending")
    : run.conclusion === "success" ? "success" : run.conclusion === "skipped" ? "skipped"
    : run.conclusion === "neutral" || run.conclusion === "stale" ? "neutral"
    : run.conclusion === "cancelled" ? "cancelled" : run.conclusion === "action_required" ? "action-required" : "failure";
  return { name: run.name, status, url: typeof run.detailsUrl === "string" && run.detailsUrl.startsWith("https://") ? run.detailsUrl : null };
}

export class CursorReviews {
  private cache = new Map<string, { at: number; repos: Promise<string[]> }>();
  private projects: () => Promise<Project[]>;
  private api: Api;

  constructor(projects: () => Promise<Project[]>, api: Api = originApi) {
    this.projects = projects;
    this.api = api;
  }

  async list(projects: Project[], request: ProjectPullRequestListInput): Promise<Page> {
    const nextCursors: Record<string, string> = {};
    const entries: Page["entries"] = [];
    const errors: Page["errors"] = [];
    const seen = new Set<string>();
    // Coalesce simultaneous checks by multiple devices. A mutation always
    // verifies live registration and remotes independently below.
    for (const [key, value] of this.cache) if (Date.now() - value.at >= 300_000) this.cache.delete(key);
    let index = 0;
    const scan = async () => {
      while (index < projects.length) {
        const project = projects[index++]!;
        const root = project.workspaceRoot;
        let cached = this.cache.get(root);
        if (!cached) {
          cached = { at: Date.now(), repos: repositories(root).catch(() => []) };
          this.cache.set(root, cached);
        }
        for (const repository of await cached.repos) {
          const key = ORIGIN_CURSOR + repository.toLowerCase();
          if (seen.has(repository.toLowerCase()) || (request.cursors && !request.cursors[key])) continue;
          seen.add(repository.toLowerCase());
          try {
            const query = new URLSearchParams({ state: request.state, pageSize: String(request.limit), sortBy: "updated" });
            if (request.cursors) query.set("pageToken", request.cursors[key]!);
            const page = await this.api(`/repos/${repository}/pulls?${query}`);
            if (!isRecord(page) || (page.pullRequests != null && !Array.isArray(page.pullRequests))) throw new Error("Invalid Cursor Origin response.");
            if (typeof page.nextPageToken === "string" && page.nextPageToken) nextCursors[key] = page.nextPageToken;
            for (const raw of page.pullRequests ?? []) {
              const item = pull(raw, project, repository);
              if (request.state !== "all" && item.state !== request.state) continue;
              const range = request.mergedBetween;
              if (range && (!item.mergedAt || Date.parse(item.mergedAt) < Date.parse(range.from) ||
                  Date.parse(item.mergedAt) >= Date.parse(range.before))) continue;
              const { number, title, url, state, isDraft, baseBranch, headBranch, updatedAt, mergedAt } = item;
              entries.push({ projectId: project.id, projectTitle: project.title, repository, host: ORIGIN_HOST,
                number, title, url, state, isDraft, baseBranch, headBranch, updatedAt, mergedAt });
            }
          } catch (error) {
            errors.push({ projectId: project.id, projectTitle: project.title, message: error instanceof Error ? error.message : "Cursor Origin unavailable." });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, projects.length) }, scan));
    return { entries, errors, truncated: Object.keys(nextCursors).length > 0, nextCursors,
      providers: seen.size ? [{ host: ORIGIN_HOST, configured: errors.length < seen.size, projectCount: seen.size,
        detail: errors[0]?.message ?? null }] : [] };
  }

  private async resolve(ref: Ref) {
    const project = (await this.projects()).find(p => p.id === ref.projectId);
    if (ref.host !== ORIGIN_HOST || !project || !Number.isSafeInteger(ref.number) || ref.number <= 0 ||
        !(await repositories(project.workspaceRoot)).includes(ref.repository))
      throw new Error("Choose a registered Cursor Origin repository.");
    return { project, path: `/repos/${ref.repository}/pulls/${ref.number}` };
  }

  async detail(ref: Ref) {
    const { project, path } = await this.resolve(ref);
    const item = pull(await this.api(path), project, ref.repository);
    if (item.number !== ref.number) throw new Error("Cursor Origin returned a different pull request.");
    if (item.headSha && item.state === "open") {
      try {
        const page = await this.api(`/repos/${ref.repository}/commits/${item.headSha}/check-runs`);
        if (!isRecord(page) || (page.checkRuns != null && !Array.isArray(page.checkRuns)) || page.nextPageToken) throw new Error();
        item.checks = (page.checkRuns ?? []).map(check);
      } catch {
        item.checks = [{ name: "Cursor checks unavailable", status: "pending" }];
      }
    }
    return item;
  }

  async action(ref: Ref, action: string, expectedHead?: string) {
    if (action !== "merge") throw new Error("Wait for Cursor Origin checks to finish before approving.");
    const { project, path } = await this.resolve(ref);
    const settings = await this.api(`/repos/${ref.repository}`);
    if (!isRecord(settings) || (settings.allowSquashMerge === false && settings.allowMergeCommit === false))
      throw new Error("No supported merge method for this Cursor Origin repository.");
    const mergeMethod = settings.allowSquashMerge === false ? "merge" : "squash";
    const item = pull(await this.api(path), project, ref.repository);
    if (item.number !== ref.number || !expectedHead || item.headSha !== expectedHead || item.isDraft ||
        item.state !== "open" || item.mergeability === "conflicting" || !item.viewerPermissions?.actions.includes("merge"))
      throw new Error("Refresh and review this change in Cursor Origin before merging.");
    const result = await this.api(path + "/merge", { mergeMethod });
    if (isRecord(result) && result.merged === false) throw new Error("Cursor Origin did not merge this change.");
    return result;
  }

  async comment(ref: Ref, body: string) {
    const { path } = await this.resolve(ref);
    return this.api(path + "/comments", { body });
  }
}
