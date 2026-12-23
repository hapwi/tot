// Exercise the original Store and upload contract on disposable copies only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { backup, DatabaseSync } from "node:sqlite";
import { Store } from "../../src/store.ts";
import { uploadPhoto } from "../../src/photos.ts";

const binary = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), "tot-photo-copy-"));
const env = { PATH: "/usr/bin:/bin", HOME: cwd, TOT_BLOOD_PORT: "0" };
const file = join(cwd, "tot-dev.sqlite");
const store = new Store(cwd);
const offline = { connection: () => null };
const message = "original-message";
const session = "retained-session";
const reference = { environmentId: "external", threadId: "thread/one", runId: "run/two" };

function migrate(status, counts) {
  const result = spawnSync(binary, [], { cwd, env: { ...env, TOT_BLOOD_IMPORT_PHOTOS: "1" }, encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stdout.trim(), counts);
  assert(!existsSync(join(cwd, "tot-dev.execution.sqlite")));
}

async function serve(check) {
  const child = spawn(binary, [], { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  const exit = once(child, "exit");
  try {
    const lines = createInterface({ input: child.stdout });
    const [origin] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    await check(origin);
  } finally {
    child.kill();
    await exit;
  }
}

try {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=", "base64");
  const binaryBytes = Buffer.from([0, 255, 1, 0, 127]);
  const upload = (name) => uploadPhoto(offline, store, cwd, "application/octet-stream", name, binaryBytes, session);
  const png = await uploadPhoto(offline, store, cwd, "image/png", "photo.png", image, session);
  const data = await upload("résumé.bin");
  const link = await upload("link.bin");
  const missing = await upload("missing.bin");
  const stale = await upload("stale.bin");
  const draft = await upload("draft.bin");
  const ordered = [data, png, link, missing, stale];
  store.db.prepare("INSERT INTO messages(id,project_id,role,text,created_at) VALUES(?,'__workspace__','user','Archive',?)")
    .run(message, "2026-01-01T00:00:00.000Z");
  store.set("chat-current-session", session);
  store.set("message-source:" + message, reference);
  store.set("message-photos:" + message, ordered.map(item => item.id));
  for (const item of ordered) {
    const key = "photo:" + item.id;
    const record = store.get(key);
    if (item === png) {
      record.path = "/retired/location/photos/" + record.path;
      delete record.type;
    }
    store.set(key, { ...record, claimed: item === stale ? "other" : message });
  }
  const path = item => join(cwd, "photos", store.get("photo:" + item.id).path);
  rmSync(path(link));
  symlinkSync(path(data), path(link));
  renameSync(path(missing), path(missing) + ".save");
  await backup(store.db, file);
  migrate(2, "imported=2 retained=0 skipped=3");
  const fault = new DatabaseSync(file);
  fault.exec(`DELETE FROM tot_photo_archive;
    CREATE TRIGGER interrupt_copy BEFORE INSERT ON tot_photo_archive
    WHEN (SELECT count(*) FROM tot_photo_archive)=1 BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  migrate(1, "");
  assert.equal(fault.prepare("SELECT count(*) n FROM tot_photo_archive").get().n, 0);
  fault.exec("DROP TRIGGER interrupt_copy");
  fault.close();
  migrate(2, "imported=2 retained=0 skipped=3");
  renameSync(path(missing) + ".save", path(missing));
  migrate(2, "imported=1 retained=2 skipped=2");
  migrate(2, "imported=0 retained=3 skipped=2");
  // A copy containing only the valid references has a clean exit, even on retry.
  const valid = new DatabaseSync(file);
  const list = valid.prepare("UPDATE settings SET value=? WHERE key=?");
  list.run(JSON.stringify([data.id, png.id, missing.id]), "message-photos:" + message);
  migrate(0, "imported=0 retained=3 skipped=0");
  list.run(JSON.stringify(ordered.map(item => item.id)), "message-photos:" + message);
  valid.close();
  renameSync(join(cwd, "photos"), join(cwd, "retired"));
  for (let i = 0; i < 2; i++) {
    await serve(async origin => {
      const get = path => fetch(origin + path, { signal: AbortSignal.timeout(3000) });
      const page = await get("/api/messages?view=native");
      assert.equal(page.status, 200);
      const { messages } = await page.json();
      assert.deepEqual(messages[0].photos, [data, png, missing]);
      for (const item of [data, png, missing]) {
        const result = await get(item.url);
        assert.equal(result.status, 200);
        assert.deepEqual(Buffer.from(await result.arrayBuffer()), item === png ? image : binaryBytes);
      }
      for (const item of [draft, link, stale]) assert(!(await get(item.url)).ok);
      const sent = await fetch(origin + "/api/message", { method: "POST",
        headers: { origin, "x-tot-request": "1", "content-type": "application/json" },
        body: JSON.stringify({ id: "no-redelivery", text: "No", photos: [png.id] }) });
      assert.equal(sent.status, 409);
    });
  }
  const db = new DatabaseSync(file, { readOnly: true });
  const read = db.prepare("SELECT value FROM settings WHERE key=?");
  for (const key of ["chat-current-session", "message-source:" + message, "message-photos:" + message,
    ...[...ordered, draft].map(item => "photo:" + item.id)]) {
    assert.deepEqual(JSON.parse(read.get(key).value), store.get(key));
  }
  db.close();
  const execution = new DatabaseSync(join(cwd, "tot-dev.execution.sqlite"), { readOnly: true });
  for (const table of ["tot_photos", "orchestration_v2_projection_runs", "orchestration_v2_effect_outbox"]) {
    assert.equal(execution.prepare("SELECT count(*) n FROM " + table).get().n, 0);
  }
  execution.close();
  const changed = new DatabaseSync(file);
  changed.prepare("UPDATE settings SET value=json_set(value,'$.claimed','different') WHERE key=?").run("photo:" + png.id);
  changed.close();
  await serve(async origin => {
    const page = await (await fetch(origin + "/api/messages?view=native")).json();
    assert.deepEqual(page.messages[0].photos, [data, missing]);
    assert(!(await fetch(origin + png.url)).ok);
  });
  const retireExecution = suffix => {
    const path = join(cwd, "tot-dev.execution.sqlite");
    for (const part of ["", "-shm", "-wal"]) {
      if (existsSync(path + part)) renameSync(path + part, path + suffix + part);
    }
  };
  retireExecution(".main");
  // Project files have separate local and provider IDs and no main message.
  renameSync(join(cwd, "retired"), join(cwd, "photos"));
  const item = await upload("project.bin");
  const source = "project-source";
  const hash = pair => createHash("sha256").update(JSON.stringify(pair)).digest("hex");
  const project = "project/one";
  const bot = "project-bot-" + hash([reference.environmentId, project]).slice(0, 24);
  const delivery = { personaId: bot, threadId: "project/thread", observedRunId: reference.runId,
    messageId: "persona:" + hash([bot, source]) };
  const ids = [item.id];
  const uploadKey = "chat-upload:" + session + ":" + item.id;
  const deliveryKey = "act-as-delivered:" + source;
  const attachment = { type: "file", id: "provider-file", name: item.name, mimeType: item.mimeType, sizeBytes: item.sizeBytes };
  store.set("chat-session:" + session, { id: session, epoch: "epoch", environmentId: reference.environmentId, threadId: reference.threadId });
  store.set("message-photos:" + source, ids);
  store.set("photo:" + item.id, { ...store.get("photo:" + item.id), claimed: source });
  store.set("persona-photo-intake:" + source, JSON.stringify([session, reference.environmentId, reference.threadId, null, bot, "File", null, ids]));
  store.set("project-bot-input:" + source, JSON.stringify([session, "epoch", reference.environmentId, null, bot, "File", null, [], [attachment], [], "project-chat"]));
  store.set(deliveryKey, delivery);
  store.set("act-as-thread-project:" + delivery.threadId, project);
  store.set("project-bot-thread:" + delivery.threadId, bot);
  store.set(uploadKey, { phase: "uploaded", attachmentId: "wrong" });
  store.set("message-photos:" + message, []);
  await backup(store.db, file);
  migrate(2, "imported=0 retained=0 skipped=1");
  const copy = new DatabaseSync(file);
  const replace = (key, value) => copy.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(value), key);
  replace(uploadKey, { phase: "uploaded", attachmentId: attachment.id });
  copy.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON tot_project_photo_receipts BEGIN SELECT RAISE(ABORT,'receipt'); END");
  migrate(1, "");
  assert.equal(copy.prepare("SELECT count(*) n FROM tot_photo_archive").get().n, 0);
  copy.exec("DROP TRIGGER fail_receipt");
  migrate(0, "imported=1 retained=0 skipped=0");
  migrate(0, "imported=0 retained=1 skipped=0");
  assert.deepEqual(JSON.parse(copy.prepare("SELECT value FROM settings WHERE key=?").get(deliveryKey).value), delivery);
  await serve(async origin => {
    const response = await fetch(origin + item.url);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), binaryBytes);
    replace(deliveryKey, { ...delivery, observedRunId: "different" });
    assert(!(await fetch(origin + item.url)).ok);
  });
  retireExecution(".project");
  migrate(2, "imported=0 retained=0 skipped=1");

  copy.close();
  console.log("3 main uploads and 1 project upload, 7 exact downloads, changed run hidden");
} finally {
  store.close();
  rmSync(cwd, { recursive: true, force: true });
}
