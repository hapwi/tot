import { ChoicePicker } from "@/components/choice-picker";
import { useMemo, useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Routine, RoutineSchedule } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ALL_DAYS = WEEKDAYS.map((_, index) => index);
const EVENTS = [
  ["ci-failed", "CI failed"],
  ["review-changed", "Review changed"],
  ["conflict", "Merge conflict"],
  ["pr-state", "Pull request state"],
  ["webhook", "Webhook"],
] as const;
const UNITS = [
  ["min", 60_000, "minutes"],
  ["hour", 3_600_000, "hours"],
  ["day", 86_400_000, "days"],
] as const;
type Unit = (typeof UNITS)[number][0];
type TimeKind = "once" | "fixed_time" | "interval";
const TIME_KINDS: [TimeKind, string][] = [
  ["once", "Once"],
  ["fixed_time", "Daily or weekly"],
  ["interval", "Repeating"],
];

const FIELD = "flex min-w-0 flex-col gap-1.5";
const LABEL = "text-xs font-medium text-foreground/80";

function validZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock "YYYY-MM-DDTHH:mm" of an instant in a time zone. */
function zonedInput(iso: string, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant a wall-clock "YYYY-MM-DDTHH:mm" names in a time zone. */
function zonedInstant(value: string, timeZone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let at = wall;
  // Two passes settle the offset across a daylight-saving change.
  for (let pass = 0; pass < 2; pass += 1) {
    const shown = zonedInput(new Date(at).toISOString(), timeZone);
    const [y, mo, d, h, mi] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
      .exec(shown)!
      .slice(1)
      .map(Number);
    at += wall - Date.UTC(y, mo - 1, d, h, mi);
  }
  return new Date(at).toISOString();
}

function intervalParts(everyMs: number): { amount: string; unit: Unit } {
  for (const [unit, ms] of [...UNITS].reverse())
    if (everyMs >= ms && everyMs % ms === 0) return { amount: String(everyMs / ms), unit };
  return { amount: String(Math.max(1, Math.round(everyMs / 60_000))), unit: "min" };
}

function startingSchedule(kind: TimeKind, routine: Routine): RoutineSchedule {
  if (routine.schedule.type === kind) return routine.schedule;
  if (kind === "once")
    return {
      type: "once",
      runAt:
        routine.nextRunAt && Date.parse(routine.nextRunAt) > Date.now()
          ? routine.nextRunAt
          : new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3_600_000).toISOString(),
    };
  if (kind === "interval") return { type: "interval", everyMs: 3_600_000 };
  return { type: "fixed_time", timeOfDay: "09:00" };
}

/** Why the draft cannot be saved yet, or null. */
function problemOf(
  title: string,
  prompt: string,
  timeZone: string,
  schedule: RoutineSchedule,
  once: string,
  interval: { amount: string; unit: Unit },
) {
  if (!title.trim()) return "Give the routine a name.";
  if (!prompt.trim()) return "Add instructions for the routine.";
  if (!validZone(timeZone)) return "Choose a valid time zone, such as America/Phoenix.";
  if (schedule.type === "once") {
    const at = zonedInstant(once, timeZone);
    if (!at) return "Choose a date and time.";
    if (Date.parse(at) <= Date.now())
      return "The run time has passed. Choose a time in the future.";
  }
  if (schedule.type === "interval") {
    const amount = Number(interval.amount);
    const ms = amount * UNITS.find(([unit]) => unit === interval.unit)![1];
    if (!Number.isInteger(amount) || amount < 1 || ms > 366 * 86_400_000)
      return "Repeat every 1 minute to 366 days, in whole units.";
  }
  if (schedule.type === "fixed_time" && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.timeOfDay))
    return "Choose a time of day.";
  if (
    schedule.type === "event" &&
    (!Number.isInteger(schedule.maxRunsPerDay) ||
      schedule.maxRunsPerDay < 1 ||
      schedule.maxRunsPerDay > 50)
  )
    return "Allow 1 to 50 runs per day.";
  if (
    schedule.type === "provider_reset" &&
    (!Number.isInteger(schedule.delayMinutes) ||
      schedule.delayMinutes < 0 ||
      schedule.delayMinutes > 1440)
  )
    return "Choose 0 to 1440 minutes after the reset.";
  return null;
}

/**
 * Edits a saved routine's name, instructions, schedule and time zone. Only changed fields are sent,
 * so its owner, apps and anything this form does not show stay as they were.
 */
export function RoutineEditor({
  routine,
  busy,
  error,
  owner,
  save,
  cancel,
}: {
  routine: Routine;
  busy: boolean;
  /** The last save's failure, shown beside the actions. */
  error?: string | null;
  /** Who runs the routine. Changing it goes through chat, so it is shown, not edited. */
  owner?: ReactNode;
  save: (changes: Record<string, unknown>) => void;
  cancel: () => void;
}) {
  const [original] = useState(routine);
  const [title, setTitle] = useState(routine.title);
  const [prompt, setPrompt] = useState(routine.prompt);
  const [timeZone, setTimeZone] = useState(routine.timeZone);
  const [schedule, setSchedule] = useState<RoutineSchedule>(routine.schedule);
  const [once, setOnce] = useState(() => {
    const start = startingSchedule("once", routine);
    const runAt = start.type === "once" ? start.runAt : new Date().toISOString();
    return zonedInput(runAt, validZone(routine.timeZone) ? routine.timeZone : "UTC");
  });
  const [interval, setEvery] = useState(() =>
    intervalParts(routine.schedule.type === "interval" ? routine.schedule.everyMs : 3_600_000),
  );
  const [attempted, setAttempted] = useState(false);
  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return [];
    }
  }, []);
  const timeBased = (["once", "fixed_time", "interval"] as string[]).includes(
    original.schedule.type,
  );
  const zone = validZone(timeZone) ? timeZone : null;

  /** The schedule as it would be saved, with the once and interval inputs folded in. */
  const resolved: RoutineSchedule =
    schedule.type === "once"
      ? { type: "once", runAt: (zone && zonedInstant(once, zone)) || schedule.runAt }
      : schedule.type === "interval"
        ? {
            type: "interval",
            everyMs: Number(interval.amount) * UNITS.find(([unit]) => unit === interval.unit)![1],
          }
        : schedule;
  const changes: Record<string, unknown> = {};
  if (title.trim() !== original.title) changes.title = title.trim();
  if (prompt !== original.prompt) changes.prompt = prompt;
  if (timeZone.trim() !== original.timeZone) changes.timeZone = timeZone.trim();
  const sameSchedule =
    resolved.type === "once" && original.schedule.type === "once"
      ? Date.parse(resolved.runAt) === Date.parse(original.schedule.runAt)
      : JSON.stringify(resolved) === JSON.stringify(original.schedule);
  if (!sameSchedule) changes.schedule = resolved;
  const changed = Object.keys(changes).length > 0;
  const problem = problemOf(title, prompt, timeZone.trim(), schedule, once, interval);
  // Once routines keep their time in the past while untouched; only a new choice must be future.
  const blocking =
    problem && !(schedule.type === "once" && sameSchedule && /passed/.test(problem))
      ? problem
      : null;
  const message = (attempted && blocking) || error;

  return (
    <form
      noValidate
      aria-label={`Edit ${original.title}`}
      className="flex basis-full flex-col gap-4 rounded-xl border bg-background p-4"
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (blocking || !changed) return;
        save(changes);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <label className={FIELD}>
          <span className={LABEL}>Name</span>
          <Input
            autoFocus
            maxLength={120}
            value={title}
            aria-invalid={(attempted && !title.trim()) || undefined}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {owner && (
          <div className={FIELD}>
            <span className={LABEL}>Owner</span>
            <span
              className="flex h-8 items-center text-sm text-foreground/80"
              title="Ask Tot in chat to change who runs this routine."
            >
              {owner}
            </span>
          </div>
        )}
      </div>
      <label className={FIELD}>
        <span className={LABEL}>Instructions</span>
        <Textarea
          maxLength={6000}
          value={prompt}
          aria-invalid={(attempted && !prompt.trim()) || undefined}
          onChange={(event) => setPrompt(event.target.value)}
          className="max-h-72 min-h-24 text-sm leading-relaxed"
        />
      </label>

      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className={cn(LABEL, "mb-1.5")}>Schedule</legend>
        {timeBased && (
          <ToggleGroup
            type="single"
            aria-label="Schedule type"
            variant="selection"
            size="sm"
            spacing={1}
            className="max-w-full flex-wrap"
            value={schedule.type}
            onValueChange={(kind) => {
              if (kind) setSchedule(startingSchedule(kind as TimeKind, original));
            }}
          >
            {TIME_KINDS.map(([kind, label]) => (
              <ToggleGroupItem key={kind} value={kind}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {schedule.type === "once" && (
          <label className={FIELD}>
            <span className={LABEL}>Run at{zone ? ` · ${zone}` : ""}</span>
            <Input
              type="datetime-local"
              value={once}
              className="w-full sm:w-64"
              onChange={(event) => setOnce(event.target.value)}
            />
          </label>
        )}
        {schedule.type === "interval" && (
          <div className={FIELD}>
            <span id="routine-every" className={LABEL}>
              Repeat every
            </span>
            <div className="flex gap-2" role="group" aria-labelledby="routine-every">
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                aria-label="Amount"
                value={interval.amount}
                className="w-24"
                onChange={(event) => setEvery({ ...interval, amount: event.target.value })}
              />
              <ChoicePicker
                label="Unit"
                value={interval.unit}
                options={UNITS.map(([value, , label]) => ({ value, label }))}
                onChange={(unit) => setEvery({ ...interval, unit: unit as Unit })}
              />
            </div>
          </div>
        )}
        {schedule.type === "fixed_time" && (
          <div className="flex flex-wrap items-end gap-4">
            <label className={FIELD}>
              <span className={LABEL}>Time</span>
              <Input
                type="time"
                value={schedule.timeOfDay}
                className="w-32"
                onChange={(event) => setSchedule({ ...schedule, timeOfDay: event.target.value })}
              />
            </label>
            <div className={FIELD}>
              <span id="routine-days" className={LABEL}>
                Repeat on
              </span>
              <ToggleGroup
                type="multiple"
                aria-labelledby="routine-days"
                variant="selection"
                size="sm"
                spacing={1}
                className="max-w-full flex-wrap"
                value={(schedule.weekdays ?? ALL_DAYS).map(String)}
                onValueChange={(selected) => {
                  if (!selected.length) return;
                  const weekdays = selected.map(Number).sort((a, b) => a - b);
                  const { weekdays: _, ...rest } = schedule;
                  // Every day is saved without a weekday list, as chat creates it.
                  setSchedule(weekdays.length === 7 ? rest : { ...rest, weekdays });
                }}
              >
                {WEEKDAYS.map((day, index) => (
                  <ToggleGroupItem key={day} value={String(index)}>
                    {day}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>
        )}
        {schedule.type === "event" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={FIELD}>
              <span className={LABEL}>When</span>
              {schedule.event === "github-push" || schedule.event === "github-issues" ? (
                <span>{schedule.event === "github-push" ? "GitHub push" : "GitHub issues"}</span>
              ) : <ChoicePicker
                label="When"
                value={schedule.event}
                options={EVENTS.map(([value, label]) => ({ value, label }))}
                onChange={(event) =>
                  setSchedule({ ...schedule, event: event as (typeof EVENTS)[number][0] })
                }
              />}
            </label>
            <label className={FIELD}>
              <span className={LABEL}>Maximum runs per day</span>
              <Input
                type="number"
                min={1}
                max={50}
                step={1}
                value={schedule.maxRunsPerDay}
                onChange={(event) =>
                  setSchedule({ ...schedule, maxRunsPerDay: Number(event.target.value) })
                }
              />
            </label>
            <label className={FIELD}>
              <span className={LABEL}>Repository{schedule.event.startsWith("github-") ? "" : " (optional)"}</span>
              <Input
                maxLength={200}
                placeholder="owner/name"
                value={schedule.repository ?? ""}
                onChange={(event) => {
                  const { repository: _, ...rest } = schedule;
                  setSchedule(
                    event.target.value ? { ...rest, repository: event.target.value } : rest,
                  );
                }}
              />
            </label>
            {schedule.event !== "github-issues" && <label className={FIELD}>
              <span className={LABEL}>Branch{schedule.event === "github-push" ? "" : " (optional)"}</span>
              <Input
                maxLength={200}
                placeholder="main"
                value={schedule.branch ?? ""}
                onChange={(event) => {
                  const { branch: _, ...rest } = schedule;
                  setSchedule(event.target.value ? { ...rest, branch: event.target.value } : rest);
                }}
              />
            </label>}
          </div>
        )}
        {schedule.type === "file_watch" && (
          <div className={FIELD}>
            <span className={LABEL}>Watched project files</span>
            <ul className="break-all text-sm">
              {schedule.paths.map((path) => <li key={path}>{path}</li>)}
            </ul>
            <p className="text-xs text-muted-foreground">Ask Tot to change the paths or check interval.</p>
          </div>
        )}
        {schedule.type === "provider_reset" && (
          <label className={FIELD}>
            <span className={LABEL}>
              Minutes after the {schedule.instanceId} {schedule.windowId} reset
            </span>
            <Input
              type="number"
              min={0}
              max={1440}
              step={1}
              value={schedule.delayMinutes}
              className="w-32"
              onChange={(event) =>
                setSchedule({ ...schedule, delayMinutes: Number(event.target.value) })
              }
            />
          </label>
        )}
      </fieldset>

      <label className={FIELD}>
        <span className={LABEL}>Time zone</span>
        <Input
          list="routine-time-zones"
          value={timeZone}
          aria-invalid={(attempted && !zone) || undefined}
          className="w-full sm:w-64"
          onChange={(event) => setTimeZone(event.target.value)}
        />
        <datalist id="routine-time-zones">
          {zones.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      </label>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-3">
        {message ? (
          <p role="alert" className="mr-auto min-w-0 text-xs text-destructive">
            {message}
          </p>
        ) : (
          <p className="mr-auto min-w-0 text-xs text-muted-foreground" aria-live="polite">
            {changed ? "Unsaved changes" : ""}
          </p>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={busy || !changed}>
          {busy && <Spinner data-icon="inline-start" />}
          Save
        </Button>
      </div>
    </form>
  );
}
