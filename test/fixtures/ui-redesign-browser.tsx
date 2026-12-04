import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DirectTimeline } from "../../web/src/components/chat/timeline";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { WorkSummary } from "../../web/src/components/work-summary";
import { WorkingCard } from "../../web/src/components/chat/working-indicator";
import {
  BackgroundActivity,
  BackgroundActivityCards,
} from "../../web/src/components/chat/background-activity";
import { LocalNavigationContext } from "../../web/src/lib/local-navigation";
import { Companion } from "../../web/src/components/companion";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { nativeProjection, nativeRun } from "../fixtures/native-projection.ts";
import "../../web/src/index.css";

const projection = () =>
  nativeProjection({
    runs: new URLSearchParams(location.search).has("active")
      ? [nativeRun("run", "thread", "running")]
      : [],
  });
let receive: ((value: unknown) => void) | undefined;
let endStream: (() => void) | undefined;
let connected = true;
const rpc = {
  isConnected: () => connected,
  checkConnection: async () => connected,
  request: async (tag: string) => {
    if (tag === "attachments.createUploadUrl")
      return {
        attachmentId: "fixture-image",
        relativeUrl: "/api/fixture-upload",
        expiresAt: Date.now() + 60000,
      };
    if (tag === "assets.createUrl")
      return { relativeUrl: "/api/fixture-image.png", expiresAt: Date.now() + 60000 };
    if (tag === "orchestration.getThreadProjection") return projection();
    throw Error(`Unexpected fixture RPC ${tag}`);
  },
  subscribe: (_tag: string, _input: unknown, item: (value: unknown) => void) => {
    receive = item;
    if (!new URLSearchParams(location.search).has("cold"))
      queueMicrotask(() => {
        item({ kind: "snapshot", snapshotSequence: 42, projection: projection() });
        item({ kind: "synchronized" });
      });
    const done = new Promise<void>((resolve) => {
      endStream = resolve;
    });
    return { done, cancel() {} };
  },
  reset() {},
  close() {},
};
const session = new ChatSession("fixture", "thread", rpc as never, localStorage);
session.thread.start();
Object.assign(window, {
  connectionFixture: {
    snapshot: () => receive?.({ kind: "snapshot", snapshotSequence: 42, projection: projection() }),
    history: () => {
      const visibleTurnItems = Array.from({ length: 30 }, (_, position) => {
        const id = `history-${position}`;
        return {
          position,
          sourceThreadId: "thread",
          sourceItemId: id,
          visibility: "local",
          item: {
            id,
            messageId: id,
            threadId: "thread",
            runId: "run",
            type: "user_message",
            text: `Scrolling thread message ${position}`,
          },
        };
      }) as ReturnType<typeof nativeProjection>["visibleTurnItems"];
      receive?.({
        kind: "snapshot",
        snapshotSequence: 43,
        projection: { ...projection(), visibleTurnItems },
      });
      receive?.({ kind: "synchronized" });
    },
    synchronized: () => receive?.({ kind: "synchronized" }),
    offline: () => {
      connected = false;
      endStream?.();
    },
  },
});
const shell = new TotStore();
const activity = new URLSearchParams(location.search).has("activity");
const projectOnly = new URLSearchParams(location.search).has("project-only");
const personaView = new URLSearchParams(location.search).has("persona");
const orbs = new URLSearchParams(location.search).has("orbs");
if (activity) {
  Object.assign(shell.getState(), {
    agents: {
      agents: Array.from({ length: projectOnly ? 0 : 4 }, (_, i) => ({
        environmentId: personaView && i < 2 ? "fixture" : "worker-env",
        parentThreadId: personaView && i < 2 ? "persona-thread" : null,
        threadId: `worker-${i}`,
        title: `Project task ${i}`,
        projectId: `project-${i}`,
        projectTitle: `Project ${i}`,
        providerInstanceId: "codex",
        driverKind: "codex",
        model: "fixture-model",
        status: "running",
        ownedByTot: true,
        runId: `run-${i}`,
        startedAt: new Date().toISOString(),
      })),
      paused: [],
      errors: [],
      projectActivity: [],
    },
  });
  const loadAgents = shell.loadAgents;
  shell.loadAgents = async () => {};
  Object.assign(window, { refreshFixtureAgents: loadAgents });
  shell.refresh = async () => {};
}
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    selection: {
      providerTitle: "Codex",
      modelTitle: "GPT-6.1 Terra",
      providerId: "fixture-provider",
      modelId: "fixture-model",
      runtimeMode: "approval-required",
    },
    discovery: {
      providers: [
        {
          providerInstanceId: "fixture-provider",
          driverKind: "codex",
          canRunChildTask: true,
          models: [
            {
              id: "fixture-model",
              label: "GPT-6.1 Terra",
              options: [
                {
                  id: "effort",
                  label: "Reasoning",
                  type: "select",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          ],
        },
      ],
      projects: projectOnly ? [{ id: "tot-project", title: "Tot", faviconPath: "tot.png" }] : [],
    },
    workSummary: {
      items: [
        {
          id: "task",
          title: "Refine Tot composer",
          state: "working",
          project: "Tot",
          updatedAt: new Date().toISOString(),
        },
      ],
    },
  },
});
function Fixture() {
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [error, setError] = useState("");
  const active = new URLSearchParams(location.search).has("active");
  return (
    <div className="tot-viewport flex bg-background">
      <main className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-end gap-2 px-4">
          <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-2">
            <Companion className="size-9" motion={false} />
            <span className="text-sm font-medium">Tot</span>
          </div>
        </header>
        {new URLSearchParams(location.search).has("cold") ? (
          <DirectTimeline composerInset={120} scrollToEndRef={scrollToEndRef} onError={setError} />
        ) : (
          <section
            aria-label="Messages"
            className="mx-auto w-full max-w-[46rem] px-4 pt-8 text-sm leading-relaxed"
          >
            <div className="ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-4 py-2">
              Check which repository and branch I am on.
            </div>
            <p className="mt-5 border-b border-border pb-2 text-xs text-muted-foreground">
              Worked for 15s
            </p>
            <p className="mt-3">This is Tot, your persistent head developer and project lead.</p>
            {orbs && (
              <div aria-label="Orbs" className="h-16 overflow-y-auto" role="region">
                <Companion className="size-5" label="Inline orb" />
                <div className="h-40" />
                <Companion className="size-5" label="Offscreen orb" />
              </div>
            )}
            <ul className="mt-3 list-disc space-y-1 pl-5">
              <li>
                <strong>Repository</strong> Tot
              </li>
              <li>
                <strong>Current branch</strong> <code>fix/composer-redesign</code>
              </li>
              <li>
                <strong>Working tree</strong> Local interface changes ready to inspect.
              </li>
            </ul>
          </section>
        )}
        <div className="tot-composer-dock absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-6">
          <div className="tot-composer-shell tot-composer-stack mx-auto flex w-full max-w-[46rem] flex-col gap-2">
            <WorkSummary>
              {activity ? (
                <BackgroundActivity />
              ) : (
                <>
                  <WorkingCard
                    visible={active}
                    name="Tot"
                    label="Tot is working"
                    attention={false}
                    animate={false}
                    mood="working"
                  />
                  <BackgroundActivityCards
                    rows={
                      active
                        ? [
                            {
                              id: "project:tot",
                              detail: null,
                              title: "Refine composer",
                              label: "Working",
                              project: { id: "tot", title: "Tot" },
                              spinning: true,
                              attention: false,
                              model: "GPT-6.1 Terra",
                              driver: "codex",
                              status: "running",
                            },
                          ]
                        : []
                    }
                  />
                </>
              )}
            </WorkSummary>
            <div className="tot-composer-tray flex min-h-0 flex-col rounded-2xl border bg-card">
              <DirectComposer
                editorRef={editorRef}
                attachRef={attachRef}
                onSubmitted={() => {}}
                onError={setError}
              />
            </div>
          </div>
        </div>
        <output data-error>{error}</output>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider
      saved={{
        theme: new URLSearchParams(location.search).has("light") ? "light" : "dark",
        motion: activity || orbs,
      }}
    >
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          <LocalNavigationContext.Provider
            value={{
              thread: (id, environmentId) =>
                Object.assign(window, { openedThread: { id, environmentId } }),
              preview: async () => {},
              activity: () => {},
              work: () => {},
              refine: () => {},
            }}
          >
            <Fixture />
          </LocalNavigationContext.Provider>
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
