import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "./json.ts";

export interface HeldBuildSource {
  changes: string;
  files: Record<string, string>;
}

// These are documentation and retained pre-migration runtime assets, never build inputs.
const heldPaths = new Map([
  [" M README.md", "README.md"],
  ["?? public/push-worker.js", "public/push-worker.js"],
  ["?? src/theme-init.js", "src/theme-init.js"],
]);
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const digestPattern = /^[a-f0-9]{64}$/;

function pathsFor(changes: string) {
  const lines = changes.split("\n");
  if (!changes || lines.some((line) => !heldPaths.has(line))) return null;
  return lines.map((line) => heldPaths.get(line)!);
}

export function parseHeldBuildSource(value: unknown): HeldBuildSource {
  if (!isRecord(value) || typeof value.changes !== "string" || !isRecord(value.files))
    throw new Error("The held build-source record is incomplete.");
  const paths = pathsFor(value.changes);
  const entries = Object.entries(value.files);
  const expectedPaths = new Set(paths ?? []);
  if (
    !paths ||
    entries.length !== paths.length ||
    entries.some(([path]) => !expectedPaths.has(path))
  )
    throw new Error("Only the held README and retained runtime assets may be recorded.");
  const files = Object.fromEntries(
    entries.map(([path, digest]): [string, string] => {
      if (typeof digest !== "string" || !digestPattern.test(digest))
        throw new Error("A held build-source fingerprint is invalid.");
      return [path, digest];
    }),
  );
  return { changes: value.changes, files };
}

export function heldBuildSourceSha256(source: HeldBuildSource) {
  return sha(
    JSON.stringify({
      changes: source.changes,
      files: Object.fromEntries(
        Object.entries(source.files).sort(([a], [b]) => a.localeCompare(b)),
      ),
    }),
  );
}

export async function recordHeldBuildSource(
  root: string,
  changes: string,
): Promise<HeldBuildSource | null> {
  const paths = pathsFor(changes);
  if (!paths) return null;
  const entries = await Promise.all(
    paths.map(async (path): Promise<[string, string]> => [
      path,
      sha(await readFile(join(root, path))),
    ]),
  );
  return { changes, files: Object.fromEntries(entries) };
}

export async function verifyHeldBuildSource(
  root: string,
  source: HeldBuildSource | undefined | null,
  approval: string | undefined,
  changes: string,
) {
  if (
    !source ||
    !approval ||
    !digestPattern.test(approval) ||
    heldBuildSourceSha256(source) !== approval
  )
    return false;
  const current = await recordHeldBuildSource(root, changes);
  return current !== null && heldBuildSourceSha256(current) === approval;
}
