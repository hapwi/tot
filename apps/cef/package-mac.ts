import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export const engineBundle = "Tot Browser Engine.app";

export function browserTeam(identity?: string) {
  if (!identity) return "adhoc";
  const team = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(identity)?.[1];
  if (!team) throw new Error("Expected a Developer ID Application identity for the Mac browser.");
  return team;
}

// cef-dll-sys requires Ninja. On machines without it, use a verified copy
// inside this build's scratch directory, never a system-wide installation.
function buildPath(scratch: string, env: NodeJS.ProcessEnv) {
  if (spawnSync("ninja", ["--version"], { env }).status === 0) return env.PATH;
  const zip = join(scratch, "ninja-mac.zip");
  execFileSync("/usr/bin/curl", ["-fsSL", "--retry", "3", "-o", zip,
    "https://github.com/ninja-build/ninja/releases/download/v1.13.1/ninja-mac.zip"]);
  if (createHash("sha256").update(readFileSync(zip)).digest("hex") !==
      "da7797794153629aca5570ef7c813342d0be214ba84632af886856e8f0063dd9")
    throw new Error("Unexpected Ninja binary for the Mac browser build.");
  execFileSync("/usr/bin/unzip", ["-q", zip, "ninja", "-d", scratch]);
  return [scratch, env.PATH].join(":");
}

// Only adapt an archive of the exact engine revision used by the Rust client.
// Never edit a Cargo checkout or use its working tree as build input.
export function packageMacEngine(root: string, scratch: string, cache: string, env: NodeJS.ProcessEnv) {
  const { revision } = JSON.parse(readFileSync(join(root, "vendor/browser-pane/UPSTREAM.json"), "utf8"));
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Invalid browser engine revision.");
  const checkouts = join(env.CARGO_HOME || join(homedir(), ".cargo"), "git/checkouts");
  const checkout = readdirSync(checkouts)
    .filter(name => name.startsWith("opencode-rune-"))
    .map(name => join(checkouts, name, revision.slice(0, 7)))
    .find(dir => {
      try {
        return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() === revision;
      } catch { return false; }
    });
  if (!checkout) throw new Error("Build Rune with its locked browser dependency before packaging the Mac engine.");
  const source = join(scratch, "engine-source");
  const archive = join(scratch, "engine.tar");
  mkdirSync(source);
  execFileSync("git", ["-C", checkout, "archive", "-o", archive, revision, "apps/browser-engine",
    "crates/browser-extensions/src", "crates/browser-pane/src/device.rs", "crates/browser-pane/src/installer.rs",
    "crates/browser-policy", "LICENSE", "THIRD_PARTY_NOTICES.md"]);
  execFileSync("tar", ["-xf", archive, "-C", source]);

  const engine = join(source, "apps/browser-engine");
  const identity = env.TOT_MAC_SIGN_IDENTITY;
  const team = browserTeam(identity);
  execFileSync("git", ["apply", join(root, "apps/cef/mac-engine.patch")], {
    cwd: engine, env: { ...env, GIT_CEILING_DIRECTORIES: source },
  });
  copyFileSync(join(root, "apps/cef/mac_events.rs"), join(engine, "src/mac_events.rs"));
  copyFileSync(join(root, "apps/cef/extension_setup.rs"), join(engine, "src/extensions/rpc/extension_setup.rs"));

  // Upstream validates the pinned CEF archive and builds all five helper apps.
  const zip = join(scratch, "engine.zip");
  execFileSync("bash", [join(engine, "scripts/package-release.sh"), "--arch", "arm64", "--assemble-only", zip], {
    stdio: "inherit", env: { ...env, TOT_MAC_BROWSER_TEAM: team, PATH: buildPath(scratch, env),
      CARGO_TARGET_DIR: join(cache, "target"), CEF_PATH: join(cache, "dist") },
  });
  execFileSync("/usr/bin/ditto", ["-x", "-k", zip, scratch]);
  const app = join(scratch, engineBundle);
  renameSync(join(scratch, "OpenCode Browser Engine.app"), app);
  const resources = join(app, "Contents/Resources");
  const cef = execFileSync(join(app, "Contents/MacOS/opencode-browser-engine"), ["--print-cef-dir"],
    { encoding: "utf8" }).trim();
  copyFileSync(join(source, "LICENSE"), join(resources, "Engine-LICENSE.txt"));
  copyFileSync(join(source, "THIRD_PARTY_NOTICES.md"), join(resources, "THIRD_PARTY_NOTICES.md"));
  copyFileSync(join(cef, "LICENSE.txt"), join(resources, "CEF-LICENSE.txt"));
  copyFileSync(join(cef, "CREDITS.html"), join(resources, "CREDITS.html"));

  const sign = (file: string, executable = false) => {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", identity || "-",
      ...(identity ? ["--options", "runtime", "--timestamp"] : []),
      ...(identity && env.TOT_MAC_SIGN_KEYCHAIN ? ["--keychain", env.TOT_MAC_SIGN_KEYCHAIN] : []),
      ...(executable ? ["--entitlements", join(engine, "entitlements.plist")] : []), file], { stdio: "inherit" });
  };
  const frameworks = join(app, "Contents/Frameworks");
  const framework = join(frameworks, "Chromium Embedded Framework.framework");
  for (const name of readdirSync(framework, { recursive: true, withFileTypes: true })) {
    if (!name.isFile() || name.name === "Chromium Embedded Framework") continue;
    const path = join(name.parentPath, name.name);
    const kind = execFileSync("/usr/bin/file", ["-b", path], { encoding: "utf8" });
    if (kind.includes("Mach-O")) sign(path, kind.includes("executable"));
  }
  sign(framework);
  for (const name of readdirSync(frameworks)) if (name.endsWith(".app")) sign(join(frameworks, name), true);
  sign(app, true);
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
  return app;
}
