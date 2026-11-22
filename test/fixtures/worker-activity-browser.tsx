import { createRoot } from "react-dom/client";
import { NativeAgentThread } from "../../web/src/components/native-agent-thread";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { ChatSession } from "../../web/src/lib/chat/session";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions";
import { nativeProjection, nativeRun, nativeThread } from "./native-projection";
import type { ChatRun } from "../../src/chat/contracts";
import type { Agent } from "../../web/src/lib/api";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { initialWorkbench, surfaces, workbenchReducer } from "../../web/src/lib/workbench";
import "../../web/src/index.css";

const session = new ChatSession(
  "fixture",
  "thread",
  {
    close() {},
    reset() {},
    subscribe: () => ({ cancel() {}, done: new Promise(() => {}) }),
  } as never,
  localStorage,
);
let sequence = 0;
let selectedModel = "fixture-model";
function setWorkerModel(model: string) {
  selectedModel = model;
  update("interrupted");
}
function update(status: ChatRun["status"] = "running", type = "", connected = true) {
  session.thread.receive({
    kind: "snapshot",
    snapshotSequence: ++sequence,
    projection: nativeProjection({
      thread: nativeThread("thread", {
        title: "Worker activity fixture",
        modelSelection: { instanceId: "fixture-provider", model: selectedModel },
      }),
      runs: [nativeRun("run", "thread", status)],
      visibleTurnItems: [
        ...(sequence > 1
          ? [
              {
                sourceThreadId: "thread",
                sourceItemId: "reply",
                visibility: "local",
                position: 0,
                item: {
                  id: "reply",
                  threadId: "thread",
                  messageId: "reply",
                  runId: "run",
                  ordinal: 0,
                  type: "assistant_message",
                  status: "completed",
                  text: "I am checking the worker activity.",
                  streaming: false,
                },
              },
            ]
          : []),
        ...(type
          ? [
              {
                sourceThreadId: "thread",
                sourceItemId: "item",
                visibility: "local",
                position: 0,
                item: {
                  id: "item",
                  threadId: "thread",
                  runId: "run",
                  ordinal: 1,
                  type,
                  status: "running",
                  text: "PRIVATE REASONING",
                  ...(type === "command_execution"
                    ? {
                        input: `/usr/bin/zsh -lc "rg -n 'AdminDialogCallout' ${"components/admin/payments/".repeat(24)}historical-card.tsx"`,
                      }
                    : {}),
                },
              },
            ]
          : []),
      ] as never,
    }),
  });
  if (connected) session.thread.receive({ kind: "synchronized" });
}
session.thread.start();
update();
nativeThreadSessions.get = () => session;
nativeThreadSessions.retain = () => () => {};
Object.assign(window, { fixture: { update, setWorkerModel } });
const store = new TotStore();
const shell = {
  ...store.getState(),
  meta: {
    selection: null,
    discovery: null,
    workSummary: { items: [] },
    coordinator: {
      composerCatalog: {
        environmentId: "fixture",
        providers: [
          {
            providerInstanceId: "fixture-provider",
            driverKind: "codex",
            canRunChildTask: true,
            models: [
              { id: "fixture-model", label: "GPT-6.1 Terra" },
              { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
            ],
          },
        ],
      },
    },
  },
};
store.getState = () => shell as unknown as ReturnType<TotStore["getState"]>;
const agent = {
  threadId: "thread",
  title: "Worker activity fixture",
  projectTitle: "Tot",
  providerInstanceId: "fixture-provider",
  model: "Fixture",
  driverKind: "codex",
  ownedByTot: true,
} as Agent;
const workbench = workbenchReducer(initialWorkbench, {
  type: "open",
  surface: surfaces.agent(agent),
});
const thread = <NativeAgentThread embedded environmentId="fixture" agent={agent} />;
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={store}>
    <PreferencesProvider saved={{ theme: "dark" }}>
      <TooltipProvider>
        <main className="relative flex h-dvh flex-col">
          {new URLSearchParams(location.search).has("workbench") ? (
            <WorkbenchPanel
              state={workbench}
              dispatch={() => {}}
              overlay
              narrow={innerWidth < 640}
              composerInset={0}
              composerHidden={false}
              add={{
                open() {},
                newBrowser() {},
                desktop: true,
                connected: true,
                filesReason: null,
              }}
              renderSurface={() => thread}
              onCloseSurface={() => {}}
              onReturnToComposer={() => {}}
            />
          ) : (
            thread
          )}
        </main>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
