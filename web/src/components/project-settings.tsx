import { shortPath } from "@/lib/project-path";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  MoreHorizontalIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import { getJson, post, relativeTime, type Project } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { AddProjectDialog } from "@/components/add-project-dialog";
import { ProjectFavicon } from "@/components/agent-task";
import { useKnownProjects } from "@/state/selectors";
import type { EnvironmentsView } from "../../../src/shared/environments";
import type {
  ProjectInspection,
  ProjectStorageCleanupResult,
} from "../../../src/shared/project-management";

type ImportResult = { imported: string[]; unavailable: { title: string; reason: string }[] };
/** Mirrors `ProjectImportSource` in src/projects.ts. Older hosts omit `state` and `lastImport`. */
export type ImportSource = {
  connected: boolean;
  endpoint: string | null;
  projectCount?: number;
  state?: "connected" | "expired" | "pending" | "disconnected" | "never";
  lastImport?: {
    at: number | null;
    endpoint: string | null;
    imported: number;
    unavailable: { title: string; reason: string }[];
  } | null;
};
type Projects = {
  ready: boolean;
  error: string | null;
  projects: Project[];
  importResult: ImportResult | null;
  importSource?: ImportSource;
};

const DEFAULT_ENDPOINT = "http://127.0.0.1:3773/mcp";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const hostOf = (endpoint: string | null | undefined) => {
  if (!endpoint) return null;
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
};

/** What the T3 Code row says and offers. T3 Code is only a source of project folders. */
export function importStatus(source: ImportSource | undefined, result: ImportResult | null) {
  const last =
    source?.lastImport ??
    (result
      ? {
          at: null,
          endpoint: null,
          imported: result.imported.length,
          unavailable: result.unavailable,
        }
      : null);
  const state =
    source?.state ??
    (source?.connected
      ? "connected"
      : source?.endpoint
        ? "expired"
        : last || source?.projectCount
          ? "disconnected"
          : "never");
  const badge = {
    connected: { text: "Connected", warn: false },
    expired: { text: "Approval expired", warn: true },
    pending: { text: "Waiting for approval", warn: true },
    disconnected: { text: "Not connected", warn: false },
    never: { text: "Not linked", warn: false },
  }[state];
  return {
    state,
    badge,
    endpoint: source?.endpoint ?? last?.endpoint ?? null,
    last,
    canImport: state === "connected",
    canDisconnect: state === "connected" || state === "expired" || state === "pending",
    connectLabel: state === "never" ? "Connect" : "Reconnect",
  };
}

function lastImportLine(last: NonNullable<ReturnType<typeof importStatus>["last"]>, now: number) {
  return [
    last.at
      ? `Last import ${relativeTime(new Date(last.at).toISOString(), now)}`
      : "Imported before",
    plural(last.imported, "folder"),
    last.unavailable.length > 0 && `${last.unavailable.length} unavailable`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ProjectSettings({
  onError,
  onboarding = false,
  compact = false,
  importOpen,
  onImportChange,
}: {
  onError: (message: string) => void;
  onboarding?: boolean;
  compact?: boolean;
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
  const [endpoint, setEndpoint] = useState(DEFAULT_ENDPOINT);
  const [managing, setManaging] = useState<ManageState | null>(null);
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
  const status = importStatus(view?.importSource, view?.importResult ?? null);
  // Onboarding re-imports the folders a migration already found when no T3 Code link is saved.
  const importsCached = status.canImport || (status.state === "disconnected" && !status.endpoint);
  function openConnect() {
    setEndpoint(status.endpoint ?? endpoint);
    setAuthUrl(null);
    setConnecting(true);
  }
  const connectForm = connecting && (
    <ConnectForm
      endpoint={endpoint}
      setEndpoint={setEndpoint}
      busy={busy}
      onboarding={onboarding}
      authUrl={authUrl}
      onCancel={onboarding ? undefined : () => setConnecting(false)}
      onConnect={() => {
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
      onRefresh={() => void action(async () => {})}
    />
  );
  const Row = compact ? PhoneProjectRow : SettingsRow;
  const projectsSection = (
    <SettingsSection
      className={compact ? "phone-project-list" : undefined}
      bare={onboarding}
      title={
        onboarding
          ? hasProjects && !connecting
            ? "Added projects"
            : undefined
          : compact
            ? "Repositories"
            : "Your projects"
      }
      action={
        (!onboarding || (hasProjects && !connecting)) && (
          <Button
            size="sm"
            variant={compact ? "ghost" : "outline"}
            disabled={busy || !view?.ready}
            onClick={() => setAdding(true)}
          >
            <PlusIcon /> Add project
          </Button>
        )
      }
    >
      <AddProjectDialog
        compact={compact}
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
      {compact && view && !view.ready && !view.error && !hasProjects && (
        <p className="px-3 py-2 text-sm text-muted-foreground" role="status">
          Connect the project backend on your Tot host to see repositories here.
        </p>
      )}
      {view?.ready &&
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
        ))}
      {!(onboarding && connecting) &&
        view?.projects.map((project) => (
          <Row
            key={project.id}
            control={
              !onboarding &&
              project.location !== "remote" && (
                <ProjectActions
                  project={project}
                  disabled={busy || !view?.ready}
                  state={managing?.projectId === project.id ? managing : null}
                  onChange={setManaging}
                  onError={onError}
                />
              )
            }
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
                    <ProjectPath project={project} home={home} wrap={compact} />
                  </span>
                </span>
              </span>
            }
          >
            {managing?.projectId === project.id && (
              <ProjectManagePanel
                project={project}
                state={managing}
                onChange={setManaging}
                onError={onError}
              />
            )}
          </Row>
        ))}
      {onboarding && (
        <div className="flex min-w-0 flex-col gap-4">
          {!connecting && (
            <Button
              variant="ghost"
              className="h-auto w-full justify-start gap-3 rounded-lg bg-muted/40 p-4 text-left whitespace-normal transition-colors"
              disabled={busy || !view?.ready}
              onClick={() => {
                if (importsCached)
                  void action(async () => {
                    await post("/api/projects/import", {});
                  });
                else openConnect();
              }}
            >
              <DownloadIcon data-icon="inline-start" className="shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span>
                  {importsCached
                    ? "Import projects"
                    : status.state === "never"
                      ? "Import from T3 Code"
                      : "Reconnect T3 Code"}
                </span>
                <span className="text-xs leading-relaxed font-normal text-muted-foreground">
                  Use your existing repository folders
                </span>
              </span>
              <ChevronRightIcon data-icon="inline-end" className="text-muted-foreground" />
            </Button>
          )}
          {connectForm}
          {view?.importResult && <ImportResultLines result={view.importResult} />}
        </div>
      )}
    </SettingsSection>
  );
  if (onboarding) return projectsSection;
  const importSection = (
    <T3CodeImport
      compact={compact}
      status={status}
      projectCount={view?.projects.length ?? 0}
      ready={Boolean(view?.ready)}
      busy={busy}
      connecting={connecting}
      connectForm={connectForm}
      onConnect={openConnect}
      onImport={() =>
        void action(async () => {
          await post("/api/projects/import", {});
        })
      }
      onDisconnect={() =>
        void action(async () => {
          await post("/api/projects/import/disconnect", {});
          setConnecting(false);
        })
      }
    />
  );
  return (
    <>
      {projectsSection}
      {compact ? (
        <details className="phone-project-import">
          <summary>
            <DownloadIcon aria-hidden />
            <span>Import from T3 Code</span>
            <ChevronRightIcon aria-hidden />
          </summary>
          {importSection}
        </details>
      ) : (
        importSection
      )}
    </>
  );
}

function ProjectPath({
  project,
  home,
  wrap,
}: {
  project: Project;
  home: string | null;
  wrap: boolean;
}) {
  const path =
    project.location === "remote"
      ? (project.remoteWorkspaceRoot ?? "On another computer")
      : shortPath(project.workspaceRoot ?? "", home);
  if (!wrap) return path;
  return path.split("/").map((part, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <>
          /<wbr />
        </>
      )}
      {part}
    </Fragment>
  ));
}

function PhoneProjectRow({
  title,
  control,
  children,
}: {
  title: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="phone-project-row">
      <div className="phone-project-identity">{title}</div>
      {control}
      {children && <div className="phone-project-detail">{children}</div>}
    </div>
  );
}

type ManageState =
  | { projectId: string; kind: "cleaning" }
  | { projectId: string; kind: "cleaned"; result: ProjectStorageCleanupResult }
  | { projectId: string; kind: "inspecting" }
  | { projectId: string; kind: "confirm"; inspection: ProjectInspection }
  | { projectId: string; kind: "deleting"; inspection: ProjectInspection }
  | { projectId: string; kind: "failed"; message: string };

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};

export function storageCleanupSummary(result: ProjectStorageCleanupResult) {
  if (result.removed === 0 && result.failed === 0)
    return result.kept
      ? `Nothing to clean. ${plural(result.kept, "worktree")} kept by your retention rules.`
      : "Nothing to clean.";
  return [
    result.removed > 0 &&
      `Removed ${plural(result.removed, "worktree")}${result.bytesFreed ? `, freed ${formatBytes(result.bytesFreed)}` : ""}.`,
    result.kept > 0 && `${result.kept} kept.`,
    result.failed > 0 && `${result.failed} could not be removed.`,
  ]
    .filter(Boolean)
    .join(" ");
}

function ProjectActions({
  project,
  disabled,
  state,
  onChange,
  onError,
}: {
  project: Project;
  disabled: boolean;
  state: ManageState | null;
  onChange: (state: ManageState | null) => void;
  onError: (message: string) => void;
}) {
  const working =
    state?.kind === "cleaning" || state?.kind === "inspecting" || state?.kind === "deleting";
  async function clean() {
    onChange({ projectId: project.id, kind: "cleaning" });
    try {
      const result = await post<ProjectStorageCleanupResult>("/api/projects/clean-storage", {
        projectId: project.id,
      });
      onChange({ projectId: project.id, kind: "cleaned", result });
    } catch (error) {
      onChange({
        projectId: project.id,
        kind: "failed",
        message: error instanceof Error ? error.message : "Storage was not cleaned.",
      });
    }
  }
  async function confirmDelete() {
    onChange({ projectId: project.id, kind: "inspecting" });
    try {
      const inspection = await post<ProjectInspection>("/api/projects/inspect", {
        projectId: project.id,
      });
      onChange({ projectId: project.id, kind: "confirm", inspection });
    } catch (error) {
      onChange(null);
      onError(error instanceof Error ? error.message : "Tot could not check this project.");
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={disabled || working}
          aria-label={`Manage ${project.title}`}
        >
          {working ? <Spinner /> : <MoreHorizontalIcon />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void clean()}>Clean storage</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void confirmDelete()}>
          Delete project…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Storage results, and the typed-name confirmation that deleting a project requires. */
function ProjectManagePanel({
  project,
  state,
  onChange,
  onError,
}: {
  project: Project;
  state: ManageState;
  onChange: (state: ManageState | null) => void;
  onError: (message: string) => void;
}) {
  const [typed, setTyped] = useState("");
  if (state.kind === "cleaning")
    return (
      <p className="text-xs text-muted-foreground" role="status">
        Cleaning this project’s finished worktrees…
      </p>
    );
  if (state.kind === "cleaned" || state.kind === "failed")
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
        <span className={state.kind === "failed" ? "text-destructive" : "text-muted-foreground"}>
          {state.kind === "failed" ? state.message : storageCleanupSummary(state.result)}
        </span>
        <Button size="xs" variant="ghost" onClick={() => onChange(null)}>
          Dismiss
        </Button>
      </div>
    );
  if (state.kind !== "confirm" && state.kind !== "deleting") return null;
  const { inspection } = state;
  const deleting = state.kind === "deleting";
  const threads = inspection.threads + inspection.archivedThreads;
  async function remove() {
    onChange({ projectId: project.id, kind: "deleting", inspection });
    try {
      await post("/api/projects/delete", { projectId: project.id, confirmTitle: typed });
      await loadSetting(settingsSources.projects);
      onChange(null);
    } catch (error) {
      onChange({ projectId: project.id, kind: "confirm", inspection });
      onError(error instanceof Error ? error.message : "The project was not deleted.");
    }
  }
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
      role="group"
      aria-label={`Delete ${inspection.title}`}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">
        Deletes <span className="font-medium text-foreground">{inspection.title}</span> from Tot
        with {threads ? `all ${plural(threads, "thread")}` : "no threads"}
        {inspection.archivedThreads > 0 && ` (${inspection.archivedThreads} archived)`}. This cannot
        be undone. The folder and its files stay on disk.
      </p>
      {inspection.activeWork > 0 ? (
        <p className="flex items-start gap-2 text-xs text-foreground" role="status">
          <TriangleAlertIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-(--tot-waiting)"
          />
          {plural(inspection.activeWork, "task")} still running. Stop the work before deleting.
        </p>
      ) : (
        <Field>
          <FieldLabel htmlFor={`delete-${project.id}`} className="text-xs font-normal">
            Type <span className="font-medium">{inspection.title}</span> to confirm
          </FieldLabel>
          <Input
            id={`delete-${project.id}`}
            autoComplete="off"
            value={typed}
            disabled={deleting}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && typed === inspection.title && !deleting) void remove();
            }}
          />
        </Field>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="destructive"
          disabled={deleting || inspection.activeWork > 0 || typed !== inspection.title}
          onClick={() => void remove()}
        >
          {deleting && <Spinner data-icon="inline-start" />}
          Delete project
        </Button>
        <Button size="sm" variant="ghost" disabled={deleting} onClick={() => onChange(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function ConnectForm({
  endpoint,
  setEndpoint,
  busy,
  onboarding,
  authUrl,
  onConnect,
  onCancel,
  onRefresh,
}: {
  endpoint: string;
  setEndpoint: (value: string) => void;
  busy: boolean;
  onboarding: boolean;
  authUrl: string | null;
  onConnect: () => void;
  onCancel?: () => void;
  onRefresh: () => void;
}) {
  return (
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
      <div className={onboarding ? "flex flex-col gap-2" : "flex gap-2"}>
        <Button disabled={busy} className={onboarding ? "w-full" : undefined} onClick={onConnect}>
          Connect and import
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {authUrl && (
        <p className="text-sm text-muted-foreground">
          <a href={authUrl} target="_blank" rel="noreferrer" className="underline">
            Open project approval
          </a>
          , then return here.{" "}
          <Button variant="link" size="sm" onClick={onRefresh}>
            Refresh projects
          </Button>
        </p>
      )}
    </div>
  );
}

function ImportResultLines({ result }: { result: ImportResult }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground" role="status">
      <p>{result.imported.length} projects imported.</p>
      {result.unavailable.map((row) => (
        <p key={row.title}>
          {row.title}: {row.reason}
        </p>
      ))}
    </div>
  );
}

/** Earlier external T3 work kept readable after Tot took over project execution. */
function usePreviousT3Work() {
  const [history, setHistory] = useState<{ endpoint: string | null; runs: number } | null>(null);
  useEffect(() => {
    let live = true;
    void getJson<EnvironmentsView>("/api/environments")
      .then((view) => {
        const rows = view.environments.filter((env) => env.historical);
        if (live && rows.length)
          setHistory({
            endpoint: rows[0]!.endpoint,
            runs: rows.reduce((sum, env) => sum + env.workCount, 0),
          });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return history;
}

function T3CodeImport({
  compact,
  status,
  projectCount,
  ready,
  busy,
  connecting,
  connectForm,
  onConnect,
  onImport,
  onDisconnect,
}: {
  compact: boolean;
  status: ReturnType<typeof importStatus>;
  projectCount: number;
  ready: boolean;
  busy: boolean;
  connecting: boolean;
  connectForm: ReactNode;
  onConnect: () => void;
  onImport: () => void;
  onDisconnect: () => void;
}) {
  const history = usePreviousT3Work();
  const [confirming, setConfirming] = useState(false);
  const [now] = useState(Date.now);
  const where = hostOf(status.endpoint);
  return (
    <SettingsSection
      title={compact ? undefined : "Import from T3 Code"}
      description="Copies registered project folders into Tot. Threads and runs stay in T3 Code, and Tot never sends it new work."
    >
      <SettingsRow
        description={
          compact
            ? "Copy project folders from T3 Code. Existing threads and runs stay there."
            : undefined
        }
        title={
          <span className="flex min-w-0 items-center gap-3">
            <span className="tot-card-tile size-8">
              <DownloadIcon className="size-4" />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">T3 Code</span>
                <Badge variant={status.badge.warn ? "outline" : "secondary"}>
                  {status.badge.text}
                </Badge>
              </span>
              <span className="truncate text-xs font-normal text-muted-foreground">
                {[where, status.last ? lastImportLine(status.last, now) : "Never imported"]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </span>
        }
        control={
          !connecting &&
          !confirming && (
            <>
              {status.canImport ? (
                <Button size="sm" variant="outline" disabled={busy || !ready} onClick={onImport}>
                  Import again
                </Button>
              ) : (
                <Button size="sm" variant="outline" disabled={busy || !ready} onClick={onConnect}>
                  {status.connectLabel}
                </Button>
              )}
              {status.canDisconnect && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  Disconnect…
                </Button>
              )}
            </>
          )
        }
      >
        {confirming && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Tot forgets its read-only access to T3 Code.{" "}
              {projectCount > 0 && `Your ${plural(projectCount, "project")} stay. `}
              Earlier runs keep their references.
            </span>
            <Button
              size="xs"
              variant="destructive"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                onDisconnect();
              }}
            >
              Disconnect
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </div>
        )}
        {connectForm}
        {status.last && status.last.unavailable.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {plural(status.last.unavailable.length, "folder")} not imported
            </summary>
            <ul className="mt-2 flex flex-col gap-1">
              {status.last.unavailable.map((row) => (
                <li key={row.title}>
                  <span className="text-foreground">{row.title}</span>: {row.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </SettingsRow>
      {history && (
        <SettingsRow
          title={
            <span className="flex min-w-0 items-center gap-3">
              <span className="tot-card-tile size-8">
                <ArchiveIcon className="size-4" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate">Earlier T3 work</span>
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {[hostOf(history.endpoint), plural(history.runs, "saved run")]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </span>
          }
          description="Runs started before Tot ran projects itself stay readable here. Kept for history; it never takes new work."
        />
      )}
    </SettingsSection>
  );
}
