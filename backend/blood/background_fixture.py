#!/usr/bin/env python3
"""Offline Codex app-server fixture for compiled Blood background-work tests."""
import json
import sys
import time
from pathlib import Path

assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]


def request(method):
    frame = json.loads(sys.stdin.readline())
    assert frame["method"] == method, frame
    return frame


def send(**values):
    print(json.dumps(values), flush=True)


def wait_file(name, timeout=10.0):
    deadline = time.monotonic() + timeout
    while not Path(name).exists():
        assert time.monotonic() < deadline, f"timed out waiting for {name}"
        time.sleep(0.02)


hello = request("initialize")
send(id=hello["id"], result={"userAgent": "offline-bg/0.171.0"})
request("initialized")

main_chat = Path.cwd().name == "workspace" and Path.cwd().parent.name == "tot-dev.execution"
start = json.loads(sys.stdin.readline())

if main_chat and start["method"] == "account/read":
    send(id=start["id"], result={"account": {"type": "chatgpt", "email": "bg@example.invalid"}, "requiresOpenaiAuth": True})
    start = request("model/list")

if start["method"] == "model/list":
    send(id=start["id"], result={"data": [{"model": "offline", "displayName": "Offline", "isDefault": True}], "nextCursor": None})
    frame = sys.stdin.readline()
    if not frame:
        sys.exit(0)
    start = json.loads(frame)

resume = main_chat and Path("deliveries").exists()
assert start["method"] == ("thread/resume" if resume else "thread/start"), start
if resume:
    assert start["params"]["threadId"] == "bg-main-thread"

thread_id = "bg-main-thread" if main_chat else f"bg-worker-{Path.cwd().name}"
send(id=start["id"], result={"thread": {"id": thread_id}})

turn = request("turn/start")
text = turn["params"]["input"][0]["text"]
sandbox = turn["params"]["sandboxPolicy"]["type"]
turn_id = f"{thread_id}-turn-{len((Path('deliveries').read_text().splitlines() if Path('deliveries').exists() else [])) + 1}"
params = {"threadId": thread_id, "turnId": turn_id}
send(id=turn["id"], result={"turn": {"id": turn_id, "status": "inProgress"}})
send(method="turn/started", params={"threadId": thread_id, "turn": {"id": turn_id, "status": "inProgress"}})


def call_tool(number, tool, arguments, expect_ok=True):
    send(method="item/tool/call", id=number, params={**params, "tool": tool, "callId": f"bg-call-{number}", "arguments": arguments})
    frame = json.loads(sys.stdin.readline())
    assert frame["id"] == number and frame["result"]["success"] is expect_ok, frame
    if expect_ok:
        return json.loads(frame["result"]["contentItems"][0]["text"])
    return frame["result"]["contentItems"][0]["text"]


label = text
reply = "done"

if main_chat:
    if text == "retain-work":
        assert sandbox == "dangerFullAccess", sandbox
        def order(number, ok=True, **values):
            return call_tool(number, "tot_requests", {"action": "order", **values}, ok)

        assert order(101)["version"] == 0
        tasks = [dict(id=f"part-{i}", title=f"Part {i}", request="Keep work", finishCriteria="Verified",
                      gate="deferred", completion="outcome") for i in range(5)]
        order(102, False, version=0, items=tasks, evidence="invented")
        first = order(103, version=0, items=tasks, evidence=text)
        assert first["version"] == 1 and first["recorded"]
        assert order(104, version=0, items=tasks, evidence=text) == first
        order(105, False, version=0, items=tasks[:2], evidence=text)
        order(106, False, version=1, items=tasks[:2], evidence=text)
        order(107, False, version=1, items=tasks + tasks[:1], evidence=text)
        page = order(108, offset=0)
        assert len(page["items"]) == 4 and page["nextOffset"] == 4
        assert order(109, offset=4)["items"][0]["id"] == "part-4"
        assert order(110, version=1, workId="ordered:part-2", gate="cancelled", evidence=text)["version"] == 2
        summary = order(111)
        assert summary["hiddenFinishedCount"] == 1 and len(summary["items"]) == 4
        assert order(112, workId="part-2")["items"][0]["revision"] == 2
        assert order(113, workId="part-3")["items"][0]["revision"] == 1
        order(114, False, version=3, items=tasks, evidence=text)
        retained = call_tool(1, "tot_requests", {"action": "retain", "reason": "Verify follow-up step"}, True)
        assert retained["retained"] is True and retained["status"] == "pending" and retained["revision"] == 1
        Path("retain-started").touch()
        wait_file("release-retain")
        reply = "Initial reply sent; follow-up retained."
    elif text.startswith("Internal unfinished-request check."):
        label = "unfinished-check"
        # Background checks MUST always run read-only even when main chat is full-access!
        assert sandbox == "readOnly", sandbox
        call_tool(115, "tot_requests", {"action": "order", "workId": "part-2", "version": 2,
                                        "gate": "continue", "evidence": "retain-work"}, False)
        page = call_tool(10, "tot_requests", {"action": "read"}, True)
        assert len(page["items"]) == 1, page
        item = page["items"][0]
        assert item["workId"] == "bg-retain-000001" and item["revision"] == 1
        # A notification turn cannot cancel a user request or use a stale revision.
        call_tool(11, "tot_requests", {"action": "cancelled", "workId": item["workId"], "revision": 1, "reason": "cancel", "evidence": "retain-work"}, False)
        call_tool(12, "tot_requests", {"action": "addressed", "workId": item["workId"], "revision": 99, "reason": "wrong rev"}, False)
        call_tool(13, "tot_requests", {"action": "read", "workId": "out-of-scope-99"}, True)
        settled = call_tool(14, "tot_requests", {"action": "addressed", "workId": item["workId"], "revision": 1, "reason": "Verified follow-up complete."}, True)
        assert settled["status"] == "addressed" and settled["revision"] == 2
        reply = "Unfinished request checked and addressed."
    elif text == "launch-two-workers":
        projects = call_tool(20, "tot_projects", {}, True)["projects"]
        assert len(projects) == 1
        pid = projects[0]["projectId"]
        w1 = call_tool(21, "worker_t3_thread_launch", {"projectId": pid, "task": "worker-keep", "title": "Keep worker", "clientRequestId": "keep-1", "isolation": "worktree"}, True)
        w2 = call_tool(22, "worker_t3_thread_launch", {"projectId": pid, "task": "worker-dismiss", "title": "Dismiss worker", "clientRequestId": "dismiss-1", "isolation": "worktree"}, True)
        Path("launched-threads").write_text(json.dumps({"keep": w1["threadId"], "dismiss": w2["threadId"]}))
        reply = "Launched two project workers."
    elif text == "unpause-check":
        Path("unpause-active").touch()
        wait_file("release-unpause")
        reply = "Resumed main chat reply."
    elif text.startswith("Internal project work update."):
        label = "worker-notification"
        assert sandbox == "readOnly", sandbox
        assert "worker-keep finished" in text and "worker-dismiss" not in text, text
        assert "ext-env-remote" not in text, text
        reply = "Delivered surviving worker update."
else:
    if text == "worker-keep":
        reply = "worker-keep finished"
    elif text == "worker-dismiss":
        reply = "worker-dismiss finished"

with Path("deliveries").open("a") as log:
    print(label, file=log)

send(method="item/completed", params={**params, "item": {
    "type": "agentMessage", "id": turn_id, "phase": "final_answer", "text": reply}})
send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": turn_id, "status": "completed"}})
