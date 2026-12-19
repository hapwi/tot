import type { Store } from "../store.ts";
import { realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { resetGit } from "./git-reset.ts";
import type { ResetScope } from "./project-reset-intent.ts";

export const projectResetTool = {
  name: "tot_project_reset",
  description:
    "Remove all secondary Git worktrees, delete local branches except main, or discard all remaining local work and sync the primary checkout to remote main. Never deletes remote branches. Use only for an explicit destructive whole-project cleanup. For approved reviewed targets use tot_worktree_cleanup auto or targeted Git in tot_terminal. The host selects the scope from the user's message, stops affected workers and discards dirty work. Ordinary merged-work cleanup uses the existing cleanup tools.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

async function executeReset(
  chat: T3ChatCoordinator,
  actor: {
    projectId: string;
    environmentId: string;
    root: string;
    threadId: string;
  },
  authority: { scope: ResetScope; key: string },
  guard: () => void,
  refresh: () => Promise<void>,
) {
  const key = "project-reset:" + authority.key;
  guard();
  const root = realpathSync(actor.root),
    info = statSync(root, { bigint: true });
  const target = JSON.stringify([
    actor.environmentId,
    actor.projectId,
    root,
    String(info.dev),
    String(info.ino),
  ]);
  const bound = chat.store.get<string>(key + ":target");
  if (bound && bound !== target)
    throw new Error("That cleanup was requested for a different checkout.");
  if (!bound) chat.store.set(key + ":target", target);
  const saved = chat.store.get(key + ":done");
  if (saved) return saved;
  const stop = async (paths: string[], owners: string[] = []) => {
    await refresh();
    if (!paths.length && !owners.length) return;
    const snapshot = await chat.rpc.shellSnapshot();
    const resetsPrimary = authority.scope === "sync-main" && paths.includes(root);
    const threads = snapshot.threads.filter(
      (t) =>
        t.projectId === actor.projectId &&
        t.id !== actor.threadId &&
        (owners.includes(t.id) || (t.worktreePath ? paths.includes(t.worktreePath) : resetsPrimary)),
    );
    for (const thread of threads) {
      const threadId = thread.id;
      const read = () => chat.rpc.request("orchestration.getThreadProjection", { threadId });
      const before = await read();
      const active = (status: string) =>
        ["preparing", "starting", "running", "waiting", "queued"].includes(status);
      // Cancel queued runs before interrupting their writer so V2 cannot start the next one.
      const runs = before.runs
        .filter((r) => active(r.status))
        .sort((a, b) => Number(b.status === "queued") - Number(a.status === "queued"));
      for (const run of runs) {
        guard();
        const commandId =
          "tot-reset:" +
          createHash("sha256")
            .update(key + threadId + run.id)
            .digest("hex");
        if (run.status === "queued")
          await chat.command({ type: "queued-run.cancel", commandId, threadId, runId: run.id });
        else {
          chat.store.set("stopped-run:" + run.id, {
            threadId,
            stopMode: "stop",
            requestedAt: new Date().toISOString(),
          });
          await chat.command({
            type: "run.interrupt",
            commandId,
            threadId,
            runId: run.id,
            holdQueue: true,
            reason: "User requested a project cleanup.",
          });
        }
      }
      if (!runs.length) continue;
      for (let i = 0; (await read()).runs.some((r) => active(r.status)); i++) {
        if (i >= 50)
          throw new Error("A project worker is still stopping. Retry cleanup after it stops.");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await refresh();
  };
  const projects = await chat.rpc.projectSnapshot();
  if (!projects.some((p) => p.id === actor.projectId && p.workspaceRoot === actor.root))
    throw new Error("The registered checkout moved.");
  const otherProjects = projects
    .filter((p) => p.id !== actor.projectId)
    .map((p) => p.workspaceRoot);
  const result = await resetGit(chat.store, key, actor.root, authority.scope, otherProjects, guard, stop);
  if (!result.retained.length) chat.store.set(key + ":done", result);
  return result;
}

const executing = new WeakMap<Store, Map<string, ReturnType<typeof executeReset>>>();
export function runProjectReset(...args: Parameters<typeof executeReset>) {
  const [chat, actor, authority, guard] = args;
  guard();
  const runs = executing.get(chat.store) ?? new Map<string, ReturnType<typeof executeReset>>();
  executing.set(chat.store, runs);
  const key = JSON.stringify([actor.projectId, actor.environmentId, authority.key]);
  const pending = runs.get(key);
  if (pending) return pending;
  const result = executeReset(...args).finally(() => runs.delete(key));
  runs.set(key, result);
  return result;
}
