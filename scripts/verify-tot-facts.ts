import { constants } from "node:fs";
import { backendDirectory } from "./backend-source.ts";
import { copyFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const fixture = join(
  backendDirectory,
  "apps/server/src/orchestration-v2/tot-fact-isolated.test.ts",
);
await copyFile(
  new URL("test/fixtures/backend/server/tot-facts.ts", root),
  fixture,
  constants.COPYFILE_EXCL,
);
try {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      join(backendDirectory, "node_modules/.bin/vp"),
      ["test", "run", "src/orchestration-v2/tot-fact-isolated.test.ts"],
      { cwd: join(backendDirectory, "apps/server"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Tot fact check exited ${code}.`)),
    );
  });
} finally {
  await unlink(fixture);
}
