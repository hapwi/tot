import { settingsProjects } from "../projects.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { ProjectPullRequestListPage } from "./project-pull-requests.ts";
import type { T3ChatClient } from "./t3-client.ts";

type Day = { date: string; timeZone: string; from: string; before: string };
type Run = {
  projectId: string;
  threadId: string;
  runId: string;
  title: string;
  status: string;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  count: number;
  summary: string | null;
};

export const projectOverviewTool: McpTool = {
  name: "tot_project_overview",
  description:
    "Read a calendar day of native project work and forge PR outcomes across Tot's registered projects and paired Tot hosts. No work is launched. Defaults to the previous day in the routine's saved timezone, or the host's timezone in chat. In chat, specify YYYY-MM-DD and an IANA timezone if needed. A scoped routine stays on its project. Counts are evidence; examples are bounded. Report inaccessible sources separately from verified no activity.",
  inputSchema: {
    type: "object",
    properties: {
      date: { type: "string", description: "Explicit local day, YYYY-MM-DD. Omit for yesterday." },
      timeZone: { type: "string", description: "IANA timezone for a chat request." },
      offset: {
        type: "integer",
        minimum: 0,
        description: "Continue from nextOffset, if provided.",
      },
      projectIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 },
    },
    additionalProperties: false,
  },
};

const DAY = 86_400_000;

/** Find the first instant of each civil date, even when the UTC offset changes at midnight. */
export function overviewDay(timeZone: string, scheduledFor: string, date?: string): Day {
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const anchor = Date.parse(scheduledFor);
  const civil = local.format(anchor);
  const midnight = (value: string) => Date.parse(`${value}T00:00:00Z`);
  const day = date ?? new Date(midnight(civil) - DAY).toISOString().slice(0, 10);
  const ideal = midnight(day);
  if (
    !/^\d{4}-\d\d-\d\d$/.test(day) ||
    !Number.isFinite(ideal) ||
    new Date(ideal).toISOString().slice(0, 10) !== day
  )
    throw new Error("Choose a real calendar date in YYYY-MM-DD format.");
  const first = (utcDate: number) => {
    const target = new Date(utcDate).toISOString().slice(0, 10);
    let low = utcDate - 2 * DAY;
    let high = utcDate + 2 * DAY;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (local.format(middle) < target) low = middle;
      else high = middle;
    }
    return high;
  };
  const from = first(ideal);
  const before = first(ideal + DAY);
  if (from >= before) throw new Error("That calendar date did not exist in this timezone.");
  return {
    date: day,
    timeZone,
    from: new Date(from).toISOString(),
    before: new Date(before).toISOString(),
  };
}

const contains = ({ from, before }: Day, at?: string | null) => {
  const stamp = Date.parse(at ?? "");
  return stamp >= Date.parse(from) && stamp < Date.parse(before);
};
const message = (reason: unknown, otherwise: string) =>
  reason instanceof Error && reason.message ? reason.message.slice(0, 240) : otherwise;

export async function readOverviewPullRequests(
  day: Day,
  read: (cursors?: Record<string, string>) => Promise<ProjectPullRequestListPage>,
) {
  type Row = ProjectPullRequestListPage["entries"][number];
  const results = new Map<string, Row>();
  const gaps = new Set<string>();
  let cursor: Record<string, string> | undefined;
  const visited = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const page = await read(cursor).catch((error: unknown) => {
      gaps.add(message(error, "The forge could not be read."));
      return null;
    });
    if (!page) {
      cursor = undefined;
      break;
    }
    if (!page.providers.length) gaps.add("No supported PR repository was found for this project.");
    for (const provider of page.providers)
      if (!provider.configured) gaps.add(provider.detail ?? `${provider.host} could not be read.`);
    for (const error of page.errors) gaps.add(error.message);
    for (const row of page.entries)
      results.set(`${row.host}/${row.repository.toLowerCase()}#${row.number}`, row);

    cursor = Object.keys(page.nextCursors).length ? page.nextCursors : undefined;
    if (!cursor) {
      if (page.truncated) gaps.add("The forge returned an incomplete PR page.");
      break;
    }
    const key = JSON.stringify(Object.entries(cursor).sort());
    if (visited.has(key)) {
      gaps.add("The forge repeated a PR page.");
      cursor = undefined;
      break;
    }
    visited.add(key);
  }
  if (cursor) gaps.add("More PR pages remained at the overview’s read limit.");

  type Result = ReturnType<typeof summarize>;
  const summarize = (row: Row) => ({
    number: row.number,
    title: row.title.slice(0, 180),
    url: row.url,
    stateNow: row.state,
    ...(contains(day, row.createdAt) ? { openedAt: row.createdAt } : {}),
    ...(contains(day, row.updatedAt) ? { latestUpdateAt: row.updatedAt } : {}),
    ...(contains(day, row.closedAt) ? { closedAt: row.closedAt } : {}),
    ...(row.mergedAt ? { mergedAt: row.mergedAt } : {}),
  });
  const merged: Result[] = [];
  const notMergedByEnd: Result[] = [];
  for (const row of results.values()) {
    if (row.state === "merged" && !Number.isFinite(Date.parse(row.mergedAt ?? ""))) {
      gaps.add("The forge returned a merged PR without its merge time.");
    } else if (contains(day, row.mergedAt)) {
      merged.push(summarize(row));
    } else if (
      [row.createdAt, row.updatedAt, row.closedAt].some((at) => contains(day, at)) &&
      !(Date.parse(row.mergedAt ?? "") < Date.parse(day.before))
    ) {
      notMergedByEnd.push(summarize(row));
    }
  }
  merged.sort((a, b) => Date.parse(b.mergedAt!) - Date.parse(a.mergedAt!));
  return {
    mergedCount: merged.length,
    notMergedByEndCount: notMergedByEnd.length,
    merged: merged.slice(0, 6),
    notMergedByEnd: notMergedByEnd.slice(0, 6),
    gaps: [...gaps],
  };
}

export async function readProjectOverview(
  rpc: Pick<T3ChatClient, "projectSnapshot" | "runtime" | "request">,
  day: Day,
  projectIds?: string[],
  assertCurrent = () => {},
) {
  const runtime = rpc.runtime();
  const projects = settingsProjects(await rpc.projectSnapshot(), runtime).filter(
    (project) => !project.deletedAt && Boolean(project.workspaceRoot),
  );
  const check = () => {
    assertCurrent();
    if (runtime.environmentId !== rpc.runtime().environmentId)
      throw new Error("Tot’s project environment changed while reading the overview.");
  };
  check();
  if (projectIds?.some((id) => !projects.some((project) => project.id === id)))
    throw new Error("Choose exact registered project IDs on this Tot host.");
  const selected = projects.filter((project) => !projectIds || projectIds.includes(project.id));
  const overview = [];
  const signal = AbortSignal.timeout(24_000);
  const readOptions = { timeoutMs: 9000, signal };
  for (let start = 0; start < selected.length; start += 4) {
    check();
    const batch = selected.slice(start, start + 4);
    const [activity, ...pullRequests] = await Promise.all([
      rpc
        .request(
          "orchestration.projectActivity",
          {
            projectIds: batch.map(({ id }) => id),
            from: day.from,
            before: day.before,
          },
          readOptions,
        )
        .then(
          (rows) => ({ rows, gap: null }),
          (error: unknown) => ({
            rows: [] as Run[],
            gap: message(error, "Tot's work history could not be read."),
          }),
        ),
      ...batch.map((project) =>
        readOverviewPullRequests(day, (cursors) => {
          check();
          return rpc.request(
            "pullRequests.list",
            {
              projectIds: [project.id],
              state: "all",
              updatedSince: day.from,
              limit: 80,
              ...(cursors ? { cursors } : {}),
            },
            readOptions,
          );
        }),
      ),
    ]);
    check();
    for (const [index, project] of batch.entries()) {
      const rows = activity.rows.filter((row) => row.projectId === project.id);
      overview.push({
        projectId: project.id,
        title: project.title,
        work: {
          runCount: activity.gap ? null : (rows[0]?.count ?? 0),
          runs: rows.map(
            ({ threadId, runId, title, status, requestedAt, startedAt, completedAt, summary }) => ({
              threadId,
              runId,
              title,
              statusNow: status,
              requestedAt,
              startedAt,
              completedAt,
              reportedSummary: summary,
            }),
          ),
          gap: activity.gap,
        },
        pullRequests: pullRequests[index]!,
      });
    }
  }
  return {
    environmentId: runtime.environmentId,
    projectCount: overview.length,
    projects: overview,
  };
}

type ProjectReport = Awaited<ReturnType<typeof readProjectOverview>>["projects"][number] & {
  host: string;
};

export function pageOverview(projects: ProjectReport[], offset: number) {
  // Keep individual reports below the MCP output cap. Counts remain visible even when examples
  // are bounded. Coverage gaps and current state are never implied by absence from an example list.
  const page: ProjectReport[] = [];
  let bytes = 0;
  for (const project of projects.slice(offset)) {
    bytes += Buffer.byteLength(JSON.stringify(project)) + 1;
    if (page.length && bytes > 25000) break;
    page.push(project);
  }
  return {
    projectCount: projects.length,
    projects: page,
    nextOffset: offset + page.length < projects.length ? offset + page.length : null,
    coverageNote:
      "Work examples are retained native runs. Bot summaries are self-reported. PRs use forge merge, open, close and latest-update timestamps; later edits can replace older update timestamps. State marked Now is not historic. No PR result proves a deployment.",
  };
}
