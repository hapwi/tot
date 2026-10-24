import type { Project, Agent, WorkSummaryItem } from "../api.ts";
import type { Projection } from "./projection.ts";
type Row = Projection["visibleTurnItems"][number];
type Context = {
  projects: readonly Project[];
  agents: readonly Agent[];
  tasks: readonly WorkSummaryItem[];
  works: readonly { id: string; project_id: string }[];
};

/** Exact input IDs and saved ownership only; never infer a project from prose or a path. */
export function projectActivityGroups(rows: Row[], context: Context) {
  const groups = new Map<string, { project?: Project; rows: Row[] }>();
  for (const row of rows) {
    const item = row.item;
    const input = "input" in item && item.input && typeof item.input === "object" ? item.input as Record<string, unknown> : {};
    let projectId: string | undefined;
    if (typeof input.projectId === "string") projectId = input.projectId;
    else {
      const ids = new Set<string>();
      for (const work of context.works)
        if (work.id === input.workId) ids.add(work.project_id);
      for (const agent of context.agents)
        if (agent.threadId === input.threadId && agent.projectId &&
          (!input.environmentId || agent.environmentId === input.environmentId)) ids.add(agent.projectId);
      for (const task of context.tasks)
        if (task.projectId && (
          task.id === input.taskId || task.workIds.includes(String(input.workId)) ||
          task.threads.some(thread => thread.threadId === input.threadId) ||
          (item.runId && task.chatRuns?.includes(item.runId))
        )) ids.add(task.projectId);
      if (ids.size === 1) projectId = [...ids][0];
    }
    const project = context.projects.find(project => project.id === projectId);
    const key = project?.id ?? "unscoped";
    const group = groups.get(key) ?? { project, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
}

export function projectActivityLabel(rows: Row[], project?: Project) {
  const failed = rows.some(({ item }) => item.type === "error" || item.status === "failed" ||
    (item.type === "command_execution" && (item.outputIndicatesFailure || (item.exitCode ?? 0) !== 0)));
  const active = rows.some(({ item }) => ["pending", "queued", "preparing", "starting", "running", "waiting"].includes(item.status));
  const stopped = rows.some(({ item }) => ["interrupted", "cancelled"].includes(item.status));
  const done = rows.every(({ item }) => item.status === "completed");
  const verb = failed ? "Problem" : active ? "Working" : stopped ? "Stopped" : done ? "Worked" : "Activity";
  return project ? `${verb} in ${project.title}` : failed ? "Hit a problem" : verb;
}
