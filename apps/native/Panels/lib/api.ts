// Fields consumed by the native routine cards.
const ROUTINE_EVENTS = [
  "ci-failed",
  "review-changed",
  "conflict",
  "pr-state",
  "webhook",
  "github-push",
  "github-issues",
] as const;
export type RoutineSchedule =
  | { type: "provider_reset"; instanceId: string; windowId: string; delayMinutes: number }
  | { type: "once"; runAt: string }
  | { type: "interval"; everyMs: number }
  | { type: "file_watch"; paths: string[]; everyMs: number; maxRunsPerDay: number }
  | { type: "fixed_time"; timeOfDay: string; weekdays?: number[]; missed?: "run_once" }
  | {
      type: "event";
      event: (typeof ROUTINE_EVENTS)[number];
      dataFilter?: { field: string; equals: string | boolean | number };
      repository?: string;
      branch?: string;
      taskId?: string;
      maxRunsPerDay: number;
    };
export type Routine = {
  id: string;
  title: string;
  timeZone: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  nextRunAt: string | null;
};
export type RoutinesResponse = { owner: "tot"; routines: Routine[] };
