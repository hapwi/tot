import test from "node:test";
import assert from "node:assert/strict";
import { workerProgressDescription as describe } from "../backend/apps/server/src/orchestration-v2/workerProgress.ts";

type TurnItem = Parameters<typeof describe>[0];
const step = (fields: Partial<TurnItem>) => describe({ status: "completed", ...fields } as TurnItem)!;
const search = { type: "command_execution", input: 'rg -n "not-found|missing" src' } as const;

test("a plain rg search with exit 1 and recorded empty output has no matches", () => {
  assert.deepEqual(step({ ...search, exitCode: 1, output: "" }), {
    title: "File search", status: "completed", detail: "Exit code 1",
    context: { preview: "rg -n … src", outcome: "no_matches", command: true, inputHidden: true },
  });
  assert.equal(step({ ...search, exitCode: 0, output: "file:123:SECRET_MATCH" }).status, "completed");
  const native = {
    ...search, status: "failed", exitCode: 1, output: "", attemptFailureSource: "codex-completion",
    nativeItemRef: { driver: "codex", nativeId: "rg-1", strength: "strong" },
  } as const;
  assert.equal(step(native as Partial<TurnItem>).context?.outcome, "no_matches");
  assert.equal(step({ ...native, output: "rg: permission denied" } as Partial<TurnItem>).status, "failed");
  assert.deepEqual(step({
    ...search, input: "rg --files -g 'SECRET_GLOB' src", exitCode: 1, output: "",
  }).context, { preview: "rg --files -g … src", outcome: "no_matches", command: true, inputHidden: true });
});

test("ambiguous exit 1, real errors and interruptions preserve their status", () => {
  for (const fields of [
    { ...search, exitCode: 1 },
    { ...search, exitCode: 1, output: "permission denied" },
    { ...search, exitCode: 2, output: "" },
    { ...search, exitCode: 1, output: "", outputIndicatesFailure: true },
    { ...search, exitCode: 1, output: "", status: "failed" },
    { ...search, exitCode: 1, output: "", input: "rg needle . && false" },
    { ...search, exitCode: 1, output: "", input: "rg needle . | false" },
    { ...search, exitCode: 1, output: "", input: 'rg --pre "./hook" needle .' },
    { ...search, exitCode: 1, output: "", input: "rg needle . >/tmp/output" },
    { ...search, exitCode: 1, output: "", input: 'rg "needle"$(false) .' },
    { ...search, exitCode: 1, output: "", input: "./rg needle ." },
    { ...search, exitCode: 1, output: "", input: "git diff --exit-code" },
    { ...search, exitCode: 1, output: "", input: "false" },
  ] as const) {
    const result = step(fields);
    assert.equal(result.status, "failed", JSON.stringify(fields));
    assert.equal(result.context?.outcome, undefined);
  }
  assert.equal(step({ ...search, status: "interrupted", exitCode: 130 }).status, "interrupted");
  assert.equal(step({ ...search, status: "cancelled", toolNonExecutionKind: "declined" }).context?.outcome, "declined");
  assert.equal(step({ ...search, status: "running" }).status, "running");
});

test("previews retain observed commands, known flags and source targets, not arbitrary values", () => {
  const fixtures = [
    ["/bin/bash -lc 'cargo test --locked SECRET_ARGUMENT'", "cargo test --locked …"],
    ['"/bin/bash" -lc "node --test test/worker-progress.test.ts"', "node --test test/worker-progress.test.ts"],
    ["/bin/zsh -lc 'git status --short; node --test test/worker-progress.test.ts'", "git status --short; node --test test/worker-progress.test.ts"],
    ["/bin/bash -lc 'rg -n SECRET_PATTERN src/worker-progress.ts'", "rg -n … src/worker-progress.ts"],
    ["cat /home/fictional-user/work/project/worker.ts", "cat worker.ts"],
    ["cat /home/SECRET_USER/.ssh/work.ts", "cat …"],
    ["cat /home/user/project/credentialDump.ts", "cat …"],
    ["cat ghp_ABC123DEF456ABC123DEF456.ts", "cat …"],
    ["node -e 'fetch(SECRET_BEARER)'", "node -e …"],
    ["node script.ts SECRET_ARBITRARY.md", "node script.ts …"],
    ["node --token SECRET_ARBITRARY.md", "node …"],
    ["curl -H 'Authorization: Bearer SECRET_AUTH' https://name:SECRET_PASSWORD@example.org/?sig=SECRET", "curl …"],
    ["python3 -c \"print('SECRET_SCRIPT')\"", "python3 -c …"],
    ["GITHUB_TOKEN=SECRET_ENV gh auth status", undefined],
    ["SECRET_EXECUTABLE argument", undefined],
  ] as const;
  for (const [input, preview] of fixtures) {
    const result = step({ type: "command_execution", input, output: "SECRET_OUTPUT", title: "SECRET_TITLE" });
    assert.equal(result.context?.preview, preview, input);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/u);
  }
});

test("file and tool context is structural, and provider recovery requires a recorded retry outcome", () => {
  const file = step({
    type: "file_change", fileName: "/workspace/src/worker.ts", additions: 3, deletions: 1,
    diffStr: "SECRET_DIFF",
  });
  assert.deepEqual(file.context, { preview: "worker.ts", detail: "+3 / −1 lines" });
  const read = step({ type: "dynamic_tool", toolName: "Read", input: { file_path: "/workspace/src/worker.ts" }, output: "SECRET_FILE" });
  assert.deepEqual(read.context, { preview: "worker.ts", detail: "Read" });
  const unmatchedGlob = step({ type: "file_search", pattern: "SECRET_QUERY", results: [] });
  assert.equal(unmatchedGlob.context?.outcome, "no_matches");
  assert.equal(step({ type: "file_search", pattern: "SECRET_QUERY" }).context?.outcome, undefined);
  const unknown = step({ type: "dynamic_tool", toolName: "SECRET_TOOL", input: "SECRET_IN", output: "SECRET_OUT" });
  assert.equal(unknown.title, "Tool call");

  const retry = { type: "error", retry: { attempt: 2, maxAttempts: 5, retryDelayMs: null } } as const;
  const recovered = step(retry);
  assert.deepEqual(recovered.context, { outcome: "recovered", detail: "Attempt 2 of 5" });
  assert.equal(step({ ...retry, status: "running" }).context?.outcome, undefined);
  assert.equal(step({ ...retry, status: "failed" }).status, "failed");
  assert.equal(step({ type: "error", status: "failed" }).title, "Provider error");
  assert.doesNotMatch(JSON.stringify([file, read, unmatchedGlob, unknown, recovered]), /SECRET/u);
});
