import { releaseFeedName } from "../desktop/release-version.ts";
import { build } from "electron-builder";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { resolve, join, basename } from "node:path";
import { createHash } from "node:crypto";

// The ZIP remains supported; Linux also gets an AppImage for in-app updates.
const root = resolve(import.meta.dirname, "..");
const artifact = JSON.parse(
  await readFile(join(root, "out/desktop-artifact-linux-x64.json"), "utf8"),
);
if (process.platform !== "linux" || artifact.platform !== "linux" || artifact.arch !== "x64")
  throw new Error("Build the Linux desktop package first.");
const output = join(root, "out/install/linux-x64");
await build({
  projectDir: join(root, "desktop"),
  prepackaged: artifact.path,
  linux: ["AppImage"],
  x64: true,
  publish: "never",
  config: {
    appId: "com.hapwi.tot",
    productName: "Tot",
    executableName: "tot",
    electronVersion: artifact.electron,
    directories: { output, buildResources: join(root, "desktop") },
    artifactName: "Tot-${version}-linux-x64.${ext}",
    linux: { category: "Development", icon: join(artifact.path, "resources/app/icon.png") },
    publish: [
      {
        provider: "generic",
        url: "https://tot.invalid/",
        channel: artifact.version.includes("-alpha.") ? "alpha" : "latest",
      },
    ],
  },
});
const appImage = join(output, `Tot-${artifact.version}-linux-x64.AppImage`);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const bytes = await readFile(appImage);
const blockMapSize = bytes.readUInt32BE(bytes.length - 4);
if (blockMapSize < 1 || blockMapSize >= bytes.length - 4)
  throw new Error("The AppImage is missing its differential update block map.");
// Produce a relative, exact-version feed, with electron-updater's required SHA-512.
const name = basename(appImage);
await writeFile(
  join(output, releaseFeedName(artifact.version)),
  `version: ${artifact.version}\nfiles:\n  - url: ${name}\n    sha512: ${createHash("sha512").update(bytes).digest("base64")}\n    size: ${bytes.length}\n    blockMapSize: ${blockMapSize}\npath: ${name}\nsha512: ${createHash("sha512").update(bytes).digest("base64")}\nreleaseDate: '${new Date().toISOString()}'\n`,
);
const manifest = JSON.parse(await readFile(artifact.manifestPath, "utf8"));
manifest.appImage = name;
manifest.appImageSha256 = sha256(bytes);
await writeFile(artifact.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
await writeFile(
  artifact.checksumPath,
  `${artifact.sha256}  ${basename(artifact.archive)}\n${sha256(await readFile(artifact.manifestPath))}  ${basename(artifact.manifestPath)}\n`,
);
artifact.appImage = appImage;
await writeFile(join(root, "out/desktop-artifact.json"), JSON.stringify(artifact, null, 2) + "\n");
await writeFile(
  join(root, "out/desktop-artifact-linux-x64.json"),
  JSON.stringify(artifact, null, 2) + "\n",
);
await mkdir(join(root, "out/release"), { recursive: true });
await copyFile(join(root, "scripts/install.sh"), join(root, "out/release/install.sh"));
console.log(
  JSON.stringify({ appImage, version: artifact.version, sha256: manifest.appImageSha256 }),
);
