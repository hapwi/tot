import { createRoot } from "react-dom/client";
import { BackgroundRequests } from "../../web/src/components/chat/background-requests";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions.ts";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { nativeProjection, nativeThread } from "./native-projection.ts";
import type { ChatCommand, ChatProjection } from "../../src/chat/contracts.ts";
import "../../web/src/index.css";

const at = "2026-11-10T12:00:00Z";
const threadIds = ["persona-thread", "routine-thread"];
const pending = new Map(
  threadIds.map((threadId) => [threadId, new Set(["permission", "question"])]),
);
const commands: ChatCommand[] = [];
let sequence = 1;
const receivers = new Map<string, (value: unknown) => void>();
const projection = (threadId: string): ChatProjection =>
  nativeProjection({
    thread: nativeThread(threadId),
    runtimeRequests: ["permission", "question"].map((id) => ({
      id,
      nodeId: id,
      providerTurnId: "turn",
      nativeRequestRef: null,
      kind: id === "permission" ? "mcp-elicitation" : "user_input",
      status: pending.get(threadId)!.has(id) ? "pending" : "resolved",
      responseCapability: { type: "live", providerSessionId: "provider" },
      createdAt: at,
      resolvedAt: null,
    })),
    turnItems: ["permission", "question"].map((id) => ({
      id,
      threadId,
      runId: "run",
      nodeId: id,
      providerThreadId: "provider-thread",
      providerTurnId: "turn",
      nativeItemRef: null,
      parentItemId: null,
      ordinal: id === "permission" ? 1 : 2,
      status: "waiting",
      title: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      requestId: id,
      ...(id === "permission"
        ? {
            type: "approval_request" as const,
            requestKind: "mcp-elicitation" as const,
            appName: "Calendar",
            prompt: "Allow Calendar to create this event?",
            options: [
              { decision: "accept" as const, label: "Allow once" },
              { decision: "acceptAlways" as const, label: "Always allow" },
              { decision: "decline" as const, label: "Decline" },
            ],
          }
        : {
            type: "user_input_request" as const,
            questions: [
              {
                id: "ready",
                header: "Plan",
                question: "Should I include tomorrow?",
                options: [
                  { label: "Yes", value: "tomorrow", description: "Include tomorrow" },
                  { label: "No", value: "today", description: "Today only" },
                ],
                allowCustomAnswer: false,
              },
            ],
          }),
    })),
  });
const rpc = {
  request: async (tag: string, command: ChatCommand) => {
    if (tag === "orchestration.getThreadProjection") return projection(String(command.threadId));
    if (
      tag !== "orchestration.dispatchCommand" ||
      command.type !== "runtime-request.respond" ||
      !threadIds.includes(command.threadId)
    )
      throw Error("A response reached the wrong fixture thread.");
    commands.push(command);
    pending.get(command.threadId)!.delete(command.requestId);
    receivers.get(command.threadId)?.({
      kind: "snapshot",
      snapshotSequence: ++sequence,
      projection: projection(command.threadId),
    });
    receivers.get(command.threadId)?.({ kind: "synchronized" });
    return { sequence };
  },
  subscribe: (_tag: string, input: { threadId: string }, next: (value: unknown) => void) => {
    receivers.set(input.threadId, next);
    queueMicrotask(() => {
      next({
        kind: "snapshot",
        snapshotSequence: sequence,
        projection: projection(input.threadId),
      });
      next({ kind: "synchronized" });
    });
    return { done: new Promise(() => {}), cancel() {} };
  },
  reset() {},
  close() {},
};
const sources = new Map(
  threadIds.map((threadId) => [
    threadId,
    new ChatSession("fixture", threadId, rpc as never, localStorage),
  ]),
);
nativeThreadSessions.get = (environmentId, threadId) => {
  const source = sources.get(threadId);
  if (environmentId !== "fixture" || !source) throw Error("Wrong native request source.");
  source.thread.start();
  return source;
};
nativeThreadSessions.retain = () => () => {};
const main = new ChatSession("fixture", "main-thread", {} as never, localStorage);
Object.assign(window, { nativeRequestCommands: commands });
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={new TotStore()}>
    <ThreadConversationProvider session={main}>
      <main className="mx-auto max-w-3xl p-6">
        <BackgroundRequests
          onError={(message) => {
            throw Error(message);
          }}
        />
        <textarea aria-label="Main conversation draft" defaultValue="Keep this unsent draft" />
      </main>
    </ThreadConversationProvider>
  </TotStoreContext.Provider>,
);
