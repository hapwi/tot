import { CalendarClockIcon } from "@/components/icons";
import { ResultFrame as Frame, ResultLogo as Logo } from "./result-card-frame";
import { DomainResultCard } from "./result-card-layouts";
import { cn } from "@/lib/utils";
import { scoreTeamLogo, type TotResultCard } from "../../../../backend/packages/shared/src/totResultCard.ts";

const SCORE_STATUS = { scheduled: "Upcoming", live: "Live when checked", final: "Final", postponed: "Postponed", cancelled: "Cancelled" };
type ScoreCard = Extract<TotResultCard, { type: "score" }>;
function ScoreResult({ card }: { card: ScoreCard }) {
  const high = Math.max(...card.teams.map(team => team.score ?? -1));
  return <Frame title={`${card.league} score`} wide source={card.source} details={card.details} checkedAt={card.checkedAt} date={card.date}>
    <div className="mb-4 flex items-center justify-between gap-4 text-xs text-muted-foreground">
      <span>{card.league}</span><span>{SCORE_STATUS[card.status]}</span>
    </div>
    <div className="flex flex-col gap-4">
      {card.teams.map((team, index) => <div key={index} className="flex min-w-0 items-center gap-3">
        <Logo src={scoreTeamLogo(team, card.league)} name={team.name} />
        <span className="min-w-0 flex-1 font-medium">{team.name}</span>
        <span className={cn("shrink-0 text-2xl font-medium tabular-nums", card.status === "final" && team.score !== high && "text-muted-foreground")}>
          {team.score ?? "–"}
        </span>
      </div>)}
    </div>
    {card.detail && <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>}
  </Frame>;

}

export function ResultCard({ card }: { card: TotResultCard }) {
  if (card.type === "score") return <ScoreResult card={card} />;
  if (card.type === "event") {
    const start = new Date(card.allDay ? `${card.start}T00:00:00Z` : card.start);
    const zone = card.allDay ? "UTC" : card.timeZone;
    const day = start.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: zone });
    const time = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: card.timeZone });
    const end = card.end ? new Date(card.allDay ? `${card.end}T00:00:00Z` : card.end) : null;
    const lastDay = end && card.allDay ? new Date(end.getTime() - 86400000) : null;
    const range = lastDay && lastDay > start ? ` – ${lastDay.toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" })}` : "";
    return <Frame title={`Calendar event: ${card.title}`} source={card.source} details={card.details}>
      <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground"><CalendarClockIcon aria-hidden className="size-4" />
        <span>{card.cancelled ? "Cancelled event" : "Calendar"}</span>
      </div>
      <p className="font-medium">{card.title}</p>
      <p className="mt-2">{day}{range}</p>
      <p className="mt-1 text-xs text-muted-foreground">{card.allDay ? "All day" : `${time(start)}${end ? ` – ${time(end)}` : ""} · ${card.timeZone}`}</p>
      {card.location && <p className="mt-3 text-xs text-muted-foreground">{card.location}</p>}
    </Frame>;
  }
  if (card.type !== "facts") return <DomainResultCard card={card} />;
  return <Frame title={card.title} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <p className="font-medium">{card.title}</p>
    {card.detail && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>}
    <dl className="mt-4 flex flex-col gap-3">
      {card.rows.map((row, index) => <div key={index} className="flex min-w-0 items-center gap-3">
        {row.logoUrl && <Logo src={row.logoUrl} name={row.label} />}
        <dt className="min-w-0 flex-1 text-muted-foreground">{row.label}</dt>
        <dd className="max-w-[65%] text-right tabular-nums">{row.value}</dd>
      </div>)}
    </dl>
  </Frame>;
}
