import test from "node:test";
import assert from "node:assert/strict";
import { servicePage, serviceRecovery } from "../desktop/service-startup.ts";
import { updateRecovery, watchFleetUpdate } from "../desktop/update-recovery.ts";
import type { HostUpdateNotice } from "../src/shared/host-update.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a paired desktop waits across an iPhone-initiated restart for the exact host and request", () => {
  const events: string[] = [];
  const observe = watchFleetUpdate({
    waiting: () => events.push("waiting"),
    completed: () => events.push("completed"),
    interrupted: () => events.push("interrupted"),
  });
  const notice = (phase: NonNullable<HostUpdateNotice["request"]>["phase"]): HostUpdateNotice => ({
    instanceId: "host",
    request: { id: "phone-request", version: "0.2.0", phase },
  });
  observe(null); // Ordinary outage, nothing to announce.
  observe(notice("queued"));
  observe(notice("installing"));
  observe(null);
  observe(null);
  observe({ ...notice("completed"), instanceId: "another-host" });
  assert.deepEqual(events, ["waiting", "interrupted"]);
  observe(notice("installing"));
  observe(null);
  observe(notice("completed"));
  observe(notice("completed"));
  assert.deepEqual(events, ["waiting", "interrupted", "waiting", "completed"]);
});

test("a reachable host cannot dismiss a fleet update before it verifies the receipt", () => {
  let hidden = false;
  const screen = updateRecovery({
    show: () => {},
    hide: () => {
      hidden = true;
    },
  });
  screen.restore(true);
  screen.connected();
  screen.conversationReady();
  assert.equal(hidden, false);
  screen.restore();
  screen.connected();
  assert.equal(hidden, false);
  screen.conversationReady();
  assert.equal(hidden, true);
});

test("an update masks the planned outage, then waits for the new document's conversation", async () => {
  const states: string[] = [];
  let loads = 0;
  let finishChat!: () => void;
  let available = false;
  const screen = updateRecovery({
    show: (state) => states.push(state.detail ?? state.error ?? "connection"),
    hide: () => states.push("hidden"),
  });
  const page = servicePage({
    connect: async () => {
      if (!available) throw new Error("offline");
    },
    load: async () => {
      loads++;
      screen.navigation();
      finishChat = screen.conversationReady;
    },
    closed: () => false,
  });
  const recovery = serviceRecovery({
    ready: page.ready,
    show: screen.connection,
    hide: screen.connected,
    closed: () => false,
  });
  screen.install("Installing");
  screen.conversationReady(); // Acknowledgement from the old document is not enough.
  screen.restore();
  const pending = recovery.recover();
  await tick();
  assert.ok(!states.includes("offline"));
  available = true;
  assert.equal(recovery.retry(), pending);
  await pending;
  assert.equal(loads, 1);
  assert.equal(states.at(-1), "Restoring your conversation");
  assert.ok(!states.includes("hidden"));
  finishChat();
  assert.equal(states.at(-1), "hidden");
  recovery.close();
});

test("an acknowledgement before the document finishes loading does not get lost", () => {
  let hidden = 0;
  const screen = updateRecovery({ show: () => {}, hide: () => hidden++ });
  screen.restore();
  screen.navigation();
  screen.conversationReady();
  assert.equal(hidden, 0);
  screen.connected();
  assert.equal(hidden, 1);
});

test("a slow update has recovery actions and can automatically finish after timing out", () => {
  let expire!: () => void;
  let last: Parameters<Parameters<typeof updateRecovery>[0]["show"]>[0] | undefined;
  let hidden = 0;
  const screen = updateRecovery({
    show: (state) => (last = state),
    hide: () => hidden++,
    schedule: (fn) => {
      expire = fn;
      return () => {};
    },
  });
  screen.restore();
  screen.connection({ checking: false, error: "offline" });
  expire();
  assert.equal(last?.updateRecovery, "host");
  assert.equal(last?.canOpenApp, false);
  screen.openApp();
  assert.equal(hidden, 0);
  screen.connected();
  assert.equal(last?.updateRecovery, "conversation");
  assert.equal(last?.canOpenApp, true);
  assert.equal(screen.retry().reload, true);
  expire();
  assert.equal(last?.canOpenApp, false);
  screen.conversationReady();
  screen.connected();
  assert.equal(hidden, 1);
});

test("a ready host gets a short chat deadline and repeated readiness does not postpone Open Tot", () => {
  let expire!: () => void;
  let last: Parameters<Parameters<typeof updateRecovery>[0]["show"]>[0] | undefined;
  const delays: number[] = [];
  let hidden = 0;
  const screen = updateRecovery({
    show: (state) => (last = state),
    hide: () => hidden++,
    schedule: (next, delayMs) => {
      expire = next;
      delays.push(delayMs);
      return () => {};
    },
  });
  screen.restore();
  screen.connected();
  screen.connected();
  assert.deepEqual(delays, [45_000, 8_000]);
  assert.equal(last?.updating, true);
  expire();
  assert.equal(last?.updateRecovery, "conversation");
  assert.equal(last?.canOpenApp, true);
  screen.openApp();
  assert.equal(hidden, 1);
  assert.equal(screen.restoring, false);
});

test("concurrent startup and recovery share one page load", async () => {
  let finish!: () => void;
  let loads = 0;
  const page = servicePage({
    connect: async () => {},
    load: () => {
      loads++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    closed: () => false,
  });
  const startup = page.ready();
  await tick();
  assert.equal(page.ready(), startup);
  assert.equal(loads, 1);
  assert.equal(page.needsLoad, true);
  finish();
  await startup;
  assert.equal(page.needsLoad, false);
  await page.ready();
  assert.equal(loads, 1);
});

test("an update refresh waits for an earlier navigation and only completes after its fresh document", async () => {
  const finish: (() => void)[] = [];
  let navigating = false;
  const page = servicePage({
    connect: async () => {},
    load: async () => {
      assert.equal(navigating, false, "a second navigation would abort the first with ERR_ABORTED");
      navigating = true;
      await new Promise<void>((resolve) => {
        finish.push(resolve);
      });
      navigating = false;
    },
    closed: () => false,
  });
  const startup = page.ready();
  await tick();
  const update = page.reload();
  assert.equal(update, startup);
  assert.equal(finish.length, 1);
  finish[0]!();
  await tick();
  assert.equal(finish.length, 2, "the new client still gets its required refresh");
  assert.equal(navigating, true);
  finish[1]!();
  await update;
  await page.ready();
  assert.equal(finish.length, 2, "later readiness does not reload the updated page again");
});

test("service recovery retains the existing document and reloads only after a document failure", async () => {
  const events: string[] = [];
  let unavailable = false;
  const page = servicePage({
    connect: async () => {
      events.push("connect");
      if (unavailable) throw new Error("offline");
    },
    load: async () => {
      events.push("load");
    },
    closed: () => false,
  });
  await page.ready();
  unavailable = true;
  await assert.rejects(page.ready(), /offline/);
  unavailable = false;
  await page.ready();
  assert.deepEqual(events, ["connect", "load", "connect", "connect"]);
  page.failed();
  await page.ready();
  assert.deepEqual(events, ["connect", "load", "connect", "connect", "connect", "load"]);
});

test("closing a window during service readiness never loads another document", async () => {
  let release!: () => void;
  let closed = false;
  let loads = 0;
  const page = servicePage({
    connect: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    load: async () => {
      loads++;
    },
    closed: () => closed,
  });
  const waiting = page.ready();
  closed = true;
  release();
  await waiting;
  assert.equal(loads, 0);
});

test("an unavailable host retries automatically and dismisses its screen after recovery", async () => {
  let attempts = 0;
  const states: boolean[] = [];
  let hidden = 0;
  const recovery = serviceRecovery({
    ready: async () => {
      if (++attempts === 1) throw new Error("Host unreachable");
    },
    show: (state) => states.push(state.checking),
    hide: () => {
      hidden++;
    },
    closed: () => false,
    retryMs: 1,
  });
  await recovery.recover();
  assert.equal(attempts, 2);
  assert.deepEqual(states, [true, false, true]);
  assert.equal(hidden, 1);
  recovery.close();
});

test("manual retries wake the same reconnect loop without overlapping attempts", async () => {
  let attempts = 0;
  let finish!: () => void;
  const recovery = serviceRecovery({
    ready: async () => {
      if (++attempts === 1) throw new Error("offline");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    show: () => {},
    hide: () => {},
    closed: () => false,
    retryMs: 60_000,
  });
  const pending = recovery.recover();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(recovery.retry(), pending);
  assert.equal(recovery.recover(), pending);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(recovery.retry(), pending);
  assert.equal(attempts, 2);
  finish();
  await pending;
  recovery.close();
});

test("closing during backoff cancels further attempts and screen updates", async () => {
  let attempts = 0;
  let hidden = 0;
  const recovery = serviceRecovery({
    ready: async () => {
      attempts++;
      throw new Error("offline");
    },
    show: () => {},
    hide: () => {
      hidden++;
    },
    closed: () => false,
    retryMs: 60_000,
  });
  const pending = recovery.recover();
  await new Promise((resolve) => setImmediate(resolve));
  recovery.close();
  await pending;
  assert.equal(attempts, 1);
  assert.equal(hidden, 0);
  assert.equal(recovery.retry(), null);
});
