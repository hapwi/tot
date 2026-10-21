import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageDesktopClient } from "../scripts/desktop-client.ts";
import { bundledClient, installBundledClient } from "../desktop/client-assets.ts";
import { shellBuildSource, writeShellBuildManifest } from "../scripts/client-build-source.ts";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-device-client-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name: string, text: string) => {
    const file = join(root, name);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, text);
  };
  const nativeFiles = {
    "index.html": "<html>Native T3 client</html>",
    "assets/thread.js": "globalThis.nativeClient = true;",
  };
  for (const [name, text] of Object.entries(nativeFiles)) await put(`native/${name}`, text);
  const artifact = {
    sourceCommit: "source",
    sourceDirty: false,
    sourceChanges: "",
    heldReadmeSha256: null,
    upstreamCommit: "pinned-t3",
    webArchiveSha256: "archive",
    revision: "revision",
    distribution: join(root, "native"),
    files: Object.fromEntries(
      Object.entries(nativeFiles).map(([name, text]) => [
        name,
        createHash("sha256").update(text).digest("hex"),
      ]),
    ),
  };
  await put("out/tot-web-artifact.json", JSON.stringify(artifact));
  await put("vendor/tot-chat/SOURCE.json", JSON.stringify({ commit: "pinned-t3" }));
  await put("dist/index.html", "<html>Installed Tot client</html>");
  await put("dist/static/app.js", "globalThis.client = true;");
  await put("dist/assets/tot.png", "artwork");
  await put(".env.local", "PRIVATE_HOST_CONFIGURATION");
  await put("private/conversation.sqlite", "PRIVATE_CONVERSATION");
  await put("web/index.html", "client source");
  await put("src/photo-limits.ts", "export const photoLimit = 1;");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "--quiet");
  git("add", "web/index.html", "src/photo-limits.ts");
  git(
    "-c",
    "user.name=Tot test",
    "-c",
    "user.email=tot@example.test",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  const stampShell = (extra: string[] = []) =>
    writeShellBuildManifest(
      root,
      join(root, "dist"),
      shellBuildSource(root),
      ["index.html", "static/app.js", "assets/tot.png", ...extra],
      false,
    );
  stampShell();
  return { root, put, artifact, stampShell, output: join(root, "desktop") };
}

const matchingHost: typeof fetch = async (input) =>
  new Response(
    new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      .pathname === "/"
      ? "<html>Installed Tot client</html>"
      : "<html>Native T3 client</html>",
  );

test("desktop packaging contains both interfaces, without a host runtime or private state", async (t) => {
  const { root, output, put } = await fixture(t);
  await put("dist/not-from-this-build.txt", "Unrelated retained file");
  await stageDesktopClient(root, output);
  const manifest = JSON.parse(await readFile(join(output, "client/manifest.json"), "utf8"));
  assert.equal(manifest.upstreamCommit, "pinned-t3");
  assert.deepEqual(Object.keys(manifest.files).sort(), [
    "assets/tot.png",
    "code/assets/thread.js",
    "code/index.html",
    "index.html",
    "static/app.js",
  ]);
  assert.equal(
    await readFile(join(output, "client/index.html"), "utf8"),
    "<html>Installed Tot client</html>",
  );
});

test("installed clients use their own UI and leave authenticated host traffic unchanged", async (t) => {
  const { root, output } = await fixture(t);
  await stageDesktopClient(root, output);
  const origin = "https://linux.example.test";
  // Independent clients select the same existing host, including the native conversation URL.
  const clients = await Promise.all([
    bundledClient(join(output, "client"), origin),
    bundledClient(join(output, "client"), origin),
  ]);
  for (const client of clients) {
    const response = await client(new Request(origin));
    assert.equal(response?.headers.get("x-tot-client-source"), "bundled");
    assert.equal(await response?.text(), "<html>Installed Tot client</html>");
    const native = await client(new Request(`${origin}/code/environment/tot-chat%3Asame-thread`));
    assert.equal(await native?.text(), "<html>Native T3 client</html>");
    assert.match(native?.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/);
    for (const path of [
      "/api/chat/bootstrap",
      "/api/auth/session",
      "/api/events?native=1",
      "/api/preview-stream/ws",
      "/api/assets/image",
      "/auth/callback",
      "/ws",
      "/downloads/installer.zip",
    ]) {
      const req = new Request(`${origin}${path}`, { headers: { Cookie: "session=opaque" } });
      assert.equal(await client(req), null, path);
      assert.equal(req.headers.get("cookie"), "session=opaque");
    }
    assert.equal(
      await client(new Request(`${origin}/api/chat/bootstrap`, { method: "POST", body: "{}" })),
      null,
    );
    assert.equal(await client(new Request("https://another.example.test/")), null);
    assert.equal((await client(new Request(`${origin}/static/old-version.js`)))?.status, 404);
    assert.equal((await client(new Request(`${origin}/code/assets/old-version.js`)))?.status, 404);
    const head = await client(new Request(origin, { method: "HEAD" }));
    assert.equal(await head?.text(), "");
  }
});

test("client packaging rejects changed native files, source mismatches and file links", async (t) => {
  const { root, output, put, artifact, stampShell } = await fixture(t);
  await put("native/assets/thread.js", "changed");
  await assert.rejects(stageDesktopClient(root, output), /native client asset changed/);
  await put(
    "out/tot-web-artifact.json",
    JSON.stringify({ ...artifact, upstreamCommit: "other-t3" }),
  );
  await assert.rejects(stageDesktopClient(root, output), /pinned T3 source/);
  await put("out/tot-web-artifact.json", JSON.stringify(artifact));
  await symlink(join(root, ".env.local"), join(root, "dist/static/linked.js"));
  stampShell(["static/linked.js"]);
  await assert.rejects(stageDesktopClient(root, output), /regular files/);
});

test("installed asset reads reject tampering and manifest traversal", async (t) => {
  const { root, output, put } = await fixture(t);
  await stageDesktopClient(root, output);
  const client = await bundledClient(join(output, "client"), "https://linux.example.test");
  await writeFile(join(output, "client/index.html"), "modified");
  await assert.rejects(client(new Request("https://linux.example.test/")), /client file changed/);
  await put(
    "desktop/client/manifest.json",
    JSON.stringify({ files: { "../.env.local": "0".repeat(64) } }),
  );
  await assert.rejects(
    bundledClient(join(output, "client"), "https://linux.example.test"),
    /Invalid bundled/,
  );
});

test("desktop transport preserves the real initiator, cookies and request body for host authorization", async (t) => {
  const { root, output } = await fixture(t);
  await stageDesktopClient(root, output);
  type InterceptedRequest = Request & { initiatorOrigin?: string };
  let handle!: (request: InterceptedRequest) => Promise<Response>;
  const forwarded: { headers: Headers; body: string; bypass: boolean; redirect: string }[] = [];
  const session = {
    protocol: {
      handle(scheme: string, callback: typeof handle) {
        assert.equal(scheme, "https");
        handle = callback;
      },
    },
    async fetch(
      request: Request,
      options: { headers: Headers; bypassCustomProtocolHandlers: boolean; redirect: string },
    ) {
      forwarded.push({
        headers: options.headers,
        body: await request.text(),
        bypass: options.bypassCustomProtocolHandlers,
        redirect: options.redirect,
      });
      return new Response("host response");
    },
  } as unknown as Parameters<typeof installBundledClient>[0];
  assert.equal(
    await installBundledClient(
      session,
      join(output, "client"),
      "https://linux.example.test",
      matchingHost,
    ),
    true,
  );
  for (const initiatorOrigin of [
    "https://linux.example.test",
    "https://foreign.example.test",
    "null",
    undefined,
  ]) {
    const request = Object.assign(
      new Request("https://linux.example.test/api/chat/bootstrap", {
        method: "POST",
        headers: { Cookie: "native=opaque", "x-tot-request": "1" },
        body: '{"visible":true}',
      }),
      { initiatorOrigin },
    );
    assert.equal(await (await handle(request)).text(), "host response");
    const sent = forwarded.at(-1)!;
    assert.equal(sent.headers.get("origin"), initiatorOrigin ?? null);
    assert.equal(sent.headers.get("cookie"), "native=opaque");
    assert.equal(sent.headers.get("x-tot-request"), "1");
    assert.equal(sent.body, '{"visible":true}');
    assert.equal(sent.bypass, true);
    assert.equal(sent.redirect, "error");
  }
  await handle(new Request("https://linux.example.test/"));
  assert.equal(forwarded.length, 4, "Bundled interface requests never reach the host");
});

test("a different or unavailable host build falls back without intercepting its interface", async (t) => {
  const { root, output } = await fixture(t);
  await stageDesktopClient(root, output);
  let interceptions = 0;
  const session = {
    protocol: {
      handle() {
        interceptions++;
      },
    },
  } as unknown as Parameters<typeof installBundledClient>[0];
  const mismatch: typeof fetch = async (input) =>
    new URL(String(input)).pathname === "/code/"
      ? new Response("New host T3 client")
      : matchingHost(input);
  assert.equal(
    await installBundledClient(
      session,
      join(output, "client"),
      "https://linux.example.test",
      mismatch,
    ),
    false,
  );
  const unavailable: typeof fetch = async () => {
    throw new Error("offline");
  };
  assert.equal(
    await installBundledClient(
      session,
      join(output, "client"),
      "https://linux.example.test",
      unavailable,
    ),
    false,
  );
  assert.equal(interceptions, 0);
});

test("desktop packaging rejects stale, dirty, hosted and modified shell builds", async (t) => {
  const { root, output, put, stampShell } = await fixture(t);
  const metadata = join(root, "dist/tot-client-build.json");
  const original = JSON.parse(await readFile(metadata, "utf8"));
  for (const change of [{ sourceCommit: "older" }, { sourceDirty: true }, { hosted: true }]) {
    await writeFile(metadata, JSON.stringify({ ...original, ...change }));
    await assert.rejects(stageDesktopClient(root, output), /current clean client sources/);
  }
  stampShell();
  await put("web/index.html", "changed source");
  await assert.rejects(stageDesktopClient(root, output), /current clean client sources/);
  await put("web/index.html", "client source");
  await put("src/theme-init.js", "held generated fallback");
  assert.equal(shellBuildSource(root).sourceDirty, false);
  await put("src/photo-limits.ts", "export const photoLimit = 2;");
  await assert.rejects(stageDesktopClient(root, output), /current clean client sources/);
  await put("src/photo-limits.ts", "export const photoLimit = 1;");
  await put("dist/static/app.js", "changed compiled output");
  await assert.rejects(stageDesktopClient(root, output), /asset changed/);
});

test("reloading after a host update stops serving every bundled chunk", async (t) => {
  const { root, output } = await fixture(t);
  await stageDesktopClient(root, output);
  let changed = false;
  let removed = false;
  let handle!: (request: Request) => Promise<Response>;
  const session = {
    protocol: {
      unhandle() {
        removed = true;
      },
      handle(_scheme: string, callback: typeof handle) {
        handle = callback;
      },
    },
    fetch: async () => new Response("host interface"),
  } as unknown as Parameters<typeof installBundledClient>[0];
  const host: typeof fetch = (input, options) =>
    changed ? Promise.resolve(new Response("new build")) : matchingHost(input, options);
  assert.equal(
    await installBundledClient(session, join(output, "client"), "https://linux.example.test", host),
    true,
  );
  assert.equal(
    (await handle(new Request("https://linux.example.test/"))).headers.get("x-tot-client-source"),
    "bundled",
  );
  changed = true;
  const reload = new Request("https://linux.example.test/");
  assert.equal(await (await handle(reload)).text(), "host interface");
  assert.equal(removed, true);
  assert.equal(
    await (await handle(new Request("https://linux.example.test/static/app.js"))).text(),
    "host interface",
  );
});
