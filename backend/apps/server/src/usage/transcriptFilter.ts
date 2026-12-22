// @effect-diagnostics nodeBuiltinImport:off - only the bundled binary receives the open descriptor.
import { spawn } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";

const MiB = 1024 * 1024;
export const LARGE_TRANSCRIPT_BYTES = 32 * MiB;
let active = 0;

// Only prefilter cold, complete snapshots. Bound the number of child processes and
// the output held before committing any state. Dense files use the streaming parser.
export async function filterTranscript(
  handle: FileHandle,
  marker: string,
  executable: string,
): Promise<{ lines: Buffer; size: number } | undefined> {
  if (active >= 2) return;
  active++;
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < LARGE_TRANSCRIPT_BYTES || before.size > 128 * MiB) return;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, before.size - 1);
    if (last[0] !== 10) return;
    const args = ["--no-config", "-a", "-F", "-e", marker, "-"];
    const child = spawn(executable, args, {
      stdio: [handle.fd, "pipe", "ignore"],
      env: { LC_ALL: "C" },
      timeout: 5000,
      killSignal: "SIGKILL",
    });
    const lines = await new Promise<Buffer | undefined>((resolve) => {
      const chunks: Buffer[] = [];
      let length = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 4 * MiB) child.kill("SIGKILL");
        else chunks.push(chunk);
      });
      child.stdout.on("error", () => {
        child.kill("SIGKILL");
        resolve(undefined);
      });
      child.on("error", () => resolve(undefined));
      child.on("close", code => {
        if (length > 4 * MiB || (length ? code !== 0 : code !== 1)) return resolve(undefined);
        resolve(Buffer.concat(chunks));
      });
    });
    if (!lines || (lines.length && lines.at(-1) !== 10)) return;
    const after = await handle.stat();
    if (before.size !== after.size || before.ctimeMs !== after.ctimeMs) return;
    return { lines, size: before.size };
  } catch {
    return;
  } finally {
    active--;
  }
}

export const bundledBgrep = process.env.TOT_BUNDLED_BLOOD === "1"
  ? join(dirname(process.execPath), "blood", "bgrep")
  : undefined;
