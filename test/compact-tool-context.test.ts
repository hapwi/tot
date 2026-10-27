import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { compactCatalog, backendCatalogArgs } from "../src/chat/compact-catalog.ts";
import { coordinatorTool, projectTool } from "../src/chat/tool-routing.ts";
import { CatalogMemory, withFreshCatalog } from "../src/chat/catalog-memory.ts";

const models = Array.from({ length: 100 }, (_, index) => ({
  id: `model-${index}`,
  label: `Model ${index}`,
  options: [
    {
      id: "effort",
      label: "Reasoning effort",
      type: "select",
      currentValue: "high",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High", isDefault: true },
      ],
    },
    { id: "fastMode", type: "boolean", currentValue: false, label: "Fast mode" },
  ],
}));
const catalog = () => ({
  structuredContent: {
    inheritedProviderInstanceId: "cursor",
    inheritedModel: "model-99",
    runtimeMode: "approval-required",
    providers: [
      {
        providerInstanceId: "cursor",
        driverKind: "cursor",
        models,
        canRunChildTask: true,
        runtimeModes: ["approval-required", "full-access"],
        constraints: [],
      },
    ],
  },
  content: [{ type: "text" as const, text: JSON.stringify(models) }],
});

test("catalog presentation is bounded and searchable without mutating discovery or allowed settings", () => {
  const raw = catalog(),
    saved = JSON.stringify(raw),
    result = compactCatalog(raw, {});
  const provider = (result.structuredContent as any).providers[0];
  assert.equal(provider.models.length, 9);
  assert.equal(provider.omittedModels, 91);
  assert.equal(
    provider.models.at(-1).id,
    "model-99",
    "keep the inherited model beyond the first eight",
  );
  assert.deepEqual(provider.models[0].options, [
    { id: "effort", values: ["low", "high"], default: "high" },
    { id: "fastMode", values: [false, true], default: false },
  ]);
  assert.deepEqual(provider.runtimeModes, raw.structuredContent.providers[0].runtimeModes);
  assert.equal((result.structuredContent as any).runtimeMode, "approval-required");
  assert.deepEqual(
    (compactCatalog(raw, { search: "model-88" }).structuredContent as any).providers[0].models.map(
      (m: any) => m.id,
    ),
    ["model-88"],
  );
  assert.equal(
    JSON.stringify(raw),
    saved,
    "composer/discovery retains the full unmodified catalog",
  );
  assert.deepEqual(
    JSON.parse(result.content![0].text!),
    result.structuredContent,
    "text must not repeat the large catalog",
  );
  const official = {
    ...raw,
    structuredContent: {
      ...raw.structuredContent,
      providers: [{ ...raw.structuredContent.providers[0], driverKind: "codex" }],
    },
  };
  assert.equal(
    (compactCatalog(official, {}).structuredContent as any).providers[0].models.length,
    100,
  );
  const error = { ...raw, isError: true };
  assert.equal(compactCatalog(error, {}), error);
});

test("catalog search supports pinned/newer schemas and query-scoped caching", async () => {
  const pinned = {
    name: "orchestrator_capabilities",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  };
  const advertised = withFreshCatalog(pinned);
  assert.deepEqual(Object.keys(advertised.inputSchema!.properties!), ["search", "fresh"]);
  assert.deepEqual(backendCatalogArgs({ search: "grok", fresh: true }, pinned), {});
  assert.deepEqual(backendCatalogArgs({ search: "grok", fresh: true }, advertised), {
    search: "grok",
  });
  const cache = new CatalogMemory();
  let loads = 0;
  const read = (search: string, fresh = false) =>
    cache.read("native:one", "run", { search }, fresh, async () => {
      loads++;
      return catalog();
    });
  await read("model-88");
  assert.equal((await read("model-88")).structuredContent?.unchanged, true);
  assert.equal((await read("model-77")).structuredContent?.unchanged, undefined);
  assert.equal(loads, 2);
  await read("model-88", true);
  assert.equal(loads, 3);
});

test("private-child and project routing preserve input contracts and ownership routes", () => {
  const tool = {
    name: "delegate_task",
    description: "Old native preference",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: { task: { type: "string" }, runtimeMode: { enum: ["approval-required"] } },
    },
  };
  assert.equal(coordinatorTool(tool).inputSchema, tool.inputSchema);
  assert.match(coordinatorTool(tool).description!, /no project needed/);
  assert.match(coordinatorTool(tool).description!, /no catalog lookup needed/);
  assert.match(coordinatorTool(tool).description!, /Do not substitute spawn_agent/);
  const followup = projectTool({ ...tool, name: "t3_thread_send" });
  assert.equal(followup.name, "worker_t3_thread_send");
  assert.equal(followup.inputSchema, tool.inputSchema);
  assert.match(followup.description!, /only the changed instruction/);
});

test("all patches apply without fuzz and compact text preserves pinned schemas and handlers", (t) => {
  const vendor = "vendor/tot-chat",
    pin = JSON.parse(readFileSync(join(vendor, "SOURCE.json"), "utf8"));
  assert.equal(
    createHash("sha256")
      .update(readFileSync(join(vendor, pin.archive)))
      .digest("hex"),
    pin.sha256,
  );
  const patches = readdirSync(join(vendor, "patches"))
    .filter((p) => p.endsWith(".patch"))
    .sort();
  const paths = [
    ...new Set(
      patches.flatMap((p) =>
        readFileSync(join(vendor, "patches", p), "utf8")
          .split("\n")
          .filter((s) => s.startsWith("+++ b/"))
          .map((s) => s.slice(6)),
      ),
    ),
  ];
  const dir = mkdtempSync(join(tmpdir(), "tot-compact-patch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const present = new Set(
    execFileSync("tar", ["-tzf", join(vendor, pin.archive)], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    })
      .trim()
      .split("\n"),
  );
  execFileSync("tar", [
    "-xzf",
    join(vendor, pin.archive),
    "-C",
    dir,
    ...paths.filter((p) => present.has(p)),
  ]);
  const before = new Map<string, string>();
  const changed = readFileSync(join(vendor, "patches/0028-compact-tool-context.patch"), "utf8")
    .split("\n")
    .filter((s) => s.startsWith("+++ b/"))
    .map((s) => s.slice(6));
  for (const patch of patches) {
    if (patch.startsWith("0028-"))
      for (const p of changed) before.set(p, readFileSync(join(dir, p), "utf8"));
    execFileSync("patch", ["--batch", "--fuzz=0", "--forward", "-p1", "-d", dir], {
      input: readFileSync(join(vendor, "patches", patch)),
      stdio: "pipe",
    });
  }
  const stripDescriptions = (s: string) =>
    s.replace(/description:\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, 'description: ""');
  for (const p of changed.filter((p) => p.endsWith("/tools.ts")))
    assert.equal(
      stripDescriptions(readFileSync(join(dir, p), "utf8")),
      stripDescriptions(before.get(p)!),
      p,
    );
  const p = "packages/provider-core/src/server/orchestrationInstructions.ts",
    source = readFileSync(join(dir, p), "utf8");
  const suffix = "const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS";
  assert.equal(
    source.slice(source.indexOf(suffix)),
    before.get(p)!.slice(before.get(p)!.indexOf(suffix)),
  );
  const evaluate = (text: string) =>
    new Function(
      "process",
      stripTypeScriptTypes(text).replace(/^export /gm, "") +
        "\nreturn T3_CODE_ORCHESTRATION_INSTRUCTIONS + T3_CODE_BROWSER_TOOL_INSTRUCTIONS;",
    )({ env: { TOT_CHAT_GATEWAY_URL: "http://fixture" } });
  const oldText = evaluate(before.get(p)!),
    newText = evaluate(source);
  assert.ok(newText.length < oldText.length);
  assert.match(newText, /discover capabilities only/i);
  assert.match(newText, /Do not substitute spawn_agent/);
  t.diagnostic(
    JSON.stringify({
      totOrchestrationCharsBefore: oldText.length,
      totOrchestrationCharsAfter: newText.length,
    }),
  );
});
