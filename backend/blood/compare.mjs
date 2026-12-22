// Run with a built development binary. Only disposable databases are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PromptStash } from "../../src/prompt-stash.ts";
import { hostUpdateBoundaryView } from "../../src/host-update-boundary.ts";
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
  child = spawn(binary, [], { cwd: directory, stdio: ["ignore", "pipe", "inherit"] });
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
  assert.deepEqual(await read("/api/instruction-history"), { history: store.get("instruction-history") ?? [] });
  assert.deepEqual(await read("/api/host-update-boundary"), hostUpdateBoundaryView(store));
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
  const db = new DatabaseSync(file);
  const insert = db.prepare("INSERT INTO settings VALUES (?, ?)");
  for (const [key, value] of Object.entries({
    "prompt-stash": store.get("prompt-stash"),
    "instruction-history": [{ text: "previous", replacedAt: prompt(1).createdAt }],
    "pairing:instanceId": "local",
    "coordinator-backend": "tot-provider",
    "chat-current-session": "test",
    "chat-session:test": { state: "running", activeRunId: "run", messages: ["private"] },
  })) {
    store.set(key, value);
    insert.run(key, JSON.stringify(value));
  }
  db.close();
  await start();
  await compare("import");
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
