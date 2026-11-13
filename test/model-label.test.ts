import test from "node:test";
import assert from "node:assert/strict";
import { compactModelLabel } from "../web/src/lib/model-label.ts";

test("composer model names omit the provider already identified by its icon", () => {
  for (const [input, expected] of [
    ["GPT-6.1 Terra", "6.1 Terra"],
    ["GPT-6.1-Sol", "6.1 Sol"],
    ["Claude Opus 5.5", "Opus 5.5"],
    ["Gemini 3 Pro", "3 Pro"],
    ["Grok 4", "4"],
    ["Custom local model", "Custom local model"],
  ])
    assert.equal(compactModelLabel(input), expected);
});
