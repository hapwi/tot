import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SettingsDialog, type SettingsTab } from "@/components/settings-dialog";
import { PreferencesProvider } from "@/components/preferences";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isRoutineReference, withRoutineLinks } from "@/lib/chat/routine-references";
import { useVisualViewport } from "@/hooks/use-visual-viewport";
import { connectNativePanels, type Machine } from "@/lib/machines";
import { TotStore, TotStoreContext } from "@/state/tot-store";
import { TaskReview } from "@/components/task-review";
import { TaskEvents } from "@/components/task-events";
import { useTaskDetail } from "@/components/work-summary";
import { useLoaded, useSavedPreferences, useStateError } from "@/state/selectors";
import "@/index.css";
import "@/themes.css";
import "./panel.css";

interface PanelHost {
  context: { postMessage(value: null): Promise<Omit<Machine, "accessToken">> };
  request: {
    postMessage(value: {
      path: string;
      method: string;
      body?: string;
    }): Promise<{ status: number; json?: string; base64?: string; type?: string }>;
  };
  copy: { postMessage(value: string): Promise<void> };
  proof: { postMessage(id: string): Promise<void> };
  compose: { postMessage(text: string): Promise<void> };
  navigate: { postMessage(page: string): void };
}

const host = (window as unknown as { webkit: { messageHandlers: PanelHost } }).webkit
  .messageHandlers;
const store = new TotStore();
const fragment = decodeURIComponent(location.hash.slice(1));
const page = fragment.split("/", 1)[0];
const item = fragment.slice(page.length + 1);
document.documentElement.dataset.panel = page;

function Review({ id }: { id: string }) {
  const { task, error, loading } = useTaskDetail(id);
  return (
    <>
      {task ? (
        <TaskReview task={task} />
      ) : (
        <p role="status">{error ?? (loading ? "Loading review…" : "Task unavailable.")}</p>
      )}
      <TaskEvents taskId={id} />
    </>
  );
}

function Panel() {
  useVisualViewport();
  const loaded = useLoaded();
  const failure = useStateError();
  const preferences = useSavedPreferences();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    void store.refresh();
    // Swift owns the live stream. Refresh the open panel only when its host changes.
    const refresh = () => void store.refresh();
    window.addEventListener("tot-host-change", refresh);
    const report = (event: Event) => setNotice((event as CustomEvent<string>).detail);
    window.addEventListener("tot-panel-error", report);
    return () => {
      window.removeEventListener("tot-host-change", refresh);
      window.removeEventListener("tot-panel-error", report);
    };
  }, []);
  return (
    <>
      {(notice || failure) && (
        <p role="alert" className="mb-3 text-destructive">
          {notice || failure}{" "}
          <button
            onClick={() => {
              setNotice("");
              void store.refresh();
            }}
          >
            Retry
          </button>
        </p>
      )}
      {loaded ? (
        <PreferencesProvider saved={preferences}>
          <TooltipProvider>
            {page === "review" ? (
              <Review id={item} />
            ) : (
              <SettingsDialog
                embedded
                open
                initialAppsProvider={page === "apps" ? item : undefined}
                onOpenProviderApps={(id) => host.navigate.postMessage("apps/" + id)}
                tab={page as SettingsTab}
                onTabChange={(next) => host.navigate.postMessage(next)}
                onOpenChange={() => {}}
                onError={setNotice}
                refresh={store.refresh}
              />
            )}
          </TooltipProvider>
        </PreferencesProvider>
      ) : (
        !failure && <p role="status">Loading…</p>
      )}
    </>
  );
}

/**
 * Settings never show conversation history or worker activity. The full snapshot carries every
 * work record (~13 MB on a busy host), which outlasts the store's 15 s timeout over a phone link.
 * The host's native view keeps settings metadata and assignments and drops chat rows and activity.
 */
function panelPath(path: string) {
  if (path === "/api/state") return "/api/state?messages=1&native=1";
  if (path.startsWith("/api/state/delta?") && !/[?&]native=1(&|$)/.test(path))
    return path + "&native=1";
  return path;
}

async function start() {
  const writeText = (text: string) => host.copy.postMessage(text);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const machine = await host.context.postMessage(null);
  connectNativePanels(machine, async (path, options = {}) => {
    options.signal?.throwIfAborted();
    const value = await host.request.postMessage({
      path: panelPath(path),
      method: options.method ?? "GET",
      ...(typeof options.body === "string" ? { body: options.body } : {}),
    });
    options.signal?.throwIfAborted();
    if (value.base64 !== undefined)
      return new Response(Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)), {
        status: value.status,
        headers: { "Content-Type": value.type ?? "application/octet-stream" },
      });
    return new Response(value.json, {
      status: value.status,
      headers: { "Content-Type": "application/json" },
    });
  });
  const compose = (text: string) =>
    void host.compose.postMessage(text).catch((error: Error) => {
      window.dispatchEvent(new CustomEvent("tot-panel-error", { detail: error.message }));
    });
  window.addEventListener("tot-show-proof", (event) => {
    const { detail } = event as CustomEvent<unknown>;
    if (typeof detail === "string")
      void host.proof
        .postMessage(detail)
        .catch((error: Error) =>
          window.dispatchEvent(new CustomEvent("tot-panel-error", { detail: error.message })),
        );
  });
  window.addEventListener("tot-compose", (event) => {
    const { detail } = event as CustomEvent<unknown>;
    if (typeof detail === "string") compose(detail);
  });
  window.addEventListener("tot-routine-reference", (event) => {
    const { detail } = event as CustomEvent<unknown>;
    if (isRoutineReference(detail)) compose(withRoutineLinks("", [detail]));
  });
  createRoot(document.getElementById("root")!).render(
    <TotStoreContext.Provider value={store}>
      <Panel />
    </TotStoreContext.Provider>,
  );
}
void start().catch((error: Error) => {
  document.getElementById("root")!.textContent = error.message;
});
