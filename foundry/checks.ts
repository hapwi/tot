import { execFile } from "node:child_process";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import type { Store } from "../src/store.ts";
import { sharedProjectWork } from "./workspace.ts";

const execute = promisify(execFile);

export async function checkProjectSnapshot(
  store: Store,
  actor: Parameters<typeof sharedProjectWork>[1],
  args: Record<string, unknown>,
) {
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap"))
    throw new Error(
      "Isolated command checks require Linux with bubblewrap. Materialize the snapshot for independent review.",
    );
  const command = args.command;
  if (typeof command !== "string" || !command.trim() || command.length > 8192)
    throw new Error("Supply a check command of up to 8192 characters.");
  const copy = sharedProjectWork(store, actor, { ...args, action: "materialize" });
  if (!("path" in copy) || !("snapshot" in copy) || !copy.path)
    throw new Error("Select a managed snapshot.");
  try {
    const system = ["/usr", "/bin", "/sbin", "/lib", "/lib64"]
      .filter(existsSync)
      .flatMap((dir) => ["--ro-bind", realpathSync(dir), dir]);
    const { stdout, stderr } = await execute(
      "/usr/bin/bwrap",
      [
        "--die-with-parent",
        "--new-session",
        "--unshare-all",
        "--clearenv",
        ...system,
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--ro-bind",
        process.execPath,
        "/tools/node",
        "--bind",
        copy.path,
        "/project",
        "--chdir",
        "/project",
        "--setenv",
        "HOME",
        "/tmp",
        "--setenv",
        "PATH",
        "/tools:/usr/bin:/bin",
        "--",
        "/bin/sh",
        "-c",
        command,
      ],
      {
        timeout: 60000,
        killSignal: "SIGKILL",
        maxBuffer: 128 * 1024,
        env: { PATH: "/usr/bin:/bin" },
      },
    );
    return { snapshot: copy.snapshot, command, passed: true, exitCode: 0, stdout, stderr };
  } catch (cause) {
    const error = cause as {
      code?: number | string;
      signal?: string;
      stdout?: string;
      stderr?: string;
    };
    return {
      snapshot: copy.snapshot,
      command,
      passed: false,
      exitCode: error.code ?? null,
      signal: error.signal ?? null,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  } finally {
    rmSync(copy.path, { recursive: true, force: true });
  }
}
