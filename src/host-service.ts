import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { homedir } from "node:os";
import { connect } from "node:net";
const exec = promisify(execFile);
const options = { timeout: 15000, maxBuffer: 65536 };
export type TotService = "tot-local.service" | "tot-chat.service";

/**
 * When the desktop app runs Tot's services itself, `TOT_SUPERVISOR` names the directory holding its
 * socket and each service's JSON spec. Every service call below then goes to the app instead of
 * systemd or launchd.
 */
export const SUPERVISOR_SOCKET = "supervisor.sock";
export const supervisorDirectory = (value = process.env.TOT_SUPERVISOR) => value || null;
export type SupervisorSpec = {
  args: string[];
  cwd: string;
  environment: Record<string, string>;
  restart: "on-failure" | "no";
  restartSec: number;
};
export type SupervisorRequest = { action: "start" | "stop" | "status"; unit: string };
export type SupervisorReply =
  | { ok: true; status: "active" | "inactive" }
  | { ok: false; error: string };
export function supervisorSpec(value: unknown): SupervisorSpec {
  const spec = value as Partial<SupervisorSpec>;
  if (
    !spec ||
    !Array.isArray(spec.args) ||
    !spec.args.length ||
    !spec.args.every((arg) => typeof arg === "string") ||
    !spec.args[0].startsWith("/") ||
    typeof spec.cwd !== "string" ||
    !spec.cwd.startsWith("/") ||
    !spec.environment ||
    typeof spec.environment !== "object" ||
    !Object.values(spec.environment).every((item) => typeof item === "string") ||
    (spec.restart !== "on-failure" && spec.restart !== "no") ||
    typeof spec.restartSec !== "number" ||
    !(spec.restartSec >= 0)
  )
    throw new Error("The Tot service spec is invalid.");
  return spec as SupervisorSpec;
}
/** The spec text a supervised service is installed from; its hash is the unit identity. */
export const supervisorSpecText = (spec: SupervisorSpec) => JSON.stringify(spec, null, 2) + "\n";
async function supervise(directory: string, request: SupervisorRequest, timeout = 60000) {
  return new Promise<"active" | "inactive">((resolve, reject) => {
    const socket = connect(join(directory, SUPERVISOR_SOCKET));
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("The Tot app did not answer its service request."));
    }, timeout);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timer);
      socket.end();
      const reply = JSON.parse(buffer.slice(0, newline)) as SupervisorReply;
      if (reply.ok) resolve(reply.status);
      else reject(new Error(reply.error));
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(
        Object.assign(new Error("The Tot app that runs this service is not running."), {
          cause: error,
        }),
      );
    });
  });
}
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
export const serviceFile = (
  unit: TotService,
  platform = process.platform,
  home = homedir(),
  supervisor = supervisorDirectory(),
) =>
  supervisor
    ? join(supervisor, `${serviceName(unit)}.json`)
    : platform === "darwin"
      ? join(home, "Library/LaunchAgents", `${serviceLabel(unit)}.plist`)
      : join(
          process.env.XDG_CONFIG_HOME ?? join(home, ".config"),
          "systemd/user",
          serviceName(unit),
        );
const target = (unit: TotService) => `gui/${process.getuid!()}/${serviceLabel(unit)}`;
export async function serviceStatus(unit: TotService, supervisor = supervisorDirectory()) {
  if (supervisor) return supervise(supervisor, { action: "status", unit: serviceName(unit) });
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
export async function serviceStoppedAfterInterrupt(
  unit: TotService,
  supervisor = supervisorDirectory(),
) {
  if (process.platform === "darwin" || supervisor) return false;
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
export async function serviceStart(unit: TotService, supervisor = supervisorDirectory()) {
  if (supervisor) {
    await supervise(supervisor, { action: "start", unit: serviceName(unit) });
    return;
  }
  if (process.platform !== "darwin") {
    await exec("systemctl", ["--user", "start", serviceName(unit)], options);
    return;
  }
  if ((await serviceStatus(unit, null)) === "active") return;
  try {
    await exec("launchctl", ["print", target(unit)], options);
  } catch {
    await exec("launchctl", ["bootstrap", `gui/${process.getuid!()}`, serviceFile(unit)], options);
  }
  if ((await serviceStatus(unit, null)) !== "active")
    await exec("launchctl", ["kickstart", target(unit)], options);
}
export async function serviceStop(unit: TotService, supervisor = supervisorDirectory()) {
  if (supervisor) {
    await supervise(supervisor, { action: "stop", unit: serviceName(unit) });
    return;
  }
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
export async function serviceReload(supervisor = supervisorDirectory()) {
  if (process.platform !== "darwin" && !supervisor)
    await exec("systemctl", ["--user", "daemon-reload"], options);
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
