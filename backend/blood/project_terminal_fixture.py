"""A full-access main turn can start a PTY only for a full-access project lead."""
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
                assert response.status == expected, (path, response.status)
                return json.load(response)
        except HTTPError as error:
            with error:
                raise AssertionError((path, error.code, error.read())) from error

    def completed(database, query, source):
        deadline = time.monotonic() + 12
        with sqlite3.connect(root / database) as db:
            while True:
                row = db.execute(query, (source,)).fetchone()
                if row and row[0] == "completed":
                    return row
                assert time.monotonic() < deadline and (not row or row[0] not in ("failed", "cancelled")), (source, row)
                time.sleep(0.04)

    def select(mode):
        call("/api/chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": mode})

    project = root / "project"
    project.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=project, check=True,
                   env={"PATH": "/usr/bin:/bin", "HOME": str(root), "GIT_CONFIG_NOSYSTEM": "1"})
    (project / "project-chat").touch()
    call("/api/projects/add", {"title": "Project PTY", "workspaceRoot": str(project)})
    bot, = call("/api/act-as")["projectBots"]
    workspace = root / "tot-dev.execution" / "workspace"
    select("approval-required")
    lead = None
    for number, (mode, action) in enumerate([("approval-required", "denied"), ("full-access", "run")], 1):
        source = f"project-request-{number:08d}"
        call("/api/project-chat/message", {"id": bot["id"], "messageId": source, "text": "access-" + mode})
        _, thread, actual = completed("tot-dev.execution.sqlite", """
            SELECT r.status, t.thread_id, t.runtime_mode FROM tot_project_chat b
            JOIN orchestration_v2_projection_runs r USING(thread_id,run_id)
            JOIN orchestration_v2_projection_threads t USING(thread_id) WHERE b.source_id=?
        """, source)
        assert actual == mode and thread.startswith("tot-project-bot:")
        if lead is None:
            lead = thread
            (workspace / "project-terminal-target").write_text(json.dumps(
                {"projectId": bot["projectId"], "threadId": lead, "cwd": str(project)}))
            select("full-access")
        assert thread == lead
        text = "project-terminal-" + action
        mid = "message-" + text
        call("/api/message", {"id": mid, "text": text}, expected=202)
        completed("tot-dev.sqlite", "SELECT status FROM work WHERE id=?", mid)
        if action == "denied":
            assert call("/api/terminals")["terminals"] == []
            assert not (project / "terminal-pid").exists()

    invite = call("/api/machines/invite", {"origin": origin, "access": "control"})
    device = call("/pairing/exchange", {"code": invite["code"], "deviceLabel": "Rune"},
                  {"X-Tot-Instance": invite["instanceId"]}, 201)
    control = {"Authorization": "Bearer " + device["accessToken"], "X-Tot-Instance": device["instanceId"]}
    key = json.loads((workspace / "project-terminal-ready").read_text())
    item, = call("/api/terminals", headers=control)["terminals"]
    assert item["threadId"] == lead and item["cwd"] == str(project) and item["terminalId"] == key["terminalId"]
    assert call("/api/terminals?" + urlencode(key), headers=control)["output"] == "project-running"
    process = Path("/proc") / str(int((project / "terminal-pid").read_text()))
    assert process.exists()
    assert call("/api/terminals/stop", key, control) == {"closed": True}
    assert not process.exists() and call("/api/terminals", headers=control)["terminals"] == []
    print("Project PTY authorization, reuse, output and paired stop passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tot-project-terminal-") as directory:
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
