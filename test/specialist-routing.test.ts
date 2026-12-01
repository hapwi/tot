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

test("Tot manages a Claude timer itself and dispatches explicit development to its registered source", async t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-source-routing-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive:true, force:true }); });
  const actAs = new ActAs(directory,store);
  store.set("connection", { owner:"tot",environmentId:"local" } as never);
  store.set("chat-t3-runtime", {environmentId:"local"} as never);
  store.set("discovery", { projects: [
    { id:"core",title:"Renamed checkout",workspaceRoot:"/projects/dev",repositoryIdentity:{canonicalKey:"github.com/hapwi/tot"} },
    { id:"other",title:"Tot",workspaceRoot:"/projects/unrelated",repositoryIdentity:{canonicalKey:"github.com/other/tot"} },
  ] } as never);
  const [source,other] = actAs.projectBots();
  assert.equal(actAs.route(store, "Clean up Foundry work in Renamed checkout").recipient?.id, source.id);
  assert.equal(actAs.route(store, "Delete all Foundry work", { projectId: "other" }).recipient?.id, other.id);
  assert.equal(actAs.route(store, "Clean up Foundry work").recipient, undefined);
  assert.ok(source.selfSource);
  assert.equal(other.selfSource, undefined);
  const sent: string[] = [];
  actAs.delivery = { send: async (_id,text) => { sent.push(text); return "delivered"; }, read: async () => ({}), working: () => false };
  const request = "okay so if weekly runs out the routine should update to start the next one when it does reset and then switch back to 5hours";
  const at=new Date().toISOString();
  store.put("work",{ id:"req", project_id:"__workspace__", coordinator_id:"c", request, prompt:request, status:"running",
    thread_id:null,run_id:null,message_id:null,credential_id:null,result:null,error:null,activity:"",created_at:at,updated_at:at });
  const send = () => actAs.command({ action:"send", id:source.id, message:"Implement a timer in the repo" }, "req");
  assert.equal((await send() as {status:string}).status,"handle_in_tot");
  assert.equal(actAs.route(store,request,{projectId:"core"}).recipient,undefined);
  assert.deepEqual(sent,[]);
  store.db.prepare("UPDATE work SET request=? WHERE id='req'").run("Add a regression test in Tot's source code for the Claude reset routine");
  assert.equal(actAs.route(store,"Add a regression test in Tot’s source code for the Claude routine").recipient?.id,source.id);
  assert.equal(await send(),"delivered");
  assert.equal(sent.length,1);
});
