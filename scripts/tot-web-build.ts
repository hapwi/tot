import { recordHeldBuildSource, verifyHeldBuildSource } from "../src/shared/held-build-source.ts";
import { nativeWebExtensions, runtimeSource } from "./source-build.ts";
import { nativeWebArtifact } from "../src/shared/runtime-artifact.ts";
import { isRecord } from "../src/shared/json.ts";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, readdir, cp, symlink, rename, lstat } from "node:fs/promises";
import { resolve, join } from "node:path";
const exec = promisify(execFile),
  root = resolve(import.meta.dirname, ".."),
  vendor = join(root, "vendor/tot-chat");
const hash = (value: string | NodeJS.ArrayBufferView<ArrayBufferLike> | NonSharedBuffer) =>
  createHash("sha256").update(value).digest("hex");
const pin: {
  commit: string;
  archive: string;
  sha256: string;
  webArchive: string;
  webSha256: string;
} = JSON.parse(await readFile(join(vendor, "SOURCE.json"), "utf8"));
const sourceCommit = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const sourceChanges = (
  await exec("git", ["status", "--porcelain"], { cwd: root })
).stdout.trimEnd();
const sourceDirty = Boolean(sourceChanges);
const heldSource = await recordHeldBuildSource(root, sourceChanges);
const heldReadmeSha256 =
  sourceChanges === " M README.md" ? hash(await readFile(join(root, "README.md"))) : null;
if (process.argv.includes("--activate")) {
  const artifact = nativeWebArtifact(
    await readFile(join(root, "out/tot-web-artifact.json"), "utf8"),
  );
  const heldIndex = process.argv.indexOf("--held-readme-sha256");
  const expectedReadme = heldIndex < 0 ? null : process.argv[heldIndex + 1];
  const heldReadmeOnly =
    /^[a-f0-9]{64}$/.test(expectedReadme ?? "") &&
    sourceChanges === " M README.md" &&
    heldReadmeSha256 === expectedReadme &&
    artifact.sourceChanges === sourceChanges &&
    artifact.heldReadmeSha256 === expectedReadme;
  const heldSourceIndex = process.argv.indexOf("--held-source-sha256");
  const heldSourceOnly = await verifyHeldBuildSource(
    root,
    artifact.heldSource,
    heldSourceIndex < 0 ? undefined : process.argv[heldSourceIndex + 1],
    sourceChanges,
  );
  if (
    ((sourceDirty || artifact.sourceDirty) && !heldReadmeOnly && !heldSourceOnly) ||
    artifact.sourceCommit !== sourceCommit ||
    artifact.upstreamCommit !== pin.commit
  )
    throw new Error(
      "Activate only the exact clean native client build, or explicitly fingerprinted held documentation and retained runtime assets.",
    );
  for (const [name, digest] of Object.entries(artifact.files))
    if (hash(await readFile(join(artifact.distribution, name))) !== digest)
      throw new Error("The native client package changed.");
  const target = join(root, "out/tot-native-web"),
    next = `${target}.next-${process.pid}`;
  await symlink(artifact.distribution, next);
  try {
    const info = await lstat(target);
    if (!info.isSymbolicLink()) await rename(target, `${target}.backup-${Date.now()}`);
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }
  await rename(next, target);
  console.log("Activated the verified native T3 web client.");
  process.exit(0);
}
for (const [name, digest] of [
  [pin.archive, pin.sha256],
  [pin.webArchive, pin.webSha256],
])
  if (hash(await readFile(join(vendor, name))) !== digest)
    throw new Error("The pinned T3 source archive changed.");
const patch = await readFile(join(vendor, "web-client.patch"));
const extensions = await Promise.all(
  nativeWebExtensions.map(async (name) => ({
    name,
    bytes: await readFile(join(vendor, "web", name)),
  })),
);
const themeInit = Buffer.from(
  runtimeSource(await readFile(join(vendor, "web/theme-init.ts"), "utf8")),
);
const icon = await readFile(join(root, "public/assets/pwa/tot-v2-180.png"));
const surfacePolicy = await readFile(join(root, "src/shared/persistent-conversation.ts"));
// The vendored archive omits upstream's root .gitignore, so Tailwind's automatic source
// detection would otherwise scan every linked dependency and exhaust CI runner memory.
const tailwindIgnores = Buffer.from('@source not "../node_modules";\n@source not "../dist";\n');
const revision = hash(
  Buffer.concat([
    patch,
    ...extensions.map(({ bytes }) => bytes),
    themeInit,
    icon,
    surfacePolicy,
    tailwindIgnores,
  ]),
);
const directory = join(root, "out/tot-web-source", `${pin.commit}-${revision.slice(0, 16)}`);
await mkdir(directory, { recursive: true });
if (!(await readdir(directory)).length) {
  for (const name of [pin.archive, pin.webArchive])
    await exec("tar", ["-xzf", join(vendor, name), "-C", directory]);
  await exec("patch", ["--batch", "--forward", "-p1", "-i", join(vendor, "web-client.patch")], {
    cwd: directory,
  });
  await writeFile(
    join(directory, "packages/client-runtime/src/rpc/totConversationPolicy.ts"),
    surfacePolicy,
  );
  await mkdir(join(directory, "apps/web/src/tot"), { recursive: true });
  await Promise.all(
    extensions.map(({ name, bytes }) =>
      writeFile(join(directory, "apps/web/src/tot", name), bytes),
    ),
  );
  const cssPath = join(directory, "apps/web/src/index.css");
  await writeFile(
    cssPath,
    (await readFile(cssPath, "utf8")) + `\n@source "${join(root, "web/src")}";\n${tailwindIgnores}`,
  );
  const htmlPath = join(directory, "apps/web/index.html");
  const html = await readFile(htmlPath, "utf8");
  const boot = html.match(/<script>\s*([\s\S]*?)<\/script>/);
  if (!boot) throw new Error("The pinned native boot script changed.");
  // Serve the native script externally under Tot's existing CSP, without unsafe-inline.
  await writeFile(
    join(directory, "apps/web/public/tot-theme-init.js"),
    Buffer.concat([Buffer.from(boot[1] + "\n"), themeInit]),
  );
  await writeFile(htmlPath, html.replace(boot[0], '<script src="/tot-theme-init.js"></script>'));
  await writeFile(join(directory, "apps/web/public/tot-icon.png"), icon);
  await writeFile(
    join(directory, "apps/web/public/manifest.webmanifest"),
    JSON.stringify({
      name: "Tot",
      short_name: "Tot",
      start_url: "/",
      display: "standalone",
      icons: [{ src: "/code/tot-icon.png", sizes: "180x180", type: "image/png" }],
    }),
  );
  await writeFile(
    join(directory, "tot-web-source.json"),
    JSON.stringify({ revision, upstreamCommit: pin.commit }),
  );
} else if (
  JSON.parse(await readFile(join(directory, "tot-web-source.json"), "utf8")).revision !== revision
)
  throw new Error("Preserve the incomplete native web staging directory.");
const env: NodeJS.ProcessEnv = { ...process.env, CI: "1" };
for (const key of Object.keys(env))
  if (/^(T3_|T3CODE_|TOT_CHAT_GATEWAY|VITE_)/.test(key)) delete env[key];
Object.assign(env, {
  VITE_TOT_CHAT: "1",
  TOT_APP_SOURCE: join(root, "web/src"),
  T3CODE_WEB_SOURCEMAP: "0",
});
const run = (command: string, args: readonly string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Native client build exited ${code}.`)),
    );
  });
const manager = process.env.PNPM_BIN ?? "pnpm";
await run(
  manager.endsWith(".mjs") || manager.endsWith(".cjs") ? process.execPath : manager,
  [
    ...(/\.[cm]js$/.test(manager) ? [manager] : []),
    "--config.manage-package-manager-versions=false",
    "--config.package-manager-strict=false",
    "--filter",
    "@t3tools/web...",
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
  ],
  directory,
);
await run(join(directory, "node_modules/.bin/vp"), ["build"], join(directory, "apps/web"));
const distribution = join(root, "out/tot-web-package", `${sourceCommit}-${revision.slice(0, 16)}`);
try {
  await lstat(distribution);
  throw new Error("Preserve the existing immutable native client package.");
} catch (error) {
  if (!isRecord(error) || error.code !== "ENOENT") throw error;
}
await cp(join(directory, "apps/web/dist"), distribution, { recursive: true });
const files: Record<string, string> = {};
for (const name of (await readdir(distribution, { recursive: true })).sort())
  if ((await lstat(join(distribution, name))).isFile())
    files[name] = hash(await readFile(join(distribution, name)));
await writeFile(
  join(root, "out/tot-web-artifact.json"),
  JSON.stringify(
    {
      sourceCommit,
      sourceDirty,
      sourceChanges,
      heldReadmeSha256,
      heldSource,
      upstreamCommit: pin.commit,
      webArchiveSha256: pin.webSha256,
      revision,
      distribution,
      files,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `Native T3 web client packaged from ${pin.commit}; source ${sourceCommit}${sourceDirty ? " (local changes)" : ""}.`,
);
