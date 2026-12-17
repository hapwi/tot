import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, mkdtemp, open, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signSnapshot } from "./desktop-snapshot.ts";
import {
  changelogAdditions, encodeSnapshotHistory, MAX_SNAPSHOT_HISTORY_BYTES,
  SNAPSHOT_HISTORY_ENTRIES_PER_PAGE, readSnapshotHistory, type SnapshotHistoryEntry,
} from "./desktop-snapshot-history.ts";
import { mainSequence, SNAPSHOT_REPOSITORY, snapshotIdentity } from "./snapshot-identity.ts";

const repository = "hapwi/tot-releases";
const destination = `repos/${repository}`;
const feedBranch = "latest-feed";
const maxMetadata = 64 * 1024;
const maxAsset = 1024 ** 3;
const ttl = 7 * 86400;
const renewWithin = 2 * 86400;
const commitPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
type Target = "linux-x64" | "darwin-arm64";
type RecordValue = Record<string, unknown>;
type Asset = { name: string; size: number; sha256: string };
type Snapshot = {
  schemaVersion: 1;
  channel: "snapshot";
  sourceRepository: typeof SNAPSHOT_REPOSITORY;
  sourceBranch: "main";
  sourceCommit: string;
  version: string;
  sequence: number;
  target: Target;
  issuedAt: number;
  expiresAt: number;
  assets: { manifest: Asset; archive: Asset; appImage?: Asset };
};
type Response = { status: number; value: unknown };
type Method = "GET" | "POST" | "PATCH" | "PUT";
type GitHub = {
  api: (method: Method, path: string, body?: RecordValue) => Response;
  upload: (tag: string, files: string[]) => void;
};
type Context = {
  root: string;
  target: string;
  environment: NodeJS.ProcessEnv;
  git?: (...args: string[]) => string;
  now?: () => number;
  github: GitHub;
};

function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected snapshot metadata.");
  return value as RecordValue;
}

function keys(value: RecordValue, expected: string[]) {
  return Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function sha(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function decode(value: unknown, max: number): Buffer {
  if (typeof value !== "string" || value.length > 4 * Math.ceil(max / 3))
    throw new Error("Invalid snapshot encoding.");
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > max || bytes.toString("base64") !== value)
    throw new Error("Invalid snapshot encoding.");
  return bytes;
}

function json(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    // JSON parser messages can include an excerpt of untrusted input.
    throw new Error("Invalid snapshot JSON.");
  }
}

function asset(value: unknown, expectedName: string, limit: number): Asset {
  const a = record(value);
  if (!keys(a, ["name", "size", "sha256"]) || a.name !== expectedName ||
      !positive(a.size) || a.size > limit || !sha(a.sha256, digestPattern))
    throw new Error("The signed snapshot asset metadata is invalid.");
  return { name: a.name, size: a.size, sha256: a.sha256 };
}

export function verifyLatestPointer(
  envelope: Buffer, target: Target, pinnedKey: string, now: number, historical = false,
): Snapshot {
  if (envelope.length > maxMetadata || !/^[A-Za-z0-9_-]{43}$/.test(pinnedKey) ||
      Buffer.from(pinnedKey, "base64url").toString("base64url") !== pinnedKey)
    throw new Error("Latest requires a pinned Ed25519 key and bounded metadata.");
  const value = record(json(envelope));
  if (!keys(value, ["payload", "signature"])) throw new Error("Invalid Latest signed envelope.");
  const bytes = decode(value.payload, maxMetadata);
  const signature = decode(value.signature, 64);
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pinnedKey }, format: "jwk" });
  if (signature.length !== 64 || !verify(null, bytes, key, signature))
    throw new Error("The Latest pointer signature could not be verified.");
  const p = record(json(bytes));
  if (!keys(p, ["schemaVersion", "channel", "sourceRepository", "sourceBranch", "sourceCommit",
    "version", "sequence", "target", "issuedAt", "expiresAt", "assets"]) ||
      p.schemaVersion !== 1 || p.channel !== "snapshot" || p.sourceRepository !== SNAPSHOT_REPOSITORY ||
      p.sourceBranch !== "main" || p.target !== target || !sha(p.sourceCommit, commitPattern) ||
      typeof p.version !== "string" || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(p.version) ||
      !p.version.split(".").every((part) => Number.isSafeInteger(Number(part))) || !positive(p.sequence) ||
      !positive(p.issuedAt) || !positive(p.expiresAt))
    throw new Error("The signed pointer is not a Tot main snapshot for this platform.");
  if (p.issuedAt > now + 300 || p.expiresAt <= p.issuedAt || p.expiresAt - p.issuedAt > ttl ||
      (!historical && p.expiresAt <= now))
    throw new Error("The Latest pointer is expired or has invalid validity dates.");
  const base = `Tot-${p.version}-${target}`;
  const assets = record(p.assets);
  const linux = target === "linux-x64";
  if (!keys(assets, linux ? ["manifest", "archive", "appImage"] : ["manifest", "archive"]))
    throw new Error("Wrong assets for the requested platform.");
  return {
    schemaVersion: 1, channel: "snapshot", sourceRepository: SNAPSHOT_REPOSITORY,
    sourceBranch: "main", sourceCommit: p.sourceCommit, version: p.version, sequence: p.sequence,
    target, issuedAt: p.issuedAt, expiresAt: p.expiresAt,
    assets: {
      manifest: asset(assets.manifest, `${base}.manifest.json`, maxMetadata),
      archive: asset(assets.archive, `${base}.zip`, maxAsset),
      ...(linux ? { appImage: asset(assets.appImage, `${base}.AppImage`, maxAsset) } : {}),
    },
  };
}

function tagOf(p: Snapshot) {
  return `snapshot-${p.sequence}-${p.sourceCommit}-${p.target}`;
}

function filesOf(p: Snapshot) {
  return [p.assets.manifest, p.assets.archive, ...(p.assets.appImage ? [p.assets.appImage] : [])];
}

async function boundedFile(path: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > maxMetadata)
      throw new Error("The staged metadata is not a bounded regular file.");
    const bytes = Buffer.alloc(maxMetadata + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== info.size) throw new Error("Staged metadata size changed.");
    return bytes.subarray(0, total);
  } finally {
    await handle.close();
  }
}

async function verifiedFiles(directory: string, p: Snapshot) {
  const snapshots = join(directory, "snapshots");
  const storage = join(snapshots, `${p.sequence}-${p.sourceCommit}`);
  if (!(await lstat(snapshots)).isDirectory() || !(await lstat(storage)).isDirectory())
    throw new Error("The staged snapshot tree contains an unsupported path.");
  const files = filesOf(p);
  const entries = await readdir(storage);
  if (entries.length !== files.length || files.some(({ name }) => !entries.includes(name)))
    throw new Error("The staging directory must contain only the exact signed assets.");
  for (const file of files) {
    const path = join(storage, file.name);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== file.size) throw new Error("Staged asset size changed.");
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path, { fd: handle.fd, autoClose: false })) hash.update(chunk);
      if (hash.digest("hex") !== file.sha256) throw new Error("Staged asset digest changed.");
    } finally {
      await handle.close();
    }
  }
  const manifest = record(json(await boundedFile(join(storage, p.assets.manifest.name))));
  const [platform, arch] = p.target.split("-");
  if (manifest.schemaVersion !== 1 || manifest.shell !== "rune-native" ||
      manifest.channel !== p.channel || manifest.sourceRepository !== p.sourceRepository ||
      manifest.sourceBranch !== p.sourceBranch || manifest.sourceCommit !== p.sourceCommit ||
      manifest.sequence !== p.sequence || manifest.version !== p.version ||
      manifest.platform !== platform || manifest.arch !== arch ||
      manifest.archive !== p.assets.archive.name || manifest.sha256 !== p.assets.archive.sha256 ||
      (p.assets.appImage &&
       (manifest.appImage !== p.assets.appImage.name || manifest.appImageSha256 !== p.assets.appImage.sha256)))
    throw new Error("The signed manifest does not describe the exact published snapshot.");
  return storage;
}

function expect(response: Response, ...status: number[]) {
  if (!status.includes(response.status)) throw new Error(`GitHub Latest request failed (HTTP ${response.status}). Retry without replacing any files.`);
  return response.value;
}

function readPages(github: GitHub, path: string) {
  const values: unknown[] = [];
  for (let page = 1; page <= 10; page++) {
    const entries = expect(github.api("GET", `${path}?per_page=100&page=${page}`), 200);
    if (!Array.isArray(entries) || entries.length > 100) throw new Error("GitHub returned malformed snapshot pagination.");
    values.push(...entries);
    if (entries.length < 100) return values;
  }
  throw new Error("GitHub snapshot pagination exceeded its safety bound.");
}

function assertProtectedFeed(github: GitHub) {
  const repo = record(expect(github.api("GET", destination), 200));
  if (repo.full_name !== repository || repo.private !== false || repo.default_branch !== "main")
    throw new Error("The Latest destination is not the official public downloads repository.");
  const branch = record(expect(github.api("GET", `${destination}/branches/${feedBranch}`), 200));
  if (branch.name !== feedBranch || branch.protected !== true)
    throw new Error("Create and protect the dedicated Latest feed branch before enabling publication.");
}

function readPointer(ctx: Prepared) {
  const response = ctx.github.api("GET", `${ctx.path}?ref=${feedBranch}`);
  if (response.status === 404) return undefined;
  const file = record(expect(response, 200));
  if (file.type !== "file" || file.path !== `latest-${ctx.target}.json` ||
      !sha(file.sha, commitPattern) || file.encoding !== "base64" || typeof file.content !== "string")
    throw new Error("The current Latest pointer is not a normal GitHub Contents file.");
  const envelope = decode(file.content.replaceAll("\n", ""), maxMetadata);
  return { sha: file.sha, snapshot: verifyLatestPointer(envelope, ctx.target, ctx.key, ctx.clock(), true) };
}

function findRelease(github: GitHub, tag: string, draftFallback: boolean) {
  const result = github.api("GET", `${destination}/releases/tags/${tag}`);
  if (result.status !== 404) return record(expect(result, 200));
  // Some GitHub tag lookups omit drafts; list them to resume rather than create a second draft.
  if (!draftFallback) return undefined;
  const matches = readPages(github, `${destination}/releases`).map(record).filter((r) => r.tag_name === tag);
  if (matches.length > 1) throw new Error("Multiple GitHub releases claim this snapshot tag.");
  return matches[0];
}

function assertRelease(release: RecordValue, tag: string) {
  if (!positive(release.id) || release.tag_name !== tag || release.target_commitish !== "main" ||
      release.prerelease !== true || typeof release.draft !== "boolean")
    throw new Error("The snapshot tag points to an unexpected GitHub release.");
  if (!release.draft && release.immutable !== true)
    throw new Error("The published Latest release is not immutable.");
  return release.id;
}

function listedAssets(github: GitHub, id: number, snapshot: Snapshot, history?: Asset[]) {
  const expected = new Map([...filesOf(snapshot), ...(history ?? [])].map((file) => [file.name, file]));
  const optionalHistory = new Map<string, Asset>();
  const noteName = `history-${snapshot.target}-1.json`;
  for (const value of readPages(github, `${destination}/releases/${id}/assets`)) {
    const row = record(value);
    const name = typeof row.name === "string" ? row.name : "";
    const file = expected.get(name);
    if (!file && history === undefined && name === noteName && !optionalHistory.has(name) &&
        row.state === "uploaded" && positive(row.size) && row.size <= MAX_SNAPSHOT_HISTORY_BYTES &&
        typeof row.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(row.digest)) {
      optionalHistory.set(name, { name, size: row.size, sha256: row.digest.slice(7) });
      continue;
    }
    if (!file || row.state !== "uploaded" || row.size !== file.size ||
        row.digest !== `sha256:${file.sha256}`)
      throw new Error("A GitHub snapshot asset is unexpected or does not match its signed digest. Nothing will be replaced.");
    expected.delete(name);
  }
  return { missing: [...expected.keys()], history: optionalHistory };
}

function verifyPublished(github: GitHub, snapshot: Snapshot, history?: Asset[]) {
  const tag = tagOf(snapshot);
  const release = findRelease(github, tag, false);
  if (!release) throw new Error("The Latest release is not visible at its official tag.");
  const id = assertRelease(release, tag);
  const found = listedAssets(github, id, snapshot, history);
  if (release.draft || found.missing.length)
    throw new Error("The published Latest release does not have every exact asset.");
  return { release, history: found.history };
}

const notesMarker = "<!-- TOT-SIGNED-SNAPSHOT-HISTORY\n";
const notesEnd = "-->";

function releaseBody(notes: string[], page: Buffer) {
  const items = notes.map((note) => `- ${note
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("@", "&#64;").replaceAll(/[\\`*_[\]]/g, "\\$&")}`);
  return [
    "## What changed",
    items.length ? items.join("\n") : "No desktop change notes were recorded for this snapshot.",
    notesMarker + page.toString("utf8") + notesEnd,
  ].join("\n\n");
}

async function historyFromBody(p: Prepared, snapshot: Snapshot, body: unknown) {
  if (typeof body !== "string" || Buffer.byteLength(body) > 2 * MAX_SNAPSHOT_HISTORY_BYTES) return;
  const marker = body.indexOf(notesMarker);
  if (marker < 0 || !body.endsWith(notesEnd)) return;
  const bytes = Buffer.from(body.slice(marker + notesMarker.length, -notesEnd.length));
  if (!bytes.length || bytes.length > MAX_SNAPSHOT_HISTORY_BYTES) return;
  const name = `history-${p.target}-1.json`;
  const entries = await readSnapshotHistory(snapshot, p.target, p.key, async (file) =>
    file === name ? bytes : undefined);
  if (entries.length) return {
    bytes, entries, asset: { name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
  };
}

function snapshotEntry(snapshot: Snapshot, notes: Pick<SnapshotHistoryEntry, "notes" | "shortened">) {
  const { sourceCommit, sequence, issuedAt } = snapshot;
  return { sourceCommit, sequence, issuedAt, ...notes };
}

async function publicationHistory(p: Prepared, snapshot: Snapshot, previous?: Snapshot) {
  if (!previous || mainSequence(previous.sourceCommit, p.git) !== previous.sequence) {
    return [snapshotEntry(snapshot, { notes: [], shortened: false })];
  }
  let entries: SnapshotHistoryEntry[] | undefined;
  try {
    const { release, history } = verifyPublished(p.github, previous);
    const before = await historyFromBody(p, previous, release.body);
    if (before && before.asset.sha256 === history.get(before.asset.name)?.sha256) entries = before.entries;
  } catch {
    // The signed pointer still establishes the preceding identity; unavailable older notes are optional.
  }
  return [
    snapshotEntry(snapshot, changelogAdditions(p.git("diff", "--no-ext-diff", "--no-color", "--unified=0",
      previous.sourceCommit, snapshot.sourceCommit, "--", "CHANGELOG.md"))),
    ...(entries ?? [snapshotEntry(previous, { notes: [], shortened: false })])
      .filter((entry) => entry.issuedAt <= snapshot.issuedAt),
  ];
}

function versionOlder(candidate: string, current: string) {
  const previous = current.split(".").map(Number);
  for (const [index, value] of candidate.split(".").map(Number).entries()) {
    if (value !== previous[index]) return value < previous[index];
  }
  return false;
}

function sameAssets(first: Snapshot, second: Snapshot) {
  return first.version === second.version &&
    filesOf(first).every((asset, index) => {
      const other = filesOf(second)[index];
      return other?.name === asset.name && other.size === asset.size && other.sha256 === asset.sha256;
    });
}

function writePointer(ctx: Prepared, envelope: Buffer, previous?: string) {
  // No read-and-retry on conflict; a subsequent job must reverify the new signed pointer.
  expect(ctx.github.api("PUT", ctx.path, {
    branch: feedBranch,
    message: `Promote Tot Latest (${ctx.target})`,
    content: envelope.toString("base64"),
    ...(previous ? { sha: previous } : {}),
  }), previous ? 200 : 201);
}

function prepare(ctx: Context) {
  if (ctx.target !== "linux-x64" && ctx.target !== "darwin-arm64") throw new Error("Choose a supported Latest target.");
  const git = ctx.git ?? ((...args: string[]) =>
    execFileSync("git", args, { cwd: ctx.root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 ** 2 }).trim());
  const identity = snapshotIdentity(ctx.root, git("rev-parse", "HEAD"), ctx.environment, git);
  const key = ctx.environment.TOT_SNAPSHOT_PUBLIC_KEY ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error("Missing the pinned Latest public key.");
  return { github: ctx.github, git, key, identity, target: ctx.target as Target,
    clock: ctx.now ?? (() => Math.floor(Date.now() / 1000)),
    path: `${destination}/contents/latest-${ctx.target}.json` };
}

type Prepared = ReturnType<typeof prepare>;

export async function publishGithubLatest(ctx: Context, folder: string) {
  const p = prepare(ctx);
  const directory = resolve(folder);
  const descriptor = await boundedFile(join(directory, `latest-${p.target}.json`));
  const snapshot = verifyLatestPointer(descriptor, p.target, p.key, p.clock());
  if (snapshot.sourceCommit !== p.identity.sourceCommit || snapshot.sequence !== p.identity.sequence)
    throw new Error("The candidate does not match this exact first-parent main workflow commit.");
  const storage = await verifiedFiles(directory, snapshot);
  assertProtectedFeed(p.github);
  const old = readPointer(p);
  if (old && old.snapshot.sequence > snapshot.sequence) return "superseded";
  if (old && old.snapshot.sequence === snapshot.sequence) {
    if (old.snapshot.sourceCommit !== snapshot.sourceCommit || !sameAssets(old.snapshot, snapshot))
      throw new Error("The existing Latest pointer conflicts with this snapshot sequence.");
    verifyPublished(p.github, old.snapshot);
    return "already-current";
  }

  if (old && versionOlder(snapshot.version, old.snapshot.version))
    throw new Error("The candidate version is older than the existing Latest pointer.");

  const tag = tagOf(snapshot);
  let release = findRelease(p.github, tag, true);
  if (!release || release.draft) {
    const status = p.github.api("GET", `${destination}/immutable-releases`);
    if (status.status !== 200 || record(status.value).enabled !== true)
      throw new Error("GitHub immutable releases must be enabled and verifiable before publishing.");
    let notes = release && await historyFromBody(p, snapshot, release.body);
    if (release && !notes && typeof release.body === "string" && release.body.includes(notesMarker))
      throw new Error("The draft Latest notes could not be verified. Nothing will be replaced.");
    const notesStaging = await mkdtemp(join(tmpdir(), "tot-latest-notes-"));
    try {
      if (!release) {
        const entries = (await publicationHistory(p, snapshot, old?.snapshot))
          .slice(0, SNAPSHOT_HISTORY_ENTRIES_PER_PAGE);
        const name = `history-${p.target}-1.json`;
        const bytes = encodeSnapshotHistory(entries, p.target, ctx.environment.TOT_SNAPSHOT_SIGNING_KEY ?? "", p.key).get(name);
        if (!bytes) throw new Error("Missing signed Latest notes.");
        const body = releaseBody(entries[0].notes, bytes);
        release = record(expect(p.github.api("POST", `${destination}/releases`, {
          tag_name: tag, target_commitish: "main", name: tag, draft: true, prerelease: true, make_latest: "false", body,
        }), 201));
        notes = await historyFromBody(p, snapshot, release.body);
        if (!notes || !notes.bytes.equals(bytes)) throw new Error("The GitHub draft did not retain its signed Latest notes.");
      }
      const history = notes ? [notes.asset] : [];
      if (notes) await writeFile(join(notesStaging, notes.asset.name), notes.bytes, { flag: "wx", mode: 0o600 });
      const id = assertRelease(release, tag);
      if (release.draft !== true) throw new Error("GitHub did not create a draft for the snapshot.");
      const missing = listedAssets(p.github, id, snapshot, history).missing;
      if (missing.length) p.github.upload(tag, missing.map((file) =>
        join(file === notes?.asset.name ? notesStaging : storage, file)));
      if (listedAssets(p.github, id, snapshot, history).missing.length)
        throw new Error("Some exact GitHub snapshot assets have not finished uploading.");
      if (snapshot.expiresAt <= p.clock()) throw new Error("The candidate expired during upload.");
      expect(p.github.api("PATCH", `${destination}/releases/${id}`, {
        draft: false, prerelease: true, make_latest: "false",
      }), 200);
      verifyPublished(p.github, snapshot, history);
    } finally {
      await rm(notesStaging, { recursive: true, force: true });
    }
  } else {
    verifyPublished(p.github, snapshot);
  }

  if (snapshot.expiresAt <= p.clock()) throw new Error("The candidate expired before promotion.");
  writePointer(p, descriptor, old?.sha);
  return "published";
}

export function renewGithubLatest(ctx: Context) {
  const p = prepare(ctx);
  assertProtectedFeed(p.github);
  const old = readPointer(p);
  if (!old || old.snapshot.sourceCommit !== p.identity.sourceCommit) return "not-current";
  if (old.snapshot.sequence !== p.identity.sequence)
    throw new Error("The current pointer sequence does not match the workflow commit.");
  const now = Math.max(p.clock(), old.snapshot.issuedAt);
  if (old.snapshot.expiresAt > now + renewWithin) return "fresh";
  verifyPublished(p.github, old.snapshot);
  const next = signSnapshot({ ...old.snapshot, issuedAt: now, expiresAt: now + ttl },
    ctx.environment.TOT_SNAPSHOT_SIGNING_KEY ?? "", p.key);
  writePointer(p, Buffer.from(JSON.stringify(next) + "\n"), old.sha);
  return "renewed";
}

export function githubClient(environment: NodeJS.ProcessEnv): GitHub {
  const token = environment.GH_TOKEN;
  if (!token) throw new Error("Latest publishing requires the scoped GitHub token.");
  // No credentials inherited by git or written in command arguments, stdout or stderr.
  const env = { PATH: environment.PATH, HOME: environment.HOME, GH_TOKEN: token,
    GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" };
  return {
    api(method, path, body) {
      const child = spawnSync("gh", ["api", "--hostname", "github.com", "--include", "--method", method, path,
        ...(body ? ["--input", "-"] : [])], { env, encoding: "utf8", timeout: 45_000,
        input: body ? JSON.stringify(body) : undefined, maxBuffer: 12 * 1024 ** 2 });
      const value = child.stdout ?? "";
      const status = Number(/^HTTP\/\S+ (\d{3})(?: |\r?\n)/.exec(value)?.[1]);
      const split = /\r?\n\r?\n/.exec(value);
      if (child.error || !Number.isInteger(status) || !split)
        throw new Error("GitHub Latest API communication failed. No response was trusted.");
      const content = value.slice(split.index + split[0].length);
      return { status, value: status >= 200 && status < 300 && content.trim() ? json(Buffer.from(content)) : null };
    },
    upload(tag, files) {
      const child = spawnSync("gh", ["release", "upload", tag, "--repo", `github.com/${repository}`, "--", ...files],
        { env, stdio: "ignore", timeout: 20 * 60_000 });
      if (child.status !== 0 || child.error)
        throw new Error("The Latest release asset upload failed without overwriting anything. Retry the exact signed assets.");
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [target, location, ...rest] = process.argv.slice(2);
    if (!target || !location || rest.length || (location.startsWith("-") && location !== "--renew"))
      throw new Error("Usage: node scripts/publish-github-latest.ts <target> <directory|--renew>");
    if (process.env.TOT_GITHUB_LATEST_ENABLED !== "true" ||
        process.env.TOT_SNAPSHOT_BASE_URL !== "https://raw.githubusercontent.com/hapwi/tot-releases/latest-feed/")
      throw new Error("GitHub Latest publishing is not enabled for the pinned feed.");
    const environment = { ...process.env };
    delete process.env.GH_TOKEN;
    delete process.env.TOT_SNAPSHOT_SIGNING_KEY;
    const ctx = { root: resolve(import.meta.dirname, ".."), target, environment, github: githubClient(environment) };
    const result = location === "--renew" ? renewGithubLatest(ctx) : await publishGithubLatest(ctx, location);
    console.log(`Tot Latest ${target}: ${result}.`);
  } catch (error) {
    // The child process and artifact parsers can return paths or values that must not be echoed.
    if (error instanceof Error && /^(?:GitHub|Latest|The |Wrong |Create |Invalid |Expected |Staged |A GitHub|Some |Missing |Choose |Usage:)/.test(error.message))
      console.error(error.message);
    else console.error("Tot Latest publication was stopped. Check the scoped credentials and staged files.");
    process.exitCode = 1;
  }
}
