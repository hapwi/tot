import { execFileSync } from "node:child_process";
import { mkdtemp, readlink, rm, rmdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type MacNotaryConfig = {
  appleApiKey: string;
  appleApiKeyId: string;
  appleApiIssuer: string;
};

const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { stdio: "inherit" });

export function notarize(submission: string, target: string, notary: MacNotaryConfig) {
  run("/usr/bin/xcrun", "notarytool", "submit", submission, "--key", notary.appleApiKey,
    "--key-id", notary.appleApiKeyId, "--issuer", notary.appleApiIssuer, "--wait");
  run("/usr/bin/xcrun", "stapler", "staple", target);
  run("/usr/bin/xcrun", "stapler", "validate", target);
}

// Use the same already signed, stapled app as the updater. The Applications
// shortcut belongs on the disk image only, never in the updater's ZIP.
export async function buildMacDiskImage(bundle: string, image: string, identity: string, notary: MacNotaryConfig, keychain?: string) {
  const stage = await mkdtemp(join(dirname(image), ".tot-dmg-"));
  try {
    run("/usr/bin/ditto", bundle, join(stage, "Tot.app"));
    await symlink("/Applications", join(stage, "Applications"));
    run("/usr/bin/hdiutil", "create", "-ov", "-volname", "Tot", "-fs", "HFS+",
      "-format", "UDZO", "-srcfolder", stage, image);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  run("/usr/bin/codesign", "--timestamp", "--sign", identity,
    ...(keychain ? ["--keychain", keychain] : []), "--identifier", "com.hapwi.tot.dmg", image);
  notarize(image, image, notary);
}

export async function verifyMacDiskImage(image: string, bundle: string) {
  run("/usr/bin/hdiutil", "verify", image);
  run("/usr/bin/codesign", "--verify", "--strict", image);
  run("/usr/bin/xcrun", "stapler", "validate", image);
  run("/usr/sbin/spctl", "--assess", "--type", "open", "--context", "context:primary-signature", image);
  const mount = await mkdtemp(join(tmpdir(), "tot-verify-dmg-"));
  try {
    run("/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image);
    try {
      if (await readlink(join(mount, "Applications")) !== "/Applications")
        throw new Error("Missing Applications shortcut in Tot disk image.");
      const app = join(mount, "Tot.app");
      run("/usr/bin/codesign", "--verify", "--deep", "--strict", app);
      run("/usr/bin/xcrun", "stapler", "validate", app);
      // Match the signed binary and sealed resources without traversing
      // dependency symlinks inside the app.
      for (const file of ["Contents/MacOS/tot", "Contents/_CodeSignature/CodeResources"])
        run("/usr/bin/cmp", join(bundle, file), join(app, file));
    } finally {
      run("/usr/bin/hdiutil", "detach", mount);
    }
  } finally {
    // Never recurse through a mount point, even if detaching failed.
    await rmdir(mount).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}
