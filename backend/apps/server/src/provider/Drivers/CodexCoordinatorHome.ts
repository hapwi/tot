import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * The only entries of the user's Codex home Tot's coordinator uses: the login, and the rollout
 * folders that let an existing Tot conversation resume. Everything else (global AGENTS.md,
 * config.toml, skills, plugins, rules, hooks, prompts, memories) belongs to the user's own coding
 * setup and is never loaded into Tot.
 */
const LINKED_ENTRIES = ["auth.json", "sessions", "archived_sessions"] as const;
const LINKED_DIRECTORIES = new Set(["sessions", "archived_sessions"]);

function resolveSharedHome(configured: string | undefined): string {
  const value = configured?.trim();
  if (!value) return path.join(os.homedir(), ".codex");
  return path.resolve(value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value);
}

/**
 * Gives Tot's coordinator its own CODEX_HOME so it runs as its own harness. Codex has no switch for
 * its global instruction file, config or extensions, so isolation is by home directory. Project
 * threads keep the user's Codex home unchanged.
 *
 * Codex writes auth.json through the link. If an older Codex replaced the link with a refreshed
 * file instead, that newer login is moved back to the user's home before relinking, so a rotated
 * token is never lost.
 */
export function prepareCodexCoordinatorHome(input: {
  readonly coordinatorHome: string;
  readonly sharedHome: string | undefined;
}): string {
  const shared = resolveSharedHome(input.sharedHome);
  const home = path.resolve(input.coordinatorHome);
  if (home === shared) throw new Error("Tot's coordinator Codex home must differ from the user's.");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const directory of LINKED_DIRECTORIES)
    fs.mkdirSync(path.join(shared, directory), { recursive: true });

  for (const name of LINKED_ENTRIES) {
    const local = path.join(home, name);
    const target = path.join(shared, name);
    const stat = fs.lstatSync(local, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      if (fs.readlinkSync(local) === target) continue;
      fs.rmSync(local, { force: true });
    } else if (stat && name === "auth.json") {
      const sharedStat = fs.statSync(target, { throwIfNoEntry: false });
      if (!sharedStat || stat.mtimeMs > sharedStat.mtimeMs) {
        const staged = `${target}.tot-${process.pid}`;
        fs.copyFileSync(local, staged);
        fs.chmodSync(staged, 0o600);
        fs.renameSync(staged, target);
      }
      fs.rmSync(local, { force: true });
    } else if (stat) {
      // A local folder Codex made before the link existed keeps its rollouts; leave it in place.
      continue;
    }
    if (name === "auth.json" && !fs.existsSync(target)) continue;
    fs.symlinkSync(target, local);
  }
  return home;
}
