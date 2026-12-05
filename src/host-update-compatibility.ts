import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Migration = [id: number, name: string];

export function migrationManifestFromSource(source: string): Migration[] {
  const body = source.match(/export const migrationEntries = \[\n([\s\S]*?)\n\] as const;/)?.[1];
  if (!body) throw new Error("Missing Tot Chat migration registry.");
  const migrations = body.split("\n").flatMap((line): Migration[] => {
    if (/^\s*(?:\/\/.*)?$/.test(line)) return [];
    const entry = line.match(/^\s*\[(\d+), "([A-Za-z0-9]+)", Migration\d+\],$/);
    if (!entry) throw new Error("Unrecognized Tot Chat migration registry entry.");
    return [[Number(entry[1]), entry[2]]];
  });
  if (!isManifest(migrations)) throw new Error("Invalid Tot Chat migration registry.");
  return migrations;
}

function isManifest(value: unknown): value is Migration[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 512 &&
    value.every((entry, index) =>
      Array.isArray(entry) && entry.length === 2 && Number.isSafeInteger(entry[0]) &&
      entry[0] > (index === 0 ? 0 : value[index - 1][0]) && typeof entry[1] === "string");
}

const guidance = "Keep using Latest, or back up this host and recover a compatible pre-Latest copy separately.";

export function stableHostMigrationBlocker(
  manifestPath: string | URL,
  sourceCommit: string | null,
  runtime: { baseDir: string; sourceCommit: string } | null,
): string | null {
  if (!sourceCommit || !runtime || runtime.sourceCommit !== sourceCommit)
    return `The running Tot Chat build could not be verified. ${guidance}`;
  return stableMigrationBlocker(manifestPath, join(runtime.baseDir, "userdata/statev2.sqlite"));
}

export function stableMigrationBlocker(manifestPath: string | URL, databasePath: string): string | null {
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!isManifest(manifest)) throw new Error("Missing packaged migration registry.");
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000");
      const rows = db.prepare(
        "SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id LIMIT 513",
      ).all();
      if (rows.length === 0) throw new Error("Missing applied migrations.");
      const mismatch = rows.find(({ migration_id, name }, index) =>
        manifest[index]?.[0] !== migration_id || manifest[index]?.[1] !== name);
      return mismatch
        ? `The host database has migration ${Number(mismatch.migration_id)} that this build cannot verify. ${guidance}`
        : null;
    } finally {
      db.close();
    }
  } catch {
    return `Tot could not verify the host database migration history. ${guidance}`;
  }
}
