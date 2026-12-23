"""Exercise Rune's subscription protocol against a disposable compiled Blood host."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request


def frame(response):
    lines = []
    while True:
        line = response.readline()
        if not line:
            assert not lines
            return None
        if not line.strip():
            return b"".join(lines).decode()
        lines.append(line)


def event(response, name):
    prefix = f"event: {name}\ndata: "
    for _ in range(12):
        data = frame(response)
        assert data is not None
        data = "".join(line for line in data.splitlines(keepends=True) if not line.startswith("id: "))
        if data.startswith(prefix):
            return json.loads(data[len(prefix):])
    raise AssertionError(name)


def check(origin, host, execution):
    client = build_opener(ProxyHandler({}))

    def call(path, body=None, headers=None):
        return client.open(Request(origin + path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Origin": origin, "X-Tot-Request": "1", "Content-Type": "application/json",
                     **(headers or {})}), timeout=4)

    def read(path, body=None, headers=None):
        with call(path, body, headers) as res:
            return json.load(res)

    def reject(path, status, headers=None):
        try:
            with call(path, headers=headers):
                raise AssertionError(path)
        except HTTPError as error:
            assert error.code == status, (path, error.code)
            error.close()

    main = "/api/events?chatUpdates=1&live=1"
    reject(main, 403, {"Origin": "https://other.invalid"})
    reject(main + "&token=invalid", 400)
    invite = read("/api/machines/invite", {"origin": origin, "access": "read"})
    device = read("/pairing/exchange", {"code": invite["code"], "deviceLabel": "Rune"},
                  {"X-Tot-Instance": invite["instanceId"]})
    auth = {"Authorization": "Bearer " + device["accessToken"], "X-Tot-Instance": device["instanceId"]}
    reject(main, 401, {**auth, "X-Tot-Instance": "wrong"})
    with call(main, headers=auth) as paired, call("/api/events", headers=auth) as general:
        assert event(general, "agent-terminals") == {"terminals": [], "canStop": False}
        assert paired.headers["Content-Type"] == "text/event-stream"
        assert "no-store" in paired.headers["Cache-Control"]
        assert paired.headers["X-Tot-Instance"] == device["instanceId"]
        assert frame(paired) == "data: ready\n"
        read("/api/machines/revoke", {"deviceId": device["deviceId"]})
        assert frame(paired) is None
        assert frame(general) is None
    reject(main, 401, auth)

    env = read("/api/in-flight")["environmentId"]
    project = "tot-chat-project:" + env
    selection = {"providerId": "codex", "modelId": "offline", "runtimeMode": "approval-required"}
    session = dict(backend="tot-t3", id="s", epoch="epoch", environmentId=env, threadId="tot-chat:s",
                   projectId=project, selection=selection)
    settings = {"chat-selection": selection, "chat-session:s": session, "chat-current-session": "s",
                "coordinator-backend": "tot-t3", "chat-t3-runtime": dict(environmentId=env, workspace="/chat"),
                "chat-handoff": dict(epoch="epoch", phase="active", to={"threadId": "tot-chat:s"}),
                "discovery": dict(environmentId=env, projects=[dict(id="p", workspaceRoot="/repo")])}
    with host, execution:
        host.executemany("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)",
                         [(k, json.dumps(v, separators=(",", ":"))) for k, v in settings.items()])
        execution.execute("INSERT INTO tot_chat_origin VALUES(?,'s','epoch','tot-chat:s',?,'now')",
                          (env, json.dumps(selection, separators=(",", ":"))))
        execution.executemany("""INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,
            created_at,updated_at) VALUES(?,'Project',?,'[]','now','now')""", [(project, "/chat"), ("p", "/repo")])
        execution.executemany("""INSERT INTO orchestration_v2_projection_threads VALUES(?,?,'Task','codex',
            'approval-required','default',NULL,'now','now',NULL,NULL,'{"modelSelection":{"model":"offline"}}','codex')""",
            [("worker", "p"), ("tot-chat:s", project)])
        execution.execute("""INSERT INTO orchestration_v2_projection_runs VALUES('run','tot-chat:s',1,
            'codex','codex',NULL,'running','now',NULL,'{"userMessageId":"msg"}')""")
        execution.execute("INSERT INTO tot_chat_delivery VALUES('msg','tot-chat:s','run','hash','')")
        execution.execute("""INSERT INTO orchestration_v2_projection_messages VALUES
            ('answer','tot-chat:s','run','node','assistant',1,'now','now','{"text":"Hello"}')""")
        execution.execute("""INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,
            ordinal,type,status,updated_at,payload_json) VALUES('a','worker',1,'assistant_message',
            'completed','now','{"text":"worker reply"}')""")

        execution.execute("""INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,
            ordinal,type,status,updated_at,payload_json) VALUES('b','worker',2,'assistant_message',
            'completed','now','{"text":"second reply"}')""")

    invite = read("/api/machines/invite", {"origin": origin, "access": "control"})
    device = read("/pairing/exchange", {"code": invite["code"], "deviceLabel": "Controller"},
                  {"X-Tot-Instance": invite["instanceId"]})
    auth = {"Authorization": "Bearer " + device["accessToken"], "X-Tot-Instance": device["instanceId"]}
    with call("/api/events?native=1", headers=auth) as terminal:
        assert event(terminal, "agent-terminals") == {"terminals": [], "canStop": True}
        with execution:
            execution.execute("""INSERT INTO tot_terminals(environment,thread,terminal,name,cwd,generation,
                status,exit_code,command,output,updated) VALUES(?,'worker','shell','Build','/repo','g',
                'exited',0,'private command','private output','now')""", (env,))
        expected = {"terminals": [dict(threadId="worker", terminalId="shell", name="Build", cwd="/repo",
                                       status="exited", exitCode=0, owner="Task", project="Project")],
                    "canStop": True}
        assert event(terminal, "agent-terminals") == expected
        with execution:
            execution.execute("UPDATE tot_terminals SET output='more private output', updated='later'")
        # An external commit invalidates all topic counters. It must not
        # repeat unchanged terminal metadata before the next permission update.
        event(terminal, "change")
        with host:
            records = json.loads(host.execute("SELECT value FROM settings WHERE key='pairing:devices'").fetchone()[0])
            record = next(d for d in records if d["deviceId"] == device["deviceId"])
            record["scopes"].remove("work:manage")
            host.execute("UPDATE settings SET value=? WHERE key='pairing:devices'", (json.dumps(records),))
        assert event(terminal, "agent-terminals") == {**expected, "canStop": False}
        read("/api/machines/revoke", {"deviceId": device["deviceId"]})
        assert frame(terminal) is None

    scoped = "/api/agent?updates=1&content=recent&delta=1&view=worker-progress&threadId=worker"
    reject(scoped + "&environmentId=other", 403)
    with call(main) as chat, call(scoped) as worker, call("/api/events") as general:
        assert frame(chat) == "data: ready\n"
        assert event(chat, "thread")["replies"][0]["text"] == "Hello"
        first = event(worker, "thread-history-v1")
        assert first["v"] == 1 and "worker reply" in str(first["page"])
        revision = json.loads(frame(general).removeprefix("data: "))["revision"]
        assert event(general, "agent-terminals") == expected
        assert read("/api/in-flight")["environmentId"] == env
        with execution:
            execution.execute("""UPDATE orchestration_v2_projection_messages SET
                payload_json='{"text":"Hello again <tot-facts>private"}' WHERE message_id='answer'""")
            execution.execute("""UPDATE orchestration_v2_projection_turn_items SET
                payload_json='{"text":"new worker reply"}' WHERE turn_item_id='b'""")
        assert event(chat, "thread")["replies"][0]["text"] == "Hello again"
        patch = event(worker, "thread-history-v1")
        assert patch["base"] == first["sequence"] and patch["drop"] == 0 and patch["keep"] == 1
        assert "new worker reply" in str(patch["items"])
        with execution:
            execution.execute("DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id='b'")
            execution.execute("DELETE FROM tot_terminals WHERE terminal='shell'")
        reset = event(worker, "thread-history-v1")
        assert reset["reset"] and len(reset["page"]["items"]) == 1
        assert event(general, "change")["revision"] > revision
        assert event(general, "agent-terminals") == {"terminals": [], "canStop": True}
        with execution:
            execution.execute("UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id='worker'")
        assert frame(worker) is None
    with call(main) as again:
        assert frame(again) == "data: ready\n"
        assert event(again, "thread")["replies"][0]["text"] == "Hello again"


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="tot-live-") as directory:
        root = Path(directory)
        child = subprocess.Popen([Path(sys.argv[1]).resolve()], cwd=root, env={"HOME": directory},
                                 stdout=subprocess.PIPE, text=True)
        try:
            origin = child.stdout.readline().strip()
            assert origin.startswith("http://127.0.0.1:")
            with closing(sqlite3.connect(root / "tot-dev.sqlite")) as host, \
                    closing(sqlite3.connect(root / "tot-dev.execution.sqlite")) as execution:
                check(origin, host, execution)
        finally:
            child.terminate()
            child.wait(timeout=5)
