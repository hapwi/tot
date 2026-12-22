import assert from "node:assert/strict";
import test from "node:test";
import { createdGitHubPullRequest } from "../backend/apps/server/src/orchestration-v2/createdGitHubPullRequest.ts";

const url = "https://github.com/Me/App/pull/42";
const receipt = { input: "gh pr create --fill", status: "completed", output: url, exitCode: 0 };

test("a successful worker create links the exact GitHub receipt", () => {
  for (const input of [receipt.input, "/bin/zsh -lc 'git push origin topic && gh pr create --fill'",
    'gh pr create --title "Docs & examples" --body-file - <<\'BODY\'\ngh pr list\nBODY']) {
    assert.deepEqual(createdGitHubPullRequest({ ...receipt, input }),
      { host: "github.com", repository: "me/app", number: 42, url });
  }
});

test("quoted commands, failures and ambiguous output never create links", () => {
  for (const change of [
    { input: 'echo "gh pr create"' }, { input: "gh pr list" }, { input: "gh pr create --dry-run" },
    { input: "gh pr create && gh pr view 42" }, { input: "cat <<EOF\ngh pr create\nEOF" },
    { status: "running" }, { exitCode: 1 }, { outputIndicatesFailure: true },
    { output: "https://github.com/Me/App/issues/42" }, { output: "See " + url },
    { output: url + "\n" + url + "1" }, { output: "https://example.org/Me/App/pull/42" },
  ]) assert.equal(createdGitHubPullRequest({ ...receipt, ...change }), undefined);
});
