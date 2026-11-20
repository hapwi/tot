import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import {
  LiveActivities,
  projectActivityKey,
  projectWorkers,
  type ActivityAgent,
  type LiveActivityInventory,
} from "../src/live-activities.ts";
import type { APNsRequest, PushConfiguration } from "../src/native-push.ts";
import type { PairedDevice } from "../src/shared/pairing.ts";

const token = "ab".repeat(32);
const key = "project:computer:site";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-live-activity-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let clock = Date.parse("2026-11-19T12:00:00Z");
  let active = true;
  let result: number | Error = 200;
  const sent: { token: string; payload: any; request?: APNsRequest }[] = [];
  const device = { deviceId: "phone", revokedAt: null } as PairedDevice;
  const configuration = { topic: "dev.tot.native" } as PushConfiguration;
  const live = new LiveActivities(
    store,
    {
      devices: () => [device],
      active: (value: PairedDevice | null | undefined): value is PairedDevice =>
        active && value === device,
    },
    () => configuration,
    async (to, payload, _configuration, request) => {
      if (result instanceof Error) throw result;
      sent.push({ token: to, payload: JSON.parse(payload), request });
      return result;
    },
    () => clock,
  );
  return {
    live,
    sent,
    advance: (ms: number) => {
      clock += ms;
    },
    revoke: () => {
      active = false;
    },
    result: (value: number | Error) => {
      result = value;
    },
  };
}
function worker(overrides: Partial<ActivityAgent> = {}): ActivityAgent {
  return {
    environmentId: "computer",
    threadId: "worker",
    projectId: "site",
    title: "Ship the landing page",
    status: "running",
    runId: "run",
    startedAt: "2026-11-19T11:55:00Z",
    ownedByTot: true,
    ...overrides,
  };
}
function reading(
  agents: ActivityAgent[],
  overrides: Partial<LiveActivityInventory> = {},
): LiveActivityInventory {
  return {
    agents,
    environments: [{ environmentId: "computer" }],
    errors: [],
    unverified: [],
    ...overrides,
  };
}

test("project keys match the iPhone's ProjectActivity grouping", () => {
  assert.equal(projectActivityKey(worker()), "project:computer:site");
  assert.equal(projectActivityKey(worker({ environmentId: null })), "project::site");
  assert.equal(projectActivityKey(worker({ projectId: null })), "thread:computer\u0000worker");
});

test("a registered Live Activity receives only distinct updates on the Live Activity topic", async (t) => {
  const f = fixture(t);
  assert.throws(() => f.live.register("tablet", { token, projectKey: key, activityId: "a1" }));
  assert.throws(() => f.live.register("phone", { token, projectKey: "site", activityId: "a1" }));
  assert.deepEqual(f.live.register("phone", { token, projectKey: key, activityId: "a1" }), {
    tracked: true,
    ended: false,
  });
  assert.equal(f.live.tracking(), true);

  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].request, {
    pushType: "liveactivity",
    topic: "dev.tot.native.push-type.liveactivity",
    priority: 5,
  });
  assert.equal(f.sent[0].token, token);
  assert.equal(f.sent[0].payload.aps.event, "update");
  assert.deepEqual(f.sent[0].payload.aps["content-state"], {
    title: "Ship the landing page",
    status: "working",
    count: 1,
    startedAt: Date.parse("2026-11-19T11:55:00Z") / 1000,
  });

  assert.equal(f.sent[0].payload.aps["stale-date"], f.sent[0].payload.aps.timestamp + 900);
  assert.equal(f.sent[0].payload.aps["relevance-score"], 0.5);

  f.advance(5000);
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 1, "unchanged content is not pushed again");
  f.advance(600_000);
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 2, "unchanged content is refreshed before it goes stale");
  assert.equal(f.sent[1].request?.priority, 5);
  f.sent.pop();

  f.advance(5000);
  await f.live.reconcile(
    reading([
      worker(),
      worker({
        threadId: "reviewer",
        title: "Review copy",
        attention: "question",
        startedAt: "2026-11-19T11:58:30.250Z",
      }),
    ]),
  );
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].request?.priority, 10, "a status change is sent promptly");
  assert.equal(f.sent[1].payload.aps["relevance-score"], 1);
  assert.deepEqual(f.sent[1].payload.aps["content-state"], {
    title: "Review copy",
    status: "question",
    count: 2,
    startedAt: Date.parse("2026-11-19T11:58:30.250Z") / 1000,
  });

  f.advance(5000);
  await f.live.reconcile(
    reading([worker({ status: "interrupted", resumable: true, stopMode: "pause" })]),
  );
  assert.equal(f.sent[2].payload.aps["content-state"].status, "paused");
});

test("unavailable inventory holds the activity; only confirmed absence ends it", async (t) => {
  const f = fixture(t);
  f.live.register("phone", { token, projectKey: key, activityId: "a1" });
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 1);

  for (const unknown of [
    reading([], { environments: [] }),
    reading([], { errors: [{ projectId: "site" }] }),
    reading([], { errors: [{ projectId: "", environmentId: "computer" }] }),
    reading([], {
      unverified: [{ environmentId: "computer", threadId: "worker", projectId: "site" }],
    }),
  ]) {
    for (let index = 0; index < 4; index++) {
      f.advance(30_000);
      // eslint-disable-next-line no-await-in-loop -- readings are sequential by design
      await f.live.reconcile(unknown);
    }
  }
  assert.equal(f.sent.length, 1, "unknown readings never end or update the activity");

  // A stopped (not paused) run leaves the group; one absent reading is not enough.
  f.advance(5000);
  await f.live.reconcile(
    reading([worker({ status: "interrupted", resumable: true, stopMode: "stop" })]),
  );
  assert.equal(f.sent.length, 1);
  f.advance(5000);
  await f.live.reconcile(reading([]));
  assert.equal(f.sent.length, 1, "absence must span at least ten seconds");
  f.advance(5000);
  await f.live.reconcile(reading([]));
  assert.equal(f.sent.length, 2);
  const end = f.sent[1];
  assert.equal(end.request?.priority, 10);
  assert.equal(end.payload.aps.event, "end");
  assert.equal(end.payload.aps["content-state"].status, "finished");
  assert.equal(end.payload.aps["content-state"].title, "Ship the landing page");
  assert.equal(end.payload.aps["content-state"].count, 0);
  assert.equal(end.payload.aps["dismissal-date"], end.payload.aps.timestamp + 600);
  assert.equal(f.live.tracking(), false);

  // An ended activity is never revived by a late registration or a returning group.
  assert.deepEqual(f.live.register("phone", { token, projectKey: key, activityId: "a1" }), {
    tracked: false,
    ended: true,
  });
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 2);
});

test("presence between absent readings resets the confirmation", async (t) => {
  const f = fixture(t);
  f.live.register("phone", { token, projectKey: key, activityId: "a1" });
  await f.live.reconcile(reading([worker()]));
  f.advance(6000);
  await f.live.reconcile(reading([]));
  f.advance(6000);
  await f.live.reconcile(reading([worker()]));
  f.advance(6000);
  await f.live.reconcile(reading([]));
  assert.equal(f.sent.length, 1);
  f.advance(10_000);
  await f.live.reconcile(reading([]));
  assert.equal(f.sent.at(-1)?.payload.aps.event, "end");
});

test("delivery failures back off, expired tokens and revoked devices stop all work", async (t) => {
  const f = fixture(t);
  f.live.register("phone", { token, projectKey: key, activityId: "a1" });
  f.result(new Error("network"));
  await f.live.reconcile(reading([worker()]));
  f.result(200);
  f.advance(5000);
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 0, "a failed send waits for its backoff");
  f.advance(6000);
  await f.live.reconcile(reading([worker()]));
  assert.equal(f.sent.length, 1, "the unchanged change is retried after backoff");

  f.result(410);
  f.advance(5000);
  await f.live.reconcile(reading([worker({ attention: "approval" })]));
  assert.equal(f.live.tracking(), false, "an expired token ends tracking");

  f.result(200);
  f.live.register("phone", { token: "cd".repeat(32), projectKey: key, activityId: "a2" });
  f.live.register("phone", { activityId: "a2", ended: true });
  assert.equal(f.live.tracking(), false, "a local dismissal stops tracking");

  f.live.register("phone", { token: "ef".repeat(32), projectKey: key, activityId: "a3" });
  f.revoke();
  const before = f.sent.length;
  await f.live.reconcile(reading([worker({ attention: "question" })]));
  assert.equal(f.sent.length, before, "a revoked device receives nothing");
  assert.equal(f.live.tracking(), false);
});

test("persona threads and their descendants stay out of their project's work count", () => {
  const rows = [
    worker(),
    worker({ threadId: "persona" }),
    worker({ threadId: "child", parentThreadId: "persona" }),
    worker({ threadId: "other", environmentId: "remote", parentThreadId: "persona" }),
  ];
  assert.deepEqual(
    projectWorkers(rows, "computer", ["persona"]).map((row) => row.threadId),
    ["worker", "other"],
  );
});
