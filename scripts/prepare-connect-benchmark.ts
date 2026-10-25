import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  existsSync,
  symlinkSync,
  lstatSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
export function prepareConnectBackend(directory: string, after: boolean, dependencies?: string) {
  const vendor = join(root, "vendor/tot-chat");
  const pin = JSON.parse(readFileSync(join(vendor, "SOURCE.json"), "utf8"));
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(sha(readFileSync(join(vendor, pin.archive))), pin.sha256);
  const patches = readdirSync(join(vendor, "patches"))
    .filter((name) => name.endsWith(".patch") && (after || name < "0022-"))
    .sort();
  const identity = sha(
    Buffer.concat([
      readFileSync(join(vendor, pin.archive)),
      ...patches.map((name) => readFileSync(join(vendor, "patches", name))),
    ]),
  );
  const marker = join(directory, "connect-source.json");
  if (existsSync(marker)) {
    assert.equal(
      JSON.parse(readFileSync(marker, "utf8")).identity,
      identity,
      "Use a fresh BENCH_DIR after changing backend patches",
    );
    return directory;
  }
  assert.ok(
    !existsSync(directory),
    `Preserve existing staging directory ${directory}; use a fresh BENCH_DIR`,
  );
  mkdirSync(directory, { recursive: true });
  execFileSync("tar", ["-xzf", join(vendor, pin.archive), "-C", directory]);
  for (const name of patches)
    execFileSync("patch", ["--batch", "--fuzz=0", "-p1", "-d", directory], {
      input: readFileSync(join(vendor, "patches", name)),
      stdio: ["pipe", "pipe", "pipe"],
    });
  writeFileSync(
    join(directory, "apps/server/src/totConversationPolicy.ts"),
    readFileSync(join(root, "src/shared/persistent-conversation.ts")),
  );
  if (dependencies) {
    assert.equal(
      sha(readFileSync(join(dependencies, "pnpm-lock.yaml"))),
      sha(readFileSync(join(directory, "pnpm-lock.yaml"))),
      "Dependency source must have the same frozen upstream lock",
    );
    const modules = [
      "node_modules",
      "apps/server/node_modules",
      ...readdirSync(join(directory, "packages")).map((name) => `packages/${name}/node_modules`),
    ];
    for (const name of modules) {
      const source = join(dependencies, name),
        dest = join(directory, name);
      if (!existsSync(source)) continue;
      mkdirSync(dest, { recursive: true });
      for (const entry of readdirSync(source)) {
        const from = join(source, entry),
          to = join(dest, entry);
        if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
        else if (entry.startsWith("@") || entry === ".bin") {
          mkdirSync(to);
          for (const child of readdirSync(from)) {
            const original = join(from, child);
            symlinkSync(
              lstatSync(original).isSymbolicLink() ? readlinkSync(original) : original,
              join(to, child),
            );
          }
        } else symlinkSync(from, to);
      }
    }
  }
  writeFileSync(
    marker,
    JSON.stringify(
      {
        identity,
        upstream: pin.commit,
        patches,
        dependencies: dependencies ? relative(root, dependencies) : null,
      },
      null,
      2,
    ) + "\n",
  );
  return directory;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const directory = resolve(process.env.BENCH_DIR ?? join(root, "out/connect-performance"));
  const dependencies = process.env.BENCH_DEPS_SOURCE;
  assert.ok(
    dependencies,
    "Set BENCH_DEPS_SOURCE to an existing pinned backend source with frozen dependencies. This script does not install anything.",
  );
  for (const after of [false, true])
    console.log(
      prepareConnectBackend(
        join(directory, after ? "backend-after" : "backend"),
        after,
        resolve(dependencies),
      ),
    );
}
