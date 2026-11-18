/** Inert visual fixture for the Settings dialog: every API response comes from the browser harness. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SettingsDialog, type SettingsTab } from "../../web/src/components/settings-dialog";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import "../../web/src/index.css";

const params = new URLSearchParams(location.search);
const shell = new TotStore();
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    instanceId: "fixture",
    service: { version: params.get("host") ?? "0.27.0" },
    discovery: { runtimeMode: "approval-required", projects: [], providers: [] },
    selection: null,
    coordinator: { backend: "tot-t3" },
  },
});
if (params.get("light") !== null) document.documentElement.classList.remove("dark");
else document.documentElement.classList.add("dark");

function Fixture() {
  const [tab, setTab] = useState<SettingsTab>((params.get("tab") as SettingsTab) ?? "routines");
  const [error, setError] = useState("");
  return (
    <TotStoreContext.Provider value={shell}>
      <PreferencesProvider saved={{ theme: params.get("light") !== null ? "light" : "dark" }}>
        <TooltipProvider delayDuration={0}>
          <SettingsDialog
            open
            onOpenChange={() => {}}
            tab={tab}
            onTabChange={setTab}
            onError={setError}
            refresh={async () => {}}
          />
          {error && (
            <p role="status" data-fixture-error className="fixed bottom-0 left-0 z-[100]">
              {error}
            </p>
          )}
        </TooltipProvider>
      </PreferencesProvider>
    </TotStoreContext.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
