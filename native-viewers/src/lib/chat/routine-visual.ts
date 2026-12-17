import type { RoutinesResponse } from "@/lib/api";

const ROUTINE_TOOL = /(?:^|[_.:/-])tot_routine$/;

/** Only a routine list the user asked to see becomes a visual; planning reads stay quiet. */
export function isRoutineVisualItem(item: {
  type: string;
  toolName?: string | null;
  status?: string;
  input?: unknown;
}) {
  if (
    item.type !== "dynamic_tool" ||
    !ROUTINE_TOOL.test(item.toolName ?? "") ||
    item.status !== "completed" ||
    !item.input ||
    typeof item.input !== "object"
  )
    return false;
  const input = item.input as { action?: unknown; show?: unknown };
  return input.action === "list" && input.show === true;
}

export interface RoutineVisualSnapshot {
  readonly checkedAt: string;
  /** Routines the read returned; list reads cap at 20 and shorten prompts. */
  readonly data: RoutinesResponse;
  readonly total: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function readList(value: Record<string, unknown>): RoutineVisualSnapshot | undefined {
  if (value.owner !== "tot" || !Array.isArray(value.routines)) return;
  if (typeof value.checkedAt !== "string" || !Number.isFinite(Date.parse(value.checkedAt))) return;
  const routines = value.routines.filter(
    (routine) =>
      isObject(routine) &&
      typeof routine.id === "string" &&
      typeof routine.title === "string" &&
      typeof routine.enabled === "boolean" &&
      typeof routine.timeZone === "string" &&
      isObject(routine.schedule) &&
      typeof routine.schedule.type === "string",
  );
  return {
    checkedAt: value.checkedAt,
    total: typeof value.total === "number" ? value.total : routines.length,
    // The host's list read is the same view the Tasks menu loads, minus history.
    data: { ...value, routines } as unknown as RoutinesResponse,
  };
}

/** Find the routine list in a tot_routine result, whichever envelope the provider kept. */
export function routineVisualSnapshot(
  value: unknown,
  depth = 0,
): RoutineVisualSnapshot | undefined {
  if (depth > 4) return;
  if (typeof value === "string") {
    try {
      return routineVisualSnapshot(JSON.parse(value), depth + 1);
    } catch {
      return;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const found = routineVisualSnapshot(item, depth + 1);
      if (found) return found;
    }
    return;
  }
  if (!isObject(value)) return;
  return (
    readList(value) ??
    routineVisualSnapshot(value.structuredContent, depth + 1) ??
    routineVisualSnapshot(value.content, depth + 1) ??
    (typeof value.text === "string" ? routineVisualSnapshot(value.text, depth + 1) : undefined)
  );
}
