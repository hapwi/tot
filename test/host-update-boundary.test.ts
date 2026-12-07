import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { HostUpdateBusyError } from "../src/shared/host-update.ts";

test("the final native update boundary defers busy work without hiding identity failures", async (t) => {
  let inputs: object[] = [];
  let stopping = false;
  let ownedProjects = false;
  let intake = "inactive";
  const shell = {
    threads: [] as { activeRunId: string | null; status: string; pendingRuntimeRequest: null }[],
    archivedThreads: [],
  };
  const session = {
    id: "session",
    environmentId: "owned",
    threadId: "thread",
    activeRunId: "run" as string | null,
  };
  const projection = {
    thread: { id: "thread" },
    runs: [] as { status: string }[],
    subagents: [] as { status: string }[],
    runtimeRequests: [] as {
      id: string;
      status: string;
      kind: string;
      responseCapability: { type: string };
    }[],
  };
  const store = {
    get(key: string) {
      if (key === "connection" && ownedProjects) return { owner: "tot" };
      if (key === "coordinator-backend") return "tot-t3";
      if (key === "chat-current-session") return session.id;
      if (key.startsWith("chat-session:")) return session;
      if (key === "work-source:work") return { sessionId: session.id };
      if (key === "stop:work") return { completed: !stopping };
    },
    db: {
      prepare: () => ({ all: () => inputs.map((value) => ({ value: JSON.stringify(value) })) }),
    },
    all: () => [{ id: "work" }],
  };
  let renewed = 0;
  class Client {
    async shellSnapshot() {
      return shell;
    }
    async provisionAuthorization() {
      renewed++;
    }
    async request() {
      assert.ok(renewed > 0, "upgrade scopes must be renewed before checking the native boundary");
      return projection;
    }
    close() {}
  }
  Reflect.set(globalThis, "__totBoundaryFixture", { Client, intake: () => intake });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/src/chat/runtime.ts")) {
        if (specifier.endsWith("/host-service.ts")) {
          const module = new URL("../src/host-service.ts", import.meta.url);
          const fake = `
            export * from ${JSON.stringify(module.href)};
            export const serviceStatus = async () => globalThis.__totBoundaryFixture.intake();
            export const serviceStoppedAfterInterrupt = async () => false;
            export const serviceStart = () => { throw new Error("Unexpected service start"); };
            export const serviceStop = () => { throw new Error("Unexpected service stop"); };
            export const serviceReload = () => { throw new Error("Unexpected service reload"); };
          `;
          return next(`data:text/javascript,${encodeURIComponent(fake)}`, context);
        }
        if (specifier === "./t3-client.ts")
          return next(
            "data:text/javascript,export const T3ChatClient=globalThis.__totBoundaryFixture.Client",
            context,
          );
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    Reflect.deleteProperty(globalThis, "__totBoundaryFixture");
  });
  const { TotChatRuntime } = await import("../src/chat/runtime.ts");
  const runtime = new TotChatRuntime(store as never, "unused", "unused");
  const saved = { environmentId: "owned", sourceCommit: "old-source" } as never;
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  session.environmentId = "other";
  await assert.rejects(
    runtime.updateBoundary(saved),
    (error) => error instanceof Error && !(error instanceof HostUpdateBusyError),
  );
  session.environmentId = "owned";
  session.activeRunId = null;
  inputs = [{ sessionId: session.id, phase: "uncertain" }];
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  inputs = [];
  projection.thread.id = "other-thread";
  await assert.rejects(
    runtime.updateBoundary(saved),
    (error) => error instanceof Error && !(error instanceof HostUpdateBusyError),
  );
  projection.thread.id = "thread";
  projection.runs = [{ status: "running" }];
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  projection.runs = [{ status: "completed" }];
  projection.subagents = [{ status: "running" }];
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  projection.subagents = [];
  projection.runtimeRequests = [
    {
      id: "approval",
      status: "pending",
      kind: "approval",
      responseCapability: { type: "response" },
    },
  ];
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  projection.runtimeRequests = [
    {
      id: "question",
      status: "pending",
      kind: "user_input",
      responseCapability: { type: "message" },
    },
  ];
  stopping = true;
  await assert.rejects(runtime.updateBoundary(saved), HostUpdateBusyError);
  stopping = false;
  const boundary = await runtime.updateBoundary(saved);
  assert.ok(renewed > 0);
  assert.equal(boundary.environmentId, "owned");
  assert.deepEqual(boundary.retainedMessageQuestions, ["question"]);
  ownedProjects = true;
  shell.threads.push({
    activeRunId: "project-run",
    status: "running",
    pendingRuntimeRequest: null,
  });
  await assert.rejects(runtime.updateBoundary(saved), /project and background threads/);
  shell.threads = [];
  assert.equal((await runtime.updateBoundary(saved)).environmentId, "owned");
  intake = "active";
  const authorized = renewed;
  shell.threads.push({ activeRunId: "project-run", status: "running", pendingRuntimeRequest: null });
  await assert.rejects(runtime.updateBoundary(saved, { forQuit: true }), /project and background threads/);
  shell.threads = [];
  assert.deepEqual((await runtime.updateBoundary(saved, { forQuit: true })).retainedMessageQuestions, ["question"]);
  assert.equal(renewed, authorized, "a quit check does not provision new access");
});
