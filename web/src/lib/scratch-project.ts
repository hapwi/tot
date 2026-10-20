import type { Project } from "@/lib/api";

// T3's no-project threads live in its scratch folder; they are not a repository.
export const isScratch = (project: Project) =>
  /[\\/]\.t3[\\/]scratch[\\/]?$/.test(project.workspaceRoot ?? "");
