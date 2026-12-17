import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applySpecialist,
  specialistCommand,
  specialist,
  specialistRoutinePrompt,
  withSpecialist,
} from "../src/specialists.ts";
import { CoordinatorBase } from "../src/provider/coordinator-base.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
const profile = {
  action: "save",
  id: "browser-scout",
  name: "Scout",
  job: "Find evidence on the requested website.",
  antiJobs: "Never post or purchase.",
  voice: "Concise and factual",
  wake: "on-demand",
};
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-specialists-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}
test("specialists save complete bounded roles and return persisted readback", (t) => {
  const store = fixture(t);
  const saved = specialistCommand(store, profile);
  assert.deepEqual(saved, specialist(store, profile.id));
  specialistCommand(store, { ...profile, voice: "Short" });
  assert.equal(specialist(store, profile.id).voice, "Short");
  assert.throws(() => specialistCommand(store, { ...profile, job: "" }), /one job/);
  assert.throws(() => specialistCommand(store, { ...profile, wake: "both" }), /routineIds/);
  specialistCommand(store, { action: "delete", id: profile.id });
  assert.throws(() => specialist(store, profile.id), /existing/);
});
test("specialist delegation preserves the native target, idempotency and bounded task", (t) => {
  const store = fixture(t);
  specialistCommand(store, profile);
  const target = {
    providerInstanceId: "custom",
    model: "exact",
    options: { reasoningEffort: "max" },
  };
  const args = {
    specialistId: profile.id,
    task: "Inspect only the release page.",
    target,
    clientRequestId: "one-round",
    isolation: "none",
  } as Record<string, unknown>;
  applySpecialist(store, "delegate_task", args);
  assert.equal(args.specialistId, undefined);
  assert.equal(args.target, target);
  assert.equal(args.clientRequestId, "one-round");
  assert.match(String(args.task), /Never post or purchase/);
  assert.ok(String(args.task).endsWith("Inspect only the release page."));
  assert.throws(
    () => applySpecialist(store, "preview_open", { specialistId: profile.id }),
    /cannot dispatch/,
  );
  assert.ok(
    withSpecialist({
      name: "delegate_task",
      inputSchema: { type: "object", properties: { task: { type: "string" } } },
    }).inputSchema?.properties,
  );
});
test("routine profiles bind existing schedules without creating or changing them", (t) => {
  const store = fixture(t);
  store.db.exec("CREATE TABLE tot_routines(id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const value = JSON.stringify({ id: "weekly", prompt: "Read results", deletedAt: null });
  store.statement("INSERT INTO tot_routines VALUES (?,?)").run("weekly", value);
  specialistCommand(store, { ...profile, wake: "both", routineIds: ["weekly"] });
  assert.match(specialistRoutinePrompt(store, "weekly", "Read results"), /browser-scout/);
  assert.equal(specialistRoutinePrompt(store, "other", "Original"), "Original");
  assert.equal(
    store.statement("SELECT value FROM tot_routines WHERE id=?").get("weekly")?.value,
    value,
  );
  assert.throws(
    () =>
      specialistCommand(store, { ...profile, id: "other", wake: "both", routineIds: ["weekly"] }),
    /another specialist/,
  );
});

test("specialist changes require current user authority and are unavailable to routine controls", async (t) => {
  const store = fixture(t);
  const work = { id: "request", request: "Create a browser scout.", run_id: "run" };
  store.set("provider-input:input", { workId: work.id });
  let verified = 0;
  const context = {
    store,
    session: () => ({ activeInputId: "input" }),
    work: () => work,
    source: () => ({
      assertCurrent() {},
      async verify() {
        verified++;
      },
    }),
  };
  const tool = (args: Record<string, unknown>) =>
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_specialists", args);
  await assert.rejects(tool({ ...profile, evidence: "not the user" }), /current user's/);
  await tool({ ...profile, evidence: work.request });
  assert.equal(verified, 1);
  store.set(`work-kind:${work.id}`, "routine-control");
  await assert.rejects(tool({ ...profile, evidence: work.request }), /background turn cannot authorize/);
  assert.deepEqual(await tool({ action: "get", id: profile.id }), specialist(store, profile.id));
});

test("native specialist tasks retain the backend task receipt and exact model options", async (t) => {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  specialistCommand(store, profile);
  const session = { id: "session", environmentId: "tot-own", threadId: "parent" };
  t.mock.method(chat, "requireSession", () => session);
  t.mock.method(chat, "source", () => ({ verify: async () => ({}), assertCurrent() {} }));
  const bridge = new NativeMcp(chat);
  let forwarded: Record<string, unknown> | undefined;
  t.mock.method(bridge, "client", () => ({
    rpc: async (method: string, input: Record<string, unknown>) => {
      if (method === "tools/list")
        return {
          tools: [
            {
              name: "delegate_task",
              inputSchema: { type: "object", properties: { task: { type: "string" } } },
            },
          ],
        };
      forwarded = input.arguments as Record<string, unknown>;
      return { structuredContent: { taskId: "task", childThreadId: "child" } };
    },
  }));
  const target = { providerInstanceId: "custom", model: "chosen", options: { effort: "max" } };
  await bridge.call(
    { workId: "request", coordinatorRunId: "run" },
    { nativeAuthorizationHeader: "fixture" },
    "delegate_task",
    { task: "Read the page", specialistId: profile.id, clientRequestId: "round", target },
  );
  assert.equal(forwarded?.target, target);
  assert.equal(forwarded?.specialistId, undefined);
  assert.match(String(forwarded?.task), /Never post or purchase/);
  assert.deepEqual(store.get("chat-child-receipt:task"), {
    taskId: "task",
    childThreadId: "child",
    sessionId: "session",
    environmentId: "tot-own",
    threadId: "parent",
    sourceWorkId: "request",
    parentRunId: "run",
    accepted: true,
  });
});
