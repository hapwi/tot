import type { ReactNode } from "react";
import { AgentElapsed } from "@/components/agent-task";
import { Companion } from "@/components/companion";
import { usePreferences } from "@/components/preferences";
import { cn } from "@/lib/utils";
import { turnWorkSummary, type TurnMark, type TurnWork } from "@/lib/chat/turns";
import { activityLabel } from "./activity";

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${Math.max(seconds, 1)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const time = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

/** One line for what the turn did: live while it runs, a short summary once it ends. */
function TurnWorkLine({ work }: { work: TurnWork }) {
  const { animate } = usePreferences();
  const summary = turnWorkSummary(work);
  if (!work.running && !summary && work.elapsedMs < 60_000) return null;
  return (
    <div className="mb-2 flex flex-col gap-1.5">
      <div
        role={work.running ? "status" : undefined}
        className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground"
      >
        {work.running ? (
          <>
            <span className="tot-activity-text truncate" data-motion={animate ? "on" : "off"}>
              {work.current ? activityLabel(work.current) : "Working"}
            </span>
            {work.runningSince && <AgentElapsed status="running" startedAt={work.runningSince} />}
          </>
        ) : (
          <span className="[overflow-wrap:anywhere]">
            Worked for <span className="text-foreground/90">{duration(work.elapsedMs)}</span>
            {summary && ` · ${summary}`}
            {work.counts.failed > 0 && (
              <span className="text-destructive/90"> · {work.counts.failed} failed</span>
            )}
          </span>
        )}
      </div>
      {work.steps.length > 1 && (
        <div aria-hidden className="flex gap-1">
          {work.steps.map((step, index) => (
            <span
              key={index}
              className={cn(
                "h-1 w-4 rounded-full",
                step === "done" && "bg-(--tot-settled) opacity-70",
                step === "failed" && "bg-destructive opacity-90",
                step === "running" &&
                  "bg-foreground opacity-80 motion-safe:animate-pulse",
              )}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Tot's rows sit in one column under a single header per turn: Tot's companion and name, the task
 * the turn is about, and what it did. Narrow screens keep the header but drop the indent.
 */
export function TotTurn({
  mark,
  work,
  task,
  children,
}: {
  mark: TurnMark;
  work?: TurnWork | null;
  task?: ReactNode;
  children: ReactNode;
}) {
  const { prefs } = usePreferences();
  const name = prefs.nickname || "Tot";
  const at = work && time(work.at);
  return (
    <div className="sm:pl-9" data-tot-turn={mark.head ? "head" : "continued"}>
      {mark.head && (
        <>
          <div className="flex min-h-7 items-center gap-2 pt-3 pb-1 sm:-ml-9">
            <Companion
              className="size-7 shrink-0"
              mood={work?.running ? "working" : "idle"}
              label={name}
            />
            <span className="text-ui font-semibold">{name}</span>
            {task}
            {at && <span className="text-xs text-muted-foreground">{at}</span>}
          </div>
          {work && <TurnWorkLine work={work} />}
        </>
      )}
      {children}
    </div>
  );
}
