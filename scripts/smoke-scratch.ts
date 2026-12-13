import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

function groupExists(child: ChildProcess) {
  if (!child.pid) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ESRCH") return false;
    // A denied probe cannot confirm exit. Keep polling without releasing the scratch.
    if (code === "EPERM") return true;
    throw error;
  }
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals) {
  // After the leader exits, observe but don't signal an unverified process group.
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

type Start = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export async function withSmokeScratch(run: (directory: string, start: Start) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "tot-release-smoke-"));
  console.error(`Release smoke scratch: ${directory}`);
  const original = await lstat(directory);
  const children: ChildProcess[] = [];
  let cancelled: "SIGINT" | "SIGTERM" | undefined;
  const start: Start = (command, args, options) => {
    if (cancelled) throw new Error("Release smoke cancelled.");
    const child = spawn(command, args, { ...options, detached: true });
    children.push(child);
    if (child.pid === undefined) {
      child.on("error", () => {});
      throw new Error(`Could not start packaged smoke command: ${command}`);
    }
    return child;
  };
  const stop = async () => {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      for (const child of children) signalChild(child, signal);
      const deadline = Date.now() + 5000;
      while (children.some(groupExists)) {
        if (Date.now() >= deadline) break;
        await setTimeout(50);
      }
      if (!children.some(groupExists)) return true;
    }
    return false;
  };
  let stopping: ReturnType<typeof stop> | undefined;
  const cancel = (signal: "SIGINT" | "SIGTERM") => {
    cancelled ??= signal;
    stopping ??= stop();
    // The finally clause will report the error without an unhandled rejection in the interim.
    void stopping.catch(() => {});
  };
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  const cleanup = async () => {
    try {
      if (await (stopping ?? stop())) {
        const current = await lstat(directory);
        if (current.dev !== original.dev || current.ino !== original.ino || !current.isDirectory())
          throw new Error("the scratch path was replaced");
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } else {
        throw new Error("an owned smoke process group is still present");
      }
    } catch (error) {
      console.error(`Release smoke scratch retained at ${directory}: ${String(error)}`);
      throw error;
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      if (cancelled) process.exitCode = cancelled === "SIGINT" ? 130 : 143;
    }
  };
  try {
    await run(directory, start);
  } catch (error) {
    if (!cancelled) throw error;
  } finally {
    await cleanup();
  }
}
