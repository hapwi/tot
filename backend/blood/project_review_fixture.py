"""Exercise direct evidence review through the compiled host and offline Codex peer."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request


def check(origin, root, corrections, revoke, editable):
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
        return subprocess.run(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=project, check=True, text=True, stdout=subprocess.PIPE,
                       env={"PATH": "/usr/bin:/bin", "HOME": str(root), "GIT_CONFIG_NOSYSTEM": "1"}).stdout

    git("init", "-q", "-b", "main")
    (project / ".gitignore").write_text("deliveries\nevidence.txt\nearly-rejected\nallow-inspect\nreview-accepted\n")
    (project / "marker").write_text("baseline")
    (project / "project-chat").touch()
    (project / "delegate").touch()
    if corrections:
        (project / "resume-worker").touch()
        (project / "revision-barrier").touch()
        if revoke:
            (project / "revoke-revision").touch()
    if editable:
        (project / "editable-review").touch()
    git("add", ".")
    git("-c", "user.name=Tot", "-c", "user.email=tot@localhost", "commit", "-qm", "base")
    # The isolated child cannot supply this primary checkout's evidence.
    (project / "evidence.txt").write_text("primary-only-marker")
    call("projects/add", {"title": "Review project", "workspaceRoot": str(project)})
    bot, = call("act-as")["projectBots"]
    call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": "auto-accept-edits" if editable else "approval-required"})
    workspace = root / "tot-dev.execution" / "workspace"
    (workspace / "expect-review-report").touch()
    (workspace / "release-worker-report").touch()
    source = "request-00000001"
    call("project-chat/message", {"id": bot["id"], "messageId": source, "text": "review-project"})
    receipts = "SELECT value FROM settings WHERE key GLOB 'outcome-review:*'"
    with sqlite3.connect(root / "tot-dev.sqlite") as host, sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
        deadline = time.monotonic() + (40 if corrections else 18)
        checked_early = False
        retried = False
        released = False
        while True:
            if not checked_early and (project / "early-rejected").exists():
                assert host.execute(receipts).fetchall() == []
                checked_early = True
                (project / "allow-inspect").touch()
            if corrections and not released and (project / "revision-accepted").exists():
                worker, run_id, task = db.execute("""
                    SELECT l.thread_id,l.run_id,v.task_id FROM tot_review_revisions v
                    JOIN tot_codex_resumes l USING(run_id) WHERE v.revision=1
                """).fetchone()
                checkout = root / ("project-tot-" + worker)
                if (checkout / "revision-opening").exists():
                    if not retried:
                        # Reproduce the durable state after only the execution commit.
                        with host:
                            assert host.execute("DELETE FROM settings WHERE key GLOB ?", (f"acting-for:*:{worker}:run:{run_id}",)).rowcount == 1
                            assert host.execute("""UPDATE settings SET value=json_remove(
                                json_set(value,'$.action','inspect'),'$.reason') WHERE key GLOB 'outcome-review:*'""").rowcount == 1
                        retried = True
                        (project / "retry-revision").touch()
                    elif (project / "revision-retried").exists():
                        assert host.execute("SELECT count(*) FROM settings WHERE key GLOB ?", (f"acting-for:*:{worker}:run:{run_id}",)).fetchone() == (1,)
                        assert json.loads(host.execute(receipts).fetchone()[0])["action"] == "revise"
                        if revoke:
                            with host:
                                host.execute("INSERT INTO settings(key,value) VALUES(?,'true')", ("stop:" + task,))
                        released = True
                        (checkout / "revision-opened").touch()
            row = db.execute("""
                SELECT r.status, b.run_id FROM tot_project_chat b
                JOIN orchestration_v2_projection_runs r USING(thread_id,run_id) WHERE b.source_id=?
            """, (source,)).fetchone()
            if row and row[0] in ("completed", "failed", "cancelled", "interrupted"):
                if not corrections or released:
                    break
            assert time.monotonic() < deadline, (row, checked_early)
            time.sleep(0.04)
        assert checked_early and row[0] == "completed", row
        if revoke:
            while db.execute("SELECT status FROM orchestration_v2_projection_runs WHERE run_id=?", [run_id]).fetchone() != ("failed",):
                assert time.monotonic() < deadline, "Revoked correction did not fail"
                time.sleep(0.04)
            assert (checkout / "deliveries").read_text().splitlines() == ["review-worker"]
            assert (project / "lead-finished").exists()
            if editable:
                assert (project / "marker").read_text() == "baseline"
                assert (checkout / "marker").read_text() == "review-worker"
            print("Revocation blocked the correction before turn/start")
            return
        decision = json.loads((project / "review-accepted").read_text())
        (raw,), = host.execute(receipts).fetchall()
        assert "primary-only-marker" not in raw
        receipt = json.loads(raw)
        assert receipt["action"] == "accept" and receipt["leadRun"] == row[1]
        assert receipt["runId"] == decision["runId"]
        assert receipt["findings"] == ["The primary file has the expected marker."]
        evidence, = receipt["evidenceIds"]
        assert evidence and evidence != "latest-read" and evidence in receipt["directIds"]
        worker, revision = db.execute("""
            SELECT d.thread_id, coalesce((SELECT max(revision) FROM tot_review_revisions
                WHERE task_id=q.task_id), q.revision)
            FROM tot_review_tasks q JOIN tot_delegations d ON d.run_id=q.worker_run
            WHERE q.task_id=? AND q.worker_run=? AND d.parent_run=?
        """, (decision["taskId"], decision["runs"][0], row[1])).fetchone()
        expected = ["review-worker"]
        if corrections:
            expected.extend(["review-revision-one", "review-revision-two"])
        assert revision == len(expected) - 1
        corrections_log = db.execute("""
            SELECT l.environment_id,l.source_run_id,l.run_id,l.command_id,v.revision,v.prompt
            FROM tot_review_revisions v JOIN tot_codex_resumes l USING(run_id)
            WHERE v.task_id=? ORDER BY v.revision
        """, (decision["taskId"],)).fetchall()
        assert len(corrections_log) == revision
        for index, (environment, previous, current, command, number, prompt) in enumerate(corrections_log, 1):
            assert number == index and decision["runs"][index - 1:index + 1] == [previous, current]
            key = json.dumps(["outcome", environment, decision["taskId"], previous], separators=(",", ":"))
            assert command == hashlib.sha256(key.encode()).hexdigest()[:40]
            header, task_text = prompt.split("\n\n", 1)
            assert json.loads(header.removeprefix("Outcome to review (lead criteria) "))["revision"] == index
            assert task_text == expected[index]
        runs = db.execute("""
            SELECT run_id, status, provider_instance_id, provider_thread_id
            FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal
        """, (worker,)).fetchall()
        assert len(runs) == len(expected) and [run[0] for run in runs] == decision["runs"], runs
        assert runs[0][3] and all(run[1:] == ("completed", "codex", runs[0][3]) for run in runs), runs
        assert db.execute("SELECT worker_run FROM tot_worker_results").fetchall() == [(runs[0][0],)]
        while True:
            reports = db.execute("""SELECT r.status FROM tot_chat_delivery d JOIN orchestration_v2_projection_runs r
                USING(thread_id,run_id) WHERE d.message_id GLOB 'worker:*'""").fetchall()
            if reports == [("completed",)]:
                break
            assert time.monotonic() < deadline and reports in ([], [("starting",)], [("running",)], [("waiting",)]), reports
            time.sleep(0.04)
        assert (workspace / "reported-run").read_text() == decision["runId"]
        assert (workspace / "deliveries").read_text().splitlines() == ["worker-report"]
        isolated = root / ("project-tot-" + worker)
        assert (isolated / "isolated-active").exists() and not (isolated / "evidence.txt").exists()
        assert (isolated / "deliveries").read_text().splitlines() == expected
        if editable:
            assert (project / "marker").read_text() == "baseline"
            assert (isolated / "marker").read_text() == expected[-1]
            assert git("-C", str(isolated), "diff", "--cached", "--name-only") == ""
            refs = db.execute("""
                SELECT run_id,payload_json->>'ref' FROM orchestration_v2_projection_checkpoints
                WHERE thread_id=? AND status='ready' ORDER BY ordinal_within_scope
            """, (worker,)).fetchall()
            assert [run for run, _ in refs] == [None, *decision["runs"]]
            assert [git("show", ref + ":marker") for _, ref in refs] == ["baseline", *expected], refs
    print(f"Direct review passed with {revision} corrections (editable={editable})")


def run(corrections, revoke=False, editable=False):
    with tempfile.TemporaryDirectory(prefix="tot-project-review-") as directory:
        child = subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=directory, text=True, stdout=subprocess.PIPE,
                                 env={"PATH": "/usr/bin:/bin", "HOME": directory,
                                      "TOT_BLOOD_CODEX": str(Path(__file__).resolve().with_name("worker_fixture.py"))})
        try:
            url = child.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:")
            check(url, Path(directory), corrections, revoke, editable)
        finally:
            child.terminate()
            child.wait(timeout=5)


if __name__ == "__main__":
    run(False)
    run(True)
    run(True, revoke=True)
    run(True, editable=True)
    run(True, revoke=True, editable=True)
