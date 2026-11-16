import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationRequests } from "../../web/src/components/chat/requests-band";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PersonaSetupReply } from "../../web/src/components/chat/persona-setup";
import { WorkerUpdateCard } from "../../web/src/components/chat/worker-update";
import { OutcomeCard } from "../../web/src/components/task-outcome";
import { Markdown } from "../../web/src/components/markdown";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions.ts";
import { workerUpdate } from "../../web/src/lib/chat/worker-update.ts";
import type { PendingInput } from "../../web/src/lib/api";
import type { PersonaSetup } from "../../web/src/lib/persona-setup";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { nativeProjection, nativeThread } from "./native-projection.ts";
import { resultCardFixtures } from "./result-card-data.ts";
import type { ChatCommand, ChatProjection } from "../../src/chat/contracts.ts";
import "../../web/src/index.css";

/** Synthetic thread states for the request band, persona setup and worker results. No live data. */
const params = new URLSearchParams(location.search);
// Applied before the first paint so screenshots never catch the theme transition.
document.documentElement.classList.toggle("dark", params.get("theme") !== "light");
const failAnswers = params.has("fail");
const at = "2026-11-16T12:00:00Z";

// ---- Native threads: Tot's own setup question and a persona thread's approval + question ----
const nativeThreads = ["main-thread", "persona-thread"];
const pending = new Map([
  ["main-thread", new Set(["setup-question", "older-question"])],
  ["persona-thread", new Set(["permission", "question"])],
]);
const commands: ChatCommand[] = [];
let sequence = 1;
const receivers = new Map<string, (value: unknown) => void>();
const base = (threadId: string, id: string, ordinal: number) => ({
  id,
  threadId,
  runId: "run",
  nodeId: id,
  providerThreadId: "provider-thread",
  providerTurnId: "turn",
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "waiting" as const,
  title: null,
  startedAt: at,
  completedAt: null,
  updatedAt: at,
  requestId: id,
});
const projection = (threadId: string): ChatProjection => {
  const ids =
    threadId === "main-thread"
      ? params.has("no-main-question")
        ? []
        : params.has("older-question")
          ? ["older-question", "setup-question"]
          : ["setup-question"]
      : ["permission", "question"];
  return nativeProjection({
    thread: nativeThread(threadId),
    runtimeRequests: ids.map((id) => ({
      id,
      nodeId: id,
      providerTurnId: "turn",
      nativeRequestRef: null,
      kind: id === "permission" ? "mcp-elicitation" : "user_input",
      status: !params.has("idle") && pending.get(threadId)!.has(id) ? "pending" : "resolved",
      responseCapability: { type: "live", providerSessionId: "provider" },
      createdAt: at,
      resolvedAt: null,
    })),
    turnItems: ids.map((id, index) =>
      id === "permission"
        ? {
            ...base(threadId, id, index + 1),
            type: "approval_request" as const,
            requestKind: "mcp-elicitation" as const,
            appName: "Calendar",
            prompt: "Create “Design review” on Thursday 10:00–10:30 in the Studio calendar.",
            options: [
              { decision: "accept" as const, label: "Allow once" },
              { decision: "acceptAlways" as const, label: "Always allow" },
              { decision: "decline" as const, label: "Decline" },
            ],
          }
        : id === "question"
          ? {
              ...base(threadId, id, index + 1),
              type: "user_input_request" as const,
              questions: [
                {
                  id: "range",
                  header: "Plan",
                  question: "Should the weekly review include tomorrow’s meetings?",
                  options: [
                    { label: "Yes", value: "tomorrow", description: "Include tomorrow" },
                    { label: "No", value: "today", description: "Today only" },
                  ],
                  allowCustomAnswer: false,
                },
              ],
            }
          : {
              ...base(threadId, id, index + 1),
              type: "user_input_request" as const,
              questions: [
                {
                  id: "tone",
                  header: "Tone",
                  question:
                    id === "older-question"
                      ? "Which release should I inspect?"
                      : "How should Code Reviewer sound when it flags a problem?",
                  options: params.has("free-text")
                    ? []
                    : [
                        {
                          label: "Direct",
                          value: "direct",
                          description: "Name the defect and the fix, nothing else",
                        },
                        {
                          label: "Teaching",
                          value: "teaching",
                          description: "Explain why it matters and link to a reference",
                        },
                        { label: "Gentle", value: "gentle", description: "Suggest, never insist" },
                      ],
                },
              ],
            },
    ),
  });
};
const rpc = {
  request: async (tag: string, command: ChatCommand) => {
    if (tag === "orchestration.getThreadProjection") return projection(String(command.threadId));
    if (tag !== "orchestration.dispatchCommand" || command.type !== "runtime-request.respond")
      throw Error("Unexpected fixture command.");
    if (failAnswers) throw Error("The host did not confirm this answer. Your draft is kept.");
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
const sessions = new Map(
  nativeThreads.map((threadId) => [
    threadId,
    new ChatSession("fixture", threadId, rpc as never, localStorage),
  ]),
);
nativeThreadSessions.get = (environmentId, threadId) => {
  const source = sessions.get(threadId);
  if (environmentId !== "fixture" || !source) throw Error("Wrong native request source.");
  source.thread.start();
  return source;
};
nativeThreadSessions.retain = () => () => {};
const main = sessions.get("main-thread")!;
main.thread.start();
Object.assign(window, { nativeRequestCommands: commands });

// ---- Worker question through the pending-input API ----
const workerQuestion: PendingInput = {
  key: "worker-question",
  requestId: "worker-request",
  schemaHash: "fixture-schema",
  environmentId: "fixture",
  threadId: "worker",
  firstSeenAt: at,
  projectTitle: "Website",
  title: "Ship the pricing page",
  status: "pending",
  questions: [
    {
      id: "plan",
      header: "Plan",
      question: "Which plan should the pricing page highlight?",
      options: [
        { label: "Team", value: "team", description: "Most customers start here" },
        { label: "Business", value: "business", description: "Highest revenue per seat" },
      ],
    },
  ],
};

// ---- Timeline content ----
const fact = (n: string) => `tot-fact:${n.repeat(40)}`;
const card = (value: object) => "```tot-result\n" + JSON.stringify(value) + "\n```";
const shipped = workerUpdate(
  fact("a"),
  `**Worker update** · Run completed · Website: Ship the pricing page\n\nDeployed the new pricing page to a preview. The comparison table now matches the plan names in billing, and the mobile layout no longer scrolls sideways.\n\n${card(
    { ...resultCardFixtures.work, provider: { name: "Vercel" }, title: "pricing-page preview" },
  )}`,
)!;
const failed = workerUpdate(
  fact("b"),
  "**Worker update** · Run failed · Website: Run the end-to-end suite\n\nThe checkout test timed out waiting for the payment iframe. Nothing was changed.",
)!;
const setup: PersonaSetup = {
  flowId: "flow",
  anchorId: "setup",
  contentId: "setup",
  requestId: "setup-question",
  phase: params.get("setup") === "review" ? "review" : "input",
  name: "Code Reviewer",
  id: "code-reviewer",
};

function Composer() {
  return (
    <div className="tot-composer-shell mx-auto w-full max-w-[46rem]">
      <div className="tot-composer-tray flex min-h-0 flex-col rounded-2xl border bg-card">
        <ConversationRequests
          directChat
          name="Tot"
          environmentId="fixture"
          pendingInputs={params.has("no-worker") || params.has("idle") ? [] : [workerQuestion]}
          onChanged={async () => {}}
        />
        <textarea
          aria-label="Main conversation draft"
          data-slot="input-group-control"
          defaultValue="Keep this unsent draft"
          className="min-h-12 resize-none bg-transparent p-3 text-sm outline-none"
        />
      </div>
    </div>
  );
}

function App() {
  const [store] = useState(() => new TotStore());
  return (
    <PreferencesProvider saved={{ theme: params.get("theme") === "light" ? "light" : "dark" }}>
      <TotStoreContext.Provider value={store}>
        <ThreadConversationProvider session={main}>
          <div className="flex h-dvh flex-col bg-background text-foreground">
            <main className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto flex max-w-[46rem] flex-col gap-2 px-4 py-6">
                <PersonaSetupReply setup={setup}>
                  <Markdown
                    text={
                      setup.phase === "review"
                        ? "Here is the draft. **Code Reviewer** reviews diffs for defects, security risks and maintainability, and replies with the smallest fix it can justify. Save it?"
                        : "I’ll set up **Code Reviewer** for reviewing pull requests. One thing before I write it: how direct should it be when it finds a problem?"
                    }
                  />
                </PersonaSetupReply>
                <WorkerUpdateCard update={shipped} onReply={() => {}} />
                <WorkerUpdateCard update={failed} onReply={() => {}} />
                <OutcomeCard
                  outcome={{
                    taskId: "report",
                    title: "Weekly analytics digest",
                    project: "",
                    state: "done",
                    status: "Done",
                    shipment: null,
                    changed: null,
                    waiting: [],
                    remaining: [],
                    links: [],
                    needsYou: false,
                    output: null,
                  }}
                  onReply={() => {}}
                >
                  <Markdown
                    resultCards
                    text={`Signups rose 12% week over week, driven by the pricing page.\n\n${card(resultCardFixtures.facts)}`}
                  />
                </OutcomeCard>
              </div>
            </main>
            {!params.has("results") && (
              <div className="shrink-0 px-3 pb-3">
                <Composer />
              </div>
            )}
          </div>
        </ThreadConversationProvider>
      </TotStoreContext.Provider>
    </PreferencesProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
