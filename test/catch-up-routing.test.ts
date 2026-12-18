import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { privateWorkflowGuidance, workflowGuidance } from "../src/hapstack-context.ts";
import { projectWorkerHapMode } from "../src/chat/project-worker-hapmode.ts";
import type { WorkflowPin } from "../src/shared/settings.ts";

test("Catch Up routes only an explicit accepted request and exact worker assignment", (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-catch-up-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pin: WorkflowPin = { enabled: true, bundle: {
    name: "hapstack", version: "0.9.0", commit: "a".repeat(40),
    source: "installed", repository: "https://github.com/hapwi/hapstack", root,
    entryPath: join(root, "skills/hap-mode/SKILL.md"),
  } };
  const writeSkill = (id: string) => {
    mkdirSync(join(root, "skills", id), { recursive: true });
    writeFileSync(join(root, "skills", id, "SKILL.md"), id);
  };
  assert.match(projectWorkerHapMode(pin, "/catch-up", "/catch-up", "research"), /unavailable/);
  writeSkill("catch-up");
  assert.match(projectWorkerHapMode(pin, "/catch-up", "/catch-up", "research"), /unavailable/);
  assert.doesNotMatch(privateWorkflowGuidance(pin), /Catch Up/);
  writeSkill("leaving-pr-comments");
  assert.match(privateWorkflowGuidance(pin), /read-only assessment/);
  assert.match(workflowGuidance(pin), /read-only assessment/);
  assert.doesNotMatch(workflowGuidance({ enabled: false }), /Catch Up/);
  for (const role of ["research", "review"]) {
    const hint = projectWorkerHapMode(pin, "/catch-up", "/catch-up\nInspect the linked PR.", role);
    assert.match(hint, /hapstack:catch-up/);
    assert.match(hint, /read-only assessment/);
    assert.match(hint, /separately authorized/);
  }
  for (const [request, task] of [
    ["what happened", "/catch-up"], ["/ketchup", "/catch-up"], ["/catch-up", "Ship this"],
    ['What does "/catch-up" mean?', "/catch-up"], ["/catch-up", "Review Catch Up"],
  ]) {
    assert.equal(projectWorkerHapMode(pin, request!, task!, "research"), "");
  }
  assert.match(projectWorkerHapMode(pin, "/catch-up #42", "/catch-up #42", "review"), /hapstack:catch-up/);
  assert.equal(projectWorkerHapMode(pin, "/catch-up #42", "/catch-up #43", "review"), "");
  assert.equal(projectWorkerHapMode(pin, "/catch-up", "/catch-up", "implementation"), "");
  assert.equal(projectWorkerHapMode({ enabled: false }, "/catch-up", "/catch-up", "research"), "");
});
