import { ProjectId, type OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts";
import { groupWorkerFolder, repositoryGroupRoot } from "@t3tools/shared/repositoryGroup";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { ProjectService } from "./ProjectService.ts";

export const repositoryGroupPreparer = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const projects = yield* ProjectService;
  const lookup = async (id: string) => Option.getOrUndefined(
    await Effect.runPromise(projects.getById(ProjectId.make(id))),
  )?.workspaceRoot;

  return (workspaceRoot: string, owner: string, strategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy) =>
    Effect.tryPromise(async () => {
      if (Option.isNone(config)) throw new Error("The hosting environment is unavailable.");
      const root = repositoryGroupRoot(config.value.baseDir, workspaceRoot);
      if (!root) return null;
      const worktree = strategy?.type === "worktree" ? strategy : undefined;
      return groupWorkerFolder(root, owner, lookup, worktree?.baseRef, strategy?.branch, worktree?.startFromOrigin);
    });
});
