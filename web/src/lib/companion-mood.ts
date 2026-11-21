import { isAgentExecuting } from "../../../src/work-execution.ts";
import { personaStatus, type PersonaActivity } from "./persona-presentation.ts";
import type { Agent } from "./api.ts";

/** What the companion shows. Each mood follows evidence; none is chosen for decoration. */
export type CompanionMood = "idle" | "working" | "waiting" | "settled";

type MoodAgent = Pick<Agent, "ownedByTot" | "attention" | "runId" | "status" | "threadId" | "completedAt">;

/** The native thread runs Tot owns that finished, one signature per exact thread run. */
export const finishedRunSignatures = (agents: readonly MoodAgent[] = []) =>
  agents
    .filter((agent) => agent.ownedByTot && agent.status === "completed" && agent.runId)
    .map((agent) => `${agent.threadId}|${agent.runId}|${agent.completedAt ?? ""}`);

/** An outstanding question stays visible while other work continues. */
export function rawMood(input: {
  foreground: boolean;
  waiting: boolean;
  background: boolean;
  personas?: readonly PersonaActivity[];
  agents?: readonly Pick<Agent, "ownedByTot" | "attention" | "runId" | "status">[];
}): Exclude<CompanionMood, "settled"> {
  if (input.waiting) return "waiting";
  let working = input.foreground || input.background;
  for (const persona of input.personas ?? []) {
    const { state } = personaStatus(persona);
    if (state === "attention") return "waiting";
    if (state === "working") working = true;
  }
  for (const agent of input.agents ?? []) {
    if (!agent.ownedByTot) continue;
    if (agent.attention) return "waiting";
    if (isAgentExecuting(agent)) working = true;
  }
  return working ? "working" : "idle";
}

/**
 * How long a new mood must hold before it shows. Entering work waits out sub-second blips, and
 * leaving it bridges the gap between one run ending and the next starting.
 */
export function moodDelay(from: CompanionMood, to: CompanionMood) {
  if (to === "working") return from === "idle" ? 350 : 200;
  if (from === "working") return 900;
  return 250;
}

export const SETTLE_MS = 2400;
/** A settle waiting for Tot's report to finish is dropped if it would arrive this late. */
export const SETTLE_WINDOW_MS = 90_000;

/** New settled outcomes since the last observation; the first observation is only a baseline. */
export function newlySettled(previous: ReadonlySet<string> | null, next: readonly string[]) {
  return previous ? next.filter((signature) => !previous.has(signature)) : [];
}
