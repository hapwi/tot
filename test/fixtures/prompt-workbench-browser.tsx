import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { WorkSummary, TasksMenu } from "../../web/src/components/work-summary";
import { WorkingCard } from "../../web/src/components/chat/working-indicator";
import { BackgroundActivityCards } from "../../web/src/components/chat/background-activity";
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
const rpc = {
  request: async (tag: string) => {
    if (tag === "attachments.createUploadUrl") return {attachmentId:"fixture-image", relativeUrl:"/api/fixture-upload", expiresAt:Date.now()+60000};
    if (tag === "assets.createUrl") return {relativeUrl:"/api/fixture-image.png", expiresAt:Date.now()+60000};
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
      projects: [],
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
  const active = new URLSearchParams(location.search).has("active");
  return (
    <div className="tot-viewport flex bg-background">
      <main className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col">
        <header className="tot-shell-header absolute inset-x-0 top-[var(--tot-safe-top)] flex items-start justify-end gap-2 px-3 pt-2.5">
          <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-2">
            <Companion className="size-9" motion={false} />
            <span className="text-sm font-medium">Tot</span>
          </div>
          <button className="size-7" data-chat-header-control>Settings</button>
        </header>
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
        <div className="tot-composer-dock absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-6">
          <div className="tot-composer-shell mx-auto flex w-full max-w-[46rem] flex-col gap-2">
            <WorkSummary>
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
                animate={false}
                name="Tot"
                awaiting={false}
                mood="working"
              />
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
      <WorkbenchPanel state={{open:true, activeId:"launcher", surfaces:[{id:"launcher",kind:"launcher"}], recent:["launcher"], maximized:false, width:520}} dispatch={() => {}} overlay={false} narrow={false} composerInset={0} composerHidden={false} add={{open:()=>{}, newBrowser:()=>{},desktop:false,connected:true,filesReason:null}} renderSurface={() => <p>Fixture work area</p>} onCloseSurface={()=>{}} onReturnToComposer={()=>{}} />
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
