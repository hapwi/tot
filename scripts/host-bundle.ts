import { assertNodeRuntime } from "./node-runtime.ts";
import { execFileSync } from "node:child_process";
import {
  cp,
  mkdir,
  readFile,
  writeFile,
  chmod,
  readdir,
  readlink,
  lstat,
  rm,
  symlink,
} from "node:fs/promises";
import { join, dirname, relative } from "node:path";
import { existsSync } from "node:fs";
import { migrationManifestFromSource } from "../src/host-update-compatibility.ts";
import { sourceIdentity } from "../src/source-identity.ts";
import { stageBloodTools } from "./blood-tools.ts";
import { buildTailnet } from "./tailnet-build.ts";
import { chatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";
import { compileHost } from "./host-program.ts";
import { assertDistributionTree, sourceFile } from "./packaged-source-maps.ts";
import { stageDocumentViewerBuild } from "./desktop-client.ts";

export const bundledProjectGuidance = "backend/packages/shared/src/totProjectGuidance.ts";

export const bundledWorkspaceContracts = [
  bundledProjectGuidance,
  "backend/packages/shared/src/totSkillInvocation.ts",
  "backend/packages/shared/src/totOutcome.ts",
  "backend/apps/server/src/totProjectRecovery.ts",
  "backend/packages/contracts/src/projectWorkerUpdate.ts",
  "backend/packages/shared/src/changeRequestUrl.ts",
  "backend/packages/shared/src/retiredProjectSession.ts",
  "backend/packages/shared/src/repositoryGroup.ts",
  "backend/packages/shared/src/totProjectMessage.ts",
  "backend/packages/shared/src/totResultCard.ts",
  "backend/packages/shared/src/projectScripts.ts",
  "backend/packages/shared/src/projectGitSource.ts",
  "backend/packages/shared/src/imageDimensions.ts",
  "backend/packages/shared/src/idleThreadDeletion.ts",
  "backend/packages/shared/src/projectWorkerQuestion.ts",
  "backend/packages/shared/src/totGroupThread.ts",
  "backend/packages/shared/src/totToolNames.ts",
  "backend/packages/shared/src/workerActivityText.ts",
];

/** Tracked inputs for the host build. Only runtime resources are copied verbatim. */
export function hostBundleFiles(root: string) {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "src",
      "scripts/chat.ts",
      "scripts/desktop-host-session.ts",
      "scripts/desktop-service.ts",
      "scripts/host-install.ts",
      "scripts/node-runtime.ts",
      "scripts/pair-machine.ts",
      "scripts/routine-webhook-relay.ts",
      "scripts/runtime.ts",
      ...bundledWorkspaceContracts,
      "vendor/hapstack",
      "vendor/shadcn",
      "LICENSE",
      "package.json",
      "bun.lock",
      "public/assets",
      ":(exclude)public/assets/pwa",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}

/** Copy clean program files, never the machine's data, environment, provider homes or configuration. */
export async function stageHostBundle(root: string, output: string) {
  assertNodeRuntime(process.versions.node);
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  execFileSync(
    "git",
    [
      "diff",
      "--exit-code",
      "HEAD",
      "--",
      "src",
      "scripts",
      ...bundledWorkspaceContracts,
      "vendor/hapstack",
      "vendor/shadcn",
      "network/tailnet",
      "LICENSE",
      "package.json",
      "bun.lock",
      "public/assets",
      ":(exclude)public/assets/pwa",
    ],
    { cwd: root, stdio: "pipe" },
  );
  const native = chatRuntimeArtifact(
    await readFile(join(root, "out/tot-chat-artifact.json"), "utf8"),
  );
  if (
    native.sourceCommit !== commit ||
    native.platform !== process.platform ||
    native.arch !== process.arch
  )
    throw new Error(
      "Build this platform's pinned Tot Chat backend from the current source before packaging.",
    );
  const files = hostBundleFiles(root);
  await mkdir(output, { recursive: true });
  await compileHost(root, output, files);
  for (const name of files) {
    if (sourceFile.test(name) || name === "src/server.js") continue;
    await mkdir(dirname(join(output, name)), { recursive: true });
    await cp(join(root, name), join(output, name));
  }
  // Node is build tooling from a clean CI runner, not the operator's running backend or state.
  await mkdir(join(output, "bin"), { recursive: true });
  await cp(process.execPath, join(output, "bin/node"));
  await cp(
    join(dirname(dirname(process.execPath)), "LICENSE"),
    join(output, "bin/Node-LICENSE.txt"),
  );
  await chmod(join(output, "bin/node"), 0o755);
  await stageBloodTools(output);
  buildTailnet(root, join(output, "bin/tot-tailnet"));
  execFileSync("vp", ["install", "--prod", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: output,
    stdio: "inherit",
  });
  await pruneHostModules(output);
  const viewers = join(output, "dist");
  const { manifest } = await stageDocumentViewerBuild(root, viewers);
  await writeFile(join(viewers, "tot-client-build.json"), manifest);
  await cp(native.distribution, join(output, "runtime/tot-chat"), {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
  });
  await mkdir(join(output, "out"), { recursive: true });
  await writeFile(
    join(output, "out/tot-chat-artifact.json"),
    JSON.stringify(
      {
        ...native,
        node: "bin/node",
        distribution: "runtime/tot-chat",
        entry: `runtime/tot-chat/${native.entryRelative}`,
        sourceDirectory: ".",
        sourceDirty: false,
        heldSource: null,
      },
      null,
      2,
    ) + "\n",
  );
  await assertDistributionTree(output);
  const migrations = migrationManifestFromSource(await readFile(
    join(root, "backend/apps/server/src/persistence/Migrations.ts"), "utf8",
  ));
  await writeFile(join(output, "src/tot-chat-migrations.json"), JSON.stringify(migrations) + "\n");
  const { version } = JSON.parse(await readFile(join(output, "package.json"), "utf8"));
  await writeFile(
    join(output, "tot-host-release.json"),
    JSON.stringify(
      {
        product: "Tot",
        version,
        sourceCommit: commit,
        sourceDigest: sourceIdentity(output).sourceDigest,
        platform: process.platform,
        arch: process.arch,
        runeHostRelaunch: 1,
      },
      null,
      2,
    ) + "\n",
  );
}

/**
 * The packages the host process imports. The root package also lists the web client's libraries,
 * but the client ships prebuilt, so the host needs none of them. Apple's notary service slows with
 * the number of files it scans, and those libraries were about 39,000 of the Mac app's 43,500.
 */
export const HOST_DEPENDENCIES = ["@betteroffice/agents", "jszip", "json5", "smol-toml", "ws", "@modelcontextprotocol/client"];
// Never loaded at runtime: type declarations, source maps and documentation.
const UNUSED_FILE = /(?:\.d\.[cm]?ts|\.map|\.md|\.markdown)$/i;
const KEPT_DOC = /^(?:licen[cs]e|notice|copying)/i;

/** Keep the host's dependency closure, as Node resolves it, and drop every other package. */
export async function pruneHostModules(output: string, roots = HOST_DEPENDENCIES) {
  const modules = join(output, "node_modules");
  const keep = new Set<string>();
  const manifest = async (dir: string) =>
    JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
  const resolvePackage = (name: string, from: string) => {
    for (let dir = from; dir.startsWith(output); dir = dirname(dir)) {
      const candidate = join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) return candidate;
      if (dir === output) break;
    }
    return null;
  };
  const visit = async (dir: string) => {
    if (keep.has(dir)) return;
    keep.add(dir);
    const pkg = await manifest(dir);
    const required = Object.keys(pkg.dependencies ?? {});
    const optional = Object.keys({ ...pkg.optionalDependencies, ...pkg.peerDependencies });
    for (const name of [...required, ...optional]) {
      const found = resolvePackage(name, dir);
      if (found) await visit(found);
      else if (required.includes(name) && !pkg.optionalDependencies?.[name])
        throw new Error(
          `The host dependency ${name} (needed by ${relative(output, dir)}) is missing.`,
        );
    }
  };
  const declared = (await manifest(output)).dependencies ?? {};
  for (const name of roots) {
    if (!declared[name])
      throw new Error(`package.json no longer declares host dependency ${name}.`);
    const found = resolvePackage(name, output);
    if (!found) throw new Error(`The host dependency ${name} was not installed.`);
    await visit(found);
  }
  const sweep = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === ".bin" || entry.name === ".package-lock.json") {
        await rm(path, { recursive: true, force: true });
        continue;
      }
      if (entry.name.startsWith("@") && entry.isDirectory()) {
        await sweep(path);
        if (!(await readdir(path)).length) await rm(path, { recursive: true });
        continue;
      }
      if (!keep.has(path)) {
        await rm(path, { recursive: true, force: true });
        continue;
      }
      const nested = join(path, "node_modules");
      if (existsSync(nested)) await sweep(nested);
    }
  };
  if (existsSync(modules)) await sweep(modules);
  let removed = 0;
  for (const dir of keep)
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || KEPT_DOC.test(entry.name) || (!UNUSED_FILE.test(entry.name) && !sourceFile.test(entry.name))) continue;
      if (relative(dir, entry.parentPath).split("/").includes("node_modules")) continue;
      await rm(join(entry.parentPath, entry.name));
      removed++;
    }
  return { packages: keep.size, removedFiles: removed };
}

/** Restore staged links verbatim; fs.cp without verbatimSymlinks makes relative links absolute. */
export async function restoreSymlinks(source: string, output: string) {
  for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const name = relative(source, join(entry.parentPath, entry.name));
    const copied = join(output, name);
    // Links the packager filtered out stay absent.
    if (!(await lstat(copied).catch(() => null))?.isSymbolicLink()) continue;
    await rm(copied);
    await symlink(await readlink(join(source, name)), copied);
  }
}
