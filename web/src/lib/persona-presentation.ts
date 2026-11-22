import type { PersonaSummary, PersonaThreadSummary, PersonaWorkerSummary } from "./act-as.ts";

const activeWorkerStates = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
export const personaActivityWorkers = (workers: readonly PersonaWorkerSummary[] = []) =>
  workers.filter((worker) => activeWorkerStates.has(worker.status));

/** Saved idle conversations belong in history, not the live activity menu. */
export function personaActivityThreads(
  persona: Pick<PersonaSummary, "threads" | "threadId" | "working" | "attention" | "startedAt">,
): PersonaThreadSummary[] {
  const threads = persona.threads?.length
    ? persona.threads
    : persona.threadId
      ? [{ ...persona, threadId: persona.threadId, title: "Main conversation" }]
      : [];
  return threads.filter((thread) => thread.working || thread.attention);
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
