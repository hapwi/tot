// Run with the development host binary. All Git, SQLite and HTTP work is disposable and local.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  changedProjects, chatHtml, projectChangelogs, projectChanges, projectContent, projectFile,
  projectFiles, projectTargets,
} from "../../src/workbench.ts";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "tot-workbench-")));
const root = join(cwd, "project");
const env = { HOME: cwd, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const git = (...args) => execFileSync("git", args, { cwd: root, env });
const write = (path, text) => {
  const file = join(root, path);
  writeFileSync(file, text);
  utimesSync(file, 1700000000, 1700000000);
};
const child = spawn(resolve(process.argv[2]), [], { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
try {
  const lines = createInterface({ input: child.stdout });
  const [origin] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const headers = { Origin: origin, "X-Tot-Request": "1", "Content-Type": "application/json" };
  mkdirSync(root);
  mkdirSync(join(root, "src"));
  write("src/sample.txt", "first\n");
  write("my preview.html", "<h1>Hello</h1>");
  write("CHANGELOG.md", "Version one\n");
  write("diagram + 1.svg", "<svg/>");
  write(".env", "excluded");
  write("data.bin", Buffer.from([1, 0, 2]));
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=test@localhost", "commit", "-qm", "fixture");
  };
  git("init", "-q", "-b", "main");
  commit();
  git("switch", "-qc", "work");
  write("src/sample.txt", "second\n");
  commit();
  write("src/sample.txt", "third\n");
  write("new.txt", "not yet tracked");
  const added = await fetch(origin + "/api/projects/add", {
    method: "POST", headers, body: JSON.stringify({ title: "App", workspaceRoot: root }),
  });
  assert.equal(added.status, 200);
  const project = await added.json();
  const projectId = project.id;
  const call = (name, query = {}, auth = headers) => fetch(
    origin + "/api/workbench/" + name + "?" + new URLSearchParams({ projectId, ...query }), { headers: auth },
  );
  const capabilities = await (await call("capabilities")).json();
  assert.deepEqual(capabilities.authorizedProjectIds, [projectId]);
  const { environmentId } = capabilities;
  const settings = {
    connection: { environmentId, owner: "tot", endpoint: origin },
    discovery: { environmentId, projects: [project] },
  };
  const store = { get: key => settings[key] };
  const t3 = { call: async () => ({ threads: [], nextCursor: null }) };
  // Compare the same checkout. Only the two time-of-read fields differ.
  const normalize = obj => JSON.parse(JSON.stringify(obj, (key, value) =>
    ["observedAt", "generatedAt"].includes(key) ? undefined : value));
  let matched = 0;
  async function compare(name, query, expected) {
    const response = await call(name, query);
    assert.equal(response.status, 200, name);
    assert.deepEqual(normalize(await response.json()), normalize(await expected), name);
    matched++;
  }
  await compare("targets", {}, projectTargets(store, t3, projectId));
  for (const path of ["", "src"]) {
    await compare("files", { path, target: "checkout" }, projectFiles(store, projectId, path));
  }
  const image = "diagram + 1.svg";
  for (const path of ["src/sample.txt", "data.bin", image]) {
    await compare("file", { path }, projectFile(store, projectId, path));
  }
  const response = await call("content", { path: image });
  const { bytes, mimeType } = await projectContent(store, projectId, image);
  assert.equal(response.headers.get("content-type"), mimeType);
  assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  await compare("changelogs", { includeFile: "1" }, projectChangelogs(store, projectId, { includeFile: true }));
  for (const scope of ["working-tree", "branch"]) {
    await compare("changes", { scope }, projectChanges(store, projectId, null, { scope }));
    const path = "src/sample.txt";
    await compare("diff", { scope, path }, projectChanges(store, projectId, path, { scope }));
  }
  await compare("changed-projects", {}, changedProjects(store));
  const chat = join(cwd, "tot-dev.execution", "workspace");
  writeFileSync(join(chat, "page.htm"), "<p>Chat</p>");
  for (const path of [join(chat, "page.htm"), "file://" + root + "/my%20preview.html"]) {
    await compare("chat-html", { path }, chatHtml(store, chat, path));
  }
  writeFileSync(join(cwd, "outside.html"), "excluded");
  symlinkSync("../outside.html", join(root, "escape.html"));
  for (const path of [join(cwd, "outside.html"), join(root, "escape.html"), "file://other/page.html"]) {
    assert.equal((await call("chat-html", { path })).status, 403);
  }
  writeFileSync(join(cwd, "outside"), "excluded");
  symlinkSync("../outside", join(root, "escape"));
  for (const path of ["escape", ".env", "../outside", ".git/config"]) {
    await assert.rejects(projectFile(store, projectId, path));
    assert.equal((await call("file", { path })).status, 403, path);
  }
  const file = { path: "new.txt" };
  assert.equal((await call("file", { ...file, target: "thread:unknown" })).status, 403);
  assert.equal((await call("file", { ...file, environmentId: "other" })).status, 403);
  assert.equal((await call("file", file, { Origin: "http://example.invalid" })).status, 403);
  assert.equal((await call("file", file, { ...headers, Authorization: "Bearer invalid" })).status, 401);
  console.log({ matched, imageBytes: bytes.length, denied: 11 });
} finally {
  if (child.exitCode == null && child.signalCode == null) {
    const done = once(child, "exit");
    child.kill();
    await done;
  }
  rmSync(cwd, { recursive: true, force: true });
}
