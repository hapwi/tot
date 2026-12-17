import test from "node:test";
import assert from "node:assert/strict";
import { BUSY_HOST_RETRY_MS, watchLocalHostUpdate } from "./fixtures/desktop-contracts/host-updates.ts";
import type { HostInstallResult, HostUpdateStatus } from "../src/shared/host-update.ts";
import { servicePage } from "./fixtures/desktop-contracts/service-startup.ts";

const initial: HostInstallResult = {
  origin: "http://127.0.0.1:4317",
  version: "0.6.0-alpha.3",
  deferred: { version: "0.6.0-alpha.4", reason: "Waiting for current turn" },
};
function fixture(install: () => Promise<HostInstallResult>) {
  let retry: (() => Promise<void>) | undefined;
  const statuses: (HostUpdateStatus | undefined)[] = [];
  const close = watchLocalHostUpdate({
    initial,
    install,
    emit: (status) => statuses.push(status),
    schedule: (next) => {
      assert.equal(retry, undefined, "only one retry can be queued");
      retry = next;
      return () => {
        retry = undefined;
      };
    },
  });
  return {
    statuses,
    close,
    queued: () => Boolean(retry),
    async tick() {
      const next = retry;
      retry = undefined;
      await next?.();
    },
  };
}

test("the default busy-host schedule retries after five seconds and not sooner", async (t) => {
  assert.equal(BUSY_HOST_RETRY_MS, 5000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const statuses: (HostUpdateStatus | undefined)[] = [];
  const close = watchLocalHostUpdate({
    initial,
    install: async () => {
      attempts += 1;
      return initial;
    },
    emit: (status) => statuses.push(status),
  });
  try {
    assert.equal(statuses[0]?.phase, "waiting");
    assert.equal(attempts, 0, "a busy host is not interrupted");
    t.mock.timers.tick(BUSY_HOST_RETRY_MS - 1);
    assert.equal(attempts, 0);
    t.mock.timers.tick(1);
    assert.equal(attempts, 1);
    close();
    t.mock.timers.tick(BUSY_HOST_RETRY_MS);
    assert.equal(attempts, 1, "closing cancels the next busy-host retry");
  } finally {
    close();
  }
});

test("deferred host retries stay serial, retain waiting status, and clear on success", async () => {
  let finish!: (result: HostInstallResult) => void;
  let attempts = 0;
  const f = fixture(async () => {
    attempts++;
    if (attempts === 1) return initial;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  assert.equal(f.statuses[0]?.phase, "waiting");
  await f.tick();
  assert.equal(attempts, 1);
  const inFlight = f.tick();
  assert.equal(f.queued(), false, "do not schedule while installer is running");
  finish({ ...initial, deferred: undefined });
  await inFlight;
  assert.equal(f.statuses.at(-1), undefined);
  assert.equal(f.queued(), false);
});

test("closing cancels queued retries and suppresses late results", async () => {
  const queued = fixture(async () => {
    throw new Error("must not run");
  });
  queued.close();
  await queued.tick();
  assert.equal(queued.statuses.length, 1);
  let finish!: (result: HostInstallResult) => void;
  const running = fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const inFlight = running.tick();
  running.close();
  finish(initial);
  await inFlight;
  assert.equal(running.statuses.length, 1);
  assert.equal(running.queued(), false);
});

test("unexpected failures or a changed origin stop retries and need attention", async () => {
  for (const install of [
    async () => {
      throw new Error("installer failed");
    },
    async () => ({ ...initial, origin: "http://127.0.0.1:9999" }),
  ]) {
    const f = fixture(install);
    await f.tick();
    assert.equal(f.statuses.at(-1)?.phase, "error");
    assert.equal(f.queued(), false);
  }
});

test("an installed host stays in progress until the updated interface finishes, and reports completion errors", async () => {
  for (const fails of [false, true]) {
    let complete!: () => void;
    let reject!: (error: Error) => void;
    const statuses: (HostUpdateStatus | undefined)[] = [];
    watchLocalHostUpdate({
      initial: { ...initial, version: "0.6.0-alpha.4", deferred: undefined },
      install: async () => {
        throw new Error("already installed");
      },
      finish: () =>
        new Promise<void>((resolve, fail) => {
          complete = resolve;
          reject = fail;
        }),
      emit: (status) => statuses.push(status),
    });
    assert.deepEqual(statuses, [], "do not clear the existing waiting indicator before completion");
    if (fails) reject(new Error("Reload failed"));
    else complete();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(statuses.length, 1);
    assert.equal((statuses[0] as any)?.phase, fails ? "error" : undefined);
    if (fails) assert.equal((statuses[0] as any)?.reason, "Reload failed");
  }
});

test("installer stage progress survives chunk boundaries and ignores arbitrary stderr", async () => {
  const { installerProgress } = await import("./fixtures/desktop-contracts/host-update-progress.ts");
  const messages: string[] = [];
  const receive = installerProgress((reason) => messages.push(reason));
  receive("untrusted error text\ntot-host-sta");
  receive("ge:backend\ntot-host-stage:unknown\ntot-host-stage:host\n");
  receive("tot-host-stage:restoring\n");
  assert.deepEqual(messages, [
    "Installing and waiting for the matching Tot backend to become ready.",
    "Starting the Tot host and verifying its version and conversation identity.",
    "The update did not finish. Restoring the previous host.",
  ]);
});

test("a successful host update does not fail when startup is already loading the interface", async () => {
  const navigations: (() => void)[] = [];
  const statuses: (HostUpdateStatus | undefined)[] = [];
  let clearedIntent = false;
  let loading = false;
  const page = servicePage({
    connect: async () => {},
    load: async () => {
      if (loading)
        throw Object.assign(new Error("ERR_ABORTED (-3) loading local Tot"), { errno: -3 });
      loading = true;
      await new Promise<void>((resolve) => {
        navigations.push(resolve);
      });
      loading = false;
    },
    closed: () => false,
  });
  const startup = page.ready();
  await new Promise((resolve) => setImmediate(resolve));
  const close = watchLocalHostUpdate({
    initial: { ...initial, version: "0.17.4", deferred: undefined },
    install: async () => {
      throw new Error("already installed");
    },
    finish: async () => {
      await page.reload();
      clearedIntent = true;
    },
    emit: (status) => statuses.push(status),
  });
  assert.deepEqual(statuses, []);
  navigations[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clearedIntent, false);
  assert.equal(navigations.length, 2);
  navigations[1]!();
  await startup;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clearedIntent, true);
  assert.deepEqual(statuses, [undefined], "the successful update clears without a false error");
  close();
});
