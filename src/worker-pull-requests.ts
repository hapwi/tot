import type { ChatProjection } from "./chat/contracts.ts";

type Links = Pick<ChatProjection["thread"], "pullRequests">;

// A cached merge is never authority to delete a checkout. The host still checks the
// live delivery branch, forge dependencies and exact worktree ownership before removal.
export function workerReviewPending(thread: Links) {
  return thread.pullRequests?.some((pr) =>
    pr.source !== "stack-dismissed" &&
    (!(pr.snapshot?.state === "closed" || pr.snapshot?.state === "merged") ||
      pr.stack?.layers.some((layer) => layer.state !== "closed" && layer.state !== "merged")),
  ) ?? false;
}
