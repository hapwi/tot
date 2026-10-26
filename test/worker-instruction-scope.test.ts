import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the worker role uses the actual turn runtime workspace, not a missing top-level property", () => {
  const patch = readFileSync(new URL("../vendor/tot-chat/patches/0027-worker-instruction-scope.patch", import.meta.url), "utf8");
  const replacement = patch.split("\n").find(line => line.startsWith("+") && line.includes("totChatAdditionalContext("));
  assert.ok(replacement);
  const expression = replacement.slice(replacement.indexOf("totChatAdditionalContext("));
  // Execute the adapter's actual replacement expression with its real input shape. The old
  // input.cwd silently selected the coordinator because it was undefined, despite the project cwd.
  const workspace = new Function("input", "developerInstructions", "totChatAdditionalContext", `return ${expression};`);
  const select = (_instructions: unknown, cwd: unknown) => cwd;
  assert.equal(workspace({ runtimePolicy: { cwd: "/projects/nicolette" } }, undefined, select), "/projects/nicolette");
  assert.equal(workspace({ runtimePolicy: { cwd: "/tot/chat/workspace" } }, undefined, select), "/tot/chat/workspace");
});
