import test from "node:test";
import assert from "node:assert/strict";
import { imageGenerationState, activeImageGenerations } from "../../Panels/model/image-generation.ts";
test("image progress recognizes native tool identity, never prose, titles or shell guesses", () => {
  for (const toolName of [
    "image_gen.imagegen",
    "image_gen",
    "image_edit",
    "image_generate",
    "image_generation",
    "image_gen__imagegen",
    "mcp__image_gen__imagegen",
  ])
    assert.deepEqual(imageGenerationState({ type: "dynamic_tool", toolName, status: "running" }), {
      status: "running",
    });
  for (const item of [
    {
      type: "assistant_message",
      toolName: "image_gen.imagegen",
      status: "running",
      text: "Generating an image",
    },
    {
      type: "command_execution",
      toolName: "image_gen.imagegen",
      status: "running",
      input: "image_gen.imagegen()",
    },
    ...[
      "image_search",
      "open_image",
      "html_render",
      "not_image_gen",
      "untrusted.image_gen.imagegen",
      "image_gen.imagegen extra",
      null,
    ].map((toolName) => ({
      type: "dynamic_tool",
      toolName,
      status: "running",
      title: "Creating image",
      input: { prompt: "image_gen.imagegen" },
    })),
  ])
    assert.equal(imageGenerationState(item), null);
});

test("one image operation follows exact lifecycle statuses without exposing private tool fields", () => {
  for (const [native, status] of [
    ["idle", "pending"],
    ["pending", "pending"],
    ["waiting", "pending"],
    ["running", "running"],
    ["completed", "completed"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["interrupted", "cancelled"],
  ]) {
    const item = {
      id: "image",
      type: "dynamic_tool",
      toolName: "image_gen.imagegen",
      status: native,
      input: { prompt: "PRIVATE PROMPT" },
      output: "PRIVATE OUTPUT",
    };
    assert.deepEqual(imageGenerationState(item), { status });
    assert.doesNotMatch(JSON.stringify(imageGenerationState(item)), /PRIVATE/);
  }
  assert.equal(
    imageGenerationState({ type: "dynamic_tool", toolName: "image_gen.imagegen", status: "maybe" }),
    null,
  );
});
