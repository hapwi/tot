import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActAs } from "../src/act-as.ts";
import { Store } from "../src/store.ts";
import { applyMemoryCandidates, rememberFact } from "../src/personal-memory.ts";
import { projectHandoffConflict, projectIdentity, specialistIndex } from "../src/chat/specialist-routing.ts";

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

test("a named project resolves by exact identity, never to a similarly named project bot", async t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-named-project-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const actAs = new ActAs(directory, store);
  store.set("connection", { owner: "tot", environmentId: "local" } as never);
  store.set("chat-t3-runtime", { environmentId: "local" } as never);
  const yogi = { id: "yogi", title: "yogi-tot-checker", workspaceRoot: "/home/user/github/yogi-tot-checker",
    repositoryIdentity: { canonicalKey: "github.com/firecrawl/yoji" } };
  store.set("discovery", { projects: [yogi] } as never);
  const request = "Can you check the open PR in T3 Tot Checker and hand it to an agent?";
  const at = new Date().toISOString();
  store.put("work", { id: "req", project_id: "__workspace__", coordinator_id: "c", request, prompt: request,
    status: "running", thread_id: null, run_id: null, message_id: null, credential_id: null, result: null,
    error: null, activity: "", created_at: at, updated_at: at });
  const sent: string[] = [];
  actAs.delivery = { send: async (_id, text) => { sent.push(text); return "delivered"; },
    read: async () => ({}), working: () => false };
  const [bot] = actAs.projectBots();

  // Catalog miss: the sibling name is not a match, and Tot is told to look up the checkout.
  const missed = actAs.route(store, request);
  assert.equal(missed.status, "fallback");
  assert.equal(missed.recipient, undefined);
  assert.match(String((missed as { lookup?: string }).lookup), /read-only host tools.*git remote origin/s);
  assert.match(String((missed as { lookup?: string }).lookup), /never register it/);
  const refused = await actAs.command({ action: "send", id: bot!.id, message: request }, "req") as
    { status: string; delivered: boolean; message: string };
  assert.equal(refused.status, "verify_project");
  assert.equal(refused.delivered, false);
  assert.match(refused.message, /"t3 tot checker".*not yogi-tot-checker, github\.com\/firecrawl\/yoji/);
  assert.match(refused.message, /not the limit of your host access/);
  assert.deepEqual(sent, []);

  // Once the verified checkout is registered, its folder identity wins over its repository title.
  store.set("discovery", { projects: [yogi, { id: "t3", title: "t3code",
    workspaceRoot: "/home/user/github/t3-tot-checker",
    repositoryIdentity: { canonicalKey: "github.com/pingdotgg/t3code" } }] } as never);
  const [, checker] = actAs.projectBots();
  const matched = actAs.route(store, request);
  assert.equal(matched.status, "matched");
  assert.equal(matched.recipient?.projectId, "t3");
  assert.equal(matched.recipient?.repository, "github.com/pingdotgg/t3code");
  assert.doesNotMatch(JSON.stringify(matched), /\/home\/user/);
  const listed = actAs.command({ action: "list" }) as { projectBots: { id: string; repository?: string }[] };
  assert.equal(listed.projectBots.find(entry => entry.id === checker!.id)?.repository, "github.com/pingdotgg/t3code");
  assert.equal((await actAs.command({ action: "send", id: bot!.id, message: request }, "req") as
    { status: string }).status, "verify_project");
  assert.equal(await actAs.command({ action: "send", id: checker!.id, message: request }, "req"), "delivered");
  assert.equal(sent.length, 1);

  // A PR URL for another repository is not this project's work unless the user names the project.
  store.db.prepare("UPDATE work SET request=? WHERE id='req'")
    .run("Review https://github.com/pingdotgg/t3code/pull/12");
  assert.match((await actAs.command({ action: "send", id: bot!.id, message: "Review it" }, "req") as
    { message: string }).message, /references github\.com\/pingdotgg\/t3code, not yogi-tot-checker/);
  assert.equal(sent.length, 1);
  assert.equal(actAs.route(store, "Review the yogi tot checker build").recipient?.projectId, "yogi");
});

test("a GitHub release feed is an input to the named website's handoff", async t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-routing-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const actAs = new ActAs(directory, store);
  store.set("connection", { owner: "tot", environmentId: "local" } as never);
  store.set("chat-t3-runtime", { environmentId: "local" } as never);
  store.set("discovery", { projects: [
    { id: "site", title: "builtbypete", workspaceRoot: "/repo/builtbypete",
      repositoryIdentity: { canonicalKey: "origin.cursor.com/hapwi/builtbypete" } },
    { id: "app", title: "Tot", workspaceRoot: "/repo/tot",
      repositoryIdentity: { canonicalKey: "github.com/hapwi/tot" } },
    { id: "downloads", title: "Tot Releases", workspaceRoot: "/repo/tot-releases",
      repositoryIdentity: { canonicalKey: "github.com/hapwi/tot-releases" } },
  ] } as never);
  const feed = "https://api.github.com/repos/hapwi/tot-releases/releases/latest";
  const request = `Connect to the public release repository using the [latest release API](${feed}).
Cache for five minutes without redeploying BBP.
| [tot-releases](https://github.com/hapwi/tot-releases) | Public downloads and update files |
| Built by Pete | Marketing page and download buttons |`;
  const at = new Date().toISOString();
  store.put("work", { id: "req", project_id: "__workspace__", coordinator_id: "c", request, prompt: request,
    status: "running", thread_id: null, run_id: null, message_id: null, credential_id: null, result: null,
    error: null, activity: "", created_at: at, updated_at: at });
  const sent: string[] = [];
  actAs.delivery = { send: async (id) => { sent.push(id); return "delivered"; },
    read: async () => ({}), working: () => false };
  const site = actAs.projectBots().find(b => b.projectId === "site")!;
  const send = () => actAs.command({ action: "send", id: site.id, message: "Connect the download buttons" }, "req");
  assert.equal(await send(), "delivered");
  assert.deepEqual(sent, [site.id]);
  assert.equal(actAs.route(store, request).recipient?.projectId, "site");
  assert.equal(actAs.route(store, `Update Built by Pete using ${feed}`).recipient?.projectId, "site");
  store.db.prepare("UPDATE work SET request=? WHERE id='req'").run("Review https://api.github.com/repos/other/project/pulls/2");
  const conflict = await send() as { message: string };
  assert.match(conflict.message, /references github.com\/other\/project,/);
  assert.equal(sent.length, 1);
});

test("Main distinguishes independent named asks from a longer project name and a PR URL", t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-route-projects-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const actAs = new ActAs(directory, store);
  store.set("connection", { owner: "tot", environmentId: "local" } as never);
  store.set("chat-t3-runtime", { environmentId: "local" } as never);
  store.set("discovery", { projects: [
    { id: "web", title: "Calendar", repositoryIdentity: { canonicalKey: "github.com/acme/calendar" } },
    { id: "phone", title: "Calendar Mobile", repositoryIdentity: { canonicalKey: "github.com/acme/mobile" } },
    { id: "fork", title: "Fork", repositoryIdentity: { canonicalKey: "github.com/team/calendar" } },
  ] } as never);
  const route = (request: string) => actAs.route(store, request);
  assert.equal(route("Fix Calendar Mobile").recipient?.projectId, "phone");
  assert.equal(route("Review https://github.com/team/calendar/pull/42").recipient?.projectId, "fork");
  assert.equal(route("Fix Calendar Mobile and check https://github.com/team/calendar/pull/42").recipient, undefined);
  assert.equal(route("Review https://github.com/stranger/calendar/pull/42").recipient, undefined);
  assert.equal(route("Handle Calendar and Calendar Mobile separately.").recipient, undefined);
  assert.equal(route("Update Calendar.").recipient, undefined);
});

test("a tool repository stays context when the user specifies the destination project", async t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-tool-routing-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const actAs = new ActAs(directory, store);
  store.set("connection", { owner: "tot", environmentId: "local" } as never);
  store.set("chat-t3-runtime", { environmentId: "local" } as never);
  const target = { id: "nfl", title: "NFL Pick’em", workspaceRoot: "/repo/nfl-pickem",
    repositoryIdentity: { canonicalKey: "github.com/hapwi/nfl-pickem" } };
  const tool = { id: "tool", title: "TLA-ts", repositoryIdentity: { canonicalKey: "github.com/aidenybai/tla-ts" } };
  const request = `Read https://tla-ts.com/llms.txt, then use TLA-ts to formally verify the TypeScript code in this project. Show me each violation it finds with the steps that cause it, and ask before you change any code.

https://github.com/aidenybai/tla-ts

on the pickem project please`;
  for (const projects of [[target], [target, tool]]) {
    store.set("discovery", { projects } as never);
    for (const wording of [request, "run it on pickem", "check Pick’em", "test pikcem", "use https://github.com/aidenybai/tla-ts for pickem"]) {
      assert.equal(actAs.route(store, wording).recipient?.projectId, "nfl", wording);
    }
    assert.equal(projectHandoffConflict(request, projectIdentity(target), projects.map(projectIdentity)), null);
    assert.ok(projectHandoffConflict(request, projectIdentity(tool), projects.map(projectIdentity)));
  }
  const sent: string[] = [];
  actAs.delivery = { send: async id => { sent.push(id); return "delivered"; },
    read: async () => ({}), working: () => false };
  const at = new Date().toISOString();
  const [nfl] = actAs.projectBots();
  for (const text of [
    request,
    "Same one as yesterday. Try this there https://github.com/aidenybai/tla-ts",
    "Can we do that in our football app? Docs https://github.com/aidenybai/tla-ts/blob/main/README.md",
    "Check that against this example https://github.com/aidenybai/tla-ts/pull/123",
    "TLA-ts (https://github.com/aidenybai/tla-ts) would be useful here. Same project as before.",
  ]) {
    store.put("work", { id: "req", project_id: "__workspace__", coordinator_id: "c", request: text, prompt: text,
      status: "running", thread_id: null, run_id: null, message_id: null, credential_id: null, result: null,
      error: null, activity: "", created_at: at, updated_at: at });
    assert.notEqual(actAs.route(store, text).recipient?.projectId, "tool", text);
    assert.equal(await actAs.command({ action: "send", id: nfl!.id, message: text, evidence: text }, "req"), "delivered", text);
  }
  assert.deepEqual(sent, Array(5).fill(nfl!.id));

  // An attached project binds the destination even if the message starts with
  // another bot's name. It does not authorize forwarding that message implicitly.
  const comparison = "TLA-ts, review https://github.com/aidenybai/tla-ts/pull/123 as a reference";
  store.set("chat-selected-project:req", "nfl");
  store.db.prepare("UPDATE work SET request=? WHERE id='req'").run(comparison);
  const selected = actAs.route(store, comparison, { projectId: "nfl" });
  assert.equal(selected.recipient?.projectId, "nfl");
  assert.equal("matchedBy" in selected, false);
  assert.equal(await actAs.command({ action: "send", id: nfl!.id, message: comparison, evidence: comparison }, "req"), "delivered");
  const projects = [target, { id: "other", title: "College Pickem" }, tool];
  store.set("discovery", { projects } as never);
  assert.equal(actAs.route(store, request).recipient, undefined);
  assert.ok(projectHandoffConflict(request, projectIdentity(target), projects.map(projectIdentity)));
});
