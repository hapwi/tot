import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Zip from "jszip";
import {
  OfficeSessions,
  changeOffice,
  restoreOffice,
  officeBytes,
  officeWorking,
} from "../src/office-files.ts";

test("Office viewing is read only, selection is scoped to a device and revision, writes guard against stale files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "office-test-"));
  const path = "notes.docx",
    target = join(root, path);
  const bytes = await new Zip()
    .file("[Content_Types].xml", "<Types/>")
    .file("word/document.xml", "<document/>")
    .generateAsync({ type: "nodebuffer" });
  await writeFile(target, bytes);
  const sessions = new OfficeSessions();
  let allowed = true;
  const server = createServer(
    (req, res) => void sessions.handle(req, res, req.url!.slice(1), origin, () => allowed),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    officeWorking(target, "test", false);
    await rm(root, { recursive: true, force: true });
  });
  const ticket = await sessions.issue(async () => ({ root, path }), origin, "phone");
  const request = (key: string, action: string, revision = "", body?: string) =>
    fetch(origin + "/" + action, {
      method: "POST",
      headers: { origin, "x-tot-office": key, "x-tot-revision": revision, "x-tot-request": "1" },
      body,
    });
  const file = await request(ticket.token, "open");
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  const key = file.headers.get("x-tot-office")!,
    revision = file.headers.get("x-tot-revision")!;
  assert.notEqual(key, ticket.token);
  assert.equal((await request(ticket.token, "open")).status, 403);
  assert.equal((await request(key, "save")).status, 403);
  officeWorking(target, "test", true);
  assert.equal((await (await request(key, "version")).json()).working, true);
  const selection = JSON.stringify({ anchor: "Page 2", quote: "This text" });
  const { id } = await (await request(key, "select", revision, selection)).json();
  assert.equal(sessions.take(id, origin, "other"), null);
  assert.match(sessions.take(id, origin, "phone")!, /This text/);
  assert.equal(sessions.take(id, origin, "phone"), null);
  await assert.rejects(
    changeOffice(target, revision, null, () => {
      throw new Error("revoked");
    }),
    /revoked/,
  );
  const modified = await new Zip()
    .file("[Content_Types].xml", "<Types/>")
    .file("word/document.xml", "<document>New</document>")
    .generateAsync({ type: "nodebuffer" });
  await changeOffice(target, revision, modified);
  assert.equal((await request(key, "select", revision, selection)).status, 409);
  await assert.rejects(changeOffice(target, revision, null), /changed/);
  const removed = await changeOffice(target, (await officeBytes(target)).revision, null);
  await restoreOffice(target, removed.restoreKey!);
  assert.deepEqual(await readFile(target), modified);
  allowed = false;
  assert.equal((await request(key, "reload")).status, 403);
});
