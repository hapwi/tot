import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { hostIdentityView, hostUpdateBoundaryView } from "../src/host-update-boundary.ts";
import {
  hostControllerPollMs,
  hostReconnectWaitMs,
  updatePlanPollMs,
} from "../src/update-timing.ts";
import { writeHashedBody } from "../src/update-download.ts";

const root = new URL("..", import.meta.url);

test("the host update boundary is the session, not the message history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tot-update-boundary-"));
  let store: Store | undefined;
  t.after(async () => {
    store?.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  store = new Store(dir);
  store.set("pairing:instanceId", "inst");
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "sess");
  store.set("chat-session:sess", {
    id: "sess",
    backend: "tot",
    epoch: "1",
    state: "running",
    environmentId: "env",
    activeRunId: "run",
    activeInputId: "input",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const boundary = hostUpdateBoundaryView(store);
  assert.equal(boundary.coordinator.backend, "tot-t3");
  assert.equal(boundary.coordinator.session?.activeRunId, "run");
  assert.equal(boundary.coordinator.session?.activeInputId, "input");
  assert.equal(JSON.stringify(boundary).includes("messages"), false);
  const identity = hostIdentityView(store, {
    version: "0.15.4",
    sourceCommit: "a".repeat(40),
    workerEnvironmentId: "env",
    projectExecution: "tot",
  });
  assert.equal(identity.host.version, "0.15.4");
  assert.equal(identity.chatEnvironmentId, null);
  assert.equal("devices" in identity, false);
  assert.equal("network" in identity, false);
});

test("a release body is hashed while it is written", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tot-update-download-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const payload = Buffer.from("tot-update-bytes");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payload.subarray(0, 4));
      controller.enqueue(payload.subarray(4));
      controller.close();
    },
  });
  const destination = join(dir, "asset");
  const digest = await writeHashedBody(stream, destination, {
    limit: 100,
    expectedSize: payload.length,
  });
  assert.equal(digest, createHash("sha256").update(payload).digest("hex"));
  assert.equal(await readFile(destination, "utf8"), "tot-update-bytes");
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payload);
      controller.close();
    },
  });
  await assert.rejects(
    () => writeHashedBody(oversized, join(dir, "big"), { limit: 3 }),
    /exceeds its recorded size/,
  );
});

test("update polls stay on the faster intervals", async () => {
  assert.equal(hostControllerPollMs, 1000);
  assert.equal(updatePlanPollMs, 1000);
  assert.equal(hostReconnectWaitMs, 500);
  const read = (path: string) => readFile(new URL(path, root), "utf8");
  const [main, plan, client, installer] = await Promise.all([
    read("desktop/main.ts"),
    read("web/src/hooks/use-update-everything.ts"),
    read("desktop/host-update-client.ts"),
    read("scripts/host-install.ts"),
  ]);
  assert.match(main, /hostControllerPollMs/);
  assert.doesNotMatch(main, /controlHostUpdate\(\), 10000\)/);
  assert.match(plan, /updatePlanPollMs/);
  assert.doesNotMatch(plan, /setInterval\(\(\) => void load\(\), 5000\)/);
  assert.match(client, /hostReconnectWaitMs/);
  assert.match(installer, /\/api\/machines\?identity=1/);
  assert.match(installer, /\/api\/host-update-boundary/);
  // A legacy host may need one fallback after the identity route returns 404.
  const fallback = installer.indexOf("/api/state?messages=1");
  assert.ok(fallback > 0);
  assert.match(installer.slice(fallback - 150, fallback), /if \(status.status === 404\)/);
  assert.equal(installer.lastIndexOf("/api/state?messages=1"), fallback);
});
