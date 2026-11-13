import { specialistRoutinePrompt } from "./specialists.ts";
import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";
import {
  appReferenceGuidance,
  appReferenceSchema,
  parseAppReferences,
  type AppReference,
} from "./shared/app-references.ts";

export type RoutineSchedule =
  | { type: "once"; runAt: string }
  | { type: "interval"; everyMs: number }
  | { type: "fixed_time"; timeOfDay: string; weekdays?: number[] };
export type RunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "skipped"
  | "unconfirmed";
export type RoutineProjectTarget = {
  projectId: string;
  title: string;
  environmentId: string;
  workspaceRoot: string;
  runtimeMode: string;
  interactionMode: string;
};
export type RoutineRun = {
  id: string;
  routineId: string;
  sourceWorkId?: string;
  title: string;
  prompt: string;
  timeZone: string;
  scheduledFor: string;
  status: RunStatus;
  error: string | null;
  outcome?: { text: string; runId: string; messageId: string; delivered: boolean };
  /** The Act As persona whose thread runs this occurrence. */
  actAs?: string;
  projectId?: string;
  projectTarget?: RoutineProjectTarget;
  apps?: AppReference[];
};
export type Routine = {
  id: string;
  title: string;
  prompt: string;
  timeZone: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: RunStatus | "never";
  lastError: string | null;
  sourceWorkId: string;
  deletedAt?: string;
  /** Runs in this Act As persona's own thread instead of Tot's. */
  actAs?: string;
  /** Explicit local Tot-owned project; each occurrence gets its own contract-bound worker. */
  projectId?: string;
  projectTarget?: RoutineProjectTarget;
  apps?: AppReference[];
};
export type RoutineRunner = {
  ready: () => boolean;
  start: (run: RoutineRun) => Promise<void>;
  inspect: (run: RoutineRun) => Pick<RoutineRun, "status" | "error" | "outcome">;
};
export const isT3RoutineTool = (name: string) => /scheduled_tasks?|^schedule_task$/.test(name);
const terminal = (status: string) =>
  ["succeeded", "failed", "cancelled", "skipped"].includes(status);
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 40);
const text = (value: unknown, field: string, limit: number) => {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new Error(`${field} must contain 1–${limit} characters.`);
  return value.trim();
};
function scheduleOf(value: unknown): RoutineSchedule {
  if (!isRecord(value)) throw new Error("Provide a once, interval or fixed_time schedule.");
  if (
    value.type === "once" &&
    typeof value.runAt === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value.runAt,
    ) &&
    Number.isFinite(Date.parse(value.runAt)) &&
    new Date(`${value.runAt.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) ===
      value.runAt.slice(0, 10)
  )
    return { type: "once", runAt: new Date(value.runAt).toISOString() };
  if (
    value.type === "interval" &&
    Number.isSafeInteger(value.everyMs) &&
    Number(value.everyMs) >= 60000 &&
    Number(value.everyMs) <= 366 * 86400000
  )
    return { type: "interval", everyMs: Number(value.everyMs) };
  if (
    value.type === "fixed_time" &&
    typeof value.timeOfDay === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.timeOfDay)
  ) {
    const days = value.weekdays;
    if (
      days !== undefined &&
      (!Array.isArray(days) ||
        !days.length ||
        days.length > 7 ||
        days.some((day) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6))
    )
      throw new Error("weekdays use Sunday=0 through Saturday=6; omit for every day.");
    return {
      type: "fixed_time",
      timeOfDay: value.timeOfDay,
      ...(Array.isArray(days) ? { weekdays: [...new Set(days as number[])].sort() } : {}),
    };
  }
  throw new Error(
    "Use once with an ISO runAt including its UTC offset, an interval of at least one minute, or fixed_time in HH:MM format.",
  );
}
/** Follow the chosen IANA zone, including DST; never repeat a wall-clock occurrence on the same day. */
export function nextRoutineAt(
  schedule: RoutineSchedule,
  timeZone: string,
  after: number,
  previous?: string,
) {
  if (schedule.type === "once")
    return !previous && Date.parse(schedule.runAt) > after ? schedule.runAt : null;
  if (schedule.type === "interval") return new Date(after + schedule.everyMs).toISOString();
  const allowedWeekdays = schedule.weekdays ? new Set(schedule.weekdays) : null;
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = (at: number) =>
    Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  const date = (p: Record<string, string>) => `${p.year}-${p.month}-${p.day}`;
  const priorDate = previous ? date(parts(Date.parse(previous))) : null;
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  for (
    let at = (Math.floor(after / 60000) + 1) * 60000, limit = at + 8 * 86400000;
    at <= limit;
    at += 60000
  ) {
    const p = parts(at);
    if (
      `${p.hour}:${p.minute}` === schedule.timeOfDay &&
      date(p) !== priorDate &&
      (!allowedWeekdays || allowedWeekdays.has(weekdays.indexOf(p.weekday)))
    )
      return new Date(at).toISOString();
  }
  throw new Error("No next occurrence was found for this wall-clock schedule.");
}
export const routineTools = [
  {
    name: "tot_routine",
    description:
      "Manage Tot-owned one-time and recurring routines, never T3 scheduled tasks. For a request to run something once or at a specific future date, use {type:'once',runAt:'ISO timestamp with UTC offset'} and never turn it into a recurring schedule. Resolve the requested date and time in the user's IANA timeZone. When the user describes something that recurs (every morning, daily, weekly, \"I always check…\") without asking for a schedule, offer once to set it up as a routine; create it only after they agree. List/history reads need no evidence. To create/update/pause/resume/delete, quote the user's scheduling instruction in evidence. Create needs stable clientRequestId, title, prompt describing authorized work, structured schedule and an IANA timeZone. Daily 9 AM: {type:'fixed_time',timeOfDay:'09:00'}. Weekdays use Sunday=0..Saturday=6. Runs return to Tot chat with existing action permissions. For an Act As persona's scheduled job, set actAs to its /command: the routine then runs in that persona's thread and its reply appears under its name. For a project-owned scheduled job, set the explicit registered local Tot-owned projectId, never infer it from prose. Each occurrence is coordinated by Tot and runs in its own project worker through the normal prepared brief and task contract; account, Plan mode and runtime approval gates still apply. A routine belongs to Tot, a persona or a project, never persona and project together. Report the returned owner, timezone and nextRunAt. One-time routines keep their outcome and never automatically repeat; rescheduling needs a new future runAt.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list", "history", "create", "update", "pause", "resume", "delete"],
        },
        id: { type: "string" },
        clientRequestId: { type: "string" },
        evidence: { type: "string" },
        title: { type: "string", maxLength: 120 },
        prompt: { type: "string", maxLength: 6000 },
        actAs: {
          type: "string",
          description:
            "Act As persona /command that runs this routine in its own thread; an empty string returns it to Tot.",
        },
        projectId: {
          type: "string",
          description:
            "Explicit registered local Tot-owned project id. Tot prepares and dispatches each occurrence to its own native project worker, retaining its result in chat. Cannot combine with actAs; empty string returns to Tot. Never guess a project from prompt text.",
        },
        apps: {
          type: "array",
          items: appReferenceSchema,
          maxItems: 12,
          description:
            "Exact native app references from user selections or tot_context kind=apps. Omit on update to retain; [] clears. References preserve tool preferences, never account permissions.",
        },
        timeZone: { type: "string" },
        schedule: {
          oneOf: [
            {
              type: "object",
              properties: {
                type: { const: "once" },
                runAt: {
                  type: "string",
                  description: "Future ISO timestamp including Z or a UTC offset; runs once.",
                },
              },
              required: ["type", "runAt"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                type: { const: "interval" },
                everyMs: { type: "integer", minimum: 60000 },
              },
              required: ["type", "everyMs"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                type: { const: "fixed_time" },
                timeOfDay: { type: "string" },
                weekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } },
              },
              required: ["type", "timeOfDay"],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ["action"],
    },
  },
];
export class RoutineScheduler {
  private ticking = false;
  readonly store: Store;
  readonly runner: RoutineRunner;
  /** Runs persona-bound occurrences in the persona's own thread. */
  personaRunner?: RoutineRunner;
  personaExists?: (id: string) => boolean;
  projectTarget?: (id: string) => RoutineProjectTarget | null;
  liveProjectTarget?: (id: string) => Promise<RoutineProjectTarget>;
  private validatedProjects = new Map<string, RoutineProjectTarget>();
  readonly clock: () => number;
  constructor(store: Store, runner: RoutineRunner, clock = Date.now) {
    this.store = store;
    this.runner = runner;
    this.clock = clock;
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS tot_routines (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tot_routine_runs (id TEXT PRIMARY KEY, routine_id TEXT NOT NULL, scheduled_for TEXT NOT NULL, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tot_routine_runs_owner ON tot_routine_runs(routine_id, scheduled_for);`);
  }
  list(): Routine[] {
    return this.store
      .statement("SELECT value FROM tot_routines ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.value)))
      .filter((row) => !row.deletedAt);
  }
  private get(id: unknown): Routine {
    if (typeof id !== "string") throw new Error("Choose a Tot routine id.");
    const row = this.store.statement("SELECT value FROM tot_routines WHERE id=?").get(id);
    if (!row) throw new Error("Tot routine not found.");
    const value = JSON.parse(String(row.value)) as Routine;
    if (value.deletedAt) throw new Error("This Tot routine was deleted.");
    return value;
  }
  private save(routine: Routine) {
    const result = this.store
      .statement(
        "INSERT INTO tot_routines VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value",
      )
      .run(routine.id, JSON.stringify(routine));
    if (result.changes) this.store.changed("routines", routine.id);
  }
  history(id?: string): RoutineRun[] {
    return this.store
      .statement(
        id
          ? "SELECT value FROM tot_routine_runs WHERE routine_id=? ORDER BY scheduled_for DESC LIMIT 20"
          : "SELECT value FROM tot_routine_runs ORDER BY scheduled_for DESC LIMIT 20",
      )
      .all(...(id ? [id] : []))
      .map((row) => {
        const run: RoutineRun = JSON.parse(String(row.value));
        if (terminal(run.status)) return run;
        return { ...run, ...this.runnerOf(run).inspect(run) };
      });
  }
  private storedRun(id: string): RoutineRun | null {
    const row = this.store.statement("SELECT value FROM tot_routine_runs WHERE id=?").get(id);
    return row ? (JSON.parse(String(row.value)) as RoutineRun) : null;
  }
  private saveRun(run: RoutineRun) {
    this.store
      .statement(
        "INSERT INTO tot_routine_runs VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value",
      )
      .run(run.id, run.routineId, run.scheduledFor, JSON.stringify(run));
    const row = this.store
      .statement("SELECT value FROM tot_routines WHERE id=?")
      .get(run.routineId);
    const routine: Routine | undefined = row && JSON.parse(String(row.value));
    if (routine && !routine.deletedAt)
      this.save({
        ...routine,
        lastRunAt: run.scheduledFor,
        lastRunStatus: run.status,
        lastError: run.error,
      });
  }
  private runnerOf(run: RoutineRun) {
    return run.actAs && this.personaRunner ? this.personaRunner : this.runner;
  }
  private persona(value: unknown) {
    if (value === undefined || value === "" || value === null) return undefined;
    const id = text(value, "actAs", 40);
    if (!this.personaExists?.(id))
      throw new Error("Choose an existing Act As persona /command for actAs.");
    return id;
  }
  private project(value: unknown) {
    if (value === undefined || value === "" || value === null) return undefined;
    const id = text(value, "projectId", 200);
    const target = this.validatedProjects.get(id) ?? this.projectTarget?.(id);
    if (!target || target.projectId !== id)
      throw new Error("Choose an existing registered local Tot-owned project id.");
    return target;
  }
  /** Called after genuine scheduling evidence checks, using the supported live project inventory. */
  async validateTarget(
    args: Record<string, unknown>,
    ceiling?: Pick<RoutineProjectTarget, "runtimeMode" | "interactionMode">,
  ) {
    if (!["create", "update", "resume"].includes(String(args.action))) return;
    const prior = args.action === "create" ? undefined : this.get(args.id);
    const id = args.projectId === undefined ? prior?.projectId : args.projectId;
    const persona = args.actAs === undefined ? prior?.actAs : args.actAs;
    if (id && persona)
      throw new Error(
        "Choose Tot, a persona or a project as the routine owner, never persona and project together.",
      );
    if (!id) return;
    const projectId = text(id, "projectId", 200);
    if (!this.liveProjectTarget) throw new Error("Live Tot project validation is unavailable.");
    const target = await this.liveProjectTarget(projectId);
    if (
      prior?.projectTarget &&
      args.projectId === undefined &&
      (target.environmentId !== prior.projectTarget.environmentId ||
        target.workspaceRoot !== prior.projectTarget.workspaceRoot)
    )
      throw new Error(
        "The routine's saved project environment or folder changed. Explicitly choose its project again before resuming.",
      );
    this.validatedProjects.set(projectId, { ...target, ...ceiling });
  }
  private cancelPending(routine: Routine) {
    const run = this.history(routine.id)[0];
    if (!run || terminal(run.status) || this.runnerOf(run).inspect(run).status !== "pending")
      return;
    this.saveRun({ ...run, status: "cancelled", error: null });
    routine.lastRunAt = run.scheduledFor;
    routine.lastRunStatus = "cancelled";
    routine.lastError = null;
  }
  view(includeHistory = false) {
    const routines = this.list();
    const histories = includeHistory
      ? Object.fromEntries(routines.map((routine) => [routine.id, this.history(routine.id)]))
      : undefined;
    return {
      owner: "tot" as const,
      checkedAt: new Date(this.clock()).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      histories,
      routines: routines.map(({ sourceWorkId: _sourceWorkId, deletedAt: _deleted, ...routine }) => {
        const latest = histories?.[routine.id]?.[0];
        return latest
          ? { ...routine, lastRunStatus: latest.status, lastError: latest.error }
          : routine;
      }),
    };
  }
  command(args: Record<string, unknown>, sourceWorkId: string) {
    if (args.action === "list") {
      const view = this.view();
      return {
        ...view,
        total: view.routines.length,
        routines: view.routines
          .slice(0, 20)
          .map((routine) => ({ ...routine, prompt: routine.prompt.slice(0, 400) })),
      };
    }
    if (args.action === "history")
      return this.history(typeof args.id === "string" ? args.id : undefined).map((run) => ({
        ...run,
        prompt: run.prompt.slice(0, 400),
      }));
    const at = this.clock();
    if (args.action === "create") {
      const id = `routine-${digest([sourceWorkId, text(args.clientRequestId, "clientRequestId", 80)])}`;
      const title = text(args.title, "title", 120),
        prompt = text(args.prompt, "prompt", 6000),
        timeZone = text(args.timeZone, "timeZone", 100);
      // Validate this request's runtime timezone, including RangeError for invalid input.
      // react-doctor-disable-next-line react-doctor/js-hoist-intl
      new Intl.DateTimeFormat("en", { timeZone }).format();
      const schedule = scheduleOf(args.schedule);
      const actAs = this.persona(args.actAs);
      const projectTarget = this.project(args.projectId);
      if (actAs && projectTarget)
        throw new Error("A routine cannot belong to both a persona and a project.");
      const apps = parseAppReferences(args.apps);
      const prior = this.store.statement("SELECT value FROM tot_routines WHERE id=?").get(id);
      if (prior) {
        const saved = this.get(id);
        if (
          JSON.stringify([
            saved.title,
            saved.prompt,
            saved.timeZone,
            saved.schedule,
            saved.actAs,
            saved.projectId,
            saved.apps ?? [],
          ]) !==
          JSON.stringify([title, prompt, timeZone, schedule, actAs, projectTarget?.projectId, apps])
        )
          throw new Error(
            "This create identity has different content. Inspect the routine before changing it.",
          );
        return saved;
      }
      if (this.list().length >= 100)
        throw new Error("Tot supports up to 100 active or paused routines.");
      const nextRunAt = nextRoutineAt(schedule, timeZone, at);
      if (!nextRunAt) throw new Error("The run time has passed. Choose a time in the future.");
      const routine: Routine = {
        id,
        sourceWorkId,
        title,
        prompt,
        timeZone,
        schedule,
        enabled: true,
        nextRunAt,
        lastRunAt: null,
        lastRunStatus: "never",
        lastError: null,
        ...(actAs ? { actAs } : {}),
        ...(projectTarget ? { projectId: projectTarget.projectId, projectTarget } : {}),
        ...(args.apps !== undefined ? { apps } : {}),
      };
      this.save(routine);
      return routine;
    }
    const routine = this.get(args.id);
    if (args.action === "delete") {
      this.cancelPending(routine);
      this.save({
        ...routine,
        enabled: false,
        nextRunAt: null,
        deletedAt: new Date(at).toISOString(),
      });
      return { id: routine.id, deleted: true, historyRetained: true };
    }
    if (args.action === "pause" || args.action === "resume") {
      const enabled = args.action === "resume";
      if (routine.enabled === enabled) return routine;
      const nextRunAt = enabled ? nextRoutineAt(routine.schedule, routine.timeZone, at) : null;
      if (enabled && !nextRunAt)
        throw new Error("The run time has passed. Choose a time in the future.");
      routine.enabled = enabled;
      routine.nextRunAt = nextRunAt;
    } else if (args.action === "update") {
      const priorSchedule = JSON.stringify(routine.schedule);
      const priorTimeZone = routine.timeZone;
      const priorPrompt = routine.prompt;
      const priorApps = JSON.stringify(routine.apps ?? []);
      const priorActAs = routine.actAs;
      const priorProject = JSON.stringify(routine.projectTarget);
      if (args.title !== undefined) routine.title = text(args.title, "title", 120);
      if (args.prompt !== undefined) routine.prompt = text(args.prompt, "prompt", 6000);
      if (args.timeZone !== undefined) {
        routine.timeZone = text(args.timeZone, "timeZone", 100);
        // Revalidate an explicitly changed runtime timezone before saving it.
        // react-doctor-disable-next-line react-doctor/js-hoist-intl
        new Intl.DateTimeFormat("en", { timeZone: routine.timeZone }).format();
      }
      if (args.schedule !== undefined) routine.schedule = scheduleOf(args.schedule);
      if (args.actAs !== undefined) {
        const actAs = this.persona(args.actAs);
        if (actAs) routine.actAs = actAs;
        else delete routine.actAs;
      }
      if (args.apps !== undefined) routine.apps = parseAppReferences(args.apps);
      if (args.projectId !== undefined) {
        const target = this.project(args.projectId);
        if (target) {
          routine.projectId = target.projectId;
          routine.projectTarget = target;
        } else {
          delete routine.projectId;
          delete routine.projectTarget;
        }
      }
      if (routine.actAs && routine.projectId)
        throw new Error("A routine cannot belong to both a persona and a project.");
      if (
        priorSchedule !== JSON.stringify(routine.schedule) ||
        (routine.schedule.type !== "once" && priorTimeZone !== routine.timeZone)
      ) {
        const nextRunAt = nextRoutineAt(routine.schedule, routine.timeZone, at);
        if (!nextRunAt) throw new Error("The run time has passed. Choose a time in the future.");
        this.cancelPending(routine);
        routine.nextRunAt = routine.enabled ? nextRunAt : null;
      } else if (
        priorPrompt !== routine.prompt ||
        priorApps !== JSON.stringify(routine.apps ?? []) ||
        priorActAs !== routine.actAs ||
        priorProject !== JSON.stringify(routine.projectTarget)
      )
        this.cancelPending(routine);
    } else throw new Error("Unknown Tot routine action.");
    if (args.action === "pause") this.cancelPending(routine);
    this.save(routine);
    return routine;
  }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // Deleting a schedule prevents future dispatch without abandoning a run already in flight.
      const deletedRuns = this.store
        .statement(
          "SELECT r.value FROM tot_routine_runs r JOIN tot_routines t ON t.id=r.routine_id WHERE json_extract(t.value,'$.deletedAt') IS NOT NULL AND json_extract(r.value,'$.status') NOT IN ('succeeded','failed','cancelled','skipped')",
        )
        .all();
      for (const row of deletedRuns) {
        const run: RoutineRun = JSON.parse(String(row.value));
        this.saveRun({ ...run, ...this.runnerOf(run).inspect(run) });
      }
      for (let routine of this.list()) {
        const row = this.store
          .statement(
            "SELECT value FROM tot_routine_runs WHERE routine_id=? ORDER BY scheduled_for DESC LIMIT 1",
          )
          .get(routine.id);
        let run: RoutineRun | null = row ? JSON.parse(String(row.value)) : null;
        if (run && !terminal(run.status)) {
          run = { ...run, ...this.runnerOf(run).inspect(run) };
          this.saveRun(run);
          // Like T3, an interval waits a full cadence after the preceding run finishes.
          const current = this.get(routine.id);
          if (terminal(run.status) && current.enabled && current.schedule.type === "interval")
            this.save({
              ...current,
              nextRunAt: nextRoutineAt(current.schedule, current.timeZone, this.clock()),
            });
        }
        routine = this.get(routine.id);
        if (!routine.enabled) continue;
        if (
          (!run || terminal(run.status)) &&
          routine.nextRunAt &&
          Date.parse(routine.nextRunAt) <= this.clock()
        ) {
          const scheduledFor = routine.nextRunAt;
          routine = {
            ...this.get(routine.id),
            nextRunAt: nextRoutineAt(
              routine.schedule,
              routine.timeZone,
              this.clock(),
              scheduledFor,
            ),
          };
          run = {
            id: `routine-run-${digest([routine.id, scheduledFor])}`,
            routineId: routine.id,
            sourceWorkId: routine.sourceWorkId,
            title: routine.title,
            prompt: [
              specialistRoutinePrompt(this.store, routine.id, routine.prompt),
              appReferenceGuidance(routine.apps ?? []),
            ]
              .filter(Boolean)
              .join("\n\n"),
            ...(routine.actAs ? { actAs: routine.actAs } : {}),
            ...(routine.projectId
              ? { projectId: routine.projectId, projectTarget: routine.projectTarget }
              : {}),
            ...(routine.apps !== undefined ? { apps: routine.apps } : {}),
            timeZone: routine.timeZone,
            scheduledFor,
            // T3 skips fixed-time deliveries over ten minutes late; avoid stale morning reports.
            status:
              routine.schedule.type === "fixed_time" &&
              this.clock() - Date.parse(scheduledFor) > 10 * 60000
                ? "skipped"
                : "pending",
            error: null,
          };
          this.store.transaction(() => {
            this.save(routine);
            this.saveRun(run!);
          });
        }
        if (
          run?.status === "pending" &&
          routine.schedule.type === "fixed_time" &&
          this.clock() - Date.parse(run.scheduledFor) > 10 * 60000
        ) {
          this.saveRun({ ...run, status: "skipped" });
          continue;
        }
        if (run?.status !== "pending" || !this.runnerOf(run).ready()) continue;
        this.saveRun({ ...run, status: "running" });
        try {
          await this.runnerOf(run).start(run);
        } catch {
          /* Inspect the durable dispatch journal before retrying. */
        }
        // Pause during dispatch writes cancelled. The pre-await snapshot must not restore it.
        const current = this.storedRun(run.id);
        if (current?.status === "cancelled") continue;
        this.saveRun({ ...(current ?? run), ...this.runnerOf(run).inspect(run) });
      }
    } finally {
      this.ticking = false;
    }
  }
}
