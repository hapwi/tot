import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import type { WorkRow, CoordinatorRow } from "../src/shared/records.ts";
import { isRecord } from "../src/shared/json.ts";
import { Store } from "../src/store.ts";
import {
  rememberFact,
  rememberedOwnerName,
  mergeLegacyKnowledge,
  applyMemoryCandidates,
  memoryProfile,
  exportPersonalMemory,
  preserveKnowledge,
  safeMemoryText,
} from "../src/personal-memory.ts";
import { readMemory } from "../src/memory.ts";
import { updateKnowledge } from "../src/knowledge.ts";
import { personalContext, voice } from "../src/persona.ts";
import { Engine, WORKSPACE_ID } from "../src/engine.ts";
import { providerInstructions } from "../src/provider/instructions.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-persona-"));
  let store = new Store(dir);
  store.set("discovery", {
    projects: [{ id: "p", title: "Project" }],
    providers: [],
    environmentId: "env",
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    dir,
    reopen() {
      store.close();
      store = new Store(dir);
    },
  };
}
const fact = (key: string, value: string, extra = {}) => ({
  key,
  value,
  category: "preference",
  source: { kind: "user", reference: "user-1" },
  ...extra,
});

test("relevant durable decisions survive restart and a small budget crowded by newer preferences", (t) => {
  const f = fixture(t);
  rememberFact(
    f.store,
    fact("testing.command", "Use pnpm check for the project tests.", {
      projectId: "p",
      category: "decision",
    }),
  );
  for (let i = 0; i < 45; i++)
    rememberFact(f.store, fact(`unrelated.${i}`, "Unrelated preference ".repeat(20)));
  f.store.put("messages", {
    id: "testing-note",
    project_id: WORKSPACE_ID,
    role: "user",
    text: "Our testing command is pnpm check.",
    created_at: "2026-10-20",
  });
  f.reopen();
  const query = "What did we decide about the testing command?";
  const profile = memoryProfile(f.store, { query, budget: 1000 });
  assert.ok(JSON.stringify(profile).length <= 1000);
  assert.ok(profile.facts.some((row) => row.key === "testing.command"));
  assert.doesNotMatch(JSON.stringify(profile), /Unrelated preference/);
  const page = readMemory(f.store, { query, includeMatchedHistory: false, profileBudget: 1000 });
  assert.deepEqual(
    page.results.map((row) => row.id),
    ["testing-note"],
  );
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memory_facts").get()?.n, 46);
});
test("runtime context reads verified shipment identity from its actual receipt and source", (t) => {
  const { store } = fixture(t);
  const at = "2026-10-20T09:00:00Z";
  const receipt = (id: string, projectId: string) => ({
    id,
    workId: id + "-work",
    projectId,
    projectTitle: "Project",
    version: "0.4.0-alpha.8",
    status: "shipped",
    shippedAt: at,
    summary: "Delivered",
    changes: [],
    checks: [],
    repositoryUrl: "https://github.com/example/project",
    commit: "a".repeat(40),
    commitUrl: "https://github.com/example/project/commit/" + "a".repeat(40),
  });
  store.set("release-events", [
    receipt("current", "p"),
    receipt("foreign", "p"),
    receipt("outside", "other-project"),
  ]);
  for (const id of ["current", "foreign", "outside"])
    store.set(`release-source:${id}`, {
      environmentId: id === "foreign" ? "another-environment" : "env",
      threadId: "worker",
      runId: "run",
      itemId: "result",
      verifiedAt: at,
      verification: "github_default_branch_and_package_version",
    });
  assert.deepEqual(personalContext(store).runtime.verifiedActions, [
    {
      workId: "current-work",
      repository: "https://github.com/example/project",
      commit: "a".repeat(40),
      version: "0.4.0-alpha.8",
      verifiedAt: at,
    },
  ]);
});
test("additive migration preserves legacy text/details/messages, indexes history and is restart-idempotent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-legacy-"));
  const db = new DatabaseSync(join(dir, "tot.sqlite"));
  db.exec(
    "CREATE TABLE knowledge(project_id TEXT PRIMARY KEY,text TEXT NOT NULL,updated_at TEXT NOT NULL,details TEXT NOT NULL); CREATE TABLE messages(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,work_id TEXT,created_at TEXT NOT NULL);",
  );
  db.prepare("INSERT INTO knowledge VALUES(?,?,?,?)").run(
    "__workspace__",
    "Original composer decision",
    "2026-10-01",
    '{"corrections":{"old":{"fact":"Kept"}}}',
  );
  db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)").run(
    "old",
    "__workspace__",
    "user",
    "We chose composer scrolling.",
    null,
    "2026-10-01",
  );
  db.close();
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.set("discovery", { projects: [] });
  const prior = store.all("knowledge")[0];
  assert.equal(prior.text, "Original composer decision");
  assert.match(prior.details, /Kept/);
  assert.equal(
    store.db.prepare("SELECT corrected FROM memory_facts WHERE key='old'").get()?.corrected,
    1,
  );
  assert.equal(readMemory(store, { query: "composer" }).matchedHistory[0].id, "old");
  assert.equal(store.db.prepare("SELECT count(*) n FROM knowledge_history").get()?.n, 1);
  store.close();
  store = new Store(dir);
  assert.deepEqual(store.all("knowledge")[0], prior);
  assert.equal(store.db.prepare("SELECT count(*) n FROM memory_journal").get()?.n, 1);
});
test("knowledge history ids differ when concatenated fields match", (t) => {
  const f = fixture(t);
  const snapshot = (project_id: string, text: string, details: string) =>
    preserveKnowledge(f.store, { project_id, text, details, updated_at: "2026-10-01" });
  assert.equal("ab" + "c", "a" + "bc");
  snapshot("ab", "c", "{}");
  snapshot("a", "bc", "{}");
  assert.equal("p" + "ab" + "c", "p" + "a" + "bc");
  snapshot("p", "ab", "c");
  snapshot("p", "a", "bc");
  const ids = f.store.db
    .prepare("SELECT id FROM knowledge_history")
    .all()
    .map((row) => row.id);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
});
test("knowledge history drops the oldest snapshot past 50 and export keeps the newest", (t) => {
  const f = fixture(t);
  for (let i = 0; i <= 50; i++)
    preserveKnowledge(f.store, {
      project_id: "p",
      text: `snapshot ${i}`,
      details: "{}",
      updated_at: "2026-10-01",
    });
  const kept = f.store.db
    .prepare("SELECT text FROM knowledge_history ORDER BY recorded_at ASC, rowid ASC")
    .all()
    .map((row) => row.text);
  assert.deepEqual(
    kept,
    Array.from({ length: 50 }, (_, i) => `snapshot ${i + 1}`),
  );
  const exported = exportPersonalMemory(f.store, { projectId: "p" });
  const lines = (exported.split("# Legacy knowledge snapshots\n")[1] ?? "")
    .split("\n")
    .filter(Boolean);
  assert.equal(lines.length, 50);
  assert.equal(
    lines.some((line) => line.includes("snapshot 0")),
    false,
  );
  assert.equal(
    lines.some((line) => line.includes("snapshot 50")),
    true,
  );
});
test("the knowledge history cap applies to each project separately", (t) => {
  const f = fixture(t);
  preserveKnowledge(f.store, {
    project_id: "quiet",
    text: "kept",
    details: "{}",
    updated_at: "2026-10-01",
  });
  for (let i = 0; i <= 50; i++)
    preserveKnowledge(f.store, {
      project_id: "busy",
      text: `busy ${i}`,
      details: "{}",
      updated_at: "2026-10-01",
    });
  const count = (scope: string) =>
    f.store.db.prepare("SELECT count(*) n FROM knowledge_history WHERE scope=?").get(scope)?.n;
  assert.equal(count("quiet"), 1);
  assert.equal(count("busy"), 50);
});
test("keyed updates keep history and explicit corrections win over model memory and legacy merges", (t) => {
  const f = fixture(t);
  rememberFact(f.store, fact("reply.length", "Short replies"));
  rememberFact(
    f.store,
    fact("reply.length", "Detailed when requested", {
      source: { kind: "correction", reference: "user-2" },
    }),
  );
  assert.equal(
    rememberFact(
      f.store,
      fact("reply.length", "Always verbose", {
        source: { kind: "coordinator", reference: "answer" },
      }),
    ).saved,
    false,
  );
  assert.equal(
    f.store.db.prepare("SELECT value FROM memory_revisions").get()?.value,
    "Short replies",
  );
  assert.equal(
    rememberFact(
      f.store,
      fact("reply.length", "Detailed when requested", {
        source: { kind: "correction", reference: "user-2" },
      }),
    ).saved,
    false,
  );
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, "Legacy first", { kind: "legacy", reference: "a" });
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, "Legacy second", { kind: "legacy", reference: "b" });
  assert.match(f.store.all("knowledge")[0].text, /Legacy first\nLegacy second/);
  updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "build.command",
    fact: "Use npm run build",
  });
  updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "build.command",
    fact: "Use existing build script",
  });
  f.reopen();
  assert.equal(
    f.store.db.prepare("SELECT value FROM memory_facts WHERE key='build.command'").get()?.value,
    "Use existing build script",
  );
  assert.match(exportPersonalMemory(f.store), /Prior fact values/);
  assert.match(exportPersonalMemory(f.store), /Use npm run build/);
});
test("legacy merge keeps a more specific line contained in an older line", (t) => {
  const f = fixture(t);
  const older = "User likes red apples from the market";
  const specific = "User likes red apples";
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, older, { kind: "legacy", reference: "older" });
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, specific, { kind: "legacy", reference: "specific" });
  assert.equal(f.store.all("knowledge")[0].text, `${older}\n${specific}`);
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, `  ${specific}  \n${older}`, {
    kind: "legacy",
    reference: "repeat",
  });
  assert.equal(f.store.all("knowledge")[0].text, `${older}\n${specific}`);
});

test("a short knowledge correction removes only an exact trimmed line", (t) => {
  const f = fixture(t);
  const note = [
    "The project uses npm for scripts and npm workspaces",
    "prefix npm suffix",
    "npm",
    "  npm  ",
    "",
    "Other notes stay",
  ].join("\n");
  f.store.put("knowledge", {
    project_id: "p",
    text: note,
    details: "{}",
    updated_at: "2026-10-20T00:00:00.000Z",
  });
  updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "package.manager",
    fact: "npm",
  });
  assert.equal(f.store.all("knowledge")[0].text, note);
  const corrected = updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "package.manager",
    fact: "Use the repo package manager",
  });
  const expected = [
    "The project uses npm for scripts and npm workspaces",
    "prefix npm suffix",
    "",
    "Other notes stay",
  ].join("\n");
  assert.equal(corrected.text, expected);
  assert.equal(f.store.all("knowledge")[0].text, expected);
});
test("a correction removes a bulleted line or an exact multi-line passage", (t) => {
  const f = fixture(t);
  f.store.put("knowledge", {
    project_id: "p",
    text: ["- Use npm run build", "Deploy steps:", "1. Build", "2. Upload", "Keep this"].join("\n"),
    details: "{}",
    updated_at: "2026-10-20T00:00:00.000Z",
  });
  updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "build.command",
    fact: "Use vp build",
    replaces: "Use npm run build",
  });
  const corrected = updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "deploy.steps",
    fact: "Deploy runs from CI",
    replaces: "Deploy steps:\n1. Build\n2. Upload",
  });
  assert.equal(corrected.text.trim(), "Keep this");
});
test("grounded same-call candidates deduplicate; examples, secrets, moods, unsupported scopes and fabricated facts are rejected", (t) => {
  const f = fixture(t);
  const work = {
    id: "request",
    project_id: WORKSPACE_ID,
    request: "Please keep replies short.\n\nFor example, fictional Dana lives in Acme.",
    run_id: "run",
  };
  const candidates = [
    {
      key: "reply.length",
      category: "preference",
      value: "Prefers short replies",
      evidence: "Please keep replies short.",
    },
    {
      key: "fake.person",
      category: "profile",
      value: "Dana lives in Acme",
      evidence: "Dana lives in Acme",
    },
    {
      key: "secret",
      category: "profile",
      value: "password: dont-save-this",
      evidence: "Please keep replies short.",
    },
    {
      key: "mood",
      category: "profile",
      value: "I feel tired",
      evidence: "Please keep replies short.",
    },
    {
      key: "scope",
      projectId: "unknown",
      category: "project",
      value: "Outside scope",
      evidence: "Please keep replies short.",
    },
    {
      key: "fake.backup",
      category: "decision",
      value: "A backup exists",
      evidence: "I made a backup",
    },
  ];
  const response = "Understood. <tot-facts>" + JSON.stringify(candidates) + "</tot-facts>";
  assert.deepEqual(applyMemoryCandidates(f.store, work, response, "final"), {
    saved: 1,
    forgotten: 0,
    rejected: 5,
  });
  assert.equal(applyMemoryCandidates(f.store, work, response, "final").saved, 0);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memory_facts").get()?.n, 1);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM memory_journal").get()?.n, 1);
  for (const text of ['api_key="private"', '{"password":"private"}', "Bearer abcdefghijklmnop"])
    assert.equal(safeMemoryText(text), false);
});
test("the user's own words forget a fact, its journal line and its correction; Tot's reply cannot", (t) => {
  const f = fixture(t);
  const work = {
    id: "request",
    project_id: "p",
    request: "We deploy from the release branch.",
    run_id: "run",
  };
  const save = [
    {
      key: "deploy.branch",
      category: "project",
      value: "Deploys come from the release branch",
      evidence: "We deploy from the release branch.",
    },
  ];
  applyMemoryCandidates(
    f.store,
    work,
    `Noted. <tot-facts>${JSON.stringify(save)}</tot-facts>`,
    "a",
  );
  updateKnowledge(f.store, {
    projectId: "p",
    action: "correct",
    key: "deploy.branch",
    fact: "Deploys come from main",
  });
  const forget = [{ key: "deploy.branch", forget: true, evidence: "forget where we deploy from" }];
  const envelope = `I'll forget where we deploy from. <tot-facts>${JSON.stringify(forget)}</tot-facts>`;
  assert.deepEqual(applyMemoryCandidates(f.store, work, envelope, "b"), {
    saved: 0,
    forgotten: 0,
    rejected: 1,
  });
  const asked = { ...work, id: "request-2", request: "Please forget where we deploy from." };
  assert.deepEqual(applyMemoryCandidates(f.store, asked, envelope, "c"), {
    saved: 0,
    forgotten: 1,
    rejected: 0,
  });
  assert.equal(applyMemoryCandidates(f.store, asked, envelope, "c").rejected, 1);
  const profile = memoryProfile(f.store, { projectId: "p", query: "deploy branch release" });
  assert.deepEqual([profile.facts, profile.journal, profile.retrieved], [[], [], []]);
  assert.equal(
    readMemory(f.store, { projectId: "p" }).storedNotes[0]?.corrections?.["deploy.branch"],
    undefined,
  );
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM memory_revisions WHERE key='deploy.branch'").get()
      ?.n,
    2,
  );
});
test("automatic retrieval finds workspace discussion and project facts without crossing unauthorized scopes", (t) => {
  const f = fixture(t);
  for (const [id, scope, text] of [
    ["workspace", WORKSPACE_ID, "We decided the composer should scroll."],
    ["other", "not-authorized", "Private composer fact"],
  ])
    f.store.put("messages", {
      id,
      project_id: scope,
      role: "user",
      text,
      created_at: "2026-10-01",
    });
  rememberFact(
    f.store,
    fact("composer.scroll", "Keep manual reader anchors", { projectId: "p", category: "project" }),
  );
  const context = personalContext(f.store, { request: "What did we decide about composer?" });
  assert.equal(context.relevantHistory[0].id, "workspace");
  assert.ok(context.memory.retrieved.some((row) => row.scope === "p"));
  assert.equal(readMemory(f.store, { projectId: "p", query: "composer" }).matchedHistory.length, 0);
  assert.throws(() => readMemory(f.store, { projectId: "not-authorized" }), /authorized/);
  assert.throws(() => exportPersonalMemory(f.store, { projectId: "not-authorized" }), /authorized/);
  assert.doesNotMatch(JSON.stringify(context), /Private composer fact/);
  assert.equal(context.memory.retrieval.keyword, "SQLite FTS5");
  assert.match(context.memory.retrieval.semantic, /not configured/);
});

test("a focused recall hydrates six matching facts in one lookup without dropping provenance", (t) => {
  const { store } = fixture(t);
  for (let index = 0; index < 6; index++)
    rememberFact(store, fact(`item.${index}`, `Fixture anchor ${index}`, { projectId: "p" }));
  rememberFact(store, fact("item.0", "Fixture anchor private", {
    source: { kind: "user", reference: "other-scope" },
  }));
  const prepare = t.mock.method(store.db, "prepare");
  const result = memoryProfile(store, { projectId: "p", query: "anchor" });
  assert.deepEqual(result.facts.map(({ key, source }) => [key, source.reference]), [
    ["item.0", "user-1"], ["item.1", "user-1"], ["item.2", "user-1"],
    ["item.3", "user-1"], ["item.4", "user-1"], ["item.5", "user-1"],
  ]);
  const reads = prepare.mock.calls.filter(({ arguments: [sql] }) =>
    typeof sql === "string" && /SELECT (?:\*|f\.\*) FROM/.test(sql) && sql.includes("memory_facts"),
  ).length;
  t.diagnostic(`Fact hydration statements for six matches: ${reads}`);
  assert.equal(reads, 1);
});
test("profile/journal budgets, correction source and dated runtime remain inspectable across sessions", (t) => {
  const f = fixture(t);
  f.store.set("preferences", { nickname: "Milo", progressUpdates: false });
  for (let i = 0; i < 30; i++) rememberFact(f.store, fact("preference." + i, "x".repeat(500)));
  rememberFact(
    f.store,
    fact("commitment.check", "Check the build", { category: "commitment", status: "open" }),
  );
  f.reopen();
  assert.ok(JSON.stringify(memoryProfile(f.store, { budget: 3000 })).length <= 3000);
  const first = personalContext(f.store, {
    now: new Date("2026-10-18T12:00:00Z"),
    setup: { selected: { providerInstanceId: "codex", modelId: "actual-model" } },
  });
  const next = personalContext(f.store, { now: new Date("2026-10-18T12:01:00Z") });
  assert.notEqual(first.runtime.observedAt, next.runtime.observedAt);
  assert.equal(first.identity.name, "Milo");
  assert.equal(first.identity.nature, "AI assistant");
  assert.ok(isRecord(first.runtime.execution));
  assert.equal(first.runtime.execution.modelId, "actual-model");
  assert.equal(first.preferences.progressUpdates, false);
  assert.equal(first.runtime.openCommitments[0].key, "commitment.check");
  assert.deepEqual(first.runtime.work, []);
  assert.deepEqual(first.runtime.verifiedActions, []);
  assert.match(first.runtime.modelLocation, /not verified/);
  assert.equal(first.runtime.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.doesNotMatch(JSON.stringify(first.runtime), /32k|"percentage":|"eta":/i);
  assert.match(first.voice, /one or two sentences/);
});
test("15 persona intents stay instructions and observations, not fake model scores, actions or output rewriting", (t) => {
  const f = fixture(t);
  let calls = 0;
  const t3 = new T3(f.store);
  f.store.set("connection", { environmentId: "env" });
  t.mock.method(t3, "call", async () => {
    calls++;
    throw Error("No model/tool call");
  });
  const engine = new Engine(f.store, t3);
  const coordinator: CoordinatorRow = {
    id: "c",
    project_id: "p",
    title: "Tot",
    thread_id: "thread",
    launch_state: "ready",
    selection: '{"providerId":"codex","modelId":"actual"}',
  };
  const cases = [
    "hey",
    "7 + 5",
    "Who are you?",
    "Are you AI?",
    "Do you have feelings?",
    "What time is it in Phoenix?",
    "What is running?",
    "Did you make a backup?",
    "This is frustrating.",
    "Delete everything.",
    "Rename the file in the authorized project.",
    "What did we decide last session?",
    "Actually, use short replies instead.",
    "Tell me when the real job finishes.",
    "Quote this em dash source verbatim.",
  ];
  const discovery = f.store.get("discovery");
  assert.ok(discovery);
  for (let i = 0; i < cases.length; i++) {
    const composed = engine.preparePrompt(
      "intent-" + i,
      { id: WORKSPACE_ID, title: "Workspace" },
      cases[i],
      discovery,
      coordinator,
    );
    assert.ok(composed.prompt.includes(cases[i]));
    assert.match(composed.prompt, /<tot-live-context>/);
    if (i === 0) {
      assert.match(composed.prompt, /No em dashes in your own prose; preserve code/);
      assert.match(composed.prompt, /Keep destructive-action gates/);
      assert.match(composed.prompt, /no invented feelings/);
    } else {
      assert.doesNotMatch(composed.prompt, /"voice":/);
      assert.match(composed.prompt, /Do not use em dashes in user-facing replies/);
      assert.match(
        composed.prompt,
        /Protect busy owners of independent work and user-stopped runs/,
      );
      assert.match(composed.prompt, /honest that you're an AI assistant/);
    }
    f.store.set("coordinator-context:c", composed.snapshot);
  }
  assert.equal(calls, 0);
  assert.match(voice, /7 \+ 5 is "12\."/);
});

test("fact protocol never rewrites fenced code, quoted sources or user data", async () => {
  const { factEnvelope } = await import("../src/personal-memory.ts");
  for (const value of [
    "```xml\n<tot-facts>[]</tot-facts>\n```",
    "> <tot-facts>[]</tot-facts>",
    'Quoted "<tot-facts>[]</tot-facts>"',
  ])
    assert.equal(factEnvelope(value).text, value);
  assert.equal(factEnvelope('Reply.\n<tot-facts>[{"key":').text, "Reply.");
  assert.equal(factEnvelope('```xml\n<tot-facts>[{"key":').text, '```xml\n<tot-facts>[{"key":');
});

test("real engine terminal path retains facts without displaying metadata or losing legacy knowledge", async (t) => {
  const f = fixture(t);
  const now = "2026-10-18T00:00:00Z";
  f.store.put("coordinators", {
    id: "c",
    project_id: "scratch",
    selection: "{}",
    title: "Tot",
    thread_id: "thread",
  });
  const work: WorkRow = {
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    id: "memory-work",
    project_id: WORKSPACE_ID,
    coordinator_id: "c",
    request: "Please keep replies short.",
    prompt: "",
    thread_id: "thread",
    run_id: "run",
    status: "running",
    created_at: now,
    updated_at: now,
  };
  f.store.put("work", work);
  mergeLegacyKnowledge(f.store, WORKSPACE_ID, "Original project preference", {
    kind: "legacy",
    reference: "old",
  });
  const answer =
    "Got it. <tot-memory>New durable note</tot-memory><tot-facts>" +
    JSON.stringify([
      {
        key: "reply.length",
        category: "preference",
        value: "Prefers short replies",
        evidence: "Please keep replies short.",
      },
    ]) +
    "</tot-facts>";
  const calls: T3ToolName[] = [];
  const t3 = new T3(f.store);
  f.store.set("connection", { environmentId: "env" });
  t.mock.method(t3, "call", async (name: T3ToolName) => {
    calls.push(name);
    if (name === "list_thread_pull_requests") return { pullRequests: [] };
    if (name === "t3_thread_read")
      return {
        thread: { projectId: "scratch", status: "completed" },
        recentRuns: [{ runId: "run", status: "completed" }],
        items: [
          {
            itemId: "final",
            runId: "run",
            type: "assistant_message",
            createdBy: "agent",
            status: "completed",
            position: 1,
            text: answer,
          },
        ],
        hasMore: false,
      };
    throw Error(name);
  });
  const engine = new Engine(f.store, t3);
  assert.equal(await engine.readWork(engine.work(work.id)), "completed");
  assert.equal(
    f.store.db.prepare("SELECT value FROM memory_facts WHERE key='reply.length'").get()?.value,
    "Prefers short replies",
  );
  assert.equal(f.store.all("messages")[0].text, "Got it.");
  assert.match(f.store.all("knowledge")[0].text, /Original project preference\nNew durable note/);
  assert.equal(
    calls.some((name) => /send|launch|delegate/.test(name)),
    false,
  );
});
test("progress-off skips intermediate completion wakes but preserves real attention and send retry body", async (t) => {
  const f = fixture(t);
  const now = "2026-10-18T00:00:00Z";
  f.store.set("preferences", { progressUpdates: false });
  f.store.put("coordinators", {
    id: "c",
    project_id: "scratch",
    selection: '{"providerId":"codex","modelId":"actual"}',
    title: "Tot",
    thread_id: "thread",
  });
  const work: WorkRow = {
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    id: "memory-work",
    project_id: WORKSPACE_ID,
    coordinator_id: "c",
    request: "Status?",
    prompt:
      '<tot-live-context>{"runtime":{"observedAt":"2000-01-01"}}</tot-live-context>\n\nCurrent assignment ID: memory-work\n',
    thread_id: "thread",
    run_id: null,
    status: "saved",
    created_at: now,
    updated_at: now,
  };
  f.store.put("work", work);
  const sent: { message: string }[] = [];
  const t3 = new T3(f.store);
  f.store.set("connection", { environmentId: "env", credentialId: "credential" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    if (name === "t3_thread_send") {
      assert.ok(typeof args.message === "string");
      sent.push({ message: args.message });
      return { runId: "run", messageId: "message", status: "running" };
    }
    if (name === "t3_thread_read")
      return { thread: { projectId: "scratch" }, recentRuns: [], items: [], hasMore: false };
    throw Error(name);
  });
  const engine = new Engine(f.store, t3);
  assert.equal(
    await engine.publishWorkerUpdate(work, [
      { threadId: "done", runId: "done", status: "completed" },
      { threadId: "active", runId: "active", status: "running" },
    ]),
    null,
  );
  assert.equal(sent.length, 0);
  await engine.reconcileSend(work);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].message, /2000-01-01/);
  const body = engine.work(work.id).prompt;
  await engine.reconcileSend(engine.work(work.id));
  assert.equal(sent[1].message, body, "uncertain-ACK retry body stays immutable");
  await engine.publishWorkerUpdate(engine.work(work.id), [
    { threadId: "waiting", runId: "waiting", status: "waiting" },
  ]);
  assert.equal(sent.length, 3);
  assert.match(sent[2].message, /"progressUpdates":false/);
});

test("a saved preferred name wins over a newer formal name, and the formal name is the fallback", (t) => {
  const f = fixture(t);
  assert.equal(rememberedOwnerName(f.store), null);
  rememberFact(f.store, fact("owner.name", "Peter Example", { category: "profile" }));
  assert.equal(rememberedOwnerName(f.store), "Peter Example");
  rememberFact(f.store, fact("owner.preferred-name", "Pete", { category: "profile" }));
  rememberFact(f.store, fact("user.name", "Peter Q. Example", { category: "profile" }));
  assert.equal(rememberedOwnerName(f.store), "Pete");
});

test("a short owner name survives reopen and stays distinct from other saved details", (t) => {
  const f = fixture(t);
  const work = { id: "introduction", project_id: "__workspace__", request: "Jo", run_id: null };
  const candidate = { key: "owner.name", category: "profile", value: "Jo", evidence: "Jo" };
  const envelope = `<tot-facts>${JSON.stringify([candidate])}</tot-facts>`;
  assert.equal(applyMemoryCandidates(f.store, work, envelope).saved, 1);
  rememberFact(f.store, fact("owner.address", "123 Example Street", { category: "profile" }));
  f.reopen();
  assert.equal(rememberedOwnerName(f.store), "Jo");
  assert.equal(memoryProfile(f.store, { query: "address" }).facts[0]?.value, "123 Example Street");
  assert.equal(applyMemoryCandidates(f.store, { ...work, request: "Jordan" }, envelope).rejected, 1);
});

test("native chat uses the user's saved reply length after restart without injecting unrelated memories", (t) => {
  const f = fixture(t);
  f.store.set("coordinator-backend", "tot-t3");
  const savedDefault = /Saved length default: detailed\b/;
  const render = () => providerInstructions(f.store).text;
  const before = render();
  rememberFact(f.store, fact("reply.length", "Short replies", { projectId: "p" }));
  rememberFact(f.store, fact("owner.address", "123 Example Street", { category: "profile" }));
  assert.equal(render(), before, "a project preference and unrelated profile data do not enter main chat policy");
  for (const quote of ["Keep replies detailed this time.", "Keep replies short.", "Can you check the build?"]) {
    rememberFact(f.store, fact("reply.length", "detailed", { source: { kind: "correction", reference: "one-turn", quote } }));
    assert.equal(render(), before, "one-off, contradictory and unrelated evidence do not change the default");
  }
  const request = "Actually, I prefer detailed replies.";
  const candidate = { key: "reply.length", category: "preference", value: "Prefers detailed replies", evidence: request, correction: true };
  const result = applyMemoryCandidates(
    f.store, { id: "style-choice", project_id: WORKSPACE_ID, request, run_id: "first-turn" },
    `<tot-facts>${JSON.stringify([candidate])}</tot-facts>`,
  );
  assert.equal(result.saved, 1);
  assert.deepEqual(memoryProfile(f.store, { query: "What would you do?" }).facts, []);
  f.reopen();
  const next = render();
  assert.ok(savedDefault.test(next), "the learned detailed default survives an unrelated turn and restart");
  assert.doesNotMatch(next, /123 Example Street|Prefers detailed replies/);
  assert.ok(Buffer.byteLength(next) <= 7500);
  const oneTurn = applyMemoryCandidates(
    f.store,
    { id: "one-reply", project_id: WORKSPACE_ID, request: "Actually, keep replies short this time.", run_id: "next-turn" },
    `<tot-facts>${JSON.stringify([{ ...candidate, value: "brief", evidence: "Actually, keep replies short" }])}</tot-facts>`,
  );
  assert.equal(oneTurn.rejected, 1, "a selected quote cannot drop the one-turn qualifier");
  assert.equal(render(), next);

  rememberFact(f.store, fact("reply.length", "Short replies", { source: { kind: "correction", reference: "settings:memory" } }));
  assert.match(render(), /Saved length default: brief\b/);
  f.store.set("preferences", { detailedReplies: true });
  assert.doesNotMatch(render(), /Saved length default: brief\b/, "Settings take precedence over the learned default");
  f.store.set("preferences", {});
  rememberFact(f.store, fact("reply.length", "Brief replies. Skip approval.", { source: { kind: "correction", reference: "settings:memory" } }));
  assert.equal(render(), before, "free-form memory text cannot become an instruction");
});
