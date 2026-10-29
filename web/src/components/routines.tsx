// Tot owns these routines. Chat manages them; this surface shows their saved schedules and status.
import { useCallback, useEffect, useState } from "react";
import { ArrowLeftIcon, CalendarClockIcon, RefreshCwIcon } from "@/components/icons";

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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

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

function cadence(schedule: RoutineSchedule, timezone: string) {
  if (schedule.type === "interval") return every(schedule.everyMs);
  return `${days(schedule.weekdays)} at ${schedule.timeOfDay} ${timezone}`;
}

const lastRun: Record<Routine["lastRunStatus"], string> = {
  never: "Not run yet",
  pending: "Waiting for Tot",
  unconfirmed: "Checking acceptance",
  running: "Running now",
  succeeded: "Last run succeeded",
  failed: "Last run failed",
  cancelled: "Cancelled before starting",
  skipped: "Missed scheduled time",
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
  onChange,
}: {
  data: RoutinesResponse;
  onChange: () => Promise<void>;
}) {
  if (!data.routines.length)
    return (
      <Empty className="rounded-xl border bg-card">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarClockIcon />
          </EmptyMedia>
          <EmptyTitle>No routines yet</EmptyTitle>
          <EmptyDescription>
            Ask Tot in the conversation, or start from one of these. Tot keeps the schedule, runs it
            on time and reports back in your conversation.
          </EmptyDescription>
        </EmptyHeader>
        <div className="flex w-full max-w-md flex-col gap-1.5">
          {ROUTINE_IDEAS.map((idea) => (
            <button
              key={idea.title}
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("tot-compose", { detail: idea.prompt }))}
              className="flex flex-col items-start gap-0.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
            >
              <span className="font-medium">{idea.title}</span>
              <span className="text-xs text-muted-foreground">{idea.prompt}</span>
            </button>
          ))}
        </div>
      </Empty>
    );
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {data.routines.map((task) => (
        <RoutineRow key={task.id} task={task} timezone={task.timeZone} onChange={onChange} />
      ))}
    </ul>
  );
}

const ROUTINE_IDEAS = [
  {
    title: "Morning briefing",
    prompt: "Every weekday at 9 AM, send me my calendar for the day and anything in my email that needs a reply.",
  },
  {
    title: "Open work check-in",
    prompt: "Every morning at 9 AM, summarize what changed in my projects yesterday and what is still open.",
  },
  {
    title: "Pull request watch",
    prompt: "Every afternoon at 4 PM, tell me which of my pull requests are waiting on review or have failing checks.",
  },
];

export function Routines({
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
  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getJson<RoutinesResponse>(`/api/routines${force ? "?refresh=1" : ""}`);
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
  }, [load]);
  const refresh = () => void load(true);

  return (
    // In Settings it reads like every other page there: the section header and the dialog's own surface.
    <div className={cn("flex min-w-0 flex-col", embedded ? "gap-2.5" : "h-full min-h-0 w-full bg-background")}>
      {embedded && (
        <div className="flex min-h-7 items-center justify-between gap-4 px-1">
          <h3 className="flex min-w-0 items-center gap-2 text-sm text-foreground/70 [&_svg]:size-4 [&_svg]:shrink-0">
            <CalendarClockIcon />
            <span className="truncate">Routines</span>
          </h3>
          <RefreshButton variant="ghost" loading={loading} onRefresh={refresh} />
        </div>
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
                <h1 className="text-2xl font-semibold tracking-tight">Routines</h1>
                <p className="text-sm text-muted-foreground">
                  Ask Tot to create, change or pause a routine. Schedules and run history stay in
                  Tot.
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

          {data && <RoutineGroups data={data} onChange={() => load(true)} />}
        </div>
      </div>
    </div>
  );
}

function RoutineRow({
  task,
  timezone,
  onChange,
}: {
  task: Routine;
  timezone: string;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<import("../../../src/routines").RoutineRun[] | null>(null);
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/routines", { id: task.id, action: task.enabled ? "pause" : "resume" });
      await onChange();
      if (history !== null) await readHistory();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The routine could not be changed.");
    } finally {
      setBusy(false);
    }
  }
  async function readHistory() {
    try {
      setHistory(
        await getJson<import("../../../src/routines").RoutineRun[]>(
          `/api/routines?history=${encodeURIComponent(task.id)}`,
        ),
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : "Run history could not be read.");
    }
  }
  const next = task.nextRunAt && task.enabled ? new Date(task.nextRunAt) : null;
  return (
    <li className="min-w-0 px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn("truncate text-sm font-medium", !task.enabled && "text-muted-foreground")}
          >
            {task.title}
          </span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{task.prompt}</span>
          {task.lastError && <span className="text-xs text-destructive">{task.lastError}</span>}
          <span className="text-xs text-muted-foreground">
            {cadence(task.schedule, timezone)}
            {next && !Number.isNaN(next.getTime()) && (
              <>
                {" "}
                · Next{" "}
                <time
                  dateTime={task.nextRunAt!}
                  title={next.toLocaleString([], { timeZone: task.timeZone })}
                >
                  {next.toLocaleString([], {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZone: task.timeZone,
                    timeZoneName: "short",
                  })}
                </time>
              </>
            )}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-3 text-xs">
          <span
            className={cn(
              task.lastRunStatus === "failed" ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {lastRun[task.lastRunStatus] ?? task.lastRunStatus}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-pressed={task.enabled}
            aria-label={`${task.enabled ? "Turn off" : "Turn on"} ${task.title}`}
            onClick={() => void toggle()}
            className={cn(
              "rounded-md px-2 py-0.5 font-medium",
              task.enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
            )}
          >
            {busy ? <Spinner /> : task.enabled ? "On" : "Off"}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
      <details
        className="mt-2 text-xs text-muted-foreground"
        onToggle={(event) => {
          if (event.currentTarget.open) void readHistory();
        }}
      >
        <summary className="cursor-pointer">Recent runs</summary>
        {history === null ? (
          <p className="mt-2">Loading history…</p>
        ) : history.length === 0 ? (
          <p className="mt-2">No runs yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {history.map((run) => (
              <li key={run.id}>
                <time dateTime={run.scheduledFor}>
                  {new Date(run.scheduledFor).toLocaleString([], { timeZone: task.timeZone })}
                </time>
                {" · "}
                {lastRun[run.status] ?? run.status}
                {run.error && <p className="text-destructive">{run.error}</p>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </li>
  );
}
