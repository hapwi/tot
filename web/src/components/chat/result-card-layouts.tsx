import {
  AirplaneIcon, CalendarClockIcon, ChartLineIcon, CheckIcon, CloudFogIcon,
  CloudIcon, CloudRainIcon, CloudSnowIcon, GitPullRequestIcon, MailIcon, SunIcon, TruckIcon,
  TriangleAlertIcon, WindIcon, ZapIcon, ServerIcon, ListChecksIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { ResultDisclosure, ResultFields, ResultFrame as Frame, ResultLogo as Logo } from "./result-card-frame";
import { scoreTeamLogo, type TotResultCard, type WeatherCondition } from "../../../../backend/packages/shared/src/totResultCard.ts";

type DomainCard = Exclude<TotResultCard, { type: "score" | "event" | "facts" }>;
const WEATHER_LABELS = { clear: "Clear", cloudy: "Cloudy", rain: "Rain", snow: "Snow", storm: "Thunderstorms", fog: "Fog", wind: "Windy" };
const WEATHER_ICONS = { clear: SunIcon, cloudy: CloudIcon, rain: CloudRainIcon, snow: CloudSnowIcon, storm: ZapIcon, fog: CloudFogIcon, wind: WindIcon };
function WeatherIcon({ condition, large = false }: { condition: WeatherCondition; large?: boolean }) {
  const Icon = WEATHER_ICONS[condition];
  return <span className="inline-flex shrink-0" role="img" aria-label={WEATHER_LABELS[condition]}><Icon aria-hidden className={cn("text-muted-foreground", large ? "size-12" : "size-5")} /></span>;
}
function Sparkline({ values, period }: { values: number[]; period: string }) {
  const low = Math.min(...values), high = Math.max(...values), span = high - low;
  const points = values.map((value, index) => `${4 + index / (values.length - 1) * 312},${span ? 54 - (value - low) / span * 46 : 31}`).join(" ");
  return <figure className="mt-4">
    <svg viewBox="0 0 320 62" role="img" aria-label={`${period}: ${values[0]} to ${values.at(-1)}`} className="h-16 w-full text-foreground">
      <path d="M4 55H316" className="stroke-border" fill="none" />
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg><figcaption className="mt-1 text-xs text-muted-foreground">{period}</figcaption>
  </figure>;
}
const WORK_ICONS = { "pull-request": GitPullRequestIcon, deployment: ServerIcon, task: ListChecksIcon, check: CheckIcon };
const WORK_NAMES = { "pull-request": "Pull request", deployment: "Deployment", task: "Task", check: "Checks" };

export function DomainResultCard({ card }: { card: DomainCard }) {
  if (card.type === "table") return <Frame title={card.title} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <p className="mb-3 font-medium">{card.title}</p>
    <div className="overflow-x-auto" role="region" aria-label={`${card.title} table`} tabIndex={0}>
      <table className="w-full border-collapse text-xs">
        <thead><tr className="text-muted-foreground"><th scope="col" className="pb-2 text-left font-normal">{card.league || "Name"}</th>
          {card.columns.map((column, index) => <th key={index} scope="col" className="pb-2 pl-4 text-right font-normal whitespace-nowrap">{column}</th>)}
        </tr></thead>
        <tbody>{card.rows.map((row, index) => <tr key={index} className="border-t border-border">
          <th scope="row" className="py-2.5 text-left font-normal"><span className="flex min-w-28 items-center gap-2">
            <Logo src={scoreTeamLogo({ name: row.label, abbreviation: row.abbreviation, logoUrl: row.logoUrl, score: null }, card.league || "")} name={row.label} size={6} />
            <span>{row.label}</span>
          </span></th>
          {row.values.map((value, column) => <td key={column} className="py-2.5 pl-4 text-right tabular-nums whitespace-nowrap">{value}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </Frame>;

  if (card.type === "agenda") return <Frame title={card.title} source={card.source} details={card.details}>
    <div className="mb-4 flex items-center gap-2"><CalendarClockIcon aria-hidden className="size-4 text-muted-foreground" /><p className="font-medium">{card.title}</p></div>
    {!card.events.length ? <p className="text-muted-foreground">No events in this period</p> : <ol className="flex flex-col divide-y divide-border">
      {card.events.map((event, index) => {
        const start = new Date(event.allDay ? `${event.start}T00:00:00Z` : event.start);
        const clock = (value: Date) => value.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: card.timeZone });
        const time = event.allDay ? "All day" : `${clock(start)}${event.end ? ` – ${clock(new Date(event.end))}` : ""}`;
        const date = start.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: event.allDay ? "UTC" : card.timeZone });
        return <li key={index} className="flex gap-4 py-3 first:pt-0 last:pb-0">
          <div className="w-24 shrink-0"><time dateTime={event.start} className="text-xs tabular-nums">{time}</time><p className="mt-1 text-xs text-muted-foreground">{date}</p></div>
          <div className="min-w-0"><p className={cn("font-medium", event.cancelled && "text-muted-foreground line-through")}>{event.title}</p>
            {event.cancelled && <p className="mt-1 text-xs text-muted-foreground">Cancelled</p>}
            {event.location && <p className="mt-1 text-xs text-muted-foreground">{event.location}</p>}
          </div>
        </li>;
      })}
    </ol>}
    <p className="mt-4 text-xs text-muted-foreground">{card.timeZone}</p>
  </Frame>;

  if (card.type === "weather") return <Frame title={`${card.location} weather`} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <p className="font-medium">{card.location}</p>
    <div className="mt-3 flex items-center justify-between gap-4"><div>
      <p className="text-4xl font-medium tabular-nums">{card.temperature}</p>
      <p className="mt-1 text-muted-foreground">{card.summary || WEATHER_LABELS[card.condition]}</p>
    </div><WeatherIcon condition={card.condition} large /></div>
    {(card.high || card.low) && <p className="mt-3 text-xs text-muted-foreground">{[card.high && `High ${card.high}`, card.low && `Low ${card.low}`].filter(Boolean).join(" · ")}</p>}
    {card.forecast?.length ? <ResultDisclosure title="Forecast"><ol className="flex gap-4 overflow-x-auto" aria-label="Forecast">
      {card.forecast.map((hour, index) => <li key={index} className="flex min-w-12 shrink-0 flex-col items-center gap-2 text-xs">
        <span className="text-muted-foreground">{hour.label}</span><WeatherIcon condition={hour.condition} /><span className="tabular-nums">{hour.temperature}</span>
      </li>)}
    </ol></ResultDisclosure> : null}
    {(card.feelsLike || card.wind || card.humidity) && <div className="mt-4 border-t border-border pt-4"><ResultFields fields={[
      ...(card.feelsLike ? [{ label: "Feels like", value: card.feelsLike }] : []),
      ...(card.wind ? [{ label: "Wind", value: card.wind }] : []),
      ...(card.humidity ? [{ label: "Humidity", value: card.humidity }] : []),
    ]} /></div>}
    {card.alert && <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"><TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />{card.alert}</p>}
  </Frame>;

  if (card.type === "flight") return <Frame title={`Flight ${card.number}`} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <div className="flex items-center gap-3"><Logo src={card.airline.logoUrl} name={card.airline.name} />
      <div className="min-w-0 flex-1"><p className="font-medium">{card.airline.name}</p><p className="mt-1 text-xs text-muted-foreground">{card.number}</p></div>
      <span className="max-w-[40%] text-right text-xs text-muted-foreground">{card.status}</span>
    </div>
    <div className="mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
      <div><p className="text-2xl font-medium">{card.departure.code}</p><p className="mt-1 text-xs text-muted-foreground">{card.departure.city}</p></div>
      <div className="flex flex-col items-center gap-2"><AirplaneIcon aria-hidden className="size-5 text-muted-foreground" />{card.duration && <span className="text-xs text-muted-foreground">{card.duration}</span>}</div>
      <div className="text-right"><p className="text-2xl font-medium">{card.arrival.code}</p><p className="mt-1 text-xs text-muted-foreground">{card.arrival.city}</p></div>
    </div>
    <div className="mt-4 grid grid-cols-2 gap-4 border-t border-border pt-4">
      {[card.departure, card.arrival].map((stop, index) => <div key={index} className={index ? "text-right" : undefined}>
        <p className="font-medium tabular-nums">{stop.time}</p>{stop.date && <p className="mt-1 text-xs text-muted-foreground">{stop.date}</p>}
        {(stop.gate || stop.terminal) && <p className="mt-2 text-xs text-muted-foreground">{[stop.gate && `Gate ${stop.gate}`, stop.terminal && `Terminal ${stop.terminal}`].filter(Boolean).join(" · ")}</p>}
      </div>)}
    </div>
  </Frame>;

  if (card.type === "delivery") return <Frame title={`Delivery: ${card.title}`} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <div className="flex items-center gap-3"><Logo src={card.carrier.logoUrl} name={card.carrier.name} /><div className="min-w-0"><p className="font-medium">{card.title}</p><p className="mt-1 text-xs text-muted-foreground">{card.carrier.name}</p></div></div>
    <div className="mt-4 flex items-start gap-3"><TruckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><div><p className="font-medium">{card.status}</p>{card.eta && <p className="mt-1 text-xs text-muted-foreground">{card.eta}</p>}</div></div>
    {card.steps?.length ? <ol className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
      {card.steps.map((step, index) => <li key={index} className="flex items-start gap-3 text-xs">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">{step.state === "complete" ? <CheckIcon className="size-3 text-muted-foreground" /> : <span className={cn("size-1.5 rounded-full", step.state === "current" ? "bg-primary" : "bg-border")} />}</span>
        <span className={cn("min-w-0 flex-1", step.state !== "current" && "text-muted-foreground")}>{step.label}</span>
        {step.at && <span className="max-w-[40%] text-right text-muted-foreground">{step.at}</span>}
      </li>)}
    </ol> : null}
    {card.trackingNumber && <p className="mt-4 text-xs text-muted-foreground tabular-nums">Tracking {card.trackingNumber}</p>}
  </Frame>;

  if (card.type === "email") return <Frame title={card.title} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <div className="mb-4 flex items-center gap-2"><MailIcon aria-hidden className="size-4 text-muted-foreground" /><p className="font-medium">{card.title}</p></div>
    {!card.messages.length ? <p className="text-muted-foreground">No messages in this result</p> : <ol className="flex flex-col divide-y divide-border">
      {card.messages.map((message, index) => <li key={index} className="flex items-start gap-3 py-4 first:pt-0 last:pb-0">
        <Logo src={message.avatarUrl} name={message.from} />
        <div className="min-w-0 flex-1"><div className="flex items-baseline justify-between gap-3"><p className="font-medium">{message.from}</p>
          {message.receivedAt && <time dateTime={message.receivedAt} className="shrink-0 text-xs text-muted-foreground">{new Date(message.receivedAt).toLocaleDateString([], { month: "short", day: "numeric" })}</time>}
        </div><p className="mt-1 flex items-center gap-2">{message.unread && <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-primary" />}{message.subject}</p>
          {message.preview && <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{message.preview}</p>}
          {message.body && <ResultDisclosure title="Read message"><p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{message.body}</p></ResultDisclosure>}
        </div>
      </li>)}
    </ol>}
  </Frame>;

  if (card.type === "quote") return <Frame title={`${card.symbol} quote`} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <div className="flex items-center gap-3">{card.logoUrl ? <Logo src={card.logoUrl} name={card.name} /> : <ChartLineIcon aria-hidden className="size-6 text-muted-foreground" />}
      <div className="min-w-0"><p className="font-medium">{card.symbol}</p><p className="mt-1 text-xs text-muted-foreground">{card.name}</p></div>
      {card.marketState && <span className="ml-auto text-right text-xs text-muted-foreground">{card.marketState}</span>}
    </div>
    <p className="mt-4 text-3xl font-medium tabular-nums">{card.price}</p>
    {(card.change || card.changePercent) && <p className={cn("mt-1 text-sm tabular-nums", card.direction === "up" ? "text-emerald-600 dark:text-emerald-400" : card.direction === "down" ? "text-destructive" : "text-muted-foreground")}>
      {[card.change, card.changePercent && `(${card.changePercent})`].filter(Boolean).join(" ")}
    </p>}
    {card.history && card.period && <Sparkline values={card.history} period={card.period} />}
    {card.fields?.length ? <div className="mt-4 border-t border-border pt-4"><ResultFields fields={card.fields} /></div> : null}
  </Frame>;

  const WorkIcon = WORK_ICONS[card.kind];
  return <Frame title={`${WORK_NAMES[card.kind]}: ${card.title}`} source={card.source} details={card.details} checkedAt={card.checkedAt}>
    <div className="flex items-center gap-3">{card.provider.logoUrl ? <Logo src={card.provider.logoUrl} name={card.provider.name} /> : <WorkIcon aria-hidden className="size-5 text-muted-foreground" />}
      <div className="min-w-0"><p className="text-xs text-muted-foreground">{card.provider.name} · {WORK_NAMES[card.kind]}</p><p className="mt-1 font-medium">{card.title}</p></div>
    </div>
    <p className="mt-4 font-medium">{card.status}</p>
    {card.detail && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>}
    {card.checks?.length ? <ul className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
      {card.checks.map((check, index) => <li key={index} className="flex items-center gap-2.5 text-xs">
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", check.state === "passed" ? "bg-emerald-500" : check.state === "failed" ? "bg-destructive" : "bg-muted-foreground/50")} />
        <span className="min-w-0 flex-1">{check.label}</span><span className="text-muted-foreground">{check.state}</span>
      </li>)}
    </ul> : null}
    {card.fields?.length ? <div className="mt-4 border-t border-border pt-4"><ResultFields fields={card.fields} /></div> : null}
  </Frame>;
}
