import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageDocumentViewerBuild } from "../scripts/desktop-client.ts";
import { shellBuildSource, writeShellBuildManifest } from "../scripts/client-build-source.ts";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-document-viewers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name: string, text: string) => {
    const file = join(root, name);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, text);
  };
  await put("dist/office.html", "<main>Office document</main>");
  await put("dist/pdf-preview.html", "<main>PDF document</main>");
  await put("dist/static/viewer-Ab12Cd34.js", "globalThis.viewerReady = true;");
  await put("dist/static/codec-Ab12Cd34.wasm", "fixture codec");
  await put("dist/assets/tot.png", "artwork");
  await put("dist/licenses/pdfjs-dist/LICENSE", "notices");
  await put("dist/LICENSE", "license");
  await put(".env.local", "PRIVATE_HOST_CONFIGURATION");
  await put("private/conversation.sqlite", "PRIVATE_CONVERSATION");
  await put("native-viewers/office.html", "Office source");
  await put("src/photo-limits.ts", "export const photoLimit = 1;");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "--quiet");
  git("add", "native-viewers/office.html", "src/photo-limits.ts");
  git("-c", "user.name=Tot test", "-c", "user.email=tot@example.test", "commit", "--quiet", "-m", "fixture");
  const dist = join(root, "dist");
  const manifestFile = join(dist, "tot-client-build.json");
  const assets = [
    "office.html", "pdf-preview.html", "static/viewer-Ab12Cd34.js", "static/codec-Ab12Cd34.wasm",
    "assets/tot.png", "licenses/pdfjs-dist/LICENSE", "LICENSE",
  ];
  const stamp = (paths = assets) =>
    writeShellBuildManifest(root, dist, shellBuildSource(root), paths, false);
  stamp();
  return { root, put, stamp, assets, manifestFile, output: join(root, "host/dist") };
}

test("native host stages exact current Office and PDF viewer assets without a browser app", async (t) => {
  const { root, output, assets, put } = await fixture(t);
  await put("dist/index.html", "old standalone client");
  await put("dist/push-worker.js", "old standalone worker");
  await put("dist/static/older.js", "retained previous build");
  const { manifest, files } = await stageDocumentViewerBuild(root, output);
  assert.deepEqual(Object.keys(files).sort(), assets.slice().sort());
  assert.equal(JSON.parse(manifest).sourceCommit, shellBuildSource(root).sourceCommit);
  for (const name of assets) await access(join(output, name));
  for (const name of ["index.html", "push-worker.js", "static/older.js", ".env.local", "private/conversation.sqlite"])
    await assert.rejects(access(join(output, name)), { code: "ENOENT" });
});

test("both viewers must be present, without marked standalone browser or PWA assets", async (t) => {
  const { root, output, assets, put, stamp } = await fixture(t);
  for (const required of ["office.html", "pdf-preview.html"]) {
    stamp(assets.filter((name) => name !== required));
    await assert.rejects(stageDocumentViewerBuild(root, output), /current clean sources/);
  }
  for (const extra of ["index.html", "push-worker.js", "assets/pwa/icon.png", "static/manifest-old.webmanifest"]) {
    await put("dist/" + extra, "not a viewer");
    stamp([...assets, extra]);
    await assert.rejects(stageDocumentViewerBuild(root, output), /Unexpected non-viewer asset/);
  }
});

test("viewer packaging rejects stale source, changed bytes and hosted builds", async (t) => {
  const { root, output, manifestFile, put, stamp } = await fixture(t);
  const original = JSON.parse(await readFile(manifestFile, "utf8"));
  for (const flag of [{ sourceCommit: "older" }, { sourceDirty: true }, { hosted: true }]) {
    await writeFile(manifestFile, JSON.stringify({ ...original, ...flag }));
    await assert.rejects(stageDocumentViewerBuild(root, output), /current clean sources/);
  }
  stamp();
  await put("native-viewers/office.html", "changed Office source");
  await assert.rejects(stageDocumentViewerBuild(root, output), /current clean sources/);
  await put("native-viewers/office.html", "Office source");
  await put("dist/pdf-preview.html", "changed PDF build");
  await assert.rejects(stageDocumentViewerBuild(root, output), /asset changed/);
});

test("viewer packaging rejects asset links, paths outside dist and external or inline source maps", async (t) => {
  const { root, output, assets, manifestFile, put, stamp } = await fixture(t);
  await symlink(join(root, ".env.local"), join(root, "dist/static/link.js"));
  stamp([...assets, "static/link.js"]);
  await assert.rejects(stageDocumentViewerBuild(root, output), /regular files/);
  await put("dist/static/viewer.js.map", '{"sourcesContent":["private source"]}');
  stamp([...assets, "static/viewer.js.map"]);
  await assert.rejects(stageDocumentViewerBuild(root, output), /contains a source map/);
  await put("dist/static/bad.js", "globalThis.viewer = true;\n//# sourceMappingURL=data:application/json;base64,e30=");
  stamp([...assets, "static/bad.js"]);
  await assert.rejects(stageDocumentViewerBuild(root, output), /contains an inline source map/);
  stamp();
  const original = JSON.parse(await readFile(manifestFile, "utf8"));
  await writeFile(manifestFile, JSON.stringify({ ...original, files: { ...original.files, "../.env.local": "fake" } }));
  await assert.rejects(stageDocumentViewerBuild(root, output), /Invalid document viewer asset path/);
});
