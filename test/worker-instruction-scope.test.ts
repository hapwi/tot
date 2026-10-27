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

test("private children sharing Tot's workspace receive an execution role rather than coordinator policy", async t => {
  const { mkdtemp, mkdir, readFile, readdir, writeFile, rm } = await import("node:fs/promises");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "tot-private-role-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const relative = ["packages/provider-core/src/server/runtimeInstructions.ts", "apps/server/src/totChat.ts",
    "apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts", "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts"];
  // totChat.ts is introduced by Tot's patches rather than the archive.
  execFileSync("tar", ["-xzf", "vendor/tot-chat/upstream-source.tar.gz", "-C", dir, ...relative.filter(p => !p.endsWith("/totChat.ts"))]);
  await mkdir(join(dir, "apps/server/src"), { recursive: true });
  for (const name of (await readdir("vendor/tot-chat/patches")).filter(p => p.endsWith(".patch")).sort()) {
    const sections = (await readFile(join("vendor/tot-chat/patches", name), "utf8")).split(/(?=^--- (?:a\/|\/dev\/null))/m);
    const scoped = sections.filter(section => relative.some(p => section.includes(`+++ b/${p}\n`))).join("");
    if (scoped) execFileSync("patch", ["--batch", "--fuzz=0", "--forward", "-p1", "-d", dir], { input: scoped, stdio: "pipe" });
  }
  const file = join(dir, "instructions.txt"), workspace = join(dir, "workspace");
  await mkdir(workspace);
  await writeFile(file, "COORDINATOR_ONLY_POLICY_SENTINEL");
  const oldFile = process.env.TOT_CHAT_INSTRUCTIONS_FILE;
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = file;
  t.after(() => { if (oldFile === undefined) delete process.env.TOT_CHAT_INSTRUCTIONS_FILE; else process.env.TOT_CHAT_INSTRUCTIONS_FILE = oldFile; });
  const runtimePath = join(dir, relative[0]), helperPath = join(dir, relative[1]);
  const helper = (await readFile(helperPath, "utf8")).replace('"@t3tools/provider-core/server/runtimeInstructions"', JSON.stringify(pathToFileURL(runtimePath).href));
  await writeFile(helperPath, helper);
  const { totChatAdditionalContext } = await import(pathToFileURL(helperPath).href);
  const { buildRuntimeInstructions } = await import(pathToFileURL(runtimePath).href);
  const text = (id: string, cwd: string | undefined) => Object.values(totChatAdditionalContext(undefined, cwd, id)).map((v: any) => v.value).join("");
  for (const id of ["tot-chat:main", "tot-background:private"])
    assert.equal(text(id, workspace), "COORDINATOR_ONLY_POLICY_SENTINEL");
  for (const id of ["thread:delegated-task:child", "thread:delegated-task:nested-child"])
    for (const cwd of [workspace, undefined]) {
      const value = text(id, cwd);
      assert.doesNotMatch(value, /COORDINATOR_ONLY_POLICY_SENTINEL/);
      assert.match(value, /private execution worker, not its coordinator/);
      assert.match(value, /Perform the assigned task yourself/);
      assert.match(value, /Do not delegate again unless this assignment explicitly requests it/);
      assert.ok(Buffer.byteLength(value) < 1000);
    }
  assert.match(text("mcp:project", "/projects/example"), /Tot project worker/);
  assert.doesNotMatch(buildRuntimeInstructions({ harness: "Claude Code", workspace, threadId: "thread:delegated-task:claude" }), /COORDINATOR_ONLY_POLICY_SENTINEL/);
  const adapter = await readFile(join(dir, relative[2]), "utf8");
  assert.match(adapter, /totChatAdditionalContext\(developerInstructions, input\.runtimePolicy\.cwd, input\.threadId\)/);
  assert.match(adapter, /nativeThreadId: threadId,\s+threadId: turnInput\.threadId/);
  const claude = await readFile(join(dir, relative[3]), "utf8");
  assert.match(claude, /makeClaudeQueryOptions\(\{\s+threadId: turnInput\.threadId/);
  assert.match(claude, /workspace: input\.cwd, threadId: input\.threadId/);
});
