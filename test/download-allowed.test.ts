import test from "node:test";
import assert from "node:assert/strict";
import { downloadAllowed } from "../desktop/download-security.ts";
import { BROWSER_SESSION_PREFERENCES } from "../desktop/browser-session.ts";

const app = "https://tot.example";
const file = "https://tot.example/api/preview-stream/download?threadId=t&tabId=b&id=1";

test("app-origin file download is allowed", () => {
  assert.equal(downloadAllowed(file, [app]), true);
  assert.equal(downloadAllowed("http://tot.example/memory.txt", [app]), true);
  assert.equal(
    downloadAllowed("http://localhost:5173/api/preview-stream/download?id=1", [
      "http://127.0.0.1:5173",
    ]),
    true,
  );
  assert.equal(
    downloadAllowed("http://127.0.0.1:5173/api/preview-stream/download?id=1", [
      "http://localhost:5173",
    ]),
    true,
  );
  assert.equal(
    downloadAllowed("http://[::1]:5173/api/preview-stream/download?id=1", [
      "http://127.0.0.1:5173",
    ]),
    true,
  );
});

test("https://evil.example is denied", () => {
  assert.equal(downloadAllowed("https://evil.example", [app]), false);
  assert.equal(downloadAllowed("https://evil.example/file", [app]), false);
  assert.equal(downloadAllowed("https://tot.example.evil.example/file", [app]), false);
  assert.equal(downloadAllowed("http://127.0.0.1:5173/file", [app]), false);
  assert.equal(downloadAllowed("http://localhost:5174/file", ["http://127.0.0.1:5173"]), false);
  assert.equal(downloadAllowed("blob:https://tot.example/uuid", [app]), false);
  assert.equal(downloadAllowed("file:///tmp/secret", [app]), false);
  assert.equal(downloadAllowed("not a url", [app]), false);
});

test("the preview partition is not an allow path", () => {
  const partition = BROWSER_SESSION_PREFERENCES.partition;
  assert.equal(partition, "persist:tot-project-preview");
  assert.equal(downloadAllowed("https://evil.example/file", [partition]), false);
  assert.equal(downloadAllowed(file, [partition]), false);
  assert.equal(downloadAllowed(partition, [app]), false);
  assert.equal(downloadAllowed(`${partition}/file`, [app]), false);
});
