import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { totChatApplicationInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import { Store } from "../src/store.ts";

const scopeCases = [
  "merge the pr for taylor 35 please",
  "Merge Taylor PR #35. Do not deploy.",
  "Deploy build 42 to production for opted-in beta users. Let the standard workflow record its version.",
  "Deploy build 42 to production for opted-in beta users. Do not write anything to production.",
  "Prepare build 42 for deployment review. Do not deploy it yet.",
  "Deploy build 42 to production for opted-in beta users. Do not send real transactions or change customer records.",
];

test("merge approval covers the established automatic rollout across project roles", () => {
  for (const thread of ["tot-project-bot:fixture", "thread:delegated-task:fixture", "project-worker"]) {
    const instructions = totChatApplicationInstructions("/fixture/project", thread);
    assert.match(instructions, /merge that PR without asking again/, thread);
    assert.match(instructions, /automatic deployment to its established environment and audience/, thread);
    assert.match(instructions, /separate deployment command/i, thread);
    assert.doesNotMatch(instructions, /a release, deployment, installation or restart needs its own approval/);
  }
});

test("the project worker guidance distinguishes approved deployment effects from other production actions", () => {
  const worker = totChatApplicationInstructions("/fixture/project", "thread:delegated-task:fixture");
  assert.match(worker, /explicit approval for the target environment and audience/);
  assert.match(worker, /usual version record/);
  assert.match(worker, /Other production writes and real transactions require separate approval/);
  assert.match(worker, /Preserve explicit prohibitions, stops and approval gates/);
  const bot = totChatApplicationInstructions("/fixture/project", "tot-project-bot:fixture");
  assert.match(bot, /Do not poll, settle unfinished work or ask again for existing approval/);
  assert.match(bot, /Record blocked and explain the limit/);
  assert.match(bot, /Check the executable it documents on the target host/);
});

test("prepared briefs carry the selected user's exact authority and constraints without repeating unrelated context", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-worker-authority-"));
  const store = new Store(directory);
  t.after(() => {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [index, scope] of scopeCases.entries()) {
    const id = `scope-${index}`;
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "fixture",
      thread_id: "fixture",
      run_id: id,
      request: `${scope}\n\nUnrelated previous discussion: ${"skip ".repeat(1_000)}`,
      prompt: "",
      status: "running",
      message_id: null, credential_id: null, result: null, error: null, activity: "[]",
      created_at: "1",
      updated_at: "1",
    });
    store.set(`provider-input:${id}`, { nativeClient: true, kind: "user", runId: id });
    const source = store.all("work", "id=?", id)[0]!;
    const args = {
      intendedBehavior: "Handle build 42 for this assignment.",
      context: "The candidate is already staged.",
      acceptanceCriteria: ["Report the last confirmed step."],
      userEvidence: [scope],
      feedbackIds: [id],
    };
    const brief = prepareDeveloperBrief(store, source, args);
    assert.ok(brief.message.includes(scope), scope);
    assert.doesNotMatch(brief.message, /Unrelated previous|no production writes|ts\.net/i);
    assert.ok(brief.message.length < 550, brief.message);
    assert.throws(() => prepareDeveloperBrief(store, source, {
      ...args,
      userEvidence: ["Deploy build 42 to all users."],
    }), /exact.*selected user/i);
    assert.throws(() => prepareDeveloperBrief(store, source, {
      ...args,
      userEvidence: [scope.split(/[.]| please$/)[0]!],
    }), /exact.*selected user/i);
    store.set(`stop:${id}`, { requestedAt: "1" });
    assert.throws(() => prepareDeveloperBrief(store, source, args), /feedback|stopp/i);
  }
});
