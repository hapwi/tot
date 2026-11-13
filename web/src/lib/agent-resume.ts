import type { Agent } from "./api.ts";

export type ResumeReceipt = { threadId: string; runId: string; status: string };

/** A successful command receipt ends the action; inventory refresh has its own loading state. */
export async function resumeProjectAgent(
  agent: Agent,
  {
    send,
    accepted,
    refresh,
  }: {
    send: (input: {
      threadId: string;
      runId: string;
      environmentId?: string;
    }) => Promise<ResumeReceipt>;
    accepted: (agent: Agent, receipt: ResumeReceipt) => void;
    refresh: () => Promise<unknown>;
  },
) {
  if (!agent.runId) throw new Error("Choose an exact paused run.");
  const receipt = await send({
    threadId: agent.threadId,
    runId: agent.runId,
    ...(agent.environmentId ? { environmentId: agent.environmentId } : {}),
  });
  if (receipt.threadId !== agent.threadId || !receipt.runId)
    throw new Error("The resume receipt belongs to another thread. Refresh before retrying.");
  accepted(agent, receipt);
  void refresh().catch(() => {});
  return receipt;
}
