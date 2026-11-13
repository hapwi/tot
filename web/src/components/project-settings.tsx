import { shortPath } from "@/lib/project-path";
import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import { post, type Project } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { AddProjectDialog } from "@/components/add-project-dialog";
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

function ImportSection({
  onboarding,
  control,
  children,
}: {
  onboarding: boolean;
  control: ReactNode;
  children: ReactNode;
}) {
  return onboarding ? (
    <div className="flex min-w-0 flex-col gap-4">
      {control}
      {children}
    </div>
  ) : (
    <SettingsRow
      title="Import from T3 Code"
      description="Reuse repository folders; existing threads stay in T3 Code."
      control={control}
    >
      {children}
    </SettingsRow>
  );
}

export function ProjectSettings({
  onError,
  onboarding = false,
  importOpen,
  onImportChange,
}: {
  onError: (message: string) => void;
  onboarding?: boolean;
  importOpen?: boolean;
  onImportChange?: (open: boolean) => void;
}) {
  const view = useSetting<Projects>(settingsSources.projects, (error) => onError(error.message));
  const known = useKnownProjects();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const connecting = importOpen ?? importing;
  function setConnecting(open: boolean) {
    setImporting(open);
    onImportChange?.(open);
  }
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
      bare={onboarding}
      title={
        onboarding ? (hasProjects && !connecting ? "Added projects" : undefined) : "Your projects"
      }
      action={
        (!onboarding || (hasProjects && !connecting)) && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !view?.ready}
            onClick={() => setAdding(true)}
          >
            <PlusIcon /> Add project
          </Button>
        )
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
      {<ProjectSettingsButton2 sectionState={{ view, onboarding, connecting, busy, setAdding }} />}
      {!(onboarding && connecting) &&
        view?.projects.map((project) => (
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
      <ProjectSettingsImportSection
        sectionState={{
          onboarding,
          connecting,
          busy,
          view,
          action,
          setEndpoint,
          endpoint,
          setConnecting,
          setAuthUrl,
          authUrl,
        }}
      />
    </SettingsSection>
  );
}

function ProjectSettingsDetails({
  sectionState,
}: {
  sectionState: {
    onboarding: Parameters<typeof ProjectSettingsButton>[0]["sectionState"]["onboarding"];
    view: Parameters<typeof ProjectSettingsButton>[0]["sectionState"]["view"];
  };
}) {
  const { onboarding, view } = sectionState;
  return (
    <span className={onboarding ? "flex min-w-0 flex-1 flex-col gap-1" : undefined}>
      <span>
        {view?.importSource?.connected
          ? "Import projects"
          : view?.importSource?.endpoint
            ? "Reconnect T3 Code"
            : onboarding
              ? "Import from T3 Code"
              : "Import"}
      </span>
      {onboarding && (
        <span className="text-xs leading-relaxed font-normal text-muted-foreground">
          Use your existing repository folders
        </span>
      )}
    </span>
  );
}

function ProjectSettingsButton({
  sectionState,
}: {
  sectionState: {
    onboarding: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["onboarding"];
    busy: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["busy"];
    view: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["view"];
    action: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["action"];
    setEndpoint: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["setEndpoint"];
    endpoint: Parameters<typeof ProjectSettingsImportSection>[0]["sectionState"]["endpoint"];
    setConnecting: Parameters<
      typeof ProjectSettingsImportSection
    >[0]["sectionState"]["setConnecting"];
  };
}) {
  const { onboarding, busy, view, action, setEndpoint, endpoint, setConnecting } = sectionState;
  return (
    <Button
      variant={onboarding ? "ghost" : "outline"}
      size={onboarding ? "default" : "sm"}
      className={
        onboarding
          ? "h-auto w-full justify-start gap-3 rounded-lg bg-muted/40 p-4 text-left whitespace-normal transition-colors"
          : undefined
      }
      disabled={busy || !view?.ready}
      onClick={() => {
        if (
          view?.importSource?.connected ||
          (!view?.importSource?.endpoint &&
            (view?.importSource?.projectCount || view?.importResult?.imported.length))
        )
          void action(async () => {
            await post("/api/projects/import", {});
          });
        else {
          setEndpoint(view?.importSource?.endpoint ?? endpoint);
          setConnecting(true);
        }
      }}
    >
      {onboarding && (
        <DownloadIcon data-icon="inline-start" className="shrink-0 text-muted-foreground" />
      )}
      <ProjectSettingsDetails sectionState={{ onboarding, view }} />
      {onboarding && <ChevronRightIcon data-icon="inline-end" className="text-muted-foreground" />}
    </Button>
  );
}

function ProjectSettingsImportSection({
  sectionState,
}: {
  sectionState: {
    onboarding: NonNullable<Parameters<typeof ProjectSettings>[0]["onboarding"]>;
    connecting: boolean;
    busy: boolean;
    view: Projects | undefined;
    action: (run: () => Promise<void>) => Promise<void>;
    setEndpoint: import("react").Dispatch<import("react").SetStateAction<string>>;
    endpoint: string;
    setConnecting: (open: boolean) => void;
    setAuthUrl: import("react").Dispatch<import("react").SetStateAction<string | null>>;
    authUrl: string | null;
  };
}) {
  const {
    onboarding,
    connecting,
    busy,
    view,
    action,
    setEndpoint,
    endpoint,
    setConnecting,
    setAuthUrl,
    authUrl,
  } = sectionState;
  return (
    <ImportSection
      onboarding={onboarding}
      control={
        !(onboarding && connecting) && (
          <ProjectSettingsButton
            sectionState={{
              onboarding,
              busy,
              view,
              action,
              setEndpoint,
              endpoint,
              setConnecting,
            }}
          />
        )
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
              Keep T3 Code open on this host and approve read-only access. For approval from another
              device, use T3 Code’s private HTTPS address.
            </FieldDescription>
          </Field>
          <Button
            disabled={busy}
            className={onboarding ? "w-full" : "self-start"}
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
    </ImportSection>
  );
}

function ProjectSettingsButton2({
  sectionState,
}: {
  sectionState: {
    view: Projects | undefined;
    onboarding: NonNullable<Parameters<typeof ProjectSettings>[0]["onboarding"]>;
    connecting: boolean;
    busy: boolean;
    setAdding: import("react").Dispatch<import("react").SetStateAction<boolean>>;
  };
}) {
  const { view, onboarding, connecting, busy, setAdding } = sectionState;
  return (
    view?.ready &&
    !view.projects.length &&
    !(onboarding && connecting) &&
    (onboarding ? (
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() => setAdding(true)}
        className="h-auto w-full justify-start gap-3 rounded-lg bg-muted/40 p-4 text-left whitespace-normal transition-colors"
      >
        <FolderIcon data-icon="inline-start" className="shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span>Add a project folder</span>
          <span className="text-xs leading-relaxed font-normal text-muted-foreground">
            Choose a repository on your Tot host
          </span>
        </span>
        <ChevronRightIcon data-icon="inline-end" className="text-muted-foreground" />
      </Button>
    ) : (
      <div className="flex flex-col items-start gap-2 px-4 py-4 text-sm">
        <p className="text-muted-foreground">Add a repository folder from this host to start</p>
      </div>
    ))
  );
}
