/** Read-only presentation data carried by a normal, durable assistant message. Never executable HTML. */
export type ResultSource = { label: string; url?: string; logoUrl?: string };
export type ScoreTeam = { name: string; abbreviation?: string; score: number | null; logoUrl?: string };
export type WeatherCondition = "clear" | "cloudy" | "rain" | "snow" | "storm" | "fog" | "wind";
export type EventEntry = { title: string; location?: string; cancelled?: boolean; holiday?: boolean;
  calendar?: { name: string; color?: string }; color?: string; status?: "confirmed" | "tentative" | "cancelled" } & (
    | { allDay: boolean; start: string; end?: string; timeNote?: string }
    | { allDay: null; start?: string; end?: string; timeNote?: string }
  );
export type ConfirmedEventTime = Extract<EventEntry, { allDay: boolean }>;
export type ResultBrand = { name: string; logoUrl?: string };
export type StatValue = string | number;
export type ResultField = { label: string; value: StatValue };
export type FlightStop = { code: string; time: string; city?: string; date?: string; gate?: string; terminal?: string };
export type TotResultCard = (
  | { type: "score"; league: string; status: "scheduled" | "live" | "final" | "postponed" | "cancelled";
      teams: [ScoreTeam, ScoreTeam]; source: ResultSource; detail?: string; checkedAt?: string; date?: string }
  | (EventEntry & { type: "event"; date?: string; timeZone: string; source: ResultSource })
  | { type: "facts"; title: string; detail?: string; rows: { label: string; value: string; logoUrl?: string }[];
      source: ResultSource; checkedAt?: string }
  | { type: "table"; title: string; league?: string; columns: string[];
      rows: { label: string; abbreviation?: string; logoUrl?: string; values: StatValue[] }[]; source: ResultSource; checkedAt?: string }
  | { type: "agenda"; title: string; date?: string; timeZone: string; events: EventEntry[]; source: ResultSource }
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
  // @effect-diagnostics-next-line globalDate:off -- a pure calendar-day check shared with the browser.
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
const calendarColor = (value: unknown) => value === undefined || (typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value));
const reportedDate = (value: unknown) => day(value) || instant(value) || (text(value, 40) &&
  day(value.slice(0, 10)) && /^T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value.slice(10)));

export function parseTotResultCard(raw: string): TotResultCard | null {
  if (raw.length > 64000) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!record(value) || !source(value.source)) return null;
  if (value.checkedAt !== undefined && !instant(value.checkedAt)) return null;
  if (value.details !== undefined && (!record(value.details) || !optionalText(value.details.title, 80) || !list(value.details.fields, 12, field, 1))) return null;
  if (value.type === "score") {
    if (!text(value.league, 40) || !["scheduled", "live", "final", "postponed", "cancelled"].includes(String(value.status)) ||
      !Array.isArray(value.teams) || value.teams.length !== 2 ||
      !optionalText(value.detail, 160) || (value.date !== undefined && !day(value.date))) return null;
    if (!value.teams.every(team => record(team) && text(team.name, 80) && optionalText(team.abbreviation, 8) &&
      logo(team.logoUrl) && (team.score === null || (typeof team.score === "number" && Number.isFinite(team.score) && team.score >= 0 && team.score <= 10000)))) return null;
    if (new Set(value.teams.map(team => String(team.name).toLowerCase().replace(/\s+/g, ""))).size !== 2) return null;
    if (["live", "final"].includes(String(value.status)) && value.teams.some(team => team.score === null)) return null;
    const summary = { ...value };
    delete summary.boxScore;
    return summary as TotResultCard;
  }
  if (value.type === "event") {
    if (!text(value.title, 160) || (value.allDay != null && typeof value.allDay !== "boolean") || !zone(value.timeZone) ||
      (value.date !== undefined && !day(value.date)) || !optionalText(value.timeNote, 160) ||
      (value.holiday !== undefined && typeof value.holiday !== "boolean") ||
      !optionalText(value.location, 160) || (value.cancelled !== undefined && typeof value.cancelled !== "boolean") ||
      !calendarColor(value.color) || (value.calendar !== undefined && (!record(value.calendar) || !text(value.calendar.name, 80) || !calendarColor(value.calendar.color))) ||
      (value.status !== undefined && !["confirmed", "tentative", "cancelled"].includes(String(value.status)))) return null;
    const incompleteTimed = value.allDay === false && (!instant(value.start) || (value.end !== undefined && !instant(value.end)));
    if (value.allDay == null || incompleteTimed) {
      if ([value.start, value.end].some(v => v !== undefined && v !== null && v !== "" && !reportedDate(v))) return null;
      const event: Record<string, unknown> = { ...value, allDay: null };
      if (!event.start) delete event.start;
      if (!event.end) delete event.end;
      return event as TotResultCard;
    }
    const date = (v: unknown) => value.allDay ? day(v) : instant(v);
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
    if (!text(value.title, 160) || (value.date !== undefined && !day(value.date)) || !zone(value.timeZone) || !Array.isArray(value.events) || value.events.length > 8) return null;
    const events: EventEntry[] = [];
    for (const entry of value.events) {
      if (!record(entry)) return null;
      const event = parseTotResultCard(JSON.stringify({ ...entry, type: "event", timeZone: value.timeZone, source: value.source }));
      if (event?.type !== "event") return null;
      const { type: _type, timeZone: _timeZone, source: _source, ...normalized } = event;
      events.push(normalized);
    }
    return { ...value, events } as TotResultCard;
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
export function leagueTeamLogo(teamCode: string | undefined, league: string): string | undefined {
  const name = league.trim().toUpperCase(), abbreviation = teamCode?.trim().toUpperCase() ?? "";
  const definition = LEAGUE_LOGOS[name];
  const code = name === "NBA" ? NBA_CODES[abbreviation]
    : definition && /^[A-Z]{2,5}$/.test(abbreviation) ? definition.aliases?.[abbreviation] ?? abbreviation.toLowerCase() : undefined;
  return code ? `https://a.espncdn.com/i/teamlogos/${name === "NBA" ? "nba" : definition?.path}/500/${code}.png` : undefined;
}

export const TOT_RESULT_CARD_GUIDANCE = `Native result cards. Follow Presentation choice: a card is one option, not the default for every answer. When a native layout adds useful structure, choose the matching one. Simple answers can be prose and custom visuals can use html_render. For weather, use the weather layout as directed by Presentation choice, even for a single temperature. Keep quick weather cards brief and omit unavailable fields. For provider limits use tot_usage with show:true. Keep plain conversation, internal checks and explicit text-only answers in prose. Use a compact native card when it helps present sports data, including routine and persona results. For a score request, include one fenced tot-result score card per verified two-team matchup by default, including fractional fantasy points. Honor explicit text-only requests. Name the actual feed in source.label and include its URL when supplied. Use facts only when a set of sourced details is easier to scan as rows. Calendar/day-schedule cards MUST use agenda (or event for one event), never generic facts/table rows: structured dates enable the compact day agenda, all-day rows and timed schedule. If presenting one of those domains as a native card, use its dedicated weather, flight, delivery, email, quote or work layout. Use table for standings and player/team statistics. These are native read-only displays, not HTML or action approvals. In your final reply include a fenced tot-result block containing valid JSON with one of these shapes:
score: {"type":"score","league":string,"status":"scheduled"|"live"|"final"|"postponed"|"cancelled","teams":[{"name":string,"abbreviation"?:string,"score":number|null,"logoUrl"?:httpsURL},{same fields}],"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL},"detail"?:string,"checkedAt"?:ISOtimestamp,"date"?:YYYY-MM-DD}
event: {"type":"event","date"?:YYYY-MM-DD,"title":string,"start"?:ISOtimestampOrReportedLocalDateTime,"end"?:ISOtimestampOrReportedLocalDateTime,"allDay":boolean|null,"holiday"?:boolean,"timeNote"?:string,"timeZone":IANAzone,"location"?:string,"cancelled"?:boolean,"calendar"?:{"name":string,"color"?:hexColor},"color"?:hexColor,"status"?:"confirmed"|"tentative"|"cancelled","source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL}}. All-day start/end are YYYY-MM-DD, end exclusive.
facts: {"type":"facts","title":string,"detail"?:string,"rows":[{"label":string,"value":string,"logoUrl"?:httpsURL}],"source":{"label":string,"url"?:httpsURL,"logoUrl"?:httpsURL},"checkedAt"?:ISOtimestamp}. Use 1-8 rows.
Score cards show the result only. Do not add boxScore data or retrieve player-by-player statistics just to show a score. All card types also support optional details:{"title"?:string,"fields":[{"label":string,"value":string|number}]} (1-12 rows) for extra observed information without crowding the summary. Omit absent optional fields.
Use actual source-confirmed artwork where the domain fields support it: team logoUrl, facts/table row logoUrl, airline.logoUrl, carrier.logoUrl, provider.logoUrl, company logoUrl and email sender avatarUrl. For Sleeper matchups, match the league team to its owner and use the team avatar or the owner’s Sleeper thumbnail if available. Preserve the observed brand/sender names so known exact app identities can use Tot's vendored brand marks when artwork is absent. Do not invent image URLs, use guessed logo endpoints, substitute a source logo for a sender/company, or add random colors to compensate for missing artwork. Weather condition, quote direction, event/calendar color and observed status provide their own meaningful visual color. Keep unknown identities and unrecognized status prose neutral; source objects remain internal provenance.
Additional layouts (all require source as above; checkedAt is optional for snapshots):
table: {"type":"table","title":string,"league"?:string,"columns":[string],"rows":[{"label":string,"abbreviation"?:string,"logoUrl"?:httpsURL,"values":[string]}],"source":source}. Up to 5 columns, 12 rows; each values array matches columns. Use source-confirmed NBA/NFL/MLB/NHL/WNBA abbreviations for team artwork.
agenda: {"type":"agenda","title":string,"date"?:YYYY-MM-DD,"timeZone":IANAzone,"events":[{"title":string,"start"?:ISOtimestampOrReportedLocalDateTime,"end"?:ISOtimestampOrReportedLocalDateTime,"allDay":boolean|null,"holiday"?:boolean,"timeNote"?:string,"location"?:string,"cancelled"?:boolean,"calendar"?:{"name":string,"color"?:hexColor},"color"?:hexColor,"status"?:"confirmed"|"tentative"|"cancelled"}],"source":source}. Up to 8 events; all-day dates are YYYY-MM-DD with exclusive end. Supply date for a requested single-day agenda, including empty results. An empty events array means no events were returned; never drop returned events just because timing is incomplete.
For calendar retrieval, use the requested day's explicit RFC3339 bounds on every selected calendar, follow next_page_token, and read event details when search returns blank or incomplete start/end. With Google Calendar prefer search_events with timezone_str set to the requested IANA zone; search may return blank times. read_event can still return offset-less times without an all-day flag: retain that uncertainty rather than guessing an offset or all-day status. Do not claim there are no other events unless all requested calendars/pages were successfully checked. Reuse observed calendar names/background colors from list_calendars. When displaying calendar events in a native card, use agenda or event, never a facts/table card with event titles as labels and time descriptions as values. Keep each event structured so Tot can separate all-day events from chronological timed events. Read allDay from explicit source date-only/all-day semantics; midnight timestamps alone do not mean all-day. If an agenda is useful but event times or all-day/timezone semantics are missing, still emit the agenda: use allDay:null, omit unavailable start/end, preserve valid offset-less timestamps only as reported values, and optionally add a short timeNote. These rows appear in Time unconfirmed, never in All day or the confirmed Schedule. Missing metadata must not suppress the card or turn returned events into an empty agenda. Preserve actual offsets for timed events and use the requested IANA timeZone. Keep an all-day exclusive end as provided; never timezone-shift date-only values. Calendar names, event colors, calendar colors, location and status must come from observed data. Colors are #RGB or #RRGGBB; event color takes precedence over calendar color. Resolve provider color IDs through its supported color metadata when available, otherwise omit colors rather than guessing. Missing colors render neutrally. Set holiday:true only from observed holiday-calendar membership or explicit holiday/category metadata, not from a matching title. Holidays get a distinct observance treatment. Routine confirmed status and calendar names are kept internal; do not add Confirmed or Google Calendar lines to visible details. Do not invent a calendar name, location or confirmation status. Existing generic cards are retained as written; do not infer calendar fields by parsing their prose.
weather: {"type":"weather","location":string,"temperature":string,"condition":"clear"|"cloudy"|"rain"|"snow"|"storm"|"fog"|"wind","summary"?:string,"high"?:string,"low"?:string,"feelsLike"?:string,"wind"?:string,"humidity"?:string,"alert"?:string,"forecast"?:[{"label":string,"temperature":string,"condition":condition}],"source":source}. Include observed units; up to 8 forecast entries.
flight: {"type":"flight","airline":{"name":string,"logoUrl"?:httpsURL},"number":string,"status":string,"departure":{"code":string,"time":string,"city"?:string,"date"?:string,"gate"?:string,"terminal"?:string},"arrival":sameShape,"duration"?:string,"source":source}. Times/dates are source-provided airport-local display strings, never guessed conversions.
delivery: {"type":"delivery","title":string,"carrier":{"name":string,"logoUrl"?:httpsURL},"status":string,"eta"?:string,"trackingNumber"?:string,"steps"?:[{"label":string,"state":"complete"|"current"|"pending","at"?:string}],"source":source}. Up to 6 observed tracking steps; no invented progress or ETA.
email: {"type":"email","title":string,"messages":[{"from":string,"subject":string,"preview"?:string,"body"?:string,"receivedAt"?:ISOtimestamp,"avatarUrl"?:httpsURL,"unread"?:boolean}],"source":source}. Up to 6 actual messages; body is optional plain text returned by a native message read (up to 6000 characters), expandable inside Tot. Omit private identifiers not needed for the request.
quote: {"type":"quote","symbol":string,"name":string,"price":string,"change"?:string,"changePercent"?:string,"direction":"up"|"down"|"flat"|"unknown","logoUrl"?:httpsURL,"marketState"?:string,"history"?:[number],"period"?:string,"fields"?:[{"label":string,"value":string}],"source":source}. Price/change include source units. A chart needs 2-60 real observations and period, otherwise omit history.
work: {"type":"work","kind":"pull-request"|"deployment"|"task"|"check","title":string,"provider":{"name":string,"logoUrl"?:httpsURL},"status":string,"detail"?:string,"fields"?:[{"label":string,"value":string}],"checks"?:[{"label":string,"state":"passed"|"failed"|"pending"|"neutral"}],"source":source}. Use observed native results only. Existing task/delivery controls remain authoritative; a summary card never proves shipment or releases a gate.
Keep all cards inside Tot: source labels, source artwork and source URLs are internal provenance metadata, not visible source footers or outbound actions. Preserve the source object accurately, but do not add a Source line to prose or card details. Do not add outbound links in prose unless the user specifically asks for a source link. Use any accurate sports source, preferring primary league/team or established data feeds when available. Match the requested teams, calendar date, season and user timezone before presenting a score or player statistics; a season-labelled archive URL does not establish the game date. Include the confirmed game date when available. Never substitute an old matchup for a game tonight. An inaccessible saved link is not proof that the data is unavailable: try other accurate sources or structured game feeds. Keep actual source attribution rather than relabelling it as ESPN. Verify the matchup, date and game state before reporting a score.
Fill fields with actual observed tool/source results, not these schema placeholders. Never invent scores, events, status, logos, timestamps or source links; do not convert an unavailable score into zero. Use null scores before a game. Include source-confirmed team abbreviations for NBA/NFL/MLB/NHL/WNBA artwork; other logos use actual source metadata. Keep live scores clearly dated when available. A brief takeaway may accompany the card; do not restate its data in prose. Use more than one block for separate results when helpful; ordinary discussion needs no card. If the observed data does not fit a supported shape, answer in prose or, when a visual genuinely helps, a custom inline html_render visual instead of emitting an invalid result block. Calendar cards never assert a successful account change without a successful native result. Cards grant no new permissions.`;
