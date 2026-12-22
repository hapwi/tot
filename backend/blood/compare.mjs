// Run with a built development binary. Only disposable databases are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

import { memoryPage } from "../../src/memory-settings.ts";
import { correctFact, rememberedOwnerName, listMemory, exportPersonalMemory, forgetFromSettings, forgetJournalEntry } from "../../src/personal-memory.ts";
import { PromptStash } from "../../src/prompt-stash.ts";
import { hostIdentityView, hostUpdateBoundaryView } from "../../src/host-update-boundary.ts";
import { Store } from "../../src/store.ts";

let url, headers;
const binary = resolve(process.argv[2]);
const directory = mkdtempSync(join(tmpdir(), "tot-blood-"));
const store = new Store(directory);
const stash = new PromptStash(store);
const file = join(directory, "tot-dev.sqlite");
const prompt = (id) => ({
  id: String(id), createdAt: new Date(1700000000000 + id).toISOString(),
  prompt: "Hello 🩸", attachments: [], droppedImageNames: [], files: [{ name: "a.txt" }],
});
let child;
async function start() {
  child = spawn(binary, [], { cwd: directory, env: { ...process.env, TOT_BLOOD_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  const ready = once(child, "spawn");
  const lines = createInterface({ input: child.stdout });
  const announced = once(lines, "line", { signal: AbortSignal.timeout(5000) });
  await ready;
  const [origin] = await Promise.race([
    announced,
    once(child, "exit").then(() => [null]),
  ]);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  url = origin + "/api/prompt-stash";
  headers = { Origin: origin, "x-tot-request": "1", "Content-Type": "application/json" };
}
async function stop() {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }
}
async function compareViews() {
  const read = async path => (await fetch(new URL(path, url), { headers })).json();
  const identity = await read("/api/machines?identity=1");
  if (!store.get("pairing:instanceId")) {
    assert.match(identity.instanceId, /^[0-9a-f-]{36}$/);
    store.set("pairing:instanceId", identity.instanceId);
  }
  assert.deepEqual(identity, hostIdentityView(store, {
    version: "0.1.0-dev", sourceCommit: null, workerEnvironmentId: null, projectExecution: null,
  }));
  assert.deepEqual(await read("/api/device-access"), { requiresPairing: false, paired: false });
  assert.deepEqual(await read("/api/instruction-history"), { history: store.get("instruction-history") ?? [] });
  assert.deepEqual(await read("/api/host-update-boundary"), hostUpdateBoundaryView(store));
}
async function comparePairing() {
  const origin = headers.Origin;
  const instance = { "X-Tot-Instance": store.get("pairing:instanceId") };
  const post = (path, body, extra = {}) => fetch(new URL(path, url), {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  const invite = async access => {
    const response = await post("/api/machines/invite", { origin, access, label: "Client" });
    assert.equal(response.status, 200);
    const grant = await response.json();
    assert.equal(grant.protocol, "tot-pairing-v1");
    assert.match(grant.code, /^[\w-]{43}$/);
    return grant.code;
  };
  const exchange = code => post("/pairing/exchange", { code, deviceLabel: "Laptop" }, instance);
  const cancelled = await invite("read");
  assert.equal((await post("/api/machines/revoke", { code: cancelled })).status, 200);
  assert.equal((await exchange(cancelled)).status, 401);
  for (const access of ["read", "control"]) {
    const code = await invite(access);
    const result = await exchange(code);
    assert.equal(result.status, 201);
    const device = await result.json();
    assert.equal(device.tokenHash, undefined);
    assert.equal((await exchange(code)).status, 401);
    const auth = { ...instance, Authorization: "Bearer " + device.accessToken };
    const read = () => fetch(url, { headers: { ...headers, ...auth } });
    assert.equal((await read()).status, 200);
    assert.equal((await post("/api/prompt-stash", {}, auth)).status, access === "control" ? 200 : 403);
    assert.equal((await fetch(url + "?credential=test", { headers: { ...headers, ...auth } })).status, 400);
    assert.equal((await post("/pairing/revoke", {}, auth)).status, 200);
    assert.equal((await read()).status, 401);
  }
  for (const name of ["X-Forwarded-Host", "Tailscale-User-Login", "Forwarded"]) {
    assert.equal((await fetch(url, { headers: { ...headers, [name]: "test" } })).status, 403);
  }
  console.log("pairing and revocation passed");
}
async function compareMemory() {
  const request = (path, data) => fetch(new URL("/api/" + path, url), data
    ? { method: "POST", headers, body: JSON.stringify(data) }
    : { headers });
  const name = async () => {
    const response = await request("profile/name");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { name: rememberedOwnerName(store) });
  };
  await name();
  const exported = await request("memory/export");
  assert.equal(exported.status, 200);
  assert.equal(await exported.text(), exportPersonalMemory(store));
  assert.deepEqual(await (await request("memory/facts")).json(), listMemory(store));
  for (const view of ["current", "review", "history", "current&page=3", "current&q=fixture"]) {
    const params = new URLSearchParams("view=" + view);
    assert.deepEqual(await (await request("memory/facts?" + params)).json(), memoryPage(store, params));
  }
  const note = { id: "journal-1" };
  assert.deepEqual(await (await request("memory/journal/forget", note)).json(), forgetJournalEntry(store, note));
  const forget = { key: "test.0" };
  assert.deepEqual(await (await request("memory/forget", forget)).json(), forgetFromSettings(store, forget));
  assert.deepEqual(await (await request("memory/facts")).json(), listMemory(store));
  const entry = listMemory(store).facts.find(row => row.key === "test.3");
  const action = { key: entry.key, projectId: entry.scope, status: entry.status, previousValue: entry.value, date: entry.updatedAt, action: "archive" };
  assert.equal((await request("memory/fact", action)).status, 200);
  assert.equal((await request("memory/fact", action)).status, 400);
  for (const value of ["Robin", "Renée", "Renée"]) {
    correctFact(store, { key: "owner.name", category: "profile", value });
    const result = await request("profile/name", { name: value });
    assert.equal(result.status, 200);
    await name();
  }
  for (const value of ["blue", "green", "green"]) {
    const fact = { category: "preference", key: "color", value };
    const response = await request("memory/fact", fact);
    assert.deepEqual(await response.json(), correctFact(store, fact));
  }
  assert.equal((await request("profile/name", { name: "token=example" })).status, 400);
  assert.equal((await request("memory/fact", { projectId: "unknown", key: "k", category: "project", value: "private" })).status, 400);
  console.log("profile and corrections passed");
}
async function compare(label, change, known = null) {
  if (change) {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(change) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), stash.apply(change), label);
  }
  const response = await fetch(url + (known === null ? "" : "?revision=" + known), { headers });
  assert.equal(response.status, 200);
  const actual = await response.json();
  assert.deepEqual(actual, stash.read(known), label);
  console.log(label, actual.revision, actual.entries?.length ?? "unchanged");
}
try {
  await start();
  await compare("empty");
  await compareViews();
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await fetch(url, { headers: { Origin: "https://example.org" } })).status, 403);
  await stop();
  stash.apply({ put: [prompt(1)] });

  for (const [key, value] of Object.entries({
    "prompt-stash": store.get("prompt-stash"),
    "instruction-history": [{ text: "previous", replacedAt: prompt(1).createdAt }],
    "chat-t3-runtime": { environmentId: "chat" },
    "tot-project-import-source": { environmentId: "previous" },
    "coordinator-backend": "tot-provider",
    "chat-current-session": "test",
    "chat-session:test": { state: "running", activeRunId: "run", messages: ["private"] },
  })) {
    store.set(key, value);

  }
  for (let i = 0; i < 30; i++) {
    correctFact(store, { key: "test." + i, category: "preference", value: "fixture-" + i });
  }
  correctFact(store, { key: "test.0", category: "preference", value: "modified" });
  store.db.prepare("UPDATE memory_facts SET value=? WHERE key=?").run("password=example", "test.2");
  store.db.prepare("INSERT INTO memory_journal VALUES(?,?,?,?,?,?)")
    .run("journal-1", "__workspace__", "note", "test journal", '{"kind":"user","reference":"test"}', new Date().toISOString());
  await backup(store.db, file);
  await start();
  await compare("import");
  await comparePairing();
  await compareMemory();
  await compareViews();
  await compare("retry", { put: [prompt(1)] }, 1);
  await compare("duplicate ID", { put: [{ ...prompt(1), prompt: "superseded" }, prompt(1)] });
  await compare("edit", { put: [{ ...prompt(1), prompt: "changed" }] });
  await compare("remove", { remove: ["1"], put: [prompt(1)] });
  await compare("stale client", { put: [prompt(1)] });
  await compare("capacity", { put: Array.from({ length: 20 }, (_, i) => prompt(i + 2)) });
  await compare("evict", { put: [prompt(22)] });
  await compare("replay evicted", { put: [prompt(2)] });
  const bad = await fetch(url, { method: "POST", headers, body: JSON.stringify({ put: [prompt(23), {}] }) });
  assert.equal(bad.status, 400);
  await compare("invalid batch");
  await compare("removal history", { remove: Array.from({ length: 401 }, (_, i) => "old-" + i) });
  await stop();
  await start();
  await compare("restart");
  await compare("large prompt", { put: [{ ...prompt(24), prompt: "x".repeat(1100000) }] });
  await compare("delete large prompt", { remove: ["24"] });
  await stop();
  const saved = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(JSON.parse(saved.prepare("SELECT value FROM settings WHERE key='prompt-stash'").get().value), store.get("prompt-stash"));
  saved.close();
} finally {
  await stop();
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
