import { NativeAgentThread } from "../../web/src/components/native-agent-thread";
import { ChatSession } from "../../web/src/lib/chat/session";
import { nativeThreadSessions } from "../../web/src/lib/native-thread-sessions";
import { nativeProjection, nativeRun } from "./native-projection";
import { TasksMenu } from "../../web/src/components/work-summary";
import { setTotTaskContext, rememberTotTask } from "../../web/src/lib/chat/task-references";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { loadWorkbench, workbenchReducer, surfaces } from "../../web/src/lib/workbench";
import { useReducer } from "react";
import { createRoot } from "react-dom/client";
import { MessageTask } from "../../web/src/components/chat/message-extras";
import { TaskDetail } from "../../web/src/components/task-detail";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { LocalNavigationContext } from "../../web/src/lib/local-navigation";
import type { WorkSummaryItem } from "../../web/src/lib/api";
import "../../web/src/index.css";
const finished = new URLSearchParams(location.search).get("state") === "done";
const task: WorkSummaryItem = {
  id: "task",
  title: "Ship the ready changes",
  state: finished ? "done" : "working",
  label: finished ? "Done" : "Working",
  project: "Fixture",
  projectId: null,
  reason: null,
  next: null,
  progress: null,
  asked: "Ship the ready changes",
  updatedAt: new Date().toISOString(),
  threadId: null,
  workIds: [],
  chatRuns: ["run"],
  followUps: 0,
  threads: [
    {
      threadId: "thread",
      environmentId: "fixture",
      title: "Fixture worker",
      status: finished ? "completed" : "running",
      link: "",
      provider: null,
      model: null,
    },
  ],
  pullRequests: [],
  shipments: [],
  remaining: new URLSearchParams(location.search).has("structured")
    ? [
        { title: "Repository or branch changed", gate: "cleanup" },
        { title: "Confirm the result", gate: "check" },
      ]
    : ["Repository or branch changed"],
};
const store = new TotStore();
const shell = {
  ...store.getState(),
  meta: { selection: null, discovery: null, workSummary: { items: [task] } },
};
store.getState = () => shell as ReturnType<TotStore["getState"]>;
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
session.thread.receive({
  kind: "snapshot",
  snapshotSequence: 1,
  projection: nativeProjection({
    runs: [nativeRun("run", "thread", finished ? "completed" : "running")],
  }),
});
session.thread.receive({ kind: "synchronized" });
nativeThreadSessions.get = () => session;
nativeThreadSessions.retain = () => () => {};
const reference = {
  taskId: task.id,
  title: task.title,
  workIds: [],
  threadIds: ["thread"],
  projectId: null,
  project: "Fixture",
};
rememberTotTask({ id: "reply", runId: "run", role: "assistant", text: "A worker update" });
setTotTaskContext([
  { reference, status: task.state, working: !finished, label: task.label, runs: ["run"] },
]);
function Fixture() {
  const [bench, dispatch] = useReducer(workbenchReducer, loadWorkbench("fixture:workbench"));
  return (
    <TotStoreContext.Provider value={store}>
      <PreferencesProvider saved={{ theme: "dark" }}>
        <TooltipProvider>
          <LocalNavigationContext.Provider
            value={
              {
                work: () => dispatch({ type: "open", surface: surfaces.work(task.id) }),
                thread: (
                  _id: string,
                  _env: string | null,
                  agent?: Parameters<typeof surfaces.agent>[0],
                ) => dispatch({ type: "open", surface: surfaces.agent(agent!) }),
              } as never
            }
          >
            <main className="relative flex h-dvh flex-col">
              <TasksMenu />
              <MessageTask
                item={
                  {
                    id: "reply",
                    messageId: "reply",
                    runId: "run",
                    type: "assistant_message",
                  } as never
                }
                text={
                  "A worker update <tot-task-reference>" +
                  JSON.stringify(reference) +
                  "</tot-task-reference>"
                }
              />
              <WorkbenchPanel
                state={bench}
                dispatch={dispatch}
                overlay={innerWidth < 640}
                narrow={innerWidth < 640}
                composerInset={0}
                composerHidden={false}
                add={{} as never}
                renderSurface={(surface) =>
                  surface.kind === "agent" ? (
                    <NativeAgentThread embedded environmentId="fixture" agent={surface.agent} />
                  ) : (
                    <TaskDetail task={task} />
                  )
                }
                onCloseSurface={(s) => dispatch({ type: "close", id: s.id })}
                onReturnToComposer={() => {}}
              />
            </main>
          </LocalNavigationContext.Provider>
        </TooltipProvider>
      </PreferencesProvider>
    </TotStoreContext.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
