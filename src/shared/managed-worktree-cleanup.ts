export interface ManagedWorktreeCleanup {
  projectId: string;
  path: string;
  branch: string;
  expectedHead: string;
  deliveredCommit: string;
  threadIds: string[];
  discardLocalChanges?: boolean;
  projectBotCleanup?: { parentThreadId: string; integrationThreadId?: string };
}

export interface ManagedWorktreeCleanupReport {
  entries: { path: string | null; outcome: "removed" | "kept" | "failed"; reason: string }[];
  /** Absent on reports from servers without size measurement. */
  bytesFreed?: number;
}
