"""Offline Codex peer and real PTY in a disposable host directory."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler, Request


def check(origin, root):
    client = build_opener(ProxyHandler({}))

    def call(path, body=None, headers=None, expected=200):
        request = Request(origin + path, data=json.dumps(body).encode() if body is not None else None,
                          headers={"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json",
                                   **(headers or {})})
        try:
            with client.open(request, timeout=5) as response:
                assert response.status == expected, (path,response.status)
                if path.startswith("/api/terminals"):
                    assert "no-store" in response.headers["Cache-Control"]
                return json.load(response)
        except HTTPError as error:
            with error:
                assert error.code == expected, (path, error.code, error.read())

    def pair(access):
        invite = call("/api/machines/invite", {"origin": origin, "access": access})
        device = call("/pairing/exchange", {"code": invite["code"], "deviceLabel": "Rune"},
                      {"X-Tot-Instance": invite["instanceId"]}, 201)
        return {"Authorization": "Bearer " + device["accessToken"], "X-Tot-Instance": device["instanceId"]}

    reader, controller = pair("read"), pair("control")
    workspace = root / "tot-dev.execution" / "workspace"
    for mode, text in [("approval-required", "terminal-denied"), ("full-access", "terminal-run")]:
        call("/api/chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": mode})
        mid = "message-" + text
        call("/api/message", {"id": mid, "text": text}, expected=202)
        with sqlite3.connect(root / "tot-dev.sqlite") as host:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                row = host.execute("SELECT status FROM work WHERE id=?", [mid]).fetchone()
                if row and row[0] in ("completed", "failed"):
                    break
                time.sleep(0.04)
            assert row == ("completed",), (text, row)
        if mode == "approval-required":
            assert call("/api/terminals") == {"terminals": [], "canStop": True}

            with sqlite3.connect(root / "tot-dev.execution.sqlite") as execution:
                scripts = [{"id": "status", "name": "Status", "command": "printf 'ready'; exit 7"}]
                assert execution.execute("UPDATE projection_projects SET scripts_json=? WHERE workspace_root=?",
                                         [json.dumps(scripts), str(workspace)]).rowcount == 1

    key = json.loads((workspace / "terminal-ready").read_text())
    listing = call("/api/terminals", headers=reader)
    assert listing["canStop"] is False and len(listing["terminals"]) == 1
    item = listing["terminals"][0]
    assert all(item[k] == v for k, v in key.items())
    assert item["cwd"] == str(workspace) and item["name"] == "Test job"
    assert "output" not in item and "command" not in item
    assert call("/api/terminals?count=1", headers=reader) == {"runningCount": 1}
    read = "/api/terminals?" + urlencode(key)
    stop = "/api/terminals/stop"
    call(read, headers=reader, expected=403)
    call(stop, key, reader, 403)
    call(stop, {**key, "threadId": "other"}, controller, 404)
    deadline = time.monotonic() + 3
    while True:
        current = call(read, headers=controller)
        if current["output"] == "streaming":
            break
        assert time.monotonic() < deadline, current
        time.sleep(0.05)
    assert current["status"] == "running"
    process = Path("/proc") / str(int((workspace / "terminal-pid").read_text()))
    assert process.exists()
    assert call(stop, key, controller) == {"closed": True}
    assert not process.exists(), "PTY child still running after stop acknowledgement"
    assert call("/api/terminals?count=1") == {"runningCount": 0}
    call(read, headers=controller, expected=404)
    print("PTY lifecycle passed, count 0 -> 1 -> 0")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tot-terminal-") as directory:
        child = subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=directory, text=True, stdout=subprocess.PIPE,
                                 env={"PATH": "/usr/bin:/bin", "HOME": directory,
                                      "TOT_BLOOD_CODEX": str(Path(__file__).resolve().with_name("worker_fixture.py"))})
        try:
            url = child.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:")
            check(url, Path(directory))
        finally:
            child.terminate()
            child.wait(timeout=5)
