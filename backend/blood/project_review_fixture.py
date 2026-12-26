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


def delayed_review(project, host, db, original, stopped, deadline):
    lead, provider = db.execute("""
        SELECT thread_id, provider_thread_id FROM orchestration_v2_projection_runs WHERE run_id=?
    """, (original,)).fetchone()
    worker = json.loads((project / "review-assignment").read_text())
    checkout = project.parent / ("project-tot-" + worker["threadId"])
    while not (checkout / "isolated-active").exists():
        assert time.monotonic() < deadline, "Worker never reached its completion gate"
        time.sleep(0.04)
    assert not host.execute("SELECT 1 FROM settings WHERE key GLOB 'outcome-review:*'").fetchone()
    if stopped:
        with host:
            host.execute("INSERT INTO settings(key,value) VALUES(?,'true')", ("stopped-run:" + original,))
    (checkout / "release-isolated").touch()
    while True:
        status, = db.execute("SELECT status FROM orchestration_v2_projection_runs WHERE run_id=?",
                             (worker["runId"],)).fetchone()
        if status == "completed":
            break
        assert time.monotonic() < deadline and status in ("running", "waiting"), status
        time.sleep(0.04)
    count = 3 if (project / "resume-worker").exists() else 1
    quiet_until = time.monotonic() + 1
    while True:
        runs = db.execute("""
            SELECT run_id, status, provider_thread_id FROM orchestration_v2_projection_runs
            WHERE thread_id=? ORDER BY ordinal
        """, (lead,)).fetchall()
        if stopped:
            assert runs == [(original, "completed", provider)], runs
            if time.monotonic() >= quiet_until:
                assert (project / "deliveries").read_text().splitlines() == ["review-project"]
                assert not host.execute("SELECT 1 FROM settings WHERE key GLOB 'outcome-review:*'").fetchone()
                return None
        elif len(runs) == count + 1 and runs[-1][1] == "completed":
            assert runs[0][0] == original and provider and all(r[1:] == ("completed", provider) for r in runs)
            assert (project / "deliveries").read_text().splitlines() == ["review-project"] + ["review-wake"] * count
            expected = json.loads((project / "review-accepted").read_text())["runs"]
            rows = db.execute("""
                SELECT w.run_id,source_run,generation,m.payload_json->'delegatedCompletion'
                FROM tot_review_wakes w JOIN orchestration_v2_projection_messages m USING(thread_id,run_id,message_id)
                WHERE w.thread_id=? AND w.parent_run=? AND w.task_id=? ORDER BY generation
            """, (lead, original, worker["taskId"])).fetchall()
            assert len(rows) == count
            for n, (run, source, generation, delivery) in enumerate(rows, 1):
                assert (run, source, generation) == (runs[n][0], expected[n - 1], n)
                assert json.loads(delivery) == {"parentRunId": original, "generation": n, "taskIds": [worker["taskId"]]}
            return runs[-1][0]
        else:
            assert len(runs) <= count + 1 and runs[-1][1] not in ("failed", "cancelled", "interrupted"), runs
            assert not db.execute("""
                SELECT 1 FROM tot_chat_delivery WHERE message_id GLOB 'worker:*'
                AND (SELECT count(*) FROM orchestration_v2_projection_runs
                    WHERE thread_id=? AND run_id!=? AND status='completed') < ?
            """, (lead, original, count)).fetchone()
        assert time.monotonic() < deadline, runs
        time.sleep(0.04)


def check(origin, root, corrections, revoke, editable, delayed, stopped, pin, quick, blocked, apply_worker):
    client = build_opener(ProxyHandler({}))

    def call(path, body=None, expected_status=200):
        request = Request(origin + "/api/" + path, data=json.dumps(body).encode() if body is not None else None,
                          headers={"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json"})
        try:
            with client.open(request, timeout=5) as response:
                assert response.status == expected_status, (path, response.status)
                return json.load(response)
        except HTTPError as error:
            with error:
                if error.code != expected_status:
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
    manual = corrections and not editable and not revoke and not delayed
    if quick:
        (project / "quick-worker").touch()
    if blocked:
        (project / "block-review").touch()
    if manual:
        (project / "manual-settle").touch()
    if pin:
        (project / "pin-worker").touch()
    if delayed:
        (project / "async-review").touch()
    if corrections:
        (project / "resume-worker").touch()
        if not delayed:
            (project / "revision-barrier").touch()
        if revoke:
            (project / "revoke-revision").touch()
    if editable:
        (project / "editable-review").touch()
    if apply_worker:
        assert editable and not (corrections or delayed)
        (project / "apply-worker").touch()
        with (project / ".git/info/exclude").open("a") as exclude:
            exclude.write("\n/isolated-active\n")
    git("add", ".")
    git("-c", "user.name=Tot", "-c", "user.email=tot@localhost", "commit", "-qm", "base")
    base = git("rev-parse", "HEAD").strip()
    # The isolated child cannot supply this primary checkout's evidence.
    (project / "evidence.txt").write_text("primary-only-marker")
    call("projects/add", {"title": "Review project", "workspaceRoot": str(project)})
    bot, = call("act-as")["projectBots"]
    mode = "full-access" if apply_worker else "auto-accept-edits" if editable else "approval-required"
    call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": mode})
    workspace = root / "tot-dev.execution" / "workspace"
    (workspace / "expect-review-report").touch()
    if blocked:
        (workspace / "expect-blocked").touch()
    if stopped:
        (workspace / "expect-unverified").touch()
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
                if delayed or not corrections or released:
                    break
            assert time.monotonic() < deadline, (row, checked_early)
            time.sleep(0.04)
        assert (delayed or quick or checked_early) and row[0] == "completed", row
        if not apply_worker:
            assert git("rev-parse", "HEAD").strip() == base and (project / "marker").read_text() == "baseline"
        reviewer = row[1]
        if delayed:
            reviewer = delayed_review(project, host, db, row[1], stopped, deadline)
            if stopped:
                print("Stopped lead stayed idle after worker completion")
                return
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
        if quick or blocked:
            worker = decision["threadId"]
            assert db.execute("SELECT count(*) FROM orchestration_events WHERE event_type='thread.settled' AND stream_id=?",
                              (worker,)).fetchone() == (int(quick),)
            if quick:
                assert host.execute(receipts).fetchall() == []
                assert db.execute("SELECT count(*) FROM tot_review_tasks").fetchone() == (0,)
            else:
                (raw,), = host.execute(receipts).fetchall()
                assert json.loads(raw)["action"] == "blocked"
            while not (workspace / "deliveries").exists():
                assert time.monotonic() < deadline
                time.sleep(0.04)
            assert (workspace / "deliveries").read_text().splitlines() == ["worker-report"]
            assert (workspace / "reported-run").read_text() == decision["runId"]
            print("Quick worker settled" if quick else "Blocked worker stayed open and reported the gap")
            return
        (raw,), = host.execute(receipts).fetchall()
        assert "primary-only-marker" not in raw
        receipt = json.loads(raw)
        assert receipt["action"] == "accept" and receipt["leadRun"] == reviewer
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
        environment, = db.execute("SELECT id FROM tot_environment").fetchone()
        control = "agent/native-control"
        target = {"environmentId": environment, "threadId": worker, "runId": decision["runId"]}
        if manual or pin:
            view = call(control, {**target, "action": "read"})
            assert view["canSettle"] is manual and view["supportsExactControl"]
        if pin:
            call(control, {**target, "action": "settle"}, 409)
        if manual:
            stale = {**target, "runId": decision["runs"][0]}
            assert not call(control, {**stale, "action": "read"})["canSettle"]
            call(control, {**stale, "action": "settle"}, 409)
            call(control, {**target, "environmentId": "elsewhere", "action": "settle"}, 403)
            paused = [{**target, "environmentId": "elsewhere"}, target]
            with host:
                host.execute("INSERT OR REPLACE INTO settings VALUES('paused-agents',?)", (json.dumps(paused),))
            assert call(control, {**target, "action": "settle"}) == {**target, "status": "confirmed"}
            saved, = host.execute("SELECT value FROM settings WHERE key='paused-agents'").fetchone()
            assert json.loads(saved) == paused[:1]
            command, = db.execute("SELECT command_id FROM orchestration_events WHERE event_type='thread.settled'").fetchone()
            assert command.startswith(f"tot-worker-settle:{worker}:{decision['runId']}:")
        if not pin:
            assert call(control, {**target, "action": "settle"}) == {**target, "status": "confirmed"}
            call(control, {**target, "action": "resume"}, 403)
            call("agent/stop", target, 409)
        events = db.execute("""
            SELECT e.event_type,c.command_type,c.status FROM orchestration_events e
            JOIN orchestration_command_receipts c USING(command_id)
            WHERE e.stream_id=? AND e.event_type IN ('thread.pinned','thread.settled')
        """, (worker,)).fetchall()
        state, = db.execute("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id=?", (worker,)).fetchone()
        state = json.loads(state)
        assert not state.get("archivedAt") and not state.get("deletedAt")
        if pin:
            assert events == [("thread.pinned", "thread.pin", "accepted")]
            assert state["pinnedAt"] and not state.get("settledAt")
        else:
            assert events == [("thread.settled", "thread.auto-settle", "accepted")]
            assert state["settledAt"] and state["settledOverride"] == "settled"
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
        current, = call("act-as")["projectBots"]
        if pin:
            assert not current["settledWorkers"]
        else:
            history, = current["settledWorkers"]
            assert history["settled"] and history["threadId"] == worker and history["runId"] == decision["runId"]
            transcript = call(f"agent?threadId={worker}&view=messages")
            assert [m["runId"] for m in transcript["items"] if m.get("phase") == "final_answer"] == decision["runs"]
        isolated = root / ("project-tot-" + worker)
        assert (isolated / "isolated-active").exists() and not (isolated / "evidence.txt").exists()
        assert (isolated / "deliveries").read_text().splitlines() == expected
        if apply_worker:
            commit = git("-C", str(isolated), "rev-parse", "HEAD").strip()
            assert git("symbolic-ref", "HEAD").strip() == "refs/heads/main"
            assert git("rev-parse", "HEAD").strip() == commit and git("rev-parse", "HEAD^").strip() == base
            assert git("diff", "--name-only", base, commit).splitlines() == ["marker"]
            assert (project / "marker").read_text() == "review-worker"
            assert not git("status", "--porcelain") and not git("-C", str(isolated), "status", "--porcelain")
        if editable:
            assert (isolated / "marker").read_text() == expected[-1]
            assert git("-C", str(isolated), "diff", "--cached", "--name-only") == ""
            refs = db.execute("""
                SELECT run_id,payload_json->>'ref' FROM orchestration_v2_projection_checkpoints
                WHERE thread_id=? AND status='ready' ORDER BY ordinal_within_scope
            """, (worker,)).fetchall()
            assert [run for run, _ in refs] == [None, *decision["runs"]]
            assert [git("show", ref + ":marker") for _, ref in refs] == ["baseline", *expected], refs
    print(f"Direct review passed with {revision} corrections (editable={editable}, delayed={delayed}, apply={apply_worker})")


def run(corrections, revoke=False, editable=False, delayed=False, stopped=False, pin=False, quick=False, blocked=False, apply_worker=False):
    with tempfile.TemporaryDirectory(prefix="tot-project-review-") as directory:
        child = subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=directory, text=True, stdout=subprocess.PIPE,
                                 env={"PATH": "/usr/bin:/bin", "HOME": directory,
                                      "TOT_BLOOD_CODEX": str(Path(__file__).resolve().with_name("worker_fixture.py"))})
        try:
            url = child.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:")
            check(url, Path(directory), corrections, revoke, editable, delayed, stopped, pin, quick, blocked, apply_worker)
        finally:
            child.terminate()
            child.wait(timeout=5)


if __name__ == "__main__":
    run(False)
    run(False, pin=True)
    run(False, quick=True)
    run(False, blocked=True)
    run(True)
    run(True, revoke=True)
    run(True, editable=True)
    run(True, revoke=True, editable=True)
    run(False, delayed=True)
    run(False, delayed=True, stopped=True)
    run(True, editable=True, delayed=True)
    run(False, editable=True, apply_worker=True)
