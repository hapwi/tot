import { useTheme } from "../hooks/useTheme";
import { useEffect, useSyncExternalStore } from "react";
import { MenuCheckboxItem } from "../components/ui/menu";
import { nativeColorTokens } from "@tot/lib/native-theme";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleXIcon,
  ListChecksIcon,
  Loader2Icon,
  XIcon,
} from "lucide-react";
import {
  liveTotTask,
  readTotTask,
  setTotTask,
  setTotTaskContext,
  subscribeTotTask,
  totTaskVersion,
  type TotTaskLive,
} from "./TotTaskReferences";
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

export function TotTaskAttachment({ threadId }: { threadId: string }) {
  const reference = useSyncExternalStore(subscribeTotTask, () => readTotTask(threadId));
  if (!reference) return null;
  const label = reference.project ? `${reference.title} · ${reference.project}` : reference.title;
  return (
    <div data-tot-task-attachment className="flex min-w-0 px-3 pt-2 text-xs">
      <span className="relative inline-flex h-7 max-w-full min-w-0 items-center rounded-full bg-muted/60 pr-1 pl-2.5">
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <button
          type="button"
          className="mx-1.5 min-w-0 flex-1 truncate text-left hover:underline"
          title={label}
          aria-label={`View task details: ${label}`}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() =>
            window.parent.postMessage(
              { type: "tot-open-task", taskId: reference.taskId },
              location.origin,
            )
          }
        >
          {reference.title}
        </button>
        <button
          type="button"
          aria-label="Remove task reference"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setTotTask(threadId, null)}
          className="relative flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:size-11"
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </span>
    </div>
  );
}
function TaskStatusMark({ live }: { live: TotTaskLive }) {
  const icon = "size-3.5 shrink-0";
  if (live.working)
    return (
      <Loader2Icon
        aria-hidden
        className={`${icon} animate-spin text-primary motion-reduce:animate-none`}
      />
    );
  if (live.status === "failed")
    return <CircleXIcon aria-hidden className={`${icon} text-destructive`} />;
  if (live.status === "blocked")
    return <CircleAlertIcon aria-hidden className={`${icon} text-(--tot-waiting)`} />;
  if (live.status === "done" || live.status === "shipped" || live.status === "ready-to-test")
    return <CircleCheckIcon aria-hidden className={`${icon} text-(--tot-settled)`} />;
  return <ListChecksIcon aria-hidden className={icon} />;
}
export function TotMessageTask({
  text,
  runId,
  messageId,
  assistant = false,
}: {
  text: string;
  runId?: string | null;
  messageId?: string | null;
  assistant?: boolean;
}) {
  "use no memo"; // reads module state the compiler cannot see change; the version below re-renders it
  useSyncExternalStore(subscribeTotTask, totTaskVersion);
  const task = liveTotTask(text, runId, messageId);
  if (!task) return null;
  const { reference, live } = task;
  const status = assistant && live ? live : null;
  return (
    <button
      type="button"
      data-tot-message-task
      aria-label={`Open task ${reference.title}${status ? `, ${status.working ? "working" : status.label}` : ""}`}
      className="mb-1 flex max-w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() =>
        window.parent.postMessage(
          { type: "tot-open-task", taskId: reference.taskId },
          location.origin,
        )
      }
    >
      {status ? (
        <TaskStatusMark live={status} />
      ) : (
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{reference.title}</span>
      {status ? (
        <span className="shrink-0">{status.working ? "Working" : status.label}</span>
      ) : null}
    </button>
  );
}
if (import.meta.env.VITE_TOT_CHAT === "1")
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== location.origin ||
      event.data?.type !== "tot-task-context" ||
      !Array.isArray(event.data.tasks)
    )
      return;
    setTotTaskContext(event.data.tasks as TotTaskLive[]);
  });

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
