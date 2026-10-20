import test from "node:test";
import assert from "node:assert/strict";
import { servicePage } from "../desktop/service-startup.ts";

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
