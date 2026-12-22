import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const at = "2026-11-24T12:00:00.000Z";
const now = Date.parse(at);
const samples = 7;
const roots = process.argv.slice(2);
if (!roots.length) roots.push(".");

const implementations = await Promise.all(
  roots.map(async (root) => {
    const load = (name: string) => import(pathToFileURL(resolve(root, "src", name)).href);
    const [{ Store }, { workSummary }, { taskWakes }] = (await Promise.all([
      load("store.ts"),
      load("work-summary.ts"),
      load("autonomous-coordination.ts"),
    ])) as [
      typeof import("../src/store.ts"),
      typeof import("../src/work-summary.ts"),
      typeof import("../src/autonomous-coordination.ts"),
    ];
    return { Store, workSummary, taskWakes };
  }),
);

const directory = mkdtempSync(join(tmpdir(), "tot-task-history-"));
try {
  for (const [size, wakesPerTask] of [
    [40, 3],
    [400, 0],
    [400, 3],
    [1200, 3],
  ]) {
    const fixture = join(directory, `${size}-${wakesPerTask}`);
    const seed = new implementations[0].Store(fixture);
    seed.transaction(() => {
      for (let i = 0; i < size; i++) {
        const id = `task-${i}`;
        seed.put("work", {
          id,
          project_id: "fixture",
          coordinator_id: "coordinator",
          request: `Improve component ${i}`,
          prompt: "",
          status: "completed",
          created_at: at,
          updated_at: at,
        });
        seed.set(`workers:${id}`, [
          {
            environmentId: "fixture",
            threadId: `thread-${i}`,
            runId: `run-${i}`,
            projectId: "fixture",
            status: i % 8 === 0 ? "running" : "completed",
          },
        ]);
        for (let j = 0; j < wakesPerTask; j++)
          seed.set(`task-wake:${i}-${j}`, {
            workId: id,
            phase: j < 2 ? "accepted" : "waiting",
            at,
            kind: "timer",
            timeZone: "UTC",
            reason: "Scheduled follow-up",
          });
      }
    });
    seed.close();
    // Opening a newer Store may add indexes. Keep each revision's schema isolated.
    const databases = implementations.map((_, side) => {
      const path = fixture + "-" + side;
      cpSync(fixture, path, { recursive: true });
      return path;
    });

    const timings = implementations.map(() => ({ tasks: [] as number[], wake: [] as number[] }));
    let expected: string | undefined;
    let bytes = 0;
    for (let sample = -2; sample < samples; sample++) {
      for (const index of implementations.keys()) {
        const side = (index + Math.max(sample, 0)) % implementations.length;
        const { Store, workSummary, taskWakes } = implementations[side];
        const store = new Store(databases[side]!);
        try {
          const start = performance.now();
          const summary = workSummary(store, [], now, true, true);
          const elapsed = performance.now() - start;
          const wakeStart = performance.now();
          let wakes: ReturnType<typeof taskWakes> = [];
          for (let i = 0; i < 20; i++) wakes = taskWakes(store, ["task-0"]);
          const wakeElapsed = (performance.now() - wakeStart) / 20;
          assert.equal(summary.items.length, size);
          assert.equal(wakes.length, wakesPerTask ? 1 : 0);
          if (wakesPerTask) assert.equal(wakes[0].workId, "task-0");
          const serialized = JSON.stringify([summary, wakes]);
          bytes = Buffer.byteLength(serialized);
          const digest = createHash("sha256").update(serialized).digest("hex");
          expected ??= digest;
          assert.equal(digest, expected);
          if (sample >= 0) {
            timings[side].tasks.push(elapsed);
            timings[side].wake.push(wakeElapsed);
          }
        } finally {
          store.close();
        }
      }
    }
    const stats = (times: number[]) => {
      const sorted = [...times].sort((a, b) => a - b);
      return { median: sorted[samples >> 1], min: sorted[0], max: sorted.at(-1), samples: times };
    };
    console.log(
      JSON.stringify({
        node: process.version,
        size,
        wakes: size * wakesPerTask,
        bytes,
        digest: expected,
        verifiedSamples: samples * implementations.length,
        errors: 0,
        results: timings.map(({ tasks, wake }, index) => ({
          root: roots[index],
          tasksMs: stats(tasks),
          wakeMs: stats(wake),
        })),
      }),
    );
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
