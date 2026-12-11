import { constants } from "node:fs";
import { chmod, copyFile, stat } from "node:fs/promises";
import { DatabaseSync, backup } from "node:sqlite";

/** A stopped, checkpointed database can be cloned; live writers or journals need SQLite backup. */
export async function snapshotDatabase(source: string, destination: string, stopped = false) {
  // A server that exits without closing its database leaves committed pages in the WAL. Fold
  // them into the main file first, so a multi-gigabyte database is cloned in an instant instead
  // of copied page by page while the update waits.
  if (stopped) checkpoint(source);
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    // Keep SQLite's read lock while copying, so a competing start cannot checkpoint
    // or rewrite the main file underneath the snapshot.
    db.exec("BEGIN");
    db.prepare("SELECT name FROM sqlite_schema LIMIT 1").get();
    const journalSizes = await Promise.all(
      ["-wal", "-journal"].map(async (suffix) => {
        try {
          return (await stat(source + suffix)).size;
        } catch (error) {
          if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
            return 0;
          throw error;
        }
      }),
    );
    if (stopped && journalSizes.every((size) => size === 0)) {
      // Copy-on-write where supported; ordinary copying elsewhere. A stopped, checkpointed
      // database needs no page-by-page SQLite backup, regardless of its history size.
      await copyFile(source, destination, constants.COPYFILE_FICLONE);
    } else {
      await backup(db, destination);
    }
  } finally {
    db.close();
  }
  await chmod(destination, 0o600);
}

function checkpoint(source: string) {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(source);
    // Busy readers leave the WAL in place, and the snapshot then falls back to SQLite backup.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    // An unopenable or read-only database is snapshotted as it is.
  } finally {
    db?.close();
  }
}
