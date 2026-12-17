import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compactCatalog, backendCatalogArgs } from "../src/chat/compact-catalog.ts";
import { coordinatorTool, projectTool } from "../src/chat/tool-routing.ts";
import { isReadTool, nativeToolAllowed, projectToolAllowed } from "../src/tool-boundaries.ts";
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
  assert.equal(((await read("model-88")).structuredContent as any)?.unchanged, true);
  assert.equal(((await read("model-77")).structuredContent as any)?.unchanged, undefined);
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
  for (const classify of [nativeToolAllowed, projectToolAllowed, isReadTool]) {
    assert.equal(classify("read_pull_request_guide"), true);
    assert.equal(classify("write_pull_request_guides"), false);
  }
  for (const deviceTool of ["device_open", "device_screenshot", "device_close"]) {
    assert.equal(nativeToolAllowed(deviceTool), true);
    assert.equal(projectToolAllowed(deviceTool), false);
  }
  const launch = projectTool({ ...tool, name: "t3_thread_launch" });
  assert.match(launch.description!, /normally get an isolated worktree/);
  const send = {
    ...tool,
    name: "t3_thread_send",
    inputSchema: { type: "object", properties: { threadId: { type: "string" }, mode: { enum: ["auto", "queue"] } } },
  };
  const followup = projectTool(send);
  assert.equal(followup.name, "worker_t3_thread_send");
  for (const routed of [followup, coordinatorTool(send)])
    assert.deepEqual(routed.inputSchema?.properties, { threadId: { type: "string" } });
  assert.match(followup.description!, /only the changed instruction/);
});

test("owned backend keeps bounded Tot instructions and native tool contracts", async (t) => {
  const previous = process.env.TOT_CHAT_GATEWAY_URL;
  process.env.TOT_CHAT_GATEWAY_URL = "http://fixture";
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
    else process.env.TOT_CHAT_GATEWAY_URL = previous;
  });
  const { T3_CODE_ORCHESTRATION_INSTRUCTIONS, T3_CODE_BROWSER_TOOL_INSTRUCTIONS } =
    await import("../backend/packages/provider-core/src/server/orchestrationInstructions.ts");
  const text = T3_CODE_ORCHESTRATION_INSTRUCTIONS + T3_CODE_BROWSER_TOOL_INSTRUCTIONS;
  assert.ok(text.length < 3000);
  assert.match(text, /discover capabilities only/i);
  assert.match(text, /Do not substitute spawn_agent/);
  assert.match(text, /never poll running tasks/i);
  assert.match(text, /no silent device fallback/);
  for (const toolkit of [
    "attachment",
    "device",
    "environment",
    "orchestrator",
    "preview",
    "thread",
    "worktree",
  ]) {
    const tools = readFileSync(
      join("backend/apps/server/src/mcp/toolkits", toolkit, "tools.ts"),
      "utf8",
    );
    assert.match(tools, /Tool\.make\(/);
    assert.match(tools, /parameters:/);
    assert.match(tools, /dependencies/);
  }
  t.diagnostic(`Tot orchestration and browser instructions: ${text.length} characters`);
});

test("warm project tool catalogs reuse presentation and refresh schemas and environment choices", async (t) => {
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  let remotes: string[] = [];
  const bridge = new WorkerMcp({ worker: { roles: { registry: () => ({ remotes }) } } } as never);
  let schemaReads = 0;
  type Schema = { type: string; properties?: Record<string, unknown> };
  let tools: { name: string; readonly inputSchema: Schema }[] = [
    {
      name: "t3_thread_launch",
      get inputSchema(): Schema {
        schemaReads++;
        return { type: "object", properties: {} };
      },
    },
  ];
  t.mock.method(bridge, "rawTools", async () => tools);
  const first = await bridge.tools();
  const initialReads = schemaReads;
  for (let index = 0; index < 10; index++) assert.equal(await bridge.tools(), first);
  assert.equal(schemaReads, initialReads, "warm reads do not rebuild provider schemas");
  assert.equal((first[0].inputSchema as Schema | undefined)?.properties?.environmentId, undefined);
  remotes = ["other-computer"];
  const remote = await bridge.tools();
  assert.notEqual(remote, first);
  assert.ok((remote[0].inputSchema as Schema | undefined)?.properties?.environmentId);
  tools = [
    {
      name: "t3_project_read",
      inputSchema: { type: "object", properties: { projectId: { type: "string" } } },
    },
  ];
  const refreshed = await bridge.tools();
  assert.notEqual(refreshed, remote);
  assert.equal(refreshed[0].name, "t3_project_read");
  assert.deepEqual((refreshed[0].inputSchema as Schema | undefined)?.properties?.projectId, {
    type: "string",
  });
});

test("a rotated worker credential does not join a previous schema discovery", async () => {
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  const before = Promise.withResolvers<{ tools: { name: string }[] }>();
  let credentialId = "old";
  const loads: string[] = [];
  const bridge = new WorkerMcp({ worker: {
    connection: () => ({ environmentId: "worker", credentialId }),
    rpc: async () => {
      loads.push(credentialId);
      return credentialId === "old" ? before.promise : { tools: [{ name: "t3_project_read" }] };
    },
  } } as never);
  const stale = bridge.tools();
  const staleResult = Promise.allSettled([stale]);
  credentialId = "new";
  const fresh = bridge.tools();
  before.resolve({ tools: [{ name: "t3_project_list" }] });
  assert.deepEqual((await fresh).map(({ name }) => name), ["t3_project_read"]);
  assert.deepEqual(loads, ["old", "new"]);
  assert.equal((await staleResult)[0].status, "rejected");
  assert.deepEqual((await bridge.tools()).map(({ name }) => name), ["t3_project_read"]);
  assert.deepEqual(loads, ["old", "new"], "a warm read must not fetch again");
});

test("a tool catalog does not apply an old cursor under replacement credentials", async () => {
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  const page = Promise.withResolvers<{ tools: { name: string }[]; nextCursor: string }>();
  let credentialId = "first";
  const requests: [string, string | null][] = [];
  const bridge = new WorkerMcp({
    worker: {
      connection: () => ({ environmentId: "worker", credentialId }),
      rpc: async (_method: string, { cursor }: { cursor?: string }) => {
        requests.push([credentialId, cursor ?? null]);
        return credentialId === "first" && !cursor
          ? page.promise
          : { tools: [{ name: "t3_project_read" }] };
      },
    },
  } as never);
  const stale = assert.rejects(bridge.rawTools(), /connection changed during tool discovery/);
  credentialId = "replacement";
  page.resolve({ tools: [{ name: "t3_project_list" }], nextCursor: "first-cursor" });
  await stale;
  assert.deepEqual(await bridge.rawTools(), [{ name: "t3_project_read" }]);
  assert.deepEqual(requests, [["first", null], ["replacement", null]]);
});
