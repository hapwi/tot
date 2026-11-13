import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AddProjectDialog } from "../../web/src/components/add-project-dialog";
import { PluginDetailDialog } from "../../web/src/components/plugin-detail-dialog";
import { useVisualViewport } from "../../web/src/hooks/use-visual-viewport";
import "../../web/src/index.css";

function Fixture() {
  const [project, setProject] = useState(false);
  const [plugin, setPlugin] = useState(false);
  useVisualViewport();
  return (
    <>
      <button onClick={() => setProject(true)}>Open projects</button>
      <button onClick={() => setPlugin(true)}>Open plugin</button>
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
