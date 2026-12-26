"""Exercise Rune's saved file workflow using temporary stores and an offline provider."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request


@contextmanager
def host(root):
    peer = Path(__file__).resolve().with_name("worker_fixture.py")
    client = build_opener(ProxyHandler({}))
    child = subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=root, text=True, stdout=subprocess.PIPE,
                             env={"PATH": "/usr/bin:/bin", "HOME": str(root), "TOT_BLOOD_CODEX": str(peer)})
    try:
        origin = child.stdout.readline().strip()
        assert origin.startswith("http://127.0.0.1:")

        def call(path, body=None, status=200):
            headers = {"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json"}
            if isinstance(body, bytes):
                headers.update({"Content-Type": "application/octet-stream", "X-Tot-File-Name": "notes.dat"})
            elif body is not None:
                body = json.dumps(body).encode()
            try:
                response = client.open(Request(origin + "/api/" + path, body, headers), timeout=5)
            except HTTPError as error:
                response = error
            with response:
                data = response.read()
                assert response.status == status, (path, response.status, data[:200])
                if status < 400:
                    return data if path.startswith("photo?") else json.loads(data)
        yield call
    finally:
        child.terminate()
        child.wait(timeout=5)


with tempfile.TemporaryDirectory(prefix="tot-stash-file-") as directory:
    root = Path(directory)
    route = "prompt-stash/file"
    payload = bytes(range(256)) * 32
    with host(root) as call:
        call("chat/selection", {"providerId": "codex", "modelId": "offline", "runtimeMode": "approval-required"})
        photo = call("photos", payload, 201)
        save = {"action": "save", "photoId": photo["id"]}
        with sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
            original, = db.execute("SELECT owner FROM tot_photos WHERE id=?", (photo["id"],)).fetchone()
            db.execute("UPDATE tot_photos SET owner=json_set(owner,'$[3]','foreign-device')")
        call(route, save, 409)
        with sqlite3.connect(root / "tot-dev.execution.sqlite") as db:
            db.execute("UPDATE tot_photos SET owner=?", (original,))
        saved = call(route, save)
        assert saved == call(route, save)
        assert saved["sizeBytes"] == len(payload) and saved["name"] == "notes.dat"
        assert saved["id"] == photo["id"] and saved["attachmentId"] != photo["id"]
        entry = dict(id="prompt", prompt="inspect", files=[saved], createdAt="2026-01-01T00:00:00Z",
                     attachments=[], droppedImageNames=[])
        restore = {"action": "restore", "promptId": "prompt", "fileId": saved["id"]}
        call(route, restore, 409)
        call("prompt-stash", {"put": [entry]})
        call("photo/discard", {"id": photo["id"]})
        call(route, save, 409)
    with host(root) as call:
        call(route, {**restore, "promptId": "another"}, 409)
        call("prompt-stash", {"put": [{**entry, "files": [{**saved, "sizeBytes": 1}]}]})
        call(route, restore, 409)
        call("prompt-stash", {"put": [entry]})
        first, second = call(route, restore), call(route, restore)
        assert len({first["id"], second["id"], photo["id"]}) == 3
        assert first["type"] == "file" and first["name"] == "notes.dat"
        call("photo/discard", {"id": first["id"]})
        assert call("photo?id=" + second["id"]) == payload
        call("prompt-stash", {"put": [{**entry, "files": [{**saved, "environmentId": "foreign"}]}]})
        call(route, restore, 409)
        call("prompt-stash", {"remove": ["prompt"]})
        call(route, restore, 409)
        with sqlite3.connect((root / "tot-dev.sqlite").as_uri() + "?mode=ro", uri=True) as db:
            assert db.execute("SELECT count(*) FROM tot_stash_files").fetchone() == (0,)
    print("Saved file retry, restart, identity, integrity, independent restores and cleanup passed")
