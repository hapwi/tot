import { useEffect, useState } from "react";
import { FolderIcon, PlusIcon } from "@/components/icons";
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
  const [adding, setAdding] = useState(false);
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
  const showForm = adding || Boolean(view?.ready && !view.projects.length);
  return (
    <SettingsSection
      title="Projects"
      icon={<FolderIcon />}
      action={
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !view?.ready}
          aria-expanded={showForm}
          onClick={() => setAdding((value) => !value)}
        >
          <PlusIcon /> Add project
        </Button>
      }
    >
      {view?.error && (
        <p className="px-4 py-3 text-sm text-destructive" role="status">
          {view.error}
        </p>
      )}
      {showForm && (
        <form
          className="flex flex-col gap-4 px-4 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void action(async () => {
              await post("/api/projects/add", { workspaceRoot, title });
              setRoot("");
              setTitle("");
              setAdding(false);
            });
          }}
        >
          <p className="text-sm font-medium">Add a repository folder</p>
          <Field>
            <FieldLabel htmlFor="tot-project-folder">Project folder</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="tot-project-folder"
                autoFocus
                value={workspaceRoot}
                onChange={(event) => setRoot(event.target.value)}
                placeholder="Absolute folder path on the Tot host"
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
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={busy || !view?.ready || !workspaceRoot.trim()}>
              Add project
            </Button>
            {view?.projects.length ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setAdding(false)}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      )}
      {view?.projects.map((project) => (
        <SettingsRow
          key={project.id}
          title={
            <span className="flex items-center gap-2">
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
              {project.title}
            </span>
          }
          description={project.workspaceRoot}
        />
      ))}
      <details className="px-4 py-3 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Import from T3 Code</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          Add previously connected repository folders. Code and existing threads stay in place.
        </p>
        <Button
          className="mt-3"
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
        {view?.importResult && (
          <div className="mt-3 space-y-1 text-xs text-muted-foreground" role="status">
            <p>{view.importResult.imported.length} projects imported.</p>
            {view.importResult.unavailable.map((row) => (
              <p key={row.title}>
                {row.title}: {row.reason}
              </p>
            ))}
          </div>
        )}
      </details>
    </SettingsSection>
  );
}
