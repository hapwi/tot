import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AutonomousCoordination } from "../src/autonomous-coordination.ts";
import { automationPaused, observeAutomationControl } from "../src/chat/automation-pause.ts";
import { controlScope } from "../src/chat/control-scope.ts";
import { Store } from "../src/store.ts";
import { reconcileTaskReports } from "../src/task-reports.ts";

const at = "2026-11-24T12:00:00.000Z";
const earlier = "2026-11-24T11:00:00.000Z";
const later = "2026-11-24T13:00:00.000Z";
const now = Date.parse(at);
const accepted = {
  environmentId: "env",
  threadId: "thread",
  runId: "run",
  projectId: "project",
  status: "failed",
};

function* permutations<T>(values: readonly T[]): Generator<T[]> {
  if (!values.length) yield [];
  for (const [index, value] of values.entries())
    for (const tail of permutations(values.filter((_, i) => i !== index))) yield [value, ...tail];
}

function withStores(fn: (first: Store, second: Store) => void) {
  const directory = mkdtempSync(join(tmpdir(), "tot-work-invariants-"));
  const first = new Store(directory);
  const second = new Store(directory);
  try {
    fn(first, second);
  } finally {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function addWork(store: Store, id: string) {
  store.put("work", {
    id,
    coordinator_id: "coordinator",
    project_id: "project",
    request: id,
    prompt: "",
    status: "completed",
    created_at: at,
    updated_at: at,
  });
}

test("stop and newer user input converge under all 24 replay orders across store handles", () => {
  const session = { id: "session", backend: "tot-t3" };
  const events = [
    { at: earlier, stopped: true },
    { at, stopped: false },
    { at, stopped: true },
    { at: later, stopped: false },
  ];
  for (const order of permutations(events)) {
    withStores((first, second) => {
      const prefix: typeof events = [];
      for (const [index, event] of order.entries()) {
        const writer = index % 2 ? first : second;
        const observer = index % 2 ? second : first;
        observeAutomationControl(writer, session, event.at, event.stopped);
        prefix.push(event);
        const maxTime = Math.max(...prefix.map((value) => Date.parse(value.at)));
        assert.equal(
          automationPaused(observer, session),
          prefix.some((value) => Date.parse(value.at) === maxTime && value.stopped),
          JSON.stringify(prefix),
        );
        assert.equal(automationPaused(observer, { ...session, id: "another" }), false);
      }
    });
  }
});

test("one due wake keeps its exact accepted owner under 72 gate, retirement and pump schedules", () => {
  for (const gate of ["stop", "deferred", "check"] as const) {
    for (const order of permutations(["pump A", "pump B", "gate", "replace"] as const)) {
      withStores((first, second) => {
        addWork(first, "task");
        first.set("workers:task", [accepted]);
        const a = new AutonomousCoordination(
          first,
          () => "env",
          () => now,
        );
        const wake = a.schedule({
          ...accepted,
          workId: "task",
          kind: "timer",
          at,
          timeZone: "UTC",
          identity: "fixed",
          reason: "Continue exact owner",
        });
        const b = new AutonomousCoordination(
          second,
          () => "env",
          () => now,
        );
        let created = false;
        let invalidated = false;
        const steps: string[] = [];
        for (const event of order) {
          steps.push(event);
          if (event === "gate") {
            invalidated = true;
            if (gate === "stop") first.set("stop:task", { requestedAt: at });
            else first.set("ordered-work", { version: 1, items: [{ workId: "task", gate }] });
          } else if (event === "replace") {
            invalidated = true;
            second.set("workers:task", [{ ...accepted, runId: "different" }]);
          } else {
            if (!invalidated) created = true;
            (event === "pump A" ? a : b).pump();
          }
          const rows = second.db.prepare("SELECT key FROM worker_wakes").all();
          assert.equal(rows.length, Number(created), `${gate}: ${steps.join(", ")}`);
          if (created) {
            const saved = second.get(
              `worker-wake:${String(rows[0].key).slice("worker-wake:".length)}`,
            );
            assert.deepEqual(
              [
                saved?.event?.workId,
                saved?.event?.environmentId,
                saved?.event?.threadId,
                saved?.event?.runId,
                saved?.event?.wakeKey,
              ],
              ["task", "env", "thread", "run", wake.key],
            );
          }
        }
      });
    }
  }
});

test("a control turn only gets its exact task scope in the matching session epoch", () => {
  withStores((store) => {
    store.set("chat-session:session", { id: "session", epoch: "original" });
    store.set("worker-control:control", {
      ...accepted,
      workId: "task",
      members: [
        { ...accepted, workId: "other" },
        { ...accepted, workId: "task" },
      ],
    });
    for (const kind of ["provider-control", "user"]) {
      for (const sessionId of ["session", "foreign"]) {
        for (const epoch of ["original", "later"]) {
          store.set("work-kind:control", kind);
          store.set("work-source:control", { backend: "tot-t3", sessionId, epoch });
          const authorized =
            kind === "provider-control" && sessionId === "session" && epoch === "original";
          assert.deepEqual(
            controlScope(store, "control"),
            authorized
              ? { workIds: ["task", "other"], parentSessionId: "session", parentEpoch: "original" }
              : null,
          );
        }
      }
    }
  });
});

test("prepared reports recover only from matching finished replies under all 24 arrival orders", () => {
  const reportKey = "worker-report:fixture";
  const text = "Exact worker report";
  for (const order of permutations(["prepare", "finished", "streaming", "foreign"] as const)) {
    withStores((first, second) => {
      const seen = new Set<string>();
      for (const event of order) {
        seen.add(event);
        if (event === "prepare") {
          first.set(reportKey, {
            key: "worker-wake:fixture",
            phase: "prepared",
            text,
            source: { sessionId: "source", runId: "reporting-run" },
          });
        } else {
          first.put("messages", {
            id: event,
            project_id: "project",
            role: "assistant",
            created_at: at,
            text,
          });
          first.set(`message-source:${event}`, {
            itemId: event,
            runId: "reporting-run",
            sessionId: event === "foreign" ? "another" : "source",
            streaming: event === "streaming",
          });
        }
        reconcileTaskReports(first);
        reconcileTaskReports(first);
        const saved = first.get(reportKey);
        if (!seen.has("prepare")) assert.equal(saved, null);
        else if (!seen.has("finished")) assert.equal(saved?.phase, "prepared");
        else {
          assert.equal(saved?.phase, "delivered");
          assert.equal(saved?.messageId, "finished");
        }
      }
      reconcileTaskReports(second);
      assert.equal(second.get(reportKey)?.messageId, "finished");
    });
  }
});

const externalReport = {
  key: "worker-wake:external",
  phase: "prepared",
  text: "Exact result",
  source: { sessionId: "session", runId: "run" },
} as const;

function saveReply(
  writer: Store,
  id: string,
  options: { sessionId?: string; runId?: string; text?: string; streaming?: boolean } = {},
) {
  writer.put("messages", {
    id,
    project_id: "project",
    role: "assistant",
    text: options.text ?? externalReport.text,
    created_at: at,
  });
  writer.set(`message-source:${id}`, {
    itemId: id,
    streaming: options.streaming ?? false,
    sessionId: options.sessionId ?? externalReport.source.sessionId,
    runId: options.runId ?? externalReport.source.runId,
  });
}

test("a warmed reconciler acknowledges only the matching external reply without advancing gated work", () => {
  withStores((writer, observer) => {
    reconcileTaskReports(observer);
    const autonomy = new AutonomousCoordination(
      writer,
      () => "env",
      () => now,
    );
    const stop = { requestedAt: at };
    const order = { version: 1, items: [{ workId: "approval-task", gate: "check" }] };
    writer.transaction(() => {
      writer.set("worker-report:external", externalReport);
      writer.set(externalReport.key, { phase: "prepared" });
      saveReply(writer, "wrong-session", { sessionId: "another" });
      saveReply(writer, "wrong-run", { runId: "another" });
      saveReply(writer, "wrong-text", { text: "A different result" });
      saveReply(writer, "streaming", { streaming: true });
      for (const workId of ["stopped-task", "approval-task"]) {
        addWork(writer, workId);
        writer.set(`workers:${workId}`, [accepted]);
        autonomy.schedule({
          ...accepted,
          workId,
          kind: "timer",
          at,
          timeZone: "UTC",
          identity: "gated",
          reason: "Continue exact owner",
        });
      }
      writer.set("stop:stopped-task", stop);
      writer.set("ordered-work", order);
    });
    reconcileTaskReports(observer);
    assert.equal(observer.get("worker-report:external")?.phase, "prepared");
    assert.deepEqual(observer.get(externalReport.key), { phase: "prepared" });

    writer.transaction(() => saveReply(writer, "finished"));
    reconcileTaskReports(observer);

    const delivered = writer.get("worker-report:external");
    assert.equal(delivered?.phase, "delivered");
    assert.equal(delivered?.messageId, "finished");
    assert.deepEqual(writer.get(externalReport.key), { phase: "delivered" });
    reconcileTaskReports(observer);
    assert.deepEqual(writer.get("worker-report:external"), delivered);
    new AutonomousCoordination(
      observer,
      () => "env",
      () => now,
    ).pump();
    assert.deepEqual(observer.get("stop:stopped-task"), stop);
    assert.deepEqual(observer.get("ordered-work"), order);
    assert.deepEqual(
      observer.db
        .prepare("SELECT key FROM worker_wakes")
        .all()
        .map(({ key }) => key),
      ["worker-wake:external"],
    );
  });
});

test("an external commit during reconciliation is visible on the next pass", () => {
  withStores((writer, observer) => {
    observer.set("worker-report:external", externalReport);
    writer.transaction(() => saveReply(writer, "first"));
    const unsubscribe = observer.subscribe((table, key) => {
      if (table === "settings" && key === "worker-report:external") {
        writer.transaction(() => {
          writer.set("worker-report:later", {
            ...externalReport,
            key: "worker-wake:later",
            text: "Another result",
          });
          saveReply(writer, "second", { text: "Another result" });
        });
      }
    });

    reconcileTaskReports(observer);
    unsubscribe();
    assert.equal(writer.get("worker-report:external")?.messageId, "first");
    assert.equal(observer.get("worker-report:later")?.phase, "prepared");
    reconcileTaskReports(observer);
    assert.equal(writer.get("worker-report:later")?.messageId, "second");
  });
});
