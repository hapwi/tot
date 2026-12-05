import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachGeneratedFiles, attachGeneratedImages } from "../src/generated-images.ts";
import type { ProofFile, ProofPost } from "../src/proof-attachments.ts";

const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  Buffer.from("a valid signature and a body"),
]);

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-generated-image-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workspace = join(directory, "workspace");
  mkdirSync(join(workspace, "output"), { recursive: true });
  mkdirSync(join(directory, "elsewhere"));
  const posts: { messageId: string; text: string; files: ProofFile[] }[] = [];
  const post: ProofPost = { post: async (input) => void posts.push(input) };
  const attach = (paths: string[], caption?: string) =>
    attachGeneratedImages(
      { paths, ...(caption ? { caption } : {}) },
      post,
      workspace,
      join(directory, "copies"),
      directory,
    );
  return { directory, workspace, posts, attach };
}

test("a workspace image posts as an untied native attachment and a retry keeps one message", async (t) => {
  const { workspace, posts, attach } = fixture(t);
  const path = join(workspace, "output", "teaser.png");
  writeFileSync(path, PNG);
  const first = await attach([path], "The teaser.");
  const staged = posts[0]!.files[0]!.path;
  utimesSync(staged, 1000000000, 1000000000);
  const second = await attach([path], "The teaser.");
  assert.equal(statSync(staged).mtimeMs, 1000000000000, "retry reuses the validated private copy");
  assert.equal(first.posted, second.posted);
  assert.match(first.posted, /^tot-image:[0-9a-f]{40}$/);
  assert.equal(posts[0]!.files[0]!.type, "image");
  assert.equal(posts[0]!.files[0]!.mimeType, "image/png");
  assert.equal(posts[0]!.files[0]!.sizeBytes, PNG.length);
  assert.doesNotMatch(posts[0]!.text, /Proof|Pull request/);
});

test("only images inside the neutral workspace are accepted", async (t) => {
  const { directory, workspace, posts, attach } = fixture(t);
  const outside = join(directory, "elsewhere", "secret.png");
  writeFileSync(outside, PNG);
  symlinkSync(outside, join(workspace, "output", "link.png"));
  writeFileSync(join(workspace, "output", "notes.txt"), "text");
  writeFileSync(join(workspace, "output", "fake.png"), "not an image");
  await assert.rejects(attach([outside]), /outside Tot's workspace/);
  await assert.rejects(attach([join(workspace, "output", "link.png")]), /outside Tot's workspace/);
  await assert.rejects(attach([join(workspace, "output", "notes.txt")]), /PNG, JPEG, WebP or GIF/);
  await assert.rejects(attach([join(workspace, "output", "fake.png")]), /do not match/);
  await assert.rejects(attach([]), /between 1 and 4/);
  assert.equal(posts.length, 0);
});

test("the image tool accepts saved browser captures from the bundled host", async (t) => {
  const { directory, posts, attach } = fixture(t);
  const userdata = join(directory, "chat", "backend-data", "userdata");
  const captures = join(userdata, "browser-artifacts");
  const name = "browser-screenshot-example-mwqm5k3n-6f748647.png";
  const screenshot = join(captures, name);
  const unrelated = join(captures, "private.png");
  const sibling = join(userdata, name);
  mkdirSync(captures, { recursive: true });
  for (const path of [screenshot, unrelated, sibling]) writeFileSync(path, PNG);
  symlinkSync(sibling, join(captures, "browser-screenshot-other-mwqm5k3n-6f748647.png"));

  await assert.rejects(attach([unrelated]), /outside Tot's workspace/);
  await assert.rejects(attach([sibling]), /outside Tot's workspace/);
  await assert.rejects(
    attach([join(captures, "browser-screenshot-other-mwqm5k3n-6f748647.png")]),
    /outside Tot's workspace/,
  );
  assert.equal((await attach([screenshot])).files, 1);
  assert.equal(posts[0]!.files[0]!.name, name);
});

test("Tot hands over workspace documents as file cards, never files outside its workspace", async (t) => {
  const { directory, workspace, posts } = fixture(t);
  const report = join(workspace, "output", "Quarterly report.docx");
  const table = join(workspace, "output", "data.csv");
  writeFileSync(report, Buffer.from("PK\u0003\u0004 a word document"));
  writeFileSync(table, "name,total\nA,1\n");
  const post: ProofPost = { post: async (input) => void posts.push(input) };
  const attach = (paths: string[]) =>
    attachGeneratedFiles({ paths, caption: "Your report." }, post, workspace, join(directory, "files"));
  const pdf = join(workspace, "output", "Field Notes.pdf");
  writeFileSync(pdf, readFileSync(new URL("./fixtures/documents/field-notes.pdf", import.meta.url)));
  const result = await attach([report, table, pdf]);
  assert.match(result.posted, /^tot-file:[0-9a-f]{40}$/);
  assert.deepEqual(
    posts[0]!.files.map((file) => [file.name, file.type, file.mimeType]),
    [
      ["Quarterly report.docx", "file", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["data.csv", "file", "text/csv"],
      ["Field Notes.pdf", "file", "application/pdf"],
    ],
  );
  assert.equal((await attach([report, table, pdf])).posted, result.posted, "A retry posts the same message");
  const outside = join(directory, "elsewhere", "notes.md");
  writeFileSync(outside, "# private");
  await assert.rejects(attach([outside]), /outside Tot's workspace/);
  const binary = join(workspace, "output", "tool.exe");
  writeFileSync(binary, "MZ");
  await assert.rejects(attach([binary]), /can't be shared/);
});
