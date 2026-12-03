import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationRequests } from "../../web/src/components/chat/requests-band.tsx";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { BackgroundActivity } from "../../web/src/components/chat/background-activity";
import { TotTurn } from "../../web/src/components/chat/turn";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { LocalNavigationContext } from "../../web/src/lib/local-navigation.ts";
import { nativeProjection, nativeRun } from "../fixtures/native-projection.ts";
import "../../web/src/index.css";

const projectRoom = new URLSearchParams(location.search).has("project-room");

const projection = () =>
  nativeProjection({
    runs: new URLSearchParams(location.search).has("active")
      ? [nativeRun("run", "thread", "running")]
      : projectRoom
        ? [nativeRun("last-run", "thread", "completed")]
        : [],
  });
const rpc = {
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
    queueMicrotask(() => {
      item({ kind: "snapshot", snapshotSequence: 42, projection: projection() });
      item({ kind: "synchronized" });
    });
    return { done: new Promise(() => {}), cancel() {} };
  },
  reset() {},
  close() {},
};
const session = new ChatSession("fixture", "thread", rpc as never, localStorage);
session.thread.start();
const shell = new TotStore();
const projectBot = {
  environmentId: "fixture",
  threadId: "project-bot-thread",
  title: "Calendar Studio",
  projectId: "calendar",
  projectTitle: "Calendar Studio",
  status: "waiting",
  ownedByTot: true,
  parentThreadId: null,
  runId: "project-bot-run",
};
Object.assign(shell.getState(), {
  loaded: true,
  ...(projectRoom
    ? {
        agents: {
          paused: [],
          agents: [
            projectBot,
            {
              ...projectBot,
              threadId: "review-worker",
              parentThreadId: projectBot.threadId,
              runId: "review-run",
              title: "Review notification copy",
              attention: "approval",
            },
            {
              ...projectBot,
              threadId: "test-worker",
              parentThreadId: projectBot.threadId,
              runId: "test-run",
              title: "Test reminders",
              model: "claude-opus-5-5",
              reasoning: { effort: "medium", label: "Medium" },
              status: "running",
            },
          ],
        },
      }
    : {}),
  meta: {
    ...(projectRoom
      ? { coordinator: { promptSuggestion: { runId: "last-run", text: "A suggestion for Tot" } } }
      : {}),
    browserSignIns: new URLSearchParams(location.search).has("sign-in")
      ? [{ id: "fixture-login", origin: "https://sign-in.example", title: "Calendar worker", kind: "password", username: true }]
      : [],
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
      projects: new URLSearchParams(location.search).has("recipients")
        ? [
            { id: "calendar", title: "Calendar Studio", faviconPath: "public/favicon.png" },
            { id: "notes", title: "Notes Studio" },
          ]
        : [],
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
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState("");
  return (
    <div className="tot-viewport flex bg-background">
      <main className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col">
        <header className="absolute inset-x-0 top-[var(--tot-safe-top)] flex items-start justify-end gap-2 px-3 pt-2.5">
          <button className="size-7" data-chat-header-control>
            Settings
          </button>
        </header>
        {new URLSearchParams(location.search).has("recipients") && (
          <div className="mx-auto mt-12 w-full max-w-[46rem] px-8">
            <TotTurn
              mark={{ head: true, lead: false, turn: "calendar", persona: "project-bot-calendar" }}
            >
              <p>Calendar Studio reply</p>
            </TotTurn>
          </div>
        )}
        <div className="tot-composer-dock absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-6">
          <div className="tot-composer-shell mx-auto flex w-full max-w-[46rem] flex-col gap-2">
            {projectRoom && (
              <LocalNavigationContext.Provider
                value={{
                  thread: (threadId, environmentId) => setOpened(`${environmentId}:${threadId}`),
                  preview: async () => {},
                  activity: () => {},
                  work: () => {},
                  refine: () => {},
                }}
              >
                <BackgroundActivity />
              </LocalNavigationContext.Provider>
            )}
            <div className="tot-composer-tray flex min-h-0 flex-col rounded-2xl border bg-card">
              {new URLSearchParams(location.search).has("sign-in") && (
                <ConversationRequests directChat={false} name="Tot" environmentId="fixture"
                  pendingInputs={[]} onChanged={async () => {}} />
              )}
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
        <output hidden data-opened-thread={opened} />
      </main>
      {!projectRoom && (
        <WorkbenchPanel
          state={{
            open: true,
            activeId: "launcher",
            surfaces: [{ id: "launcher", kind: "launcher" }],
            recent: ["launcher"],
            maximized: false,
            width: 520,
          }}
          dispatch={() => {}}
          overlay={false}
          narrow={false}
          composerInset={0}
          composerHidden={false}
          add={{
            open: () => {},
            newBrowser: () => {},
            desktop: false,
            connected: true,
            filesReason: null,
          }}
          renderSurface={() => <p>Fixture work area</p>}
          onCloseSurface={() => {}}
          onReturnToComposer={() => {}}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider
      saved={{
        theme: new URLSearchParams(location.search).has("light") ? "light" : "dark",
        motion: false,
      }}
    >
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          <Fixture />
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
