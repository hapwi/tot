import { harnessPerformanceEnabled } from "../chat/harness-performance.ts";
import { isRecord } from "../shared/json.ts";

export class LiveVoiceUsage {
  private readonly seen = new Set<string>();

  record(kind: "transcription" | "readback", id: unknown, usage: unknown) {
    if (!harnessPerformanceEnabled() || typeof id !== "string" || !id || !isRecord(usage)) return;
    const input = isRecord(usage.input_token_details) ? usage.input_token_details : {};
    const output = isRecord(usage.output_token_details) ? usage.output_token_details : {};
    const fields = kind === "transcription" && usage.type === "duration"
      ? { audioSeconds: usage.seconds }
      : {
          inputTokens: usage.input_tokens,
          cachedInputTokens: input.cached_tokens,
          inputAudioTokens: input.audio_tokens,
          outputTokens: usage.output_tokens,
          outputAudioTokens: output.audio_tokens,
        };
    const counts = Object.entries(fields).filter(([, value]) =>
      typeof value === "number" && Number.isFinite(value) && value >= 0);
    const key = `${kind}:${id}`;
    if (!counts.length || this.seen.has(key)) return;
    this.seen.add(key);
    console.info(JSON.stringify({ metric: "tot.voice.usage", kind, ...Object.fromEntries(counts) }));
  }
}
