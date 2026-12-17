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
export type VoiceDeviceGrant = { deviceId: string; tokenHash: string };
export type OverviewDelivery = "posted" | "queued" | "failed" | "none";
type Entry = CallTurn & { status?: string };
type CallSource = Pick<Entry, "caller" | "tot" | "status">;
type CallEnd = { binding: VoiceCallBinding; device?: VoiceDeviceGrant; seconds: number; interrupted: boolean };
type Receipt = CallEnd & ({ state: "generating" } | { state: "ready"; text: string; failed: boolean });

const receiptPrefix = "voice-call-summary:";
const messagePrefix = "voice-call-overview:";
const maxTurns = 20;
const unavailable = "The overview could not be generated.";
const interruptedGeneration = "The host stopped before it could finish the overview.";

export function sameVoiceCallBinding(a: VoiceCallBinding | null, b: VoiceCallBinding) {
  return a?.id === b.id && a.epoch === b.epoch &&
    a.environmentId === b.environmentId && a.threadId === b.threadId;
}

const bounded = (value: string, max: number) =>
  value.length > max ? value.slice(0, max - 1).trimEnd() + "…" : value;

const privateWords = (value: string) =>
  !safeMemoryText(value) ||
  /\b(?:password|passcode|seed phrase|private key|verification code|one[- ]time code|recovery code|secret key|api (?:key|token)|(?:access|auth|refresh|bearer) token)\b/i.test(value);

const singleLine = (value: string) => value.replace(/[\p{Cc}\s]+/gu, " ").trim();

function summarySource(turns: Iterable<Entry>): CallSource[] {
  return [...turns].map(({ caller, tot, status }) => {
    if ([caller, tot, status].some((value) => value && privateWords(value))) return { caller: "[Omitted]" };
    const clean = (value: string | undefined) => !value ? undefined
      : bounded(singleLine(speechUnits(value, true).join(" ")), 600) || undefined;
    return { caller: clean(caller) ?? "[Omitted]", tot: clean(tot), status: clean(status) };
  });
}

function heading({ seconds, interrupted }: CallEnd) {
  const minutes = Math.floor(seconds / 60);
  const duration = minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
  return `**Voice call overview** · ${interrupted ? "Call interrupted · " : ""}${duration}`;
}

function generatedOverview(call: CallEnd, source: CallSource[], result: unknown): string {
  const normalized = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "");
  const utterances = source.flatMap(({ caller, tot }) => [normalized(caller), normalized(tot ?? "")]);
  const line = (value: unknown, limit: number) => {
    if (typeof value !== "string" || privateWords(value)) throw new Error(unavailable);
    const text = singleLine(value);
    if (!text || text.length > limit) throw new Error(unavailable);
    const phrase = normalized(text);
    if (phrase.length >= 40 && utterances.some((utterance) => utterance.includes(phrase)))
      throw new Error(unavailable);
    return text.replace(/[\\`*_~[\]<>!]/g, "\\$&");
  };
  const section = (label: string, value: unknown) => {
    if (!Array.isArray(value)) return [];
    // An unusable optional bullet must not discard an independently validated summary.
    const items = value.slice(0, 2).flatMap((item) => {
      try { return [`- ${line(item, 190)}`]; }
      catch { return []; }
    });
    return items.length ? [`**${label}**\n${items.join("\n")}`] : [];
  };
  if (!result || typeof result !== "object") throw new Error(unavailable);
  const { summary, decisions, takeaways, openItems } = result as Record<string, unknown>;
  const body = [line(summary, 300), ...section("Decisions", decisions),
    ...section("Takeaways", takeaways), ...section("Open items", openItems)].join("\n\n");
  if (body.length > 1600) throw new Error(unavailable);
  return [heading(call), body].join("\n\n");
}

const failure = (call: CallEnd, reason: string): Receipt => ({
  ...call, state: "ready", failed: true, text: `${heading(call)}\n\n${reason}`,
});

export class VoiceCallThreads {
  private readonly pending = new Map<string, Receipt>();
  private delivery: Promise<void> | undefined;

  private readonly store: Pick<Store, "db" | "set" | "delete">;
  private readonly current: () => VoiceCallBinding | null;
  private readonly post: (binding: VoiceCallBinding, messageId: string, text: string,
    assertGrant: () => void) => Promise<unknown>;
  private readonly synthesize?: (id: string, binding: VoiceCallBinding, transcript: string,
    assertGrant: () => void) => Promise<unknown>;
  private readonly permits: (device: VoiceDeviceGrant) => boolean;

  constructor(store: VoiceCallThreads["store"], current: VoiceCallThreads["current"], post: VoiceCallThreads["post"],
    synthesize?: VoiceCallThreads["synthesize"], permits: VoiceCallThreads["permits"] = () => false) {
    this.store = store;
    this.current = current;
    this.post = post;
    this.synthesize = synthesize;
    this.permits = permits;
    // Older receipts contain excerpts, not generated summaries. Never publish them under this workflow.
    store.db.prepare("DELETE FROM settings WHERE key >= ? AND key < ?")
      .run(messagePrefix, "voice-call-overview;");
    for (const row of store.db.prepare("SELECT key, value FROM settings WHERE key >= ? AND key < ?")
      .all(receiptPrefix, "voice-call-summary;")) {
      try {
        const saved = JSON.parse(String(row.value)) as Receipt;
        const id = String(row.key).slice(receiptPrefix.length);
        if (saved?.binding && /^tot-voice-call:[\w-]+$/.test(id)) {
          if (saved.state === "generating") this.save(id, failure(saved, interruptedGeneration));
          else if (saved.state === "ready" && saved.text) this.pending.set(id, saved);
        }
      } catch {
        // A corrupt receipt cannot be delivered to any conversation.
      }
    }
  }

  private save(id: string, receipt: Receipt) {
    this.pending.set(id, receipt);
    try { this.store.set(receiptPrefix + id, receipt); }
    catch { /* Retain the receipt for as long as the host is up. */ }
  }

  private canPost(call: CallEnd) {
    return !call.device || this.permits(call.device);
  }

  open(binding: VoiceCallBinding, emit: (turns: CallTurn[]) => void,
    now = Date.now, device?: VoiceDeviceGrant, ownerKnown = false) {
    const id = `tot-voice-call:${randomUUID()}`;
    const turns = new Map<string, Entry>();
    let startedAt = now();
    let ending: Promise<OverviewDelivery> | undefined;
    const end = async (interrupted: boolean, maySynthesize: () => boolean): Promise<OverviewDelivery> => {
      const call = { binding, device, seconds: Math.max(0, Math.floor((now() - startedAt) / 1000)), interrupted };
      const source = summarySource(turns.values());
      turns.clear();
      if (!source.length || !this.canPost(call)) return "none";
      this.save(id, { ...call, state: "generating" });
      let reason = "No eligible call content was available for an overview.";
      let receipt = failure(call, reason);
      const assertGrant = () => {
        reason = "Tot couldn’t confirm permission to summarize this call.";
        if (!this.canPost(call) || !sameVoiceCallBinding(this.current(), binding) || !maySynthesize())
          throw new Error("Voice overview access changed.");
        reason = "The selected provider couldn’t generate the overview.";
      };
      try {
        assertGrant();
        if (source.some(({ caller, tot }) => caller !== "[Omitted]" || tot)) {
          if (!this.synthesize) throw new Error(unavailable);
          const result = await this.synthesize(id, binding, JSON.stringify({ interrupted, ownerKnown, turns: source }), assertGrant);
          assertGrant();
          reason = "The generated overview didn’t pass the summary and privacy checks.";
          receipt = { ...call, state: "ready", failed: false, text: generatedOverview(call, source, result) };
        }
      } catch (error) {
        // Never persist the provider error or transcript, or retry an uncertain model request.
        if (error instanceof Error && /timed out|timeout/i.test(error.message))
          reason = "The overview request timed out.";
        receipt = failure(call, reason);
      }
      this.save(id, receipt);
      await this.flush();
      return receipt.state === "ready" && receipt.failed ? "failed" : this.pending.has(id) ? "queued" : "posted";
    };
    return {
      id,
      started: (at: number) => { startedAt = at; },
      previous: (id: string) => {
        const ordered = [...turns.values()];
        const index = ordered.findIndex((entry) => entry.id === id);
        return index < 0 ? ordered.at(-1) : ordered[index - 1];
      },
      put: (entry: Entry) => {
        if (ending || !entry.caller.trim()) return;
        const next = { ...turns.get(entry.id), caller: bounded(entry.caller, 1600),
          ...(entry.tot === undefined ? {} : { tot: bounded(entry.tot, 2000) }),
          ...(entry.status === undefined ? {} : { status: entry.status }), id: entry.id };
        if (JSON.stringify(next) === JSON.stringify(turns.get(entry.id))) return;
        turns.set(entry.id, next);
        if (turns.size > maxTurns) turns.delete(turns.keys().next().value!);
        emit([...turns.values()].map(({ id, caller, tot }) => ({ id, caller, ...(tot ? { tot } : {}) })));
      },
      end: (interrupted: boolean, maySynthesize: () => boolean = () => true) =>
        ending ??= end(interrupted, maySynthesize),
    };
  }

  flush(): Promise<void> {
    if (this.delivery) return this.delivery;
    this.delivery = this.deliver().finally(() => { this.delivery = undefined; });
    return this.delivery;
  }

  private async deliver() {
    for (const [id, saved] of this.pending) {
      if (saved.state !== "ready") continue;
      const authorized = () => this.canPost(saved);
      try {
        if (authorized()) {
          if (!sameVoiceCallBinding(this.current(), saved.binding)) continue;
          const receipt = await this.post(saved.binding, messagePrefix + id.slice("tot-voice-call:".length), saved.text, () => {
            if (!authorized()) throw new Error("Voice overview access changed.");
          });
          if (!receipt) continue;
        }
        this.store.delete(receiptPrefix + id);
        this.pending.delete(id);
      } catch {
        // A lost receipt is ambiguous. Retry the same signed fact, never a model turn.
      }
    }
  }
}
