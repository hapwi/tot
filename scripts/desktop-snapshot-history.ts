import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { signSnapshot } from "./desktop-snapshot.ts";
import { mainSequence } from "./snapshot-identity.ts";

const perPage = 6;
type SnapshotIdentity = { sourceCommit: string; sequence: number; issuedAt: number };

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
  const bounded: string[] = [];
  let bytes = 0;
  let shortened = false;
  for (const note of notes) {
    const safe = [...note].slice(0, 900).join("");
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
  let nextSha256: string | undefined;
  for (let index = Math.ceil(entries.length / perPage) - 1; index >= 0; index--) {
    const page = signSnapshot({
      kind: "snapshot-history", schemaVersion: 1, target,
      headCommit: head.sourceCommit, headSequence: head.sequence,
      page: index + 1, nextSha256,
      entries: entries.slice(index * perPage, (index + 1) * perPage),
    }, privateKey, pinnedKey);
    const body = JSON.stringify(page) + "\n";
    if (Buffer.byteLength(body) > 64 * 1024) throw new Error("Snapshot history page exceeds Tot’s metadata limit.");
    await writeFile(join(storage, `history-${target}-${index + 1}.json`), body, { flag: "wx" });
    nextSha256 = createHash("sha256").update(body).digest("hex");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [target, output, ...descriptors] = process.argv.slice(2);
  await stageSnapshotHistory({
    target, output, descriptors, root: resolve(import.meta.dirname, ".."),
    privateKey: process.env.TOT_SNAPSHOT_SIGNING_KEY ?? "",
    pinnedKey: process.env.TOT_SNAPSHOT_PUBLIC_KEY ?? "",
  });
}
