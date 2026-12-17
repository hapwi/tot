import { ChannelNavigation } from "@/components/chat/channel-navigation";
import { ProjectChannel } from "@/components/chat/project-channel";
import { recordProjectVisit, usePersonas } from "@/lib/act-as";
import { PanelLeft } from "@/components/icons";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { AgentTerminalsMenu } from "@/components/agent-terminals";
import { PanelLoadBoundary } from "@/components/panel-load-boundary";
import { UsageDialog } from "@/components/usage";
import { ChartLineIcon, CircleAlertIcon, RefreshCwIcon } from "@/components/icons";
import { useTaskDetail } from "@/components/work-summary";
import { usePushNavigation } from "@/hooks/use-push-navigation";
import { usePushFocus } from "@/hooks/use-push-focus";
import { ProjectChangesMenu } from "@/components/workbench/project-changes-menu";
import { DirectChatProvider, useDirectChat } from "@/components/chat/chat-context";
import { closeSimulatorSession, simulatorSessionKey, useSimulatorState } from "@/hooks/use-simulator-state";
import {
  useSharedBrowsers,
  useSharedBrowserState,
} from "@/components/workbench/shared-browser-context";
import { DirectTimeline } from "@/components/chat/timeline";
import { DirectComposer } from "@/components/chat/composer";
import { ConversationRequests } from "@/components/chat/requests-band";
import { WorkSummary } from "@/components/work-summary";
import { BackgroundActivity } from "@/components/chat/background-activity";
import { canUseNativeClient, machineStorageKey } from "@/lib/machines";
import {
  Component,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ContextType,
  type Dispatch,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { LayoutGridIcon, XIcon } from "@/components/icons";

import { getJson, type Agent, type ChatMessage, type Project } from "@/lib/api";
import {
  activeSurface,
  loadWorkbench,
  saveWorkbench,
  surfaces,
  workbenchReducer,
  visibleWorkbench,
  mobileWorkbenchQuery,
  type Surface,
  type WorkbenchState,
  type WorkbenchAction,
} from "@/lib/workbench";
import { useCreateTotStore } from "@/hooks/use-tot-state";
import { useAgentsPolling } from "@/hooks/use-agents";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { TotStoreContext, useTotStore } from "@/state/tot-store";
import {
  useConnected,
  useDiscoveryProjects,
  useLoaded,
  usePendingInputs,
  useSavedPreferences,
  useShellFrame,
  useStateError,
  useStoreSelector,
  useTotWorking,
  useWork,
  useWorkSignature,
} from "@/state/selectors";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useVisualViewport } from "@/hooks/use-visual-viewport";
import { useWorkbenchCapabilities } from "@/hooks/use-workbench-capabilities";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentThreadView } from "@/components/agent-thread";
import { MiniChatPortals } from "@/lib/mini-chat-portals";
import { MiniChatHeader } from "@/components/mini-chat-header";
import { HeaderMotion } from "@/components/header-motion";
import { SettingsButton } from "@/components/settings-menu";
import { Composer, type ReplyTarget } from "@/components/composer";
import { Conversation } from "@/components/conversation";
import { excerpt } from "@/lib/excerpt";
import { CatchUp } from "@/components/task-outcome";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import { Routines } from "@/components/routines";
import { PreferencesProvider, usePreferences } from "@/components/preferences";
import { SettingsDialog, type SettingsTab } from "@/components/settings-dialog";
import { ProviderUpdateNotice } from "@/components/provider-updates";
import { DesktopUpdateButton } from "@/components/desktop-updates";
import { ConversationStart, Welcome } from "@/components/welcome";
import { closePendingBrowsers } from "@/components/workbench/browser-opening";
import { desktopBridge, isMiniChatShortcut } from "@/lib/workbench-bridge";
import { Launcher } from "@/components/workbench/launcher";
import { CoordinatorActivity } from "@/components/workbench/coordinator-activity";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { createThreadNavigation } from "@/lib/work-area-client";
import { knownThreadAgent } from "@/lib/native-thread-agent";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { useWorkAreaActions, surfaceForTarget } from "@/components/workbench/use-work-area-actions";
import { useOpenedPreviews } from "@/components/workbench/use-opened-previews";
import type { AddContext } from "@/lib/workbench";
import { desktopAvailable, runDesktop } from "@/state/desktop-store";
import { requestAddMenu } from "@/state/ui-store";
import { WorkAssignment } from "@/components/workbench/work-assignment";
import { WorkbenchPanel } from "@/components/workbench/workbench-panel";
import { cn } from "@/lib/utils";
import {
  isComposerOverlay,
  referenceEvents,
  useComposerOverlayGuest,
  useComposerOverlayHost,
  OVERLAY_OPEN_EVENT,
  type OverlayOpenRequest,
} from "@/lib/composer-overlay";

const BrowserSurfaceView = lazy(() =>
  import("@/components/workbench/browser-surface").then((module) => ({
    default: module.BrowserSurfaceView,
  })),
);

const FileSurfaceView = lazy(() =>
  import("@/components/workbench/project-files").then((module) => ({
    default: module.FileSurfaceView,
  })),
);
const SimulatorSurfaceView = lazy(() =>
  import("@/components/workbench/simulator-surface").then((module) => ({
    default: module.SimulatorSurfaceView,
  })),
);

const ProjectSurfaceView = lazy(() =>
  import("@/components/workbench/project-surface").then((module) => ({
    default: module.ProjectSurfaceView,
  })),
);

/** This document is the native composer overlay above a browser page, not the main window. */
const composerOverlayMode = isComposerOverlay();
if (composerOverlayMode) document.documentElement.dataset.totComposerOverlay = "";

export function App() {
  const store = useCreateTotStore();
  return (
    <TotStoreContext.Provider value={store}>
      <StartupBoundary>
        <AppGate />
        {!composerOverlayMode && <FleetUpdateStatus />}
      </StartupBoundary>
    </TotStoreContext.Provider>
  );
}

function FleetUpdateStatus() {
  const store = useTotStore();
  const status = useStoreSelector((state) => {
    const phase = state.hostUpdate?.request?.phase;
    if (phase === "completed") return "restore";
    if (phase && (phase === "installing" || !state.live)) return "update";
    return null;
  });
  if (!status) return null;
  return (
    <div className="pointer-events-none fixed inset-x-4 top-16 z-40 flex justify-center">
      <div className="tot-card pointer-events-auto flex max-w-sm items-center gap-3 px-3.5 py-2 text-sm shadow-(--tot-shadow-popover)">
        <span role="status">
          {status === "restore" ? "Restoring your conversation" : "Updating your Tot host"}
        </span>
        {status === "restore" && (
          <button
            type="button"
            className="text-xs text-muted-foreground underline"
            onClick={() => store.start()}
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

function AppGate() {
  const loaded = useLoaded();
  const error = useStateError();
  const preferences = useSavedPreferences();

  if (!loaded) {
    // The overlay stays transparent until it can show the composer.
    if (composerOverlayMode) return null;
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        {error ? (
          <StartupFailure error={error} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Opening Tot…
          </p>
        )}
      </div>
    );
  }

  return (
    <PreferencesProvider saved={preferences}>
      <TooltipProvider delayDuration={400}>
        <Shell />
      </TooltipProvider>
    </PreferencesProvider>
  );
}

class StartupBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (composerOverlayMode) return null;
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        <StartupFailure error="The interface stopped unexpectedly. Your conversation is saved on the host." />
      </div>
    );
  }
}

/** Tot could not load: say so plainly, give the one next step, keep the raw cause secondary. */
function StartupFailure({ error }: { error: string }) {
  // The host serves theme-init.js; when it is unreachable, follow the system theme here so the
  // message does not render light-mode text on the dark boot background.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.style.colorScheme) return;
    root.classList.toggle("dark", matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  return (
    <div role="alert" className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <CircleAlertIcon className="size-5" />
      </span>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-base font-medium">Tot couldn’t load</h1>
        <p className="text-sm text-muted-foreground">
          Make sure the Tot service is running, then reload.
        </p>
      </div>
      <Button size="sm" onClick={() => window.location.reload()}>
        <RefreshCwIcon data-icon="inline-start" />
        Reload
      </Button>
      <p className="max-w-full rounded-lg bg-muted/60 px-3 py-2 text-left font-mono text-ui-xs break-words text-muted-foreground">
        {error}
      </p>
    </div>
  );
}

/** Inserts text at the composer caret through the native setter, so the draft saves as if typed. */
function insertIntoComposer(input: HTMLTextAreaElement | null, text: string, replace = false) {
  if (!input) {
    window.dispatchEvent(new CustomEvent("tot-composer-insert", { detail: { text, replace } }));
    return;
  }
  const start = replace ? 0 : input.selectionStart,
    end = replace ? input.value.length : input.selectionEnd;
  const before = input.value.slice(0, start);
  const spaced = !replace && before && !/\s$/.test(before) ? ` ${text}` : text;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
    input,
    before + spaced + input.value.slice(end),
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  const caret = start + spaced.length;
  input.setSelectionRange(caret, caret);
}

function useComposerPrompt(insert: (text: string) => void) {
  const receive = useStableCallback((event: Event) => {
    const text = (event as CustomEvent<unknown>).detail;
    if (typeof text === "string" && text.trim()) insert(text);
  });
  useEffect(() => {
    window.addEventListener("tot-compose", receive);
    return () => window.removeEventListener("tot-compose", receive);
  }, [receive]);
}

function useReplyTarget(showComposer: () => void) {
  const store = useTotStore();
  // A reply target persists like the draft, independently of its text and files.
  const REPLY_KEY = machineStorageKey("tot:replyTo");
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(REPLY_KEY) ?? "null");
    } catch {
      return null;
    }
  });
  const chooseReply = useCallback(
    (next: ReplyTarget | null) => {
      setReplyTo(next);
      if (next) localStorage.setItem(REPLY_KEY, JSON.stringify(next));
      else localStorage.removeItem(REPLY_KEY);
    },
    [REPLY_KEY],
  );
  const reply = useStableCallback((message: ChatMessage, kind: "message" | "group" = "message") => {
    const source =
      kind === "group"
        ? (store.getState().messageById.get(message.work_id ?? "") ?? message)
        : message;
    const next: ReplyTarget = {
      id: message.id,
      text: excerpt(source).slice(0, 240),
      kind,
      workId: message.work_id ?? undefined,
    };
    chooseReply(next);
    showComposer();
  });
  useEffect(() => {
    const refine = (event: Event) => {
      const { workId, title } = (event as CustomEvent).detail;
      chooseReply({ id: workId, text: title, goalWorkId: workId });
      showComposer();
    };
    window.addEventListener("tot-refine-goal", refine);
    return () => window.removeEventListener("tot-refine-goal", refine);
  }, [chooseReply, showComposer]);
  const clearReply = useCallback(() => chooseReply(null), [chooseReply]);
  return { replyTo, reply, clearReply };
}

// The activity row's height (h-8) plus the dock's gap (gap-2) above the composer.
const ACTIVITY_RESERVE = 40;

function useComposerInset(
  composerOverlay: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  floating = false,
) {
  const [composerInset, setComposerInset] = useState(0);
  // T3 ChatView measures the overlay; the timeline and a covering work area reserve its footprint.
  // Committing synchronously keeps both in the same frame as the composer's new geometry. An empty
  // activity row is hidden but its space stays reserved, so cards arriving or leaving never move
  // the conversation.
  useLayoutEffect(() => {
    const node = composerOverlay.current;
    if (!enabled || !node) return;
    const measure = (height: number) => {
      const row = node.querySelector('[data-slot="composer-activity-row"]');
      const reserve = row && row.childElementCount === 0 ? ACTIVITY_RESERVE : 0;
      setComposerInset(Math.ceil(height) + reserve);
    };
    let frame = 0;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0]?.blockSize ?? entries[0]?.contentRect.height ?? 0;
      if (!floating) {
        flushSync(() => measure(box));
        return;
      }
      // The PiP guest also observes the panel. Apply timeline padding outside
      // that delivery pass so it can't force nested layout.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure(box));
    });
    observer.observe(node);
    measure(node.getBoundingClientRect().height);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [composerOverlay, enabled, floating]);
  return composerInset;
}

function useComposerCollapse(covering: boolean) {
  // Only a work area covering the chat hides the composer. It starts collapsed each time the work
  // area covers the chat and stays as the user leaves it while tabs come and go: Tot opening or
  // switching pages while it works must not fold the composer away under the user's cursor.
  const [open, setOpen] = useState(false);
  if (!covering && open) setOpen(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  return { collapsed: covering && !open, toggle };
}

function useShellNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.dispatchEvent(new CustomEvent("tot-ui-notice", { detail: message }));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 12000);
    return () => clearTimeout(timer);
  }, [notice]);

  // OAuth returns with ?connectionError=… on failure; show it once, then clean the URL.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.has("connectionError")) setNotice(params.get("connectionError"));
    if (location.search) {
      const keep = new URLSearchParams();
      if (composerOverlayMode) keep.set("tot-composer-overlay", "1");
      if (params.get("defaultStyle") === "1") keep.set("defaultStyle", "1");
      history.replaceState(null, "", keep.size ? `/?${keep}` : "/");
    }
  }, []);

  return { notice, setNotice, showNotice };
}

function useShellShortcuts(
  benchRef: RefObject<WorkbenchState>,
  dispatch: Dispatch<WorkbenchAction>,
  composerRef: RefObject<HTMLTextAreaElement | null>,
) {
  // Mod+B (and the older Mod+J) shows or hides the work area.
  useEffect(() => {
    const shortcut = (event: Event) => {
      if ((event as CustomEvent).detail === "work-area.toggle") {
        dispatch({ type: benchRef.current.open ? "hide" : "show" });
      }
    };
    window.addEventListener("tot-shell-shortcut", shortcut);
    return () => window.removeEventListener("tot-shell-shortcut", shortcut);
  }, [benchRef, dispatch]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const now = benchRef.current;
      // Mod+B toggles the work area from anywhere, including while typing; Mod+J does so outside fields.
      const typing = Boolean(
        (event.target as HTMLElement | null)?.closest(
          'input, textarea, select, [contenteditable="true"]',
        ),
      );
      if (((key === "j" && !typing) || key === "b") && !event.shiftKey) {
        event.preventDefault();
        if (now.open) {
          dispatch({ type: "hide" });
          composerRef.current?.focus({ preventScroll: true });
        } else dispatch({ type: "show" });
      } else if (key === "t" && event.shiftKey) {
        // Not while typing: the composer and every field keep their own shortcuts.
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
        event.preventDefault();
        if (now.open) requestAddMenu();
        else dispatch({ type: "show" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [benchRef, dispatch, composerRef]);
}

// Mod+W closes the work area's active tab, and once none is open, the window as usual. A shell that
// forwards the shortcut from its native views (page, floating composer) owns it, so this window's
// keydown never acts twice; on the web only a tab it closed stops the browser's default.
function useWorkbenchTabShortcuts(
  benchRef: RefObject<WorkbenchState>,
  closeSurface: (surface: Surface) => void,
  newBrowser: (projectId: string | null) => void,
  browserAvailable: boolean,
  toggleMiniChat: (repeat?: boolean) => boolean,
) {
  const closeTab = useStableCallback(() => {
    const now = benchRef.current;
    const surface = now.open ? activeSurface(now) : null;
    if (surface) closeSurface(surface);
    return Boolean(surface);
  });
  useEffect(() => {
    const bridge = desktopBridge();
    const forwarded = bridge?.subscribeWorkbenchShortcut?.((shortcut) => {
      if (shortcut === "toggle-mini-chat") toggleMiniChat();
      if (shortcut === "new-browser-tab" && browserAvailable) newBrowser(null);
      if (shortcut === "close-tab" && !closeTab()) void bridge.closeWindow?.().catch(() => {});
    });
    // Claim the fullscreen shortcut before editors or a remote page consume the key.
    const onMiniKey = (event: KeyboardEvent) => {
      if (!isMiniChatShortcut(event) || !toggleMiniChat(event.repeat)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (forwarded || event.shiftKey) return;
      if (key === "t" && browserAvailable) {
        event.preventDefault();
        if (!event.repeat) newBrowser(null);
      } else if (key === "w" && closeTab()) event.preventDefault();
    };
    window.addEventListener("keydown", onMiniKey, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onMiniKey, true);
      window.removeEventListener("keydown", onKey);
      forwarded?.();
    };
  }, [closeTab, newBrowser, browserAvailable, toggleMiniChat]);
}

function useProjectContext(current: Surface | null, projects: Project[]) {
  const lastProject = useRef<{
    projectId: string;
    workspace?: import("@/lib/workbench").ChangeTarget;
  } | null>(null);
  const currentProject = useMemo(() => {
    if (current && "projectId" in current && current.projectId)
      return {
        projectId: current.projectId,
        workspace: "target" in current ? current.target : undefined,
      };
    if (current?.kind === "agent" && current.agent.projectId)
      return {
        projectId: current.agent.projectId,
        workspace: { kind: "thread" as const, threadId: current.agent.threadId },
      };
    return null;
  }, [current]);
  useLayoutEffect(() => {
    if (currentProject) lastProject.current = currentProject;
  }, [currentProject]);
  const projectContext = currentProject ?? lastProject.current;
  const selectedProject = projects.some((project) => project.id === projectContext?.projectId)
    ? projectContext!.projectId
    : projects.length === 1
      ? projects[0].id
      : null;
  const selectedWorkspace =
    projectContext?.projectId === selectedProject ? projectContext?.workspace : undefined;
  return { selectedProject, selectedWorkspace };
}

type ShellSurfaceContext = {
  simulator: ReturnType<typeof useSimulatorState>;
  simulatorVisible: boolean;
  projects: Project[];
  add: AddContext;
  dispatch: Dispatch<WorkbenchAction>;
  closeSurface: (surface: Surface) => void;
  attachRef: RefObject<((files: File[]) => void) | null>;
  name: string;
  showNotice: (message: string) => void;
  openAgent: (agent: Agent) => void;
  open: (surface: Surface) => void;
  capabilities: ReturnType<typeof useWorkbenchCapabilities>["capabilities"];
  refreshCapabilities: () => void;
  returnConversation: () => void;
  openWork: (id: string) => void;
  onReference: (text: string) => void;
};

function ShellSurface({ surface, context }: { surface: Surface; context: ShellSurfaceContext }) {
  const {
    projects,
    add,
    dispatch,
    closeSurface,
    attachRef,
    name,
    showNotice,
    openAgent,
    open,
    capabilities,
    refreshCapabilities,
    returnConversation,
    onReference,
  } = context;
  switch (surface.kind) {
    case "coordinator":
      return <CoordinatorActivity workId={surface.workId} onConversation={returnConversation} />;
    case "routines":
      return (
        <div className="flex h-full min-h-0">
          <Routines
            embedded
            projects={projects}
            onClose={() => dispatch({ type: "close", id: surface.id })}
          />
        </div>
      );
    case "launcher":
      return <Launcher context={add} />;
    case "browser":
      return (
        <BrowserSurfaceView
          surface={surface}
          onRebind={(next) => dispatch({ type: "rebind", id: surface.id, surface: next })}
          onClose={() => closeSurface(surface)}
          onCapture={(file) => attachRef.current?.([file])}
          onOpenTab={open}
        />
      );
    case "simulator":
      return (
        <SimulatorSurfaceView
          state={context.simulator?.state}
          error={context.simulator?.error}
          sessionKey={surface.sessionKey}
          visible={context.simulatorVisible}
          onSelectSession={(key) => dispatch({ type: "rebind", id: surface.id, surface: surfaces.simulator(key) })}
          onCapture={(file) => attachRef.current?.([file])}
        />
      );
    case "file":
      return (
        <FileSurfaceView
          surface={surface}
          project={projects.find((item) => item.id === surface.projectId)}
          onReference={onReference}
          onClose={() => closeSurface(surface)}
        />
      );
    case "work":
      return (
        <WorkSurface
          workId={surface.workId}
          name={name}
          onError={showNotice}
          onOpenAgent={openAgent}
          onOpenProject={(projectId, threadId) =>
            open(
              surfaces.project(
                projectId,
                "changes",
                "",
                null,
                threadId ? { kind: "thread", threadId } : { kind: "checkout" },
              ),
            )
          }
        />
      );
    case "agent":
      return (
        <AgentSurface
          agent={surface.agent}
          onBack={() => dispatch({ type: "close", id: surface.id })}
        />
      );
    case "project":
      return (
        <ProjectSurfaceView
          surface={surface}
          project={projects.find((item) => item.id === surface.projectId)}
          capabilities={capabilities}
          onRetryCapabilities={refreshCapabilities}
          onNavigate={(patch) => dispatch({ type: "navigate", id: surface.id, patch })}
          onOpenFile={(path, target) => open(surfaces.file(surface.projectId, path, target))}
          onReference={onReference}
        />
      );
  }
}

function useShellNavigation(
  open: ShellSurfaceContext["open"],
  openWork: ShellSurfaceContext["openWork"],
  returnConversation: () => void,
  showNotice: ShellSurfaceContext["showNotice"],
) {
  const browsers = useSharedBrowsers();
  const store = useTotStore();
  const navigateThread = useMemo(
    () =>
      createThreadNavigation(
        (target) => {
          if (target.kind === "conversation") returnConversation();
          else if (target.kind !== "preview") open(surfaceForTarget(target));
        },
        (error) => showNotice(error.message),
        (threadId, environmentId) => {
          const state = store.getState();
          const primary = state.meta?.connection?.environmentId;
          const agent = knownThreadAgent(
            threadId,
            environmentId,
            primary,
            state.agents?.agents ?? [],
          );
          if (
            agent?.environmentId &&
            agent.environmentId === state.meta?.coordinator?.session?.environmentId
          )
            nativeThreadSessions.warm(agent.environmentId, threadId);
          return agent;
        },
      ),
    [open, returnConversation, showNotice, store],
  );
  const navigation = useMemo(
    () => ({
      browser: async (url: string) => {
        try {
          const bridge = desktopBridge();
          if (browsers) {
            const tab = await browsers.open(url);
            open(surfaces.browser(browsers.key(tab)));
          } else if (bridge) {
            const snapshot = await bridge.createPreview({ url, activate: true, origin: "user" });
            const tab = snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId);
            if (!tab) throw new Error("Tot's browser did not confirm the new tab.");
            open(surfaces.browser(tab.id, false, tab.projectId));
          } else throw new Error("Tot's browser is not connected. Refresh Tot and try again.");
        } catch (error) {
          showNotice(
            error instanceof Error ? error.message : "Tot's browser could not open the link.",
          );
        }
      },
      preview: async (id: string) => {
        const target = await getJson<{
          projectId: string;
          path: string;
          workspace: { kind: "thread"; threadId: string };
        }>(`/api/workbench/result-preview?id=${encodeURIComponent(id)}`);
        open(surfaces.file(target.projectId, target.path, target.workspace));
      },
      thread: navigateThread,
      activity: (workId: string) => open(surfaces.coordinator(workId)),
      work: openWork,
      changes: (projectId: string, threadId: string) =>
        open(surfaces.project(projectId, "changes", "", null, { kind: "thread", threadId })),
      refine: (workId: string, title: string) => {
        window.dispatchEvent(new CustomEvent("tot-refine-goal", { detail: { workId, title } }));
      },
    }),
    [open, openWork, returnConversation, showNotice, browsers, navigateThread],
  );
  const pushReady = useStoreSelector((state) => state.loaded && state.connected);
  const pushEnvironment = useStoreSelector((state) => state.meta?.connection?.environmentId);
  const workerEnvironments = useStoreSelector((state) => state.meta?.runtime?.environments);
  const pushEnvironments = useMemo(
    () =>
      workerEnvironments?.environments.flatMap((env) =>
        env.environmentId ? [env.environmentId] : [],
      ),
    [workerEnvironments],
  );
  const pushInstance = useStoreSelector((state) => state.meta?.instanceId);
  usePushNavigation(
    pushReady,
    pushEnvironment,
    pushInstance,
    navigation.thread,
    showNotice,
    pushEnvironments,
  );
  usePushFocus(pushReady);
  return navigation;
}

function useShellAddContext(
  current: Surface | null,
  projects: Project[],
  capabilities: ShellSurfaceContext["capabilities"],
  open: ShellSurfaceContext["open"],
  newBrowser: AddContext["newBrowser"],
  connected: boolean,
) {
  const browsers = useSharedBrowsers();
  const filesReason =
    useStoreSelector((state) => (!state.connected ? "Connect to Tot to browse projects." : null)) ??
    (capabilities.status === "ready"
      ? null
      : capabilities.status === "loading"
        ? "Checking what this Tot service can show…"
        : capabilities.reason);
  const { selectedProject, selectedWorkspace } = useProjectContext(current, projects);
  const add = useMemo<AddContext>(
    () => ({
      projectId: selectedProject,
      workspace: selectedWorkspace,
      open: (surface) => open(surface),
      newBrowser,
      desktop: Boolean(browsers) || desktopAvailable(),
      connected,
      filesReason,
    }),
    [open, newBrowser, connected, filesReason, selectedProject, selectedWorkspace, browsers],
  );
  return add;
}

function useWorkbenchTabActions(
  bench: WorkbenchState,
  open: ShellSurfaceContext["open"],
  dispatch: Dispatch<WorkbenchAction>,
  closeSimulator: (surface: Extract<Surface, { kind: "simulator" }>) => void,
) {
  const browsers = useSharedBrowsers();
  const closeSurface = useCallback(
    (surface: Surface) => {
      if (surface.kind === "simulator") {
        closeSimulator(surface);
        return;
      }
      // Closing a browser tab closes the native tab it shows; a new-tab page owns nothing yet.
      if (surface.kind === "browser" && !surface.pending) {
        if (surface.tabId.startsWith("t3:") && browsers) {
          void browsers
            .close(surface.tabId)
            .then(() => dispatch({ type: "close", id: surface.id }))
            .catch((error) => browsers.failed(error));
          return;
        }
        if (!surface.tabId.startsWith("t3:") && desktopBridge()) {
          void runDesktop(async (bridge) => {
            try {
              const snapshot = await bridge.command({ type: "close", tabId: surface.tabId });
              dispatch({ type: "close", id: surface.id });
              return snapshot;
            } catch (error) {
              const state = await bridge.getState().catch(() => null);
              if (state && !state.tabs.some((tab) => tab.id === surface.tabId)) {
                dispatch({ type: "close", id: surface.id });
                return state;
              }
              dispatch({ type: "activate", id: surface.id });
              throw error;
            }
          }, surface.tabId);
          return;
        }
      }
      dispatch({ type: "close", id: surface.id });
    },
    [dispatch, browsers, closeSimulator],
  );
  const newBrowser = useCallback(
    (projectId: string | null) => {
      open(surfaces.browser(`new-${crypto.randomUUID()}`, true, projectId));
    },
    [open],
  );
  useEffect(() => {
    closePendingBrowsers(
      new Set(
        bench.surfaces
          .filter((surface) => surface.kind === "browser" && surface.pending)
          .map((surface) => surface.id),
      ),
      desktopBridge(),
    );
  }, [bench.surfaces]);
  return { closeSurface, newBrowser };
}

function useWorkbenchFrame(narrow: boolean) {
  const WORKBENCH_KEY = machineStorageKey("tot:workbench:v1");
  const [savedBench, dispatch] = useReducer(workbenchReducer, WORKBENCH_KEY, loadWorkbench);
  const mobile = useMediaQuery(mobileWorkbenchQuery);
  const bench = useMemo(() => visibleWorkbench(savedBench, mobile), [savedBench, mobile]);
  useEffect(() => saveWorkbench(WORKBENCH_KEY, savedBench), [WORKBENCH_KEY, savedBench]);
  const overlay = bench.open && (narrow || bench.maximized);
  const current = bench.open ? activeSurface(bench) : null;
  return { bench, savedBench, dispatch, overlay, current, mobile };
}

function Shell() {
  const ownsChat = useStoreSelector(
    (state) =>
      (state.meta?.coordinator?.backend === "tot-t3" ||
        state.meta?.coordinator?.backend === "paused") &&
      Boolean(
        state.meta.coordinator.session?.environmentId && state.meta.coordinator.session.threadId,
      ),
  );
  const directChat = canUseNativeClient() && ownsChat;
  return (
    <DirectChatProvider enabled={directChat}>
      {composerOverlayMode ? (
        <ComposerOverlayShell directChat={directChat} />
      ) : (
        <ShellContent directChat={directChat} />
      )}
    </DirectChatProvider>
  );
}

function ShellContent({ directChat }: { directChat: boolean }) {
  const store = useTotStore();
  const { onboarding } = useShellFrame();
  useVisualViewport();
  const { prefs, animate } = usePreferences();
  const wide = useMediaQuery("(min-width: 1280px)");
  const [railOpen, setRailOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [channel, setChannel] = useState<{ environment: string; id: string } | null>(null);
  const bots = usePersonas();
  const narrow = useMediaQuery("(max-width: 1023px)");
  const { bench, savedBench, dispatch, overlay, current, mobile } = useWorkbenchFrame(narrow);
  const chat = useDirectChat();
  const bot = channel && channel.environment === chat?.environmentId
    ? bots.find(item => item.projectBot && item.id === channel.id)
    : undefined;
  const [heldChannelIds, setHeldChannelIds] = useState<string[]>([]);
  const [workAreaHeld, setWorkAreaHeld] = useState(false);
  const navHandoff = useRef(false);
  const channelEnvironment = chat?.environmentId ?? "";
  useEffect(() => {
    setHeldChannelIds([]);
  }, [channelEnvironment]);
  useEffect(() => {
    if (!bot) return;
    setHeldChannelIds((ids) =>
      ids[0] === bot.id ? ids : [bot.id, ...ids.filter((id) => id !== bot.id)].slice(0, 3),
    );
  }, [bot]);
  useEffect(() => {
    if (bench.open) setWorkAreaHeld(true);
  }, [bench.open]);
  const wasRailOpen = useRef(railOpen);
  useEffect(() => {
    if (wasRailOpen.current && !railOpen) {
      if (!navHandoff.current) {
        document
          .querySelector<HTMLElement>('button[aria-label="Open conversations and activity"]')
          ?.focus({ preventScroll: true });
      }
      navHandoff.current = false;
    }
    wasRailOpen.current = railOpen;
  }, [railOpen]);
  const simulator = useSimulatorState(chat?.thread.rpc ?? null);
  const simulatorVisible = bench.open && current?.kind === "simulator";
  const revealedSimulators = useRef<{ rpc: NonNullable<typeof simulator>["rpc"]; keys: Set<string> }>(null);
  useEffect(() => {
    if (!simulator?.state || !chat) return;
    const sessions = simulator.state.sessions.filter((session) => session.platform === "ios");
    if (revealedSimulators.current?.rpc !== simulator.rpc) {
      revealedSimulators.current = {
        rpc: simulator.rpc,
        keys: new Set(sessions.map(simulatorSessionKey)),
      };
      if (sessions.length) dispatch({ type: "register", surface: surfaces.simulator() });
      return;
    }
    const keys = new Set(sessions.map(simulatorSessionKey));
    const opened = sessions.findLast((session) => !revealedSimulators.current!.keys.has(simulatorSessionKey(session)));
    revealedSimulators.current.keys = keys;
    if (opened) dispatch({ type: "open", surface: surfaces.simulator(simulatorSessionKey(opened)) });
  }, [chat, simulator, dispatch]);
  const browsers = useSharedBrowsers();
  const sharedBrowserState = useSharedBrowserState();
  const revealedBrowsers = useRef(new Set<string>());
  useEffect(() => {
    if (!browsers) return;
    for (const tab of sharedBrowserState.tabs) {
      const key = browsers.key(tab);
      const reveal = `${key}:${tab.revealRequest?.id ?? "opened"}`;
      if (revealedBrowsers.current.has(reveal)) continue;
      revealedBrowsers.current.add(reveal);
      dispatch({ type: tab.reveal ? "open" : "register", surface: surfaces.browser(key) });
    }
  }, [browsers, sharedBrowserState.tabs, dispatch]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("instructions");
  const openProviderSettings = () => {
    setSettingsTab("providers");
    setSettingsOpen(true);
  };
  const composerOverlay = useRef<HTMLDivElement>(null);
  const { collapsed: composerCollapsed, toggle: toggleComposer } = useComposerCollapse(overlay);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  // Over a browser page the composer floats in a native overlay, since the page paints above the DOM.
  const nativeBrowser = deriveShellContentNativeBrowser(current, browsers);
  const composerHost = useComposerOverlayHost(
    overlay,
    composerCollapsed,
    nativeBrowser,
    toggleComposer,
    "workbench",
    attachRef,
  );
  const miniChat = overlay && !composerCollapsed && composerHost.domComposer;
  const projectPane = Boolean(bot && chat && !miniChat);
  const heldBots = heldChannelIds.flatMap((id) => {
    const match =
      bots.find((item) => item.projectBot && item.id === id) ?? (bot?.id === id ? bot : undefined);
    return match ? [match] : [];
  });
  const shownBots =
    bot && !heldBots.some((item) => item.id === bot.id) ? [bot, ...heldBots].slice(0, 3) : heldBots;
  const miniChatExpanded = miniChat && !composerHost.minimized;
  const measureDock = !overlay || miniChatExpanded;
  const measuredInset = useComposerInset(composerOverlay, measureDock, miniChatExpanded);
  const frame = composerHost.frame;
  const reserveNativePage =
    miniChat && nativeBrowser && !composerHost.hostMenuOpen && desktopAvailable();
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null);

  const connected = useConnected();
  const workSignature = useWorkSignature();
  const topicFeed = useStoreSelector((state) => state.topicFeed);
  const harnessPending = useStoreSelector((state) => state.meta?.harnessPending === true);
  useAgentsPolling(connected && !harnessPending, topicFeed, topicFeed ? "" : workSignature);
  const connectionKey = useStoreSelector((state) =>
    connected && !state.meta?.harnessPending && state.meta?.connection
      ? `${state.meta.connection.endpoint}:${state.meta.connection.environmentId ?? ""}`
      : null,
  );
  const { capabilities, refresh: refreshCapabilities } = useWorkbenchCapabilities(connectionKey);
  const name = prefs.nickname.trim() || "Tot";

  const { notice, setNotice, showNotice } = useShellNotice();

  const primaryEnvironmentId = useStoreSelector((state) => state.meta?.connection?.environmentId);
  const open = useCallback(
    (surface: Surface) => {
      dispatch({ type: "open", surface, primaryEnvironmentId });
      if (surface.kind === "project" && primaryEnvironmentId)
        recordProjectVisit({ projectId: surface.projectId, environmentId: primaryEnvironmentId });
    },
    [dispatch, primaryEnvironmentId],
  );
  const returnToComposer = useStableCallback(() => {
    if (composerHost.floating) composerHost.focus();
    else composerRef.current?.focus({ preventScroll: true });
  });

  const preferMini = !mobile && overlay && !composerCollapsed;
  const showContextComposer = useStableCallback(() => {
    if (overlay && !preferMini) dispatch({ type: "hide" });
    returnToComposer();
  });
  const { replyTo, reply, clearReply } = useReplyTarget(showContextComposer);
  const insertContext = useStableCallback((text: string, replace: boolean) => {
    showContextComposer();
    if (composerHost.native) composerHost.insert(text, replace);
    else insertIntoComposer(composerRef.current, text, replace);
  });

  // Leaving the cover (reply, reference, closing the work area) brings the composer back; focus it
  // unless focus is still in the work area, as after the Show composer button.
  const wasCollapsed = useRef(composerCollapsed);
  useEffect(() => {
    if (
      wasCollapsed.current &&
      !composerCollapsed &&
      !document.activeElement?.closest("#workbench")
    )
      returnToComposer();
    wasCollapsed.current = composerCollapsed;
  }, [composerCollapsed, returnToComposer]);

  const benchRef = useRef(bench);
  useEffect(() => {
    benchRef.current = bench;
  }, [bench]);
  useShellShortcuts(benchRef, dispatch, composerRef);
  useEffect(() => {
    if (!directChat) return;
    for (const event of referenceEvents) window.addEventListener(event, showContextComposer);
    return () => {
      for (const event of referenceEvents) window.removeEventListener(event, showContextComposer);
    };
  }, [directChat, showContextComposer]);

  const suggest = useStableCallback((text: string) => insertContext(text, !preferMini));
  useComposerPrompt((text) => {
    setSettingsOpen(false);
    // The native composer receives this event in its own document.
    if (composerHost.native) showContextComposer();
    else requestAnimationFrame(() => suggest(text));
  });
  // One derived activity value drives both the header companion and the chat's working line.
  const working = useTotWorking();
  const projects = useDiscoveryProjects();
  const openWork = useCallback((workId: string) => open(surfaces.work(workId)), [open]);
  const openAgent = useCallback((agent: Agent) => open(surfaces.agent(agent)), [open]);
  const retryMessage = useCallback(
    (id: string) => void store.retryMessage(id).catch((error) => showNotice(error.message)),
    [store, showNotice],
  );
  const closeSimulator = useStableCallback((surface: Extract<Surface, { kind: "simulator" }>) => {
    void closeSimulatorSession(chat?.thread.rpc, simulator?.state, surface.sessionKey)
      .then(() => dispatch({ type: "close", id: surface.id, expected: surface }))
      .catch((error: Error) => showNotice(error.message));
  });
  const { closeSurface, newBrowser } = useWorkbenchTabActions(savedBench, open, dispatch, closeSimulator);
  const onSubmitted = useCallback(() => scrollToEndRef.current?.(animate), [animate]);

  const add = useShellAddContext(current, projects, capabilities, open, newBrowser, connected);
  const miniShortcutEnabled = overlay && !onboarding;
  useEffect(() => {
    const bridge = desktopBridge();
    if (!miniShortcutEnabled || !bridge?.setMiniChatShortcut) return;
    void bridge.setMiniChatShortcut(true).catch(() => {});
    return () => {
      void bridge.setMiniChatShortcut?.(false).catch(() => {});
    };
  }, [miniShortcutEnabled]);
  const focusMini = useRef(false);
  const toggleMiniFromKeyboard = useStableCallback((repeat = false) => {
    if (!miniShortcutEnabled) return false;
    if (repeat) return true;
    focusMini.current = composerCollapsed;
    toggleComposer();
    if (!composerCollapsed)
      document
        .querySelector<HTMLElement>("[data-mini-chat-toggle]")
        ?.focus({ preventScroll: true });
    return true;
  });
  useEffect(() => {
    if (!focusMini.current || composerCollapsed) return;
    if (!miniChat && !composerHost.floating) return;
    focusMini.current = false;
    returnToComposer();
  }, [composerCollapsed, miniChat, composerHost.floating, returnToComposer]);
  useWorkbenchTabShortcuts(benchRef, closeSurface, newBrowser, add.desktop, toggleMiniFromKeyboard);
  const returnConversation = useStableCallback(() => {
    setChannel(null);
    dispatch({ type: "hide" });
    returnToComposer();
  });
  useEffect(() => desktopBridge()?.subscribeWorkbenchShortcut?.((action) => {
    if (action !== "main-chat" && action !== "work-area" && action !== "usage" && action !== "settings") return;
    setUsageOpen(action === "usage");
    setSettingsOpen(action === "settings");
    if (action === "work-area") {
      setDrawerOpen(false);
      dispatch({ type: "show" });
    } else if (action === "main-chat") {
      setDrawerOpen(false);
      returnConversation();
    }
  }), [dispatch, returnConversation]);
  const actionEnvironment = useStoreSelector(
    (state) => `${state.meta?.instanceId}:${state.meta?.connection?.environmentId ?? ""}`,
  );
  useWorkAreaActions(
    bench,
    actionEnvironment,
    open,
    returnConversation,
    showNotice,
    !harnessPending,
  );
  const navigation = useShellNavigation(open, openWork, returnConversation, showNotice);
  useOpenedPreviews(dispatch);
  useOverlayOpens(navigation, showNotice);

  const onReference = useStableCallback((text: string) => insertContext(text, false));
  const surfaceDispatch = dispatch;
  const surfaceContext = useMemo(
    () => ({
      simulator,
      simulatorVisible,
      projects,
      add,
      dispatch: surfaceDispatch,
      closeSurface,
      attachRef,
      name,
      showNotice,
      openAgent,
      open,
      capabilities,
      refreshCapabilities,
      returnConversation,
      openWork,
      onReference,
    }),
    [
      simulator,
      simulatorVisible,
      projects,
      add,
      surfaceDispatch,
      closeSurface,
      name,
      showNotice,
      openAgent,
      open,
      capabilities,
      refreshCapabilities,
      returnConversation,
      openWork,
      onReference,
    ],
  );
  const surfaceBody = useCallback(
    (surface: Surface) => (
      <PanelLoadBoundary key={surface.id} retryView={surface.kind === "browser"}>
        <ShellSurface surface={surface} context={surfaceContext} />
      </PanelLoadBoundary>
    ),
    [surfaceContext],
  );

  const showNavigation = directChat && !onboarding && Boolean(chat);
  const channelNav = showNavigation && <ChannelNavigation name={name} selected={channel?.environment === chat?.environmentId ? channel?.id ?? null : null}
    onSelect={id => {
      if (!wide) navHandoff.current = true;
      dispatch({ type: "hide" });
      setChannel(id && chat ? {environment: chat.environmentId, id} : null);
      setDrawerOpen(false);
      if (!id) returnToComposer();
    }}
    onThreadOpen={() => {
      if (!wide) navHandoff.current = true;
      setDrawerOpen(false);
    }}
    onClose={() => wide ? setRailOpen(false) : setDrawerOpen(false)} />;
  const openNavigation = showNavigation && !(wide && railOpen)
    ? () => (wide ? setRailOpen(true) : setDrawerOpen(true))
    : undefined;
  return (
    <LocalNavigationContext.Provider value={navigation}>
      <div className="tot-viewport flex min-h-0 min-w-0 overflow-hidden bg-background sm:bg-sidebar">
        {showNavigation && (wide ? (
          <aside
            data-tot-channel-nav=""
            aria-hidden={!railOpen || undefined}
            inert={!railOpen || undefined}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              if (document.querySelector('[data-slot="project-context-menu"]')) return;
              event.preventDefault();
              setRailOpen(false);
            }}
            className={cn(
              "h-full shrink-0 overflow-hidden bg-sidebar",
              railOpen ? "w-52 min-w-52 border-r border-sidebar-border" : "w-0 min-w-0",
            )}
          >
            <div className="flex h-full w-52 min-h-0 flex-col">{channelNav}</div>
          </aside>
        ) : (
          <Sheet
            open={drawerOpen}
            onOpenChange={(open) => {
              setDrawerOpen(open);
              if (open || navHandoff.current) {
                navHandoff.current = false;
                return;
              }
              document
                .querySelector<HTMLElement>('button[aria-label="Open conversations and activity"]')
                ?.focus({ preventScroll: true });
            }}
          >
            <SheetContent side="left" aria-describedby={undefined} showCloseButton={false} className="max-w-72 bg-sidebar pt-[var(--tot-safe-top)]">
              <SheetTitle className="sr-only">Conversations and activity</SheetTitle>{channelNav}
            </SheetContent>
          </Sheet>
        ))}
        <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <MiniChatPortals target={miniChatExpanded ? composerHost.panel : null}>
            <div
              ref={composerHost.panel}
              className={
                miniChat
                  ? "tot-mini-chat"
                  : "tot-conversation-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              }
              data-minimized={(miniChat && composerHost.minimized) || undefined}
              role={miniChat ? "region" : undefined}
              aria-label={miniChat ? "Mini chat" : undefined}
              style={
                miniChat
                  ? {
                      left: `calc(${frame.x}px + var(--tot-pane-inset))`,
                      top: `calc(${frame.y}px + var(--tot-pane-inset))`,
                      width: frame.width,
                      height: composerHost.minimized ? undefined : frame.height,
                      maxHeight: composerHost.maxHeight,
                    }
                  : undefined
              }
            >
              {miniChat && (
                <MiniChatHeader
                  name={name}
                  position={frame}
                  minimized={composerHost.minimized}
                  toggleSize={composerHost.toggleSize}
                  move={composerHost.move}
                  close={toggleComposer}
                />
              )}
              {!miniChat && !onboarding && (
                <ShellHeader
                  onNavigation={openNavigation}
                  onOpenChanges={(projectId) => open(surfaces.project(projectId, "changes"))}
                  name={name}
                  working={working}
                  bench={bench}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onOpenUsage={() => setUsageOpen(true)}
                  onOpenProviderSettings={openProviderSettings}
                  onShowWorkArea={() => dispatch({ type: "show" })}
                />
              )}
              {channel && chat && channel.environment === chat.environmentId && !miniChat && !bot ? <section className="m-auto p-4 text-ui"><p>This project channel is unavailable.</p><button className="mt-3 underline" onClick={() => setChannel(null)}>Return to {name}</button></section> : <>
              {chat && !miniChat && shownBots.map((held) => {
                const active = projectPane && bot?.id === held.id;
                return (
                  <div
                    key={chat.environmentId + ":" + held.id}
                    hidden={active ? undefined : true}
                    className={active ? "contents" : undefined}
                    inert={active ? undefined : true}
                  >
                    <ProjectChannel environment={chat.environmentId} bot={held} active={active} />
                  </div>
                );
              })}
              <div hidden={projectPane ? true : undefined} className={projectPane ? undefined : "contents"} inert={projectPane ? true : undefined}>
              <ShellStage
                directChat={directChat}
                covered={overlay && !miniChat}
                miniChatExpanded={miniChatExpanded}
                name={name}
                working={working}
                scrollToEndRef={scrollToEndRef}
                reply={reply}
                retryMessage={retryMessage}
                showNotice={showNotice}
                composerInset={measureDock ? measuredInset : 0}
                suggest={suggest}
                onOpenWork={openWork}
              />
              <ShellComposerDock
                directChat={directChat}
                composerOverlay={composerOverlay}
                collapsed={composerCollapsed}
                compact={miniChat && composerHost.minimized}
                standby={!composerHost.domComposer}
                notice={notice}
                onDismissNotice={() => setNotice(null)}
                name={name}
                showNotice={showNotice}
                composerRef={composerRef}
                attachRef={attachRef}
                onSubmitted={onSubmitted}
                replyTo={replyTo}
                onClearReply={clearReply}
              />
              </div>
              </>}
            </div>
          </MiniChatPortals>
          {(workAreaHeld || bench.open) && !onboarding && (
            <WorkbenchPanel
              state={bench}
              dispatch={dispatch}
              overlay={overlay}
              narrow={narrow}
              composerInset={reserveNativePage ? (composerHost.area?.height ?? 0) - frame.y : 0}
              composerReserved={reserveNativePage}
              composerHidden={composerCollapsed}
              onToggleComposer={overlay ? toggleComposer : undefined}
              add={add}
              renderSurface={surfaceBody}
              onCloseSurface={closeSurface}
              onReturnToComposer={returnToComposer}
              onNavigation={openNavigation}
            />
          )}
        </main>
        {!onboarding && <ProviderUpdateNotice onOpenSettings={openProviderSettings} />}
        <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} />
        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          tab={settingsTab}
          onTabChange={setSettingsTab}
          onError={showNotice}
          refresh={store.refresh}
        />
      </div>
    </LocalNavigationContext.Provider>
  );
}

function WorkSurface({
  workId,
  name,
  onError,
  onOpenAgent,
  onOpenProject,
}: {
  workId: string;
  name: string;
  onError: (message: string) => void;
  onOpenAgent: (agent: Agent) => void;
  onOpenProject: (projectId: string, threadId?: string) => void;
}) {
  const work = useWork(workId);
  const { task, loading, error } = useTaskDetail(workId);
  // Work lives in its project threads; an older link opens the thread that owned it.
  if (task?.threads.length)
    return (
      <section className="flex flex-col gap-2 px-4 py-4" aria-label={task.title}>
        <p className="text-ui text-muted-foreground">This work ran in its project thread.</p>
        <ul className="flex flex-col gap-1">
          {task.threads.map((thread) => (
            <li key={`${thread.environmentId ?? ""}:${thread.threadId}`}>
              <Button
                variant="ghost"
                className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left"
                disabled={!thread.projectId}
                onClick={() => thread.projectId && onOpenProject(thread.projectId, thread.threadId)}
              >
                <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                <span className="text-xs text-muted-foreground">{thread.status}</span>
              </Button>
            </li>
          ))}
        </ul>
      </section>
    );
  if (loading) return <p className="px-4 py-4 text-ui text-muted-foreground">Loading…</p>;
  if (error)
    return (
      <p role="alert" className="px-4 py-4 text-ui text-destructive">
        {error}
      </p>
    );
  if (!work)
    return (
      <p className="px-4 py-4 text-ui text-muted-foreground">
        Open a project thread to see its work.
      </p>
    );
  return (
    <div data-work-area-ready="true" className="h-full min-h-0">
      <WorkAssignment
        work={work}
        name={name}
        onError={onError}
        onOpenAgent={onOpenAgent}
        onOpenProject={onOpenProject}
      />
    </div>
  );
}

function AgentSurface({ agent, onBack }: { agent: Agent; onBack: () => void }) {
  const environmentKey = useStoreSelector(
    (state) => `${state.meta?.connection?.endpoint}:${state.meta?.connection?.environmentId ?? ""}`,
  );
  const environment = useStoreSelector(
    (state) => state.meta?.connection?.environmentId ?? state.meta?.connection?.endpoint,
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <AgentThreadView
        embedded
        key={`${environment}:${agent.environmentId ?? "primary"}:${agent.threadId}`}
        environmentKey={environmentKey}
        agent={agent}
        onBack={onBack}
      />
    </div>
  );
}

function ShellHeader({
  onNavigation,
  name,
  working,
  bench,
  onShowWorkArea,
  onOpenChanges,
  onOpenSettings,
  onOpenUsage,
  onOpenProviderSettings,
}: {
  onNavigation?: () => void;
  name: string;
  working: boolean;
  bench: WorkbenchState;
  onShowWorkArea: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenProviderSettings: () => void;
  onOpenChanges: (projectId: string) => void;
}) {
  const { stage } = useShellFrame();
  // Before T3 connects, projects, routines and the work area have nothing to show; only Settings applies.
  const disconnected = stage === "connect";
  // The Mac desktop window draws its traffic lights over the header's leading edge.
  const macWindowControls = Boolean(desktopBridge()) && /mac/i.test(navigator.platform);
  return (
    <header
      data-chat-header=""
      className={cn(
        "pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] z-10 flex h-[52px] items-center gap-1 px-3",
        macWindowControls && "pl-20",
      )}
    >
      {onNavigation && <Button variant="floating" size="floating" aria-label="Open conversations and activity" onClick={onNavigation}><PanelLeft /></Button>}
      <h1 className="sr-only">Conversation with {name}</h1>
      <span aria-hidden className="tot-chat-header-fade" />
      <div className="pointer-events-none absolute left-[var(--tot-conversation-center,50%)] flex -translate-x-1/2 select-none items-center max-sm:left-12 max-sm:translate-x-0">
        <HeaderCompanion working={working} />
      </div>
      {/* Work buttons first, app controls at the edge; the transient update button grows outward. */}
      <div className="ml-auto flex items-center gap-1.5 max-sm:gap-1">
        <DesktopUpdateButton onOpenProviderSettings={onOpenProviderSettings} />
        {!disconnected && <AgentTerminalsMenu />}
        {!disconnected && <ProjectChangesMenu onOpen={onOpenChanges} />}
        {!disconnected && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="floating"
                size="floating"
                aria-label="Usage and provider limits"
                onClick={onOpenUsage}
              >
                <ChartLineIcon className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Usage and provider limits</TooltipContent>
          </Tooltip>
        )}
        <SettingsButton onOpen={onOpenSettings} />
        {!disconnected && !bench.open && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="floating"
                size="floating"
                onClick={onShowWorkArea}
                aria-label="Show work area"
                aria-controls="workbench"
                aria-expanded={false}
                aria-keyshortcuts="Control+B Meta+B"
              >
                <LayoutGridIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Show work area{" "}
              <kbd className="ml-1 font-sans opacity-70">
                {/mac/i.test(navigator.platform) ? "⌘B" : "Ctrl+B"}
              </kbd>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  );
}

/** Its own component, so mood timers re-render only the companion. */
function HeaderCompanion({ working }: { working: boolean }) {
  const { animate } = usePreferences();
  return <HeaderMotion mood={useCompanionMood(working)} animate={animate} />;
}

function ShellStage({
  directChat,
  covered,
  miniChatExpanded,
  name,
  working,
  scrollToEndRef,
  reply,
  retryMessage,
  showNotice,
  composerInset,
  suggest,
  onOpenWork,
}: {
  directChat: boolean;
  covered: boolean;
  miniChatExpanded: boolean;
  name: string;
  working: boolean;
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>;
  reply: (message: ChatMessage, kind?: "message" | "group") => void;
  retryMessage: (id: string) => void;
  showNotice: (message: string) => void;
  composerInset: number;
  suggest: (text: string) => void;
  onOpenWork: (workId: string) => void;
}) {
  const store = useTotStore();
  const { showWelcome } = useShellFrame();
  return (
    // The full-height timeline can scroll behind the floating dock.
    <div
      data-mini-chat-stage=""
      className={cn("relative flex min-h-0 flex-1 overflow-hidden", covered && "invisible")}
      aria-hidden={covered || undefined}
      inert={covered}
    >
      {directChat ? (
        <DirectTimeline
          emptyState={<ConversationStart name={name} onSuggest={suggest} />}
          composerInset={composerInset}
          openAtLatest={miniChatExpanded}
          scrollToEndRef={scrollToEndRef}
          onError={showNotice}
        />
      ) : showWelcome ? (
        // Reserve the dock's measured footprint so the centered welcome never sits under it.
        <div
          className="flex min-h-0 flex-1 overflow-y-auto"
          style={{ paddingBottom: composerInset }}
        >
          <Welcome
            name={name}
            onError={showNotice}
            onChanged={() => void store.refresh()}
            onSuggest={suggest}
          />
        </div>
      ) : (
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <Conversation
            name={name}
            working={working}
            scrollToEndRef={scrollToEndRef}
            openAtLatest={miniChatExpanded}
            onReply={reply}
            onOpenWork={onOpenWork}
            onRetryMessage={retryMessage}
            composerInset={composerInset}
          />
        </div>
      )}
    </div>
  );
}

function ShellComposerDock({
  directChat,
  composerOverlay,
  collapsed,
  compact = false,
  standby = false,
  notice,
  onDismissNotice,
  name,
  showNotice,
  composerRef,
  attachRef,
  onSubmitted,
  replyTo,
  onClearReply,
}: {
  directChat: boolean;
  composerOverlay: RefObject<HTMLDivElement | null>;
  /** Hidden but mounted, so the draft, attachments, reply target and focus state survive. */
  collapsed: boolean;
  compact?: boolean;
  /** The native overlay owns the composer; this dock stays empty so only one composer writes the draft. */
  standby?: boolean;
  notice: string | null;
  onDismissNotice: () => void;
  name: string;
  showNotice: (message: string) => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  attachRef: RefObject<((files: File[]) => void) | null>;
  onSubmitted: () => void;
  replyTo: ReplyTarget | null;
  onClearReply: () => void;
}) {
  const store = useTotStore();
  const { stage, onboarding } = useShellFrame();
  const environmentId = useStoreSelector(
    (state) => state.meta?.connection?.environmentId ?? "disconnected",
  );
  const pendingInputs = usePendingInputs();
  const onSent = useCallback(() => void store.refresh(), [store]);
  if (standby || onboarding)
    return (
      <div ref={composerOverlay} id="tot-composer-dock" data-chat-composer-overlay hidden inert />
    );
  return (
    // One composer node for every surface: the draft, caret, attachments and reply target never remount.
    <div
      ref={composerOverlay}
      id="tot-composer-dock"
      data-chat-composer-overlay
      inert={collapsed}
      className={cn(
        "tot-composer-dock pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col px-3 pt-2 pb-[max(0.75rem,var(--tot-safe-bottom))] sm:px-6 sm:pb-[max(1.25rem,var(--tot-safe-bottom))]",
        collapsed && "hidden",
      )}
    >
      <div
        data-tot-chat-surface=""
        className="tot-composer-shell tot-composer-stack mx-auto flex min-h-0 w-full max-w-[46rem] flex-col gap-2"
      >
        {stage === "ready" && <CatchUp />}
        <WorkSummary>
          <BackgroundActivity />
        </WorkSummary>
        <div
          className={cn(
            "tot-composer-tray flex min-h-0 flex-col rounded-2xl border bg-card",
            dockTrayHidden(stage, directChat, pendingInputs.length, notice) && "hidden",
          )}
        >
          <ConversationRequests
            directChat={directChat}
            name={name}
            environmentId={environmentId}
            pendingInputs={pendingInputs}
            onChanged={store.refresh}
          />
          {notice && (
            <Alert
              variant="destructive"
              role="alert"
              className="pointer-events-auto max-h-32 min-h-0 overflow-y-auto"
            >
              <AlertDescription>{notice}</AlertDescription>
              <AlertAction>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss"
                  onClick={onDismissNotice}
                >
                  <XIcon />
                </Button>
              </AlertAction>
            </Alert>
          )}
          {/* Keep the draft mounted before connection without presenting a dead control. */}
          <div
            data-mini-chat-input=""
            className={cn("flex shrink-0 flex-col", stage === "connect" && !directChat && "hidden")}
          >
            {directChat ? (
              <DirectComposer
                compact={compact}
                editorRef={composerRef}
                attachRef={attachRef}
                onSubmitted={onSubmitted}
                onError={showNotice}
              />
            ) : (
              <Composer
                compact={compact}
                ref={composerRef}
                attachRef={attachRef}
                name={name}
                onError={showNotice}
                onSent={onSent}
                sendMessage={store.send}
                onSubmitted={onSubmitted}
                replyTo={replyTo}
                onClearReply={onClearReply}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Native pages paint above the DOM, so this transparent guest carries the same mini chat. */
function ComposerOverlayShell({ directChat }: { directChat: boolean }) {
  const { prefs } = usePreferences();
  const name = prefs.nickname.trim() || "Tot";
  const panel = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const store = useTotStore();
  const working = useTotWorking();
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const { notice, setNotice, showNotice } = useShellNotice();
  const focus = useStableCallback(() => composerRef.current?.focus({ preventScroll: true }));
  const { reply, replyTo, clearReply } = useReplyTarget(focus);
  useComposerPrompt((text) => insertIntoComposer(composerRef.current, text));
  const overlay = useComposerOverlayGuest({
    dock: panel,
    onAttach: (files) => attachRef.current?.(files),
    onInsert: (text, replace) => insertIntoComposer(composerRef.current, text, replace),
    onFocus: () => composerRef.current?.focus({ preventScroll: true }),
  });
  const miniChatExpanded = overlay.active && !overlay.minimized && overlay.width > 0;
  const measuredInset = useComposerInset(dock, miniChatExpanded, true);
  if (!overlay.width) return null;
  const minimized = overlay.active && overlay.minimized;
  return (
    <LocalNavigationContext.Provider value={overlay.navigation}>
      <MiniChatPortals target={miniChatExpanded ? panel : null}>
        <div
          ref={panel}
          data-minimized={minimized || undefined}
          className="tot-mini-chat"
          aria-label="Mini chat"
          role="region"
          inert={!overlay.active}
          style={{
            left: `clamp(0px, ${overlay.x}px, calc(100% - ${overlay.width}px))`,
            top: `clamp(0px, ${overlay.y}px, calc(100% - ${overlay.height}px))`,
            width: overlay.width,
            height: minimized ? undefined : overlay.maxHeight,
            maxHeight: overlay.maxHeight,
            visibility: overlay.active ? undefined : "hidden",
          }}
        >
          <MiniChatHeader
            name={name}
            position={overlay}
            minimized={overlay.minimized}
            toggleSize={overlay.toggleSize}
            move={overlay.move}
            close={overlay.close}
          />
          <ShellStage
            directChat={directChat}
            covered={false}
            miniChatExpanded={miniChatExpanded}
            name={name}
            working={working}
            scrollToEndRef={scrollToEndRef}
            reply={reply}
            retryMessage={(id) =>
              void store.retryMessage(id).catch((error) => showNotice(error.message))
            }
            showNotice={showNotice}
            composerInset={miniChatExpanded ? measuredInset : 0}
            suggest={(text) => insertIntoComposer(composerRef.current, text)}
            onOpenWork={overlay.navigation.work}
          />
          {overlay.active && (
            <ShellComposerDock
              directChat={directChat}
              composerOverlay={dock}
              collapsed={false}
              compact={minimized}
              notice={notice}
              onDismissNotice={() => setNotice(null)}
              name={name}
              showNotice={showNotice}
              composerRef={composerRef}
              attachRef={attachRef}
              onSubmitted={() => scrollToEndRef.current?.()}
              replyTo={replyTo}
              onClearReply={clearReply}
            />
          )}
        </div>
      </MiniChatPortals>
    </LocalNavigationContext.Provider>
  );
}

/** The floating composer's outcome and catch-up actions open here, in the work area. */
function useOverlayOpens(
  navigation: NonNullable<ContextType<typeof LocalNavigationContext>>,
  showNotice: (message: string) => void,
) {
  useEffect(() => {
    const receive = (event: Event) => {
      const request = (event as CustomEvent<OverlayOpenRequest>).detail;
      if (!request?.target || typeof request.complete !== "function") return;
      const { target, complete } = request;
      void Promise.resolve()
        .then(() => {
          if (target.kind === "work") return navigation.work(target.workId);
          if (target.kind === "activity") return navigation.activity(target.workId);
          if (target.kind === "changes")
            return navigation.changes?.(target.projectId, target.threadId);
          if (target.kind === "thread")
            return navigation.thread(target.threadId, target.environmentId);
          if (target.kind === "browser") return navigation.browser?.(target.url);
          if (target.kind === "preview") return navigation.preview(target.id);
        })
        .then(
          () => complete(),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : "The result could not open.";
            complete(message);
            showNotice(message);
          },
        );
    };
    window.addEventListener(OVERLAY_OPEN_EVENT, receive);
    return () => window.removeEventListener(OVERLAY_OPEN_EVENT, receive);
  }, [navigation, showNotice]);
}

function deriveShellContentNativeBrowser(
  current: Surface | null,
  browsers: import("./lib/browser/store").SharedBrowsers | null,
): boolean {
  return (
    current?.kind === "browser" &&
    !(browsers && (current.pending || current.tabId.startsWith("t3:")))
  );
}

function dockTrayHidden(
  stage: ReturnType<typeof useShellFrame>["stage"],
  directChat: boolean,
  pendingCount: number,
  notice: string | null,
) {
  return stage === "connect" && !directChat && pendingCount === 0 && !notice;
}
