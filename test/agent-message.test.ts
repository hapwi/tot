import test from "node:test";
import assert from "node:assert/strict";
import { isAgentMessage, agentMessageSummary } from "../web/src/lib/chat/agent-message.ts";

test("only messages from another agent fold; human messages and server notifications remain ordinary", () => {
  assert.equal(isAgentMessage({ createdBy: "agent", creationSource: "mcp" }), true);
  assert.equal(isAgentMessage({ createdBy: "agent", creationSource: "provider" }), true);
  assert.equal(isAgentMessage({ createdBy: "agent", creationSource: "server" }), false);
  assert.equal(isAgentMessage({ createdBy: "agent", creationSource: "server", delegatedCompletion: {} }), true);
  assert.equal(isAgentMessage({ createdBy: "user", creationSource: "web" }), false);
  assert.equal(isAgentMessage(null), false);
  assert.equal(
    agentMessageSummary("\n# Review finished\n\nThe full handoff is here."),
    "Review finished",
  );
  assert.equal(
    agentMessageSummary("Intended behavior\nRedesign the trainer app UI\n\nRelevant context"),
    "Redesign the trainer app UI",
  );
});
