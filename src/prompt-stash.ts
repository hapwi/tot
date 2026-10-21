import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";

export const MAX_PROMPT_STASH_ENTRIES = 20;
export const MAX_PROMPT_STASH_BODY_BYTES = 24 * 1024 * 1024;
const MAX_ENTRY_CHARS = 16 * 1024 * 1024;
const MAX_REMOVED_IDS = 400;
const KEY = "prompt-stash";

type StashEntry = { id: string; createdAt: string; [field: string]: unknown };
type StashState = { revision: number; entries: StashEntry[]; removed: string[] };
export type PromptStashView = { revision: number; entries?: StashEntry[] };

function entryOf(value: unknown): StashEntry {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    value.id.length > 200 ||
    typeof value.createdAt !== "string" ||
    !value.createdAt ||
    value.createdAt.length > 64 ||
    typeof value.prompt !== "string" ||
    !Array.isArray(value.attachments) ||
    !Array.isArray(value.droppedImageNames) ||
    JSON.stringify(value).length > MAX_ENTRY_CHARS
  )
    throw new Error("That stashed prompt is not valid.");
  return value as StashEntry;
}
function idsOf(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id || id.length > 200))
    throw new Error("Those stashed prompt ids are not valid.");
  return value as string[];
}

/** The instance-wide stash that every paired desktop, browser and phone shares. */
export class PromptStash {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  private state(): StashState {
    const value = this.store.get<Partial<StashState> | null>(KEY, null);
    return {
      revision: typeof value?.revision === "number" ? value.revision : 0,
      entries: Array.isArray(value?.entries) ? value.entries : [],
      removed: Array.isArray(value?.removed) ? value.removed : [],
    };
  }
  /** Entries are sent only when the caller's revision is stale. */
  read(known: number | null): PromptStashView {
    const { revision, entries } = this.state();
    return known === revision ? { revision } : { revision, entries };
  }
  /**
   * Upserts by id and removes by id, never replacing the whole list, so
   * concurrent clients cannot overwrite each other's entries. Removed ids stay
   * recorded so a stale client cannot resurrect them.
   */
  apply(input: Record<string, unknown>): { revision: number } {
    const put = input.put === undefined ? [] : input.put;
    if (!Array.isArray(put) || put.length > MAX_PROMPT_STASH_ENTRIES)
      throw new Error("Those stashed prompts are not valid.");
    const entries = put.map(entryOf),
      remove = idsOf(input.remove);
    return this.store.transaction(() => {
      const state = this.state(),
        removed = new Set(state.removed),
        byId = new Map(state.entries.map((entry) => [entry.id, entry]));
      for (const id of remove) {
        removed.add(id);
        byId.delete(id);
      }
      for (const entry of entries) if (!removed.has(entry.id)) byId.set(entry.id, entry);
      const ordered = [...byId.values()].sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
      for (const evicted of ordered.splice(MAX_PROMPT_STASH_ENTRIES)) removed.add(evicted.id);
      const next = {
        revision: state.revision + 1,
        entries: ordered,
        removed: [...removed].slice(-MAX_REMOVED_IDS),
      };
      if (JSON.stringify({ ...next, revision: 0 }) !== JSON.stringify({ ...state, revision: 0 }))
        this.store.set(KEY, next);
      else next.revision = state.revision;
      return { revision: next.revision };
    });
  }
}
