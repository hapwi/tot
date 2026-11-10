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
import { sourceIdentity } from "../src/source-identity.ts";
import { buildTailnet } from "./tailnet-build.ts";
import { chatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";

/** The exact tracked source inventory copied into every released host. */
export function hostBundleFiles(root: string) {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "src",
      "scripts",
      "desktop/guards.ts",
      "desktop/pairing-link.ts",
      "desktop/release-version.ts",
      "desktop/appimage-launcher.ts",
      "desktop/update-offer.ts",
      "desktop/browser-address.ts",
      "desktop/download-security.ts",
      "vendor/hapstack",
      "network/tailnet",
      "package.json",
      "package-lock.json",
      "public",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}

/** Copy clean program files, never the machine's data, environment, provider homes or configuration. */
export async function stageHostBundle(root: string, output: string) {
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
      "desktop",
      "vendor/hapstack",
      "network/tailnet",
      "package.json",
      "package-lock.json",
      "public",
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
  for (const name of files) {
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
  buildTailnet(root, join(output, "bin/tot-tailnet"));
  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: output,
    stdio: "inherit",
  });
  await cp(join(root, "dist"), join(output, "dist"), { recursive: true });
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
      },
      null,
      2,
    ) + "\n",
  );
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
