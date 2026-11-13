// Isolated installed-Codex acceptance: native HTTP history fork, then process restart.
// Uses only a temporary home and loopback Responses fixture; no user accounts or threads.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
const binary = process.env.TOT_CODEX_TEST_BINARY;
assert.ok(binary, "Set TOT_CODEX_TEST_BINARY to the installed Codex binary");
const home = await mkdtemp(join(tmpdir(), "tot-stream-repro-"));
let upgrades = 0,
  requests = 0;
const server = createServer((req, res) => {
  if (req.url != "/responses") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  requests++;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const response = {
    id: "resp_fixture",
    object: "response",
    status: "completed",
    output: [
      {
        type: "message",
        id: "msg_fixture",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "OK", annotations: [] }],
      },
    ],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  for (const event of [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: response.output[0] },
    {
      type: "response.output_text.delta",
      item_id: "msg_fixture",
      output_index: 0,
      content_index: 0,
      delta: "OK",
    },
    { type: "response.output_item.done", output_index: 0, item: response.output[0] },
    { type: "response.completed", response },
  ])
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end();
});
server.on("upgrade", (req, socket) => {
  upgrades++;
  socket.destroy();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
await writeFile(
  join(home, "config.toml"),
  `model="gpt-5.4"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="${url}"\nwire_api="responses"\nsupports_websockets=false\n`,
);
let child;
function start(launchArgs = []) {
  child = spawn(binary, ["app-server", ...launchArgs], {
    cwd: home,
    env: { PATH: process.env.PATH, CODEX_HOME: home },
    stdio: ["pipe", "pipe", "ignore"],
  });
  attach();
}
let id = 0;
const pending = new Map(),
  notices = [];
function attach() {
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const m = JSON.parse(line);
      if (m.id != null && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.reject(m.error);
        else p.resolve(m.result);
      } else notices.push(m);
    } catch {}
  });
}
start();
const call = (method, params) =>
  new Promise((resolve, reject) => {
    const key = ++id;
    pending.set(key, { resolve, reject });
    child.stdin.write(JSON.stringify({ id: key, method, params }) + "\n");
  });
const timeout = setTimeout(() => {
  console.error("TIMEOUT", notices.slice(-4));
  child.kill();
  server.close();
  process.exit(1);
}, 45000);
try {
  await call("initialize", {
    clientInfo: { name: "tot-stream-repro", version: "1" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
  const { thread } = await call("thread/start", {
    cwd: home,
    model: "gpt-5.4",
    approvalPolicy: "never",
  });
  const { turn } = await call("turn/start", {
    threadId: thread.id,
    input: [{ type: "text", text: "Reply OK" }],
  });
  while (!notices.some((m) => m.method === "turn/completed" && m.params.turn.id === turn.id))
    await new Promise((r) => setTimeout(r, 50));
  const transport = {
    modelProvider: "tot_openai_http",
    config: {
      model_provider: "tot_openai_http",
      "model_providers.tot_openai_http": {
        name: "OpenAI",
        base_url: url,
        wire_api: "responses",
        requires_openai_auth: false,
        supports_websockets: false,
      },
    },
  };
  const launch = [
    "-c",
    'model_provider="tot_openai_http"',
    "-c",
    `model_providers.tot_openai_http={name="OpenAI",base_url="${url}",wire_api="responses",requires_openai_auth=false,supports_websockets=false}`,
  ];
  const originalExit = once(child, "exit");
  child.kill();
  await originalExit;
  start(launch);
  await call("initialize", {
    clientInfo: { name: "tot-stream-repro", version: "1" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
  const fork = await call("thread/fork", { threadId: thread.id, ...transport });
  console.log(
    "FORK",
    JSON.stringify({
      id: fork.thread.id,
      provider: fork.thread.modelProvider,
      model: fork.model,
      count: fork.thread.turns?.length,
    }),
  );
  const exited = once(child, "exit");
  child.kill();
  await exited;
  // The process must use the same provider identity on every subsequent restart.
  start(launch);
  await call("initialize", {
    clientInfo: { name: "tot-stream-repro", version: "1" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
  const resumed = await call("thread/resume", { threadId: fork.thread.id, ...transport });
  const next = await call("turn/start", {
    threadId: fork.thread.id,
    input: [{ type: "text", text: "Reply OK again" }],
  });
  while (!notices.some((m) => m.method === "turn/completed" && m.params.turn.id === next.turn.id))
    await new Promise((r) => setTimeout(r, 50));
  const read = await call("thread/read", { threadId: fork.thread.id, includeTurns: true });
  assert.equal(upgrades, 0);
  assert.equal(requests, 2);
  assert.equal(read.thread.turns.length, 2);
  console.log(
    "RESUMED",
    JSON.stringify({
      provider: resumed.thread.modelProvider,
      upgrades,
      requests,
      turns: read.thread.turns.length,
    }),
  );
} finally {
  clearTimeout(timeout);
  const exited = once(child, "exit");
  child.kill();
  await exited;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(home, { recursive: true, force: true });
}
