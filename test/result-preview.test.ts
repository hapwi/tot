import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  showResultPreview,
  readResultPreview,
  resultPreviews,
  resultPreviewView,
} from "../src/chat/result-previews.ts";
import { projectContent } from "../src/workbench.ts";
import { documentImageSource, projectHtmlImages } from "../web/src/lib/project-markdown.ts";

test("worker Markdown preview and images keep the verified worktree across reload and reject cross-instance/root fallback", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-result-preview-")),
    root = join(directory, "repo"),
    tree = join(directory, "docs");
  const store = new Store(join(directory, "state"));
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(root);
  await writeFile(join(root, "README.md"), "Wrong root README");
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "-qm",
    "baseline",
  ]);
  execFileSync("git", ["-C", root, "worktree", "add", "-qb", "docs", tree]);
  await mkdir(join(tree, "images"));
  await writeFile(join(tree, "README.md"), "# Revised README\n![Demo](images/demo.png)");
  await writeFile(join(tree, "images/demo.png"), Buffer.from([137, 80, 78, 71]));
  store.set("connection", { environmentId: "env", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", {
    environmentId: "env",
    projects: [{ id: "project", workspaceRoot: root }],
  });
  store.set("work-worker-environment:owner", "env");
  store.set("workers:owner", [
    {
      threadId: "worker",
      runId: "run",
      environmentId: "env",
      projectId: "project",
      status: "completed",
    },
  ]);
  const worker = new T3(store);
  t.mock.method(worker, "call", async () => ({
    thread: { threadId: "worker", projectId: "project", worktreePath: tree },
    items: [
      {
        itemId: "result",
        runId: "run",
        sourceThreadId: "worker",
        visibility: "local",
        type: "assistant_message",
        text: "Review README.md with images.",
      },
    ],
  }));
  const receipt = await showResultPreview(store, worker, "tot-reply", {
    workId: "owner",
    threadId: "worker",
    runId: "run",
    itemId: "result",
    path: "README.md",
    title: "Read the updated README",
  });
  assert.equal(receipt.displayed, true);
  assert.deepEqual((await readResultPreview(store, worker, receipt.id)).workspace, {
    kind: "thread",
    threadId: "worker",
  });
  assert.equal(
    (await projectContent(store, "project", "images/demo.png", { t3: worker, threadId: "worker" }))
      .bytes.length,
    4,
  );
  assert.equal(resultPreviews(store, "env")[0].displayWorkId, "tot-reply");
  store.set("connection", { environmentId: "other", endpoint: "http://127.0.0.1:3773" });
  await assert.rejects(readResultPreview(store, worker, receipt.id), /no longer available/);
  assert.equal(resultPreviews(store, "other").length, 0);
});

test("document images resolve relative Markdown and HTML references without executable HTML or filesystem URLs", () => {
  const context = { projectId: "p", path: "docs/README.md", threadId: "worker" };
  const source = documentImageSource("../images/demo.png", context);
  assert.ok(source);
  assert.match(source, /path=images%2Fdemo.png/);
  assert.match(source, /threadId=worker/);
  for (const source of [
    "../../outside.png",
    "file:///tmp/secret.png",
    "/etc/secret",
    "javascript:alert(1)",
  ])
    assert.equal(documentImageSource(source, context), null);
  const tree: Parameters<ReturnType<typeof projectHtmlImages>>[0] = {
    type: "root",
    children: [
      {
        type: "html",
        value:
          '<p><img src="images/demo.png" alt="Demo" onerror="alert(1)"><script>evil()</script></p>',
      },
    ],
  };
  projectHtmlImages()(tree);
  assert.deepEqual(tree.children![0], {
    type: "paragraph",
    children: [{ type: "image", url: "images/demo.png", alt: "Demo" }],
  });
  const heading: Parameters<ReturnType<typeof projectHtmlImages>>[0] = {
    type: "root",
    children: [
      {
        type: "html",
        value:
          '<h1 align="center">Tot Bot</h1><p><strong>The orchestrator</strong> for T3 Code.</p>',
      },
    ],
  };
  projectHtmlImages()(heading);
  assert.equal(heading.children![0].type, "heading");
  assert.equal(heading.children![0].depth, 1);
  assert.equal(heading.children![0].children![0].value, "Tot Bot");
  assert.equal(heading.children![1].children![0].type, "strong");
});

test("the preview catalog exposes only the selected environment and public output identity", () => {
  const entries = [
    {
      id: "mine",
      environmentId: "env",
      workId: "task",
      displayWorkId: "display",
      title: "Notes",
      path: "/private/worktree/notes.md",
      threadId: "private-thread",
    },
    {
      id: "other",
      environmentId: "other",
      workId: "elsewhere",
      displayWorkId: "other-display",
      title: "Other notes",
    },
  ];
  const store = { get: () => entries } as unknown as Store;
  assert.deepEqual(resultPreviewView(store, "env"), [
    { id: "mine", workId: "task", displayWorkId: "display", title: "Notes" },
  ]);
  assert.deepEqual(resultPreviewView(store, undefined), []);
});
