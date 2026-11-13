// Tot owns these routines. Chat manages them; this surface shows their saved schedules and status.
import { useCallback, useEffect, useState } from "react";
import { usePersonas } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { AppMentionChips } from "./chat/app-mentions";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  ChevronDownIcon,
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
  type RoutineSchedule,
  type RoutinesResponse,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsEmpty, SettingsSectionHeader } from "@/components/settings-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

/** A routine that runs in an Act As persona's own thread. */
function RunsAs({ id }: { id: string }) {
  const persona = usePersonas().find((item) => item.id === id);
  return (
    <span className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground">
      {persona && <PersonaIcon persona={persona} className="size-4 rounded" />}
      Runs as <span className="font-medium text-foreground/80">{persona?.name ?? `/${id}`}</span>
    </span>
  );
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function every(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return `Every ${Math.round(ms / 1000)} seconds`;
  if (minutes < 60) return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
  const hours = minutes / 60;
  if (hours < 24)
    return Number.isInteger(hours)
      ? hours === 1
        ? "Every hour"
        : `Every ${hours} hours`
      : `Every ${minutes} minutes`;
  const days = hours / 24;
  return Number.isInteger(days)
    ? days === 1
      ? "Every day"
      : `Every ${days} days`
    : `Every ${hours} hours`;
}

function days(weekdays?: number[]) {
  if (!weekdays?.length || weekdays.length === 7) return "Daily";
  const set = new Set(weekdays.map((day) => day % 7));
  if (set.size === 5 && [1, 2, 3, 4, 5].every((day) => set.has(day))) return "Weekdays";
  if (set.size === 2 && set.has(0) && set.has(6)) return "Weekends";
  return [1, 2, 3, 4, 5, 6, 0]
    .filter((day) => set.has(day))
    .map((day) => DAY_NAMES[day])
    .join(", ");
}

/** "09:00" reads as "9:00 AM". */
function clock(timeOfDay: string) {
  const [hour = 0, minute = 0] = timeOfDay.split(":").map(Number);
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function cadence(schedule: RoutineSchedule, timeZone: string) {
  if (schedule.type === "once")
    return `Once · ${new Date(schedule.runAt).toLocaleString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    })}`;
  if (schedule.type === "interval") return every(schedule.everyMs);
  return `${days(schedule.weekdays)} · ${clock(schedule.timeOfDay)}`;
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
  onChange,
}: {
  data: RoutinesResponse;
  projects: Project[];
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
    <ul className="flex flex-col gap-2.5">
      {data.routines.map((task) => (
        <RoutineRow
          key={task.id}
          task={task}
          projects={projects}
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
            "mx-auto flex w-full max-w-3xl flex-col gap-6",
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

          {data && <RoutineGroups data={data} projects={projects} onChange={() => load(true)} />}
        </div>
      </div>
    </div>
  );
}

function RoutineRow({
  task,
  projects,
  history,
  onChange,
}: {
  task: Routine;
  projects: Project[];
  history?: import("../../../src/routines").RoutineRun[];
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/routines", { id: task.id, action: "delete" });
      await onChange();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The routine could not be deleted.");
      setBusy(false);
    }
  }
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/routines", { id: task.id, action: task.enabled ? "pause" : "resume" });
      await onChange();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The routine could not be changed.");
    } finally {
      setBusy(false);
    }
  }
  const next = deriveRoutineRowNext(task);
  const ran = task.lastRunStatus !== "never";
  const finishedOnce = deriveRoutineRowFinishedOnce(task);
  return (
    <li className="tot-card min-w-0">
      <div className="flex min-w-0 items-start gap-3 p-4">
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl [&_svg]:size-5",
            "bg-muted text-muted-foreground",
          )}
        >
          <CalendarClockIcon />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p
            className={cn("truncate text-sm font-medium", !task.enabled && "text-muted-foreground")}
          >
            {task.title}
          </p>
          {task.actAs && <RunsAs id={task.actAs} />}
          {task.projectId && (
            <span className="text-xs text-muted-foreground">
              Project ·{" "}
              <span className="font-medium text-foreground/80">
                {projects.find((project) => project.id === task.projectId)?.title ??
                  task.projectTarget?.title ??
                  task.projectId}
              </span>
            </span>
          )}
          {!task.actAs && !task.projectId && (
            <span className="text-xs text-muted-foreground">Runs with Tot</span>
          )}
          <RoutineRowDetails3 sectionState={{ task, next, finishedOnce }} />
          <p className="line-clamp-2 pt-0.5 text-xs leading-relaxed text-muted-foreground">
            {task.prompt}
          </p>
          {task.apps?.length ? <AppMentionChips apps={task.apps} /> : null}
          {task.lastError && <p className="text-xs text-destructive">{task.lastError}</p>}
        </div>
        {!finishedOnce && (
          <Switch
            checked={task.enabled}
            disabled={busy}
            onCheckedChange={() => void toggle()}
            aria-label={`${task.enabled ? "Pause" : "Resume"} ${task.title}`}
          />
        )}
      </div>
      <RoutineRowDetails2
        sectionState={{ task, confirmDelete, busy, remove, setConfirmDelete, ran, open, setOpen }}
      />
      {error && (
        <p role="alert" className="px-4 pb-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {open && <RoutineRowDetails sectionState={{ task, history, onChange }} />}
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

function deriveRoutineRowNext(task: Routine): Date | null {
  return task.nextRunAt && task.enabled ? new Date(task.nextRunAt) : null;
}

function RoutineRowDetails({
  sectionState,
}: {
  sectionState: {
    task: Parameters<typeof RoutineRow>[0]["task"];
    history: Parameters<typeof RoutineRow>[0]["history"];
    onChange: Parameters<typeof RoutineRow>[0]["onChange"];
  };
}) {
  const { task, history, onChange } = sectionState;
  return (
    <div className="border-t border-border/50 px-4 py-3 text-xs">
      <p className="mb-2 text-muted-foreground">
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

function RoutineRowDetails2({
  sectionState,
}: {
  sectionState: {
    task: Parameters<typeof RoutineRow>[0]["task"];
    confirmDelete: boolean;
    busy: boolean;
    remove: () => Promise<void>;
    setConfirmDelete: import("react").Dispatch<import("react").SetStateAction<boolean>>;
    ran: boolean;
    open: boolean;
    setOpen: import("react").Dispatch<import("react").SetStateAction<boolean>>;
  };
}) {
  const { task, confirmDelete, busy, remove, setConfirmDelete, ran, open, setOpen } = sectionState;
  return (
    <div className="flex min-w-0 items-center gap-2 border-t border-border/50 px-4 py-2 text-xs">
      <span
        className={cn(
          "tot-status-chip",
          statusTone[task.lastRunStatus] ?? "text-muted-foreground before:hidden",
        )}
      >
        {lastRun[task.lastRunStatus] ?? task.lastRunStatus}
      </span>
      <span className="truncate text-muted-foreground">{task.timeZone}</span>
      <span className="ml-auto flex items-center gap-1">
        {confirmDelete ? (
          <>
            <span className="text-muted-foreground">Delete this routine?</span>
            <Button size="xs" variant="destructive" disabled={busy} onClick={() => void remove()}>
              Delete
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
            >
              Keep
            </Button>
          </>
        ) : (
          <Button
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            aria-label={`Delete ${task.title}`}
            title="Delete routine"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2Icon />
          </Button>
        )}
        {ran && !confirmDelete && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              const next = !open;
              setOpen(next);
            }}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            History
            <ChevronDownIcon
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
            />
          </button>
        )}
      </span>
    </div>
  );
}

function RoutineRowDetails3({
  sectionState,
}: {
  sectionState: {
    task: Parameters<typeof RoutineRow>[0]["task"];
    next: ReturnType<typeof deriveRoutineRowNext>;
    finishedOnce: ReturnType<typeof deriveRoutineRowFinishedOnce>;
  };
}) {
  const { task, next, finishedOnce } = sectionState;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span className="text-foreground/80">{cadence(task.schedule, task.timeZone)}</span>
      {next && task.schedule.type !== "once" && !Number.isNaN(next.getTime()) ? (
        <time
          dateTime={task.nextRunAt!}
          title={next.toLocaleString([], { timeZone: task.timeZone })}
        >
          Next: {upcoming(next, task.timeZone)}
        </time>
      ) : (
        !task.enabled && !finishedOnce && <span>Paused</span>
      )}
    </p>
  );
}
