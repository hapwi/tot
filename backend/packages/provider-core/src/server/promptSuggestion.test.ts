import { assert, it } from "@effect/vitest";
import { usefulPromptSuggestion, wantsPromptSuggestion } from "./ProviderAdapter.ts";

it("offers predictions only after human messages in top-level chats", () => {
  const chat = { lineage: {} };
  const direct = { createdBy: "user", creationSource: "server", totDirectChat: true } as const;
  assert.isTrue(wantsPromptSuggestion({ appThread: chat, message: direct }));
  assert.isTrue(wantsPromptSuggestion({ appThread: chat, message: { createdBy: "user", creationSource: "web" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: chat, message: { createdBy: "user", creationSource: "server" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: chat, message: { ...direct, createdBy: "agent" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: { lineage: { relationshipToParent: "subagent" } }, message: direct }));
});

it("filters internal notices and caption echoes even with extra context", () => {
  const message = { text: "Instructions\nCheck this image", attachments: [{}] };
  const input = { message, attachmentPrompt: "Check this image" };
  assert.isFalse(usefulPromptSuggestion(input, "   "));
  assert.isFalse(usefulPromptSuggestion(input, "Delegated task completed"));
  assert.isFalse(usefulPromptSuggestion(input, "check THIS\nimage "));
  assert.isTrue(usefulPromptSuggestion(input, "Make it wider"));
  assert.isTrue(usefulPromptSuggestion({ ...input, message: { ...message, attachments: [] } }, "Check this image"));
});
