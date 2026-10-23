import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { directAssetTicket, type DesktopRelease } from "../src/desktop-releases.ts";
import { ReleaseDownloads, linuxUpdateInfo } from "../desktop/release-download.ts";
import { releaseDownloadUrl } from "../desktop/download-security.ts";

const version = "0.5.0-alpha.10";
const name = `Tot-${version}-darwin-arm64.zip`;
const cdn =
  "https://release-assets.githubusercontent.com/github-production-release-asset/123/file?signed=temporary";
const release: DesktopRelease = {
  id: 1,
  tag_name: `v${version}`,
  draft: false,
  prerelease: true,
  published_at: "2026-10-22",
  assets: [{ id: 2, name, size: 20 }],
};

test("private release authorization returns a CDN ticket without downloading a binary or exposing the host token", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const ticket = await directAssetTicket(release, name, {
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      return requests.length === 1
        ? new Response(null, { status: 404 })
        : new Response(null, { status: 302, headers: { location: cdn } });
    },
    authorize: async () => "PRIVATE_TEST_TOKEN",
  });
  assert.equal(requests.length, 2);
  assert(
    requests.every(
      (r) => r.url === "https://api.github.com/repos/hapwi-labs/tot/releases/assets/2",
    ),
  );
  assert.equal(
    new Headers(requests[1].init?.headers).get("authorization"),
    "Bearer PRIVATE_TEST_TOKEN",
  );
  assert.equal(requests[1].init?.redirect, "manual");
  assert.equal(ticket.url, cdn);
  assert.equal(JSON.stringify(ticket).includes("PRIVATE_TEST_TOKEN"), false);
});

test("tickets refuse foreign assets and redirect destinations without a binary fallback", async () => {
  for (const url of [
    "http://release-assets.githubusercontent.com/file",
    "https://foreign.invalid/file",
    "https://user:secret@release-assets.githubusercontent.com/file",
    "https://release-assets.githubusercontent.com:444/file",
  ])
    assert.throws(() => releaseDownloadUrl(url));
  await assert.rejects(directAssetTicket(release, "Tot-other.zip"), /Unknown Tot release asset/);
  await assert.rejects(
    directAssetTicket(release, name, {
      fetch: async () =>
        new Response(null, { status: 302, headers: { location: "https://foreign.invalid/" } }),
    }),
    /GitHub release asset/,
  );
});

test("the client sends only ticket requests to the paired host and downloads bytes directly without host credentials", async () => {
  const host: string[] = [],
    direct: RequestInit[] = [];
  const downloads = new ReleaseDownloads(
    version,
    "https://host.invalid",
    async (url) => {
      host.push(String(url));
      return Response.json({ name, url: cdn, size: 20 });
    },
    async (url, init) => {
      assert.equal(String(url), cdn);
      direct.push(init!);
      return direct.length === 1
        ? new Response(null, { status: 403 })
        : new Response("direct bytes");
    },
  );
  assert.equal(await (await downloads.asset(name)).text(), "direct bytes");
  assert.equal(host.length, 2); // Expired URLs are renewed once.
  assert(
    host.every(
      (url) => url === `https://host.invalid/api/desktop-updates/v${version}/direct/${name}`,
    ),
  );
  assert(
    direct.every(
      (init) =>
        init.credentials === "omit" && init.headers === undefined && init.redirect === "error",
    ),
  );
});

test("old hosts fail clearly instead of silently relaying an archive", async () => {
  let direct = 0;
  const downloads = new ReleaseDownloads(
    version,
    "https://host.invalid",
    async () => new Response(null, { status: 404 }),
    async () => {
      direct++;
      return new Response("");
    },
  );
  await assert.rejects(downloads.asset(name), /Update this Tot host/);
  assert.equal(direct, 0);
});

test("Linux feed pins the exact version, architecture, digest and size before resolving a direct AppImage", async () => {
  const image = `Tot-${version}-linux-x64.AppImage`;
  const sha512 = createHash("sha512").update("test").digest("base64");
  let expected = version;
  let size = 20;
  let binary = 0;
  const downloads = new ReleaseDownloads(
    version,
    "https://host.invalid",
    async (url) => {
      const file = decodeURIComponent(String(url).split("/").at(-1)!);
      return Response.json({
        name: file,
        url: `${cdn}&file=${file}`,
        size: file === image ? size : 200,
      });
    },
    async (url) => {
      if (!String(url).includes("file=alpha-linux.yml")) binary++;
      return new Response(
        `version: ${expected}\nfiles:\n  - url: ${image}\n    sha512: ${sha512}\n    size: 20\n    blockMapSize: 3\n`,
      );
    },
  );
  const result = await linuxUpdateInfo(downloads, version);
  assert.equal(result.file.info.blockMapSize, 3);
  assert.equal(result.file.info.url, image);
  assert.equal(result.file.url.hostname, "release-assets.githubusercontent.com");
  assert.equal(binary, 0);
  expected = "0.5.0-alpha.11";
  await assert.rejects(linuxUpdateInfo(downloads, version), /selected release/);
  expected = version;
  size = 21;
  await assert.rejects(linuxUpdateInfo(downloads, version), /size/);
});

test("Mac differential downloading reconstructs the verified ZIP using only the changed HTTP range", async (t) => {
  const { createServer } = await import("node:http");
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { NodeHttpExecutor } = await import("builder-util/out/nodeHttpExecutor.js");
  const { downloadMacDelta } = await import("../desktop/mac-differential.ts");
  const root = await mkdtemp(join(tmpdir(), "tot-direct-delta-"));
  const oldFile = join(root, "old.zip"),
    destination = join(root, "new.zip");
  await writeFile(oldFile, "abcXYZ");
  const bytes = Buffer.from("abcDEF");
  const ranges: string[] = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range ?? "full");
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (!match) {
      res.writeHead(400);
      res.end();
      return;
    }
    const start = Number(match[1]),
      end = Number(match[2]);
    const chunk = bytes.subarray(start, end + 1);
    res.writeHead(206, {
      "content-length": chunk.length,
      "content-range": `bytes ${start}-${end}/${bytes.length}`,
    });
    res.end(chunk);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const maps = (changed: string) => ({
    version: "2",
    files: [{ name: "file", offset: 0, checksums: ["reused", changed], sizes: [3, 3] }],
  });
  await downloadMacDelta(
    {
      name,
      oldFile,
      destination,
      oldBlockMap: maps("old"),
      newBlockMap: maps("new"),
      size: bytes.length,
      sha512: createHash("sha512").update(bytes).digest("base64"),
      onProgress() {},
    },
    {
      resolve: async () => ({
        name,
        url: `http://127.0.0.1:${address.port}/asset`,
        size: bytes.length,
      }),
    },
    new NodeHttpExecutor(),
  );
  assert.equal(await readFile(destination, "utf8"), "abcDEF");
  assert.deepEqual(ranges, ["bytes=3-5"]);
});

test("the native Linux updater accepts the custom direct provider without any download credentials", async (t) => {
  const { createDirectLinuxUpdater } = await import("../desktop/release-download.ts");
  const image = `Tot-${version}-linux-x64.AppImage`;
  const sha512 = createHash("sha512").update("image").digest("base64");
  const downloads = new ReleaseDownloads(
    version,
    "https://host.invalid",
    async (url) => {
      const file = String(url).split("/").at(-1)!;
      return Response.json({ name: file, url: cdn, size: file === image ? 20 : 200 });
    },
    async () =>
      new Response(
        `version: ${version}\nfiles:\n  - url: ${image}\n    sha512: ${sha512}\n    size: 20\n    blockMapSize: 3\n`,
      ),
  );
  const previous = process.env.APPIMAGE;
  process.env.APPIMAGE = "/virtual/Tot.AppImage";
  t.after(() => {
    if (previous === undefined) delete process.env.APPIMAGE;
    else process.env.APPIMAGE = previous;
  });
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "tot-linux-updater-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const updater = await createDirectLinuxUpdater(downloads, version, {
    version: "0.5.0-alpha.9",
    name: "Tot",
    isPackaged: true,
    appUpdateConfigPath: join(root, "update.yml"),
    userDataPath: join(root, "data"),
    baseCachePath: join(root, "cache"),
    async whenReady() {},
    relaunch() {},
    quit() {},
    onQuit() {},
  });
  updater.autoDownload = false;
  updater.allowPrerelease = true;
  updater.on("error", () => {});
  const result = await updater.checkForUpdates();
  assert.equal(result?.updateInfo.version, version);
  assert.equal(updater.requestHeaders, null);
});

test("organization release discovery keeps the exact legacy identity required by existing Mac clients", async (t) => {
  const { DesktopReleases } = await import("../src/desktop-releases.ts");
  const { verifyManifest } = await import("../desktop/mac-update.ts");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "https://api.github.com/repos/hapwi-labs/tot/releases?per_page=100");
    return Response.json([release]);
  });
  const view = await new DesktopReleases("unused").view("0.5.0-alpha.9");
  assert.equal(view.releaseUrl, "https://github.com/hapwi/tot/releases/tag/v0.5.0-alpha.10");
  const hash = "a".repeat(64);
  assert.doesNotThrow(() =>
    verifyManifest(
      {
        schemaVersion: 1,
        product: "Tot",
        version,
        platform: "darwin",
        arch: "arm64",
        archive: name,
        bundleId: "com.hapwi.tot",
        channel: "release",
        sourceRepository: "hapwi/tot",
        canonicalRepository: "hapwi-labs/tot",
        sourceTag: `v${version}`,
        sourceCommit: "b".repeat(40),
        sha256: hash,
      },
      version,
      name,
      hash,
    ),
  );
});
