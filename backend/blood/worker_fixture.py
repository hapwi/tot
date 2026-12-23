#!/usr/bin/env python3
"""Offline app-server transcript, launched only from the compiled worker test."""
import json
import sys
from pathlib import Path

assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]


def request(method):
    frame = json.loads(sys.stdin.readline())
    assert frame["method"] == method
    return frame


def send(**values):
    print(json.dumps(values), flush=True)


hello = request("initialize")
if Path("exit-before-initialize").exists():
    sys.exit(2)
send(id=hello["id"], result={"userAgent": "offline/0.171.0"})
request("initialized")
start = request("thread/start")
cwd = Path(start["params"]["cwd"])
assert cwd == Path.cwd() and ((cwd / "tot-dev.execution.sqlite").exists() or (cwd / ".git").is_dir())
send(id=start["id"], result={"thread": {"id": "fixture-thread"}})
turn = request("turn/start")
scenario = turn["params"]["input"][0]["text"]
assert scenario in {"finish", "disconnect", "stop", "git"}
with (cwd / "deliveries").open("a") as log:
    print(scenario, file=log)
send(id=turn["id"], result={"turn": {"id": scenario}})
params = {"threadId": "fixture-thread", "turnId": scenario}
send(method="item/agentMessage/delta", params={**params, "itemId": scenario, "delta": "partial"})
if scenario == "stop":
    sys.stdin.readline()
elif scenario in {"finish", "git"}:
    if scenario == "git":
        (cwd / "note.txt").write_text("before\nafter\n")
        (cwd / "new file.txt").write_text("new\n")
    send(method="item/completed", params={**params, "item": {
        "type": "agentMessage", "id": scenario, "phase": "final_answer", "text": "finished"}})
    send(method="turn/completed", params={"threadId": "fixture-thread", "turn": {"id": scenario, "status": "completed"}})
