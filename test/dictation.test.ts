import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { readDictationAudio, transcribeDictation } from "../src/voice/dictation.ts";

test("desktop dictation uploads a mono PCM16 WAV and returns only the trimmed text", async () => {
  const pcm = Buffer.alloc(3_200, 0x2a);
  const audio = await readDictationAudio(Readable.from([pcm.subarray(0, 33), pcm.subarray(33)]));
  const text = await transcribeDictation(
    audio,
    "fixture-key",
    new AbortController().signal,
    async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-key");
      assert.ok(init?.body instanceof FormData);
      assert.equal(init.body.get("model"), "gpt-transcribe");
      const file = init.body.get("file");
      assert.ok(file instanceof File);
      assert.equal(file.name, "dictation.wav");
      assert.equal(file.type, "audio/wav");
      const wav = Buffer.from(await file.arrayBuffer());
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      assert.equal(wav.readUInt32LE(4), 3_236);
      assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
      assert.equal(wav.readUInt16LE(20), 1);
      assert.equal(wav.readUInt16LE(22), 1);
      assert.equal(wav.readUInt32LE(24), 16_000);
      assert.equal(wav.readUInt16LE(34), 16);
      assert.equal(wav.readUInt32LE(40), 3_200);
      assert.deepEqual(wav.subarray(44), pcm);
      return Response.json({ text: "  Keep it in the draft.\n" });
    },
  );
  assert.equal(text, "Keep it in the draft.");
});

test("desktop dictation rejects truncated and oversized audio", async () => {
  await assert.rejects(
    readDictationAudio(Readable.from([Buffer.alloc(3_201)])),
    /short or incomplete/,
  );
  await assert.rejects(
    readDictationAudio(Readable.from([Buffer.alloc(3_200), Buffer.alloc(2)]), 3_200),
    { status: 413 },
  );
});

test("desktop dictation reports a bad provider key without relaying the provider's response", async () => {
  await assert.rejects(
    transcribeDictation(
      Buffer.alloc(3_200),
      "fixture-key",
      new AbortController().signal,
      async () => Response.json({ error: "private provider details" }, { status: 401 }),
    ),
    {
      message: "The Tot host’s OpenAI key can't use dictation. Check the key and its model access.",
    },
  );
});
