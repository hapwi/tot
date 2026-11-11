/** Read-only presentation data carried by a normal, durable assistant message. Never executable HTML. */
export type ResultSource = { label: string; url?: string; logoUrl?: string };
export type ScoreTeam = { name: string; abbreviation?: string; score: number | null; logoUrl?: string };
export type WeatherCondition = "clear" | "cloudy" | "rain" | "snow" | "storm" | "fog" | "wind";
export type EventEntry = { title: string; start: string; end?: string; allDay: boolean; location?: string; cancelled?: boolean };
export type ResultBrand = { name: string; logoUrl?: string };
export type StatValue = string | number;
export type ResultField = { label: string; value: StatValue };
export type BoxScoreTeam = { team: 0 | 1; players: { name: string; values: StatValue[]; starter?: boolean }[]; totals?: StatValue[] };
export type BoxScoreGroup = { title: string; columns: string[]; teams: BoxScoreTeam[] };
export type BoxScore = { expanded?: boolean; title?: string; columns: string[]; teams: BoxScoreTeam[]; groups?: BoxScoreGroup[] };
export type FlightStop = { code: string; time: string; city?: string; date?: string; gate?: string; terminal?: string };
export type TotResultCard = (
  | { type: "score"; league: string; status: "scheduled" | "live" | "final" | "postponed" | "cancelled";
      teams: [ScoreTeam, ScoreTeam]; source: ResultSource & { url: string }; detail?: string; checkedAt?: string; date?: string; boxScore?: BoxScore }
  | { type: "event"; title: string; start: string; end?: string; allDay: boolean; timeZone: string;
      location?: string; cancelled?: boolean; source: ResultSource }
  | { type: "facts"; title: string; detail?: string; rows: { label: string; value: string; logoUrl?: string }[];
      source: ResultSource; checkedAt?: string }
  | { type: "table"; title: string; league?: string; columns: string[];
      rows: { label: string; abbreviation?: string; logoUrl?: string; values: StatValue[] }[]; source: ResultSource; checkedAt?: string }
  | { type: "agenda"; title: string; timeZone: string; events: EventEntry[]; source: ResultSource }
  | { type: "weather"; location: string; temperature: string; condition: WeatherCondition; summary?: string;
      high?: string; low?: string; feelsLike?: string; wind?: string; humidity?: string; alert?: string;
      forecast?: { label: string; temperature: string; condition: WeatherCondition }[]; source: ResultSource; checkedAt?: string }
  | { type: "flight"; airline: ResultBrand; number: string; status: string; departure: FlightStop; arrival: FlightStop;
      duration?: string; source: ResultSource; checkedAt?: string }
  | { type: "delivery"; title: string; carrier: ResultBrand; status: string; eta?: string; trackingNumber?: string;
      steps?: { label: string; state: "complete" | "current" | "pending"; at?: string }[]; source: ResultSource; checkedAt?: string }
  | { type: "email"; title: string; messages: { from: string; subject: string; preview?: string; body?: string; receivedAt?: string;
      avatarUrl?: string; unread?: boolean }[]; source: ResultSource; checkedAt?: string }
  | { type: "quote"; symbol: string; name: string; price: string; change?: string; changePercent?: string;
      direction: "up" | "down" | "flat" | "unknown"; logoUrl?: string; marketState?: string;
      history?: number[]; period?: string; fields?: ResultField[]; source: ResultSource; checkedAt?: string }
  | { type: "work"; kind: "pull-request" | "deployment" | "task" | "check"; title: string;
      provider: ResultBrand; status: string; detail?: string; fields?: ResultField[];
      checks?: { label: string; state: "passed" | "failed" | "pending" | "neutral" }[]; source: ResultSource; checkedAt?: string }) & { details?: { title?: string; fields: ResultField[] } };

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
const day = (value: unknown): value is string => text(value, 10) && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const zone = (value: unknown): value is string => {
  if (!text(value, 80)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; } catch { return false; }
};
const condition = (value: unknown) => ["clear", "cloudy", "rain", "snow", "storm", "fog", "wind"].includes(String(value));
const list = (value: unknown, max: number, check: (entry: unknown) => boolean, min = 0): value is unknown[] =>
  Array.isArray(value) && value.length >= min && value.length <= max && value.every(check);
const optionalList = (value: unknown, max: number, check: (entry: unknown) => boolean) => value === undefined || list(value, max, check);
const brand = (value: unknown) => record(value) && text(value.name, 80) && logo(value.logoUrl);
const scalar = (value: unknown) => text(value, 240) || (typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e12);
const field = (value: unknown) => record(value) && text(value.label, 80) && scalar(value.value);
const stop = (value: unknown) => record(value) && text(value.code, 8) && text(value.time, 40) &&
  ["city", "date", "gate", "terminal"].every(key => optionalText(value[key], 80));
const optionalText = (value: unknown, max: number) => value === undefined || text(value, max);
const source = (value: unknown): value is ResultSource => record(value) && text(value.label, 80) &&
  (value.url === undefined || resultHttpsUrl(value.url)) && logo(value.logoUrl);
const logo = (value: unknown) => value === undefined || resultHttpsUrl(value);

export function parseTotResultCard(raw: string): TotResultCard | null {
  if (raw.length > 64000) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!record(value) || !source(value.source)) return null;
  if (value.checkedAt !== undefined && !instant(value.checkedAt)) return null;
  if (value.details !== undefined && (!record(value.details) || !optionalText(value.details.title, 80) || !list(value.details.fields, 12, field, 1))) return null;
  if (value.type === "score") {
    if (!text(value.league, 40) || !["scheduled", "live", "final", "postponed", "cancelled"].includes(String(value.status)) ||
      !Array.isArray(value.teams) || value.teams.length !== 2 || !resultHttpsUrl(value.source.url) ||
      !optionalText(value.detail, 160) || (value.date !== undefined && !day(value.date))) return null;
    if (!value.teams.every(team => record(team) && text(team.name, 80) && optionalText(team.abbreviation, 8) &&
      logo(team.logoUrl) && (team.score === null || (Number.isSafeInteger(team.score) && Number(team.score) >= 0 && Number(team.score) <= 10000)))) return null;
    if (new Set(value.teams.map(team => String(team.name).toLowerCase().replace(/\s+/g, ""))).size !== 2) return null;
    if (["live", "final"].includes(String(value.status)) && value.teams.some(team => team.score === null)) return null;
    if (value.boxScore !== undefined) {
      const box = value.boxScore;
      const group = (entry: unknown): boolean => {
        if (!record(entry) || !list(entry.columns, 32, v => text(v, 24), 1)) return false;
        return list(entry.teams, 2, team => record(team) && [0, 1].includes(Number(team.team)) && typeof team.team === "number" &&
          list(team.players, 40, player => record(player) && text(player.name, 80) &&
            Array.isArray(player.values) && player.values.length === (entry.columns as unknown[]).length && player.values.every(scalar) &&
            (player.starter === undefined || typeof player.starter === "boolean")) &&
          (team.totals === undefined || Array.isArray(team.totals) && team.totals.length === (entry.columns as unknown[]).length && team.totals.every(scalar)), 2) &&
          new Set((entry.teams as { team: number }[]).map(team => team.team)).size === 2;
      };
      if (!record(box) || !optionalText(box.title, 80) || (box.expanded !== undefined && typeof box.expanded !== "boolean") || !group(box) ||
        !optionalList(box.groups, 15, entry => record(entry) && text(entry.title, 80) && group(entry))) return null;
    }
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
  if (value.type === "table") {
    if (!text(value.title, 160) || !optionalText(value.league, 40) || !list(value.columns, 5, v => text(v, 30), 1) ||
      !list(value.rows, 12, row => record(row) && text(row.label, 80) && optionalText(row.abbreviation, 8) && logo(row.logoUrl) &&
        Array.isArray(row.values) && row.values.length === (value.columns as unknown[]).length && row.values.every(scalar), 1)) return null;
    return value as TotResultCard;
  }
  if (value.type === "agenda") {
    if (!text(value.title, 160) || !zone(value.timeZone) || !list(value.events, 8, entry => record(entry) &&
      parseTotResultCard(JSON.stringify({ ...entry, type: "event", timeZone: value.timeZone, source: value.source })) !== null)) return null;
    return value as TotResultCard;
  }
  if (value.type === "weather") {
    if (!text(value.location, 120) || !text(value.temperature, 40) || !condition(value.condition) ||
      !["summary", "high", "low", "feelsLike", "wind", "humidity", "alert"].every(key => optionalText(value[key], key === "alert" ? 240 : 120)) ||
      !optionalList(value.forecast, 8, entry => record(entry) && text(entry.label, 40) && text(entry.temperature, 40) && condition(entry.condition))) return null;
    return value as TotResultCard;
  }
  if (value.type === "flight") {
    if (!brand(value.airline) || !text(value.number, 30) || !text(value.status, 80) || !stop(value.departure) || !stop(value.arrival) || !optionalText(value.duration, 40)) return null;
    return value as TotResultCard;
  }
  if (value.type === "delivery") {
    if (!text(value.title, 160) || !brand(value.carrier) || !text(value.status, 80) || !optionalText(value.eta, 120) || !optionalText(value.trackingNumber, 80) ||
      !optionalList(value.steps, 6, entry => record(entry) && text(entry.label, 80) && ["complete", "current", "pending"].includes(String(entry.state)) && optionalText(entry.at, 80))) return null;
    return value as TotResultCard;
  }
  if (value.type === "email") {
    if (!text(value.title, 160) || !list(value.messages, 6, entry => record(entry) && text(entry.from, 120) && text(entry.subject, 160) &&
      optionalText(entry.preview, 400) && optionalText(entry.body, 6000) && logo(entry.avatarUrl) && (entry.receivedAt === undefined || instant(entry.receivedAt)) &&
      (entry.unread === undefined || typeof entry.unread === "boolean"))) return null;
    return value as TotResultCard;
  }
  if (value.type === "quote") {
    if (!text(value.symbol, 20) || !text(value.name, 120) || !text(value.price, 60) || !["up", "down", "flat", "unknown"].includes(String(value.direction)) ||
      !logo(value.logoUrl) || !["change", "changePercent", "marketState", "period"].every(key => optionalText(value[key], 80)) ||
      !optionalList(value.fields, 6, field) || (value.history !== undefined &&
        (!list(value.history, 60, v => typeof v === "number" && Number.isFinite(v), 2) || !text(value.period, 80)))) return null;
    return value as TotResultCard;
  }
  if (value.type === "work") {
    if (!["pull-request", "deployment", "task", "check"].includes(String(value.kind)) || !text(value.title, 160) || !brand(value.provider) || !text(value.status, 80) ||
      !optionalText(value.detail, 240) || !optionalList(value.fields, 6, field) ||
      !optionalList(value.checks, 8, entry => record(entry) && text(entry.label, 120) && ["passed", "failed", "pending", "neutral"].includes(String(entry.state)))) return null;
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
const LEAGUE_LOGOS: Record<string, { path: string; aliases?: Record<string, string> }> = {
  NFL: { path: "nfl", aliases: { WAS: "wsh", JAC: "jax", LA: "lar" } },
  MLB: { path: "mlb", aliases: { CWS: "chw", KCR: "kc", SDP: "sd", SFG: "sf", TBR: "tb", WSN: "wsh", WAS: "wsh" } },
  NHL: { path: "nhl", aliases: { NJD: "nj", SJS: "sj", LAK: "la", TBL: "tb", UTA: "utah" } },
  WNBA: { path: "wnba", aliases: { NYL: "ny", LAS: "la", LVA: "lv", CON: "conn" } },
};
/** ESPN's public team artwork, using only source-provided league/team identity. */
export function scoreTeamLogo(team: ScoreTeam, league: string): string | undefined {
  if (team.logoUrl) return team.logoUrl;
  const name = league.toUpperCase(), abbreviation = team.abbreviation?.toUpperCase() ?? "";
  const definition = LEAGUE_LOGOS[name];
  const code = name === "NBA" ? NBA_CODES[abbreviation]
    : definition && /^[A-Z]{2,5}$/.test(abbreviation) ? definition.aliases?.[abbreviation] ?? abbreviation.toLowerCase() : undefined;
  return code ? `https://a.espncdn.com/i/teamlogos/${name === "NBA" ? "nba" : definition.path}/500/${code}.png` : undefined;
}

export const TOT_RESULT_CARD_GUIDANCE = `Native result cards. Present factual sports answers with a compact native card, including routine and persona results. Use score for a two-team score or matchup; facts for concise sports news details and other simple sourced results. Use the dedicated agenda, weather, flight, delivery, email, quote and work layouts below for those domains; event is for a single calendar event. Use table for standings and player/team statistics. These are native read-only displays, not HTML or action approvals. In your final reply include a fenced tot-result block containing valid JSON with one of these shapes:
score: {"type":"score","league":string,"status":"scheduled"|"live"|"final"|"postponed"|"cancelled","teams":[{"name":string,"abbreviation"?:string,"score":number|null,"logoUrl"?:httpsURL},{same fields}],"source":{"label":string,"url":httpsURL,"logoUrl"?:httpsURL},"detail"?:string,"checkedAt"?:ISOtimestamp,"date"?:YYYY-MM-DD,"boxScore"?:{"expanded"?:boolean,"title"?:string,"columns":[string],"teams":[{"team":0,"players":[{"name":string,"values":[string|number],"starter"?:boolean}],"totals"?:[string|number]},{"team":1,sameFields}]}}
event: {"type":"event","title":string,"start":ISOtimestamp,"end"?:ISOtimestamp,"allDay":boolean,"timeZone":IANAzone,"location"?:string,"cancelled"?:boolean,"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL}}. All-day start/end are YYYY-MM-DD, end exclusive.
facts: {"type":"facts","title":string,"detail"?:string,"rows":[{"label":string,"value":string,"logoUrl"?:httpsURL}],"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL},"checkedAt"?:ISOtimestamp}. Use 1-8 rows.
For live/final scores, retrieve accurate box-score player statistics and include boxScore for BOTH teams whenever available, up to 32 columns and 40 players per team. Include every populated section (hockey forwards, defense AND goalies; football passing/rushing/receiving; baseball batting AND pitching), never only the first or easiest category. Give boxScore.title the first section’s name. Additional statistical sections use optional boxScore.groups:[{"title":string,"columns":[string],"teams":sameShape}] with up to 15 sections. Team 0/1 refers to the corresponding score teams. Every player/totals values array matches columns. Do not fabricate missing player stats or totals. The user can expand this data within Tot. Set boxScore.expanded:true when the user explicitly asks for the full box score, so it opens immediately. All card types also support optional details:{"title"?:string,"fields":[{"label":string,"value":string|number}]} (1-12 rows) for extra observed information without crowding the summary. Omit absent optional fields.
Additional layouts (all require source as above; checkedAt is optional for snapshots):
table: {"type":"table","title":string,"league"?:string,"columns":[string],"rows":[{"label":string,"abbreviation"?:string,"logoUrl"?:httpsURL,"values":[string]}],"source":source}. Up to 5 columns, 12 rows; each values array matches columns. Use source-confirmed NBA/NFL/MLB/NHL/WNBA abbreviations for team artwork.
agenda: {"type":"agenda","title":string,"timeZone":IANAzone,"events":[{"title":string,"start":ISOtimestamp,"end"?:ISOtimestamp,"allDay":boolean,"location"?:string,"cancelled"?:boolean}],"source":source}. Up to 8 events; all-day dates are YYYY-MM-DD with exclusive end. An empty events array means no events were returned.
weather: {"type":"weather","location":string,"temperature":string,"condition":"clear"|"cloudy"|"rain"|"snow"|"storm"|"fog"|"wind","summary"?:string,"high"?:string,"low"?:string,"feelsLike"?:string,"wind"?:string,"humidity"?:string,"alert"?:string,"forecast"?:[{"label":string,"temperature":string,"condition":condition}],"source":source}. Include observed units; up to 8 forecast entries.
flight: {"type":"flight","airline":{"name":string,"logoUrl"?:httpsURL},"number":string,"status":string,"departure":{"code":string,"time":string,"city"?:string,"date"?:string,"gate"?:string,"terminal"?:string},"arrival":sameShape,"duration"?:string,"source":source}. Times/dates are source-provided airport-local display strings, never guessed conversions.
delivery: {"type":"delivery","title":string,"carrier":{"name":string,"logoUrl"?:httpsURL},"status":string,"eta"?:string,"trackingNumber"?:string,"steps"?:[{"label":string,"state":"complete"|"current"|"pending","at"?:string}],"source":source}. Up to 6 observed tracking steps; no invented progress or ETA.
email: {"type":"email","title":string,"messages":[{"from":string,"subject":string,"preview"?:string,"body"?:string,"receivedAt"?:ISOtimestamp,"avatarUrl"?:httpsURL,"unread"?:boolean}],"source":source}. Up to 6 actual messages; body is optional plain text returned by a native message read (up to 6000 characters), expandable inside Tot. Omit private identifiers not needed for the request.
quote: {"type":"quote","symbol":string,"name":string,"price":string,"change"?:string,"changePercent"?:string,"direction":"up"|"down"|"flat"|"unknown","logoUrl"?:httpsURL,"marketState"?:string,"history"?:[number],"period"?:string,"fields"?:[{"label":string,"value":string}],"source":source}. Price/change include source units. A chart needs 2-60 real observations and period, otherwise omit history.
work: {"type":"work","kind":"pull-request"|"deployment"|"task"|"check","title":string,"provider":{"name":string,"logoUrl"?:httpsURL},"status":string,"detail"?:string,"fields"?:[{"label":string,"value":string}],"checks"?:[{"label":string,"state":"passed"|"failed"|"pending"|"neutral"}],"source":source}. Use observed native results only. Existing task/delivery controls remain authoritative; a summary card never proves shipment or releases a gate.
Keep all cards inside Tot: source URLs are hidden provenance metadata, not outbound actions. Do not add box-score links or other outbound links in prose unless the user specifically asks for a source link. Use any accurate sports source, preferring primary league/team or established data feeds when available. Match the requested teams, calendar date, season and user timezone before presenting a score or player statistics; a season-labelled archive URL does not establish the game date. Include the confirmed game date when available. Never substitute an old matchup for a game tonight. An inaccessible saved link is not proof that the data is unavailable: try other accurate sources or structured game feeds. Keep actual source attribution rather than relabelling it as ESPN. Verify the matchup, date and game state before joining player data to a score.
Fill fields with actual observed tool/source results, not these schema placeholders. Never invent scores, events, status, logos, timestamps or source links; do not convert an unavailable score into zero. Use null scores before a game. Include source-confirmed team abbreviations for NBA/NFL/MLB/NHL/WNBA artwork; other logos use actual source metadata. Keep live scores clearly dated when available. A brief takeaway may accompany the card; avoid repeating all its data in prose. Use more than one block for separate results when helpful; ordinary discussion needs no card. Calendar cards never assert a successful account change without a successful native result. Cards grant no new permissions.`;
