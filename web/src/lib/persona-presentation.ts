import type { PersonaSummary, PersonaThreadSummary, PersonaWorkerSummary } from "./act-as.ts";

const activeWorkerStates = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
export const personaWorkerActive = (status: string) => activeWorkerStates.has(status);
export const personaActivityWorkers = (workers: readonly PersonaWorkerSummary[] = []) =>
  workers.filter((worker) => personaWorkerActive(worker.status));

export function personaThreads(
  persona: Pick<PersonaSummary, "threads" | "threadId" | "working" | "attention" | "startedAt">,
): PersonaThreadSummary[] {
  return persona.threads?.length
    ? persona.threads
    : persona.threadId
      ? [{ ...persona, threadId: persona.threadId, title: "Main conversation" }]
      : [];
}

/** Saved idle conversations belong in history, except the project lead of active workers. */
export function personaActivityThreads(persona: Parameters<typeof personaThreads>[0]) {
  return personaThreads(persona).filter(
    (thread) => thread.working || thread.waitingForWorkers || thread.attention,
  );
}

export function personaActivityPill(
  roots: readonly PersonaThreadSummary[],
  workers: readonly (PersonaWorkerSummary & {
    attention?: "question" | "approval" | null;
    paused?: boolean;
  })[],
  projectBot = false,
) {
  if (projectBot) {
    const needsInput =
      roots.some((root) => root.attention) || workers.some((worker) => worker.attention);
    const waiting =
      !roots.some((root) => root.working) && roots.some((root) => root.waitingForWorkers);
    const count = workers.filter(
      (worker) => personaWorkerActive(worker.status) || worker.attention || worker.paused,
    ).length;
    return {
      active: needsInput || waiting || roots.some((root) => root.working) || count > 0,
      needsInput,
      waiting,
      count,
    };
  }
  const workingRoots = roots.filter((root) => root.working && !root.attention);
  const needsInput = roots.some((root) => root.attention);
  const waiting = !workingRoots.length && roots.some((root) => root.waitingForWorkers);
  const count = workers.length + workingRoots.length;
  return { active: roots.length > 0 || workers.length > 0, needsInput, waiting, count };
}

export type PersonaActivity = {
  working?: boolean;
  attention?: "approval" | "question";
  threads?: readonly { working?: boolean; attention?: "approval" | "question" }[];
  workers?: readonly PersonaWorkerSummary[];
};

export function personaStatus(persona: PersonaActivity) {
  const working = (persona.threads?.filter((thread) => thread.working && !thread.attention).length ?? 0) +
    personaActivityWorkers(persona.workers).length;
  const attention = persona.threads?.length
    ? persona.threads.find((thread) => thread.attention)?.attention
    : persona.attention;
  if (attention)
    return {
      state: "attention" as const,
      label: attention === "approval" ? "Approval needed" : "Needs your response",
      detail: working
        ? `${working} other ${working === 1 ? "thread is" : "threads are"} working`
        : null,
    };
  if (working || (!persona.threads?.length && persona.working))
    return {
      state: "working" as const,
      label: working > 1 ? `Working in ${working} threads` : "Working",
      detail: null,
    };
  return { state: "ready" as const, label: "Ready", detail: null };
}
