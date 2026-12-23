"""Exercise direct evidence review through the compiled host and offline Codex peer."""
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

    project = root / "project"
    project.mkdir()

    def git(*args):
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=project, check=True,
                       env={"PATH": "/usr/bin:/bin", "HOME": str(root), "GIT_CONFIG_NOSYSTEM": "1"})

    git("init", "-q", "-b", "main")
    (project / ".gitignore").write_text("deliveries\nevidence.txt\nearly-rejected\nallow-inspect\nreview-accepted\n")
    (project / "marker").write_text("baseline")
    (project / "project-chat").touch()
    (project / "delegate").touch()
    git("add", ".")
    git("-c", "user.name=Tot", "-c", "user.email=tot@localhost", "commit", "-qm", "base")
    # The isolated child cannot supply this primary checkout's evidence.
    (project / "evidence.txt").write_text("primary-only-marker")
    call("projects/add", {"title": "Review project", "workspaceRoot": str(project)})
    bot, = call("act-as")["projectBots"]
    call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": "approval-required"})
    source = "request-00000001"
    call("project-chat/message", {"id": bot["id"], "messageId": source, "text": "review-project"})
    receipts = "SELECT value FROM settings WHERE key GLOB 'outcome-review:*'"
    with sqlite3.connect(root / "tot-dev.sqlite") as host, sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
        deadline = time.monotonic() + 18
        checked_early = False
        while True:
            if not checked_early and (project / "early-rejected").exists():
                assert host.execute(receipts).fetchall() == []
                checked_early = True
                (project / "allow-inspect").touch()
            row = db.execute("""
                SELECT r.status, b.run_id FROM tot_project_chat b
                JOIN orchestration_v2_projection_runs r USING(thread_id,run_id) WHERE b.source_id=?
            """, (source,)).fetchone()
            if row and row[0] in ("completed", "failed", "cancelled", "interrupted"):
                break
            assert time.monotonic() < deadline, (row, checked_early)
            time.sleep(0.04)
        assert checked_early and row[0] == "completed", row
        decision = json.loads((project / "review-accepted").read_text())
        (raw,), = host.execute(receipts).fetchall()
        assert "primary-only-marker" not in raw
        receipt = json.loads(raw)
        assert receipt["action"] == "accept" and receipt["leadRun"] == row[1]
        assert receipt["runId"] == decision["runId"]
        assert receipt["findings"] == ["The primary file has the expected marker."]
        evidence, = receipt["evidenceIds"]
        assert evidence and evidence != "latest-read" and evidence in receipt["directIds"]
        worker, = db.execute("""
            SELECT d.thread_id FROM tot_review_tasks q JOIN tot_delegations d ON d.run_id=q.worker_run
            JOIN orchestration_v2_projection_runs r ON r.run_id=d.run_id AND r.thread_id=d.thread_id
            WHERE q.task_id=? AND q.worker_run=? AND d.parent_run=? AND r.status='completed'
        """, (decision["taskId"], decision["runId"], row[1])).fetchone()
        isolated = root / ("project-tot-" + worker)
        assert (isolated / "isolated-active").exists() and not (isolated / "evidence.txt").exists()
    print("Direct review enforced inspection order, bound evidence and exact retries")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tot-project-review-") as directory:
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
