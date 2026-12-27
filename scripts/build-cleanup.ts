import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  mkdirSync,
  openSync,
  closeSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";

export async function withBuildLock<T>(
  root: string,
  name: string,
  work: () => T | Promise<T>,
): Promise<T> {
  const out = join(root, "out");
  mkdirSync(out, { recursive: true });
  const path = join(out, `.build-${name}.lock`);
  const fd = openSync(path, "wx");
  try {
    writeFileSync(fd, `${process.pid}\n`);
    return await work();
  } finally {
    closeSync(fd);
    rmSync(path);
  }
}

/** Never release a build lock or delete staging files while another build is still running. */
export async function joinBuilds<T>(primary: Promise<T>, companion: Promise<void>): Promise<T> {
  const [first, second] = await Promise.allSettled([primary, companion]);
  if (first.status === "rejected" && second.status === "rejected")
    throw new AggregateError([first.reason, second.reason], "Both build steps failed.");
  if (first.status === "rejected") throw first.reason;
  if (second.status === "rejected") throw second.reason;
  return first.value;
}

export async function withBuildDirectory<T>(
  parent: string,
  prefix: string,
  build: (directory: string) => Promise<T>,
): Promise<T> {
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, prefix));
  try {
    return await build(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export type Publication = {
  repository: "hapwi/tot";
  version: string;
  sourceCommit: string;
  publishedAt: string;
  assets: { name: string; sha256: string }[];
};
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

// Never follow an output-directory symlink into a checkout, installed app or private state.
function outputPath(root: string, path: string) {
  const canonical = realpathSync(root);
  const name = relative(resolve(root), resolve(path));
  if (!name.startsWith(`out${sep}`) || name.split(sep).includes(".."))
    throw new Error("Build cleanup only removes files inside this checkout's out directory.");
  let current = canonical;
  for (const part of name.split(sep)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink())
      throw new Error("Build cleanup refuses symlinked output paths.");
  }
  return current;
}

/** Only the exact build just verified by release:local, never a scan of historical directories. */
export function cleanupBuildCopies(root: string, version: string, sha: string, target: string) {
  const desktop = read(join(root, `out/desktop-artifact-${target}.json`));
  if (
    !["darwin-arm64", "linux-x64"].includes(target) ||
    desktop.version !== version ||
    desktop.sourceCommit !== sha ||
    `${desktop.platform}-${desktop.arch}` !== target
  )
    throw new Error("Build cleanup requires the exact verified desktop build.");
  const path = outputPath(root, desktop.path);
  if (
    relative(join(realpathSync(root), "out/desktop", target), path) !==
      (target === "darwin-arm64" ? "Tot-darwin-arm64" : "Tot-linux-x64")
  )
    throw new Error("Custom build outputs were retained. Cleanup only owns standard package paths.");
  const host = join(path, target === "darwin-arm64" ? "Tot.app/Contents/Resources/app/host" : "resources/app/host");
  const release = read(outputPath(root, join(host, "tot-host-release.json")));
  const binary = outputPath(root, join(host, "bin/tot-host"));
  if (release.product !== "Tot" || release.sourceCommit !== sha || release.version !== version ||
      `${release.platform}-${release.arch}` !== target || !lstatSync(binary).isFile() || hash(binary) !== release.binarySha256)
    throw new Error("Build cleanup requires the exact verified Blood host.");
  rmSync(path, { recursive: true });
  return [path];
}

/** Evidence from program files copied out of the build tree, never just a version preference. */
export function installedRelease(
  root: string,
  version: string,
  sha: string,
  home = homedir(),
  platform = process.platform,
  dataHome = process.env.XDG_DATA_HOME ?? join(home, ".local/share"),
) {
  const host =
    platform === "darwin"
      ? join(home, "Library/Application Support/tot-host/installation.json")
      : join(dataHome, "tot-host/installation.json");
  const includesRelease = (installedVersion: unknown, installedSha: unknown) => {
    if (installedVersion === version && installedSha === sha) return true;
    if (
      typeof installedVersion !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(installedVersion) ||
      typeof installedSha !== "string" ||
      !/^[a-f0-9]{40}$/.test(installedSha)
    )
      return false;
    const current = installedVersion.split(".").map(Number),
      previous = version.split(".").map(Number);
    const difference = current.map((part, i) => part - previous[i]).find((part) => part !== 0);
    if (!difference || difference < 0) return false;
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, installedSha], {
        cwd: root,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };
  const candidates: string[] = [];
  if (existsSync(host)) {
    const receipt = read(host);
    if (
      receipt.product === "Tot" &&
      includesRelease(receipt.version, receipt.sourceCommit) &&
      typeof receipt.root === "string"
    )
      candidates.push(receipt.root);
  }
  if (platform === "darwin") {
    for (const app of [join(home, "Applications/Tot.app"), "/Applications/Tot.app"]) {
      const metadata = join(app, "Contents/Resources/tot-release.json");
      if (!existsSync(metadata) || !existsSync(join(app, "Contents/MacOS/tot"))) continue;
      const desktop = read(metadata);
      if (
        desktop.product === "Tot" &&
        includesRelease(desktop.version, desktop.sourceCommit) &&
        desktop.platform === "darwin" &&
        desktop.arch === "arm64"
      )
        candidates.push(join(app, "Contents/Resources/app/host"));
    }
  }
  for (const candidate of candidates) {
    if (!existsSync(join(candidate, "tot-host-release.json"))) continue;
    const path = realpathSync(candidate);
    const source = realpathSync(root);
    if (path === source || path.startsWith(source + sep)) continue;
    const metadata = read(join(path, "tot-host-release.json"));
    if (metadata.product !== "Tot" || !includesRelease(metadata.version, metadata.sourceCommit))
      continue;
    const binary = join(path, "bin/tot-host");
    if (existsSync(binary) && lstatSync(binary).isFile() && realpathSync(binary) === binary &&
        hash(binary) === metadata.binarySha256)
      return true;
  }
  return false;
}

/** Keep small manifests/receipts and logs; delete only published, byte-identical installer files. */
export function cleanupPublishedInstallers(
  root: string,
  publication: Publication,
  target: string,
  installed: boolean,
) {
  if (!installed) return [];
  if (
    publication.repository !== "hapwi/tot" ||
    !/^\d+\.\d+\.\d+$/.test(publication.version) ||
    !/^[a-f0-9]{40}$/.test(publication.sourceCommit) ||
    !Number.isFinite(Date.parse(publication.publishedAt)) ||
    !["linux-x64", "darwin-arm64"].includes(target)
  )
    throw new Error("Build cleanup requires a verified published stable release.");
  const directory = outputPath(root, join(root, "out/install", target));
  const proofPath = join(directory, `Tot-${publication.version}-${target}.local-build.json`);
  if (!existsSync(proofPath)) return [];
  const proof = read(proofPath);
  if (
    proof.format !== 1 ||
    proof.version !== publication.version ||
    proof.sourceCommit !== publication.sourceCommit ||
    proof.target !== target
  )
    throw new Error("The local build receipt does not match publication.");
  const base = `Tot-${publication.version}-${target}`;
  const names =
    target === "linux-x64"
      ? [`${base}.zip`, `${base}.AppImage`]
      : [`${base}.zip`, `${base}.zip.blockmap`];
  if (target === "darwin-arm64" && proof.assets.some((a: { name: string }) => a.name === `${base}.dmg`))
    names.push(`${base}.dmg`);
  const paths: string[] = [];
  for (const name of names) {
    const path = outputPath(root, join(directory, name));
    const digest = publication.assets.find((asset) => asset.name === name)?.sha256;
    if (
      !digest ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !proof.assets.some(
        (asset: { name: string; sha256: string }) => asset.name === name && asset.sha256 === digest,
      ) ||
      (existsSync(path) && (!lstatSync(path).isFile() || hash(path) !== digest))
    )
      throw new Error(
        "Installer files changed or are missing verified publication digests; retained.",
      );
    if (existsSync(path)) paths.push(path);
  }
  for (const path of paths) rmSync(path);
  return paths;
}
