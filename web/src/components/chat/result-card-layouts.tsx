import { keyedEntries } from "@/lib/keyed-entries";
import {
  AirplaneIcon,
  CheckIcon,
  CloudFogIcon,
  CloudIcon,
  CloudRainIcon,
  CloudSnowIcon,
  SunIcon,
  TruckIcon,
  TriangleAlertIcon,
  WindIcon,
  ZapIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  ResultDisclosure,
  ResultEmpty,
  ResultFields,
  ResultFrame as Frame,
  ResultLogo as Logo,
  ResultValueRows,
} from "./result-card-frame";
import {
  leagueTeamLogo,
  type TotResultCard,
  type WeatherCondition,
} from "../../../../backend/packages/shared/src/totResultCard.ts";

type DomainCard = Exclude<TotResultCard, { type: "score" | "event" | "agenda" | "facts" }>;
const WEATHER_LABELS = {
  clear: "Clear",
  cloudy: "Cloudy",
  rain: "Rain",
  snow: "Snow",
  storm: "Thunderstorms",
  fog: "Fog",
  wind: "Windy",
};
const WEATHER_ICONS = {
  clear: SunIcon,
  cloudy: CloudIcon,
  rain: CloudRainIcon,
  snow: CloudSnowIcon,
  storm: ZapIcon,
  fog: CloudFogIcon,
  wind: WindIcon,
};
const WEATHER_TONES = {
  clear: "text-(--tot-waiting)",
  cloudy: "text-muted-foreground",
  rain: "text-(--tot-weather-cool)",
  snow: "text-(--tot-weather-cool)",
  storm: "text-(--tot-waiting)",
  fog: "text-muted-foreground",
  wind: "text-muted-foreground",
};
const quoteTone = (direction: "up" | "down" | "flat" | "unknown") =>
  direction === "up"
    ? "text-(--tot-settled)"
    : direction === "down"
      ? "text-destructive"
      : "text-muted-foreground";
type StatusVariant = "success" | "warning" | "destructive" | "secondary";
// Only exact, observed status labels carry a state color. Unrecognized provider prose stays neutral.
const STATUS_VARIANTS: Record<"flight" | "delivery" | "work", Record<string, StatusVariant>> = {
  flight: {
    "on time": "success",
    landed: "success",
    arrived: "success",
    boarding: "warning",
    "in flight": "warning",
    delayed: "warning",
    diverted: "warning",
    cancelled: "destructive",
    canceled: "destructive",
  },
  delivery: {
    delivered: "success",
    shipped: "warning",
    "in transit": "warning",
    "out for delivery": "warning",
    delayed: "warning",
    exception: "destructive",
    cancelled: "destructive",
    canceled: "destructive",
  },
  work: {
    passed: "success",
    success: "success",
    succeeded: "success",
    completed: "success",
    merged: "success",
    deployed: "success",
    "ready for review": "success",
    pending: "warning",
    queued: "warning",
    running: "warning",
    "in progress": "warning",
    waiting: "warning",
    "awaiting approval": "warning",
    blocked: "warning",
    failed: "destructive",
    error: "destructive",
    cancelled: "destructive",
    canceled: "destructive",
  },
};
const statusVariant = (kind: keyof typeof STATUS_VARIANTS, status: string): StatusVariant =>
  Object.hasOwn(STATUS_VARIANTS[kind], status.trim().toLowerCase())
    ? STATUS_VARIANTS[kind][status.trim().toLowerCase()]!
    : "secondary";
function WeatherIcon({
  condition,
  large = false,
}: {
  condition: WeatherCondition;
  large?: boolean;
}) {
  const Icon = WEATHER_ICONS[condition];
  return (
    <span className="inline-flex shrink-0" role="img" aria-label={WEATHER_LABELS[condition]}>
      <Icon aria-hidden className={cn(WEATHER_TONES[condition], large ? "size-12" : "size-5")} />
    </span>
  );
}
function Sparkline({
  values,
  period,
  direction,
}: {
  values: number[];
  period: string;
  direction: "up" | "down" | "flat" | "unknown";
}) {
  const low = Math.min(...values),
    high = Math.max(...values),
    span = high - low;
  const points = values
    .map(
      (value, index) =>
        `${4 + (index / (values.length - 1)) * 312},${span ? 54 - ((value - low) / span) * 46 : 31}`,
    )
    .join(" ");
  return (
    <figure className="mt-4">
      <svg
        viewBox="0 0 320 62"
        role="img"
        aria-label={`${period}: ${values[0]} to ${values.at(-1)}`}
        className={cn("h-16 w-full", quoteTone(direction))}
      >
        <path d="M4 55H316" className="stroke-border" fill="none" />
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      <figcaption className="mt-1 text-xs text-muted-foreground">{period}</figcaption>
    </figure>
  );
}
const WORK_NAMES = {
  "pull-request": "Pull request",
  deployment: "Deployment",
  task: "Task",
  check: "Checks",
};

export function DomainResultCard({ card }: { card: DomainCard }) {
  if (card.type === "table") return <TableResult card={card} />;

  if (card.type === "weather") return <WeatherResult card={card} />;

  if (card.type === "flight") return <FlightResult card={card} />;

  if (card.type === "delivery") return <DeliveryResult card={card} />;

  if (card.type === "email") return <EmailResult card={card} />;

  if (card.type === "quote") return <QuoteResult card={card} />;

  return (
    <Frame
      title={card.title}
      description={`${card.provider.name} · ${WORK_NAMES[card.kind]}`}
      brand={card.provider}
      action={<Badge variant={statusVariant("work", card.status)}>{card.status}</Badge>}
      source={card.source}
      details={card.details}
    >
      {card.detail && (
        <p className="mb-4 text-xs leading-relaxed text-muted-foreground">{card.detail}</p>
      )}
      {card.checks?.length ? (
        <ul className="flex flex-col gap-3">
          {keyedEntries(card.checks).map(({ value: check, key }) => (
            <li key={key} className="flex items-center gap-3 text-sm">
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center",
                  check.state === "passed"
                    ? "text-(--tot-settled)"
                    : check.state === "failed"
                      ? "text-destructive"
                      : check.state === "pending"
                        ? "text-(--tot-waiting)"
                        : "text-muted-foreground",
                )}
              >
                {check.state === "passed" ? (
                  <CheckIcon className="size-4" />
                ) : check.state === "failed" ? (
                  <TriangleAlertIcon className="size-4" />
                ) : (
                  <span className="size-1.5 rounded-full bg-current" />
                )}
              </span>
              <span className="min-w-0 flex-1">{check.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground capitalize">
                {check.state}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {card.fields?.length ? (
        <div className="mt-4">
          <Separator className="mb-4" />
          <ResultFields fields={card.fields} />
        </div>
      ) : null}
    </Frame>
  );
}

function TableResult({ card }: { card: Extract<TotResultCard, { type: "table" }> }) {
  if (card.columns.length === 1) {
    return (
      <Frame title={card.title} source={card.source} details={card.details} compact>
        <ResultValueRows
          valueLabel={card.columns[0]}
          rows={card.rows.map((row) => ({
            label: row.label,
            value: row.values[0] ?? "",
            logoUrl: row.logoUrl,
            fallbackLogoUrl: leagueTeamLogo(row.abbreviation, card.league || ""),
          }))}
        />
      </Frame>
    );
  }
  return (
    <Frame
      title={card.title}
      description={card.league}
      source={card.source}
      details={card.details}
    >
      <div
        className="overflow-x-auto"
        role="region"
        aria-label={`${card.title} table`}
        tabIndex={0}
      >
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="bg-muted/50 text-muted-foreground">
              <th scope="col" className="px-3 py-2 text-left font-normal">
                {card.league || "Name"}
              </th>
              {keyedEntries(card.columns).map(({ value: column, key }) => (
                <th
                  key={key}
                  scope="col"
                  className="px-3 py-2 text-right font-normal whitespace-nowrap"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keyedEntries(card.rows).map(({ value: row, key }) => (
              <tr key={key} className="border-t border-border">
                <th scope="row" className="px-3 py-3 text-left font-normal">
                  <span className="flex min-w-28 items-center gap-2">
                    <Logo
                      src={row.logoUrl}
                      fallbackSrc={leagueTeamLogo(row.abbreviation, card.league || "")}
                      name={row.label}
                      size={6}
                    />
                    <span>{row.label}</span>
                  </span>
                </th>
                {row.values.map((value, column) => (
                  <td
                    key={card.columns[column]}
                    className="px-3 py-3 text-right tabular-nums whitespace-nowrap"
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Frame>
  );
}

function WeatherResult({ card }: { card: Extract<TotResultCard, { type: "weather" }> }) {
  return (
    <Frame
      title={`${card.location} weather`}
      source={card.source}
      details={card.details}
      description={card.summary || WEATHER_LABELS[card.condition]}
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-4xl font-medium tabular-nums">{card.temperature}</p>
        </div>
        <WeatherIcon condition={card.condition} large />
      </div>
      {(card.high || card.low) && (
        <p className="mt-3 text-xs text-muted-foreground">
          {[card.high && `High ${card.high}`, card.low && `Low ${card.low}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {card.forecast?.length ? (
        <ResultDisclosure title="Forecast">
          <ol className="flex gap-4 overflow-x-auto" aria-label="Forecast">
            {keyedEntries(card.forecast).map(({ value: hour, key }) => (
              <li key={key} className="flex min-w-12 shrink-0 flex-col items-center gap-2 text-xs">
                <span className="text-muted-foreground">{hour.label}</span>
                <WeatherIcon condition={hour.condition} />
                <span className="tabular-nums">{hour.temperature}</span>
              </li>
            ))}
          </ol>
        </ResultDisclosure>
      ) : null}
      {(card.feelsLike || card.wind || card.humidity) && (
        <div className="mt-4">
          <Separator className="mb-4" />
          <ResultFields
            fields={[
              ...(card.feelsLike ? [{ label: "Feels like", value: card.feelsLike }] : []),
              ...(card.wind ? [{ label: "Wind", value: card.wind }] : []),
              ...(card.humidity ? [{ label: "Humidity", value: card.humidity }] : []),
            ]}
          />
        </div>
      )}
      {card.alert && (
        <Alert className="mt-4">
          <TriangleAlertIcon aria-hidden className="text-(--tot-waiting)" />
          <AlertDescription>{card.alert}</AlertDescription>
        </Alert>
      )}
    </Frame>
  );
}

function FlightResult({ card }: { card: Extract<TotResultCard, { type: "flight" }> }) {
  return (
    <Frame
      title={`Flight ${card.number}`}
      description={card.airline.name}
      brand={card.airline}
      action={<Badge variant={statusVariant("flight", card.status)}>{card.status}</Badge>}
      source={card.source}
      details={card.details}
    >
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div>
          <p className="text-2xl font-medium">{card.departure.code}</p>
          <p className="mt-1 text-xs text-muted-foreground">{card.departure.city}</p>
        </div>
        <div className="flex flex-col items-center gap-2">
          <AirplaneIcon aria-hidden className="size-5 text-muted-foreground" />
          {card.duration && <span className="text-xs text-muted-foreground">{card.duration}</span>}
        </div>
        <div className="text-right">
          <p className="text-2xl font-medium">{card.arrival.code}</p>
          <p className="mt-1 text-xs text-muted-foreground">{card.arrival.city}</p>
        </div>
      </div>
      <Separator className="my-4" />
      <div className="grid grid-cols-2 gap-4">
        {keyedEntries([card.departure, card.arrival]).map(({ value: stop, key }, index) => (
          <div key={key} className={index ? "text-right" : undefined}>
            <p className="font-medium tabular-nums">{stop.time}</p>
            {stop.date && <p className="mt-1 text-xs text-muted-foreground">{stop.date}</p>}
            {(stop.gate || stop.terminal) && (
              <p className="mt-2 text-xs text-muted-foreground">
                {[stop.gate && `Gate ${stop.gate}`, stop.terminal && `Terminal ${stop.terminal}`]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
        ))}
      </div>
    </Frame>
  );
}

function DeliveryResult({ card }: { card: Extract<TotResultCard, { type: "delivery" }> }) {
  return (
    <Frame
      title={card.title}
      description={card.carrier.name}
      brand={card.carrier}
      action={<Badge variant={statusVariant("delivery", card.status)}>{card.status}</Badge>}
      source={card.source}
      details={card.details}
    >
      {card.eta && (
        <div className="flex items-start gap-3">
          <TruckIcon aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <div>
            <p className="text-xs text-muted-foreground">Expected arrival</p>
            <p className="mt-1 font-medium">{card.eta}</p>
          </div>
        </div>
      )}
      {card.steps?.length ? (
        <div className="mt-4">
          <Separator className="mb-4" />
          <ol className="flex flex-col gap-4">
            {keyedEntries(card.steps).map(({ value: step, key }) => (
              <li key={key} className="flex items-start gap-3 text-sm">
                <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
                  {step.state === "complete" ? (
                    <CheckIcon className="size-4 text-(--tot-settled)" />
                  ) : (
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        step.state === "current" ? "bg-(--tot-waiting)" : "bg-border",
                      )}
                    />
                  )}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1",
                    step.state !== "current" && "text-muted-foreground",
                  )}
                >
                  {step.label}
                </span>
                {step.at && (
                  <span className="max-w-[40%] text-right text-muted-foreground">{step.at}</span>
                )}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {card.trackingNumber && (
        <p className="mt-4 text-xs text-muted-foreground tabular-nums">
          Tracking {card.trackingNumber}
        </p>
      )}
    </Frame>
  );
}

function EmailResult({ card }: { card: Extract<TotResultCard, { type: "email" }> }) {
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
    >
      {!card.messages.length ? (
        <ResultEmpty>No messages in this result</ResultEmpty>
      ) : (
        <ol className="flex flex-col divide-y divide-border">
          {keyedEntries(card.messages).map(({ value: message, key }) => (
            <li key={key} className="flex items-start gap-3 py-4 first:pt-0 last:pb-0">
              <Logo src={message.avatarUrl} name={message.from} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-medium">{message.from}</p>
                  {message.receivedAt && (
                    <time
                      dateTime={message.receivedAt}
                      className="shrink-0 text-xs text-muted-foreground"
                    >
                      {new Date(message.receivedAt).toLocaleDateString([], {
                        month: "short",
                        day: "numeric",
                      })}
                    </time>
                  )}
                </div>
                <p className="mt-1 flex items-center gap-2">
                  {message.unread && (
                    <span
                      aria-label="Unread"
                      className="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                  )}
                  {message.subject}
                </p>
                {message.preview && (
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                    {message.preview}
                  </p>
                )}
                {message.body && (
                  <ResultDisclosure title="Read message">
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                      {message.body}
                    </p>
                  </ResultDisclosure>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Frame>
  );
}

function QuoteResult({ card }: { card: Extract<TotResultCard, { type: "quote" }> }) {
  return (
    <Frame
      title={card.symbol}
      description={card.name}
      brand={{ name: card.name, logoUrl: card.logoUrl }}
      action={card.marketState ? <Badge variant="outline">{card.marketState}</Badge> : undefined}
      source={card.source}
      details={card.details}
    >
      <p className="text-4xl font-medium tabular-nums">{card.price}</p>
      {(card.change || card.changePercent) && (
        <p className={cn("mt-1 text-sm tabular-nums", quoteTone(card.direction))}>
          {[card.change, card.changePercent && `(${card.changePercent})`].filter(Boolean).join(" ")}
        </p>
      )}
      {card.history && card.period && (
        <Sparkline values={card.history} period={card.period} direction={card.direction} />
      )}
      {card.fields?.length ? (
        <div className="mt-4">
          <Separator className="mb-4" />
          <ResultFields fields={card.fields} />
        </div>
      ) : null}
    </Frame>
  );
}
