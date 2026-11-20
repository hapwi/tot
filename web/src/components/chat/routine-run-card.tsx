import {
  AlertCircleIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CirclePauseIcon,
} from "@/components/icons";
import { PersonaIcon } from "@/components/act-as";
import { Spinner } from "@/components/ui/spinner";
import { usePersonas } from "@/lib/act-as";
import {
  routineRunActive,
  routineStatusLabel,
  type RoutineTimelineRun,
} from "@/lib/chat/routine-runs";
import { cn } from "@/lib/utils";

function StatusMark({ run }: { run: RoutineTimelineRun }) {
  if (routineRunActive(run)) return <Spinner aria-hidden className="size-3" />;
  if (run.status === "failed")
    return <AlertCircleIcon aria-hidden className="size-3.5 text-destructive" />;
  if (run.status === "stopped") return <CirclePauseIcon aria-hidden className="size-3.5" />;
  return <CircleCheckIcon aria-hidden className="size-3.5" />;
}

/**
 * One routine execution in the conversation: its icon, name and real status. The replies that
 * execution produced follow directly under it, so the card is their speaker header.
 */
export function RoutineRunCard({ run }: { run: RoutineTimelineRun }) {
  const persona = usePersonas().find(
    (item) => run.owner.kind === "persona" && item.id === run.owner.id,
  );
  const status = routineStatusLabel(run.status);
  const at = new Date(run.scheduledFor).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const trigger =
    run.trigger === "event" ? "Event" : run.trigger === "once" ? "One-time" : "Scheduled";
  return (
    <div className="pt-3 sm:pl-7" data-routine-run={run.id}>
      <div
        role="group"
        aria-label={`Routine ${run.title}: ${status}`}
        className="inline-flex max-w-full min-w-0 items-center gap-2.5 rounded-xl border bg-card px-2.5 py-2 sm:-ml-7"
      >
        {persona || run.owner.kind === "persona" ? (
          <PersonaIcon
            persona={
              persona ?? {
                id: run.owner.kind === "persona" ? run.owner.id : run.id,
                icon: null,
                updatedAt: "",
              }
            }
            className="size-7 rounded-lg text-xs"
          />
        ) : (
          <span
            aria-hidden
            className="tot-card-tile flex size-7 shrink-0 items-center justify-center rounded-lg"
          >
            <CalendarClockIcon className="size-4" />
          </span>
        )}
        <span className="flex min-w-0 flex-col">
          <span className="line-clamp-2 text-ui font-medium">{run.title}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {persona && <span className="truncate">{persona.name} ·</span>}
            <span className="shrink-0">
              {trigger} · {at}
            </span>
          </span>
        </span>
        <span
          className={cn(
            "ml-1 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs",
            run.status === "failed"
              ? "bg-destructive/10 text-destructive"
              : "bg-muted text-muted-foreground",
          )}
        >
          <StatusMark run={run} />
          {status}
        </span>
      </div>
      {run.error && (run.status === "failed" || run.status === "confirming") && (
        <p className="mt-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{run.error}</p>
      )}
    </div>
  );
}
