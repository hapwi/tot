import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { post, type Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "@/components/chat/timeline";
import { ThreadConversationProvider } from "@/components/chat/chat-context";
import { AgentElapsed } from "@/components/agent-task";
import { LockIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/components/provider-icon";
import { activeChatRun } from "@/lib/chat/session";
import { usePreferences } from "@/components/preferences";
import { nativeThreadModel, nativeThreadStatus } from "@/lib/native-thread-agent";
import { useStoreSelector } from "@/state/selectors";
import { useThreadModel } from "@/hooks/use-thread-model";
import { WorkerActivity } from "@/components/chat/worker-activity";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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
  const [controlError, setControlError] = useState<string | null>(null);
  const [pauseRunId, setPauseRunId] = useState<string | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const jump = useRef<((animated?: boolean) => void) | null>(null);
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
  const { label, running } = nativeThreadStatus({
    stream: state.status,
    loaded: Boolean(state.projection),
    run: projectionRun,
    agent: shellAgent,
  });
  const nativeThread = state.projection?.thread;
  const nextModel = nativeThread?.modelSelection.model;
  const latestRun = state.projection?.runs.findLast((item) => item.status !== "queued");
  const currentProjectWorker = useStoreSelector((shell) => {
    const catalog = shell.meta?.coordinator?.composerCatalog;
    if (catalog?.environmentId !== environmentId) return null;
    return (
      catalog.providers.find(
        (provider) => provider.providerInstanceId === nativeThread?.modelSelection.instanceId,
      ) ?? null
    );
  });
  const canControl = Boolean(
    currentProjectWorker &&
    state.status === "live" &&
    nativeThread &&
    !nativeThread.archivedAt &&
    !nativeThread.deletedAt &&
    !nativeThread.settledAt &&
    nativeThread.settledOverride !== "settled" &&
    !nativeThread.id.startsWith("tot-project-bot:") &&
    (shellAgent.ownedByTot || nativeThread.lineage.parentThreadId?.startsWith("tot-project-bot:")),
  );
  const interruptedRunId =
    canControl && latestRun && ["interrupted", "cancelled"].includes(latestRun.status)
      ? latestRun.id
      : null;
  const paused =
    interruptedRunId !== null &&
    (pauseRunId === interruptedRunId ||
      (shellAgent.stopMode === "pause" && shellAgent.runId === interruptedRunId));
  const pausing = Boolean(projectionRun && pauseRunId === projectionRun.id);
  const status = paused
    ? "Paused"
    : pausing
      ? "Pausing…"
      : !running && (nativeThread?.settledAt || nativeThread?.settledOverride === "settled")
        ? "Settled"
        : label;
  // Saved history can hold a run that has since ended; only a live stream supplies the run itself.
  const run = state.status === "live" ? projectionRun : null;
  const { prefs } = usePreferences();
  const totName = prefs.nickname.trim() || "Tot";
  const modelIdentity = nativeThreadModel(state.projection, projectionRun, agent);
  const model = useThreadModel(
    {
      ...modelIdentity,
      reasoning: agent.reasoning,
      options: (projectionRun?.modelSelection ?? state.projection?.thread.modelSelection)?.options,
    },
    environmentId,
  );
  const showControls = canControl && Boolean(paused || run);
  const showModelPicker =
    showControls && currentProjectWorker && currentProjectWorker.models.length > 1;
  const modelShownInPicker =
    showModelPicker &&
    modelIdentity.model === nextModel &&
    modelIdentity.providerInstanceId === currentProjectWorker.providerInstanceId;
  const modelDetail = modelShownInPicker
    ? null
    : [model.modelName, model.reasoningLabel && `(${model.reasoningLabel})`]
        .filter(Boolean)
        .join(" ");
  const title = state.projection?.thread.title ?? agent.title;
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
  useEffect(() => {
    if (!active || !interruptedRunId) return;
    let current = true;
    void post<{ runId: string; status: string }>("/api/agent/native-control", {
      action: "read",
      environmentId,
      threadId: agent.threadId,
    }).then(
      (worker) => {
        if (current && worker.status === "paused" && worker.runId === interruptedRunId)
          setPauseRunId(worker.runId);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [active, agent.threadId, environmentId, interruptedRunId]);
  const hasPendingDecision = state.projection?.runtimeRequests.some(
    (request) => request.status === "pending",
  );
  async function control(action: "pause" | "resume" | "set-model", newModel?: string) {
    if (!canControl || !latestRun || controlPending) return;
    setControlPending(true);
    setControlError(null);
    try {
      const result = await post<{ status: string }>("/api/agent/native-control", {
        action,
        environmentId,
        threadId: agent.threadId,
        runId: latestRun.id,
        ...(newModel && currentProjectWorker
          ? {
              modelSelection: {
                instanceId: currentProjectWorker.providerInstanceId,
                model: newModel,
              },
            }
          : {}),
      });
      if (action === "pause" && ["paused", "pausing"].includes(result.status))
        setPauseRunId(latestRun.id);
      if (action === "resume") setPauseRunId(null);
    } catch (failure) {
      setControlError(failure instanceof Error ? failure.message : "Could not update the worker.");
    } finally {
      setControlPending(false);
    }
  }
  return (
    <ThreadConversationProvider session={session}>
      <section
        aria-label={`Conversation: ${title}`}
        data-work-area-ready={Boolean(state.projection)}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        <header
          data-slot="agent-thread-header"
          className="grid min-h-12 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-border/60 px-3 py-1 sm:px-4"
        >
          <span
            aria-hidden
            title={
              [model.providerName, model.modelName, model.reasoningLabel]
                .filter(Boolean)
                .join(", ") || undefined
            }
            className="row-span-2 flex size-6 items-center justify-center text-muted-foreground"
          >
            <ProviderIcon driverKind={model.driverKind} className="size-4" />
          </span>
          <h2
            className="col-start-2 row-start-1 truncate text-ui leading-5 font-medium"
            title={title}
          >
            {title}
          </h2>
          <div className="col-span-2 col-start-2 row-start-2 flex min-w-0 items-center gap-2.5 text-ui-xs leading-4 text-muted-foreground">
            <span className="flex shrink-0 items-baseline gap-1.5">
              <span role="status" className={running ? "text-foreground/80" : undefined}>
                {status}
              </span>
              {running && (run || shellAgent.startedAt) && (
                <AgentElapsed
                  status={run?.status ?? shellAgent.status}
                  startedAt={
                    run
                      ? (run.startedAt ?? shellAgent.startedAt ?? run.requestedAt)
                      : shellAgent.startedAt
                  }
                />
              )}
            </span>
            <WorkerActivity />
            {agent.projectTitle && (
              <span className="truncate" title={agent.projectTitle}>
                {agent.projectTitle}
              </span>
            )}
            {modelDetail && (
              <span className="truncate" title={modelDetail}>
                {modelDetail}
              </span>
            )}
          </div>
          <div className="col-start-3 row-start-1 flex items-center gap-1">
            {showControls ? (
              <>
                {showModelPicker && (
                  <Select
                    value={typeof nextModel === "string" ? nextModel : undefined}
                    onValueChange={(value) => void control("set-model", value)}
                    disabled={controlPending || hasPendingDecision}
                  >
                    <SelectTrigger
                      aria-label="Worker model for the next turn"
                      title="Model for the next turn"
                      size="sm"
                      className="max-w-36 text-xs data-[size=sm]:h-6 max-sm:max-w-28"
                    >
                      <SelectValue placeholder="Model" />
                    </SelectTrigger>
                    <SelectContent>
                      {currentProjectWorker.models.map((choice) => (
                        <SelectItem key={choice.id} value={choice.id}>
                          {choice.label ?? choice.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  title={paused ? "Resume worker" : "Pause worker"}
                  aria-label={paused ? "Resume worker" : "Pause worker"}
                  disabled={controlPending || pausing || hasPendingDecision}
                  onClick={() => void control(paused ? "resume" : "pause")}
                >
                  {paused ? <PlayIcon /> : <PauseIcon />}
                </Button>
              </>
            ) : (
              <span
                title={`Read-only worker thread. Send follow-ups to ${totName} to keep them with this thread.`}
                className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground [&_svg]:size-3"
              >
                <LockIcon aria-hidden />
                <span className="max-sm:sr-only">Read-only</span>
              </span>
            )}
            {!embedded && onBack && (
              <Button variant="ghost" size="xs" onClick={onBack}>
                Back to {totName}
              </Button>
            )}
          </div>
        </header>
        {controlError && (
          <Alert variant="destructive" className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
            <AlertDescription>{controlError}</AlertDescription>
          </Alert>
        )}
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
