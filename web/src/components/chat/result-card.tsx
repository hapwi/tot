import { useEffect, useState } from "react";
import { getJson } from "@/lib/api";
import { keyedEntries } from "@/lib/keyed-entries";
import { Badge } from "@/components/ui/badge";
import { CalendarResultCard } from "./result-card-calendar";
import { ResultFields, ResultFrame as Frame, ResultLogo as Logo, ResultValueRows } from "./result-card-frame";
import { DomainResultCard } from "./result-card-layouts";
import { cn } from "@/lib/utils";
import {
  leagueTeamLogo,
  type TotResultCard,
} from "../../../../backend/packages/shared/src/totResultCard.ts";

const SCORE_STATUS = {
  scheduled: "Upcoming",
  final: "Final",
  postponed: "Postponed",
  cancelled: "Cancelled",
};
type ScoreCard = Extract<TotResultCard, { type: "score" }>;
function ScoreResult({ card }: { card: ScoreCard }) {
  const source = card.source.url;
  const league = source?.match(
    /^https:\/\/(?:www\.)?sleeper\.(?:com|app)\/(?:beta\/)?leagues\/(\d{10,22})(?:[/?#]|$)/i,
  )?.[1];
  const needsArtwork = !!league && card.teams.some((team) => !team.logoUrl);
  const [art, setArt] = useState<{ league: string; teams: Record<string, string> }>();
  useEffect(() => {
    if (!league || !needsArtwork) return;
    const controller = new AbortController();
    void getJson<Record<string, string>>(`/api/cards/sleeper-avatars?league=${league}`, {
      signal: controller.signal,
    })
      .then((teams) => {
        if (!controller.signal.aborted) setArt({ league, teams });
      })
      .catch(() => {}); // Initials remain available offline.
    return () => controller.abort();
  }, [league, needsArtwork]);
  const high = Math.max(...card.teams.map((team) => team.score ?? -1));
  // Fantasy points arrive as numbers, so 116.6 needs the matchup's precision to read as 116.60.
  const places = Math.min(
    2,
    Math.max(0, ...card.teams.map((team) => String(team.score ?? "").split(".")[1]?.length ?? 0)),
  );
  return (
    <Frame
      title={`${card.league} score`}
      source={card.source}
      details={card.details}
      date={card.date}
      action={
        card.status !== "live" && (
          <Badge variant={card.status === "cancelled" ? "destructive" : "secondary"}>
            {SCORE_STATUS[card.status]}
          </Badge>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {keyedEntries(card.teams).map(({ value: team, key }) => (
          <div key={key} className="flex min-w-0 items-center gap-3">
            <Logo
              src={
                team.logoUrl ??
                (art && art.league === league && Object.hasOwn(art.teams, team.name)
                  ? art.teams[team.name]
                  : undefined)
              }
              fallbackSrc={leagueTeamLogo(team.abbreviation, card.league)}
              name={team.name}
            />
            <span className="min-w-0 flex-1 font-medium">{team.name}</span>
            <span
              className={cn(
                "shrink-0 text-2xl font-medium tabular-nums",
                card.status === "final" && team.score !== high && "text-muted-foreground",
              )}
            >
              {team.score === null ? "–" : team.score.toFixed(places)}
            </span>
          </div>
        ))}
      </div>
      {card.detail && (
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>
      )}
    </Frame>
  );
}

export function ResultCard({ card }: { card: TotResultCard }) {
  if (card.type === "score") return <ScoreResult card={card} />;
  if (card.type === "event" || card.type === "agenda") return <CalendarResultCard card={card} />;
  if (card.type !== "facts") return <DomainResultCard card={card} />;
  const compact = card.rows.every(({ value }) => value.length <= 24 && !value.includes("\n"));
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
      description={card.detail}
      compact={compact}
    >
      {compact ? <ResultValueRows rows={card.rows} /> : <ResultFields fields={card.rows} />}
    </Frame>
  );
}
