#!/usr/bin/env python3
"""Disposable compiled-host end-to-end verification for native OpenCode provider in Blood.

Exercises:
- Built-in OpenCode 1.x local spawned server (`TOT_BLOOD_OPENCODE`) + old version refusal
- Custom `opencode-v2` external HTTP+SSE OpenCode 2.x server (`serverUrl` + UTF-8 `serverPassword`)
- Scope/auth matrix (`read`, `settings:write`, host-control `403`, revoked `401`, wrong instance `401`)
- Zero leakage of `serverPassword` or secrets in HTTP responses / logs
- Multi-option model selection (`variant`, `agent`) and `subProvider` in `/api/state` & `/api/chat/selection`
- PNG image attachment delivery (`file://` part) + WAV audio `409` refusal
- Real V2 local main chat on OpenCode 1.x:
  - streaming SSE deltas, live context meter (`/api/messages?view=context&meter=1`), `run-usage:*` receipts
  - session continuity (`GET /session/{id}` + `PATCH /session/{id}` on follow-up turn)
  - queued follow-up ordering while turn is active
  - live `permission.asked` -> `/api/coordinator/status` + `/api/coordinator/answer`
  - live `question.asked` -> `/api/pending-input` + `/api/pending-input/answer`
  - mid-turn `/api/chat/interrupt` -> `POST /session/{id}/abort`
  - native loopback HTTP MCP server (`tot_projects` + `worker_t3_thread_launch`) delegating an editable
    OpenCode worker in an isolated Git worktree with `/api/worker-permission/answer` approval & symlink guard
- Real V2 project chat (`tot-project-bot:*`) on OpenCode 2.x (`opencode-v2`) with `form.created` question
  and session continuity
- Concurrent Codex project chat alongside OpenCode, Codex-only `/api/usage/limits`, `409` cross-provider
  switch refusal, untouched external identities & `run-usage:*` receipts, and post-restart durability.
"""

import base64
import hashlib
import http.server
import json
import os
import secrets
import queue
import socket
import socketserver
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
WAV_46 = (
    b"RIFF&\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00"
    b"\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x02\x00\x00\x00\x00\x00"
)


def make_fake_codex(path: str) -> None:
    script = """#!/usr/bin/env python3
import json, sys
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method", "")
    params = msg.get("params") or {}
    if method == "initialize":
        print(json.dumps({"id": mid, "result": {"userAgent": "codex-cli/0.114.0 (linux)"}}), flush=True)
    elif method == "account/read":
        print(json.dumps({"id": mid, "result": {"account": {"type": "chatgpt", "planType": "plus", "email": "codex@secret.invalid", "accountId": "acct-secret"}}}), flush=True)
    elif method == "model/list":
        print(json.dumps({"id": mid, "result": {"data": [{
            "model": "gpt-5.4",
            "displayName": "GPT-5.4",
            "isDefault": True,
            "hidden": False,
            "inputModalities": ["text"],
            "supportedReasoningEfforts": [{"reasoningEffort": "high", "description": "High"}],
            "defaultReasoningEffort": "high"
        }], "nextCursor": None}}), flush=True)
    elif method == "account/rateLimits/read":
        print(json.dumps({"id": mid, "result": {"rateLimits": {"limitId": "codex", "primary": {"usedPercent": 10, "windowDurationMins": 300, "resetsAt": 1900000000}}}}), flush=True)
    elif method == "thread/start":
        print(json.dumps({"id": mid, "result": {"thread": {"id": "019c0000-0000-7000-8000-000000000001"}}}), flush=True)
    elif method == "thread/resume":
        print(json.dumps({"id": mid, "result": {"thread": {"id": params.get("threadId", "019c0000-0000-7000-8000-000000000001")}}}), flush=True)
    elif method == "turn/start":
        tid = params.get("threadId", "019c0000-0000-7000-8000-000000000001")
        turn_id = "codex-turn-1"
        print(json.dumps({"id": mid, "result": {"turn": {"id": turn_id}}}), flush=True)
        print(json.dumps({"method": "item/completed", "params": {"threadId": tid, "turnId": turn_id, "item": {"type": "agentMessage", "id": "codex-msg-1", "text": "Codex project reply OK", "phase": "final_answer"}}}), flush=True)
        print(json.dumps({"method": "turn/completed", "params": {"threadId": tid, "turnId": turn_id, "turn": {"id": turn_id, "status": "completed"}}}), flush=True)
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(path, 0o755)


def make_fake_opencode_v1(path: str, log_path: str, state_path: str, version: str = "1.18.32") -> None:
    script = f"""#!/usr/bin/env python3
import http.server, json, os, queue, socketserver, sys, threading, time, urllib.parse, urllib.request

VERSION = {json.dumps(version)}
LOG_PATH = {json.dumps(log_path)}
STATE_PATH = {json.dumps(state_path)}

if "--version" in sys.argv:
    print(f"opencode {{VERSION}}", flush=True)
    sys.exit(0)

if "serve" not in sys.argv:
    sys.exit(2)

host = "127.0.0.1"
port = 0
for a in sys.argv:
    if a.startswith("--hostname="):
        host = a.split("=", 1)[1]
    elif a.startswith("--port="):
        port = int(a.split("=", 1)[1])

def log_event(entry):
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\\n")

def load_state():
    if not os.path.exists(STATE_PATH):
        return {{"sessions": {{}}, "seq": 0}}
    with open(STATE_PATH, "r", encoding="utf-8") as f:
        return json.load(f)

def save_state(st):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(st, f)

lock = threading.Lock()
sse_clients = []
mcps = {{}}
pending_perms = {{}}
pending_questions = {{}}
aborted_sessions = set()
held_steer_sessions = {{}}
busy_sessions = set()

def emit(ev):
    data = f"data: {{json.dumps(ev)}}\\n\\n".encode("utf-8")
    with lock:
        for q in list(sse_clients):
            q.put(data)

def mcp_call(mcp_cfg, rpc_obj):
    req = urllib.request.Request(
        mcp_cfg["url"],
        data=json.dumps(rpc_obj).encode("utf-8"),
        headers={{**mcp_cfg.get("headers", {{}}), "Content-Type": "application/json"}},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, (json.loads(raw) if raw else {{}})

def run_turn(sid, body, cwd):
    parts = body.get("parts") or []
    text = "\\n".join(p.get("text", "") for p in parts if p.get("type") == "text")
    file_parts = [p for p in parts if p.get("type") == "file"]
    msg_id = body.get("messageID") or f"msg-u-{{int(time.time()*1000)}}"
    busy_sessions.add(sid)
    log_event({{
        "kind": "v1_prompt",
        "sessionID": sid,
        "cwd": cwd,
        "model": body.get("model"),
        "variant": body.get("variant"),
        "agent": body.get("agent"),
        "text": text,
        "file_count": len(file_parts),
        "files": file_parts,
        "env_iso": os.environ.get("OPENCODE_DISABLE_PROJECT_CONFIG", ""),
    }})
    emit({{"type": "session.status", "properties": {{"sessionID": sid, "status": {{"type": "busy"}}}}}})
    emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": msg_id, "sessionID": sid, "role": "user", "time": {{"created": int(time.time()*1000)}}}}}}}})
    asst_id = f"asst-{{sid}}-{{int(time.time()*1000000)}}"
    part_id = f"part-{{asst_id}}"
    emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": int(time.time()*1000)}}}}}}}})

    # Scenario: active steering on OpenCode 1.x (held turn accepting live steers)
    if "HOLD_FOR_V1_STEER" in text:
        st_state = {{"steers": [], "done": threading.Event()}}
        with lock:
            held_steer_sessions[sid] = st_state
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": ""}}}}}})
        emit({{"type": "message.part.delta", "properties": {{"sessionID": sid, "messageID": asst_id, "partID": part_id, "field": "text", "delta": "Steer base ready..."}}}})
        st_state["done"].wait(timeout=15)
        with lock:
            held_steer_sessions.pop(sid, None)
            steers = list(st_state["steers"])
        for idx, st_item in enumerate(steers):
            s_mid = st_item["messageID"]
            s_txt = st_item["text"]
            s_asst = f"asst-steer-{{sid}}-{{idx}}-{{int(time.time()*1000000)}}"
            s_part = f"part-{{s_asst}}"
            emit({{"type": "session.status", "properties": {{"sessionID": sid, "status": {{"type": "busy"}}}}}})
            emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": s_mid, "sessionID": sid, "role": "user", "time": {{"created": int(time.time()*1000)}}}}}}}})
            emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": s_asst, "sessionID": sid, "role": "assistant", "parentID": s_mid, "time": {{"created": int(time.time()*1000)}}}}}}}})
            reply = f"Steered v1 reply: {{s_txt}}"
            emit({{"type": "message.part.updated", "properties": {{"part": {{"id": s_part, "sessionID": sid, "messageID": s_asst, "type": "text", "text": reply, "time": {{"start": 1, "end": 2}}}}}}}})
            emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": s_asst, "sessionID": sid, "role": "assistant", "parentID": s_mid, "time": {{"created": 1, "completed": 2}}}}}}}})
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"step-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "step-finish", "tokens": {{"input": 1100, "output": 90, "reasoning": 10, "cache": {{"read": 100, "write": 0}}}}}}}}}})
        emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": 1, "completed": 2}}}}}}}})
        busy_sessions.discard(sid)
        emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})
        return

    # Scenario: interruptible held turn
    if "HOLD_AND_INTERRUPT" in text:
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": ""}}}}}})
        emit({{"type": "message.part.delta", "properties": {{"sessionID": sid, "messageID": asst_id, "partID": part_id, "field": "text", "delta": "Working on hold..."}}}})
        for _ in range(100):
            if sid in aborted_sessions:
                aborted_sessions.discard(sid)
                busy_sessions.discard(sid)
                emit({{"type": "session.error", "properties": {{"sessionID": sid, "error": {{"name": "MessageAbortedError", "message": "Aborted"}}}}}})
                return
            time.sleep(0.05)
        busy_sessions.discard(sid)
        emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})
        return

    # Scenario: permission + question in main chat
    if "ASK_PERM_AND_QUESTION" in text:
        ev_perm = threading.Event()
        pending_perms["perm-main-1"] = {{"event": ev_perm, "reply": None}}
        emit({{"type": "permission.asked", "properties": {{
            "id": "perm-main-1",
            "sessionID": sid,
            "permission": "bash",
            "patterns": ["echo opencode-approved"],
            "metadata": {{"command": "echo opencode-approved"}}
        }}}})
        ev_perm.wait(timeout=15)
        perm_reply = pending_perms.pop("perm-main-1", {{}}).get("reply")

        ev_q = threading.Event()
        pending_questions["q-main-1"] = {{"event": ev_q, "answers": None}}
        emit({{"type": "question.asked", "properties": {{
            "id": "q-main-1",
            "sessionID": sid,
            "questions": [{{
                "header": "Target",
                "question": "Which target?",
                "options": [{{"label": "Alpha", "description": "First"}}, {{"label": "Beta", "description": "Second"}}],
                "multiple": False,
                "custom": True
            }}]
        }}}})
        ev_q.wait(timeout=15)
        q_ans = pending_questions.pop("q-main-1", {{}}).get("answers")
        log_event({{"kind": "v1_decisions", "perm": perm_reply, "question": q_ans}})
        reply_txt = f"Approved={{perm_reply.get('reply') if perm_reply else 'none'}} Answer={{q_ans}}"
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": reply_txt, "time": {{"start": 1, "end": 2}}}}}}}})
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"step-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "step-finish", "tokens": {{"input": 1200, "output": 80, "reasoning": 20, "cache": {{"read": 200, "write": 50}}}}}}}}}})
        emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": 1, "completed": 2}}}}}}}})
        emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})
        return

    # Scenario: MCP delegation from main chat
    if "DELEGATE_OPENCODE_WORKER" in text:
        mcp_cfg = next(iter(mcps.values()), None)
        assert mcp_cfg is not None, "Expected MCP server registered"
        _, proj_res = mcp_call(mcp_cfg, {{"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {{"name": "tot_projects", "arguments": {{}}}}}})
        projs = json.loads(proj_res["result"]["content"][0]["text"])["projects"]
        proj_id = projs[0]["projectId"]
        _, launch_res = mcp_call(mcp_cfg, {{"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": {{
            "name": "worker_t3_thread_launch",
            "arguments": {{
                "projectId": proj_id,
                "title": "OpenCode Worktree Task",
                "task": "WORKER_EDIT_TEST: write created.txt in worktree",
                "clientRequestId": "oc-delegate-1",
                "isolation": "worktree",
                "readOnly": False,
                "target": {{"providerInstanceId": "opencode", "model": "openai/gpt-5.4-oc", "options": {{"variant": "high"}}}}
            }}
        }}}})
        log_event({{"kind": "v1_delegate", "launch": launch_res}})
        launch_txt = launch_res["result"]["content"][0]["text"]
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": f"Delegated: {{launch_txt}}", "time": {{"start": 1, "end": 2}}}}}}}})
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"step-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "step-finish", "tokens": {{"input": 900, "output": 100, "reasoning": 10, "cache": {{"read": 100, "write": 0}}}}}}}}}})
        emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": 1, "completed": 2}}}}}}}})
        emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})
        return

    # Scenario: isolated worktree worker with out-of-scope permission rejection + valid file approval
    if "WORKER_EDIT_TEST" in text:
        # 1. Try out-of-scope traversal path -> host must reject immediately!
        ev_bad = threading.Event()
        pending_perms["perm-bad-path"] = {{"event": ev_bad, "reply": None}}
        emit({{"type": "permission.asked", "properties": {{
            "id": "perm-bad-path",
            "sessionID": sid,
            "permission": "edit",
            "patterns": ["../escape.txt"],
            "metadata": {{"filepath": "../escape.txt"}}
        }}}})
        ev_bad.wait(timeout=10)
        bad_reply = pending_perms.pop("perm-bad-path", {{}}).get("reply")

        # 2. Valid worktree file -> user approves via /api/worker-permission/answer
        ev_good = threading.Event()
        pending_perms["perm-good-file"] = {{"event": ev_good, "reply": None}}
        emit({{"type": "permission.asked", "properties": {{
            "id": "perm-good-file",
            "sessionID": sid,
            "permission": "edit",
            "patterns": ["created.txt"],
            "metadata": {{"filepath": "created.txt"}}
        }}}})
        ev_good.wait(timeout=15)
        good_reply = pending_perms.pop("perm-good-file", {{}}).get("reply")
        log_event({{"kind": "v1_worker_perms", "bad": bad_reply, "good": good_reply, "cwd": cwd}})
        if good_reply and good_reply.get("reply") == "once":
            with open(os.path.join(cwd, "created.txt"), "w", encoding="utf-8") as wf:
                wf.write("opencode-worktree-content\\n")
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"tool-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "tool", "callID": "call-w-1", "tool": "write", "state": {{"status": "completed", "input": {{"filePath": "created.txt"}}, "output": "ok", "metadata": {{"diff": "+opencode-worktree-content"}}, "time": {{"start": 1, "end": 2}}}}}}}}}})
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": "Worker wrote created.txt", "time": {{"start": 1, "end": 2}}}}}}}})
        emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"step-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "step-finish", "tokens": {{"input": 500, "output": 60, "reasoning": 5, "cache": {{"read": 50, "write": 10}}}}}}}}}})
        emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": 1, "completed": 2}}}}}}}})
        emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})
        return

    # Default streaming reply
    emit({{"type": "message.part.updated", "properties": {{"part": {{"id": part_id, "sessionID": sid, "messageID": asst_id, "type": "text", "text": ""}}}}}})
    emit({{"type": "message.part.delta", "properties": {{"sessionID": sid, "messageID": asst_id, "partID": part_id, "field": "text", "delta": "OpenCode v1: "}}}})
    emit({{"type": "message.part.delta", "properties": {{"sessionID": sid, "messageID": asst_id, "partID": part_id, "field": "text", "delta": f"echo({{text[:60]}}) files={{len(file_parts)}}"}}}})
    emit({{"type": "message.part.updated", "properties": {{"part": {{"id": f"step-{{asst_id}}", "sessionID": sid, "messageID": asst_id, "type": "step-finish", "tokens": {{"input": 1500, "output": 120, "reasoning": 30, "cache": {{"read": 300, "write": 50}}}}}}}}}})
    emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": asst_id, "sessionID": sid, "role": "assistant", "parentID": msg_id, "time": {{"created": 1, "completed": 2}}}}}}}})
    emit({{"type": "session.idle", "properties": {{"sessionID": sid}}}})

class ThreadedHTTP(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def _send_json(self, status, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
    def _read_json(self):
        ln = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(ln) if ln > 0 else b""
        return json.loads(raw.decode("utf-8")) if raw else {{}}
    def _dir(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if "directory" in qs and qs["directory"]:
            return qs["directory"][0]
        hdr = self.headers.get("x-opencode-directory", "")
        return urllib.parse.unquote(hdr) if hdr else os.getcwd()
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path == "/global/health":
            return self._send_json(200, {{"healthy": True, "version": VERSION}})
        if path == "/provider":
            return self._send_json(200, {{
                "connected": ["anthropic", "openai"],
                "all": [
                    {{"id": "anthropic", "name": "Anthropic", "models": {{
                        "claude-sonnet-4-6": {{"id": "claude-sonnet-4-6", "name": "Claude Sonnet 4.6", "limit": {{"context": 200000}}, "variants": {{"low": {{}}, "medium": {{}}, "high": {{}}}}}}
                    }}}},
                    {{"id": "openai", "name": "OpenAI", "models": {{
                        "gpt-5.4-oc": {{"id": "gpt-5.4-oc", "name": "GPT-5.4 OpenCode", "limit": {{"context": 256000}}, "variants": {{"medium": {{}}, "high": {{}}}}}}
                    }}}}
                ]
            }})
        if path == "/agent":
            return self._send_json(200, [
                {{"name": "build", "mode": "primary", "hidden": False}},
                {{"name": "plan", "mode": "all", "hidden": False}}
            ])
        if path == "/event":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            q = queue.Queue()
            with lock:
                sse_clients.append(q)
            try:
                self.wfile.write(b'data: {{"type":"server.connected","properties":{{}}}}\\n\\n')
                self.wfile.flush()
                while True:
                    try:
                        chunk = q.get(timeout=0.5)
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": heartbeat\\n\\n")
                        self.wfile.flush()
            except Exception:
                pass
            finally:
                with lock:
                    if q in sse_clients:
                        sse_clients.remove(q)
            return
        if path == "/session/status":
            with lock:
                statuses = {{s: {{"type": "busy"}} for s in busy_sessions}}
            return self._send_json(200, statuses)
        if path.startswith("/session/"):
            sid = urllib.parse.unquote(path.split("/session/", 1)[1])
            with lock:
                st = load_state()
                s = st["sessions"].get(sid)
            if not s:
                return self._send_json(404, {{"error": "not found"}})
            log_event({{"kind": "v1_session_get", "sessionID": sid}})
            return self._send_json(200, s)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", "15")
        self.end_headers()
        self.wfile.write(b"<!doctype html>")
    def do_PATCH(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path == "/session/status":
            with lock:
                statuses = {{s: {{"type": "busy"}} for s in busy_sessions}}
            return self._send_json(200, statuses)
        if path.startswith("/session/"):
            sid = urllib.parse.unquote(path.split("/session/", 1)[1])
            body = self._read_json()
            with lock:
                st = load_state()
                s = st["sessions"].get(sid)
                if not s:
                    return self._send_json(404, {{"error": "not found"}})
                s["permission"] = body.get("permission", s.get("permission", []))
                save_state(st)
            log_event({{"kind": "v1_session_patch", "sessionID": sid, "permission": body.get("permission")}})
            return self._send_json(200, s)
        return self._send_json(404, {{"error": "not found"}})
    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json()
        if path == "/mcp":
            name = body.get("name", "")
            cfg = body.get("config") or {{}}
            mcps[name] = cfg
            # Probe Blood's loopback MCP server right during POST /mcp (tests zero-deadlock!)
            st1, r1 = mcp_call(cfg, {{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {{}}}})
            st2, r2 = mcp_call(cfg, {{"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {{}}}})
            log_event({{"kind": "v1_mcp_add", "name": name, "init_status": st1, "tools": [t["name"] for t in r2.get("result", {{}}).get("tools", [])]}})
            return self._send_json(200, {{"status": "connected"}})
        if path == "/session":
            with lock:
                st = load_state()
                st["seq"] += 1
                sid = f"oc1-sess-{{st['seq']}}"
                rec = {{"id": sid, "permission": body.get("permission", []), "time": {{"created": int(time.time()*1000), "updated": int(time.time()*1000)}}}}
                st["sessions"][sid] = rec
                save_state(st)
            log_event({{"kind": "v1_session_create", "sessionID": sid, "permission": body.get("permission")}})
            return self._send_json(200, rec)
        if path.startswith("/session/") and path.endswith("/prompt_async"):
            sid = urllib.parse.unquote(path[len("/session/"):-len("/prompt_async")])
            cwd = self._dir()
            with lock:
                held = held_steer_sessions.get(sid)
            if held is not None:
                parts = body.get("parts") or []
                st_text = "\\n".join(p.get("text", "") for p in parts if p.get("type") == "text")
                st_mid = body.get("messageID") or f"msg-st-{{int(time.time()*1000)}}"
                if "REJECT_V1_STEER" in st_text:
                    log_event({{"kind": "v1_steer_rejected", "sessionID": sid, "messageID": st_mid, "text": st_text}})
                    held["done"].set()
                    return self._send_json(409, {{"error": "steer rejected by fixture"}})
                log_event({{"kind": "v1_steer", "sessionID": sid, "messageID": st_mid, "text": st_text, "model": body.get("model")}})
                with lock:
                    held["steers"].append({{"messageID": st_mid, "text": st_text}})
                emit({{"type": "message.updated", "properties": {{"sessionID": sid, "info": {{"id": st_mid, "sessionID": sid, "role": "user", "time": {{"created": int(time.time()*1000)}}}}}}}})
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            threading.Thread(target=run_turn, args=(sid, body, cwd), daemon=True).start()
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path.startswith("/session/") and path.endswith("/abort"):
            sid = urllib.parse.unquote(path[len("/session/"):-len("/abort")])
            aborted_sessions.add(sid)
            log_event({{"kind": "v1_abort", "sessionID": sid}})
            return self._send_json(200, {{"aborted": True}})
        if path.startswith("/permission/") and path.endswith("/reply"):
            rid = urllib.parse.unquote(path[len("/permission/"):-len("/reply")])
            entry = pending_perms.get(rid)
            if entry:
                entry["reply"] = body
                entry["event"].set()
            emit({{"type": "permission.replied", "properties": {{"requestID": rid, "reply": body.get("reply")}}}})
            return self._send_json(200, {{"ok": True}})
        if path.startswith("/question/") and path.endswith("/reply"):
            rid = urllib.parse.unquote(path[len("/question/"):-len("/reply")])
            entry = pending_questions.get(rid)
            if entry:
                entry["answers"] = body.get("answers")
                entry["event"].set()
            emit({{"type": "question.replied", "properties": {{"requestID": rid}}}})
            return self._send_json(200, {{"ok": True}})
        if path.startswith("/question/") and path.endswith("/reject"):
            rid = urllib.parse.unquote(path[len("/question/"):-len("/reject")])
            entry = pending_questions.get(rid)
            if entry:
                entry["answers"] = []
                entry["event"].set()
            emit({{"type": "question.rejected", "properties": {{"requestID": rid}}}})
            return self._send_json(200, {{"ok": True}})
        return self._send_json(404, {{"error": "not found"}})

srv = ThreadedHTTP((host, port), Handler)
print(f"opencode server listening on http://{{host}}:{{srv.server_port}}", flush=True)
srv.serve_forever()
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(path, 0o755)


class FakeOpenCodeV2Server:
    """In-process offline OpenCode 2.x HTTP+SSE server protected by UTF-8 Basic auth."""

    def __init__(self, password: str):
        self.password = password
        self.expected_auth = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")
        self.lock = threading.Lock()
        self.sse_clients: list[queue.Queue[bytes]] = []
        self.sessions: dict[str, dict] = {}
        self.seq = 0
        self.events_log: list[dict] = []
        self.pending_forms: dict[str, dict] = {}
        self.held_steer_sessions: dict[str, dict] = {}
        self.srv = None

    def emit(self, ev: dict) -> None:
        raw = f"data: {json.dumps(ev)}\n\n".encode("utf-8")
        with self.lock:
            for q in list(self.sse_clients):
                q.put(raw)

    def start(self) -> str:
        parent = self

        class ThreadedHTTP(socketserver.ThreadingMixIn, http.server.HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            def log_message(self, *a): pass
            def _send_json(self, status, obj):
                raw = json.dumps(obj).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            def _read_json(self):
                ln = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(ln) if ln > 0 else b""
                return json.loads(raw.decode("utf-8")) if raw else {}
            def _check_auth(self):
                if self.headers.get("Authorization") != parent.expected_auth:
                    self._send_json(401, {"_tag": "UnauthorizedError", "message": "Authentication required"})
                    return False
                return True
            def do_GET(self):
                if not self._check_auth():
                    return
                path = urllib.parse.urlparse(self.path).path
                if path == "/api/info":
                    return self._send_json(200, {"version": "2.0.18", "pid": os.getpid()})
                if path == "/api/model":
                    return self._send_json(200, {"data": [
                        {"providerID": "zen", "id": "step-5-preview", "name": "Step 5 Preview", "limit": {"context": 256000}, "variants": [{"id": "medium"}, {"id": "high"}]}
                    ]})
                if path == "/api/provider":
                    return self._send_json(200, {"data": [{"id": "zen", "name": "OpenCode Zen"}]})
                if path == "/api/event":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    q: queue.Queue[bytes] = queue.Queue()
                    with parent.lock:
                        parent.sse_clients.append(q)
                    try:
                        self.wfile.write(b": ready\n\n")
                        self.wfile.flush()
                        while True:
                            try:
                                chunk = q.get(timeout=0.5)
                                self.wfile.write(chunk)
                                self.wfile.flush()
                            except queue.Empty:
                                self.wfile.write(b": heartbeat\n\n")
                                self.wfile.flush()
                    except Exception:
                        pass
                    finally:
                        with parent.lock:
                            if q in parent.sse_clients:
                                parent.sse_clients.remove(q)
                    return
                if path.startswith("/api/session/"):
                    sid = urllib.parse.unquote(path[len("/api/session/"):])
                    s = parent.sessions.get(sid)
                    if not s:
                        return self._send_json(404, {"error": "not found"})
                    parent.events_log.append({"kind": "v2_session_get", "sessionID": sid})
                    return self._send_json(200, s)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", "15")
                self.end_headers()
                self.wfile.write(b"<!doctype html>")
            def do_PATCH(self):
                if not self._check_auth():
                    return
                path = urllib.parse.urlparse(self.path).path
                body = self._read_json()
                if path.startswith("/api/session/"):
                    sid = urllib.parse.unquote(path[len("/api/session/"):])
                    s = parent.sessions.get(sid)
                    if not s:
                        return self._send_json(404, {"error": "not found"})
                    s["permissions"] = body.get("permissions", s.get("permissions", []))
                    return self._send_json(200, s)
                return self._send_json(404, {"error": "not found"})
            def do_DELETE(self):
                if not self._check_auth():
                    return
                path = urllib.parse.urlparse(self.path).path
                if "/inbox/" in path and path.startswith("/api/session/"):
                    rest = path[len("/api/session/"):]
                    sid_raw, inbox_raw = rest.split("/inbox/", 1)
                    sid = urllib.parse.unquote(sid_raw)
                    inbox_id = urllib.parse.unquote(inbox_raw)
                    parent.events_log.append({"kind": "v2_inbox_cancel", "sessionID": sid, "inboxID": inbox_id})
                    parent.emit({"type": "session.inbox.cancelled", "data": {"sessionID": sid, "inboxID": inbox_id}})
                    self.send_response(204)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                return self._send_json(404, {"error": "not found"})
            def do_POST(self):
                if not self._check_auth():
                    return
                path = urllib.parse.urlparse(self.path).path
                body = self._read_json()
                if path == "/api/session":
                    with parent.lock:
                        parent.seq += 1
                        sid = f"oc2-sess-{parent.seq}"
                        rec = {"id": sid, "location": body.get("location", {}), "model": body.get("model"), "agent": "build", "permissions": body.get("permissions", [])}
                        parent.sessions[sid] = rec
                    parent.events_log.append({"kind": "v2_session_create", "sessionID": sid, "model": body.get("model")})
                    return self._send_json(200, rec)
                if path.startswith("/api/session/") and path.endswith("/agent"):
                    return self._send_json(200, {"ok": True})
                if path.startswith("/api/session/") and path.endswith("/model"):
                    sid = urllib.parse.unquote(path[len("/api/session/"):-len("/model")])
                    parent.events_log.append({"kind": "v2_model_switch", "sessionID": sid, "model": body.get("model")})
                    return self._send_json(200, {"ok": True})
                if path.startswith("/api/session/") and path.endswith("/interrupt"):
                    sid = urllib.parse.unquote(path[len("/api/session/"):-len("/interrupt")])
                    with parent.lock:
                        held = parent.held_steer_sessions.get(sid)
                    parent.events_log.append({"kind": "v2_interrupt", "sessionID": sid, "held_between": bool(held and held.get("between"))})
                    if held and held.get("between"):
                        # Simulate OpenCode 2 between-executions interrupt returning interrupted=false
                        return self._send_json(200, {"interrupted": False})
                    parent.emit({"type": "session.execution.interrupted", "data": {"sessionID": sid}})
                    return self._send_json(200, {"interrupted": True})
                if path.startswith("/api/session/") and path.endswith("/prompt"):
                    sid = urllib.parse.unquote(path[len("/api/session/"):-len("/prompt")])
                    if body.get("delivery") == "steer":
                        inbox_id = body.get("id", "")
                        st_txt = body.get("text", "")
                        parent.events_log.append({"kind": "v2_steer", "sessionID": sid, "id": inbox_id, "text": st_txt, "delivery": body.get("delivery")})
                        with parent.lock:
                            held = parent.held_steer_sessions.get(sid)
                        if held is not None:
                            held["inbox_id"] = inbox_id
                            held["steer_text"] = st_txt
                            held["steer_event"].set()
                        self.send_response(204)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    parent.events_log.append({"kind": "v2_prompt", "sessionID": sid, "text": body.get("text", "")})
                    def _run():
                        parent.emit({"type": "session.execution.started", "data": {"sessionID": sid}})
                        txt = body.get("text", "")
                        if "V2_HOLD_FOR_STEER" in txt:
                            ev = threading.Event()
                            st_state = {"steer_event": ev, "inbox_id": "", "steer_text": "", "between": False}
                            with parent.lock:
                                parent.held_steer_sessions[sid] = st_state
                            mid1 = f"v2-asst-{int(time.time()*1000000)}"
                            parent.emit({"type": "session.text.delta", "data": {"sessionID": sid, "assistantMessageID": mid1, "ordinal": 0, "delta": "V2 waiting for steer..."}})
                            ev.wait(timeout=15)
                            inbox_id = st_state["inbox_id"]
                            st_txt = st_state["steer_text"]
                            # First execution ends BEFORE steer is delivered -> Blood must hold turn end!
                            parent.emit({"type": "session.execution.succeeded", "data": {"sessionID": sid}})
                            time.sleep(0.15)
                            # Now steer is delivered and starts follow-up execution on the same turn
                            parent.emit({"type": "session.inbox.delivered", "data": {"sessionID": sid, "inboxID": inbox_id}})
                            parent.emit({"type": "session.execution.started", "data": {"sessionID": sid}})
                            mid2 = f"v2-steer-{int(time.time()*1000000)}"
                            reply2 = f"V2 steered reply: {st_txt}"
                            parent.emit({"type": "session.text.delta", "data": {"sessionID": sid, "assistantMessageID": mid2, "ordinal": 0, "delta": reply2}})
                            parent.emit({"type": "session.text.ended", "data": {"sessionID": sid, "assistantMessageID": mid2, "ordinal": 0, "text": reply2}})
                            parent.emit({"type": "session.step.ended", "data": {"sessionID": sid, "id": f"st-{mid2}", "tokens": {"input": 900, "output": 110, "reasoning": 10, "cache": {"read": 100, "write": 0}}}})
                            with parent.lock:
                                parent.held_steer_sessions.pop(sid, None)
                            parent.emit({"type": "session.execution.succeeded", "data": {"sessionID": sid}})
                            return
                        if "V2_HOLD_STEER_INTERRUPT" in txt:
                            ev = threading.Event()
                            st_state = {"steer_event": ev, "inbox_id": "", "steer_text": "", "between": False}
                            with parent.lock:
                                parent.held_steer_sessions[sid] = st_state
                            mid1 = f"v2-asst-int-{int(time.time()*1000000)}"
                            parent.emit({"type": "session.text.delta", "data": {"sessionID": sid, "assistantMessageID": mid1, "ordinal": 0, "delta": "V2 waiting for steer-interrupt..."}})
                            ev.wait(timeout=15)
                            # Execution 1 ends while steer stays undelivered in inbox -> between executions
                            st_state["between"] = True
                            parent.emit({"type": "session.execution.succeeded", "data": {"sessionID": sid}})
                            return
                        ans_val = ""
                        if "V2_ASK_FORM" in txt:
                            ev = threading.Event()
                            parent.pending_forms["form-v2-1"] = {"event": ev, "answers": None}
                            parent.emit({"type": "form.created", "data": {
                                "sessionID": sid,
                                "form": {
                                    "id": "form-v2-1",
                                    "fields": [{
                                        "key": "scope",
                                        "type": "string",
                                        "title": "Scope",
                                        "description": "Select scope",
                                        "options": [{"value": "local", "label": "Local"}, {"value": "branch", "label": "Branch"}],
                                        "custom": True
                                    }]
                                }
                            }})
                            ev.wait(timeout=15)
                            ans_val = str(parent.pending_forms.pop("form-v2-1", {}).get("answers"))
                        mid = f"v2-asst-{int(time.time()*1000000)}"
                        reply = f"OpenCode v2 project reply: {txt[:40]} form={ans_val}"
                        parent.emit({"type": "session.text.delta", "data": {"sessionID": sid, "assistantMessageID": mid, "ordinal": 0, "delta": reply}})
                        parent.emit({"type": "session.text.ended", "data": {"sessionID": sid, "assistantMessageID": mid, "ordinal": 0, "text": reply}})
                        parent.emit({"type": "session.step.ended", "data": {"sessionID": sid, "id": f"st-{mid}", "tokens": {"input": 800, "output": 90, "reasoning": 15, "cache": {"read": 100, "write": 20}}}})
                        parent.emit({"type": "session.execution.succeeded", "data": {"sessionID": sid}})
                    threading.Thread(target=_run, daemon=True).start()
                    self.send_response(204)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if "/form/" in path and path.endswith("/reply"):
                    fid = urllib.parse.unquote(path.split("/form/", 1)[1][:-len("/reply")])
                    entry = parent.pending_forms.get(fid)
                    if entry:
                        entry["answers"] = body.get("answers")
                        entry["event"].set()
                    parent.emit({"type": "form.replied", "data": {"id": fid, "sessionID": path.split("/api/session/", 1)[1].split("/", 1)[0]}})
                    return self._send_json(200, {"ok": True})
                return self._send_json(404, {"error": "not found"})

        self.srv = ThreadedHTTP(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self.srv.server_port}"

    def stop(self) -> None:
        if self.srv:
            self.srv.shutdown()
            self.srv.server_close()


def http_req(base: str, path: str, method: str = "GET", body=None, headers: dict | None = None):
    hdrs = {"Origin": base, "X-Tot-Request": "1"}
    if headers:
        hdrs.update(headers)
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
        else:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(f"{base}{path}", data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else None), dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return e.code, parsed, dict(e.headers)


def wait_until(fn, timeout=20.0, interval=0.1, desc="condition"):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"Timed out waiting for {desc}; last={last!r}")


def start_host(binary: str, workdir: str, env_extra: dict[str, str]):
    env = os.environ.copy()
    env.update(env_extra)
    proc = subprocess.Popen(
        [binary],
        cwd=workdir,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    origin = proc.stdout.readline().strip()
    assert origin.startswith("http://127.0.0.1:"), f"Host failed to start: origin={origin!r} stderr={proc.stderr.read()}"
    return proc, origin


def stop_host(proc):
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def main():
    if len(sys.argv) != 2:
        print("Usage: opencode_fixture.py /abs/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    host_bin = os.path.abspath(sys.argv[1])
    assert os.path.isfile(host_bin) and os.access(host_bin, os.X_OK)

    with tempfile.TemporaryDirectory(prefix="tot-opencode-e2e-") as td:
        host_dir = os.path.join(td, "host")
        repo_dir = os.path.join(td, "repo")
        os.makedirs(host_dir)
        os.makedirs(repo_dir)
        subprocess.run(["/usr/bin/git", "init", "-b", "main"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["/usr/bin/git", "config", "user.email", "test@example.invalid"], cwd=repo_dir, check=True)
        subprocess.run(["/usr/bin/git", "config", "user.name", "Test"], cwd=repo_dir, check=True)
        with open(os.path.join(repo_dir, "README.md"), "w", encoding="utf-8") as f:
            f.write("# OpenCode Fixture Repo\n")
        subprocess.run(["/usr/bin/git", "add", "."], cwd=repo_dir, check=True)
        subprocess.run(["/usr/bin/git", "commit", "-m", "init"], cwd=repo_dir, check=True, stdout=subprocess.DEVNULL)

        codex_bin = os.path.join(td, "fake-codex")
        oc_bin = os.path.join(td, "fake-opencode")
        oc_old_bin = os.path.join(td, "fake-opencode-old")
        oc_log = os.path.join(td, "oc-v1.log")
        oc_state = os.path.join(td, "oc-v1-state.json")
        make_fake_codex(codex_bin)
        make_fake_opencode_v1(oc_bin, oc_log, oc_state, version="1.18.32")
        make_fake_opencode_v1(oc_old_bin, os.path.join(td, "old.log"), os.path.join(td, "old.json"), version="1.14.18")

        v2_pw = "päss€word"
        v2_srv = FakeOpenCodeV2Server(v2_pw)
        v2_url = v2_srv.start()

        env_extra = {
            "TOT_BLOOD_CODEX": codex_bin,
            "TOT_BLOOD_OPENCODE": oc_bin,
        }
        proc, base = start_host(host_bin, host_dir, env_extra)
        try:
            # 1. Seed an external run-usage receipt & verify it stays untouched throughout
            host_db_path = os.path.join(host_dir, "tot-dev.sqlite")
            exec_db_path = os.path.join(host_dir, "tot-dev.execution.sqlite")
            conn = sqlite3.connect(host_db_path)
            ext_usage_key = "run-usage:" + hashlib.sha256(b"ext-env:ext-thread:ext-run").hexdigest()
            ext_usage_val = json.dumps({"environmentId": "ext-env", "threadId": "ext-thread", "runId": "ext-run", "inputTokens": 42, "outputTokens": 7})
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (ext_usage_key, ext_usage_val))
            conn.commit()
            conn.close()
            econn = sqlite3.connect(exec_db_path)
            env_id = econn.execute("SELECT id FROM tot_environment").fetchone()[0]
            econn.close()

            # 2. Providers inventory & scope/auth matrix
            st, view, hdrs = http_req(base, "/api/providers")
            assert st == 200, (st, view)
            instance_id = hdrs.get("X-Tot-Instance") or hdrs.get("x-tot-instance")
            assert instance_id
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"], view["drivers"]
            by_id = {p["instanceId"]: p for p in view["providers"]}
            assert by_id["opencode"]["status"] == "ready", by_id["opencode"]
            assert by_id["opencode"]["version"] == "1.18.32"
            assert by_id["opencode"]["auth"] == "authenticated"
            assert by_id["opencode"]["authLabel"] == "OpenCode"
            assert by_id["codex"]["status"] == "ready"

            # Create paired read-only and partial settings:write devices to verify scope gates
            st, inv_read, _ = http_req(base, "/api/machines/invite", "POST", {"origin": base, "access": "read"})
            assert st in (200, 201), (st, inv_read)
            st, ex_read, _ = http_req(base, "/pairing/exchange", "POST", {"code": inv_read["code"], "deviceLabel": "Reader"}, headers={"X-Tot-Instance": instance_id})
            assert st in (200, 201), (st, ex_read)
            read_hdrs = {"Authorization": f"Bearer {ex_read['accessToken']}", "X-Tot-Instance": instance_id}

            # Seed a partial-scope device with only read + settings:write (no host-control)
            partial_token = secrets.token_urlsafe(32)[:43]
            while len(partial_token) < 43:
                partial_token += "A"
            partial_hash = hashlib.sha256(partial_token.encode()).hexdigest()
            conn = sqlite3.connect(host_db_path)
            devs_row = conn.execute("SELECT value FROM settings WHERE key='pairing:devices'").fetchone()
            devices = json.loads(devs_row[0]) if devs_row else []
            devices.append({
                "deviceId": "dev-oc-settings-only",
                "invitationId": None,
                "instanceId": instance_id,
                "endpoint": base,
                "origin": base,
                "label": "SettingsOnly",
                "deviceLabel": "SettingsOnly",
                "scopes": ["read", "settings:write"],
                "createdAt": int(time.time() * 1000) - 1000,
                "expiresAt": None,
                "revokedAt": None,
                "tokenHash": partial_hash,
            })
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('pairing:devices', ?)", (json.dumps(devices),))
            conn.commit()
            conn.close()
            sw_hdrs = {"Authorization": f"Bearer {partial_token}", "X-Tot-Instance": instance_id}

            # Read-only can GET /api/providers, cannot create/settings
            assert http_req(base, "/api/providers", "GET", headers=read_hdrs)[0] == 200
            assert http_req(base, "/api/providers/create", "POST", {"instanceId": "oc-r", "driver": "opencode"}, headers=read_hdrs)[0] == 403
            # settings:write without host-control gets 403 on serverUrl/serverPassword/create
            assert http_req(base, "/api/providers/create", "POST", {"instanceId": "oc-sw", "driver": "opencode"}, headers=sw_hdrs)[0] == 403
            assert http_req(base, "/api/providers/settings", "POST", {"instanceId": "opencode", "serverUrl": v2_url}, headers=sw_hdrs)[0] == 403
            # Wrong instance header -> 401
            assert http_req(base, "/api/providers", "GET", headers={"Authorization": f"Bearer {ex_read['accessToken']}", "X-Tot-Instance": "wrong-inst"})[0] == 401
            # Revoke reader -> 401
            assert http_req(base, "/api/machines/revoke", "POST", {"deviceId": ex_read["deviceId"]})[0] == 200
            assert http_req(base, "/api/providers", "GET", headers=read_hdrs)[0] == 401

            # 3. Create custom opencode-v2 pointing at external v2 server + verify password redaction
            st, created, _ = http_req(base, "/api/providers/create", "POST", {
                "instanceId": "opencode-v2", "driver": "opencode", "displayName": "OpenCode V2"
            })
            assert st == 200, (st, created)
            # Wrong password fails cleanly without leaking password
            st, bad_cfg, _ = http_req(base, "/api/providers/settings", "POST", {
                "instanceId": "opencode-v2", "serverUrl": v2_url, "serverPassword": "bad-secret-pw"
            })
            assert st == 200, (st, bad_cfg)
            assert "bad-secret-pw" not in json.dumps(bad_cfg)
            oc2_row = next(p for p in bad_cfg["providers"] if p["instanceId"] == "opencode-v2")
            assert oc2_row["status"] == "error", oc2_row
            # Correct UTF-8 password probes v2.0.18 ready and never leaks password
            st, good_cfg, _ = http_req(base, "/api/providers/settings", "POST", {
                "instanceId": "opencode-v2", "serverUrl": v2_url, "serverPassword": v2_pw
            })
            assert st == 200, (st, good_cfg)
            assert v2_pw not in json.dumps(good_cfg)
            oc2_row = next(p for p in good_cfg["providers"] if p["instanceId"] == "opencode-v2")
            assert oc2_row["status"] == "ready" and oc2_row["version"] == "2.0.18", oc2_row

            # Plaintext non-loopback serverUrls must be rejected offline (400) before saving or probing
            for bad_url in ("http://192.168.1.50:4096", "http://10.0.0.1:4096", "http://0.0.0.0:4096", "https://127.0.0.1:4096"):
                st_bad_u, bad_u_res, _ = http_req(base, "/api/providers/settings", "POST", {
                    "instanceId": "opencode-v2", "serverUrl": bad_url, "serverPassword": "never-sent-remote-pw"
                })
                assert st_bad_u == 400, (bad_url, st_bad_u, bad_u_res)
                assert "never-sent-remote-pw" not in json.dumps(bad_u_res)

            # Local binary advertising a non-loopback startup URL must be refused before sending credentials
            bad_listen_bin = os.path.join(td, "fake-opencode-bad-listen")
            with open(bad_listen_bin, "w", encoding="utf-8") as bf:
                bf.write("#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'opencode 2.0.18'; exit 0; fi\necho 'opencode server listening on http://192.0.2.1:4096'\nsleep 5\n")
            os.chmod(bad_listen_bin, 0o755)
            assert http_req(base, "/api/providers/create", "POST", {"instanceId": "opencode-bad-listen", "driver": "opencode"})[0] == 200
            st, bl_cfg, _ = http_req(base, "/api/providers/settings", "POST", {"instanceId": "opencode-bad-listen", "binaryPath": bad_listen_bin})
            assert st == 200, (st, bl_cfg)
            bl_row = next(p for p in bl_cfg["providers"] if p["instanceId"] == "opencode-bad-listen")
            assert bl_row["status"] == "error" and "unsupported listen URL" in (bl_row.get("message") or ""), bl_row
            assert http_req(base, "/api/providers/remove", "POST", {"instanceId": "opencode-bad-listen"})[0] == 200

            # Old OpenCode version (< 1.14.19) rejected cleanly
            assert http_req(base, "/api/providers/create", "POST", {"instanceId": "opencode-old", "driver": "opencode"})[0] == 200
            st, old_cfg, _ = http_req(base, "/api/providers/settings", "POST", {"instanceId": "opencode-old", "binaryPath": oc_old_bin})
            assert st == 200
            old_row = next(p for p in old_cfg["providers"] if p["instanceId"] == "opencode-old")
            assert old_row["status"] == "error" and old_row["version"] == "1.14.18", old_row
            assert http_req(base, "/api/providers/remove", "POST", {"instanceId": "opencode-old"})[0] == 200

            # 4. Catalog & model selection on built-in opencode (v1)
            st, cat, _ = http_req(base, "/api/chat/catalog", "POST", {})
            assert st == 200, (st, cat)
            assert v2_pw not in json.dumps(cat)
            st, state0, _ = http_req(base, "/api/state?native=1&messages=1")
            assert st == 200, (st, state0)
            assert v2_pw not in json.dumps(state0)
            prov_map = {p["providerInstanceId"]: p for p in state0["discovery"]["providers"]}
            assert prov_map["opencode"]["driverKind"] == "opencode"
            assert prov_map["opencode-v2"]["driverKind"] == "opencode"
            sonnet = next(m for m in prov_map["opencode"]["models"] if m["id"] == "anthropic/claude-sonnet-4-6")
            assert sonnet["subProvider"] == "Anthropic"
            assert sonnet["supportsAudioInput"] is False
            step5 = next(m for m in prov_map["opencode-v2"]["models"] if m["id"] == "zen/step-5-preview")
            assert step5["subProvider"] == "OpenCode Zen"

            st, sel_res, _ = http_req(base, "/api/chat/selection", "POST", {
                "providerId": "opencode",
                "modelId": "anthropic/claude-sonnet-4-6",
                "options": {"variant": "high", "agent": "build"},
                "runtimeMode": "approval-required",
            })
            assert st == 200, (st, sel_res)

            # Register git repo project + configure OpenCode worker model preference
            st, proj_add, _ = http_req(base, "/api/projects/add", "POST", {"workspaceRoot": repo_dir, "title": "OpenCodeRepo"})
            assert st == 200, (st, proj_add)
            proj_id = proj_add["id"]
            st, act_as, _ = http_req(base, "/api/act-as")
            assert st == 200, (st, act_as)
            bot_id = next(c["id"] for c in act_as["projectBots"] if c.get("projectId") == proj_id)
            st, pref_res, _ = http_req(base, "/api/preferences", "POST", {
                "workerModel": {"providerId": "opencode", "modelId": "anthropic/claude-sonnet-4-6", "options": {"variant": "high"}},
            })
            assert st == 200, (st, pref_res)

            # WAV audio rejected (409); PNG accepted
            st, wav_up, _ = http_req(base, "/api/photos", "POST", WAV_46, headers={"Content-Type": "audio/wav", "X-Tot-File-Name": "clip.wav"})
            assert st in (200, 201), (st, wav_up)
            wav_id = wav_up.get("id") or (wav_up.get("photo") or {}).get("id")
            st, wav_msg, _ = http_req(base, "/api/message", "POST", {"id": "oc-wav-reject-" + secrets.token_hex(6), "text": "listen", "photos": [wav_id]})
            assert st == 409, (st, wav_msg)

            st, png_up, _ = http_req(base, "/api/photos", "POST", PNG_1X1, headers={"Content-Type": "image/png", "X-Tot-File-Name": "shot.png"})
            assert st in (200, 201), (st, png_up)
            png_id = png_up.get("id") or (png_up.get("photo") or {}).get("id")

            # 5. Main chat turn 1 with PNG attachment
            st, m1, _ = http_req(base, "/api/message", "POST", {
                "id": "oc-main-1-" + secrets.token_hex(6),
                "text": "Hello OpenCode main turn 1",
                "photos": [png_id],
            })
            assert st == 202, (st, m1)

            def main_idle_with(substr: str):
                s, st_now, _ = http_req(base, "/api/state?native=1&messages=1")
                if s != 200:
                    return False
                if st_now["coordinator"]["session"]["state"] != "idle":
                    return False
                s2, m_res, _ = http_req(base, "/api/messages?limit=40")
                msgs = (m_res or {}).get("messages") or []
                return s2 == 200 and any(m.get("role") == "assistant" and substr in (m.get("text") or "") for m in msgs)

            wait_until(lambda: main_idle_with("files=1"), desc="main turn 1 completion")

            # Check live context meter & run-usage receipt
            st, ctx_m, _ = http_req(base, "/api/messages?view=context&meter=1")
            assert st == 200, (st, ctx_m)
            assert ctx_m["used"] == 1970 and ctx_m["limit"] == 200000, ctx_m

            def get_oc_usage():
                c = sqlite3.connect(host_db_path)
                rows = c.execute("SELECT key, value FROM settings WHERE key LIKE 'run-usage:%'").fetchall()
                c.close()
                assert any(k == ext_usage_key for k, _ in rows)
                ocs = [json.loads(v) for k, v in rows if k != ext_usage_key]
                return ocs if ocs else None

            oc_usage = wait_until(get_oc_usage, desc="run-usage receipt for opencode turn 1")
            assert oc_usage[0]["inputTokens"] == 1850 and oc_usage[0]["outputTokens"] == 150, oc_usage

            # 6. Main chat turn 2: live permission + structured question + pending-decision deferral
            st, m2, _ = http_req(base, "/api/message", "POST", {
                "id": "oc-main-2-" + secrets.token_hex(6),
                "text": "ASK_PERM_AND_QUESTION",
            })
            assert st == 202, (st, m2)

            # Wait until permission card is pending, THEN send follow-up -> MUST queue (deferred, NOT steered!)
            def find_perm():
                s, cs, _ = http_req(base, "/api/coordinator/status")
                if s != 200:
                    return None
                perms = [c for c in (cs.get("pending") or []) if c.get("kind") == "permission"]
                return perms[0] if perms else None

            perm_card = wait_until(find_perm, desc="main permission card")
            deferred_msg_id = "oc-main-3-" + secrets.token_hex(6)
            st, m3, _ = http_req(base, "/api/message", "POST", {
                "id": deferred_msg_id,
                "text": "Queued follow-up after decisions",
            })
            assert st == 202, (st, m3)
            econn = sqlite3.connect(exec_db_path)
            assert econn.execute("SELECT count(*) FROM tot_chat_steers WHERE message_id=?", (deferred_msg_id,)).fetchone()[0] == 0
            econn.close()

            st, ans_p, _ = http_req(base, "/api/coordinator/answer", "POST", {
                "key": perm_card["key"],
                "decision": "accept",
            })
            assert st == 200, (st, ans_p)

            # Answer structured question via /api/pending-input + /api/pending-input/answer
            def find_q():
                s, pi, _ = http_req(base, "/api/pending-input")
                if s != 200:
                    return None
                qs = pi.get("requests") or []
                return qs[0] if qs else None

            q_card = wait_until(find_q, desc="main question card")
            q_id = q_card["questions"][0]["id"]
            st, ans_q, _ = http_req(base, "/api/pending-input/answer", "POST", {
                "key": q_card["key"],
                "schemaHash": q_card["schemaHash"],
                "answers": {q_id: "Alpha"},
            })
            assert st == 200, (st, ans_q)

            wait_until(lambda: main_idle_with("Queued follow-up after decisions"), desc="turn 2 and queued turn 3 completion")
            st, msgs_after_3, _ = http_req(base, "/api/messages?limit=40")
            assert st == 200
            texts = [m.get("text", "") for m in msgs_after_3["messages"] if m.get("role") == "assistant"]
            assert any("Approved=once" in t and "Alpha" in t for t in texts), texts

            # 6b. Native OpenCode 1.x active steering in main chat (confirmed steer + rejected unconfirmed steer)
            st, m_hold, _ = http_req(base, "/api/message", "POST", {
                "id": "oc-steer-base-" + secrets.token_hex(6),
                "text": "HOLD_FOR_V1_STEER",
            })
            assert st == 202, (st, m_hold)
            wait_until(lambda: any(
                "Steer base ready..." in (m.get("text") or "")
                for m in (http_req(base, "/api/messages?limit=40")[1] or {}).get("messages", [])
            ), desc="v1 steer base turn active")

            v1_steer_ok_id = "oc-steer-ok-" + secrets.token_hex(6)
            st, ms_ok, _ = http_req(base, "/api/message", "POST", {
                "id": v1_steer_ok_id,
                "text": "Steer v1 adjust",
            })
            assert st == 202, (st, ms_ok)

            def steer_status(cmd_id: str, expected: str):
                c = sqlite3.connect(exec_db_path)
                row = c.execute(
                    "SELECT status FROM orchestration_v2_effect_outbox WHERE command_id=? AND effect_type='provider-turn.steer'",
                    (cmd_id,),
                ).fetchone()
                c.close()
                return row is not None and row[0] == expected

            wait_until(lambda: steer_status(f"tot-chat:{v1_steer_ok_id}", "succeeded"), desc="v1 steer confirmed")

            # Send a second steer rejected by server -> fails with unconfirmed notice, primary turn completes!
            v1_steer_bad_id = "oc-steer-bad-" + secrets.token_hex(6)
            st, ms_bad, _ = http_req(base, "/api/message", "POST", {
                "id": v1_steer_bad_id,
                "text": "REJECT_V1_STEER",
            })
            assert st == 202, (st, ms_bad)
            wait_until(lambda: steer_status(f"tot-chat:{v1_steer_bad_id}", "failed"), desc="v1 rejected steer failed")
            wait_until(lambda: main_idle_with("Steered v1 reply: Steer v1 adjust"), desc="v1 steered turn completion")

            econn = sqlite3.connect(exec_db_path)
            assert econn.execute(
                "SELECT count(*) FROM orchestration_v2_projection_turn_items WHERE type='system_notice' AND payload_json->>'title'='Steering not confirmed'"
            ).fetchone()[0] >= 1
            econn.close()

            # 7. Mid-turn /api/chat/interrupt
            int_msg_id = "oc-main-4-" + secrets.token_hex(6)
            st, m4, _ = http_req(base, "/api/message", "POST", {
                "id": int_msg_id,
                "text": "HOLD_AND_INTERRUPT",
            })
            assert st == 202, (st, m4)
            wait_until(lambda: any(
                "Working on hold" in (m.get("text") or "")
                for m in (http_req(base, "/api/messages?limit=40")[1] or {}).get("messages", [])
            ), desc="held turn streaming output")
            st, intr, _ = http_req(base, "/api/chat/interrupt", "POST", {
                "messageId": int_msg_id,
            })
            assert st == 200, (st, intr)
            wait_until(lambda: http_req(base, "/api/state?native=1&messages=1")[1]["coordinator"]["session"]["state"] == "idle", desc="interrupted turn idle")

            # 8. Cross-provider handoff on idle main session succeeds (200)
            st, cross_ok, _ = http_req(base, "/api/chat/selection", "POST", {
                "providerId": "codex",
                "modelId": "gpt-5.4",
                "options": {"reasoningEffort": "high"},
                "runtimeMode": "approval-required",
            })
            assert st == 200 and cross_ok["providerId"] == "codex", (st, cross_ok)

            # 9. Switch main chat to auto-accept-edits so editable worktree workers are permitted,
            #    then delegate an OpenCode worker via Blood's native loopback HTTP MCP server!
            st, sel_edit, _ = http_req(base, "/api/chat/selection", "POST", {
                "providerId": "opencode",
                "modelId": "anthropic/claude-sonnet-4-6",
                "options": {"variant": "high", "agent": "build"},
                "runtimeMode": "auto-accept-edits",
            })
            assert st == 200, (st, sel_edit)

            st, m5, _ = http_req(base, "/api/message", "POST", {
                "id": "oc-main-5-" + secrets.token_hex(6),
                "text": "DELEGATE_OPENCODE_WORKER",
            })
            assert st == 202, (st, m5)

            # Worker asks for valid worktree file edit approval (out-of-scope ../escape.txt is rejected automatically)
            def find_worker_perm():
                s, cs, _ = http_req(base, "/api/coordinator/status")
                if s != 200:
                    return None
                wp = [p for p in (cs.get("workerPermissions") or []) if p.get("status") == "pending"]
                return wp[0] if wp else None

            wperm = wait_until(find_worker_perm, timeout=25.0, desc="delegated opencode worker file permission")
            assert "created.txt" in wperm["summary"], wperm
            st, wans, _ = http_req(base, "/api/worker-permission/answer", "POST", {
                "environmentId": wperm["environmentId"],
                "projectId": wperm["projectId"],
                "threadId": wperm["threadId"],
                "runId": wperm["runId"],
                "key": wperm["key"],
                "decision": "accept",
            })
            assert st == 200, (st, wans)

            # Wait for worker completion & verify file exists ONLY in isolated worktree (primary checkout untouched)
            def worker_done():
                c = sqlite3.connect(exec_db_path)
                row = c.execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (wperm["threadId"],),
                ).fetchone()
                c.close()
                return row is not None and row[0] == "completed"

            wait_until(worker_done, timeout=25.0, desc="opencode worker completion")
            assert not os.path.exists(os.path.join(repo_dir, "created.txt")), "Primary repo must stay untouched"

            # Verify worker transcript and file change via /api/agent?view=messages
            w_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": wperm["threadId"], "view": "messages"})
            st, w_msgs, _ = http_req(base, f"/api/agent?{w_q}")
            assert st == 200, (st, w_msgs)
            assert any("Worker wrote created.txt" in (it.get("text") or "") for it in w_msgs.get("items", [])), w_msgs

            # 10. Project chat on OpenCode 2.x (`opencode-v2` external server + UTF-8 password + form.created)
            st, pm_set, _ = http_req(base, "/api/project-chat/model", "POST", {
                "id": bot_id,
                "model": {
                    "providerId": "opencode-v2",
                    "modelId": "zen/step-5-preview",
                    "options": {"variant": "medium"},
                },
            })
            assert st == 200, (st, pm_set)

            st, pm1, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "oc2-proj-1-" + secrets.token_hex(6),
                "text": "V2_ASK_FORM hello project",
            })
            assert st in (200, 202), (st, pm1)

            # Answer OpenCode 2.x form.created via /api/pending-input/answer
            q_v2 = wait_until(find_q, desc="v2 project form question")
            st, qv2_ans, _ = http_req(base, "/api/pending-input/answer", "POST", {
                "key": q_v2["key"],
                "schemaHash": q_v2["schemaHash"],
                "answers": {"scope": "local"},
            })
            assert st == 200, (st, qv2_ans)

            def get_proj_thread_id():
                c = sqlite3.connect(exec_db_path)
                row = c.execute("SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id LIKE 'tot-project-bot:%' LIMIT 1").fetchone()
                c.close()
                return row[0] if row else None

            proj_thread_id = wait_until(get_proj_thread_id, desc="opencode v2 project thread id")

            p_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": proj_thread_id, "view": "messages"})
            wait_until(lambda: any(
                "OpenCode v2 project reply" in (it.get("text") or "") and "local" in (it.get("text") or "")
                for it in (http_req(base, f"/api/agent?{p_q}")[1] or {}).get("items", [])
            ), desc="opencode v2 project turn 1 reply")

            # Wait for project run 1 to settle before reading context meter & sending turn 2
            wait_until(lambda: (
                sqlite3.connect(exec_db_path).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (proj_thread_id,),
                ).fetchone() or ("",)
            )[0] == "completed", desc="opencode v2 project turn 1 settled")

            # Context meter on project thread
            p_ctx_q = urllib.parse.urlencode({"environmentId": env_id, "threadId": proj_thread_id, "view": "context", "meter": "1"})
            st, p_ctx, _ = http_req(base, f"/api/agent?{p_ctx_q}")
            assert st == 200, (st, p_ctx)
            assert p_ctx["used"] == 1010 and p_ctx["limit"] == 256000, p_ctx

            # Project follow-up turn verifies OpenCode 2.x session continuity
            st, pm2, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "oc2-proj-2-" + secrets.token_hex(6),
                "text": "V2 follow-up continuity",
            })
            assert st in (200, 202), (st, pm2)
            wait_until(lambda: any(
                "V2 follow-up continuity" in (it.get("text") or "") and it.get("type") == "assistant_message"
                for it in (http_req(base, f"/api/agent?{p_q}")[1] or {}).get("items", [])
            ), desc="opencode v2 project turn 2 continuity")

            # Verify OpenCode 2.x created ONE session and resumed it on turn 2
            v2_creates = [e for e in v2_srv.events_log if e["kind"] == "v2_session_create"]
            v2_gets = [e for e in v2_srv.events_log if e["kind"] == "v2_session_get"]
            assert len(v2_creates) == 1 and len(v2_gets) >= 1, v2_srv.events_log

            # Wait for project run 2 to settle before active steering checks
            wait_until(lambda: (
                sqlite3.connect(exec_db_path).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (proj_thread_id,),
                ).fetchone() or ("",)
            )[0] == "completed", desc="opencode v2 project turn 2 settled")

            # 10b. Native OpenCode 2.x active steering in project chat (delivery="steer" + held_end across executions)
            st, pm3, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": "oc2-proj-steer-base-" + secrets.token_hex(6),
                "text": "V2_HOLD_FOR_STEER",
            })
            assert st in (200, 202), (st, pm3)
            wait_until(lambda: any(
                "V2 waiting for steer..." in (it.get("text") or "")
                for it in (http_req(base, f"/api/agent?{p_q}")[1] or {}).get("items", [])
            ), desc="opencode v2 project steer base active")

            v2_steer_src = "oc2-proj-steer-1-" + secrets.token_hex(6)
            st, pm_st, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": v2_steer_src,
                "text": "V2 steer adjust",
            })
            assert st in (200, 202), (st, pm_st)
            wait_until(lambda: any(
                "V2 steered reply: V2 steer adjust" in (it.get("text") or "")
                for it in (http_req(base, f"/api/agent?{p_q}")[1] or {}).get("items", [])
            ), desc="opencode v2 steered execution reply")
            wait_until(lambda: (
                sqlite3.connect(exec_db_path).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (proj_thread_id,),
                ).fetchone() or ("",)
            )[0] == "completed", desc="opencode v2 steered turn completed")
            v2_steers = [e for e in v2_srv.events_log if e["kind"] == "v2_steer"]
            assert len(v2_steers) >= 1 and v2_steers[0]["delivery"] == "steer" and v2_steers[0]["id"].startswith("msg_t3_steer_"), v2_steers
            econn = sqlite3.connect(exec_db_path)
            assert econn.execute(
                "SELECT count(*) FROM orchestration_v2_effect_outbox WHERE thread_id=? AND effect_type='provider-turn.steer' AND status='succeeded'",
                (proj_thread_id,),
            ).fetchone()[0] == 1
            econn.close()

            # 10c. OpenCode 2.x interrupt while undelivered steer is held between executions -> DELETE inbox + interrupted
            v2_int_src = "oc2-proj-int-base-" + secrets.token_hex(6)
            st, pm4, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": v2_int_src,
                "text": "V2_HOLD_STEER_INTERRUPT",
            })
            assert st in (200, 202), (st, pm4)
            wait_until(lambda: any(
                "V2 waiting for steer-interrupt..." in (it.get("text") or "")
                for it in (http_req(base, f"/api/agent?{p_q}")[1] or {}).get("items", [])
            ), desc="opencode v2 steer-interrupt base active")

            v2_cancel_steer_src = "oc2-proj-steer-cancel-" + secrets.token_hex(6)
            st, pm_st2, _ = http_req(base, "/api/project-chat/message", "POST", {
                "id": bot_id,
                "messageId": v2_cancel_steer_src,
                "text": "V2 steer before stop",
            })
            assert st in (200, 202), (st, pm_st2)
            wait_until(lambda: len([e for e in v2_srv.events_log if e["kind"] == "v2_steer"]) >= 2, desc="v2 second steer enqueued")
            time.sleep(0.15)
            st, p_intr, _ = http_req(base, "/api/chat/interrupt", "POST", {
                "projectBotId": bot_id,
                "messageId": v2_int_src,
            })
            assert st == 200, (st, p_intr)
            wait_until(lambda: (
                sqlite3.connect(exec_db_path).execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1",
                    (proj_thread_id,),
                ).fetchone() or ("",)
            )[0] == "interrupted", desc="opencode v2 interrupted between steer executions")
            assert any(e["kind"] == "v2_inbox_cancel" for e in v2_srv.events_log), v2_srv.events_log
            econn = sqlite3.connect(exec_db_path)
            assert econn.execute(
                "SELECT count(*) FROM orchestration_v2_effect_outbox WHERE thread_id=? AND effect_type='provider-turn.steer' AND status='cancelled'",
                (proj_thread_id,),
            ).fetchone()[0] == 1
            econn.close()

            # 11. Coexistence: Codex /api/usage/limits still works and stays Codex-only
            st, lim, _ = http_req(base, "/api/usage/limits")
            assert st == 200, (st, lim)
            assert all(a.get("provider") == "codex" for a in lim.get("accounts", [])), lim

            # Wait for all runs (including main chat background worker report) to settle before restart
            def all_runs_settled():
                c = sqlite3.connect(exec_db_path)
                n = c.execute(
                    "SELECT count(*) FROM orchestration_v2_projection_runs WHERE status NOT IN ('completed','failed','cancelled','interrupted','rolled_back')"
                ).fetchone()[0]
                c.close()
                return n == 0

            wait_until(all_runs_settled, timeout=20.0, desc="all runs idle before restart")

            # Verify v1 log: session continuity + MCP registration + bad-path worker permission rejected
            with open(oc_log, "r", encoding="utf-8") as lf:
                v1_events = [json.loads(line) for line in lf if line.strip()]
            v1_mcp = [e for e in v1_events if e["kind"] == "v1_mcp_add"]
            assert len(v1_mcp) >= 1 and "tot_projects" in v1_mcp[0]["tools"], v1_mcp
            v1_wperms = [e for e in v1_events if e["kind"] == "v1_worker_perms"]
            assert len(v1_wperms) == 1
            assert v1_wperms[0]["bad"]["reply"] == "reject", v1_wperms[0]
            assert v1_wperms[0]["good"]["reply"] == "once", v1_wperms[0]
            v1_prompts_before_restart = len([e for e in v1_events if e["kind"] == "v1_prompt"])

            # 12. Restart host binary -> verify zero duplicate turns, config/password durability, and session continuity
            stop_host(proc)
            proc, base = start_host(host_bin, host_dir, env_extra)
            time.sleep(0.5)

            with open(oc_log, "r", encoding="utf-8") as lf:
                v1_events_after = [json.loads(line) for line in lf if line.strip()]
            assert len([e for e in v1_events_after if e["kind"] == "v1_prompt"]) == v1_prompts_before_restart, "Restart must not replay turns"

            # Verify opencode-v2 survived restart with password redacted
            st, post_view, _ = http_req(base, "/api/providers")
            assert st == 200 and v2_pw not in json.dumps(post_view)
            post_oc2 = next(p for p in post_view["providers"] if p["instanceId"] == "opencode-v2")
            assert post_oc2["status"] == "ready" and post_oc2["version"] == "2.0.18", post_oc2

            # Send one more main turn after restart -> verifies native session continuity across restart!
            st, m_post, _ = http_req(base, "/api/message", "POST", {
                "id": "oc-main-post-" + secrets.token_hex(6),
                "text": "Post-restart OpenCode continuity",
            })
            assert st == 202, (st, m_post)
            wait_until(lambda: main_idle_with("Post-restart OpenCode continuity"), desc="post-restart turn completion")

            with open(oc_log, "r", encoding="utf-8") as lf:
                v1_final = [json.loads(line) for line in lf if line.strip()]
            assert any(e["kind"] == "v1_session_get" for e in v1_final[-6:]), v1_final[-6:]

            # Verify external run-usage receipt remained byte-for-byte untouched
            conn = sqlite3.connect(host_db_path)
            got_ext = conn.execute("SELECT value FROM settings WHERE key=?", (ext_usage_key,)).fetchone()
            conn.close()
            assert got_ext is not None and got_ext[0] == ext_usage_val

            print("OK: opencode_fixture passed all checks (v1 local, v2 external+UTF8, MCP worktree delegation, permissions, questions/forms, interrupt, context meter, run-usage, coexistence, restart)")
        except Exception:
            try:
                ec = sqlite3.connect(exec_db_path)
                print("DEBUG runs:", ec.execute("SELECT thread_id, run_id, status FROM orchestration_v2_projection_runs").fetchall(), file=sys.stderr)
                print("DEBUG outbox:", ec.execute("SELECT effect_id, effect_type, status, last_error FROM orchestration_v2_effect_outbox").fetchall(), file=sys.stderr)
                print("DEBUG starts:", ec.execute("SELECT effect_id, thread_id, run_id FROM tot_codex_starts").fetchall(), file=sys.stderr)
                ec.close()
                if os.path.exists(oc_log):
                    with open(oc_log, "r", encoding="utf-8") as lf:
                        print("DEBUG v1_log:", lf.read(), file=sys.stderr)
                print("DEBUG v2_log:", v2_srv.events_log, file=sys.stderr)
            except Exception as de:
                print("DEBUG err:", de, file=sys.stderr)
            raise
        finally:
            stop_host(proc)
            v2_srv.stop()


if __name__ == "__main__":
    main()
