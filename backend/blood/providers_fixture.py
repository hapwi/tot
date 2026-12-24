#!/usr/bin/env python3
"""End-to-end disposable compiled-host verification for Blood provider management.

Exercises GET /api/providers and POST /api/providers/{check,update-checks,settings,create,remove,update}
plus integration with /api/state, /api/chat/selection, /api/message, authorization, redaction,
active-run protections, and restart durability using offline fixture executables only.
"""
import hashlib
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
from urllib.request import ProxyHandler, Request, build_opener


def write_offline_peer(path: Path, spec: dict):
    script = f"""#!/usr/bin/env python3
import json, os, sys, time

SPEC = json.loads({json.dumps(json.dumps(spec))})
LOG_PATH = SPEC["log"]
HOLD_PATH = SPEC.get("hold")

def log_event(kind, extra=None):
    rec = {{
        "kind": kind,
        "argv": sys.argv[1:],
        "codex_home": os.environ.get("CODEX_HOME"),
        "custom_env": os.environ.get("FIXTURE_ENV"),
    }}
    if extra:
        rec.update(extra)
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\\n")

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
        log_event("initialize")
        send({{"id": rid, "result": {{"userAgent": SPEC["userAgent"]}}}})
    elif method == "initialized":
        continue
    elif method == "account/read":
        send({{"id": rid, "result": SPEC["account"]}})
    elif method == "model/list":
        send({{"id": rid, "result": {{"data": SPEC["models"], "nextCursor": None}}}})
    elif method == "thread/start":
        log_event("thread/start", {{"model": msg["params"].get("model")}})
        send({{"id": rid, "result": {{"thread": {{"id": SPEC["threadId"]}}}}}})
    elif method == "thread/resume":
        log_event("thread/resume", {{"model": msg["params"].get("model")}})
        send({{"id": rid, "result": {{"thread": {{"id": msg["params"]["threadId"]}}}}}})
    elif method == "turn/start":
        log_event("turn/start", {{"model": msg["params"].get("model")}})
        turn_id = SPEC["turnId"]
        send({{"id": rid, "result": {{"turn": {{"id": turn_id}}}}}})
        send({{"method": "turn/started", "params": {{"threadId": SPEC["threadId"], "turn": {{"id": turn_id}}}}}})
        if HOLD_PATH:
            while os.path.exists(HOLD_PATH):
                time.sleep(0.05)
        item_id = "msg-" + turn_id
        text = SPEC.get("reply", "offline reply")
        send({{"method": "item/agentMessage/delta", "params": {{"threadId": SPEC["threadId"], "turnId": turn_id, "itemId": item_id, "delta": text}}}})
        send({{"method": "item/completed", "params": {{"threadId": SPEC["threadId"], "turnId": turn_id, "item": {{"type": "agentMessage", "id": item_id, "text": text, "phase": "final_answer"}}}}}})
        send({{"method": "turn/completed", "params": {{"threadId": SPEC["threadId"], "turn": {{"id": turn_id, "status": "completed"}}}}}})
    elif rid is not None:
        send({{"id": rid, "error": {{"code": -32601, "message": "unsupported"}}}})
"""
    path.write_text(script, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def start_host(binary: Path, data_dir: Path, home_dir: Path, codex_bin: Path):
    env = {
        "HOME": str(home_dir),
        "PATH": "/usr/bin:/bin",
        "TOT_BLOOD_CODEX": str(codex_bin),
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


def read_log(path: Path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def run_checks(binary: Path):
    with tempfile.TemporaryDirectory(prefix="tot-providers-") as tmp:
        root = Path(tmp)
        data_dir = root / "state"
        home_dir = root / "home"
        work_home = root / "codex-work-home"
        data_dir.mkdir()
        home_dir.mkdir()
        work_home.mkdir()

        primary_log = root / "primary.jsonl"
        work_log = root / "work.jsonl"
        signed_out_log = root / "signed_out.jsonl"
        hold_file = root / "hold.lock"

        primary_bin = root / "codex_primary.py"
        work_bin = root / "codex_work.py"
        signed_out_bin = root / "codex_signed_out.py"

        write_offline_peer(primary_bin, {
            "log": str(primary_log),
            "userAgent": "codex-cli/0.114.0 (linux)",
            "account": {
                "account": {
                    "type": "chatgpt",
                    "planType": "plus",
                    "email": "secret-primary@example.invalid",
                    "accountId": "acct_secret_123",
                },
                "requiresOpenaiAuth": True,
            },
            "models": [
                {
                    "model": "gpt-5.4",
                    "displayName": "GPT-5.4",
                    "isDefault": True,
                    "inputModalities": ["text"],
                    "supportedReasoningEfforts": [{"reasoningEffort": "medium"}, {"reasoningEffort": "high"}],
                    "defaultReasoningEffort": "medium",
                },
                {
                    "model": "gpt-5.4-mini",
                    "displayName": "GPT-5.4 Mini",
                    "isDefault": False,
                    "inputModalities": ["text"],
                    "supportedReasoningEfforts": [{"reasoningEffort": "low"}],
                    "defaultReasoningEffort": "low",
                },
            ],
            "threadId": "01950000-0000-7000-8000-000000000001",
            "turnId": "turn-primary-1",
            "reply": "primary reply",
        })

        write_offline_peer(work_bin, {
            "log": str(work_log),
            "hold": str(hold_file),
            "userAgent": "codex-work/0.115.2 (linux)",
            "account": {
                "account": {"type": "apiKey"},
                "requiresOpenaiAuth": True,
            },
            "models": [
                {
                    "model": "gpt-5.4-work",
                    "displayName": "GPT-5.4 Work",
                    "isDefault": True,
                    "inputModalities": ["text"],
                    "supportedReasoningEfforts": [{"reasoningEffort": "high"}],
                    "defaultReasoningEffort": "high",
                }
            ],
            "threadId": "01950000-0000-7000-8000-000000000002",
            "turnId": "turn-work-1",
            "reply": "work instance reply",
        })

        write_offline_peer(signed_out_bin, {
            "log": str(signed_out_log),
            "userAgent": "codex-cli/0.114.0",
            "account": {"account": None, "requiresOpenaiAuth": True},
            "models": [],
            "threadId": "01950000-0000-7000-8000-000000000003",
            "turnId": "turn-out-1",
        })

        client = build_opener(ProxyHandler({}))
        proc, origin = start_host(binary, data_dir, home_dir, primary_bin)

        def call(path, body=None, auth=None, extra_headers=None, cur_origin=None):
            o = cur_origin or origin
            headers = {"Origin": o, **(auth or {}), **(extra_headers or {})}
            data = None
            if body is not None:
                headers.setdefault("Content-Type", "application/json")
                headers.setdefault("X-Tot-Request", "1")
                data = json.dumps(body).encode("utf-8")
            req = Request(o + path, data=data, headers=headers)
            with client.open(req, timeout=15) as res:
                raw = res.read()
                return res.status, dict(res.headers.items()), (json.loads(raw) if raw else None)

        def expect_err(path, expected_status, body=None, auth=None, extra_headers=None, cur_origin=None):
            try:
                status, _, payload = call(path, body=body, auth=auth, extra_headers=extra_headers, cur_origin=cur_origin)
                raise AssertionError(f"Expected {expected_status} for {path}, got {status}: {payload}")
            except HTTPError as exc:
                raw = exc.read()
                headers = dict(exc.headers.items())
                exc.close()
                assert exc.code == expected_status, f"{path}: expected {expected_status}, got {exc.code}: {raw}"
                return headers, (json.loads(raw) if raw else None)

        try:
            host_db = sqlite3.connect(data_dir / "tot-dev.sqlite")
            exec_db = sqlite3.connect(data_dir / "tot-dev.execution.sqlite")
            instance = json.loads(
                host_db.execute("SELECT value FROM settings WHERE key='pairing:instanceId'").fetchone()[0]
            )
            env_id = exec_db.execute("SELECT id FROM tot_environment").fetchone()[0]

            # 1. Initial GET /api/providers probes built-in codex and redacts account details.
            status, headers, view = call("/api/providers")
            assert status == 200
            assert headers.get("X-Tot-Instance") == instance
            assert "no-store" in headers.get("Cache-Control", "")
            assert view["available"] is True
            assert view["host"]["environmentId"] == env_id
            assert view["updateChecks"] is True
            assert view["lastCheckedAt"] is None
            assert view["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"]
            assert len(view["providers"]) == 7
            codex_row = next(p for p in view["providers"] if p["instanceId"] == "codex")
            claude_default_row = next(p for p in view["providers"] if p["instanceId"] == "claudeAgent")
            opencode_default_row = next(p for p in view["providers"] if p["instanceId"] == "opencode")
            cursor_default_row = next(p for p in view["providers"] if p["instanceId"] == "cursor")
            grok_default_row = next(p for p in view["providers"] if p["instanceId"] == "grok")
            pi_default_row = next(p for p in view["providers"] if p["instanceId"] == "pi")
            antigravity_default_row = next(p for p in view["providers"] if p["instanceId"] == "antigravity")
            assert claude_default_row["driver"] == "claudeAgent"
            assert claude_default_row["installed"] is False
            assert claude_default_row["status"] == "error"
            assert opencode_default_row["driver"] == "opencode"
            assert opencode_default_row["installed"] is False
            assert opencode_default_row["status"] == "error"
            assert cursor_default_row["driver"] == "cursor"
            assert cursor_default_row["installed"] is False
            assert cursor_default_row["status"] == "error"
            assert grok_default_row["driver"] == "grok"
            assert grok_default_row["installed"] is False
            assert grok_default_row["status"] == "error"
            assert pi_default_row["driver"] == "pi"
            assert pi_default_row["installed"] is False
            assert pi_default_row["status"] == "error"
            assert antigravity_default_row["driver"] == "antigravity"
            assert antigravity_default_row["installed"] is False
            assert antigravity_default_row["status"] == "error"
            assert codex_row["instanceId"] == "codex"
            assert codex_row["driver"] == "codex"
            assert codex_row["name"] == "Codex"
            assert codex_row["enabled"] is True
            assert codex_row["installed"] is True
            assert codex_row["version"] == "0.114.0", f"unexpected codex_row={codex_row!r}"
            assert codex_row["status"] == "ready"
            assert codex_row["auth"] == "authenticated"
            assert codex_row["authType"] == "chatgpt"
            assert codex_row["authLabel"] == "ChatGPT Plus Subscription"
            assert codex_row["canUpdate"] is False
            assert codex_row["behindLatest"] is False
            assert codex_row["latestVersion"] is None
            assert codex_row["installationMethod"] == "External/manual installation"
            assert codex_row["managedBy"] is None
            assert codex_row["inUse"] is False
            assert codex_row["config"] == {
                "binaryPath": "",
                "homePath": "",
                "launchArgs": "",
                "customModels": 0,
                "environment": [],
            }
            # Verify ZERO email / accountId leakage in response or stored settings.
            dumped = json.dumps(view)
            assert "secret-primary@example.invalid" not in dumped
            assert "acct_secret_123" not in dumped
            for row_val in host_db.execute("SELECT value FROM settings").fetchall():
                assert "secret-primary@example.invalid" not in row_val[0]
                assert "acct_secret_123" not in row_val[0]

            # 2. Pair read-only and full-control devices, plus seed a settings:write-only device.
            def pair(access):
                _, _, inv = call("/api/machines/invite", {"origin": origin, "access": access})
                _, _, dev = call(
                    "/pairing/exchange",
                    {"code": inv["code"], "deviceLabel": f"Rune-{access}"},
                    {"X-Tot-Instance": instance},
                )
                return dev, {"Authorization": "Bearer " + dev["accessToken"], "X-Tot-Instance": instance}

            reader_dev, read_auth = pair("read")
            control_dev, control_auth = pair("control")

            # Seed a partial-scope device with only read + settings:write (no host control, no t3:connect).
            partial_token = secrets.token_urlsafe(32)[:43]
            while len(partial_token) < 43:
                partial_token += "A"
            partial_hash = hashlib.sha256(partial_token.encode()).hexdigest()
            devices = json.loads(host_db.execute("SELECT value FROM settings WHERE key='pairing:devices'").fetchone()[0])
            devices.append({
                "deviceId": "dev-settings-only",
                "invitationId": None,
                "instanceId": instance,
                "endpoint": origin,
                "origin": origin,
                "label": "Partial",
                "deviceLabel": "Partial",
                "scopes": ["read", "settings:write"],
                "createdAt": int(time.time() * 1000) - 1000,
                "expiresAt": None,
                "revokedAt": None,
                "tokenHash": partial_hash,
            })
            host_db.execute("UPDATE settings SET value=? WHERE key='pairing:devices'", (json.dumps(devices),))
            host_db.commit()
            partial_auth = {"Authorization": "Bearer " + partial_token, "X-Tot-Instance": instance}

            # Authorization checks
            status, headers, _ = call("/api/providers", auth=read_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            for p, b in [
                ("/api/providers/check", {"automatic": False}),
                ("/api/providers/update-checks", {"enabled": False}),
                ("/api/providers/settings", {"instanceId": "codex", "displayName": "No"}),
                ("/api/providers/create", {"instanceId": "codex_no", "driver": "codex"}),
                ("/api/providers/remove", {"instanceId": "codex"}),
                ("/api/providers/update", {"instanceId": "codex", "version": "1.0.0"}),
            ]:
                expect_err(p, 403, body=b, auth=read_auth)

            # Wrong instance header -> 401
            expect_err("/api/providers", 401, auth={"Authorization": read_auth["Authorization"], "X-Tot-Instance": "wrong"})

            # Partial settings:write-only device: can rename, cannot change paths/create/remove/update.
            _, _, renamed = call("/api/providers/settings", {"instanceId": "codex", "displayName": "Codex Primary"}, auth=partial_auth)
            assert renamed["providers"][0]["name"] == "Codex Primary"
            expect_err("/api/providers/settings", 403, {"instanceId": "codex", "binaryPath": str(work_bin)}, auth=partial_auth)
            expect_err("/api/providers/settings", 403, {"instanceId": "codex", "homePath": str(work_home)}, auth=partial_auth)
            expect_err("/api/providers/settings", 403, {"instanceId": "codex", "launchArgs": "--flag"}, auth=partial_auth)
            expect_err("/api/providers/create", 403, {"instanceId": "codex_no", "driver": "codex"}, auth=partial_auth)
            expect_err("/api/providers/remove", 403, {"instanceId": "codex"}, auth=partial_auth)
            expect_err("/api/providers/update", 403, {"instanceId": "codex", "version": "0.114.0"}, auth=partial_auth)

            # Revoke read_auth and verify 401
            call("/api/machines/revoke", {"deviceId": reader_dev["deviceId"]})
            expect_err("/api/providers", 401, auth=read_auth)

            # 3. Update-checks toggle & check throttling
            expect_err("/api/providers/update-checks", 400, {"enabled": "yes"})
            _, _, toggled = call("/api/providers/update-checks", {"enabled": False}, auth=partial_auth)
            assert toggled["updateChecks"] is False
            before_auto = len(read_log(primary_log))
            _, _, skipped_auto = call("/api/providers/check", {"automatic": True}, auth=partial_auth)
            assert skipped_auto["updateChecks"] is False
            assert len(read_log(primary_log)) == before_auto, "automatic check should not run when disabled"

            # Manual check still runs when auto checks are off, and records lastCheckedAt
            _, _, checked = call("/api/providers/check", {"automatic": False}, auth=partial_auth)
            assert checked["lastCheckedAt"] is not None
            after_manual = len(read_log(primary_log))
            assert after_manual == before_auto + 1

            # Immediate repeat manual check is throttled within 30s
            _, _, throttled = call("/api/providers/check", {"automatic": False}, auth=partial_auth)
            assert len(read_log(primary_log)) == after_manual
            assert throttled["lastCheckedAt"] == checked["lastCheckedAt"]

            # Re-enable update checks
            _, _, reenabled = call("/api/providers/update-checks", {"enabled": True})
            assert reenabled["updateChecks"] is True

            # 4. Create provider validation and hyphenated custom instance
            for bad_id in ["9bad", "bad id", "a" * 65, ""]:
                expect_err("/api/providers/create", 400, {"instanceId": bad_id, "driver": "codex"})
            expect_err("/api/providers/create", 400, {"instanceId": "muse_1", "driver": "muse"})
            expect_err("/api/providers/create", 409, {"instanceId": "codex", "driver": "codex"})
            expect_err("/api/providers/create", 409, {"instanceId": "claudeAgent", "driver": "claudeAgent"})

            _, _, created = call(
                "/api/providers/create",
                {"instanceId": "codex-work", "driver": "codex", "displayName": "Codex Work"},
                auth=control_auth,
            )
            assert [p["instanceId"] for p in created["providers"]] == ["codex", "claudeAgent", "opencode", "cursor", "grok", "pi", "antigravity", "codex-work"]

            # 5. Configure codex-work with custom binaryPath, homePath, and quoted launchArgs
            expect_err("/api/providers/settings", 400, {"instanceId": "codex-work", "displayName": "line1\nline2"})
            _, _, configured = call(
                "/api/providers/settings",
                {
                    "instanceId": "codex-work",
                    "binaryPath": str(work_bin),
                    "homePath": str(work_home),
                    "launchArgs": "--profile 'work space' -c \"tier=fast\"",
                },
                auth=control_auth,
            )
            work_row = next(p for p in configured["providers"] if p["instanceId"] == "codex-work")
            assert work_row["installed"] is True
            assert work_row["version"] == "0.115.2"
            assert work_row["status"] == "ready"
            assert work_row["auth"] == "authenticated"
            assert work_row["authType"] == "apiKey"
            assert work_row["authLabel"] == "OpenAI API Key"
            assert work_row["config"]["binaryPath"] == str(work_bin)
            assert work_row["config"]["homePath"] == str(work_home)
            assert work_row["config"]["launchArgs"] == "--profile 'work space' -c \"tier=fast\""

            # Verify work_bin received exact CODEX_HOME and tokenized launchArgs!
            work_entries = read_log(work_log)
            assert len(work_entries) >= 1
            assert work_entries[-1]["codex_home"] == str(work_home)
            assert work_entries[-1]["argv"] == [
                "app-server", "--listen", "stdio://",
                "--profile", "work space", "-c", "tier=fast",
            ]

            # Verify /api/state exposes both providers publicly without leaking binaryPath/homePath/launchArgs
            _, _, state = call("/api/state?native=1&messages=1")
            state_providers = state["discovery"]["providers"]
            assert [(p["providerInstanceId"], p["displayName"]) for p in state_providers] == [
                ("codex", "Codex Primary"),
                ("codex-work", "Codex Work"),
            ]
            state_dump = json.dumps(state)
            assert str(work_bin) not in state_dump
            assert str(work_home) not in state_dump
            assert "work space" not in state_dump

            # Seed preserved customModels, sensitive environment var, and unknown driver in registry
            reg = json.loads(host_db.execute("SELECT value FROM settings WHERE key='provider-registry'").fetchone()[0])
            reg["providerInstances"]["codex-work"]["config"]["customModels"] = [{"id": "custom-work"}]
            reg["providerInstances"]["codex-work"]["environment"] = [
                {"name": "FIXTURE_ENV", "value": "secret-env-token", "sensitive": True}
            ]
            reg["providerInstances"]["muse"] = {
                "driver": "muse",
                "enabled": True,
                "config": {"binaryPath": "muse-cli"},
            }
            host_db.execute("UPDATE settings SET value=? WHERE key='provider-registry'", (json.dumps(reg),))
            host_db.commit()

            # Edit displayName and verify customModels + environment are preserved, and secret value is never exposed
            _, _, preserved = call("/api/providers/settings", {"instanceId": "codex-work", "displayName": "Codex Work 2"})
            preserved_dump = json.dumps(preserved)
            assert "secret-env-token" not in preserved_dump
            work_row = next(p for p in preserved["providers"] if p["instanceId"] == "codex-work")
            assert work_row["name"] == "Codex Work 2"
            assert work_row["config"]["customModels"] == 1
            assert work_row["config"]["environment"] == ["FIXTURE_ENV"]
            muse_row = next(p for p in preserved["providers"] if p["instanceId"] == "muse")
            assert muse_row["status"] == "error" and muse_row["installed"] is False and muse_row["canUpdate"] is False
            assert preserved["drivers"] == ["antigravity", "claudeAgent", "codex", "cursor", "grok", "opencode", "pi"]

            # Verify built-in removal refused
            expect_err("/api/providers/remove", 409, {"instanceId": "codex"})
            expect_err("/api/providers/remove", 409, {"instanceId": "claudeAgent"})

            # 6. Select codex-work for main chat and verify real end-to-end execution + active-run protections!
            _, _, sel = call(
                "/api/chat/selection",
                {"providerId": "codex-work", "modelId": "gpt-5.4-work", "runtimeMode": "approval-required"},
            )
            assert sel["providerId"] == "codex-work"
            assert sel["modelId"] == "gpt-5.4-work"

            # Verify inUse reflects codex-work only, and idle disable/remove is blocked
            _, _, inuse_view = call("/api/providers")
            by_id = {p["instanceId"]: p for p in inuse_view["providers"]}
            assert by_id["codex-work"]["inUse"] is True
            assert by_id["codex"]["inUse"] is False
            expect_err("/api/providers/settings", 409, {"instanceId": "codex-work", "enabled": False})
            expect_err("/api/providers/remove", 409, {"instanceId": "codex-work"})

            # Built-in codex is NOT in use, so disabling it succeeds and hides it from /api/state
            _, _, disabled_codex = call("/api/providers/settings", {"instanceId": "codex", "enabled": False})
            assert next(p for p in disabled_codex["providers"] if p["instanceId"] == "codex")["status"] == "disabled"
            _, _, state_after_disable = call("/api/state?native=1&messages=1")
            assert [p["providerInstanceId"] for p in state_after_disable["discovery"]["providers"]] == ["codex-work"]

            # Hold a real main chat turn open on codex-work to test active-run protections!
            hold_file.write_text("hold", encoding="utf-8")
            msg_id = "prov-msg-" + secrets.token_hex(8)
            status, _, work_item = call("/api/message", {"id": msg_id, "text": "hello work codex"})
            assert status == 202 and work_item["id"] == msg_id, f"unexpected message response: {status} {work_item}"

            # Wait until codex_work.py has started turn/start
            deadline = time.time() + 10
            while time.time() < deadline:
                if any(e["kind"] == "turn/start" for e in read_log(work_log)):
                    break
                time.sleep(0.05)
            assert any(e["kind"] == "turn/start" for e in read_log(work_log)), "codex-work did not start turn"

            # Active-run protections: path edit, disable, remove, and update MUST all return 409 while busy!
            _, err_path = expect_err("/api/providers/settings", 409, {"instanceId": "codex-work", "homePath": str(root)})
            assert "working with this provider" in err_path["error"]
            expect_err("/api/providers/settings", 409, {"instanceId": "codex-work", "enabled": False})
            expect_err("/api/providers/remove", 409, {"instanceId": "codex-work"})
            _, err_upd_busy = expect_err("/api/providers/update", 409, {"instanceId": "codex-work", "version": "0.116.0"}, auth=control_auth)
            assert "working with this provider" in err_upd_busy["error"]

            # Release hold and wait for completion
            hold_file.unlink()
            deadline = time.time() + 10
            reply_found = False
            while time.time() < deadline:
                _, _, msgs = call("/api/messages?limit=20")
                if any(m.get("role") == "assistant" and "work instance reply" in m.get("text", "") for m in msgs.get("messages", [])):
                    reply_found = True
                    break
                time.sleep(0.1)
            assert reply_found, "did not observe completed reply from codex-work"

            # Verify codex_work.py received the configured CODEX_HOME, launchArgs, AND custom env during execution!
            turn_entry = next(e for e in read_log(work_log) if e["kind"] == "turn/start")
            assert turn_entry["codex_home"] == str(work_home)
            assert turn_entry["custom_env"] == "secret-env-token"
            assert turn_entry["argv"] == [
                "app-server", "--listen", "stdio://",
                "--profile", "work space", "-c", "tier=fast",
            ]

            # Honest update refusal on idle ready instance (never a fake 202!)
            _, err_upd_idle = expect_err("/api/providers/update", 409, {"instanceId": "codex-work", "version": "0.116.0"}, auth=control_auth)
            assert "not supported" in err_upd_idle["error"]
            expect_err("/api/providers/update", 404, {"instanceId": "does-not-exist", "version": "1.0.0"}, auth=control_auth)

            # Re-enable built-in codex and verify cross-instance handoff on idle main conversation succeeds (200) and switches back cleanly
            _, _, reenabled_codex = call("/api/providers/settings", {"instanceId": "codex", "enabled": True})
            assert next(p for p in reenabled_codex["providers"] if p["instanceId"] == "codex")["status"] == "ready"
            _, _, sw_codex = call("/api/chat/selection", {"providerId": "codex", "modelId": "gpt-5.4"})
            assert sw_codex["providerId"] == "codex"
            _, _, sw_back = call("/api/chat/selection", {
                "providerId": "codex-work",
                "modelId": "gpt-5.4-work",
                "options": {"reasoningEffort": "high"},
                "runtimeMode": "approval-required",
            })
            assert sw_back["providerId"] == "codex-work"

            # Verify preferences integrate with custom codex-work instance (workerModel + projectBotModel)
            _, _, pref_reply = call(
                "/api/preferences",
                {
                    "workerModel": {"providerId": "codex-work", "modelId": "gpt-5.4-work"},
                    "projectBotModel": {"providerId": "codex-work", "modelId": "gpt-5.4-work"},
                },
            )
            assert pref_reply["ok"] is True
            assert pref_reply["workerModel"]["providerId"] == "codex-work"
            assert pref_reply["workerModel"]["modelId"] == "gpt-5.4-work"
            assert pref_reply["workerModel"]["options"]["reasoningEffort"] == "high"
            _, _, pref_state = call("/api/state?native=1&messages=1")
            assert pref_state["preferences"]["workerModel"]["providerId"] == "codex-work"
            assert pref_state["preferences"]["projectBotModel"]["providerId"] == "codex-work"

            # Create temporary instance, test missing binary -> unauthenticated binary -> remove
            call("/api/providers/create", {"instanceId": "codex_temp", "driver": "codex"})
            _, _, missing_view = call(
                "/api/providers/settings",
                {"instanceId": "codex_temp", "binaryPath": str(root / "does-not-exist")},
            )
            temp_row = next(p for p in missing_view["providers"] if p["instanceId"] == "codex_temp")
            assert temp_row["installed"] is False and temp_row["status"] == "error"

            _, _, out_view = call(
                "/api/providers/settings",
                {"instanceId": "codex_temp", "binaryPath": str(signed_out_bin)},
            )
            temp_row = next(p for p in out_view["providers"] if p["instanceId"] == "codex_temp")
            assert temp_row["installed"] is True and temp_row["status"] == "error"
            assert temp_row["auth"] == "unauthenticated" and temp_row["authLabel"] is None

            _, _, after_remove = call("/api/providers/remove", {"instanceId": "codex_temp"})
            assert all(p["instanceId"] != "codex_temp" for p in after_remove["providers"])
            expect_err("/api/providers/remove", 404, {"instanceId": "codex_temp"})

            host_db.close()
            exec_db.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

        # 7. Restart durability check on the same disposable data directory
        proc2, origin2 = start_host(binary, data_dir, home_dir, primary_bin)
        try:
            _, _, view2 = call("/api/providers", cur_origin=origin2)
            ids = [p["instanceId"] for p in view2["providers"]]
            assert "codex" in ids and "codex-work" in ids and "claudeAgent" in ids and "opencode" in ids and "cursor" in ids and "grok" in ids and "pi" in ids and "antigravity" in ids and "muse" in ids
            assert "codex_temp" not in ids
            work2 = next(p for p in view2["providers"] if p["instanceId"] == "codex-work")
            assert work2["name"] == "Codex Work 2"
            assert work2["config"]["binaryPath"] == str(work_bin)
            assert work2["config"]["homePath"] == str(work_home)
            assert work2["config"]["launchArgs"] == "--profile 'work space' -c \"tier=fast\""
            assert work2["config"]["customModels"] == 1
            assert work2["config"]["environment"] == ["FIXTURE_ENV"]
            assert work2["inUse"] is True
            assert view2["lastCheckedAt"] is not None
            assert "secret-env-token" not in json.dumps(view2)
            assert "secret-primary@example.invalid" not in json.dumps(view2)
        finally:
            proc2.terminate()
            try:
                proc2.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc2.kill()
                proc2.wait()

    print("ok: providers_fixture passed all checks")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: providers_fixture.py /absolute/path/to/tot-host", file=sys.stderr)
        sys.exit(2)
    run_checks(Path(sys.argv[1]).resolve())
