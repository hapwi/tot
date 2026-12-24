#!/usr/bin/env python3
"""Disposable compiled-host offline fixture for native Blood Antigravity ACP support.

Exercises:
- Built-in `antigravity` (`agy` CLI, protocolVersion 1, 1.5.22) and custom `antigravity-legacy`
  (`agy_acp_server.par` + `localharness_external`, protocolVersion 2, 1.1.1)
- Zero-prompt probing (`initialize` + eager `authenticate` + disposable `session/new` +
  per-model `thought_level` discovery without cross-model leakage)
- `GEMINI_HOME` isolation, `settings.json`, ambient credential/display stripping, keyring isolation,
  launch-flag sanitization, `apiKey` & email/URL redaction
- Auth config validation (`oauth-business`, `gemini-api-key`, `agent-platform`), unauthenticated
  sign-in warning, and missing `localharness_external` rejection
- `/api/providers/antigravity` setup route & full-control authorization checks
- Model & `thought_level` selection, PNG image + WAV audio prompt blocks (and WAV 409 refusal)
- Main chat V2 execution: `fs/read_text_file` & `fs/write_text_file` containment, `interaction_*`
  user input question, live permission approval, native active steering (`steersWithPrompt`),
  `session/resume` continuity, `/api/chat/interrupt` -> `session/cancel`, step-17 `QUOTA_EXHAUSTED`
  turn failure detection, live context meter & `run-usage:*` receipts
- Project chat (`tot-project-bot:*`, read-only guards + loopback HTTP MCP `delegate_task`)
- Isolated Git worktree editable Antigravity worker (`../escape.txt` & `.git/config` rejection +
  `/api/worker-permission/answer` approval + Git checkpoint verification)
- Codex `/api/usage/limits` coexistence, untouched external run-usage receipts, and restart durability.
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


def make_fake_codex(path: Path):
    script = """#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    rid = msg.get("id")
    if method == "initialize":
        send({"id": rid, "result": {"userAgent": "codex-cli/0.114.0 (linux)"}})
    elif method == "account/read":
        send({"id": rid, "result": {"account": {"type": "chatgpt", "planType": "plus", "email": "codex-secret@example.invalid"}}})
    elif method == "account/rateLimits/read":
        send({"id": rid, "result": {"rateLimits": {"limitId": "codex", "planType": "plus", "primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1900000000}}}})
    elif method == "model/list":
        send({"id": rid, "result": {"data": [{"model": "gpt-5.4", "displayName": "GPT-5.4", "isDefault": True, "supportedReasoningEfforts": [{"reasoningEffort": "high"}], "defaultReasoningEffort": "high"}], "nextCursor": None}})
    elif rid is not None:
        send({"id": rid, "error": {"code": -32601, "message": "unsupported"}})
"""
    path.write_text(script, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def make_fake_antigravity(
    path: Path,
    log_path: Path,
    state_path: Path,
    *,
    protocol_version: int = 1,
    version: str = "1.5.22",
    supports_audio: bool = True,
    supports_resume: bool = True,
    unauth_mode: str = "",
    expected_api_key: str = "",
):
    script = f"""#!/usr/bin/env python3
import json, os, sqlite3, sys, time, urllib.request

LOG_PATH = {str(log_path)!r}
STATE_PATH = {str(state_path)!r}
PROTOCOL_VERSION = {protocol_version!r}
VERSION = {version!r}
SUPPORTS_AUDIO = {supports_audio!r}
SUPPORTS_RESUME = {supports_resume!r}
UNAUTH_MODE = {unauth_mode!r}
EXPECTED_API_KEY = {expected_api_key!r}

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

log({{
    "event": "spawn",
    "argv": sys.argv[1:],
    "cwd": os.getcwd(),
    "gemini_home": os.environ.get("GEMINI_HOME", ""),
    "force_file": os.environ.get("AGY_ACP_FORCE_FILE_STORAGE", ""),
    "disable_upd": os.environ.get("AGY_CLI_DISABLE_AUTO_UPDATE", ""),
    "harness": os.environ.get("ANTIGRAVITY_HARNESS_PATH", ""),
    "browser": os.environ.get("BROWSER", ""),
    "display": os.environ.get("DISPLAY", ""),
    "ssh_conn": os.environ.get("SSH_CONNECTION", ""),
    "gemini_api_key": os.environ.get("GEMINI_API_KEY", ""),
    "google_api_key": os.environ.get("GOOGLE_API_KEY", ""),
}})

current_model = "gemini-4-neon"
current_tl = "low"
current_mode = "default"
mcp_by_session = {{}}
req_counter = 2000

def next_req_id():
    global req_counter
    req_counter += 1
    return req_counter

def config_options():
    opts = [
        {{
            "configId": "model",
            "id": "model",
            "name": "Model",
            "category": "model",
            "type": "select",
            "currentValue": current_model,
            "options": [
                {{"value": "gemini-4-neon", "name": "Gemini 4 Neon"}},
                {{"value": "gemini-test-low", "name": "Gemini Test Low"}},
            ],
        }},
        {{
            "configId": "mode",
            "id": "mode",
            "name": "Mode",
            "category": "mode",
            "type": "select",
            "currentValue": current_mode,
            "options": [
                {{"value": "default", "name": "Default"}},
                {{"value": "auto_edit", "name": "Auto edit"}},
                {{"value": "yolo", "name": "YOLO"}},
            ],
        }},
    ]
    if current_model == "gemini-4-neon":
        opts.append({{
            "configId": "thought_level",
            "id": "thought_level",
            "name": "Thinking level",
            "category": "thought_level",
            "type": "select",
            "currentValue": current_tl,
            "options": [
                {{"value": "low", "name": "Low"}},
                {{"value": "high", "name": "High"}},
            ],
        }})
    return opts

def read_msg():
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {{}}
    return json.loads(line)

def rpc_call_client(method, params):
    cid = next_req_id()
    send({{"jsonrpc": "2.0", "id": cid, "method": method, "params": params}})
    pending_steers = []
    while True:
        msg = read_msg()
        if msg is None:
            return {{"error": {{"code": -1, "message": "eof"}}}}, pending_steers
        if msg.get("id") == cid and "method" not in msg:
            return msg, pending_steers
        if msg.get("method") == "session/prompt":
            pending_steers.append(msg)
        elif msg.get("method") == "session/cancel":
            pending_steers.append(msg)

def call_mcp(mcp_cfg, method, params):
    url = mcp_cfg["url"]
    headers = {{"Content-Type": "application/json"}}
    for h in mcp_cfg.get("headers", []):
        headers[h["name"]] = h["value"]
    body = json.dumps({{"jsonrpc": "2.0", "id": 1, "method": method, "params": params}}).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))

while True:
    msg = read_msg()
    if msg is None:
        break
    if not msg:
        continue
    method = msg.get("method")
    rid = msg.get("id")
    params = msg.get("params") or {{}}

    if method == "initialize":
        log({{"event": "initialize", "clientCapabilities": params.get("clientCapabilities")}})
        session_caps = {{"list": {{}}}}
        if SUPPORTS_RESUME:
            session_caps["resume"] = {{}}
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "protocolVersion": PROTOCOL_VERSION,
                "agentInfo": {{"name": "antigravity-acp", "title": "Google Antigravity", "version": VERSION}},
                "agentCapabilities": {{
                    "loadSession": True,
                    "promptCapabilities": {{"image": True, "audio": SUPPORTS_AUDIO, "embeddedContext": True}},
                    "mcpCapabilities": {{"http": True}},
                    "sessionCapabilities": session_caps,
                    "auth": {{"logout": {{}}}},
                }},
                "authMethods": [{{"id": "oauth-personal", "name": "Log in with Google"}}],
            }},
        }})
    elif method == "authenticate":
        mid = params.get("methodId", "")
        log({{"event": "authenticate", "methodId": mid}})
        if UNAUTH_MODE == "stdout_url":
            sys.stdout.write("Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=secretstate123&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2F\\n")
            sys.stdout.flush()
            time.sleep(0.2)
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32000, "message": "Authentication required"}}}})
            continue
        if UNAUTH_MODE == "no_browser":
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32603, "message": "No browser is available here for OAuth"}}}})
            continue
        if EXPECTED_API_KEY and mid == "gemini-api-key":
            if os.environ.get("GEMINI_API_KEY", "") != EXPECTED_API_KEY:
                send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32602, "message": "Invalid API key"}}}})
                continue
        send({{"jsonrpc": "2.0", "id": rid, "result": {{}}}})
    elif method == "session/new":
        st = load_state()
        sid = f"agy-sess-{{st['next_sid']}}"
        st["next_sid"] += 1
        st["sessions"][sid] = {{"cwd": params.get("cwd", "")}}
        save_state(st)
        if params.get("mcpServers"):
            mcp_by_session[sid] = params["mcpServers"][0]
        log({{"event": "session/new", "sessionId": sid, "cwd": params.get("cwd", ""), "mcpCount": len(params.get("mcpServers") or [])}})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "sessionId": sid,
                "configOptions": config_options(),
                "modes": {{"currentModeId": current_mode, "availableModes": [{{"id": "default", "name": "Default"}}, {{"id": "auto_edit", "name": "Auto edit"}}, {{"id": "yolo", "name": "YOLO"}}]}},
            }},
        }})
    elif method == "session/resume":
        sid = params.get("sessionId", "")
        if params.get("mcpServers"):
            mcp_by_session[sid] = params["mcpServers"][0]
        log({{"event": "session/resume", "sessionId": sid, "cwd": params.get("cwd", "")}})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "sessionId": sid,
                "configOptions": config_options(),
                "modes": {{"currentModeId": current_mode, "availableModes": [{{"id": "default", "name": "Default"}}]}},
            }},
        }})
    elif method == "session/load":
        sid = params.get("sessionId", "")
        if params.get("mcpServers"):
            mcp_by_session[sid] = params["mcpServers"][0]
        log({{"event": "session/load", "sessionId": sid}})
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": "REPLAY_MUST_BE_DISCARDED"}}}},
            }},
        }})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "sessionId": sid,
                "configOptions": config_options(),
            }},
        }})
    elif method == "session/set_mode":
        current_mode = params.get("modeId", "default")
        log({{"event": "session/set_mode", "modeId": current_mode}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{}}}})
    elif method == "session/set_config_option":
        cid = params.get("configId", "")
        val = params.get("value", "")
        if cid == "model":
            current_model = val
        elif cid == "thought_level":
            current_tl = val
        log({{"event": "session/set_config_option", "configId": cid, "value": val}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"configOptions": config_options()}}}})
    elif method == "session/prompt":
        sid = params.get("sessionId", "")
        blocks = params.get("prompt") or []
        text = "\\n".join(b.get("text", "") for b in blocks if b.get("type") == "text")
        block_types = [b.get("type") for b in blocks]
        log({{
            "event": "session/prompt",
            "sessionId": sid,
            "model": current_model,
            "thought_level": current_tl,
            "mode": current_mode,
            "blockTypes": block_types,
            "text": text,
        }})

        # Scenario A: Main chat full interactive turn (fs read/write, interaction question, cmd perm, steer, usage)
        if "AGY_MAIN_INTERACTIVE" in text:
            # 1. Test client fs/read_text_file (inside ok, outside rejected)
            r_ok, _ = rpc_call_client("fs/read_text_file", {{"sessionId": sid, "path": "seed.txt", "line": 1, "limit": 1}})
            r_bad, _ = rpc_call_client("fs/read_text_file", {{"sessionId": sid, "path": "../outside-secret.txt"}})
            # 2. Test client fs/write_text_file (inside ok, outside rejected)
            w_ok, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": "agy-written.txt", "content": "written-by-antigravity"}})
            w_bad, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": "../escape-write.txt", "content": "nope"}})
            log({{"event": "main_fs_results", "r_ok": r_ok, "r_bad": r_bad, "w_ok": w_ok, "w_bad": w_bad}})

            # 3. Ask interaction_* user input question
            q_resp, _ = rpc_call_client("session/request_permission", {{
                "sessionId": sid,
                "toolCall": {{"toolCallId": "interaction_color_1", "title": "Pick favorite color"}},
                "options": [
                    {{"optionId": "opt_blue", "name": "Blue", "kind": "allow_once"}},
                    {{"optionId": "opt_green", "name": "Green", "kind": "allow_once"}},
                ],
            }})
            log({{"event": "main_question_resp", "resp": q_resp}})

            # 4. Request command execution approval (with agy.security.warning)
            p_resp, _ = rpc_call_client("session/request_permission", {{
                "sessionId": sid,
                "toolCall": {{
                    "toolCallId": "cmd_1",
                    "kind": "execute",
                    "title": "Run echo",
                    "rawInput": {{"CommandLine": "echo hi-agy"}},
                }},
                "options": [
                    {{"optionId": "allow_once", "name": "Allow once", "kind": "allow_once"}},
                    {{"optionId": "allow_always", "name": "Allow always", "kind": "allow_always", "_meta": {{"agy.security.warning": {{"title": "Warning", "message": "Prompt injection risk"}}}}}},
                    {{"optionId": "reject_once", "name": "Deny", "kind": "reject_once"}},
                ],
            }})
            log({{"event": "main_perm_resp", "resp": p_resp}})

            # 5. Stream tool_call_update + live usage_update
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "tool_call_update", "toolCallId": "cmd_1", "kind": "execute",
                    "status": "completed", "rawOutput": {{"combinedOutput": "hi-agy\\n", "exitCode": 0}},
                }}}},
            }})
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "usage_update",
                    "used": 1200, "size": 1048576,
                    "inputTokens": 900, "cachedReadTokens": 200, "outputTokens": 300, "reasoningTokens": 80,
                }}}},
            }})
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Antigravity main reply: "}},
                }}}},
            }})
            # Wait briefly for an active steer prompt (`steersWithPrompt`)
            steer_msg = None
            import select
            deadline = time.time() + 10.0
            while time.time() < deadline:
                ready, _, _ = select.select([sys.stdin], [], [], 0.05)
                if ready:
                    m = read_msg()
                    if m and m.get("method") == "session/prompt":
                        steer_msg = m
                        break
            if steer_msg is not None:
                stext = "\\n".join(b.get("text", "") for b in (steer_msg.get("params") or {{}}).get("prompt", []) if b.get("type") == "text")
                log({{"event": "received_steer", "text": stext}})
                # Settle original prompt first, then stream steer answer and settle steer prompt
                send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
                send({{
                    "jsonrpc": "2.0", "method": "session/update",
                    "params": {{"sessionId": sid, "update": {{
                        "sessionUpdate": "agent_message_chunk",
                        "content": {{"type": "text", "text": f"steered={{stext}}"}},
                    }}}},
                }})
                send({{
                    "jsonrpc": "2.0", "id": steer_msg["id"],
                    "result": {{"stopReason": "end_turn", "usage": {{"inputTokens": 1100, "cachedReadTokens": 250, "outputTokens": 400, "reasoningTokens": 100}}}},
                }})
            else:
                send({{
                    "jsonrpc": "2.0", "id": rid,
                    "result": {{"stopReason": "end_turn", "usage": {{"inputTokens": 900, "cachedReadTokens": 200, "outputTokens": 300, "reasoningTokens": 80}}}},
                }})

        # Scenario B: Held turn waiting for session/cancel interrupt
        elif "AGY_HOLD_INTERRUPT" in text:
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Partial before cancel"}},
                }}}},
            }})
            while True:
                m = read_msg()
                if m is None:
                    break
                if m.get("method") == "session/cancel":
                    log({{"event": "received_cancel", "sessionId": (m.get("params") or {{}}).get("sessionId")}})
                    send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "cancelled"}}}})
                    break

        # Scenario C: Step-17 QUOTA_EXHAUSTED with end_turn (AntigravityTurnOutcome)
        elif "AGY_QUOTA_STEP17" in text:
            g_home = os.environ.get("GEMINI_HOME", "")
            conv_dir = os.path.join(g_home, "antigravity-acp", "conversations")
            os.makedirs(conv_dir, exist_ok=True)
            db_path = os.path.join(conv_dir, f"{{sid}}.db")
            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE IF NOT EXISTS steps(idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)")
            conn.execute("INSERT INTO steps VALUES(1, 17, ?)", (b"RESOURCE_EXHAUSTED (code 429): reason: QUOTA_EXHAUSTED",))
            conn.commit()
            conn.close()
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})

        # Scenario D: Project lead turn -> test read-only guards + delegate_task via loopback HTTP MCP
        elif "AGY_LEAD_DELEGATE" in text:
            # Verify fs/write_text_file and shell permission are auto-rejected for project lead
            w_lead, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": "lead-bad.txt", "content": "nope"}})
            p_lead, _ = rpc_call_client("session/request_permission", {{
                "sessionId": sid,
                "toolCall": {{"toolCallId": "lead_cmd_1", "kind": "execute", "title": "rm -rf /", "rawInput": {{"CommandLine": "rm -rf /"}}}},
                "options": [
                    {{"optionId": "allow_once", "name": "Allow", "kind": "allow_once"}},
                    {{"optionId": "reject_once", "name": "Deny", "kind": "reject_once"}},
                ],
            }})
            mcp_cfg = mcp_by_session.get(sid)
            mcp_res = None
            if mcp_cfg:
                mcp_res = call_mcp(mcp_cfg, "tools/call", {{
                    "name": "delegate_task",
                    "arguments": {{
                        "task": "AGY_WORKER_EDIT edit worktree file",
                        "title": "Antigravity editable worker",
                        "readOnly": False,
                        "isolation": "worktree",
                        "outcome": "quick",
                        "clientRequestId": "agy-del-1",
                        "target": {{"providerInstanceId": "antigravity", "model": "gemini-4-neon"}},
                    }},
                }})
            log({{"event": "lead_results", "w_lead": w_lead, "p_lead": p_lead, "mcp_res": mcp_res}})
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Lead delegated Antigravity worker."}},
                }}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn", "usage": {{"inputTokens": 400, "outputTokens": 120}}}}}})

        # Scenario E: Isolated worktree editable worker
        elif "AGY_WORKER_EDIT" in text:
            # Escape attempts MUST be auto-rejected
            w_esc, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": "../escape.txt", "content": "evil"}})
            w_git, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": ".git/config", "content": "evil"}})
            p_esc, _ = rpc_call_client("session/request_permission", {{
                "sessionId": sid,
                "toolCall": {{"toolCallId": "wk_esc", "kind": "edit", "title": "Edit escape", "locations": [{{"path": "../escape.txt"}}]}},
                "options": [
                    {{"optionId": "allow_once", "name": "Allow", "kind": "allow_once"}},
                    {{"optionId": "reject_once", "name": "Deny", "kind": "reject_once"}},
                ],
            }})
            # Valid worktree edit -> requires live user approval via /api/worker-permission/answer
            p_ok, _ = rpc_call_client("session/request_permission", {{
                "sessionId": sid,
                "toolCall": {{"toolCallId": "wk_ok", "kind": "edit", "title": "Edit worker-edit.txt", "locations": [{{"path": "worker-edit.txt"}}]}},
                "options": [
                    {{"optionId": "allow_once", "name": "Allow", "kind": "allow_once"}},
                    {{"optionId": "reject_once", "name": "Deny", "kind": "reject_once"}},
                ],
            }})
            w_ok = None
            if (p_ok.get("result") or {{}}).get("outcome", {{}}).get("optionId") == "allow_once":
                w_ok, _ = rpc_call_client("fs/write_text_file", {{"sessionId": sid, "path": "worker-edit.txt", "content": "edited-in-worktree\\n"}})
            log({{"event": "worker_results", "w_esc": w_esc, "w_git": w_git, "p_esc": p_esc, "p_ok": p_ok, "w_ok": w_ok}})
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Worker edited worker-edit.txt safely."}},
                }}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn", "usage": {{"inputTokens": 300, "outputTokens": 90}}}}}})

        # Default simple reply (e.g. legacy session/load test)
        else:
            send({{
                "jsonrpc": "2.0", "method": "session/update",
                "params": {{"sessionId": sid, "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": f"Echo from {{VERSION}} ({{current_model}}/{{current_tl}}): {{text}}"}},
                }}}},
            }})
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn", "usage": {{"inputTokens": 150, "outputTokens": 45}}}}}})
    elif rid is not None:
        send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32601, "message": "unsupported"}}}})
"""
    path.write_text(script, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def read_log(path: Path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def start_host(binary: Path, data_dir: Path, home_dir: Path, codex_bin: Path, agy_bin: Path):
    env = {
        "HOME": str(home_dir),
        "PATH": "/usr/bin:/bin",
        "TOT_BLOOD_CODEX": str(codex_bin),
        "TOT_BLOOD_ANTIGRAVITY": str(agy_bin),
        "TOT_BLOOD_PORT": "0",
        # Ambient secrets & display that Antigravity MUST strip
        "GEMINI_API_KEY": "ambient-leaked-gemini-key",
        "GOOGLE_API_KEY": "ambient-leaked-google-key",
        "DISPLAY": ":99",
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


def run_checks(binary: Path):
    with tempfile.TemporaryDirectory(prefix="tot-antigravity-") as tmp:
        root = Path(tmp)
        data_dir = root / "state"
        home_dir = root / "home"
        legacy_dir = root / "legacy"
        lonely_dir = root / "lonely"
        unauth_dir = root / "unauth"
        proj_dir = root / "repo"
        for d in [data_dir, home_dir, legacy_dir, lonely_dir, unauth_dir, proj_dir]:
            d.mkdir(parents=True, exist_ok=True)

        # Seed a real temporary Git repository for project chat + isolated worktree worker
        subprocess.run(["git", "init", "-b", "main"], cwd=proj_dir, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "test@example.invalid"], cwd=proj_dir, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=proj_dir, check=True)
        (proj_dir / "README.md").write_text("# Fixture Repo\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=proj_dir, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=proj_dir, check=True, stdout=subprocess.DEVNULL)

        codex_bin = root / "codex-peer"
        make_fake_codex(codex_bin)

        agy_bin = root / "agy"
        agy_log = root / "agy.log"
        agy_state = root / "agy.state.json"
        make_fake_antigravity(agy_bin, agy_log, agy_state, protocol_version=1, version="1.5.22", supports_audio=True, supports_resume=True)

        legacy_bin = legacy_dir / "agy_acp_server.par"
        legacy_harness = legacy_dir / "localharness_external"
        legacy_log = root / "legacy.log"
        legacy_state = root / "legacy.state.json"
        make_fake_antigravity(
            legacy_bin, legacy_log, legacy_state,
            protocol_version=2, version="agy_acp_server_1.1.1",
            supports_audio=False, supports_resume=False,
            expected_api_key="AIza-fixture-secret-key",
        )
        legacy_harness.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        legacy_harness.chmod(0o755)

        lonely_bin = lonely_dir / "agy_acp_server.par"
        lonely_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        lonely_bin.chmod(0o755)

        unauth_bin = unauth_dir / "agy"
        unauth_log = root / "unauth.log"
        unauth_state = root / "unauth.state.json"
        make_fake_antigravity(unauth_bin, unauth_log, unauth_state, unauth_mode="stdout_url")

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        proc, origin = start_host(binary, data_dir, home_dir, codex_bin, agy_bin)

        def call(path, body=None, auth=None, cur_origin=None):
            base = cur_origin or origin
            headers = {"Origin": base}
            data = None
            if body is not None:
                headers["Content-Type"] = "application/json"
                headers["X-Tot-Request"] = "1"
                data = json.dumps(body).encode("utf-8")
            if auth:
                headers.update(auth)
            req = urllib.request.Request(base + path, data=data, headers=headers, method="POST" if body is not None else "GET")
            try:
                with opener.open(req, timeout=20) as resp:
                    return resp.status, dict(resp.headers), json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                raw = exc.read().decode("utf-8", errors="replace")
                try:
                    parsed = json.loads(raw)
                except Exception:
                    parsed = {"raw": raw}
                return exc.code, dict(exc.headers), parsed

        def upload_photo(filename, mime, raw_bytes, cur_origin=None):
            base = cur_origin or origin
            req = urllib.request.Request(
                base + "/api/photos",
                data=raw_bytes,
                headers={
                    "Origin": base,
                    "X-Tot-Request": "1",
                    "Content-Type": mime,
                    "X-Tot-File-Name": filename,
                },
                method="POST",
            )
            with opener.open(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))

        try:
            host_db = sqlite3.connect(data_dir / "tot-dev.sqlite")
            exec_db = sqlite3.connect(data_dir / "tot-dev.execution.sqlite")
            instance = json.loads(host_db.execute("SELECT value FROM settings WHERE key='pairing:instanceId'").fetchone()[0])

            # Seed an unrelated external run-usage receipt to confirm it stays untouched.
            ext_key = "run-usage:" + hashlib.sha256(b"external-env-receipt").hexdigest()
            ext_val = json.dumps({
                "environmentId": "external-env-99",
                "threadId": "ext-thread-1",
                "runId": "ext-run-1",
                "turnId": "ext-turn-1",
                "status": "complete",
                "inputTokens": 777,
                "outputTokens": 111,
                "hasSubagents": False,
                "recordedAt": "2026-01-01T00:00:00.000Z",
            })
            host_db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (ext_key, ext_val))
            host_db.commit()

            # 1. Initial GET /api/providers -> probes built-in Antigravity & Codex without sending any prompts
            st, _, view = call("/api/providers")
            assert st == 200, (st, view)
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"], view["drivers"]
            by_id = {p["instanceId"]: p for p in view["providers"]}
            agy_row = by_id["antigravity"]
            assert agy_row["driver"] == "antigravity"
            assert agy_row["installed"] is True
            assert agy_row["version"] == "1.5.22", agy_row
            assert agy_row["status"] == "ready"
            assert agy_row["auth"] == "authenticated"
            assert agy_row["authType"] == "oauth-personal"
            assert agy_row["authLabel"] == "Google account"

            # Verify zero user prompts during probe, stripped ambient env, and per-model thought_level discovery
            probe_events = read_log(agy_log)
            assert not any(e["event"] == "session/prompt" for e in probe_events), probe_events
            spawn0 = next(e for e in probe_events if e["event"] == "spawn")
            assert spawn0["argv"][:3] == ["acp", "--gemini-dir", spawn0["gemini_home"]], spawn0
            assert spawn0["argv"][3:5] == ["--app-data-dir", "antigravity-acp"]
            assert spawn0["gemini_api_key"] == ""
            assert spawn0["google_api_key"] == ""
            assert spawn0["display"] == ""
            assert spawn0["browser"] == "/bin/false"
            assert spawn0["force_file"] == "1"
            assert spawn0["disable_upd"] == "true"
            assert spawn0["ssh_conn"] == ""  # default instance without profile token keeps host keyring

            # Verify /api/state exposes gemini-4-neon with thought_level and gemini-test-low WITHOUT thought_level
            st, _, state = call("/api/state?native=1&messages=1")
            assert st == 200
            agy_pub = next(p for p in state["discovery"]["providers"] if p["providerInstanceId"] == "antigravity")
            assert agy_pub["driverKind"] == "antigravity"
            models_by_id = {m["id"]: m for m in agy_pub["models"]}
            assert "gemini-4-neon" in models_by_id and "gemini-test-low" in models_by_id
            assert models_by_id["gemini-4-neon"]["supportsAudioInput"] is True
            assert [o["id"] for o in models_by_id["gemini-4-neon"]["options"]] == ["thought_level"]
            assert models_by_id["gemini-test-low"]["options"] == [], models_by_id["gemini-test-low"]

            # 2. Custom legacy instance (agy_acp_server.par + localharness_external, gemini-api-key, secret redaction)
            st, _, _ = call("/api/providers/create", {"instanceId": "antigravity-legacy", "driver": "antigravity", "displayName": "AGY Legacy"})
            assert st == 200
            # Missing apiKey for gemini-api-key reports config issue
            st, _, bad_cfg = call("/api/providers/settings", {
                "instanceId": "antigravity-legacy",
                "authMethod": "gemini-api-key",
                "binaryPath": str(legacy_bin),
            })
            assert st == 200
            leg_row = next(p for p in bad_cfg["providers"] if p["instanceId"] == "antigravity-legacy")
            assert leg_row["status"] == "error" and "Gemini API key" in (leg_row["message"] or ""), leg_row

            # Missing localharness_external sibling rejected
            st, _, lonely_cfg = call("/api/providers/settings", {
                "instanceId": "antigravity-legacy",
                "authMethod": "gemini-api-key",
                "apiKey": "AIza-fixture-secret-key",
                "binaryPath": str(lonely_bin),
            })
            assert st == 200
            leg_row = next(p for p in lonely_cfg["providers"] if p["instanceId"] == "antigravity-legacy")
            assert leg_row["installed"] is False and "localharness_external" in (leg_row["message"] or ""), leg_row

            # Valid legacy pair + apiKey + forbidden launch flags sanitized
            st, _, ok_legacy = call("/api/providers/settings", {
                "instanceId": "antigravity-legacy",
                "authMethod": "gemini-api-key",
                "apiKey": "AIza-fixture-secret-key",
                "binaryPath": str(legacy_bin),
                "launchArgs": "--verbose --yolo --gemini-dir /bad --api-key evil",
            })
            assert st == 200
            assert "AIza-fixture-secret-key" not in json.dumps(ok_legacy), "apiKey leaked in /api/providers!"
            leg_row = next(p for p in ok_legacy["providers"] if p["instanceId"] == "antigravity-legacy")
            assert leg_row["status"] == "ready" and leg_row["version"] == "agy_acp_server_1.1.1", leg_row
            assert leg_row["auth"] == "authenticated" and leg_row["authLabel"] == "Gemini API key"
            leg_spawn = next(e for e in read_log(legacy_log) if e["event"] == "spawn")
            assert leg_spawn["argv"] == ["--uid=", "--verbose"], leg_spawn
            assert leg_spawn["harness"] == str(legacy_harness)
            assert leg_spawn["gemini_api_key"] == "AIza-fixture-secret-key"

            # Verify apiKey never leaks in /api/state either
            st, _, state2 = call("/api/state?native=1&messages=1")
            assert "AIza-fixture-secret-key" not in json.dumps(state2)

            # 3. Unauthenticated custom instance (stdout URL stripped & never leaked) + keyring isolation
            st, _, _ = call("/api/providers/create", {"instanceId": "antigravity-unauth", "driver": "antigravity"})
            assert st == 200
            st, _, unauth_view = call("/api/providers/settings", {"instanceId": "antigravity-unauth", "binaryPath": str(unauth_bin)})
            assert st == 200
            assert "secretstate123" not in json.dumps(unauth_view), "OAuth state leaked!"
            u_row = next(p for p in unauth_view["providers"] if p["instanceId"] == "antigravity-unauth")
            assert u_row["installed"] is True and u_row["auth"] == "unauthenticated" and u_row["status"] == "warning", u_row
            u_spawn = next(e for e in read_log(unauth_log) if e["event"] == "spawn")
            assert u_spawn["ssh_conn"] != "", "custom oauth-personal instance must isolate keyring via SSH_CONNECTION"

            # 4. `/api/providers/antigravity` setup route + full-control auth checks
            _, _, inv_r = call("/api/machines/invite", {"origin": origin, "access": "read"})
            _, _, dev_r = call("/pairing/exchange", {"code": inv_r["code"], "deviceLabel": "ReadOnly"}, {"X-Tot-Instance": instance})
            read_auth = {"Authorization": "Bearer " + dev_r["accessToken"], "X-Tot-Instance": instance}
            st, _, _ = call("/api/providers/antigravity?instanceId=antigravity&action=install", auth=read_auth)
            assert st == 403, st
            st, _, _ = call("/api/providers/antigravity", {"instanceId": "antigravity", "action": "sign-in"}, auth=read_auth)
            assert st == 403, st

            st, _, inst_st = call("/api/providers/antigravity?instanceId=antigravity&action=install")
            assert st == 200 and inst_st["phase"] == "idle" and inst_st["installedVersion"] == "1.5.22", inst_st
            st, _, auth_st = call("/api/providers/antigravity?instanceId=antigravity&action=sign-in")
            assert st == 200 and auth_st["phase"] == "succeeded", auth_st
            st, _, inst_refuse = call("/api/providers/antigravity", {"instanceId": "antigravity", "action": "install"})
            assert st == 409 and "not supported" in inst_refuse["error"], (st, inst_refuse)
            st, _, signin_ok = call("/api/providers/antigravity", {"instanceId": "antigravity-legacy", "action": "sign-in"})
            assert st == 200 and signin_ok["phase"] == "succeeded", (st, signin_ok)
            st, _, signin_unauth = call("/api/providers/antigravity", {"instanceId": "antigravity-unauth", "action": "sign-in"})
            assert st == 409, (st, signin_unauth)
            st, _, _ = call("/api/providers/antigravity", {"instanceId": "antigravity", "action": "cancel"})
            assert st == 409
            st, _, _ = call("/api/providers/antigravity", {"instanceId": "codex", "action": "sign-in"})
            assert st == 404

            # Clean up unauth test instance
            st, _, _ = call("/api/providers/remove", {"instanceId": "antigravity-unauth"})
            assert st == 200

            # 5. Select Antigravity for main chat with thought_level=high
            st, _, sel = call("/api/chat/selection", {
                "providerId": "antigravity",
                "modelId": "gemini-4-neon",
                "options": {"thought_level": "high"},
                "runtimeMode": "approval-required",
            })
            assert st == 200 and sel["providerId"] == "antigravity" and sel["options"]["thought_level"] == "high", (st, sel)

            # Seed workspace file for fs/read_text_file and outside secret file
            chat_ws = data_dir / "tot-dev.execution" / "workspace"
            (chat_ws / "seed.txt").write_text("seed-line-1\nseed-line-2\n", encoding="utf-8")
            (data_dir / "tot-dev.execution" / "outside-secret.txt").write_text("DO_NOT_READ\n", encoding="utf-8")

            # Upload PNG image and WAV audio
            st_img, img_meta = upload_photo("dot.png", "image/png", PNG_1X1)
            assert st_img in (200, 201), img_meta
            img_id = img_meta.get("id") or (img_meta.get("photo") or {}).get("id")
            st_wav, wav_meta = upload_photo("voice.wav", "audio/wav", WAV_TINY)
            assert st_wav in (200, 201), wav_meta
            wav_id = wav_meta.get("id") or (wav_meta.get("photo") or {}).get("id")

            # Turn 1: Main chat interactive (image + wav + fs read/write + interaction_* question + cmd perm + active steer)
            m1_id = "agy-main-1-" + secrets.token_hex(4)
            st, _, m1_resp = call("/api/message", {
                "id": m1_id,
                "text": "AGY_MAIN_INTERACTIVE",
                "photos": [img_id, wav_id],
            })
            assert st == 202, (st, m1_resp)

            # Wait for interaction_* question and answer it
            q_entry = None
            deadline = time.time() + 15
            while time.time() < deadline:
                _, _, p_in = call("/api/pending-input")
                items = p_in.get("requests") or []
                if items:
                    q_entry = items[0]
                    break
                time.sleep(0.05)
            assert q_entry is not None, f"interaction_* question did not arrive; log={read_log(agy_log)}"
            st, _, ans_q = call("/api/pending-input/answer", {
                "key": q_entry["key"],
                "schemaHash": q_entry["schemaHash"],
                "answers": {"interaction_color_1": "opt_blue"},
            })
            assert st == 200, (st, ans_q)

            # Wait for command permission and approve it via /api/coordinator/answer
            perm_entry = None
            deadline = time.time() + 15
            while time.time() < deadline:
                _, _, cs = call("/api/coordinator/status")
                perms = cs.get("permissions") or cs.get("pending") or []
                if perms:
                    perm_entry = perms[0]
                    break
                time.sleep(0.05)
            assert perm_entry is not None, f"command permission did not arrive; cs={cs}"
            st, _, ans_p = call("/api/coordinator/answer", {"key": perm_entry["key"], "decision": "accept"})
            assert st == 200, (st, ans_p)

            # Wait for live context meter to observe usage_update while turn is still active, then send active steer!
            ctx_seen = False
            deadline = time.time() + 10
            while time.time() < deadline:
                st_c, _, ctx_m = call("/api/messages?view=context&meter=1")
                if st_c == 200 and (ctx_m.get("used") or 0) >= 1200:
                    ctx_seen = True
                    break
                time.sleep(0.05)
            assert ctx_seen, f"live context meter did not observe Antigravity usage_update: {ctx_m}"

            # Send active steer follow-up while Turn 1 is waiting for steer!
            steer_id = "agy-steer-1-" + secrets.token_hex(4)
            st, _, _ = call("/api/message", {"id": steer_id, "text": "focus on safety"})
            assert st == 202

            # Wait for combined completed assistant reply
            deadline = time.time() + 15
            final_reply = ""
            while time.time() < deadline:
                _, _, msgs = call("/api/messages?limit=20")
                for m in msgs.get("messages", []):
                    if m.get("role") == "assistant" and "steered=focus on safety" in m.get("text", "") and not m.get("streaming"):
                        final_reply = m["text"]
                        break
                if final_reply:
                    break
                time.sleep(0.05)
            assert "Antigravity main reply: steered=focus on safety" in final_reply, final_reply

            # Verify client fs containment & results, question/perm responses, image+audio blocks, thought_level=high
            events = read_log(agy_log)
            p_ev = next(e for e in events if e["event"] == "session/prompt" and "AGY_MAIN_INTERACTIVE" in e["text"])
            assert p_ev["model"] == "gemini-4-neon" and p_ev["thought_level"] == "high", p_ev
            assert "image" in p_ev["blockTypes"] and "audio" in p_ev["blockTypes"], p_ev
            fs_ev = next(e for e in events if e["event"] == "main_fs_results")
            assert fs_ev["r_ok"]["result"]["content"] == "seed-line-1"
            assert "error" in fs_ev["r_bad"]
            assert fs_ev["w_ok"]["result"] == {}
            assert "error" in fs_ev["w_bad"]
            assert (chat_ws / "agy-written.txt").read_text(encoding="utf-8") == "written-by-antigravity"
            assert not (data_dir / "tot-dev.execution" / "escape-write.txt").exists()
            q_ev = next(e for e in events if e["event"] == "main_question_resp")
            assert q_ev["resp"]["result"]["outcome"] == {"outcome": "selected", "optionId": "opt_blue"}
            pm_ev = next(e for e in events if e["event"] == "main_perm_resp")
            assert pm_ev["resp"]["result"]["outcome"] == {"outcome": "selected", "optionId": "allow_once"}
            assert any(e["event"] == "received_steer" and "focus on safety" in e["text"] for e in events)

            # Verify run-usage:* receipt synced for Antigravity main turn
            usage_rows = host_db.execute("SELECT key, value FROM settings WHERE key LIKE 'run-usage:%'").fetchall()
            agy_receipts = [json.loads(v) for k, v in usage_rows if k != ext_key]
            assert any(r["inputTokens"] == 1100 and r["outputTokens"] == 400 and r["status"] == "complete" for r in agy_receipts), agy_receipts

            # 6. Turn 2: session/resume continuity + /api/chat/interrupt -> session/cancel
            m2_id = "agy-main-2-" + secrets.token_hex(4)
            st, _, _ = call("/api/message", {"id": m2_id, "text": "AGY_HOLD_INTERRUPT"})
            assert st == 202
            deadline = time.time() + 10
            while time.time() < deadline:
                if any(e["event"] == "session/prompt" and "AGY_HOLD_INTERRUPT" in e["text"] for e in read_log(agy_log)):
                    break
                time.sleep(0.05)
            assert any(e["event"] == "session/resume" for e in read_log(agy_log)), "expected session/resume on Turn 2"
            st, _, _ = call("/api/chat/interrupt", {"messageId": m2_id})
            assert st == 200
            deadline = time.time() + 10
            while time.time() < deadline:
                if any(e["event"] == "received_cancel" for e in read_log(agy_log)):
                    break
                time.sleep(0.05)
            assert any(e["event"] == "received_cancel" for e in read_log(agy_log)), "expected session/cancel on interrupt"
            # Wait for run to finish settling as interrupted
            time.sleep(0.3)

            # 7. Turn 3: Step-17 QUOTA_EXHAUSTED failure detection
            m3_id = "agy-main-3-" + secrets.token_hex(4)
            st, _, _ = call("/api/message", {"id": m3_id, "text": "AGY_QUOTA_STEP17"})
            assert st == 202
            deadline = time.time() + 10
            quota_failed = False
            while time.time() < deadline:
                rows = exec_db.execute(
                    "SELECT status, payload_json FROM orchestration_v2_projection_turn_items WHERE type='error' ORDER BY rowid DESC LIMIT 5"
                ).fetchall()
                if any("Antigravity quota" in (r[1] or "") for r in rows):
                    quota_failed = True
                    break
                time.sleep(0.05)
            assert quota_failed, "step-17 QUOTA_EXHAUSTED was not detected as a failed turn"

            # 8. Project chat (`tot-project-bot:*`) + Delegated Editable Worker in Isolated Git Worktree
            st, _, proj = call("/api/projects/add", {"workspaceRoot": str(proj_dir), "title": "AgyRepo"})
            assert st == 200, (st, proj)
            project_id = proj["id"]
            st, _, act = call("/api/act-as")
            assert st == 200, (st, act)
            bot_id = next(c["id"] for c in act["projectBots"] if c.get("projectId") == project_id)
            st, _, _ = call("/api/project-chat/model", {
                "id": bot_id,
                "model": {"providerId": "antigravity", "modelId": "gemini-4-neon", "options": {"thought_level": "high"}},
            })
            assert st == 200

            # Also verify WAV refusal (409) when project model is antigravity-legacy (audio=false)
            st, _, _ = call("/api/project-chat/model", {
                "id": bot_id,
                "model": {"providerId": "antigravity-legacy", "modelId": "gemini-test-low"},
            })
            assert st == 200
            st_wav2, wav2 = upload_photo("bad.wav", "audio/wav", WAV_TINY)
            assert st_wav2 in (200, 201), wav2
            wav2_id = wav2.get("id") or (wav2.get("photo") or {}).get("id")
            st_ref, _, ref_body = call("/api/project-chat/photo-message", {
                "id": bot_id,
                "messageId": "wav-refuse-" + secrets.token_hex(6),
                "text": "should fail",
                "photos": [wav2_id],
            })
            assert st_ref == 409, (st_ref, ref_body)

            # Switch project back to antigravity (gemini-4-neon) and test project lead + editable worker!
            st, _, _ = call("/api/project-chat/model", {
                "id": bot_id,
                "model": {"providerId": "antigravity", "modelId": "gemini-4-neon", "options": {"thought_level": "high"}},
            })
            assert st == 200
            st, _, _ = call("/api/chat/selection", {
                "providerId": "antigravity",
                "modelId": "gemini-4-neon",
                "options": {"thought_level": "high"},
                "runtimeMode": "auto-accept-edits",
            })
            assert st == 200

            st, _, pm_resp = call("/api/project-chat/message", {
                "id": bot_id,
                "messageId": "agy-lead-msg-" + secrets.token_hex(6),
                "text": "AGY_LEAD_DELEGATE",
            })
            assert st in (200, 202), (st, pm_resp)

            # Wait for lead_results and then approve editable worker's file permission via /api/worker-permission/answer!
            deadline = time.time() + 20
            worker_perm = None
            while time.time() < deadline:
                _, _, cs = call("/api/coordinator/status")
                wps = [p for p in (cs.get("workerPermissions") or []) if p.get("status") == "pending"]
                worker_perm = next((x for x in wps if "worker-edit.txt" in (x.get("summary") or "")), None)
                if worker_perm:
                    break
                time.sleep(0.05)
            assert worker_perm is not None, f"editable worker permission did not arrive; log={read_log(agy_log)}"
            st, _, wp_ans = call("/api/worker-permission/answer", {
                "environmentId": worker_perm["environmentId"],
                "projectId": worker_perm["projectId"],
                "threadId": worker_perm["threadId"],
                "runId": worker_perm["runId"],
                "key": worker_perm["key"],
                "decision": "accept",
            })
            assert st == 200, (st, wp_ans)

            # Wait for worker_results to complete
            deadline = time.time() + 15
            worker_ev = None
            while time.time() < deadline:
                for e in read_log(agy_log):
                    if e["event"] == "worker_results":
                        worker_ev = e
                        break
                if worker_ev:
                    break
                time.sleep(0.05)
            assert worker_ev is not None, "worker_results never logged"
            lead_ev = next(e for e in read_log(agy_log) if e["event"] == "lead_results")
            assert "error" in lead_ev["w_lead"], f"lead write should be rejected: {lead_ev}"
            assert lead_ev["p_lead"]["result"]["outcome"]["optionId"] == "reject_once", lead_ev
            assert "error" in worker_ev["w_esc"] and "error" in worker_ev["w_git"], worker_ev
            assert worker_ev["p_esc"]["result"]["outcome"]["optionId"] == "reject_once", worker_ev
            assert worker_ev["p_ok"]["result"]["outcome"]["optionId"] == "allow_once", worker_ev
            assert worker_ev["w_ok"]["result"] == {}, worker_ev
            # Primary checkout must remain untouched!
            assert not (proj_dir / "worker-edit.txt").exists()
            assert not (proj_dir / "lead-bad.txt").exists()

            # 9. Verify Codex /api/usage/limits coexistence & untouched external run-usage receipt
            st_lim, _, lim = call("/api/usage/limits")
            assert st_lim == 200 and lim.get("accounts") and lim["accounts"][0]["provider"] == "codex", (st_lim, lim)
            ext_after = host_db.execute("SELECT value FROM settings WHERE key=?", (ext_key,)).fetchone()[0]
            assert ext_after == ext_val, "external run-usage receipt was modified!"

            host_db.close()
            exec_db.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

        # 10. Restart durability check on the same disposable state directory
        proc2, origin2 = start_host(binary, data_dir, home_dir, codex_bin, agy_bin)
        try:
            st, _, view2 = call("/api/providers", cur_origin=origin2)
            assert st == 200
            assert "AIza-fixture-secret-key" not in json.dumps(view2)
            by_id2 = {p["instanceId"]: p for p in view2["providers"]}
            assert by_id2["antigravity"]["status"] == "ready" and by_id2["antigravity"]["inUse"] is True
            assert by_id2["antigravity-legacy"]["status"] == "ready"
            st, _, msgs2 = call("/api/messages?limit=20", cur_origin=origin2)
            assert any("Antigravity main reply: steered=focus on safety" in m.get("text", "") for m in msgs2.get("messages", []))
        finally:
            proc2.terminate()
            try:
                proc2.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc2.kill()
                proc2.wait()

    print("ok: antigravity_fixture passed all checks")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: antigravity_fixture.py /absolute/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    run_checks(Path(sys.argv[1]).resolve())
