import { keyedEntries } from "@/lib/keyed-entries";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ResultEmpty, ResultFrame as Frame } from "./result-card-frame";
import type {
  ConfirmedEventTime,
  EventEntry,
  TotResultCard,
} from "../../../../backend/packages/shared/src/totResultCard.ts";

type CalendarCard = Extract<TotResultCard, { type: "event" | "agenda" }>;
type EventCard = Extract<CalendarCard, { type: "event" }>;
type UnconfirmedEvent = Extract<EventEntry, { allDay: null }>;

// Date-only values are calendar days, never instants: format them in UTC so they never shift.
const dateValue = (value: string) => new Date(`${value}T00:00:00Z`);
const dayFormat = (value: string, options: Intl.DateTimeFormatOptions) =>
  dateValue(value).toLocaleDateString([], { ...options, timeZone: "UTC" });
const fullDay = (value: string) =>
  dayFormat(value, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const shortDay = (value: string) =>
  dayFormat(value, { weekday: "short", month: "short", day: "numeric" });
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
/** One short zone name for the card ("MST"), with the IANA name kept for the tooltip. */
const zoneName = (timeZone: string, at: string) =>
  new Intl.DateTimeFormat([], { timeZone, timeZoneName: "short" })
    .formatToParts(new Date(at))
    .find((part) => part.type === "timeZoneName")?.value ?? timeZone;
const cancelled = (event: EventEntry) => event.cancelled || event.status === "cancelled";
const eventColor = (event: EventEntry) => event.color ?? event.calendar?.color;
const endLabel = (event: ConfirmedEventTime, timeZone: string, crosses: boolean) =>
  crosses
    ? new Date(event.end!).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      })
    : clock(event.end!, timeZone);
const reportedTime = (value: string) => {
  const date = dayFormat(value.slice(0, 10), { month: "short", day: "numeric" });
  if (value.length === 10) return date;
  const hour = Number(value.slice(11, 13)),
    minute = value.slice(14, 16);
  const offset = value.match(/(Z|[+-]\d{2}:\d{2})$/)?.[1];
  return `${date}, ${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}${offset ? ` ${offset === "Z" ? "UTC" : `UTC${offset}`}` : ""}`;
};
const reportedRange = (event: UnconfirmedEvent) =>
  [event.start, event.end]
    .filter((value): value is string => Boolean(value))
    .map(reportedTime)
    .join(" – ");
const dayRange = (first: string, last: string) =>
  last > first ? `${shortDay(first)} – ${shortDay(last)}` : shortDay(first);

/** A small neutral month/day tile; the full date stays available to assistive technology. */
function DateTile({ date }: { date: string }) {
  return (
    <time
      dateTime={date}
      aria-label={fullDay(date)}
      title={fullDay(date)}
      data-slot="calendar-date"
      className="flex size-10 shrink-0 flex-col items-center justify-center rounded-lg bg-muted leading-none"
    >
      <span className="text-ui-2xs font-medium text-muted-foreground uppercase">
        {dayFormat(date, { month: "short" })}
      </span>
      <span className="mt-0.5 text-body leading-none font-medium tabular-nums">
        {dateValue(date).getUTCDate()}
      </span>
    </time>
  );
}

function Marker({ event, className }: { event: EventEntry; className?: string }) {
  const color = eventColor(event);
  return (
    <span
      aria-hidden
      className={cn("w-0.5 shrink-0 self-stretch rounded-full bg-muted-foreground/30", className)}
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}

function EventStatus({ event }: { event: EventEntry }) {
  return cancelled(event) ? (
    <Badge variant="destructive">Cancelled</Badge>
  ) : event.status === "tentative" ? (
    <Badge variant="warning">Tentative</Badge>
  ) : null;
}

function EventTitle({ event }: { event: EventEntry }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span
        className={cn(
          "min-w-0 text-ui font-medium",
          cancelled(event) && "text-muted-foreground line-through",
        )}
      >
        {event.title}
      </span>
      <EventStatus event={event} />
    </span>
  );
}

function Meta({ parts }: { parts: (string | false | undefined)[] }) {
  const text = parts.filter(Boolean).join(" · ");
  return text ? (
    <span className="mt-0.5 block text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {text}
    </span>
  ) : null;
}

/** All-day entries and holidays sit above the timeline as compact, tinted rows. */
function AllDayRow({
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
    <li
      data-slot={event.holiday ? "calendar-holiday" : undefined}
      className="flex min-w-0 items-start gap-2.5 rounded-md bg-muted/60 px-2.5 py-1.5"
      style={
        color ? { backgroundColor: `color-mix(in srgb, ${color} 10%, var(--card))` } : undefined
      }
    >
      <Marker event={event} />
      <span className="min-w-0 flex-1">
        <EventTitle event={event} />
        <Meta
          parts={[
            event.holiday && "Holiday",
            !event.allDay &&
              `${clock(event.start, timeZone)}${event.end ? ` – ${endLabel(event, timeZone, last !== first)}` : ""}`,
            (showDate || last > first) && dayRange(first, last),
            event.location,
          ]}
        />
      </span>
    </li>
  );
}

function TimedRow({ event, timeZone }: { event: ConfirmedEventTime; timeZone: string }) {
  const crosses = Boolean(event.end) && endDay(event, timeZone) !== startDay(event, timeZone);
  return (
    <li className="flex min-w-0 items-stretch gap-3 py-1.5">
      <time
        dateTime={event.start}
        className="w-16 shrink-0 pt-px text-ui text-muted-foreground tabular-nums"
      >
        {clock(event.start, timeZone)}
      </time>
      <Marker event={event} />
      <span className="min-w-0 flex-1">
        <EventTitle event={event} />
        <Meta
          parts={[event.end && `Until ${endLabel(event, timeZone, crosses)}`, event.location]}
        />
      </span>
    </li>
  );
}

function UnconfirmedRow({ event }: { event: UnconfirmedEvent }) {
  const reported = reportedRange(event);
  return (
    <li className="flex min-w-0 items-stretch gap-3 py-1.5">
      <span className="w-16 shrink-0 pt-px text-ui text-(--tot-waiting)">
        <span aria-hidden>?</span>
        <span className="sr-only">Time unconfirmed</span>
      </span>
      <Marker event={event} />
      <span className="min-w-0 flex-1">
        <EventTitle event={event} />
        <Meta
          parts={[event.holiday && "Holiday", reported && `Reported ${reported}`, event.location]}
        />
        {event.timeNote && (
          <span className="mt-0.5 block text-xs text-muted-foreground">{event.timeNote}</span>
        )}
      </span>
    </li>
  );
}

function SectionLabel({ children, waiting }: { children: string; waiting?: boolean }) {
  return (
    <p
      className={cn(
        "mb-1 text-ui-xs font-medium text-muted-foreground",
        waiting && "text-(--tot-waiting)",
      )}
    >
      {children}
    </p>
  );
}

function SingleCalendarResult({ card }: { card: EventCard }) {
  const date =
    card.date || (card.allDay === null ? card.start?.slice(0, 10) : startDay(card, card.timeZone));
  const last = card.allDay === null ? undefined : endDay(card, card.timeZone);
  const weekday = date ? dayFormat(date, { weekday: "long" }) : undefined;
  const when =
    card.allDay === null
      ? "Time unconfirmed"
      : card.allDay
        ? last && date && last > date
          ? `All day, through ${shortDay(last)}`
          : "All day"
        : `${clock(card.start, card.timeZone)}${
            card.end ? ` – ${endLabel(card, card.timeZone, last !== date)}` : ""
          } ${zoneName(card.timeZone, card.start)}`;
  const reported = card.allDay === null ? reportedRange(card) : "";
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
      leading={date ? <DateTile date={date} /> : undefined}
      action={
        card.holiday || cancelled(card) || card.status === "tentative" ? (
          <div className="flex flex-wrap gap-2">
            {card.holiday && <Badge variant="secondary">Holiday</Badge>}
            <EventStatus event={card} />
          </div>
        ) : undefined
      }
      description={
        <span title={card.allDay === false ? card.timeZone : undefined}>
          {[weekday, when].filter(Boolean).join(" · ")}
        </span>
      }
    >
      {(card.location || reported || card.timeNote) && (
        <div className="flex min-w-0 gap-3">
          <Marker event={card} />
          <div className="min-w-0 flex-1 text-ui">
            {reported && <p className="tabular-nums">Reported {reported}</p>}
            {card.timeNote && <p className="text-xs text-muted-foreground">{card.timeNote}</p>}
            {card.location && <p className="text-muted-foreground">{card.location}</p>}
          </div>
        </div>
      )}
    </Frame>
  );
}

export function CalendarResultCard({ card }: { card: CalendarCard }) {
  if (card.type === "event") return <SingleCalendarResult card={card} />;
  const zone = card.timeZone;
  const events = card.events;
  const known = events.filter((event): event is ConfirmedEventTime => event.allDay !== null);
  const allDay = known
    .filter((event) => event.allDay || event.holiday)
    .sort(
      (a, b) =>
        Number(Boolean(b.holiday)) - Number(Boolean(a.holiday)) ||
        startDay(a, zone).localeCompare(startDay(b, zone)),
    );
  const timed = known
    .filter((event) => !event.allDay && !event.holiday)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const unconfirmed = events.filter((event): event is UnconfirmedEvent => event.allDay === null);
  const dates = known.flatMap((event) => [startDay(event, zone), endDay(event, zone)]).sort();
  const reportedDates = events
    .filter((event) => event.allDay === null && event.start)
    .map((event) => event.start!.slice(0, 10))
    .sort();
  const first = card.date || dates[0] || reportedDates[0];
  const last = dates.at(-1);
  // Day labels appear only when entries start on another day; an overnight end is not a new day.
  const multipleDays = Boolean(first && known.some((event) => startDay(event, zone) !== first));
  const groups = new Map<string, ConfirmedEventTime[]>();
  for (const event of timed) {
    const day = startDay(event, zone);
    groups.set(day, [...(groups.get(day) ?? []), event]);
  }
  const firstTimed = timed[0]?.start;
  const summary = [
    first &&
      (multipleDays && !card.date ? dayRange(first, last!) : dayFormat(first, { weekday: "long" })),
    events.length > 0 && `${events.length} ${events.length === 1 ? "event" : "events"}`,
    firstTimed && zoneName(zone, firstTimed),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Frame
      title={card.title}
      source={card.source}
      details={card.details}
      leading={first ? <DateTile date={first} /> : undefined}
      description={<span title={zone}>{summary}</span>}
    >
      {!events.length ? (
        <ResultEmpty>No events in this period</ResultEmpty>
      ) : (
        <div className="flex flex-col gap-3">
          {allDay.length > 0 && (
            <section aria-label="All day">
              <ul className="flex flex-col gap-1">
                {keyedEntries(allDay).map(({ value: event, key }) => (
                  <AllDayRow key={key} event={event} timeZone={zone} showDate={multipleDays} />
                ))}
              </ul>
            </section>
          )}
          {timed.length > 0 && (
            <section aria-label="Schedule" className="flex flex-col gap-2">
              {[...groups].map(([day, entries]) => (
                <div key={day}>
                  {multipleDays && <SectionLabel>{shortDay(day)}</SectionLabel>}
                  <ol className="flex flex-col">
                    {keyedEntries(entries).map(({ value: event, key }) => (
                      <TimedRow key={key} event={event} timeZone={zone} />
                    ))}
                  </ol>
                </div>
              ))}
            </section>
          )}
          {unconfirmed.length > 0 && (
            <section aria-label="Time unconfirmed">
              <SectionLabel waiting>Time unconfirmed</SectionLabel>
              <ol className="flex flex-col">
                {keyedEntries(unconfirmed).map(({ value: event, key }) => (
                  <UnconfirmedRow key={key} event={event} />
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </Frame>
  );
}
