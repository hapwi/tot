import { subscribeNativeConversationLayout } from "@/lib/native-conversation-layout";
import { createPortal } from "react-dom";
import { post, type WorkSummaryItem } from "@/lib/api";
import { useTotStore } from "@/state/tot-store";
import { useAgentsSummary, useDiscoveryProjects } from "@/state/selectors";
import { WorkSummary, useWorkSummary } from "@/components/work-summary";
import { taskReference, taskStatus, taskWorking } from "@/lib/task-presentation";
import { LocalNavigationContext } from "@/lib/local-navigation";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ContextType,
  type RefObject,
} from "react";
import { machineRequest } from "@/lib/machines";
import { useStoreSelector } from "@/state/selectors";
import { usePreferences } from "@/components/preferences";
import { Button } from "@/components/ui/button";
import { nativeColorTokens } from "@/lib/native-theme";
import { totClientToken } from "@/lib/work-area-client";
import {
  linkNativeInput,
  nativeInputReference,
  type NativeInputLinkFailure,
  type NativeInputReference,
} from "@/lib/native-input-link";
import { ConnectedProjectPicker } from "@/components/workbench/native-work-area";
import { NativeWorkAreaContext, nativeWorkAreaViews } from "@/lib/native-work-area";
import type { Project } from "@/lib/api";
import type { Surface } from "@/lib/workbench";

// Unkeyed portals match by index, so a slot appearing earlier in T3's page would remount every later portal.
const portalKeys = new WeakMap<Element, string>();
const portalKey = (element: Element) => {
  let key = portalKeys.get(element);
  if (!key) portalKeys.set(element, (key = crypto.randomUUID()));
  return key;
};

type NativeFrame = RefObject<HTMLIFrameElement | null>;
type Navigation = NonNullable<ContextType<typeof LocalNavigationContext>>;
const toNative = (frame: NativeFrame, message: object) =>
  frame.current?.contentWindow?.postMessage(message, location.origin);
const fromNative = (frame: NativeFrame, event: MessageEvent) =>
  event.source === frame.current?.contentWindow && event.origin === location.origin;

async function nativePost(path: string, input: object, signal?: AbortSignal) {
  const request = machineRequest(path);
  const response = await fetch(request.url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { ...request.headers, "content-type": "application/json", "x-tot-request": "1" },
    body: JSON.stringify(input),
    signal: signal ? AbortSignal.any([signal, request.signal]) : request.signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Tot Code could not connect this window.");
  return result;
}

const pickerTitles: Record<string, string> = {
  changes: "Diff",
  "pull-requests": "Pull requests",
  changelog: "Changelog",
};

/** The tab title T3 shows for a Tot work-area view. */
function nativeSurfaceTitle(surface: Surface, projects: Project[], workItems: WorkSummaryItem[]) {
  switch (surface.kind) {
    case "file":
      return surface.path.split("/").pop();
    case "project":
      return `${projects.find((project) => project.id === surface.projectId)?.title ?? "Project"} · ${surface.view === "changes" ? "Diff" : surface.view}`;
    case "changelog":
      return "Changelog";
    case "agent":
      return surface.agent.title;
    case "work":
      return (
        workItems.find(
          (item) => item.id === surface.workId || item.workIds.includes(surface.workId),
        )?.title ?? "Task"
      );
    default:
      return "Tot activity";
  }
}

/** The native client URL for this conversation, reconnecting on request or a thread change. */
function useNativeClientUrl(threadId: string | undefined, environmentId: string | undefined) {
  const store = useTotStore();
  const startupUrl = useRef(store.getState().meta?.nativeClientUrl);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // eslint-disable-next-line react-doctor/no-fetch-in-effect -- the session request is aborted by this effect's cleanup and its result is checked against the current thread before use
  useEffect(() => {
    const abort = new AbortController();
    setError(null);
    const initial =
      attempt === 0 && startupUrl.current
        ? Promise.resolve({ url: startupUrl.current, threadId, environmentId })
        : nativePost("/api/chat/browser-session", {}, abort.signal);
    void initial
      .then((result) => {
        if (result.threadId !== threadId || result.environmentId !== environmentId)
          throw new Error("The Tot thread identity changed. Reload to reconnect.");
        if (!abort.signal.aborted) setUrl(result.url);
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(error.message);
      });
    return () => abort.abort();
  }, [attempt, threadId, environmentId]);
  return { url, error, reconnect: () => setAttempt((value) => value + 1) };
}

/** The native page's portal slots and whether one of its modals is open. */
function useNativeSlots(nativeDocument: Document | null) {
  const [slots, setSlots] = useState<{ element: Element; identity: string }[]>([]);
  const [nativeModal, setNativeModal] = useState(false);
  useEffect(() => {
    if (!nativeDocument) return;
    return subscribeNativeConversationLayout(nativeDocument, setNativeModal, (next) => {
      setSlots((previous) =>
        previous.length === next.length &&
        previous.every(
          (slot, index) =>
            slot.element === next[index].element && slot.identity === next[index].identity,
        )
          ? previous
          : next,
      );
    });
  }, [nativeDocument]);
  return { slots, nativeModal };
}

/** Requests from the native client and the shell commands relayed back to it. */
function useNativeShellMessages(frame: NativeFrame, navigation: Navigation | null) {
  const store = useTotStore();
  const workArea = useContext(NativeWorkAreaContext);
  const [nativeReady, setNativeReady] = useState(0);
  const [hapstackPending, setHapstackPending] = useState(false);
  const [hapstackError, setHapstackError] = useState("");
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!fromNative(frame, event)) return;
      if (event.data?.type === "tot-client-ready") setNativeReady((value) => value + 1);
      if (event.data?.type === "tot-open-task" && typeof event.data.taskId === "string")
        navigation?.work(event.data.taskId);
      if (event.data?.type === "tot-shortcut")
        window.dispatchEvent(new CustomEvent("tot-shell-shortcut", { detail: event.data.command }));
      if (event.data?.type === "tot-native-panel-state")
        workArea?.visibility(
          event.data.open === true,
          typeof event.data.id === "string" ? event.data.id : null,
        );
      if (
        event.data?.type === "tot-close-workarea" &&
        Array.isArray(event.data.ids) &&
        event.data.ids.every((id: unknown) => typeof id === "string")
      )
        workArea?.closed(
          event.data.ids,
          typeof event.data.activeId === "string" ? event.data.activeId : null,
        );
      if (event.data?.type === "tot-pick-workarea" && nativeWorkAreaViews.includes(event.data.view))
        toNative(frame, {
          type: "tot-open-workarea",
          id: `picker:${event.data.view}`,
          title: pickerTitles[event.data.view] ?? "Files",
        });
      if (
        event.data?.type === "tot-hapstack-change" &&
        typeof event.data.enabled === "boolean" &&
        !hapstackPending
      ) {
        setHapstackPending(true);
        setHapstackError("");
        void post("/api/preferences", { hapstack: event.data.enabled })
          .then(() => store.refresh())
          .catch((error) => setHapstackError(error.message))
          .finally(() => setHapstackPending(false));
      }
    };
    const browser = () => toNative(frame, { type: "tot-open-browser" });
    const closePanel = () => toNative(frame, { type: "tot-close-native-panel" });
    const togglePanel = () => toNative(frame, { type: "tot-toggle-workarea" });
    window.addEventListener("message", receive);
    window.addEventListener("tot-open-native-browser", browser);
    window.addEventListener("tot-close-native-panel", closePanel);
    window.addEventListener("tot-toggle-native-panel", togglePanel);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("tot-open-native-browser", browser);
      window.removeEventListener("tot-close-native-panel", closePanel);
      window.removeEventListener("tot-toggle-native-panel", togglePanel);
    };
  }, [frame, store, hapstackPending, workArea?.visibility, workArea?.closed, navigation]);
  return { nativeReady, hapstackPending, hapstackError };
}

/** Opens the active Tot view as a T3 tab when the work area changes, not when titles refresh. */
function useWorkAreaTab(
  frame: NativeFrame,
  nativeDocument: Document | null,
  nativeReady: number,
  harnessPending: boolean,
) {
  const workArea = useContext(NativeWorkAreaContext);
  const projects = useDiscoveryProjects();
  const workItems = useWorkSummary();
  const announce = useEffectEvent(() => {
    if (harnessPending || !workArea?.bench.open || !workArea.bench.activeId || !nativeDocument)
      return;
    const surface = workArea.bench.surfaces.find((item) => item.id === workArea.bench.activeId);
    if (surface)
      toNative(frame, {
        type: "tot-open-workarea",
        id: surface.id,
        title: nativeSurfaceTitle(surface, projects, workItems),
      });
  });
  useEffect(() => {
    announce();
  }, [workArea?.bench.open, workArea?.bench.activeId, nativeDocument, nativeReady, harnessPending]);
}

/** Links each accepted native message to its Tot work; a failed link is reported once per message. */
function useNativeInputLinks(
  frame: NativeFrame,
  environmentId: string | undefined,
  threadId: string | undefined,
  navigation: Navigation | null,
) {
  const linkFailures = useRef(new Map<string, NativeInputLinkFailure>());
  const reportLink = useCallback(
    (id: string, state: object) => toNative(frame, { type: "tot-input-link", id, ...state }),
    [frame],
  );
  const associateInput = useCallback(
    async (input: NativeInputReference) => {
      const previous = linkFailures.current.get(input.id);
      if (previous?.retry)
        reportLink(input.id, { state: "retry", pending: true, detail: previous.detail });
      const failed = await linkNativeInput(input, {
        clientToken: totClientToken,
        post: nativePost,
      });
      if (failed) linkFailures.current.set(input.id, failed);
      else linkFailures.current.delete(input.id);
      if (failed)
        reportLink(
          input.id,
          failed.retry ? { state: "retry", detail: failed.detail } : { state: "owned" },
        );
      else if (previous) reportLink(input.id, { state: "linked" });
    },
    [reportLink],
  );
  useEffect(() => {
    const associate = (event: MessageEvent) => {
      if (!fromNative(frame, event)) return;
      if (event.data?.type === "tot-input-link-action" && typeof event.data.id === "string") {
        const failure = linkFailures.current.get(event.data.id);
        if (failure?.retry) void associateInput(failure.input);
        else if (failure) {
          navigation?.work(failure.workId);
          linkFailures.current.delete(event.data.id);
          reportLink(event.data.id, { state: "linked" });
        }
        return;
      }
      if (event.data?.type !== "tot-native-input") return;
      const input = nativeInputReference(event.data, { environmentId, threadId });
      if (input) void associateInput(input);
    };
    window.addEventListener("message", associate);
    return () => window.removeEventListener("message", associate);
  }, [frame, environmentId, threadId, associateInput, reportLink, navigation]);
}

/** Shares the shell's theme, safe areas, keyboard and harness state with the native client. */
function useShellState(
  frame: NativeFrame,
  url: string | null,
  hapstackPending: boolean,
  hapstackError: string,
) {
  const { prefs } = usePreferences();
  const agents = useAgentsSummary();
  const pendingInputs = useStoreSelector((state) => state.pendingInputs);
  const tasks = useWorkSummary().length;
  const agentActivity = agents.count > 0 || pendingInputs.length > 0 || tasks > 0;
  const hapstack = prefs.hapstack;
  const publish = useCallback(() => {
    const styles = getComputedStyle(window.document.documentElement);
    const palette = Object.fromEntries(
      nativeColorTokens.map((token) => [token, styles.getPropertyValue(`--${token}`).trim()]),
    );
    toNative(frame, {
      type: "tot-shell-state",
      theme: window.document.documentElement.classList.contains("dark") ? "dark" : "light",
      palette,
      safeTop: styles.getPropertyValue("--tot-safe-top").trim(),
      safeBottom: styles.getPropertyValue("--tot-safe-bottom").trim(),
      keyboard: window.document.documentElement.hasAttribute("data-keyboard"),
      hapstack,
      hapstackPending,
      hapstackError,
      agentActivity,
    });
  }, [frame, hapstack, hapstackPending, hapstackError, agentActivity]);
  useEffect(() => {
    const observer = new MutationObserver(publish);
    const ready = (event: MessageEvent) => {
      if (fromNative(frame, event) && event.data?.type === "tot-client-ready") publish();
    };
    window.addEventListener("message", ready);
    window.addEventListener("resize", publish);
    observer.observe(window.document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-tot-color", "data-keyboard"],
    });
    publish();
    return () => {
      observer.disconnect();
      window.removeEventListener("message", ready);
      window.removeEventListener("resize", publish);
    };
  }, [frame, publish, url, prefs.theme]);
  return publish;
}

/** Relays shell notices, task references and composer text into the native composer. */
function useComposerRelay(
  frame: NativeFrame,
  environmentId: string | undefined,
  threadId: string | undefined,
) {
  useEffect(() => {
    const notice = (event: Event) =>
      toNative(frame, { type: "tot-ui-notice", message: (event as CustomEvent).detail });
    window.addEventListener("tot-ui-notice", notice);
    const attachTask = (event: Event) =>
      toNative(frame, {
        type: "tot-task-reference",
        reference: (event as CustomEvent).detail,
        environmentId,
        threadId,
      });
    window.addEventListener("tot-task-reference", attachTask);
    const insert = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; replace: boolean }>).detail;
      toNative(frame, { type: "tot-composer-insert", ...detail, environmentId, threadId });
    };
    window.addEventListener("tot-composer-insert", insert);
    return () => {
      window.removeEventListener("tot-composer-insert", insert);
      window.removeEventListener("tot-task-reference", attachTask);
      window.removeEventListener("tot-ui-notice", notice);
    };
  }, [frame, environmentId, threadId]);
}

/** Tells the native client which chat runs belong to which task, so replies show their task and its live status. */
function useTaskContextRelay(frame: NativeFrame) {
  const items = useWorkSummary();
  const lastSent = useRef("");
  const publish = useCallback(() => {
    const message = JSON.stringify({
      type: "tot-task-context",
      tasks: items
        .filter((item) => item.chatRuns?.length)
        .map((item) => ({
          reference: taskReference(item),
          runs: item.chatRuns,
          status: taskStatus(item),
          working: taskWorking(item),
          label: item.label,
        })),
    });
    if (message === lastSent.current) return;
    lastSent.current = message;
    toNative(frame, JSON.parse(message));
  }, [frame, items]);
  useEffect(() => {
    publish();
    const ready = (event: MessageEvent) => {
      if (!fromNative(frame, event) || event.data?.type !== "tot-client-ready") return;
      lastSent.current = "";
      publish();
    };
    window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, [frame, publish]);
}

function NativeWorkAreaSlot({ slot }: { slot: Element }) {
  const workArea = useContext(NativeWorkAreaContext);
  const harnessPending = useStoreSelector((state) => state.meta?.harnessPending === true);
  if (harnessPending)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Restoring work area…
      </p>
    );
  const id = slot.getAttribute("data-tot-workarea-slot") ?? "";
  const picker = id.startsWith("picker:")
    ? nativeWorkAreaViews.find((view) => id === `picker:${view}`)
    : null;
  if (picker && workArea) return <ConnectedProjectPicker view={picker} context={workArea.add} />;
  const surface = workArea?.bench.surfaces.find((item) => item.id === id);
  return (
    <div id="workbench-surface" className="flex min-h-0 flex-1 flex-col">
      {surface && workArea ? (
        workArea.render(surface)
      ) : (
        <p className="p-4 text-sm text-muted-foreground">
          This project view is no longer available. Choose a connected project from the + menu.
        </p>
      )}
    </div>
  );
}

/** T3's actual application owns the chat; Tot sends only its verified result-card data. */
export function NativeConversation() {
  const navigation = useContext(LocalNavigationContext);
  const frame = useRef<HTMLIFrameElement>(null);
  const [nativeDocument, setDocument] = useState<Document | null>(null);
  const session = useStoreSelector((state) => state.meta?.coordinator?.session);
  const harnessPending = useStoreSelector((state) => state.meta?.harnessPending === true);
  const environmentId = session?.environmentId;
  const threadId = session?.threadId;
  const { url, error, reconnect } = useNativeClientUrl(threadId, environmentId);
  const { slots, nativeModal } = useNativeSlots(nativeDocument);
  const { nativeReady, hapstackPending, hapstackError } = useNativeShellMessages(frame, navigation);
  const publish = useShellState(frame, url, hapstackPending, hapstackError);
  useWorkAreaTab(frame, nativeDocument, nativeReady, harnessPending);
  useNativeInputLinks(frame, environmentId, threadId, navigation);
  useComposerRelay(frame, environmentId, threadId);
  useTaskContextRelay(frame);
  if (error && !url)
    return (
      <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-sm">
        <p>{error}</p>
        <Button onClick={reconnect}>Reconnect</Button>
      </div>
    );
  return url ? (
    <div
      className={`flex h-full min-h-0 w-full flex-1 flex-col ${nativeModal ? "relative z-20" : ""}`}
    >
      {/* eslint-disable-next-line react-doctor/iframe-missing-sandbox -- this is Tot's own same-origin native client; a sandbox cannot isolate same-origin scripts and would remove its app controls */}
      <iframe
        ref={frame}
        src={url}
        title="Tot Code thread"
        onLoad={() => {
          setDocument(frame.current?.contentDocument ?? null);
          publish();
        }}
        allow="clipboard-read; clipboard-write"
        className={`h-full min-h-0 w-full flex-1 border-0 ${nativeDocument ? "" : "invisible"}`}
      />
      {slots.map(({ element: slot }) =>
        createPortal(
          slot.hasAttribute("data-tot-workarea-slot") ? (
            <NativeWorkAreaSlot slot={slot} />
          ) : (
            <>
              <WorkSummary />
            </>
          ),
          slot,
          portalKey(slot),
        ),
      )}
    </div>
  ) : (
    <div role="status" aria-live="polite" className="sr-only">
      Connecting to your conversation…
    </div>
  );
}
