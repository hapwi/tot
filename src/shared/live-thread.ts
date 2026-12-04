/** Terminal run states in Tot's Orchestrator V2 contract. */
export const terminalRunStatuses: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** The native engine parked this run until a delegated worker returns a result. */
export function waitingForDelegation(run?: {
  status: string;
  delegatedCompletion?: { disposition: string } | null;
} | null) {
  return run?.status === "waiting" && run.delegatedCompletion?.disposition === "open";
}

/** A run of Tot's own thread that has not finished. */
export type LiveRun = {
  id: string;
  userMessageId: string | null;
  workId: string | null;
  status: string;
  startedAt?: string | null;
  activityWorkId?: string;
  restored?: boolean;
};
export type LiveReply = {
  id: string;
  runId: string;
  workId: string | null;
  text: string;
  streaming: boolean;
  createdAt: string;
};
export type LiveActivity = {
  type?: string;
  status?: string | null;
  generatingImage?: true;
  title: string;
  text?: string;
  createdAt?: string;
} & { itemId: string; runId: string; workId: string | null };

/** Thread events the service passes through from Tot's backend as they happen. */
export type ThreadFrame =
  | {
      type: "snapshot";
      threadId: string | null;
      runs: LiveRun[];
      replies: LiveReply[];
      activity: LiveActivity[];
    }
  | { type: "run"; run: LiveRun }
  | { type: "user"; id: string; runId: string }
  | { type: "reply"; reply: LiveReply }
  | { type: "append"; id: string; base: number; text: string }
  | { type: "activity"; activity: LiveActivity };
