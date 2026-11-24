import assert from "node:assert/strict";
import test from "node:test";
import { VoiceInputTurns, voiceResponse } from "../web/src/lib/chat/live-voice.ts";

test("committed voice turns wait for final transcripts and preserve order across failures and replay", () => {
  const turns = new VoiceInputTurns();
  for (const id of ["first", "failed", "third", "third"]) turns.commit(id);
  assert.deepEqual(turns.finish("third", "After that 😀"), []);
  assert.deepEqual(turns.finish("failed", ""), []);
  assert.deepEqual(turns.finish("first", "First question"), ["First question", "After that 😀"]);
  assert.deepEqual(turns.finish("third", "replayed"), undefined);
  turns.commit("third");
  assert.deepEqual(turns.finish("third", "replayed again"), undefined);
});

test("voice playback takes its text from Tot and sends it as out-of-band audio", () => {
  const payload = voiceResponse("Here is the update. https://example.com/\n\n" + "😀".repeat(501));
  assert.equal(payload.type, "response.create");
  assert.equal(payload.response.conversation, "none");
  assert.deepEqual(payload.response.output_modalities, ["audio"]);
  const spoken = payload.response.input[0].content[0].text;
  assert.match(spoken, /^Here is the update/);
  assert.doesNotMatch(spoken, /https|�/);
  assert.ok(Array.from(spoken).length <= 500);
});
