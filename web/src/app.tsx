import { usePrefetchProjectIcons } from "@/lib/project-icons";
import { TaskDetail } from "@/components/task-detail";
import { useWorkSummary } from "@/components/work-summary";
import { NativeWorkAreaContext } from "@/lib/native-work-area";
import { usePushNavigation } from "@/hooks/use-push-navigation";
import { usePushFocus } from "@/hooks/use-push-focus";
import { ProjectChangesMenu } from "@/components/workbench/project-changes-menu";
import { NativeConversation } from "@/components/native-conversation";
import { DirectChatProvider, directChatDevelopment } from "@/components/chat/chat-context";
import { DirectTimeline } from "@/components/chat/timeline";
import { DirectComposer } from "@/components/chat/composer";
import { ChatApprovals } from "@/components/chat/requests";
import { WorkSummary } from "@/components/work-summary";
import { canUseNativeClient, machineStorageKey } from "@/lib/machines";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { PanelRightOpenIcon, XIcon } from "lucide-react";

import { getJson, type Agent, type ChatMessage, type Project } from "@/lib/api";
import {
  activeSurface,
  loadWorkbench,
  saveWorkbench,
  surfaces,
  workbenchReducer,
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
import { AgentsPopover, RunningAgents } from "@/components/running-agents";
import { Companion } from "@/components/companion";
import { SettingsButton } from "@/components/settings-menu";
import { prefetchSettings } from "@/lib/settings-data";
import { Composer, type ReplyTarget } from "@/components/composer";
import { Conversation } from "@/components/conversation";
import { excerpt } from "@/lib/excerpt";
import { PendingInputPanel } from "@/components/pending-input";
import { Routines } from "@/components/routines";
import { PreferencesProvider, usePreferences } from "@/components/preferences";
import { SettingsDialog, type SettingsTab } from "@/components/settings-dialog";
import { DesktopUpdateNotice } from "@/components/desktop-updates";
import { Welcome } from "@/components/welcome";
import { BrowserSurfaceView } from "@/components/workbench/browser-surface";
import { closePendingBrowsers } from "@/components/workbench/browser-opening";
import { desktopBridge } from "@/lib/workbench-bridge";
import { Launcher } from "@/components/workbench/launcher";
import { CoordinatorActivity } from "@/components/workbench/coordinator-activity";
import { ChangelogSurface } from "@/components/workbench/changelog-surface";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { resolveLocalThread } from "@/lib/work-area-client";
import { useWorkAreaActions, surfaceForTarget } from "@/components/workbench/use-work-area-actions";
import { useOpenedPreviews } from "@/components/workbench/use-opened-previews";
import type { AddContext } from "@/lib/workbench";
import { desktopAvailable, runDesktop } from "@/state/desktop-store";
import { requestAddMenu } from "@/state/ui-store";
import { ProjectSurfaceView } from "@/components/workbench/project-surface";
import { FileSurfaceView } from "@/components/workbench/project-files";
import { WorkAssignment } from "@/components/workbench/work-assignment";
import { WorkbenchPanel } from "@/components/workbench/workbench-panel";
import { cn } from "@/lib/utils";

export function App() {
  const store = useCreateTotStore();
  return (
    <TotStoreContext.Provider value={store}>
      <AppGate />
    </TotStoreContext.Provider>
  );
}

function AppGate() {
  const loaded = useLoaded();
  const error = useStateError();
  const preferences = useSavedPreferences();

  if (!loaded) {
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        {error ? (
          <Alert variant="destructive" className="max-w-sm">
            <AlertDescription>
              {error} Make sure the Tot service is running, then reload.
            </AlertDescription>
          </Alert>
        ) : (
          // Like T3's boot shell: the themed page alone, so no placeholder paints before the real shell.
          <p role="status" className="sr-only">
            Loading Tot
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

function useReplyTarget(
  overlay: boolean,
  dispatch: Dispatch<WorkbenchAction>,
  composerRef: RefObject<HTMLTextAreaElement | null>,
) {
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
    // On a phone the work area covers the chat; replying returns to it.
    if (overlay) dispatch({ type: "hide" });
    composerRef.current?.focus();
  });
  const clearReply = useCallback(() => chooseReply(null), [chooseReply]);
  return { replyTo, reply, chooseReply, clearReply };
}

function useComposerInset(composerOverlay: RefObject<HTMLDivElement | null>) {
  const [composerInset, setComposerInset] = useState(0);
  // T3 ChatView measures the overlay; the timeline and a covering work area reserve only its actual
  // footprint. Committing synchronously keeps both in the same frame as the composer's new geometry.
  useEffect(() => {
    const node = composerOverlay.current;
    if (!node) return;
    const measure = () => setComposerInset(Math.ceil(node.getBoundingClientRect().height));
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [composerOverlay]);
  return composerInset;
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
    if (location.search) history.replaceState(null, "", "/");
  }, []);

  return { notice, setNotice, showNotice };
}

function useShellShortcuts(
  nativeChat: boolean,
  benchRef: RefObject<WorkbenchState>,
  dispatch: Dispatch<WorkbenchAction>,
  composerRef: RefObject<HTMLTextAreaElement | null>,
  open: (surface: Surface) => void,
) {
  // Mod+J shows or hides the work area, wherever focus is.
  useEffect(() => {
    const shortcut = (event: Event) => {
      if ((event as CustomEvent).detail === "work-area.toggle") {
        if (nativeChat) window.dispatchEvent(new Event("tot-toggle-native-panel"));
        else dispatch({ type: benchRef.current.open ? "hide" : "show" });
      }
    };
    window.addEventListener("tot-shell-shortcut", shortcut);
    return () => window.removeEventListener("tot-shell-shortcut", shortcut);
  }, [nativeChat, benchRef, dispatch]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const now = benchRef.current;
      if (key === "j" && !event.shiftKey) {
        if (
          (event.target as HTMLElement | null)?.closest(
            'input, textarea, select, [contenteditable="true"]',
          )
        )
          return;
        event.preventDefault();
        if (nativeChat) {
          window.dispatchEvent(new Event("tot-toggle-native-panel"));
          return;
        }
        if (now.open) {
          dispatch({ type: "hide" });
          composerRef.current?.focus({ preventScroll: true });
        } else if (now.activeId) dispatch({ type: "show" });
        else open(surfaces.launcher());
      } else if (key === "t" && event.shiftKey) {
        // Not while typing: the composer and every field keep their own shortcuts.
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
        event.preventDefault();
        if (now.open && now.activeId) requestAddMenu();
        else open(surfaces.launcher());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, nativeChat, benchRef, dispatch, composerRef]);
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
    openWork,
    onReference,
  } = context;
  switch (surface.kind) {
    case "coordinator":
      return <CoordinatorActivity workId={surface.workId} onConversation={returnConversation} />;
    case "changelog":
      return (
        <ChangelogSurface
          surface={surface}
          project={projects.find((item) => item.id === surface.projectId)}
        />
      );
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
          projects={projects}
          onRebind={(next) => dispatch({ type: "rebind", id: surface.id, surface: next })}
          onClose={() => closeSurface(surface)}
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
          name={name}
          capabilities={capabilities}
          onRetryCapabilities={refreshCapabilities}
          onNavigate={(patch) => dispatch({ type: "navigate", id: surface.id, patch })}
          onOpenFile={(path, target) => open(surfaces.file(surface.projectId, path, target))}
          onReference={onReference}
          onOpenWork={openWork}
        />
      );
  }
}

function useShellNavigation(
  open: ShellSurfaceContext["open"],
  openWork: ShellSurfaceContext["openWork"],
  returnConversation: () => void,
  showNotice: ShellSurfaceContext["showNotice"],
  chooseReply: (next: ReplyTarget | null) => void,
) {
  const navigation = useMemo(
    () => ({
      preview: async (id: string) => {
        const target = await getJson<{
          projectId: string;
          path: string;
          workspace: { kind: "thread"; threadId: string };
        }>(`/api/workbench/result-preview?id=${encodeURIComponent(id)}`);
        open(surfaces.file(target.projectId, target.path, target.workspace));
      },
      thread: (threadId: string) => {
        void resolveLocalThread(threadId)
          .then((target) => {
            if (target.kind === "conversation") returnConversation();
            else if (target.kind !== "preview") open(surfaceForTarget(target));
          })
          .catch((error) => showNotice(error.message));
      },
      activity: (workId: string) => open(surfaces.coordinator(workId)),
      work: openWork,
      refine: (workId: string, title: string) => {
        const next: ReplyTarget = { id: workId, text: title, goalWorkId: workId };
        chooseReply(next);
        returnConversation();
      },
    }),
    [open, openWork, returnConversation, showNotice, chooseReply],
  );
  const pushReady = useStoreSelector((state) => state.loaded && state.connected);
  const pushEnvironment = useStoreSelector((state) => state.meta?.connection?.environmentId);
  const pushInstance = useStoreSelector((state) => state.meta?.instanceId);
  usePushNavigation(pushReady, pushEnvironment, pushInstance, navigation.thread, showNotice);
  usePushFocus(pushReady);
  return navigation;
}

function useNativeWorkAreaState(
  bench: WorkbenchState,
  benchRef: RefObject<WorkbenchState>,
  add: AddContext,
  surfaceBody: (surface: Surface) => ReactNode,
  dispatch: Dispatch<WorkbenchAction>,
  closeSurface: ShellSurfaceContext["closeSurface"],
) {
  const [nativePanelOpen, setNativePanelOpen] = useState(false);
  const nativeVisibility = useCallback(
    (visible: boolean, id: string | null) => {
      setNativePanelOpen(visible);
      if (!visible) dispatch({ type: "hide" });
      else if (
        id &&
        benchRef.current.surfaces.some((surface) => surface.id === id) &&
        benchRef.current.activeId !== id
      )
        dispatch({ type: "activate", id: id as Surface["id"] });
    },
    [benchRef, dispatch],
  );
  // Closing a tab removes only that view; T3 already chose which tab stays selected.
  const nativeClosed = useCallback(
    (ids: string[], activeId: string | null) => {
      const surfaces = new Map(benchRef.current.surfaces.map((surface) => [surface.id, surface]));
      const closedIds = new Set(ids);
      for (const id of ids) {
        const surface = surfaces.get(id as Surface["id"]);
        if (surface) closeSurface(surface);
      }
      if (activeId && benchRef.current.surfaces.some((surface) => surface.id === activeId))
        dispatch({ type: "activate", id: activeId as Surface["id"] });
      else if (!benchRef.current.surfaces.some((surface) => !closedIds.has(surface.id)))
        dispatch({ type: "hide" });
    },
    [benchRef, dispatch, closeSurface],
  );
  const nativeWorkArea = useMemo(
    () => ({ bench, add, render: surfaceBody, visibility: nativeVisibility, closed: nativeClosed }),
    [bench, add, surfaceBody, nativeVisibility, nativeClosed],
  );
  return { nativePanelOpen, nativeWorkArea };
}

function useShellAddContext(
  current: Surface | null,
  projects: Project[],
  capabilities: ShellSurfaceContext["capabilities"],
  open: ShellSurfaceContext["open"],
  newBrowser: AddContext["newBrowser"],
  nativeChat: boolean,
  connected: boolean,
) {
  const filesReason =
    useStoreSelector((state) => (!state.connected ? "Connect T3 to browse projects." : null)) ??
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
      desktop: desktopAvailable() || nativeChat,
      connected,
      filesReason,
    }),
    [open, newBrowser, connected, filesReason, selectedProject, selectedWorkspace, nativeChat],
  );
  return add;
}

function useWorkbenchTabActions(
  bench: WorkbenchState,
  open: ShellSurfaceContext["open"],
  dispatch: Dispatch<WorkbenchAction>,
  nativeChat: boolean,
) {
  const closeSurface = useCallback(
    (surface: Surface) => {
      // Closing a browser tab closes the native tab it shows; a new-tab page owns nothing yet.
      if (surface.kind === "browser" && !surface.pending)
        void runDesktop((bridge) => bridge.command({ type: "close", tabId: surface.tabId }));
      dispatch({ type: "close", id: surface.id });
    },
    [dispatch],
  );
  const newBrowser = useCallback(
    (projectId: string | null) => {
      if (nativeChat && !desktopAvailable()) {
        dispatch({ type: "hide" });
        window.dispatchEvent(new Event("tot-open-native-browser"));
        return;
      }
      open(surfaces.browser(`new-${crypto.randomUUID()}`, true, projectId));
    },
    [open, nativeChat, dispatch],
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

function useWorkbenchFrame(nativeChat: boolean, narrow: boolean) {
  const WORKBENCH_KEY = machineStorageKey("tot:workbench:v1");
  const [bench, dispatch] = useReducer(workbenchReducer, WORKBENCH_KEY, loadWorkbench);
  useEffect(() => saveWorkbench(WORKBENCH_KEY, bench), [WORKBENCH_KEY, bench]);
  const overlay = !nativeChat && bench.open && (narrow || bench.maximized);
  const current = bench.open ? activeSurface(bench) : null;
  return { bench, dispatch, overlay, current };
}

function Shell() {
  const ownsChat = useStoreSelector(
    (state) =>
      state.meta?.coordinator?.backend === "tot-t3" &&
      Boolean(
        state.meta.coordinator.session?.environmentId && state.meta.coordinator.session.threadId,
      ),
  );
  const directChat = directChatDevelopment() && canUseNativeClient() && ownsChat;
  return (
    <DirectChatProvider enabled={directChat}>
      <ShellContent directChat={directChat} />
    </DirectChatProvider>
  );
}

function ShellContent({ directChat }: { directChat: boolean }) {
  const store = useTotStore();
  const nativeChat =
    useStoreSelector((state) =>
      Boolean(state.meta?.coordinator?.nativeClient && state.meta.coordinator.session?.threadId),
    ) &&
    canUseNativeClient() &&
    !directChat;
  useVisualViewport();
  const { prefs } = usePreferences();
  const narrow = useMediaQuery("(max-width: 1023px)");
  const { bench, dispatch, overlay, current } = useWorkbenchFrame(nativeChat, narrow);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("instructions");
  const composerOverlay = useRef<HTMLDivElement>(null);
  const composerInset = useComposerInset(composerOverlay);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const { replyTo, reply, chooseReply, clearReply } = useReplyTarget(
    overlay,
    dispatch,
    composerRef,
  );
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null);

  const connected = useConnected();
  // Settings opens with its data already loaded, never fetching in front of the user.
  useEffect(() => {
    if (connected) prefetchSettings();
  }, [connected]);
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

  const open = useCallback((surface: Surface) => dispatch({ type: "open", surface }), [dispatch]);
  const returnToComposer = useCallback(
    () => composerRef.current?.focus({ preventScroll: true }),
    [],
  );

  const benchRef = useRef(bench);
  useEffect(() => {
    benchRef.current = bench;
  }, [bench]);
  useShellShortcuts(nativeChat, benchRef, dispatch, composerRef, open);
  useEffect(() => {
    if (!directChat) return;
    const close = () => dispatch({ type: "hide" });
    window.addEventListener("tot-close-native-panel", close);
    return () => window.removeEventListener("tot-close-native-panel", close);
  }, [directChat, dispatch]);

  const suggest = useCallback(
    (text: string) => insertIntoComposer(composerRef.current, text, true),
    [],
  );
  // One derived activity value drives both the header companion and the chat's working line.
  const working = useTotWorking();
  const projects = useDiscoveryProjects();
  usePrefetchProjectIcons(projects);
  const openWork = useCallback((workId: string) => open(surfaces.work(workId)), [open]);
  const openAgent = useCallback((agent: Agent) => open(surfaces.agent(agent)), [open]);
  const retryMessage = useCallback(
    (id: string) => void store.retryMessage(id).catch((error) => showNotice(error.message)),
    [store, showNotice],
  );
  const { closeSurface, newBrowser } = useWorkbenchTabActions(bench, open, dispatch, nativeChat);
  const onSubmitted = useCallback(() => scrollToEndRef.current?.(), []);

  const add = useShellAddContext(
    current,
    projects,
    capabilities,
    open,
    newBrowser,
    nativeChat,
    connected,
  );
  const returnConversation = useStableCallback(() => {
    dispatch({ type: "hide" });
    if (nativeChat) window.dispatchEvent(new Event("tot-close-native-panel"));
    returnToComposer();
  });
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
  const navigation = useShellNavigation(
    open,
    openWork,
    returnConversation,
    showNotice,
    chooseReply,
  );
  useOpenedPreviews(dispatch);

  const onReference = useStableCallback((text: string) => {
    if (overlay) dispatch({ type: "hide" });
    insertIntoComposer(composerRef.current, text);
  });
  const surfaceContext = useMemo(
    () => ({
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
      openWork,
      onReference,
    }),
    [
      projects,
      add,
      dispatch,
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
    (surface: Surface) => <ShellSurface surface={surface} context={surfaceContext} />,
    [surfaceContext],
  );

  const { nativePanelOpen, nativeWorkArea } = useNativeWorkAreaState(
    bench,
    benchRef,
    add,
    surfaceBody,
    dispatch,
    closeSurface,
  );
  return (
    <NativeWorkAreaContext.Provider value={nativeWorkArea}>
      <LocalNavigationContext.Provider value={navigation}>
        <div className="tot-viewport flex min-h-0 min-w-0 overflow-hidden bg-background">
          <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <ShellHeader
                nativePanelOpen={nativeChat && nativePanelOpen}
                onOpenChanges={(projectId) => open(surfaces.project(projectId, "changes"))}
                name={name}
                working={working}
                bench={bench}
                onOpenSettings={() => setSettingsOpen(true)}
                onShowWorkArea={() =>
                  nativeChat
                    ? window.dispatchEvent(new Event("tot-toggle-native-panel"))
                    : bench.activeId
                      ? dispatch({ type: "show" })
                      : open(surfaces.launcher())
                }
              />
              <DesktopUpdateNotice />
              <ShellStage
                directChat={directChat}
                nativeChat={nativeChat}
                covered={overlay}
                name={name}
                working={working}
                scrollToEndRef={scrollToEndRef}
                reply={reply}
                retryMessage={retryMessage}
                showNotice={showNotice}
                composerInset={composerInset}
                suggest={suggest}
                onOpenWork={openWork}
              />
              {!nativeChat && (
                <ShellComposerDock
                  directChat={directChat}
                  composerOverlay={composerOverlay}
                  notice={notice}
                  onDismissNotice={() => setNotice(null)}
                  name={name}
                  showNotice={showNotice}
                  onOpenAgent={openAgent}
                  onOpenWork={openWork}
                  composerRef={composerRef}
                  attachRef={attachRef}
                  onSubmitted={onSubmitted}
                  replyTo={replyTo}
                  onClearReply={clearReply}
                />
              )}
              {overlay && current && (
                <WorkbenchPanel
                  state={bench}
                  dispatch={dispatch}
                  overlay
                  narrow={narrow}
                  composerInset={composerInset}
                  add={add}
                  renderSurface={surfaceBody}
                  onCloseSurface={closeSurface}
                  onReturnToComposer={returnToComposer}
                />
              )}
            </div>
            {!nativeChat && !overlay && current && (
              <WorkbenchPanel
                state={bench}
                dispatch={dispatch}
                overlay={false}
                narrow={narrow}
                composerInset={composerInset}
                add={add}
                renderSurface={surfaceBody}
                onCloseSurface={closeSurface}
                onReturnToComposer={returnToComposer}
              />
            )}
          </main>
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            tab={settingsTab}
            onTabChange={setSettingsTab}
            onError={showNotice}
            refresh={store.refresh}
            onRoutines={() => {
              setSettingsOpen(false);
              open(surfaces.routines());
            }}
          />
        </div>
      </LocalNavigationContext.Provider>
    </NativeWorkAreaContext.Provider>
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
  const task = useWorkSummary().find((item) => item.id === workId || item.workIds.includes(workId));
  if (task) return <TaskDetail task={task} />;
  if (!work)
    return (
      <p className="px-4 py-4 text-ui text-muted-foreground">
        This assignment is no longer in {name}’s records.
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
        key={`${environment}:${agent.threadId}`}
        environmentKey={environmentKey}
        agent={agent}
        onBack={onBack}
      />
    </div>
  );
}

function ShellHeader({
  nativePanelOpen,
  name,
  working,
  bench,
  onShowWorkArea,
  onOpenChanges,
  onOpenSettings,
}: {
  nativePanelOpen: boolean;
  name: string;
  working: boolean;
  bench: WorkbenchState;
  onShowWorkArea: () => void;
  onOpenSettings: () => void;
  onOpenChanges: (projectId: string) => void;
}) {
  const { showWelcome, stage } = useShellFrame();
  // Before T3 connects, projects, routines and the work area have nothing to show; only Settings applies.
  const disconnected = stage === "connect";
  // The Mac desktop window draws its traffic lights over the header's leading edge.
  const macWindowControls = Boolean(desktopBridge()) && /mac/i.test(navigator.platform);
  return (
    <header
      className={cn(
        "pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] z-10 flex items-start gap-2 px-3 pt-3",
        macWindowControls && "pl-20",
      )}
    >
      <h1 className="sr-only">Conversation with {name}</h1>
      <SettingsButton onOpen={onOpenSettings} />
      {/* Floats above the chat with a localized, faded backdrop; hidden on welcome, which shows the companion large. */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-2.5 left-[var(--tot-conversation-center,50%)] isolate flex select-none -translate-x-1/2 flex-col items-center",
          showWelcome && "invisible",
        )}
      >
        <span className="absolute -inset-x-8 -inset-y-4 -z-10 rounded-full bg-background/30 backdrop-blur-md [mask-image:radial-gradient(ellipse,black_35%,transparent_72%)]" />
        <Companion className="size-16" mood={working ? "working" : "idle"} />
        <span className="-mt-0.5 text-sm font-bold tracking-tight">{name}</span>
      </div>
      {/* The embedded chat draws two panel controls in the last 73px; keep the usual 8px gap before them.
          Mac desktop shells end their drag region there instead (desktop/window-chrome.ts); mr-20 is the
          hook older shells use. */}
      <div
        data-native-panel-controls={nativePanelOpen || undefined}
        className={cn(
          "ml-auto flex items-center gap-2",
          nativePanelOpen && (macWindowControls ? "mr-20" : "mr-[69px]"),
        )}
      >
        {!disconnected && <AgentsPopover />}
        {!disconnected && <ProjectChangesMenu onOpen={onOpenChanges} />}
        {!disconnected && !bench.open && !nativePanelOpen && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="floating"
                size="floating"
                onClick={onShowWorkArea}
                aria-label="Show work area"
                aria-controls="workbench"
                aria-expanded={false}
                aria-keyshortcuts="Control+J Meta+J"
              >
                <PanelRightOpenIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Show work area</TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  );
}

function ShellStage({
  directChat,
  nativeChat,
  covered,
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
  nativeChat: boolean;
  covered: boolean;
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
  const { showWelcome, stage } = useShellFrame();
  return (
    // Keep the conversation mounted and measured, but do not paint it through the overlay/dock seam.
    <div
      className={cn("relative flex min-h-0 flex-1 overflow-hidden", covered && "invisible")}
      aria-hidden={covered || undefined}
      inert={covered}
    >
      {directChat ? (
        <DirectTimeline
          composerInset={composerInset}
          scrollToEndRef={scrollToEndRef}
          onError={showNotice}
        />
      ) : nativeChat && stage !== "connect" ? (
        <NativeConversation />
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
  notice,
  onDismissNotice,
  name,
  showNotice,
  onOpenAgent,
  composerRef,
  attachRef,
  onSubmitted,
  replyTo,
  onClearReply,
}: {
  directChat: boolean;
  composerOverlay: RefObject<HTMLDivElement | null>;
  notice: string | null;
  onDismissNotice: () => void;
  name: string;
  showNotice: (message: string) => void;
  onOpenAgent: (agent: Agent) => void;
  onOpenWork: (workId: string) => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  attachRef: RefObject<((files: File[]) => void) | null>;
  onSubmitted: () => void;
  replyTo: ReplyTarget | null;
  onClearReply: () => void;
}) {
  const store = useTotStore();
  const { stage } = useShellFrame();
  const environmentId = useStoreSelector(
    (state) => state.meta?.connection?.environmentId ?? "disconnected",
  );
  const pendingInputs = usePendingInputs();
  const projects = useDiscoveryProjects();
  const onAgentsChanged = useCallback(async () => {
    await Promise.all([store.loadAgents(), store.refresh()]);
  }, [store]);
  const onSent = useCallback(() => void store.refresh(), [store]);
  return (
    // One composer node for every surface: the draft, caret, attachments and reply target never remount.
    <div
      ref={composerOverlay}
      data-chat-composer-overlay
      className="tot-composer-dock pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col px-3 pt-2 pb-[max(0.75rem,var(--tot-safe-bottom))] sm:px-6 sm:pb-[max(1.25rem,var(--tot-safe-bottom))]"
    >
      <div
        data-tot-chat-surface=""
        className="tot-composer-shell mx-auto flex min-h-0 w-full max-w-[46rem] flex-col gap-2"
      >
        <PendingInputPanel key={environmentId} requests={pendingInputs} onChanged={store.refresh} />
        {directChat && <ChatApprovals onError={showNotice} />}
        {notice && (
          <Alert
            variant="destructive"
            role="alert"
            className="pointer-events-auto max-h-32 min-h-0 overflow-y-auto"
          >
            <AlertDescription>{notice}</AlertDescription>
            <AlertAction>
              <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDismissNotice}>
                <XIcon />
              </Button>
            </AlertAction>
          </Alert>
        )}
        {/* The dock sits on the composer's straight top edge: a shared seam, no overlap.
            Before T3 connects it stays mounted but hidden, keeping any saved draft without a dead control. */}
        <div
          className={cn("flex shrink-0 flex-col", stage === "connect" && !directChat && "hidden")}
        >
          <RunningAgents projects={projects} onOpen={onOpenAgent} onChanged={onAgentsChanged} />
          {directChat && <WorkSummary />}
          {directChat ? (
            <DirectComposer
              editorRef={composerRef}
              attachRef={attachRef}
              onSubmitted={onSubmitted}
              onError={showNotice}
            />
          ) : (
            <Composer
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
  );
}
