type PersonaActivity = {
  working?: boolean;
  attention?: "approval" | "question";
  threads?: readonly { working?: boolean; attention?: "approval" | "question" }[];
};

export function personaStatus(persona: PersonaActivity) {
  const working =
    persona.threads?.filter((thread) => thread.working && !thread.attention).length ?? 0;
  const attention =
    persona.attention ?? persona.threads?.find((thread) => thread.attention)?.attention;
  if (attention)
    return {
      state: "attention" as const,
      label: attention === "approval" ? "Approval needed" : "Needs your response",
      detail: working
        ? `${working} other ${working === 1 ? "thread is" : "threads are"} working`
        : null,
    };
  if (working || persona.working)
    return {
      state: "working" as const,
      label: working > 1 ? `Working in ${working} threads` : "Working",
      detail: null,
    };
  return { state: "ready" as const, label: "Ready", detail: null };
}
