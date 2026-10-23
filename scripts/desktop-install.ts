import { appImageLauncher } from "../src/shared/appimage-launcher.ts";
import { isRecord } from "../src/shared/json.ts";
import type { DesktopServiceOptions } from "./desktop-service.ts";
import { cp, mkdir, readFile, writeFile, rename, chmod, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { prepareDesktopService } from "./desktop-service.ts";

export async function installDesktop({
  root = resolve(import.meta.dirname, ".."),
  home = homedir(),
  environment = process.env,
  node = process.execPath,
  run,
  readProcess,
  platform = process.platform,
}: Partial<DesktopServiceOptions> = {}) {
  if (platform !== "linux")
    throw new Error(
      "This installer provisions the Linux service. On Apple Silicon use scripts/install.sh or copy the prebuilt Tot.app into Applications.",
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
  await access(join(artifact.path, "tot"));
  const appImage = typeof artifact.appImage === "string" ? artifact.appImage : null;
  if (appImage) await access(appImage);
  const data = environment.XDG_DATA_HOME ?? join(home, ".local/share");
  const base = join(data, "tot-desktop");
  const suffix = `${Date.now()}-${randomUUID()}`;
  const destination = join(base, `app-${suffix}`);
  const bins = join(home, ".local/bin"),
    applications = join(data, "applications");
  const launcher = join(bins, "tot-desktop");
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
  const entry = join(applications, "tot-desktop.desktop");
  let oldEntry;
  try {
    oldEntry = await readFile(entry, "utf8");
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }
  if (oldEntry && !oldEntry.includes("X-Tot-Managed=true"))
    throw new Error("An unrelated Tot desktop entry already exists.");
  const service = appImage
    ? null
    : await prepareDesktopService({
        root,
        home,
        environment,
        node,
        run,
        readProcess,
        platform,
      });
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
  const provisioned = service
    ? await service.apply()
    : {
        activation:
          "Client installed only. Choose Host on this computer or connect to an existing host in onboarding. Existing services and data are unchanged.",
      };
  if (previous) await writeFile(`${launcher}.backup-${suffix}`, previous, { mode: 0o700 });
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const staged = `${launcher}.next-${suffix}`;
  await writeFile(
    staged,
    appImage
      ? appImageLauncher(
          join(destination, "Tot.AppImage"),
          join(environment.XDG_CACHE_HOME ?? join(home, ".cache"), "tot-desktop/tmp"),
        )
      : `#!/bin/sh\n# Tot managed desktop launcher\nexec env -u ELECTRON_RUN_AS_NODE TOT_DESKTOP_SERVICE="\${TOT_DESKTOP_SERVICE:-${service!.origin}}" ${quote(join(destination, "tot"))} "$@"\n`,
    { mode: 0o755 },
  );
  await chmod(staged, 0o755);
  await rename(staged, launcher);
  if (oldEntry) await writeFile(`${entry}.backup-${suffix}`, oldEntry, { mode: 0o600 });
  const desktopValue = (value: string) =>
    value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replaceAll("`", "\\`")
      .replaceAll("$", "\\$")
      .replaceAll("%", "%%");
  await writeFile(
    `${entry}.next-${suffix}`,
    `[Desktop Entry]\nType=Application\nName=Tot\nComment=Your local developer workbench\nExec="${desktopValue(launcher)}"\nIcon=${join(destination, "resources/app/icon.png")}\nTerminal=false\nCategories=Development;IDE;\nStartupWMClass=tot-desktop\nX-Tot-Managed=true\n`,
    { mode: 0o644 },
  );
  await rename(`${entry}.next-${suffix}`, entry);
  return {
    destination,
    launcher,
    entry,
    service: service?.origin ?? null,
    serviceInstallation: provisioned,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv.includes("--help"))
    console.log(`Usage: npm run desktop:install

Supported install: Linux x64 with a logged-in systemd user manager and Node 24+.
Keep this complete checkout and its selected Node executable available after installation.
Prepare the frontend and desktop artifact with npm run build and npm run desktop:build.
This command installs the shell and a durable per-user tot-local.service, without starting,
restarting or enabling it at login. Opening Tot starts that same service after reboot.
The Tot backend owns its coordinator provider session. Configure its pinned existing CLI
and supported user profile in Tot settings. Normal T3 remains the separate worker environment.
No provider CLI, sudo, system-wide unit or provider credentials are installed. Exact model
selection, worker event pairing and acknowledged safe handoff remain separate setup steps.
The service references this checkout's .env.local without copying its contents.
Existing data and explicitly supplied Tot/XDG/Node environment overrides are retained.
TOT_DESKTOP_SERVICE may select an exact localhost or 127.0.0.1 origin on TOT_PORT.
Existing custom or mismatched units and drop-ins are preserved and block installation.
This is a checkout-and-runtime installation, not a self-contained standalone binary.`);
  else console.log(JSON.stringify(await installDesktop(), null, 2));
}
