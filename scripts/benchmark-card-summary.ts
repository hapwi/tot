import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { workerUpdate } from "../web/src/lib/chat/worker-update.ts";

const base = process.argv[2] ?? "ce0b20cd0c6ae50ef0c66f57e303c8fa922fe31b";
const directory = mkdtempSync(join(tmpdir(), "tot-card-bench-"));
const source = (path: string) =>
  execFileSync("git", ["show", `${base}:${path}`], { encoding: "utf8" });
const absoluteImport = (path: string) => pathToFileURL(resolve(path)).href;
try {
  writeFileSync(
    join(directory, "outcomes.ts"),
    source("web/src/lib/outcomes.ts").replace(
      '"./task-presentation.ts"',
      JSON.stringify(absoluteImport("web/src/lib/task-presentation.ts")),
    ),
  );
  writeFileSync(
    join(directory, "worker.ts"),
    source("web/src/lib/chat/worker-update.ts")
      .replace('"../outcomes.ts"', '"./outcomes.ts"')
      .replace(
        '"../../../../src/shared/task-title.ts"',
        JSON.stringify(absoluteImport("src/shared/task-title.ts")),
      ),
  );
  const before = (await import(pathToFileURL(join(directory, "worker.ts")).href))
    .workerUpdate as typeof workerUpdate;
  const results = [];
  for (const [name, body] of [
    ["normal", "Fixed connection.\n\nChecks passed."],
    ["hidden-malformed-tail", `Fixed connection.\n\n${"[".repeat(50000)}`],
    ["malformed-first-paragraph", "[".repeat(50000)],
  ]) {
    const text = `**Worker update** · Run completed · Tot: Connection\n\n${body}`;
    const expected = before(`tot-fact:${"a".repeat(40)}`, text);
    const samples = { before: [] as number[], after: [] as number[] };
    for (let index = 0; index < 5; index++) {
      for (const side of ["before", "after"] as const) {
        const start = performance.now();
        const value = (side === "before" ? before : workerUpdate)(
          `tot-fact:${"a".repeat(40)}`,
          text,
        );
        samples[side].push(performance.now() - start);
        assert.deepEqual(value, expected);
        assert.equal(value?.result, body);
      }
    }
    const stats = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return { medianMs: sorted[2], minMs: sorted[0], maxMs: sorted[4] };
    };
    results.push({
      name,
      bytes: Buffer.byteLength(text),
      samples,
      before: stats(samples.before),
      after: stats(samples.after),
      verifiedOutputs: 10,
      errors: 0,
    });
  }
  mkdirSync("out/card-summary", { recursive: true });
  const result = {
    base,
    node: process.version,
    measurement: "Synchronous workerUpdate parsing only, not DOM paint or network",
    results,
  };
  writeFileSync("out/card-summary/results.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
