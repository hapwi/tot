import type { Store } from "../store.ts";

const KEY = "live-voice-model";
export const REALTIME_MODEL = "gpt-realtime-2.1";
const DEFAULT_MODEL = { id: REALTIME_MODEL, label: "GPT-Realtime 2.1" } as const;
const LEGACY_MODEL = "gpt-live-1.1";
type Model = typeof REALTIME_MODEL;
export type VoiceCallConfig = { model: string; transcriptionModel: string };

export function voiceModelSelection(value: unknown): Model | null | undefined {
  if (value === null) return null;
  if (value === LEGACY_MODEL || value === REALTIME_MODEL) return REALTIME_MODEL;
}

function hostModel(env: NodeJS.ProcessEnv) {
  const engine = env.TOT_OPENAI_VOICE_ENGINE?.trim();
  if (engine && engine !== "gpt-live" && engine !== "realtime")
    throw new Error("Remove TOT_OPENAI_VOICE_ENGINE or set it to realtime.");
  const model = env.TOT_OPENAI_VOICE_MODEL?.trim();
  if (!model || model.startsWith("gpt-live-")) return REALTIME_MODEL;
  if (!/^gpt-(?:realtime|4o(?:-mini)?-realtime-preview)(?:-[\w.-]+)?$/.test(model))
    throw new Error("TOT_OPENAI_VOICE_MODEL must name an OpenAI Realtime voice model.");
  return model;
}

export class VoiceSettings {
  private readonly store: Pick<Store, "get" | "set" | "delete">;
  private readonly env: NodeJS.ProcessEnv;

  constructor(store: Pick<Store, "get" | "set" | "delete">, env = process.env) {
    this.store = store;
    this.env = env;
  }

  private selection(): Model | null {
    return voiceModelSelection(this.store.get(KEY)) ?? null;
  }

  callConfig(): VoiceCallConfig {
    return {
      model: this.selection() ?? hostModel(this.env),
      transcriptionModel: this.env.TOT_OPENAI_VOICE_TRANSCRIBE_MODEL?.trim() || "gpt-transcribe",
    };
  }

  status() {
    let effectiveLabel = "Check the host’s voice configuration";
    try {
      const { model } = this.callConfig();
      effectiveLabel = model === REALTIME_MODEL ? DEFAULT_MODEL.label : "Host-configured Realtime model";
    } catch {
      // Leave the selector available even if the host's environment is misconfigured.
    }
    return {
      selection: this.selection(),
      effectiveLabel,
      models: [DEFAULT_MODEL],
    };
  }

  save(selection: Model | null) {
    if (selection === null) this.store.delete(KEY);
    else this.store.set(KEY, selection);
    return this.status();
  }
}
