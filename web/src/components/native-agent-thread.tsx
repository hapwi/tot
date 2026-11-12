import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "@/components/chat/timeline";
import { ThreadConversationProvider } from "@/components/chat/chat-context";
import { SurfaceHeader } from "@/components/workbench/surface-header";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/components/provider-icon";
import { activeChatRun } from "@/lib/chat/session";
import { useWorkSummary } from "@/components/work-summary";

export function NativeAgentThread({
  agent,
  environmentId,
  onBack,
  embedded,
}: {
  agent: Agent;
  environmentId: string;
  onBack?: () => void;
  embedded?: boolean;
}) {
  const active = useSurfaceActive();
  const session = useMemo(
    () => nativeThreadSessions.get(environmentId, agent.threadId),
    [environmentId, agent.threadId],
  );
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const [error, setError] = useState<string | null>(null);
  const jump = useRef<((animated?: boolean) => void) | null>(null);
  const tasks = useWorkSummary();
  const task = tasks.find((item) =>
    item.threads.some(
      (thread) =>
        thread.threadId === agent.threadId &&
        (!thread.environmentId || thread.environmentId === environmentId),
    ),
  );
  const run = activeChatRun(state.projection);
  const title = task?.current ?? task?.title ?? state.projection?.thread.title ?? agent.title;
  // A covered surface stays mounted. Retain until unmount so the bounded cache cannot close it;
  // resume() does not restart a session that eviction already stopped.
  useEffect(
    () => nativeThreadSessions.retain(environmentId, agent.threadId),
    [session, environmentId, agent.threadId],
  );
  useEffect(() => {
    if (!active) return;
    session.thread.start();
    return watchForeground(
      { window, document },
      session.thread.resume,
      session.thread.offline,
    );
  }, [session, active]);
  return (
    <ThreadConversationProvider session={session}>
      <section
        aria-label={`Conversation: ${title}`}
        data-work-area-ready={Boolean(state.projection)}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        <SurfaceHeader
          title={title}
          subtitle={
            <span role="status">
              {state.status !== "live"
                ? "Syncing messages…"
                : run?.status === "waiting"
                  ? "Waiting for input"
                  : run
                    ? "Working"
                    : "Read-only"}
            </span>
          }
          actions={
            !embedded &&
            onBack && (
              <Button variant="ghost" size="xs" onClick={onBack}>
                Back to Tot
              </Button>
            )
          }
        />
        {(error || state.error) && (
          <Alert variant="destructive" className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
            <AlertDescription>{error ?? state.error}</AlertDescription>
            <AlertAction>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setError(null);
                  session.thread.resume();
                }}
              >
                Reconnect
              </Button>
            </AlertAction>
          </Alert>
        )}
        <DirectTimeline
          surface="work-area"
          composerInset={0}
          scrollToEndRef={jump}
          onError={setError}
        />
        <footer className="shrink-0 border-t border-border/50 bg-background/80 text-xs text-muted-foreground">
          <div className="tot-thread-content-lane flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <ProviderIcon driverKind={agent.driverKind} className="size-3.5 shrink-0" />
              <span className="truncate">{agent.model || agent.providerInstanceId}</span>
            </span>
            <span className="min-w-0 truncate">{agent.projectTitle}</span>
            <p className="w-full text-ui-xs">
              Read-only worker thread. Send follow-ups to Tot to keep them with this task.
            </p>
          </div>
        </footer>
      </section>
    </ThreadConversationProvider>
  );
}
