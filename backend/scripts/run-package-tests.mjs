// Vitest resolves `--config` from the parent of `--dir`, so a path written
// relative to the package (`../../vite.config.ts`) lands on the companion
// app config one directory higher. Pass the backend config as an absolute path.
//
// The child gets its own HOME and drops inherited descriptors for a running
// Tot host. T3CODE_PORT stays unset so tests that assert the default port
// still see 3773, and nothing in this runner binds that port.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tot-test-home-"));
const configHome = path.join(home, ".config");
const dataHome = path.join(home, ".local", "share");
const cacheHome = path.join(home, ".cache");
const t3Home = path.join(home, "t3code");
for (const directory of [configHome, dataHome, cacheHome, t3Home]) {
  fs.mkdirSync(directory, { recursive: true });
}

const childEnv = { ...process.env };
delete childEnv.T3CODE_PORT;
childEnv.HOME = home;
childEnv.USERPROFILE = home;
childEnv.XDG_CONFIG_HOME = configHome;
childEnv.XDG_DATA_HOME = dataHome;
childEnv.XDG_CACHE_HOME = cacheHome;
childEnv.T3CODE_HOME = t3Home;

const closeHostFds = [
  "set -euo pipefail",
  "shopt -s nullglob",
  "for fdpath in /proc/self/fd/*; do",
  '  fd="${fdpath##*/}"',
  '  if [ "$fd" -le 2 ]; then',
  "    continue",
  "  fi",
  '  target=$(readlink "$fdpath" 2>/dev/null || true)',
  '  case "$target" in',
  "    */.config/t3code*|*/.config/tot*|*/.mount_T3-Code*|*/T3-Code.AppImage*|*/.local/share/t3code*|*/.local/share/tot*)",
  '      eval "exec $fd<&-"',
  "      ;;",
  "  esac",
  "done",
  'exec "$0" "$@"',
].join("\n");

const result = spawnSync(
  "bash",
  [
    "-c",
    closeHostFds,
    "vp",
    "test",
    "run",
    "--config",
    path.join(backendRoot, "vite.config.ts"),
    "--dir",
    process.cwd(),
    ...process.argv.slice(2),
  ],
  { stdio: "inherit", env: childEnv },
);
process.exit(result.status ?? 1);
