import { useSyncExternalStore } from "react";
import { getJson } from "@/lib/api";
import type { Persona } from "@/components/act-as";

export type PersonaSummary = Persona & { threadId?: string | null; working?: boolean };

// One shared list for the composer, the timeline and Settings; refreshed when Settings changes it.
let personas: PersonaSummary[] = [];
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
export function refreshPersonas() {
  loading ??= getJson<{ personas: PersonaSummary[] }>("/api/act-as")
    .then((result) => {
      personas = result.personas;
      for (const listener of listeners) listener();
      syncPoll();
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}
// While a persona works, the list refreshes so its card and reply state stay current.
let poll: ReturnType<typeof setInterval> | null = null;
function syncPoll() {
  const wanted = listeners.size > 0 && personas.some((item) => item.working);
  if (wanted && !poll) poll = setInterval(() => void refreshPersonas(), 3000);
  if (!wanted && poll) {
    clearInterval(poll);
    poll = null;
  }
}
/** After a message calls a persona, look again soon so its working card appears. */
export function nudgePersonas() {
  for (const delay of [1200, 3500]) setTimeout(() => void refreshPersonas(), delay);
}
export function usePersonas() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) void refreshPersonas();
      return () => {
        listeners.delete(listener);
        syncPoll();
      };
    },
    () => personas,
  );
}

const TAG = /\n*<tot-act-as>[\s\S]*?<\/tot-act-as>\s*$/;
export const stripActAsTag = (text: string) => text.replace(TAG, "");

/**
 * The hidden note Tot reads when a message creates a persona (`/actas`) or calls one by its
 * /command; otherwise it lists the personas so Tot can route by context. The message stays as typed.
 */
export function withActAs(text: string, list: readonly PersonaSummary[], invoked: string | null = null) {
  const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const tag = (value: unknown) => `${text}\n\n<tot-act-as>${json(value)}</tot-act-as>`;
  const command = invoked ?? /(?:^|\s)\/([a-z0-9-]+)\b/i.exec(text)?.[1]?.toLowerCase();
  if (command === "actas" || command === "act-as") return tag({ create: true });
  const persona = command ? list.find((item) => item.id === command) : undefined;
  if (persona) return tag({ invoke: persona.id, name: persona.name });
  // Otherwise Tot sees which personas exist, so a request that fits one can go to it.
  if (!list.length) return text;
  return tag({
    available: list.slice(0, 20).map((item) => ({
      id: item.id,
      name: item.name,
      does: item.description.slice(0, 140),
      threadId: item.threadId ?? null,
    })),
  });
}

/** The persona a sent message called, read from its hidden note. */
export function actAsNote(text: string): { create: true } | { invoke: string; name: string } | null {
  const match = /<tot-act-as>([\s\S]*?)<\/tot-act-as>\s*$/.exec(text);
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]!) as { create?: boolean; invoke?: string; name?: string };
    if (value.create) return { create: true };
    return typeof value.invoke === "string" ? { invoke: value.invoke, name: value.name ?? value.invoke } : null;
  } catch {
    return null;
  }
}

/** Tot opens a relayed persona reply with `[[act-as:<id>]]`. */
export function actAsReply(text: string) {
  const match = /^\s*\[\[act-as:([a-z0-9-]+)\]\]\s*/.exec(text);
  return match ? { id: match[1]!, text: text.slice(match[0].length) } : null;
}
