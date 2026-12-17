import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { signSnapshot } from "./desktop-snapshot.ts";
import { mainSequence } from "./snapshot-identity.ts";

export const SNAPSHOT_HISTORY_ENTRIES_PER_PAGE = 6;
const perPage = SNAPSHOT_HISTORY_ENTRIES_PER_PAGE;
export const MAX_SNAPSHOT_HISTORY_PAGES = 4;
export const MAX_SNAPSHOT_HISTORY_BYTES = 64 * 1024;
const commitPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
export type SnapshotIdentity = { sourceCommit: string; sequence: number; issuedAt: number };
export type SnapshotHistoryEntry = SnapshotIdentity & { notes: string[]; shortened: boolean };

function validIdentity(entry: SnapshotIdentity) {
  return entry != null && typeof entry.sourceCommit === "string" && commitPattern.test(entry.sourceCommit) &&
    Number.isSafeInteger(entry.sequence) && entry.sequence > 0 &&
    Number.isSafeInteger(entry.issuedAt) && entry.issuedAt > 0;
}

export function verifiedHistoryIdentity(
  envelope: Buffer, target: string, pinnedKey: string,
): SnapshotIdentity {
  const { payload, signature } = JSON.parse(envelope.toString());
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pinnedKey }, format: "jwk" });
  const bytes = Buffer.from(payload, "base64");
  if (!verify(null, bytes, key, Buffer.from(signature, "base64"))) throw new Error("Unverified snapshot descriptor.");
  const snapshot = JSON.parse(bytes.toString());
  if (snapshot.schemaVersion !== 1 || snapshot.channel !== "snapshot" || snapshot.target !== target
    || snapshot.sourceRepository !== "hapwi/tot" || snapshot.sourceBranch !== "main"
    || !/^[a-f0-9]{40}$/.test(snapshot.sourceCommit) || !Number.isSafeInteger(snapshot.sequence)
    || snapshot.sequence < 1 || !Number.isSafeInteger(snapshot.issuedAt) || snapshot.issuedAt < 1)
    throw new Error("Snapshot descriptor is not for the requested history.");
  // Historical descriptors attest dates and identities, not permission to install expired builds.
  return { sourceCommit: snapshot.sourceCommit, sequence: snapshot.sequence, issuedAt: snapshot.issuedAt };
}

export function changelogAdditions(diff: string) {
  const lines = diff.split("\n");
  const removed = new Set(lines.flatMap((line) => {
    const item = line.match(/^- {0,3}[-*] (.+)$/)?.[1].trim();
    return item ? [item] : [];
  }));
  const notes = [...new Set(lines.flatMap((line) => {
    const item = line.match(/^\+ {0,3}[-*] (.+)$/)?.[1].trim();
    return item && !removed.has(item) ? [item] : [];
  }))];
  return boundNotes(notes);
}

export function boundNotes(notes: string[]) {
  const bounded: string[] = [];
  let bytes = 0;
  let shortened = false;
  for (const note of notes) {
    const safe = [...note.replaceAll(/[\x00-\x1F\x7F-\x9F]/g, " ").trim()].slice(0, 900).join("");
    if (!safe) continue;
    const size = Buffer.byteLength(JSON.stringify(safe)) + 2;
    if (bounded.length === 32 || bytes + size > 6000) {
      shortened = true;
      break;
    }
    bounded.push(safe);
    bytes += size;
    shortened ||= safe !== note;
  }
  return { notes: bounded, shortened };
}

export async function stageSnapshotHistory(options: {
  root: string;
  output: string;
  target: string;
  descriptors: string[];
  privateKey: string;
  pinnedKey: string;
}) {
  const { root, output, target, descriptors, privateKey, pinnedKey } = options;
  if (!["linux-x64", "darwin-arm64"].includes(target) || descriptors.length === 0)
    throw new Error("Choose a target and the complete known window of promoted snapshot descriptors.");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 ** 2 }).trim();
  const signed = await Promise.all(descriptors.map(async (path) =>
    verifiedHistoryIdentity(await readFile(path), target, pinnedKey)));
  const ordered = signed.sort((a, b) => a.sequence - b.sequence);
  const entries = ordered.map((entry, index) => {
    const prior = ordered[index - 1];
    if (mainSequence(entry.sourceCommit, git) !== entry.sequence ||
      (prior && (prior.sequence >= entry.sequence || prior.issuedAt > entry.issuedAt)))
      throw new Error("Snapshot history does not follow main’s first-parent order.");
    return {
      ...entry,
      ...(prior ? changelogAdditions(git("diff", "--no-ext-diff", "--no-color", "--unified=0",
        prior.sourceCommit, entry.sourceCommit, "--", "CHANGELOG.md")) : { notes: [], shortened: false }),
    };
  }).reverse();
  const head = entries[0];
  const storage = join(output, "snapshots", `${head.sequence}-${head.sourceCommit}`);
  await mkdir(storage, { recursive: true });
  const pages = encodeSnapshotHistory(entries, target, privateKey, pinnedKey);
  for (const [name, bytes] of pages) {
    await writeFile(join(storage, name), bytes, { flag: "wx" });
  }
}

export function encodeSnapshotHistory(
  entries: SnapshotHistoryEntry[], target: string, privateKey: string, pinnedKey: string,
) {
  const head = entries[0];
  if (!head) throw new Error("Missing Latest history head.");
  const window = entries.slice(0, MAX_SNAPSHOT_HISTORY_PAGES * perPage);
  const pages = new Map<string, Buffer>();
  let nextSha256: string | undefined;
  for (let index = Math.ceil(window.length / perPage) - 1; index >= 0; index--) {
    const page = signSnapshot({
      kind: "snapshot-history", schemaVersion: 1, target,
      headCommit: head.sourceCommit, headSequence: head.sequence,
      page: index + 1, nextSha256,
      entries: window.slice(index * perPage, (index + 1) * perPage),
    }, privateKey, pinnedKey);
    const bytes = Buffer.from(JSON.stringify(page) + "\n");
    if (bytes.length > MAX_SNAPSHOT_HISTORY_BYTES) throw new Error("Latest history page exceeds the metadata limit.");
    pages.set(`history-${target}-${index + 1}.json`, bytes);
    nextSha256 = createHash("sha256").update(bytes).digest("hex");
  }
  return pages;
}

export async function readSnapshotHistory(
  head: SnapshotIdentity,
  target: string,
  pinnedKey: string,
  read: (name: string) => Promise<Buffer | undefined>,
): Promise<SnapshotHistoryEntry[]> {
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pinnedKey }, format: "jwk" });
  const entries: SnapshotHistoryEntry[] = [];
  let next: string | undefined;
  for (let number = 1; number <= MAX_SNAPSHOT_HISTORY_PAGES; number++) {
    try {
      const bytes = await read(`history-${target}-${number}.json`);
      if (!bytes || bytes.length > MAX_SNAPSHOT_HISTORY_BYTES ||
          (next && createHash("sha256").update(bytes).digest("hex") !== next)) break;
      const envelope = JSON.parse(bytes.toString("utf8"));
      const payload = Buffer.from(envelope.payload, "base64");
      const signature = Buffer.from(envelope.signature, "base64");
      if (signature.length !== 64 || !verify(null, payload, key, signature)) break;
      const page = JSON.parse(payload.toString("utf8"));
      if (page.schemaVersion !== 1 || page.kind !== "snapshot-history" || page.target !== target ||
          page.headCommit !== head.sourceCommit || page.headSequence !== head.sequence ||
          page.page !== number || !Array.isArray(page.entries) || !page.entries.length ||
          page.entries.length > perPage ||
          (page.nextSha256 !== undefined && (typeof page.nextSha256 !== "string" ||
            !digestPattern.test(page.nextSha256)))) break;
      let previous = entries.at(-1);
      const checked: SnapshotHistoryEntry[] = [];
      for (const entry of page.entries) {
        if (!validIdentity(entry) || entry.issuedAt > head.issuedAt ||
            (previous && entry.sequence >= previous.sequence) ||
            (!previous && (entry.sequence !== head.sequence || entry.sourceCommit !== head.sourceCommit)) ||
            !Array.isArray(entry.notes) || entry.notes.length > 32 ||
            entry.notes.some((note: unknown) => typeof note !== "string" || /[\r\n]/.test(note)) ||
            typeof entry.shortened !== "boolean") throw new Error("Unverified Latest history entry.");
        const capped = boundNotes(entry.notes);
        const item = {
          sourceCommit: entry.sourceCommit, sequence: entry.sequence, issuedAt: entry.issuedAt,
          notes: capped.notes, shortened: entry.shortened || capped.shortened,
        };
        checked.push(item);
        previous = item;
      }
      entries.push(...checked);
      next = page.nextSha256;
      if (!next) break;
    } catch {
      break;
    }
  }
  return entries;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [target, output, ...descriptors] = process.argv.slice(2);
  await stageSnapshotHistory({
    target, output, descriptors, root: resolve(import.meta.dirname, ".."),
    privateKey: process.env.TOT_SNAPSHOT_SIGNING_KEY ?? "",
    pinnedKey: process.env.TOT_SNAPSHOT_PUBLIC_KEY ?? "",
  });
}
