import { declaredPackageManager } from "./toolchain-runtime.ts";
import type { Board } from "./workspace.ts";
import type { Store } from "../src/store.ts";
import { readVersion, snapshotRecord } from "./snapshots.ts";
import { assertPreviewInputs, previewStatus, verifyPreviewFiles, updatePreview } from "./preview.ts";
import { previewServices, startPreviewServer, stopPreviewServer } from "./processes.ts";
export type RunCommand = {
  id: string;
  name: string;
  definition: string;
  launch: string;
  origin: string;
  port: number | null;
};
export type ProjectCommandScript = { id: string; name: string; command: string };
const aliasFiles = new Set([".aliases", ".bash_aliases", ".zsh_aliases", "aliases.sh"]);
// A task runner can differ from the dependency manager (for example Vite+ with Bun).
type PackageManifest = {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  packageManager?: unknown;
  scripts?: Record<string, unknown>;
};
function packageManager(pkg: PackageManifest, files: Set<string>) {
  const declared = declaredPackageManager(pkg);
  if (declared) return declared.name;
  const managers = [
    ["bun", ["bun.lock", "bun.lockb"]],
    ["pnpm", ["pnpm-lock.yaml"]],
    ["yarn", ["yarn.lock"]],
    ["npm", ["package-lock.json", "npm-shrinkwrap.json"]],
  ] as const;
  const matches = managers.filter(([, locks]) => locks.some((file) => files.has(file)));
  return matches.length === 1 ? matches[0]![0] : null;
}
export function projectToolchain(pkg: PackageManifest, files: Set<string>) {
  const manager = packageManager(pkg, files);
  const runner = pkg.dependencies?.["vite-plus"] || pkg.devDependencies?.["vite-plus"] ? "vp" : manager;
  return { manager, runner };
}
export function previewCommands(
  store: Store,
  board: Board,
  scripts: readonly ProjectCommandScript[] = [],
) {
  const preview = previewStatus(store, board);
  const snapshot = preview?.current?.snapshot ?? board.initialSnapshot;
  if (!snapshot) return [];
  const manifest = snapshotRecord(store, snapshot);
  const commands: RunCommand[] = [];
  const add = (id: string, name: string, definition: string, origin: string, launch = definition) => {
    if (!name.trim() || !definition.trim() || definition.length > 8192) return;
    const match = definition.match(/(?:^|\s)--port(?:=|\s+)(\d{2,5})(?:\s|$)/);
    commands.push({ id, name, definition, launch, origin, port: match ? Number(match[1]) : /^(?:vite(?:\s+dev)?|vp\s+dev)(?:\s+-|$)/.test(definition.trim()) ? 5173 : null });
  };
  for (const s of scripts) add("project:" + s.id, s.name, s.command, "Project settings");
  for (const f of manifest.files) {
    if (f.path !== "package.json" && !aliasFiles.has(f.path)) continue;
    const v = readVersion(store, f.blob);
    if (!("text" in v) || !v.text) continue;
    if (f.path === "package.json") {
      let pkg;
      try {
        pkg = JSON.parse(v.text);
      } catch {
        continue;
      }
      if (!pkg || typeof pkg !== "object") continue;
      const { runner } = projectToolchain(pkg, new Set(manifest.files.map((file) => file.path)));
      for (const [name, value] of Object.entries(pkg?.scripts ?? {})) {
        if (typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(name))
          add("script:" + name, name, value, f.path, runner ? runner + " run " + name : value);
      }
    } else {
      // Read literal POSIX alias declarations as data. Never source a login profile.
      for (const line of v.text.split("\n")) {
        const match =
          /^\s*alias\s+([a-zA-Z_][a-zA-Z0-9_-]*)=(?:'([^']+)'|"([^"\\$`]+)")\s*(?:#.*)?$/.exec(
            line,
          );
        if (match)
          add("alias:" + f.path + ":" + match[1], match[1]!, (match[2] ?? match[3])!, f.path);
      }
    }
  }
  return commands;
}
export async function previewCommandAction(
  store: Store,
  board: Board,
  source: string,
  scripts: readonly ProjectCommandScript[],
  args: Record<string, unknown>,
) {
  let preview = previewStatus(store, board);
  const commands = previewCommands(store, board, scripts);
  if (args.action === "commands")
    return { folder: preview?.path ?? null, commands, services: preview ? previewServices(preview.path) : [] };
  if (args.action === "stop-command") {
    if (typeof args.command !== "string")
      throw new Error("Choose the exact preview service to stop.");
    if (!preview) throw new Error("No preview service is running.");
    stopPreviewServer(preview.path, args.command.replace(/^npm:/, "script:"));
    return { stopping: args.command };
  }
  if (args.action !== "run-command") throw new Error("Unknown preview command action.");
  if (preview?.pending)
    throw new Error("Recover the interrupted preview before starting a command.");
  const q = typeof args.command === "string" ? args.command.trim() : "";
  const matches = commands.filter((c) => c.id === q.replace(/^npm:/, "script:") || c.name.toLowerCase() === q.toLowerCase());
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? "Choose the command ID from commands to distinguish its definitions."
        : "No verified project command matches. Check Project settings, package.json or an imported literal alias definition.",
    );
  let cmd = matches[0]!;
  if (!preview?.current) {
    updatePreview(store, board, source, {
      revision: board.revision,
      previewVersion: preview?.version ?? 0,
      ...(board.completed?.outcome === "reviewed" ? { whole: true } : {
        ids: board.assignments.filter((a) => a.status === "ready" || a.status === "integrated").map((a) => a.id),
        automatic: true,
      }),
    }, board.owner);
    preview = previewStatus(store, board);
    if (!preview?.current) throw new Error("The combined preview is unavailable.");
    const current = previewCommands(store, board, scripts).find((item) => item.id === cmd.id);
    if (!current || current.definition !== cmd.definition || current.launch !== cmd.launch)
      throw new Error("The command changed in the combined preview. List commands again.");
    cmd = current;
  }
  verifyPreviewFiles(store, preview);
  const files = snapshotRecord(store, preview.current.snapshot).files;
  assertPreviewInputs(files);
  // The sandbox uses only the reviewed manifest, installed local dependencies, an empty HOME
  // and private loopback. Cloud logins, host environment and production networks stay unavailable.
  const port = args.port === undefined ? cmd.port : args.port;
  if (port !== null && typeof port !== "number")
    throw new Error("Choose a numeric development port or null.");
  const service = await startPreviewServer(
    preview.path,
    source,
    cmd.launch,
    port,
    cmd.id,
    board.owner,
  );
  return { service, snapshot: preview.current.snapshot, origin: cmd.origin };
}
