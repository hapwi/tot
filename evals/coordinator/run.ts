// Replays small fake Tot conversations against Tot's real coordinator instructions and tools, and
// checks how the model uses them. Tool calls get canned results; nothing runs on this machine.
//
//   node evals/coordinator/run.ts --context           sizes of the instructions and tools (no key)
//   node evals/coordinator/run.ts --dry-run --case X  print one request body (no key)
//   node evals/coordinator/run.ts [--case a,b] [--samples 2] [--model claude-opus-5-5] [--effort medium]
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Store } from "../../src/store.ts";
import { providerInstructions } from "../../src/provider/instructions.ts";
import { coordinatorTools } from "../../src/provider/coordinator.ts";
import { requestTool } from "../../src/chat/requests.ts";
import { check, parseCases, type EvalCase, type Transcript } from "./checks.ts";

const here = dirname(fileURLToPath(import.meta.url));
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const text = { type: "string" };

// Project and delegation tools reach Tot from the bundled T3 backend at runtime. These carry the
// pinned descriptions (vendor/tot-chat after patch 0028) with the arguments Tot's cases use.
const routedTools = [
  {
    name: "worker_t3_project_list",
    description: "List projects. Pages can shift.",
    inputSchema: object({ cursor: { type: "integer" }, limit: { type: "integer" } }),
  },
  {
    name: "worker_t3_thread_launch",
    description:
      "Create one new top-level thread, bound to its workspace before the agent starts. Task in `message`. Omit `projectId`, model and modes to inherit yours. No retry key: after an error or lost reply, check `t3_thread_list` before retrying. Mention it with its `link`. Pass the `briefId` from tot_prepare_brief for a new assignment.",
    inputSchema: object({ projectId: text, briefId: text, message: text, title: text }),
  },
  {
    name: "worker_t3_thread_send",
    description:
      "Send a message to any thread. `mode:'auto'` starts an idle thread, steers a running turn, or queues. In your reply, name it as its `link` verbatim.",
    inputSchema: object(
      { threadId: text, message: text, mode: { enum: ["auto", "queue", "steer", "restart"] } },
      ["threadId", "message"],
    ),
  },
  {
    name: "delegate_task",
    description:
      "Start one child agent with only `task`. No parent history. Keep `taskId` for `task_status` and `task_cancel`.",
    inputSchema: object(
      { task: text, mode: { enum: ["sync", "async"] }, clientRequestId: text },
      ["task"],
    ),
  },
];

/** What Tot's coordinator is given in production: its instructions and its tool catalog. */
export function coordinatorContext() {
  const directory = mkdtempSync(join(tmpdir(), "tot-eval-"));
  const store = new Store(directory);
  try {
    store.set("coordinator-backend", "tot-t3");
    const system = providerInstructions(store).text;
    const tools = [
      ...coordinatorTools.filter((tool) => !["tot_chat_handoff_ack", "tot_route"].includes(tool.name)),
      requestTool,
      ...routedTools,
    ].map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as { type: "object"; [key: string]: unknown },
    }));
    return { system, tools };
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

export function loadCases(selected?: string[]) {
  const dir = join(here, "cases");
  const cases = readdirSync(dir)
    .filter((file) => file.endsWith(".ndjson"))
    .sort()
    .flatMap((file) => parseCases(readFileSync(join(dir, file), "utf8"), file));
  const ids = new Set(cases.map((item) => item.id));
  if (ids.size !== cases.length) throw new Error("Case ids must be unique.");
  if (!selected?.length) return cases;
  for (const id of selected) if (!ids.has(id)) throw new Error(`Unknown case ${id}.`);
  return cases.filter((item) => selected.includes(item.id));
}

function requestBody(context: ReturnType<typeof coordinatorContext>, testCase: EvalCase, model: string, effort: string) {
  return {
    model,
    max_tokens: 16000,
    thinking: { type: "adaptive" as const },
    output_config: { effort: effort as "low" | "medium" | "high" | "xhigh" | "max" },
    // Tools render before the system prompt, so one breakpoint here caches both for every case.
    system: [{ type: "text" as const, text: context.system, cache_control: { type: "ephemeral" as const } }],
    tools: context.tools,
    messages: testCase.messages.map((message) => ({ role: message.role, content: message.content })),
  };
}

async function replay(
  client: import("@anthropic-ai/sdk").default,
  context: ReturnType<typeof coordinatorContext>,
  testCase: EvalCase,
  options: { model: string; effort: string; maxSteps: number },
): Promise<Transcript & { usage: { input: number; cached: number; output: number } }> {
  const body = requestBody(context, testCase, options.model, options.effort);
  const messages: import("@anthropic-ai/sdk").default.MessageParam[] = [...body.messages];
  const transcript: Transcript = { calls: [], text: "" };
  const usage = { input: 0, cached: 0, output: 0 };
  for (let step = 0; step < options.maxSteps; step++) {
    const response = await client.messages.create({ ...body, messages });
    usage.input += response.usage.input_tokens;
    usage.cached += response.usage.cache_read_input_tokens ?? 0;
    usage.output += response.usage.output_tokens;
    if (response.stop_reason === "refusal") throw new Error(`${testCase.id}: the model refused`);
    // Append the full content so thinking blocks stay attached to their tool calls.
    messages.push({ role: "assistant", content: response.content });
    const results: import("@anthropic-ai/sdk").default.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type === "text") transcript.text += `${block.text}\n`;
      if (block.type === "tool_use") {
        const input = (block.input ?? {}) as Record<string, unknown>;
        transcript.calls.push({ name: block.name, input });
        const mock = testCase.mocks?.[block.name] ?? { ok: true };
        results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(mock) });
      }
    }
    // All results for one turn go back in a single user message.
    if (response.stop_reason !== "tool_use" || !results.length) break;
    messages.push({ role: "user", content: results });
  }
  return { ...transcript, usage };
}

async function main() {
  const { values } = parseArgs({
    options: {
      case: { type: "string" },
      samples: { type: "string", default: "2" },
      model: { type: "string", default: "claude-opus-5-5" },
      effort: { type: "string", default: "medium" },
      "max-steps": { type: "string", default: "8" },
      out: { type: "string" },
      context: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const context = coordinatorContext();
  if (values.context) {
    const tools = context.tools.map((tool) => ({
      name: tool.name,
      characters: tool.description.length + JSON.stringify(tool.input_schema).length,
    }));
    console.log(
      JSON.stringify(
        {
          instructionBytes: Buffer.byteLength(context.system),
          tools: tools.length,
          toolCharacters: tools.reduce((sum, tool) => sum + tool.characters, 0),
          largest: tools.sort((a, b) => b.characters - a.characters).slice(0, 8),
        },
        null,
        2,
      ),
    );
    return;
  }
  const cases = loadCases(values.case?.split(","));
  if (values["dry-run"]) {
    for (const testCase of cases)
      console.log(JSON.stringify(requestBody(context, testCase, values.model!, values.effort!), null, 2));
    return;
  }
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic();
  const samples = Math.max(1, Number(values.samples));
  const rows: unknown[] = [];
  let failed = 0;
  for (const testCase of cases) {
    const outcomes: string[][] = [];
    for (let sample = 0; sample < samples; sample++) {
      const transcript = await replay(client, context, testCase, {
        model: values.model!,
        effort: values.effort!,
        maxSteps: Number(values["max-steps"]),
      });
      const failures = check(testCase, transcript);
      outcomes.push(failures);
      rows.push({ id: testCase.id, sample, model: values.model, failures, ...transcript });
    }
    const passed = outcomes.filter((failures) => !failures.length).length;
    if (passed < samples) failed++;
    console.log(`${passed === samples ? "PASS" : "FAIL"} ${testCase.id} (${passed}/${samples})`);
    for (const failures of outcomes) for (const failure of failures) console.log(`  - ${failure}`);
  }
  if (values.out) {
    mkdirSync(values.out, { recursive: true });
    writeFileSync(join(values.out, "results.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  }
  console.log(`${cases.length - failed}/${cases.length} cases passed every sample.`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
