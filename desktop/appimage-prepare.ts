import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";

const md5 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash("md5");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });

const run = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`AppImage unpack exited with ${code}.`)),
    );
  });

/**
 * Unpacks a downloaded AppImage update into the folder its runtime will look in after the restart
 * (`$TMPDIR/appimage_extracted_<md5>`, see appimage-launcher.ts), so the restarted app starts at
 * once instead of unpacking hundreds of megabytes first. The folder is renamed into place only when
 * complete. Best effort: on any failure the restart unpacks as before.
 */
export async function prepareAppImageUpdate(file: string, env: NodeJS.ProcessEnv = process.env) {
  if (!env.APPIMAGE_EXTRACT_AND_RUN || !env.TMPDIR) return false;
  const target = join(env.TMPDIR, `appimage_extracted_${await md5(file)}`);
  try {
    await access(join(target, "AppRun"));
    return true;
  } catch {}
  const work = await mkdtemp(join(env.TMPDIR, "prepare."));
  try {
    await chmod(file, 0o700);
    const { APPIMAGE_EXTRACT_AND_RUN: _, ...unpackEnv } = env;
    await run(file, ["--appimage-extract"], work, unpackEnv);
    await rename(join(work, "squashfs-root"), target);
    return true;
  } catch {
    return false;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
