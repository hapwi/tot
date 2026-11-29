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
});

test("workers start with preferences and project direction, not other projects' facts", (t) => {
  const store = fixture(t);
  rememberFact(store, { key: "style.tests", category: "preference", value: "Run focused tests only", source: { kind: "user", reference: "r1" } });
  rememberFact(store, { key: "release.day", category: "decision", value: "Release moves to Friday", projectId: "p", source: { kind: "user", reference: "r2" } });
  rememberFact(store, { key: "owner.name", category: "profile", value: "Pat", source: { kind: "user", reference: "r3" } });
  const brief = workerMemoryBrief(store, "p");
  assert.match(brief, /Run focused tests only/);
  assert.match(brief, /Release moves to Friday/);
  assert.doesNotMatch(brief, /Pat/, "Profile facts stay out of worker briefs");
  assert.equal(workerMemoryBrief(store, "__workspace__"), "");
  assert.equal(workerMemoryBrief(store, "unknown"), "");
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
