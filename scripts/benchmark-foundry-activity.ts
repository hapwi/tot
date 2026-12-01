import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectPreviewActivity } from "../foundry/preview.ts";
import { Store } from "../src/store.ts";

for (const count of [25, 250]) {
  const root = mkdtempSync(join(tmpdir(), "tot-foundry-activity-"));
  const store = new Store(root);
  try {
    for (let i = 0; i < count; i++) {
      store.set("shared-project-work:" + i, {
        environmentId: "local", projectId: "project", projectBot: "bot", initialSnapshot: "s",
        head: "s", checkout: "checkout-" + i, owner: "owner-" + i, originId: "request-" + i,
        assignments: [], completed: { outcome: "reviewed" }, title: "Example", details: "x".repeat(2048),
      });
    }
    for (const changed of [false, true]) {
      const times: number[] = [];
      for (let i = 0; i < 110; i++) {
        if (changed) store.set("fixture-write", i);
        const start = performance.now();
        const result = projectPreviewActivity(store, "local", "project", ["bot"]);
        const elapsed = performance.now() - start;
        assert.deepEqual(result, { hasWorkspacePreview: true, workspacePreviewActivity: [] });
        if (i >= 10) times.push(elapsed);
      }
      times.sort((a, b) => a - b);
      console.log(JSON.stringify({ workspaces: count, changed, samples: times.length,
        p50Ms: times[50], p95Ms: times[95] }));
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
