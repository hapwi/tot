import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "@/components/chat/timeline";
import { ThreadConversationProvider } from "@/components/chat/chat-context";
import { AgentElapsed } from "@/components/agent-task";
import { LockIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/components/provider-icon";
import { activeChatRun } from "@/lib/chat/session";
import { useWorkSummary } from "@/components/work-summary";
import { usePreferences } from "@/components/preferences";
import { nativeThreadModel, nativeThreadStatus } from "@/lib/native-thread-agent";
import { useStoreSelector } from "@/state/selectors";
import { useThreadModel } from "@/hooks/use-thread-model";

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
  const projectionRun = activeChatRun(state.projection);
  // The surface's agent is a navigation snapshot; the shell list carries the host's live status.
  const shellAgent =
    useStoreSelector((shell) =>
      shell.agents?.agents.find(
        (item) =>
          item.threadId === agent.threadId &&
          (!item.environmentId || item.environmentId === environmentId),
      ),
    ) ?? agent;
  const { label: status, running } = nativeThreadStatus({
    stream: state.status,
    loaded: Boolean(state.projection),
    run: projectionRun,
    agent: shellAgent,
  });
  // Saved history can hold a run that has since ended; only a live stream supplies the run itself.
  const run = state.status === "live" ? projectionRun : null;
  const { prefs } = usePreferences();
  const totName = prefs.nickname.trim() || "Tot";
  const model = useThreadModel(
    {
      ...nativeThreadModel(state.projection, projectionRun, agent),
      reasoning: agent.reasoning,
      options: (projectionRun?.modelSelection ?? state.projection?.thread.modelSelection)?.options,
    },
    environmentId,
  );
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
    return watchForeground({ window, document }, session.thread.resume, session.thread.offline);
  }, [session, active]);
  return (
    <ThreadConversationProvider session={session}>
      <section
        aria-label={`Conversation: ${title}`}
        data-work-area-ready={Boolean(state.projection)}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {/* Everything about this worker in one compact bar: what it is, how it's going, and
            that it is read-only. Replies go through Tot, so there is no composer or footer. */}
        <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border/60 px-4 py-2">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted ring-1 ring-border/60"
          >
            <ProviderIcon driverKind={model.driverKind} className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-ui leading-5 font-medium text-foreground" title={title}>
              {title}
            </h2>
            {model.label && (
              <p className="text-ui-xs leading-4 wrap-anywhere text-muted-foreground">
                {model.label}
              </p>
            )}
            <p className="flex min-w-0 items-center gap-1.5 text-ui-xs leading-4 text-muted-foreground">
              <span role="status" className="flex shrink-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    running
                      ? "bg-(--tot-settled) motion-safe:animate-pulse"
                      : "bg-muted-foreground/50",
                  )}
                />
                <span className={running ? "text-foreground/80" : undefined}>{status}</span>
              </span>
              {running && (run || shellAgent.startedAt) && (
                <span className="shrink-0 tabular-nums">
                  <AgentElapsed
                    status={run?.status ?? shellAgent.status}
                    startedAt={
                      run
                        ? (run.startedAt ?? shellAgent.startedAt ?? run.requestedAt)
                        : shellAgent.startedAt
                    }
                  />
                </span>
              )}
              {agent.projectTitle && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden className="text-muted-foreground/50">
                    ·
                  </span>
                  <span className="truncate">{agent.projectTitle}</span>
                </span>
              )}
            </p>
          </div>
          <span
            title={`Read-only worker thread. Send follow-ups to ${totName} to keep them with this task.`}
            className="flex h-6 shrink-0 items-center gap-1 rounded-lg border border-border/70 px-2 text-ui-xs max-sm:px-1.5 text-muted-foreground [&_svg]:size-3"
          >
            <LockIcon aria-hidden />
            <span className="max-sm:sr-only">Read-only</span>
          </span>
          {!embedded && onBack && (
            <Button variant="ghost" size="xs" onClick={onBack}>
              Back to {totName}
            </Button>
          )}
        </header>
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
      </section>
    </ThreadConversationProvider>
  );
}
