import { useReducer, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { Launcher } from "../../web/src/components/workbench/launcher";
import { BrowserSurfaceView } from "../../web/src/components/workbench/browser-surface";
import { ProjectSurfaceView } from "../../web/src/components/workbench/project-surface";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { Button } from "../../web/src/components/ui/button";
import { AgentTerminalsMenu } from "../../web/src/components/agent-terminals";
import { SettingsIcon, PanelRightOpenIcon } from "../../web/src/components/icons";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import {
  surfaces,
  workbenchReducer,
  initialWorkbench,
  type Surface,
} from "../../web/src/lib/workbench";
import type { Project } from "../../web/src/lib/api";
import { useMediaQuery } from "../../web/src/hooks/use-media-query";
import { mobileWorkbenchQuery } from "../../web/src/lib/workbench";
import type { AgentTerminalState } from "../../src/shared/agent-terminal-summary.ts";
import "../../web/src/index.css";

const params = new URLSearchParams(location.search);
const project = {
  id: "fixture", title: "Demo project", workspaceRoot: "/fixture",
  ...(params.has("live-page-icon") ? { faviconPath: "/fixture/favicon.png" } : {}),
} as Project;
const shell = new TotStore();
Object.assign(window, {
  setAgentTerminals: (terminals: AgentTerminalState) => shell["set"]({ terminals }),
});
Object.assign(shell.getState(), {
  loaded: true,
  meta: { discovery: { projects: [project], providers: [] } },
});
const browserSurface = surfaces.browser("fixture-browser", false, null);
const projectSurface = surfaces.project(project.id, "files");
const initial = [surfaces.launcher(), browserSurface, projectSurface];
const noop = () => {};
function Fixture() {
  const [state, dispatch] = useReducer(workbenchReducer, {
    ...initialWorkbench,
    open: true,
    width: 540,
    surfaces: initial,
    activeId: "launcher",
    recent: ["launcher"],
    maximized: params.has("expanded"),
  });
  const narrow = useMediaQuery(mobileWorkbenchQuery);
  const overlay = state.maximized || narrow;
  const add = {
    open: (surface: Surface) => dispatch({ type: "open", surface }),
    newBrowser: () => dispatch({ type: "open", surface: browserSurface }),
    desktop: true,
    connected: true,
    filesReason: null,
  };
  return (
    <div className="tot-viewport flex overflow-hidden bg-background">
      <main className="relative flex min-w-0 flex-1 overflow-hidden">
        <div className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] flex h-[52px] items-center justify-end gap-1.5 px-3">
            {params.has("agent-terminals") && <div className="pointer-events-auto"><AgentTerminalsMenu /></div>}
            <Button variant="floating" size="floating" aria-label="Conversation settings">
              <SettingsIcon />
            </Button>
            {!state.open && (
              <Button
                variant="floating"
                size="floating"
                aria-label="Show work area"
                onClick={() => dispatch({ type: "open", surface: surfaces.launcher() })}
              >
                <PanelRightOpenIcon />
              </Button>
            )}
          </header>
          <section className="mx-auto w-full max-w-[46rem] px-6 pt-24 text-sm">
            <p className="text-xs text-muted-foreground">Conversation</p>
            <h1 className="mt-3 text-lg font-medium">Keep the work beside the conversation.</h1>
            <p className="mt-3 text-muted-foreground">
              Inspect project files or browse a page while Tot keeps your request in view.
            </p>
          </section>
        </div>
        <WorkbenchPanel
          state={state}
          dispatch={dispatch}
          overlay={overlay}
          narrow={narrow}
          composerInset={0}
          composerHidden={false}
          onToggleComposer={noop}
          add={add}
          renderSurface={(surface) =>
            surface.kind === "launcher" ? (
              <Launcher context={add} />
            ) : surface.kind === "browser" ? (
              <BrowserSurfaceView
                surface={surface}
                onRebind={add.open}
                onClose={noop}
                onCapture={noop}
              />
            ) : surface.kind === "project" ? (
              <ProjectSurfaceView
                surface={surface}
                project={project}
                capabilities={{
                  status: "ready",
                  capabilities: {
                    files: "local-read-only",
                    changes: "local-read-only",
                    pullRequests: true,
                    terminal: "unavailable",
                    preview: "desktop-only",
                    previewAutomation: "not-exposed-by-external-t3",
                    limits: "fixture",
                  },
                }}
                onRetryCapabilities={noop}
                onNavigate={(patch) => dispatch({ type: "navigate", id: surface.id, patch })}
                onReference={noop}
                onOpenFile={noop}
              />
            ) : null
          }
          onCloseSurface={(surface) => dispatch({ type: "close", id: surface.id })}
          onReturnToComposer={noop}
        />
      </main>
    </div>
  );
}
const MiniChatApp = lazy(() => import("../../web/src/app").then(({ App }) => ({ default: App })));
createRoot(document.getElementById("root")!).render(
  location.pathname.endsWith("/mini-chat") ? (
    <Suspense>
      <MiniChatApp />
    </Suspense>
  ) : (
    <TotStoreContext.Provider value={shell}>
      <PreferencesProvider saved={{ theme: params.has("light") ? "light" : "dark", motion: false }}>
        <TooltipProvider>
          <Fixture />
        </TooltipProvider>
      </PreferencesProvider>
    </TotStoreContext.Provider>
  ),
);
