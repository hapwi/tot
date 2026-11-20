import { stat } from "node:fs/promises";
import type { TotProjects } from "../projects.ts";
import type { Store } from "../store.ts";

const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];

export const projectUnregisterTool = {
  name: "tot_project_unregister",
  description:
    "Remove one Tot-owned project registration from this host and delete its Tot threads, the same operation as Settings > Projects > Delete. Use only when the current user explicitly asks to remove or unregister that exact project. Never deletes, moves or reads its folder or files: removing files is a separate explicit request handled by other tools. Works when the folder is already gone. Refuses a project on another computer, a mismatched name, and running work. Report the returned result exactly; do not claim files were removed.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      projectId: { type: "string", description: "Exact Tot project ID from worker_t3_project_list." },
      environmentId: {
        type: "string",
        description: "The project's environmentId from worker_t3_project_list. Must be this Tot host.",
      },
      confirmTitle: {
        type: "string",
        description: "The project's exact registered title from worker_t3_project_list.",
      },
      evidence: {
        type: "string",
        description: "Contiguous verbatim quote of the current user's instruction to remove this project.",
      },
    },
    required: ["projectId", "environmentId", "confirmTitle", "evidence"],
  },
} as const;

export interface ProjectUnregisterContext {
  projects: Pick<TotProjects, "inspect" | "delete" | "rpc">;
  store: Pick<Store, "all" | "get">;
  /** The current user's message for this turn. */
  request: string;
  /** Background, notification and other control turns carry no user authority. */
  control: boolean;
  /** Verifies the source turn is still current. Runs immediately before the mutation. */
  authorize: () => Promise<void>;
}

export type ProjectUnregisterResult = {
  status: "unregistered" | "already-unregistered";
  projectId: string;
  title: string;
  workspaceRoot: string | null;
  deletedThreads: number;
  /** Whether the project's folder exists on this host now. Its contents were not touched. */
  folder: "present" | "missing" | "unknown";
  filesChanged: false;
  summary: string;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Removes one Tot-owned registration through Settings' delete, under current user authority. */
export async function unregisterProject(
  args: Record<string, unknown>,
  context: ProjectUnregisterContext,
): Promise<ProjectUnregisterResult> {
  const projectId = text(args.projectId).trim();
  const environmentId = text(args.environmentId).trim();
  const confirmTitle = text(args.confirmTitle);
  const evidence = text(args.evidence).trim();
  if (context.control)
    throw new Error("A background turn cannot remove a project. Nothing was removed.");
  if (!evidence || !context.request.includes(evidence))
    throw new Error(
      "Project removal did not run. If the current user asked to remove this project, retry with a contiguous verbatim quote of that instruction in evidence. Nothing was removed.",
    );
  if (!projectId) throw new Error("Choose the exact project from worker_t3_project_list.");
  if (!confirmTitle) throw new Error("Pass the project's exact registered title as confirmTitle.");
  const local = context.projects.rpc.runtime().environmentId;
  if (environmentId !== local)
    throw new Error(
      "This project is registered on another computer, not this Tot host. Tot can only remove its own project registrations. Nothing was removed.",
    );
  for (const work of context.store.all("work"))
    for (const worker of context.store.get(`workers:${work.id}`, []))
      if (worker.projectId === projectId && ACTIVE.includes(worker.status))
        throw new Error(
          "Work is still running in this project. Stop it before removing the project. Nothing was removed.",
        );
  let inspection: Awaited<ReturnType<TotProjects["inspect"]>> | null = null;
  try {
    inspection = await context.projects.inspect(projectId);
  } catch (error) {
    // A retry after a committed removal converges inside delete; anything else fails there too.
    if (!(error instanceof Error) || !/no longer registered/.test(error.message)) throw error;
  }
  if (inspection && inspection.title !== confirmTitle)
    throw new Error(
      `The project with this ID is named “${inspection.title}”, not “${confirmTitle}”. Confirm the exact project with the user. Nothing was removed.`,
    );
  if (inspection?.activeWork)
    throw new Error(
      "Work is still running in this project. Stop it before removing the project. Nothing was removed.",
    );
  await context.authorize();
  const result = await context.projects.delete({ projectId, confirmTitle });
  const workspaceRoot = inspection?.workspaceRoot ?? null;
  let folder: ProjectUnregisterResult["folder"] = "unknown";
  if (workspaceRoot)
    folder = await stat(workspaceRoot).then(
      () => "present" as const,
      (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? "missing" : "unknown"),
    );
  const status = inspection ? "unregistered" : "already-unregistered";
  const threads = `${result.deletedThreads} Tot thread${result.deletedThreads === 1 ? "" : "s"}`;
  const files =
    folder === "present"
      ? `Its folder ${workspaceRoot} is still on disk and was not changed.`
      : folder === "missing"
        ? `Its folder ${workspaceRoot} was already gone; no files were changed.`
        : "No files were changed.";
  return {
    status,
    projectId,
    title: inspection?.title ?? confirmTitle,
    workspaceRoot,
    deletedThreads: result.deletedThreads,
    folder,
    filesChanged: false,
    summary:
      status === "unregistered"
        ? `Removed “${inspection!.title}” from Tot's projects with ${threads}. ${files}`
        : `“${confirmTitle}” was already removed from Tot's projects. ${files}`,
  };
}
