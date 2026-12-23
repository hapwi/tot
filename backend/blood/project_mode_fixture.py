"""Switch one project lead's access through the compiled host and offline Codex peer."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request


def check(origin, root):
    client = build_opener(ProxyHandler({}))

    def call(path, body=None):
        request = Request(origin + "/api/" + path, data=json.dumps(body).encode() if body is not None else None,
                          headers={"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json"})
        try:
            with client.open(request, timeout=5) as response:
                assert response.status == 200, (path, response.status)
                return json.load(response)
        except HTTPError as error:
            with error:
                raise AssertionError((path, error.code, error.read())) from error

    (root / "project-chat").touch()
    (root / "resume-worker").touch()
    call("projects/add", {"title": "Offline project", "workspaceRoot": str(root)})
    bot, = call("act-as")["projectBots"]
    binding = None
    turns = [("approval-required", "access-approval-required"),
             ("auto-accept-edits", "access-auto-accept-edits"),
             ("auto", "access-auto"),
             ("full-access", "access-full-access"),
             ("approval-required", "access-revoked")]
    with sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
        for number, (mode, text) in enumerate(turns, 1):
            call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": mode})
            source = f"request-{number:08d}"
            call("project-chat/message", {"id": bot["id"], "messageId": source, "text": text})
            deadline = time.monotonic() + 10
            while True:
                row = db.execute("""
                    SELECT r.status, t.runtime_mode, t.thread_id, t.active_provider_thread_id
                    FROM tot_project_chat b JOIN orchestration_v2_projection_runs r USING(thread_id,run_id)
                    JOIN orchestration_v2_projection_threads t USING(thread_id)
                    WHERE b.bot_id=? AND b.source_id=? AND t.project_id=?
                """, (bot["id"], source, bot["projectId"])).fetchone()
                if row and row[0] in ("completed", "failed", "cancelled", "interrupted"):
                    break
                assert time.monotonic() < deadline, (text, row)
                time.sleep(0.04)
            assert row[:2] == ("completed", mode), (text, row)
            if binding is None:
                binding = row[2:]
                assert binding[0].startswith("tot-project-bot:") and binding[1]
            assert row[2:] == binding, (row, binding)
        changes = db.execute("""
            SELECT payload_json->>'runtimeMode' FROM orchestration_events
            WHERE stream_id=? AND event_type='thread.runtime-mode-updated' ORDER BY sequence
        """, (binding[0],)).fetchall()
        assert changes == [(mode,) for mode, _ in turns[1:]], changes
    assert (root / "deliveries").read_text().splitlines() == [text for _, text in turns]
    # Simulate a revoked ceiling in the disposable store during thread/resume.
    # The host must refuse to send turn/start after the peer acknowledges.
    (root / "revoke-project").touch()
    call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": "full-access"})
    source = "request-opening-revoke"
    call("project-chat/message", {"id": bot["id"], "messageId": source, "text": "access-full-access"})
    deadline = time.monotonic() + 10
    while not (root / "opening").exists():
        assert time.monotonic() < deadline
        time.sleep(0.02)
    with sqlite3.connect(root / "tot-dev.sqlite") as host:
        assert host.execute("UPDATE settings SET value=json_quote('approval-required') WHERE key='chat-access-ceiling'").rowcount == 1
    (root / "opened").touch()
    with sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
        while True:
            status, = db.execute("""
                SELECT r.status FROM tot_project_chat b
                JOIN orchestration_v2_projection_runs r USING(thread_id,run_id) WHERE b.source_id=?
            """, [source]).fetchone()
            if status == "failed":
                break
            assert time.monotonic() < deadline, status
            time.sleep(0.04)
        assert not (root / "unexpected-turn").exists()
        assert db.execute("""SELECT count(*) FROM orchestration_events WHERE stream_id=?
            AND event_type='thread.runtime-mode-updated'""", [binding[0]]).fetchone() == (5,)
    print("Project lead preserved all four policies and refused a revoked launch")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tot-project-mode-") as directory:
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
