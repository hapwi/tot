import { test } from "node:test";
import assert from "node:assert/strict";
import { isTotWorking, workExecution } from "../src/work-execution.ts";

const work = (
  status: string,
  workers: NonNullable<Parameters<typeof workExecution>[0]["workers"]> = [],
  observation: Parameters<typeof workExecution>[1] = null,
  run_id: string | null = "coordinator-run",
) => {
  const w = { status, run_id, workers };
  return { ...w, execution: workExecution(w, observation) };
};
const coordinator = (status: string) => ({ runId: "coordinator-run", status });

test("a running coordinator run is working", () => {
  assert.equal(isTotWorking([work("running", [], coordinator("running"))]), true);
});

test("a tracked worker running while the coordinator waits is working", () => {
  assert.equal(
    isTotWorking([
      work("waiting_for_workers", [{ runId: "w1", status: "running" }], coordinator("completed")),
    ]),
    true,
  );
});

test("queued, waiting, saved and unverified work is not working", () => {
  assert.equal(
    isTotWorking([
      work("queued", [], coordinator("queued")),
      work("waiting", [], coordinator("waiting")),
      work("saved", [], null, null),
      work("running", [{ runId: "w1", status: "unverified" }]),
    ]),
    false,
  );
});

test("settled or stopped work never counts, even with a stale running record", () => {
  for (const status of [
    "completed",
    "failed",
    "interrupted",
    "cancelled",
    "rolled_back",
    "blocked",
  ])
    assert.equal(
      isTotWorking([work(status, [{ runId: "w1", status: "running" }], coordinator("running"))]),
      false,
      status,
    );
});

test("only executing agent runs Tot owns count", () => {
  assert.equal(isTotWorking([], [{ status: "running", runId: "r1", ownedByTot: true }]), true);
  assert.equal(isTotWorking([], [{ status: "running", runId: "r1", ownedByTot: false }]), false);
  assert.equal(
    isTotWorking(
      [],
      [
        { status: "queued", runId: "r1", ownedByTot: true },
        { status: "waiting", runId: "r2", ownedByTot: true },
        { status: "running", runId: null, ownedByTot: true },
      ],
    ),
    false,
  );
});

test("native chat remains working while its owned worker runs after the reply ends", () => {
  const chat = { ready: true, runs: [], session: { state: "idle", activeRunId: null } };
  const agent = { status: "running", runId: "worker-run", ownedByTot: true };
  assert.equal(isTotWorking([], [agent], chat), true);
  for (const status of ["completed", "interrupted", "waiting", "queued"])
    assert.equal(isTotWorking([], [{ ...agent, status }], chat), false, status);
  assert.equal(isTotWorking([], [{ ...agent, ownedByTot: false }], chat), false);
});

test("native hydration and worker activity never resurrect stale coordinator activity", () => {
  const session = { state: "running", activeRunId: "old-chat-run" };
  assert.equal(isTotWorking([], [], { ready: false, runs: [], session }), true);
  assert.equal(isTotWorking([], [], { ready: true, runs: [], session }), false);
  for (const status of ["running", "queued", "waiting", "completed"])
    assert.equal(
      isTotWorking([], [], { ready: true, runs: [{ status }], session }),
      ["running", "queued"].includes(status),
      status,
    );
});
