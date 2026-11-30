import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeSessionInstructions } from "../src/chat/session-instructions.ts";

test("native runtime carries Tot policy once while workspace files remain a small compatibility hint", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-single-policy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const policy = "Unique Tot role and request ownership. ".repeat(240);
  const instructionsFile = join(directory, "instructions.txt");
  await writeSessionInstructions({ workspace: directory, instructionsFile }, { text: policy });
  assert.equal(await readFile(instructionsFile, "utf8"), policy);
  const paths = [instructionsFile, join(directory, "AGENTS.md"), join(directory, "CLAUDE.md")];
  const before = await Promise.all(paths.map((path) => stat(path)));
  await writeSessionInstructions({ workspace: directory, instructionsFile }, { text: policy });
  const after = await Promise.all(paths.map((path) => stat(path)));
  assert.deepEqual(
    after.map((file) => [file.ino, file.mtimeMs]),
    before.map((file) => [file.ino, file.mtimeMs]),
    "identical refreshes do not rewrite instruction files",
  );
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const hint = await readFile(join(directory, file), "utf8");
    assert.ok(Buffer.byteLength(hint) < 500);
    assert.ok(!hint.includes(policy));
    assert.match(hint, /permissions, stops and approval gates/);
  }
  await mkdir(join(directory, "apps/server/src"), { recursive: true });
  await writeFile(
    join(directory, "apps/server/src/totChat.ts"),
    await readFile("backend/apps/server/src/totChat.ts", "utf8"),
  );
  const path = join(directory, "apps/server/src/totChat.ts");
  const helper = (await readFile(path, "utf8")).replace(
    'import { contributorSlot, totChatApplicationInstructions } from "@t3tools/provider-core/server/runtimeInstructions";',
    `import { contributorSlot } from ${JSON.stringify(new URL("../backend/packages/shared/src/totProjectGuidance.ts", import.meta.url).href)}; const totChatApplicationInstructions = () => ${JSON.stringify(policy)};`,
  ).replace(
    '"@t3tools/shared/totManagedWorkspace"',
    JSON.stringify(new URL("../backend/packages/shared/src/totManagedWorkspace.ts", import.meta.url).href),
  ).replace(
    '"@t3tools/shared/t3McpToolPresentation"',
    JSON.stringify(new URL("../backend/packages/shared/src/t3McpToolPresentation.ts", import.meta.url).href),
  );
  await writeFile(path, helper);
  const { totChatDeveloperInstructions, totChatAdditionalContext, totChatCoordinatorConfig, totChatShadowedAppConfig } =
    await import(pathToFileURL(path).href);
  assert.deepEqual(totChatShadowedAppConfig([
    { id: "projects", toolSummaries: [{ name: "codex_apps.t3.t3_thread_search" }] },
    { id: "code", toolSummaries: [{ name: "mcp__codex_apps__t3code__t3_project_list" }] },
    { id: "repos", toolSummaries: [{ name: "codex_apps.github.search" }] },
  ]), { "apps.projects.enabled": false, "apps.code.enabled": false });
  const previous = process.env.TOT_CHAT_GATEWAY_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
    else process.env.TOT_CHAT_GATEWAY_URL = previous;
  });
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1/private-test";
  assert.deepEqual(totChatCoordinatorConfig("tot-chat:main"), {
    "features.concurrent_reasoning_summaries": true,
    "features.shell_tool": false,
    "tools.update_plan.enabled": false,
  });
  assert.deepEqual(
    totChatCoordinatorConfig("tot-background:private"),
    totChatCoordinatorConfig("tot-chat:main"),
  );
  assert.deepEqual(totChatCoordinatorConfig("tot-persona:fantasy"), {
    "features.concurrent_reasoning_summaries": true,
  });
  assert.deepEqual(totChatCoordinatorConfig("tot-project-bot:calendar"), {
    ...totChatCoordinatorConfig("tot-chat:main"),
    "features.apps": false, "features.plugins": false, "features.multi_agent": false,
  });
  assert.deepEqual(totChatCoordinatorConfig("thread:delegated-task:research"), {});
  assert.deepEqual(totChatCoordinatorConfig("project-worker"), {});
  const contributor = "thread:delegated-task:command%3Amcp%3Atest%3Adelegate-task%3Atot-team-" + "a".repeat(32);
  assert.deepEqual(totChatCoordinatorConfig(contributor), {
    "features.apps": false, "features.plugins": false, "features.multi_agent": false, "features.shell_tool": false,
  });
  delete process.env.TOT_CHAT_GATEWAY_URL;
  assert.deepEqual(totChatCoordinatorConfig("tot-chat:main"), {});
  const mode = "Upstream collaboration mode instructions";
  assert.equal(totChatDeveloperInstructions(mode), mode);
  assert.equal(totChatDeveloperInstructions(undefined), undefined);
  const entries = Object.values(totChatAdditionalContext(mode)) as { value: string }[];
  assert.equal(entries.map((x) => x.value).join(""), policy);
  assert.ok(entries.every((x) => Buffer.byteLength(x.value) <= 1500));
  assert.ok(
    !entries.some((x) => x.value.includes(mode)),
    "Do not duplicate mode instructions in application context",
  );
});

test("Codex applies native execution policy using both the thread and its workspace", async () => {
  const relative = "apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts";
  assert.match(
    await readFile(join("backend", relative), "utf8"),
    /\.\.\.totChatCoordinatorConfig\(mcpSession\?\.threadId,\s*input\.runtimePolicy\?\.cwd\)/,
  );
});

test("workspace refresh preserves user notes and migrates legacy hints without duplicates", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-workspace-notes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runtime = { workspace: directory, instructionsFile: join(directory, "instructions.txt") };
  const notes = "# My Tot notes\n\nKeep the staging server on port 4200.\n";
  await writeFile(join(directory, "AGENTS.md"), notes);
  await writeSessionInstructions(runtime, { text: "First policy" });
  const initial = await readFile(join(directory, "AGENTS.md"), "utf8");
  assert.ok(initial.endsWith(notes));
  const legacy = initial.slice(
    initial.indexOf("<!-- Generated by Tot."),
    initial.indexOf("<!-- tot:workspace:end -->"),
  );
  await writeFile(join(directory, "CLAUDE.md"), legacy + "\n" + notes);
  await writeFile(join(directory, "AGENTS.md"), "User heading\n" + initial + "\nUser footer\n");
  await writeSessionInstructions(runtime, { text: "New policy" });
  const agents = await readFile(join(directory, "AGENTS.md"), "utf8");
  const claude = await readFile(join(directory, "CLAUDE.md"), "utf8");
  assert.equal(agents, "User heading\n" + initial + "\nUser footer\n");
  assert.ok(claude.endsWith("\n" + notes));
  assert.equal(claude.split("<!-- Generated by Tot.").length, 2);
  assert.equal(await readFile(runtime.instructionsFile, "utf8"), "New policy");
  await writeSessionInstructions(runtime, { text: "New policy" });
  assert.equal(await readFile(join(directory, "CLAUDE.md"), "utf8"), claude);
});

test("incomplete workspace markers preserve the original file", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-workspace-markers-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "AGENTS.md");
  const content = "User notes\n<!-- tot:workspace:start -->\nUnfinished edit\n";
  await writeFile(path, content);
  await assert.rejects(
    writeSessionInstructions(
      { workspace: directory, instructionsFile: join(directory, "instructions.txt") },
      { text: "Policy" },
    ),
    /markers are incomplete/,
  );
  assert.equal(await readFile(path, "utf8"), content);
});

test("overlapping coordinator refreshes keep notes once and clean their temporary files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-workspace-refresh-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runtime = { workspace: directory, instructionsFile: join(directory, "instructions.txt") };
  const notes = "My persistent workspace notes.\n";
  await writeFile(join(directory, "AGENTS.md"), notes);
  await Promise.all(
    Array.from({ length: 4 }, () => writeSessionInstructions(runtime, { text: "Policy" })),
  );
  assert.equal((await readFile(join(directory, "AGENTS.md"), "utf8")).split(notes).length, 2);
  assert.deepEqual((await readdir(directory)).sort(), [
    "AGENTS.md",
    "CLAUDE.md",
    "instructions.txt",
  ]);
});
