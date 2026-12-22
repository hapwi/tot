// Run with Node from the repo root after installing the locked backend dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, glob, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { filterTranscript } from "../backend/apps/server/src/usage/transcriptFilter.ts";
import { TEST_FORMATS } from "../backend/apps/server/src/usage/usageTestFormats.ts";
import { readTranscriptRecords } from "../backend/apps/server/src/usage/usageTranscriptReader.ts";
import { stageBloodTools, verifyBloodTools } from "./blood-tools.ts";

async function compare(name: string, work: (batch: boolean) => Promise<unknown>) {
  const samples: number[][] = [[], []];
  let hash: string | undefined;
  for (let trial = 0; trial < 12; trial++) {
    for (const side of trial % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      const value = await work(side === 1);
      const elapsed = performance.now() - start;
      const digest = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      hash ??= digest;
      assert.equal(digest, hash, name);
      if (trial >= 2) samples[side]!.push(elapsed);
    }
  }
  const medians = samples.map(times => {
    times.sort((a, b) => a - b);
    return ((times[4]! + times[5]!) / 2).toFixed(2);
  });
  console.log(name, medians.join(" -> "), "ms", hash);
}

const root = await mkdtemp(join(tmpdir(), "tot-blood-"));
try {
  if (!process.argv[2]) await stageBloodTools(root);
  const bin = process.argv[2] ? resolve(process.argv[2]) : join(root, "bin/blood");
  verifyBloodTools(bin);
  const bgrep = join(bin, "bgrep");
  const inputs = await Array.fromAsync(glob("backend/apps/server/src/orchestration-v2/testkit/fixtures/*/*.ndjson"));
  const files = inputs.sort().slice(0, 30);
  assert.equal(files.length, 30);
  for (const [tool, args] of Object.entries({
    bgrep: ["-H", "-F", "transcript_start"],
    bjq: ["-c", "{type: .type}"],
    bawk: ["{print $1}"],
  })) {
    await compare(tool, async batch => {
      const output = (batch ? [files] : files.map(file => [file])).map(paths =>
        execFileSync(join(bin, tool), [...args, ...paths], { maxBuffer: 16 * 1024 ** 2 }));
      const text = Buffer.concat(output).toString();
      assert.ok(text.length);
      return tool === "bgrep" ? text.split("\n").sort() : text;
    });
  }

  const file = join(root, "session.jsonl");
  const options = { bgrep, size: 64 * 1024 ** 2 };
  const format = TEST_FORMATS.codex;
  const line = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: "2026-08-01T10:00:00Z", payload }) + "\n";
  const usage = (output_tokens: number) => line("event_msg", {
    type: "token_count", info: { last_token_usage: { input_tokens: 100, output_tokens } },
  });
  const padding = (JSON.stringify({ text: "x".repeat(1012) }) + "\n").repeat(1024);
  await writeFile(file, line("session_meta", { id: "test" }) + line("turn_context", { model: "gpt-5" }));
  for (let i = 1; i <= 64; i++) await appendFile(file, padding + usage(i));
  const original = await readTranscriptRecords(file, format);
  assert.equal(original?.records.length, 64);
  await compare("64 MiB Codex usage", async fast => {
    const result = await readTranscriptRecords(file, format, undefined, fast ? options : undefined);
    assert.ok(result);
    return result;
  });
  const fast = await readTranscriptRecords(file, format, undefined, options);
  assert.deepEqual(fast, original);
  assert.ok(fast);
  await appendFile(file, usage(65).trimEnd());
  const tail = await readTranscriptRecords(file, format, fast.position, options);
  assert.ok(tail?.resumed);
  assert.equal(tail.tailRecords.length, 1);
  assert.deepEqual(await readTranscriptRecords(file, format, undefined, options),
    await readTranscriptRecords(file, format));
  await appendFile(file, "\n");
  const next = await readTranscriptRecords(file, format, tail.position, options);
  assert.ok(next?.resumed);
  assert.deepEqual(next.records, tail.tailRecords);
  const claude = TEST_FORMATS.claude;
  await writeFile(file, "");
  for (let i = 0; i < 64; i++) {
    const event = { type: "assistant", timestamp: "2026-08-01T10:00:00Z", requestId: String(i),
      sessionId: "session", message: { id: String(i), model: "claude-fable-5",
        usage: { input_tokens: 10, output_tokens: i + 1 } } };
    await appendFile(file, padding + JSON.stringify(event) + "\r\n");
  }
  const handle = await open(file, "r");
  try {
    const selected = await filterTranscript(handle, claude.usageMarkers[0], bgrep);
    assert.equal(selected?.lines.toString().trimEnd().split("\n").length, 64);
  } finally {
    await handle.close();
  }
  const reference = await readTranscriptRecords(file, claude);
  assert.equal(reference?.records.length, 64);
  await compare("64 MiB Claude usage", async fast =>
    readTranscriptRecords(file, claude, undefined, fast ? options : undefined));
  assert.deepEqual(await readTranscriptRecords(file, claude, undefined, options), reference);
  const fail = join(root, "fail");
  await writeFile(fail, "#!/bin/sh\n/bin/cat >/dev/null\nexit 2\n", { mode: 0o755 });
  for (const path of [fail, join(root, "missing")])
    assert.deepEqual(await readTranscriptRecords(file, claude, undefined, { ...options, bgrep: path }), reference);
  await appendFile(file, usage(66).trimEnd());
  assert.deepEqual(await readTranscriptRecords(file, claude, undefined, options),
    await readTranscriptRecords(file, claude));
  // Dense matches exceed the output budget. Retry from byte zero.
  await appendFile(file, "\n" + (JSON.stringify({ usage: "x".repeat(1024) }) + "\n").repeat(4096));
  assert.deepEqual(await readTranscriptRecords(file, claude, undefined, options),
    await readTranscriptRecords(file, claude));
  console.log("Reader state, failure fallback, unfinished tail and append checks passed.");
} finally {
  await rm(root, { recursive: true, force: true });
}
