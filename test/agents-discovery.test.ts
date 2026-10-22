import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { agents } from "../src/agents.ts";
import type { T3 } from "../src/t3.ts";

test("agent refresh updates changed project icons without another discovery request", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-project-discovery-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const old = { id: "tot", title: "Tot", faviconPath: "/project/old.png" };
  const current = { ...old, faviconPath: "/project/public/favicon.png" };
  const discovery = { environmentId: "regular", checkedAt: "2020-01-01T00:00:00Z", projects: [old], providers: [] };
  store.set("discovery", discovery as never);
  let environmentId = "regular", switchDuringRead = false;
  const calls: string[] = [];
  const t3 = {
    connection: () => ({ environmentId }),
    call: async (name: string) => {
      calls.push(name);
      if (name === "t3_project_list") {
        if (switchDuringRead) environmentId = "other";
        return { projects: [current], nextCursor: null };
      }
      if (name === "t3_thread_list") return { threads: [], nextCursor: null };
      throw Error(name);
    },
  } as unknown as T3;
  await agents(t3, store);
  assert.deepEqual(store.get("discovery")?.projects, [current]);
  assert.deepEqual(calls, ["t3_project_list", "t3_thread_list"]);
  assert.equal(store.get("discovery")?.checkedAt, discovery.checkedAt, "project reads do not claim to refresh providers");
  store.set("discovery", discovery as never);
  switchDuringRead = true;
  await agents(t3, store);
  assert.deepEqual(store.get("discovery")?.projects, [old], "late old-environment data is not written after switching");
});
