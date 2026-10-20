import type { T3 } from "./t3.ts";
import type { Store } from "./store.ts";

// Read-only projection of T3's scheduler. Tot never schedules or executes a second copy.
export async function routines(t3: T3, store: Store) {
  const projects = store.get("discovery")?.projects ?? [];
  const groups: {
    projectId: string;
    projectTitle: string;
    tasks: import("./shared/t3-contracts.ts").T3ToolOutput<"list_scheduled_tasks">["tasks"];
  }[] = [];
  const errors: { projectId: string; projectTitle: string; message: string }[] = [];
  for (let index = 0; index < projects.length; index += 4) {
    await Promise.all(
      projects.slice(index, index + 4).map(async (project) => {
        try {
          const response = await t3.call("list_scheduled_tasks", { projectId: project.id });
          groups.push({
            projectId: project.id,
            projectTitle: project.title,
            tasks: response.tasks ?? [],
          });
        } catch (error) {
          errors.push({
            projectId: project.id,
            projectTitle: project.title,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
  }
  return {
    checkedAt: new Date().toISOString(),
    projects: projects
      .map((project) => groups.find((group) => group.projectId === project.id))
      .filter(Boolean),
    errors,
    timezone: null,
  };
}
