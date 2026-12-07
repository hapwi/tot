import type { Store } from "../store.ts";
import { GPT_LIVE_MODEL, gptLiveModel, voiceEngine, type VoiceEngine } from "./gpt-live.ts";
import { REALTIME_MODEL, realtimeModel } from "./live-voice.ts";

const KEY = "live-voice-model";
const MODELS = [
  { id: GPT_LIVE_MODEL, label: "GPT-Live 1.1", engine: "gpt-live" },
  { id: REALTIME_MODEL, label: "GPT-Realtime 2.1", engine: "realtime" },
] as const;
type Model = (typeof MODELS)[number]["id"];
export type VoiceCallConfig = { engine: VoiceEngine; model: string };

export function isVoiceModelSelection(value: unknown): value is Model | null {
  return value === null || MODELS.some(({ id }) => id === value);
}

export class VoiceSettings {
  private readonly store: Pick<Store, "get" | "set" | "delete">;
  private readonly env: NodeJS.ProcessEnv;

  constructor(store: Pick<Store, "get" | "set" | "delete">, env = process.env) {
    this.store = store;
    this.env = env;
  }

  private selection(): Model | null {
    const value = this.store.get(KEY);
    return isVoiceModelSelection(value) ? value : null;
  }

  callConfig(): VoiceCallConfig {
    const selected = MODELS.find(({ id }) => id === this.selection());
    if (selected) return { engine: selected.engine, model: selected.id };
    const engine = voiceEngine(this.env);
    return {
      engine,
      model: engine === "gpt-live" ? gptLiveModel(this.env) : realtimeModel(this.env),
    };
  }

  status() {
    let effectiveLabel = "Check the host’s voice configuration";
    try {
      const { engine, model } = this.callConfig();
      effectiveLabel =
        MODELS.find((option) => option.engine === engine && option.id === model)?.label ??
        (engine === "gpt-live"
          ? "Host-configured GPT-Live model"
          : "Host-configured Realtime model");
    } catch {
      // Leave the selector available even if the host's environment is misconfigured.
    }
    return {
      selection: this.selection(),
      effectiveLabel,
      models: MODELS.map(({ id, label }) => ({ id, label })),
    };
  }

  save(selection: Model | null) {
    if (selection === null) this.store.delete(KEY);
    else this.store.set(KEY, selection);
    return this.status();
  }
}
