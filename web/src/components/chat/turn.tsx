import type { ReactNode } from "react";
import { Companion } from "@/components/companion";
import { PersonaIcon } from "@/components/act-as";
import { usePreferences } from "@/components/preferences";
import { usePersonas } from "@/lib/act-as";
import { turnWorkSummary, type TurnMark, type TurnWork } from "@/lib/chat/turns";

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

/** One quiet line for what a finished turn did. While Tot works, the card above the composer
 * already shows the live step, so the turn does not repeat it. */
function TurnWorkLine({ work }: { work: TurnWork }) {
  const summary = turnWorkSummary(work);
  if (work.running || (!summary && work.elapsedMs < 60_000)) return null;
  return (
    <p className="mb-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      Worked for {duration(work.elapsedMs)}
      {summary && ` · ${summary}`}
      {work.counts.failed > 0 && (
        <span className="text-destructive/90"> · {work.counts.failed} failed</span>
      )}
    </p>
  );
}

/**
 * Tot's rows sit in one column under a single header per turn: Tot's companion and name, the task
 * the turn is about, and what it did. A persona's turn carries its own picture and name in the
 * same place. Narrow screens keep the header but drop the indent.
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
  const persona = usePersonas().find((item) => item.id === mark.persona);
  const name = mark.persona ? (persona?.name ?? mark.persona) : prefs.nickname || "Tot";
  const at = work && time(work.at);
  return (
    <div className="sm:pl-9" data-tot-turn={mark.head ? "head" : "continued"}>
      {mark.head && (
        <>
          <div className="flex min-h-7 items-center gap-2 pt-3 pb-1 sm:-ml-9">
            {mark.persona ? (
              <PersonaIcon
                persona={persona ?? { id: mark.persona, icon: null, updatedAt: "" }}
                className="size-7 rounded-lg text-xs"
              />
            ) : (
              <Companion
                className="size-7 shrink-0"
                mood={work?.running ? "working" : "idle"}
                label={name}
              />
            )}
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
