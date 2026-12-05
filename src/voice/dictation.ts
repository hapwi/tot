import type { Readable } from "node:stream";
import { isRecord } from "../shared/json.ts";

export const DICTATION_TYPE = "application/octet-stream";
const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const MAX_DICTATION_BYTES = BYTES_PER_SECOND * 300;

export const DICTATION_KEY_REQUIRED =
  "Dictation needs an OpenAI API key on your Tot host. Add it in Settings › Providers › Live Voice.";
const DICTATION_UNAVAILABLE = "OpenAI couldn't transcribe the recording. Try again.";

export async function readDictationAudio(input: Readable, limit = MAX_DICTATION_BYTES) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of input.iterator({ destroyOnReturn: false })) {
    const bytes: Buffer = chunk;
    length += bytes.length;
    if (length > limit)
      throw Object.assign(new Error("Dictation can record up to five minutes."), { status: 413 });
    parts.push(bytes);
  }
  if (length < BYTES_PER_SECOND / 10 || length % 2 !== 0)
    throw new Error("The dictation recording is too short or incomplete. Try again.");
  return Buffer.concat(parts, length);
}

export async function transcribeDictation(
  pcm: Buffer,
  key: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<string> {
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(BYTES_PER_SECOND, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);

  const form = new FormData();
  form.set("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
  form.set("model", "gpt-transcribe");
  form.set("response_format", "json");
  const result = await request("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  }).catch((error: unknown) => {
    throw new Error(
      error instanceof Error && error.name === "TimeoutError"
        ? "OpenAI took too long to transcribe the recording. Try again."
        : DICTATION_UNAVAILABLE,
    );
  });
  if (result.status === 401 || result.status === 403)
    throw new Error(
      "The Tot host’s OpenAI key can't use dictation. Check the key and its model access.",
    );
  if (result.status === 429)
    throw new Error(
      "OpenAI's transcription limit was reached. Check the Tot host’s OpenAI account or try again later.",
    );
  if (result.ok) {
    const value: unknown = await result.json().catch(() => null);
    if (isRecord(value) && typeof value.text === "string") return value.text.trim();
  }
  throw new Error(DICTATION_UNAVAILABLE);
}
