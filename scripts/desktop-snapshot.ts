import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export function signSnapshot(payload: unknown, privateKey: string, pinnedKey: string) {
  const key = createPrivateKey(privateKey);
  const publicKey = createPublicKey(key).export({ format: "jwk" });
  if (publicKey.crv !== "Ed25519" || publicKey.x !== pinnedKey)
    throw new Error("The snapshot signer does not match Tot's pinned Ed25519 public key.");
  const bytes = Buffer.from(JSON.stringify(payload));
  return {
    payload: bytes.toString("base64"),
    signature: sign(null, bytes, key).toString("base64"),
  };
}

async function asset(path: string) {
  const { size } = await stat(path);
  if (!size || size > 1024 ** 3) throw new Error("Snapshot file size is outside updater limits.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name: basename(path), size, sha256: hash.digest("hex") };
}

async function assembleSnapshot(target: string, directory: string) {
  const root = resolve(import.meta.dirname, "..");
  const { verifyReleaseAssets } = await import("./release-verify.ts");
  const verified = await verifyReleaseAssets({ root, target });
  // Never create a signed descriptor for an artifact that hasn't passed isolated startup.
  execFileSync(process.execPath, [join(root, "scripts/release-smoke.ts"), target], {
    cwd: root,
    stdio: "inherit",
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "TOT_SNAPSHOT_SIGNING_KEY"),
    ),
  });
  const descriptor = JSON.parse(
    await readFile(join(root, `out/desktop-artifact-${target}.json`), "utf8"),
  );
  const manifest = JSON.parse(await readFile(descriptor.manifestPath, "utf8"));
  if (manifest.channel !== "snapshot" || !/^\d+\.\d+\.\d+$/.test(verified.version))
    throw new Error("Latest staging requires a verified main snapshot with a stable base version.");
  const assets = {
    manifest: await asset(descriptor.manifestPath),
    archive: await asset(descriptor.archive),
    ...(target === "linux-x64" ? { appImage: await asset(descriptor.appImage) } : {}),
  };
  if (
    assets.archive.sha256 !== manifest.sha256 ||
    (assets.appImage && assets.appImage.sha256 !== manifest.appImageSha256)
  )
    throw new Error("Snapshot artifact bytes changed after verification.");
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    schemaVersion: 1,
    channel: "snapshot",
    sourceRepository: "hapwi/tot",
    sourceBranch: "main",
    sourceCommit: verified.sourceCommit,
    version: verified.version,
    sequence: manifest.sequence,
    target,
    issuedAt: now,
    expiresAt: now + 7 * 86400,
    assets,
  };
  const signed = signSnapshot(
    payload,
    process.env.TOT_SNAPSHOT_SIGNING_KEY ?? "",
    process.env.TOT_SNAPSHOT_PUBLIC_KEY ?? "",
  );
  const storage = join(directory, "snapshots", `${payload.sequence}-${payload.sourceCommit}`);
  await mkdir(storage, { recursive: true });
  for (const path of [descriptor.manifestPath, descriptor.archive, descriptor.appImage].filter(
    Boolean,
  ))
    await copyFile(path, join(storage, basename(path)), constants.COPYFILE_EXCL);
  await writeFile(join(directory, `latest-${target}.json`), JSON.stringify(signed) + "\n", {
    flag: "wx",
  });
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)
  await assembleSnapshot(process.argv[2], process.argv[3]);
