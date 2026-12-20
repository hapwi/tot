import { CursorReviews, ORIGIN_CURSOR } from "../cursor-reviews.ts";
import { isRecord } from "../shared/json.ts";
import { settingsProjects } from "../projects.ts";
import type { T3ChatClient } from "./t3-client.ts";
import type { McpTool } from "../shared/worker-mcp.ts";

const states = ["open", "closed", "merged", "all"] as const;
type Cursors = Record<string, string>;
type MergeWindow = { from: string; before: string };

export type ProjectPullRequestListInput = {
  state: (typeof states)[number];
  projectIds?: string[];
  mergedBetween?: MergeWindow;
  updatedSince?: string;
  cursors?: Cursors;
  limit: number;
};

type PullRequest = {
  host: string;
  repository: string;
  projectId: string;
  projectTitle: string;
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  baseBranch: string;
  headBranch: string;
  createdAt?: string;
  updatedAt: string;
  closedAt?: string | null;
  mergedAt?: string | null;
  observedAt?: number;
  checksState?: "passing" | "failing" | "pending";
};

type ListOptions = { maxBytes?: number; includeObservation?: boolean; registeredIds?: Set<string> };

export type ProjectPullRequestListPage = {
  entries: PullRequest[];
  errors: { projectId: string; projectTitle: string; message: string }[];
  providers: { host: string; configured: boolean; detail: string | null; projectCount: number }[];
  truncated: boolean;
  nextCursors: Cursors;
};

const cursorLists = new CursorReviews(async () => []);

// Both the work area and Tot's reports use the same live registry, never a forge-wide search.
export async function readRegisteredProjectPullRequests(
  rpc: Pick<T3ChatClient, "projectSnapshot" | "runtime" | "request">,
  input: Record<string, unknown>,
  assertCurrent = () => {},
  options: ListOptions = {},
) {
  const runtime = rpc.runtime();
  const projects = await rpc.projectSnapshot();
  const registered = settingsProjects(projects, runtime).filter(p => !p.deletedAt && p.workspaceRoot);
  const ids = new Set(registered.map(project => project.id));
  for (const id of ids) options.registeredIds?.add(id);
  return readProjectPullRequests(input, async (request) => {
    assertCurrent();
    if (rpc.runtime().environmentId !== runtime.environmentId)
      throw new Error("Tot’s project registry changed. Refresh and try again.");
    const projectIds = [...new Set(request.projectIds ?? ids)];
    if (projectIds.some((id) => !ids.has(id)))
      throw new Error("Only projects already added to Tot can be checked for pull requests.");
    if (projectIds.length > 100)
      throw new Error("Select up to 100 projects already added to Tot per pull request lookup.");
    const empty: ProjectPullRequestListPage = { entries: [], errors: [], providers: [], truncated: false, nextCursors: {} };
    if (!projectIds.length) return empty;
    const selected = registered.filter(p => projectIds.includes(p.id));
    const cursors = request.cursors && Object.fromEntries(Object.entries(request.cursors)
      .filter(([key]) => !key.startsWith(ORIGIN_CURSOR)));
    const [native, origin] = await Promise.all([
      cursors && !Object.keys(cursors).length ? empty :
        rpc.request("pullRequests.list", { ...request, projectIds, cursors }).catch(() => ({
          ...empty, errors: [{ projectId: "", projectTitle: "Review", message: "Couldn’t read host pull requests." }],
        })),
      !request.cursors || Object.keys(request.cursors).some(key => key.startsWith(ORIGIN_CURSOR))
        ? cursorLists.list(selected, request) : empty,
    ]);
    assertCurrent();
    if (rpc.runtime().environmentId !== runtime.environmentId)
      throw new Error("Tot’s project registry changed. Refresh and try again.");
    return {
      entries: [...native.entries, ...origin.entries],
      errors: [...native.errors, ...origin.errors],
      providers: [...native.providers, ...origin.providers],
      truncated: native.truncated || origin.truncated,
      nextCursors: { ...native.nextCursors, ...origin.nextCursors },
    };
  }, options);
}

export const projectPullRequestsTool: McpTool = {
  name: "tot_pull_requests",
  description:
    "Read live PRs from the repositories of this Tot host’s registered projects, including unlinked PRs. Omit projectIds for all registered repositories. For a day or date range, set mergedBetween.from (inclusive) and before (exclusive) to ISO timestamps with offsets for the user’s timezone. Follow nextCursors with the same filters until it is empty. If complete is false, report the specific missing coverage. PR evidence does not cover direct commits, releases or deployments.",
  inputSchema: {
    type: "object",
    properties: {
      projectIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 },
      state: { enum: [...states], description: "Default: open, or merged with a merge window." },
      mergedBetween: {
        type: "object",
        properties: { from: { type: "string" }, before: { type: "string" } },
        required: ["from", "before"],
        additionalProperties: false,
      },
      cursors: { type: "object", additionalProperties: { type: "string" } },
      limit: { type: "integer", minimum: 1, maximum: 30, description: "Page size per repository." },
    },
    additionalProperties: false,
  },
};

function readWindow(value: unknown): MergeWindow | undefined {
  if (value === undefined) return;
  if (
    !isRecord(value) ||
    typeof value.from !== "string" ||
    typeof value.before !== "string" ||
    ![value.from, value.before].every((at) =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(at),
    ) ||
    !(Date.parse(value.from) < Date.parse(value.before))
  )
    throw new Error("Pass a start and an exclusive end as ISO timestamps with time zone offsets.");
  return { from: new Date(value.from).toISOString(), before: new Date(value.before).toISOString() };
}

export async function readProjectPullRequests(
  input: Record<string, unknown>,
  read: (input: ProjectPullRequestListInput) => Promise<ProjectPullRequestListPage>,
  /** The model's tools keep pages small; the Review page reads the whole list. */
  { maxBytes = 23_000, includeObservation = false }: ListOptions = {},
) {
  const mergedBetween = readWindow(input.mergedBetween);
  const state = input.state ?? (mergedBetween ? "merged" : "open");
  if (!states.some((value) => value === state) || (mergedBetween && state !== "merged"))
    throw new Error("Choose open, closed, merged or all. A merge window requires merged.");
  const projectIds = input.projectIds;
  if (
    projectIds !== undefined &&
    (!Array.isArray(projectIds) ||
      !projectIds.length ||
      projectIds.length > 100 ||
      projectIds.some((id) => typeof id !== "string" || !id.trim()))
  )
    throw new Error("Choose up to 100 exact registered project IDs.");
  const limit = input.limit ?? 15;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 30)
    throw new Error("Choose a PR page size from 1 to 30.");
  const initialCursor = input.cursors;
  if (
    initialCursor !== undefined &&
    (!isRecord(initialCursor) ||
      Object.keys(initialCursor).length === 0 ||
      Object.values(initialCursor).some(
        (value) => typeof value !== "string" || !value.length || value.length > 4096,
      ))
  )
    throw new Error("Use the returned nextCursors to continue.");

  let cursors = initialCursor as Cursors | undefined;
  let entries = new Map<string, PullRequest>();
  const errors = new Map<string, { projectId: string; projectTitle: string; message: string }>();
  let providers: ProjectPullRequestListPage["providers"] = [];
  const coverageIssues = new Set<string>();
  // Merge reports normally fit in one call. Bound the work and keep a resumable cursor
  // if a repository has long history or a busy reporting window.
  for (let pageIndex = 0; pageIndex < (mergedBetween ? 5 : 1); pageIndex++) {
    const page = await read({
      state: state as ProjectPullRequestListInput["state"],
      projectIds: projectIds as string[] | undefined,
      mergedBetween,
      cursors,
      limit,
    }).catch((error: unknown) => {
      if (pageIndex === 0) throw error;
      coverageIssues.add("A later PR page could not be read. Retry from nextCursors.");
      return null;
    });
    if (!page) break;
    const next = new Map(entries);
    for (const {
      host,
      repository,
      projectId,
      projectTitle,
      number,
      title,
      url,
      state,
      isDraft,
      baseBranch,
      headBranch,
      createdAt,
      updatedAt,
      mergedAt,
      observedAt,
      checksState,
    } of page.entries) {
      next.set(`${host}/${repository.toLowerCase()}#${number}`, {
        host,
        repository,
        projectId,
        projectTitle,
        number,
        title,
        url,
        state,
        isDraft,
        baseBranch,
        headBranch,
        updatedAt,
        mergedAt,
        ...(includeObservation && createdAt ? { createdAt } : {}),
        ...(includeObservation && observedAt !== undefined ? { observedAt } : {}),
        ...(includeObservation && checksState !== undefined ? { checksState } : {}),
      });
    }
    if (Buffer.byteLength(JSON.stringify([...next.values()])) > maxBytes) {
      if (pageIndex === 0)
        throw new Error("This PR page is too large. Retry with a smaller limit or project scope.");
      break;
    }
    entries = next;
    for (const error of page.errors) errors.set(error.projectId, error);
    providers = page.providers;
    const hasNext = Object.keys(page.nextCursors).length > 0;
    if (page.truncated && !hasNext)
      coverageIssues.add("A forge returned an incomplete PR page without a continuation.");
    if (
      cursors &&
      hasNext &&
      Object.keys(cursors).length === Object.keys(page.nextCursors).length &&
      Object.entries(page.nextCursors).every(([key, value]) => cursors?.[key] === value)
    ) {
      coverageIssues.add("A forge repeated the same PR cursor.");
      cursors = undefined;
      break;
    }
    cursors = hasNext ? page.nextCursors : undefined;
    if (!hasNext) break;
  }
  const pullRequests = [...entries.values()].toSorted(
    (a, b) =>
      Date.parse(((state === "merged" || mergedBetween) && b.mergedAt) || b.updatedAt) -
      Date.parse(((state === "merged" || mergedBetween) && a.mergedAt) || a.updatedAt),
  );
  return {
    state,
    mergedBetween,
    pullRequests,
    errors: [...errors.values()],
    providers,
    coverageIssues: [...coverageIssues],
    complete:
      !cursors &&
      coverageIssues.size === 0 &&
      errors.size === 0 &&
      providers.every((provider) => provider.configured),
    nextCursors: cursors ?? {},
  };
}
