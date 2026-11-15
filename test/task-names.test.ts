import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { TaskNamer, cleanTitle } from "../src/task-names.ts";
import { workSummary } from "../src/work-summary.ts";

const now = Date.parse("2026-10-20T05:00:00Z");
const request = "I feel like this image can be better and more markety like";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-names-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("discovery", {
    projects: [{ id: "site", title: "Site", workspaceRoot: "/work/site" }],
  } as never);
  store.put("work", {
    id: "img",
    project_id: "site",
    coordinator_id: "tot-t3:chat",
    request,
    prompt: "",
    status: "running",
    thread_id: "main",
    run_id: "run-img",
    activity: "[]",
    created_at: "2026-10-20T04:50:00Z",
    updated_at: "2026-10-20T04:50:00Z",
  });
  store.set("workers:img", [
    {
      environmentId: "e",
      threadId: "img-thread",
      runId: "r1",
      projectId: "site",
      status: "running",
    },
  ] as never);
  return store;
}
const title = (store: Store, at: number) =>
  workSummary(store, [], at).items.find((item) => item.id === "img")?.title;

test("a task titled by its request gets a generated name; a rename still wins", async (t) => {
  const store = fixture(t);
  assert.equal(title(store, now), "I feel like this image can be better and more markety like");
  const calls: unknown[] = [];
  const namer = new TaskNamer(
    store,
    {
      request: (async (method: string, payload: unknown) => {
        calls.push([method, payload]);
        return { title: '"Make the hero image more marketing-ready."' };
      }) as never,
    },
    "/data",
  );
  await namer.run(now);
  assert.deepEqual(calls, [
    ["server.generateTitle", { message: request, cwd: "/work/site", projectId: "site" }],
  ]);
  assert.equal(title(store, now + 1), "Make the hero image more marketing-ready");
  // Named once: a later pass asks nothing.
  await namer.run(now + 2);
  assert.equal(calls.length, 1);

  store.set("task-title:img", { title: "Hero image refresh", receipt: {} } as never);
  assert.equal(title(store, now + 3), "Hero image refresh");
});

test("a failed name is retried later and at most three times", async (t) => {
  const store = fixture(t);
  let calls = 0;
  const namer = new TaskNamer(
    store,
    {
      request: (async () => {
        calls++;
        throw new Error("model unavailable");
      }) as never,
    },
    "/data",
  );
  await namer.run(now);
  await namer.run(now + 60_000);
  assert.equal(calls, 1);
  await namer.run(now + 11 * 60_000);
  await namer.run(now + 22 * 60_000);
  await namer.run(now + 33 * 60_000);
  assert.equal(calls, 3);
  assert.equal(
    title(store, now + 34 * 60_000),
    "I feel like this image can be better and more markety like",
  );
});

test("generated names are one clean line", () => {
  assert.equal(cleanTitle("  'Fix login'\n"), "Fix login");
  assert.equal(cleanTitle("New thread"), null);
  assert.equal(cleanTitle(""), null);
  assert.equal(cleanTitle("x".repeat(100))?.length, 80);
});

test("a label clipped mid-sentence is renamed from the label and the request together", async (t) => {
  const store = fixture(t);
  store.set("task-identity:img", {
    id: "img",
    title: "Continue improving the signed-out landing page with a",
    request,
    createdAt: "2026-10-20T04:50:00Z",
  } as never);
  assert.equal(title(store, now), "Continue improving the signed-out landing page with a");
  const messages: unknown[] = [];
  const namer = new TaskNamer(
    store,
    {
      request: (async (_method: string, payload: { message: string }) => {
        messages.push(payload.message);
        return { title: "Modern signed-out landing page" };
      }) as never,
    },
    "/data",
  );
  await namer.run(now);
  assert.deepEqual(messages, [
    `Task: Continue improving the signed-out landing page with a\n\nUser request: ${request}`,
  ]);
  assert.equal(title(store, now + 1), "Modern signed-out landing page");
});

test("a complete title Tot chose is left alone", async (t) => {
  const store = fixture(t);
  store.set("task-identity:img", {
    id: "img",
    title: "Refresh the hero image",
    request,
    createdAt: "2026-10-20T04:50:00Z",
  } as never);
  let calls = 0;
  const namer = new TaskNamer(
    store,
    { request: (async () => (calls++, { title: "Other" })) as never },
    "/data",
  );
  await namer.run(now);
  assert.equal(calls, 0);
  assert.equal(title(store, now + 1), "Refresh the hero image");
});
