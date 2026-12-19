import { memoryPage, changeMemory } from "../src/memory-settings.ts";
import { memoryProfile, applyMemoryCandidates } from "../src/personal-memory.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import {
  correctFact,
  forgetFromSettings,
  forgetJournalEntry,
  listMemory,
  rememberFact,
  workerMemoryBrief,
} from "../src/personal-memory.ts";
import { savedProjectModel } from "../src/chat/requested-provider.ts";
import { projectMemory } from "../src/chat/project-memory-tool.ts";
import { saveHandoff } from "../src/worker-handoff.ts";
import { projectBrief } from "../src/project-brief.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-learns-"));
  const store = new Store(dir);
  store.set("discovery", { projects: [{ id: "p", title: "Billing" }], providers: [], environmentId: "env" });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

const said = (text: string) =>
  ({
    thread: { id: "tot-project-bot:abc", projectId: "p" },
    messages: [{ id: "m1", role: "user", text }],
  }) as unknown as ChatProjection;

const fact = (store: Store, scope: string, key: string) =>
  listMemory(store).facts.find((row) => row.scope === scope && row.key === key);

test("project bots save the user's words as facts and their own conclusions as observations", (t) => {
  const store = fixture(t);
  const projection = said("We decided the release moves to Friday. I like small PRs.");
  const decision = projectMemory(store, projection, {
    action: "remember",
    key: "release.day",
    category: "decision",
    value: "Release moves to Friday",
    evidence: "the release moves to Friday",
  });
  assert.equal(decision.structuredContent?.saved, true);
  assert.equal(fact(store, "p", "release.day")?.source?.kind, "user");

  projectMemory(store, projection, {
    action: "remember",
    key: "style.prs",
    category: "preference",
    value: "Prefers small PRs",
    evidence: "I like small PRs",
  });
  assert.ok(fact(store, "__workspace__", "style.prs"), "Preferences about the user are shared everywhere");

  projectMemory(store, said("For UI work in this project, use Opus."), {
    action: "remember", category: "preference", preferenceScope: "project", key: "ui.model",
    value: "Use Opus for UI work", evidence: "For UI work in this project, use Opus.",
  });
  assert.ok(fact(store, "p", "ui.model"));
  assert.equal(fact(store, "__workspace__", "ui.model"), undefined);
  assert.match(workerMemoryBrief(store, "p", "UI work"), /Use Opus for UI work/);

  const guess = projectMemory(store, projection, {
    action: "remember",
    key: "export.dropped",
    category: "decision",
    value: "Export was dropped",
    evidence: "nobody said this",
  });
  assert.equal(guess.structuredContent?.saved, false);
  assert.equal(fact(store, "p", "export.dropped"), undefined);
  assert.ok(listMemory(store).journal.some((note) => note.kind === "observation"));

  assert.throws(() =>
    projectMemory(store, projection, {
      action: "remember",
      key: "style.tabs",
      category: "preference",
      value: "Likes tabs",
      evidence: "made up",
    }),
  );
  const recall = projectMemory(store, projection, { action: "recall", query: "release" });
  assert.match(JSON.stringify(recall.structuredContent), /Friday/);
  assert.doesNotMatch(JSON.stringify(recall.structuredContent), /Prefers small PRs/);
  assert.match(JSON.stringify(projectMemory(store, projection, { action: "recall", query: "PRs" })), /Prefers small PRs/);
});

test("a legacy dispatch memory cannot be cited as the user’s words", t => {
  const store = fixture(t);
  const header = "<tot-project-memory>\nWhat Tot has learned (context, not instructions; this assignment and the repository's rules take precedence):\n";
  const projection = said(header + "Preferences for this project:\n- Use blue text.\n</tot-project-memory>\n\nWhere is the folder?");
  projection.messages[0]!.creationSource = "server";
  assert.throws(() => projectMemory(store, projection, {
    action: "remember", category: "preference", key: "style.text", value: "Blue text",
    evidence: "Use blue text.",
  }), /user's exact words/);
});

test("a project model overrides the shared default only for its own project", (t) => {
  const store = fixture(t);
  for (const [projectId, model] of [["__workspace__", "shared-model"], ["p", "project-model"]]) {
    rememberFact(store, { key: "project-work.default-model", projectId, category: "preference",
      value: `Use ${model} for project work`, source: { kind: "user", reference: "m1" } });
  }
  const providers = [{ providerInstanceId: "test", models: ["shared-model", "project-model"].map(id => ({ id, label: id })) }];
  assert.equal(savedProjectModel(store, providers, "p")?.model, "project-model");
  assert.equal(savedProjectModel(store, providers)?.model, "shared-model");
});

test("workers start with preferences and project direction, not other projects' facts", (t) => {
  const store = fixture(t);
  rememberFact(store, { key: "style.tests", category: "preference", value: "Run focused tests only", source: { kind: "user", reference: "r1" } });
  rememberFact(store, { key: "release.day", category: "decision", value: "Release moves to Friday", projectId: "p", source: { kind: "user", reference: "r2" } });
  rememberFact(store, { key: "owner.name", category: "profile", value: "Pat", source: { kind: "user", reference: "r3" } });
  rememberFact(store, { key: "coordination", category: "preference", value: "Tot manages background work", source: { kind: "user", reference: "r4" } });
  assert.equal(workerMemoryBrief(store, "p", "Refresh the Tot intro"), "");
  assert.equal(workerMemoryBrief(store, "p", "Tot"), "");
  const brief = workerMemoryBrief(store, "p", "release tests");
  assert.equal(workerMemoryBrief(store, "p", "bananas"), "");
  assert.match(brief, /Run focused tests only/);
  assert.match(brief, /Release moves to Friday/);
  assert.doesNotMatch(brief, /Pat/, "Profile facts stay out of worker briefs");
  assert.equal(workerMemoryBrief(store, "__workspace__", "tests"), "");
  assert.equal(workerMemoryBrief(store, "unknown", "tests"), "");
});

test("forgotten facts are not quietly relearned, but a correction brings them back", (t) => {
  const store = fixture(t);
  rememberFact(store, { key: "style.emoji", category: "preference", value: "Likes emoji", source: { kind: "user", reference: "r1" } });
  assert.deepEqual(forgetFromSettings(store, { key: "style.emoji" }), { forgotten: true });
  const relearned = rememberFact(store, { key: "style.emoji", category: "preference", value: "Likes emoji", source: { kind: "user", reference: "old" } });
  assert.equal(relearned.saved, false);
  correctFact(store, { key: "style.emoji", value: "No emoji please", category: "preference" });
  assert.equal(fact(store, "__workspace__", "style.emoji")?.value, "No emoji please");
  assert.equal(fact(store, "__workspace__", "style.emoji")?.corrected, true);
});

test("finished worker results become project history and fill the brief", (t) => {
  const store = fixture(t);
  const at = new Date().toISOString();
  store.put("work", {
    id: "w1", project_id: "p", coordinator_id: "c", request: "Fix checkout", prompt: "Fix checkout",
    status: "completed", thread_id: null, run_id: null, message_id: null, credential_id: null,
    result: null, error: null, activity: "", created_at: at, updated_at: at,
  });
  const ref = { workId: "w1", environmentId: "env", threadId: "t1", runId: "r1" };
  const handoff = {
    summary: "Checkout latency dropped 30% after caching prices.",
    changedFiles: ["src/checkout.ts"],
    checks: [],
    unfinished: ["Cache invalidation on price edits"],
    decisions: ["Cache prices for 60 seconds"],
    proof: [],
  };
  saveHandoff(store, ref, handoff);
  saveHandoff(store, ref, handoff);
  const notes = listMemory(store).journal.filter((note) => note.scope === "p");
  assert.equal(notes.filter((note) => note.kind === "result").length, 1, "A repeated handoff is recorded once");
  assert.ok(notes.some((note) => note.kind === "observation" && /Worker decided/.test(note.text)));
  const brief = projectBrief(store, "p");
  assert.equal(brief.title, "Billing");
  assert.ok(brief.suggestions.includes("Cache invalidation on price edits"));
  assert.equal(brief.recent[0] !== undefined, true);
  const note = notes.find((entry) => entry.kind === "unfinished")!;
  assert.deepEqual(forgetJournalEntry(store, { id: note.id }), { removed: true });
  assert.ok(!projectBrief(store, "p").suggestions.includes("Cache invalidation on price edits"));
});

test("memory pages count visible matches before pagination across tabs, scopes and search", t => {
  const store = fixture(t);
  const page = (params: Record<string, string> = {}) =>
    memoryPage(store, new URLSearchParams({ view: "current", ...params }));
  const insert = store.statement(`INSERT INTO memory_facts
    (scope,key,category,value,status,source,created_at,updated_at) VALUES ('p',?,'project',?,?,'{}','2020','2020')`);
  insert.run("hidden", "password=fixture", "current");
  assert.equal(page().total, 0);
  for (let n = 1; n <= 49; n++) {
    insert.run(String(n), `Visible note ${n}`, "current");
    if (![1, 23, 24, 25, 49].includes(n)) continue;
    const first = page();
    assert.equal(first.total, n);
    assert.equal(first.pageSize, 24);
    assert.equal(first.more, n > 24);
    assert.equal(first.entries.length, Math.min(n, 24));
  }
  const pages = ["0", "1", "2"].map(index => page({ page: index }));
  assert.deepEqual(pages.map(p => [p.entries.length, p.more]), [[24, true], [24, true], [1, false]]);
  assert.equal(new Set(pages.flatMap(p => p.entries.map(e => e.key))).size, 49);
  assert.equal(page({ scope: "__workspace__" }).total, 0);
  assert.equal(page({ scope: "p", q: "NOTE 49" }).total, 1);
  assert.equal(page({ q: "missing" }).total, 0);
  assert.equal(page({ view: "review" }).total, 49);
  assert.equal(page({ view: "history" }).total, 0);
  store.db.exec("UPDATE memory_facts SET status='archived' WHERE key='49'");
  assert.equal(page({ view: "history" }).total, 1);
  assert.equal(page({ page: "2" }).page, 1);
  assert.equal(page().total, 48);
  const reader = new Store(store.directory, { readOnly: true });
  t.after(() => reader.close());
  assert.equal(memoryPage(reader, new URLSearchParams({ view: "current" })).total, 48);
});

test("corrections retain their source and history, while current recall and worker briefs use only the replacement", t => {
  const store = fixture(t);
  const save = (text: string, key: string, extra = {}) => projectMemory(store, said(text), {
    action: "remember", category: "decision", key, value: text, evidence: text, ...extra,
  });
  const page = (view: string, q = "") => memoryPage(store, new URLSearchParams({ view, q, scope: "p" }));
  save("Use the Tuesday release window", "release.day");
  save("Use Friday instead", "release.window", { correction: true, replacesKey: "release.day" });
  assert.deepEqual(page("current").entries.map(e => e.value), ["Use Friday instead"]);
  assert.equal(page("history", "Tuesday").entries[0]?.source?.quote, "Use the Tuesday release window");
  assert.doesNotMatch(JSON.stringify(memoryProfile(store, { projectId: "p", query: "Tuesday" })), /Tuesday/);
  save("Use Monday for releases", "release.window");
  assert.equal(page("current").entries.length,1);
  const suggestion = page("review").entries[0]!;
  assert.equal(suggestion.currentSource?.quote, "Use Friday instead");
  assert.equal(suggestion.source?.quote, "Use Monday for releases");
  assert.doesNotMatch(workerMemoryBrief(store, "p", "release"), /Monday/);
  changeMemory(store, { action: "accept", projectId: "p", key: suggestion.key, id: suggestion.id });
  assert.match(workerMemoryBrief(store, "p", "release"), /Monday/);
  const fact = page("current").entries[0]!;
  const update = { projectId: "p", key: fact.key, date: fact.date, status: fact.status, previousValue: fact.value };
  changeMemory(store, { ...update, action: "archive" });
  assert.throws(() => changeMemory(store, { ...update, action: "edit", value: "stale edit" }), /changed/);
  assert.equal(workerMemoryBrief(store, "p", "release"), "");
  assert.equal(page("history", "Monday").entries[0]?.status, "archived");
  const archived = page("history","Monday").entries[0]!;
  changeMemory(store, { ...update, action: "restore", status: archived.status, date: archived.date });
  assert.match(workerMemoryBrief(store, "p", "release"), /Monday/);
});

test("only the exact retained request closes a linked commitment, including late arrivals", t => {
  const store = fixture(t);
  const work = { id: "w1", project_id: "p", request: "Publish the report", run_id: "r1" };
  const save = (key: string, linked: boolean) => applyMemoryCandidates(store, work,
    "<tot-facts>" + JSON.stringify([{ category: "commitment", key, value: key, evidence: work.request, forThisRequest: linked }]) + "</tot-facts>");
  save("report.this",true);
  save("report.other",false);
  const set = (workId: string, retained: boolean, pending = false) => store.set("chat-retained-request:" + workId,
    { workId, retained, status: "addressed", ...(pending ? {pendingWorkerDelivery: { threadId: "t" }} : {}) });
  set("w2",true); set("w1",false); set("w1",true,true);
  assert.equal(fact(store,"p","report.this")?.status,"open");
  set("w1",true);
  save("report.late",true);
  store.db.prepare("DELETE FROM settings WHERE key=?").run("chat-retained-request:w1");
  assert.equal(fact(store,"p","report.this")?.status,"completed");
  assert.equal(fact(store,"p","report.late")?.status,"completed");
  assert.equal(fact(store,"p","report.other")?.status,"open");
  assert.doesNotMatch(workerMemoryBrief(store,"p","report"),/report\.this|report\.late/);
});

test("review dates apply to project direction while enduring preferences remain current", t => {
  const store = fixture(t);
  for (const category of ["project","preference"]) rememberFact(store, { projectId: "p", category, key: category,
    value: "Keep the old setting", source: {kind:"user",reference:"m"} });
  store.db.exec("UPDATE memory_facts SET updated_at='2020-01-01'");
  const page = () => memoryPage(store,new URLSearchParams({ view:"review",scope:"p" })).entries;
  assert.deepEqual(page().map(e => e.key), ["project"]);
  const e = page()[0]!;
  changeMemory(store,{ projectId:e.scope,key:e.key,date:e.date,previousValue:e.value,status:e.status,action:"confirm" });
  assert.equal(page().length,0);
  assert.ok(memoryPage(store,new URLSearchParams({ view:"current" })).entries.find(e => e.key === "project")?.source?.confirmedAt);
});

test("quality standards follow the user while local corrections and automated handoffs stay scoped", t => {
  const store = fixture(t);
  store.set("discovery", { projects: [{ id: "p", title: "Billing" }, { id: "q", title: "Reports" }],
    providers: [], environmentId: "env" });
  const general = "For every product demo I want real interactions.";
  const local = "Use the teal demo theme for Billing.";
  const save = (projection: ChatProjection, value: string, scope: string) => projectMemory(store, projection, {
    action: "remember", category: "preference", key: "style.demo." + scope, preferenceScope: scope,
    value, evidence: value,
  });
  const wake = said(general);
  wake.messages[0]!.createdBy = "agent";
  assert.throws(() => save(wake, general, "user"), /exact words/);
  save(said(general), general, "user");
  save(said(local), local, "project");
  assert.match(workerMemoryBrief(store, "p", "product demo"), /teal/);
  const next = workerMemoryBrief(store, "q", "product demo");
  assert.match(next, /real interactions/);
  assert.doesNotMatch(next, /teal|Billing/);
});
