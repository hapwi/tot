import type { InstalledHapstackBundle, HapstackFiles } from "./shared/hapstack.ts";
import { isRecord, errorMessage } from "./shared/json.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Store } from "./store.ts";
import { hapstackContents } from "./hapstack-contents.ts";

const execute = promisify(execFile);
export const HAPSTACK_REPOSITORY = "https://github.com/hapwi/hapstack";
export const HAPSTACK_CHECK_MS = 6 * 60 * 60 * 1000;
const fallbackRoot = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
const hash = (bytes: string | NodeJS.ArrayBufferView) =>
  createHash("sha256").update(bytes).digest("hex");
const gitOptions = {
  timeout: 20000,
  maxBuffer: 24 * 1024 * 1024,
  env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
};
const required = [
  "skills/hap-mode/SKILL.md",
  "skills/hap-mode/references/runtime.md",
  "skills/hap-mode/playbooks/bug-fix.md",
  "skills/setup-hapstack/references/configuration.md",
  "LICENSE",
];
const included = (name: string) =>
  /^(?:skills\/|assets\/|docs\/|\.claude-plugin\/|\.agents\/plugins\/)/.test(name) ||
  /^(?:package\.json|plugin\.json|README\.md|LICENSE|CREDITS\.md|UPSTREAM|CATALOG\.md|CHANGELOG\.md)$/.test(
    name,
  );

export function safeBundlePath(name: string) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("\\") &&
    !name.includes("\0") &&
    !name.startsWith("/") &&
    name.split("/").every((part) => part && part !== ".." && part !== "." && part !== ".git")
  );
}
export function nativeHapstackCompatible(
  bundle: { version: string; commit: string },
  native: { version?: string; commit?: string } | null | undefined,
) {
  return native?.version === bundle.version && native?.commit === bundle.commit;
}

export function validateHapstackFiles(files: ReadonlyMap<string, Buffer>) {
  for (const name of files.keys())
    if (!safeBundlePath(name)) throw new Error("Unsafe Hapstack bundle path.");
  for (const name of required)
    if (!files.has(name)) throw new Error(`Incompatible Hapstack bundle: missing ${name}.`);
  const manifest = JSON.parse(files.get("plugin.json")?.toString() ?? "null") as unknown;
  const pkg = JSON.parse(files.get("package.json")?.toString() ?? "null") as unknown;
  const claude = JSON.parse(
    files.get(".claude-plugin/plugin.json")?.toString() ?? "null",
  ) as unknown;
  if (
    !isRecord(manifest) ||
    !isRecord(pkg) ||
    !isRecord(claude) ||
    typeof manifest.version !== "string" ||
    manifest.name !== "hapstack" ||
    pkg.name !== "hapstack" ||
    claude.name !== "hapstack" ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
    pkg.version !== manifest.version ||
    claude.version !== manifest.version ||
    manifest.repository !== HAPSTACK_REPOSITORY
  )
    throw new Error("Incompatible Hapstack package/provider manifests.");
  if (!manifest.version.startsWith("0."))
    throw new Error("This Hapstack major version needs a Tot compatibility update.");
  const runtime = files.get("skills/hap-mode/references/runtime.md")!.toString();
  if (!runtime.includes(".agent-workflow/hapstack.md") || !runtime.includes("hapstack/config.md"))
    throw new Error("Hapstack configuration contract changed; keeping the previous bundle.");
  for (const [name, bytes] of files) {
    if (!name.startsWith("skills/") || !name.endsWith(".md")) continue;
    for (const match of bytes.toString().matchAll(/\]\(([^\s)]+\.md)(?:#[^)]*)?\)/g)) {
      const href = match[1];
      if (/^(?:https?:|mailto:|#)/.test(href)) continue;
      const absolute = resolve("/bundle", dirname(name), decodeURIComponent(href));
      if (!absolute.startsWith("/bundle/"))
        throw new Error(`Incompatible Hapstack reference outside its bundle: ${name}.`);
      const target = absolute.slice("/bundle/".length);
      if (!safeBundlePath(target) || !files.has(target))
        throw new Error(`Incompatible Hapstack reference in ${name}: ${href}.`);
    }
  }
  return {
    ...manifest,
    version: manifest.version,
    name: manifest.name,
    repository: manifest.repository,
  };
}

async function downloadBundle(root: string, commit: string) {
  const repo = join(root, "upstream.git");
  if (!existsSync(repo)) await execute("git", ["init", "--bare", repo], gitOptions);
  if (lstatSync(repo).isSymbolicLink()) throw new Error("Hapstack cache must not be a symlink.");
  await execute(
    "git",
    [
      "-C",
      repo,
      "fetch",
      "--depth=1",
      "--no-tags",
      "--no-recurse-submodules",
      `${HAPSTACK_REPOSITORY}.git`,
      commit,
    ],
    gitOptions,
  );
  const fetched = (
    await execute("git", ["-C", repo, "rev-parse", "FETCH_HEAD"], gitOptions)
  ).stdout.trim();
  if (fetched !== commit) throw new Error("Hapstack fetched a different commit.");
  const tree = (
    await execute("git", ["-C", repo, "ls-tree", "-r", "-z", "--long", commit], gitOptions)
  ).stdout;
  const entries: { mode: string; object: string; size: number; name: string }[] = [];
  let total = 0;
  for (const line of tree.split("\0").filter(Boolean)) {
    const match = /^(\d+) (\w+) ([a-f0-9]{40})\s+(\d+|-)\t([\s\S]+)$/.exec(line);
    if (
      !match ||
      !safeBundlePath(match[5]) ||
      !["100644", "100755"].includes(match[1]) ||
      match[2] !== "blob"
    )
      throw new Error("Hapstack contains an unsupported path, symlink or submodule.");
    if (!included(match[5])) continue;
    const size = Number(match[4]);
    total += size;
    if (size > 2 * 1024 * 1024 || total > 20 * 1024 * 1024 || entries.length > 5000)
      throw new Error("Hapstack exceeds the bounded bundle size.");
    entries.push({ mode: match[1], object: match[3], size, name: match[5] });
  }
  const output = await new Promise<Buffer>((resolveOutput, reject) => {
    const child = execFile(
      "git",
      ["-C", repo, "cat-file", "--batch"],
      { ...gitOptions, encoding: "buffer" },
      (error, stdout) => (error ? reject(error) : resolveOutput(stdout)),
    );
    child.stdin?.end(entries.map((entry) => entry.object).join("\n") + "\n");
  });
  let offset = 0;
  const files: HapstackFiles = new Map();
  for (const entry of entries) {
    const end = output.indexOf(10, offset);
    if (output.subarray(offset, end).toString() !== `${entry.object} blob ${entry.size}`)
      throw new Error("Invalid Hapstack Git object stream.");
    const bytes = output.subarray(end + 1, end + 1 + entry.size);
    const object = createHash("sha1").update(`blob ${entry.size}\0`).update(bytes).digest("hex");
    if (object !== entry.object) throw new Error("Hapstack object integrity check failed.");
    files.set(entry.name, bytes);
    offset = end + entry.size + 2;
  }
  files.modes = new Map(entries.map((entry) => [entry.name, entry.mode]));
  return files;
}

export class HapstackUpdates {
  store: Store;
  root: string;
  notify: () => void;
  transport: {
    resolve?: () => Promise<string>;
    download?: (commit: string) => Promise<HapstackFiles>;
  };
  busy: Promise<ReturnType<HapstackUpdates["view"]>> | null;
  fallback: InstalledHapstackBundle;
  active: InstalledHapstackBundle;
  private cachedContents: { key: string; value: ReturnType<typeof hapstackContents> } | null = null;

  constructor(
    store: Store,
    dataDir: string,
    notify = () => {},
    transport: {
      resolve?: () => Promise<string>;
      download?: (commit: string) => Promise<HapstackFiles>;
    } = {},
  ) {
    this.store = store;
    this.root = join(dataDir, "hapstack");
    this.notify = notify;
    this.transport = transport;
    this.busy = null;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (lstatSync(this.root).isSymbolicLink())
      throw new Error("Tot Hapstack storage must not be a symlink.");
    this.fallback = {
      ...(JSON.parse(readFileSync(join(fallbackRoot, "SOURCE.json"), "utf8")) as Omit<
        InstalledHapstackBundle,
        "root" | "source"
      >),
      root: fallbackRoot,
      source: "bundled",
    };
    this.active = this.fallback;
    for (const candidate of [store.get("hapstack-active"), store.get("hapstack-previous")]) {
      if (!candidate) continue;
      try {
        this.verify(candidate);
        this.active = candidate;
        break;
      } catch {
        this.store.set("hapstack-update", {
          ...store.get("hapstack-update"),
          status: "check_failed",
          error:
            "An installed bundle failed integrity validation; using the last known good bundle.",
        });
      }
    }
    store.set("hapstack-effective", this.current());
  }
  verify(candidate: InstalledHapstackBundle) {
    if (
      !/^[a-f0-9]{40}$/.test(candidate.commit) ||
      resolve(candidate.root) !== resolve(this.root, "versions", candidate.commit) ||
      lstatSync(candidate.root).isSymbolicLink()
    )
      throw new Error("Invalid Hapstack activation.");
    const integrity = JSON.parse(
      readFileSync(join(candidate.root, "INTEGRITY.json"), "utf8"),
    ) as unknown;
    if (!isRecord(integrity)) throw new Error("Invalid Hapstack integrity manifest.");
    const files: HapstackFiles = new Map();
    for (const [name, expected] of Object.entries(integrity)) {
      if (!safeBundlePath(name)) throw new Error("Invalid integrity path.");
      const path = join(candidate.root, name);
      if (lstatSync(path).isSymbolicLink()) throw new Error("Invalid integrity link.");
      const bytes = readFileSync(path);
      if (hash(bytes) !== expected) throw new Error("Hapstack integrity mismatch.");
      if (name !== "SOURCE.json") files.set(name, bytes);
    }
    const manifest = validateHapstackFiles(files);
    const source = JSON.parse(readFileSync(join(candidate.root, "SOURCE.json"), "utf8")) as unknown;
    if (
      !isRecord(source) ||
      source.commit !== candidate.commit ||
      source.version !== candidate.version ||
      manifest.version !== candidate.version
    )
      throw new Error("Hapstack activation metadata mismatch.");
  }
  current() {
    return { ...this.active, entryPath: join(this.active.root, "skills/hap-mode/SKILL.md") };
  }
  view() {
    const { root: _root, ...active } = this.active,
      update = this.store.get("hapstack-update", {});
    const lastSuccessfulAt =
      update.lastSuccessfulAt ?? (update.status === "up_to_date" ? update.lastChecked : null);
    const contentsKey = `${this.active.root}\0${this.active.commit}`;
    if (this.cachedContents?.key !== contentsKey) {
      this.cachedContents = { key: contentsKey, value: hapstackContents(this.active) };
    }
    return {
      ...active,
      contents: this.cachedContents.value,
      usage: this.usage(),
      update: {
        status: "unchecked",
        ...update,
        automatic: true,
        lastSuccessfulAt,
        stale:
          update.status !== "up_to_date" ||
          !lastSuccessfulAt ||
          Date.now() - Date.parse(lastSuccessfulAt) >= HAPSTACK_CHECK_MS,
        checkIntervalMs: HAPSTACK_CHECK_MS,
      },
    };
  }
  private usage() {
    const receipts = this.store.db
      .prepare(`
      SELECT json_extract(value, '$.environmentId') AS environmentId,
        json_extract(value, '$.accepted.threadId') AS threadId,
        json_extract(value, '$.createdAt') AS suppliedAt,
        json_extract(value, '$.workflow.bundle.version') AS version
      FROM settings
      WHERE (key GLOB 'native-mcp:*' OR key GLOB 'project-route:*')
        AND json_extract(value, '$.phase') = 'accepted'
        AND json_extract(value, '$.workflow.enabled') = 1
        AND json_extract(value, '$.accepted.threadId') IS NOT NULL
      UNION ALL
      SELECT json_extract(value, '$.environmentId'),
        json_extract(value, '$.threadId'),
        json_extract(value, '$.suppliedAt'),
        json_extract(value, '$.version')
      FROM settings
      WHERE key GLOB 'project-worker-workflow-supplied:*'
      ORDER BY suppliedAt DESC
    `)
      .all();
    return {
      workerCount: new Set(receipts.map((row) => JSON.stringify([row.environmentId, row.threadId])))
        .size,
      lastSuppliedAt: typeof receipts[0]?.suppliedAt === "string" ? receipts[0].suppliedAt : null,
      lastVersion: typeof receipts[0]?.version === "string" ? receipts[0].version : null,
    };
  }
  check() {
    if (this.busy) return this.busy;
    this.busy = this.perform().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }
  async perform() {
    const previous = this.store.get("hapstack-update", {});
    this.store.set("hapstack-update", { ...previous, status: "checking", error: null });
    this.notify();
    let staging: string | null | undefined;
    try {
      const commit = this.transport.resolve
        ? await this.transport.resolve()
        : (
            await execute(
              "git",
              ["ls-remote", `${HAPSTACK_REPOSITORY}.git`, "refs/heads/main"],
              gitOptions,
            )
          ).stdout.split(/\s/)[0];
      if (!/^[a-f0-9]{40}$/.test(commit))
        throw new Error("Official Hapstack main could not be resolved to an exact commit.");
      if (this.active.commit === commit && this.active.source === "app-managed") {
        this.verify(this.active);
        this.store.set("hapstack-update", {
          status: "up_to_date",
          lastChecked: new Date().toISOString(),
          lastSuccessfulAt: new Date().toISOString(),
          availableVersion: this.active.version,
          availableCommit: commit,
          error: null,
        });
        return this.view();
      }
      const files = this.transport.download
        ? await this.transport.download(commit)
        : await downloadBundle(this.root, commit);
      const manifest = validateHapstackFiles(files);
      const versionParts = (value: string) => value.split(".").map(Number);
      const before = versionParts(this.active.version),
        after = versionParts(manifest.version);
      const changed = after.findIndex((part, index: number) => part !== before[index]);
      if (changed >= 0 && after[changed] < before[changed])
        throw new Error("Incompatible Hapstack downgrade; keeping the last known good bundle.");
      const candidate: InstalledHapstackBundle = {
        name: "hapstack",
        version: manifest.version,
        commit,
        repository: HAPSTACK_REPOSITORY,
        license: "MIT",
        source: "app-managed",
        root: join(this.root, "versions", commit),
      };
      mkdirSync(join(this.root, "versions"), { recursive: true, mode: 0o700 });
      if (lstatSync(join(this.root, "versions")).isSymbolicLink())
        throw new Error("Hapstack version storage must not be a symlink.");
      staging = join(this.root, `stage-${randomUUID()}`);
      mkdirSync(staging, { mode: 0o700 });
      const all = new Map(files);
      all.set("SOURCE.json", Buffer.from(JSON.stringify(candidate, null, 2)));
      const integrity: Record<string, string> = {};
      for (const [name, bytes] of all) {
        const path = join(staging, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes, { mode: files.modes?.get(name) === "100755" ? 0o700 : 0o600 });
        integrity[name] = hash(bytes);
      }
      writeFileSync(join(staging, "INTEGRITY.json"), JSON.stringify(integrity), { mode: 0o600 });
      if (!existsSync(candidate.root)) {
        renameSync(staging, candidate.root);
        staging = null;
      }
      this.verify(candidate);
      this.store.transaction(() => {
        this.store.set(
          "hapstack-previous",
          this.active.source === "app-managed" ? this.active : null,
        );
        this.store.set("hapstack-active", candidate);
        this.store.set("hapstack-update", {
          status: "up_to_date",
          lastChecked: new Date().toISOString(),
          lastSuccessfulAt: new Date().toISOString(),
          availableVersion: candidate.version,
          availableCommit: commit,
          error: null,
        });
      });
      this.active = candidate;
    } catch (error) {
      this.store.set("hapstack-update", {
        ...previous,
        lastSuccessfulAt:
          previous.lastSuccessfulAt ??
          (previous.status === "up_to_date" ? previous.lastChecked : null),
        status: /[Ii]ncompatible|compatibility|contract changed/.test(errorMessage(error))
          ? "incompatible"
          : "check_failed",
        lastChecked: new Date().toISOString(),
        error: errorMessage(error),
      });
    } finally {
      if (staging) rmSync(staging, { recursive: true });
      this.store.set("hapstack-effective", this.current());
      this.notify();
    }
    return this.view();
  }
}
