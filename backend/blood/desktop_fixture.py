"""Exercise the Linux desktop archive with a private owner and offline Codex."""
import hashlib
import json
import select
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import zipfile
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

artifact = json.loads(Path(sys.argv[1]).read_text())
manifest = json.loads(Path(artifact["manifestPath"]).read_text())
peer = Path(__file__).resolve().with_name("worker_fixture.py")
assert manifest["hostProgram"] == "blood-v1" and manifest["serviceMode"] == "supervised-native"
assert manifest["platform"] == "linux" and manifest["arch"] == "x64"
archive = Path(artifact["archive"])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == manifest["sha256"] == artifact["sha256"]
client = build_opener(ProxyHandler({}))


def unpack(root):
    prefix = "Tot-linux-x64/"
    host = "resources/app/host/"
    files = {"bin/tot-host", "tot-host-release.json", "LICENSE", "backend-LICENSE", "Blood-NOTICES.txt"}
    with zipfile.ZipFile(archive) as package:
        entries = [e.filename for e in package.infolist() if not e.is_dir()]
        assert len(entries) == len(set(entries))
        assert {e.removeprefix(prefix + host) for e in entries if e.startswith(prefix + host)} == files
        assert not any(e.endswith("/bin/node") or "/runtime/tot-chat/" in e for e in entries)
        for entry in ["tot", "tot-source.json", *(host + file for file in files)]:
            path = root / entry
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(package.read(prefix + entry))
            if entry in ("tot", host + "bin/tot-host"):
                assert package.getinfo(prefix + entry).external_attr >> 16 & 0o111
                path.chmod(0o700)
    release = json.loads((root / host / "tot-host-release.json").read_text())
    assert release["sourceCommit"] == artifact["sourceCommit"] == json.loads((root / "tot-source.json").read_text())["sourceCommit"]
    assert release["sourceDigest"] == manifest["hostSourceDigest"]
    assert hashlib.sha256((root / "tot").read_bytes()).hexdigest() == manifest["executableSha256"]
    assert hashlib.sha256((root / host / "bin/tot-host").read_bytes()).hexdigest() == release["binarySha256"]
    return root / host


@contextmanager
def supervisor():
    env = dict(HOME=str(home), PATH=str(tools), XDG_DATA_HOME=str(home / "data"),
               XDG_CONFIG_HOME=str(home / "config"), TMPDIR=str(home))
    with subprocess.Popen([desktop / "tot", "--host-supervisor", directory], cwd=desktop,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as owner:
        def exchange(op=None):
            if op:
                owner.stdin.write(json.dumps(op).encode() + b"\n")
                owner.stdin.flush()
            assert select.select([owner.stdout], [], [], 25)[0], "owner reply timed out"
            return json.loads(owner.stdout.readline())

        try:
            assert exchange() == {"Ok": None}
            yield exchange
        finally:
            owner.stdin.close()
            try:
                assert owner.wait(timeout=40) == 0
            except subprocess.TimeoutExpired:
                owner.kill()
                raise


def call(path, body=None):
    origin = receipt["origin"]
    req = Request(origin + "/api/" + path, None if body is None else json.dumps(body).encode(),
                  {"Origin": origin, "Content-Type": "application/json", "X-Tot-Request": "1"})
    with client.open(req, timeout=2) as response:
        return json.load(response)


def identity():
    return call("machines?identity=1")


with tempfile.TemporaryDirectory(prefix="tot-zip-") as folder:
    home = Path(folder)
    desktop = home / "app"
    bundle = unpack(desktop)
    tools = home / ".local/bin"
    tools.mkdir(parents=True)
    (tools / "codex").symlink_to(peer)
    (tools / "python3").symlink_to(sys.executable)
    base = home / "data/tot-host"
    directory = base / "supervisor"
    with supervisor() as exchange:
        result = exchange({"Install": {"bundle": str(bundle), "diagnostic": str(home / "log"), "stable_return": False}})
        assert result == {"Ok": None}, result
        receipt = json.loads((base / "installation.json").read_text())
        assert receipt["runtime"] == "blood" and receipt["origin"] == "http://127.0.0.1:4317"
        info = identity()
        assert info["host"]["sourceCommit"] == artifact["sourceCommit"]
        assert all(info[k] == receipt[k] for k in ("instanceId", "chatEnvironmentId", "workerEnvironmentId"))
        assert "Err" in exchange({"PrepareQuit": {"instance": "wrong", "bundle": None}})
        assert identity() == info
        quit_request = {"PrepareQuit": {"instance": info["instanceId"], "bundle": None}}
        call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": "approval-required"})
        data = Path(receipt["dataDir"])
        assert data.is_relative_to(base)
        workspace = data / "tot-dev.execution/workspace"
        call("message", {"id": "request-00000001", "text": "model-held"})
        deadline = time.monotonic() + 6
        while not (workspace / "deliveries").exists():
            assert time.monotonic() < deadline
            time.sleep(0.03)
        assert "Err" in exchange(quit_request)
        (workspace / "release-model-held").touch()
        with sqlite3.connect((data / "tot-dev.sqlite").as_uri() + "?mode=ro", uri=True) as host:
            deadline = time.monotonic() + 6
            while host.execute("SELECT status FROM work WHERE id='request-00000001'").fetchone() != ("completed",):
                assert time.monotonic() < deadline
                time.sleep(0.03)
        assert exchange(quit_request) == {"Ok": None}
    assert not (directory / "tot-local.service.pid").exists()
    with supervisor() as exchange:
        with socket.socket(socket.AF_UNIX) as control:
            control.settimeout(5)
            control.connect(str(directory / "supervisor.sock"))
            control.sendall(b'{"action":"start","unit":"tot-local.service"}\n')
            assert json.loads(control.makefile("rb").readline())["status"] == "active"
        deadline = time.monotonic() + 5
        while True:
            try:
                assert identity() == info
                break
            except OSError:
                assert time.monotonic() < deadline
                time.sleep(0.05)
        assert exchange(quit_request) == {"Ok": None}
    assert (workspace / "deliveries").read_text().splitlines() == ["model-held"]
    print("Archive, Rune owner, offline setup and chat, busy refusal, idle quit and reopen passed")
