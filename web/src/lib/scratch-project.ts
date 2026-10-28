import type { Project } from "@/lib/api";
import { isScratchWorkspace } from "../../../src/shared/scratch-workspace.ts";

export const isScratch = (project: Project) => isScratchWorkspace(project.workspaceRoot);
