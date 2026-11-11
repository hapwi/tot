import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { ResultEmpty, ResultFrame as Frame } from "./result-card-frame";
import type { EventEntry, TotResultCard } from "../../../../backend/packages/shared/src/totResultCard.ts";

type CalendarCard = Extract<TotResultCard, { type: "event" | "agenda" }>;
const dateValue = (value: string) => new Date(`${value}T00:00:00Z`);
const dayLabel = (value: string, long = false) => dateValue(value).toLocaleDateString([], {
  weekday: long ? "long" : "short", month: long ? "long" : "short", day: "numeric", year: "numeric", timeZone: "UTC",
});
const localDay = (value: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).formatToParts(new Date(value));
  const part = (name: string) => parts.find(entry => entry.type === name)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const startDay = (event: EventEntry, zone: string) => event.allDay ? event.start : localDay(event.start, zone);
const endDay = (event: EventEntry, zone: string) => !event.end ? startDay(event, zone) : event.allDay
  ? new Date(Math.max(dateValue(event.start).getTime(), dateValue(event.end).getTime() - 86400000)).toISOString().slice(0, 10) : localDay(event.end, zone);

function CalendarDatePlate({ date }: { date: string }) {
  const value = dateValue(date);
  // The red-and-white dateplate is calendar branding requested by the user, not event/source color.
  const red = "#b92e24";
  return <time dateTime={date} aria-label={dayLabel(date, true)} data-slot="calendar-date-plate"
    className="flex w-14 shrink-0 flex-col overflow-hidden rounded-lg border text-center" style={{ backgroundColor: "#fff", borderColor: red, color: red }}>
    <span className="py-1 text-xs font-medium" style={{ backgroundColor: red, color: "#fff" }}>
      {value.toLocaleDateString([], { weekday: "short", timeZone: "UTC" }).toUpperCase()}
    </span>
    <span className="py-1 text-2xl font-medium leading-8 tabular-nums">{value.getUTCDate()}</span>
  </time>;
}

function CalendarRow({ event, timeZone, showDate }: { event: EventEntry; timeZone: string; showDate: boolean }) {
  const clock = (value: string) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone });
  const cancelled = event.cancelled || event.status === "cancelled";
  const color = event.color ?? event.calendar?.color;
  const first = startDay(event, timeZone), last = endDay(event, timeZone);
  return <li className="flex min-w-0 gap-4 py-3 first:pt-0 last:pb-0">
    {!event.allDay && <div className="w-20 shrink-0 text-xs tabular-nums">
      <time dateTime={event.start} className="font-medium">{clock(event.start)}</time>
      {event.end && <div className="mt-1 text-muted-foreground"><span className="sr-only">Ends </span>
        {last !== first && <span className="block">{new Date(event.end).toLocaleDateString([], { month: "short", day: "numeric", timeZone })}</span>}
        <time dateTime={event.end}>{clock(event.end)}</time>
      </div>}
    </div>}
    <div className="min-w-0 flex-1 border-l-2 border-muted-foreground/40 pl-3" style={color ? { borderColor: color } : undefined}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className={cn("min-w-0 font-medium", cancelled && "text-muted-foreground line-through")}>{event.title}</p>
        {cancelled ? <Badge variant="destructive">Cancelled</Badge> : event.status === "tentative" ? <Badge variant="warning">Tentative</Badge> : null}
      </div>
      {event.allDay && (showDate || last > first) && <p className="mt-1 text-xs text-muted-foreground">
        {dayLabel(first)}{last > first ? ` – ${dayLabel(last)}` : ""}
      </p>}
      {(event.calendar || event.location) && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {[...new Set([event.calendar?.name, event.location].filter(Boolean))].join(" · ")}
      </p>}
      {!cancelled && event.status === "confirmed" && <p className="mt-1 text-xs text-(--tot-settled)">Confirmed</p>}
    </div>
  </li>;
}

export function CalendarResultCard({ card }: { card: CalendarCard }) {
  const events = card.type === "event" ? [card] : card.events;
  const allDay = events.filter(event => event.allDay).sort((a, b) => a.start.localeCompare(b.start));
  const timed = events.filter(event => !event.allDay).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const dates = events.flatMap(event => [startDay(event, card.timeZone), endDay(event, card.timeZone)]).sort();
  const first = card.type === "agenda" && card.date ? card.date : dates[0];
  const last = dates.at(-1);
  const multipleDays = Boolean(first && (dates[0] !== first || last !== first));
  const requestedDay = card.type === "agenda" && card.date;
  const groups = new Map<string, EventEntry[]>();
  for (const event of timed) {
    const day = startDay(event, card.timeZone);
    groups.set(day, [...(groups.get(day) ?? []), event]);
  }
  return <Frame title={card.type === "agenda" ? card.title : "Calendar event"} source={card.source} details={card.details}
    leading={first ? <CalendarDatePlate date={first} /> : undefined}
    description={<><span className="block">{first && `${dayLabel(first, true)}${multipleDays && !requestedDay ? ` – ${dayLabel(last!, true)}` : ""}`}</span>
      <span className="text-xs">{card.timeZone}</span></>}>
    {!events.length ? <ResultEmpty>No events in this period</ResultEmpty> : <div className="flex flex-col gap-4">
      {allDay.length > 0 && <section aria-label="All day events">
        <p className="mb-3 text-xs text-muted-foreground">All day</p>
        <ol className="flex flex-col">{allDay.map((event, index) => <CalendarRow key={index} event={event} timeZone={card.timeZone} showDate={multipleDays} />)}</ol>
      </section>}
      {allDay.length > 0 && timed.length > 0 && <Separator />}
      {timed.length > 0 && <section aria-label="Timed events" className="flex flex-col gap-4">
        <p className="text-xs text-muted-foreground">Schedule</p>
        {[...groups].map(([day, entries]) => <div key={day}>
          {multipleDays && <p className="mb-3 text-xs font-medium">{dayLabel(day)}</p>}
          <ol className="flex flex-col">{entries.map((event, index) => <CalendarRow key={index} event={event} timeZone={card.timeZone} showDate={false} />)}</ol>
        </div>)}
      </section>}
    </div>}
  </Frame>;
}
