import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { projectFile, projectChanges } from "../src/workbench.ts";
import { projectIcon } from "../src/project-icons.ts";
import { captureArtifacts, readMedia, rememberMedia } from "../src/artifacts.ts";

test("remote T3 project and media paths do not read colliding files on the Tot host", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-remote-paths-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const image = join(directory, "image.png");
  writeFileSync(image, "private-local-image");
  writeFileSync(join(directory, "README.md"), "private-local-text");
  store.set("connection", { endpoint: "https://t3.example.test", environmentId: "remote" });
  store.set("discovery", {
    environmentId: "remote",
    projects: [{ id: "project", workspaceRoot: directory, faviconPath: image }],
  });
  await assert.rejects(
    projectFile(store, "project", "README.md"),
    /Remote T3 filesystem paths are unavailable/,
  );
  await assert.rejects(
    projectChanges(store, "project"),
    /Remote T3 filesystem paths are unavailable/,
  );
  assert.equal(projectIcon(store, "project"), null);
  rememberMedia(store, "message", `![Remote image](${image})`);
  assert.throws(() => readMedia(store, "message", image), /Remote T3 media paths/);
  const tool = {
    toolName: "html_render",
    input: { html: `<img src="${image}">` },
    output: { structuredContent: { htmlRender: { attachmentId: "remote-attachment" } } },
  };
  captureArtifacts(store, "work", [
    { itemId: "visual", type: "dynamic_tool", status: "completed", text: JSON.stringify(tool) },
  ]);
  const ref = store.get("artifacts:work")![0];
  assert.equal(store.get<{ html: string }>(`artifact:${ref.id}`)!.html, `<img src="${image}">`);
  store.set("connection", { endpoint: "http://127.0.0.1:3773", environmentId: "remote" });
  const file = await projectFile(store, "project", "README.md");
  assert.ok("text" in file);
  assert.equal(file.text, "private-local-text");
  assert.equal(readMedia(store, "message", image).bytes.toString(), "private-local-image");
});
