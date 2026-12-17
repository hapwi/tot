import type { Routine, RoutineSchedule } from "./api";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function every(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return `Every ${Math.round(ms / 1000)} seconds`;
  if (minutes < 60) return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
  const hours = minutes / 60;
  if (hours < 24)
    return Number.isInteger(hours)
      ? hours === 1
        ? "Every hour"
        : `Every ${hours} hours`
      : `Every ${minutes} minutes`;
  const days = hours / 24;
  return Number.isInteger(days)
    ? days === 1
      ? "Every day"
      : `Every ${days} days`
    : `Every ${hours} hours`;
}

function days(weekdays?: number[]) {
  if (!weekdays?.length || weekdays.length === 7) return "Daily";
  const set = new Set(weekdays.map((day) => day % 7));
  if (set.size === 5 && [1, 2, 3, 4, 5].every((day) => set.has(day))) return "Weekdays";
  if (set.size === 2 && set.has(0) && set.has(6)) return "Weekends";
  return [1, 2, 3, 4, 5, 6, 0]
    .filter((day) => set.has(day))
    .map((day) => DAY_NAMES[day])
    .join(", ");
}

/** "09:00" reads as "9:00 AM". */
function clock(timeOfDay: string) {
  const [hour = 0, minute = 0] = timeOfDay.split(":").map(Number);
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function cadence(schedule: RoutineSchedule, timeZone: string) {
  if (schedule.type === "provider_reset")
    return `${schedule.instanceId} · ${schedule.delayMinutes ? `${schedule.delayMinutes} min after` : "At"} ${schedule.windowId} reset`;
  if (schedule.type === "file_watch")
    return `File watch · ${schedule.paths.length} ${schedule.paths.length === 1 ? "path" : "paths"} · ${every(schedule.everyMs)} · ${schedule.maxRunsPerDay}/day`;
  if (schedule.type === "event")
    return `${schedule.event.replaceAll("-", " ")}${schedule.dataFilter ? ` · ${schedule.dataFilter.field} = ${JSON.stringify(schedule.dataFilter.equals)}` : ""} · ${schedule.maxRunsPerDay}/day${schedule.repository ? ` · ${schedule.repository}` : ""}${schedule.branch ? ` · ${schedule.branch}` : ""}`;
  if (schedule.type === "once")
    return `Once · ${new Date(schedule.runAt).toLocaleString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    })}`;
  if (schedule.type === "interval") return every(schedule.everyMs);
  return `${days(schedule.weekdays)} · ${clock(schedule.timeOfDay)}`;
}

/** Compact schedule and next occurrence, in the routine's own time zone. */
export function scheduledTiming({ schedule, enabled, nextRunAt, timeZone }: Routine) {
  const rule = cadence(schedule, timeZone);
  if (!enabled) return `Paused · ${rule}`;
  if (schedule.type === "once" && nextRunAt && Date.parse(nextRunAt) === Date.parse(schedule.runAt))
    return rule;
  if (!nextRunAt) {
    if (schedule.type === "event") return rule;
    return `${rule} · ${schedule.type === "provider_reset" ? "Awaiting reset" : "No further runs"}`;
  }
  const next = new Date(nextRunAt);
  const date = next.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  if (schedule.type === "once") return `Once · ${date}`;
  if (schedule.type === "file_watch") return `${rule} · Next check ${date}`;
  const frequency = schedule.type === "fixed_time" ? days(schedule.weekdays) : rule;
  return `${frequency} · Next ${date}`;
}
