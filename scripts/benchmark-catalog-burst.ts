/** Deterministic transport fixture; never starts a provider or touches user accounts. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CatalogMemory } from "../src/chat/catalog-memory.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";

const baselineRef = process.argv[2];
if (!baselineRef || !/^[a-f0-9]{7,40}$/.test(baselineRef))
  throw new Error(
    "Pass the exact baseline commit: node scripts/benchmark-catalog-burst.ts <commit>",
  );
const baselineCommit = execFileSync("git", ["rev-parse", `${baselineRef}^{commit}`], {
  encoding: "utf8",
}).trim();
const baselineSource = execFileSync(
  "git",
  ["show", `${baselineCommit}:src/chat/catalog-memory.ts`],
  { encoding: "utf8" },
);
async function baselineModule(path: string) {
  const source = execFileSync("git", ["show", `${baselineCommit}:${path}`], { encoding: "utf8" });
  const moduleSource = stripTypeScriptTypes(source, { mode: "strip" }).replace(
    /from\s+(["'])(\.[^"']+)\1/g,
    (_match, _quote, target) =>
      `from ${JSON.stringify(pathToFileURL(resolve(path, "..", target)).href)}`,
  );
  return import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`);
}
const Baseline = (await baselineModule("src/chat/catalog-memory.ts"))
  .CatalogMemory as typeof CatalogMemory;
const BaselineWorker = (await baselineModule("src/chat/worker-mcp.ts"))
  .WorkerMcp as typeof WorkerMcp;

const raw = {
  structuredContent: {
    providers: [
      {
        providerInstanceId: "fixture",
        driverKind: "codex",
        models: Array.from({ length: 80 }, (_, index) => ({
          id: `model-${index}`,
          label: `Model ${index}`,
          options: [
            {
              id: "effort",
              type: "select",
              options: [{ id: "low" }, { id: "high", isDefault: true }],
            },
          ],
        })),
      },
    ],
  },
  content: [],
};
const requests = 10,
  delayMs = 4,
  samples = 20;
async function trial(Constructor: typeof CatalogMemory, warm: boolean) {
  const cache = new Constructor();
  let calls = 0,
    queue = Promise.resolve();
  const load = () => {
    calls++;
    const next = queue
      .then(() => new Promise<void>((done) => setTimeout(done, delayMs)))
      .then(() => raw);
    queue = next.then(() => {});
    return next;
  };
  if (warm) await cache.read("native:fixture", "run", {}, false, load);
  calls = 0;
  const start = performance.now();
  const results = await Promise.all(
    Array.from({ length: requests }, () => cache.read("native:fixture", "run", {}, false, load)),
  );
  return {
    backendCalls: calls,
    elapsedMs: performance.now() - start,
    modelToolBoundaries: requests,
    responseBytes: results.reduce(
      (total, result) => total + Buffer.byteLength(JSON.stringify(result)),
      0,
    ),
  };
}
const quantile = (values: number[], percentile: number) =>
  Math.round(
    [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * percentile)]! * 100,
  ) / 100;
const summarize = (trials: Awaited<ReturnType<typeof trial>>[]) => ({
  backendCallsPerBurst: [...new Set(trials.map((value) => value.backendCalls))],
  modelToolBoundariesPerBurst: requests,
  responseBytesPerBurst: [...new Set(trials.map((value) => value.responseBytes))],
  p50Ms: quantile(
    trials.map((value) => value.elapsedMs),
    0.5,
  ),
  p95Ms: quantile(
    trials.map((value) => value.elapsedMs),
    0.95,
  ),
});
const output: Record<string, unknown> = {};
for (const [name, Constructor] of [
  ["baseline", Baseline],
  ["current", CatalogMemory],
] as const) {
  const cold = [],
    warm = [];
  for (let sample = 0; sample < samples + 3; sample++) {
    const first = await trial(Constructor, false),
      second = await trial(Constructor, true);
    if (sample >= 3) {
      cold.push(first);
      warm.push(second);
    }
  }
  assert.ok(cold.every((value) => value.backendCalls === (name === "baseline" ? 10 : 1)));
  assert.ok(warm.every((value) => value.backendCalls === 0));
  output[name] = { cold: summarize(cold), warm: summarize(warm) };
}
const tools = [
  "t3_thread_launch",
  "t3_thread_send",
  "t3_thread_list",
  "t3_project_read",
  "t3_project_list",
  "orchestrator_capabilities",
].map((name) => ({
  name,
  description: "Synthetic project tool",
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [
        `field${index}`,
        { type: "string", description: "Synthetic schema field" },
      ]),
    ),
  },
}));
async function presentationTrial(Constructor: typeof WorkerMcp) {
  const worker = new Constructor({ worker: {} } as never);
  worker.rawTools = async () => tools;
  await worker.tools();
  const start = performance.now();
  for (let index = 0; index < 500; index++) await worker.tools();
  return performance.now() - start;
}
const presentation: Record<string, unknown> = {};
for (const [name, Constructor] of [
  ["baseline", BaselineWorker],
  ["current", WorkerMcp],
] as const) {
  const trials = [];
  for (let sample = 0; sample < samples + 3; sample++) {
    const duration = await presentationTrial(Constructor);
    if (sample >= 3) trials.push(duration);
  }
  presentation[name] = {
    readsPerSample: 500,
    rawTools: tools.length,
    p50Ms: quantile(trials, 0.5),
    p95Ms: quantile(trials, 0.95),
  };
}
console.log(
  JSON.stringify(
    {
      benchmark: "catalog-and-tool-presentation",
      baselineCommit,
      baselineSourceSha256: createHash("sha256").update(baselineSource).digest("hex"),
      currentSourceSha256: createHash("sha256")
        .update(readFileSync("src/chat/catalog-memory.ts"))
        .digest("hex"),
      node: process.version,
      samples,
      serializedFixtureDelayMs: delayMs,
      requestsPerBurst: requests,
      ...output,
      warmToolPresentation: presentation,
      limits:
        "Controlled serialized backend and schema-presentation fixtures, not actual provider/model/Tailscale latency or a live T3 Code comparison. No model turns or account actions.",
    },
    null,
    2,
  ),
);
