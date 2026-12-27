import { appImageLauncher, LINUX_DESKTOP_ID } from "../src/desktop-support/appimage-launcher.ts";
import { isRecord } from "../src/shared/json.ts";
import { constants, existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile, rename, chmod, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export async function installDesktop({
  root = resolve(import.meta.dirname, ".."),
  home = homedir(),
  environment = process.env,
  platform = process.platform,
}: {
  root?: string;
  home?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
} = {}) {
  if (platform !== "linux")
    throw new Error(
      "This installer supports Linux x64. On Apple Silicon use scripts/install.sh or copy the prebuilt Tot.app into Applications.",
    );
  const artifact: unknown = JSON.parse(
    await readFile(
      environment.TOT_DESKTOP_ARTIFACT ?? join(root, "out/desktop-artifact.json"),
      "utf8",
    ),
  );
  if (!isRecord(artifact) || typeof artifact.path !== "string")
    throw new Error("The desktop build artifact is incomplete.");
  if (artifact.platform && (artifact.platform !== "linux" || artifact.arch !== "x64"))
    throw new Error("The Linux installer requires a Linux x64 artifact.");
  await access(join(artifact.path, "tot"), constants.X_OK);
  const appImage = typeof artifact.appImage === "string" ? artifact.appImage : null;
  if (appImage) await access(appImage);
  const host = join(artifact.path, "resources/app/host");
  await access(join(host, "bin/tot-host"), constants.X_OK);
  if (["bin/node", "runtime", "scripts/host-install.js", "scripts/host-install.ts"].some(path => existsSync(join(host, path))))
    throw new Error("Unexpected host runtime in this desktop artifact.");
  const release: unknown = JSON.parse(await readFile(join(host, "tot-host-release.json"), "utf8"));
  if (!isRecord(release) || release.product !== "Tot" || release.hostProgram !== "blood-v1")
    throw new Error("The desktop requires a Blood host.");
  const data = environment.XDG_DATA_HOME ?? join(home, ".local/share");
  const base = join(data, LINUX_DESKTOP_ID);
  const suffix = `${Date.now()}-${randomUUID()}`;
  const destination = join(base, `app-${suffix}`);
  const bins = join(home, ".local/bin"),
    applications = join(data, "applications");
  const launcher = join(bins, LINUX_DESKTOP_ID);
  let previous = null;
  try {
    previous = await readFile(launcher, "utf8");
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }
  if (previous && !previous.includes("# Tot managed desktop launcher"))
    throw new Error(
      "An unrelated tot-desktop launcher already exists. Preserve it before installing.",
    );
  const entry = join(applications, `${LINUX_DESKTOP_ID}.desktop`);
  let oldEntry;
  try {
    oldEntry = await readFile(entry, "utf8");
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }
  if (oldEntry && !oldEntry.includes("X-Tot-Managed=true"))
    throw new Error("An unrelated Tot desktop entry already exists.");
  await mkdir(bins, { recursive: true });
  await mkdir(applications, { recursive: true });
  await mkdir(base, { recursive: true });
  if (appImage) {
    await mkdir(join(destination, "resources/app"), { recursive: true });
    await cp(appImage, join(destination, "Tot.AppImage"));
    await chmod(join(destination, "Tot.AppImage"), 0o755);
    await cp(
      join(artifact.path, "resources/app/icon.png"),
      join(destination, "resources/app/icon.png"),
    );
  } else await cp(artifact.path, destination, { recursive: true });
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const staged = `${launcher}.next-${suffix}`;
  await writeFile(
    staged,
    appImage
      ? appImageLauncher(
          join(destination, "Tot.AppImage"),
          join(environment.XDG_CACHE_HOME ?? join(home, ".cache"), "tot-desktop/tmp"),
        )
      : `#!/bin/sh\n# Tot managed desktop launcher\nexec env -u ELECTRON_RUN_AS_NODE ${quote(join(destination, "tot"))} "$@"\n`,
    { mode: 0o755 },
  );
  await chmod(staged, 0o755);
  await rename(staged, launcher);
  const desktopValue = (value: string) =>
    value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replaceAll("`", "\\`")
      .replaceAll("$", "\\$")
      .replaceAll("%", "%%");
  await writeFile(
    `${entry}.next-${suffix}`,
    `[Desktop Entry]\nType=Application\nName=Tot\nComment=Your local developer workbench\nExec="${desktopValue(launcher)}"\nIcon=${join(destination, "resources/app/icon.png")}\nTerminal=false\nCategories=Development;IDE;\nStartupWMClass=${LINUX_DESKTOP_ID}\nX-Tot-Managed=true\n`,
    { mode: 0o644 },
  );
  await rename(`${entry}.next-${suffix}`, entry);
  return {
    destination,
    launcher,
    entry,
    activation:
      "Choose Host on this computer or connect to an existing host in onboarding. Existing services and data are unchanged.",
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv.includes("--help"))
    console.log(`Usage: bun run desktop:install

Install the Linux x64 AppImage or unpacked Rune build for the current user.
Prepare the viewers and desktop artifact with bun run build and bun run desktop:build.
Choose a host in onboarding. Installation leaves existing services and data alone.`);
  else console.log(JSON.stringify(await installDesktop(), null, 2));
}
