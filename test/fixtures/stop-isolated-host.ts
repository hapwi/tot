import type { ChildProcess } from "node:child_process";
import { once } from "node:events";

/** Reap disposable hosts promptly after allowing their normal shutdown to start. */
export async function stopIsolatedHost(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 250);
  deadline.unref();
  try {
    await exited;
  } finally {
    clearTimeout(deadline);
  }
}
