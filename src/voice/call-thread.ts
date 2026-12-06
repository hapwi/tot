import { randomUUID } from "node:crypto";
import type { Store } from "../store.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { speechUnits } from "./speakable.ts";

export type VoiceCallBinding = {
  id: string;
  epoch: string;
  environmentId: string;
  threadId: string;
};

export type CallTurn = { id: string; caller: string; tot?: string };
export type OverviewDelivery = "posted" | "queued" | "none";
type Overview = { binding: VoiceCallBinding; text: string };
const prefix = "voice-call-overview:";
const maxTurns = 20;

export function sameVoiceCallBinding(a: VoiceCallBinding | null, b: VoiceCallBinding) {
  return a?.id === b.id && a.epoch === b.epoch &&
    a.environmentId === b.environmentId && a.threadId === b.threadId;
}

const bounded = (value: string, max: number) =>
  value.length > max ? value.slice(0, max - 1).trimEnd() + "…" : value;

const privateWords = (value: string) =>
  !safeMemoryText(value) || /\b(?:password|passcode|seed phrase|private key|verification code|api key)\b/i.test(value);

function excerpt(value: string, max: number) {
  if (privateWords(value)) return "[Sensitive detail omitted]";
  return bounded(speechUnits(value, true).join(" ").replace(/\s+/g, " ").trim(), max);
}

type Entry = CallTurn & { status?: string; notable?: boolean };

function overview(turns: Entry[], ended: boolean, interrupted: boolean) {
  if (!turns.length) return "";
  const chosen = new Set([
    ...turns.filter((turn) => turn.notable).slice(-3),
    ...turns.slice(-2),
  ]);
  const bullets = turns.filter((turn) => chosen.has(turn)).slice(-4).flatMap((turn) => {
    const topic = excerpt(turn.caller, 140);
    const answer = turn.tot ? excerpt(turn.tot, 210) : "";
    const status = turn.status ?? (answer ? "" : "No reply recorded.");
    return topic ? [`- ${topic}${answer ? ` → ${answer}` : ""}${status ? ` (${status})` : ""}`] : [];
  });
  if (!bullets.length) return "";
  return ["**Voice call overview**",
    ...((!ended || interrupted) ? ["The call was interrupted. This covers what Tot captured."] : []),
    ...bullets,
  ].join("\n\n");
}

export class VoiceCallThreads {
  private readonly active = new Map<string, () => boolean>();
  private readonly pending = new Map<string, Overview>();
  private delivery: Promise<void> | undefined;

  private readonly store: Pick<Store, "db" | "set" | "delete">;
  private readonly current: () => VoiceCallBinding | null;
  private readonly post: (binding: VoiceCallBinding, messageId: string, text: string) => Promise<unknown>;

  constructor(store: VoiceCallThreads["store"], current: VoiceCallThreads["current"], post: VoiceCallThreads["post"]) {
    this.store = store;
    this.current = current;
    this.post = post;
    for (const row of store.db.prepare("SELECT key, value FROM settings WHERE key >= ? AND key < ?")
      .all(prefix, "voice-call-overview;")) {
      try {
        const saved = JSON.parse(String(row.value)) as Overview;
        const id = String(row.key).slice(prefix.length);
        if (saved?.binding && saved.text && /^tot-voice-call:[\w-]+$/.test(id))
          this.pending.set(id, saved);
      } catch {
        // A corrupt receipt cannot be delivered to any conversation.
      }
    }
  }

  allowsLookup(id: string) {
    try {
      return this.active.get(id)?.() === true;
    } catch {
      return false;
    }
  }

  open(binding: VoiceCallBinding, emit: (turns: CallTurn[]) => void, mayLookup: () => boolean = () => false) {
    const id = `tot-voice-call:${randomUUID()}`;
    this.active.set(id, mayLookup);
    const turns = new Map<string, Entry>();
    const persist = (ended: boolean, interrupted = false) => {
      const text = overview([...turns.values()], ended, interrupted);
      if (!text) return;
      const saved = { binding, text };
      this.pending.set(id, saved);
      try {
        this.store.set(prefix + id, saved);
      } catch {
        // Keep the call alive and retain the currently queued overview while the host is up.
      }
    };
    return {
      id,
      put: (entry: Entry) => {
        if (!this.active.has(id) || !entry.caller.trim()) return;
        const next = { ...turns.get(entry.id), ...entry, caller: bounded(entry.caller, 1600),
          ...(entry.tot === undefined ? {} : { tot: bounded(entry.tot, 2000) }) };
        if (JSON.stringify(next) === JSON.stringify(turns.get(entry.id))) return;
        turns.set(entry.id, next);
        if (turns.size > maxTurns) turns.delete(turns.keys().next().value!);
        persist(false);
        emit([...turns.values()].map(({ id, caller, tot }) => ({ id, caller, ...(tot ? { tot } : {}) })));
      },
      end: async (interrupted: boolean): Promise<OverviewDelivery> => {
        if (!this.active.has(id)) return "none";
        try {
          persist(true, interrupted);
        } finally {
          this.active.delete(id);
          turns.clear();
        }
        if (!this.pending.has(id)) return "none";
        await this.flush();
        return this.pending.has(id) ? "queued" : "posted";
      },
    };
  }

  flush(): Promise<void> {
    if (this.delivery) return this.delivery;
    this.delivery = this.deliver().finally(() => { this.delivery = undefined; });
    return this.delivery;
  }

  private async deliver() {
    for (const [id, saved] of this.pending) {
      if (this.active.has(id) || !sameVoiceCallBinding(this.current(), saved.binding)) continue;
      try {
        const receipt = await this.post(saved.binding, `${prefix}${id.slice("tot-voice-call:".length)}`, saved.text);
        if (!receipt) continue;
        this.store.delete(prefix + id);
        this.pending.delete(id);
      } catch {
        // A lost receipt is ambiguous. Retry the same signed fact, never a model turn.
      }
    }
  }
}
