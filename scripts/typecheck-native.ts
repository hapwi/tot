import { readFile, copyFile, writeFile, unlink, readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { chatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";

const root = resolve(import.meta.dirname, "..");
const backend = chatRuntimeArtifact(
  await readFile(join(root, "out/tot-chat-artifact.json"), "utf8"),
);
const vendor = join(root, "vendor/tot-chat");
const digest = (bytes: readonly Uint8Array[]) =>
  createHash("sha256").update(Buffer.concat(bytes)).digest("hex");
const patches = (await readdir(join(vendor, "patches")))
  .filter((name) => name.endsWith(".patch"))
  .sort();
const policy = await readFile(join(root, "src/shared/persistent-conversation.ts"));
const backendHash = digest([
  ...(await Promise.all(patches.map((name) => readFile(join(vendor, "patches", name))))),
  policy,
]);
if (backend.patchSha256 !== backendHash)
  throw new Error("Backend typecheck requires current pinned sources. Run chat:build first.");
const contexts = [
  {
    directory: join(backend.sourceDirectory, "apps/server"),
    source: "vendor/tot-chat/tests/server/t3-native-visualization.ts",
    target: "src/mcp/toolkits/tot-checked-visualization.test.ts",
    compilerOptions: {},
    include: ["src"],
  },
];

const results = await Promise.allSettled(
  contexts.map(async (context) => {
    const target = join(context.directory, context.target);
    const config = join(context.directory, `tsconfig.tot-check-${process.pid}.json`);
    // Native fixture imports are relative to the pinned fork, not the companion package.
    await copyFile(join(root, context.source), target, constants.COPYFILE_EXCL);
    try {
      await writeFile(
        config,
        JSON.stringify({
          extends: "./tsconfig.json",
          compilerOptions: context.compilerOptions,
          include: context.include,
        }),
      );
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          join(context.directory, "../../node_modules/.bin/tsc-rs"),
          ["--noEmit", "-p", config],
          { cwd: context.directory, stdio: "inherit" },
        );
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0
            ? resolve()
            : reject(
                new Error(
                  `Native ${context.directory.endsWith("server") ? "backend" : "frontend"} typecheck exited ${code}. Build current sources with chat:build first.`,
                ),
              ),
        );
      });
    } finally {
      await Promise.all([unlink(target), unlink(config)]);
    }
  }),
);
const failures = results
  .filter((result) => result.status === "rejected")
  .map((result) => result.reason);
if (failures.length) throw new AggregateError(failures, "Native source typecheck failed.");
