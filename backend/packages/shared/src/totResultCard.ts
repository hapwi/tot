/** Read-only presentation data carried by a normal, durable assistant message. Never executable HTML. */
export type ResultSource = { label: string; url?: string; logoUrl?: string };
export type ScoreTeam = { name: string; abbreviation?: string; score: number | null; logoUrl?: string };
export type TotResultCard =
  | { type: "score"; league: string; status: "scheduled" | "live" | "final" | "postponed" | "cancelled";
      teams: [ScoreTeam, ScoreTeam]; source: ResultSource & { url: string }; detail?: string; checkedAt?: string }
  | { type: "event"; title: string; start: string; end?: string; allDay: boolean; timeZone: string;
      location?: string; cancelled?: boolean; source: ResultSource }
  | { type: "facts"; title: string; detail?: string; rows: { label: string; value: string; logoUrl?: string }[];
      source: ResultSource; checkedAt?: string };

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
export function resultHttpsUrl(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}
const instant = (value: unknown): value is string => text(value, 40) &&
  /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const optionalText = (value: unknown, max: number) => value === undefined || text(value, max);
const source = (value: unknown): value is ResultSource => record(value) && text(value.label, 80) &&
  (value.url === undefined || resultHttpsUrl(value.url)) && logo(value.logoUrl);
const logo = (value: unknown) => value === undefined || resultHttpsUrl(value);

export function parseTotResultCard(raw: string): TotResultCard | null {
  if (raw.length > 12000) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!record(value) || !source(value.source)) return null;
  if (value.type === "score") {
    if (!text(value.league, 40) || !["scheduled", "live", "final", "postponed", "cancelled"].includes(String(value.status)) ||
      !Array.isArray(value.teams) || value.teams.length !== 2 || !resultHttpsUrl(value.source.url) ||
      !optionalText(value.detail, 160) || (value.checkedAt !== undefined && !instant(value.checkedAt))) return null;
    if (!value.teams.every(team => record(team) && text(team.name, 80) && optionalText(team.abbreviation, 8) &&
      logo(team.logoUrl) && (team.score === null || (Number.isSafeInteger(team.score) && Number(team.score) >= 0 && Number(team.score) <= 10000)))) return null;
    if (["live", "final"].includes(String(value.status)) && value.teams.some(team => team.score === null)) return null;
    return value as TotResultCard;
  }
  if (value.type === "event") {
    if (!text(value.title, 160) || typeof value.allDay !== "boolean" || !text(value.timeZone, 80) ||
      !optionalText(value.location, 160) || (value.cancelled !== undefined && typeof value.cancelled !== "boolean")) return null;
    try { new Intl.DateTimeFormat("en", { timeZone: value.timeZone }).format(); } catch { return null; }
    const date = (v: unknown) => value.allDay ? text(v, 10) && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
      Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v : instant(v);
    if (!date(value.start) || (value.end !== undefined && (!date(value.end) || Date.parse(String(value.end)) < Date.parse(String(value.start))))) return null;
    return value as TotResultCard;
  }
  if (value.type === "facts") {
    if (!text(value.title, 160) || !optionalText(value.detail, 160) ||
      (value.checkedAt !== undefined && !instant(value.checkedAt)) ||
      !Array.isArray(value.rows) || value.rows.length < 1 || value.rows.length > 8 ||
      !value.rows.every(row => record(row) && text(row.label, 80) && text(row.value, 240) && logo(row.logoUrl))) return null;
    return value as TotResultCard;
  }
  return null;
}

const NBA_CODES: Record<string, string> = {
  ATL: "atl", BOS: "bos", BKN: "bkn", BRK: "bkn", CHA: "cha", CHI: "chi", CLE: "cle", DAL: "dal",
  DEN: "den", DET: "det", GS: "gs", GSW: "gs", HOU: "hou", IND: "ind", LAC: "lac", LAL: "lal",
  MEM: "mem", MIA: "mia", MIL: "mil", MIN: "min", NO: "no", NOP: "no", NY: "ny", NYK: "ny",
  OKC: "okc", ORL: "orl", PHI: "phi", PHX: "phx", PHO: "phx", POR: "por", SAC: "sac",
  SA: "sa", SAS: "sa", TOR: "tor", UTA: "utah", UTAH: "utah", WAS: "wsh", WSH: "wsh",
};
/** ESPN's public NBA team artwork; other leagues use source-supplied logos. */
export function scoreTeamLogo(team: ScoreTeam, league: string): string | undefined {
  if (team.logoUrl) return team.logoUrl;
  const code = league.toUpperCase() === "NBA" && NBA_CODES[team.abbreviation?.toUpperCase() ?? ""];
  return code ? `https://a.espncdn.com/i/teamlogos/nba/500/${code}.png` : undefined;
}

export const TOT_RESULT_CARD_GUIDANCE = `Native result cards. Present factual sports answers with a compact native card, including routine and persona results. Use score for a two-team score or matchup; facts for standings, statistics, sports news details and other concise sourced results such as weather or travel; event for calendar events. These are native read-only displays, not HTML or action approvals. In your final reply include a fenced tot-result block containing valid JSON with one of these shapes:
score: {"type":"score","league":string,"status":"scheduled"|"live"|"final"|"postponed"|"cancelled","teams":[{"name":string,"abbreviation"?:string,"score":number|null,"logoUrl"?:httpsURL},{same fields}],"source":{"label":string,"url":httpsURL,"logoUrl"?:httpsURL},"detail"?:string,"checkedAt"?:ISOtimestamp}
event: {"type":"event","title":string,"start":ISOtimestamp,"end"?:ISOtimestamp,"allDay":boolean,"timeZone":IANAzone,"location"?:string,"cancelled"?:boolean,"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL}}. All-day start/end are YYYY-MM-DD, end exclusive.
facts: {"type":"facts","title":string,"detail"?:string,"rows":[{"label":string,"value":string,"logoUrl"?:httpsURL}],"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL},"checkedAt"?:ISOtimestamp}. Use 1-8 rows.
Fill fields with actual observed tool/source results, not these schema placeholders. Never invent scores, events, status, logos, timestamps or source links; do not convert an unavailable score into zero. Use null scores before a game. Include source-confirmed team abbreviations for NBA artwork; other logos use actual source metadata. Keep live scores clearly dated when available. A brief takeaway may accompany the card; avoid repeating all its data in prose. Use more than one block for separate results when helpful; ordinary discussion needs no card. Calendar cards never assert a successful account change without a successful native result. Cards grant no new permissions.`;
