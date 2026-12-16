import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { post, type Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "@/components/chat/timeline";
import { ThreadConversationProvider, useSessionSelector } from "@/components/chat/chat-context";
import { shallowEqual } from "@/state/share";
import { AgentElapsed } from "@/components/agent-task";
import { LockIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { missingWorktreePath, rootProviderFailure } from "../../../src/chat/contracts.ts";
import { ProviderIcon } from "@/components/provider-icon";
import { activeChatRun } from "@/lib/chat/session";
import { usePreferences } from "@/components/preferences";
import { nativeThreadModel, nativeThreadStatus } from "@/lib/native-thread-agent";
import { useStoreSelector } from "@/state/selectors";
import { useThreadModel } from "@/hooks/use-thread-model";
import { ThreadHandoffs } from "@/components/thread-handoffs";
import { LocalNavigationContext } from "@/lib/local-navigation";
import {
  effortOption,
  recordedEffort,
  selectedEffortLabel,
  withEffortChoice,
  withResolvedEffort,
} from "../../../src/shared/reasoning-effort.ts";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type WorkerSelection = {
  instanceId: string;
  model: string;
  options?: { id: string; value: string | boolean }[];
};

const modelKey = (instanceId: string, model: string) => JSON.stringify([instanceId, model]);

function selectNativeThreadView(s: import("@/lib/chat/session").ChatSessionState | null) {
  const projection = s?.projection ?? null;
  const projectionRun = activeChatRun(projection);
  const latestRun = projection?.runs.findLast((item) => item.status !== "queued") ?? null;
  const lastReply =
    !projectionRun && latestRun
      ? projection?.messages.findLast(
          (m) => m.runId === latestRun.id && m.role === "assistant" && !m.streaming,
        )?.text
      : undefined;
  const subagents = projection?.subagents ?? null;
  const handoffRunId =
    subagents?.length && projection
      ? projection.runs.findLast((candidate) =>
          subagents.some((task) => task.origin === "app_owned" && task.runId === candidate.id),
        )?.id
      : undefined;
  return {
    status: s?.status ?? ("connecting" as const),
    error: s?.error ?? null,
    loaded: Boolean(projection),
    nativeThread: projection?.thread ?? null,
    providerThreads: projection?.providerThreads ?? null,
    projectionRun,
    latestRun,
    lastReply,
    hasPendingDecision: Boolean(
      projection?.runtimeRequests.some(
        (request) => request.status === "pending" && request.responseCapability.type !== "message",
      ),
    ),
    hasQueued: Boolean(projection?.runs.some((candidate) => candidate.status === "queued")),
    missingWorktree:
      latestRun?.status === "failed" && projection
        ? missingWorktreePath(projection.thread, rootProviderFailure(projection, latestRun))
        : null,
    subagents,
    handoffRunId,
  };
}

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
  const navigation = useContext(LocalNavigationContext);
  const session = useMemo(
    () => nativeThreadSessions.get(environmentId, agent.threadId),
    [environmentId, agent.threadId],
  );
  const threadView = useSessionSelector(session, selectNativeThreadView, shallowEqual);
  const [error, setError] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [pauseRunId, setPauseRunId] = useState<string | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const [handoff, setHandoff] = useState<{ runId: string; selection: WorkerSelection } | null>(
    null,
  );
  const jump = useRef<((animated?: boolean) => void) | null>(null);
  const {
    projectionRun,
    latestRun,
    nativeThread,
    hasPendingDecision,
    hasQueued,
    missingWorktree,
    handoffRunId,
  } = threadView;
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
    stream: threadView.status,
    loaded: threadView.loaded,
    lastRunStatus: latestRun?.status,
    lastReply: threadView.lastReply,
    run: projectionRun,
    agent: shellAgent,
  });
  const parentThreadId = nativeThread?.lineage.parentThreadId ?? shellAgent.parentThreadId;
  const parentTitle = useStoreSelector((shell) => shell.agents?.agents.find((item) =>
    item.threadId === parentThreadId && item.environmentId === environmentId)?.title);
  const catalog = useStoreSelector((shell) => {
    const catalog = shell.meta?.coordinator?.composerCatalog;
    return catalog?.environmentId === environmentId ? catalog : null;
  });
  const workerProviders = catalog?.providers.filter((provider) => provider.canRunChildTask) ?? [];
  const draft = handoff && handoff.runId === projectionRun?.id ? handoff.selection : null;
  const nextSelection = draft ??
    (threadView.status === "live" ? projectionRun?.modelSelection : undefined) ??
    nativeThread?.modelSelection;
  const nextModel = nextSelection?.model;
  const nextProvider = workerProviders.find(
    (provider) => provider.providerInstanceId === nextSelection?.instanceId,
  );
  const canControl = Boolean(
    catalog &&
    threadView.status === "live" &&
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
  const run = threadView.status === "live" ? projectionRun : null;
  const { prefs } = usePreferences();
  const totName = prefs.nickname.trim() || "Tot";
  const displayedRun = projectionRun ?? latestRun ?? null;
  const modelIdentity = nativeThreadModel(
    nativeThread && threadView.providerThreads
      ? { thread: nativeThread, providerThreads: threadView.providerThreads }
      : null,
    displayedRun,
    shellAgent,
  );
  const displayedSelection = displayedRun?.modelSelection ?? nativeThread?.modelSelection;
  const model = useThreadModel(
    {
      ...modelIdentity,
      reasoning: shellAgent.reasoning,
      options: displayedSelection ? (displayedSelection.options ?? []) : undefined,
    },
    environmentId,
  );
  const showControls = canControl && Boolean(paused || run);
  const showModelPicker =
    showControls && workerProviders.some((provider) => provider.models.length);
  const sameModel =
    modelIdentity.model === nextModel &&
    modelIdentity.providerInstanceId === nextProvider?.providerInstanceId;
  const nextAdvertisedModel = nextProvider?.models.find((choice) => choice.id === nextModel);
  const nextEffortOption = effortOption(nextAdvertisedModel);
  const nextEffort = recordedEffort(nextSelection?.options, nextAdvertisedModel);
  const shownEffort = nextEffortOption?.options.some((choice) => choice.id === nextEffort)
    ? nextEffort
    : null;
  const showEffortPicker = showControls && Boolean(nextEffortOption?.options.length);
  const effortShownInPicker =
    showEffortPicker &&
    sameModel &&
    recordedEffort(displayedSelection?.options, nextAdvertisedModel) === shownEffort;
  const modelDetail = [
    !(showModelPicker && sameModel) && model.modelName,
    !effortShownInPicker && model.reasoningLabel,
  ]
    .filter(Boolean)
    .join(" ");
  const title = nativeThread?.title ?? agent.title;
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
  const showRecovery = canControl && !run && !hasPendingDecision && missingWorktree !== null && !hasQueued;
  const tasks = threadView.subagents ?? [];
  async function control(
    action: "pause" | "resume" | "set-model" | "settle" | "recover-worktree",
    selection?: WorkerSelection,
  ) {
    if (!canControl || !latestRun || controlPending) return;
    setControlPending(true);
    setControlError(null);
    try {
      const result = await post<{ status: string }>("/api/agent/native-control", {
        action,
        environmentId,
        threadId: agent.threadId,
        runId: latestRun.id,
        ...(selection ? { modelSelection: selection } : {}),
        ...(action === "recover-worktree" ? { worktreePath: missingWorktree } : {}),
      });
      if (action === "pause" && ["paused", "pausing"].includes(result.status))
        setPauseRunId(latestRun.id);
      if (action === "resume") setPauseRunId(null);
      if (action === "set-model") setHandoff(null);
    } catch (failure) {
      setControlError(failure instanceof Error ? failure.message : "Could not update the worker.");
    } finally {
      setControlPending(false);
    }
  }
  function chooseSelection(selection: WorkerSelection) {
    if (run) {
      setHandoff({ runId: run.id, selection });
    } else {
      void control("set-model", selection);
    }
  }
  return (
    <ThreadConversationProvider session={session}>
      <section
        aria-label={`Conversation: ${title}`}
        data-work-area-ready={threadView.loaded}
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
                {hasPendingDecision ? "Waiting for you" : status}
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
            {parentThreadId && navigation && (
              <button
                type="button"
                className="min-w-0 truncate rounded-sm hover:underline focus-visible:outline-1"
                title={parentTitle ?? "Open parent task"}
                onClick={() => navigation.thread(parentThreadId, environmentId)}
              >
                From {parentTitle ?? "parent task"}
              </button>
            )}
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
                    value={
                      nextProvider && typeof nextModel === "string"
                        ? modelKey(nextProvider.providerInstanceId, nextModel)
                        : ""
                    }
                    onValueChange={(value) => {
                      for (const provider of workerProviders) {
                        const choice = provider.models.find(
                          (item) => modelKey(provider.providerInstanceId, item.id) === value,
                        );
                        if (!choice) continue;
                        if (
                          draft &&
                          nativeThread?.modelSelection.instanceId === provider.providerInstanceId &&
                          nativeThread.modelSelection.model === choice.id
                        ) {
                          setHandoff(null);
                        } else {
                          chooseSelection({
                            instanceId: provider.providerInstanceId,
                            model: choice.id,
                            options: withResolvedEffort(undefined, choice),
                          });
                        }
                        break;
                      }
                    }}
                    disabled={controlPending || hasPendingDecision}
                  >
                    <SelectTrigger
                      aria-label="Worker provider and model"
                      title="Worker provider and model"
                      size="sm"
                      className="max-w-36 text-xs data-[size=sm]:h-6 max-sm:max-w-28"
                    >
                      <SelectValue placeholder="Model" />
                    </SelectTrigger>
                    <SelectContent>
                      {workerProviders
                        .filter((provider) => provider.models.length)
                        .map((provider) => (
                          <SelectGroup key={provider.providerInstanceId}>
                            <SelectLabel>
                              {provider.displayName ?? provider.providerInstanceId}
                            </SelectLabel>
                            {provider.models.map((choice) => {
                              const value = modelKey(provider.providerInstanceId, choice.id);
                              return (
                                <SelectItem key={value} value={value}>
                                  {choice.label ?? choice.id}
                                </SelectItem>
                              );
                            })}
                          </SelectGroup>
                        ))}
                    </SelectContent>
                  </Select>
                )}
                {showEffortPicker &&
                  nextProvider &&
                  nextEffortOption &&
                  typeof nextModel === "string" && (
                    <Select
                      value={shownEffort ?? ""}
                      onValueChange={(value) =>
                        chooseSelection({
                          instanceId: nextProvider.providerInstanceId,
                          model: nextModel,
                          options: withEffortChoice(
                            nextSelection?.options,
                            nextEffortOption.id,
                            value,
                          ),
                        })
                      }
                      disabled={controlPending || hasPendingDecision}
                    >
                      <SelectTrigger
                        aria-label="Worker reasoning effort"
                        title="Worker reasoning effort"
                        size="sm"
                        className="max-w-28 text-xs data-[size=sm]:h-6"
                      >
                      <SelectValue placeholder={selectedEffortLabel(nextSelection?.options, nextAdvertisedModel)} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {nextEffortOption.options.map((choice) => (
                            <SelectItem key={choice.id} value={choice.id}>
                              {choice.label ?? choice.id}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                {draft && run && (
                  <Button
                    size="xs"
                    title="Apply the selected model and effort to the current task"
                    disabled={controlPending || hasPendingDecision || run.status !== "running"}
                    onClick={() => void control("set-model", draft)}
                  >
                    Apply
                  </Button>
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
                {paused && (
                  <Button variant="ghost" size="xs" disabled={controlPending || hasPendingDecision}
                    onClick={() => void control("settle")}>
                    Settle
                  </Button>
                )}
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
            <ThreadHandoffs
              rpc={session.thread.rpc}
              environmentId={environmentId}
              threadId={agent.threadId}
              liveRunId={run?.id}
              runId={handoffRunId}
              tasks={tasks}
              canStop={threadView.status === "live" && Boolean(nativeThread && !nativeThread.archivedAt && !nativeThread.deletedAt)}
            />
            {!embedded && onBack && (
              <Button variant="ghost" size="xs" onClick={onBack}>
                Back to {totName}
              </Button>
            )}
          </div>
        </header>
        {showRecovery && (
          <Alert className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
            <AlertTitle>Worktree unavailable</AlertTitle>
            <AlertDescription>
              Restore the worktree to keep using it, or switch this thread to the project’s shared
              folder. Switching won’t replay the failed message.
            </AlertDescription>
            <Button
              className="mt-1 justify-self-start"
              variant="outline"
              size="xs"
              disabled={controlPending}
              onClick={() => void control("recover-worktree")}
            >
              Use project folder
            </Button>
          </Alert>
        )}
        {controlError && (
          <Alert variant="destructive" className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
            <AlertDescription>{controlError}</AlertDescription>
          </Alert>
        )}
        {(error || threadView.error) && (
          <Alert variant="destructive" className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
            <AlertDescription>{error ?? threadView.error}</AlertDescription>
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
