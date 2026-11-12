import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { uploadPhoto } from "../src/photos.ts";

test("a dropped attachment connection does not leave a photo file", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-photo-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let calls = 0;
  const t3 = {
    connection: () => {
      calls += 1;
      return calls === 1
        ? { endpoint: "http://127.0.0.1:9", environmentId: "env", credentialId: "cred" }
        : null;
    },
    call: async () => ({ attachmentId: "att", relativeUrl: "/upload", expiresAt: 1 }),
    fetch: async () => new Response(null, { status: 200 }),
  };
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await assert.rejects(
    uploadPhoto(t3 as never, store, directory, "image/png", "a.png", bytes),
    /connection changed/,
  );
  assert.throws(() => readdirSync(join(directory, "photos")), { code: "ENOENT" });
});
