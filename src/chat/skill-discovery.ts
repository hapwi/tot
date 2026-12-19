import { localSkills } from "../local-skills.ts";
import { ProviderPlugins } from "../provider-plugins.ts";
import type { ChatThread } from "./contracts.ts";
import type { T3ChatClient } from "./t3-client.ts";

export async function discoverSkills(rpc: T3ChatClient, providerId: string,
  thread: Pick<ChatThread, "projectId" | "worktreePath"> | undefined, args: Record<string, unknown>) {
  if (args.action === "check" || (args.action !== "search" && typeof args.id === "string" &&
      /^(tot|builtin|shared|hapstack):/.test(args.id))) return [];
  const [config, projects] = await Promise.all([
    rpc.config().catch(() => undefined),
    thread?.projectId ? rpc.projectSnapshot().catch(() => []) : [],
  ]);
  const provider = config?.providers.find(p => p.instanceId === providerId && p.enabled);
  const project = projects.find(p => p.id === thread?.projectId && !p.deletedAt);
  const profile = config && provider?.driver === "codex"
    ? await new ProviderPlugins({ config: async () => config, busy: () => false }).contextHome(providerId).catch(() => undefined)
    : undefined;
  return localSkills({ provider, profile, cwd: project ? thread?.worktreePath ?? project.workspaceRoot : undefined });
}
