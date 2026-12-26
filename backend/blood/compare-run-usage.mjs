// Disposable compiled-host comparison of per-run Codex token accounting against TypeScript.
// Uses only an offline Codex peer and temporary directories.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../../src/store.ts";
import { recordProviderTurnUsage, usageSummary } from "../../src/run-usage.ts";
import { taskRunReceipt } from "../../src/task-run-receipt.ts";
import {
  accumulateCodexTurnTokenUsage,
  completeCodexTurnTokenUsage,
  getCodexTurnAccumulator,
  makeCodexTurnTokenUsageState,
} from "../apps/server/src/provider/CodexTurnTokenUsage.ts";

const binary = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), "tot-run-usage-"));
const repo = join(cwd, "project-alpha");
mkdirSync(repo, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
writeFileSync(join(repo, "README.md"), "alpha\n");
execFileSync("git", ["add", "README.md"], { cwd: repo });
execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "init"], { cwd: repo });

const peer = join(cwd, "codex-peer");
writeFileSync(peer, `#!/usr/bin/python3 -u
import json, os, sys
from pathlib import Path

assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]
state_dir = Path(os.environ["TOT_USAGE_PEER_DIR"])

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

init = read("initialize")
send({"id": init["id"], "result": {"userAgent": "offline-usage/0.171.0"}})
read("initialized")

req = read()
if req["method"] == "account/read":
    send({"id": req["id"], "result": {"account": {"type": "chatgpt", "email": "offline@example.invalid"}, "requiresOpenaiAuth": True}})
    req = read("model/list")
if req["method"] == "model/list":
    send({"id": req["id"], "result": {"data": [{"model": "offline", "displayName": "Offline", "isDefault": True}], "nextCursor": None}})
    req = read()

assert req["method"] in ("thread/start", "thread/resume"), req
cwd_now = Path.cwd()
is_main = cwd_now.name == "workspace" and cwd_now.parent.name == "tot-dev.execution"
native_thread = req["params"].get("threadId")
if not native_thread:
    counter_file = state_dir / "thread-seq"
    seq = int(counter_file.read_text()) + 1 if counter_file.exists() else 1
    counter_file.write_text(str(seq))
    native_thread = f"native-thread-{seq}"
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

# Scenario dispatch based on prompt text
if "MAIN_LAUNCH_AND_SUM" in prompt:
    # Interleaved late update for prior turn before turn/start ack moves baseline to 1000/500/100
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": "native-turn-prior",
        "tokenUsage": {"total": breakdown(1000, 500, 100), "last": breakdown(1000, 500, 100), "modelContextWindow": 200000}
    }})
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Foreign thread update must be ignored
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": "foreign-thread", "turnId": native_turn,
        "tokenUsage": {"total": breakdown(88888, 0, 11111), "last": breakdown(88888, 0, 11111), "modelContextWindow": 200000}
    }})
    # Duplicate first step (delta 10/5/2) + second step (delta 20/10/6) => total 30/15/8
    u1 = {"total": breakdown(1010, 505, 102), "last": breakdown(10, 5, 2), "modelContextWindow": 200000}
    send({"method": "thread/tokenUsage/updated", "params": {"threadId": native_thread, "turnId": native_turn, "tokenUsage": u1}})
    send({"method": "thread/tokenUsage/updated", "params": {"threadId": native_thread, "turnId": native_turn, "tokenUsage": u1}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(1030, 515, 108), "last": breakdown(20, 10, 6), "modelContextWindow": 200000}
    }})
    # Launch a delegated local project worker via worker_t3_thread_launch
    send({"id": 1, "method": "item/tool/call", "params": {
        "threadId": native_thread, "turnId": native_turn, "tool": "tot_projects", "callId": "c-proj", "arguments": {}
    }})
    proj_reply = json.loads(sys.stdin.readline())
    assert proj_reply["result"]["success"], proj_reply
    projects = json.loads(proj_reply["result"]["contentItems"][0]["text"])["projects"]
    assert len(projects) == 1, projects
    pid = projects[0]["projectId"]
    send({"id": 2, "method": "item/tool/call", "params": {
        "threadId": native_thread, "turnId": native_turn, "tool": "worker_t3_thread_launch", "callId": "c-launch",
        "arguments": {"projectId": pid, "task": "WORKER_COMPACT_SUBAGENT", "title": "Inspect usage", "clientRequestId": "req-usage-w1", "isolation": "shared"}
    }})
    launch_reply = json.loads(sys.stdin.readline())
    assert launch_reply["result"]["success"], launch_reply
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-main-1", "phase": "final_answer", "text": "Launched worker."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "WORKER_COMPACT_SUBAGENT" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Step 1: 100/40/cw=10/20/r=5; Step 2 (compaction reset): 20/5/cw=2/3/r=1 => total 120/45/cw=12/23/r=6 + subagents
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(100, 40, 20, 5, 10), "last": breakdown(100, 40, 20, 5, 10), "modelContextWindow": 200000}
    }})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(20, 5, 3, 1, 2), "last": breakdown(20, 5, 3, 1, 2), "modelContextWindow": 200000}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "collabAgentToolCall", "id": "sub-1", "tool": "spawnAgent"}
    }})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-w-1", "phase": "final_answer", "text": "Worker done."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "PROJECT_PARTIAL_INTERRUPT" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(40, 10, 9, 2), "last": breakdown(40, 10, 9, 2), "modelContextWindow": 200000}
    }})
    # Wait for host turn/interrupt RPC before emitting interrupted completion
    stop_req = read("turn/interrupt")
    assert stop_req["params"] == {"threadId": native_thread, "turnId": native_turn}, stop_req
    send({"id": stop_req["id"], "result": {}})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "interrupted"}}})
elif "PROJECT_UNAVAILABLE" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "item/completed", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "item": {"type": "agentMessage", "id": "m-p-2", "phase": "final_answer", "text": "No telemetry."}
    }})
    send({"method": "turn/completed", "params": {"threadId": native_thread, "turn": {"id": native_turn, "status": "completed"}}})
elif "PROJECT_HOLD_FOR_CRASH" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    # Hold open until the host is terminated to exercise restart crash recovery
    sys.stdin.readline()
elif "MAIN_DISCONNECT_PARTIAL" in prompt:
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(1045, 515, 112, 1), "last": breakdown(15, 0, 4, 1), "modelContextWindow": 200000}
    }})
    sys.exit(0)
else:
    # Background worker report turn on main chat: complete with 7/3/2
    send({"id": turn_req["id"], "result": {"turn": {"id": native_turn}}})
    send({"method": "thread/tokenUsage/updated", "params": {
        "threadId": native_thread, "turnId": native_turn,
        "tokenUsage": {"total": breakdown(7, 3, 2, 0), "last": breakdown(7, 3, 2, 0), "modelContextWindow": 200000}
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
      TZ: "UTC",
      TOT_BLOOD_CODEX: peer,
      TOT_BLOOD_PORT: "0",
      TOT_USAGE_PEER_DIR: cwd,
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

const post = async (origin, path, body) => {
  const r = await fetch(origin + path, {
    method: "POST",
    headers: { origin, "X-Tot-Request": "1", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
};

const get = async (origin, path) => {
  const r = await fetch(origin + path, { headers: { origin }, signal: AbortSignal.timeout(10000) });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
};

const readDb = (name, fn) => {
  const db = new DatabaseSync(join(cwd, name), { readOnly: true, timeout: 3000 });
  try { return fn(db); } finally { db.close(); }
};

let host;
try {
  host = await startHost();
  const origin = host.origin;

  // 1. Setup native Codex chat selection and register project-alpha
  const sel = await post(origin, "/api/chat/selection", {
    providerId: "codex", modelId: "offline", runtimeMode: "approval-required",
  });
  assert.equal(sel.status, 200, JSON.stringify(sel));
  const added = await post(origin, "/api/projects/add", { workspaceRoot: repo, title: "Alpha" });
  assert.equal(added.status, 200, JSON.stringify(added));
  const projectId = added.data.id;

  const envId = readDb("tot-dev.execution.sqlite", (db) => db.prepare("SELECT id FROM tot_environment").get().id);
  const bot = (await get(origin, "/api/act-as")).data.projectBots.find((b) => b.projectId === projectId);
  assert(bot, "registered project bot missing");

  // Seed external/legacy receipts & external execution thread (stop briefly so writes are clean)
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
  const legacyUndated = {
    threadId: "legacy-worker-thread",
    status: "complete",
    inputTokens: 11,
    outputTokens: 2,
  };
  {
    const hdb = new DatabaseSync(join(cwd, "tot-dev.sqlite"));
    hdb.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("run-usage:ext-keep", JSON.stringify(extReceipt));
    hdb.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("run-usage:legacy-keep", JSON.stringify(legacyUndated));
    hdb.close();
    const edb = new DatabaseSync(join(cwd, "tot-dev.execution.sqlite"));
    edb.prepare(`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json,provider_instance_id)
      VALUES('ext-thread-99',?,'External','codex','approval-required','default','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',
        json_object('id','ext-thread-99','historyOrigin','external'),'remote')`).run(projectId);
    edb.prepare(`INSERT INTO orchestration_v2_projection_provider_threads(provider_thread_id,thread_id,owner_node_id,provider,provider_session_id,status,updated_at,payload_json,driver,provider_instance_id)
      VALUES('pt-ext','ext-thread-99',NULL,'remote','ps-ext','idle','2026-01-01T00:00:00.000Z','{}','codex','remote')`).run();
    edb.prepare(`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,completed_at,payload_json)
      VALUES('ext-run-99','ext-thread-99',1,'remote','remote','completed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','{}')`).run();
    edb.prepare(`INSERT INTO orchestration_v2_projection_run_attempts(attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_instance_id,provider_thread_id,provider_turn_id,status,payload_json)
      VALUES('a-ext','ext-thread-99','ext-run-99',1,'n-ext','remote','remote','pt-ext','turn-ext-99','completed','{}')`).run();
    edb.prepare(`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,run_attempt_id,ordinal,status,started_at,completed_at,payload_json)
      VALUES('turn-ext-99','ext-thread-99','pt-ext','n-ext','a-ext',1,'completed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',
        '{"id":"turn-ext-99","turnTokenUsage":{"usageStatus":"complete","usageScope":"main_agent","inputTokens":9999,"outputTokens":999,"hasSubagents":false}}')`).run();
    edb.close();
  }

  host = await startHost();
  const origin2 = host.origin;

  // 2. Main chat turn 1: launches local worker + records multi-step summed usage
  const m1 = await post(origin2, "/api/message", { id: "main-usage-000001", text: "MAIN_LAUNCH_AND_SUM" });
  assert.equal(m1.status, 202, JSON.stringify(m1));

  // Wait for main turn 1, delegated worker turn, AND background worker report turn to complete
  const workerThreadId = await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare(`SELECT d.thread_id FROM tot_delegations d
      JOIN orchestration_v2_projection_runs r ON r.run_id=d.run_id AND r.thread_id=d.thread_id
      WHERE r.status='completed'`).get();
    return row?.thread_id ?? null;
  }), "delegated worker completion");

  await waitFor(() => readDb("tot-dev.sqlite", (db) => {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key GLOB 'run-usage:*'").all();
    // Expect: ext-keep, legacy-keep, main-1, worker-1, main-bg-report => at least 5
    return rows.length >= 5;
  }), "main + worker + report run-usage sync");

  // 3. Project chat turn 1 (no telemetry -> unavailable) and turn 2 (real /api/chat/interrupt -> partial)
  const p1 = await post(origin2, "/api/project-chat/message", {
    id: bot.id, messageId: "proj-usage-000001", text: "PROJECT_UNAVAILABLE",
  });
  assert.equal(p1.status, 200, JSON.stringify(p1));
  const projectThreadId = p1.data.threadId;
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare("SELECT count(*) n FROM orchestration_v2_projection_runs WHERE thread_id=? AND status='completed'").get(projectThreadId);
    return row.n === 1;
  }), "project turn 1 completed");

  const p2 = await post(origin2, "/api/project-chat/message", {
    id: bot.id, messageId: "proj-usage-000002", text: "PROJECT_PARTIAL_INTERRUPT",
  });
  assert.equal(p2.status, 200, JSON.stringify(p2));
  const p2RunId = p2.data.observedRunId;
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare("SELECT status FROM orchestration_v2_projection_provider_turns WHERE thread_id=? ORDER BY rowid DESC LIMIT 1").get(projectThreadId);
    return row?.status === "running";
  }), "project turn 2 running");
  const stopRes = await post(origin2, "/api/chat/interrupt", {
    projectBotId: bot.id,
    threadId: projectThreadId,
    runId: p2RunId,
  });
  assert.equal(stopRes.status, 200, JSON.stringify(stopRes));
  await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare("SELECT status, payload_json->>'checkpointId' cp FROM orchestration_v2_projection_runs WHERE run_id=?").get(p2RunId);
    return row?.status === "interrupted" && row?.cp;
  }), "project turn 2 interrupted with checkpoint");

  // 4. Main chat turn 2: mid-turn disconnect after partial telemetry -> failed + partial turnTokenUsage
  const m2 = await post(origin2, "/api/message", { id: "main-usage-000002", text: "MAIN_DISCONNECT_PARTIAL" });
  assert.equal(m2.status, 202, JSON.stringify(m2));
  await waitFor(() => readDb("tot-dev.sqlite", (db) => {
    const row = db.prepare("SELECT status FROM work WHERE id='main-usage-000002'").get();
    return row?.status === "failed";
  }), "main turn 2 transport failure");

  // Wait for all 6 local terminal turns to be synced (+ 2 seeded = 8 run-usage:* keys)
  await waitFor(() => readDb("tot-dev.sqlite", (db) => {
    const n = db.prepare("SELECT count(*) n FROM settings WHERE key GLOB 'run-usage:*'").get().n;
    return n === 8;
  }), "all 6 local run-usage receipts");

  // 5. Verify exact CodexTurnTokenUsage.ts parity on each provider_turn
  const tsMain1 = (() => {
    const s = makeCodexTurnTokenUsageState();
    s.activeTurnId = "t1";
    const bd = (i, c, o, r = 0) => ({ totalTokens: i + o, inputTokens: i, cachedInputTokens: c, outputTokens: o, reasoningOutputTokens: r });
    accumulateCodexTurnTokenUsage(s, "prior", { total: bd(1000, 500, 100), last: bd(1000, 500, 100), modelContextWindow: 200000 });
    const u1 = { total: bd(1010, 505, 102), last: bd(10, 5, 2), modelContextWindow: 200000 };
    accumulateCodexTurnTokenUsage(s, "t1", u1);
    accumulateCodexTurnTokenUsage(s, "t1", u1);
    accumulateCodexTurnTokenUsage(s, "t1", { total: bd(1030, 515, 108), last: bd(20, 10, 6), modelContextWindow: 200000 });
    return completeCodexTurnTokenUsage(s, "t1", true);
  })();
  const tsWorker1 = (() => {
    const s = makeCodexTurnTokenUsageState();
    s.activeTurnId = "w1";
    const bd = (i, c, cw, o, r) => ({ totalTokens: i + o, inputTokens: i, cachedInputTokens: c, cacheWriteInputTokens: cw, outputTokens: o, reasoningOutputTokens: r });
    accumulateCodexTurnTokenUsage(s, "w1", { total: bd(100, 40, 10, 20, 5), last: bd(100, 40, 10, 20, 5), modelContextWindow: 200000 });
    accumulateCodexTurnTokenUsage(s, "w1", { total: bd(20, 5, 2, 3, 1), last: bd(20, 5, 2, 3, 1), modelContextWindow: 200000 });
    getCodexTurnAccumulator(s, "w1").hasSubagents = true;
    return completeCodexTurnTokenUsage(s, "w1", true);
  })();

  const localTurns = readDb("tot-dev.execution.sqlite", (db) => db.prepare(`
    SELECT v.thread_id, a.run_id, v.provider_turn_id, v.status, v.payload_json
    FROM orchestration_v2_projection_provider_turns v
    JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=v.run_attempt_id AND a.thread_id=v.thread_id
    WHERE v.thread_id != 'ext-thread-99'
    ORDER BY v.rowid
  `).all());
  assert.equal(localTurns.length, 6, JSON.stringify(localTurns));

  const mainThreadId = localTurns.find((t) => t.thread_id.startsWith("tot-chat:")).thread_id;
  const parsedTurns = localTurns.map((t) => ({ ...t, payload: JSON.parse(t.payload_json) }));
  assert.deepEqual(parsedTurns.find((t) => t.thread_id === mainThreadId && t.status === "completed" && t.payload.turnTokenUsage.inputTokens === 30).payload.turnTokenUsage, tsMain1);
  assert.deepEqual(parsedTurns.find((t) => t.thread_id === workerThreadId).payload.turnTokenUsage, tsWorker1);
  assert.deepEqual(parsedTurns.find((t) => t.thread_id === projectThreadId && t.status === "interrupted").payload.turnTokenUsage, {
    usageStatus: "partial", usageScope: "main_agent", inputTokens: 40, cachedInputTokens: 10, outputTokens: 9, reasoningTokens: 2, hasSubagents: false,
  });
  assert.deepEqual(parsedTurns.find((t) => t.thread_id === projectThreadId && t.status === "completed").payload.turnTokenUsage, {
    usageStatus: "unavailable", usageScope: "main_agent", hasSubagents: false,
  });
  assert.deepEqual(parsedTurns.find((t) => t.thread_id === mainThreadId && t.status === "failed").payload.turnTokenUsage, {
    usageStatus: "partial", usageScope: "main_agent", inputTokens: 15, cachedInputTokens: 0, outputTokens: 4, reasoningTokens: 1, hasSubagents: false,
  });

  // 6. Restart recovery (missing host receipt + mid-turn crashed provider turn) & idempotency check
  // First start a project turn that stays open, wait until its provider-turn is running, then kill host mid-turn.
  const p3 = await post(origin2, "/api/project-chat/message", {
    id: bot.id, messageId: "proj-usage-000003", text: "PROJECT_HOLD_FOR_CRASH",
  });
  assert.equal(p3.status, 200, JSON.stringify(p3));
  const crashedRunId = p3.data.observedRunId;
  const crashedTurnId = await waitFor(() => readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare(`SELECT v.provider_turn_id FROM orchestration_v2_projection_provider_turns v
      JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=v.run_attempt_id AND a.thread_id=v.thread_id
      WHERE a.run_id=? AND v.status='running'`).get(crashedRunId);
    return row?.provider_turn_id ?? null;
  }), "crashed project turn running");

  // Kill host mid-turn while p3 is running
  await host.stop();
  const beforeRestart = readDb("tot-dev.sqlite", (db) =>
    Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key GLOB 'run-usage:*'").all().map((r) => [r.key, JSON.parse(r.value)])),
  );
  const workerTurn = parsedTurns.find((t) => t.thread_id === workerThreadId);
  const workerUsageKey = `run-usage:${createHash("sha256").update(JSON.stringify([envId, workerTurn.thread_id, workerTurn.provider_turn_id])).digest("hex")}`;
  const crashedUsageKey = `run-usage:${createHash("sha256").update(JSON.stringify([envId, projectThreadId, crashedTurnId])).digest("hex")}`;
  assert(beforeRestart[workerUsageKey], "worker usage key must exist before restart test");
  assert.equal(beforeRestart[crashedUsageKey], undefined, "running turn must not have a premature receipt before crash recovery");

  // Delete worker's host receipt to simulate a crash between execution commit and host sync
  {
    const hdb = new DatabaseSync(join(cwd, "tot-dev.sqlite"));
    hdb.prepare("DELETE FROM settings WHERE key=?").run(workerUsageKey);
    hdb.close();
  }

  // Restart host: recover_local_starts fails crashedTurnId with unavailable turnTokenUsage,
  // and startup sync recovers both workerUsageKey and crashedUsageKey while preserving existing recordedAt.
  host = await startHost();
  await host.stop();
  host = null;

  const crashedTurnPayload = readDb("tot-dev.execution.sqlite", (db) => {
    const row = db.prepare("SELECT status, payload_json FROM orchestration_v2_projection_provider_turns WHERE provider_turn_id=?").get(crashedTurnId);
    assert.equal(row.status, "failed");
    return JSON.parse(row.payload_json);
  });
  assert.deepEqual(crashedTurnPayload.turnTokenUsage, {
    usageStatus: "unavailable", usageScope: "main_agent", hasSubagents: false,
  });

  const afterRestart = readDb("tot-dev.sqlite", (db) =>
    Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key GLOB 'run-usage:*'").all().map((r) => [r.key, JSON.parse(r.value)])),
  );
  assert.equal(Object.keys(afterRestart).length, 9);
  assert.deepEqual(afterRestart["run-usage:ext-keep"], extReceipt);
  assert.deepEqual(afterRestart["run-usage:legacy-keep"], legacyUndated);
  {
    const { recordedAt, ...crashedBody } = afterRestart[crashedUsageKey];
    assert.equal(typeof recordedAt, "string");
    assert.deepEqual(crashedBody, {
      environmentId: envId, threadId: projectThreadId, runId: crashedRunId, turnId: crashedTurnId,
      status: "partial", inputTokens: null, outputTokens: null, hasSubagents: false,
    });
  }
  for (const [k, v] of Object.entries(beforeRestart)) {
    if (k === workerUsageKey) {
      const { recordedAt: _a, ...prevBody } = v;
      const { recordedAt: _b, ...nextBody } = afterRestart[k];
      assert.deepEqual(nextBody, prevBody, "recovered receipt body must match");
      assert.equal(typeof afterRestart[k].recordedAt, "string");
    } else {
      assert.deepEqual(afterRestart[k], v, `idempotent restart must preserve ${k} and its recordedAt`);
    }
  }
  // External execution turn must NOT have been synced into host settings
  const extComputedKey = `run-usage:${createHash("sha256").update(JSON.stringify([envId, "ext-thread-99", "turn-ext-99"])).digest("hex")}`;
  assert.equal(afterRestart[extComputedKey], undefined, "external execution turn must never sync");

  // 7. Direct comparison against TypeScript Store + recordProviderTurnUsage + usageSummary + taskRunReceipt
  const allLocalTurns = [...parsedTurns, { thread_id: projectThreadId, run_id: crashedRunId, payload: crashedTurnPayload }];
  const bloodCopyDir = mkdtempSync(join(tmpdir(), "tot-run-usage-blood-"));
  const refDir = mkdtempSync(join(tmpdir(), "tot-run-usage-ref-"));
  {
    const src = new DatabaseSync(join(cwd, "tot-dev.sqlite"), { readOnly: true });
    src.prepare("VACUUM INTO ?").run(join(bloodCopyDir, "tot.sqlite"));
    src.close();
  }
  const bloodStore = new Store(bloodCopyDir);
  const refStore = new Store(refDir);
  try {
    for (const row of bloodStore.db.prepare("SELECT key, value FROM settings WHERE key GLOB 'chat-session:*'").all()) {
      refStore.set(row.key, JSON.parse(String(row.value)));
    }
    refStore.set("run-usage:ext-keep", extReceipt);
    refStore.set("run-usage:legacy-keep", legacyUndated);
    for (const t of allLocalTurns) {
      recordProviderTurnUsage(
        refStore,
        { environmentId: envId, threadId: t.thread_id, runId: t.run_id },
        t.payload,
      );
    }
    const stripDate = (map) => Object.fromEntries(
      Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => {
        const { recordedAt: _r, ...rest } = v;
        return [k, rest];
      }),
    );
    const refRows = Object.fromEntries(
      refStore.db.prepare("SELECT key, value FROM settings WHERE key GLOB 'run-usage:*'").all().map((r) => [r.key, JSON.parse(String(r.value))]),
    );
    assert.deepEqual(stripDate(afterRestart), stripDate(refRows), "Blood run-usage:* keys and payloads must match TypeScript recordProviderTurnUsage exactly");

    const now = Date.now();
    const bloodSummary = usageSummary(bloodStore, now);
    const refSummary = usageSummary(refStore, now);
    assert.deepEqual(bloodSummary, refSummary, "usageSummary on Blood host DB must match TypeScript reference");
    // Expected totals:
    // tot (3 main turns): 30+7+15 = 52 in, 8+2+4 = 14 out, 1 incomplete (disconnect partial)
    // workers (4 local + ext-keep + legacy-keep):
    //   last24Hours: worker(120/23) + proj1(unavailable) + proj2(40/9, partial) + proj3(crashed unavailable) => 4 turns, 160 in, 32 out, 3 incomplete
    //   allTime: + ext-keep(500/50) + legacy-keep(11/2) => 6 turns, 671 in, 84 out, 3 incomplete, undatedTurns: 1
    assert.deepEqual(bloodSummary.last24Hours.tot, { turns: 3, inputTokens: 52, outputTokens: 14, incompleteTurns: 1 });
    assert.deepEqual(bloodSummary.last24Hours.workers, { turns: 4, inputTokens: 160, outputTokens: 32, incompleteTurns: 3 });
    assert.deepEqual(bloodSummary.allTime.workers, { turns: 6, inputTokens: 671, outputTokens: 84, incompleteTurns: 3 });
    assert.equal(bloodSummary.undatedTurns, 1);

    // Check taskRunReceipt on unmodified Blood host DB for main-usage-000001 and main-usage-000002
    const r1 = taskRunReceipt(bloodStore, "main-usage-000001");
    assert.equal(r1.usage.turns, 1);
    assert.equal(r1.usage.inputTokens, 30);
    assert.equal(r1.usage.outputTokens, 8);
    assert.equal(r1.usage.coverage, "main-agent-provider-turns");
    const r2 = taskRunReceipt(bloodStore, "main-usage-000002");
    assert.equal(r2.usage.turns, 1);
    assert.equal(r2.usage.inputTokens, 15);
    assert.equal(r2.usage.outputTokens, 4);
    assert.equal(r2.usage.coverage, "partial-main-agent-provider-turns");

    // When a task binds the delegated worker in workers:<id>, taskRunReceipt aggregates main + worker turns
    bloodStore.set("workers:main-usage-000001", [{
      environmentId: envId, projectId, threadId: workerThreadId, runId: workerTurn.run_id, status: "completed",
    }]);
    const combined = taskRunReceipt(bloodStore, "main-usage-000001");
    assert.equal(combined.usage.turns, 2);
    assert.equal(combined.usage.inputTokens, 150);
    assert.equal(combined.usage.outputTokens, 31);
    assert.equal(combined.usage.coverage, "partial-main-agent-provider-turns");
  } finally {
    bloodStore.close();
    refStore.close();
    rmSync(bloodCopyDir, { recursive: true, force: true });
    rmSync(refDir, { recursive: true, force: true });
  }

  console.log("7 local Codex turns (main, worker, project chat; complete, partial, disconnect, unavailable, crash-recovered) + restart recovery + external identity preservation matched TypeScript exactly.");
} finally {
  if (host) await host.stop();
  rmSync(cwd, { recursive: true, force: true });
}
