"""Check a staged native host using disposable state and an offline provider."""
import json
import select
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

stage = Path(sys.argv[1]).resolve()
release = json.loads((stage / "tot-host-release.json").read_text())
provider = Path(__file__).resolve().with_name("worker_fixture.py")
client = build_opener(ProxyHandler({}))


@contextmanager
def launch(data, cwd=stage, reject=False, controlled=False):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = dict(PATH="/usr/bin:/bin", HOME=str(root), TOT_HOST_RELEASE="1",
               TOT_APP_SERVICE_LEASE="1", TOT_DATA_DIR=str(data), TOT_PORT=str(port),
               TOT_BLOOD_CODEX=str(root / "codex"))
    if controlled:
        env["TOT_NATIVE_QUIT"] = "1"
    parent, peer = socket.socketpair()
    parent.settimeout(5)
    with parent, peer, subprocess.Popen([stage / "bin/tot-host"], cwd=cwd, env=env,
                                        stdin=peer if controlled else subprocess.PIPE,
                                        stdout=subprocess.PIPE) as child:
        peer.close()
        try:
            if reject:
                assert child.wait(timeout=5) != 0 and not child.stdout.read()
                yield
                return
            assert select.select([child.stdout], [], [], 5)[0]
            assert child.stdout.readline().decode().strip() == origin
            if not controlled:
                child.stdin.write(b"alive\n")
                child.stdin.flush()

            def call(path, body=None):
                req = Request(origin + "/api/" + path,
                              None if body is None else json.dumps(body).encode(),
                              {"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json"})
                with client.open(req, timeout=5) as response:
                    return json.load(response)

            if controlled:
                yield call, parent
            else:
                yield call
                assert child.poll() is None
                child.stdin.close()
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()


with tempfile.TemporaryDirectory(prefix="tot-native-") as folder:
    root = Path(folder)
    (root / "codex").symlink_to(provider)
    data = root / "state"
    (root / "tot-host-release.json").write_text("{}")
    with launch(data, cwd=root, reject=True):
        assert not data.exists()
    legacy = root / "legacy"
    legacy.mkdir(mode=0o700)
    (legacy / "tot.sqlite").write_bytes(b"keep")
    with launch(legacy, reject=True):
        assert list(legacy.iterdir()) == [legacy / "tot.sqlite"]
        assert (legacy / "tot.sqlite").read_bytes() == b"keep"
    with launch(data) as call:
        info = call("machines?identity=1")
        assert info["host"] == {key: release[key] for key in ("version", "sourceCommit")}
        assert info["instanceId"] and info["projectExecution"] == "tot"
        assert info["chatEnvironmentId"] and info["workerEnvironmentId"] == info["chatEnvironmentId"]
        machines = call("machines")
        assert machines["instanceId"] == info["instanceId"] and machines["devices"] == []
        assert all(machines["host"][k] == info["host"][k] for k in ("version", "sourceCommit"))
        environments = call("environments")
        assert environments["local"]["environmentId"] == info["workerEnvironmentId"]
        assert environments["environments"][0]["version"] == release["version"]
        assert call("host-links") == {"origin": machines["host"]["endpoint"], "hosts": []}
        assert data.stat().st_mode & 0o077 == 0
        with launch(data, reject=True):
            assert call("machines?identity=1") == info
        setup = call("chat/setup", {})
        assert setup["installed"]["environmentId"] == info["chatEnvironmentId"]
        assert setup["installed"]["sourceCommit"] == release["sourceCommit"]
        assert setup["catalog"]
        call("chat/selection", dict(providerId="codex", modelId="offline", runtimeMode="approval-required"))
    def selection():
        with sqlite3.connect((data / "tot-dev.sqlite").as_uri() + "?mode=ro", uri=True) as db:
            return db.execute("SELECT value FROM settings WHERE key='chat-selection'").fetchone()[0]

    saved = selection()
    with launch(data) as call:
        assert call("chat/setup", {})["installed"] == setup["installed"]
        assert selection() == saved
        assert call("machines?identity=1") == info
    execution = data / "tot-dev.execution.sqlite"
    with launch(data, controlled=True) as (call, lease):
        query = f"quit {info['instanceId']}\n".encode()

        def refused():
            lease.sendall(query)
            assert lease.recv(1) == b"N"
            assert call("machines?identity=1") == info

        workspace = data / "tot-dev.execution/workspace"
        call("message", {"id": "request-00000001", "text": "model-held"})
        deadline = time.monotonic() + 6
        while not (workspace / "deliveries").exists():
            assert time.monotonic() < deadline
            time.sleep(0.03)
        refused()
        (workspace / "release-model-held").touch()
        with sqlite3.connect(data / "tot-dev.sqlite") as host:
            deadline = time.monotonic() + 6
            while host.execute("SELECT status FROM work WHERE id='request-00000001'").fetchone() != ("completed",):
                assert time.monotonic() < deadline
                time.sleep(0.03)
        assert (workspace / "deliveries").read_text().splitlines() == ["model-held"]
        with sqlite3.connect(execution) as db:
            runs = "orchestration_v2_projection_runs"
            db.execute(f"""INSERT INTO {runs}(run_id,thread_id,ordinal,provider,provider_instance_id,
                       status,requested_at,payload_json) VALUES('held','test',1,'codex','codex',
                       'queued','now','{{"queueHeld":true}}')""")
            db.commit()
            refused()
            db.execute(f"UPDATE {runs} SET status='running' WHERE run_id='held'")
            db.commit()
            refused()
            db.execute(f"UPDATE {runs} SET status='completed' WHERE run_id='held'")
            db.execute("""INSERT INTO tot_pending_inputs(key,environment_id,thread_id,run_id,
                       request_id,schema_hash,questions,title,created_at,status)
                       VALUES('key',?,'test','held','req','hash','[]','Decision','now','pending')""",
                       (info["chatEnvironmentId"],))
            db.commit()
            refused()
            db.execute("UPDATE tot_pending_inputs SET status='answered' WHERE key='key'")
            db.commit()
        lease.sendall(query)
        assert lease.recv(1) == b"Y"
        lease.sendall(b"X")
        assert lease.recv(1) == b"N"
        assert call("machines?identity=1") == info
        lease.sendall(query)
        assert lease.recv(1) == b"Y"
        lease.sendall(b"C")
        assert lease.recv(1) == b"D"
    with launch(data) as call:
        assert call("machines?identity=1") == info
        with sqlite3.connect(execution) as db:
            assert not db.execute("SELECT * FROM tot_quit_guard").fetchall()
    (data / "tot-dev.execution.sqlite").rename(data / "held")
    with launch(data, reject=True):
        assert not (data / "tot-dev.execution.sqlite").exists()
    (data / "tot-dev.execution.sqlite").touch()
    with launch(data, reject=True):
        assert (data / "tot-dev.execution.sqlite").stat().st_size == 0
    print("Native release identity, state isolation, provider selection, busy refusal, idle quit and reopen passed")
