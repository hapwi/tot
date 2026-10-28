import { copyFile, writeFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { constants } from "node:fs";
import { backendDirectory } from "./backend-source.ts";

const root = resolve(import.meta.dirname, "..");
const contexts = [
  {
    directory: join(backendDirectory, "apps/server"),
    source: "test/fixtures/backend/server/t3-native-visualization.ts",
    target: "src/mcp/toolkits/tot-checked-visualization.test.ts",
    compilerOptions: {},
    include: ["src"],
  },
];

const results = await Promise.allSettled(
  contexts.map(async (context) => {
    const target = join(context.directory, context.target);
    const config = join(context.directory, `tsconfig.tot-check-${process.pid}.json`);
    // Native fixture imports are relative to the owned backend, not the companion package.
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
                  `Native ${context.directory.endsWith("server") ? "backend" : "frontend"} typecheck exited ${code}.`,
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
