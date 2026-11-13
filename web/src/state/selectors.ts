import { firstBy } from "../../../src/shared/first-by.ts";
import { useContext, useRef, useSyncExternalStore } from "react";

import type {
  Agent,
  ChatMessage,
  Project,
  RecentProjectActivity,
  Selection,
  Work,
} from "@/lib/api";
import { hasLiveExecution, isAgentExecuting, isTotWorking } from "../../../src/work-execution";
import { orderAgents } from "../../../src/agent-order";
import { chatActivityPhase } from "@/lib/chat-activity";
import { setupStage, type SetupStage } from "@/lib/setup-stage";
import { orderProjectsByActivity } from "@/lib/project-order";
import { arrayElementsEqual, shallowEqual } from "@/state/share";
import {
  TotStoreContext,
  useTotStore,
  type AgentsData,
  type Meta,
  type TotClientState,
} from "@/state/tot-store";

/**
 * Subscribes to one derived slice. The slice keeps its identity while `isEqual` holds, so the
 * component renders only when what it reads changed.
 */
export function useStoreSelector<T>(
  selector: (state: TotClientState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useTotStore();
  const cache = useRef<{
    state: TotClientState;
    selector: (state: TotClientState) => T;
    value: T;
  } | null>(null);
  const getSnapshot = () => {
    const state = store.getState();
    const cached = cache.current;
    if (cached && cached.state === state && cached.selector === selector) return cached.value;
    const value = selector(state);
    const kept = cached && isEqual(cached.value, value) ? cached.value : value;
    cache.current = { state, selector, value: kept };
    return kept;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

const NO_AGENTS: Agent[] = [];

export const useLoaded = () => useStoreSelector((state) => state.loaded);
export const useStateError = () => useStoreSelector((state) => state.error);
export const useLive = () => useStoreSelector((state) => state.live);
export const useConnected = () => useStoreSelector((state) => state.connected);
/** Setup, connection, model and discovery facts. Unchanged while messages stream. */
export const useMeta = (): Meta => useStoreSelector((state) => state.meta!);
// Only composer controls use this catalog. Project/files/agent surfaces retain normal T3 discovery.
export const useChatModelMeta = (): Meta =>
  useStoreSelector((state) => {
    const meta = state.meta!;
    return meta.coordinator?.backend === "tot-t3"
      ? { ...meta, discovery: meta.coordinator.composerCatalog ?? null }
      : meta;
  }, shallowEqual);
export const useSelection = (): Selection | null =>
  useStoreSelector((state) => state.meta?.selection ?? null);
const NO_PROJECTS: Project[] = [];
const projectOrderCache = new WeakMap<
  Project[],
  { activity: RecentProjectActivity | undefined; value: Project[] }
>();

/** One recent-work order for every project picker, independent of message streaming. */
export const useDiscoveryProjects = (): Project[] =>
  useStoreSelector((state) => {
    const discovery = state.meta?.discovery;
    const projects = discovery?.projects ?? NO_PROJECTS;
    const reported = state.agents?.projectActivity;
    const environmentId = discovery?.projectEnvironmentId ?? discovery?.environmentId;
    const activity =
      reported?.environmentId && reported.environmentId === environmentId ? reported : undefined;
    const previous = projectOrderCache.get(projects);
    if (previous && previous.activity === activity) return previous.value;
    const ordered = orderProjectsByActivity(projects, activity);
    const value =
      previous && arrayElementsEqual(previous.value, ordered) ? previous.value : ordered;
    projectOrderCache.set(projects, { activity, value });
    return value;
  }, arrayElementsEqual);
const noSubscription = () => () => {};
/** Known projects for decoration such as icons. Without a Tot store, as in fixtures, there are none. */
export function useKnownProjects(): Project[] {
  const store = useContext(TotStoreContext);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    () => store?.getState().meta?.discovery?.projects ?? NO_PROJECTS,
  );
}
export const useSavedPreferences = () => useStoreSelector((state) => state.meta?.preferences);

export const useMessageIds = () => useStoreSelector((state) => state.messageIds);
export const useMessage = (id: string) => useStoreSelector((state) => state.messageById.get(id));
/** The messages behind a row, kept as the same array while none of them changed. */
export function useMessages(ids: readonly string[]): ChatMessage[] {
  return useStoreSelector(
    (state) => ids.flatMap((id) => state.messageById.get(id) ?? []),
    arrayElementsEqual,
  );
}
/** The user message that opened a work item: a request's durable id is its work id. */
export const useRequestMessage = (workId: string | null | undefined) =>
  useStoreSelector((state) => {
    const message = workId ? state.messageById.get(workId) : undefined;
    return message && message.role === "user" ? message : undefined;
  });

export const useWorkList = () => useStoreSelector((state) => state.work);
export const useAssignments = () =>
  useStoreSelector(
    (state) =>
      state.work.filter(
        (work) => work.kind === "assignment" && (!work.goalWorkId || work.goalWorkId === work.id),
      ),
    arrayElementsEqual,
  );
export const useWork = (id: string | null | undefined) =>
  useStoreSelector((state) => (id ? state.workById.get(id) : undefined));
export const useHasActiveWork = () =>
  useStoreSelector((state) =>
    state.meta?.coordinator?.backend === "tot-t3"
      ? Boolean(state.meta.coordinator.session && state.meta.coordinator.session.state !== "idle")
      : state.work.some(hasLiveExecution),
  );
export const useWorkSignature = () => useStoreSelector((state) => state.workSignature);
export const usePendingInputs = () => useStoreSelector((state) => state.pendingInputs);
export const usePullRequests = () => useStoreSelector((state) => state.pullRequests);
export const useReleases = () => useStoreSelector((state) => state.releases);
export const useKnowledge = () => useStoreSelector((state) => state.knowledge);

export const useAgentsData = (): AgentsData | null => useStoreSelector((state) => state.agents);
export const useAgentsError = () => useStoreSelector((state) => state.agentsError);
/** Running and paused agents together, in the order T3 reports them. */
export const useAgentList = (): Agent[] =>
  useStoreSelector(
    (state) => (state.agents ? [...state.agents.agents, ...state.agents.paused] : NO_AGENTS),
    arrayElementsEqual,
  );

/** The facts that decide whether the app is showing setup or the conversation. */
export function useShellFrame() {
  return useStoreSelector((state) => {
    const stage: SetupStage = state.meta
      ? setupStage({ ...state.meta, connection: state.connected ? state.meta.connection : null })
      : "connect";
    const activeWork = state.work.find(hasLiveExecution);
    const latestWork =
      activeWork ??
      state.work.find((work) => !TERMINAL.has(work.status) || (work.error && !work.result));
    return {
      stage,
      onboarding:
        stage !== "ready" &&
        state.messageIds.length === 0 &&
        !state.meta?.coordinator?.session?.threadId &&
        !state.meta?.coordinator?.session?.nativeThreadId,
      showWelcome:
        stage !== "ready" ||
        (!state.meta?.coordinator?.nativeClient &&
          state.meta?.coordinator?.backend !== "paused" &&
          state.messageIds.length === 0),
      blocked:
        stage === "connect"
          ? "Set up Tot Chat to start…"
          : stage === "discover"
            ? "Checking Tot’s providers…"
            : stage === "model"
              ? "Choose a lead model to start…"
              : null,
      activeWork,
      latestWork,
    };
  }, shallowEqual);
}
const TERMINAL = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
  "blocked",
]);

/** One value drives both the header companion and the chat's working line. */
export const useTotWorking = () =>
  useStoreSelector((state) =>
    state.meta?.coordinator?.backend === "tot-t3"
      ? isTotWorking([], state.agents?.agents, {
          ready: state.thread.ready,
          runs: state.thread.runs,
          session: state.meta.coordinator.session,
        })
      : (state.meta?.coordinator?.backend === "tot-provider" || state.connected) &&
        isTotWorking(state.work as Work[], state.agents?.agents as Agent[] | undefined),
  );

/** What the composer needs from the store, as primitives: nothing in a streaming reply touches it. */
export function useComposerGate() {
  return useStoreSelector((state) => {
    const frame = state.meta
      ? setupStage({ ...state.meta, connection: state.connected ? state.meta.connection : null })
      : "connect";
    // Tot Chat gates come only from its own native session; worker runs never drive Stop or the model lock.
    const native = state.meta?.coordinator?.backend === "tot-t3";
    const savedChat = native ? (state.meta?.coordinator?.session ?? null) : null;
    // Once hydrated, the native stream owns run activity. A slower saved-state update
    // must not resurrect Stop or the model lock after the live run has finished.
    const chat =
      native && state.thread.ready && !state.thread.runs.length && savedChat?.state === "running"
        ? { ...savedChat, state: "idle", activeWorkId: null, activeRunId: null }
        : savedChat;
    const activeWork = native
      ? chat &&
        state.work.find(
          (work) =>
            work.id === chat.activeWorkId ||
            Boolean(chat.activeRunId && work.run_id === chat.activeRunId),
        )
      : state.work.find(hasLiveExecution);
    const agent = native
      ? undefined
      : state.agents?.agents.find((item) => item.ownedByTot && item.runId);
    // The live thread stream reports a run the moment Tot's backend starts it, before durable state catches up.
    const liveRun = native ? state.thread.runs.at(-1) : undefined;
    return {
      blocked:
        state.meta?.coordinator?.backend === "paused"
          ? "Tot is paused. Resume in Settings."
          : frame === "connect"
            ? "Set up Tot to start…"
            : frame === "discover"
              ? "Checking Tot’s providers…"
              : frame === "model"
                ? "Choose a lead model to start…"
                : null,
      starting:
        !liveRun &&
        !activeWork?.run_id &&
        Boolean(chatActivityPhase(false, state.echoes, state.work)),
      activeWorkId: liveRun?.workId ?? chat?.activeWorkId ?? activeWork?.id ?? null,
      activeRunId: native
        ? (liveRun?.id ?? chat?.activeRunId ?? null)
        : (activeWork?.run_id ?? null),
      agentThreadId: agent?.threadId ?? null,
      agentEnvironmentId: agent?.environmentId ?? null,
      agentRunId: agent?.runId ?? null,
      modelLocked: native
        ? Boolean(liveRun || (chat && chat.state !== "idle"))
        : Boolean(activeWork),
      reconcile: Boolean(activeWork) || state.work.some((work) => work.error && !work.result),
      modelId:
        state.meta?.coordinator?.backend === "tot-provider"
          ? state.meta.coordinator.selection?.modelId
          : state.meta?.selection?.modelId,
    };
  }, shallowEqual);
}

export type AgentsSummary = {
  count: number;
  /** Threads whose current run is actually executing. */
  live: number;
  /** Distinct provider drivers in dock order, comma-joined so the summary compares shallowly. */
  providers: string;
  questions: number;
  /** The first open pending question tied to a listed agent. */
  questionKey: string | null;
  questionTitle: string | null;
};

/**
 * What the collapsed agent bar shows. A question comes from `Agent.attention` when the service
 * reports it, and otherwise from open pending inputs that share an agent's thread. There is no
 * approval attention: approvals stay in T3.
 */
export function useAgentsSummary(): AgentsSummary {
  return useStoreSelector((state) => {
    const list = state.agents ? [...state.agents.agents, ...state.agents.paused] : NO_AGENTS;
    const ordered = orderAgents(list.filter(isAgentExecuting));
    const asked = state.pendingInputs.filter((input) => input.requestId);
    const pendingByThread = firstBy(asked, (input) => input.threadId);
    let questions = 0;
    let questionKey: string | null = null;
    let questionTitle: string | null = null;
    for (const agent of ordered) {
      const pending = pendingByThread.get(agent.threadId);
      const attention = agent.attention ?? (pending ? "question" : null);
      if (attention === "question") {
        questions++;
        if (!questionKey) {
          questionKey = (pending ?? asked[0])?.key ?? null;
          questionTitle = agent.title;
        }
      }
    }
    return {
      count: ordered.length,
      live: ordered.filter((agent) => isAgentExecuting(agent)).length,
      providers: [...new Set(ordered.map((agent) => agent.driverKind ?? "unknown"))].join(","),
      questions,
      questionKey,
      questionTitle,
    };
  }, shallowEqual);
}
