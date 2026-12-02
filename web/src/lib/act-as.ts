import { useSyncExternalStore } from "react";
import { getJson, post } from "@/lib/api";
import type { Persona } from "@/components/act-as";
import { currentMachine, machineEpoch, subscribeMachines } from "./machines";
import { personaStatus } from "./persona-presentation";
import { createPersonaCatalog } from "./persona-catalog";
import { addressesTot, customizeRequest, personaInvocation } from "./persona-routing";
export { actAsReply } from "./persona-routing";
import type { ActiveImageGeneration } from "./chat/image-generation";
import type { WorkspacePreviewActivity, WorkspaceTeam, WorkspaceAssignment } from "./chat/workspace-activity";

export type PersonaThreadSummary = {
  threadId: string;
  title?: string;
  working?: boolean;
  queued?: true;
  waitingForWorkers?: boolean;
  startedAt?: string | null;
  attention?: "approval" | "question";
};
export type PersonaWorkerSummary = {
  attention?: "question" | "approval";
  paused?: boolean;
  threadId: string;
  title: string;
  status: string;
  runId?: string | null;
  startedAt?: string | null;
  driverKind?: string | null;
};
export type PersonaSummary = Persona & {
  lastActivityAtMs?: number;
  /** A preview is available to open; an entry point, never activity on its own. */
  hasWorkspacePreview?: boolean;
  /** Boards whose preview has real evidence; only non-running states need the user. */
  workspacePreviewActivity?: WorkspacePreviewActivity[];
  teams?: (WorkspaceTeam & {
    assignments: (WorkspaceAssignment & { files: { path: string; edits: number }[] })[];
  })[];
  threadIds?: string[];
  threads?: PersonaThreadSummary[];
  workers?: PersonaWorkerSummary[];
  threadId?: string | null;
  working?: boolean;
  queued?: true;
  startedAt?: string | null;
  attention?: "approval" | "question";
  imageGenerations?: ActiveImageGeneration[];
};

// A read-only pairing can still organize this window without changing the host.
const localVisits = new Map<string, number>();

// One shared list for the composer, the timeline and Settings; refreshed when Settings changes it.
const catalog = createPersonaCatalog(async () => {
  try {
    const result = await getJson<{ personas: PersonaSummary[]; projectBots?: PersonaSummary[] }>(
      "/api/act-as",
      {
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!Array.isArray(result.personas))
      throw new Error("The host returned an unreadable persona list. Retry to reconnect.");
    const projects = result.projectBots ?? [];
    if (localVisits.size) {
      const latest = (p: PersonaSummary) => Math.max(p.lastActivityAtMs ?? 0, localVisits.get(p.id) ?? 0);
      projects.sort((a, b) => latest(b) - latest(a));
    }
    return [...result.personas, ...projects];
  } catch (error) {
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
      throw new Error("Personas did not load in time. Retry to reconnect.");
    throw error;
  }
});
export function recordProjectVisit(project: { id: string } | { environmentId: string; projectId: string }) {
  const device = currentMachine();
  if (device && !device.scopes.includes("chat:write")) {
    const id = "id" in project ? project.id :
      catalog.getSnapshot().find((p) => p.projectBot && p.projectId === project.projectId)?.id;
    if (id) {
      localVisits.set(id, Date.now());
      void refreshPersonas();
    }
    return;
  }
  const host = machineEpoch();
  void post("/api/projects/opened", project)
    .then(() => { if (host === machineEpoch()) return refreshPersonas(); })
    .catch(() => {}); // Opening a channel still works when the host is offline or read-only.
}

export function refreshPersonas() {
  return catalog.refresh().finally(syncPoll);
}
const settledAssignment = new Set(["integrated", "withdrawn"]);
/**
 * A project still changes while a team has an unsettled assignment or an empty board (its owner
 * may still assign), or while a preview needs the user.
 */
const teamOpen = (item: PersonaSummary) =>
  Boolean(
    item.teams?.some(
      (team) =>
        !team.assignments.length ||
        team.assignments.some((task) => !settledAssignment.has(task.status)),
    ) || item.workspacePreviewActivity?.some((preview) => preview.state !== "running"),
  );
// While a persona works, or an idle project's team still changes, the list refreshes so its card,
// assignments and reply state stay current.
let poll: ReturnType<typeof setInterval> | null = null;
function syncPoll() {
  const wanted =
    catalog.subscriberCount > 0 &&
    catalog.getSnapshot().some(
      (item) => (item.projectBot && item.queued) || personaStatus(item).state !== "ready" || teamOpen(item),
    );
  if (wanted && !poll) poll = setInterval(() => void refreshPersonas(), 3000);
  if (!wanted && poll) {
    clearInterval(poll);
    poll = null;
  }
}
/** After a message calls a persona, look again soon so its working card appears. */
export function nudgePersonas() {
  const started = machineEpoch();
  for (const delay of [1200, 3500])
    setTimeout(() => {
      if (started === machineEpoch()) void refreshPersonas();
    }, delay);
}
subscribeMachines(() => {
  localVisits.clear();
  catalog.reset();
  syncPoll();
  if (catalog.subscriberCount) void refreshPersonas();
});
const subscribe = (listener: () => void) => {
  const stop = catalog.subscribe(listener);
  if (catalog.subscriberCount === 1) void refreshPersonas();
  return () => {
    stop();
    syncPoll();
  };
};
export function usePersonaSettings() {
  return useSyncExternalStore(subscribe, catalog.getStatus, catalog.getStatus);
}
export function usePersonas() {
  return useSyncExternalStore(subscribe, catalog.getSnapshot, catalog.getSnapshot);
}

const TAG = /\n*<tot-act-as>[\s\S]*?<\/tot-act-as>\s*$/;
export const stripActAsTag = (text: string) => text.replace(TAG, "");

/**
 * The hidden note Tot reads when a message creates a persona (`/actas`) or calls one by its
 * /command; otherwise it lists the personas so Tot can route by context. The message stays as typed.
 */
export function withActAs(
  text: string,
  list: readonly PersonaSummary[],
  invoked: string | null = null,
) {
  if (customizeRequest(text) !== null) return text;
  const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const tag = (value: unknown) => `${text}\n\n<tot-act-as>${json(value)}</tot-act-as>`;
  const personas = list.filter((item) => !item.projectBot);
  const invocation = personaInvocation(text, personas, invoked);
  if (invocation.type === "create") return tag({ create: true });
  const persona =
    invocation.type === "invoke" ? personas.find((item) => item.id === invocation.id) : undefined;
  if (persona) return tag({ invoke: persona.id, name: persona.name });
  // Otherwise Tot sees which personas exist, so a request that fits one can go to it.
  if (!personas.length) return text;
  return tag({
    ...(addressesTot(text) ? { answerAs: "tot" } : {}),
    available: personas.slice(0, 20).map((item) => ({
      id: item.id,
      name: item.name,
      does: item.description.slice(0, 140),
      threadId: item.threadId ?? null,
    })),
  });
}

export { actAsNote } from "./persona-setup";

/** Tot opens a relayed persona reply with `[[act-as:<id>]]`. */
