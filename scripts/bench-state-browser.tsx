import { Profiler, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DirectTimeline } from "../web/src/components/chat/timeline";
import { DirectComposer } from "../web/src/components/chat/composer";
import { WorkSummary } from "../web/src/components/work-summary";
import { BackgroundActivity } from "../web/src/components/chat/background-activity";
import { ConversationRequests } from "../web/src/components/chat/requests-band";
import { ChannelNavigation } from "../web/src/components/chat/channel-navigation";
import { NativeAgentThread } from "../web/src/components/native-agent-thread";
import { LocalNavigationContext } from "../web/src/lib/local-navigation";
import { ThreadConversationProvider } from "../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../web/src/state/tot-store";
import { TooltipProvider } from "../web/src/components/ui/tooltip";
import { ChatSession } from "../web/src/lib/chat/session";
import { nativeThreadSessions } from "../web/src/lib/native-thread-sessions";
import { refreshPersonas } from "../web/src/lib/act-as";
import { nativeProjection, nativeRun, nativeThread } from "../test/fixtures/native-projection";
import type { Agent, TotState } from "../web/src/lib/api";
import "../web/src/index.css";

type ProfilerMetric = {
  commits: number;
  mountCommits: number;
  updateCommits: number;
  actualDurationMs: number;
  baseDurationMs: number;
};

const metrics = new Map<string, ProfilerMetric>();
const componentRenders = new Map<string, { renders: number; durationMs: number }>();

function resetMetrics() {
  metrics.clear();
  componentRenders.clear();
  fanout.mainSessionCalls = 0;
  fanout.workerSessionCalls = 0;
  fanout.totStoreCalls = 0;
}

function recordComponentRendersFromRoot(rootEl: HTMLElement | null, startTime: number) {
  if (!rootEl) return;
  const containerKey = Object.keys(rootEl).find((k) => k.startsWith("__reactContainer$"));
  if (!containerKey) return;
  const raw = (rootEl as unknown as Record<string, unknown>)[containerKey] as
    | ({ current?: FiberLike } & FiberLike)
    | undefined;
  const start = raw?.current ?? raw;
  if (!start) return;
  const stack: FiberLike[] = [start];
  while (stack.length) {
    const fiber = stack.pop()!;
    if (
      typeof fiber.actualStartTime === "number" &&
      fiber.actualStartTime >= startTime - 0.1 &&
      fiber.type &&
      typeof fiber.type !== "string"
    ) {
      const name = fiberName(fiber.type);
      if (name) {
        const entry = componentRenders.get(name) ?? { renders: 0, durationMs: 0 };
        entry.renders++;
        entry.durationMs += fiber.actualDuration ?? 0;
        componentRenders.set(name, entry);
      }
    }
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
}

type FiberLike = {
  type: unknown;
  child: FiberLike | null;
  sibling: FiberLike | null;
  actualStartTime?: number;
  actualDuration?: number;
};

function fiberName(type: unknown): string | null {
  if (typeof type === "function") return (type as { displayName?: string; name?: string }).displayName || (type as { name?: string }).name || null;
  if (typeof type === "object" && type !== null) {
    const wrapped = type as { type?: unknown; render?: unknown; displayName?: string };
    if (wrapped.displayName) return wrapped.displayName;
    if (wrapped.type) return fiberName(wrapped.type);
    if (wrapped.render) return fiberName(wrapped.render);
  }
  return null;
}

let rootContainer: HTMLElement | null = null;

function makeOnRender(id: string) {
  return (
    _id: string,
    phase: "mount" | "update" | "nested-update",
    actualDuration: number,
    baseDuration: number,
    startTime: number,
  ) => {
    const m = metrics.get(id) ?? {
      commits: 0,
      mountCommits: 0,
      updateCommits: 0,
      actualDurationMs: 0,
      baseDurationMs: 0,
    };
    m.commits++;
    if (phase === "mount") m.mountCommits++;
    else m.updateCommits++;
    m.actualDurationMs += actualDuration;
    m.baseDurationMs += baseDuration;
    metrics.set(id, m);
    if (id === "AppRoot") {
      recordComponentRendersFromRoot(rootContainer, startTime);
    }
  };
}

// Build a realistic 20-turn (40-message) conversation + 1 active streaming turn
function buildConversationProjection(threadId: string, turnsCount: number, activeRunId: string) {
  const runs = [];
  const messages = [];
  const visibleTurnItems = [];
  const turnItems = [];
  let ordinal = 0;
  let position = 0;
  const baseMs = Date.UTC(2026, 5, 1, 10, 0, 0);

  for (let i = 0; i < turnsCount; i++) {
    const runId = `run-${i}`;
    const userMsgId = `user-${i}`;
    const asstMsgId = `asst-${i}`;
    const startedAt = new Date(baseMs + i * 60_000).toISOString();
    const completedAt = new Date(baseMs + i * 60_000 + 8_000).toISOString();
    runs.push({
      ...nativeRun(runId, threadId, "completed"),
      ordinal: i + 1,
      userMessageId: userMsgId,
      requestedAt: startedAt,
      startedAt,
      completedAt,
    });
    messages.push(
      {
        id: userMsgId,
        threadId,
        runId,
        role: "user",
        createdBy: "user",
        text: `Turn ${i}: please check module ${i} and summarize findings.`,
        attachments: [],
        createdAt: startedAt,
      },
      {
        id: asstMsgId,
        threadId,
        runId,
        role: "assistant",
        createdBy: "assistant",
        text: `Completed turn ${i}. Inspected module ${i} and verified all invariants cleanly.`,
        streaming: false,
        attachments: [],
        createdAt: completedAt,
      },
    );
    const userItem = {
      id: `item-u-${i}`,
      threadId,
      messageId: userMsgId,
      runId,
      ordinal: ++ordinal,
      type: "user_message",
      status: "completed",
      text: `Turn ${i}: please check module ${i} and summarize findings.`,
      startedAt,
      updatedAt: startedAt,
    };
    const actItem = {
      id: `item-cmd-${i}`,
      threadId,
      runId,
      ordinal: ++ordinal,
      type: "command_execution",
      status: "completed",
      title: `Checked module ${i}`,
      input: `rg -n "export" src/mod-${i}.ts`,
      exitCode: 0,
      startedAt,
      updatedAt: completedAt,
    };
    const asstItem = {
      id: `item-a-${i}`,
      threadId,
      messageId: asstMsgId,
      runId,
      ordinal: ++ordinal,
      type: "assistant_message",
      status: "completed",
      text: `Completed turn ${i}. Inspected module ${i} and verified all invariants cleanly.`,
      streaming: false,
      startedAt: completedAt,
      updatedAt: completedAt,
    };
    turnItems.push(userItem, actItem, asstItem);
    for (const item of [userItem, actItem, asstItem]) {
      visibleTurnItems.push({
        position: position++,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        visibility: "local",
        item,
      });
    }
  }

  // Active streaming turn
  const activeStart = new Date(baseMs + turnsCount * 60_000).toISOString();
  const activeUserId = "user-active";
  const activeAsstId = "asst-active";
  runs.push({
    ...nativeRun(activeRunId, threadId, "running"),
    ordinal: turnsCount + 1,
    userMessageId: activeUserId,
    requestedAt: activeStart,
    startedAt: activeStart,
  });
  messages.push(
    {
      id: activeUserId,
      threadId,
      runId: activeRunId,
      role: "user",
      createdBy: "user",
      text: "Stream a detailed performance report.",
      attachments: [],
      createdAt: activeStart,
    },
    {
      id: activeAsstId,
      threadId,
      runId: activeRunId,
      role: "assistant",
      createdBy: "assistant",
      text: "Starting analysis...",
      streaming: true,
      attachments: [],
      createdAt: activeStart,
    },
  );
  const activeUserItem = {
    id: "item-u-active",
    threadId,
    messageId: activeUserId,
    runId: activeRunId,
    ordinal: ++ordinal,
    type: "user_message",
    status: "completed",
    text: "Stream a detailed performance report.",
    startedAt: activeStart,
    updatedAt: activeStart,
  };
  const activeAsstItem = {
    id: "item-a-active",
    threadId,
    messageId: activeAsstId,
    runId: activeRunId,
    ordinal: ++ordinal,
    type: "assistant_message",
    status: "running",
    text: "Starting analysis...",
    streaming: true,
    startedAt: activeStart,
    updatedAt: activeStart,
  };
  turnItems.push(activeUserItem, activeAsstItem);
  for (const item of [activeUserItem, activeAsstItem]) {
    visibleTurnItems.push({
      position: position++,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      visibility: "local",
      item,
    });
  }

  return {
    projection: nativeProjection({
      thread: nativeThread(threadId, {
        title: threadId === "main-thread" ? "Tot" : "Worker audit thread",
        modelSelection: { instanceId: "fixture-provider", model: "fixture-model" },
      }),
      runs,
      messages,
      turnItems,
      visibleTurnItems,
    } as never),
    activeAsstItem,
  };
}

function makeMockRpc(initialProj: ReturnType<typeof buildConversationProjection>["projection"]) {
  let receive: ((item: unknown) => void) | undefined;
  return {
    rpc: {
      isConnected: () => true,
      checkConnection: async () => true,
      subscribeConnection: () => () => {},
      request: async (tag: string) => {
        if (tag === "orchestration.getThreadProjection") return initialProj;
        return {};
      },
      subscribe: (_tag: string, _input: unknown, onItem: (value: unknown) => void) => {
        receive = onItem;
        queueMicrotask(() => {
          onItem({ kind: "snapshot", snapshotSequence: 1, projection: initialProj });
          onItem({ kind: "synchronized" });
        });
        return { done: new Promise<void>(() => {}), cancel() {} };
      },
      reset() {},
      close() {},
    },
    emit: (item: unknown) => receive?.(item),
  };
}

const fanout = {
  mainSessionListeners: 0,
  workerSessionListeners: 0,
  totStoreListeners: 0,
  mainSessionCalls: 0,
  workerSessionCalls: 0,
  totStoreCalls: 0,
};

const subscriberSources: Record<"main" | "worker" | "tot", Map<string, number>> = {
  main: new Map(),
  worker: new Map(),
  tot: new Map(),
};

function stackOrigin(): string {
  const lines = (new Error().stack ?? "").split("\n").slice(2);
  for (const line of lines) {
    if (
      line.includes("node_modules") ||
      line.includes("harness-browser") ||
      line.includes("selectors.ts") ||
      line.includes("chat-context.tsx")
    )
      continue;
    const match = line.match(/at\s+([^\s(]+).*?([^/\\]+:\d+:\d+)/);
    if (match) return `${match[1]} (${match[2]})`;
  }
  return lines[0]?.trim() ?? "unknown";
}

function instrumentStore(
  store: { subscribe: (listener: () => void) => () => void },
  kind: "main" | "worker" | "tot",
) {
  const original = store.subscribe.bind(store);
  store.subscribe = (listener: () => void) => {
    const origin = stackOrigin();
    subscriberSources[kind].set(origin, (subscriberSources[kind].get(origin) ?? 0) + 1);
    if (kind === "main") fanout.mainSessionListeners++;
    else if (kind === "worker") fanout.workerSessionListeners++;
    else fanout.totStoreListeners++;
    const wrapped = () => {
      if (kind === "main") fanout.mainSessionCalls++;
      else if (kind === "worker") fanout.workerSessionCalls++;
      else fanout.totStoreCalls++;
      listener();
    };
    const release = original(wrapped);
    return () => {
      const next = (subscriberSources[kind].get(origin) ?? 1) - 1;
      if (next <= 0) subscriberSources[kind].delete(origin);
      else subscriberSources[kind].set(origin, next);
      if (kind === "main") fanout.mainSessionListeners--;
      else if (kind === "worker") fanout.workerSessionListeners--;
      else fanout.totStoreListeners--;
      release();
    };
  };
}

const mainBuilt = buildConversationProjection("main-thread", 18, "run-active");
const mainMock = makeMockRpc(mainBuilt.projection);
const mainSession = new ChatSession("env-1", "main-thread", mainMock.rpc as never, localStorage);
instrumentStore(mainSession, "main");
mainSession.thread.start();

const workerBuilt = buildConversationProjection("worker-thread-1", 12, "worker-run-active");
const workerMock = makeMockRpc(workerBuilt.projection);
const workerSession = new ChatSession("env-1", "worker-thread-1", workerMock.rpc as never, localStorage);
instrumentStore(workerSession, "worker");
workerSession.thread.start();
nativeThreadSessions.get = () => workerSession;
nativeThreadSessions.retain = () => () => {};

const totStore = new TotStore();
totStore.refresh = async () => {};
totStore.loadAgents = async () => {};
instrumentStore(totStore, "tot");

let totRev = 1;
function makeTotSnapshot(rev: number, extraMessages = 0, workTick = 0): TotState {
  const messages = Array.from({ length: 20 + extraMessages }, (_, i) => ({
    id: `tot-chat-message:env-1:msg-${i}`,
    project_id: "proj-1",
    role: i % 2 === 0 ? "user" : "assistant",
    text: `Mirrored message ${i}`,
    work_id: `work-${i % 5}`,
    created_at: new Date(Date.UTC(2026, 5, 1, 10, 0, i)).toISOString(),
  }));
  const work = Array.from({ length: 8 }, (_, i) => ({
    id: `work-${i}`,
    project_id: "proj-1",
    kind: "assignment",
    request: `Task ${i}`,
    status: i === 0 ? (workTick % 2 === 0 ? "running" : "completed") : "completed",
    created_at: new Date(Date.UTC(2026, 5, 1, 9, i, 0)).toISOString(),
    updated_at: new Date(Date.UTC(2026, 5, 1, 9, i, workTick)).toISOString(),
    activity: [],
    threadActivity: [],
    workers: [],
  }));
  return {
    rev,
    revision: rev,
    instanceId: "inst-1",
    connection: {
      endpoint: "http://127.0.0.1:4317",
      environmentId: "env-1",
      label: "Local",
      version: "1.0.0",
      expiresAt: Date.UTC(2027, 0, 1),
    },
    selection: {
      providerId: "fixture-provider",
      providerTitle: "Codex",
      modelId: "fixture-model",
      modelTitle: "GPT-6.1 Terra",
      runtimeMode: "approval-required",
      scope: "workspace",
    },
    discovery: {
      providers: [
        {
          providerInstanceId: "fixture-provider",
          driverKind: "codex",
          canRunChildTask: true,
          models: [{ id: "fixture-model", label: "GPT-6.1 Terra", options: [] }],
        },
      ],
      projects: [
        { id: "proj-1", title: "Tot", path: "/tmp/tot" },
        { id: "proj-2", title: "Rune", path: "/tmp/rune" },
      ],
    },
    preferences: {
      theme: "dark",
      nickname: "Tot",
      motion: true,
      promptSuggestions: true,
    },
    coordinator: {
      backend: "tot-t3",
      nativeClient: true,
      session: {
        id: "sess-1",
        epoch: 1,
        environmentId: "env-1",
        threadId: "main-thread",
        state: "running",
        activeRunId: "run-active",
      },
      composerCatalog: {
        environmentId: "env-1",
        providers: [
          {
            providerInstanceId: "fixture-provider",
            driverKind: "codex",
            canRunChildTask: true,
            models: [{ id: "fixture-model", label: "GPT-6.1 Terra" }],
          },
        ],
      },
      resultCardDisplays: [],
      resultPreviews: [],
      workerResults: [],
    },
    messages,
    work,
    pendingInputs: [],
    pullRequests: [],
    releases: [],
    knowledge: [],
    routineRuns: [],
    agents: {
      agents: [
        {
          environmentId: "env-1",
          threadId: "worker-thread-1",
          title: "Worker audit thread",
          projectId: "proj-1",
          projectTitle: "Tot",
          providerInstanceId: "fixture-provider",
          driverKind: "codex",
          model: "fixture-model",
          status: "running",
          ownedByTot: true,
          runId: `worker-run-${workTick}`,
          startedAt: new Date(Date.UTC(2026, 5, 1, 10, 0, 0)).toISOString(),
        },
      ],
      paused: [],
      errors: [],
      checkedAt: new Date().toISOString(),
      projectActivity: { environmentId: "env-1", latestByProject: {} },
    },
  } as unknown as TotState;
}

// Seed initial TotStore snapshot via its private applySnapshot
(totStore as unknown as { applySnapshot: (s: TotState) => void }).applySnapshot(makeTotSnapshot(totRev));

const workerAgent: Agent = {
  environmentId: "env-1",
  threadId: "worker-thread-1",
  title: "Worker audit thread",
  projectId: "proj-1",
  projectTitle: "Tot",
  providerInstanceId: "fixture-provider",
  driverKind: "codex",
  model: "fixture-model",
  status: "running",
  ownedByTot: true,
  runId: "worker-run-active",
  startedAt: new Date(Date.UTC(2026, 5, 1, 10, 0, 0)).toISOString(),
} as unknown as Agent;

const noopNav = {
  browser: async () => {},
  preview: async () => {},
  thread: async () => {},
  activity: () => {},
  work: () => {},
  changes: () => {},
  refine: () => {},
};

let mainSeq = 1;
let workerSeq = 1;
let mainText = mainBuilt.activeAsstItem.text;
let workerText = workerBuilt.activeAsstItem.text;

function pushMainToken(chunk: string) {
  mainText += chunk;
  mainMock.emit({
    kind: "event",
    sequence: ++mainSeq,
    event: {
      type: "turn-item.updated",
      threadId: "main-thread",
      occurredAt: new Date().toISOString(),
      payload: {
        ...mainBuilt.activeAsstItem,
        text: mainText,
        updatedAt: new Date().toISOString(),
      },
    },
  });
}

function pushWorkerToken(chunk: string) {
  workerText += chunk;
  workerMock.emit({
    kind: "event",
    sequence: ++workerSeq,
    event: {
      type: "turn-item.updated",
      threadId: "worker-thread-1",
      occurredAt: new Date().toISOString(),
      payload: {
        ...workerBuilt.activeAsstItem,
        text: workerText,
        updatedAt: new Date().toISOString(),
      },
    },
  });
}

function pushTotStoreUpdate(kind: "work" | "message") {
  totRev++;
  const snap =
    kind === "work"
      ? makeTotSnapshot(totRev, 0, totRev)
      : makeTotSnapshot(totRev, totRev, 0);
  (totStore as unknown as { applySnapshot: (s: TotState) => void }).applySnapshot(snap);
}

let toggleWorkerSurface: ((open: boolean) => void) | null = null;
let selectChannelFn: ((id: string | null) => void) | null = null;

function AuditShell() {
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<string | null>(null);
  const [showWorker, setShowWorker] = useState(true);
  toggleWorkerSurface = setShowWorker;
  selectChannelFn = setSelectedChannel;
  const noop = useCallback(() => {}, []);
  const noopAsync = useCallback(async () => {}, []);

  return (
    <Profiler id="AppRoot" onRender={makeOnRender("AppRoot")}>
      <TotStoreContext.Provider value={totStore}>
        <PreferencesProvider saved={{ theme: "dark", nickname: "Tot", motion: true, promptSuggestions: true }}>
          <TooltipProvider delayDuration={400}>
            <LocalNavigationContext.Provider value={noopNav}>
              <ThreadConversationProvider session={mainSession}>
                <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
                  <aside className="w-52 shrink-0 border-r">
                    <Profiler id="ChannelNavigation" onRender={makeOnRender("ChannelNavigation")}>
                      <ChannelNavigation
                        name="Tot"
                        selected={selectedChannel}
                        onSelect={setSelectedChannel}
                        onClose={noop}
                        onThreadOpen={noop}
                      />
                    </Profiler>
                  </aside>
                  <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="relative flex min-h-0 flex-1 overflow-hidden">
                      <Profiler id="DirectTimeline" onRender={makeOnRender("DirectTimeline")}>
                        <DirectTimeline
                          composerInset={140}
                          scrollToEndRef={scrollToEndRef}
                          onError={noop}
                        />
                      </Profiler>
                    </div>
                    <div className="flex flex-col gap-2 px-4 pb-4">
                      <WorkSummary>
                        <Profiler id="BackgroundActivity" onRender={makeOnRender("BackgroundActivity")}>
                          <BackgroundActivity />
                        </Profiler>
                      </WorkSummary>
                      <div className="rounded-2xl border bg-card">
                        <Profiler id="ConversationRequests" onRender={makeOnRender("ConversationRequests")}>
                          <ConversationRequests
                            directChat
                            name="Tot"
                            environmentId="env-1"
                            pendingInputs={[]}
                            onChanged={noopAsync}
                          />
                        </Profiler>
                        <Profiler id="DirectComposer" onRender={makeOnRender("DirectComposer")}>
                          <DirectComposer
                            editorRef={editorRef}
                            attachRef={attachRef}
                            onSubmitted={noop}
                            onError={noop}
                          />
                        </Profiler>
                      </div>
                    </div>
                  </div>
                  {showWorker && (
                    <aside className="flex w-[420px] shrink-0 flex-col border-l">
                      <Profiler id="NativeAgentThread" onRender={makeOnRender("NativeAgentThread")}>
                        <NativeAgentThread
                          embedded
                          agent={workerAgent}
                          environmentId="env-1"
                        />
                      </Profiler>
                    </aside>
                  )}
                </div>
              </ThreadConversationProvider>
            </LocalNavigationContext.Provider>
          </TooltipProvider>
        </PreferencesProvider>
      </TotStoreContext.Provider>
    </Profiler>
  );
}

Object.assign(window, {
  auditHarness: {
    resetMetrics,
    getSnapshot: () => ({
      profilers: Object.fromEntries(metrics.entries()),
      components: Object.fromEntries(
        [...componentRenders.entries()]
          .sort((a, b) => b[1].renders - a[1].renders)
          .slice(0, 30)
          .map(([k, v]) => [k, { renders: v.renders, durationMs: Number(v.durationMs.toFixed(2)) }]),
      ),
      fanout: {
        ...fanout,
        bySource: {
          main: Object.fromEntries([...subscriberSources.main.entries()].sort((a, b) => b[1] - a[1])),
          worker: Object.fromEntries([...subscriberSources.worker.entries()].sort((a, b) => b[1] - a[1])),
          tot: Object.fromEntries([...subscriberSources.tot.entries()].sort((a, b) => b[1] - a[1])),
        },
      },
    }),
    pushMainToken,
    pushWorkerToken,
    pushTotStoreUpdate,
    refreshPersonas: () => refreshPersonas(),
    setShowWorker: (v: boolean) => toggleWorkerSurface?.(v),
    selectChannel: (id: string | null) => selectChannelFn?.(id),
  },
});

rootContainer = document.getElementById("root")!;
createRoot(rootContainer).render(<AuditShell />);
