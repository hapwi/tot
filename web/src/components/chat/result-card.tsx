import { useState, type ReactNode } from "react";
import { CalendarClockIcon, ExternalLinkIcon } from "@/components/icons";
import { LocalBrowserLink } from "@/components/workbench/local-navigation";
import { cn } from "@/lib/utils";
import { scoreTeamLogo, type TotResultCard, type ResultSource } from "../../../../backend/packages/shared/src/totResultCard.ts";

function Logo({ src, name, small = false }: { src?: string; name: string; small?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  return src && failed !== src ? <img src={src} alt="" aria-hidden loading="lazy" decoding="async"
    referrerPolicy="no-referrer" onError={() => setFailed(src)} className={cn("shrink-0 object-contain", small ? "size-4" : "size-10")} />
    : <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground", small ? "size-4" : "size-10")}>
      {name.split(/\s+/).map(word => word[0]).slice(0, 2).join("")}
    </span>;
}
function Frame({ title, source, checkedAt, children }: {
  title: string; source: ResultSource; checkedAt?: string; children: ReactNode;
}) {
  return <section aria-label={title} data-slot="tot-result-card"
    className="my-1 w-full max-w-md overflow-hidden rounded-xl border border-border bg-card text-sm">
    <div className="p-4">{children}</div>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
      {source.url ? <LocalBrowserLink href={source.url} className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground">
        {source.logoUrl && <Logo src={source.logoUrl} name={source.label} small />}
        <span className="truncate">{source.label}</span><ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
      </LocalBrowserLink> : <span className="inline-flex items-center gap-1.5">{source.logoUrl && <Logo src={source.logoUrl} name={source.label} small />}{source.label}</span>}
      {checkedAt && <time dateTime={checkedAt} title={new Date(checkedAt).toLocaleString()}>
        {new Date(checkedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
      </time>}
    </div>
  </section>;
}
const SCORE_STATUS = { scheduled: "Upcoming", live: "Live when checked", final: "Final", postponed: "Postponed", cancelled: "Cancelled" };
export function ResultCard({ card }: { card: TotResultCard }) {
  if (card.type === "score") {
    const high = Math.max(...card.teams.map(team => team.score ?? -1));
    return <Frame title={`${card.league} score`} source={card.source} checkedAt={card.checkedAt}>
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
  if (card.type === "event") {
    const start = new Date(card.allDay ? `${card.start}T00:00:00Z` : card.start);
    const zone = card.allDay ? "UTC" : card.timeZone;
    const day = start.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: zone });
    const time = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: card.timeZone });
    const end = card.end ? new Date(card.allDay ? `${card.end}T00:00:00Z` : card.end) : null;
    const lastDay = end && card.allDay ? new Date(end.getTime() - 86400000) : null;
    const range = lastDay && lastDay > start ? ` – ${lastDay.toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" })}` : "";
    return <Frame title={`Calendar event: ${card.title}`} source={card.source}>
      <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground"><CalendarClockIcon aria-hidden className="size-4" />
        <span>{card.cancelled ? "Cancelled event" : "Calendar"}</span>
      </div>
      <p className="font-medium">{card.title}</p>
      <p className="mt-2">{day}{range}</p>
      <p className="mt-1 text-xs text-muted-foreground">{card.allDay ? "All day" : `${time(start)}${end ? ` – ${time(end)}` : ""} · ${card.timeZone}`}</p>
      {card.location && <p className="mt-3 text-xs text-muted-foreground">{card.location}</p>}
    </Frame>;
  }
  return <Frame title={card.title} source={card.source} checkedAt={card.checkedAt}>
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
