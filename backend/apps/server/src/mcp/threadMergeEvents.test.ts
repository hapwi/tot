import { describe, expect, it } from "vite-plus/test";
import { NodeId, RunId, ThreadId, TurnItemId, type OrchestrationV2AppThread,
  type OrchestrationV2Subagent, type ThreadPullRequestLink } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mergedPullRequests, type MergeNotice } from "./threadMergeEvents.ts";

const parent = ThreadId.make("project-bot");
const child = ThreadId.make("integration-worker");
const taskId = NodeId.make("integration-task");
const when = (minute: number) => `2026-12-04T17:${String(minute).padStart(2, "0")}:00.000Z`;
const at = (minute: number) => DateTime.makeUnsafe(when(minute));

function pull(number: number, options: { mergedAt?: string; state?: "open" | "closed" | "merged" } = {}): ThreadPullRequestLink {
  return {
    host: "github.com", repository: "example/tot", number,
    url: `https://github.com/example/tot/pull/${number}`,
    source: "agent", linkedAt: when(1), stack: null,
    snapshot: {
      state: options.state ?? "merged", title: `Fix ${number}`, headBranch: "fix",
      baseBranch: "main", isDraft: false, updatedAt: when(9), syncedAt: when(9),
      mergedAt: options.mergedAt ?? when(5),
    },
  };
}

const thread = { id: parent, pullRequests: [pull(1535)] };
const task = {
  id: taskId, origin: "app_owned", childThreadId: child, threadId: parent,
  status: "completed", startedAt: at(2), completedAt: at(7),
} as OrchestrationV2Subagent;
const notice: MergeNotice = {
  id: TurnItemId.make("handoff"), type: "notification", threadId: parent,
  runId: RunId.make("reply-run"), updatedAt: at(8), startedAt: at(8),
  source: { kind: "delegated_task", taskIds: [taskId] }, outcome: "completed",
  title: "Integration", summary: "Integration task finished", nodeId: null, providerThreadId: null, providerTurnId: null,
  nativeItemRef: null, parentItemId: null, ordinal: 1, status: "completed", completedAt: at(8),
};
const worker = (pullRequests: readonly ThreadPullRequestLink[]) => new Map([[child, {
  id: child, lineage: { parentThreadId: parent, relationshipToParent: "subagent" }, pullRequests,
} as OrchestrationV2AppThread]]);

describe("merged PR conversation events", () => {
  it("uses only explicit task links merged during that completed task", () => {
    expect(mergedPullRequests(notice, thread, [task], worker([
      pull(1535), pull(1535), pull(1529, { mergedAt: when(1) }),
      pull(1536, { state: "closed" }), pull(1537, { state: "open" }),
      pull(1538, { mergedAt: when(9) }), { ...pull(1539), linkedAt: when(9) },
      { ...pull(1540), source: "stack" }, { ...pull(1541), url: "https://github.com/example/other/pull/1541" },
    ]))).toEqual([{
      repository: "example/tot", number: 1535, title: "Fix 1535",
      url: "https://github.com/example/tot/pull/1535",
    }]);
    expect(mergedPullRequests(notice, thread, [{ ...task, id: NodeId.make("other") }], worker([pull(1535)]))).toEqual([]);
    expect(mergedPullRequests(notice, thread, [], worker([pull(1535)]))).toEqual([]);
  });

  it("distinguishes a completed PR watch from an ordinary or closed update", () => {
    const watch: MergeNotice = { ...notice, id: TurnItemId.make("turn-item:message:message%3Apr-watch%3A123"),
      source: { kind: "monitor" }, detail: "https://github.com/example/tot/pull/1535" };
    expect(mergedPullRequests(watch, thread, [], new Map()).map((pr) => pr.number)).toEqual([1535]);
    expect(mergedPullRequests({ ...watch, outcome: "updated" }, thread, [], new Map())).toEqual([]);
    expect(mergedPullRequests({ ...watch, id: notice.id }, thread, [], new Map())).toEqual([]);
    expect(mergedPullRequests({ ...watch, detail: "https://github.com/another/tot/pull/1535" }, thread, [], new Map())).toEqual([]);
  });
});
