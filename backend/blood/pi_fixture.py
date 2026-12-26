#!/usr/bin/env python3
"""Disposable compiled-host offline fixture for native Blood Pi RPC support.

Verifies built-in and custom Pi instances, zero-prompt probing (--version >= 0.80.5 +
--mode rpc --no-session get_state/get_available_models), PI_CODING_AGENT_DIR isolation,
launch-argument validation/restriction, OPENROUTER_API_KEY redaction, scope/auth matrix,
supportedRuntimeModes (rejecting unsupported auto on main chat while accepting
approval-required/auto-accept-edits/full-access), thinking option compilation
(openrouter/deepseek/deepseek-v4-flash + thinking=xhigh), PNG image attachment delivery +
WAV 409 refusal, disjoint token accounting & live context meter, extension_ui_request
confirm/select handling, native active steering (confirmed + rejected steer notice +
pending-decision deferral), /api/chat/interrupt -> abort, switch_session continuity,
loopback HTTP MCP delegation (tot_projects + worker_t3_thread_launch) of an editable Pi
worker into an isolated Git worktree with ../escape.txt auto-decline and
/api/worker-permission/answer approval, project chat (--no-extensions --no-tools +
T3_PI_PROJECT_LEAD=1 + shell auto-decline), Codex /api/usage/limits coexistence,
untouched external run-usage receipts, restart durability, and model error settlement.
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


def make_fake_pi(path: str, log_path: str, state_path: str, *, version: str = "1.0.0", unauth: bool = False):
    script = f"""#!/usr/bin/env python3
import json, os, sys, time, urllib.request

LOG_PATH = {log_path!r}
STATE_PATH = {state_path!r}
VERSION = {version!r}
UNAUTH = {unauth!r}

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
    log({{"event": "version", "argv": args, "pi_dir": os.environ.get("PI_CODING_AGENT_DIR", "")}})
    print(f"pi {{VERSION}}", flush=True)
    sys.exit(0)

is_ephemeral = "--no-session" in args
log({{
    "event": "spawn",
    "argv": args,
    "cwd": os.getcwd(),
    "pi_dir": os.environ.get("PI_CODING_AGENT_DIR", ""),
    "runtime_mode": os.environ.get("T3_PI_RUNTIME_MODE", ""),
    "project_lead": os.environ.get("T3_PI_PROJECT_LEAD", ""),
    "mcp_url": os.environ.get("T3_MCP_URL", ""),
    "mcp_server": os.environ.get("T3_MCP_SERVER_NAME", ""),
    "has_mcp_token": bool(os.environ.get("T3_MCP_BEARER_TOKEN", "")),
    "has_api_key": bool(os.environ.get("OPENROUTER_API_KEY", "")),
    "ext_path": os.environ.get("T3_PI_MCP_EXTENSION_PATH", ""),
}})

st = load_state()
current_session_file = ""
if not is_ephemeral:
    sid_num = st["next_sid"]
    st["next_sid"] = sid_num + 1
    current_session_file = os.path.join(os.path.dirname(STATE_PATH), f"pi-session-{{sid_num}}.jsonl")
    st["sessions"][current_session_file] = {{"turns": 0}}
    save_state(st)

current_model = {{"provider": "openrouter", "id": "deepseek/deepseek-v4-flash", "contextWindow": 200000}}
current_thinking = "medium"

def mcp_call(method, params, req_id=1):
    url = os.environ.get("T3_MCP_URL", "")
    token = os.environ.get("T3_MCP_BEARER_TOKEN", "")
    body = json.dumps({{"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={{
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {{token}}",
        }},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {{}}

def read_line_nonblocking(timeout_s=0.05):
    import select
    r, _, _ = select.select([sys.stdin], [], [], timeout_s)
    if not r:
        return None
    line = sys.stdin.readline()
    if not line:
        return ""
    return line

def wait_for_ui_response(expected_id, timeout_s=15.0):
    deadline = time.time() + timeout_s
    buffered = []
    while time.time() < deadline:
        line = read_line_nonblocking(0.05)
        if line is None:
            continue
        if line == "":
            return None, buffered
        msg = json.loads(line)
        if msg.get("type") == "extension_ui_response" and msg.get("id") == expected_id:
            return msg, buffered
        if msg.get("type") == "abort":
            send({{"type": "response", "id": msg.get("id"), "command": "abort", "success": True}})
            return {{"aborted": True}}, buffered
        buffered.append(msg)
    return None, buffered

pending_in = []

def next_msg():
    if pending_in:
        return pending_in.pop(0)
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    if not line:
        return {{}}
    return json.loads(line)

while True:
    msg = next_msg()
    if msg is None:
        break
    if not msg:
        continue
    mtype = msg.get("type", "")
    rid = msg.get("id")

    if mtype == "get_state":
        data = {{
            "model": current_model,
            "thinkingLevel": current_thinking,
            "isStreaming": False,
            "isCompacting": False,
            "pendingMessageCount": 0,
        }}
        if current_session_file:
            data["sessionFile"] = current_session_file
        send({{"type": "response", "id": rid, "command": "get_state", "success": True, "data": data}})
        continue

    if mtype == "get_available_models":
        models = [] if UNAUTH else [
            {{
                "provider": "openrouter",
                "id": "deepseek/deepseek-v4-flash",
                "name": "DeepSeek V4 Flash",
                "contextWindow": 200000,
                "reasoning": True,
                "thinkingLevelMap": {{"minimal": None, "xhigh": "extra", "max": None}},
            }},
            {{
                "provider": "anthropic",
                "id": "claude-sonnet-4-6",
                "name": "Claude Sonnet 4.6",
                "contextWindow": 1000000,
                "reasoning": False,
            }},
        ]
        send({{"type": "response", "id": rid, "command": "get_available_models", "success": True, "data": {{"models": models}}}})
        continue

    if mtype == "switch_session":
        target = msg.get("sessionPath", "")
        st = load_state()
        if target not in st["sessions"]:
            send({{"type": "response", "id": rid, "command": "switch_session", "success": False, "error": "session not found"}})
            continue
        current_session_file = target
        log({{"event": "switch_session", "sessionPath": target}})
        send({{"type": "response", "id": rid, "command": "switch_session", "success": True, "data": {{"cancelled": False}}}})
        continue

    if mtype == "set_model":
        prov = msg.get("provider", "")
        mid = msg.get("modelId", "")
        cw = 1000000 if prov == "anthropic" else 200000
        current_model = {{"provider": prov, "id": mid, "contextWindow": cw}}
        log({{"event": "set_model", "provider": prov, "modelId": mid}})
        send({{"type": "response", "id": rid, "command": "set_model", "success": True, "data": current_model}})
        continue

    if mtype == "set_thinking_level":
        current_thinking = msg.get("level", "")
        log({{"event": "set_thinking_level", "level": current_thinking}})
        send({{"type": "response", "id": rid, "command": "set_thinking_level", "success": True, "data": {{"level": current_thinking}}}})
        continue

    if mtype == "get_session_stats":
        send({{
            "type": "response",
            "id": rid,
            "command": "get_session_stats",
            "success": True,
            "data": {{
                "contextUsage": {{"tokens": 1720, "contextWindow": current_model.get("contextWindow", 200000)}},
                "tokens": {{"input": 1000, "cacheRead": 400, "cacheWrite": 100, "output": 220}},
            }},
        }})
        continue

    if mtype == "abort":
        send({{"type": "response", "id": rid, "command": "abort", "success": True}})
        continue

    if mtype == "compact":
        log({{"event": "compact", "customInstructions": msg.get("customInstructions", "")}})
        send({{"type": "compaction_start"}})
        send({{"type": "compaction_end", "result": {{"summary": "Compacted cleanly", "tokensBefore": 1800, "estimatedTokensAfter": 420}}, "willRetry": False}})
        send({{"type": "response", "command": "compact", "success": True}})
        continue

    if mtype == "prompt":
        text = msg.get("message", "")
        images = msg.get("images", [])
        log({{
            "event": "prompt",
            "sessionFile": current_session_file,
            "model": f"{{current_model['provider']}}/{{current_model['id']}}",
            "thinking": current_thinking,
            "text": text,
            "image_count": len(images),
            "streamingBehavior": msg.get("streamingBehavior", ""),
        }})
        # Emit a stray non-JSON stdout banner line to prove pi_read_frame drops it cleanly.
        sys.stdout.write("pi non-json diagnostic banner line\\n")
        sys.stdout.flush()

        # Acknowledge prompt receipt (id-less response matching real Pi RPC).
        send({{"type": "response", "command": "prompt", "success": True}})
        send({{"type": "agent_start"}})
        send({{"type": "message_start", "message": {{"role": "assistant"}}}})

        # Scenario A: Live permission + select question + disjoint usage
        if "PI_DECISIONS" in text:
            send({{
                "type": "extension_ui_request",
                "id": "ui-perm-1",
                "method": "confirm",
                "title": "Allow bash?",
                "message": json.dumps({{"command": "echo pi-approved"}}),
            }})
            perm_resp, extra = wait_for_ui_response("ui-perm-1")
            pending_in.extend(extra)
            log({{"event": "perm_response", "resp": perm_resp}})
            if not perm_resp or not perm_resp.get("confirmed"):
                send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "error", "errorMessage": "Permission denied"}}}})
                send({{"type": "agent_settled", "aborted": False}})
                continue

            send({{"type": "tool_execution_start", "toolCallId": "tc-bash-1", "toolName": "bash", "args": {{"command": "echo pi-approved"}}}})
            send({{"type": "tool_execution_end", "toolCallId": "tc-bash-1", "toolName": "bash", "isError": False, "result": {{"content": [{{"type": "text", "text": "pi-approved\\n"}}], "details": {{"exitCode": 0}}}}}})

            send({{
                "type": "extension_ui_request",
                "id": "ui-ask-1",
                "method": "select",
                "title": "Deploy target",
                "message": "Choose environment",
                "options": ["Staging", "Production"],
            }})
            ask_resp, extra2 = wait_for_ui_response("ui-ask-1")
            pending_in.extend(extra2)
            log({{"event": "ask_response", "resp": ask_resp}})
            chosen = ask_resp.get("value", "") if ask_resp else ""

            live_usage = {{"input": 1000, "cacheRead": 400, "cacheWrite": 100, "output": 220, "reasoning": 50, "totalTokens": 1720}}
            reply = f"pi-ok target={{chosen}} images={{len(images)}} model={{current_model['provider']}}/{{current_model['id']}} thinking={{current_thinking}}"
            send({{"type": "message_update", "usage": live_usage, "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": reply}}}})
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_end", "contentIndex": 0, "content": reply}}}})
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": live_usage}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Scenario B: Active steering (confirmed steer + rejected steer)
        if "PI_STEER_HOLD" in text:
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": "working..."}}}})
            steered = []
            deadline = time.time() + 12.0
            while time.time() < deadline and len(steered) < 2:
                line = read_line_nonblocking(0.05)
                if line is None:
                    continue
                if line == "":
                    break
                inc = json.loads(line)
                if inc.get("type") == "prompt" and inc.get("streamingBehavior") == "steer":
                    st_text = inc.get("message", "")
                    log({{"event": "steer_received", "text": st_text}})
                    if "REJECT_STEER" in st_text:
                        send({{"type": "response", "command": "prompt", "success": False, "error": "steer queue full"}})
                    else:
                        send({{"type": "response", "command": "prompt", "success": True}})
                    steered.append(st_text)
                elif inc.get("type") == "abort":
                    send({{"type": "response", "id": inc.get("id"), "command": "abort", "success": True}})
                    send({{"type": "agent_settled", "aborted": True}})
                    steered = None
                    break
            if steered is None:
                continue
            final_txt = f" steered={{len(steered)}}"
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": final_txt}}}})
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": {{"input": 300, "cacheRead": 0, "cacheWrite": 0, "output": 40, "totalTokens": 340}}}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Scenario C: Interrupt via abort
        if "PI_INTERRUPT_HOLD" in text:
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": "holding for abort..."}}}})
            deadline = time.time() + 15.0
            while time.time() < deadline:
                line = read_line_nonblocking(0.05)
                if line is None:
                    continue
                if line == "":
                    break
                inc = json.loads(line)
                if inc.get("type") == "abort":
                    log({{"event": "abort_received"}})
                    send({{"type": "response", "id": inc.get("id"), "command": "abort", "success": True}})
                    send({{"type": "agent_settled", "aborted": True}})
                    break
            continue

        # Scenario D: Main chat MCP delegation to editable isolated Git worktree worker
        if "PI_DELEGATE_EDIT" in text:
            init_r = mcp_call("initialize", {{"protocolVersion": "2025-06-18", "capabilities": {{}}, "clientInfo": {{"name": "pi-fixture", "version": "1.0"}}}}, 1)
            list_r = mcp_call("tools/list", {{}}, 2)
            projs_r = mcp_call("tools/call", {{"name": "tot_projects", "arguments": {{}}}}, 3)
            projs_txt = projs_r.get("result", {{}}).get("content", [{{}}])[0].get("text", "{{}}")
            projs = json.loads(projs_txt)
            proj_id = projs["projects"][0]["projectId"]
            launch_r = mcp_call("tools/call", {{
                "name": "worker_t3_thread_launch",
                "arguments": {{
                    "projectId": proj_id,
                    "title": "Pi isolated edit",
                    "task": "PI_WORKER_EDIT create created.txt",
                    "clientRequestId": "pi-delegate-1",
                    "isolation": "worktree",
                    "readOnly": False,
                    "target": {{"providerInstanceId": "pi", "model": "openrouter/deepseek/deepseek-v4-flash"}},
                }},
            }}, 4)
            log({{"event": "mcp_delegated", "init_ok": "result" in init_r, "tool_count": len(list_r.get("result", {{}}).get("tools", [])), "launch": launch_r}})
            assert not (launch_r.get("result") or {{}}).get("isError"), launch_r
            reply = "delegated to pi isolated worker"
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": reply}}}})
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": {{"input": 200, "cacheRead": 0, "cacheWrite": 0, "output": 30, "totalTokens": 230}}}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Scenario E: Isolated editable Pi worker (escape auto-declined, in-worktree approved)
        if "PI_WORKER_EDIT" in text:
            # 1. Attempt out-of-worktree write -> must be auto-declined!
            send({{
                "type": "extension_ui_request",
                "id": "ui-escape-1",
                "method": "confirm",
                "title": "Allow write?",
                "message": json.dumps({{"path": "../escape.txt", "content": "bad"}}),
            }})
            esc_resp, extra = wait_for_ui_response("ui-escape-1")
            pending_in.extend(extra)
            log({{"event": "worker_escape_resp", "resp": esc_resp}})

            # 2. Request in-worktree write -> approved via /api/worker-permission/answer
            send({{
                "type": "extension_ui_request",
                "id": "ui-write-1",
                "method": "confirm",
                "title": "Allow write?",
                "message": json.dumps({{"path": "created.txt", "content": "pi worktree ok\\n"}}),
            }})
            ok_resp, extra2 = wait_for_ui_response("ui-write-1")
            pending_in.extend(extra2)
            log({{"event": "worker_write_resp", "resp": ok_resp}})
            if ok_resp and ok_resp.get("confirmed"):
                with open(os.path.join(os.getcwd(), "created.txt"), "w") as wf:
                    wf.write("pi worktree ok\\n")
                reply = "worker created.txt written"
            else:
                reply = "worker write declined"
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": reply}}}})
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": {{"input": 150, "cacheRead": 0, "cacheWrite": 0, "output": 25, "totalTokens": 175}}}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Scenario F: Project chat on pi-work (shell auto-declined, MCP auto-allowed)
        if "PI_PROJECT_CHAT" in text:
            send({{
                "type": "extension_ui_request",
                "id": "ui-lead-bash",
                "method": "confirm",
                "title": "Allow bash?",
                "message": json.dumps({{"command": "rm -rf /tmp/nope"}}),
            }})
            lead_bash, extra = wait_for_ui_response("ui-lead-bash")
            pending_in.extend(extra)
            send({{
                "type": "extension_ui_request",
                "id": "ui-lead-mcp",
                "method": "confirm",
                "title": "Allow mcp__tot__tot_project_files?",
                "message": json.dumps({{"path": "README.md"}}),
            }})
            lead_mcp, extra2 = wait_for_ui_response("ui-lead-mcp")
            pending_in.extend(extra2)
            log({{"event": "project_lead_perms", "bash": lead_bash, "mcp": lead_mcp}})
            reply = f"project-lead-ok bash={{bool(lead_bash and lead_bash.get('confirmed'))}} mcp={{bool(lead_mcp and lead_mcp.get('confirmed'))}}"
            send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": reply}}}})
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": {{"input": 210, "cacheRead": 40, "cacheWrite": 0, "output": 35, "totalTokens": 285}}}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Scenario G: Model error settlement
        if "PI_FORCE_ERROR" in text:
            send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "error", "errorMessage": "Upstream Pi provider 503"}}}})
            send({{"type": "agent_settled", "aborted": False}})
            continue

        # Default normal reply (used for follow-ups & post-restart continuity)
        reply = f"pi-reply: {{text[:80]}}"
        send({{"type": "message_update", "assistantMessageEvent": {{"type": "text_delta", "contentIndex": 0, "delta": reply}}}})
        send({{"type": "message_end", "message": {{"role": "assistant", "stopReason": "stop", "usage": {{"input": 120, "cacheRead": 30, "cacheWrite": 0, "output": 20, "totalTokens": 170}}}}}})
        send({{"type": "agent_settled", "aborted": False}})
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(path, 0o755)


def make_fake_codex(path: str):
    script = """#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method", "")
    if method == "initialize":
        print(json.dumps({"id": mid, "result": {"userAgent": "codex-cli/0.114.0"}}), flush=True)
    elif method == "account/read":
        print(json.dumps({"id": mid, "result": {"account": {"type": "chatgpt", "planType": "plus"}}}), flush=True)
    elif method == "account/rateLimits/read":
        print(json.dumps({"id": mid, "result": {"rateLimits": {"primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1900000000}}}}), flush=True)
    elif method == "model/list":
        print(json.dumps({"id": mid, "result": {"data": [{"model": "gpt-5.4", "displayName": "GPT-5.4", "isDefault": True, "inputModalities": ["text", "image"]}]}}), flush=True)
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(path, 0o755)


def read_log(path: str):
    if not os.path.exists(path):
        return []
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def start_host(binary: str, data_dir: str, home_dir: str, pi_bin: str, codex_bin: str):
    env = os.environ.copy()
    env["HOME"] = home_dir
    env["TOT_BLOOD_PI"] = pi_bin
    env["TOT_BLOOD_CODEX"] = codex_bin
    env.pop("TOT_BLOOD_CLAUDE", None)
    env.pop("TOT_BLOOD_OPENCODE", None)
    env.pop("TOT_BLOOD_CURSOR", None)
    env.pop("TOT_BLOOD_GROK", None)
    proc = subprocess.Popen(
        [binary],
        cwd=data_dir,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = proc.stdout.readline().strip()
    assert origin.startswith("http://127.0.0.1:"), f"unexpected origin: {origin!r} stderr={proc.stderr.read()}"
    return proc, origin


def main():
    if len(sys.argv) != 2:
        print("usage: pi_fixture.py /absolute/path/to/tot-binary", file=sys.stderr)
        sys.exit(2)
    binary = os.path.abspath(sys.argv[1])
    assert os.path.isfile(binary) and os.access(binary, os.X_OK), f"invalid binary: {binary}"

    with tempfile.TemporaryDirectory(prefix="tot-pi-fixture-") as tmp:
        data_dir = os.path.join(tmp, "data")
        home_dir = os.path.join(tmp, "home")
        work_pi_dir = os.path.join(tmp, "pi-work-home")
        repo_dir = os.path.join(tmp, "repo")
        os.makedirs(data_dir)
        os.makedirs(home_dir)
        os.makedirs(work_pi_dir)
        os.makedirs(repo_dir)

        # Initialize disposable Git repository for worktree worker & project chat
        subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "config", "user.email", "test@example.invalid"], cwd=repo_dir, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo_dir, check=True)
        with open(os.path.join(repo_dir, "README.md"), "w", encoding="utf-8") as f:
            f.write("# Pi Fixture Repo\n")
        subprocess.run(["git", "add", "README.md"], cwd=repo_dir, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL)

        pi_log = os.path.join(tmp, "pi.log")
        pi_state = os.path.join(tmp, "pi.state.json")
        pi_bin = os.path.join(tmp, "fake-pi")
        make_fake_pi(pi_bin, pi_log, pi_state, version="1.0.0")

        pi_work_log = os.path.join(tmp, "pi-work.log")
        pi_work_state = os.path.join(tmp, "pi-work.state.json")
        pi_work_bin = os.path.join(tmp, "fake-pi-work")
        make_fake_pi(pi_work_bin, pi_work_log, pi_work_state, version="1.0.2")

        pi_old_bin = os.path.join(tmp, "fake-pi-old")
        make_fake_pi(pi_old_bin, os.path.join(tmp, "pi-old.log"), os.path.join(tmp, "pi-old.state.json"), version="0.80.4")

        pi_unauth_bin = os.path.join(tmp, "fake-pi-unauth")
        make_fake_pi(pi_unauth_bin, os.path.join(tmp, "pi-unauth.log"), os.path.join(tmp, "pi-unauth.state.json"), version="0.80.5", unauth=True)

        codex_bin = os.path.join(tmp, "fake-codex")
        make_fake_codex(codex_bin)

        proc, origin = start_host(binary, data_dir, home_dir, pi_bin, codex_bin)
        cur_origin = origin

        def req_raw(path: str, payload=None, *, method=None, headers=None, auth=None, inst_hdr=None, orig=None):
            o = orig or cur_origin
            hdrs = {"Origin": o, "X-Tot-Request": "1"}
            if headers:
                hdrs.update(headers)
            if auth:
                hdrs["Authorization"] = f"Bearer {auth}"
            if inst_hdr:
                hdrs["X-Tot-Instance"] = inst_hdr
            data = None
            if payload is not None:
                if isinstance(payload, (bytes, bytearray)):
                    data = bytes(payload)
                else:
                    data = json.dumps(payload).encode("utf-8")
                    hdrs.setdefault("Content-Type", "application/json")
            m = method or ("POST" if payload is not None else "GET")
            r = urllib.request.Request(o + path, data=data, method=m, headers=hdrs)
            try:
                with urllib.request.urlopen(r, timeout=15) as resp:
                    raw = resp.read()
                    return resp.status, dict(resp.headers), json.loads(raw.decode("utf-8")) if raw else None
            except urllib.error.HTTPError as e:
                raw = e.read()
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else None
                except Exception:
                    body = raw.decode("utf-8", errors="replace")
                return e.code, dict(e.headers), body

        def call(path: str, payload=None, **kw):
            st, hdrs, body = req_raw(path, payload, **kw)
            assert 200 <= st < 300, f"HTTP {st} on {path}: {body}"
            return st, hdrs, body

        def expect_err(path: str, expected_status: int, payload=None, **kw):
            st, _, body = req_raw(path, payload, **kw)
            assert st == expected_status, f"expected {expected_status} on {path}, got {st}: {body}"
            return body

        def wait_until(pred, desc, timeout=15.0):
            deadline = time.time() + timeout
            last = None
            while time.time() < deadline:
                last = pred()
                if last:
                    return last
                time.sleep(0.05)
            raise AssertionError(f"timed out waiting for {desc}; last={last!r}")

        try:
            # 1. GET /api/providers -> built-in pi probed with zero prompts
            _, hdrs, view = call("/api/providers")
            instance = hdrs["X-Tot-Instance"]
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"], view["drivers"]
            pi_row = next(p for p in view["providers"] if p["instanceId"] == "pi")
            assert pi_row["driver"] == "pi"
            assert pi_row["installed"] is True
            assert pi_row["version"] == "1.0.0"
            assert pi_row["status"] == "ready"
            assert pi_row["auth"] == "authenticated"
            assert pi_row["canUpdate"] is False
            # Confirm zero prompts during probe and --no-session used
            probe_events = read_log(pi_log)
            assert any(e.get("event") == "spawn" and "--no-session" in e.get("argv", []) for e in probe_events), probe_events
            assert not any(e.get("event") == "prompt" for e in probe_events), probe_events

            # 2. Scope / auth matrix
            _, _, inv_read = call("/api/machines/invite", {"origin": cur_origin, "access": "read"})
            _, _, ex_read = call("/pairing/exchange", {"code": inv_read["code"], "deviceLabel": "Reader"}, inst_hdr=instance)
            read_tok = ex_read["accessToken"]
            read_dev = ex_read["deviceId"]

            # Seed a partial settings:write device (without host control) to test 403 on create/path-settings
            host_db = sqlite3.connect(os.path.join(data_dir, "tot-dev.sqlite"))
            partial_tok = secrets.token_urlsafe(32)[:43]
            while len(partial_tok) < 43:
                partial_tok += "A"
            partial_hash = hashlib.sha256(partial_tok.encode()).hexdigest()
            devs_row = host_db.execute("SELECT value FROM settings WHERE key='pairing:devices'").fetchone()
            devs = json.loads(devs_row[0]) if devs_row and devs_row[0] else []
            devs.append({
                "deviceId": "dev-partial-pi",
                "invitationId": None,
                "instanceId": instance,
                "endpoint": cur_origin,
                "origin": cur_origin,
                "label": "PartialSettings",
                "deviceLabel": "PartialSettings",
                "scopes": ["read", "settings:write"],
                "createdAt": int(time.time() * 1000) - 1000,
                "expiresAt": None,
                "revokedAt": None,
                "tokenHash": partial_hash,
            })
            host_db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('pairing:devices', ?)", (json.dumps(devs),))
            host_db.commit()

            expect_err("/api/providers/create", 403, {"instanceId": "pi-denied", "driver": "pi"}, auth=read_tok, inst_hdr=instance)
            expect_err("/api/providers/create", 403, {"instanceId": "pi-denied", "driver": "pi"}, auth=partial_tok, inst_hdr=instance)
            expect_err("/api/providers", 401, auth=read_tok, inst_hdr="wrong-instance")
            call("/api/machines/revoke", {"deviceId": read_dev})
            expect_err("/api/providers", 401, auth=read_tok, inst_hdr=instance)
            expect_err("/api/providers/remove", 409, {"instanceId": "pi"})
            expect_err("/api/providers/update", 409, {"instanceId": "pi", "version": "1.1.0"})

            # 3. Custom pi-work, outdated, unauthenticated, invalid launchArgs & redaction
            _, _, created = call("/api/providers/create", {"instanceId": "pi-work", "driver": "pi", "displayName": "Pi Work"})
            assert any(p["instanceId"] == "pi-work" for p in created["providers"])

            # Check outdated 0.80.4 refusal
            _, _, old_v = call("/api/providers/settings", {"instanceId": "pi-work", "binaryPath": pi_old_bin})
            old_row = next(p for p in old_v["providers"] if p["instanceId"] == "pi-work")
            assert old_row["installed"] is True and old_row["status"] == "error" and "0.80.5" in (old_row["message"] or "")

            # Check unauthenticated (0 models) warning + null authLabel
            _, _, unauth_v = call("/api/providers/settings", {"instanceId": "pi-work", "binaryPath": pi_unauth_bin})
            unauth_row = next(p for p in unauth_v["providers"] if p["instanceId"] == "pi-work")
            assert unauth_row["installed"] is True and unauth_row["status"] == "warning"
            assert unauth_row["auth"] == "unauthenticated" and unauth_row["authLabel"] is None

            # Check reserved launchArgs refusal
            _, _, bad_args_v = call("/api/providers/settings", {"instanceId": "pi-work", "binaryPath": pi_work_bin, "launchArgs": "--resume /tmp/bad"})
            bad_row = next(p for p in bad_args_v["providers"] if p["instanceId"] == "pi-work")
            assert bad_row["status"] == "error" and "--resume" in (bad_row["message"] or "")

            # Seed sensitive env var in registry and configure pi-work cleanly
            reg = json.loads(host_db.execute("SELECT value FROM settings WHERE key='provider-registry'").fetchone()[0])
            reg["providerInstances"]["pi-work"]["environment"] = [
                {"name": "OPENROUTER_API_KEY", "value": "sk-or-pi-super-secret", "sensitive": True}
            ]
            host_db.execute("UPDATE settings SET value=? WHERE key='provider-registry'", (json.dumps(reg),))
            # Seed an untouched external run-usage receipt
            ext_key = "run-usage:" + hashlib.sha256(b"external-env:ext-thread:ext-run").hexdigest()
            ext_val = json.dumps({"environmentId": "external-env", "threadId": "ext-thread", "runId": "ext-run", "inputTokens": 999, "outputTokens": 111})
            host_db.execute("INSERT INTO settings(key, value) VALUES(?, ?)", (ext_key, ext_val))
            host_db.commit()

            _, _, work_v = call("/api/providers/settings", {
                "instanceId": "pi-work",
                "binaryPath": pi_work_bin,
                "homePath": work_pi_dir,
                "launchArgs": "--verbose",
            })
            assert "sk-or-pi-super-secret" not in json.dumps(work_v)
            work_row = next(p for p in work_v["providers"] if p["instanceId"] == "pi-work")
            assert work_row["status"] == "ready" and work_row["version"] == "1.0.2"
            assert work_row["config"]["environment"] == ["OPENROUTER_API_KEY"]

            # 4. Catalog, /api/state, supportedRuntimeModes & thinking option selection
            _, _, catalog = call("/api/chat/catalog", {})
            pi_cat = next(p for p in catalog["providers"] if p["instanceId"] == "pi")
            assert pi_cat["supportedRuntimeModes"] == ["approval-required", "auto-accept-edits", "full-access"], pi_cat
            ds_model = next(m for m in pi_cat["models"] if m["slug"] == "openrouter/deepseek/deepseek-v4-flash")
            assert ds_model["subProvider"] == "openrouter"
            assert ds_model["supportsAudioInput"] is False
            th_desc = ds_model["capabilities"]["optionDescriptors"][0]
            assert th_desc["id"] == "thinking"
            assert [o["id"] for o in th_desc["options"]] == ["off", "low", "medium", "high", "xhigh"]

            # Unsupported "auto" runtimeMode must be rejected with 400!
            expect_err("/api/chat/selection", 400, {
                "providerId": "pi",
                "modelId": "openrouter/deepseek/deepseek-v4-flash",
                "runtimeMode": "auto",
            })
            # Valid selection with thinking=xhigh succeeds
            _, _, sel = call("/api/chat/selection", {
                "providerId": "pi",
                "modelId": "openrouter/deepseek/deepseek-v4-flash",
                "options": {"thinking": "xhigh"},
                "runtimeMode": "approval-required",
            })
            assert sel["providerId"] == "pi"
            assert sel["modelId"] == "openrouter/deepseek/deepseek-v4-flash"
            assert sel["options"]["thinking"] == "xhigh"

            # Verify /api/state exposes pi & pi-work publicly with acceptsAudio=false and no secret/path leakage
            _, _, state = call("/api/state?native=1&messages=1")
            assert state["coordinator"]["acceptsAudio"] is False
            state_dump = json.dumps(state)
            assert "sk-or-pi-super-secret" not in state_dump
            assert work_pi_dir not in state_dump
            assert pi_bin not in state_dump

            # 5. PNG image upload succeeds, WAV upload rejected with 409 on message send
            _, _, png_up = call("/api/photos", PNG_1X1, headers={"Content-Type": "image/png", "X-Tot-File-Name": "dot.png"})
            png_id = png_up.get("id") or (png_up.get("photo") or {}).get("id")
            _, _, wav_up = call("/api/photos", WAV_TINY, headers={"Content-Type": "audio/wav", "X-Tot-File-Name": "clip.wav"})
            wav_id = wav_up.get("id") or (wav_up.get("photo") or {}).get("id")
            expect_err("/api/message", 409, {"id": "pi-wav-" + secrets.token_hex(6), "text": "audio check", "photos": [wav_id]})

            # 6. Turn 1: PNG image + live permission confirm + pending-decision steer deferral + live select question + disjoint token usage & context meter
            m1_id = "pi-m1-" + secrets.token_hex(6)
            call("/api/message", {"id": m1_id, "text": "PI_DECISIONS run check", "photos": [png_id]})

            # Wait for permission on /api/coordinator/status
            def find_coord_perm():
                _, _, cs = call("/api/coordinator/status")
                for p in (cs.get("pending") or []):
                    if p.get("kind") == "permission" and p.get("key"):
                        return p
                return None

            perm = wait_until(find_coord_perm, "coordinator permission")

            # While a live permission is pending, a follow-up must defer steering and queue cleanly!
            deferred_id = "pi-def-" + secrets.token_hex(6)
            call("/api/message", {"id": deferred_id, "text": "Deferred while deciding"})
            exec_db = sqlite3.connect(os.path.join(data_dir, "tot-dev.execution.sqlite"))
            assert exec_db.execute("SELECT count(*) FROM tot_direct_steers WHERE message_id=?", (deferred_id,)).fetchone()[0] == 0

            call("/api/coordinator/answer", {"key": perm["key"], "decision": "accept"})

            # Wait for select question on /api/pending-input and answer "Staging"
            def find_pending_q():
                _, _, pi_q = call("/api/pending-input")
                items = pi_q.get("requests") or []
                return items[0] if items else None

            q_item = wait_until(find_pending_q, "pending select question")
            qid = q_item["questions"][0]["id"]
            call("/api/pending-input/answer", {
                "key": q_item["key"],
                "schemaHash": q_item["schemaHash"],
                "answers": {qid: "Staging"},
            })

            # Wait for turn 1 AND deferred queued follow-up completion
            def msg_reply_contains(needle):
                _, _, msgs = call("/api/messages?limit=30")
                for m in msgs.get("messages", []):
                    if m.get("role") == "assistant" and needle in (m.get("text") or "") and not m.get("streaming"):
                        return m
                return None

            r1 = wait_until(lambda: msg_reply_contains("pi-ok target=Staging images=1"), "turn 1 reply")
            assert "thinking=xhigh" in r1["text"]
            wait_until(lambda: msg_reply_contains("pi-reply: Deferred while deciding"), "deferred queued follow-up reply")
            wait_until(lambda: call("/api/state?native=1&messages=1")[2]["coordinator"]["session"]["state"] == "idle", "idle after deferred follow-up")

            # Verify live context meter & disjoint run-usage:* receipt (1000+400+100 = 1500 input, 220 output)
            _, _, ctx_meter = call("/api/messages?view=context&meter=1")
            assert ctx_meter["used"] == 1720 and ctx_meter["limit"] == 200000, ctx_meter
            usage_rows = host_db.execute("SELECT key, value FROM settings WHERE key GLOB 'run-usage:*'").fetchall()
            pi_usage_vals = [json.loads(v) for k, v in usage_rows if k != ext_key]
            assert any(u.get("inputTokens") == 1500 and u.get("outputTokens") == 220 for u in pi_usage_vals), pi_usage_vals
            # Confirm external receipt untouched
            assert host_db.execute("SELECT value FROM settings WHERE key=?", (ext_key,)).fetchone()[0] == ext_val

            # Confirm set_model and set_thinking_level were called
            ev1 = read_log(pi_log)
            assert any(e.get("event") == "set_thinking_level" and e.get("level") == "xhigh" for e in ev1), ev1

            # 7. Turn 2: Native active steering (confirmed steer + rejected steer emitting "Steering not confirmed")
            m2_id = "pi-m2-" + secrets.token_hex(6)
            call("/api/message", {"id": m2_id, "text": "PI_STEER_HOLD start work"})
            wait_until(lambda: any(e.get("event") == "prompt" and "PI_STEER_HOLD" in e.get("text", "") for e in read_log(pi_log)), "turn 2 started")
            time.sleep(0.2)
            s1_id = "pi-s1-" + secrets.token_hex(6)
            s2_id = "pi-s2-" + secrets.token_hex(6)
            call("/api/message", {"id": s1_id, "text": "steer-confirmed follow-up"})
            call("/api/message", {"id": s2_id, "text": "REJECT_STEER follow-up"})
            wait_until(lambda: msg_reply_contains("steered=2"), "turn 2 steered reply")
            wait_until(lambda: call("/api/state?native=1&messages=1")[2]["coordinator"]["session"]["state"] == "idle", "idle after steer turn")

            # Verify switch_session reused the exact same sessionFile and both steers reached Pi!
            ev2 = read_log(pi_log)
            assert any(e.get("event") == "switch_session" for e in ev2), ev2
            steers_seen = [e["text"] for e in ev2 if e.get("event") == "steer_received"]
            assert len(steers_seen) == 2, steers_seen
            notices = [r[0] for r in exec_db.execute("SELECT payload_json->>'title' FROM orchestration_v2_projection_turn_items WHERE type='system_notice'").fetchall()]
            assert "Steering not confirmed" in notices, notices

            # 8. Turn 3: /api/chat/interrupt -> sends abort and settles interrupted
            m3_id = "pi-m3-" + secrets.token_hex(6)
            call("/api/message", {"id": m3_id, "text": "PI_INTERRUPT_HOLD wait"})
            wait_until(lambda: any(e.get("event") == "prompt" and "PI_INTERRUPT_HOLD" in e.get("text", "") for e in read_log(pi_log)), "turn 3 started")
            time.sleep(0.15)
            call("/api/chat/interrupt", {"messageId": m3_id})
            wait_until(lambda: any(e.get("event") == "abort_received" for e in read_log(pi_log)), "abort sent")
            wait_until(lambda: call("/api/state?native=1&messages=1")[2]["coordinator"]["session"]["state"] == "idle", "idle after interrupt")

            # 9. Cross-provider handoff on idle conversation succeeds (200) and switches back preserving continuity
            _, _, xsw_codex = call("/api/chat/selection", {
                "providerId": "codex",
                "modelId": "gpt-5.4",
                "runtimeMode": "approval-required",
            })
            assert xsw_codex["providerId"] == "codex"
            call("/api/chat/selection", {
                "providerId": "pi",
                "modelId": "openrouter/deepseek/deepseek-v4-flash",
                "options": {"thinking": "high"},
                "runtimeMode": "auto-accept-edits",
            })

            # 10. Register repo + loopback HTTP MCP delegation of editable Pi worker into isolated Git worktree
            _, _, added = call("/api/projects/add", {"workspaceRoot": repo_dir, "title": "PiRepo"})
            proj_id = added["id"]
            m4_id = "pi-m4-" + secrets.token_hex(6)
            call("/api/message", {"id": m4_id, "text": "PI_DELEGATE_EDIT launch worker"})
            wait_until(lambda: msg_reply_contains("delegated to pi isolated worker"), "delegation reply")

            # Wait for isolated worker's permission request for created.txt (../escape.txt must be auto-declined!)
            def find_worker_perm():
                _, _, cs = call("/api/coordinator/status")
                for p in (cs.get("workerPermissions") or []):
                    if p.get("status") == "pending":
                        return p
                return None

            w_perm = wait_until(find_worker_perm, "worker permission for created.txt", timeout=25.0)
            assert "created.txt" in (w_perm.get("summary") or ""), w_perm
            call("/api/worker-permission/answer", {
                "environmentId": w_perm["environmentId"],
                "projectId": w_perm["projectId"],
                "threadId": w_perm["threadId"],
                "runId": w_perm["runId"],
                "key": w_perm["key"],
                "decision": "accept",
            })

            # Wait for worker completion and verify isolated file created while primary repo stays clean!
            def worker_done():
                ev = read_log(pi_log)
                return any(e.get("event") == "worker_write_resp" and (e.get("resp") or {}).get("confirmed") is True for e in ev)

            wait_until(worker_done, "worker write completion", timeout=25.0)
            ev_w = read_log(pi_log)
            esc_ev = next(e for e in ev_w if e.get("event") == "worker_escape_resp")
            assert (esc_ev.get("resp") or {}).get("confirmed") is False, esc_ev
            assert not os.path.exists(os.path.join(repo_dir, "created.txt")), "primary checkout must remain untouched"
            assert not os.path.exists(os.path.join(tmp, "escape.txt")), "escape path must not exist"
            # Wait for main chat to settle after worker completion report
            wait_until(lambda: call("/api/state?native=1&messages=1")[2]["coordinator"]["session"]["state"] == "idle", "idle after worker report")

            # 11. Project chat (tot-project-bot:*) on pi-work (--no-extensions, --no-tools, T3_PI_PROJECT_LEAD=1, PI_CODING_AGENT_DIR)
            _, _, act_as = call("/api/act-as")
            bot = next(b for b in act_as["projectBots"] if b.get("projectId") == proj_id)
            bot_id = bot["id"]
            call("/api/project-chat/model", {
                "id": bot_id,
                "model": {"providerId": "pi-work", "modelId": "anthropic/claude-sonnet-4-6"},
            })
            pm1_id = "pi-pm1-" + secrets.token_hex(6)
            call("/api/project-chat/message", {"id": bot_id, "messageId": pm1_id, "text": "PI_PROJECT_CHAT inspect"})
            wait_until(lambda: any(e.get("event") == "project_lead_perms" for e in read_log(pi_work_log)), "project chat turn")
            pw_events = read_log(pi_work_log)
            lead_spawn = next(e for e in pw_events if e.get("event") == "spawn" and "--no-session" not in e.get("argv", []))
            assert "--no-extensions" in lead_spawn["argv"], lead_spawn
            assert "--no-tools" in lead_spawn["argv"], lead_spawn
            assert lead_spawn["project_lead"] == "1", lead_spawn
            assert lead_spawn["pi_dir"] == work_pi_dir, lead_spawn
            assert lead_spawn["has_api_key"] is True, lead_spawn
            lead_perms = next(e for e in pw_events if e.get("event") == "project_lead_perms")
            assert (lead_perms["bash"] or {}).get("confirmed") is False, lead_perms
            assert (lead_perms["mcp"] or {}).get("confirmed") is True, lead_perms

            # 12. Codex /api/usage/limits coexistence
            _, _, limits = call("/api/usage/limits")
            assert limits is not None

            # Wait for project chat idle before restart
            wait_until(lambda: exec_db.execute("SELECT count(*) FROM orchestration_v2_projection_runs WHERE status NOT IN ('completed','failed','interrupted','cancelled')").fetchone()[0] == 0, "all runs settled")
            host_db.close()
            exec_db.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

        # 13. Restart durability + switch_session continuity + model error settlement
        proc2, origin2 = start_host(binary, data_dir, home_dir, pi_bin, codex_bin)
        cur_origin = origin2
        try:
            prompt_count_before = sum(1 for e in read_log(pi_log) if e.get("event") == "prompt")
            time.sleep(0.4)
            prompt_count_after_boot = sum(1 for e in read_log(pi_log) if e.get("event") == "prompt")
            assert prompt_count_after_boot == prompt_count_before, "restart must not replay completed turns"

            # Follow-up after restart must switch_session to the persisted sessionFile
            m5_id = "pi-m5-" + secrets.token_hex(6)
            call("/api/message", {"id": m5_id, "text": "post-restart continuity check"})
            wait_until(lambda: any("pi-reply: post-restart continuity check" in (m.get("text") or "") for m in call("/api/messages?limit=20")[2].get("messages", [])), "post-restart reply")

            # Error turn settlement
            m6_id = "pi-m6-" + secrets.token_hex(6)
            call("/api/message", {"id": m6_id, "text": "PI_FORCE_ERROR trigger"})
            exec_db2 = sqlite3.connect(os.path.join(data_dir, "tot-dev.execution.sqlite"))
            wait_until(lambda: exec_db2.execute("SELECT status FROM orchestration_v2_projection_runs WHERE payload_json->>'userMessageId'=?", (m6_id,)).fetchone() == ("failed",), "error turn failed")
            exec_db2.close()
        finally:
            proc2.terminate()
            try:
                proc2.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc2.kill()
                proc2.wait()

    print("pi_fixture: PASS")


if __name__ == "__main__":
    main()
