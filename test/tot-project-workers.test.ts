import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

test("the backend preserves separate conversation and project-worker roles", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-project-worker-role-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const own = join(directory, "owned");
  await mkdir(join(own, "workspace"), { recursive: true });
  await writeFile(
    join(own, "instructions.txt"),
    "Private Tot conversation identity and request ownership.",
  );
  const previous = process.env.TOT_CHAT_INSTRUCTIONS_FILE;
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = join(own, "instructions.txt");
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_CHAT_INSTRUCTIONS_FILE;
    else process.env.TOT_CHAT_INSTRUCTIONS_FILE = previous;
  });
  const helper = await import(
    pathToFileURL(resolve("backend/packages/provider-core/src/server/runtimeInstructions.ts")).href
  );
  assert.equal(helper.isTotConversationWorkspace(join(own, "workspace")), true);
  assert.equal(helper.isTotConversationWorkspace(join(own, "workspace", "..", "workspace")), true);
  assert.equal(helper.isTotConversationWorkspace(join(directory, "repository")), false);
  assert.equal(helper.isTotConversationWorkspace(join(own, "workspace-copy")), false);
  assert.equal(
    helper.isTotConversationThread("mcp:project-worker", undefined),
    false,
    "Reattached project workers keep native tools",
  );
  assert.equal(helper.isTotConversationThread("tot-chat:conversation", undefined), true);
  assert.equal(helper.isTotConversationThread("tot-background:coordination", undefined), true);
  assert.equal(helper.isTotConversationThread("tot-persona:fantasy", undefined), true);
  const persona = helper.totChatApplicationInstructions(join(own, "workspace"), "tot-persona:fantasy");
  assert.match(persona, /Act As persona/);
  assert.match(persona, /tot_browser_\*/);
  assert.match(persona, /continuing private thread/);
  assert.doesNotMatch(persona, /Private Tot conversation identity|private execution worker/);
  assert.match(
    helper.totChatApplicationInstructions(join(own, "workspace")),
    /Private Tot conversation identity/,
  );
  const project = helper.totChatApplicationInstructions(join(directory, "repository"));
  assert.match(project, /Tot project worker/);
  assert.doesNotMatch(project, /Private Tot conversation identity/);
  assert.match(project, /repository instructions and native permissions/);
  assert.match(project, /never delegate project execution to a separate T3 application/);
});
