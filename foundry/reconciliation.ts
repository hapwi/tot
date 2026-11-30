import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../src/store.ts";
import {
  chunkSize, projectPath, readTextVersion, readVersion, saveBytes, type ProjectSnapshot,
} from "./snapshots.ts";

type Entry = ProjectSnapshot["files"][number];
const same = (a?: Entry, b?: Entry) => a?.blob === b?.blob && a?.mode === b?.mode;
const mergeLimit = 2 * 1024 * 1024;

function mergeText(store: Store, base: Entry, current: Entry, reviewed: Entry) {
  const texts = [current, base, reviewed].map((file) => readTextVersion(store, file.blob, mergeLimit));
  if (texts.some((text) => text === null)) return null;
  const working = mkdtempSync(join(store.directory, "project-merge-"));
  try {
    const names = ["current", "base", "reviewed"];
    texts.forEach((text, i) =>
      writeFileSync(join(working, names[i]!), text!, { flag: "wx", mode: 0o600 }),
    );
    try {
      const result = execFileSync("git", ["merge-file", "--stdout", "--", ...names], {
        cwd: working, env: { PATH: process.env.PATH }, timeout: 5000,
        maxBuffer: 3 * mergeLimit, stdio: ["ignore", "pipe", "pipe"],
      });
      return saveBytes(store, result);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (typeof status === "number" && status > 0 && status <= 127) return null;
      throw new Error("Could not compare the reviewed file with the new base: " + current.path);
    }
  } finally {
    rmSync(working, { recursive: true, force: true });
  }
}

function resolutionText(store: Store, path: string, current: Entry | undefined, value: object) {
  const { text, find, replace } = value as { text?: unknown; find?: unknown; replace?: unknown };
  if (typeof text === "string") {
    if (Buffer.byteLength(text) > chunkSize || text.includes("\0"))
      throw new Error("Supply text of at most 192 KiB to resolve " + path);
    return text;
  }
  if (typeof find !== "string" || !find || typeof replace !== "string" ||
      Buffer.byteLength(find) + Buffer.byteLength(replace) > chunkSize ||
      find.includes("\0") || replace.includes("\0"))
    throw new Error("Supply replacement text or a small find and replace for " + path);
  const original = current && readTextVersion(store, current.blob, mergeLimit);
  const at = original?.indexOf(find) ?? -1;
  if (original == null || at < 0 || original.indexOf(find, at + 1) >= 0)
    throw new Error("Match exactly one passage in the current version of " + path);
  return original.slice(0, at) + replace + original.slice(at + find.length);
}

/** Starts from the remote tree and applies only the exact reviewed delta. */
export function reconcileFiles(
  store: Store,
  oldBase: Entry[],
  oldReview: Entry[],
  newBase: Entry[],
  resolutionInput: unknown,
  detailInput: unknown,
) {
  if (resolutionInput !== undefined &&
      (!resolutionInput || typeof resolutionInput !== "object" || Array.isArray(resolutionInput)))
    throw new Error("Supply resolutions keyed by exact conflicted path.");
  const resolutions = new Map(Object.entries(resolutionInput ?? {}));
  const detail = detailInput === undefined ? undefined : projectPath(detailInput);
  const original = new Map(oldBase.map((file) => [file.path, file]));
  const proposed = new Map(oldReview.map((file) => [file.path, file]));
  const files = new Map(newBase.map((file) => [file.path, file]));
  const conflicts: { path: string; base?: unknown; current?: unknown; reviewed?: unknown }[] = [];
  for (const path of new Set([...original.keys(), ...proposed.keys()])) {
    const base = original.get(path), current = files.get(path), reviewed = proposed.get(path);
    if (same(base, reviewed) || same(current, reviewed)) continue;
    let next: Entry | undefined;
    if (same(base, current)) next = reviewed;
    else {
      const mode = current?.mode === base?.mode ? reviewed?.mode :
        reviewed?.mode === base?.mode || reviewed?.mode === current?.mode ? current?.mode : undefined;
      const blob = base && current && reviewed && mode !== undefined
        ? current.blob === base.blob ? reviewed.blob :
          reviewed.blob === base.blob || reviewed.blob === current.blob ? current.blob :
          mergeText(store, base, current, reviewed)
        : null;
      if (blob && mode !== undefined) next = { path, blob, mode };
      else if (resolutions.has(path)) {
        const resolution = resolutions.get(path);
        resolutions.delete(path);
        if (resolution === "take-current") next = current;
        else if (resolution === "take-reviewed") next = reviewed;
        else if (resolution && typeof resolution === "object") {
          const content = Buffer.from(resolutionText(store, path, current, resolution));
          next = { path, blob: saveBytes(store, content), mode: mode ?? current?.mode ?? reviewed?.mode ?? 0o644 };
        } else throw new Error("Choose take-current, take-reviewed or a text edit for " + path);
      } else {
        conflicts.push({
          path,
          ...(detail === path && {
            base: readVersion(store, base?.blob ?? null),
            current: readVersion(store, current?.blob ?? null),
            reviewed: readVersion(store, reviewed?.blob ?? null),
          }),
        });
        continue;
      }
    }
    if (next) files.set(path, next);
    else files.delete(path);
  }
  if (resolutions.size)
    throw new Error("Only resolve paths with an actual publication conflict: " + resolutions.keys().next().value);
  return { files: [...files.values()], conflicts };
}
