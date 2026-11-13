import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { homedir } from "node:os";
const exec = promisify(execFile);
const options = { timeout: 15000, maxBuffer: 65536 };
export type TotService = "tot-local.service" | "tot-chat.service";
/** TOT_INSTANCE=dev runs a development Tot beside the installed one, with its own service names. */
export function totInstance(value = process.env.TOT_INSTANCE) {
  if (!value) return "";
  if (!/^[a-z0-9]{1,16}$/.test(value))
    throw new Error("TOT_INSTANCE must be 1-16 lowercase letters or digits.");
  return value;
}
export const serviceName = (unit: string, instance = totInstance()) =>
  instance ? unit.replace(/^tot-/, `tot-${instance}-`) : unit;
export const serviceLabel = (unit: TotService, instance = totInstance()) =>
  `${unit === "tot-local.service" ? "com.hapwi.tot-host" : "com.hapwi.tot-chat"}${instance ? `.${instance}` : ""}`;
export const serviceFile = (unit: TotService, platform = process.platform, home = homedir()) =>
  platform === "darwin"
    ? join(home, "Library/LaunchAgents", `${serviceLabel(unit)}.plist`)
    : join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "systemd/user", serviceName(unit));
const target = (unit: TotService) => `gui/${process.getuid!()}/${serviceLabel(unit)}`;
export async function serviceStatus(unit: TotService) {
  if (process.platform !== "darwin")
    return (
      await exec(
        "systemctl",
        ["--user", "show", serviceName(unit), "-p", "ActiveState", "--value"],
        options,
      )
    ).stdout.trim();
  try {
    const text = (await exec("launchctl", ["print", target(unit)], options)).stdout;
    return /\bstate = running\b/.test(text) ? "active" : "inactive";
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      [3, 113].includes(Number(error.code))
    )
      return "inactive";
    throw new Error("The logged-in macOS service manager is unavailable.");
  }
}
// Some Linux launchers propagate SIGINT as exit 130 after a requested stop.
// Only accept that specific stopped state, never a running or differently failed service.
export async function serviceStoppedAfterInterrupt(unit: TotService) {
  if (process.platform === "darwin") return false;
  const output = (
    await exec(
      "systemctl",
      [
        "--user",
        "show",
        serviceName(unit),
        "-p",
        "ActiveState",
        "-p",
        "MainPID",
        "-p",
        "Result",
        "-p",
        "ExecMainCode",
        "-p",
        "ExecMainStatus",
      ],
      options,
    )
  ).stdout;
  const fields = Object.fromEntries(
    output
      .trim()
      .split("\n")
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
  return (
    fields.ActiveState === "failed" &&
    fields.MainPID === "0" &&
    fields.Result === "exit-code" &&
    fields.ExecMainCode === "1" &&
    fields.ExecMainStatus === "130"
  );
}
export async function serviceStart(unit: TotService) {
  if (process.platform !== "darwin") {
    await exec("systemctl", ["--user", "start", serviceName(unit)], options);
    return;
  }
  if ((await serviceStatus(unit)) === "active") return;
  try {
    await exec("launchctl", ["print", target(unit)], options);
  } catch {
    await exec("launchctl", ["bootstrap", `gui/${process.getuid!()}`, serviceFile(unit)], options);
  }
  if ((await serviceStatus(unit)) !== "active")
    await exec("launchctl", ["kickstart", target(unit)], options);
}
export async function serviceStop(unit: TotService) {
  if (process.platform !== "darwin") {
    try {
      await exec("systemctl", ["--user", "stop", serviceName(unit)], options);
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || Number(error.code) !== 5)
        throw error;
    }
    return;
  }
  try {
    await exec("launchctl", ["print", target(unit)], options);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      [3, 113].includes(Number(error.code))
    )
      return;
    throw error;
  }
  await exec("launchctl", ["bootout", target(unit)], options);
}
export async function serviceReload() {
  if (process.platform !== "darwin") await exec("systemctl", ["--user", "daemon-reload"], options);
}
const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
export function launchAgent(input: {
  unit: TotService;
  args: string[];
  cwd: string;
  environment: Record<string, string>;
  log: string;
}) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<!-- Tot owned service v1 -->\n<plist version="1.0"><dict><key>Label</key><string>${serviceLabel(input.unit)}</string><key>ProgramArguments</key><array>${input.args.map((value) => `<string>${xml(value)}</string>`).join("")}</array><key>WorkingDirectory</key><string>${xml(input.cwd)}</string><key>EnvironmentVariables</key><dict>${Object.entries(
    input.environment,
  )
    .map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`)
    .join(
      "",
    )}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>StandardOutPath</key><string>${xml(input.log)}</string><key>StandardErrorPath</key><string>${xml(input.log)}</string></dict></plist>\n`;
}
