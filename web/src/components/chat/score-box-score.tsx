import { useState } from "react";
import { Button } from "@/components/ui/button";
import { getJson } from "@/lib/api";
import { useDirectChat } from "./chat-context";
import { boxScoreRequest } from "@/lib/chat/result-card-request";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ResultDisclosure, ResultLogo } from "./result-card-frame";
import { parseTotResultCard, scoreTeamLogo, type BoxScoreTeam, type TotResultCard } from "../../../../backend/packages/shared/src/totResultCard.ts";

type ScoreCard = Extract<TotResultCard, { type: "score" }>;
function PlayerTable({ columns, stats, title }: { columns: string[]; stats: BoxScoreTeam; title: string }) {
  return <div role="region" aria-label={title} tabIndex={0} className="overflow-x-auto rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <table className="w-full border-collapse text-xs">
      <thead><tr className="text-muted-foreground"><th scope="col" className="sticky left-0 z-10 min-w-32 bg-card pb-2 pr-4 text-left font-normal">Player</th>
        {columns.map((column, index) => <th key={index} scope="col" className="pb-2 pl-4 text-right font-normal whitespace-nowrap">{column}</th>)}
      </tr></thead>
      <tbody>{stats.players.map((player, index) => <tr key={index} className="border-t border-border">
        <th scope="row" className="sticky left-0 z-10 bg-card py-2.5 pr-4 text-left font-normal">{player.name}{player.starter && <span className="sr-only">, starter</span>}</th>
        {player.values.map((value, column) => <td key={column} className="py-2.5 pl-4 text-right tabular-nums whitespace-nowrap">{value}</td>)}
      </tr>)}</tbody>
      {stats.totals && <tfoot><tr className="border-t border-border"><th scope="row" className="sticky left-0 z-10 bg-card py-2.5 pr-4 text-left font-medium">Team totals</th>
        {stats.totals.map((value, index) => <td key={index} className="py-2.5 pl-4 text-right font-medium tabular-nums whitespace-nowrap">{value}</td>)}
      </tr></tfoot>}
    </table>
    {!stats.players.length && <p className="py-3 text-xs text-muted-foreground">No player rows were returned for this section</p>}
  </div>;
}
export function ScoreBoxScore({ card, messageId, onResolved }: {
  card: ScoreCard; messageId?: string; onResolved: (result: { card: ScoreCard; corrected: boolean }) => void;
}) {
  const session = useDirectChat();
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState<string | null>(null);
  async function load() {
    if (busy) return;
    setAttempted(true); setBusy(true); setError(null);
    try {
      // Public sports data only. The host fetches a fixed feed, never an arbitrary card URL.
      const input = { type: card.type, league: card.league, status: card.status, teams: card.teams, source: card.source, ...(card.date ? { date: card.date } : {}) };
      const query = new URLSearchParams({ card: JSON.stringify(input), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      const result = await getJson<{ card: unknown; corrected: boolean }>(`/api/results/score-details?${query}`, { signal: AbortSignal.timeout(30000) });
      const parsed = parseTotResultCard(JSON.stringify(result.card));
      if (!parsed || parsed.type !== "score" || !parsed.boxScore) throw new Error("Player data could not be read. Ask Tot to check another accurate source.");
      onResolved({ card: parsed, corrected: result.corrected === true });
    } catch (error) { setError(error instanceof Error ? error.message : "The player stats could not be loaded."); }
    finally { setBusy(false); }
  }
  async function requestAnotherSource() {
    if (!session || busy || sent) return;
    setBusy(true); setError(null);
    try {
      const command = boxScoreRequest(session.getState(), session.environmentId, session.thread.threadId, messageId, card);
      await session.send(command); setSent(true);
    } catch (error) { setError(error instanceof Error ? error.message : "The box score request could not be sent."); }
    finally { setBusy(false); }
  }
  const open = (expanded: boolean) => {
    if (expanded && !attempted && !busy) void load();
  };
  if (!card.boxScore) return card.status === "live" || card.status === "final" ? <ResultDisclosure title="Box score" onOpenChange={open}>
    <p role="status" className="text-xs leading-relaxed text-muted-foreground">{sent ? "Tot will reply with the player stats here." : busy || !attempted ? "Loading both teams’ statistics…" : "Statistics could not be loaded"}</p>
    {error && <><p role="alert" className="mt-3 text-xs leading-relaxed text-muted-foreground">{error}</p><div className="mt-3 flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy || sent} onClick={() => void load()}>Try again</Button>
      {session?.thread.threadId.startsWith("tot-chat:") && <Button size="sm" variant="ghost" disabled={busy || sent} onClick={() => void requestAnotherSource()}>{sent ? "Requested" : "Ask Tot to check another source"}</Button>}
    </div></>}
  </ResultDisclosure> : null;
  const box = card.boxScore;
  return <ResultDisclosure title="Box score" defaultOpen={box.expanded} onOpenChange={open}>
    <Tabs defaultValue="0">
      <TabsList className="mb-3 w-full" aria-label="Box score teams">
        {card.teams.map((team, index) => <TabsTrigger key={index} value={String(index)} className="min-w-0 flex-1 gap-2">
          <ResultLogo src={scoreTeamLogo(team, card.league)} name={team.name} size={4} /><span className="truncate">{team.abbreviation || team.name}</span>
          <span className="sr-only">{team.abbreviation ? team.name : ""}</span>
        </TabsTrigger>)}
      </TabsList>
      {box.teams.map(stats => <TabsContent key={stats.team} value={String(stats.team)}>
        {box.title && <p className="mb-3 font-medium">{box.title}</p>}
        <PlayerTable columns={box.columns} stats={stats} title={`${card.teams[stats.team].name} player stats`} />
        {box.groups?.map((group, index) => {
          const team = group.teams.find(entry => entry.team === stats.team);
          return team ? <div key={index} className="mt-5"><p className="mb-3 font-medium">{group.title}</p><PlayerTable columns={group.columns} stats={team} title={`${card.teams[stats.team].name} ${group.title}`} /></div> : null;
        })}
      </TabsContent>)}
    </Tabs>
    <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-3">
      <span className="text-xs text-muted-foreground">{card.checkedAt ? "Stats when checked" : "Saved statistics"}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>{busy ? "Refreshing…" : "Refresh stats"}</Button>
    </div>
    {error && <p role="alert" className="mt-3 text-xs leading-relaxed text-muted-foreground">{error}</p>}
  </ResultDisclosure>;
}
