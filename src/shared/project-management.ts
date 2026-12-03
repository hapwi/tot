/** What Settings shows before a project is deleted. */
export interface ProjectInspection {
  projectId: string;
  title: string;
  workspaceRoot: string;
  threads: number;
  archivedThreads: number;
  /** Threads or Tot workers still running. Deletion waits until they stop. */
  activeWork: number;
}

export interface ProjectStorageCleanupResult {
  projectId: string;
  removed: number;
  kept: number;
  failed: number;
  bytesFreed: number;
  entries: { eligible?: boolean; threadTitle?: string | null; bytes?: number | null; path: string | null; outcome: "removed" | "kept" | "failed"; reason: string }[];
}
