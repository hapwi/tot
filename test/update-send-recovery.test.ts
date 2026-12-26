import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { StateProjector } from "../src/state-feed.ts";
import { T3 } from "../src/t3.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { renewalLeadMs } from "../src/chat/t3-client.ts";
import type { ChatCommand, ChatProjection } from "../src/chat/contracts.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeProviderThread,
  nativeRun,
} from "./fixtures/native-projection.ts";

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.endsWith("/src/chat/runtime.ts") &&
      specifier.endsWith("/host-service.ts")
    ) {
      const original = new URL("../src/host-service.ts", import.meta.url);
      return next(
        "data:text/javascript," +
          encodeURIComponent(`
        export * from ${JSON.stringify(original.href)};
        export const serviceStatus = async (unit) => globalThis.updateSendServices.status(unit);
        export const serviceStop = async (unit) => globalThis.updateSendServices.stop(unit);
        export const serviceStoppedAfterInterrupt = async () => false;
      `),
        context,
      );
    }
    return next(specifier, context);
  },
});
const { TotChatRuntime } = await import("../src/chat/runtime.ts").finally(() => hook.deregister());

for (const savedBeforeDisconnect of [false, true]) {
  test(`host update and restart after disconnect ${savedBeforeDisconnect ? "after" : "before"} native save`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "tot-update-send-"));
    const journal = join(directory, "native-projection.json");
    const origin = "http://127.0.0.1:4317",
      endpoint = "http://127.0.0.1:4319";
    const id = "message-spanning-host-update",
      text = "Keep this exact message across the update.";
    const original = nativeRun("original-run", "thread", "running", {
      userMessageId: id,
      providerThreadId: "native",
      activeAttemptId: "attempt",
    });
    const resumed = nativeRun("resumed-run", "thread", "running", {
      ordinal: 2,
      restartContinuationOfRunId: original.id,
      userMessageId: `message:restart-continuation:${original.id}`,
    });
    const projection = () => JSON.parse(readFileSync(journal, "utf8")) as ChatProjection;
    const save = (value: ChatProjection) => writeFileSync(journal, JSON.stringify(value));
    save(
      nativeProjection({
        providerThreads: [
          nativeProviderThread("native", {
            status: "active",
            providerSessionId: "provider",
            nativeThreadRef: { nativeId: "exact", strength: "strong", driver: "codex" },
          }),
        ],
        providerSessions: [
          {
            id: "provider",
            status: "ready",
            driver: "codex",
            providerInstanceId: "fixture-provider",
          },
        ] as ChatProjection["providerSessions"],
        providerTurns: [
          { runAttemptId: "attempt", providerThreadId: "native", status: "running" },
        ] as ChatProjection["providerTurns"],
      }),
    );
    let store = new Store(directory),
      backend = "active",
      intake = "active",
      stops = 0,
      restarted = false;
    let chat: T3ChatCoordinator | undefined;
    const commands: ChatCommand[] = [];
    const synchronized = Promise.withResolvers<void>();
    let resumedStream: ((event: unknown) => void) | undefined;
    Reflect.set(globalThis, "updateSendServices", {
      status: (unit: string) => (unit === "tot-local.service" ? intake : backend),
      stop: (unit: string) => {
        assert.equal(unit, "tot-chat.service");
        assert.equal(intake, "inactive");
        const current = projection();
        if (current.runs.some((run) => run.id === original.id))
          save({ ...current, runs: [{ ...original, status: "cancelled" }] });
        stops++;
        backend = "inactive";
      },
    });
    t.after(() => {
      chat?.close();
      store.close();
      Reflect.deleteProperty(globalThis, "updateSendServices");
      rmSync(directory, { recursive: true, force: true });
    });
    class Socket extends EventTarget {
      static OPEN = 1;
      readyState = 0;
      constructor(url: URL) {
        super();
        assert.equal(url.host, new URL(endpoint).host);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event("open"));
        });
      }
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event("close"));
      }
      send(data: string) {
        const request = JSON.parse(data);
        if (request._tag !== "Request") return;
        const reply = (frame: object) =>
          this.dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({ requestId: request.id, ...frame }),
            }),
          );
        const answer = (value: unknown) =>
          reply({ _tag: "Exit", exit: { _tag: "Success", value } });
        const chunk = (...values: unknown[]) => reply({ _tag: "Chunk", values });
        queueMicrotask(() => {
          assert.equal(backend, "active");
          switch (request.tag) {
            case "orchestration.dispatchCommand": {
              const command = request.payload as ChatCommand;
              commands.push(command);
              assert.equal(command.type, "message.dispatch");
              if (restarted) {
                answer({ sequence: 9 });
                break;
              }
              if (savedBeforeDisconnect) {
                const current = projection();
                save({
                  ...current,
                  runs: [original],
                  messages: [
                    nativeMessage(command.messageId, { text: command.text, runId: original.id }),
                  ],
                });
              }
              this.close();
              break;
            }
            case "server.getConfig":
              answer({
                providers: [],
                environment: {
                  environmentId: "owned",
                  capabilities: {
                    threadRestartContinuation: true,
                  },
                },
                settings: { continueThreadsAfterServerUpdate: true },
              });
              break;
            case "orchestration.subscribeShell":
              chunk({ kind: "snapshot", snapshot: { threads: [], archivedThreads: [] } });
              break;
            case "orchestration.getThreadProjection":
              assert.equal(request.payload.threadId, "thread");
              answer(projection());
              break;
            case "orchestration.subscribeThread":
              assert.equal(request.payload.threadId, "thread");
              chunk(
                { kind: "snapshot", snapshotSequence: 8, projection: projection() },
                { kind: "synchronized" },
              );
              resumedStream = chunk;
              synchronized.resolve();
              break;
            default:
              assert.fail(`Unexpected RPC ${request.tag}`);
          }
        });
      }
    }
    const websocket = globalThis.WebSocket;
    globalThis.WebSocket = Socket as unknown as typeof WebSocket;
    t.after(() => {
      globalThis.WebSocket = websocket;
    });
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url === endpoint + "/.well-known/t3/environment")
        return Response.json({ environmentId: "owned", orchestrationProtocolVersion: 2 });
      assert.equal(url, endpoint + "/api/auth/websocket-ticket");
      return Response.json({ ticket: "fixture-ticket" });
    });
    const saved = { environmentId: "owned", sourceCommit: "source", endpoint };
    store.set("chat-t3-runtime", saved as never);
    store.set("chat-t3-auth", {
      environmentId: "owned",
      endpoint,
      accessToken: "fixture",
      expiresAt: Date.now() + renewalLeadMs + 60_000,
      scopes: [
        "orchestration:read",
        "diagnostics:read",
        "orchestration:operate",
        "settings:write",
        "providers:manage",
        "filesystem:read",
        "filesystem:write",
        "preview:operate",
        "terminal:read",
        "terminal:operate",
      ],
    } as never);
    store.set("coordinator-backend", "tot-t3");
    store.set("connection", { owner: "tot", environmentId: "owned" } as never);
    store.set("chat-current-session", "main");
    store.set("chat-session:main", {
      id: "main",
      backend: "tot-t3",
      threadId: "thread",
      projectId: "project",
      epoch: "epoch",
      environmentId: "owned",
      state: "idle",
      selection: {
        providerId: "fixture-provider",
        providerTitle: "Fixture",
        modelId: "fixture-model",
        modelTitle: "Fixture",
      },
    } as never);
    const openChat = () => {
      const coordinator = new T3ChatCoordinator(store, new T3(store), directory, origin, () => {});
      t.mock.method(coordinator, "refreshInstructions", async () => {});
      coordinator.catalogSubscription = true;
      coordinator.budgeting = Promise.resolve();
      coordinator.suggestionThread = "thread";
      return coordinator;
    };
    chat = openChat();
    chat.synchronized = true;
    assert.equal((await chat.submit(text, id))?.id, id);
    await assert.rejects(chat.dispatches.get("main")!.promise, /acceptance is uncertain/);
    assert.deepEqual(
      projection().messages.map((message) => message.id),
      savedBeforeDisconnect ? [id] : [],
    );
    const unresolved = store.get(`provider-input:${id}`)!;
    assert.equal(unresolved.phase, "uncertain");
    // Before this update, foreground payloads were stored in the work and message rows.
    if (!savedBeforeDisconnect) {
      const { command: _command, ...legacyReceipt } = unresolved;
      store.set(`provider-input:${id}`, legacyReceipt);
    }
    chat.close();
    intake = "inactive";

    let runtime = new TotChatRuntime(store, directory, "unused");
    const pause = await runtime.updateBoundary(saved as never, { pauseActive: true });
    assert.ok("phase" in pause);
    assert.equal(pause.phase, "paused");
    assert.equal(stops, 1);
    store.close();
    store = new Store(directory);
    runtime = new TotChatRuntime(store, directory, "unused");
    assert.deepEqual(await runtime.updateBoundary(saved as never), pause);

    restarted = true;
    backend = intake = "active";
    chat = openChat();
    chat.recover();
    await synchronized.promise;
    assert.equal(chat.synchronized, true);
    const history = new StateProjector({ store } as never);
    const message = () => history.messages().messages.find((row) => row.id === id);
    assert.equal(message()?.text, text);
    assert.equal((await chat.submit(text, id))?.id, id);
    assert.deepEqual(
      commands.map((command) => command.commandId),
      [`tot-chat:${id}`],
    );
    assert.deepEqual(
      projection().messages.map((message) => message.id),
      savedBeforeDisconnect ? [id] : [],
    );
    if (savedBeforeDisconnect) {
      assert.equal(chat.requireSession().activeRunId, original.id);
      assert.equal(message()?.delivery, null);
      const current = projection();
      save({ ...current, runs: [...current.runs, resumed] });
      resumedStream!({
        kind: "event",
        sequence: 9,
        event: { type: "run.created", payload: resumed },
      });
      assert.equal(chat.work(id)?.run_id, resumed.id);
      assert.equal(chat.trackedSend(id)?.phase, "working");
      assert.equal(chat.work(id)?.error, null);
    } else {
      assert.deepEqual(chat.trackedSend(id), { id, working: false, phase: "unconfirmed" });
      assert.equal(message()?.delivery?.phase, "unconfirmed");
      assert.equal(chat.requireSession().state, "idle");
      assert.equal(chat.requireSession().activeInputId, null);
      assert.equal(
        (await runtime.updateBoundary(saved as never, { forQuit: true })).environmentId,
        "owned",
      );
      chat.close();
      intake = "inactive";
      const resumed = await runtime.updateBoundary({ ...saved, sourceCommit: "next" } as never, {
        pauseActive: true,
      });
      assert.ok("phase" in resumed);
      assert.equal(resumed.phase, "paused");
      assert.equal(stops, 2);
    }
    assert.equal(commands.length, 1);
  });
}
