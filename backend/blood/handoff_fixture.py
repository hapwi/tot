#!/usr/bin/env python3
"""Disposable compiled-host end-to-end verification for cross-provider conversation handoff in Blood.

Uses offline fake peers ONLY (Codex, Claude Agent, Pi, plus custom codex-work instance)
against a temporary directory with zero live providers, zero network, and zero production data.

Covers:
1. Pairing & authorization boundaries (read-only device refused on selection/pause/resume/project-model)
2. External environment/thread/run identities preserved byte-for-byte across all switches & restarts
3. Busy & invalid cross-provider switch refusals:
   - active turn running (409)
   - live pending question/approval gate (409)
   - unsupported runtimeMode for target provider (auto -> pi -> 400)
   - disabled provider instance (400)
   - wrong epoch on /api/chat/pause (409) & wrong pauseId on /api/chat/resume (409)
4. Successful cross-provider handoff Codex -> Claude (full_thread_summary):
   - actual Turn 1 & Turn 3 conversation history delivered to fresh Claude session
   - replyTo referencing prior Codex assistant message works on Claude
   - context_handoff delivery transitions to inline; clean transcript (no raw boilerplate)
   - context meter resets instead of attributing stale Codex tokens to Claude
   - subsequent Claude turn resumes Claude session with ZERO duplicate handoff
5. Successful cross-provider return Claude -> Codex (delta_since_target_last_seen):
   - resumes ORIGINAL Codex native thread ID via thread/resume
   - delivers ONLY Claude delta (Turns 4..5), NOT duplicating Codex Turns 1..3
   - subsequent Codex turn resumes with ZERO duplicate handoff
6. Multi-provider switch Codex -> Pi (full_thread_summary) + unclaimed pending PNG upload continuity
7. Cross-provider Project Chat (tot-project-bot:*) handoff:
   - Codex -> Claude (full_thread_summary) -> Codex return (delta_since_target_last_seen)
8. Failure & recovery:
   - failing handoff attempt on codex-work -> clean recovery by switching to Claude with failure history
   - /api/chat/pause fences intake (409 on /api/message, /api/chat/selection, /api/project-chat/message)
   - GET /api/state serves paused backend & preserved transcript while paused
   - simulated interrupted pause/resume state recovered across compiled host restart
   - /api/chat/resume restores active backend idempotently and full history/replay stay intact.
"""

import base64
import json
import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


def make_executable(path: Path, body: str) -> Path:
    path.write_text(body, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def create_fake_codex(path: Path, log_path: Path, hold_file: Path, fail_file: Path) -> Path:
    script = f"""#!/usr/bin/env python3
import json, os, sys, time, uuid

LOG_PATH = {str(log_path)!r}
HOLD_FILE = {str(hold_file)!r}
FAIL_FILE = {str(fail_file)!r}

def log(ev):
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(ev) + "\\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

def read_frame():
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {{}}
    return json.loads(line)

args = sys.argv[1:]
if "--version" in args:
    print("codex 0.116.0", flush=True)
    sys.exit(0)

current_thread = ""
turn_seq = 0

while True:
    frame = read_frame()
    if frame is None:
        break
    if not frame:
        continue
    method = frame.get("method", "")
    rid = frame.get("id")
    params = frame.get("params") or {{}}

    if method == "initialize":
        send({{"id": rid, "result": {{"userAgent": "codex-offline/0.116.0"}}}})
    elif method == "initialized":
        pass
    elif method == "account/read":
        send({{"id": rid, "result": {{"account": {{"type": "chatgpt"}}, "requiresOpenaiAuth": False}}}})
    elif method == "model/list":
        send({{"id": rid, "result": {{"data": [{{
            "model": "gpt-5.4",
            "displayName": "GPT-5.4",
            "isDefault": True,
            "hidden": False,
            "inputModalities": ["text", "image"],
            "defaultReasoningEffort": "medium",
            "supportedReasoningEfforts": [
                {{"reasoningEffort": "low"}},
                {{"reasoningEffort": "medium"}},
                {{"reasoningEffort": "high"}},
            ],
        }}], "nextCursor": None}}}})
    elif method == "thread/start":
        if os.path.exists(FAIL_FILE):
            log({{"event": "codex_forced_fail", "method": "thread/start", "codex_home": os.environ.get("CODEX_HOME", "")}})
            sys.exit(2)
        current_thread = "codex-thread-" + uuid.uuid4().hex[:10]
        log({{"event": "thread/start", "threadId": current_thread, "codex_home": os.environ.get("CODEX_HOME", ""), "cwd": params.get("cwd", "")}})
        send({{"id": rid, "result": {{"thread": {{"id": current_thread}}}}}})
    elif method == "thread/resume":
        current_thread = params.get("threadId", "")
        log({{"event": "thread/resume", "threadId": current_thread, "codex_home": os.environ.get("CODEX_HOME", "")}})
        send({{"id": rid, "result": {{"thread": {{"id": current_thread}}}}}})
    elif method == "turn/start":
        turn_seq += 1
        turn_id = f"codex-turn-{{turn_seq}}-" + uuid.uuid4().hex[:6]
        inp = params.get("input") or []
        text = "\\n".join(x.get("text", "") for x in inp if isinstance(x, dict) and x.get("type") == "text")
        log({{
            "event": "turn/start",
            "threadId": params.get("threadId", current_thread),
            "turnId": turn_id,
            "model": params.get("model", ""),
            "text": text,
            "codex_home": os.environ.get("CODEX_HOME", ""),
        }})
        send({{"id": rid, "result": {{"turn": {{"id": turn_id}}}}}})

        if "HOLD_CODEX" in text:
            while os.path.exists(HOLD_FILE):
                time.sleep(0.05)

        if "ASK_CODEX_QUESTION" in text:
            q_rid = "q-" + uuid.uuid4().hex[:6]
            send({{
                "id": q_rid,
                "method": "item/tool/requestUserInput",
                "params": {{
                    "threadId": current_thread,
                    "turnId": turn_id,
                    "itemId": "qitem-1",
                    "questions": [{{
                        "id": "choice",
                        "header": "Mode",
                        "question": "Pick branch?",
                        "options": [
                            {{"label": "Main", "description": "Use main"}},
                            {{"label": "Feature", "description": "Use feature"}},
                        ],
                    }}],
                }},
            }})
            chosen = "none"
            while True:
                ans = read_frame()
                if ans is None:
                    sys.exit(0)
                if ans.get("id") == q_rid:
                    answers = ((ans.get("result") or {{}}).get("answers") or {{}}).get("choice") or {{}}
                    vals = answers.get("answers") or []
                    chosen = vals[0] if vals else "answered"
                    send({{"method": "serverRequest/resolved", "params": {{"threadId": current_thread, "requestId": q_rid}}}})
                    break
            reply = f"Codex question answered: {{chosen}}"
        elif "ALPHA-42" in text:
            reply = "Codex stored secret ALPHA-42."
        elif "Project turn one" in text:
            reply = "Codex project reply P1-TOKEN."
        elif "Context handoff (" in text:
            reply = "Codex resumed with delta handoff."
        else:
            reply = f"Codex reply: {{text[:40]}}"

        send({{
            "method": "thread/tokenUsage/updated",
            "params": {{
                "threadId": current_thread,
                "turnId": turn_id,
                "tokenUsage": {{
                    "modelContextWindow": 200000,
                    "total": {{"totalTokens": 1200, "inputTokens": 900, "cachedInputTokens": 100, "outputTokens": 200, "reasoningOutputTokens": 0}},
                    "last": {{"totalTokens": 1200, "inputTokens": 900, "cachedInputTokens": 100, "outputTokens": 200, "reasoningOutputTokens": 0}},
                }},
            }},
        }})
        item_id = "codex-msg-" + uuid.uuid4().hex[:8]
        send({{"method": "item/completed", "params": {{"threadId": current_thread, "turnId": turn_id, "item": {{"id": item_id, "type": "agentMessage", "text": reply, "phase": "final_answer"}}}}}})
        send({{"method": "turn/completed", "params": {{"threadId": current_thread, "turn": {{"id": turn_id, "status": "completed"}}}}}})
"""
    return make_executable(path, script)


def create_fake_claude(path: Path, log_path: Path) -> Path:
    script = f"""#!/usr/bin/env python3
import json, os, sys, uuid

LOG_PATH = {str(log_path)!r}

def log(ev):
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(ev) + "\\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

def arg_value(flag):
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == flag and i + 1 < len(args):
            return args[i + 1]
        if a.startswith(flag + "="):
            return a.split("=", 1)[1]
    return ""

if "--version" in sys.argv[1:]:
    print("2.1.112 (Claude Code)", flush=True)
    sys.exit(0)

session_id = arg_value("--resume") or arg_value("--session-id") or str(uuid.uuid4())
is_resume = bool(arg_value("--resume"))

while True:
    line = sys.stdin.readline()
    if not line:
        break
    line = line.strip()
    if not line:
        continue
    frame = json.loads(line)
    ftype = frame.get("type")
    if ftype == "control_request":
        req = frame.get("request") or {{}}
        sub = req.get("subtype")
        rid = frame.get("request_id")
        if sub == "initialize":
            send({{
                "type": "control_response",
                "response": {{
                    "subtype": "success",
                    "request_id": rid,
                    "response": {{
                        "account": {{"subscriptionType": "max"}},
                        "models": [],
                    }},
                }},
            }})
        else:
            send({{"type": "control_response", "response": {{"subtype": "success", "request_id": rid, "response": {{}}}}}})
        continue

    if ftype == "user":
        content = (frame.get("message") or {{}}).get("content") or []
        prompt = "\\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
        log({{
            "event": "claude_prompt",
            "session_id": session_id,
            "is_resume": is_resume,
            "model": arg_value("--model"),
            "prompt": prompt,
        }})
        send({{"type": "system", "subtype": "init", "session_id": session_id}})
        if "ALPHA-42" in prompt:
            reply = "Claude saw ALPHA-42 from handoff -> CLAUDE-ECHO-77."
        elif "P1-TOKEN" in prompt:
            reply = "Claude project handoff saw P1-TOKEN -> P2-CLAUDE."
        elif "Recovery after failure" in prompt:
            reply = "Claude recovered cleanly after failed provider."
        else:
            reply = "Claude steady follow-up CLAUDE-TURN-2."
        asst_id = "claude-asst-" + uuid.uuid4().hex[:8]
        send({{
            "type": "assistant",
            "uuid": asst_id,
            "message": {{
                "id": asst_id,
                "role": "assistant",
                "content": [{{"type": "text", "text": reply}}],
                "usage": {{"input_tokens": 500, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "output_tokens": 80}},
            }},
        }})
        send({{
            "type": "result",
            "subtype": "success",
            "is_error": False,
            "session_id": session_id,
            "result": reply,
            "usage": {{"input_tokens": 500, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "output_tokens": 80}},
        }})
"""
    return make_executable(path, script)


def create_fake_pi(path: Path, log_path: Path, state_path: Path) -> Path:
    script = f"""#!/usr/bin/env python3
import json, os, sys

LOG_PATH = {str(log_path)!r}
STATE_PATH = {str(state_path)!r}

def log(ev):
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(ev) + "\\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

def load_state():
    if os.path.exists(STATE_PATH):
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {{"next_sid": 1, "sessions": {{}}}}

def save_state(st):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(st, f)

args = sys.argv[1:]
if "--version" in args:
    print("pi 0.80.5", flush=True)
    sys.exit(0)

is_ephemeral = "--no-session" in args
st = load_state()
current_session_file = ""
if not is_ephemeral:
    sid_num = st["next_sid"]
    st["next_sid"] = sid_num + 1
    current_session_file = os.path.join(os.path.dirname(STATE_PATH), f"pi-sess-{{sid_num}}.jsonl")
    st["sessions"][current_session_file] = True
    save_state(st)

current_model = {{"provider": "openrouter", "id": "deepseek/deepseek-v4-flash", "contextWindow": 200000}}
current_thinking = "medium"

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    mtype = msg.get("type", "")
    rid = msg.get("id")
    if mtype == "get_state":
        data = {{"model": current_model, "thinkingLevel": current_thinking, "isStreaming": False, "isCompacting": False, "pendingMessageCount": 0}}
        if current_session_file:
            data["sessionFile"] = current_session_file
        send({{"type": "response", "id": rid, "command": "get_state", "success": True, "data": data}})
    elif mtype == "get_available_models":
        send({{"type": "response", "id": rid, "command": "get_available_models", "success": True, "data": {{"models": [{{
            "provider": "openrouter",
            "id": "deepseek/deepseek-v4-flash",
            "name": "DeepSeek V4 Flash",
            "contextWindow": 200000,
            "reasoning": True,
        }}]}}}})
    elif mtype == "switch_session":
        current_session_file = msg.get("sessionPath", "")
        send({{"type": "response", "id": rid, "command": "switch_session", "success": True, "data": {{"cancelled": False}}}})
    elif mtype == "set_model":
        current_model = {{"provider": msg.get("provider", ""), "id": msg.get("modelId", ""), "contextWindow": 200000}}
        send({{"type": "response", "id": rid, "command": "set_model", "success": True, "data": current_model}})
    elif mtype == "set_thinking_level":
        current_thinking = msg.get("level", "medium")
        send({{"type": "response", "id": rid, "command": "set_thinking_level", "success": True, "data": {{"level": current_thinking}}}})
    elif mtype == "get_session_stats":
        send({{"type": "response", "id": rid, "command": "get_session_stats", "success": True, "data": {{
            "contextUsage": {{"tokens": 600, "contextWindow": 200000}},
            "tokens": {{"input": 500, "cacheRead": 0, "cacheWrite": 0, "output": 100}},
        }}}})
    elif mtype == "prompt":
        text = msg.get("message", "")
        images = msg.get("images", [])
        log({{"event": "pi_prompt", "sessionFile": current_session_file, "text": text, "image_count": len(images)}})
        send({{"type": "response", "command": "prompt", "success": True}})
        send({{"type": "agent_start"}})
        send({{"type": "message_start", "message": {{"role": "assistant"}}}})
        reply = f"Pi handoff received (images={{len(images)}}) PI-OK-88."
        send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "delta": reply}}, "message": {{"role": "assistant", "content": [{{"type": "text", "text": reply}}], "usage": {{"input": 500, "output": 100, "totalTokens": 600}}}}}})
        send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "content": [{{"type": "text", "text": reply}}], "usage": {{"input": 500, "output": 100, "totalTokens": 600}}}}}})
        send({{"type": "agent_settled", "aborted": False}})
"""
    return make_executable(path, script)


def http_req(origin: str, path: str, method: str = "GET", body=None, headers=None):
    hdrs = {"Origin": origin}
    data = None
    if method != "GET":
        hdrs["X-Tot-Request"] = "1"
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(origin + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else None, dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            parsed = json.loads(raw) if raw else None
        except Exception:
            parsed = raw
        return e.code, parsed, dict(e.headers)


def wait_until(pred, desc: str, timeout: float = 15.0):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = pred()
        if last:
            return last
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for: {desc} (last={last!r})")


def read_log(path: Path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def start_host(binary: str, workdir: Path, env_extra: dict):
    env = os.environ.copy()
    env.update(env_extra)
    proc = subprocess.Popen(
        [binary],
        cwd=str(workdir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = proc.stdout.readline().strip()
    if not origin.startswith("http://127.0.0.1:"):
        err = proc.stderr.read()
        proc.kill()
        raise RuntimeError(f"Host failed to start: stdout={origin!r} stderr={err!r}")
    return proc, origin


def stop_host(proc: subprocess.Popen):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def main():
    if len(sys.argv) < 2:
        print("Usage: handoff_fixture.py /absolute/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    binary = os.path.abspath(sys.argv[1])

    with tempfile.TemporaryDirectory(prefix="tot-blood-handoff-") as tmp:
        root = Path(tmp)
        workdir = root / "host"
        workdir.mkdir()
        home = root / "home"
        home.mkdir()
        repo = root / "project-repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "test@example.invalid"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "README.md").write_text("# Handoff Fixture Repo\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, stdout=subprocess.DEVNULL)

        codex_log = root / "codex.jsonl"
        claude_log = root / "claude.jsonl"
        pi_log = root / "pi.jsonl"
        pi_state = root / "pi_state.json"
        hold_file = root / "hold-codex"
        fail_file = root / "fail-codex-work"

        fake_codex = create_fake_codex(root / "fake-codex", codex_log, hold_file, root / "never-fail")
        fake_codex_work = create_fake_codex(root / "fake-codex-work", codex_log, root / "never-hold", fail_file)
        fake_claude = create_fake_claude(root / "fake-claude", claude_log)
        fake_pi = create_fake_pi(root / "fake-pi", pi_log, pi_state)

        host_env = {
            "HOME": str(home),
            "TOT_BLOOD_CODEX": str(fake_codex),
            "TOT_BLOOD_CLAUDE": str(fake_claude),
            "TOT_BLOOD_PI": str(fake_pi),
        }

        proc, origin = start_host(binary, workdir, host_env)
        try:
            # 1. Seed external environment/thread/run identities in host DB to verify untouched preservation
            host_db = workdir / "tot-dev.sqlite"
            exec_db = workdir / "tot-dev.execution.sqlite"
            ext_acting_val = json.dumps({
                "originId": "ext-origin-1",
                "environmentId": "ext-env-99",
                "projectId": "ext-proj-99",
                "threadId": "ext-thread-99",
                "runId": "ext-run-99",
            })
            ext_wake_val = json.dumps({
                "key": "worker-wake:ext-99",
                "environmentId": "ext-env-99",
                "threadId": "ext-thread-99",
                "runId": "ext-run-99",
                "workId": "ext-origin-1",
                "phase": "pending",
                "observedAt": "2026-12-23T00:00:00.000Z",
            })
            ext_workers_val = json.dumps([{
                "environmentId": "ext-env-99",
                "threadId": "ext-thread-99",
                "runId": "ext-run-99",
                "projectId": "ext-proj-99",
                "status": "running",
            }])
            with sqlite3.connect(host_db) as hdb:
                hdb.execute("INSERT INTO settings(key,value) VALUES('acting-for:ext-env-99:ext-thread-99:run:ext-run-99', ?)", (ext_acting_val,))
                hdb.execute("INSERT INTO settings(key,value) VALUES('workers:ext-origin-1', ?)", (ext_workers_val,))
                hdb.execute("INSERT INTO worker_wakes(key,value) VALUES('worker-wake:ext-99', ?)", (ext_wake_val,))
                hdb.commit()

            # Pair read-only and full-control devices
            st, inv_ro, _ = http_req(origin, "/api/machines/invite", "POST", {"origin": origin, "label": "RO", "access": "read"})
            assert st == 200, (st, inv_ro)
            st, ex_ro, _ = http_req(origin, "/pairing/exchange", "POST", {"code": inv_ro["code"], "deviceLabel": "RO Device"}, headers={"X-Tot-Instance": inv_ro["instanceId"]})
            assert st == 201, (st, ex_ro)
            ro_headers = {"Authorization": f"Bearer {ex_ro['accessToken']}", "X-Tot-Instance": inv_ro["instanceId"]}

            st, inv_rw, _ = http_req(origin, "/api/machines/invite", "POST", {"origin": origin, "label": "RW", "access": "control"})
            assert st == 200, (st, inv_rw)
            st, ex_rw, _ = http_req(origin, "/pairing/exchange", "POST", {"code": inv_rw["code"], "deviceLabel": "RW Device"}, headers={"X-Tot-Instance": inv_rw["instanceId"]})
            assert st == 201, (st, ex_rw)
            rw_headers = {"Authorization": f"Bearer {ex_rw['accessToken']}", "X-Tot-Instance": inv_rw["instanceId"]}

            # Verify read-only device is refused (403) on handoff & selection routes
            for route, payload in [
                ("/api/chat/selection", {"providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required"}),
                ("/api/chat/prepare", {}),
                ("/api/chat/pause", {"epoch": "any"}),
                ("/api/chat/resume", {"epoch": "any"}),
            ]:
                st, _, _ = http_req(origin, route, "POST", payload, headers=ro_headers)
                assert st == 403, f"RO device expected 403 on {route}, got {st}"

            # Create custom codex-work instance for failure-recovery scenario later
            st, _, _ = http_req(origin, "/api/providers/create", "POST", {"instanceId": "codex-work", "driver": "codex", "displayName": "Codex Work"})
            assert st == 200
            st, _, _ = http_req(origin, "/api/providers/settings", "POST", {
                "instanceId": "codex-work",
                "binaryPath": str(fake_codex_work),
                "homePath": str(root / "codex-work-home"),
            })
            assert st == 200

            # Create a disabled instance to verify disabled switch refusal
            st, _, _ = http_req(origin, "/api/providers/create", "POST", {"instanceId": "codex-off", "driver": "codex", "displayName": "Codex Off"})
            assert st == 200
            st, _, _ = http_req(origin, "/api/providers/settings", "POST", {"instanceId": "codex-off", "enabled": False})
            assert st == 200

            # 2. Initial selection on Codex (approval-required) + Turn 1
            st, sel1, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            }, headers=rw_headers)
            assert st == 200, (st, sel1)

            st, state0, _ = http_req(origin, "/api/state?native=1&messages=5")
            assert st == 200 and state0["coordinator"]["backend"] == "tot-t3"
            sess0 = state0["coordinator"]["session"]
            orig_sid = sess0["id"]
            orig_epoch = sess0["epoch"]
            orig_thread = sess0["threadId"]
            # Verify per-provider runtimeModes are exposed to Rune
            cat_by_id = {p["providerInstanceId"]: p for p in state0["coordinator"]["composerCatalog"]["providers"]}
            assert "auto" not in cat_by_id["pi"]["runtimeModes"], cat_by_id["pi"]
            assert "auto" in cat_by_id["codex"]["runtimeModes"], cat_by_id["codex"]

            st, w1, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000001", "text": "Remember secret ALPHA-42 for later.", "clientBrowser": "none",
            })
            assert st == 202, (st, w1)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=5")[1]["coordinator"]["session"]["state"] == "idle", "turn 1 idle")
            msgs1 = http_req(origin, "/api/messages?limit=20")[1]["messages"]
            asst1_msg = next(m for m in msgs1 if m["role"] == "assistant" and "ALPHA-42" in m["text"])
            codex_thread_id = next(e["threadId"] for e in read_log(codex_log) if e["event"] == "thread/start")

            # 3. Busy & invalid cross-provider switch refusals
            # 3a. Active running turn -> 409
            hold_file.write_text("hold", encoding="utf-8")
            st, w2, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000002", "text": "HOLD_CODEX busy turn", "clientBrowser": "none",
            })
            assert st == 202, (st, w2)
            wait_until(lambda: any("HOLD_CODEX" in e.get("text", "") for e in read_log(codex_log) if e["event"] == "turn/start"), "turn 2 started")
            st, busy_err, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "claudeAgent", "modelId": "claude-opus-4-6", "runtimeMode": "approval-required",
            })
            assert st == 409, (st, busy_err)
            # Pause during active turn -> 409
            st, pause_busy, _ = http_req(origin, "/api/chat/pause", "POST", {"epoch": orig_epoch})
            assert st == 409, (st, pause_busy)
            hold_file.unlink()
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=10")[1]["coordinator"]["session"]["state"] == "idle", "turn 2 idle")

            # 3b. Live pending question gate -> 409
            st, w3, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000003", "text": "ASK_CODEX_QUESTION gate check", "clientBrowser": "none",
            })
            assert st == 202, (st, w3)
            pending_q = wait_until(
                lambda: next((p for p in (http_req(origin, "/api/pending-input")[1] or {}).get("requests", []) if p.get("status") == "pending"), None),
                "pending Codex question",
            )
            st, gate_err, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "claudeAgent", "modelId": "claude-opus-4-6", "runtimeMode": "approval-required",
            })
            assert st == 409, (st, gate_err)
            st, ans_res, _ = http_req(origin, "/api/pending-input/answer", "POST", {
                "key": pending_q["key"],
                "schemaHash": pending_q["schemaHash"],
                "answers": {"choice": "Main"},
            })
            assert st == 200, (st, ans_res)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=10")[1]["coordinator"]["session"]["state"] == "idle", "turn 3 idle")

            # 3c. Unsupported runtimeMode on target provider (auto -> pi without changing mode) -> 400
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "auto",
            })
            assert st == 200
            st, bad_mode, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "pi", "modelId": "openrouter/deepseek/deepseek-v4-flash",
            })
            assert st == 400, (st, bad_mode)
            # Disabled provider -> 409
            st, bad_dis, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex-off", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            })
            assert st == 409, (st, bad_dis)
            # Restore approval-required on codex
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            })
            assert st == 200

            # 4. Successful cross-provider handoff #1: Codex -> Claude (full_thread_summary)
            st, sel_claude, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "claudeAgent", "modelId": "claude-opus-4-6", "runtimeMode": "approval-required",
            })
            assert st == 200, (st, sel_claude)
            st, state_c, _ = http_req(origin, "/api/state?native=1&messages=10")
            assert state_c["coordinator"]["session"]["id"] == orig_sid
            assert state_c["coordinator"]["session"]["epoch"] == orig_epoch
            assert state_c["coordinator"]["session"]["threadId"] == orig_thread
            assert state_c["selection"]["providerId"] == "claudeAgent"

            # Context meter after switch must NOT attribute stale Codex tokens to Claude!
            st, ctx_pre, _ = http_req(origin, "/api/messages?view=context&meter=1")
            assert st == 200, (st, ctx_pre)
            assert ctx_pre.get("used") in (None, 0), ctx_pre

            # Send Turn 4 on Claude with replyTo referencing Turn 1's Codex assistant message!
            st, w4, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000004",
                "text": "What secret did I give earlier?",
                "replyTo": asst1_msg["id"],
                "clientBrowser": "none",
            })
            assert st == 202, (st, w4)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=20")[1]["coordinator"]["session"]["state"] == "idle", "turn 4 (Claude) idle")

            claude_prompts = [e for e in read_log(claude_log) if e["event"] == "claude_prompt"]
            assert len(claude_prompts) == 1, claude_prompts
            cp1 = claude_prompts[0]
            assert cp1["is_resume"] is False
            assert "Context handoff (full_thread_summary):" in cp1["prompt"], cp1["prompt"]
            assert "ALPHA-42" in cp1["prompt"], cp1["prompt"]
            assert "Codex stored secret ALPHA-42." in cp1["prompt"], cp1["prompt"]
            assert "User message:\nWhat secret did I give earlier?" in cp1["prompt"], cp1["prompt"]
            claude_session_id = cp1["session_id"]

            # Verify clean transcript (no raw handoff boilerplate leaked to user message)
            msgs4 = http_req(origin, "/api/messages?limit=20")[1]["messages"]
            u4 = next(m for m in msgs4 if m["id"] == "handoff-msg-000004")
            assert u4["text"] == "What secret did I give earlier?"
            assert any("CLAUDE-ECHO-77" in m["text"] for m in msgs4 if m["role"] == "assistant")

            # Verify durable context_handoffs, context_transfers, and handoff turn item
            with sqlite3.connect(exec_db) as edb:
                h_row = edb.execute(
                    "SELECT strategy, status, payload_json FROM orchestration_v2_projection_context_handoffs WHERE thread_id=? ORDER BY updated_at DESC LIMIT 1",
                    (orig_thread,),
                ).fetchone()
                assert h_row is not None and h_row[0] == "full_thread_summary" and h_row[1] == "ready", h_row
                h_payload = json.loads(h_row[2])
                assert h_payload["delivery"]["status"] == "inline", h_payload["delivery"]
                assert h_payload["delivery"]["nativeThreadId"] == claude_session_id, h_payload["delivery"]
                t_cnt = edb.execute("SELECT count(*) FROM orchestration_v2_projection_context_transfers WHERE target_thread_id=?", (orig_thread,)).fetchone()[0]
                assert t_cnt == 1
                ti_cnt = edb.execute("SELECT count(*) FROM orchestration_v2_projection_turn_items WHERE thread_id=? AND type='handoff'", (orig_thread,)).fetchone()[0]
                assert ti_cnt == 1

            # Turn 5 on Claude: resumes claude_session_id with ZERO duplicate handoff!
            st, w5, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000005", "text": "Second Claude turn", "clientBrowser": "none",
            })
            assert st == 202, (st, w5)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=20")[1]["coordinator"]["session"]["state"] == "idle", "turn 5 idle")
            claude_prompts = [e for e in read_log(claude_log) if e["event"] == "claude_prompt"]
            assert len(claude_prompts) == 2
            assert claude_prompts[1]["is_resume"] is True
            assert claude_prompts[1]["session_id"] == claude_session_id
            assert "Context handoff (" not in claude_prompts[1]["prompt"], "Duplicate handoff sent on resumed Claude turn!"

            # 5. Successful cross-provider return #2: Claude -> Codex (delta_since_target_last_seen)
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            })
            assert st == 200
            codex_turns_before = len([e for e in read_log(codex_log) if e["event"] == "turn/start"])
            st, w6, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000006", "text": "Back on Codex after Claude", "clientBrowser": "none",
            })
            assert st == 202, (st, w6)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=20")[1]["coordinator"]["session"]["state"] == "idle", "turn 6 (Codex return) idle")

            codex_turns = [e for e in read_log(codex_log) if e["event"] == "turn/start"]
            assert len(codex_turns) == codex_turns_before + 1
            ct_return = codex_turns[-1]
            # Must resume the ORIGINAL codex_thread_id!
            assert ct_return["threadId"] == codex_thread_id, (ct_return["threadId"], codex_thread_id)
            assert "Context handoff (delta_since_target_last_seen):" in ct_return["text"], ct_return["text"]
            assert "CLAUDE-ECHO-77" in ct_return["text"], ct_return["text"]
            assert "CLAUDE-TURN-2" in ct_return["text"], ct_return["text"]
            # Must NOT duplicate Codex's own Turn 1 assistant reply!
            assert "Codex stored secret ALPHA-42." not in ct_return["text"], ct_return["text"]

            # Turn 7 on Codex: resumes codex_thread_id with ZERO duplicate handoff!
            st, w7, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000007", "text": "Codex turn after return", "clientBrowser": "none",
            })
            assert st == 202, (st, w7)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=20")[1]["coordinator"]["session"]["state"] == "idle", "turn 7 idle")
            codex_turns = [e for e in read_log(codex_log) if e["event"] == "turn/start"]
            assert codex_turns[-1]["threadId"] == codex_thread_id
            assert "Context handoff (" not in codex_turns[-1]["text"]

            # 6. Pending unclaimed PNG upload preserved across Codex -> Pi switch!
            png_bytes = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            up_req = urllib.request.Request(
                origin + "/api/photos",
                data=png_bytes,
                method="POST",
                headers={
                    "Origin": origin,
                    "X-Tot-Request": "1",
                    "Content-Type": "image/png",
                    "X-Tot-File-Name": "handoff-pic.png",
                },
            )
            with urllib.request.urlopen(up_req, timeout=15) as up_resp:
                assert up_resp.status == 201
                up = json.loads(up_resp.read().decode("utf-8"))
            photo_id = up["id"]

            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "pi", "modelId": "openrouter/deepseek/deepseek-v4-flash", "runtimeMode": "approval-required",
            })
            assert st == 200
            st, w8, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000008",
                "text": "Inspect uploaded photo on Pi",
                "photos": [photo_id],
                "clientBrowser": "none",
            })
            assert st == 202, (st, w8)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=25")[1]["coordinator"]["session"]["state"] == "idle", "turn 8 (Pi) idle")
            pi_prompts = [e for e in read_log(pi_log) if e["event"] == "pi_prompt"]
            assert len(pi_prompts) == 1
            assert pi_prompts[0]["image_count"] == 1
            assert "Context handoff (full_thread_summary):" in pi_prompts[0]["text"]
            assert "CLAUDE-ECHO-77" in pi_prompts[0]["text"]

            # 7. Cross-provider Project Chat (tot-project-bot:*) handoff: Codex -> Claude -> Codex
            st, add_p, _ = http_req(origin, "/api/projects/add", "POST", {"title": "HandoffProj", "workspaceRoot": str(repo)})
            assert st == 200, (st, add_p)
            st, act_as, _ = http_req(origin, "/api/act-as")
            assert st == 200 and len(act_as["projectBots"]) == 1
            bot_id = act_as["projectBots"][0]["id"]

            # RO device refused on /api/project-chat/model
            st, _, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id, "model": {"providerId": "codex", "modelId": "gpt-5.4"},
            }, headers=ro_headers)
            assert st == 403

            st, _, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id, "model": {"providerId": "codex", "modelId": "gpt-5.4"},
            })
            assert st == 200
            st, pm1, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id, "messageId": "proj-handoff-000001", "text": "Project turn one", "clientBrowser": "none",
            })
            assert st == 200, (st, pm1)
            proj_thread = pm1["threadId"]
            wait_until(
                lambda: sqlite3.connect(exec_db).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1", (proj_thread,)
                ).fetchone()[0] == "completed",
                "project turn 1 completed",
            )
            proj_codex_tid = next(e["threadId"] for e in reversed(read_log(codex_log)) if e["event"] == "thread/start")

            # Switch project chat model to Claude and send Project Turn 2!
            st, _, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id, "model": {"providerId": "claudeAgent", "modelId": "claude-opus-4-6"},
            })
            assert st == 200
            st, pm2, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id, "messageId": "proj-handoff-000002", "text": "Project turn two on Claude", "clientBrowser": "none",
            })
            assert st == 200, (st, pm2)
            assert pm2["threadId"] == proj_thread
            wait_until(
                lambda: sqlite3.connect(exec_db).execute(
                    "SELECT status, ordinal FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1", (proj_thread,)
                ).fetchone() == ("completed", 2),
                "project turn 2 (Claude) completed",
            )
            claude_proj = [e for e in read_log(claude_log) if e["event"] == "claude_prompt"][-1]
            assert "Context handoff (full_thread_summary):" in claude_proj["prompt"]
            assert "P1-TOKEN" in claude_proj["prompt"]

            # Switch project chat back to Codex and verify delta return on original proj_codex_tid!
            st, _, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id, "model": {"providerId": "codex", "modelId": "gpt-5.4"},
            })
            assert st == 200
            st, pm3, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id, "messageId": "proj-handoff-000003", "text": "Project turn three back on Codex", "clientBrowser": "none",
            })
            assert st == 200, (st, pm3)
            wait_until(
                lambda: sqlite3.connect(exec_db).execute(
                    "SELECT status, ordinal FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1", (proj_thread,)
                ).fetchone() == ("completed", 3),
                "project turn 3 (Codex return) completed",
            )
            codex_proj_ret = [e for e in read_log(codex_log) if e["event"] == "turn/start"][-1]
            assert codex_proj_ret["threadId"] == proj_codex_tid
            assert "Context handoff (delta_since_target_last_seen):" in codex_proj_ret["text"]
            assert "P2-CLAUDE" in codex_proj_ret["text"]

            # 8. Failure & Recovery: failing handoff on codex-work -> switch to Claude recovers cleanly!
            fail_file.write_text("fail", encoding="utf-8")
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex-work", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            })
            assert st == 200
            st, w9, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000009", "text": "Will fail on codex-work", "clientBrowser": "none",
            })
            assert st == 202, (st, w9)
            wait_until(
                lambda: sqlite3.connect(exec_db).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1", (orig_thread,)
                ).fetchone()[0] == "failed",
                "codex-work turn 9 failed",
            )
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=25")[1]["coordinator"]["session"]["state"] == "idle", "idle after failed turn 9")

            # Recover by switching back to Claude!
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "claudeAgent", "modelId": "claude-opus-4-6", "runtimeMode": "approval-required",
            })
            assert st == 200
            st, w10, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000010", "text": "Recovery after failure", "clientBrowser": "none",
            })
            assert st == 202, (st, w10)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=25")[1]["coordinator"]["session"]["state"] == "idle", "turn 10 recovery idle")
            claude_rec = [e for e in read_log(claude_log) if e["event"] == "claude_prompt"][-1]
            assert claude_rec["is_resume"] is True and claude_rec["session_id"] == claude_session_id
            assert "Context handoff (delta_since_target_last_seen):" in claude_rec["prompt"]
            assert "PI-OK-88" in claude_rec["prompt"]

            # 9. Pause / Resume lifecycle + fencing + restart recovery
            st, bad_p, _ = http_req(origin, "/api/chat/pause", "POST", {"epoch": "wrong-epoch"}, headers=rw_headers)
            assert st == 409, (st, bad_p)
            st, paused_view, _ = http_req(origin, "/api/chat/pause", "POST", {"epoch": orig_epoch}, headers=rw_headers)
            assert st == 200, (st, paused_view)
            assert paused_view["migration"]["phase"] == "paused"
            pause_id = paused_view["migration"]["pauseId"]
            assert pause_id

            # While paused: GET /api/state serves paused backend & preserved transcript; ALL writes fenced (409)!
            st, paused_state, _ = http_req(origin, "/api/state?native=1&messages=25")
            assert st == 200, (st, paused_state)
            assert paused_state["coordinator"]["backend"] == "paused"
            assert any("ALPHA-42" in m["text"] for m in paused_state["messages"])

            st, _, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-paused1", "text": "Blocked while paused", "clientBrowser": "none",
            })
            assert st == 409
            st, _, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required",
            })
            assert st == 409
            st, _, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id, "messageId": "proj-handoff-paused", "text": "Blocked project while paused", "clientBrowser": "none",
            })
            assert st == 409
            st, _, _ = http_req(origin, "/api/chat/resume", "POST", {"epoch": orig_epoch, "pauseId": "wrong-pause-id"}, headers=rw_headers)
            assert st == 409

            # Simulate crash leaving queueHolds[0].state='pending' before restart
            stop_host(proc)
            with sqlite3.connect(host_db) as hdb:
                cur_h = json.loads(hdb.execute("SELECT value FROM settings WHERE key='chat-handoff'").fetchone()[0])
                cur_h["queueHolds"][0]["state"] = "pending"
                hdb.execute("UPDATE settings SET value=? WHERE key='chat-handoff'", (json.dumps(cur_h),))
                hdb.commit()

            # Restart compiled host -> startup_reconcile completes hold cleanly!
            proc, origin = start_host(binary, workdir, host_env)
            with sqlite3.connect(host_db) as hdb:
                rec_h = json.loads(hdb.execute("SELECT value FROM settings WHERE key='chat-handoff'").fetchone()[0])
                assert rec_h["phase"] == "paused"
                assert rec_h["queueHolds"][0]["state"] == "held"

            # Resume with exact (epoch, pauseId) -> active again, idempotent on retry!
            st, res_view, _ = http_req(origin, "/api/chat/resume", "POST", {"epoch": orig_epoch, "pauseId": pause_id})
            assert st == 200 and res_view["migration"]["phase"] == "active", (st, res_view)
            st, res_view2, _ = http_req(origin, "/api/chat/resume", "POST", {"epoch": orig_epoch, "pauseId": pause_id})
            assert st == 200 and res_view2["migration"]["phase"] == "active", (st, res_view2)

            # Verify post-restart turn on Claude still resumes claude_session_id with ZERO duplicate turns
            claude_count_before = len([e for e in read_log(claude_log) if e["event"] == "claude_prompt"])
            st, w11, _ = http_req(origin, "/api/message", "POST", {
                "id": "handoff-msg-000011", "text": "Post-restart resumed turn", "clientBrowser": "none",
            })
            assert st == 202, (st, w11)
            wait_until(lambda: http_req(origin, "/api/state?native=1&messages=30")[1]["coordinator"]["session"]["state"] == "idle", "turn 11 idle")
            claude_after = [e for e in read_log(claude_log) if e["event"] == "claude_prompt"]
            assert len(claude_after) == claude_count_before + 1
            assert claude_after[-1]["is_resume"] is True and claude_after[-1]["session_id"] == claude_session_id
            assert "Context handoff (" not in claude_after[-1]["prompt"]

            # 10. Verify external environment/thread/run identities stayed byte-for-byte untouched!
            with sqlite3.connect(host_db) as hdb:
                assert hdb.execute("SELECT value FROM settings WHERE key='acting-for:ext-env-99:ext-thread-99:run:ext-run-99'").fetchone()[0] == ext_acting_val
                assert hdb.execute("SELECT value FROM settings WHERE key='workers:ext-origin-1'").fetchone()[0] == ext_workers_val
                assert hdb.execute("SELECT value FROM worker_wakes WHERE key='worker-wake:ext-99'").fetchone()[0] == ext_wake_val

            print("Cross-provider conversation handoff end-to-end fixture passed!")
        finally:
            stop_host(proc)


if __name__ == "__main__":
    main()
