// Tot owns these routines. Chat manages them; this surface shows their saved schedules and status.
import { useCallback, useEffect, useState } from "react";
import { usePersonas } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { AppMentionChips } from "./chat/app-mentions";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  PenLineIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "@/components/icons";

import {
  getJson,
  post,
  relativeTime,
  type Project,
  type Routine,
  type RoutinesResponse,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { settingsSources, useSetting } from "@/lib/settings-data";
import { RoutineEditor } from "@/components/routine-editor";
import { cadence } from "@/lib/routine-presentation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsEmpty, SettingsSectionHeader } from "@/components/settings-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

/** Who runs a routine: an Act As persona, a project worker, or Tot itself. */
function Owner({ task, projects }: { task: Routine; projects: Project[] }) {
  const persona = usePersonas().find((item) => item.id === task.actAs);
  if (task.actAs)
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {persona && <PersonaIcon persona={persona} className="size-4 rounded" />}
        <span className="truncate">{persona?.name ?? `/${task.actAs}`}</span>
      </span>
    );
  if (task.projectId)
    return (
      <span className="truncate">
        {projects.find((project) => project.id === task.projectId)?.title ??
          task.projectTarget?.title ??
          task.projectId}
      </span>
    );
  return <span>Tot</span>;
}

/** "in 12 min", "Today 9:00 AM", "Tomorrow 9:00 AM", or a date. */
function upcoming(at: Date, timeZone: string) {
  const minutes = Math.round((at.getTime() - Date.now()) / 60000);
  if (minutes <= 0) return "Due now";
  if (minutes < 60) return `In ${minutes} min`;
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone });
  const day = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (day(at) === day(today)) return `Today ${time}`;
  if (day(at) === day(tomorrow)) return `Tomorrow ${time}`;
  return at.toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
}

const statusTone: Partial<Record<Routine["lastRunStatus"], string>> = {
  succeeded: "text-(--tot-settled)",
  failed: "text-destructive",
  running: "text-foreground",
  pending: "text-foreground",
  skipped: "text-(--tot-waiting)",
};

const lastRun: Record<Routine["lastRunStatus"], string> = {
  never: "Not run yet",
  pending: "Starting",
  unconfirmed: "Unconfirmed",
  running: "Running",
  succeeded: "Run finished",
  failed: "Failed",
  cancelled: "Cancelled before starting",
  skipped: "Missed",
};

function RefreshButton({
  loading,
  onRefresh,
  variant,
}: {
  loading: boolean;
  onRefresh: () => void;
  variant: "ghost" | "outline";
}) {
  return (
    <Button variant={variant} size="sm" onClick={onRefresh} disabled={loading}>
      {loading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
      Refresh
    </Button>
  );
}

function RoutineGroups({
  data,
  projects,
  canEdit,
  onChange,
}: {
  data: RoutinesResponse;
  projects: Project[];
  canEdit: boolean;
  onChange: () => Promise<void>;
}) {
  if (!data.routines.length)
    return (
      <SettingsEmpty
        icon={<CalendarClockIcon />}
        title="No routines yet"
        description="Schedule work once or on a recurring basis."
      >
        <div className="flex w-full max-w-md flex-col gap-1.5">
          {ROUTINE_IDEAS.map((idea) => (
            <button
              key={idea.title}
              type="button"
              onClick={() =>
                window.dispatchEvent(new CustomEvent("tot-compose", { detail: idea.prompt }))
              }
              className="tot-card tot-card-interactive focus-ring flex flex-col items-start gap-0.5 px-4 py-3 text-left text-sm hover:bg-accent"
            >
              <span className="font-medium">{idea.title}</span>
            </button>
          ))}
        </div>
      </SettingsEmpty>
    );
  return (
    <ul className="tot-settings-card divide-y divide-border/60 overflow-hidden rounded-xl bg-card">
      {data.routines.map((task) => (
        <RoutineRow
          key={task.id}
          task={task}
          projects={projects}
          canEdit={canEdit}
          history={data.histories?.[task.id]}
          onChange={onChange}
        />
      ))}
    </ul>
  );
}

const ROUTINE_IDEAS = [
  {
    title: "One-time reminder",
    prompt: "Tomorrow at 9 AM, remind me once to review my priorities for the day.",
  },
  {
    title: "Morning briefing",
    prompt:
      "Every weekday at 9 AM, send me my calendar for the day and anything in my email that needs a reply.",
  },
  {
    title: "Open work check-in",
    prompt:
      "Every morning at 9 AM, summarize what changed in my projects yesterday and what is still open.",
  },
  {
    title: "Pull request watch",
    prompt:
      "Every afternoon at 4 PM, tell me which of my pull requests are waiting on review or have failing checks.",
  },
];

export function Routines({
  projects,
  onClose,
  embedded = false,
}: {
  projects: Project[];
  onClose: () => void;
  embedded?: boolean;
}) {
  const [data, setData] = useState<RoutinesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (force = false, quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const result = await getJson<RoutinesResponse>(
        `/api/routines?includeHistory=1${force ? "&refresh=1" : ""}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (result.owner !== "tot")
        throw new Error(
          "Update the Tot host to use Tot-owned routines. T3 scheduled tasks are separate.",
        );
      setData(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Routines could not be read from Tot.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    // Routines change from the conversation and their own runs; keep the open page current.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(false, true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [load]);
  const refresh = () => void load(true);
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  // The host accepts routine edits only from devices with full control access.
  const canEdit = machines?.host.canManageDevices ?? false;

  return (
    // In Settings it reads like every other page there: the section header and the dialog's own surface.
    <div
      className={cn(
        "flex min-w-0 flex-col",
        embedded ? "gap-2.5" : "h-full min-h-0 w-full bg-background",
      )}
    >
      {embedded && (
        <SettingsSectionHeader
          title="Your routines"
          action={
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh routines"
                disabled={loading}
                onClick={refresh}
              >
                {loading ? <Spinner /> : <RefreshCwIcon />}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("tot-compose", { detail: "Set up a routine that " }),
                  )
                }
              >
                <PlusIcon data-icon="inline-start" />
                New routine
              </Button>
            </>
          }
        />
      )}
      <div className={cn(embedded ? "" : "min-h-0 flex-1 overflow-y-auto px-5 sm:px-6")}>
        <div
          className={cn(
            "mx-auto flex w-full max-w-3xl flex-col gap-4",
            embedded ? "" : "pt-24 pb-8",
          )}
        >
          {!embedded && (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h1 className="text-2xl font-medium">Routines</h1>
                <p className="text-sm text-muted-foreground">
                  Schedule work once or on a recurring basis. Schedules and run history stay in Tot.
                  {data && ` Read ${relativeTime(data.checkedAt)}.`}
                </p>
              </div>
              <div className="flex gap-2">
                <RefreshButton variant="outline" loading={loading} onRefresh={refresh} />
                <Button size="sm" onClick={onClose}>
                  <ArrowLeftIcon data-icon="inline-start" />
                  Back to conversation
                </Button>
              </div>
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {!data && loading && (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-16 w-full rounded-xl" />
            </div>
          )}

          {data && (
            <RoutineGroups
              data={data}
              projects={projects}
              canEdit={canEdit}
              onChange={() => load(true)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function RoutineRow({
  task,
  projects,
  canEdit,
  history,
  onChange,
}: {
  task: Routine;
  projects: Project[];
  canEdit: boolean;
  history?: import("../../../src/routines").RoutineRun[];
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"history" | "edit" | "delete" | null>(null);
  async function act(fields: Record<string, unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await post("/api/routines", { ...fields, id: task.id });
      await onChange();
      if (fields.action !== "pause" && fields.action !== "resume") setPanel(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  }
  const next = task.nextRunAt && task.enabled ? new Date(task.nextRunAt) : null;
  const finishedOnce = deriveRoutineRowFinishedOnce(task);
  const ran = task.lastRunStatus !== "never";
  const owner = <Owner task={task} projects={projects} />;
  const persona = usePersonas().find((item) => item.id === task.actAs);
  return (
    <li className="flex min-w-0 flex-col gap-3 px-4 py-3.5" data-routine={task.id}>
      <div className="flex min-w-0 items-start gap-3">
        {persona ? (
          <PersonaIcon persona={persona} className="mt-0.5 size-8 rounded-lg max-sm:hidden" />
        ) : (
          <span
            aria-hidden
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground max-sm:hidden [&_svg]:size-4"
          >
            <CalendarClockIcon />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p
            className={cn(
              "text-sm leading-snug font-medium [overflow-wrap:anywhere]",
              !task.enabled && !finishedOnce && "text-muted-foreground",
            )}
          >
            {task.title}
          </p>
          {/* Each separator travels with the item after it, so wrapped lines never end on a dot. */}
          <p className="flex min-w-0 flex-wrap items-center gap-y-0.5 text-xs text-muted-foreground [&>*+*]:before:px-1.5 [&>*+*]:before:content-['·']">
            <span className="text-foreground/80">{cadence(task.schedule, task.timeZone)}</span>
            {next && task.schedule.type !== "once" && !Number.isNaN(next.getTime()) ? (
              <time
                dateTime={task.nextRunAt!}
                title={next.toLocaleString([], { timeZone: task.timeZone })}
              >
                Next {upcoming(next, task.timeZone).replace(/^In /, "in ")}
              </time>
            ) : (
              !task.enabled && !finishedOnce && <span>Paused</span>
            )}
            {task.timeZone !== localZone && <span>{task.timeZone}</span>}
            <span className="min-w-0">
              <span className="inline-flex min-w-0 items-center gap-1 align-bottom">
                {task.projectId ? "Project" : "Runs as"} {owner}
              </span>
            </span>
          </p>
          {panel !== "edit" && (
            <p className="line-clamp-2 max-w-[68ch] text-xs leading-relaxed text-muted-foreground/90">
              {task.prompt}
            </p>
          )}
          {task.apps?.length ? <AppMentionChips apps={task.apps} /> : null}
          {task.lastError && (
            <p className="text-xs text-destructive [overflow-wrap:anywhere]">{task.lastError}</p>
          )}
        </div>
        {!finishedOnce && (
          <Switch
            className="mt-1"
            checked={task.enabled}
            disabled={busy}
            onCheckedChange={() =>
              void act(
                { action: task.enabled ? "pause" : "resume" },
                "The routine could not be changed.",
              )
            }
            aria-label={`${task.enabled ? "Pause" : "Resume"} ${task.title}`}
          />
        )}
      </div>

      {panel !== "edit" && (
        <div className="-my-1 flex min-w-0 items-center gap-2 text-xs sm:pl-11">
          <span
            className={cn(
              "tot-status-chip",
              statusTone[task.lastRunStatus] ?? "text-muted-foreground before:hidden",
            )}
          >
            {lastRun[task.lastRunStatus] ?? task.lastRunStatus}
          </span>
          {task.lastRunAt && (
            <time dateTime={task.lastRunAt} className="truncate text-muted-foreground">
              {relativeTime(task.lastRunAt)}
            </time>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-0.5">
            {panel === "delete" ? (
              <>
                <span className="mr-1 text-muted-foreground">Delete this routine?</span>
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => setPanel(null)}>
                  Keep
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void act({ action: "delete" }, "The routine could not be deleted.")
                  }
                >
                  Delete
                </Button>
              </>
            ) : (
              <>
                {ran && (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-expanded={panel === "history"}
                    className="text-muted-foreground"
                    onClick={() => setPanel(panel === "history" ? null : "history")}
                  >
                    History
                    <ChevronDownIcon
                      data-icon="inline-end"
                      className={cn("transition-transform", panel === "history" && "rotate-180")}
                    />
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`Edit ${task.title}`}
                    title="Edit routine"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setPanel("edit");
                    }}
                  >
                    <PenLineIcon />
                  </Button>
                )}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${task.title}`}
                  title="Delete routine"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setPanel("delete");
                  }}
                >
                  <Trash2Icon />
                </Button>
              </>
            )}
          </span>
        </div>
      )}
      {error && panel !== "edit" && (
        <p role="alert" className="text-xs text-destructive sm:pl-11">
          {error}
        </p>
      )}
      {panel === "edit" && (
        <RoutineEditor
          routine={task}
          busy={busy}
          error={error}
          owner={owner}
          cancel={() => {
            setError(null);
            setPanel(null);
          }}
          save={(fields) =>
            void act({ action: "update", ...fields }, "The routine could not be saved.")
          }
        />
      )}
      {panel === "history" && <RoutineHistory task={task} history={history} onChange={onChange} />}
    </li>
  );
}

function deriveRoutineRowFinishedOnce(task: Routine): boolean {
  return (
    task.schedule.type === "once" &&
    !task.nextRunAt &&
    ["succeeded", "failed", "cancelled", "skipped"].includes(task.lastRunStatus)
  );
}

function RoutineHistory({
  task,
  history,
  onChange,
}: {
  task: Routine;
  history?: import("../../../src/routines").RoutineRun[];
  onChange: () => Promise<void>;
}) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-2.5 text-xs sm:ml-11">
      <p className="mb-2 max-w-[68ch] text-muted-foreground">
        {task.projectId
          ? "Tot coordinates a separate project worker for each occurrence. Run finished means its result reached Tot chat; read the outcome for review or delivery work still needed."
          : "Run finished means the provider completed. Read its outcome for blocked or unfinished work."}
      </p>
      {!history ? (
        <Button size="xs" variant="outline" onClick={() => void onChange()}>
          Load history
        </Button>
      ) : history.length === 0 ? (
        <p className="text-muted-foreground">No runs yet.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {history.slice(0, 8).map((run) => (
            <li key={run.id} className="flex items-start gap-2.5">
              <span
                className={cn(
                  "mt-1 size-2 shrink-0 rounded-full",
                  run.status === "succeeded"
                    ? "bg-(--tot-settled)"
                    : run.status === "failed"
                      ? "bg-destructive"
                      : "bg-muted-foreground/50",
                )}
              />
              <span className="min-w-0">
                <time dateTime={run.scheduledFor} className="text-foreground/80">
                  {new Date(run.scheduledFor).toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZone: task.timeZone,
                  })}
                </time>
                <span className="text-muted-foreground">
                  {" "}
                  · {lastRun[run.status] ?? run.status}
                </span>
                {run.error && <span className="block text-destructive">{run.error}</span>}
                {!run.outcome && run.actAs && run.status === "succeeded" && (
                  <span className="block text-muted-foreground">
                    This older run has no saved outcome here. Its reply was recorded in Tot chat.
                  </span>
                )}
                {run.outcome && (
                  <details className="mt-1">
                    <summary className="cursor-pointer">
                      {run.outcome.delivered
                        ? "Outcome sent to Tot chat"
                        : "Outcome awaiting chat delivery"}
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap text-foreground/80">
                      {run.outcome.text}
                    </p>
                  </details>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
