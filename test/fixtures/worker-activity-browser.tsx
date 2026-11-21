import { createRoot } from "react-dom/client";
import { NativeAgentThread } from "../../web/src/components/native-agent-thread";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { ChatSession } from "../../web/src/lib/chat/session";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions";
import { nativeProjection, nativeRun, nativeThread } from "./native-projection";
import type { ChatRun } from "../../src/chat/contracts";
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
function update(status: ChatRun["status"] = "running", type = "", connected = true) {
  session.thread.receive({
    kind: "snapshot",
    snapshotSequence: ++sequence,
    projection: nativeProjection({
      thread: nativeThread("thread", { title: "Worker activity fixture" }),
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
Object.assign(window, { fixture: { update } });
const store = new TotStore();
const shell = {
  ...store.getState(),
  meta: { selection: null, discovery: null, workSummary: { items: [] } },
};
store.getState = () => shell as unknown as ReturnType<TotStore["getState"]>;
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={store}>
    <PreferencesProvider saved={{ theme: "dark" }}>
      <TooltipProvider>
        <main className="flex h-dvh flex-col">
          <NativeAgentThread
            embedded
            environmentId="fixture"
            agent={
              {
                threadId: "thread",
                title: "Worker activity fixture",
                projectTitle: "Tot",
                model: "Fixture",
                driverKind: "codex",
              } as never
            }
          />
        </main>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
