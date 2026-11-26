import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { nativeProjection, nativeRun } from "../fixtures/native-projection.ts";
import "../../web/src/index.css";

const projection = nativeProjection({ runs: [nativeRun("run-1", "thread", "completed")] });
const rpc = {
  request: async (tag: string) => {
    if (tag === "orchestration.getThreadProjection") return projection;
    throw Error(`Unexpected fixture RPC ${tag}`);
  },
  subscribe: (_tag: string, _input: unknown, item: (value: unknown) => void) => {
    queueMicrotask(() => {
      item({ kind: "snapshot", snapshotSequence: 42, projection });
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
const enabled = new URLSearchParams(location.search).get("enabled") !== "0";
const runId = new URLSearchParams(location.search).get("run") ?? "run-1";
const text = new URLSearchParams(location.search).get("text") ?? "Go ahead and implement it.";
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    coordinator: {
      backend: "tot-t3",
      selection: { modelId: "fixture" },
      composerCatalog: { providers: [], projects: [] },
      promptSuggestion: { threadId: "thread", runId, text },
    },
    selection: null,
  },
});
function Fixture() {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <DirectComposer
        editorRef={editorRef}
        attachRef={attachRef}
        onSubmitted={() => {}}
        onError={() => {}}
      />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider saved={{ promptSuggestions: enabled }}>
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          <Fixture />
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
