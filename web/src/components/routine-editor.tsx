import { FieldSet, FieldLegend } from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useState } from "react";
import type { Routine, RoutineSchedule } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function RoutineEditor({
  routine,
  busy,
  save,
  cancel,
}: {
  routine: Routine;
  busy: boolean;
  save: (changes: Record<string, unknown>) => void;
  cancel: () => void;
}) {
  const [original] = useState(routine);
  const [title, setTitle] = useState(routine.title);
  const [prompt, setPrompt] = useState(routine.prompt);
  const [schedule, setSchedule] = useState<RoutineSchedule>(routine.schedule);
  const [timeZone, setTimeZone] = useState(routine.timeZone);
  const [localRunAt, setLocalRunAt] = useState(() => {
    if (routine.schedule.type !== "once") return "";
    const at = new Date(routine.schedule.runAt);
    return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  return (
    <form
      className="grid basis-full gap-3 rounded-lg border bg-background p-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        const changes: Record<string, unknown> = {};
        if (title !== original.title) changes.title = title;
        if (prompt !== original.prompt) changes.prompt = prompt;
        if (timeZone !== original.timeZone) changes.timeZone = timeZone;
        if (JSON.stringify(schedule) !== JSON.stringify(original.schedule))
          changes.schedule = schedule;
        save(changes);
      }}
    >
      <label className="grid gap-1">
        Name
        <Input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="grid gap-1">
        Instructions
        <Textarea
          required
          maxLength={6000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      {schedule.type === "once" && (
        <label className="grid gap-1">
          Run at ({Intl.DateTimeFormat().resolvedOptions().timeZone})
          <Input
            required
            type="datetime-local"
            value={localRunAt}
            onChange={(e) => {
              setLocalRunAt(e.target.value);
              if (e.target.value)
                setSchedule({ ...schedule, runAt: new Date(e.target.value).toISOString() });
            }}
          />
        </label>
      )}
      {schedule.type === "interval" && (
        <label className="grid gap-1">
          Repeat every (minutes)
          <Input
            type="number"
            min={1}
            step="any"
            required
            value={schedule.everyMs / 60000}
            onChange={(e) => setSchedule({ ...schedule, everyMs: Number(e.target.value) * 60000 })}
          />
        </label>
      )}
      {schedule.type === "fixed_time" && (
        <>
          <label className="grid gap-1">
            Time
            <Input
              required
              type="time"
              value={schedule.timeOfDay}
              onChange={(e) => setSchedule({ ...schedule, timeOfDay: e.target.value })}
            />
          </label>
          <FieldSet>
            <FieldLegend variant="label">Repeat on</FieldLegend>
            <ToggleGroup
              type="multiple"
              aria-label="Repeat on"
              variant="selection"
              size="sm"
              spacing={1}
              className="max-w-full flex-wrap"
              value={(schedule.weekdays ?? WEEKDAYS.map((_, index) => index)).map(String)}
              onValueChange={(selected) => {
                if (selected.length)
                  setSchedule({
                    ...schedule,
                    weekdays: selected.map(Number).sort((a, b) => a - b),
                  });
              }}
            >
              {WEEKDAYS.map((day, index) => (
                <ToggleGroupItem key={day} value={String(index)}>
                  {day}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </FieldSet>
        </>
      )}
      {schedule.type === "provider_reset" && (
        <label className="grid gap-1">
          Minutes after reset
          <Input
            type="number"
            required
            min={0}
            max={1440}
            value={schedule.delayMinutes}
            onChange={(e) => setSchedule({ ...schedule, delayMinutes: Number(e.target.value) })}
          />
        </label>
      )}
      {schedule.type === "event" && (
        <label className="grid gap-1">
          Maximum runs per day
          <Input
            type="number"
            required
            min={1}
            max={50}
            value={schedule.maxRunsPerDay}
            onChange={(e) => setSchedule({ ...schedule, maxRunsPerDay: Number(e.target.value) })}
          />
        </label>
      )}
      <label className="grid gap-1">
        Time zone
        <Input required value={timeZone} onChange={(e) => setTimeZone(e.target.value)} />
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}
