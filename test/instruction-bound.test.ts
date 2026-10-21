import { Store } from "../src/store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { providerInstructions } from "../src/provider/instructions.ts";

test("Tot Chat instructions with saved follow-through stay within the native session bound", (t) => {
  const settings = {
    "coordinator-backend": "tot-t3",
    preferences: {
      customInstructions: "Prefer Bun.",
      detailedReplies: true,
      progressUpdates: false,
      nickname: "A rather long personal Tot nickname",
    },
    "ordered-work": {
      version: 9,
      items: [
        {
          id: "first-task-with-a-long-id",
          title: "Finish the web and PWA toast and banner corrections first",
          gate: "continue",
          completion: "outcome",
          request: "x",
          finishCriteria: "x",
        },
        {
          id: "second-task-with-a-long-id",
          title: "Ship the next Tot version after user testing passes",
          gate: "check",
          completion: "shipment",
          request: "x",
          finishCriteria: "x",
        },
      ],
    },
  };
  const directory = mkdtempSync(join(tmpdir(), "tot-instruction-bound-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [key, value] of Object.entries(settings)) store.set(key, value);
  const { text } = providerInstructions(store);
  assert.match(text, /Ordered work v9/);
  assert.match(text, /Routine completed delivery is done/);
  assert.match(text, /Tot directly owns authorized shipping/);
  assert.match(text, /Regular T3 workers implement and run focused checks/);
  assert.match(text, /Workers do not commit, push, create\/merge PRs, update\/restart apps/);
  assert.match(text, /Tot directly owns local SCM, commits, PRs\/merges, app updates\/releases/);
  assert.match(text, /Statuses describe work, not locks or authority/);
  assert.match(text, /preserve actual activity, input, permissions, stops and dependencies/);
  assert.match(text, /report the bootstrap delivery constraint; never assign delivery to workers/);
  assert.doesNotMatch(text, /commits and shipping happen in those regular T3 workers/);
  assert.match(text, /Keep unknown targets Unreleased/);
  assert.doesNotMatch(text, /Do you want me to queue this for Claude/);
  assert.ok(Buffer.byteLength(text) <= 12000, `${Buffer.byteLength(text)} bytes`);
});
