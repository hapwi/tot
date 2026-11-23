import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActAs } from "../src/act-as.ts";
import { Store } from "../src/store.ts";
import { applyMemoryCandidates, rememberFact } from "../src/personal-memory.ts";
import { specialistIndex } from "../src/chat/specialist-routing.ts";

test("routing follows current approved metadata and falls back when a source disappears", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-specialist-routing-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const actAs = new ActAs(directory, store);
  store.set("connection", { owner: "tot", environmentId: "local" } as never);
  store.set("chat-t3-runtime", { environmentId: "local" } as never);
  const discovery = {
    projects: [
      { id: "studio", workspaceRoot: "/private/studio", title: "Studio" },
      { id: "store", workspaceRoot: "/private/store", title: "Store" },
    ],
  };
  store.set("discovery", discovery as never);
  actAs.save({
    id: "designer",
    name: "Designer",
    instructions: "Never index this private skill.",
    capabilities: ["Accessibility"],
  });
  actAs.save({
    id: "analyst",
    name: "Analyst",
    instructions: "Private workflow.",
    projectId: "store",
  });
  const route = (request: string) => actAs.route(store, request);
  const index = () => specialistIndex(store, [...actAs.list(), ...actAs.projectBots()], "local");
  const remember = (request: string, candidate: Record<string, unknown>) =>
    applyMemoryCandidates(
      store,
      {
        id: request,
        request,
        project_id: "__workspace__",
        run_id: "run",
      },
      `<tot-facts>${JSON.stringify([{ ...candidate, projectId: "studio", evidence: request }])}</tot-facts>`,
    );
  const topic = { key: "routing.ledger", category: "project", value: "Invoice reconciliation" };
  rememberFact(store, {
    ...topic,
    value: "Confidential personnel matter",
    key: "routing.private",
    projectId: "studio",
    source: { kind: "user", reference: "fact" },
  });
  assert.equal(
    remember("Remember Invoice reconciliation.", { ...topic, routing: true }).rejected,
    1,
  );
  assert.equal(
    remember("Use Invoice reconciliation for routing.", { ...topic, routing: true }).saved,
    1,
  );
  assert.equal(
    remember("Use password for routing.", {
      ...topic,
      key: "routing.sensitive",
      value: "password",
      routing: true,
    }).rejected,
    1,
  );
  const entries = JSON.stringify(index());
  assert.match(entries, /Invoice reconciliation/);
  assert.doesNotMatch(
    entries,
    /private skill|Confidential personnel|password|\/private\/studio|evidence/,
  );
  assert.equal(route("Investigate invoice reconciliation").recipient?.projectId, "studio");
  assert.equal(route("Review accessibility").recipient?.id, "designer");
  assert.equal(route("Can you ask Analyst to review accessibility?").recipient?.id, "analyst");
  assert.doesNotMatch(
    JSON.stringify(route("Investigate invoice reconciliation")),
    /Invoice reconciliation/,
  );
  const cross = route("Review accessibility and invoice reconciliation");
  assert.deepEqual(
    [cross.recipient, ...cross.alternatives]
      .filter(Boolean)
      .map((entry) => entry?.name)
      .sort(),
    ["Designer", "Studio"],
  );
  assert.equal(
    actAs.route(store, "Review accessibility", { id: "analyst" }).recipient?.id,
    "analyst",
  );
  assert.equal(
    actAs.route(store, "Review accessibility", { projectId: "studio" }).recipient?.projectId,
    "studio",
  );
  assert.equal(
    remember("Stop using this topic for routing.", { key: topic.key, routing: false }).saved,
    1,
  );
  assert.doesNotMatch(JSON.stringify(index()), /Invoice reconciliation/);
  assert.equal(route("Investigate invoice reconciliation").status, "fallback");
  assert.equal(
    remember("Use Invoice reconciliation for routing.", { ...topic, routing: true }).saved,
    1,
  );
  assert.equal(remember("Forget that topic.", { key: topic.key, forget: true }).forgotten, 1);
  assert.equal(route("Investigate invoice reconciliation").status, "fallback");
  actAs.save({ id: "designer", name: "Designer", capabilities: ["Typography"] });
  assert.equal(route("Review accessibility").status, "fallback");
  assert.equal(route("Review typography").recipient?.id, "designer");
  actAs.delete("designer");
  assert.equal(route("Review typography").status, "fallback");
  store.set("discovery", { ...discovery, projects: discovery.projects.slice(0, 1) } as never);
  assert.equal(actAs.route(store, "Review typography", { id: "analyst" }).status, "fallback");
  store.set("connection", null);
  assert.equal(actAs.route(store, "Studio", { projectId: "studio" }).status, "fallback");
});
