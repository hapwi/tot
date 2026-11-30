import type { Board } from "./workspace.ts";
import type { Store } from "../src/store.ts";
import { readVersion, snapshotRecord } from "./snapshots.ts";
import { previewStatus, verifyPreviewFiles } from "./preview.ts";
import { previewServices, startPreviewServer, stopPreviewServer } from "./processes.ts";
export type RunCommand = {
  id: string;
  name: string;
  definition: string;
  origin: string;
  port: number | null;
};
export type ProjectCommandScript = { id: string; name: string; command: string };
const aliasFiles = new Set([".aliases", ".bash_aliases", ".zsh_aliases", "aliases.sh"]);
export function previewCommands(
  store: Store,
  board: Board,
  scripts: readonly ProjectCommandScript[] = [],
) {
  const preview = previewStatus(store, board);
  if (!preview?.current) return [];
  const manifest = snapshotRecord(store, preview.current.snapshot);
  const commands: RunCommand[] = [];
  const add = (id: string, name: string, definition: string, origin: string) => {
    if (!name.trim() || !definition.trim() || definition.length > 8192) return;
    const match = definition.match(/(?:^|\s)--port(?:=|\s+)(\d{2,5})(?:\s|$)/);
    commands.push({ id, name, definition, origin, port: match ? Number(match[1]) : null });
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
      for (const [name, value] of Object.entries(pkg?.scripts ?? {})) {
        if (typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(name))
          add("npm:" + name, name, value, f.path);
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
  const preview = previewStatus(store, board);
  if (!preview?.current || preview.pending)
    throw new Error("Create or recover the combined workspace preview first.");
  const commands = previewCommands(store, board, scripts);
  if (args.action === "commands")
    return { folder: preview.path, commands, services: previewServices(preview.path) };
  if (args.action === "stop-command") {
    if (typeof args.command !== "string")
      throw new Error("Choose the exact preview service to stop.");
    stopPreviewServer(preview.path, args.command);
    return { stopping: args.command };
  }
  if (args.action !== "run-command") throw new Error("Unknown preview command action.");
  const q = typeof args.command === "string" ? args.command.trim() : "";
  const matches = commands.filter((c) => c.id === q || c.name.toLowerCase() === q.toLowerCase());
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? "Choose the command ID from commands to distinguish its definitions."
        : "No verified project command matches. Check Project settings, package.json or an imported literal alias definition.",
    );
  const cmd = matches[0]!;
  verifyPreviewFiles(store, preview);
  const files = snapshotRecord(store, preview.current.snapshot).files;
  if (
    files.some((f) =>
      f.path
        .split("/")
        .some(
          (n) =>
            (/^\.env(?:\..+)?$/.test(n) && !/(?:\.example|\.sample|\.template)$/.test(n)) ||
            [".npmrc", ".netrc"].includes(n),
        ),
    )
  )
    throw new Error(
      "The preview includes local credential or environment configuration. Use a development snapshot with safe inputs before running commands.",
    );
  // The sandbox uses only the reviewed manifest, installed local dependencies, an empty HOME
  // and private loopback. Cloud logins, host environment and production networks stay unavailable.
  const port = args.port === undefined ? cmd.port : args.port;
  if (port !== null && typeof port !== "number")
    throw new Error("Choose a numeric development port or null.");
  const service = await startPreviewServer(
    preview.path,
    source,
    cmd.id.startsWith("npm:") ? "npm run " + cmd.name : cmd.definition,
    port,
    cmd.id,
  );
  return { service, snapshot: preview.current.snapshot, origin: cmd.origin };
}
