import test from "node:test";
import assert from "node:assert/strict";
import { allowsOpeningPullRequest } from "../src/chat/pull-request-tools.ts";

test("full-access workers open PRs by default unless the request holds or forbids one", () => {
  for (const request of [
    "Fix the settings dialog spacing.",
    "Clean up the old worktrees and don't create new files in src.",
    "Open a PR once the tests pass.",
  ])
    assert.equal(allowsOpeningPullRequest(request), true, request);
  for (const request of [
    "Fix it but don't open a PR yet.",
    "Do not push anything.",
    "Hold the PR until I review the screenshots.",
    "Keep it local for now.",
  ])
    assert.equal(allowsOpeningPullRequest(request), false, request);
});
