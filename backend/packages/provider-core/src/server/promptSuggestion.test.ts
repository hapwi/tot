import { assert, it } from "@effect/vitest";
import { wantsPromptSuggestion } from "./ProviderAdapter.ts";

it("offers predictions only after human messages in top-level chats", () => {
  const chat = { lineage: {} };
  const direct = { createdBy: "user", creationSource: "server", totDirectChat: true } as const;
  assert.isTrue(wantsPromptSuggestion({ appThread: chat, message: direct }));
  assert.isTrue(wantsPromptSuggestion({ appThread: chat, message: { createdBy: "user", creationSource: "web" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: chat, message: { createdBy: "user", creationSource: "server" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: chat, message: { ...direct, createdBy: "agent" } }));
  assert.isFalse(wantsPromptSuggestion({ appThread: { lineage: { relationshipToParent: "subagent" } }, message: direct }));
});
