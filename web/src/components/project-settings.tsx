import { useEffect, useState } from "react";
import { FolderIcon, PlusIcon, TriangleAlertIcon } from "@/components/icons";
import { post, type Project } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { AddProjectDialog, shortPath } from "@/components/add-project-dialog";
import { ProjectFavicon } from "@/components/agent-task";
import { useKnownProjects } from "@/state/selectors";

type ImportResult = { imported: string[]; unavailable: { title: string; reason: string }[] };
type Projects = {
  ready: boolean;
  error: string | null;
  projects: Project[];
  importResult: ImportResult | null;
};

export function ProjectSettings({ onError }: { onError: (message: string) => void }) {
  const view = useSetting<Projects>(settingsSources.projects, (error) => onError(error.message));
  const known = useKnownProjects();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState<string | null>(null);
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
  // The host's home folder, so rows can show `~/github/tot` instead of the full path.
  const hasProjects = Boolean(view?.projects.length);
  useEffect(() => {
    if (!hasProjects || home !== null) return;
    void post<{ home: string }>("/api/projects/browse", { path: "" })
      .then((result) => setHome(result.home))
      .catch(() => setHome(""));
  }, [hasProjects, home]);
  return (
    <SettingsSection
      title="Projects"
      icon={<FolderIcon />}
      action={
        <Button size="sm" variant="outline" disabled={busy || !view?.ready} onClick={() => setAdding(true)}>
          <PlusIcon /> Add project
        </Button>
      }
    >
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdd={async (input) => {
          await post("/api/projects/add", input);
          await loadSetting<Projects>(settingsSources.projects);
        }}
      />
      {view?.error && (
        <p className="flex items-start gap-2 px-4 py-3 text-sm text-muted-foreground" role="status">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-(--tot-waiting)" />
          {view.error}
        </p>
      )}
      {view?.ready && !view.projects.length && (
        <div className="flex flex-col items-start gap-2 px-4 py-4 text-sm">
          <p className="text-muted-foreground">No projects yet. Add a folder from the Tot host to start.</p>
          <Button size="sm" onClick={() => setAdding(true)}>
            <PlusIcon /> Add project
          </Button>
        </div>
      )}
      {view?.projects.map((project) => (
        <SettingsRow
          key={project.id}
          title={
            <span className="flex items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50">
                <ProjectFavicon
                  project={known.find((item) => item.id === project.id) ?? project}
                  className="size-4"
                />
              </span>
              {project.title}
            </span>
          }
          description={<span className="font-mono text-xs">{shortPath(project.workspaceRoot ?? "", home)}</span>}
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
