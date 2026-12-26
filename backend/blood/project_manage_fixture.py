"""Exercise Rune project management endpoints, permissions, response shapes, persistence, and external reference retention."""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

PNG_1X1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360000000020001e221bc330000000049454e44ae426082"
)


def init_repo(path: Path, name: str, origin_url: str | None = None):
    path.mkdir(parents=True, exist_ok=True)
    env = {
        "PATH": "/usr/bin:/bin",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_AUTHOR_NAME": "Tot Test",
        "GIT_AUTHOR_EMAIL": "test@tot.invalid",
        "GIT_COMMITTER_NAME": "Tot Test",
        "GIT_COMMITTER_EMAIL": "test@tot.invalid",
    }
    subprocess.run(["/usr/bin/git", "init", "-q"], cwd=path, env=env, check=True)
    (path / "README.md").write_text(f"# {name}\n", encoding="utf-8")
    subprocess.run(["/usr/bin/git", "add", "README.md"], cwd=path, env=env, check=True)
    subprocess.run(["/usr/bin/git", "commit", "-q", "-m", "init"], cwd=path, env=env, check=True)
    if origin_url:
        subprocess.run(["/usr/bin/git", "remote", "add", "origin", origin_url], cwd=path, env=env, check=True)


def start_host(binary: Path, folder: Path, home: Path):
    proc = subprocess.Popen(
        [str(binary)],
        cwd=str(folder),
        env={"HOME": str(home), "PATH": "/usr/bin:/bin"},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    endpoint = proc.stdout.readline().strip()
    assert endpoint.startswith("http://127.0.0.1:"), f"host failed to start: {endpoint!r}"
    return proc, endpoint


def run_checks(binary: Path):
    with tempfile.TemporaryDirectory(prefix="tot-project-manage-") as tmp:
        root = Path(tmp)
        data_dir = root / "state"
        home_dir = root / "home"
        repos_dir = root / "repos"
        data_dir.mkdir()
        home_dir.mkdir()
        repos_dir.mkdir()

        repo_a = repos_dir / "repo-alpha"
        repo_b = repos_dir / "repo-beta"
        plain_dir = repos_dir / "plain-folder"
        plain_dir.mkdir()
        init_repo(repo_a, "Alpha", "https://github.com/example/alpha.git")
        init_repo(repo_b, "Beta", "git@github.com:example/beta.git")

        # Icons inside repo_a + outside symlink escape test
        (repo_a / "public").mkdir()
        (repo_a / "public" / "favicon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
        (repo_a / "assets").mkdir()
        (repo_a / "assets" / "custom.png").write_bytes(PNG_1X1)
        outside = root / "outside.png"
        outside.write_bytes(PNG_1X1)
        (repo_a / "assets" / "escape.png").symlink_to(outside)

        client = build_opener(ProxyHandler({}))
        proc, origin = start_host(binary, data_dir, home_dir)
        try:
            host_db = sqlite3.connect(data_dir / "tot-dev.sqlite")
            exec_db = sqlite3.connect(data_dir / "tot-dev.execution.sqlite")
            instance = json.loads(
                host_db.execute("SELECT value FROM settings WHERE key='pairing:instanceId'").fetchone()[0]
            )
            env_id = exec_db.execute("SELECT id FROM tot_environment").fetchone()[0]

            def call(path, body=None, auth=None, extra_headers=None, expect_json=True):
                headers = {"Origin": origin, **(auth or {}), **(extra_headers or {})}
                data = None
                if body is not None:
                    headers.setdefault("Content-Type", "application/json")
                    headers.setdefault("X-Tot-Request", "1")
                    data = json.dumps(body).encode()
                req = Request(origin + path, data=data, headers=headers)
                with client.open(req, timeout=8) as res:
                    raw = res.read()
                    return res.status, dict(res.headers.items()), (json.loads(raw) if expect_json and raw else raw)

            def expect_err(path, expected_status, body=None, auth=None, extra_headers=None):
                try:
                    status, _, _ = call(path, body=body, auth=auth, extra_headers=extra_headers, expect_json=False)
                    raise AssertionError(f"Expected {expected_status} for {path}, got {status}")
                except HTTPError as exc:
                    assert exc.code == expected_status, f"{path}: expected {expected_status}, got {exc.code}"
                    headers = dict(exc.headers.items())
                    raw = exc.read()
                    exc.close()
                    return headers, raw

            def pair(access):
                _, _, inv = call("/api/machines/invite", {"origin": origin, "access": access})
                _, _, dev = call("/pairing/exchange", {"code": inv["code"], "deviceLabel": f"Rune-{access}"},
                                 {"X-Tot-Instance": instance})
                return dev, {"Authorization": "Bearer " + dev["accessToken"], "X-Tot-Instance": instance}

            reader, read_auth = pair("read")
            control, full_auth = pair("control")

            # Add projects
            _, _, proj_a = call("/api/projects/add", {"workspaceRoot": str(repo_a), "title": "Alpha"}, full_auth)
            _, _, proj_b = call("/api/projects/add", {"workspaceRoot": str(repo_b), "title": "Beta"}, full_auth)
            _, _, proj_plain = call("/api/projects/add", {"workspaceRoot": str(plain_dir), "title": "Plain"}, full_auth)
            pid_a, pid_b, pid_plain = proj_a["id"], proj_b["id"], proj_plain["id"]

            # Seed external references, import state, memory, goals, artifacts, and run usage
            with host_db:
                seed_settings = {
                    "tot-project-import-connection": {"endpoint": "https://t3.invalid", "expiresAt": 9999999999999, "accessToken": "secret-tok"},
                    "tot-project-import-pending-auth": {"createdAt": 100, "verifier": "secret-ver"},
                    "tot-project-import-source": {"environmentId": "ext-env", "projects": [{"id": "ext-proj"}]},
                    "tot-project-import-completed": {"at": 123456, "endpoint": "https://t3.invalid", "imported": ["ext-proj"], "unavailable": []},
                    "connection:env-old": {"environmentId": "ext-env", "endpoint": "https://t3.invalid"},
                    "discovery:env-old": {"environmentId": "ext-env", "projects": [{"id": "ext-proj"}]},
                    "work-environment:w-ext": "ext-env",
                    "work-worker-environment:w-ext": "ext-env",
                    "work-environment:w-a1": env_id,
                    "work-environment:w-a2": env_id,
                    "request-progress:w-a1": {
                        "workId": "w-a1", "projectId": pid_a, "title": "Ship Alpha API",
                        "stage": "running", "next": ["Write integration tests", "Verify permissions"],
                        "revisions": [{"workId": "w-a1", "at": "2026-12-20T00:00:00Z"}],
                    },
                    "request-progress:w-a2": {
                        "workId": "w-a2", "projectId": pid_a, "title": "Completed task",
                        "stage": "done", "next": ["Should not appear"],
                        "revisions": [{"workId": "w-a2", "at": "2026-12-19T00:00:00Z"}],
                    },
                    "queue": [{"workId": "w-a2", "status": "completed", "completion": "assessed_outcome"}],
                    "workers:w-a1": [{"threadId": "thr-u1", "projectId": pid_a, "environmentId": env_id, "status": "completed"}],
                    "artifacts:w-a1": [
                        {"id": "art-1", "title": "Old Report", "createdAt": "2026-12-20T10:00:00Z"},
                        {"id": "art-2", "title": "New Report", "createdAt": "2026-12-22T10:00:00Z"},
                    ],
                    "run-usage:u1": {"threadId": "thr-u1", "inputTokens": 1200, "outputTokens": 300,
                                     "recordedAt": (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")},
                    "run-usage:u2": {"threadId": "thr-u1", "inputTokens": 400, "outputTokens": 100, "recordedAt": "2020-01-01T00:00:00Z"},
                    "run-usage:other": {"threadId": "thr-other", "inputTokens": 9999, "outputTokens": 9999,
                                        "recordedAt": (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")},
                }
                host_db.executemany(
                    "INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)",
                    [(k, json.dumps(v)) for k, v in seed_settings.items()],
                )
                host_db.executemany(
                    """INSERT INTO work(id,project_id,coordinator_id,request,prompt,status,thread_id,run_id,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?)""",
                    [
                        ("w-ext", "ext-proj", "c", "ext req", "ext prompt", "running", "ext-thread", "ext-run", "2026-12-20T00:00:00Z", "2026-12-20T00:00:00Z"),
                        ("w-a1", pid_a, "c", "ship alpha", "ship alpha", "running", "loc-thread-1", "loc-run-1", "2026-12-21T00:00:00Z", "2026-12-21T00:00:00Z"),
                        ("w-a2", pid_a, "c", "done task", "done task", "completed", "loc-thread-2", "loc-run-2", "2026-12-19T00:00:00Z", "2026-12-19T00:00:00Z"),
                    ],
                )
                host_db.executemany(
                    """INSERT INTO memory_facts(scope,key,category,value,status,source,corrected,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?)""",
                    [
                        (pid_a, "arch.db", "decision", "Use SQLite WAL mode", "current", json.dumps({"kind": "user"}), 1, "2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z"),
                        (pid_a, "secret.leak", "project", "api_key=sk-1234567890abcdef", "current", json.dumps({"kind": "agent"}), 0, "2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z"),
                        (pid_a, "commit.docs", "commitment", "Publish release checklist", "open", json.dumps({"kind": "correction"}), 1, "2026-12-20T00:00:00Z", "2026-12-22T00:00:00Z"),
                    ],
                )
                host_db.executemany(
                    """INSERT INTO memory_journal(id,scope,kind,text,source,created_at) VALUES(?,?,?,?,?,?)""",
                    [
                        ("n1", pid_a, "result", "Merged initial schema", "{}", "2026-12-22T01:00:00Z"),
                        ("n2", pid_a, "unfinished", "Verify permissions", "{}", "2026-12-22T02:00:00Z"),
                        ("n3", pid_a, "unfinished", "Check icon caching", "{}", "2026-12-22T03:00:00Z"),
                        ("n4", pid_a, "observation", "Bearer abcdefghijklmnop", "{}", "2026-12-22T04:00:00Z"),
                    ],
                )

            # 1. GET /api/project-icon (read scope, ETag/304, versioned immutable cache, 404 headers)
            status, headers, raw = call(f"/api/project-icon?{urlencode({'projectId': pid_a})}", auth=read_auth, expect_json=False)
            assert status == 200 and raw == b"<svg xmlns='http://www.w3.org/2000/svg'/>"
            assert headers.get("Content-Type") == "image/svg+xml"
            assert headers.get("Content-Security-Policy") == "default-src 'none'; sandbox"
            assert headers.get("Cache-Control") == "private, no-cache"
            assert headers.get("Vary") == "Origin, Authorization, Cookie"
            assert headers.get("X-Tot-Instance") == instance
            etag = headers["ETag"]
            version = etag.strip('"')
            headers_304, raw_304 = expect_err(
                f"/api/project-icon?{urlencode({'projectId': pid_a})}",
                304, auth=read_auth, extra_headers={"If-None-Match": etag},
            )
            assert raw_304 == b"" and headers_304.get("X-Tot-Instance") == instance and headers_304.get("ETag") == etag
            status, headers, raw = call(
                f"/api/project-icon?{urlencode({'projectId': pid_a, 'environmentId': env_id, 'version': version})}",
                auth=read_auth, expect_json=False,
            )
            assert status == 200 and headers.get("Cache-Control") == "private, max-age=31536000, immutable"
            err_headers, _ = expect_err(f"/api/project-icon?{urlencode({'projectId': pid_a, 'version': 'wrong'})}", 404, auth=read_auth)
            assert err_headers.get("X-Tot-Instance") == instance
            expect_err(f"/api/project-icon?{urlencode({'projectId': pid_a, 'environmentId': 'other'})}", 404, auth=read_auth)
            expect_err(f"/api/project-icon?{urlencode({'projectId': pid_b})}", 404, auth=read_auth)

            # 2. POST /api/projects/preferences (permissions, read-only no-write, optimistic revision, icon validation, persistence)
            expect_err("/api/projects/preferences", 403, body={"projectId": pid_a}, auth=read_auth)
            before_ver = host_db.execute("PRAGMA data_version").fetchone()
            status, headers, prof = call("/api/projects/preferences", {"projectId": pid_a}, full_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            assert prof["projectId"] == pid_a and prof["title"] == "Alpha" and prof["icon"] == ""
            assert prof["checkout"] == "inherit" and prof["pull"] is None and prof["actions"] == []
            assert host_db.execute("PRAGMA data_version").fetchone() == before_ver

            # Stale revision & symlink icon rejected
            expect_err("/api/projects/preferences", 400, body={
                "projectId": pid_a, "change": {"kind": "checkout", "value": "worktree", "revision": "stale"},
            }, auth=full_auth)
            expect_err("/api/projects/preferences", 400, body={
                "projectId": pid_a, "change": {"kind": "identity", "title": "Alpha", "icon": "assets/escape.png", "revision": prof["revision"]},
            }, auth=full_auth)

            # Identity update with valid in-repo PNG
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a,
                "change": {"kind": "identity", "title": "Alpha Renamed", "icon": "assets/custom.png", "revision": prof["revision"]},
            }, full_auth)
            assert prof["title"] == "Alpha Renamed" and prof["icon"] == "assets/custom.png"
            status, headers, raw = call(f"/api/project-icon?{urlencode({'projectId': pid_a})}", auth=read_auth, expect_json=False)
            assert status == 200 and raw == PNG_1X1 and headers.get("Content-Type") == "image/png"

            # Checkout, pull, addAction, removeAction, inheritActions
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a, "change": {"kind": "checkout", "value": "worktree", "revision": prof["revision"]},
            }, full_auth)
            assert prof["checkout"] == "worktree"
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a, "change": {"kind": "pull", "value": True, "revision": prof["revision"]},
            }, full_auth)
            assert prof["pull"] is True
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a, "change": {"kind": "addAction", "name": "Test", "command": "npm test", "revision": prof["revision"]},
            }, full_auth)
            assert len(prof["actions"]) == 1 and prof["actions"][0]["name"] == "Test" and prof["actions"][0]["command"] == "npm test"
            action_id = prof["actions"][0]["id"]
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a, "change": {"kind": "removeAction", "id": action_id, "revision": prof["revision"]},
            }, full_auth)
            assert prof["actions"] == []
            _, _, prof = call("/api/projects/preferences", {
                "projectId": pid_a, "change": {"kind": "addAction", "name": "Build", "command": "make build", "revision": prof["revision"]},
            }, full_auth)
            assert len(prof["actions"]) == 1

            # 3. GET /api/workbench/brief (read scope, verified origin, response shape, secret redaction, read-only)
            expect_err(f"/api/workbench/brief?{urlencode({'projectId': pid_a})}", 403,
                       auth=read_auth, extra_headers={"Origin": "https://evil.invalid"})
            expect_err(f"/api/workbench/brief?{urlencode({'projectId': 'unknown-proj'})}", 400, auth=read_auth)
            before_ver = host_db.execute("PRAGMA data_version").fetchone()
            status, headers, brief = call(f"/api/workbench/brief?{urlencode({'projectId': pid_a})}", auth=read_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            assert brief["projectId"] == pid_a and brief["title"] == "Alpha Renamed"
            assert [f["key"] for f in brief["direction"]] == ["arch.db"] and brief["direction"][0]["fromUser"] is True
            assert [c["key"] for c in brief["commitments"]] == ["commit.docs"]
            assert len(brief["goals"]) == 1 and brief["goals"][0]["title"] == "Ship Alpha API" and brief["goals"][0]["stage"] == "running"
            assert brief["suggestions"] == ["Write integration tests", "Verify permissions", "Check icon caching", "Publish release checklist"]
            assert [n["id"] for n in brief["recent"]] == ["n3", "n2", "n1"]
            assert [o["id"] for o in brief["outputs"]] == ["art-2", "art-1"]
            assert brief["usage"] == {
                "last7Days": {"turns": 1, "inputTokens": 1200, "outputTokens": 300},
                "allTime": {"turns": 2, "inputTokens": 1600, "outputTokens": 400},
                "threads": 1,
            }
            assert "sk-1234567890" not in json.dumps(brief) and "Bearer" not in json.dumps(brief)
            assert host_db.execute("PRAGMA data_version").fetchone() == before_ver

            # 4. POST /api/projects/group (permissions, validation, git checkout creation, idempotency)
            expect_err("/api/projects/group", 403, body={"title": "Pair", "projectIds": [pid_a, pid_b]}, auth=read_auth)
            expect_err("/api/projects/group", 400, body={"title": "Solo", "projectIds": [pid_a]}, auth=full_auth)
            expect_err("/api/projects/group", 400, body={"title": "Dup", "projectIds": [pid_a, pid_a]}, auth=full_auth)
            expect_err("/api/projects/group", 400, body={"title": "NonGit", "projectIds": [pid_a, pid_plain]}, auth=full_auth)
            status, headers, grp = call("/api/projects/group", {"title": "Alpha + Beta", "projectIds": [pid_a, pid_b]}, full_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            assert grp["id"].startswith("tot-group:") and grp["title"] == "Alpha + Beta"
            grp_root = Path(grp["workspaceRoot"])
            assert (grp_root / "alpha" / "README.md").is_file() and (grp_root / "beta" / "README.md").is_file()
            manifest = json.loads((grp_root.parent / "members.json").read_text(encoding="utf-8"))
            assert len(manifest["members"]) == 2 and manifest["environment"] == env_id
            # Idempotent retry returns same group; grouping a group is rejected
            _, _, grp2 = call("/api/projects/group", {"title": "Alpha + Beta", "projectIds": [pid_b, pid_a]}, full_auth)
            assert grp2["id"] == grp["id"]
            expect_err("/api/projects/group", 400, body={"title": "Nested", "projectIds": [grp["id"], pid_a]}, auth=full_auth)

            # 5. POST /api/projects/import/disconnect (permissions, credential clearing, external ref preservation)
            expect_err("/api/projects/import/disconnect", 403, body={}, auth=read_auth)
            status, headers, disc = call("/api/projects/import/disconnect", {}, full_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            assert disc["connected"] is False and disc["endpoint"] is None
            assert disc["projectCount"] == 1 and disc["state"] == "disconnected"
            assert disc["lastImport"]["imported"] == 1
            assert "secret" not in json.dumps(disc)

            # 6. POST /api/projects/delete (permissions, confirmTitle, active-work guard, thread soft-delete, tombstone, retry, re-add)
            expect_err("/api/projects/delete", 403, body={"projectId": pid_b, "confirmTitle": "Beta"}, auth=read_auth)
            expect_err("/api/projects/delete", 400, body={"projectId": pid_b, "confirmTitle": "Wrong"}, auth=full_auth)

            # Add one active thread + one archived thread + one active run to proj_b
            with exec_db:
                for tid, archived in [("thr-b-active", None), ("thr-b-arch", "2026-12-20T00:00:00Z")]:
                    payload = json.dumps({
                        "id": tid, "projectId": pid_b, "title": tid, "providerInstanceId": "codex",
                        "runtimeMode": "approval-required", "interactionMode": "default",
                        "createdAt": "2026-12-20T00:00:00Z", "updatedAt": "2026-12-20T00:00:00Z",
                        "archivedAt": archived, "deletedAt": None,
                    })
                    exec_db.execute(
                        """INSERT INTO orchestration_v2_projection_threads
                           (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,
                            created_at,updated_at,archived_at,deleted_at,payload_json,provider_instance_id)
                           VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (tid, pid_b, tid, "codex", "approval-required", "default",
                         "2026-12-20T00:00:00Z", "2026-12-20T00:00:00Z", archived, None, payload, "codex"),
                    )
                exec_db.execute(
                    """INSERT INTO orchestration_v2_projection_runs
                       (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
                       VALUES('run-b-1','thr-b-active',1,'codex','codex','running','2026-12-20T00:00:00Z','{}')"""
                )
            expect_err("/api/projects/delete", 409, body={"projectId": pid_b, "confirmTitle": "Beta"}, auth=full_auth)

            # Complete the run so delete can proceed
            with exec_db:
                exec_db.execute("UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='run-b-1'")
                exec_db.execute("""UPDATE orchestration_v2_projection_threads
                    SET payload_json=json_set(payload_json,'$.historyOrigin','external')
                    WHERE thread_id='thr-b-arch'""")
            expect_err("/api/projects/delete", 409, body={"projectId": pid_b, "confirmTitle": "Beta"}, auth=full_auth)
            assert exec_db.execute("SELECT count(*) FROM orchestration_v2_projection_threads WHERE project_id=? AND deleted_at IS NULL", (pid_b,)).fetchone()[0] == 2
            with exec_db:
                exec_db.execute("""UPDATE orchestration_v2_projection_threads
                    SET payload_json=json_remove(payload_json,'$.historyOrigin')
                    WHERE thread_id='thr-b-arch'""")
            status, headers, deleted = call("/api/projects/delete", {"projectId": pid_b, "confirmTitle": "Beta"}, full_auth)
            assert status == 200 and headers.get("X-Tot-Instance") == instance
            assert deleted == {"projectId": pid_b, "deletedThreads": 2}
            assert repo_b.is_dir()  # Folder stays on disk!
            # Both threads soft-deleted in execution DB and project marked deleted
            assert exec_db.execute(
                "SELECT count(*) FROM orchestration_v2_projection_threads WHERE project_id=? AND deleted_at IS NULL",
                (pid_b,),
            ).fetchone()[0] == 0
            assert exec_db.execute(
                "SELECT count(*) FROM orchestration_events WHERE event_type='thread.deleted' AND stream_id IN ('thr-b-active','thr-b-arch')"
            ).fetchone()[0] == 2
            assert exec_db.execute(
                "SELECT deleted_at FROM projection_projects WHERE project_id=?", (pid_b,)
            ).fetchone()[0] is not None
            # Idempotent retry converges
            _, _, retry_del = call("/api/projects/delete", {"projectId": pid_b, "confirmTitle": "Beta"}, full_auth)
            assert retry_del == {"projectId": pid_b, "deletedThreads": 0}
            # Re-adding repo_b gets a fresh generation projectId (never reusing tombstoned pid_b)
            _, _, readded = call("/api/projects/add", {"workspaceRoot": str(repo_b), "title": "Beta 2"}, full_auth)
            assert readded["id"] != pid_b and readded["id"].startswith("tot-project:")

            # External environment/thread/run references stayed untouched
            assert host_db.execute("SELECT thread_id,run_id,status FROM work WHERE id='w-ext'").fetchone() == (
                "ext-thread", "ext-run", "running"
            )
            assert json.loads(
                host_db.execute("SELECT value FROM settings WHERE key='connection:env-old'").fetchone()[0]
            )["environmentId"] == "ext-env"

            # Revoked device rejected on all new routes
            call("/api/machines/revoke", {"deviceId": reader["deviceId"]}, full_auth)
            expect_err(f"/api/project-icon?{urlencode({'projectId': pid_a})}", 401, auth=read_auth)
            expect_err(f"/api/workbench/brief?{urlencode({'projectId': pid_a})}", 401, auth=read_auth)
            host_db.close()
            exec_db.close()
        finally:
            proc.terminate()
            proc.wait(timeout=5)

        # 7. Persistence across Blood host restart
        proc2, origin2 = start_host(binary, data_dir, home_dir)
        try:
            def call2(path, body=None, auth=None):
                headers = {"Origin": origin2, **(auth or {})}
                data = None
                if body is not None:
                    headers["Content-Type"] = "application/json"
                    headers["X-Tot-Request"] = "1"
                    data = json.dumps(body).encode()
                with client.open(Request(origin2 + path, data=data, headers=headers), timeout=8) as res:
                    return json.load(res)

            projects_after = call2("/api/projects")
            ids_after = {p["id"] for p in projects_after["projects"]}
            assert pid_a in ids_after and grp["id"] in ids_after and readded["id"] in ids_after and pid_b not in ids_after
            assert projects_after["importSource"]["state"] == "disconnected"
            prof_after = call2("/api/projects/preferences", {"projectId": pid_a})
            assert prof_after["title"] == "Alpha Renamed" and prof_after["icon"] == "assets/custom.png"
            assert prof_after["checkout"] == "worktree" and prof_after["pull"] is True
            assert len(prof_after["actions"]) == 1 and prof_after["actions"][0]["name"] == "Build"
        finally:
            proc2.terminate()
            proc2.wait(timeout=5)

    print("Project preferences, delete, group, icon, import disconnect, brief, permissions and restart persistence passed")


if __name__ == "__main__":
    run_checks(Path(sys.argv[1]).resolve())
