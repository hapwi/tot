import { useEffect, useMemo, useState } from "react";
import { usePersonas } from "@/lib/act-as";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { useAgentList } from "@/state/selectors";
import {
  ThreadConversationProvider,
  useDirectChat,
  useDirectChatSelector,
  useSessionSelector,
} from "./chat-context";
import { ChatApprovals } from "./requests";
import { QuestionCard } from "@/components/pending-input";
import type { PendingInput } from "@/lib/api";
import { arrayElementsEqual, shallowEqual } from "@/state/share";

const NO_QUESTIONS = { status: "connecting" as const, items: [] as const };

/** Responses use the source thread's native transport, never Tot's main conversation. */
export function BackgroundRequests() {
  const main = useDirectChat();
  const personas = usePersonas();
  const agents = useAgentList();
  if (!main) return null;
  const sources = backgroundRequestSources(
    main.environmentId,
    main.thread.threadId,
    personas,
    agents,
  );
  // Each request names its source in its own heading, so sources need no wrapper of their own.
  return [...sources].map(([threadId, title]) => (
    <SourceRequests
      key={JSON.stringify([main.environmentId, threadId])}
      environmentId={main.environmentId}
      threadId={threadId}
      title={title}
    />
  ));
}

function SourceRequests({
  environmentId,
  threadId,
  title,
}: {
  environmentId: string;
  threadId: string;
  title: string;
}) {
  const session = useMemo(
    () => nativeThreadSessions.get(environmentId, threadId),
    [environmentId, threadId],
  );
  useEffect(
    () => nativeThreadSessions.retain(environmentId, threadId),
    [session, environmentId, threadId],
  );
  const hasPending = useSessionSelector(session, (state) =>
    Boolean(state?.projection?.runtimeRequests.some((request) => request.status === "pending")),
  );
  if (!hasPending) return null;
  return (
    <ThreadConversationProvider session={session}>
      <section aria-label={`${title} needs your response`} className="contents">
        <ChatApprovals owner={title} />
        <NativeQuestions title={title} />
      </section>
    </ThreadConversationProvider>
  );
}

export function NativeQuestions({ title }: { title: string }) {
  const session = useDirectChat()!;
  const { status, items } = useDirectChatSelector(
    (state) => {
      const pending = state.projection?.runtimeRequests.filter(
        (request) => request.status === "pending" && request.kind === "user_input",
      );
      if (!pending?.length) return NO_QUESTIONS;
      const turnItems = state.projection!.turnItems;
      return {
        status: state.status,
        items: pending.map((request) => ({
          request,
          item: turnItems.find(
            (item) => item.type === "user_input_request" && item.requestId === request.id,
          ),
        })),
      };
    },
    (a, b) =>
      a === b ||
      (a.status === b.status &&
        a.items.length === b.items.length &&
        arrayElementsEqual(
          a.items.map((entry) => entry.request),
          b.items.map((entry) => entry.request),
        ) &&
        a.items.every(
          (entry, i) =>
            entry.item === b.items[i]?.item ||
            (entry.item !== undefined &&
              b.items[i]?.item !== undefined &&
              shallowEqual(entry.item, b.items[i]!.item)),
        )),
  );
  const [answered, setAnswered] = useState<Set<string>>(() => new Set());
  return items.map(({ request, item }) => {
      if (item?.type !== "user_input_request" || !item.questions.length) return null;
      const schema = JSON.stringify(item.questions);
      const identity = JSON.stringify([
        session.environmentId,
        session.thread.threadId,
        request.id,
        schema,
      ]);
      if (answered.has(identity)) return null;
      const input: PendingInput = {
        key: JSON.stringify([session.environmentId, session.thread.threadId, request.id]),
        environmentId: session.environmentId,
        threadId: session.thread.threadId,
        requestId: request.id,
        title,
        questions: item.questions,
        schemaHash: schema,
        status:
          status === "live" && request.responseCapability.type !== "not_resumable"
            ? "pending"
            : "unverified",
        firstSeenAt: request.createdAt,
      };
      return (
        <QuestionCard
          key={`${request.id}:${schema}`}
          request={input}
          nav={null}
          onChanged={async () => {
            await session.thread.resume();
          }}
          onAnswered={() => setAnswered((current) => new Set([...current, identity]))}
          sendAnswer={async (answers) => {
            const current = session.getState();
            const currentRequest = current.projection?.runtimeRequests.find(
              (value) => value.id === request.id,
            );
            const currentItem = current.projection?.turnItems.find(
              (value) => value.type === "user_input_request" && value.requestId === request.id,
            );
            if (
              current.status !== "live" ||
              currentRequest?.status !== "pending" ||
              currentItem?.type !== "user_input_request" ||
              JSON.stringify(currentItem.questions) !== schema
            )
              throw new Error(
                "This question changed. Your draft is retained; review the current request.",
              );
            await session.thread.dispatch({
              type: "runtime-request.respond",
              commandId: crypto.randomUUID(),
              threadId: session.thread.threadId,
              requestId: request.id,
              answers,
            });
            return { status: "answered" };
          }}
        />
      );
    });
}

function backgroundRequestSources(
  environmentId: string,
  mainThreadId: string,
  personas: ReturnType<typeof usePersonas>,
  agents: ReturnType<typeof useAgentList>,
) {
  const sources = new Map<string, string>();
  for (const persona of personas) {
    const threads = persona.threads?.length ? persona.threads : persona.threadId ? [persona] : [];
    for (const thread of threads)
      if (thread.attention && thread.threadId && thread.threadId !== mainThreadId)
        sources.set(thread.threadId, persona.name);
  }
  for (const agent of agents)
    if (
      agent.ownedByTot &&
      agent.attention === "approval" &&
      agent.environmentId === environmentId &&
      agent.threadId !== mainThreadId
    )
      sources.set(agent.threadId, sources.get(agent.threadId) ?? agent.title);
  return sources;
}
