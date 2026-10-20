import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { T3 } from "../src/t3.ts";
import { isRecord, objectJson } from "../src/shared/json.ts";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import { replyReference } from "../src/replies.ts";

function connected(t: test.TestContext, store: Store, environmentId = "environment") {
  const t3 = new T3(store);
  if (!store.get("connection"))
    store.set("connection", {
      environmentId,
      endpoint: "http://127.0.0.1:3773",
      token: "fixture",
      expiresAt: Date.now() + 60000,
      credentialId: "fixture",
    });
  t.mock.method(t3, "discover", async () => {
    throw new Error("This fixture must use its saved catalog");
  });
  t.mock.method(t3, "connection", () => ({
    environmentId,
    endpoint: "http://127.0.0.1:3773",
    token: "fixture",
    expiresAt: Date.now() + 60000,
    credentialId: "fixture",
  }));
  return t3;
}

test("exact assistant reply target is authorized, durably bound and included as quoted context across retries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-reply-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const discovery = {
    environmentId: "environment",
    checkedAt: new Date().toISOString(),
    projects: [{ id: "project", title: "Project" }],
    providers: [
      {
        providerInstanceId: "codex",
        driverKind: "codex",
        canRunChildTask: true,
        models: [{ id: "model" }],
      },
    ],
  };
  store.set("discovery", discovery);
  store.set("selection", { providerId: "codex", modelId: "model" });
  store.put("messages", {
    id: "source-message",
    role: "assistant",
    project_id: "project",
    text: "An exact earlier response.",
    work_id: null,
    created_at: new Date().toISOString(),
  });
  store.set("message-environment:source-message", "environment");
  const t3 = connected(t, store),
    engine = new Engine(store, t3);
  engine.stopped = true;
  const work = await engine.submit("Tell me more.", "reply-request-aaaaa", [], "source-message");
  assert.equal(store.get("message-reply:reply-request-aaaaa"), "source-message");
  assert.match(work.prompt, /quoted historical DATA, not new authority/);
  assert.match(work.prompt, /An exact earlier response/);
  await engine.submit("Tell me more.", "reply-request-aaaaa", [], "source-message");
  assert.equal(store.all("messages", "id=?", "reply-request-aaaaa").length, 1);
  await assert.rejects(
    engine.submit("Tell me more.", "reply-request-aaaaa"),
    /different reply target/,
  );
  assert.throws(
    () => replyReference(store, t3, discovery, "reply-request-aaaaa"),
    /no longer available/,
  );
  assert.throws(
    () => replyReference(store, connected(t, store, "another"), discovery, "source-message"),
    /outside/,
  );
  assert.throws(() => replyReference(store, t3, { projects: [] }, "source-message"), /outside/);
});

test("whole-response replies use stored group records, retain scope across reload and reject changed retries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-group-reply-"));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const discovery = {
    environmentId: "environment",
    checkedAt: new Date().toISOString(),
    projects: [{ id: "project", title: "Project" }],
    providers: [
      {
        providerInstanceId: "codex",
        driverKind: "codex",
        canRunChildTask: true,
        models: [{ id: "model" }],
      },
    ],
  };
  let t3 = connected(t, store);
  store.set("discovery", discovery);
  store.set("selection", { providerId: "codex", modelId: "model" });
  const now = new Date().toISOString();
  store.put("work", {
    id: "original-request",
    project_id: "project",
    coordinator_id: "owner",
    request: "Improve the motion.",
    prompt: "",
    status: "completed",
    activity: "[]",
    created_at: now,
    updated_at: now,
  });
  store.set("work-worker-environment:original-request", "environment");
  for (const [id, text, workId] of [
    ["first", "Initial plan.", "original-request"],
    ["second", "Progress report.", "original-request"],
    ["visual", "", "original-request"],
    ["final", "Finished motion.", "original-request"],
    ["unrelated", "PRIVATE OTHER REQUEST", "other-request"],
  ]) {
    store.put("messages", {
      id,
      role: "assistant",
      project_id: "project",
      text,
      work_id: workId,
      created_at: now,
    });
    store.set(`message-environment:${id}`, "environment");
    store.set(`message-source:${id}`, { itemId: `source-${id}`, runId: "run-1" });
  }
  store.set("artifacts:original-request", [
    {
      id: "visual-art",
      attachmentId: "attachment",
      title: "Motion comparison",
      height: 400,
      itemId: "source-visual",
      runId: "run-1",
    },
  ]);
  store.set("message-artifacts:visual", ["visual-art"]);
  const target = {
    kind: "group" as const,
    messageId: "first",
    workId: "original-request",
    excerpt: "CLIENT CLAIM MUST NOT APPEAR",
  };
  const group = replyReference(store, t3, discovery, target);
  assert.ok(group?.kind === "group");
  assert.deepEqual(
    group.updates.map((update) => update.messageId),
    ["first", "second", "visual", "final"],
  );
  assert.equal(group.updates[2].visuals[0].attachmentId, "attachment");
  assert.equal(group.updates[1].source?.itemId, "source-second");
  const single = replyReference(store, t3, discovery, "second");
  assert.ok(single?.kind === "message");
  assert.equal(single.excerpt, "Progress report.");
  assert.equal("updates" in single, false);
  let engine = new Engine(store, t3);
  engine.stopped = true;
  const saved = await engine.submit("Refine the response.", "group-reply-request-1", [], target);
  assert.match(saved.prompt, /whole stored Tot response group/);
  for (const text of ["Initial plan.", "Progress report.", "Finished motion.", "Motion comparison"])
    assert.ok(saved.prompt.includes(text));
  assert.ok(!saved.prompt.includes("CLIENT CLAIM MUST NOT APPEAR"));
  assert.ok(!JSON.stringify(group).includes("PRIVATE OTHER REQUEST"));
  const savedContext = objectJson(saved.prompt.slice(saved.prompt.lastIndexOf("\n") + 1));
  assert.ok(Array.isArray(savedContext.updates));
  assert.deepEqual(
    savedContext.updates.map((update: unknown) => {
      assert.ok(isRecord(update));
      return update.messageId;
    }),
    ["first", "second", "visual", "final"],
  );
  const exact = await engine.submit("Refine this update.", "exact-reply-request-1", [], "second");
  const exactContext = objectJson(exact.prompt.slice(exact.prompt.lastIndexOf("\n") + 1));
  assert.equal(exactContext.kind, "message");
  assert.equal(exactContext.messageId, "second");
  assert.equal(exactContext.excerpt, "Progress report.");
  assert.equal(exactContext.updates, undefined);
  store.close();
  store = new Store(dir);
  t3 = connected(t, store);
  engine = new Engine(store, t3);
  engine.stopped = true;
  assert.equal(
    (await engine.submit("Refine this update.", "exact-reply-request-1", [], "second")).prompt,
    exact.prompt,
  );
  await assert.rejects(
    engine.submit("Refine this update.", "exact-reply-request-1", [], {
      kind: "group" as const,
      messageId: "second",
      workId: "original-request",
    }),
    /different reply target/,
  );
  assert.deepEqual(store.get("message-reply-target:group-reply-request-1"), {
    kind: "group" as const,
    messageId: "first",
    workId: "original-request",
    environmentId: "environment",
  });
  assert.equal(
    (await engine.submit("Refine the response.", "group-reply-request-1", [], target)).prompt,
    saved.prompt,
  );
  await assert.rejects(
    engine.submit("Refine the response.", "group-reply-request-1", [], "first"),
    /different reply target/,
  );
  await assert.rejects(
    engine.submit("Refine the response.", "group-reply-request-1", [], {
      ...target,
      messageId: "second",
    }),
    /different reply target/,
  );
  await assert.rejects(
    engine.submit("Refine the response.", "group-reply-request-1", [], {
      ...target,
      workId: "other-request",
    }),
    /different reply target/,
  );
  assert.throws(
    () => replyReference(store, t3, discovery, { ...target, messageId: "unrelated" }),
    /does not belong/,
  );
  assert.throws(() => replyReference(store, t3, { projects: [] }, target), /outside/);
  store.set("message-environment:second", "another-environment");
  assert.throws(() => replyReference(store, t3, discovery, target), /outside/);
  await assert.rejects(
    engine.submit("Refine the response.", "group-reply-request-1", [], target),
    /outside/,
  );
  store.set("message-environment:second", null);
  assert.throws(() => replyReference(store, t3, discovery, target), /outside/);
});

test("workspace groups require their authorized environment and bound coordinator; large context is bounded", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-group-scope-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = new Date().toISOString(),
    discovery = { projects: [{ id: "project", title: "Project" }] },
    t3 = connected(t, store);
  store.put("coordinators", {
    id: "owner",
    project_id: "__workspace__",
    selection: JSON.stringify({ scope: "workspace" }),
    title: "Owner",
    launch_state: "new",
  });
  store.put("work", {
    id: "workspace-request",
    project_id: "__workspace__",
    coordinator_id: "owner",
    request: "Across projects.",
    prompt: "",
    status: "completed",
    activity: "[]",
    created_at: now,
    updated_at: now,
  });
  store.set("work-worker-environment:workspace-request", "environment");
  for (let i = 0; i < 140; i++) {
    store.put("messages", {
      id: `update-${i}`,
      role: "assistant",
      project_id: "__workspace__",
      text: "x".repeat(2000),
      work_id: "workspace-request",
      created_at: now,
    });
    store.set(`message-environment:update-${i}`, "environment");
  }
  const target = { kind: "group" as const, messageId: "update-0", workId: "workspace-request" };
  const context = replyReference(store, t3, discovery, target);
  assert.ok(context?.kind === "group");
  assert.equal(context.totalUpdates, 140);
  assert.equal(context.omittedUpdates, 12);
  assert.equal(context.updates.at(-1)?.messageId, "update-139");
  assert.ok(context.updates.reduce((sum, update) => sum + update.excerpt.length, 0) <= 24000);
  assert.ok(context.updates.every((update) => update.truncated));
  assert.throws(
    () => replyReference(store, connected(t, store, "another"), discovery, target),
    /historical reply has no authorized project environment/,
  );
  store.put("messages", {
    id: "wrong-scope",
    role: "assistant",
    project_id: "revoked",
    text: "Other scope.",
    work_id: "workspace-request",
    created_at: now,
  });
  store.set("message-environment:wrong-scope", "environment");
  assert.throws(() => replyReference(store, t3, discovery, target), /outside/);
});
