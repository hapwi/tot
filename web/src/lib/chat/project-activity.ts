import type { Project, Agent, WorkSummaryItem } from "../api.ts";
import type { Projection } from "./projection.ts";
type Row = Projection["visibleTurnItems"][number];
type Context = {
  projects: readonly Project[];
  agents: readonly Agent[];
  tasks: readonly WorkSummaryItem[];
  works: readonly { id: string; project_id?: string | null }[];
  requests?: readonly { runId: string; text: string }[];
};

/** A public request may name one known project. Never fuzzy-match names or pick among several. */
function requestProject(text: string, projects: readonly Project[]) {
  const matches = projects.filter((project) =>
    [project.id, project.title].some((name) => {
      const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return (
        escaped &&
        new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, "iu").test(text)
      );
    }),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Exact IDs/ownership take priority; request context is scoped to its own run only. */
export function projectActivityGroups(rows: Row[], context: Context) {
  const groups = new Map<string, { project?: Project; rows: Row[] }>();
  const resolved = rows.map((row) => {
    const item = row.item;
    const input =
      "input" in item && item.input && typeof item.input === "object"
        ? (item.input as Record<string, unknown>)
        : {};
    let projectId: string | undefined;
    if (typeof input.projectId === "string") projectId = input.projectId;
    else {
      const ids = new Set<string>();
      for (const work of context.works)
        if (work.id === input.workId && work.project_id) ids.add(work.project_id);
      for (const agent of context.agents)
        if (
          agent.threadId === input.threadId &&
          agent.projectId &&
          (!input.environmentId || agent.environmentId === input.environmentId)
        )
          ids.add(agent.projectId);
      for (const task of context.tasks)
        if (
          task.projectId &&
          (task.id === input.taskId ||
            task.workIds.includes(String(input.workId)) ||
            task.threads.some((thread) => thread.threadId === input.threadId) ||
            (item.runId && task.chatRuns?.includes(item.runId)))
        )
          ids.add(task.projectId);
      if (ids.size === 1) projectId = [...ids][0];
    }
    return {
      row,
      project: context.projects.find((project) => project.id === projectId),
      explicit: typeof input.projectId === "string",
    };
  });
  const runProjects = new Map<string, Set<Project>>();
  for (const { row, project } of resolved) {
    if (!project || !row.item.runId) continue;
    const projects = runProjects.get(row.item.runId) ?? new Set<Project>();
    projects.add(project);
    runProjects.set(row.item.runId, projects);
  }
  const requestsByRun = new Map(
    [...(context.requests ?? [])].reverse().map((request) => [request.runId, request]),
  );
  for (const entry of resolved) {
    const { row, explicit } = entry;
    const scoped = row.item.runId ? runProjects.get(row.item.runId) : undefined;
    const request = row.item.runId ? requestsByRun.get(row.item.runId) : undefined;
    const fallback = !explicit
      ? scoped?.size === 1
        ? [...scoped][0]
        : !scoped?.size && request
          ? requestProject(request.text, context.projects)
          : undefined
      : undefined;
    const project = entry.project ?? fallback;
    const key = project?.id ?? "unscoped";
    const group = groups.get(key) ?? { project, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
}

export function projectActivityLabel(rows: Row[], project?: Project) {
  const active = rows.some(({ item }) =>
    ["pending", "queued", "preparing", "starting", "running", "waiting"].includes(item.status),
  );
  const stopped = rows.some(({ item }) => ["interrupted", "cancelled"].includes(item.status));
  // This summarizes tool activity, not the project's outcome. A failed lookup or
  // command can be recovered within the same job; its exact status stays in Entry.
  const settled =
    rows.length > 0 && rows.every(({ item }) => ["completed", "failed"].includes(item.status));
  const verb = active ? "Working" : stopped ? "Stopped" : settled ? "Worked" : "Activity";
  return project ? `${verb} in ${project.title}` : verb;
}
