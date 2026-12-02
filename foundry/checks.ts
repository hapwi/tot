import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import type { Store } from "../src/store.ts";
import { holdDerivedCopy } from "./derived-copies.ts";
import { sharedProjectWork } from "./workspace.ts";

const execute = promisify(execFile);

type LockedPackage = {
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  optional?: boolean;
};

function packageGraph(lock: string): Record<string, LockedPackage> | null {
  if (!lstatSync(lock, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const packages = JSON.parse(readFileSync(lock, "utf8"))?.packages;
    if (!packages || typeof packages !== "object" || Array.isArray(packages)) return null;
    // Root metadata includes the app version. Only the installed package graph must match.
    delete packages[""];
    return packages;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function dependencyMount(source: string, snapshot: string): string[] {
  const modules = join(source, "node_modules");
  const target = join(snapshot, "node_modules");
  if (!lstatSync(modules, { throwIfNoEntry: false })?.isDirectory() ||
      lstatSync(target, { throwIfNoEntry: false })) return [];
  const reviewed = packageGraph(join(snapshot, "package-lock.json"));
  if (!reviewed || !isDeepStrictEqual(reviewed, packageGraph(join(source, "package-lock.json")))) return [];

  const installed = packageGraph(join(modules, ".package-lock.json"));
  if (!installed ||
      Object.entries(reviewed).some(([path, pkg]) => !pkg.optional && !installed[path]) ||
      Object.entries(installed).some(([path, pkg]) => {
        const expected = reviewed[path];
        return !expected || pkg.version !== expected.version || pkg.resolved !== expected.resolved ||
          pkg.integrity !== expected.integrity || pkg.link !== expected.link;
      })) return [];
  mkdirSync(target);
  return ["--ro-bind", modules, "/project/node_modules"];
}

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
    const dependencies = dependencyMount(actor.root, copy.path);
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
        ...dependencies,
        "--chdir",
        "/project",
        "--setenv",
        "HOME",
        "/tmp",
        "--setenv",
        "PATH",
        dependencies.length ? "/project/node_modules/.bin:/tools:/usr/bin:/bin" : "/tools:/usr/bin:/bin",
        "--",
        "/bin/sh",
        "-c",
        command,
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
