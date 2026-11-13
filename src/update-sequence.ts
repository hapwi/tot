export type UpdateRole = "host" | "app" | "connected";
export type UpdatePhase = "pause" | "update" | "resume";

export type UpdateMachine = {
  id: string;
  role: UpdateRole;
  label: string;
};

const rank: Record<UpdateRole, number> = { host: 0, app: 1, connected: 2 };

/** Host first, then the app that started the update, then every other connected machine. */
export function orderedUpdateMachines<T extends { id: string; role: UpdateRole }>(
  machines: readonly T[],
): T[] {
  return [...machines].sort(
    (a, b) => rank[a.role] - rank[b.role] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Pause each machine, install its update, then resume it before the next machine starts.
 * A failed update still resumes that machine, and later machines stay where they are.
 */
export async function runUpdateSequence<T extends { id: string; role: UpdateRole }>(
  machines: readonly T[],
  act: (machine: T, phase: UpdatePhase) => Promise<void>,
): Promise<string[]> {
  const log: string[] = [];
  for (const machine of orderedUpdateMachines(machines)) {
    log.push(`pause ${machine.role} ${machine.id}`);
    // Hosts and controllers update in a deliberate order with pause and rollback boundaries.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    await act(machine, "pause");
    try {
      log.push(`update ${machine.role} ${machine.id}`);
      await act(machine, "update");
    } finally {
      log.push(`resume ${machine.role} ${machine.id}`);
      await act(machine, "resume");
    }
  }
  return log;
}
