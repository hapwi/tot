#!/usr/bin/env python3
"""Offline Codex app-server fixture for compiled Blood task-activity and ordered follow-through tests."""
import json
import sys
from pathlib import Path

assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]


def request(method):
    frame = json.loads(sys.stdin.readline())
    assert frame["method"] == method, frame
    return frame


def send(**values):
    print(json.dumps(values), flush=True)


hello = request("initialize")
send(id=hello["id"], result={"userAgent": "offline-ta/0.171.0"})
request("initialized")

main_chat = Path.cwd().name == "workspace" and Path.cwd().parent.name == "tot-dev.execution"
start = json.loads(sys.stdin.readline())

if main_chat and start["method"] == "account/read":
    send(id=start["id"], result={"account": {"type": "chatgpt", "email": "ta@example.invalid"}, "requiresOpenaiAuth": True})
    start = request("model/list")

if start["method"] == "model/list":
    send(id=start["id"], result={"data": [{"model": "offline", "displayName": "Offline", "isDefault": True}], "nextCursor": None})
    frame = sys.stdin.readline()
    if not frame:
        sys.exit(0)
    start = json.loads(frame)

resume = main_chat and Path("deliveries").exists()
assert start["method"] == ("thread/resume" if resume else "thread/start"), start
if not resume and main_chat:
    names = [t["name"] for t in start["params"]["dynamicTools"]]
    assert "tot_task_activity" in names and "tot_requests" in names, names

thread_id = "ta-main-thread" if main_chat else f"ta-worker-{Path.cwd().name}"
send(id=start["id"], result={"thread": {"id": thread_id}})

turn = request("turn/start")
text = turn["params"]["input"][0]["text"]
sandbox = turn["params"]["sandboxPolicy"]["type"]
count = len(Path("deliveries").read_text().splitlines()) if Path("deliveries").exists() else 0
turn_id = f"{thread_id}-turn-{count + 1}"
params = {"threadId": thread_id, "turnId": turn_id}
send(id=turn["id"], result={"turn": {"id": turn_id, "status": "inProgress"}})
send(method="turn/started", params={"threadId": thread_id, "turn": {"id": turn_id, "status": "inProgress"}})


def call_tool(number, tool, arguments, expect_ok=True):
    send(method="item/tool/call", id=number, params={**params, "tool": tool, "callId": f"ta-call-{number}", "arguments": arguments})
    frame = json.loads(sys.stdin.readline())
    assert frame["id"] == number and frame["result"]["success"] is expect_ok, frame
    if expect_ok:
        return json.loads(frame["result"]["contentItems"][0]["text"])
    return frame["result"]["contentItems"][0]["text"]


label = text
reply = "done"

if main_chat:
    if text == "Check config then run worker":
        label = "user-order"
        saved = call_tool(1, "tot_requests", {
            "action": "order",
            "version": 0,
            "evidence": text,
            "items": [
                {"id": "step-1", "title": "Check config", "request": "Inspect config", "finishCriteria": "Checked", "gate": "continue", "completion": "outcome"},
                {"id": "step-2", "title": "Run worker", "request": "Inspect project", "finishCriteria": "Inspected", "gate": "continue", "completion": "outcome"},
            ],
        }, True)
        assert saved["version"] == 1
        info = call_tool(2, "tot_task_activity", {"taskId": "ordered:step-1", "action": "read"}, True)
        assert info["revision"] == 0 and info["statusRevision"] == 0
        # Stale revision and foreign evidence fail.
        call_tool(3, "tot_task_activity", {"taskId": "ordered:step-1", "action": "working", "requestId": "bad-rev", "revision": 5, "evidence": text, "reason": "Wrong rev"}, False)
        call_tool(4, "tot_task_activity", {"taskId": "ordered:step-1", "action": "working", "requestId": "bad-ev", "revision": 0, "evidence": "invented", "reason": "Wrong ev"}, False)
        # Mark working then done with exact revision evidence.
        w = call_tool(5, "tot_task_activity", {"taskId": "ordered:step-1", "action": "working", "requestId": "work-1", "revision": 0, "evidence": text, "reason": "Checking config"}, True)
        assert w["state"] == "working" and w["revision"] == 1
        done = call_tool(6, "tot_task_activity", {"taskId": "ordered:step-1", "action": "done", "requestId": "done-1", "revision": 1, "evidence": text, "reason": "Config verified"}, True)
        assert done["state"] == "done" and done["revision"] == 2
        # Retry with exact requestId returns same receipt; changed content fails.
        assert call_tool(7, "tot_task_activity", {"taskId": "ordered:step-1", "action": "done", "requestId": "done-1", "revision": 1, "evidence": text, "reason": "Config verified"}, True) == done
        call_tool(8, "tot_task_activity", {"taskId": "ordered:step-1", "action": "done", "requestId": "done-1", "revision": 1, "evidence": text, "reason": "Mutated"}, False)
        # Summary now hides completed step-1!
        summary = call_tool(9, "tot_requests", {"action": "order"}, True)
        assert summary["hiddenFinishedCount"] == 1 and len(summary["items"]) == 1 and summary["items"][0]["id"] == "step-2"
        reply = "Step 1 complete; step 2 ready."
    elif text.startswith("Internal ordered work notification.") and '"itemId":"step-2"' in text:
        label = "ordered-continue"
        assert sandbox == "readOnly", sandbox
        # Background control turn can read order and task activity, but CANNOT mutate either.
        assert call_tool(20, "tot_requests", {"action": "order"}, True)["version"] == 1
        assert call_tool(21, "tot_task_activity", {"taskId": "ordered:step-2", "action": "read"}, True)["revision"] == 0
        call_tool(22, "tot_task_activity", {"taskId": "ordered:step-2", "action": "done", "requestId": "bg-done", "revision": 0, "evidence": "Check config", "reason": "Not allowed"}, False)
        projects = call_tool(23, "tot_projects", {}, True)["projects"]
        assert len(projects) == 1
        launched = call_tool(24, "worker_t3_thread_launch", {
            "projectId": projects[0]["projectId"],
            "task": "ordered-worker-task",
            "title": "Ordered step 2",
            "clientRequestId": "ordered-step-2-launch",
            "isolation": "worktree",
        }, True)
        assert launched["status"] == "accepted"
        reply = "Launched step 2 worker."
    elif text.startswith("Internal project work update."):
        label = "worker-notification"
        assert sandbox == "readOnly", sandbox
        assert "ordered-worker-finished" in text, text
        reply = "Step 2 worker finished."
    elif text == "Ask before running third step":
        label = "user-check"
        plan = call_tool(30, "tot_requests", {"action": "order", "offset": 0}, True)
        items = plan["items"]
        items.append({"id": "step-3", "title": "Confirm step 3", "request": "Need user ok", "finishCriteria": "Approved", "gate": "check", "completion": "outcome"})
        # Mark step-2 cancelled so step-3 is next in line.
        items[1]["gate"] = "cancelled"
        saved = call_tool(31, "tot_requests", {"action": "order", "version": plan["version"], "evidence": text, "items": items}, True)
        assert saved["version"] == plan["version"] + 1
        reply = "Queued step 3 with check gate."
    elif text.startswith("Internal ordered work notification.") and '"itemId":"step-3"' in text:
        label = "ordered-ask"
        assert sandbox == "readOnly", sandbox
        assert '"action":"ask"' in text, text
        # Check-gated turn MUST refuse tot_projects and worker launch!
        call_tool(40, "tot_projects", {}, False)
        call_tool(41, "worker_t3_thread_launch", {
            "projectId": "any",
            "task": "must-not-run",
            "title": "Blocked",
            "clientRequestId": "blocked-step-3",
        }, False)
        reply = "Ready for step 3 when you confirm."
else:
    if text == "ordered-worker-task":
        reply = "ordered-worker-finished"

with Path("deliveries").open("a") as log:
    print(label, file=log)

send(method="item/completed", params={**params, "item": {
    "type": "agentMessage", "id": turn_id, "phase": "final_answer", "text": reply}})
send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": turn_id, "status": "completed"}})
