// Read-only projection of T3's native scheduled tasks, following T3 Code's
// ThreadAutomationsPanel/ScheduledTasksSettings presentation (MIT, see vendor/t3/LICENSE).
import { useCallback, useEffect, useState } from "react";
import { AlertCircleIcon, ArrowLeftIcon, CalendarClockIcon, RefreshCwIcon } from "lucide-react";

import {
  getJson,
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
import { SurfaceHeader } from "@/components/workbench/surface-header";
import { ProjectFavicon } from "@/components/agent-task";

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

// T3 does not expose its scheduler's zone, so fixed times stay in T3's environment time.
function cadence(schedule: RoutineSchedule, timezone: string | null) {
  if (schedule.type === "interval") return every(schedule.everyMs);
  if (schedule.type === "webhook") return "When its webhook is called";
  return `${days(schedule.weekdays)} at ${schedule.timeOfDay} ${timezone ? timezone : "T3 environment time"}`;
}

const lastRun: Record<Routine["lastRunStatus"], string> = {
  never: "Not run yet",
  running: "Running now",
  succeeded: "Last run succeeded",
  failed: "Last run failed",
};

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
  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await getJson<RoutinesResponse>(`/api/routines${force ? "?refresh=1" : ""}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Routines could not be read from T3.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const groups = data?.projects.filter((group) => group.tasks.length) ?? [];
  return (
    <>
      {embedded && (
        <SurfaceHeader
          icon={<CalendarClockIcon />}
          title="Routines"
          subtitle="Scheduled tasks in T3"
          actions={
            <Button variant="ghost" size="sm" onClick={() => void load(true)} disabled={loading}>
              {loading ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" />
              )}
              Refresh
            </Button>
          }
        />
      )}
      <div className={cn("flex-1 overflow-y-auto", embedded ? "px-4" : "px-5 sm:px-6")}>
        <div
          className={cn(
            "mx-auto flex w-full max-w-3xl flex-col gap-6 pb-8",
            embedded ? "pt-4" : "pt-24",
          )}
        >
          {!embedded && (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-col gap-1">
                {embedded ? (
                  <h2 className="text-sm font-semibold">Routines</h2>
                ) : (
                  <h1 className="text-2xl font-semibold tracking-tight">Routines</h1>
                )}
                <p className="text-sm text-muted-foreground">
                  Scheduled tasks in T3. Create or change them in T3.
                  {data && ` Read ${relativeTime(data.checkedAt)}.`}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void load(true)}
                  disabled={loading}
                >
                  {loading ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <RefreshCwIcon data-icon="inline-start" />
                  )}
                  Refresh
                </Button>
                {!embedded && (
                  <Button size="sm" onClick={onClose}>
                    <ArrowLeftIcon data-icon="inline-start" />
                    Back to conversation
                  </Button>
                )}
              </div>
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {data && data.errors.length > 0 && (
            <Alert>
              <AlertCircleIcon />
              <AlertDescription>
                <span>Some projects could not be read, so this list may be incomplete.</span>
                <ul className="mt-1 flex flex-col gap-0.5 text-xs">
                  {data.errors.map((item) => (
                    <li key={item.projectId}>
                      <span className="font-medium text-foreground">{item.projectTitle}</span> ·{" "}
                      {item.message}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}

          {!data && loading && (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-16 w-full rounded-xl" />
            </div>
          )}

          {data && !groups.length && (
            <Empty className="rounded-2xl border bg-card">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarClockIcon />
                </EmptyMedia>
                <EmptyTitle>No routines</EmptyTitle>
                <EmptyDescription>
                  {data.errors.length
                    ? "None found in the projects T3 could read."
                    : "Scheduled tasks you create in T3 appear here."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}

          {groups.map((group) => (
            <section
              key={group.projectId}
              aria-labelledby={`routines-${group.projectId}`}
              className="flex flex-col gap-2"
            >
              <h2
                id={`routines-${group.projectId}`}
                className="flex items-center gap-2 text-sm font-medium text-muted-foreground"
              >
                <ProjectFavicon
                  project={projects.find((project) => project.id === group.projectId)}
                  className="size-4"
                />
                {group.projectTitle}
              </h2>
              <ul className="divide-y rounded-xl border bg-card">
                {group.tasks.map((task) => (
                  <RoutineRow key={task.scheduledTaskId} task={task} timezone={data!.timezone} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}

function RoutineRow({ task, timezone }: { task: Routine; timezone: string | null }) {
  const next = task.nextRunAt && task.enabled ? new Date(task.nextRunAt) : null;
  return (
    <li className="flex min-w-0 flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn("truncate text-sm font-medium", !task.enabled && "text-muted-foreground")}
        >
          {task.title}
        </span>
        <span className="text-xs text-muted-foreground">
          {cadence(task.schedule, timezone)}
          {next && !Number.isNaN(next.getTime()) && (
            <>
              {" "}
              · Next{" "}
              <time dateTime={task.nextRunAt!} title={next.toLocaleString()}>
                {next.toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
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
        <span
          className={cn(
            "rounded-full px-2 py-0.5 font-medium",
            task.enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
          )}
        >
          {task.enabled ? "On" : "Paused"}
        </span>
      </div>
    </li>
  );
}
