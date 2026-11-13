import test from "node:test";
import assert from "node:assert/strict";
import { approvalOptions, approvalTitle } from "../web/src/lib/chat/approval-options.ts";
import type { ChatTurnItem } from "../src/chat/contracts.ts";

const item = (options?: unknown) =>
  ({
    type: "approval_request",
    appName: "Google Calendar",
    options,
  }) as Extract<ChatTurnItem, { type: "approval_request" }>;

test("approval controls retain every provider-supported decision and warning", () => {
  const offered = [
    { decision: "accept", label: "Approve" },
    { decision: "acceptForSession", label: "Allow for this session" },
    {
      decision: "acceptAlways",
      label: "Always allow",
      warning: "Applies to this app's event tools.",
    },
    { decision: "decline", label: "Decline" },
  ];
  assert.deepEqual(approvalOptions(item(offered)), [
    { decision: "accept", label: "Allow once" },
    ...offered.slice(1),
  ]);
});

test("legacy approvals never invent persistent permission support", () => {
  for (const approval of [undefined, item(), item([])]) {
    assert.deepEqual(approvalOptions(approval), [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Decline" },
    ]);
  }
});

test("approval headings identify the app without exposing protocol request kinds", () => {
  assert.equal(approvalTitle(item(), "mcp-elicitation"), "Google Calendar needs your permission");
  assert.equal(approvalTitle(undefined, "mcp-elicitation"), "Permission requested");
});
