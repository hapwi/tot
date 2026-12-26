"""Exercise Rune's host and device reads with disposable credentials and retained references."""
import json
import socket
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


def check(origin, db):
    client = build_opener(ProxyHandler({}))

    def read(path, body=None, auth=None):
        request = Request(origin + path, None if body is None else json.dumps(body).encode(), headers={
            "Origin": origin, "Content-Type": "application/json", "X-Tot-Request": "1", **(auth or {})})
        with client.open(request, timeout=4) as response:
            if not body:
                assert "no-store" in response.headers["Cache-Control"]
                assert response.headers["X-Tot-Instance"] == instance
            return json.load(response)

    instance = json.loads(db.execute("SELECT value FROM settings WHERE key='pairing:instanceId'").fetchone()[0])
    initial = read("/api/machines")
    assert initial["instanceId"] == instance and initial["devices"] == []
    assert initial["host"]["name"] == socket.gethostname() and initial["host"]["endpoint"] == origin
    assert initial["host"]["currentDeviceId"] is None and initial["host"]["canManageDevices"]
    assert "devices" not in read("/api/machines?identity=1")
    env = initial["chatEnvironmentId"]
    assert env == initial["workerEnvironmentId"] and initial["projectExecution"] == "tot"

    def pair(access):
        invitation = read("/api/machines/invite", {"origin": origin, "access": access})
        device = read("/pairing/exchange", {"code": invitation["code"], "deviceLabel": "Laptop"},
                      {"X-Tot-Instance": instance})
        return device, {"Authorization": "Bearer " + device["accessToken"], "X-Tot-Instance": instance}

    reader, auth = pair("read")
    control, full = pair("control")
    for device, token, allowed in [(reader, auth, False), (control, full, True)]:
        machines = read("/api/machines", auth=token)
        assert machines["host"]["currentDeviceId"] == device["deviceId"]
        assert machines["host"]["canManageHost"] == machines["host"]["canManageDevices"] == allowed
        assert machines["devices"] == [{k: v for k, v in d.items() if k != "accessToken"} for d in (reader, control)]
        assert "tokenHash" not in str(machines)
    assert read("/api/host-links", auth=auth) == {"origin": origin, "hosts": []}
    remote = "https://remote.invalid"
    link = dict(id="host-a", instanceId="i", environmentId="other", endpoint=remote, label="Home",
                expiresAt=None, origin=origin, scopes=control["scopes"], deviceId="private", accessToken="private")
    settings = {
        "tot-host-links": [link, dict(link, id="host-b", scopes=["read"], origin=remote), dict(link, id="host-c", expiresAt=1)],
        "environment-registry": dict(version=1, remotes=[
            dict(slot="env-a", label="Previous T3 work", endpoint=remote, enabled=False),
            dict(slot="env-b", label="Unpaired", endpoint="https://new.invalid", enabled=True)]),
        "connection:env-a": dict(environmentId="other", expiresAt=1, accessToken="private", endpoint=remote),
        "discovery:env-a": dict(projects=[{"id": "repo"}]),
        "pendingAuth:env-b": dict(createdAt=1, verifier="private"),
        "work-environment:saved": env, "work-worker-environment:saved": "other",
        "work-environment:local": env, "work-worker-environment:local": None,
    }
    with db:
        db.executemany("INSERT INTO settings(key,value) VALUES(?,?)", [(k, json.dumps(v)) for k, v in settings.items()])
        db.executemany("""INSERT INTO work(id,project_id,coordinator_id,request,prompt,status,thread_id,run_id,
            created_at,updated_at) VALUES(?,'p','c','private','private','running',?,?,'now','now')""",
            [("saved", "external-thread", "external-run"), ("local", "local-thread", "local-run")])
    before = db.execute("PRAGMA data_version").fetchone()
    links = read("/api/host-links", auth=auth)
    assert "private" not in str(links)
    assert [(row["control"], row["available"]) for row in links["hosts"]] == [(True, True), (False, False), (True, False)]
    view = read("/api/environments", auth=auth)
    assert "private" not in str(view)
    assert view["local"] == {"environmentId": env, "connected": True, "enabled": True}
    primary, old, new = view["environments"]
    assert primary["authorized"] and primary["workCount"] == 1
    assert old["historical"] and old["environmentId"] == "other" and not old["authorized"]
    assert old["projectCount"] == old["workCount"] == 1 and not new["connected"]
    assert view["pending"] == [dict(slot="env-b", label="Unpaired", endpoint="https://new.invalid", expired=True)]
    assert db.execute("PRAGMA data_version").fetchone() == before
    for path, body, grant, expected in [
            ("local", {"enabled": False}, auth, 403),
            ("local", {"enabled": "false"}, full, 400),
            ("enable", {"enabled": True, "slot": "env-a"}, full, 409),
            ("enable", {"enabled": True, "slot": "missing"}, full, 404)]:
        try:
            read("/api/environments/" + path, body, grant)
            raise AssertionError("Invalid toggle accepted")
        except HTTPError as exc:
            assert exc.code == expected
            exc.close()
    assert read("/api/environments/local", {"enabled": False}, full) == {"ok": True}
    assert read("/api/environments/enable", {"enabled": False, "slot": "env-b"}, full) == {"ok": True}
    changed = read("/api/environments")
    assert not changed["local"]["enabled"] and not changed["environments"][0]["enabled"]
    assert not changed["environments"][2]["enabled"] and changed["environments"][1] == old
    assert db.execute("SELECT thread_id,run_id,status FROM work WHERE id='saved'").fetchone() == (
        "external-thread", "external-run", "running")
    read("/api/machines/revoke", {"deviceId": reader["deviceId"]}, full)
    for path in ["/api/machines", "/api/environments", "/api/host-links"]:
        for headers in [auth, {**full, "X-Tot-Instance": "other"}]:
            try:
                read(path, auth=headers)
                raise AssertionError("Accepted invalid device")
            except HTTPError as exc:
                assert exc.code == 401
                exc.close()
    assert read("/api/machines", auth=full)["devices"][0]["revokedAt"] > 0


with tempfile.TemporaryDirectory(prefix="tot-devices-") as folder:
    with subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=folder, env={"HOME": folder},
                          stdout=subprocess.PIPE, text=True) as child:
        try:
            endpoint = child.stdout.readline().strip()
            assert endpoint.startswith("http://127.0.0.1:")
            with sqlite3.connect(Path(folder) / "tot-dev.sqlite") as host:
                check(endpoint, host)
        finally:
            child.terminate()
            child.wait(timeout=5)
    print("Machine identity, device grants, retained environments, host links and revocation passed")
