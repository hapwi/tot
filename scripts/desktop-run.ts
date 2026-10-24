import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stageDesktopSource } from "./source-build.ts";
import { stageDesktopClient } from "./desktop-client.ts";

const root = resolve(import.meta.dirname, "..");
const stages = join(root, "out/desktop-source");
await mkdir(stages, { recursive: true });
const directory = await mkdtemp(join(stages, "development-"));
await stageDesktopSource(join(root, "desktop"), directory);
if (!process.env.TOT_DESKTOP_DEV_URL) await stageDesktopClient(root, directory);
const executable = join(
  root,
  "node_modules/electron/dist",
  (await readFile(join(root, "node_modules/electron/path.txt"), "utf8")).trim(),
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [directory], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
