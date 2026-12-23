// Disposable compiled-host comparison of live Codex context-window usage against TypeScript.
// Exercises the full path from offline Codex app-server stdio through V2 projections,
// native rollout replay, HTTP meter & report endpoints, per-run usage preservation,
// stale updates, switching conversations, unavailable limits, paired access, and restart.
// Uses only an offline Codex peer and temporary directories.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { contextReport, contextUsage } from "../../src/chat/context-usage.ts";
import { Store } from "../../src/store.ts";
import { usageSummary } from "../../src/run-usage.ts";

const binary = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), "tot-context-usage-"));
const codexHome = join(cwd, "codex-home");
const repo = join(cwd, "project-alpha");
mkdirSync(codexHome, { recursive: true });
mkdirSync(repo, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
writeFileSync(join(repo, "README.md"), "alpha\n");
execFileSync("git", ["add", "README.md"], { cwd: repo });
execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "init"], { cwd: repo });

const peer = join(cwd, "codex-peer");
writeFileSync(peer, `#!/usr/bin/python3 -u
import json, os, sys, time
from pathlib import Path

assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]
state_dir = Path(os.environ["TOT_CTX_PEER_DIR"])
codex_home = Path(os.environ["CODEX_HOME"])

def read(method=None):
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    frame = json.loads(line)
    if method is not None:
        assert frame["method"] == method, (method, frame)
    return frame

def send(obj):
    print(json.dumps(obj, ensure_ascii=False), flush=True)

def breakdown(inp, cached, out, reason=0, cw=None):
    b = {
        "totalTokens": inp + out,
        "inputTokens": inp,
        "cachedInputTokens": cached,
        "outputTokens": out,
        "reasoningOutputTokens": reason,
    }
    if cw is not None:
        b["cacheWriteInputTokens"] = cw
    return b

def make_uuidv7(seq):
    ms = int(time.time() * 1000)
    h = f"{ms:012x}"
    return f"{h[:8]}-{h[8:12]}-7000-8000-{seq:012x}"

def wait_flag(name):
    p = state_dir / name
    while not p.exists():
        time.sleep(0.02)

init = read("initialize")
send({"id": init["id"], "result": {"userAgent": "offline-context/0.171.0"}})
read("initialized")

req = read()
if req["method"] == "account/read":
    send({"id": req["id"], "result": {"account": {"type": "chatgpt", "email": "offline@example.invalid"}, "requiresOpenaiAuth": True}})
    req = read("model/list")
if req["method"] == "model/list":
    send({"id": req["id"], "result": {"data": [{"model": "offline", "displayName": "Offline", "isDefault": True}], "nextCursor": None}})
    req = read()

assert req["method"] in ("thread/start", "thread/resume"), req
native_thread = req["params"].get("threadId")
if not native_thread:
    seq_file = state_dir / "thread-seq"
    seq = int(seq_file.read_text()) + 1 if seq_file.exists() else 1
    seq_file.write_text(str(seq))
    native_thread = make_uuidv7(seq)
send({"id": req["id"], "result": {"thread": {"id": native_thread}}})

turn_req = read("turn/start")
prompt = ""
for item in turn_req["params"].get("input", []):
    if item.get("type") == "text":
        prompt += item.get("text", "")

turn_seq_file = state_dir / "turn-seq"
tseq = int(turn_seq_file.read_text()) + 1 if turn_seq_file.exists() else 1
turn_seq_file.write_text(str(tseq))
native_turn = f"native-turn-{tseq}"

if "MAIN_LIVE_AND_STALE" in prompt:
    # Interleaved late update from a prior turn BEFORE turn/start ack:
    # must move per-run baseline (1000/500/100) WITHOUT polluting live contextUsage.
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": "native-turn-prior",
        "tokenUsage": {"total": breakdown(1000, 500, 100), "last": breakdown(1000, 500, 100), "modelContextWindow": 200000}
    }})
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Foreign thread update must be ignored for both live context and per-run usage.
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": "019c235f-b200-7000-8000-999999999999", "turnId": native_turn,
        "tokenUsage": {"total": breakdown(88888, 0, 11111), "last": breakdown(88888, 0, 11111), "modelContextWindow": 200000}
    }})
    # Step 1 while turn is actively running: last=12000 (10000 in, 4000 cached, 2000 out, 300 reason), limit=200000.
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(11000, 4500, 2100, 300), "last": breakdown(10000, 4000, 2000, 300), "modelContextWindow": 200000}
    }})
    # Stale update for an older turnId while still running: must NOT overwrite live 12000 reading.
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": "native-turn-stale",
        "tokenUsage": {"total": breakdown(11000, 4500, 2100, 300), "last": breakdown(77777, 0, 22222, 0), "modelContextWindow": 999999}
    }})
    send({"method": "item/agentMessage/delta", "params": {
        "threadId": native_thread, "turnId": native_turn, "itemId": "m-live-1", "delta": "Working on it... "
    }})
    (state_dir / "main-step1-ready").write_text(json.dumps({"thread": native_thread, "turn": native_turn}))
    wait_flag("main-release-step2")

    # Step 2 (compaction reset): total resets lower to 4500 (3800 in, 1200 cached, 700 out, 150 reason), limit=200000.
    # Live context drops to 4500 while per-run usage sums Step 1 (10000/4000/2000/300) + Step 2 (3800/1200/700/150) = 13800/5200/2700/450!
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(3800, 1200, 700, 150), "last": breakdown(3800, 1200, 700, 150), "modelContextWindow": 200000}
    }})
    # Also launch a delegated worker so we can verify worker context separately.
    send({"id": 1, "method": "item/tool/call", "params": {
        "threadId": native_thread, "turnId": native_turn, "tool": "tot_projects", "callId": "c-proj", "arguments": {}
    }})
    proj_reply = json.loads(sys.stdin.readline())
    assert proj_reply["result"]["success"], proj_reply
    pid = json.loads(proj_reply["result"]["contentItems"][0]["text"])["projects"][0]["projectId"]
    send({"id": 2, "method": "item/tool/call", "params": {
        "threadId": native_thread, "turnId": native_turn, "tool": "worker_t3_thread_launch", "callId": "c-launch",
        "arguments": {"projectId": pid, "task": "WORKER_CTX_TURN", "title": "Inspect context", "clientRequestId": "req-ctx-w1", "isolation": "shared"}
    }})
    launch_reply = json.loads(sys.stdin.readline())
    assert launch_reply["result"]["success"], launch_reply
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-live-1", "phase": "final_answer", "text": "Working on it... Done with secret alpha."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "MAIN_UNAVAILABLE_LIMIT" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Turn 2 reports usage with modelContextWindow: None (unavailable limit) and writes a matching native rollout.
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    y, m, d = now_iso[:4], now_iso[5:7], now_iso[8:10]
    rdir = codex_home / "sessions" / y / m / d
    rdir.mkdir(parents=True, exist_ok=True)
    rpath = rdir / f"rollout-{y}-{m}-{d}T00-00-00-{native_thread}.jsonl"
    rollout_lines = [
        {"type": "session_meta", "payload": {"id": native_thread, "base_instructions": {"text": "secret base rules"}}},
        {"type": "turn_context", "payload": {"turn_id": native_turn}},
        {"type": "response_item", "payload": {"type": "additional_tools", "tools": [
            {"name": "mcp__tot", "tools": [
                {"name": "tot_browser_open", "description": "secret browser tool"},
                {"name": "tot_project_read", "description": "secret project tool"}
            ]}
        ]}},
        {"type": "response_item", "payload": {"type": "message", "role": "developer", "content": [
            {"text": "secret base rules"},
            {"text": "<skills_instructions>secret skill text"}
        ]}},
        {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"text": "secret user prompt"}]}},
        {"type": "response_item", "payload": {"type": "function_call", "name": "exec_command", "arguments": "secret cmd", "call_id": "call-1"}},
        {"type": "response_item", "payload": {"type": "function_call_output", "call_id": "call-1", "output": "secret cmd output"}},
        {"type": "event_msg", "timestamp": now_iso, "payload": {"type": "token_count", "info": {
            "last_token_usage": {"total_tokens": 6200, "input_tokens": 5000, "cached_input_tokens": 2500, "output_tokens": 1200, "reasoning_output_tokens": 400},
            "total_token_usage": {"total_tokens": 10700}
        }}}
    ]
    rpath.write_text("\\n".join(json.dumps(x) for x in rollout_lines) + "\\n")
    (state_dir / "main-rollout-path").write_text(str(rpath))
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(8800, 3700, 1900, 550), "last": breakdown(5000, 2500, 1200, 400), "modelContextWindow": None}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-unavail-2", "phase": "final_answer", "text": "Limit unavailable."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "WORKER_CTX_TURN" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(1400, 600, 300, 80), "last": breakdown(1400, 600, 300, 80), "modelContextWindow": 128000}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-w-1", "phase": "final_answer", "text": "Worker secret output."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "PROJECT_CTX_TURN" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Project chat omits modelContextWindow completely (unavailable limit).
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(2200, 900, 400, 50), "last": breakdown(2200, 900, 400, 50)}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-p-1", "phase": "final_answer", "text": "Project secret output."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
else:
    # Background worker report turn on main chat: no modelContextWindow -> keeps turn 3 clean.
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(5100, 2600, 1250, 410), "last": breakdown(5100, 2600, 1250, 410), "modelContextWindow": 200000}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": f"m-bg-{tseq}", "phase": "final_answer", "text": "Worker reported."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
`, { mode: 0o700 });

async function startHost() {
  const child = spawn(binary, [], {
    cwd,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: cwd,
      CODEX_HOME: codexHome,
      TZ: "UTC",
      TOT_BLOOD_CODEX: peer,
      TOT_BLOOD_PORT: "0",
      TOT_CTX_PEER_DIR: cwd,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  const [origin] = await once(createInterface({ input: child.stdout }), "line", { signal: AbortSignal.timeout(8000) });
  return {
    origin,
    async stop() {
      child.kill("SIGTERM");
      await exit;
    },
  };
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await delay(50);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

const req = async (origin, method, path, body, extraHeaders = {}) => {
  const headers = { origin, ...extraHeaders };
  if (method !== "GET") {
    headers["X-Tot-Request"] = "1";
    headers["content-type"] = "application/json";
  }
  const r = await fetch(origin + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await r.text();
  return { status: r.status, headers: r.headers, data: text ? JSON.parse(text) : null };
};

const readDb = (name, fn) => {
  const db = new DatabaseSync(join(cwd, name), { readOnly: true, timeout: 3000 });
  try { return fn(db); } finally { db.close(); }
};

// Build exact TypeScript ChatOutput5 projection directly from the execution SQLite DB
// so we compare Blood's HTTP responses against src/chat/context-usage.ts on identical state.
function loadTsProjection(threadId) {
  return readDb("tot-dev.execution.sqlite", (db) => {
    const thread = JSON.parse(db.prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id=?").get(threadId).payload_json);
    const providerThreads = db.prepare("SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE thread_id=?").all(threadId).map(r => JSON.parse(r.payload_json));
    const providerTurns = db.prepare("SELECT payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id=? ORDER BY ordinal ASC").all(threadId).map(r => JSON.parse(r.payload_json));
    const messages = db.prepare("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY created_at ASC, message_id ASC").all(threadId).map(r => JSON.parse(r.payload_json));
    const turnItems = db.prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id=? ORDER BY ordinal ASC, turn_item_id ASC").all(threadId).map(r => JSON.parse(r.payload_json));
    return { thread, providerThreads, providerTurns, messages, turnItems };
  });
}

const tsProfiles = {
  contextHome: async (instanceId) => (instanceId === "codex" ? codexHome : undefined),
};

let host;
try {
  host = await startHost();
  const origin = host.origin;

  // 1. Fresh host before chat selection must return 404 for main context (meter and full).
  const beforeMeter = await req(origin, "GET", "/api/messages?view=context&meter=1");
  assert.equal(beforeMeter.status, 404, JSON.stringify(beforeMeter));
  const beforeFull = await req(origin, "GET", "/api/messages?view=context");
  assert.equal(beforeFull.status, 404, JSON.stringify(beforeFull));

  // 2. Setup native Codex selection and register project-alpha.
  const sel = await req(origin, "POST", "/api/chat/selection", {
    providerId: "codex", modelId: "offline", runtimeMode: "approval-required",
  });
  assert.equal(sel.status, 200, JSON.stringify(sel));
  const added = await req(origin, "POST", "/api/projects/add", { workspaceRoot: repo, title: "Alpha" });
  assert.equal(added.status, 200, JSON.stringify(added));
  const projectId = added.data.id;
  const envId = readDb("tot-dev.execution.sqlite", (db) => db.prepare("SELECT id FROM tot_environment").get().id);
  const mainThreadId = readDb("tot-dev.execution.sqlite", (db) => db.prepare("SELECT thread_id FROM tot_chat_origin").get().thread_id);
  const bot = (await req(origin, "GET", "/api/act-as")).data.projectBots.find((b) => b.projectId === projectId);
  assert(bot, "registered project bot missing");

  // Main chat right after selection (zero turns) returns 200 with null reading, matching TS.
  const emptyMeter = await req(origin, "GET", "/api/messages?view=context&meter=1");
  assert.equal(emptyMeter.status, 200);
  assert.deepEqual(emptyMeter.data, { used: null, limit: null });
  const emptyFull = await req(origin, "GET", "/api/messages?view=context");
  assert.equal(emptyFull.status, 200);
  assert.deepEqual(emptyFull.data, contextUsage(loadTsProjection(mainThreadId)));

  // Seed external thread + external run-usage receipt to verify preservation and non-leakage.
  await host.stop();
  const extReceipt = {
    environmentId: "ext-env-99",
    threadId: "ext-thread-99",
    runId: "ext-run-99",
    turnId: "ext-turn-99",
    status: "complete",
    inputTokens: 500,
    outputTokens: 50,
    hasSubagents: false,
    recordedAt: "2026-01-02T03:04:05.000Z",
  };
  {
    const hdb = new DatabaseSync(join(cwd, "tot-dev.sqlite"));
    hdb.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("run-usage:ext-keep", JSON.stringify(extReceipt));
    hdb.close();
    const edb = new DatabaseSync(join(cwd, "tot-dev.execution.sqlite"));
    edb.prepare(`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,active_provider_thread_id,created_at,updated_at,payload_json,provider_instance_id)
      VALUES('ext-thread-99',?,'External','codex','approval-required','default','pt-ext','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',
        json_object('id','ext-thread-99','activeProviderThreadId','pt-ext','historyOrigin','external'),'remote')`).run(projectId);
    edb.prepare(`INSERT INTO orchestration_v2_projection_provider_threads(provider_thread_id,thread_id,owner_node_id,provider,provider_session_id,status,updated_at,payload_json,driver,provider_instance_id)
      VALUES('pt-ext','ext-thread-99',NULL,'remote','ps-ext','idle','2026-01-01T00:00:00.000Z',
        '{"id":"pt-ext","driver":"codex","providerInstanceId":"remote","appThreadId":"ext-thread-99"}','codex','remote')`).run();
    edb.prepare(`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,run_attempt_id,ordinal,status,started_at,completed_at,payload_json)
      VALUES('turn-ext-99','ext-thread-99','pt-ext','n-ext',NULL,1,'completed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',
        '{"id":"turn-ext-99","providerThreadId":"pt-ext","ordinal":1,"tokenUsage":{"usedTokens":333,"maxTokens":9000,"inputTokens":300,"outputTokens":33,"updatedAt":"2026-01-01T00:00:00.000Z"}}')`).run();
    edb.close();
  }

  host = await startHost();
  const origin2 = host.origin;

  // 3. Pair a read-only device to verify paired access and later revocation.
  const inv = await req(origin2, "POST", "/api/machines/invite", { origin: origin2, label: "Tablet", access: "read" });
  assert.equal(inv.status, 200, JSON.stringify(inv));
  const instanceId = inv.data.instanceId;
  const ex = await req(origin2, "POST", "/pairing/exchange", { code: inv.data.code, deviceLabel: "Tablet" }, { "X-Tot-Instance": instanceId });
  assert.equal(ex.status, 201, JSON.stringify(ex));
  const readHeaders = { Authorization: `Bearer ${ex.data.accessToken}`, "X-Tot-Instance": instanceId };

  // 4. Start Main Chat Turn 1 (held mid-turn) -> verify LIVE reading while still running!
  const m1 = await req(origin2, "POST", "/api/message", { id: "ctx-main-turn-00001", text: "MAIN_LIVE_AND_STALE" });
  assert.equal(m1.status, 202, JSON.stringify(m1));

  // Wait until mid-turn live reading of 12000 / 200000 is visible BEFORE turn/completed.
  const liveMeter = await waitFor(async () => {
    const r = await req(origin2, "GET", "/api/messages?view=context&meter=1");
    return r.status === 200 && r.data?.used === 12000 ? r : null;
  }, "live mid-turn context meter 12000");
  assert.deepEqual(liveMeter.data, { used: 12000, limit: 200000 });
  assert.equal(liveMeter.headers.get("x-tot-instance"), instanceId);

  // Confirm turn is STILL running (not completed) and stale turnId/foreign thread did NOT overwrite 12000.
  const midStatus = readDb("tot-dev.execution.sqlite", (db) =>
    db.prepare("SELECT status FROM orchestration_v2_projection_provider_turns WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1").get(mainThreadId)?.status
  );
  assert.equal(midStatus, "running", "turn must still be running when live context was read");

  const liveFull = await req(origin2, "GET", "/api/messages?view=context", undefined, readHeaders);
  assert.equal(liveFull.status, 200, JSON.stringify(liveFull));
  assert.equal(liveFull.headers.get("x-tot-instance"), instanceId);
  assert.deepEqual(liveFull.data, await contextReport(loadTsProjection(mainThreadId), tsProfiles));
  assert.equal(liveFull.data.used, 12000);
  assert.equal(liveFull.data.limit, 200000);
  assert.equal(liveFull.data.input, 10000);
  assert.equal(liveFull.data.cached, 4000);
  assert.ok(!JSON.stringify(liveFull.data).includes("secret"));

  // Release Step 2 (compaction reset to 4500/200000 + launches delegated worker + completes turn 1).
  writeFileSync(join(cwd, "main-release-step2"), "go");

  // Wait for Turn 1 + worker + background report turn (2 main turns + 1 worker turn).
  const workerThreadId = await waitFor(() => readDb("tot-dev.execution.sqlite", (db) =>
    db.prepare("SELECT thread_id FROM tot_delegations LIMIT 1").get()?.thread_id
  ), "delegated worker thread");
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const mainDone = db.prepare("SELECT count(*) c FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND status='completed'").get(mainThreadId).c;
    const workerDone = db.prepare("SELECT count(*) c FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND status='completed'").get(workerThreadId).c;
    return mainDone >= 2 && workerDone >= 1;
  }), "main turn 1 + worker + background report completion");

  // Verify Turn 1 preserved BOTH post-compaction live context (4500) AND summed per-run turnTokenUsage (13800 in, 5200 cached, 2700 out, 450 reason)!
  const turn1Row = readDb("tot-dev.execution.sqlite", (db) =>
    JSON.parse(db.prepare("SELECT payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND ordinal=1").get(mainThreadId).payload_json)
  );
  assert.equal(turn1Row.tokenUsage.usedTokens, 4500);
  assert.equal(turn1Row.tokenUsage.maxTokens, 200000);
  assert.deepEqual(turn1Row.turnTokenUsage, {
    usageStatus: "complete",
    usageScope: "main_agent",
    inputTokens: 13800,
    cachedInputTokens: 5200,
    outputTokens: 2700,
    reasoningTokens: 450,
    hasSubagents: false,
  });

  // 5. Send Main Chat Turn 3 with unavailable limit (modelContextWindow: null) + matching native Codex rollout.
  const m2 = await req(origin2, "POST", "/api/message", { id: "ctx-main-turn-00002", text: "MAIN_UNAVAILABLE_LIMIT" });
  assert.equal(m2.status, 202, JSON.stringify(m2));
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) =>
    db.prepare("SELECT count(*) c FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND status='completed'").get(mainThreadId).c >= 3
  ), "main turn 3 unavailable limit completion");

  // Meter must return { used: 6200, limit: null } (does NOT carry over stale 200000 limit from prior turns).
  const unavailMeter = await req(origin2, "GET", "/api/messages?view=context&meter=1");
  assert.equal(unavailMeter.status, 200);
  assert.deepEqual(unavailMeter.data, { used: 6200, limit: null });

  // Full report must match TypeScript contextReport WITH native rollout breakdown (Tool catalog, Skills, Shell, System, Messages, Thinking, Unattributed) and zero secrets!
  const rolloutReport = await req(origin2, "GET", "/api/messages?view=context");
  assert.equal(rolloutReport.status, 200, JSON.stringify(rolloutReport));
  const tsRolloutExpected = await contextReport(loadTsProjection(mainThreadId), tsProfiles);
  assert.deepEqual(rolloutReport.data, tsRolloutExpected);
  const catLabels = rolloutReport.data.categories.map(c => c.label);
  assert.ok(catLabels.includes("Tool catalog"), `expected Tool catalog in ${JSON.stringify(catLabels)}`);
  assert.ok(catLabels.includes("Skills"), `expected Skills in ${JSON.stringify(catLabels)}`);
  assert.ok(catLabels.includes("Shell"), `expected Shell in ${JSON.stringify(catLabels)}`);
  assert.ok(catLabels.includes("System"), `expected System in ${JSON.stringify(catLabels)}`);
  assert.equal(rolloutReport.data.categories.reduce((s, c) => s + c.tokens, 0), 6200);
  assert.doesNotMatch(JSON.stringify(rolloutReport.data), /secret|tot_browser_open|tot_project_read/);
  assert.equal(rolloutReport.data.turns.length, 3);
  assert.deepEqual(rolloutReport.data.turns.map(t => [t.ordinal, t.used, t.limit]), [
    [1, 4500, 200000],
    [2, 6350, 200000],
    [3, 6200, null],
  ]);

  // Replace rollout with a symlink -> Blood MUST refuse symlinks and fall back cleanly to transcript estimate (matching TS)!
  const rolloutPath = (await import("node:fs")).readFileSync(join(cwd, "main-rollout-path"), "utf8").trim();
  const realCopy = join(cwd, "real-rollout.jsonl");
  writeFileSync(realCopy, (await import("node:fs")).readFileSync(rolloutPath));
  unlinkSync(rolloutPath);
  symlinkSync(realCopy, rolloutPath);
  const fallbackReport = await req(origin2, "GET", "/api/messages?view=context");
  assert.equal(fallbackReport.status, 200);
  assert.deepEqual(fallbackReport.data, contextUsage(loadTsProjection(mainThreadId)));
  assert.ok(!fallbackReport.data.categories.some(c => c.label === "Tool catalog"));

  // 6. Send Project Chat message (omits modelContextWindow) -> verify switching conversations across Main, Project Chat, and Worker!
  const p1 = await req(origin2, "POST", "/api/project-chat/message", {
    id: bot.id, messageId: "ctx-proj-turn-00001", text: "PROJECT_CTX_TURN",
  });
  assert.equal(p1.status, 200, JSON.stringify(p1));
  const projThreadId = p1.data.threadId;
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) =>
    db.prepare("SELECT count(*) c FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND status='completed'").get(projThreadId).c >= 1
  ), "project chat turn completion");

  const projMeter = await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(projThreadId)}&meter=1`);
  assert.equal(projMeter.status, 200, JSON.stringify(projMeter));
  assert.deepEqual(projMeter.data, { used: 2600, limit: null });
  const projFull = await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(projThreadId)}`, undefined, readHeaders);
  assert.equal(projFull.status, 200, JSON.stringify(projFull));
  assert.deepEqual(projFull.data, await contextReport(loadTsProjection(projThreadId), tsProfiles));
  assert.doesNotMatch(JSON.stringify(projFull.data), /secret/);

  // Delegated worker context (with explicit matching environmentId and without).
  const workerMeter = await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}&meter=1`);
  assert.equal(workerMeter.status, 200, JSON.stringify(workerMeter));
  assert.deepEqual(workerMeter.data, { used: 1700, limit: 128000 });
  const workerFull = await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}&environmentId=${encodeURIComponent(envId)}`);
  assert.equal(workerFull.status, 200, JSON.stringify(workerFull));
  assert.deepEqual(workerFull.data, await contextReport(loadTsProjection(workerThreadId), tsProfiles));
  assert.doesNotMatch(JSON.stringify(workerFull.data), /secret/);

  // 7. External identities, ownership boundaries, and access denials.
  assert.equal((await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}&environmentId=ext-env-99`)).status, 403);
  assert.equal((await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(mainThreadId)}`)).status, 403);
  assert.equal((await req(origin2, "GET", `/api/agent?view=context&threadId=tot-persona:abc`)).status, 403);
  assert.equal((await req(origin2, "GET", `/api/worker-activity?view=context&threadId=${encodeURIComponent(workerThreadId)}`)).status, 403);
  assert.equal((await req(origin2, "GET", `/api/agent?view=context&threadId=missing-thread-xyz`)).status, 404);

  // External thread in execution DB returns projection-only usage without touching local CODEX_HOME or altering external records.
  const extCtx = await req(origin2, "GET", `/api/agent?view=context&threadId=ext-thread-99`);
  assert.equal(extCtx.status, 200, JSON.stringify(extCtx));
  assert.deepEqual(extCtx.data, await contextReport(loadTsProjection("ext-thread-99"), tsProfiles));

  // Wrong instance header and revoked device both return 401.
  assert.equal((await req(origin2, "GET", "/api/messages?view=context&meter=1", undefined, {
    Authorization: `Bearer ${ex.data.accessToken}`, "X-Tot-Instance": "wrong-instance",
  })).status, 401);
  const rev = await req(origin2, "POST", "/api/machines/revoke", { deviceId: ex.data.deviceId });
  assert.equal(rev.status, 200, JSON.stringify(rev));
  assert.equal((await req(origin2, "GET", "/api/messages?view=context&meter=1", undefined, readHeaders)).status, 401);
  assert.equal((await req(origin2, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(projThreadId)}`, undefined, readHeaders)).status, 401);

  // 8. Host restart preserves all context usage + per-run run-usage receipts + external identities.
  await host.stop();
  host = await startHost();
  const origin3 = host.origin;

  assert.deepEqual((await req(origin3, "GET", "/api/messages?view=context&meter=1")).data, { used: 6200, limit: null });
  assert.deepEqual((await req(origin3, "GET", "/api/messages?view=context")).data, contextUsage(loadTsProjection(mainThreadId)));
  assert.deepEqual((await req(origin3, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(projThreadId)}&meter=1`)).data, { used: 2600, limit: null });
  assert.deepEqual((await req(origin3, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}&meter=1`)).data, { used: 1700, limit: 128000 });

  // Verify external receipt untouched & per-run usageSummary still matches TypeScript Store!
  // Stop host first so SQLite WAL checkpoints cleanly before copying tot-dev.sqlite.
  await host.stop();
  const storeCopyDir = join(cwd, "store-copy");
  mkdirSync(storeCopyDir, { recursive: true });
  {
    const src = new DatabaseSync(join(cwd, "tot-dev.sqlite"), { readOnly: true });
    src.prepare("VACUUM INTO ?").run(join(storeCopyDir, "tot.sqlite"));
    src.close();
  }
  const hostStore = new Store(storeCopyDir);
  try {
    assert.deepEqual(hostStore.get("run-usage:ext-keep"), extReceipt);
    const summary = usageSummary(hostStore, Date.now());
    assert.deepEqual(summary.last24Hours.tot, { turns: 3, inputTokens: 23900, outputTokens: 5150, incompleteTurns: 0 });
    assert.deepEqual(summary.last24Hours.workers, { turns: 2, inputTokens: 3600, outputTokens: 700, incompleteTurns: 0 });
    assert.deepEqual(summary.allTime.workers, { turns: 3, inputTokens: 4100, outputTokens: 750, incompleteTurns: 0 });
  } finally {
    hostStore.close();
  }

  // 9. Switching activeProviderThreadId within a thread must isolate readings to the active provider thread only.
  {
    const edb = new DatabaseSync(join(cwd, "tot-dev.execution.sqlite"));
    edb.prepare(`INSERT INTO orchestration_v2_projection_provider_threads(provider_thread_id,thread_id,owner_node_id,provider,provider_session_id,status,updated_at,payload_json,driver,provider_instance_id)
      VALUES('pt-switched',?,NULL,'codex','ps-sw','idle','2026-12-23T06:00:00.000Z',
        json_object('id','pt-switched','driver','codex','providerInstanceId','codex','appThreadId',?),'codex','codex')`).run(workerThreadId, workerThreadId);
    edb.prepare(`UPDATE orchestration_v2_projection_threads
      SET active_provider_thread_id='pt-switched', payload_json=json_set(payload_json,'$.activeProviderThreadId','pt-switched')
      WHERE thread_id=?`).run(workerThreadId);
    edb.close();
  }
  host = await startHost();
  const switchedWorkerMeter = await req(host.origin, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}&meter=1`);
  assert.equal(switchedWorkerMeter.status, 200, JSON.stringify(switchedWorkerMeter));
  assert.deepEqual(switchedWorkerMeter.data, { used: null, limit: null });
  const switchedWorkerFull = await req(host.origin, "GET", `/api/agent?view=context&threadId=${encodeURIComponent(workerThreadId)}`);
  assert.equal(switchedWorkerFull.status, 200, JSON.stringify(switchedWorkerFull));
  assert.deepEqual(switchedWorkerFull.data, contextUsage(loadTsProjection(workerThreadId)));

  // 10. Switching main chat to an unowned/external session returns 409 and never leaks old context.
  await host.stop();
  {
    const hdb = new DatabaseSync(join(cwd, "tot-dev.sqlite"));
    hdb.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('chat-current-session', ?)").run(JSON.stringify("ext-session-99"));
    hdb.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('chat-session:ext-session-99', ?)").run(
      JSON.stringify({ id: "ext-session-99", threadId: "ext-thread-99", environmentId: "ext-env-99", epoch: "1" })
    );
    hdb.close();
  }
  host = await startHost();
  const switchedMain = await req(host.origin, "GET", "/api/messages?view=context&meter=1");
  assert.equal(switchedMain.status, 409, JSON.stringify(switchedMain));
  const switchedMainFull = await req(host.origin, "GET", "/api/messages?view=context");
  assert.equal(switchedMainFull.status, 409, JSON.stringify(switchedMainFull));

  console.log("compare-context-usage: ok (live mid-turn, stale filtering, compaction + per-run preservation, unavailable limits, native rollout + symlink fallback, main/project/worker switching, paired access + revocation, external ownership, restart)");
} finally {
  if (host) await host.stop().catch(() => {});
  rmSync(cwd, { recursive: true, force: true });
}
