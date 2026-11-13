/** Inert visual fixture: API responses and setting writes are supplied by the browser harness. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppsConnections } from "../../web/src/components/apps-connections";
import { ModelPicker } from "../../web/src/components/model-picker";
import { ProjectSettings } from "../../web/src/components/project-settings";
import { TotHostLinksSettings } from "../../web/src/components/tot-host-links";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import "../../web/src/index.css";
const discovery = {
  runtimeMode: "approval-required",
  projects: [],
  providers: [
    {
      providerInstanceId: "codex",
      driverKind: "codex",
      displayName: "Codex",
      canRunChildTask: true,
      runtimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      models: Array.from({ length: 20 }, (_, index) => ({
        id: `model-${index}`,
        label: index === 0 ? "GPT-6.1 Terra" : `Model ${index + 1}`,
        options: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: ["low", "medium", "high", "xhigh", "max", "ultra"].map((id) => ({
              id,
              label: id === "xhigh" ? "Extra high" : id[0].toUpperCase() + id.slice(1),
            })),
          },
        ],
      })),
    },
  ],
};
const shell = new TotStore();
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    instanceId: "fixture",
    discovery,
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model-0",
      modelTitle: "GPT-6.1 Terra",
      runtimeMode: "approval-required",
      options: { effort: "high" },
    },
    coordinator: { backend: "tot-t3", composerCatalog: discovery },
  },
});
function Fixture() {
  const [instance, setInstance] = useState("codex"),
    [error, setError] = useState("");
  const page = new URLSearchParams(location.search).get("page") ?? "apps";
  return (
    <TotStoreContext.Provider value={shell}>
      <PreferencesProvider saved={{ theme: "dark", hapstack: true }}>
        <TooltipProvider>
          <main className="mx-auto max-w-4xl p-6">
            {page === "apps" && (
              <AppsConnections
                active
                instanceId={instance}
                onInstanceChange={setInstance}
                onOpenProviders={() => {}}
              />
            )}
            {page === "controls" && (
              <div className="flex h-[500px] items-end justify-center">
                <ModelPicker composer onError={setError} onChanged={() => {}} />
              </div>
            )}
            {page === "projects" && <ProjectSettings onError={setError} />}
            {page === "hosts" && <TotHostLinksSettings manage onError={setError} />}
            {error && <p role="alert">{error}</p>}
          </main>
        </TooltipProvider>
      </PreferencesProvider>
    </TotStoreContext.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
