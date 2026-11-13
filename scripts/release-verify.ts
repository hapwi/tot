import { releaseFeedName } from "../desktop/release-version.ts";
import { assertReleaseSource } from "./release-source.ts";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const target = process.argv[2];
if (!["linux-x64", "darwin-arm64"].includes(target))
  throw new Error("Choose a supported release target.");
const root = resolve(import.meta.dirname, "..");
const artifact = JSON.parse(
  await readFile(join(root, `out/desktop-artifact-${target}.json`), "utf8"),
);
const manifest = JSON.parse(await readFile(artifact.manifestPath, "utf8"));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const version = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
const tagged =
  process.env.GITHUB_REF === `refs/tags/v${version}` ||
  !!process.env.TOT_RELEASE_TAG ||
  !!process.env.TOT_LOCAL_RELEASE_TAG;
if (tagged) assertReleaseSource(`v${version}`, manifest.sourceCommit);
if (
  manifest.version !== version ||
  manifest.sourceCommit !== (process.env.TOT_LOCAL_RELEASE_COMMIT ?? process.env.GITHUB_SHA) ||
  (tagged
    ? manifest.sourceTag !== `v${version}` || manifest.channel !== "release"
    : manifest.channel !== "validation")
)
  throw new Error("The packaged release identity does not match the source.");
if (hash(await readFile(artifact.archive)) !== manifest.sha256)
  throw new Error("Archive checksum failed.");
if (
  target === "darwin-arm64" &&
  (manifest.blockmap !== `${basename(artifact.archive)}.blockmap` ||
    hash(await readFile(`${artifact.archive}.blockmap`)) !== manifest.blockmapSha256 ||
    createHash("sha512")
      .update(await readFile(artifact.archive))
      .digest("base64") !== manifest.archiveSha512)
)
  throw new Error("Mac differential metadata does not match the archive.");
execFileSync("unzip", ["-tq", artifact.archive], { stdio: "inherit" });
const [platform, arch] = target.split("-");
const bundle =
  platform === "darwin"
    ? "Tot.app/Contents/Resources/tot-release.json"
    : "Tot-linux-x64/tot-release.json";
const identity = JSON.parse(
  execFileSync("unzip", ["-p", artifact.archive, bundle], { encoding: "utf8" }),
);
if (
  identity.version !== version ||
  identity.platform !== platform ||
  identity.arch !== arch ||
  identity.sourceCommit !== manifest.sourceCommit
)
  throw new Error("The installed app identity disagrees with its release manifest.");
const hostPath =
  platform === "darwin"
    ? "Tot.app/Contents/Resources/app/host/tot-host-release.json"
    : "Tot-linux-x64/resources/app/host/tot-host-release.json";
const host = JSON.parse(
  execFileSync("unzip", ["-p", artifact.archive, hostPath], { encoding: "utf8" }),
);
if (
  host.version !== version ||
  host.sourceCommit !== manifest.sourceCommit ||
  host.platform !== platform ||
  host.arch !== arch
)
  throw new Error("The clean host bundle does not match its app release.");
if (target === "linux-x64") {
  if (
    !artifact.appImage ||
    basename(artifact.appImage) !== manifest.appImage ||
    hash(await readFile(artifact.appImage)) !== manifest.appImageSha256
  )
    throw new Error("AppImage checksum failed.");
  const feed = await readFile(
    join(root, "out/install/linux-x64", releaseFeedName(version)),
    "utf8",
  );
  if (!feed.includes(`version: ${version}\n`) || !feed.includes(manifest.appImage))
    throw new Error("The Linux updater feed does not match this release.");
}
if (target === "darwin-arm64") {
  const extracted = await mkdtemp(join(tmpdir(), "tot-mac-release-verify-"));
  try {
    // Match the updater's extraction and verification, not just the build directory.
    execFileSync("/usr/bin/ditto", ["-x", "-k", artifact.archive, extracted]);
    execFileSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", join(extracted, "Tot.app")],
      { stdio: "inherit" },
    );
    // Electron's updater cannot download into a Mac app without this file.
    const updateConfig = await readFile(
      join(extracted, "Tot.app/Contents/Resources/app-update.yml"),
      "utf8",
    ).catch(() => "");
    if (!updateConfig.includes("updaterCacheDirName: tot-desktop-updater"))
      throw new Error("The Mac app is missing its updater configuration (app-update.yml).");
  } finally {
    await rm(extracted, { recursive: true, force: true });
  }
}
console.log(`Verified ${target} release ${version} at ${manifest.sourceCommit}.`);
