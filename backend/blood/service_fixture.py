"""Check a staged native host using disposable state and an offline provider."""
import json
import select
import socket
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

stage = Path(sys.argv[1]).resolve()
release = json.loads((stage / "tot-host-release.json").read_text())
provider = Path(__file__).resolve().with_name("worker_fixture.py")
client = build_opener(ProxyHandler({}))


@contextmanager
def launch(data, cwd=stage, reject=False):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = dict(PATH="/usr/bin:/bin", HOME=str(root), TOT_HOST_RELEASE="1",
               TOT_APP_SERVICE_LEASE="1", TOT_DATA_DIR=str(data), TOT_PORT=str(port),
               TOT_BLOOD_CODEX=str(root / "codex"))
    with subprocess.Popen([stage / "bin/tot-host"], cwd=cwd, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        try:
            if reject:
                assert child.wait(timeout=5) != 0 and not child.stdout.read()
                yield
                return
            assert select.select([child.stdout], [], [], 5)[0]
            assert child.stdout.readline().decode().strip() == origin
            child.stdin.write(b"alive\n")
            child.stdin.flush()

            def call(path, body=None):
                req = Request(origin + "/api/" + path,
                              None if body is None else json.dumps(body).encode(),
                              {"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json"})
                with client.open(req, timeout=5) as response:
                    return json.load(response)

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
    (data / "tot-dev.execution.sqlite").rename(data / "held")
    with launch(data, reject=True):
        assert not (data / "tot-dev.execution.sqlite").exists()
    (data / "tot-dev.execution.sqlite").touch()
    with launch(data, reject=True):
        assert (data / "tot-dev.execution.sqlite").stat().st_size == 0
    print("Native release identity, state isolation, provider selection, lease and reopen passed")
