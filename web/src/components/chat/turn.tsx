import type { ReactNode } from "react";
import { Companion } from "@/components/companion";
import { PersonaIcon } from "@/components/act-as";
import { usePreferences } from "@/components/preferences";
import { usePersonas } from "@/lib/act-as";
import { PlusIcon } from "@/components/icons";
import { MESSAGE_RECIPIENT_EVENT } from "@/lib/chat/reply-context";
import { useDirectChat } from "./chat-context";
import { turnWorkSummary, type TurnMark, type TurnWork } from "@/lib/chat/turns";

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${Math.max(seconds, 1)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** One quiet line for what a finished turn did. While Tot works, the card above the composer
 * already shows the live step, so the turn does not repeat it. */
function TurnWorkLine({ work }: { work: TurnWork }) {
  const summary = turnWorkSummary(work);
  if (work.running || (!summary && !work.failedRuns && work.elapsedMs < 60_000)) return null;
  return (
    <p className="mb-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      Worked for {duration(work.elapsedMs)}
      {summary && ` · ${summary}`}
      {work.failedRuns > 0 && (
        <span className="text-destructive/90"> · {work.failedRuns === 1 ? "Run failed" : `${work.failedRuns} runs failed`}</span>
      )}
    </p>
  );
}

/**
 * Tot's rows sit in one column under a single header per turn: Tot's companion and name, and
 * what it did. A persona's turn carries its own picture and name in the
 * same place. Narrow screens keep the header but drop the indent.
 */
export function TotTurn({
  mark,
  work,
  children,
}: {
  mark: TurnMark;
  work?: TurnWork | null;
  children: ReactNode;
}) {
  const { prefs } = usePreferences();
  const name = prefs.nickname || "Tot";
  return (
    <div className="sm:pl-7" data-tot-turn={mark.head ? "head" : "continued"}>
      {mark.head && (
        <>
          <div className="flex min-h-7 items-center gap-2 pt-3 pb-1 sm:-ml-7">
            {mark.persona ? (
              <PersonaSpeaker id={mark.persona} />
            ) : (
              <>
                {work?.running ? (
                  <Companion className="size-5 shrink-0" mood="working" />
                ) : (
                  <img src="/assets/tot-marble.png" alt="" className="size-5 shrink-0" />
                )}
                <span className="text-ui font-medium">{name}</span>
              </>
            )}
          </div>
          {work && <TurnWorkLine work={work} />}
        </>
      )}
      {children}
    </div>
  );
}

export function PersonaSpeaker({ id }: { id: string }) {
  const session = useDirectChat();
  const persona = usePersonas().find((item) => item.id === id);
  const name = persona?.name ?? id;
  const label = (
    <>
      <PersonaIcon persona={persona ?? { id, icon: null, updatedAt: "" }} className="size-5 rounded-md text-xs" />
      <span className="truncate">{name}</span>
    </>
  );
  if (!session || !persona)
    return <span className="flex min-w-0 items-center gap-2 text-ui font-medium">{label}</span>;
  return (
    <button
      type="button"
      aria-label={`Message ${name}`}
      title={`Message ${name}`}
      className="focus-ring -ms-1.5 flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-ui font-medium hover:bg-accent"
      onClick={() => window.dispatchEvent(new CustomEvent(MESSAGE_RECIPIENT_EVENT, {
        detail: { environmentId: session.environmentId, personaId: id },
      }))}
    >
      {label}
      <PlusIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
    </button>
  );
}
