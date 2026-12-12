import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  withBuildDirectory,
  withBuildLock,
  cleanupBuildCopies,
  cleanupPublishedInstallers,
  installedRelease,
  type Publication,
} from "../scripts/build-cleanup.ts";
import { sourceIdentity } from "../src/source-identity.ts";
const sha = "a".repeat(40),
  version = "1.2.3";
function put(path: string, value = "retained") {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, value);
}
function json(path: string, value: unknown) {
  put(path, JSON.stringify(value));
}
function fixture(t: { after: (fn: () => void) => void }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tot-build-cleanup-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "checkout");
  mkdirSync(root);
  return { base, root };
}
for (const target of ["linux-x64", "darwin-arm64"]) {
  test(`${target}: staging is removed on success and failure, preserving sibling and installed files`, async (t) => {
    const { root, base } = fixture(t),
      parent = join(root, "out/desktop-source");
    put(join(parent, "another-build/keep"));
    put(join(base, "installed/keep"));
    for (const fail of [false, true]) {
      let stage = "";
      const run = withBuildDirectory(parent, `${target}-`, async (path) => {
        stage = path;
        put(join(path, "host/node_modules/dependency"));
        symlinkSync(join(base, "installed"), join(path, "installed-link"));
        if (fail) throw new Error("packaging failed");
        return "packaged";
      });
      if (fail) await assert.rejects(run, /packaging failed/);
      else assert.equal(await run, "packaged");
      assert.equal(existsSync(stage), false);
      assert.equal(readFileSync(join(parent, "another-build/keep"), "utf8"), "retained");
      assert.equal(existsSync(join(base, "installed/keep")), true);
    }
  });

  test(`${target}: only exact verified build intermediates are removed`, () => {
    // Each invocation gets a disposable fixture because these are destructive boundary checks.
    const base = realpathSync(mkdtempSync(join(tmpdir(), "tot-copies-"))),
      root = join(base, "checkout");
    try {
      mkdirSync(root);
      const native = join(root, "out/tot-chat-package", `${sha}-hash`);
      const desktop = join(
        root,
        "out/desktop",
        target,
        target === "linux-x64" ? "Tot-linux-x64" : "Tot-darwin-arm64",
      );
      put(join(native, "entry"));
      put(join(desktop, "entry"));
      put(join(root, "out/install", target, "installer.zip"));
      const [platform, arch] = target.split("-");
      json(join(root, "out/tot-chat-artifact.json"), {
        version,
        sourceCommit: sha,
        sourceDirty: false,
        platform,
        arch,
        distribution: native,
      });
      json(join(root, `out/desktop-artifact-${target}.json`), {
        version,
        sourceCommit: sha,
        platform,
        arch,
        path: desktop,
      });
      assert.throws(() => cleanupBuildCopies(root, version, "b".repeat(40), target), /exact/);
      assert.equal(existsSync(native), true);
      assert.deepEqual(cleanupBuildCopies(root, version, sha, target), [native, desktop]);
      assert.equal(existsSync(native), false);
      assert.equal(existsSync(desktop), false);
      assert.equal(existsSync(join(root, "out/install", target, "installer.zip")), true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test(`${target}: installer cleanup requires installation, matching publication, receipt and file bytes`, (t) => {
    const { root } = fixture(t),
      directory = join(root, "out/install", target);
    const names = target === "linux-x64" ? ["zip", "AppImage"] : ["zip", "zip.blockmap", "dmg"];
    const assets = names.map((suffix) => ({
      name: `Tot-${version}-${target}.${suffix}`,
      sha256: createHash("sha256").update(suffix).digest("hex"),
    }));
    for (let i = 0; i < assets.length; i++) put(join(directory, assets[i].name), names[i]);
    const proof = { format: 1, version, sourceCommit: sha, target, assets };
    const proofPath = join(directory, `Tot-${version}-${target}.local-build.json`);
    json(proofPath, proof);
    put(join(directory, "build.log"));
    put(join(directory, "manifest.json"));
    const publication: Publication = {
      repository: "hapwi/tot",
      version,
      sourceCommit: sha,
      publishedAt: "2026-11-16T00:00:00Z",
      assets,
    };
    assert.deepEqual(cleanupPublishedInstallers(root, publication, target, false), []);
    for (const invalid of [
      { ...publication, publishedAt: "" },
      { ...publication, sourceCommit: "b".repeat(40) },
      { ...publication, assets: assets.slice(1) },
    ])
      assert.throws(() => cleanupPublishedInstallers(root, invalid, target, true));
    put(join(directory, assets[1].name), "changed");
    assert.throws(() => cleanupPublishedInstallers(root, publication, target, true), /changed/);
    assert.equal(
      existsSync(join(directory, assets[0].name)),
      true,
      "validate every file before removing any",
    );
    put(join(directory, assets[1].name), names[1]);
    const outside = join(root, "outside-installer");
    put(outside, names[0]);
    rmSync(join(directory, assets[0].name));
    symlinkSync(outside, join(directory, assets[0].name));
    assert.throws(() => cleanupPublishedInstallers(root, publication, target, true), /symlink/);
    rmSync(join(directory, assets[0].name));
    put(join(directory, assets[0].name), names[0]);
    assert.equal(cleanupPublishedInstallers(root, publication, target, true).length, names.length);
    assert.deepEqual(cleanupPublishedInstallers(root, publication, target, true), []);
    for (const name of ["build.log", "manifest.json", `Tot-${version}-${target}.local-build.json`])
      assert.equal(existsSync(join(directory, name)), true);
  });
}

test("build locks reject overlapping work and release on failure", async (t) => {
  const { root } = fixture(t);
  let release!: () => void;
  const pending = withBuildLock(
    root,
    "linux-x64",
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await assert.rejects(
    withBuildLock(root, "linux-x64", () => assert.fail("must not run")),
    { code: "EEXIST" },
  );
  release();
  await pending;
  await assert.rejects(
    withBuildLock(root, "linux-x64", () => {
      throw new Error("failed");
    }),
    /failed/,
  );
  assert.equal(existsSync(join(root, "out/.build-linux-x64.lock")), false);
});

for (const platform of ["linux", "darwin"] as const) {
  test(`${platform}: installed evidence must match source and live outside the checkout`, (t) => {
    const { root, base } = fixture(t),
      home = join(base, "home");
    const installed =
      platform === "darwin"
        ? join(home, "Applications/Tot.app/Contents/Resources/app/host")
        : join(home, "installed-host");
    put(join(installed, "src/server.ts"), "export {};\n");
    json(join(installed, "package.json"), { version });
    const sourceDigest = sourceIdentity(installed).sourceDigest;
    const metadata = { product: "Tot", version, sourceCommit: sha, sourceDigest };
    json(join(installed, "tot-host-release.json"), metadata);
    if (platform === "darwin") {
      json(join(home, "Applications/Tot.app/Contents/Resources/tot-release.json"), {
        ...metadata,
        platform,
        arch: "arm64",
      });
      put(join(home, "Applications/Tot.app/Contents/MacOS/tot"));
    } else
      json(join(home, ".local/share/tot-host/installation.json"), { ...metadata, root: installed });
    assert.equal(
      installedRelease(root, version, sha, home, platform, join(home, ".local/share")),
      true,
    );
    assert.equal(
      installedRelease(root, version, "b".repeat(40), home, platform, join(home, ".local/share")),
      false,
    );
    assert.equal(
      installedRelease(home, version, sha, home, platform, join(home, ".local/share")),
      false,
    );
    put(join(installed, "src/server.ts"), "changed");
    assert.equal(
      installedRelease(root, version, sha, home, platform, join(home, ".local/share")),
      false,
    );
  });
}

test("intermediate cleanup rejects paths and symlink ancestors outside its owned outputs", (t) => {
  const { root, base } = fixture(t),
    installed = join(base, "installed");
  put(join(installed, "entry"));
  const native = {
    version,
    sourceCommit: sha,
    sourceDirty: false,
    platform: "linux",
    arch: "x64",
    distribution: installed,
  };
  const desktop = {
    version,
    sourceCommit: sha,
    platform: "linux",
    arch: "x64",
    path: join(root, "out/desktop/linux-x64/Tot-linux-x64"),
  };
  json(join(root, "out/tot-chat-artifact.json"), native);
  json(join(root, "out/desktop-artifact-linux-x64.json"), desktop);
  assert.throws(() => cleanupBuildCopies(root, version, sha, "linux-x64"), /inside/);
  const packages = join(root, "out/tot-chat-package");
  symlinkSync(installed, packages);
  json(join(root, "out/tot-chat-artifact.json"), {
    ...native,
    distribution: join(packages, `${sha}-hash`),
  });
  assert.throws(() => cleanupBuildCopies(root, version, sha, "linux-x64"), /symlink/);
  assert.equal(existsSync(join(installed, "entry")), true);
});

test("a later independently installed stable descendant permits old published installers to be pruned", (t) => {
  const { root, base } = fixture(t),
    home = join(base, "home"),
    installed = join(home, "installed");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  git("init", "-q");
  const commit = () => {
    git("add", "source");
    git(
      "-c",
      "user.name=Cleanup Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "source",
    );
    return git("rev-parse", "HEAD");
  };
  put(join(root, "source"), "old");
  const previous = commit();
  put(join(root, "source"), "new");
  const current = commit();
  put(join(installed, "src/server.ts"), "export {};\n");
  json(join(installed, "package.json"), { version: "1.2.4" });
  const metadata = {
    product: "Tot",
    version: "1.2.4",
    sourceCommit: current,
    sourceDigest: sourceIdentity(installed).sourceDigest,
  };
  json(join(installed, "tot-host-release.json"), metadata);
  json(join(home, ".local/share/tot-host/installation.json"), { ...metadata, root: installed });
  assert.equal(
    installedRelease(root, version, previous, home, "linux", join(home, ".local/share")),
    true,
  );
  assert.equal(
    installedRelease(root, "1.2.5", previous, home, "linux", join(home, ".local/share")),
    false,
  );
  assert.equal(
    installedRelease(root, version, sha, home, "linux", join(home, ".local/share")),
    false,
  );
});
