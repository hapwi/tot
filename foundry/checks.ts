import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Store } from "../src/store.ts";
import { holdDerivedCopy } from "./derived-copies.ts";
import { previewStatus } from "./preview.ts";
import {
  CHECK_MODULE_OVERLAY_COMMAND,
  resolveCheckDependencyModules,
  sandboxToolchainArgs,
} from "./toolchain-runtime.ts";
import { sharedProjectWork, teamSummary } from "./workspace.ts";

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
  if (!("path" in copy) || !copy.path || !("snapshot" in copy) || typeof copy.snapshot !== "string")
    throw new Error("Select a managed snapshot.");
  const controller = new AbortController();
  const release = holdDerivedCopy(copy.path, controller);
  try {
    const system = ["/usr", "/bin", "/sbin", "/lib", "/lib64"]
      .filter(existsSync)
      .flatMap((dir) => ["--ro-bind", realpathSync(dir), dir]);
    const workspace = typeof args.workspace === "string" ? args.workspace : actor.checkout;
    const board = teamSummary(store, actor.environmentId, workspace);
    const preview = board ? previewStatus(store, board) : null;
    const previewRoot =
      preview?.path && existsSync(preview.path) && realpathSync(preview.path) === preview.path
        ? preview.path
        : null;
    const dependencies = resolveCheckDependencyModules(copy.path, [previewRoot, actor.root], {
      publicationEvidence: args.group !== undefined,
    });
    const dependencyMounts = dependencies
      ? (mkdirSync(join(copy.path, "node_modules")),
        ["--tmpfs", "/project/node_modules", "--ro-bind", dependencies, "/runtime/node_modules"])
      : [];
    const toolchain = sandboxToolchainArgs(copy.path, {
      hasProjectModules: Boolean(dependencies),
      command,
    });
    const shellArgs = dependencies
      ? ["/bin/sh", "-c", CHECK_MODULE_OVERLAY_COMMAND, "sh", command]
      : ["/bin/sh", "-c", command];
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
        ...toolchain.mountArgs,
        "--bind",
        copy.path,
        "/project",
        ...dependencyMounts,
        "--chdir",
        "/project",
        ...toolchain.envArgs,
        "--",
        ...shellArgs,
      ],
      {
        signal: controller.signal,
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
    release();
  }
}
