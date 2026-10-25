import { useEffect, useState } from "react";
import { FolderIcon } from "lucide-react";
import { post, type Project } from "@/lib/api";
import { desktopBridge } from "@/lib/workbench-bridge";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";

type ImportResult = { imported: string[]; unavailable: { title: string; reason: string }[] };
type Projects = {
  ready: boolean;
  error: string | null;
  projects: Project[];
  importResult: ImportResult | null;
};

export function ProjectSettings({ onError }: { onError: (message: string) => void }) {
  const view = useSetting<Projects>(settingsSources.projects, (error) => onError(error.message));
  const [workspaceRoot, setRoot] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [canChoose, setCanChoose] = useState(false);
  useEffect(() => {
    let active = true;
    const bridge = desktopBridge();
    if (bridge?.chooseProjectFolder)
      void bridge
        .getState()
        .then((state) => {
          if (active) setCanChoose(state.previewHost?.locality === "service-host");
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      await loadSetting<Projects>(settingsSources.projects);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Tot could not save the project.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsSection title="Projects" icon={<FolderIcon />}>
      <SettingsRow
        title="Tot owns your projects"
        description="Project threads run in Tot, independently of your main conversation. T3 Code keeps its own threads and settings."
      />
      {view?.error && (
        <p className="text-sm text-destructive" role="status">
          {view.error}
        </p>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void action(async () => {
            await post("/api/projects/add", { workspaceRoot, title });
            setRoot("");
            setTitle("");
          });
        }}
      >
        <Field>
          <FieldLabel htmlFor="tot-project-folder">Project folder</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="tot-project-folder"
              value={workspaceRoot}
              onChange={(event) => setRoot(event.target.value)}
              placeholder="/home/you/projects/my-app"
              required
              disabled={busy || !view?.ready}
            />
            {canChoose && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || !view?.ready}
                onClick={() =>
                  void action(async () => {
                    const path = await desktopBridge()?.chooseProjectFolder?.();
                    if (path) setRoot(path);
                  })
                }
              >
                Browse…
              </Button>
            )}
          </div>
          <FieldDescription>
            Use an existing folder on the Tot host. The code stays in that folder.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="tot-project-name">Name (optional)</FieldLabel>
          <Input
            id="tot-project-name"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={busy || !view?.ready}
          />
        </Field>
        <Button
          className="self-start"
          type="submit"
          disabled={busy || !view?.ready || !workspaceRoot.trim()}
        >
          Add project
        </Button>
      </form>
      <SettingsRow
        title="Existing T3 projects"
        description="Register your previously connected repositories in Tot. Code and T3 threads stay where they are."
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !view?.ready}
            onClick={() =>
              void action(async () => {
                await post("/api/projects/import", {});
              })
            }
          >
            Import projects
          </Button>
        }
      />
      {view?.importResult && (
        <div className="text-sm text-muted-foreground" role="status">
          <p>{view.importResult.imported.length} projects imported.</p>
          {view.importResult.unavailable.map((row) => (
            <p key={row.title}>
              {row.title}: {row.reason}
            </p>
          ))}
        </div>
      )}
      {view?.projects.map((project) => (
        <SettingsRow key={project.id} title={project.title} description={project.workspaceRoot} />
      ))}
      {view?.ready && !view.projects.length && (
        <p className="text-sm text-muted-foreground">No projects yet. Add a folder above.</p>
      )}
    </SettingsSection>
  );
}
