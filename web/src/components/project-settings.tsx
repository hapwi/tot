import { useEffect, useState } from "react";
import { PlusIcon, TriangleAlertIcon } from "@/components/icons";
import { post, type Project } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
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
  importSource?: { connected: boolean; endpoint: string | null; projectCount?: number };
};

export function ProjectSettings({ onError }: { onError: (message: string) => void }) {
  const view = useSetting<Projects>(settingsSources.projects, (error) => onError(error.message));
  const known = useKnownProjects();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [endpoint, setEndpoint] = useState("http://127.0.0.1:3773/mcp");
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  useEffect(() => {
    const refresh = () => {
      void loadSetting<Projects>(settingsSources.projects).catch(() => {});
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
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
      title="Your projects"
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
            <span className="flex min-w-0 items-center gap-3">
              <span className="tot-card-tile size-8">
                <ProjectFavicon
                  project={known.find((item) => item.id === project.id) ?? project}
                  className="size-4"
                />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{project.title}</span>
                  {project.location === "remote" && (
                    <span className="tot-status-chip text-muted-foreground before:hidden">
                      Remote
                    </span>
                  )}
                </span>
                <span className="truncate font-mono text-ui-2xs font-normal text-muted-foreground">
                  {project.location === "remote"
                    ? (project.remoteWorkspaceRoot ?? "On another computer")
                    : shortPath(project.workspaceRoot ?? "", home)}
                </span>
              </span>
            </span>
          }
        />
      ))}
      <SettingsRow
        title="Import from T3 Code"
        description="Add previously connected repository folders. Code and existing threads stay in place."
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !view?.ready}
            onClick={() =>
              void action(async () => {
                if (
                  view?.importSource?.connected ||
                  (!view?.importSource?.endpoint && (view?.importSource?.projectCount || view?.importResult?.imported.length))
                )
                  await post("/api/projects/import", {});
                else { setEndpoint(view?.importSource?.endpoint ?? endpoint); setConnecting(true); }
              })
            }
          >
            {view?.importSource?.connected ? "Import projects" : view?.importSource?.endpoint ? "Reconnect T3 Code" : "Import from T3 Code"}
          </Button>
        }
      >
        {connecting && (
          <div className="flex flex-col gap-3">
            <Field>
              <FieldLabel htmlFor="project-import-address">T3 Code address on this host</FieldLabel>
              <Input
                id="project-import-address"
                type="url"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
              <FieldDescription>
                Keep T3 Code open on the Tot host. Approve read-only access to its registered
                projects. Tot will use the same folders; existing T3 threads stay in T3 Code.
                For approval from another device, use T3 Code’s private HTTPS address.
              </FieldDescription>
            </Field>
            <Button
              disabled={busy}
              className="self-start"
              onClick={() => {
                const popup = window.open("about:blank", "_blank");
                if (popup) popup.opener = null;
                void action(async () => {
                  try {
                    const result = await post<{ url: string }>("/api/projects/import/connect", {
                      endpoint,
                    });
                    setAuthUrl(result.url);
                    if (popup) popup.location.href = result.url;
                  } catch (error) {
                    popup?.close();
                    throw error;
                  }
                });
              }}
            >
              Connect and import
            </Button>
            {authUrl && (
              <p className="text-sm text-muted-foreground">
                <a href={authUrl} target="_blank" rel="noreferrer" className="underline">
                  Open project approval
                </a>
                , then return here.{" "}
                <Button variant="link" size="sm" onClick={() => void action(async () => {})}>
                  Refresh projects
                </Button>
              </p>
            )}
          </div>
        )}
        {view?.importResult && (
          <div className="space-y-1 text-xs text-muted-foreground" role="status">
            <p>{view.importResult.imported.length} projects imported.</p>
            {view.importResult.unavailable.map((row) => (
              <p key={row.title}>
                {row.title}: {row.reason}
              </p>
            ))}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
