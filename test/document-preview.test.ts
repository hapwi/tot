import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DocumentPreviews } from "../src/document-preview.ts";

const pdf = readFileSync(new URL("./fixtures/documents/field-notes.pdf", import.meta.url));
const origin = "https://tot.example";
const preview = { name: "Field Notes.pdf", bytes: pdf, origin, deviceId: "paired-device" };

test("a PDF handoff exposes one verified file only once, on the issuing origin", () => {
  const previews = new DocumentPreviews();
  const token = previews.issue(preview, "application/pdf");
  assert.equal(
    previews.consume(token, "https://other.example", () => true),
    undefined,
  );
  assert.deepEqual(
    previews.consume(token, origin, (id) => id === "paired-device"),
    preview,
  );
  assert.equal(
    previews.consume(token, origin, () => true),
    undefined,
  );
});

test("browser handoff refuses non-PDF bytes and revoked or expired devices", (t) => {
  const previews = new DocumentPreviews();
  assert.throws(
    () => previews.issue({ ...preview, bytes: Buffer.from("<html>") }, "application/pdf"),
    /not a supported PDF/,
  );
  assert.throws(() => previews.issue(preview, "text/html"), /not a supported PDF/);
  const token = previews.issue(preview, "application/octet-stream");
  assert.equal(
    previews.consume(token, origin, () => false),
    undefined,
  );
  assert.equal(
    previews.consume(token, origin, () => true),
    undefined,
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const expired = previews.issue(preview, "application/pdf");
  t.mock.timers.tick(60_000);
  assert.equal(
    previews.consume(expired, origin, () => true),
    undefined,
  );
});
