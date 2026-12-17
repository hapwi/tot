import { isRecord } from "../src/shared/json.ts";
import { execFile } from "node:child_process";
import { promisify, parseEnv } from "node:util";
import { randomUUID } from "node:crypto";
import {
  access,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { serviceOrigin } from "../src/desktop-support/guards.ts";
import { documentViewerEntries } from "./client-build-source.ts";

const execute = promisify(execFile);
const unit = "tot-local.service";
const marker = "# Tot managed user service v1";
const settings = [
  "TOT_PORT",
  "TOT_DATA_DIR",
  "TOT_PUBLIC_ORIGIN",
  "TOT_ALLOWED_ORIGINS",
  "TOT_T3_PUBLIC_ENDPOINT",
  "XDG_DATA_HOME",
  "NODE_ENV",
  "NODE_OPTIONS",
];
const options = { timeout: 10000, maxBuffer: 65536 };
const quote = (value: string, argument = false) => {
  if (
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error("Service configuration contains an unsupported control character.");
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", () => (argument ? "$$" : "$"))}"`;
};
async function optionalFile(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return null;
    throw error;
  }
}
async function processInfo(pid: string | number) {
  const [command, environment, cwd] = await Promise.all([
    readFile(`/proc/${pid}/cmdline`, "utf8"),
    readFile(`/proc/${pid}/environ`, "utf8"),
    readlink(`/proc/${pid}/cwd`),
  ]);
  return {
    argv: command.split("\0").filter(Boolean),
    cwd,
    environment: Object.fromEntries(
      environment
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const index = entry.indexOf("=");
          return [entry.slice(0, index), entry.slice(index + 1)];
        }),
    ),
  };
}
function effective(
  environment: NodeJS.ProcessEnv,
  file: NodeJS.ProcessEnv,
  root: string,
  home: string,
) {
  const config = {
    ...file,
    ...Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== undefined)),
  };
  const port = Number(config.TOT_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("TOT_PORT must select a fixed local service port.");
  return {
    ...Object.fromEntries(
      settings
        .filter((key) => !["TOT_PORT", "TOT_DATA_DIR", "XDG_DATA_HOME"].includes(key))
        .map((key) => [key, config[key] ?? ""]),
    ),
    port,
    data: resolve(
      root,
      config.TOT_DATA_DIR ?? join(config.XDG_DATA_HOME ?? join(home, ".local/share"), "tot"),
    ),
  };
}

export interface DesktopServiceOptions {
  root: string;
  home: string;
  environment?: NodeJS.ProcessEnv;
  node?: string;
  run?: (
    command: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number; env?: NodeJS.ProcessEnv },
  ) => Promise<{ stdout: string; stderr?: string }>;
  readProcess?: (
    pid: string | number,
  ) => Promise<{ argv: string[]; cwd: string; environment: NodeJS.ProcessEnv }>;
  platform?: NodeJS.Platform;
}
export async function prepareDesktopService({
  root,
  home,
  environment = process.env,
  node = process.execPath,
  run = execute,
  readProcess = processInfo,
  platform = process.platform,
}: DesktopServiceOptions) {
  if (platform !== "linux")
    throw new Error("The supported desktop installer requires Linux and a systemd user manager.");
  root = await realpath(root);
  if (/[\s\\]$/.test(root))
    throw new Error(
      "The checkout path must not end with whitespace or a backslash. Interior spaces are supported.",
    );
  if (
    ![home, node, environment.XDG_CONFIG_HOME ?? home, environment.XDG_DATA_HOME ?? home].every(
      isAbsolute,
    )
  )
    throw new Error("Desktop installation requires absolute home, Node and XDG paths.");
  try {
    await access(node, constants.X_OK);
    await Promise.all(
      [
        "src/server.ts",
        ...documentViewerEntries.map((name) => join("dist", name)),
        "vendor/hapstack/SOURCE.json",
        "vendor/hapstack/skills/hap-mode/SKILL.md",
      ].map((path) => access(join(root, path), constants.R_OK)),
    );
  } catch {
    throw new Error(
      "Keep the complete Tot checkout, its bundled Hapstack files, a built set of document viewers, and an executable Node 24+ runtime available. Run vp run build before desktop install. No dependencies were installed.",
    );
  }
  let version;
  try {
    version = (await run(node, ["--version"], options)).stdout.trim();
  } catch {
    throw new Error("The selected Node runtime could not be executed. Node 24+ is required.");
  }
  if (!/^v(?:2[4-9]|[3-9]\d|\d{3,})\./.test(version))
    throw new Error("Node 24+ is required by the Tot service.");
  const envFile = join(root, ".env.local");
  const file = parseEnv((await optionalFile(envFile)) ?? "");
  const config = effective(environment, file, root, home);
  const origin = serviceOrigin(
    environment.TOT_DESKTOP_SERVICE ?? `http://127.0.0.1:${config.port}`,
  );
  if (
    new URL(origin).protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(new URL(origin).hostname) ||
    Number(new URL(origin).port || 80) !== config.port
  )
    throw new Error(
      "TOT_DESKTOP_SERVICE must match this checkout service port on 127.0.0.1 or localhost. The service binds IPv4 loopback; no listener configuration was changed.",
    );
  const configHome = environment.XDG_CONFIG_HOME ?? join(home, ".config");
  const unitPath = join(configHome, "systemd/user", unit);
  const assigned = ["HOME", "PATH", ...settings.filter((key) => environment[key] !== undefined)];
  let servicePath = environment.PATH ?? "/usr/local/bin:/usr/bin:/bin";
  const existing = await optionalFile(unitPath);
  if (existing?.startsWith(`${marker}\n`)) {
    const savedPath = existing.match(/^Environment="PATH=((?:[^"\\]|\\.)*)"$/m);
    if (savedPath) servicePath = savedPath[1].replace(/\\(["\\])/g, "$1").replaceAll("%%", "%");
  }
  async function checkFile() {
    let stat;
    try {
      stat = await lstat(unitPath);
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return null;
      throw error;
    }
    if (!stat.isFile() || stat.uid !== process.getuid?.())
      throw new Error(
        "An unrelated or customized tot-local.service already exists. It was preserved. Reuse its existing configuration or resolve the service ownership explicitly before installing.",
      );
    const installed = await readFile(unitPath, "utf8");
    if (installed === text) return "current";
    if (installed === legacyText) return "legacy";
    throw new Error(
      "An unrelated or customized tot-local.service already exists. It was preserved. Reuse its existing configuration or resolve the service ownership explicitly before installing.",
    );
  }
  let shown;
  try {
    shown = (
      await run(
        "systemctl",
        [
          "--user",
          "show",
          unit,
          "--property=LoadState,Transient,FragmentPath,DropInPaths,MainPID,WorkingDirectory",
        ],
        options,
      )
    ).stdout;
  } catch (error) {
    if (
      isRecord(error) &&
      typeof error.stdout === "string" &&
      error.stdout.includes("LoadState=not-found")
    )
      shown = error.stdout;
    else
      throw new Error(
        "The systemd user manager is unavailable. Install from the logged-in Linux user session; no system-wide service or login setting was changed.",
      );
  }
  const state = Object.fromEntries(
    shown
      .trim()
      .split("\n")
      .map((line: string) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
  if (!["loaded", "not-found"].includes(state.LoadState) || state.DropInPaths)
    throw new Error(
      "An existing masked, invalid or customized tot-local.service was preserved. Resolve its unit or drop-in ownership before installing.",
    );
  let lookup;
  try {
    lookup = (
      await run("systemd-analyze", ["--user", "unit-paths"], {
        ...options,
        env: { ...process.env, ...environment, HOME: home },
      })
    ).stdout
      .trim()
      .split("\n");
  } catch {
    throw new Error(
      "Could not inspect systemd user unit lookup paths. No service configuration was installed.",
    );
  }
  for (const directory of new Set([join(configHome, "systemd/user"), ...lookup])) {
    for (const dropIn of [`${unit}.d`, "tot-.service.d", "service.d"]) {
      let entries;
      try {
        entries = await readdir(join(directory, dropIn));
      } catch (error) {
        if (isRecord(error) && error.code === "ENOENT") continue;
        throw error;
      }
      if (entries.some((name) => name.endsWith(".conf")))
        throw new Error(
          "Existing user-service drop-ins were preserved. Resolve their applicability to tot-local.service before installing.",
        );
    }
  }
  if (state.LoadState === "loaded" && state.FragmentPath !== unitPath) {
    if (
      state.Transient !== "yes" ||
      !/^\d+$/.test(state.MainPID) ||
      Number(state.MainPID) < 1 ||
      state.WorkingDirectory !== root
    )
      throw new Error(
        "An existing tot-local.service belongs to another installation or custom configuration. It was preserved.",
      );
    let live;
    try {
      live = await readProcess(state.MainPID);
    } catch {
      throw new Error(
        "The existing transient service could not be verified. It was preserved; retry when its running process can be inspected.",
      );
    }
    const [executable, envArgument, server, ...extra] = live.argv;
    const envPrefix = "--env-file-if-exists=";
    const sameCommand =
      extra.length === 0 &&
      live.cwd === root &&
      executable &&
      (await realpath(executable)) === (await realpath(node)) &&
      envArgument?.startsWith(envPrefix) &&
      resolve(root, envArgument.slice(envPrefix.length)) === envFile &&
      resolve(root, server ?? "") === join(root, "src/server.ts");
    if (
      !sameCommand ||
      JSON.stringify(effective(live.environment, file, root, home)) !== JSON.stringify(config) ||
      (live.environment.HOME && live.environment.HOME !== home)
    )
      throw new Error(
        "The existing transient service has different runtime, environment or data settings. It was preserved. Run the installer with its existing configuration instead of replacing it.",
      );
    servicePath = live.environment.PATH ?? servicePath;
  }
  const values: NodeJS.ProcessEnv = { ...environment, HOME: home, PATH: servicePath };
  const text = `${marker}\n[Unit]\nDescription=Tot local companion service\n\n[Service]\nType=simple\nWorkingDirectory=${root.replaceAll("%", "%%")}\n${assigned.map((key) => `Environment=${quote(`${key}=${values[key]}`)}`).join("\n")}\nUnsetEnvironment=${settings.filter((key) => environment[key] === undefined).join(" ")}\nExecStart=${[node, `--env-file-if-exists=${envFile}`, join(root, "src/server.ts")].map((value, index) => quote(value, index > 0)).join(" ")}\nRestart=on-failure\nRestartSec=2\nUMask=0077\n`;
  const legacyText = text.replace(quote(join(root, "src/server.ts"), true), () =>
    quote(join(root, "src/server.js"), true),
  );
  await checkFile();
  return {
    origin,
    unitPath,
    envFile,
    root,
    node,
    dataDir: config.data,
    async apply() {
      await mkdir(join(configHome, "systemd/user"), { recursive: true });
      const installed = await checkFile();
      let migratedUnitBackup: string | null = null;
      if (installed === "legacy") {
        const staged = `${unitPath}.next-${randomUUID()}`;
        try {
          await writeFile(staged, text, { mode: 0o600, flag: "wx" });
          if ((await checkFile()) === "legacy") {
            const backup = `${unitPath}.backup-${randomUUID()}`;
            await writeFile(backup, legacyText, { mode: 0o600, flag: "wx" });
            if ((await checkFile()) === "legacy") {
              await rename(staged, unitPath);
              migratedUnitBackup = backup;
            }
          }
        } finally {
          await rm(staged, { force: true });
        }
      } else if (!installed) {
        const staged = `${unitPath}.next-${randomUUID()}`;
        try {
          await writeFile(staged, text, { mode: 0o600, flag: "wx" });
          try {
            await link(staged, unitPath);
          } catch (error) {
            if (!isRecord(error) || error.code !== "EEXIST") throw error;
            await checkFile();
          }
        } finally {
          await rm(staged, { force: true });
        }
      }
      try {
        await run("systemctl", ["--user", "daemon-reload"], options);
      } catch {
        throw new Error(
          "The durable Tot unit is prepared, but systemctl --user daemon-reload failed. Retry desktop install from the user session. The running service was not stopped or restarted.",
        );
      }
      return {
        unit,
        unitPath,
        envFile,
        root,
        node,
        service: origin,
        migratedUnitBackup,
        activation: "On desktop open; installer does not start or restart the service.",
      };
    },
  };
}
