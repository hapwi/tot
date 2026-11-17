import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AddProjectDialog } from "../../web/src/components/add-project-dialog";
import { PluginDetailDialog } from "../../web/src/components/plugin-detail-dialog";
import { usePushNavigation } from "../../web/src/hooks/use-push-navigation";
import { useVisualViewport } from "../../web/src/hooks/use-visual-viewport";
import "../../web/src/index.css";

function PushNavigationFixture() {
  const [ready, setReady] = useState(false);
  const [opened, setOpened] = useState<string[]>([]);
  usePushNavigation(
    ready,
    "fixture-environment",
    "fixture-instance",
    (id) => setOpened((threads) => [...threads, id]),
    (error) => setOpened((threads) => [...threads, error]),
  );
  return (
    <>
      <button onClick={() => setReady(true)}>Connect host</button>
      <output data-testid="opened-threads">{opened.join(", ")}</output>
    </>
  );
}

function Fixture() {
  const [project, setProject] = useState(false);
  const [plugin, setPlugin] = useState(false);
  useVisualViewport();
  return (
    <>
      <button onClick={() => setProject(true)}>Open projects</button>
      <button onClick={() => setPlugin(true)}>Open plugin</button>
      <PushNavigationFixture />
      <AddProjectDialog
        open={project}
        onOpenChange={setProject}
        onAdd={async () => {
          throw Error("Fixture must not add projects");
        }}
      />
      <PluginDetailDialog
        instanceId="fixture"
        pluginId={plugin ? "fixture" : null}
        initial={null}
        canInstall={false}
        pending={null}
        message={null}
        onOpenChange={setPlugin}
        onInstall={() => {
          throw Error("Fixture must not install plugins");
        }}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
