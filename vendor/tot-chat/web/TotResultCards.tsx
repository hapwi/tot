import { useTheme } from "../hooks/useTheme";
import { useEffect, useSyncExternalStore } from "react";
import { MenuCheckboxItem } from "../components/ui/menu";
import { nativeColorTokens } from "@tot/lib/native-theme";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import { ListChecksIcon, XIcon } from "lucide-react";
import { attachTaskReference, parseTaskReference, taskMessage } from "@tot/lib/task-context";
import type { TaskReference } from "@tot/lib/api";
import { toastManager } from "../components/ui/toast";

let harness = { hapstack: true, pending: false, error: "", agentActivity: false };
const listeners = new Set<() => void>();
if (import.meta.env.VITE_TOT_CHAT === "1")
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== window.location.origin ||
      event.data?.type !== "tot-shell-state"
    )
      return;
    if (typeof event.data.hapstack !== "boolean") return;
    const next = {
      hapstack: event.data.hapstack,
      pending: event.data.hapstackPending === true,
      error: event.data.hapstackError ?? "",
      agentActivity: event.data.agentActivity === true,
    };
    if (
      Object.keys(next).every(
        (key) => next[key as keyof typeof next] === harness[key as keyof typeof harness],
      )
    )
      return;
    harness = next;
    for (const listener of listeners) listener();
  });
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// The shell reports an accepted message whose work-area link failed; one toast per message, updated in place.
if (import.meta.env.VITE_TOT_CHAT === "1")
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (
      event.source !== window.parent ||
      event.origin !== window.location.origin ||
      data?.type !== "tot-input-link" ||
      typeof data.id !== "string"
    )
      return;
    const id = `tot-input-link:${data.id}`;
    if (data.state === "linked") {
      toastManager.close(id);
      return;
    }
    const retry = data.state === "retry",
      pending = data.pending === true;
    toastManager.add({
      id,
      type: "warning",
      title: "Message sent",
      description: retry
        ? "Its work-area link didn’t connect."
        : "Its assignment is linked to an earlier Tot window.",
      timeout: 0,
      actionProps: {
        children: retry ? (pending ? "Retrying…" : "Retry link") : "Open assignment",
        disabled: pending,
        onClick: () =>
          window.parent.postMessage(
            { type: "tot-input-link-action", id: data.id },
            location.origin,
          ),
      },
      data: {
        hideCopyButton: true,
        ...(retry && typeof data.detail === "string" ? { expandableContent: data.detail } : {}),
      },
    });
  });
export function TotHapstackControl() {
  const state = useSyncExternalStore(subscribe, () => harness);
  return (
    <>
      <MenuCheckboxItem
        checked={state.hapstack}
        disabled={state.pending}
        onCheckedChange={(enabled) =>
          window.parent.postMessage({ type: "tot-hapstack-change", enabled }, location.origin)
        }
      >
        Use Hapstack
      </MenuCheckboxItem>
      {state.error ? (
        <p role="alert" className="max-w-64 px-2 py-1 text-xs text-destructive">
          {state.error}
        </p>
      ) : null}
    </>
  );
}

export function TotAgentDock() {
  const state = useSyncExternalStore(subscribe, () => harness);
  if (!state.agentActivity) return null;
  return (
    <ComposerBanner.Attachment data-tot-agent-dock>
      <ComposerBanner.Root>
        <div data-tot-agent-slot />
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

export function TotClientBridge() {
  const { setAppearanceMode } = useTheme();
  useEffect(() => {
    const palette = document.createElement("style");
    document.head.append(palette);
    const receive = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        event.origin !== window.location.origin ||
        event.data?.type !== "tot-shell-state"
      )
        return;
      document.documentElement.toggleAttribute("data-tot-keyboard", event.data.keyboard === true);
      if (typeof event.data.safeTop === "string" && /^\d+(?:\.\d+)?px$/.test(event.data.safeTop))
        document.documentElement.style.setProperty("--tot-shell-safe-top", event.data.safeTop);
      if (
        typeof event.data.safeBottom === "string" &&
        /^\d+(?:\.\d+)?px$/.test(event.data.safeBottom)
      )
        document.documentElement.style.setProperty(
          "--tot-shell-safe-bottom",
          event.data.safeBottom,
        );
      if (["system", "light", "dark"].includes(event.data.theme))
        setAppearanceMode(event.data.theme);
      const declarations = nativeColorTokens.flatMap((token) => {
        const value = event.data.palette?.[token];
        return typeof value === "string" && !/[;{}<>]/.test(value) && CSS.supports("color", value)
          ? [`--${token}: ${value} !important;`]
          : [];
      });
      const css = `:root { ${declarations.join(" ")} }`;
      if (palette.textContent !== css) palette.textContent = css;
    };
    const preventNewConversation = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        !event.altKey &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "n"
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", preventNewConversation, true);
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        target?.closest('input, textarea, select, [contenteditable], [role="textbox"]')
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== "b" && key !== "j") return;
      event.preventDefault();
      window.parent.postMessage(
        { type: "tot-shortcut", command: key === "b" ? "sidebar.toggle" : "work-area.toggle" },
        location.origin,
      );
    };
    window.addEventListener("keydown", shortcut);
    window.addEventListener("message", receive);
    window.parent.postMessage({ type: "tot-client-ready" }, location.origin);
    return () => {
      window.removeEventListener("keydown", preventNewConversation, true);
      window.removeEventListener("message", receive);
      window.removeEventListener("keydown", shortcut);
      palette.remove();
    };
  }, [setAppearanceMode]);
  return null;
}

const taskDrafts = new Map<string, TaskReference | null>();
const taskListeners = new Set<() => void>();
const taskKey = (threadId: string) => `tot-task-reference:${threadId}`;
export function readTotTask(threadId: string): TaskReference | null {
  if (!taskDrafts.has(threadId)) {
    let reference: TaskReference | null = null;
    try {
      reference = parseTaskReference(JSON.parse(localStorage.getItem(taskKey(threadId)) ?? "null"));
    } catch {}
    taskDrafts.set(threadId, reference);
  }
  return taskDrafts.get(threadId) ?? null;
}
export function setTotTask(threadId: string, reference: TaskReference | null) {
  taskDrafts.set(threadId, reference);
  try {
    if (reference) localStorage.setItem(taskKey(threadId), JSON.stringify(reference));
    else localStorage.removeItem(taskKey(threadId));
  } catch {}
  for (const listener of taskListeners) listener();
}
export function TotTaskAttachment({ threadId }: { threadId: string }) {
  const reference = useSyncExternalStore(
    (listener) => {
      taskListeners.add(listener);
      return () => {
        taskListeners.delete(listener);
      };
    },
    () => readTotTask(threadId),
  );
  if (!reference) return null;
  return (
    <div data-tot-task-attachment className="flex min-w-0 items-center gap-2 px-3 pt-2 text-xs">
      <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" title={reference.title}>
        {reference.project ? `${reference.project} · ` : ""}
        {reference.title}
      </span>
      <button
        type="button"
        aria-label="Remove task reference"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => setTotTask(threadId, null)}
        className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
const taskRuns = new Map<string, TaskReference>();
export function rememberTotTask(runId: string, text: string) {
  const { reference } = taskMessage(text);
  if (reference) {
    taskRuns.set(runId, reference);
    if (taskRuns.size > 600) taskRuns.delete(taskRuns.keys().next().value!);
  }
}
export function TotMessageTask({ text, runId }: { text: string; runId?: string | null }) {
  const reference = taskMessage(text).reference ?? (runId ? taskRuns.get(runId) : null);
  if (!reference) return null;
  return (
    <button
      type="button"
      className="mb-1 flex max-w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() =>
        window.parent.postMessage(
          { type: "tot-open-task", taskId: reference.taskId },
          location.origin,
        )
      }
    >
      <ListChecksIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{reference.title}</span>
    </button>
  );
}
export function totOutgoingTask(threadId: string, text: string) {
  return attachTaskReference(text, readTotTask(threadId));
}

if (import.meta.env.VITE_TOT_CHAT === "1")
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== location.origin ||
      event.data?.type !== "tot-ui-notice" ||
      typeof event.data.message !== "string"
    )
      return;
    toastManager.add({
      type: "error",
      title: "That did not connect",
      description: event.data.message,
      timeout: 12000,
    });
  });
