#!/usr/bin/env bun
// bun scripts/stage-blood-host.ts /absolute/path/to/new-host
// Staging only. The installed host, supervisor and active desktop packaging stay untouched.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { platform, arch } = process;
const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length || destination.startsWith("-"))
  throw new Error("Usage: bun scripts/stage-blood-host.ts NEW_DIRECTORY");
if (!["linux-x64", "darwin-arm64"].includes(`${platform}-${arch}`))
  throw new Error("Stage the native host on Linux x64 or macOS arm64.");

const requested = resolve(destination);
const output = join(realpathSync(dirname(requested)), basename(requested));
function checkDestination() {
  if (lstatSync(output, { throwIfNoEntry: false }))
    throw new Error("Choose a new directory under an existing parent.");
}
checkDestination();

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const sourceCommit = git("rev-parse", "--verify", "HEAD");
if (!/^[a-f0-9]{40}$/.test(sourceCommit) || git("status", "--porcelain", "--untracked-files=all"))
  throw new Error("Commit the staging inputs and use a clean checkout.");

const work = mkdtempSync(join(tmpdir(), "tot-blood-stage-"));
try {
  // Compile the exact committed snapshot. Never copy a compiler store, database or provider home.
  const source = execFileSync(
    "git",
    [
      "archive",
      "--format=tar",
      sourceCommit,
      "backend/blood",
      "backend/LICENSE",
      "LICENSE",
      "package.json",
    ],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-xf", "-"], { cwd: work, input: source });
  const { version } = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
  const releaseVersion = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-alpha\.[1-9]\d*)?$/;
  if (typeof version !== "string" || !releaseVersion.test(version))
    throw new Error("Missing or invalid Tot package version.");

  const cwd = join(work, "backend/blood");
  const env = { ...process.env };
  delete env.BLOOD_DB;
  delete env.BLOOD_TARGET;
  delete env.BLOOD_DAEMON;
  const compiler = execFileSync("blood", ["--version"], { cwd, env, encoding: "utf8" });
  if (!/^blood 0\.0\.19\b/.test(compiler)) throw new Error("Blood 0.0.19 is required.");
  const cache = join(root, "backend/blood/.blood/pkgs");
  if (!lstatSync(cache, { throwIfNoEntry: false })?.isDirectory())
    throw new Error("The locked Blood package cache is missing. Prepare backend/blood with blood pkg fetch.");
  mkdirSync(join(cwd, ".blood"));
  cpSync(cache, join(cwd, ".blood/pkgs"), { recursive: true });
  execFileSync("blood", ["pkg", "fetch", "--offline", "--frozen"], { cwd, env, stdio: "inherit" });
  const binary = join(work, "tot-host");
  execFileSync("blood", ["build", "--release", "-o", binary], { cwd, env, stdio: "inherit" });
  const release = {
    product: "Tot",
    version,
    sourceCommit,
    binarySha256: createHash("sha256").update(readFileSync(binary)).digest("hex"),
    sourceDigest: createHash("sha256").update(source).digest("hex"),
    platform,
    arch,
  };

  // Reserve exclusively after compilation. Publish the identity last.
  checkDestination();
  mkdirSync(output, { mode: 0o700 });
  mkdirSync(join(output, "bin"));
  const host = join(output, "bin/tot-host");
  copyFileSync(binary, host, constants.COPYFILE_EXCL);
  chmodSync(host, 0o755);
  copyFileSync(join(work, "LICENSE"), join(output, "LICENSE"), constants.COPYFILE_EXCL);
  copyFileSync(join(work, "backend/LICENSE"), join(output, "backend-LICENSE"), constants.COPYFILE_EXCL);
  copyFileSync(join(cwd, "Blood-NOTICES.txt"), join(output, "Blood-NOTICES.txt"), constants.COPYFILE_EXCL);
  writeFileSync(join(output, "tot-host-release.json"), JSON.stringify(release, null, 2) + "\n", {
    flag: "wx",
  });
  console.log(JSON.stringify({ output, ...release }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
