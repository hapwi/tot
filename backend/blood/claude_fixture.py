#!/usr/bin/env python3
"""End-to-end disposable compiled-host verification for native Blood Claude Agent provider.

Exercises Claude probing, multi-instance configuration, model/option compilation,
main chat execution, image/file attachments, WAV audio rejection, queued follow-ups,
session continuity, access modes, can_use_tool approvals & AskUserQuestion, mid-turn
interrupt with clean EOF, live context meter & run-usage receipts, SDK MCP tool
dispatch (tot_projects + worker_t3_thread_launch), real Claude project worker
execution in an isolated Git worktree with worker permission gating, Claude project
chat, concurrent Codex compatibility, and restart durability — using ONLY offline
fixture executables (never real Claude or Codex CLIs).
"""
import base64
import json
import os
import secrets
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

# Valid 1x1 transparent PNG
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)

# Minimal valid WAV header + 2 sample bytes (46 bytes > 44)
TINY_WAV = (
    b"RIFF\x26\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00"
    b"\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x02\x00\x00\x00\x00\x00"
)


def write_fake_claude(path: Path, spec: dict):
    script = f"""#!/usr/bin/env python3
import json, os, sys, time, uuid

SPEC = json.loads({json.dumps(json.dumps(spec))})
LOG_PATH = SPEC["log"]

def log_event(kind, extra=None):
    rec = {{
        "kind": kind,
        "pid": os.getpid(),
        "cwd": os.getcwd(),
        "argv": sys.argv[1:],
        "home": os.environ.get("HOME"),
        "claude_config_dir": os.environ.get("CLAUDE_CONFIG_DIR"),
        "work_env": os.environ.get("CLAUDE_WORK_ENV"),
        "entrypoint": os.environ.get("CLAUDE_CODE_ENTRYPOINT"),
    }}
    if extra:
        rec.update(extra)
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\\n")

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
    log_event("version")
    sys.stdout.write(SPEC["versionLine"] + "\\n")
    sys.stdout.flush()
    sys.exit(0)

session_id = arg_value("--resume") or arg_value("--session-id") or str(uuid.uuid4())
is_resume = bool(arg_value("--resume"))
ctrl_seq = 0

def next_ctrl_id():
    global ctrl_seq
    ctrl_seq += 1
    return f"cli-{{os.getpid()}}-{{ctrl_seq}}"

def read_frame():
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {{}}
    return json.loads(line)

def send_control_and_wait(request_obj):
    rid = next_ctrl_id()
    send({{"type": "control_request", "request_id": rid, "request": request_obj}})
    while True:
        frame = read_frame()
        if frame is None:
            return None
        if not frame:
            continue
        if frame.get("type") == "control_response":
            resp = frame.get("response") or {{}}
            if resp.get("request_id") == rid:
                return resp
        if frame.get("type") == "control_request" and (frame.get("request") or {{}}).get("subtype") == "interrupt":
            log_event("interrupted_during_control", {{"session_id": session_id}})
            send({{"type": "control_response", "response": {{"subtype": "success", "request_id": frame["request_id"], "response": {{}}}}}})
            sys.exit(0)

while True:
    frame = read_frame()
    if frame is None:
        break
    if not frame:
        continue
    ftype = frame.get("type")
    if ftype == "control_request":
        req = frame.get("request") or {{}}
        sub = req.get("subtype")
        rid = frame.get("request_id")
        if sub == "initialize":
            log_event("initialize", {{
                "session_id": session_id,
                "is_resume": is_resume,
                "sdkMcpServers": req.get("sdkMcpServers"),
                "hasAppendSystemPrompt": bool(req.get("appendSystemPrompt")),
            }})
            send({{
                "type": "control_response",
                "response": {{
                    "subtype": "success",
                    "request_id": rid,
                    "response": {{
                        "account": SPEC["account"],
                        "models": [],
                    }},
                }},
            }})
        elif sub == "interrupt":
            log_event("interrupt", {{"session_id": session_id}})
            send({{"type": "control_response", "response": {{"subtype": "success", "request_id": rid, "response": {{}}}}}})
            sys.exit(0)
        else:
            send({{"type": "control_response", "response": {{"subtype": "success", "request_id": rid, "response": {{}}}}}})
        continue

    if ftype == "user":
        content = (frame.get("message") or {{}}).get("content") or []
        block_types = [b.get("type") for b in content if isinstance(b, dict)]
        text_parts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        prompt = "\\n".join(text_parts)
        log_event("user_prompt", {{
            "session_id": session_id,
            "is_resume": is_resume,
            "model": arg_value("--model"),
            "effort": arg_value("--effort"),
            "permission_mode": arg_value("--permission-mode"),
            "settings": arg_value("--settings"),
            "tools": arg_value("--tools"),
            "block_types": block_types,
            "prompt": prompt,
        }})

        send({{"type": "system", "subtype": "init", "session_id": session_id}})

        if "HOLD_UNTIL_RELEASE" in prompt:
            hold_path = SPEC["holdFile"]
            while os.path.exists(hold_path):
                time.sleep(0.05)

        if "WAIT_FOR_INTERRUPT" in prompt:
            send({{"type": "stream_event", "event": {{"type": "content_block_delta", "delta": {{"type": "text_delta", "text": "Working before interrupt..."}}}}}})
            # Poll stdin for interrupt control_request and exit cleanly on EOF without emitting result!
            while True:
                nxt = read_frame()
                if nxt is None:
                    sys.exit(0)
                if nxt.get("type") == "control_request" and (nxt.get("request") or {{}}).get("subtype") == "interrupt":
                    log_event("interrupt_ack_and_eof", {{"session_id": session_id}})
                    send({{"type": "control_response", "response": {{"subtype": "success", "request_id": nxt["request_id"], "response": {{}}}}}})
                    sys.exit(0)

        if "NEED_PERMISSION" in prompt:
            tuid = "toolu_perm_" + uuid.uuid4().hex[:8]
            send({{
                "type": "assistant",
                "uuid": "asst-tool-" + tuid,
                "message": {{
                    "id": "msg-tool-" + tuid,
                    "role": "assistant",
                    "content": [{{"type": "tool_use", "id": tuid, "name": "Bash", "input": {{"command": "echo approved-work"}}}}],
                    "usage": {{"input_tokens": 200, "cache_creation_input_tokens": 50, "cache_read_input_tokens": 100, "output_tokens": 40}},
                }},
            }})
            decision = send_control_and_wait({{
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "input": {{"command": "echo approved-work"}},
                "tool_use_id": tuid,
            }})
            behavior = ((decision or {{}}).get("response") or {{}}).get("behavior", "deny")
            log_event("permission_decision", {{"session_id": session_id, "behavior": behavior}})
            send({{
                "type": "user",
                "message": {{
                    "role": "user",
                    "content": [{{"type": "tool_result", "tool_use_id": tuid, "content": "perm=" + behavior, "is_error": behavior != "allow"}}],
                }},
            }})
            reply_text = f"Permission result: {{behavior}}"
        elif "NEED_QUESTION" in prompt:
            tuid = "toolu_ask_" + uuid.uuid4().hex[:8]
            decision = send_control_and_wait({{
                "subtype": "can_use_tool",
                "tool_name": "AskUserQuestion",
                "input": {{
                    "questions": [{{
                        "question": "Which target?",
                        "header": "Target",
                        "options": [
                            {{"label": "Alpha", "description": "Run alpha"}},
                            {{"label": "Beta", "description": "Run beta"}},
                        ],
                        "multiSelect": False,
                    }}]
                }},
                "tool_use_id": tuid,
            }})
            resp_body = (decision or {{}}).get("response") or {{}}
            answers = (resp_body.get("updatedInput") or {{}}).get("answers") or {{}}
            log_event("question_decision", {{"session_id": session_id, "answers": answers}})
            chosen = next(iter(answers.values()), "none")
            reply_text = f"Question answered: {{chosen}}"
        elif "DELEGATE_CLAUDE_WORKER" in prompt:
            # Exercise SDK MCP over stdio: initialize -> tools/list -> tot_projects -> worker_t3_thread_launch
            init_r = send_control_and_wait({{
                "subtype": "mcp_message",
                "server_name": "tot",
                "message": {{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {{}}}},
            }})
            list_r = send_control_and_wait({{
                "subtype": "mcp_message",
                "server_name": "tot",
                "message": {{"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {{}}}},
            }})
            tools_listed = [t["name"] for t in (((list_r or {{}}).get("response") or {{}}).get("mcp_response") or {{}}).get("result", {{}}).get("tools", [])]
            proj_r = send_control_and_wait({{
                "subtype": "mcp_message",
                "server_name": "tot",
                "message": {{"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {{"name": "mcp__tot__tot_projects", "arguments": {{}}}}}},
            }})
            proj_txt = ((((proj_r or {{}}).get("response") or {{}}).get("mcp_response") or {{}}).get("result") or {{}}).get("content", [{{}}])[0].get("text", "{{}}")
            proj_data = json.loads(proj_txt)
            projects = proj_data.get("projects") or []
            target_proj = next(p for p in projects if p.get("title") == "ClaudeRepo")
            launch_r = send_control_and_wait({{
                "subtype": "mcp_message",
                "server_name": "tot",
                "message": {{
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {{
                        "name": "mcp__tot__worker_t3_thread_launch",
                        "arguments": {{
                            "projectId": target_proj["projectId"],
                            "title": "Claude Worker Edit",
                            "task": "WORKER_EDIT_WITH_PERM please add claude_worker.txt",
                            "clientRequestId": "claude-worker-req-1",
                            "isolation": "worktree",
                            "readOnly": False,
                            "target": {{"providerInstanceId": "claudeAgent", "model": "claude-sonnet-4-6"}},
                        }},
                    }},
                }},
            }})
            launch_txt = ((((launch_r or {{}}).get("response") or {{}}).get("mcp_response") or {{}}).get("result") or {{}}).get("content", [{{}}])[0].get("text", "{{}}")
            log_event("mcp_delegate", {{"tools_count": len(tools_listed), "launch": json.loads(launch_txt)}})
            reply_text = "Delegated Claude worker via SDK MCP."
        elif "WORKER_EDIT_WITH_PERM" in prompt:
            tuid = "toolu_wperm_" + uuid.uuid4().hex[:8]
            send({{
                "type": "assistant",
                "uuid": "asst-wtool-" + tuid,
                "message": {{
                    "id": "msg-wtool-" + tuid,
                    "role": "assistant",
                    "content": [{{"type": "tool_use", "id": tuid, "name": "Write", "input": {{"file_path": "claude_worker.txt"}}}}],
                    "usage": {{"input_tokens": 300, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 80, "output_tokens": 50}},
                }},
            }})
            decision = send_control_and_wait({{
                "subtype": "can_use_tool",
                "tool_name": "Write",
                "input": {{"file_path": "claude_worker.txt"}},
                "tool_use_id": tuid,
            }})
            behavior = ((decision or {{}}).get("response") or {{}}).get("behavior", "deny")
            log_event("worker_perm_decision", {{"session_id": session_id, "behavior": behavior, "cwd": os.getcwd()}})
            if behavior == "allow":
                with open(os.path.join(os.getcwd(), "claude_worker.txt"), "w", encoding="utf-8") as wf:
                    wf.write("edited by claude worker\\n")
            send({{
                "type": "user",
                "message": {{
                    "role": "user",
                    "content": [{{"type": "tool_result", "tool_use_id": tuid, "content": "wrote claude_worker.txt", "is_error": behavior != "allow"}}],
                }},
            }})
            reply_text = f"Worker finished editing claude_worker.txt ({{behavior}})."
        else:
            # Standard turn with tool call + streaming delta + usage
            tuid = "toolu_read_" + uuid.uuid4().hex[:8]
            send({{
                "type": "assistant",
                "uuid": "asst-t-" + tuid,
                "message": {{
                    "id": "msg-t-" + tuid,
                    "role": "assistant",
                    "content": [{{"type": "tool_use", "id": tuid, "name": "Read", "input": {{"file_path": "README.md"}}}}],
                    "usage": {{"input_tokens": 1000, "cache_creation_input_tokens": 200, "cache_read_input_tokens": 300, "output_tokens": 100}},
                }},
            }})
            send({{
                "type": "user",
                "message": {{
                    "role": "user",
                    "content": [{{"type": "tool_result", "tool_use_id": tuid, "content": "ok", "is_error": False}}],
                }},
            }})
            reply_text = f"Claude reply ({{arg_value('--model')}}): {{prompt[:60]}}"

        mid = "msg-final-" + uuid.uuid4().hex[:8]
        send({{"type": "stream_event", "event": {{"type": "content_block_delta", "delta": {{"type": "text_delta", "text": reply_text}}}}}})
        send({{
            "type": "assistant",
            "uuid": "asst-" + mid,
            "message": {{
                "id": mid,
                "role": "assistant",
                "content": [{{"type": "text", "text": reply_text}}],
                "usage": {{
                    "input_tokens": 1200,
                    "cache_creation_input_tokens": 250,
                    "cache_read_input_tokens": 550,
                    "output_tokens": 180,
                }},
            }},
        }})
        send({{
            "type": "result",
            "subtype": "success",
            "session_id": session_id,
            "result": reply_text,
            "usage": {{
                "input_tokens": 1200,
                "cache_creation_input_tokens": 250,
                "cache_read_input_tokens": 550,
                "output_tokens": 180,
                "output_tokens_details": {{"thinking_tokens": 45}},
            }},
        }})
        break
"""
    path.write_text(script, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def write_fake_codex(path: Path, log_path: Path):
    script = f"""#!/usr/bin/env python3
import json, sys, uuid

LOG_PATH = {json.dumps(str(log_path))}

def log_event(kind, extra=None):
    rec = {{"kind": kind, "argv": sys.argv[1:]}}
    if extra:
        rec.update(extra)
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

tid = "01950000-0000-7000-8000-00000000c0de"
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        log_event("initialize")
        send({{"id": rid, "result": {{"userAgent": "codex-cli/0.114.0 (linux)"}}}})
    elif m == "initialized":
        continue
    elif m == "account/read":
        send({{"id": rid, "result": {{"account": {{"type": "chatgpt", "planType": "plus"}}, "requiresOpenaiAuth": True}}}})
    elif m == "model/list":
        send({{"id": rid, "result": {{"data": [{{
            "model": "gpt-5.4",
            "displayName": "GPT-5.4",
            "isDefault": True,
            "inputModalities": ["text"],
            "supportedReasoningEfforts": [{{"reasoningEffort": "medium"}}, {{"reasoningEffort": "high"}}],
            "defaultReasoningEffort": "medium",
        }}], "nextCursor": None}}}})
    elif m == "account/rateLimits/read":
        send({{"id": rid, "result": {{"rateLimits": {{"limitId": "codex", "primary": {{"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1900000000}}}}}}}})
    elif m == "thread/start":
        log_event("thread/start")
        send({{"id": rid, "result": {{"thread": {{"id": tid}}}}}})
    elif m == "thread/resume":
        tid = msg["params"]["threadId"]
        log_event("thread/resume")
        send({{"id": rid, "result": {{"thread": {{"id": tid}}}}}})
    elif m == "turn/start":
        log_event("turn/start", {{"model": msg["params"].get("model")}})
        turn_id = "codex-turn-" + uuid.uuid4().hex[:6]
        send({{"id": rid, "result": {{"turn": {{"id": turn_id}}}}}})
        send({{"method": "turn/started", "params": {{"threadId": tid, "turn": {{"id": turn_id}}}}}})
        text = "Codex sidecar reply ok"
        item_id = "msg-" + turn_id
        send({{"method": "item/agentMessage/delta", "params": {{"threadId": tid, "turnId": turn_id, "itemId": item_id, "delta": text}}}})
        send({{"method": "item/completed", "params": {{"threadId": tid, "turnId": turn_id, "item": {{"type": "agentMessage", "id": item_id, "text": text, "phase": "final_answer"}}}}}})
        send({{"method": "turn/completed", "params": {{"threadId": tid, "turn": {{"id": turn_id, "status": "completed"}}}}}})
    elif rid is not None:
        send({{"id": rid, "error": {{"code": -32601, "message": "unsupported"}}}})
"""
    path.write_text(script, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def read_log(path: Path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def start_host(binary: Path, data_dir: Path, home_dir: Path, codex_bin: Path, claude_bin: Path):
    env = {
        "HOME": str(home_dir),
        "PATH": "/usr/bin:/bin",
        "TOT_BLOOD_CODEX": str(codex_bin),
        "TOT_BLOOD_CLAUDE": str(claude_bin),
        "TOT_BLOOD_PORT": "0",
    }
    proc = subprocess.Popen(
        [str(binary)],
        cwd=str(data_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = proc.stdout.readline().strip()
    assert origin.startswith("http://127.0.0.1:"), f"host failed to start: {origin!r} stderr={proc.stderr.read()}"
    return proc, origin


def wait_until(pred, timeout=15.0, desc="condition"):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = pred()
        if last:
            return last
        time.sleep(0.08)
    raise AssertionError(f"Timed out waiting for {desc}; last={last!r}")


def run_checks(binary: Path):
    with tempfile.TemporaryDirectory(prefix="tot-claude-e2e-") as tmp:
        root = Path(tmp)
        data_dir = root / "state"
        home_dir = root / "home"
        work_cfg = root / "claude-work-cfg"
        repo_dir = root / "claude-repo"
        data_dir.mkdir()
        home_dir.mkdir()
        work_cfg.mkdir()
        repo_dir.mkdir()

        # Initialize a real disposable Git repository for project chat & worker tests
        subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "fixture@example.invalid"], cwd=repo_dir, check=True)
        subprocess.run(["git", "config", "user.name", "Fixture"], cwd=repo_dir, check=True)
        (repo_dir / "README.md").write_text("# ClaudeRepo\n", encoding="utf-8")
        subprocess.run(["git", "add", "README.md"], cwd=repo_dir, check=True)
        subprocess.run(["git", "commit", "-m", "initial"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL)

        claude_log = root / "claude.jsonl"
        claude_work_log = root / "claude_work.jsonl"
        codex_log = root / "codex.jsonl"
        hold_file = root / "hold.lock"

        claude_bin = root / "fake_claude.py"
        claude_work_bin = root / "fake_claude_work.py"
        codex_bin = root / "fake_codex.py"

        write_fake_claude(claude_bin, {
            "log": str(claude_log),
            "holdFile": str(hold_file),
            "versionLine": "2.1.284 (Claude Code)",
            "account": {
                "email": "secret-claude@example.invalid",
                "accountId": "claude-acct-secret",
                "subscriptionType": "max_20",
                "tokenSource": "oauth",
                "apiProvider": "firstParty",
            },
        })
        write_fake_claude(claude_work_bin, {
            "log": str(claude_work_log),
            "holdFile": str(hold_file),
            "versionLine": "2.1.111 (Claude Code)",
            "account": {
                "email": "work-secret@example.invalid",
                "tokenSource": "apiKey",
                "apiProvider": "firstParty",
            },
        })
        write_fake_codex(codex_bin, codex_log)

        client = build_opener(ProxyHandler({}))
        proc, origin = start_host(binary, data_dir, home_dir, codex_bin, claude_bin)

        def call(path, body=None, cur_origin=None, content_type=None, raw_bytes=None, extra_headers=None):
            o = cur_origin or origin
            headers = {"Origin": o, **(extra_headers or {})}
            data = raw_bytes
            if body is not None:
                headers["Content-Type"] = "application/json"
                headers["X-Tot-Request"] = "1"
                data = json.dumps(body).encode("utf-8")
            elif raw_bytes is not None:
                headers["Content-Type"] = content_type or "application/octet-stream"
                headers["X-Tot-Request"] = "1"
            req = Request(o + path, data=data, headers=headers)
            with client.open(req, timeout=15) as res:
                raw = res.read()
                return res.status, dict(res.headers.items()), (json.loads(raw) if raw else None)

        def expect_err(path, expected_status, body=None, cur_origin=None):
            try:
                status, _, payload = call(path, body=body, cur_origin=cur_origin)
                raise AssertionError(f"Expected {expected_status} for {path}, got {status}: {payload}")
            except HTTPError as exc:
                raw = exc.read()
                exc.close()
                assert exc.code == expected_status, f"{path}: expected {expected_status}, got {exc.code}: {raw}"
                return json.loads(raw) if raw else None

        try:
            host_db = sqlite3.connect(data_dir / "tot-dev.sqlite")
            exec_db = sqlite3.connect(data_dir / "tot-dev.execution.sqlite")
            env_id = exec_db.execute("SELECT id FROM tot_environment").fetchone()[0]

            # 1. Probing built-in Claude + Codex without prompts or email leakage
            status, _, view = call("/api/providers")
            assert status == 200
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"]
            by_id = {p["instanceId"]: p for p in view["providers"]}
            assert by_id["claudeAgent"]["status"] == "ready"
            assert by_id["claudeAgent"]["version"] == "2.1.284"
            assert by_id["claudeAgent"]["auth"] == "authenticated"
            assert by_id["claudeAgent"]["authType"] == "max_20"
            assert by_id["claudeAgent"]["authLabel"] == "Claude Max 20x Subscription"
            assert by_id["codex"]["status"] == "ready"
            assert "secret-claude@example.invalid" not in json.dumps(view)
            assert "claude-acct-secret" not in json.dumps(view)
            # Zero user prompts sent during probe!
            probe_events = read_log(claude_log)
            assert any(e["kind"] == "version" for e in probe_events)
            assert any(e["kind"] == "initialize" for e in probe_events)
            assert not any(e["kind"] == "user_prompt" for e in probe_events)

            # 2. Custom claude-work instance with CLAUDE_CONFIG_DIR isolation (HOME untouched!)
            call("/api/providers/create", {"instanceId": "claude-work", "driver": "claudeAgent", "displayName": "Claude Work"})
            _, _, cfg_view = call("/api/providers/settings", {
                "instanceId": "claude-work",
                "binaryPath": str(claude_work_bin),
                "homePath": str(work_cfg),
                "launchArgs": "--debug-file /tmp/ok.log --dangerously-skip-permissions",
            })
            cw = next(p for p in cfg_view["providers"] if p["instanceId"] == "claude-work")
            assert cw["status"] == "ready" and cw["version"] == "2.1.111"
            assert cw["authType"] == "apiKey" and cw["authLabel"] == "Claude API Key"
            cw_events = read_log(claude_work_log)
            assert cw_events[-1]["claude_config_dir"] == str(work_cfg)
            assert cw_events[-1]["home"] == str(home_dir)

            # Verify /api/state exposes both Claude instances & Codex with real driverKind and option descriptors
            _, _, state = call("/api/state?native=1&messages=1")
            prov_map = {p["providerInstanceId"]: p for p in state["discovery"]["providers"]}
            assert prov_map["claudeAgent"]["driverKind"] == "claudeAgent"
            assert prov_map["claude-work"]["driverKind"] == "claudeAgent"
            assert prov_map["codex"]["driverKind"] == "codex"
            opus46 = next(m for m in prov_map["claudeAgent"]["models"] if m["id"] == "claude-opus-4-6")
            desc_ids = [d["id"] for d in opus46["options"]]
            assert "effort" in desc_ids and "fastMode" in desc_ids and "contextWindow" in desc_ids
            # Older 2.1.111 claude-work excludes 2.1.280+ claude-opus-5-5
            work_slugs = {m["id"] for m in prov_map["claude-work"]["models"]}
            assert "claude-opus-4-7" in work_slugs and "claude-opus-5-5" not in work_slugs

            # 3. Select Claude for main chat with multi-options (effort + contextWindow + fastMode)
            _, _, sel = call("/api/chat/selection", {
                "providerId": "claudeAgent",
                "modelId": "claude-opus-4-6",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "approval-required",
            })
            assert sel["providerId"] == "claudeAgent"
            assert sel["modelId"] == "claude-opus-4-6"
            assert sel["options"] == {"effort": "high", "contextWindow": "1m", "fastMode": True}

            # 4. Upload PNG photo and send main chat turn #1 on Claude
            _, _, photo = call(
                "/api/photos",
                raw_bytes=TINY_PNG,
                content_type="image/png",
                extra_headers={"X-Tot-File-Name": "pixel.png"},
            )
            photo_id = photo.get("id") or (photo.get("photo") or {}).get("id")
            msg1_id = "cl-msg-1-" + secrets.token_hex(4)
            status, _, _ = call("/api/message", {
                "id": msg1_id,
                "text": "Hello Claude with PNG",
                "photos": [photo_id],
            })
            assert status == 202

            def wait_chat_idle(desc="main chat idle"):
                wait_until(
                    lambda: exec_db.execute(
                        "SELECT count(*) FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-chat:%' AND status NOT IN ('completed','failed','cancelled','interrupted','rolled_back')"
                    ).fetchone()[0] == 0,
                    desc=desc,
                )

            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Claude reply (claude-opus-4-6[1m])" in m.get("text", "")
                    for m in call("/api/messages?limit=20")[2].get("messages", [])
                ),
                desc="Claude turn #1 reply",
            )
            wait_chat_idle("turn #1 settled")

            prompts = [e for e in read_log(claude_log) if e["kind"] == "user_prompt"]
            assert len(prompts) == 1
            p1 = prompts[0]
            assert p1["is_resume"] is False
            assert p1["model"] == "claude-opus-4-6[1m]"
            assert p1["effort"] == "high"
            assert p1["permission_mode"] == "default"
            assert json.loads(p1["settings"]).get("fastMode") is True
            assert p1["block_types"] == ["image", "text"], f"expected image before text, got {p1['block_types']}"
            assert "--permission-prompt-tool=stdio" in p1["argv"]
            assert "--mcp-config" in p1["argv"]
            claude_session_id = p1["session_id"]

            # Verify live context meter & run-usage receipt
            _, _, ctx = call("/api/messages?view=context&meter=1")
            assert ctx.get("used") == 2180, f"unexpected context meter: {ctx}"
            assert ctx.get("limit") == 1000000, f"unexpected context meter: {ctx}"

            usage_rows = wait_until(
                lambda: host_db.execute("SELECT key, value FROM settings WHERE key LIKE 'run-usage:%'").fetchall(),
                desc="run-usage receipt for Claude turn",
            )
            usage_doc = json.loads(usage_rows[0][1])
            assert usage_doc["status"] == "complete", f"unexpected run-usage receipt: {usage_doc}"
            assert usage_doc["inputTokens"] == 2000
            assert usage_doc["outputTokens"] == 180
            assert usage_doc["hasSubagents"] is False
            turn_payload = json.loads(
                exec_db.execute(
                    "SELECT payload_json FROM orchestration_v2_projection_provider_turns WHERE provider_turn_id=?",
                    (usage_doc["turnId"],),
                ).fetchone()[0]
            )
            ttu = turn_payload["turnTokenUsage"]
            assert ttu["usageStatus"] == "complete"
            assert ttu["inputTokens"] == 2000
            assert ttu["cachedInputTokens"] == 550
            assert ttu["cacheCreationTokens"] == 250
            assert ttu["outputTokens"] == 180
            assert ttu["reasoningTokens"] == 45

            # Verify WAV recording attachment is refused on Claude (supportsAudioInput: false)
            _, _, wav = call(
                "/api/photos",
                raw_bytes=TINY_WAV,
                content_type="audio/wav",
                extra_headers={"X-Tot-File-Name": "clip.wav"},
            )
            wav_id = wav.get("id") or (wav.get("photo") or {}).get("id")
            expect_err("/api/message", 409, {
                "id": "cl-wav-msg-" + secrets.token_hex(6),
                "text": "Listen",
                "photos": [wav_id],
            })

            # 5. Session continuity (--resume) + queued follow-up (no unsupported active steering!)
            hold_file.write_text("hold", encoding="utf-8")
            call("/api/message", {"id": "cl-msg-2-" + secrets.token_hex(6), "text": "HOLD_UNTIL_RELEASE second turn"})
            wait_until(
                lambda: len([e for e in read_log(claude_log) if e["kind"] == "user_prompt"]) >= 2,
                desc="Claude turn #2 start",
            )
            call("/api/message", {"id": "cl-msg-3-" + secrets.token_hex(6), "text": "Queued third turn"})
            time.sleep(0.3)
            # While turn 2 is held, turn 3 must stay queued (not actively steered)
            assert len([e for e in read_log(claude_log) if e["kind"] == "user_prompt"]) == 2
            hold_file.unlink()
            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Queued third turn" in m.get("text", "")
                    for m in call("/api/messages?limit=30")[2].get("messages", [])
                ),
                desc="Queued turn #3 completion",
            )
            wait_chat_idle("turn #3 settled")
            prompts = [e for e in read_log(claude_log) if e["kind"] == "user_prompt"]
            assert prompts[1]["is_resume"] is True and prompts[1]["session_id"] == claude_session_id
            assert prompts[2]["is_resume"] is True and prompts[2]["session_id"] == claude_session_id

            # 6. can_use_tool permission gate (/api/coordinator/status + /api/coordinator/answer)
            call("/api/message", {"id": "cl-perm-" + secrets.token_hex(6), "text": "NEED_PERMISSION run bash"})
            perm_card = wait_until(
                lambda: next(
                    (c for c in (call("/api/coordinator/status")[2].get("pending") or []) if c.get("kind") == "permission"),
                    None,
                ),
                desc="Claude permission card",
            )
            call("/api/coordinator/answer", {"key": perm_card["key"], "decision": "accept"})
            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Permission result: allow" in m.get("text", "")
                    for m in call("/api/messages?limit=30")[2].get("messages", [])
                ),
                desc="Claude permission completion",
            )
            wait_chat_idle("permission turn settled")

            # 7. AskUserQuestion via can_use_tool (/api/pending-input + /api/pending-input/answer)
            call("/api/message", {"id": "cl-ask-" + secrets.token_hex(6), "text": "NEED_QUESTION pick target"})
            q_card = wait_until(
                lambda: next(
                    (c for c in (call("/api/pending-input")[2].get("requests") or [])),
                    None,
                ),
                desc="Claude AskUserQuestion card",
            )
            q_id = q_card["questions"][0]["id"]
            call("/api/pending-input/answer", {
                "key": q_card["key"],
                "schemaHash": q_card["schemaHash"],
                "answers": {q_id: "Beta"},
            })
            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Question answered: Beta" in m.get("text", "")
                    for m in call("/api/messages?limit=40")[2].get("messages", [])
                ),
                desc="Claude AskUserQuestion completion",
            )
            wait_chat_idle("question turn settled")

            # 8. Runtime mode switch to full-access -> bypassPermissions + --allow-dangerously-skip-permissions
            call("/api/chat/selection", {
                "providerId": "claudeAgent",
                "modelId": "claude-opus-4-6",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "full-access",
            })
            call("/api/message", {"id": "cl-full-" + secrets.token_hex(6), "text": "Full access turn"})
            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Full access turn" in m.get("text", "")
                    for m in call("/api/messages?limit=40")[2].get("messages", [])
                ),
                desc="Claude full-access turn",
            )
            wait_chat_idle("full-access turn settled")
            full_prompt = [e for e in read_log(claude_log) if e["kind"] == "user_prompt"][-1]
            assert full_prompt["permission_mode"] == "bypassPermissions"
            assert "--allow-dangerously-skip-permissions" in full_prompt["argv"]
            assert "--permission-prompt-tool=stdio" not in full_prompt["argv"]
            assert full_prompt["is_resume"] is True and full_prompt["session_id"] == claude_session_id

            # Switch back to approval-required for interrupt & worker tests
            call("/api/chat/selection", {
                "providerId": "claudeAgent",
                "modelId": "claude-opus-4-6",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "approval-required",
            })

            # 9. Mid-turn interrupt -> clean EOF without result -> settled as interrupted
            int_msg_id = "cl-int-" + secrets.token_hex(6)
            call("/api/message", {"id": int_msg_id, "text": "WAIT_FOR_INTERRUPT please"})
            wait_until(
                lambda: any(e["kind"] == "user_prompt" and "WAIT_FOR_INTERRUPT" in e["prompt"] for e in read_log(claude_log)),
                desc="Claude interruptable turn start",
            )
            status, _, _ = call("/api/chat/interrupt", {"messageId": int_msg_id})
            assert status == 200
            wait_until(
                lambda: any(e["kind"] == "interrupt_ack_and_eof" for e in read_log(claude_log)),
                desc="Claude interrupt ack",
            )
            wait_until(
                lambda: exec_db.execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-chat:%' ORDER BY ordinal DESC LIMIT 1"
                ).fetchone()[0] == "interrupted",
                desc="Claude run settled as interrupted",
            )

            # 10. Register disposable Git repo, configure preferences, delegate Claude worker via SDK MCP!
            # Switch to auto-accept-edits so editable worktree delegation is authorized while worker can_use_tool gates still fire.
            call("/api/chat/selection", {
                "providerId": "claudeAgent",
                "modelId": "claude-opus-4-6",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "auto-accept-edits",
            })
            _, _, proj_add = call("/api/projects/add", {"workspaceRoot": str(repo_dir), "title": "ClaudeRepo"})
            project_id = proj_add["id"]
            call("/api/preferences", {
                "workerModel": {"providerId": "claudeAgent", "modelId": "claude-sonnet-4-6", "options": {"effort": "high"}},
                "projectBotModel": {"providerId": "claudeAgent", "modelId": "claude-sonnet-4-6", "options": {"effort": "high"}},
            })
            call("/api/message", {"id": "cl-del-" + secrets.token_hex(6), "text": "DELEGATE_CLAUDE_WORKER now"})

            # Wait for Claude worker permission gate and approve via /api/worker-permission/answer!
            w_perm = wait_until(
                lambda: next(
                    (p for p in (call("/api/coordinator/status")[2].get("workerPermissions") or []) if p.get("status") == "pending"),
                    None,
                ),
                timeout=20.0,
                desc="Claude worker permission card",
            )
            call("/api/worker-permission/answer", {
                "key": w_perm["key"],
                "decision": "accept",
                "environmentId": w_perm["environmentId"],
                "projectId": w_perm["projectId"],
                "threadId": w_perm["threadId"],
                "runId": w_perm["runId"],
            })

            worker_thread_id = w_perm["threadId"]
            # Wait for worker completion & checkpoint & background report
            try:
                wait_until(
                    lambda: exec_db.execute(
                        "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                        (worker_thread_id,),
                    ).fetchone()[0] == "completed",
                    timeout=10.0,
                    desc="Claude worker run completion",
                )
            except AssertionError:
                run_row = exec_db.execute(
                    "SELECT run_id, status, payload_json FROM orchestration_v2_projection_runs WHERE thread_id=?",
                    (worker_thread_id,),
                ).fetchall()
                pending_rows = exec_db.execute(
                    "SELECT key, kind, status, response FROM tot_pending_inputs WHERE thread_id=?",
                    (worker_thread_id,),
                ).fetchall()
                outbox_rows = exec_db.execute(
                    "SELECT effect_id, effect_type, status, last_error FROM orchestration_v2_effect_outbox WHERE thread_id=?",
                    (worker_thread_id,),
                ).fetchall()
                raise AssertionError(
                    f"worker did not complete: runs={run_row!r} pending={pending_rows!r} outbox={outbox_rows!r} log_tail={read_log(claude_log)[-5:]!r}"
                )
            # Inspect worker via /api/agent views
            _, _, w_msgs = call("/api/agent?" + urlencode({"environmentId": env_id, "threadId": worker_thread_id, "view": "messages"}))
            assert any("Worker finished editing claude_worker.txt (allow)." in (m.get("text") or "") for m in w_msgs.get("items", [])), f"unexpected worker messages: {w_msgs}"
            _, _, w_ctx = call("/api/agent?" + urlencode({"environmentId": env_id, "threadId": worker_thread_id, "view": "context", "meter": "1"}))
            assert w_ctx.get("used") == 2180, f"unexpected worker context meter: {w_ctx}"

            # Verify worker wrote the file inside its isolated worktree (and NOT in the main checkout!)
            assert not (repo_dir / "claude_worker.txt").exists()
            w_perm_log = next(e for e in read_log(claude_log) if e["kind"] == "worker_perm_decision")
            assert Path(w_perm_log["cwd"], "claude_worker.txt").read_text(encoding="utf-8") == "edited by claude worker\n"

            # 11. Claude project chat + switching project chat to Codex to verify concurrent Codex compatibility!
            _, _, act_as = call("/api/act-as")
            bot1 = next(c["id"] for c in act_as["projectBots"] if c.get("projectId") == project_id)
            status, _, pc_claude = call("/api/project-chat/message", {
                "id": bot1,
                "messageId": "pc-cl-msg-" + secrets.token_hex(6),
                "text": "Hello Claude project chat",
            })
            assert status in (200, 202), f"unexpected project-chat response: {status} {pc_claude}"
            wait_until(
                lambda: any(e["kind"] == "user_prompt" and "Hello Claude project chat" in e["prompt"] for e in read_log(claude_log)),
                desc="Claude project chat execution",
            )
            # Wait for Claude project chat run to settle
            wait_until(
                lambda: exec_db.execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-project-bot:%' ORDER BY ordinal DESC LIMIT 1"
                ).fetchone()[0] == "completed",
                desc="Claude project chat completion",
            )

            # Verify cross-provider handoff on idle Claude main chat to Codex succeeds (200) and switches back cleanly
            _, _, xsw_codex = call("/api/chat/selection", {"providerId": "codex", "modelId": "gpt-5.4"})
            assert xsw_codex["providerId"] == "codex"
            _, _, xsw_back = call("/api/chat/selection", {
                "providerId": "claudeAgent",
                "modelId": "claude-opus-4-6",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "auto-accept-edits",
            })
            assert xsw_back["providerId"] == "claudeAgent"

            # Verify /api/usage/limits stays Codex-only
            _, _, limits = call("/api/usage/limits")
            assert all(a.get("provider") == "codex" for a in limits.get("accounts", []))

            # Verify Codex remains fully operational alongside Claude (delegate/run a Codex project chat turn on a fresh project)
            repo2_dir = root / "codex-repo"
            repo2_dir.mkdir()
            subprocess.run(["git", "init", "-b", "main"], cwd=repo2_dir, check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["git", "config", "user.email", "fixture@example.invalid"], cwd=repo2_dir, check=True)
            subprocess.run(["git", "config", "user.name", "Fixture"], cwd=repo2_dir, check=True)
            (repo2_dir / "README.md").write_text("# CodexRepo\n", encoding="utf-8")
            subprocess.run(["git", "add", "README.md"], cwd=repo2_dir, check=True)
            subprocess.run(["git", "commit", "-m", "initial"], cwd=repo2_dir, check=True, stdout=subprocess.DEVNULL)
            _, _, proj2_add = call("/api/projects/add", {"workspaceRoot": str(repo2_dir), "title": "CodexRepo"})
            project2_id = proj2_add["id"]
            _, _, act_as2 = call("/api/act-as")
            bot2 = next(c["id"] for c in act_as2["projectBots"] if c.get("projectId") == project2_id)
            call("/api/preferences", {
                "projectBotModel": {"providerId": "codex", "modelId": "gpt-5.4", "options": {"reasoningEffort": "medium"}},
            })
            call("/api/project-chat/message", {
                "id": bot2,
                "messageId": "pc-cx-msg-" + secrets.token_hex(6),
                "text": "Hello Codex alongside Claude",
            })
            wait_until(
                lambda: any(e["kind"] == "turn/start" for e in read_log(codex_log)),
                desc="Codex concurrent turn/start",
            )

            # Wait for all Claude turns to finish before restart test
            wait_until(
                lambda: exec_db.execute(
                    "SELECT count(*) FROM orchestration_v2_projection_runs WHERE status NOT IN ('completed','failed','cancelled','interrupted','rolled_back')"
                ).fetchone()[0] == 0,
                timeout=15.0,
                desc="all runs settled before restart",
            )
            prompt_count_before_restart = len([e for e in read_log(claude_log) if e["kind"] == "user_prompt"])
            host_db.close()
            exec_db.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

        # 12. Restart durability check: zero duplicate sends + preserved Claude session continuity!
        proc2, origin2 = start_host(binary, data_dir, home_dir, codex_bin, claude_bin)
        try:
            time.sleep(0.5)
            assert len([e for e in read_log(claude_log) if e["kind"] == "user_prompt"]) == prompt_count_before_restart, \
                "restart must not duplicate previous Claude turns"
            call("/api/message", {"id": "cl-post-restart-" + secrets.token_hex(4), "text": "Post restart Claude turn"}, cur_origin=origin2)
            wait_until(
                lambda: any(
                    m.get("role") == "assistant" and "Post restart Claude turn" in m.get("text", "")
                    for m in call("/api/messages?limit=50", cur_origin=origin2)[2].get("messages", [])
                ),
                desc="post-restart Claude turn",
            )
            last_prompt = [e for e in read_log(claude_log) if e["kind"] == "user_prompt"][-1]
            assert last_prompt["is_resume"] is True and last_prompt["session_id"] == claude_session_id
        finally:
            proc2.terminate()
            try:
                proc2.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc2.kill()
                proc2.wait()

    print("ok: claude_fixture passed all checks")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: claude_fixture.py /absolute/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    run_checks(Path(sys.argv[1]).resolve())
