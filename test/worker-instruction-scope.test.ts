import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the worker role uses the actual turn runtime workspace, not a missing top-level property", () => {
  const source = readFileSync(
    new URL(
      "../backend/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const expression = source
    .split("\n")
    .find((line) => line.includes("totChatAdditionalContext(developerInstructions"))!
    .trim()
    .replace(/^\? /, "")
    .replace(/,$/, "");
  // Execute the adapter's actual expression with its real input shape. The old
  // input.cwd silently selected the coordinator because it was undefined, despite the project cwd.
  const workspace = new Function(
    "input",
    "developerInstructions",
    "totChatAdditionalContext",
    `return ${expression};`,
  );
  const select = (_instructions: unknown, cwd: unknown) => cwd;
  assert.equal(
    workspace({ runtimePolicy: { cwd: "/projects/nicolette" } }, undefined, select),
    "/projects/nicolette",
  );
  assert.equal(
    workspace({ runtimePolicy: { cwd: "/tot/chat/workspace" } }, undefined, select),
    "/tot/chat/workspace",
  );
});

test("private children sharing Tot's workspace receive an execution role rather than coordinator policy", async (t) => {
  const { mkdtemp, mkdir, readFile, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "tot-private-role-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const relative = [
    "packages/provider-core/src/server/runtimeInstructions.ts",
    "apps/server/src/totChat.ts",
    "apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts",
    "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts",
    "packages/shared/src/totResultCard.ts",
    "packages/shared/src/totProjectGuidance.ts",
    "packages/shared/src/totToolNames.ts",
  ];
  for (const path of relative) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), await readFile(join("backend", path)));
  }
  const file = join(dir, "instructions.txt"),
    workspace = join(dir, "workspace");
  await mkdir(workspace);
  await writeFile(file, "COORDINATOR_ONLY_POLICY_SENTINEL\n\nSaved length default: brief.");
  const inheritedGateway = process.env.TOT_CHAT_GATEWAY_URL;
  delete process.env.TOT_CHAT_GATEWAY_URL;
  t.after(() => {
    if (inheritedGateway !== undefined) process.env.TOT_CHAT_GATEWAY_URL = inheritedGateway;
  });
  const oldFile = process.env.TOT_CHAT_INSTRUCTIONS_FILE;
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = file;
  t.after(() => {
    if (oldFile === undefined) delete process.env.TOT_CHAT_INSTRUCTIONS_FILE;
    else process.env.TOT_CHAT_INSTRUCTIONS_FILE = oldFile;
  });
  const runtimePath = join(dir, relative[0]),
    helperPath = join(dir, relative[1]);
  const helper = (await readFile(helperPath, "utf8")).replace(
    '"@t3tools/provider-core/server/runtimeInstructions"',
    JSON.stringify(pathToFileURL(runtimePath).href),
  ).replace(
    '"@t3tools/shared/t3McpToolPresentation"',
    JSON.stringify(new URL("../backend/packages/shared/src/t3McpToolPresentation.ts", import.meta.url).href),
  );
  await writeFile(helperPath, helper);
  const { totChatAdditionalContext } = await import(pathToFileURL(helperPath).href);
  const { buildRuntimeInstructions } = await import(pathToFileURL(runtimePath).href);
  const text = (id: string, cwd: string | undefined) =>
    Object.values(totChatAdditionalContext(undefined, cwd, id))
      .map((v: any) => v.value)
      .join("");
  const chatVoice = /Use contractions, plain words, and a little warmth/;
  for (const id of ["tot-chat:main", "tot-background:private"]) {
    const value = text(id, workspace);
    assert.match(value, /^COORDINATOR_ONLY_POLICY_SENTINEL\n\n/);
    assert.match(value, /Saved length default: brief/);
    assert.match(value, chatVoice);
    assert.match(value, /without flattery or claiming human feelings/);
    assert.match(value, /The current ask takes precedence over a saved length default/);
    assert.match(value, /put the substantive findings, evidence, and limitations in this chat/);
  }
  const projectBot = text("tot-project-bot:example", "/projects/example");
  assert.match(projectBot, /Launch independent parts of one Git change in parallel with forIntegration:true/);
  assert.match(projectBot, /integrationTaskIds to one worker for conflict resolution, checks and a combined PR/);
  assert.match(projectBot, /Pass through the user’s exact requests and limits on subagents/);
  assert.match(projectBot, chatVoice);
  assert.match(projectBot, /put the substantive findings, evidence, and limitations in this chat/);
  const persona = text("tot-persona:example", workspace);
  assert.match(persona, /You are the user's Act As persona/);
  assert.doesNotMatch(persona, /COORDINATOR_ONLY_POLICY_SENTINEL|Saved length default/);
  // A project bot once reported a public version URL as inaccessible after hosted web search
  // returned nothing and the browser had no device binding; a direct GET answered at once.
  assert.match(projectBot, /empty or failed result means that tool did not read it, not that the site is down/);
  assert.match(projectBot, /direct GET with tot_terminal \(for example curl -fsS <url>\)/);
  assert.match(projectBot, /already-configured deploy CLI/);
  assert.match(projectBot, /Send no credentials, change nothing and never bypass access controls/);
  assert.match(projectBot, /name that route and its actual error or HTTP status, and say which route worked/);
  for (const role of [projectBot, text("mcp:project", "/projects/example"),
    text("thread:delegated-task:child", "/projects/example")]) {
    assert.match(role, /local checkout and dev server/);
    assert.match(role, /development or sandbox targets/);
    assert.match(role, /Other production writes and real transactions require separate approval for the action and target/);
    assert.match(role, /use the project's existing compatible cache and an authorized idle QA device/);
    assert.match(role, /remove only scratch created exclusively for that run/);
    assert.match(role, /Do not clean arbitrary project outputs or installed apps/);
  }
  assert.doesNotMatch(projectBot, /COORDINATOR_ONLY_POLICY_SENTINEL/);
  for (const id of ["thread:delegated-task:child", "thread:delegated-task:nested-child"])
    for (const cwd of [workspace, undefined]) {
      const value = text(id, cwd);
      assert.doesNotMatch(value, /COORDINATOR_ONLY_POLICY_SENTINEL/);
      assert.doesNotMatch(value, chatVoice);
      assert.match(value, /private execution worker, not its coordinator/);
      assert.match(value, /Perform the assigned task yourself/);
      assert.match(value, /Do not delegate again unless this assignment explicitly requests it/);
      assert.match(value, /Continue past partial results until done or blocked/);
      assert.ok(Buffer.byteLength(value) < 1000);
    }
  assert.match(text("mcp:project", "/projects/example"), /Tot project worker/);
  const oldGateway = process.env.TOT_CHAT_GATEWAY_URL;
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4321/chat/mcp";
  try {
    const { t3OrchestrationSystemPrompt } = await import(
      "../backend/packages/provider-core/src/server/orchestrationInstructions.ts"
    );
    for (const id of ["thread:delegated-task:child", "tot-worker:example", "mcp:project"])
      assert.equal(t3OrchestrationSystemPrompt(true, id), undefined);
    assert.match(t3OrchestrationSystemPrompt(true, "tot-project-bot:example")!, /Do not substitute spawn_agent/);
    const worker = text("thread:delegated-task:child", "/projects/example");
    for (const role of [worker, text("mcp:project", "/projects/example")]) {
      assert.match(role, /Do routine or tightly coupled work yourself/);
      assert.match(role, /Use subagents when requested.*zerg it.*materially improves confidence or saves time/);
      assert.match(role, /Respect stricter user, repository, provider and approval limits/);
      assert.match(role, /spawn_agent then wait.*run_in_background:false/);
      assert.match(role, /delegate_task for another provider.*isolation:"worktree"/);
      assert.match(role, /Verify and integrate results before reporting completion/);
      assert.doesNotMatch(role, /Do not delegate again unless/);
    }
    assert.doesNotMatch(text("thread:delegated-task:child", workspace), /spawn_agent/);
    assert.match(worker, /Combined PR inputs stay local/);
    assert.match(worker, /Merging into the default branch needs the user's explicit approval/);
    assert.match(worker, /Use your Tot browser tab for requested browser work/);
    assert.match(worker, /Check status before opening, keep the exact tab and use fresh accessibility refs/);
    assert.match(worker, /Attach requested views with tot_browser_screenshot and confirm delivery/);
  } finally {
    if (oldGateway === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
    else process.env.TOT_CHAT_GATEWAY_URL = oldGateway;
  }
  assert.doesNotMatch(
    buildRuntimeInstructions({
      harness: "Claude Code",
      workspace,
      threadId: "thread:delegated-task:claude",
    }),
    /COORDINATOR_ONLY_POLICY_SENTINEL/,
  );
  const adapter = await readFile(join(dir, relative[2]), "utf8");
  assert.match(
    adapter,
    /totChatAdditionalContext\(developerInstructions, input\.runtimePolicy\.cwd, input\.threadId\)/,
  );
  assert.match(adapter, /nativeThreadId: threadId,\s+threadId: turnInput\.threadId/);
  const claude = await readFile(join(dir, relative[3]), "utf8");
  assert.match(claude, /makeClaudeQueryOptions\(\{\s+threadId: turnInput\.threadId/);
  assert.match(
    claude,
    /workspace: input\.cwd,\s+\.\.\.\(input\.threadId === undefined \? \{\} : \{ threadId: input\.threadId \}\)/,
  );
});

test("only Tot-owned project handoffs opt into selective delegation", async () => {
  const { workerWorkflowContext } = await import("../src/hapstack-context.ts");
  const handoff = (owned: boolean) =>
    workerWorkflowContext("Investigate", { enabled: false }, undefined, owned);
  assert.match(handoff(true), /Use subagents when requested.*independent investigation/);
  assert.doesNotMatch(handoff(true), /Delegate only when the user requests it/);
  assert.match(handoff(false), /Delegate only when the user requests it/);
});
