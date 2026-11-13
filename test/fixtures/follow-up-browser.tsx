import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { NativeAgentThread } from "../../web/src/components/native-agent-thread";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { ChatAcceptanceUnknown } from "../../web/src/lib/chat/rpc";
import { ChatSession } from "../../web/src/lib/chat/session";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions";
import { nativeProjection, nativeRun } from "./native-projection";
import "../../web/src/index.css";

localStorage.clear();
const commands: unknown[] = [];
let accept: (() => void) | undefined;
let reject: ((error: Error) => void) | undefined;
const session = new ChatSession(
  "fixture",
  "thread",
  {
    request: (_tag: string, command: unknown) => {
      commands.push(command);
      return new Promise((resolve, fail) => {
        accept = () => resolve({ sequence: 2 });
        reject = fail;
      });
    },
    close() {},
    reset() {},
    subscribe: () => ({ cancel() {}, done: new Promise(() => {}) }),
  } as never,
  localStorage,
);
session.thread.start();
session.thread.receive({
  kind: "snapshot",
  snapshotSequence: 1,
  projection: nativeProjection({ runs: [nativeRun("active", "thread", "running")] }),
});
session.thread.receive({ kind: "synchronized" });
nativeThreadSessions.get = () => session;
nativeThreadSessions.retain = () => () => {};
Object.assign(window, {
  fixture: {
    commands,
    accept: () => accept?.(),
    reject: (unknown: boolean) =>
      reject?.(unknown ? new ChatAcceptanceUnknown() : new Error("Provider rejected message")),
    offline: () => session.thread.offline(),
  },
});
const store = new TotStore();
store.refresh = async () => {};
const shellState = {
  ...store.getState(),
  meta: { selection: null, discovery: null, workSummary: { items: [] } },
};
store.getState = () => shellState as unknown as ReturnType<TotStore["getState"]>;
function Fixture() {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [error, setError] = useState("");
  return (
    <TotStoreContext.Provider value={store}>
      <PreferencesProvider saved={{ theme: "dark" }}>
        <TooltipProvider>
          <main className="flex h-dvh min-w-0 flex-col md:flex-row">
            <section className="flex min-h-0 flex-1 flex-col justify-end p-4">
              <output role="alert">{error}</output>
              <ThreadConversationProvider session={session}>
                <DirectComposer
                  editorRef={editorRef}
                  attachRef={attachRef}
                  onSubmitted={() => {}}
                  onError={setError}
                />
              </ThreadConversationProvider>
            </section>
            <NativeAgentThread
              embedded
              environmentId="fixture"
              agent={
                {
                  threadId: "thread",
                  title: "Improve follow-up delivery",
                  projectTitle: "Tot",
                  model: "Fixture model",
                  driverKind: "codex",
                  status: "running",
                } as never
              }
            />
          </main>
        </TooltipProvider>
      </PreferencesProvider>
    </TotStoreContext.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
