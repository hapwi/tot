import { recordHeldBuildSource } from "../src/shared/held-build-source.ts";
import { isRecord } from "../src/shared/json.ts";
import { packageRuntime } from "./tot-chat-runtime-package.ts";
import { readFile, writeFile, mkdir, readdir, lstat, readlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const { version }: { version: string } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const vendor = join(root, "vendor/tot-chat");
const pin: {
  commit: string;
  archive: string;
  sha256: string;
  webArchive: string;
  webSha256: string;
} = JSON.parse(await readFile(join(vendor, "SOURCE.json"), "utf8"));
const archive = join(vendor, pin.archive);
const hash = (bytes: string | NodeJS.ArrayBufferView<ArrayBufferLike> | NonSharedBuffer) =>
  createHash("sha256").update(bytes).digest("hex");
if (hash(await readFile(archive)) !== pin.sha256)
  throw new Error("The pinned T3 fork source archive changed.");
const patches = (await readdir(join(vendor, "patches")))
  .filter((name) => name.endsWith(".patch"))
  .sort();
const patchBytes = await Promise.all(
  patches.map((name) => readFile(join(vendor, "patches", name))),
);
const surfacePolicy = await readFile(join(root, "src/shared/persistent-conversation.ts"));
const patchHash = hash(Buffer.concat([...patchBytes, surfacePolicy]));
const directory = join(root, "out/tot-chat-source", `${pin.commit}-${patchHash.slice(0, 16)}`);
await mkdir(directory, { recursive: true });
const marker = join(directory, "tot-chat-source.json");
let staged: { upstreamCommit: string; archiveSha256: string; patchSha256: string } | undefined;
try {
  staged = JSON.parse(await readFile(marker, "utf8"));
} catch (error) {
  if (!isRecord(error) || error.code !== "ENOENT") throw error;
}
if (!staged) {
  if ((await readdir(directory)).length)
    throw new Error("An incomplete fork build directory was preserved.");
  await exec("tar", ["-xzf", archive, "-C", directory]);
  for (const patch of patches)
    await exec("patch", ["--batch", "--forward", "-p1", "-i", join(vendor, "patches", patch)], {
      cwd: directory,
    });
  await writeFile(join(directory, "apps/server/src/totConversationPolicy.ts"), surfacePolicy);
  await writeFile(
    marker,
    JSON.stringify(
      { upstreamCommit: pin.commit, archiveSha256: pin.sha256, patchSha256: patchHash },
      null,
      2,
    ) + "\n",
  );
} else if (staged.archiveSha256 !== pin.sha256 || staged.patchSha256 !== patchHash)
  throw new Error("Fork source staging identity changed.");

const run = (command: string, args: readonly string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CI: "1" };
    for (const key of Object.keys(env))
      if (/^(T3_|T3CODE_|TOT_CHAT_GATEWAY)/.test(key)) delete env[key];
    const child = spawn(command, args, { cwd, env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Tot Chat packaging exited ${code}.`)),
    );
  });
// Frozen upstream dependencies only. Lifecycle, test, lint and typecheck scripts do not run.
const manager = process.env.PNPM_BIN ?? "pnpm";
await run(
  /\.[cm]js$/.test(manager) ? process.execPath : manager,
  [
    ...(/\.[cm]js$/.test(manager) ? [manager] : []),
    "--config.manage-package-manager-versions=false",
    "--config.package-manager-strict=false",
    "--filter",
    "t3...",
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
  ],
  directory,
);
const server = join(directory, "apps/server");
await run(join(directory, "node_modules/.bin/vp"), ["pack"], server);
const sourceCommit = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const sourceChanges = (
  await exec("git", ["status", "--porcelain"], { cwd: root })
).stdout.trimEnd();
const sourceDirty = Boolean(sourceChanges);
const heldSource = await recordHeldBuildSource(root, sourceChanges);
const distribution = join(
  root,
  "out/tot-chat-package",
  `${sourceCommit}-${patchHash.slice(0, 16)}`,
);
try {
  await lstat(distribution);
  throw new Error(
    "The exact runtime package already exists; preserve it and use its recorded artifact.",
  );
} catch (error) {
  if (!isRecord(error) || error.code !== "ENOENT") throw error;
}
const dependencies = await packageRuntime(directory, server, distribution);
await writeFile(
  join(distribution, "runtime-dependencies.json"),
  JSON.stringify(dependencies, null, 2) + "\n",
);
await writeFile(
  join(distribution, "package.json"),
  JSON.stringify({ name: "tot-chat-runtime", version, private: true, type: "module" }) + "\n",
);
await writeFile(
  join(distribution, "LICENSE.upstream"),
  await readFile(join(vendor, "LICENSE.upstream")),
);
const files: Record<string, string> = {},
  links: Record<string, string> = {};
for (const name of (await readdir(distribution, { recursive: true })).sort()) {
  const path = join(distribution, name),
    info = await lstat(path);
  if (info.isFile()) files[name] = hash(await readFile(path));
  else if (info.isSymbolicLink()) links[name] = await readlink(path);
}
const entry = join(distribution, "dist/bin.mjs");
const artifact = {
  product: "Tot Chat",
  version,
  distribution,
  files,
  links,
  distributionSha256: hash(Buffer.from(JSON.stringify({ files, links }))),
  entryRelative: "dist/bin.mjs",
  entry,
  node: process.execPath,
  upstreamCommit: pin.commit,
  archiveSha256: pin.sha256,
  patchSha256: patchHash,
  entrySha256: hash(await readFile(entry)),
  lockSha256: hash(await readFile(join(directory, "pnpm-lock.yaml"))),
  sourceCommit,
  sourceDirty,
  heldSource,
  sourceDirectory: directory,
  platform: process.platform,
  arch: process.arch,
};
await writeFile(join(root, "out/tot-chat-artifact.json"), JSON.stringify(artifact, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      ...artifact,
      files: undefined,
      links: undefined,
      fileCount: Object.keys(files).length,
      linkCount: Object.keys(links).length,
    },
    null,
    2,
  ),
);
