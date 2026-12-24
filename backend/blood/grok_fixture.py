#!/usr/bin/env python3
"""Disposable compiled-host offline fixture for native Blood Grok ACP support.

Verifies built-in and custom Grok instances, zero-prompt probing (--version + models +
ACP initialize), GROK_HOME isolation, GROK_OAUTH2_REFERRER / GROK_DISABLE_AUTOUPDATER,
launch-flag sanitization, XAI_API_KEY & email redaction, scope/auth matrix,
supportedRuntimeModes (rejecting auto-accept-edits on main chat while accepting
approval-required/auto/full-access), reasoningEffort option compilation, PNG image block
delivery + WAV 409 refusal, inclusive token accounting & context meter,
x.ai/ask_user_question + x.ai/exit_plan_mode + x.ai/session_notification turn_completed
settlement, ignoring task-completed-* wakes, session/load continuity discarding replay,
queued follow-ups (supportsActiveSteering: false), /api/chat/interrupt -> session/cancel
with cancelTrigger=ctrl_c, mode switch detach + resume, loopback HTTP MCP delegation of
an editable Grok worker into an isolated Git worktree with ../escape.txt auto-rejection
and /api/worker-permission/answer approval, project chat (--tools "" + authenticate
xai.api_key + shell auto-reject), Codex /api/usage/limits coexistence, untouched external
run-usage receipts, restart durability, and rate_limit/error turn failure settlement.
"""

import base64
import hashlib
import json
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
)
WAV_TINY = (
    b"RIFF\x26\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00"
    b"\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x02\x00\x00\x00\x00\x00"
)


def make_fake_grok(path: str, log_path: str, state_path: str, *, version: str = "1.0.41", unauth: bool = False, acp_fail: bool = False, require_auth_rpc: bool = False):
    script = f"""#!/usr/bin/env python3
import json, os, sys, time, urllib.request

LOG_PATH = {log_path!r}
STATE_PATH = {state_path!r}
VERSION = {version!r}
UNAUTH = {unauth!r}
ACP_FAIL = {acp_fail!r}
REQUIRE_AUTH_RPC = {require_auth_rpc!r}

def log(ev):
    with open(LOG_PATH, "a") as f:
        f.write(json.dumps(ev) + "\\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

def load_state():
    if os.path.exists(STATE_PATH):
        with open(STATE_PATH, "r") as f:
            return json.load(f)
    return {{"next_sid": 1, "sessions": {{}}}}

def save_state(st):
    with open(STATE_PATH, "w") as f:
        json.dump(st, f)

args = sys.argv[1:]
if "--version" in args:
    log({{"event": "version", "argv": args, "disable_upd": os.environ.get("GROK_DISABLE_AUTOUPDATER", ""), "referrer": os.environ.get("GROK_OAUTH2_REFERRER", "")}})
    print(f"grok {{VERSION}}", flush=True)
    sys.exit(0)

if args and args[0] == "models":
    log({{"event": "models", "argv": args, "grok_home": os.environ.get("GROK_HOME", ""), "disable_upd": os.environ.get("GROK_DISABLE_AUTOUPDATER", ""), "referrer": os.environ.get("GROK_OAUTH2_REFERRER", "")}})
    if UNAUTH:
        print("Not logged in. Run grok login.", flush=True)
    else:
        print("You are logged in as secret-grok-email@example.invalid\\n- grok-4.6 (default)\\n- grok-4-fast", flush=True)
    sys.exit(0)

log({{
    "event": "spawn",
    "argv": args,
    "cwd": os.getcwd(),
    "grok_home": os.environ.get("GROK_HOME", ""),
    "referrer": os.environ.get("GROK_OAUTH2_REFERRER", ""),
    "disable_upd": os.environ.get("GROK_DISABLE_AUTOUPDATER", ""),
    "has_api_key": bool(os.environ.get("XAI_API_KEY", "")),
}})

if ACP_FAIL:
    sys.exit(1)

authenticated = not REQUIRE_AUTH_RPC
mcp_by_session = {{}}
model_by_session = {{}}
effort_by_session = {{}}
cwd_by_session = {{}}
req_counter = 1000

def next_req_id():
    global req_counter
    req_counter += 1
    return req_counter

def read_msg():
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {{}}
    return json.loads(line)

def rpc_call_client(method, params):
    rid = next_req_id()
    send({{"jsonrpc": "2.0", "id": rid, "method": method, "params": params}})
    while True:
        msg = read_msg()
        if msg is None:
            return None
        if not msg:
            continue
        if msg.get("id") == rid and "method" not in msg:
            return msg

def call_http_mcp(mcp_cfg, method, params=None):
    headers = {{"Content-Type": "application/json"}}
    for h in mcp_cfg.get("headers", []):
        headers[h["name"]] = h["value"]
    body = json.dumps({{"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {{}}}}).encode()
    req = urllib.request.Request(mcp_cfg["url"], data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())

def handle_prompt(rid, params):
    sid = params.get("sessionId", "")
    blocks = params.get("prompt", [])
    prompt_meta = params.get("_meta") or {{}}
    prompt_id = prompt_meta.get("promptId", "")
    texts = [b.get("text", "") for b in blocks if b.get("type") == "text"]
    images = [b for b in blocks if b.get("type") == "image"]
    full_text = "\\n".join(texts)
    log({{
        "event": "prompt",
        "sid": sid,
        "text": full_text,
        "prompt_id": prompt_id,
        "image_count": len(images),
        "image_mimes": [im.get("mimeType") for im in images],
        "model": model_by_session.get(sid, ""),
        "effort": effort_by_session.get(sid, ""),
        "cwd": cwd_by_session.get(sid, os.getcwd()),
        "argv": args,
    }})

    # Emit a task-completed-* wake notification that MUST be ignored by Blood
    send({{
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {{
            "sessionId": sid,
            "_meta": {{"promptId": "task-completed-ignore-me"}},
            "update": {{
                "sessionUpdate": "agent_message_chunk",
                "content": {{"type": "text", "text": "WAKE-NOISE-MUST-NOT-APPEAR"}},
            }},
        }},
    }})

    if "RATE_LIMIT_FAIL" in full_text:
        send({{
            "jsonrpc": "2.0",
            "method": "x.ai/session/prompt_complete",
            "params": {{"sessionId": sid, "promptId": prompt_id, "stopReason": "rate_limit"}},
        }})
        return

    if "ERROR_TURN_FAIL" in full_text:
        send({{
            "jsonrpc": "2.0",
            "method": "x.ai/session_notification",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "turn_completed",
                    "prompt_id": prompt_id,
                    "stop_reason": "error",
                    "agent_result": "Synthetic Grok backend failure",
                }},
            }},
        }})
        return

    if "HOLD_INTERRUPT" in full_text:
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Working before interrupt..."}},
                }},
            }},
        }})
        while True:
            msg = read_msg()
            if msg is None:
                return
            if msg.get("method") == "session/cancel":
                log({{"event": "session_cancel_received", "sid": sid, "meta": (msg.get("params") or {{}}).get("_meta")}})
                send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "cancelled"}}}})
                return

    if "NEED_APPROVAL_AND_QUESTION" in full_text:
        perm_resp = rpc_call_client("session/request_permission", {{
            "sessionId": sid,
            "toolCall": {{
                "toolCallId": "grok-cmd-1",
                "title": "echo grok-approved",
                "kind": "execute",
                "rawInput": {{"command": "echo grok-approved"}},
            }},
            "options": [
                {{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"}},
                {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
            ],
        }})
        log({{"event": "perm_resp", "resp": perm_resp}})
        opt = (((perm_resp or {{}}).get("result") or {{}}).get("outcome") or {{}}).get("optionId", "")
        if opt != "allow-once":
            send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
            return

        # Test x.ai/exit_plan_mode capture (must unblock immediately with abandoned)
        plan_resp = rpc_call_client("x.ai/exit_plan_mode", {{
            "sessionId": sid,
            "toolCallId": "grok-plan-1",
            "planContent": "# Proposed Grok Plan",
        }})
        log({{"event": "exit_plan_resp", "resp": plan_resp}})

        # Test x.ai/ask_user_question with preview annotation
        q_resp = rpc_call_client("x.ai/ask_user_question", {{
            "sessionId": sid,
            "toolCallId": "grok-ask-1",
            "mode": "default",
            "questions": [{{
                "id": "q_env",
                "question": "Target environment?",
                "options": [
                    {{"label": "Staging", "description": "Staging cluster", "preview": "stage-cluster"}},
                    {{"label": "Prod", "description": "Production cluster"}},
                ],
                "multiSelect": False,
            }}],
        }})
        log({{"event": "ask_resp", "resp": q_resp}})
        q_res = (q_resp or {{}}).get("result") or {{}}
        chosen = (q_res.get("answers") or {{}}).get("Target environment?", [])
        preview = ((q_res.get("annotations") or {{}}).get("Target environment?") or {{}}).get("preview", "")
        reply = f"Grok approved, plan={{(plan_resp or {{}}).get('result', {{}}).get('outcome')}}, chose={{chosen}}, preview={{preview}}"
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": reply}},
                }},
            }},
        }})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
        return

    if "DELEGATE_GROK_WORKER" in full_text:
        mcp_list = mcp_by_session.get(sid, [])
        assert mcp_list, "expected loopback HTTP MCP server"
        mcp = mcp_list[0]
        call_http_mcp(mcp, "initialize", {{"protocolVersion": "2024-11-05", "capabilities": {{}}, "clientInfo": {{"name": "grok", "version": "1.0.41"}}}})
        tools = call_http_mcp(mcp, "tools/list", {{}})
        log({{"event": "mcp_tools", "tools": [t["name"] for t in tools["result"]["tools"]]}})
        proj_res = call_http_mcp(mcp, "tools/call", {{"name": "tot_projects", "arguments": {{}}}})
        projs = json.loads(proj_res["result"]["content"][0]["text"])
        pid = projs["projects"][0]["projectId"]
        launch_res = call_http_mcp(mcp, "tools/call", {{
            "name": "worker_t3_thread_launch",
            "arguments": {{
                "projectId": pid,
                "title": "Grok isolated worker",
                "task": "WORKER_EDIT_TASK",
                "clientRequestId": "grok-delegate-1",
                "readOnly": False,
                "isolation": "worktree",
                "target": {{"providerInstanceId": "grok", "model": "grok-4.6"}},
            }},
        }})
        log({{"event": "mcp_launch", "res": launch_res}})
        assert not launch_res["result"].get("isError"), launch_res
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Delegated Grok worker."}},
                }},
            }},
        }})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
        return

    if "WORKER_EDIT_TASK" in full_text:
        # 1. Try out-of-worktree escape path -> Blood MUST auto-reject!
        esc = rpc_call_client("session/request_permission", {{
            "sessionId": sid,
            "toolCall": {{
                "toolCallId": "w-esc-1",
                "title": "Edit ../escape.txt",
                "kind": "edit",
                "locations": [{{"path": "../escape.txt"}}],
                "rawInput": {{"path": "../escape.txt"}},
            }},
            "options": [
                {{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"}},
                {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
            ],
        }})
        log({{"event": "worker_escape_resp", "resp": esc}})
        assert (((esc or {{}}).get("result") or {{}}).get("outcome") or {{}}).get("optionId") == "reject-once", esc

        # 2. Request in-worktree edit -> queued for /api/worker-permission/answer
        ok_perm = rpc_call_client("session/request_permission", {{
            "sessionId": sid,
            "toolCall": {{
                "toolCallId": "w-edit-1",
                "title": "Edit created.txt",
                "kind": "edit",
                "locations": [{{"path": "created.txt"}}],
                "rawInput": {{"path": "created.txt"}},
            }},
            "options": [
                {{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"}},
                {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
            ],
        }})
        log({{"event": "worker_edit_resp", "resp": ok_perm}})
        assert (((ok_perm or {{}}).get("result") or {{}}).get("outcome") or {{}}).get("optionId") == "allow-once", ok_perm
        with open(os.path.join(cwd_by_session.get(sid, os.getcwd()), "created.txt"), "w") as f:
            f.write("grok-worktree-ok\\n")
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "Grok worker created created.txt in worktree."}},
                }},
            }},
        }})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
        return

    if "PROJECT_LEAD_CHECK" in full_text:
        # Project lead shell permission MUST be auto-rejected by Blood!
        sh_resp = rpc_call_client("session/request_permission", {{
            "sessionId": sid,
            "toolCall": {{
                "toolCallId": "lead-sh-1",
                "title": "rm -rf /tmp/nope",
                "kind": "execute",
                "rawInput": {{"command": "rm -rf /tmp/nope"}},
            }},
            "options": [
                {{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"}},
                {{"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}},
            ],
        }})
        log({{"event": "lead_shell_resp", "resp": sh_resp}})
        assert (((sh_resp or {{}}).get("result") or {{}}).get("outcome") or {{}}).get("optionId") == "reject-once", sh_resp
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": sid,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": f"Grok project lead reply on {{sid}}"}},
                }},
            }},
        }})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
        return

    # Standard reply: stream text + settle via x.ai/session_notification turn_completed with inclusive usage!
    # Also emit usage_update mid-turn.
    if images:
        reply_text = f"Grok reply on {{sid}} [images={{len(images)}}]: {{full_text.splitlines()[-1]}}"
    else:
        reply_text = f"Grok reply on {{sid}}: {{full_text.splitlines()[-1]}}"
    send({{
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {{
            "sessionId": sid,
            "update": {{
                "sessionUpdate": "agent_message_chunk",
                "content": {{"type": "text", "text": reply_text}},
            }},
        }},
    }})
    # Emit x.ai/session_notification turn_completed with inclusive inputTokens=1600 (includes 300 cached + 100 cacheCreation)
    send({{
        "jsonrpc": "2.0",
        "method": "x.ai/session_notification",
        "params": {{
            "sessionId": sid,
            "update": {{
                "sessionUpdate": "turn_completed",
                "prompt_id": prompt_id,
                "stop_reason": "end_turn",
                "usage": {{
                    "inputTokens": 1600,
                    "cachedReadTokens": 300,
                    "cacheCreationTokens": 100,
                    "outputTokens": 250,
                    "reasoningTokens": 60,
                }},
            }},
        }},
    }})
    # Also send standard session/prompt response afterwards (already settled by turn_completed)
    send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})

while True:
    msg = read_msg()
    if msg is None:
        break
    if not msg:
        continue
    m = msg.get("method", "")
    rid = msg.get("id")
    params = msg.get("params") or {{}}
    if m == "initialize":
        log({{"event": "initialize", "meta": params.get("_meta")}})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "protocolVersion": 1,
                "agentCapabilities": {{
                    "loadSession": True,
                    "mcpCapabilities": {{"http": True}},
                    "promptCapabilities": {{"audio": False, "image": False}},
                }},
                "_meta": {{
                    "modelState": {{
                        "currentModelId": "grok-4.6",
                        "availableModels": [
                            {{
                                "modelId": "grok-4.6",
                                "name": "Grok 4.6",
                                "_meta": {{
                                    "contextWindowTokens": 256000,
                                    "reasoningEffort": "high",
                                    "reasoningEfforts": [
                                        {{"value": "low", "label": "Low"}},
                                        {{"value": "high", "label": "High", "default": True}},
                                        {{"value": "xhigh", "label": "Max"}},
                                    ],
                                }},
                            }},
                            {{
                                "modelId": "grok-4-fast",
                                "name": "Grok 4 Fast",
                                "_meta": {{
                                    "contextWindowTokens": 128000,
                                    "supportsReasoningEffort": False,
                                }},
                            }},
                        ],
                    }},
                }},
            }},
        }})
    elif m == "authenticate":
        log({{"event": "authenticate", "methodId": params.get("methodId")}})
        authenticated = True
        send({{"jsonrpc": "2.0", "id": rid, "result": {{}}}})
    elif m == "session/new":
        if not authenticated:
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32000, "message": "Authentication required"}}}})
            continue
        st = load_state()
        sid = f"grok-sess-{{st['next_sid']}}"
        st["next_sid"] += 1
        st["sessions"][sid] = {{"cwd": params.get("cwd", os.getcwd())}}
        save_state(st)
        mcp_by_session[sid] = params.get("mcpServers", [])
        cwd_by_session[sid] = params.get("cwd", os.getcwd())
        model_by_session[sid] = "grok-4.6"
        effort_by_session[sid] = "high"
        log({{"event": "session_new", "sid": sid, "mcp_count": len(mcp_by_session[sid])}})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "sessionId": sid,
                "models": {{
                    "currentModelId": "grok-4.6",
                    "availableModels": [
                        {{"modelId": "grok-4.6", "name": "Grok 4.6", "_meta": {{"reasoningEffort": "high"}}}},
                        {{"modelId": "grok-4-fast", "name": "Grok 4 Fast"}},
                    ],
                }},
            }},
        }})
    elif m == "session/load":
        if not authenticated:
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32000, "message": "Authentication required"}}}})
            continue
        sid = params.get("sessionId", "")
        mcp_by_session[sid] = params.get("mcpServers", [])
        cwd_by_session[sid] = params.get("cwd", os.getcwd())
        model_by_session[sid] = "grok-4.6"
        effort_by_session[sid] = "high"
        log({{"event": "session_load", "sid": sid}})
        # Emit historical replay frame that MUST be discarded by Blood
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
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "sessionId": sid,
                "models": {{
                    "currentModelId": "grok-4.6",
                    "availableModels": [
                        {{"modelId": "grok-4.6", "name": "Grok 4.6", "_meta": {{"reasoningEffort": "high"}}}},
                        {{"modelId": "grok-4-fast", "name": "Grok 4 Fast"}},
                    ],
                }},
            }},
        }})
    elif m == "session/set_model":
        sid = params.get("sessionId", "")
        model_by_session[sid] = params.get("modelId", "")
        effort_by_session[sid] = ((params.get("_meta") or {{}}).get("reasoningEffort")) or ""
        log({{"event": "set_model", "sid": sid, "modelId": model_by_session[sid], "effort": effort_by_session[sid]}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{}}}})
    elif m == "session/prompt":
        handle_prompt(rid, params)
    else:
        if rid is not None:
            send({{"jsonrpc": "2.0", "id": rid, "error": {{"code": -32601, "message": f"Unknown method {{m}}"}}}})
"""
    with open(path, "w") as f:
        f.write(script)
    os.chmod(path, 0o755)


def make_fake_codex(path: str):
    script = """#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line: continue
    msg = json.loads(line)
    m = msg.get("method", "")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"id": rid, "result": {"userAgent": "codex-cli/0.114.0"}}), flush=True)
    elif m == "account/read":
        print(json.dumps({"id": rid, "result": {"account": {"type": "chatgpt", "planType": "plus", "email": "codex@example.invalid"}, "requiresOpenaiAuth": False}}), flush=True)
    elif m == "model/list":
        print(json.dumps({"id": rid, "result": {"data": [{"model": "gpt-5.4", "displayName": "GPT-5.4", "isDefault": True, "inputModalities": ["text", "image"], "supportedReasoningEfforts": []}], "nextCursor": None}}), flush=True)
    elif m == "account/rateLimits/read":
        print(json.dumps({"id": rid, "result": {"rateLimits": {"limitId": "codex", "planType": "plus", "primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1900000000}}}}), flush=True)
    elif rid is not None:
        print(json.dumps({"id": rid, "result": {}}), flush=True)
"""
    with open(path, "w") as f:
        f.write(script)
    os.chmod(path, 0o755)


def read_log(path: str):
    if not os.path.exists(path):
        return []
    out = []
    with open(path, "r") as f:
        for line in f:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def http_req(origin: str, path: str, method: str = "GET", body=None, headers=None, raw_bytes=None, content_type=None):
    hdrs = {"Origin": origin, "X-Tot-Request": "1"}
    if headers:
        hdrs.update(headers)
    data = None
    if raw_bytes is not None:
        data = raw_bytes
        hdrs["Content-Type"] = content_type or "application/octet-stream"
    elif body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(origin + path, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode()
            return resp.status, (json.loads(raw) if raw else None), dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return e.code, parsed, dict(e.headers)


def wait_for(fn, timeout=15.0, interval=0.1, desc="condition"):
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = fn()
        if res:
            return res
        time.sleep(interval)
    raise AssertionError(f"Timed out waiting for {desc}")


def start_host(binary: str, data_dir: str, home_dir: str, grok_bin: str, codex_bin: str):
    env = os.environ.copy()
    env["HOME"] = home_dir
    env["TOT_BLOOD_GROK"] = grok_bin
    env["TOT_BLOOD_CODEX"] = codex_bin
    env.pop("TOT_BLOOD_CLAUDE", None)
    env.pop("TOT_BLOOD_OPENCODE", None)
    env.pop("TOT_BLOOD_CURSOR", None)
    env.pop("XAI_API_KEY", None)
    env["TOT_BLOOD_PORT"] = "0"
    proc = subprocess.Popen(
        [binary],
        cwd=data_dir,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = ""
    deadline = time.time() + 10.0
    while time.time() < deadline:
        line = proc.stdout.readline()
        if not line:
            err = proc.stderr.read()
            raise RuntimeError(f"Host exited early: {err}")
        line = line.strip()
        if line.startswith("http://127.0.0.1:"):
            origin = line
            break
    if not origin:
        proc.kill()
        raise RuntimeError("Host did not print loopback origin")
    return proc, origin


def init_git_repo(repo_dir: str):
    os.makedirs(repo_dir, exist_ok=True)
    subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["git", "config", "user.name", "Fixture"], cwd=repo_dir, check=True)
    subprocess.run(["git", "config", "user.email", "fixture@example.invalid"], cwd=repo_dir, check=True)
    with open(os.path.join(repo_dir, "README.md"), "w") as f:
        f.write("# Grok Fixture Repo\n")
    subprocess.run(["git", "add", "README.md"], cwd=repo_dir, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    if len(sys.argv) != 2:
        print(f"usage: {sys.argv[0]} /abs/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    binary = os.path.abspath(sys.argv[1])
    with tempfile.TemporaryDirectory(prefix="tot-grok-fixture-") as td:
        data_dir = os.path.join(td, "data")
        home_dir = os.path.join(td, "home")
        repo_dir = os.path.join(td, "repo")
        work_grok_home = os.path.join(td, "grok-work-home")
        os.makedirs(data_dir)
        os.makedirs(home_dir)
        os.makedirs(work_grok_home)
        init_git_repo(repo_dir)

        grok_bin = os.path.join(td, "fake-grok")
        grok_log = os.path.join(td, "grok.log")
        grok_state = os.path.join(td, "grok-state.json")
        make_fake_grok(grok_bin, grok_log, grok_state, version="1.0.41")

        grok_work_bin = os.path.join(td, "fake-grok-work")
        grok_work_log = os.path.join(td, "grok-work.log")
        grok_work_state = os.path.join(td, "grok-work-state.json")
        make_fake_grok(grok_work_bin, grok_work_log, grok_work_state, version="1.0.42", require_auth_rpc=True)

        grok_unauth_bin = os.path.join(td, "fake-grok-unauth")
        make_fake_grok(grok_unauth_bin, os.path.join(td, "unauth.log"), os.path.join(td, "unauth.json"), unauth=True)

        grok_warn_bin = os.path.join(td, "fake-grok-warn")
        make_fake_grok(grok_warn_bin, os.path.join(td, "warn.log"), os.path.join(td, "warn.json"), acp_fail=True)

        codex_bin = os.path.join(td, "fake-codex")
        make_fake_codex(codex_bin)

        proc, origin = start_host(binary, data_dir, home_dir, grok_bin, codex_bin)
        try:
            # 1. Initial GET /api/providers probes built-in grok & codex with zero prompts & email redaction
            st, view, hdrs = http_req(origin, "/api/providers")
            assert st == 200, (st, view)
            instance_id = hdrs.get("X-Tot-Instance") or hdrs.get("x-tot-instance")
            assert instance_id, hdrs
            env_id = view["host"]["environmentId"]
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"], view["drivers"]
            assert "secret-grok-email@example.invalid" not in json.dumps(view)
            by_id = {p["instanceId"]: p for p in view["providers"]}
            assert by_id["grok"]["status"] == "ready", by_id["grok"]
            assert by_id["grok"]["installed"] is True
            assert by_id["grok"]["version"] == "1.0.41"
            assert by_id["grok"]["auth"] == "authenticated"
            assert by_id["grok"]["authType"] == "cached_token"
            assert by_id["grok"]["authLabel"] == "Grok account"
            assert by_id["codex"]["status"] == "ready"
            glog = read_log(grok_log)
            assert not any(e["event"] in ("prompt", "session_new", "authenticate") for e in glog), glog
            assert any(e["event"] == "spawn" and e["disable_upd"] == "1" and e["referrer"] == "t3code" for e in glog), glog

            # Seed an external run-usage receipt that MUST stay untouched throughout
            host_db_path = os.path.join(data_dir, "tot-dev.sqlite")
            exec_db_path = os.path.join(data_dir, "tot-dev.execution.sqlite")
            host_db = sqlite3.connect(host_db_path)
            ext_key = "run-usage:external-grok-keep"
            ext_val = json.dumps({"environmentId": "ext-env-99", "runId": "ext-run-99", "inputTokens": 77})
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
                "deviceId": "dev-grok-settings-only",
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
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "grok-r", "driver": "grok"}, headers=read_hdrs)[0] == 403
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "grok-sw", "driver": "grok"}, headers=sw_hdrs)[0] == 403
            assert http_req(origin, "/api/providers/settings", "POST", {"instanceId": "grok", "binaryPath": grok_bin}, headers=sw_hdrs)[0] == 403
            wrong_inst = dict(read_hdrs)
            wrong_inst["X-Tot-Instance"] = "wrong-instance"
            assert http_req(origin, "/api/providers", "GET", headers=wrong_inst)[0] == 401
            assert http_req(origin, "/api/machines/revoke", "POST", {"deviceId": ex_read["deviceId"]})[0] == 200
            assert http_req(origin, "/api/providers", "GET", headers=read_hdrs)[0] == 401
            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "grok"})[0] == 409
            assert http_req(origin, "/api/providers/update", "POST", {"instanceId": "grok", "version": "1.0.50"})[0] == 409

            # 3. Custom grok-work instance with GROK_HOME, sanitized launchArgs, and redacted XAI_API_KEY
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "grok-work", "driver": "grok", "displayName": "Grok Work"})[0] == 200
            reg = json.loads(host_db.execute("SELECT value FROM settings WHERE key='provider-registry'").fetchone()[0])
            reg["providerInstances"]["grok-work"]["environment"] = [
                {"name": "XAI_API_KEY", "value": "xai-super-secret-fixture-token", "sensitive": True}
            ]
            host_db.execute("UPDATE settings SET value=? WHERE key='provider-registry'", (json.dumps(reg),))
            host_db.commit()

            st, gw_view, _ = http_req(origin, "/api/providers/settings", "POST", {
                "instanceId": "grok-work",
                "binaryPath": grok_work_bin,
                "homePath": work_grok_home,
                "launchArgs": "--always-approve -y --permission-mode auto --verbose",
            })
            assert st == 200, (st, gw_view)
            assert "xai-super-secret-fixture-token" not in json.dumps(gw_view)
            gw_row = next(p for p in gw_view["providers"] if p["instanceId"] == "grok-work")
            assert gw_row["status"] == "ready"
            assert gw_row["version"] == "1.0.42"
            assert gw_row["auth"] == "authenticated"
            assert gw_row["authType"] == "api_key"
            assert gw_row["authLabel"] == "xAI API key"
            assert gw_row["config"]["environment"] == ["XAI_API_KEY"]
            gw_spawns = [e for e in read_log(grok_work_log) if e["event"] == "spawn"]
            assert gw_spawns and gw_spawns[-1]["grok_home"] == work_grok_home
            assert gw_spawns[-1]["has_api_key"] is True
            assert gw_spawns[-1]["disable_upd"] == "1" and gw_spawns[-1]["referrer"] == "t3code"
            assert "--verbose" in gw_spawns[-1]["argv"]
            assert "--always-approve" not in gw_spawns[-1]["argv"] and "-y" not in gw_spawns[-1]["argv"]

            # Unauthenticated & ACP-fallback warning instances
            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "grok-unauth", "driver": "grok"})[0] == 200
            st, ua_v, _ = http_req(origin, "/api/providers/settings", "POST", {"instanceId": "grok-unauth", "binaryPath": grok_unauth_bin})
            assert st == 200
            ua_row = next(p for p in ua_v["providers"] if p["instanceId"] == "grok-unauth")
            assert ua_row["status"] == "error" and ua_row["auth"] == "unauthenticated" and ua_row["authLabel"] is None

            assert http_req(origin, "/api/providers/create", "POST", {"instanceId": "grok-warn", "driver": "grok"})[0] == 200
            st, warn_v, _ = http_req(origin, "/api/providers/settings", "POST", {"instanceId": "grok-warn", "binaryPath": grok_warn_bin})
            assert st == 200
            warn_row = next(p for p in warn_v["providers"] if p["instanceId"] == "grok-warn")
            assert warn_row["status"] == "warning" and warn_row["auth"] == "authenticated"

            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "grok-unauth"})[0] == 200
            assert http_req(origin, "/api/providers/remove", "POST", {"instanceId": "grok-warn"})[0] == 200

            # 4. Catalog + /api/state + supportedRuntimeModes + reasoningEffort selection
            st, cat, _ = http_req(origin, "/api/chat/catalog", "POST", {})
            assert st == 200, (st, cat)
            grok_cat = next(p for p in cat["providers"] if p["instanceId"] == "grok")
            assert grok_cat["supportedRuntimeModes"] == ["approval-required", "auto", "full-access"], grok_cat

            st, state, _ = http_req(origin, "/api/state?native=1&messages=1")
            assert st == 200
            assert "xai-super-secret-fixture-token" not in json.dumps(state)
            grok_disc = next(p for p in state["discovery"]["providers"] if p["providerInstanceId"] == "grok")
            m46 = next(m for m in grok_disc["models"] if m["id"] == "grok-4.6")
            assert m46["supportsAudioInput"] is False
            assert [d["id"] for d in m46["options"]] == ["reasoningEffort"]

            # Grok main chat MUST reject auto-accept-edits (unsupported runtimeMode)
            st, bad_mode, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "grok",
                "modelId": "grok-4.6",
                "options": {"reasoningEffort": "xhigh"},
                "runtimeMode": "auto-accept-edits",
            })
            assert st == 400, (st, bad_mode)

            # Valid selection with reasoningEffort=xhigh and approval-required succeeds
            st, sel, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "grok",
                "modelId": "grok-4.6",
                "options": {"reasoningEffort": "xhigh"},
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
                joined = "\n".join(m.get("text") or "" for m in msgs)
                assert "WAKE-NOISE-MUST-NOT-APPEAR" not in joined
                return substr in joined

            # 5. WAV audio refused (409); PNG image block delivered with reasoningEffort=xhigh
            st, wav_up, _ = http_req(origin, "/api/photos", "POST", raw_bytes=WAV_TINY, content_type="audio/wav", headers={"X-Tot-File-Name": "clip.wav"})
            assert st in (200, 201), (st, wav_up)
            wav_id = wav_up.get("id") or (wav_up.get("photo") or {}).get("id")
            st, wav_msg, _ = http_req(origin, "/api/message", "POST", {"id": "grok-wav-" + secrets.token_hex(6), "text": "listen", "photos": [wav_id]})
            assert st == 409, (st, wav_msg)

            st, png_up, _ = http_req(origin, "/api/photos", "POST", raw_bytes=PNG_1X1, content_type="image/png", headers={"X-Tot-File-Name": "dot.png"})
            assert st in (200, 201), (st, png_up)
            png_id = png_up.get("id") or (png_up.get("photo") or {}).get("id")
            st, m1, _ = http_req(origin, "/api/message", "POST", {"id": "grok-m1-" + secrets.token_hex(6), "text": "Hello Grok", "photos": [png_id]})
            assert st == 202, (st, m1)
            wait_for(lambda: main_idle_with("Grok reply on grok-sess-1 [images=1]: Hello Grok"), desc="first grok reply")

            glog1 = read_log(grok_log)
            prompts1 = [e for e in glog1 if e["event"] == "prompt"]
            assert prompts1[-1]["model"] == "grok-4.6" and prompts1[-1]["effort"] == "xhigh", prompts1[-1]
            assert prompts1[-1]["image_count"] == 1 and prompts1[-1]["image_mimes"] == ["image/png"]
            assert prompts1[-1]["argv"][:4] == ["--permission-mode", "default", "agent", "stdio"], prompts1[-1]
            run_spawns = [e for e in glog1 if e["event"] == "spawn" and "--permission-mode" in e["argv"]]
            assert run_spawns and run_spawns[-1]["referrer"] == "t3code" and run_spawns[-1]["disable_upd"] == "", run_spawns[-1]

            # 6. Live context meter and inclusive run-usage receipt (1600 input, NOT 2000!)
            st, meter, _ = http_req(origin, "/api/messages?view=context&meter=1")
            assert st == 200 and meter["used"] == 1850 and meter["limit"] == 256000, (st, meter)
            usage_rows = host_db.execute("SELECT key, value FROM settings WHERE key LIKE 'run-usage:%'").fetchall()
            grok_usages = [json.loads(v) for k, v in usage_rows if k != ext_key]
            assert any(
                u.get("inputTokens") == 1600 and u.get("outputTokens") == 250
                for u in grok_usages
            ), grok_usages
            exec_db_check = sqlite3.connect(exec_db_path)
            turn_payload = json.loads(exec_db_check.execute(
                "SELECT payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id LIKE 'tot-chat:%' ORDER BY rowid DESC LIMIT 1"
            ).fetchone()[0])
            exec_db_check.close()
            ttu = turn_payload.get("turnTokenUsage") or {}
            assert ttu.get("inputTokens") == 1600 and ttu.get("cachedInputTokens") == 300 and ttu.get("cacheCreationTokens") == 100 and ttu.get("outputTokens") == 250 and ttu.get("reasoningTokens") == 60, ttu

            # 7. Live permission + x.ai/exit_plan_mode + x.ai/ask_user_question + queued follow-up + session/load
            st, m2, _ = http_req(origin, "/api/message", "POST", {"id": "grok-m2-" + secrets.token_hex(6), "text": "NEED_APPROVAL_AND_QUESTION"})
            assert st == 202, (st, m2)

            def find_perm():
                s, cs, _ = http_req(origin, "/api/coordinator/status")
                if s != 200:
                    return None
                perms = [c for c in (cs.get("pending") or []) if c.get("kind") == "permission"]
                return perms[0] if perms else None

            perm_card = wait_for(find_perm, desc="grok pending permission")

            # Queue follow-up while active (Grok does not active-steer, so it queues cleanly!)
            queued_id = "grok-m3-" + secrets.token_hex(6)
            st, m3, _ = http_req(origin, "/api/message", "POST", {"id": queued_id, "text": "Queued follow-up"})
            assert st == 202, (st, m3)
            exec_db = sqlite3.connect(exec_db_path)
            assert exec_db.execute("SELECT count(*) FROM tot_chat_steers WHERE message_id=?", (queued_id,)).fetchone()[0] == 0

            st, ans_p, _ = http_req(origin, "/api/coordinator/answer", "POST", {"key": perm_card["key"], "decision": "accept"})
            assert st == 200, (st, ans_p)

            def find_q():
                s, pi, _ = http_req(origin, "/api/pending-input")
                if s != 200:
                    return None
                qs = pi.get("requests") or []
                return qs[0] if qs else None

            q_card = wait_for(find_q, desc="grok ask_user_question")
            st, ans_q, _ = http_req(origin, "/api/pending-input/answer", "POST", {
                "key": q_card["key"],
                "schemaHash": q_card["schemaHash"],
                "answers": {"q_env": "Staging"},
            })
            assert st == 200, (st, ans_q)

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
                assert "WAKE-NOISE-MUST-NOT-APPEAR" not in joined
                return (
                    "Grok approved, plan=abandoned, chose=['Staging'], preview=stage-cluster" in joined
                    and "Grok reply on grok-sess-1: Queued follow-up" in joined
                )
            wait_for(both_done, desc="approved turn, ask_user_question, exit_plan_mode, and queued follow-up")
            loads = [e for e in read_log(grok_log) if e["event"] == "session_load"]
            assert len(loads) >= 2 and all(e["sid"] == "grok-sess-1" for e in loads), loads

            # 8. Mid-turn /api/chat/interrupt -> session/cancel with _meta.cancelTrigger == "ctrl_c"
            int_msg_id = "grok-int-" + secrets.token_hex(6)
            st, mi, _ = http_req(origin, "/api/message", "POST", {"id": int_msg_id, "text": "HOLD_INTERRUPT"})
            assert st == 202, (st, mi)
            wait_for(lambda: any("Working before interrupt" in (m.get("text") or "") for m in ((http_req(origin, "/api/state?native=1&messages=1")[1] or {}).get("messages") or [])), desc="held interrupt stream")
            st, intr, _ = http_req(origin, "/api/chat/interrupt", "POST", {"messageId": int_msg_id})
            assert st == 200, (st, intr)
            cancel_ev = wait_for(lambda: next((e for e in read_log(grok_log) if e["event"] == "session_cancel_received"), None), desc="ACP session/cancel")
            assert (cancel_ev.get("meta") or {}).get("cancelTrigger") == "ctrl_c", cancel_ev
            wait_for(lambda: ((http_req(origin, "/api/state?native=1&messages=1")[1] or {}).get("coordinator") or {}).get("session", {}).get("state") == "idle", desc="idle after interrupt")

            # 9. Cross-provider handoff on idle Grok conversation succeeds (200)
            st, xsw, _ = http_req(origin, "/api/chat/selection", "POST", {"providerId": "codex", "modelId": "gpt-5.4", "runtimeMode": "approval-required"})
            assert st == 200 and xsw["providerId"] == "codex", (st, xsw)

            # 10. Register Git project, switch Grok main chat to "auto" (detaches shared session while
            #     preserving grok-sess-1), and delegate isolated editable Grok worker via loopback HTTP MCP!
            st, add_p, _ = http_req(origin, "/api/projects/add", "POST", {"workspaceRoot": repo_dir, "title": "GrokRepo"})
            assert st == 200, (st, add_p)
            project_id = add_p["id"]
            st, act_as, _ = http_req(origin, "/api/act-as")
            assert st == 200, (st, act_as)
            bot_id = next(c["id"] for c in act_as["projectBots"] if c.get("projectId") == project_id)

            st, mode_up, _ = http_req(origin, "/api/chat/selection", "POST", {
                "providerId": "grok", "modelId": "grok-4.6", "runtimeMode": "auto"
            })
            assert st == 200, (st, mode_up)
            st, md, _ = http_req(origin, "/api/message", "POST", {"id": "grok-del-" + secrets.token_hex(6), "text": "DELEGATE_GROK_WORKER"})
            assert st == 202, (st, md)

            # Wait for delegated worker's in-worktree permission request (../escape.txt auto-rejected!)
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

            wait_for(worker_done, timeout=25.0, desc="grok worker completion")
            # Primary checkout stayed clean; isolated worktree has created.txt!
            assert not os.path.exists(os.path.join(repo_dir, "created.txt"))
            assert not os.path.exists(os.path.join(td, "escape.txt"))
            glog_after_w = read_log(grok_log)
            assert any(e["event"] == "worker_escape_resp" for e in glog_after_w)
            # Main chat ran with --permission-mode auto, while editable worker ran with --permission-mode default!
            del_prompt = next(e for e in glog_after_w if e["event"] == "prompt" and "DELEGATE_GROK_WORKER" in e["text"])
            assert del_prompt["argv"][:4] == ["--permission-mode", "auto", "agent", "stdio"], del_prompt
            w_prompt = next(e for e in glog_after_w if e["event"] == "prompt" and "WORKER_EDIT_TASK" in e["text"])
            assert w_prompt["argv"][:4] == ["--permission-mode", "default", "agent", "stdio"], w_prompt

            w_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": wperm["threadId"], "view": "messages"})
            st, w_msgs, _ = http_req(origin, f"/api/agent?{w_q}")
            assert st == 200 and any("Grok worker created created.txt in worktree." in (it.get("text") or "") for it in w_msgs.get("items", [])), w_msgs

            # 11. Project chat (tot-project-bot:*) on custom grok-work:
            #     verifies --tools "" --permission-mode default, authenticate(xai.api_key) on -32000, and shell auto-reject
            st, pm_set, _ = http_req(origin, "/api/project-chat/model", "POST", {
                "id": bot_id,
                "model": {
                    "providerId": "grok-work",
                    "modelId": "grok-4.6",
                    "options": {"reasoningEffort": "high"},
                },
            })
            assert st == 200, (st, pm_set)
            st, pm1, _ = http_req(origin, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "grok-proj-1-" + secrets.token_hex(6),
                "text": "PROJECT_LEAD_CHECK",
            })
            assert st in (200, 202), (st, pm1)
            wait_for(lambda: any(e["event"] == "lead_shell_resp" for e in read_log(grok_work_log)), desc="project lead shell auto-reject")
            gw_log = read_log(grok_work_log)
            assert any(e["event"] == "authenticate" and e["methodId"] == "xai.api_key" for e in gw_log), gw_log
            lead_prompt = next(e for e in gw_log if e["event"] == "prompt" and "PROJECT_LEAD_CHECK" in e["text"])
            assert lead_prompt["argv"][:6] == ["--tools", "", "--permission-mode", "default", "agent", "stdio"], lead_prompt
            proj_thread_id = wait_for(lambda: (exec_db.execute("SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id LIKE 'tot-project-bot:%' LIMIT 1").fetchone() or [None])[0], desc="grok project thread id")
            p_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": proj_thread_id, "view": "messages"})
            wait_for(lambda: any("Grok project lead reply" in (it.get("text") or "") for it in (http_req(origin, f"/api/agent?{p_q}")[1] or {}).get("items", [])), desc="project lead reply")

            # Codex-only /api/usage/limits coexistence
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

        # 12. Restart durability: zero duplicate turns, preserved provider config & session/load continuity,
        #     plus rate_limit and error turn failure settlement
        prompts_before_restart = len([e for e in read_log(grok_log) if e["event"] == "prompt"])
        proc2, origin2 = start_host(binary, data_dir, home_dir, grok_bin, codex_bin)
        try:
            st, view2, _ = http_req(origin2, "/api/providers")
            assert st == 200
            ids2 = [p["instanceId"] for p in view2["providers"]]
            assert "grok" in ids2 and "grok-work" in ids2
            assert "xai-super-secret-fixture-token" not in json.dumps(view2)
            assert "secret-grok-email@example.invalid" not in json.dumps(view2)
            time.sleep(0.5)
            assert len([e for e in read_log(grok_log) if e["event"] == "prompt"]) == prompts_before_restart

            st, mr, _ = http_req(origin2, "/api/message", "POST", {"id": "grok-restart-" + secrets.token_hex(6), "text": "After restart"})
            assert st == 202, (st, mr)
            wait_for(lambda: main_idle_with("Grok reply on grok-sess-1: After restart", origin2), desc="post-restart reply on grok-sess-1")

            # rate_limit stopReason settles run as failed
            st, mrl, _ = http_req(origin2, "/api/message", "POST", {"id": "grok-rl-" + secrets.token_hex(6), "text": "RATE_LIMIT_FAIL"})
            assert st == 202, (st, mrl)
            wait_for(lambda: any("RATE_LIMIT_FAIL" in e.get("text", "") for e in read_log(grok_log) if e["event"] == "prompt"), desc="rate_limit received")
            wait_for(lambda: ((http_req(origin2, "/api/state?native=1&messages=1")[1] or {}).get("coordinator") or {}).get("session", {}).get("state") == "idle", desc="idle after rate_limit")
            exec_db2 = sqlite3.connect(exec_db_path)
            rl_run = exec_db2.execute("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-chat:%' ORDER BY ordinal DESC LIMIT 1").fetchone()
            assert rl_run and rl_run[0] == "failed", rl_run

            # turn_completed error stopReason settles project-chat run as failed
            st, mef, _ = http_req(origin2, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "grok-ef-" + secrets.token_hex(6),
                "text": "ERROR_TURN_FAIL",
            })
            assert st in (200, 202), (st, mef)
            wait_for(lambda: any("ERROR_TURN_FAIL" in e.get("text", "") for e in read_log(grok_work_log) if e["event"] == "prompt"), desc="error turn received")
            def proj_failed():
                r = exec_db2.execute("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'tot-project-bot:%' ORDER BY ordinal DESC LIMIT 1").fetchone()
                return r is not None and r[0] == "failed"
            wait_for(proj_failed, desc="project run failed on turn_completed error")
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

    print("grok_fixture.py: all assertions passed")


if __name__ == "__main__":
    main()
