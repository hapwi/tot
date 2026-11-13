import { keyedEntries } from "@/lib/keyed-entries";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { ResultEmpty, ResultFrame as Frame } from "./result-card-frame";
import type {
  ConfirmedEventTime,
  EventEntry,
  TotResultCard,
} from "../../../../backend/packages/shared/src/totResultCard.ts";

type CalendarCard = Extract<TotResultCard, { type: "event" | "agenda" }>;
type UnconfirmedEvent = Extract<EventEntry, { allDay: null }>;
const dateValue = (value: string) => new Date(`${value}T00:00:00Z`);
const dayLabel = (value: string, long = false) =>
  dateValue(value).toLocaleDateString([], {
    weekday: long ? "long" : "short",
    month: long ? "long" : "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const localDay = (value: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(new Date(value));
  const part = (name: string) => {
    const entry = parts.find((entry) => entry.type === name);
    if (!entry) throw new Error(`Calendar date is missing ${name}.`);
    return entry.value;
  };
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const startDay = (event: ConfirmedEventTime, zone: string) =>
  event.allDay ? event.start : localDay(event.start, zone);
const endDay = (event: ConfirmedEventTime, zone: string) =>
  !event.end
    ? startDay(event, zone)
    : event.allDay
      ? new Date(
          Math.max(dateValue(event.start).getTime(), dateValue(event.end).getTime() - 86400000),
        )
          .toISOString()
          .slice(0, 10)
      : localDay(event.end, zone);
const clock = (value: string, timeZone: string) =>
  new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone });
const cancelled = (event: EventEntry) => event.cancelled || event.status === "cancelled";
const eventColor = (event: EventEntry) => event.color ?? event.calendar?.color;
const timeRange = (event: ConfirmedEventTime, timeZone: string) => {
  if (event.allDay) return "All day";
  const endDate =
    event.end && startDay(event, timeZone) !== endDay(event, timeZone)
      ? `${new Date(event.end).toLocaleDateString([], { month: "short", day: "numeric", timeZone })}, `
      : "";
  return `${clock(event.start, timeZone)}${event.end ? ` – ${endDate}${clock(event.end, timeZone)}` : ""}`;
};
const reportedTime = (value: string) => {
  const date = dateValue(value.slice(0, 10)).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  if (value.length === 10) return date;
  const hour = Number(value.slice(11, 13)),
    minute = value.slice(14, 16);
  const offset = value.match(/(Z|[+-]\d{2}:\d{2})$/)?.[1];
  return `${date}, ${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}${offset ? ` ${offset === "Z" ? "UTC" : `UTC${offset}`}` : ""}`;
};

function CalendarDatePlate({ date }: { date: string }) {
  const value = dateValue(date);
  // The red-and-white dateplate is calendar branding requested by the user, not event/source color.
  const red = "#b92e24";
  return (
    <time
      dateTime={date}
      aria-label={dayLabel(date, true)}
      data-slot="calendar-date-plate"
      className="flex w-14 shrink-0 flex-col overflow-hidden rounded-lg border text-center"
      style={{ backgroundColor: "#fff", borderColor: red, color: red }}
    >
      <span className="py-1 text-xs font-medium" style={{ backgroundColor: red, color: "#fff" }}>
        {value.toLocaleDateString([], { weekday: "short", timeZone: "UTC" }).toUpperCase()}
      </span>
      <span className="py-1 text-2xl font-medium leading-8 tabular-nums">{value.getUTCDate()}</span>
    </time>
  );
}

function EventStatus({ event }: { event: EventEntry }) {
  return cancelled(event) ? (
    <Badge variant="destructive">Cancelled</Badge>
  ) : event.status === "tentative" ? (
    <Badge variant="warning">Tentative</Badge>
  ) : null;
}

function UnconfirmedTime({
  event,
  showLabel = true,
}: {
  event: UnconfirmedEvent;
  showLabel?: boolean;
}) {
  const reported = [event.start, event.end]
    .filter((value): value is string => Boolean(value))
    .map(reportedTime)
    .join(" – ");
  return (
    <div className="flex flex-col gap-1">
      {showLabel && <p className="text-sm text-(--tot-waiting)">Time unconfirmed</p>}
      {reported && <p className="break-words text-sm tabular-nums">Reported: {reported}</p>}
      {event.timeNote && (
        <p className="text-xs leading-relaxed text-muted-foreground">{event.timeNote}</p>
      )}
    </div>
  );
}

function CalendarRow({
  event,
  timeZone,
  showDate,
}: {
  event: ConfirmedEventTime;
  timeZone: string;
  showDate: boolean;
}) {
  const color = eventColor(event);
  const first = startDay(event, timeZone),
    last = endDay(event, timeZone);
  return (
    <li className="flex min-w-0 gap-4 py-3 first:pt-0 last:pb-0">
      {!event.allDay && (
        <div className="w-20 shrink-0 text-xs tabular-nums">
          <time dateTime={event.start} className="font-medium">
            {clock(event.start, timeZone)}
          </time>
          {event.end && (
            <div className="mt-1 text-muted-foreground">
              <span className="sr-only">Ends </span>
              {last !== first && (
                <span className="block">
                  {new Date(event.end).toLocaleDateString([], {
                    month: "short",
                    day: "numeric",
                    timeZone,
                  })}
                </span>
              )}
              <time dateTime={event.end}>{clock(event.end, timeZone)}</time>
            </div>
          )}
        </div>
      )}
      <div
        className="min-w-0 flex-1 border-l-2 border-muted-foreground/40 pl-3"
        style={color ? { borderColor: color } : undefined}
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <p
            className={cn(
              "min-w-0 font-medium",
              cancelled(event) && "text-muted-foreground line-through",
            )}
          >
            {event.title}
          </p>
          <EventStatus event={event} />
        </div>
        {event.allDay && (showDate || last > first) && (
          <p className="mt-1 text-xs text-muted-foreground">
            {dayLabel(first)}
            {last > first ? ` – ${dayLabel(last)}` : ""}
          </p>
        )}
        {event.location && (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{event.location}</p>
        )}
      </div>
    </li>
  );
}

function UnconfirmedCalendarRow({ event }: { event: UnconfirmedEvent }) {
  const color = eventColor(event);
  return (
    <li
      className="min-w-0 border-l-2 border-muted-foreground/40 py-1 pl-3"
      style={color ? { borderColor: color } : undefined}
    >
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <p className={cn("font-medium", cancelled(event) && "text-muted-foreground line-through")}>
          {event.title}
        </p>
        <EventStatus event={event} />
      </div>
      <UnconfirmedTime event={event} showLabel={false} />
      {event.location && <p className="mt-2 text-xs text-muted-foreground">{event.location}</p>}
    </li>
  );
}

function HolidayBand({
  event,
  timeZone,
  showDate,
  showTitle = true,
}: {
  event: EventEntry;
  timeZone: string;
  showDate: boolean;
  showTitle?: boolean;
}) {
  const color = eventColor(event);
  return (
    <div
      data-slot="calendar-holiday"
      className="min-w-0 rounded-lg border-l-4 border-muted-foreground/40 bg-muted/50 p-3"
      style={
        color
          ? { borderColor: color, backgroundColor: `color-mix(in srgb, ${color} 8%, var(--card))` }
          : undefined
      }
    >
      {showTitle && (
        <div className="mb-2 flex flex-wrap items-baseline gap-2">
          <p
            className={cn("font-medium", cancelled(event) && "text-muted-foreground line-through")}
          >
            {event.title}
          </p>
          <EventStatus event={event} />
        </div>
      )}
      {event.allDay === null ? (
        <UnconfirmedTime event={event} />
      ) : (
        <>
          <p className="text-sm tabular-nums">{timeRange(event, timeZone)}</p>
          {!showTitle && !event.allDay && (
            <p className="mt-1 text-xs text-muted-foreground">{timeZone}</p>
          )}
          {showDate && (
            <p className="mt-1 text-xs text-muted-foreground">
              {dayLabel(startDay(event, timeZone))}
              {endDay(event, timeZone) > startDay(event, timeZone)
                ? ` – ${dayLabel(endDay(event, timeZone))}`
                : ""}
            </p>
          )}
        </>
      )}
      {event.location && <p className="mt-2 text-xs text-muted-foreground">{event.location}</p>}
    </div>
  );
}

function SingleCalendarResult({ card }: { card: Extract<CalendarCard, { type: "event" }> }) {
  const date = deriveSingleCalendarResultDate(card);
  const last = card.allDay === null ? undefined : endDay(card, card.timeZone);
  const range = deriveSingleCalendarResultRange(date, last);
  const color = eventColor(card);
  const exceptionalStatus = cancelled(card) || card.status === "tentative";
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
      leading={date ? <CalendarDatePlate date={date} /> : undefined}
      action={
        card.holiday || exceptionalStatus ? (
          <div className="flex flex-wrap gap-2">
            {card.holiday && <Badge variant="secondary">Holiday</Badge>}
            <EventStatus event={card} />
          </div>
        ) : undefined
      }
      description={date ? `${dayLabel(date, true)}${range}` : undefined}
    >
      {card.holiday ? (
        <HolidayBand event={card} timeZone={card.timeZone} showDate={false} showTitle={false} />
      ) : (
        <div
          className="border-l-2 border-muted-foreground/40 pl-3"
          style={color ? { borderColor: color } : undefined}
        >
          {card.allDay === null ? (
            <UnconfirmedTime event={card} />
          ) : (
            <>
              <p className="text-xl font-medium tabular-nums">{timeRange(card, card.timeZone)}</p>
              {!card.allDay && (
                <p className="mt-1 text-xs text-muted-foreground">{card.timeZone}</p>
              )}
            </>
          )}
          {card.location && <p className="mt-3 text-sm text-muted-foreground">{card.location}</p>}
        </div>
      )}
    </Frame>
  );
}

export function CalendarResultCard({ card }: { card: CalendarCard }) {
  if (card.type === "event") return <SingleCalendarResult card={card} />;
  const events = card.events;
  const known = events.filter((event): event is ConfirmedEventTime => event.allDay !== null);
  const holidays = events.filter((event) => event.holiday);
  const allDay = known
    .filter((event) => event.allDay && !event.holiday)
    .sort((a, b) => a.start.localeCompare(b.start));
  const timed = known
    .filter((event) => !event.allDay && !event.holiday)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const unconfirmed = events.filter(
    (event): event is UnconfirmedEvent => event.allDay === null && !event.holiday,
  );
  const dates = known
    .flatMap((event) => [startDay(event, card.timeZone), endDay(event, card.timeZone)])
    .sort();
  const reportedDates = events
    .filter((event) => event.allDay === null && event.start)
    .map((event) => event.start!.slice(0, 10))
    .sort();
  const first = deriveCalendarResultCardFirst(card, dates, reportedDates);
  const last = dates.at(-1);
  const multipleDays = deriveCalendarResultCardMultipleDays(first, dates, last);
  const groups = new Map<string, ConfirmedEventTime[]>();
  for (const event of timed) {
    const day = startDay(event, card.timeZone);
    groups.set(day, [...(groups.get(day) ?? []), event]);
  }
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
      leading={first ? <CalendarDatePlate date={first} /> : undefined}
      description={
        <>
          <span className="block">
            {first &&
              `${dayLabel(first, true)}${multipleDays && !card.date ? ` – ${dayLabel(last!, true)}` : ""}`}
          </span>
          {known.length > 0 && <span className="text-xs">{card.timeZone}</span>}
        </>
      }
    >
      {!events.length ? (
        <ResultEmpty>No events in this period</ResultEmpty>
      ) : (
        <CalendarResultCardDetails
          sectionState={{ holidays, card, multipleDays, allDay, timed, groups, unconfirmed }}
        />
      )}
    </Frame>
  );
}

function deriveCalendarResultCardMultipleDays(
  first: string,
  dates: string[],
  last: string | undefined,
): boolean {
  return Boolean(first && dates.length && (dates[0] !== first || last !== first));
}

function deriveCalendarResultCardFirst(
  card: {
    type: "agenda";
    title: string;
    date?: string;
    timeZone: string;
    events: EventEntry[];
    source: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultSource;
  } & {
    details?: {
      title?: string;
      fields: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultField[];
    };
  },
  dates: string[],
  reportedDates: string[],
): string {
  return card.date || dates[0] || reportedDates[0];
}

function deriveSingleCalendarResultRange(
  date: string | undefined,
  last: string | undefined,
): string {
  return date && last && last > date ? ` – ${dayLabel(last, true)}` : "";
}

function deriveSingleCalendarResultDate(
  card:
    | ({
        title: string;
        location?: string;
        cancelled?: boolean;
        holiday?: boolean;
        calendar?: { name: string; color?: string };
        color?: string;
        status?: "confirmed" | "tentative" | "cancelled";
      } & { allDay: boolean; start: string; end?: string; timeNote?: string } & {
        type: "event";
        date?: string;
        timeZone: string;
        source: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultSource;
      } & {
        details?: {
          title?: string;
          fields: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultField[];
        };
      })
    | ({
        title: string;
        location?: string;
        cancelled?: boolean;
        holiday?: boolean;
        calendar?: { name: string; color?: string };
        color?: string;
        status?: "confirmed" | "tentative" | "cancelled";
      } & { allDay: null; start?: string; end?: string; timeNote?: string } & {
        type: "event";
        date?: string;
        timeZone: string;
        source: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultSource;
      } & {
        details?: {
          title?: string;
          fields: import("../../../../backend/packages/shared/src/totResultCard.ts").ResultField[];
        };
      }),
): string | undefined {
  return (
    card.date || (card.allDay === null ? card.start?.slice(0, 10) : startDay(card, card.timeZone))
  );
}

function CalendarResultCardDetails({
  sectionState,
}: {
  sectionState: {
    holidays: EventEntry[];
    card: Parameters<typeof CalendarResultCard>[0]["card"];
    multipleDays: ReturnType<typeof deriveCalendarResultCardMultipleDays>;
    allDay: ({
      title: string;
      location?: string;
      cancelled?: boolean;
      holiday?: boolean;
      calendar?: { name: string; color?: string };
      color?: string;
      status?: "confirmed" | "tentative" | "cancelled";
    } & { allDay: boolean; start: string; end?: string; timeNote?: string })[];
    timed: ({
      title: string;
      location?: string;
      cancelled?: boolean;
      holiday?: boolean;
      calendar?: { name: string; color?: string };
      color?: string;
      status?: "confirmed" | "tentative" | "cancelled";
    } & { allDay: boolean; start: string; end?: string; timeNote?: string })[];
    groups: Map<
      string,
      ({
        title: string;
        location?: string;
        cancelled?: boolean;
        holiday?: boolean;
        calendar?: { name: string; color?: string };
        color?: string;
        status?: "confirmed" | "tentative" | "cancelled";
      } & { allDay: boolean; start: string; end?: string; timeNote?: string })[]
    >;
    unconfirmed: ({
      title: string;
      location?: string;
      cancelled?: boolean;
      holiday?: boolean;
      calendar?: { name: string; color?: string };
      color?: string;
      status?: "confirmed" | "tentative" | "cancelled";
    } & { allDay: null; start?: string; end?: string; timeNote?: string })[];
  };
}) {
  const { holidays, card, multipleDays, allDay, timed, groups, unconfirmed } = sectionState;
  return (
    <div className="flex flex-col gap-4">
      {holidays.length > 0 && (
        <section aria-label="Holidays" className="flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">Holidays</p>
          {keyedEntries(holidays).map(({ value: event, key }) => (
            <HolidayBand key={key} event={event} timeZone={card.timeZone} showDate={multipleDays} />
          ))}
        </section>
      )}
      {allDay.length > 0 && (
        <section aria-label="All day events">
          <p className="mb-3 text-xs text-muted-foreground">All day</p>
          <ol className="flex flex-col">
            {keyedEntries(allDay).map(({ value: event, key }) => (
              <CalendarRow
                key={key}
                event={event}
                timeZone={card.timeZone}
                showDate={multipleDays}
              />
            ))}
          </ol>
        </section>
      )}
      {(holidays.length > 0 || allDay.length > 0) && timed.length > 0 && <Separator />}
      {timed.length > 0 && (
        <section aria-label="Timed events" className="flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">Schedule</p>
          {[...groups].map(([day, entries]) => (
            <div key={day}>
              {multipleDays && <p className="mb-3 text-xs font-medium">{dayLabel(day)}</p>}
              <ol className="flex flex-col">
                {keyedEntries(entries).map(({ value: event, key }) => (
                  <CalendarRow key={key} event={event} timeZone={card.timeZone} showDate={false} />
                ))}
              </ol>
            </div>
          ))}
        </section>
      )}
      {unconfirmed.length > 0 && (
        <section aria-label="Events with unconfirmed times" className="flex flex-col gap-3">
          {(holidays.length > 0 || allDay.length > 0 || timed.length > 0) && <Separator />}
          <p className="text-sm text-(--tot-waiting)">Time unconfirmed</p>
          <ol className="flex flex-col gap-4">
            {keyedEntries(unconfirmed).map(({ value: event, key }) => (
              <UnconfirmedCalendarRow key={key} event={event} />
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
