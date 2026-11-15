import { createRoot } from "react-dom/client";
import { useSurfaceLabel } from "../../web/src/components/workbench/surface-label";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import type { Surface } from "../../web/src/lib/workbench";
import "../../web/src/index.css";

const tab = (id: string, title: string, origin: "tot" | "user", loading = false) => ({
  id,
  projectId: null,
  url: "http://localhost:3159/",
  title,
  loading,
  canGoBack: false,
  canGoForward: false,
  error: null,
  favicon: null,
  origin,
});
const snapshot = {
  version: 2,
  platform: "linux",
  nativePreview: true,
  tabs: [
    tab("agent", "2026 NFL Pick'em Pool", "tot"),
    tab("loading", "Loading page", "tot", true),
    tab("user", "New tab", "user"),
  ],
  activeTabId: "agent",
};
Object.assign(window, {
  totDesktop: { subscribe: () => () => {}, getState: async () => snapshot },
});
const shell = new TotStore();
Object.assign(shell.getState(), { loaded: true, meta: { coordinator: { backend: "tot-t3" } } });

function Tab({ tabId }: { tabId: string }) {
  const surface: Surface = {
    id: `browser:${tabId}`,
    kind: "browser",
    tabId,
    pending: false,
    projectId: null,
  };
  const { label, icon, live, title } = useSurfaceLabel(surface);
  return (
    <div
      data-tab={tabId}
      title={title}
      className="tot-tab flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 text-ui"
    >
      <span
        aria-hidden
        className="relative flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5"
      >
        {icon}
        {live && (
          <span className="tot-tab-live absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full" />
        )}
      </span>
      <span className="truncate">{label}</span>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider
      saved={{
        theme: new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark",
      }}
    >
      <main className="flex gap-2 bg-background p-4">
        <Tab tabId="agent" />
        <Tab tabId="loading" />
        <Tab tabId="user" />
      </main>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
