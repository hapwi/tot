import { parseTotResultCard, type BoxScore, type StatValue, type TotResultCard } from "../backend/packages/shared/src/totResultCard.ts";

type ScoreCard = Extract<TotResultCard, { type: "score" }>;
type FeedTeam = { id?: string; displayName?: string; shortDisplayName?: string; name?: string; location?: string; abbreviation?: string; logo?: string };
type Competitor = { team?: FeedTeam; score?: string | number };
type FeedStatus = { type?: { completed?: boolean; state?: string; name?: string } };
type FeedEvent = { id?: string; date?: string; status?: FeedStatus; competitions?: { date?: string; status?: FeedStatus; competitors?: Competitor[] }[] };
type Athlete = { athlete?: { displayName?: string; fullName?: string }; didNotPlay?: boolean; starter?: boolean; stats?: unknown[] };
type Statistics = { name?: string; type?: string; text?: string; displayName?: string; labels?: unknown[]; athletes?: Athlete[]; totals?: unknown[] };
type FeedData = { events?: FeedEvent[]; header?: FeedEvent; boxscore?: { players?: { team?: FeedTeam; statistics?: Statistics[] }[] } };
const feeds: Record<string, string> = { NBA: "basketball/nba", WNBA: "basketball/wnba", NFL: "football/nfl", MLB: "baseball/mlb", NHL: "hockey/nhl" };
const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const identity = (value: unknown) => String(value ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
const matches = (input: ScoreCard["teams"][number], team: FeedTeam) => [team.displayName, team.shortDisplayName, team.name, `${team.location ?? ""} ${team.name ?? ""}`].some(name => identity(name) === identity(input.name));
const teamsOf = (event: FeedEvent) => event.competitions?.[0]?.competitors ?? [];
const matchingGame = (card: ScoreCard, event: FeedEvent) => {
  const teams = teamsOf(event);
  const matched = card.teams.map(input => teams.find((entry) => matches(input, entry.team ?? {})));
  return teams.length === 2 && matched.every(Boolean) && new Set(matched.map(team => team?.team?.id ?? team?.team?.displayName)).size === 2;
};
const groupKey = (group: Statistics) => group.name ? `name:${group.name}` : group.type ? `type:${group.type}` : `columns:${JSON.stringify(group.labels)}`;
const scalar = (value: unknown) => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
const array = <T>(value: T[] | undefined): T[] => Array.isArray(value) ? value : [];
const SECTION_TITLES: Record<string, string> = { forwards: "Forwards", defenses: "Defense", skaters: "Skaters", goalies: "Goalies", defensive: "Defense", players: "Players" };
const sectionTitle = (name: string) => SECTION_TITLES[name] ?? name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^./, value => value.toUpperCase());
const cells = (values: unknown[]): StatValue[] => values.map(value => {
  if (!scalar(value)) throw new Error("The feed returned invalid statistic values.");
  return value === "" ? "–" : value as StatValue;
});

export class SportsDetails {
  private cache = new Map<string, { at: number; result: { card: ScoreCard; corrected: boolean } }>();
  private readonly fetcher: typeof fetch;
  private readonly clock: () => number;
  constructor(fetcher: typeof fetch = fetch, clock: () => number = Date.now) { this.fetcher = fetcher; this.clock = clock; }
  private async read(path: string): Promise<FeedData> {
    const response = await this.fetcher(`https://site.api.espn.com/apis/site/v2/sports/${path}`, {
      signal: AbortSignal.timeout(12000), headers: { accept: "application/json" }, redirect: "error",
    });
    if (!response.ok) throw new Error("The sports data feed did not return this game. Ask Tot to check another accurate source.");
    if (Number(response.headers.get("content-length")) > 4 * 1024 * 1024) throw new Error("The sports response exceeded the data limit.");
    if (!response.body) throw new Error("The sports data feed returned no data.");
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4 * 1024 * 1024) throw new Error("The sports response exceeded the data limit.");
        chunks.push(chunk.value);
      }
    } finally { await reader.cancel(); }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      return value as FeedData;
    }
    catch { throw new Error("The sports feed returned unreadable game data."); }
  }
  async load(input: unknown, timeZone = "UTC") {
    const card = parseTotResultCard(JSON.stringify(input));
    if (!card || card.type !== "score") throw new Error("Choose a valid saved score card.");
    const league = card.league.toUpperCase();
    const path = Object.hasOwn(feeds, league) ? feeds[league] : undefined;
    if (!path) throw new Error("This league needs another source. Ask Tot for its full box score.");
    try { new Intl.DateTimeFormat("en", { timeZone }).format(); } catch { throw new Error("Choose a valid time zone."); }
    const key = JSON.stringify([path, card.teams.map(team => [team.name, team.score]), card.status, card.date, card.source.url, timeZone]);
    const cached = this.cache.get(key);
    if (cached && this.clock() - cached.at < 60000) return cached.result;
    const source = new URL(card.source.url);
    let eventId: string | undefined;
    if (/(^|\.)espn\.com$/i.test(source.hostname))
      eventId = /\/gameId\/(\d{5,15})(?:\/|$)/.exec(source.pathname)?.[1] ??
        (source.hostname === "site.api.espn.com" && /^\d{5,15}$/.test(source.searchParams.get("event") ?? "") ? source.searchParams.get("event")! : undefined);
    const hint = source.hostname.replace(/^www\./, "") === "landofbasketball.com"
      ? /^\/box_scores\/(\d{4})\/(\d{2})(\d{2})[A-Za-z]+\.htm$/.exec(source.pathname) : null;
    const sourceDate = hint ? `${hint[1]}-${hint[2]}-${hint[3]}` : undefined;
    if (card.date && sourceDate && card.date !== sourceDate) throw new Error("The saved game date disagrees with its source. Ask Tot to confirm which game you want.");
    const date = card.date ?? sourceDate;
    if (date && !day(date)) throw new Error("The saved game date is invalid.");
    if (!eventId) {
      if (!date) throw new Error("This saved score has no game date. Ask Tot to identify the game before loading its player stats.");
      const schedule = await this.read(`${path}/scoreboard?dates=${date.replaceAll("-", "")}&limit=200`);
      const candidates = array(schedule.events).filter(event => matchingGame(card, event));
      const exact = candidates.filter(event => card.teams.every(input => {
        const team = teamsOf(event).find((entry) => matches(input, entry.team ?? {}));
        return input.score === null || Number(team?.score) === input.score;
      }));
      const event = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
      if (!event || !/^\d{5,15}$/.test(String(event.id))) throw new Error("No unique game matched these teams and date. Ask Tot to check another accurate source.");
      eventId = String(event.id);
    }
    const data = await this.read(`${path}/summary?event=${eventId}`);
    if (!matchingGame(card, data.header ?? {})) throw new Error("The returned box score belongs to different teams. It was not attached to this result.");
    const header = data.header!;
    const competition = header.competitions![0]!;
    const started = Date.parse(competition.date ?? header.date ?? "");
    if (!Number.isFinite(started)) throw new Error("The feed did not identify the game's date.");
    // League scoreboards assign a calendar day; cross-zone start times can be one day either side.
    if (date && Math.abs(started - Date.parse(`${date}T12:00:00Z`)) > 36 * 3600000)
      throw new Error("The returned box score belongs to a different date. It was not attached to this result.");
    const actualTeams = card.teams.map(input => teamsOf(header).find((entry) => matches(input, entry.team ?? {})));
    const players = actualTeams.map(team => array(data.boxscore?.players).find(entry => String(entry.team?.id) === String(team?.team?.id)));
    if (players.some(team => !team)) throw new Error("Player statistics were not returned for both teams. Ask Tot to check another accurate source.");
    const names = [...new Set(players.flatMap(team => array(team!.statistics).map(groupKey)))];
    const groups: NonNullable<BoxScore["groups"]> = [];
    if (names.length > 16) throw new Error("This game has too many statistic sections for one card.");
    for (const name of names) {
      const paired = players.map(team => array(team!.statistics).find(group => groupKey(group) === name));
      const first = paired.find(Boolean)!;
      const rawLabels = first.labels;
      if (!Array.isArray(rawLabels) || !rawLabels.length || rawLabels.length > 32 || !rawLabels.every((value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 24))
        throw new Error("A statistic section could not be represented completely. Ask Tot to check another accurate source.");
      const labels = rawLabels as string[];
      if (paired.some(group => group && JSON.stringify(group.labels) !== JSON.stringify(labels))) throw new Error("Team statistics used inconsistent columns. Ask Tot to check another source.");
      const stats = paired.map((group, index) => {
        const athletes = array(group?.athletes);
        if (athletes.some(entry => !entry.didNotPlay && (!Array.isArray(entry.stats) || entry.stats.length !== labels.length || !entry.stats.every(scalar))))
          throw new Error("Some player statistics were incomplete. Ask Tot to check another accurate source.");
        const rows = athletes.map(entry => ({
          name: String(entry.athlete?.displayName ?? entry.athlete?.fullName ?? ""), values: entry.didNotPlay ? labels.map((_: string, column: number) => column === 0 ? "DNP" : "–") : cells(entry.stats!),
          ...(typeof entry.starter === "boolean" ? { starter: entry.starter } : {}),
        }));
        if (rows.length > 40) throw new Error("This result has too many player rows for one box-score card.");
        return { team: index as 0 | 1, players: rows,
          ...(Array.isArray(group?.totals) && group.totals.length === labels.length && group.totals.every(scalar) ? { totals: cells(group.totals) } : {}) };
      });
      if (!stats.some(team => team.players.length)) continue;
      groups.push({ title: sectionTitle(String(first.displayName ?? first.name ?? first.type ?? first.text ?? "players")).slice(0, 80), columns: labels, teams: stats });
    }
    const first = groups.shift();
    if (!first) throw new Error("Player statistics are not available yet. Ask Tot to check another accurate source.");
    const statusType = competition.status?.type ?? header.status?.type ?? {};
    const status = statusType.completed ? "final" : statusType.state === "in" ? "live" : /postpon/i.test(String(statusType.name)) ? "postponed" : /cancel/i.test(String(statusType.name)) ? "cancelled" : "scheduled";
    const observed = actualTeams.map(team => ({
      name: String(team!.team!.displayName), abbreviation: String(team!.team!.abbreviation ?? ""),
      score: team?.score == null || team.score === "" ? null : Number(team.score),
      ...(typeof team!.team!.logo === "string" ? { logoUrl: team!.team!.logo } : {}),
    }));
    const gameDate = date ?? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(started));
    const result = parseTotResultCard(JSON.stringify({
      type: "score", league: card.league.toUpperCase(), status, date: gameDate, teams: observed,
      source: { label: "ESPN", url: `https://www.espn.com/${path.split("/")[1]}/boxscore/_/gameId/${eventId}` },
      checkedAt: new Date(this.clock()).toISOString(),
      boxScore: { expanded: true, title: first.title, columns: first.columns, teams: first.teams, ...(groups.length ? { groups } : {}) },
      ...(card.details ? { details: card.details } : {}),
    }));
    if (!result || result.type !== "score") throw new Error("The returned player data was incomplete or invalid. Ask Tot to check another source.");
    const value = { card: result, corrected: card.status !== result.status || card.teams.some((team, index) => team.score !== result.teams[index].score) };
    this.cache.set(key, { at: this.clock(), result: value });
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    return value;
  }
}
