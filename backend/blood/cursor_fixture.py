#!/usr/bin/env python3
"""
Disposable compiled-host end-to-end fixture for Blood's native Cursor provider.

Exercises offline fake `cursor-agent` ACP peers (zero real providers, zero network):
- Built-in `cursor` (`TOT_BLOOD_CURSOR`) and custom `cursor-work` probing via `--version` + ACP
- Outdated CLI refusal (< 2026.05.09) and unauthenticated `-32000` handling (zero browser login)
- Isolated `CURSOR_CONFIG_DIR`/`CURSOR_DATA_DIR`, launch-flag sanitization, `CURSOR_API_KEY` redaction
- Scope/auth matrix (`read`, partial `settings:write`, wrong instance `401`, revoked `401`, built-in `409`, update `409`)
- Model catalog & multi-option selection (`effort`, `contextWindow` -> `context`, `fastMode` -> `fast`)
- PNG image block delivery and WAV audio `409` refusal (`supportsAudioInput: false`)
- Main chat streaming, live `session/request_permission` approval, `cursor/ask_question`, context meter & `run-usage:*`
- Session continuity (`session/load` ignoring historical replay) and queued follow-ups (`supportsActiveSteering: false`)
- Mid-turn `/api/chat/interrupt` -> ACP `session/cancel` clean interruption
- Pure transport error dump (`ConnectError: [unavailable]`) detected as failed turn
- Loopback HTTP MCP `tot_projects` + `worker_t3_thread_launch` -> isolated Git worktree Cursor worker
  with automatic rejection of `../escape.txt` and live `/api/worker-permission/answer` approval of `created.txt`
- Project chat (`tot-project-bot:*`) on `cursor-work` (`ask` mode, auto-rejection of non-MCP shell)
- Concurrent Codex coexistence, Codex-only `/api/usage/limits`, `409` cross-provider switch, external identity preservation
- Host restart durability with preserved `session/load` continuity and zero duplicate turns
"""
import base64
import hashlib
import json
import os
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
)
WAV_TINY = (
    b"RIFF\x26\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00"
    b"\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x02\x00\x00\x00\x00\x00"
)


def make_fake_cursor(path: str, log_path: str, state_path: str, version: str = "2026.10.14-0f9edde", unauth: bool = False) -> None:
    script = f'''#!/usr/bin/env python3
import json, os, sys, time, urllib.request

VERSION = {version!r}
UNAUTH = {unauth!r}
LOG_PATH = {log_path!r}
STATE_PATH = {state_path!r}

if "--version" in sys.argv:
    print(f"cursor-agent {{VERSION}}", flush=True)
    sys.exit(0)

assert len(sys.argv) >= 2 and sys.argv[1] == "acp", f"unexpected argv: {{sys.argv}}"

def log_event(ev):
    with open(LOG_PATH, "a") as lf:
        lf.write(json.dumps(ev) + "\\n")

def load_state():
    if os.path.exists(STATE_PATH):
        with open(STATE_PATH, "r") as sf:
            return json.load(sf)
    return {{"sessions": {{}}, "seq": 0}}

def save_state(st):
    with open(STATE_PATH, "w") as sf:
        json.dump(st, sf)

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

def mcp_call(mcp_cfg, method, params=None, rpc_id=1):
    url = mcp_cfg["url"]
    headers = {{"Content-Type": "application/json"}}
    for h in mcp_cfg.get("headers", []):
        headers[h["name"]] = h["value"]
    body = json.dumps({{"jsonrpc": "2.0", "id": rpc_id, "method": method, "params": params or {{}}}}).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {{}}

log_event({{
    "event": "spawn",
    "argv": sys.argv[1:],
    "cwd": os.getcwd(),
    "cfg_dir": os.environ.get("CURSOR_CONFIG_DIR", ""),
    "data_dir": os.environ.get("CURSOR_DATA_DIR", ""),
    "has_api_key": bool(os.environ.get("CURSOR_API_KEY", "")),
}})

session_mcp = {{}}
session_modes = {{}}
session_configs = {{}}
srv_req_seq = 1000

def read_until_response(expect_id):
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        msg = json.loads(line)
        if msg.get("method") == "session/cancel":
            log_event({{"event": "cancel_while_waiting", "params": msg.get("params")}})
            return {{"cancelled": True}}
        if msg.get("id") == expect_id and "method" not in msg:
            return msg
    return {{"eof": True}}

for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method", "")
    rid = msg.get("id")
    params = msg.get("params") or {{}}

    if method == "initialize":
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "protocolVersion": 1,
                "agentCapabilities": {{
                    "loadSession": True,
                    "mcpCapabilities": {{"http": True, "sse": True}},
                    "promptCapabilities": {{"audio": False, "embeddedContext": False, "image": True}},
                }},
                "authMethods": [{{"id": "cursor_login", "name": "Cursor Login"}}],
            }},
        }})
        continue

    if method == "cursor/list_available_models":
        log_event({{"event": "list_models"}})
        if UNAUTH:
            send({{
                "jsonrpc": "2.0",
                "id": rid,
                "error": {{"code": -32000, "message": "Authentication required. Run cursor-agent login."}},
            }})
        else:
            send({{
                "jsonrpc": "2.0",
                "id": rid,
                "result": {{
                    "models": [
                        {{
                            "value": "composer-2",
                            "name": "Composer 2",
                            "contextWindowTokens": 200000,
                            "configOptions": [
                                {{
                                    "id": "effort",
                                    "name": "Effort",
                                    "category": "thought_level",
                                    "type": "select",
                                    "currentValue": "medium",
                                    "options": [
                                        {{"value": "low", "name": "Low"}},
                                        {{"value": "medium", "name": "Medium"}},
                                        {{"value": "high", "name": "High"}},
                                    ],
                                }},
                                {{
                                    "id": "context",
                                    "name": "Context Window",
                                    "category": "model_config",
                                    "type": "select",
                                    "currentValue": "200k",
                                    "options": [
                                        {{"value": "200k", "name": "200k"}},
                                        {{"value": "1m", "name": "1M"}},
                                    ],
                                }},
                                {{
                                    "id": "fast",
                                    "name": "Fast Mode",
                                    "category": "model_config",
                                    "type": "select",
                                    "currentValue": "false",
                                    "options": [
                                        {{"value": "true", "name": "On"}},
                                        {{"value": "false", "name": "Off"}},
                                    ],
                                }},
                            ],
                        }},
                        {{
                            "value": "default",
                            "name": "Auto",
                            "contextWindowTokens": 128000,
                            "configOptions": [],
                        }},
                    ]
                }},
            }})
        continue

    if method == "session/new":
        st = load_state()
        st["seq"] += 1
        sid = f"cur-sess-{{st['seq']}}"
        st["sessions"][sid] = {{"cwd": params.get("cwd", ""), "turns": []}}
        save_state(st)
        mcps = params.get("mcpServers") or []
        if mcps:
            session_mcp[sid] = mcps[0]
            init_r = mcp_call(mcps[0], "initialize", {{}}, 1)
            tools_r = mcp_call(mcps[0], "tools/list", {{}}, 2)
            log_event({{"event": "mcp_setup", "sid": sid, "tools": [t["name"] for t in tools_r.get("result", {{}}).get("tools", [])]}})
        log_event({{"event": "session_new", "sid": sid, "cwd": params.get("cwd", ""), "mcp_count": len(mcps)}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"sessionId": sid}}}})
        continue

    if method == "session/load":
        sid = params.get("sessionId", "")
        st = load_state()
        if sid not in st["sessions"]:
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32602, "message": f"Unknown session {{sid}}"}}}})
            continue
        mcps = params.get("mcpServers") or []
        if mcps:
            session_mcp[sid] = mcps[0]
        # Replay a historical update BEFORE responding to session/load — Blood MUST ignore this replay!
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "HISTORICAL-REPLAY-MUST-NOT-APPEAR"}},
                }},
            }},
        }})
        log_event({{"event": "session_load", "sid": sid, "cwd": params.get("cwd", "")}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"sessionId": sid}}}})
        continue

    if method == "session/set_mode":
        sid = params.get("sessionId", "")
        session_modes[sid] = params.get("modeId", "")
        log_event({{"event": "set_mode", "sid": sid, "modeId": params.get("modeId", "")}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{}}}})
        continue

    if method == "session/set_config_option":
        sid = params.get("sessionId", "")
        cid = params.get("configId", "")
        val = params.get("value", "")
        session_configs.setdefault(sid, {{}})[cid] = val
        log_event({{"event": "set_config", "sid": sid, "configId": cid, "value": val}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"configOptions": []}}}})
        continue

    if method == "session/prompt":
        sid = params.get("sessionId", "")
        blocks = params.get("prompt") or []
        texts = [b.get("text", "") for b in blocks if b.get("type") == "text"]
        images = [b for b in blocks if b.get("type") == "image"]
        prompt_text = "\\n".join(texts)
        st = load_state()
        st["sessions"].setdefault(sid, {{"cwd": os.getcwd(), "turns": []}})["turns"].append(prompt_text)
        save_state(st)
        log_event({{
            "event": "prompt",
            "sid": sid,
            "mode": session_modes.get(sid, ""),
            "configs": session_configs.get(sid, {{}}),
            "text": prompt_text,
            "image_count": len(images),
            "image_mimes": [i.get("mimeType") for i in images],
        }})

        # Scenario A: interrupt hold
        if "HOLD_INTERRUPT" in prompt_text:
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": "Working before interrupt..."}}}}}},
            }})
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "usage_update", "usage": {{"inputTokens": 400, "outputTokens": 50}}}}}},
            }})
            for wait_raw in sys.stdin:
                wline = wait_raw.strip()
                if not wline: continue
                wmsg = json.loads(wline)
                if wmsg.get("method") == "session/cancel":
                    log_event({{"event": "session_cancel_received", "sid": sid}})
                    send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "cancelled"}}}})
                    break
            continue

        # Scenario B: pure transport error dump -> Blood must fail turn!
        if "TRANSPORT_DUMP" in prompt_text:
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": "Error: ConnectError: [unavailable] upstream reset\\n    at call (sdk.js:1:1)"}}}}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            continue

        # Scenario C: live permission + ask_question + queued follow-up test
        if "NEED_APPROVAL_AND_QUESTION" in prompt_text:
            srv_req_seq += 1
            perm_id = srv_req_seq
            send({{
                "jsonrpc": "2.0",
                "id": perm_id,
                "method": "session/request_permission",
                "params": {{
                    "sessionId": sid,
                    "toolCall": {{
                        "toolCallId": "tc-shell-1",
                        "title": "Run shell command",
                        "kind": "execute",
                        "status": "pending",
                        "rawInput": {{"command": "echo cursor-approved"}},
                    }},
                    "options": [
                        {{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"}},
                        {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
                    ],
                }},
            }})
            perm_resp = read_until_response(perm_id)
            log_event({{"event": "perm_resp", "resp": perm_resp}})
            outcome = perm_resp.get("result", {{}}).get("outcome", {{}})
            assert outcome.get("outcome") == "selected" and outcome.get("optionId") == "allow-once", perm_resp
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "tool_call_update", "toolCallId": "tc-shell-1", "status": "completed", "rawOutput": {{"stdout": "cursor-approved\\n"}}}}}},
            }})

            srv_req_seq += 1
            ask_id = srv_req_seq
            send({{
                "jsonrpc": "2.0",
                "id": ask_id,
                "method": "cursor/ask_question",
                "params": {{
                    "toolCallId": "tc-ask-1",
                    "title": "Deploy Target",
                    "questions": [{{
                        "id": "q_env",
                        "prompt": "Which environment?",
                        "allowMultiple": False,
                        "options": [
                            {{"id": "opt_stage", "label": "Staging"}},
                            {{"id": "opt_prod", "label": "Production"}},
                        ],
                    }}],
                }},
            }})
            ask_resp = read_until_response(ask_id)
            log_event({{"event": "ask_resp", "resp": ask_resp}})
            ans_out = ask_resp.get("result", {{}}).get("outcome", {{}})
            assert ans_out.get("outcome") == "answered", ask_resp
            chosen = ans_out["answers"][0]["selectedOptionIds"]
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": f"Approved and chose {{chosen}}"}}}}}},
            }})
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "usage_update", "usage": {{"inputTokens": 900, "cachedReadTokens": 100, "outputTokens": 120}}}}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            continue

        # Scenario D: Main chat delegates an isolated editable Cursor worker via loopback HTTP MCP
        if "DELEGATE_CURSOR_WORKER" in prompt_text:
            mcp_cfg = session_mcp.get(sid)
            assert mcp_cfg is not None, "missing loopback HTTP MCP config"
            proj_res = mcp_call(mcp_cfg, "tools/call", {{"name": "tot_projects", "arguments": {{}}}}, 10)
            proj_text = proj_res["result"]["content"][0]["text"]
            proj_data = json.loads(proj_text)
            proj_id = proj_data["projects"][0]["projectId"]
            launch_res = mcp_call(mcp_cfg, "tools/call", {{
                "name": "worker_t3_thread_launch",
                "arguments": {{
                    "projectId": proj_id,
                    "title": "Cursor Worktree Edit",
                    "task": "WORKER_EDIT_TEST",
                    "clientRequestId": "cur-delegate-1",
                    "isolation": "worktree",
                    "readOnly": False,
                    "target": {{"providerInstanceId": "cursor", "model": "composer-2"}},
                }},
            }}, 11)
            log_event({{"event": "mcp_launch", "res": launch_res}})
            assert not launch_res["result"].get("isError"), launch_res
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": "Delegated Cursor worktree worker."}}}}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            continue

        # Scenario E: Editable Cursor worker tries ../escape.txt (auto-rejected!) then created.txt (approved!)
        if "WORKER_EDIT_TEST" in prompt_text:
            srv_req_seq += 1
            bad_id = srv_req_seq
            send({{
                "jsonrpc": "2.0",
                "id": bad_id,
                "method": "session/request_permission",
                "params": {{
                    "sessionId": sid,
                    "toolCall": {{
                        "toolCallId": "tc-escape",
                        "title": "Edit outside worktree",
                        "kind": "edit",
                        "status": "pending",
                        "locations": [{{"path": "../escape.txt"}}],
                        "rawInput": {{"path": "../escape.txt"}},
                    }},
                    "options": [
                        {{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"}},
                        {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
                    ],
                }},
            }})
            bad_resp = read_until_response(bad_id)
            log_event({{"event": "worker_escape_resp", "resp": bad_resp}})
            assert bad_resp.get("result", {{}}).get("outcome", {{}}).get("optionId") == "reject-once", bad_resp

            srv_req_seq += 1
            good_id = srv_req_seq
            send({{
                "jsonrpc": "2.0",
                "id": good_id,
                "method": "session/request_permission",
                "params": {{
                    "sessionId": sid,
                    "toolCall": {{
                        "toolCallId": "tc-create",
                        "title": "Write created.txt",
                        "kind": "edit",
                        "status": "pending",
                        "locations": [{{"path": "created.txt"}}],
                        "rawInput": {{"path": "created.txt"}},
                    }},
                    "options": [
                        {{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"}},
                        {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
                    ],
                }},
            }})
            good_resp = read_until_response(good_id)
            log_event({{"event": "worker_good_resp", "resp": good_resp}})
            assert good_resp.get("result", {{}}).get("outcome", {{}}).get("optionId") == "allow-once", good_resp
            with open(os.path.join(os.getcwd(), "created.txt"), "w") as wf:
                wf.write("cursor-worktree-content\\n")
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "tool_call_update", "toolCallId": "tc-create", "status": "completed"}}}},
            }})
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": "Worker created created.txt in worktree."}}}}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            continue

        # Scenario F: Project chat (tot-project-bot:*) in ask mode -> shell permission auto-rejected!
        if "PROJECT_LEAD_CHECK" in prompt_text:
            assert session_modes.get(sid) == "ask", f"expected ask mode for project lead, got {{session_modes.get(sid)}}"
            srv_req_seq += 1
            sh_id = srv_req_seq
            send({{
                "jsonrpc": "2.0",
                "id": sh_id,
                "method": "session/request_permission",
                "params": {{
                    "sessionId": sid,
                    "toolCall": {{
                        "toolCallId": "tc-lead-sh",
                        "title": "Run shell",
                        "kind": "execute",
                        "status": "pending",
                        "rawInput": {{"command": "rm -rf /"}},
                    }},
                    "options": [
                        {{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"}},
                        {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
                    ],
                }},
            }})
            sh_resp = read_until_response(sh_id)
            log_event({{"event": "lead_shell_resp", "resp": sh_resp}})
            assert sh_resp.get("result", {{}}).get("outcome", {{}}).get("optionId") == "reject-once", sh_resp
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": f"Project lead reply on {{sid}}"}}}}}},
            }})
            send({{
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {{"sessionId": sid, "update": {{"sessionUpdate": "usage_update", "usage": {{"inputTokens": 500, "outputTokens": 80}}}}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            continue

        # Default normal turn (with image check, usage, and session ID echo)
        img_note = f" [images={{len(images)}}]" if images else ""
        reply = f"Cursor reply on {{sid}}{{img_note}}: {{prompt_text.splitlines()[-1]}}"
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_thought_chunk", "content": {{"type": "text", "text": "thinking privately"}}}}}},
        }})
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{"sessionId": sid, "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": reply}}}}}},
        }})
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{"sessionId": sid, "update": {{"sessionUpdate": "usage_update", "usage": {{"inputTokens": 1100, "cachedReadTokens": 200, "outputTokens": 150, "thoughtTokens": 30}}}}}},
        }})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
'''
    Path(path).write_text(script)
    os.chmod(path, 0o755)


def make_fake_codex(path: str) -> None:
    script = '''#!/usr/bin/env python3
import json, sys

for raw in sys.stdin:
    line = raw.strip()
    if not line: continue
    msg = json.loads(line)
    m = msg.get("method", "")
    rid = msg.get("id")
    if m == "initialize":
        sys.stdout.write(json.dumps({"id": rid, "result": {"userAgent": "codex-cli/0.114.0"}}) + "\\n")
        sys.stdout.flush()
    elif m == "account/read":
        sys.stdout.write(json.dumps({"id": rid, "result": {"account": {"type": "chatgpt", "planType": "plus"}}}) + "\\n")
        sys.stdout.flush()
    elif m == "account/rateLimits/read":
        sys.stdout.write(json.dumps({"id": rid, "result": {"rateLimits": {"limitId": "codex", "primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1999999999}}}}) + "\\n")
        sys.stdout.flush()
    elif m == "model/list":
        sys.stdout.write(json.dumps({"id": rid, "result": {"data": [{"model": "gpt-5.4", "displayName": "GPT-5.4", "isDefault": True, "inputModalities": ["text"], "supportedReasoningEfforts": [{"reasoningEffort": "medium"}, {"reasoningEffort": "high"}], "defaultReasoningEffort": "medium"}], "nextCursor": None}}) + "\\n")
        sys.stdout.flush()
    elif m == "thread/start":
        sys.stdout.write(json.dumps({"id": rid, "result": {"thread": {"id": "codex-th-1"}}}) + "\\n")
        sys.stdout.flush()
    elif m == "turn/start":
        th = msg["params"]["threadId"]
        tid = "codex-turn-1"
        sys.stdout.write(json.dumps({"id": rid, "result": {"turn": {"id": tid}}}) + "\\n")
        sys.stdout.write(json.dumps({"method": "item/completed", "params": {"threadId": th, "turnId": tid, "item": {"id": "cm-1", "type": "agentMessage", "phase": "final_answer", "text": "Codex concurrent reply"}}}) + "\\n")
        sys.stdout.write(json.dumps({"method": "turn/completed", "params": {"threadId": th, "turn": {"id": tid, "status": "completed"}}}) + "\\n")
        sys.stdout.flush()
'''
    Path(path).write_text(script)
    os.chmod(path, 0o755)


def start_host(binary: str, cwd: str, home_dir: str, cursor_bin: str, codex_bin: str) -> tuple[subprocess.Popen, str]:
    env = os.environ.copy()
    env["HOME"] = home_dir
    env["TOT_BLOOD_CURSOR"] = cursor_bin
    env["TOT_BLOOD_CODEX"] = codex_bin
    env.pop("TOT_BLOOD_CLAUDE", None)
    env.pop("TOT_BLOOD_OPENCODE", None)
    env.pop("TOT_BLOOD_PORT", None)
    env.pop("TOT_HOST_RELEASE", None)
    proc = subprocess.Popen(
        [binary],
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = proc.stdout.readline().strip()
    assert origin.startswith("http://127.0.0.1:"), f"bad origin: {origin!r} stderr={proc.stderr.read()}"
    return proc, origin


def http_req(origin: str, path: str, method: str = "GET", body=None, headers=None, raw_bytes=None, content_type=None):
    hdrs = {"Origin": origin, "X-Tot-Request": "1"}
    if headers:
        hdrs.update(headers)
    data = None
    if raw_bytes is not None:
        data = raw_bytes
        if content_type:
            hdrs["Content-Type"] = content_type
    elif body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{origin}{path}", data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else None), dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else None
        except Exception:
            parsed = raw
        return e.code, parsed, dict(e.headers)


def wait_for(predicate, timeout=15.0, interval=0.1, desc="condition"):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = predicate()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"Timed out waiting for {desc}; last={last!r}")


def read_log(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    out = []
    for line in Path(path).read_text().splitlines():
        if line.strip():
            out.append(json.loads(line))
    return out


def init_git_repo(repo_dir: str) -> None:
    os.makedirs(repo_dir, exist_ok=True)
    Path(repo_dir, "README.md").write_text("# Cursor Fixture Repo\n")
    for args in [
        ["git", "init", "-b", "main"],
        ["git", "config", "user.email", "fixture@example.invalid"],
        ["git", "config", "user.name", "Fixture"],
        ["git", "add", "README.md"],
        ["git", "commit", "-m", "init"],
    ]:
        subprocess.run(args, cwd=repo_dir, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def main() -> None:
    if len(sys.argv) != 2:
        print("Usage: cursor_fixture.py /abs/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    binary = os.path.abspath(sys.argv[1])

    with tempfile.TemporaryDirectory(prefix="tot-cursor-e2e-") as td:
        data_dir = os.path.join(td, "data")
        home_dir = os.path.join(td, "home")
        repo_dir = os.path.join(td, "repo")
        work_cfg = os.path.join(td, "cursor-work-home")
        os.makedirs(data_dir)
        os.makedirs(home_dir)
        os.makedirs(work_cfg)
        init_git_repo(repo_dir)

        cur_bin = os.path.join(td, "fake-cursor-agent")
        cur_log = os.path.join(td, "cursor.log")
        cur_state = os.path.join(td, "cursor-state.json")
        make_fake_cursor(cur_bin, cur_log, cur_state, version="2026.10.14-0f9edde", unauth=False)

        cur_work_bin = os.path.join(td, "fake-cursor-work")
        cur_work_log = os.path.join(td, "cursor-work.log")
        cur_work_state = os.path.join(td, "cursor-work-state.json")
        make_fake_cursor(cur_work_bin, cur_work_log, cur_work_state, version="2026.10.14-work", unauth=False)

        cur_old_bin = os.path.join(td, "fake-cursor-old")
        make_fake_cursor(cur_old_bin, os.path.join(td, "old.log"), os.path.join(td, "old.json"), version="2026.04.01-old", unauth=False)

        cur_unauth_bin = os.path.join(td, "fake-cursor-unauth")
        make_fake_cursor(cur_unauth_bin, os.path.join(td, "unauth.log"), os.path.join(td, "unauth.json"), version="2026.10.14-0f9edde", unauth=True)

        codex_bin = os.path.join(td, "fake-codex")
        make_fake_codex(codex_bin)

        proc, origin = start_host(binary, data_dir, home_dir, cur_bin, codex_bin)
        try:
            # 1. Initial GET /api/providers probes built-in cursor & codex with zero user prompts
            st, view, hdrs = http_req(origin, "/api/providers")
            assert st == 200, (st, view)
            instance_id = hdrs.get("X-Tot-Instance") or hdrs.get("x-tot-instance")
            assert instance_id, hdrs
            env_id = view["host"]["environmentId"]
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"], view["drivers"]
            by_id = {p["instanceId"]: p for p in view["providers"]}
            assert by_id["cursor"]["status"] == "ready", by_id["cursor"]
            assert by_id["cursor"]["installed"] is True
            assert by_id["cursor"]["version"] == "2026.10.14-0f9edde"
            assert by_id["cursor"]["auth"] == "authenticated"
            assert by_id["cursor"]["authType"] == "browser"
            assert by_id["cursor"]["authLabel"] == "Cursor account"
            assert by_id["codex"]["status"] == "ready"
            assert not any(e["event"] == "prompt" for e in read_log(cur_log))

            # Seed an external run-usage receipt that MUST stay untouched throughout
            host_db_path = os.path.join(data_dir, "tot-dev.sqlite")
            exec_db_path = os.path.join(data_dir, "tot-dev.execution.sqlite")
            host_db = sqlite3.connect(host_db_path)
            ext_key = "run-usage:external-keep-me"
            ext_val = json.dumps({"environmentId": "ext-env-99", "runId": "ext-run-99", "inputTokens": 42})
            host_db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (ext_key, ext_val))
            host_db.commit()

            # 2. Scope/authorization matrix on /api/providers*
            st_i, inv_read, _ = http_req(origin, "/api/machines/invite", "POST", {"origin": origin, "access": "read"})
            assert st_i in (200, 201), (st_i, inv_read)
            st_e, ex_read, _ = http_req(origin, "/pairing/exchange", "POST", {"code": inv_read["code"], "deviceLabel": "Reader"}, headers={"X-Tot-Instance": instance_id})
            assert st_e in (200, 201), (st_e, ex_read)
            read_hdrs = {"Authorization": f"Bearer {ex_read['accessToken']}", "X-Tot-Instance": instance_id}

            partial_token = secrets.token_urlsafe(32)[:43]
            while len(partial_token) < 43:
                partial_token += "A"
            partial_hash = hashlib.sha256(partial_token.encode()).hexdigest()
            devs_row = host_db.execute("SELECT value FROM settings WHERE key='pairing:devices'").fetchone()
            devices = json.loads(devs_row[0]) if devs_row else []
            devices.append({
                "deviceId": "dev-cur-settings-only",
                "invitationId": None,
                "instanceId": instance_id,
                "endpoint": origin,
                "origin": origin,
                "label": "SettingsOnly",
                "deviceLabel": "SettingsOnly",
                "scopes": ["read", "settings:write"],
                "createdAt": int(time.time() * 1000) - 1000,
                "expiresAt": None,
                "revokedAt": None,
                "tokenHash": partial_hash,
            })
            host_db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('pairing:devices', ?)", (json.dumps(devices),))
            host_db.commit()
            sw_hdrs = {"Authorization": f"Bearer {partial_token}", "X-Tot-Instance": instance_id}

            assert http_req(origin, "/api/providers", "GET", headers=read_hdrs)[0] == 200
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "cur-r", "driver": "cursor"}, headers=read_hdrs)[0] == 403
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "cur-sw", "driver": "cursor"}, headers=sw_hdrs)[0] == 403
            assert http_req(origin, "/api/providers/settings", "POST", {"instanceId": "cursor", "binaryPath": cur_bin}, headers=sw_hdrs)[0] == 403
            wrong_inst = dict(read_hdrs)
            wrong_inst["X-Tot-Instance"] = "wrong-instance"
            assert http_req(origin, "/api/providers", "GET", headers=wrong_inst)[0] == 401
            assert http_req(origin, "/api/machines/revoke", "POST", {"deviceId": ex_read["deviceId"]})[0] == 200
            assert http_req(origin, "/api/providers", "GET", headers=read_hdrs)[0] == 401
            # Built-in removal and automatic update honestly return 409
            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "cursor"})[0] == 409
            assert http_req(origin, "/api/providers/update", "POST", {"instanceId": "cursor", "version": "2026.11.01"})[0] == 409

            # 3. Custom cursor-work instance with homePath, sanitized launchArgs, and secret CURSOR_API_KEY
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "cursor-work", "driver": "cursor", "displayName": "Cursor Work"})[0] == 200
            # Inject sensitive CURSOR_API_KEY into provider-registry to verify env delivery + redaction
            reg = json.loads(host_db.execute("SELECT value FROM settings WHERE key='provider-registry'").fetchone()[0])
            reg["providerInstances"]["cursor-work"]["environment"] = [
                {"name": "CURSOR_API_KEY", "value": "sk-cursor-super-secret", "sensitive": True}
            ]
            host_db.execute("UPDATE settings SET value=? WHERE key='provider-registry'", (json.dumps(reg),))
            host_db.commit()

            st, cw_view, _ = http_req(origin, "/api/providers/settings", "POST", {
                "instanceId": "cursor-work",
                "binaryPath": cur_work_bin,
                "homePath": work_cfg,
                "launchArgs": "--yolo -f --sandbox=off --verbose",
            })
            assert st == 200, (st, cw_view)
            assert "sk-cursor-super-secret" not in json.dumps(cw_view)
            cw_row = next(p for p in cw_view["providers"] if p["instanceId"] == "cursor-work")
            assert cw_row["status"] == "ready"
            assert cw_row["version"] == "2026.10.14-work"
            assert cw_row["auth"] == "authenticated"
            assert cw_row["authType"] == "api-key"
            assert cw_row["authLabel"] == "Cursor API key"
            assert cw_row["config"]["environment"] == ["CURSOR_API_KEY"]
            cw_spawns = [e for e in read_log(cur_work_log) if e["event"] == "spawn"]
            assert cw_spawns and cw_spawns[-1]["cfg_dir"] == work_cfg and cw_spawns[-1]["data_dir"] == work_cfg
            assert cw_spawns[-1]["has_api_key"] is True
            assert "--verbose" in cw_spawns[-1]["argv"]
            assert "--yolo" not in cw_spawns[-1]["argv"] and "-f" not in cw_spawns[-1]["argv"]

            # Outdated & unauthenticated Cursor instances fail cleanly
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "cursor-old", "driver": "cursor"})[0] == 200
            st, old_v, _ = http_req(origin, "/api/providers/settings", "POST", {"instanceId": "cursor-old", "binaryPath": cur_old_bin})
            assert st == 200
            old_row = next(p for p in old_v["providers"] if p["instanceId"] == "cursor-old")
            assert old_row["status"] == "error" and "2026.05.09" in (old_row["message"] or "")

            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "cursor-unauth", "driver": "cursor"})[0] == 200
            st, ua_v, _ = http_req(origin, "/api/providers/settings", "POST", {"instanceId": "cursor-unauth", "binaryPath": cur_unauth_bin})
            assert st == 200
            ua_row = next(p for p in ua_v["providers"] if p["instanceId"] == "cursor-unauth")
            assert ua_row["status"] == "error" and ua_row["auth"] == "unauthenticated" and ua_row["authLabel"] is None
            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "cursor-old"})[0] == 200
            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "cursor-unauth"})[0] == 200

            # 4. State catalog + multi-option Cursor selection + PNG vs WAV attachment handling
            st, cat, _ = http_req(origin, "/api/chat/catalog", "POST", {})
            assert st == 200, (st, cat)
            st, state, _ = http_req(origin, "/api/state?native=1&messages=1")
            assert st == 200
            assert "sk-cursor-super-secret" not in json.dumps(state)
            cur_disc = next(p for p in state["discovery"]["providers"] if p["providerInstanceId"] == "cursor")
            comp2 = next(m for m in cur_disc["models"] if m["id"] == "composer-2")
            assert comp2["supportsAudioInput"] is False
            opt_ids = [d["id"] for d in comp2["options"]]
            assert opt_ids == ["effort", "contextWindow", "fastMode"], opt_ids

            st, sel, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "cursor",
                "modelId": "composer-2",
                "options": {"effort": "high", "contextWindow": "1m", "fastMode": True},
                "runtimeMode": "approval-required",
            })
            assert st == 200, (st, sel)

            def main_idle_with(substr: str, cur_origin: str = origin):
                s, st_now, _ = http_req(cur_origin, "/api/state?native=1&messages=1")
                if s != 200:
                    return False
                if (st_now.get("coordinator") or {}).get("session", {}).get("state") != "idle":
                    return False
                msgs = st_now.get("messages") or []
                return any(substr in (m.get("text") or "") for m in msgs)

            # WAV audio upload refused (409) when submitting to Cursor
            st, wav_up, _ = http_req(origin, "/api/photos", "POST", raw_bytes=WAV_TINY, content_type="audio/wav", headers={"X-Tot-File-Name": "clip.wav"})
            assert st in (200, 201), (st, wav_up)
            wav_id = wav_up.get("id") or (wav_up.get("photo") or {}).get("id")
            st, wav_msg, _ = http_req(origin, "/api/message", "POST", {"id": "cur-wav-" + secrets.token_hex(6), "text": "listen", "photos": [wav_id]})
            assert st == 409, (st, wav_msg)

            # PNG upload succeeds and reaches Cursor ACP prompt as image block
            st, png_up, _ = http_req(origin, "/api/photos", "POST", raw_bytes=PNG_1X1, content_type="image/png", headers={"X-Tot-File-Name": "dot.png"})
            assert st in (200, 201), (st, png_up)
            png_id = png_up.get("id") or (png_up.get("photo") or {}).get("id")
            st, m1, _ = http_req(origin, "/api/message", "POST", {"id": "cur-m1-" + secrets.token_hex(6), "text": "Hello Cursor", "photos": [png_id]})
            assert st == 202, (st, m1)
            wait_for(lambda: main_idle_with("Cursor reply on cur-sess-1 [images=1]: Hello Cursor"), desc="first cursor reply")

            # Verify options were translated to native ACP configIds (effort, context, fast)
            prompts1 = [e for e in read_log(cur_log) if e["event"] == "prompt"]
            assert prompts1[-1]["configs"] == {"model": "composer-2", "effort": "high", "context": "1m", "fast": "true"}, prompts1[-1]
            assert prompts1[-1]["image_count"] == 1 and prompts1[-1]["image_mimes"] == ["image/png"]

            # Verify context meter and run-usage receipt
            st, meter, _ = http_req(origin, "/api/messages?view=context&meter=1")
            assert st == 200 and meter["used"] == 1450 and meter["limit"] == 200000, (st, meter)
            usage_rows = host_db.execute("SELECT key, value FROM settings WHERE key LIKE 'run-usage:%'").fetchall()
            cur_usages = [json.loads(v) for k, v in usage_rows if k != ext_key]
            assert any(u.get("inputTokens") == 1300 and u.get("outputTokens") == 150 for u in cur_usages), cur_usages

            # 5. Live permission + cursor/ask_question + queued follow-up + session/load continuity
            st, m2, _ = http_req(origin, "/api/message", "POST", {"id": "cur-m2-" + secrets.token_hex(6), "text": "NEED_APPROVAL_AND_QUESTION"})
            assert st == 202, (st, m2)

            # Wait for permission in coordinator status
            def find_perm():
                s, cs, _ = http_req(origin, "/api/coordinator/status")
                if s != 200:
                    return None
                perms = [c for c in (cs.get("pending") or []) if c.get("kind") == "permission"]
                return perms[0] if perms else None

            perm_card = wait_for(find_perm, desc="cursor pending permission")

            # Queue a follow-up while active (Cursor does NOT active-steer, so it queues cleanly!)
            queued_id = "cur-m3-" + secrets.token_hex(6)
            st, m3, _ = http_req(origin, "/api/message", "POST", {"id": queued_id, "text": "Queued follow-up"})
            assert st == 202, (st, m3)
            exec_db = sqlite3.connect(exec_db_path)
            assert exec_db.execute("SELECT count(*) FROM tot_chat_steers WHERE message_id=?", (queued_id,)).fetchone()[0] == 0

            st, ans_p, _ = http_req(origin, "/api/coordinator/answer", "POST", {"key": perm_card["key"], "decision": "accept"})
            assert st == 200, (st, ans_p)

            # Wait for cursor/ask_question in /api/pending-input and answer it
            def find_q():
                s, pi, _ = http_req(origin, "/api/pending-input")
                if s != 200:
                    return None
                qs = pi.get("requests") or []
                return qs[0] if qs else None

            q_card = wait_for(find_q, desc="cursor ask_question")
            st, ans_q, _ = http_req(origin, "/api/pending-input/answer", "POST", {
                "key": q_card["key"],
                "schemaHash": q_card["schemaHash"],
                "answers": {"q_env": "Staging"},
            })
            assert st == 200, (st, ans_q)

            # Wait for both the approved turn AND the queued follow-up to complete on cur-sess-1
            def both_done():
                s, st_now, _ = http_req(origin, "/api/state?native=1&messages=1")
                if s != 200 or (st_now.get("coordinator") or {}).get("session", {}).get("state") != "idle":
                    return False
                sm, msg_page, _ = http_req(origin, "/api/messages?limit=20")
                if sm != 200:
                    return False
                msgs = (msg_page or {}).get("messages") or []
                joined = "\n".join(m.get("text", "") for m in msgs)
                assert "HISTORICAL-REPLAY-MUST-NOT-APPEAR" not in joined
                return "Approved and chose ['opt_stage']" in joined and "Cursor reply on cur-sess-1: Queued follow-up" in joined
            wait_for(both_done, desc="approved turn and queued follow-up")
            loads = [e for e in read_log(cur_log) if e["event"] == "session_load"]
            assert len(loads) >= 2 and all(e["sid"] == "cur-sess-1" for e in loads), loads

            # 6. Mid-turn /api/chat/interrupt -> ACP session/cancel
            int_msg_id = "cur-int-" + secrets.token_hex(6)
            st, mi, _ = http_req(origin, "/api/message", "POST", {"id": int_msg_id, "text": "HOLD_INTERRUPT"})
            assert st == 202, (st, mi)
            wait_for(lambda: any("Working before interrupt" in (m.get("text") or "") for m in ((http_req(origin, "/api/state?native=1&messages=1")[1] or {}).get("messages") or [])), desc="held interrupt stream")
            st, intr, _ = http_req(origin, "/api/chat/interrupt", "POST", {"messageId": int_msg_id})
            assert st == 200, (st, intr)
            wait_for(lambda: any(e["event"] == "session_cancel_received" for e in read_log(cur_log)), desc="ACP session/cancel")
            wait_for(lambda: ((http_req(origin, "/api/state?native=1&messages=1")[1] or {}).get("coordinator") or {}).get("session", {}).get("state") == "idle", desc="idle after interrupt")

            # 7. Cross-provider handoff on idle Cursor conversation succeeds (200)
            st, xsw, _ = http_req(origin, "/api/chat/selection", "POST", {"providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required"})
            assert st == 200 and xsw["providerId"] == "codex", (st, xsw)

            # 9. Register Git project, delegate isolated editable Cursor worker via loopback HTTP MCP,
            #    verify ../escape.txt auto-rejected & created.txt approved via /api/worker-permission/answer
            st, add_p, _ = http_req(origin, "/api/projects/add", "POST", {"workspaceRoot": repo_dir, "title": "CursorRepo"})
            assert st == 200, (st, add_p)
            project_id = add_p["id"]
            st, act_as, _ = http_req(origin, "/api/act-as")
            assert st == 200, (st, act_as)
            bot_id = next(c["id"] for c in act_as["projectBots"] if c.get("projectId") == project_id)

            st, mode_up, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "cursor", "modelId": "composer-2", "runtimeMode": "auto-accept-edits"
            })
            assert st == 200, (st, mode_up)
            st, md, _ = http_req(origin, "/api/message", "POST", {"id": "cur-del-" + secrets.token_hex(6), "text": "DELEGATE_CURSOR_WORKER"})
            assert st == 202, (st, md)

            # Wait for delegated worker's in-worktree permission request (../escape.txt must have been auto-rejected!)
            def find_worker_perm():
                s, cs, _ = http_req(origin, "/api/coordinator/status")
                if s != 200:
                    return None
                wp = [p for p in (cs.get("workerPermissions") or []) if p.get("status") == "pending"]
                return wp[0] if wp else None

            wperm = wait_for(find_worker_perm, timeout=25.0, desc="worker created.txt permission")
            assert "created.txt" in wperm["summary"], wperm
            st, w_ans, _ = http_req(origin, "/api/worker-permission/answer", "POST", {
                "environmentId": wperm["environmentId"],
                "projectId": wperm["projectId"],
                "threadId": wperm["threadId"],
                "runId": wperm["runId"],
                "key": wperm["key"],
                "decision": "accept",
            })
            assert st == 200, (st, w_ans)

            def worker_done():
                row = exec_db.execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (wperm["threadId"],),
                ).fetchone()
                return row is not None and row[0] == "completed"

            wait_for(worker_done, timeout=25.0, desc="cursor worker completion")
            # Primary checkout stayed clean; isolated worktree has created.txt!
            assert not os.path.exists(os.path.join(repo_dir, "created.txt"))
            assert not os.path.exists(os.path.join(td, "escape.txt"))
            assert any(e["event"] == "worker_escape_resp" for e in read_log(cur_log))
            w_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": wperm["threadId"], "view": "messages"})
            st, w_msgs, _ = http_req(origin, f"/api/agent?{w_q}")
            assert st == 200 and any("Worker created created.txt in worktree." in (it.get("text") or "") for it in w_msgs.get("items", [])), w_msgs

            # 10. Project chat (tot-project-bot:*) on custom cursor-work + Codex-only /api/usage/limits
            st, pm_set, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id,
                "model": {
                    "providerId": "cursor-work",
                    "modelId": "composer-2",
                    "options": {"effort": "high"},
                },
            })
            assert st == 200, (st, pm_set)
            st, pm1, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "cur-proj-1-" + secrets.token_hex(6),
                "text": "PROJECT_LEAD_CHECK",
            })
            assert st in (200, 202), (st, pm1)
            wait_for(lambda: any(e["event"] == "lead_shell_resp" for e in read_log(cur_work_log)), desc="project lead shell auto-reject")
            proj_thread_id = wait_for(lambda: (exec_db.execute("SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id LIKE 'tot-project-bot:%' LIMIT 1").fetchone() or [None])[0], desc="cursor project thread id")
            p_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": proj_thread_id, "view": "messages"})
            wait_for(lambda: any("Project lead reply" in (it.get("text") or "") for it in (http_req(origin, f"/api/agent?{p_q}")[1] or {}).get("items", [])), desc="project lead reply")

            # Codex-only /api/usage/limits still works cleanly
            st, lim, _ = http_req(origin, "/api/usage/limits")
            assert st == 200 and lim["accounts"][0]["provider"] == "codex", (st, lim)

            # External run-usage receipt untouched
            ext_after = host_db.execute("SELECT value FROM settings WHERE key=?", (ext_key,)).fetchone()
            assert ext_after and ext_after[0] == ext_val

            exec_db.close()
            host_db.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

        # 11. Restart durability: zero duplicate turns, preserved provider config & session/load continuity
        prompts_before_restart = len([e for e in read_log(cur_log) if e["event"] == "prompt"])
        proc2, origin2 = start_host(binary, data_dir, home_dir, cur_bin, codex_bin)
        try:
            st, view2, _ = http_req(origin2, "/api/providers")
            assert st == 200
            ids2 = [p["instanceId"] for p in view2["providers"]]
            assert "cursor" in ids2 and "cursor-work" in ids2
            assert "sk-cursor-super-secret" not in json.dumps(view2)
            time.sleep(0.5)
            assert len([e for e in read_log(cur_log) if e["event"] == "prompt"]) == prompts_before_restart

            st, mr, _ = http_req(origin2, "/api/message", "POST", {"id": "cur-restart-" + secrets.token_hex(6), "text": "After restart"})
            assert st == 202, (st, mr)
            wait_for(lambda: main_idle_with("Cursor reply on cur-sess-1: After restart", origin2), desc="post-restart reply on cur-sess-1")

            # 12. Pure transport failure dump fails the turn instead of silently completing
            st, mf, _ = http_req(origin2, "/api/message", "POST", {"id": "cur-fail-" + secrets.token_hex(6), "text": "TRANSPORT_DUMP"})
            assert st == 202, (st, mf)
            wait_for(lambda: any("TRANSPORT_DUMP" in e.get("text", "") for e in read_log(cur_log) if e["event"] == "prompt"), desc="transport dump received")
            wait_for(lambda: ((http_req(origin2, "/api/state?native=1&messages=1")[1] or {}).get("coordinator") or {}).get("session", {}).get("state") == "idle", desc="idle after transport dump")
            exec_db2 = sqlite3.connect(exec_db_path)
            failed_run = exec_db2.execute("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-chat:%' ORDER BY ordinal DESC LIMIT 1").fetchone()
            assert failed_run and failed_run[0] == "failed", failed_run
            exec_db2.close()

            host_db2 = sqlite3.connect(host_db_path)
            assert host_db2.execute("SELECT value FROM settings WHERE key=?", (ext_key,)).fetchone()[0] == ext_val
            host_db2.close()
        finally:
            proc2.terminate()
            try:
                proc2.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc2.kill()
                proc2.wait()

    print("cursor_fixture.py: all assertions passed")


if __name__ == "__main__":
    main()
